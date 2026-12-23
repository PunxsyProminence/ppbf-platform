import { isDeepStrictEqual } from 'node:util';
import { ValidationError } from './errors';
import {
  APPROVED_GAP_OUTCOME_VERDICT_V2,
  APPROVED_GAP_OUTCOME_VERDICT_V2_APPROVED_AT,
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
// Fail-closed, in order: a ratified record from an organization admin, dated
// in canonical UTC no earlier than the approval, the cited provenance, an exact
// match with an approved set (bar, citations and version), then the
// applicability check: the asking gap outcome must equal the bar's scope field
// by field at every depth, as its own plain properties, with no other key.
// Anything else is refused, so the caller abstains.
//
// ONE GUARDED OPERATION (ChatGPT review F1, #2983): judgeGapOutcome converts
// and judges together, so no caller can hand it a policy built or changed
// elsewhere. The converted policy is also deeply frozen, and nothing exported
// here accepts any approved set but the frozen one below (round 2).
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
  /** No ratification dated before this instant (canonical UTC) is accepted. */
  readonly approvedAt: string;
}

/** A stored ratification, as an organization admin's save would record it. */
export interface RatifiedGapOutcomeVerdictBar {
  readonly policyVersion: string;
  readonly ratifiedByAccountId: string;
  readonly ratifiedByRole: string;
  /** Canonical UTC, exactly as Date.prototype.toISOString writes it: 2026-12-24T09:30:00.000Z. */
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

/**
 * The thresholds a judgement actually used, taken from the same converted,
 * deep-frozen policy that judged it, so a reader never converts the bar again
 * or writes a number of its own (U5, #2984).
 */
export interface GapOutcomeThresholds {
  readonly policyVersion: string;
  /** NAP floor, inclusive. */
  readonly minimumNonoverlap: number;
  /** |Kendall tau| ceiling over the baseline. */
  readonly maximumBaselineTrend: number;
  /** One-sided alpha of the exact Mann-Whitney test. */
  readonly significanceLevel: number;
  /** The conservative dual criterion's parameters, with the phase lengths. */
  readonly dualCriterion: DualCriterionRule;
}

export type GapOutcomeJudgement =
  | { readonly state: 'judged'; readonly assessment: RulingCAssessment; readonly thresholds: GapOutcomeThresholds }
  | { readonly state: 'refused'; readonly reasons: readonly string[] };

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value as object)) deepFreeze(inner);
  }
  return value;
}

/**
 * The approved sets. Their values are already deeply frozen where they are
 * declared (gapOutcomeVerdictApprovedV2.ts); adding a set is an approved code
 * change, never a runtime one. No function here takes another set.
 */
export const APPROVED_GAP_OUTCOME_VERDICT_SETS: readonly ApprovedGapOutcomeVerdictSet[] = deepFreeze([
  {
    bar: APPROVED_GAP_OUTCOME_VERDICT_V2,
    citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
    approvedAt: APPROVED_GAP_OUTCOME_VERDICT_V2_APPROVED_AT,
  },
]);

/** As assertApprovedBar: refused unless the bar and its cited provenance are exactly an approved set. */
export function assertApprovedGapOutcomeVerdictBar(bar: unknown, citations: unknown): ApprovedGapOutcomeVerdictSet {
  const approved = APPROVED_GAP_OUTCOME_VERDICT_SETS.find(
    (set) => isDeepStrictEqual(set.bar, bar) && isDeepStrictEqual(set.citations, citations),
  );
  if (!approved) throw new ValidationError('Only the approved gap-outcome bar and its cited sources can be put in force (OD-2026-12-23-001).');
  return approved;
}

function refuse(reasons: string[]): { readonly state: 'refused'; readonly reasons: readonly string[] } {
  return Object.freeze({ state: 'refused' as const, reasons: Object.freeze(reasons) });
}

const filled = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;

/**
 * The instant, or null unless the text is canonical UTC exactly as
 * toISOString writes it. That refuses "1", local times, offsets and dates that
 * do not exist (2026-02-30 would roll over to another day).
 */
function canonicalUtc(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const at = Date.parse(value);
  return Number.isFinite(at) && new Date(at).toISOString() === value ? at : null;
}

const NOT_PLAIN: unique symbol = Symbol('not plain data');

/**
 * READ ONCE (Claude review N1, #2983): a copy of plain data, reading each
 * property exactly once and never calling a getter. Records (plain or null
 * prototype), arrays, strings, numbers, booleans, null and undefined are
 * copied; anything else (an accessor, a hidden or symbol key, a non-index key
 * on an array, another prototype such as a Date, a cycle) is NOT_PLAIN.
 * Everything after entry checks and judges the copy, so the caller's object
 * cannot answer one way to the check and another way to the judge.
 */
function plainCopy(value: unknown, ancestors: readonly object[] = []): unknown {
  if (value === null || value === undefined || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value !== 'object' || ancestors.includes(value)) return NOT_PLAIN;
  const isArray = Array.isArray(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (isArray ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return NOT_PLAIN;
  const keys = Reflect.ownKeys(value).filter((key) => !(isArray && key === 'length'));
  const copy: Record<string, unknown> = isArray ? ([] as unknown as Record<string, unknown>) : {};
  for (const key of keys) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !property || !('value' in property) || !property.enumerable) return NOT_PLAIN;
    const index = Number(key);
    if (isArray && !(Number.isInteger(index) && index >= 0 && String(index) === key)) return NOT_PLAIN;
    const inner = plainCopy(property.value, [...ancestors, value]);
    if (inner === NOT_PLAIN) return NOT_PLAIN;
    copy[key] = inner;
  }
  return copy;
}

/**
 * Exactly the expected data, at every depth: the same prototype, the same own
 * keys and no other (hidden and symbol keys included), every one a plain
 * enumerable value, never a getter. Nothing inherited counts.
 */
function exactData(given: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== 'object') return Object.is(given, expected);
  if (given === null || typeof given !== 'object' || Object.getPrototypeOf(given) !== Object.getPrototypeOf(expected)) return false;
  const expectedKeys = Reflect.ownKeys(expected);
  const givenKeys = Reflect.ownKeys(given);
  return givenKeys.length === expectedKeys.length && expectedKeys.every((key) => {
    const property = givenKeys.includes(key) ? Object.getOwnPropertyDescriptor(given, key) : undefined;
    return property !== undefined && 'value' in property && property.enumerable === true
      && exactData(property.value, (expected as Record<PropertyKey, unknown>)[key]);
  });
}

/** The scope fields the request does not match exactly, then its other keys, then 'prototype' if it is not a plain record. */
function scopeMisfits(request: unknown, scope: Readonly<Record<string, unknown>>): string[] {
  const fields = Object.keys(scope);
  if (request === null || typeof request !== 'object') return fields;
  const givenKeys = Reflect.ownKeys(request);
  const misfits = fields.filter((field) => {
    const property = givenKeys.includes(field) ? Object.getOwnPropertyDescriptor(request, field) : undefined;
    return property === undefined || !('value' in property) || !property.enumerable || !exactData(property.value, scope[field]);
  });
  const extra = givenKeys.filter((key) => typeof key !== 'string' || !fields.includes(key)).map(String);
  const prototype = Object.getPrototypeOf(request) === Object.prototype ? [] : ['prototype'];
  return [...misfits, ...extra, ...prototype];
}

/** Never throws. Reads only the frozen approved sets. Inspection only: judgeGapOutcome is the one that judges. */
export function convertGapOutcomeVerdictBar(
  input: RatifiedGapOutcomeVerdictBar | null | undefined,
  request: GapOutcomeVerdictRequest,
): GapOutcomeVerdictConversion {
  return convertCopy(plainCopy(input), request);
}

/** The conversion, on a copy plainCopy already made. */
function convertCopy(copied: unknown, request: GapOutcomeVerdictRequest): GapOutcomeVerdictConversion {
  if (copied === NOT_PLAIN) return refuse(['RATIFICATION_NOT_PLAIN_DATA']);
  const input = copied as Partial<RatifiedGapOutcomeVerdictBar> | null;
  if (!input || typeof input !== 'object' || !input.bar || typeof input.bar !== 'object') return refuse(['NO_RATIFIED_BAR']);
  // D5: only an organization admin's ratification puts a bar in force.
  const ratifiedAt = canonicalUtc(input.ratifiedAt);
  if (input.ratifiedByRole !== 'organization_admin' || !filled(input.ratifiedByAccountId) || ratifiedAt === null) {
    return refuse(['NOT_RATIFIED_BY_ORGANIZATION_ADMIN']);
  }
  if (!Array.isArray(input.citations) || input.citations.length === 0) return refuse(['PROVENANCE_MISSING']);
  let approved: ApprovedGapOutcomeVerdictSet;
  try {
    approved = assertApprovedGapOutcomeVerdictBar(input.bar, input.citations);
  } catch {
    return refuse(['NOT_APPROVED']);
  }
  const { bar } = approved;
  if (input.policyVersion !== bar.version) return refuse(['VERSION_MISMATCH']);
  const approvedAt = canonicalUtc(approved.approvedAt);
  if (approvedAt === null || ratifiedAt < approvedAt) return refuse(['RATIFIED_BEFORE_APPROVAL']);

  // Applicability: the asking gap outcome must be exactly the bar's scope, at
  // every depth, as its own plain properties and with no other key.
  const outside = scopeMisfits(request, bar.scope as unknown as Readonly<Record<string, unknown>>);
  if (outside.length > 0) return refuse(outside.map((field) => `OUT_OF_SCOPE: ${field}`));

  const verdictPolicy: SingleCaseDesignPolicy = {
    policyVersion: bar.version,
    ratifiedByAccountId: input.ratifiedByAccountId as string,
    ratifiedAt: new Date(ratifiedAt).toISOString(),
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
    policy: deepFreeze({ use: 'gap_outcome' as const, scope: bar.scope, verdictPolicy, dualCriterionRule }),
  });
}

/**
 * Converts and judges in one step: ruling C on one gap outcome's phases, with
 * the thresholds it used, or a refusal. It takes the stored ratification, never a policy object, so nothing
 * built or changed outside the converter can be judged by. The ratification
 * and both series are copied once on entry and only the copies are used. The
 * series must be exactly the scope's points in each phase, every value on its
 * scale: the bar was simulated at exactly 5 and 5, so 6 is not "at least 5".
 */
export function judgeGapOutcome(
  input: RatifiedGapOutcomeVerdictBar | null | undefined,
  request: GapOutcomeVerdictRequest,
  baseline: readonly number[],
  after: readonly number[],
): GapOutcomeJudgement {
  const record = plainCopy(input);
  const before = plainCopy(baseline);
  const later = plainCopy(after);
  const conversion = convertCopy(record, request);
  if (conversion.state === 'refused') return conversion;
  const { scope, verdictPolicy, dualCriterionRule } = conversion.policy;
  const { scale } = scope;
  const onScale = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
    && value >= scale.minimum && value <= scale.maximum && (!scale.wholeNumbers || Number.isInteger(value));
  if (!Array.isArray(before) || !Array.isArray(later)
      || before.length !== scope.baselinePoints || later.length !== scope.afterPoints
      || ![...before, ...later].every(onScale)) {
    return refuse(['SERIES_OUT_OF_SCOPE']);
  }
  const assessment = assessRulingC({ baseline: before, treatment: later, direction: scope.better }, verdictPolicy, dualCriterionRule);
  const thresholds: GapOutcomeThresholds = deepFreeze({
    policyVersion: verdictPolicy.policyVersion,
    minimumNonoverlap: verdictPolicy.minimumNonoverlap,
    maximumBaselineTrend: verdictPolicy.maximumBaselineTrend,
    significanceLevel: verdictPolicy.significanceLevel,
    dualCriterion: dualCriterionRule,
  });
  return Object.freeze({ state: 'judged' as const, assessment, thresholds });
}
