// OD-2026-12-23-001: the v2 gap-outcome verdict bar and its scoped policy. Every series here is made up.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as nodeUtil from 'node:util';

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
  judgeGapOutcome,
  type GapOutcomeVerdictBar,
  type GapOutcomeVerdictRequest,
  type RatifiedGapOutcomeVerdictBar,
} from './gapOutcomeVerdictPolicy';
import { ValidationError } from './errors';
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
/**
 * TEST-ONLY: the policy module as it would load if `bar` were the approved bar.
 * Nothing in the module takes another approved set (round 2), so a fixture bar
 * goes in through a fresh module registry with a mocked approved file.
 */
const policyModuleApproving = (bar: GapOutcomeVerdictBar): typeof verdictModule => {
  let loaded: typeof verdictModule | undefined;
  jest.isolateModules(() => {
    jest.doMock('./gapOutcomeVerdictApprovedV2', () => ({
      ...jest.requireActual('./gapOutcomeVerdictApprovedV2'),
      APPROVED_GAP_OUTCOME_VERDICT_V2: bar,
    }));
    loaded = jest.requireActual<typeof verdictModule>('./gapOutcomeVerdictPolicy');
  });
  jest.dontMock('./gapOutcomeVerdictApprovedV2');
  if (!loaded) throw new Error('module not loaded');
  return loaded;
};
/** The policy module as it would load with util.types replaced (fail-closed and detection-miss runtimes). */
const policyModuleWithTypes = (types: Partial<typeof nodeUtil.types>): typeof verdictModule => {
  let loaded: typeof verdictModule | undefined;
  jest.isolateModules(() => {
    jest.doMock('node:util', () => ({ ...jest.requireActual<typeof nodeUtil>('node:util'), types }));
    loaded = jest.requireActual<typeof verdictModule>('./gapOutcomeVerdictPolicy');
  });
  jest.dontMock('node:util');
  if (!loaded) throw new Error('module not loaded');
  return loaded;
};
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
      { bar: BAR, citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS, approvedAt: '2026-12-23T18:53:00.000Z' },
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
    ['no role', { ratifiedByRole: null as never }],
    ['no account', { ratifiedByAccountId: ' ' }],
    ['no time', { ratifiedAt: '' }],
    ['an unreadable time', { ratifiedAt: 'yesterday' }],
  ])('is refused when ratified by %s', (_name, over) => {
    expect(convertGapOutcomeVerdictBar(ratified(over), REQUEST)).toMatchObject({ reasons: ['NOT_RATIFIED_BY_ORGANIZATION_ADMIN'] });
  });

  it('is refused with no provenance, or provenance that is not the approved one', () => {
    for (const citations of [null, [], 'OD-2026-12-23-001']) {
      expect(convertGapOutcomeVerdictBar(ratified({ citations }), REQUEST)).toMatchObject({ reasons: ['PROVENANCE_MISSING'] });
    }
    const altered = APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS.map((c, i) => (i === 0 ? { ...c, note: 'other' } : c));
    expect(convertGapOutcomeVerdictBar(ratified({ citations: altered }), REQUEST)).toMatchObject({ reasons: ['NOT_APPROVED'] });
  });

  it('takes no approved set from a caller: an extra argument is ignored', () => {
    const fake = { ...BAR, version: 'fixture-0.6', mannWhitneyNap: { ...BAR.mannWhitneyNap, minimumNonoverlap: 0.6 } };
    const sets = [{ bar: fake, citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS, approvedAt: '2020-01-01T00:00:00.000Z' }];
    const call = <T>(fn: T) => fn as unknown as (...args: unknown[]) => unknown;
    expect(() => call(assertApprovedGapOutcomeVerdictBar)(fake, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS, sets)).toThrow(/OD-2026-12-23-001/);
    const record = ratified({ bar: fake, policyVersion: fake.version });
    expect(call(convertGapOutcomeVerdictBar)(record, REQUEST, sets)).toEqual({ state: 'refused', reasons: ['NOT_APPROVED'] });
    expect(call(judgeGapOutcome)(record, REQUEST, TIED_094.baseline, TIED_094.after, sets)).toEqual({ state: 'refused', reasons: ['NOT_APPROVED'] });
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
    const result = policyModuleApproving(broken).convertGapOutcomeVerdictBar(ratified({ bar: broken, policyVersion: broken.version }), REQUEST);
    expect(result.state).toBe('refused');
    if (result.state === 'refused') expect(result.reasons[0]).toContain('ENGINE_REFUSED');
  });

  it('holds no numeric literal of its own beyond 0, except the structural depth cap and node budget', () => {
    const raw = readFileSync(join(__dirname, 'gapOutcomeVerdictPolicy.ts'), 'utf8');
    // The two structural numbers (round 4 F8, round 5 F10), not thresholds: real data is 3 objects deep, under 100 values.
    expect(raw.match(/^const MAX_DATA_DEPTH = (\d+);$/m)?.[1]).toBe('8');
    expect(raw.match(/^const MAX_DATA_NODES = (\d+);$/m)?.[1]).toBe('1000');
    const source = raw.replace(/^const MAX_DATA_(DEPTH|NODES) = \d+;$/gm, '')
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
    expect(Object.keys(verdictModule).sort()).toEqual([
      'APPROVED_GAP_OUTCOME_VERDICT_SETS', 'assertApprovedGapOutcomeVerdictBar', 'convertGapOutcomeVerdictBar', 'isPlainJsonData', 'judgeGapOutcome',
    ]);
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
    for (const ratifiedAt of ['2026-12-23T18:52:59.999Z', '2026-12-23T00:00:00.000Z', '2026-12-22T23:59:59.999Z']) {
      expect(convertGapOutcomeVerdictBar(ratified({ ratifiedAt }), REQUEST)).toEqual({ state: 'refused', reasons: ['RATIFIED_BEFORE_APPROVAL'] });
    }
    expect(convertGapOutcomeVerdictBar(ratified({ ratifiedAt: '2026-12-23T18:53:00.000Z' }), REQUEST).state).toBe('converted');
    expect(convertGapOutcomeVerdictBar(ratified({ ratifiedAt: '2020-01-01T00:00:00.000Z' }), REQUEST))
      .toEqual({ state: 'refused', reasons: ['RATIFIED_BEFORE_APPROVAL'] });
    expect(convertGapOutcomeVerdictBar(ratified({ ratifiedAt: APPROVED_GAP_OUTCOME_VERDICT_V2_APPROVED_AT }), REQUEST).state).toBe('converted');
  });

  it('F3: an inherited request, or one with an inherited scale, is refused (round 5: by the JSON gate)', () => {
    const inherited = Object.create(REQUEST) as GapOutcomeVerdictRequest;
    expect(convertGapOutcomeVerdictBar(ratified(), inherited)).toEqual({ state: 'refused', reasons: ['OUT_OF_SCOPE: request'] });
    const inheritedScale = { ...REQUEST, scale: Object.create(REQUEST.scale) };
    expect(convertGapOutcomeVerdictBar(ratified(), inheritedScale)).toEqual({ state: 'refused', reasons: ['OUT_OF_SCOPE: request'] });
  });

  it('F3: an unexpected key is out of scope whatever its value; an undefined or hidden one is refused by the JSON gate', () => {
    for (const extra of [{ phase: null }, { phase: 'follow_up' }]) {
      const request = { ...REQUEST, ...extra } as GapOutcomeVerdictRequest;
      expect(convertGapOutcomeVerdictBar(ratified(), request)).toEqual({ state: 'refused', reasons: ['OUT_OF_SCOPE: phase'] });
    }
    const hidden = { ...REQUEST };
    Object.defineProperty(hidden, 'phase', { value: 'follow_up', enumerable: false });
    const undefinedScale = { ...REQUEST, scale: { ...REQUEST.scale, step: undefined } };
    for (const request of [{ ...REQUEST, phase: undefined }, hidden, undefinedScale]) {
      expect(convertGapOutcomeVerdictBar(ratified(), request)).toEqual({ state: 'refused', reasons: ['OUT_OF_SCOPE: request'] });
    }
  });
});

describe('review fixes (#2983 round 2)', () => {
  const unfrozen = (value: unknown, path = '$'): string[] => {
    if (!value || typeof value !== 'object') return [];
    return [
      ...(Object.isFrozen(value) ? [] : [path]),
      ...Object.entries(value).flatMap(([key, inner]) => unfrozen(inner, `${path}.${key}`)),
    ];
  };

  it('F1: the approved values are deeply frozen where declared: the approved module loaded alone', () => {
    let alone: Record<string, unknown> = {};
    jest.isolateModules(() => { alone = jest.requireActual('./gapOutcomeVerdictApprovedV2'); });
    expect(alone.APPROVED_GAP_OUTCOME_VERDICT_V2).not.toBe(BAR);
    expect(alone.APPROVED_GAP_OUTCOME_VERDICT_V2).toEqual(BAR);
    expect(unfrozen(alone.APPROVED_GAP_OUTCOME_VERDICT_V2)).toEqual([]);
    expect(unfrozen(alone.APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toEqual([]);
    expect(unfrozen(APPROVED_GAP_OUTCOME_VERDICT_SETS)).toEqual([]);
  });

  it('F2: the approval instant is the evidenced 18:53Z, not an assumed midnight', () => {
    expect(APPROVED_GAP_OUTCOME_VERDICT_V2_APPROVED_AT).toBe('2026-12-23T18:53:00.000Z');
    expect(convertGapOutcomeVerdictBar(ratified({ ratifiedAt: '2026-12-23T18:52:59.999Z' }), REQUEST))
      .toEqual({ state: 'refused', reasons: ['RATIFIED_BEFORE_APPROVAL'] });
    expect(convertGapOutcomeVerdictBar(ratified({ ratifiedAt: '2026-12-23T18:53:00.000Z' }), REQUEST).state).toBe('converted');
  });

  it('F3: a hidden, symbol, getter or extra inherited key on scale is refused (round 5: by the JSON gate); a null-prototype scale converts', () => {
    const hiddenScale = { ...REQUEST.scale };
    Object.defineProperty(hiddenScale, 'step', { value: 1, enumerable: false });
    const symbolScale = { ...REQUEST.scale, [Symbol('step')]: 1 };
    const getterScale = { ...REQUEST.scale };
    Object.defineProperty(getterScale, 'minimum', { get: () => 1, enumerable: true });
    const quietScale = { ...REQUEST.scale };
    Object.defineProperty(quietScale, 'minimum', { value: 1, enumerable: false });
    const inheritsExtra = Object.assign(Object.create({ step: 1 }), REQUEST.scale);
    const bare = Object.assign(Object.create(null), REQUEST.scale);
    for (const scale of [hiddenScale, symbolScale, getterScale, quietScale, inheritsExtra]) {
      expect(convertGapOutcomeVerdictBar(ratified(), { ...REQUEST, scale })).toEqual({ state: 'refused', reasons: ['OUT_OF_SCOPE: request'] });
    }
    expect(convertGapOutcomeVerdictBar(ratified(), { ...REQUEST, scale: bare }).state).toBe('converted');
    expect(convertGapOutcomeVerdictBar(ratified(), { ...REQUEST, scale: { ...REQUEST.scale } }).state).toBe('converted');
  });

  it('F3: a request with every own field plus extra inherited ones, a symbol key, a getter or a hidden field is refused; a null-prototype one converts', () => {
    const inheritsExtra = Object.assign(Object.create({ phase: 'follow_up' }), REQUEST) as GapOutcomeVerdictRequest;
    const symbolKey = { ...REQUEST, [Symbol('phase')]: 'follow_up' };
    const getterRule = { ...REQUEST };
    Object.defineProperty(getterRule, 'rule', { get: () => 'load_up_wellness_down', enumerable: true });
    const quietRule = { ...REQUEST };
    Object.defineProperty(quietRule, 'rule', { value: 'load_up_wellness_down', enumerable: false });
    for (const request of [inheritsExtra, symbolKey, getterRule, quietRule]) {
      expect(convertGapOutcomeVerdictBar(ratified(), request)).toEqual({ state: 'refused', reasons: ['OUT_OF_SCOPE: request'] });
    }
    // Round 5: a null-prototype record is JSON-compatible data with the same own fields.
    const bare = Object.assign(Object.create(null), REQUEST) as GapOutcomeVerdictRequest;
    expect(convertGapOutcomeVerdictBar(ratified(), bare).state).toBe('converted');
  });

  it('N1: a getter-based ratification cannot forge the version or date: it is refused and the getter never runs', () => {
    let reads = 0;
    const forgedVersion = { ...ratified() };
    Object.defineProperty(forgedVersion, 'policyVersion', {
      get: () => { reads += 1; return reads === 1 ? BAR.version : 'forged-version'; }, enumerable: true,
    });
    const forgedDate = { ...ratified() };
    Object.defineProperty(forgedDate, 'ratifiedAt', {
      get: () => { reads += 1; return reads === 1 ? '2026-12-24T00:00:00.000Z' : '2020-01-01T00:00:00.000Z'; }, enumerable: true,
    });
    for (const record of [forgedVersion, forgedDate]) {
      expect(convertGapOutcomeVerdictBar(record, REQUEST)).toEqual({ state: 'refused', reasons: ['RATIFICATION_NOT_PLAIN_DATA'] });
      expect(judgeGapOutcome(record, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after))
        .toEqual({ state: 'refused', reasons: ['RATIFICATION_NOT_PLAIN_DATA'] });
    }
    expect(reads).toBe(0);
  });

  it('N1: only plain data is a ratification: a Date, a hidden or symbol key, or a cycle is refused; a JSON round trip converts', () => {
    const hidden = { ...ratified() };
    Object.defineProperty(hidden, 'note', { value: 'x', enumerable: false });
    const cyclic: Record<string, unknown> = { ...ratified() };
    cyclic.self = cyclic;
    for (const record of [
      ratified({ ratifiedAt: new Date('2026-12-24T00:00:00.000Z') as unknown as string }),
      hidden,
      { ...ratified(), [Symbol('note')]: 'x' },
      cyclic,
      ratified({ bar: Object.assign(Object.create({ extra: 1 }), BAR) }),
    ]) {
      expect(convertGapOutcomeVerdictBar(record as RatifiedGapOutcomeVerdictBar, REQUEST))
        .toEqual({ state: 'refused', reasons: ['RATIFICATION_NOT_PLAIN_DATA'] });
    }
    expect(convertGapOutcomeVerdictBar(JSON.parse(JSON.stringify(ratified())), REQUEST).state).toBe('converted');
  });

  it('N1: a series is read once: an accessor element is refused, and a proxy cannot pass 1-5 then be judged as 99 (round 4: it is not read at all)', () => {
    let reads = 0;
    const accessor = [...AT_FLOOR.baseline];
    Object.defineProperty(accessor, 0, { get: () => { reads += 1; return reads === 1 ? 3 : 99; }, enumerable: true, configurable: true });
    expect(judgeGapOutcome(ratified(), REQUEST, accessor, AT_FLOOR.after)).toEqual({ state: 'refused', reasons: ['SERIES_OUT_OF_SCOPE'] });
    expect(reads).toBe(0);
    const withExtraKey = Object.assign([...AT_FLOOR.baseline], { note: 1 });
    expect(judgeGapOutcome(ratified(), REQUEST, withExtraKey, AT_FLOOR.after)).toEqual({ state: 'refused', reasons: ['SERIES_OUT_OF_SCOPE'] });

    const counts = new Map<PropertyKey, number>();
    const fickle = (values: number[]) => new Proxy([...values], {
      getOwnPropertyDescriptor(target, key) {
        const property = Reflect.getOwnPropertyDescriptor(target, key);
        if (key === 'length' || !property) return property;
        const seen = (counts.get(key) ?? 0) + 1;
        counts.set(key, seen);
        return seen === 1 ? property : { ...property, value: 99 };
      },
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          const seen = (counts.get(key) ?? 0) + 1;
          counts.set(key, seen);
          if (seen > 1) return 99;
        }
        return Reflect.get(target, key, receiver);
      },
    });
    // Round 4 (F7): a proxy is refused before any reflection, so no element is read at all.
    expect(judgeGapOutcome(ratified(), REQUEST, fickle(AT_FLOOR.baseline), AT_FLOOR.after)).toEqual({ state: 'refused', reasons: ['SERIES_OUT_OF_SCOPE'] });
    expect(counts.size).toBe(0);
  });
});

describe('review fixes (#2983 round 3)', () => {
  const NOT_PLAIN = { state: 'refused', reasons: ['RATIFICATION_NOT_PLAIN_DATA'] };
  const SERIES_REFUSED = { state: 'refused', reasons: ['SERIES_OUT_OF_SCOPE'] };
  // A stored row as JSON: JSON.parse makes "__proto__" an own key, as a database or API value would.
  const fromJson = (text: string) => JSON.parse(text) as RatifiedGapOutcomeVerdictBar;

  it('F4: a record whose ratifier comes only through an own __proto__ is refused', () => {
    const { ratifiedByAccountId, ratifiedByRole, ratifiedAt, ...rest } = ratified();
    const smuggled = fromJson(
      JSON.stringify(rest).replace(/}$/, `,"__proto__":${JSON.stringify({ ratifiedByAccountId, ratifiedByRole, ratifiedAt })}}`),
    );
    expect(Object.hasOwn(smuggled, '__proto__')).toBe(true);
    expect(Object.hasOwn(smuggled, 'ratifiedByRole')).toBe(false);
    expect(convertGapOutcomeVerdictBar(smuggled, REQUEST)).toEqual(NOT_PLAIN);
    expect(judgeGapOutcome(smuggled, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(NOT_PLAIN);
  });

  it('F4: a nested __proto__ holding a primitive is refused, not dropped', () => {
    const text = JSON.stringify(ratified()).replace('"rule":"load_up_wellness_down"', '"rule":"load_up_wellness_down","__proto__":1');
    expect(text).toContain('"__proto__":1');
    expect(convertGapOutcomeVerdictBar(fromJson(text), REQUEST)).toEqual(NOT_PLAIN);
    expect(judgeGapOutcome(fromJson(text), REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(NOT_PLAIN);
  });

  it.each(['constructor', 'prototype', '__proto__'])('F4: an own %s key is refused at the top and at any depth', (key) => {
    const top = JSON.stringify(ratified()).replace(/^{/, `{"${key}":{"x":1},`);
    expect(convertGapOutcomeVerdictBar(fromJson(top), REQUEST)).toEqual(NOT_PLAIN);
    const inCitation = JSON.stringify(ratified()).replace('"citations":[{', `"citations":[{"${key}":"x",`);
    expect(inCitation).toContain(`"${key}":"x"`);
    expect(convertGapOutcomeVerdictBar(fromJson(inCitation), REQUEST)).toEqual(NOT_PLAIN);
  });

  it('F4: every ratification field must be the record\'s own property', () => {
    expect(convertGapOutcomeVerdictBar(fromJson(JSON.stringify(ratified())), REQUEST).state).toBe('converted');
    const without = (...fields: (keyof RatifiedGapOutcomeVerdictBar)[]) => {
      const record: Record<string, unknown> = { ...ratified() };
      for (const field of fields) delete record[field];
      return record as unknown as RatifiedGapOutcomeVerdictBar;
    };
    expect(convertGapOutcomeVerdictBar(without('ratifiedByAccountId', 'ratifiedByRole'), REQUEST)).toEqual({
      state: 'refused', reasons: ['RATIFICATION_FIELD_MISSING: ratifiedByAccountId', 'RATIFICATION_FIELD_MISSING: ratifiedByRole'],
    });
    expect(convertGapOutcomeVerdictBar(without('policyVersion', 'citations'), REQUEST)).toEqual({
      state: 'refused', reasons: ['RATIFICATION_FIELD_MISSING: policyVersion', 'RATIFICATION_FIELD_MISSING: citations'],
    });
    const bare = Object.assign(Object.create(null), ratified()) as RatifiedGapOutcomeVerdictBar;
    expect(convertGapOutcomeVerdictBar(bare, REQUEST).state).toBe('converted');
  });

  it.each(['baseline', 'after'] as const)('F5: a %s with six elements and a trailing hole is refused', (phase) => {
    const six = [...AT_FLOOR[phase]];
    six.length = 6;
    expect(Object.keys(six)).toHaveLength(5);
    const series = { ...AT_FLOOR, [phase]: six };
    expect(judgeGapOutcome(ratified(), REQUEST, series.baseline, series.after)).toEqual(SERIES_REFUSED);
  });

  it.each(['baseline', 'after'] as const)('F5: a %s carrying the key 4294967295 is refused, with or without a hole', (phase) => {
    const extra = Object.assign([...AT_FLOOR[phase]], { 4294967295: 1 });
    expect(extra).toHaveLength(5);
    const holed = Object.assign([...AT_FLOOR[phase]], { 4294967295: 1 });
    delete holed[1];
    for (const values of [extra, holed]) {
      const series = { ...AT_FLOOR, [phase]: values };
      expect(judgeGapOutcome(ratified(), REQUEST, series.baseline, series.after)).toEqual(SERIES_REFUSED);
    }
  });

  it('F5: a citations list with a hole and the key 4294967295 in its place is not plain data', () => {
    const citations: unknown[] = [...APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS];
    const moved = citations[1];
    delete citations[1];
    Object.assign(citations, { 4294967295: moved });
    expect(Object.keys(citations)).toHaveLength(APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS.length);
    expect(convertGapOutcomeVerdictBar(ratified({ citations }), REQUEST)).toEqual(NOT_PLAIN);
  });

  it('F6: the exported approval check refuses a hidden, symbol, getter or quiet field anywhere in the bar or citations', () => {
    const clone = () => JSON.parse(JSON.stringify({ bar: BAR, citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS })) as {
      bar: Record<string, Record<string, unknown>>; citations: Record<string, unknown>[];
    };
    const approved = (value: ReturnType<typeof clone>) => () => assertApprovedGapOutcomeVerdictBar(value.bar, value.citations);
    expect(approved(clone())).not.toThrow();
    const bare = clone();
    expect(approved({ bar: Object.assign(Object.create(null), bare.bar), citations: bare.citations })).not.toThrow();

    const hiddenInScope = clone();
    Object.defineProperty(hiddenInScope.bar.scope, 'phase', { value: 'follow_up', enumerable: false });
    const hiddenInCitation = clone();
    Object.defineProperty(hiddenInCitation.citations[0], 'url', { value: 'x', enumerable: false });
    const symbolInNap = clone();
    Object.assign(symbolInNap.bar.mannWhitneyNap, { [Symbol('floor')]: 0.94 });
    const getterFloor = clone();
    Object.defineProperty(getterFloor.bar.mannWhitneyNap, 'minimumNonoverlap', { get: () => 0.96, enumerable: true });
    const quietFloor = clone();
    Object.defineProperty(quietFloor.bar.mannWhitneyNap, 'minimumNonoverlap', { value: 0.96, enumerable: false });
    for (const value of [hiddenInScope, hiddenInCitation, symbolInNap, getterFloor, quietFloor]) {
      expect(approved(value)).toThrow(/OD-2026-12-23-001/);
    }
  });
});

describe('review fixes (#2983 round 4)', () => {
  const NOT_PLAIN = { state: 'refused', reasons: ['RATIFICATION_NOT_PLAIN_DATA'] };
  const SERIES_REFUSED = { state: 'refused', reasons: ['SERIES_OUT_OF_SCOPE'] };
  const REQUEST_REFUSED = { state: 'refused', reasons: ['OUT_OF_SCOPE: request'] };
  /** A Proxy whose reflection shows `shown` while ordinary reads see `target`. */
  const lying = <T extends object>(target: T, shown: object): T => new Proxy(target, {
    getOwnPropertyDescriptor(real, key) {
      const shownProperty = Reflect.getOwnPropertyDescriptor(shown, key);
      const realProperty = Reflect.getOwnPropertyDescriptor(real, key);
      if (!shownProperty) return realProperty;
      return { ...shownProperty, writable: true, configurable: realProperty ? realProperty.configurable : true };
    },
    ownKeys: () => Reflect.ownKeys(shown),
  });
  const revoked = (): object => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    return proxy;
  };
  const throwing = (): object => new Proxy({}, {
    getPrototypeOf() { throw new Error('trap'); },
    ownKeys() { throw new Error('trap'); },
    getOwnPropertyDescriptor() { throw new Error('trap'); },
  });
  const nested = (levels: number): Record<string, unknown> => {
    let value: Record<string, unknown> = {};
    for (let level = 1; level < levels; level += 1) value = { inner: value };
    return value;
  };

  it('F7 (1): a role that reflection shows as organization_admin but reads as coach is refused', () => {
    const record = lying({ ...ratified(), ratifiedByRole: 'coach' }, ratified());
    expect(record.ratifiedByRole).toBe('coach');
    expect(Object.getOwnPropertyDescriptor(record, 'ratifiedByRole')?.value).toBe('organization_admin');
    expect(convertGapOutcomeVerdictBar(record, REQUEST)).toEqual(NOT_PLAIN);
    expect(judgeGapOutcome(record, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(NOT_PLAIN);
  });

  it.each(['baseline', 'after'] as const)('F7 (2): a sparse six-element %s whose proxy reports length 5 is refused', (phase) => {
    const six = [...AT_FLOOR[phase]];
    six.length = 6;
    const shown = lying(six, [...AT_FLOOR[phase]]);
    expect(shown.length).toBe(6);
    expect(Object.getOwnPropertyDescriptor(shown, 'length')?.value).toBe(5);
    const series = { ...AT_FLOOR, [phase]: shown };
    expect(judgeGapOutcome(ratified(), REQUEST, series.baseline, series.after)).toEqual(SERIES_REFUSED);
  });

  it('F7 (3): the exported check refuses a proxied bar that holds NAP 0.94 and measure sleep', () => {
    const real = { ...BAR, scope: { ...BAR.scope, measure: 'sleep' }, mannWhitneyNap: { ...BAR.mannWhitneyNap, minimumNonoverlap: 0.94 } };
    const bar = lying(real, BAR);
    expect(bar.mannWhitneyNap.minimumNonoverlap).toBe(0.94);
    expect(bar.scope.measure).toBe('sleep');
    expect(() => assertApprovedGapOutcomeVerdictBar(bar, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toThrow(ValidationError);
    expect(convertGapOutcomeVerdictBar(ratified({ bar }), REQUEST)).toEqual(NOT_PLAIN);
    const proxiedCitations = lying([...APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS], APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS);
    expect(() => assertApprovedGapOutcomeVerdictBar(BAR, proxiedCitations)).toThrow(ValidationError);
    const proxiedScope = { ...BAR, scope: new Proxy({ ...BAR.scope }, {}) };
    expect(() => assertApprovedGapOutcomeVerdictBar(proxiedScope, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toThrow(ValidationError);
  });

  it('F7 (4): a proxied request naming a behaviour lesson does not pass the Rule 7 scope check', () => {
    const request = lying({ ...REQUEST, use: 'behaviour_lesson' as const }, REQUEST);
    expect(request.use).toBe('behaviour_lesson');
    expect(convertGapOutcomeVerdictBar(ratified(), request)).toEqual(REQUEST_REFUSED);
    expect(judgeGapOutcome(ratified(), request, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(REQUEST_REFUSED);
    const proxiedScale = { ...REQUEST, scale: new Proxy({ ...REQUEST.scale }, {}) };
    expect(convertGapOutcomeVerdictBar(ratified(), proxiedScale)).toEqual(REQUEST_REFUSED);
  });

  it('F7: a proxy at any depth of the record or a series is refused, even a transparent one', () => {
    expect(convertGapOutcomeVerdictBar(new Proxy(ratified(), {}), REQUEST)).toEqual(NOT_PLAIN);
    const citations = [new Proxy({ ...APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS[0] }, {}), ...APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS.slice(1)];
    expect(convertGapOutcomeVerdictBar(ratified({ citations }), REQUEST)).toEqual(NOT_PLAIN);
    expect(convertGapOutcomeVerdictBar(ratified({ bar: { ...BAR, scope: new Proxy({ ...BAR.scope }, {}) } }), REQUEST)).toEqual(NOT_PLAIN);
    expect(judgeGapOutcome(ratified(), REQUEST, new Proxy([...AT_FLOOR.baseline], {}), AT_FLOOR.after)).toEqual(SERIES_REFUSED);
  });

  it('F8: a revoked proxy or a throwing trap is a structured refusal, and the exported check throws ValidationError', () => {
    for (const hostile of [revoked, throwing]) {
      expect(convertGapOutcomeVerdictBar(hostile() as RatifiedGapOutcomeVerdictBar, REQUEST)).toEqual(NOT_PLAIN);
      expect(judgeGapOutcome(hostile() as RatifiedGapOutcomeVerdictBar, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(NOT_PLAIN);
      expect(judgeGapOutcome(ratified(), REQUEST, hostile() as number[], AT_FLOOR.after)).toEqual(SERIES_REFUSED);
      expect(convertGapOutcomeVerdictBar(ratified(), hostile() as GapOutcomeVerdictRequest)).toEqual(REQUEST_REFUSED);
      expect(() => assertApprovedGapOutcomeVerdictBar(hostile(), APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toThrow(ValidationError);
      expect(() => assertApprovedGapOutcomeVerdictBar(BAR, hostile())).toThrow(ValidationError);
    }
  });

  it('F8: nesting is capped at 8 objects below the record: 8 converts, 9 and 20,000 are refused', () => {
    expect(convertGapOutcomeVerdictBar({ ...ratified(), note: nested(8) } as RatifiedGapOutcomeVerdictBar, REQUEST).state).toBe('converted');
    for (const levels of [9, 20_000]) {
      const record = { ...ratified(), note: nested(levels) } as RatifiedGapOutcomeVerdictBar;
      expect(convertGapOutcomeVerdictBar(record, REQUEST)).toEqual(NOT_PLAIN);
      expect(judgeGapOutcome(record, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(NOT_PLAIN);
    }
    const deepScope = { ...BAR, scope: { ...BAR.scope, note: nested(20_000) } };
    expect(() => assertApprovedGapOutcomeVerdictBar(deepScope, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toThrow(ValidationError);
    expect(convertGapOutcomeVerdictBar(ratified(), { ...REQUEST, scale: { ...REQUEST.scale, note: nested(20_000) } } as GapOutcomeVerdictRequest))
      .toEqual(REQUEST_REFUSED);
  });

  it('F8: if proxy detection missed, a revoked proxy, a throwing trap or deep nesting is still a refusal, never a throw', () => {
    const missed = policyModuleWithTypes({ ...nodeUtil.types, isProxy: () => false });
    // The miss is real in this module: a transparent proxy record gets through detection.
    expect(missed.convertGapOutcomeVerdictBar(new Proxy(ratified(), {}), REQUEST).state).toBe('converted');
    for (const hostile of [revoked, throwing]) {
      expect(missed.convertGapOutcomeVerdictBar(hostile() as RatifiedGapOutcomeVerdictBar, REQUEST)).toEqual(NOT_PLAIN);
      expect(missed.judgeGapOutcome(ratified(), REQUEST, hostile() as number[], AT_FLOOR.after)).toEqual(SERIES_REFUSED);
      expect(missed.convertGapOutcomeVerdictBar(ratified(), hostile() as GapOutcomeVerdictRequest)).toEqual(REQUEST_REFUSED);
      expect(() => missed.assertApprovedGapOutcomeVerdictBar(hostile(), APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toThrow(/OD-2026-12-23-001/);
    }
    // Round 5 F11: deep nesting too, under the same miss.
    for (const levels of [9, 20_000]) {
      const record = { ...ratified(), note: nested(levels) } as RatifiedGapOutcomeVerdictBar;
      expect(missed.convertGapOutcomeVerdictBar(record, REQUEST)).toEqual(NOT_PLAIN);
      expect(missed.judgeGapOutcome(record, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(NOT_PLAIN);
    }
    expect(missed.convertGapOutcomeVerdictBar(ratified(), REQUEST).state).toBe('converted');
  });

  it('F7: where util.types lacks isProxy or any other predicate the gate uses, nothing passes (fail closed)', () => {
    const withoutOne: Partial<typeof nodeUtil.types> = { ...nodeUtil.types };
    delete withoutOne.isDataView;
    for (const blind of [policyModuleWithTypes({}), policyModuleWithTypes(withoutOne)]) {
      expect(blind.convertGapOutcomeVerdictBar(ratified(), REQUEST)).toEqual(NOT_PLAIN);
      expect(blind.judgeGapOutcome(ratified(), REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(NOT_PLAIN);
      expect(() => blind.assertApprovedGapOutcomeVerdictBar(BAR, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toThrow(/OD-2026-12-23-001/);
    }
  });
});

describe('review fixes (#2983 round 5): one JSON gate for every entry point', () => {
  const NOT_PLAIN = { state: 'refused', reasons: ['RATIFICATION_NOT_PLAIN_DATA'] };
  const SERIES_REFUSED = { state: 'refused', reasons: ['SERIES_OUT_OF_SCOPE'] };
  const REQUEST_REFUSED = { state: 'refused', reasons: ['OUT_OF_SCOPE: request'] };
  /** An exotic object dressed as `data`: prototype Object.prototype and the same own fields. */
  const disguised = (exotic: object, data: object): object => Object.assign(Object.setPrototypeOf(exotic, Object.prototype) as object, data);
  const numbers = (count: number): number[] => Array.from({ length: count }, () => 0);
  /** ChatGPT's F10 bomb: 8 objects, each level's 12 keys all naming the next: 84 references, 39 million paths. */
  const bomb = (): Record<string, unknown> => {
    let level: Record<string, unknown> = {};
    for (let made = 1; made < 8; made += 1) {
      const next = level;
      level = Object.fromEntries(Array.from({ length: 12 }, (_, key) => [`k${key}`, next]));
    }
    return level;
  };

  it.each([
    ['a boxed Boolean (the F9 repro)', () => Object(true) as object],
    ['a boxed Number', () => Object(1) as object],
    ['a Date', () => new Date(0)],
    ['a Map', () => new Map()],
    ['a zero-length typed array', () => new Uint8Array(0)],
    ['a generator object', () => (function* generate() { yield 0; })()],
  ])('F9: %s with a reassigned prototype is refused by the copy, the exported check and the scope check', (_name, make) => {
    const scale = disguised(make(), BAR.scope.scale);
    expect(Object.getPrototypeOf(scale)).toBe(Object.prototype);
    expect({ ...scale }).toEqual(BAR.scope.scale);
    const bar = { ...BAR, scope: { ...BAR.scope, scale } };
    expect(convertGapOutcomeVerdictBar(ratified({ bar }), REQUEST)).toEqual(NOT_PLAIN);
    expect(judgeGapOutcome(ratified({ bar }), REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(NOT_PLAIN);
    expect(() => assertApprovedGapOutcomeVerdictBar(bar, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toThrow(ValidationError);
    const request = { ...REQUEST, scale: disguised(make(), REQUEST.scale) } as GapOutcomeVerdictRequest;
    expect(convertGapOutcomeVerdictBar(ratified(), request)).toEqual(REQUEST_REFUSED);
    expect(judgeGapOutcome(ratified(), request, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(REQUEST_REFUSED);
  });

  it('only JSON values: undefined, NaN, Infinity, a function, a bigint or a symbol anywhere is refused', () => {
    for (const note of [undefined, Number.NaN, Number.POSITIVE_INFINITY, () => 1, BigInt(1), Symbol('note')]) {
      expect(convertGapOutcomeVerdictBar({ ...ratified(), note } as RatifiedGapOutcomeVerdictBar, REQUEST)).toEqual(NOT_PLAIN);
      expect(convertGapOutcomeVerdictBar(ratified(), { ...REQUEST, note } as GapOutcomeVerdictRequest)).toEqual(REQUEST_REFUSED);
    }
    expect(convertGapOutcomeVerdictBar(ratified({ ratifiedByRole: undefined as never }), REQUEST)).toEqual(NOT_PLAIN);
    expect(convertGapOutcomeVerdictBar(ratified({ citations: undefined }), REQUEST)).toEqual(NOT_PLAIN);
    expect(judgeGapOutcome(ratified(), REQUEST, [Number.NaN, 1, 1, 1, 1], AT_FLOOR.after)).toEqual(SERIES_REFUSED);
  });

  it('F10: the shared-reference bomb is refused at its first repeat, on every path, inside a 2-second bound (round 6 L1)', () => {
    const started = performance.now();
    expect(convertGapOutcomeVerdictBar({ ...ratified(), note: bomb() } as RatifiedGapOutcomeVerdictBar, REQUEST)).toEqual(NOT_PLAIN);
    expect(judgeGapOutcome({ ...ratified(), note: bomb() } as RatifiedGapOutcomeVerdictBar, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(NOT_PLAIN);
    expect(() => assertApprovedGapOutcomeVerdictBar({ ...BAR, note: bomb() }, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toThrow(ValidationError);
    expect(convertGapOutcomeVerdictBar(ratified(), { ...REQUEST, note: bomb() } as GapOutcomeVerdictRequest)).toEqual(REQUEST_REFUSED);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('F10: a repeated object is refused anywhere, not only on its own path, even where its data would pass', () => {
    const twice = { ...ratified(), alsoBar: BAR } as RatifiedGapOutcomeVerdictBar;
    expect(convertGapOutcomeVerdictBar(twice, REQUEST)).toEqual(NOT_PLAIN);
    expect(judgeGapOutcome(twice, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(NOT_PLAIN);
    const shared = { note: 'x' };
    expect(convertGapOutcomeVerdictBar({ ...ratified(), notes: [shared, shared] } as RatifiedGapOutcomeVerdictBar, REQUEST)).toEqual(NOT_PLAIN);
    const sharedScale = { ...REQUEST, alsoScale: REQUEST.scale } as GapOutcomeVerdictRequest;
    expect(convertGapOutcomeVerdictBar(ratified(), sharedScale)).toEqual(REQUEST_REFUSED);
    // The same data unshared is not a repeat: only the extra key is out of scope there.
    expect(convertGapOutcomeVerdictBar({ ...ratified(), alsoBar: JSON.parse(JSON.stringify(BAR)) } as RatifiedGapOutcomeVerdictBar, REQUEST).state)
      .toBe('converted');
    expect(convertGapOutcomeVerdictBar(ratified(), { ...REQUEST, alsoScale: { ...REQUEST.scale } } as GapOutcomeVerdictRequest))
      .toEqual({ state: 'refused', reasons: ['OUT_OF_SCOPE: alsoScale'] });
  });

  it('F10: at most 1,000 values in all: a real row with 800 more still converts, 1,000 more is refused', () => {
    expect(convertGapOutcomeVerdictBar({ ...ratified(), note: numbers(800) } as RatifiedGapOutcomeVerdictBar, REQUEST).state).toBe('converted');
    const padded = { ...ratified(), note: numbers(1000) } as RatifiedGapOutcomeVerdictBar;
    expect(convertGapOutcomeVerdictBar(padded, REQUEST)).toEqual(NOT_PLAIN);
    expect(judgeGapOutcome(padded, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(NOT_PLAIN);
    expect(convertGapOutcomeVerdictBar(ratified(), { ...REQUEST, note: numbers(1000) } as GapOutcomeVerdictRequest)).toEqual(REQUEST_REFUSED);
  });

  it('a stored JSON row, a null-prototype row and the declared objects still pass every path', () => {
    const stored = JSON.parse(JSON.stringify(ratified())) as RatifiedGapOutcomeVerdictBar;
    const bare = Object.assign(Object.create(null), ratified()) as RatifiedGapOutcomeVerdictBar;
    for (const record of [ratified(), stored, bare]) {
      expect(convertGapOutcomeVerdictBar(record, REQUEST).state).toBe('converted');
      expect(judgeGapOutcome(record, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toMatchObject({ state: 'judged' });
      expect(() => assertApprovedGapOutcomeVerdictBar(record.bar, record.citations)).not.toThrow();
    }
    expect(convertGapOutcomeVerdictBar(stored, JSON.parse(JSON.stringify(REQUEST)) as GapOutcomeVerdictRequest).state).toBe('converted');
  });
});

describe('review fixes (#2983 round 6)', () => {
  const NOT_PLAIN = { state: 'refused', reasons: ['RATIFICATION_NOT_PLAIN_DATA'] };
  const SERIES_REFUSED = { state: 'refused', reasons: ['SERIES_OUT_OF_SCOPE'] };
  const REQUEST_REFUSED = { state: 'refused', reasons: ['OUT_OF_SCOPE: request'] };

  it.each([
    ['a WeakRef', () => new WeakRef({})],
    ['a FinalizationRegistry', () => new FinalizationRegistry(() => undefined)],
    ['an array iterator', () => [][Symbol.iterator]()],
    ['an Intl.DateTimeFormat', () => new Intl.DateTimeFormat('en-US')],
  ])('F12: %s, a kind Node cannot detect, is judged only by its own data: given Object.prototype it equals the plain bar; with its own prototype it is refused', (_name, make) => {
    const undetected = Object.entries(nodeUtil.types).filter(([, check]) => (check as (value: unknown) => boolean)(make())).map(([name]) => name);
    expect(undetected).toEqual([]);
    const disguisedBar = Object.assign(Object.setPrototypeOf(make(), Object.prototype) as object, BAR);
    const plain = ratified({ bar: { ...BAR } });
    const disguised = ratified({ bar: disguisedBar });
    const expected = judgeGapOutcome(plain, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after);
    expect(expected).toMatchObject({ state: 'judged', assessment: { verdict: 'effect_supported' } });
    // The judgement equals the plain object's: not refused.
    expect(judgeGapOutcome(disguised, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(expected);
    expect(convertGapOutcomeVerdictBar(disguised, REQUEST)).toEqual(convertGapOutcomeVerdictBar(plain, REQUEST));
    expect(assertApprovedGapOutcomeVerdictBar(disguisedBar, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toBe(APPROVED_GAP_OUTCOME_VERDICT_SETS[0]);
    // With its own prototype the same fields are refused.
    const ownPrototype = Object.assign(make(), BAR);
    expect(convertGapOutcomeVerdictBar(ratified({ bar: ownPrototype }), REQUEST)).toEqual(NOT_PLAIN);
    expect(() => assertApprovedGapOutcomeVerdictBar(ownPrototype, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toThrow(ValidationError);
  });

  it('L2: an array longer than the budget is refused before its keys are listed: 5,000,000 elements, every path, its keys never listed', () => {
    const huge = new Array<number>(5_000_000).fill(0);
    // Round 7 (Claude L3, ChatGPT F13): deterministic, not timed. The gate lists keys only with Reflect.ownKeys.
    const ownKeys = jest.spyOn(Reflect, 'ownKeys');
    const keys = jest.spyOn(Object, 'keys');
    const started = performance.now();
    try {
      expect(convertGapOutcomeVerdictBar({ ...ratified(), note: huge } as RatifiedGapOutcomeVerdictBar, REQUEST)).toEqual(NOT_PLAIN);
      expect(judgeGapOutcome(ratified(), REQUEST, huge, AT_FLOOR.after)).toEqual(SERIES_REFUSED);
      expect(convertGapOutcomeVerdictBar(ratified(), { ...REQUEST, note: huge } as GapOutcomeVerdictRequest)).toEqual(REQUEST_REFUSED);
      expect(() => assertApprovedGapOutcomeVerdictBar({ ...BAR, note: huge }, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toThrow(ValidationError);
      // The spy is live (the record around it was listed), and the array's keys never were.
      expect(ownKeys).toHaveBeenCalled();
      expect(ownKeys.mock.calls.filter(([target]) => target === huge)).toHaveLength(0);
      expect(keys.mock.calls.filter(([target]) => target === huge)).toHaveLength(0);
    } finally {
      ownKeys.mockRestore();
      keys.mockRestore();
    }
    // Secondary only: a loose bound against a pathological slowdown.
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('L2: a record with more keys than the budget is refused once its key count is known, before any value is copied', () => {
    const wide = Object.fromEntries(Array.from({ length: 1001 }, (_, key) => [`k${key}`, 0]));
    expect(convertGapOutcomeVerdictBar({ ...ratified(), note: wide } as RatifiedGapOutcomeVerdictBar, REQUEST)).toEqual(NOT_PLAIN);
    expect(judgeGapOutcome({ ...ratified(), note: wide } as RatifiedGapOutcomeVerdictBar, REQUEST, AT_FLOOR.baseline, AT_FLOOR.after)).toEqual(NOT_PLAIN);
    expect(convertGapOutcomeVerdictBar(ratified(), { ...REQUEST, note: wide } as GapOutcomeVerdictRequest)).toEqual(REQUEST_REFUSED);
    expect(() => assertApprovedGapOutcomeVerdictBar({ ...BAR, note: wide }, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS)).toThrow(ValidationError);
    // The order, shown where proxy detection misses: a proxy as the first value is never touched.
    const missed = policyModuleWithTypes({ ...nodeUtil.types, isProxy: () => false });
    let touched = 0;
    const tripwire = new Proxy({}, {
      getPrototypeOf(target) { touched += 1; return Reflect.getPrototypeOf(target); },
      ownKeys(target) { touched += 1; return Reflect.ownKeys(target); },
    });
    const guarded = Object.fromEntries([['k0', tripwire], ...Object.entries(wide).slice(1)] as [string, unknown][]);
    expect(Object.keys(guarded)).toHaveLength(1001);
    expect(missed.convertGapOutcomeVerdictBar({ ...ratified(), note: guarded } as RatifiedGapOutcomeVerdictBar, REQUEST)).toEqual(NOT_PLAIN);
    expect(touched).toBe(0);
  });
});

describe('the thresholds a judgement used (U5, #2984)', () => {
  const thresholdsOf = (result: ReturnType<typeof judgeGapOutcome>) => {
    if (result.state !== 'judged') throw new Error(JSON.stringify(result));
    return result.thresholds;
  };

  it('are the approved bar values, beside the verdict, for every verdict', () => {
    const expected = {
      policyVersion: 'gap-outcome-verdict-v2-2026-12-23',
      minimumNonoverlap: 0.96,
      maximumBaselineTrend: 0.9,
      significanceLevel: 0.05,
      dualCriterion: { baselinePoints: 5, afterPoints: 5, shiftSd: 0.25, alpha: 0.05, immediacyFirstPoints: 3, baselineTrendScreenMaxNap: 0.85 },
    };
    expect(expected).toEqual({
      policyVersion: BAR.version,
      ...BAR.mannWhitneyNap,
      dualCriterion: { baselinePoints: BAR.scope.baselinePoints, afterPoints: BAR.scope.afterPoints, ...BAR.dualCriterion },
    });
    for (const series of [AT_FLOOR, TIED_094, { baseline: [5, 4, 3, 2, 1], after: [5, 5, 5, 5, 5] }]) {
      const result = judgeGapOutcome(ratified(), REQUEST, series.baseline, series.after);
      expect(thresholdsOf(result)).toEqual(expected);
    }
  });

  it('are deeply frozen', () => {
    const thresholds = thresholdsOf(judgeGapOutcome(ratified(), REQUEST, AT_FLOOR.baseline, AT_FLOOR.after));
    expect(Object.isFrozen(thresholds)).toBe(true);
    expect(Object.isFrozen(thresholds.dualCriterion)).toBe(true);
    expect(() => { (thresholds as { minimumNonoverlap: number }).minimumNonoverlap = 0.94; }).toThrow(TypeError);
    expect(thresholds.minimumNonoverlap).toBe(0.96);
  });

  it('come from the policy that judged, not from a constant: under a fixture 0.94 bar they say 0.94', () => {
    const under094 = policyModuleApproving(AT_094).judgeGapOutcome(ratified({ bar: AT_094, policyVersion: AT_094.version }), REQUEST, TIED_094.baseline, TIED_094.after);
    expect(under094).toMatchObject({
      state: 'judged',
      assessment: { verdict: 'effect_supported' },
      thresholds: { policyVersion: 'fixture-0.94', minimumNonoverlap: 0.94 },
    });
  });

  it('report each field from its own place: a fixture bar with every value distinct is reported exactly', () => {
    const distinct: GapOutcomeVerdictBar = {
      ...BAR,
      version: 'fixture-distinct',
      mannWhitneyNap: { minimumNonoverlap: 0.92, maximumBaselineTrend: 0.8, significanceLevel: 0.1 },
      dualCriterion: { shiftSd: 0.5, alpha: 0.025, immediacyFirstPoints: 2, baselineTrendScreenMaxNap: 0.8 },
    };
    const result = policyModuleApproving(distinct).judgeGapOutcome(
      ratified({ bar: distinct, policyVersion: distinct.version }), REQUEST, AT_FLOOR.baseline, AT_FLOOR.after,
    );
    expect(thresholdsOf(result)).toEqual({
      policyVersion: 'fixture-distinct',
      minimumNonoverlap: 0.92,
      maximumBaselineTrend: 0.8,
      significanceLevel: 0.1,
      dualCriterion: { baselinePoints: 5, afterPoints: 5, shiftSd: 0.5, alpha: 0.025, immediacyFirstPoints: 2, baselineTrendScreenMaxNap: 0.8 },
    });
  });
});

describe('the verdict under the v2 bar (ruling C)', () => {
  const judge = (series: { baseline: number[]; after: number[] }, bar = BAR) => {
    const { judgeGapOutcome: judgeUnder } = bar === BAR ? verdictModule : policyModuleApproving(bar);
    const result = judgeUnder(ratified({ bar, policyVersion: bar.version }), REQUEST, series.baseline, series.after);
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
