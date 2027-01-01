import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APPROVED_ATHLETE_LESSON_V1 } from './learningPolicyApprovedV1';
import { APPROVED_LESSON_POLICY_V2 } from './lessonPolicyApprovedV2';
import {
  APPROVED_LESSON_POLICY_SETS,
  convertLessonBar,
  convertLessonBarWith,
  establishedInContextFor,
  isEffectRuleRegression,
  lessonLabelText,
  lessonOutcomeFromReview,
  matchStateFromReview,
  type LessonEngineFields,
  type RatifiedLessonBar,
} from './lessonPolicyConverter';
import type { LedgerReviewFacts } from './patterns/fromLedger';
import { assertAthleteLessonPolicy, evaluateValidatedAthleteLesson, type LessonOutcomeReview } from './patterns/lessons';
import { assessRulingC, type RulingCAssessment } from './patterns/inference/singleCase';
import type { InterventionAdherence } from './patterns/types';

// TEST FIXTURE ONLY: the last two values are arbitrary and differ from the
// approved set's, so the real registry refuses this one.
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

// TEST-ONLY: stands in for an approved set, passed to convertLessonBarWith.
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
    expect(APPROVED_LESSON_POLICY_SETS).toHaveLength(1);
    expect(convertLessonBar(ratified())).toMatchObject({ reasons: ['ENGINE_FIELDS_NOT_APPROVED'] });
  });
  it('holds one set, the v2 one, to the value (OD-2026-12-27-006), with the approved v1 bar unchanged', () => {
    expect(APPROVED_LESSON_POLICY_SETS).toEqual([{
      bar: APPROVED_ATHLETE_LESSON_V1,
      engineFields: {
        minimumTransferContexts: 1, retentionWindowDays: 1, minimumRetentionObservations: 1,
        acceptedMatchStates: ['match'], minimumNonoverlap: 0.96, maximumBaselineTrend: 0.2,
      },
    }]);
  });
  it('is frozen at every depth', () => {
    const open = (value: unknown, path: string): string[] => (value === null || typeof value !== 'object' ? [] : [
      ...(Object.isFrozen(value) ? [] : [path]), ...Object.entries(value).flatMap(([key, inner]) => open(inner, `${path}.${key}`)),
    ]);
    expect(open(APPROVED_LESSON_POLICY_SETS, 'sets')).toEqual([]);
  });
  // Refused before anything is compared (#3013 comment 8129310674), whichever way the value would have moved.
  type Loose = Record<string, unknown>;
  const NOT_PLAIN = { state: 'refused', reasons: ['NOT_PLAIN_DATA'], missingFields: [] };
  const given = () => ({
    policyVersion: '1', ratifiedByAccountId: 'account-fixture', ratifiedAt: '2026-12-28T09:30:00.000Z',
    ...(JSON.parse(JSON.stringify(APPROVED_LESSON_POLICY_V2)) as typeof APPROVED_LESSON_POLICY_V2),
  });
  const PLACES: [string, (input: ReturnType<typeof given>) => unknown, string, unknown][] = [
    ['the version', (input) => input, 'policyVersion', '2'],
    ['the bar itself', (input) => input, 'bar', {}],
    ['one of the bar\'s numbers', (input) => input.bar, 'baselinePoints', 6],
    ['a number deep in the bar', (input) => input.bar.effectRule, 'alpha', 0.1],
    ['an engine field', (input) => input.engineFields, 'minimumNonoverlap', 0.9],
  ];

  it.each(PLACES)('refuses a getter for %s without running it: right then wrong, wrong then right, or always right', (_label, at, key, wrong) => {
    expect(convertLessonBar(given()).state).toBe('converted');
    for (const first of ['right', 'wrong'] as const) {
      // The switch comes after n reads, for every n up to past the converter's last read; at 40 it never comes.
      for (let n = 0; n <= 40; n += 1) {
        const input = given();
        const holder = at(input) as Loose;
        const right = holder[key];
        let reads = 0;
        Object.defineProperty(holder, key, { enumerable: true, get: () => { reads += 1; return (reads <= n) === (first === 'right') ? right : wrong; } });
        expect(convertLessonBar(input)).toEqual(NOT_PLAIN);
        expect(reads).toBe(0);
      }
    }
  });

  it('refuses a proxy anywhere, one that answers truly too, and any other value that is not plain JSON data', () => {
    const swap = (change: (input: Loose) => void) => { const input = given() as unknown as Loose; change(input); return input as never; };
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    const hidden = given();
    Object.defineProperty(hidden.engineFields, 'minimumNonoverlap', { enumerable: false });
    for (const input of [
      new Proxy(given(), {}),
      swap((all) => { all.bar = new Proxy(all.bar as object, {}); }),
      swap((all) => { all.engineFields = new Proxy(all.engineFields as object, {}); }),
      swap((all) => { (all.engineFields as Loose).acceptedMatchStates = new Proxy(['match'], {}); }),
      proxy as never,
      hidden,
      Object.assign(Object.create({ inherited: true }) as object, given()) as never,
      swap((all) => { all.ratifiedAt = new Date('2026-12-28T09:30:00.000Z'); }),
      swap((all) => { all.engineFields = undefined; }),
    ]) expect(convertLessonBar(input)).toEqual(NOT_PLAIN);
  });

  it('what it returns is frozen at every depth', () => {
    const conversion = convertLessonBar({
      policyVersion: '1', ratifiedByAccountId: 'account-fixture', ratifiedAt: '2026-12-28T09:30:00.000Z',
      // As read from the database: nothing in it frozen.
      ...(JSON.parse(JSON.stringify(APPROVED_LESSON_POLICY_V2)) as typeof APPROVED_LESSON_POLICY_V2),
    });
    const open = (value: unknown, path: string): string[] => (value && typeof value === 'object' ? [
      ...(Object.isFrozen(value) ? [] : [path]), ...Object.entries(value).flatMap(([key, inner]) => open(inner, `${path}.${key}`)),
    ] : []);
    expect(conversion.state).toBe('converted');
    expect(open(conversion, 'conversion')).toEqual([]);
  });

  it('the public converter ignores any fixture set: it reads the frozen registry', () => {
    approve(ratified());
    expect(convertLessonBarWith(ratified(), fixtureSets).state).toBe('converted');
    expect(convertLessonBar(ratified()).state).toBe('refused');
  });
});

describe('convertLessonBar', () => {
  const v2 = (over: Partial<RatifiedLessonBar> = {}) => ratified({ ...APPROVED_LESSON_POLICY_V2, ...over });

  it('converts the v2 set, stored as JSON with its keys in another order or not, and hands its values to the engine', () => {
    const reordered = (value: unknown): unknown => (Array.isArray(value) || value === null || typeof value !== 'object'
      ? value : Object.fromEntries(Object.entries(value).reverse().map(([key, inner]) => [key, reordered(inner)])));
    const stored = reordered(JSON.parse(JSON.stringify(APPROVED_LESSON_POLICY_V2))) as typeof APPROVED_LESSON_POLICY_V2;
    expect(JSON.stringify(stored)).not.toBe(JSON.stringify(APPROVED_LESSON_POLICY_V2));
    for (const given of [v2(), v2(stored)]) {
      const result = convertLessonBar(given);
      if (result.state !== 'converted') throw new Error(JSON.stringify(result));
      expect(result.policies.behaviourLesson).toMatchObject({
        use: 'behaviour_lesson',
        verdictPolicy: {
          minimumBaselineObservations: 5, minimumTreatmentObservations: 5, minimumNonoverlap: 0.96, maximumBaselineTrend: 0.2, significanceLevel: 0.05,
        },
        lessonPolicy: {
          minimumTransferContexts: 1, retentionWindowDays: 1, minimumRetentionObservations: 1, requireHumanReviewedOutcome: true, acceptedMatchStates: ['match'],
        },
      });
    }
  });

  it.each<[string, Partial<LessonEngineFields>]>([
    ['more settings', { minimumTransferContexts: 2 }], ['more retention checks', { minimumRetentionObservations: 2 }],
    ['a partial match too', { acceptedMatchStates: ['match', 'partial'] }],
    ['a lower NAP floor', { minimumNonoverlap: 0.95 }], ['a higher NAP floor', { minimumNonoverlap: 0.97 }],
    ['a lower trend ceiling', { maximumBaselineTrend: 0.19 }], ['a higher trend ceiling', { maximumBaselineTrend: 0.21 }],
    ['the gap outcome\'s pair', { maximumBaselineTrend: 0.9 }], ['the plain-series pair', { minimumNonoverlap: 0.88 }],
    ['the reviewers\' alternative pair', { minimumNonoverlap: 0.98, maximumBaselineTrend: 0.6 }],
    ['a field nobody approved', { surprise: 1 } as never],
  ])('refuses the v2 set with one change: %s', (_label, change) => {
    expect(convertLessonBar(v2({ engineFields: { ...APPROVED_LESSON_POLICY_V2.engineFields, ...change } })))
      .toEqual({ state: 'refused', reasons: ['ENGINE_FIELDS_NOT_APPROVED'], missingFields: [] });
  });

  it('refuses the v2 set with another retention window, named by the bar it disagrees with', () => {
    expect(convertLessonBar(v2({ engineFields: { ...APPROVED_LESSON_POLICY_V2.engineFields, retentionWindowDays: 2 } })))
      .toMatchObject({ state: 'refused', reasons: ['RETENTION_WINDOW_DISAGREES_WITH_DELAYED_PROBE'] });
  });

  it('refuses the v2 fields on any other bar', () => {
    const effectRule = { ...APPROVED_ATHLETE_LESSON_V1.effectRule, shiftSd: 0.2 };
    expect(convertLessonBar(v2({ bar: { ...APPROVED_ATHLETE_LESSON_V1, effectRule } }))).toMatchObject({ reasons: ['ENGINE_FIELDS_NOT_APPROVED'] });
    expect(convertLessonBar(v2({ bar: { ...APPROVED_ATHLETE_LESSON_V1, afterPoints: 6 } }))).toMatchObject({ reasons: ['ENGINE_FIELDS_NOT_APPROVED'] });
  });

  it('refuses a v1 bar with other engine-valid fields, and any change to an approved set', () => {
    approve(ratified());
    expect(convert(ratified({ engineFields: { ...PROPOSED_FIXTURE, minimumTransferContexts: 2 } })))
      .toMatchObject({ reasons: ['ENGINE_FIELDS_NOT_APPROVED'] });
    const changedBar = { ...APPROVED_ATHLETE_LESSON_V1, afterPoints: 6 };
    expect(convert(ratified({ bar: changedBar }))).toMatchObject({ reasons: ['ENGINE_FIELDS_NOT_APPROVED'] });
  });

  it('refuses a bar that fails the ratification validator (labels, weeks, method)', () => {
    const noLabels = { ...APPROVED_ATHLETE_LESSON_V1 } as never;
    delete (noLabels as { labels?: unknown }).labels;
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
    expect(Object.keys(result.policies.labelRules.labels)).toEqual(['improved_after', 'likely_worked', 'worked_replicated']);
    expect(result.policies.labelRules).toEqual({
      labels: APPROVED_ATHLETE_LESSON_V1.labels, delayedProbe: { minimumHours: 24, withinDays: 7 }, followUpWeeks: [1, 4, 12],
      regressionAfterConsecutive: 3, regressionWhenEffectRuleFails: true, recheckAfterAbsenceDays: 14,
    });
    expect(Object.isFrozen(result.policies.labelRules)).toBe(true);
  });

  it('OD-2026-12-23-001: a lesson conversion is lesson-scoped and hands no verdict policy to suggestions or gap outcomes', () => {
    const result = convert(approve(ratified()));
    if (result.state !== 'converted') throw new Error('expected conversion');
    expect(Object.keys(result.policies).sort()).toEqual(['behaviourLesson', 'labelRules']);
    expect(result.policies.behaviourLesson.use).toBe('behaviour_lesson');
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
    const without: RatifiedLessonBar = { ...ratified() };
    delete (without as { engineFields?: unknown }).engineFields;
    for (const input of [without, ratified({ engineFields: null }), ratified({ engineFields: {} })]) {
      const result = convert(input);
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

  it('refuses a bar that waives the same-coaches rule', () => {
    const bar = { ...APPROVED_ATHLETE_LESSON_V1, requireSameObserversAndTiming: false };
    expect(convert(approve(ratified({ bar })))).toMatchObject({ state: 'refused', reasons: ['SAME_OBSERVERS_CANNOT_BE_WAIVED'] });
  });

  describe('the retention count against the labels\' delayed probe (design 3b)', () => {
    const { labels } = APPROVED_ATHLETE_LESSON_V1;
    const withProbe = (likely: boolean, replicated: boolean, minimumRetentionObservations = 1) => convert(approve(ratified({
      bar: {
        ...APPROVED_ATHLETE_LESSON_V1,
        labels: {
          ...labels,
          likely_worked: { ...labels.likely_worked, delayedProbe: likely },
          worked_replicated: { ...labels.worked_replicated, delayedProbe: replicated },
        },
      },
      engineFields: { ...PROPOSED_FIXTURE, minimumRetentionObservations },
    })));

    it('passes when both labels ask for the probe, at the derived count or a larger stated one', () => {
      expect(withProbe(true, true).state).toBe('converted');
      expect(withProbe(true, true, 2).state).toBe('converted');
    });
    it.each([true, false])('refuses a count when likely_worked asks for no probe (worked_replicated: %s)', (replicated) => {
      expect(withProbe(false, replicated)).toMatchObject({ state: 'refused', reasons: ['RETENTION_COUNT_DISAGREES_WITH_DELAYED_PROBE'] });
    });
    it('a stronger label that drops the probe is refused by the bar\'s own validator', () => {
      expect(withProbe(true, false)).toMatchObject({ state: 'refused', reasons: [expect.stringContaining('BAR_INVALID: labels.worked_replicated.delayedProbe')] });
    });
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

describe('lessonLabelText: how the lesson was delivered (design section 4)', () => {
  it('says nothing extra when every lesson was delivered as planned', () => {
    expect(lessonLabelText('improved_after', ['delivered_as_planned'])).toBe('Improved after lesson');
    expect(lessonLabelText('likely_worked', ['delivered_as_planned', 'delivered_as_planned'])).toBe('Likely worked');
    expect(lessonLabelText('worked_replicated', ['delivered_as_planned', 'delivered_as_planned', 'delivered_as_planned'])).toBe('Worked, replicated');
  });
  it('says so when any lesson behind the label was not, each kind once and in one order', () => {
    expect(lessonLabelText('improved_after', ['under_delivered'])).toBe('Improved after lesson (a lesson was under-delivered)');
    expect(lessonLabelText('likely_worked', ['delivered_as_planned', 'delivered_with_deviations']))
      .toBe('Likely worked (a lesson was delivered with deviations)');
    expect(lessonLabelText('worked_replicated', ['delivered_with_deviations', 'under_delivered', 'under_delivered']))
      .toBe('Worked, replicated (a lesson was under-delivered; a lesson was delivered with deviations)');
  });
  it('gives no label text when a delivery was not recorded, or there is no lesson', () => {
    expect(lessonLabelText('likely_worked', [])).toBeNull();
    expect(lessonLabelText('no_such_label' as never, ['under_delivered'])).toBeNull();
    const unrecorded: readonly (InterventionAdherence | null | undefined)[] = ['not_delivered', 'unknown', null, undefined, 'Delivered as planned' as never];
    for (const adherence of unrecorded) {
      expect(lessonLabelText('likely_worked', [adherence])).toBeNull();
      expect(lessonLabelText('likely_worked', ['under_delivered', adherence])).toBeNull();
    }
  });
  it('gives no label text when the list has an empty slot, whether all of it or one place', () => {
    const sparse = (...given: [number, InterventionAdherence][]) => {
      const list = new Array<InterventionAdherence>(2);
      for (const [place, adherence] of given) list[place] = adherence;
      return list;
    };
    expect(lessonLabelText('likely_worked', sparse())).toBeNull();
    expect(lessonLabelText('likely_worked', sparse([0, 'delivered_as_planned']))).toBeNull();
    expect(lessonLabelText('likely_worked', sparse([1, 'under_delivered']))).toBeNull();
    // The same list with both places filled does get text.
    expect(lessonLabelText('likely_worked', sparse([0, 'delivered_as_planned'], [1, 'delivered_as_planned']))).toBe('Likely worked');
  });
  it('the engine blocks every lesson that gets no text for its delivery, and none that gets some', () => {
    const lesson = (adherence: InterventionAdherence) => evaluateValidatedAthleteLesson({
      organizationId: 'org-1', athleteId: 'athlete-1', behaviourKey: 'made_up', patternState: 'ESTABLISHED_IN_CONTEXT',
      intervention: {
        interventionId: 'i-1', organizationId: 'org-1', athleteId: 'athlete-1', behaviourKey: 'made_up', decisionId: 'd-1',
        startedAt: '2026-01-01T00:00:00.000Z', trainedTaskContextKey: 'task-1', description: 'made up', adherence,
      },
      outcome: null, postObservations: [], asOf: '2026-02-01T00:00:00.000Z',
      policy: {
        policyVersion: 'made-up', ratifiedByAccountId: 'made-up', ratifiedAt: '2026-01-01T00:00:00.000Z', minimumTransferContexts: 1,
        retentionWindowDays: 1, minimumRetentionObservations: 1, requireHumanReviewedOutcome: true, acceptedMatchStates: ['match'],
      },
    });
    // That the verdict is the same for all three is held on a whole lesson, in patterns/lessonsSingleCase.test.ts.
    for (const adherence of ['delivered_as_planned', 'delivered_with_deviations', 'under_delivered'] as const) {
      expect(lesson(adherence).blockers.filter((code) => code.startsWith('INTERVENTION_'))).toEqual([]);
    }
    expect(lesson('not_delivered').blockers).toContain('INTERVENTION_NOT_DELIVERED');
    expect(lesson('unknown').blockers).toContain('INTERVENTION_DELIVERY_UNRECORDED');
  });
});

describe('the match state from the ledger review (d2, SHADOW_LESSON_BAR_V2.md section 7)', () => {
  const review: LedgerReviewFacts = {
    organizationId: 'org-1', reviewId: 'r-1', executionId: 'i-1', hypothesisResult: 'supported', performanceResult: 'improved',
    reviewedByAccountId: 'coach-a', reviewedAt: '2026-01-20T00:00:00.000Z',
  };
  const [M, U] = ['OUTCOME_MISS', 'OUTCOME_UNRESOLVED'];
  const C = 'OUTCOME_CONFOUNDED';
  // Section 7's table of 30, row for row: the state, then every outcome blocker the engine returns.
  const TABLE: readonly [LedgerReviewFacts['hypothesisResult'], LedgerReviewFacts['performanceResult'], LessonOutcomeReview['matchState'], string[]][] = [
    ['supported', 'improved', 'match', []],
    ['supported', 'unchanged', 'miss', [M]],
    ['supported', 'declined', 'miss', [M]],
    ['supported', 'mixed', 'partial', [M]],
    ['supported', 'unknown', null, [U]],
    ['partially_supported', 'improved', 'partial', [M]],
    ['partially_supported', 'unchanged', 'miss', [M]],
    ['partially_supported', 'declined', 'miss', [M]],
    ['partially_supported', 'mixed', 'partial', [M]],
    ['partially_supported', 'unknown', null, [U]],
    ['contradicted', 'improved', 'miss', [M]],
    ['contradicted', 'unchanged', 'miss', [M]],
    ['contradicted', 'declined', 'miss', [M]],
    ['contradicted', 'mixed', 'miss', [M]],
    ['contradicted', 'unknown', 'miss', [M, U]],
    ['unresolved', 'improved', null, [U]],
    ['unresolved', 'unchanged', 'miss', [M, U]],
    ['unresolved', 'declined', 'miss', [M, U]],
    ['unresolved', 'mixed', null, [U]],
    ['unresolved', 'unknown', null, [U]],
    ['confounded', 'improved', 'confounded', [C]],
    ['confounded', 'unchanged', 'confounded', [C, M]],
    ['confounded', 'declined', 'confounded', [C, M]],
    ['confounded', 'mixed', 'confounded', [C]],
    ['confounded', 'unknown', 'confounded', [C, U]],
    ['insufficient_evidence', 'improved', null, [U]],
    ['insufficient_evidence', 'unchanged', 'miss', [M, U]],
    ['insufficient_evidence', 'declined', 'miss', [M, U]],
    ['insufficient_evidence', 'mixed', null, [U]],
    ['insufficient_evidence', 'unknown', null, [U]],
  ];
  const lessonWith = (outcome: LessonOutcomeReview | null) => evaluateValidatedAthleteLesson({
    organizationId: 'org-1', athleteId: 'athlete-1', behaviourKey: 'made_up', patternState: 'ESTABLISHED_IN_CONTEXT',
    intervention: {
      interventionId: 'i-1', organizationId: 'org-1', athleteId: 'athlete-1', behaviourKey: 'made_up', decisionId: 'd-1',
      startedAt: '2026-01-01T00:00:00.000Z', trainedTaskContextKey: 'task-1', description: 'made up', adherence: 'delivered_as_planned',
    },
    outcome, postObservations: [], asOf: '2026-02-01T00:00:00.000Z',
    policy: {
      policyVersion: 'made-up', ratifiedByAccountId: 'made-up', ratifiedAt: '2026-01-01T00:00:00.000Z', minimumTransferContexts: 1,
      retentionWindowDays: 1, minimumRetentionObservations: 1, requireHumanReviewedOutcome: true, acceptedMatchStates: ['match'],
    },
  });
  const outcomeBlockers = (outcome: LessonOutcomeReview | null) => lessonWith(outcome).blockers.filter((code) => code.startsWith('OUTCOME_')).sort();

  it('lists each of the 30 combinations once', () => {
    expect(new Set(TABLE.map(([hypothesis, performance]) => `${hypothesis}/${performance}`)).size).toBe(30);
  });
  it.each(TABLE)('%s with %s gives %s, and the engine raises %j', (hypothesisResult, performanceResult, state, blockers) => {
    expect(matchStateFromReview({ hypothesisResult, performanceResult })).toBe(state);
    const outcome = lessonOutcomeFromReview({ ...review, hypothesisResult, performanceResult });
    expect(outcome.matchState).toBe(state);
    expect(outcomeBlockers(outcome)).toEqual([...blockers].sort());
  });
  it('carries the review as the coach wrote it, both answers included', () => {
    expect(lessonOutcomeFromReview(review)).toEqual({
      outcomeId: 'r-1', interventionId: 'i-1', matchState: 'match', reviewedByAccountId: 'coach-a', reviewedAt: '2026-01-20T00:00:00.000Z',
      hypothesisResult: 'supported', performanceResult: 'improved',
    });
  });
  it('a null state blocks by itself, whatever answers come with it or none', () => {
    const { hypothesisResult, performanceResult, ...bare } = lessonOutcomeFromReview(review);
    expect(outcomeBlockers({ ...bare, matchState: null })).toEqual([U]);
    expect(outcomeBlockers({ ...bare, matchState: null, hypothesisResult, performanceResult })).toEqual([U]);
    // A state left out altogether, which the type forbids, blocks the same way.
    expect(outcomeBlockers({ ...bare, matchState: undefined } as never)).toEqual([U]);
    // Not a missing review: that has its own blocker, and the state is null in both.
    expect(outcomeBlockers(null)).toEqual(['OUTCOME_NOT_HUMAN_REVIEWED']);
    expect(lessonWith({ ...bare, matchState: null }).outcomeMatchState).toBeNull();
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
  it('a flat fault, one better class and then the same rate again is a regression: a last bit no longer makes the tests disagree (ALGO-ENGINE-TIE)', () => {
    const result = convert(approve(ratified()));
    if (result.state !== 'converted') throw new Error('expected conversion');
    const { verdictPolicy, dualCriterionRule } = result.policies.behaviourLesson;
    const back = assessRulingC({ baseline: Array(10).fill(4 / 6), treatment: [3 / 6, 4 / 6, 4 / 6, 4 / 6, 4 / 6], direction: 'decrease' }, verdictPolicy, dualCriterionRule);
    expect([back.singleCase.verdict, back.dualCriterion.verdict, back.reasons.includes('SCD_TESTS_DISAGREE')]).toEqual(['no_effect_detected', 'no_effect', false]);
    expect(isEffectRuleRegression(bar, back)).toBe(true);
  });
});
