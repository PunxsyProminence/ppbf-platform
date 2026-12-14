import { GYM_TIME_ZONE } from '../../lib/gymTime';

/**
 * WHICH NIGHT A SESSION RUN WAS, as SQL over pilot.session_script_runs.
 *
 * delivered_on is "which night this was" when the coach's client sends it (runs/route.ts). When it
 * does not (no page sends it), the writer used to fill in the database server's current_date, and
 * that server runs on UTC (athleteCheckIns.ts), so a class from 7pm Eastern in winter (8pm in
 * summer) was filed under the next day. That default is exactly the server's day the run started
 * (current_date and now() share the transaction), so where delivered_on equals it, the night is
 * the gym's day the run started instead; a date the coach gave is kept as given. A row with no
 * start time keeps its stored day. No stored row is changed: every reader a person sees or sorts
 * by goes through this expression instead.
 *
 * Since the writer stores the gym's day (SESSION_RUN_DEFAULT_NIGHT), a new evening run is stored
 * on the gym's day, which differs from its UTC day and is kept; a new daytime run is stored on a
 * gym day equal to its UTC day, which maps to itself. Known limit, as before the move: a day a
 * coach gives that equals the UTC day of an evening start reads as the gym's day of the start.
 *
 * The UTC day of the start is taken explicitly ('UTC'), not from the connection's TimeZone setting,
 * so the rule matches what the old writer stored even if a session's TimeZone is ever changed.
 *
 * `alias` qualifies the columns ('r' gives r.delivered_on, r.started_at); omit it for an
 * unaliased read.
 */
export function sessionRunNight(alias?: string): string {
  const col = (name: string) => (alias ? `${alias}.${name}` : name);
  return `(case when ${col('delivered_on')} = (${col('started_at')} at time zone 'UTC')::date
                then (${col('started_at')} at time zone '${GYM_TIME_ZONE}')::date
                else ${col('delivered_on')} end)`;
}

/** The writer's default when no day is given: the gym's day now, not the database's UTC day. */
export const SESSION_RUN_DEFAULT_NIGHT = `(now() at time zone '${GYM_TIME_ZONE}')::date`;
