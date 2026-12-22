/**
 * Golden vectors for Progression Intelligence's seven suggestion rules (build item 7b, part 3):
 * deriveSuggestions in progressionSuggestions.ts, the pure rule evaluation over already-fetched
 * aggregates (Rules 1-5 and 7's own inputs; Rule 6 and Rule 7 read the load-jump and wellness
 * readings that weeklySessionLoad.ts and wellnessTrend.ts produce, covered by readersGolden).
 *
 * Same pattern as the other golden suites: this writes the TypeScript answers to
 * research/sim/golden/progression_rules.json and fails when the file no longer matches; the
 * Python twin (progression_rules.py) reads the same file. NO POLICY LIVES HERE: the 1.0 readiness
 * drop, 2 check-ins, 3 training days, 0.5 ratio, 2.0 load ratio, the 28- and 60-day silence windows
 * are the code's own; every row below is made up.
 *
 * Regenerate after a deliberate change to progressionSuggestions.ts:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/progressionRulesGolden
 * then run `python3 -m pytest research/sim` and commit both.
 */

import fs from 'node:fs';
import path from 'node:path';

import { deriveSuggestions } from './progressionSuggestions';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const GOLDEN_FILE = path.join(REPO_ROOT, 'research/sim/golden/progression_rules.json');

type Args = Record<string, unknown>;
type Out = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface GoldenCase {
  readonly id: string;
  readonly covers: string;
  readonly input: Args;
}

const TODAY = '2026-12-20';
const QUIET = {
  readiness_early_avg: null, readiness_late_avg: null, readiness_early_count: 0, readiness_late_count: 0,
  training_days_early: 0, training_days_late: 0, training_days_recorded_late: 0,
};
const row = (athlete_id: string, over: Args = {}) => ({ athlete_id, ...QUIET, ...over });
const ready = (early: number | null, late: number | null, ec = 3, lc = 3): Args => ({
  readiness_early_avg: early, readiness_late_avg: late, readiness_early_count: ec, readiness_late_count: lc,
});
const days = (early: number, late: number, recorded = 5): Args => ({
  training_days_early: early, training_days_late: late, training_days_recorded_late: recorded,
});
const jump = (athlete_id: string, ratio: number, over: Args = {}) => ({
  athlete_id, acute_load: 600, usual_weekly_load: 300, ratio, prior_weeks_with_load: 4,
  rest_weeks_marked: 0, back_from_rest: false, ...over,
});
const decline = (athlete_id: string, item: 'energy' | 'soreness', prior: number, recent: number) => ({
  athlete_id, item, direction: item === 'energy' ? 'higher_is_better' : 'higher_is_worse',
  recent_avg: recent, prior_avg: prior, recent_count: 3, prior_count: 5,
});
const stall = (athlete_id: string, count: number, oldest: string, newest?: string) => ({
  athlete_id, stalled_count: count, oldest_due_date: oldest, ...(newest ? { newest_due_date: newest } : {}),
});
const transfer = (athlete_id: string, metric: string, cm: number, cx: number, lm: number, lx: number) => ({
  athlete_id, metric_kind: metric, controlled_makes: cm, controlled_misses: cx, live_makes: lm, live_misses: lx,
});
const loss = (athlete_id: string, count: number, over: Args = {}) => ({
  athlete_id, loss_count: count, most_recent_lesson_note: 'Dropped the guard', most_recent_competition_name: 'Club Open',
  most_recent_competition_date: '2026-12-10', ...over,
});
const c = (id: string, covers: string, input: Args): GoldenCase => ({ id, covers, input: { today: TODAY, ...input } });

const CASES: readonly GoldenCase[] = [
  c('empty', 'no inputs, no suggestions', { rollup: [] }),
  // Rule 1
  c('r1-exactly-one-point', 'readiness 4.0 to 3.0 with 3 and 3 check-ins: Rule 1 speaks', { rollup: [row('a', ready(4, 3))] }),
  c('r1-just-short', '4.0 to 3.01 is under a point: silent', { rollup: [row('a', ready(4, 3.01))] }),
  c('r1-counts-exactly-two', 'two check-ins in each half is enough', { rollup: [row('a', ready(4, 2, 2, 2))] }),
  c('r1-count-one', 'one check-in in the older half is too few', { rollup: [row('a', ready(4, 2, 1, 3))] }),
  c('r1-null-average', 'a missing average is silent', { rollup: [row('a', ready(null, 2))] }),
  c('r1-tie-rounding', 'averages that sit on a tie print the way JavaScript prints them (4.25 reads 4.3, 3.25 reads 3.3)', { rollup: [row('a', ready(4.25, 3.25))] }),
  c('r1-open-endurance', 'an open endurance gap silences Rule 1', { rollup: [row('a', ready(4, 2))], openGapTypes: { a: ['endurance'] } }),
  c('r1-closed-inside-window', 'an endurance gap closed on the first day of the 28-day window silences it', { rollup: [row('a', ready(4, 2))], closedGapDays: { a: { endurance: '2026-11-23' } } }),
  c('r1-closed-before-window', 'an endurance gap closed the day before the window starts does not', { rollup: [row('a', ready(4, 2))], closedGapDays: { a: { endurance: '2026-11-22' } } }),
  c('r1-open-recovery-no-jump', 'an open recovery gap with no load jump leaves Rule 1 speaking', { rollup: [row('a', ready(4, 2))], openGapTypes: { a: ['recovery'] } }),
  c('r1-open-recovery-with-jump', 'an open recovery gap with the load jump still present silences Rule 1', {
    rollup: [row('a', ready(4, 2))], openGapTypes: { a: ['recovery'] }, loadJumps: [jump('a', 2.5)],
  }),
  // Rule 2
  c('r2-three-to-one', 'training days 3 to 1: half of 3 is 1.5, so 1 fires', { rollup: [row('a', days(3, 1))] }),
  c('r2-three-to-two', '3 to 2 is not at most half: silent', { rollup: [row('a', days(3, 2))] }),
  c('r2-four-to-two', '4 to 2 is exactly half: fires', { rollup: [row('a', days(4, 2))] }),
  c('r2-early-too-few', 'an older half with only 2 days is not a habit: silent', { rollup: [row('a', days(2, 0))] }),
  c('r2-no-register', 'no register in the newer half (recorded 0): silent', { rollup: [row('a', days(5, 0, 0))] }),
  c('r2-open-mental', 'an open mental gap silences Rule 2', { rollup: [row('a', days(4, 1))], openGapTypes: { a: ['mental'] } }),
  // Rule 3
  c('r3-one', 'one stalled drill reads singular', { rollup: [], stalled: [stall('a', 1, '2026-12-01')] }),
  c('r3-three', 'three stalled drills read plural', { rollup: [], stalled: [stall('a', 3, '2026-11-20', '2026-12-05')] }),
  c('r3-open-mental', 'an open mental gap silences Rule 3', { rollup: [], stalled: [stall('a', 2, '2026-12-01')], openGapTypes: { a: ['mental'] } }),
  c('r3-closed-after-due', 'a mental gap closed on the newest due date silences it', { rollup: [], stalled: [stall('a', 2, '2026-11-20', '2026-12-05')], closedGapDays: { a: { mental: '2026-12-05' } } }),
  c('r3-closed-before-due', 'a mental gap closed before the newest due date does not', { rollup: [], stalled: [stall('a', 2, '2026-11-20', '2026-12-05')], closedGapDays: { a: { mental: '2026-12-04' } } }),
  c('r3-oldest-stands-in', 'with no newest date, the oldest stands in for the silence test', { rollup: [], stalled: [stall('a', 2, '2026-12-01')], closedGapDays: { a: { mental: '2026-12-01' } } }),
  c('r3-rule2-spoke', 'when Rule 2 already spoke for the athlete, Rule 3 folds into silence', { rollup: [row('a', days(4, 1))], stalled: [stall('a', 2, '2026-12-01'), stall('b', 2, '2026-12-01')] }),
  // Rule 4
  c('r4-basic', 'controlled 8 of 10, live 1 of 10: 80% and 10%', { rollup: [], transferFailures: [transfer('a', 'jab', 8, 2, 1, 9)] }),
  c('r4-zero-live', 'no live attempts reads 0%', { rollup: [], transferFailures: [transfer('a', 'jab', 5, 0, 0, 0)] }),
  c('r4-half-rounds-up', '1 of 8 is 12.5%, which Math.round reads as 13', { rollup: [], transferFailures: [transfer('a', 'hook', 7, 1, 1, 7)] }),
  c('r4-controlled-half-rounds-up', 'a controlled rate of 1 of 8 (12.5%) reads 13%, as the live rate does', { rollup: [], transferFailures: [transfer('a', 'cross', 1, 7, 0, 8)] }),
  c('r4-two-metrics', 'two failing metrics for one athlete give two suggestions', { rollup: [], transferFailures: [transfer('a', 'jab', 8, 2, 1, 9), transfer('a', 'slip', 9, 1, 2, 8)] }),
  c('r4-open-skill', 'an open skill gap silences Rule 4', { rollup: [], transferFailures: [transfer('a', 'jab', 8, 2, 1, 9)], openGapTypes: { a: ['skill'] } }),
  c('r4-closed-edge-inside', 'a skill gap closed 60 days ago (the first day of the 61-day window) silences it', { rollup: [], transferFailures: [transfer('a', 'jab', 8, 2, 1, 9)], closedGapDays: { a: { skill: '2026-10-21' } } }),
  c('r4-closed-edge-outside', 'a skill gap closed 61 days ago does not', { rollup: [], transferFailures: [transfer('a', 'jab', 8, 2, 1, 9)], closedGapDays: { a: { skill: '2026-10-20' } } }),
  // Rule 5
  c('r5-one', 'one recorded loss reads singular', { rollup: [], competitionLosses: [loss('a', 1)] }),
  c('r5-many', 'three losses read plural', { rollup: [], competitionLosses: [loss('a', 3)] }),
  c('r5-open-technique', 'an open technique gap silences Rule 5', { rollup: [], competitionLosses: [loss('a', 1)], openGapTypes: { a: ['technique'] } }),
  c('r5-closed-after-bout-typed-late', 'a gap closed after the bout does not hide a loss typed in later', { rollup: [], competitionLosses: [loss('a', 1, { last_entered_day: '2026-12-18' })], closedGapDays: { a: { technique: '2026-12-15' } } }),
  c('r5-closed-covers-entry', 'a gap closed on the day the loss was entered silences it', { rollup: [], competitionLosses: [loss('a', 1, { last_entered_day: '2026-12-15' })], closedGapDays: { a: { technique: '2026-12-15' } } }),
  c('r5-no-entered-day-uses-bout', 'with no entered day, the bout day decides', { rollup: [], competitionLosses: [loss('a', 1)], closedGapDays: { a: { technique: '2026-12-10' } } }),
  // Rule 6
  c('r6-exactly-two', 'a ratio of exactly 2.0 fires Rule 6', { rollup: [], loadJumps: [jump('a', 2)] }),
  c('r6-just-under', 'a ratio of 1.99 is silent', { rollup: [], loadJumps: [jump('a', 1.99)] }),
  c('r6-rounding', 'ratio 2.25 prints 2.3 (a tie JavaScript rounds up), loads round half up', { rollup: [], loadJumps: [jump('a', 2.25, { acute_load: 600.5, usual_weekly_load: 266.5 })] }),
  c('r6-rest-weeks', 'marked rest weeks in the usual week are named, and "back from rest" when the last one is', { rollup: [], loadJumps: [jump('a', 2.5, { rest_weeks_marked: 2, back_from_rest: true })] }),
  c('r7-rest-week', 'Rule 7 names one marked rest week that is not the week just before', { rollup: [], loadJumps: [jump('a', 2.5, { rest_weeks_marked: 1 })], wellnessDeclines: [decline('a', 'energy', 3.8, 2.6)] }),
  c('r6-open-endurance', 'an open endurance gap silences Rule 6', { rollup: [], loadJumps: [jump('a', 2.5)], openGapTypes: { a: ['endurance'] } }),
  c('r6-open-recovery', 'an open recovery gap silences Rule 6', { rollup: [], loadJumps: [jump('a', 2.5)], openGapTypes: { a: ['recovery'] } }),
  c('r6-closed-endurance-window', 'an endurance gap closed on the first day of the 35-day window silences it', { rollup: [], loadJumps: [jump('a', 2.5)], closedGapDays: { a: { endurance: '2026-11-16' } } }),
  c('r6-closed-endurance-before', 'one closed the day before does not', { rollup: [], loadJumps: [jump('a', 2.5)], closedGapDays: { a: { endurance: '2026-11-15' } } }),
  c('r6-rule1-spoke', 'when Rule 1 spoke for the athlete, Rule 6 stays silent', { rollup: [row('a', ready(4, 2))], loadJumps: [jump('a', 2.5)], wellnessDeclines: [] }),
  // Rule 7
  c('r7-energy', 'a load jump with energy down: Rule 7 speaks instead of Rule 6', { rollup: [], loadJumps: [jump('a', 2.5)], wellnessDeclines: [decline('a', 'energy', 3.8, 2.6)] }),
  c('r7-soreness', 'a load jump with soreness up', { rollup: [], loadJumps: [jump('a', 2.5)], wellnessDeclines: [decline('a', 'soreness', 2, 3.25)] }),
  c('r7-readiness-only', 'a load jump with only the readiness drop: Rule 7 carries the readiness numbers and Rule 1 stays silent', { rollup: [row('a', ready(4, 2))], loadJumps: [jump('a', 2.5)] }),
  c('r7-all-signals', 'every signal at once, in the order energy, soreness, readiness', {
    rollup: [row('a', ready(4.25, 3.25))], loadJumps: [jump('a', 3)], wellnessDeclines: [decline('a', 'energy', 4, 3), decline('a', 'soreness', 2, 3)],
  }),
  c('r7-no-jump', 'wellness down with no load jump: Rule 7 is silent', { rollup: [], loadJumps: [], wellnessDeclines: [decline('a', 'energy', 4, 2)] }),
  c('r7-jump-under-ratio', 'a reading under 2.0 never speaks', { rollup: [], loadJumps: [jump('a', 1.9)], wellnessDeclines: [decline('a', 'energy', 4, 2)] }),
  c('r7-open-recovery', 'an open recovery gap silences Rule 7 (and Rules 6 and 1)', {
    rollup: [row('a', ready(4, 2))], loadJumps: [jump('a', 2.5)], wellnessDeclines: [decline('a', 'energy', 4, 2)], openGapTypes: { a: ['recovery'] },
  }),
  c('r7-open-endurance-still-speaks', 'an open endurance gap does not silence Rule 7: falling wellness is new', {
    rollup: [], loadJumps: [jump('a', 2.5)], wellnessDeclines: [decline('a', 'energy', 4, 2)], openGapTypes: { a: ['endurance'] },
  }),
  c('r7-other-athletes-decline', 'a decline for another athlete does not count: Rule 6 speaks instead', { rollup: [], loadJumps: [jump('a', 2.5)], wellnessDeclines: [decline('b', 'energy', 4, 2)] }),
  // Together
  c('board-order', 'several athletes and rules: the board keeps rule order, Rule 7 last', {
    rollup: [row('a', { ...ready(4, 2), ...days(4, 1) }), row('b', ready(4, 2)), row('c', days(5, 1))],
    stalled: [stall('c', 2, '2026-12-01'), stall('d', 1, '2026-12-02')],
    transferFailures: [transfer('d', 'jab', 8, 2, 1, 9)],
    competitionLosses: [loss('e', 2)],
    loadJumps: [jump('b', 2.4), jump('f', 2.1), jump('g', 2.2)],
    wellnessDeclines: [decline('g', 'soreness', 2, 3.5)],
  }),
  c('quiet-board', 'a recovery gap closed long ago and a quiet board: nothing speaks', { rollup: [row('a', ready(4, 3.5))], closedGapDays: { a: { recovery: '2026-01-01' } } }),
];

const PINNED: Readonly<Record<string, (e: Out) => unknown>> = {
  'empty': (e) => e.length === 0,
  'r1-exactly-one-point': (e) => e.length === 1 && e[0].rule === 'readiness_falling' && e[0].evidence.readiness_early_avg === 4,
  'r1-just-short': (e) => e.length === 0,
  'r1-counts-exactly-two': (e) => e.length === 1,
  'r1-count-one': (e) => e.length === 0,
  'r1-null-average': (e) => e.length === 0,
  'r1-tie-rounding': (e) => e[0].suggested_description.includes('from an average of 4.3 to 3.3'),
  'r1-open-endurance': (e) => e.length === 0,
  'r1-closed-inside-window': (e) => e.length === 0,
  'r1-closed-before-window': (e) => e.length === 1,
  'r1-open-recovery-no-jump': (e) => e.length === 1 && e[0].rule === 'readiness_falling',
  'r1-open-recovery-with-jump': (e) => e.length === 0,
  'r2-three-to-one': (e) => e.length === 1 && e[0].rule === 'training_days_dropping',
  'r2-three-to-two': (e) => e.length === 0,
  'r2-four-to-two': (e) => e.length === 1,
  'r2-early-too-few': (e) => e.length === 0,
  'r2-no-register': (e) => e.length === 0,
  'r2-open-mental': (e) => e.length === 0,
  'r3-one': (e) => e.length === 1 && e[0].suggested_description.startsWith('1 drill assignment past due'),
  'r3-three': (e) => e.length === 1 && e[0].suggested_description.startsWith('3 drill assignments past due'),
  'r3-open-mental': (e) => e.length === 0,
  'r3-closed-after-due': (e) => e.length === 0,
  'r3-closed-before-due': (e) => e.length === 1,
  'r3-oldest-stands-in': (e) => e.length === 0,
  'r3-rule2-spoke': (e) => e.map((s: Out) => `${s.athlete_id}:${s.rule}`).join() === 'a:training_days_dropping,b:assignments_stalled',
  'r4-basic': (e) => e[0].suggested_description.includes('(8/10, 80%)') && e[0].suggested_description.includes('(1/10, 10%)'),
  'r4-zero-live': (e) => e[0].suggested_description.includes('(0/0, 0%)'),
  'r4-half-rounds-up': (e) => e[0].suggested_description.includes('(1/8, 13%)'),
  'r4-controlled-half-rounds-up': (e) => e[0].suggested_description.includes('(1/8, 13%)'),
  'r4-two-metrics': (e) => e.length === 2,
  'r4-open-skill': (e) => e.length === 0,
  'r4-closed-edge-inside': (e) => e.length === 0,
  'r4-closed-edge-outside': (e) => e.length === 1,
  'r5-one': (e) => e[0].suggested_description.startsWith('1 recorded competition loss, most'),
  'r5-many': (e) => e[0].suggested_description.startsWith('3 recorded competition losses, most'),
  'r5-open-technique': (e) => e.length === 0,
  'r5-closed-after-bout-typed-late': (e) => e.length === 1,
  'r5-closed-covers-entry': (e) => e.length === 0,
  'r5-no-entered-day-uses-bout': (e) => e.length === 0,
  'r6-exactly-two': (e) => e.length === 1 && e[0].rule === 'load_jumped',
  'r6-just-under': (e) => e.length === 0,
  'r6-rest-weeks': (e) => e[0].suggested_description.includes(', includes 2 marked rest weeks, back from rest;') && e[0].evidence.rest_weeks_marked === 2,
  'r7-rest-week': (e) => e[0].rule === 'load_up_wellness_down' && e[0].suggested_description.includes('(2.5x, includes 1 marked rest week);') && e[0].evidence.back_from_rest === 0,
  'r6-rounding': (e) => e[0].evidence.ratio_shown === '2.3' && e[0].evidence.acute_load === 601 && e[0].evidence.usual_weekly_load === 267,
  'r6-open-endurance': (e) => e.length === 0,
  'r6-open-recovery': (e) => e.length === 0,
  'r6-closed-endurance-window': (e) => e.length === 0,
  'r6-closed-endurance-before': (e) => e.length === 1,
  'r6-rule1-spoke': (e) => e.length === 1 && e[0].rule === 'load_up_wellness_down',
  'r7-energy': (e) => e.length === 1 && e[0].rule === 'load_up_wellness_down' && e[0].evidence.energy_prior_avg === 3.8,
  'r7-soreness': (e) => e.length === 1 && e[0].suggested_description.includes('soreness 2.0 → 3.3'),
  'r7-readiness-only': (e) => e.length === 1 && e[0].rule === 'load_up_wellness_down' && e[0].evidence.readiness_early_avg === 4,
  'r7-all-signals': (e) => e.length === 1 && /energy 4\.0 → 3\.0; soreness 2\.0 → 3\.0; readiness 4\.3 → 3\.3/.test(e[0].suggested_description),
  'r7-no-jump': (e) => e.length === 0,
  'r7-jump-under-ratio': (e) => e.length === 0,
  'r7-open-recovery': (e) => e.length === 0,
  'r7-open-endurance-still-speaks': (e) => e.length === 1 && e[0].rule === 'load_up_wellness_down',
  'r7-other-athletes-decline': (e) => e.length === 1 && e[0].rule === 'load_jumped',
  'board-order': (e) => e.map((s: Out) => `${s.athlete_id}:${s.rule}`).join() === 'a:readiness_falling,a:training_days_dropping,c:training_days_dropping,d:assignments_stalled,d:transfer_check_failed,e:competition_loss_unresolved,f:load_jumped,b:load_up_wellness_down,g:load_up_wellness_down',
  'quiet-board': (e) => e.length === 0,
};

const mapOf = <T>(obj: unknown): Map<string, T> => new Map(Object.entries((obj ?? {}) as Record<string, T>));

function run(a: Args): unknown {
  const open = new Map(Object.entries((a.openGapTypes ?? {}) as Record<string, string[]>).map(([k, v]) => [k, new Set(v)]));
  const closed = new Map(Object.entries((a.closedGapDays ?? {}) as Record<string, Record<string, string>>).map(([k, v]) => [k, mapOf<string>(v)]));
  return deriveSuggestions(
    a.rollup as never, (a.stalled ?? []) as never, open, (a.transferFailures ?? []) as never,
    (a.competitionLosses ?? []) as never, (a.loadJumps ?? []) as never, (a.wellnessDeclines ?? []) as never,
    closed, a.today as string,
  );
}

const replacer = (_key: string, value: unknown) =>
  (typeof value === 'number' && !Number.isFinite(value) ? { $nonFinite: String(value) } : value);

function buildGolden(): string {
  const doc = {
    schema: 1,
    source: 'apps/web/src/server/pilot/progressionSuggestions.ts (deriveSuggestions)',
    generatedBy: 'apps/web/src/server/pilot/progressionRulesGolden.test.ts',
    note: 'Synthetic parity fixtures: made-up rows. The thresholds are the code\'s own; none is ratified here. Parity proves equivalence on these inputs, not that the rules are right.',
    tolerance: { relative: 1e-12, absolute: 1e-12 },
    cases: CASES.map((k) => ({ id: k.id, fn: 'deriveSuggestions', covers: k.covers, input: k.input, expected: run(k.input) })),
  };
  return `${JSON.stringify(doc, replacer, 2)}\n`;
}

describe('progression rules golden vectors', () => {
  const text = buildGolden();
  const cases = (JSON.parse(text) as { cases: Array<{ id: string; expected: unknown }> }).cases;

  it('the committed golden file matches what the TypeScript computes', () => {
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.mkdirSync(path.dirname(GOLDEN_FILE), { recursive: true });
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it('case ids are unique and every case has a pin', () => {
    expect(new Set(cases.map((k) => k.id)).size).toBe(cases.length);
    expect(cases.map((k) => k.id).filter((id) => !(id in PINNED))).toEqual([]);
  });

  it('every case lands on the branch it is there to cover', () => {
    const unpinned = Object.entries(PINNED).filter(([id, pin]) => {
      const found = cases.find((k) => k.id === id);
      return !(found && pin(found.expected as Out) === true);
    }).map(([id]) => id);
    expect(unpinned).toEqual([]);
  });

  it('every rule speaks at least once', () => {
    const rules = new Set(cases.flatMap((k) => (k.expected as Out[]).map((s) => s.rule)));
    expect(rules).toEqual(new Set([
      'readiness_falling', 'training_days_dropping', 'assignments_stalled', 'transfer_check_failed',
      'competition_loss_unresolved', 'load_jumped', 'load_up_wellness_down',
    ]));
  });
});
