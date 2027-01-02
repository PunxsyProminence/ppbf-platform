import type { LessonLabel } from './learningPolicies';
import type { JudgedLesson, LessonJudgement } from './lessonJudgement';
import type { LessonLabelStanding, LessonLabelWatch, LessonTakeBack } from './lessonLabelStep';
import type { StoredBehaviourReading } from './patterns/fromStore';
import type { RulingCAssessment } from './patterns/inference/singleCase';

// What a lesson's answer becomes as a row of pilot.knowledge_ladder_snapshots (docs/current/SHADOW_LESSON_CONVERTER_DESIGN.md
// section 8f). Pure. lessonEvaluator.ts asks for it; knowledgeLadderWriter.ts checks it and refuses to save it while lesson rows
// are held (lessonRowsHeld.ts).
//
// THE LABEL IS FILLED ONLY WHILE IT STANDS, and only under the bars it was given under (F2, #3005 comment 8149339760; 8300803865).
// A label taken back, no longer checked or withheld leaves a row with no label that says so.

type LessonAnswer = NonNullable<JudgedLesson['alsoWithheld']>[number];

/** Why a lesson has no answer. The last four are the saving's own: the coach's review is missing, a lesson this behaviour's record no longer holds, and a judging that ran out of time. */
type NotAnswered =
  | Extract<LessonAnswer, { state: 'no_look' }>['reasons'][number]
  | Exclude<Extract<LessonJudgement, { state: 'not_judged' }>['reason'], 'NO_LESSON_BAR_IN_FORCE'>
  | 'REVIEW_MISSING' | 'NOT_BEGUN_BY_REVIEW_POINT' | 'LESSON_ON_ANOTHER_BEHAVIOUR' | 'TIME_LIMIT';

export type LessonRowCode = NotAnswered | LessonLabelStanding['reasons'][number] | Extract<LessonLabelWatch, { state: 'refused' }>['reasons'][number];

/** Every code a lesson's row may hold, once. tsc refuses a code that is none, and one that is missing (NONE_MISSING). */
const CODES = [
  'LESSON_BAR_REFUSED', 'BETTER_IS_NOT_LESS_OFTEN', 'REVIEW_MISSING', 'NOT_BEGUN_BY_REVIEW_POINT', 'LESSON_ON_ANOTHER_BEHAVIOUR', 'TIME_LIMIT',
  'EXECUTION_SUPERSEDED', 'NO_BEHAVIOUR_KEY', 'NO_TRAINED_TASK_CONTEXT', 'NO_ACTUAL_START', 'UNREADABLE_ACTUAL_END',
  'NO_SESSION_BEFORE_LESSON', 'NO_LOOK_YET', 'TOO_MANY_POSSIBLE_LOOKS',
  // The label step: why nothing is said of a label, and why one is not reached (lessonLabelStep.ts).
  'RECORD_OUT_OF_SCOPE', 'SAME_LESSON_TWICE', 'LESSON_NOT_GIVEN', 'TIME_NOT_AFTER_LOOK', 'LOOK_READINGS_NOT_COUNTED', 'LOOK_OUT_OF_DATE',
  'NO_BASELINE_SESSION_COUNTS', 'SAVED_TAKE_BACK_UNREADABLE', 'NOT_LOOKED_AT', 'LESSON_NOT_ELIGIBLE', 'OTHER_BAR_VERSION', 'PATTERN_NOT_STANDING',
  'LESSON_START_UNKNOWN', 'OTHER_LESSON_OPEN', 'OTHER_LESSON_START_UNKNOWN', 'LESSON_NOT_ENDED', 'NO_DELAYED_PROBE_IN_WINDOW',
  'BASELINE_RANGE_REACHES_ZERO', 'DELAYED_PROBE_NOT_HELD', 'DELAYED_PROBE_RESTS_ON_ONE_TIME', 'LESSON_IDENTITY_UNKNOWN', 'ANOTHER_LESSON',
  'NOT_EARLIER', 'TOO_FEW_DEMONSTRATIONS',
  // The record and the tested limits (lessonTestedRange.ts).
  'SESSION_DATED_ACROSS_START', 'SESSION_DATED_DAYS_APART', 'TIER_FIRST_REACHED_UNKNOWN', 'STARTED_LONGER_AFTER_TIER_THAN_TESTED',
  'CODED_MORE_OFTEN_THAN_TESTED', 'BASELINE_SHORTER_THAN_TESTED', 'FEWER_AFTER_POINTS_THAN_TESTED', 'MORE_AFTER_POINTS_THAN_TESTED',
  // The engine (patterns/lessons.ts, patterns/types.ts).
  'SERIES_OBSERVERS_DIFFER', 'SERIES_OBSERVER_UNRECORDED', 'SERIES_TIMING_DIFFERS', 'SERIES_TIMING_UNDEFINED', 'LESSON_ATTEMPT_HELD',
  'LESSON_READING_WITHOUT_VERDICT', 'NO_IMPROVEMENT_IN_TRAINED_SETTING', 'NO_OBSERVATIONS', 'SINGLE_OBSERVATION', 'SINGLE_SESSION',
  'BELOW_POLICY_OCCURRENCES', 'BELOW_POLICY_SESSIONS', 'SINGLE_TASK_CONTEXT', 'BELOW_POLICY_TASK_CONTEXTS', 'CONTROLLED_CONTEXT_ONLY',
  'LIVE_CONTEXT_ONLY', 'FATIGUE_CONTEXT_ONLY', 'FATIGUE_CONTEXT_UNRECORDED', 'SINGLE_OBSERVER', 'AI_ONLY_EVIDENCE', 'SOURCE_QUALITY_FAIL',
  'SOURCE_QUALITY_WARNING', 'NO_VIDEO_CORROBORATION', 'VIDEO_CONTRADICTS_OBSERVER', 'OBSERVER_DISAGREEMENT', 'ATTEMPT_DISPUTED',
  'ATTRIBUTION_NOT_ATHLETE', 'ATTRIBUTION_SPLIT', 'ATTRIBUTION_UNCERTAIN', 'COACH_CUE_IMPLICATED', 'TASK_DESIGN_IMPLICATED',
  'PARTNER_ROLE_IMPLICATED', 'COUNTEREVIDENCE_PRESENT', 'COUNTEREVIDENCE_RIVALS_OCCURRENCE', 'COUNTEREVIDENCE_DOMINATES', 'EVIDENCE_STALE',
  'NO_RECENT_EVIDENCE', 'OBSERVATION_SPAN_TOO_SHORT', 'OBSERVATION_OUTSIDE_PHASE', 'ORGANIZATION_SCOPE_MISMATCH', 'ATHLETE_SCOPE_MISMATCH',
  'BEHAVIOUR_KEY_MISMATCH', 'INVALID_TIMESTAMP', 'DUPLICATE_OBSERVATION_ID', 'SUPERSEDED_OBSERVATION', 'INFERENCE_POLICY_MISSING',
  'POSTERIOR_TOO_WIDE', 'RECURRENCE_RATE_BELOW_POLICY', 'SEQUENTIAL_TEST_REJECTED', 'SEQUENTIAL_TEST_CONTINUE', 'STRATA_DISAGREEMENT',
  'LOAD_STRATUM_IMPLICATED', 'PATTERN_FADING', 'SCD_POLICY_MISSING', 'SCD_PHASE_TOO_SHORT', 'SCD_BASELINE_UNSTABLE', 'SCD_NO_EFFECT_DETECTED',
  'RELIABILITY_POLICY_MISSING', 'MEASUREMENT_UNRELIABLE', 'MEASUREMENT_RELIABILITY_UNKNOWN', 'OBSERVER_SYSTEMATICALLY_DEVIANT',
  'PATTERN_NOT_ESTABLISHED', 'INTERVENTION_NOT_DELIVERED', 'INTERVENTION_DELIVERY_UNRECORDED', 'OUTCOME_UNRESOLVED', 'NO_INTERVENTION',
  'INTERVENTION_NOT_HUMAN_AUTHORIZED', 'OUTCOME_INTERVENTION_MISMATCH', 'OUTCOME_NOT_HUMAN_REVIEWED', 'OUTCOME_CONFOUNDED', 'OUTCOME_MISS',
  'NO_TRANSFER_EVIDENCE', 'NO_RETENTION_EVIDENCE', 'TRANSFER_CONTEXT_NOT_DISTINCT', 'RETENTION_WINDOW_NOT_ELAPSED', 'POST_INTERVENTION_REGRESSION',
] as const satisfies readonly LessonRowCode[];
type Missing = Exclude<LessonRowCode, (typeof CODES)[number]>;
const NONE_MISSING: [Missing] extends [never] ? true : Missing = true;
export const LESSON_ROW_CODES: ReadonlySet<string> = new Set(NONE_MISSING && CODES);

/** One answer, in codes: what a row says, and what each other answer that withheld the label said (design section 8d). */
export interface LessonSaid {
  /** `not_answered`: no look, or no review by a coach yet. Only `standing` may carry a label. */
  readonly standing: 'standing' | 'no_label' | 'taken_back' | 'watch_ended' | 'refused' | 'not_answered';
  /** From the record with its sessions put on one day: its reasons and times are of dates nobody gave, and are not to be shown as what happened. */
  readonly datesMoved: boolean;
  /** Why there is no answer, or why nothing is said of a label (`refused`). Empty for the others: `steps` says why a label is not reached. */
  readonly reasons: readonly LessonRowCode[];
  /** The lessons a refusal is about, by execution id. */
  readonly about: readonly string[];
  /** The labels in the bar's own order, weakest first, each with the lessons that count toward it and why it is not reached. No label word is held here. */
  readonly steps: readonly Pick<LessonLabelStanding, 'state' | 'demonstrations' | 'reasons'>[];
  /** What took the label back. The readings are in `takeBacks`. */
  readonly takenBack: readonly Omit<LessonTakeBack, 'restedOn'>[];
  readonly watchEnded: Extract<LessonLabelWatch, { state: 'watched' }>['watchEnded'];
  /** The earlier lessons behind the label that relapsed since, by execution id. */
  readonly relapsed: readonly string[];
}

/** The bars a lesson was judged under, by policy id. */
export interface LessonBarIds { readonly lesson: string; readonly pattern: string | null; readonly calibration: string | null }

export interface LessonRowEvaluation extends LessonSaid {
  readonly look: { readonly at: string; readonly baselineFrom: string } | null;
  readonly judgedUnder: LessonBarIds;
  /** A label was given to this lesson under `judgedUnder`, now or in an earlier row: it is judged under those bars from then on (8162507533). */
  readonly labelled: boolean;
  /** Whether the pattern was established when the lesson began, under `judgedUnder`. */
  readonly patternEstablishedWhenBegun: boolean;
  /** The other answers that let no label stand, once each. */
  readonly alsoWithheld: readonly LessonSaid[];
  /** Every take-back so far, whole, as the judging gave them: handed in again at the next one, never shown. */
  readonly takeBacks: readonly LessonTakeBack[];
}

export interface LessonColumns {
  readonly interventionId: string;
  readonly outcomeId: string | null;
  readonly patternSnapshotId: string | null;
  readonly label: LessonLabel | null;
  readonly verdicts: null | Readonly<Record<'rulingC' | 'mannWhitneyNap' | 'dualCriterion', string>>;
}

/** A lesson the judging did not answer for: nothing was judged, or this behaviour's record does not hold it now. */
export interface UnjudgedLesson {
  readonly state: 'no_look';
  readonly executionId: string;
  readonly reasons: readonly NotAnswered[];
  readonly datesMoved: false;
  readonly takeBacks: readonly LessonTakeBack[];
}

const NOTHING = { reasons: [], about: [], steps: [], takenBack: [], watchEnded: null, relapsed: [] } as const;

function said(answer: LessonAnswer | UnjudgedLesson): LessonSaid {
  const { datesMoved } = answer;
  if (answer.state === 'no_look') return { ...NOTHING, standing: 'not_answered', datesMoved, reasons: answer.reasons };
  // Nothing of what the readings show is kept before a coach has reviewed the lesson (design section 9).
  if (answer.state === 'review_missing') return { ...NOTHING, standing: 'not_answered', datesMoved, reasons: ['REVIEW_MISSING'] };
  const { watch } = answer;
  if (watch.state === 'refused') return { ...NOTHING, standing: 'refused', datesMoved, reasons: watch.reasons, about: watch.about };
  return {
    ...NOTHING, standing: watch.standing, datesMoved,
    steps: watch.decision.standings.map(({ state, demonstrations, reasons }) => ({ state, demonstrations, reasons })),
    takenBack: watch.takenBack.map(({ rule, week, at, sessionId, datesMoved: moved }) => ({ rule, week, at, sessionId, ...(moved && { datesMoved: moved }) })),
    watchEnded: watch.watchEnded, relapsed: watch.relapsed,
  };
}

/** Before the look or the review a row holds its code and the take-backs: what another judging says would tell of the readings (design section 9). */
export const waits = ({ reasons }: Pick<LessonSaid, 'reasons'>): boolean => reasons.some((reason) => reason === 'NO_LOOK_YET' || reason === 'REVIEW_MISSING');

/** The answers that say something else than the one kept, once each. */
function others(kept: LessonSaid, answer: JudgedLesson | UnjudgedLesson): readonly LessonSaid[] {
  const seen = new Set([JSON.stringify(kept)]);
  return (('alsoWithheld' in answer && answer.alsoWithheld) || []).map(said).filter((each) => seen.size < seen.add(JSON.stringify(each)).size);
}

/**
 * The reports the look compared, less those the table refuses: one revised since, by any report that names it, and one dated after
 * the review point, which a look on moved dates can hold.
 */
function admitted(look: Exclude<LessonAnswer, { state: 'no_look' }>['look'], readings: readonly StoredBehaviourReading[], reviewPoint: string): readonly string[] {
  const { before = [], after = [] } = look.evaluation.compared ?? {};
  const named = new Set([...before, ...after].map((each) => each.observationId));
  const revised = new Set(readings.map((row) => row.supersedes_observation_id));
  return readings.filter(({ observation_id: id, observed_at: at }) => named.has(id) && !revised.has(id) && new Date(at).getTime() <= Date.parse(reviewPoint))
    .map((row) => row.observation_id);
}

/**
 * The lesson's own fields of its row, or null when nothing is to be saved: a lesson with no answer and no row of its own has nothing
 * to replace (N1, #3005 comment 8150056638), unless a take-back was found, which a later night may not find again (8303775239). One with a
 * row gets a row that says why there is no answer now, and its take-backs are carried over.
 */
export function lessonRow({ answer, barsInForce, judgedUnder, ...input }: {
  readonly answer: JudgedLesson | UnjudgedLesson;
  readonly barsInForce: LessonBarIds;
  readonly judgedUnder: LessonBarIds;
  readonly patternEstablishedWhenBegun: boolean;
  /** The coach's review the answer was given with. */
  readonly outcomeId: string | null;
  /** The lesson's current row, if it has one. */
  readonly saved: { readonly labelled: boolean } | null;
  readonly readings: readonly StoredBehaviourReading[];
  readonly reviewPoint: string;
}): { readonly lesson: LessonColumns; readonly admittedObservationIds: readonly string[]; readonly evaluation: LessonRowEvaluation } | null {
  const kept = said(answer);
  if (kept.standing === 'not_answered' && !input.saved && answer.takeBacks.length === 0) return null;
  const inForce = barsInForce.lesson === judgedUnder.lesson && barsInForce.pattern === judgedUnder.pattern && barsInForce.calibration === judgedUnder.calibration;
  const look = answer.state === 'looked' ? answer.look : null;
  const label = inForce && answer.state === 'looked' && answer.watch.state === 'watched' && answer.watch.standing === 'standing' ? answer.watch.decision.label : null;
  const tests = (look?.evaluation.singleCase ?? null) as RulingCAssessment | null;
  return {
    lesson: {
      interventionId: answer.executionId, outcomeId: look && input.outcomeId, patternSnapshotId: look?.patternSnapshotId ?? null, label,
      verdicts: tests && { rulingC: tests.verdict, mannWhitneyNap: tests.singleCase.verdict, dualCriterion: tests.dualCriterion.verdict },
    },
    admittedObservationIds: look ? admitted(look, input.readings, input.reviewPoint) : [],
    evaluation: {
      ...kept, look: look && { at: look.evaluation.evaluatedAt, baselineFrom: look.baselineFrom }, judgedUnder,
      labelled: label !== null || input.saved?.labelled === true, patternEstablishedWhenBegun: input.patternEstablishedWhenBegun,
      alsoWithheld: waits(kept) ? [] : others(kept, answer), takeBacks: answer.takeBacks,
    },
  };
}
