import { createHash } from 'node:crypto';

import type { PoolClient } from 'pg';

import { gymDayIso } from '../../lib/gymTime';
import { listAthleteAttendanceDays } from './attendancePrecedence';
import { readBehaviourReadingsWithReplaced } from './behaviourObservations';
import { query, queryOne, readOnClient, withPoolClient } from './db';
import {
  assertLessonEvaluation, hearing, isHeldLessonRow, isKnowledgeLadderWriterEnabled, isLockFailure, KnowledgeLadderRefusal, LADDER_ATTEMPTS, LADDER_LOCK_TIMEOUT_MS,
  LadderRetry, LESSON_ALGORITHM_VERSION, ladderCutoff, type LadderSnapshotRow, replaceLadderSnapshots,
} from './knowledgeLadderWriter';
import { listActiveLearningPolicies, listLearningPolicies, type LearningPolicyRow } from './learningPolicies';
import { judgeLessons, type JudgedLesson, type LessonExecution, type LessonJudgement, type LessonRecord } from './lessonJudgement';
import { takeBacksTogether, type LessonTakeBack } from './lessonLabelStep';
import { readLessonLedgerInputs } from './lessonLedgerInputs';
import { lessonRow, type LessonBarIds, type LessonRowEvaluation, type UnjudgedLesson } from './lessonRow';
import { isoOrNull, ledgerTime } from './patterns/fromLedger';
import { barInForce } from './patterns/fromStore';
import type { ImprovementDirection } from './patterns/inference/singleCase';
import type { InterventionAdherence } from './patterns/types';

// SHADOW lesson evaluator (build item 15; docs/current/SHADOW_LESSON_CONVERTER_DESIGN.md section 8d): the reads that feed the
// judging in lessonJudgement.ts. For one athlete and one behaviour it gathers the record in one REPEATABLE READ, read-only
// transaction, so nothing can change between two of its reads, and judges it once the transaction is over.
//
// THE NIGHTLY JOB CALLS IT (knowledgeLadderSweep.ts), AND IT KEEPS NOTHING YET: `saveLessons` takes each row (lessonRow.ts) to the ladder
// writer, which refuses every one while the lesson hold stands (lessonRowsHeld.ts). A caller must have cleared the gym and the athlete first: every read is of the
// gym it is given, and no role is checked here.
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
  /** The end the lesson had when it was last given a label. */
  readonly labelledEnd: string | null;
  readonly judgedUnder: LessonBarIds;
  readonly patternEstablishedWhenBegun: boolean;
  readonly takeBacks: readonly LessonTakeBack[];
  /** Its current rows: one, or two of a fork. */
  readonly current: readonly CurrentRow[];
}

/** A current row as it is stored. `later`: it was judged at a later review point than this record. */
type CurrentRow = Omit<LadderSnapshotRow, 'organizationId' | 'athleteId' | 'behaviourKey' | 'policyKind' | 'evidenceCutoff' | 'evaluation'>
  & { readonly snapshotId: string; readonly later: boolean; readonly evaluation: LessonRowEvaluation };

interface ReadRecord extends LessonRecord {
  readonly executions: readonly ReadExecution[];
  readonly saved: readonly SavedLesson[];
  /** Every version of the gym's bars, when a lesson here was ever given a label. */
  readonly everyPolicy: readonly LearningPolicyRow[];
  /** The lessons on the behaviour, when the judging stops before any is read: only to count them. None with no lesson bar: the outcome says that. */
  readonly notRead: readonly string[];
}

/** An execution begun by $4, the review point: one with no start that can be read is too, because nobody can say when it was. */
const BEGUN = `e.status <> 'superseded' and (e.actual_start is null or not isfinite(e.actual_start) or e.actual_start <= $4::timestamptz)`;

/**
 * Every current execution of the athlete's that is, or may have been, a lesson on the behaviour: undelivered ones too, and those
 * whose protocol names no behaviour (F11, #3005 comment 8149339760). One begun after the review point is not here yet.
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
      where e.organization_id = $1 and e.athlete_id = $2 and (p.behaviour_key = $3 or p.behaviour_key is null) and ${BEGUN}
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
async function readSaved({ organizationId, athleteId, behaviourKey, reviewPoint }: LessonSubject): Promise<SavedLesson[]> {
  const rows = await query<{ execution_id: string; on_this_behaviour: boolean; labelled_end: Date | string | null; stored: Omit<CurrentRow, 'evaluation'> & { evaluation: unknown } }>(
    `select coalesce(c.execution_id, s.intervention_id) as execution_id, c.execution_id is not null as on_this_behaviour,
            (select v.actual_end from pilot.knowledge_ladder_snapshots l
               join pilot.intervention_executions v on v.organization_id = l.organization_id and v.execution_id = l.intervention_id
              where l.organization_id = $1 and l.athlete_id = $2 and l.behaviour_key = $3 and l.policy_kind = 'athlete_lesson' and l.lesson_label is not null
                and v.lineage_id = e.lineage_id
              order by l.ladder_sequence desc limit 1) as labelled_end,
            jsonb_build_object(
              'snapshotId', s.snapshot_id, 'later', s.evidence_cutoff > $4::timestamptz, 'policyId', s.policy_id, 'policyVersion', s.policy_version,
              'calibrationPolicyId', s.calibration_policy_id, 'calibrationPolicyVersion', s.calibration_policy_version, 'algorithmVersion', s.algorithm_version,
              'admittedObservationIds', s.admitted_observation_ids, 'tier', s.tier, 'evaluation', s.evaluation,
              'lesson', jsonb_build_object('interventionId', s.intervention_id, 'outcomeId', s.outcome_id, 'patternSnapshotId', s.pattern_snapshot_id, 'label', s.lesson_label,
                'verdicts', case when s.ruling_c_verdict is not null then jsonb_build_object(
                  'rulingC', s.ruling_c_verdict, 'mannWhitneyNap', s.mann_whitney_nap_verdict, 'dualCriterion', s.dual_criterion_verdict) end)) as stored
       from pilot.knowledge_ladder_snapshots s
       join pilot.intervention_executions e on e.organization_id = s.organization_id and e.execution_id = s.intervention_id
       left join (pilot.intervention_executions c
                  join pilot.intervention_protocols p on p.organization_id = c.organization_id and p.protocol_id = c.protocol_id and p.behaviour_key = $3)
         on c.organization_id = e.organization_id and c.lineage_id = e.lineage_id and c.status <> 'superseded'
      where s.organization_id = $1 and s.athlete_id = $2 and s.behaviour_key = $3 and s.policy_kind = 'athlete_lesson'
        and not exists (select 1 from pilot.knowledge_ladder_supersessions x
                         where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id)
      order by s.ladder_sequence`,
    [organizationId, athleteId, behaviourKey, ladderCutoff(reviewPoint)],
  );
  const saved = new Map<string, SavedLesson>();
  for (const { execution_id: executionId, on_this_behaviour: onThisBehaviour, labelled_end: labelledEnd, stored: { evaluation, ...stored } } of rows) {
    assertLessonEvaluation(evaluation);
    const earlier = saved.get(executionId);
    const { labelled, judgedUnder, patternEstablishedWhenBegun } = earlier?.labelled && !evaluation.labelled ? earlier : evaluation;
    saved.set(executionId, {
      executionId, onThisBehaviour, labelled, labelledEnd: ledgerTime(labelledEnd), judgedUnder, patternEstablishedWhenBegun,
      takeBacks: earlier ? takeBacksTogether([...earlier.takeBacks, ...evaluation.takeBacks], [], []) : evaluation.takeBacks,
      current: [...(earlier?.current ?? []), { ...stored, evaluation }],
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
      gymReadings: [], executions: [], firstEstablishedCutoff: null, savedTakeBacks: new Map(), everLabelled: new Map(), visitDays: [], saved: [], everyPolicy: [], notRead: [],
    };
    const stopped = judgeLessons(bare);
    // The table takes no lesson row without a lesson bar in force, so a saved one is not read either.
    if (stopped.state === 'not_judged' && stopped.reason === 'NO_LESSON_BAR_IN_FORCE') return bare;
    const saved = await readSaved(subject);
    const labelled = saved.some((each) => each.labelled);
    const empty: ReadRecord = {
      ...bare, saved, savedTakeBacks: new Map(saved.map((each) => [each.executionId, each.takeBacks])),
      everLabelled: new Map(saved.filter((each) => each.labelled).map((each) => [each.executionId, each.labelledEnd])),
      everyPolicy: labelled ? await listLearningPolicies(organizationId) : [],
    };
    // A bar that is refused stops no lesson that keeps an earlier one.
    if (stopped.state === 'not_judged' && !(stopped.reason === 'LESSON_BAR_REFUSED' && labelled)) {
      const lessons = await query<{ execution_id: string }>(
        `select e.execution_id from pilot.intervention_executions e
           join pilot.intervention_protocols p on p.organization_id = e.organization_id and p.protocol_id = e.protocol_id
          where e.organization_id = $1 and e.athlete_id = $2 and p.behaviour_key = $3 and ${BEGUN} order by e.execution_id`,
        [organizationId, athleteId, behaviourKey, subject.reviewPoint],
      );
      return { ...empty, notRead: lessons.map((each) => each.execution_id) };
    }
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

/** A judging that ran past its time. It gives no answer. */
class JudgingStopped extends Error {}

/** A row to save, and whether it is of a lesson judged under bars since replaced. */
interface RowToSave { readonly row: LadderSnapshotRow; readonly underReplacedBars: boolean }

/**
 * Every lesson of the record, answered, and the row each answer makes: none where there is nothing to save. Each lesson with a current
 * row has one, so a row whose lesson is gone from the record is closed. With no lesson bar in force there is none at all.
 *
 * `clock` gives each judging what stops it. One under the bars in force that runs out leaves `TIME_LIMIT` on the lessons that have a row.
 * One under bars since replaced leaves their rows alone: one with no label would end the label for good, and it is not shown as current
 * (8300803865). `outOfTime` has the lessons of both.
 */
function evaluateRecord(record: ReadRecord, clock: () => () => void = () => () => undefined) {
  const judge = (under: LessonRecord): LessonJudgement | null => {
    try {
      return judgeLessons(under, clock());
    } catch (error) {
      if (error instanceof JudgingStopped) return null;
      throw error;
    }
  };
  const tonight = judge(record);
  const [lessonBar, pattern, calibration] = (['athlete_lesson', 'pattern_formation', 'observer_calibration'] as const).map((kind) => barInForce(record.activePolicies, kind));
  if (!lessonBar) return { tonight, lessons: [], rows: [], outOfTime: [], answers: [] };
  const barsInForce: LessonBarIds = { lesson: lessonBar.policy_id, pattern: pattern?.policy_id ?? null, calibration: calibration?.policy_id ?? null };
  const nameOf = (bars: LessonBarIds): string => JSON.stringify([bars.lesson, bars.pattern, bars.calibration]);
  // One judging for each set of bars: every lesson of the record is in each, because one lesson bears on another.
  const judgings = new Map([[nameOf(barsInForce), { judged: tonight, under: record as LessonRecord }]]);
  const judgingUnder = (bars: LessonBarIds) => {
    if (!judgings.has(nameOf(bars))) {
      const under = underBars(record, bars);
      judgings.set(nameOf(bars), { judged: judge(under), under });
    }
    return judgings.get(nameOf(bars))!;
  };
  const savedOf = new Map(record.saved.map((each) => [each.executionId, each]));
  const ids = new Set([...record.executions.filter((each) => each.behaviourKey !== null).map((each) => each.executionId), ...savedOf.keys()]);
  const unread = tonight?.state === 'not_judged' ? record.notRead.filter((id) => !savedOf.has(id)).map(() => tonight.reason) : [];
  const [lessons, rows, outOfTime, answers]: [JudgedLesson[], RowToSave[], string[], string[]] = [[], [], [], unread];
  for (const executionId of ids) {
    const saved = savedOf.get(executionId) ?? null;
    const judgedUnder = saved?.labelled ? saved.judgedUnder : barsInForce;
    const underReplacedBars = nameOf(judgedUnder) !== nameOf(barsInForce);
    const { judged, under } = judgingUnder(judgedUnder);
    if (judged === null) outOfTime.push(executionId);
    if (judged === null && underReplacedBars) continue;
    const execution = under.executions.find((each) => each.executionId === executionId);
    const given = judged?.state === 'judged' ? judged.lessons.find((each) => each.executionId === executionId) : undefined;
    if (given) lessons.push(given);
    const unjudged = (reason: UnjudgedLesson['reasons'][number]): UnjudgedLesson => ({ state: 'no_look', executionId, reasons: [reason], datesMoved: false, takeBacks: saved?.takeBacks ?? [] });
    const answer = given ?? unjudged(judged === null ? 'TIME_LIMIT' : judged.state === 'not_judged' ? judged.reason as UnjudgedLesson['reasons'][number]
      : saved?.onThisBehaviour === false ? 'LESSON_ON_ANOTHER_BEHAVIOUR' : 'NOT_BEGUN_BY_REVIEW_POINT');
    answers.push(...(answer.state === 'no_look' ? answer.reasons : [answer.state]));
    const row = lessonRow({
      answer, barsInForce, judgedUnder, saved, readings: record.gymReadings, reviewPoint: record.reviewPoint,
      // What the saved row said, when tonight's record did not read the lesson: of the same pattern and calibration bars only.
      patternEstablishedWhenBegun: execution?.patternEstablishedWhenBegun
        ?? (saved !== null && samePatternBars(saved.judgedUnder, judgedUnder) && saved.patternEstablishedWhenBegun),
      outcomeId: execution?.inputs.outcome?.outcomeId ?? null,
    });
    if (row) rows.push({ underReplacedBars, row: {
      organizationId: record.organizationId, athleteId: record.athleteId, behaviourKey: record.behaviourKey, policyKind: 'athlete_lesson',
      policyId: lessonBar.policy_id, policyVersion: lessonBar.version, calibrationPolicyId: calibration?.policy_id ?? null, calibrationPolicyVersion: calibration?.version ?? null,
      evidenceCutoff: ladderCutoff(record.reviewPoint), algorithmVersion: LESSON_ALGORITHM_VERSION, tier: null, ...row,
    } });
  }
  return { tonight, lessons, rows, outOfTime, answers };
}

/** The record in a transaction of its own. Its BEGIN is asked after the connection is heard: it may be one that was lost while a lesson was judged. */
const readAlone = (subject: LessonSubject): Promise<ReadRecord> => hearing(withPoolClient, async (client) => {
  await client.query('begin isolation level repeatable read, read only');
  try {
    const record = await readLessonRecord(client, subject);
    await client.query('commit');
    return record;
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  }
});

/** Every lesson of one athlete on one behaviour, answered from the record as it stands now, as of the review point, with the rows that makes. */
export async function evaluateLessons(subject: LessonSubject): Promise<LessonJudgement & { readonly rows: readonly LadderSnapshotRow[] }> {
  const { tonight, lessons, rows: toSave } = evaluateRecord(await readAlone(subject));
  const rows = toSave.map(({ row }) => row);
  return tonight!.state === 'not_judged' ? { ...tonight!, rows } : { state: 'judged', lessons, rows };
}

// The saving (CG-01 to CG-04 and F9, #3005 comments 8148480631 and 8149339760; design section 8g).

/** How long one judging of one athlete and behaviour may take (8300849594). The slowest measured is in the pull request that added it. */
const JUDGING_LIMIT_MS = 10 * 60_000;

/**
 * `held`: a row is to be saved and the hold stands, in a dry run too. `would_write` is a dry run's `written`. `unchanged`: every row says
 * what the current one says. `later_review_point_stands`: a row of a later night is there, and no answer of an earlier one replaces it.
 * `busy`: the record kept changing, or the tries together took too long; nothing is written, and the next night asks again.
 */
export type LessonSaveOutcome = 'written' | 'would_write' | 'held' | 'unchanged' | 'later_review_point_stands' | 'nothing_to_save' | 'no_lesson_bar_in_force' | 'busy';
export interface LessonSave {
  readonly outcome: LessonSaveOutcome;
  /** How many rows were written, would be, or are held. */
  readonly rows: number;
  /** Lessons that stand under a bar since replaced, whether or not their label has ended. Their rows are left: no label is written again under it. */
  readonly standingUnderReplacedBars: number;
  /** Lessons whose judging ran out of time. */
  readonly outOfTime: number;
  /**
   * How many lessons got each answer: `looked`, `review_missing`, or the codes that left one without a look, which can be several. Never a
   * label. One that ran out of time under bars since replaced is in `outOfTime` alone, and a `busy` may count nothing.
   */
  readonly answers: Readonly<Record<string, number>>;
}

export interface LessonSaveOptions {
  readonly env?: Record<string, string | undefined>;
  readonly lockTimeoutMs?: number;
  /** Judges and checks as usual, in a READ ONLY transaction, and keeps nothing. */
  readonly dryRun?: boolean;
  readonly judgingLimitMs?: number;
  /** The caller's own limit, asked as often as the judging's. It throws to stop the judging: nothing is saved and the caller gets its error. */
  readonly mayGoOn?: () => void;
  /** For tests: the time in milliseconds. */
  readonly now?: () => number;
  /** For tests: after the judging, before the saving begins; under the lock, before the first insert; and before COMMIT's last look. */
  readonly beforeTransaction?: (attempt: number) => Promise<void> | void;
  readonly beforeInsert?: (attempt: number) => Promise<void> | void;
  readonly beforeLastRead?: (attempt: number) => Promise<void> | void;
}

/**
 * All the judging read, as one hash, but the saved rows and what hangs on them. So the check covers every read there is, with no list to
 * keep: the gym's reports of the behaviour, replaced ones and those after the review point too, as its windows and drafts leave them, the
 * executions with their reviews and protocols, the visits, the bars in force and the direction (F9).
 */
const markOf = (record: ReadRecord): string => (
  createHash('sha256').update(JSON.stringify({ ...record, saved: null, savedTakeBacks: null, everLabelled: null, everyPolicy: null })).digest('hex'));
/** The rows are append-only, so which ones are current says all of them. */
const currentOf = (record: ReadRecord): string => JSON.stringify(record.saved.flatMap((each) => each.current.map(({ snapshotId }) => snapshotId)));
/**
 * Whether anything the judging read is another now. A saved row is of its lesson's current execution, and a lesson that is not judged tonight
 * is in the record by its row alone, so each of those executions has to be there still. Its behaviour is the same while its id is: a correction
 * and a revised plan are rows of their own.
 */
const hasMoved = (record: ReadRecord, now: ReadRecord): boolean => markOf(now) !== markOf(record) || !record.saved.every((was) => (
  now.saved.some((each) => each.executionId === was.executionId)));

/** How high the label is that an evaluation's steps reach; -1 for none. */
const rankOf = ({ steps }: LessonRowEvaluation): number => steps.map(({ state }) => state).lastIndexOf('reached');

/** One text per value, whatever the order of its keys (jsonb keeps its own). A list keeps its order: that of the steps is the bar's. */
const textOf = (value: unknown): string => JSON.stringify(value, (_key, each: unknown) => (
  each !== null && typeof each === 'object' && !Array.isArray(each) ? Object.fromEntries(Object.entries(each).sort(([left], [right]) => (left < right ? -1 : 1))) : each));
/** What a row says: every field but its subject and its cutoff (CG-03). A field added to LadderSnapshotRow must be named here (tsc). */
const sayingOf = (row: Omit<LadderSnapshotRow, 'organizationId' | 'athleteId' | 'behaviourKey' | 'policyKind' | 'evidenceCutoff'>): string => {
  const said: Record<keyof typeof row, unknown> = {
    policyId: row.policyId, policyVersion: row.policyVersion, calibrationPolicyId: row.calibrationPolicyId, calibrationPolicyVersion: row.calibrationPolicyVersion,
    algorithmVersion: row.algorithmVersion, admittedObservationIds: [...row.admittedObservationIds].sort(), tier: row.tier, lesson: row.lesson, evaluation: row.evaluation,
  };
  return textOf(said);
};

function countOf(codes: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const code of codes) counts[code] = (counts[code] ?? 0) + 1;
  return counts;
}

async function attemptSave(subject: LessonSubject, attempt: number, started: number, options: LessonSaveOptions): Promise<LessonSave> {
  const { now = () => performance.now(), judgingLimitMs = JUDGING_LIMIT_MS, lockTimeoutMs = LADDER_LOCK_TIMEOUT_MS } = options;
  if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs < 1) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_LOCK_TIMEOUT_INVALID');
  const record = await readAlone(subject);
  const { tonight, rows: toSave, outOfTime, answers } = evaluateRecord(record, () => {
    // A try after the first has what the first left: only a judging that runs out by itself may say so on a row (8300803865).
    const end = (attempt === 1 ? now() : started) + judgingLimitMs;
    return () => {
      if (now() > end) throw new JudgingStopped();
      options.mayGoOn?.();
    };
  });
  const answer = (outcome: LessonSaveOutcome, rows = 0, standing = 0): LessonSave => ({
    outcome, rows, standingUnderReplacedBars: standing, outOfTime: outOfTime.length, answers: countOf(answers),
  });
  if (attempt > 1 && outOfTime.length > 0) return answer('busy');
  if (tonight?.state === 'not_judged' && tonight.reason === 'NO_LESSON_BAR_IN_FORCE') return answer('no_lesson_bar_in_force');
  if (toSave.length === 0) return answer('nothing_to_save');
  await options.beforeTransaction?.(attempt);

  return hearing(withPoolClient, async (client) => {
    await client.query(`begin isolation level read committed${options.dryRun ? ' read only' : ''}`);
    try {
      await client.query(`set local lock_timeout = '${lockTimeoutMs}ms'`);
      await client.query('select pilot.knowledge_ladder_lock($1, $2, $3)', [subject.organizationId, subject.athleteId, subject.behaviourKey]);
      const fresh = await readLessonRecord(client, subject);
      const currentRows = new Map(fresh.saved.map((each) => [each.executionId, each.current]));
      // A label that stands is not written again under a bar since replaced: its row stays while it stands as high, with the same take-backs.
      const standsAsBefore = ({ row, underReplacedBars }: RowToSave, current: readonly CurrentRow[]): boolean => {
        const tonight = row.evaluation as LessonRowEvaluation;
        return underReplacedBars && tonight.standing === 'standing' && current.length > 0 && current.every(({ evaluation: said }) => (
          said.standing === 'standing' && rankOf(tonight) >= rankOf(said) && textOf(said.takeBacks) === textOf(tonight.takeBacks)));
      };
      const withCurrent = toSave.map((each) => ({ ...each, current: currentRows.get(each.row.lesson!.interventionId) ?? [] }));
      const left = withCurrent.filter((each) => standsAsBefore(each, each.current));
      const changed = withCurrent.filter((each) => !left.includes(each) && !(each.current.length === 1 && sayingOf(each.current[0]) === sayingOf(each.row)));
      let outcome: LessonSaveOutcome = options.dryRun ? 'would_write' : 'written';
      if (fresh.saved.some((each) => each.current.some(({ later }) => later))) {
        outcome = 'later_review_point_stands';
      } else if (currentOf(fresh) !== currentOf(record)) {
        throw new LadderRetry('newer_snapshot');
      } else if (hasMoved(record, fresh)) {
        throw new LadderRetry('evidence_moved');
      } else if (changed.length === 0) {
        outcome = 'unchanged';
      } else if (changed.some(({ row }) => isHeldLessonRow(row))) {
        outcome = 'held';
      } else if (!options.dryRun) {
        await options.beforeInsert?.(attempt);
        for (const { row, current } of changed) await replaceLadderSnapshots(client, row, current.map(({ snapshotId }) => snapshotId));
        await options.beforeLastRead?.(attempt);
        // The last look, as on the pattern side (F1-A): what changed while the rows were written rolls them back.
        if (hasMoved(record, await readLessonRecord(client, subject))) throw new LadderRetry('evidence_moved');
      }
      await client.query('commit');
      return answer(outcome, ['written', 'would_write', 'held'].includes(outcome) ? changed.length : 0, left.length);
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    }
  }).catch(async (error: { code?: unknown }) => {
    // The table refuses a row that names what has changed since the check. When nothing the judging reads has, the row is wrong or its athlete
    // is gone, and that is no `busy`.
    if (error.code === '23514' && hasMoved(record, await readAlone(subject))) throw new LadderRetry('evidence_moved');
    throw error;
  });
}

/**
 * Judges one athlete on one behaviour as of the review point and saves the rows that differ from the current ones, all or none, each in
 * place of every current row of its lesson. While the lesson hold stands it saves none and says `held`.
 */
export async function saveLessons(subject: LessonSubject, options: LessonSaveOptions = {}): Promise<LessonSave> {
  if (!isKnowledgeLadderWriterEnabled(options.env)) throw new KnowledgeLadderRefusal('KNOWLEDGE_LADDER_WRITER_OFF');
  const started = (options.now ?? (() => performance.now()))();
  for (let attempt = 1; attempt <= LADDER_ATTEMPTS; attempt += 1) {
    try {
      return await attemptSave(subject, attempt, started, options);
    } catch (error) {
      if (!(error instanceof LadderRetry) && !isLockFailure(error)) throw error;
    }
  }
  return { outcome: 'busy', rows: 0, standingUnderReplacedBars: 0, outOfTime: 0, answers: {} };
}
