import { NextRequest } from 'next/server';

import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { listBehaviourKeys } from '@/src/server/pilot/behaviourObservations';
import { requirePrincipal } from '@/src/server/pilot/http';
import { evaluatePatternStanding } from '@/src/server/pilot/patternStanding';

// Lane FPR-1's named pass/fail test (plan PunxsyProminence/ppbf-platform#2478):
// staff only, a refused athlete is a hidden 404, the response is a whitelist,
// the review point is a gym day that has ended, and no bar means no review.

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn() };
});
jest.mock('@/src/server/pilot/behaviourObservations', () => ({ listBehaviourKeys: jest.fn() }));
jest.mock('@/src/server/pilot/patternStanding', () => ({ evaluatePatternStanding: jest.fn() }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockKeys = listBehaviourKeys as jest.Mock;
const mockStanding = evaluatePatternStanding as jest.Mock;

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'acct-1', role: 'coach', organizationId: 'org-1', athleteId: undefined,
    sessionToken: 'token', authProvider: 'microsoft', ...overrides,
  } as PilotPrincipal;
}

const KEYS = [
  { behaviour_key: 'bk_a', label: 'Drops lead hand after jab', skill_id: 'SK-JAB-01', status: 'active', created_at: '2026-10-01' },
  { behaviour_key: 'bk_b', label: 'Squares up on exit', skill_id: 'SK-JAB-01', status: 'active', created_at: '2026-10-01' },
];
const BARS = { pattern: { policyId: 'pol-secret-1', version: 2 }, calibration: { policyId: 'pol-secret-2', version: 1 } };

/** An evaluation carrying every field the route must NOT pass on, with secret-looking values to scan for. */
function evaluation(athleteId: string, behaviourKey: string, codedChances: number) {
  return {
    organizationId: 'org-1', athleteId, behaviourKey, tier: codedChances > 0 ? 'emerging' : null,
    standings: {
      emerging: { met: codedChances > 0, shortfalls: [] },
      pattern: { met: false, shortfalls: ['sessions', 'observers'] },
      established: { met: false, shortfalls: ['sessions'] },
    },
    counts: {
      sessions: 3, codedChances, occurrences: 2, share: 0.5, contexts: 2, spanDays: 9, coaches: 2,
      doubleCodedShare: 0.25, trailingMisses: 0,
    },
    withheld: [],
    disputed: { attempts: codedChances > 0 ? 1 : 0, observationIds: ['obs-secret-1'] },
    uncountedDissent: { attempts: 0, observationIds: ['obs-secret-2'] },
    heldForRulingConflict: { attempts: 0, observationIds: ['obs-secret-3'] },
    singleObserver: false,
    calibrationBarInForce: true,
    unverifiedObservationIds: ['obs-secret-4'],
    unverifiedCounts: { codedChances: 0, occurrences: 0 },
    pairCalibrations: [{ observers: ['acct-secret-a', 'acct-secret-b'], pairedJudgments: 12, calibrated: true }],
    attribution: { secret: 'attribution-secret' },
    asOf: 'x',
    humanReviewRequired: true,
  };
}

function standing(behaviourKey: string, codedChances: number, athleteId = 'ath-1') {
  return { organizationId: 'org-1', athleteId, behaviourKey, asOf: 'x', bars: BARS, notEvaluated: null, evaluation: evaluation(athleteId, behaviourKey, codedChances) };
}

const URL_BASE = 'http://localhost/api/pilot/coach/behaviour-patterns';
const get = (query = '?athleteId=ath-1&reviewDate=2026-12-06') => GET(new NextRequest(`${URL_BASE}${query}`));

/** Every key anywhere in a JSON value. */
function keysOf(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((item) => keysOf(item, out));
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) { out.push(key); keysOf(item, out); }
  }
  return out;
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-07T15:00:00Z') }); // 10:00 at the gym on 7 December
  mockRequirePrincipal.mockResolvedValue(principal());
  mockAccess.mockResolvedValue(undefined);
  mockKeys.mockResolvedValue(KEYS);
  mockStanding.mockImplementation(async ({ behaviourKey }: { behaviourKey: string }) => standing(behaviourKey, behaviourKey === 'bk_a' ? 8 : 0));
});

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

test('athletes, parents, the board, the platform owner, volunteers and generic staff are refused (staff only)', async () => {
  for (const role of ['athlete', 'parent', 'board', 'platform_owner', 'volunteer', 'staff'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));
    expect((await get()).status).toBe(403);
  }
  expect(mockAccess).not.toHaveBeenCalled();
  expect(mockStanding).not.toHaveBeenCalled();
});

test('coach, organization_admin and admin are admitted, each through the athlete check', async () => {
  for (const role of ['coach', 'organization_admin', 'admin'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role }));
    expect((await get()).status).toBe(200);
  }
  expect(mockAccess).toHaveBeenCalledTimes(3);
  expect(mockAccess).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), 'ath-1');
});

test('an athlete the caller may not reach answers exactly as one that does not exist, and nothing is read', async () => {
  mockAccess.mockRejectedValue(new Error('Forbidden'));
  const response = await get();
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'Not found' });
  expect(mockKeys).not.toHaveBeenCalled();
  expect(mockStanding).not.toHaveBeenCalled();
});

test('the response is a whitelist: no report id, coach account id, coach-pair figure, policy id or note', async () => {
  const response = await get();
  expect(response.status).toBe(200);
  const body = await response.json();
  const seen = keysOf(body);
  for (const forbidden of ['pairCalibrations', 'observationIds', 'unverifiedObservationIds', 'policyId', 'attribution',
    'doubleCodedShare', 'observers', 'note', 'organizationId', 'athleteId']) {
    expect(seen).not.toContain(forbidden);
  }
  expect(JSON.stringify(body)).not.toMatch(/secret/);
  expect(body.bars).toEqual({ pattern: { version: 2 }, calibration: { version: 1 } });
  // Only the behaviour this athlete has readings of is listed, with its counts and the next level's needs.
  expect(body.behaviours).toHaveLength(1);
  expect(body.behaviours[0]).toMatchObject({
    behaviourKey: 'bk_a', label: 'Drops lead hand after jab', tier: 'emerging', disputedAttempts: 1,
    counts: { sessions: 3, codedChances: 8, occurrences: 2, share: 0.5, contexts: 2, spanDays: 9, coaches: 2, trailingMisses: 0 },
    standings: { pattern: { met: false, shortfalls: ['sessions', 'observers'] } },
  });
});

test('the review point is the end of a gym day that has ended; today, a future day or a non-date is refused', async () => {
  const body = await (await get()).json();
  expect(body.reviewDate).toBe('2026-12-06');
  expect(body.asOf).toBe('2026-12-07T04:59:59.999Z'); // midnight at the gym (EST), less one millisecond
  expect(mockStanding).toHaveBeenCalledWith({ organizationId: 'org-1', athleteId: 'ath-1', behaviourKey: 'bk_a', asOf: '2026-12-07T04:59:59.999Z' });

  // No date given: yesterday at the gym.
  expect((await (await get('?athleteId=ath-1')).json()).reviewDate).toBe('2026-12-06');

  mockStanding.mockClear();
  for (const day of ['2026-12-07', '2026-12-08', '2026-02-30', '06-12-2026', 'yesterday', '']) {
    expect((await get(`?athleteId=ath-1&reviewDate=${day}`)).status).toBe(400);
  }
  expect(mockStanding).not.toHaveBeenCalled();
});

test('the gym day follows the gym clock on the days the clocks change', async () => {
  // 8 March 2026 starts in EST and ends in EDT (a 23-hour day); 1 November the other way (25 hours).
  expect((await (await get('?athleteId=ath-1&reviewDate=2026-03-08')).json()).asOf).toBe('2026-03-09T03:59:59.999Z');
  expect((await (await get('?athleteId=ath-1&reviewDate=2026-11-01')).json()).asOf).toBe('2026-11-02T04:59:59.999Z');
  expect((await (await get('?athleteId=ath-1&reviewDate=2026-06-30')).json()).asOf).toBe('2026-07-01T03:59:59.999Z');
});

test('with no pattern bar in force it says so once, lists nothing and reads no further behaviour', async () => {
  mockStanding.mockResolvedValue({
    organizationId: 'org-1', athleteId: 'ath-1', behaviourKey: 'bk_a', asOf: 'x',
    bars: { pattern: null, calibration: null }, notEvaluated: 'no_pattern_bar_in_force', evaluation: null,
  });
  const body = await (await get()).json();
  expect(body).toMatchObject({ ok: true, notEvaluated: 'no_pattern_bar_in_force', behaviours: [], bars: { pattern: null, calibration: null } });
  expect(mockStanding).toHaveBeenCalledTimes(1);
});

test('an evaluation for another athlete is never passed on', async () => {
  mockStanding.mockImplementation(async ({ behaviourKey }: { behaviourKey: string }) => standing(behaviourKey, 8, 'ath-OTHER'));
  const response = await get();
  expect(response.status).toBe(500);
  expect(JSON.stringify(await response.json())).not.toMatch(/Drops lead hand|ath-OTHER/);
});

test('a missing athleteId is a 400 before anything is read', async () => {
  expect((await get('?reviewDate=2026-12-06')).status).toBe(400);
  expect(mockAccess).not.toHaveBeenCalled();
});
