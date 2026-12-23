// OD-2026-12-23-001: the v2 gap-outcome verdict bar and its scoped policy. Every series here is made up.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  APPROVED_GAP_OUTCOME_VERDICT_V2,
  APPROVED_GAP_OUTCOME_VERDICT_V2_APPROVED_AT,
  APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
} from './gapOutcomeVerdictApprovedV2';
import * as verdictModule from './gapOutcomeVerdictPolicy';
import {
  APPROVED_GAP_OUTCOME_VERDICT_SETS,
  assertApprovedGapOutcomeVerdictBar,
  convertGapOutcomeVerdictBar,
  convertGapOutcomeVerdictBarWith,
  judgeGapOutcome,
  judgeGapOutcomeWith,
  type GapOutcomeVerdictBar,
  type GapOutcomeVerdictRequest,
  type RatifiedGapOutcomeVerdictBar,
} from './gapOutcomeVerdictPolicy';
import { citationsFrom } from './learningPolicies';
import { APPROVED_ATHLETE_LESSON_V1 } from './learningPolicyApprovedV1';
import { exactConditionalMannWhitneyP, nonoverlapOfAllPairs } from './patterns/inference/singleCase';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));

const BAR = APPROVED_GAP_OUTCOME_VERDICT_V2;
const REQUEST: GapOutcomeVerdictRequest = {
  use: 'gap_outcome',
  rule: 'load_up_wellness_down',
  measure: 'energy',
  better: 'increase',
  scale: { minimum: 1, maximum: 5, wholeNumbers: true },
  baselineVariant: 'exclude_trigger',
  baselinePoints: 5,
  afterPoints: 5,
};
const ratified = (over: Partial<RatifiedGapOutcomeVerdictBar> = {}): RatifiedGapOutcomeVerdictBar => ({
  policyVersion: BAR.version,
  ratifiedByAccountId: 'account-fixture',
  ratifiedByRole: 'organization_admin',
  ratifiedAt: '2026-12-24T00:00:00.000Z',
  bar: BAR,
  citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
  ...over,
});
const setsFor = (bar: GapOutcomeVerdictBar) => [
  { bar, citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS, approvedAt: APPROVED_GAP_OUTCOME_VERDICT_V2_APPROVED_AT },
];
// TEST-ONLY: the pre-registered pick, which was NOT ratified; used to show what 0.96 refuses.
const AT_094: GapOutcomeVerdictBar = { ...BAR, version: 'fixture-0.94', mannWhitneyNap: { ...BAR.mannWhitneyNap, minimumNonoverlap: 0.94 } };

// U = 24 of 25 with no tied pair: NAP 0.96 exactly. Both tests find an effect.
const AT_FLOOR = { baseline: [3, 1, 1, 1, 1], after: [2, 4, 4, 4, 4] };
// U = 23.5: 23 better pairs, one tied, one worse. NAP 0.94; the dual criterion still finds an effect.
const TIED_094 = { baseline: [3, 1, 1, 1, 1], after: [2, 3, 4, 4, 4] };

describe('the approved v2 gap-outcome bar', () => {
  it('holds exactly the ratified values, scope and version', () => {
    expect(BAR).toEqual({
      version: 'gap-outcome-verdict-v2-2026-12-23',
      verdictTest: 'ruling_c',
      scope: REQUEST,
      mannWhitneyNap: { minimumNonoverlap: 0.96, maximumBaselineTrend: 0.9, significanceLevel: 0.05 },
      dualCriterion: { shiftSd: 0.25, alpha: 0.05, immediacyFirstPoints: 3, baselineTrendScreenMaxNap: 0.85 },
    });
  });

  it('reuses the approved v1 lesson bar for 5, 5, alpha and the dual criterion (D2), and nothing else', () => {
    const v1 = APPROVED_ATHLETE_LESSON_V1;
    expect([BAR.scope.baselinePoints, BAR.scope.afterPoints, BAR.mannWhitneyNap.significanceLevel])
      .toEqual([v1.baselinePoints, v1.afterPoints, v1.effectRule.alpha]);
    expect(BAR.dualCriterion).toEqual({
      shiftSd: v1.effectRule.shiftSd, alpha: v1.effectRule.alpha,
      immediacyFirstPoints: v1.effectRule.immediacyFirstPoints, baselineTrendScreenMaxNap: v1.baselineTrendScreenMaxNap,
    });
    // The four unresolved lesson-engine fields are not approved by this bar.
    const text = JSON.stringify(BAR);
    for (const field of ['minimumTransferContexts', 'retentionWindowDays', 'minimumRetentionObservations', 'acceptedMatchStates']) {
      expect(text).not.toContain(field);
    }
  });

  it('is deeply frozen, and the registry holds this one set', () => {
    expect(Object.isFrozen(APPROVED_GAP_OUTCOME_VERDICT_SETS)).toBe(true);
    expect(Object.isFrozen(BAR.scope.scale)).toBe(true);
    expect(Object.isFrozen(APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS[0])).toBe(true);
    expect(() => { (BAR.mannWhitneyNap as { minimumNonoverlap: number }).minimumNonoverlap = 0.94; }).toThrow(TypeError);
    expect(APPROVED_GAP_OUTCOME_VERDICT_SETS).toEqual([
      { bar: BAR, citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS, approvedAt: '2026-12-23T00:00:00.000Z' },
    ]);
  });

  it('carries its provenance as valid citations', () => {
    expect(citationsFrom(APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toEqual(APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS);
    const text = JSON.stringify(APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS);
    for (const needle of [
      'OD-2026-12-23-001', 'OD-2026-12-20-004', 'OD-2026-12-20-003', 'OD-2026-12-20-001', 'PR #2972',
      '4e3bd6a9d0388cdd26fd8057a7cffcb2040c1e85', 'cd4d81177337dd9f664b6094c1c2610fdf840291',
      '2dc3115793a3b9a34886defb05b7adc6a20aeb58', '99f554d7e27c9ef86ffbf4b2b65755748c89b65f',
      'D2 RATIFY 0.96/0.9', 'CHATGPT D2 RATIFY 0.96/0.9', '6b2c15fe-76c0-83ea-b2e0-dc62c6555af7',
      'one step stricter than the pre-registered pick 0.94', 'the plain-series 0.88/0.2 is not ratified',
    ]) expect(text).toContain(needle);
  });

  it('assertApprovedGapOutcomeVerdictBar accepts exactly the approved set, as stored JSON too', () => {
    expect(() => assertApprovedGapOutcomeVerdictBar(BAR, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).not.toThrow();
    const stored = JSON.parse(JSON.stringify(ratified()));
    expect(() => assertApprovedGapOutcomeVerdictBar(stored.bar, stored.citations)).not.toThrow();
    expect(() => assertApprovedGapOutcomeVerdictBar(AT_094, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toThrow(/OD-2026-12-23-001/);
    expect(() => assertApprovedGapOutcomeVerdictBar(BAR, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS.slice(1))).toThrow(/OD-2026-12-23-001/);
  });
});

describe('convertGapOutcomeVerdictBar: fail-closed', () => {
  it('converts a ratified, approved, in-scope bar into test C\'s two objects', () => {
    const result = convertGapOutcomeVerdictBar(ratified(), REQUEST);
    if (result.state !== 'converted') throw new Error(JSON.stringify(result));
    expect(result.policy.use).toBe('gap_outcome');
    expect(result.policy.verdictPolicy).toEqual({
      policyVersion: BAR.version, ratifiedByAccountId: 'account-fixture', ratifiedAt: '2026-12-24T00:00:00.000Z',
      minimumBaselineObservations: 5, minimumTreatmentObservations: 5,
      minimumNonoverlap: 0.96, maximumBaselineTrend: 0.9, significanceLevel: 0.05,
    });
    expect(result.policy.dualCriterionRule).toEqual({
      baselinePoints: 5, afterPoints: 5, shiftSd: 0.25, alpha: 0.05, immediacyFirstPoints: 3, baselineTrendScreenMaxNap: 0.85,
    });
    expect(convertGapOutcomeVerdictBar(JSON.parse(JSON.stringify(ratified())), REQUEST).state).toBe('converted');
  });

  it.each([null, undefined, { ...ratified(), bar: null }, { ...ratified(), bar: 'v2' }])('no ratified bar (%#) is refused', (input) => {
    expect(convertGapOutcomeVerdictBar(input as RatifiedGapOutcomeVerdictBar, REQUEST))
      .toEqual({ state: 'refused', reasons: ['NO_RATIFIED_BAR'] });
  });

  it.each([
    ['a platform owner', { ratifiedByRole: 'platform_owner' }],
    ['a coach', { ratifiedByRole: 'coach' }],
    ['no role', { ratifiedByRole: undefined as never }],
    ['no account', { ratifiedByAccountId: ' ' }],
    ['no time', { ratifiedAt: '' }],
    ['an unreadable time', { ratifiedAt: 'yesterday' }],
  ])('is refused when ratified by %s', (_name, over) => {
    expect(convertGapOutcomeVerdictBar(ratified(over), REQUEST)).toMatchObject({ reasons: ['NOT_RATIFIED_BY_ORGANIZATION_ADMIN'] });
  });

  it('is refused with no provenance, or provenance that is not the approved one', () => {
    for (const citations of [undefined, null, [], 'OD-2026-12-23-001']) {
      expect(convertGapOutcomeVerdictBar(ratified({ citations }), REQUEST)).toMatchObject({ reasons: ['PROVENANCE_MISSING'] });
    }
    const altered = APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS.map((c, i) => (i === 0 ? { ...c, note: 'other' } : c));
    expect(convertGapOutcomeVerdictBar(ratified({ citations: altered }), REQUEST)).toMatchObject({ reasons: ['NOT_APPROVED'] });
  });

  it('is refused with no approved set at all', () => {
    expect(convertGapOutcomeVerdictBarWith(ratified(), REQUEST, [])).toMatchObject({ reasons: ['NOT_APPROVED'] });
  });

  it.each([
    ['the pre-registered 0.94', AT_094],
    ['the plain-series 0.88/0.2', { ...BAR, mannWhitneyNap: { ...BAR.mannWhitneyNap, minimumNonoverlap: 0.88, maximumBaselineTrend: 0.2 } }],
    ['a looser ceiling', { ...BAR, mannWhitneyNap: { ...BAR.mannWhitneyNap, maximumBaselineTrend: 0.95 } }],
    ['another alpha', { ...BAR, mannWhitneyNap: { ...BAR.mannWhitneyNap, significanceLevel: 0.1 } }],
    ['a widened scope', { ...BAR, scope: { ...BAR.scope, rule: 'readiness_falling' } }],
    ['an extra field', { ...BAR, minimumTransferContexts: 1 }],
  ])('refuses %s: not an approved set', (_name, bar) => {
    expect(convertGapOutcomeVerdictBar(ratified({ bar }), REQUEST)).toMatchObject({ reasons: ['NOT_APPROVED'] });
  });

  it('refuses a version that is not the approved bar\'s own', () => {
    for (const policyVersion of ['gap-outcome-verdict-v1', '', 'GAP-OUTCOME-VERDICT-V2-2026-12-23']) {
      expect(convertGapOutcomeVerdictBar(ratified({ policyVersion }), REQUEST)).toMatchObject({ reasons: ['VERSION_MISMATCH'] });
    }
  });

  it.each([
    ['use', { use: 'behaviour_lesson' }],
    ['rule', { rule: 'readiness_falling' }],
    ['rule', { rule: 'load_jumped' }],
    ['measure', { measure: 'soreness' }],
    ['measure', { measure: 'readiness_score' }],
    ['better', { better: 'decrease' }],
    ['scale', { scale: { minimum: 1, maximum: 10, wholeNumbers: true } }],
    ['scale', { scale: { minimum: 1, maximum: 5, wholeNumbers: false } }],
    ['baselineVariant', { baselineVariant: 'include' }],
    ['baselinePoints', { baselinePoints: 6 }],
    ['afterPoints', { afterPoints: 10 }],
    ['phase', { phase: 'follow_up' }],
  ])('an asking outcome outside the scope (%s) cannot get this policy', (field, over) => {
    const request = { ...REQUEST, ...over } as GapOutcomeVerdictRequest;
    expect(convertGapOutcomeVerdictBar(ratified(), request)).toEqual({ state: 'refused', reasons: [`OUT_OF_SCOPE: ${field}`] });
  });

  it('a request missing a field is out of scope, not defaulted', () => {
    const rest: Record<string, unknown> = { ...REQUEST };
    delete rest.measure;
    expect(convertGapOutcomeVerdictBar(ratified(), rest as unknown as GapOutcomeVerdictRequest)).toMatchObject({ reasons: ['OUT_OF_SCOPE: measure'] });
  });

  it('refuses what the engine refuses, even in an approved set', () => {
    const broken = { ...BAR, version: 'fixture-broken', mannWhitneyNap: { ...BAR.mannWhitneyNap, minimumNonoverlap: 1 } };
    const result = convertGapOutcomeVerdictBarWith(ratified({ bar: broken, policyVersion: broken.version }), REQUEST, setsFor(broken));
    expect(result.state).toBe('refused');
    if (result.state === 'refused') expect(result.reasons[0]).toContain('ENGINE_REFUSED');
  });

  it('holds no numeric literal of its own beyond 0', () => {
    const source = readFileSync(join(__dirname, 'gapOutcomeVerdictPolicy.ts'), 'utf8')
      .split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n').replace(/'[^']*'/g, "''");
    expect((source.match(/(?<![\w.])\d+(?:\.\d+)?(?![\w])/g) ?? []).filter((n) => n !== '0')).toEqual([]);
  });
});

describe('review fixes (#2983 round 1)', () => {
  const converted = () => {
    const result = convertGapOutcomeVerdictBar(ratified(), REQUEST);
    if (result.state !== 'converted') throw new Error(JSON.stringify(result));
    return result.policy;
  };

  it('F1: a converted policy cannot be changed: it is deeply frozen', () => {
    const policy = converted();
    expect(() => { (policy.verdictPolicy as { minimumNonoverlap: number }).minimumNonoverlap = 0.94; }).toThrow(TypeError);
    expect(() => { (policy.dualCriterionRule as { alpha: number }).alpha = 0.5; }).toThrow(TypeError);
    expect(() => { (policy.scope as { rule: string }).rule = 'readiness_falling'; }).toThrow(TypeError);
    expect(policy.verdictPolicy.minimumNonoverlap).toBe(0.96);
    // The tied NAP 0.94 series stays refused after the attempt.
    const after = judgeGapOutcome(ratified(), REQUEST, TIED_094.baseline, TIED_094.after);
    expect(after).toMatchObject({ state: 'judged', assessment: { verdict: 'no_effect_detected' } });
  });

  it('F1: nothing judges by a policy object: the module has no such entry, and a policy passed as a ratification is refused', () => {
    expect(Object.keys(verdictModule)).not.toContain('assessGapOutcomeVerdict');
    const fabricated = {
      use: 'gap_outcome',
      scope: { ...REQUEST, rule: 'readiness_falling', measure: 'readiness_score' },
      verdictPolicy: { ...converted().verdictPolicy, minimumNonoverlap: 0.5 },
      dualCriterionRule: converted().dualCriterionRule,
    };
    expect(judgeGapOutcome(fabricated as never, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toMatchObject({ state: 'refused' });
    const modified = { ...converted(), verdictPolicy: { ...converted().verdictPolicy, minimumNonoverlap: 0.94 } };
    expect(judgeGapOutcome(modified as never, REQUEST, TIED_094.baseline, TIED_094.after)).toMatchObject({ state: 'refused' });
  });

  it('F1: a fabricated ratification naming another rule or measure is not approved', () => {
    for (const scopeChange of [{ rule: 'readiness_falling' }, { measure: 'readiness_score' }]) {
      const bar = { ...BAR, scope: { ...BAR.scope, ...scopeChange } };
      const request = { ...REQUEST, ...scopeChange };
      expect(judgeGapOutcome(ratified({ bar }), request, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual({ state: 'refused', reasons: ['NOT_APPROVED'] });
    }
  });

  it.each([
    ['a bare number', '1'],
    ['a date that does not exist', '2026-02-30T00:00:00.000Z'],
    ['a time that does not exist', '2026-12-24T24:00:00.000Z'],
    ['no milliseconds', '2026-12-24T00:00:00Z'],
    ['an offset, not Z', '2026-12-24T00:00:00.000+00:00'],
    ['a local time', '2026-12-24T00:00:00.000'],
    ['a date alone', '2026-12-24'],
    ['words', 'Thu, 24 Dec 2026 00:00:00 GMT'],
  ])('F2: a ratification time written as %s is refused', (_name, ratifiedAt) => {
    expect(convertGapOutcomeVerdictBar(ratified({ ratifiedAt }), REQUEST)).toEqual({
      state: 'refused', reasons: ['NOT_RATIFIED_BY_ORGANIZATION_ADMIN'],
    });
  });

  it('F2: a ratification dated before the approval is refused; at the approval it is not', () => {
    expect(convertGapOutcomeVerdictBar(ratified({ ratifiedAt: '2026-12-22T23:59:59.999Z' }), REQUEST))
      .toEqual({ state: 'refused', reasons: ['RATIFIED_BEFORE_APPROVAL'] });
    expect(convertGapOutcomeVerdictBar(ratified({ ratifiedAt: '2020-01-01T00:00:00.000Z' }), REQUEST))
      .toEqual({ state: 'refused', reasons: ['RATIFIED_BEFORE_APPROVAL'] });
    expect(convertGapOutcomeVerdictBar(ratified({ ratifiedAt: APPROVED_GAP_OUTCOME_VERDICT_V2_APPROVED_AT }), REQUEST).state).toBe('converted');
  });

  it('F3: an inherited request is out of scope on every field', () => {
    const inherited = Object.create(REQUEST) as GapOutcomeVerdictRequest;
    const result = convertGapOutcomeVerdictBar(ratified(), inherited);
    expect(result).toMatchObject({ state: 'refused' });
    if (result.state === 'refused') expect(result.reasons).toEqual(Object.keys(REQUEST).map((field) => `OUT_OF_SCOPE: ${field}`));
    const inheritedScale = { ...REQUEST, scale: Object.create(REQUEST.scale) };
    expect(convertGapOutcomeVerdictBar(ratified(), inheritedScale)).toEqual({ state: 'refused', reasons: ['OUT_OF_SCOPE: scale'] });
  });

  it('F3: an unexpected key is out of scope whatever its value, even undefined', () => {
    for (const extra of [{ phase: undefined }, { phase: null }, { phase: 'follow_up' }]) {
      const request = { ...REQUEST, ...extra } as GapOutcomeVerdictRequest;
      expect(convertGapOutcomeVerdictBar(ratified(), request)).toEqual({ state: 'refused', reasons: ['OUT_OF_SCOPE: phase'] });
    }
    const hidden = { ...REQUEST };
    Object.defineProperty(hidden, 'phase', { value: 'follow_up', enumerable: false });
    expect(convertGapOutcomeVerdictBar(ratified(), hidden)).toEqual({ state: 'refused', reasons: ['OUT_OF_SCOPE: phase'] });
    const undefinedScale = { ...REQUEST, scale: { ...REQUEST.scale, step: undefined } };
    expect(convertGapOutcomeVerdictBar(ratified(), undefinedScale)).toEqual({ state: 'refused', reasons: ['OUT_OF_SCOPE: scale'] });
  });
});

describe('the verdict under the v2 bar (ruling C)', () => {
  const judge = (series: { baseline: number[]; after: number[] }, bar = BAR) => {
    const result = judgeGapOutcomeWith(ratified({ bar, policyVersion: bar.version }), REQUEST, series.baseline, series.after, setsFor(bar));
    if (result.state !== 'judged') throw new Error(JSON.stringify(result));
    return result.assessment;
  };

  it('NAP 0.96 satisfies the floor, inclusively: both tests find an effect', () => {
    expect(nonoverlapOfAllPairs(AT_FLOOR.baseline, AT_FLOOR.after, 'increase')).toMatchObject({ nap: 0.96, improvedPairs: 24 });
    expect(judge(AT_FLOOR)).toMatchObject({ verdict: 'effect_supported', reasons: [] });
  });

  it('NAP 0.94 (a tied U = 23.5) is refused at 0.96, where 0.94 would have claimed an effect', () => {
    expect(nonoverlapOfAllPairs(TIED_094.baseline, TIED_094.after, 'increase')).toMatchObject({ nap: 0.94, improvedPairs: 23.5 });
    const v2 = judge(TIED_094);
    expect(v2?.verdict).toBe('no_effect_detected');
    expect(v2?.reasons).toEqual(['SCD_NONOVERLAP_BELOW_POLICY', 'SCD_TESTS_DISAGREE']);
    expect(v2?.dualCriterion.verdict).toBe('effect');
    expect(judge(TIED_094, AT_094)?.verdict).toBe('effect_supported');
  });

  it('exact tied Mann-Whitney parity: the conditional p equals counting all 252 splits by hand', () => {
    for (const { baseline, after } of [AT_FLOOR, TIED_094]) {
      const pooled = [...baseline, ...after];
      const observed = nonoverlapOfAllPairs(baseline, after, 'increase').improvedPairs;
      let atLeast = 0;
      let total = 0;
      const pick = (start: number, chosen: number[]): void => {
        if (chosen.length === after.length) {
          const a = chosen.map((i) => pooled[i]);
          const b = pooled.filter((_v, i) => !chosen.includes(i));
          total += 1;
          if (nonoverlapOfAllPairs(b, a, 'increase').improvedPairs >= observed) atLeast += 1;
          return;
        }
        for (let i = start; i < pooled.length; i += 1) pick(i + 1, [...chosen, i]);
      };
      pick(0, []);
      expect(total).toBe(252);
      expect(exactConditionalMannWhitneyP(baseline, after, 'increase')).toBeCloseTo(atLeast / total, 12);
    }
    expect(exactConditionalMannWhitneyP(TIED_094.baseline, TIED_094.after, 'increase')).toBeCloseTo(3 / 252, 12);
  });

  it('on the 1-5 scale at 5 v 5 the floor binds, not alpha: every NAP >= 0.96 arrangement has p <= 3/252', () => {
    const sides: number[][] = [];
    const build = (from: number, chosen: number[]): void => {
      if (chosen.length === 5) { sides.push(chosen); return; }
      for (let v = from; v <= 5; v += 1) build(v, [...chosen, v]);
    };
    build(1, []);
    expect(sides).toHaveLength(126);
    let count = 0;
    let worst = 0;
    for (const baseline of sides) {
      for (const after of sides) {
        if (nonoverlapOfAllPairs(baseline, after, 'increase').nap < BAR.mannWhitneyNap.minimumNonoverlap) continue;
        count += 1;
        worst = Math.max(worst, exactConditionalMannWhitneyP(baseline, after, 'increase'));
      }
    }
    expect(count).toBe(442);
    expect(worst).toBeCloseTo(3 / 252, 12);
    expect(worst).toBeLessThanOrEqual(BAR.mannWhitneyNap.significanceLevel);
  });

  it('|tau| above 0.9 abstains; exactly 0.9 does not', () => {
    const falling = judge({ baseline: [5, 4, 3, 2, 1], after: [5, 5, 5, 5, 5] });
    expect(falling?.verdict).toBe('baseline_unstable');
    expect(falling?.singleCase.baselineTrend).toBe(-1);
    const atCeiling = judge({ baseline: [5, 4, 3, 2, 2], after: [5, 5, 5, 5, 5] });
    expect(atCeiling?.singleCase.baselineTrend).toBeCloseTo(-0.9, 12);
    expect(atCeiling?.singleCase.baselineStable).toBe(true);
    expect(atCeiling?.verdict).toBe('no_effect_detected');
  });

  it('disagreement in either direction claims nothing', () => {
    // Same values as AT_FLOOR, baseline order reversed: the trend line now outruns the after phase.
    const cdcSaysNo = judge({ baseline: [1, 1, 1, 1, 3], after: [2, 4, 4, 4, 4] });
    expect(cdcSaysNo).toMatchObject({ verdict: 'no_effect_detected' });
    expect(cdcSaysNo?.singleCase.verdict).toBe('effect_supported');
    expect(cdcSaysNo?.reasons).toEqual(['CDC_NO_EFFECT', 'SCD_TESTS_DISAGREE']);
    expect(judge(TIED_094)?.reasons).toContain('SCD_TESTS_DISAGREE');
  });

  it.each([
    ['4 before', [3, 1, 1, 1], [2, 4, 4, 4, 4]],
    ['6 before', [1, 3, 1, 1, 1, 1], [2, 4, 4, 4, 4]],
    ['6 after', [3, 1, 1, 1, 1], [2, 4, 4, 4, 4, 4]],
    ['a 0', [3, 1, 1, 1, 0], [2, 4, 4, 4, 4]],
    ['a 6', [3, 1, 1, 1, 1], [2, 4, 4, 4, 6]],
    ['a fraction', [3, 1, 1, 1, 1], [2, 4, 4, 4, 4.5]],
    ['not a number', [3, 1, 1, 1, 1], [2, 4, 4, 4, Number.NaN]],
  ])('judges nothing outside the scope: %s', (_name, baseline, after) => {
    expect(judgeGapOutcome(ratified(), REQUEST, baseline, after)).toEqual({ state: 'refused', reasons: ['SERIES_OUT_OF_SCOPE'] });
  });
});
