import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import {
  assertAthleteBelongsToOrganization,
  assertCoachReachesAthlete,
} from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { queryOne } from '@/src/server/pilot/db';
import { guardianAthleteIds } from '@/src/server/pilot/guardianAccess';
import { requirePrincipal } from '@/src/server/pilot/http';
import { familyHoldPlacerName } from '@/src/server/pilot/videoFamilyView';
import {
  getActiveTrainingHold,
  getTrainingHoldById,
  liftTrainingHold,
  listTrainingHolds,
  placeTrainingHold,
} from '@/src/server/pilot/trainingHolds';

jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertAthleteBelongsToOrganization: jest.fn(),
  assertCoachReachesAthlete: jest.fn(),
}));

// The adult check's date-of-birth read (RETURN-1 PR b); the rest of db is real.
jest.mock('@/src/server/pilot/db', () => ({
  ...jest.requireActual('@/src/server/pilot/db'),
  queryOne: jest.fn(),
}));

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/src/server/pilot/guardianAccess', () => ({
  guardianAthleteIds: jest.fn(),
}));

// The family name reader (#1558 item three). Its own rules -- digits dropped,
// a deleted or unknown account floored to "Your coach" -- are in
// videoFamilyView and achievements; guardianContactProjection.pg.test.ts runs
// the real thing through this route.
jest.mock('@/src/server/pilot/videoFamilyView', () => ({
  familyHoldPlacerName: jest.fn(),
}));

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));

jest.mock('@/src/server/pilot/trainingHolds', () => ({
  ...jest.requireActual('@/src/server/pilot/trainingHolds'),
  getActiveTrainingHold: jest.fn(),
  getTrainingHoldById: jest.fn(),
  liftTrainingHold: jest.fn(),
  listTrainingHolds: jest.fn(),
  placeTrainingHold: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockCoachReaches = assertCoachReachesAthlete as jest.Mock;
const mockBelongs = assertAthleteBelongsToOrganization as jest.Mock;
const mockGuardianIds = guardianAthleteIds as jest.Mock;
const mockGetActive = getActiveTrainingHold as jest.Mock;
const mockGetById = getTrainingHoldById as jest.Mock;
const mockLift = liftTrainingHold as jest.Mock;
const mockList = listTrainingHolds as jest.Mock;
const mockPlace = placeTrainingHold as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;
const mockFamilyHoldPlacerName = familyHoldPlacerName as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

const FULL_HOLD = {
  hold_id: 'hold-1',
  athlete_id: 'ATH-1',
  scope: 'all_training',
  reason_category: 'medical',
  reason_text: 'Concussion protocol pending clearance.',
  athlete_explanation: 'We are giving your head time to heal.',
  lift_condition_text: 'A doctor says you are ready.',
  placed_by_account_id: 'acct-coach-1',
  placed_by_role: 'coach',
  placed_at: '2026-08-06T12:00:00Z',
  expires_at: null,
  lifted_by_account_id: null,
  lifted_at: null,
  lift_note: '',
  status: 'active',
  created_at: '2026-08-06T12:00:00Z',
  updated_at: '2026-08-06T12:00:00Z',
};

function principal(role: string, overrides: Record<string, unknown> = {}) {
  return {
    accountId: 'acct-caller',
    role,
    organizationId: 'org-a',
    athleteId: null,
    ...overrides,
  };
}

function getRequest(params = ''): NextRequest {
  return new NextRequest(`https://ppbf.example/api/pilot/training-holds${params}`);
}

function postRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest('https://ppbf.example/api/pilot/training-holds', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  // Default for the two athlete-facing GET paths, which resolve the placer's
  // name through the family name reader.
  mockFamilyHoldPlacerName.mockResolvedValue('Coach Neale');
});

describe('GET /api/pilot/training-holds', () => {
  test('an athlete gets only the athlete-safe projection of their own hold', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockGetActive.mockResolvedValueOnce(FULL_HOLD);

    const response = await GET(getRequest());
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.hold).toEqual({
      scope: 'all_training',
      athlete_explanation: 'We are giving your head time to heal.',
      lift_condition_text: 'A doctor says you are ready.',
      placed_at: '2026-08-06T12:00:00Z',
      expires_at: null,
      placed_by_name: 'Coach Neale',
    });
    expect(mockFamilyHoldPlacerName).toHaveBeenCalledWith('org-a', 'acct-coach-1', 'coach');
    // The staff-facing fields never reach the athlete.
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain('Concussion');
    expect(serialized).not.toContain('reason_category');
    expect(serialized).not.toContain('placed_by_account_id');
  });

  test("an athlete's own live row is required: a deleted athlete's surviving session reads no hold", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockGetActive.mockResolvedValueOnce(FULL_HOLD);
    expect((await GET(getRequest())).status).toBe(200);
    expect(mockBelongs).toHaveBeenCalledWith('org-a', 'ATH-1');

    mockGetActive.mockClear();
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockBelongs.mockRejectedValueOnce(new Error('Forbidden: athlete does not belong to organization'));
    expect((await GET(getRequest())).status).toBe(403);
    expect(mockGetActive).not.toHaveBeenCalled();
  });

  test("the placer's role reaches the family name reader, so an organization admin is not called Coach", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockGetActive.mockResolvedValueOnce({ ...FULL_HOLD, placed_by_role: 'organization_admin' });
    mockFamilyHoldPlacerName.mockResolvedValueOnce('The gym');

    const payload = await (await GET(getRequest())).json();

    expect(mockFamilyHoldPlacerName).toHaveBeenCalledWith('org-a', 'acct-coach-1', 'organization_admin');
    expect(payload.hold.placed_by_name).toBe('The gym');
  });

  test('the placer name is whatever the family name reader gives, never the account id (its floor for a deleted login included)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockGetActive.mockResolvedValueOnce(FULL_HOLD);
    mockFamilyHoldPlacerName.mockResolvedValueOnce('Your coach');

    const response = await GET(getRequest());
    const payload = await response.json();

    expect(payload.hold.placed_by_name).toBe('Your coach');
    expect(JSON.stringify(payload)).not.toContain('acct-coach-1');
  });

  test('an athlete with no hold gets null, and an athlete account without an athlete row too', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockGetActive.mockResolvedValueOnce(null);
    await expect((await GET(getRequest())).json()).resolves.toEqual({ ok: true, hold: null });

    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: null }));
    await expect((await GET(getRequest())).json()).resolves.toEqual({ ok: true, hold: null });
    expect(mockGetActive).toHaveBeenCalledTimes(1);
  });

  test('a parent reads their linked child through the guardian gate, same projection', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('parent'));
    mockGuardianIds.mockResolvedValueOnce(['ATH-1', 'ATH-2']);
    mockGetActive.mockResolvedValueOnce(FULL_HOLD);

    const response = await GET(getRequest('?athlete_id=ATH-1'));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mockGuardianIds).toHaveBeenCalledWith('org-a', 'acct-caller');
    expect(JSON.stringify(payload)).not.toContain('Concussion');
  });

  test('a parent not linked to the athlete is refused', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('parent'));
    mockGuardianIds.mockResolvedValueOnce(['ATH-OTHER']);

    const response = await GET(getRequest('?athlete_id=ATH-1'));

    expect(response.status).toBe(403);
    expect(mockGetActive).not.toHaveBeenCalled();
  });

  test("a coach must name an athlete and pass the whole-gym gate; another gym's athlete is refused", async () => {
    // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const missingAthlete = await GET(getRequest());
    expect(missingAthlete.status).toBe(400);

    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockCoachReaches.mockRejectedValueOnce(new Error('Forbidden: athlete does not belong to organization'));
    const otherGym = await GET(getRequest('?athlete_id=ATH-OTHER-GYM'));
    expect(otherGym.status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
  });

  test('an admin lists org-wide with full rows', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
    mockList.mockResolvedValueOnce([FULL_HOLD]);

    const response = await GET(getRequest('?status=active'));

    expect(response.status).toBe(200);
    expect(mockList).toHaveBeenCalledWith('org-a', { athleteId: undefined, status: 'active' });
  });

  test('board and platform_owner get nothing here -- a hold names one child', async () => {
    for (const role of ['board', 'platform_owner', 'volunteer', 'staff']) {
      mockRequirePrincipal.mockResolvedValueOnce(principal(role));
      const response = await GET(getRequest());
      expect(response.status).toBe(403);
    }
    expect(mockList).not.toHaveBeenCalled();
  });

  test('an invalid status filter is a 400', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('admin'));
    const response = await GET(getRequest('?status=nonsense'));
    expect(response.status).toBe(400);
  });
  // HOLDREAD-1 follow-up: a hold is private safety data, so no answer of this GET is storable, whichever role asks and however it ends.
  test.each([
    ['an athlete reading their own hold', () => { mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' })); mockGetActive.mockResolvedValueOnce(FULL_HOLD); }, '', 200],
    ['an athlete with no hold', () => { mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' })); mockGetActive.mockResolvedValueOnce(null); }, '', 200],
    ['an athlete account with no athlete row', () => { mockRequirePrincipal.mockResolvedValueOnce(principal('athlete')); }, '', 200],
    ['a linked parent', () => { mockRequirePrincipal.mockResolvedValueOnce(principal('parent')); mockGuardianIds.mockResolvedValueOnce(['ATH-1']); mockGetActive.mockResolvedValueOnce(FULL_HOLD); }, '?athlete_id=ATH-1', 200],
    ['an unlinked parent (403)', () => { mockRequirePrincipal.mockResolvedValueOnce(principal('parent')); mockGuardianIds.mockResolvedValueOnce([]); }, '?athlete_id=ATH-1', 403],
    ['a coach with a missing athlete id (400)', () => { mockRequirePrincipal.mockResolvedValueOnce(principal('coach')); }, '', 400],
    ['an admin listing (200)', () => { mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin')); mockList.mockResolvedValueOnce([FULL_HOLD]); }, '?status=active', 200],
    ['a role that may not read holds (403)', () => { mockRequirePrincipal.mockResolvedValueOnce(principal('board')); }, '', 403],
    ['an invalid status (400)', () => { mockRequirePrincipal.mockResolvedValueOnce(principal('admin')); }, '?status=nonsense', 400],
    ['a signed-out request (401)', () => { mockRequirePrincipal.mockRejectedValueOnce(Object.assign(new Error('Unauthorized: sign in required'), {})); }, '', 401],
  ])('%s: Cache-Control no-store', async (_label, arrange, params, expectedStatus) => {
    arrange();
    const response = await GET(getRequest(params));
    expect(response.status).toBe(expectedStatus);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('POST place', () => {
  const placeBody = {
    action: 'place',
    athlete_id: 'ATH-1',
    scope: 'all_training',
    reason_category: 'medical',
    reason_text: 'Concussion protocol.',
    athlete_explanation: 'We are giving your head time to heal.',
    lift_condition_text: 'A doctor says you are ready.',
  };

  test('a coach places through the whole-gym gate (any athlete of their gym) and the audit event is written', async () => {
    // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym. The gate
    // is asked about the gym and the athlete, never about this coach's account.
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockPlace.mockResolvedValueOnce(FULL_HOLD);

    const response = await POST(postRequest(placeBody));

    expect(response.status).toBe(200);
    expect(mockCoachReaches).toHaveBeenCalledWith('org-a', 'ATH-1');
    expect(mockPlace).toHaveBeenCalledWith(
      expect.objectContaining({ placedByRole: 'coach', athleteId: 'ATH-1', scope: 'all_training' }),
    );
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({ event_type: 'safety_hold_placed', entity_type: 'training_hold', entity_id: 'hold-1' }),
    );
    // Never mirrored into the SHADOW feed: the row names the child and the
    // hold's reason category ('medical' here), which the athlete and their
    // guardians would otherwise read in /api/pilot/shadow/events.
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ shadow_mirror: false }));
  });

  test('an admin places through the org-membership gate instead', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
    mockPlace.mockResolvedValueOnce(FULL_HOLD);

    await POST(postRequest(placeBody));

    expect(mockBelongs).toHaveBeenCalledWith('org-a', 'ATH-1');
    expect(mockCoachReaches).not.toHaveBeenCalled();
    expect(mockPlace).toHaveBeenCalledWith(expect.objectContaining({ placedByRole: 'organization_admin' }));
  });

  test('the athlete explanation is required -- a hold a child cannot read a reason for is refused', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await POST(postRequest({ ...placeBody, athlete_explanation: '   ' }));

    expect(response.status).toBe(400);
    expect(mockPlace).not.toHaveBeenCalled();
  });

  test('vocabulary is validated before any authority check touches the database', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const badScope = await POST(postRequest({ ...placeBody, scope: 'weekends_only' }));
    expect(badScope.status).toBe(400);

    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const badCategory = await POST(postRequest({ ...placeBody, reason_category: 'vibes' }));
    expect(badCategory.status).toBe(400);

    expect(mockCoachReaches).not.toHaveBeenCalled();
    expect(mockPlace).not.toHaveBeenCalled();
  });

  // conditioning_only is still a valid TrainingHoldScope -- historical rows
  // carry it and every display path renders it -- but no enforcement probe
  // reads it (scope in ('all_training', 'contact_only') everywhere), so a new
  // hold may not promise it. The refusal names why.
  test('a NEW conditioning_only hold is refused: the platform does not enforce it', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await POST(postRequest({ ...placeBody, scope: 'conditioning_only' }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: 'Unsupported scope: conditioning_only is not offered because nothing enforces it -- use all_training or contact_only',
    });
    expect(mockPlace).not.toHaveBeenCalled();

    // The two enforced scopes both still place.
    for (const scope of ['all_training', 'contact_only']) {
      mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
      mockPlace.mockResolvedValueOnce(FULL_HOLD);
      const accepted = await POST(postRequest({ ...placeBody, scope }));
      expect(accepted.status).toBe(200);
      expect(mockPlace).toHaveBeenCalledWith(expect.objectContaining({ scope }));
    }
  });

  test('a past expires_at is refused', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const response = await POST(postRequest({ ...placeBody, expires_at: '2020-01-01T00:00:00Z' }));
    expect(response.status).toBe(400);
  });

  // Not "any positive delta": the DB CHECK compares against placed_at,
  // stamped by the database's own now() at insert time. A value that
  // clears an app-clock check by a few milliseconds could still lose the
  // race to a slow insert and hit the CHECK as a raw 500 instead of a
  // clean 400 here.
  test('an expires_at only seconds in the future is refused, not just a strictly-past one', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const response = await POST(
      postRequest({ ...placeBody, expires_at: new Date(Date.now() + 5_000).toISOString() }),
    );
    expect(response.status).toBe(400);
    expect(mockPlace).not.toHaveBeenCalled();
  });

  test('an expires_at safely past the buffer is accepted', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockPlace.mockResolvedValueOnce(FULL_HOLD);
    const response = await POST(
      postRequest({ ...placeBody, expires_at: new Date(Date.now() + 3_600_000).toISOString() }),
    );
    expect(response.status).toBe(200);
  });

  test('athletes and parents cannot place holds', async () => {
    for (const role of ['athlete', 'parent', 'board']) {
      mockRequirePrincipal.mockResolvedValueOnce(principal(role));
      const response = await POST(postRequest(placeBody));
      expect(response.status).toBe(403);
    }
    expect(mockPlace).not.toHaveBeenCalled();
  });

  test('a live-hold conflict surfaces as 409', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
    mockPlace.mockRejectedValueOnce(new Error('Hold already exists: hold-live is active for this athlete -- lift it first'));

    const response = await POST(postRequest(placeBody));

    expect(response.status).toBe(409);
  });

  // THE deploy-window fix: the audit-vocabulary migration is already
  // applied in real environments and this PR widens it in place, so an
  // operator must re-dispatch it after deploy. If code lands first, the
  // audit write hits the OLD constraint -- but the hold has already
  // committed (placeTrainingHold resolved), so a 500 here would tell a
  // coach their safety action failed when the child is in fact held.
  test('a failing audit write does not fail the request -- the hold already committed', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
      mockPlace.mockResolvedValueOnce(FULL_HOLD);
      mockAudit.mockRejectedValueOnce(
        Object.assign(new Error('new row for relation "audit_events" violates check constraint'), { code: '23514' }),
      );

      const response = await POST(postRequest(placeBody));
      const payload = await response.json();

      expect(response.status).toBe(200);
      expect(payload).toEqual({ ok: true, hold: FULL_HOLD });
      expect(consoleError).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'training-hold-audit-write-failed', code: '23514' }),
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe('POST lift', () => {
  test('an admin lifts any hold; the audit event is written', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('admin'));
    mockGetById.mockResolvedValueOnce(FULL_HOLD);
    mockLift.mockResolvedValueOnce({ ...FULL_HOLD, status: 'lifted' });

    const response = await POST(postRequest({ action: 'lift', hold_id: 'hold-1', lift_note: 'Cleared.' }));

    expect(response.status).toBe(200);
    expect(mockLift).toHaveBeenCalledWith('org-a', 'hold-1', 'acct-caller', 'Cleared.');
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({ event_type: 'safety_hold_lifted', shadow_mirror: false }),
    );
  });

  test('a coach lifts through the whole-gym gate (owner decision: coaches lift too)', async () => {
    // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockGetById.mockResolvedValueOnce(FULL_HOLD);
    mockLift.mockResolvedValueOnce({ ...FULL_HOLD, status: 'lifted' });

    const response = await POST(postRequest({ action: 'lift', hold_id: 'hold-1' }));

    expect(response.status).toBe(200);
    expect(mockCoachReaches).toHaveBeenCalledWith('org-a', 'ATH-1');
  });

  test('a coach cannot lift a hold an admin placed, even on their own athlete (OD-2026-10-05-024 ruling 1)', async () => {
    for (const placedByRole of ['organization_admin', 'admin']) {
      mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
      mockGetById.mockResolvedValueOnce({ ...FULL_HOLD, placed_by_role: placedByRole });

      const response = await POST(postRequest({ action: 'lift', hold_id: 'hold-1' }));
      const payload = await response.json();

      expect({ placedByRole, status: response.status }).toEqual({ placedByRole, status: 403 });
      expect(payload.error).toMatch(/only an organization admin can lift/i);
    }
    expect(mockLift).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('an admin lifts a hold a coach placed, and one an admin placed', async () => {
    for (const placedByRole of ['coach', 'organization_admin']) {
      mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
      mockGetById.mockResolvedValueOnce({ ...FULL_HOLD, placed_by_role: placedByRole });
      mockLift.mockResolvedValueOnce({ ...FULL_HOLD, status: 'lifted' });

      const response = await POST(postRequest({ action: 'lift', hold_id: 'hold-1' }));
      expect({ placedByRole, status: response.status }).toEqual({ placedByRole, status: 200 });
    }
  });

  test("a coach probing another gym's hold id gets the same Missing as a bogus id", async () => {
    // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockGetById.mockResolvedValueOnce(FULL_HOLD);
    mockCoachReaches.mockRejectedValueOnce(new Error('Forbidden: athlete does not belong to organization'));
    const notMine = await POST(postRequest({ action: 'lift', hold_id: 'hold-1' }));
    const notMinePayload = await notMine.json();

    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    mockGetById.mockResolvedValueOnce(null);
    const bogus = await POST(postRequest({ action: 'lift', hold_id: 'hold-ghost' }));
    const bogusPayload = await bogus.json();

    expect(notMine.status).toBe(bogus.status);
    expect(notMinePayload).toEqual(bogusPayload);
    expect(mockLift).not.toHaveBeenCalled();
  });

  test('lifting an already-lifted hold surfaces the Unsupported transition as 400', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('admin'));
    mockGetById.mockResolvedValueOnce({ ...FULL_HOLD, status: 'lifted' });
    mockLift.mockRejectedValueOnce(new Error("Unsupported transition: hold is 'lifted' and cannot be lifted"));

    const response = await POST(postRequest({ action: 'lift', hold_id: 'hold-1' }));

    expect(response.status).toBe(400);
  });

  test('a failing audit write does not fail the lift -- the hold is already lifted', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mockRequirePrincipal.mockResolvedValueOnce(principal('admin'));
      mockGetById.mockResolvedValueOnce(FULL_HOLD);
      mockLift.mockResolvedValueOnce({ ...FULL_HOLD, status: 'lifted' });
      mockAudit.mockRejectedValueOnce(
        Object.assign(new Error('new row for relation "audit_events" violates check constraint'), { code: '23514' }),
      );

      const response = await POST(postRequest({ action: 'lift', hold_id: 'hold-1' }));
      const payload = await response.json();

      expect(response.status).toBe(200);
      expect(payload.hold).toMatchObject({ status: 'lifted' });
      expect(consoleError).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'training-hold-audit-write-failed', code: '23514' }),
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe('POST envelope', () => {
  test('malformed JSON and unknown actions are 400s', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('admin'));
    const malformed = await POST(
      new NextRequest('https://ppbf.example/api/pilot/training-holds', { method: 'POST', body: '{nope' }),
    );
    expect(malformed.status).toBe(400);

    mockRequirePrincipal.mockResolvedValueOnce(principal('admin'));
    const unknown = await POST(postRequest({ action: 'pause' }));
    expect(unknown.status).toBe(400);
  });
});

// RETURN-1 PR b (25E-F5; Overwatch ruling in the lane brief, Q2 A on #2664):
// an adult athlete reads their own past holds with ?past=1, by allowlist, naming
// nobody. Everyone else -- a minor, an athlete with no date of birth on file, a
// parent, and an adult who did not ask -- gets exactly today's answer.
describe('GET past holds for an adult athlete (?past=1)', () => {
  const ADULT_DOB = '1990-04-02';
  const LIFTED = {
    ...FULL_HOLD, hold_id: 'hold-old', scope: 'contact_only', status: 'lifted',
    reason_text: 'Staff only: shoulder flagged by physio.', reason_category: 'medical',
    athlete_explanation: 'Your shoulder needs a rest from contact.', lift_condition_text: 'Two pain-free weeks.',
    placed_at: '2026-06-01 16:00:00+00', lifted_at: '2026-06-20 15:00:00+00', lifted_by_account_id: 'acct-lifter-9',
    lift_note: 'Staff only: cleared after review.',
  };
  const EXPIRED = {
    ...FULL_HOLD, hold_id: 'hold-older', scope: 'all_training', status: 'expired',
    reason_text: 'Staff only: missed paperwork.', reason_category: 'administrative',
    athlete_explanation: 'Training pauses until your form is in.', lift_condition_text: '',
    placed_at: '2026-03-01 16:00:00+00', expires_at: '2026-03-15 16:00:00+00',
  };
  const TODAY = { ok: true, hold: null };

  beforeEach(() => {
    mockQueryOne.mockReset();
    mockList.mockReset();
    mockGetActive.mockReset();
    mockGetActive.mockResolvedValue(null);
    mockList.mockResolvedValue([FULL_HOLD, LIFTED, EXPIRED]);
  });

  test('an adult gets lifted and expired holds by allowlist, newest first, naming nobody; the active one stays the hold', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockQueryOne.mockResolvedValueOnce({ dob: ADULT_DOB });
    mockGetActive.mockResolvedValueOnce(FULL_HOLD);

    const response = await GET(getRequest('?past=1'));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mockQueryOne.mock.calls[0][1]).toEqual(['org-a', 'ATH-1']);
    expect(mockList).toHaveBeenCalledWith('org-a', { athleteId: 'ATH-1' });
    expect(payload.hold).toMatchObject({ athlete_explanation: 'We are giving your head time to heal.' });
    expect(payload.past_holds).toEqual([
      {
        scope: 'contact_only', athlete_explanation: 'Your shoulder needs a rest from contact.',
        lift_condition_text: 'Two pain-free weeks.', placed_at: '2026-06-01 16:00:00+00',
        status: 'lifted', ended_at: '2026-06-20 15:00:00+00',
      },
      {
        scope: 'all_training', athlete_explanation: 'Training pauses until your form is in.',
        lift_condition_text: '', placed_at: '2026-03-01 16:00:00+00',
        status: 'expired', ended_at: '2026-03-15 16:00:00+00',
      },
    ]);
    const serialized = JSON.stringify(payload.past_holds);
    for (const staffOnly of ['Staff only', 'medical', 'administrative', 'acct-', 'hold-', 'lift_note', 'reason', 'placed_by', 'lifted_by']) {
      expect(serialized).not.toContain(staffOnly);
    }
  });

  test('an adult with no past holds gets an empty list, not a missing one', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockQueryOne.mockResolvedValueOnce({ dob: ADULT_DOB });
    mockList.mockResolvedValueOnce([FULL_HOLD]);
    await expect((await GET(getRequest('?past=1'))).json()).resolves.toEqual({ ok: true, hold: null, past_holds: [] });
  });

  // Overwatch's check (1) on #2664: exactly today's answer for each of these, ?past=1 or not.
  test.each([
    ['a minor (17)', { dob: '2009-06-01' }],
    ['a child', { dob: '2016-03-04' }],
    ['an athlete with no date of birth on file', { dob: null }],
    ['an unreadable date of birth', { dob: 'not-a-date' }],
    ['no live athlete row', null],
  ])('%s gets exactly today\'s answer with ?past=1, and no past hold is read', async (_name, row) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockQueryOne.mockResolvedValueOnce(row);
    await expect((await GET(getRequest('?past=1'))).json()).resolves.toEqual(TODAY);
    expect(mockList).not.toHaveBeenCalled();
  });

  test('a minor WITH an active hold sends ?past=1 and gets exactly today\'s answer, the hold included', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockGetActive.mockResolvedValueOnce(FULL_HOLD);
    const today = await (await GET(getRequest())).json();
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockGetActive.mockResolvedValueOnce(FULL_HOLD);
    mockQueryOne.mockResolvedValueOnce({ dob: '2009-06-01' });
    const withPast = await GET(getRequest('?past=1'));
    expect(withPast.status).toBe(200);
    expect(await withPast.json()).toEqual(today);
    expect(today.hold).toMatchObject({ athlete_explanation: 'We are giving your head time to heal.' });
    expect(mockList).not.toHaveBeenCalled();
  });

  test.each([
    ['the age read throws', () => mockQueryOne.mockRejectedValueOnce(new Error('connection reset'))],
    ['the past-hold read throws for an adult', () => {
      mockQueryOne.mockResolvedValueOnce({ dob: ADULT_DOB });
      mockList.mockRejectedValueOnce(new Error('connection reset'));
    }],
  ])('when %s, ?past=1 still gets exactly today\'s answer with the current hold, and no past_holds key', async (_name, arrange) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockGetActive.mockResolvedValueOnce(FULL_HOLD);
    arrange();
    const response = await GET(getRequest('?past=1'));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(Object.keys(payload).sort()).toEqual(['hold', 'ok']);
    expect(payload.hold).toMatchObject({ athlete_explanation: 'We are giving your head time to heal.' });
  });

  test('an adult who does not send ?past=1 gets today\'s answer, and no age is read', async () => {
    for (const params of ['', '?past=0', '?past=true']) {
      mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
      await expect((await GET(getRequest(params))).json()).resolves.toEqual(TODAY);
    }
    expect(mockQueryOne).not.toHaveBeenCalled();
    expect(mockList).not.toHaveBeenCalled();
  });

  test('a parent with ?past=1 gets today\'s answer for an adult child and a minor alike; no age is read', async () => {
    for (const child of ['ATH-ADULT', 'ATH-MINOR']) {
      mockRequirePrincipal.mockResolvedValueOnce(principal('parent'));
      mockGuardianIds.mockResolvedValueOnce(['ATH-ADULT', 'ATH-MINOR']);
      await expect((await GET(getRequest(`?athlete_id=${child}&past=1`))).json()).resolves.toEqual(TODAY);
    }
    expect(mockQueryOne).not.toHaveBeenCalled();
    expect(mockList).not.toHaveBeenCalled();
  });
});
