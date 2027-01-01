/**
 * READS AND WRITES FOR pilot.account_profiles.
 *
 * The rules live next door in profileIdentity.ts (what a ring name may be) and
 * profileVisibility.ts (who may see a face). This file does the joins and
 * nothing else, so those two stay testable without a database.
 *
 * THE ONE THING TO UNDERSTAND BEFORE EDITING
 *
 * resolveRelationship() below is the only place that decides how a viewer
 * stands to a subject, and it answers using the same two joins access.ts uses
 * -- pilot.athletes.coach_id for "your coach" and pilot.guardian_links for
 * "your guardian". It does not invent a second definition of either. And every
 * athlete-scoped read in this file calls assertActorCanAccessAthlete FIRST, so
 * the existing child-account boundary is the floor: nothing here can widen what
 * access.ts already refused, only narrow it further.
 *
 * Narrowing further is the point. access.ts lets an organization_admin read any
 * athlete record in their organization, which is right for a record and wrong
 * for a photograph of somebody's twelve-year-old.
 */

import { assertActorCanAccessAthlete, isOrganizationAdminRole, type ActorIdentity } from './access';
import { query, queryOne } from './db';
import { accountNotDeletedSql } from './deletedAthletes';
import { ValidationError } from './errors';
import { storedStaffNameSql } from './staffDisplayNameRead';
import { bareTypedStaffName, deriveStaffDisplayName, isOwnAccountId } from '@/src/shared/coachDisplayName';
import { guardianLinkEnded } from './guardianAccess';
import {
  FAMILY_NAME_FLOOR,
  normalizeCorner,
  normalizeProgram,
  type CornerChoice,
  type ProgramChoice,
  NICKNAME_LOCK_HOURS,
} from './profileIdentity';
import {
  normalizePhotoReviewState,
  type PhotoReviewState,
  type ProfileRelationship,
  type ProfileSubject,
} from './profileVisibility';

export interface AccountProfileRow {
  organization_id: string;
  account_id: string;
  display_nickname: string | null;
  nickname_cleared_at: string | null;
  corner: string;
  program: string;
  photo_blob_path: string | null;
  photo_content_type: string | null;
  photo_review_state: string;
  photo_uploaded_at: string | null;
  photo_sha256: string | null;
}

export interface AccountProfile {
  readonly organizationId: string;
  readonly accountId: string;
  readonly nickname: string | null;
  readonly nicknameClearedAt: string | null;
  readonly corner: CornerChoice;
  readonly program: ProgramChoice;
  readonly photoBlobPath: string | null;
  readonly photoContentType: string | null;
  readonly photoReviewState: PhotoReviewState;
  readonly photoUploadedAt: string | null;
  /**
   * SHA-256 (hex) of the stored bytes, written by the upload with the row.
   * photoUploadedAt names the upload; this names the BYTES. The blob path is
   * account-stable and the upload overwrites it before the row moves, so a
   * look, a release or a released read checks the bytes against this
   * (lane FIX-PRIV item 2). Null on a row stored before it was kept.
   */
  readonly photoSha256: string | null;
  /**
   * A self-removal whose file deletion failed (HALFSAVE-1, 14C-F9): the row is
   * 'removed' but still names the file, so the deleted-data purge (which finds a
   * portrait by photo_blob_path) and a later Remove can still delete it. Every
   * reader gets photoBlobPath null for a removed row, so nothing names or serves
   * it; only this field carries the path, for the deletion. Null otherwise.
   */
  readonly removedPhotoBlobPath: string | null;
}

/**
 * The empty profile. Returned rather than null for an account that has never
 * touched the settings screen, so every caller renders the same object for
 * "has not set anything" as for "set everything back to default". A null here
 * would put a `?.` on every read site and one of them would eventually forget.
 */
export function emptyProfile(organizationId: string, accountId: string): AccountProfile {
  return {
    organizationId,
    accountId,
    nickname: null,
    nicknameClearedAt: null,
    corner: 'none',
    program: 'unstated',
    photoBlobPath: null,
    photoContentType: null,
    photoReviewState: 'pending_review',
    photoUploadedAt: null,
    photoSha256: null,
    removedPhotoBlobPath: null,
  };
}

function toProfile(row: AccountProfileRow): AccountProfile {
  const reviewState = normalizePhotoReviewState(row.photo_review_state);
  // A removed photo is named to no reader, whatever the row still holds (14C-F9).
  const removed = reviewState === 'removed';
  return {
    organizationId: row.organization_id,
    accountId: row.account_id,
    nickname: row.display_nickname,
    nicknameClearedAt: row.nickname_cleared_at,
    corner: normalizeCorner(row.corner),
    program: normalizeProgram(row.program),
    photoBlobPath: removed ? null : row.photo_blob_path,
    photoContentType: removed ? null : row.photo_content_type,
    photoReviewState: reviewState,
    photoUploadedAt: row.photo_uploaded_at,
    photoSha256: row.photo_sha256 ?? null,
    removedPhotoBlobPath: removed ? row.photo_blob_path : null,
  };
}

// photo_uploaded_at::text, not raw: the exact microsecond-precision value IS
// the photograph's identity (setPhoto moves it on every replacement, and the
// blob path is deliberately account-stable). The portrait-review console
// attests views and gates release by string EQUALITY on this value; through
// a JS Date it would round to milliseconds and never compare equal again.
const PROFILE_COLUMNS = `organization_id, account_id, display_nickname, nickname_cleared_at,
    corner, program, photo_blob_path, photo_content_type, photo_review_state, photo_uploaded_at::text,
    photo_sha256`;

export async function getAccountProfile(
  organizationId: string,
  accountId: string,
): Promise<AccountProfile> {
  const row = await queryOne<AccountProfileRow>(
    `select ${PROFILE_COLUMNS}
     from pilot.account_profiles
     where organization_id = $1 and account_id = $2`,
    [organizationId, accountId],
  );
  return row ? toProfile(row) : emptyProfile(organizationId, accountId);
}

export async function getAccountProfiles(
  organizationId: string,
  accountIds: readonly string[],
): Promise<Map<string, AccountProfile>> {
  const found = new Map<string, AccountProfile>();
  if (accountIds.length === 0) return found;
  const rows = await query<AccountProfileRow>(
    `select ${PROFILE_COLUMNS}
     from pilot.account_profiles
     where organization_id = $1 and account_id = any($2::text[])`,
    [organizationId, [...new Set(accountIds)]],
  );
  for (const row of rows) {
    found.set(row.account_id, toProfile(row));
  }
  return found;
}

/* ------------------------------------------------------------- IDENTITY --- */

export interface SubjectIdentity {
  readonly accountId: string;
  readonly fullName: string;
  readonly athleteId: string | null;
  readonly dob: string | null;
  readonly coachAccountId: string | null;
  readonly memberSince: string | null;
}

/**
 * Who this account is, for card purposes only.
 *
 * Names come from pilot.athletes for participants and from the account's login
 * email stem for staff, because the platform has no staff name field. That is
 * an honest gap rather than a papered-over one: the card prints what the
 * platform actually knows, and an account whose login gives no name shows as
 * "Gym member", never as its account id (A-016).
 *
 * Nothing here reads weight_class, gym_status or emergency_contact even though
 * they sit on the same row. A card carries who somebody is, not a record about
 * their body.
 */
export async function getSubjectIdentity(
  organizationId: string,
  accountId: string,
): Promise<SubjectIdentity | null> {
  const account = await queryOne<{
    account_id: string;
    athlete_id: string | null;
    login_email: string | null;
    staff_display_name: string | null;
    created_at: string;
  }>(
    // The login's athlete_id belongs to its home gym: in another gym the same
    // id is another child, so it is read only where this gym is the home.
    `select a.account_id, case when a.organization_id = $1 then a.athlete_id end as athlete_id, a.login_email,
            ${storedStaffNameSql('$1', 'a.account_id')} as staff_display_name, a.created_at
     from pilot.accounts a
     where a.account_id = $2
       and (a.organization_id = $1
            or exists (select 1 from pilot.organization_memberships om
                        where om.account_id = a.account_id and om.organization_id = $1 and om.active_flag))
       -- Scope B: a deleted person is nobody here. The same predicate the
       -- portrait review queue reads (listPendingReviewPortraits): the login
       -- is not marked deleted, and neither is the athlete record it holds,
       -- so a deleted athlete whose login was left open does not fall
       -- through to the staff branch and come back under a staff name.
       -- The athlete read below needs no filter of its own: this one already
       -- refused the account whose athlete row is marked.
       and ${accountNotDeletedSql('a')}`,
    [organizationId, accountId],
  );
  if (!account) return null;

  if (account.athlete_id) {
    const athlete = await queryOne<{
      athlete_id: string;
      full_name: string;
      dob: string | null;
      coach_id: string | null;
      created_at: string;
    }>(
      `select athlete_id, full_name, dob, coach_id, created_at
       from pilot.athletes
       where organization_id = $1 and athlete_id = $2`,
      [organizationId, account.athlete_id],
    );
    if (athlete) {
      return {
        accountId: account.account_id,
        fullName: athlete.full_name,
        athleteId: athlete.athlete_id,
        dob: athlete.dob,
        coachAccountId: athlete.coach_id,
        memberSince: athlete.created_at,
      };
    }
  }

  return {
    accountId: account.account_id,
    fullName: staffDisplayName(account.login_email, account.account_id, account.staff_display_name),
    athleteId: null,
    dob: null,
    coachAccountId: null,
    memberSince: account.created_at,
  };
}

/**
 * A staff member's name: the one the gym typed (pilot.account_profiles.
 * staff_display_name, Q1 part B) when there is one; otherwise from the login.
 * Punctuation becomes spaces and each word is capitalised, so
 * "jane.okafor@..." reads as "Jane Okafor" -- and an address that does not
 * decompose is left alone rather than mangled into something that looks like
 * a name and is not.
 *
 * With no name to give it answers FAMILY_NAME_FLOOR, never the account id
 * (A-016; OD-2026-10-06-025). That floor and not "Staff member", because
 * getSubjectIdentity also names parents here, and it is what buildFightCard
 * already shows for no name. A name from the login that spells out the
 * account id ("Mike Jones7" for mike.jones7) loses its digits, as the family
 * readers' names do.
 */
export function staffDisplayName(
  loginEmail: string | null,
  accountId: string,
  // Required, so a new caller cannot leave the typed name out by omission:
  // pass the reader's staff_display_name (storedStaffNameSql), or null.
  storedName: string | null,
): string {
  const typed = bareTypedStaffName(storedName, accountId);
  if (typed) return typed;
  const stem = (loginEmail ?? '').split('@')[0]?.trim() ?? '';
  const words = stem
    .split(/[._-]+/)
    .map((word) => word.trim())
    .filter((word) => /\p{L}/u.test(word));
  const name = words
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');
  const spellsId = isOwnAccountId(name, accountId.replace(/[._-]+/g, ' '));
  return (spellsId ? deriveStaffDisplayName(loginEmail) : name) || FAMILY_NAME_FLOOR;
}

/* --------------------------------------------------------- RELATIONSHIP --- */

/**
 * How the viewer stands to the subject.
 *
 * Ordered most specific first, and it returns the FIRST match rather than the
 * strongest: 'self' beats everything, a direct link beats organization
 * membership, and organization membership is the weakest thing that is not
 * 'none'. A viewer who is both an admin and the athlete's coach resolves as the
 * coach, which is the relationship that actually grants the face.
 */
export async function resolveRelationship(
  viewer: ActorIdentity,
  subject: SubjectIdentity,
  subjectOrganizationId: string,
): Promise<ProfileRelationship> {
  // A different organization is a different building. Nothing crosses it.
  if (viewer.organizationId !== subjectOrganizationId) return 'none';
  if (viewer.accountId === subject.accountId) return 'self';

  // The platform owner is excluded by name. access.ts already refuses it every
  // athlete-scoped record ("platform owner cannot access organization-private
  // athlete records by default") and a portrait is not the exception to that.
  if (viewer.role === 'platform_owner') return 'none';
  // Board is restricted to organization-level aggregates. A face is not one.
  if (viewer.role === 'board') return 'none';

  if (subject.athleteId) {
    /* A COACH OF THE ATHLETE'S GYM IS THE ATHLETE'S COACH (issue #1480 C2).
       Jason, 2026-10-12: "Any coach all coaches coach all athletes"
       (OD-2026-10-12-016), applied by Overwatch to the photo circle (#1480
       Q5) on top of OD-2026-10-11-007 ("lets make it coaches to whole gym").
       Until then only the coach of record (athletes.coach_id) was
       coach_of_subject. Another gym never gets here (the organization check
       above), a deleted athlete has no identity (getSubjectIdentity), and the
       organization admin stays organization_staff -- outside a minor's
       circle, as before. "My athlete" (the roster's is_mine) is still the
       coach of record; that is a different question. */
    if (viewer.role === 'coach') {
      return 'coach_of_subject';
    }
    if (viewer.role === 'parent') {
      // The link goes dormant at 18 (OD-2026-10-07-008; guardianAccess.ts
      // holds the rule). Decided from the subject's own dob before the link
      // is even asked: an adult's guardian is another family here, and the
      // portrait stays inside the circle the adult now controls.
      if (guardianLinkEnded(subject.dob)) return 'none';
      const linked = await queryOne<{ athlete_id: string }>(
        `select gl.athlete_id
         from pilot.guardian_links gl
         join pilot.parents p
           on p.organization_id = gl.organization_id and p.parent_id = gl.parent_id
         where gl.organization_id = $1 and gl.athlete_id = $2 and p.account_id = $3`,
        [subjectOrganizationId, subject.athleteId, viewer.accountId],
      );
      // A parent who is not linked to THIS athlete is another family, and
      // another family is 'none' -- not 'organization_staff'. This single
      // return is the cross-family boundary for portraits.
      return linked ? 'guardian_of_subject' : 'none';
    }
    if (isOrganizationAdminRole(viewer.role)) {
      return 'organization_staff';
    }
    return 'none';
  }

  // The subject is staff. Is this viewer one of the people they work with?
  if (viewer.role === 'athlete' && viewer.athleteId) {
    const mine = await queryOne<{ athlete_id: string }>(
      `select athlete_id from pilot.athletes
       where organization_id = $1 and athlete_id = $2 and coach_id = $3
         -- Scope B: a deleted athlete's surviving session is admitted on its
         -- own athlete id alone nowhere (OD-2026-09-29-002 item 10); the
         -- live row decides, as in the parent arm below.
         and deleted_at is null`,
      [subjectOrganizationId, viewer.athleteId, subject.accountId],
    );
    return mine ? 'subject_is_my_staff' : 'none';
  }
  if (viewer.role === 'parent') {
    // Every child this guardian is linked to that this staff member coaches,
    // with each child's dob: the link goes dormant at 18 (OD-2026-10-07-008),
    // so an adult child makes nobody the guardian's staff any more, exactly as
    // a deleted one does. Decided in guardianLinkEnded, not in SQL, so the
    // rule has one home; dob read as to_char for the reason guardianAccess.ts
    // gives.
    const mine = await query<{ athlete_id: string; dob: string | null }>(
      `select a.athlete_id, to_char(a.dob, 'YYYY-MM-DD') as dob
       from pilot.athletes a
       join pilot.guardian_links gl
         on gl.organization_id = a.organization_id and gl.athlete_id = a.athlete_id
       join pilot.parents p
         on p.organization_id = gl.organization_id and p.parent_id = gl.parent_id
       where a.organization_id = $1 and a.coach_id = $2 and p.account_id = $3
         -- Scope B: a link to a child who has been deleted is marked deleted
         -- with them, and makes nobody the guardian's staff any more.
         and a.deleted_at is null`,
      [subjectOrganizationId, subject.accountId, viewer.accountId],
    );
    return mine.some((row) => !guardianLinkEnded(row.dob)) ? 'subject_is_my_staff' : 'none';
  }
  if (isOrganizationAdminRole(viewer.role) || viewer.role === 'coach' || viewer.role === 'staff') {
    return 'organization_staff';
  }
  return 'none';
}

/**
 * The existing boundary, run before anything about a portrait is decided.
 *
 * For an athlete subject this is assertActorCanAccessAthlete -- the same call
 * every other athlete-scoped route in the platform makes -- so a viewer who
 * cannot read the athlete record cannot reach the portrait path either, and the
 * child-account boundary is enforced once, in one place, by the module that
 * owns it.
 */
export async function assertViewerMayReachSubject(
  viewer: ActorIdentity,
  subject: SubjectIdentity,
): Promise<void> {
  if (viewer.accountId === subject.accountId) return;
  if (subject.athleteId) {
    await assertActorCanAccessAthlete(viewer, subject.athleteId);
  }
}

export function toProfileSubject(
  identity: SubjectIdentity,
  profile: AccountProfile,
): ProfileSubject {
  return {
    accountId: identity.accountId,
    isAthlete: identity.athleteId !== null,
    dob: identity.dob,
    hasPhoto: profile.photoBlobPath !== null,
    photoReviewState: profile.photoReviewState,
    nickname: profile.nickname,
    nicknameClearedAt: profile.nicknameClearedAt,
  };
}

/* ------------------------------------------------------------- MUTATIONS -- */

async function ensureProfileRow(organizationId: string, accountId: string): Promise<void> {
  await query(
    `insert into pilot.account_profiles (organization_id, account_id)
     values ($1, $2)
     on conflict (organization_id, account_id) do nothing`,
    [organizationId, accountId],
  );
}

export async function setCorner(
  organizationId: string,
  accountId: string,
  corner: CornerChoice,
): Promise<void> {
  await ensureProfileRow(organizationId, accountId);
  await query(
    `update pilot.account_profiles
     set corner = $3, updated_at = now()
     where organization_id = $1 and account_id = $2`,
    [organizationId, accountId, corner],
  );
}

export async function setProgram(
  organizationId: string,
  accountId: string,
  program: ProgramChoice,
): Promise<void> {
  await ensureProfileRow(organizationId, accountId);
  await query(
    `update pilot.account_profiles
     set program = $3, updated_at = now()
     where organization_id = $1 and account_id = $2`,
    [organizationId, accountId, program],
  );
}

/**
 * The name the gym's admin typed for a coach or staff member, or null to clear
 * it (parent-portal Q1 part B). The caller normalises the name first
 * (src/shared/staffDisplayName.ts).
 *
 * One statement, so the check and the write cannot be separated: the row is
 * written only when the account holds a membership IN THIS ORGANIZATION in a
 * role that may carry a name, and is not deleted. False when it does not, so a
 * caller cannot name an athlete, a guardian, a stranger or someone in another
 * gym by sending their account id. Touches the name and updated_at only; a row
 * created here has every other column at its default, which is what
 * emptyProfile reads anyway.
 *
 * Refuses, before writing, a name that is the person's own account id: a
 * sign-in is not a name (OD-2026-10-06-025).
 */
export async function setStaffDisplayName(
  organizationId: string,
  accountId: string,
  name: string | null,
  roles: readonly string[],
): Promise<boolean> {
  if (isOwnAccountId(name, accountId)) {
    throw new ValidationError('A display name cannot be the account ID. Type the person\'s name.');
  }
  const row = await queryOne<{ account_id: string }>(
    `insert into pilot.account_profiles (organization_id, account_id, staff_display_name)
     select om.organization_id, om.account_id, $3
       from pilot.organization_memberships om
      where om.organization_id = $1
        and om.account_id = $2
        and om.role = any($4::text[])
        and ${accountNotDeletedSql('om')}
     on conflict (organization_id, account_id)
       do update set staff_display_name = excluded.staff_display_name, updated_at = now()
     returning account_id`,
    [organizationId, accountId, name, [...roles]],
  );
  return row !== null;
}

/**
 * isNicknameLocked, asked of the row being written, inside the write. A read
 * before the write cannot hold the lock: a takedown can land between the two.
 */
const NICKNAME_LOCK_ACTIVE_SQL =
  `nickname_cleared_at > now() - make_interval(hours => ${NICKNAME_LOCK_HOURS})`;

/**
 * Set a ring name, unless a takedown lock is active on it; false when one is,
 * and nothing is written. An expired lock's timestamp is cleared in the same
 * statement -- decideRingName shows no name while one is stored.
 */
export async function setNickname(
  organizationId: string,
  accountId: string,
  nickname: string,
): Promise<boolean> {
  await ensureProfileRow(organizationId, accountId);
  const row = await queryOne<{ account_id: string }>(
    `update pilot.account_profiles
     set display_nickname = $3,
         nickname_cleared_at = null,
         nickname_cleared_by_account_id = null,
         updated_at = now()
     where organization_id = $1 and account_id = $2
       and (${NICKNAME_LOCK_ACTIVE_SQL}) is not true
     returning account_id`,
    [organizationId, accountId, nickname],
  );
  return row !== null;
}

/**
 * Take a ring name down.
 *
 * `clearedBy` is null when the member clears their own -- that is a member
 * changing their mind, not a moderation event, and it must not leave a record
 * that reads as staff having intervened. It sets no lock, and it does not end
 * one: a takedown still in force keeps its time and who made it (#3005,
 * WORK ITEM A-015).
 */
export async function clearNickname(
  organizationId: string,
  accountId: string,
  clearedByAccountId: string | null,
): Promise<void> {
  await ensureProfileRow(organizationId, accountId);
  await query(
    `update pilot.account_profiles
     set display_nickname = null,
         nickname_cleared_at = case
           when $3::text is not null then now()
           when ${NICKNAME_LOCK_ACTIVE_SQL} then nickname_cleared_at
         end,
         nickname_cleared_by_account_id = case
           when $3::text is not null then $3::text
           when ${NICKNAME_LOCK_ACTIVE_SQL} then nickname_cleared_by_account_id
         end,
         updated_at = now()
     where organization_id = $1 and account_id = $2`,
    [organizationId, accountId, clearedByAccountId],
  );
}

export interface StoredPhoto {
  readonly blobPath: string;
  readonly contentType: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly sha256: string;
}

export async function setPhoto(
  organizationId: string,
  accountId: string,
  photo: StoredPhoto,
): Promise<void> {
  await ensureProfileRow(organizationId, accountId);
  await query(
    `update pilot.account_profiles
     set photo_blob_path = $3,
         photo_content_type = $4,
         photo_bytes = $5,
         photo_width = $6,
         photo_height = $7,
         photo_sha256 = $8,
         photo_uploaded_at = now(),
         -- A replacement re-enters review. A released photo whose bytes are
         -- swapped underneath it would be a released photo nobody ever looked
         -- at, which is the whole review defeated in one UPDATE.
         photo_review_state = 'pending_review',
         photo_reviewed_at = null,
         photo_reviewed_by_account_id = null,
         updated_at = now()
     where organization_id = $1 and account_id = $2`,
    [organizationId, accountId, photo.blobPath, photo.contentType, photo.bytes, photo.width, photo.height, photo.sha256],
  );
}

/**
 * A member's own removal, first step (HALFSAVE-1, 14C-F9): the photo they named
 * (its upload time and bytes, as read) becomes 'removed', so no reader names or
 * serves it, while the row keeps the file's path until the file is deleted
 * (clearPhoto, guarded on 'removed', then nulls it). A replacement since the read
 * moves photo_uploaded_at and matches nothing: false, and nothing changes. A
 * removal whose deletion failed is 'removed' already and is marked again, so a
 * second Remove retries the deletion.
 */
export async function markPhotoRemovedBySelf(
  organizationId: string,
  accountId: string,
  expectedPhotoUploadedAt: string,
  expectedPhotoSha256: string | null,
): Promise<boolean> {
  const rows = await query<{ account_id: string }>(
    `update pilot.account_profiles
     set photo_review_state = 'removed',
         photo_reviewed_at = now(),
         photo_reviewed_by_account_id = $2,
         updated_at = now()
     where organization_id = $1 and account_id = $2 and photo_blob_path is not null
       and photo_uploaded_at = $3
       and photo_sha256 is not distinct from $4
     returning account_id`,
    [organizationId, accountId, expectedPhotoUploadedAt, expectedPhotoSha256],
  );
  return rows.length > 0;
}

export async function clearPhoto(
  organizationId: string,
  accountId: string,
  reviewState: Extract<PhotoReviewState, 'removed' | 'blocked'>,
  reviewedByAccountId: string | null,
  // T-004: an optional compare-and-swap guard. A single UPDATE statement
  // takes an implicit row lock and re-evaluates its WHERE clause against
  // whatever the row actually holds once that lock is granted -- so two
  // concurrent callers racing the same account_id with the same
  // expectedCurrentState serialize correctly: the first commits and moves
  // the state off expectedCurrentState, and the second's WHERE clause then
  // fails to match, returning false rather than silently overwriting a
  // decision another reviewer already made. Omitted, the write is
  // unconditional -- which is correct only for a caller acting on its own
  // row with nothing to lose a race to (the self-serve DELETE).
  expectedCurrentState?: PhotoReviewState,
  // The IDENTITY half of the CAS -- see releasePhoto's identical parameter,
  // whose contract this matches exactly (same operator, same $-position
  // convention, same "omitted means unguarded"). A block DELETES BYTES, so it
  // needs this at least as much as a release does: without it a member who
  // replaces the photograph between the reviewer's read and this UPDATE has
  // the reviewer delete the blob they looked at while the row is nulled out
  // from under the replacement, leaving the never-reviewed bytes in the
  // container with nothing referencing them and no path left that can ever
  // remove them.
  expectedPhotoUploadedAt?: string,
  // The BYTES half (lane FIX-PRIV item 2): photo_sha256 as read. Omitted means
  // unguarded, the same convention as the two guards above.
  expectedPhotoSha256?: string,
): Promise<boolean> {
  const params: unknown[] = [organizationId, accountId, reviewState, reviewedByAccountId];
  const guards: string[] = [];
  if (expectedCurrentState) {
    params.push(expectedCurrentState);
    guards.push(`and photo_review_state = $${params.length}`);
  }
  if (expectedPhotoUploadedAt !== undefined) {
    params.push(expectedPhotoUploadedAt);
    guards.push(`and photo_uploaded_at = $${params.length}`);
  }
  if (expectedPhotoSha256 !== undefined) {
    params.push(expectedPhotoSha256);
    guards.push(`and photo_sha256 = $${params.length}`);
  }
  const rows = await query<{ account_id: string }>(
    `update pilot.account_profiles
     set photo_blob_path = null,
         photo_content_type = null,
         photo_bytes = null,
         photo_width = null,
         photo_height = null,
         photo_sha256 = null,
         photo_review_state = $3,
         photo_reviewed_at = now(),
         photo_reviewed_by_account_id = $4,
         updated_at = now()
     where organization_id = $1 and account_id = $2
       ${guards.join('\n       ')}
     returning account_id`,
    params,
  );
  return rows.length > 0;
}

export async function releasePhoto(
  organizationId: string,
  accountId: string,
  reviewedByAccountId: string,
  // See clearPhoto's expectedCurrentState comment -- same CAS guard.
  expectedCurrentState?: PhotoReviewState,
  // The IDENTITY half of the CAS. expectedCurrentState alone cannot see a
  // replacement: setPhoto sets a replacement back to 'pending_review', so a
  // member swapping the photo between a reviewer's check and this UPDATE
  // leaves the state predicate satisfied -- and the never-seen replacement
  // would be released. Passing the attested photo_uploaded_at (the ::text
  // form PROFILE_COLUMNS returns) makes the swap lose the race instead:
  // the UPDATE matches zero rows and the caller refuses, exactly like a
  // lost state race.
  expectedPhotoUploadedAt?: string,
  // The BYTES half (lane FIX-PRIV item 2): the photo_sha256 the attested look
  // checked the served bytes against. A row that moved to other bytes under
  // the same upload time matches zero rows, and the caller refuses.
  expectedPhotoSha256?: string,
): Promise<boolean> {
  const params: unknown[] = [organizationId, accountId, reviewedByAccountId];
  const guards: string[] = [];
  if (expectedCurrentState) {
    params.push(expectedCurrentState);
    guards.push(`and photo_review_state = $${params.length}`);
  }
  if (expectedPhotoUploadedAt !== undefined) {
    params.push(expectedPhotoUploadedAt);
    guards.push(`and photo_uploaded_at = $${params.length}`);
  }
  if (expectedPhotoSha256 !== undefined) {
    params.push(expectedPhotoSha256);
    guards.push(`and photo_sha256 = $${params.length}`);
  }
  const rows = await query<{ account_id: string }>(
    `update pilot.account_profiles
     set photo_review_state = 'released',
         photo_reviewed_at = now(),
         photo_reviewed_by_account_id = $3,
         updated_at = now()
     where organization_id = $1 and account_id = $2 and photo_blob_path is not null
       -- A self-removal that could not delete its file keeps the path (14C-F9);
       -- it is never released, whatever state a caller expects.
       and photo_review_state <> 'removed'
       ${guards.join('\n       ')}
     returning account_id`,
    params,
  );
  return rows.length > 0;
}

export interface PendingReviewPortrait {
  readonly accountId: string;
  readonly fullName: string;
  readonly athleteId: string | null;
  readonly uploadedAt: string;
}

/**
 * T-004: the review queue, oldest first. Uses
 * idx_account_profiles_pending_review directly -- that partial index exists
 * for exactly this query and nothing else read it before this.
 *
 * One getSubjectIdentity call per row rather than a join, because the name
 * comes from two different tables depending on whether the subject is an
 * athlete or staff (see getSubjectIdentity's own comment) and this queue is
 * small (bulk approve/reject is explicitly out of scope for the console
 * built on top of this).
 */
export async function listPendingReviewPortraits(organizationId: string): Promise<PendingReviewPortrait[]> {
  const rows = await query<{ account_id: string; photo_uploaded_at: string }>(
    `select account_id, photo_uploaded_at
     from pilot.account_profiles
     where organization_id = $1 and photo_review_state = 'pending_review' and photo_blob_path is not null
       -- Scope B: a deleted athlete's portrait is marked deleted with them
       -- and leaves the review queue. (A deleted guardian's account is
       -- marked too, and the same test takes theirs out.)
       and ${accountNotDeletedSql('pilot.account_profiles')}
     order by photo_uploaded_at asc`,
    [organizationId],
  );
  const portraits: PendingReviewPortrait[] = [];
  for (const row of rows) {
    // The account itself can vanish (offboarded) between the photo write and
    // this read; skip rather than surface a null name for a row the review
    // queue should not be pretending still belongs to someone.
    const identity = await getSubjectIdentity(organizationId, row.account_id);
    if (!identity) continue;
    portraits.push({
      accountId: identity.accountId,
      fullName: identity.fullName,
      athleteId: identity.athleteId,
      uploadedAt: row.photo_uploaded_at,
    });
  }
  return portraits;
}
