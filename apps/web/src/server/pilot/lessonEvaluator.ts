import type { PoolClient } from 'pg';

import { gymDayIso } from '../../lib/gymTime';
import { listAthleteAttendanceDays } from './attendancePrecedence';
import { readBehaviourReadingsWithReplaced } from './behaviourObservations';
import { query, queryOne, readOnClient, withTransaction } from './db';
import { assertLessonEvaluation, LESSON_ALGORITHM_VERSION, ladderCutoff, type LadderSnapshotRow } from './knowledgeLadderWriter';
import { listActiveLearningPolicies, listLearningPolicies, type LearningPolicyRow } from './learningPolicies';
import { judgeLessons, type JudgedLesson, type LessonExecution, type LessonJudgement, type LessonRecord } from './lessonJudgement';
import { takeBacksTogether, type LessonTakeBack } from './lessonLabelStep';
import { readLessonLedgerInputs } from './lessonLedgerInputs';
import { lessonRow, type LessonBarIds, type UnjudgedLesson } from './lessonRow';
import { isoOrNull, ledgerTime } from './patterns/fromLedger';
import { barInForce } from './patterns/fromStore';
import type { ImprovementDirection } from './patterns/inference/singleCase';
import type { InterventionAdherence } from './patterns/types';

// SHADOW lesson evaluator (build item 15; docs/current/SHADOW_LESSON_CONVERTER_DESIGN.md section 8d): the reads that feed the
// judging in lessonJudgement.ts. For one athlete and one behaviour it gathers the record in one REPEATABLE READ, read-only
// transaction, so nothing can change between two of its reads, and judges it once the transaction is over.
//
// IT WRITES NOTHING AND NOTHING CALLS IT YET. It says what each lesson's row would hold (lessonRow.ts), and no lesson row can be
// saved while the lesson hold stands (lessonRowsHeld.ts). A caller must have cleared the gym and the athlete first: every read is of
// the gym it is given, and no role is checked here.
//
// A LESSON IS ITS LINEAGE (F10, #3005 comment 8149339760): a corrected execution goes on from the row of the one it replaced, with its
// take-backs. A LESSON THAT WAS GIVEN A LABEL IS JUDGED UNDER THE BARS IT WAS GIVEN UNDER, all three of them, for as long as it has a
// row (8162507533, 8300849594); every other lesson under the bars in force.

export interface LessonSubject {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly behaviourKey: string;
  /** The end of the last closed gym day (knowledgeLadderWriter.ts lastClosedReviewPoint). */
  readonly reviewPoint: string;
}

interface ExecutionRow {
  execution_id: string;
  protocol_id: string;
  behaviour_key: string | null;
  actual_start: Date | string | null;
  actual_end: Date | string | null;
  adherence: InterventionAdherence;
  pattern_snapshot_id: string | null;
  established: boolean;
  established_pattern_bar: string | null;
  established_calibration_bar: string | null;
}

/** An execution, with the bars its pattern snapshot was saved under when that one says `established`. */
interface ReadExecution extends LessonExecution {
  readonly establishedUnder: Pick<LessonBarIds, 'pattern' | 'calibration'> | null;
}

/** What a lesson's current row hands to the next judging. */
interface SavedLesson {
  /** The lesson's current execution, or the one the row names when that is no longer a lesson on this behaviour. */
  readonly executionId: string;
  readonly onThisBehaviour: boolean;
  readonly labelled: boolean;
  readonly judgedUnder: LessonBarIds;
  readonly patternEstablishedWhenBegun: boolean;
  readonly takeBacks: readonly LessonTakeBack[];
}

interface ReadRecord extends LessonRecord {
  readonly executions: readonly ReadExecution[];
  readonly saved: readonly SavedLesson[];
  /** Every version of the gym's bars, when a lesson here was ever given a label. */
  readonly everyPolicy: readonly LearningPolicyRow[];
}

/**
 * Every current execution of the athlete's that is, or may have been, a lesson on the behaviour: undelivered ones too, and those
 * whose protocol names no behaviour (F11, #3005 comment 8149339760). One begun after the review point is not here yet; one with
 * no start that can be read is, because nobody can say when it was.
 */
async function readExecutions({ organizationId, athleteId, behaviourKey, reviewPoint }: LessonSubject): Promise<ReadExecution[]> {
  const rows = await query<ExecutionRow>(
    `select e.execution_id, e.protocol_id, p.behaviour_key, e.actual_start, e.actual_end, e.adherence,
            pilot.knowledge_ladder_snapshot_when_begun(e.organization_id, e.execution_id)::text as pattern_snapshot_id,
            pilot.knowledge_ladder_established_when_begun(e.organization_id, e.execution_id) as established,
            s.policy_id::text as established_pattern_bar, s.calibration_policy_id::text as established_calibration_bar
       from pilot.intervention_executions e
       join pilot.intervention_protocols p on p.organization_id = e.organization_id and p.protocol_id = e.protocol_id
       left join pilot.knowledge_ladder_snapshots s on s.organization_id = e.organization_id and s.tier = 'established'
        and s.snapshot_id = pilot.knowledge_ladder_snapshot_when_begun(e.organization_id, e.execution_id)
      where e.organization_id = $1 and e.athlete_id = $2 and e.status <> 'superseded'
        and (p.behaviour_key = $3 or p.behaviour_key is null)
        and (e.actual_start is null or not isfinite(e.actual_start) or e.actual_start <= $4::timestamptz)
      order by e.actual_start, e.execution_id`,
    [organizationId, athleteId, behaviourKey, reviewPoint],
  );
  const executions: ReadExecution[] = [];
  for (const row of rows) {
    const inputs = await readLessonLedgerInputs(organizationId, row.execution_id);
    // Both reads are of one snapshot, so a row the first one saw is there for the second.
    if (!inputs) throw new Error('LESSON_EXECUTION_NOT_IN_ITS_OWN_SNAPSHOT');
    executions.push({
      executionId: row.execution_id, protocolId: row.protocol_id, behaviourKey: row.behaviour_key,
      startedAt: ledgerTime(row.actual_start), endedAt: ledgerTime(row.actual_end), adherence: row.adherence,
      inputs, patternSnapshotId: row.pattern_snapshot_id, patternEstablishedWhenBegun: row.established,
      establishedUnder: row.established_pattern_bar === null ? null : { pattern: row.established_pattern_bar, calibration: row.established_calibration_bar },
    });
  }
  return executions;
}

/**
 * Every lesson of the athlete's on the behaviour that has a current row, by its lineage. A correction keeps its plan, so the current
 * execution names the same behaviour; if it ever does not, the row's own is named, which the table asks for. Two current rows of one
 * lesson (a fork) are read as the later one, or as the one that was given a label, with the take-backs of both.
 */
async function readSaved({ organizationId, athleteId, behaviourKey }: LessonSubject): Promise<SavedLesson[]> {
  const rows = await query<{ execution_id: string; on_this_behaviour: boolean; evaluation: unknown }>(
    `select coalesce(c.execution_id, s.intervention_id) as execution_id, c.execution_id is not null as on_this_behaviour, s.evaluation
       from pilot.knowledge_ladder_snapshots s
       join pilot.intervention_executions e on e.organization_id = s.organization_id and e.execution_id = s.intervention_id
       left join (pilot.intervention_executions c
                  join pilot.intervention_protocols p on p.organization_id = c.organization_id and p.protocol_id = c.protocol_id and p.behaviour_key = $3)
         on c.organization_id = e.organization_id and c.lineage_id = e.lineage_id and c.status <> 'superseded'
      where s.organization_id = $1 and s.athlete_id = $2 and s.behaviour_key = $3 and s.policy_kind = 'athlete_lesson'
        and not exists (select 1 from pilot.knowledge_ladder_supersessions x
                         where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id)
      order by s.ladder_sequence`,
    [organizationId, athleteId, behaviourKey],
  );
  const saved = new Map<string, SavedLesson>();
  for (const { execution_id: executionId, on_this_behaviour: onThisBehaviour, evaluation } of rows) {
    assertLessonEvaluation(evaluation);
    const earlier = saved.get(executionId);
    const { labelled, judgedUnder, patternEstablishedWhenBegun } = earlier?.labelled && !evaluation.labelled ? earlier : evaluation;
    saved.set(executionId, {
      executionId, onThisBehaviour, labelled, judgedUnder, patternEstablishedWhenBegun,
      takeBacks: earlier ? takeBacksTogether([...earlier.takeBacks, ...evaluation.takeBacks], [], []) : evaluation.takeBacks,
    });
  }
  return [...saved.values()];
}

/**
 * The gym days with a recorded visit, from the first start of any execution read, one that names no behaviour
 * too, to the review point (the label step's re-check, call N).
 */
async function readVisitDays({ organizationId, athleteId, reviewPoint }: LessonSubject, executions: readonly LessonExecution[]): Promise<string[]> {
  const starts = executions.map((each) => Date.parse(each.startedAt ?? '')).filter(Number.isFinite);
  if (starts.length === 0) return [];
  const [from, to] = [gymDayIso(Math.min(...starts)), gymDayIso(reviewPoint)];
  if (!from || !to) throw new TypeError('A lesson record needs readable times.');
  // gymDayIso writes the year 12 as '12', which the database would read as another date.
  const days = await listAthleteAttendanceDays(organizationId, athleteId, { from: from.padStart(10, '0'), to });
  return days.filter((day) => day.status === 'present').map((day) => day.attendance_date);
}

/**
 * The record `judgeLessons` answers from, on a client the caller holds inside its own REPEATABLE READ transaction, and what the saved
 * rows add to it. When the bars or the behaviour's direction already stop every judging, or the athlete has had no lesson on the
 * behaviour, the rest is left empty and no report is read.
 */
export async function readLessonRecord(client: PoolClient, subject: LessonSubject): Promise<ReadRecord> {
  const { organizationId, athleteId, behaviourKey } = subject;
  return readOnClient(client, async () => {
    const [activePolicies, key] = [
      await listActiveLearningPolicies(organizationId),
      await queryOne<{ improvement_direction: ImprovementDirection | null }>(
        'select improvement_direction from pilot.behaviour_keys where organization_id = $1 and behaviour_key = $2', [organizationId, behaviourKey],
      ),
    ];
    const bare: ReadRecord = {
      ...subject, activePolicies, improvementDirection: key?.improvement_direction ?? null,
      gymReadings: [], executions: [], firstEstablishedCutoff: null, savedTakeBacks: new Map(), visitDays: [], saved: [], everyPolicy: [],
    };
    const stopped = judgeLessons(bare);
    // The table takes no lesson row without a lesson bar in force, so a saved one is not read either.
    if (stopped.state === 'not_judged' && stopped.reason === 'NO_LESSON_BAR_IN_FORCE') return bare;
    const saved = await readSaved(subject);
    const labelled = saved.some((each) => each.labelled);
    const empty: ReadRecord = {
      ...bare, saved, savedTakeBacks: new Map(saved.map((each) => [each.executionId, each.takeBacks])),
      everyPolicy: labelled ? await listLearningPolicies(organizationId) : [],
    };
    // A bar that is refused stops no lesson that keeps an earlier one.
    if (stopped.state === 'not_judged' && !(stopped.reason === 'LESSON_BAR_REFUSED' && labelled)) return empty;
    const executions = await readExecutions(subject);
    if (!executions.some((each) => each.behaviourKey !== null)) return empty;
    // The first ever saved, a replaced one included (lessonTestedRange.ts sessionsSinceTier).
    const first = await queryOne<{ evidence_cutoff: Date | string }>(
      `select evidence_cutoff from pilot.knowledge_ladder_snapshots
        where organization_id = $1 and athlete_id = $2 and behaviour_key = $3 and policy_kind = 'pattern_formation' and tier = 'established'
        order by ladder_sequence limit 1`,
      [organizationId, athleteId, behaviourKey],
    );
    return {
      ...empty, executions, firstEstablishedCutoff: isoOrNull(first?.evidence_cutoff),
      visitDays: await readVisitDays(subject, executions),
      gymReadings: await readBehaviourReadingsWithReplaced(client, organizationId, behaviourKey),
    };
  });
}

/** Whether a pattern was established is asked of these two bars; a lesson bar has no part in it. */
const samePatternBars = (one: Pick<LessonBarIds, 'pattern' | 'calibration'>, other: Pick<LessonBarIds, 'pattern' | 'calibration'>): boolean => (
  one.pattern === other.pattern && one.calibration === other.calibration);

/**
 * The record as it is judged under one set of bars. They are marked as in force in the copy, because the judging takes no other
 * (8300849594), and a pattern counts as established when its snapshot was saved as such under those two bars. That is what
 * pilot.knowledge_ladder_established_when_begun answers while they are in force, so a bar replaced later changes nothing, and a
 * lesson whose start is corrected is asked again.
 */
function underBars(record: ReadRecord, bars: LessonBarIds): LessonRecord {
  const named = new Set([bars.lesson, bars.pattern, bars.calibration]);
  return {
    ...record, activePolicies: record.everyPolicy.filter((policy) => named.has(policy.policy_id)).map((policy) => ({ ...policy, status: 'active' as const })),
    executions: record.executions.map((each) => ({
      ...each, patternEstablishedWhenBegun: each.establishedUnder !== null && samePatternBars(each.establishedUnder, bars),
    })),
  };
}

/**
 * Every lesson of one athlete on one behaviour, answered from the record as it stands now, as of the review point, and the row that
 * answer makes: none where there is nothing to save. Each lesson with a current row has one, so a row whose lesson is gone from the
 * record is closed. With no lesson bar in force there is none at all.
 */
export async function evaluateLessons(subject: LessonSubject): Promise<LessonJudgement & { readonly rows: readonly LadderSnapshotRow[] }> {
  const record = await withTransaction(async (client) => {
    await client.query('set transaction isolation level repeatable read, read only');
    return readLessonRecord(client, subject);
  });
  const tonight = judgeLessons(record);
  const [lessonBar, pattern, calibration] = (['athlete_lesson', 'pattern_formation', 'observer_calibration'] as const).map((kind) => barInForce(record.activePolicies, kind));
  if (!lessonBar) return { ...tonight, rows: [] };
  const barsInForce: LessonBarIds = { lesson: lessonBar.policy_id, pattern: pattern?.policy_id ?? null, calibration: calibration?.policy_id ?? null };
  const nameOf = (bars: LessonBarIds): string => JSON.stringify([bars.lesson, bars.pattern, bars.calibration]);
  // One judging for each set of bars: every lesson of the record is in each, because one lesson bears on another.
  const judgings = new Map([[nameOf(barsInForce), { judged: tonight, under: record as LessonRecord }]]);
  const judgingUnder = (bars: LessonBarIds) => {
    if (!judgings.has(nameOf(bars))) {
      const under = underBars(record, bars);
      judgings.set(nameOf(bars), { judged: judgeLessons(under), under });
    }
    return judgings.get(nameOf(bars))!;
  };
  const savedOf = new Map(record.saved.map((each) => [each.executionId, each]));
  const ids = new Set([...record.executions.filter((each) => each.behaviourKey !== null).map((each) => each.executionId), ...savedOf.keys()]);
  const evaluated = [...ids].map((executionId) => {
    const saved = savedOf.get(executionId) ?? null;
    const judgedUnder = saved?.labelled ? saved.judgedUnder : barsInForce;
    const { judged, under } = judgingUnder(judgedUnder);
    const execution = under.executions.find((each) => each.executionId === executionId);
    const given = judged.state === 'judged' ? judged.lessons.find((each) => each.executionId === executionId) : undefined;
    const unjudged = (reason: UnjudgedLesson['reasons'][number]): UnjudgedLesson => ({ state: 'no_look', executionId, reasons: [reason], datesMoved: false, takeBacks: saved?.takeBacks ?? [] });
    const answer = given ?? unjudged(judged.state === 'not_judged' ? judged.reason as UnjudgedLesson['reasons'][number]
      : saved?.onThisBehaviour === false ? 'LESSON_ON_ANOTHER_BEHAVIOUR' : 'NOT_BEGUN_BY_REVIEW_POINT');
    const row = lessonRow({
      answer, barsInForce, judgedUnder, saved, readings: record.gymReadings, reviewPoint: subject.reviewPoint,
      // What the saved row said, when tonight's record did not read the lesson: of the same pattern and calibration bars only.
      patternEstablishedWhenBegun: execution?.patternEstablishedWhenBegun
        ?? (saved !== null && samePatternBars(saved.judgedUnder, judgedUnder) && saved.patternEstablishedWhenBegun),
      outcomeId: execution?.inputs.outcome?.outcomeId ?? null,
    });
    return { given, row: row && {
      organizationId: subject.organizationId, athleteId: subject.athleteId, behaviourKey: subject.behaviourKey, policyKind: 'athlete_lesson' as const,
      policyId: lessonBar.policy_id, policyVersion: lessonBar.version, calibrationPolicyId: calibration?.policy_id ?? null, calibrationPolicyVersion: calibration?.version ?? null,
      evidenceCutoff: ladderCutoff(subject.reviewPoint), algorithmVersion: LESSON_ALGORITHM_VERSION, tier: null, ...row,
    } };
  });
  const rows = evaluated.flatMap(({ row }) => row ?? []);
  return tonight.state === 'not_judged' ? { ...tonight, rows }
    : { ...tonight, lessons: evaluated.flatMap(({ given }): readonly JudgedLesson[] => (given ? [given] : [])), rows };
}
