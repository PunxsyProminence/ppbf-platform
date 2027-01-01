import type { PoolClient, QueryResultRow } from 'pg';

import { query } from './db';
import { ValidationError } from './errors';

// A request may name another record: the activity a flag came from, the coach
// an athlete is given. Where the column has no foreign key that carries the
// gym, only these checks keep a record from naming another gym's, or an id
// nobody holds. Both get the same refusal, so the answer does not say whether
// the id exists elsewhere. A concern, a safety flag or a medical restriction is
// saved without its bad link instead: it must never be lost to one.
// gymWriteIsolation.pg.test.ts sends another gym's ids to every route that takes one.

type Runner = Pick<PoolClient, 'query'>;

async function rowsOf<T extends QueryResultRow>(sql: string, params: unknown[], client?: Runner): Promise<T[]> {
  return client ? (await client.query<T>(sql, params)).rows : query<T>(sql, params);
}

/** What a named record is, and how to find this gym's among the ids given. */
const RECORDS = {
  'an activity': `select distinct activity_id as id from pilot.activity_log
     where organization_id = $1 and activity_id = any($2::text[])`,
  'an assessment': `select distinct assessment_id::text as id from pilot.assessments
     where organization_id = $1 and assessment_id::text = any($2::text[])`,
  'an assessment protocol': `select distinct protocol_id as id from pilot.assessment_protocols
     where organization_id = $1 and protocol_id = any($2::text[])`,
  'a behavior standard': `select standard_id as id from pilot.behavior_standards
     where organization_id = $1 and standard_id = any($2::text[])`,
} as const;

/** Refuses unless every id given is this gym's. No ids given is no link, and passes. */
export async function assertRecordsOfGym(
  organizationId: string,
  what: keyof typeof RECORDS,
  ids: ReadonlyArray<string | null | undefined>,
  field: string,
  client?: Runner,
): Promise<void> {
  // From a request body, so it may be anything: a list inside the list would match its own contents.
  if (!Array.isArray(ids) || ids.some((id) => id != null && typeof id !== 'string')) throw new ValidationError(`${field} must be a list of ids.`);
  const named = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (named.length === 0) return;
  const found = await rowsOf<{ id: string }>(RECORDS[what], [organizationId, named], client);
  if (found.length < named.length) throw new ValidationError(`${field} must name ${what} of this gym.`);
}

/**
 * For a record that must be saved whatever it links to: a concern about a child,
 * a safety flag. The id when the link is good, else null, and the caller says it
 * was dropped. A bad link never stops the record.
 */
export async function standardOfGym(organizationId: string, standardId: string | null | undefined): Promise<string | null> {
  if (!standardId) return null;
  const found = await query<{ id: string }>(RECORDS['a behavior standard'], [organizationId, [standardId]]);
  return found[0]?.id ?? null;
}

/** As above. An activity and a flag that are each about an athlete must be about the same one. */
export async function activityOfGym(
  organizationId: string,
  activityId: string | null | undefined,
  athleteId: string | null | undefined,
): Promise<string | null> {
  if (!activityId) return null;
  const found = await query<{ id: string }>(
    `select activity_id as id from pilot.activity_log
      where organization_id = $1 and activity_id = $2
        and ($3::text is null or athlete_id is null or athlete_id = $3)`,
    [organizationId, activityId, athleteId ?? null],
  );
  return found[0]?.id ?? null;
}

/** As above, for the sparring incident a medical restriction names. An id typed in capitals is the same id. */
export async function incidentOfGym(organizationId: string, incidentId: string | null | undefined): Promise<string | null> {
  if (!incidentId) return null;
  const found = await query<{ id: string }>(
    'select incident_id::text as id from pilot.sparring_incidents where organization_id = $1 and incident_id::text = lower($2)',
    [organizationId, incidentId],
  );
  return found[0]?.id ?? null;
}

/**
 * Refuses a coach who is not of this gym: homed here, or an active member here.
 * Not a role check. Who may coach whom is access.ts's.
 */
export async function assertCoachOfGym(organizationId: string, accountId: string, field: string, client?: Runner): Promise<void> {
  const found = await rowsOf(
    `select 1 from pilot.accounts a
      where a.account_id = $2
        and (a.organization_id = $1
             or exists (select 1 from pilot.organization_memberships m
                         where m.account_id = a.account_id and m.organization_id = $1 and m.active_flag = true))`,
    [organizationId, accountId],
    client,
  );
  if (found.length === 0) throw new ValidationError(`${field} must name someone in this gym.`);
}
