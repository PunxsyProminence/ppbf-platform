import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APPROVED_ATHLETE_LESSON_V1 } from './learningPolicyApprovedV1';
import {
  convertLessonBar,
  establishedInContextFor,
  isEffectRuleRegression,
  type LessonEngineFields,
  type RatifiedLessonBar,
} from './lessonPolicyConverter';
import { assertAthleteLessonPolicy } from './patterns/lessons';
import { assessRulingC } from './patterns/inference/singleCase';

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

describe('convertLessonBar', () => {
  it('golden: a bar with its engine fields becomes the three objects', () => {
    const result = convertLessonBar(ratified());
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

  it('D4 A: suggestions get test C only, never the transfer or retention rules', () => {
    const result = convertLessonBar(ratified());
    if (result.state !== 'converted') throw new Error('expected conversion');
    expect(Object.keys(result.policies.suggestion).sort()).toEqual(['dualCriterionRule', 'verdictPolicy']);
    expect(result.policies.suggestion.verdictPolicy).toBe(result.policies.behaviourLesson.verdictPolicy);
  });

  it('the converted policies drive test C', () => {
    const result = convertLessonBar(ratified());
    if (result.state !== 'converted') throw new Error('expected conversion');
    const { verdictPolicy, dualCriterionRule } = result.policies.suggestion;
    const verdict = assessRulingC(
      { baseline: [9, 8, 9, 10, 9], treatment: [3, 2, 3, 2, 3], direction: 'decrease' }, verdictPolicy, dualCriterionRule,
    );
    expect(verdict.verdict).toBe('effect_supported');
  });

  it('the approved v1 bar alone is refused, naming all six missing fields', () => {
    for (const engineFields of [undefined, null, {}]) {
      const result = convertLessonBar(ratified({ engineFields }));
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
    const result = convertLessonBar(ratified({ engineFields: engineFields as Partial<LessonEngineFields> }));
    expect(result).toMatchObject({ state: 'refused', missingFields: [field] });
  });

  it('refuses when there is no bar at all', () => {
    expect(convertLessonBar(null)).toMatchObject({ state: 'refused', reasons: ['NO_RATIFIED_BAR'] });
    expect(convertLessonBar(undefined)).toMatchObject({ state: 'refused' });
    expect(convertLessonBar({ ...ratified(), bar: undefined as never })).toMatchObject({ state: 'refused' });
  });

  it('refuses a bar that waives the delivery record', () => {
    const bar = { ...APPROVED_ATHLETE_LESSON_V1, requireDeliveryRecorded: false };
    expect(convertLessonBar(ratified({ bar }))).toMatchObject({ state: 'refused', reasons: ['DELIVERY_RECORD_CANNOT_BE_WAIVED'] });
  });

  it('refuses probe hours that are not whole days, and a window that disagrees', () => {
    const odd = { ...APPROVED_ATHLETE_LESSON_V1, delayedProbe: { minimumHours: 36, withinDays: 7 } };
    expect(convertLessonBar(ratified({ bar: odd }))).toMatchObject({ state: 'refused', reasons: ['PROBE_HOURS_NOT_WHOLE_DAYS'] });
    const disagree = ratified({ engineFields: { ...PROPOSED_FIXTURE, retentionWindowDays: 2 } });
    expect(convertLessonBar(disagree)).toMatchObject({ reasons: ['RETENTION_WINDOW_DISAGREES_WITH_DELAYED_PROBE'] });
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
      const result = convertLessonBar(ratified({ engineFields }));
      expect(result.state).toBe('refused');
      if (result.state === 'refused') expect(result.reasons[0]).toContain('ENGINE_REFUSED');
    }
    const shortBaseline = { ...APPROVED_ATHLETE_LESSON_V1, baselinePoints: 2 };
    expect(convertLessonBar(ratified({ bar: shortBaseline })).state).toBe('refused');
  });

  it('copies the ratification fields and does not mutate the bar', () => {
    const before = JSON.stringify(APPROVED_ATHLETE_LESSON_V1);
    const result = convertLessonBar(ratified({ ratifiedByAccountId: 'someone-else' }));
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
  it('an inconclusive or abstaining test is never a regression', () => {
    for (const verdict of ['insufficient_evidence', 'baseline_unstable', 'effect_supported', null, undefined] as const) {
      expect(isEffectRuleRegression(bar, verdict)).toBe(false);
    }
  });
  it('a conclusive no-effect is, only if the bar counts it', () => {
    expect(isEffectRuleRegression(bar, 'no_effect_detected')).toBe(true);
    expect(isEffectRuleRegression({ regressionWhenEffectRuleFails: false }, 'no_effect_detected')).toBe(false);
  });
});
