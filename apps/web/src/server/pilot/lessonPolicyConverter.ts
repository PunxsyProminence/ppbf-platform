import { isDeepStrictEqual } from 'node:util';
import { isPlainJsonData } from './gapOutcomeVerdictPolicy';
import { barFor, type AthleteLessonBar, type LessonLabel, type PatternTier } from './learningPolicies';
import { APPROVED_LESSON_POLICY_V2 } from './lessonPolicyApprovedV2';
import type { LedgerReviewFacts } from './patterns/fromLedger';
import { assertAthleteLessonPolicy, type AthleteLessonPolicy, type LessonOutcomeReview } from './patterns/lessons';
import {
  assertDualCriterionRule,
  assertSingleCaseDesignPolicy,
  type DualCriterionRule,
  type SingleCaseDesignPolicy,
  type RulingCAssessment,
} from './patterns/inference/singleCase';
import type { InterventionAdherence, InterventionMatchState, PatternEpistemicState } from './patterns/types';

// SHADOW lesson converter (build item 12; docs/current/SHADOW_LESSON_CONVERTER_DESIGN.md).
// Pure: no database, no clock. It turns a ratified lesson bar into the objects
// the engine and test C read, or refuses and says why, and a coach's ledger
// review into the engine's outcome (d2). lessonJudgement.ts uses it for the bar and
// lessonLedgerInputs.ts for the review; lessonEvaluator.ts calls both, and nothing calls that yet.
//
// D2 (OD-2026-12-20-004): the converter holds no number of its own. The six
// engine fields no approved v1 number covers must arrive in the bar it is given;
// a bar without them is refused, never filled. The approved values are in
// lessonPolicyApprovedV2.ts (OD-2026-12-27-006).
//
// Stricter reading, flagged in the PR: the design derives two fields from v1
// (retention window from delayedProbe.minimumHours, retention count from
// labels.likely_worked.delayedProbe). Here every engine field must be stated
// explicitly; the derivation is kept only as a consistency check: the window
// against delayedProbe.minimumHours, and the count against likely_worked's flag.
//
// SCOPE (OD-2026-12-23-001): D4(a) is read as "suggestion outcomes share
// verdict test C, not its numbers". What this converts applies to behaviour
// lessons only; gap outcomes get their own approved, separately scoped policy
// from gapOutcomeVerdictPolicy.ts, and neither can supply the other's values.

const HOURS_PER_DAY = 24;

/** The engine fields the approved v1 bar has no number for (design section 3 and the two verdict fields). */
export interface LessonEngineFields {
  readonly minimumTransferContexts: number;
  readonly retentionWindowDays: number;
  readonly minimumRetentionObservations: number;
  readonly acceptedMatchStates: AthleteLessonPolicy['acceptedMatchStates'];
  readonly minimumNonoverlap: number;
  readonly maximumBaselineTrend: number;
}

const ENGINE_FIELD_NAMES: readonly (keyof LessonEngineFields)[] = [
  'minimumTransferContexts', 'retentionWindowDays', 'minimumRetentionObservations',
  'acceptedMatchStates', 'minimumNonoverlap', 'maximumBaselineTrend',
];

/**
 * The complete policies a gym admin may ratify: the bar and its engine fields
 * together. One today, the v2 set. Adding an entry takes the owner's decision, or
 * an AI call two reviewers agree on (OD-2026-12-20-003), recorded in OWNER_DECISIONS.md first; the v2 set
 * is OD-2026-12-27-006. The v2 gap-outcome values (OD-2026-12-23-001) and item
 * 8b's plain-series 0.88/0.2 are not entries. Any other bar or fields are
 * refused: ENGINE_FIELDS_NOT_APPROVED, unless an earlier check already names why.
 * Deeply frozen: it cannot be changed
 * at runtime. Tests of other values use `convertLessonBarWith`.
 */
export interface ApprovedLessonPolicySet {
  readonly bar: AthleteLessonBar;
  readonly engineFields: LessonEngineFields;
}

export const APPROVED_LESSON_POLICY_SETS: readonly ApprovedLessonPolicySet[] = Object.freeze([APPROVED_LESSON_POLICY_V2]);

export interface RatifiedLessonBar {
  readonly policyVersion: string;
  readonly ratifiedByAccountId: string;
  readonly ratifiedAt: string;
  readonly bar: AthleteLessonBar;
  /** Absent on v1; a v2 bar carries them. */
  readonly engineFields?: Partial<LessonEngineFields> | null;
}

export interface ConvertedLessonPolicies {
  /** The behaviour-lesson path only: test C's objects plus the engine's lesson policy. */
  readonly behaviourLesson: Readonly<{
    use: 'behaviour_lesson';
    verdictPolicy: SingleCaseDesignPolicy;
    dualCriterionRule: DualCriterionRule;
    lessonPolicy: AthleteLessonPolicy;
  }>;
  /** D3: the existing label names with the bar's own conditions; read by the label step (lessonLabelStep.ts), not the engine. */
  readonly labelRules: LessonLabelRules;
}

/** What gives a label, takes it back and says a re-check is due: the bar's own fields, unchanged. */
export type LessonLabelRules = Readonly<Pick<AthleteLessonBar,
  'labels' | 'delayedProbe' | 'followUpWeeks' | 'regressionAfterConsecutive' | 'regressionWhenEffectRuleFails' | 'recheckAfterAbsenceDays'>>;

export type LessonBarConversion =
  | { readonly state: 'converted'; readonly policies: ConvertedLessonPolicies }
  | { readonly state: 'refused'; readonly reasons: readonly string[]; readonly missingFields: readonly string[] };

function refuse(reasons: string[], missingFields: string[] = []): LessonBarConversion {
  return Object.freeze({ state: 'refused' as const, reasons: Object.freeze(reasons), missingFields: Object.freeze(missingFields) });
}

/** The three objects the engine and test C read, from one bar and its engine fields. */
function enginePolicies(
  input: Pick<RatifiedLessonBar, 'policyVersion' | 'ratifiedByAccountId' | 'ratifiedAt'>,
  bar: AthleteLessonBar,
  fields: LessonEngineFields,
) {
  const verdictPolicy: SingleCaseDesignPolicy = {
    policyVersion: input.policyVersion,
    ratifiedByAccountId: input.ratifiedByAccountId,
    ratifiedAt: input.ratifiedAt,
    minimumBaselineObservations: bar.baselinePoints,
    minimumTreatmentObservations: bar.afterPoints,
    minimumNonoverlap: fields.minimumNonoverlap,
    maximumBaselineTrend: fields.maximumBaselineTrend,
    significanceLevel: bar.effectRule?.alpha,
  };
  const dualCriterionRule: DualCriterionRule = {
    baselinePoints: bar.baselinePoints,
    afterPoints: bar.afterPoints,
    shiftSd: bar.effectRule?.shiftSd,
    alpha: bar.effectRule?.alpha,
    immediacyFirstPoints: bar.effectRule?.immediacyFirstPoints,
    baselineTrendScreenMaxNap: bar.baselineTrendScreenMaxNap,
  };
  const lessonPolicy: AthleteLessonPolicy = {
    policyVersion: input.policyVersion,
    ratifiedByAccountId: input.ratifiedByAccountId,
    ratifiedAt: input.ratifiedAt,
    minimumTransferContexts: fields.minimumTransferContexts,
    retentionWindowDays: fields.retentionWindowDays,
    minimumRetentionObservations: fields.minimumRetentionObservations,
    requireHumanReviewedOutcome: true,
    acceptedMatchStates: fields.acceptedMatchStates,
  };
  return { verdictPolicy, dualCriterionRule, lessonPolicy };
}

/** Never throws: anything unusable is a refusal, so callers abstain. Reads only the frozen approved registry. */
export function convertLessonBar(input: RatifiedLessonBar | null | undefined): LessonBarConversion {
  return convertLessonBarWith(input, APPROVED_LESSON_POLICY_SETS);
}

/**
 * @internal Test support only: the same conversion against a caller-supplied
 * registry. Not exported from the patterns index and not for app code; the
 * public `convertLessonBar` always uses the frozen production registry.
 */
export function convertLessonBarWith(
  input: RatifiedLessonBar | null | undefined,
  approvedSets: readonly ApprovedLessonPolicySet[],
): LessonBarConversion {
  if (input === null || input === undefined) return refuse(['NO_RATIFIED_BAR']);
  // Before anything is read: no getter and no proxy, so a value checked below is the value used (#3013 comment 8129310674).
  if (!isPlainJsonData(input)) return refuse(['NOT_PLAIN_DATA']);
  if (typeof input !== 'object' || !input.bar || typeof input.bar !== 'object') {
    return refuse(['NO_RATIFIED_BAR']);
  }
  const { bar } = input;
  const given = (input.engineFields ?? {}) as Record<string, unknown>;
  const missing = ENGINE_FIELD_NAMES.filter((name) => given[name] === undefined || given[name] === null);
  if (missing.length > 0) {
    return refuse([`ENGINE_FIELDS_MISSING: ${missing.join(', ')}`], [...missing]);
  }
  const fields = given as unknown as LessonEngineFields;
  const reasons: string[] = [];

  // The bar must be exactly shaped (labels, follow-up weeks, effect method, coherence): the ratification validator.
  try {
    barFor('athlete_lesson', bar);
  } catch (error) {
    return refuse([`BAR_INVALID: ${error instanceof Error ? error.message : 'invalid bar'}`]);
  }

  // The engine requires a recorded delivery unconditionally; a bar that waives it cannot be honoured.
  if (bar.requireDeliveryRecorded !== true) reasons.push('DELIVERY_RECORD_CANNOT_BE_WAIVED');
  // So is the check that the same coaches recorded before and after, at the same time of day (lessons.ts).
  if (bar.requireSameObserversAndTiming !== true) reasons.push('SAME_OBSERVERS_CANNOT_BE_WAIVED');
  // A retention count rests on likely_worked's delayed probe (design 3b). barFor
  // has already refused a stronger label that drops the probe a weaker one needs,
  // so this flag speaks for worked_replicated too. How large the count may be is
  // the approved set's to say; the engine refuses one that is too small.
  if (bar.labels.likely_worked.delayedProbe !== true) reasons.push('RETENTION_COUNT_DISAGREES_WITH_DELAYED_PROBE');
  const minimumHours = bar.delayedProbe?.minimumHours;
  if (!Number.isInteger(minimumHours) || (minimumHours as number) % HOURS_PER_DAY !== 0) {
    reasons.push('PROBE_HOURS_NOT_WHOLE_DAYS');
  } else if ((minimumHours as number) / HOURS_PER_DAY !== fields.retentionWindowDays) {
    reasons.push('RETENTION_WINDOW_DISAGREES_WITH_DELAYED_PROBE');
  }
  if (reasons.length > 0) return refuse(reasons);

  // Approval provenance: this exact bar with these exact engine fields must be an approved set.
  const approved = approvedSets.find((set) => (
    isDeepStrictEqual(set.bar, bar) && isDeepStrictEqual(set.engineFields, fields)
  ));
  let policies: ReturnType<typeof enginePolicies>;
  try {
    // Read once, so what is checked is what is returned.
    const signed = { policyVersion: input.policyVersion, ratifiedByAccountId: input.ratifiedByAccountId, ratifiedAt: input.ratifiedAt };
    // The numbers are the approved set's, never the caller's object. An unapproved set is still checked, for its reason.
    policies = enginePolicies(signed, approved?.bar ?? bar, approved?.engineFields ?? fields);
    assertSingleCaseDesignPolicy(policies.verdictPolicy);
    assertDualCriterionRule(policies.dualCriterionRule);
    assertAthleteLessonPolicy(policies.lessonPolicy);
  } catch (error) {
    return refuse([`ENGINE_REFUSED: ${error instanceof Error ? error.message : 'invalid policy'}`]);
  }
  if (!approved) return refuse(['ENGINE_FIELDS_NOT_APPROVED']);
  const { verdictPolicy, dualCriterionRule, lessonPolicy } = policies;
  return Object.freeze({
    state: 'converted' as const,
    policies: Object.freeze({
      behaviourLesson: Object.freeze({
        use: 'behaviour_lesson' as const,
        verdictPolicy: Object.freeze(verdictPolicy),
        dualCriterionRule: Object.freeze(dualCriterionRule),
        lessonPolicy: Object.freeze(lessonPolicy),
      }),
      labelRules: Object.freeze({
        labels: approved.bar.labels,
        delayedProbe: approved.bar.delayedProbe,
        followUpWeeks: approved.bar.followUpWeeks,
        regressionAfterConsecutive: approved.bar.regressionAfterConsecutive,
        regressionWhenEffectRuleFails: approved.bar.regressionWhenEffectRuleFails,
        recheckAfterAbsenceDays: approved.bar.recheckAfterAbsenceDays,
      }),
    }),
  });
}

/** The labels' words, as the owner picked them (OWNER_DECISIONS.md, question "Lesson result"). */
const LABEL_WORDS: Readonly<Record<LessonLabel, string>> = {
  improved_after: 'Improved after lesson',
  likely_worked: 'Likely worked',
  worked_replicated: 'Worked, replicated',
};

/** What a label adds for each way a lesson can have been delivered; null adds nothing. */
const DELIVERY_WORDS: ReadonlyMap<unknown, string | null> = new Map<InterventionAdherence, string | null>([
  ['delivered_as_planned', null],
  ['under_delivered', 'a lesson was under-delivered'],
  ['delivered_with_deviations', 'a lesson was delivered with deviations'],
]);

/**
 * A lesson label in words, saying so when a lesson behind it was under-delivered
 * or delivered with deviations (design section 4). Words only: no threshold, and
 * no change to any verdict. Nothing shows it yet.
 *
 * `adherences` holds one entry for each lesson behind the label, as the ledger
 * recorded it, because the stronger labels rest on several. The caller must pass
 * all of them: the count is not checked here. Null for no label it knows, for no
 * lesson, or when any of them is not a recorded delivery ("not_delivered",
 * "unknown", absent, or no ledger word): the engine blocks such a lesson, so no
 * label may rest on it.
 */
export function lessonLabelText(
  label: LessonLabel,
  adherences: readonly (InterventionAdherence | null | undefined)[],
): string | null {
  // Array.from, because every() skips an empty slot and would let it pass as delivered.
  const allRecorded = adherences.length > 0 && Array.from(adherences).every((adherence) => DELIVERY_WORDS.has(adherence));
  if (!Object.hasOwn(LABEL_WORDS, label) || !allRecorded) return null;
  const said = [...DELIVERY_WORDS].flatMap(([adherence, words]) => (
    words !== null && adherences.some((given) => given === adherence) ? [words] : []
  ));
  return said.length > 0 ? `${LABEL_WORDS[label]} (${said.join('; ')})` : LABEL_WORDS[label];
}

/**
 * d2 (docs/current/SHADOW_LESSON_BAR_V2.md section 7): the match state a coach's
 * ledger review gives, by the first row of that section's table that fits. Null
 * means the review supports no state yet, and the engine blocks it.
 */
export function matchStateFromReview(
  { hypothesisResult, performanceResult }: Pick<LedgerReviewFacts, 'hypothesisResult' | 'performanceResult'>,
): InterventionMatchState | null {
  if (hypothesisResult === 'confounded') return 'confounded';
  if (hypothesisResult === 'contradicted' || performanceResult === 'unchanged' || performanceResult === 'declined') return 'miss';
  if (hypothesisResult === 'unresolved' || hypothesisResult === 'insufficient_evidence' || performanceResult === 'unknown') return null;
  return hypothesisResult === 'supported' && performanceResult === 'improved' ? 'match' : 'partial';
}

/**
 * The ledger review as the engine's outcome. Both raw answers go with the state,
 * so the engine raises every blocker the review earns, not only the state's.
 */
export function lessonOutcomeFromReview(review: LedgerReviewFacts): LessonOutcomeReview {
  return Object.freeze({
    outcomeId: review.reviewId,
    interventionId: review.executionId,
    matchState: matchStateFromReview(review),
    reviewedByAccountId: review.reviewedByAccountId,
    reviewedAt: review.reviewedAt,
    hypothesisResult: review.hypothesisResult,
    performanceResult: review.performanceResult,
  });
}

/**
 * D23: only the `established` tier, under the bar in force and from a current
 * snapshot, is ESTABLISHED_IN_CONTEXT. `pattern`, `emerging`, no tier, no bar in
 * force or a stale snapshot never are (null: not established).
 */
export function establishedInContextFor(input: {
  readonly tier: PatternTier | null | undefined;
  readonly barInForce: boolean;
  readonly snapshotCurrent: boolean;
}): Extract<PatternEpistemicState, 'ESTABLISHED_IN_CONTEXT'> | null {
  return input.tier === 'established' && input.barInForce === true && input.snapshotCurrent === true
    ? 'ESTABLISHED_IN_CONTEXT'
    : null;
}

/**
 * D26: regression only when test C is conclusive and BOTH of its tests say no
 * effect, and the bar counts a failing effect rule. A split verdict
 * (SCD_TESTS_DISAGREE, which ruling C also reports as no_effect_detected), an
 * insufficient or unstable result, and any abstention are never regression.
 */
export function isEffectRuleRegression(
  bar: Pick<AthleteLessonBar, 'regressionWhenEffectRuleFails'>,
  assessment: Pick<RulingCAssessment, 'verdict' | 'singleCase' | 'dualCriterion'> | null | undefined,
): boolean {
  return bar.regressionWhenEffectRuleFails === true
    && !!assessment
    && assessment.verdict === 'no_effect_detected'
    && assessment.singleCase?.verdict === 'no_effect_detected'
    && assessment.dualCriterion?.verdict === 'no_effect';
}
