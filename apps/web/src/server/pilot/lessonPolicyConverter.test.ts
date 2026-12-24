import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APPROVED_ATHLETE_LESSON_V1 } from './learningPolicyApprovedV1';
import {
  APPROVED_LESSON_POLICY_SETS,
  convertLessonBar,
  convertLessonBarWith,
  establishedInContextFor,
  isEffectRuleRegression,
  type LessonEngineFields,
  type RatifiedLessonBar,
} from './lessonPolicyConverter';
import { assertAthleteLessonPolicy } from './patterns/lessons';
import { assessRulingC, type RulingCAssessment } from './patterns/inference/singleCase';

// TEST FIXTURE ONLY. The first four values are the design's section 3 PROPOSALS
// (not ratified, D2); the last two have no proposal at all (D2: simulation only)
// and are arbitrary placeholders. None of this is in force anywhere.
const PROPOSED_FIXTURE: LessonEngineFields = {
  minimumTransferContexts: 1,
  retentionWindowDays: 1,
  minimumRetentionObservations: 1,
  acceptedMatchStates: ['match'],
  minimumNonoverlap: 0.9,
  maximumBaselineTrend: 0.5,
};

const ratified = (over: Partial<RatifiedLessonBar> = {}): RatifiedLessonBar => ({
  policyVersion: 'fixture-v2',
  ratifiedByAccountId: 'account-fixture',
  ratifiedAt: '2026-01-01T00:00:00.000Z',
  bar: APPROVED_ATHLETE_LESSON_V1,
  engineFields: PROPOSED_FIXTURE,
  ...over,
});

// TEST-ONLY: stands in for an owner-approved set, passed to convertLessonBarWith.
// The shared production registry is never touched.
let fixtureSets: { bar: RatifiedLessonBar['bar']; engineFields: LessonEngineFields }[] = [];
const approve = (r: RatifiedLessonBar): RatifiedLessonBar => {
  fixtureSets.push({ bar: r.bar, engineFields: r.engineFields as LessonEngineFields });
  return r;
};
const convert = (r: RatifiedLessonBar | null | undefined) => convertLessonBarWith(r, fixtureSets);
afterEach(() => { fixtureSets = []; });

describe('the production registry', () => {
  it('is frozen: pushing into it throws and changes nothing', () => {
    expect(Object.isFrozen(APPROVED_LESSON_POLICY_SETS)).toBe(true);
    expect(() => (APPROVED_LESSON_POLICY_SETS as unknown as unknown[]).push({ bar: ratified().bar, engineFields: PROPOSED_FIXTURE })).toThrow(TypeError);
    expect(APPROVED_LESSON_POLICY_SETS).toHaveLength(0);
    expect(convertLessonBar(ratified())).toMatchObject({ reasons: ['ENGINE_FIELDS_NOT_APPROVED'] });
  });
  it('the public converter ignores any fixture set: it reads the frozen registry', () => {
    approve(ratified());
    expect(convertLessonBarWith(ratified(), fixtureSets).state).toBe('converted');
    expect(convertLessonBar(ratified()).state).toBe('refused');
  });
});

describe('convertLessonBar', () => {
  it('the real approved registry is empty, so nothing converts in production', () => {
    expect(APPROVED_LESSON_POLICY_SETS).toHaveLength(0);
    expect(convertLessonBar(ratified())).toEqual({
      state: 'refused', reasons: ['ENGINE_FIELDS_NOT_APPROVED'], missingFields: [],
    });
  });

  it('refuses a v1 bar with other engine-valid fields, and any change to an approved set', () => {
    approve(ratified());
    expect(convert(ratified({ engineFields: { ...PROPOSED_FIXTURE, minimumTransferContexts: 2 } })))
      .toMatchObject({ reasons: ['ENGINE_FIELDS_NOT_APPROVED'] });
    const changedBar = { ...APPROVED_ATHLETE_LESSON_V1, afterPoints: 6 };
    expect(convert(ratified({ bar: changedBar }))).toMatchObject({ reasons: ['ENGINE_FIELDS_NOT_APPROVED'] });
  });

  it('refuses a bar that fails the ratification validator (labels, weeks, method)', () => {
    const noLabels = { ...APPROVED_ATHLETE_LESSON_V1, labels: undefined } as never;
    const badWeeks = { ...APPROVED_ATHLETE_LESSON_V1, followUpWeeks: [4, 1] };
    const badMethod = { ...APPROVED_ATHLETE_LESSON_V1, effectRule: { ...APPROVED_ATHLETE_LESSON_V1.effectRule, method: 'x' } } as never;
    const extra = { ...APPROVED_ATHLETE_LESSON_V1, surprise: 1 } as never;
    for (const bar of [noLabels, badWeeks, badMethod, extra]) {
      const result = convert(approve(ratified({ bar })));
      expect(result.state).toBe('refused');
      if (result.state === 'refused') expect(result.reasons[0]).toContain('BAR_INVALID');
    }
  });

  it('golden: a bar with its engine fields becomes the three objects', () => {
    const result = convert(approve(ratified()));
    if (result.state !== 'converted') throw new Error(JSON.stringify(result));
    const { verdictPolicy, dualCriterionRule, lessonPolicy } = result.policies.behaviourLesson;
    expect(dualCriterionRule).toEqual({
      baselinePoints: 5, afterPoints: 5, shiftSd: 0.25, alpha: 0.05, immediacyFirstPoints: 3, baselineTrendScreenMaxNap: 0.85,
    });
    expect(verdictPolicy).toEqual({
      policyVersion: 'fixture-v2', ratifiedByAccountId: 'account-fixture', ratifiedAt: '2026-01-01T00:00:00.000Z',
      minimumBaselineObservations: 5, minimumTreatmentObservations: 5, minimumNonoverlap: 0.9,
      maximumBaselineTrend: 0.5, significanceLevel: 0.05,
    });
    expect(lessonPolicy).toEqual({
      policyVersion: 'fixture-v2', ratifiedByAccountId: 'account-fixture', ratifiedAt: '2026-01-01T00:00:00.000Z',
      minimumTransferContexts: 1, retentionWindowDays: 1, minimumRetentionObservations: 1,
      requireHumanReviewedOutcome: true, acceptedMatchStates: ['match'],
    });
    expect(() => assertAthleteLessonPolicy(lessonPolicy)).not.toThrow();
    expect(Object.keys(result.policies.labels)).toEqual(['improved_after', 'likely_worked', 'worked_replicated']);
  });

  it('OD-2026-12-23-001: a lesson conversion is lesson-scoped and hands no verdict policy to suggestions or gap outcomes', () => {
    const result = convert(approve(ratified()));
    if (result.state !== 'converted') throw new Error('expected conversion');
    expect(Object.keys(result.policies).sort()).toEqual(['behaviourLesson', 'labels']);
    expect(result.policies.behaviourLesson.use).toBe('behaviour_lesson');
  });

  it('neither the v2 gap-outcome pair 0.96/0.9 nor the plain-series 0.88/0.2 is an approved lesson set', () => {
    for (const [minimumNonoverlap, maximumBaselineTrend] of [[0.96, 0.9], [0.88, 0.2]]) {
      const engineFields = { ...PROPOSED_FIXTURE, minimumNonoverlap, maximumBaselineTrend };
      expect(convertLessonBar(ratified({ engineFields }))).toMatchObject({ state: 'refused', reasons: ['ENGINE_FIELDS_NOT_APPROVED'] });
    }
  });

  it('the converted policies drive test C', () => {
    const result = convert(approve(ratified()));
    if (result.state !== 'converted') throw new Error('expected conversion');
    const { verdictPolicy, dualCriterionRule } = result.policies.behaviourLesson;
    const verdict = assessRulingC(
      { baseline: [9, 8, 9, 10, 9], treatment: [3, 2, 3, 2, 3], direction: 'decrease' }, verdictPolicy, dualCriterionRule,
    );
    expect(verdict.verdict).toBe('effect_supported');
  });

  it('the approved v1 bar alone is refused, naming all six missing fields', () => {
    for (const engineFields of [undefined, null, {}]) {
      const result = convert(ratified({ engineFields }));
      expect(result).toMatchObject({ state: 'refused' });
      if (result.state !== 'refused') return;
      expect(result.missingFields).toEqual([
        'minimumTransferContexts', 'retentionWindowDays', 'minimumRetentionObservations',
        'acceptedMatchStates', 'minimumNonoverlap', 'maximumBaselineTrend',
      ]);
      expect(result.reasons[0]).toContain('ENGINE_FIELDS_MISSING');
    }
  });

  it.each(Object.keys(PROPOSED_FIXTURE))('a bar missing %s is refused naming it, never defaulted', (field) => {
    const engineFields = { ...PROPOSED_FIXTURE } as Record<string, unknown>;
    delete engineFields[field];
    const result = convert(ratified({ engineFields: engineFields as Partial<LessonEngineFields> }));
    expect(result).toMatchObject({ state: 'refused', missingFields: [field] });
  });

  it('refuses when there is no bar at all', () => {
    expect(convert(null)).toMatchObject({ state: 'refused', reasons: ['NO_RATIFIED_BAR'] });
    expect(convert(undefined)).toMatchObject({ state: 'refused' });
    expect(convert({ ...ratified(), bar: undefined as never })).toMatchObject({ state: 'refused' });
  });

  it('refuses a bar that waives the delivery record', () => {
    const bar = { ...APPROVED_ATHLETE_LESSON_V1, requireDeliveryRecorded: false };
    expect(convert(approve(ratified({ bar })))).toMatchObject({ state: 'refused', reasons: ['DELIVERY_RECORD_CANNOT_BE_WAIVED'] });
  });

  it('refuses probe hours that are not whole days, and a window that disagrees', () => {
    const odd = { ...APPROVED_ATHLETE_LESSON_V1, delayedProbe: { minimumHours: 36, withinDays: 7 } };
    expect(convert(approve(ratified({ bar: odd })))).toMatchObject({ state: 'refused', reasons: ['PROBE_HOURS_NOT_WHOLE_DAYS'] });
    const disagree = approve(ratified({ engineFields: { ...PROPOSED_FIXTURE, retentionWindowDays: 2 } }));
    expect(convert(disagree)).toMatchObject({ reasons: ['RETENTION_WINDOW_DISAGREES_WITH_DELAYED_PROBE'] });
  });

  it('refuses what the engine itself refuses, never repairing it', () => {
    for (const engineFields of [
      { ...PROPOSED_FIXTURE, acceptedMatchStates: ['match', 'confounded'] as never },
      { ...PROPOSED_FIXTURE, acceptedMatchStates: [] },
      { ...PROPOSED_FIXTURE, minimumTransferContexts: 0 },
      { ...PROPOSED_FIXTURE, minimumRetentionObservations: 0 },
      { ...PROPOSED_FIXTURE, minimumNonoverlap: 1 },
      { ...PROPOSED_FIXTURE, maximumBaselineTrend: 0 },
    ]) {
      const result = convert(approve(ratified({ engineFields })));
      expect(result.state).toBe('refused');
      if (result.state === 'refused') expect(result.reasons[0]).toContain('ENGINE_REFUSED');
    }
    const shortBaseline = { ...APPROVED_ATHLETE_LESSON_V1, baselinePoints: 2 };
    expect(convert(approve(ratified({ bar: shortBaseline }))).state).toBe('refused');
  });

  it('copies the ratification fields and does not mutate the bar', () => {
    const before = JSON.stringify(APPROVED_ATHLETE_LESSON_V1);
    const result = convert(approve(ratified({ ratifiedByAccountId: 'someone-else' })));
    if (result.state !== 'converted') throw new Error('expected conversion');
    expect(result.policies.behaviourLesson.lessonPolicy.ratifiedByAccountId).toBe('someone-else');
    expect(JSON.stringify(APPROVED_ATHLETE_LESSON_V1)).toBe(before);
  });

  it('holds no numeric literal of its own beyond 0, 1 and the 24 hours in a day', () => {
    const source = readFileSync(join(__dirname, 'lessonPolicyConverter.ts'), 'utf8')
      .split('\n').filter((line) => !line.trim().startsWith('//') && !line.trim().startsWith('*') && !line.trim().startsWith('/*')).join('\n')
      .replace(/'[^']*'/g, "''");
    const numbers = (source.match(/(?<![\w.])\d+(?:\.\d+)?(?![\w])/g) ?? []).filter((n) => !['0', '1', '24'].includes(n));
    expect(numbers).toEqual([]);
  });

  it('the approved v1 file is unchanged in its values (OD-2026-10-18-003)', () => {
    expect(APPROVED_ATHLETE_LESSON_V1).toMatchObject({ baselinePoints: 5, afterPoints: 5, delayedProbe: { minimumHours: 24, withinDays: 7 } });
  });
});

describe('establishedInContextFor (D23)', () => {
  it('only established, under a bar in force, from a current snapshot', () => {
    expect(establishedInContextFor({ tier: 'established', barInForce: true, snapshotCurrent: true })).toBe('ESTABLISHED_IN_CONTEXT');
    for (const tier of ['pattern', 'emerging', null, undefined] as const) {
      expect(establishedInContextFor({ tier, barInForce: true, snapshotCurrent: true })).toBeNull();
    }
    expect(establishedInContextFor({ tier: 'established', barInForce: false, snapshotCurrent: true })).toBeNull();
    expect(establishedInContextFor({ tier: 'established', barInForce: true, snapshotCurrent: false })).toBeNull();
    expect(establishedInContextFor({ tier: 'established', barInForce: undefined as never, snapshotCurrent: true })).toBeNull();
  });
});

describe('isEffectRuleRegression (D26)', () => {
  const bar = APPROVED_ATHLETE_LESSON_V1;
  const part = (single: string, dual: string, verdict = 'no_effect_detected') =>
    ({ verdict, singleCase: { verdict: single }, dualCriterion: { verdict: dual } }) as unknown as RulingCAssessment;

  it('both tests saying no effect is a regression', () => {
    expect(isEffectRuleRegression(bar, part('no_effect_detected', 'no_effect'))).toBe(true);
  });
  it('a split verdict is never a regression, in either direction', () => {
    expect(isEffectRuleRegression(bar, part('effect_supported', 'no_effect'))).toBe(false);
    expect(isEffectRuleRegression(bar, part('no_effect_detected', 'effect'))).toBe(false);
  });
  it('insufficient, unstable and abstaining results are never a regression', () => {
    expect(isEffectRuleRegression(bar, part('insufficient_evidence', 'too_few_points', 'insufficient_evidence'))).toBe(false);
    expect(isEffectRuleRegression(bar, part('baseline_unstable', 'baseline_already_improving', 'baseline_unstable'))).toBe(false);
    expect(isEffectRuleRegression(bar, part('effect_supported', 'effect', 'effect_supported'))).toBe(false);
    expect(isEffectRuleRegression(bar, null)).toBe(false);
    expect(isEffectRuleRegression(bar, undefined)).toBe(false);
  });
  it('only when the bar counts a failing effect rule', () => {
    expect(isEffectRuleRegression({ regressionWhenEffectRuleFails: false }, part('no_effect_detected', 'no_effect'))).toBe(false);
  });
  it('against real assessRulingC output: a flat series regresses, a split one does not', () => {
    const result = convert(approve(ratified()));
    if (result.state !== 'converted') throw new Error('expected conversion');
    const { verdictPolicy, dualCriterionRule } = result.policies.behaviourLesson;
    const flat = assessRulingC({ baseline: [9, 8, 9, 10, 9], treatment: [9, 10, 8, 9, 9], direction: 'decrease' }, verdictPolicy, dualCriterionRule);
    expect(flat.verdict).toBe('no_effect_detected');
    expect(isEffectRuleRegression(bar, flat)).toBe(!flat.reasons.includes('SCD_TESTS_DISAGREE'));
    const split = assessRulingC({ baseline: [9, 8, 9, 10, 9], treatment: [9, 2, 3, 2, 3], direction: 'decrease' }, verdictPolicy, dualCriterionRule);
    expect(split.reasons).toContain('SCD_TESTS_DISAGREE');
    expect(isEffectRuleRegression(bar, split)).toBe(false);
  });
});
