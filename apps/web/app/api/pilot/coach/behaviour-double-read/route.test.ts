import { NextRequest } from 'next/server';

import { GET } from './route';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { listBehaviourKeys, listBehaviourReadingsForEvaluation } from '@/src/server/pilot/behaviourObservations';
import { requirePrincipal } from '@/src/server/pilot/http';
import * as gymTime from '@/src/lib/gymTime';
import { APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_PATTERN_FORMATION_V1 } from '@/src/server/pilot/learningPolicyApprovedV1';
import { listActiveLearningPolicies } from '@/src/server/pilot/learningPolicies';
import { activeStaffIds, pairDoubleReadShares } from '@/src/server/pilot/pairDoubleReadShare';
import { staffNamesByAccount } from '@/src/server/pilot/staffNameLookup';

// ALGO-PAIR-SHARE-WARN: staff only, the caller's own pairs only, a whitelist
// answer as of the last closed gym day, and a read that fails is never "none".

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/behaviourObservations', () => ({ listBehaviourKeys: jest.fn(), listBehaviourReadingsForEvaluation: jest.fn() }));
jest.mock('@/src/server/pilot/learningPolicies', () => {
  const actual = jest.requireActual('@/src/server/pilot/learningPolicies');
  return { ...actual, listActiveLearningPolicies: jest.fn() };
});
jest.mock('@/src/server/pilot/pairDoubleReadShare', () => ({ pairDoubleReadShares: jest.fn(), activeStaffIds: jest.fn() }));
jest.mock('@/src/server/pilot/staffNameLookup', () => ({ staffNamesByAccount: jest.fn() }));

const mockPrincipal = requirePrincipal as jest.Mock;
const mockKeys = listBehaviourKeys as jest.Mock;
const mockReadings = listBehaviourReadingsForEvaluation as jest.Mock;
const mockPolicies = listActiveLearningPolicies as jest.Mock;
const mockShares = pairDoubleReadShares as jest.Mock;
const mockStaff = activeStaffIds as jest.Mock;
const mockNames = staffNamesByAccount as jest.Mock;

const principal = (overrides: Partial<PilotPrincipal> = {}) => ({
  accountId: 'acct-me', role: 'coach', organizationId: 'org-1', athleteId: undefined,
  sessionToken: 'token', authProvider: 'microsoft', ...overrides,
}) as PilotPrincipal;

const policy = (kind: string, parameters: unknown) => ({ policy_id: `pol-secret-${kind}`, policy_kind: kind, status: 'active', version: 1, parameters });
const PATTERN = policy('pattern_formation', APPROVED_PATTERN_FORMATION_V1);
const CALIBRATION = policy('observer_calibration', APPROVED_OBSERVER_CALIBRATION_V1);
const share = (other: string, state = 'room') => ({ observers: ['acct-me', other].sort(), sharedSessions: 9, sessions: 30, moreAllowed: 15, state });

const get = () => GET(new NextRequest('http://localhost/api/pilot/coach/behaviour-double-read'));

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-07T15:00:00Z') }); // 10:00 at the gym on 7 December
  mockPrincipal.mockResolvedValue(principal());
  mockPolicies.mockResolvedValue([PATTERN, CALIBRATION]);
  mockKeys.mockResolvedValue([{ behaviour_key: 'bk_a', label: 'Drops lead hand' }, { behaviour_key: 'bk_b', label: 'Squares up' }]);
  mockReadings.mockResolvedValue([]);
  mockShares.mockImplementation(({ behaviourKey }: { behaviourKey: string }) => (behaviourKey === 'bk_a' ? [share('acct-them'), share('acct-gone')] : []));
  mockStaff.mockResolvedValue(new Set(['acct-them']));
  mockNames.mockResolvedValue(new Map([['acct-them', 'Sam Example']]));
});

afterEach(() => {
  jest.useRealTimers();
  jest.resetAllMocks();
});

test.each(['athlete', 'parent', 'board', 'platform_owner', 'volunteer', 'staff'])('%s is refused and nothing is read', async (role) => {
  mockPrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));
  expect((await get()).status).toBe(403);
  expect(mockPolicies).not.toHaveBeenCalled();
  expect(mockReadings).not.toHaveBeenCalled();
});

test.each(['coach', 'organization_admin', 'admin'])('%s is admitted', async (role) => {
  mockPrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));
  expect((await get()).status).toBe(200);
});

test('the answer is the whole whitelist: own pairs with a current colleague, as of the last closed gym day', async () => {
  const response = await get();
  expect(response.headers.get('cache-control')).toBe('no-store');
  const body = await response.json();
  expect(body).toEqual({
    ok: true, asOfDay: '2026-12-06', notEvaluated: null, calibrationBarInForce: true,
    minimumShare: 0.2, windowDays: 84,
    pairs: [{ behaviour: 'Drops lead hand', colleague: 'Sam Example', sharedSessions: 9, sessions: 30, moreAllowed: 15, state: 'room' }],
  });
  expect(JSON.stringify(body)).not.toMatch(/acct-|pol-secret|bk_/);
  // The gym and the asking account are the session's; the day is judged at its end.
  expect(mockShares).toHaveBeenCalledWith(expect.objectContaining({
    organizationId: 'org-1', accountId: 'acct-me', asOf: '2026-12-07T04:59:59.999Z',
  }));
  expect(mockReadings).toHaveBeenCalledWith('org-1', 'bk_a');
});

test('the gym clock is read once: a request that crosses gym midnight still names and counts one day', async () => {
  jest.setSystemTime(new Date('2026-12-07T04:59:59.999Z')); // 23:59:59.999 at the gym on 6 December
  const real = jest.requireActual<typeof gymTime>('@/src/lib/gymTime').addGymDays;
  const spy = jest.spyOn(gymTime, 'addGymDays').mockImplementation((...args) => {
    const result = real(...args);
    jest.setSystemTime(new Date('2026-12-07T05:00:00.000Z')); // midnight passes while the request runs
    return result;
  });
  try {
    await expect((await get()).json()).resolves.toMatchObject({ asOfDay: '2026-12-05' });
    expect(mockShares).toHaveBeenCalledWith(expect.objectContaining({ asOf: '2026-12-06T04:59:59.999Z' }));
  } finally {
    spy.mockRestore();
  }
});

test('no calibrated pair: an empty list', async () => {
  mockShares.mockReturnValue([]);
  await expect((await get()).json()).resolves.toMatchObject({ ok: true, pairs: [], calibrationBarInForce: true });
  expect(mockNames).toHaveBeenCalledWith('org-1', []);
});

test.each([
  ['no pattern bar', [CALIBRATION], 'no_pattern_bar_in_force', true],
  ['an unreadable pattern bar', [policy('pattern_formation', {}), CALIBRATION], 'pattern_bar_unreadable', true],
  ['an unreadable calibration bar', [PATTERN, policy('observer_calibration', {})], 'calibration_bar_unreadable', true],
  ['no calibration bar', [PATTERN], null, false],
])('%s: said, and no report is read', async (_name, policies, notEvaluated, calibrationBarInForce) => {
  mockPolicies.mockResolvedValue(policies);
  await expect((await get()).json()).resolves.toMatchObject({ ok: true, notEvaluated, calibrationBarInForce, pairs: [] });
  expect(mockReadings).not.toHaveBeenCalled();
});

test('a read that fails is an error, never an empty list', async () => {
  mockReadings.mockRejectedValue(new Error('db down'));
  const response = await get();
  expect(response.status).toBe(500);
  expect(await response.json()).not.toHaveProperty('pairs');
});
