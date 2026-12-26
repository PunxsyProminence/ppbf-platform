import { NextRequest } from 'next/server';

import { GET, PATCH, POST } from './route';
import { accessibleAthleteIds, assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { requirePrincipal } from '@/src/server/pilot/http';
import {
  createProtocol,
  listProtocols,
  listProtocolVersions,
  getProtocolAthlete,
  reviseProtocol,
  retireProtocol,
} from '@/src/server/pilot/interventionProtocols';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return {
    ...actual,
    assertActorCanAccessAthlete: jest.fn(),
    accessibleAthleteIds: jest.fn().mockResolvedValue(new Set()),
  };
});

jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

jest.mock('@/src/server/pilot/interventionProtocols', () => {
  const actual = jest.requireActual('@/src/server/pilot/interventionProtocols');
  return {
    ...actual,
    createProtocol: jest.fn(),
    listProtocols: jest.fn(),
    listProtocolVersions: jest.fn(),
    getProtocolAthlete: jest.fn(),
    reviseProtocol: jest.fn(),
    retireProtocol: jest.fn(),
  };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockAccessible = accessibleAthleteIds as jest.Mock;
const mockListProtocols = listProtocols as jest.Mock;
const mockListVersions = listProtocolVersions as jest.Mock;
const mockCreate = createProtocol as jest.Mock;
const mockRevise = reviseProtocol as jest.Mock;
const mockRetire = retireProtocol as jest.Mock;
const mockGetProtocol = getProtocolAthlete as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;

// The athlete gate is permissive by default so each test states its own
// access decision rather than inheriting the previous test's --
// clearAllMocks clears calls, not implementations.
beforeEach(() => {
  mockAccess.mockResolvedValue(undefined);
  mockAccessible.mockResolvedValue(new Set());
  mockListProtocols.mockResolvedValue([]);
  mockListVersions.mockResolvedValue([]);
  // PATCH resolves the protocol before acting; default to an org-wide
  // protocol (athlete_id null), which is staff-authorized and skips the
  // athlete gate -- so the existing revise/retire tests are unchanged. The
  // gate has its own test with an athlete-specific protocol.
  mockGetProtocol.mockResolvedValue({ protocol_id: 'p-1', athlete_id: null });
});

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: undefined,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

const CONTENT = {
  title: 'Round-3 endurance block',
  target_problem: 'fades in round 3',
  hypothesis: 'aerobic capacity limits round-3 output',
  intervention_description: 'constrained 3-round intervals, twice weekly',
  expected_outcome: 'round-3 work rate holds within 10% of round 1',
};

const bodyRequest = (method: 'POST' | 'PATCH', body: Record<string, unknown>) =>
  new NextRequest('http://localhost/api/pilot/coach/intervention-protocols', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const getRequest = () => new NextRequest('http://localhost/api/pilot/coach/intervention-protocols');

test('athletes and parents cannot author or read protocols -- staff intent only', async () => {
  for (const role of ['athlete', 'parent', 'platform_owner'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role }));
    expect((await GET(getRequest())).status).toBeGreaterThanOrEqual(400);
    expect((await POST(bodyRequest('POST', CONTENT))).status).toBeGreaterThanOrEqual(400);
  }
  expect(mockCreate).not.toHaveBeenCalled();
});

test('a protocol is filed under the caller with the hypothesis fields carried and audited', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockCreate.mockResolvedValue({ protocol_id: 'p-1', lineage_id: 'p-1', version: 1, athlete_id: null });

  const response = await POST(bodyRequest('POST', {
    ...CONTENT,
    contradicting_evidence: 'round-3 output collapses identically at low RPE',
    intended_exposure: { rounds: 6, sessions: 2 },
  }));

  expect(response.status).toBe(200);
  expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({
    organizationId: 'org-1',
    createdByAccountId: 'acct-1',
    hypothesis: 'aerobic capacity limits round-3 output',
    contradictingEvidence: 'round-3 output collapses identically at low RPE',
    intendedExposure: { rounds: 6, sessions: 2 },
  }));
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
    event_type: 'create',
    entity_type: 'intervention_protocol',
    organization_id: 'org-1',
  }));
});

test('an invented exposure dimension or a dose scalar is a 400, not a stored metric', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));

  expect((await POST(bodyRequest('POST', { ...CONTENT, intended_exposure: { difficulty: 8.2 } }))).status).toBe(400);
  expect((await POST(bodyRequest('POST', { ...CONTENT, intended_exposure: { rounds: -2 } }))).status).toBe(400);
  expect(mockCreate).not.toHaveBeenCalled();
});

test('an athlete outside the organization is a hidden not-found, not a protocol', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  // The gate is granted here, so this 404 is the MODULE's hidden not-found
  // (mockCreate resolves null), not an access decision. The gate's own
  // refusal is the next test.
  mockAccess.mockResolvedValue(undefined);
  mockCreate.mockResolvedValue(null);

  expect((await POST(bodyRequest('POST', { ...CONTENT, athlete_id: 'ath-other-org' }))).status).toBe(404);
  expect(mockAudit).not.toHaveBeenCalled();
});

test('revise re-states full content and audits the supersession', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockRevise.mockResolvedValue({ protocol_id: 'p-2', lineage_id: 'p-1', version: 2 });

  const response = await PATCH(bodyRequest('PATCH', { action: 'revise', protocol_id: 'p-1', ...CONTENT }));

  expect(response.status).toBe(200);
  expect(mockRevise).toHaveBeenCalledWith(expect.objectContaining({ protocolId: 'p-1', revisedByAccountId: 'acct-1' }));
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
    details: expect.objectContaining({ action: 'revise', supersedes: 'p-1' }),
  }));
});

test('an unknown action is a 400; retire routes and audits', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockRetire.mockResolvedValue({ protocol_id: 'p-1', lineage_id: 'p-1', version: 1 });

  expect((await PATCH(bodyRequest('PATCH', { action: 'delete', protocol_id: 'p-1' }))).status).toBe(400);

  const response = await PATCH(bodyRequest('PATCH', { action: 'retire', protocol_id: 'p-1' }));
  expect(response.status).toBe(200);
  expect(mockRetire).toHaveBeenCalledWith('org-1', 'p-1');
});

test('a coach cannot retire or revise another coach\'s athlete-specific protocol', async () => {
  // POST gates an athlete-specific protocol on its athlete; PATCH did not, so
  // a coach could retire or revise any athlete-specific protocol in the org
  // by naming its id. The gate resolves the protocol and, when it is
  // athlete-specific, refuses before either action or its audit.
  mockRequirePrincipal.mockResolvedValue(principal({ accountId: 'acct-coach' }));
  mockGetProtocol.mockResolvedValue({ protocol_id: 'p-victim', athlete_id: 'ath-victim' });
  mockAccess.mockImplementation(async (_p: unknown, athleteId: string) => {
    if (athleteId === 'ath-victim') throw new Error('Forbidden: not your athlete');
  });

  const retire = await PATCH(bodyRequest('PATCH', { action: 'retire', protocol_id: 'p-victim' }));
  const revise = await PATCH(bodyRequest('PATCH', { action: 'revise', protocol_id: 'p-victim', ...CONTENT }));

  expect(retire.status).toBeGreaterThanOrEqual(400);
  expect(revise.status).toBeGreaterThanOrEqual(400);
  expect(mockAccess).toHaveBeenCalledWith(expect.anything(), 'ath-victim');
  expect(mockRetire).not.toHaveBeenCalled();
  expect(mockRevise).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

test('a PATCH naming a protocol id absent from the org is a hidden 404', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockGetProtocol.mockResolvedValue(null);
  const response = await PATCH(bodyRequest('PATCH', { action: 'retire', protocol_id: 'p-nope' }));
  expect(response.status).toBe(404);
  expect(mockRetire).not.toHaveBeenCalled();
});

test('a coach cannot file an athlete-specific protocol about an athlete who is not theirs', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockRejectedValue(new Error('Forbidden: coach not assigned to athlete'));

  const response = await POST(bodyRequest('POST', { ...CONTENT, athlete_id: 'ath-not-mine' }));

  expect(response.status).toBe(403);
  expect(mockCreate).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

test('the list returns gym-wide protocols plus only the athlete-specific ones the caller may reach', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockListProtocols.mockResolvedValueOnce([
    { protocol_id: 'p-doctrine', athlete_id: null },
    { protocol_id: 'p-mine', athlete_id: 'ath-mine' },
    { protocol_id: 'p-theirs', athlete_id: 'ath-theirs' },
  ]);
  mockAccessible.mockResolvedValueOnce(new Set(['ath-mine']));

  const response = await GET(getRequest());

  expect(response.status).toBe(200);
  expect(mockAccessible).toHaveBeenCalledWith(
    expect.objectContaining({ accountId: 'acct-1', role: 'coach' }),
    ['ath-mine', 'ath-theirs'],
  );
  const payload = (await response.json()) as { items: Array<{ protocol_id: string }> };
  expect(payload.items.map((item) => item.protocol_id)).toEqual(['p-doctrine', 'p-mine']);
});

// THE LINEAGE READ (CAP-G-016, lane ICOMP-1). ?lineage_id= returns every
// version of one protocol for the comparison panel, through the same role
// gate and the same athlete filter as the list.
describe('GET ?lineage_id= (every version of one protocol)', () => {
  const lineageRequest = (lineageId: string) =>
    new NextRequest(`http://localhost/api/pilot/coach/intervention-protocols?lineage_id=${encodeURIComponent(lineageId)}`);

  test('reads the lineage in the caller organization, not the list', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockListVersions.mockResolvedValue([
      { protocol_id: 'p-1', lineage_id: 'p-1', version: 1, status: 'superseded', athlete_id: null },
      { protocol_id: 'p-2', lineage_id: 'p-1', version: 2, status: 'active', athlete_id: null },
    ]);

    const response = await GET(lineageRequest('p-1'));

    expect(response.status).toBe(200);
    expect(mockListVersions).toHaveBeenCalledWith('org-1', 'p-1');
    expect(mockListProtocols).not.toHaveBeenCalled();
    const { items } = (await response.json()) as { items: Array<{ protocol_id: string }> };
    expect(items.map((row) => row.protocol_id)).toEqual(['p-1', 'p-2']);
  });

  test("an athlete's versions are kept only when the caller may reach that athlete", async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockListVersions.mockResolvedValue([
      { protocol_id: 'p-1', lineage_id: 'p-1', version: 1, status: 'superseded', athlete_id: 'ath-1' },
      { protocol_id: 'p-2', lineage_id: 'p-1', version: 2, status: 'active', athlete_id: 'ath-1' },
    ]);
    mockAccessible.mockResolvedValue(new Set());

    const response = await GET(lineageRequest('p-1'));

    expect(response.status).toBe(200);
    expect(mockAccessible).toHaveBeenCalledWith(expect.anything(), ['ath-1', 'ath-1']);
    expect(((await response.json()) as { items: unknown[] }).items).toEqual([]);
  });

  test('athletes, parents and the platform owner cannot read a lineage', async () => {
    for (const role of ['athlete', 'parent', 'platform_owner'] as const) {
      mockRequirePrincipal.mockResolvedValue(principal({ role }));
      expect((await GET(lineageRequest('p-1'))).status).toBeGreaterThanOrEqual(400);
    }
    expect(mockListVersions).not.toHaveBeenCalled();
  });

  test('a blank lineage_id is the plain list, unchanged', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    await GET(lineageRequest('  '));
    expect(mockListProtocols).toHaveBeenCalledWith('org-1');
    expect(mockListVersions).not.toHaveBeenCalled();
  });
});

describe('the behaviour a protocol targets (SIA-05)', () => {
  const writes: Array<[string, (body: Record<string, unknown>) => Promise<Response>, jest.Mock]> = [
    ['filing', (body) => POST(bodyRequest('POST', { ...CONTENT, ...body })), mockCreate],
    ['revising', (body) => PATCH(bodyRequest('PATCH', { action: 'revise', protocol_id: 'p-1', ...CONTENT, ...body })), mockRevise],
  ];

  test.each(writes)('%s hands the module the name, null for none, and nothing when it is left out', async (_label, write, mock) => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mock.mockResolvedValue({ protocol_id: 'p-1', lineage_id: 'p-1', version: 1, athlete_id: null });
    expect((await write({ behaviour_key: 'hands_drop' })).status).toBe(200);
    expect(mock.mock.lastCall[0].behaviourKey).toBe('hands_drop');
    await write({ behaviour_key: null });
    expect(mock.mock.lastCall[0].behaviourKey).toBeNull();
    await write({});
    expect(mock.mock.lastCall[0].behaviourKey).toBeUndefined();
  });

  test.each(writes)('%s refuses a blank name or one that is not text', async (_label, write, mock) => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    for (const behaviour_key of ['', '   ', 7, ['hands_drop']]) {
      expect((await write({ behaviour_key })).status).toBe(400);
    }
    expect(mock).not.toHaveBeenCalled();
  });
});
