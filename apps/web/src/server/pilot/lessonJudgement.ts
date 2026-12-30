import { gymDayIso } from '../../lib/gymTime';
import { barFor, LESSON_LABELS, lessonBarInForce, type LearningPolicyRow, type ObserverCalibrationBar } from './learningPolicies';
import { closesAt, watchLessonLabel, type LessonForLabel, type LessonLabelWatch, type LessonTakeBack } from './lessonLabelStep';
import type { LessonLedgerInputs } from './lessonLedgerInputs';
import { convertLessonBar } from './lessonPolicyConverter';
import {
  busiestWeek, lastDaysTogether, lessonBaselineWindows, lessonLook, lessonRangeBlockers, sessionDatedAcrossStart, sessionDatedDaysApart, sessionsSinceTier,
  type LessonBaselineWindow, type LessonRecordBlocker,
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
  /** What the label step last asked to be kept, by current execution id. */
  readonly savedTakeBacks: ReadonlyMap<string, readonly LessonTakeBack[]>;
  /** The gym days with a recorded visit. Null when not read. */
  readonly visitDays: readonly string[] | null;
}

export type JudgedLesson = (
  /** Not looked at. It stays open, so it stops the stronger labels of the lessons after it (design section 8c). */
  | { readonly state: 'no_look'; readonly executionId: string; readonly reasons: readonly (LedgerGap | 'NO_SESSION_BEFORE_LESSON' | 'NO_LOOK_YET' | 'TOO_MANY_POSSIBLE_LOOKS')[] }
  | {
    /** `review_missing`: the look is made, and no coach had reviewed the lesson by the review point. */
    readonly state: 'looked' | 'review_missing';
    readonly executionId: string;
    readonly look: NonNullable<LessonForLabel['look']>;
    readonly watch: LessonLabelWatch;
  }
) & {
  /**
   * Only in a record judged twice, without `SESSION_DATED_DAYS_APART` and with it (design section 8d, step 5), and only when neither
   * judging lets a label stand: the other judging's answer, whole. Its reasons hold as well as these.
   */
  readonly alsoWithheld?: JudgedLesson;
};

export type LessonJudgement =
  | { readonly state: 'not_judged'; readonly reason: 'NO_LESSON_BAR_IN_FORCE' | 'LESSON_BAR_REFUSED' | 'BETTER_IS_NOT_LESS_OFTEN'; readonly details: readonly string[] }
  | { readonly state: 'judged'; readonly lessons: readonly JudgedLesson[] };

/**
 * The most ways the uncertain days behind one lesson's answer are tried in. They double with each session that may have been held
 * on two days, so without a limit one record could hold up the night. It is a safety stop and no measure of the lesson: past it
 * the lesson is not answered, which is stricter than any answer.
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
function oncePerState<T>(stateAt: (asOf: string) => string, ask: (asOf: string) => T): (asOf: string) => T {
  const answers = new Map<string, T>();
  return (asOf) => {
    const state = stateAt(asOf);
    if (!answers.has(state)) answers.set(state, ask(asOf));
    return answers.get(state)!;
  };
}

/**
 * How much an answer lets the lesson have: its label if it stands, then the label earned, then how few reasons speak
 * against it and against the lessons it could rest on. One that is not answered has the least.
 */
function leniencyOf(answer: JudgedLesson): number {
  if (answer.state === 'no_look') return -2;
  if (answer.watch.state === 'refused') return -1;
  const { standing, decision } = answer.watch;
  const rank = decision.label === null ? 0 : LESSON_LABELS.indexOf(decision.label) + 1;
  const against = [...decision.standings, ...decision.notCounted].reduce((count, { reasons }) => count + reasons.length, 0);
  return (standing === 'standing' ? rank * 10 : 0) + rank + 1 / (1 + against);
}

const labelStands = (answer: JudgedLesson): boolean => answer.state !== 'no_look' && answer.watch.state === 'watched' && answer.watch.standing === 'standing';

export function judgeLessons(record: LessonRecord): LessonJudgement {
  const { organizationId, athleteId, behaviourKey, reviewPoint, activePolicies, improvementDirection } = record;
  const scope = { organizationId, athleteId, behaviourKey };
  const notJudged = (reason: Extract<LessonJudgement, { state: 'not_judged' }>['reason'], details: readonly string[] = []): LessonJudgement => (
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

  // Only a coach's own revision replaces a reading: the same coach's, of the same athlete's same moment, and not a failed capture,
  // which has no standing to remove evidence. The write path holds a revision to most of this; the judging does not rest on it.
  const replaces = (id: string | null, row: StoredBehaviourReading): string => JSON.stringify([
    id, row.organization_id, row.athlete_id, row.behaviour_key, row.observer_account_id, new Date(row.observed_at).getTime(),
  ]);
  const replaced = new Set(record.gymReadings.filter((row) => row.source_quality !== 'failed').map((row) => replaces(row.supersedes_observation_id, row)));
  const liveRows = record.gymReadings.filter((row) => !replaced.has(replaces(row.observation_id, row)));
  const live = liveRows.map(observationFromStored);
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
    established,
  );

  const calibration = calibrationBar(activePolicies);
  const at = (reading: BehaviourObservation): number => Date.parse(reading.observedAt);
  const points = (readings: Parameters<typeof buildSessionRateSeries>[0] = []): number => buildSessionRateSeries(readings).length;

  const none = (...reasons: Extract<JudgedLesson, { state: 'no_look' }>['reasons']) => ({ state: 'no_look' as const, reasons: Object.freeze(reasons) });

  const lookUnder = (
    { baselineFrom }: LessonBaselineWindow, intervention: PatternIntervention,
    { inputs: { outcome }, patternSnapshotId, patternEstablishedWhenBegun }: LessonExecution, datedDaysApart: boolean,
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
    const calibrationAt = (asOf: string): Pick<LessonCalibration, 'verdicts' | 'held'> => {
      const { verdicts, held } = assessLessonCalibration({
        ...scope, observations: observationsAt(asOf), calibrationReadings: live, calibration, baselineFrom, interventionStart: startedAt, asOf,
      });
      return { held, verdicts: new Map([...verdicts].map(([id, verdict]) => [id, cannotCount.has(id) && verdict === 'counting' ? 'unverified' : verdict])) };
    };
    // The look's own day is asked about first for its points and then for its answer: one run.
    const evaluate = oncePerState((asOf) => asOf, (asOf) => evaluateValidatedAthleteLesson({
      ...scope, intervention, outcome, asOf, reviewedBy: reviewPoint, improvementDirection, dualCriterionRule,
      policy: lessonPolicy, singleCaseDesignPolicy: verdictPolicy, calibration: calibrationAt(asOf),
      patternState: patternEstablishedWhenBegun ? 'ESTABLISHED_IN_CONTEXT' : 'INSUFFICIENT_EVIDENCE',
      preObservations: observationsAt(asOf).filter(beforeStart), postObservations: observationsAt(asOf).filter((reading) => !beforeStart(reading)),
    }));
    const found = lessonLook({
      readings: coded, startedAt, until: reviewPoint,
      pointsBy: oncePerState((asOf) => String(madeBy(asOf)), (asOf) => points(evaluate(asOf).compared?.after)),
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
    const across: readonly LessonRecordBlocker[] = sessionDatedAcrossStart(coded, startedAt) ? ['SESSION_DATED_ACROSS_START'] : [];
    const lookNaming = (...contradictions: readonly LessonRecordBlocker[]) => {
      const named = [...contradictions, ...outside];
      const evaluation = Object.freeze({
        ...engine, eligible: engine.eligible && named.length === 0, blockers: Object.freeze([...named, ...engine.blockers]),
      });
      return Object.freeze({ evaluation, baselineFrom, patternSnapshotId, patternEstablishedWhenBegun });
    };
    // Whose readings count is asked again tonight (Q8, #3005 comment 8149460254): a pair that lapsed suspends the label.
    const { verdicts, held } = calibrationAt(reviewPoint);
    const inHeld = new Set(held.flatMap(({ observationIds }) => observationIds));
    const reviewed = outcome !== null && Date.parse(outcome.reviewedAt ?? '') <= Date.parse(reviewPoint);
    return {
      state: reviewed ? 'looked' as const : 'review_missing' as const,
      look: lookNaming(...across),
      /** The same look with the reason that may only withhold a label; null when the lesson does not have it. */
      stopped: datedDaysApart ? lookNaming(...across, 'SESSION_DATED_DAYS_APART') : null,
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

  /**
   * Whether the doubt about one lesson's look can change the label of another. Only a delivered one that began earlier can: one
   * that began later is open to the lesson from its start whatever its look, and one not delivered is no lesson to the label
   * step. An earlier one bears on it by what it showed, when it is the same lesson given before and passed on some day, and
   * otherwise by when it closed. (What is said of the others in `notCounted` is then of one of their looks.)
   */
  const bearsOn = (looks: Looks, lesson: LessonExecution, other: LessonExecution): boolean => {
    if (other.adherence === 'not_delivered' || !(Date.parse(other.startedAt ?? '') < Date.parse(lesson.startedAt ?? ''))) return false;
    const others = looks.get(other)!;
    return (lesson.protocolId !== null && other.protocolId === lesson.protocolId && others.some((look) => look.state !== 'no_look' && look.look.evaluation.eligible))
      || new Set(others.map((look) => closesAt(forLabel(other, look)))).size > 1;
  };

  /** One lesson's answer: under every day its last session may have been of, and beside every look of the others that bears on it, the strictest. */
  const answer = (looks: Looks, execution: LessonExecution): JudgedLesson => {
    const { executionId } = execution;
    const own = looks.get(execution)!;
    // No look on one of its days: a label would not stand on every day, whatever the others show.
    const without = own.find((look) => look.state === 'no_look');
    if (without?.state === 'no_look') return Object.freeze({ state: without.state, reasons: without.reasons, executionId });
    const uncertain = record.executions.filter((each) => looks.get(each)!.length > 1 && (each === execution || bearsOn(looks, execution, each)));
    const ways = uncertain.length === 0 ? [[]] : lastDaysTogether(coded, uncertain.map((each) => each.inputs.intervention!.startedAt), MOST_WAYS);
    if (ways === null) return Object.freeze({ ...none('TOO_MANY_POSSIBLE_LOOKS'), executionId });
    const answers = ways.flatMap((way) => {
      const lookOf = (each: LessonExecution): Look => {
        const [first, ...others] = looks.get(each)!;
        return others.find(({ lastDay }) => lastDay === way[uncertain.indexOf(each)]) ?? first;
      };
      const mine = lookOf(execution);
      return mine.state === 'no_look' ? [] : [{
        state: mine.state, executionId, look: mine.look,
        watch: watchLessonLabel({
          ...scope, improvementDirection, policies, executionId, asOf: reviewPoint, readings,
          lessons: record.executions.map((each) => forLabel(each, lookOf(each))),
          counting: new Map(record.executions.flatMap((each) => {
            const found = lookOf(each);
            return found.state === 'no_look' ? [] : [[each.executionId, found.counting] as const];
          })),
          savedTakeBacks: record.savedTakeBacks, visitDays: record.visitDays,
        }),
      }];
    });
    return Object.freeze(answers.reduce((left, right) => (leniencyOf(right) < leniencyOf(left) ? right : left)));
  };

  // SESSION_DATED_DAYS_APART may only withhold (8230344996). It takes a lesson from under the ones after it, and with it whatever that
  // lesson had against them. So when a lesson has the reason the record is judged without it and with it, on the same engine runs.
  const isStopped = (execution: LessonExecution): boolean => looks.get(execution)!.some((look) => look.state !== 'no_look' && look.stopped !== null);
  const judgedTwice = record.executions.some(isStopped);
  const stoppedLook = (look: Look): Look => (look.state === 'no_look' || look.stopped === null ? look : { ...look, look: look.stopped });
  const stoppedLooks: Looks = new Map([...looks].map(([execution, [first, ...others]]) => [execution, [stoppedLook(first), ...others.map(stoppedLook)]]));
  /** A label stands only when both judgings let it, and then it is the weaker one. The answer that names the reason comes first for a lesson that has it. */
  const strictest = (execution: LessonExecution): JudgedLesson => {
    const without = answer(looks, execution);
    if (!judgedTwice) return without;
    const withIt = answer(stoppedLooks, execution);
    const [kept, other] = isStopped(execution) || leniencyOf(withIt) < leniencyOf(without) ? [withIt, without] : [without, withIt];
    return labelStands(other) ? kept : Object.freeze({ ...kept, alsoWithheld: other });
  };
  const lessons = record.executions.filter((execution) => execution.behaviourKey !== null).map(strictest);
  return Object.freeze({ state: 'judged' as const, lessons: Object.freeze(lessons) });
}
