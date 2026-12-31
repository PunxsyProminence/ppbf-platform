import { calendarDayKey } from '@/lib/calendarDay';

import type { PilotRole } from './contracts';
import { query, queryOne } from './db';
import { guardianAthleteIds, isGuardianLinkedToAthlete } from './guardianAccess';
import { roleEquals } from './roleAlias';

export interface ActorIdentity {
  accountId: string;
  role: PilotRole;
  organizationId: string;
  athleteId: string | null;
}

export function isOrganizationAdminRole(role: PilotRole): boolean {
  return role === 'organization_admin' || role === 'admin';
}

export function requireRole(actor: ActorIdentity, allowed: PilotRole[]): void {
  if (!allowed.some((item) => roleEquals(actor.role, item))) {
    throw new Error('Forbidden: role not allowed');
  }
}

/**
 * A COACH'S REACH IS THE WHOLE GYM (Jason, 2026-10-12: "lets make it coaches
 * to whole gym"; issue #1480). A coach reads and acts on every live athlete of
 * their own organization, assigned to them or not. This replaces
 * OD-2026-10-05-024 ruling 2 ("the assigned coach only") and makes the R1
 * gym-wide exception (OD-2026-10-08-003) the rule. Another gym's athlete is
 * refused exactly as an organization admin's request for one is.
 *
 * The assigned coach (pilot.athletes.coach_id) and coverage grants still mean
 * something -- "my athletes" lists, the photo circle, who an admin may book
 * one-on-one -- but they no longer decide whether a coach may open a record.
 */
export async function assertCoachReachesAthlete(organizationId: string, athleteId: string): Promise<void> {
  await assertAthleteBelongsToOrganization(organizationId, athleteId);
}

/**
 * Whether a coach has a RELATIONSHIP with an athlete: the coach of record, or
 * an active coverage grant (started, not yet expired or revoked).
 *
 * Not a reach check any more (see assertCoachReachesAthlete), and since issue
 * #1480 PR B2 it has no caller: the scheduler's check on the coach an ADMIN
 * names for a one-on-one session now asks assertActorCanAccessAthlete as that
 * coach, so any active coach of the gym may be named (#1480 Q2, Overwatch's
 * application of OD-2026-10-12-016, "Any coach all coaches coach all
 * athletes"). Kept for routeGateWalk's gate list until it is removed.
 *
 * Both failures throw the SAME message on purpose: whether a coach has no
 * relationship to this athlete, an expired grant, or a revoked one is not
 * something the error channel should disclose.
 */
/* SOFT-DELETED ATHLETES ARE NOT AUTHORIZABLE.
   ------------------------------------------------------------------------

   Every query in this file that DECIDES whether an actor may reach an athlete
   now requires a LIVE athlete row (`deleted_at is null`): both branches of
   assertCoachAssignedToAthlete, accessibleAthleteIds' organization arm (which
   serves coaches and admins alike since issue #1480),
   assertAthleteBelongsToOrganization (which is also
   what stops grantCoachCoverage issuing a grant on a deleted athlete), and
   both halves of athleteIdsForCoach's union. Coverage grants get no exemption:
   deletion ends none of them, so each of the three authorization queries that
   read pilot.coach_coverage also demands a live pilot.athletes row matched on
   the full composite key -- a join in the two per-coach lookups, an `exists`
   in athleteIdsForCoach's union half.

   That claim is about the authorization queries, and only those.
   listActiveCoachCoverage is NOT one of them -- it is the admin's display of
   which grants are currently in force, and it decides nobody's access. It was
   left alone by that change; deletion scope B (Jason, 2026-09-29, "10 C")
   since filters it too, because a grant on a deleted athlete is in force for
   nobody and is marked deleted with the athlete.

   Before this, deleting an athlete wrote `deleted_at` and nothing downstream
   read it -- the exact shape #690 fixed for guardians. An organization admin
   who deleted an athlete got a row marked deleted and a platform that carried
   on authorizing every actor against it: the assigned coach still reached the
   record, the org admin still reached it, a linked guardian still reached it.
   `getDeletionStatus` would report the athlete as soft-deleted while the rest
   of the product behaved as though nothing had happened.

   WHY THE FILTER GOES HERE. assertActorCanAccessAthlete is the chokepoint --
   92 non-test files call it. Filtering at the authorization layer covers all
   of them at once, and it cannot be forgotten by the next caller the way a
   per-route filter can.

   WHAT STILL SEES DELETED ATHLETES, deliberately. The compliance path does not
   pass through here: getDeletionStatus (dataDeletion.ts; no route calls it yet --
   corrected 2026-09-28, this comment said the data-deletion route did) queries `pilot.athletes where deleted_at is not null` directly and is
   untouched by this change (it references none of these helpers -- verified by
   grep, not assumed). Retention reporting keeps working precisely because it
   never asked this file's permission. */
export async function assertCoachAssignedToAthlete(coachId: string, athleteId: string, organizationId: string): Promise<void> {
  const row = await queryOne<{ athlete_id: string }>(
    `select athlete_id from pilot.athletes
     where athlete_id = $1 and coach_id = $2 and organization_id = $3
       and deleted_at is null`,
    [athleteId, coachId, organizationId],
  );

  if (row) {
    return;
  }

  // A live grant is not enough on its own: the athlete it names must still be
  // a LIVE row in this organization. Deleting an athlete writes deleted_at and
  // leaves their coverage grants exactly as they were -- nothing ends them --
  // so before this join the coverage lookup was the one query in this
  // function that never read deleted_at, and a covering coach whose grant had
  // not lapsed kept reaching a deleted athlete through the chokepoint that
  // every other path already closed. The join is on BOTH keys because
  // pilot.athletes' key is composite (organization_id, athlete_id): the same
  // athlete_id can name a different child in another gym.
  //
  // A deleted athlete simply matches no row here, so it falls through to the
  // same Forbidden as no grant at all. Whether the athlete was deleted is, like
  // an expired or revoked grant, not something the error channel discloses.
  let coverage: { athlete_id: string } | null = null;
  try {
    coverage = await queryOne<{ athlete_id: string }>(
      `select cc.athlete_id
       from pilot.coach_coverage cc
       join pilot.athletes ath
         on ath.organization_id = cc.organization_id and ath.athlete_id = cc.athlete_id
       where cc.organization_id = $1
         and cc.athlete_id = $2
         and cc.covering_coach_id = $3
         and cc.starts_at <= now()
         and cc.expires_at > now()
         and ath.deleted_at is null`,
      [organizationId, athleteId, coachId],
    );
  } catch (error) {
    // Migrations are operator-applied (guardrails section 7), so this code
    // legitimately runs against databases the coach_coverage migration has
    // not reached yet. In that window a missing relation (Postgres 42P01)
    // must mean exactly what the pre-coverage code meant -- no coverage --
    // not turn every non-assigned-coach 403 into an opaque 500 that also
    // takes down the pain-report alert path layered on this gate. Any
    // other database error still propagates.
    const code = (error as { code?: unknown }).code;
    if (code !== '42P01') {
      throw error;
    }
  }

  if (coverage) {
    return;
  }

  throw new Error('Forbidden: coach not assigned to athlete');
}

export const DEFAULT_COVERAGE_TTL_HOURS = 24;

// A substitute covering one session needs hours, not months. The cap is what
// makes this design defensible over the roster-wide alternative that was
// rejected: coverage is bounded exposure to one athlete's record, and a bound
// nobody enforces is not a bound. Mirrors resolveTtlHours in activation.ts.
const MAX_COVERAGE_TTL_HOURS = 14 * 24;

function resolveCoverageTtlHours(requested?: number): number {
  if (requested === undefined) {
    return DEFAULT_COVERAGE_TTL_HOURS;
  }

  if (!Number.isSafeInteger(requested) || requested <= 0 || requested > MAX_COVERAGE_TTL_HOURS) {
    throw new Error('Missing ttl_hours: must be a positive integer of at most 336');
  }

  return requested;
}

// The account named must be an active coach in the organization, by its active
// membership there (its home gym may be another one), before it is
// handed any coach-level relationship to a minor's record. A typo'd id is
// not a bad reference -- it is access granted to whatever account the typo
// names (a parent, an athlete, a deactivated coach). The field name rides
// the error so each caller's refusal names its own input.
export async function assertActiveCoachAccount(
  organizationId: string,
  accountId: string,
  field: string,
): Promise<void> {
  const coach = await queryOne<{ account_id: string }>(
    `select a.account_id
     from pilot.accounts a
     join pilot.organization_memberships om
       on om.account_id = a.account_id
      and om.organization_id = $2
      and om.role = 'coach'
      and om.active_flag = true
     where a.account_id = $1
       and a.active_flag = true`,
    [accountId, organizationId],
  );

  if (!coach) {
    throw new Error(`Missing ${field}: must be an active coach account in this organization`);
  }
}

/**
 * A guardian_link write has no meaning unless the account it names is
 * actually a parent in the same organization. Without this, an intake
 * writer could attach any account_id at all to an athlete's guardian_links
 * -- including one from an unrelated family -- and that account would then
 * read the athlete's training holds, safety-gate outcomes, and staff
 * messages via guardianAthleteIds. Mirrors assertActiveCoachAccount's shape.
 */
export async function assertActiveParentAccount(
  organizationId: string,
  accountId: string,
  field: string,
): Promise<void> {
  const parent = await queryOne<{ account_id: string }>(
    `select account_id
     from pilot.accounts
     where account_id = $1
       and organization_id = $2
       and role = 'parent'
       and active_flag = true`,
    [accountId, organizationId],
  );

  if (!parent) {
    throw new Error(`Missing ${field}: must be an active parent account in this organization`);
  }
}

export async function grantCoachCoverage(params: {
  organizationId: string;
  athleteId: string;
  coveringCoachId: string;
  grantedByAccountId: string;
  ttlHours?: number;
}): Promise<{ coverageId: string; expiresAt: string }> {
  await assertAthleteBelongsToOrganization(params.organizationId, params.athleteId);

  const ttlHours = resolveCoverageTtlHours(params.ttlHours);

  // This table exists to admit its holder through
  // assertCoachAssignedToAthlete, so the grantee check above all else.
  await assertActiveCoachAccount(params.organizationId, params.coveringCoachId, 'covering_coach_id');

  // At most one live grant per (athlete, coach). Stacked overlapping grants
  // make revocation lie: an admin revokes "the" grant, the hidden second one
  // keeps the door open. Refusing the overlap names the live grant so the
  // admin can revoke it first if they really mean to re-issue.
  const overlapping = await queryOne<{ coverage_id: string }>(
    `select coverage_id
     from pilot.coach_coverage
     where organization_id = $1
       and athlete_id = $2
       and covering_coach_id = $3
       and expires_at > now()
     limit 1`,
    [params.organizationId, params.athleteId, params.coveringCoachId],
  );

  if (overlapping) {
    throw new Error(`Coverage already exists: grant ${overlapping.coverage_id} for this coach and athlete is still active`);
  }

  const inserted = await queryOne<{ coverage_id: string; expires_at: string }>(
    `insert into pilot.coach_coverage (
       organization_id,
       athlete_id,
       covering_coach_id,
       granted_by_account_id,
       starts_at,
       expires_at
     )
     values ($1, $2, $3, $4, now(), now() + ($5 || ' hours')::interval)
     returning coverage_id, expires_at::text`,
    [params.organizationId, params.athleteId, params.coveringCoachId, params.grantedByAccountId, ttlHours],
  );

  if (!inserted) {
    throw new Error('Failed to grant coach coverage');
  }

  return {
    coverageId: inserted.coverage_id,
    expiresAt: inserted.expires_at,
  };
}

/**
 * Ends an active coverage grant immediately.
 *
 * Without this there was no way to withdraw coverage through the application
 * at all -- a grant issued to the wrong coach, or for longer than intended,
 * could only be undone with direct SQL against production. Re-granting does
 * not help either: a second grant does not supersede the first (grant-time
 * overlap refusal blocks it outright while the first is live), so revoking
 * is the only way to end access early.
 *
 * Expires rather than deletes, so the row survives as an audit trail of who
 * held access and when it was cut short. The `expires_at > now()` guard makes
 * this idempotent -- revoking twice is not an error, and it cannot be used to
 * silently extend an already-expired grant.
 */
export async function revokeCoachCoverage(params: {
  organizationId: string;
  coverageId: string;
}): Promise<{ revoked: boolean }> {
  const row = await queryOne<{ coverage_id: string }>(
    `update pilot.coach_coverage
     set expires_at = now()
     where organization_id = $1
       and coverage_id = $2
       and expires_at > now()
     returning coverage_id`,
    [params.organizationId, params.coverageId],
  );

  return { revoked: Boolean(row) };
}

export interface ActiveCoachCoverageRow {
  coverage_id: string;
  athlete_id: string;
  athlete_full_name: string;
  covering_coach_id: string;
  covering_coach_email: string | null;
  granted_by_account_id: string;
  granted_by_email: string | null;
  starts_at: string;
  expires_at: string;
}

/**
 * Every coverage grant currently in effect for the organization, soonest to
 * expire first -- the read an admin needs to see what is about to lapse.
 * Expired and revoked grants (expires_at <= now()) are excluded on purpose:
 * this is "who has access right now," not the audit history. That history
 * already exists in pilot.audit_events under entity_type 'coach_coverage'
 * and is not duplicated here.
 */
export async function listActiveCoachCoverage(organizationId: string): Promise<ActiveCoachCoverageRow[]> {
  return query<ActiveCoachCoverageRow>(
    `select
       cc.coverage_id,
       cc.athlete_id,
       ath.full_name as athlete_full_name,
       cc.covering_coach_id,
       coach.login_email as covering_coach_email,
       cc.granted_by_account_id,
       granter.login_email as granted_by_email,
       cc.starts_at::text,
       cc.expires_at::text
     from pilot.coach_coverage cc
     join pilot.athletes ath
       on ath.organization_id = cc.organization_id and ath.athlete_id = cc.athlete_id
     left join pilot.accounts coach
       on coach.organization_id = cc.organization_id and coach.account_id = cc.covering_coach_id
     left join pilot.accounts granter
       on granter.organization_id = cc.organization_id and granter.account_id = cc.granted_by_account_id
     where cc.organization_id = $1
       and cc.expires_at > now()
       -- A grant on a deleted athlete gives nobody access (every
       -- authorization query above demands a live athlete), so it is not
       -- "who has access right now", and it is marked deleted with the
       -- athlete (scope B).
       and ath.deleted_at is null
     order by cc.expires_at asc`,
    [organizationId],
  );
}

export async function assertAthleteBelongsToOrganization(organizationId: string, athleteId: string): Promise<void> {
  const row = await queryOne<{ athlete_id: string }>(
    `select athlete_id from pilot.athletes
     where athlete_id = $1 and organization_id = $2 and deleted_at is null`,
    [athleteId, organizationId],
  );

  if (!row) {
    throw new Error('Forbidden: athlete does not belong to organization');
  }
}

export async function assertActorCanAccessAthlete(actor: ActorIdentity, athleteId: string): Promise<void> {
  if (actor.role === 'platform_owner') {
    throw new Error('Forbidden: platform owner cannot access organization-private athlete records by default');
  }

  if (actor.role === 'board') {
    throw new Error('Forbidden: board role is restricted to organization-level aggregates');
  }

  if (isOrganizationAdminRole(actor.role)) {
    await assertAthleteBelongsToOrganization(actor.organizationId, athleteId);
    return;
  }

  // The whole gym (2026-10-12, issue #1480): the same live-athlete-in-this-
  // organization rule as the admin arm above.
  if (actor.role === 'coach') {
    await assertCoachReachesAthlete(actor.organizationId, athleteId);
    return;
  }

  if (actor.role === 'athlete') {
    if (!actor.athleteId || actor.athleteId !== athleteId) {
      throw new Error('Forbidden: athlete cannot access another athlete record');
    }
    // The id match says whose record it is, not that the record is still
    // there. Deleting an athlete writes deleted_at and ends their sessions
    // (OD-2026-09-29-002 item 10), but a session that outlived that -- or a
    // session issued before the mark -- carried the same athleteId, and this
    // arm admitted it on the match alone. Same live-row rule as the admin arm,
    // in the actor's own gym because pilot.athletes' key is
    // (organization_id, athlete_id).
    await assertAthleteBelongsToOrganization(actor.organizationId, athleteId);
    return;
  }

  if (actor.role === 'parent') {
    if (!(await isGuardianLinkedToAthlete(actor.organizationId, actor.accountId, athleteId))) {
      throw new Error('Forbidden: parent not linked to athlete');
    }

    return;
  }

  throw new Error('Forbidden: role not allowed');
}

/**
 * Batched counterpart to assertActorCanAccessAthlete, for a caller that must
 * authorize many candidate athletes against one actor without paying one
 * round trip per candidate -- e.g. filtering a page of job/session rows down
 * to the subset whose subject the actor may see. Returns exactly the ids
 * assertActorCanAccessAthlete would NOT have thrown on; a caller that
 * previously did `try { await assertActorCanAccessAthlete(actor, id); ok =
 * true } catch { ok = false }` per id gets the identical per-id boolean from
 * `result.has(id)`, evaluated in a bounded number of queries regardless of
 * how many ids are passed.
 */
export async function accessibleAthleteIds(
  actor: ActorIdentity,
  athleteIds: readonly string[],
): Promise<Set<string>> {
  const distinctIds = Array.from(new Set(athleteIds));
  if (distinctIds.length === 0) {
    return new Set();
  }

  // Mirrors assertActorCanAccessAthlete's own unconditional refusal for
  // these two roles.
  if (actor.role === 'platform_owner' || actor.role === 'board') {
    return new Set();
  }

  // A coach reaches the whole gym (2026-10-12, issue #1480): the same set an
  // organization admin gets, which is exactly what assertActorCanAccessAthlete
  // admits for both.
  if (isOrganizationAdminRole(actor.role) || actor.role === 'coach') {
    const rows = await query<{ athlete_id: string }>(
      `select athlete_id from pilot.athletes
       where organization_id = $1 and athlete_id = any($2::text[])
         and deleted_at is null`,
      [actor.organizationId, distinctIds],
    );
    return new Set(rows.map((row) => row.athlete_id));
  }

  if (actor.role === 'athlete') {
    if (!actor.athleteId || !distinctIds.includes(actor.athleteId)) {
      return new Set();
    }
    // Same live-row rule as the athlete arm of assertActorCanAccessAthlete.
    const ownRow = await queryOne<{ athlete_id: string }>(
      `select athlete_id from pilot.athletes
       where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
      [actor.organizationId, actor.athleteId],
    );
    return ownRow ? new Set([ownRow.athlete_id]) : new Set();
  }

  if (actor.role === 'parent') {
    const linkedIds = new Set(await guardianAthleteIds(actor.organizationId, actor.accountId));
    return new Set(distinctIds.filter((id) => linkedIds.has(id)));
  }

  // Mirrors assertActorCanAccessAthlete's fallthrough refusal for any other
  // role (volunteer, staff, ...).
  return new Set();
}

/**
 * Every athlete id a coach may currently reach -- the "my athletes" set, as a
 * list rather than a per-candidate check. Promoted verbatim from
 * app/api/pilot/escalations/route.ts so that every coach-facing aggregate
 * (escalations, morning read, readiness board, performance analytics,
 * progression suggestions) derives its scope from this one contract instead
 * of re-deciding it locally.
 *
 * Assigned athletes PLUS actively covered ones (T-002): a covering coach
 * who can read the athlete's records through the access gate must also see
 * the aggregates those records feed -- coverage that excluded them would
 * hand the substitute the data but not the alarm. Same relationship rule as
 * assertCoachAssignedToAthlete / accessibleAthleteIds, shaped for callers
 * that start from "everything mine" rather than a candidate list.
 */
export async function athleteIdsForCoach(organizationId: string, coachAccountId: string): Promise<string[]> {
  try {
    const rows = await query<{ athlete_id: string }>(
      `select athlete_id from pilot.athletes
       where organization_id = $1 and coach_id = $2 and deleted_at is null
       union
       select cc.athlete_id from pilot.coach_coverage cc
       where cc.organization_id = $1 and cc.covering_coach_id = $2
         and cc.starts_at <= now() and cc.expires_at > now()
         and exists (
           select 1 from pilot.athletes a
           where a.athlete_id = cc.athlete_id
             and a.organization_id = cc.organization_id
             and a.deleted_at is null
         )`,
      [organizationId, coachAccountId],
    );
    return rows.map((row) => row.athlete_id);
  } catch (error) {
    // Pre-migration window (operator-applied migrations): a missing
    // coach_coverage relation means assigned athletes only, exactly the
    // pre-T-002 scope -- never a 500 on a coach surface.
    if ((error as { code?: unknown }).code !== '42P01') {
      throw error;
    }
    const rows = await query<{ athlete_id: string }>(
      `select athlete_id from pilot.athletes
       where organization_id = $1 and coach_id = $2 and deleted_at is null`,
      [organizationId, coachAccountId],
    );
    return rows.map((row) => row.athlete_id);
  }
}

/**
 * The fields assertAthleteUpdateAllowed rules on. dob may arrive as a Date
 * (a pg client without db.ts's DATE parser) or a 'YYYY-MM-DD' string; both
 * are compared as calendar days.
 */
interface AthleteUpdateGuardFields {
  coach_id: string;
  active_flag: boolean;
  gym_status: string;
  dob: string | Date;
}

export function assertAthleteUpdateAllowed(
  actor: ActorIdentity,
  before: AthleteUpdateGuardFields,
  after: AthleteUpdateGuardFields,
): void {
  // Who an athlete's coach is, is an administrator's decision. The create
  // route already refuses to let a coach file an athlete under anyone but
  // themselves ("coach can only create athletes assigned to self"); update
  // had no matching rule, so the same column the create path guards was
  // writable here by any coach who could reach the record.
  //
  // Left unguarded this converts read access into permanent ownership: a
  // coach reaching an athlete through a TEMPORARY grant can set coach_id to
  // their own account, at which point the grant's expiry stops mattering --
  // they match the permanent assignment check from then on -- and the
  // athlete's actual coach, who no longer matches coach_id, loses access.
  // A bound that the bounded party can write their way out of is not a bound.
  //
  // (Until issue #1480 C2 profileDb also granted 'coach_of_subject' -- a
  // minor's photo circle -- straight from athletes.coach_id. Since then every
  // coach of the gym is in that circle, so coach_id no longer decides it; it
  // still decides "my athletes" and is_mine.)
  //
  // Refused outright rather than restricted to self-assignment: handing an
  // athlete to a different coach is equally an administrator's call, and
  // "only to yourself" would still permit the escalation above.
  if (actor.role === 'coach' && before.coach_id !== after.coach_id) {
    throw new Error('Forbidden: coach cannot change coach assignment');
  }

  if (actor.role !== 'athlete') {
    return;
  }

  if (before.coach_id !== after.coach_id) {
    throw new Error('Forbidden: athlete cannot change coach assignment');
  }

  if (before.active_flag !== after.active_flag) {
    throw new Error('Forbidden: athlete cannot change status flags');
  }

  if (before.gym_status !== after.gym_status) {
    throw new Error('Forbidden: athlete cannot change gym_status');
  }

  // Jason 2026-09-29 (Q2 A): an athlete may not change their own date of
  // birth; admins and coaches keep that ability. Age is read from dob --
  // wallDisplay.isMinor, competenceCohorts.ageOnGymDay -- so a minor who
  // writes an adult date moves themselves out of the rules that apply to
  // minors, including profileVisibility's MINOR_CIRCLE, the circle a minor's
  // photograph stays inside.
  //
  // Compared as calendar days, not with !==: the stored value can be a Date
  // while the request carries a string, and a raw comparison would refuse
  // every athlete save, including ones that never touched dob.
  if (calendarDayKey(before.dob) !== calendarDayKey(after.dob)) {
    throw new Error(
      'Forbidden: athlete cannot change date of birth; ask an organization admin to correct it',
    );
  }
}

/**
 * CLASS-SCOPED REACH (OD-2026-10-07-008, question card 1 item 4: "Whole class
 * plus walk-ins"). The coach who teaches, scheduled, or is covering a class
 * runs its register: they may mark attendance for EVERY athlete registered to
 * that class, and may mark a walk-in -- an athlete of the gym who is not
 * registered -- present. Outside the register a coach reaches every live
 * athlete of their gym through assertActorCanAccessAthlete (issue #1480,
 * 2026-10-12); the register rule is about who runs a class, not reach.
 *
 * The three ownership fields are the same ones the scheduler GET uses to
 * decide which classes a coach "owns"; a class the coach does not run gives
 * them nothing here, whoever the athlete is.
 */
export interface ClassOwnership {
  coach_account_id: string;
  scheduled_by_account_id: string;
  covering_coach_account_id?: string | null;
}

export function actorRunsClass(actor: Pick<ActorIdentity, 'accountId'>, classItem: ClassOwnership): boolean {
  return (
    classItem.coach_account_id === actor.accountId
    || classItem.scheduled_by_account_id === actor.accountId
    || classItem.covering_coach_account_id === actor.accountId
  );
}

export type ClassRegisterReach = 'registered' | 'walk_in';

/**
 * May this actor write a register mark for `athleteId` on `classItem`?
 * Resolves to how the athlete stands on the class ('registered' or
 * 'walk_in'); throws Forbidden otherwise.
 *
 *   organization admin  every live athlete of the gym, on every class.
 *   coach               must run the class (teach / scheduled / cover); then
 *                       a registered athlete is reachable by the register
 *                       alone, and an unregistered one only as a live athlete
 *                       of the same gym -- a walk-in. Assignment is NOT
 *                       consulted: the ruling makes the class, not the
 *                       coach-athlete link, the unit of reach here.
 *   any other role      refused; athlete self and parent marks are governed
 *                       by assertActorCanAccessAthlete at the call site.
 *
 * `registeredAthleteIds` is the class's live roster, read once by the caller
 * (listRegisteredAthleteIdsForClass) so a bulk mark pays one read, not one
 * per athlete.
 */
export async function assertActorCanMarkClassAthlete(
  actor: ActorIdentity,
  classItem: ClassOwnership,
  athleteId: string,
  registeredAthleteIds: ReadonlySet<string>,
): Promise<ClassRegisterReach> {
  if (isOrganizationAdminRole(actor.role)) {
    // Nothing more to check for a registered athlete: the roster the caller
    // read (listRegisteredAthleteIdsForClass) already excludes deleted ones.
  } else if (actor.role !== 'coach') {
    throw new Error('Forbidden: role not allowed');
  } else if (!actorRunsClass(actor, classItem)) {
    throw new Error('Forbidden: only the coach, cover or scheduler of this class can mark its register');
  }

  if (registeredAthleteIds.has(athleteId)) {
    return 'registered';
  }

  // A walk-in is still a live athlete of THIS gym; the live-row rule is the
  // same one every other arm of this file applies.
  await assertAthleteBelongsToOrganization(actor.organizationId, athleteId);
  return 'walk_in';
}
