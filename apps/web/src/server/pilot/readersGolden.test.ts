/**
 * Golden vectors for three of SHADOW's readers (build item 7b, first part):
 *   - readWellnessDeclines          (wellnessTrend.ts, Rule 7's wellness half)
 *   - classifyLoadWeek, readLoadWeekCoverage, readLoadJumps
 *                                   (weeklySessionLoad.ts, Rule 6's input)
 *   - buildPersonalBaselineSnapshot (formulas/baseline.ts, formula MVP-09's stored baseline)
 *
 * The simulation lane re-implements them in Python (research/sim/ppbf_sim/
 * wellness_trend.py, load_jumps.py, baseline.py). This suite writes the
 * TypeScript answers for a fixed set of inputs to
 * research/sim/golden/wellness_load_baseline.json and fails when the file no
 * longer matches what the TypeScript computes. The Python suite reads the same
 * file. Same pattern as singleCaseGolden.test.ts (#2925).
 *
 * NO POLICY LIVES HERE. The constants these functions read (the 1.0 shift, the
 * 2 check-ins, the 0.75 rated share, the 4 rest days, the 3 usual weeks, the
 * 8-12 and 28-day windows) are the code's own, copied by import or restated in
 * the policy objects below as test inputs. Nothing here ratifies or changes one.
 * Every series is made up; no athlete data.
 *
 * Regenerate after a deliberate change to one of the three source files:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/readersGolden
 * then run `python3 -m pytest research/sim` and commit both.
 */

import fs from 'node:fs';
import path from 'node:path';

import { buildPersonalBaselineSnapshot } from './formulas/baseline';
import {
  classifyLoadWeek,
  LOAD_JUMP_MIN_PRIOR_WEEKS,
  LOAD_JUMP_PRIOR_WEEKS,
  RATED_SHARE_MIN,
  readLoadJumps,
  readLoadWeekCoverage,
  REST_WEEK_MIN_MARKED_DAYS,
} from './weeklySessionLoad';
import {
  readWellnessDeclines,
  WELLNESS_MIN_CHECKINS,
  WELLNESS_SHIFT_POINTS,
} from './wellnessTrend';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const GOLDEN_FILE = path.join(REPO_ROOT, 'research/sim/golden/wellness_load_baseline.json');

type Args = Record<string, unknown>;
type Out = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface GoldenCase {
  readonly id: string;
  readonly fn: string;
  readonly covers: string;
  readonly input: Args;
}

// ── wellness ──
const W_EMPTY = {
  energy_recent_avg: null, energy_recent_count: 0, energy_prior_avg: null, energy_prior_count: 0,
  soreness_recent_avg: null, soreness_recent_count: 0, soreness_prior_avg: null, soreness_prior_count: 0,
};
const wrow = (athlete_id: string, over: Args = {}) => ({ athlete_id, ...W_EMPTY, ...over });
const energy = (recent: unknown, prior: unknown, rc: unknown = 3, pc: unknown = 5): Args => ({
  energy_recent_avg: recent, energy_recent_count: rc, energy_prior_avg: prior, energy_prior_count: pc,
});
const soreness = (recent: unknown, prior: unknown, rc: unknown = 3, pc: unknown = 5): Args => ({
  soreness_recent_avg: recent, soreness_recent_count: rc, soreness_prior_avg: prior, soreness_prior_count: pc,
});
const wc = (id: string, covers: string, rows: unknown[]): GoldenCase => ({ id, fn: 'readWellnessDeclines', covers, input: { rows } });

// ── load ──
type Week = readonly [attended: number, rated: number, marked: number] | null;
const cov = (athlete_id: string, weeks: readonly Week[]) =>
  weeks.flatMap((w, week_index) => (w ? [{ athlete_id, week_index, attended: w[0], rated: w[1], marked_days: w[2] }] : []));
const ld = (athlete_id: string, loads: ReadonlyArray<number | string | null>) =>
  loads.flatMap((week_load, week_index) =>
    (week_load === null ? [] : [{ athlete_id, week_index, week_load, session_count: 3, week_minutes: 180 }]));
const LOGGED: Week = [4, 4, 0];
const PARTLY: Week = [4, 2, 0];
const REST: Week = [0, 0, 4];
const NONE: Week = [0, 0, 0];
const jc = (id: string, covers: string, rows: unknown[], coverage: unknown[]): GoldenCase =>
  ({ id, fn: 'readLoadJumps', covers, input: { rows, coverage } });
const allLogged = (a: string): unknown[] => cov(a, [LOGGED, LOGGED, LOGGED, LOGGED, LOGGED]);

// ── baseline ──
const ORG = 'org-fixture';
const ATH = 'ath-fixture';
const METRIC = 'energy';
const COUNT_POLICY = { policyVersion: 'fixture-v1', metricKey: METRIC, windowSize: 8, minimumHistory: 4, adequateHistory: 8 };
const DAY_POLICY = { policyVersion: 'fixture-v1', metricKey: METRIC, windowDays: 28, minimumHistory: 7, adequateHistory: 14, sdFloor: 0.5 };
const at = (day: number, extra = '12:00:00Z') => {
  const d = new Date(Date.UTC(2026, 2, 1 + day));
  return `${d.toISOString().slice(0, 10)}T${extra}`;
};
const obs = (i: number | string, observedAt: string, value: number | null, over: Args = {}) => ({
  observationId: typeof i === 'string' ? i : `o${i}`, organizationId: ORG, athleteId: ATH, contextId: 'ctx', kind: 'numeric', value, unit: '1-5',
  observedAt, dimensions: { metricKey: METRIC }, source: { type: 'manual', quality: 'moderate', referenceId: 'ref' }, ...over,
});
const daily = (values: readonly number[], startDay = 0) => values.map((v, i) => obs(i + 1, at(startDay + i), v));
const bc = (id: string, covers: string, history: unknown[], policy: Args = COUNT_POLICY, extra: Args = {}): GoldenCase => ({
  id, fn: 'buildPersonalBaselineSnapshot', covers,
  input: { organizationId: ORG, athleteId: ATH, unit: '1-5', history, policy, ...extra },
});

const CASES: readonly GoldenCase[] = [
  // ── wellness ──
  wc('w-empty', 'no rows, no declines', []),
  wc('w-energy-down-exactly-1', 'energy 4 -> 3 is exactly the shift: a decline', [wrow('a', energy(3, 4))]),
  wc('w-energy-down-just-short', 'energy 4 -> 3.01 is 0.99: no decline', [wrow('a', energy(3.01, 4))]),
  wc('w-energy-thirds', 'averages of thirds land a hair under 1.0 and still count', [wrow('a', energy(10 / 3, 13 / 3))]),
  wc('w-tolerance-inside', 'a move 5e-10 short of 1.0 is inside the float tolerance: a decline', [wrow('a', energy(3 + 5e-10, 4))]),
  wc('w-tolerance-outside', 'a move 2e-9 short of 1.0 is outside the float tolerance: no decline', [wrow('a', energy(3 + 2e-9, 4))]),
  wc('w-energy-big-swing', 'energy 5 -> 1 is a decline', [wrow('a', energy(1, 5))]),
  wc('w-soreness-up-exactly-1', 'soreness rising by exactly 1 is the bad way: a decline', [wrow('a', soreness(3, 2))]),
  wc('w-soreness-up-just-short', 'soreness rising by 0.99 is no decline', [wrow('a', soreness(2.99, 2))]),
  wc('w-energy-up', 'energy rising is not a decline', [wrow('a', energy(5, 3))]),
  wc('w-soreness-down', 'soreness falling is not a decline', [wrow('a', soreness(1, 4))]),
  wc('w-recent-count-1', 'one recent answer is too few', [wrow('a', energy(1, 5, 1, 5))]),
  wc('w-prior-count-1', 'one prior answer is too few', [wrow('a', energy(1, 5, 3, 1))]),
  wc('w-counts-exactly-2', 'two answers on each side is enough', [wrow('a', energy(1, 5, 2, 2))]),
  wc('w-null-recent-avg', 'a null recent average is unknown, not zero', [wrow('a', { ...energy(null, 5), soreness_recent_avg: null })]),
  wc('w-null-prior-avg', 'a null prior average is unknown, not zero', [wrow('a', energy(1, null))]),
  wc('w-both-items', 'both items declining give two declines, energy first', [wrow('a', { ...energy(2, 4), ...soreness(4, 2) })]),
  wc('w-one-item-only', 'one bad item and one good item give exactly the bad one', [wrow('a', { ...energy(5, 5), ...soreness(4, 2) })]),
  wc('w-athlete-order', 'declines come out in row order, items in item order', [
    wrow('a', soreness(4, 2)), wrow('b', energy(1, 4)), wrow('c', energy(4, 4)),
  ]),
  wc('w-string-numbers', 'numeric strings (as pg numeric gives) read as numbers', [wrow('a', energy('2.5', '4', '3', '5'))]),
  wc('w-non-numeric-average', 'a non-numeric average slips past both guards and is reported (see the PR: the database cannot produce it)', [wrow('a', energy('abc', 4))]),
  // ── load: week status ──
  ...([
    [0, 0, 0, 'no sessions, no marks: not logged'],
    [0, 0, REST_WEEK_MIN_MARKED_DAYS - 1, 'no sessions, one day short of rest: not logged'],
    [0, 0, REST_WEEK_MIN_MARKED_DAYS, 'no sessions, exactly the rest-mark days: rest marked'],
    [0, 0, 7, 'no sessions, a full week of marks: rest marked'],
    [4, 3, 0, 'exactly the rated share (3 of 4): logged'],
    [4, 2, 0, 'half rated: partly logged'],
    [3, 2, 0, 'two of three rated is under the share: partly logged'],
    [1, 1, 0, 'one session, rated: logged'],
    [1, 0, 0, 'one session, not rated: partly logged'],
    [4, 0, 7, 'sessions attended: rest marks do not rescue an unrated week'],
    [4, 4, 7, 'sessions attended and rated: logged even with marks'],
  ] as const).map(([attended, rated, markedDays, covers], i): GoldenCase => (
    { id: `lw-status-${i + 1}`, fn: 'classifyLoadWeek', covers, input: { attended, rated, markedDays } })),
  // ── load: coverage ──
  {
    id: 'lc-five-weeks', fn: 'readLoadWeekCoverage', covers: 'five weeks newest first; a missing week reads as nothing known; other athletes ignored',
    input: { athleteId: 'a', rows: [...cov('a', [LOGGED, null, REST, PARTLY, null]), ...cov('b', [LOGGED, LOGGED, LOGGED, LOGGED, LOGGED])] },
  },
  {
    id: 'lc-odd-rows', fn: 'readLoadWeekCoverage', covers: 'string counts and indexes read as numbers, null counts as 0, a week outside 0..4 is ignored',
    input: {
      athleteId: 'a',
      rows: [
        { athlete_id: 'a', week_index: '1', attended: '4', rated: '3', marked_days: null },
        { athlete_id: 'a', week_index: 2, attended: 2, rated: null, marked_days: 0 },
        { athlete_id: 'a', week_index: 7, attended: 4, rated: 4, marked_days: 0 },
      ],
    },
  },
  { id: 'lc-no-rows', fn: 'readLoadWeekCoverage', covers: 'no rows: five not-logged weeks', input: { athleteId: 'a', rows: [] } },
  // ── load jumps ──
  jc('j-double', 'this week twice the usual: the reading carries the ratio', ld('a', [600, 300, 300, 300, 300]), allLogged('a')),
  jc('j-exactly-two', 'a ratio of exactly 2.0 is still a reading (the rule decides what clears)', ld('a', [900, 450, 450, 450, 450]), allLogged('a')),
  jc('j-quiet-week', 'a lighter week is a reading too', ld('a', [150, 300, 300, 300, 300]), allLogged('a')),
  jc('j-uneven-usual', 'the usual week is the plain mean of the four', ld('a', [500, 100, 200, 300, 400]), allLogged('a')),
  jc('j-three-prior-weeks', 'three usual weeks are enough (week 4 not logged)', ld('a', [600, 300, 300, 300]), cov('a', [LOGGED, LOGGED, LOGGED, LOGGED, NONE])),
  jc('j-two-prior-weeks', 'two usual weeks are too few', ld('a', [600, 300, 300]), cov('a', [LOGGED, LOGGED, LOGGED, NONE, NONE])),
  jc('j-this-week-partly', 'a partly rated week 0 is unknown: silent', ld('a', [600, 300, 300, 300, 300]), cov('a', [PARTLY, LOGGED, LOGGED, LOGGED, LOGGED])),
  jc('j-this-week-not-logged', 'a week 0 nobody logged: silent', ld('a', [null, 300, 300, 300, 300]), cov('a', [NONE, LOGGED, LOGGED, LOGGED, LOGGED])),
  jc('j-this-week-rest', 'a rest-marked week 0 is not a logged week: silent', ld('a', [null, 300, 300, 300, 300]), cov('a', [REST, LOGGED, LOGGED, LOGGED, LOGGED])),
  jc('j-usual-week-partly', 'one partly rated usual week silences the reading', ld('a', [600, 300, 300, 300, 300]), cov('a', [LOGGED, LOGGED, PARTLY, LOGGED, LOGGED])),
  jc('j-rest-week-counts-zero', 'a rest-marked usual week counts as 0 and makes up the floor', ld('a', [600, 300, 300]), cov('a', [LOGGED, LOGGED, LOGGED, REST, NONE])),
  jc('j-back-from-rest', 'the week just before this one is rest-marked: back from rest', ld('a', [600, null, 300, 300, 300]), cov('a', [LOGGED, REST, LOGGED, LOGGED, LOGGED])),
  jc('j-all-rest-priors', 'rest weeks only, no logged load before: silent', ld('a', [600]), cov('a', [LOGGED, REST, REST, REST, REST])),
  jc('j-logged-week-no-rows', 'a logged usual week with no load row counts as 0', ld('a', [600, 300]), allLogged('a')),
  jc('j-acute-zero', 'a logged week 0 with no load row is a load of 0 and a ratio of 0', ld('a', [null, 300, 300, 300, 300]), allLogged('a')),
  jc('j-rest-week-with-load-row', 'a load row on a rest-marked week is ignored: it counts 0', ld('a', [600, 300, 300, 900, null]), cov('a', [LOGGED, LOGGED, LOGGED, REST, NONE])),
  jc('j-no-coverage', 'load rows but no coverage rows: nothing known, silent', ld('a', [600, 300, 300, 300, 300]), []),
  jc('j-no-load-rows', 'coverage rows but no load rows: the athlete never enters the read', [], allLogged('a')),
  jc('j-out-of-range-weeks', 'rows for week -1 and 5 are ignored; an athlete with only those is absent', [
    ...ld('a', [600, 300, 300, 300, 300]), { athlete_id: 'a', week_index: -1, week_load: 9999, session_count: 1, week_minutes: 60 },
    { athlete_id: 'a', week_index: 5, week_load: 9999, session_count: 1, week_minutes: 60 },
    { athlete_id: 'b', week_index: 5, week_load: 100, session_count: 1, week_minutes: 60 },
  ], [...allLogged('a'), ...allLogged('b')]),
  jc('j-duplicate-week', 'two rows for one week: the later one wins', [
    ...ld('a', [500, 300, 300, 300, 300]), { athlete_id: 'a', week_index: 0, week_load: 600, session_count: 3, week_minutes: 180 },
  ], allLogged('a')),
  jc('j-string-loads', 'numeric strings read as numbers', ld('a', ['600', '300', '300', '300', '300']), allLogged('a')),
  jc('j-non-numeric-load', 'a non-numeric usual load is not a number: silent', ld('a', [600, 300, 'abc', 300, 300]), allLogged('a')),
  jc('j-negative-acute', 'a negative this-week load has no ratio: silent', ld('a', [-5, 300, 300, 300, 300]), allLogged('a')),
  jc('j-negative-usual', 'a negative usual week has no ratio: silent', ld('a', [100, -300, -300, -300, 100]), allLogged('a')),
  jc('j-two-athletes-order', 'readings come out in the order athletes first appear in the load rows; the one with two usual weeks is left out', [
    ...ld('b', [600, 300, 300, 300, 300]), ...ld('a', [300, 300, 300, 300, 300]), ...ld('c', [600, 300, 300]),
  ], [...allLogged('a'), ...allLogged('b'), ...cov('c', [LOGGED, LOGGED, LOGGED, NONE, NONE])]),
  // ── baseline snapshot ──
  bc('b-count-adequate', 'eight entries, window 8: adequate; mean 5 and sample SD sqrt(32/7) worked by hand', daily([2, 4, 4, 4, 5, 5, 7, 9])),
  bc('b-count-building', 'six entries: building (min 4, adequate 8)', daily([3, 4, 3, 5, 4, 4])),
  bc('b-count-at-minimum', 'exactly four entries: the first that is read', daily([3, 4, 3, 5])),
  bc('b-count-insufficient', 'three entries: no mean, no SD', daily([3, 4, 3])),
  bc('b-count-empty', 'no history and no effectiveAt: the epoch', []),
  bc('b-count-trims-to-window', 'twelve entries, window 8: the last eight', daily([1, 1, 1, 1, 2, 3, 4, 5, 4, 3, 2, 1])),
  bc('b-count-window-12', 'window 12, adequate 10: ten entries is adequate, nine is building', daily([3, 4, 3, 5, 4, 4, 3, 5, 4, 4]), { ...COUNT_POLICY, windowSize: 12, adequateHistory: 10 }),
  bc('b-count-window-12-nine', 'window 12, adequate 10, nine entries', daily([3, 4, 3, 5, 4, 4, 3, 5, 4]), { ...COUNT_POLICY, windowSize: 12, adequateHistory: 10 }),
  bc('b-count-unsorted', 'history out of order is sorted by time first', [...daily([2, 4, 4, 4, 5, 5, 7, 9])].reverse()),
  bc('b-count-same-instant', 'two entries at one instant keep their given order', [
    obs(1, at(0), 3), obs(2, at(1), 4), obs(3, at(1), 5), obs(4, at(2), 4), obs(5, at(3), 3),
  ]),
  bc('b-count-effective-given', 'an effectiveAt that is given is kept as given', daily([3, 4, 3, 5]), COUNT_POLICY, { effectiveAt: '2026-04-01T00:00:00.000Z' }),
  bc('b-count-old-bad-entry-trimmed', 'an out-of-scope entry older than the window is never looked at', [
    obs(0, at(-5), 3, { athleteId: 'someone-else' }), ...daily([3, 4, 3, 5, 4, 4, 3, 5]),
  ]),
  bc('b-count-decimals', 'decimals and negatives', daily([1.5, -2.25, 0.1, 0.2, 0.3, 4, -1, 2.5])),
  bc('b-day-boundary', 'a day window keeps entries strictly after effectiveAt minus windowDays', [
    obs('x1', '2026-03-01T12:00:00.000Z', 1), obs('x2', '2026-03-01T12:00:00.001Z', 2), ...daily([3, 3, 4, 4, 5, 5, 4], 5),
  ], DAY_POLICY, { effectiveAt: '2026-03-29T12:00:00Z' }),
  bc('b-day-seven-is-building', 'seven entries in the window: read, provisional until 14', daily([3, 4, 3, 5, 4, 4, 3]), DAY_POLICY, { effectiveAt: at(8) }),
  bc('b-day-six-is-silent', 'six entries in the window: too few', daily([3, 4, 3, 5, 4, 4]), DAY_POLICY, { effectiveAt: at(8) }),
  bc('b-day-fourteen-adequate', 'fourteen entries in the window: adequate', daily([3, 4, 3, 5, 4, 4, 3, 4, 5, 3, 4, 4, 3, 5]), DAY_POLICY, { effectiveAt: at(15) }),
  bc('b-day-window-empty', 'everything older than the window: nothing selected', daily([3, 4, 3, 5, 4, 4, 3]), DAY_POLICY, { effectiveAt: at(60) }),
  bc('b-day-flat-sd-zero', 'every answer the same: the stored SD is 0 (the floor is applied later, not here)', daily([4, 4, 4, 4, 4, 4, 4, 4]), DAY_POLICY, { effectiveAt: at(9) }),
  bc('b-day-later-entry-kept', 'an entry after effectiveAt is not filtered out', daily([3, 4, 3, 5, 4, 4, 3, 4]), DAY_POLICY, { effectiveAt: at(6) }),
  bc('b-day-old-bad-entry-outside-window', 'an out-of-scope entry outside the window is never looked at', [
    obs(0, at(-40), 3, { unit: 'kg' }), ...daily([3, 4, 3, 5, 4, 4, 3]),
  ], DAY_POLICY, { effectiveAt: at(8) }),
  // refusals
  bc('b-err-blank-org', 'a blank organization is refused', daily([3, 4, 3, 5]), COUNT_POLICY, { organizationId: '  ' }),
  bc('b-err-blank-athlete', 'a blank athlete is refused', daily([3, 4, 3, 5]), COUNT_POLICY, { athleteId: '' }),
  bc('b-err-blank-unit', 'a blank unit is refused', daily([3, 4, 3, 5]), COUNT_POLICY, { unit: '' }),
  bc('b-err-blank-policy-version', 'a blank policy version is refused', daily([3, 4, 3, 5]), { ...COUNT_POLICY, policyVersion: ' ' }),
  bc('b-err-blank-metric', 'a blank metric is refused', daily([3, 4, 3, 5]), { ...COUNT_POLICY, metricKey: ' ' }),
  bc('b-err-window-7', 'window 7 is outside 8-12', daily([3, 4, 3, 5]), { ...COUNT_POLICY, windowSize: 7 }),
  bc('b-err-window-13', 'window 13 is outside 8-12', daily([3, 4, 3, 5]), { ...COUNT_POLICY, windowSize: 13 }),
  bc('b-err-window-fraction', 'window 8.5 is not whole', daily([3, 4, 3, 5]), { ...COUNT_POLICY, windowSize: 8.5 }),
  bc('b-err-minimum-5', 'minimum history must be 4 for a count window', daily([3, 4, 3, 5]), { ...COUNT_POLICY, minimumHistory: 5 }),
  bc('b-err-adequate-7', 'adequate history under 8 is refused', daily([3, 4, 3, 5]), { ...COUNT_POLICY, adequateHistory: 7 }),
  bc('b-err-adequate-over-window', 'adequate history over the window is refused', daily([3, 4, 3, 5]), { ...COUNT_POLICY, windowSize: 10, adequateHistory: 11 }),
  bc('b-err-days-0', 'a 0-day window is refused', daily([3, 4, 3, 5]), { ...DAY_POLICY, windowDays: 0 }, { effectiveAt: at(8) }),
  bc('b-err-days-367', 'a 367-day window is refused', daily([3, 4, 3, 5]), { ...DAY_POLICY, windowDays: 367 }, { effectiveAt: at(8) }),
  bc('b-err-days-366-ok', 'a 366-day window is the longest allowed', daily([3, 4, 3, 5, 4, 4, 3]), { ...DAY_POLICY, windowDays: 366 }, { effectiveAt: at(8) }),
  bc('b-err-days-fraction', 'a 28.5-day window is refused', daily([3, 4, 3, 5]), { ...DAY_POLICY, windowDays: 28.5 }, { effectiveAt: at(8) }),
  bc('b-err-day-minimum-1', 'a day-window minimum of 1 is refused', daily([3, 4, 3, 5]), { ...DAY_POLICY, minimumHistory: 1 }, { effectiveAt: at(8) }),
  bc('b-err-day-minimum-2-ok', 'a day-window minimum of 2 is the least allowed', daily([3, 4]), { ...DAY_POLICY, minimumHistory: 2, adequateHistory: 2 }, { effectiveAt: at(3) }),
  bc('b-err-day-adequate-below-min', 'adequate below minimum is refused', daily([3, 4, 3, 5]), { ...DAY_POLICY, adequateHistory: 6 }, { effectiveAt: at(8) }),
  bc('b-err-sd-floor-0', 'an SD floor of 0 is refused', daily([3, 4, 3, 5]), { ...DAY_POLICY, sdFloor: 0 }, { effectiveAt: at(8) }),
  bc('b-err-day-no-effective-at', 'a day window with no effectiveAt is refused', daily([3, 4, 3, 5]), DAY_POLICY),
  bc('b-err-day-bad-effective-at', 'a day window with an unreadable effectiveAt is refused', daily([3, 4, 3, 5]), DAY_POLICY, { effectiveAt: 'yesterday' }),
  bc('b-err-other-athlete', 'a selected entry for another athlete is refused', [obs(0, at(0), 3, { athleteId: 'someone-else' }), ...daily([3, 4, 3, 5], 1)]),
  bc('b-err-other-org', 'a selected entry for another organization is refused', [obs(0, at(0), 3, { organizationId: 'other' }), ...daily([3, 4, 3, 5], 1)]),
  bc('b-err-other-unit', 'a selected entry in another unit is refused', [obs(0, at(0), 3, { unit: 'h' }), ...daily([3, 4, 3, 5], 1)]),
  bc('b-err-other-metric', 'a selected entry for another metric is refused', [obs(0, at(0), 3, { dimensions: { metricKey: 'soreness' } }), ...daily([3, 4, 3, 5], 1)]),
  bc('b-err-other-kind', 'a selected entry that is not numeric is refused', [obs(0, at(0), 3, { kind: 'acute_load' }), ...daily([3, 4, 3, 5], 1)]),
  bc('b-err-null-value', 'a selected entry with no value is refused', [obs(0, at(0), null), ...daily([3, 4, 3, 5], 1)]),
  bc('b-err-mean-overflow', 'values whose sum overflows: the mean refuses', daily([1e308, 1e308, 1e308, 1e308])),
  bc('b-err-sd-overflow', 'values whose squares overflow: the SD refuses', daily([1e200, -1e200, 1e200, -1e200])),
];

/** The branch each named case claims, pinned to the number. */
const PINNED: Readonly<Record<string, (e: Out) => unknown>> = {
  'w-energy-down-exactly-1': (e) => e.length === 1 && e[0].prior_avg - e[0].recent_avg === WELLNESS_SHIFT_POINTS,
  'w-energy-down-just-short': (e) => e.length === 0,
  'w-energy-thirds': (e) => e.length === 1 && e[0].prior_avg - e[0].recent_avg < WELLNESS_SHIFT_POINTS,
  'w-tolerance-inside': (e) => e.length === 1 && e[0].prior_avg - e[0].recent_avg < WELLNESS_SHIFT_POINTS,
  'w-tolerance-outside': (e) => e.length === 0,
  'w-counts-exactly-2': (e) => e.length === 1 && e[0].recent_count === WELLNESS_MIN_CHECKINS && e[0].prior_count === WELLNESS_MIN_CHECKINS,
  'w-both-items': (e) => e.map((d: Out) => d.item).join() === 'energy,soreness',
  'w-athlete-order': (e) => e.map((d: Out) => `${d.athlete_id}:${d.item}`).join() === 'a:soreness,b:energy',
  'w-non-numeric-average': (e) => e.length === 1 && e[0].recent_avg?.$nonFinite === 'NaN',
  'lw-status-3': (e) => (e as unknown) === 'rest_marked',
  'lw-status-5': (e) => (e as unknown) === 'logged' && 3 / 4 === RATED_SHARE_MIN,
  'lw-status-6': (e) => (e as unknown) === 'partly_logged',
  'j-double': (e) => e.length === 1 && e[0].ratio === 2 && e[0].prior_weeks_with_load === LOAD_JUMP_PRIOR_WEEKS,
  'j-exactly-two': (e) => e.length === 1 && e[0].ratio === 2,
  'j-uneven-usual': (e) => e.length === 1 && e[0].usual_weekly_load === 250 && e[0].ratio === 2,
  'j-three-prior-weeks': (e) => e.length === 1 && e[0].prior_weeks_with_load === LOAD_JUMP_MIN_PRIOR_WEEKS,
  'j-two-prior-weeks': (e) => e.length === 0,
  'j-this-week-partly': (e) => e.length === 0,
  'j-usual-week-partly': (e) => e.length === 0,
  'j-rest-week-counts-zero': (e) => e.length === 1 && e[0].usual_weekly_load === 200 && e[0].ratio === 3 && e[0].prior_weeks_with_load === 3,
  'j-back-from-rest': (e) => e.length === 1 && e[0].back_from_rest === true && e[0].rest_weeks_marked === 1 && e[0].usual_weekly_load === 225,
  'j-all-rest-priors': (e) => e.length === 0,
  'j-logged-week-no-rows': (e) => e.length === 1 && e[0].usual_weekly_load === 75 && e[0].ratio === 8,
  'j-acute-zero': (e) => e.length === 1 && e[0].acute_load === 0 && e[0].ratio === 0,
  'j-rest-week-with-load-row': (e) => e.length === 1 && e[0].usual_weekly_load === 200,
  'j-no-coverage': (e) => e.length === 0,
  'j-no-load-rows': (e) => e.length === 0,
  'j-out-of-range-weeks': (e) => e.length === 1 && e[0].athlete_id === 'a' && e[0].acute_load === 600,
  'j-duplicate-week': (e) => e.length === 1 && e[0].acute_load === 600,
  'j-non-numeric-load': (e) => e.length === 0,
  'j-negative-acute': (e) => e.length === 0,
  'j-negative-usual': (e) => e.length === 0,
  'j-two-athletes-order': (e) => e.map((r: Out) => r.athlete_id).join() === 'b,a',
  'b-count-adequate': (e) => e.historyStatus === 'adequate' && e.baselineMean === 5 && Math.abs(e.baselineSampleSd - Math.sqrt(32 / 7)) < 1e-12,
  'b-count-building': (e) => e.historyStatus === 'building',
  'b-count-at-minimum': (e) => e.historyStatus === 'building' && e.observationIds.length === 4,
  'b-count-insufficient': (e) => e.historyStatus === 'insufficient_history' && e.baselineMean === null && e.baselineSampleSd === null,
  'b-count-empty': (e) => e.effectiveAt === '1970-01-01T00:00:00.000Z' && e.windowSize === 8,
  'b-count-trims-to-window': (e) => e.observationIds.join() === 'o5,o6,o7,o8,o9,o10,o11,o12',
  'b-count-window-12': (e) => e.historyStatus === 'adequate',
  'b-count-window-12-nine': (e) => e.historyStatus === 'building',
  'b-count-unsorted': (e) => e.observationIds.join() === 'o1,o2,o3,o4,o5,o6,o7,o8' && e.baselineMean === 5,
  'b-count-same-instant': (e) => e.observationIds.join() === 'o1,o2,o3,o4,o5',
  'b-count-old-bad-entry-trimmed': (e) => e.observationIds.length === 8,
  'b-day-boundary': (e) => e.observationIds[0] === 'x2' && !e.observationIds.includes('x1'),
  'b-day-seven-is-building': (e) => e.historyStatus === 'building',
  'b-day-six-is-silent': (e) => e.historyStatus === 'insufficient_history',
  'b-day-fourteen-adequate': (e) => e.historyStatus === 'adequate',
  'b-day-window-empty': (e) => e.observationIds.length === 0 && e.windowSize === 28 && e.historyStatus === 'insufficient_history',
  'b-day-flat-sd-zero': (e) => e.baselineSampleSd === 0 && e.parameters.sdFloor === 0.5,
  'b-day-later-entry-kept': (e) => e.observationIds.length === 8,
  'b-day-old-bad-entry-outside-window': (e) => e.observationIds.length === 7,
  'b-err-days-366-ok': (e) => e.windowSize === 366,
  'b-err-day-minimum-2-ok': (e) => e.historyStatus === 'adequate' && e.observationIds.length === 2,
};
/** Each refusal, with the message it must give. */
const REFUSALS: Readonly<Record<string, string>> = Object.fromEntries([
  ...['b-err-blank-org', 'b-err-blank-athlete', 'b-err-blank-unit', 'b-err-blank-policy-version', 'b-err-blank-metric',
    'b-err-window-7', 'b-err-window-13', 'b-err-window-fraction', 'b-err-minimum-5', 'b-err-adequate-7', 'b-err-adequate-over-window',
    'b-err-days-0', 'b-err-days-367', 'b-err-days-fraction', 'b-err-day-minimum-1', 'b-err-day-adequate-below-min', 'b-err-sd-floor-0',
    'b-err-day-no-effective-at', 'b-err-day-bad-effective-at'].map((id) => [id, 'Invalid personal baseline policy.']),
  ...['b-err-other-athlete', 'b-err-other-org', 'b-err-other-unit', 'b-err-other-metric', 'b-err-other-kind', 'b-err-null-value']
    .map((id) => [id, 'Baseline history contains an invalid or out-of-scope observation.']),
  ['b-err-mean-overflow', 'Unable to calculate baseline mean: NON_FINITE_VALUE'],
  ['b-err-sd-overflow', 'Unable to calculate baseline sample SD: NON_FINITE_VALUE'],
]);

const FIXED_NOW = '2026-03-10T00:00:00.000Z';

function run(fn: string, a: Args): unknown {
  switch (fn) {
    case 'readWellnessDeclines': return readWellnessDeclines(a.rows as Parameters<typeof readWellnessDeclines>[0]);
    case 'classifyLoadWeek': return classifyLoadWeek(a.attended as number, a.rated as number, a.markedDays as number);
    case 'readLoadWeekCoverage': return readLoadWeekCoverage(a.rows as Parameters<typeof readLoadWeekCoverage>[0], a.athleteId as string);
    case 'readLoadJumps':
      return readLoadJumps(ORG, a.rows as Parameters<typeof readLoadJumps>[1], a.coverage as Parameters<typeof readLoadJumps>[2], FIXED_NOW);
    case 'buildPersonalBaselineSnapshot': {
      // The calculation key is a hash of the inputs and the formula version comes from the registry:
      // identity, not statistics. The twin leaves both out, so the golden file does too.
      const snapshot: Out = JSON.parse(JSON.stringify(buildPersonalBaselineSnapshot(
        a as unknown as Parameters<typeof buildPersonalBaselineSnapshot>[0],
      )));
      delete snapshot.calculationKey;
      delete snapshot.formulaVersion;
      return snapshot;
    }
    default: throw new Error(`unknown golden function ${fn}`);
  }
}

function outcome(c: GoldenCase): { expected: unknown } | { error: string } {
  try {
    return { expected: run(c.fn, c.input) };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** JSON has no NaN or Infinity; outputs that need one carry a marker both sides decode. */
const replacer = (_key: string, value: unknown) =>
  (typeof value === 'number' && !Number.isFinite(value) ? { $nonFinite: String(value) } : value);

function buildGolden(): string {
  const doc = {
    schema: 1,
    sources: [
      'apps/web/src/server/pilot/wellnessTrend.ts',
      'apps/web/src/server/pilot/weeklySessionLoad.ts',
      'apps/web/src/server/pilot/formulas/baseline.ts',
    ],
    generatedBy: 'apps/web/src/server/pilot/readersGolden.test.ts',
    note: 'Synthetic parity fixtures: made-up series. The constants these readers use are the code\'s own; none is a ratified threshold. Parity proves equivalence on these inputs, not validity.',
    tolerance: { relative: 1e-12, absolute: 1e-12 },
    cases: CASES.map((c) => ({ id: c.id, fn: c.fn, covers: c.covers, input: c.input, ...outcome(c) })),
  };
  return `${JSON.stringify(doc, replacer, 2)}\n`;
}

describe('wellness, load-jump and baseline golden vectors', () => {
  const text = buildGolden();
  const cases = (JSON.parse(text) as { cases: Array<{ id: string; fn: string; expected?: unknown; error?: string }> }).cases;

  it('the committed golden file matches what the TypeScript computes', () => {
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    // The committed file is read BEFORE anything is written, and regeneration is off whenever CI is set:
    // a stray PPBF_WRITE_GOLDEN there cannot make this test pass by rewriting its own answer.
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.mkdirSync(path.dirname(GOLDEN_FILE), { recursive: true });
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it('case ids are unique', () => {
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  });

  it('every case lands on the branch it is there to cover', () => {
    const unpinned = Object.entries(PINNED).filter(([id, pin]) => {
      const found = cases.find((c) => c.id === id);
      return !(found && 'expected' in found && pin(found.expected as Out) === true);
    }).map(([id]) => id);
    expect(unpinned).toEqual([]);
    const wrongRefusals = cases.filter((c) => (c.error ?? 'none') !== (REFUSALS[c.id] ?? 'none')).map((c) => `${c.id}: ${c.error ?? 'none'}`);
    expect(wrongRefusals).toEqual([]);
  });

  it('every function and every history status is exercised', () => {
    expect(new Set(cases.map((c) => c.fn))).toEqual(new Set([
      'readWellnessDeclines', 'classifyLoadWeek', 'readLoadWeekCoverage', 'readLoadJumps', 'buildPersonalBaselineSnapshot',
    ]));
    const statuses = new Set(cases.map((c) => (c.expected as Out | undefined)?.historyStatus).filter(Boolean));
    expect(statuses).toEqual(new Set(['adequate', 'building', 'insufficient_history']));
    const weekStatuses = new Set(cases.filter((c) => c.fn === 'classifyLoadWeek').map((c) => c.expected));
    expect(weekStatuses).toEqual(new Set(['logged', 'partly_logged', 'rest_marked', 'not_logged']));
  });
});
