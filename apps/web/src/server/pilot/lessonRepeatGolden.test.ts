/**
 * Golden vectors for the repeated-lesson simulation (ALGO-REPEAT-LESSON-DESIGN).
 *
 * research/sim/repeat_sim/rules.py copies what stands between one lesson and the stronger labels: the engine's transfer,
 * retention, one-fault, same-coaches and single-case blockers (patterns/lessons.ts), and the label step's delayed probe,
 * overlap (call B), order and counts (lessonLabelStep.ts). This suite runs made-up lessons through the real engine and the
 * real label step under the approved v2 values, writes their answers to research/sim/golden/lesson_repeat.json, and fails
 * when the file no longer matches; the Python suite reads the same file. All readings are made up.
 *
 * To regenerate after a deliberate change:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/lessonRepeatGolden
 * then run `python3 -m pytest research/sim` and commit both.
 */

import fs from 'node:fs';
import path from 'node:path';

import { decideLessonLabel, type LessonForLabel } from './lessonLabelStep';
import { APPROVED_LESSON_POLICY_V2 } from './lessonPolicyApprovedV2';
import { convertLessonBar } from './lessonPolicyConverter';
import { evaluateValidatedAthleteLesson } from './patterns/lessons';
import type { BehaviourObservation } from './patterns/types';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../..', 'research/sim/golden/lesson_repeat.json');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Times in the file are ms from here: midday at the gym, from April, so no clock change falls between the readings. */
const DAY_0 = Date.UTC(2026, 3, 1, 15);
const SCOPE = { organizationId: 'org-fixture', athleteId: 'athlete-fixture', behaviourKey: 'behaviour-fixture' };
const iso = (ms: number): string => new Date(DAY_0 + ms).toISOString();

const converted = convertLessonBar({ policyVersion: 'golden-fixture', ratifiedByAccountId: 'fixture-account', ratifiedAt: iso(-DAY), ...APPROVED_LESSON_POLICY_V2 });
if (converted.state !== 'converted') throw new Error(JSON.stringify(converted));
const { policies } = converted;

/** [ms, coach, chances a minute apart]: a letter is a setting, a capital one shows the fault. "Ab" is a fault in a, then a clear chance in b. */
type Session = readonly [number, string, string];
interface Lesson { drill: string; start: number; end: number | null; look: number; looked: boolean; standing: boolean; before: Session[]; after: Session[] }
const TRAINED = 'a';

const readingsOf = (sessions: readonly Session[]): BehaviourObservation[] => sessions.flatMap(([at, coach, chances]) => (
  [...chances].map((chance, k) => ({
    ...SCOPE, observationId: `r-${at}-${k}`, sessionId: `s-${at}`, taskContextKey: chance.toLowerCase(), taskConstraint: 'live' as const,
    fatigueContext: 'unknown' as const, observedAt: iso(at + k * 60_000), source: { type: 'coach_tag' as const, quality: 'moderate' as const, referenceId: `ref-${at}-${k}` },
    observerAccountId: coach, interpretation: 'human_observed' as const,
    polarity: chance === chance.toLowerCase() ? 'counterexample' as const : 'occurrence' as const,
    attribution: { target: 'athlete' as const, certainty: 'probable' as const },
  }))));

function forLabel(lesson: Lesson, index: number): LessonForLabel {
  const executionId = `lesson-${index}`;
  const [startedAt, endedAt] = [iso(lesson.start), lesson.end === null ? null : iso(lesson.end)];
  const { verdictPolicy, dualCriterionRule, lessonPolicy } = policies.behaviourLesson;
  const evaluation = evaluateValidatedAthleteLesson({
    ...SCOPE, patternState: 'ESTABLISHED_IN_CONTEXT', policy: lessonPolicy, singleCaseDesignPolicy: verdictPolicy, dualCriterionRule,
    improvementDirection: 'decrease', asOf: iso(lesson.look),
    intervention: {
      ...SCOPE, interventionId: executionId, decisionId: 'd-1', startedAt, endedAt, trainedTaskContextKey: TRAINED,
      adherence: 'delivered_as_planned', description: 'fixture',
    },
    outcome: { outcomeId: `o-${index}`, interventionId: executionId, matchState: 'match', reviewedByAccountId: 'coach-a', reviewedAt: iso(lesson.look) },
    preObservations: readingsOf(lesson.before), postObservations: readingsOf(lesson.after),
  });
  return {
    ...SCOPE, executionId, protocolId: lesson.drill, startedAt, endedAt, adherence: 'delivered_as_planned',
    look: lesson.looked ? { evaluation, baselineFrom: iso(-10_000 * DAY), patternSnapshotId: `snapshot-${index}`, patternEstablishedWhenBegun: lesson.standing } : null,
  };
}

/** What the twin models. Any other blocker or reason means the case is not what the simulation runs, and fails the suite. */
const BLOCKERS = ['NO_RETENTION_EVIDENCE', 'NO_TRANSFER_EVIDENCE', 'POST_INTERVENTION_REGRESSION', 'RETENTION_WINDOW_NOT_ELAPSED', 'SCD_BASELINE_UNSTABLE',
  'SCD_NO_EFFECT_DETECTED', 'SCD_PHASE_TOO_SHORT', 'SERIES_OBSERVERS_DIFFER'];
const PROBE = ['LESSON_NOT_ENDED', 'NO_DELAYED_PROBE_IN_WINDOW', 'BASELINE_RANGE_REACHES_ZERO', 'DELAYED_PROBE_NOT_HELD'];

function answers(lessons: readonly Lesson[]) {
  const given = lessons.map(forLabel);
  return given.map((lesson) => {
    const decision = decideLessonLabel({ ...SCOPE, improvementDirection: 'decrease', policies, executionId: lesson.executionId, lessons: given });
    if (decision.state !== 'decided') throw new Error(JSON.stringify(decision));
    const strongest = decision.standings[decision.standings.length - 1];
    return {
      blockers: lesson.look ? [...lesson.look.evaluation.blockers].sort() : null,
      probe: strongest.reasons.find((reason) => PROBE.includes(reason)) ?? null,
      openAlongside: decision.openAlongside.map((id) => given.findIndex((each) => each.executionId === id)),
      label: decision.label,
      behind: decision.behind.map(({ executionId }) => given.findIndex((each) => each.executionId === executionId)),
    };
  });
}

/** mulberry32: a small seeded generator, so the same lessons are made every time. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function madeUp(seed: number): Lesson[] {
  const random = seeded(seed);
  const pick = <T,>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
  const chances = pick([2, 4, 10]);
  const gap = pick([3, 4, 7]);
  const session = (day: number, share: number, coach: string): Session => [day * DAY, coach, Array.from({ length: chances }, () => {
    const setting = pick(['a', 'b', 'b', 'c']);
    return random() < share ? setting.toUpperCase() : setting;
  }).join('')];
  let day = 60;
  return Array.from({ length: pick([1, 2, 3, 4]) }, () => {
    const [points, coachAfter] = [pick([4, 5, 5, 5, 5, 6]), pick(['coach-a', 'coach-a', 'coach-a', 'coach-a', 'coach-a', 'coach-b'])];
    const works = pick([0, 0, 0.05, 0.05, 0.5, 0.95]);
    const before = Array.from({ length: pick([4, 5, 8, 9, 14]) }, (_, i) => session(day - i * gap, 0.95, 'coach-a')).reverse();
    const after = Array.from({ length: points }, (_, i) => session(day + (i + 1) * gap, works, coachAfter));
    const start = day * DAY + 2 * HOUR;
    const look = after[points - 1][0] + HOUR;
    const end = pick([start, start, start, start, start, start + 2 * gap * DAY, look + DAY, start - DAY, null]);
    // Mostly after the last look, sometimes the same session, sometimes before it.
    day += pick([points * gap, points * gap, points * gap + 7, 2 * gap]);
    return { drill: pick(['drill-1', 'drill-1', 'drill-1', 'drill-1', 'drill-2']), start, end, look, looked: random() < 0.95, standing: random() < 0.95, before, after };
  });
}

/** One plain lesson: 9 sessions of faults, then 5 clear ones, given right after a session. */
function plain(day: number, over: Partial<Lesson> = {}, after = Array.from({ length: 5 }, () => 'abab')): Lesson {
  const before = Array.from({ length: 9 }, (_, i): Session => [(day - (8 - i) * 3) * DAY, 'coach-a', 'ABAB']);
  const start = day * DAY + 2 * HOUR;
  return {
    drill: 'drill-1', start, end: start, look: (day + 15) * DAY + HOUR, looked: true, standing: true, before,
    after: after.map((chances, i): Session => [(day + 3 * (i + 1)) * DAY, 'coach-a', chances]), ...over,
  };
}
const [first, second, third] = [plain(60), plain(75), plain(90)];
const NAMED: Record<string, { lessons: Lesson[]; intended: (string | null)[] }> = {
  'three, each begun in the session of the last look': { lessons: [first, second, third], intended: ['improved_after', 'likely_worked', 'worked_replicated'] },
  'a second begun one session too soon': { lessons: [first, plain(72)], intended: ['improved_after', 'improved_after'] },
  'one fault in the trained setting blocks every label': { lessons: [plain(60, {}, ['abab', 'abab', 'Abab', 'abab', 'abab'])], intended: [null] },
  'one fault in another setting does not': { lessons: [plain(60, {}, ['abab', 'abab', 'aBab', 'abab', 'abab'])], intended: ['improved_after'] },
  'a fault while the lesson still ran is the drill': { lessons: [plain(60, { end: 64 * DAY }, ['Abab', 'abab', 'abab', 'abab', 'abab'])], intended: ['improved_after'] },
  'no clear chance in another setting': { lessons: [plain(60, {}, Array.from({ length: 5 }, () => 'aaaa'))], intended: [null] },
  'the first session after is as bad as before, in another setting': { lessons: [first, plain(75, {}, ['BBBB', 'abab', 'abab', 'abab', 'abab'])], intended: ['improved_after', null] },
  'a baseline session with no fault': {
    lessons: [first, plain(75, { before: plain(75).before.map(([at, coach], i): Session => [at, coach, i === 4 ? 'abab' : 'ABAB']) })], intended: ['improved_after', null],
  },
  'another drill': { lessons: [first, { ...second, drill: 'drill-2' }], intended: ['improved_after', 'improved_after'] },
  'a pattern that did not stand': { lessons: [first, { ...second, standing: false }, third], intended: ['improved_after', null, 'likely_worked'] },
  'a second begun at the very moment of the last look': { lessons: [first, plain(75, { start: first.look, end: first.look })], intended: ['improved_after', 'improved_after'] },
  'a second begun a minute before it': {
    lessons: [first, plain(75, { start: first.look - 60_000, end: first.look - 60_000 })], intended: ['improved_after', 'improved_after'],
  },
  'another begun at the very moment of this look': { lessons: [first, { ...second, start: first.look, end: null, looked: false }], intended: ['improved_after', null] },
  ...Object.fromEntries(([['24 hours', 62, 61 * DAY, true], ['a minute under 24 hours', 62, 61 * DAY + 60_000, false], ['7 days', 68, 61 * DAY, true],
    ['a minute over 7 days', 68, 61 * DAY - 60_000, false]] as const).map(([wait, day, end, held]) => {
    // The first session after comes this long after the lesson ended, and the others are past the 7 days.
    const after = [0, 8, 11, 14, 17].map((later): Session => [(day + later) * DAY, 'coach-a', 'abab']);
    const moved = { ...first, start: end, end, after, look: after[4][0] + HOUR };
    return [`a first session exactly ${wait} after it ended`, { lessons: [moved, plain(93)], intended: ['improved_after', held ? 'likely_worked' : 'improved_after'] }];
  })),
  ...Object.fromEntries(([['24 hours', 0], ['a minute under 24 hours', 60_000]] as const).map(([wait, sooner]) => {
    const end = 61 * DAY + 10 * 60_000;
    return [`looked at exactly ${wait} after it ended`, { lessons: [{ ...first, start: end, end, look: end + DAY - sooner, after: [[62 * DAY, 'coach-a', 'abab'] as Session] }], intended: [null] }];
  })),
  'not looked at yet': { lessons: [{ ...first, looked: false }, second], intended: [null, 'improved_after'] },
};
const CASES = [
  ...Object.entries(NAMED).map(([id, { lessons }]) => ({ id, lessons })),
  ...Array.from({ length: 80 }, (_, seed) => ({ id: `made up ${seed}`, lessons: madeUp(seed) })),
];

function buildGolden(): string {
  const { labelRules, behaviourLesson: { lessonPolicy, verdictPolicy, dualCriterionRule } } = policies;
  const head = JSON.stringify({
    schema: 1,
    source: ['lessonLabelStep.ts', 'patterns/lessons.ts', 'lessonPolicyApprovedV2.ts'].map((file) => `apps/web/src/server/pilot/${file}`),
    generatedBy: 'apps/web/src/server/pilot/lessonRepeatGolden.test.ts',
    note: 'Made-up readings. A session is [ms, coach, chances a minute apart]; a letter is a setting, a capital one shows the fault; the trained setting is a.',
    approved: {
      minimumNonoverlap: verdictPolicy.minimumNonoverlap, maximumBaselineTrend: verdictPolicy.maximumBaselineTrend,
      retentionWindowDays: lessonPolicy.retentionWindowDays, minimumTransferContexts: lessonPolicy.minimumTransferContexts,
      minimumRetentionObservations: lessonPolicy.minimumRetentionObservations, baselinePoints: dualCriterionRule.baselinePoints,
      afterPoints: dualCriterionRule.afterPoints, alpha: dualCriterionRule.alpha, delayedProbe: labelRules.delayedProbe, labels: labelRules.labels,
      regressionAfterConsecutive: labelRules.regressionAfterConsecutive,
    },
  }, null, 1);
  const cases = CASES.map(({ id, lessons }) => `  ${JSON.stringify({ id, lessons, expected: answers(lessons) })}`).join(',\n');
  return `${head.slice(0, -2)},\n "cases": [\n${cases}\n ]\n}\n`;
}

describe('repeated lesson golden vectors', () => {
  it('the committed golden file matches what the TypeScript computes', () => {
    const text = buildGolden();
    JSON.parse(text);
    // Read before anything is written, and never rewritten in CI, so it cannot pass by rewriting its own answer.
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it('each named case gets the labels it is there for', () => {
    for (const [id, { lessons, intended }] of Object.entries(NAMED)) {
      expect({ id, labels: answers(lessons).map(({ label }) => label) }).toEqual({ id, labels: intended });
    }
  });

  it('the cases meet every blocker, probe reason and label the simulation models, and no other blocker', () => {
    const all = CASES.flatMap(({ lessons }) => answers(lessons));
    expect([...new Set(all.flatMap(({ blockers }) => blockers ?? []))].sort()).toEqual(BLOCKERS);
    expect([...new Set(all.flatMap(({ probe }) => probe ?? []))].sort()).toEqual([...PROBE].sort());
    expect(new Set(all.map(({ label }) => label))).toEqual(new Set([null, 'improved_after', 'likely_worked', 'worked_replicated']));
    expect(all.some(({ openAlongside }) => openAlongside.length > 0)).toBe(true);
  });
});
