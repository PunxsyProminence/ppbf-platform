import { isDeepStrictEqual } from 'node:util';
import { ValidationError } from './errors';
import {
  APPROVED_GAP_OUTCOME_VERDICT_V2,
  APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
} from './gapOutcomeVerdictApprovedV2';
import type { Citation } from './learningPolicies';
import {
  assertDualCriterionRule,
  assertSingleCaseDesignPolicy,
  assessRulingC,
  type DualCriterionRule,
  type ImprovementDirection,
  type RulingCAssessment,
  type SingleCaseDesignPolicy,
} from './patterns/inference/singleCase';

// The gap-outcome verdict policy (OD-2026-12-23-001; D2 of OD-2026-12-20-004).
// Pure: no database, no clock. It is SEPARATE from the lesson converter
// (lessonPolicyConverter.ts): D4(a) is read as "gap outcomes share verdict test
// C, not its numbers", so a lesson bar never sets a gap outcome's values and
// this bar never reaches a behaviour lesson.
//
// Fail-closed, in order: a ratified record from an organization admin, the
// cited provenance, an exact match with an approved set (bar, citations and
// version), then the applicability check: the asking gap outcome must equal the
// bar's scope field by field. Anything else is refused, so the caller abstains.
//
// NOTHING HERE IS IN FORCE. The approved set below is what an organization
// admin may ratify in the app; no route stores such a ratification yet.

/** Who is asking for a verdict policy. Only 'gap_outcome' can be in this bar's scope. */
export type VerdictUse = 'gap_outcome' | 'behaviour_lesson';

/** What a gap outcome is, as the bar's scope states it and as an asking gap outcome describes itself. */
export interface GapOutcomeVerdictRequest {
  readonly use: VerdictUse;
  readonly rule: string;
  readonly measure: string;
  readonly better: ImprovementDirection;
  readonly scale: { readonly minimum: number; readonly maximum: number; readonly wholeNumbers: boolean };
  readonly baselineVariant: string;
  readonly baselinePoints: number;
  readonly afterPoints: number;
}

export interface GapOutcomeVerdictBar {
  /** Immutable: a changed value is a new version, approved again. */
  readonly version: string;
  /** Ruling C (OD-2026-12-20-001): both tests must agree. */
  readonly verdictTest: 'ruling_c';
  readonly scope: GapOutcomeVerdictRequest;
  /** The Mann-Whitney + NAP half (assessSingleCaseDesign). */
  readonly mannWhitneyNap: {
    readonly minimumNonoverlap: number;
    readonly maximumBaselineTrend: number;
    readonly significanceLevel: number;
  };
  /** The conservative dual-criterion half, unchanged from the approved v1 lesson bar. */
  readonly dualCriterion: {
    readonly shiftSd: number;
    readonly alpha: number;
    readonly immediacyFirstPoints: number;
    readonly baselineTrendScreenMaxNap: number;
  };
}

export interface ApprovedGapOutcomeVerdictSet {
  readonly bar: GapOutcomeVerdictBar;
  readonly citations: readonly Citation[];
}

/** A stored ratification, as an organization admin's save would record it. */
export interface RatifiedGapOutcomeVerdictBar {
  readonly policyVersion: string;
  readonly ratifiedByAccountId: string;
  readonly ratifiedByRole: string;
  readonly ratifiedAt: string;
  readonly bar: unknown;
  readonly citations: unknown;
}

export interface GapOutcomeVerdictPolicy {
  readonly use: 'gap_outcome';
  readonly scope: GapOutcomeVerdictRequest;
  readonly verdictPolicy: SingleCaseDesignPolicy;
  readonly dualCriterionRule: DualCriterionRule;
}

export type GapOutcomeVerdictConversion =
  | { readonly state: 'converted'; readonly policy: GapOutcomeVerdictPolicy }
  | { readonly state: 'refused'; readonly reasons: readonly string[] };

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value as object)) deepFreeze(inner);
  }
  return value;
}

/** The approved sets. Adding one is an approved code change, never a runtime one. */
export const APPROVED_GAP_OUTCOME_VERDICT_SETS: readonly ApprovedGapOutcomeVerdictSet[] = deepFreeze([
  { bar: APPROVED_GAP_OUTCOME_VERDICT_V2, citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS },
]);

/** As assertApprovedBar: refused unless the bar and its cited provenance are exactly an approved set. */
export function assertApprovedGapOutcomeVerdictBar(
  bar: unknown,
  citations: unknown,
  approvedSets: readonly ApprovedGapOutcomeVerdictSet[] = APPROVED_GAP_OUTCOME_VERDICT_SETS,
): ApprovedGapOutcomeVerdictSet {
  const approved = approvedSets.find((set) => isDeepStrictEqual(set.bar, bar) && isDeepStrictEqual(set.citations, citations));
  if (!approved) throw new ValidationError('Only the approved gap-outcome bar and its cited sources can be put in force (OD-2026-12-23-001).');
  return approved;
}

function refuse(reasons: string[]): GapOutcomeVerdictConversion {
  return Object.freeze({ state: 'refused' as const, reasons: Object.freeze(reasons) });
}

const filled = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;

/** Never throws. Reads only the frozen approved sets. */
export function convertGapOutcomeVerdictBar(
  input: RatifiedGapOutcomeVerdictBar | null | undefined,
  request: GapOutcomeVerdictRequest,
): GapOutcomeVerdictConversion {
  return convertGapOutcomeVerdictBarWith(input, request, APPROVED_GAP_OUTCOME_VERDICT_SETS);
}

/** @internal Test support only: the same conversion against caller-supplied sets. */
export function convertGapOutcomeVerdictBarWith(
  input: RatifiedGapOutcomeVerdictBar | null | undefined,
  request: GapOutcomeVerdictRequest,
  approvedSets: readonly ApprovedGapOutcomeVerdictSet[],
): GapOutcomeVerdictConversion {
  if (!input || typeof input !== 'object' || !input.bar || typeof input.bar !== 'object') return refuse(['NO_RATIFIED_BAR']);
  // D5: only an organization admin's ratification puts a bar in force.
  if (input.ratifiedByRole !== 'organization_admin' || !filled(input.ratifiedByAccountId)
      || !filled(input.ratifiedAt) || !Number.isFinite(Date.parse(input.ratifiedAt))) {
    return refuse(['NOT_RATIFIED_BY_ORGANIZATION_ADMIN']);
  }
  if (!Array.isArray(input.citations) || input.citations.length === 0) return refuse(['PROVENANCE_MISSING']);
  let approved: ApprovedGapOutcomeVerdictSet;
  try {
    approved = assertApprovedGapOutcomeVerdictBar(input.bar, input.citations, approvedSets);
  } catch {
    return refuse(['NOT_APPROVED']);
  }
  const { bar } = approved;
  if (input.policyVersion !== bar.version) return refuse(['VERSION_MISMATCH']);

  // Applicability: the asking gap outcome must be exactly the bar's scope.
  const given = (request ?? {}) as unknown as Record<string, unknown>;
  const scope = bar.scope as unknown as Record<string, unknown>;
  const fields = [...new Set([...Object.keys(scope), ...Object.keys(given)])];
  const outside = fields.filter((field) => !isDeepStrictEqual(given[field], scope[field]));
  if (outside.length > 0) return refuse(outside.map((field) => `OUT_OF_SCOPE: ${field}`));

  const verdictPolicy: SingleCaseDesignPolicy = {
    policyVersion: input.policyVersion,
    ratifiedByAccountId: input.ratifiedByAccountId,
    ratifiedAt: input.ratifiedAt,
    minimumBaselineObservations: bar.scope.baselinePoints,
    minimumTreatmentObservations: bar.scope.afterPoints,
    ...bar.mannWhitneyNap,
  };
  const dualCriterionRule: DualCriterionRule = {
    baselinePoints: bar.scope.baselinePoints,
    afterPoints: bar.scope.afterPoints,
    ...bar.dualCriterion,
  };
  try {
    assertSingleCaseDesignPolicy(verdictPolicy);
    assertDualCriterionRule(dualCriterionRule);
  } catch (error) {
    return refuse([`ENGINE_REFUSED: ${error instanceof Error ? error.message : 'invalid policy'}`]);
  }
  return Object.freeze({
    state: 'converted' as const,
    policy: Object.freeze({ use: 'gap_outcome' as const, scope: bar.scope, verdictPolicy, dualCriterionRule }),
  });
}

/**
 * Ruling C on one gap outcome's phases, or null when the series is outside the
 * policy's scope: exactly the scope's points in each phase, every value on its
 * scale. The bar was simulated at exactly 5 and 5, so 6 is not "at least 5".
 */
export function assessGapOutcomeVerdict(
  policy: GapOutcomeVerdictPolicy,
  baseline: readonly number[],
  after: readonly number[],
): RulingCAssessment | null {
  const { scale, baselinePoints, afterPoints, better } = policy.scope;
  const onScale = (value: number): boolean => Number.isFinite(value) && value >= scale.minimum && value <= scale.maximum
    && (!scale.wholeNumbers || Number.isInteger(value));
  if (baseline.length !== baselinePoints || after.length !== afterPoints || ![...baseline, ...after].every(onScale)) {
    return null;
  }
  return assessRulingC({ baseline, treatment: after, direction: better }, policy.verdictPolicy, policy.dualCriterionRule);
}
