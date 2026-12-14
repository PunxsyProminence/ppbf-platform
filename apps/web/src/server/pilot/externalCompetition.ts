import { randomUUID } from 'node:crypto';

import type { PoolClient, QueryResultRow } from 'pg';

import {
  BOARD_MINIMUM_COHORT_SIZE,
  boardCountMetric,
  safeCount,
  type BoardCountMetric,
} from './boardSummary';
import { query, queryOne, withTransaction } from './db';
import { ConflictError, ValidationError } from './errors';

/** On the caller's transaction when given (the entry path's, under its safety lock), else the pool. */
async function rowsOn<T extends QueryResultRow>(client: PoolClient | undefined, text: string, params: unknown[]): Promise<T[]> {
  return client ? (await client.query<T>(text, params)).rows : query<T>(text, params);
}

// External competition minimal skeleton (owner decision 2026-08-15: build
// both competition skeletons deliberately skeletal). A competition someone
// else runs, and entries linking athletes to it. Nothing else: no federation
// integration, result sync, brackets, travel, or compliance checklists until
// real competitions define them.
//
// Safeguarding boundary inherited from the migration: entry rows hold the
// athlete LINK only. Reads that need a name join through pilot.athletes
// inside the same organization; nothing about a child is copied here.

// Staff read; admin write. platform_owner is deliberately absent from the
// read set: the entries read joins athlete names, and access.ts refuses
// Omega every athlete-scoped record, so the whole surface keeps one
// consistent audience rather than a per-route exception.
export const COMPETITION_READ_ROLES = ['coach', 'organization_admin', 'admin'] as const;
export const COMPETITION_WRITE_ROLES = ['organization_admin', 'admin'] as const;

export type CompetitionStatus = 'planned' | 'completed' | 'cancelled';
export type CompetitionEntryStatus = 'entered' | 'withdrawn';
export type CompetitionEntryResult = 'won' | 'lost' | 'draw' | 'no_contest';

export const COMPETITION_STATUSES: readonly CompetitionStatus[] = ['planned', 'completed', 'cancelled'];

// Per-entry results (owner decision 2026-08-16). A loss REQUIRES a lesson
// note -- the database refuses an unexamined loss, and so does this module.
export const COMPETITION_ENTRY_RESULTS: readonly CompetitionEntryResult[] = ['won', 'lost', 'draw', 'no_contest'];

// Forward progress plus reopening: a competition settled too early can
// come back to planned.
const COMPETITION_TRANSITIONS: Record<CompetitionStatus, readonly CompetitionStatus[]> = {
  planned: ['completed', 'cancelled'],
  completed: ['planned'],
  cancelled: ['planned'],
};

export interface CompetitionRow {
  organization_id: string;
  competition_id: string;
  competition_name: string;
  competition_date: string;
  location: string;
  sanctioning_body: string;
  status: CompetitionStatus;
  notes: string;
  created_by_account_id: string;
  created_at: string;
  updated_at: string;
}

export interface CompetitionEntryRow {
  organization_id: string;
  entry_id: string;
  competition_id: string;
  athlete_id: string;
  status: CompetitionEntryStatus;
  result: CompetitionEntryResult | null;
  lesson_note: string;
  athlete_name: string;
  created_at: string;
}

const COMPETITION_FIELDS = `organization_id, competition_id, competition_name,
  competition_date::text as competition_date, location, sanctioning_body, status, notes,
  created_by_account_id, created_at, updated_at`;

export function isCompetitionStatus(value: unknown): value is CompetitionStatus {
  return typeof value === 'string' && (COMPETITION_STATUSES as readonly string[]).includes(value);
}

export function isCompetitionEntryResult(value: unknown): value is CompetitionEntryResult {
  return typeof value === 'string' && (COMPETITION_ENTRY_RESULTS as readonly string[]).includes(value);
}

export async function createCompetition(input: {
  organizationId: string;
  competitionName: string;
  competitionDate: string;
  location?: string;
  sanctioningBody?: string;
  notes?: string;
  createdByAccountId: string;
}): Promise<CompetitionRow> {
  const row = await queryOne<CompetitionRow>(
    `insert into pilot.external_competitions
       (organization_id, competition_id, competition_name, competition_date, location, sanctioning_body, notes, created_by_account_id)
     values ($1, $2, $3, $4::date, $5, $6, $7, $8)
     returning ${COMPETITION_FIELDS}`,
    [
      input.organizationId,
      randomUUID(),
      input.competitionName,
      input.competitionDate,
      input.location ?? '',
      input.sanctioningBody ?? '',
      input.notes ?? '',
      input.createdByAccountId,
    ],
  );
  if (!row) throw new Error('Unable to create the competition.');
  return row;
}

/** Upcoming work first: settled rows sink, then soonest date leads. */
export async function listCompetitions(organizationId: string): Promise<CompetitionRow[]> {
  return query<CompetitionRow>(
    `select ${COMPETITION_FIELDS}
     from pilot.external_competitions
     where organization_id = $1
     order by (status <> 'planned') asc, competition_date asc, created_at asc`,
    [organizationId],
  );
}

export async function setCompetitionStatus(input: {
  organizationId: string;
  competitionId: string;
  status: CompetitionStatus;
}): Promise<CompetitionRow | null> {
  return withTransaction(async (client) => {
    // The row stays locked through the move. A bout being recorded into this
    // competition reads it `for share` (boutRecords.ts), which this lock
    // conflicts with, so a cancel and a bout at the same moment cannot both
    // commit: one waits for the other. `no key` (App Overwatch on #2328) keeps a
    // foreign-key insert's `for key share` from waiting; an entry add and a
    // first result now read the row `for share` themselves (COMP-1), so they
    // wait for this move and then read the true status.
    const current = (await client.query<CompetitionRow>(
      `select ${COMPETITION_FIELDS} from pilot.external_competitions
       where organization_id = $1 and competition_id = $2
       for no key update`,
      [input.organizationId, input.competitionId],
    )).rows[0];
    if (!current) return null;

    if (current.status !== input.status && !COMPETITION_TRANSITIONS[current.status].includes(input.status)) {
      throw new Error(`Invalid status transition: ${current.status} -> ${input.status}`);
    }

    // A recorded bout and a meet that never took place contradict each other
    // (App Overwatch answer A on #2326). A statement of its own, after the
    // lock: it reads a bout committed while this move waited.
    if (input.status === 'cancelled' && current.status !== 'cancelled') {
      const linked = await client.query(
        `select 1 from pilot.bout_records b
           join pilot.external_competition_entries e on e.organization_id = b.organization_id and e.entry_id = b.entry_id
          where e.organization_id = $1 and e.competition_id = $2 and b.voided_at is null
          limit 1`,
        [input.organizationId, input.competitionId],
      );
      if (linked.rowCount) {
        throw new ConflictError(
          'This competition has a recorded bout. A gym admin marks that bout entered in error first.',
          'COMPETITION_HAS_BOUT',
        );
      }
    }

    return (await client.query<CompetitionRow>(
      `update pilot.external_competitions
       set status = $3, updated_at = now()
       where organization_id = $1 and competition_id = $2
       returning ${COMPETITION_FIELDS}`,
      [input.organizationId, input.competitionId, input.status],
    )).rows[0] ?? null;
  });
}

export async function addCompetitionEntry(input: {
  organizationId: string;
  competitionId: string;
  athleteId: string;
  createdByAccountId: string;
}, client?: PoolClient): Promise<CompetitionEntryRow | null> {
  // The competition lookup doubles as the tenancy check: an id from another
  // organization reads as "no such competition" here, so the caller answers
  // with a hidden not-found rather than leaking that the id exists.
  // `for share`, as the bout side reads it (boutRecords.ts): a cancel holds
  // `for no key update`, so a cancel and an entry at the same moment cannot
  // both pass; one waits for the other. (On the pool, with no caller
  // transaction, the lock is released at once and only the check holds.)
  const competition = (await rowsOn<{ competition_id: string; status: CompetitionStatus }>(
    client,
    `select competition_id, status from pilot.external_competitions
     where organization_id = $1 and competition_id = $2
     for share`,
    [input.organizationId, input.competitionId],
  ))[0] ?? null;
  if (!competition) return null;
  // A meet that is off takes no new entry, and no re-entry of a withdrawn
  // athlete. Entries made before the cancellation stay as they are.
  if (competition.status === 'cancelled') {
    throw new ValidationError('Unsupported competition_id: the competition was cancelled');
  }

  const athlete = (await rowsOn<{ athlete_id: string }>(
    client,
    `select athlete_id from pilot.athletes
     where organization_id = $1 and athlete_id = $2`,
    [input.organizationId, input.athleteId],
  ))[0] ?? null;
  if (!athlete) return null;

  // RE-ENTRY (owner ruling 2026-10-05): a withdrawn athlete can be entered
  // again. The unique key holds one row per athlete per competition, so
  // re-entry flips that row back to 'entered' rather than adding a second.
  // It reaches here only through the same POST as a first entry, so every
  // safety gate has just run again under the per-athlete lock. The old
  // result and lesson are cleared: a withdrawn entry carries no result, and
  // the new entry has not been fought yet. An athlete still entered matches
  // nothing in the update and stays a duplicate.
  const row = (await rowsOn<{ entry_id: string }>(
    client,
    `insert into pilot.external_competition_entries
       (organization_id, entry_id, competition_id, athlete_id, created_by_account_id)
     values ($1, $2, $3, $4, $5)
     on conflict (organization_id, competition_id, athlete_id) do update
       set status = 'entered', result = null, lesson_note = '',
           created_by_account_id = excluded.created_by_account_id, updated_at = now()
       where pilot.external_competition_entries.status = 'withdrawn'
     returning entry_id`,
    [input.organizationId, randomUUID(), input.competitionId, input.athleteId, input.createdByAccountId],
  ))[0] ?? null;
  if (!row) {
    throw new Error('COMPETITION_DUPLICATE_ENTRY: athlete already entered in this competition');
  }

  const listed = await listCompetitionEntries(input.organizationId, input.competitionId, client);
  return listed.find((entry) => entry.athlete_id === input.athleteId) ?? null;
}

/** Records an entry's result. The loss-requires-lesson rule is enforced
 * here for a readable refusal AND by the database constraint beneath --
 * an unexamined loss has no write path. Only entered (not withdrawn)
 * athletes can carry a result; a withdrawn entry reads as not-found. */
export async function recordEntryResult(input: {
  organizationId: string;
  entryId: string;
  result: CompetitionEntryResult;
  lessonNote?: string;
}): Promise<CompetitionEntryRow | null> {
  const lessonNote = input.lessonNote?.trim() ?? '';
  if (input.result === 'lost' && !lessonNote) {
    throw new Error('COMPETITION_LOSS_NEEDS_LESSON: a loss cannot be recorded without its lesson');
  }

  // A cancelled competition takes no FIRST result; correcting a result the
  // entry already has stays allowed (App Overwatch ruling on #2623), so a
  // wrong record is never frozen. The guard is in the same statement as the
  // write, so a cancel cannot slip between a check and the update.
  const row = await queryOne<{ entry_id: string; competition_id: string; blocked: boolean }>(
    `with target as (
       select e.entry_id, e.competition_id, e.result is null and c.status = 'cancelled' as blocked
         from pilot.external_competition_entries e
         join pilot.external_competitions c
           on c.organization_id = e.organization_id and c.competition_id = e.competition_id
        where e.organization_id = $1 and e.entry_id = $2 and e.status = 'entered'
          for update of e for share of c
     ), written as (
       update pilot.external_competition_entries e
          set result = $3, lesson_note = $4, updated_at = now()
         from target t
        where e.organization_id = $1 and e.entry_id = t.entry_id and not t.blocked
       returning e.entry_id
     )
     select t.entry_id, t.competition_id, t.blocked from target t`,
    [input.organizationId, input.entryId, input.result, lessonNote],
  );
  if (!row) return null;
  if (row.blocked) {
    throw new ValidationError('Unsupported entry_id: the competition was cancelled, so a first result cannot be recorded');
  }

  const listed = await listCompetitionEntries(input.organizationId, row.competition_id);
  return listed.find((entry) => entry.entry_id === input.entryId) ?? null;
}

/** The bout-records guard (BB2-2; App Overwatch answer A on #2312) in words the staff page shows. */
function entryHasBoutWords(error: unknown): unknown {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  if (code === 'P0001' && typeof message === 'string' && message.startsWith('COMPETITION_ENTRY_HAS_BOUT')) {
    return new ConflictError(
      'This entry has a recorded bout, so it stays entered. A gym admin marks that bout entered in error first.',
      'COMPETITION_ENTRY_HAS_BOUT',
    );
  }
  return error;
}

/** Withdraws an entered athlete from a competition. Only an entered entry
 * can withdraw -- an already-withdrawn entry reads as not-found, same as a
 * result write refuses a withdrawn entry. There is no path back from
 * withdrawn here; re-entering goes back through addCompetitionEntry, which
 * reopens this same row after the safety gates pass again. */
export async function withdrawCompetitionEntry(input: {
  organizationId: string;
  entryId: string;
}): Promise<CompetitionEntryRow | null> {
  let row;
  try {
    row = await queryOne<{ entry_id: string; competition_id: string }>(
      `update pilot.external_competition_entries
       set status = 'withdrawn', updated_at = now()
       where organization_id = $1 and entry_id = $2 and status = 'entered'
       returning entry_id, competition_id`,
      [input.organizationId, input.entryId],
    );
  } catch (error) {
    throw entryHasBoutWords(error);
  }
  if (!row) return null;

  const listed = await listCompetitionEntries(input.organizationId, row.competition_id);
  return listed.find((entry) => entry.entry_id === input.entryId) ?? null;
}

/** Entries with the athlete's name joined from the org-scoped athlete record
 * -- the name is read through its governed home, never copied. */
export async function listCompetitionEntries(
  organizationId: string,
  competitionId: string,
  client?: PoolClient,
): Promise<CompetitionEntryRow[]> {
  return rowsOn<CompetitionEntryRow>(
    client,
    `select e.organization_id, e.entry_id, e.competition_id, e.athlete_id, e.status,
            e.result, e.lesson_note, a.full_name as athlete_name, e.created_at
     from pilot.external_competition_entries e
     join pilot.athletes a
       on a.organization_id = e.organization_id and a.athlete_id = e.athlete_id
     where e.organization_id = $1 and e.competition_id = $2
       -- Scope B: a deleted athlete's entries are marked deleted with them.
       and a.deleted_at is null
     order by a.full_name asc`,
    [organizationId, competitionId],
  );
}

/** One athlete's bout history: their entries across every competition. */
export interface AthleteCompetitionHistoryRow {
  entry_id: string;
  competition_id: string;
  competition_name: string;
  competition_date: string;
  competition_status: CompetitionStatus;
  location: string;
  sanctioning_body: string;
  result: CompetitionEntryResult | null;
  lesson_note: string;
}

// ONE athlete, never a list of athletes: $2 is required and is the only
// athlete predicate. Withdrawn entries are not bouts and are left out. A
// deleted athlete returns nothing (Scope B, same as listCompetitionEntries),
// even though their entry rows are still stored. Newest competition first.
// Exported so the pg suite runs this exact statement against the migration.
export const ATHLETE_COMPETITION_HISTORY_SQL = `select e.entry_id, e.competition_id, c.competition_name,
       c.competition_date::text as competition_date, c.status as competition_status,
       c.location, c.sanctioning_body, e.result, e.lesson_note
     from pilot.external_competition_entries e
     join pilot.external_competitions c
       on c.organization_id = e.organization_id and c.competition_id = e.competition_id
     join pilot.athletes a
       on a.organization_id = e.organization_id and a.athlete_id = e.athlete_id
     where e.organization_id = $1 and e.athlete_id = $2
       and e.status = 'entered'
       and a.deleted_at is null
     order by c.competition_date desc, e.created_at desc`;

export async function listAthleteCompetitionHistory(
  organizationId: string,
  athleteId: string,
): Promise<AthleteCompetitionHistoryRow[]> {
  return query<AthleteCompetitionHistoryRow>(ATHLETE_COMPETITION_HISTORY_SQL, [organizationId, athleteId]);
}

// ---------------------------------------------------------------------------
// Board aggregate (capability-network audit, 2026-08-17): the board role has
// no read access anywhere above -- COMPETITION_READ_ROLES is coach/
// organization_admin/admin only, deliberately unchanged by this section. A
// board member cannot list a competition or an entry, and never will
// through this function. This is the board's ONE window into external
// competition activity: organization-wide counts, following
// boardSummary.ts's aggregate pattern exactly (see
// ORGANIZATION_ROLE_MODEL.md's Board section).
// ---------------------------------------------------------------------------

export interface BoardExternalCompetitionSummary {
  scope: 'organization_aggregate';
  minimumCohortSize: number;
  generatedAt: string;
  // Competition status counts are an organizational scheduling fact -- not
  // tied to any one athlete -- so they carry no cohort floor, unlike
  // entriesByResult below.
  competitionsByStatus: {
    planned: number;
    completed: number;
    cancelled: number;
  };
  // Win/loss aggregate across all entries. Each result bucket is gated on
  // the athletes who appear in THAT bucket, not on the entry total --
  // mirroring compliance.ts's violationMetric reasoning: a single recorded
  // loss is an identification even when the ledger as a whole is large.
  entriesByResult: {
    won: BoardCountMetric;
    lost: BoardCountMetric;
    draw: BoardCountMetric;
    no_contest: BoardCountMetric;
  };
}

interface BoardExternalCompetitionSummaryRow {
  competitions_planned: number;
  competitions_completed: number;
  competitions_cancelled: number;
  result_won: number;
  result_won_athletes: number;
  result_lost: number;
  result_lost_athletes: number;
  result_draw: number;
  result_draw_athletes: number;
  result_no_contest: number;
  result_no_contest_athletes: number;
}

/**
 * Board's only window into external competition activity. Never reads a
 * competition or entry ROW -- only these organization-wide counts. Mirrors
 * escalationLadder.ts's getBoardEscalationSummary and
 * compliance.ts's getOrganizationViolationSummary(audience: 'board') exactly:
 * every athlete-linked figure passes through boardCountMetric.
 */
export async function getBoardExternalCompetitionSummary(
  organizationId: string,
): Promise<BoardExternalCompetitionSummary> {
  const row = await queryOne<BoardExternalCompetitionSummaryRow>(
    `select
       (select count(*) from pilot.external_competitions
          where organization_id = $1 and status = 'planned')::int as competitions_planned,
       (select count(*) from pilot.external_competitions
          where organization_id = $1 and status = 'completed')::int as competitions_completed,
       (select count(*) from pilot.external_competitions
          where organization_id = $1 and status = 'cancelled')::int as competitions_cancelled,
       (select count(*) from pilot.external_competition_entries
          where organization_id = $1 and result = 'won')::int as result_won,
       (select count(distinct athlete_id) from pilot.external_competition_entries
          where organization_id = $1 and result = 'won')::int as result_won_athletes,
       (select count(*) from pilot.external_competition_entries
          where organization_id = $1 and result = 'lost')::int as result_lost,
       (select count(distinct athlete_id) from pilot.external_competition_entries
          where organization_id = $1 and result = 'lost')::int as result_lost_athletes,
       (select count(*) from pilot.external_competition_entries
          where organization_id = $1 and result = 'draw')::int as result_draw,
       (select count(distinct athlete_id) from pilot.external_competition_entries
          where organization_id = $1 and result = 'draw')::int as result_draw_athletes,
       (select count(*) from pilot.external_competition_entries
          where organization_id = $1 and result = 'no_contest')::int as result_no_contest,
       (select count(distinct athlete_id) from pilot.external_competition_entries
          where organization_id = $1 and result = 'no_contest')::int as result_no_contest_athletes`,
    [organizationId],
  );

  const safe = row ?? {
    competitions_planned: 0,
    competitions_completed: 0,
    competitions_cancelled: 0,
    result_won: 0,
    result_won_athletes: 0,
    result_lost: 0,
    result_lost_athletes: 0,
    result_draw: 0,
    result_draw_athletes: 0,
    result_no_contest: 0,
    result_no_contest_athletes: 0,
  };

  return {
    scope: 'organization_aggregate',
    minimumCohortSize: BOARD_MINIMUM_COHORT_SIZE,
    generatedAt: new Date().toISOString(),
    competitionsByStatus: {
      planned: safeCount(safe.competitions_planned),
      completed: safeCount(safe.competitions_completed),
      cancelled: safeCount(safe.competitions_cancelled),
    },
    entriesByResult: {
      won: boardCountMetric(safe.result_won, safe.result_won_athletes),
      lost: boardCountMetric(safe.result_lost, safe.result_lost_athletes),
      draw: boardCountMetric(safe.result_draw, safe.result_draw_athletes),
      no_contest: boardCountMetric(safe.result_no_contest, safe.result_no_contest_athletes),
    },
  };
}
