import { types } from 'node:util';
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

/**
 * As assertApprovedBar: refused unless the bar and its cited provenance are
 * exactly an approved set, by the same strict check as the scope (ChatGPT
 * review round 3 F6): own keys exact, hidden and symbol keys included, data
 * properties only, at every depth. Records may be plain or null-prototype.
 * A Proxy anywhere, or an inspection that fails, throws ValidationError.
 */
export function assertApprovedGapOutcomeVerdictBar(bar: unknown, citations: unknown): ApprovedGapOutcomeVerdictSet {
  let approved: ApprovedGapOutcomeVerdictSet | undefined;
  try {
    approved = APPROVED_GAP_OUTCOME_VERDICT_SETS.find(
      (set) => exactData(bar, set.bar, true) && exactData(citations, set.citations, true),
    );
  } catch {
    // An inspection that fails (round 4 F8) is a refusal, never another error.
    approved = undefined;
  }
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
 * PROXY GUARD (ChatGPT review round 4 F7): a Proxy can answer reflection one
 * way and ordinary reads another, so no Proxy is inspected at all. Where the
 * runtime offers no util.types.isProxy, every object counts as one: nothing
 * passes (fail closed).
 */
const isProxy: (value: unknown) => boolean = typeof types?.isProxy === 'function'
  ? (value) => types.isProxy(value)
  : () => true;

/**
 * DEPTH CAP (round 4 F8, Claude N5): the deepest real data is the scope's
 * scale, three objects below the ratification (record, bar, scope, scale), so
 * anything nested deeper than this is refused before it can exhaust the stack.
 */
const MAX_DATA_DEPTH = 8;

/** Own keys no record here may carry, at any depth (ChatGPT review round 3 F4). */
const FORBIDDEN_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];

/** A ratification's fields; each must be the record's own property. */
const RATIFICATION_FIELDS = ['policyVersion', 'ratifiedByAccountId', 'ratifiedByRole', 'ratifiedAt', 'bar', 'citations'] as const;

/**
 * READ ONCE (Claude review N1, #2983): a copy of plain data, reading each
 * property exactly once and never calling a getter. Records (plain or null
 * prototype), arrays, strings, numbers, booleans, null and undefined are
 * copied; anything else (a Proxy, checked before any reflection, an
 * accessor, a hidden or symbol key, a '__proto__', 'constructor' or
 * 'prototype' key, another prototype such as a Date, a cycle, nesting deeper
 * than MAX_DATA_DEPTH) is NOT_PLAIN. An array must be exactly its elements: every
 * index below its length an own data property, no hole and no other key
 * (round 3 F5), so the copy has the original's length. Records are copied
 * onto null-prototype objects with defineProperty, so no key can set a
 * prototype or reach a setter (round 3 F4). Everything after entry checks and
 * judges the copy, so the caller's object cannot answer one way to the check
 * and another way to the judge.
 */
function plainCopy(value: unknown, ancestors: readonly object[] = []): unknown {
  if (value === null || value === undefined || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value !== 'object' || isProxy(value)) return NOT_PLAIN;
  if (ancestors.length > MAX_DATA_DEPTH || ancestors.includes(value)) return NOT_PLAIN;
  const isArray = Array.isArray(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (isArray ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return NOT_PLAIN;
  const keys = Reflect.ownKeys(value).filter((key) => !(isArray && key === 'length'));
  let length = 0;
  if (isArray) {
    const lengthProperty = Object.getOwnPropertyDescriptor(value, 'length');
    length = lengthProperty && 'value' in lengthProperty && typeof lengthProperty.value === 'number' ? lengthProperty.value : Number.NaN;
    if (keys.length !== length) return NOT_PLAIN;
  }
  const copy: object = isArray ? [] : Object.create(null);
  for (const key of keys) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !property || !('value' in property) || !property.enumerable) return NOT_PLAIN;
    if (FORBIDDEN_KEYS.includes(key)) return NOT_PLAIN;
    const index = Number(key);
    if (isArray && !(Number.isInteger(index) && index >= 0 && index < length && String(index) === key)) return NOT_PLAIN;
    const inner = plainCopy(property.value, [...ancestors, value]);
    if (inner === NOT_PLAIN) return NOT_PLAIN;
    Object.defineProperty(copy, key, { value: inner, enumerable: true, writable: true, configurable: true });
  }
  return copy;
}

/** plainCopy that never throws: an inspection that fails (round 4 F8) is NOT_PLAIN too. */
function copyOnce(value: unknown): unknown {
  try {
    return plainCopy(value);
  } catch {
    return NOT_PLAIN;
  }
}

/**
 * Exactly the expected data, at every depth: the same prototype (or, with
 * nullRecords, a null one for a record), the same own keys and no other
 * (hidden and symbol keys included), every one a data property exactly as
 * enumerable as expected (an array's length is not), never a getter. Nothing
 * inherited counts.
 */
function exactData(given: unknown, expected: unknown, nullRecords = false): boolean {
  if (expected === null || typeof expected !== 'object') return Object.is(given, expected);
  if (given === null || typeof given !== 'object' || isProxy(given) || Array.isArray(given) !== Array.isArray(expected)) return false;
  const prototype: unknown = Object.getPrototypeOf(given);
  if (prototype !== Object.getPrototypeOf(expected) && !(nullRecords && prototype === null && !Array.isArray(given))) return false;
  const expectedKeys = Reflect.ownKeys(expected);
  const givenKeys = Reflect.ownKeys(given);
  return givenKeys.length === expectedKeys.length && expectedKeys.every((key) => {
    const property = givenKeys.includes(key) ? Object.getOwnPropertyDescriptor(given, key) : undefined;
    const wanted = Object.getOwnPropertyDescriptor(expected, key);
    return property !== undefined && wanted !== undefined && 'value' in property && property.enumerable === wanted.enumerable
      && exactData(property.value, wanted.value, nullRecords);
  });
}

/**
 * The scope fields the request does not match exactly, then its other keys,
 * then 'prototype' if it is not a plain record. A Proxy request, or one whose
 * inspection fails, is 'request' alone.
 */
function scopeMisfits(request: unknown, scope: Readonly<Record<string, unknown>>): string[] {
  try {
    return requestMisfits(request, scope);
  } catch {
    return ['request'];
  }
}

function requestMisfits(request: unknown, scope: Readonly<Record<string, unknown>>): string[] {
  const fields = Object.keys(scope);
  if (request === null || typeof request !== 'object') return fields;
  if (isProxy(request)) return ['request'];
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
  return convertCopy(copyOnce(input), request);
}

/** The conversion, on a copy plainCopy already made. */
function convertCopy(copied: unknown, request: GapOutcomeVerdictRequest): GapOutcomeVerdictConversion {
  if (copied === NOT_PLAIN) return refuse(['RATIFICATION_NOT_PLAIN_DATA']);
  const input = copied as Partial<RatifiedGapOutcomeVerdictBar> | null;
  if (!input || typeof input !== 'object' || !input.bar || typeof input.bar !== 'object') return refuse(['NO_RATIFIED_BAR']);
  // Every field the record's own (round 3 F4): nothing is taken from a prototype.
  const missing = RATIFICATION_FIELDS.filter((field) => !Object.hasOwn(input, field));
  if (missing.length > 0) return refuse(missing.map((field) => `RATIFICATION_FIELD_MISSING: ${field}`));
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
 * the thresholds it used, or a refusal. It takes the stored ratification,
 * never a policy object, so nothing built or changed outside the converter
 * can be judged by. The ratification and both series are copied once on entry
 * and only the copies are used; a series copy exists only for an exact array
 * and keeps its length, so checking the copy's length checks the original's.
 * The series must be exactly the scope's points in each phase, every value on
 * its scale: the bar was simulated at exactly 5 and 5, so 6 is not "at least 5".
 * Never throws: hostile input is a refusal.
 */
export function judgeGapOutcome(
  input: RatifiedGapOutcomeVerdictBar | null | undefined,
  request: GapOutcomeVerdictRequest,
  baseline: readonly number[],
  after: readonly number[],
): GapOutcomeJudgement {
  const record = copyOnce(input);
  const before = copyOnce(baseline);
  const later = copyOnce(after);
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
