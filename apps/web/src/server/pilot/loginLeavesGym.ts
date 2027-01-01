import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import type { PilotRole } from './contracts';
import { requiredCredentialFor } from './credentialPolicy';
import { readOnClient } from './db';
import { ConflictError } from './errors';
import { linkedAthleteIdsIncludingAdults } from './guardianAccess';
import { otherGymUsingLogin, type GymUsingLogin } from './gymUsingLogin';

export { otherGymUsingLogin };

// ONE LOGIN, TWO GYMS (GYM-2 step 1c). Jason, 2026-12-28 (OD-2026-12-28-002): a
// gym can only remove a person from itself, and the login goes away once no gym
// uses it. These are the steps for a login that leaves one gym and stays in
// another. Each runs in the caller's transaction, after the caller has locked
// the login's pilot.accounts row FOR UPDATE: two gyms letting go of one login at
// once queue on it, and the second finds no gym left and closes the login.

/**
 * Rows naming a writer or reader that the database lets go of only when the
 * whole login is deleted: the table's guard refuses it for one gym. Measured,
 * not read: guardianLeavesOneGym.pg.test.ts tries every one, and fails when this
 * list is not what the database says. GYM2_PLAN.md, 1c, has the migration that
 * would empty it.
 */
export const NOT_CLEARABLE: Record<string, readonly string[]> = {
  athlete_reached_out_marks: ['cleared_by_account_id', 'marked_by_account_id'],
  barrier_report_handled_marks: ['cleared_by_account_id', 'marked_by_account_id'],
  behaviour_keys: ['created_by_account_id'],
  behaviour_observations: ['observer_account_id'],
  behaviour_observations_drafts: ['created_by_account_id'],
  behaviour_observations_windows: ['opened_by_account_id'],
  confidence_entries: ['author_account_id', 'removed_by_account_id'],
  drill_easier_links: ['created_by_account_id', 'removed_by_account_id'],
  family_goals: ['created_by_account_id', 'updated_by_account_id'],
  family_message_reads: ['reader_account_id'],
  family_reply_reads: ['reader_account_id'],
  family_support_records: ['recorded_by_account_id', 'retired_by_account_id'],
  family_thread_posts: ['author_account_id'],
  family_thread_reads: ['reader_account_id'],
  frustration_responses: ['author_account_id', 'removed_by_account_id'],
  goal_links: ['created_by_account_id', 'updated_by_account_id'],
  improvement_drafts: ['created_by_account_id'],
  independent_executions: ['marked_by_account_id', 'withdrawn_by_account_id'],
  organization_video_policy: ['set_by_account_id'],
  parent_resources: ['created_by_account_id', 'updated_by_account_id'],
  reset_entries: ['author_account_id', 'removed_by_account_id'],
  return_to_training_steps: ['advanced_by_account_id'],
  session_run_objective_outcomes: ['recorded_by_account_id'],
  skill_rating_pair_reviews: ['reviewed_by_account_id'],
};

/**
 * SQL: is `closed` one gym's side of the login `living` (giveGymItsOwnLogin)?
 * The id carries which login it came from, so what the person wrote in that gym
 * can still find their guardian record. The purge script spells the same rule.
 */
export const closedSideOfSql = (closed: string, living: string): string => `${closed} like 'closed-' || md5(${living}) || '-%'`;

/** SQL: the guardian record's login is `writer`, or this gym's closed side of it. */
export const recordOfWriterSql = (recordLogin: string, writer: string): string =>
  `(${recordLogin} = ${writer} or ${closedSideOfSql(recordLogin, writer)})`;

/**
 * Moves the login's home to the gym that still uses it, when this gym is its
 * home. A sign-in opens the home gym, and the home role is that gym's; so is
 * whether the login is switched off.
 *
 * A session is refused while its role needs another credential than the home
 * role's (auth.ts sessionCredentialFits). Changing the home role would let one
 * signed in by email link through, so when the new role needs Microsoft or a
 * PIN, sessions signed in any other way end.
 */
export async function leaveHomeGym(
  client: PoolClient,
  accountId: string,
  organizationId: string,
  next: GymUsingLogin,
): Promise<void> {
  const moved = await client.query(
    `update pilot.accounts set organization_id = $3, role = $4, active_flag = active_flag and $5, updated_at = now()
      where account_id = $1 and organization_id = $2`,
    [accountId, organizationId, next.organization_id, next.role, next.active],
  );
  const needed = requiredCredentialFor({ role: next.role });
  if (moved.rowCount && needed !== 'magic_link') {
    await client.query(
      `update pilot.session_tokens set revoked_at = now()
        where account_id = $1 and revoked_at is null and sign_in_method is distinct from $2`,
      [accountId, needed],
    );
  }
}

/**
 * Makes this gym the login's home, for a login no other gym uses but whose home
 * is still another's. The deletion trigger withdraws children in the home gym.
 */
export async function makeHomeGym(client: PoolClient, accountId: string, organizationId: string): Promise<void> {
  await client.query(
    `update pilot.accounts set organization_id = $2, role = 'parent', updated_at = now()
      where account_id = $1 and organization_id <> $2`,
    [accountId, organizationId],
  );
}

/** Ends the login's use of this gym: its membership here, and every session in this gym. */
export async function endUseOfGym(client: PoolClient, accountId: string, organizationId: string): Promise<void> {
  await client.query(
    `update pilot.organization_memberships set active_flag = false, updated_at = now()
      where account_id = $1 and organization_id = $2`,
    [accountId, organizationId],
  );
  await client.query(
    `update pilot.session_tokens set revoked_at = now()
      where account_id = $1 and organization_id = $2 and revoked_at is null`,
    [accountId, organizationId],
  );
}

/**
 * What goes with the guardian record to the gym's own closed login: the record,
 * the profile, and everything that hangs on the membership, which would be
 * deleted with it (each has a foreign key onto the membership, on delete
 * cascade). guardianLeavesOneGym.pg.test.ts fails if one is added and not here.
 */
const MOVES: ReadonlyArray<readonly [table: string, column: string]> = [
  ['parents', 'account_id'],
  ['account_profiles', 'account_id'],
  ['coach_development_goals', 'coach_account_id'],
  ['coach_development_activities', 'coach_account_id'],
  ['email_alert_switches', 'account_id'],
  ['email_alert_sends', 'account_id'],
  ['labeller_credentials', 'account_id'],
  ['push_alert_sends', 'account_id'],
];

/**
 * Puts this gym's side of the login on a new login of its own that nobody can
 * sign in to, and returns that login's id for the caller to mark deleted.
 *
 * WHY A SECOND LOGIN. Deletion is a mark on pilot.accounts: the trigger that
 * withdraws a last guardian's children, every screen that leaves a deleted
 * guardian out, and the purge a year later all go by it. The login itself
 * cannot carry the mark while another gym uses it. So this gym's guardian
 * record, profile and membership go to one that can, and all of those work as
 * they do for any deleted guardian, for this gym only.
 *
 * WHAT STAYS under the login they used, until the purge: what they wrote or read
 * here. The purge finds it through the closed login's id and clears this gym's
 * rows as an ordinary deletion's would be (purgeOneGymsSide in
 * pilot-cleanup-deleted-data.mjs). Where a table's guard would refuse that, the
 * deletion is refused instead (NOT_CLEARABLE): never half a purge.
 *
 * A browser's push address is not moved, so it is deleted with the membership
 * row: the person may turn push on again in the other gym, on that browser.
 *
 * The new login holds no name, email or credential.
 */
export async function giveGymItsOwnLogin(
  client: PoolClient,
  accountId: string,
  organizationId: string,
  next: GymUsingLogin,
): Promise<string> {
  // The children first, then the guardian record: the order an intake save takes
  // them in. The deletion's trigger reaches the children last.
  await client.query(
    `select 1 from pilot.athletes
      where organization_id = $1 and athlete_id = any($2::text[])
      order by athlete_id
        for no key update`,
    [organizationId, await readOnClient(client, () => linkedAthleteIdsIncludingAdults(organizationId, accountId))],
  );
  for (const [table, writers] of Object.entries(NOT_CLEARABLE)) {
    const written = await client.query(
      `select 1 from pilot.${table} where organization_id = $2 and $1 in (${writers.join(', ')}) limit 1`,
      [accountId, organizationId],
    );
    if (written.rowCount) {
      throw new ConflictError(
        'Conflict: this guardian cannot be deleted yet. Messages, goals or marks of theirs in this gym could not be cleared afterwards. Nothing was changed.',
        'GUARDIAN_RECORDS_NOT_CLEARABLE',
      );
    }
  }
  const closed = await client.query<{ account_id: string }>(
    `insert into pilot.accounts (account_id, auth_provider, role, organization_id, is_platform_owner, active_flag)
     values ('closed-' || md5($1) || '-' || $3, 'ppbf_local', 'parent', $2, false, false)
     returning account_id`,
    [accountId, organizationId, randomUUID().slice(0, 8)],
  );
  const closedId = closed.rows[0].account_id;
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag, created_at, updated_at)
     select $3, organization_id, role, false, created_at, now()
       from pilot.organization_memberships where account_id = $1 and organization_id = $2`,
    [accountId, organizationId, closedId],
  );
  for (const [table, column] of MOVES) {
    await client.query(
      `update pilot.${table} set ${column} = $3 where organization_id = $2 and ${column} = $1`,
      [accountId, organizationId, closedId],
    );
  }
  await leaveHomeGym(client, accountId, organizationId, next);
  await endUseOfGym(client, accountId, organizationId);
  // The membership itself is the copy above now. Left here as an ended one, it
  // would keep a guardian this gym deleted on its people page.
  await client.query(
    'delete from pilot.organization_memberships where account_id = $1 and organization_id = $2',
    [accountId, organizationId],
  );
  return closedId;
}
