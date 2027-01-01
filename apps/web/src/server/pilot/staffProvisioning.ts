import type { PoolClient, QueryResultRow } from 'pg';

import type { AuthProvider } from './authProviders';
import { lockConsentSet } from './consentSetLock';
import type { PilotRole } from './contracts';
import { requiredCredentialFor } from './credentialPolicy';
import { query, queryOne, withTransaction } from './db';
import { clearMicrosoftIdentityOnLoginEmailChangeTx } from './auth';
import { accountDeletedSql, deletedLoginConflict, isDeletedAccount } from './deletedAccountSignIn';
import { athleteNotDeletedSql } from './deletedAthletes';
import { ConflictError, LoginHeldElsewhereError, loginHeldElsewhereReason } from './errors';
import { guardianLinkEnded, refuseGuardianLinkToAdult } from './guardianAccess';
// The waiver_type string only, not the readers. Imported rather than
// re-typed because a second copy of 'photo_media' is exactly how one of the
// two later stops matching the other.
import { lockGuardianLink, lockGuardianLinksForAthlete, MEDIA_CONSENT_WAIVER_TYPE } from './guardianConsent';
import { otherGymUsingLogin } from './gymUsingLogin';
import { refuseIfPlatformSwitchedOff } from './switchInGym';
import { createVolunteer } from './volunteers';

// Roles that can be provisioned as a Microsoft-authenticated account through
// this module.
//
// Deliberately excluded:
//   platform_owner -- provisioned only by the dedicated bootstrap path, which
//                     pins the identity to PPBF_PRIMARY_OWNER_EMAIL. Allowing
//                     it here would let any org-scoped invite escalate to
//                     full platform ownership.
//   athlete        -- athletes authenticate by PIN and are provisioned through
//                     the activation-code flow. Giving an athlete a Microsoft
//                     login would bypass the athlete-only PIN boundary.
//   admin          -- legacy alias retained for existing rows only; new
//                     accounts use organization_admin.
export const INVITABLE_STAFF_ROLES = [
  'organization_admin',
  'coach',
  'board',
  'staff',
  'volunteer',
  'parent',
] as const;

export type InvitableStaffRole = (typeof INVITABLE_STAFF_ROLES)[number];

// Roles an organization_admin may invite within their own organization. They
// cannot mint another organization_admin -- that is a platform_owner action,
// so an org admin can never unilaterally expand the set of people who share
// their authority.
export const ORG_ADMIN_INVITABLE_ROLES: InvitableStaffRole[] = ['coach', 'staff', 'volunteer', 'parent'];

export function isInvitableStaffRole(role: string): role is InvitableStaffRole {
  return (INVITABLE_STAFF_ROLES as readonly string[]).includes(role);
}

/**
 * The athlete an invited guardian is responsible for, and the guardian's own
 * name for the pilot.parents record.
 *
 * Every parent read path resolves a child through pilot.parents joined on
 * account_id and then pilot.guardian_links -- assertAthleteAccessAllowed in
 * access.ts and /api/pilot/athletes/list both do exactly that. An account row
 * on its own therefore signs in successfully and resolves no children at all,
 * with nothing anywhere reporting a fault. That is why the parent role is not
 * provisionable without this: the link is written in the same transaction as
 * the account, so the two cannot exist apart.
 */
export interface GuardianAthleteLink {
  athleteId: string;
  fullName: string;
  relationshipToAthlete: string;
}

/**
 * Optional detail for the volunteer-roster half of a volunteer invite. Every
 * field here is an override, never a gate -- see the roster block inside
 * createOrUpdateMicrosoftStaffAccount for why a volunteer invite creates or
 * links a pilot.volunteers row unconditionally, whether or not any of this
 * is supplied.
 *
 *   - volunteerId set: links the account to that EXISTING, not-yet-linked
 *     pilot.volunteers row -- the path for when the roster row was created
 *     first (e.g. through the volunteer-management console) and this invite
 *     only adds the login.
 *   - volunteerId absent: a new pilot.volunteers row is created via
 *     createVolunteer (reused, not duplicated) and linked to the account.
 *     Every field left unset here is simply left null on that row (nullable
 *     in the base schema for exactly this reason) rather than invented, and
 *     stays editable afterward on the volunteer-management console.
 */
export interface VolunteerRosterAssignment {
  volunteerId?: string;
  fullName?: string;
  roleFocus?: string;
  availability?: string;
  certificationStatus?: string;
  backgroundCheckStatus?: string;
  notes?: string | null;
}

export interface StaffProvisionResult {
  accountId: string;
  organizationId: string;
  role: InvitableStaffRole;
  loginEmail: string;
  created: boolean;
  // The guardian record and link written alongside the account. Null for every
  // role other than parent, which never has one. Optional so a caller that
  // only stubs this result for an unrelated assertion need not restate it.
  guardianLink?: { parentId: string; athleteId: string } | null;
  // The volunteer-roster row created or linked alongside the account. Null
  // for every role other than volunteer, and for a volunteer invite that
  // named no roster detail at all. Optional for the same stubbing reason as
  // guardianLink.
  volunteerLink?: { volunteerId: string } | null;
}

/** One guardian-to-athlete link, as the people console needs to display it. */
export interface OrganizationGuardianLink {
  account_id: string;
  parent_id: string;
  athlete_id: string;
  athlete_full_name: string;
  relationship_to_athlete: string;
  /**
   * The athlete is 18 or older on the gym's day, so the link no longer answers
   * for the guardian (OD-2026-10-07-008). guardianLinkEnded's answer, not a
   * second age rule; an unknown date of birth reads as a minor, so not ended.
   * The date of birth itself stays on the server.
   */
  link_ended: boolean;
}

export interface OrganizationMember {
  account_id: string;
  login_email: string | null;
  auth_provider: AuthProvider;
  role: PilotRole;
  athlete_id: string | null;
  active_flag: boolean;
  has_pin: boolean;
  membership_active: boolean;
  /** The name the gym typed for this person here, or null (pilot.account_profiles; Q1 part B). */
  staff_display_name: string | null;
  created_at: string;
  updated_at: string;
}

function normalizeEmail(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    throw new Error('Missing login_email');
  }

  // Deliberately permissive but structural: exactly one @, non-empty local
  // part, and a dotted domain. This is an identity mapping key, not a
  // deliverability check -- there is no mail being sent.
  if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(normalized)) {
    throw new Error('Missing login_email: value is not a valid email address');
  }

  return normalized;
}

function normalizeGuardian(raw: GuardianAthleteLink): GuardianAthleteLink {
  const athleteId = raw.athleteId.trim();
  const fullName = raw.fullName.trim();
  const relationshipToAthlete = raw.relationshipToAthlete.trim();

  if (!athleteId) {
    throw new Error('Missing athlete_id: a parent invite has to name the athlete they are the guardian of');
  }

  if (!fullName) {
    throw new Error("Missing guardian full_name: the guardian's own name is what pilot.parents records");
  }

  if (!relationshipToAthlete) {
    throw new Error('Missing relationship_to_athlete');
  }

  return { athleteId, fullName, relationshipToAthlete };
}

/**
 * Refuses a parent invite that names no athlete.
 *
 * A parent account resolves its children through pilot.parents joined on
 * account_id and then pilot.guardian_links. Without those rows the account
 * signs in perfectly, lists as healthy, and shows the family nothing -- no
 * error is raised anywhere, because from the database's point of view the
 * query simply matched nothing.
 *
 * This lives beside createOrUpdateMicrosoftStaffAccount rather than inside it
 * because one caller legitimately provisions a parent without passing
 * `guardian`: intake promotion writes pilot.parents and pilot.guardian_links
 * itself, from the reviewed intake packet, in the same request. Refusing
 * unconditionally inside provisioning would reject an approved packet.
 *
 * Every OTHER surface that invites a parent has to call this first. A surface
 * that neither passes `guardian` nor writes the link itself is creating the
 * silent failure.
 */
export function requireGuardianLinkForParentInvite(
  role: InvitableStaffRole,
  guardian: GuardianAthleteLink | undefined,
): void {
  if (role === 'parent' && !guardian) {
    throw new Error(
      'Missing guardian link: a parent account is only created together with the athlete they are the guardian of, because a parent with no link signs in successfully and sees no children',
    );
  }

  if (role !== 'parent' && guardian) {
    throw new Error('Forbidden: a guardian link belongs only to the parent role');
  }
}

/**
 * An invite that would change an existing account's role, sent without the
 * confirmation that names the role it is changing from (lane L31). The People
 * page names the change before it is made; the server holds the same line, so
 * an account the page did not list, or a role that changed since the page
 * loaded, is named too instead of being changed on one press.
 */
export class RoleChangeUnconfirmedError extends ConflictError {
  readonly currentRole: PilotRole;

  constructor(loginEmail: string, currentRole: PilotRole, role: InvitableStaffRole) {
    super(
      `${loginEmail} is a ${currentRole} in this organization. Inviting them as a ${role} would change their role, so nothing was changed. The People page names the change and can make it.`,
      'ROLE_CHANGE_UNCONFIRMED',
    );
    this.currentRole = currentRole;
  }
}

/**
 * The refusal for naming an existing non-parent login as a guardian during
 * intake (Jason 2026-09-29, R5 "A": intake refuses it).
 *
 * Provisioning re-roles an existing account to whatever role it is given --
 * that is how the invite surfaces change a role on purpose. Intake promotion
 * gives it `parent`, so a guardian email that happened to belong to a coach,
 * a staff member or an admin turned that person's login into a parent login as
 * a side effect of promoting a child's intake form. Intake refuses instead and
 * leaves the account exactly as it was.
 */
function existingRoleConflict(
  named: { email: string } | { accountId: string },
  existingRole: PilotRole,
  role: InvitableStaffRole,
): ConflictError {
  const [subject, remedy] = 'email' in named
    ? [named.email, 'Use a different email address.']
    : [`account_id "${named.accountId}"`, 'Use a different account_id.'];

  return new ConflictError(
    `Conflict: ${subject} already belongs to an existing ${existingRole} account in this organization. `
    + `Intake does not change an existing account's role, so it cannot make that account a ${role} login. `
    + remedy,
    'EXISTING_ACCOUNT_ROLE_CONFLICT',
  );
}

/**
 * The refusal for naming a deleted guardian login during intake.
 *
 * Provisioning's upsert sets active_flag and the membership back to true and
 * reads nothing about deleted_at, so a family whose guardian login was deleted
 * came back to life as a side effect of promoting a new child with the old
 * email: the guardian could sign in again and see the new child, and the
 * retention purge, which reads deleted_at and role but not active_flag, later
 * hard-deleted that live login and its guardian records, the new child's link
 * included.
 */
function deletedGuardianLoginConflict(loginEmail: string): ConflictError {
  return new ConflictError(
    `Conflict: ${loginEmail} belongs to a guardian login that was deleted. Intake does not restore a deleted login.`,
    'DELETED_GUARDIAN_LOGIN',
  );
}

/**
 * The refusal for naming a guardian login an admin deactivated (active_flag
 * false, deleted_at null) during intake. Provisioning's upsert sets active_flag
 * and the membership back to true, so promoting a child used to switch the
 * login back on as a side effect. Jason 2026-09-30 (OD-2026-09-30-004 d1, A):
 * intake refuses it, and the admin reactivates the login on purpose. The
 * reactivation named here is the People page's parent invite, which does set it
 * back on (it leaves refuseDeactivatedLogin unset). That invite must link the
 * guardian to an athlete record that exists, so the message also gives the
 * order for a family whose only child is the one being promoted.
 */
function deactivatedGuardianLoginConflict(loginEmail: string): ConflictError {
  return new ConflictError(
    `Conflict: ${loginEmail} belongs to a guardian login that was deactivated. Intake does not turn a `
    + 'deactivated login back on. To reactivate it on purpose, add this guardian again on People, '
    + '"Add Coach, Staff Or Guardian", linked to one of their children already on the roster, then promote '
    + 'again. If none is, promote without guardian.account_id first, then add the guardian on People linked '
    + 'to this child.',
    'DEACTIVATED_GUARDIAN_LOGIN',
  );
}

interface GuardianAthleteRow {
  athlete_id: string;
  deleted: boolean;
  dob: string | null;
}

// to_char, not ::text, whose shape follows the session DateStyle.
const GUARDIAN_ATHLETE_SQL = `select athlete_id, deleted_at is not null as deleted, to_char(dob, 'YYYY-MM-DD') as dob
   from pilot.athletes where organization_id = $1 and athlete_id = $2`;

/** Refuses a parent invite naming an athlete this gym does not have, or one that is deleted. The caller refuses an adult. */
function requireInvitedAthlete(athlete: GuardianAthleteRow | null | undefined, athleteId: string): GuardianAthleteRow {
  if (!athlete) {
    throw new Error(`Missing athlete_id: no athlete record "${athleteId}" in this organization`);
  }
  if (athlete.deleted) {
    throw new Error(`Forbidden: athlete record "${athleteId}" is deleted; a guardian cannot be linked to it`);
  }
  return athlete;
}

/**
 * Creates or updates a Microsoft-authenticated staff account and its
 * organization membership.
 *
 * This is the only path by which a coach, organization admin, board member,
 * or other non-athlete role can obtain a working login. Microsoft sign-in
 * resolves an identity purely by `lower(login_email)` + `auth_provider =
 * 'microsoft'`, so an account row written here is what makes an invited
 * person's Entra identity map onto a PPBF role.
 *
 * Provisioning a row here does NOT by itself let someone in: the Microsoft
 * token must still carry the configured tenant claim, so the invitee must
 * also exist in the PPBF Entra tenant (as a member or a B2B guest).
 *
 * `callerInvitableRoles` is the set of roles the caller is authorized to
 * assign. It bounds re-roling as well as creation: an invite may not change
 * the role of an account that currently holds a role the caller could not
 * have assigned in the first place. It defaults to the narrowest caller
 * (ORG_ADMIN_INVITABLE_ROLES) so a caller that forgets to state its authority
 * gets the least of it, never the most.
 *
 * `guardian` is accepted only for the parent role, and when present the
 * account, the pilot.parents record and the pilot.guardian_links row are one
 * transaction -- so a guardian provisioned this way can never sign in without
 * children resolving. Re-inviting the same address with a different athlete
 * adds a second link rather than replacing the first, which is how a guardian
 * of two athletes is built up.
 *
 * A caller inviting a parent must either pass `guardian` or write the
 * pilot.parents and pilot.guardian_links rows itself in the same request; see
 * requireGuardianLinkForParentInvite for why that is enforced by the invite
 * surfaces rather than here.
 *
 * `refuseRoleChange` is for intake promotion's guardian login only: an
 * existing account holding a different role is refused (409) rather than
 * re-roled. The invite surfaces leave it unset, because re-inviting at a new
 * role is how they change a role deliberately.
 *
 * An existing account marked deleted is refused (409) for every caller, the
 * invite surfaces included, rather than reactivated (Jason 2026-09-30,
 * OD-2026-09-30-004 e2, A). It used to be refused only for intake
 * (`refuseDeletedLogin`, removed): a re-invite set a deleted login active
 * again, and it showed as a working account that could never sign in.
 *
 * Deletion and a move to another organization, and for intake a role change
 * or a deactivation, are refused on the read below and again in the account
 * write itself, so a login that is deleted, moved, re-roled or deactivated
 * between the two is still left as it is.
 *
 * `refuseDeactivatedLogin` is intake promotion's only as well: an existing
 * account with active_flag false is refused (409) rather than reactivated
 * (OD-2026-09-30-004 d1). The invite surfaces leave it unset, because
 * re-inviting is how an admin reactivates a login on purpose.
 *
 * `client` runs every statement here, reads included, on the caller's
 * transaction instead of a transaction of its own. Intake promotion passes
 * it, so the guardian's login commits or rolls back with the athlete record
 * and the rest of the promotion (OD-2026-10-03-002 section 5). Omitted, the
 * reads are pooled and the writes are one transaction, as before.
 */
export async function createOrUpdateMicrosoftStaffAccount(params: {
  loginEmail: string;
  organizationId: string;
  role: InvitableStaffRole;
  accountIdHint?: string;
  callerInvitableRoles?: readonly InvitableStaffRole[];
  guardian?: GuardianAthleteLink;
  volunteer?: VolunteerRosterAssignment;
  refuseRoleChange?: boolean;
  refuseDeactivatedLogin?: boolean;
  /**
   * The People page's invite (lane L31): a role change goes through only when
   * the caller names the role it is changing from. undefined leaves every
   * other caller as it was.
   */
  roleChangeConfirmedFrom?: string | null;
}, client?: PoolClient): Promise<StaffProvisionResult> {
  // On the caller's transaction when given. A pooled read there could not see
  // the caller's own uncommitted rows, and a pooled write could wait on a row
  // the caller holds -- a wait Postgres does not see as a deadlock.
  const readOne = async <T extends QueryResultRow>(text: string, values: unknown[]): Promise<T | null> =>
    client ? (await client.query<T>(text, values)).rows[0] ?? null : queryOne<T>(text, values);
  const inTransaction = <T>(fn: (tx: PoolClient) => Promise<T>): Promise<T> =>
    client ? fn(client) : withTransaction(fn);

  const loginEmail = normalizeEmail(params.loginEmail);
  const organizationId = params.organizationId.trim();
  const role = params.role;
  const callerInvitableRoles: readonly string[] = params.callerInvitableRoles ?? ORG_ADMIN_INVITABLE_ROLES;

  if (!organizationId) {
    throw new Error('Missing organization_id');
  }

  if (role !== 'parent' && params.guardian) {
    throw new Error('Forbidden: a guardian link belongs only to the parent role');
  }

  if (role !== 'volunteer' && params.volunteer) {
    throw new Error('Forbidden: a volunteer roster link belongs only to the volunteer role');
  }

  const guardian = params.guardian ? normalizeGuardian(params.guardian) : null;

  // Intake's guardian login keeps the refusal it has always given for a
  // deleted login, code and wording; every other caller gets the general one.
  // refuseRoleChange is what marks the intake call.
  const deletedLoginRefusal = (): ConflictError =>
    params.refuseRoleChange ? deletedGuardianLoginConflict(loginEmail) : deletedLoginConflict(loginEmail);

  // Defense in depth: the type already excludes these, but this module is the
  // privilege boundary, so it re-checks rather than trusting its caller.
  if (!isInvitableStaffRole(role)) {
    throw new Error('Unsupported role');
  }

  const organization = await readOne<{ organization_id: string }>(
    'select organization_id from pilot.organizations where organization_id = $1',
    [organizationId],
  );

  if (!organization) {
    throw new Error('Missing organization_id: organization does not exist');
  }

  // The named athlete before the address: refused after it, an invite for a
  // made-up athlete told a free address (400) from one held elsewhere (403)
  // while creating nothing (A-017). The locked read below decides the write.
  if (guardian) {
    const named = await readOne<GuardianAthleteRow>(GUARDIAN_ATHLETE_SQL, [organizationId, guardian.athleteId]);
    refuseGuardianLinkToAdult(requireInvitedAthlete(named, guardian.athleteId).dob);
  }

  const existing = await readOne<{
    account_id: string;
    organization_id: string | null;
    role: PilotRole;
    auth_provider: AuthProvider;
    is_platform_owner: boolean;
    active_flag: boolean;
    account_deleted: boolean;
  }>(
    `select account_id, organization_id, role, auth_provider, is_platform_owner, active_flag,
            ${accountDeletedSql('a')} as account_deleted
     from pilot.accounts a
     where lower(login_email) = $1`,
    [loginEmail],
  );

  if (existing) {
    // Never let an org-scoped invite touch the platform owner's account. That
    // account is managed solely by the bootstrap path.
    if (existing.is_platform_owner || existing.role === 'platform_owner') {
      throw new LoginHeldElsewhereError('Forbidden: cannot modify a platform owner account', 'platform_owner');
    }

    // Cross-organization takeover guard, matching the athlete create path: an
    // identity already provisioned in one organization cannot be silently
    // re-pointed at another by whoever invites that email next.
    if (existing.organization_id && existing.organization_id !== organizationId) {
      throw new LoginHeldElsewhereError('Forbidden: account already exists in another organization', 'other_organization');
    }

    // Intake's guardian login (R5). After the cross-organization guard, so an
    // account in another gym is refused without its role being named here.
    if (params.refuseRoleChange && existing.role !== role) {
      throw existingRoleConflict({ email: loginEmail }, existing.role, role);
    }

    // After the cross-organization guard, so a deleted login in another gym
    // is refused as "another organization" and nothing more is said of it.
    if (isDeletedAccount(existing)) {
      throw deletedLoginRefusal();
    }

    // An athlete authenticates by PIN. Converting that row to a Microsoft
    // staff account would clear the PIN and strand the athlete, and would
    // move an athlete-scoped record (athlete_id, session history) onto a
    // privileged role. Require the athlete account be handled explicitly
    // instead of mutating it as a side effect of an invite.
    if (existing.role === 'athlete' || existing.auth_provider === 'ppbf_local') {
      throw new Error('Forbidden: this email is already used by a PIN-based athlete account');
    }

    // After the PIN refusal, so a PIN-based login is told what it is rather
    // than sent to a re-invite that would refuse it.
    if (params.refuseDeactivatedLogin && !existing.active_flag) {
      throw deactivatedGuardianLoginConflict(loginEmail);
    }

    // Peer protection. Re-inviting an address is how a role gets changed, and
    // without this an invite could silently demote a sitting organization
    // admin or board member -- roles the inviting admin cannot grant and
    // therefore must not be able to take away. Re-inviting at the SAME role
    // stays allowed: that only reactivates the account.
    if (existing.role !== role && !callerInvitableRoles.includes(existing.role)) {
      throw new Error('Forbidden: this account holds a role you cannot assign, so its role cannot be changed by an invite');
    }

    // After every refusal above, so it is only ever asked of a change that
    // would otherwise be made.
    if (
      params.roleChangeConfirmedFrom !== undefined
      && existing.role !== role
      && params.roleChangeConfirmedFrom !== existing.role
    ) {
      throw new RoleChangeUnconfirmedError(loginEmail, existing.role, role);
    }
  }

  const accountId = existing?.account_id || params.accountIdHint?.trim() || loginEmail;

  if (!existing) {
    // The account_id is a separate primary key from the email. If the caller
    // supplied a hint that collides with an unrelated account, fail rather
    // than overwrite that account's role and organization.
    const accountIdCollision = await readOne<{ organization_id: string | null; role: PilotRole; is_platform_owner: boolean }>(
      'select organization_id, role, is_platform_owner from pilot.accounts where account_id = $1',
      [accountId],
    );

    if (accountIdCollision) {
      const message = 'Forbidden: account_id is already in use by another identity';
      const heldElsewhere = loginHeldElsewhereReason(accountIdCollision, organizationId);
      if (heldElsewhere) throw new LoginHeldElsewhereError(message, heldElsewhere);
      throw new Error(message);
    }
  }

  const { guardianLink, volunteerLink } = await inTransaction(async (client) => {
    // Read again with the row held: the read above is outside the transaction,
    // and the platform owner may have switched the login off since. FOR UPDATE,
    // because the write below is one that can move the login (auth.ts,
    // upsertOrganizationMembership, says why no weaker).
    const held = existing && (await client.query<{ active_flag: boolean }>(
      'select active_flag from pilot.accounts where account_id = $1 for update', [accountId],
    )).rows[0];
    const wasOff = Boolean(existing && !(existing.active_flag && (held?.active_flag ?? true)));
    if (wasOff) {
      await refuseIfPlatformSwitchedOff(client, accountId, organizationId);
    }

    // CL-A19. Today the address cannot change here (the account is found by
    // it), so this is a guard for the day it can; it is in the same
    // transaction, so a refusal below rolls it back.
    await clearMicrosoftIdentityOnLoginEmailChangeTx(client, accountId, loginEmail);

    // refuseDeactivatedLogin is held in this statement, not only in the read
    // above: that read is outside the transaction, so an admin deactivating
    // the login after it would otherwise have it turned back on here. With
    // the flag set, the conflict update touches only an active row; a
    // deactivated one comes back as no row, and the refusal below rolls the
    // transaction back before the membership is written.
    //
    // The same for a deletion and a move to another organization (every
    // caller) and, for intake, a role change: each is a condition of the
    // update, so the row is written only if it is still what the read above
    // saw. Without the organization condition a login moved to another gym
    // after the read was pulled back into this one. Without the owner ones, a
    // login marked the platform owner's after the read lost that mark here.
    const written = await client.query<{ account_id: string }>(
      `insert into pilot.accounts as acct (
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
       values ($1, $2, 'microsoft', $3, $4, false, null, null, true)
       on conflict (account_id) do update set
         login_email = excluded.login_email,
         auth_provider = 'microsoft',
         role = excluded.role,
         organization_id = excluded.organization_id,
         is_platform_owner = false,
         athlete_id = null,
         pin_hash = null,
         active_flag = true,
         updated_at = now()
       where not ${accountDeletedSql('acct')}
         and acct.organization_id = excluded.organization_id
         and not acct.is_platform_owner
         and acct.role <> 'platform_owner'
         and (not $5::boolean or acct.active_flag)
         and (not $6::boolean or acct.role = excluded.role)
         and (not $7::boolean or acct.role = excluded.role or acct.role = $8::text)
       returning account_id`,
      [
        accountId,
        loginEmail,
        role,
        organizationId,
        params.refuseDeactivatedLogin === true,
        params.refuseRoleChange === true,
        // The confirmed change holds in the write too, so a role another admin
        // changed between the read above and here is named, not overwritten.
        params.roleChangeConfirmedFrom !== undefined,
        params.roleChangeConfirmedFrom ?? null,
      ],
    );

    if (written.rows.length === 0) {
      // Which condition refused it, read in the same transaction and only
      // within this organization: a login that is now another gym's gets the
      // answer the read above gives for one, and nothing about it is said.
      const current = await client.query<{ role: PilotRole; is_platform_owner: boolean; account_deleted: boolean }>(
        `select role, is_platform_owner, ${accountDeletedSql('a')} as account_deleted
         from pilot.accounts a where account_id = $1 and organization_id = $2`,
        [accountId, organizationId],
      );
      const row = current.rows[0];

      if (!row) {
        throw new LoginHeldElsewhereError('Forbidden: account already exists in another organization', 'other_organization');
      }
      // The lookup is scoped to this organization, so only the owner marks are left to tell.
      if (loginHeldElsewhereReason({ ...row, organization_id: organizationId }, organizationId)) {
        throw new LoginHeldElsewhereError('Forbidden: cannot modify a platform owner account', 'platform_owner');
      }
      if (isDeletedAccount(row)) {
        throw deletedLoginRefusal();
      }
      if (params.refuseRoleChange && row.role !== role) {
        throw existingRoleConflict({ email: loginEmail }, row.role, role);
      }
      if (
        params.roleChangeConfirmedFrom !== undefined
        && row.role !== role
        && row.role !== params.roleChangeConfirmedFrom
      ) {
        throw new RoleChangeUnconfirmedError(loginEmail, row.role, role);
      }
      throw deactivatedGuardianLoginConflict(loginEmail);
    }

    // Until one login can switch between gyms, a guardian's is used in one
    // (GYM2_PLAN.md, 1c), by the deletion's own rule for "used". Read here, with
    // the login's row held by the write above.
    if (role === 'parent' && await otherGymUsingLogin(client, accountId, organizationId)) {
      throw new LoginHeldElsewhereError('Forbidden: this login is in use in another organization', 'other_organization');
    }

    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
       values ($1, $2, $3, true)
       on conflict (account_id, organization_id) do update
         set role = excluded.role,
             active_flag = true,
             updated_at = now()`,
      [accountId, organizationId, role],
    );

    if (existing) {
      // Role or organization may have just changed. resolvePrincipal reads
      // the membership role live on every request and judges the session's
      // credential against it and pilot.accounts.role, so any session minted
      // here under the previous configuration must not survive this write.
      //
      // Another gym's sessions take their role from that gym, and go on, unless
      // this write makes them unsafe: the login was off or signed in another
      // way, or the credential the home role needs changed. The last is also
      // read off each session, since the role may have changed since the read
      // above (leaveHomeGym says why the home role decides).
      const needed = requiredCredentialFor({ role });
      const everywhere = wasOff
        || existing.auth_provider !== 'microsoft'
        || requiredCredentialFor({ role: existing.role }) !== needed;
      await client.query(
        `update pilot.session_tokens set revoked_at = now()
          where account_id = $1 and revoked_at is null
            and (organization_id = $2 or $3::boolean or ($4::text <> 'magic_link' and sign_in_method is distinct from $4::text))`,
        [accountId, organizationId, everywhere, needed],
      );
    }

    let guardianLink: { parentId: string; athleteId: string } | null = null;

    if (guardian) {
      // Checked here rather than left to the guardian_links foreign key: a
      // constraint violation surfaces as an opaque 500, and an admin who
      // mistyped a record id needs to be told which id had no athlete behind it.
      // Inside the transaction, so the athlete cannot be removed between the
      // check and the link.
      //
      // A deleted athlete is refused too (deletion scope B, "10 C"). The
      // people console no longer lists or removes a link to a deleted athlete,
      // so a link written here would be one nobody could see or take back.
      // `for share` holds the row against deleteAthleteRecord's `for update`
      // until this transaction ends, so the mark cannot land between this read
      // and the link.
      //
      // An athlete who is 18 or over is refused too (lane GA,
      // guardianAccess.refuseGuardianLinkToAdult): the date of birth rides on
      // the same locked read, so it cannot change before the link is written,
      // and the refusal comes before the guardian record and the link. The
      // whole invite rolls back with it, the account and membership included.
      // The same three refusals ran before the address was looked up; these
      // hold them for an athlete deleted or changed since.
      const athlete = await client.query<GuardianAthleteRow>(
        `${GUARDIAN_ATHLETE_SQL} for share`,
        [organizationId, guardian.athleteId],
      );
      refuseGuardianLinkToAdult(requireInvitedAthlete(athlete.rows[0], guardian.athleteId).dob);

      // One pilot.parents record per account, reused across invites so a
      // guardian of two athletes ends up with two links rather than two
      // guardian records that each resolve half their family.
      //
      // THE ROSTER IMPORT GETS THERE FIRST. The laptop seeder (scripts/seed-data.ts,
      // retired 2026-10-03, OD-2026-10-03-002 section 10) wrote a pilot.parents row per guardian on the roster with a content-hashed
      // parent_id and account_id left NULL -- deliberately, because importing a
      // family must not mint logins. That row already carries a guardian_link per
      // sibling. Matching only on account_id or the derived id therefore missed
      // it entirely: the invite inserted a SECOND row for the same human, the
      // account attached to the new row, and every imported sibling link stayed
      // on the orphaned one. The guardian signed in and saw exactly the one child
      // named in their invite, with no indication the rest existed.
      //
      // So an unclaimed row whose email matches is a candidate to CLAIM rather
      // than an obstacle. Email is the right key: it is what the importer
      // deduplicates guardians on, and it is normalized identically on both sides
      // (trim + lowercase). A row carrying no email cannot be claimed here -- the
      // only thing left to match on would be the name, and merging two families
      // because two adults share a name is worse than the duplicate row.
      const derivedParentId = `par-${accountId}`;
      // email_matches is nullable, not boolean: a row with no email compares
      // NULL against the address, which is neither a match nor a mismatch. The
      // filter below treats it as "not claimable", which is the intended reading.
      const parentRows = await client.query<{
        parent_id: string;
        account_id: string | null;
        email_matches: boolean | null;
      }>(
        `select parent_id,
                account_id,
                (nullif(lower(trim(coalesce(email, ''))), '') = $4) as email_matches
         from pilot.parents
         where organization_id = $1
           and (
             account_id = $2
             or parent_id = $3
             or (account_id is null and nullif(lower(trim(coalesce(email, ''))), '') = $4)
           )
         order by parent_id asc`,
        [organizationId, accountId, derivedParentId, loginEmail],
      );

      /*
       * ONE LOGIN CAN HOLD TWO GUARDIAN RECORDS (GUARDREC-1, 8A-F2):
       * pilot.parents has no unique key on account_id. A re-invite for an
       * athlete one of them already guards must land on THAT record; the first
       * by id would give the athlete a second guardian record for the same
       * person, whose consent would then be asked for twice. With none linked
       * to this athlete, the first by id, as before.
       */
      const ownRecords = parentRows.rows.filter((row) => row.account_id === accountId);
      let ownRecord = ownRecords[0];
      if (ownRecords.length > 1) {
        const alreadyLinked = await client.query<{ parent_id: string }>(
          `select parent_id from pilot.guardian_links
            where organization_id = $1 and athlete_id = $2 and parent_id = any($3::text[])
            order by parent_id asc
            limit 1`,
          [organizationId, guardian.athleteId, ownRecords.map((row) => row.parent_id)],
        );
        const linkedId = alreadyLinked.rows[0]?.parent_id;
        ownRecord = ownRecords.find((row) => row.parent_id === linkedId) ?? ownRecord;
      }

      let parentId: string;
      if (ownRecord) {
        parentId = ownRecord.parent_id;
      } else {
        const claimable = parentRows.rows.filter((row) => row.account_id === null && row.email_matches === true);

        if (claimable.length > 1) {
          // Two unclaimed records for one address means the import ran on a file
          // that disagreed with itself. Picking one would silently strand the
          // other's children, which is the very failure this block exists to fix,
          // so it stops and says so instead.
          throw new Error(
            'Conflict: more than one unclaimed guardian record carries this email address, so the record to claim is ambiguous',
          );
        }

        if (claimable.length === 1) {
          parentId = claimable[0].parent_id;
        } else if (parentRows.rows.length > 0) {
          // Something holds the derived id, or an unclaimed record sits on it
          // under a different address. Either way it is not this guardian's, and
          // linking to it would hand this account that family's children.
          throw new Error('Forbidden: guardian record id is already in use by another guardian');
        } else {
          parentId = derivedParentId;
        }
      }

      await client.query(
        `insert into pilot.parents (organization_id, parent_id, account_id, full_name, email)
         values ($1, $2, $3, $4, $5)
         on conflict (organization_id, parent_id) do update set
           account_id = excluded.account_id,
           full_name = excluded.full_name,
           email = excluded.email,
           updated_at = now()`,
        [organizationId, parentId, accountId, guardian.fullName, loginEmail],
      );

      // Exclusive consent-set lock before the link: this guardian joins the
      // set every consent reader evaluates (consentSetLock.ts). Taken after the
      // athlete row's FOR SHARE above; the consent readers lock no
      // pilot.athletes row, so the two cannot meet in the opposite order.
      await lockConsentSet(client, organizationId, guardian.athleteId, 'exclusive');

      await client.query(
        `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
         values ($1, $2, $3, $4)
         on conflict (organization_id, parent_id, athlete_id) do update set
           relationship_to_athlete = excluded.relationship_to_athlete,
           updated_at = now()`,
        [organizationId, parentId, guardian.athleteId, guardian.relationshipToAthlete],
      );

      guardianLink = { parentId, athleteId: guardian.athleteId };
    }

    let volunteerLink: { volunteerId: string } | null = null;

    if (role === 'volunteer') {
      // Unconditional -- unlike guardian, this never depends on the caller
      // passing anything. The bug this closes is that a volunteer account and
      // a pilot.volunteers row were two permanently disconnected records with
      // nothing anywhere linking them; making the link opt-in would leave
      // exactly that gap open for every invite that does not know to ask for
      // it (which today is every invite -- neither the org-admin nor the
      // platform-owner staff route sends a `volunteer` field).
      //
      // Re-invites (the account already `existing`) must not spawn a second
      // roster row each time, so an account already carrying one is found and
      // reused before anything is created or linked, mirroring how guardian
      // reuses one pilot.parents record per account rather than minting a new
      // one on every invite.
      const ownVolunteerRow = await client.query<{ volunteer_id: string }>(
        'select volunteer_id from pilot.volunteers where organization_id = $1 and account_id = $2',
        [organizationId, accountId],
      );

      if ((ownVolunteerRow.rowCount ?? 0) > 0) {
        volunteerLink = { volunteerId: ownVolunteerRow.rows[0].volunteer_id };
      } else if (params.volunteer?.volunteerId) {
        const targetVolunteerId = params.volunteer.volunteerId.trim();

        // Same reasoning as the athlete check above: a constraint violation
        // reads as an opaque 500, and inside the transaction so the row
        // cannot be claimed by someone else between the check and the link.
        const targetRow = await client.query<{ volunteer_id: string; account_id: string | null }>(
          'select volunteer_id, account_id from pilot.volunteers where organization_id = $1 and volunteer_id = $2',
          [organizationId, targetVolunteerId],
        );

        if (targetRow.rowCount === 0) {
          throw new Error(`Missing volunteer_id: no volunteer record "${targetVolunteerId}" in this organization`);
        }

        if (targetRow.rows[0].account_id && targetRow.rows[0].account_id !== accountId) {
          throw new Error('Forbidden: this volunteer roster row is already linked to a different account');
        }

        await client.query(
          `update pilot.volunteers
           set account_id = $3, updated_at = now()
           where organization_id = $1 and volunteer_id = $2`,
          [organizationId, targetVolunteerId, accountId],
        );

        volunteerLink = { volunteerId: targetVolunteerId };
      } else {
        // Reuses createVolunteer (volunteers.ts) rather than duplicating its
        // insert here. fullName falls back to the login email -- the same
        // honest-placeholder convention `accountId` above already uses --
        // rather than inventing a name nobody supplied; every field this
        // leaves unset stays editable afterward on the volunteer-management
        // console.
        const newVolunteerId = await createVolunteer(
          {
            organizationId,
            fullName: params.volunteer?.fullName?.trim() || loginEmail,
            roleFocus: params.volunteer?.roleFocus?.trim() || null,
            availability: params.volunteer?.availability?.trim() || null,
            certificationStatus: params.volunteer?.certificationStatus?.trim() || null,
            backgroundCheckStatus: params.volunteer?.backgroundCheckStatus?.trim() || null,
            notes: params.volunteer?.notes ?? null,
            accountId,
          },
          client,
        );

        volunteerLink = { volunteerId: newVolunteerId };
      }
    }

    return { guardianLink, volunteerLink };
  });

  return {
    accountId,
    organizationId,
    role,
    loginEmail,
    created: !existing,
    guardianLink,
    volunteerLink,
  };
}

/**
 * Refuses, before anything is written, every guardian login that intake
 * promotion's call to createOrUpdateMicrosoftStaffAccount (role parent,
 * refuseRoleChange, refuseDeactivatedLogin) would refuse or would not use as
 * named.
 *
 * Intake promotion provisions the guardian's login after the athlete record
 * and the athlete's account. Before its writes became one transaction
 * (OD-2026-10-03-002 section 5) a refusal from provisioning landed with those
 * already written; now it rolls them back, and this still refuses before the
 * transaction opens. This runs the same lookups, writes nothing, and refuses in the same
 * order, so the caller can refuse first. Provisioning keeps every check it
 * has; this only moves the refusals earlier.
 *
 * Refused:
 *  - the platform owner's account, and an account in another organization, by
 *    email or by account_id -- LoginHeldElsewhereError, as provisioning does;
 *  - an existing account whose role is not parent (R5, Jason 2026-09-29) --
 *    409, and the account is left exactly as it was;
 *  - an existing parent login that was deleted (deleted_at set) -- 409.
 *    Provisioning refuses it too, for every caller; this is intake's wording
 *    of it (deletedGuardianLoginConflict);
 *  - an existing parent account that signs in with a PIN, which provisioning
 *    refuses to convert;
 *  - an existing parent login an admin deactivated (active_flag false) -- 409.
 *    Provisioning would reactivate it; see deactivatedGuardianLoginConflict;
 *  - an account_id hint the email's existing login would override.
 *    Provisioning resolves by email first and keeps the login an email already
 *    has, ignoring the hint, so a caller that went on using its own hint --
 *    intake linking the guardian record to it -- pointed at an account the
 *    email does not belong to, possibly another family's parent login;
 *  - for a new email, an account_id another identity already holds. When
 *    that identity is a non-parent account in this organization, and not the
 *    platform owner's, the R5 refusal names it.
 */
export async function assertGuardianLoginProvisionable(params: {
  loginEmail: string;
  organizationId: string;
  accountIdHint: string;
}): Promise<void> {
  const role: InvitableStaffRole = 'parent';
  const loginEmail = normalizeEmail(params.loginEmail);
  const organizationId = params.organizationId.trim();
  const hint = params.accountIdHint.trim();

  const existing = await queryOne<{
    account_id: string;
    organization_id: string | null;
    role: PilotRole;
    auth_provider: AuthProvider;
    is_platform_owner: boolean;
    deleted_at: string | null;
    active_flag: boolean;
  }>(
    `select account_id, organization_id, role, auth_provider, is_platform_owner,
            deleted_at::text as deleted_at, active_flag
     from pilot.accounts
     where lower(login_email) = $1`,
    [loginEmail],
  );

  if (existing) {
    const heldElsewhere = loginHeldElsewhereReason(existing, organizationId);
    if (heldElsewhere) {
      throw new LoginHeldElsewhereError(
        heldElsewhere === 'platform_owner'
          ? 'Forbidden: cannot modify a platform owner account'
          : 'Forbidden: account already exists in another organization',
        heldElsewhere,
      );
    }

    if (existing.role !== role) {
      throw existingRoleConflict({ email: loginEmail }, existing.role, role);
    }

    if (existing.deleted_at) {
      throw deletedGuardianLoginConflict(loginEmail);
    }

    if (existing.auth_provider === 'ppbf_local') {
      throw new Error(
        'Forbidden: this email is already used by a PIN-based account, which cannot be provisioned as a Microsoft login',
      );
    }

    if (!existing.active_flag) {
      throw deactivatedGuardianLoginConflict(loginEmail);
    }

    if (hint && existing.account_id !== hint) {
      throw new ConflictError(
        `Conflict: ${loginEmail} already belongs to a different login account than "${hint}". `
        + 'Send the account_id that email already has, or the email that belongs to this account_id.',
        'ACCOUNT_ID_HINT_NOT_KEPT',
      );
    }
    return;
  }

  const accountIdCollision = await queryOne<{
    account_id: string;
    organization_id: string;
    role: PilotRole;
    is_platform_owner: boolean;
  }>(
    'select account_id, organization_id, role, is_platform_owner from pilot.accounts where account_id = $1',
    [hint || loginEmail],
  );

  if (accountIdCollision) {
    // Provisioning's own message for the same refusal, word for word.
    const message = 'Forbidden: account_id is already in use by another identity';
    // Before the role is named: the platform owner's login may be homed here.
    const heldElsewhere = loginHeldElsewhereReason(accountIdCollision, organizationId);
    if (heldElsewhere) throw new LoginHeldElsewhereError(message, heldElsewhere);

    if (accountIdCollision.role !== role) {
      throw existingRoleConflict({ accountId: accountIdCollision.account_id }, accountIdCollision.role, role);
    }

    throw new Error(message);
  }
}

interface GuardianRecordRow {
  parent_id: string;
  account_id: string | null;
  login_deleted: boolean;
}

const GUARDIAN_RECORD_SQL = `select p.parent_id, p.account_id, coalesce(${accountDeletedSql('a')}, false) as login_deleted
   from pilot.parents p
   left join pilot.accounts a on a.account_id = p.account_id
  where p.organization_id = $1`;

/**
 * Removes one guardian-to-athlete link.
 *
 * Refuses to remove the last one an account holds, unless that login is
 * deleted (it cannot sign in at all). A parent account with no
 * link is precisely the state this module exists to make impossible: it signs
 * in, reads as healthy, and shows an empty list of children. Correcting a
 * mislinked guardian is therefore link-the-right-athlete-then-remove, in that
 * order, and never leaves a family with an account that shows them nothing.
 *
 * ALSO refuses while that guardian's media consent for that athlete stands
 * WITHDRAWN, because this DELETE is the one action that can turn a standing
 * NO into a YES without anybody signing anything. See the comment on the
 * check itself for the mechanism. Owner decision, 2026-08-28.
 */
export async function removeGuardianLink(params: {
  organizationId: string;
  athleteId: string;
  /** The guardian's login. The usual form; every rule below applies. */
  accountId?: string;
  /**
   * The guardian RECORD, for a guardian who has no login (pilot.parents
   * account_id NULL: a paper-only guardian from the consent desk, or an intake
   * row never claimed; OD-2026-10-07-009). Refused for a record that has a
   * login -- that guardian is removed by account, so the last-link rule
   * below still protects them. A paper-only guardian signs in to nothing, so
   * removing their only link strands nobody, and that rule does not apply;
   * the withdrawn-consent refusal does, unchanged.
   *
   * Also taken for a record whose login is DELETED: the People page no longer
   * lists that login. Every record of the login is then unlinked, as if named by
   * account; the last-link rule does not apply, because a deleted login cannot
   * sign in.
   */
  parentId?: string;
}): Promise<{
  parentId: string;
  parentIds?: string[];
  athleteId: string;
  /** Present only when the guardian's login is deleted, for the audit row. */
  deletedLoginAccountId?: string;
}> {
  const organizationId = params.organizationId.trim();
  const accountId = params.accountId?.trim() ?? '';
  const paperParentId = params.parentId?.trim() ?? '';
  const athleteId = params.athleteId.trim();

  if (!organizationId || !athleteId || (!accountId && !paperParentId)) {
    throw new Error('Missing organization_id, athlete_id, and one of account_id or parent_id');
  }
  if (accountId && paperParentId) {
    throw new Error('Unsupported: name the guardian by account_id or by parent_id, not both');
  }

  return withTransaction(async (client) => {
    // Held to commit, so this and a deletion of the login queue: every rule
    // below reads one deletion state, and the audit row says that one. The
    // login before the links, as deletion, the invite and the email move take
    // it. NOT a login already deleted: that is not undone, and the purge takes
    // links before such a login, so waiting on it here could deadlock. By
    // record, a login that is not deleted is refused below, so none is taken.
    if (accountId) {
      await client.query(
        `select 1 from pilot.accounts a
          where a.account_id = $2 and not ${accountDeletedSql('a')}
            and exists (select 1 from pilot.parents p where p.organization_id = $1 and p.account_id = a.account_id)
            for share of a`,
        [organizationId, accountId],
      );
    }

    const parentRows = paperParentId
      ? await client.query<GuardianRecordRow>(`${GUARDIAN_RECORD_SQL} and p.parent_id = $2`, [organizationId, paperParentId])
      : await client.query<GuardianRecordRow>(`${GUARDIAN_RECORD_SQL} and p.account_id = $2`, [organizationId, accountId]);

    if (parentRows.rowCount === 0) {
      throw new Error(
        paperParentId
          ? 'Not found: no guardian record with that id in your organization'
          : 'Not found: this account holds no guardian record in your organization',
      );
    }
    const recordAccountId = parentRows.rows[0].account_id;
    // Only an explicit yes: anything else keeps the refusal below.
    const loginDeleted = parentRows.rows[0].login_deleted === true;
    if (paperParentId && recordAccountId !== null && !loginDeleted) {
      throw new Error(
        'Forbidden: this guardian has a login. Remove the link from their account on the People page, where the rule against leaving an account that sees nothing applies.',
      );
    }

    const guardianRecords = paperParentId && recordAccountId !== null
      ? await client.query<GuardianRecordRow>(`${GUARDIAN_RECORD_SQL} and p.account_id = $2`, [organizationId, recordAccountId])
      : parentRows;
    const parentIds = guardianRecords.rows.map((row) => row.parent_id);

    /*
     * A link to a deleted athlete is neither offered nor counted. It is not
     * offered because the people console no longer lists it (deletion scope
     * B, "10 C"); it is not counted because the last-link refusal below exists
     * so a guardian is never left signing in to see nothing, and a deleted
     * child shows them nothing. Counting it let an admin remove a guardian's
     * one live link while a deleted child's link kept the count at two.
     */
    const links = await client.query<{ parent_id: string; athlete_id: string }>(
      `select gl.parent_id, gl.athlete_id
       from pilot.guardian_links gl
       where gl.organization_id = $1 and gl.parent_id = any($2::text[])
         and ${athleteNotDeletedSql('gl')}`,
      [organizationId, parentIds],
    );

    /*
     * EVERY LINK THIS LOGIN HOLDS TO THE ATHLETE (GUARDREC-1, 8A-F3). One
     * login can hold two guardian records (pilot.parents has no unique key on
     * account_id), each linked to the same child. Removing one left the other,
     * so the child stayed visible while the screen said access had ended. The
     * paper-only path names a single record, so it has at most one target.
     */
    const targets = links.rows
      .filter((row) => row.athlete_id === athleteId)
      .sort((a, b) => (a.parent_id < b.parent_id ? -1 : a.parent_id > b.parent_id ? 1 : 0));
    const target = targets[0];
    if (!target) {
      throw new Error('Not found: that athlete is not linked to this guardian');
    }

    /*
     * THE LOCK, AND WHY IT IS TAKEN BEFORE THE CONSENT READ BELOW.
     *
     * Round-review finding (Codex, PR #823): the consent read was an ordinary
     * SELECT with nothing serializing it against a concurrent withdrawal, so
     * an INSERT landing between the read and the DELETE was lost -- the
     * withdrawal committed, the link vanished, and checkGuardianMediaConsent
     * stopped asking that guardian. The exact bypass this refusal exists to
     * prevent, arriving through timing instead of through a missing check.
     *
     * ONE ROW, NOT A SET, and that is deliberate. The withdrawal path's sweep
     * (publication.ts suppressPublishedMediaForAthlete) locks
     * `where organization_id = $1 and athlete_id = $2 for update` -- every
     * guardian of one athlete. Locking every athlete of one guardian here
     * would give two transactions overlapping sets acquired in opposite
     * orders, which is a deadlock waiting for load. So this locks precisely
     * the row it is about to delete. By account it already holds the login row
     * (above), so the order here is login, then links: a path that takes links
     * and then a live login's row would cross it.
     *
     * WHAT THE LOCK CLOSES. Under READ COMMITTED each statement takes a fresh
     * snapshot, so the consent read below -- issued AFTER this lock is held --
     * sees every withdrawal committed up to that moment. And it orders this
     * transaction against the sweep: either the sweep holds the row and this
     * waits for it (then reads the withdrawal and refuses), or this holds the
     * row and the sweep waits (and afterwards finds no link, because the
     * unlink was decided before the withdrawal existed).
     *
     * THE WRITE SIDE TAKES IT TOO (owner decision D-2): withdrawMediaConsent
     * locks this same row FOR UPDATE before inserting its waiver, in one
     * transaction (guardianConsent.ts writeMediaConsentUnderLock). So a
     * withdrawal either commits before this lock is granted, and the read
     * below sees it and refuses, or waits until this unlink has committed.
     * No insert can land between the read and the DELETE. This comment said
     * otherwise until the write path took the lock.
     */
    if (targets.length === 1) {
      await lockGuardianLink(client, organizationId, target.parent_id, athleteId);
    } else {
      /* Several rows of ONE athlete: every guardian row of that athlete, by
         the shared helper, in the shared order -- exactly what the withdrawal
         sweep takes (publication.ts), so the two queue rather than cross.
         Row locks on guardian_links go only through guardianConsent.ts
         (guardianLinkLockOrderSource.test.ts). */
      await lockGuardianLinksForAthlete(client, organizationId, athleteId, 'update');
    }

    /*
     * A withdrawal is a standing NO, and this DELETE is the one action that
     * can silently turn it into a YES.
     *
     * checkGuardianMediaConsent (guardianConsent.ts) resolves an athlete's
     * guardians from pilot.guardian_links LIVE on every call, then reads each
     * one's current photo_media waiver. Removing this row does not reverse
     * the withdrawal -- it removes the guardian who made it from the set
     * being asked. For an athlete with a second, consenting guardian the
     * answer flips from blocked to allowed. For an athlete whose only
     * guardian this was, perGuardian goes EMPTY, and the video playback gate
     * (api/pilot/video/[videoId]) reads an empty set as "no guardian excluded
     * this" and serves the footage. Either way an administrative click, not a
     * signature, is what restored the media.
     *
     * So the unlink is refused while the withdrawal stands. The way out is
     * the same one that reverses a withdrawal anywhere else on this platform:
     * that guardian signs a fresh consent through their own console
     * (pilot.waivers is append-only and every reader takes the latest row per
     * guardian), and then the link can be removed. An org admin cannot clear
     * it on their behalf, which is the entire point -- if they could, the
     * refusal would only be a speed bump.
     *
     * CHECKED BEFORE THE STRUCTURAL RULE BELOW, deliberately. If the
     * last-link refusal ran first, the "withdrawn AND only link" case would
     * never mention the withdrawal at all, and an admin would work around the
     * structural rule (link another athlete, come back) without ever learning
     * why the removal is actually refused. A safeguarding fact must not be
     * masked by a housekeeping one.
     *
     * SCOPED TO photo_media on purpose, and that scope is a checked claim,
     * not an assumption: it is the only waiver type whose evaluation joins
     * guardian_links. getAthleteWaiverStatus (waiverCompliance.ts) reads by
     * athlete_id alone, so unlinking a guardian moves no travel or
     * medical_release answer. Those two readers were read; the rest of the
     * codebase was not, so this says what was checked and no more.
     */
    // Every target is checked before anything is deleted: a withdrawal on
    // either record refuses the whole removal.
    let withdrawn = false;
    let photoOnly = false;
    for (const each of targets) {
      const currentConsent = await client.query<{ status: string; covers_video: boolean }>(
        `select status, covers_video
           from pilot.waivers
          where organization_id = $1 and athlete_id = $2 and parent_id = $3 and waiver_type = $4
          order by created_at desc
          limit 1`,
        [organizationId, athleteId, each.parent_id, MEDIA_CONSENT_WAIVER_TYPE],
      );
      if (currentConsent.rows[0]?.status === 'withdrawn') {
        withdrawn = true;
        break;
      }
      photoOnly ||= currentConsent.rows[0]?.covers_video === false;
    }

    if (withdrawn) {
      throw new Error(
        'Forbidden: this guardian has withdrawn media consent for this athlete. Removing the link would '
        + 'drop that withdrawal out of the consent check rather than reverse it, so the athlete\'s media '
        + 'would become usable again without anyone consenting. Only a new signed consent from that '
        + 'guardian clears this, and the link can be removed after that.',
      );
    }

    // A deleted guardian's photo-only choice keeps restricting the child, as a
    // withdrawal does (OD-2026-10-05-023), so unlinking must not drop it.
    if (loginDeleted && photoOnly) {
      throw new Error(
        'Forbidden: this deleted guardian allowed photos only for this athlete. Their choice still protects the '
        + 'athlete after the deletion, and removing the link would drop it.',
      );
    }

    // A guardian with no login, or a deleted one, signs in to nothing, so the
    // last link is not protecting anyone and may be removed too. The
    // pilot.parents row itself stays: pilot.waivers.parent_id references it
    // and an earlier signed consent may still cite it.
    // Counted in ATHLETES, not link rows: a login reaching its only child
    // through two records holds two rows and still only one child (GUARDREC-1).
    const linkedAthletes = new Set(links.rows.map((row) => row.athlete_id));
    if (linkedAthletes.size === 1 && recordAccountId !== null && !loginDeleted) {
      throw new Error(
        'Forbidden: this is the only athlete this guardian is linked to, and removing it would leave an account that signs in and sees nothing. Link them to the correct athlete first, then remove this one.',
      );
    }

    for (const each of targets) {
      await client.query(
        'delete from pilot.guardian_links where organization_id = $1 and parent_id = $2 and athlete_id = $3',
        [organizationId, each.parent_id, athleteId],
      );
    }

    // parentId is the first, as before. parentIds is present only when more
    // than one record's link was removed, so the one-link answer every caller
    // and test already reads keeps its exact shape.
    return {
      parentId: target.parent_id,
      ...(targets.length > 1 ? { parentIds: targets.map((row) => row.parent_id) } : {}),
      athleteId,
      ...(loginDeleted && recordAccountId !== null ? { deletedLoginAccountId: recordAccountId } : {}),
    };
  });
}

/**
 * The gym's name as the platform owner registered it (pilot.organizations),
 * for the admin people console's header. That header printed the
 * organization id ("punxsy_prominence") where a name belongs (audit F-008).
 * Null when the row or its name is missing: the console then prints no gym
 * line rather than the id.
 */
export async function getOrganizationName(organizationId: string): Promise<string | null> {
  const row = await queryOne<{ organization_name: string | null }>(
    'select organization_name from pilot.organizations where organization_id = $1',
    [organizationId],
  );
  const name = row?.organization_name?.trim();
  return name ? name : null;
}

/**
 * Lists every account holding a membership in an organization, with enough
 * status detail for the admin people console to show who can actually sign in.
 *
 * `has_pin` is a boolean derived from pin_hash -- the hash itself never leaves
 * the database.
 *
 * `includeAthletes: false` leaves every athlete membership out, in the query
 * rather than after it, so an athlete's login email and has-PIN never reach
 * the caller's process. The platform staff list passes it: the platform owner
 * sees a gym's staff and parents, never its athletes' logins
 * (OD-2026-09-28-005; OD-2026-10-08-003 R3). The gym's own people console
 * keeps the default.
 */
export async function listOrganizationMembers(
  organizationId: string,
  options: { includeAthletes?: boolean } = {},
): Promise<OrganizationMember[]> {
  const athleteRowsSql = options.includeAthletes === false ? "and om.role <> 'athlete'" : '';
  return query<OrganizationMember>(
    `select
       a.account_id,
       a.login_email,
       a.auth_provider,
       om.role,
       a.athlete_id,
       a.active_flag,
       (a.pin_hash is not null) as has_pin,
       om.active_flag as membership_active,
       ap.staff_display_name,
       a.created_at,
       a.updated_at
     from pilot.organization_memberships om
     join pilot.accounts a on a.account_id = om.account_id
     left join pilot.account_profiles ap
       on ap.organization_id = om.organization_id and ap.account_id = om.account_id
     where om.organization_id = $1
       -- A deleted athlete's login leaves the list (deletion scope B, "10 C"):
       -- the login itself is marked, or the athlete record it names in THIS
       -- gym is. Only athlete memberships: a staff or guardian login marked
       -- deleted is not an athlete's row, and a coach who was once an athlete
       -- keeps their athlete_id but is listed as the coach they now are.
       and not (
         om.role = 'athlete'
         and (
           a.deleted_at is not null
           or exists (
             select 1 from pilot.athletes deleted_athlete
              where deleted_athlete.organization_id = om.organization_id
                and deleted_athlete.athlete_id = a.athlete_id
                and deleted_athlete.deleted_at is not null)))
       -- A deleted guardian's login leaves the list too: it waits for the
       -- retention purge. One an admin deactivated stays, because the admin
       -- reactivates it on purpose (OD-2026-09-30-004 d1). A deleted staff
       -- login is not decided here.
       and not (om.role = 'parent' and ${accountDeletedSql('a')})
       ${athleteRowsSql}
     order by
       case om.role
         when 'organization_admin' then 1
         when 'admin' then 2
         when 'coach' then 3
         when 'board' then 4
         when 'staff' then 5
         when 'volunteer' then 6
         when 'parent' then 7
         else 8
       end,
       a.account_id asc`,
    [organizationId],
  );
}

/**
 * Every guardian-to-athlete link in an organization, keyed by the guardian's
 * account.
 *
 * The people console pairs this with listOrganizationMembers so a parent row
 * can state which children it actually resolves. Without it a stranded parent
 * -- one provisioned before the link became mandatory -- renders as an
 * ordinary healthy Microsoft account.
 *
 * pilot.parents.account_id is nullable, because intake can record a guardian
 * who has no login. Those rows are excluded rather than shown against a blank
 * account.
 */
export async function listOrganizationGuardianLinks(organizationId: string): Promise<OrganizationGuardianLink[]> {
  const rows = await query<Omit<OrganizationGuardianLink, 'link_ended'> & { dob: string | null }>(
    `select
       p.account_id,
       gl.parent_id,
       gl.athlete_id,
       ath.full_name as athlete_full_name,
       gl.relationship_to_athlete,
       to_char(ath.dob, 'YYYY-MM-DD') as dob
     from pilot.guardian_links gl
     join pilot.parents p
       on p.organization_id = gl.organization_id and p.parent_id = gl.parent_id
     join pilot.athletes ath
       on ath.organization_id = gl.organization_id and ath.athlete_id = gl.athlete_id
     where gl.organization_id = $1 and p.account_id is not null
       and ath.deleted_at is null
     order by p.account_id asc, ath.full_name asc`,
    [organizationId],
  );
  return rows.map(({ dob, ...link }) => ({ ...link, link_ended: guardianLinkEnded(dob) }));
}
