import { runInNewContext } from 'node:vm';

import { assessGapOutcome } from './gapOutcome';
import {
  APPROVED_GAP_OUTCOME_VERDICT_V2,
  APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
} from './gapOutcomeVerdictApprovedV2';
import { query, withTransaction } from './db';
import { convertGapOutcomeVerdictBar, type GapOutcomeVerdictRequest } from './gapOutcomeVerdictPolicy';
import {
  assertApprovedBar,
  barFor,
  citationsFrom,
  gapOutcomeVerdictInForce,
  lessonBarInForce,
  POLICY_KINDS,
  RATIFIABLE_KINDS,
  ratifyLearningPolicy,
  type LearningPolicyRow,
} from './learningPolicies';
import {
  APPROVED_ATHLETE_LESSON_V1,
  APPROVED_CITATIONS_V1,
  APPROVED_OBSERVER_CALIBRATION_V1,
  APPROVED_PATTERN_FORMATION_V1,
} from './learningPolicyApprovedV1';
import { APPROVED_LESSON_POLICY_V2, APPROVED_LESSON_POLICY_V2_CITATIONS } from './lessonPolicyApprovedV2';
import { convertLessonBar } from './lessonPolicyConverter';

// No database here: the save's transaction is a mock, so a test can see whether it was reached.
jest.mock('./db', () => ({ ...jest.requireActual('./db'), query: jest.fn(), withTransaction: jest.fn() }));

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe('the approved v1 bars (Jason 2026-10-18)', () => {
  test('each is a well-formed bar of its kind, and each carries cited sources', () => {
    expect(barFor('pattern_formation', APPROVED_PATTERN_FORMATION_V1)).toEqual(APPROVED_PATTERN_FORMATION_V1);
    expect(barFor('athlete_lesson', APPROVED_ATHLETE_LESSON_V1)).toEqual(APPROVED_ATHLETE_LESSON_V1);
    expect(barFor('observer_calibration', APPROVED_OBSERVER_CALIBRATION_V1)).toEqual(APPROVED_OBSERVER_CALIBRATION_V1);
    for (const citations of Object.values(APPROVED_CITATIONS_V1)) {
      expect(citationsFrom(citations).length).toBeGreaterThanOrEqual(2);
    }
  });

  // Pinned whole against the report's section 1 table as Jason approved it
  // (row ids in learningPolicyApprovedV1.ts), so any changed number or flag is a
  // deliberate, reviewed edit rather than drift.
  test('the numbers are the report\'s minimum / default / strict columns, every one', () => {
    expect(APPROVED_PATTERN_FORMATION_V1).toEqual({
      currentWithinDays: 84,
      tiers: {
        emerging: {
          minimumSessions: 3, minimumCodedChances: 5, minimumShare: 0.8, minimumContexts: 1, minimumSpanDays: 7,
          observers: { minimumCoaches: 1, minimumSessionsPerCoach: null, coachesMustAgree: false, orDoubleCodedShare: null },
          lapseAfterMisses: 5,
        },
        pattern: {
          minimumSessions: 5, minimumCodedChances: 8, minimumShare: 0.8, minimumContexts: 2, minimumSpanDays: 14,
          observers: { minimumCoaches: 2, minimumSessionsPerCoach: null, coachesMustAgree: false, orDoubleCodedShare: 0.2 },
          lapseAfterMisses: 3,
        },
        established: {
          minimumSessions: 7, minimumCodedChances: 12, minimumShare: 0.9, minimumContexts: 3, minimumSpanDays: 28,
          observers: { minimumCoaches: 2, minimumSessionsPerCoach: 3, coachesMustAgree: true, orDoubleCodedShare: null },
          lapseAfterMisses: 2,
        },
      },
    });
    expect(APPROVED_ATHLETE_LESSON_V1).toEqual({
      baselinePoints: 5,
      afterPoints: 5,
      effectRule: { method: 'conservative_dual_criterion', shiftSd: 0.25, alpha: 0.05, immediacyFirstPoints: 3 },
      baselineTrendScreenMaxNap: 0.85,
      requireDeliveryRecorded: true,
      requireSameObserversAndTiming: true,
      delayedProbe: { minimumHours: 24, withinDays: 7 },
      labels: {
        improved_after: { demonstrations: 1, staggered: false, delayedProbe: false },
        likely_worked: { demonstrations: 2, staggered: true, delayedProbe: true },
        worked_replicated: { demonstrations: 3, staggered: true, delayedProbe: true },
      },
      followUpWeeks: [1, 4, 12],
      regressionAfterConsecutive: 3,
      regressionWhenEffectRuleFails: true,
      recheckAfterAbsenceDays: 14,
    });
    expect(APPROVED_OBSERVER_CALIBRATION_V1).toEqual({
      minimumAgreement: 0.8,
      minimumKappa: 0.6,
      minimumPairedJudgments: 30,
      ongoingDoubleCodedShare: 0.2,
      ongoingDoubleCodedScope: 'every_phase',
      belowBar: 'stop_counting',
      uncalibrated: 'unverified',
    });
  });
});

describe('citations', () => {
  test('a bar needs at least one source, each named', () => {
    expect(() => citationsFrom([])).toThrow('at least one cited source');
    expect(() => citationsFrom(undefined)).toThrow('at least one cited source');
    expect(() => citationsFrom([{ note: 'no source' }])).toThrow('names its source');
    expect(() => citationsFrom([{ source: '   ' }])).toThrow('names its source');
    expect(() => citationsFrom(Array.from({ length: 21 }, () => ({ source: 's' })))).toThrow('at most 20');
    expect(citationsFrom([{ source: ' A source ', note: ' a note ' }, { source: 'B' }]))
      .toEqual([{ source: 'A source', note: 'a note' }, { source: 'B' }]);
  });
});

describe('a bar is exactly its kind\'s shape', () => {
  test('no field missing, none extra, at any depth', () => {
    const missing = clone(APPROVED_PATTERN_FORMATION_V1) as unknown as Record<string, unknown>;
    delete missing.currentWithinDays;
    expect(() => barFor('pattern_formation', missing)).toThrow('missing currentWithinDays');
    const extra = clone(APPROVED_PATTERN_FORMATION_V1) as unknown as { tiers: { pattern: Record<string, unknown> } };
    extra.tiers.pattern.minimumOccurrences = 3;
    expect(() => barFor('pattern_formation', extra)).toThrow('parameters.tiers.pattern must be exactly');
    expect(() => barFor('athlete_lesson', APPROVED_PATTERN_FORMATION_V1)).toThrow('parameters must be exactly');
    expect(() => barFor('observer_calibration', [1])).toThrow('an object');
  });

  test('each value of its kind', () => {
    const share = clone(APPROVED_PATTERN_FORMATION_V1);
    share.tiers.emerging.minimumShare = 1.2;
    expect(() => barFor('pattern_formation', share)).toThrow('parameters.tiers.emerging.minimumShare must be a share');
    const method = clone(APPROVED_ATHLETE_LESSON_V1) as unknown as { effectRule: { method: string } };
    method.effectRule.method = 'split_middle';
    expect(() => barFor('athlete_lesson', method)).toThrow("'conservative_dual_criterion'");
    const weeks = clone(APPROVED_ATHLETE_LESSON_V1);
    weeks.followUpWeeks = [4, 1];
    expect(() => barFor('athlete_lesson', weeks)).toThrow('rising order');
    const pairs = clone(APPROVED_OBSERVER_CALIBRATION_V1);
    pairs.minimumPairedJudgments = 1;
    expect(() => barFor('observer_calibration', pairs)).toThrow('at least 2');
  });

  test('each harder tier asks at least as much, and each stronger label needs more demonstrations', () => {
    const tiers = clone(APPROVED_PATTERN_FORMATION_V1);
    tiers.tiers.established.minimumSessions = 4;
    expect(() => barFor('pattern_formation', tiers)).toThrow('tiers.established.minimumSessions');
    const lapse = clone(APPROVED_PATTERN_FORMATION_V1);
    lapse.tiers.established.lapseAfterMisses = 6;
    expect(() => barFor('pattern_formation', lapse)).toThrow('tiers.established.lapseAfterMisses');
    const labels = clone(APPROVED_ATHLETE_LESSON_V1);
    labels.labels.worked_replicated.demonstrations = 2;
    expect(() => barFor('athlete_lesson', labels)).toThrow('labels.worked_replicated.demonstrations');
  });

  test('a harder tier never asks less of who saw it, and a stronger label never drops a condition', () => {
    const coaches = clone(APPROVED_PATTERN_FORMATION_V1);
    coaches.tiers.established.observers.minimumCoaches = 1;
    expect(() => barFor('pattern_formation', coaches)).toThrow('tiers.established.observers.minimumCoaches');
    const agree = clone(APPROVED_PATTERN_FORMATION_V1);
    agree.tiers.pattern.observers.coachesMustAgree = true;
    expect(() => barFor('pattern_formation', agree)).not.toThrow();
    agree.tiers.established.observers.coachesMustAgree = false;
    expect(() => barFor('pattern_formation', agree)).toThrow('tiers.established.observers.coachesMustAgree');
    const each = clone(APPROVED_PATTERN_FORMATION_V1);
    each.tiers.pattern.observers.minimumSessionsPerCoach = 4;
    expect(() => barFor('pattern_formation', each)).toThrow('tiers.established.observers.minimumSessionsPerCoach');
    const probe = clone(APPROVED_ATHLETE_LESSON_V1);
    probe.labels.worked_replicated.delayedProbe = false;
    expect(() => barFor('athlete_lesson', probe)).toThrow('labels.worked_replicated.delayedProbe');
    const staggered = clone(APPROVED_ATHLETE_LESSON_V1);
    staggered.labels.worked_replicated.staggered = false;
    expect(() => barFor('athlete_lesson', staggered)).toThrow('labels.worked_replicated.staggered');
  });

  test('a harder tier cannot open a double-coded route easier than the coaches a lower tier demands', () => {
    const route = clone(APPROVED_PATTERN_FORMATION_V1);
    route.tiers.emerging.observers.minimumCoaches = 3;
    route.tiers.pattern.observers.minimumCoaches = 3;
    route.tiers.established.observers.minimumCoaches = 3;
    expect(() => barFor('pattern_formation', route)).toThrow('tiers.pattern.observers.orDoubleCodedShare');
    // Nor one that skips the sessions each coach must have.
    const sessions = clone(APPROVED_PATTERN_FORMATION_V1);
    sessions.tiers.pattern.observers = { minimumCoaches: 2, minimumSessionsPerCoach: 3, coachesMustAgree: true, orDoubleCodedShare: null };
    sessions.tiers.established.observers.orDoubleCodedShare = 0.2;
    expect(() => barFor('pattern_formation', sessions)).toThrow('tiers.established.observers.orDoubleCodedShare');
  });

  test('every rule can be met: no window too short, no test that passes anything', () => {
    const currency = clone(APPROVED_PATTERN_FORMATION_V1);
    currency.currentWithinDays = 7;
    expect(() => barFor('pattern_formation', currency)).toThrow('currentWithinDays');
    const alpha = clone(APPROVED_ATHLETE_LESSON_V1);
    alpha.effectRule.alpha = 1;
    expect(() => barFor('athlete_lesson', alpha)).toThrow('effectRule.alpha');
    const window = clone(APPROVED_ATHLETE_LESSON_V1);
    window.delayedProbe.minimumHours = 200;
    expect(() => barFor('athlete_lesson', window)).toThrow('delayedProbe.minimumHours');
    const immediacy = clone(APPROVED_ATHLETE_LESSON_V1);
    immediacy.effectRule.immediacyFirstPoints = 9;
    expect(() => barFor('athlete_lesson', immediacy)).toThrow('effectRule.immediacyFirstPoints');
    const kappa = clone(APPROVED_OBSERVER_CALIBRATION_V1);
    kappa.minimumKappa = 1;
    expect(() => barFor('observer_calibration', kappa)).toThrow('minimumKappa');
  });

  test('a refusal is a 400 reason', () => {
    try {
      barFor('observer_calibration', {});
    } catch (error) {
      expect((error as { status?: number }).status).toBe(400);
      return;
    }
    throw new Error('expected a refusal');
  });
});

test('the approved v1 bars and sources are frozen where they are declared, at every depth', () => {
  jest.isolateModules(() => {
    // Loaded on its own: no other module has had the chance to freeze it.
    const alone = jest.requireActual<Record<string, unknown>>('./learningPolicyApprovedV1');
    const open = (value: unknown, at: string): string[] => (value && typeof value === 'object' ? [
      ...(Object.isFrozen(value) ? [] : [at]), ...Object.entries(value).flatMap(([key, inner]) => open(inner, `${at}.${key}`)),
    ] : []);
    const bars = Object.entries(alone).filter(([name]) => name.startsWith('APPROVED_'));
    expect(bars).toHaveLength(4);
    expect(bars.flatMap(([name, value]) => open(value, name))).toEqual([]);
  });
});

describe('only the approved bar and sources can be put in force (OD-2026-10-18-003)', () => {
  test('the approved bar and sources of each kind pass, as a client would send them', () => {
    expect(() => assertApprovedBar('pattern_formation', clone(APPROVED_PATTERN_FORMATION_V1), citationsFrom(clone(APPROVED_CITATIONS_V1.pattern_formation)))).not.toThrow();
    expect(() => assertApprovedBar('athlete_lesson', clone(APPROVED_LESSON_POLICY_V2), clone(APPROVED_LESSON_POLICY_V2_CITATIONS))).not.toThrow();
    expect(() => assertApprovedBar('observer_calibration', clone(APPROVED_OBSERVER_CALIBRATION_V1), citationsFrom(clone(APPROVED_CITATIONS_V1.observer_calibration)))).not.toThrow();
  });

  test('a well-formed bar with other numbers is refused', () => {
    const looser = clone(APPROVED_PATTERN_FORMATION_V1);
    looser.tiers.emerging.minimumSessions = 1;
    expect(barFor('pattern_formation', looser)).toEqual(looser);
    expect(() => assertApprovedBar('pattern_formation', looser, citationsFrom(APPROVED_CITATIONS_V1.pattern_formation)))
      .toThrow('Only the approved numbers');
    expect(() => assertApprovedBar('athlete_lesson', APPROVED_PATTERN_FORMATION_V1, APPROVED_LESSON_POLICY_V2_CITATIONS))
      .toThrow('Only the approved v2 lesson bar and its cited sources');
  });

  test("other sources, fewer sources, or another kind's sources are refused", () => {
    const bar = APPROVED_OBSERVER_CALIBRATION_V1;
    expect(() => assertApprovedBar('observer_calibration', bar, [{ source: 'x' }])).toThrow('Only the approved cited sources');
    expect(() => assertApprovedBar('observer_calibration', bar, citationsFrom(APPROVED_CITATIONS_V1.observer_calibration.slice(1))))
      .toThrow('Only the approved cited sources');
    expect(() => assertApprovedBar('observer_calibration', bar, citationsFrom(APPROVED_CITATIONS_V1.athlete_lesson)))
      .toThrow('Only the approved cited sources');
  });
});

// ── SHADOW U5 step 4: the gap-outcome verdict kind (OD-2026-12-23-001; D5 of OD-2026-12-20-004) ──

const GAP = 'gap_outcome_verdict' as const;
type Data = Record<string, unknown>;
const gapBar = (): Data => clone(APPROVED_GAP_OUTCOME_VERDICT_V2) as unknown as Data;
const gapSources = (): Data[] => clone(APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS) as unknown as Data[];

/** A copy of the approved bar with one value changed, at a dotted path. */
function gapBarWith(path: string, value: unknown): Data {
  const bar = gapBar();
  const keys = path.split('.');
  const parent = keys.slice(0, -1).reduce((node, key) => node[key] as Data, bar);
  parent[keys[keys.length - 1]] = value;
  return bar;
}

/** A Rule 7 energy gap outcome, as gapOutcome.ts describes one when it asks for the bar. */
const RULE_7_ENERGY: GapOutcomeVerdictRequest = {
  use: 'gap_outcome',
  rule: 'load_up_wellness_down',
  measure: 'energy',
  better: 'increase',
  scale: { minimum: 1, maximum: 5, wholeNumbers: true },
  baselineVariant: 'exclude_trigger',
  baselinePoints: 5,
  afterPoints: 5,
};

const NOT_APPROVED_GAP = 'Only the approved gap-outcome bar and its cited sources can be put in force (OD-2026-12-23-001).';

describe('the gap-outcome verdict kind: the exact approved v2 bar and its sources only', () => {
  test('it is a fourth ratifiable kind; the learning loop keeps its three', () => {
    expect(RATIFIABLE_KINDS).toEqual(['pattern_formation', 'athlete_lesson', 'observer_calibration', 'gap_outcome_verdict']);
    expect(POLICY_KINDS).toEqual(['pattern_formation', 'athlete_lesson', 'observer_calibration']);
  });

  test('the approved bar and sources pass as a client sends them, and the approved set itself is what is stored', () => {
    const sent = gapBar();
    const stored = assertApprovedBar(GAP, sent, gapSources());
    expect(stored.parameters).toBe(APPROVED_GAP_OUTCOME_VERDICT_V2);
    expect(stored.citations).toEqual(APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS);
    stored.citations.forEach((citation, index) => expect(citation).toBe(APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS[index]));
  });

  // Looser, stricter or otherwise changed: nothing but the approved numbers.
  test.each([
    ['the pre-registered NAP pick 0.94', 'mannWhitneyNap.minimumNonoverlap', 0.94],
    ['the plain-series NAP 0.88', 'mannWhitneyNap.minimumNonoverlap', 0.88],
    ['a stricter NAP 1', 'mannWhitneyNap.minimumNonoverlap', 1],
    ['NAP as text', 'mannWhitneyNap.minimumNonoverlap', '0.96'],
    ['a looser trend ceiling 0.95', 'mannWhitneyNap.maximumBaselineTrend', 0.95],
    ['the plain-series trend 0.2', 'mannWhitneyNap.maximumBaselineTrend', 0.2],
    ['alpha 0.1', 'mannWhitneyNap.significanceLevel', 0.1],
    ['a smaller dual-criterion shift', 'dualCriterion.shiftSd', 0.1],
    ['a dual-criterion alpha 0.1', 'dualCriterion.alpha', 0.1],
    ['fewer immediacy points', 'dualCriterion.immediacyFirstPoints', 2],
    ['a looser trend screen', 'dualCriterion.baselineTrendScreenMaxNap', 0.9],
    ['another version', 'version', 'gap-outcome-verdict-v3'],
    ['another verdict test', 'verdictTest', 'mann_whitney_nap'],
  ])('%s is refused', (_label, path, value) => {
    expect(() => assertApprovedBar(GAP, gapBarWith(path, value), gapSources())).toThrow(NOT_APPROVED_GAP);
  });

  // The scope is part of the bar: Rule 7 energy gap outcomes, 1-5 whole, exclude_trigger, 5 and 5.
  test.each([
    ['a behaviour lesson', 'scope.use', 'behaviour_lesson'],
    ['another rule', 'scope.rule', 'readiness_falling'],
    ['another measure', 'scope.measure', 'soreness'],
    ['the other direction', 'scope.better', 'decrease'],
    ['another scale', 'scope.scale.maximum', 10],
    ['readings that need not be whole', 'scope.scale.wholeNumbers', false],
    ['another baseline variant', 'scope.baselineVariant', 'all_before'],
    ['6 before', 'scope.baselinePoints', 6],
    ['6 after', 'scope.afterPoints', 6],
  ])('a bar for %s is outside the scope and refused', (_label, path, value) => {
    expect(() => assertApprovedBar(GAP, gapBarWith(path, value), gapSources())).toThrow(NOT_APPROVED_GAP);
  });

  test('a field added or left out, at any depth, is refused', () => {
    const extra = gapBar();
    extra.note = 'x';
    const extraScope = gapBarWith('scope.organizationId', 'org-x');
    const missing = gapBar();
    delete missing.dualCriterion;
    for (const bar of [extra, extraScope, missing, {}, [], null]) {
      expect(() => assertApprovedBar(GAP, bar, gapSources())).toThrow(NOT_APPROVED_GAP);
    }
  });

  test('other, fewer, more, reordered, altered or v1 sources are refused, judged as sent', () => {
    const reordered = gapSources().reverse();
    const extraKey = gapSources();
    extraKey[0] = { ...extraKey[0], url: 'https://example.invalid' };
    const padded = gapSources();
    padded[0] = { ...padded[0], source: ` ${String(padded[0].source)} ` };
    const noteless = gapSources();
    delete noteless[0].note;
    const renoted = gapSources();
    renoted[0] = { ...renoted[0], note: 'Ratified at 0.94.' };
    for (const citations of [
      [], [{ source: 'x' }], gapSources().slice(1), [...gapSources(), { source: 'Another source' }],
      reordered, extraKey, padded, noteless, renoted, clone(APPROVED_CITATIONS_V1.athlete_lesson),
    ]) {
      expect(() => assertApprovedBar(GAP, gapBar(), citations)).toThrow(NOT_APPROVED_GAP);
    }
    // A padded source is still refused although citationsFrom would trim it to the approved text.
    expect(citationsFrom(padded)).toEqual(citationsFrom(gapSources()));
  });

  test('values that are not plain data are refused by the gap bar\'s own gate', () => {
    const withGetter = gapBar();
    Object.defineProperty(withGetter, 'version', { get: () => APPROVED_GAP_OUTCOME_VERDICT_V2.version, enumerable: true });
    expect(() => assertApprovedBar(GAP, withGetter, gapSources())).toThrow(NOT_APPROVED_GAP);
    expect(() => assertApprovedBar(GAP, new Proxy(gapBar(), {}), gapSources())).toThrow(NOT_APPROVED_GAP);
    expect(() => assertApprovedBar(GAP, gapBar(), new Proxy(gapSources(), {}))).toThrow(NOT_APPROVED_GAP);
  });

  // The route parses the body in its own realm (route.ts), so these never arrive there; if they did, nothing is let through.
  test('the approved set made in another realm is refused, not let through (both checks fail closed)', () => {
    const elsewhere = <T>(value: T): T => runInNewContext('JSON.parse(text)', { text: JSON.stringify(value) }) as T;
    expect(Object.getPrototypeOf(elsewhere(gapBar()))).not.toBe(Object.prototype);
    expect(() => assertApprovedBar(GAP, elsewhere(gapBar()), gapSources())).toThrow(NOT_APPROVED_GAP);
    expect(() => assertApprovedBar(GAP, gapBar(), elsewhere(gapSources()))).toThrow(NOT_APPROVED_GAP);
    expect(() => assertApprovedBar('pattern_formation', elsewhere(APPROVED_PATTERN_FORMATION_V1), citationsFrom(APPROVED_CITATIONS_V1.pattern_formation)))
      .toThrow('Only the approved numbers');
  });

  test('the gap bar is not any v1 kind\'s bar, and no v1 bar is the gap bar', () => {
    expect(() => barFor('athlete_lesson', gapBar())).toThrow('parameters must be exactly');
    expect(() => assertApprovedBar('athlete_lesson', gapBar(), gapSources())).toThrow('Only the approved v2 lesson bar and its cited sources');
    expect(() => assertApprovedBar('athlete_lesson', clone(APPROVED_LESSON_POLICY_V2), gapSources()))
      .toThrow('Only the approved v2 lesson bar and its cited sources');
    expect(() => assertApprovedBar(GAP, clone(APPROVED_ATHLETE_LESSON_V1), clone(APPROVED_CITATIONS_V1.athlete_lesson)))
      .toThrow(NOT_APPROVED_GAP);
  });
});

describe('what the gap-outcome reader is given', () => {
  const row = (over: Partial<LearningPolicyRow> = {}): LearningPolicyRow => ({
    policy_id: 'policy-gap-1',
    policy_kind: GAP,
    version: 1,
    // As read back from jsonb: plain data, keys in the database's order.
    parameters: clone(APPROVED_GAP_OUTCOME_VERDICT_V2),
    citations: clone(APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS) as LearningPolicyRow['citations'],
    ratified_by_account_id: 'account-fixture',
    ratified_by_role: 'organization_admin',
    // timestamptz: node-postgres returns a Date.
    ratified_at: new Date('2026-12-24T09:30:00Z') as unknown as string,
    status: 'active',
    supersedes_policy_id: null,
    ...over,
  });
  const v1Row = row({ policy_id: 'policy-lesson-1', policy_kind: 'athlete_lesson', parameters: APPROVED_ATHLETE_LESSON_V1 });
  // Rule 7, evaluated 2026-03-20, delivered 2026-03-23 (as gapOutcome.test.ts); every reading is made up.
  const gapInput = {
    gapId: 'gap-1',
    detectedFrom: 'deterministic_rule:load_up_wellness_down',
    detectionData: { energy_recent_avg: 2 },
    evaluationDay: '2026-03-20',
    deliveredDay: '2026-03-23',
    readings: [
      ...['2026-03-05', '2026-03-07', '2026-03-09', '2026-03-11', '2026-03-13'].map((d, i) => ({ observedAt: d, value: [3, 1, 1, 1, 1][i] })),
      ...['2026-03-24', '2026-03-26', '2026-03-28', '2026-03-30', '2026-04-01'].map((d, i) => ({ observedAt: d, value: [2, 4, 4, 4, 4][i] })),
    ],
  };

  test('none ratified, or none in force, is null: the bar is off and the outcome abstains', () => {
    expect(gapOutcomeVerdictInForce([])).toBeNull();
    expect(gapOutcomeVerdictInForce([v1Row])).toBeNull();
    expect(gapOutcomeVerdictInForce([row({ status: 'superseded' })])).toBeNull();
    expect(assessGapOutcome(gapInput, gapOutcomeVerdictInForce([v1Row]))).toMatchObject({
      outcome: 'unassessed', reasons: ['NO_RATIFIED_V2_BAR'], thresholds: null,
    });
  });

  test('a stored ratification reaches the reader as ratified, and judges a Rule 7 energy gap at 0.96 / 0.9', () => {
    const ratified = gapOutcomeVerdictInForce([v1Row, row()]);
    expect(ratified).toEqual({
      policyVersion: APPROVED_GAP_OUTCOME_VERDICT_V2.version,
      ratifiedByAccountId: 'account-fixture',
      ratifiedByRole: 'organization_admin',
      ratifiedAt: '2026-12-24T09:30:00.000Z',
      bar: APPROVED_GAP_OUTCOME_VERDICT_V2,
      citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
    });
    const conversion = convertGapOutcomeVerdictBar(ratified, RULE_7_ENERGY);
    expect(conversion.state).toBe('converted');
    const result = assessGapOutcome(gapInput, ratified);
    expect(result).toMatchObject({ outcome: 'improvement_supported', reasons: [] });
    expect(result.thresholds).toMatchObject({ minimumNonoverlap: 0.96, maximumBaselineTrend: 0.9, significanceLevel: 0.05 });
  });

  test('the reader still refuses it outside its scope, or dated before the approval', () => {
    const ratified = gapOutcomeVerdictInForce([row()]);
    expect(convertGapOutcomeVerdictBar(ratified, { ...RULE_7_ENERGY, rule: 'readiness_falling' }))
      .toEqual({ state: 'refused', reasons: ['OUT_OF_SCOPE: rule'] });
    expect(convertGapOutcomeVerdictBar(ratified, { ...RULE_7_ENERGY, use: 'behaviour_lesson' }))
      .toEqual({ state: 'refused', reasons: ['OUT_OF_SCOPE: use'] });
    const early = gapOutcomeVerdictInForce([row({ ratified_at: new Date('2026-12-23T18:00:00Z') as unknown as string })]);
    expect(convertGapOutcomeVerdictBar(early, RULE_7_ENERGY)).toEqual({ state: 'refused', reasons: ['RATIFIED_BEFORE_APPROVAL'] });
    const unreadable = gapOutcomeVerdictInForce([row({ ratified_at: 'not a time' })]);
    expect(convertGapOutcomeVerdictBar(unreadable, RULE_7_ENERGY)).toEqual({ state: 'refused', reasons: ['NOT_RATIFIED_BY_ORGANIZATION_ADMIN'] });
  });

  test('the newest version in force is the one read', () => {
    const newer = row({ policy_id: 'policy-gap-2', version: 2, ratified_at: new Date('2026-12-25T09:30:00Z') as unknown as string });
    expect(gapOutcomeVerdictInForce([row({ status: 'superseded' }), newer])?.ratifiedAt).toBe('2026-12-25T09:30:00.000Z');
  });
});

// The lesson bar: the save takes the approved v2 set (OD-2026-12-27-006) and nothing else, so a bar in force always
// converts (SIA-07; D5 of OD-2026-12-20-004).
describe('the lesson bar: only the approved v2 set can be put in force', () => {
  const mockTransaction = withTransaction as jest.Mock;
  const mockQuery = query as jest.Mock;
  const ratifyAs = (kind: string, parameters: unknown, citations: unknown) => ratifyLearningPolicy({
    organizationId: 'org-fixture', kind, parameters, citations,
    ratifiedByAccountId: 'account-fixture', ratifiedByRole: 'organization_admin',
  });
  type Loose = { bar: Record<string, unknown>; engineFields: Record<string, unknown> };
  let getterRuns = 0;
  const flip = (holder: Record<string, unknown>, key: string, first: unknown, later: unknown) => {
    Object.defineProperty(holder, key, { enumerable: true, get: () => { getterRuns += 1; return getterRuns === 1 ? first : later; } });
  };
  const lessonSet = () => clone(APPROVED_LESSON_POLICY_V2) as unknown as Loose;
  const sources = () => clone(APPROVED_LESSON_POLICY_V2_CITATIONS) as { source: string; note?: string }[];
  const changed = (change: (set: Loose) => void) => {
    const set = lessonSet();
    change(set);
    return set;
  };

  beforeEach(() => {
    getterRuns = 0;
    mockTransaction.mockReset();
    mockQuery.mockReset();
  });

  test('its sources pass the save\'s own source rules unchanged, and end with the v1 bar\'s', () => {
    expect(citationsFrom(APPROVED_LESSON_POLICY_V2_CITATIONS)).toEqual(APPROVED_LESSON_POLICY_V2_CITATIONS);
    expect(APPROVED_LESSON_POLICY_V2_CITATIONS.slice(2)).toEqual(APPROVED_CITATIONS_V1.athlete_lesson);
    expect(APPROVED_LESSON_POLICY_V2_CITATIONS[0].source).toContain('OD-2026-12-27-006');
  });

  test('what is stored is the approved set itself, never the caller\'s object', () => {
    const stored = assertApprovedBar('athlete_lesson', lessonSet(), sources());
    expect(stored.parameters).toBe(APPROVED_LESSON_POLICY_V2);
    expect(stored.citations).toEqual(APPROVED_LESSON_POLICY_V2_CITATIONS);
  });

  test.each<[string, () => unknown, () => unknown]>([
    ['the v1 bar alone, with its own sources', () => clone(APPROVED_ATHLETE_LESSON_V1), () => clone(APPROVED_CITATIONS_V1.athlete_lesson)],
    ['the v1 bar alone, with the v2 sources', () => clone(APPROVED_ATHLETE_LESSON_V1), sources],
    ['the v2 set with the v1 sources', lessonSet, () => clone(APPROVED_CITATIONS_V1.athlete_lesson)],
    ['no engine fields', () => ({ bar: lessonSet().bar }), sources],
    ['one engine field missing', () => changed((set) => { delete set.engineFields.minimumNonoverlap; }), sources],
    ['a looser overlap floor', () => changed((set) => { set.engineFields.minimumNonoverlap = 0.95; }), sources],
    ['a stricter overlap floor', () => changed((set) => { set.engineFields.minimumNonoverlap = 0.97; }), sources],
    ['the gap bar\'s trend ceiling', () => changed((set) => { set.engineFields.maximumBaselineTrend = 0.9; }), sources],
    ['another match state', () => changed((set) => { set.engineFields.acceptedMatchStates = ['match', 'partial']; }), sources],
    ['a changed v1 number', () => changed((set) => { set.bar.baselinePoints = 4; }), sources],
    ['an extra key', () => ({ ...lessonSet(), version: 2 }), sources],
    ['a number as text', () => changed((set) => { set.engineFields.retentionWindowDays = '1'; }), sources],
    ['a source missing', lessonSet, () => sources().slice(1)],
    ['a source padded with spaces', lessonSet, () => sources().map((item, index) => (index ? item : { ...item, source: ` ${item.source} ` }))],
    ['no sources', lessonSet, () => []],
    ['nothing at all', () => undefined, () => undefined],
  ])('%s is a 400 before the database is reached', async (_label, parameters, citations) => {
    await expect(ratifyAs('athlete_lesson', parameters(), citations())).rejects.toMatchObject({
      status: 400,
      message: 'Only the approved v2 lesson bar and its cited sources can be put in force (OD-2026-12-27-006).',
    });
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  // The approved values, but not as plain data (#3013 comment 8129310674).
  test.each<[string, () => unknown, () => unknown]>([
    ['a getter that is right first and wrong later', () => changed((set) => { flip(set.engineFields, 'minimumNonoverlap', 0.96, 0.5); }), sources],
    ['a getter that is wrong first and right later', () => changed((set) => { flip(set.engineFields, 'minimumNonoverlap', 0.5, 0.96); }), sources],
    ['a getter that is always right', () => changed((set) => { flip(set.bar, 'baselinePoints', 5, 5); }), sources],
    ['a proxy of the whole set', () => new Proxy(lessonSet(), {}), sources],
    ['a proxy of the bar', () => changed((set) => { set.bar = new Proxy(set.bar, {}); }), sources],
    ['a getter in a source', lessonSet, () => { const list = sources(); flip(list[0] as never, 'source', list[0].source, list[0].source); return list; }],
    ['a proxy of the sources', lessonSet, () => new Proxy(sources(), {})],
  ])('%s is a 400 before the database is reached', async (_label, parameters, citations) => {
    await expect(ratifyAs('athlete_lesson', parameters(), citations())).rejects.toMatchObject({ status: 400 });
    expect(getterRuns).toBe(0);
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('each kind\'s approved bar reaches the save; an unknown kind is still a 400', async () => {
    mockTransaction.mockResolvedValue({ policy_id: 'policy-fixture' });
    const cases: [string, unknown, unknown][] = [
      ['pattern_formation', APPROVED_PATTERN_FORMATION_V1, APPROVED_CITATIONS_V1.pattern_formation],
      ['athlete_lesson', APPROVED_LESSON_POLICY_V2, APPROVED_LESSON_POLICY_V2_CITATIONS],
      ['observer_calibration', APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_CITATIONS_V1.observer_calibration],
      [GAP, APPROVED_GAP_OUTCOME_VERDICT_V2, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS],
    ];
    for (const [kind, parameters, citations] of cases) {
      await expect(ratifyAs(kind, clone(parameters), clone(citations))).resolves.toEqual({ policy_id: 'policy-fixture' });
    }
    expect(mockTransaction).toHaveBeenCalledTimes(4);
    await expect(ratifyAs('lesson', {}, [])).rejects.toMatchObject({ status: 400 });
  });
});

describe('what the lesson converter is given', () => {
  const row = (over: Partial<LearningPolicyRow> = {}): LearningPolicyRow => ({
    policy_id: 'policy-lesson-2',
    policy_kind: 'athlete_lesson',
    version: 2,
    parameters: clone(APPROVED_LESSON_POLICY_V2),
    citations: clone(APPROVED_LESSON_POLICY_V2_CITATIONS) as LearningPolicyRow['citations'],
    ratified_by_account_id: 'account-fixture',
    ratified_by_role: 'organization_admin',
    ratified_at: new Date('2026-12-28T09:30:00Z') as unknown as string,
    status: 'active',
    supersedes_policy_id: null,
    ...over,
  });

  test('none ratified, or none in force, is null, and the converter refuses that', () => {
    expect(lessonBarInForce([])).toBeNull();
    expect(lessonBarInForce([row({ status: 'superseded' }), row({ policy_kind: 'pattern_formation' })])).toBeNull();
    expect(convertLessonBar(lessonBarInForce([])).state).toBe('refused');
  });

  test('the row in force converts, under its own version, ratifier and time', () => {
    const conversion = convertLessonBar(lessonBarInForce([row({ version: 1, status: 'superseded' }), row()]));
    if (conversion.state !== 'converted') throw new Error('expected the bar to convert');
    expect(conversion.policies.behaviourLesson.lessonPolicy).toMatchObject({
      policyVersion: '2', ratifiedByAccountId: 'account-fixture', ratifiedAt: '2026-12-28T09:30:00.000Z', minimumTransferContexts: 1,
    });
    expect(conversion.policies.behaviourLesson.verdictPolicy).toMatchObject({ minimumNonoverlap: 0.96, maximumBaselineTrend: 0.2 });
  });

  test('a v1 bar stored on its own is refused, naming every engine field it lacks', () => {
    const conversion = convertLessonBar(lessonBarInForce([row({ parameters: clone(APPROVED_ATHLETE_LESSON_V1) })]));
    expect(conversion).toMatchObject({ state: 'refused' });
    expect([...(conversion as { missingFields: readonly string[] }).missingFields].sort())
      .toEqual(Object.keys(APPROVED_LESSON_POLICY_V2.engineFields).sort());
  });

  test('a row that is not the approved set, or has no readable time, never converts', () => {
    const extra = { ...clone(APPROVED_LESSON_POLICY_V2), version: 2 } as unknown as LearningPolicyRow['parameters'];
    expect(convertLessonBar(lessonBarInForce([row({ parameters: extra })])).state).toBe('refused');
    const other = clone(APPROVED_LESSON_POLICY_V2) as unknown as { engineFields: { minimumNonoverlap: number } };
    other.engineFields.minimumNonoverlap = 0.9;
    expect(convertLessonBar(lessonBarInForce([row({ parameters: other as unknown as LearningPolicyRow['parameters'] })])).state).toBe('refused');
    expect(convertLessonBar(lessonBarInForce([row({ parameters: {} as LearningPolicyRow['parameters'] })])).state).toBe('refused');
    expect(convertLessonBar(lessonBarInForce([row({ ratified_at: 'not a time' })])).state).toBe('refused');
    const proxied = new Proxy(clone(APPROVED_LESSON_POLICY_V2), {}) as unknown as LearningPolicyRow['parameters'];
    expect(convertLessonBar(lessonBarInForce([row({ parameters: proxied })]))).toMatchObject({ reasons: ['NOT_PLAIN_DATA'] });
  });
});
