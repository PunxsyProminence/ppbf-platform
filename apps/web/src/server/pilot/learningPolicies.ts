import { isDeepStrictEqual } from 'node:util';
import { query, withTransaction } from './db';
import { ConflictError, ValidationError } from './errors';
import {
  assertApprovedGapOutcomeVerdictBar,
  isPlainJsonData,
  type GapOutcomeVerdictBar,
  type RatifiedGapOutcomeVerdictBar,
} from './gapOutcomeVerdictPolicy';
import {
  APPROVED_CITATIONS_V1,
  APPROVED_OBSERVER_CALIBRATION_V1,
  APPROVED_PATTERN_FORMATION_V1,
} from './learningPolicyApprovedV1';
import { APPROVED_LESSON_POLICY_V2, APPROVED_LESSON_POLICY_V2_CITATIONS } from './lessonPolicyApprovedV2';
import type { ApprovedLessonPolicySet, RatifiedLessonBar } from './lessonPolicyConverter';

// The bars the learning loop's evaluators read (lane L49). Jason 2026-10-18,
// Q3 "Needs to be backed by research", then his approval of the threshold
// research (Documents\PPBF-overwatch\research\HABIT-AND-LESSON-THRESHOLDS-
// 2026-10-18.md, sections 1-8; picks "A: Adopt as written", "A: Those three",
// "A: Not until calibrated"). Three kinds:
//   pattern_formation     when a behaviour is emerging, a pattern, established
//   athlete_lesson        when a lesson improved, likely worked, worked
//   observer_calibration  when a coach pair's reports are trusted to count
// (and a fourth, below, that is not the learning loop's).
// A bar is stored only with its cited sources, and only the organization
// admin's ratification puts one in force (Jason 2026-10-18, "A: Gym admin only
// (Rec.)"). Each version keeps who signed which numbers, when,
// on what evidence; a new version supersedes the last rather than editing it.
// The approved numbers are in learningPolicyApprovedV1.ts, waiting to be
// ratified; nothing here applies them, and the save refuses any others. The
// lesson bar is the exception: the save takes only the v2 set, the v1 bar with
// its engine fields (lessonPolicyApprovedV2.ts, OD-2026-12-27-006), because the
// v1 bar alone converts to nothing (SIA-07; D5 of OD-2026-12-20-004). App
// Overwatch opened the save to it (#3013 comment 8122290124); no screen sends it
// until the lesson evaluator is built (8125884498).
//
// A fourth kind, gap_outcome_verdict (SHADOW U5 step 4): the v2 gap-outcome
// verdict bar, NAP floor 0.96 and |Kendall tau| ceiling 0.9, for Rule 7 energy
// gap outcomes only (OD-2026-12-23-001; D2 and D5 of OD-2026-12-20-004). It is
// kept in the same table and ratified the same way, but it is not one of the
// learning loop's PolicyKinds: barFor and the pattern engine never shape or
// read it (and the engine's fingerprint, knowledgeLadderWriter.ts, is
// unchanged). Its approved set and its own gate are
// gapOutcomeVerdictApprovedV2.ts and gapOutcomeVerdictPolicy.ts; it is off
// until an organization admin ratifies it here, and its reader (gapOutcome.ts)
// converts the stored record again.

export const POLICY_KINDS = ['pattern_formation', 'athlete_lesson', 'observer_calibration'] as const;
export type PolicyKind = (typeof POLICY_KINDS)[number];

export const GAP_OUTCOME_VERDICT_KIND = 'gap_outcome_verdict';
/** Every kind the table stores and the save knows. */
export const RATIFIABLE_KINDS = [...POLICY_KINDS, GAP_OUTCOME_VERDICT_KIND] as const;
export type RatifiableKind = (typeof RATIFIABLE_KINDS)[number];

export const PATTERN_TIERS = ['emerging', 'pattern', 'established'] as const;
export type PatternTier = (typeof PATTERN_TIERS)[number];

export const LESSON_LABELS = ['improved_after', 'likely_worked', 'worked_replicated'] as const;
export type LessonLabel = (typeof LESSON_LABELS)[number];

export interface PatternTierBar {
  /** Sessions with a coded chance (present or absent), one data point each (P1). */
  minimumSessions: number;
  /** Coded chances in all, misses counted (P2). */
  minimumCodedChances: number;
  /** Share of coded chances where the behaviour showed, 0-1 (P2). */
  minimumShare: number;
  /** Distinct contexts (drill, bag, pads, sparring); 1 = context-specific (P3). */
  minimumContexts: number;
  /** First-to-last day span of the evidence (P4). */
  minimumSpanDays: number;
  /**
   * Who must have seen it (P5). Coaches, each with a number of sessions and
   * whether the coaches must agree; or, in their place, a share of the
   * pattern's sessions double-coded -- and agreeing, by that route's own
   * definition. Null where a tier has no such route or minimum.
   */
  observers: {
    minimumCoaches: number;
    minimumSessionsPerCoach: number | null;
    coachesMustAgree: boolean;
    orDoubleCodedShare: number | null;
  };
  /** The pattern lapses when this many latest coded chances in a row all missed (P6). */
  lapseAfterMisses: number;
}

export interface PatternFormationBar {
  /** Evidence older than this stops counting as current (P4). */
  currentWithinDays: number;
  tiers: Record<PatternTier, PatternTierBar>;
}

export interface AthleteLessonBar {
  /** Points before the lesson (W1) and after it (W2). */
  baselinePoints: number;
  afterPoints: number;
  /** The effect rule on the numbers (W4). */
  effectRule: { method: 'conservative_dual_criterion'; shiftSd: number; alpha: number; immediacyFirstPoints: number };
  /** Baseline already improving: its trend screen (W6). */
  baselineTrendScreenMaxNap: number;
  /** The lesson was delivered as planned before anything is credited to it (W6). */
  requireDeliveryRecorded: boolean;
  /** The same observers, timing and measure in every phase (W6). */
  requireSameObserversAndTiming: boolean;
  /** The first delayed probe: at least this long after, within this many days (C1). */
  delayedProbe: { minimumHours: number; withinDays: number };
  /** Demonstrations each label needs, and whether staggered starts and the probe are required (W3). */
  labels: Record<LessonLabel, { demonstrations: number; staggered: boolean; delayedProbe: boolean }>;
  /** Follow-up re-checks after a lesson, in weeks (C2); passing them all counts it stuck (C5). */
  followUpWeeks: number[];
  /** Regression: this many coded chances in a row back inside the baseline range (C3)... */
  regressionAfterConsecutive: number;
  /** ...or the effect rule no longer holding on the latest points (C3). */
  regressionWhenEffectRuleFails: boolean;
  /** A re-check is due after this many days away (C4). */
  recheckAfterAbsenceDays: number;
}

export interface ObserverCalibrationBar {
  /** Per behaviour, per coach pair (R1). */
  minimumAgreement: number;
  minimumKappa: number;
  /** Paired judgments before the figure is trusted (R2). */
  minimumPairedJudgments: number;
  /** Ongoing double-coded share of sessions (R3), in every phase or pooled. */
  ongoingDoubleCodedShare: number;
  ongoingDoubleCodedScope: 'every_phase' | 'overall';
  /** A pair below the bar (R4) and a pair never calibrated (Jason 2026-10-18, 3A): visible, building nothing. */
  belowBar: 'stop_counting';
  uncalibrated: 'unverified';
}

export type LearningBar = PatternFormationBar | AthleteLessonBar | ObserverCalibrationBar;
/** What a stored row of any kind holds. */
export type StoredBar = LearningBar | GapOutcomeVerdictBar | ApprovedLessonPolicySet;

export interface Citation {
  source: string;
  note?: string;
}

export interface LearningPolicyRow {
  policy_id: string;
  policy_kind: RatifiableKind;
  version: number;
  parameters: StoredBar;
  citations: Citation[];
  ratified_by_account_id: string;
  ratified_by_role: string;
  ratified_at: string;
  status: 'active' | 'superseded';
  supersedes_policy_id: string | null;
}

const MAX_CITATIONS = 20;

/** The cited sources, each naming one; refused with the reason otherwise. */
export function citationsFrom(raw: unknown): Citation[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ValidationError('A bar needs at least one cited source.');
  }
  if (raw.length > MAX_CITATIONS) throw new ValidationError(`A bar cites at most ${MAX_CITATIONS} sources.`);
  return raw.map((item) => {
    const source = typeof item?.source === 'string' ? item.source.trim() : '';
    if (!source || source.length > 500) {
      throw new ValidationError('Each citation names its source, in at most 500 characters.');
    }
    if (item.note !== undefined && (typeof item.note !== 'string' || item.note.length > 1000)) {
      throw new ValidationError('A citation note is text of at most 1000 characters.');
    }
    return item.note ? { source, note: item.note.trim() } : { source };
  });
}

// ── shape checks: exact keys, and each value of its kind ────────────────────

type Check = (value: unknown, at: string) => void;

function fail(at: string, what: string): never {
  throw new ValidationError(`${at} must be ${what}.`);
}

const wholeAtLeast = (minimum: number): Check => (value, at) => {
  if (!Number.isInteger(value) || (value as number) < minimum) fail(at, `a whole number of at least ${minimum}`);
};
const positive: Check = (value, at) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) fail(at, 'a positive number');
};
const share: Check = (value, at) => {
  if (typeof value !== 'number' || !(value > 0 && value <= 1)) fail(at, 'a share above 0 and at most 1');
};
const shareOrNull: Check = (value, at) => {
  if (value !== null) share(value, at);
};
const wholeOrNull: Check = (value, at) => {
  if (value !== null) wholeAtLeast(1)(value, at);
};
/** Strictly between the two bounds. */
const between = (low: number, high: number): Check => (value, at) => {
  if (typeof value !== 'number' || !(value > low && value < high)) fail(at, `a number above ${low} and below ${high}`);
};
const oneOf = (...allowed: string[]): Check => (value, at) => {
  if (typeof value !== 'string' || !allowed.includes(value)) fail(at, `one of ${allowed.map((v) => `'${v}'`).join(', ')}`);
};
const flag: Check = (value, at) => {
  if (typeof value !== 'boolean') fail(at, 'true or false');
};
const literal = (expected: string): Check => (value, at) => {
  if (value !== expected) fail(at, `'${expected}'`);
};

function object(spec: Record<string, Check>): Check {
  return (value, at) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(at, 'an object');
    const given = Object.keys(value as object);
    const expected = Object.keys(spec);
    const missing = expected.filter((key) => !given.includes(key));
    const extra = given.filter((key) => !expected.includes(key));
    if (missing.length > 0 || extra.length > 0) {
      fail(at, `exactly ${expected.join(', ')}`
        + (missing.length > 0 ? ` (missing ${missing.join(', ')})` : '')
        + (extra.length > 0 ? ` (not a field: ${extra.join(', ')})` : ''));
    }
    for (const key of expected) spec[key]((value as Record<string, unknown>)[key], `${at}.${key}`);
  };
}

const ascendingWeeks: Check = (value, at) => {
  if (!Array.isArray(value) || value.length === 0) fail(at, 'a list of weeks');
  (value as unknown[]).forEach((week, index) => wholeAtLeast(1)(week, `${at}[${index}]`));
  const weeks = value as number[];
  if (weeks.some((week, index) => index > 0 && week <= weeks[index - 1])) fail(at, 'weeks in rising order');
};

const TIER: Check = object({
  minimumSessions: wholeAtLeast(1),
  minimumCodedChances: wholeAtLeast(1),
  minimumShare: share,
  minimumContexts: wholeAtLeast(1),
  minimumSpanDays: wholeAtLeast(0),
  observers: object({
    minimumCoaches: wholeAtLeast(1),
    minimumSessionsPerCoach: wholeOrNull,
    coachesMustAgree: flag,
    orDoubleCodedShare: shareOrNull,
  }),
  lapseAfterMisses: wholeAtLeast(1),
});

const SHAPES: Record<PolicyKind, Check> = {
  pattern_formation: object({
    currentWithinDays: wholeAtLeast(1),
    tiers: object(Object.fromEntries(PATTERN_TIERS.map((tier) => [tier, TIER]))),
  }),
  athlete_lesson: object({
    baselinePoints: wholeAtLeast(1),
    afterPoints: wholeAtLeast(1),
    effectRule: object({
      method: literal('conservative_dual_criterion'),
      shiftSd: positive,
      // A one-tailed test against a coin flip: at or above 0.5 it would pass anything.
      alpha: between(0, 0.5),
      immediacyFirstPoints: wholeAtLeast(1),
    }),
    baselineTrendScreenMaxNap: share,
    requireDeliveryRecorded: flag,
    requireSameObserversAndTiming: flag,
    delayedProbe: object({ minimumHours: wholeAtLeast(1), withinDays: wholeAtLeast(1) }),
    labels: object(Object.fromEntries(LESSON_LABELS.map((label) => [
      label, object({ demonstrations: wholeAtLeast(1), staggered: flag, delayedProbe: flag }),
    ]))),
    followUpWeeks: ascendingWeeks,
    regressionAfterConsecutive: wholeAtLeast(1),
    regressionWhenEffectRuleFails: flag,
    recheckAfterAbsenceDays: wholeAtLeast(1),
  }),
  observer_calibration: object({
    minimumAgreement: share,
    // Below 1, as the reliability library requires (patterns/inference/reliability.ts).
    minimumKappa: between(0, 1),
    minimumPairedJudgments: wholeAtLeast(2),
    ongoingDoubleCodedShare: share,
    ongoingDoubleCodedScope: oneOf('every_phase', 'overall'),
    belowBar: literal('stop_counting'),
    uncalibrated: literal('unverified'),
  }),
};

/** Each harder tier asks at least as much as the one below it, and lapses no slower. */
function assertTiersRise(bar: PatternFormationBar): void {
  const rising: (keyof PatternTierBar)[] = [
    'minimumSessions', 'minimumCodedChances', 'minimumShare', 'minimumContexts', 'minimumSpanDays',
  ];
  for (let index = 1; index < PATTERN_TIERS.length; index += 1) {
    const lower = bar.tiers[PATTERN_TIERS[index - 1]];
    const higher = bar.tiers[PATTERN_TIERS[index]];
    for (const field of rising) {
      if ((higher[field] as number) < (lower[field] as number)) {
        fail(`tiers.${PATTERN_TIERS[index]}.${field}`, `at least the ${PATTERN_TIERS[index - 1]} tier's`);
      }
    }
    if (higher.lapseAfterMisses > lower.lapseAfterMisses) {
      fail(`tiers.${PATTERN_TIERS[index]}.lapseAfterMisses`, `at most the ${PATTERN_TIERS[index - 1]} tier's`);
    }
    // Who must have seen it asks no less either: no fewer coaches, no fewer
    // sessions each, no agreement dropped, and a double-coded route no looser
    // where both tiers have one.
    const at = `tiers.${PATTERN_TIERS[index]}.observers`;
    const below = `the ${PATTERN_TIERS[index - 1]} tier's`;
    if (higher.observers.minimumCoaches < lower.observers.minimumCoaches) fail(`${at}.minimumCoaches`, `at least ${below}`);
    if ((higher.observers.minimumSessionsPerCoach ?? 0) < (lower.observers.minimumSessionsPerCoach ?? 0)) {
      fail(`${at}.minimumSessionsPerCoach`, `at least ${below}`);
    }
    if (lower.observers.coachesMustAgree && !higher.observers.coachesMustAgree) fail(`${at}.coachesMustAgree`, `true, as ${below} is`);
    if (higher.observers.orDoubleCodedShare !== null && lower.observers.orDoubleCodedShare !== null
        && higher.observers.orDoubleCodedShare < lower.observers.orDoubleCodedShare) {
      fail(`${at}.orDoubleCodedShare`, `at least ${below}`);
    }
    // A double-coded route a harder tier adds is two coders on the same
    // attempts, with no sessions-per-coach count: no easier than a lower tier
    // that asks for no more than two coaches and one session each, but easier
    // than one that asks for more -- so not allowed then.
    if (higher.observers.orDoubleCodedShare !== null && lower.observers.orDoubleCodedShare === null
        && (lower.observers.minimumCoaches > 2 || (lower.observers.minimumSessionsPerCoach ?? 0) > 1)) {
      fail(
        `${at}.orDoubleCodedShare`,
        `null while ${below} asks for more than two coaches, or more than one session each, with no such route`,
      );
    }
  }
  // Evidence must be able to stay current for the longest span a tier asks for,
  // or that tier could never be reached.
  const longest = Math.max(...PATTERN_TIERS.map((tier) => bar.tiers[tier].minimumSpanDays));
  if (bar.currentWithinDays < longest) fail('currentWithinDays', `at least the longest tier span (${longest} days)`);
}

/**
 * Each stronger label needs more demonstrations than the one below it and
 * keeps its conditions; and every rule can be met at all.
 */
function assertLessonBarCoherent(bar: AthleteLessonBar): void {
  for (let index = 1; index < LESSON_LABELS.length; index += 1) {
    const lower = bar.labels[LESSON_LABELS[index - 1]];
    const higher = bar.labels[LESSON_LABELS[index]];
    const at = `labels.${LESSON_LABELS[index]}`;
    if (higher.demonstrations <= lower.demonstrations) fail(`${at}.demonstrations`, `more than ${LESSON_LABELS[index - 1]}'s`);
    if (lower.staggered && !higher.staggered) fail(`${at}.staggered`, `true, as ${LESSON_LABELS[index - 1]}'s is`);
    if (lower.delayedProbe && !higher.delayedProbe) fail(`${at}.delayedProbe`, `true, as ${LESSON_LABELS[index - 1]}'s is`);
  }
  if (bar.effectRule.immediacyFirstPoints > bar.afterPoints) {
    fail('effectRule.immediacyFirstPoints', `at most afterPoints (${bar.afterPoints})`);
  }
  if (bar.delayedProbe.minimumHours >= bar.delayedProbe.withinDays * 24) {
    fail('delayedProbe.minimumHours', `less than withinDays in hours (${bar.delayedProbe.withinDays * 24})`);
  }
}

/** The bar exactly as its kind is shaped, with its tiers and labels in order; refused with the reason. */
export function barFor(kind: PolicyKind, raw: unknown): LearningBar {
  SHAPES[kind](raw, 'parameters');
  if (kind === 'pattern_formation') assertTiersRise(raw as PatternFormationBar);
  if (kind === 'athlete_lesson') assertLessonBarCoherent(raw as AthleteLessonBar);
  return raw as LearningBar;
}

// Only the numbers and sources Jason approved may be put in force: OD-2026-10-18-003
// ("A: Gym admin only (Rec.)") lets the gym admin "put the approved numbers in
// force", not choose new ones. A different bar needs his approval and a code
// change that adds it here.
const APPROVED_BARS: Record<Exclude<PolicyKind, 'athlete_lesson'>, { parameters: LearningBar; citations: Citation[] }> = {
  pattern_formation: { parameters: APPROVED_PATTERN_FORMATION_V1, citations: APPROVED_CITATIONS_V1.pattern_formation },
  observer_calibration: { parameters: APPROVED_OBSERVER_CALIBRATION_V1, citations: APPROVED_CITATIONS_V1.observer_calibration },
};

/**
 * Refused unless the bar and its sources are exactly the approved ones for its
 * kind; returns what is stored. The gap-outcome bar goes through its own gate
 * (gapOutcomeVerdictPolicy.ts assertApprovedGapOutcomeVerdictBar): bar and
 * sources together exactly one approved set, as plain data with no other key,
 * at no looser or stricter number and in no other scope (its scope, Rule 7
 * energy, 1-5, exclude_trigger, 5 and 5, is part of the bar). It is judged on
 * what was sent, not on a barFor or citationsFrom copy, and what is stored is
 * the approved set itself, never the caller's object. The lesson bar is judged
 * and stored the same way: only the v2 set, the bar with its engine fields, as
 * plain data (the same JSON gate).
 */
export function assertApprovedBar(
  kind: RatifiableKind,
  parameters: unknown,
  citations: unknown,
): { parameters: StoredBar; citations: Citation[] } {
  if (kind === GAP_OUTCOME_VERDICT_KIND) {
    const approved = assertApprovedGapOutcomeVerdictBar(parameters, citations);
    return { parameters: approved.bar, citations: [...approved.citations] };
  }
  if (kind === 'athlete_lesson') {
    // Plain data first, so nothing compared below can read differently later (#3013 comment 8129310674).
    if (!isPlainJsonData(parameters) || !isPlainJsonData(citations)
      || !isDeepStrictEqual(parameters, APPROVED_LESSON_POLICY_V2) || !isDeepStrictEqual(citations, APPROVED_LESSON_POLICY_V2_CITATIONS)) {
      throw new ValidationError('Only the approved v2 lesson bar and its cited sources can be put in force (OD-2026-12-27-006).');
    }
    return { parameters: APPROVED_LESSON_POLICY_V2, citations: [...APPROVED_LESSON_POLICY_V2_CITATIONS] };
  }
  const approved = APPROVED_BARS[kind];
  if (!isDeepStrictEqual(parameters, approved.parameters)) {
    throw new ValidationError('Only the approved numbers can be put in force (OD-2026-10-18-003).');
  }
  if (!isDeepStrictEqual(citations, citationsFrom(approved.citations))) {
    throw new ValidationError('Only the approved cited sources can be put in force (OD-2026-10-18-003).');
  }
  return { parameters: parameters as LearningBar, citations: citations as Citation[] };
}

const FIELDS = `policy_id, policy_kind, version, parameters, citations, ratified_by_account_id, ratified_by_role,
  ratified_at, status, supersedes_policy_id`;

/** Every version of every bar this gym has ratified, newest first per kind. */
export async function listLearningPolicies(organizationId: string): Promise<LearningPolicyRow[]> {
  return query<LearningPolicyRow>(
    `select ${FIELDS} from pilot.learning_policies
      where organization_id = $1
      order by policy_kind, version desc`,
    [organizationId],
  );
}

/** The bars in force for this gym: at most one per kind (idx_learning_policies_one_active). */
export async function listActiveLearningPolicies(organizationId: string): Promise<LearningPolicyRow[]> {
  return query<LearningPolicyRow>(
    `select ${FIELDS} from pilot.learning_policies
      where organization_id = $1 and status = 'active'
      order by policy_kind`,
    [organizationId],
  );
}

/**
 * The gym's gap-outcome verdict ratification in force, as its reader takes it
 * (gapOutcome.ts assessGapOutcome, which converts it again against each gap's
 * own scope and the approved sets), or null: none ratified means the bar is off.
 * Takes this gym's rows (listActiveLearningPolicies); the bar names its version.
 */
export function gapOutcomeVerdictInForce(policies: readonly LearningPolicyRow[]): RatifiedGapOutcomeVerdictBar | null {
  const row = policies
    .filter((policy) => policy.policy_kind === GAP_OUTCOME_VERDICT_KIND && policy.status === 'active')
    .sort((left, right) => right.version - left.version)[0];
  if (!row) return null;
  const bar: unknown = row.parameters;
  const version = bar && typeof bar === 'object' ? (bar as { version?: unknown }).version : undefined;
  // timestamptz: node-postgres returns a Date. An unreadable one is passed as it came, for the reader to refuse.
  const at = new Date(row.ratified_at);
  return {
    policyVersion: typeof version === 'string' ? version : '',
    ratifiedByAccountId: row.ratified_by_account_id,
    ratifiedByRole: row.ratified_by_role,
    ratifiedAt: Number.isNaN(at.getTime()) ? String(row.ratified_at) : at.toISOString(),
    bar: row.parameters,
    citations: row.citations,
  };
}

/**
 * The gym's lesson bar in force, as the converter takes it (convertLessonBar,
 * which checks it against the approved sets again), or null: none ratified.
 * Takes this gym's rows (listActiveLearningPolicies). A v1 bar saved before
 * #3009 holds no engine fields; the converter refuses it, naming them. A row of
 * any other shape is passed whole as the bar, which is refused too. Nothing in the app calls this yet.
 */
export function lessonBarInForce(policies: readonly LearningPolicyRow[]): RatifiedLessonBar | null {
  const row = policies
    .filter((policy) => policy.policy_kind === 'athlete_lesson' && policy.status === 'active')
    .sort((left, right) => right.version - left.version)[0];
  if (!row) return null;
  const stored = row.parameters as Partial<ApprovedLessonPolicySet>;
  const isSet = isPlainJsonData(stored) && isDeepStrictEqual(Object.keys(stored).sort(), ['bar', 'engineFields']);
  const at = new Date(row.ratified_at);
  return {
    policyVersion: String(row.version),
    ratifiedByAccountId: row.ratified_by_account_id,
    ratifiedAt: Number.isNaN(at.getTime()) ? String(row.ratified_at) : at.toISOString(),
    bar: isSet ? stored.bar as AthleteLessonBar : row.parameters as AthleteLessonBar,
    engineFields: (isSet && stored.engineFields) || null,
  };
}

export async function ratifyLearningPolicy(input: {
  organizationId: string;
  kind: string;
  parameters: unknown;
  citations: unknown;
  ratifiedByAccountId: string;
  ratifiedByRole: string;
}): Promise<LearningPolicyRow> {
  if (!(RATIFIABLE_KINDS as readonly string[]).includes(input.kind)) {
    throw new ValidationError(`kind must be one of: ${RATIFIABLE_KINDS.join(', ')}.`);
  }
  const kind = input.kind as RatifiableKind;
  // The gap-outcome and lesson bars each have one shape, an approved set, judged on what was sent (OD-2026-12-23-001, OD-2026-12-27-006).
  const { parameters, citations } = kind === GAP_OUTCOME_VERDICT_KIND || kind === 'athlete_lesson'
    ? assertApprovedBar(kind, input.parameters, input.citations)
    : assertApprovedBar(kind, barFor(kind, input.parameters), citationsFrom(input.citations));
  try {
    return await withTransaction(async (client) => {
      // The latest version of this kind, locked: two admins saving at once
      // cannot both build on it.
      const latest = await client.query<{ policy_id: string; version: number; status: string }>(
        `select policy_id, version, status from pilot.learning_policies
          where organization_id = $1 and policy_kind = $2
          order by version desc limit 1
          for update`,
        [input.organizationId, kind],
      );
      const previous = latest.rows[0] ?? null;
      if (previous?.status === 'active') {
        await client.query(
          `update pilot.learning_policies set status = 'superseded'
            where organization_id = $1 and policy_id = $2 and status = 'active'`,
          [input.organizationId, previous.policy_id],
        );
      }
      const inserted = await client.query<LearningPolicyRow>(
        `insert into pilot.learning_policies
           (organization_id, policy_kind, version, parameters, citations, ratified_by_account_id,
            ratified_by_role, supersedes_policy_id)
         values ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8)
         returning ${FIELDS}`,
        [
          input.organizationId, kind, (previous?.version ?? 0) + 1, JSON.stringify(parameters),
          JSON.stringify(citations), input.ratifiedByAccountId, input.ratifiedByRole, previous?.policy_id ?? null,
        ],
      );
      return inserted.rows[0];
    });
  } catch (error) {
    const pgError = error as { code?: string; constraint?: string };
    // Two admins at once, or a version chain someone else moved: a conflict, not a bad request.
    if (pgError.code === '23505'
        || (pgError.code === '23514' && pgError.constraint === 'pilot_learning_policies_version_chain')) {
      throw new ConflictError('The bar was just changed by someone else. Reload and try again.');
    }
    if (pgError.code === '23514' && pgError.constraint === 'pilot_learning_policies_ratifier_of_this_gym') {
      throw new ValidationError('Only an admin of this gym can ratify a bar.');
    }
    if (pgError.code === '23514' && pgError.constraint === 'pilot_learning_policies_citation_source') {
      throw new ValidationError('Each citation names its source.');
    }
    throw error;
  }
}
