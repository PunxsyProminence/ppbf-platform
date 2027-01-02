import { gymDayIso } from '../../lib/gymTime';
import { barFor, LESSON_LABELS, lessonBarInForce, type LearningPolicyRow, type ObserverCalibrationBar } from './learningPolicies';
import { closesAt, delayRestsOnOneTime, takeBacksAsDated, takeBacksTogether, watchLessonAlone, watchLessonLabel, type LessonForLabel, type LessonLabelWatch, type LessonTakeBack } from './lessonLabelStep';
import type { LessonLedgerInputs } from './lessonLedgerInputs';
import { convertLessonBar } from './lessonPolicyConverter';
import {
  busiestWeek, lastDaysTogether, lessonBaselineWindows, lessonLook, lessonRangeBlockers, sessionDatedAcrossStart, sessionDatedDaysApart, sessionsSinceTier,
  timesOnOneDay, timingRestsOnOneReport, type LessonBaselineWindow, type LessonRecordBlocker,
} from './lessonTestedRange';
import { admitObservations } from './patterns/evidence';
import type { LedgerGap } from './patterns/fromLedger';
import { barInForce, observationFromStored, standingBars, type StoredBehaviourReading } from './patterns/fromStore';
import { buildSessionRateSeries } from './patterns/inference/drift';
import type { ImprovementDirection } from './patterns/inference/singleCase';
import { assessLessonCalibration, type LessonCalibration } from './patterns/lessonCalibration';
import { evaluateValidatedAthleteLesson } from './patterns/lessons';
import { evaluatePatternTiers, patternWindowPhase } from './patterns/tiers';
import type { BehaviourObservation, InterventionAdherence, PatternIntervention } from './patterns/types';

// The lesson evaluator's judging: every lesson of one athlete on one behaviour, from the record as it stands at one review
// point (docs/current/SHADOW_LESSON_CONVERTER_DESIGN.md section 8d). Pure: no database and no clock. It reads the bars, finds
// each lesson's window and its one look, works out whose readings count, asks the engine, names every tested limit the lesson
// is outside, and asks the label step. It saves nothing. lessonEvaluator.ts reads the record and asks; nothing calls that yet.

/** One current execution of this athlete's, as the ledger holds it, begun by the review point or with no start recorded. */
export interface LessonExecution {
  readonly executionId: string;
  readonly protocolId: string | null;
  /** The behaviour its protocol names. Null when it names none: then nobody can say it was not a lesson on this one. */
  readonly behaviourKey: string | null;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly adherence: InterventionAdherence;
  /** lessonLedgerInputs.ts, for the same execution. */
  readonly inputs: Pick<LessonLedgerInputs, 'intervention' | 'gaps' | 'outcome'>;
  /** pilot.knowledge_ladder_snapshot_when_begun and pilot.knowledge_ladder_established_when_begun (SIA-23). */
  readonly patternSnapshotId: string | null;
  readonly patternEstablishedWhenBegun: boolean;
}

export interface LessonRecord {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly behaviourKey: string;
  /** behaviour_keys.improvement_direction. */
  readonly improvementDirection: ImprovementDirection | null;
  /** The end of the last closed gym day. Nothing made later is read, a review included. */
  readonly reviewPoint: string;
  /** The gym's bars in force (listActiveLearningPolicies). */
  readonly activePolicies: readonly LearningPolicyRow[];
  /**
   * The gym's reports of this behaviour, every athlete's: they judge the coach pairs. Those a revision replaced are included,
   * because the label step follows a revision back to them; everything else here is given the live ones only.
   */
  readonly gymReadings: readonly StoredBehaviourReading[];
  /** Every current execution on this behaviour, undelivered ones too, and every one whose protocol names no behaviour. */
  readonly executions: readonly LessonExecution[];
  /** evidence_cutoff of the first `established` snapshot ever saved for this athlete and behaviour, replaced ones included. */
  readonly firstEstablishedCutoff: string | null;
  /** Each lesson's `takeBacks` as the judging last gave them, by current execution id. */
  readonly savedTakeBacks: ReadonlyMap<string, readonly LessonTakeBack[]>;
  /** The lessons that were ever given a label, by current execution id, each with the end it had when it was last given one. */
  readonly everLabelled: ReadonlyMap<string, string | null>;
  /** The gym days with a recorded visit. Null when not read. */
  readonly visitDays: readonly string[] | null;
}

type WithoutSaved<Watch> = Watch extends unknown ? Omit<Watch, 'saved'> : never;

type LessonAnswer = (
  /** Not looked at. It stays open, so it stops the stronger labels of the lessons after it (design section 8c). */
  | { readonly state: 'no_look'; readonly executionId: string; readonly reasons: readonly (LedgerGap | 'NO_SESSION_BEFORE_LESSON' | 'NO_LOOK_YET' | 'TOO_MANY_POSSIBLE_LOOKS')[] }
  | {
    /** `review_missing`: the look is made, and no coach had reviewed the lesson by the review point. */
    readonly state: 'looked' | 'review_missing';
    readonly executionId: string;
    readonly look: NonNullable<LessonForLabel['look']>;
    readonly watch: WithoutSaved<LessonLabelWatch>;
  }
) & {
  /**
   * From the record with every session put on one day (`onOneDay`). Its label counts like any other's, but its reasons and times are of
   * dates nobody gave: they may tell of a relapse that never happened, and are not to be shown as what did.
   */
  readonly datesMoved: boolean;
};

export type JudgedLesson = LessonAnswer & {
  /**
   * What the caller stores for the lesson in place of what it had: every take-back so far, once each, from all its judgings but the one
   * for a delayed check that rests on one time, with all the readings any of them named. What only moved dates show is marked, and the
   * record as dated is never told of it. The list is there to be handed in again, not to be shown.
   */
  readonly takeBacks: readonly LessonTakeBack[];
  /**
   * Only in a record judged more than once (design section 8d, steps 5 and 8): the other answers that let no label stand, each whole,
   * in the order of the judgings, and once when two say the same. Absent when there is none. That of the judging for a delayed check that
   * rests on one time counts only when it is lower than the answer of all the others.
   */
  readonly alsoWithheld?: readonly LessonAnswer[];
};

export type LessonJudgement =
  | { readonly state: 'not_judged'; readonly reason: 'NO_LESSON_BAR_IN_FORCE' | 'LESSON_BAR_REFUSED' | 'BETTER_IS_NOT_LESS_OFTEN'; readonly details: readonly string[] }
  | { readonly state: 'judged'; readonly lessons: readonly JudgedLesson[] };

/**
 * The most ways the uncertain days behind one lesson's answer are tried in together. They double with each session that may have been
 * held on two days, so without a limit one record could hold up the night. It is a safety stop and no measure of the lesson: past it
 * the lesson is not answered, which is stricter than any answer. The days of a lesson that can only refuse come on top: they add up, and
 * do not double.
 */
const MOST_WAYS = 64;

/** The gym's calibration bar in force; null when there is none, or none that can be read: then no coach counts. */
function calibrationBar(policies: readonly LearningPolicyRow[]): ObserverCalibrationBar | null {
  const row = barInForce(policies, 'observer_calibration');
  try {
    return row && barFor('observer_calibration', row.parameters) as ObserverCalibrationBar;
  } catch {
    return null;
  }
}

/**
 * Asks once for each state of the record. The look and the first reach are asked for day by day, and each asking is a run of
 * an engine; between two days with nothing new to read there is nothing new to answer. So the runs are bounded by the days
 * the record changes on, never by the days that pass.
 */
function oncePerState<T>(stateAt: (asOf: string) => string, ask: (asOf: string) => T, mayGoOn: () => void): (asOf: string) => T {
  const answers = new Map<string, T>();
  return (asOf) => {
    const state = stateAt(asOf);
    if (!answers.has(state)) {
      mayGoOn();
      answers.set(state, ask(asOf));
    }
    return answers.get(state)!;
  };
}

/** What an answer lets the lesson have: its label if it stands, then the label earned. One that is not answered has the least. */
function gradeOf(answer: LessonAnswer): number {
  if (answer.state === 'no_look') return -2;
  if (answer.watch.state === 'refused') return -1;
  const { standing, decision } = answer.watch;
  const rank = decision.label === null ? 0 : LESSON_LABELS.indexOf(decision.label) + 1;
  return (standing === 'standing' ? rank * 10 : 0) + rank;
}

/** The same, and between two alike how few reasons speak against the lesson and against those it could rest on. */
function leniencyOf(answer: LessonAnswer): number {
  if (answer.state === 'no_look' || answer.watch.state === 'refused') return gradeOf(answer);
  const { standings, notCounted } = answer.watch.decision;
  return gradeOf(answer) + 1 / (2 + [...standings, ...notCounted].reduce((count, { reasons }) => count + reasons.length, 0));
}

const labelStands = (answer: LessonAnswer): boolean => answer.state !== 'no_look' && answer.watch.state === 'watched' && answer.watch.standing === 'standing';

const CONTRADICTIONS: readonly string[] = ['SESSION_DATED_ACROSS_START', 'SESSION_DATED_DAYS_APART'] satisfies LessonRecordBlocker[];
const namesContradiction = (answer: LessonAnswer): boolean => answer.state !== 'no_look' && answer.look.evaluation.blockers.some((each) => CONTRADICTIONS.includes(each));

/** What an answer tells. Two say the same when only the engine's working differs, or the order of the readings a take-back rests on. */
const told = (answer: LessonAnswer): string => JSON.stringify(
  answer.state === 'no_look' ? answer.reasons : [answer.state, answer.look.evaluation.blockers, answer.watch],
  (key, value) => (key === 'restedOn' ? value.map((each: unknown) => JSON.stringify(each)).sort() : value),
);

/**
 * One lesson's answer from all its judgings. A label stands only when every one gives it, and then it is the weakest. An answer that
 * names a contradiction in the lesson's own readings as they are dated comes first, then the strictest, then the earliest judging's:
 * when all give the same, that of the record as dated.
 */
function strictest(answers: readonly LessonAnswer[]): LessonAnswer & Pick<JudgedLesson, 'alsoWithheld'> {
  const kept = answers.find((each) => !each.datesMoved && namesContradiction(each)) ?? answers.reduce((left, right) => (gradeOf(right) < gradeOf(left) ? right : left));
  const said = new Set([told(kept)]);
  const others = answers.filter((each) => {
    if (labelStands(each) || said.has(told(each))) return false;
    said.add(told(each));
    return true;
  });
  return others.length === 0 ? kept : Object.freeze({ ...kept, alsoWithheld: Object.freeze(others) });
}

/**
 * The readings that are live. Only a coach's own revision replaces one: the same coach's, of the same athlete's same moment, and not a
 * failed capture, which has no standing to remove evidence. The write path holds a revision to most of this; the judging does not rest on it.
 */
export function liveRows(rows: readonly StoredBehaviourReading[]): readonly StoredBehaviourReading[] {
  const replaces = (id: string | null, row: StoredBehaviourReading): string => JSON.stringify([
    id, row.organization_id, row.athlete_id, row.behaviour_key, row.observer_account_id, new Date(row.observed_at).getTime(),
  ]);
  const replaced = new Set(rows.filter((row) => row.source_quality !== 'failed').map((row) => replaces(row.supersedes_observation_id, row)));
  return rows.filter((row) => !replaced.has(replaces(row.observation_id, row)));
}

/**
 * The record again with every session on one day (lessonTestedRange.ts), a teammate's too; none when every session is. A session is
 * the gym's: every athlete's readings of it say which day it was.
 */
function onOneDay(record: LessonRecord): readonly LessonRecord[] {
  const coded = (row: StoredBehaviourReading) => {
    const { organizationId, sessionId, observedAt } = observationFromStored(row);
    return { sessionId: JSON.stringify([organizationId, sessionId]), observedAt };
  };
  const readable = (row: StoredBehaviourReading): boolean => row.source_quality !== 'failed' && !Number.isNaN(new Date(row.observed_at).getTime());
  return timesOnOneDay(liveRows(record.gymReadings).filter(readable).map(coded)).map((timeOf) => ({
    ...record, gymReadings: record.gymReadings.map((row) => (readable(row) ? { ...row, observed_at: timeOf(coded(row)) } : row)),
  }));
}

/** One judging's answer about a lesson, and the take-backs of the day on which this lesson's own watch is the strictest. */
interface Answered {
  readonly answer: LessonAnswer;
  readonly found: readonly (readonly LessonTakeBack[])[];
}

/** A lesson's answers from one state of the record. `marked` is that of the judging for a delayed check that rests on one time. */
interface FromOneState {
  readonly judged: readonly [Answered, ...Answered[]];
  readonly marked: LessonAnswer | null;
}

/** Whether a coach had reviewed the lesson by then. */
const isReviewed = (outcome: LessonExecution['inputs']['outcome'], by: string): boolean => outcome !== null && Date.parse(outcome.reviewedAt ?? '') <= Date.parse(by);

/**
 * Every lesson's answer. One that was ever given a label is watched on while its review is missing (8305699818): the record is judged once
 * more as if its review stood, and of that only its take-backs are kept. Else the label could stand again once the coach who marked a
 * relapse in that time no longer counts. Reopening a lesson clears its end as well, and closing it on the screen makes that the moment of
 * closing, so it is judged with the end its label was given on: with another, there may be no label to watch. A start corrected to after
 * that end leaves it its own.
 *
 * `mayGoOn` is asked before every run of an engine and of the label step. It answers nothing: it throws to stop the judging, and then
 * there is no answer at all (the time limit, 8249394648). Left out, nothing stops it, and no answer depends on it.
 */
export function judgeLessons(record: LessonRecord, mayGoOn: () => void = () => undefined): LessonJudgement {
  const judgement = judgedAsReviewed(record, mayGoOn);
  const { everLabelled, executions, reviewPoint } = record;
  const waiting = new Set(executions.filter(({ executionId, inputs }) => everLabelled.has(executionId) && !isReviewed(inputs.outcome, reviewPoint)));
  if (judgement.state === 'not_judged' || waiting.size === 0) return judgement;
  const asIfReviewed = judgedAsReviewed({
    ...record, executions: executions.map((each) => {
      if (!waiting.has(each)) return each;
      const { executionId, inputs } = each;
      const labelledEnd = everLabelled.get(executionId)!;
      const endedAt = Date.parse(labelledEnd ?? '') >= Date.parse(each.startedAt ?? '') ? labelledEnd : each.endedAt;
      return { ...each, endedAt, inputs: { ...inputs, intervention: inputs.intervention && { ...inputs.intervention, endedAt }, outcome: {
        outcomeId: 'none', interventionId: executionId, matchState: 'match', reviewedByAccountId: 'nobody', reviewedAt: reviewPoint,
      } } };
    }),
  }, mayGoOn) as typeof judgement;
  const ids = new Set([...waiting].map(({ executionId }) => executionId));
  return Object.freeze({ ...judgement, lessons: Object.freeze(judgement.lessons.map((each, index) => (
    ids.has(each.executionId) ? Object.freeze({ ...each, takeBacks: asIfReviewed.lessons[index].takeBacks }) : each))) });
}

/** Every lesson's answer, each with the review it has. */
function judgedAsReviewed(record: LessonRecord, mayGoOn: () => void): LessonJudgement {
  const savedTakeBacks = new Map([...record.savedTakeBacks].map(([executionId, stored]) => [executionId, takeBacksAsDated(stored)]));
  const asDated = judgedAsDated({ ...record, savedTakeBacks }, false, mayGoOn);
  if (asDated.state === 'not_judged') return asDated;
  // No date can be known to be wrong, so none is corrected: a label has to stand on the record both ways (8243876119).
  const judgings = [asDated, ...onOneDay(record).map((moved) => judgedAsDated(moved, true, mayGoOn))].flatMap((each) => (each.state === 'judged' ? [each.answers] : []));
  const lessons = asDated.answers.map(({ judged: [{ answer: { executionId } }] }, index): JudgedLesson => {
    const all = judgings.flatMap((each) => each[index].judged);
    const stored = record.savedTakeBacks.has(executionId) ? record.savedTakeBacks.get(executionId)! : [];
    const found = (datesMoved: boolean) => all.flatMap((each) => (each.answer.datesMoved === datesMoved ? each.found : []));
    const answers = all.map(({ answer }) => answer);
    // Last, and only when it is lower than the answer of all these: that one wins every tie, with its reasons and its `datesMoved`.
    const lower = judgings.flatMap((each) => each[index].marked ?? []).filter((each) => gradeOf(each) < gradeOf(strictest(answers)));
    return Object.freeze({ ...strictest([...answers, ...lower]), takeBacks: takeBacksTogether(stored, found(false), found(true)) });
  });
  return Object.freeze({ state: 'judged' as const, lessons: Object.freeze(lessons) });
}

/**
 * Every lesson's answers from one state of the record, taking its dates as they are: one, a second when a lesson has a reason that may only
 * withhold, and one apart when a delayed check rests on one time.
 */
function judgedAsDated(record: LessonRecord, datesMoved: boolean, mayGoOn: () => void): Extract<LessonJudgement, { state: 'not_judged' }> | { readonly state: 'judged'; readonly answers: readonly FromOneState[] } {
  const { organizationId, athleteId, behaviourKey, reviewPoint, activePolicies, improvementDirection } = record;
  const scope = { organizationId, athleteId, behaviourKey };
  const notJudged = (reason: Extract<LessonJudgement, { state: 'not_judged' }>['reason'], details: readonly string[] = []): Extract<LessonJudgement, { state: 'not_judged' }> => (
    Object.freeze({ state: 'not_judged' as const, reason, details: Object.freeze([...details]) })
  );
  const bar = lessonBarInForce(activePolicies);
  if (!bar) return notJudged('NO_LESSON_BAR_IN_FORCE');
  const converted = convertLessonBar(bar);
  if (converted.state !== 'converted') return notJudged('LESSON_BAR_REFUSED', [...converted.reasons, ...converted.missingFields]);
  // OD-2026-12-27-006: the values were tested on faults only.
  if (improvementDirection !== 'decrease') return notJudged('BETTER_IS_NOT_LESS_OFTEN');
  const { policies } = converted;
  const { verdictPolicy, dualCriterionRule, lessonPolicy } = policies.behaviourLesson;

  const live = liveRows(record.gymReadings).map(observationFromStored);
  const own = live.filter((reading) => reading.athleteId === athleteId);
  /** Any coded reading, counting or not (lessonTestedRange.ts). */
  const coded = admitObservations(scope, own, reviewPoint).admitted;
  const times = live.map((reading) => Date.parse(reading.observedAt)).sort((left, right) => left - right);
  const madeBy = (asOf: string): number => times.filter((time) => time <= Date.parse(asOf)).length;

  const { bar: patternBar, calibration: tierCalibration } = standingBars(activePolicies);
  // Each reading's gym day, worked out once: it is the slow part.
  const [gymDays, codedDays] = [live, coded].map((readings) => readings.map((reading) => gymDayIso(reading.observedAt) ?? ''));
  const windowFrom = (asOf: string): string => (patternBar && patternWindowPhase(patternBar, asOf)?.[0].from) ?? '';
  /**
   * Whether the record gives `established` at a time, as patterns/fromStore.ts asks it, with the athlete's readings from before
   * the window already left out. The tier engine leaves them out itself, but dates every one of them again to do it. It is not
   * asked when all that was coded in the window, counting or not, has too few sessions or settings: less is counted, never more.
   */
  const established = (asOf: string): boolean => {
    if (!patternBar) return false;
    const [from, needs] = [windowFrom(asOf), patternBar.tiers.established];
    const observations = coded.filter((reading, index) => codedDays[index] >= from && Date.parse(reading.observedAt) <= Date.parse(asOf));
    const distinct = (key: 'sessionId' | 'taskContextKey'): number => new Set(observations.map((reading) => reading[key])).size;
    return distinct('sessionId') >= needs.minimumSessions && distinct('taskContextKey') >= needs.minimumContexts && evaluatePatternTiers({
      ...scope, asOf, observations, calibrationReadings: live, bar: patternBar, calibration: tierCalibration, calibrationPhases: patternWindowPhase(patternBar, asOf),
    }).tier === 'established';
  };
  // The tier engine reads what was made by then and drops what has left its window, so its answer moves only with those two.
  const establishedAt = oncePerState(
    (asOf) => { const from = windowFrom(asOf); return `${madeBy(asOf)}/${gymDays.filter((day) => day < from).length}`; },
    established, mayGoOn,
  );

  const calibration = calibrationBar(activePolicies);
  const at = (reading: BehaviourObservation): number => Date.parse(reading.observedAt);
  const points = (readings: Parameters<typeof buildSessionRateSeries>[0] = []): number => buildSessionRateSeries(readings).length;

  const none = (...reasons: Extract<JudgedLesson, { state: 'no_look' }>['reasons']) => ({ state: 'no_look' as const, reasons: Object.freeze(reasons) });

  const lookUnder = (
    { baselineFrom }: LessonBaselineWindow, intervention: PatternIntervention,
    { endedAt, inputs: { outcome }, patternSnapshotId, patternEstablishedWhenBegun }: LessonExecution, datedDaysApart: boolean,
  ) => {
    const { startedAt } = intervention;
    const beforeStart = (reading: BehaviourObservation): boolean => at(reading) < Date.parse(startedAt);
    // A session across the window's start is left out whole, unless it reaches the lesson: then the engine is given all of it, so
    // that a fault or a held attempt after the lesson can still block. One reading with a wrong date must not hide a session. It
    // can only block: nothing in it counts, for either series, transfer or retention. Admitted readings alone place a session, so
    // a failed capture cannot.
    const sessionsOf = (readings: readonly BehaviourObservation[]) => new Set(readings.map((reading) => reading.sessionId));
    const begunBefore = sessionsOf(coded.filter((reading) => at(reading) < Date.parse(baselineFrom)));
    const observationsAt = (asOf: string): readonly BehaviourObservation[] => {
      // By what was made by then: a later reading is not there for the engine, so it cannot keep the session out of a series.
      const reachesLesson = sessionsOf(coded.filter((reading) => !beforeStart(reading) && at(reading) <= Date.parse(asOf)));
      return own.filter((reading) => reachesLesson.has(reading.sessionId) || !begunBefore.has(reading.sessionId));
    };
    const cannotCount = new Set(own.filter((reading) => begunBefore.has(reading.sessionId)).map((reading) => reading.observationId));
    // Worked out from the very readings the engine gets.
    const calibrationAt = oncePerState((asOf) => asOf, (asOf): Pick<LessonCalibration, 'verdicts' | 'held'> => {
      const { verdicts, held } = assessLessonCalibration({
        ...scope, observations: observationsAt(asOf), calibrationReadings: live, calibration, baselineFrom, interventionStart: startedAt, asOf,
      });
      return { held, verdicts: new Map([...verdicts].map(([id, verdict]) => [id, cannotCount.has(id) && verdict === 'counting' ? 'unverified' : verdict])) };
    }, mayGoOn);
    // The look's own day is asked about first for its points and then for its answer: one run.
    const evaluate = oncePerState((asOf) => asOf, (asOf) => evaluateValidatedAthleteLesson({
      ...scope, intervention, outcome, asOf, reviewedBy: reviewPoint, improvementDirection, dualCriterionRule,
      policy: lessonPolicy, singleCaseDesignPolicy: verdictPolicy, calibration: calibrationAt(asOf),
      patternState: patternEstablishedWhenBegun ? 'ESTABLISHED_IN_CONTEXT' : 'INSUFFICIENT_EVIDENCE',
      preObservations: observationsAt(asOf).filter(beforeStart), postObservations: observationsAt(asOf).filter((reading) => !beforeStart(reading)),
    }), mayGoOn);
    const found = lessonLook({
      readings: coded, startedAt, until: reviewPoint,
      pointsBy: oncePerState((asOf) => String(madeBy(asOf)), (asOf) => points(evaluate(asOf).compared?.after), mayGoOn),
    });
    if (!found) return none('NO_LOOK_YET');

    const engine = evaluate(found.asOf);
    const outside = lessonRangeBlockers({
      baselinePoints: points(engine.compared?.before),
      afterPoints: found.afterPoints,
      busiestWeek: busiestWeek(coded, baselineFrom, found.asOf),
      // With no `established` snapshot when it began the engine already blocks it by that name, and there is no tier to count from.
      sessionsSinceTier: patternEstablishedWhenBegun
        ? sessionsSinceTier({ readings: coded, startedAt, establishedAt, firstSavedCutoff: record.firstEstablishedCutoff }) : 0,
    });
    // Asked of all that is coded up to tonight: a session held after the look can have put one early date in the baseline, and a
    // relapse with one chance dated before the look is hidden from the watch.
    const across = sessionDatedAcrossStart(coded, startedAt);
    // The very reports the engine timed: those that count at the look, of all it was given but the ones it names as left out (a session
    // on both sides of the lesson's start). It times every coach's report, those of a chance in dispute too, but compares only one of each
    // chance and none in dispute.
    const leftOut = new Set(engine.excluded.flatMap(({ kind, id }) => (kind === 'observation' ? [id] : [])));
    const timed = observationsAt(found.asOf).filter((reading) => (
      !leftOut.has(reading.observationId) && calibrationAt(found.asOf).verdicts.get(reading.observationId) === 'counting'
    ));
    const timedAfter = timed.filter((reading) => !beforeStart(reading));
    // Only of a lesson that passed: there is nothing to withhold from another.
    const timedByOne = engine.eligible && timingRestsOnOneReport(timed.filter(beforeStart), timedAfter);
    const mayOnlyWithhold = [
      ...(across ? ['SESSION_DATED_ACROSS_START' as const] : []), ...(datedDaysApart ? ['SESSION_DATED_DAYS_APART' as const] : []),
      ...(timedByOne ? ['SERIES_TIMING_DIFFERS' as const] : []),
    ];
    const lookNaming = (...withheldFor: typeof mayOnlyWithhold) => {
      const named = [...withheldFor, ...outside];
      const evaluation = Object.freeze({
        ...engine, eligible: engine.eligible && named.length === 0, blockers: Object.freeze([...named, ...engine.blockers]),
      });
      return Object.freeze({ evaluation, baselineFrom, patternSnapshotId, patternEstablishedWhenBegun });
    };
    const [look, stopped] = [lookNaming(), mayOnlyWithhold.length > 0 ? lookNaming(...mayOnlyWithhold) : null];
    // Of a lesson nothing else stops. It withholds the stronger labels only, so it is no blocker: the label step gives it as their reason.
    const delayByOne = look.evaluation.eligible && stopped === null && engine.compared !== null
      && delayRestsOnOneTime({ startedAt, endedAt }, engine.compared, timedAfter, policies.labelRules.delayedProbe);
    // Whose readings count is asked again tonight (Q8, #3005 comment 8149460254): a pair that lapsed suspends the label.
    const { verdicts, held } = calibrationAt(reviewPoint);
    const inHeld = new Set(held.flatMap(({ observationIds }) => observationIds));
    return {
      state: isReviewed(outcome, reviewPoint) ? 'looked' as const : 'review_missing' as const,
      look,
      /** The same look with the reasons that may only withhold a label; null when the lesson has none. */
      stopped,
      /** The same look when its delayed check rests on one recorded time; null when it does not. */
      marked: delayByOne ? Object.freeze({ ...look, delayRestsOnOneTime: true }) : null,
      counting: new Set([...verdicts].flatMap(([id, verdict]) => (verdict === 'counting' && !inHeld.has(id) ? [id] : []))),
    };
  };

  type Look = ReturnType<typeof lookUnder> & { readonly lastDay: number | null };
  /** One look for each day the last session before the lesson may have been held on: one, unless the record leaves that open. */
  const looksAt = (execution: LessonExecution): readonly [Look, ...Look[]] => {
    const { intervention, gaps } = execution.inputs;
    if (!intervention) return [{ ...none(...gaps), lastDay: null }];
    const windows = lessonBaselineWindows(coded, intervention.startedAt);
    // On one of its days is enough: the label has to stand on every one.
    const datedDaysApart = windows.some(({ baselineFrom }) => sessionDatedDaysApart(coded, baselineFrom));
    const [first, ...others] = windows.map((window): Look => ({ ...lookUnder(window, intervention, execution, datedDaysApart), lastDay: window.lastDay }));
    return first ? [first, ...others] : [{ ...none('NO_SESSION_BEFORE_LESSON'), lastDay: null }];
  };
  type Looks = ReadonlyMap<LessonExecution, readonly [Look, ...Look[]]>;
  const looks: Looks = new Map(record.executions.map((execution) => [execution, looksAt(execution)]));
  // The replaced ones too: a saved take-back can name one, and its revision keeps that verdict.
  const readings = record.gymReadings.filter((row) => row.athlete_id === athleteId).map(observationFromStored);
  /** An execution as the label step reads it, with one of its looks. */
  const forLabel = (each: LessonExecution, found: Look): LessonForLabel => ({
    organizationId, athleteId, behaviourKey: each.behaviourKey ?? behaviourKey, executionId: each.executionId, protocolId: each.protocolId,
    startedAt: each.startedAt, endedAt: each.endedAt, adherence: each.adherence, behaviourUnknown: each.behaviourKey === null,
    look: found.state === 'no_look' ? null : found.look,
  });

  /** At how many times a lesson closes, over all of its days. */
  const closings = (looks: Looks, other: LessonExecution): number => new Set(looks.get(other)!.map((look) => closesAt(forLabel(other, look)))).size;

  /**
   * Whether the doubt about one lesson's look can change the label of another. Only a delivered one that began earlier can: one
   * that began later is open to the lesson from its start whatever its look, and one not delivered is no lesson to the label
   * step. An earlier one bears on it by what it showed, when it is the same lesson given before and was looked at on some day, and
   * otherwise by when it closed. (What is said of the others in `notCounted` is then of one of their looks.)
   */
  const bearsOn = (looks: Looks, lesson: LessonExecution, other: LessonExecution): boolean => {
    if (other.adherence === 'not_delivered' || !(Date.parse(other.startedAt ?? '') < Date.parse(lesson.startedAt ?? ''))) return false;
    const others = looks.get(other)!;
    return (lesson.protocolId !== null && other.protocolId === lesson.protocolId && others.some((look) => look.state !== 'no_look'))
      || closings(looks, other) > 1;
  };

  /**
   * Whether an earlier lesson can do no more than refuse the one after it: it passed on none of its days, so no label rests on it, and it
   * closes at one time whichever is right. Then nothing but its own look decides whether it refuses, whatever the days of the others are.
   */
  const onlyRefuses = (looks: Looks, other: LessonExecution): boolean => (
    closings(looks, other) === 1 && looks.get(other)!.every((look) => look.state === 'no_look' || !look.look.evaluation.eligible)
  );

  type Way = ReadonlyMap<LessonExecution, number>;
  const waysOf = (lessons: readonly LessonExecution[], most: number): readonly Way[] | null => (lessons.length === 0 ? [new Map()]
    : lastDaysTogether(coded, lessons.map((each) => each.inputs.intervention!.startedAt), most)?.map((way) => new Map(lessons.map((each, index) => [each, way[index]]))) ?? null);

  /** One lesson's answer: under every day its last session may have been of, and beside every look of the others that bears on it, the strictest. */
  const answer = (looks: Looks, execution: LessonExecution): Answered => {
    const { executionId } = execution;
    const own = looks.get(execution)!;
    /** The label step's answer beside one look of each lesson, and this lesson's own watch with its take-backs: the same one, unless that answer is a refusal. */
    const ask = (mine: Exclude<Look, { state: 'no_look' }>, lookOf: (each: LessonExecution) => Look) => {
      mayGoOn();
      const input = {
        ...scope, improvementDirection, policies, executionId, asOf: reviewPoint, readings,
        lessons: record.executions.map((each) => forLabel(each, lookOf(each))),
        counting: new Map(record.executions.flatMap((each) => {
          const found = lookOf(each);
          return found.state === 'no_look' ? [] : [[each.executionId, found.counting] as const];
        })),
        savedTakeBacks: record.savedTakeBacks, visitDays: record.visitDays,
      };
      const from = (watched: LessonLabelWatch) => {
        const { saved, ...watch } = { saved: [] as readonly LessonTakeBack[], ...watched };
        return { answer: { state: mine.state, executionId, look: mine.look, watch, datesMoved }, saved };
      };
      const shown = from(watchLessonLabel(input));
      return { shown, itself: shown.answer.watch.state === 'refused' ? from(watchLessonAlone(input)) : shown };
    };
    const strictestOf = <One extends { readonly answer: LessonAnswer }>(days: readonly One[]): One => days.reduce((left, right) => (leniencyOf(right.answer) < leniencyOf(left.answer) ? right : left));
    // The take-backs of one day, and of no other: another day has another window, and who counted in that one is not for this one to keep.
    // The strictest by its own watch: a refusal over another lesson is as strict on every day it comes up, so it cannot tell which.
    const takeBacksOf = (asked: readonly ReturnType<typeof ask>[]) => strictestOf(asked.map(({ itself }) => itself)).saved;
    // No look on one of its days: a label would not stand on every day, whatever the others show.
    const without = own.find((look) => look.state === 'no_look');
    if (without?.state === 'no_look') return { answer: Object.freeze({ ...none(...without.reasons), executionId, datesMoved }), found: [] };
    const uncertain = record.executions.filter((each) => looks.get(each)!.length > 1 && (each === execution || bearsOn(looks, execution, each)));
    const alone = uncertain.filter((each) => each !== execution && onlyRefuses(looks, each));
    const ways = waysOf(uncertain.filter((each) => !alone.includes(each)), MOST_WAYS);
    if (ways === null) {
      // Its take-backs still: its own watch on each of its days, each other lesson closed as early as it can have been.
      const soonest = new Map(record.executions.map((each) => [each, looks.get(each)!.reduce((left, right) => (closesAt(forLabel(each, right)) < closesAt(forLabel(each, left)) ? right : left))]));
      const asked = own.flatMap((mine) => (mine.state === 'no_look' ? [] : [ask(mine, (each) => (each === execution ? mine : soonest.get(each)!))]));
      return { answer: Object.freeze({ ...none('TOO_MANY_POSSIBLE_LOOKS'), executionId, datesMoved }), found: [takeBacksOf(asked)] };
    }
    // The days of those that can only refuse are not multiplied. For each day of this lesson's own, all of them are put on their first
    // day in one round, on their second in the next, beside the first of the ways that has that day of this lesson's.
    const pairs = alone.map((each) => [each, waysOf([...uncertain.filter((one) => one === execution), each], Number.POSITIVE_INFINITY)!] as const);
    const tried = ways.flatMap((way, index): readonly Way[] => {
      const isBeside = (other: Way): boolean => other.get(execution) === way.get(execution);
      const days = pairs.map(([each, both]) => [each, both.filter(isBeside).map((pair) => pair.get(each)!)] as const);
      const rounds = ways.findIndex(isBeside) === index ? Math.max(1, ...days.map(([, on]) => on.length)) : 1;
      return Array.from({ length: rounds }, (_, round) => new Map([...way, ...days.map(([each, on]) => [each, on[Math.min(round, on.length - 1)]] as const)]));
    });
    const answers = tried.flatMap((way) => {
      const lookOf = (each: LessonExecution): Look => {
        const [first, ...others] = looks.get(each)!;
        return others.find(({ lastDay }) => lastDay === way.get(each)) ?? first;
      };
      const mine = lookOf(execution);
      return mine.state === 'no_look' ? [] : [ask(mine, lookOf)];
    });
    return { answer: Object.freeze(strictestOf(answers.map(({ shown }) => shown)).answer), found: [takeBacksOf(answers)] };
  };

  // These reasons may only withhold (8230344996). One takes a lesson from behind the label of those after it, and with it a
  // LOOK_OUT_OF_DATE it caused there. So when a lesson has one the record is judged without them and with them, on the same engine runs.
  // Judging it with only some of them named, as was done before with SESSION_DATED_ACROSS_START alone, could withhold nothing more. A
  // label that stands with all named is of a lesson with none of its own. The reasons of the others only decide which lessons count
  // toward a label past one lesson: with fewer named no fewer count, so the label is no weaker than with all named. And whatever refuses
  // it with some named refuses it with none named too. The three other refusals of a look or a stored take-back are asked of every
  // earlier lesson, counted or not. LOOK_OUT_OF_DATE is asked of those behind the label, and one that is behind it with some named is
  // behind it with none, because every label past one lesson asks the same of each lesson (tested).
  const judgedTwice = [...looks.values()].some((each) => each.some((look) => look.state !== 'no_look' && look.stopped !== null));
  const stoppedLook = (look: Look): Look => (look.state === 'no_look' || look.stopped === null ? look : { ...look, look: look.stopped });
  const stoppedLooks: Looks = new Map([...looks].map(([execution, [first, ...others]]) => [execution, [stoppedLook(first), ...others.map(stoppedLook)]]));
  // A delayed check that rests on one time is asked in a judging of its own, with those reasons named too. It hands over no take-backs: it
  // can choose another of the days the last session may have been on, and with it other ones.
  const markedOnce = [...looks.values()].some((each) => each.some((look) => look.state !== 'no_look' && look.marked !== null));
  const markedLook = (look: Look): Look => (look.state === 'no_look' || look.marked === null ? stoppedLook(look) : { ...look, look: look.marked });
  const markedLooks: Looks = new Map([...looks].map(([execution, [first, ...others]]) => [execution, [markedLook(first), ...others.map(markedLook)]]));
  const answers = record.executions.filter((execution) => execution.behaviourKey !== null).map((execution): FromOneState => ({
    judged: [answer(looks, execution), ...(judgedTwice ? [answer(stoppedLooks, execution)] : [])], marked: markedOnce ? answer(markedLooks, execution).answer : null,
  }));
  return { state: 'judged', answers };
}
