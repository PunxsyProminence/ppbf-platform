/**
 * Golden vectors for two more of SHADOW's readers (build item 7b, part 2):
 *   - calculatePersonalBaselineComparison  (formulas/engine.ts, formula MVP-09's raw and standardized change)
 *   - summarizeBodyMass                    (athleteBodyMass.ts, the weigh-in summary and its flag, with MVP-12)
 *
 * Same pattern as readersGolden.test.ts (part 1) and singleCaseGolden.test.ts (#2925): this suite writes the
 * TypeScript answers for fixed inputs to research/sim/golden/baseline_comparison_body_mass.json and fails when
 * the file no longer matches; the Python twins (baseline_comparison.py, body_mass.py) read the same file.
 *
 * NO POLICY LIVES HERE. The 5% flag, the 7-day window, the 24-hour tolerance, the 20-250 kg range, the 8-day
 * correction window, the 8-12 and 28-day baseline windows are the code's own, restated only as test inputs.
 * Every weight and score is made up; no athlete data. summarizeBodyMass reads its rows through ./db, which is
 * mocked here to hand back the rows below: the vectors test the arithmetic after the query, not the SQL.
 * Body mass: the flag is a prompt for a coach to talk to the athlete and nothing acts on it; it is not a
 * nutrition-track warning (OD-2026-12-19-001 is about the nutrition and recovery log; the NUTRI-2 plan keeps
 * the body-mass flag, docs/current/NUTRI2_PLAN.md line 60).
 *
 * Regenerate after a deliberate change to either source file:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/baselineBodyMassGolden
 * then run `python3 -m pytest research/sim` and commit both.
 */

import fs from 'node:fs';
import path from 'node:path';

import { summarizeBodyMass } from './athleteBodyMass';
import { query } from './db';
import { calculatePersonalBaselineComparison } from './formulas/engine';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('./formulas/repository', () => ({ saveFormulaObservation: jest.fn() }));

const mockQuery = query as jest.Mock;

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const GOLDEN_FILE = path.join(REPO_ROOT, 'research/sim/golden/baseline_comparison_body_mass.json');

type Args = Record<string, unknown>;
type Out = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface GoldenCase {
  readonly id: string;
  readonly fn: string;
  readonly covers: string;
  readonly input: Args;
}

// ── MVP-09 comparison ──
const ORG = 'org-fixture';
const ATH = 'ath-fixture';
const METRIC = 'energy';
const COUNT_POLICY = { metricKey: METRIC, windowSize: 8, minimumHistory: 4, adequateHistory: 8 };
const DAY_POLICY = { metricKey: METRIC, windowDays: 28, minimumHistory: 7, adequateHistory: 14, sdFloor: 0.5 };
const at = (day: number) => new Date(Date.UTC(2026, 2, 1 + day, 12)).toISOString();
const obs = (id: string, observedAt: string, value: number | null, over: Args = {}) => ({
  observationId: id, organizationId: ORG, athleteId: ATH, contextId: 'ctx', kind: 'numeric', value, unit: '1-5',
  observedAt, dimensions: { metricKey: METRIC }, source: { type: 'manual', quality: 'moderate', referenceId: 'ref' }, ...over,
});
const daily = (values: readonly number[], startDay = 0, over: Args = {}) =>
  values.map((v, i) => obs(`h${i + 1}`, at(startDay + i), v, over));
const cmp = (
  id: string, covers: string, history: unknown[], current: unknown, policy: Args = COUNT_POLICY, policyVersion = 'fixture-v1',
): GoldenCase => ({ id, fn: 'calculatePersonalBaselineComparison', covers, input: { current, history, policy, policyVersion } });
const EIGHT = [2, 4, 4, 4, 5, 5, 7, 9];
const NOW_COUNT = obs('cur', at(20), 7);

// ── body mass ──
const NOW = '2026-10-04T18:00:00.000Z';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const bm = (id: string, value: number | string | null, msBeforeNow: number, unit: string = 'kilograms') => ({
  observation_id: id, numeric_value: value === null ? null : String(value), unit,
  observed_at: new Date(Date.parse(NOW) - msBeforeNow).toISOString(),
});
const bmc = (id: string, covers: string, rows: unknown[]): GoldenCase => ({ id, fn: 'summarizeBodyMass', covers, input: { rows, now: NOW } });

const CASES: readonly GoldenCase[] = [
  // ── comparison ──
  cmp('c-count-normal', 'eight entries, current 7: raw +2 against mean 5, standardized by the sample SD', daily(EIGHT), NOW_COUNT),
  cmp('c-count-below-baseline', 'a lower current gives a negative change', daily(EIGHT), obs('cur', at(20), 1)),
  cmp('c-count-building', 'six entries: valid but SHORT_BASELINE warns', daily([3, 4, 3, 5, 4, 4]), NOW_COUNT),
  cmp('c-count-at-minimum', 'exactly four entries is enough to read', daily([3, 4, 3, 5]), NOW_COUNT),
  cmp('c-count-too-few', 'three entries: insufficient history', daily([3, 4, 3]), NOW_COUNT),
  cmp('c-count-trims', 'twelve entries, window 8: only the last eight count', daily([1, 1, 1, 1, ...EIGHT]), NOW_COUNT),
  cmp('c-count-zero-sd', 'a steady history with no floor: the raw change reads and the standardized change is refused (ZERO_VARIANCE)', daily([4, 4, 4, 4, 4, 4, 4, 4]), NOW_COUNT),
  cmp('c-day-normal', 'a day window with enough entries: standardized by the larger of the SD and the floor', daily([3, 4, 3, 5, 4, 4, 3, 4], 0), obs('cur', at(10), 6), DAY_POLICY),
  cmp('c-day-floor-applies', 'a flat history under a day window: the 0.5 floor is the denominator', daily([4, 4, 4, 4, 4, 4, 4, 4], 0), obs('cur', at(10), 5), DAY_POLICY),
  cmp('c-day-floor-not-needed', 'a spread history: the SD is larger than the floor and is used', daily([1, 5, 1, 5, 1, 5, 1, 5], 0), obs('cur', at(10), 5), DAY_POLICY),
  cmp('c-day-old-entries-drop', 'entries 28 days or more before the current one leave the window; six are left, so insufficient', [
    obs('old1', at(-30), 1), obs('old2', at(-29), 1), ...daily([3, 4, 3, 5, 4, 4], 5),
  ], obs('cur', at(20), 4), DAY_POLICY),
  cmp('c-day-exact-edge', 'an entry exactly 28 days before is out, one a millisecond later is in (seven left: provisional)', [
    obs('edge-out', '2026-03-01T12:00:00.000Z', 3), obs('edge-in', '2026-03-01T12:00:00.001Z', 3), ...daily([3, 4, 3, 5, 4, 4], 5),
  ], obs('cur', '2026-03-29T12:00:00.000Z', 4), DAY_POLICY),
  cmp('c-day-fourteen-adequate', 'fourteen entries: no SHORT_BASELINE', daily([3, 4, 3, 5, 4, 4, 3, 4, 5, 3, 4, 4, 3, 5]), obs('cur', at(15), 4), DAY_POLICY),
  cmp('c-unsorted', 'history out of order: not chronological', [...daily(EIGHT)].reverse(), NOW_COUNT),
  cmp('c-same-instant-ok', 'two entries at one instant are chronological (equal is allowed)', [
    obs('h1', at(0), 3), obs('h2', at(1), 4), obs('h3', at(1), 5), obs('h4', at(2), 4), obs('h5', at(3), 3),
  ], NOW_COUNT),
  cmp('c-entry-at-current', 'a history entry at the current instant is refused as not chronological', [...daily([3, 4, 3, 5]), obs('h5', at(20), 4)], NOW_COUNT),
  cmp('c-entry-after-current-day-window', 'a day window keeps an entry after the current one, so the chronology check refuses it', [...daily([3, 4, 3, 5, 4, 4, 3, 4]), obs('later', at(30), 4)], obs('cur', at(10), 4), DAY_POLICY),
  cmp('c-other-athlete', 'an entry for another athlete', [obs('x', at(0), 3, { athleteId: 'other' }), ...daily([3, 4, 3, 5], 1)], NOW_COUNT),
  cmp('c-other-org', 'an entry for another organization', [obs('x', at(0), 3, { organizationId: 'other' }), ...daily([3, 4, 3, 5], 1)], NOW_COUNT),
  cmp('c-other-unit', 'an entry in another unit', [obs('x', at(0), 3, { unit: 'h' }), ...daily([3, 4, 3, 5], 1)], NOW_COUNT),
  cmp('c-other-metric', 'an entry for another metric', [obs('x', at(0), 3, { dimensions: { metricKey: 'soreness' } }), ...daily([3, 4, 3, 5], 1)], NOW_COUNT),
  cmp('c-metric-padded-ok', 'a metric key with spaces around it still matches', [obs('x', at(0), 3, { dimensions: { metricKey: ' energy ' } }), ...daily([3, 4, 3, 5], 1)], NOW_COUNT),
  cmp('c-metric-missing', 'an entry with no metric key', [obs('x', at(0), 3, { dimensions: {} }), ...daily([3, 4, 3, 5], 1)], NOW_COUNT),
  cmp('c-other-kind', 'an entry that is not numeric', [obs('x', at(0), 3, { kind: 'acute_load' }), ...daily([3, 4, 3, 5], 1)], NOW_COUNT),
  cmp('c-null-history-value', 'an entry with no value: insufficient data', [obs('x', at(0), null), ...daily([3, 4, 3, 5], 1)], NOW_COUNT),
  cmp('c-null-current-value', 'a current entry with no value', daily(EIGHT), obs('cur', at(20), null)),
  cmp('c-low-quality', 'a low-quality source warns', [obs('x', at(0), 3, { source: { type: 'manual', quality: 'low', referenceId: 'r' } }), ...daily([3, 4, 3, 5], 1)], NOW_COUNT),
  cmp('c-failed-quality', 'a failed-quality source blocks', [obs('x', at(0), 3, { source: { type: 'manual', quality: 'failed', referenceId: 'r' } }), ...daily([3, 4, 3, 5], 1)], NOW_COUNT),
  cmp('c-device-source-valid', 'device sources raise no fallback warning: state valid', daily(EIGHT, 0, { source: { type: 'device', quality: 'high', referenceId: 'r' } }),
    obs('cur', at(20), 7, { source: { type: 'device', quality: 'high', referenceId: 'r' } })),
  cmp('c-count-bad-window', 'a count window of 7 is outside 8-12: invalid policy', daily(EIGHT), NOW_COUNT, { ...COUNT_POLICY, windowSize: 7 }),
  cmp('c-count-bad-minimum', 'a count-window minimum other than 4 is invalid', daily(EIGHT), NOW_COUNT, { ...COUNT_POLICY, minimumHistory: 5 }),
  cmp('c-day-bad-floor', 'an SD floor of 0 is invalid', daily(EIGHT), obs('cur', at(10), 6), { ...DAY_POLICY, sdFloor: 0 }),
  cmp('c-blank-policy-version', 'a blank policy version is invalid', daily(EIGHT), NOW_COUNT, COUNT_POLICY, '  '),
  cmp('c-bad-current-timestamp', 'a current entry with an unreadable time', daily(EIGHT), obs('cur', 'yesterday', 7)),
  cmp('c-blocks-in-order', 'several problems at once: the blocks come in the order the checks run', [
    obs('x', at(0), 3, { athleteId: 'other', unit: 'h' }), ...daily([3, 4], 1),
  ], NOW_COUNT),
  cmp('c-mean-overflow', 'values whose sum overflows: invalid, non-finite', daily([1e308, 1e308, 1e308, 1e308]), obs('cur', at(20), 1)),
  cmp('c-sd-overflow', 'values whose squares overflow: invalid, non-finite', daily([1e200, -1e200, 1e200, -1e200]), obs('cur', at(20), 1)),
  // ── body mass ──
  bmc('m-empty', 'no weigh-ins', []),
  bmc('m-single', 'one weigh-in: a latest and nothing to compare', [bm('a', 70, 1 * HOUR)]),
  bmc('m-up-over-five', '70 kg a week ago, 74 now: up 5.7%, flagged on both checks', [bm('a', 70, 7 * DAY), bm('b', 74, 1 * HOUR - 1 * HOUR + 0)]),
  bmc('m-exactly-five', '70 to 73.5 is exactly 5%: not flagged (the test is strictly over)', [bm('a', 70, 7 * DAY), bm('b', 73.5, 0)]),
  bmc('m-just-over-five', '100 to 105.04 reads 5.0% and is still flagged: the test uses the unrounded ratio', [bm('a', 100, 7 * DAY), bm('b', 105.04, 0)]),
  bmc('m-just-under-five', '100 to 104.9 is not flagged', [bm('a', 100, 7 * DAY), bm('b', 104.9, 0)]),
  bmc('m-down-flagged', 'a loss over 5% reads down and names both weights in pounds', [bm('a', 80, 6 * DAY + 12 * HOUR), bm('b', 75, 0)]),
  bmc('m-pounds', 'weigh-ins stored in pounds convert to kilograms to the hundredth', [bm('a', 160, 7 * DAY, 'pounds'), bm('b', 170, 0, 'pounds')]),
  bmc('m-prior-too-old', 'a prior one hour more than 7 days back is not used (168 hours is the limit)', [bm('a', 70, 7 * DAY + 1 * HOUR), bm('b', 80, 0)]),
  bmc('m-prior-at-tolerance', 'a prior exactly 24 hours inside the 7-day mark (6 days back) is used', [bm('a', 70, 6 * DAY), bm('b', 80, 0)]),
  bmc('m-prior-past-tolerance', 'a prior a millisecond further inside than the tolerance (under 6 days back) is not used by the 7-day check', [bm('a', 70, 6 * DAY - 1), bm('b', 80, 0)]),
  bmc('m-nearest-prior', 'of two priors, the one nearer the 7-day mark is picked', [bm('a', 70, 6 * DAY + 6 * HOUR), bm('b', 71, 6 * DAY + 20 * HOUR), bm('c', 72, 0)]),
  bmc('m-largest-in-window', 'a swing between two earlier weigh-ins is caught though the 7-day pick is quiet', [bm('a', 70, 5 * DAY), bm('b', 74, 3 * DAY), bm('c', 70.5, 0)]),
  bmc('m-both-over-larger-first', 'both checks over 5%: the larger change names the flag', [bm('a', 70, 7 * DAY), bm('b', 85, 3 * DAY), bm('c', 76, 0)]),
  bmc('m-tie-seven-day-first', 'equal changes: the 7-day check names the flag', [bm('a', 80, 7 * DAY), bm('b', 90, 0)]),
  bmc('m-out-of-range-left-out', '700 kg and 19.9 kg are left out of the comparison but 700 is still correctable', [bm('a', 70, 7 * DAY), bm('slip', 700, 2 * DAY), bm('low', 19.9, 1 * DAY), bm('b', 71, 0)]),
  bmc('m-range-edges-kept', '20 kg and 250 kg are inside the range', [bm('a', 20, 7 * DAY), bm('b', 250, 0)]),
  bmc('m-zero-and-null-left-out', 'zero, negative and missing weights, and an unknown unit, are left out', [
    bm('z', 0, 3 * DAY), bm('n', -5, 2 * DAY), bm('m', null, 1 * DAY), bm('s', 70, 1 * DAY, 'stone'), bm('ok', 70, 0),
  ]),
  bmc('m-correctable-window', 'only entries within 8 days are correctable, newest first', [bm('old', 70, 8 * DAY + 1), bm('edge', 70, 8 * DAY), bm('mid', 71, 4 * DAY), bm('new', 72, 0)]),
  bmc('m-days-singular', 'a change over one day reads "in 1 day"', [bm('a', 70, 1 * DAY + 0), bm('b', 75, 0)]),
  bmc('m-within-a-day', 'a change over under half a day reads "within a day"', [bm('a', 70, 5 * HOUR), bm('b', 75, 0)]),
  bmc('m-rounding', '5.05% shows as 5.0% (the ratio is just under 0.0505 in floating point) and is flagged', [bm('a', 100, 7 * DAY), bm('b', 105.05, 0)]),
  bmc('m-largest-tie-keeps-first', 'two pairs with the same change: the earlier pair is kept', [bm('a', 70, 6 * DAY), bm('b', 77, 4 * DAY), bm('c', 70, 2 * DAY), bm('d', 77, 0)]),
];

const PINNED: Readonly<Record<string, (e: Out) => unknown>> = {
  'c-count-normal': (e) => e[0].value === 2 && Math.abs(e[1].value - 2 / Math.sqrt(32 / 7)) < 1e-12,
  'c-count-building': (e) => e[0].warnings.includes('SHORT_BASELINE') && e[0].state === 'warning',
  'c-count-at-minimum': (e) => e[0].value !== null && e[0].warnings.includes('SHORT_BASELINE'),
  'c-count-too-few': (e) => e[0].value === null && e[0].state === 'insufficient' && e[0].unavailableReason === 'INSUFFICIENT_HISTORY',
  'c-count-zero-sd': (e) => e[0].value === 3 && e[1].value === null && e[1].hardBlocks.join() === 'ZERO_VARIANCE' && e[1].state === 'insufficient',
  'c-day-floor-applies': (e) => e[1].value === 2,
  'c-day-floor-not-needed': (e) => e[1].value < e[0].value / 0.5,
  'c-day-exact-edge': (e) => e[0].inputObservationIds[0] === 'edge-in' && !e[0].inputObservationIds.includes('edge-out'),
  'c-day-fourteen-adequate': (e) => !e[0].warnings.includes('SHORT_BASELINE'),
  'c-unsorted': (e) => e[0].hardBlocks.join() === 'OBSERVATIONS_NOT_CHRONOLOGICAL',
  'c-same-instant-ok': (e) => e[0].value !== null,
  'c-entry-at-current': (e) => e[0].hardBlocks.join() === 'OBSERVATIONS_NOT_CHRONOLOGICAL',
  'c-metric-padded-ok': (e) => e[0].value !== null,
  'c-device-source-valid': (e) => e[0].state === 'valid' && e[0].warnings.length === 0,
  'c-blocks-in-order': (e) => e[0].hardBlocks.join() === 'ATHLETE_SCOPE_MISMATCH,UNIT_MISMATCH,INSUFFICIENT_HISTORY' && e[0].state === 'insufficient',
  'c-mean-overflow': (e) => e[0].hardBlocks.join() === 'NON_FINITE_VALUE',
  'c-bad-current-timestamp': (e) => e[0].hardBlocks.includes('INVALID_TIMESTAMP'),
  'm-empty': (e) => e.latest === null && e.flagged === false && e.correctable_entries.length === 0,
  'm-single': (e) => e.latest.kilograms === 70 && e.change === null && e.flagged === false,
  'm-up-over-five': (e) => e.flagged === true && e.change.percent === 5.7 && /^Weight up 5\.7% in 7 days \(154\.3 lb → 163\.1 lb\)\. Check in with the athlete\.$/.test(e.flag_text),
  'm-exactly-five': (e) => e.change.percent === 5 && e.flagged === false,
  'm-just-over-five': (e) => e.change.percent === 5 && e.flagged === true,
  'm-just-under-five': (e) => e.flagged === false,
  'm-down-flagged': (e) => e.flagged === true && e.flag_text.startsWith('Weight down 6.2%'),
  'm-pounds': (e) => e.latest.kilograms === 77.11 && e.change.prior_kilograms === 72.57,
  'm-prior-too-old': (e) => e.change === null && e.largest_change_in_window === null && e.flagged === false,
  'm-prior-at-tolerance': (e) => e.change !== null && e.flagged === true,
  'm-prior-past-tolerance': (e) => e.change === null,
  'm-nearest-prior': (e) => e.change.prior_kilograms === 71,
  'm-largest-in-window': (e) => e.change === null && e.largest_change_in_window.percent === 5.7 && e.flagged === true,
  'm-both-over-larger-first': (e) => e.flagged === true && e.flag_text.startsWith('Weight up 21.4%'),
  'm-out-of-range-left-out': (e) => e.change.later_kilograms === 71 && e.correctable_entries.map((x: Out) => x.observation_id).join() === 'b,low,slip,a',
  'm-range-edges-kept': (e) => e.latest.kilograms === 250 && e.flagged === true,
  'm-zero-and-null-left-out': (e) => e.latest.observation_id === 'ok' && e.change === null,
  'm-correctable-window': (e) => e.correctable_entries.map((x: Out) => x.observation_id).join() === 'new,mid,edge',
  'm-days-singular': (e) => /in 1 day/.test(e.flag_text),
  'm-within-a-day': (e) => /within a day/.test(e.flag_text),
  'm-rounding': (e) => e.flagged === true && /5\.0%/.test(e.flag_text),
  'm-largest-tie-keeps-first': (e) => e.largest_change_in_window.percent === 10 && e.largest_change_in_window.later_observed_at === '2026-09-30T18:00:00.000Z',
};

async function run(fn: string, a: Args): Promise<unknown> {
  if (fn === 'calculatePersonalBaselineComparison') {
    const results = calculatePersonalBaselineComparison({
      ...(a as Parameters<typeof calculatePersonalBaselineComparison>[0]),
      computedAt: '2026-03-30T00:00:00.000Z',
    });
    return results.map((r) => ({
      outputKey: r.outputKey, unit: r.unit, value: r.value, state: r.validation.state,
      hardBlocks: [...r.validation.hardBlocks], warnings: [...r.validation.warnings],
      unavailableReason: (r as unknown as Out).quality?.unavailableReason ?? (r as unknown as Out).unavailableReason ?? null,
      inputObservationIds: [...r.inputObservationIds],
    }));
  }
  if (fn === 'summarizeBodyMass') {
    mockQuery.mockResolvedValueOnce((a.rows as Out[]).map((r) => ({ ...r, observed_at: new Date(r.observed_at) })));
    return JSON.parse(JSON.stringify(await summarizeBodyMass(ORG, ATH, new Date(a.now as string))));
  }
  throw new Error(`unknown golden function ${fn}`);
}

async function outcome(c: GoldenCase): Promise<{ expected: unknown } | { error: string }> {
  try {
    return { expected: await run(c.fn, c.input) };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

const replacer = (_key: string, value: unknown) =>
  (typeof value === 'number' && !Number.isFinite(value) ? { $nonFinite: String(value) } : value);

async function buildGolden(): Promise<string> {
  const results = [];
  for (const c of CASES) results.push({ id: c.id, fn: c.fn, covers: c.covers, input: c.input, ...(await outcome(c)) });
  const doc = {
    schema: 1,
    sources: [
      'apps/web/src/server/pilot/formulas/engine.ts (calculatePersonalBaselineComparison)',
      'apps/web/src/server/pilot/athleteBodyMass.ts (summarizeBodyMass)',
    ],
    generatedBy: 'apps/web/src/server/pilot/baselineBodyMassGolden.test.ts',
    note: 'Synthetic parity fixtures: made-up scores and weights. The constants these readers use are the code\'s own; none is a ratified threshold. summarizeBodyMass vectors start from the rows its query returns. Parity proves equivalence on these inputs, not validity.',
    tolerance: { relative: 1e-12, absolute: 1e-12 },
    cases: results,
  };
  return `${JSON.stringify(doc, replacer, 2)}\n`;
}

describe('baseline comparison and body-mass golden vectors', () => {
  let text = '';
  let cases: Array<{ id: string; fn: string; expected?: unknown; error?: string }> = [];
  beforeAll(async () => {
    text = await buildGolden();
    cases = (JSON.parse(text) as { cases: typeof cases }).cases;
  });

  it('the committed golden file matches what the TypeScript computes', () => {
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.mkdirSync(path.dirname(GOLDEN_FILE), { recursive: true });
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it('case ids are unique, and nothing throws', () => {
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    expect(cases.filter((c) => c.error).map((c) => `${c.id}: ${c.error}`)).toEqual([]);
  });

  it('every case lands on the branch it is there to cover', () => {
    const unpinned = Object.entries(PINNED).filter(([id, pin]) => {
      const found = cases.find((c) => c.id === id);
      return !(found && 'expected' in found && pin(found.expected as Out) === true);
    }).map(([id]) => id);
    expect(unpinned).toEqual([]);
  });

  it('every state, every flagged outcome and both functions are exercised', () => {
    const states = new Set(cases.filter((c) => c.fn === 'calculatePersonalBaselineComparison').flatMap((c) => (c.expected as Out[]).map((r) => r.state)));
    expect(states).toEqual(new Set(['valid', 'warning', 'invalid', 'insufficient']));
    const flags = new Set(cases.filter((c) => c.fn === 'summarizeBodyMass').map((c) => (c.expected as Out).flagged));
    expect(flags).toEqual(new Set([true, false]));
  });
});
