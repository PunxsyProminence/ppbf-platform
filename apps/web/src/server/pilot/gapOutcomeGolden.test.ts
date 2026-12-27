/**
 * Golden vectors for the gap outcome and the load prompt (ALGO-SIM-REPLAY, Track B):
 *   - assessGapOutcome, with judgeGapOutcome behind it  (gapOutcome.ts, gapOutcomeVerdictPolicy.ts)
 *   - the approved v2 bar                               (gapOutcomeVerdictApprovedV2.ts)
 *   - readLoadWaiting                                   (weeklySessionLoad.ts)
 *
 * The simulation lane re-implements them in Python (research/sim/ppbf_sim/gap_outcome.py and
 * load_jumps.py). This suite writes the TypeScript answers for a fixed set of made-up inputs to
 * research/sim/golden/gap_outcome.json and fails when the file no longer matches. Same pattern as
 * readersGolden.test.ts.
 *
 * NO POLICY LIVES HERE, and nothing here ratifies a bar: the ratification records are fixtures.
 *
 * Regenerate after a deliberate change to one of those files:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/gapOutcomeGolden
 * then run `python3 -m pytest research/sim` and commit both.
 */

import fs from 'node:fs';
import path from 'node:path';

import { assessGapOutcome, GAP_OUTCOME_REASONS, GAP_OUTCOME_TARGETS, type GapOutcomeInput, type GapOutcomeReading } from './gapOutcome';
import {
  APPROVED_GAP_OUTCOME_VERDICT_V2,
  APPROVED_GAP_OUTCOME_VERDICT_V2_APPROVED_AT,
  APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
} from './gapOutcomeVerdictApprovedV2';
import type { RatifiedGapOutcomeVerdictBar } from './gapOutcomeVerdictPolicy';
import { readLoadWaiting, type WeeklyCoverageRow, type WeeklyLoadRow } from './weeklySessionLoad';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../../research/sim/golden/gap_outcome.json');

type Out = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface GoldenCase { readonly id: string; readonly fn: string; readonly covers: string; readonly input: Out }

// ── gap outcome: evaluated March 16, delivered March 18, 2026 ──
const EVALUATED = '2026-03-16';
const DELIVERED = '2026-03-18';
const BEFORE = ['2026-03-01', '2026-03-03', '2026-03-05', '2026-03-07', '2026-03-09'];
const AFTER = ['2026-03-19', '2026-03-21', '2026-03-23', '2026-03-25', '2026-03-27'];
const on = (observedAt: string, value: number | null): GapOutcomeReading => ({ observedAt, value });
const series = (before: readonly (number | null)[], after: readonly (number | null)[]) => [
  ...before.map((value, i) => on(BEFORE[i], value)), ...after.map((value, i) => on(AFTER[i], value))];
const RATIFIED: RatifiedGapOutcomeVerdictBar = {
  policyVersion: APPROVED_GAP_OUTCOME_VERDICT_V2.version,
  ratifiedByAccountId: 'fake-admin',
  ratifiedByRole: 'organization_admin',
  ratifiedAt: '2026-12-24T00:00:00.000Z',
  bar: APPROVED_GAP_OUTCOME_VERDICT_V2,
  citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
};
const LOW = [2, 1, 2, 1, 2];
const HIGH = [4, 5, 4, 5, 4];
const gap = (id: string, covers: string, over: Partial<GapOutcomeInput> = {}, ratified: Out | null = RATIFIED): GoldenCase => ({
  id, fn: 'assessGapOutcome', covers,
  input: {
    gap: {
      gapId: `fake-gap-${id}`, detectedFrom: 'deterministic_rule:load_up_wellness_down', detectionData: { energy_recent_avg: 2.4 },
      evaluationDay: EVALUATED, deliveredDay: DELIVERED, readings: series(LOW, HIGH), ...over,
    },
    ratified,
  },
});
const judged = (id: string, covers: string, before: number[], after: number[]) => gap(id, covers, { readings: series(before, after) });

// Every pair of these phases, so ruling C is met from both sides at 5 against 5.
const BEFORES = [[1, 1, 1, 1, 1], [3, 1, 1, 1, 1], [2, 3, 2, 3, 2], [3, 3, 3, 3, 3], [5, 4, 3, 2, 1], [1, 1, 3, 3, 3], [4, 2, 3, 2, 4], [5, 5, 4, 5, 5], [1, 2, 3, 4, 5]];
const AFTERS = [[2, 4, 4, 4, 4], [2, 3, 4, 4, 4], [3, 3, 3, 3, 3], [5, 5, 5, 5, 5], [1, 2, 1, 2, 1], [4, 3, 4, 5, 3], [2, 2, 5, 5, 5]];

// ── load waiting ──
type Week = readonly [attended: number, rated: number, marked: number] | null;
const FULL: Week = [3, 3, 0];
const PART: Week = [4, 2, 0];
const REST: Week = [0, 0, 4];
const waiting = (id: string, covers: string, athletes: Readonly<Record<string, readonly Week[]>>,
  loads: readonly (readonly [athlete: string, week: number])[] = Object.keys(athletes).map((athlete) => [athlete, 1])): GoldenCase => ({
  id, fn: 'readLoadWaiting', covers,
  input: {
    rows: loads.map(([athlete_id, week_index]) => ({ athlete_id, week_index, week_load: 300, session_count: 1, week_minutes: 30 })),
    coverage: Object.entries(athletes).flatMap(([athlete_id, weeks]) => (
      weeks.flatMap((w, week_index) => (w ? [{ athlete_id, week_index, attended: w[0], rated: w[1], marked_days: w[2] }] : [])))),
  },
});

const CASES: GoldenCase[] = [
  ...[...Object.keys(GAP_OUTCOME_TARGETS), 'toString', 'not_a_rule'].map((rule) => (
    gap(`rule-${rule}`, 'each rule keeps its own reason, whatever the bar', { detectedFrom: `deterministic_rule:${rule}` }))),
  gap('manual-gap', 'no rule at all', { detectedFrom: 'manual' }),
  gap('no-detected-from', 'nothing stored', { detectedFrom: null }),
  gap('fired-without-energy', 'Rule 7 fired on soreness', { detectionData: { soreness_recent_avg: 4 } }),
  gap('no-detection-data', 'no evidence stored', { detectionData: null }),
  gap('evidence-whole', 'an average that is a whole number', { detectionData: { energy_recent_avg: 2 } }),
  gap('evidence-as-text', 'evidence that is no number', { detectionData: { energy_recent_avg: '2' } }),
  gap('evidence-true', 'evidence that is true, not a number', { detectionData: { energy_recent_avg: true } }),
  gap('no-evaluation-day', 'evaluation day unknown', { evaluationDay: null }),
  gap('neither-day', 'with no evaluation day the app holds no delivery day either: the first is the reason', { evaluationDay: null, deliveredDay: null }),
  gap('neither-day-nor-energy', 'fired on soreness, with neither day: the missing energy is the reason', { evaluationDay: null, deliveredDay: null, detectionData: { soreness_recent_avg: 4.2 } }),
  gap('rule-without-prefix', 'a rule name stored bare is not a rule gap', { detectedFrom: 'load_up_wellness_down' }),
  gap('evaluation-day-unreal', 'a day that does not exist', { evaluationDay: '2026-02-30' }),
  gap('not-delivered', 'not delivered', { deliveredDay: null }),
  gap('delivery-unreadable', 'a delivery day that is no day', { deliveredDay: 'soon' }),
  gap('delivered-before', 'delivered before the evaluation', { deliveredDay: '2026-03-15' }),
  gap('delivered-same-day', 'delivered on the evaluation day', { deliveredDay: EVALUATED }),
  gap('reading-undated', 'an answered reading with no readable day', { readings: [...series(LOW, HIGH), on('sometime', 3)] }),
  gap('reading-unreal-day', 'an instant on a day that does not exist', { readings: [...series(LOW, HIGH), on('2026-02-30T12:00:00Z', 3)] }),
  gap('unanswered-undated', 'an unanswered reading is no point, dated or not', { readings: [...series(LOW, HIGH), on('sometime', null)] }),
  gap('unanswered-same-day', 'an unanswered check-in beside an answered one is not two on a day', { readings: [...series(LOW, HIGH), on('2026-03-21', null)] }),
  gap('answered-zero', 'an answer of 0 is off the scale, not a missing answer', { readings: [...series(LOW, HIGH), on('2026-03-20', 0)] }),
  gap('any-order', 'readings in any order', { readings: series([3, 1, 2, 1, 1], [2, 4, 5, 4, 3]).reverse() }),
  gap('firing-side-edges', 'March 10 to 16 is the firing side; March 17 stays in', {
    readings: [...series(LOW, HIGH), on('2026-03-10', 5), on(EVALUATED, 5), on('2026-03-17', 3)] }),
  gap('delivery-day-reading', 'a reading on the delivery day is in neither phase', { readings: [...series(LOW, HIGH), on(DELIVERED, 1)] }),
  gap('delivery-day-no-improvement', 'the two tests disagree, with a delivery-day reading: named last', { readings: [...series([3, 1, 1, 1, 1], [2, 3, 4, 4, 4]), on(DELIVERED, 3)] }),
  gap('delivery-day-abstained', 'a delivery-day reading beside an abstention: named last', { readings: [...series([1, 1, 3, 3, 3], HIGH), on(DELIVERED, 3)] }),
  gap('instants', 'instants are placed on the gym day, with an offset or Z', {
    readings: [...series(LOW, []), on('2026-03-19T03:59:59Z', 5), on('2026-03-19T04:00:00Z', 4),
      on('2026-03-21T23:30:00-04:00', 5), on('2026-03-23T12:00:00.000Z', 4), on('2026-03-25T12:00:00Z', 5), on('2026-03-27T12:00:00Z', 4)] }),
  gap('two-on-a-day', 'two readings on a day in a phase', { readings: [...series(LOW, HIGH), on('2026-03-21', 1)] }),
  gap('two-on-the-cut', 'two on the first baseline day, one of them cut off by the five', { readings: [...series(LOW, HIGH), on('2026-03-01', 1)] }),
  gap('two-outside', 'two on a day outside both phases', { readings: [...series(LOW, HIGH), on('2026-03-12', 1), on('2026-03-12', 5), on('2026-04-01', 1), on('2026-04-01', 5)] }),
  gap('value-off-scale', 'a value off the scale inside a phase', { readings: series([2, 1, 6, 1, 2], HIGH) }),
  gap('value-text', 'a value that is text inside a phase', { readings: [...series(LOW, HIGH), on('2026-03-20', '3' as unknown as number)] }),
  gap('value-part', 'part of a point inside a phase', { readings: series(LOW, [4, 4.5, 4, 5, 4]) }),
  gap('value-off-scale-outside', 'a value off the scale outside the phases', { readings: [...series(LOW, HIGH), on('2026-04-01', 9)] }),
  gap('five-latest-and-first', 'the last five before and the first five after', {
    readings: [on('2026-02-20', 5), on('2026-02-22', 5), ...series(LOW, HIGH), on('2026-03-29', 1), on('2026-03-31', 1)] }),
  gap('short-before', 'four before', { readings: series(LOW, HIGH).slice(1) }),
  gap('short-after', 'four after', { readings: series(LOW, HIGH).slice(0, -1) }),
  gap('short-both-straddled', 'short on both sides, with a delivery-day reading', { readings: [...series(LOW, HIGH).slice(1, -1), on(DELIVERED, 3)] }),
  gap('no-readings', 'no readings', { readings: [] }),
  gap('no-bar', 'both phases complete, no bar', {}, null),
  gap('no-bar-straddled', 'no bar, with a delivery-day reading', { readings: [...series(LOW, HIGH), on(DELIVERED, 3)] }, null),
  ...([
    ['platform-owner', { ratifiedByRole: 'platform_owner' }], ['no-account', { ratifiedByAccountId: ' ' }], ['no-sources', { citations: [] }],
    ['other-version', { policyVersion: 'v3' }], ['before-approval', { ratifiedAt: '2026-12-23T18:52:59.999Z' }], ['not-canonical', { ratifiedAt: '2026-12-24T00:00:00Z' }],
    ['other-floor', { bar: { ...APPROVED_GAP_OUTCOME_VERDICT_V2, mannWhitneyNap: { ...APPROVED_GAP_OUTCOME_VERDICT_V2.mannWhitneyNap, minimumNonoverlap: 0.94 } } }],
  ] as const).map(([id, over]) => gap(`refused-${id}`, 'a ratification that is not the approved one is refused', {}, { ...RATIFIED, ...over })),
  gap('ratified-at-approval', 'ratified at the very instant of approval', {}, { ...RATIFIED, ratifiedAt: APPROVED_GAP_OUTCOME_VERDICT_V2_APPROVED_AT }),
  gap('refused-straddled', 'refused, with a delivery-day reading', { readings: [...series(LOW, HIGH), on(DELIVERED, 3)] }, { ...RATIFIED, policyVersion: 'v3' }),
  ...BEFORES.flatMap((before) => AFTERS.map((after) => judged(`judged-${before.join('')}-${after.join('')}`, 'ruling C at 5 against 5', before, after))),

  waiting('this-week-partly', 'this week partly rated', { 'fake-a1': [PART, FULL, FULL, FULL, FULL] }),
  waiting('one-usual-partly', 'one usual week partly rated', { 'fake-a1': [FULL, FULL, PART, FULL, FULL] }),
  waiting('both-partly', 'this week and two usual weeks', { 'fake-a1': [PART, PART, FULL, [5, 1, 0], FULL] }),
  waiting('all-rated', 'nothing missing: not waiting', { 'fake-a1': [FULL, FULL, FULL, FULL, FULL] }),
  waiting('nothing-this-week', 'no session this week', { 'fake-a1': [null, PART, FULL, FULL, FULL], 'fake-a2': [REST, PART, FULL, FULL, FULL] }),
  waiting('history-floor', 'three weeks with a record are enough, two are not; a rest week counts', {
    'fake-a1': [PART, FULL, null, null, FULL], 'fake-a2': [PART, FULL, REST, null, FULL] }),
  waiting('three-quarters-rated', 'exactly three quarters rated is logged', { 'fake-a1': [[4, 3, 0], FULL, FULL, FULL, FULL] }),
  waiting('several', 'the order of the load rows; a row outside the window asks nobody', { 'fake-a1': [PART, FULL, FULL, FULL], 'fake-b2': [PART, FULL, FULL, FULL], 'fake-c3': [FULL, FULL, FULL, FULL], 'fake-z': [PART, FULL, FULL, FULL] },
    [['fake-b2', 0], ['fake-z', 5], ['fake-a1', 1], ['fake-b2', 1], ['fake-c3', 1]]),
  waiting('oldest-week-only', 'an athlete whose one load is in the oldest week is still asked', { 'fake-a1': [PART, FULL, FULL, FULL, FULL] }, [['fake-a1', 4]]),
];

function run(c: GoldenCase): unknown {
  return c.fn === 'readLoadWaiting'
    ? readLoadWaiting(c.input.rows as WeeklyLoadRow[], c.input.coverage as WeeklyCoverageRow[])
    : assessGapOutcome(c.input.gap as GapOutcomeInput, c.input.ratified as RatifiedGapOutcomeVerdictBar | null);
}

const OUTCOMES = CASES.map((c) => ({ ...c, expected: JSON.parse(JSON.stringify(run(c))) as Out }));

function buildGolden(): string {
  const head = JSON.stringify({
    schema: 1,
    sources: ['gapOutcome.ts', 'gapOutcomeVerdictPolicy.ts', 'gapOutcomeVerdictApprovedV2.ts', 'weeklySessionLoad.ts'].map((file) => `apps/web/src/server/pilot/${file}`),
    generatedBy: 'apps/web/src/server/pilot/gapOutcomeGolden.test.ts',
    note: 'Synthetic parity fixtures: made-up readings and made-up ratification records. Parity proves equivalence on these inputs, not validity.',
    tolerance: { relative: 0, absolute: 0 },
    approvedBar: APPROVED_GAP_OUTCOME_VERDICT_V2,
    approvedAt: APPROVED_GAP_OUTCOME_VERDICT_V2_APPROVED_AT,
  }).slice(0, -1);
  // One case to a line, and the approved bar once: a case carrying it unchanged says "approved".
  const lines = OUTCOMES.map(({ input, ...c }) => {
    const ratified = input.ratified as Out | undefined;
    const slim = ratified ? {
      ...ratified,
      bar: ratified.bar === APPROVED_GAP_OUTCOME_VERDICT_V2 ? 'approved' : ratified.bar,
      citations: ratified.citations.length > 0 ? 'approved' : [],
    } : ratified;
    return JSON.stringify({ ...c, input: { ...input, ...(ratified === undefined ? {} : { ratified: slim }) } });
  });
  return `${head},\n"cases": [\n${lines.join(',\n')}\n]}\n`;
}

describe('gap outcome golden vectors', () => {
  const text = buildGolden();
  const gaps = OUTCOMES.filter((c) => c.fn === 'assessGapOutcome').map((c) => c.expected);

  it('the committed golden file matches what the TypeScript computes', () => {
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    // Read before anything is written, and never written in CI (readersGolden.test.ts).
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it('case ids are unique', () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
  });

  it('the cases reach every outcome and every reason a full pair of phases can give', () => {
    expect([...new Set(gaps.map((g) => g.outcome))].sort()).toEqual(['improvement_supported', 'no_improvement_shown', 'unassessed']);
    // Five complete points a side can never be too short for ruling C.
    const unreachable = ['SCD_PHASE_TOO_SHORT', 'CDC_TOO_FEW_POINTS'];
    expect([...new Set(gaps.flatMap((g) => g.reasons as string[]))].sort())
      .toEqual(GAP_OUTCOME_REASONS.filter((reason) => !unreachable.includes(reason)).sort());
  });
});
