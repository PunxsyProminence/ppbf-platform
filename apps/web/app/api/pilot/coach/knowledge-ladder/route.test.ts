import { NextRequest } from 'next/server';

import { POST } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { listBehaviourKeys } from '@/src/server/pilot/behaviourObservations';
import { ConflictError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';
import { writePatternSnapshots } from '@/src/server/pilot/knowledgeLadderWriter';

// SHADOW build item 14, the route: off by default (a plain 404 before anything is read), staff of this gym only (#2967 release
// gate 2), a refused athlete is a hidden 404, the gym is the session's, and the answer carries no ladder row.

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn() };
});
jest.mock('@/src/server/pilot/behaviourObservations', () => ({ listBehaviourKeys: jest.fn() }));
jest.mock('@/src/server/pilot/knowledgeLadderWriter', () => {
  const actual = jest.requireActual('@/src/server/pilot/knowledgeLadderWriter');
  return { ...actual, writePatternSnapshots: jest.fn() };
});

const mockPrincipal = requirePrincipal as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockKeys = listBehaviourKeys as jest.Mock;
const mockWrite = writePatternSnapshots as jest.Mock;
const SWITCH = 'PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER';

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'acct-1', role: 'coach', organizationId: 'org-1', athleteId: undefined,
    sessionToken: 'token', authProvider: 'microsoft', ...overrides,
  } as PilotPrincipal;
}

const post = (body: unknown) => POST(new NextRequest('http://localhost/api/pilot/coach/knowledge-ladder', {
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
}));

beforeEach(() => {
  jest.clearAllMocks();
  process.env[SWITCH] = 'true';
  mockPrincipal.mockResolvedValue(principal());
  mockAccess.mockResolvedValue(undefined);
  mockKeys.mockResolvedValue([{ behaviour_key: 'bk_a' }, { behaviour_key: 'bk_b' }]);
  mockWrite.mockResolvedValue({
    notEvaluated: null,
    writes: [
      { behaviourKey: 'bk_a', outcome: 'written', superseded: 1, snapshotId: 'never-returned' },
      { behaviourKey: 'bk_b', outcome: 'no_readings', superseded: 0 },
    ],
  });
});

afterAll(() => {
  delete process.env[SWITCH];
});

test.each([undefined, '', 'false', 'TRUE', '1'])('switch %p: a plain 404 once the session is known, before anything is read or written', async (value) => {
  if (value === undefined) delete process.env[SWITCH];
  else process.env[SWITCH] = value;
  const response = await post({ athleteId: 'ath-1' });
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'Not found' });
  expect(mockPrincipal).toHaveBeenCalled();
  expect(mockAccess).not.toHaveBeenCalled();
  expect(mockKeys).not.toHaveBeenCalled();
  expect(mockWrite).not.toHaveBeenCalled();
});

test.each(['parent', 'athlete', 'platform_owner', 'board', 'volunteer', 'staff'])('%s is refused (403) and nothing is written', async (role) => {
  mockPrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));
  const response = await post({ athleteId: 'ath-1' });
  expect(response.status).toBe(403);
  expect(mockWrite).not.toHaveBeenCalled();
});

test.each(['coach', 'organization_admin', 'admin'])('%s writes every behaviour of the session\'s gym at the review point', async (role) => {
  mockPrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'], organizationId: 'org-session' }));
  const response = await post({ athleteId: 'ath-1', organizationId: 'org-other' });
  expect(response.status).toBe(200);
  expect(mockKeys).toHaveBeenCalledWith('org-session');
  expect(mockWrite).toHaveBeenCalledTimes(1);
  const [input] = mockWrite.mock.calls[0];
  expect(input).toEqual({ organizationId: 'org-session', athleteId: 'ath-1', behaviourKeys: ['bk_a', 'bk_b'], asOf: expect.any(String) });
  // The end of a gym day that has ended: never later than now.
  expect(Date.parse(input.asOf)).toBeLessThan(Date.now());
  const body = await response.json();
  expect(body).toEqual({
    ok: true,
    reviewDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    asOf: input.asOf,
    notEvaluated: null,
    writes: [{ behaviourKey: 'bk_a', outcome: 'written', superseded: 1 }, { behaviourKey: 'bk_b', outcome: 'no_readings', superseded: 0 }],
  });
});

test('one behaviour when named; a behaviour of no gym of the caller\'s is a 400 and nothing is written', async () => {
  await post({ athleteId: 'ath-1', behaviourKey: 'bk_b' });
  expect(mockWrite.mock.calls[0][0].behaviourKeys).toEqual(['bk_b']);
  mockWrite.mockClear();
  const response = await post({ athleteId: 'ath-1', behaviourKey: 'bk_other_gym' });
  expect(response.status).toBe(400);
  expect(mockWrite).not.toHaveBeenCalled();
});

test('an athlete the caller may not reach is a hidden 404, and nothing is written', async () => {
  mockAccess.mockRejectedValue(new Error('Forbidden: coach cannot access this athlete'));
  const response = await post({ athleteId: 'ath-elsewhere' });
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'Not found' });
  expect(mockWrite).not.toHaveBeenCalled();
});

test.each([[{}], [{ athleteId: '' }], [{ athleteId: 7 }], [{ athleteId: 'x'.repeat(301) }], [{ athleteId: 'ath-1', behaviourKey: '' }], [{ athleteId: 'ath-1', behaviourKey: 3 }], [null], [['ath-1']]])(
  'a malformed body %p is a 400 and nothing is written',
  async (body) => {
    const response = await post(body);
    expect(response.status).toBe(400);
    expect(mockWrite).not.toHaveBeenCalled();
  },
);

test('a busy subject answers 409 with the writer\'s code', async () => {
  mockWrite.mockRejectedValue(new ConflictError('busy', 'KNOWLEDGE_LADDER_BUSY'));
  const response = await post({ athleteId: 'ath-1' });
  expect(response.status).toBe(409);
  expect((await response.json()).code).toBe('KNOWLEDGE_LADDER_BUSY');
});

test('some behaviours saved and one busy: a 200 naming each behaviour\'s outcome, the busy one included', async () => {
  mockWrite.mockResolvedValue({
    notEvaluated: null,
    writes: [{ behaviourKey: 'bk_a', outcome: 'written', superseded: 0 }, { behaviourKey: 'bk_b', outcome: 'busy', superseded: 0 }],
  });
  const response = await post({ athleteId: 'ath-1' });
  expect(response.status).toBe(200);
  expect((await response.json()).writes).toEqual([
    { behaviourKey: 'bk_a', outcome: 'written', superseded: 0 },
    { behaviourKey: 'bk_b', outcome: 'busy', superseded: 0 },
  ]);
});
