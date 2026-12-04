import { GYM_TIME_ZONE } from '@/src/lib/gymTime';
import type { PilotRole } from './contracts';
import { query } from './db';
import { NotFoundError } from './errors';
import { listFamilyGoalsForGuardian } from './familyGoals';
import { guardianAthleteIds } from './guardianAccess';
import { CONSISTENCY_THRESHOLDS } from '@/src/shared/achievementPaths';

/**
 * WHAT ONE ADULT HAS EARNED, FOR THEIR OWN CARD (lane FLOORCARD, FC-3a; plan
 * docs/current/FLOORCARD_PLAN.md section 4).
 *
 * THE RULING. Jason 2026-12-04, "C: Every user": every gym role gets a card of
 * its own. App Overwatch's GO on the plan (PR 2408): who sees an adult's card
 * is the person only (Q4 A); certifications are every current type except the
 * state-statutory ones (Q5 A); a coach's card carries sessions coached, drills
 * floor-tested, their own completed development goals and certifications
 * (Q7 A); a parent's carries the family goals met for their children (Q8 A).
 * A new adult recognition record waits for Jason (Q6, FC-6) and is not here.
 *
 * ONLY THE READER'S OWN. The one input is the signed-in account; the route
 * takes no id. Nothing here is computed across two people, and no total, no
 * hours and no comparison is returned: each list is a set of named things that
 * happened. No account id of anyone is returned.
 *
 * IT FOLLOWS THE RECORD, AT READ TIME. Nothing is copied:
 *   - a coached run counts only once it is completed. A run with no state
 *     (written before run states existed) is not counted, since nothing says
 *     it finished; an abandoned one never counts. The idle sweep only ever
 *     settles a stale run as abandoned, so this read does not run it. A seal
 *     is dated by the gym's day the crossing run was on (below);
 *   - a family goal unticked by its writer leaves (family goals header);
 *   - a lapsed, expired or revoked certification leaves, and an expiry date
 *     that has quietly passed counts as lapsed, as on Certified & Cleared
 *     (clearanceRegister.ts deriveCredentialBand). Never document_ref,
 *     verified_by_account_id or verification_note: this read never selects
 *     them.
 */

/** The adult gym roles that have a card (plan section 5, line 5). The platform owner is not of the gym. */
export const ADULT_CARD_ROLES = ['coach', 'organization_admin', 'admin', 'staff', 'volunteer', 'board', 'parent'] as const;
export type AdultCardRole = (typeof ADULT_CARD_ROLES)[number];

export type AdultCardPart =
  | 'sessions_coached'
  | 'drills_floor_tested'
  | 'development_goals_completed'
  | 'certifications'
  | 'family_goals_met';

/**
 * Which parts each role's card carries (plan section 4's table). The board has
 * no existing record that is an accomplishment, so its card is empty until
 * FC-6. Certifications follow the roles Certified & Cleared lists
 * (clearanceRegister.ts STAFF_CREDENTIAL_ROLES).
 */
export const CARD_PARTS: Readonly<Record<AdultCardRole, readonly AdultCardPart[]>> = {
  coach: ['sessions_coached', 'drills_floor_tested', 'development_goals_completed', 'certifications'],
  organization_admin: ['certifications'],
  admin: ['certifications'],
  staff: ['certifications'],
  volunteer: ['certifications'],
  board: [],
  parent: ['family_goals_met'],
};

/**
 * A coach's seals for sessions coached: the athletes' ladder from 5 (5, 13, 34,
 * 89, 233; plan section 4). The athletes' first step ("Walked in") is theirs.
 */
export const COACHED_SESSION_SEAL_THRESHOLDS = CONSISTENCY_THRESHOLDS.slice(1);

export interface CoachedSessionSeal {
  sessions: number;
  /** The day of the run that crossed it (YYYY-MM-DD). */
  earned_on: string;
}

export interface FloorTestedDrill {
  drill_id: string;
  name: string;
  /**
   * Each version of a reference drill is its own floor test (drill floor
   * validations migration), and a superseded v1 and an active v2 may share a
   * name, so the version tells two of them apart.
   */
  version: number;
  /** When this person first marked it floor-tested (ISO, UTC). */
  tested_at: string;
}

/** Labelled as the coach's own goal. No completion date is recorded, so none is shown. */
export interface CompletedDevelopmentGoal {
  goal_id: string;
  title: string;
}

export interface HeldCertification {
  clearance_type_id: string;
  name: string;
  issuing_authority: string;
  issued_on: string;
}

export interface MetFamilyGoal {
  goal_id: string;
  title: string;
  completed_at: string;
  /** The child it was for, as the guardian's child list names them. */
  child_name: string;
}

export interface AdultEarnedItems {
  parts: AdultCardPart[];
  sessions_coached: CoachedSessionSeal[];
  drills_floor_tested: FloorTestedDrill[];
  development_goals_completed: CompletedDevelopmentGoal[];
  certifications: HeldCertification[];
  family_goals_met: MetFamilyGoal[];
}

const ISO_UTC = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/**
 * WHICH NIGHT A RUN WAS. delivered_on is "which night this was" when the
 * coach's client sends it (runs/route.ts). When it does not (no page sends it
 * today), the writer fills in the database server's current_date
 * (sessionScriptRuns.ts), and that server runs on UTC (athleteCheckIns.ts),
 * so an evening class from 7 or 8pm Eastern is filed under the next day. That
 * default is exactly the server's day the run started (current_date and now()
 * share the transaction), so where delivered_on equals it, the night is the
 * gym's day the run started instead; a date the coach gave is kept as given.
 */
const RUN_NIGHT = `case when delivered_on = started_at::date
                       then (started_at at time zone '${GYM_TIME_ZONE}')::date
                       else delivered_on end`;

/** Each seal this coach's completed runs have crossed, dated by the night of the crossing run. */
export async function listCoachedSessionSeals(organizationId: string, accountId: string): Promise<CoachedSessionSeal[]> {
  return query<CoachedSessionSeal>(
    `select ranked.run_number::int as sessions, to_char(ranked.night, 'YYYY-MM-DD') as earned_on
     from (
       select runs.night,
              row_number() over (order by runs.night asc, runs.ended_at asc, runs.run_id asc) as run_number
       from (
         select ${RUN_NIGHT} as night, ended_at, run_id
         from pilot.session_script_runs
         where organization_id = $1 and delivered_by_account_id = $2 and run_state = 'completed'
       ) runs
     ) ranked
     where ranked.run_number = any($3::int[])
     order by ranked.run_number desc`,
    [organizationId, accountId, [...COACHED_SESSION_SEAL_THRESHOLDS]],
  );
}

/** Each drill version this person marked floor-tested, once, dated by their first mark. */
export async function listFloorTestedDrills(organizationId: string, accountId: string): Promise<FloorTestedDrill[]> {
  return query<FloorTestedDrill>(
    `select v.drill_id, d.name, d.version,
            to_char(min(v.validated_at) at time zone 'UTC', ${ISO_UTC}) as tested_at
     from pilot.drill_floor_validations v
     join pilot.drill_library d on d.organization_id = v.organization_id and d.drill_id = v.drill_id
     where v.organization_id = $1 and v.validated_by_account_id = $2
     group by v.drill_id, d.name, d.version
     order by min(v.validated_at) desc, v.drill_id`,
    [organizationId, accountId],
  );
}

/** The coach's own development goals marked completed. */
export async function listCompletedDevelopmentGoals(
  organizationId: string,
  accountId: string,
): Promise<CompletedDevelopmentGoal[]> {
  return query<CompletedDevelopmentGoal>(
    `select goal_id, title
     from pilot.coach_development_goals
     where organization_id = $1 and coach_account_id = $2 and status = 'completed'
     order by created_at desc, goal_id`,
    [organizationId, accountId],
  );
}

/** This person's current certifications, except state-statutory clearances (Q5 A). */
export async function listHeldCertifications(organizationId: string, accountId: string): Promise<HeldCertification[]> {
  return query<HeldCertification>(
    `select ct.clearance_type_id, ct.name, ct.issuing_authority,
            to_char(pc.issued_on, 'YYYY-MM-DD') as issued_on
     from pilot.person_clearances pc
     join pilot.clearance_types ct
       on ct.organization_id = pc.organization_id and ct.clearance_type_id = pc.clearance_type_id
     where pc.organization_id = $1 and pc.person_account_id = $2
       and pc.status = 'current'
       and (pc.expires_on is null or pc.expires_on >= (now() at time zone 'UTC')::date)
       and ct.active
       and ct.authority_kind <> 'state_statutory'
     order by ct.name, ct.clearance_type_id`,
    [organizationId, accountId],
  );
}

/**
 * The family goals met for this guardian's linked children under 18: the
 * goals the family goals page already shows this guardian (their own and
 * staff's, never another guardian's), read through that page's own reader so
 * the rule lives in one place.
 */
export async function listMetFamilyGoals(organizationId: string, accountId: string): Promise<MetFamilyGoal[]> {
  const childIds = await guardianAthleteIds(organizationId, accountId);
  if (childIds.length === 0) return [];
  const children = await query<{ athlete_id: string; full_name: string }>(
    `select athlete_id, full_name from pilot.athletes
     where organization_id = $1 and athlete_id = any($2::text[]) and deleted_at is null`,
    [organizationId, childIds],
  );
  const nameOf = new Map(children.map((child) => [child.athlete_id, child.full_name]));
  const perChild = await Promise.all(
    childIds.map(async (athleteId) => {
      // The link is checked again inside the reader. A child deleted, or
      // turning 18 at the gym's midnight, between the two reads is no longer
      // this guardian's to see: that child's goals leave, the rest of the card
      // stays.
      const goals = await listFamilyGoalsForGuardian(organizationId, accountId, athleteId).catch((error: unknown) => {
        if (error instanceof NotFoundError) return [];
        throw error;
      });
      return goals
        .filter((goal) => goal.state === 'completed' && goal.completed_at !== null)
        .map((goal) => ({
          goal_id: goal.goal_id,
          title: goal.title,
          completed_at: goal.completed_at as string,
          child_name: nameOf.get(athleteId) ?? '',
        }));
    }),
  );
  return perChild.flat().sort((a, b) => b.completed_at.localeCompare(a.completed_at) || a.goal_id.localeCompare(b.goal_id));
}

function isCardRole(role: PilotRole): role is AdultCardRole {
  return (ADULT_CARD_ROLES as readonly string[]).includes(role);
}

/** The signed-in adult's own card. A role with no card gets no parts. */
export async function readAdultEarnedItems(params: {
  organizationId: string;
  accountId: string;
  role: PilotRole;
}): Promise<AdultEarnedItems> {
  const { organizationId, accountId, role } = params;
  const parts = isCardRole(role) ? [...CARD_PARTS[role]] : [];
  const has = (part: AdultCardPart) => parts.includes(part);
  const none = async <T>(): Promise<T[]> => [];

  const [sessionsCoached, drillsFloorTested, developmentGoalsCompleted, certifications, familyGoalsMet] = await Promise.all([
    has('sessions_coached') ? listCoachedSessionSeals(organizationId, accountId) : none<CoachedSessionSeal>(),
    has('drills_floor_tested') ? listFloorTestedDrills(organizationId, accountId) : none<FloorTestedDrill>(),
    has('development_goals_completed')
      ? listCompletedDevelopmentGoals(organizationId, accountId)
      : none<CompletedDevelopmentGoal>(),
    has('certifications') ? listHeldCertifications(organizationId, accountId) : none<HeldCertification>(),
    has('family_goals_met') ? listMetFamilyGoals(organizationId, accountId) : none<MetFamilyGoal>(),
  ]);

  return {
    parts,
    sessions_coached: sessionsCoached,
    drills_floor_tested: drillsFloorTested,
    development_goals_completed: developmentGoalsCompleted,
    certifications,
    family_goals_met: familyGoalsMet,
  };
}
