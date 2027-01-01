import { randomUUID } from 'node:crypto';

import {
  countCompletedSessions,
  getCoachDisplayName,
  listMilestoneAwards,
} from './achievements';
import { earnedMilestoneKeys, isMilestoneKey } from '@/src/shared/achievementPaths';
import { bareTypedStaffName } from '@/src/shared/coachDisplayName';
import { query, queryOne } from './db';
import { accountNotDeletedSql } from './deletedAthletes';
import { ConflictError, ValidationError } from './errors';
import { storedStaffNameSql } from './staffDisplayNameRead';

// The 1% Club (register module 127). Owner design, verbatim: "1,2,3 with the
// majority of coach and admin on the list vote to confirm".
//
// Three real nomination paths (NominationSource), one confirmation
// mechanism: a strict majority of the organization's currently-active
// coaches and admins have to vote yes. Nothing here computes a worthiness
// number. There is no leaderboard read anywhere in this module -- every
// query here takes one nomination or one athlete, never orders athletes
// against each other.
//
// Owner decisions (2026-08-16), all expressed as the same 30-day window
// rather than as two separate invented constants:
//   * An open nomination that never reaches majority auto-expires after
//     NOMINATION_WINDOW_DAYS. The row stays (status = 'expired'); nothing is
//     deleted.
//   * The same athlete can be nominated again NOMINATION_WINDOW_DAYS after a
//     withdrawn or expired nomination of theirs closed.
//   * Confirmed membership is permanent. Nothing in this module ever moves a
//     nomination's status away from 'confirmed'.

export const NOMINATION_WINDOW_DAYS = 30;

export const ELIGIBLE_VOTER_ROLES = ['coach', 'organization_admin', 'admin'] as const;
export type EligibleVoterRole = (typeof ELIGIBLE_VOTER_ROLES)[number];

export function isEligibleVoterRole(role: unknown): role is EligibleVoterRole {
  return typeof role === 'string' && (ELIGIBLE_VOTER_ROLES as readonly string[]).includes(role);
}

export const NOMINATION_SOURCES = ['coach_nomination', 'milestone_surfaced', 'self_peer_nomination'] as const;
export type NominationSource = (typeof NOMINATION_SOURCES)[number];

export const NOMINATION_STATUSES = ['open', 'confirmed', 'withdrawn', 'expired'] as const;
export type NominationStatus = (typeof NOMINATION_STATUSES)[number];

export interface NominationRow {
  organization_id: string;
  nomination_id: string;
  athlete_id: string;
  athlete_name?: string;
  source: NominationSource;
  nominated_by_account_id: string;
  nominated_by_role: string;
  nominated_by_display_name: string;
  nominator_note: string;
  milestone_key: string | null;
  status: NominationStatus;
  withdrawal_reason: string | null;
  expires_at: string;
  decided_at: string | null;
  created_at: string;
}

export interface VoteRow {
  organization_id: string;
  nomination_id: string;
  voter_account_id: string;
  voter_role: string;
  voter_display_name: string;
  vote: 'yes' | 'no';
  voted_at: string;
}

export interface VoteTally {
  eligible_count: number;
  yes_count: number;
  no_count: number;
  majority_reached: boolean;
}

/**
 * THE STORED NAME COPY IS NOT READ BACK FOR A DELETED PERSON (account-small-
 * bugs finding N7; OD-2026-10-06-025 r2 and deletion scope B). The nominator's
 * and voter's display names are frozen into the row at write time (see
 * resolveActorDisplayName), so a person deleted since kept being named from
 * the copy. On read, when the account carries the deletion mark -- its own
 * deleted_at, or the mark on the athlete row behind it (accountNotDeletedSql,
 * the same predicate the write-time read uses) -- the row shows the phrase
 * resolveActorDisplayName already uses for a record with no name, chosen by
 * the role stored beside the copy. The copy itself is not touched: nothing
 * is deleted, and the frozen name is still there for the deletion's own
 * records.
 */
function actorDisplayNameSql(row: string, accountColumn: string, roleColumn: string, nameColumn: string): string {
  return `case when ${accountNotDeletedSql(row, accountColumn)} then ${row}.${nameColumn}
    when ${row}.${roleColumn} = 'athlete' then 'An athlete'
    when ${row}.${roleColumn} = 'coach' then 'Your coach'
    else 'An administrator' end as ${nameColumn}`;
}

const NOMINATION_FIELDS = `n.organization_id, n.nomination_id, n.athlete_id, a.full_name as athlete_name,
  n.source, n.nominated_by_account_id, n.nominated_by_role,
  ${actorDisplayNameSql('n', 'nominated_by_account_id', 'nominated_by_role', 'nominated_by_display_name')},
  n.nominator_note, n.milestone_key, n.status, n.withdrawal_reason,
  n.expires_at::text, n.decided_at::text, n.created_at::text`;

const NOMINATION_FROM = `pilot.one_percent_nominations n
   join pilot.athletes a on a.organization_id = n.organization_id and a.athlete_id = n.athlete_id`;

/**
 * Every account that counts toward a majority right now: active coaches and
 * admins in this organization, by their membership here (their login's home
 * gym may be another one). Computed live rather than cached, so a coach
 * who leaves stops counting immediately and a new hire counts the moment
 * their account is active -- there is no roster to keep in sync separately.
 */
export async function countEligibleVoters(organizationId: string): Promise<number> {
  const row = await queryOne<{ eligible: string }>(
    `select count(*)::text as eligible
     from pilot.accounts a
     join pilot.organization_memberships om
       on om.account_id = a.account_id and om.organization_id = $1 and om.active_flag = true
     where a.active_flag = true
       and om.role = any($2::text[])`,
    [organizationId, [...ELIGIBLE_VOTER_ROLES]],
  );
  return Number(row?.eligible ?? 0);
}

/**
 * A human-readable name for whoever acted (nominated or voted), resolved
 * server-side from who is actually signed in -- never accepted from the
 * client. Coaches reuse the platform's existing coach-name derivation;
 * an athlete acting on their own or a peer's behalf is named from their own
 * athlete record, which is the identity that already exists for them.
 */
export async function resolveActorDisplayName(input: {
  organizationId: string;
  accountId: string;
  role: string;
  selfAthleteId?: string | null;
}): Promise<string> {
  if (input.role === 'coach') {
    return getCoachDisplayName(input.organizationId, input.accountId);
  }

  // Scope B: the two reads below take the deletion mark (deleted_at on the
  // athlete row; accountNotDeletedSql for a login, as the portrait review
  // queue does) and fall to the phrase they already used for a record with
  // no name. The coach arm above reads through getCoachDisplayName, whose
  // deletion check belongs to that module. The name this returns is frozen
  // into the nomination or vote row at write time; what a later read shows
  // of a person deleted since is that row's business, not this function's.
  if (input.role === 'athlete' && input.selfAthleteId) {
    const athlete = await queryOne<{ full_name: string }>(
      `select full_name from pilot.athletes
       where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
      [input.organizationId, input.selfAthleteId],
    );
    return athlete?.full_name?.trim() || 'An athlete';
  }

  const account = await queryOne<{ staff_display_name: string | null }>(
    `select ${storedStaffNameSql('$1', 'a.account_id')} as staff_display_name from pilot.accounts a
     where a.account_id = $2 and ${accountNotDeletedSql('a')}
       and (a.organization_id = $1
            or exists (select 1 from pilot.organization_memberships om
                        where om.account_id = a.account_id and om.organization_id = $1 and om.active_flag))`,
    [input.organizationId, input.accountId],
  );
  // The name the gym typed (Q1 part B), without a title typed into it, or the
  // phrase. Never the login: this name is frozen into the nomination or vote
  // (A-016; OD-2026-10-06-025), so the login is not read here at all.
  const typed = bareTypedStaffName(account?.staff_display_name, input.accountId);
  return typed ? `Admin ${typed}` : 'An administrator';
}

/**
 * Closes any nomination whose 30-day window ran out without reaching
 * majority. Lazy rather than a scheduled job: called at the top of every
 * read/write in this module, so an 'open' row is never stale by the time
 * anything checks it. Expired rows are kept, per the "nothing is deleted"
 * rule -- only their status changes.
 */
async function expireStaleOpenNominations(organizationId: string): Promise<void> {
  await query(
    `update pilot.one_percent_nominations
     set status = 'expired', decided_at = now(), updated_at = now()
     where organization_id = $1 and status = 'open' and expires_at < now()`,
    [organizationId],
  );
}

/**
 * Verifies a claimed milestone against the athlete's actual, already-earned
 * awards -- never trusts the caller's say-so. Returns the key only if it is
 * real, so a 'milestone_surfaced' nomination is always backed by something
 * that genuinely happened.
 */
async function verifyEarnedMilestone(
  organizationId: string,
  athleteId: string,
  milestoneKey: string,
): Promise<string | null> {
  if (!isMilestoneKey(milestoneKey)) return null;
  const [awards, completedSessions] = await Promise.all([
    listMilestoneAwards(organizationId, athleteId),
    countCompletedSessions(organizationId, athleteId),
  ]);
  const earned = earnedMilestoneKeys({
    completedSessions,
    awardedKeys: awards.map((award) => award.milestone_key),
  });
  return earned.includes(milestoneKey) ? milestoneKey : null;
}

export async function listNominations(
  organizationId: string,
  includeClosed = true,
): Promise<NominationRow[]> {
  await expireStaleOpenNominations(organizationId);
  return query<NominationRow>(
    `select ${NOMINATION_FIELDS} from ${NOMINATION_FROM}
     where n.organization_id = $1 and ($2 or n.status = 'open')
       -- Scope B: a deleted athlete's nominations are marked deleted with them.
       and a.deleted_at is null
     order by n.status = 'open' desc, n.created_at desc`,
    [organizationId, includeClosed],
  );
}

export async function getNomination(organizationId: string, nominationId: string): Promise<NominationRow | null> {
  await expireStaleOpenNominations(organizationId);
  return queryOne<NominationRow>(
    `select ${NOMINATION_FIELDS} from ${NOMINATION_FROM}
     where n.organization_id = $1 and n.nomination_id = $2
       and a.deleted_at is null`,
    [organizationId, nominationId],
  );
}

/**
 * Creates a real nomination from any of the three paths. `source` is never
 * taken from the caller: a milestone claim is verified against the
 * athlete's actual record before it is trusted, and otherwise the source
 * follows from the nominator's own role.
 */
export async function createNomination(input: {
  organizationId: string;
  athleteId: string;
  nominatorAccountId: string;
  nominatorRole: string;
  nominatorAthleteId?: string | null;
  note?: string;
  claimedMilestoneKey?: string | null;
}): Promise<NominationRow | null> {
  const athlete = await queryOne<{ athlete_id: string }>(
    // deleted_at: a deleted athlete cannot be nominated. The staff path is
    // already refused at the access guard; a peer nomination reached here on
    // the id alone. Every list in this module already drops them.
    `select athlete_id from pilot.athletes
     where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [input.organizationId, input.athleteId],
  );
  if (!athlete) return null;

  await expireStaleOpenNominations(input.organizationId);

  const history = await query<{ status: NominationStatus; decided_at: string | null }>(
    `select status, decided_at::text from pilot.one_percent_nominations
     where organization_id = $1 and athlete_id = $2
     order by created_at desc`,
    [input.organizationId, input.athleteId],
  );

  if (history.some((row) => row.status === 'confirmed')) {
    throw new ConflictError('This athlete is already a 1% Club member.');
  }
  if (history.some((row) => row.status === 'open')) {
    throw new ConflictError('This athlete already has an open 1% Club nomination.');
  }

  const mostRecentClosed = history.find((row) => row.status === 'withdrawn' || row.status === 'expired');
  if (mostRecentClosed?.decided_at) {
    const closedAt = new Date(mostRecentClosed.decided_at).getTime();
    const cooldownEndsAt = closedAt + NOMINATION_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    if (Date.now() < cooldownEndsAt) {
      const daysLeft = Math.ceil((cooldownEndsAt - Date.now()) / (24 * 60 * 60 * 1000));
      throw new ConflictError(
        `This athlete's last nomination closed recently. Re-nomination opens in ${daysLeft} day${daysLeft === 1 ? '' : 's'}.`,
      );
    }
  }

  let source: NominationSource = input.nominatorRole === 'athlete' ? 'self_peer_nomination' : 'coach_nomination';
  let milestoneKey: string | null = null;
  if (input.claimedMilestoneKey) {
    milestoneKey = await verifyEarnedMilestone(input.organizationId, input.athleteId, input.claimedMilestoneKey);
    if (milestoneKey) source = 'milestone_surfaced';
  }

  const displayName = await resolveActorDisplayName({
    organizationId: input.organizationId,
    accountId: input.nominatorAccountId,
    role: input.nominatorRole,
    selfAthleteId: input.nominatorAthleteId,
  });

  const nominationId = randomUUID();
  await queryOne(
    `insert into pilot.one_percent_nominations (
       organization_id, nomination_id, athlete_id, source,
       nominated_by_account_id, nominated_by_role, nominated_by_display_name,
       nominator_note, milestone_key, expires_at
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + ($10 || ' days')::interval)
     returning nomination_id`,
    [
      input.organizationId,
      nominationId,
      input.athleteId,
      source,
      input.nominatorAccountId,
      input.nominatorRole,
      displayName,
      input.note ?? '',
      milestoneKey,
      NOMINATION_WINDOW_DAYS,
    ],
  );

  return getNomination(input.organizationId, nominationId);
}

/**
 * Casts one vote and recomputes the tally against the CURRENT eligible-voter
 * count. Confirms the nomination the moment yes-votes form a strict
 * majority of everyone eligible right now -- not a majority of votes cast,
 * per the owner's design ("majority of coach and admin ON THE LIST").
 *
 * A second vote from the same account is a no-op if it repeats their first
 * choice, and refused if it tries to change it: the ledger is immutable
 * once cast, which is what "auditable" means here.
 */
export async function castVote(input: {
  organizationId: string;
  nominationId: string;
  voterAccountId: string;
  voterRole: string;
  vote: 'yes' | 'no';
}): Promise<{ nomination: NominationRow; tally: VoteTally } | null> {
  await expireStaleOpenNominations(input.organizationId);

  const nomination = await getNomination(input.organizationId, input.nominationId);
  if (!nomination) return null;

  if (nomination.status !== 'open') {
    throw new ConflictError('This nomination is not open for voting.');
  }

  const existingVote = await queryOne<{ vote: 'yes' | 'no' }>(
    `select vote from pilot.one_percent_votes
     where organization_id = $1 and nomination_id = $2 and voter_account_id = $3`,
    [input.organizationId, input.nominationId, input.voterAccountId],
  );

  if (existingVote && existingVote.vote !== input.vote) {
    throw new ConflictError('You already voted on this nomination, and a vote cannot be changed.');
  }

  if (!existingVote) {
    const displayName = await resolveActorDisplayName({
      organizationId: input.organizationId,
      accountId: input.voterAccountId,
      role: input.voterRole,
    });
    await queryOne(
      `insert into pilot.one_percent_votes
         (organization_id, nomination_id, voter_account_id, voter_role, voter_display_name, vote)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (organization_id, nomination_id, voter_account_id) do nothing
       returning voter_account_id`,
      [input.organizationId, input.nominationId, input.voterAccountId, input.voterRole, displayName, input.vote],
    );
  }

  const tally = await getTally(input.organizationId, input.nominationId);

  if (tally.majority_reached) {
    await queryOne(
      `update pilot.one_percent_nominations
       set status = 'confirmed', decided_at = now(), updated_at = now()
       where organization_id = $1 and nomination_id = $2 and status = 'open'
       returning nomination_id`,
      [input.organizationId, input.nominationId],
    );
  }

  const refreshed = await getNomination(input.organizationId, input.nominationId);
  if (!refreshed) return null;
  return { nomination: refreshed, tally };
}

export async function getTally(organizationId: string, nominationId: string): Promise<VoteTally> {
  const [eligibleCount, counts] = await Promise.all([
    countEligibleVoters(organizationId),
    // MENTOR-1 (23F-F9): only votes from accounts eligible right now, with the same filter as
    // countEligibleVoters, so both sides of the majority count current staff. A leaver's vote
    // row stays stored (listVotes still shows it); it just stops counting.
    query<{ vote: 'yes' | 'no'; count: string }>(
      `select v.vote, count(*)::text as count from pilot.one_percent_votes v
       join pilot.accounts a on a.account_id = v.voter_account_id
       join pilot.organization_memberships om
         on om.account_id = a.account_id and om.organization_id = v.organization_id and om.active_flag = true
       where v.organization_id = $1 and v.nomination_id = $2
         and a.active_flag = true and om.role = any($3::text[])
       group by v.vote`,
      [organizationId, nominationId, [...ELIGIBLE_VOTER_ROLES]],
    ),
  ]);

  const yesCount = Number(counts.find((row) => row.vote === 'yes')?.count ?? 0);
  const noCount = Number(counts.find((row) => row.vote === 'no')?.count ?? 0);

  return {
    eligible_count: eligibleCount,
    yes_count: yesCount,
    no_count: noCount,
    majority_reached: eligibleCount > 0 && yesCount * 2 > eligibleCount,
  };
}

export async function listVotes(organizationId: string, nominationId: string): Promise<VoteRow[]> {
  return query<VoteRow>(
    `select v.organization_id, v.nomination_id, v.voter_account_id, v.voter_role,
            ${actorDisplayNameSql('v', 'voter_account_id', 'voter_role', 'voter_display_name')},
            v.vote, v.voted_at::text
     from pilot.one_percent_votes v
     where v.organization_id = $1 and v.nomination_id = $2
     order by v.voted_at asc`,
    [organizationId, nominationId],
  );
}

/**
 * Withdraws an OPEN nomination with a stated reason. Cannot touch a
 * confirmed one -- membership is permanent by owner decision, so there is no
 * code path anywhere that moves a row out of 'confirmed'.
 */
export async function withdrawNomination(input: {
  organizationId: string;
  nominationId: string;
  reason: string;
}): Promise<NominationRow | null> {
  const reason = input.reason.trim();
  if (!reason) {
    throw new ValidationError('A withdrawal needs a reason -- the nomination stays on record with it.');
  }

  await expireStaleOpenNominations(input.organizationId);

  const row = await queryOne<{ nomination_id: string }>(
    `update pilot.one_percent_nominations
     set status = 'withdrawn', withdrawal_reason = $3, decided_at = now(), updated_at = now()
     where organization_id = $1 and nomination_id = $2 and status = 'open'
     returning nomination_id`,
    [input.organizationId, input.nominationId, reason],
  );
  if (!row) return null;
  return getNomination(input.organizationId, input.nominationId);
}

/**
 * ONE ATHLETE'S CONFIRMED MEMBERSHIPS, for that athlete's own earned page
 * (lane FLOORCARD, FC-1a; option B of Jason's 2026-12-04 ruling puts
 * "confirmed 1% Club" on the page the athlete, a coach and a linked guardian
 * read). The caller has already decided the reader may open this athlete.
 *
 * NAMED FIELDS, AND FEW OF THEM. The fact, how it started and the day the vote
 * confirmed it. Not the nominator's account, name or note, and not the votes:
 * those are the staff's (the 1% Club screen), and a family reading who voted
 * how would turn a confirmation into a tally. Confirmed is permanent (the
 * migration's header), so this read has nothing to expire and writes nothing.
 * decided_at is an ISO instant in UTC (to_char, not ::text, which follows the
 * session DateStyle), so a phone's date parser reads it.
 */
export interface ConfirmedMembership {
  nomination_id: string;
  source: NominationSource;
  milestone_key: string | null;
  decided_at: string | null;
}

export async function listConfirmedMembershipsForAthlete(
  organizationId: string,
  athleteId: string,
): Promise<ConfirmedMembership[]> {
  return query<ConfirmedMembership>(
    `select n.nomination_id, n.source, n.milestone_key,
            to_char(n.decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as decided_at
     from ${NOMINATION_FROM}
     where n.organization_id = $1 and n.athlete_id = $2 and n.status = 'confirmed'
       -- Scope B: a deleted athlete's nominations are marked deleted with them.
       and a.deleted_at is null
     order by n.decided_at desc nulls last, n.nomination_id asc`,
    [organizationId, athleteId],
  );
}

/** Confirmed members only -- the roster this module actually exists to produce. */
export async function listMembers(organizationId: string): Promise<NominationRow[]> {
  await expireStaleOpenNominations(organizationId);
  return query<NominationRow>(
    `select ${NOMINATION_FIELDS} from ${NOMINATION_FROM}
     where n.organization_id = $1 and n.status = 'confirmed'
       and a.deleted_at is null
     order by n.decided_at asc`,
    [organizationId],
  );
}
