import { getStaffDisplayName } from './achievements';
import {
  PROTOCOL_VERSION,
  SKILL_RATING_LEVELS,
  SKILL_RATING_SCALE,
  skillRubricProtocolId,
} from './assessmentResults';
import { query } from './db';
import { SKILL_FAMILY_IDS, SKILL_FAMILY_NAMES, type SkillFamilyId } from './skillFamilies';

/*
  A SKILL RATING LOWER THAN AN EARLIER ONE (lane SKREG-1, CAP-F-009; plan
  docs/current/SKREG1_PLAN.md, OVERWATCH: GO on PR #2502).

  INFORMATION FOR THE COACH, NOT A VERDICT. A lower newer rating can be a hard
  day, a different standard or a real change; the coach judges which. Nothing
  here is an alert, a score, a count or a flag, and nothing is computed beyond
  comparing two levels a coach entered. No AI.

  THE RULE. For one athlete and one skill family, take the NEWEST rating N
  (administered_on, then created_at, then assessment_id). It is shown when
    (a) the rating just before it, whoever entered it, has a higher level; and
    (b) N's rater's own previous rating of that family has a higher level,
        when that is a different row from (a).
  Only N is compared, so a level a later rating brought back up shows nothing.
  Equal levels are not lower. A family with one rating shows nothing.

  SOURCE. Only the coach-entered skill-rating rows recordSkillRatings writes
  (assessmentResults.ts): the twelve ppbf-skill-rating-* protocols at
  PROTOCOL_VERSION, on the one scale SKILL_RATING_SCALE (a rating on another
  scale is never compared with this one), administered_on set, for ONE athlete
  who is live in the caller's organization.

  AUTHORIZATION IS THE CALLER'S, as for listAthleteAssessmentHistory: the route
  has already run requireRole and assertActorCanAccessAthlete for this athlete.

  READ ONLY. No rating is written, updated or deleted here.

  WHO RATED. "you" for the signed-in account. Otherwise a name, only for a
  rater who holds an ACTIVE membership in the caller's organization now
  (checked in the SQL below), read through getStaffDisplayName in that
  organization (which never names a deleted account). Anyone else -- a coach
  who has left, a rater from another organization, a deleted account, an
  account with no membership row -- is a role word. The active-membership
  check is this module's own: getStaffDisplayName alone still names an account
  whose HOME organization is this one after its membership lapsed (memberName,
  achievements.ts). No account id leaves this module.
*/

export type WentBackComparison = 'rating_before' | 'same_rater_before';

export interface WentBackRating {
  assessment_id: string;
  level: number;
  label: string;
  administered_on: string;
  rated_by: string;
  rated_by_you: boolean;
}

export interface SkillRatingWentBack {
  skill_family_id: SkillFamilyId;
  skill_family_name: string;
  compared_with: WentBackComparison;
  earlier: WentBackRating;
  newer: WentBackRating;
}

/** One stored rating, with its place in that family's order: rank 1 is the newest. */
export interface RankedSkillRating {
  assessment_id: string;
  skill_family_id: SkillFamilyId;
  rank: number;
  level: number;
  administered_on: string;
  assessor_account_id: string | null;
  assessor_role: string | null;
  /** The rater holds an active membership in the caller's organization now; only then may they be named. */
  rater_active_here: boolean;
}

export interface WentBackPair {
  skill_family_id: SkillFamilyId;
  compared_with: WentBackComparison;
  earlier: RankedSkillRating;
  newer: RankedSkillRating;
}

function isLevel(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 5;
}

/** The rule above, over rows already ranked within their family. Pure. */
export function findSkillRatingsWentBack(rows: readonly RankedSkillRating[]): WentBackPair[] {
  const pairs: WentBackPair[] = [];
  for (const familyId of SKILL_FAMILY_IDS) {
    const family = rows
      .filter((row) => row.skill_family_id === familyId)
      .sort((a, b) => a.rank - b.rank);
    const [newer, before] = family;
    // A level that is not 1-5 is never compared, and never skipped over:
    // the next row down is not "the rating before" this one.
    if (!newer || !before || !isLevel(newer.level)) continue;

    if (isLevel(before.level) && before.level > newer.level) {
      pairs.push({ skill_family_id: familyId, compared_with: 'rating_before', earlier: before, newer });
    }

    if (newer.assessor_account_id === null) continue;
    const sameRaterBefore = family
      .slice(1)
      .find((row) => row.assessor_account_id === newer.assessor_account_id);
    if (
      sameRaterBefore
      && sameRaterBefore.assessment_id !== before.assessment_id
      && isLevel(sameRaterBefore.level)
      && sameRaterBefore.level > newer.level
    ) {
      pairs.push({ skill_family_id: familyId, compared_with: 'same_rater_before', earlier: sameRaterBefore, newer });
    }
  }
  return pairs;
}

/** Said of a rater who cannot be named. PROPOSED wording. */
export function raterRoleWord(role: string | null): string {
  if (role === 'coach') return 'a coach';
  if (role === 'organization_admin' || role === 'admin') return 'an organization admin';
  return 'a staff member';
}

const FAMILY_BY_PROTOCOL = new Map<string, SkillFamilyId>(
  SKILL_FAMILY_IDS.map((familyId) => [skillRubricProtocolId(familyId), familyId]),
);

interface StoredRow {
  assessment_id: string;
  protocol_id: string;
  family_rank: string | number;
  level: string | null;
  administered_on: string;
  assessor_account_id: string | null;
  assessor_role: string | null;
  rater_active_here: boolean;
}

/*
  Each family's rows, ranked newest first in SQL (where created_at keeps its
  full precision), cut to what the rule can look at: the two newest, and the
  newest rater's own previous rating however far back it is.
*/
const RANKED_RATINGS_SQL = `
  with ranked as (
    select a.assessment_id::text as assessment_id, a.protocol_id, a.result->>'level' as level,
           a.administered_on::text as administered_on, a.assessor_account_id, a.assessor_role,
           exists (
             select 1 from pilot.organization_memberships om
             where om.organization_id = a.organization_id
               and om.account_id = a.assessor_account_id
               and om.active_flag
           ) as rater_active_here,
           row_number() over (
             partition by a.protocol_id
             order by a.administered_on desc, a.created_at desc, a.assessment_id::text desc
           ) as family_rank
    from pilot.assessments a
    join pilot.athletes ath
      on ath.organization_id = a.organization_id and ath.athlete_id = a.athlete_id
    where a.organization_id = $1
      and a.athlete_id = $2
      and ath.deleted_at is null
      and a.administered_on is not null
      and a.assessment_type = 'skill_rubric'
      and a.protocol_id = any($3::text[])
      and a.protocol_version = $4
      and a.result->>'scale' = $5
  ),
  newest as (
    select protocol_id, assessor_account_id from ranked where family_rank = 1
  ),
  same_rater_before as (
    select distinct on (r.protocol_id) r.protocol_id, r.family_rank
    from ranked r
    join newest n on n.protocol_id = r.protocol_id and n.assessor_account_id = r.assessor_account_id
    where r.family_rank > 1
    order by r.protocol_id, r.family_rank
  )
  select r.assessment_id, r.protocol_id, r.family_rank, r.level, r.administered_on, r.assessor_account_id,
         r.assessor_role, r.rater_active_here
  from ranked r
  where r.family_rank <= 2
     or exists (select 1 from same_rater_before s where s.protocol_id = r.protocol_id and s.family_rank = r.family_rank)
  order by r.protocol_id, r.family_rank`;

function toRanked(row: StoredRow): RankedSkillRating | null {
  const familyId = FAMILY_BY_PROTOCOL.get(row.protocol_id);
  if (!familyId) return null;
  return {
    assessment_id: row.assessment_id,
    skill_family_id: familyId,
    rank: Number(row.family_rank),
    level: row.level === null || row.level === '' ? Number.NaN : Number(row.level),
    administered_on: row.administered_on,
    assessor_account_id: row.assessor_account_id,
    assessor_role: row.assessor_role,
    rater_active_here: row.rater_active_here === true,
  };
}

/**
 * ONE athlete's skill ratings whose newest is lower than an earlier one, by
 * the rule above. `viewerAccountId` is the signed-in account, used only to say
 * "you"; names are read in `organizationId`, the caller's own.
 */
export async function listSkillRatingsWentBack(
  organizationId: string,
  athleteId: string,
  viewerAccountId: string,
): Promise<SkillRatingWentBack[]> {
  const rows = await query<StoredRow>(RANKED_RATINGS_SQL, [
    organizationId,
    athleteId,
    SKILL_FAMILY_IDS.map(skillRubricProtocolId),
    PROTOCOL_VERSION,
    SKILL_RATING_SCALE,
  ]);
  const pairs = findSkillRatingsWentBack(
    rows.map(toRanked).filter((row): row is RankedSkillRating => row !== null),
  );
  if (pairs.length === 0) return [];

  const names = new Map<string, string | null>();
  for (const pair of pairs) {
    for (const rating of [pair.earlier, pair.newer]) {
      const account = rating.assessor_account_id;
      if (account === null || account === viewerAccountId || !rating.rater_active_here || names.has(account)) continue;
      names.set(account, await getStaffDisplayName(organizationId, account));
    }
  }

  const present = (rating: RankedSkillRating): WentBackRating => {
    const account = rating.assessor_account_id;
    const you = account !== null && account === viewerAccountId;
    // Only active-here raters were looked up above, so an absent entry is a role word.
    const name = account === null ? null : names.get(account) ?? null;
    return {
      assessment_id: rating.assessment_id,
      level: rating.level,
      label: SKILL_RATING_LEVELS[rating.level - 1].label,
      administered_on: rating.administered_on,
      rated_by: you ? 'you' : name ?? raterRoleWord(rating.assessor_role),
      rated_by_you: you,
    };
  };

  return pairs.map((pair) => ({
    skill_family_id: pair.skill_family_id,
    skill_family_name: SKILL_FAMILY_NAMES[pair.skill_family_id],
    compared_with: pair.compared_with,
    earlier: present(pair.earlier),
    newer: present(pair.newer),
  }));
}
