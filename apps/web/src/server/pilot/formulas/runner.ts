import {
  calculateAccuracyByPunchType,
  calculateConnectDifferential,
  calculateContactExposure,
  calculateDataCompleteness,
  calculateFocusAttainmentRate,
  calculateOffensiveEfficiency,
  calculatePersonalBaselineComparison,
  calculatePunchOutput,
  calculateRoundToRoundChange,
  calculateSessionLoad,
  calculateSevenDayWeightChange,
  calculateWorkRateConsistency,
  dayWindowBaselinePolicyIsValid,
  type CompletenessPolicy,
  type ContactExposurePolicy,
  type WeightChangePolicy,
} from './engine';
import {
  buildPersonalBaselineSnapshot,
  savePersonalBaselineSnapshotWithClient,
  type BaselinePolicy,
} from './baseline';
import { withTransaction } from '../db';
import { stableJson } from './identity';
import {
  findFormulaResultsUsingObservation,
  getActiveFormulaObservationsByIds,
  saveFormulaResultsWithClient,
} from './repository';
import {
  CHECK_IN_BASELINE_METRICS,
  CHECK_IN_BASELINE_POLICY,
  CHECK_IN_CONTEXT_PREFIX,
  SESSION_TOTAL_DIMENSIONS,
  SPARRING_LOG_FIELD_KEYS,
} from './types';
import type {
  FormulaBaselineSnapshot,
  FormulaResult,
  FormulaUnit,
  MvpFormulaId,
  NumericObservation,
  ObservationKind,
} from './types';

const MVP_FORMULA_IDS = new Set<MvpFormulaId>([
  'MVP-01',
  'MVP-02',
  'MVP-03',
  'MVP-04',
  'MVP-05',
  'MVP-06',
  'MVP-07',
  'MVP-08',
  'MVP-09',
  'MVP-10',
  'MVP-11',
  'MVP-12',
]);

const POLICY_FORMULA_IDS = new Set<MvpFormulaId>([
  'MVP-06',
  'MVP-09',
  'MVP-10',
  'MVP-12',
]);

/**
 * What one calculation's worth of input looks like, stated precisely enough
 * that a caller can RECOGNISE a satisfied set among loose observations instead
 * of already knowing which ids belong together.
 */
export interface FormulaInputRequirement {
  readonly formulaId: MvpFormulaId;
  /**
   * Exact count of each observation kind, per group. Exact in both directions:
   * a group holding more than the stated count of a kind does not satisfy the
   * requirement, because there is no rule anywhere in this module for choosing
   * which of them the formula meant.
   */
  readonly kinds: Readonly<Partial<Record<ObservationKind, number>>>;
  /** The single unit each kind must carry for the engine to accept it. */
  readonly units: Readonly<Partial<Record<ObservationKind, FormulaUnit>>>;
  /**
   * Dimension keys every observation in the group must carry as a non-empty
   * string. Empty when the formula reads no dimensions.
   */
  readonly requiredDimensionKeys: readonly string[];
  /**
   * The dimension that separates one calculation from another WITHIN a single
   * context, or null when the context alone is the group. This mirrors the
   * `groupKey` argument the switch below passes to `groupPairs`.
   */
  readonly groupByDimensionKey: string | null;
  /**
   * Dimension values an observation of a kind must carry to count toward this
   * requirement at all. An observation of the kind without them is not a
   * candidate, so it neither satisfies nor spoils the exact count. Empty when
   * every observation of the kind is a candidate.
   *
   * This is what lets one sparring context hold two punch_landed numbers -- the
   * per-type one MVP-03 reads and the whole-session total MVP-04 and MVP-05
   * read -- without either formula having to pick between them.
   */
  readonly dimensionValues: Readonly<Partial<Record<ObservationKind, Readonly<Record<string, string>>>>>;
  /**
   * Kinds whose observation counts only when it carries a value. The sparring
   * page sends a blank "Whole session" box as null (it is a gap MVP-10
   * counts), and MVP-02/04/05 run only when the box was filled in (Overwatch,
   * MVP-04: "only when filled in"). Since OD-2026-12-02-005 item 7 the
   * per-type counts and "Punches you took" are sent blank as null too, so
   * MVP-03 and MVP-04 likewise run only on them filled in. Every other kind
   * still passes a null through to an explicit `insufficient` result.
   */
  readonly nonNullKinds: readonly ObservationKind[];
  /** The policy a policy formula runs under, or null for the others. */
  readonly policy: Readonly<{
    parameters: Readonly<Record<string, unknown>>;
    policyVersion: string;
  }> | null;
}

/** Jason 2026-10-17 (OD-2026-10-17-020), completeness: "80% / 50% (Recommended)":
 *  High 80%+, Moderate 50-79%, Low under 50% (lowAt 0: never INSUFFICIENT). */
export const SPARRING_COMPLETENESS_POLICY_VERSION = 'sparring-log-completeness-2026-10-17';


/**
 * WHY THIS EXISTS, AND WHY IT IS NOT `registry.ts`.
 *
 * `registry.ts` already carries `requiredObservationKinds`, and it cannot do
 * this job. It lists kinds with no counts, no units and no dimensions, so
 * MVP-07 ("two or more rounds") and MVP-08 ("exactly two consecutive rounds")
 * are the byte-identical entry `['round_output']` and nothing can tell them
 * apart. It is also read by nothing that runs in production: 19 writes across
 * registry.ts, and the only read in the repository is an `Object.isFrozen`
 * assertion in formulaEngine.test.ts. A detector built on it would be a
 * detector built on a decoration.
 *
 * The executable input contract is the `calculateStoredFormula` switch below
 * plus each engine function's own validation. This const restates the part of
 * that contract a detector needs, and autoCalculation.test.ts feeds every
 * entry here back through `calculateStoredFormula` so the two cannot drift
 * apart without a test going red.
 *
 * SCOPE: MVP-02, MVP-03, MVP-04, MVP-05 and MVP-10; the others are absent
 * for stated reasons (traced by lane L50, 2026-10-17):
 *   - MVP-01 and MVP-12 are already calculated where they are read, not
 *     stored here: session load as rpe x duration_minutes over pilot.sessions
 *     (performanceAnalytics.ts, weeklySessionLoad.ts; the load migration
 *     keeps derived load unstored on purpose), and the seven-day weight change
 *     under Jason's 2026-10-04 policy in athleteBodyMass.ts#summarizeBodyMass.
 *     Running them here too would be a second copy of each.
 *   - MVP-07/08 consume per-round `round_output`, which nothing in this
 *     application emits; autoCalculation.test.ts measures that from the
 *     source tree rather than asserting it. (MVP-02/05's inputs come from the
 *     sparring page's optional "Whole session" boxes, Jason 2026-10-17, "B:
 *     Longer sparring form".)
 *   - MVP-06 is not run: contact stays counts-only (Jason, 2026-10-17, "A:
 *     Counts only").
 *   - MVP-09 runs from the check-in, not from a context
 *     (checkInBaseline.ts). MVP-10 counts the sparring log's three optional
 *     boxes (entry below).
 *   - MVP-11 spans contexts, so it is not an entry here: it runs over the
 *     athlete's last 28 days of sessions (Jason, 2026-10-17), selected by
 *     autoCalculation.ts#focusAttainmentWindow.
 */
export const FORMULA_INPUT_REQUIREMENTS: readonly FormulaInputRequirement[] = Object.freeze([
  Object.freeze({
    formulaId: 'MVP-02' as const,
    // exactObservationSet({ punch_count: 1, round_count: 1, active_time: 1 }).
    kinds: Object.freeze({ punch_count: 1, round_count: 1, active_time: 1 }),
    units: Object.freeze({
      punch_count: 'count' as const,
      round_count: 'count' as const,
      active_time: 'minutes' as const,
    }),
    requiredDimensionKeys: Object.freeze([]),
    groupByDimensionKey: null,
    dimensionValues: Object.freeze({}),
    nonNullKinds: Object.freeze(['punch_count', 'round_count', 'active_time'] as const),
    policy: null,
  }),
  Object.freeze({
    formulaId: 'MVP-03' as const,
    // groupPairs(observations, 'punch_landed', 'punch_attempted', ...) demands
    // exactly one of each per group and errors otherwise.
    kinds: Object.freeze({ punch_landed: 1, punch_attempted: 1 }),
    units: Object.freeze({ punch_landed: 'count' as const, punch_attempted: 'count' as const }),
    // calculateAccuracyByPunchType hard-blocks INVALID_DIMENSION without a
    // punchType on both halves, and names its output `accuracy_unknown` --
    // there is no accuracy "by punch type" without the punch type.
    requiredDimensionKeys: Object.freeze(['punchType']),
    groupByDimensionKey: 'punchType',
    dimensionValues: Object.freeze({}),
    // A blank per-type box is sent as null (OD-2026-12-02-005 item 7): no
    // accuracy is worked out unless both counts were filled in (Overwatch Q1 A
    // on #2307), rather than an "insufficient" row on every blank log.
    nonNullKinds: Object.freeze(['punch_landed', 'punch_attempted'] as const),
    policy: null,
  }),
  Object.freeze({
    formulaId: 'MVP-04' as const,
    kinds: Object.freeze({ punch_landed: 1, punch_absorbed: 1 }),
    units: Object.freeze({ punch_landed: 'count' as const, punch_absorbed: 'count' as const }),
    // calculateConnectDifferential reads no dimensions: landed minus absorbed
    // is a whole-session figure, not a per-punch-type one -- so the landed
    // half is the whole-session total, never one punch type's count against
    // every punch taken. Results computed the old way before this stay as
    // they are (Overwatch, 2026-10-17).
    requiredDimensionKeys: Object.freeze([]),
    groupByDimensionKey: null,
    dimensionValues: Object.freeze({ punch_landed: SESSION_TOTAL_DIMENSIONS }),
    // "Punches you took" left blank is sent as null (OD-2026-12-02-005 item 7),
    // so MVP-04 runs only when both halves were filled in.
    nonNullKinds: Object.freeze(['punch_landed', 'punch_absorbed'] as const),
    policy: null,
  }),
  Object.freeze({
    formulaId: 'MVP-05' as const,
    // exactObservationSet({ punch_landed: 1, active_time: 1 }): landed per
    // working minute, so again the whole-session landed total.
    kinds: Object.freeze({ punch_landed: 1, active_time: 1 }),
    units: Object.freeze({ punch_landed: 'count' as const, active_time: 'minutes' as const }),
    requiredDimensionKeys: Object.freeze([]),
    groupByDimensionKey: null,
    dimensionValues: Object.freeze({ punch_landed: SESSION_TOTAL_DIMENSIONS }),
    nonNullKinds: Object.freeze(['punch_landed', 'active_time'] as const),
    policy: null,
  }),
  Object.freeze({
    formulaId: 'MVP-10' as const,
    // The three "Whole session" boxes, one each, blank (null) included: a
    // blank is a gap this formula counts, not a missing input.
    kinds: Object.freeze({ punch_count: 1, punch_landed: 1, active_time: 1 }),
    units: Object.freeze({
      punch_count: 'count' as const,
      punch_landed: 'count' as const,
      active_time: 'minutes' as const,
    }),
    // calculateDataCompleteness hard-blocks INVALID_DIMENSION without one.
    requiredDimensionKeys: Object.freeze(['fieldKey']),
    groupByDimensionKey: null,
    dimensionValues: Object.freeze({
      punch_count: Object.freeze({ ...SESSION_TOTAL_DIMENSIONS, fieldKey: SPARRING_LOG_FIELD_KEYS.allThrown }),
      punch_landed: Object.freeze({ ...SESSION_TOTAL_DIMENSIONS, fieldKey: SPARRING_LOG_FIELD_KEYS.allLanded }),
      active_time: Object.freeze({ ...SESSION_TOTAL_DIMENSIONS, fieldKey: SPARRING_LOG_FIELD_KEYS.minutesWorked }),
    }),
    nonNullKinds: Object.freeze([]),
    policy: Object.freeze({
      parameters: Object.freeze({
        expectedFieldKeys: Object.freeze([
          SPARRING_LOG_FIELD_KEYS.allThrown,
          SPARRING_LOG_FIELD_KEYS.allLanded,
          SPARRING_LOG_FIELD_KEYS.minutesWorked,
        ]),
        highAt: 0.8,
        moderateAt: 0.5,
        lowAt: 0,
      }),
      policyVersion: SPARRING_COMPLETENESS_POLICY_VERSION,
    }),
  }),
]);

export class FormulaExecutionError extends Error {
  constructor(
    readonly code: 'INVALID_INPUT_SET' | 'INVALID_PARAMETERS' | 'UNSUPPORTED_FORMULA',
    message: string,
  ) {
    super(message);
    this.name = 'FormulaExecutionError';
  }
}

export interface RunStoredMvpFormulaInput {
  organizationId: string;
  athleteId: string;
  formulaId: MvpFormulaId;
  observationIds: readonly string[];
  parameters?: Readonly<Record<string, unknown>>;
  policyVersion?: string;
  computedAt?: string;
}

export interface RunStoredMvpFormulaOutput {
  readonly results: readonly FormulaResult[];
  readonly baselineSnapshot?: FormulaBaselineSnapshot;
}

function executionError(
  message: string,
  code: FormulaExecutionError['code'] = 'INVALID_INPUT_SET',
): never {
  throw new FormulaExecutionError(code, message);
}

export function isMvpFormulaId(value: unknown): value is MvpFormulaId {
  return typeof value === 'string' && MVP_FORMULA_IDS.has(value as MvpFormulaId);
}

function observationsOfKind<TKind extends ObservationKind>(
  observations: readonly NumericObservation[],
  kind: TKind,
): NumericObservation<TKind>[] {
  return observations.filter(
    (observation): observation is NumericObservation<TKind> => observation.kind === kind,
  );
}

function exactObservationSet(
  observations: readonly NumericObservation[],
  expected: Readonly<Partial<Record<ObservationKind, number>>>,
): void {
  const expectedKinds = new Set(Object.keys(expected) as ObservationKind[]);
  if (observations.some((observation) => !expectedKinds.has(observation.kind))) {
    executionError('Formula input contains an observation kind that is not accepted.');
  }
  for (const [kind, count] of Object.entries(expected) as [ObservationKind, number][]) {
    if (observationsOfKind(observations, kind).length !== count) {
      executionError(`Formula input requires exactly ${count} ${kind} observation(s).`);
    }
  }
}

function sortChronologically<T extends NumericObservation>(observations: readonly T[]): T[] {
  return [...observations].sort((left, right) => {
    const timestampDifference = Date.parse(left.observedAt) - Date.parse(right.observedAt);
    return timestampDifference || left.observationId.localeCompare(right.observationId);
  });
}

function dimensionString(observation: NumericObservation, key: string): string {
  const value = observation.dimensions?.[key];
  return typeof value === 'string' ? value.trim() : '';
}

function dimensionNumber(observation: NumericObservation, key: string): number {
  const value = observation.dimensions?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
}

function requirePolicyVersion(input: RunStoredMvpFormulaInput): string {
  const policyVersion = input.policyVersion?.trim();
  if (!policyVersion || policyVersion.length > 120) {
    executionError(
      'Formula policyVersion is required and must be no longer than 120 characters.',
      'INVALID_PARAMETERS',
    );
  }
  return policyVersion;
}

function parameterObject(input: RunStoredMvpFormulaInput): Readonly<Record<string, unknown>> {
  if (!input.parameters || Array.isArray(input.parameters)) {
    executionError('Formula parameters must be an explicit object.', 'INVALID_PARAMETERS');
  }
  return input.parameters;
}

function assertExactParameterKeys(
  parameters: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): void {
  const actual = Object.keys(parameters).sort();
  const expected = [...keys].sort();
  if (stableJson(actual) !== stableJson(expected)) {
    executionError(
      `Formula parameters must contain exactly: ${expected.join(', ')}.`,
      'INVALID_PARAMETERS',
    );
  }
}

function parseContactPolicy(input: RunStoredMvpFormulaInput): {
  policy: ContactExposurePolicy;
  policyVersion: string;
} {
  const parameters = parameterObject(input);
  assertExactParameterKeys(parameters, ['asOf', 'acuteDays', 'chronicWeeks', 'coverageComplete']);
  if (
    typeof parameters.asOf !== 'string'
    || !Number.isFinite(Date.parse(parameters.asOf))
    || parameters.acuteDays !== 7
    || parameters.chronicWeeks !== 4
    || typeof parameters.coverageComplete !== 'boolean'
  ) {
    executionError('Contact-exposure parameters are invalid.', 'INVALID_PARAMETERS');
  }
  return {
    policy: {
      asOf: parameters.asOf,
      acuteDays: 7,
      chronicWeeks: 4,
      coverageComplete: parameters.coverageComplete,
    },
    policyVersion: requirePolicyVersion(input),
  };
}

function parseBaselinePolicy(input: RunStoredMvpFormulaInput): {
  policy: BaselinePolicy;
  policyVersion: string;
} {
  const parameters = parameterObject(input);
  if ('windowDays' in parameters) {
    assertExactParameterKeys(parameters, [
      'metricKey',
      'windowDays',
      'minimumHistory',
      'adequateHistory',
      'sdFloor',
    ]);
    const candidate = {
      metricKey: typeof parameters.metricKey === 'string' ? parameters.metricKey.trim() : '',
      windowDays: parameters.windowDays as number,
      minimumHistory: parameters.minimumHistory as number,
      adequateHistory: parameters.adequateHistory as number,
      sdFloor: parameters.sdFloor as number,
    };
    if (
      typeof parameters.metricKey !== 'string'
      || parameters.metricKey.length > 120
      || !dayWindowBaselinePolicyIsValid(candidate)
    ) {
      executionError('Personal-baseline parameters are invalid.', 'INVALID_PARAMETERS');
    }
    const policyVersion = requirePolicyVersion(input);
    return { policy: { ...candidate, policyVersion }, policyVersion };
  }
  assertExactParameterKeys(parameters, [
    'metricKey',
    'windowSize',
    'minimumHistory',
    'adequateHistory',
  ]);
  if (
    typeof parameters.metricKey !== 'string'
    || !parameters.metricKey.trim()
    || parameters.metricKey.length > 120
    || !Number.isInteger(parameters.windowSize)
    || (parameters.windowSize as number) < 8
    || (parameters.windowSize as number) > 12
    || parameters.minimumHistory !== 4
    || !Number.isInteger(parameters.adequateHistory)
    || (parameters.adequateHistory as number) < 8
    || (parameters.adequateHistory as number) > (parameters.windowSize as number)
  ) {
    executionError('Personal-baseline parameters are invalid.', 'INVALID_PARAMETERS');
  }
  const policyVersion = requirePolicyVersion(input);
  return {
    policy: {
      metricKey: parameters.metricKey.trim(),
      windowSize: parameters.windowSize as number,
      minimumHistory: 4,
      adequateHistory: parameters.adequateHistory as number,
      policyVersion,
    },
    policyVersion,
  };
}

function parseCompletenessPolicy(input: RunStoredMvpFormulaInput): {
  policy: CompletenessPolicy;
  policyVersion: string;
} {
  const parameters = parameterObject(input);
  assertExactParameterKeys(parameters, ['expectedFieldKeys', 'highAt', 'moderateAt', 'lowAt']);
  const expectedFieldKeys = Array.isArray(parameters.expectedFieldKeys)
    ? parameters.expectedFieldKeys
    : [];
  if (
    expectedFieldKeys.length === 0
    || expectedFieldKeys.length > 100
    || expectedFieldKeys.some(
      (value) => typeof value !== 'string' || !value.trim() || value.length > 120,
    )
    || new Set(expectedFieldKeys.map((value) => (value as string).trim())).size
      !== expectedFieldKeys.length
    || ![parameters.highAt, parameters.moderateAt, parameters.lowAt].every(
      (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1,
    )
    || (parameters.lowAt as number) > (parameters.moderateAt as number)
    || (parameters.moderateAt as number) > (parameters.highAt as number)
  ) {
    executionError('Data-completeness parameters are invalid.', 'INVALID_PARAMETERS');
  }
  return {
    policy: {
      expectedFieldKeys: expectedFieldKeys.map((value) => (value as string).trim()),
      highAt: parameters.highAt as number,
      moderateAt: parameters.moderateAt as number,
      lowAt: parameters.lowAt as number,
    },
    policyVersion: requirePolicyVersion(input),
  };
}

function parseWeightPolicy(input: RunStoredMvpFormulaInput): {
  policy: WeightChangePolicy;
  policyVersion: string;
} {
  const parameters = parameterObject(input);
  assertExactParameterKeys(parameters, ['targetDays', 'toleranceHours']);
  if (
    parameters.targetDays !== 7
    || typeof parameters.toleranceHours !== 'number'
    || !Number.isFinite(parameters.toleranceHours)
    || parameters.toleranceHours < 0
    || parameters.toleranceHours > 48
  ) {
    executionError('Weight-change parameters are invalid.', 'INVALID_PARAMETERS');
  }
  return {
    policy: {
      targetDays: 7,
      toleranceHours: parameters.toleranceHours,
    },
    policyVersion: requirePolicyVersion(input),
  };
}

function groupPairs(
  observations: readonly NumericObservation[],
  leftKind: ObservationKind,
  rightKind: ObservationKind,
  groupKey: (observation: NumericObservation) => string,
): readonly [NumericObservation, NumericObservation][] {
  if (observations.some((observation) => (
    observation.kind !== leftKind && observation.kind !== rightKind
  ))) {
    executionError('Formula input contains an observation kind that is not accepted.');
  }
  const groups = new Map<string, NumericObservation[]>();
  for (const observation of observations) {
    const key = groupKey(observation);
    const members = groups.get(key) ?? [];
    members.push(observation);
    groups.set(key, members);
  }
  const pairs: [NumericObservation, NumericObservation][] = [];
  for (const key of [...groups.keys()].sort()) {
    const members = groups.get(key)!;
    const left = members.filter((observation) => observation.kind === leftKind);
    const right = members.filter((observation) => observation.kind === rightKind);
    if (left.length !== 1 || right.length !== 1) {
      executionError(
        `Formula input requires one ${leftKind} and one ${rightKind} observation per group.`,
      );
    }
    pairs.push([left[0], right[0]]);
  }
  if (pairs.length === 0) {
    executionError('Formula input requires at least one complete observation pair.');
  }
  return pairs;
}

function calculateStoredFormula(
  input: RunStoredMvpFormulaInput,
  observations: readonly NumericObservation[],
): RunStoredMvpFormulaOutput {
  switch (input.formulaId) {
    case 'MVP-01': {
      exactObservationSet(observations, { session_rpe: 1, duration: 1 });
      return {
        results: [calculateSessionLoad({
          formulaId: 'MVP-01',
          rpe: observationsOfKind(observations, 'session_rpe')[0] as NumericObservation<'session_rpe', 'rpe_0_10'>,
          duration: observationsOfKind(observations, 'duration')[0] as NumericObservation<'duration', 'minutes'>,
          computedAt: input.computedAt,
        })],
      };
    }
    case 'MVP-02': {
      exactObservationSet(
        observations,
        { punch_count: 1, round_count: 1, active_time: 1 },
      );
      return {
        results: calculatePunchOutput({
          punches: observationsOfKind(observations, 'punch_count')[0] as NumericObservation<'punch_count', 'count'>,
          rounds: observationsOfKind(observations, 'round_count')[0] as NumericObservation<'round_count', 'count'>,
          activeTime: observationsOfKind(observations, 'active_time')[0] as NumericObservation<'active_time', 'minutes'>,
          computedAt: input.computedAt,
        }),
      };
    }
    case 'MVP-03': {
      const pairs = groupPairs(
        observations,
        'punch_landed',
        'punch_attempted',
        (observation) => `${observation.contextId}\u0000${dimensionString(observation, 'punchType')}`,
      );
      return {
        results: pairs.map(([landed, attempted]) => calculateAccuracyByPunchType({
          landed: landed as NumericObservation<'punch_landed', 'count'>,
          attempted: attempted as NumericObservation<'punch_attempted', 'count'>,
          computedAt: input.computedAt,
        })),
      };
    }
    case 'MVP-04': {
      exactObservationSet(
        observations,
        { punch_landed: 1, punch_absorbed: 1 },
      );
      return {
        results: [calculateConnectDifferential({
          landed: observationsOfKind(observations, 'punch_landed')[0] as NumericObservation<'punch_landed', 'count'>,
          absorbed: observationsOfKind(observations, 'punch_absorbed')[0] as NumericObservation<'punch_absorbed', 'count'>,
          computedAt: input.computedAt,
        })],
      };
    }
    case 'MVP-05': {
      exactObservationSet(
        observations,
        { punch_landed: 1, active_time: 1 },
      );
      return {
        results: [calculateOffensiveEfficiency({
          landed: observationsOfKind(observations, 'punch_landed')[0] as NumericObservation<'punch_landed', 'count'>,
          activeTime: observationsOfKind(observations, 'active_time')[0] as NumericObservation<'active_time', 'minutes'>,
          computedAt: input.computedAt,
        })],
      };
    }
    case 'MVP-06': {
      const { policy, policyVersion } = parseContactPolicy(input);
      const pairs = groupPairs(
        observations,
        'contact_level',
        'contact_rounds',
        (observation) => observation.contextId,
      );
      return {
        results: calculateContactExposure({
          sessions: pairs.map(([level, rounds]) => ({
            level: level as NumericObservation<'contact_level', 'level_0_3'>,
            rounds: rounds as NumericObservation<'contact_rounds', 'count'>,
          })),
          policy,
          policyVersion,
          computedAt: input.computedAt,
        }),
      };
    }
    case 'MVP-07': {
      if (observations.some((observation) => observation.kind !== 'round_output')) {
        executionError('Work-rate consistency accepts only round_output observations.');
      }
      const rounds = [...observationsOfKind(observations, 'round_output')].sort(
        (left, right) => dimensionNumber(left, 'round') - dimensionNumber(right, 'round')
          || left.observationId.localeCompare(right.observationId),
      );
      return {
        results: [calculateWorkRateConsistency({
          rounds,
          computedAt: input.computedAt,
        })],
      };
    }
    case 'MVP-08': {
      exactObservationSet(
        observations,
        { round_output: 2 },
      );
      const rounds = [...observationsOfKind(observations, 'round_output')].sort(
        (left, right) => dimensionNumber(left, 'round') - dimensionNumber(right, 'round')
          || left.observationId.localeCompare(right.observationId),
      );
      return {
        results: calculateRoundToRoundChange({
          previous: rounds[0],
          current: rounds[1],
          computedAt: input.computedAt,
        }),
      };
    }
    case 'MVP-09': {
      if (observations.some((observation) => observation.kind !== 'numeric')) {
        executionError('Personal baseline accepts only numeric observations.');
      }
      const { policy, policyVersion } = parseBaselinePolicy(input);
      // A check-in item's baseline is the check-in's own (Jason 2026-10-17,
      // OD-2026-10-17-020): only its day-window policy, only over check-in
      // answers. Without this a hand-picked numeric observation run through
      // POST /results would become the coach's "latest" sleep baseline.
      // Pinned to the ruled policy too, so a run with its own window, floor or
      // version cannot stand as the newest "Sleep" on the coach page.
      const checkInMetric = CHECK_IN_BASELINE_METRICS.find((metric) => metric.metricKey === policy.metricKey);
      if (
        checkInMetric
        && (
          !('windowDays' in policy)
          || policy.windowDays !== CHECK_IN_BASELINE_POLICY.windowDays
          || policy.minimumHistory !== CHECK_IN_BASELINE_POLICY.minimumHistory
          || policy.adequateHistory !== CHECK_IN_BASELINE_POLICY.adequateHistory
          || policy.sdFloor !== checkInMetric.sdFloor
          || policyVersion !== CHECK_IN_BASELINE_POLICY.policyVersion
          || observations.some((observation) => (
            !observation.contextId.startsWith(CHECK_IN_CONTEXT_PREFIX)
            || observation.unit !== checkInMetric.unit
          ))
        )
      ) {
        executionError('A check-in baseline is calculated from check-in answers only.');
      }
      const ordered = sortChronologically(observationsOfKind(observations, 'numeric'));
      if (ordered.length === 0) {
        executionError('Personal baseline requires a current numeric observation.');
      }
      const current = ordered[ordered.length - 1];
      const history = ordered.slice(0, -1);
      const snapshot = buildPersonalBaselineSnapshot({
        organizationId: input.organizationId,
        athleteId: input.athleteId,
        unit: current.unit,
        history,
        policy,
        effectiveAt: current.observedAt,
      });
      return {
        baselineSnapshot: snapshot,
        results: calculatePersonalBaselineComparison({
          current,
          history,
          policy,
          policyVersion,
          computedAt: input.computedAt,
        }),
      };
    }
    case 'MVP-10': {
      const { policy, policyVersion } = parseCompletenessPolicy(input);
      return {
        results: [calculateDataCompleteness({
          // In a fixed order: the engine keys the result on its inputs in the
          // order given, and detection (sorted ids) and a correction (the
          // replacement swapped in place) would otherwise store the same
          // completeness twice under two keys (lane L50 review).
          observations: [...observations].sort(
            (left, right) => left.observationId.localeCompare(right.observationId),
          ),
          policy,
          policyVersion,
          computedAt: input.computedAt,
        })],
      };
    }
    case 'MVP-11': {
      if (observations.some((observation) => observation.kind !== 'focus_achieved')) {
        executionError('Focus attainment accepts only focus_achieved observations.');
      }
      return {
        results: [calculateFocusAttainmentRate({
          sessions: sortChronologically(
            observationsOfKind(observations, 'focus_achieved'),
          ) as NumericObservation<'focus_achieved', 'boolean_0_1'>[],
          computedAt: input.computedAt,
        })],
      };
    }
    case 'MVP-12': {
      exactObservationSet(
        observations,
        { body_weight: 2 },
      );
      const { policy, policyVersion } = parseWeightPolicy(input);
      const weights = sortChronologically(
        observationsOfKind(observations, 'body_weight'),
      ) as NumericObservation<'body_weight', 'kilograms' | 'pounds'>[];
      return {
        results: [calculateSevenDayWeightChange({
          prior: weights[0],
          current: weights[1],
          policy,
          policyVersion,
          computedAt: input.computedAt,
        })],
      };
    }
    default:
      return executionError('Formula is not an executable MVP formula.', 'UNSUPPORTED_FORMULA');
  }
}

export async function runStoredMvpFormula(
  input: RunStoredMvpFormulaInput,
): Promise<RunStoredMvpFormulaOutput> {
  if (
    !input.organizationId.trim()
    || !input.athleteId.trim()
    || !isMvpFormulaId(input.formulaId)
    || input.observationIds.length === 0
    || input.observationIds.length > 500
    || input.observationIds.some((observationId) => !observationId.trim())
    || new Set(input.observationIds).size !== input.observationIds.length
    || (input.computedAt != null && !Number.isFinite(Date.parse(input.computedAt)))
  ) {
    executionError('Formula execution input is invalid.');
  }
  if (
    !POLICY_FORMULA_IDS.has(input.formulaId)
    && (input.parameters != null || input.policyVersion != null)
  ) {
    executionError(
      'This formula does not accept policy parameters.',
      'INVALID_PARAMETERS',
    );
  }

  const observations = await getActiveFormulaObservationsByIds({
    organizationId: input.organizationId,
    athleteId: input.athleteId,
    observationIds: input.observationIds,
  });
  const calculated = calculateStoredFormula(input, observations);
  const persisted = await withTransaction(async (client) => {
    const baselineSnapshot = calculated.baselineSnapshot
      ? await savePersonalBaselineSnapshotWithClient(client, calculated.baselineSnapshot)
      : undefined;
    const results = await saveFormulaResultsWithClient(client, calculated.results);
    return { baselineSnapshot, results };
  });
  return Object.freeze({
    results: Object.freeze(persisted.results),
    ...(persisted.baselineSnapshot
      ? { baselineSnapshot: persisted.baselineSnapshot }
      : {}),
  });
}

export async function recalculateForSupersededObservation(input: {
  organizationId: string;
  athleteId: string;
  supersededObservationId: string;
  replacementObservationId: string;
  computedAt?: string;
}): Promise<readonly FormulaResult[]> {
  if (
    !input.organizationId.trim()
    || !input.athleteId.trim()
    || !input.supersededObservationId.trim()
    || !input.replacementObservationId.trim()
    || input.supersededObservationId === input.replacementObservationId
  ) {
    executionError('Superseded-observation recalculation input is invalid.');
  }
  const priorResults = await findFormulaResultsUsingObservation({
    organizationId: input.organizationId,
    athleteId: input.athleteId,
    observationId: input.supersededObservationId,
  });
  const calculations = new Map<string, FormulaResult>();
  for (const result of priorResults) {
    if (!isMvpFormulaId(result.formulaId)) continue;
    const key = stableJson({
      formulaId: result.formulaId,
      formulaVersion: result.formulaVersion,
      policyVersion: result.policyVersion,
      parameters: result.parameters,
      inputObservationIds: result.inputObservationIds,
    });
    if (!calculations.has(key)) calculations.set(key, result);
  }

  // A whole-session box cleared to null (Fix a number) is "not counted": the
  // formulas that run only when it is filled in (nonNullKinds: MVP-02/04/05)
  // are retired rather than re-run into an "insufficient" row. Their prior
  // results already drop out of every reader once the input is superseded.
  const replacement = calculations.size > 0
    ? (await getActiveFormulaObservationsByIds({
      organizationId: input.organizationId,
      athleteId: input.athleteId,
      observationIds: [input.replacementObservationId],
    }))[0]
    : undefined;
  const retiredByNull = (formulaId: string) => replacement != null
    && replacement.value == null
    && FORMULA_INPUT_REQUIREMENTS.some((requirement) => (
      requirement.formulaId === formulaId && requirement.nonNullKinds.includes(replacement.kind)
    ));

  const recalculated: FormulaResult[] = [];
  for (const prior of calculations.values()) {
    if (retiredByNull(prior.formulaId)) continue;
    const replacementIds = prior.inputObservationIds.map((observationId) => (
      observationId === input.supersededObservationId
        ? input.replacementObservationId
        : observationId
    ));
    const output = await runStoredMvpFormula({
      organizationId: input.organizationId,
      athleteId: input.athleteId,
      formulaId: prior.formulaId as MvpFormulaId,
      observationIds: replacementIds,
      ...(POLICY_FORMULA_IDS.has(prior.formulaId as MvpFormulaId)
        ? {
            parameters: prior.parameters,
            policyVersion: prior.policyVersion,
          }
        : {}),
      computedAt: input.computedAt,
    });
    recalculated.push(...output.results);
  }
  return Object.freeze(recalculated);
}
