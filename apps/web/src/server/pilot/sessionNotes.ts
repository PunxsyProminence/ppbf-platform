import { GYM_TIME_ZONE, gymDayIso, type GymTimeInput } from '../../lib/gymTime';
import { isSystemCheckInNote } from '../../shared/sessionNoteSemantics';

import { query, queryOne } from './db';

// A-FIN-08: the one thing a coach needs off today's session row -- the note
// typed into "Anything your coach should know before you start?" -- in the
// shipped athlete UI, by the athlete, though the column itself cannot prove
// that: /api/pilot/sessions and /sessions/update both accept coach and
// organization_admin, and there is no author column. Nothing downstream may
// name a writer.
// -- and nothing else.
//
// DELIBERATELY NOT /api/pilot/sessions/list. That path returns the whole
// session record behind assertActorCanAccessAthlete, which is the narrower
// coach-of-record-or-coverage rule. Widening it to satisfy one note read
// would have widened RPE, completion state and every other column it carries
// at the same time. This module exists so the wider organization-scoped read
// applies to the note ALONE.
//
// WHAT COMES BACK, AND THE DIFFERENCE BETWEEN THE TWO EMPTIES:
//   null                        -- no session was started during the current gym day.
//   { note: null, notes: [] }   -- sessions exist, but none carries a human note.
//   { note: text, notes: [...] } -- every human note of the day, newest session
//                                   first, exactly as stored; `note` is the newest.
// The coach screen says different things for those first two, so they must
// not collapse into one another here. "No session started today" and "no note
// written today" are different facts about a child's day.

/**
 * Whether `actor` is the writer of the note on the session owned by
 * `sessionAthleteId`, i.e. the one account allowed to change its text
 * (OD-2026-10-06-025 ruling 4: only the writer edits a session note; staff
 * add a separate note of their own).
 *
 * The row carries no author column, so the writer is the athlete whose
 * session it is: AthleteWorkspace is the only shipped writer of the column,
 * and it writes the athlete's own session. The id match is the same test
 * assertActorCanAccessAthlete applies to an athlete; it is restated here so
 * the write path depends on one named predicate rather than on a role list.
 */
export function isSessionNoteWriter(
  actor: { readonly role: string; readonly athleteId: string | null },
  sessionAthleteId: string,
): boolean {
  return actor.role === 'athlete' && actor.athleteId !== null && actor.athleteId === sessionAthleteId;
}

/** One shared note on one of today's sessions. */
export interface TodaySharedNote {
  /** Exactly as stored. */
  note: string;
  /** When that session was started (ISO); the row records no time for the note itself. */
  session_started_at: string;
}

/** Today's session notes for one athlete, or null when there is no session. */
export interface TodaySessionNote {
  /** The newest human note of the day, or null when no session today carries one
   *  (kept beside `notes` for older screens; Overwatch ruling A on #2681). */
  note: string | null;
  /** Every human note on today's sessions, newest session first (SESSNOTE-1 PR c:
   *  a later session no longer hides an earlier shared note). */
  notes: TodaySharedNote[];
}

interface SessionNoteRow {
  // `notes text not null` -- infra/azure/pilot_slice_postgres.sql:97, and no
  // later migration changes it. Typed as a plain string to match the schema
  // and pilot.sessions elsewhere, rather than claiming a null the column
  // cannot hold.
  //
  // What the schema does NOT enforce is non-emptiness. That comes from
  // validateSessionPayload's requireString on the write path, and the laptop
  // seeder (scripts/seed-data.ts, retired 2026-10-03, OD-2026-10-03-002 section 10) inserted straight from CSV
  // without it -- so '' rows may exist and this read has to handle them.
  notes: string;
}

/**
 * "Today" is the GYM's day in America/New_York, taken from `created_at`.
 *
 * NOT the `date` column. AthleteWorkspace fills that with
 * `new Date().toISOString().slice(0, 10)`, which is UTC -- so from about 8pm
 * at the gym it already reads as tomorrow, and a coach standing on the floor
 * during an evening session would be told there is no session today. The
 * column is left exactly as it is; this read simply does not depend on it.
 *
 * `created_at` is timestamptz and records when the session was actually
 * started, so reducing THAT instant in the gym's zone gives the day the
 * people in the room are living in.
 *
 * THE ZONE IS SINGLE-SOURCED, THE EXPRESSION IS NOT. blockReview.ts:88 holds
 * the same `(column at time zone ...)::date` reduction, but it is private to
 * that module and blockReview.ts is not in this slice's authorized files.
 * Rebuilding the one line here from the SAME exported GYM_TIME_ZONE keeps the
 * zone one value rather than two that happen to agree -- which is the part
 * that would actually rot -- and costs a duplicated expression instead of a
 * refactor that widens the slice. (Confirmed as the intended trade rather
 * than assumed.)
 *
 * The zone is interpolated from that constant and never from a caller's
 * value; athlete and organization are bound parameters.
 */
export async function getTodaySessionNote(
  organizationId: string,
  athleteId: string,
  now?: GymTimeInput,
): Promise<TodaySessionNote | null> {
  const gymDay = gymDayIso(now ?? new Date());
  if (!gymDay) throw new Error('SESSION_NOTE_GYM_DAY_UNRESOLVED');

  // EVERY session of the gym day, newest first (SESSNOTE-1 PR c; Overwatch
  // decision of 2026-12-12 on #2663): each note an athlete shared that day
  // stays readable until it is withdrawn or the day ends. A later session no
  // longer hides an earlier one.
  const rows = await query<SessionNoteRow & { session_started_at: string }>(
    `select notes, created_at::text as session_started_at
     from pilot.sessions
     where organization_id = $1
       and athlete_id = $2
       and (created_at at time zone '${GYM_TIME_ZONE}')::date = $3::date
     order by created_at desc`,
    [organizationId, athleteId, gymDay],
  );

  if (rows.length === 0) return null;

  // THREE THINGS ARE "NO HUMAN NOTE", not one, and each is dropped HERE:
  // the no-note placeholder (what a withdrawal stores), the historical
  // "Auto check-in readiness" line, and an empty note, which the column
  // permits. A system line leaving this function would be one rendering bug
  // away from appearing to a coach as something a child said; the screen
  // filters again, but this gate does not depend on the screen being right.
  // Each note is returned exactly as stored: the spacing and line breaks are
  // the athlete's own.
  const notes = rows
    .filter((row) => isHumanNote(row.notes))
    .map((row) => ({ note: row.notes, session_started_at: toIsoInstant(row.session_started_at) }));
  return { note: notes[0]?.note ?? null, notes };
}

/** Not empty, not the placeholder, not the historical readiness line. */
function isHumanNote(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && !isSystemCheckInNote(value);
}

/**
 * Whether a session run is under way for this athlete on the gym's day, for
 * the coach's "Session note" panel (audit finding F-067).
 *
 * getTodaySessionNote reads pilot.sessions, the athlete's OWN check-in rows.
 * A coach can run a session (plain or scripted, pilot.session_script_runs)
 * that nobody checks in to, and the panel then said "No session started
 * today" in the middle of it. This read is the other half: is a run LIVE in
 * the athlete's gym, started on today's gym day. Any coach's run counts, not
 * only the reader's: the panel is about the athlete's day.
 *
 * WHO WAS THERE. A run whose coach has marked anyone present
 * (pilot.session_run_athletes, a mark that stands) counts only for the
 * athletes marked in it; a run with no marks counts for the whole gym, because
 * nothing says who is in the room. A run with marks that do not include this
 * athlete is somebody else's session.
 *
 * READ ONLY, AND NOT ATTENDANCE. Nothing is written, and the answer is a
 * yes/no about this one athlete: it names no other athlete and no run. A mark
 * read here stays session detail (OD-2026-10-13-016; sessionRunAthletes.ts),
 * never attendance. The only caller is the staff-only
 * /api/pilot/coach/athlete-session-note route, after
 * assertActorCanAccessAthlete.
 *
 * "Today" is the gym's day of started_at, the instant the run went live, on
 * the same GYM_TIME_ZONE as getTodaySessionNote. A run left open from an
 * earlier day is not today's session.
 */
export async function isSessionRunningForAthleteToday(
  organizationId: string,
  athleteId: string,
  now?: GymTimeInput,
): Promise<boolean> {
  const gymDay = gymDayIso(now ?? new Date());
  if (!gymDay) throw new Error('SESSION_NOTE_GYM_DAY_UNRESOLVED');

  const row = await queryOne<{ running: boolean }>(
    `select exists (
       select 1
         from pilot.session_script_runs r
        where r.organization_id = $1
          and r.run_state = 'in_progress'
          and (r.started_at at time zone '${GYM_TIME_ZONE}')::date = $3::date
          and (
            not exists (
              select 1 from pilot.session_run_athletes m
               where m.organization_id = r.organization_id
                 and m.run_id = r.run_id
                 and m.removed_at is null
            )
            or exists (
              select 1 from pilot.session_run_athletes m
               where m.organization_id = r.organization_id
                 and m.run_id = r.run_id
                 and m.athlete_id = $2
                 and m.removed_at is null
            )
          )
     ) as running`,
    [organizationId, athleteId, gymDay],
  );
  return row?.running === true;
}

/**
 * THE COACH HOME'S "SHARED SESSION NOTES" (COACHNEED-1, 23B-F4).
 *
 * An athlete's "Share with coach" reached a coach only when that coach opened
 * that athlete: nothing put it in the coach's needs-you list. These two reads
 * are the list, with the readers of the one-athlete read unchanged: the route
 * (/api/pilot/coach/shared-session-notes) asks assertActorCanAccessAthlete for
 * every candidate between the two calls, as the barrier-report inbox does, so
 * no note text is read for an athlete the caller may not read.
 *
 * Same day rule and same rows as getTodaySessionNote: EVERY session created on
 * the gym's day (SESSNOTE-1 PR c), one entry per shared note, and the same
 * three "no human note" forms dropped (empty, the no-note placeholder a
 * withdrawal stores, the historical readiness line). So a note leaves this
 * list when the athlete withdraws it, and at the end of the gym day.
 */

function toIsoInstant(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

/** Athletes with a session row started on today's gym day. Ids only: no note is read. */
export async function listAthletesWithSessionToday(
  organizationId: string,
  now?: GymTimeInput,
): Promise<string[]> {
  const gymDay = gymDayIso(now ?? new Date());
  if (!gymDay) throw new Error('SESSION_NOTE_GYM_DAY_UNRESOLVED');

  const rows = await query<{ athlete_id: string }>(
    `select distinct athlete_id
     from pilot.sessions
     where organization_id = $1
       and (created_at at time zone '${GYM_TIME_ZONE}')::date = $2::date`,
    [organizationId, gymDay],
  );
  return rows.map((row) => row.athlete_id);
}

export interface SharedSessionNote {
  athlete_id: string;
  athlete_name: string;
  /** Exactly as stored, as getTodaySessionNote returns it. */
  note: string;
  /** When the session was started (the row records no time for the note itself). */
  session_started_at: string;
}

/**
 * Today's shared notes for the given athletes, one per session, newest session first. Only
 * athletes the caller has already been allowed are passed in. Carries the
 * note, the athlete's name and the session's start, nothing else off the row:
 * no RPE, no completion, no author (the row has none).
 */
export async function listTodaySharedSessionNotes(
  organizationId: string,
  athleteIds: readonly string[],
  limit: number,
  now?: GymTimeInput,
): Promise<{ notes: SharedSessionNote[]; truncated: boolean }> {
  if (athleteIds.length === 0) return { notes: [], truncated: false };
  const gymDay = gymDayIso(now ?? new Date());
  if (!gymDay) throw new Error('SESSION_NOTE_GYM_DAY_UNRESOLVED');

  const rows = await query<{ athlete_id: string; athlete_name: string; notes: string; session_started_at: string }>(
    `select s.athlete_id, ath.full_name as athlete_name, s.notes, s.created_at::text as session_started_at
     from pilot.sessions s
     join pilot.athletes ath
       on ath.organization_id = $1 and ath.athlete_id = s.athlete_id and ath.deleted_at is null
     where s.organization_id = $1
       and s.athlete_id = any($2::text[])
       and (s.created_at at time zone '${GYM_TIME_ZONE}')::date = $3::date
     order by s.created_at desc`,
    [organizationId, [...athleteIds], gymDay],
  );

  // Each session's note on its own, as on the one-athlete read: a later
  // session with no note does not hide an earlier shared one.
  const shared = rows
    .filter((row) => isHumanNote(row.notes))
    .map((row) => ({
      athlete_id: row.athlete_id,
      athlete_name: row.athlete_name,
      note: row.notes,
      // created_at::text is Postgres's own format; ISO leaves here, so no
      // browser has to parse a non-ISO string.
      session_started_at: toIsoInstant(row.session_started_at),
    }));
  return { notes: shared.slice(0, limit), truncated: shared.length > limit };
}
