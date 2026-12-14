import { getStaffDisplayName } from './achievements';
import { query } from './db';
import { ConflictError, ForbiddenError, PilotError, ValidationError } from './errors';
import { listSkillRatingsWentBack, raterRoleWord, type SkillRatingWentBack } from './skillRatingWentBack';

/*
  A COACH MARKS A "LOWER THAN AN EARLIER RATING" PAIR REVIEWED (lane SKREG-2,
  PR SKREG-2b, CAP-F-009; plan docs/current/SKREG2_PLAN.md section 5;
  OVERWATCH: GO on #2516). The table, its guard and its cascades are SKREG-2a's
  (pilot.skill_rating_pair_reviews).

  A MARK IS A COACH'S OWN DATED WORDS, NOTHING MORE. It never writes, updates
  or deletes a rating; never changes what counts as "went back" (that is
  skillRatingWentBack.ts's rule, read here, never restated); computes nothing:
  no score, count, badge, flag or AI. A changed mind is a new mark; nothing is
  edited or deleted (036a D1; the table's guard refuses it too).

  WHICH PAIRS. A mark is written only for a pair listSkillRatingsWentBack
  returns for this athlete when the request is checked (409 otherwise), and
  marks are read only for the pairs it returns now. When a newer rating
  replaces a pair, its marks stay stored and are not shown with the new pair.
  A newer rating saved between that check and the insert is not locked out
  (that would need a lock recordSkillRatings also takes): the mark is then
  stored on the replaced pair and not shown, as if it had come a moment
  earlier. No rating is touched either way.

  AUTHORIZATION IS THE CALLER'S, as for listSkillRatingsWentBack: the route
  has already run requireRole(coach, organization_admin, admin) and
  assertActorCanAccessAthlete for this athlete, in the principal's own
  organization. The writer's role is the session's membership role, unchanged:
  the table's guard requires an active membership here in exactly that role,
  on a live account. Athletes and families have no reader of this table.

  WHO REVIEWED, as SKREG-1 says who rated: "you" for the signed-in account; a
  staff name only for an account with an ACTIVE membership here now (checked
  in the SQL below), read through getStaffDisplayName; anyone else -- a coach
  who has left, a deleted account (the row keeps its role) -- is a role word.
  No account id leaves this module.
*/

export const SKILL_RATING_REVIEW_NOTE_MAX = 500;

export interface SkillRatingPairReview {
  /** "you", a staff name, or a role word; never an account id. */
  reviewed_by: string;
  reviewed_by_you: boolean;
  /** ISO timestamp, stamped by the database. */
  reviewed_at: string;
  /** '' when the coach wrote none. */
  note: string;
}

export type ReviewedSkillRatingPair = SkillRatingWentBack & { reviews: SkillRatingPairReview[] };

interface ReviewRow {
  earlier_assessment_id: string;
  newer_assessment_id: string;
  note: string;
  reviewed_by_account_id: string | null;
  reviewed_by_role: string;
  reviewed_at: Date | string;
  reviewer_active_here: boolean;
}

const pairKey = (earlier: string, newer: string) => `${earlier}/${newer}`;

const REVIEWS_SQL = `
  select r.earlier_assessment_id::text as earlier_assessment_id, r.newer_assessment_id::text as newer_assessment_id,
         r.note, r.reviewed_by_account_id, r.reviewed_by_role, r.reviewed_at,
         exists (
           select 1 from pilot.organization_memberships om
           where om.organization_id = r.organization_id
             and om.account_id = r.reviewed_by_account_id
             and om.active_flag
         ) as reviewer_active_here
  from pilot.skill_rating_pair_reviews r
  where r.organization_id = $1
    and r.athlete_id = $2
    and (r.earlier_assessment_id, r.newer_assessment_id) in (
      select p.earlier, p.newer from unnest($3::uuid[], $4::uuid[]) as p(earlier, newer)
    )
  order by r.reviewed_at desc, r.review_id desc`;

/**
 * The marks on each of `pairs` (as listSkillRatingsWentBack returned them for
 * this athlete), newest first, in `organizationId`, the caller's own.
 * `viewerAccountId` is used only to say "you".
 */
export async function listSkillRatingPairReviews(
  organizationId: string,
  athleteId: string,
  pairs: readonly SkillRatingWentBack[],
  viewerAccountId: string,
): Promise<ReviewedSkillRatingPair[]> {
  if (pairs.length === 0) return [];
  const rows = await query<ReviewRow>(REVIEWS_SQL, [
    organizationId,
    athleteId,
    pairs.map((pair) => pair.earlier.assessment_id),
    pairs.map((pair) => pair.newer.assessment_id),
  ]);

  const names = new Map<string, string | null>();
  for (const row of rows) {
    const account = row.reviewed_by_account_id;
    if (account === null || account === viewerAccountId || !row.reviewer_active_here || names.has(account)) continue;
    names.set(account, await getStaffDisplayName(organizationId, account));
  }

  const byPair = new Map<string, SkillRatingPairReview[]>();
  for (const row of rows) {
    const account = row.reviewed_by_account_id;
    const you = account !== null && account === viewerAccountId;
    // Only active-here reviewers were looked up above, so an absent entry is a role word.
    const name = account === null ? null : names.get(account) ?? null;
    const key = pairKey(row.earlier_assessment_id, row.newer_assessment_id);
    const list = byPair.get(key) ?? [];
    list.push({
      reviewed_by: you ? 'you' : name ?? raterRoleWord(row.reviewed_by_role),
      reviewed_by_you: you,
      reviewed_at: new Date(row.reviewed_at).toISOString(),
      note: row.note,
    });
    byPair.set(key, list);
  }

  return pairs.map((pair) => ({
    ...pair,
    reviews: byPair.get(pairKey(pair.earlier.assessment_id, pair.newer.assessment_id)) ?? [],
  }));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid = (message: string) => new ValidationError(message, 'SKILL_RATING_REVIEW_INVALID');
const notShown = () => new ConflictError(
  'This pair is no longer shown as lower than an earlier rating. Reload to see the current list.',
  'SKILL_RATING_REVIEW_PAIR_NOT_SHOWN',
);

function ratingId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw invalid(`${label} must be a rating id.`);
  return value.toLowerCase();
}

function noteFrom(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw invalid('The note must be text.');
  const note = value.trim();
  if (note.length > SKILL_RATING_REVIEW_NOTE_MAX) {
    throw invalid(`The note must be ${SKILL_RATING_REVIEW_NOTE_MAX} characters or fewer.`);
  }
  return note;
}

/** The database's refusals a write can still meet after the checks here, as the caller should read them. */
function refusal(error: unknown): unknown {
  // The table is not there: the migration has not been applied in this environment.
  if ((error as { code?: unknown })?.code === '42P01') {
    return new PilotError(503, 'Reviews cannot be saved here yet. Try again later.', 'SKILL_RATING_REVIEWS_UNAVAILABLE');
  }
  const constraint = (error as { constraint?: unknown })?.constraint;
  // A rating deleted or the athlete removed since the check below: the same answer as a pair not shown.
  if (
    constraint === 'pilot_skill_rating_pair_reviews_pair_of_athlete'
    || constraint === 'pilot_skill_rating_pair_reviews_earlier_fk'
    || constraint === 'pilot_skill_rating_pair_reviews_newer_fk'
  ) return notShown();
  if (constraint === 'pilot_skill_rating_pair_reviews_writer_of_gym' || constraint === 'pilot_skill_rating_pair_reviews_role_check') {
    return new ForbiddenError(
      'Only staff with an active seat in this gym may mark a rating reviewed.',
      'SKILL_RATING_REVIEW_WRITER',
    );
  }
  return error;
}

/**
 * Records one mark, in the writer's own name and membership role, on one pair
 * that SKREG-1's rule shows for this athlete now. Inserts one row; changes no
 * rating.
 */
export async function recordSkillRatingPairReview(
  writer: { organizationId: string; accountId: string; role: string },
  input: { athleteId: string; earlierAssessmentId: unknown; newerAssessmentId: unknown; note: unknown },
): Promise<void> {
  const earlier = ratingId(input.earlierAssessmentId, 'earlier_assessment_id');
  const newer = ratingId(input.newerAssessmentId, 'newer_assessment_id');
  const note = noteFrom(input.note);

  const shown = await listSkillRatingsWentBack(writer.organizationId, input.athleteId, writer.accountId);
  if (!shown.some((pair) => pair.earlier.assessment_id === earlier && pair.newer.assessment_id === newer)) {
    throw notShown();
  }

  await query(
    `insert into pilot.skill_rating_pair_reviews
       (organization_id, athlete_id, earlier_assessment_id, newer_assessment_id, note,
        reviewed_by_account_id, reviewed_by_role)
     values ($1, $2, $3::uuid, $4::uuid, $5, $6, $7)`,
    [writer.organizationId, input.athleteId, earlier, newer, note, writer.accountId, writer.role],
  ).catch((error: unknown) => { throw refusal(error); });
}
