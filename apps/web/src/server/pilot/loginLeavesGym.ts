import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import type { PilotRole } from './contracts';
import { requiredCredentialFor } from './credentialPolicy';
import { readOnClient } from './db';
import { refuseIfLoginDeleted } from './deletedAccountSignIn';
import { ConflictError } from './errors';
import { linkedAthleteIdsIncludingAdults } from './guardianAccess';

// ONE LOGIN, TWO GYMS (GYM-2 step 1c). Jason, 2026-12-28 (OD-2026-12-28-002): a
// gym can only remove a person from itself, and the login goes away once no gym
// uses it. These are the steps for a login that leaves one gym and stays in
// another. Each runs in the caller's transaction, after the caller has locked
// the login's pilot.accounts row FOR UPDATE: two gyms letting go of one login at
// once queue on it, and the second finds no gym left and closes the login.

export interface GymUsingLogin {
  organization_id: string;
  role: PilotRole;
  /** False for one of its staff that gym switched off. */
  active: boolean;
}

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
 * Another gym that still uses the login, or null: an active membership, one of
 * its staff it switched off and can switch on again, or a guardian record that
 * names it. The longest-standing membership first; it is
 * the one the login's home moves to (leaveHomeGym).
 */
export async function otherGymUsingLogin(
  client: PoolClient,
  accountId: string,
  organizationId: string,
): Promise<GymUsingLogin | null> {
  const found = await client.query<GymUsingLogin>(
    `select organization_id, role, active_flag as active from (
       select m.organization_id, m.role, 0 as after, m.active_flag, m.created_at
         from pilot.organization_memberships m
        where m.account_id = $1 and m.organization_id <> $2 and (m.active_flag or m.role <> 'parent')
       union all
       select p.organization_id, 'parent', 1, true, p.created_at
         from pilot.parents p
        where p.account_id = $1 and p.organization_id <> $2
     ) as other
     order by after, active_flag desc, created_at, organization_id
     limit 1`,
    [accountId, organizationId],
  );
  return found.rows[0] ?? null;
}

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
 * WHAT STAYS under the login they used: what they wrote or read here. Those
 * tables refuse a change of author (family threads, replies, goals, reads), and
 * the audit trail is who did what. GYM2_PLAN.md, 1c, says what the purge must
 * learn about them before a guardian can join a second gym.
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

/** The roles a gym's admin may switch in a login another gym also uses. An athlete's login belongs to one gym. */
const SWITCHED_BY_ROLE: readonly PilotRole[] = ['coach', 'staff', 'volunteer'];

/**
 * A gym switches one of its own people off, or back on, when the login is not
 * this gym's alone: another gym uses it, or its home is another gym. Only this
 * gym's membership and sessions change. Answers false, having written nothing,
 * when the login is this gym's alone: the caller then switches the login itself.
 *
 * Off: the home moves if it was here, as for a guardian's deletion. When the
 * other gym has switched them off too, the login goes off with it.
 *
 * On: the login itself comes back only when the gyms, one after the other,
 * switched it off: no gym has them active, and the platform owner's last word
 * on the login was not to switch it off. Then this gym becomes its home, since
 * a sign-in opens the home gym. Otherwise a login that is off stays off. The
 * gym is not told, because the reason is another's.
 */
export async function switchInThisGymOnly(
  client: PoolClient,
  accountId: string,
  organizationId: string,
  activeFlag: boolean,
): Promise<boolean> {
  // The login's row first, as every neighbour takes it. FOR UPDATE, because its
  // home may move (upsertOrganizationMembership in auth.ts says why no weaker).
  const login = (await client.query<{ visiting: boolean; active_flag: boolean; owner_or_athlete: boolean }>(
    `select organization_id <> $2 as visiting, active_flag,
            (is_platform_owner or role in ('platform_owner', 'athlete') or athlete_id is not null) as owner_or_athlete
       from pilot.accounts where account_id = $1 for update`,
    [accountId, organizationId],
  )).rows[0];
  if (!login) return false;
  const other = await otherGymUsingLogin(client, accountId, organizationId);
  if (!login.visiting && !other?.organization_id) return false;

  const here = (await client.query<{ role: PilotRole; active_flag: boolean }>(
    'select role, active_flag from pilot.organization_memberships where account_id = $1 and organization_id = $2',
    [accountId, organizationId],
  )).rows[0];
  // Not one of this gym's people, or the login has only its home here: as before.
  if (!here) return false;
  await refuseIfLoginDeleted(client, accountId, null);
  if (login.owner_or_athlete || !SWITCHED_BY_ROLE.includes(here.role)) {
    throw new Error('Forbidden: an organization admin can deactivate coach, staff or volunteer accounts only');
  }

  if (!activeFlag) {
    if (other) await leaveHomeGym(client, accountId, organizationId, other);
    await endUseOfGym(client, accountId, organizationId);
    return true;
  }

  // A guardian is used in one gym until one login can switch between gyms: the
  // rule upsertOrganizationMembership holds. Worded to say nothing of the other.
  const guardianElsewhere = await client.query(
    `select 1 from pilot.organization_memberships
      where account_id = $1 and organization_id <> $2 and role = 'parent' and active_flag
     union all
     select 1 from pilot.parents where account_id = $1 and organization_id <> $2`,
    [accountId, organizationId],
  );
  if (!here.active_flag && guardianElsewhere.rows.length > 0) {
    throw new ConflictError(
      'Conflict: this login cannot be switched back on here. Ask the platform owner. Nothing was changed.',
      'LOGIN_NOT_SWITCHED_ON',
    );
  }
  await client.query(
    `update pilot.organization_memberships set active_flag = true, updated_at = now()
      where account_id = $1 and organization_id = $2`,
    [accountId, organizationId],
  );
  // Off while still switched on here: the login was switched off as a whole.
  const wentOffGymByGym = !login.active_flag && !here.active_flag && !other?.active;
  if (wentOffGymByGym && !(await platformSwitchedOff(client, accountId))) {
    await client.query(
      `update pilot.accounts set organization_id = $2, role = $3, active_flag = true, updated_at = now()
        where account_id = $1`,
      [accountId, organizationId, here.role],
    );
    // None should be open. One written while the login went off must not wake up.
    await client.query(
      'update pilot.session_tokens set revoked_at = now() where account_id = $1 and revoked_at is null',
      [accountId],
    );
  }
  return true;
}

/**
 * Was the platform owner's last word on this login to switch it off
 * (platform/users/status)? The login's own flag cannot say who cleared it, so
 * the audit trail is asked.
 */
async function platformSwitchedOff(client: PoolClient, accountId: string): Promise<boolean> {
  const last = await client.query<{ off: boolean }>(
    `select details->>'action' = 'disable_user' as off from pilot.audit_events
      where entity_type = 'account' and entity_id = $1 and details->>'action' in ('disable_user', 'reactivate_user')
      order by audit_id desc limit 1`,
    [accountId],
  );
  return last.rows[0]?.off === true;
}
