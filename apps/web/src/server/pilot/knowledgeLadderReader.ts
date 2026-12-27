// SHADOW build item 16: the knowledge ladder READER. Reads the snapshots and supersessions item 13 stores
// (infra/azure/pilot_slice_postgres_knowledge_ladder_migration.sql) and says, for each CURRENT snapshot, whether it COUNTS
// and, when it does not, why. It writes nothing and decides nothing; it does not depend on item 14's writer.
//
// RULINGS (OD-2026-12-20-004, OD-2026-12-20-001):
// - D23: "only `established`, under the bar in force and from a current snapshot" counts. Decided by the database's own
//   D23 function, pilot.knowledge_ladder_established_in_context (migration :168-190), so the reader and item 15's
//   confirmation can never disagree. The reason codes beside it are worked out from the same rows; a snapshot counts
//   only when the function says so AND no reason applies, and one the function refuses with no reason found is still
//   not counted (NOT_IN_CONTEXT): fail closed.
// - D5: the lesson bar waits. A lesson row never counts here (LESSON_BAR_HELD), whatever it carries. The v2 bar
//   can now be ratified; this hold is lifted by its own later change (audit item 19), not by that.
// - D1 and D3: states only, in the existing ids (policy_kind, tier, snapshot, intervention and outcome ids). Never
//   returned: a lesson label word, ruling C's verdict or either test's own (no component "effect"), the evaluation
//   JSON, the admitted report ids, the bar ids. The page's words are product UI (U3), not this module's.
//
// CURRENT ROWS ONLY (SIA-24): a snapshot a supersession names is replaced (migration :14-15) and is not read, so replaced rows
// never use up the limit. Both sides of a fork are current and both are read; the older pattern row says NEWER_SNAPSHOT.
// Replaced rows stay in the table; a reader that needs one (the snapshot current when an intervention began, the SIA-23
// ruling) reads it there.
//
// STAFF ONLY, SCOPED ON THE SERVER: coach, organization admin (and its legacy alias admin) of the caller's own gym,
// from the session (principal.organizationId), never from the request. Athletes, parents, volunteers, staff, the board
// and the platform owner are refused before anything is read (release gate (b) of #2967). A soft-deleted athlete's
// rows are left out, as the coach scope leaves them out (shadowReadModels.ts resolveAthleteScope).
//
// NO LOCKS AGAINST THE WRITER: one plain SELECT. It takes no advisory lock (the writer's subject lock, migration
// :139-152), no FOR SHARE or FOR UPDATE (the guard's athlete, bar and report row locks, :234-272), and runs under
// whatever isolation its caller has: the READ COMMITTED rule (:154-166) binds writes only. A plain read takes
// AccessShareLock on the tables, which only DDL conflicts with, so it neither waits for an open ladder write nor
// holds one back. One statement is one snapshot of the database, so a snapshot and its supersessions are read
// together and D23 is never judged on half a write.
//
// BEHIND A SWITCH, OFF BY DEFAULT: PPBF_KNOWLEDGE_LADDER_READER_ENABLED=true turns it on (App Overwatch's call). Off,
// /api/pilot/shadow/knowledge-projection answers exactly as it did before this module.

import type { PilotRole } from './contracts';
import { query } from './db';
import { roleEquals } from './roleAlias';

export const KNOWLEDGE_LADDER_READER_SWITCH = 'PPBF_KNOWLEDGE_LADDER_READER_ENABLED';

/** Off unless the variable is exactly 'true'. */
export function isKnowledgeLadderReaderEnabled(): boolean {
  return process.env[KNOWLEDGE_LADDER_READER_SWITCH] === 'true';
}

/** Gym staff: the roles #2967's release gate (b) names. Not the platform owner (access.ts refuses it athlete records). */
export const KNOWLEDGE_LADDER_READ_ROLES: readonly PilotRole[] = ['coach', 'organization_admin', 'admin'];

export function isKnowledgeLadderReader(role: PilotRole): boolean {
  return KNOWLEDGE_LADDER_READ_ROLES.some((allowed) => roleEquals(role, allowed));
}

/** Why a snapshot does not count. Codes, not copy. */
export const KNOWLEDGE_LADDER_REASONS = [
  'TIER_NOT_ESTABLISHED', // D23: `pattern`, `emerging` or no tier never counts
  'SUPERSEDED', // a later snapshot replaced it. No longer returned: a replaced row is not read (SIA-24). Kept for the page's copy (#2993)
  'NEWER_SNAPSHOT', // a newer unreplaced snapshot of the same athlete and behaviour stands beside it (the fork rule)
  'PATTERN_BAR_NOT_IN_FORCE', // the pattern bar it was judged by is no longer in force
  'CALIBRATION_BAR_NOT_IN_FORCE', // no calibration bar, or the one it was judged by is no longer in force
  'NOT_IN_CONTEXT', // the database's D23 function refuses it and none of the above was found: fail closed
  'LESSON_BAR_HELD', // D5: lessons never count until this hold is lifted, after the v2 bar is ratified (audit item 19)
] as const;
export type KnowledgeLadderReason = (typeof KNOWLEDGE_LADDER_REASONS)[number];

export interface KnowledgeLadderState {
  snapshot_id: string;
  policy_kind: 'pattern_formation' | 'athlete_lesson';
  athlete_id: string;
  behaviour_key: string;
  /** A pattern snapshot's tier (tiers.ts ids); null for a lesson. */
  tier: 'emerging' | 'pattern' | 'established' | null;
  /** A lesson's ids (D3); null for a pattern. */
  pattern_snapshot_id: string | null;
  intervention_id: string | null;
  outcome_id: string | null;
  counted: boolean;
  /** Empty exactly when counted. */
  reasons: KnowledgeLadderReason[];
  created_at: string;
}

export interface KnowledgeLadderRead {
  items: KnowledgeLadderState[];
  /** More current snapshots exist than were read (newest first, KNOWLEDGE_LADDER_READ_LIMIT). */
  truncated: boolean;
}

export const KNOWLEDGE_LADDER_READ_LIMIT = 500;

interface LadderRow {
  snapshot_id: string;
  policy_kind: 'pattern_formation' | 'athlete_lesson';
  athlete_id: string;
  behaviour_key: string;
  tier: 'emerging' | 'pattern' | 'established' | null;
  pattern_snapshot_id: string | null;
  intervention_id: string | null;
  outcome_id: string | null;
  created_at: Date | string;
  in_context: boolean;
  newer: boolean;
  bar_in_force: boolean;
  calibration_in_force: boolean;
}

// One statement. Only the columns below leave the database; the D23 function is called on pattern rows only.
const LADDER_SQL = `
  select s.snapshot_id::text as snapshot_id, s.policy_kind, s.athlete_id, s.behaviour_key, s.tier,
         s.pattern_snapshot_id::text as pattern_snapshot_id, s.intervention_id, s.outcome_id, s.created_at,
         case when s.policy_kind = 'pattern_formation'
              then pilot.knowledge_ladder_established_in_context(s.organization_id, s.snapshot_id) else false end as in_context,
         exists (select 1 from pilot.knowledge_ladder_snapshots o
                  where o.organization_id = s.organization_id and o.athlete_id = s.athlete_id and o.behaviour_key = s.behaviour_key
                    and o.policy_kind = s.policy_kind and o.ladder_sequence > s.ladder_sequence
                    and not exists (select 1 from pilot.knowledge_ladder_supersessions y
                                     where y.organization_id = o.organization_id and y.superseded_snapshot_id = o.snapshot_id)) as newer,
         exists (select 1 from pilot.learning_policies p
                  where p.organization_id = s.organization_id and p.policy_id = s.policy_id and p.status = 'active') as bar_in_force,
         exists (select 1 from pilot.learning_policies p
                  where p.organization_id = s.organization_id and p.policy_id = s.calibration_policy_id and p.status = 'active')
           as calibration_in_force
    from pilot.knowledge_ladder_snapshots s
    join pilot.athletes a on a.organization_id = s.organization_id and a.athlete_id = s.athlete_id and a.deleted_at is null
   where s.organization_id = $1
     and not exists (select 1 from pilot.knowledge_ladder_supersessions x
                      where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id)
   order by s.ladder_sequence desc
   limit $2`;

function stateOf(row: LadderRow): KnowledgeLadderState {
  const reasons: KnowledgeLadderReason[] = [];
  let counted = false;
  if (row.policy_kind === 'pattern_formation') {
    if (row.tier !== 'established') reasons.push('TIER_NOT_ESTABLISHED');
    if (row.newer) reasons.push('NEWER_SNAPSHOT');
    if (!row.bar_in_force) reasons.push('PATTERN_BAR_NOT_IN_FORCE');
    if (!row.calibration_in_force) reasons.push('CALIBRATION_BAR_NOT_IN_FORCE');
    if (!row.in_context && reasons.length === 0) reasons.push('NOT_IN_CONTEXT');
    counted = row.in_context && reasons.length === 0;
  } else {
    reasons.push('LESSON_BAR_HELD');
  }
  const pattern = row.policy_kind === 'pattern_formation';
  return {
    snapshot_id: row.snapshot_id,
    policy_kind: row.policy_kind,
    athlete_id: row.athlete_id,
    behaviour_key: row.behaviour_key,
    tier: pattern ? row.tier : null,
    pattern_snapshot_id: pattern ? null : row.pattern_snapshot_id,
    intervention_id: pattern ? null : row.intervention_id,
    outcome_id: pattern ? null : row.outcome_id,
    counted,
    reasons,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

/**
 * The caller's gym's knowledge ladder, newest first: each current snapshot's state and, when it does not count, why.
 * Refuses anyone but gym staff before reading anything.
 */
export async function readKnowledgeLadderStates(actor: { organizationId: string; role: PilotRole }): Promise<KnowledgeLadderRead> {
  if (!isKnowledgeLadderReader(actor.role) || !actor.organizationId) throw new Error('Forbidden: role not allowed');
  const rows = await query<LadderRow>(LADDER_SQL, [actor.organizationId, KNOWLEDGE_LADDER_READ_LIMIT + 1]);
  return {
    items: rows.slice(0, KNOWLEDGE_LADDER_READ_LIMIT).map(stateOf),
    truncated: rows.length > KNOWLEDGE_LADDER_READ_LIMIT,
  };
}
