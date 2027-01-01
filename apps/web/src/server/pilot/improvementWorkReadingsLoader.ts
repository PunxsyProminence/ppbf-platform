/**
 * The reads behind "Readings around each piece of work" (ALGO-IMPROVE slice 8; improvementWorkReadings.ts says what is made
 * of them). Every read is in one REPEATABLE READ, read-only snapshot, and every statement names the caller's gym. It writes
 * nothing. ACCESS IS THE CALLER'S: the route admits staff only and checks the athlete stored on the gap first (7.2).
 *
 * A GAP'S TARGETS. A rule gap names no behaviour, so the coach picks the target when asking (3.2): each target of a draft on
 * this gap is one. Energy is one too for a rule 7 gap that energy fired (gapStartDay.ts), but no protocol names energy, so its
 * work cannot be identified. With none, the gap is "not measured by the app". The trigger days are only energy's, so a
 * behaviour's episodes take none.
 *
 * THE WORK. The athlete's standing executions whose protocol names the behaviour (listExecutions leaves superseded versions
 * out; a correction carries the option and its sessions over). An acceptance is the accepted outcome on improvement_drafts
 * with the execution's decision id; buildEpisodes decides whether it counts (rule 2 of 4.1). The chosen and ask days are
 * every draft of this athlete on the behaviour: buildEpisodes reads the two kinds of day alike. A coach's active review of
 * any version of the work that says `confounded` removes it (rule 4).
 *
 * THE GYM'S REPORTS judge the coach pairs only. No other athlete's row or id leaves this file.
 */

import { gymDayIso, parseInstantAsGymTime } from '../../lib/gymTime';
import { databaseNow } from './databaseClock';
import { query, queryOne, readOnClient, withTransaction } from './db';
import { startDayEvaluationDay } from './gapStartDay';
import type { ImprovementDirection } from './patterns/inference/singleCase';
import { loadReadRefusal, settingStanding, workCosts } from './improvementRawFacts';
import { type DaySpan, type PieceOfWork, type WorkExecution, pieceOfWork, workEpisodes, workSetting } from './improvementWorkReadings';
import { listExecutions } from './interventionExecutions';
import { barFor, listActiveLearningPolicies, type ObserverCalibrationBar } from './learningPolicies';
import { barInForce, observationFromStored } from './patterns/fromStore';
import type { BehaviourObservation } from './patterns/types';
import { readBehaviourReadingsWithReplaced } from './behaviourObservations';
import { liveRows } from './lessonJudgement';
import { readHolds } from './retestTraining';
import { getWeeklyLoadCoverage, getWeeklySessionLoads } from './weeklySessionLoad';

export type WorkReadingsSubject = { readonly gapId: string } | { readonly behaviourKey: string } | { readonly energy: true };

type TargetName = { readonly kind: 'behaviour'; readonly behaviour_key: string } | { readonly kind: 'energy' };
export type TargetAnswer = { readonly target: TargetName } & (
  | { readonly state: 'read'; readonly check_in_force: boolean; readonly pieces: readonly PieceOfWork[]; readonly removed_by_rule_4: number }
  | { readonly state: 'unreadable'; readonly check_in_force: boolean; readonly reasons: readonly string[] }
  | { readonly state: 'work_not_identified' });
export type WorkReadingsAnswer = { readonly state: 'not_measured' } | { readonly state: 'read'; readonly targets: readonly TargetAnswer[] };

/** The athlete a gap is stored on in this gym, or null: the route asks access on it (7.2). */
export async function gapAthleteId(organizationId: string, gapId: string): Promise<string | null> {
  const row = await queryOne<{ athlete_id: string }>('select athlete_id from pilot.progression_gaps where organization_id = $1 and gap_id = $2', [organizationId, gapId]);
  return row?.athlete_id ?? null;
}

/** The answer, or null when the athlete is not live here, the gap is not this athlete's, or the behaviour is not this gym's. */
export async function readWorkReadings(organizationId: string, athleteId: string, subject: WorkReadingsSubject): Promise<WorkReadingsAnswer | null> {
  return withTransaction(async (client) => {
    await client.query('set transaction isolation level repeatable read, read only');
    return readOnClient(client, async () => {
      const live = await queryOne('select 1 as live from pilot.athletes where organization_id = $1 and athlete_id = $2 and deleted_at is null', [organizationId, athleteId]);
      if (!live) return null;
      const targets = await targetsOf(organizationId, athleteId, subject);
      if (targets === null) return null;
      if (targets.length === 0) return { state: 'not_measured' as const };
      const asOf = (await databaseNow()).toISOString();
      const answers: TargetAnswer[] = [];
      for (const target of targets) {
        if (target.kind === 'energy') answers.push({ target, state: 'work_not_identified' });
        else {
          const answer = await behaviourTarget(client, organizationId, athleteId, target.behaviour_key, asOf);
          if (answer === null) return null;
          answers.push(answer);
        }
      }
      return { state: 'read' as const, targets: answers };
    });
  });
}

async function targetsOf(org: string, athleteId: string, subject: WorkReadingsSubject): Promise<TargetName[] | null> {
  if ('energy' in subject) return [{ kind: 'energy' }];
  if ('behaviourKey' in subject) return [{ kind: 'behaviour', behaviour_key: subject.behaviourKey }];
  const gap = await queryOne<{ athlete_id: string; detected_from: string | null; detection_data: Record<string, unknown> | null }>(
    'select athlete_id, detected_from, detection_data from pilot.progression_gaps where organization_id = $1 and gap_id = $2', [org, subject.gapId],
  );
  if (!gap || gap.athlete_id !== athleteId) return null;
  const drafts = await query<{ target_kind: string; behaviour_key: string | null }>(
    `select distinct target_kind, behaviour_key from pilot.improvement_drafts
      where organization_id = $1 and athlete_id = $2 and gap_id = $3 and row_kind = 'asked' order by target_kind, behaviour_key`,
    [org, athleteId, subject.gapId],
  );
  const keys: TargetName[] = drafts.flatMap((row) => (row.target_kind === 'behaviour' && row.behaviour_key ? [{ kind: 'behaviour' as const, behaviour_key: row.behaviour_key }] : []));
  const energy = drafts.some((row) => row.target_kind === 'energy') || startDayEvaluationDay(gap) !== null;
  return energy ? [...keys, { kind: 'energy' }] : keys;
}

function calibrationBar(policies: Parameters<typeof barInForce>[0]): ObserverCalibrationBar | null {
  const row = barInForce(policies, 'observer_calibration');
  try {
    return row && barFor('observer_calibration', row.parameters) as ObserverCalibrationBar;
  } catch {
    return null; // a bar that cannot be read calibrates nobody, as lessonJudgement.ts reads it
  }
}

type Client = Parameters<typeof readBehaviourReadingsWithReplaced>[0];

async function behaviourTarget(client: Client, org: string, athleteId: string, behaviourKey: string, asOf: string): Promise<TargetAnswer | null> {
  const key = await queryOne<{ improvement_direction: ImprovementDirection | null }>(
    'select improvement_direction from pilot.behaviour_keys where organization_id = $1 and behaviour_key = $2', [org, behaviourKey],
  );
  if (!key) return null;
  const target = { kind: 'behaviour' as const, behaviour_key: behaviourKey };
  const executions = await workOn(org, athleteId, behaviourKey);
  const asks = await query<{ asked_on: string; target_chosen_on: string }>(
    `select asked_on::text, target_chosen_on::text from pilot.improvement_drafts
      where organization_id = $1 and athlete_id = $2 and row_kind = 'asked' and target_kind = 'behaviour' and behaviour_key = $3`,
    [org, athleteId, behaviourKey],
  );
  // Read as the lesson path reads them: only a coach's own revision replaces a report (lessonJudgement.ts liveRows).
  const gymReports = liveRows(await readBehaviourReadingsWithReplaced(client, org, behaviourKey)).map(observationFromStored);
  const reports = gymReports.filter((report) => report.athleteId === athleteId);
  const record = {
    organizationId: org, athleteId, behaviourKey, asOf, reports, gymReports, executions,
    calibration: calibrationBar(await listActiveLearningPolicies(org)),
    target: {
      kind: 'behaviour' as const, better: key.improvement_direction, trigger: null,
      chosenDay: asks.map((row) => row.target_chosen_on).sort()[0] ?? null,
      askDays: asks.flatMap((row) => [row.asked_on, row.target_chosen_on]),
    },
  };
  const read = workEpisodes(record);
  if (read.state !== 'read') return { target, state: 'unreadable', check_in_force: read.checkInForce, reasons: [...read.reasons] };

  const holds: DaySpan[] = (await readHolds(org, athleteId, '0001-01-01', '9999-12-31'))
    .map((hold) => ({ kind: hold.scope, fromDay: hold.placed_day, toDay: hold.end_day }));
  // The gate's own fields only (medicalRestrictions.ts restrictionBlocksOn): in force to the day before it is released, and
  // with no release signed it has not ended.
  const restrictions: DaySpan[] = (await query<{ start_date: string; last_day: string | null }>(
    `select start_date::text,
            case when release_signed_on is not null then (greatest(release_signed_on, minimum_end_date + 1) - 1)::text end as last_day
       from pilot.medical_restrictions where organization_id = $1 and athlete_id = $2 and voided_at is null order by start_date, restriction_id`,
    [org, athleteId],
  )).map((row) => ({ fromDay: row.start_date, toDay: row.last_day }));
  const pieces: PieceOfWork[] = [];
  for (const piece of read.pieces) {
    const { execution, episode } = piece;
    const span = episode.spanStart !== null && episode.spanEnd !== null ? { firstDay: episode.spanStart, lastDay: episode.spanEnd } : null;
    const costs = workCosts({
      sessionDays: [...execution.sessionDays], actualExposure: execution.actualExposure, plannedExposure: execution.plannedExposure,
      span, athleteId, loadRead: span === null ? null : await loadReadAt(org, athleteId, span.lastDay),
    });
    const standing = (from: readonly BehaviourObservation[]) => settingStanding({
      organizationId: org, athleteId, behaviourKey, direction: key.improvement_direction, trainedSettingKey: execution.trainedSettingKey,
      lastSessionDay: episode.lastSessionDay, reports: from, asOf,
    });
    const setting = workSetting(standing(piece.settingReports), () => standing(reports));
    pieces.push(pieceOfWork(piece, { optionName: await optionName(org, execution), costs, setting, holds, restrictions }));
  }
  return { target, state: 'read', check_in_force: read.checkInForce, pieces, removed_by_rule_4: read.removedByRule4 };
}

/** The standing work on the behaviour, with its acceptance and the coach's `confounded`. */
async function workOn(org: string, athleteId: string, behaviourKey: string): Promise<WorkExecution[]> {
  const rows = await listExecutions(org, athleteId);
  // listExecutions reads the whole gym for a falsy athlete id: every row must be this athlete's.
  if (rows.some((row) => row.athlete_id !== athleteId)) throw new Error('executions_not_this_athlete');
  const onKey = new Set((await query<{ protocol_id: string }>(
    'select protocol_id from pilot.intervention_protocols where organization_id = $1 and protocol_id = any($2::text[]) and behaviour_key = $3',
    [org, [...new Set(rows.map((row) => row.protocol_id))], behaviourKey],
  )).map((row) => row.protocol_id));
  const work = rows.filter((row) => onKey.has(row.protocol_id));
  const ids = work.map((row) => row.execution_id);
  const confounded = new Set((await query<{ execution_id: string }>(
    `select s.execution_id from pilot.intervention_executions s
      where s.organization_id = $1 and s.execution_id = any($2::text[]) and exists (
        select 1 from pilot.intervention_outcome_reviews r
          join pilot.intervention_executions v on v.organization_id = r.organization_id and v.execution_id = r.execution_id
         where r.organization_id = s.organization_id and v.lineage_id = s.lineage_id and r.status = 'active' and r.hypothesis_result = 'confounded')`,
    [org, ids],
  )).map((row) => row.execution_id));
  const accepted = await query<{ decision_id: string; option_kind: string; option_lineage: string; option_version: number; option_demand_level: string | null; decided_on: string }>(
    `select decision_id::text, option_kind, option_lineage, option_version, option_demand_level, decided_on::text from pilot.improvement_drafts
      where organization_id = $1 and athlete_id = $2 and row_kind = 'outcome' and outcome = 'accepted' and decision_id::text = any($3::text[])`,
    [org, athleteId, work.flatMap((row) => (row.decision_id ? [row.decision_id] : []))],
  );
  return work.map((row) => {
    const acceptances = accepted.filter((each) => each.decision_id === row.decision_id);
    // One decision is written by one acceptance (design 7.2, "Accept, what is written"); two would be no record to read.
    if (acceptances.length > 1) throw new Error('acceptance_not_one');
    const [acceptance] = acceptances;
    return {
      id: row.execution_id, adherence: row.adherence, confounded: confounded.has(row.execution_id),
      startDay: row.actual_start === null ? null : gymDayIso(row.actual_start),
      option: row.option && { kind: row.option.kind, lineage: row.option.lineage_id, version: row.option.version, demandLevel: row.option.demand_level },
      recordedDay: row.option_recorded_on, sessionDays: [...(row.delivered_session_days ?? [])],
      acceptance: acceptance ? {
        option: { kind: acceptance.option_kind, lineage: acceptance.option_lineage, version: acceptance.option_version, demandLevel: acceptance.option_demand_level },
        day: acceptance.decided_on,
      } : null,
      trainedSettingKey: row.trained_task_context_key, actualExposure: row.actual_exposure, plannedExposure: row.planned_exposure,
    };
  });
}

/** Slice 6's load read for weeks ending on `lastDay`: both reads at an instant on that gym day, and its open sessions now. */
async function loadReadAt(org: string, athleteId: string, lastDay: string) {
  const at = parseInstantAsGymTime(`${lastDay}T23:59:59.999`);
  if (at === null) return null;
  const readAt = (await databaseNow()).toISOString();
  const open = await queryOne<{ n: number }>(
    'select count(*)::int as n from pilot.sessions where organization_id = $1 and athlete_id = $2 and date = $3::date and completed_flag = false',
    [org, athleteId, lastDay],
  );
  const read = { asOf: at.toISOString(), readAt, openSessions: open!.n };
  // A read the pure module would refuse is not run: it could only be refused there.
  if (loadReadRefusal(read, lastDay) !== null) return { ...read, loads: [], coverage: [] };
  return { ...read, loads: await getWeeklySessionLoads(org, [athleteId], at), coverage: await getWeeklyLoadCoverage(org, [athleteId], at) };
}

async function optionName(org: string, execution: WorkExecution): Promise<string | null> {
  const { option } = execution;
  if (!option) return null;
  const table = option.kind === 'drill' ? 'pilot.drill_library' : option.kind === 'workout' ? 'pilot.workout_templates' : null;
  if (table === null) return null;
  const row = await queryOne<{ name: string }>(`select name from ${table} where organization_id = $1 and lineage_id = $2 and version = $3`, [org, option.lineage, option.version]);
  return row?.name ?? null;
}
