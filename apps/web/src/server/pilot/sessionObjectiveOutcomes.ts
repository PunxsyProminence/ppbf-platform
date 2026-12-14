import { hasBlockWriteMembership } from './athleteDevelopmentBlocks';
import { query, queryOne } from './db';
import { ForbiddenError, ValidationError } from './errors';
import { STAFF_NOTE_MAX } from './sessionStaffNotes';
import { sessionRunNight } from './sessionRunNight';

// What a delivered session did for an objective it addressed, in the coach's
// words (lane OUTCOME-1, CAP-D-012; plan docs/current/OUTCOME1_PLAN.md).
//
// THE COACH STATES IT. An outcome is one of four words the coach picks (met,
// partly met, not met, not judged) and an optional note. Nothing here suggests,
// defaults, counts or derives one: no score, no tally per objective, no "2 of 3
// met". An outcome never moves the objective's own status.
//
// IT SITS BESIDE THE OBJECTIVE LINK AND DOES NOT CHANGE IT. An outcome may be
// recorded only while the link (run, objective) stands on the block the caller
// cleared, and it is read only while that link stands (OVERWATCH on #2504,
// question 1: A). Unlinking leaves the rows in the table; linking again brings
// them back. "Addressed" stays the link's meaning (sessionObjectiveLinks.ts).
//
// APPEND-ONLY. A changed mind is a new dated row (036a section 5, D1). There is
// no update and no delete here, and the table's guard refuses both by hand.
//
// AUTHORIZATION LIVES ON THE BLOCK, exactly as in sessionObjectiveLinks.ts: the
// caller clears the block through getDevelopmentBlock and passes its id, and
// every statement here re-checks that id in SQL. The write floor
// (hasBlockWriteMembership) is checked here, first, before any existence read.
//
// STAFF ONLY. A coach's own session note is staff only (OD-2026-10-10-003
// ruling 3). This module's one caller is the staff route
// app/api/pilot/coach/session-objective-outcomes/route.ts.

export const SESSION_OBJECTIVE_OUTCOMES = ['met', 'partly_met', 'not_met', 'not_judged'] as const;
export type SessionObjectiveOutcome = (typeof SESSION_OBJECTIVE_OUTCOMES)[number];

/** The note cap: the session staff note's (and the table's check). */
export const OUTCOME_NOTE_MAX = STAFF_NOTE_MAX;

export interface SessionObjectiveOutcomeRow {
  outcome_id: string;
  run_id: string;
  objective_id: string;
  block_id: string;
  outcome: SessionObjectiveOutcome;
  note: string;
  recorded_by_account_id: string | null;
  recorded_at: string;
}

/** An outcome as the block read returns it, with the session it is about. */
export interface BlockOutcomeRow extends SessionObjectiveOutcomeRow {
  script_name: string;
  delivered_on: string;
}

/* The guard's refusals (infra/azure/pilot_slice_postgres_session_objective_outcomes_migration.sql).
   The statement below already asks for the link and the settled run, so the
   guard raises these only when something changed between the read and the
   write inside the one statement, or when the writer's account is inactive or
   deleted (the guard asks that; hasBlockWriteMembership does not). */
const GUARD_HIDDEN = new Set(['pilot_srun_obj_outcomes_needs_link', 'pilot_srun_obj_outcomes_run_settled']);
const GUARD_WRITER = 'pilot_srun_obj_outcomes_writer_of_gym';

function notAWriter(): ForbiddenError {
  return new ForbiddenError(
    'This account holds no active membership in this organization that may write here.',
    'SESSION_OBJECTIVE_OUTCOME_NOT_A_WRITER',
  );
}

/** Refuses anything but the four words and a note within the cap. */
export function parseOutcomeInput(outcome: unknown, note: unknown): { outcome: SessionObjectiveOutcome; note: string } {
  if (typeof outcome !== 'string' || !(SESSION_OBJECTIVE_OUTCOMES as readonly string[]).includes(outcome)) {
    throw new ValidationError(
      'outcome must be one of met, partly_met, not_met or not_judged.',
      'SESSION_OBJECTIVE_OUTCOME_INVALID',
    );
  }
  if (note !== undefined && note !== null && typeof note !== 'string') {
    throw new ValidationError('note must be text.', 'SESSION_OBJECTIVE_OUTCOME_INVALID');
  }
  const text = typeof note === 'string' ? note.trim() : '';
  // Counted as the database counts it (char_length: code points), not UTF-16 units.
  if (Array.from(text).length > OUTCOME_NOTE_MAX) {
    throw new ValidationError(
      `The note must be ${OUTCOME_NOTE_MAX} characters or fewer.`,
      'SESSION_OBJECTIVE_OUTCOME_INVALID',
    );
  }
  return { outcome: outcome as SessionObjectiveOutcome, note: text };
}

/**
 * Records what a session did for an objective it addressed. Every call is a new
 * row: a second outcome on the same pair stands beside the first.
 *
 * Returns null -- a hidden not-found -- when the objective link (run,
 * objective) does not stand on the block the caller cleared, or the run is not
 * settled (it is live, or it is not in this organization). None of these can
 * be told apart, so none says which ids exist.
 */
export async function recordSessionObjectiveOutcome(input: {
  organizationId: string;
  runId: string;
  objectiveId: string;
  /** The block the CALLER cleared through getDevelopmentBlock. */
  blockId: string;
  outcome: unknown;
  note?: unknown;
  recordedByAccountId: string;
}): Promise<SessionObjectiveOutcomeRow | null> {
  /* Checked FIRST, before any existence read, so a caller with no standing in
     this gym learns nothing about which run, block or objective ids are real. */
  if (!(await hasBlockWriteMembership(input.recordedByAccountId, input.organizationId))) {
    throw notAWriter();
  }
  const { outcome, note } = parseOutcomeInput(input.outcome, input.note);

  /* One statement: the link stands on the cleared block AND the run is
     settled, or nothing is inserted. block_id is the link's own, which the
     link's key ties to the objective's block. */
  try {
    return await queryOne<SessionObjectiveOutcomeRow>(
      `insert into pilot.session_run_objective_outcomes
         (organization_id, run_id, objective_id, block_id, outcome, note, recorded_by_account_id)
       select l.organization_id, l.run_id, l.objective_id, l.block_id, $5, $6, $7
       from pilot.session_run_block_objective_links l
       join pilot.session_script_runs r
         on r.organization_id = l.organization_id and r.run_id = l.run_id
       where l.organization_id = $1 and l.run_id = $2 and l.objective_id = $3 and l.block_id = $4
         and (r.run_state is null or r.run_state in ('completed', 'abandoned'))
       returning outcome_id, run_id, objective_id, block_id, outcome, note,
                 recorded_by_account_id, recorded_at`,
      [input.organizationId, input.runId, input.objectiveId, input.blockId, outcome, note, input.recordedByAccountId],
    );
  } catch (error) {
    const constraint = (error as { constraint?: unknown } | null)?.constraint;
    if (typeof constraint === 'string') {
      if (constraint === GUARD_WRITER) throw notAWriter();
      if (GUARD_HIDDEN.has(constraint)) return null;
    }
    throw error;
  }
}

/**
 * Every outcome under one block whose objective link still stands, newest
 * first within each (session, objective), with the session's name and day.
 *
 * Returned flat. Which row is "the current outcome" and which are "earlier
 * entries" is the screen's to show; nothing here counts or summarizes them.
 */
export async function listOutcomesForBlock(
  organizationId: string,
  blockId: string,
): Promise<BlockOutcomeRow[]> {
  return query<BlockOutcomeRow>(
    `select o.outcome_id,
            o.run_id,
            o.objective_id,
            o.block_id,
            o.outcome,
            o.note,
            o.recorded_by_account_id,
            o.recorded_at,
            coalesce(s.name, 'Plain session') as script_name,
            ${sessionRunNight('r')}::text as delivered_on
     from pilot.session_run_objective_outcomes o
     -- read only while the link stands (OVERWATCH on #2504, question 1: A)
     join pilot.session_run_block_objective_links l
       on l.organization_id = o.organization_id and l.run_id = o.run_id
      and l.objective_id = o.objective_id and l.block_id = o.block_id
     join pilot.session_script_runs r
       on r.organization_id = o.organization_id and r.run_id = o.run_id
     -- left: a plain session (issue #1523) has no script and reads as "Plain session"
     left join pilot.session_scripts s
       on s.organization_id = r.organization_id and s.script_id = r.script_id
     where o.organization_id = $1 and o.block_id = $2
     order by ${sessionRunNight('r')} desc, r.created_at desc, o.run_id, o.objective_id,
              o.recorded_at desc, o.outcome_id`,
    [organizationId, blockId],
  );
}
