import type { PoolClient } from 'pg';

import { writePilotAuditEvent } from './audit';
import { MUST_ACCEPT_FIRST, upsertOrganizationMembership, type PilotPrincipal } from './auth';
import type { AuthProvider } from './authProviders';
import type { PilotRole } from './contracts';
import { query, withTransaction } from './db';
import { accountDeletedSql } from './deletedAccountSignIn';
import { ConflictError, NotFoundError } from './errors';
import { gymOpensTo, gymRefusal } from './gymSwitch';
import { GUARDIAN_IN_ANOTHER_GYM_SQL } from './gymUsingLogin';
import { createVolunteer } from './volunteers';

/**
 * Adding someone who already has a login (GYM2_PLAN.md 1c). Each gym's admin may
 * (OD-2026-12-30-001), and so may the platform owner, in any gym. Either way the
 * person is in that gym only once they accept (OD-2026-12-31-001 and -002). A row of pilot.gym_invitations is a question that is
 * still open and gives no access; the membership is written by the person's own
 * answer and by nothing here before it. Any other write of their membership in
 * that gym closes the question (the table's migration, a trigger).
 */

/** What a gym's own admin may ask for. Not a parent: a guardian's login is used in one gym until a deletion can clear one gym's side of it. */
const ASKABLE_ROLES = ['coach', 'staff', 'volunteer'] as const;
export const isAskableRole = (role: string): role is (typeof ASKABLE_ROLES)[number] => (ASKABLE_ROLES as readonly string[]).includes(role);

/** What the platform owner may ask for (OD-2026-12-31-002), and so all that an answer can accept. */
const OWNER_ASKABLE_ROLES = ['organization_admin', 'board', 'coach', 'staff', 'volunteer'] as const;
export type InvitedRole = (typeof OWNER_ASKABLE_ROLES)[number];
export const isOwnerAskableRole = (role: string): role is InvitedRole => (OWNER_ASKABLE_ROLES as readonly string[]).includes(role);

/** One answer whether it was answered, taken back, or was never there. */
export const INVITATION_GONE = 'That invitation is no longer open.';

const normal = (email: string) => email.trim().toLowerCase();

/** A login that can be asked at all: not deleted, and neither an athlete's nor the platform owner's. */
const askableLoginSql = `not ${accountDeletedSql('a')} and not a.is_platform_owner
  and a.role not in ('platform_owner', 'athlete') and a.athlete_id is null and a.auth_provider <> 'ppbf_local'`;

/**
 * The gym's record of a question to someone who is not its own: by the address
 * its admin typed, never the login's id, which is not this gym's to hold. Kept
 * out of SHADOW's activity feed for the same reason.
 */
const questionRecord = (organizationId: string, email: string, action: string, role: PilotRole) => ({
  organization_id: organizationId,
  entity_type: 'gym_invitation',
  entity_id: email,
  details: { action, role },
  shadow_mirror: false,
});

/** Before the table's migration has reached a database (42P01), nobody has been asked. */
async function noneBeforeTheTable<T>(rows: Promise<T[]>): Promise<T[]> {
  return rows.catch((error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === '42P01') return [];
    throw error;
  });
}

/**
 * Asks the person, found by their address or (by the platform owner) by their
 * login, to join that gym. Which gym and which role the asker may ask for is
 * the route's to check. False when no login there can be asked: the caller then gives its one neutral refusal, which
 * does not say why. Asking again replaces the open question.
 *
 * A login that is switched off is asked like any other, though it cannot answer
 * until it is on. Refusing it would tell this gym, asked twice, when another
 * one switched the person off. Only the platform owner is told (`loginOff`).
 */
export async function askToJoin(
  asker: PilotPrincipal,
  organizationId: string,
  who: { loginEmail: string } | { accountId: string },
  role: InvitedRole,
): Promise<{ loginOff: boolean } | false> {
  const [column, value] = 'accountId' in who ? ['a.account_id', who.accountId] : ['lower(a.login_email)', normal(who.loginEmail)];
  return withTransaction(async (client) => {
    // Held first, so an answer to the last question is either in by now, and
    // seen below, or waits and finds this one.
    const login = (await client.query<{ account_id: string; email: string | null; at_home: boolean; askable: boolean; off: boolean }>(
      `select a.account_id, lower(a.login_email) as email, a.organization_id = $1 as at_home, (${askableLoginSql}) as askable, not a.active_flag as off
         from pilot.accounts a where ${column} = $2 for no key update`,
      [organizationId, value],
    )).rows[0];
    if (!login) return false;
    const here = await client.query(
      'select 1 from pilot.organization_memberships where account_id = $1 and organization_id = $2 and active_flag',
      [login.account_id, organizationId],
    );
    if (here.rows.length > 0) {
      throw new ConflictError('This person is already in this gym.', 'ALREADY_IN_THIS_GYM');
    }
    // The question goes to an address, so a login without one cannot be asked.
    const { email } = login;
    if (login.at_home || !login.askable || !email) return false;
    const asked = await client.query(
      `insert into pilot.gym_invitations (organization_id, account_id, invited_email, role, invited_by_account_id)
       select o.organization_id, $2, $3, $4, $5 from pilot.organizations o where o.organization_id = $1 and o.status = 'active'
       on conflict (organization_id, account_id) do update
         set invited_email = excluded.invited_email, role = excluded.role,
             invited_by_account_id = excluded.invited_by_account_id, invited_at = now()`,
      [organizationId, login.account_id, email, role, asker.accountId],
    );
    if (asked.rowCount !== 1) return false;
    await writePilotAuditEvent({
      event_type: 'create',
      actor_account_id: asker.accountId,
      actor_role: asker.role,
      ...questionRecord(organizationId, email, 'gym_invitation_sent', role),
    }, client);
    return { loginOff: login.off };
  });
}

export interface SentInvitation {
  login_email: string;
  role: PilotRole;
  invited_at: Date;
}

/** The gym's open questions, its own and the platform owner's to join it, by address alone: nothing else about the person is this gym's yet. */
export async function listSentInvitations(organizationId: string): Promise<SentInvitation[]> {
  return noneBeforeTheTable(query<SentInvitation>(
    `select invited_email as login_email, role, invited_at
       from pilot.gym_invitations where organization_id = $1 order by invited_at desc, invited_email`,
    [organizationId],
  ));
}

/** Takes a question back. False when none was open. */
async function takeBack(by: PilotPrincipal, organizationId: string, who: { loginEmail: string } | { accountId: string }): Promise<boolean> {
  const [column, value] = 'accountId' in who ? ['account_id', who.accountId] : ['invited_email', normal(who.loginEmail)];
  return withTransaction(async (client) => {
    const gone = await client.query<{ role: PilotRole; invited_email: string }>(
      `delete from pilot.gym_invitations where organization_id = $1 and ${column} = $2 returning role, invited_email`,
      [organizationId, value],
    );
    for (const { role, invited_email: email } of gone.rows) {
      await writePilotAuditEvent({
        event_type: 'update',
        actor_account_id: by.accountId,
        actor_role: by.role,
        ...questionRecord(organizationId, email, 'gym_invitation_withdrawn', role),
      }, client);
    }
    return gone.rows.length > 0;
  });
}

export async function withdrawInvitation(admin: PilotPrincipal, loginEmail: string): Promise<void> {
  if (!(await takeBack(admin, admin.organizationId, { loginEmail }))) throw new NotFoundError(INVITATION_GONE);
}

/**
 * A volunteer's login and their line on the volunteer roster go together, as in
 * an ordinary invite (staffProvisioning.ts), by the address until the gym
 * writes their name. Once: an existing line is left as it is.
 */
async function putOnVolunteerRoster(client: PoolClient, organizationId: string, accountId: string, fullName: string): Promise<void> {
  const onRoster = await client.query('select 1 from pilot.volunteers where organization_id = $1 and account_id = $2', [organizationId, accountId]);
  if (onRoster.rows.length > 0) return;
  await createVolunteer({
    organizationId, accountId, fullName, roleFocus: null, availability: null, certificationStatus: null, backgroundCheckStatus: null,
  }, client);
}

export type OwnerMembershipResult =
  | { done: 'set'; thisGymOnly: boolean; loginOff: boolean }
  /** `loginOff`: they cannot answer until the login is switched on. */
  | { done: 'asked'; role: InvitedRole; loginOff: boolean }
  | { done: 'taken_back' };

/**
 * The platform owner sets someone's membership of a gym: one rule for both his
 * forms, by address and by login. Someone another open gym has is asked
 * (OD-2026-12-31-002). Off, for someone only asked, takes the question back; he
 * has no other way to, and the gym may have no admin yet.
 */
export async function setMembershipOrAsk(
  owner: PilotPrincipal,
  organizationId: string,
  accountId: string,
  role: PilotRole,
  activeFlag: boolean,
): Promise<OwnerMembershipResult> {
  if (!activeFlag && await takeBack(owner, organizationId, { accountId })) return { done: 'taken_back' };
  try {
    const set = await upsertOrganizationMembership(accountId, organizationId, role, activeFlag, {
      event_type: 'update',
      actor_account_id: owner.accountId,
      actor_role: owner.role,
      organization_id: organizationId,
      entity_type: 'organization_membership',
      entity_id: `${organizationId}:${accountId}`,
      details: { action: 'manage_organization_membership', role, active_flag: activeFlag },
    });
    if (activeFlag && role === 'volunteer') {
      await withTransaction(async (client) => {
        const login = await client.query<{ login_email: string | null }>('select lower(login_email) as login_email from pilot.accounts where account_id = $1 for no key update', [accountId]);
        await putOnVolunteerRoster(client, organizationId, accountId, login.rows[0]?.login_email ?? accountId);
      });
    }
    return { done: 'set', ...set };
  } catch (error) {
    // 'admin' is the old word for the same seat.
    const wanted = role === 'admin' ? 'organization_admin' : role;
    if (error instanceof ConflictError && error.code === MUST_ACCEPT_FIRST && isOwnerAskableRole(wanted)) {
      const asked = await askToJoin(owner, organizationId, { accountId }, wanted);
      if (asked) return { done: 'asked', role: wanted, loginOff: asked.loginOff };
    }
    throw error;
  }
}

/** The login with that address, in whichever gym. For the platform owner alone. */
export async function accountIdByLoginEmail(loginEmail: string): Promise<string | null> {
  const found = await query<{ account_id: string }>('select account_id from pilot.accounts where lower(login_email) = $1', [normal(loginEmail)]);
  return found[0]?.account_id ?? null;
}

export interface OpenInvitation {
  organization_id: string;
  name: string;
  role: PilotRole;
}

/** The questions put to the signed-in person, at the address they have now. */
export async function listOpenInvitations(principal: PilotPrincipal): Promise<OpenInvitation[]> {
  return noneBeforeTheTable(query<OpenInvitation>(
    `select o.organization_id, o.organization_name as name, i.role
       from pilot.gym_invitations i
       join pilot.organizations o on o.organization_id = i.organization_id and o.status = 'active'
       join pilot.accounts a on a.account_id = i.account_id and lower(a.login_email) = i.invited_email and a.active_flag and ${askableLoginSql}
      where i.account_id = $1
      order by lower(o.organization_name), o.organization_id`,
    [principal.accountId],
  ));
}

/**
 * The person's own answer, in one transaction with what it does. Yes needs the
 * sign-in that role would need to open the gym (gymSwitch.ts), so nobody is
 * put in a gym they could not then enter, and a session on a weaker sign-in
 * cannot take a stronger role. `role` is the one they were shown: a question
 * the gym has since changed is not the one they answered. A refusal leaves the
 * question open.
 */
export async function answerInvitation(principal: PilotPrincipal, organizationId: string, role: string, accept: boolean): Promise<void> {
  await withTransaction(async (client) => {
    // The account, then its membership: the order every membership writer takes them in.
    const login = (await client.query<{ home_role: PilotRole; is_platform_owner: boolean; auth_provider: AuthProvider; login_email: string }>(
      `select a.role as home_role, a.is_platform_owner, a.auth_provider, lower(a.login_email) as login_email
         from pilot.accounts a where a.account_id = $1 and a.active_flag and ${askableLoginSql} for share`,
      [principal.accountId],
    )).rows[0];
    const gym = await client.query(
      `select 1 from pilot.organizations where organization_id = $1 and status = 'active' for share`,
      [organizationId],
    );
    // Two answers at once meet here: the second waits for the first, then finds nothing.
    const asked = login && gym.rows.length > 0
      ? (await client.query<{ role: PilotRole }>(
        'delete from pilot.gym_invitations where organization_id = $1 and account_id = $2 and invited_email = $3 and role = $4 returning role',
        [organizationId, principal.accountId, login.login_email, role],
      )).rows[0]
      : undefined;
    if (!login || !asked || !isOwnerAskableRole(asked.role)) {
      throw new NotFoundError(INVITATION_GONE);
    }

    if (accept) {
      const verdict = gymOpensTo(login, principal.signInMethod, asked.role, false);
      if (!verdict.opens) throw gymRefusal(verdict, 'accept');
      const guardian = await client.query<{ elsewhere: boolean }>(
        `select ${GUARDIAN_IN_ANOTHER_GYM_SQL} as elsewhere`,
        [principal.accountId, organizationId],
      );
      if (guardian.rows[0].elsewhere) {
        throw new ConflictError(
          'Your login is a parent\'s at another gym, and a parent\'s login cannot be used in two gyms yet. Nothing was changed.',
          'GUARDIAN_IN_ANOTHER_GYM',
        );
      }
      // A seat this gym switched off comes back in the role asked for. One that
      // is on was given some other way, and then this is no longer the question.
      const joined = await client.query(
        `insert into pilot.organization_memberships as om (account_id, organization_id, role, active_flag)
         values ($1, $2, $3, true)
         on conflict (account_id, organization_id) do update
           set role = excluded.role, active_flag = true, updated_at = now()
         where not om.active_flag`,
        [principal.accountId, organizationId, asked.role],
      );
      if (joined.rowCount !== 1) throw new NotFoundError(INVITATION_GONE);
      if (asked.role === 'volunteer') await putOnVolunteerRoster(client, organizationId, principal.accountId, login.login_email);
    }
    if (!accept) {
      // Someone who said no is still not this gym's: no login id, theirs as the one who answered included.
      await writePilotAuditEvent({
        event_type: 'update',
        actor_account_id: null,
        actor_role: null,
        ...questionRecord(organizationId, login.login_email, 'gym_invitation_declined', asked.role),
      }, client);
      return;
    }
    // The gym's record of who joined, by their own hand. It does not say where they came from.
    await writePilotAuditEvent({
      event_type: 'create',
      actor_account_id: principal.accountId,
      actor_role: asked.role,
      organization_id: organizationId,
      entity_type: 'account',
      entity_id: principal.accountId,
      details: { action: 'gym_invitation_accepted', role: asked.role },
    }, client);
  });
}
