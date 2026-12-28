import { LESSON_LABELS, type LessonLabel } from './learningPolicies';
import { lessonLabelText, type ConvertedLessonPolicies, type LessonLabelRules } from './lessonPolicyConverter';
import { buildSessionRateSeries } from './patterns/inference/drift';
import type { ImprovementDirection } from './patterns/inference/singleCase';
import type { AthleteLessonEvaluation, LessonReasonCode } from './patterns/lessons';
import type { InterventionAdherence } from './patterns/types';

// SHADOW lesson labels (build item 12's label step; docs/current/SHADOW_LESSON_CONVERTER_DESIGN.md section 8, calls A to F).
// Pure: no database, no clock, no number of its own. From the engine's results and the converted bar's label rules it
// says which label one lesson may carry, or none and why. Nothing in production calls it yet
// (shadowChainWiring.test.ts), no row carries a label. Taking a label back, and saying that an earlier lesson
// relapsed, are not here yet.
//
// THE CALLER (the evaluator) hands in every current execution of this behaviour for this athlete, undelivered ones
// included and replaced ones not, each with the engine's result at that lesson's one look, made from the record as it now
// stands. A lesson left out can hide an overlap. A result made for another execution, or before a correction, is caught
// here only when its readings fall on the wrong side of the start, or it was made before the start. The caller also keeps
// the limits in SHADOW_LESSON_BAR_V2.md section 9 (8 sessions from the tier, 5 to 10 after points): they are not checked here.

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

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
  /** Null until the engine has judged it, whatever the engine said. */
  readonly look: {
    readonly evaluation: AthleteLessonEvaluation;
    /** pilot.knowledge_ladder_snapshot_when_begun and pilot.knowledge_ladder_established_when_begun (SIA-23). */
    readonly patternSnapshotId: string | null;
    readonly patternEstablishedWhenBegun: boolean;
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
  | 'LESSON_IDENTITY_UNKNOWN'
  | 'ANOTHER_LESSON'
  | 'NOT_EARLIER'
  | 'TOO_FEW_DEMONSTRATIONS'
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
const lookOf = (lesson: LessonForLabel): number => timeOf(lesson.look?.evaluation.evaluatedAt ?? null);

/** Whether the look was made on another start than the record now holds (before it, or with a reading on its wrong side), or at no readable time. */
function lookOutOfDate(lesson: LessonForLabel): boolean {
  const started = timeOf(lesson.startedAt);
  const { before = [], after = [] } = lesson.look?.evaluation.compared ?? {};
  return Number.isNaN(lookOf(lesson)) || lookOf(lesson) < started
    || before.some((reading) => Date.parse(reading.observedAt) >= started) || after.some((reading) => Date.parse(reading.observedAt) < started);
}

/** The lesson's recorded end; NaN when it has none, or one before its start, which is no end. */
function endOf(lesson: LessonForLabel): number {
  const ended = timeOf(lesson.endedAt);
  return ended < timeOf(lesson.startedAt) ? Number.NaN : ended;
}

/**
 * Call B: a lesson closes at its look or its recorded end, whichever is later. It never closes without both: closing the
 * record writes an end (interventionExecutions.ts closeExecution), so one with none is taken as still being delivered. A
 * record corrected to closed without one stays open here until its end is added.
 */
function closesAt(lesson: LessonForLabel): number {
  const closes = Math.max(lookOf(lesson), endOf(lesson));
  return Number.isNaN(closes) || lookOutOfDate(lesson) ? Number.POSITIVE_INFINITY : closes;
}

/** Call B: the other lessons open at any time from this one's start to its look. One recorded as not delivered is no lesson. */
function openAlongside(lesson: LessonForLabel, lessons: readonly LessonForLabel[]): readonly LessonForLabel[] {
  const until = lesson.look ? lookOf(lesson) : Number.POSITIVE_INFINITY;
  return lessons.filter((other) => (
    other !== lesson && other.adherence !== 'not_delivered'
    && timeOf(other.startedAt) <= until && closesAt(other) > timeOf(lesson.startedAt)
  ));
}

/** Calls E and F: the first coded session in the probe window, better than every baseline session. Null when it held. */
function probeFailure(lesson: LessonForLabel, window: LessonLabelRules['delayedProbe']): LessonLabelReason | null {
  const ended = endOf(lesson);
  if (Number.isNaN(ended)) return 'LESSON_NOT_ENDED';
  const { before = [], after = [] } = lesson.look?.evaluation.compared ?? {};
  const probe = buildSessionRateSeries(after).find((session) => {
    const waited = Date.parse(session.observedAt) - ended;
    return waited >= window.minimumHours * MS_PER_HOUR && waited <= window.withinDays * MS_PER_DAY;
  });
  if (!probe || before.length === 0) return 'NO_DELAYED_PROBE_IN_WINDOW';
  const best = Math.min(...buildSessionRateSeries(before).map((session) => session.rate));
  if (best === 0) return 'BASELINE_RANGE_REACHES_ZERO';
  return probe.rate < best ? null : 'DELAYED_PROBE_NOT_HELD';
}

export function decideLessonLabel(input: {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly behaviourKey: string;
  /** Which way is better, as the behaviour's own record says (behaviour_keys.improvement_direction). */
  readonly improvementDirection: ImprovementDirection | null;
  readonly policies: ConvertedLessonPolicies;
  /** The lesson whose label is asked for. The label is this execution's. */
  readonly executionId: string;
  readonly lessons: readonly LessonForLabel[];
}): LessonLabelDecision {
  const { lessons, policies } = input;
  const refuse = (reason: Extract<LessonLabelDecision, { state: 'refused' }>['reasons'][number]): LessonLabelDecision => (
    Object.freeze({ state: 'refused' as const, reasons: Object.freeze([reason]) })
  );
  // The bar is for behaviours that are better when they show less often (OD-2026-12-27-006).
  if (input.improvementDirection !== 'decrease') return refuse('BETTER_IS_NOT_LESS_OFTEN');
  const inScope = (record: Pick<LessonForLabel, 'organizationId' | 'athleteId' | 'behaviourKey'>): boolean => (
    record.organizationId === input.organizationId && record.athleteId === input.athleteId && record.behaviourKey === input.behaviourKey
  );
  if (!lessons.every((lesson) => inScope(lesson) && (!lesson.look || inScope(lesson.look.evaluation)))) return refuse('RECORD_OUT_OF_SCOPE');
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
      if (lessons.some((other) => other !== of && other.adherence !== 'not_delivered' && Number.isNaN(timeOf(other.startedAt)))) {
        reasons.push('OTHER_LESSON_START_UNKNOWN');
      }
    }
    const probe = needs.delayedProbe ? probeFailure(of, policies.labelRules.delayedProbe) : null;
    if (probe) reasons.push(probe);
    return [...new Set(reasons)];
  };
  /** Call A: why another lesson is not an earlier demonstration of this same one. */
  const unrelated = (other: LessonForLabel): LessonLabelReason[] => {
    if (!other.protocolId?.trim() || !lesson.protocolId?.trim()) return ['LESSON_IDENTITY_UNKNOWN'];
    if (other.protocolId !== lesson.protocolId) return ['ANOTHER_LESSON'];
    // A missing time is not a claim about order: `failures` stops a lesson without a look or a start.
    return timeOf(other.startedAt) >= timeOf(lesson.startedAt) || lookOf(other) > lookOf(lesson) ? ['NOT_EARLIER'] : [];
  };
  const others = lessons.filter((other) => other !== lesson)
    .sort((left, right) => (timeOf(left.startedAt) || 0) - (timeOf(right.startedAt) || 0));

  const standings = LESSON_LABELS.map((label): LessonLabelStanding => {
    const rule = policies.labelRules.labels[label];
    const own = failures(lesson, rule);
    if (rule.demonstrations > 1 && !lesson.protocolId?.trim()) own.push('LESSON_IDENTITY_UNKNOWN');
    const earlier = rule.demonstrations > 1 ? others.filter((other) => unrelated(other).length === 0 && failures(other, rule).length === 0) : [];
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
      const reasons = [...unrelated(other), ...failures(other, strongest)];
      return reasons.length > 0 ? [Object.freeze({ executionId: other.executionId, reasons: Object.freeze(reasons) })] : [];
    })),
    openAlongside: Object.freeze(openAlongside(lesson, lessons).map((other) => other.executionId)),
  });
}
