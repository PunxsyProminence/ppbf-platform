import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { gymDayIso } from '../../lib/gymTime';
import { query, queryOne, withTransaction } from './db';
import { ConflictError, ValidationError } from './errors';
import { isCalendarDay } from './gapStartDay';
import { getProtocol, getProtocolAthlete } from './interventionProtocols';
import { recordChanged } from './interventionRecordChanged';
import { ATTEMPT_CONTEXT_TYPES } from './trainingAttempts';

export { RECORD_CHANGED_CODE, RECORD_CHANGED_MESSAGE, recordChanged } from './interventionRecordChanged';

// Intervention executions (register module 026 slice 2) -- what ACTUALLY
// happened when a protocol was run. A human decision is not evidence an
// intervention was executed; a decision can exist with zero executions,
// and one protocol/decision can span many. The planned_* columns are a
// snapshot taken at start time and no function here ever writes them
// again -- deviations are recorded beside the plan, never painted over it.
//
// Adherence is an explicit state (never a fake percentage) because
// "intervention looked ineffective" and "intervention was never really
// delivered" must stay distinguishable forever. Corrections are
// supersession with a stated reason -- history is never rewritten.

export const ADHERENCE_STATES = [
  'delivered_as_planned', 'delivered_with_deviations',
  'under_delivered', 'not_delivered', 'unknown',
] as const;

export const TRAINED_CONTEXTS = ['unknown', 'controlled', 'constrained_live', 'live'] as const;

export type AdherenceState = (typeof ADHERENCE_STATES)[number];
export type TrainedContext = (typeof TRAINED_CONTEXTS)[number];
export type ExecutionStatus = 'in_progress' | 'completed' | 'stopped' | 'superseded';

/** Returns the reason an adherence value is refused, or null. Absence is
 * legal -- it stays 'unknown', which is the honest default. */
export function adherenceError(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !(ADHERENCE_STATES as readonly string[]).includes(value)) {
    return `adherence must be one of: ${ADHERENCE_STATES.join(', ')}.`;
  }
  return null;
}

/** Returns the reason a trained-context value is refused, or null. Context
 * is a small factual vocabulary -- there is no difficulty score. */
export function trainedContextError(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !(TRAINED_CONTEXTS as readonly string[]).includes(value)) {
    return `trained_context must be one of: ${TRAINED_CONTEXTS.join(', ')}.`;
  }
  return null;
}

/** What an execution was trained in, in the key the behaviour reports carry (`context:<word>`): the
 * lesson engine compares the two as text. The reports' nine setting words and nothing else (App
 * Overwatch, comment 8071569751 on #3013: no drill or block from a screen). Read from the attempts'
 * own list, because only staff behaviour routes may import the behaviour writer;
 * interventionTrainedSetting.test.ts holds the two lists equal. */
const TRAINED_SETTING_KEYS: readonly string[] = ATTEMPT_CONTEXT_TYPES.map((word) => `context:${word}`);

/** Returns the reason a trained-setting key is refused, or null. Unanswered (absent or null) is legal. */
export function trainedSettingError(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !TRAINED_SETTING_KEYS.includes(value)) {
    return `trained_task_context_key must be one of: ${TRAINED_SETTING_KEYS.join(', ')}.`;
  }
  return null;
}

const OPTION_KEYS = ['kind', 'lineage_id', 'version', 'demand_level'];
const DEMAND_LEVELS = ['A', 'B', 'C'];
const INTEGER_MAX = 2147483647;
// The most entries a list of session days holds: a technical limit against a runaway request, not a rule
// about training (ruling 8245198567).
const MOST_SESSION_DAYS = 366;

/** Returns the reason an option is refused, or null (design 7.2, Deliver). A drill is named at A, B or C,
 * and a workout at no level. Whether the gym's library has it is the writer's to check. */
export function executionOptionError(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'option must be {kind, lineage_id, version, demand_level}.';
  }
  const option = value as Record<string, unknown>;
  const unknown = Object.keys(option).filter((key) => !OPTION_KEYS.includes(key));
  if (unknown.length > 0) return `option does not take ${unknown.join(', ')}.`;
  if (option.kind !== 'drill' && option.kind !== 'workout') return "option.kind must be 'drill' or 'workout'.";
  const { lineage_id: lineage, version, demand_level: level } = option;
  if (typeof lineage !== 'string' || !lineage.trim() || lineage.includes(String.fromCharCode(0))) {
    return 'option.lineage_id must name a library lineage.';
  }
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > INTEGER_MAX) {
    return 'option.version must be a whole number from 1.';
  }
  if (option.kind === 'drill' && !DEMAND_LEVELS.includes(level as string)) return "A drill's option.demand_level must be A, B or C.";
  if (option.kind === 'workout' && level !== undefined && level !== null) return 'A workout has no option.demand_level.';
  return null;
}

/** Returns the reason a list of delivered session days is refused, or null: each a real calendar day,
 * "YYYY-MM-DD", repeats allowed. A day after the gym's today is the writer's to refuse, on the database's clock. */
export function sessionDaysError(value: unknown): string | null {
  if (Array.isArray(value) && value.length > MOST_SESSION_DAYS) {
    return `delivered_session_days holds at most ${MOST_SESSION_DAYS} entries.`;
  }
  if (!Array.isArray(value) || !value.every(isCalendarDay)) {
    return 'delivered_session_days must be a list of calendar days, "YYYY-MM-DD".';
  }
  return null;
}

// THE SESSION IS HELD FIRST (SWEEP-RACE-1). A write to an execution logged in a live session is that
// session's activity, so it takes the session's row, for share and until it commits, before anything
// else. The idle sweep (sessionScriptRuns.ts closeIdleSessionRuns) then either sees the write or
// closes the session first. LOCK ORDER: the session, then the execution. Nothing before the commit
// may call a reader that sweeps: a sweep waits for this row on its own connection.
const SESSION_ENDED = 'That session run has ended.';

/** Holds the session a new execution is started in, and refuses one that has ended (Overwatch
 * 8093955153, Q2 A). A session that is not there is left to the insert's own foreign key. */
async function holdLiveSession(client: PoolClient, organizationId: string, runId: string): Promise<void> {
  // READ COMMITTED, set and not assumed: a start that waited reads the session as it now stands.
  await client.query('set transaction isolation level read committed');
  const run = await client.query<{ run_state: string | null }>(
    'select run_state from pilot.session_script_runs where organization_id = $1 and run_id = $2 for share',
    [organizationId, runId],
  );
  if (run.rows[0] && run.rows[0].run_state !== 'in_progress') throw new ValidationError(SESSION_ENDED);
}

/** Holds the session a record already belongs to, if any (a record never changes session). Ended or
 * not, it is never refused: finishing and correcting what was recorded stay open after class. Given an
 * athlete, only that athlete's record is looked at. */
async function holdSessionOf(
  client: PoolClient,
  organizationId: string,
  executionId: string,
  athleteId: string | null = null,
): Promise<void> {
  // READ COMMITTED, set and not assumed: a write that waited for a close still saves.
  await client.query('set transaction isolation level read committed');
  await client.query(
    `select run_id from pilot.session_script_runs
     where organization_id = $1
       and run_id = (select session_run_id from pilot.intervention_executions
                     where organization_id = $1 and execution_id = $2
                       and ($3::text is null or athlete_id = $3))
     for share`,
    [organizationId, executionId, athleteId],
  );
}

const NOT_DELIVERED_WITH_DAYS = 'Work recorded as not delivered cannot keep delivered session days.';

/** Runs a write, answering two of the table's own checks with their reasons: "the end is not before
 * the start", and "work recorded as not delivered holds no session days". Neither is made to fit: no day
 * is dropped and no adherence changed. */
async function explainingInterval<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    const { code, constraint } = error as { code?: string; constraint?: string };
    if (code === '23514' && constraint === 'pilot_intervention_executions_interval_check') {
      throw new ValidationError('The start time must not be after the recorded end.');
    }
    if (code === '23514' && constraint === 'pilot_intervention_executions_not_delivered_days_check') {
      throw new ValidationError(NOT_DELIVERED_WITH_DAYS);
    }
    throw error;
  }
}

export interface InterventionExecutionRow {
  organization_id: string;
  execution_id: string;
  lineage_id: string;
  version: number;
  supersedes_execution_id: string | null;
  athlete_id: string;
  athlete_name: string | null;
  decision_id: string | null;
  protocol_id: string;
  protocol_version: number;
  protocol_title: string | null;
  session_run_id: string | null;
  recorded_by_account_id: string;
  planned_start: string | null;
  actual_start: string | null;
  actual_end: string | null;
  status: ExecutionStatus;
  planned_exposure: Record<string, number>;
  planned_task_context: string;
  actual_exposure: Record<string, number>;
  trained_context: TrainedContext;
  task_constraint: string;
  partner_context: string;
  adherence: AdherenceState;
  deviations: string;
  deviation_reason: string;
  stop_change_reason: string;
  notes: string;
  correction_reason: string;
  created_at: string;
  /** The row's version, opaque to the caller: a screen hands back the one it
   * loaded with its save (expectedRowVersion below), and a save against any
   * other version is refused. It is Postgres's xmin -- see ROW_VERSION_SQL. */
  row_version: string;
  /** The request key that started this record's lineage (null without one). A correction does not
   * carry the key, so it is read from the lineage's first record: a screen checking whether its own
   * kept tap landed matches by this, never by athlete, protocol and run (W4 item 7). Null too on a
   * database without the request-key migration, where every read works as before. */
  request_key: string | null;
  /** The account that made the lineage's first record: whose log the request key wrote. A correction
   * is recorded by its corrector, so recorded_by_account_id cannot say. */
  started_by_account_id: string;
  /** The setting it was trained in (TRAINED_SETTING_KEYS), or null: unanswered. */
  trained_task_context_key: string | null;
  /** Which option the work was (design 7.2, Deliver), or null: not recorded. */
  option: ExecutionOption | null;
  /** The gym day the option was written on the record, "YYYY-MM-DD"; null exactly when option is. */
  option_recorded_on: string | null;
  /** One gym day per delivered session, as stored: two sessions on one day are two entries. Null when
   * not recorded: never filled with a day or with the count in actual_exposure. */
  delivered_session_days: string[] | null;
}

/** A drill is a pilot.drill_library version at A, B or C; a workout is a pilot.workout_templates
 * version, whose steps carry their own levels. */
export interface ExecutionOption {
  kind: 'drill' | 'workout';
  lineage_id: string;
  version: number;
  demand_level: 'A' | 'B' | 'C' | null;
}

/** What slice 2 (improvementEpisodes.ts, EpisodeExecution) and slice 6 (improvementRawFacts.ts) read
 * from a record: the same fields under their names. Days not recorded are no days. */
export interface ExecutionDeliveryFacts {
  readonly option: {
    readonly kind: string;
    readonly lineage: string;
    readonly version: number;
    readonly demandLevel: string | null;
  } | null;
  readonly recordedDay: string | null;
  readonly sessionDays: readonly string[];
}

export function executionDeliveryFacts(
  row: Pick<InterventionExecutionRow, 'option' | 'option_recorded_on' | 'delivered_session_days'>,
): ExecutionDeliveryFacts {
  const { option } = row;
  return {
    option: option === null
      ? null
      : { kind: option.kind, lineage: option.lineage_id, version: option.version, demandLevel: option.demand_level },
    recordedDay: row.option_recorded_on,
    sessionDays: [...(row.delivered_session_days ?? [])],
  };
}

/** The option from a row's JSON, or null when none is recorded. */
function optionOf(json: string): string {
  return `case when ${json} ->> 'option_kind' is not null then jsonb_build_object(
    'kind', ${json} -> 'option_kind', 'lineage_id', ${json} -> 'option_lineage_id',
    'version', ${json} -> 'option_version', 'demand_level', ${json} -> 'option_demand_level') end`;
}

const FIELDS = `e.organization_id, e.execution_id, e.lineage_id, e.version,
  e.supersedes_execution_id, e.athlete_id, a.full_name as athlete_name,
  e.decision_id, e.protocol_id, e.protocol_version, p.title as protocol_title,
  e.session_run_id, e.recorded_by_account_id,
  e.planned_start, e.actual_start, e.actual_end, e.status,
  e.planned_exposure, e.planned_task_context, e.actual_exposure,
  e.trained_context, e.task_constraint, e.partner_context, e.adherence,
  e.deviations, e.deviation_reason, e.stop_change_reason, e.notes,
  e.correction_reason, e.created_at, e.xmin::text as row_version,
  (select to_jsonb(f) ->> 'request_key' from pilot.intervention_executions f
    where f.organization_id = e.organization_id and f.execution_id = e.lineage_id) as request_key,
  (select f.recorded_by_account_id from pilot.intervention_executions f
    where f.organization_id = e.organization_id and f.execution_id = e.lineage_id) as started_by_account_id,
  x.j ->> 'trained_task_context_key' as trained_task_context_key,
  ${optionOf('x.j')} as option,
  x.j ->> 'option_recorded_on' as option_recorded_on,
  x.j -> 'delivered_session_days' as delivered_session_days`;
// (Read through to_jsonb, not as a column, so a database without the request-key migration answers
// null instead of failing every read: a start without a key works there, as it always did. The trained
// setting's column, from the learning-loop migration, is read the same way, and the writes below name
// it only when there is a value to store or to clear. The option and the session days, from the
// option-sessions migration, are read the same way; a day comes back as "YYYY-MM-DD", never a Date.
// FROM makes the row's JSON once, as x.j: `offset 0` keeps the planner from folding it back into one
// to_jsonb per field.)

const FROM = `from pilot.intervention_executions e
  cross join lateral (select to_jsonb(e) as j offset 0) x
  left join pilot.athletes a
    on a.organization_id = e.organization_id and a.athlete_id = e.athlete_id
  left join pilot.intervention_protocols p
    on p.organization_id = e.organization_id and p.protocol_id = e.protocol_id`;

/** The version of the record the caller's screen was showing when its form
 * was opened. Given, the write goes through only against that version; left
 * out (a caller with no screen), the write is judged on the record's state
 * alone, as before. */
export interface ExpectedVersion {
  expectedRowVersion?: string;
}

export interface ExecutionFactsInput {
  actualExposure?: Record<string, number>;
  trainedContext?: TrainedContext;
  taskConstraint?: string;
  partnerContext?: string;
  adherence?: AdherenceState;
  deviations?: string;
  deviationReason?: string;
  notes?: string;
  actualStart?: string;
  /** Left out keeps what is recorded; null clears it. */
  trainedTaskContextKey?: string | null;
}

/** Which option the work was and the days it was delivered on, as a request sends them (slice 9): left
 * out keeps what is recorded; in a correction, null clears it. */
export interface ExecutionDeliveryInput {
  option?: ExecutionOption | null;
  deliveredSessionDays?: string[] | null;
}

// ONE TAP, ONE EXECUTION (finding F-135). A request key is a random id the
// coach's screen makes for one tap of Log intervention and sends again when
// that tap got no clear answer -- a write can commit after the screen's
// recovery read found nothing. The partial unique index named here makes a
// key name at most one execution in an organization, so a second send is
// answered with the execution the first one started instead of starting
// another (the request key pilot.workout_issues has, workoutIssues.ts). A key
// is optional: a start sent without one is written exactly as before.
const REQUEST_KEY_INDEX = 'pilot_intervention_executions_one_per_request_key';

/** An execution as startExecution answers it. `replayed` is there, and true,
 * only when the request's key already named this execution: nothing was
 * written by this request. */
export type StartedExecution = InterventionExecutionRow & { replayed?: true };

function requestKeyReused(): ConflictError {
  return new ConflictError(
    'This request was already used to log a different intervention.',
    'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED',
  );
}

/** The execution this request key started in this organization, as a replay;
 * null when the key names none. A key is one start's: sent again for another
 * athlete, protocol, decision or session it is refused, never answered with
 * the other execution and never used for a second one. So is one sent again
 * with another trained setting or another typed start, while the record is as
 * its start wrote it: once it has been written to, either may be a later
 * answer. A measured start is not compared; the first send's stands. The execution is
 * answered as it stands now: the current record of its lineage when it has
 * been corrected since (a correction does not carry the key), whatever has
 * happened to its protocol. */
async function repeatOfStartedRequest(
  input: {
    organizationId: string;
    athleteId: string;
    protocolId: string;
    decisionId?: string | null;
    sessionRunId?: string | null;
    trainedTaskContextKey?: string | null;
    actualStart?: string | null;
    startIsMeasured?: boolean;
    maySeeAthlete?: (athleteId: string) => Promise<boolean>;
  },
  requestKey: string,
): Promise<StartedExecution | 'hidden' | null> {
  // Whose record the key names, and nothing else, before anything about it is read or said.
  const owner = await queryOne<{ athlete_id: string }>(
    'select athlete_id from pilot.intervention_executions where organization_id = $1 and request_key = $2',
    [input.organizationId, requestKey],
  );
  if (!owner) return null;
  if (owner.athlete_id !== input.athleteId) {
    if (!(await input.maySeeAthlete?.(owner.athlete_id))) return 'hidden';
    throw requestKeyReused();
  }
  const first = await queryOne<{
    execution_id: string;
    lineage_id: string;
    protocol_id: string;
    session_run_id: string | null;
    same_decision: boolean;
    same_setting: boolean;
    same_start: boolean;
  }>(
    // The decision is compared as a uuid, so a link sent in another spelling
    // of the same id is the same link.
    `select execution_id, lineage_id, protocol_id, session_run_id,
            decision_id is not distinct from $3::uuid as same_decision,
            (updated_at <> created_at
              or to_jsonb(e) ->> 'trained_task_context_key' is not distinct from $4::text) as same_setting,
            ($6::boolean or updated_at <> created_at or actual_start is not distinct from $5::timestamptz) as same_start
     from pilot.intervention_executions e
     where organization_id = $1 and request_key = $2`,
    [
      input.organizationId, requestKey, input.decisionId ?? null, input.trainedTaskContextKey ?? null,
      input.actualStart ?? null, input.startIsMeasured ?? false,
    ],
  );
  if (!first) return null;
  if (
    first.protocol_id !== input.protocolId
    || !first.same_decision
    || !first.same_setting
    || !first.same_start
    || first.session_run_id !== (input.sessionRunId ?? null)
  ) {
    throw requestKeyReused();
  }
  const current = await queryOne<{ execution_id: string }>(
    `select execution_id from pilot.intervention_executions
     where organization_id = $1 and lineage_id = $2 and status <> 'superseded'`,
    [input.organizationId, first.lineage_id],
  );
  const item = await getExecution(input.organizationId, current?.execution_id ?? first.execution_id);
  return item ? { ...item, replayed: true } : null;
}

/** Starts an execution against an ACTIVE protocol head, snapshotting the
 * protocol's intended exposure and task context as the plan. The decision
 * link, when given, must belong to the same org AND athlete -- anything
 * else is a hidden not-found, indistinguishable from nonexistence. A
 * protocol the athlete could use that is no longer the active version is the
 * one refusal that says why (see below). A request key that already names an
 * execution here is answered with that execution (replayed) before anything
 * else is read, and so is one that loses the race to write it; the same key
 * for a different start is a ConflictError. */
export async function startExecution(input: {
  organizationId: string;
  athleteId: string;
  protocolId: string;
  decisionId?: string | null;
  sessionRunId?: string | null;
  plannedStart?: string | null;
  actualStart?: string | null;
  /** The start was worked out from the time since a tap, not typed: refused if that puts it before
   * the live session it is logged in began. */
  startIsMeasured?: boolean;
  trainedTaskContextKey?: string | null;
  recordedByAccountId: string;
  /** The request's key, when it sent one. See ONE TAP, ONE EXECUTION. */
  requestKey?: string | null;
  /** Whether the caller may see another athlete's records. A key that names one they may not see (or
   * with this left out, any other athlete's) is a hidden not-found, like every record out of reach. */
  maySeeAthlete?: (athleteId: string) => Promise<boolean>;
}): Promise<StartedExecution | null> {
  const requestKey = input.requestKey ?? null;
  if (requestKey !== null) {
    const repeat = await repeatOfStartedRequest(input, requestKey);
    if (repeat) return repeat === 'hidden' ? null : repeat;
  }

  const athlete = await queryOne<{ athlete_id: string }>(
    `select athlete_id from pilot.athletes
     where organization_id = $1 and athlete_id = $2`,
    [input.organizationId, input.athleteId],
  );
  if (!athlete) return null;

  // A protocol designed for one athlete never silently applies to another, and nothing more of it is
  // read for one it is not for.
  const designedFor = await getProtocolAthlete(input.organizationId, input.protocolId);
  if (!designedFor || (designedFor.athlete_id && designedFor.athlete_id !== input.athleteId)) return null;
  const protocol = await getProtocol(input.organizationId, input.protocolId);
  if (!protocol) return null;
  // Revised or retired since the coach's list was loaded: told so, with the
  // sentence every other out-of-date save gets, instead of "Not found". Asked
  // only AFTER the two checks above, so it is said only of a protocol this
  // athlete's coach could already read -- one that is not there, or is
  // another athlete's, stays indistinguishable from nothing.
  if (protocol.status !== 'active') throw recordChanged();

  if (input.decisionId) {
    const decision = await queryOne<{ decision_id: string }>(
      `select decision_id from pilot.shadow_decisions
       where decision_id = $1 and organization_id = $2 and athlete_id = $3`,
      [input.decisionId, input.organizationId, input.athleteId],
    );
    if (!decision) return null;
  }

  if (input.startIsMeasured && input.actualStart && input.sessionRunId) {
    // Whole milliseconds, as the start holds: a session that began within the same one is not after it.
    const run = await queryOne<{ began_after: boolean }>(
      `select date_trunc('milliseconds', started_at) > $3::timestamptz as began_after
       from pilot.session_script_runs where organization_id = $1 and run_id = $2`,
      [input.organizationId, input.sessionRunId, input.actualStart],
    );
    if (run?.began_after) {
      throw new ValidationError('started_ms_ago puts the start before this live session began.');
    }
  }

  const executionId = randomUUID();
  // request_key and the trained setting are named only when the request sent
  // them, so a start without either is the statement it always was.
  const optional: Array<[column: string, value: string]> = [];
  if (requestKey !== null) optional.push(['request_key', requestKey]);
  if (input.trainedTaskContextKey) optional.push(['trained_task_context_key', input.trainedTaskContextKey]);
  try {
    await withTransaction(async (client) => {
      if (input.sessionRunId) await holdLiveSession(client, input.organizationId, input.sessionRunId);
      await client.query(
        `insert into pilot.intervention_executions
         (organization_id, execution_id, lineage_id, version, athlete_id, decision_id,
          protocol_id, protocol_version, session_run_id, recorded_by_account_id,
          planned_start, actual_start, planned_exposure, planned_task_context${optional.map(([column]) => `, ${column}`).join('')})
       values ($1, $2, $2, 1, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12${optional.map((_, index) => `, $${13 + index}`).join('')})`,
        [
          input.organizationId,
          executionId,
          input.athleteId,
          input.decisionId ?? null,
          input.protocolId,
          protocol.version,
          input.sessionRunId ?? null,
          input.recordedByAccountId,
          input.plannedStart ?? null,
          input.actualStart ?? null,
          JSON.stringify(protocol.intended_exposure ?? {}),
          protocol.intended_task_context ?? '',
          ...optional.map(([, value]) => value),
        ],
      );
    });
  } catch (error) {
    // The same tap's other send committed first (it was still in flight when
    // this one looked): this one wrote nothing and is answered as its repeat,
    // also when the session ended in between.
    const { code, constraint } = error as { code?: string; constraint?: string };
    const sessionEnded = error instanceof ValidationError && error.message === SESSION_ENDED;
    if (requestKey !== null && (sessionEnded || (code === '23505' && constraint === REQUEST_KEY_INDEX))) {
      const repeat = await repeatOfStartedRequest(input, requestKey);
      if (repeat) return repeat === 'hidden' ? null : repeat;
    }
    throw error;
  }

  return getExecution(input.organizationId, executionId);
}

/** Whose record this is and nothing else: what a route reads before it knows the caller may see it. */
export async function getExecutionAthlete(organizationId: string, executionId: string): Promise<{ athlete_id: string } | null> {
  return queryOne<{ athlete_id: string }>(
    'select athlete_id from pilot.intervention_executions where organization_id = $1 and execution_id = $2',
    [organizationId, executionId],
  );
}

export async function getExecution(organizationId: string, executionId: string): Promise<InterventionExecutionRow | null> {
  return queryOne<InterventionExecutionRow>(
    `select ${FIELDS} ${FROM}
     where e.organization_id = $1 and e.execution_id = $2`,
    [organizationId, executionId],
  );
}

/** Current records only (superseded corrections are history), newest
 * first; optionally narrowed to one athlete, and (LIVECLASS-1) to one session
 * run: the class screen's list of what was logged in this class. Who may see
 * which athlete's rows is the route's to decide. */
export async function listExecutions(
  organizationId: string,
  athleteId?: string,
  sessionRunId?: string,
): Promise<InterventionExecutionRow[]> {
  if (sessionRunId) {
    return query<InterventionExecutionRow>(
      `select ${FIELDS} ${FROM}
       where e.organization_id = $1 and e.session_run_id = $2 and e.status <> 'superseded'
         and ($3::text is null or e.athlete_id = $3::text)
       order by e.created_at desc, e.execution_id desc`,
      [organizationId, sessionRunId, athleteId ?? null],
    );
  }
  if (athleteId) {
    return query<InterventionExecutionRow>(
      `select ${FIELDS} ${FROM}
       where e.organization_id = $1 and e.athlete_id = $2 and e.status <> 'superseded'
       order by e.created_at desc`,
      [organizationId, athleteId],
    );
  }
  return query<InterventionExecutionRow>(
    `select ${FIELDS} ${FROM}
     where e.organization_id = $1 and e.status <> 'superseded'
     order by e.created_at desc`,
    [organizationId],
  );
}

// The ACTUAL facts a record or a close-out may state. The planned_* columns
// are deliberately absent -- the plan is a snapshot, and deviating from it
// never edits it. Parameters $3..$11, in factsParams order.
const FACTS_SET = `actual_exposure = coalesce($3::jsonb, actual_exposure),
       trained_context = coalesce($4, trained_context),
       task_constraint = coalesce($5, task_constraint),
       partner_context = coalesce($6, partner_context),
       adherence = coalesce($7, adherence),
       deviations = coalesce($8, deviations),
       deviation_reason = coalesce($9, deviation_reason),
       notes = coalesce($10, notes),
       actual_start = coalesce($11, actual_start),
       updated_at = now()`;

function factsParams(input: ExecutionFactsInput & { organizationId: string; executionId: string }): unknown[] {
  return [
    input.organizationId,
    input.executionId,
    input.actualExposure === undefined ? null : JSON.stringify(input.actualExposure),
    input.trainedContext ?? null,
    input.taskConstraint ?? null,
    input.partnerContext ?? null,
    input.adherence ?? null,
    input.deviations ?? null,
    input.deviationReason ?? null,
    input.notes ?? null,
    input.actualStart ?? null,
  ];
}

/** The SET for the trained setting, numbered after the statement's own parameters. Nothing when the
 * request says nothing about it. A clear is always written, in the caller's one UPDATE: what the
 * setting is now is never read first, since another write could fill it in between. The one thing
 * asked is whether this database has the column yet (its migration may not have run). */
async function settingSet(
  input: ExecutionFactsInput & { organizationId: string; executionId: string },
  parameter: number,
): Promise<{ sql: string; params: string[] }> {
  if (input.trainedTaskContextKey) {
    return { sql: `trained_task_context_key = $${parameter},`, params: [input.trainedTaskContextKey] };
  }
  if (input.trainedTaskContextKey === null) {
    const table = await queryOne<{ has_setting: boolean }>(
      `select to_jsonb(e) ? 'trained_task_context_key' as has_setting
       from pilot.intervention_executions e where organization_id = $1 and execution_id = $2`,
      [input.organizationId, input.executionId],
    );
    if (table?.has_setting) return { sql: 'trained_task_context_key = null,', params: [] };
  }
  return { sql: '', params: [] };
}

/** Why a write to work in progress matched no row. No such record is the null
 * the routes hide as not-found. A record that IS there was closed or corrected
 * first, or is not the version the caller's screen was showing, and the coach
 * is told so instead of "Not found". Read after the refused write only to
 * choose between those two answers. */
async function notInProgress(organizationId: string, executionId: string): Promise<null> {
  const standing = await queryOne<{ status: ExecutionStatus }>(
    `select status from pilot.intervention_executions
     where organization_id = $1 and execution_id = $2`,
    [organizationId, executionId],
  );
  if (!standing) return null;
  throw recordChanged();
}

/** One UPDATE of one execution, with its session held first (THE SESSION IS HELD FIRST). Work set to not
 * delivered is first compared with the session days it holds, under the row's lock and in the session's
 * wake: one holding days is refused with the check's reason before anything is written, and the table's
 * check stays the backstop. A record that is not this version of work in progress is left to the UPDATE. */
async function updateInSession(
  record: ExecutionFactsInput & ExpectedVersion & { organizationId: string; executionId: string },
  sql: string,
  params: unknown[],
): Promise<{ execution_id: string } | null> {
  return withTransaction(async (client) => {
    await holdSessionOf(client, record.organizationId, record.executionId);
    if (record.adherence === 'not_delivered') {
      const held = await client.query<{ days: string[] | null }>(
        `select to_jsonb(e) -> 'delivered_session_days' as days from pilot.intervention_executions e
         where organization_id = $1 and execution_id = $2 and status = 'in_progress'
           and ($3::text is null or xmin::text = $3)
         for update`,
        [record.organizationId, record.executionId, record.expectedRowVersion ?? null],
      );
      if ((held.rows[0]?.days?.length ?? 0) > 0) throw new ValidationError(NOT_DELIVERED_WITH_DAYS);
    }
    const { rows } = await client.query<{ execution_id: string }>(sql, params);
    return rows[0] ?? null;
  });
}

/** Updates ACTUAL facts on an in-progress execution. */
export async function recordExecutionFacts(input: ExecutionFactsInput & ExpectedVersion & {
  organizationId: string;
  executionId: string;
}): Promise<InterventionExecutionRow | null> {
  const setting = await settingSet(input, 13);
  const row = await explainingInterval(() => updateInSession(
    input,
    `update pilot.intervention_executions set
       ${setting.sql}
       ${FACTS_SET}
     where organization_id = $1 and execution_id = $2 and status = 'in_progress'
       and ($12::text is null or xmin::text = $12)
     returning execution_id`,
    [...factsParams(input), input.expectedRowVersion ?? null, ...setting.params],
  ));
  if (!row) return notInProgress(input.organizationId, input.executionId);
  return getExecution(input.organizationId, input.executionId);
}

/** Closes an in-progress execution as completed or stopped. A stop
 * requires its reason (also a database constraint). Final facts may be
 * recorded in the same act.
 *
 * ONE STATEMENT. The facts and the status used to be two UPDATEs, each
 * guarded on 'in_progress', so a correction landing between them kept the
 * close-out's facts and refused its status: half a write. One UPDATE either
 * closes the record with its facts or changes nothing. */
export async function closeExecution(input: ExecutionFactsInput & ExpectedVersion & {
  organizationId: string;
  executionId: string;
  outcome: 'completed' | 'stopped';
  stopChangeReason?: string;
  actualEnd?: string | null;
}): Promise<InterventionExecutionRow | null> {
  const setting = await settingSet(input, 16);
  // An end nobody gave is the database's now. A start is on the web server's clock (the route), so a
  // work item closed at once could read as ending before it began: never earlier than its start.
  const row = await explainingInterval(() => updateInSession(
    input,
    `update pilot.intervention_executions set
       ${setting.sql}
       ${FACTS_SET},
       status = $12,
       stop_change_reason = coalesce($13, stop_change_reason),
       actual_end = coalesce($14, actual_end, greatest(now(), coalesce($11, actual_start)))
     where organization_id = $1 and execution_id = $2 and status = 'in_progress'
       and ($15::text is null or xmin::text = $15)
     returning execution_id`,
    [
      ...factsParams(input),
      input.outcome,
      input.stopChangeReason ?? null,
      input.actualEnd ?? null,
      input.expectedRowVersion ?? null,
      ...setting.params,
    ],
  ));
  if (!row) return notInProgress(input.organizationId, input.executionId);
  return getExecution(input.organizationId, input.executionId);
}

/** The record's status and its Postgres row version. xmin names the
 * transaction that wrote the row as it stands, so it differs after ANY
 * committed write to the row, whichever columns that write touched and
 * whatever the clock said -- which a timestamp comparison cannot promise. */
const ROW_VERSION_SQL = `select status, xmin::text as row_version, adherence,
    to_jsonb(intervention_executions) ->> 'trained_task_context_key' as trained_task_context_key,
    to_jsonb(intervention_executions) ?| array['option_kind', 'option_lineage_id', 'option_version',
      'option_demand_level', 'option_recorded_on', 'delivered_session_days'] as has_delivery,
    ${optionOf('to_jsonb(intervention_executions)')} as option,
    to_jsonb(intervention_executions) ->> 'option_recorded_on' as option_recorded_on,
    to_jsonb(intervention_executions) -> 'delivered_session_days' as delivered_session_days
  from pilot.intervention_executions
  where organization_id = $1 and execution_id = $2`;

interface ExecutionRowVersion
  extends Pick<InterventionExecutionRow, 'option' | 'option_recorded_on' | 'delivered_session_days'> {
  status: ExecutionStatus;
  row_version: string;
  adherence: AdherenceState;
  trained_task_context_key: string | null;
  /** Whether this database has any of the option-sessions migration's columns. A correction then names
   * all six, so a table with only some of them refuses it whole instead of dropping a value. */
  has_delivery: boolean;
}

const sameOption = (a: ExecutionOption | null, b: ExecutionOption | null): boolean => a !== null && b !== null
  && a.kind === b.kind && a.lineage_id === b.lineage_id && a.version === b.version
  && (a.demand_level ?? null) === (b.demand_level ?? null);

const describeOption = (option: ExecutionOption): string =>
  `${option.kind} ${option.lineage_id} version ${option.version}${option.demand_level ? ` at ${option.demand_level}` : ''}`;

/** Refuses an option this gym's library does not have: a drill_library version with that demand level,
 * or a workout_templates version. Another gym's is not this gym's, and gets the same answer. */
async function refuseOptionNotInLibrary(client: PoolClient, organizationId: string, option: ExecutionOption): Promise<void> {
  const found = option.kind === 'drill'
    ? await client.query(
      `select 1 from pilot.drill_library d
         join pilot.drill_scale_levels s on s.organization_id = d.organization_id and s.drill_id = d.drill_id
       where d.organization_id = $1 and d.lineage_id = $2 and d.version = $3 and s.scale_level = $4`,
      [organizationId, option.lineage_id, option.version, option.demand_level],
    )
    : await client.query(
      'select 1 from pilot.workout_templates where organization_id = $1 and lineage_id = $2 and version = $3',
      [organizationId, option.lineage_id, option.version],
    );
  if (found.rows.length === 0) {
    throw new ValidationError("That option is not in this gym's library.", 'INTERVENTION_OPTION_NOT_IN_LIBRARY');
  }
}

/** The gym's today on the database's clock (as gapStartDay.ts judges a day). Read as milliseconds, not as a
 * timestamp: the driver cannot read one printed under any DateStyle but ISO, and would give no day. */
async function gymToday(client: PoolClient): Promise<string> {
  const { rows } = await client.query<{ ms: number }>('select (extract(epoch from clock_timestamp()) * 1000)::float8 as ms');
  return gymDayIso(new Date(rows[0].ms))!;
}

/** The days as sent, in day order, refused if any is after the gym's today. */
function daysInOrder(days: readonly string[], today: string): string[] {
  if (days.some((day) => day > today)) {
    throw new ValidationError('A session day is after today.', 'INTERVENTION_SESSION_DAY_IN_FUTURE');
  }
  return [...days].sort();
}

/** Whether every stored day is still in the list, as many times as it is stored. */
function keepsEveryDay(days: readonly string[], stored: readonly string[]): boolean {
  const left = new Map<string, number>();
  for (const day of days) left.set(day, (left.get(day) ?? 0) + 1);
  return stored.every((day) => {
    const count = left.get(day) ?? 0;
    left.set(day, count - 1);
    return count > 0;
  });
}

/** What recordExecutionDelivery answers: the record as it now stands, and whether this request changed it. */
export interface DeliveryRecorded {
  item: InterventionExecutionRow;
  unchanged: boolean;
}

/** Records which option work in progress was and the days it was delivered on (slice 9; design 7.2).
 * The request names the athlete, whom the route has checked the caller may reach, and the version its
 * screen showed: another athlete's record is not found, and a record that has moved is refused before
 * anything is compared. The option is written once, with the gym's today as its recorded day; the same
 * option again writes nothing, and changing it is a correction's to do. The days come as they now
 * stand: every day already recorded must still be in the list, as many times (two sessions on one day
 * are two), and dropping one is a correction's to do too. Kept in day order. Closed work is corrected. */
export async function recordExecutionDelivery(input: ExecutionDeliveryInput & {
  organizationId: string;
  athleteId: string;
  executionId: string;
  expectedRowVersion: string;
}): Promise<DeliveryRecorded | null> {
  const unchanged = await explainingInterval(() => withTransaction(async (client) => {
    await holdSessionOf(client, input.organizationId, input.executionId, input.athleteId);
    const current = (await client.query<ExecutionRowVersion>(
      `${ROW_VERSION_SQL} and athlete_id = $3 for update`,
      [input.organizationId, input.executionId, input.athleteId],
    )).rows[0];
    if (!current) return null;
    if (current.row_version !== input.expectedRowVersion || current.status === 'superseded') throw recordChanged();
    if (current.status !== 'in_progress') {
      throw new ConflictError('This work is closed. Record its option or session days with a correction.', 'INTERVENTION_EXECUTION_CLOSED');
    }
    const today = await gymToday(client);
    const option = input.option ?? null;
    if (option && current.option && !sameOption(option, current.option)) {
      throw new ConflictError(
        `This work is recorded as ${describeOption(current.option)}. Change it with a correction.`,
        'INTERVENTION_EXECUTION_OPTION_RECORDED',
      );
    }
    const newOption = option !== null && current.option === null ? option : null;
    if (newOption) await refuseOptionNotInLibrary(client, input.organizationId, newOption);
    const stored = current.delivered_session_days ?? [];
    const days = input.deliveredSessionDays ? daysInOrder(input.deliveredSessionDays, today) : null;
    if (days && !keepsEveryDay(days, stored)) {
      throw new ValidationError(
        'A session day already recorded is missing from the list. Remove a day with a correction.',
        'INTERVENTION_SESSION_DAY_DROPPED',
      );
    }
    const newDays = days && days.length > stored.length ? days : null;
    if (!newOption && !newDays) return true;
    if (newDays && current.adherence === 'not_delivered') throw new ValidationError(NOT_DELIVERED_WITH_DAYS);
    await client.query(
      `update pilot.intervention_executions set
         option_kind = coalesce($3, option_kind), option_lineage_id = coalesce($4, option_lineage_id),
         option_version = coalesce($5, option_version),
         option_demand_level = case when $3::text is null then option_demand_level else $6 end,
         option_recorded_on = case when $3::text is null then option_recorded_on else $7::date end,
         delivered_session_days = coalesce($8::date[], delivered_session_days), updated_at = now()
       where organization_id = $1 and execution_id = $2`,
      [
        input.organizationId, input.executionId, newOption?.kind ?? null, newOption?.lineage_id ?? null,
        newOption?.version ?? null, newOption?.demand_level ?? null, newOption ? today : null, newDays,
      ],
    );
    return false;
  }));
  if (unchanged === null) return null;
  const item = await getExecution(input.organizationId, input.executionId);
  return item && { item, unchanged };
}

/** What a correction copies as it stands: the option, its recorded day and the session days. Named only
 * on a database that has them (ROW_VERSION_SQL's has_delivery), so a correction works on one that does not. */
const DELIVERY_COLUMNS = `option_kind, option_lineage_id, option_version, option_demand_level,
          option_recorded_on, delivered_session_days`;

/** Correction is supersession: a NEW version row with a stated reason; the
 * original keeps its values forever and is stamped superseded. Actual
 * facts are re-stated; identity, links, and the planned snapshot are
 * carried from the original untouched, and the evidence links and outcome
 * reviews attached to the original move to the new version with it. */
export async function correctExecution(input: ExecutionFactsInput & ExpectedVersion & ExecutionDeliveryInput & {
  organizationId: string;
  executionId: string;
  correctionReason: string;
  outcome?: 'in_progress' | 'completed' | 'stopped';
  stopChangeReason?: string;
  actualEnd?: string | null;
  correctedByAccountId: string;
}): Promise<InterventionExecutionRow | null> {
  // A correction that names the option or the days is made against the version the screen showed.
  const namesDelivery = input.option !== undefined || input.deliveredSessionDays !== undefined;
  if (namesDelivery && !input.expectedRowVersion) {
    throw new ValidationError('A correction of the option or the session days needs expected_row_version.');
  }
  const seen = await queryOne<ExecutionRowVersion>(ROW_VERSION_SQL, [input.organizationId, input.executionId]);
  if (!seen) return null;
  if (seen.status === 'superseded') throw recordChanged();

  const newId = randomUUID();

  // ONE TRANSACTION, AND THE FLIP CARRIES THE STATE IT READ.
  //
  // Three statements build a correction -- insert the successor born
  // 'superseded' (so the one-current-record unique index is never contended),
  // stamp the original, then give the successor the lineage's final status.
  // On autocommit the old comment's claim ("a crash between steps never
  // leaves two current records") was true and beside the point: what a
  // failure after the second statement leaves is ZERO current records. Both
  // rows read 'superseded', listExecutions filters exactly that out, and the
  // execution -- the record of what a child was actually put through --
  // disappears from every current view while its rows sit in the table.
  //
  // The same gap opens without any crash: two corrections of one execution
  // both read `current` as non-superseded, both insert, and both then flipped
  // the original because that UPDATE named no state. One raise wins the
  // unique index and the other 500s on a 23505, leaving its successor
  // stranded as a version nothing can raise or remove.
  //
  // The transaction makes the three all-or-nothing, and `and status <>
  // 'superseded'` on the stamp is the compare-and-set that settles the race
  // in the database: the loser matches zero rows and rolls its own insert
  // back.
  //
  // THE RECORD IS HELD BEFORE IT IS COPIED (lane L2; N3-02 finding R1-6).
  //
  // The stamp settled correction against correction and nothing else. A
  // close-out is a plain UPDATE of the same row: one that committed after
  // this function read the record, or between the copy below and the stamp,
  // was answered 200 and then lost -- the successor was built from the record
  // as it stood before the close and raised to the stale status, and the
  // closed original was stamped superseded, out of every current view.
  //
  // So the first statement on this record takes its row lock, and the transaction goes on
  // only if the row is still the version this request read. From there every
  // other writer of this record waits: a close-out or a recorded fact
  // re-reads its `status = 'in_progress'` when the lock is released and
  // matches nothing; an evidence link and an outcome review take their own
  // lock on this row (interventionEvidence.ts) and find it superseded. Each
  // is told the record changed. If the row moved first, this correction is
  // the one told, and nothing of it is written.
  //
  // Lock order, for whoever adds a writer: the session's row, then this row, then the athlete
  // row (the successor's foreign key). The retention purge
  // (scripts/pilot-cleanup-deleted-data.mjs) takes the athlete first and
  // cascades here; it only runs on athletes the routes no longer admit.
  const corrected = await explainingInterval(() => withTransaction(async (client) => {
    await holdSessionOf(client, input.organizationId, input.executionId);
    const held = await client.query<ExecutionRowVersion>(
      `${ROW_VERSION_SQL} for update`,
      [input.organizationId, input.executionId],
    );
    const current = held.rows[0];
    // The version the coach's screen was showing, when it said; otherwise the
    // version this request read a moment ago.
    const expected = input.expectedRowVersion ?? seen.row_version;
    if (!current || current.row_version !== expected) throw recordChanged();
    const finalStatus = input.outcome ?? current.status;
    // Reopened work has no end (cleared below), so the old one is not carried to be checked against a new start.
    const reopening = finalStatus === 'in_progress' && current.status !== 'in_progress';
    // Read under the lock, so carried as it stands. Named only when there is one.
    const setting = input.trainedTaskContextKey === undefined
      ? current.trained_task_context_key ?? null
      : input.trainedTaskContextKey;
    // Carried as they stand, read under the lock, unless this correction names them: the new version
    // keeps which option the work was and every delivered session (slice 9). Named, null clears; the
    // option clears as one. A new or changed option is checked against the library and recorded on the
    // gym's today; the same option restated keeps its day. Work corrected to not delivered while it
    // holds days is refused here, and by the table's check behind it (explainingInterval), never fitted.
    const today = namesDelivery ? await gymToday(client) : null;
    const option = input.option === undefined ? current.option : input.option;
    const keepsOption = input.option === undefined || sameOption(input.option, current.option);
    if (option && !keepsOption) await refuseOptionNotInLibrary(client, input.organizationId, option);
    const days = input.deliveredSessionDays === undefined
      ? current.delivered_session_days
      : input.deliveredSessionDays?.length ? daysInOrder(input.deliveredSessionDays, today!) : null;
    if ((input.adherence ?? current.adherence) === 'not_delivered' && (days?.length ?? 0) > 0) {
      throw new ValidationError(NOT_DELIVERED_WITH_DAYS);
    }
    // Parameters after the statement's sixteen, in the order they are put.
    const extra: unknown[] = [];
    const put = (value: unknown, cast: string): string => `$${16 + extra.push(value)}::${cast}`;
    const settingValue = setting === null ? '' : `, ${put(setting, 'text')}`;
    const named = !namesDelivery ? DELIVERY_COLUMNS : [
      put(option?.kind ?? null, 'text'), put(option?.lineage_id ?? null, 'text'), put(option?.version ?? null, 'integer'),
      put(option?.demand_level ?? null, 'text'),
      put(option === null ? null : keepsOption ? current.option_recorded_on : today, 'date'), put(days, 'date[]'),
    ].join(', ');
    const delivery = namesDelivery || current.has_delivery;

    await client.query(
      `insert into pilot.intervention_executions
         (organization_id, execution_id, lineage_id, version, supersedes_execution_id,
          athlete_id, decision_id, protocol_id, protocol_version, session_run_id,
          recorded_by_account_id, planned_start, actual_start, actual_end, status,
          planned_exposure, planned_task_context, actual_exposure, trained_context,
          task_constraint, partner_context, adherence, deviations, deviation_reason,
          stop_change_reason, notes, correction_reason${setting === null ? '' : ', trained_task_context_key'}${delivery ? `, ${DELIVERY_COLUMNS}` : ''})
       select organization_id, $3, lineage_id, version + 1, execution_id,
              athlete_id, decision_id, protocol_id, protocol_version, session_run_id,
              $4, planned_start, coalesce($5, actual_start), coalesce($6, ${reopening ? 'null::timestamptz' : 'actual_end'}), 'superseded',
              planned_exposure, planned_task_context,
              coalesce($7::jsonb, actual_exposure), coalesce($8, trained_context),
              coalesce($9, task_constraint), coalesce($10, partner_context),
              coalesce($11, adherence), coalesce($12, deviations), coalesce($13, deviation_reason),
              coalesce($14, stop_change_reason), coalesce($15, notes), $16${settingValue}${delivery ? `, ${named}` : ''}
       from pilot.intervention_executions
       where organization_id = $1 and execution_id = $2
       returning execution_id`,
      [
        input.organizationId,
        input.executionId,
        newId,
        input.correctedByAccountId,
        input.actualStart ?? null,
        input.actualEnd ?? null,
        input.actualExposure === undefined ? null : JSON.stringify(input.actualExposure),
        input.trainedContext ?? null,
        input.taskConstraint ?? null,
        input.partnerContext ?? null,
        input.adherence ?? null,
        input.deviations ?? null,
        input.deviationReason ?? null,
        input.stopChangeReason ?? null,
        input.notes ?? null,
        input.correctionReason,
        ...extra,
      ],
    );

    // A backstop now: under the lock and the version check above, this stamp
    // cannot miss.
    const stamped = await client.query<{ execution_id: string }>(
      `update pilot.intervention_executions set status = 'superseded', updated_at = now()
       where organization_id = $1 and execution_id = $2 and status <> 'superseded'
       returning execution_id`,
      [input.organizationId, input.executionId],
    );
    if (stamped.rows.length === 0) throw recordChanged();

    // THE EVIDENCE AND THE REVIEW FOLLOW THE RECORD.
    //
    // Evidence links and outcome reviews are keyed on execution_id, and a
    // correction mints a new one. Left where they were, they hang off a
    // superseded row that no current read lists: the review screen shows the
    // corrected execution with no evidence and no verdict, and linkEvidence
    // refuses a superseded execution, so nothing can be re-attached either.
    // Fixing a typo would cost the coach the record of what the work showed.
    //
    // So they are re-pointed at the new version here, inside the same
    // transaction as the supersession: every row, removed links and
    // superseded verdicts included, because the history of the evidence is
    // part of the record too. The new version has no rows of its own yet, so
    // neither one-per-execution index can be contended. Nothing is rewritten
    // but the pointer -- who linked it, when it was last touched, and why it
    // was removed all stay, which is why updated_at is not in these SETs.
    //
    // Both tables come from the intervention-evidence migration, which lands
    // after this module's own. A database with executions but without it
    // cannot correct one; every pg schema that runs this function applies it.
    await client.query(
      `update pilot.intervention_evidence_links set execution_id = $3
       where organization_id = $1 and execution_id = $2`,
      [input.organizationId, input.executionId, newId],
    );
    await client.query(
      `update pilot.intervention_outcome_reviews set execution_id = $3
       where organization_id = $1 and execution_id = $2`,
      [input.organizationId, input.executionId, newId],
    );

    // A VERDICT STANDS ON FINISHED WORK, so reopening retires it (Jason,
    // 2026-10-12: "6B"; issue #1481, replacing the refusal PR #1472 added). A
    // correction from closed back to in progress stamps the verdict just
    // carried across `superseded` -- the same stamp reviewOutcome gives a
    // verdict a re-review replaces: kept, dated by updated_at, still
    // attributed to its reviewer, never deleted. It is told apart from a
    // replaced verdict because no later review names it in supersedes_review_id
    // (listRetiredReviews). Evidence links stay on the record (moved above).
    // When the work is closed again the coach reviews it afresh and that
    // review is the one active verdict. Asked here, after the move and inside
    // the transaction, so it retires exactly the reviews this correction owns.
    if (reopening) {
      await client.query(
        `update pilot.intervention_outcome_reviews set status = 'superseded', updated_at = now()
         where organization_id = $1 and execution_id = $2 and status = 'active'`,
        [input.organizationId, newId],
      );
      // Unfinished work has no end time. The successor copied the closed
      // record's actual_end, and closeExecution keeps an existing one, so left
      // here it would stand as the end of the work when it is closed again
      // (Codex P2 on #1507). Cleared unless this correction names one itself.
      if (input.actualEnd === undefined || input.actualEnd === null) {
        await client.query(
          `update pilot.intervention_executions set actual_end = null
           where organization_id = $1 and execution_id = $2`,
          [input.organizationId, newId],
        );
      }
    }

    await client.query(
      `update pilot.intervention_executions set status = $3, updated_at = now()
       where organization_id = $1 and execution_id = $2 returning execution_id`,
      [input.organizationId, newId, finalStatus],
    );

    return newId;
  }));

  return getExecution(input.organizationId, corrected);
}
