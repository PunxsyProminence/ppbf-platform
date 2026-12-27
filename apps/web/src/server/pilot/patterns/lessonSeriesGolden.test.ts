/**
 * Golden vectors for the lesson simulation's series (ALGO-LESSON-BAR-V2).
 *
 * research/sim/ppbf_sim/lesson_series.py copies two things the lesson engine reads: one rate a
 * session (inference/drift.ts buildSessionRateSeries) and the counts that make a behaviour
 * `established` (tiers.ts). This suite writes the TypeScript's answers to
 * research/sim/golden/lesson_series.json and fails when the file no longer matches; the Python
 * suite reads the same file. The lesson cases run the whole engine, so they also pin that it
 * judges those session rates, falling, by ruling C.
 *
 * The approved bars are copied from learningPolicyApprovedV1.ts so the Python constants are held to
 * them. The NAP floors and trend ceilings here are parity fixtures, not policy: none is approved.
 * All readings are made up.
 *
 * To regenerate after a deliberate change:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/patterns/lessonSeriesGolden
 * then run `python3 -m pytest research/sim` and commit both.
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  APPROVED_ATHLETE_LESSON_V1,
  APPROVED_OBSERVER_CALIBRATION_V1,
  APPROVED_PATTERN_FORMATION_V1,
} from '../learningPolicyApprovedV1';
import { buildSessionRateSeries } from './inference/drift';
import type { RulingCAssessment, SingleCaseDesignPolicy } from './inference/singleCase';
import { evaluateValidatedAthleteLesson } from './lessons';
import { evaluatePatternTiers } from './tiers';
import type { BehaviourObservation, InterventionOutcomeReview } from './types';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../../..', 'research/sim/golden/lesson_series.json');
const DAY_MS = 86_400_000;
const DAY_0 = Date.parse('2026-03-02T17:00:00.000Z'); // midday at the gym, so a day is one gym day
const SCOPE = { organizationId: 'org-fixture', athleteId: 'athlete-fixture', behaviourKey: 'behaviour-fixture' };

/** [day, shown per chance]: one session. */
type Session = readonly [number, readonly boolean[]];

function reading(id: string, sessionId: string, at: number, shown: boolean, extra: Partial<BehaviourObservation> = {}): BehaviourObservation {
  return {
    ...SCOPE,
    observationId: id,
    sessionId,
    taskContextKey: 'task-0',
    taskConstraint: 'controlled',
    fatigueContext: 'unknown',
    observedAt: new Date(at).toISOString(),
    source: { type: 'coach_tag', quality: 'moderate', referenceId: `ref-${id}` },
    observerAccountId: 'coach-a',
    interpretation: 'human_observed',
    polarity: shown ? 'occurrence' : 'counterexample',
    attribution: { target: 'athlete', certainty: 'probable' },
    ...extra,
  };
}

const readingsOf = (sessions: readonly Session[]): BehaviourObservation[] => sessions.flatMap(([day, chances], s) => (
  chances.map((shown, c) => reading(`s${day}-c${c}`, `session-${day}`, DAY_0 + day * DAY_MS + c * 60_000, shown, {
    observerAccountId: s % 2 === 0 ? 'coach-a' : 'coach-b',
    taskContextKey: `task-${(s + c) % 3}`,
  }))));

/** Thirty attempts both coaches coded alike before the window: a calibrated pair, so every reading counts. */
const CALIBRATION = Array.from({ length: 30 }, (_, i) => ['coach-a', 'coach-b'].map((coach) => reading(
  `cal-${i}-${coach}`, `cal-${i}`, DAY_0 - 60 * DAY_MS, i < 20, { observerAccountId: coach, opportunityKey: `cal-${i}` },
))).flat();

const [Y, N] = [true, false];
const every = (days: readonly number[], chances: readonly boolean[]): Session[] => days.map((day) => [day, chances] as const);
const WEEKLY = [0, 5, 10, 14, 19, 24, 28];
const ten = (shown: number) => Array.from({ length: 10 }, (_, i) => i < shown);

const TIER_CASES: Record<string, { sessions: Session[]; asOfDay: number }> = {
  established: { sessions: every(WEEKLY, [Y, Y]), asOfDay: 28 },
  'six sessions': { sessions: every([0, 6, 12, 17, 23, 28], [Y, Y]), asOfDay: 28 },
  'twelve chances': { sessions: [...every(WEEKLY.slice(0, 5), [Y, Y]), ...every(WEEKLY.slice(5), [Y])], asOfDay: 28 },
  'eleven chances': { sessions: [...every(WEEKLY.slice(0, 4), [Y, Y]), ...every(WEEKLY.slice(4), [Y])], asOfDay: 28 },
  'share exactly 0.9': { sessions: every(WEEKLY, [N, ...Array.from({ length: 9 }, () => Y)]), asOfDay: 28 },
  'share below 0.9': { sessions: every(WEEKLY, [N, Y, Y, Y, Y]), asOfDay: 28 },
  'span 27 days': { sessions: every([0, 5, 10, 14, 19, 24, 27], [Y, Y]), asOfDay: 27 },
  'one trailing miss': { sessions: [...every([0, 5, 10, 14, 19, 24], [Y, Y, Y, Y]), [28, [Y, Y, N]]], asOfDay: 28 },
  'two trailing misses lapse it': { sessions: [...every([0, 5, 10, 14, 19, 24], [Y, Y, Y, Y]), [28, [Y, N, N]]], asOfDay: 28 },
  'two trailing misses over two sessions': { sessions: [...every([0, 5, 10, 14, 19], [Y, Y, Y, Y]), [24, [Y, Y, N]], [28, [N]]], asOfDay: 28 },
  'day 84 back is current': { sessions: every([0, 20, 40, 50, 60, 70, 84], [Y, Y]), asOfDay: 84 },
  'day 85 back is not': { sessions: every([0, 20, 40, 50, 60, 70, 85], [Y, Y]), asOfDay: 85 },
  'every chance missed': { sessions: every(WEEKLY, [N, N]), asOfDay: 28 },
  'nothing current': { sessions: every([0], [Y]), asOfDay: 100 },
};

const RATE_CASES: Record<string, { sessionId: string; at: number; occurrence: boolean }[]> = {
  'thirds and tenths': [
    ...[Y, N, N].map((occurrence, i) => ({ sessionId: 'b', at: DAY_0 + i, occurrence })),
    ...ten(7).map((occurrence, i) => ({ sessionId: 'a', at: DAY_0 + DAY_MS + i, occurrence })),
  ],
  'given out of order, ordered by each session\'s first reading': [
    { sessionId: 'late', at: DAY_0 + 9, occurrence: Y }, { sessionId: 'early', at: DAY_0 + 12, occurrence: N },
    { sessionId: 'late', at: DAY_0 + 7, occurrence: N }, { sessionId: 'early', at: DAY_0 + 1, occurrence: N },
  ],
  'same time, ordered by session id': ['s2', 's1', 's3'].map((sessionId, i) => ({ sessionId, at: DAY_0, occurrence: i === 1 })),
  none: [],
};

const POLICY: SingleCaseDesignPolicy = {
  policyVersion: 'golden-fixture',
  ratifiedByAccountId: 'fixture-account',
  ratifiedAt: '2026-01-01T00:00:00Z',
  minimumBaselineObservations: 5,
  minimumTreatmentObservations: 5,
  minimumNonoverlap: 0.9,
  maximumBaselineTrend: 0.5,
  significanceLevel: 0.05,
};
const LESSON_CASES: Record<string, { before: Session[]; after: Session[]; policy: SingleCaseDesignPolicy; intended: string }> = {
  'the fault falls': { before: every(WEEKLY, ten(9)), after: every([31, 35, 38, 42, 45], ten(4)), policy: POLICY, intended: 'effect_supported' },
  'a perfect baseline and one miss a session': { before: every(WEEKLY.slice(2), ten(10)), after: every([31, 35, 38, 42, 45], ten(9)), policy: POLICY, intended: 'effect_supported' },
  'nothing changes': { before: every(WEEKLY, ten(9)), after: every([31, 35, 38, 42, 45, 49], ten(9)), policy: POLICY, intended: 'no_effect_detected' },
  'the fault rises': { before: every(WEEKLY, ten(5)), after: every([31, 35, 38, 42, 45], ten(9)), policy: POLICY, intended: 'no_effect_detected' },
  'already falling': { before: WEEKLY.map((day, i) => [day, ten(10 - i)] as const), after: every([31, 35, 38, 42, 45], ten(1)), policy: POLICY, intended: 'baseline_unstable' },
  'four after points': { before: every(WEEKLY, ten(9)), after: every([31, 35, 38, 42], ten(1)), policy: POLICY, intended: 'insufficient_evidence' },
};

/** The shortfalls the twin models; contexts and observers are taken as met. */
const MODELLED: readonly string[] = ['sessions', 'coded_chances', 'share', 'span', 'lapsed'];

function tierCounts({ sessions, asOfDay }: (typeof TIER_CASES)[string]) {
  const observations = readingsOf(sessions);
  const result = evaluatePatternTiers({
    ...SCOPE,
    observations,
    calibrationReadings: [...CALIBRATION, ...observations],
    bar: APPROVED_PATTERN_FORMATION_V1,
    calibration: APPROVED_OBSERVER_CALIBRATION_V1,
    calibrationPhases: [{ from: '2025-01-01T00:00:00.000Z', to: null }],
    asOf: new Date(DAY_0 + asOfDay * DAY_MS + 3_600_000).toISOString(),
  });
  const { sessions: count, codedChances, occurrences, share, spanDays, trailingMisses } = result.counts;
  return {
    tier: result.tier,
    unverified: result.unverifiedObservationIds.length,
    expected: {
      sessions: count, codedChances, occurrences, share, spanDays, trailingMisses,
      shortfalls: result.standings.established.shortfalls.filter((word) => MODELLED.includes(word)),
    },
  };
}

function lessonOf({ before, after, policy }: (typeof LESSON_CASES)[string], outcome: InterventionOutcomeReview | null = null) {
  const bar = APPROVED_ATHLETE_LESSON_V1;
  return evaluateValidatedAthleteLesson({
    ...SCOPE,
    patternState: 'ESTABLISHED_IN_CONTEXT',
    intervention: {
      ...SCOPE, interventionId: 'i-1', decisionId: 'd-1', startedAt: new Date(DAY_0 + 30 * DAY_MS).toISOString(),
      trainedTaskContextKey: 'task-0', description: 'fixture', adherence: 'delivered_as_planned',
    },
    outcome,
    preObservations: readingsOf(before),
    postObservations: readingsOf(after),
    policy: {
      policyVersion: 'golden-fixture', ratifiedByAccountId: 'fixture-account', ratifiedAt: '2026-01-01T00:00:00Z',
      minimumTransferContexts: 1, retentionWindowDays: 1, minimumRetentionObservations: 1,
      requireHumanReviewedOutcome: true, acceptedMatchStates: ['match'],
    },
    singleCaseDesignPolicy: policy,
    dualCriterionRule: {
      baselinePoints: bar.baselinePoints, afterPoints: bar.afterPoints, shiftSd: bar.effectRule.shiftSd,
      alpha: bar.effectRule.alpha, immediacyFirstPoints: bar.effectRule.immediacyFirstPoints,
      baselineTrendScreenMaxNap: bar.baselineTrendScreenMaxNap,
    },
    improvementDirection: 'decrease',
    asOf: new Date(DAY_0 + 60 * DAY_MS).toISOString(),
  });
}

const lessonVerdict = (input: (typeof LESSON_CASES)[string]) => lessonOf(input).singleCase as RulingCAssessment;

const rates = (input: (typeof RATE_CASES)[string]) => buildSessionRateSeries(
  input.map((r, i) => reading(`r${i}`, r.sessionId, r.at, r.occurrence)),
).map(({ sessionId, trials, occurrences, rate }) => ({ sessionId, trials, occurrences, rate }));

function buildGolden(): string {
  return `${JSON.stringify({
    schema: 1,
    source: ['patterns/inference/drift.ts', 'patterns/tiers.ts', 'patterns/lessons.ts'].map((f) => `apps/web/src/server/pilot/${f}`),
    generatedBy: 'apps/web/src/server/pilot/patterns/lessonSeriesGolden.test.ts',
    note: 'Made-up readings. `approved` is copied from learningPolicyApprovedV1.ts; each lesson case\'s NAP floor and trend ceiling are parity fixtures, not policy.',
    tolerance: { relative: 1e-12, absolute: 1e-12 },
    approved: {
      established: APPROVED_PATTERN_FORMATION_V1.tiers.established,
      currentWithinDays: APPROVED_PATTERN_FORMATION_V1.currentWithinDays,
      lesson: APPROVED_ATHLETE_LESSON_V1,
      calibration: APPROVED_OBSERVER_CALIBRATION_V1,
    },
    cases: [
      ...Object.entries(RATE_CASES).map(([id, readings]) => ({ id: `rates: ${id}`, fn: 'buildSessionRateSeries', input: { readings }, expected: rates(readings) })),
      ...Object.entries(TIER_CASES).map(([id, input]) => ({ id: `tier: ${id}`, fn: 'evaluatePatternTiers', input, expected: tierCounts(input).expected })),
      ...Object.entries(LESSON_CASES).map(([id, { before, after, policy }]) => ({ id: `lesson: ${id}`, fn: 'evaluateValidatedAthleteLesson', input: { before, after, policy }, expected: lessonVerdict(LESSON_CASES[id]) })),
    ],
  }, null, 1)}\n`;
}

describe('lesson series golden vectors', () => {
  it('the committed golden file matches what the TypeScript computes', () => {
    const text = buildGolden();
    // Read before anything is written, and never rewritten in CI, so it cannot pass by rewriting its own answer.
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it('every reading in the tier cases counts, and each case misses only what it is there to miss', () => {
    const missing: Record<string, string[]> = {
      'six sessions': ['sessions'], 'eleven chances': ['coded_chances'], 'share below 0.9': ['share'], 'span 27 days': ['span'],
      'two trailing misses lapse it': ['lapsed'], 'two trailing misses over two sessions': ['lapsed'],
      'day 85 back is not': ['sessions'], 'every chance missed': ['share', 'lapsed'],
      'nothing current': ['sessions', 'coded_chances', 'share', 'span'],
    };
    for (const [id, input] of Object.entries(TIER_CASES)) {
      const { tier, unverified, expected } = tierCounts(input);
      expect({ id, unverified, shortfalls: expected.shortfalls }).toEqual({ id, unverified: 0, shortfalls: missing[id] ?? [] });
      expect({ id, established: tier === 'established' }).toEqual({ id, established: !missing[id] });
    }
    expect(tierCounts(TIER_CASES['share exactly 0.9']).expected.share).toBe(0.9);
  });

  it('each lesson case reaches the verdict it is there for', () => {
    for (const [id, input] of Object.entries(LESSON_CASES)) {
      expect({ id, verdict: lessonVerdict(input).verdict }).toEqual({ id, verdict: input.intended });
    }
  });

  // docs/current/SHADOW_LESSON_BAR_V2.md section 7: a review is mapped so that every blocker it earns is raised, not the first.
  it('a review left unresolved, of a performance that declined, raises both of its blockers, whatever the state', () => {
    const review = {
      outcomeId: 'o-1', interventionId: 'i-1', matchState: 'miss', reviewedByAccountId: 'coach-a',
      reviewedAt: new Date(DAY_0 + 50 * DAY_MS).toISOString(), hypothesisResult: 'unresolved', performanceResult: 'declined',
    } as const;
    const outcomeBlockers = (outcome: InterventionOutcomeReview) => lessonOf(LESSON_CASES['the fault falls'], outcome)
      .blockers.filter((code) => code.startsWith('OUTCOME_'));
    // With 'match' only the coach's raw answers can raise them; with 'miss' the state has already raised one.
    for (const matchState of ['miss', 'match'] as const) {
      expect(outcomeBlockers({ ...review, matchState }).sort()).toEqual(['OUTCOME_MISS', 'OUTCOME_UNRESOLVED']);
    }
    expect(outcomeBlockers({ ...review, matchState: 'match', hypothesisResult: 'supported', performanceResult: 'improved' })).toEqual([]);
  });
});
