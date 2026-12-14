import { lockConsentSets } from './consentSetLock';
import { withTransaction } from './db';
import { ConflictError } from './errors';
import {
  checkGuardianMediaConsent,
  readAdultOwnMediaConsent,
  type QueryExecutor,
} from './guardianConsent';
// The same trim-and-lowercase the consent readers use. Imported rather than
// kept as a local copy: this gate and guardianConsent.ts read the SAME
// column, and a private duplicate is how two readings of one value start
// again -- which is the defect the shared helper was extracted to end.
import { normalizeWaiverStatusText } from './waiverCompliance';

// Moved unchanged from app/api/pilot/video/[videoId]/route.ts so that the
// clip-tag routes can ask the same question the playback route asks, rather
// than a copy that drifts (videoClipTags.ts, owner decisions 2026-10-03).
// "This route" in the notes below is GET /api/pilot/video/[videoId].

/**
 * GUARDIAN CONSENT ON THE WAY *IN*, NOT ONLY ON THE WAY OUT.
 *
 * assertGuardianMediaConsent already guards every path that sends a minor's
 * media OUT -- publications/publish, admin/video-compliance,
 * shadow/video-analysis, videoScanSweep. Nothing consulted consent on the way
 * in, and this route is the read surface where that gap has teeth: it mints a
 * 60-minute SAS, which the note further down correctly calls a bearer
 * credential -- a string that fetches a minor's footage after it has left the
 * platform's authorization boundary entirely.
 *
 * WHAT THIS REFUSES, AND WHY IT IS ONLY THIS
 *
 * Two conditions, and both are a decision a guardian actually made:
 *
 *   1. status='signed' AND covers_video=false -- a guardian who used the
 *      parent console and deliberately unticked video. parent/consent's grant
 *      path reads `body.covers_video !== false`, so photo-only is an
 *      affirmative act, never a default. The column itself defaults to true
 *      and every intake-written row takes that default, so this can only ever
 *      fire on a choice somebody actually made.
 *   2. status='withdrawn' -- a guardian who granted media consent and then
 *      took it back. Owner decision 2026-08-28: withdrawal stops internal
 *      playback, not only publication. Before that decision this route served
 *      a withdrawn athlete's footage normally, and route.test.ts carried a
 *      test saying so in as many words, with the note that it was the one to
 *      change if the decision was ever taken. It was taken; that test now
 *      asserts the refusal.
 *
 * Those two are the WHOLE gate-visible status population, not a subset of it.
 * currentConsentByGuardian filters `parent_id is not null`, and the only two
 * writers of a row with parent_id set are grantMediaConsent ('signed') and
 * withdrawMediaConsent ('withdrawn') in guardianConsent.ts. 'declined' is a
 * status the schema and waiverCompliance.ts both admit, but no writer can put
 * it on a row this gate can see, so it is not handled here rather than being
 * handled speculatively.
 *
 * THE REVISIT THIS COMMENT ASKED FOR HAS HAPPENED, and the answer is that
 * nothing changes. POST /api/pilot/admin/athlete-consent is now a second
 * caller of both writers -- staff recording a signature collected on paper --
 * so those two functions are no longer reached only from the guardian's own
 * console. But it calls the SAME two functions, which emit the same two
 * literals, and it grew no status parameter precisely so that stays true. The
 * gate-visible population is unchanged. This would stop holding only if
 * intake/domain-upsert, which takes its status from the caller (held to the
 * four-value vocabulary since the waiver-status-check change), were later
 * allowed to pass parentId -- checked 2026-08-28 and re-checked when the
 * staff writer landed, across every upsertWaiver caller in apps/web.
 *
 * WHO THE REFUSAL APPLIES TO: everyone, the athlete and the guardian
 * included. That is not new reach invented for withdrawal -- the photo-only
 * refusal above has always applied to all three (route.test.ts has carried
 * 'the athlete themself is subject to the same scope refusal' and 'the linked
 * guardian is subject to the same scope refusal' since it shipped), and a
 * withdrawal that stopped coaches but not the athlete's own console would
 * leave the footage one login away from the person whose guardian just said
 * no. The escape hatch is the same one the photo-only case has: a new signed
 * consent, written by the guardian's own console, supersedes it immediately.
 *
 * WHAT WITHDRAWAL STILL CANNOT REACH, stated whole rather than in the
 * comfortable half of it (review finding, PR #820):
 *
 *   A SAS URL ALREADY MINTED. This route hands out a 60-minute bearer
 *   credential, so an already-open tab keeps playing for up to an hour after
 *   the withdrawal commits. Closing that means short-lived SAS plus re-mint,
 *   or server-side proxying.
 *
 * A REQUEST ARRIVING IN THE SAME INSTANT IS NO LONGER A SECOND GAP. The
 * consent read used to be an ordinary pooled SELECT, so a withdrawal
 * committing between that read and the mint still yielded a fresh
 * credential. The route now checks and mints inside mintUnderPlaybackConsent
 * (below): one transaction whose consent reads hold every subject athlete's
 * guardian links FOR SHARE, the row withdrawMediaConsent takes FOR UPDATE
 * before it writes (writeMediaConsentUnderLock, guardianConsent.ts). A
 * withdrawal in flight is waited for and read as withdrawn; one that starts
 * after the check waits until the mint's transaction has ended. Film Study's
 * worker does the same before persisting a proposal (#1226).
 * playbackConsentRace.pg.test.ts proves both orders on real PostgreSQL.
 *
 * WHAT THIS DELIBERATELY DOES NOT REFUSE: A MISSING CONSENT ROW.
 *
 * That is the whole reason this is shaped as a scope check rather than as a
 * call to assertGuardianMediaConsent. Missing consent is not a rare edge on
 * this platform, it is THE DEFAULT STATE OF THE ROSTER. Two writers now put a
 * row this gate can see: POST /api/pilot/parent/consent (requireRole
 * ['parent']), the guardian's own console, and POST
 * /api/pilot/admin/athlete-consent (admin, organization_admin, coach), which
 * records a signature collected on paper. Both pass parentId to upsertWaiver;
 * currentConsentByGuardian filters `parent_id is not null`.
 *
 * WHAT IS STILL INVISIBLE HERE, and it is the majority of waiver rows.
 * The laptop seeder (scripts/seed-data.ts, retired 2026-10-03, OD-2026-10-03-002 section 10), which bulk-imported
 * athletes and guardian_links, wrote no waiver row at all; both intake writers (intake/domain-upsert,
 * intake/review-action) call upsertWaiver without parentId, so an admin
 * recording "photo and media -- signed" through app/admin/consent still lands
 * a row with parent_id NULL that this gate cannot see.
 *
 * So a roster-imported athlete still reads as "consent missing" by default.
 * What changed is that it is no longer UNFIXABLE without the guardian
 * personally signing in: staff can now record the paper on their behalf. The
 * decision below is unchanged by that -- absence still plays -- because
 * absence remains the ordinary state of a roster nobody has worked through
 * yet.
 *
 * Refusing on absence would have taken every coach's footage away on the day
 * it shipped -- and taken it from the athlete's own view and their guardian's
 * too, which inverts what consent is for. It protects the subject from
 * third-party use; it is not a lock the subject applies to themself.
 *
 * public_use_allowed is not consulted here for the opposite reason -- not
 * because it is unenforceable, but because this surface is precisely the use
 * it permits. The migration defines it as "true: may be used publicly (site,
 * social, print). false: internal/gym-only", so `false` ALLOWS an assigned
 * coach opening footage inside the platform. That flag's unenforced half lives
 * on the publication path, not on this one.
 *
 * FAILURE DIRECTION ON A FAULT: this deliberately does not catch. A database
 * error propagates to jsonError and becomes a 500, exactly as
 * waiverCompliance.ts argues for its own consent lookup -- degrading it would
 * mean "we could not find out whether a guardian consented, so proceed", which
 * is the one direction a consent read must never fail in. It is for that same
 * reason NOT one of the 42P01 degrade-to-safe cases in access.ts and
 * trainingHolds.ts: those degrade toward LESS access (no coverage, no hold);
 * degrading this one would grant more.
 *
 * The refusal is a specific 409 rather than this route's usual
 * hiddenNotFound(), and that does not break the 403-vs-404 discipline above:
 * it runs only AFTER assertActorCanAccessAthlete, so it reaches only someone
 * already entitled to know the video exists -- the ordering rule
 * videoScanReview.ts states for its own state refusals. 409 matches
 * GuardianConsentMissingError's existing mapping in http.ts: a precondition on
 * a different resource than the one addressed.
 */
/**
 * pilot.waivers.status was freeform text -- no CHECK constraint, and
 * /api/pilot/intake/domain-upsert stored `asString(body.payload.status,
 * 'signed')`, which accepted any string a caller sent. pilot_waivers_status_check
 * and requireWaiverStatus refuse those on write now, but rows written before
 * them, or on a database the migration has not reached, remain. waiverCompliance.ts
 * records a waiver stored as ' Signed ' as something that ACTUALLY HAPPENED,
 * not a hypothetical, and wallDisplay.ts normalises this same column with
 * exactly this expression before testing it.
 *
 * Without this, the two comparisons below are positive matches on a raw
 * string: ' Withdrawn ' or 'WITHDRAWN' matches neither filter, both come back
 * empty, and the route mints the SAS. A safeguarding gate that fails OPEN on
 * a leading space, sitting beside checkGuardianMediaConsent's own
 * `status !== 'signed'`, which fails closed on the same data.
 */
const CONSENT_STATUSES_THIS_GATE_UNDERSTANDS = new Set(['signed', 'withdrawn']);

export type CoverageRefusalKind = 'withdrawn' | 'excludes_video' | 'unreadable';

const COVERAGE_REFUSAL_KINDS: Record<string, CoverageRefusalKind> = {
  GUARDIAN_CONSENT_WITHDRAWN: 'withdrawn',
  GUARDIAN_CONSENT_EXCLUDES_VIDEO: 'excludes_video',
  GUARDIAN_CONSENT_UNREADABLE: 'unreadable',
  ADULT_OWN_CONSENT_WITHDRAWN: 'withdrawn',
  ADULT_OWN_CONSENT_EXCLUDES_VIDEO: 'excludes_video',
  ADULT_OWN_CONSENT_UNREADABLE: 'unreadable',
};

/**
 * Which of assertConsentCoversVideo's refusals this is, a guardian's or an
 * adult's own, or null for anything else (a fault, not a refusal). For the
 * callers that act on the kind and not on whose decision it was.
 */
export function coverageRefusalKind(error: unknown): CoverageRefusalKind | null {
  if (!(error instanceof ConflictError) || !error.code) return null;
  return COVERAGE_REFUSAL_KINDS[error.code] ?? null;
}

/*
 * THE ADULT'S OWN CONSENT GOVERNS THEIR PLAYBACK (OD-2026-10-08-015). At 18
 * guardian-era consent stops counting for anything new, and the adult
 * consents for themselves (athleteMediaConsent.ts). Once they have, their
 * own latest row decides playback by the rules a guardian's does here:
 *   - signed, covering video, recorded by their own login: plays, whatever
 *     the guardian-era rows say;
 *   - withdrawn: refused, as a guardian's withdrawal is;
 *   - signed photo-only: refused;
 *   - any other status: refused as unreadable.
 * A signed row their own login did not record cannot authorise: it is
 * ignored and the guardian-era reading below stands, as for an adult who has
 * made no decision. That, a minor and an unknown date of birth (read as a
 * minor, as everywhere) all keep today's reading, so publications already
 * made are untouched until the adult decides.
 *
 * Returns 'plays', the refusal to throw, or null for "not decided here".
 *
 * The refusals carry ADULT_OWN_CONSENT_* codes, not the guardian ones: the
 * decision is the adult's, and a caller that says "a guardian has withdrawn"
 * for it tells a coach something false. coverageRefusalKind above reads both
 * families for the callers that only need to know which kind of refusal.
 */
async function adultOwnDecision(
  organizationId: string,
  athleteId: string,
  client: QueryExecutor | undefined,
): Promise<'plays' | ConflictError | null> {
  const own = await readAdultOwnMediaConsent(organizationId, athleteId, client);
  if (own === null) return null;

  const status = normalizeWaiverStatusText(own.status);
  if (status === 'withdrawn') {
    return new ConflictError(
      'Blocked: this athlete, who is 18 or older, has withdrawn their own media consent. Video of them cannot be '
      + 'played back while that withdrawal stands; only their own new consent restores playback.',
      'ADULT_OWN_CONSENT_WITHDRAWN',
    );
  }
  if (status === 'signed' && !own.coversVideo) {
    return new ConflictError(
      'Blocked: this athlete, who is 18 or older, consented to photos only. Video of them cannot be played back '
      + 'until they consent to video themselves.',
      'ADULT_OWN_CONSENT_EXCLUDES_VIDEO',
    );
  }
  if (status === 'signed') return own.recordedByOwnLogin ? 'plays' : null;
  return new ConflictError(
    "Blocked: this athlete's own media consent is recorded with a status this platform cannot read. Video of them "
    + 'cannot be played back until that record is corrected.',
    'ADULT_OWN_CONSENT_UNREADABLE',
  );
}

export async function assertConsentCoversVideo(
  organizationId: string,
  athleteId: string,
  // Inside a transaction, the read holds the guardian links FOR SHARE until
  // it ends; see checkGuardianMediaConsent.
  client?: QueryExecutor,
): Promise<void> {
  const consent = await checkGuardianMediaConsent(organizationId, athleteId, ...(client ? [client] : []));

  // An adult's own decision, when they have made one, is the whole of it.
  // Read after the guardian read above, which took the consent-set lock when
  // there is a client, so the adult's own writer (exclusive) is ordered too.
  const own = await adultOwnDecision(organizationId, athleteId, client);
  if (own === 'plays') return;
  if (own !== null) throw own;

  // Withdrawal is checked first, and the two refusals stay separate rather
  // than being folded into one "not signed for video" test, because they are
  // different facts about a guardian and the reader has to act on them
  // differently: a photo-only guardian consented and drew a line, a withdrawn
  // guardian revoked. Merging them would hand an admin one message covering
  // two situations, one of which ("ask them to consent to video") is the wrong
  // thing to say to a parent who has already said no -- the same distinction
  // competitionSafetyGates.ts's travelWaiverRefusal draws for the same reason.
  //
  // A withdrawn row also carries covers_video=false (withdrawMediaConsent
  // writes it that way), so the ordering is not cosmetic in the one-guardian
  // case; the status==='signed' test below keeps the two populations disjoint
  // regardless, and the ordering decides which message a MIXED set of
  // guardians produces. Withdrawal wins because it is the stronger statement.
  const withdrawn = consent.perGuardian.filter(
    (guardian) => normalizeWaiverStatusText(guardian.status) === 'withdrawn',
  );

  if (withdrawn.length > 0) {
    throw new ConflictError(
      `Blocked: ${withdrawn.length} of this athlete's guardians has withdrawn media consent. `
      + 'Video of this athlete cannot be played back while a withdrawal stands. That is a decision '
      + 'on file, not missing paperwork -- only a newly signed consent from that guardian restores '
      + 'playback.',
      'GUARDIAN_CONSENT_WITHDRAWN',
    );
  }

  const videoExcluded = consent.perGuardian.filter(
    (guardian) => normalizeWaiverStatusText(guardian.status) === 'signed' && guardian.coversVideo === false,
  );

  if (videoExcluded.length > 0) {
    throw new ConflictError(
      `Blocked: ${videoExcluded.length} of this athlete's guardians signed a photo-only media consent `
      + 'that does not cover video. Video of this athlete cannot be played back until that guardian '
      + 'consents to video.',
      'GUARDIAN_CONSENT_EXCLUDES_VIDEO',
    );
  }

  /*
   * A ROW THAT EXISTS AND SAYS SOMETHING THIS GATE CANNOT READ.
   *
   * Absence still plays -- that is the blast-radius decision argued at length
   * above and it is unchanged. This is the different case: a guardian HAS a
   * current photo_media row and its status is a word this gate has no
   * reading of. wallDisplay.ts draws the same line on the same column, as an
   * allow-list and not a deny-list, "an unrecognised status is a refusal",
   * and for the same reason: you cannot conclude a guardian consented to
   * video from a word you do not understand, and guessing is the one
   * direction a consent read must never fail in.
   *
   * A NO-OP AGAINST EVERY CURRENT WRITER, and that is checkable rather than
   * hopeful: currentConsentByGuardian filters `parent_id is not null`, and
   * the only writers that set parent_id are grantMediaConsent ('signed') and
   * withdrawMediaConsent ('withdrawn'), both literals. The two intake writers
   * accept arbitrary strings but pass no parentId, so their rows are
   * invisible here.
   *
   * THE ADMIN-SIDE WRITER THIS ANTICIPATED HAS SINCE LANDED, and it did not
   * make this branch live: POST /api/pilot/admin/athlete-consent calls those
   * same two functions rather than writing a row itself, and deliberately took
   * no status parameter. The branch stays a no-op. It becomes load-bearing
   * only if a writer that passes BOTH parentId and a free-form status is ever
   * added -- which is why it is written now rather than after.
   */
  const unreadable = consent.perGuardian.filter(
    (guardian) =>
      guardian.status !== null && !CONSENT_STATUSES_THIS_GATE_UNDERSTANDS.has(normalizeWaiverStatusText(guardian.status)),
  );

  if (unreadable.length > 0) {
    throw new ConflictError(
      `Blocked: ${unreadable.length} of this athlete's guardians has a media consent recorded with a `
      + 'status this platform cannot read, so whether they consented to video cannot be determined. '
      + 'Video of this athlete cannot be played back until that record is corrected.',
      'GUARDIAN_CONSENT_UNREADABLE',
    );
  }

  /*
   * A PURGED GUARDIAN'S CHOICE, which checkGuardianMediaConsent returns in
   * `retained` until a remaining guardian grants video after the purge (owner
   * ruling, Jason 2026-10-05: "Keep the 'no' (Recommended)"). Same three
   * refusals and codes as a linked guardian's, after theirs so a live
   * guardian's message still comes first. Worded for who can lift it: that
   * guardian is gone, so it is a current guardian who has to consent -- or,
   * for an athlete who is 18 or older, the athlete: their own consent covering
   * video is decided above (adultOwnDecision) and plays before this loop is
   * reached, and at 18 a guardian's consent change is refused
   * (guardianAccess.ts refuseGuardianLinkToAdult). Wording only (CONSENTFIX-1
   * 16C-F7, OD-2026-10-08-015): one sentence true for both, since this loop
   * does not read the date of birth.
   */
  for (const former of consent.retained) {
    const status = normalizeWaiverStatusText(former.status);
    if (status === 'signed' && former.coversVideo !== false) continue;
    if (status === 'withdrawn') {
      throw new ConflictError(
        'Blocked: a former guardian of this athlete, whose account has since been deleted, withdrew media '
        + 'consent. Video of this athlete cannot be played back until a current guardian records a new consent '
        + 'that covers video; an athlete who is 18 or older records their own instead.',
        'GUARDIAN_CONSENT_WITHDRAWN',
      );
    }
    if (status === 'signed') {
      throw new ConflictError(
        'Blocked: a former guardian of this athlete, whose account has since been deleted, signed a photo-only '
        + 'media consent. Video of this athlete cannot be played back until a current guardian records a new consent '
        + 'that covers video; an athlete who is 18 or older records their own instead.',
        'GUARDIAN_CONSENT_EXCLUDES_VIDEO',
      );
    }
    throw new ConflictError(
      'Blocked: a former guardian of this athlete, whose account has since been deleted, has a media consent '
      + 'recorded with a status this platform cannot read. Video of this athlete cannot be played back until a '
      + 'current guardian records a new consent that covers video; an athlete who is 18 or older records their own '
      + 'instead.',
      'GUARDIAN_CONSENT_UNREADABLE',
    );
  }
}

/*
 * WHICH OF THESE ATHLETES' MEDIA CONSENT STANDS WITHDRAWN, for a screen that
 * would otherwise offer an act the gates refuse (CONSENTFIX-1 10E-F2: an
 * approved publication still read "Ready for you to publish" after a
 * withdrawal, because the takedown retracts only what is published,
 * publication.ts suppressUnderHeldLock). Read-only, no lock, no audit row:
 * nobody attempted anything.
 *
 * It asks assertConsentCoversVideo itself -- the check the publish route runs
 * -- and keeps the athletes it refuses as a withdrawal (coverageRefusalKind:
 * a linked guardian's, a deleted guardian's kept one, or an adult's own).
 * Other refusals (photo-only, unreadable) are not withdrawals and are not
 * reported here. A fault is not a refusal and is thrown, never read as
 * "not withdrawn". In small parallel batches, as blockedClipVideoIds does.
 */
export async function withdrawnConsentAthleteIds(
  organizationId: string,
  athleteIds: readonly string[],
): Promise<Set<string>> {
  const unique = Array.from(new Set(athleteIds));
  const withdrawn = new Set<string>();
  for (let i = 0; i < unique.length; i += WITHDRAWN_READ_BATCH) {
    await Promise.all(unique.slice(i, i + WITHDRAWN_READ_BATCH).map(async (athleteId) => {
      try {
        await assertConsentCoversVideo(organizationId, athleteId);
      } catch (error) {
        const kind = coverageRefusalKind(error);
        if (kind === null) throw error;
        if (kind === 'withdrawn') withdrawn.add(athleteId);
      }
    }));
  }
  return withdrawn;
}

const WITHDRAWN_READ_BATCH = 8;

/*
 * CHECK AND MINT AS ONE TRANSACTION. Every athlete the footage shows is
 * checked with assertConsentCoversVideo on one client, so each read holds
 * that athlete's guardian links FOR SHARE until the transaction ends, and
 * `mint` runs before it ends. withdrawMediaConsent takes FOR UPDATE on the
 * same rows before it records a withdrawal, so a withdrawal already in flight
 * is waited for and then read as withdrawn (mint never runs), and one that
 * starts after the check waits until the credential exists. A credential is
 * never minted after a withdrawal the check missed.
 *
 * ATHLETES ARE LOCKED IN ASCENDING athlete_id ORDER. A tagged clip holds
 * several athletes' guardian links at once, and two transactions taking two
 * athletes in opposite orders can deadlock (overwatch, 2026-10-05, after the
 * retention purge's guardian cascade was found to span athletes). The sort
 * is by UTF-16 code unit, which is Postgres's COLLATE "C" order, not the
 * column's default collation. Within one athlete checkGuardianMediaConsent
 * locks through guardianConsent.ts lockGuardianLinksForAthlete, ORDER BY
 * parent_id COLLATE "C", so the whole set is taken in the shared
 * (athlete_id, parent_id) order -- one of the two shapes that helper's comment
 * sanctions, the other being lockGuardianLinksForAthletes in one pass.
 *
 * No athletes (unattributed team footage) means no guardian to ask and no
 * row to lock, so the mint runs without opening a transaction.
 */
export async function mintUnderPlaybackConsent<T>(
  organizationId: string,
  athleteIds: readonly string[],
  mint: () => T | Promise<T>,
): Promise<T> {
  return writeUnderPlaybackConsent(organizationId, athleteIds, () => mint());
}

/*
 * THE SAME CONTRACT FOR A DATABASE WRITE. The release route and the
 * scan-review approve both set status='ready' -- the act that puts a minor's
 * footage into circulation -- and both used to check consent on the pool and
 * then write on the pool (audit, from #1286). A withdrawal landing between
 * the two committed, and the release still went through on a consent that
 * no longer stood. Here the write is handed THIS transaction's client, so it
 * runs while the guardian links are still held FOR SHARE and withdrawMediaConsent's
 * FOR UPDATE must wait for it. Unattributed footage names nobody, so the
 * write runs on the pool exactly as before: `client` is then null.
 */
export async function writeUnderPlaybackConsent<T>(
  organizationId: string,
  athleteIds: readonly string[],
  write: (client: QueryExecutor | null) => T | Promise<T>,
): Promise<T> {
  const subjects = [...new Set(athleteIds)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (subjects.length === 0) {
    return write(null);
  }
  return withTransaction(async (client) => {
    // Every athlete's consent-set lock before any athlete's link rows
    // (guardianConsent.ts's order). Taken per athlete inside the loop, a mint
    // would hold A's rows while waiting on B's set behind a link insert.
    await lockConsentSets(client, organizationId, subjects, 'shared');
    for (const athleteId of subjects) {
      await assertConsentCoversVideo(organizationId, athleteId, client);
    }
    return write(client);
  });
}
