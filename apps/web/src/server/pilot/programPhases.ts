import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import { formatCalendarDay } from '@/lib/calendarDay';
import { gymDayIso } from '@/src/lib/gymTime';

import { query, queryOne, withTransaction } from './db';
import { ConflictError, ValidationError } from './errors';
import { resolveProgramName } from './programs';

// Program phases (register module 129): which block a program is in,
// declared by a human. Starting a new phase closes the previous one on
// the day before the new one begins -- history stays intact, so a session
// recorded in March still reads as having happened during March's phase.
// The new one may begin in the future: the previous one then stays current
// until that day. Current, upcoming and closed are read from the dates on
// the gym day, never stored.
//
// Nothing here computes a phase, recommends one, or touches an athlete
// record. A phase is program-level context and nothing else.

export interface ProgramPhaseRow {
  organization_id: string;
  phase_id: string;
  program_name: string;
  phase_name: string;
  focus: string;
  started_on: string;
  ended_on: string | null;
  notes: string;
  created_by_account_id: string;
  created_at: string;
}

export type ProgramPhaseState = 'current' | 'upcoming' | 'closed';

export type DatedProgramPhase = ProgramPhaseRow & { state: ProgramPhaseState };

const STATE_ORDER: Record<ProgramPhaseState, number> = { current: 0, upcoming: 1, closed: 2 };

const gymToday = (): string => gymDayIso(new Date()) as string;

/** Writers of one program's timeline take turns, so each reads what the last one left. */
const PROGRAM_LOCK = 'pg_advisory_xact_lock(hashtext(organization_id || \':\' || lower(btrim(program_name))))';

async function lockProgramOfPhase(client: PoolClient, organizationId: string, phaseId: string): Promise<void> {
  await client.query(
    `select ${PROGRAM_LOCK} from pilot.program_phases where organization_id = $1 and phase_id = $2`,
    [organizationId, phaseId],
  );
}

/** A phase's first and last days both count as days it is current. */
function dated(row: ProgramPhaseRow, today: string): DatedProgramPhase {
  if (row.started_on > today) return { ...row, state: 'upcoming' };
  return { ...row, state: row.ended_on === null || row.ended_on >= today ? 'current' : 'closed' };
}

const FIELDS = `organization_id, phase_id, program_name, phase_name, focus,
  started_on::text as started_on, ended_on::text as ended_on, notes,
  created_by_account_id, created_at`;

/** Current phases first, then upcoming, then history; newest first within each. */
export async function listPhases(organizationId: string, programName?: string): Promise<DatedProgramPhase[]> {
  const rows = await query<ProgramPhaseRow>(
    `select ${FIELDS} from pilot.program_phases
     where organization_id = $1 and ($2::text is null or program_name = $2)
     order by started_on desc`,
    [organizationId, programName ?? null],
  );
  const today = gymToday();
  // sort() is stable, so the newest-first order holds inside each state.
  return rows.map((row) => dated(row, today)).sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
}

export async function getPhase(organizationId: string, phaseId: string): Promise<DatedProgramPhase | null> {
  const row = await queryOne<ProgramPhaseRow>(
    `select ${FIELDS} from pilot.program_phases
     where organization_id = $1 and phase_id = $2`,
    [organizationId, phaseId],
  );
  return row ? dated(row, gymToday()) : null;
}

/** Starts a phase, ending the one it replaces the day before this one
 * begins -- a day that is still ahead when this one starts in the future.
 * Returns null when the requested start is not after the start of every
 * current, upcoming or open phase of the program -- phases are a timeline,
 * and a new block cannot begin before the one it replaces. */
export async function startPhase(input: {
  organizationId: string;
  programName: string;
  phaseName: string;
  focus?: string;
  startedOn: string;
  notes?: string;
  createdByAccountId: string;
}): Promise<DatedProgramPhase | null> {
  // Names come from the gym's program list; an unknown one is refused.
  const programName = await resolveProgramName(input.organizationId, input.programName, { refuseArchived: false });
  // One transaction: the phases being replaced never change without the new one.
  const phaseId = randomUUID();
  const started = await withTransaction(async (client) => {
    await client.query(
      `select pg_advisory_xact_lock(hashtext($1::text || ':' || lower(btrim($2::text))))`,
      [input.organizationId, programName],
    );
    // Older rows may hold a variant spelling ('junior boxing'), so this matches
    // on the catalog's own key. A phase with a future end date is still running.
    const { rows: livePhases } = await client.query<{ phase_id: string; started_on: string; ended_on: string | null }>(
      `select phase_id, started_on::text as started_on, ended_on::text as ended_on from pilot.program_phases
       where organization_id = $1 and lower(btrim(program_name)) = lower(btrim($2))
         and (ended_on is null or ended_on >= $3::date)`,
      [input.organizationId, programName, gymToday()],
    );

    if (livePhases.some((live) => input.startedOn <= live.started_on)) return false;
    // Only those still running on the new start day are replaced by it.
    const replaced = livePhases.filter((live) => live.ended_on === null || live.ended_on >= input.startedOn);
    for (const open of replaced) {
      await client.query(
        `update pilot.program_phases
         set ended_on = ($3::date - 1), updated_at = now()
         where organization_id = $1 and phase_id = $2`,
        [input.organizationId, open.phase_id, input.startedOn],
      );
    }

    await client.query(
      `insert into pilot.program_phases
         (organization_id, phase_id, program_name, phase_name, focus, started_on, notes, created_by_account_id)
       values ($1, $2, $3, $4, $5, $6::date, $7, $8)`,
      [
        input.organizationId,
        phaseId,
        programName,
        input.phaseName,
        input.focus ?? '',
        input.startedOn,
        input.notes ?? '',
        input.createdByAccountId,
      ],
    );
    return true;
  });

  return started ? getPhase(input.organizationId, phaseId) : null;
}

/** Gives a phase its last day without starting another -- a program between
 * blocks is an honest state, not a gap to paper over. The day may be ahead, and
 * may be moved until it has passed: the gym's wear follows it (src/shared/gymWear.ts).
 * Never into the phase that comes after. `record` writes the audit
 * on the same transaction: cancelPhase reads the end date back from it.
 * `wasEndedOn` is the last day the asker was shown: if the stored one is
 * another, nothing is written, so nobody's day is replaced unseen. A day
 * that is stored already is answered as it stands. */
export async function endPhase(input: {
  organizationId: string;
  phaseId: string;
  endedOn: string;
  wasEndedOn: string | null;
  record: (client: PoolClient, ended: ProgramPhaseRow) => Promise<void>;
}): Promise<DatedProgramPhase | null> {
  return withTransaction(async (client) => {
    await lockProgramOfPhase(client, input.organizationId, input.phaseId);
    const { rows: [stored] } = await client.query<ProgramPhaseRow>(
      `select ${FIELDS} from pilot.program_phases
       where organization_id = $1 and phase_id = $2 and (ended_on is null or ended_on >= $3::date)`,
      [input.organizationId, input.phaseId, gymToday()],
    );
    if (!stored) return null;
    if (stored.ended_on === input.endedOn) return dated(stored, gymToday());
    if (stored.ended_on !== input.wasEndedOn) {
      const now = stored.ended_on === null ? 'taken away' : `changed to ${formatCalendarDay(stored.ended_on)}`;
      throw new ConflictError(`The last day of this phase was ${now} since this page was loaded. Look at it before you change it.`);
    }
    const { rows: after } = await client.query<{ started_on: string }>(
      `select min(later.started_on)::text as started_on
       from pilot.program_phases later
       join pilot.program_phases one on one.organization_id = later.organization_id
         and lower(btrim(one.program_name)) = lower(btrim(later.program_name)) and later.started_on > one.started_on
       where one.organization_id = $1 and one.phase_id = $2 and (one.ended_on is null or one.ended_on >= $3::date)`,
      [input.organizationId, input.phaseId, gymToday()],
    );
    const next = after[0]?.started_on;
    if (next && input.endedOn >= next) {
      throw new ValidationError(`The next phase of this program starts on ${formatCalendarDay(next)}. Pick an earlier last day.`);
    }
    const { rows } = await client.query<ProgramPhaseRow>(
      `update pilot.program_phases
       set ended_on = $3::date, updated_at = now()
       where organization_id = $1 and phase_id = $2 and (ended_on is null or ended_on >= $4::date)
         and $3::date >= started_on
       returning ${FIELDS}`,
      [input.organizationId, input.phaseId, input.endedOn, gymToday()],
    );
    if (!rows[0]) return null;
    await input.record(client, rows[0]);
    return dated(rows[0], gymToday());
  });
}

export interface CancelledPhase {
  cancelled: ProgramPhaseRow;
  reopenedPhaseId: string | null;
  reopenedEndedOn: string | null;
}

/** Withdraws a phase that has not started: its row is removed, and the phase
 * it was going to replace runs on as before the queue. That means the end date
 * someone recorded for it with "Set the last day" (read from the audit trail), or
 * none, and never past a later queued phase. `record` writes the audit on the
 * same transaction, so a row is never removed unrecorded. Refused from the
 * start day on. Returns null when there is no such phase. */
export async function cancelPhase(input: {
  organizationId: string;
  phaseId: string;
  record: (client: PoolClient, result: CancelledPhase) => Promise<void>;
}): Promise<CancelledPhase | null> {
  return withTransaction(async (client) => {
    await lockProgramOfPhase(client, input.organizationId, input.phaseId);
    const found = await client.query<ProgramPhaseRow>(
      `select ${FIELDS} from pilot.program_phases
       where organization_id = $1 and phase_id = $2 for update`,
      [input.organizationId, input.phaseId],
    );
    const cancelled = found.rows[0];
    if (!cancelled) return null;
    if (cancelled.started_on <= gymToday()) {
      throw new ValidationError('Only a phase that has not started can be cancelled.');
    }

    // Removed first: an open row must be gone before another can be reopened.
    await client.query(
      `delete from pilot.program_phases where organization_id = $1 and phase_id = $2`,
      [input.organizationId, input.phaseId],
    );
    const replaced = await client.query<{ phase_id: string }>(
      `select phase_id from pilot.program_phases
       where organization_id = $1 and lower(btrim(program_name)) = lower(btrim($2))
         and started_on < $3::date and ended_on = $3::date - 1
       order by started_on desc limit 1`,
      [input.organizationId, cancelled.program_name, cancelled.started_on],
    );
    const result: CancelledPhase = { cancelled, reopenedPhaseId: null, reopenedEndedOn: null };
    const phaseId = replaced.rows[0]?.phase_id;
    if (phaseId) {
      const recorded = await client.query<{ ended_on: string }>(
        `select details->>'ended_on' as ended_on from pilot.audit_events
         where organization_id = $1 and entity_type = 'program_phase' and entity_id = $2
           and details->>'action' = 'end_phase'
         order by audit_id desc limit 1`,
        [input.organizationId, phaseId],
      );
      // least() skips nulls: no recorded end and nothing later leaves it open.
      const reopened = await client.query<{ ended_on: string | null }>(
        `update pilot.program_phases
         set ended_on = least($4::date, (
               select min(later.started_on) - 1 from pilot.program_phases later
               where later.organization_id = $1
                 and lower(btrim(later.program_name)) = lower(btrim($2))
                 and later.started_on > $3::date
             )),
             updated_at = now()
         where organization_id = $1 and phase_id = $5
         returning ended_on::text as ended_on`,
        [input.organizationId, cancelled.program_name, cancelled.started_on,
          recorded.rows[0]?.ended_on ?? null, phaseId],
      );
      result.reopenedPhaseId = phaseId;
      result.reopenedEndedOn = reopened.rows[0].ended_on;
    }
    await input.record(client, result);
    return result;
  });
}
