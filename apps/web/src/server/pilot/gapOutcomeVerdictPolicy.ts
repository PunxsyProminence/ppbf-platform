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
// this bar never reaches a behaviour lesson. They share one check, not a number:
// isPlainJsonData below, which the lesson bar's save and converter ask first.
//
// Fail-closed, in order: a ratified record from an organization admin, dated
// in canonical UTC no earlier than the approval, the cited provenance, an exact
// match with an approved set (bar, citations and version), then the
// applicability check: the asking gap outcome must equal the bar's scope field
// by field at every depth, as its own plain properties, with no other key.
// Anything else is refused, so the caller abstains.
//
// ONE GATE (round 5, ending ChatGPT F7-F10; contract restated in round 6,
// F12): the policy judges only a JSON-compatible copy built from each value's
// own data properties. Getters, proxies, coercion and non-JSON values are
// refused before inspection. Objects whose kind Node cannot detect are judged
// only by that copy. Every entry point that judges passes each input through jsonCopy
// below once and uses only the copy.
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
 * exactly an approved set. Both go through the JSON gate first, so a hidden,
 * symbol or getter field, a Proxy, an internal-slot kind detected by
 * util.types or a failed inspection anywhere throws ValidationError like any
 * other mismatch. Any other object is judged only by its JSON-compatible copy.
 */
export function assertApprovedGapOutcomeVerdictBar(bar: unknown, citations: unknown): ApprovedGapOutcomeVerdictSet {
  const approved = approvedSetFor(jsonCopy(bar), jsonCopy(citations));
  if (!approved) throw new ValidationError('Only the approved gap-outcome bar and its cited sources can be put in force (OD-2026-12-23-001).');
  return approved;
}

/** The approved set these JSON copies equal, if any. NOT_JSON is not an object, so it equals none. */
function approvedSetFor(bar: unknown, citations: unknown): ApprovedGapOutcomeVerdictSet | undefined {
  return APPROVED_GAP_OUTCOME_VERDICT_SETS.find((set) => sameData(bar, set.bar) && sameData(citations, set.citations));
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

const NOT_JSON: unique symbol = Symbol('not JSON data');

/**
 * Objects whose kind lives in an internal slot (round 5 F9): a Proxy answers
 * reflection one way and reads another (round 4 F7), and a boxed primitive,
 * Date, Map or typed array keeps its kind whatever prototype it is given. They
 * are judged by util.types, never by prototype or Symbol.toStringTag.
 */
const SLOT_PREDICATES = [
  'isProxy',
  'isBoxedPrimitive',
  'isDate', 'isRegExp', 'isNativeError', 'isPromise',
  'isMap', 'isSet', 'isWeakMap', 'isWeakSet', 'isMapIterator', 'isSetIterator',
  'isTypedArray', 'isArrayBuffer', 'isAnyArrayBuffer', 'isDataView',
  'isGeneratorObject', 'isArgumentsObject', 'isModuleNamespaceObject', 'isExternal',
] as const;
const slotTypes = (types ?? {}) as unknown as Readonly<Record<string, ((value: unknown) => boolean) | undefined>>;
const slotChecks = SLOT_PREDICATES.map((name) => slotTypes[name]);
// isWeakRef where the runtime has it (Node 22 does not).
const optionalChecks = [slotTypes.isWeakRef].filter((check) => typeof check === 'function');
/** Where util.types lacks any predicate above, every object counts as exotic: nothing passes (fail closed). */
const hasInternalSlots: (value: object) => boolean = slotChecks.every((check) => typeof check === 'function')
  ? (value) => [...slotChecks, ...optionalChecks].some((check) => check?.(value))
  : () => true;

/**
 * DEPTH CAP (round 4 F8, Claude N5): the deepest real data is the scope's
 * scale, three objects below the ratification (record, bar, scope, scale), so
 * anything nested deeper than this is refused before it can exhaust the stack.
 */
const MAX_DATA_DEPTH = 8;

/** NODE BUDGET (round 5 F10): values below the top, counted as each object's keys are listed; a real ratification has about 50. */
const MAX_DATA_NODES = 1000;

/** Own keys no record here may carry, at any depth (ChatGPT review round 3 F4). */
const FORBIDDEN_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];

/** A ratification's fields; each must be the record's own property. */
const RATIFICATION_FIELDS = ['policyVersion', 'ratifiedByAccountId', 'ratifiedByRole', 'ratifiedAt', 'bar', 'citations'] as const;

/**
 * THE JSON GATE (contract, round 6 F12): The policy judges only a
 * JSON-compatible copy built from each value's own data properties. Getters,
 * proxies, coercion and non-JSON values are refused before inspection. Objects
 * whose kind Node cannot detect are judged only by that copy.
 * Returns that read-once copy (Claude review N1), or NOT_JSON. Copied: null,
 * booleans, finite numbers, strings, arrays and records, nothing else. The
 * util.types checks are defence in depth: they refuse the internal-slot kinds
 * util.types detects. Any other object (a WeakRef, FinalizationRegistry, array
 * iterator or Intl object given Object.prototype) is judged only by its
 * JSON-compatible copy of its own data properties. In order, for each object:
 * not an internal-slot kind detected by util.types (checked before any
 * reflection), no deeper than MAX_DATA_DEPTH, never
 * seen before anywhere in this value (a shared or cyclic reference is
 * refused, round 5 F10), then an array with prototype Array.prototype whose
 * own keys are exactly its indices (round 3 F5), or a record with prototype
 * Object.prototype or null. Every key a string data property, enumerable, not
 * '__proto__', 'constructor' or 'prototype' (round 3 F4); no getter ever runs.
 * At most MAX_DATA_NODES values below the top in all: an array longer than
 * what is left is refused before its keys are listed, and a record's key count
 * is checked before any value is copied (Claude L2). Records are copied onto
 * null-prototype objects with defineProperty, so no key can set a prototype or
 * reach a setter. An inspection that throws (a revoked proxy, a throwing trap)
 * is NOT_JSON too (round 4 F8).
 */
function jsonCopy(value: unknown): unknown {
  const seen = new Set<object>();
  let nodes = 0;
  const copy = (item: unknown, ancestors: readonly object[]): unknown => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
    if (typeof item === 'number') return Number.isFinite(item) ? item : NOT_JSON;
    if (typeof item !== 'object' || hasInternalSlots(item) || ancestors.length > MAX_DATA_DEPTH || seen.has(item)) return NOT_JSON;
    seen.add(item);
    const isArray = Array.isArray(item);
    const prototype: unknown = Object.getPrototypeOf(item);
    if (isArray ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return NOT_JSON;
    const length = isArray ? (item as readonly unknown[]).length : 0;
    if (length > MAX_DATA_NODES - nodes) return NOT_JSON;
    const keys = Reflect.ownKeys(item).filter((key) => !(isArray && key === 'length'));
    nodes += keys.length;
    if (nodes > MAX_DATA_NODES || (isArray && keys.length !== length)) return NOT_JSON;
    const result: object = isArray ? [] : Object.create(null);
    for (const key of keys) {
      if (typeof key !== 'string' || FORBIDDEN_KEYS.includes(key)) return NOT_JSON;
      const index = Number(key);
      if (isArray && !(Number.isInteger(index) && index >= 0 && index < length && String(index) === key)) return NOT_JSON;
      const property = Object.getOwnPropertyDescriptor(item, key);
      if (!property || !('value' in property) || !property.enumerable) return NOT_JSON;
      const inner = copy(property.value, [...ancestors, item]);
      if (inner === NOT_JSON) return NOT_JSON;
      Object.defineProperty(result, key, { value: inner, enumerable: true, writable: true, configurable: true });
    }
    return result;
  };
  try {
    return copy(value, []);
  } catch {
    return NOT_JSON;
  }
}

/** True when the JSON gate above takes this value: plain data all through, with no getter and no proxy. The lesson bar's save and converter ask it first. */
export function isPlainJsonData(value: unknown): boolean {
  return jsonCopy(value) !== NOT_JSON;
}

/** Equal JSON data: the same own keys and values at every depth, an array only where one is expected. */
function sameData(given: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== 'object') return Object.is(given, expected);
  if (given === null || typeof given !== 'object' || Array.isArray(given) !== Array.isArray(expected)) return false;
  const record = given as Readonly<Record<string, unknown>>;
  const keys = Object.keys(expected);
  return Object.keys(record).length === keys.length
    && keys.every((key) => Object.hasOwn(record, key) && sameData(record[key], (expected as Readonly<Record<string, unknown>>)[key]));
}

/**
 * The scope fields the request does not match exactly, then its other keys.
 * A request the JSON gate refuses is 'request' alone.
 */
function scopeMisfits(request: unknown, scope: Readonly<Record<string, unknown>>): string[] {
  const given = jsonCopy(request);
  if (given === NOT_JSON) return ['request'];
  const fields = Object.keys(scope);
  if (given === null || typeof given !== 'object' || Array.isArray(given)) return fields;
  const record = given as Readonly<Record<string, unknown>>;
  const misfits = fields.filter((field) => !Object.hasOwn(record, field) || !sameData(record[field], scope[field]));
  return [...misfits, ...Object.keys(record).filter((key) => !fields.includes(key))];
}

/** Never throws. Reads only the frozen approved sets. Inspection only: judgeGapOutcome is the one that judges. */
export function convertGapOutcomeVerdictBar(
  input: RatifiedGapOutcomeVerdictBar | null | undefined,
  request: GapOutcomeVerdictRequest,
): GapOutcomeVerdictConversion {
  // No ratification at all (undefined) is the same as null: none stored.
  return convertCopy(jsonCopy(input ?? null), request);
}

/** The conversion, on a copy the JSON gate already made. */
function convertCopy(copied: unknown, request: GapOutcomeVerdictRequest): GapOutcomeVerdictConversion {
  if (copied === NOT_JSON) return refuse(['RATIFICATION_NOT_PLAIN_DATA']);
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
  const approved = approvedSetFor(input.bar, input.citations);
  if (!approved) return refuse(['NOT_APPROVED']);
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
 * can be judged by. The ratification and both series pass the JSON gate once
 * on entry and only the copies are used; a series copy exists only for an
 * exact array and keeps its length, so checking the copy's length checks the
 * original's.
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
  const record = jsonCopy(input ?? null);
  const before = jsonCopy(baseline);
  const later = jsonCopy(after);
  const conversion = convertCopy(record, request);
  if (conversion.state === 'refused') return conversion;
  const { scope, verdictPolicy, dualCriterionRule } = conversion.policy;
  const { scale } = scope;
  const onScale = (value: unknown): value is number => typeof value === 'number'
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
