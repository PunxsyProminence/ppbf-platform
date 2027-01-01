import { NextRequest } from 'next/server';

import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { query, queryOne, withTransaction } from '@/src/server/pilot/db';
import { checksOf, pairsNeeded, pointsNeeded } from '@/src/server/pilot/gapOutcomeResults';
import type { GapOutcome } from '@/src/server/pilot/gapOutcome';
import { requirePrincipal } from '@/src/server/pilot/http';

// The states and refusals that need a real database are in
// src/server/pilot/gapOutcomeResults.pg.test.ts. Here: the order of the checks,
// the two states the check-in table itself prevents, and the derived figures.

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/access', () => ({ assertActorCanAccessAthlete: jest.fn() }));
jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn((fn: (client: unknown) => unknown) => fn({ query: jest.fn() })),
  readOnClient: jest.fn((_client: unknown, fn: () => unknown) => fn()),
  sanitizedSqlState: jest.fn(),
}));

const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

function as(role: string): void {
  (requirePrincipal as jest.Mock).mockResolvedValue({
    accountId: 'acct-1', role, organizationId: 'org-1', athleteId: null, sessionToken: 'token', authProvider: 'microsoft',
  } as PilotPrincipal);
}

const get = (search = '?athlete_id=ath-1') => GET(new NextRequest(`http://localhost/api/pilot/progression/gap-outcomes${search}`));

function stored(readings: { observed_at: string; value: number | null }[]): void {
  mockQueryOne.mockImplementation(async (sql: string) => (sql.includes('clock_timestamp') ? { now: new Date() } : { live: 1 }));
  mockQuery.mockImplementation(async (sql: string) => {
    if (sql.includes('athlete_check_ins')) return readings;
    if (sql.includes('learning_policies')) return [];
    if (sql.includes('delivered_on')) {
      return [{ gap_id: 'gap-1', start_day: '2026-10-12', start_day_version: 1, start_day_changed: false, change_pending: false }];
    }
    return [{
      gap_id: 'gap-1',
      detected_from: 'deterministic_rule:load_up_wellness_down',
      detection_data: { energy_recent_avg: 2.5, evaluated_on: '2026-10-10' },
      created_at: null,
    }];
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAccess.mockResolvedValue(undefined);
  as('coach');
});

test('signed out is 401, and nothing is read', async () => {
  (requirePrincipal as jest.Mock).mockRejectedValue(new Error('Unauthorized'));
  expect((await get()).status).toBe(401);
  expect(mockAccess).not.toHaveBeenCalled();
});

test.each(['athlete', 'parent', 'volunteer', 'board', 'platform_owner'])('%s is refused before the athlete is looked up', async (role) => {
  as(role);
  expect((await get()).status).toBe(403);
  expect(mockAccess).not.toHaveBeenCalled();
  expect(withTransaction).not.toHaveBeenCalled();
});

test('no athlete_id is a 400', async () => {
  expect((await get('')).status).toBe(400);
});

test('a refused athlete is the plain 404, with nothing read or written', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockAccess.mockRejectedValue(new Error('Forbidden: athlete does not belong to organization'));
  const response = await get();
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'Not found' });
  expect(withTransaction).not.toHaveBeenCalled();
  warn.mockRestore();
});

test('a database fault in the access check is a 500, not a 404', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  mockAccess.mockRejectedValue(new Error('connection lost'));
  expect((await get()).status).toBe(500);
  error.mockRestore();
});

test.each([
  ['DUPLICATE_DAY', [{ observed_at: '2026-10-13', value: 4 }, { observed_at: '2026-10-13', value: 2 }]],
  ['UNREADABLE_DATA', [{ observed_at: '2026-10-13', value: 9 }]],
])('%s is given as it is', async (reason, readings) => {
  stored(readings);
  const response = await get();
  expect(response.status).toBe(200);
  expect((await response.json()).items).toMatchObject([{ gap_id: 'gap-1', outcome: 'unassessed', reasons: [reason], checks: null }]);
});

test('no answer may be cached: 200, 400, 401, 403, 404 and 500', async () => {
  const quiet = [jest.spyOn(console, 'warn'), jest.spyOn(console, 'error')].map((spy) => spy.mockImplementation(() => {}));
  const statuses: number[] = [];
  const check = async (response: Promise<Response>) => {
    const { status, headers } = await response;
    statuses.push(status);
    expect(headers.get('Cache-Control')).toBe('private, no-store');
  };
  stored([]);
  await check(get());
  await check(get(''));
  mockAccess.mockRejectedValueOnce(new Error('Forbidden: athlete does not belong to organization'));
  await check(get());
  mockAccess.mockRejectedValueOnce(new Error('connection lost'));
  await check(get());
  as('parent');
  await check(get());
  (requirePrincipal as jest.Mock).mockRejectedValue(new Error('Unauthorized'));
  await check(get());
  expect(statuses).toEqual([200, 400, 404, 500, 403, 401]);
  quiet.forEach((spy) => spy.mockRestore());
});

test('the answer names the account that read: the caller’s own, and no other', async () => {
  stored([]);
  expect((await (await get()).json()).read_by_account_id).toBe('acct-1');
});

test.each([['2026-10-10', true], ['0000-10-10', false]])('an evaluation day of %s: can_record_start_day is %s, as the write judges it', async (evaluatedOn, can) => {
  stored([]);
  const rows = mockQuery.getMockImplementation()!;
  mockQuery.mockImplementation(async (sql: string) => {
    const found = await rows(sql);
    return found.map((row: Record<string, unknown>) => ('detection_data' in row
      ? { ...row, detection_data: { energy_recent_avg: 2.5, evaluated_on: evaluatedOn } } : row));
  });
  expect((await (await get()).json()).items).toMatchObject([{ gap_id: 'gap-1', evaluation_day: evaluatedOn, can_record_start_day: can }]);
});

test('the figures a check needs: to the half pair, and to the whole point', () => {
  expect(pairsNeeded(0.96, 25)).toBe(24);
  expect(pairsNeeded(0.961, 25)).toBe(24.5);
  expect(pairsNeeded(0.99, 25)).toBe(25);
  expect(pointsNeeded(0.05, 5)).toBe(5);
  expect(pointsNeeded(0.2, 5)).toBe(4);
  expect(pointsNeeded(0.01, 5)).toBeNull();
});

test('the figures come from the thresholds that came back with the verdict', () => {
  const judged = {
    outcome: 'no_improvement_shown',
    rulingC: {
      singleCase: { verdict: 'no_effect_detected', nonoverlap: { nap: 0.5, improvedPairs: 12.5, totalPairs: 25 } },
      dualCriterion: { verdict: 'no_effect', pointsBeyondBothLines: 1, afterPoints: 5, immediacy: false },
    },
    thresholds: { minimumNonoverlap: 0.8, dualCriterion: { alpha: 0.2 } },
  } as unknown as GapOutcome;
  expect(checksOf(judged)).toMatchObject({ singleCase: { needed: 20 }, dualCriterion: { pointsNeeded: 4, immediacy: false } });
  expect(checksOf({ ...judged, outcome: 'unassessed' })).toBeNull();
});
