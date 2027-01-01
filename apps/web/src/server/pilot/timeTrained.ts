import { queryOne } from './db';

/**
 * All the minutes an athlete has trained, by the same rule as "Minutes trained" on the session record
 * (components/RecordDetails.tsx): the minutes typed for a session; else, where the app closed it, check-in to last
 * activity; else none. Counted here at each read and never stored.
 */
export async function getMinutesTrained(organizationId: string, athleteId: string): Promise<number> {
  const row = await queryOne<{ minutes: number }>(
    `select coalesce(sum(coalesce(duration_minutes,
              case when close_method = 'auto_inactivity'
                   then greatest(0, round(extract(epoch from last_activity_at - created_at) / 60)) end)), 0)::float8 as minutes
       from pilot.sessions
      where organization_id = $1 and athlete_id = $2`,
    [organizationId, athleteId],
  );
  return row?.minutes ?? 0;
}
