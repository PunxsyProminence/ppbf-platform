import { gymDayIso } from '../../lib/gymTime';
import { LESSON_LABELS, type LessonLabel } from './learningPolicies';
import { isEffectRuleRegression, lessonLabelText, type ConvertedLessonPolicies, type LessonLabelRules } from './lessonPolicyConverter';
import type { LessonRangeBlocker, LessonRecordBlocker } from './lessonTestedRange';
import { collapseToEpisodes, plainOrder } from './patterns/episodes';
import { admitObservations } from './patterns/evidence';
import { buildSessionRateSeries } from './patterns/inference/drift';
import { assessRulingC, type ImprovementDirection } from './patterns/inference/singleCase';
import { seriesObserverBlockers, seriesTimingBlockers, type AthleteLessonEvaluation, type LessonReasonCode } from './patterns/lessons';
import type { BehaviourObservation, InterventionAdherence } from './patterns/types';

// SHADOW lesson labels (build item 12's label step; docs/current/SHADOW_LESSON_CONVERTER_DESIGN.md section 8).
// Pure: no database, no clock, no number of its own. From the engine's results and the converted bar's label rules,
// decideLessonLabel says which label one lesson may carry, or none and why, and watchLessonLabel whether it still stands,
// which follow-ups held, and whether a re-check is due. lessonJudgement.ts asks, for lessonEvaluator.ts, which nothing calls yet
// (shadowChainWiring.test.ts), and no row carries a label.
//
// THE CALLER (the evaluator) hands in every current execution of this behaviour for this athlete, undelivered ones
// included and replaced ones not, each with the engine's result at that lesson's one look, made from the record as it now
// stands. A lesson left out can hide an overlap. A result made for another execution, or before a correction, is caught
// here only when its readings fall on the wrong side of the start, or it was made before the start. The caller also keeps
// the limits in SHADOW_LESSON_BAR_V2.md section 9 (8 sessions from the tier, 5 to 10 after points): they are not checked here.

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const DAYS_PER_WEEK = 7;

/** One current execution of a lesson on the behaviour, as the intervention ledger holds it, with its one look. */
export interface LessonForLabel {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly behaviourKey: string;
  readonly executionId: string;
  /** The exact protocol version (intervention_executions.protocol_id); call A. */
  readonly protocolId: string | null;
  /** actual_start and actual_end, never the plan. */
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly adherence: InterventionAdherence;
  /**
   * True when its protocol names no behaviour, so it may have been a lesson on this one (F11, #3005 comment 8149339760). While it
   * was open at any time from another lesson's start on, that lesson reads it as one with no known start.
   */
  readonly behaviourUnknown?: boolean;
  /** Null until the engine has judged it, whatever the engine said. */
  readonly look: {
    /** The engine's result, with every tested limit the lesson is outside, and a record that contradicts itself, among its blockers (lessonTestedRange.ts). */
    readonly evaluation: Omit<AthleteLessonEvaluation, 'blockers'> & { readonly blockers: readonly (LessonReasonCode | LessonRangeBlocker | LessonRecordBlocker)[] };
    /**
     * The start of the baseline window the look was given (SHADOW_LESSON_BAR_V2.md section 9: 84 gym days back from the last
     * session before the lesson, whether or not that one counts, so a change in who counts never moves it). It is the
     * `baselineFrom` the calibration is judged with too (patterns/lessonCalibration.ts). A full instant, as toISOString writes it.
     */
    readonly baselineFrom: string;
    /**
     * pilot.knowledge_ladder_snapshot_when_begun and pilot.knowledge_ladder_established_when_begun (SIA-23), as they stood
     * when the label was written: a bar replaced later stops a new label, and takes none back.
     */
    readonly patternSnapshotId: string | null;
    readonly patternEstablishedWhenBegun: boolean;
    /** `delayRestsOnOneTime`, below. The judging sets it beside the reasons that may only withhold (lessonJudgement.ts). */
    readonly delayRestsOnOneTime?: boolean;
  } | null;
}

export type LessonLabelReason =
  | 'NOT_LOOKED_AT'
  | 'LESSON_NOT_ELIGIBLE' // the engine's own blockers follow it
  | 'OTHER_BAR_VERSION'
  | 'PATTERN_NOT_STANDING'
  | 'LESSON_START_UNKNOWN'
  | 'LOOK_OUT_OF_DATE' // made for another start than the record now holds
  | 'OTHER_LESSON_OPEN'
  | 'OTHER_LESSON_START_UNKNOWN'
  | 'LESSON_NOT_ENDED' // no usable recorded end, so nothing is known to be a delayed check
  | 'NO_DELAYED_PROBE_IN_WINDOW'
  | 'BASELINE_RANGE_REACHES_ZERO'
  | 'DELAYED_PROBE_NOT_HELD'
  | 'DELAYED_PROBE_RESTS_ON_ONE_TIME' // it held, and without one recorded time it would not
  | 'LESSON_IDENTITY_UNKNOWN'
  | 'ANOTHER_LESSON'
  | 'NOT_EARLIER'
  | 'TOO_FEW_DEMONSTRATIONS'
  | LessonRangeBlocker
  | LessonRecordBlocker
  | LessonReasonCode;

export interface LessonLabelStanding {
  readonly label: LessonLabel;
  /** `not_reached`: this lesson itself fails it. `not_enough_yet`: it has had no look, or too few lessons like it came before. */
  readonly state: 'reached' | 'not_enough_yet' | 'not_reached';
  readonly demonstrationsNeeded: number;
  /** The lessons that count toward it, this one included, oldest first. */
  readonly demonstrations: readonly string[];
  readonly reasons: readonly LessonLabelReason[];
}

export type LessonLabelDecision =
  | { readonly state: 'refused'; readonly reasons: readonly ('BETTER_IS_NOT_LESS_OFTEN' | 'RECORD_OUT_OF_SCOPE' | 'SAME_LESSON_TWICE' | 'LESSON_NOT_GIVEN')[] }
  | {
    readonly state: 'decided';
    readonly executionId: string;
    readonly lookedAt: string | null;
    readonly label: LessonLabel | null;
    readonly standings: readonly LessonLabelStanding[];
    /** The lessons behind `label`: each one's pattern snapshot, and its delivery for `lessonLabelText`. Empty with no label. */
    readonly behind: readonly { readonly executionId: string; readonly patternSnapshotId: string | null; readonly adherence: InterventionAdherence }[];
    /** The other lessons that count toward no label past one lesson, and why. They block nothing by being here. */
    readonly notCounted: readonly { readonly executionId: string; readonly reasons: readonly LessonLabelReason[] }[];
    /** The lessons open while this one was, up to its look if it has had one: they are why OTHER_LESSON_OPEN is raised. */
    readonly openAlongside: readonly string[];
  };

const timeOf = (time: string | null): number => (time === null ? Number.NaN : Date.parse(time));
/** A time only in the one spelling toISOString gives: a date alone would be read as UTC midnight, and '1' as a year. */
const instantOf = (time: string | null): number => {
  const ms = timeOf(time);
  return Number.isFinite(ms) && new Date(ms).toISOString() === time ? ms : Number.NaN;
};
const lookOf = (lesson: LessonForLabel): number => timeOf(lesson.look?.evaluation.evaluatedAt ?? null);

/** Whether the look was made on another start or baseline window than the record now holds (before it, or with a reading on its wrong side), or at no readable time. */
function lookOutOfDate(lesson: LessonForLabel): boolean {
  const [started, from] = [timeOf(lesson.startedAt), instantOf(lesson.look?.baselineFrom ?? null)];
  const { before = [], after = [] } = lesson.look?.evaluation.compared ?? {};
  return Number.isNaN(lookOf(lesson)) || Number.isNaN(from) || lookOf(lesson) < started
    || before.some((reading) => Date.parse(reading.observedAt) >= started || Date.parse(reading.observedAt) < from) || after.some((reading) => Date.parse(reading.observedAt) < started);
}

/** The lesson's recorded end; NaN when it has none, or one before its start, which is no end. */
function endOf(lesson: Pick<LessonForLabel, 'startedAt' | 'endedAt'>): number {
  const ended = timeOf(lesson.endedAt);
  return ended < timeOf(lesson.startedAt) ? Number.NaN : ended;
}

/**
 * Call B: a lesson closes at its look or its recorded end, whichever is later. It never closes without both: closing the
 * record writes an end (interventionExecutions.ts closeExecution), so one with none is taken as still being delivered. A
 * record corrected to closed without one stays open here until its end is added.
 */
export function closesAt(lesson: LessonForLabel): number {
  const closes = Math.max(lookOf(lesson), endOf(lesson));
  return Number.isNaN(closes) || lookOutOfDate(lesson) ? Number.POSITIVE_INFINITY : closes;
}

/**
 * Whether nobody can say when another lesson began, as far as this one goes. Asked of each lesson by itself: an execution that
 * names no behaviour and ended before this lesson began is nothing to it, and may still have overlapped an earlier one.
 */
function startUnknownTo(lesson: LessonForLabel, other: LessonForLabel): boolean {
  if (other === lesson || other.adherence === 'not_delivered') return false;
  return other.behaviourUnknown === true ? !(endOf(other) < timeOf(lesson.startedAt)) : Number.isNaN(timeOf(other.startedAt));
}

/** Call A: why another lesson is not an earlier demonstration of the same one. */
function unrelated(lesson: LessonForLabel, other: LessonForLabel): LessonLabelReason[] {
  if (!other.protocolId?.trim() || !lesson.protocolId?.trim()) return ['LESSON_IDENTITY_UNKNOWN'];
  if (other.protocolId !== lesson.protocolId) return ['ANOTHER_LESSON'];
  // A missing time is not a claim about order: a lesson without a look or a start is stopped by that.
  return timeOf(other.startedAt) >= timeOf(lesson.startedAt) || lookOf(other) > lookOf(lesson) ? ['NOT_EARLIER'] : [];
}

/** Call B: the other lessons open at any time from this one's start to its look. One recorded as not delivered is no lesson. */
function openAlongside(lesson: LessonForLabel, lessons: readonly LessonForLabel[]): readonly LessonForLabel[] {
  const until = lesson.look ? lookOf(lesson) : Number.POSITIVE_INFINITY;
  return lessons.filter((other) => (
    other !== lesson && other.adherence !== 'not_delivered' && other.behaviourUnknown !== true
    && timeOf(other.startedAt) <= until && closesAt(other) > timeOf(lesson.startedAt)
  ));
}

/** The lowest fault rate of any baseline session: the near edge of the baseline range (calls F and G). */
const bestBaselineRate = (before: Parameters<typeof buildSessionRateSeries>[0]): number => (
  Math.min(...buildSessionRateSeries(before).map((session) => session.rate))
);

type Compared = NonNullable<AthleteLessonEvaluation['compared']>;

/**
 * Calls E and F: the first coded session in the probe window, better than every baseline session. Null when it held. `timed` is what the
 * sessions' times are read from; their rates are always of all that was compared.
 */
function probeFailure(
  lesson: Pick<LessonForLabel, 'startedAt' | 'endedAt'>, { before, after }: Compared, window: LessonLabelRules['delayedProbe'], timed: Compared['after'] = after,
): LessonLabelReason | null {
  const ended = endOf(lesson);
  if (Number.isNaN(ended)) return 'LESSON_NOT_ENDED';
  const probe = buildSessionRateSeries(timed).find((session) => {
    const waited = Date.parse(session.observedAt) - ended;
    return waited >= window.minimumHours * MS_PER_HOUR && waited <= window.withinDays * MS_PER_DAY;
  });
  if (!probe || before.length === 0) return 'NO_DELAYED_PROBE_IN_WINDOW';
  const best = bestBaselineRate(before);
  if (best === 0) return 'BASELINE_RANGE_REACHES_ZERO';
  const [{ rate }] = buildSessionRateSeries(after.filter(({ sessionId }) => sessionId === probe.sessionId));
  return rate < best ? null : 'DELAYED_PROBE_NOT_HELD';
}

/**
 * Whether the delayed check held only because of one recorded time (8250802210): with the time of one report left out, or of one chance, it does
 * not hold. The chance is left out as well as the report because a later report of a moment takes the first one's time (behaviourObservations.ts),
 * so one wrong time is mostly on both coaches' reports. A session with no time left is not placed. `reports` are those the engine timed.
 */
export function delayRestsOnOneTime(
  lesson: Pick<LessonForLabel, 'startedAt' | 'endedAt'>, compared: Compared, reports: readonly BehaviourObservation[], window: LessonLabelRules['delayedProbe'],
): boolean {
  if (probeFailure(lesson, compared, window) !== null) return false;
  const { readingsOf } = collapseToEpisodes(reports);
  const firstOf = new Map(buildSessionRateSeries(compared.after).map(({ sessionId, observedAt }) => [sessionId, timeOf(observedAt)]));
  return compared.after.some((chance) => {
    const reported = readingsOf.get(chance.observationId) ?? [];
    // With every time of it after the first of its session, it moves nothing.
    if ([chance, ...reported].every(({ observedAt }) => timeOf(observedAt) > firstOf.get(chance.sessionId)!)) return false;
    const others = compared.after.filter((each) => each !== chance);
    return [[], ...reported.map((one) => reported.filter((each) => each !== one))]
      .some((left) => probeFailure(lesson, compared, window, [...others, ...collapseToEpisodes(left).episodes]) !== null);
  });
}

/** What a label is asked for: the lesson, its behaviour, the bar and every lesson on the behaviour. */
export interface LessonLabelInput {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly behaviourKey: string;
  /** Which way is better, as the behaviour's own record says (behaviour_keys.improvement_direction). */
  readonly improvementDirection: ImprovementDirection | null;
  /** The bar the look was judged under, kept for as long as its label is watched: under a newer one it reads OTHER_BAR_VERSION. */
  readonly policies: ConvertedLessonPolicies;
  /** The lesson whose label is asked for. The label is this execution's. */
  readonly executionId: string;
  readonly lessons: readonly LessonForLabel[];
}

type Scoped = Pick<LessonForLabel, 'organizationId' | 'athleteId' | 'behaviourKey'>;
const sameScope = (left: Scoped, right: Scoped): boolean => (
  left.organizationId === right.organizationId && left.athleteId === right.athleteId && left.behaviourKey === right.behaviourKey
);

export function decideLessonLabel(input: LessonLabelInput): LessonLabelDecision {
  const { lessons, policies } = input;
  const refuse = (reason: Extract<LessonLabelDecision, { state: 'refused' }>['reasons'][number]): LessonLabelDecision => (
    Object.freeze({ state: 'refused' as const, reasons: Object.freeze([reason]) })
  );
  // The bar is for behaviours that are better when they show less often (OD-2026-12-27-006).
  if (input.improvementDirection !== 'decrease') return refuse('BETTER_IS_NOT_LESS_OFTEN');
  if (!lessons.every((lesson) => sameScope(input, lesson) && (!lesson.look || sameScope(input, lesson.look.evaluation)))) return refuse('RECORD_OUT_OF_SCOPE');
  const repeats = (ids: readonly string[]): boolean => new Set(ids).size !== ids.length;
  const passed = lessons.flatMap(({ look }) => (look?.evaluation.eligible === true ? [look.evaluation.lessonKey] : []));
  if (repeats(lessons.map((lesson) => lesson.executionId)) || repeats(passed)) return refuse('SAME_LESSON_TWICE');
  const lesson = lessons.find((candidate) => candidate.executionId === input.executionId);
  if (!lesson) return refuse('LESSON_NOT_GIVEN');

  /** Why a lesson is no demonstration for a label with these conditions; empty when it is one. */
  const failures = (of: LessonForLabel, needs: { readonly staggered: boolean; readonly delayedProbe: boolean }): LessonLabelReason[] => {
    if (!of.look) return ['NOT_LOOKED_AT'];
    const { evaluation } = of.look;
    const reasons: LessonLabelReason[] = [];
    if (Number.isNaN(timeOf(of.startedAt))) reasons.push('LESSON_START_UNKNOWN');
    if (lookOutOfDate(of)) reasons.push('LOOK_OUT_OF_DATE');
    // The record's own delivery, by the one list of delivery words: a label nobody could word is not given.
    if (lessonLabelText('improved_after', [of.adherence]) === null) {
      reasons.push(of.adherence === 'not_delivered' ? 'INTERVENTION_NOT_DELIVERED' : 'INTERVENTION_DELIVERY_UNRECORDED');
    }
    // Call D: what the engine passed, transfer and retention included.
    if (evaluation.eligible !== true) reasons.push('LESSON_NOT_ELIGIBLE', ...evaluation.blockers);
    if (evaluation.policyVersion !== policies.behaviourLesson.lessonPolicy.policyVersion) reasons.push('OTHER_BAR_VERSION');
    if (of.look.patternEstablishedWhenBegun !== true || !of.look.patternSnapshotId) reasons.push('PATTERN_NOT_STANDING');
    if (needs.staggered) {
      if (openAlongside(of, lessons).length > 0) reasons.push('OTHER_LESSON_OPEN');
      if (lessons.some((other) => startUnknownTo(of, other))) reasons.push('OTHER_LESSON_START_UNKNOWN');
    }
    const probe = needs.delayedProbe ? probeFailure(of, evaluation.compared ?? { before: [], after: [] }, policies.labelRules.delayedProbe) : null;
    if (probe) reasons.push(probe);
    else if (needs.delayedProbe && of.look.delayRestsOnOneTime) reasons.push('DELAYED_PROBE_RESTS_ON_ONE_TIME');
    return [...new Set(reasons)];
  };
  const others = lessons.filter((other) => other !== lesson)
    .sort((left, right) => (timeOf(left.startedAt) || 0) - (timeOf(right.startedAt) || 0));

  const standings = LESSON_LABELS.map((label): LessonLabelStanding => {
    const rule = policies.labelRules.labels[label];
    const own = failures(lesson, rule);
    if (rule.demonstrations > 1 && !lesson.protocolId?.trim()) own.push('LESSON_IDENTITY_UNKNOWN');
    const earlier = rule.demonstrations > 1 ? others.filter((other) => unrelated(lesson, other).length === 0 && failures(other, rule).length === 0) : [];
    const demonstrations = [...earlier, ...(own.length === 0 ? [lesson] : [])].map((each) => each.executionId);
    const enough = demonstrations.length >= rule.demonstrations;
    return Object.freeze({
      label,
      state: own.length > 0 && lesson.look ? 'not_reached' : own.length === 0 && enough ? 'reached' : 'not_enough_yet',
      demonstrationsNeeded: rule.demonstrations,
      demonstrations: Object.freeze(demonstrations),
      reasons: Object.freeze([...own, ...(enough ? [] : ['TOO_FEW_DEMONSTRATIONS' as const])]),
    });
  });

  // The bar's own order, weakest first (learningPolicies.ts LESSON_LABELS): the label is the strongest one reached.
  const given = standings.filter((standing) => standing.state === 'reached').at(-1) ?? null;
  const strongest = policies.labelRules.labels[LESSON_LABELS[LESSON_LABELS.length - 1]];
  return Object.freeze({
    state: 'decided' as const,
    executionId: lesson.executionId,
    lookedAt: lesson.look?.evaluation.evaluatedAt ?? null,
    label: given?.label ?? null,
    standings: Object.freeze(standings),
    behind: Object.freeze([...others, lesson].filter((each) => given?.demonstrations.includes(each.executionId)).map((each) => Object.freeze({
      executionId: each.executionId, patternSnapshotId: each.look?.patternSnapshotId ?? null, adherence: each.adherence,
    }))),
    notCounted: Object.freeze(others.flatMap((other) => {
      const reasons = [...unrelated(lesson, other), ...failures(other, strongest)];
      return reasons.length > 0 ? [Object.freeze({ executionId: other.executionId, reasons: Object.freeze(reasons) })] : [];
    })),
    openAlongside: Object.freeze(openAlongside(lesson, lessons).map((other) => other.executionId)),
  });
}

/** One follow-up (call M). `not_checked`: the watch had ended, or the lesson has no recorded end. */
export interface LessonFollowUp {
  readonly week: number;
  readonly dueAt: string | null;
  readonly state: 'not_due_yet' | 'due' | 'missed' | 'held' | 'not_held' | 'cannot_tell' | 'not_checked';
  readonly answeredBy: { readonly sessionId: string; readonly at: string } | null;
  /** Call H: what the effect rule says of the latest sessions since the look; null when it was not read. */
  readonly effectRuleFails: boolean | null;
  readonly reasons: readonly ('LESSON_NOT_ENDED' | 'BASELINE_RANGE_REACHES_ZERO' | 'TOO_FEW_SESSIONS_SINCE_LOOK' | LessonReasonCode)[];
}

/** What took a label back, and when. It drops altogether (call I) and stays off (call J), unless what it rested on is corrected (call O). */
export interface LessonTakeBack {
  readonly rule: 'FAULTS_IN_A_ROW' | 'EFFECT_RULE_FAILS';
  /** The follow-up it was read at; null for faults in a row. */
  readonly week: number | null;
  readonly at: string;
  readonly sessionId: string;
  /** Every reading from the baseline window on, of the whole sessions up to its own, and whether it counted when first named. */
  readonly restedOn: readonly { readonly observationId: string; readonly sessionId: string; readonly counted: boolean; readonly datesMoved?: true }[];
  /** Found with moved dates alone (`onOneDay`, lessonJudgement.ts). On a reading: named, and its verdict given, with those alone. `takeBacksTogether` sets it. */
  readonly datesMoved?: true;
}

/** Why nothing is said of a label. */
type WatchRefusal =
  | 'TIME_NOT_AFTER_LOOK'
  | 'LOOK_READINGS_NOT_COUNTED' // a reading a look compared is gone, revised since, or no longer counts
  | 'LOOK_OUT_OF_DATE' // a look compared part of a session that began before its baseline window, or that was under way at the lesson's start
  | 'NO_BASELINE_SESSION_COUNTS' // no whole session is left in the window with a chance that counts, so there is no range
  | 'SAVED_TAKE_BACK_UNREADABLE';

export type LessonLabelWatch =
  | {
    readonly state: 'refused';
    readonly reasons: readonly (Extract<LessonLabelDecision, { state: 'refused' }>['reasons'][number] | WatchRefusal)[];
    /** The lessons the reason is about, by execution id: this one, an earlier one that holds its label back, or both. Empty when it is about the whole record. */
    readonly about: readonly string[];
  }
  | {
    readonly state: 'watched';
    /** `watch_ended`: earned, no longer checked, and not to be shown as current (call L). */
    readonly standing: 'no_label' | 'standing' | 'watch_ended' | 'taken_back';
    /** The label earned at the look, on the record as it now stands: `decision.label`. Only `standing` is current. */
    readonly decision: Extract<LessonLabelDecision, { state: 'decided' }>;
    readonly takenBack: readonly LessonTakeBack[];
    /** What to keep in place of what was handed in as `savedTakeBacks`, once joined with what the other judgings found (`takeBacksTogether`): every take-back so far, those that no longer hold included, with the verdicts first seen since. */
    readonly saved: readonly LessonTakeBack[];
    /** OTHER_LESSON_START_UNKNOWN: the history cannot be read, so an empty `takenBack` says nothing and a saved label or take-back stays as saved. */
    readonly watchEnded: { readonly reason: 'WATCH_ENDED_BY_NEXT_LESSON' | 'OTHER_LESSON_START_UNKNOWN'; readonly at: string | null } | null;
    readonly followUps: readonly LessonFollowUp[];
    /** Every follow-up held and nothing took the label back (C5, learningPolicies.ts followUpWeeks). History: read `standing` first. */
    readonly stuck: boolean;
    /** Call C: the earlier lessons behind the label that later relapsed. They still count. */
    readonly relapsed: readonly string[];
    /** Call N: a prompt for a person, only while the label stands. */
    readonly recheck: { readonly state: 'not_due' | 'due' | 'ATTENDANCE_NOT_GIVEN'; readonly lastSeenOn: string | null } | null;
  };

/** Only the fields the answer may hold, whatever else a stored row carries. */
const takeBackOf = ({ rule, week, at, sessionId, datesMoved }: Omit<LessonTakeBack, 'restedOn'>, restedOn: LessonTakeBack['restedOn']): LessonTakeBack => Object.freeze({
  rule, week, at, sessionId, ...(datesMoved && { datesMoved }),
  restedOn: Object.freeze(restedOn.map(({ observationId, sessionId: of, counted, datesMoved: moved }) => Object.freeze({ observationId, sessionId: of, counted, ...(moved && { datesMoved: moved }) }))),
});

/** Whether what is stored for a lesson can be read. Stored rows, so nothing about their shape is taken on trust. Array.from, because a gap in a list is skipped otherwise. */
function readable(saved: unknown): saved is readonly LessonTakeBack[] {
  const text = (value: unknown): boolean => typeof value === 'string' && value !== '';
  const marked = (value: unknown): boolean => value === undefined || value === true;
  return Array.isArray(saved) && Array.from<LessonTakeBack>(saved).every((each) => (
    text(each?.sessionId) && marked(each.datesMoved) && text(each.at) && !Number.isNaN(Date.parse(each.at))
    && (each.rule === 'FAULTS_IN_A_ROW' ? each.week === null : each.rule === 'EFFECT_RULE_FAILS' && Number.isFinite(each.week))
    && Array.isArray(each.restedOn) && each.restedOn.length > 0
    && Array.from(each.restedOn).every((one) => text(one?.observationId) && text(one.sessionId) && typeof one.counted === 'boolean' && marked(one.datesMoved))
  ));
}

const nameOf = ({ rule, week, sessionId }: LessonTakeBack): string => JSON.stringify([rule, week, sessionId]);
/** By time, and those of one time by their week and session, faults in a row first: the order they are handed in never shows. */
const inTurn = (left: LessonTakeBack, right: LessonTakeBack): number => (
  Date.parse(left.at) - Date.parse(right.at) || (left.week ?? 0) - (right.week ?? 0) || plainOrder(left.sessionId, right.sessionId)
);

/** What a stored list holds from the record as it is dated: all that judging it may be told. One nobody can read is handed back as it is. */
export function takeBacksAsDated(stored: readonly LessonTakeBack[]): readonly LessonTakeBack[] {
  return readable(stored) ? stored.filter((each) => !each.datesMoved).map((each) => takeBackOf(each, each.restedOn.filter((one) => !one.datesMoved))) : stored;
}

/**
 * One lesson's take-backs from all its judgings, for the caller to store in place of what it had: each once, by its rule, week and
 * session, with every reading any of them named. A reading keeps the verdict it was first given (call O): the stored one, then that of
 * the first list that names it. What moved dates alone show comes last and is marked. It must not decide for the record as it is
 * dated: a verdict given to another day's reading would hide a relapse there. A stored value nobody can read is handed back as it is.
 */
export function takeBacksTogether(stored: readonly LessonTakeBack[], asDated: readonly (readonly LessonTakeBack[])[], moved: readonly (readonly LessonTakeBack[])[]): readonly LessonTakeBack[] {
  if (!readable(stored)) return stored;
  const verdicts = new Map<string, LessonTakeBack['restedOn'][number]>();
  const together = new Map<string, { readonly first: LessonTakeBack; readonly named: Set<string> }>();
  const take = (each: LessonTakeBack, mark: Pick<LessonTakeBack, 'datesMoved'>): void => {
    const name = nameOf(each);
    const { named } = together.get(name) ?? together.set(name, { first: { ...each, ...mark }, named: new Set() }).get(name)!;
    for (const one of each.restedOn) {
      if (!verdicts.has(one.observationId)) verdicts.set(one.observationId, { ...one, ...mark });
      named.add(one.observationId);
    }
  };
  const before = [...stored].sort(inTurn);
  for (const each of [...takeBacksAsDated(before), ...asDated.flat()]) take(each, {});
  for (const each of [...before, ...moved.flat()]) take(each, { datesMoved: true });
  return Object.freeze([...together.values()].map(({ first, named }) => takeBackOf(first, [...named].sort(plainOrder).map((id) => verdicts.get(id)!))).sort(inTurn));
}

type WatchInput = LessonLabelInput & {
  readonly asOf: string;
  /** Every reading of this athlete's of the behaviour up to `asOf`, whether or not it counts, those before any `baselineFrom` included. */
  readonly readings: readonly BehaviourObservation[];
  /**
   * For each lesson with a look, by execution id, the readings that count (lessonCalibration.ts, verdict `counting`, and not in
   * a held attempt): one that is not behind the label can still hold it back. The others still show where a session lies in time.
   */
  readonly counting: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Every lesson's take-backs as they were last stored (`takeBacksTogether`), by the lesson's current execution id (a corrected record has a
   * new one): whole, but for the record as it is dated only what `takeBacksAsDated` leaves. A reading named there keeps the verdict it was
   * first given (call O).
   */
  readonly savedTakeBacks: ReadonlyMap<string, readonly LessonTakeBack[]>;
  /** The gym days with a recorded visit (pilot.attendance_reconciled, status 'present') from the lesson's start on. Null when not read. */
  readonly visitDays: readonly string[] | null;
};

/**
 * Whether one lesson's label still stands at `asOf`. Everything is worked out again from the whole history, so on the same
 * records a label once taken back stays off however good the later readings are (call J).
 */
export function watchLessonLabel(input: WatchInput): LessonLabelWatch {
  const decision = decideLessonLabel(input);
  return decision.state === 'refused' ? Object.freeze({ ...decision, about: Object.freeze([]) }) : watchOf(input, decision, true);
}

/**
 * The same watch asked of this lesson alone, for a night when that one refuses: another lesson's trouble says nothing about what took this
 * one back. Its `saved` is to be kept then too, because once who counts changes, a take-back may not be found again.
 */
export function watchLessonAlone(input: WatchInput): LessonLabelWatch {
  const decision = decideLessonLabel(input);
  return decision.state === 'refused' ? Object.freeze({ ...decision, about: Object.freeze([]) })
    : watchOf(input, { ...decision, behind: decision.behind.filter(({ executionId }) => executionId === decision.executionId) }, false);
}

/** The watch. What stops a label is asked of the lessons behind it, and with `everyEarlier` of every other earlier one of the same kind too. */
function watchOf(input: WatchInput, decision: Extract<LessonLabelDecision, { state: 'decided' }>, everyEarlier: boolean): LessonLabelWatch {
  const { lessons, policies, asOf } = input;
  const { labelRules, behaviourLesson } = policies;
  const refuse = (reason: 'RECORD_OUT_OF_SCOPE' | WatchRefusal, about: readonly LessonForLabel[] = []): LessonLabelWatch => (
    Object.freeze({ state: 'refused' as const, reasons: Object.freeze([reason]), about: Object.freeze(about.map(({ executionId }) => executionId).sort(plainOrder)) })
  );
  const mine = lessons.find((each) => each.executionId === decision.executionId)!;
  if (!input.readings.every((reading) => sameScope(input, reading))) return refuse('RECORD_OUT_OF_SCOPE');
  const now = timeOf(asOf);
  if (Number.isNaN(now) || now < timeOf(decision.lookedAt)) return refuse('TIME_NOT_AFTER_LOOK', [mine]);
  // A lesson with nothing saved is told from one whose stored value is broken, a null included.
  const savedOf = (executionId: string): readonly LessonTakeBack[] => (
    input.savedTakeBacks.has(executionId) ? input.savedTakeBacks.get(executionId)! : []
  );
  // Of an earlier lesson that is not behind the label, only one that was delivered and had its look. A wrong date can take a
  // lesson from behind the label, by any of its blockers, and its trouble must stay (8230344996, 8243876119).
  const behind = new Set(decision.behind.map(({ executionId }) => executionId));
  const asked = decision.label === null ? [mine] : lessons.filter((each) => (
    behind.has(each.executionId) || (everyEarlier && each !== mine && each.look !== null && each.adherence !== 'not_delivered' && unrelated(mine, each).length === 0)
  ));
  const takeBackUnreadable = asked.filter(({ executionId }) => !readable(savedOf(executionId)));
  if (takeBackUnreadable.length > 0) return refuse('SAVED_TAKE_BACK_UNREADABLE', takeBackUnreadable);
  if (decision.label === null) {
    return Object.freeze({
      state: 'watched' as const, standing: 'no_label' as const, decision, takenBack: Object.freeze([]), watchEnded: null,
      saved: Object.freeze(savedOf(decision.executionId).map((each) => takeBackOf(each, each.restedOn))),
      followUps: Object.freeze([]), stuck: false, relapsed: Object.freeze([]), recheck: null,
    });
  }
  // One moment can be written in more than one way, and the helpers below sort times as text.
  const admitted = admitObservations(input, input.readings, asOf).admitted
    .map((reading) => ({ ...reading, observedAt: new Date(reading.observedAt).toISOString() }));
  // What a look compared must still be here, unrevised, and count. Without it nothing could take the label back, and it would read as standing.
  const present = new Set(admitted.map((reading) => reading.observationId));
  const comparedBy = ({ look }: LessonForLabel) => look?.evaluation.compared ?? { before: [], after: [] };
  const notCounted = asked.filter((each) => {
    const { before, after } = comparedBy(each);
    return ![...before, ...after].every(({ observationId }) => present.has(observationId) && input.counting.get(each.executionId)?.has(observationId));
  });
  if (notCounted.length > 0) return refuse('LOOK_READINGS_NOT_COUNTED', notCounted);
  const at = (reading: BehaviourObservation): number => Date.parse(reading.observedAt);
  // A session across the window's start is no part of the baseline below, so a look that compared the rest of it used another
  // one. A session across the lesson's start is in neither series (D25), so a look that compared part of it was made without the rest.
  // Asked of the lessons behind the label only: a record whose dates are right never has it, so it is nothing a wrong date can take away.
  const outOfDate = asked.filter((each) => behind.has(each.executionId)).filter((each) => {
    const { look, startedAt } = each;
    const { before, after } = comparedBy(each);
    const begunBefore = (time: string | null) => new Set(admitted.filter((reading) => at(reading) < timeOf(time)).map((reading) => reading.sessionId));
    const [beforeWindow, beforeStart] = [begunBefore(look?.baselineFrom ?? null), begunBefore(startedAt)];
    const sinceStart = new Set(admitted.filter((reading) => at(reading) >= timeOf(startedAt)).map((reading) => reading.sessionId));
    return before.some(({ sessionId }) => beforeWindow.has(sessionId) || sinceStart.has(sessionId)) || after.some(({ sessionId }) => beforeStart.has(sessionId));
  });
  if (outOfDate.length > 0) return refuse('LOOK_OUT_OF_DATE', outOfDate);
  const byReadingId = new Map(input.readings.map((reading) => [reading.observationId, reading]));

  /** One lesson's readings with their verdicts, and its baseline. */
  const countedOf = (lesson: LessonForLabel) => {
    // Call O: a change in who counts never moves a take-back, only a change to the record does. So a reading a saved one names
    // keeps the verdict it was first given, and so does the same coach's revision of it. Every other reading has today's.
    const given = [...savedOf(lesson.executionId)].sort(inTurn);
    const named = new Map(given.flatMap((each) => each.restedOn).reverse().map((one) => [one.observationId, one]));
    const namedAs = (reading: BehaviourObservation): LessonTakeBack['restedOn'][number] | undefined => {
      const seen = new Set<string>();
      let current: BehaviourObservation | undefined = reading;
      while (current && !seen.has(current.observationId)) {
        const found = named.get(current.observationId);
        if (found) return found;
        seen.add(current.observationId);
        const replaced = byReadingId.get(current.supersedesObservationId ?? '');
        current = replaced?.observerAccountId && replaced.observerAccountId === current.observerAccountId ? replaced : undefined;
      }
      return undefined;
    };
    const verdicts = new Map(admitted.map((reading) => {
      const { observationId, sessionId } = reading;
      const counts = namedAs(reading)?.counted ?? input.counting.get(lesson.executionId)?.has(observationId) === true;
      return [observationId, { observationId, sessionId, counted: counts }] as const;
    }));
    const counted = admitted.filter((reading) => verdicts.get(reading.observationId)!.counted);
    const { episodes } = collapseToEpisodes(counted);
    // The baseline is every whole session in the look's window, which who counts does not move.
    const from = timeOf(lesson.look?.baselineFrom ?? null);
    const outsideBaseline = new Set(admitted.filter((reading) => at(reading) < from || at(reading) >= timeOf(lesson.startedAt)).map((reading) => reading.sessionId));
    const baseline = episodes.filter((episode) => !outsideBaseline.has(episode.sessionId));
    return { given, verdicts, counted, episodes, from, baseline };
  };

  const watch = (lesson: LessonForLabel) => {
    const [begun, look, ended] = [timeOf(lesson.startedAt), lookOf(lesson), endOf(lesson)];
    // Call L: from when another lesson could be behind what is seen. An earlier one already closed at the look ends nothing.
    const takeOvers = lessons.filter((other) => other !== lesson && other.adherence !== 'not_delivered').map((other) => {
      if (startUnknownTo(lesson, other)) return Number.NEGATIVE_INFINITY;
      if (other.behaviourUnknown === true) return Number.POSITIVE_INFINITY;
      const start = timeOf(other.startedAt);
      if (start >= begun) return start;
      return closesAt(other) > look ? begun : Number.POSITIVE_INFINITY;
    });
    const until = Math.min(Number.POSITIVE_INFINITY, ...takeOvers);

    // Whole sessions only: one that reaches past the start of another lesson, or (below) began before the look, is partly outside.
    const sessionsFrom = (time: number) => new Set(admitted.filter((reading) => at(reading) >= time).map((reading) => reading.sessionId));
    const early = new Set(admitted.filter((reading) => at(reading) <= look).map((reading) => reading.sessionId));

    const { given, verdicts, counted, episodes, from, baseline } = countedOf(lesson);
    const best = bestBaselineRate(baseline);

    // A reading from before the window has no verdict yet (patterns/lessonCalibration.ts), so none is saved for it.
    const judged = admitted.filter((reading) => at(reading) >= from);
    /** What a take-back found then names: the judged readings of the whole sessions up to it. */
    const span = (when: string): LessonTakeBack['restedOn'] => {
      const ids = new Set(judged.filter((reading) => at(reading) <= Date.parse(when)).map((reading) => reading.sessionId));
      return judged.filter((reading) => ids.has(reading.sessionId)).map((reading) => verdicts.get(reading.observationId)!);
    };

    /** The watch, with the sessions that are another lesson's left out. */
    const read = (outside: ReadonlySet<string>) => {
      const chances = episodes.filter((reading) => !outside.has(reading.sessionId));
      const sessions = buildSessionRateSeries(chances);
      const sinceLook = sessions.filter((session) => !early.has(session.sessionId));
      const takeBack = (rule: LessonTakeBack['rule'], week: number | null, when: string, sessionId: string): LessonTakeBack => (
        takeBackOf({ rule, week, at: when, sessionId }, span(when))
      );
      const found: LessonTakeBack[] = [];

      // Rule 1 (calls G and K): faults in a row, in any setting, each in a session back inside the baseline range or worse.
      // Nobody knows which of the chances at one instant came last, so an instant is one step (ALGO-TIER-TIES): one
      // chance at it that is not such a fault ends the run, and faults alone add all of them.
      const backInside = new Set(sinceLook.filter((session) => session.rate >= best).map((session) => session.sessionId));
      const isFault = (chance: BehaviourObservation) => chance.polarity === 'occurrence' && backInside.has(chance.sessionId);
      // A stable sort: chances at one instant keep the collapse's order (by each attempt's first reading, then its key).
      const watched = chances.filter(({ sessionId }) => !early.has(sessionId)).sort((left, right) => plainOrder(at(left), at(right)));
      let run = 0;
      for (let start = 0, end = 1; start < watched.length; start = end, end = start + 1) {
        while (end < watched.length && at(watched[end]) === at(watched[start])) end += 1;
        const instant = watched.slice(start, end);
        run = instant.every(isFault) ? run + instant.length : 0;
        // Each session it happens in is told, so that a correction of one relapse hides no other.
        for (const chance of run >= labelRules.regressionAfterConsecutive ? instant : []) {
          if (!found.some((each) => each.sessionId === chance.sessionId)) found.push(takeBack('FAULTS_IN_A_ROW', null, chance.observedAt, chance.sessionId));
        }
      }

      /** Rule 2 (call H), read at one follow-up: the same baseline against the latest sessions since the look. */
      const effectRule = (answered: number): Pick<LessonFollowUp, 'effectRuleFails' | 'reasons'> => {
        const latest = sinceLook.filter((session) => Date.parse(session.observedAt) <= answered).slice(-behaviourLesson.dualCriterionRule.afterPoints);
        if (latest.length < behaviourLesson.dualCriterionRule.afterPoints) return { effectRuleFails: null, reasons: ['TOO_FEW_SESSIONS_SINCE_LOOK'] };
        const readingsIn = (of: readonly { readonly sessionId: string }[]) => {
          const ids = new Set(of.map(({ sessionId }) => sessionId));
          return counted.filter((reading) => ids.has(reading.sessionId));
        };
        const [before, after] = [readingsIn(baseline), readingsIn(latest)];
        const unlike = [...seriesObserverBlockers(before, after), ...seriesTimingBlockers(before, after)];
        if (unlike.length > 0) return { effectRuleFails: null, reasons: unlike };
        const assessment = assessRulingC(
          { baseline: buildSessionRateSeries(baseline).map(({ rate }) => rate), treatment: latest.map(({ rate }) => rate), direction: 'decrease' },
          behaviourLesson.verdictPolicy, behaviourLesson.dualCriterionRule,
        );
        return { effectRuleFails: isEffectRuleRegression(labelRules, assessment), reasons: [] };
      };

      const followUps = labelRules.followUpWeeks.map((week, index): LessonFollowUp => {
        const none = { week, dueAt: null, answeredBy: null, effectRuleFails: null, reasons: [] };
        if (Number.isNaN(ended)) return Object.freeze({ ...none, state: 'not_checked' as const, reasons: Object.freeze(['LESSON_NOT_ENDED' as const]) });
        const dueOf = (weeks: number | undefined): number => (weeks === undefined ? Number.POSITIVE_INFINITY : ended + weeks * DAYS_PER_WEEK * MS_PER_DAY);
        const [due, next] = [dueOf(week), dueOf(labelRules.followUpWeeks[index + 1])];
        const known = { ...none, dueAt: new Date(due).toISOString() };
        const answer = sessions.find((session) => Date.parse(session.observedAt) >= due && Date.parse(session.observedAt) < next);
        if (!answer) {
          const state = until <= now && until < next ? 'not_checked' : now < due ? 'not_due_yet' : now >= next ? 'missed' : 'due';
          return Object.freeze({ ...known, state });
        }
        const { effectRuleFails, reasons } = effectRule(Date.parse(answer.observedAt));
        if (effectRuleFails) found.push(takeBack('EFFECT_RULE_FAILS', week, answer.observedAt, answer.sessionId));
        return Object.freeze({
          ...known, effectRuleFails, answeredBy: Object.freeze({ sessionId: answer.sessionId, at: answer.observedAt }),
          state: best === 0 ? 'cannot_tell' as const : answer.rate < best ? 'held' as const : 'not_held' as const,
          reasons: Object.freeze([...(best === 0 ? ['BASELINE_RANGE_REACHES_ZERO' as const] : []), ...reasons]),
        });
      });
      return { sinceLook, followUps, found };
    };
    const { sinceLook, followUps, found } = read(sessionsFrom(until));
    const isIt = (each: LessonTakeBack, one: LessonTakeBack): boolean => (
      one.week === each.week && (one.week !== null || one.sessionId === each.sessionId)
    );
    // When another lesson's start is not known, nothing says which came first: what was saved stands on the starts that are known.
    const known = until === Number.NEGATIVE_INFINITY
      ? read(sessionsFrom(Math.min(Number.POSITIVE_INFINITY, ...takeOvers.filter((start) => start !== Number.NEGATIVE_INFINITY)))).found
        .filter((one) => given.some((each) => isIt(each, one)))
      : [];
    const takenBack = [...found, ...known].sort(inTurn);
    // A saved one keeps what it named, and takes in what its sessions hold since, whether or not it still holds.
    const grown = given.map((each) => {
      const sessionIds = new Set(each.restedOn.map(({ sessionId }) => sessionId));
      const now = new Map([...span(each.at), ...judged.filter(({ sessionId }) => sessionIds.has(sessionId)).map(({ observationId }) => verdicts.get(observationId)!)]
        .map((one) => [one.observationId, one]));
      return takeBackOf(each, [...each.restedOn.filter(({ observationId }) => !now.has(observationId)), ...now.values()]);
    });
    // A follow-up that another session answers now is saved again, so that session's readings are named too.
    const saved = [...grown, ...takenBack.filter((one) => !given.some((each) => isIt(each, one) && one.sessionId === each.sessionId))].sort(inTurn);
    return { until, sinceLook, followUps, takenBack, saved };
  };

  // No session left to count, most often because a saved take-back named each as not counting: no range, and nothing could take the label
  // back. A lesson whose look had none to compare either has lost nothing since, and counts toward no label.
  const noBaseline = asked.filter((each) => comparedBy(each).before.length > 0 && countedOf(each).baseline.length === 0);
  if (noBaseline.length > 0) return refuse('NO_BASELINE_SESSION_COUNTS', noBaseline);
  const watched = new Map(lessons.filter(({ executionId }) => behind.has(executionId)).map((each) => [each.executionId, watch(each)]));
  const own = watched.get(decision.executionId)!;
  const standing = own.takenBack.length > 0 ? 'taken_back' as const : own.until <= now ? 'watch_ended' as const : 'standing' as const;

  /** Call N. A day with a coded reading counts as a visit: the athlete was there. */
  const recheck = () => {
    const dayNumber = (day: string | null): number => (day === null ? Number.NaN : Date.parse(`${day}T00:00:00Z`) / MS_PER_DAY);
    const isoOf = (day: number): string => new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
    const given = input.visitDays?.map(dayNumber);
    if (!given || given.some(Number.isNaN)) return Object.freeze({ state: 'ATTENDANCE_NOT_GIVEN' as const, lastSeenOn: null });
    const [lookDay, today] = [dayNumber(gymDayIso(decision.lookedAt)), dayNumber(gymDayIso(asOf))];
    const seen = [...given, ...admitted.map((reading) => dayNumber(gymDayIso(reading.observedAt)))].filter((day) => day <= today).sort((left, right) => left - right);
    const from = seen.filter((day) => day <= lookDay).at(-1) ?? lookDay;
    const days = [from, ...seen.filter((day) => day > lookDay)];
    // The last time away long enough, and the day it ended: the day after today while the athlete is still away.
    const away = days.map((day, index) => ({ day, back: days[index + 1] ?? today + 1, gap: (days[index + 1] ?? today) - day }))
      .filter(({ gap }) => gap >= labelRules.recheckAfterAbsenceDays).at(-1);
    const answered = !away || own.sinceLook.some((session) => dayNumber(gymDayIso(session.observedAt)) >= away.back);
    return Object.freeze({ state: answered ? 'not_due' as const : 'due' as const, lastSeenOn: isoOf(days[days.length - 1]) });
  };

  return Object.freeze({
    state: 'watched' as const,
    standing,
    decision,
    takenBack: Object.freeze(own.takenBack),
    saved: Object.freeze(own.saved),
    watchEnded: own.until > now ? null : Object.freeze(own.until === Number.NEGATIVE_INFINITY
      ? { reason: 'OTHER_LESSON_START_UNKNOWN' as const, at: null }
      : { reason: 'WATCH_ENDED_BY_NEXT_LESSON' as const, at: new Date(own.until).toISOString() }),
    followUps: Object.freeze(own.followUps),
    stuck: own.followUps.length > 0 && own.takenBack.length === 0 && own.followUps.every((followUp) => followUp.state === 'held'),
    relapsed: Object.freeze(decision.behind.map((each) => each.executionId)
      .filter((executionId) => executionId !== decision.executionId && watched.get(executionId)!.takenBack.length > 0)),
    recheck: standing === 'standing' ? recheck() : null,
  });
}
