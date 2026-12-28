/**
 * SHADOW U5 design 7.2: one instant for the confirm re-check and the stamp.
 * The real route, re-check and every read run; only the database and the
 * sign-in are mocked. The clock is moved a day on after each read, so anything
 * that asks for the time itself lands on the wrong day.
 */
import { NextRequest } from 'next/server';

import { POST } from './route';
import { gymDayIso } from '@/src/lib/gymTime';
import { query, queryOne, readOnClient, withTransaction } from '@/src/server/pilot/db';
import { getDatedTransferReadout, transferCutoff } from '@/src/server/pilot/falseProgress';
import { requirePrincipal } from '@/src/server/pilot/http';
import { getPerformanceRollup } from '@/src/server/pilot/performanceAnalytics';
import {
  deriveFromInputs,
  deriveSuggestions,
  getStalledAssignments,
  type SuggestionInputs,
} from '@/src/server/pilot/progressionSuggestions';
import { assertSuggestionStillConfirmable, getSuggestionBoard } from '@/src/server/pilot/suggestionBoard';

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
// No database here: its clock reads what this process's (faked) clock reads.
jest.mock('@/src/server/pilot/databaseClock', () => ({
  databaseNow: jest.fn(async () => new Date()),
}));
jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(),
  readOnClient: jest.fn((_client: unknown, fn: () => Promise<unknown>) => fn()),
}));

const mockQuery = query as jest.Mock;
const STALLED = [{ athlete_id: 'ath-1', stalled_count: 2, oldest_due_date: '2026-12-01', newest_due_date: '2026-12-02' }];
const [CARD] = deriveSuggestions([], STALLED, new Map(), [], [], [], [], new Map(), '2026-12-23');

type Read = { sql: string; params: unknown[] };
let reads: Read[];
let inserted: unknown[] | undefined;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'], now: new Date('2026-06-01T12:00:00Z') });
  reads = [];
  inserted = undefined;
  mockQuery.mockImplementation(async (sql: string, params: unknown[]) => {
    reads.push({ sql, params });
    jest.setSystemTime(new Date(Date.now() + 86_400_000));
    return sql.includes('stalled_count') ? STALLED : [];
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

const read = (marker: string) => {
  const found = reads.filter((r) => r.sql.includes(marker));
  expect(found).toHaveLength(1);
  return found[0].params;
};
const dayShift = (day: string, delta: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);

test.each([
  ['23:59:59 at the gym, already the next day in UTC', '2026-12-24T04:59:59.000Z', '2026-12-23'],
  ['gym midnight', '2026-12-24T05:00:00.000Z', '2026-12-24'],
])('%s: every time-dependent read and the stamp are one gym day', async (_name, instant, day) => {
  (requirePrincipal as jest.Mock).mockResolvedValue({
    accountId: 'acct-1', role: 'coach', organizationId: 'org-1', athleteId: null,
  });
  (queryOne as jest.Mock).mockResolvedValue({ athlete_id: 'ath-1' });
  (withTransaction as jest.Mock).mockImplementation(async (fn: (client: unknown) => Promise<unknown>) => fn({
    query: async (sql: string, params: unknown[]) => {
      // The instant is taken after the lock, so the clock reads it from here.
      if (sql.includes('pg_advisory_xact_lock')) jest.setSystemTime(new Date(instant));
      if (sql.includes('insert into pilot.progression_gaps')) inserted = params;
      return { rows: [{ gap_id: 'g' }] };
    },
  }));

  // And a day on before the first read starts, so no read can get the right
  // day from the clock.
  (readOnClient as jest.Mock).mockImplementationOnce((_client: unknown, fn: () => Promise<unknown>) => {
    jest.setSystemTime(new Date(Date.now() + 86_400_000));
    return fn();
  });

  const res = await POST(new NextRequest('http://localhost/api/pilot/progression/gaps', {
    method: 'POST',
    body: JSON.stringify({
      athlete_id: 'ath-1', gap_type: CARD.gap_type, gap_description: CARD.suggested_description,
      detected_from: `deterministic_rule:${CARD.rule}`, detection_data: CARD.evidence,
    }),
  }));
  expect(res.status).toBe(201);
  expect(JSON.parse(inserted![9] as string)).toEqual({ ...CARD.evidence, evaluated_on: day });

  // The four reads handed an instant.
  expect(read('as week_load')[3]).toBe(instant);
  expect(read('window_days')[3]).toBe(instant);
  expect(read('energy_recent_avg')[2]).toBe(instant);
  // The transfer window: 60 whole days back from the instant, up to the instant.
  expect(read('v_training_attempts_effective').slice(5)).toEqual([transferCutoff(new Date(instant)).toISOString(), instant]);
  // Stalled assignments: the gym day itself.
  expect(read('stalled_count')[2]).toBe(day);
  // The rollup: a 28-day window ending that day.
  expect(read('sessions_total').slice(2)).toEqual([dayShift(day, -27), day]);
  expect(read('readiness_early_avg').slice(2)).toEqual([dayShift(day, -27), dayShift(day, -13), instant]);
  expect(read('training_days_recorded_early').slice(2)).toEqual([dayShift(day, -27), dayShift(day, -13), day]);
  expect(read('active_assignments').slice(2)).toEqual([dayShift(day, -27), instant]);

  // No read may ask the database for the time, except as the unused fallback.
  for (const { sql } of reads) {
    expect(sql.replace(/coalesce\(\$\d::\w+, now\(\)(::date| - make_interval\(days => \$\d\))?\)/g, '')).not.toMatch(/\bnow\(\)|current_date|current_timestamp/i);
  }
});

describe('without an asOf, each widened function behaves as before', () => {
  const NOW = '2026-12-24T04:59:59.000Z';
  beforeEach(() => {
    jest.setSystemTime(new Date(NOW));
    // The clock stays put here.
    mockQuery.mockImplementation(async (sql: string, params: unknown[]) => {
      reads.push({ sql, params });
      return sql.includes('stalled_count') ? STALLED : [];
    });
  });

  test('the rollup takes the current gym day', async () => {
    await getPerformanceRollup('org-1', ['ath-1'], 28);
    expect(read('sessions_total').slice(2)).toEqual([dayShift('2026-12-23', -27), null]);
    expect(read('readiness_early_avg')[4]).toBeNull();
    expect(read('training_days_recorded_early')[4]).toBeNull();
    expect(read('active_assignments')[3]).toBeNull();
  });

  test('stalled assignments and transfer evidence keep the database clock', async () => {
    await getStalledAssignments('org-1', ['ath-1']);
    await getDatedTransferReadout('org-1', 'ath-1');
    expect(read('stalled_count')[2]).toBeNull();
    expect(read('stalled_count')).toHaveLength(3);
    expect(reads[0].sql).toContain('due_date < coalesce($3::date, now()::date)');
    expect(read('v_training_attempts_effective').slice(5)).toEqual([null, null]);
    expect(reads[1].sql).toContain('attempted_at >= coalesce($6::timestamptz, now() - make_interval(days => $3))');
  });

  test('the re-check reads the current instant', async () => {
    await assertSuggestionStillConfirmable({
      organizationId: 'org-1', athleteId: 'ath-1', detectedFrom: `deterministic_rule:${CARD.rule}`,
      gapType: CARD.gap_type, gapDescription: CARD.suggested_description, detectionData: CARD.evidence,
    }, {} as never);
    expect(read('as week_load')[3]).toBe(NOW);
    expect(read('window_days')[3]).toBe(NOW);
    expect(read('energy_recent_avg')[2]).toBe(NOW);
    expect(read('sessions_total')[2]).toBe(dayShift(gymDayIso(new Date(NOW))!, -27));
    expect(read('stalled_count')[2]).toBeNull();
    expect(read('v_training_attempts_effective')).toEqual(expect.arrayContaining([null]));
  });
});

test('the rules judge "today" by the asOf, not the clock', () => {
  jest.setSystemTime(new Date('2027-01-01T12:00:00Z'));
  // A skill gap closed 2026-01-10 keeps the transfer rule quiet while its
  // 61-day window still reaches back to that day.
  const inputs: SuggestionInputs = {
    rollup: [], stalled: [], openGaps: new Map(), competitionLosses: [], weeklyLoads: [], wellnessWindows: [],
    loadCoverage: [], closedGapDays: new Map([['ath-1', new Map([['skill', '2026-01-10']])]]),
    transferFailures: [{
      athlete_id: 'ath-1', metric_kind: 'jab', controlled_makes: 9, controlled_misses: 1, live_makes: 1, live_misses: 9,
    }],
  };
  const spoken = (asOf: string) => deriveFromInputs('org-1', inputs, new Date(asOf)).length;
  expect(spoken('2026-03-11T17:00:00Z')).toBe(0);
  expect(spoken('2026-03-12T17:00:00Z')).toBe(1);
});

test('the board reads everything as of one instant, as confirm does', async () => {
  const instant = '2026-12-24T01:30:00.000Z'; // 8:30pm Dec 23 at the gym.
  jest.setSystemTime(new Date(instant));
  // No cards, so no warning reads; the clock still moves a day on after each read.
  mockQuery.mockImplementation(async (sql: string, params: unknown[]) => {
    reads.push({ sql, params });
    jest.setSystemTime(new Date(Date.now() + 86_400_000));
    // The board's instant and its holds come back from one statement.
    return sql.includes('clock_timestamp') ? [{ as_of: new Date(instant), athlete_id: null }] : [];
  });
  await getSuggestionBoard({ accountId: 'acct-1', role: 'coach', organizationId: 'org-1' } as never, ['ath-1']);
  expect(read('as week_load')[3]).toBe(instant);
  expect(read('window_days')[3]).toBe(instant);
  expect(read('energy_recent_avg')[2]).toBe(instant);
  // The transfer window: 60 whole days back from the instant, up to the instant.
  expect(read('v_training_attempts_effective').slice(5)).toEqual([transferCutoff(new Date(instant)).toISOString(), instant]);
  expect(read('stalled_count')[2]).toBe('2026-12-23');
  expect(read('sessions_total')[2]).toBe(dayShift('2026-12-23', -27));
});
