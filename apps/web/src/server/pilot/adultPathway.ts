import { randomUUID } from 'node:crypto';

import {
  type AdultPathwayStageKey,
  type PathwayAgeBasis,
  type PlacementLane,
  ADULT_PATHWAY_STAGES,
  goalSetForStage,
  isPlacementLane,
  placementReasonNeeded,
  spineStageKey,
} from '../../shared/adultPathwayStages';

import { type ActorIdentity, accessibleAthleteIds, assertActorCanAccessAthlete } from './access';
import { ageOnGymDay, gymToday } from './competenceCohorts';
import { query, queryOne, withTransaction } from './db';
import { ForbiddenError, ValidationError } from './errors';
import { ADULT_AGE_YEARS } from './wallDisplay';

/**
 * The pathway for one athlete (map item 17, B1b; Backbone P3 and P10): the
 * spine stage and lane a coach placed them on, and which goals a coach has
 * confirmed. Storage is infra/azure/pilot_slice_postgres_athlete_pathway_migration.sql
 * widened by ..._athlete_placement_lane_migration.sql; the stages are this
 * organization's rows in pilot.pathway_stages; the goal vocabulary and the
 * D2/D3 rules are src/shared/adultPathwayStages.ts.
 *
 * Owner decisions this module enforces:
 *   OD-2026-10-04-002  stage is coach-set, never derived or promoted;
 *   OD-2026-10-04-010  no date of birth counts as a minor;
 *   OD-2026-10-04-019  coaches and organization admins write (same roles as
 *                      development blocks and contact caps);
 *   D1-D3 (Jason, 2026-10-24)  the spine's stages replace the four adult
 *                      stages; old stages read through D2; an under-18
 *                      placed outside Y1-Y5, FT1 and RC1 needs the coach's
 *                      short reason, kept as the placement's coach_note.
 * D3 replaced the minor allowance (Overwatch's answer Q3 on PR #2308): its
 * rows stay as history and nothing here reads or writes them, so the old
 * "switching off ends the stage" and "flag and freeze" rules lapse with it.
 *
 * NOTHING HERE COMPUTES A STAGE. A placement is a coach's choice, written as
 * given. No function proposes, advances or derives one, and confirming every
 * goal of a stage moves nobody anywhere. The lane is stored and shown;
 * nothing reads it to limit contact.
 *
 * APPEND-ONLY. A placement is replaced by stamping the old row and inserting
 * a new one; a confirmation is undone by a withdrawn stamp. There is no
 * DELETE here.
 *
 * WHO. Staff only, both ways: an ACTIVE membership here in coach,
 * organization_admin or admin, and the athlete chokepoint
 * (assertActorCanAccessAthlete) run with that membership role -- the same
 * gate as athleteContactCaps.ts. Athletes, guardians, volunteers, board and
 * platform_owner get nothing: whether a family sees the pathway is not
 * decided, and a placement's reason is free text about a child.
 *
 * AGE. Read from pilot.athletes.dob (as to_char YYYY-MM-DD, never dob::text,
 * whose shape follows the session DateStyle) on the gym-local day, inside the
 * write transaction with the athlete row locked.
 *
 * TIMES. Every stamp and every insert time is clock_timestamp(), not now():
 * now() is when the transaction BEGAN, so a write that waited on the athlete
 * lock would stamp a time earlier than the row it ends.
 */

export const PATHWAY_WRITE_ROLES = ['coach', 'organization_admin', 'admin'] as const;
export type PathwayWriteRole = (typeof PATHWAY_WRITE_ROLES)[number];

export const PATHWAY_TEXT_MAX = 2000;
const HISTORY_LIMIT = 20;
/** The catalog's key shape (pilot_pathway_stages_key_check), bounded so a refusal never echoes a long input. */
const STAGE_KEY_SHAPE = /^[A-Z]{1,8}[0-9]{1,4}$/;

export interface PathwayPlacementRow {
  organization_id: string;
  placement_id: string;
  athlete_id: string;
  /** Always a spine key: a row written before migration B reads through D2. */
  stage_key: string;
  lane: PlacementLane;
  coach_note: string;
  set_by_account_id: string;
  set_by_role: PathwayWriteRole;
  set_at: string;
  superseded_at: string | null;
  end_reason: 'replaced' | 'allowance_withdrawn' | null;
  ended_by_account_id: string | null;
  ended_by_role: PathwayWriteRole | null;
  superseded_by_placement_id: string | null;
}

export interface PathwayCheckpointRow {
  organization_id: string;
  confirmation_id: string;
  athlete_id: string;
  /** The goal set's own key (foundation ... elite), as the confirmation table stores it. */
  stage_key: AdultPathwayStageKey;
  goal_key: string;
  confirmed_by_account_id: string;
  confirmed_by_role: PathwayWriteRole;
  confirmed_at: string;
}

/** One active stage of this organization's pathway, as a coach picks it. */
export interface PathwayStageOption {
  stage_key: string;
  segment: string;
  ordinal: number;
  name: string;
  ppbf_name: string | null;
}

/**
 * One criterion of a gate, as the catalog stores it (pilot.pathway_gate_criteria).
 * Read only: nothing here is scored, ticked or compared with the athlete.
 */
export interface PathwayGateCriterion {
  criterion_id: string;
  gate_id: string;
  ordinal: number;
  kind: 'text' | 'scorecard_min' | 'stage_completed' | 'gate_met' | 'bout_count';
  criterion_text: string | null;
  polarity: 'should_have' | 'should_not_have' | null;
  /** Names of the scorecard items the criterion points at (a missing item is skipped, not invented). */
  scorecard_item_names: string[];
  /** How many of the criterion's items had no name row; the screen says so rather than read as complete. */
  scorecard_items_unnamed: number;
  min_score: number | null;
  contexts: string[] | null;
  combine: 'all' | 'any' | null;
  ref_stage_key: string | null;
  ref_gate_kind: string | null;
  bout_min: number | null;
  bout_max: number | null;
  bout_scope: string | null;
}

/** A gate of one stage and its active criteria. It informs; it never clears, places or restricts anyone. */
export interface PathwayGate {
  gate_id: string;
  stage_key: string;
  gate_kind: 'entry' | 'exit' | 'contact_readiness' | 'checkpoint_90_days';
  criteria: PathwayGateCriterion[];
}

export interface AthletePathway {
  readonly ageBasis: PathwayAgeBasis;
  readonly current: PathwayPlacementRow | null;
  readonly history: readonly PathwayPlacementRow[];
  readonly checkpoints: readonly PathwayCheckpointRow[];
  readonly stages: readonly PathwayStageOption[];
  /** The active gates of the current placement's stage (spine key); empty with no placement or none loaded. */
  readonly gates: readonly PathwayGate[];
}

const PLACEMENT_FIELDS = `organization_id, placement_id, athlete_id, stage_key, lane, coach_note,
  set_by_account_id, set_by_role, set_at, superseded_at, end_reason, ended_by_account_id,
  ended_by_role, superseded_by_placement_id`;

const CHECKPOINT_FIELDS = `organization_id, confirmation_id, athlete_id, stage_key, goal_key,
  confirmed_by_account_id, confirmed_by_role, confirmed_at`;

const STAGE_FIELDS = 'stage_key, segment, ordinal, name, ppbf_name';

/** True only for a real (goal set, goal) pair in the approved vocabulary. */
export function isPathwayGoal(goalSetKey: string, goalKey: string): boolean {
  return ADULT_PATHWAY_STAGES.some((s) => s.key === goalSetKey && s.goals.some((g) => g.key === goalKey));
}

/**
 * The athlete's age as the pathway reads it, from the stored date of birth
 * on the gym-local day. Pure, so the rule is testable without a database.
 * An unknown or unreadable dob is its own answer, and counts as under 18 for
 * D3 (OD-2026-10-04-010).
 */
export function pathwayAgeBasis(dob: string | null, now: Date = new Date()): PathwayAgeBasis {
  const age = dob ? ageOnGymDay(dob, gymToday(now)) : null;
  if (age === null) return 'no_date_of_birth';
  return age >= ADULT_AGE_YEARS ? 'adult' : 'under_18';
}

/**
 * The actor's role HERE, from its active membership row -- not
 * pilot.accounts.role, which is the home role. Null when it may not touch
 * the pathway in this organization.
 */
async function pathwayRoleInOrganization(actor: ActorIdentity): Promise<PathwayWriteRole | null> {
  if (!(PATHWAY_WRITE_ROLES as readonly string[]).includes(actor.role)) return null;
  const membership = await queryOne<{ role: PathwayWriteRole }>(
    `select om.role
       from pilot.organization_memberships om
      where om.account_id = $1 and om.organization_id = $2 and om.active_flag = true
        and om.role = any($3::text[])`,
    [actor.accountId, actor.organizationId, [...PATHWAY_WRITE_ROLES]],
  );
  return membership?.role ?? null;
}

const NOT_PERMITTED = 'This account may not read or change the pathway for this athlete.';

/**
 * Throws ForbiddenError unless the actor is staff here AND reaches this
 * athlete. One message for every refusal, so the response cannot reveal
 * whether an athlete exists. Non-access failures (database down) rethrow.
 */
async function assertPathwayAccess(actor: ActorIdentity, athleteId: string): Promise<PathwayWriteRole> {
  const role = await pathwayRoleInOrganization(actor);
  if (role) {
    try {
      await assertActorCanAccessAthlete({ ...actor, role }, athleteId);
      return role;
    } catch (error) {
      if (!(error instanceof Error && error.message.startsWith('Forbidden'))) throw error;
    }
  }
  throw new ForbiddenError(NOT_PERMITTED, 'PATHWAY_NOT_PERMITTED');
}

/** Of these athletes, the ones this actor may read and change the pathway for. */
export async function pathwayAccessibleAthleteIds(
  actor: ActorIdentity,
  athleteIds: readonly string[],
): Promise<Set<string>> {
  const role = await pathwayRoleInOrganization(actor);
  if (!role) return new Set();
  return accessibleAthleteIds({ ...actor, role }, athleteIds);
}

async function readStages(organizationId: string): Promise<PathwayStageOption[]> {
  return query<PathwayStageOption>(
    `select ${STAGE_FIELDS} from pilot.pathway_stages
      where organization_id = $1 and active_flag = true
      order by ordinal, stage_key`,
    [organizationId],
  );
}

/**
 * This organization's active stages in spine order, for staff who may use
 * the pathway here. Empty when the catalog is not loaded; the screen says so
 * in words rather than showing an empty list.
 */
export async function listPathwayStages(actor: ActorIdentity): Promise<PathwayStageOption[]> {
  if (!(await pathwayRoleInOrganization(actor))) {
    throw new ForbiddenError('This account may not read the pathway here.', 'PATHWAY_NOT_PERMITTED');
  }
  return readStages(actor.organizationId);
}

/**
 * The gates and criteria of one stage of this organization's catalog, active
 * rows only, gate kinds in the order entry, exit, contact_readiness,
 * checkpoint_90_days and criteria by their ordinal. Read only.
 */
async function readStageGates(organizationId: string, stageKey: string): Promise<PathwayGate[]> {
  const gates = await query<Omit<PathwayGate, 'criteria'>>(
    `select gate_id, stage_key, gate_kind from pilot.pathway_gates
      where organization_id = $1 and stage_key = $2 and active_flag = true
      order by array_position(array['entry','exit','contact_readiness','checkpoint_90_days']::text[], gate_kind), gate_id`,
    [organizationId, stageKey],
  );
  if (gates.length === 0) return [];
  const criteria = await query<Omit<PathwayGateCriterion, 'scorecard_item_names'> & { scorecard_item_ids: string[] | null }>(
    `select criterion_id, gate_id, ordinal, kind, criterion_text, polarity, scorecard_item_ids,
            min_score::float8 as min_score, contexts, combine, ref_stage_key, ref_gate_kind,
            bout_min, bout_max, bout_scope
       from pilot.pathway_gate_criteria
      where organization_id = $1 and gate_id = any($2::text[]) and active_flag = true
      order by gate_id, ordinal`,
    [organizationId, gates.map((g) => g.gate_id)],
  );
  const itemIds = [...new Set(criteria.flatMap((c) => c.scorecard_item_ids ?? []))];
  const names = new Map<string, string>();
  if (itemIds.length > 0) {
    const items = await query<{ scorecard_item_id: string; name: string }>(
      `select scorecard_item_id, name from pilot.scorecard_items
        where organization_id = $1 and scorecard_item_id = any($2::text[])`,
      [organizationId, itemIds],
    );
    for (const item of items) names.set(item.scorecard_item_id, item.name);
  }
  return gates.map((gate) => ({
    ...gate,
    criteria: criteria
      .filter((c) => c.gate_id === gate.gate_id)
      .map(({ scorecard_item_ids, ...rest }) => {
        const ids = scorecard_item_ids ?? [];
        const named = ids.flatMap((id) => (names.has(id) ? [names.get(id) as string] : []));
        return { ...rest, scorecard_item_names: named, scorecard_items_unnamed: ids.length - named.length };
      }),
  }));
}

type Tx = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

/** Locks the live athlete row and returns its dob as text (null when unset). */
async function lockAthlete(tx: Tx, organizationId: string, athleteId: string): Promise<{ dob: string | null }> {
  const result = await tx.query(
    `select to_char(dob, 'YYYY-MM-DD') as dob from pilot.athletes
      where organization_id = $1 and athlete_id = $2 and deleted_at is null
      for update`,
    [organizationId, athleteId],
  );
  const row = result.rows[0] as { dob: string | null } | undefined;
  // assertPathwayAccess already proved the athlete is live; losing it here
  // means it was deleted between the two -- the same refusal, not a new one.
  if (!row) throw new ForbiddenError(NOT_PERMITTED, 'PATHWAY_NOT_PERMITTED');
  return row;
}

function cleanText(value: string | undefined, field: string): string {
  const text = (value ?? '').trim();
  if (text.length > PATHWAY_TEXT_MAX) {
    throw new ValidationError(`${field} must be ${PATHWAY_TEXT_MAX} characters or fewer.`, 'PATHWAY_INVALID');
  }
  return text;
}

/** Staff read: age basis, current placement, recent history, live checkpoints, the stage list and the current stage's gates. */
export async function getAthletePathway(
  actor: ActorIdentity,
  athleteId: string,
  now: Date = new Date(),
): Promise<AthletePathway> {
  await assertPathwayAccess(actor, athleteId);
  const org = actor.organizationId;
  const athlete = await queryOne<{ dob: string | null }>(
    `select to_char(dob, 'YYYY-MM-DD') as dob from pilot.athletes
      where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [org, athleteId],
  );
  const history = await query<PathwayPlacementRow>(
    `select ${PLACEMENT_FIELDS} from pilot.athlete_pathway_stages
      where organization_id = $1 and athlete_id = $2
      order by set_at desc, placement_id
      limit ${HISTORY_LIMIT}`,
    [org, athleteId],
  );
  // Its own query, held by the one-current index -- never inferred from the
  // order of a capped history list.
  const current = await queryOne<PathwayPlacementRow>(
    `select ${PLACEMENT_FIELDS} from pilot.athlete_pathway_stages
      where organization_id = $1 and athlete_id = $2 and superseded_at is null`,
    [org, athleteId],
  );
  const checkpoints = await query<PathwayCheckpointRow>(
    `select ${CHECKPOINT_FIELDS} from pilot.athlete_pathway_checkpoints
      where organization_id = $1 and athlete_id = $2 and withdrawn_at is null
      order by confirmed_at`,
    [org, athleteId],
  );
  return {
    ageBasis: pathwayAgeBasis(athlete?.dob ?? null, now),
    current: current ?? null,
    history,
    checkpoints,
    stages: await readStages(org),
    gates: current ? await readStageGates(org, spineStageKey(current.stage_key)) : [],
  };
}

/**
 * Places the athlete on an active stage of this organization's pathway, in
 * a lane (default standard). Replaces any current placement (stamped
 * 'replaced', naming the new one); the same stage in another lane is a new
 * placement. D3: an under-18, or an athlete with no date of birth, placed
 * outside Y1-Y5, FT1 and RC1 needs the coach's short reason (the note); a
 * lane change on the same stage keeps the reason already on file when no
 * new one is given. An old adult key is taken through D2, so a screen loaded before this
 * release still saves.
 */
export async function placeAthleteOnStage(input: {
  actor: ActorIdentity;
  athleteId: string;
  stageKey: string;
  lane?: string;
  note?: string;
  now?: Date;
}): Promise<PathwayPlacementRow> {
  const stageKey = spineStageKey(input.stageKey.trim());
  if (!STAGE_KEY_SHAPE.test(stageKey)) {
    throw new ValidationError('Unknown pathway stage.', 'PATHWAY_INVALID');
  }
  const lane = input.lane === undefined || input.lane === '' ? 'standard' : input.lane;
  if (!isPlacementLane(lane)) throw new ValidationError('Unknown lane.', 'PATHWAY_INVALID');
  const note = cleanText(input.note, 'Reason');
  const role = await assertPathwayAccess(input.actor, input.athleteId);
  const org = input.actor.organizationId;

  return withTransaction(async (tx) => {
    const { dob } = await lockAthlete(tx, org, input.athleteId);

    // FOR SHARE: a catalog load cannot retire this stage until the placement commits.
    const stage = await tx.query(
      `select stage_key from pilot.pathway_stages
        where organization_id = $1 and stage_key = $2 and active_flag = true
        for share`,
      [org, stageKey],
    );
    if (stage.rows.length === 0) {
      throw new ValidationError(`${stageKey} is not a stage in this gym's pathway.`, 'PATHWAY_INVALID');
    }

    const currentResult = await tx.query(
      `select placement_id, stage_key, lane, coach_note from pilot.athlete_pathway_stages
        where organization_id = $1 and athlete_id = $2 and superseded_at is null
        for update`,
      [org, input.athleteId],
    );
    const current = currentResult.rows[0] as
      | { placement_id: string; stage_key: string; lane: string; coach_note: string }
      | undefined;
    const sameStage = current !== undefined && spineStageKey(current.stage_key) === stageKey;
    if (sameStage && current.lane === lane) {
      throw new ValidationError('The athlete is already placed on this stage in this lane.', 'PATHWAY_ALREADY_PLACED');
    }

    // A lane change on the same stage keeps the reason already given for that stage.
    const reason = note.length === 0 && sameStage ? current.coach_note.trim() : note;
    if (placementReasonNeeded(pathwayAgeBasis(dob, input.now ?? new Date()), stageKey) && reason.length === 0) {
      throw new ValidationError(
        'This athlete is under 18 (or has no date of birth on file). Give a short reason for this stage, then save.',
        'PATHWAY_REASON_REQUIRED',
      );
    }

    const placementId = randomUUID();
    // Stamp first: the one-current index is not deferrable; the chain FK is.
    if (current) {
      await tx.query(
        `update pilot.athlete_pathway_stages
            set superseded_at = clock_timestamp(), end_reason = 'replaced', superseded_by_placement_id = $3,
                ended_by_account_id = $4, ended_by_role = $5
          where organization_id = $1 and placement_id = $2`,
        [org, current.placement_id, placementId, input.actor.accountId, role],
      );
    }
    const inserted = await tx.query(
      `insert into pilot.athlete_pathway_stages
         (organization_id, placement_id, athlete_id, stage_key, lane, coach_note, set_by_account_id, set_by_role, set_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp())
       returning ${PLACEMENT_FIELDS}`,
      [org, placementId, input.athleteId, stageKey, lane, reason, input.actor.accountId, role],
    );
    return inserted.rows[0] as unknown as PathwayPlacementRow;
  });
}

/**
 * A coach confirms one goal. The stage is the spine stage the goal set sits
 * under (T1, T2, AM1, AM2) or the goal set's own key; the row stores the
 * goal set's key, as the confirmation table requires. No age rule: D3 asks
 * for a reason when placing, not when ticking.
 */
export async function confirmPathwayCheckpoint(input: {
  actor: ActorIdentity;
  athleteId: string;
  stageKey: string;
  goalKey: string;
}): Promise<PathwayCheckpointRow> {
  const goalSet = goalSetForStage(input.stageKey);
  if (!goalSet || !isPathwayGoal(goalSet.key, input.goalKey)) {
    throw new ValidationError('Unknown pathway goal for that stage.', 'PATHWAY_INVALID');
  }
  const role = await assertPathwayAccess(input.actor, input.athleteId);
  const org = input.actor.organizationId;

  return withTransaction(async (tx) => {
    await lockAthlete(tx, org, input.athleteId);
    const existing = await tx.query(
      `select 1 from pilot.athlete_pathway_checkpoints
        where organization_id = $1 and athlete_id = $2 and goal_key = $3 and withdrawn_at is null`,
      [org, input.athleteId, input.goalKey],
    );
    if (existing.rows.length > 0) {
      throw new ValidationError('That goal is already confirmed.', 'PATHWAY_ALREADY_CONFIRMED');
    }
    const inserted = await tx.query(
      `insert into pilot.athlete_pathway_checkpoints
         (organization_id, confirmation_id, athlete_id, stage_key, goal_key, confirmed_by_account_id, confirmed_by_role, confirmed_at)
       values ($1, $2, $3, $4, $5, $6, $7, clock_timestamp())
       returning ${CHECKPOINT_FIELDS}`,
      [org, randomUUID(), input.athleteId, goalSet.key, input.goalKey, input.actor.accountId, role],
    );
    return inserted.rows[0] as unknown as PathwayCheckpointRow;
  });
}

/** Undoes a confirmation by stamping it withdrawn. */
export async function withdrawPathwayCheckpoint(input: {
  actor: ActorIdentity;
  athleteId: string;
  goalKey: string;
}): Promise<void> {
  const role = await assertPathwayAccess(input.actor, input.athleteId);
  const row = await queryOne<{ confirmation_id: string }>(
    `update pilot.athlete_pathway_checkpoints
        set withdrawn_at = clock_timestamp(), withdrawn_by_account_id = $4, withdrawn_by_role = $5
      where organization_id = $1 and athlete_id = $2 and goal_key = $3 and withdrawn_at is null
      returning confirmation_id`,
    [input.actor.organizationId, input.athleteId, input.goalKey, input.actor.accountId, role],
  );
  if (!row) throw new ValidationError('That goal is not currently confirmed.', 'PATHWAY_NOT_CONFIRMED');
}
