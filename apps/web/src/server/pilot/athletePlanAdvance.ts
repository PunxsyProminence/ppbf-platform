import type { PoolClient, QueryResultRow } from 'pg';

import { gymDayIso } from '@/src/lib/gymTime';

import { type ActorIdentity, assertActorCanAccessAthlete } from './access';
import { writePilotAuditEvent } from './audit';
import {
  type AthleteDevelopmentBlockRow,
  DEVELOPMENT_BLOCK_WRITE_ROLES,
  hasBlockWriteMembership,
} from './athleteDevelopmentBlocks';
import { query, withTransaction } from './db';
import { ForbiddenError, ValidationError } from './errors';

// The coach's two clicks on a started class plan (lane W6-TRK, TRK-6b):
//   * "Complete this block and open the next", and
//   * "Re-date the rest from today".
// Both are the coach's act and nothing here ever runs on its own (OVERWATCH,
// PR 2268, O-ADVANCE A and O-REDATE A): no mark, no date and no gap in the
// calendar completes a block or moves a target. A status change is what the
// family sees (OD-2026-10-08-006 A-Q20), so it is a click.
//
// THE PLAN'S BLOCKS. A started plan is the set of development blocks one start
// wrote, found as in athletePlanProgress.ts: the blocks that share a plan and a
// start number (the k-th block the athlete holds for a plan block, oldest first),
// in plan order. Either click names any block of the plan.
//
// COMPLETE AND OPEN THE NEXT applies the existing status path's checks (the
// membership floor and the athlete reach setDevelopmentBlockStatus applies)
// and then writes both status changes itself, on one transaction; see ONE
// CLICK AT A TIME below for why. It does not require every session to be marked: marks are the
// coach's statement and the coach may close a block early. The next block is the
// first block after this one in plan order that is not cancelled; it is opened
// only when it is still a draft, and an already active or completed block is left
// as it is. The next block is opened FIRST and this one completed second, so a
// failure between the two leaves two active blocks (overlap is allowed) rather
// than a plan with nothing active; running it again finishes the job.
//
// ONE CLICK AT A TIME (W6-FIX, Codex on #2276; OVERWATCH on #2292). Two
// clicks on adjacent blocks (two coaches, two tabs, a stale screen), a re-date,
// or a status change from the block screens could interleave, and a click that
// read the plan first could set a block another had just completed back to
// active. So both clicks lock the plan's block rows FOR UPDATE, in block-id
// order so two clicks cannot deadlock, read the plan again under the lock, and
// write on that same transaction: the next block opens only if it is still a
// draft. NOTHING INSIDE THE TRANSACTION BORROWS A SECOND POOL CONNECTION: the
// membership floor and the reach check run before it, and every statement in it
// runs on its own client. A transaction that held one connection while waiting
// for another could, ten at once, hold the whole pool and wait forever.
//
// WHO, AGAIN, UNDER THE LOCK (W6-FIX-2, Codex on #2292). The membership floor
// before the transaction is a pool read, and a click can then wait on the plan
// locks for as long as another write holds them. The status path this replaced
// re-read the membership right before each write, so both clicks read it again
// on their own client, after the plan locks and FOR SHARE, as the start path
// does (athleteTrackStart.ts): a membership turned off while the click waited
// gets no write, and one being turned off now waits for this click to finish.

interface PlanBlockRow {
  block_id: string;
  athlete_id: string;
  status: string;
  starts_on: string;
  ends_on: string;
  block_order: number;
  track_id: string;
  start_number: string;
}

export interface RedatedBlock {
  block_id: string;
  block_order: number;
  starts_on: string;
  ends_on: string;
}

function notPermitted(): ForbiddenError {
  return new ForbiddenError(
    'This account may not author development blocks in this organization.',
    'DEVELOPMENT_BLOCK_CREATOR_NOT_PERMITTED',
  );
}

async function assertMayWrite(actor: ActorIdentity): Promise<void> {
  if (!(await hasBlockWriteMembership(actor.accountId, actor.organizationId))) throw notPermitted();
}

/** The plan the named block belongs to, in plan order, with the named block's own row. Null when it is not reachable. */
type Run = <T extends QueryResultRow>(text: string, params: unknown[]) => Promise<T[]>;

async function loadPlan(
  actor: ActorIdentity,
  blockId: string,
  run: Run,
): Promise<{ named: PlanBlockRow; blocks: PlanBlockRow[] } | null> {
  const athlete = await run<{ athlete_id: string }>(
    `select athlete_id from pilot.athlete_development_blocks where organization_id = $1 and block_id = $2`,
    [actor.organizationId, blockId],
  );
  if (athlete.length === 0) return null;
  try {
    await assertActorCanAccessAthlete(actor, athlete[0].athlete_id);
  } catch {
    return null;
  }
  return planRows(actor.organizationId, athlete[0].athlete_id, blockId, run);
}

/** The plan's rows, read with `run` only (no reach check, no other connection). */
async function planRows(
  organizationId: string,
  athleteId: string,
  blockId: string,
  run: Run,
): Promise<{ named: PlanBlockRow; blocks: PlanBlockRow[] }> {
  const rows = await run<PlanBlockRow>(
    `select d.block_id, d.athlete_id, d.status, d.starts_on::text as starts_on, d.ends_on::text as ends_on,
            b.block_order, b.track_id,
            row_number() over (partition by d.source_track_block_id order by d.created_at, d.block_id)::text as start_number
       from pilot.athlete_development_blocks d
       join pilot.track_blocks b
         on b.organization_id = d.organization_id and b.track_block_id = d.source_track_block_id
      where d.organization_id = $1 and d.athlete_id = $2 and d.source_track_block_id is not null`,
    [organizationId, athleteId],
  );
  const named = rows.find((row) => row.block_id === blockId);
  if (!named) {
    throw new ValidationError('This block was not started from a class plan.', 'BLOCK_NOT_FROM_PLAN');
  }
  const blocks = rows
    .filter((row) => row.track_id === named.track_id && row.start_number === named.start_number)
    .sort((a, b) => a.block_order - b.block_order);
  return { named, blocks };
}

const readPlan: Run = (text, params) => query(text, params);

/** The row the existing status path returns (athleteDevelopmentBlocks.ts FIELDS), so the answer keeps its shape. */
const BLOCK_FIELDS = `organization_id, block_id, athlete_id, title, training_emphasis,
  starts_on::text as starts_on, ends_on::text as ends_on, status,
  target_competition_id, target_wrestling_event_id,
  created_by_account_id, created_at, updated_at`;

/**
 * Locks the plan's block rows on `client` (block-id order), re-reads the
 * actor's write membership under the lock, and reads the plan again. Throws
 * the pre-check's refusal when the membership is gone; null when the named
 * block is gone or no longer live.
 */
async function lockAndReadPlan(
  client: PoolClient,
  actor: ActorIdentity,
  found: { named: PlanBlockRow; blocks: PlanBlockRow[] },
  blockId: string,
): Promise<{ named: PlanBlockRow; blocks: PlanBlockRow[] } | null> {
  const organizationId = actor.organizationId;
  await client.query(
    `select block_id from pilot.athlete_development_blocks
      where organization_id = $1 and block_id = any($2::text[])
      order by block_id for update`,
    [organizationId, found.blocks.map((block) => block.block_id)],
  );
  // The membership, read on this client after the wait for the plan locks.
  const membership = await client.query(
    `select 1 from pilot.organization_memberships
      where account_id = $1 and organization_id = $2 and active_flag = true and role = any($3::text[])
      for share`,
    [actor.accountId, organizationId, [...DEVELOPMENT_BLOCK_WRITE_ROLES]],
  );
  if (membership.rowCount === 0) throw notPermitted();
  // The athlete, read on this client: one deleted since the reach check gets no write.
  const live = await client.query(
    `select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [organizationId, found.named.athlete_id],
  );
  if (live.rowCount === 0) return null;
  return planRows(organizationId, found.named.athlete_id, blockId, async (text, params) => (await client.query(text, params)).rows);
}

/** Completes the named block and opens the next one in the plan. Null for an unreachable block. */
export async function completeBlockAndOpenNext(
  actor: ActorIdentity,
  blockId: string,
): Promise<{ completed: AthleteDevelopmentBlockRow; opened: AthleteDevelopmentBlockRow | null } | null> {
  if (!blockId?.trim()) throw new ValidationError('Name the block to complete.', 'PLAN_ADVANCE_INVALID');
  await assertMayWrite(actor);
  const found = await loadPlan(actor, blockId, readPlan);
  if (!found) return null;

  return withTransaction(async (client) => {
    const plan = await lockAndReadPlan(client, actor, found, blockId);
    if (!plan) return null;
    if (plan.named.status === 'cancelled') {
      throw new ValidationError('A cancelled block cannot be completed.', 'BLOCK_CANCELLED');
    }

    const next = plan.blocks.find((block) => block.block_order > plan.named.block_order && block.status !== 'cancelled');
    let opened: AthleteDevelopmentBlockRow | null = null;
    if (next && next.status === 'draft') {
      const result = await client.query<AthleteDevelopmentBlockRow>(
        `update pilot.athlete_development_blocks set status = 'active', updated_at = now()
          where organization_id = $1 and block_id = $2 and status = 'draft'
          returning ${BLOCK_FIELDS}`,
        [actor.organizationId, next.block_id],
      );
      opened = result.rows[0] ?? null;
    }
    const completed = await client.query<AthleteDevelopmentBlockRow>(
      `update pilot.athlete_development_blocks set status = 'completed', updated_at = now()
        where organization_id = $1 and block_id = $2
        returning ${BLOCK_FIELDS}`,
      [actor.organizationId, blockId],
    );
    if (!completed.rows[0]) return null;

    // Field name only: no status value, date or title in the audit row.
    await writePilotAuditEvent(
      {
        event_type: 'update',
        actor_account_id: actor.accountId,
        actor_role: actor.role,
        organization_id: actor.organizationId,
        entity_type: 'athlete_development_block',
        entity_id: blockId,
        details: { athlete_id: plan.named.athlete_id, action: 'complete_block_open_next', fields: ['status'] },
        shadow_mirror: false,
      },
      client,
    );
    return { completed: completed.rows[0], opened };
  });
}

/** Shifts the remaining blocks of the plan so the first starts today. Null for an unreachable block. */
export async function redateRestFromToday(
  actor: ActorIdentity,
  blockId: string,
): Promise<{ blocks: RedatedBlock[] } | null> {
  if (!blockId?.trim()) throw new ValidationError('Name a block of the plan to re-date.', 'PLAN_ADVANCE_INVALID');
  const today = gymDayIso();
  if (today === null) {
    throw new ValidationError('Today\'s date could not be worked out.', 'PLAN_ADVANCE_INVALID');
  }
  await assertMayWrite(actor);
  // The reach check runs here, before the transaction takes its connection.
  const found = await loadPlan(actor, blockId, readPlan);
  if (!found) return null;

  return withTransaction(async (client) => {
    // LOCK THE PLAN'S BLOCKS, THEN READ AGAIN. Two near-simultaneous clicks (two
    // coaches, two tabs, a retried request) would each read the same dates and
    // each apply the same shift, moving the plan twice. The row locks (taken in a
    // fixed order, so two clicks cannot deadlock) make the second wait for the
    // first to commit; reading the plan again under the lock means the second sees
    // the moved dates, finds its first block already starts today, and is refused.
    const plan = await lockAndReadPlan(client, actor, found, blockId);
    if (!plan) return null;
    const remaining = plan.blocks.filter((block) => block.status === 'draft' || block.status === 'active');
    if (remaining.length === 0) {
      throw new ValidationError('This plan has no draft or active block left to re-date.', 'REDATE_NOTHING_TO_MOVE');
    }
    const shift = await client.query<{ days: number }>(`select ($1::date - $2::date)::int as days`, [today, remaining[0].starts_on]);
    const days = shift.rows[0].days;
    if (days <= 0) {
      throw new ValidationError('The next block already starts today or later, so there is nothing to move.', 'REDATE_NOTHING_TO_MOVE');
    }

    const moved = await client.query<RedatedBlock>(
      `update pilot.athlete_development_blocks d
          set starts_on = d.starts_on + $3::int, ends_on = d.ends_on + $3::int, updated_at = now()
         from pilot.track_blocks b
        where d.organization_id = $1 and d.block_id = any($2::text[]) and d.status in ('draft', 'active')
          and b.organization_id = d.organization_id and b.track_block_id = d.source_track_block_id
        returning d.block_id, b.block_order, d.starts_on::text as starts_on, d.ends_on::text as ends_on`,
      [actor.organizationId, remaining.map((block) => block.block_id), days],
    );
    await writePilotAuditEvent(
      {
        event_type: 'update',
        actor_account_id: actor.accountId,
        actor_role: actor.role,
        organization_id: actor.organizationId,
        entity_type: 'athlete_development_block',
        entity_id: blockId,
        details: { athlete_id: plan.named.athlete_id, action: 'redate_rest_of_plan', fields: ['starts_on', 'ends_on'] },
        shadow_mirror: false,
      },
      client,
    );
    return { blocks: moved.rows.sort((a, b) => a.block_order - b.block_order) };
  });
}
