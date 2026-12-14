import type { QueryResultRow } from 'pg';

import { lockConsentSet, lockConsentSets } from './consentSetLock';
import { query, queryOne, withTransaction } from './db';
import { accountDeletedSql } from './deletedAccountSignIn';
import { ConflictError } from './errors';
import {
  GuardianLinkEndedError,
  guardianAthleteIds,
  guardianLinkEnded,
  guardianParentIdForAthlete,
  guardianParentIds,
} from './guardianAccess';
import { upsertWaiver, upsertWaiverWithClient, type UpsertWaiverParams } from './intake';
import { normalizeWaiverStatusText } from './waiverCompliance';

// Structural, not `import type { PoolClient } from 'pg'`: the only thing
// callers inside a withTransaction() block actually have is something
// query-shaped, and pg's own QueryResult already returns { rows }. Matches
// the shape publication.ts's decidePublicationCompliance already uses.
export interface QueryExecutor {
  query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

/*
 * THE ONE LOCK ORDER FOR pilot.guardian_links: (organization_id, athlete_id,
 * parent_id), compared byte-wise (COLLATE "C"). Every consent reader and
 * writer, and the retention purge, locks these rows through the functions
 * below and nowhere else (guardianLinkLockOrderSource.test.ts fails on a raw
 * lock anywhere else; the purge script, which cannot import this file, holds
 * the one sanctioned copy of lockGuardianLinksForPurge's statement).
 *
 * WHY. The sweep (publication.ts suppressPublishedMediaForAthlete) takes FOR
 * UPDATE on every guardian of an athlete while the publish, Film Study and
 * playback readers take FOR SHARE on the same set, and the purge deletes (so
 * locks) one guardian's links across several athletes. Two transactions that
 * lock an overlapping set in different orders can each end up holding a row
 * the other is waiting for: a deadlock, and Postgres kills one of them. ORDER
 * BY under FOR SHARE/UPDATE locks rows in the sorted order (the lock is taken
 * above the sort), so the order is stated rather than left to the planner.
 *
 * COLLATE "C" so the order does not depend on the database's locale, and so a
 * caller that orders athletes in JavaScript (a plain sort, which compares
 * UTF-16 code units, the same as byte order for ASCII ids) agrees with it.
 *
 * A caller that needs several athletes takes them in ONE pass
 * (lockGuardianLinksForAthletes) or, one athlete at a time, in ascending
 * athlete_id order. Either way its acquisitions follow the order above.
 *
 * THE ORDER HOLDS WITHIN ONE SNAPSHOT. A transaction that takes the set lock
 * twice for the same athlete gets a fresh snapshot the second time, and a
 * guardian link committed in between can sit ahead of rows it already holds.
 * Lock an athlete's set once per transaction where you can. (Film Study still
 * reads twice per athlete. The shared consent-set lock below, held from the
 * first read, now keeps a link insert out of that window.)
 *
 * The one-row lock takes a single row. Its callers take no other
 * guardian_links lock in the same transaction, which is what keeps it out of
 * a cycle; it lives here so there is one place to look. The one exception is
 * recordMediaConsentAndSuppress (publication.ts), which takes the athlete's
 * whole set first and then this one row: the row is already held by that
 * transaction, so the second lock cannot wait.
 *
 * ROW LOCKS DO NOT COVER A GUARDIAN WHO IS NOT LINKED YET. Each reader, the
 * sweep and both consent writers therefore take the consent-set lock SHARED
 * (consentSetLock.ts) inside these helpers, before any row, and every
 * guardian_links INSERT takes it EXCLUSIVE. A link insert and a consent
 * decision on the same athlete cannot overlap: whichever starts second waits,
 * and a reader that waited reads the new guardian. The purge does not take it;
 * it only removes links, and removal is ordered by the row locks above.
 *
 * THE FULL ORDER, when a transaction needs more than one of these:
 *   1. the competition-safety per-athlete lock (ppbf.athlete-competition-safety)
 *   2. the consent-set lock, athletes ascending by athlete_id in byte order
 *   3. pilot.guardian_links rows, in the order above.
 * Taking a later one and then an earlier one is how a deadlock gets built.
 * The purge takes no consent-set lock, so its documented cycle with intake
 * (pilot-cleanup-deleted-data.mjs) can now also pass through a consent reader
 * waiting on a link insert; it still needs a purge run, a re-link of a purged
 * guardian and a reader on the same athlete at once, and ends in a 40P01
 * abort, never a consent read that passes.
 */
export type GuardianLinkLockMode = 'share' | 'update';

export async function lockGuardianLinksForAthlete(
  client: QueryExecutor,
  organizationId: string,
  athleteId: string,
  mode: GuardianLinkLockMode,
): Promise<string[]> {
  await lockConsentSet(client, organizationId, athleteId, 'shared');
  const result = await client.query<{ parent_id: string }>(
    `select parent_id from pilot.guardian_links
     where organization_id = $1 and athlete_id = $2
     order by parent_id collate "C"
     for ${mode === 'update' ? 'update' : 'share'}`,
    [organizationId, athleteId],
  );
  return result.rows.map((row) => row.parent_id);
}

/** Several athletes of one organization, in one pass, in the shared order; returns the rows in the order locked. */
export async function lockGuardianLinksForAthletes(
  client: QueryExecutor,
  organizationId: string,
  athleteIds: readonly string[],
  mode: GuardianLinkLockMode,
): Promise<Array<{ athlete_id: string; parent_id: string }>> {
  if (athleteIds.length === 0) return [];
  await lockConsentSets(client, organizationId, athleteIds, 'shared');
  const result = await client.query<{ athlete_id: string; parent_id: string }>(
    `select athlete_id, parent_id from pilot.guardian_links
     where organization_id = $1 and athlete_id = any($2::text[])
     order by athlete_id collate "C", parent_id collate "C"
     for ${mode === 'update' ? 'update' : 'share'}`,
    [organizationId, [...athleteIds]],
  );
  return result.rows;
}

/*
 * THE RETENTION PURGE'S LOCK, taken before it deletes anything: every link of
 * an athlete it may purge and every link of a guardian record it may purge, in
 * the shared order. Guardian records come in as (organization_id, parent_id)
 * keys the caller resolved from the expired accounts, so this statement
 * carries no account predicate (guardianAccess.test.ts treats one beside
 * guardian_links as a viewer-scoped join). The deletes that follow (an athlete or a
 * pilot.parents row, cascading to guardian_links) then touch only rows this
 * transaction already holds, instead of locking them one cascade at a time in
 * whatever order the candidates were listed. Rows locked for a candidate the
 * purge then skips are released at commit or rollback; locking deletes nothing.
 *
 * scripts/pilot-cleanup-deleted-data.mjs carries the same statement (it cannot
 * import this file); the source scan checks the two match.
 */
export async function lockGuardianLinksForPurge(
  client: QueryExecutor,
  athletes: ReadonlyArray<{ organization_id: string; athlete_id: string }>,
  parents: ReadonlyArray<{ organization_id: string; parent_id: string }>,
): Promise<void> {
  if (athletes.length === 0 && parents.length === 0) return;
  await client.query(
    `select 1 from pilot.guardian_links gl
      where (gl.organization_id, gl.athlete_id) in (
              select * from unnest($1::text[], $2::text[]))
         or (gl.organization_id, gl.parent_id) in (
              select * from unnest($3::text[], $4::text[]))
      order by gl.organization_id collate "C", gl.athlete_id collate "C", gl.parent_id collate "C"
      for update of gl`,
    [
      athletes.map((athlete) => athlete.organization_id),
      athletes.map((athlete) => athlete.athlete_id),
      parents.map((parent) => parent.organization_id),
      parents.map((parent) => parent.parent_id),
    ],
  );
}

export async function lockGuardianLink(
  client: QueryExecutor,
  organizationId: string,
  parentId: string,
  athleteId: string,
): Promise<void> {
  await lockConsentSet(client, organizationId, athleteId, 'shared');
  await client.query(
    `select 1 from pilot.guardian_links
      where organization_id = $1 and parent_id = $2 and athlete_id = $3
      for update`,
    [organizationId, parentId, athleteId],
  );
}

/**
 * T-008: guardian consent for a minor's photo/video.
 *
 * pilot.waivers already recorded "photo_media" as a first-class waiver_type
 * (apps/web/app/admin/consent/page.tsx), and its append-only shape (a new
 * row supersedes the last one; status admits signed/declined/withdrawn) was
 * already exactly "revocable and auditable" -- this module is deliberately a
 * thin layer over that table, not a second one. See
 * pilot_slice_postgres_guardian_media_consent_migration.sql for the schema
 * change (parent_id, covers_video, public_use_allowed) and the full
 * reasoning for extending rather than duplicating.
 *
 * WHAT "CONSENT" MEANS HERE: every one of an athlete's guardians
 * (pilot.guardian_links) must have a CURRENT (latest by created_at)
 * photo_media waiver with status='signed'. An athlete with zero linked
 * guardians on file cannot have consent verified at all -- that reads as
 * missing, not as vacuously satisfied, because an empty guardian_links table
 * is far more likely to be a data gap than an athlete with no guardians.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO (see the migration's header and the
 * T-008 ticket delivery note for the full reasoning):
 *   - Does not match consent scope (covers_video / public_use_allowed)
 *     itself. covers_video IS enforced, by videoPlaybackConsent.ts
 *     assertConsentCoversVideo, which playback, the compliance queue and
 *     publications/publish call beside this check. public_use_allowed is
 *     recorded, not yet enforced.
 *   - Withdrawal DOES retract already-published media: the parent consent
 *     route sweeps the athlete's published publications into 'retracted'
 *     and suppresses their research-library rows in the same request
 *     (publication.ts suppressPublishedMediaForAthlete, owner decision
 *     2026-08-14). Approvals and publishes are also blocked going forward.
 */

export const MEDIA_CONSENT_WAIVER_TYPE = 'photo_media';

/*
 * A ConflictError so that a route's 409 carries GUARDIAN_CONSENT_MISSING:
 * jsonError emits a PilotError's code, and the coach's Film Study page needs
 * it to say which refusal this was. Status and message are what they were.
 */
export class GuardianConsentMissingError extends ConflictError {
  constructor(
    readonly athleteId: string,
    readonly missingParentIds: string[],
    // Former guardians whose retained choice still refuses (see
    // readRetainedRestrictions). Not parent ids a caller can look up: those
    // records are gone.
    readonly retainedRestrictionCount = 0,
    // The athlete is 18 or older on the gym's day: no guardian's consent
    // counts for a NEW publication any more and the athlete's own current
    // video consent is not on file (OD-2026-10-08-015). Callers run that gate
    // before the guardian checks, since a guardian cannot cure it.
    readonly athleteIsAdult = false,
  ) {
    super(
      // The retained sentence names the adult too (CONSENTFIX-1 16C-F7): for an
      // athlete 18 or older their own consent lifts it (Film Study reads it
      // first, filmStudyConsent.ts) and no guardian can change consent any more.
      athleteIsAdult
        ? ADULT_CONSENT_NEEDED_MESSAGE
        : missingParentIds.length > 0
          ? `Blocked: guardian media consent is missing or withdrawn for ${missingParentIds.length} of this athlete's guardians. Every guardian must have a current, signed photo/video consent on file before this can be approved.`
          : retainedRestrictionCount > 0
            ? 'Blocked: a former guardian of this athlete, whose account has since been deleted, did not consent to media of this athlete. That decision stands until a current guardian records a new photo/video consent; an athlete who is 18 or older records their own instead.'
            : 'Blocked: this athlete has no guardians on file, so guardian media consent cannot be verified. Link a guardian before approving media of this athlete.',
      'GUARDIAN_CONSENT_MISSING',
    );
    this.name = 'GuardianConsentMissingError';
  }
}

export const ADULT_CONSENT_NEEDED_MESSAGE =
  "Blocked: the athlete is 18 or older, so a guardian's consent no longer counts for a new publication. The athlete has not given their own current photo and video consent; they record it themselves, signed in on their own account.";

/*
 * THE ADULT'S OWN MEDIA CONSENT (OD-2026-10-08-015). A pilot.waivers row like
 * a guardian's -- waiver_type photo_media, append-only, latest by created_at
 * wins -- told apart by THREE things together: parent_id NULL, signed_by_role
 * 'athlete_self', and (for a grant to count) recorded_by_account_id being the
 * athlete's own login. No migration: the role column is free text.
 *
 * Why the marker and not parent_id NULL alone: before OD-2026-10-07-009 the
 * general register (intake/domain-upsert) could file photo_media rows with no
 * parent_id and signed_by_role 'athlete' ("Athlete (18 or over)", typed by
 * staff off paper). Those are not the adult's own act on this platform and
 * never read as one here. 'athlete_self' is written only by
 * athleteMediaConsent.ts.
 *
 * Every guardian reader filters parent_id is not null, so a self row is
 * invisible to them (currentConsentByGuardian, the transactional check,
 * videoPlaybackConsent.ts); waiverCompliance.ts does not read photo_media.
 *
 * The latest self row decides, whoever recorded it: a withdrawal always
 * counts. Only a GRANT also needs recordedByOwnLogin -- an account bound to
 * this athlete (pilot.accounts.athlete_id, role athlete) -- so a row carrying
 * the marker from anywhere else can refuse but never authorise.
 */
export const ATHLETE_SELF_SIGNED_BY_ROLE = 'athlete_self';

export interface OwnMediaConsent {
  status: string;
  coversVideo: boolean;
  publicUseAllowed: boolean;
  signedAt: string;
  recordedByOwnLogin: boolean;
}

export async function readOwnMediaConsent(
  organizationId: string,
  athleteId: string,
  client?: QueryExecutor,
): Promise<OwnMediaConsent | null> {
  const rows = await readRows<{
    status: string;
    covers_video: boolean;
    public_use_allowed: boolean;
    created_at: string;
    recorded_by_own_login: boolean;
  }>(
    client,
    `select w.status, w.covers_video, w.public_use_allowed, w.created_at,
            exists (
              select 1 from pilot.accounts acc
               where acc.account_id = w.recorded_by_account_id
                 and acc.organization_id = w.organization_id
                 and acc.athlete_id = w.athlete_id
                 and acc.role = 'athlete'
            ) as recorded_by_own_login
       from pilot.waivers w
      where w.organization_id = $1 and w.athlete_id = $2 and w.waiver_type = $3
        and w.parent_id is null and w.signed_by_role = $4
      order by w.created_at desc
      limit 1`,
    [organizationId, athleteId, MEDIA_CONSENT_WAIVER_TYPE, ATHLETE_SELF_SIGNED_BY_ROLE],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    status: row.status,
    coversVideo: row.covers_video,
    publicUseAllowed: row.public_use_allowed,
    signedAt: row.created_at,
    recordedByOwnLogin: row.recorded_by_own_login,
  };
}

/*
 * The adult's own latest row, only when the athlete is 18 or older on the
 * gym's day; null for a minor, an unknown date of birth (read as a minor), a
 * missing athlete row, or an adult with no row of their own. One function so
 * callers that mock this module at its boundary (the playback gate's callers'
 * suites) mock one read. Lock first if the caller needs ordering: it takes
 * none itself.
 */
export async function readAdultOwnMediaConsent(
  organizationId: string,
  athleteId: string,
  client?: QueryExecutor,
): Promise<OwnMediaConsent | null> {
  const rows = await readRows<{ dob: string | null }>(
    client,
    `select to_char(dob, 'YYYY-MM-DD') as dob from pilot.athletes
     where organization_id = $1 and athlete_id = $2`,
    [organizationId, athleteId],
  );
  if (rows[0] === undefined || !guardianLinkEnded(rows[0].dob)) return null;
  return readOwnMediaConsent(organizationId, athleteId, client);
}

/** Signed (normalised as every media gate reads it), covering video, recorded by the athlete's own login. */
export function ownConsentCoversNewPublication(own: OwnMediaConsent | null): boolean {
  return own !== null
    && own.recordedByOwnLogin
    && normalizeWaiverStatusText(own.status) === 'signed'
    && own.coversVideo;
}

/*
 * WHICH CONSENT GOVERNS A NEW PUBLICATION, decided by age. Owner ruling
 * OD-2026-10-08-015 (Jason, "A: adult consents for themselves
 * (Recommended)"): at 18 guardian-era consent stops counting; no NEW
 * publication of an adult athlete's footage until the adult consents for
 * themselves; existing publications are untouched.
 *
 * Returns 'guardian_consent' for a minor: the caller then runs its guardian
 * checks as before. For an adult it returns 'adult_own_consent' only when the
 * adult's own current consent is signed, covers video and was recorded by
 * their own login, and the caller runs NO guardian check (a guardian's row,
 * yes or no, no longer counts); otherwise it refuses with the adult reason.
 * Callers run it FIRST, before any guardian check, in the pre-check and again
 * inside their transaction.
 *
 * Scope is the ruling's words -- new publications: the publish claim, admin
 * approve, and reopening a retracted publication. It is deliberately NOT
 * inside assertGuardianMediaConsent / checkGuardianMediaConsent, which also
 * feed the safety scan, Film Study, playback of footage already published and
 * the consent screens; none of those is a new publication.
 *
 * WITH A CLIENT it takes the consent-set lock SHARED before reading, so the
 * adult's own writer (athleteMediaConsent.ts, EXCLUSIVE) is ordered against
 * it even when the athlete has no guardian link row to lock: a withdrawal in
 * flight is waited for and then read. Same order as the guardian readers
 * (consent-set, then links), so a caller's guardian checks after it take a
 * lock this transaction already holds.
 *
 * Age is the gym's day (guardianLinkEnded); an unknown date of birth reads as
 * a minor, as everywhere else. A missing athlete row is left to the caller's
 * other checks (it reads as a minor, so the guardian checks refuse it).
 */
export type NewPublicationConsentPath = 'guardian_consent' | 'adult_own_consent';

export async function assertNewPublicationConsentPath(
  organizationId: string,
  athleteId: string,
  client?: QueryExecutor,
): Promise<NewPublicationConsentPath> {
  if (client) await lockConsentSet(client, organizationId, athleteId, 'shared');
  const rows = await readRows<{ dob: string | null }>(
    client,
    `select to_char(dob, 'YYYY-MM-DD') as dob from pilot.athletes
     where organization_id = $1 and athlete_id = $2`,
    [organizationId, athleteId],
  );
  const athlete = rows[0];
  if (athlete === undefined || !guardianLinkEnded(athlete.dob)) return 'guardian_consent';
  if (ownConsentCoversNewPublication(await readOwnMediaConsent(organizationId, athleteId, client))) {
    return 'adult_own_consent';
  }
  throw new GuardianConsentMissingError(athleteId, [], 0, true);
}

interface CurrentConsentRow {
  parent_id: string;
  status: string;
  covers_video: boolean;
  public_use_allowed: boolean;
  created_at: string;
}

// pilot.waivers is append-only: "current" for a guardian is their latest row
// for this waiver_type, and DISTINCT ON with an ORDER BY is the one query
// shape that answers "latest per group" without a second round trip.
async function currentConsentByGuardian(
  organizationId: string,
  athleteId: string,
  waiverType: string,
  client?: QueryExecutor,
): Promise<Map<string, CurrentConsentRow>> {
  const rows = await readRows<CurrentConsentRow>(
    client,
    `select distinct on (parent_id) parent_id, status, covers_video, public_use_allowed, created_at
     from pilot.waivers
     where organization_id = $1 and athlete_id = $2 and waiver_type = $3 and parent_id is not null
     order by parent_id, created_at desc`,
    [organizationId, athleteId, waiverType],
  );

  const map = new Map<string, CurrentConsentRow>();
  for (const row of rows) {
    map.set(row.parent_id, row);
  }
  return map;
}

export interface GuardianConsentStatus {
  parentId: string;
  status: string | null;
  coversVideo: boolean | null;
  publicUseAllowed: boolean | null;
  signedAt: string | null;
}

export interface ConsentCheckResult {
  ok: boolean;
  guardianIds: string[];
  missingParentIds: string[];
  perGuardian: GuardianConsentStatus[];
  /** Purged former guardians whose choice still stands; parentId is the former id. */
  retained: GuardianConsentStatus[];
}

interface RetainedRestrictionRow {
  former_parent_key: string;
  status: string;
  covers_video: boolean;
  public_use_allowed: boolean;
  created_at: string;
  grants_since: Array<{ status: string; covers_video: boolean }>;
}

/*
 * A PURGED GUARDIAN'S CHOICE STILL COUNTS. Owner ruling, Jason 2026-10-05
 * ("Keep the 'no' (Recommended)"): a guardian's withdrawal or photo-only media
 * choice outlives the guardian's account deletion, and the child's media stays
 * restricted until a remaining guardian grants it.
 *
 * The retention purge deletes the guardian's record, which cascades their
 * guardian_links and so drops them from the set this module asks. Before it
 * does, it records their current waiver against each child they were still
 * linked to (pilot.retained_media_consent_restrictions, written by
 * scripts/pilot-cleanup-deleted-data.mjs and dataDeletion.ts). Each such row
 * is read here as that guardian's current consent, by the same rules a linked
 * guardian's is: a withdrawal fails ok (every media gate), a photo-only choice
 * fails the video-coverage gate (videoPlaybackConsent.ts). parentId on what
 * this returns is the row's hashed key, not a parent id anyone can look up.
 *
 * LIFTED when a guardian still linked has a CURRENT waiver that was recorded
 * after the purge, is signed, and covers video (grants_since: each linked
 * guardian's latest waiver, where it is later than retained_at). A grant from
 * before the purge does not lift it: at that moment the purged guardian's no
 * was still on file and outranked it. The lift is decided from this one
 * statement, so the linked guardians and their current waivers are read from
 * a single snapshot rather than paired with an earlier read.
 *
 * Read after the guardian links are locked, as a separate statement, so under
 * READ COMMITTED a purge that held those links and committed is seen whole:
 * its links gone and its retained rows present.
 */
async function readRetainedRestrictions(
  client: QueryExecutor | undefined,
  organizationId: string,
  athleteId: string,
  waiverType: string,
): Promise<GuardianConsentStatus[]> {
  const rows = await readRows<RetainedRestrictionRow>(
    client,
    `select r.former_parent_key, w.status, w.covers_video, w.public_use_allowed, w.created_at,
            coalesce((
              select json_agg(json_build_object('status', cur.status, 'covers_video', cur.covers_video))
                from pilot.guardian_links gl
                cross join lateral (
                  select g.status, g.covers_video, g.created_at
                    from pilot.waivers g
                   where g.organization_id = gl.organization_id and g.athlete_id = gl.athlete_id
                     and g.parent_id = gl.parent_id and g.waiver_type = w.waiver_type
                   order by g.created_at desc
                   limit 1
                ) cur
               where gl.organization_id = r.organization_id and gl.athlete_id = r.athlete_id
                 and cur.created_at > r.retained_at
            ), '[]'::json) as grants_since
       from pilot.retained_media_consent_restrictions r
       join pilot.waivers w on w.organization_id = r.organization_id and w.waiver_id = r.waiver_id
      where r.organization_id = $1 and r.athlete_id = $2 and w.waiver_type = $3
      order by r.former_parent_key`,
    [organizationId, athleteId, waiverType],
  );
  return rows
    .filter((row) => !row.grants_since.some((grant) =>
      normalizeWaiverStatusText(grant.status) === 'signed' && grant.covers_video !== false))
    .map((row) => ({
      parentId: row.former_parent_key,
      status: row.status,
      coversVideo: row.covers_video,
      publicUseAllowed: row.public_use_allowed,
      signedAt: row.created_at,
    }));
}

function retainedRefusesConsent(retained: GuardianConsentStatus[]): number {
  return retained.filter((g) => normalizeWaiverStatusText(g.status) !== 'signed').length;
}

// A PoolClient's query() returns { rows }; db.ts's module-level query()
// returns the bare array. One reader for both, so the in-transaction read
// below is the same query as the pooled one and cannot drift from it.
async function readRows<T extends QueryResultRow>(
  client: QueryExecutor | undefined,
  text: string,
  params: unknown[],
): Promise<T[]> {
  return client ? (await client.query<T>(text, params)).rows : query<T>(text, params);
}

/*
 * WITH A CLIENT, THE READ HOLDS THE GUARDIAN LINKS FOR SHARE until that
 * client's transaction ends. withdrawMediaConsent and grantMediaConsent take
 * FOR UPDATE on the same row before writing (writeMediaConsentUnderLock
 * below), so a caller that reads consent and then acts inside one
 * transaction is ordered against them: a withdrawal already in flight is
 * waited for and then read as withdrawn, and one that starts later waits
 * until the caller has committed. Without a client the read is a plain
 * pooled select, as before -- it answers "as of now" and nothing more.
 */
export async function checkGuardianMediaConsent(
  organizationId: string,
  athleteId: string,
  client?: QueryExecutor,
): Promise<ConsentCheckResult> {
  return checkGuardianConsentOfType(organizationId, athleteId, MEDIA_CONSENT_WAIVER_TYPE, client);
}

/*
 * PARAMETERISED BY WAIVER TYPE, though only one type uses it today.
 *
 * It was split out when Teach Shadow briefly had its own consent, and that
 * consent has since been removed by owner ruling -- teaching footage is
 * training data rather than a record about the person filmed, so it asks
 * nobody. publication media consent is the only caller now.
 *
 * Kept parameterised rather than folded back in: the normalisation comment
 * below records a real defect caused by two gates reading the status column
 * differently, and a copied version of this function for a second purpose
 * would recreate that asymmetry one waiver type at a time. If another
 * permission is ever added, it goes through here.
 */
async function checkGuardianConsentOfType(
  organizationId: string,
  athleteId: string,
  waiverType: string,
  client?: QueryExecutor,
): Promise<ConsentCheckResult> {
  const guardianIds = client
    ? await lockGuardianLinksForAthlete(client, organizationId, athleteId, 'share')
    : (await query<{ parent_id: string }>(
      'select parent_id from pilot.guardian_links where organization_id = $1 and athlete_id = $2',
      [organizationId, athleteId],
    )).map((row) => row.parent_id);

  if (guardianIds.length === 0) {
    // No guardian left can lift a retained restriction, but the video gate
    // reads an empty set as "nobody excluded video", so it is still returned.
    const retained = await readRetainedRestrictions(client, organizationId, athleteId, waiverType);
    return { ok: false, guardianIds: [], missingParentIds: [], perGuardian: [], retained };
  }

  const current = await currentConsentByGuardian(organizationId, athleteId, waiverType, client);
  const perGuardian: GuardianConsentStatus[] = guardianIds.map((parentId) => {
    const row = current.get(parentId);
    return {
      parentId,
      status: row?.status ?? null,
      coversVideo: row?.covers_video ?? null,
      publicUseAllowed: row?.public_use_allowed ?? null,
      signedAt: row?.created_at ?? null,
    };
  });
  /*
   * NORMALISED, not raw. Owner decision, 2026-08-28.
   *
   * pilot.waivers.status was `text not null` with no CHECK constraint, and
   * /api/pilot/intake/domain-upsert stored `asString(body.payload.status,
   * 'signed')` -- any string a caller sent. (pilot_waivers_status_check and
   * requireWaiverStatus now refuse those on write; rows written before them,
   * and any database the migration has not reached, can still hold them.)
   * waiverCompliance.ts records a
   * waiver stored as ' Signed ' as something that ACTUALLY HAPPENED, and its
   * own gate has trimmed and lowercased since it was written, on the stated
   * ground that "refusing to take a child to a competition over whitespace
   * punishes the family for a data-entry artifact".
   *
   * This function read the same column and did NOT, so one guardian's
   * signature was a signature to that gate and not-consent to this one. The
   * asymmetry is the defect, not either half of it.
   *
   * ONLY CASE AND PADDING MOVE. 'active', 'approved', 'pending', a typo or an
   * empty string still fail this test, exactly as before -- the shared helper
   * does not map an unrecognised value onto anything. This loosens the gate
   * for a real signature recorded untidily and for nothing else.
   *
   * perGuardian keeps the RAW value: it is what the row says, and the parent
   * console renders it. Only the comparison normalises.
   */
  const missingParentIds = perGuardian
    .filter((g) => normalizeWaiverStatusText(g.status) !== 'signed')
    .map((g) => g.parentId);

  const retained = await readRetainedRestrictions(client, organizationId, athleteId, waiverType);

  return {
    ok: missingParentIds.length === 0 && retainedRefusesConsent(retained) === 0,
    guardianIds,
    missingParentIds,
    perGuardian,
    retained,
  };
}

export async function assertGuardianMediaConsent(
  organizationId: string,
  athleteId: string,
  client?: QueryExecutor,
): Promise<void> {
  const result = await checkGuardianMediaConsent(organizationId, athleteId, ...(client ? [client] : []));
  if (!result.ok) {
    // With nobody linked, the no-guardians message is the one that says what to
    // do (link a guardian), as the transactional variant below answers.
    const retainedRefusals = result.guardianIds.length === 0 ? 0 : retainedRefusesConsent(result.retained);
    throw new GuardianConsentMissingError(athleteId, result.missingParentIds, retainedRefusals);
  }
}

// Round-8 review finding: the plain SELECT-based check above completes and
// returns before the CAS-guarded approval transaction even opens, so a
// guardian's withdrawal can commit in the gap between "checked" and
// "approved" -- video-compliance/route.ts closes that window by calling
// THIS variant from inside decidePublicationCompliance's own transaction
// (verifyBeforeCommit), on the same client, so the re-check is serialized
// against a concurrent withdrawal rather than racing it. Duplicates
// currentConsentByGuardian's query rather than sharing it, because a
// PoolClient's query() and db.ts's module-level query() return different
// shapes ({rows} vs a bare array) -- the same asymmetry
// decidePublicationCompliance itself already works around.
export async function assertGuardianMediaConsentWithClient(
  client: QueryExecutor,
  organizationId: string,
  athleteId: string,
): Promise<void> {
  // FOR SHARE is the race lock against a concurrent withdrawal sweep: the
  // sweep (publication.ts suppressPublishedMediaForAthlete) takes FOR UPDATE
  // on these same rows before retracting. Either this transaction commits
  // first and the sweep then retracts what it published/approved, or the
  // sweep's lock wins and this re-check runs after the withdrawal committed
  // and refuses. In no interleaving does a publish outlive a withdrawal
  // unsuppressed. Both lock in lockGuardianLinksForAthlete's order.
  const guardianIds = await lockGuardianLinksForAthlete(client, organizationId, athleteId, 'share');
  if (guardianIds.length === 0) {
    throw new GuardianConsentMissingError(athleteId, []);
  }

  const consentResult = await client.query<CurrentConsentRow>(
    `select distinct on (parent_id) parent_id, status, covers_video, public_use_allowed, created_at
     from pilot.waivers
     where organization_id = $1 and athlete_id = $2 and waiver_type = $3 and parent_id is not null
     order by parent_id, created_at desc`,
    [organizationId, athleteId, MEDIA_CONSENT_WAIVER_TYPE],
  );
  const current = new Map(consentResult.rows.map((row) => [row.parent_id, row]));
  // Normalised for the reason checkGuardianMediaConsent gives above. These
  // two are the same rule on the same rows and must not answer differently:
  // the transactional variant exists to re-check inside a transaction, not to
  // apply a stricter test than the one that let the caller in.
  const missingParentIds = guardianIds.filter(
    (id) => normalizeWaiverStatusText(current.get(id)?.status) !== 'signed',
  );
  if (missingParentIds.length > 0) {
    throw new GuardianConsentMissingError(athleteId, missingParentIds);
  }
  // And a purged guardian's retained choice, by the same rule as
  // checkGuardianMediaConsent, read after the lock above.
  const retained = await readRetainedRestrictions(client, organizationId, athleteId, MEDIA_CONSENT_WAIVER_TYPE);
  const retainedRefusals = retainedRefusesConsent(retained);
  if (retainedRefusals > 0) {
    throw new GuardianConsentMissingError(athleteId, [], retainedRefusals);
  }
}

/*
 * THE WRITE SIDE OF THE LOCK. Owner decision D-2, 2026-08-28.
 *
 * Every reader of this athlete's consent takes a lock on pilot.guardian_links
 * before deciding -- FOR SHARE in assertGuardianMediaConsentWithClient, FOR
 * UPDATE in publication.ts's suppression sweep and in
 * staffProvisioning.removeGuardianLink. The WRITE took none. It was a bare
 * pooled insert that committed on its own, so no lock any reader held could
 * order itself against it: a withdrawal committing between a reader's check
 * and its action was simply missed, and on the unlink path it was missed
 * PERMANENTLY -- the withdrawal recorded, the link deleted, and the guardian
 * who withdrew no longer counted at all.
 *
 * Now the write claims the same row the readers claim, and records the waiver
 * inside that transaction. Whichever side acquires first, the other waits and
 * then sees the committed result. There is no interleaving left in which a
 * withdrawal lands unseen.
 *
 * THE LOCK IS SCOPED TO ONE ROW -- this guardian, this athlete -- and that is
 * not tidiness. The sweep locks every guardian of one athlete; removeGuardianLink
 * locks the single row it deletes. A writer that locked a wider set than the
 * readers, or a different set, would give two transactions overlapping ranges
 * acquired in opposite orders, which is a deadlock waiting for load. One row,
 * matching the narrowest reader, cannot be half of a cycle.
 *
 * A MISSING LINK ROW DOES NOT BLOCK THE WRITE. `for update` over zero rows
 * locks nothing and returns; the waiver is still recorded. That is deliberate:
 * a guardian whose link is missing or already removed must still be able to
 * put their decision on file, and refusing to record a WITHDRAWAL because the
 * link is gone would be the platform losing a "no" for a bookkeeping reason.
 * The consent readers already treat an athlete with no guardian links as
 * unverifiable rather than consented, which is the fail-closed direction.
 *
 * BOTH WRITERS TAKE IT, not just the withdrawal. A grant that raced a
 * concurrent read would be lost the same way, and two writers to one table
 * with two different concurrency rules is how one of them later stops
 * matching the other.
 */
async function writeMediaConsentUnderLock(
  organizationId: string,
  athleteId: string,
  parentId: string,
  waiver: Omit<UpsertWaiverParams, 'organizationId' | 'athleteId' | 'waiverType' | 'parentId'>,
  transaction?: QueryExecutor,
): Promise<string> {
  const write = async (client: QueryExecutor) => {
    await lockGuardianLink(client, organizationId, parentId, athleteId);
    await assertGuardianLinkNotEnded(client, organizationId, athleteId);

    return upsertWaiverWithClient(client, {
      ...waiver,
      organizationId,
      athleteId,
      waiverType: MEDIA_CONSENT_WAIVER_TYPE,
      parentId,
    });
  };
  return transaction ? write(transaction) : withTransaction(write);
}

/**
 * The guardian's consent change refused because the link has gone dormant
 * (guardianAccess.guardianLinkEnded). The class lives in guardianAccess.ts
 * now, so the link writer in intake.ts can throw the same refusal; it is
 * re-exported here so the consent routes' imports are unchanged.
 */
export { GuardianLinkEndedError };

/*
 * THE 18 RULE ON THE WRITE SIDE. OD-2026-10-07-008: the guardian link stops
 * for every consent change once the athlete is an adult. Decided INSIDE the
 * write transaction, after the link row is locked, from the athlete row as
 * committed at that moment. That closes the gap between a route's earlier
 * scope read (guardianAthleteIds) and the write; it is a plain read-committed
 * select with no row lock, so a date-of-birth correction that commits after
 * it and before this transaction's COMMIT is not serialised against it
 * (locking the athlete row here would need a lock-order review against the
 * deletion transaction, and the window is a birthday midnight).
 *
 * Both writers meet it, and so does the staff writer (admin/athlete-consent),
 * which records a guardian's paper consent under a parent_id: a guardian's
 * consent for an adult is a change under the guardian link, whoever types it
 * (overwatch, 2026-10-08, on the ruling's "every consent change"). The
 * refusal is specific and names the reason; nothing is deleted.
 *
 * A MISSING ATHLETE ROW IS NOT REFUSED HERE. The write already tolerates a
 * missing link row (see above) and a missing athlete trips the waivers
 * foreign key as before; this check only ever adds the one refusal it is for.
 * dob is read as to_char, never ::text, whose shape follows the session
 * DateStyle (adultPathway.ts carries the same note).
 */
async function assertGuardianLinkNotEnded(
  client: QueryExecutor,
  organizationId: string,
  athleteId: string,
): Promise<void> {
  const { rows } = await client.query<{ dob: string | null }>(
    `select to_char(dob, 'YYYY-MM-DD') as dob from pilot.athletes
     where organization_id = $1 and athlete_id = $2`,
    [organizationId, athleteId],
  );
  const athlete = rows[0];
  if (athlete && guardianLinkEnded(athlete.dob)) {
    throw new GuardianLinkEndedError();
  }
}

/*
 * THE OPTIONAL `transaction` ARGUMENT on both writers below. A consent change
 * that takes published video down (a withdrawal, a photo-only grant) must commit
 * together with that takedown or not at all, so publication.ts's
 * recordMediaConsentAndSuppress runs the write inside its own transaction,
 * after it has locked the athlete's whole guardian-link set. The writer's
 * one-row lock is then a row this transaction already holds, which takes no new
 * lock and cannot wait. Without the argument the writer opens its own
 * transaction, exactly as before.
 */

export async function grantMediaConsent(params: {
  organizationId: string;
  athleteId: string;
  parentId: string;
  signedByName: string;
  coversVideo: boolean;
  publicUseAllowed: boolean;
  /* The guardian's own signed-in account. On this path the entrant and the
     signer really are the same person -- unlike intake, where a staff member
     enters what a guardian signed on paper -- but the column still records
     only the former, because that is the one thing it can mean everywhere. */
  recordedByAccountId: string;
  /* THE PAPER'S DATE, when there is a paper. Optional because the guardian
     console has no paper: it signs now, and omitting this keeps that path
     byte-identical to what it did before. The admin/coach writer supplies the
     date printed on the form held in the office.

     BACK-DATING IS SAFE: "current consent" is decided by created_at, not by
     signed_at (currentConsentByGuardian above orders by created_at desc), so a
     back-dated row can never make an older row win.

     BACK-DATING IS ALSO INVISIBLE TO THE AUDIT SCREEN: checkGuardianMediaConsent
     maps signedAt from row.created_at, not from this column. The paper date is
     stored durably and the screen shows when it was entered. Changing that
     mapping would also change what the parent console reports, so it is a
     separate decision and is deliberately not made here. */
  signedAt?: string;
  notes?: string;
}, transaction?: QueryExecutor): Promise<string> {
  return writeMediaConsentUnderLock(params.organizationId, params.athleteId, params.parentId, {
    recordedByAccountId: params.recordedByAccountId,
    signedByName: params.signedByName,
    /* NOT widened into a parameter, deliberately. Owner decision: an
       admin-entered consent does not need to be distinguishable from a
       guardian-entered one as a STORED value -- who entered it is already on
       every audit row (actor_account_id, actor_role). Making this a parameter
       would add that distinction to the data and is the one change that would
       have cost a migration to undo. */
    signedByRole: 'parent',
    signedAt: params.signedAt ?? new Date().toISOString(),
    consentVersion: 'v1',
    status: 'signed',
    coversVideo: params.coversVideo,
    publicUseAllowed: params.publicUseAllowed,
    notes: params.notes,
  }, transaction);
}

export async function withdrawMediaConsent(params: {
  organizationId: string;
  athleteId: string;
  parentId: string;
  signedByName: string;
  recordedByAccountId: string;
  /* See grantMediaConsent: the paper's date, and free text, when a staff
     member is recording what a guardian signed off-platform. */
  signedAt?: string;
  notes?: string;
}, transaction?: QueryExecutor): Promise<string> {
  return writeMediaConsentUnderLock(params.organizationId, params.athleteId, params.parentId, {
    recordedByAccountId: params.recordedByAccountId,
    signedByName: params.signedByName,
    signedByRole: 'parent',
    signedAt: params.signedAt ?? new Date().toISOString(),
    consentVersion: 'v1',
    status: 'withdrawn',
    coversVideo: false,
    publicUseAllowed: false,
    notes: params.notes,
  }, transaction);
}

// Every athlete this account guards, with a full per-guardian consent
// breakdown for each -- the shape the guardian-facing console renders
// directly. NOT the admin org-wide audit (see listOrganizationConsentStatus)
// -- this is viewer-scoped to one signed-in guardian's own children.
export async function listConsentForGuardian(
  organizationId: string,
  accountId: string,
): Promise<Array<{ athleteId: string; consent: ConsentCheckResult }>> {
  const athleteIds = await guardianAthleteIds(organizationId, accountId);
  const results = await Promise.all(
    athleteIds.map(async (athleteId) => ({
      athleteId,
      consent: await checkGuardianMediaConsent(organizationId, athleteId),
    })),
  );
  return results;
}

export interface ActingParent {
  parentId: string;
  fullName: string;
}

// The signed-in guardian's own parent row -- FOR THIS SPECIFIC ATHLETE. Round-8
// review finding: a first cut resolved "the account's first parent row" with
// no athlete scoping and no ORDER BY, which is wrong whenever one account
// backs more than one pilot.parents row (a real, schema-permitted shape --
// pilot.parents has no uniqueness constraint on account_id, only on
// (organization_id, parent_id)). Two different children linked through two
// different parent rows on the same account meant a grant/withdraw for child
// B could silently write under child A's parent_id -- passing this route's
// own authorization check (which only verifies athlete_id membership, not
// which parent row reaches it) while never actually touching the row
// checkGuardianMediaConsent(B) reads. The fix is to require the caller name
// the athlete; the actual join lives in guardianAccess.ts
// (guardianParentIdForAthlete) alongside every other viewer-scoped
// guardian_links join, per that module's own consolidation doctrine -- this
// is a thin re-export, not a second copy of the query.
export async function resolveActingParent(
  organizationId: string,
  accountId: string,
  athleteId: string,
): Promise<ActingParent | null> {
  return guardianParentIdForAthlete(organizationId, accountId, athleteId);
}

// The set of parent_ids this account backs, for the READ side (rendering
// "which of these guardian rows is you") -- membership-tested per row rather
// than picking a single "first" one, since a guardian of multiple children
// can legitimately be backed by different parent rows per child.
export async function callerParentIdSet(organizationId: string, accountId: string): Promise<Set<string>> {
  const parentIds = await guardianParentIds(organizationId, accountId);
  return new Set(parentIds);
}

export interface OrganizationGuardian {
  parentId: string;
  fullName: string;
  /* false = a guardian who exists only as a name on paper (pilot.parents
     account_id NULL): recorded so a paper-only family's consent can be filed
     (Jason 2026-10-07, OD-2026-10-07-009 "Yes, name and relationship"). The
     consent desk labels them, so staff know this guardian will never see the
     parent console and cannot be emailed a link. */
  hasLogin: boolean;
}

/*
 * PARENT_ID -> NAME, FOR THE WHOLE ORGANIZATION, IN ONE QUERY.
 *
 * DOES NOT FILTER ON account_id, and that is the whole point. pilot.parents
 * has `account_id text null` -- a guardian who signed on paper and never
 * signed in has NULL there. Every read in guardianAccess.ts is viewer-scoped
 * and filters on account_id, so reusing any of them would return an empty
 * picker for exactly the population an admin is recording consent FOR. It
 * does READ the column, as one boolean, so that population can be labelled.
 *
 * It does not live in guardianAccess.ts either: that module's header says in
 * writing that the athlete->guardians direction is staff-facing roster data
 * and deliberately does not live there.
 *
 * One query for the org rather than one per athlete -- the caller below
 * resolves hundreds of athletes and would otherwise issue a query per row.
 * (organization_id, parent_id) is the primary key, so this is a prefix scan.
 */
export async function listOrganizationGuardianNames(
  organizationId: string,
): Promise<Map<string, Omit<OrganizationGuardian, 'parentId'>>> {
  // A login that exists AND is not marked deleted. A deleted login (waiting
  // for the retention purge) cannot sign in, so reporting it as a login would
  // have staff wait for a guardian who cannot come.
  const rows = await query<{ parent_id: string; full_name: string; has_login: boolean }>(
    `select p.parent_id, p.full_name,
            exists (select 1 from pilot.accounts a
                     where a.account_id = p.account_id and not ${accountDeletedSql('a')}) as has_login
       from pilot.parents p where p.organization_id = $1`,
    [organizationId],
  );
  return new Map(rows.map((row) => [row.parent_id, { fullName: row.full_name, hasLogin: row.has_login }]));
}

// ONE guardian's name. The map above is for the audit, which resolves hundreds
// of athletes in a page and would otherwise issue a query per row; a caller
// holding a single parent_id should not read the whole roster's guardians to
// render one word. Same deliberate absence of an account_id predicate, for the
// same reason: the guardian who signed on paper has none.
export async function guardianDisplayName(organizationId: string, parentId: string): Promise<string | null> {
  const row = await queryOne<{ full_name: string }>(
    `select full_name from pilot.parents where organization_id = $1 and parent_id = $2`,
    [organizationId, parentId],
  );
  return row?.full_name ?? null;
}

export interface OrganizationConsentRow {
  athleteId: string;
  athleteName: string;
  consent: ConsentCheckResult;
  /* Names for consent.guardianIds, so the admin screen can offer "Dana Reyes"
     rather than a bare parent_id. Added HERE and not to ConsentCheckResult:
     that interface is consumed by the parent console, the video playback gate
     and the scan sweep, none of which needs a name, and widening it would
     make three unrelated readers carry this screen's concern. */
  guardians: OrganizationGuardian[];
}

// Admin-facing, org-wide: every athlete in the org WITH at least one
// guardian link, and their current consent status. Athletes with zero
// guardian_links rows are surfaced too (consent unverifiable is itself the
// finding an org-admin auditing this needs to see), listed separately by the
// caller rather than folded silently into "missing".
export async function listOrganizationConsentStatus(
  organizationId: string,
  page?: { limit: number; offset?: number },
): Promise<OrganizationConsentRow[]> {
  // page is opt-in and defaults to unbounded. This function backs the org-
  // wide consent AUDIT (see the route's own doc comment): a default cap
  // would silently drop athletes from the one screen whose entire purpose
  // is catching a missing or lapsed consent. Hiding the finding this route
  // exists to surface is worse than the query being slow -- a caller that
  // genuinely wants a bounded page opts in explicitly.
  const athletes = page
    ? await query<{ athlete_id: string; full_name: string }>(
        `select athlete_id, full_name from pilot.athletes
          where organization_id = $1 and deleted_at is null
          order by full_name asc limit $2 offset $3`,
        [organizationId, page.limit, page.offset ?? 0],
      )
    : await query<{ athlete_id: string; full_name: string }>(
        `select athlete_id, full_name from pilot.athletes
          where organization_id = $1 and deleted_at is null
          order by full_name asc`,
        [organizationId],
      );

  // Resolved ONCE for the whole org, before the per-athlete fan-out below.
  const guardianNames = await listOrganizationGuardianNames(organizationId);

  return Promise.all(
    athletes.map(async (athlete) => {
      const consent = await checkGuardianMediaConsent(organizationId, athlete.athlete_id);
      return {
        athleteId: athlete.athlete_id,
        athleteName: athlete.full_name,
        consent,
        // The `?? parentId` is cheap defensiveness, not a reachable state:
        // pilot.guardian_links has a foreign key onto pilot.parents, so every
        // parent_id here has a row in the map. Nothing should be built on top
        // of the fallback.
        guardians: consent.guardianIds.map((parentId) => ({
          parentId,
          fullName: guardianNames.get(parentId)?.fullName ?? parentId,
          // The fallback is the defensive side: an unknown row is reported as
          // a guardian with no login, never as one who can be emailed.
          hasLogin: guardianNames.get(parentId)?.hasLogin ?? false,
        })),
      };
    }),
  );
}
