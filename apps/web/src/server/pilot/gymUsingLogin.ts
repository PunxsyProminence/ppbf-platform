import type { PoolClient } from 'pg';

import type { PilotRole } from './contracts';
import { requiredCredentialFor } from './credentialPolicy';
import { accountDeletedSql } from './deletedAccountSignIn';

// Which other gym uses a login, and the steps for a login that leaves one gym and
// stays in another. On their own, so that signing in, inviting or switching
// someone does not load what a deletion must know (loginLeavesGym.ts).

export interface GymUsingLogin {
  organization_id: string;
  role: PilotRole;
  /** False for one of its staff that gym switched off. */
  active: boolean;
}

/**
 * Another gym that still uses the login, or null: an active membership, one of
 * its staff it switched off and can switch on again, or a guardian record that
 * names it. The longest-standing membership first; it is the one the login's home
 * moves to (leaveHomeGym).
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
 * Login `a`'s place at home (`m`) went off with the whole login, by the platform
 * owner's Account Status: the gym did not let them go, and Restore gives the
 * place back. Whose word was last there is asked of the audit trail, since the
 * flags cannot say. Membership Off, or the gym's own switch, ends the place.
 */
const PAUSED_AT_HOME_SQL = `(
  m.organization_id = a.organization_id and not a.active_flag
  and (select e.details->>'action' from pilot.audit_events e
        where e.organization_id = m.organization_id
          and ((e.entity_type = 'account' and e.entity_id = a.account_id and e.details->>'action' in
                 ('disable_user', 'reactivate_user', 'organization_admin_deactivate_account', 'organization_admin_reactivate_account'))
            or (e.entity_type = 'organization_membership' and e.entity_id = m.organization_id || ':' || a.account_id
                and e.details->>'action' = 'manage_organization_membership'))
        order by e.audit_id desc limit 1) = 'disable_user')`;

/**
 * Another gym that has the login as one of its people now, or null; an open one
 * first, and with `openOnly` no other. Narrower than otherGymUsingLogin: that
 * one asks who would lose something by a deletion, this one whose person it is,
 * whether or not the login is switched off as a whole.
 */
export async function gymUsingLoginNow(
  client: PoolClient,
  accountId: string,
  organizationId: string,
  { openOnly }: { openOnly: boolean },
): Promise<GymUsingLogin | null> {
  const found = await client.query<GymUsingLogin>(
    `select m.organization_id, m.role, true as active
       from pilot.organization_memberships m
       join pilot.organizations o on o.organization_id = m.organization_id and (o.status = 'active' or not $3::boolean)
       join pilot.accounts a on a.account_id = m.account_id and not ${accountDeletedSql('a')}
      where m.account_id = $1 and m.organization_id <> $2 and (m.active_flag or ${PAUSED_AT_HOME_SQL})
      order by (o.status = 'active') desc, m.created_at, m.organization_id
      limit 1`,
    [accountId, organizationId, openOnly],
  );
  return found.rows[0] ?? null;
}

/**
 * Whether login $1 is a guardian's in a gym other than $2. Such a login joins no
 * second gym yet (GYM2_PLAN.md, 1c, says what that waits for).
 */
export const GUARDIAN_IN_ANOTHER_GYM_SQL = `(
  exists (select 1 from pilot.organization_memberships
           where account_id = $1 and organization_id <> $2 and role = 'parent' and active_flag)
  or exists (select 1 from pilot.parents where account_id = $1 and organization_id <> $2))`;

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
