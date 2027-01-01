import type { PoolClient } from 'pg';

import type { PilotRole } from './contracts';
import { refuseIfLoginDeleted } from './deletedAccountSignIn';
import { ConflictError } from './errors';
import { endUseOfGym, leaveHomeGym, otherGymUsingLogin } from './gymUsingLogin';

// A coach one gym switches off stays on in the other: Jason, OD-2026-12-30-001.
// He was asked about coaches; that staff and volunteers go the same way is this
// file's reading, not his ruling.

/** The roles a gym's admin may switch in a login another gym also uses. An athlete's login belongs to one gym. */
const SWITCHED_BY_ROLE: readonly PilotRole[] = ['coach', 'staff', 'volunteer'];

/** Says nothing of the other gym, or of who switched it off. */
const notSwitchedOnHere = () => new ConflictError(
  'Conflict: this login cannot be switched back on here. Ask the platform owner. Nothing was changed.',
  'LOGIN_NOT_SWITCHED_ON',
);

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
 * a sign-in opens the home gym; so it does when the home is a gym that has
 * closed. Otherwise a login that is off stays off. The gym is not told, because
 * the reason is another's.
 */
export async function switchInThisGymOnly(
  client: PoolClient,
  accountId: string,
  organizationId: string,
  activeFlag: boolean,
): Promise<boolean> {
  // The login's row first, as every neighbour takes it. FOR UPDATE, because its
  // home may move (upsertOrganizationMembership in auth.ts says why no weaker).
  const login = (await client.query<{ visiting: boolean; home_closed: boolean; active_flag: boolean; owner_or_athlete: boolean }>(
    `select organization_id <> $2 as visiting, active_flag,
            exists (select 1 from pilot.organizations o where o.organization_id = accounts.organization_id and o.status <> 'active') as home_closed,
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
    throw notSwitchedOnHere();
  }
  await client.query(
    `update pilot.organization_memberships set active_flag = true, updated_at = now()
      where account_id = $1 and organization_id = $2`,
    [accountId, organizationId],
  );
  // Off while still switched on here: the login was switched off as a whole.
  const wentOffGymByGym = !login.active_flag && !here.active_flag && !other?.active;
  // On, but its home is a gym that has closed: a sign-in opens the home gym, so it would open nothing.
  const stranded = login.active_flag && login.visiting && login.home_closed;
  if (stranded || (wentOffGymByGym && !(await platformSwitchedOff(client, accountId)))) {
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
 * Was the platform owner's last word on this login to switch it off, from
 * either page that does it (platform/users/status, and
 * platform/organizations/memberships, which sets the whole login's flag when no
 * other gym has the person)? The
 * login's own flag cannot say who cleared it, so the audit trail is asked.
 */
export async function platformSwitchedOff(client: PoolClient, accountId: string): Promise<boolean> {
  const last = await client.query<{ off: boolean }>(
    `select coalesce(details->>'action' = 'disable_user' or details->>'active_flag' = 'false', false) as off
       from pilot.audit_events
      where (entity_type = 'account' and entity_id = $1 and details->>'action' in ('disable_user', 'reactivate_user'))
         or (entity_type = 'organization_membership' and entity_id = organization_id || ':' || $1
             and details->>'action' = 'manage_organization_membership'
             -- One gym's side alone, while another had them: no word on the login.
             and details->>'this_gym_only' is distinct from 'true')
      order by audit_id desc limit 1`,
    [accountId],
  );
  return last.rows[0]?.off === true;
}

/**
 * For a gym's re-invite, which switches the login on: refuses one the platform
 * owner switched off while another gym uses it, or it would open there too. A
 * login only this gym uses is as before: its admin may.
 */
export async function refuseIfPlatformSwitchedOff(client: PoolClient, accountId: string, organizationId: string): Promise<void> {
  if ((await otherGymUsingLogin(client, accountId, organizationId)) && (await platformSwitchedOff(client, accountId))) {
    throw notSwitchedOnHere();
  }
}
