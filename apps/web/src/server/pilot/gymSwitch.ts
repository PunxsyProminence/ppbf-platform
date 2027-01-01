import type { PoolClient } from 'pg';

import { writePilotAuditEvent } from './audit';
import { sessionCredentialFits, visitingSessionFits, type PilotPrincipal, type SignInMethod } from './auth';
import type { AuthProvider } from './authProviders';
import type { PilotRole } from './contracts';
import { passwordLoginPermitted, requiredCredentialFor } from './credentialPolicy';
import { query, withTransaction } from './db';
import { accountDeletedSql, isDeletedAccount } from './deletedAccountSignIn';
import { ForbiddenError } from './errors';
import { createOpaqueToken, hashToken } from './security';

/**
 * One login, more than one gym (OD-2026-12-28-001; GYM2_PLAN.md 1c): which gyms
 * the signed-in person can open, and the move from one to another.
 *
 * A switch is a sign-in to the other gym on the credential already given. So it
 * asks two questions and both must say yes: may this session act in the role held
 * there (auth.ts visitingSessionFits, which readSession asks again on every
 * request), and is the way it was signed in enough for that role. The second is
 * stricter: a parent's password is not a coach's credential.
 */

/** The one answer for a gym that is not the caller's to open. It must not say which reason, or whether the gym exists. */
export const GYM_NOT_OPEN = 'That gym cannot be opened with this sign-in.';

export interface OwnGym {
  organization_id: string;
  name: string;
  role: PilotRole;
  current: boolean;
  /** The sign-in that role needs when this session's is not enough; null when the gym can be opened now. */
  sign_in_needed: 'microsoft' | 'magic_link' | null;
}

interface LoginFacts {
  home_role: PilotRole;
  is_platform_owner: boolean;
  auth_provider: AuthProvider;
}

type Verdict = { opens: true } | { opens: false; needs: 'microsoft' | 'magic_link' | null };

const NOT_OPEN: Verdict = { opens: false, needs: null };

/**
 * Whether this session may act as `role` in another gym than the one it is in,
 * and when not, whether that is only a matter of how it signed in. `atHome`:
 * the other gym is the login's home, where the home role decides, as
 * readSession will on the next request.
 */
export function gymOpensTo(login: LoginFacts, method: SignInMethod | null | undefined, role: PilotRole, atHome: boolean): Verdict {
  // An athlete signs in with a PIN and has one gym; readSession ends a local login's session under any other role.
  if (login.auth_provider === 'ppbf_local' || login.home_role === 'athlete' || role === 'athlete') return NOT_OPEN;
  // The owner's email is checked at sign-in only when the home role is the owner's.
  if (role === 'platform_owner' && (!login.is_platform_owner || login.home_role !== 'platform_owner')) return NOT_OPEN;

  const needed = requiredCredentialFor({ role });
  if (needed === 'pin') return NOT_OPEN;
  const pairing = { homeRole: login.home_role, sessionRole: role, isPlatformOwner: login.is_platform_owner };
  const fits = atHome ? sessionCredentialFits(pairing) : visitingSessionFits({ ...pairing, signInMethod: method ?? null });
  const signedInWell = method === 'microsoft'
    || (needed === 'magic_link' && (method === 'magic_link' || (method === 'password' && passwordLoginPermitted({ role }))));
  return fits && signedInWell ? { opens: true } : { opens: false, needs: needed };
}

/** Said only about a gym the caller is an active member of, or has been asked to join. */
export function gymRefusal(verdict: Verdict, then: 'switch' | 'accept' = 'switch'): ForbiddenError {
  if (verdict.opens || !verdict.needs) return new ForbiddenError(GYM_NOT_OPEN);
  if (verdict.needs === 'magic_link') {
    return new ForbiddenError(`Your role at that gym needs the emailed sign-in link. Sign in again with it, then ${then}.`, 'GYM_NEEDS_EMAIL_LINK');
  }
  return new ForbiddenError(`Your role at that gym needs a Microsoft sign-in. Sign in again with Microsoft, then ${then}.`, 'GYM_NEEDS_MICROSOFT');
}

/** The caller's own gyms, the one this session is in included. A gym that would only answer GYM_NOT_OPEN is left out. */
export async function listOwnGyms(principal: PilotPrincipal): Promise<OwnGym[]> {
  const rows = await query<LoginFacts & { organization_id: string; name: string; role: PilotRole; at_home: boolean }>(
    `select o.organization_id, o.organization_name as name, om.role,
            a.role as home_role, a.is_platform_owner, a.auth_provider, a.organization_id = o.organization_id as at_home
       from pilot.organization_memberships om
       join pilot.organizations o on o.organization_id = om.organization_id and o.status = 'active'
       join pilot.accounts a on a.account_id = om.account_id and a.active_flag = true and not ${accountDeletedSql('a')}
      where om.account_id = $1 and om.active_flag = true
      order by lower(o.organization_name), o.organization_id`,
    [principal.accountId],
  );
  return rows.flatMap(({ organization_id, name, role, at_home: atHome, ...login }) => {
    const current = organization_id === principal.organizationId;
    const verdict = gymOpensTo(login, principal.signInMethod, role, atHome);
    if (!current && !verdict.opens && !verdict.needs) return [];
    return [{ organization_id, name, role, current, sign_in_needed: current || verdict.opens ? null : verdict.needs }];
  });
}

export interface GymSwitchMint {
  token: string;
  organizationId: string;
  role: PilotRole;
  /** Whole seconds the session has left, by the database clock. */
  secondsLeft: number;
}

async function readTarget(client: PoolClient, accountId: string, organizationId: string): Promise<PilotRole | null> {
  // Locked until the new session is written, so a gym that ends the membership
  // now either stops this switch or finds its session to revoke.
  const found = await client.query<{ role: PilotRole }>(
    `select om.role
       from pilot.organization_memberships om
       join pilot.organizations o on o.organization_id = om.organization_id
      where om.account_id = $1 and om.organization_id = $2 and om.active_flag = true and o.status = 'active'
        for share of om, o`,
    [accountId, organizationId],
  );
  return found.rows[0]?.role ?? null;
}

/**
 * Moves this session to another of the caller's gyms, in one transaction: the
 * current row is revoked and the next is copied from it in SQL, so it ends when
 * the old one would have and records the same sign-in, at the time it was made. A refusal rolls back,
 * and the caller is still signed in where they were. The account's lock is the
 * one every new session row takes (auth.ts LOCK_ACCOUNT_SHARE_SQL).
 */
export async function switchGym(principal: PilotPrincipal, organizationId: string): Promise<GymSwitchMint> {
  const token = createOpaqueToken();
  return withTransaction(async (client) => {
    const login = (await client.query<LoginFacts & { active_flag: boolean; account_deleted: boolean; home_organization_id: string | null }>(
      `select a.role as home_role, a.is_platform_owner, a.auth_provider, a.active_flag, a.organization_id as home_organization_id, ${accountDeletedSql('a')} as account_deleted
         from pilot.accounts a where a.account_id = $1 for share`,
      [principal.accountId],
    )).rows[0];
    const role = await readTarget(client, principal.accountId, organizationId);

    // Two switches at once meet here: the second waits for the first, then finds the row revoked.
    const ended = await client.query<{ sign_in_method: SignInMethod | null }>(
      `update pilot.session_tokens set revoked_at = now()
        where token_hash = $1 and account_id = $2 and organization_id = $3
          and revoked_at is null and expires_at > clock_timestamp()
          and sign_in_method is distinct from 'labelling_pin'
        returning sign_in_method`,
      [hashToken(principal.sessionToken), principal.accountId, principal.organizationId],
    );
    if (ended.rowCount !== 1) {
      throw new Error('Unauthorized');
    }
    if (!login || !login.active_flag || isDeletedAccount(login) || !role) {
      throw new ForbiddenError(GYM_NOT_OPEN);
    }
    const verdict = gymOpensTo(login, ended.rows[0].sign_in_method, role, organizationId === login.home_organization_id);
    if (!verdict.opens) {
      throw gymRefusal(verdict);
    }

    const minted = await client.query<{ seconds_left: number }>(
      // Its age goes with it: a sign-in by emailed link proves the inbox for
      // some minutes only (parentPassword.ts), and a switch proves nothing new.
      `insert into pilot.session_tokens (token_hash, account_id, organization_id, created_at, expires_at, sign_in_method)
       select $1, account_id, $2, created_at, expires_at, sign_in_method from pilot.session_tokens where token_hash = $3
       returning greatest(0, floor(extract(epoch from expires_at - now())))::int as seconds_left`,
      [hashToken(token), organizationId, hashToken(principal.sessionToken)],
    );
    // In the transaction: nobody enters a gym without its own record saying so.
    // It does not say where they came from; that gym's name is not this one's to read.
    await writePilotAuditEvent({
      event_type: 'login',
      actor_account_id: principal.accountId,
      actor_role: role,
      organization_id: organizationId,
      entity_type: 'account',
      entity_id: principal.accountId,
      details: { action: 'gym_switch' },
    }, client);
    return { token, organizationId, role, secondsLeft: minted.rows[0].seconds_left };
  });
}
