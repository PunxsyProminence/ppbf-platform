import type { PoolClient } from 'pg';

import { gymDayIso } from '../../lib/gymTime';
import { listAthleteAttendanceDays } from './attendancePrecedence';
import { readBehaviourReadingsWithReplaced } from './behaviourObservations';
import { query, queryOne, readOnClient, withTransaction } from './db';
import { listActiveLearningPolicies } from './learningPolicies';
import { judgeLessons, type LessonExecution, type LessonJudgement, type LessonRecord } from './lessonJudgement';
import { readLessonLedgerInputs } from './lessonLedgerInputs';
import { isoOrNull, ledgerTime } from './patterns/fromLedger';
import type { ImprovementDirection } from './patterns/inference/singleCase';
import type { InterventionAdherence } from './patterns/types';

// SHADOW lesson evaluator (build item 15; docs/current/SHADOW_LESSON_CONVERTER_DESIGN.md section 8d): the reads that feed the
// judging in lessonJudgement.ts. For one athlete and one behaviour it gathers the record in one REPEATABLE READ, read-only
// transaction, so nothing can change between two of its reads, and judges it once the transaction is over.
//
// IT WRITES NOTHING AND NOTHING CALLS IT YET. A caller must have cleared the gym and the athlete first: every read is of the
// gym it is given, and no role is checked here. What the label step asks to be kept is not stored before PR 6 of issue 3005's
// lesson-evaluator item, so there are no saved take-backs to hand in.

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
}

/**
 * Every current execution of the athlete's that is, or may have been, a lesson on the behaviour: undelivered ones too, and those
 * whose protocol names no behaviour (F11, #3005 comment 8149339760). One begun after the review point is not here yet; one with
 * no start that can be read is, because nobody can say when it was.
 */
async function readExecutions({ organizationId, athleteId, behaviourKey, reviewPoint }: LessonSubject): Promise<LessonExecution[]> {
  const rows = await query<ExecutionRow>(
    `select e.execution_id, e.protocol_id, p.behaviour_key, e.actual_start, e.actual_end, e.adherence,
            pilot.knowledge_ladder_snapshot_when_begun(e.organization_id, e.execution_id)::text as pattern_snapshot_id,
            pilot.knowledge_ladder_established_when_begun(e.organization_id, e.execution_id) as established
       from pilot.intervention_executions e
       join pilot.intervention_protocols p on p.organization_id = e.organization_id and p.protocol_id = e.protocol_id
      where e.organization_id = $1 and e.athlete_id = $2 and e.status <> 'superseded'
        and (p.behaviour_key = $3 or p.behaviour_key is null)
        and (e.actual_start is null or not isfinite(e.actual_start) or e.actual_start <= $4::timestamptz)
      order by e.actual_start, e.execution_id`,
    [organizationId, athleteId, behaviourKey, reviewPoint],
  );
  const executions: LessonExecution[] = [];
  for (const row of rows) {
    const inputs = await readLessonLedgerInputs(organizationId, row.execution_id);
    // Both reads are of one snapshot, so a row the first one saw is there for the second.
    if (!inputs) throw new Error('LESSON_EXECUTION_NOT_IN_ITS_OWN_SNAPSHOT');
    executions.push({
      executionId: row.execution_id, protocolId: row.protocol_id, behaviourKey: row.behaviour_key,
      startedAt: ledgerTime(row.actual_start), endedAt: ledgerTime(row.actual_end), adherence: row.adherence,
      inputs, patternSnapshotId: row.pattern_snapshot_id, patternEstablishedWhenBegun: row.established,
    });
  }
  return executions;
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
 * The record `judgeLessons` answers from, on a client the caller holds inside its own REPEATABLE READ transaction. When the bars
 * or the behaviour's direction already stop the judging, or the athlete has had no lesson on the behaviour, the rest is left
 * empty and no report is read.
 */
export async function readLessonRecord(client: PoolClient, subject: LessonSubject): Promise<LessonRecord> {
  const { organizationId, athleteId, behaviourKey } = subject;
  return readOnClient(client, async () => {
    const [activePolicies, key] = [
      await listActiveLearningPolicies(organizationId),
      await queryOne<{ improvement_direction: ImprovementDirection | null }>(
        'select improvement_direction from pilot.behaviour_keys where organization_id = $1 and behaviour_key = $2', [organizationId, behaviourKey],
      ),
    ];
    const empty: LessonRecord = {
      ...subject, activePolicies, improvementDirection: key?.improvement_direction ?? null,
      gymReadings: [], executions: [], firstEstablishedCutoff: null, savedTakeBacks: new Map(), visitDays: [],
    };
    if (judgeLessons(empty).state === 'not_judged') return empty;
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

/** Every lesson of one athlete on one behaviour, answered from the record as it stands now, as of the review point. */
export async function evaluateLessons(subject: LessonSubject): Promise<LessonJudgement> {
  return judgeLessons(await withTransaction(async (client) => {
    await client.query('set transaction isolation level repeatable read, read only');
    return readLessonRecord(client, subject);
  }));
}
