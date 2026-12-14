import { NextRequest } from 'next/server';

import { POST } from './route';
import { getSessionById, upsertSession } from '@/src/server/pilot/entities';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { requirePrincipal } from '@/src/server/pilot/http';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { ConflictError } from '@/src/server/pilot/errors';

// USA Boxing medical restriction gate (lane P22b): stubbed to "nothing on
// file" so this suite keeps testing its own path; medicalRestrictions.pg.test.ts
// holds every save path to the real gate against real rows.
jest.mock('@/src/server/pilot/medicalRestrictions', () => ({
  ...jest.requireActual('@/src/server/pilot/medicalRestrictions'),
  medicalRestrictionNote: async () => null,
  assertNoMedicalRestriction: async () => undefined,
  assertSparringExposureClearOfMedicalRestriction: async () => undefined,
  drillIsAtSparringLevel: async () => false,
  assertDrillClearOfMedicalRestriction: async () => undefined,
  membersBlockedToday: async () => new Set<string>(),
  assertSessionClearOfMedicalRestriction: async () => undefined,
  sessionMedicalRestrictionNote: async () => null,
  assertCompetitionClearOfMedicalRestriction: async () => undefined,
}));

jest.mock('@/src/server/pilot/entities', () => ({
  getSessionById: jest.fn(),
  upsertSession: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertActorCanAccessAthlete: jest.fn(),
}));

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn().mockResolvedValue(undefined),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockGetSessionById = getSessionById as jest.Mock;
const mockUpsertSession = upsertSession as jest.Mock;
const mockAssertAccess = assertActorCanAccessAthlete as jest.Mock;

function principal() {
  return { accountId: 'acct-attacker', role: 'athlete', organizationId: 'org-a', athleteId: 'ath-attacker' };
}

function request(body: Record<string, unknown>): NextRequest {
  return new NextRequest('https://ppbf.example/api/pilot/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function payload(overrides: Record<string, unknown> = {}) {
  return {
    session_id: 'sess-1',
    athlete_id: 'ath-attacker',
    date: '2026-08-25',
    rpe: null,
    rpe_method: 'UNKNOWN',
    notes: 'felt strong',
    completed_flag: false,
    created_at: '2026-08-25T00:00:00Z',
    updated_at: '2026-08-25T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRequirePrincipal.mockResolvedValue(principal());
  mockAssertAccess.mockResolvedValue(undefined);
});

describe('POST /api/pilot/sessions', () => {
  // The hijack: reuse a session_id that belongs to another athlete, naming
  // your OWN athlete_id in the payload. Before the fix the only access check
  // was on payload.athlete_id (which passes), and the UPDATE-first upsert
  // then reassigned the victim's row. The stored-owner check must run and
  // must refuse when the caller cannot access the CURRENT owner.
  test('a reused session_id owned by another athlete is refused before the write', async () => {
    mockGetSessionById.mockResolvedValueOnce({ session_id: 'sess-1', athlete_id: 'ath-victim' });
    mockAssertAccess.mockImplementation(async (_p: unknown, athleteId: string) => {
      if (athleteId === 'ath-victim') throw new Error('Forbidden: not your athlete');
    });

    const response = await POST(request(payload()));

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(mockAssertAccess).toHaveBeenCalledWith(expect.anything(), 'ath-victim');
    expect(mockUpsertSession).not.toHaveBeenCalled();
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });

  test('a genuinely new session_id has no stored owner and writes normally', async () => {
    mockGetSessionById.mockResolvedValueOnce(null);

    const response = await POST(request(payload()));

    expect(response.status).toBe(200);
    expect(mockUpsertSession).toHaveBeenCalledTimes(1);
  });

  test('a new id is written in create mode; an existing own id in update mode carrying the authorized owner', async () => {
    // The guard mode the route passes is what makes the store's write atomic:
    // create -> INSERT ON CONFLICT DO NOTHING; update -> UPDATE ... WHERE
    // athlete_id = the owner just authorized.
    mockGetSessionById.mockResolvedValueOnce(null);
    await POST(request(payload()));
    expect(mockUpsertSession).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), { mode: 'create' });

    mockGetSessionById.mockResolvedValueOnce({ session_id: 'sess-1', athlete_id: 'ath-attacker' });
    const response = await POST(request(payload()));
    expect(response.status).toBe(200);
    expect(mockUpsertSession).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      { mode: 'update', expectedAthleteId: 'ath-attacker', noteWriter: true },
      // The close record's method comes from the signed-in role (an athlete
      // here), never from the body -- see the session-close migration.
      { closedBy: 'athlete' },
    );
  });

  test('a staff principal completing a session is recorded as a staff close, and is not the note writer', async () => {
    mockRequirePrincipal.mockResolvedValue({ accountId: 'acct-coach', role: 'coach', organizationId: 'org-a' });
    mockGetSessionById.mockResolvedValueOnce({ session_id: 'sess-1', athlete_id: 'ath-attacker' });
    const response = await POST(request(payload({ completed_flag: true })));
    expect(response.status).toBe(200);
    expect(mockUpsertSession).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      { mode: 'update', expectedAthleteId: 'ath-attacker', noteWriter: false },
      { closedBy: 'staff' },
    );
  });

  test('a concurrent-write conflict from the store is a 409 with no audit', async () => {
    // The atomic write throws when the id appeared, or the owner changed,
    // between the lookup and the write. The route must surface that and never
    // record an audit for a write that did not happen.
    mockGetSessionById.mockResolvedValueOnce(null);
    mockUpsertSession.mockRejectedValueOnce(new ConflictError('A session with that id already exists.'));

    const response = await POST(request(payload()));

    expect(response.status).toBe(409);
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });
});

// duration_minutes is read as the athlete's own report, and nothing records
// who wrote it, so only an athlete may send it. Staff writes that omit it
// still go through.
describe('POST /api/pilot/sessions duration_minutes provenance', () => {
  test.each(['coach', 'organization_admin', 'admin'])('a %s sending duration_minutes is refused before the write', async (role) => {
    mockRequirePrincipal.mockResolvedValue({ ...principal(), role, athleteId: null });
    mockGetSessionById.mockResolvedValueOnce(null);

    const response = await POST(request(payload({ duration_minutes: 45 })));

    expect(response.status).toBe(403);
    expect((await response.json()).error).toContain('duration_minutes');
    expect(mockUpsertSession).not.toHaveBeenCalled();
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });

  test('a coach write that omits duration_minutes still goes through', async () => {
    mockRequirePrincipal.mockResolvedValue({ ...principal(), role: 'coach', athleteId: null });
    mockGetSessionById.mockResolvedValueOnce(null);

    const response = await POST(request(payload()));

    expect(response.status).toBe(200);
    expect(mockUpsertSession).toHaveBeenCalledTimes(1);
    expect('duration_minutes' in mockUpsertSession.mock.calls[0][1]).toBe(false);
  });

  test('an athlete sending duration_minutes is written', async () => {
    mockGetSessionById.mockResolvedValueOnce(null);

    const response = await POST(request(payload({ duration_minutes: 45 })));

    expect(response.status).toBe(200);
    expect(mockUpsertSession.mock.calls[0][1].duration_minutes).toBe(45);
  });
});

describe('POST /api/pilot/sessions -- an existing id never reopens a closed session (SESSNOTE-1)', () => {
  // A check-in retry posts the existing id with completed_flag false. The
  // store keeps a closed row closed unless reopen is passed
  // (sessionClose.pg.test.ts proves that against real rows); this pins that
  // the route never passes it, for any role (Overwatch ruling A on #2656).
  test.each([
    ['an athlete', { accountId: 'acct-attacker', role: 'athlete', organizationId: 'org-a', athleteId: 'ath-attacker' }],
    ['a coach', { accountId: 'acct-coach', role: 'coach', organizationId: 'org-a' }],
    ['an organization admin', { accountId: 'acct-admin', role: 'organization_admin', organizationId: 'org-a' }],
  ])('%s writing an existing id with completed_flag false passes no reopen', async (_label, caller) => {
    mockRequirePrincipal.mockResolvedValue(caller);
    // Reset, not only cleared: an earlier test may leave a queued Once answer.
    mockGetSessionById.mockReset();
    mockGetSessionById.mockResolvedValue({ session_id: 'sess-1', athlete_id: 'ath-attacker', completed_flag: true });

    const response = await POST(request(payload({ completed_flag: false })));

    expect(response.status).toBe(200);
    const call = mockUpsertSession.mock.calls[mockUpsertSession.mock.calls.length - 1];
    expect(call[2]).toMatchObject({ mode: 'update' });
    expect(call[3]).not.toHaveProperty('reopen');
  });
});
