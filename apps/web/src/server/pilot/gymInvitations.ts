import { writePilotAuditEvent } from './audit';
import type { PilotPrincipal } from './auth';
import type { AuthProvider } from './authProviders';
import type { PilotRole } from './contracts';
import { query, withTransaction } from './db';
import { accountDeletedSql } from './deletedAccountSignIn';
import { ConflictError, NotFoundError } from './errors';
import { gymOpensTo, gymRefusal } from './gymSwitch';
import { GUARDIAN_IN_ANOTHER_GYM_SQL } from './gymUsingLogin';

/**
 * Adding someone who already has a login (GYM2_PLAN.md 1c). Each gym's admin may
 * (OD-2026-12-30-001), and the person is in that gym only once they accept
 * (OD-2026-12-31-001). A row of pilot.gym_invitations is a question that is
 * still open and gives no access; the membership is written by the person's own
 * answer and by nothing here before it.
 */

/** What may be asked for today. Not a parent: a guardian's login is used in one gym until a deletion can clear one gym's side of it. */
const ASKABLE_ROLES = ['coach', 'staff'] as const;
export type AskableRole = (typeof ASKABLE_ROLES)[number];
export const isAskableRole = (role: string): role is AskableRole => (ASKABLE_ROLES as readonly string[]).includes(role);

/** One answer whether it was answered, taken back, or was never there. */
export const INVITATION_GONE = 'That invitation is no longer open.';

const normal = (email: string) => email.trim().toLowerCase();

/** A login that can be asked at all: one that can sign in, and is neither an athlete's nor the platform owner's. */
const askableLoginSql = `a.active_flag and not ${accountDeletedSql('a')} and not a.is_platform_owner
  and a.role not in ('platform_owner', 'athlete') and a.athlete_id is null and a.auth_provider <> 'ppbf_local'`;

/**
 * Asks the person at that address to join the admin's gym. False when no login
 * there can be asked: the caller then gives its one neutral refusal, which
 * does not say why. Asking again replaces the open question.
 */
export async function askToJoin(admin: PilotPrincipal, loginEmail: string, role: AskableRole): Promise<boolean> {
  return withTransaction(async (client) => {
    const here = await client.query(
      `select 1 from pilot.accounts a
         join pilot.organization_memberships om on om.account_id = a.account_id and om.organization_id = $1 and om.active_flag
        where lower(a.login_email) = $2`,
      [admin.organizationId, normal(loginEmail)],
    );
    if (here.rows.length > 0) {
      throw new ConflictError('This person is already in your gym.', 'ALREADY_IN_THIS_GYM');
    }
    const asked = await client.query<{ account_id: string }>(
      `insert into pilot.gym_invitations (organization_id, account_id, invited_email, role, invited_by_account_id)
       select o.organization_id, a.account_id, $2, $3, $4
         from pilot.accounts a
         join pilot.organizations o on o.organization_id = $1 and o.status = 'active'
        where lower(a.login_email) = $2 and a.organization_id <> $1 and ${askableLoginSql}
       on conflict (organization_id, account_id) do update
         set invited_email = excluded.invited_email, role = excluded.role,
             invited_by_account_id = excluded.invited_by_account_id, invited_at = now()
       returning account_id`,
      [admin.organizationId, normal(loginEmail), role, admin.accountId],
    );
    if (asked.rows.length === 0) return false;
    await writePilotAuditEvent({
      event_type: 'create',
      actor_account_id: admin.accountId,
      actor_role: admin.role,
      organization_id: admin.organizationId,
      entity_type: 'account',
      entity_id: asked.rows[0].account_id,
      details: { action: 'gym_invitation_sent', role },
    }, client);
    return true;
  });
}

export interface SentInvitation {
  login_email: string;
  role: PilotRole;
  invited_at: Date;
}

/** The gym's open questions, by the address its admin typed: nothing else about the person is this gym's yet. */
export async function listSentInvitations(organizationId: string): Promise<SentInvitation[]> {
  return query<SentInvitation>(
    `select invited_email as login_email, role, invited_at
       from pilot.gym_invitations where organization_id = $1 order by invited_at desc, invited_email`,
    [organizationId],
  );
}

export async function withdrawInvitation(admin: PilotPrincipal, loginEmail: string): Promise<void> {
  await withTransaction(async (client) => {
    const gone = await client.query<{ account_id: string; role: PilotRole }>(
      'delete from pilot.gym_invitations where organization_id = $1 and invited_email = $2 returning account_id, role',
      [admin.organizationId, normal(loginEmail)],
    );
    if (gone.rows.length === 0) throw new NotFoundError(INVITATION_GONE);
    for (const row of gone.rows) {
      await writePilotAuditEvent({
        event_type: 'update',
        actor_account_id: admin.accountId,
        actor_role: admin.role,
        organization_id: admin.organizationId,
        entity_type: 'account',
        entity_id: row.account_id,
        details: { action: 'gym_invitation_withdrawn', role: row.role },
      }, client);
    }
  });
}

export interface OpenInvitation {
  organization_id: string;
  name: string;
  role: PilotRole;
}

/** The questions put to the signed-in person, at the address they have now. */
export async function listOpenInvitations(principal: PilotPrincipal): Promise<OpenInvitation[]> {
  return query<OpenInvitation>(
    `select o.organization_id, o.organization_name as name, i.role
       from pilot.gym_invitations i
       join pilot.organizations o on o.organization_id = i.organization_id and o.status = 'active'
       join pilot.accounts a on a.account_id = i.account_id and lower(a.login_email) = i.invited_email and ${askableLoginSql}
      where i.account_id = $1
      order by lower(o.organization_name), o.organization_id`,
    [principal.accountId],
  );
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
         from pilot.accounts a where a.account_id = $1 and ${askableLoginSql} for share`,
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
    if (!login || !asked || !isAskableRole(asked.role)) {
      throw new NotFoundError(INVITATION_GONE);
    }

    if (accept) {
      const verdict = gymOpensTo(login, principal.signInMethod, asked.role);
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
      // A seat this gym switched off comes back in the role asked for; one that is on is left as it is.
      await client.query(
        `insert into pilot.organization_memberships as om (account_id, organization_id, role, active_flag)
         values ($1, $2, $3, true)
         on conflict (account_id, organization_id) do update
           set role = excluded.role, active_flag = true, updated_at = now()
         where not om.active_flag`,
        [principal.accountId, organizationId, asked.role],
      );
    }
    // The gym's record of who joined, by their own hand. It does not say where they came from.
    await writePilotAuditEvent({
      event_type: accept ? 'create' : 'update',
      actor_account_id: principal.accountId,
      actor_role: asked.role,
      organization_id: organizationId,
      entity_type: 'account',
      entity_id: principal.accountId,
      details: { action: accept ? 'gym_invitation_accepted' : 'gym_invitation_declined', role: asked.role },
    }, client);
  });
}
