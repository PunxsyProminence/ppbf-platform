import type { NextRequest } from 'next/server';
import type { PoolClient } from 'pg';

import { getPilotRoleDestination } from '@/src/shared/pilotRoleRouting';

import { seedDefaultComplianceRules } from './complianceRuleSeeds';
import { seedDefaultDisciplines } from './disciplineSeeds';
import type { AuthProvider } from './authProviders';
import type { PilotRole } from './contracts';
import { pinLoginPermitted, requiredCredentialFor, usesPin } from './credentialPolicy';
import {
  accountDeletedSql,
  deletedLoginConflict,
  isDeletedAccount,
  refuseIfLoginDeleted,
  type AccountDeletionFlag,
} from './deletedAccountSignIn';
import { writePilotAuditEvent, type PilotAuditEvent } from './audit';
import { PILOT_SESSION_COOKIE } from './env';
import { MicrosoftIdentityMismatchError, type MicrosoftDirectoryIdentity } from './federatedAuth';
import { GUARDIAN_IN_ANOTHER_GYM_SQL, endUseOfGym, gymUsingLoginNow, leaveHomeGym } from './gymUsingLogin';
import { clearMicrosoftIdentityTx } from './microsoftIdentityUnbind';
import { isPlatformLibraryOrganization } from './platformLibraryScope';
import { seedDefaultSafetyGates } from './safetyGateSeeds';
import { switchInThisGymOnly } from './switchInGym';
import { seedDefaultClearanceTypes } from './clearanceTypeSeeds';
import { createOpaqueToken, hashPin, hashToken, verifyPin } from './security';
import { computeSessionExpiry, parseRetentionDays, SESSION_TOKEN_RETENTION_DAYS } from './sessionPolicy';
import { isLoopbackPostgresConnectionString, query, queryOne, withTransaction } from './db';
import { ownNameColumns, type OwnNameColumns } from './sessionDisplayName';
import { ConflictError, LoginHeldElsewhereError, ValidationError, loginHeldElsewhereReason } from './errors';
import { DEFAULT_FIRST_LOGIN_PIN, assertChosenPinAllowed, validatePinPolicy } from './pinPolicy';

/**
 * The single Microsoft identity permitted to hold platform ownership.
 *
 * Both the sign-in path and the platform-owner bootstrap resolve the owner
 * through here, so the address that bootstrap writes and the address sign-in
 * accepts cannot drift apart.
 */
export function getPrimaryOwnerEmail(): string {
  return (process.env.PPBF_PRIMARY_OWNER_EMAIL?.trim() || 'admin@punxsyprominence.org').toLowerCase();
}

/**
 * Whether this server process is talking to a loopback database -- the third
 * condition on the BASE-03 offline PIN exception.
 *
 * Read here rather than in credentialPolicy because that module is imported by
 * client components and must stay free of server-only dependencies. It is
 * computed from AZURE_POSTGRES_CONNECTION_STRING directly, which is the same
 * variable db.ts's pool and resolveSslConfig read, so the fence and the
 * connection cannot disagree about which database this is. Not through
 * getAzurePostgresConnectionString: that throws when the variable is unset, and
 * an authorization check must answer, not raise. Unset is not loopback, which
 * is the right answer anyway.
 */
function usingLoopbackDatabase(): boolean {
  return isLoopbackPostgresConnectionString(process.env.AZURE_POSTGRES_CONNECTION_STRING);
}

export interface PilotPrincipal {
  accountId: string;
  role: PilotRole;
  organizationId: string;
  athleteId: string | null;
  sessionToken: string;
  authProvider: AuthProvider;
  hasMasterShadowAccess?: boolean;
  /**
   * True while this account is still on the admin-issued bootstrap PIN.
   * requirePrincipal treats it as a hard stop, so callers never have to
   * remember to check it -- see http.ts.
   *
   * Optional only so the many test fixtures that build a principal by hand do
   * not each have to restate it; resolvePrincipal and both login paths always
   * populate it, and the underlying column is `not null default false`.
   */
  mustChangePin?: boolean;
  /**
   * The server's answer to "may this session authenticate with a PIN", carried
   * so the browser does not have to re-derive it.
   *
   * It cannot re-derive it. `pinLoginPermitted` reads NODE_ENV, the offline
   * runtime flag, whether this process's database connection is loopback, and
   * whether the account holds a board seat -- four facts that must not cross to
   * a client, and three of which a client could not obtain at all. Before
   * BASE-04 the client guessed from the role instead, which is how a session
   * the server had just admitted was refused one layer later.
   *
   * This is an ATTESTATION, not an authorization: it reports a decision already
   * made above, and no client may widen it. Optional only so the many hand-built
   * principal fixtures need not restate it. resolvePrincipal always populates
   * it, and resolvePrincipal is the only source of the session route this fact
   * is read from; the two login paths return principals without it, and no
   * consumer reads it off those.
   */
  pinAuthPermitted?: boolean;
  /**
   * How THIS SESSION was signed in: pilot.session_tokens.sign_in_method.
   * Not the account's provider -- staff provisioning sets auth_provider
   * 'microsoft' on coaches, staff, volunteers and parents who sign in by
   * emailed link or password (audit CL-A7). The privileged gates in http.ts
   * read this. null is a session minted before its sign-in path recorded the
   * method; those gates refuse it. Optional only so hand-built principal
   * fixtures need not restate it.
   */
  signInMethod?: SignInMethod | null;
  /** Only on a session resolved with the name columns (sessionDisplayName.ts). */
  ownName?: OwnNameColumns;
}

/**
 * pilot.session_tokens.sign_in_method, as its check constraint allows.
 * 'labelling_pin' (PUNCH-1 item 4): only resolveLabellingPrincipal admits it.
 */
export type SignInMethod = 'microsoft' | 'magic_link' | 'password' | 'pin' | 'labelling_pin';

/** From resolveLabellingPrincipal; both fields are null for a full session. */
export interface LabellingPrincipal extends PilotPrincipal {
  labellingModeId: string | null;
  /** When the mode ends: the row's expires_at, the same on every row of the mode. */
  expiresAt: Date | null;
}

/**
 * Whether a session signed in under the account's home role may act with
 * `sessionRole`, the membership's. The credential a sign-in demanded was the
 * home role's (every sign-in path asks credentialPolicy about pilot.accounts.role),
 * so the membership role may not need a stronger one: a parent's magic link
 * must not become an organization_admin session, which needs Microsoft. A
 * Microsoft sign-in is enough for a magic-link role; nothing else crosses. A
 * membership naming platform_owner is honoured only for the platform owner's
 * own account row.
 */
export function sessionCredentialFits(input: {
  homeRole: PilotRole;
  sessionRole: PilotRole;
  isPlatformOwner: boolean;
}): boolean {
  if (input.sessionRole === 'platform_owner' && !input.isPlatformOwner) return false;
  if (input.sessionRole === input.homeRole) return true;
  const proven = requiredCredentialFor({ role: input.homeRole });
  const needed = requiredCredentialFor({ role: input.sessionRole });
  return proven === needed || (proven === 'microsoft' && needed === 'magic_link');
}

/**
 * The same question in a gym that is not the login's home. No sign-in lands
 * there: a switch brings the session (gymSwitch.ts), and its row says how it
 * was signed in. So a Microsoft sign-in is taken for what it is, whatever the
 * home role asks for: someone who coaches at home may run another gym, and the
 * Microsoft sign-in is the same one for both roles. Nor is the home role taken
 * for it: a role that needs Microsoft is not opened by a session signed in any
 * other way, or by one that does not say. ('labelling_pin' is the labelling
 * mode's, which only a session that passed here can start.) The roles an
 * emailed link opens are judged by the home role, as at home.
 */
export function visitingSessionFits(input: {
  homeRole: PilotRole;
  sessionRole: PilotRole;
  isPlatformOwner: boolean;
  signInMethod: SignInMethod | null;
}): boolean {
  if (requiredCredentialFor({ role: input.sessionRole }) !== 'microsoft') return sessionCredentialFits(input);
  return (input.signInMethod === 'microsoft' || input.signInMethod === 'labelling_pin')
    && input.homeRole !== 'athlete'
    && (input.sessionRole !== 'platform_owner' || sessionCredentialFits(input));
}

/**
 * The role on the account's ACTIVE membership in its home organization, as a
 * scalar subselect over pilot.accounts `alias`. Every sign-in mints its session
 * in the home organization, and resolvePrincipal reads the session's role from
 * that membership, so the principal a sign-in returns reads it too. Null when
 * there is no active membership; such a session resolves to nobody anyway.
 */
export function homeMembershipRoleSql(alias: string): string {
  return `(select om.role
     from pilot.organization_memberships om
     where om.account_id = ${alias}.account_id
       and om.organization_id = ${alias}.organization_id
       and om.active_flag = true)`;
}

interface AccountRow extends AccountDeletionFlag {
  account_id: string;
  role: PilotRole;
  /** homeMembershipRoleSql: the role the session acts with. */
  membership_role?: PilotRole | null;
  organization_id: string | null;
  is_platform_owner: boolean;
  athlete_id: string | null;
  auth_provider: AuthProvider;
  pin_hash: string | null;
  must_change_pin: boolean;
  active_flag: boolean;
  has_master_shadow_access: boolean;
  organization_status: string | null;
  /** Whether this account holds any seat on its organization's board. */
  holds_board_seat: boolean;
}

interface FederatedAccountRow extends AccountDeletionFlag {
  account_id: string;
  role: PilotRole;
  /** homeMembershipRoleSql: the role the session acts with. */
  membership_role?: PilotRole | null;
  organization_id: string | null;
  is_platform_owner: boolean;
  athlete_id: string | null;
  auth_provider: AuthProvider;
  active_flag: boolean;
  has_master_shadow_access: boolean;
  organization_status: string | null;
  /** CL-A19: the Entra user this account is bound to. Null until its first Microsoft sign-in. */
  microsoft_oid?: string | null;
  microsoft_tid?: string | null;
}

// Taken on the account a new session row is written for (labelling start and
// switch; Microsoft sign-in takes the same row lock with a read of its own), in
// the same transaction and before that row is written. A master SHADOW grant's
// UPDATE of the same account row conflicts with it, so the two serialize: a
// grant that comes second waits for the new row to commit and then revokes it
// with the rest; a grant that comes first commits before the new row is
// written (review of PR #2968, rounds 4 to 6).
const LOCK_ACCOUNT_SHARE_SQL = 'select 1 from pilot.accounts where account_id = $1 for share';

async function revokeAllSessionsForAccountTx(client: PoolClient, accountId: string): Promise<void> {
  await client.query(
    'update pilot.session_tokens set revoked_at = now() where account_id = $1 and revoked_at is null',
    [accountId],
  );
}

async function assignOrganizationMembershipTx(
  client: PoolClient,
  accountId: string,
  organizationId: string,
  role: PilotRole,
): Promise<void> {
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     values ($1, $2, $3, true)
     on conflict (account_id, organization_id) do update
       set role = excluded.role,
           active_flag = true,
           updated_at = now()`,
    [accountId, organizationId, role],
  );
}

// A throwaway scrypt hash that no PIN is known to match, so a login for an
// account with no usable hash still pays one scrypt verification. Without it
// "no such account" answered before any hashing while "live account, wrong
// PIN" paid a full scrypt, and the gap in response time told an outside
// caller which sign-in IDs are real. Built once per process, on first need;
// the promise is cached so concurrent first calls share one hash. Nothing
// relies on it never matching: every branch that uses it rejects anyway.
let dummyPinHashPromise: Promise<string> | null = null;

function dummyPinHash(): Promise<string> {
  if (!dummyPinHashPromise) {
    const pending = hashPin(createOpaqueToken());
    dummyPinHashPromise = pending;
    // A failed hash is not cached: the next login tries again rather than
    // every later unknown-account login rejecting with the same error.
    pending.catch(() => {
      if (dummyPinHashPromise === pending) {
        dummyPinHashPromise = null;
      }
    });
  }
  return dummyPinHashPromise;
}

export async function loginWithAccountIdAndPin(accountId: string, pin: string): Promise<{ principal: PilotPrincipal; token: string } | null> {
  const data = await queryOne<AccountRow>(
    `select
       a.account_id,
       a.role,
       a.organization_id,
       a.is_platform_owner,
       a.athlete_id,
       a.auth_provider,
       a.pin_hash,
       a.must_change_pin,
       a.active_flag,
       ${accountDeletedSql('a')} as account_deleted,
       a.has_master_shadow_access,
       o.status as organization_status,
       ${homeMembershipRoleSql('a')} as membership_role,
       -- A scalar subselect, not a join: a person may hold more than one seat,
       -- so joining pilot.board_seats would multiply this account row and
       -- change what queryOne returns. exists answers the only question the
       -- credential policy asks -- any seat at all -- and returns one row.
       -- No is_primary filter: sharing a seat is still holding one. No active
       -- or revoked filter: the table has no such column, and a seat is given
       -- up by deleting the row.
       exists (
         select 1
         from pilot.board_seats bs
         where bs.organization_id = a.organization_id
           and bs.account_id = a.account_id
       ) as holds_board_seat
     from pilot.accounts a
     left join pilot.organizations o on o.organization_id = a.organization_id
     where a.account_id = $1
       and a.auth_provider = 'ppbf_local'`,
    [accountId],
  );

  // Every rejection below logs a reason code (never the PIN) before
  // returning null. Nothing else does: the durable rate-limit bucket this
  // route also checks is deleted once it is more than 15 minutes old
  // (rateLimit.ts), so an attacker spacing guesses out, or spreading them
  // across accounts, previously left zero trace anywhere once that window
  // passed -- no forensic trail for a suspected brute-force against a
  // minor's account.
  //
  // The PIN is checked FIRST, before any of those rejections, so every
  // outcome costs one scrypt verification: an unknown, deleted, inactive,
  // suspended or PIN-less account pays the same one (a PIN-less or unknown
  // one against a throwaway hash). The rejections keep their order and their
  // reason codes; only the timing stops differing.
  const pinIsValid = await verifyPin(pin, data?.pin_hash || await dummyPinHash());

  // Deleted before inactive: an account can be active again and still marked
  // deleted, which is the case this refusal exists for (deletedAccountSignIn.ts).
  if (data && isDeletedAccount(data)) {
    console.warn('pilot-auth login rejected', { accountId, reason: 'deleted_account' });
    return null;
  }

  if (!data?.active_flag) {
    console.warn('pilot-auth login rejected', { accountId, reason: 'unknown_or_inactive_account' });
    return null;
  }

  // No organization means no session. This used to fall back to the
  // deployment's default organization, which would scope the session to an
  // organization the account was never placed in. The column is not null, so
  // this only fires if that constraint is ever lost; it must then refuse.
  const organizationId = data.organization_id;
  if (!organizationId) {
    console.warn('pilot-auth login rejected', { accountId, reason: 'no_organization' });
    return null;
  }
  if (!data.is_platform_owner && data.organization_status && data.organization_status !== 'active') {
    console.warn('pilot-auth login rejected', { accountId, reason: 'organization_not_active' });
    return null;
  }

  if (!data.pin_hash) {
    console.warn('pilot-auth login rejected', { accountId, reason: 'no_pin_set' });
    return null;
  }

  // The former bootstrap credential is published in source and was shared by
  // every athlete. Legacy rows may still hold its hash; it must never mint a
  // session, even when must_change_pin is true. Recovery is the admin's
  // one-time activation-code flow.
  if (pin.trim() === DEFAULT_FIRST_LOGIN_PIN) {
    console.warn('pilot-auth login rejected', { accountId, reason: 'retired_shared_bootstrap_pin' });
    return null;
  }

  if (!pinIsValid) {
    console.warn('pilot-auth login rejected', { accountId, reason: 'wrong_pin' });
    return null;
  }

  // PIN sessions are athlete self-service only. Enforce before creating
  // any session token row so privileged local sessions are never minted.
  //
  // Asks credentialPolicy rather than testing the role here. This check and the
  // login page's default tab used to state the rule separately, and the page
  // had it wrong -- it offered a PIN form to everyone.
  if (!pinLoginPermitted(
    { role: data.role },
    { databaseIsLoopback: usingLoopbackDatabase(), holdsBoardSeat: data.holds_board_seat },
  )) {
    console.warn('pilot-auth login rejected', { accountId, reason: 'role_not_pin_eligible' });
    return null;
  }

  // The session acts with the membership role (resolvePrincipal); the PIN
  // must be a credential that role admits too.
  if (data.membership_role && !sessionCredentialFits({
    homeRole: data.role,
    sessionRole: data.membership_role,
    isPlatformOwner: data.is_platform_owner,
  })) {
    console.warn('pilot-auth login rejected', { accountId, reason: 'membership_role_credential_mismatch' });
    return null;
  }

  const token = createOpaqueToken();
  const tokenHash = hashToken(token);
  const expiresAt = computeSessionExpiry();

  await query(
    `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
     values ($1, $2, $3, $4, 'pin')`,
    [tokenHash, data.account_id, organizationId, expiresAt],
  );

  return {
    token,
    principal: {
      accountId: data.account_id,
      role: data.membership_role ?? data.role,
      organizationId,
      athleteId: data.athlete_id,
      sessionToken: token,
      authProvider: data.auth_provider,
      hasMasterShadowAccess: data.has_master_shadow_access,
      mustChangePin: data.must_change_pin,
      signInMethod: 'pin',
    },
  };
}

// CL-A19: the email found the account; this decides whether the directory user
// presenting it is the one the account belongs to. The first sign-in binds the
// account to the (tid, oid) it presented (trust on first use, no backfill);
// every later one must present the same pair. Runs after every refusal this
// function makes, so an account it turns away is never bound by the attempt,
// and before the session insert, so a refused sign-in leaves no token behind.
// (The callback's own later checks -- seat lookup, destination -- run after
// both; a sign-in they refuse has already bound the user's own pair.)
async function bindMicrosoftIdentity(
  accountId: string,
  organizationId: string,
  row: FederatedAccountRow,
  identity: MicrosoftDirectoryIdentity,
): Promise<void> {
  const refuse = (reason: MicrosoftIdentityMismatchError['reason']) =>
    new MicrosoftIdentityMismatchError(reason, { accountId, organizationId });
  const matches = (stored: { microsoft_oid?: string | null; microsoft_tid?: string | null } | null) =>
    stored?.microsoft_oid === identity.objectId && stored?.microsoft_tid === identity.tenantId;

  if (row.microsoft_oid) {
    if (!matches(row)) throw refuse('oid_mismatch');
    return;
  }

  // Guarded by "still unbound": a sign-in that bound this account after the
  // read above wins, and this one is judged against what it stored.
  let bound: { microsoft_oid: string | null; microsoft_tid: string | null } | null;
  try {
    bound = await queryOne(
      `update pilot.accounts
          set microsoft_oid = $2, microsoft_tid = $3
        where account_id = $1 and microsoft_oid is null
        returning microsoft_oid, microsoft_tid`,
      [accountId, identity.objectId, identity.tenantId],
    );
  } catch (error) {
    // pilot_accounts_microsoft_identity_uq: this directory user already owns another account.
    const code = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined;
    if (code === '23505') throw refuse('bound_to_other_account');
    throw error;
  }
  if (!bound) {
    bound = await queryOne(
      'select microsoft_oid, microsoft_tid from pilot.accounts where account_id = $1',
      [accountId],
    );
  }
  if (!matches(bound)) throw refuse('oid_mismatch');
}

/**
 * CL-A19: a provisioning write that is about to give an account a different
 * login email first clears its Microsoft binding, inside the caller's
 * transaction. The binding says which directory user the account's email
 * belonged to; once the email names someone else, keeping it would refuse the
 * new holder forever and keep admitting the old one through any address of
 * theirs that is re-pointed here. A case-only change keeps the binding: the
 * sign-in lookup is case-insensitive, so it is the same login. Recorded as an
 * 'update' on the account, since the binding is part of the account row. Ends
 * the account's live sessions with it (owner ruling 2026-10-06, "sign out
 * devices"): they belong to the directory user the binding named.
 */
export async function clearMicrosoftIdentityOnLoginEmailChangeTx(
  client: PoolClient,
  accountId: string,
  newLoginEmail: string,
): Promise<boolean> {
  const cleared = await client.query<{ organization_id: string }>(
    `update pilot.accounts
        set microsoft_oid = null, microsoft_tid = null
      where account_id = $1
        and microsoft_oid is not null
        and lower(coalesce(login_email, '')) <> lower($2)
      returning organization_id`,
    [accountId, newLoginEmail],
  );
  const row = cleared.rows[0];
  if (!row) return false;
  await revokeAllSessionsForAccountTx(client, accountId);
  await writePilotAuditEvent({
    event_type: 'update',
    actor_account_id: null,
    actor_role: null,
    organization_id: row.organization_id,
    entity_type: 'account',
    entity_id: accountId,
    details: { change: 'microsoft_identity_cleared', reason: 'login_email_changed' },
  }, client);
  return true;
}

export async function loginWithMicrosoftEmail(
  emailOrUpn: string,
  identity?: MicrosoftDirectoryIdentity,
): Promise<{ principal: PilotPrincipal; token: string } | null> {
  const normalizedEmail = emailOrUpn.trim().toLowerCase();
  if (!normalizedEmail) {
    return null;
  }

  const data = await queryOne<FederatedAccountRow>(
    `select
       a.account_id,
       a.role,
       a.organization_id,
       a.is_platform_owner,
       a.athlete_id,
       a.auth_provider,
       a.active_flag,
       ${accountDeletedSql('a')} as account_deleted,
       a.has_master_shadow_access,
       o.status as organization_status,
       ${homeMembershipRoleSql('a')} as membership_role,
       a.microsoft_oid,
       a.microsoft_tid
     from pilot.accounts a
     left join pilot.organizations o on o.organization_id = a.organization_id
     where lower(a.login_email) = $1
       and a.auth_provider = 'microsoft'`,
    [normalizedEmail],
  );

  // Deleted before inactive, as in the PIN path (deletedAccountSignIn.ts). No
  // reason is logged here: this path logs no refusal, and its account_id is
  // often the person's email address.
  if (!data || isDeletedAccount(data) || !data.active_flag) {
    return null;
  }

  // No organization means no session, as in the PIN path.
  const organizationId = data.organization_id;
  if (!organizationId) {
    return null;
  }
  if (!data.is_platform_owner && data.organization_status && data.organization_status !== 'active') {
    return null;
  }

  // Every reason this sign-in can be refused is decided before a token exists.
  // A refusal that ran after the insert still wrote a pilot.session_tokens row
  // for a session the user was never given.
  if (!getPilotRoleDestination(data.role)) {
    throw new Error('Forbidden: unsupported authenticated role');
  }

  if (data.role === 'platform_owner' && normalizedEmail !== getPrimaryOwnerEmail()) {
    throw new Error('Forbidden: platform owner identity mismatch');
  }

  // The session acts with the membership role (resolvePrincipal), so that
  // role must be one this Microsoft sign-in admits, and a platform_owner
  // membership is asked the same identity question as the account row.
  if (data.membership_role && !sessionCredentialFits({
    homeRole: data.role,
    sessionRole: data.membership_role,
    isPlatformOwner: data.is_platform_owner,
  })) {
    throw new Error('Forbidden: membership role does not fit this sign-in');
  }
  if (data.membership_role === 'platform_owner' && normalizedEmail !== getPrimaryOwnerEmail()) {
    throw new Error('Forbidden: platform owner identity mismatch');
  }

  if (identity) {
    await bindMicrosoftIdentity(data.account_id, organizationId, data, identity);
  }

  const token = createOpaqueToken();
  const tokenHash = hashToken(token);
  const expiresAt = computeSessionExpiry();

  // sign_in_method 'microsoft' is what requireMicrosoftAuthenticatedPrincipal
  // checks; the account's auth_provider alone does not say how it signed in.
  // Under the account-row lock, in one transaction with it, so a master SHADOW
  // grant committing alongside cannot miss this row (PR #2968, round 5). The
  // locking read re-reads what the first read decided on the account row, so a
  // change committed while it waited is the one acted on: a deactivation or a
  // deletion refuses as above, before anything is written, and the principal
  // carries the master SHADOW flag this session starts with (round 6).
  const issued = await withTransaction(async (client) => {
    const locked = (await client.query<{ active_flag: boolean; account_deleted: boolean; has_master_shadow_access: boolean }>(
      `select a.active_flag, ${accountDeletedSql('a')} as account_deleted, a.has_master_shadow_access
         from pilot.accounts a
        where a.account_id = $1
          for share`,
      [data.account_id],
    )).rows[0];
    if (!locked || isDeletedAccount(locked) || !locked.active_flag) {
      return null;
    }
    await client.query(
      `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
       values ($1, $2, $3, $4, 'microsoft')`,
      [tokenHash, data.account_id, organizationId, expiresAt],
    );
    return { hasMasterShadowAccess: locked.has_master_shadow_access };
  });
  if (!issued) {
    return null;
  }

  return {
    token,
    principal: {
      accountId: data.account_id,
      role: data.membership_role ?? data.role,
      organizationId,
      athleteId: data.athlete_id,
      sessionToken: token,
      authProvider: data.auth_provider,
      hasMasterShadowAccess: issued.hasMasterShadowAccess,
      // Microsoft accounts never hold a PIN, so they are never mid-bootstrap.
      mustChangePin: false,
      signInMethod: 'microsoft',
    },
  };
}

// The token_hash a labelling row is stored and found under (4a-m-Q2 A): an
// equality lookup on the plain hash, as every build before 4a-1 does, never
// finds one. pilot_session_tokens_labelling_token_key_check holds it.
const labellingTokenHash = (token: string): string => `labelling:${hashToken(token)}`;

/**
 * THE DEFAULT DENY for a labelling session (PUNCH-1 item 4): every gate reads
 * the session through here, and its query refuses a 'labelling_pin' row.
 * `is distinct from` still admits a null method, and the query reads no
 * column the 4a-m migration added, so it runs before that migration too.
 */
export async function resolvePrincipal(request: NextRequest, withOwnName = false): Promise<PilotPrincipal | null> {
  return (await readSession(request, false, withOwnName))?.principal ?? null;
}

/**
 * resolvePrincipal's lookup and checks, with a labelling session admitted
 * too; a full session resolves as there, mode and end null. Only http.ts's
 * labelling gate may call it (signOutGate.convention.test.ts).
 */
export async function resolveLabellingPrincipal(request: NextRequest): Promise<LabellingPrincipal | null> {
  const read = await readSession(request, true);
  return read && { ...read.principal, labellingModeId: read.labellingModeId, expiresAt: read.expiresAt };
}

async function readSession(
  request: NextRequest,
  admitLabelling: boolean,
  withOwnName = false,
): Promise<{ principal: PilotPrincipal; labellingModeId: string | null; expiresAt: Date | null } | null> {
  const token = request.cookies.get(PILOT_SESSION_COOKIE)?.value;
  if (!token) {
    return null;
  }

  const tokenHash = hashToken(token);

  const row = await queryOne<{
    account_id: string;
    /** The role on the ACTIVE membership in the session's organization. */
    role: PilotRole;
    /** pilot.accounts.role: the account's home role, never the session's. */
    home_role: PilotRole;
    home_organization_id: string | null;
    organization_id: string | null;
    is_platform_owner: boolean;
    athlete_id: string | null;
    auth_provider: AuthProvider;
    active_flag: boolean;
    has_master_shadow_access: boolean;
    must_change_pin: boolean;
    organization_status: string | null;
    /** Whether this account holds a seat on the SESSION organization's board. */
    holds_board_seat: boolean;
    sign_in_method: SignInMethod | null;
    labelling_mode_id: string | null;
    session_expires_at: Date | null;
  } & OwnNameColumns>(
    `select
       ${admitLabelling
    ? 'st.labelling_mode_id, st.expires_at as session_expires_at'
    : 'null as labelling_mode_id, null as session_expires_at'},
       a.account_id,
       -- THE ROLE COMES FROM THE MEMBERSHIP, the row joined below for the
       -- session's own organization. pilot.accounts.role is the account's
       -- HOME role: read here before, it made an account that is
       -- organization_admin at home organization_admin in a session scoped to
       -- a gym where it is a coach (sessionRoleFromMembership.pg.test.ts). The
       -- membership is what that gym granted, so it can never reach further.
       om.role,
       a.role as home_role,
       a.organization_id as home_organization_id,
       coalesce(st.organization_id, a.organization_id) as organization_id,
       a.is_platform_owner,
       a.athlete_id,
       a.auth_provider,
       a.active_flag,
       a.has_master_shadow_access,
       a.must_change_pin,
       o.status as organization_status,
       st.sign_in_method,
       -- Scoped to the SESSION's organization, the same expression the
       -- organization join above uses. A session carrying an explicit
       -- organization must be judged against seats on that board, not on the
       -- account's home one. Scalar subselect for the same reason as the login
       -- query: a join would multiply the session row.
       exists (
         select 1
         from pilot.board_seats bs
         where bs.organization_id = coalesce(st.organization_id, a.organization_id)
           and bs.account_id = a.account_id
       ) as holds_board_seat${withOwnName ? ownNameColumns() : ''}
     from pilot.session_tokens st
     join pilot.accounts a on a.account_id = st.account_id
     left join pilot.organizations o on o.organization_id = coalesce(st.organization_id, a.organization_id)
     join pilot.organization_memberships om
       on om.account_id = a.account_id
      and om.organization_id = coalesce(st.organization_id, a.organization_id)
      and om.active_flag = true
     where st.token_hash ${admitLabelling ? 'in ($1, $2)' : '= $1'}
       and st.revoked_at is null
       and st.expires_at > now()
       -- A session held by an account marked deleted resolves to nobody,
       -- whichever path minted it (deletedAccountSignIn.ts). Not revoked
       -- here: an inactive account's session is not revoked here either.
       and not ${accountDeletedSql('a')}
       ${admitLabelling ? '' : "and st.sign_in_method is distinct from 'labelling_pin'"}`,
    admitLabelling ? [tokenHash, labellingTokenHash(token)] : [tokenHash],
  );

  if (!row?.active_flag) {
    return null;
  }
  // The pairing the 4a-m migration's check holds, failed closed if it ever breaks.
  const labellingModeId = row.labelling_mode_id ?? null;
  if ((row.sign_in_method === 'labelling_pin') !== (labellingModeId !== null)) {
    return null;
  }

  // Fail closed: legacy or pre-deployment privileged local sessions are not
  // valid under athlete-only PIN policy. Revoke the session row immediately
  // so subsequent checks also fail without re-evaluating this branch.
  //
  // This is what made the 19 abandoned platform-owner accounts found in
  // production on 2026-08-07 inert rather than exploitable: every one was
  // ppbf_local with a non-athlete role, so no session they held could survive
  // this branch.
  // Both roles are asked: the session's, and the home role the PIN was
  // issued under. Either one not admitted to a PIN fails the session closed.
  const pinPolicyContext = { databaseIsLoopback: usingLoopbackDatabase(), holdsBoardSeat: row.holds_board_seat };
  if (
    row.auth_provider === 'ppbf_local'
    && (
      !pinLoginPermitted({ role: row.role }, pinPolicyContext)
      || !pinLoginPermitted({ role: row.home_role }, pinPolicyContext)
    )
  ) {
    // A labeller may be a ppbf_local account, so this can be a labelling row.
    await query(
      'update pilot.session_tokens set revoked_at = now() where token_hash = $1 and revoked_at is null',
      [row.sign_in_method === 'labelling_pin' ? labellingTokenHash(token) : tokenHash],
    );
    return null;
  }

  // No organization means no principal, as at sign-in. The membership join
  // above already drops such a row; this keeps the refusal from depending on
  // that join's shape.
  const organizationId = row.organization_id;
  if (!organizationId) {
    return null;
  }
  if (!row.is_platform_owner && row.organization_status && row.organization_status !== 'active') {
    return null;
  }

  // The session was signed in under the home role's credential; the
  // membership role may not need a stronger one (sessionCredentialFits), or in
  // another gym than the home one, than the session itself was signed in with.
  const pairing = { homeRole: row.home_role, sessionRole: row.role, isPlatformOwner: row.is_platform_owner };
  const fits = organizationId === row.home_organization_id
    ? sessionCredentialFits(pairing)
    : visitingSessionFits({ ...pairing, signInMethod: row.sign_in_method ?? null });
  if (!fits) {
    console.warn('pilot-auth session refused: membership role does not fit its sign-in', {
      accountId: row.account_id,
      organizationId,
      homeRole: row.home_role,
      membershipRole: row.role,
    });
    return null;
  }

  // In the home organization the two rows should agree: every app writer sets
  // both. When they do not, the membership still decides (it is that gym's
  // grant); the disagreement is logged so it can be found and repaired.
  if (organizationId === row.home_organization_id && row.role !== row.home_role) {
    console.warn('pilot-auth session role differs from home role', {
      accountId: row.account_id,
      organizationId,
      homeRole: row.home_role,
      membershipRole: row.role,
    });
  }

  const principal: PilotPrincipal = {
    accountId: row.account_id,
    role: row.role,
    organizationId,
    // The home gym's athlete. The same id in another gym is another child's.
    athleteId: organizationId === row.home_organization_id ? row.athlete_id : null,
    sessionToken: token,
    authProvider: row.auth_provider,
    hasMasterShadowAccess: row.has_master_shadow_access,
    mustChangePin: row.must_change_pin,
    // Reaching this line with a ppbf_local session means the branch above
    // already put it to pinLoginPermitted and was answered yes -- an unpermitted
    // one had its token revoked and returned null. So this reports that
    // decision; it does not make a second, weaker one. A microsoft session was
    // never asked the question and does not need the answer.
    pinAuthPermitted: row.auth_provider === 'ppbf_local',
    signInMethod: row.sign_in_method ?? null,
    ...(withOwnName ? { ownName: {
      own_athlete_name: row.own_athlete_name,
      own_parent_name: row.own_parent_name,
      own_staff_name: row.own_staff_name,
      own_login_email: row.own_login_email,
    } } : {}),
  };
  return { principal, labellingModeId, expiresAt: labellingModeId ? row.session_expires_at : null };
}

/** H7 (OD-2026-10-03-001): a labelling mode lasts 60 minutes from its start, and a switch keeps its end. */
export const LABELLING_MODE_MINUTES = 60;
export const LABELLING_MODE_SECONDS = LABELLING_MODE_MINUTES * 60;

export interface LabellingSessionMint {
  token: string;
  labellingModeId: string;
  expiresAt: Date;
}

// Taken by a switch and by an end of the same mode, so neither runs on rows
// the other has written but not yet committed (review A1).
const LOCK_MODE_SQL = "select pg_advisory_xact_lock(hashtext('pilot.labelling_mode|' || $1))";

function labellingModeOf(principal: LabellingPrincipal): string {
  if (!principal.labellingModeId) {
    throw new Error('Forbidden: this is not a labelling session');
  }
  return principal.labellingModeId;
}

/**
 * Starts labelling mode, in one transaction: revokes the caller's full
 * session, then mints a labelling one with a new mode id. Both times come from
 * the database clock, as the 4a-m hour check needs: created_at defaults to
 * now(), and expires_at is now() + 60 minutes in the same statement.
 */
export async function startLabellingMode(principal: PilotPrincipal): Promise<LabellingSessionMint> {
  const token = createOpaqueToken();
  return withTransaction(async (client) => {
    await client.query(LOCK_ACCOUNT_SHARE_SQL, [principal.accountId]);
    const revoked = await client.query(
      `update pilot.session_tokens set revoked_at = now()
        where token_hash = $1 and account_id = $2 and organization_id = $3
          and revoked_at is null and expires_at > clock_timestamp()
          and sign_in_method is distinct from 'labelling_pin'`,
      [hashToken(principal.sessionToken), principal.accountId, principal.organizationId],
    );
    if (revoked.rowCount !== 1) {
      throw new Error('Unauthorized');
    }
    const minted = await client.query<{ labelling_mode_id: string; expires_at: Date }>(
      `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method, labelling_mode_id)
       values ($1, $2, $3, now() + ($4::int * interval '1 minute'), 'labelling_pin', gen_random_uuid())
       returning labelling_mode_id, expires_at`,
      [labellingTokenHash(token), principal.accountId, principal.organizationId, LABELLING_MODE_MINUTES],
    );
    return { token, labellingModeId: minted.rows[0].labelling_mode_id, expiresAt: minted.rows[0].expires_at };
  });
}

/**
 * Hands the tablet to `nextAccountId`, whose labelling PIN the caller has
 * verified. One statement revokes the current row while it is live and mints
 * the next from it: organization, mode id and end time are copied in SQL, so
 * a switch never resets or extends the mode's clock (H7).
 */
export async function switchLabeller(
  current: LabellingPrincipal,
  nextAccountId: string,
): Promise<LabellingSessionMint & { role: PilotRole; secondsLeft: number }> {
  const modeId = labellingModeOf(current);
  const token = createOpaqueToken();
  // Loaded here, not at the top: labellerCredentials imports this module and
  // builds its decoy hash on load, which no other importer of auth.ts should pay.
  const { eligibleLabellerSql } = await import('./labellerCredentials');
  return withTransaction(async (client) => {
    await client.query(LOCK_MODE_SQL, [modeId]);
    await client.query(LOCK_ACCOUNT_SHARE_SQL, [nextAccountId]);
    const minted = await client.query<{ labelling_mode_id: string; expires_at: Date; seconds_left: number }>(
      `with ended as (
         update pilot.session_tokens set revoked_at = now()
          where token_hash = $1 and organization_id = $2 and labelling_mode_id = $3
            and revoked_at is null and expires_at > clock_timestamp()
         returning organization_id, labelling_mode_id, expires_at
       )
       insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method, labelling_mode_id)
       select $4, $5, e.organization_id, e.expires_at, 'labelling_pin', e.labelling_mode_id from ended e
       returning labelling_mode_id, expires_at, greatest(0, floor(extract(epoch from expires_at - now())))::int as seconds_left`,
      [labellingTokenHash(current.sessionToken), current.organizationId, modeId, labellingTokenHash(token), nextAccountId],
    );
    if (minted.rowCount !== 1) {
      throw new Error('Unauthorized: this labelling mode has ended');
    }
    // The picked labeller's role here, for the audit, read in the same
    // transaction under the PIN check's own eligibility: none, no switch.
    const member = await client.query<{ role: PilotRole }>(
      `select om.role from pilot.accounts a
         join pilot.organization_memberships om
           on om.account_id = a.account_id and om.organization_id = $2 and om.active_flag = true
        where a.account_id = $1 and om.role in ('coach', 'organization_admin', 'admin')
          and ${eligibleLabellerSql('$2')}`,
      [nextAccountId, current.organizationId],
    );
    if (member.rows.length !== 1) {
      throw new Error('Forbidden: that person cannot label here');
    }
    const { labelling_mode_id: labellingModeId, expires_at: expiresAt, seconds_left: secondsLeft } = minted.rows[0];
    return { token, labellingModeId, expiresAt, secondsLeft, role: member.rows[0].role };
  });
}

/**
 * Ends the labelling mode the caller's cookie belongs to: every live row of
 * it, so a switch that committed after the caller resolved ends too. The mode
 * comes from the cookie's own row, found under its key even if that switch
 * revoked it. Returns how many rows it revoked.
 */
export async function endLabellingMode(principal: LabellingPrincipal): Promise<number> {
  labellingModeOf(principal);
  return withTransaction(async (client) => {
    const own = await client.query<{ labelling_mode_id: string; organization_id: string | null }>(
      `select labelling_mode_id, organization_id from pilot.session_tokens
        where token_hash = $1 and labelling_mode_id is not null`,
      [labellingTokenHash(principal.sessionToken)],
    );
    if (own.rows.length !== 1) {
      return 0;
    }
    const { labelling_mode_id: modeId, organization_id: organizationId } = own.rows[0];
    await client.query(LOCK_MODE_SQL, [modeId]);
    const ended = await client.query(
      `update pilot.session_tokens set revoked_at = now()
        where labelling_mode_id = $1 and ($2::text is null or organization_id = $2) and revoked_at is null`,
      [modeId, organizationId],
    );
    return ended.rowCount ?? 0;
  });
}

/** Revokes the cookie's own row, under either key: a full session's or a labelling one's. */
export async function logoutWithToken(token: string): Promise<void> {
  await query(
    'update pilot.session_tokens set revoked_at = now() where token_hash in ($1, $2) and revoked_at is null',
    [hashToken(token), labellingTokenHash(token)],
  );
}

/**
 * Every live session of the login, in every gym. One that has moved to another
 * gym (gymSwitch.ts) can move back, so ending only this gym's would leave a
 * lost device able to walk in again. All it costs the person is signing in once
 * more.
 *
 * The login's row first: a switch, like every sign-in, holds it while it writes
 * the next session, and this must see that session or stop it.
 */
async function endEverySession(accountId: string): Promise<void> {
  await withTransaction(async (client) => {
    await client.query('select 1 from pilot.accounts where account_id = $1 for no key update', [accountId]);
    await revokeAllSessionsForAccountTx(client, accountId);
  });
}

// Organization-admin session revocation: authorized purely by an ACTIVE
// pilot.organization_memberships row for this specific (account, organization)
// pair, never by pilot.accounts.organization_id (a person's home gym may be
// another one), and refused for the platform owner. Every denial (no such
// account, no membership here, an inactive one, the owner) is the same generic
// error, so none of those conditions can be told from the response.
//
// It ends the login's sessions in every gym, because the page says "signed out
// on every device" and a session elsewhere could switch back here.
export async function revokeEverySessionAsGymAdmin(accountId: string, organizationId: string): Promise<void> {
  const membership = await queryOne<{ account_id: string; is_platform_owner: boolean }>(
    `select a.account_id, a.is_platform_owner
     from pilot.organization_memberships om
     join pilot.accounts a on a.account_id = om.account_id
     where om.account_id = $1 and om.organization_id = $2 and om.active_flag = true`,
    [accountId, organizationId],
  );

  if (!membership || membership.is_platform_owner) {
    throw new Error('Account not found or cannot be revoked');
  }

  await endEverySession(accountId);
}

// The caller ending its OWN sessions, in every gym
// (/api/pilot/auth/logout-all). The same membership requirement as the admin
// path above, without its platform-owner refusal: that refusal stops an
// organization admin acting on the owner, and here the actor is the target.
// The owner is the account that most needs to end its sessions after a
// suspected compromise (audit CL-A17). Never call this with an account id
// taken from a request; the route passes the resolved principal's.
export async function revokeOwnSessionsEverywhere(accountId: string, organizationId: string): Promise<void> {
  const membership = await queryOne<{ account_id: string }>(
    `select om.account_id
     from pilot.organization_memberships om
     where om.account_id = $1 and om.organization_id = $2 and om.active_flag = true`,
    [accountId, organizationId],
  );

  if (!membership) {
    throw new Error('Account not found or cannot be revoked');
  }

  await endEverySession(accountId);
}

// Deletes session rows once EITHER terminal condition has been true for at
// least `retentionDays`: the row expired that long ago, OR it was revoked
// that long ago. Only one condition needs to hold, not both -- a session
// that was revoked immediately after being minted (expires_at still far in
// the future) is just as eligible for cleanup, on revoked_at alone, as a
// session that simply expired without ever being revoked. This keeps a
// short forensic window on both kinds of terminal session before
// hard-deleting them.
//
// retentionDays is validated here (not just by the CLI wrapper) so any
// caller -- script or application code -- gets the same rejection of
// malformed input (e.g. "7abc", decimals, zero, negative, NaN, or an
// excessive value).
/** A token past the window by expiry or by revocation. $1 is the window in days. */
const EXPIRED_SESSION_PREDICATE = `(expires_at < now() - ($1 || ' days')::interval)
        or (revoked_at is not null and revoked_at < now() - ($1 || ' days')::interval)`;

export async function cleanupExpiredSessions(
  retentionDays: number = SESSION_TOKEN_RETENTION_DAYS,
): Promise<{ deletedCount: number }> {
  const validDays = parseRetentionDays(retentionDays);

  const rows = await query<{ token_hash: string }>(
    `delete from pilot.session_tokens
     where ${EXPIRED_SESSION_PREDICATE}
     returning token_hash`,
    [validDays],
  );

  return { deletedCount: rows.length };
}

/**
 * What cleanupExpiredSessions would delete, deleting nothing: the dry run of
 * the nightly cleanup. The same predicate, so the count is the delete's.
 */
export async function countExpiredSessions(
  retentionDays: number = SESSION_TOKEN_RETENTION_DAYS,
): Promise<{ dueCount: number }> {
  const validDays = parseRetentionDays(retentionDays);

  const row = await queryOne<{ n: number }>(
    `select count(*)::int as n from pilot.session_tokens
     where ${EXPIRED_SESSION_PREDICATE}`,
    [validDays],
  );

  return { dueCount: row?.n ?? 0 };
}

/**
 * Repair one account stranded by the pre-#46 guardian provisioning defect:
 * a non-athlete row on auth_provider 'ppbf_local' has NO working login path
 * (PIN login is athlete-only, Microsoft login matches only provider
 * 'microsoft', and resolvePrincipal revokes non-athlete local sessions on
 * sight). Flipping the provider makes the row matchable by the Microsoft
 * callback's lower(login_email) lookup — which is why a login email is
 * required — and clears the useless pin_hash the old path wrote.
 *
 * Deliberately per-account, never bulk: the stranded-guardians check
 * (pilot-check-stranded-guardians.mjs / check-database.yml) prescribes an
 * explicit operator decision per row, and the WHERE below makes every guard
 * structural — wrong org, athlete rows, already-microsoft rows, inactive
 * rows, and rows with no login email all refuse rather than half-repair.
 */
export async function repairStrandedGuardianAuthProvider(
  accountId: string,
  organizationId: string,
): Promise<{ account_id: string; role: PilotRole; login_email: string }> {
  // A deleted login is not repaired (OD-2026-09-30-004 e2): the repair made it
  // matchable by Microsoft sign-in again while sign-in refused it, and said
  // nothing. The condition is in the write; the lookup after it only names
  // the reason, scoped to the caller's organization.
  return withTransaction(async (client) => {
    const result = await client.query<{ account_id: string; role: PilotRole; login_email: string }>(
      `update pilot.accounts a
       set auth_provider = 'microsoft',
           pin_hash = null,
           must_change_pin = false,
           updated_at = now()
       where account_id = $1
         and organization_id = $2
         and auth_provider = 'ppbf_local'
         and role <> 'athlete'
         and is_platform_owner = false
         and active_flag = true
         and login_email is not null
         and login_email <> ''
         and not ${accountDeletedSql('a')}
       returning account_id, role, login_email`,
      [accountId, organizationId],
    );
    if (result.rows.length === 0) {
      await refuseIfLoginDeleted(client, accountId, organizationId);
      throw new Error(
        'Not found: no active, stranded (ppbf_local) non-athlete account with a login email '
        + 'matches that account_id in this organization',
      );
    }
    return result.rows[0];
  });
}

/**
 * The athlete replacing their bootstrap PIN with one of their own. This is
 * the only thing an account with must_change_pin set is allowed to do.
 *
 * Every other session for the account is revoked on success: if the starting
 * PIN was guessed during the window before the athlete first signed in, this
 * is the moment that intruder's session dies.
 */
export async function changeOwnPin(accountId: string, currentPin: string, newPin: string): Promise<void> {
  validatePinPolicy(newPin);
  // Rejecting same-as-current is not enough on its own. An athlete who moved off
  // the starting PIN and later came back to it would clear must_change_pin while
  // sitting on a PIN that is published in pinPolicy.ts and printed in the admin
  // UI -- full access to anyone who knows the sign-in ID.
  assertChosenPinAllowed(newPin);

  if (currentPin.trim() === newPin.trim()) {
    throw new Error('PIN must be different from the current PIN');
  }

  await withTransaction(async (client) => {
    const account = await client.query<{ pin_hash: string | null; role: PilotRole; active_flag: boolean }>(
      `select pin_hash, role, active_flag
       from pilot.accounts
       where account_id = $1 and auth_provider = 'ppbf_local'`,
      [accountId],
    );

    const row = account.rows[0];
    // Only someone whose credential IS a PIN may change one. Asks the policy
    // rather than naming the role -- this was the third independent copy of the
    // athlete-only rule, and the drift guard found it after two rounds of
    // reading the file missed it.
    if (!row?.active_flag || !row.pin_hash || !usesPin({ role: row.role })) {
      console.warn('pilot-auth change-pin rejected', { accountId, reason: 'ineligible_account' });
      throw new Error('Unauthorized');
    }

    if (!(await verifyPin(currentPin, row.pin_hash))) {
      // The route reaching this is gated only on a live session cookie, not
      // on the PIN itself -- a stolen-but-live session is enough to guess
      // here repeatedly, which is exactly the scenario a forensic trail
      // needs to be reconstructable for.
      console.warn('pilot-auth change-pin rejected', { accountId, reason: 'wrong_current_pin' });
      throw new Error('Unauthorized: current PIN is incorrect');
    }

    await client.query(
      `update pilot.accounts
       set pin_hash = $1,
           must_change_pin = false,
           updated_at = now()
       where account_id = $2`,
      [await hashPin(newPin), accountId],
    );

    await revokeAllSessionsForAccountTx(client, accountId);
  });
}

/**
 * One login per athlete record in an organization, under both names it has:
 * the base schema's unique (organization_id, athlete_id)
 * (infra/azure/pilot_slice_postgres.sql:42, named by Postgres), and the index
 * the multi-organization migration added for databases built before it
 * (pilot_slice_postgres_multiorg_migration.sql:204). A database can hold both,
 * and a violation names whichever one refused it.
 *
 * Naming a second login for an athlete record that already has one met it
 * here, and it reached the admin as "Internal server error" (OD-2026-09-29-002
 * item 4). intake.ts's assertAthleteAccountIdProvisionable refuses that before
 * promotion's first write; this turns the same refusal into a 409 when it is
 * raised in the write instead.
 */
const ATHLETE_LOGIN_UNIQUE_CONSTRAINTS: readonly string[] = [
  'accounts_organization_id_athlete_id_key',
  'uq_pilot_accounts_org_athlete',
];

function athleteAlreadyHasLoginConflict(error: unknown, athleteId: string): unknown {
  const pgError = error as { code?: string; constraint?: string } | null;
  if (pgError?.code !== '23505' || !ATHLETE_LOGIN_UNIQUE_CONSTRAINTS.includes(pgError.constraint ?? '')) {
    return error;
  }
  return new ConflictError(
    `Conflict: athlete record "${athleteId}" already has a login in this organization, and an athlete record `
    + 'has one login. Leave account_id out to keep that login as it is.',
    'ATHLETE_ALREADY_HAS_LOGIN',
  );
}

export async function createOrUpdateAthleteAccount(
  accountId: string,
  athleteId: string,
  organizationIdOrLegacyPin: string,
  maybeOrganizationId?: string,
): Promise<void> {
  const organizationId = maybeOrganizationId ?? organizationIdOrLegacyPin;
  await withTransaction((client) => createOrUpdateAthleteAccountWithClient(client, accountId, athleteId, organizationId));
}

/**
 * createOrUpdateAthleteAccount on the caller's transaction. Intake promotion
 * calls this so the athlete's login is written in the same transaction, and
 * under the same athlete-login lock, as the athlete record and the rest of the
 * promotion: a promotion that fails after this runs leaves no login behind,
 * and the account cleanup cannot retire the login between the record and the
 * link (OD-2026-10-03-002 section 5).
 *
 * Every statement runs on `client`, the existence read included. A statement
 * on another pooled connection could wait on a row this transaction has
 * locked, and Postgres would not see that wait as a deadlock.
 */
export async function createOrUpdateAthleteAccountWithClient(
  client: PoolClient,
  accountId: string,
  athleteId: string,
  organizationId: string,
): Promise<void> {
  try {
    await writeAthleteAccount(client, accountId, athleteId, organizationId);
  } catch (error) {
    // A second login for this athlete record, refused by the table's unique
    // constraint inside either write, becomes the 409 the pre-write check
    // gives.
    throw athleteAlreadyHasLoginConflict(error, athleteId);
  }
}

/**
 * Whether the login exists; refuses one that is another gym's, or the platform
 * owner's. Typed, so a route recognises the refusal by class and not by its
 * words.
 *
 * Takes no row lock. FOR UPDATE here made a waiver or session insert that
 * references the login wait on the promotion, which could deadlock with the
 * athlete's own media consent; anything weaker would be raised by the update
 * on a first link, since athlete_id is in a unique key (#3065).
 */
async function loginExistsHere(client: PoolClient, accountId: string, organizationId: string): Promise<boolean> {
  const { rows } = await client.query<{ organization_id: string; role: string; is_platform_owner: boolean }>(
    'select organization_id, role, is_platform_owner from pilot.accounts where account_id = $1',
    [accountId],
  );
  if (rows.length === 0) return false;
  const heldElsewhere = loginHeldElsewhereReason(rows[0], organizationId);
  if (heldElsewhere) {
    throw new LoginHeldElsewhereError(
      heldElsewhere === 'other_organization' ? 'Account already exists in another organization' : 'Account already exists',
      heldElsewhere,
    );
  }
  return true;
}

async function writeAthleteAccount(
  client: PoolClient,
  accountId: string,
  athleteId: string,
  organizationId: string,
): Promise<void> {
  if (await loginExistsHere(client, accountId, organizationId)) {
    // Same organization—update is allowed. The PIN is changing, so revoke
    // every existing session for this account in the same transaction.
    //
    // Only an athlete login that is bound to no athlete record, or already
    // to this one, is updated. Without the last two conditions this update
    // turned a coach's, parent's or admin's login into a locked athlete
    // login, and re-bound another child's login to this child's record.
    // intake.ts's assertAthleteAccountIdProvisionable refuses both before
    // promotion's first write; this holds the rule in the write itself, so
    // a change between that check and this statement is still refused.
    //
    // Nor a login marked deleted: this update left deleted_at set, so the
    // re-provisioned login could never sign in. A re-enrolled athlete gets a
    // new login and the deleted one stays deleted (OD-2026-09-30-004 e1).
    //
    // Nor a login marked the platform owner's, which never becomes an athlete
    // login. The read above refuses one; this holds the rule in the write, which
    // waits for a mark still being made and then checks again.
    const updated = await client.query<{ account_id: string }>(
      `update pilot.accounts a set
         role = $1,
         athlete_id = $2,
         pin_hash = $3,
         active_flag = $4,
         updated_at = now()
       where account_id = $5 and organization_id = $6
         and role = 'athlete'
         and (athlete_id is null or athlete_id = $2)
         and not ${accountDeletedSql('a')}
         and not a.is_platform_owner
       returning account_id`,
      ['athlete', athleteId, null, false, accountId, organizationId],
    );

    if (updated.rows.length === 0) {
      // Read again: a login that became another gym's or the platform owner's
      // after the read above gets the same refusal that read gives.
      await loginExistsHere(client, accountId, organizationId);
      // Thrown inside the transaction, so nothing below runs and nothing is
      // committed. Worded to be true for every other way the where clause can
      // miss, since this statement cannot tell which one it was.
      throw new ConflictError(
        `Conflict: account_id "${accountId}" cannot be made the login for athlete record "${athleteId}". `
        + 'Only an athlete login in this organization that is not deleted and belongs to no athlete record, '
        + 'or already to this one, can be. Use a different account_id.',
        'EXISTING_ATHLETE_ACCOUNT_CONFLICT',
      );
    }
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
       values ($1, $2, 'athlete', false)
       on conflict (account_id, organization_id) do update
         set role = 'athlete',
             active_flag = false,
             updated_at = now()`,
      [accountId, organizationId],
    );
    await revokeAllSessionsForAccountTx(client, accountId);
  } else {
    // New account—create it
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, athlete_id, pin_hash, active_flag, is_platform_owner)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [accountId, 'athlete', organizationId, athleteId, null, false, false],
    );
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
       values ($1, $2, 'athlete', false)
       on conflict (account_id, organization_id) do update
         set role = 'athlete',
             active_flag = false,
             updated_at = now()`,
      [accountId, organizationId],
    );
  }
}

/**
 * Create an athlete account awaiting activation, and refuse if one already
 * exists.
 *
 * createOrUpdateAthleteAccount is an upsert, and its update branch is
 * destructive by design: it nulls pin_hash, clears active_flag and revokes
 * every session, which is right for a deliberate credential reset and wrong for
 * anything called "create". A replayed or repeated create would lock a child
 * out of their own account with no operator intending it.
 *
 * The existence check runs inside the same transaction as the insert, so two
 * concurrent creates cannot both pass it. Intake promotion keeps the upsert --
 * re-running a review there is meant to re-provision.
 */
export async function createAthleteAccountPendingActivation(
  accountId: string,
  athleteId: string,
  organizationId: string,
): Promise<void> {
  await withTransaction(async (client) => {
    const existing = await client.query<{ organization_id: string }>(
      'select organization_id from pilot.accounts where account_id = $1 limit 1',
      [accountId],
    );

    if (existing.rows.length > 0) {
      // A deleted login in the caller's own gym is named as deleted
      // (OD-2026-09-30-004 e2). Scoped to that gym: one held anywhere else,
      // deleted or not, keeps the one message, because which gym holds an
      // account id is not something a caller who does not already have it
      // should learn here.
      await refuseIfLoginDeleted(client, accountId, organizationId);
      throw new Error('Account already exists');
    }

    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, athlete_id, pin_hash, active_flag, is_platform_owner)
       values ($1, 'athlete', $2, $3, null, false, false)`,
      [accountId, organizationId, athleteId],
    );
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
       values ($1, $2, 'athlete', false)
       on conflict (account_id, organization_id) do update
         set role = 'athlete',
             active_flag = false,
             updated_at = now()`,
      [accountId, organizationId],
    );
  });
}

export async function createOrganization(
  organizationId: string,
  organizationName: string,
  createdBy: string,
  // F-096: the onboarding route creates; it must not rename and reopen a gym
  // whose id was typed by mistake. The bootstrap route leaves this off on
  // purpose: re-running it against Root is the platform owner's recovery
  // path (CL-A19), so for it an existing id is the normal case. `audit` is
  // written in the same transaction: a gym with no creation row, which a
  // retry could no longer repair once a taken id is refused, cannot exist.
  options: { refuseExisting?: boolean; audit?: PilotAuditEvent } = {},
): Promise<void> {
  // The reserved organization owning the platform evidence baseline is not a
  // gym, and the bootstrap path is an upsert: a platform_owner POSTing that id would rename
  // the baseline shelf and seed it with the compliance rules and safety gates
  // below, as though it had a floor and members. It is created by its migration
  // and by nothing else.
  if (isPlatformLibraryOrganization(organizationId.trim())) {
    throw new Error('RESERVED_ORGANIZATION_ID');
  }

  // Organization, compliance rules, safety gates, and disciplines are created
  // together, in one transaction. The seed migrations only reach organizations
  // that existed when an operator ran them, so a gym created afterwards through
  // this route started with an empty rule set and no safety gate to evaluate
  // contact observations against -- the same gap seedDefaultComplianceRules
  // was written to close, now closed for safety_gates too. The transaction
  // means the organization cannot half-exist either.
  //
  // DISCIPLINES ARE HERE FOR A SHARPER REASON THAN THE OTHER TWO. An empty
  // compliance rule set means nothing is monitored; an empty discipline
  // registry means the gym cannot hold a session script, a drill, or a cohort
  // at all. Those three tables carry composite foreign keys to
  // pilot.disciplines and default their discipline column to 'boxing', so
  // every write fails 23503 -- including writes that never name a discipline,
  // because the default is itself an unregistered reference. Unlike the other
  // two registries there is no seeding migration to fall back on: the CSV path
  // seeds one organization per operator run, and a gym created here is not
  // that organization.
  await withTransaction(async (client) => {
    if (options.refuseExisting) {
      // One statement, so two creates of the same new id cannot both pass a
      // check and both write.
      const inserted = await client.query(
        `insert into pilot.organizations (organization_id, organization_name, status, created_by_account_id)
         values ($1, $2, 'active', $3)
         on conflict (organization_id) do nothing
         returning organization_id`,
        [organizationId, organizationName, createdBy],
      );
      if (inserted.rows.length === 0) {
        const existing = await client.query<{ organization_name: string }>(
          'select organization_name from pilot.organizations where organization_id = $1',
          [organizationId],
        );
        const name = existing.rows[0]?.organization_name;
        throw new ConflictError(
          `Conflict: a gym with the id ${organizationId} already exists${name ? ` (${name})` : ''}. Nothing was changed. For a new gym, choose another id; to add this gym's admin, use the Platform Desk.`,
          'ORGANIZATION_ID_TAKEN',
        );
      }
    } else {
      await client.query(
        `insert into pilot.organizations (organization_id, organization_name, status, created_by_account_id)
         values ($1, $2, 'active', $3)
         on conflict (organization_id) do update
           set organization_name = excluded.organization_name,
               status = 'active',
               updated_at = now()`,
        [organizationId, organizationName, createdBy],
      );
    }

    await seedDefaultComplianceRules(organizationId, client);
    await seedDefaultSafetyGates(organizationId, client);
    await seedDefaultDisciplines(organizationId, client);
    await seedDefaultClearanceTypes(organizationId, client);

    if (options.audit) {
      await writePilotAuditEvent(options.audit, client);
    }
  });
}

export async function createOrUpdateMicrosoftPlatformOwnerAccount(params: {
  loginEmail: string;
  organizationId: string;
  accountIdHint?: string;
  /**
   * CL-A19 recovery for the platform owner itself: also clear the account's
   * Microsoft binding when the email is unchanged, so the owner's next
   * sign-in binds whichever directory user now holds the address. Set only by
   * the bootstrap-key route, the break-glass credential that already mints and
   * overwrites this account (owner ruling 2026-10-06, option A).
   */
  rebindMicrosoftIdentity?: boolean;
}): Promise<{ accountId: string; organizationId: string; created: boolean; microsoftIdentityCleared: boolean }> {
  const normalizedEmail = params.loginEmail.trim().toLowerCase();
  if (!normalizedEmail) {
    throw new Error('Missing loginEmail');
  }

  const existingByEmail = await queryOne<{ account_id: string }>(
    'select account_id from pilot.accounts where lower(login_email) = $1',
    [normalizedEmail],
  );

  const accountId = existingByEmail?.account_id || params.accountIdHint?.trim() || normalizedEmail;
  const existingByAccountId = await queryOne<{ account_id: string }>('select account_id from pilot.accounts where account_id = $1', [accountId]);

  const microsoftIdentityCleared = await withTransaction(async (client) => {
    const clearedForNewEmail = await clearMicrosoftIdentityOnLoginEmailChangeTx(client, accountId, normalizedEmail);

    // A deleted login is not re-made the platform owner (OD-2026-09-30-004
    // e2): the upsert set active_flag back to true on a row sign-in refuses,
    // and the bootstrap reported success. The condition is on the upsert's own
    // update, so a row deleted between the reads above and this write is
    // still refused. Platform-level route: the lookup is not scoped.
    const written = await client.query<{ account_id: string }>(
      `insert into pilot.accounts as a (
         account_id,
         login_email,
         auth_provider,
         role,
         organization_id,
         is_platform_owner,
         athlete_id,
         pin_hash,
         active_flag
       )
       values ($1, $2, 'microsoft', 'platform_owner', $3, true, null, null, true)
       on conflict (account_id) do update set
         login_email = excluded.login_email,
         auth_provider = 'microsoft',
         role = 'platform_owner',
         organization_id = excluded.organization_id,
         is_platform_owner = true,
         athlete_id = null,
         pin_hash = null,
         active_flag = true,
         updated_at = now()
       where not ${accountDeletedSql('a')}
       returning account_id`,
      [accountId, normalizedEmail, params.organizationId],
    );

    if (written.rows.length === 0) {
      await refuseIfLoginDeleted(client, accountId, null);
      throw new Error('Platform owner account was not written');
    }

    await assignOrganizationMembershipTx(client, accountId, params.organizationId, 'platform_owner');

    if (existingByAccountId) {
      // Provider/role/org were (re)assigned on an existing account -- revoke
      // any sessions minted under the previous configuration.
      await revokeAllSessionsForAccountTx(client, accountId);
    }

    // After the upsert, so a refused write (a deleted login) rolls this back too.
    if (params.rebindMicrosoftIdentity && !clearedForNewEmail) {
      const bound = await client.query<{ account_id: string; microsoft_oid: string | null; microsoft_tid: string | null }>(
        'select account_id, microsoft_oid, microsoft_tid from pilot.accounts where account_id = $1 for update',
        [accountId],
      );
      const row = bound.rows[0];
      return row
        ? clearMicrosoftIdentityTx(client, row, {
          reason: 'owner_bootstrap',
          actorAccountId: null,
          actorRole: null,
          organizationId: params.organizationId,
        })
        : false;
    }
    return clearedForNewEmail;
  });

  return {
    accountId,
    organizationId: params.organizationId,
    created: !existingByAccountId,
    microsoftIdentityCleared,
  };
}

export async function setOrganizationStatus(
  organizationId: string,
  status: 'active' | 'inactive' | 'suspended' | 'pending',
): Promise<void> {
  await withTransaction(async (client) => {
    const rows = await client.query<{ organization_id: string }>(
      `update pilot.organizations
       set status = $2,
           updated_at = now()
       where organization_id = $1
       returning organization_id`,
      [organizationId, status],
    );

    // A suspension that matched no organization must not report success.
    if (rows.rows.length === 0) {
      throw new Error('Not found: no such organization');
    }

    if (status !== 'active') {
      // Revoke every session scoped to this organization so members can't
      // keep operating in it under the old status.
      await client.query(
        'update pilot.session_tokens set revoked_at = now() where organization_id = $1 and revoked_at is null',
        [organizationId],
      );
    }
  });
}

/**
 * The role an account holds in a gym, or null if it holds none there.
 *
 * Used to keep the platform tier off athlete accounts, and from switching a
 * parent login on. A platform owner
 * suspending a compromised staff account is legitimate cross-gym operation; a
 * platform owner deactivating a child and revoking their sessions is the thing
 * the PIN directory, PIN reset and revoke routes all already refuse.
 */
export async function getAccountRoleInOrganization(
  accountId: string,
  organizationId: string,
): Promise<PilotRole | null> {
  const rows = await query<{ role: PilotRole }>(
    'select role from pilot.accounts where account_id = $1 and organization_id = $2 limit 1',
    [accountId, organizationId],
  );
  return rows.length > 0 ? rows[0].role : null;
}

/**
 * The role of one of this gym's people, wherever the login's home is: the home
 * role here, or the role of their membership here. Null for anyone else, for an
 * athlete's login of another gym, and for the platform owner visiting.
 */
export async function getMemberRoleInOrganization(
  accountId: string,
  organizationId: string,
): Promise<PilotRole | null> {
  const home = await getAccountRoleInOrganization(accountId, organizationId);
  if (home) return home;
  const rows = await query<{ role: PilotRole }>(
    `select m.role from pilot.organization_memberships m
       join pilot.accounts a on a.account_id = m.account_id
      where m.account_id = $1 and m.organization_id = $2
        and not a.is_platform_owner and a.role <> 'platform_owner' and ${notAthleteLoginSql('a')}`,
    [accountId, organizationId],
  );
  return rows[0]?.role ?? null;
}

/**
 * The refusal for switching an athlete who has never activated (no PIN yet),
 * in either direction (Overwatch GO on lane SW, 2026-11-20). Their
 * active_flag is already false, meaning "not activated yet": there is no
 * sign-in to switch off, and switching one "on" would leave an active login
 * with no PIN. Issue New Activation Code is how such an athlete's code is
 * replaced.
 */
export const ATHLETE_NOT_ACTIVATED_REFUSAL =
  'This athlete has not activated their sign-in yet, so there is nothing to switch off.';

/**
 * `caller: 'platform'` holds the platform owner's limits in this transaction
 * (audit F-04, App Overwatch on #3012): an athlete's login in neither
 * direction, and a parent's off but never on, because on returns its children.
 * Both rows are read, because a session takes its role from the membership and
 * the two can disagree; and under lock, so a role changed after the route's own
 * read is still seen.
 *
 * Any other caller is the gym's own admin, who switches their own gym only
 * (switchInThisGymOnly): the login itself goes off or on here when no other gym
 * uses it. The platform owner's switch is still the whole login.
 */
export async function setAccountActiveStatus(
  accountId: string,
  pressedIn: string,
  activeFlag: boolean,
  caller?: 'platform',
  // Written with the switch, not after it: whether the platform owner switched
  // a login off is read from this row (switchInGym.ts, platformSwitchedOff).
  audit?: PilotAuditEvent,
): Promise<void> {
  await withTransaction(async (client) => {
    let organizationId = pressedIn;
    if (caller === 'platform') {
      // The account row, then its membership: the order every writer here
      // takes. `for no key update` is the lock the updates below take.
      //
      // It is the whole login's switch. Off is the quick cut-off, so it works
      // from the page of any gym they are on in, and acts at their home. On is
      // pressed at their home only: it switches the seat there on as well, and
      // from another page that would be a seat nobody pressed, in a gym that
      // may have switched them off itself.
      const account = await client.query<{ role: PilotRole; organization_id: string; on_here: boolean }>(
        `select a.role, a.organization_id,
                exists (select 1 from pilot.organization_memberships m
                         where m.account_id = a.account_id and m.organization_id = $2 and m.active_flag) as on_here
           from pilot.accounts a
          where a.account_id = $1 and (a.organization_id = $2
             or exists (select 1 from pilot.organization_memberships m where m.account_id = a.account_id and m.organization_id = $2))
            for no key update of a`,
        [accountId, pressedIn],
      );
      organizationId = account.rows[0]?.organization_id ?? pressedIn;
      if (organizationId !== pressedIn && (activeFlag || !account.rows[0].on_here)) {
        const home = await client.query<{ organization_name: string }>(
          'select organization_name from pilot.organizations where organization_id = $1', [organizationId],
        );
        throw new ConflictError(
          `Conflict: this login's home gym is ${home.rows[0]?.organization_name ?? organizationId}. ${activeFlag
            ? 'Restore it from that gym\'s page.'
            : 'Disable it from that gym\'s page.'} Nothing was changed.`,
          'USE_HOME_GYM_PAGE',
        );
      }
      const membership = await client.query<{ role: PilotRole }>(
        'select role from pilot.organization_memberships where account_id = $1 and organization_id = $2 for no key update',
        [accountId, organizationId],
      );
      const roles = [...account.rows, ...membership.rows].map((row) => row.role);
      if (roles.includes('athlete') || (activeFlag && roles.includes('parent'))) {
        throw new Error('Forbidden: athlete and parent accounts are administered by their own gym');
      }
    } else if (await switchInThisGymOnly(client, accountId, organizationId, activeFlag)) {
      return;
    }

    // A deleted login is changed in neither direction (OD-2026-09-30-004 e2):
    // activating it left it shown as active while sign-in refused it.
    //
    // Nor an athlete login with no PIN (OD-2026-11-19-025, lane SW): held in
    // this WHERE, not only in a read before it, so a PIN reset that lands
    // between the caller's read and this write is still refused. Every other
    // role passes the condition unchanged.
    //
    // LOCK ORDER: THE ACCOUNT ROW FIRST. The reads above took it, the same first
    // lock activation-code issuance, redemption, PIN reset and deletion take
    // before they touch the account's codes (activation.ts).
    const rows = await client.query<{ account_id: string; role: PilotRole }>(
      `update pilot.accounts a
       set active_flag = $3,
           updated_at = now()
       where account_id = $1 and organization_id = $2
         and not ${accountDeletedSql('a')}
         and (a.role <> 'athlete' or a.pin_hash is not null)
       returning account_id, role`,
      [accountId, organizationId, activeFlag],
    );

    if (rows.rows.length === 0) {
      await refuseIfLoginDeleted(client, accountId, organizationId);
      const notActivated = await client.query(
        `select 1 from pilot.accounts a
         where a.account_id = $1 and a.organization_id = $2
           and a.role = 'athlete' and a.pin_hash is null`,
        [accountId, organizationId],
      );
      if (notActivated.rows.length > 0) {
        throw new ConflictError(ATHLETE_NOT_ACTIVATED_REFUSAL, 'ATHLETE_SIGN_IN_NOT_ACTIVATED');
      }
      throw new Error('Missing account_id or organization_id');
    }

    await client.query(
      `update pilot.organization_memberships
       set active_flag = $3,
           updated_at = now()
       where account_id = $1 and organization_id = $2`,
      [accountId, organizationId, activeFlag],
    );

    // A PIN login is an athlete's (credentialPolicy.ts): the only logins
    // activation codes are issued for, and the only ones a PIN sign-in mints.
    const pinLogin = usesPin({ role: rows.rows[0].role });

    if (!activeFlag && pinLogin) {
      // An activation code issued before the switch and not yet redeemed would
      // otherwise turn the login back on: redemption sets active_flag true
      // (activation.ts redeemActivationCode). Superseded here, after the
      // account-row lock above and in the same transaction, so a redemption
      // either committed first (and is then switched off and signed out
      // below) or waits on that lock and finds its code superseded.
      //
      // PIN logins only: codes are issued for no other (activation.ts
      // requires an athlete login), and a coach, staff, volunteer or guardian
      // switch keeps exactly the statements it always ran.
      await client.query(
        `update pilot.account_activation_tokens
         set superseded_at = now()
         where account_id = $1 and consumed_at is null and superseded_at is null`,
        [accountId],
      );
    }

    // Switching off ends every session. Switching a PIN login back on ends any
    // session row still open too: none is minted while the login is off
    // (every sign-in refuses active_flag false), but a PIN sign-in or an
    // activation that read the account just before the switch committed
    // inserts its session just after that switch-off's revoke. resolvePrincipal
    // refuses that session while the login is off; without this, Reactivate
    // would sign that device back in with no PIN. A staff reactivation keeps
    // the statements it always ran.
    if (!activeFlag || pinLogin) {
      await revokeAllSessionsForAccountTx(client, accountId);
    }
    if (audit) await writePilotAuditEvent({ ...audit, organization_id: organizationId }, client);
  });
}

const ATHLETE_LOGIN_REFUSAL = 'Forbidden: an athlete account is administered by their own gym';

// The same boundary for the two admin promotions (F-098). Neither checked it,
// so the platform owner could make a child's PIN login the gym's
// organization_admin with athlete_id kept, and a transfer could then demote it
// to coach. Each promotion's WHERE carries notAthleteLoginSql, so the refusal
// is structural; this only names it once that UPDATE has matched nothing.
function notAthleteLoginSql(alias: string): string {
  return `${alias}.role <> 'athlete' and ${alias}.athlete_id is null`;
}

async function refuseIfAthleteLogin(client: PoolClient, accountId: string, organizationId: string): Promise<void> {
  const found = await client.query(
    `select 1 from pilot.accounts a
     where a.account_id = $1 and a.organization_id = $2
       and not (${notAthleteLoginSql('a')})`,
    [accountId, organizationId],
  );
  if (found.rows.length > 0) {
    throw new Error(ATHLETE_LOGIN_REFUSAL);
  }
}

/** The route asks the person instead (gymInvitations.ts); the message is for when it cannot. */
export const MUST_ACCEPT_FIRST = 'MUST_ACCEPT_FIRST';

export async function upsertOrganizationMembership(
  accountId: string,
  organizationId: string,
  role: PilotRole,
  activeFlag: boolean,
  // With the change, as in setAccountActiveStatus.
  audit?: PilotAuditEvent,
): Promise<{ thisGymOnly: boolean; loginOff: boolean }> {
  return withTransaction(async (client) => {
    // LOCK ORDER: THE ACCOUNT ROW, THEN ITS MEMBERSHIP -- the order
    // activation-code redemption, deactivation and every other membership
    // writer take them in. This used to write the membership first and the
    // account after, the inverse, so a platform membership change racing an
    // athlete's redemption could deadlock (membershipRedemptionLockOrder.pg.test.ts).
    // No conditions and no result read: this only takes the lock. Whether the
    // account may be changed is decided by the update below, as before.
    //
    // FOR UPDATE, not the FOR NO KEY UPDATE redemption takes: the update
    // below can move the login to another gym, and organization_id is in the
    // unique index uq_pilot_accounts_org_account, so that update needs FOR
    // UPDATE. Taken any weaker here, it would be upgraded mid-transaction,
    // waiting on any open transaction that inserted a row referencing this
    // account -- a new deadlock the old order could not form.
    //
    // The row read under that lock decides two refusals before anything is
    // written (audit CL-A5). An athlete's login is administered by their own
    // gym, the boundary platform/users/status holds: this route could move a
    // child's login between gyms or deactivate it. And the platform owner's
    // own account is not an organization seat: the update below used to clear
    // is_platform_owner on it.
    const target = await client.query<{ athlete_login: boolean; platform_owner: boolean }>(
      `select (role = 'athlete' or athlete_id is not null) as athlete_login,
              (is_platform_owner or role = 'platform_owner') as platform_owner
       from pilot.accounts where account_id = $1 for update`,
      [accountId],
    );
    const targetRow = target.rows[0];
    if (!targetRow) throw new Error('Missing account_id');
    if (targetRow.athlete_login === true) {
      throw new Error(ATHLETE_LOGIN_REFUSAL);
    }
    if (targetRow.platform_owner === true) {
      throw new Error('Forbidden: the platform owner account is not managed through organization memberships');
    }
    // Off changes nothing of a deleted login, and says why, whoever they were.
    if (!activeFlag) await refuseIfLoginDeleted(client, accountId, null);
    // Joining this gym moves the login here, so a guardian in another gym could
    // no longer open their children's pages there; joining as switched off would
    // shut them out of both. Refused until one login can switch between gyms
    // (GYM2_PLAN.md, 1c, says what that waits for). A login already moved here,
    // or active in both, can still have its role lowered or be switched off.
    const joining = await client.query<{ guardian_elsewhere: boolean }>(
      `select not exists (select 1 from pilot.accounts where account_id = $1 and organization_id = $2)
              and not exists (select 1 from pilot.organization_memberships
                               where account_id = $1 and organization_id = $2 and active_flag)
              and ${GUARDIAN_IN_ANOTHER_GYM_SQL} as guardian_elsewhere`,
      [accountId, organizationId],
    );
    if (joining.rows[0]?.guardian_elsewhere) {
      throw new ConflictError(
        'Conflict: this person is a guardian in another gym, and one login cannot be used in two gyms yet. Nothing was changed.',
        'GUARDIAN_IN_ANOTHER_GYM',
      );
    }

    const seat = (await client.query<{ at_home: boolean; on: boolean; login_on: boolean; role: PilotRole }>(
      `select a.organization_id = $2 as at_home, coalesce(m.active_flag, false) as on, a.active_flag as login_on, coalesce(m.role, a.role) as role
         from pilot.accounts a
         left join pilot.organization_memberships m on m.account_id = a.account_id and m.organization_id = $2
        where a.account_id = $1`,
      [accountId, organizationId],
    )).rows[0];
    // Off is for someone who is on here, whoever else has them: it wrote a
    // switched-off seat for anyone, which this gym's own admin could then
    // switch on, and that person had never been asked.
    if (!activeFlag && !seat.on && !(seat.at_home && seat.login_on)) {
      throw new ConflictError('Conflict: this person is not in this gym. Nothing was changed.', 'NOT_IN_THIS_GYM');
    }

    // Off changes no role, so its record names the one they had, not the one picked in the form.
    const record = audit && !activeFlag ? { ...audit, details: { ...audit.details, role: seat.role } } : audit;

    // Someone another gym has: this form then changes this gym's side and
    // nothing of the other's (OD-2026-12-30-001, ruling 2; the whole login has
    // its own switch, setAccountActiveStatus), and they join only by their own
    // yes (OD-2026-12-31-002). A closed gym still has its people, so Off leaves
    // it theirs; but nobody can sign in there to answer, so On does not ask.
    const elsewhere = await gymUsingLoginNow(client, accountId, organizationId, { openOnly: activeFlag });
    if (elsewhere) {
      if (!seat.on && !seat.at_home) {
        throw new ConflictError(
          'Conflict: this person belongs to another gym, so they join this one only by accepting, and this login cannot be asked. Nothing was changed.',
          MUST_ACCEPT_FIRST,
        );
      }
      // Switched on in their home gym is the whole of it, as for anyone: below.
      if (!activeFlag || !seat.at_home) {
        if (activeFlag) {
          await client.query(
            'update pilot.organization_memberships set role = $3, updated_at = now() where account_id = $1 and organization_id = $2',
            [accountId, organizationId, role],
          );
          // An open session here was signed in for the role it had.
          await client.query(
            'update pilot.session_tokens set revoked_at = now() where account_id = $1 and organization_id = $2 and revoked_at is null',
            [accountId, organizationId],
          );
        } else {
          await leaveHomeGym(client, accountId, organizationId, elsewhere);
          await endUseOfGym(client, accountId, organizationId);
        }
        // Marked, so that it is never read as his word on the whole login (platformSwitchedOff).
        if (record) await writePilotAuditEvent({ ...record, details: { ...record.details, this_gym_only: true } }, client);
        return { thisGymOnly: true, loginOff: !seat.login_on };
      }
    }

    if (!activeFlag) {
      // Nobody else has them, so the login goes off with the place. Nothing but
      // on and off: not the role, which they would come back to, nor the home
      // gym, which is where the login is restored from.
      await client.query(
        'update pilot.organization_memberships set active_flag = false, updated_at = now() where account_id = $1 and organization_id = $2',
        [accountId, organizationId],
      );
      const off = await client.query(
        `update pilot.accounts a set active_flag = false, updated_at = now()
          where account_id = $1 and not ${accountDeletedSql('a')} returning account_id`,
        [accountId],
      );
      if (off.rows.length === 0) {
        await refuseIfLoginDeleted(client, accountId, null);
        throw new Error('Missing account_id');
      }
      await revokeAllSessionsForAccountTx(client, accountId);
      if (record) await writePilotAuditEvent(record, client);
      return { thisGymOnly: false, loginOff: true };
    }

    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
       values ($1, $2, $3, $4)
       on conflict (account_id, organization_id) do update
         set role = excluded.role,
             active_flag = excluded.active_flag,
             updated_at = now()`,
      [accountId, organizationId, role, activeFlag],
    );

    // A deleted login is given no role, organization or active flag
    // (OD-2026-09-30-004 e2). The refusal rolls back the membership row
    // written above. Unscoped lookup: this is the platform owner's route.
    const rows = await client.query<{ account_id: string }>(
      `update pilot.accounts a
       set role = $3,
           organization_id = $2,
           active_flag = $4,
           is_platform_owner = case when $3 = 'platform_owner' then true else false end,
           updated_at = now()
       where account_id = $1
         and is_platform_owner = false
         and role not in ('platform_owner', 'athlete')
         and athlete_id is null
         and not ${accountDeletedSql('a')}
       returning account_id`,
      [accountId, organizationId, role, activeFlag],
    );

    if (rows.rows.length === 0) {
      await refuseIfLoginDeleted(client, accountId, null);
      throw new Error('Missing account_id');
    }

    // pilot.accounts.role/organization_id and the membership rows are read
    // live on every request (resolvePrincipal), so ANY membership mutation
    // here can change what an
    // existing session resolves to -- a brand-new membership in another
    // organization, a role change, a reactivation, or a deactivation all
    // rewrite those columns. Fail closed and always revoke rather than try
    // to prove a specific case didn't change anything: an old session in
    // organization A must never be able to inherit a role or organization
    // assigned here.
    await revokeAllSessionsForAccountTx(client, accountId);
    if (audit) await writePilotAuditEvent(audit, client);
    return { thisGymOnly: false, loginOff: false };
  });
}

export async function transferOrganizationAdmin(
  fromAccountId: string,
  toAccountId: string,
  organizationId: string,
  demoteRole: Exclude<PilotRole, 'platform_owner' | 'organization_admin'>,
): Promise<void> {
  // One account cannot hand its seat to itself: the promote and the demote
  // would hit the same row and leave the gym with no admin (lane L31).
  if (fromAccountId === toAccountId) {
    throw new ValidationError('from_account_id and to_account_id must be different accounts');
  }
  await withTransaction(async (client) => {
    // The promote used to match on account_id alone, so it both moved an
    // account in from another organization and could strip platform ownership
    // off the owner's own row. Both are structural refusals now: the WHERE
    // pins the target to this organization, and the platform owner is excluded
    // outright rather than demoted into an organization seat.
    //
    // Neither side may be a deleted login (OD-2026-09-30-004 e2): the transfer
    // set active_flag true on both, and made a deleted login the gym's admin.
    const promotedRows = await client.query<{ account_id: string }>(
      `update pilot.accounts a
       set role = 'organization_admin',
           active_flag = true,
           updated_at = now()
       where account_id = $1
         and organization_id = $2
         and is_platform_owner = false
         and role <> 'platform_owner'
         and ${notAthleteLoginSql('a')}
         and not ${accountDeletedSql('a')}
       returning account_id`,
      [toAccountId, organizationId],
    );

    if (promotedRows.rows.length === 0) {
      await refuseIfLoginDeleted(client, toAccountId, organizationId);
      await refuseIfAthleteLogin(client, toAccountId, organizationId);
      throw new Error('Missing target account for admin transfer');
    }

    // The demoted side carries the same platform-owner exclusion (audit
    // CL-A6): named as from_account_id in its own organization, the owner
    // used to be demoted with is_platform_owner = false. It must also hold the
    // seat being handed over (lane L31): a "transfer" from a coach was a
    // promotion with nobody stepping down.
    const demotedRows = await client.query<{ account_id: string }>(
      `update pilot.accounts a
       set role = $3,
           active_flag = true,
           updated_at = now()
       where account_id = $1 and organization_id = $2
         and is_platform_owner = false
         and role <> 'platform_owner'
         and role in ('organization_admin', 'admin')
         -- Authority comes from the membership; the account row and the
         -- membership must both hold the seat being handed over.
         and exists (
           select 1 from pilot.organization_memberships om
            where om.account_id = a.account_id and om.organization_id = $2
              and om.role in ('organization_admin', 'admin') and om.active_flag
         )
         and not ${accountDeletedSql('a')}
       returning account_id`,
      [fromAccountId, organizationId, demoteRole],
    );

    if (demotedRows.rows.length === 0) {
      await refuseIfLoginDeleted(client, fromAccountId, organizationId);
      throw new Error('Missing source admin in organization');
    }

    await assignOrganizationMembershipTx(client, toAccountId, organizationId, 'organization_admin');
    await assignOrganizationMembershipTx(client, fromAccountId, organizationId, demoteRole);
    await revokeAllSessionsForAccountTx(client, fromAccountId);
    await revokeAllSessionsForAccountTx(client, toAccountId);
  });
}

// The same structural refusals transferOrganizationAdmin carries, for the
// same reasons: this used to match on account_id alone, overwrite
// organization_id, and clear is_platform_owner unconditionally -- so a
// promotion could silently move an account across organizations, mutate a
// foreign tenant's account, or strip platform ownership off the owner's own
// row, and a typo'd account_id succeeded against nothing while still writing
// a membership row for an account that was never promoted. The WHERE now
// pins the target to the named organization and excludes the platform owner
// outright; zero matched rows throws, which rolls the transaction back
// before any membership write. Moving an account between organizations is a
// different, explicit operation -- it must never be a side effect of
// assigning an admin. active_flag is deliberately untouched: promoting a
// deactivated account must not silently reactivate it.
/**
 * Grants or revokes `has_master_shadow_access` -- the standing
 * cross-organization privilege flag on `pilot.accounts`.
 *
 * Before this function existed, the column had no product provisioning path
 * at all. It is read by both login paths (loginWithAccountIdAndPin and
 * loginWithMicrosoftEmail) and by resolvePrincipal on every request, and the
 * PIN login route echoes it in the JSON response body -- but nothing in the
 * application ever set it. The only way an account ever held it was a direct
 * database write against a column that defaults to false.
 *
 * This is a platform-wide attribute of the account, not a per-organization
 * one -- pilot.organization_memberships has nothing comparable, and neither
 * does pilot.accounts.role -- so unlike setAccountActiveStatus this does not
 * take an organization_id to scope the match. account_id alone is the primary
 * key of pilot.accounts.
 *
 * Callers are NOT re-checked here. Gating who may call this lives at the
 * route layer via requireRole(['platform_owner']), matching every other
 * platform-level cross-org grant already in this codebase (see
 * promoteAccountToOrganizationAdmin, transferOrganizationAdmin, and
 * setOrganizationStatus, all gated the same way, all one layer up from their
 * own db function).
 *
 * Athlete and parent targets are refused outright, at this layer, so no
 * future caller of this function can skip the check by forgetting to repeat
 * it. Those two roles are minor-linked and scoped to self/family by design;
 * there is no legitimate reason for a child's or guardian's account to carry
 * a platform-wide cross-organization export privilege.
 *
 * resolvePrincipal reads has_master_shadow_access live on every request, so
 * a revoke here takes effect on the very next request with no invalidation.
 * A GRANT therefore ends every session the account already holds, labelling
 * rows included, in the same transaction: a session never gains a privilege
 * after it was issued (review of PR #2968, finding 1). The account signs in
 * again to use the grant.
 *
 * Concurrency (rounds 4 and 5): the UPDATE below takes the account row's lock
 * first. Every path that writes a session row for an account this grant can
 * reach locks that row in the same transaction before writing: Microsoft
 * sign-in (FOR SHARE, reading the flag it hands back under that lock),
 * labelling start and switch (LOCK_ACCOUNT_SHARE_SQL), dev sign-in and parent
 * password (FOR UPDATE), magic-link redemption (FOR NO KEY UPDATE). So
 * each either commits before the revoke below runs, which then sees its row,
 * or waits for the grant and writes after it. The PIN sign-in takes no such
 * lock and needs none: off the offline local runtime it admits only athletes
 * (credentialPolicy.ts pinLoginPermitted; the offline exception needs a
 * loopback database, which staging and production are not), and this grant
 * refuses athletes and parents.
 */
export async function setAccountMasterShadowAccess(
  accountId: string,
  granted: boolean,
): Promise<{ accountId: string; role: PilotRole; organizationId: string | null; hasMasterShadowAccess: boolean }> {
  const result = await withTransaction(async (client) => {
    const updated = await client.query<{
      account_id: string;
      role: PilotRole;
      organization_id: string | null;
      has_master_shadow_access: boolean;
    }>(
      `update pilot.accounts a
       set has_master_shadow_access = $2,
           updated_at = now()
       where account_id = $1
         and role not in ('athlete', 'parent')
         and not ${accountDeletedSql('a')}
       returning account_id, role, organization_id, has_master_shadow_access`,
      [accountId, granted],
    );
    const row = updated.rows[0] ?? null;
    if (row && granted) await revokeAllSessionsForAccountTx(client, row.account_id);
    return row;
  });

  if (!result) {
    // A deleted login holds no cross-organization privilege, granted or
    // revoked here (OD-2026-09-30-004 e2). Unscoped: a platform-owner route.
    // Only for a role that could have held it: an athlete or parent target
    // keeps the one answer below whether it exists, is deleted, or neither.
    const deleted = await query(
      `select 1 from pilot.accounts a
       where a.account_id = $1 and a.role not in ('athlete', 'parent') and ${accountDeletedSql('a')}`,
      [accountId],
    );
    if (deleted.length > 0) {
      throw deletedLoginConflict(accountId);
    }
    throw new Error('Not found: no such account, or its role cannot hold cross-organization access');
  }

  return {
    accountId: result.account_id,
    role: result.role,
    organizationId: result.organization_id,
    hasMasterShadowAccess: result.has_master_shadow_access,
  };
}

export async function promoteAccountToOrganizationAdmin(accountId: string, organizationId: string): Promise<void> {
  await withTransaction(async (client) => {
    // Nor a deleted login (OD-2026-09-30-004 e2): it became the gym's admin
    // while it could never sign in.
    const rows = await client.query<{ account_id: string }>(
      `update pilot.accounts a
       set role = 'organization_admin',
           updated_at = now()
       where account_id = $1
         and organization_id = $2
         and is_platform_owner = false
         and role <> 'platform_owner'
         and ${notAthleteLoginSql('a')}
         and not ${accountDeletedSql('a')}
       returning account_id`,
      [accountId, organizationId],
    );

    if (rows.rows.length === 0) {
      await refuseIfLoginDeleted(client, accountId, organizationId);
      await refuseIfAthleteLogin(client, accountId, organizationId);
      throw new Error('Missing target account in organization');
    }

    await assignOrganizationMembershipTx(client, accountId, organizationId, 'organization_admin');
    await revokeAllSessionsForAccountTx(client, accountId);
  });
}
