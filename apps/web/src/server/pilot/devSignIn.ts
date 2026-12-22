import { createHash, timingSafeEqual } from 'node:crypto';

import { parse as parseConnectionString } from 'pg-connection-string';

import { homeMembershipRoleSql, LABELLING_MODE_MINUTES, sessionCredentialFits, type SignInMethod } from './auth';
import { writePilotAuditEvent } from './audit';
import type { AuthProvider } from './authProviders';
import type { PilotRole } from './contracts';
import { passwordLoginPermitted, requiredCredentialFor } from './credentialPolicy';
import { withTransaction } from './db';
import { accountDeletedSql, isDeletedAccount, type AccountDeletionFlag } from './deletedAccountSignIn';
import { createOpaqueToken, hashToken } from './security';
import { computeSessionExpiry } from './sessionPolicy';

/**
 * STAGING-ONLY DEVELOPMENT SIGN-IN (owner, 2026-12-22: "let do the back door
 * while we are developing the app we will close it later"). How to open and
 * close it: docs/current/STAGING_DEV_SIGN_IN.md.
 *
 * It mints the same pilot.session_tokens row and cookie a real sign-in does,
 * for an allowlisted test account, so an automated browser can sign in to
 * staging without a mailbox or a PIN. It must never work on production, which
 * holds real athletes, minors among them (owner's hard floor: authorization,
 * minors' privacy). So every gate below fails closed and the route answers a
 * bare 404 for every refusal.
 *
 * STAGING IS IDENTIFIED BY TWO FACTS PRODUCTION CANNOT HAVE, both required:
 *   1. CONTAINER_APP_NAME is 'app-ppbf-staging'. Azure Container Apps sets it
 *      to the app's own resource name (learn.microsoft.com, "Built-in
 *      environment variables"); production's app is app-ppbf-production, and
 *      the release workflows already treat that name as the target guard
 *      (apply-migrations.yml, "Resolve Database Connection").
 *   2. The database this process connects to is the staging one: database
 *      ppbf_staging on a ppbf-pg-staging-* server (docs/current/
 *      PRODUCTION_STATE.json; production is postgres on ppbf-pg-195892). The
 *      connection string is the pool's own (db.ts), read with pg's own parser,
 *      so this is what the session would be written to, not what the process
 *      calls itself (the same reasoning as credentialPolicy.ts
 *      pinLoginPermitted).
 * Copying the PPBF_DEV_SIGNIN_* variables onto production changes neither.
 *
 * NO REPO-WIDE TEST-ACCOUNT MARKER EXISTS (the cleanup tool's TEST_ID_PATTERNS
 * cover only switched-off logins, and gate_ fixtures only the deploy gate), so
 * the accounts are named in PPBF_DEV_SIGNIN_ACCOUNT_IDS, and optionally their
 * gyms in PPBF_DEV_SIGNIN_ORGANIZATION_IDS. A platform owner, or an account
 * with master SHADOW access, is refused even when named.
 */

export const DEV_SIGNIN_SECRET_HEADER = 'x-ppbf-dev-signin-secret';
export const STAGING_CONTAINER_APP_NAME = 'app-ppbf-staging';
export const STAGING_DATABASE_NAME = 'ppbf_staging';
const STAGING_DATABASE_HOST = /^ppbf-pg-staging-[a-z0-9-]+\.postgres\.database\.azure\.com$/;
export const MIN_SECRET_BYTES = 32;
/** An expiry further ahead than this is refused, so the door cannot be propped open for years. */
export const MAX_EXPIRY_AHEAD_MS = 31 * 24 * 60 * 60 * 1000;
/**
 * A dev session ends this long before the door closes: one labelling mode
 * (OD-2026-10-03-001 H7, 60 minutes from its start, not shortened), so a
 * labelling mode started from a dev session still ends by the door's expiry.
 * A door closer than this to its expiry counts as closed.
 */
export const DEV_SESSION_DOOR_MARGIN_MS = LABELLING_MODE_MINUTES * 60 * 1000;
/** ISO 8601 with a time and an explicit zone: a date alone or a zoneless time is ambiguous. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
/**
 * Query parameters that would name a target other than the URL's own: pg lets
 * ?host= and ?port= override the URL (pg-connection-string parse), and libpq
 * reads ?hostaddr=. Refused whatever their value or case, as
 * scripts/lib/postgres-write-target.mjs does (Q5 A on #2398); database and
 * dbname with them, though pg reads the path today.
 */
const TARGET_QUERY_PARAMETERS = new Set(['host', 'hostaddr', 'port', 'database', 'dbname']);

export type DevSignInRefusal =
  | 'not_staging' | 'disabled' | 'expiry_unset' | 'expired' | 'expiry_too_close' | 'expiry_too_far' | 'secret_unset'
  | 'allowlist_unset' | 'rate_limited' | 'bad_secret' | 'no_account_id' | 'not_allowlisted'
  | 'unknown_or_inactive_account' | 'deleted_account' | 'platform_admin' | 'no_organization'
  | 'organization_not_active' | 'organization_not_allowlisted' | 'master_shadow_access' | 'no_membership'
  | 'credential_mismatch';

type Env = Record<string, string | undefined>;

export interface DevSignInConfig {
  secret: string;
  expiresAt: Date;
  accountIds: ReadonlySet<string>;
  /** Null when PPBF_DEV_SIGNIN_ORGANIZATION_IDS is unset: no gym limit beyond the accounts'. */
  organizationIds: ReadonlySet<string> | null;
}

function idList(value: string | undefined): Set<string> {
  return new Set((value ?? '').split(',').map((id) => id.trim()).filter(Boolean));
}

/** Fact 1 and fact 2 above. Reads the environment only; touches no database. */
export function isStagingRuntime(env: Env): boolean {
  if (env.CONTAINER_APP_NAME !== STAGING_CONTAINER_APP_NAME) return false;
  const connectionString = env.AZURE_POSTGRES_CONNECTION_STRING ?? '';
  try {
    const queryStart = connectionString.indexOf('?');
    if (queryStart >= 0) {
      const query = new URLSearchParams(connectionString.slice(queryStart + 1).split('#')[0]);
      for (const name of query.keys()) {
        if (TARGET_QUERY_PARAMETERS.has(name.trim().toLowerCase())) return false;
      }
    }
    // pg's own parser (pg/lib/connection-parameters.js), so the host and
    // database compared are the ones the pool connects to: a leading space,
    // a doubled slash or a trailing dot reads differently there than in URL.
    const target = parseConnectionString(connectionString);
    return typeof target.host === 'string'
      && STAGING_DATABASE_HOST.test(target.host.toLowerCase())
      && target.database === STAGING_DATABASE_NAME;
  } catch {
    return false;
  }
}

/** Gates (a) to (d) and the allowlist's presence: everything decided before the caller is read. */
export function readDevSignInConfig(
  env: Env,
  now: Date,
): { ok: true; config: DevSignInConfig } | { ok: false; reason: DevSignInRefusal } {
  const refuse = (reason: DevSignInRefusal) => ({ ok: false as const, reason });
  if (!isStagingRuntime(env)) return refuse('not_staging');
  if (env.PPBF_DEV_SIGNIN_ENABLED !== 'true') return refuse('disabled');

  const expiryText = env.PPBF_DEV_SIGNIN_EXPIRES_AT?.trim() ?? '';
  const expiresAt = new Date(expiryText);
  if (!ISO_INSTANT.test(expiryText) || Number.isNaN(expiresAt.getTime())) return refuse('expiry_unset');
  if (expiresAt.getTime() <= now.getTime()) return refuse('expired');
  if (expiresAt.getTime() - DEV_SESSION_DOOR_MARGIN_MS <= now.getTime()) return refuse('expiry_too_close');
  if (expiresAt.getTime() - now.getTime() > MAX_EXPIRY_AHEAD_MS) return refuse('expiry_too_far');

  const secret = env.PPBF_DEV_SIGNIN_SECRET?.trim() ?? '';
  if (Buffer.byteLength(secret, 'utf8') < MIN_SECRET_BYTES) return refuse('secret_unset');

  const accountIds = idList(env.PPBF_DEV_SIGNIN_ACCOUNT_IDS);
  if (accountIds.size === 0) return refuse('allowlist_unset');
  // Optional. Absent, any gym; present at all -- even empty, only spaces or
  // only commas -- it must name a gym, or the door stays shut (review of PR
  // #2968, finding 4: an empty value must never lift the restriction).
  const organizationIds = env.PPBF_DEV_SIGNIN_ORGANIZATION_IDS === undefined ? null : idList(env.PPBF_DEV_SIGNIN_ORGANIZATION_IDS);
  if (organizationIds?.size === 0) return refuse('allowlist_unset');

  return { ok: true, config: { secret, expiresAt, accountIds, organizationIds } };
}

/** Constant time whatever the lengths: both sides are hashed to 32 bytes first. */
export function devSignInSecretMatches(provided: string | null, expected: string): boolean {
  const given = provided?.trim() ?? '';
  if (!given || !expected) return false;
  const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * The sign_in_method this account's own sign-in would record, or null when the
 * account could not sign in that way at all. Never stronger than the home
 * role's credential (credentialPolicy.ts). A parent gets 'password', not
 * 'magic_link': only a magic-link session may set a password
 * (parentPassword.ts), and this door must not leave a lasting credential.
 */
export function devSessionMethod(account: {
  role: PilotRole;
  membershipRole: PilotRole;
  authProvider: AuthProvider;
  isPlatformOwner: boolean;
}): SignInMethod | null {
  if (!sessionCredentialFits({
    homeRole: account.role,
    sessionRole: account.membershipRole,
    isPlatformOwner: account.isPlatformOwner,
  })) return null;
  const credential = requiredCredentialFor({ role: account.role });
  if (credential === 'pin') return account.authProvider === 'ppbf_local' ? 'pin' : null;
  if (account.authProvider === 'ppbf_local') return null;
  if (credential === 'microsoft') return account.authProvider === 'microsoft' ? 'microsoft' : null;
  return passwordLoginPermitted({ role: account.role }) && passwordLoginPermitted({ role: account.membershipRole })
    ? 'password'
    : 'magic_link';
}

interface LockedAccountRow extends AccountDeletionFlag {
  account_id: string;
  role: PilotRole;
  organization_id: string | null;
  is_platform_owner: boolean;
  auth_provider: AuthProvider;
  active_flag: boolean;
  has_master_shadow_access: boolean;
  membership_role: PilotRole | null;
}

export type DevMintResult =
  | {
    ok: true;
    token: string;
    expiresAt: Date;
    signInMethod: SignInMethod;
    principal: { accountId: string; role: PilotRole; organizationId: string };
  }
  | { ok: false; reason: DevSignInRefusal };

/**
 * Mints the session and its audit row in one transaction, against the account
 * row locked FOR UPDATE and its organization FOR SHARE, as
 * parentPasswordSignIn.ts does: a deletion, deactivation, role change or
 * suspension either waits for this session (and then revokes it) or is seen
 * here. If the audit row cannot be written, no session exists.
 */
export async function mintDevSession(
  accountId: string,
  door: Pick<DevSignInConfig, 'expiresAt' | 'organizationIds'>,
): Promise<DevMintResult> {
  return withTransaction(async (client) => {
    const account = (await client.query<LockedAccountRow>(
      `select a.account_id, a.role, a.organization_id, a.is_platform_owner, a.auth_provider, a.active_flag,
              a.has_master_shadow_access,
              ${accountDeletedSql('a')} as account_deleted,
              ${homeMembershipRoleSql('a')} as membership_role
         from pilot.accounts a
        where a.account_id = $1
          for update`,
      [accountId],
    )).rows[0];
    const refuse = (reason: DevSignInRefusal) => ({ ok: false as const, reason });

    if (!account) return refuse('unknown_or_inactive_account');
    if (account.is_platform_owner || account.role === 'platform_owner' || account.membership_role === 'platform_owner') {
      return refuse('platform_admin');
    }
    // Master SHADOW access reaches across gyms' SHADOW data: not for a test door.
    if (account.has_master_shadow_access) return refuse('master_shadow_access');
    if (isDeletedAccount(account)) return refuse('deleted_account');
    if (!account.active_flag) return refuse('unknown_or_inactive_account');
    const organizationId = account.organization_id;
    if (!organizationId) return refuse('no_organization');
    if (door.organizationIds && !door.organizationIds.has(organizationId)) return refuse('organization_not_allowlisted');
    const organization = (await client.query<{ status: string | null }>(
      'select o.status from pilot.organizations o where o.organization_id = $1 for share',
      [organizationId],
    )).rows[0];
    if (organization?.status !== 'active') return refuse('organization_not_active');
    if (!account.membership_role) return refuse('no_membership');

    const signInMethod = devSessionMethod({
      role: account.role,
      membershipRole: account.membership_role,
      authProvider: account.auth_provider,
      isPlatformOwner: account.is_platform_owner,
    });
    if (!signInMethod) return refuse('credential_mismatch');

    const token = createOpaqueToken();
    // least(now + 24 hours, door expiry - 60 minutes): a labelling mode can
    // start only while this session is live and lasts 60 minutes (H7), so it
    // too ends by the door's expiry (App Overwatch, PR #2968 round 3b).
    const normal = computeSessionExpiry();
    const lastEnd = new Date(door.expiresAt.getTime() - DEV_SESSION_DOOR_MARGIN_MS);
    const expiresAt = normal.getTime() < lastEnd.getTime() ? normal : lastEnd;
    const tokenHash = hashToken(token);
    await client.query(
      `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
       values ($1, $2, $3, $4, $5)`,
      [tokenHash, account.account_id, organizationId, expiresAt, signInMethod],
    );
    await writePilotAuditEvent({
      event_type: 'dev_signin',
      actor_account_id: account.account_id,
      actor_role: account.membership_role,
      organization_id: organizationId,
      entity_type: 'account',
      entity_id: account.account_id,
      details: {
        outcome: 'issued',
        sign_in_method: signInMethod,
        session_expires_at: expiresAt.toISOString(),
        // Finds the row (token_hash like '<prefix>%') without storing a credential.
        session_token_hash_prefix: tokenHash.slice(0, 16),
      },
    }, client);

    return {
      ok: true as const,
      token,
      expiresAt,
      signInMethod,
      principal: { accountId: account.account_id, role: account.membership_role, organizationId },
    };
  });
}
