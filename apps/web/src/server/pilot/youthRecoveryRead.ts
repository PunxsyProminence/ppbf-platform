import { gymDayIso } from '@/src/lib/gymTime';

import { listSessionLogs } from './athleteSessionLogs';
import { query } from './db';

/**
 * What a linked parent reads of a youth's recovery log (lane NUTRI-1, PR 11b; OD-2026-12-16-005
 * ruling 2: "Yes", a linked parent of a youth reads the sleep opportunity, the fatigue and the
 * after-training log, read only; docs/current/NUTRI1_PR11_PLAN.md). One narrow reader, on purpose:
 * the check-in module returns whole rows (energy, sleep hours, mood, the note), so a parent route
 * must never import it. This file selects exactly three check-in columns, never `select *`, and
 * imports neither athleteCheckIns nor wellnessScales (nutriRecoveryCheckInGuard.test.ts). The
 * after-training logs come through listSessionLogs and keep four keys.
 *
 * WHAT A PARENT NEVER READS HERE: energy, sleep hours, soreness, stress, mood, motivation, focus,
 * hydration, nutrition compliance, the free note, anything of the personal baseline (MVP-09), and
 * anything derived: no count, average, trend, band or flag. Values go out as stored, null where not
 * reported.
 *
 * THE FLOOR. The athlete's "who can see this" lines went live in NUTRI-1 PR 11a. Words typed before a
 * youth could know a parent reads them must never be read, so the window never reaches before
 * PARENT_RECOVERY_FROM, the gym DAY after those lines went live (set by App Overwatch from 11a's real
 * production release, 2026-12-19T02:44Z = 2026-12-18 21:44 US Eastern). A check-in carries only a
 * day, so it counts only from that day on; a log counts only if it was created on or after that gym
 * day. While the floor is unset or not a real gym date the reader returns null and the route answers
 * { recovery: null }: it fails closed. The window is then the later of the floor and today plus the
 * PARENT_RECOVERY_DAYS gym days before it (the cutoff day is included), with at most PARENT_RECOVERY_ROWS rows of each kind.
 */

/** The gym day (YYYY-MM-DD) the athlete's lines had been live for, set from NUTRI-1 PR 11a's release. null = not set: fail closed. */
export const PARENT_RECOVERY_FROM: string | null = '2026-12-19';
export const PARENT_RECOVERY_DAYS = 14;
export const PARENT_RECOVERY_ROWS = 14;

export interface ParentRecoveryCheckIn {
  /** The gym day (YYYY-MM-DD). */
  day: string;
  sleep_opportunity_hours: number | null;
  fatigue: number | null;
}

export interface ParentRecoveryLog {
  /** The session's own date (YYYY-MM-DD). */
  session_date: string;
  session_quality: number | null;
  first_technical_failure: string | null;
  next_training_adjustment: string | null;
}

export interface ParentRecovery {
  check_ins: ParentRecoveryCheckIn[];
  session_logs: ParentRecoveryLog[];
}

function isGymDate(text: string | null): text is string {
  if (text === null || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text;
}

/** The gym day `days` before `day`. */
function daysBefore(day: string, days: number): string {
  const parsed = new Date(`${day}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() - days);
  return parsed.toISOString().slice(0, 10);
}

/**
 * The first gym day a parent may read from: the later of the floor and the gym day
 * PARENT_RECOVERY_DAYS back from today; null (read nothing) when the floor is unset or not a real
 * date, or when today's gym day cannot be read. Pure.
 */
export function parentRecoveryFromDay(now: Date, floor: string | null = PARENT_RECOVERY_FROM): string | null {
  if (!isGymDate(floor)) return null;
  const today = gymDayIso(now);
  if (!today) return null;
  const cutoff = daysBefore(today, PARENT_RECOVERY_DAYS);
  return cutoff > floor ? cutoff : floor;
}

interface CheckInRow {
  day: string;
  sleep_opportunity_hours: number | string | null;
  fatigue: number | null;
}

/**
 * The recovery a parent may read for one athlete, or null when the floor is not set. The caller has
 * already run the route's gate and the youth check for this athlete, and asks nothing of this for an
 * adult. Newest first.
 */
export async function readYouthRecovery(
  organizationId: string,
  athleteId: string,
  now: Date = new Date(),
  floor: string | null = PARENT_RECOVERY_FROM,
): Promise<ParentRecovery | null> {
  const fromDay = parentRecoveryFromDay(now, floor);
  if (fromDay === null || !isGymDate(floor)) return null;

  const rows = await query<CheckInRow>(
    `select checked_in_on::text as day, sleep_opportunity_hours::float8 as sleep_opportunity_hours, fatigue
       from pilot.athlete_check_ins
      where organization_id = $1 and athlete_id = $2 and checked_in_on >= $3
        and (sleep_opportunity_hours is not null or fatigue is not null)
      order by checked_in_on desc
      limit ${PARENT_RECOVERY_ROWS}`,
    [organizationId, athleteId, fromDay],
  );
  const check_ins: ParentRecoveryCheckIn[] = rows.map((row) => ({
    day: row.day,
    // node-postgres returns a numeric as a string; the cast above makes it a number, and this keeps it one.
    sleep_opportunity_hours: row.sleep_opportunity_hours === null ? null : Number(row.sleep_opportunity_hours),
    fatigue: row.fatigue,
  }));

  const list = await listSessionLogs(organizationId, athleteId);
  const session_logs: ParentRecoveryLog[] = list.logs
    .filter((log) => {
      if (log.session_date < fromDay) return false;
      // Created on or after the floor's gym day: a log first written before the lines were live stays unread.
      const createdDay = gymDayIso(log.created_at);
      return createdDay !== null && createdDay >= floor;
    })
    .slice(0, PARENT_RECOVERY_ROWS)
    .map((log) => ({
      session_date: log.session_date,
      session_quality: log.session_quality,
      first_technical_failure: log.first_technical_failure,
      next_training_adjustment: log.next_training_adjustment,
    }));

  return { check_ins, session_logs };
}
