import {
  RECOGNITION_PAGE_MAX,
  countCompletedSessions,
  getCoachDisplayName,
  listMilestoneAwards,
  listPersonalGoals,
  listRecognitionsForAthlete,
  type PersonalGoal,
  type RecognitionCursor,
} from './achievements';
import type { PilotRole } from './contracts';
import { query } from './db';
import {
  finishShown,
  isOut,
  pinnedGoalOf,
  readStoredChoices,
  unlockedFinishes,
  type EarnedPin,
  type LockerFinish,
} from './earnedChoices';
import { readsFullGoals } from './goalProjection';
import { listConfirmedMembershipsForAthlete, type ConfirmedMembership } from './onePercentClub';
import { CONSISTENCY_THRESHOLDS, earnedMilestoneKeys } from '@/src/shared/achievementPaths';

/**
 * WHAT ONE ATHLETE HAS EARNED, GATHERED FOR THEIR OWN PAGE (lane FLOORCARD,
 * FC-1a; plan docs/current/FLOORCARD_PLAN.md).
 *
 * THE RULING. Jason 2026-12-04, "C: Every user"; for athletes that is option B:
 * a read-only page of what the athlete has already earned -- session seals,
 * milestones, coach recognitions, goals reached, confirmed 1% Club -- each with
 * what earned it. OD-2026-09-29-003 item 7: no points or rankings.
 *
 * ONLY WHAT IS EARNED. No unearned slot, no "next", no count to beat, and no
 * total across kinds: every list below is a set of named things that happened,
 * each with its own date. Nothing here is computed across two athletes, and the
 * only input is one athlete id that the caller has already cleared.
 *
 * IT FOLLOWS THE AWARD, AT READ TIME. Nothing is copied into a table of its
 * own. Each list is read from the record that holds the award, on every call:
 *   - a milestone the athlete took back inside their ten minutes (undone_at
 *     set, OD-2026-10-17-003) is left out by listMilestoneAwards;
 *   - a goal whose "I did it" was taken back has reached_at null again and is
 *     left out here;
 *   - a recognition is append-only and a confirmed 1% Club membership is
 *     permanent (their migrations' headers), so neither ever leaves. The
 *     milestone a membership was raised from is checked only when it was
 *     raised (onePercentClub.ts verifyEarnedMilestone); if the athlete has
 *     since taken that mark back, the membership stays and the milestone it
 *     names is left off it here;
 *   - a session seal exists exactly while the completed sessions do.
 * So there is no second record to fall out of step with the first.
 *
 * WHO SEES WHAT. The route decides who may open the page (the athlete, any
 * coach of the gym, a linked guardian: App Overwatch Q1 A). This module
 * decides only the one field that differs by reader: "why it matters" on a
 * reached goal goes to the athlete and the coach and to nobody else
 * (OD-2026-10-12-011), through the same readsFullGoals rule the goals route
 * uses. No account id of anyone is returned.
 *
 * THE ATHLETE'S CHOICES (FC-2b, earnedChoices.ts). Every item says whether it
 * is out or in the bag, and the page carries the locker finish and the pinned
 * goal. They are applied here, to the live items only, and every reader gets
 * the same ones: the Locker is one Locker, whoever opens it.
 */

/**
 * The page's seal ladder: the catalogue's consistency track, 1, 5, 13, 34, 89,
 * 233. The first completed session is on it as "Walked in", because the
 * achievements panel already counts it as earned (App Overwatch, Q-W A,
 * PR 2413). The training card and the paired TV keep their own ladder from 5
 * (TrainingCard.tsx MILESTONES, wallDisplay.ts WALL_MILESTONES), which this
 * page neither imports nor changes; earnedItems.test.ts holds theirs as this
 * ladder without its first step.
 */
export const SESSION_SEAL_THRESHOLDS = CONSISTENCY_THRESHOLDS;

export interface EarnedSessionSeal {
  /** How many completed sessions the seal marks. */
  sessions: number;
  /** The calendar day of the session that crossed it. */
  earned_on: string;
}

export interface EarnedMilestone {
  milestone_key: string;
  /** 'coach', 'self' or 'parent', as stored. Never the account behind it. */
  awarded_by_role: string;
  /**
   * Who marked it, for a coach's mark: the name the gym's other screens sign
   * that coach with (getCoachDisplayName). Null for the athlete's own mark and
   * a parent's, which the page words as "you" and the parent (plan section 2).
   */
  coach_display_name: string | null;
  note: string;
  awarded_at: string;
}

export interface EarnedRecognition {
  recognition_id: string;
  coach_display_name: string;
  kind: string;
  note: string;
  created_at: string;
}

export interface EarnedGoal {
  goal_id: string;
  /** The athlete's own words. */
  title: string;
  reached_at: string;
  /** Present only for a reader who may read it (the athlete and the coach). */
  why_it_matters?: string;
}

/** The athlete's choice for an item: out on the Locker (true) or in the bag (false). */
export interface OnDisplay {
  out: boolean;
}

export interface EarnedItems {
  athlete_id: string;
  session_seals: Array<EarnedSessionSeal & OnDisplay>;
  milestones: Array<EarnedMilestone & OnDisplay>;
  recognitions: Array<EarnedRecognition & OnDisplay>;
  /**
   * True when the read found an older recognition than the newest
   * RECOGNITION_PAGE_MAX it returned (a row past the page, not a guess from the
   * length). The page says so rather than presenting a cut list as complete.
   */
  recognitions_capped: boolean;
  /** Where "Show older" starts (the recognition route's `before_` pair); null when nothing is older. */
  recognitions_next: RecognitionCursor | null;
  goals_reached: Array<EarnedGoal & OnDisplay>;
  one_percent_club: Array<ConfirmedMembership & OnDisplay>;
  /** Ladder A: the stored finish while it is unlocked, otherwise plank. */
  finish: LockerFinish;
  /** The unlocked finishes only, in ladder order; a locked one is never sent. */
  finishes_unlocked: LockerFinish[];
  pinned_goal: EarnedPin | null;
}

/**
 * Each seal the athlete's completed sessions have crossed, dated by the
 * crossing session. row_number() over the athlete's completed sessions gives
 * the crossing directly (the TV board's pattern, wallDisplayDb.ts), ordered
 * the same way, so the Nth session here is the Nth session there.
 */
export async function listSessionSeals(
  organizationId: string,
  athleteId: string,
): Promise<EarnedSessionSeal[]> {
  return query<EarnedSessionSeal>(
    `select ranked.session_number::int as sessions, ranked.crossed_on as earned_on
     from (
       select to_char(date, 'YYYY-MM-DD') as crossed_on,
              row_number() over (order by date asc, session_id asc) as session_number
       from pilot.sessions
       where organization_id = $1 and athlete_id = $2 and completed_flag = true
     ) ranked
     where ranked.session_number = any($3::int[])
     order by ranked.session_number desc`,
    [organizationId, athleteId, [...SESSION_SEAL_THRESHOLDS]],
  );
}

/** A reached own-words goal, from named fields; "why it matters" only to a full reader. */
export function toEarnedGoal(goal: PersonalGoal & { reached_at: string }, readerRole: PilotRole): EarnedGoal {
  const earned: EarnedGoal = {
    goal_id: goal.goal_id,
    title: goal.title,
    reached_at: goal.reached_at,
  };
  if (readsFullGoals(readerRole)) {
    earned.why_it_matters = goal.why_it_matters;
  }
  return earned;
}

function isReached(goal: PersonalGoal): goal is PersonalGoal & { reached_at: string } {
  return goal.reached_at !== null && goal.reached_at !== undefined;
}

function newestFirst(a: string, b: string): number {
  return new Date(b).getTime() - new Date(a).getTime();
}

/**
 * The coach's name on each milestone a coach marked, by milestone (one row
 * per milestone per athlete: the table's primary key). Named the way every
 * other screen names a coach, through getCoachDisplayName, once per coach.
 * The account id stays in here; only the name leaves.
 */
async function coachNamesByMilestone(organizationId: string, athleteId: string): Promise<Map<string, string>> {
  const marks = await query<{ milestone_key: string; awarded_by_account_id: string }>(
    `select milestone_key, awarded_by_account_id
     from pilot.athlete_milestones
     where organization_id = $1 and athlete_id = $2 and undone_at is null and awarded_by_role = 'coach'`,
    [organizationId, athleteId],
  );
  const nameOf = new Map<string, Promise<string>>();
  for (const mark of marks) {
    if (!nameOf.has(mark.awarded_by_account_id)) {
      nameOf.set(mark.awarded_by_account_id, getCoachDisplayName(organizationId, mark.awarded_by_account_id));
    }
  }
  const names = new Map<string, string>();
  for (const mark of marks) {
    names.set(mark.milestone_key, await (nameOf.get(mark.awarded_by_account_id) as Promise<string>));
  }
  return names;
}

export async function readEarnedItems(params: {
  organizationId: string;
  athleteId: string;
  readerRole: PilotRole;
}): Promise<EarnedItems> {
  const { organizationId, athleteId, readerRole } = params;

  const [seals, awards, coachNames, completedSessions, recognitions, goals, memberships, stored] = await Promise.all([
    listSessionSeals(organizationId, athleteId),
    listMilestoneAwards(organizationId, athleteId),
    coachNamesByMilestone(organizationId, athleteId),
    countCompletedSessions(organizationId, athleteId),
    listRecognitionsForAthlete(organizationId, athleteId, RECOGNITION_PAGE_MAX),
    listPersonalGoals(organizationId, athleteId),
    listConfirmedMembershipsForAthlete(organizationId, athleteId),
    readStoredChoices(organizationId, athleteId),
  ]);

  // What the athlete holds now, by the one rule the panel and the 1% Club use.
  const heldNow = new Set(earnedMilestoneKeys({
    completedSessions,
    awardedKeys: awards.map((award) => award.milestone_key),
  }));

  const unlocked = unlockedFinishes({
    milestones: awards.length,
    recognitions: recognitions.items.length,
    memberships: memberships.length,
  });

  return {
    athlete_id: athleteId,
    session_seals: seals.map((seal) => ({
      sessions: Number(seal.sessions),
      earned_on: String(seal.earned_on),
      out: isOut(stored, 'session_seal', String(seal.sessions)),
    })),
    milestones: awards.map((award) => ({
      milestone_key: award.milestone_key,
      awarded_by_role: award.awarded_by_role,
      coach_display_name: award.awarded_by_role === 'coach' ? coachNames.get(award.milestone_key) ?? null : null,
      note: award.note,
      awarded_at: award.awarded_at,
      out: isOut(stored, 'milestone', award.milestone_key),
    })),
    recognitions: recognitions.items.map((recognition) => ({
      recognition_id: recognition.recognition_id,
      coach_display_name: recognition.coach_display_name,
      kind: recognition.kind,
      note: recognition.note,
      created_at: recognition.created_at,
      out: isOut(stored, 'recognition', recognition.recognition_id),
    })),
    recognitions_capped: recognitions.next !== null,
    recognitions_next: recognitions.next,
    goals_reached: goals
      .filter(isReached)
      .sort((a, b) => newestFirst(a.reached_at, b.reached_at))
      .map((goal) => ({ ...toEarnedGoal(goal, readerRole), out: isOut(stored, 'goal', goal.goal_id) })),
    one_percent_club: memberships.map((membership) => ({
      nomination_id: membership.nomination_id,
      source: membership.source,
      milestone_key: membership.milestone_key !== null && heldNow.has(membership.milestone_key)
        ? membership.milestone_key
        : null,
      decided_at: membership.decided_at,
      out: isOut(stored, 'one_percent_club', membership.nomination_id),
    })),
    finish: finishShown(stored.finish, unlocked),
    finishes_unlocked: unlocked,
    pinned_goal: pinnedGoalOf(goals, stored.pinnedGoalId),
  };
}
