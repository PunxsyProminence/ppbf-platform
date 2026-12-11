import { gymDayIso } from '@/src/lib/gymTime';

import { type ActorIdentity, assertActorCanAccessAthlete } from './access';
import { writePilotAuditEvent } from './audit';
import { hasBlockWriteMembership, isCalendarDate } from './athleteDevelopmentBlocks';
import { queryOne, withTransaction } from './db';
import { ForbiddenError, ValidationError } from './errors';

// The coach's marks on a started training plan (lane W6-TRK, TRK-5): mark one
// session of an athlete's plan block DONE or SKIPPED, change a mark, or take it
// back. Stored in pilot.athlete_track_session_progress (TRK-4).
//
// A COACH'S STATEMENT, NOTHING INFERRED, NOTHING COUNTED (OVERWATCH, PR 2268,
// O-DONE A; Jason, 2026-11-28, "A: Facts only"). Nothing here reads a mark off
// an issued workout, attendance or a log, and nothing here adds marks up. The
// athlete's place in a plan is the first session in plan order with no mark;
// that read is a later step and derives from these rows.
//
// NO FREE TEXT. A reason for a skip could name an injury, a medical hold or a
// family matter about a child, so there is no field for one, here or in the
// table. A restricted athlete's sparring-level day is marked skipped like any
// other; the contact gate (OD-2026-11-10-002) stays on the issue path.
//
// WHO. The same people who may author a development block: an active
// membership in a DEVELOPMENT_BLOCK_WRITE_ROLES role in this organization
// (hasBlockWriteMembership), and an athlete the actor can reach. A block the
// actor cannot reach answers null, the hidden not-found the block read gives, so
// this path cannot be used to find out that a block exists.
//
// WHAT THE KEYS CANNOT SAY, SAID HERE (TRK-4's migration names both):
//   * the session must be one of the sessions of the plan block this
//     development block was started from, not another block's and not another
//     plan's;
//   * an issued workout named on a mark must have been issued to this block's
//     athlete. It is a reference for the coach to follow, never proof the
//     session was done.
//
// MARKED ON is a calendar day the coach states, and cannot be after today's gym
// day: "done" for a day that has not happened is not true.

export const TRACK_MARK_STATES = ['done', 'skipped'] as const;
export type TrackMarkState = (typeof TRACK_MARK_STATES)[number];

export interface TrackSessionMark {
  block_id: string;
  block_session_id: string;
  state: TrackMarkState;
  marked_on: string;
  issue_id: string | null;
  updated_at: string;
}

export interface MarkTrackSessionInput {
  actor: ActorIdentity;
  blockId: string;
  blockSessionId: string;
  state: string;
  markedOn: string;
  issueId?: string | null;
}

export interface UnmarkTrackSessionInput {
  actor: ActorIdentity;
  blockId: string;
  blockSessionId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELDS_WRITTEN = ['state', 'marked_on', 'issue_id'];

interface BlockRow {
  athlete_id: string;
  status: string;
  source_track_block_id: string | null;
}

async function assertMayWrite(actor: ActorIdentity): Promise<void> {
  if (!(await hasBlockWriteMembership(actor.accountId, actor.organizationId))) {
    // One message for every denial reason, as the block write gives.
    throw new ForbiddenError(
      'This account may not author development blocks in this organization.',
      'DEVELOPMENT_BLOCK_CREATOR_NOT_PERMITTED',
    );
  }
}

/** The block, or null when it is not in this organization or its athlete is not one the actor reaches. */
async function reachableBlock(actor: ActorIdentity, blockId: string): Promise<BlockRow | null> {
  const block = await queryOne<BlockRow>(
    `select athlete_id, status, source_track_block_id from pilot.athlete_development_blocks
      where organization_id = $1 and block_id = $2`,
    [actor.organizationId, blockId],
  );
  if (!block) return null;
  try {
    await assertActorCanAccessAthlete(actor, block.athlete_id);
  } catch {
    return null;
  }
  return block;
}

export async function markTrackSession(input: MarkTrackSessionInput): Promise<TrackSessionMark | null> {
  if (!(TRACK_MARK_STATES as readonly string[]).includes(input.state)) {
    throw new ValidationError('A session is marked done or skipped.', 'TRACK_MARK_INVALID');
  }
  if (!isCalendarDate(input.markedOn ?? '')) {
    throw new ValidationError('marked_on must be a calendar date written as YYYY-MM-DD.', 'TRACK_MARK_INVALID');
  }
  const today = gymDayIso();
  if (today !== null && input.markedOn > today) {
    throw new ValidationError('A session cannot be marked for a day that has not happened yet.', 'TRACK_MARK_INVALID');
  }
  const issueId = input.issueId ?? null;
  if (issueId !== null && !UUID.test(issueId)) {
    throw new ValidationError('The issued workout is not a valid reference.', 'TRACK_MARK_INVALID');
  }
  if (!input.blockId?.trim() || !input.blockSessionId?.trim()) {
    throw new ValidationError('Name the block and the session to mark.', 'TRACK_MARK_INVALID');
  }
  await assertMayWrite(input.actor);

  const block = await reachableBlock(input.actor, input.blockId);
  if (!block) return null;
  if (block.source_track_block_id === null) {
    throw new ValidationError('This block was not started from a class plan, so it has no sessions to mark.', 'BLOCK_NOT_FROM_PLAN');
  }
  if (block.status === 'cancelled') {
    throw new ValidationError('A cancelled block cannot be marked.', 'BLOCK_CANCELLED');
  }

  const organizationId = input.actor.organizationId;
  return withTransaction(async (client) => {
    const inBlock = await client.query(
      `select 1 from pilot.track_block_sessions s
         join pilot.track_blocks b
           on b.organization_id = s.organization_id and b.track_id = s.track_id and b.block_order = s.block_order
        where s.organization_id = $1 and s.block_session_id = $2 and b.track_block_id = $3`,
      [organizationId, input.blockSessionId, block.source_track_block_id],
    );
    if (inBlock.rowCount === 0) {
      throw new ValidationError('That session is not one of this block\'s sessions.', 'SESSION_NOT_IN_BLOCK');
    }
    if (issueId !== null) {
      const issued = await client.query(
        `select 1 from pilot.workout_issues where organization_id = $1 and issue_id = $2 and athlete_id = $3`,
        [organizationId, issueId, block.athlete_id],
      );
      if (issued.rowCount === 0) {
        // One answer for "no such issue" and "someone else's", so it cannot be probed.
        throw new ValidationError('That issued workout is not this athlete\'s.', 'ISSUE_NOT_FOR_ATHLETE');
      }
    }

    const written = await client.query<TrackSessionMark & { inserted: boolean }>(
      `insert into pilot.athlete_track_session_progress
         (organization_id, block_id, block_session_id, state, marked_on, marked_by_account_id, issue_id)
       values ($1, $2, $3, $4, $5::date, $6, $7)
       on conflict (organization_id, block_id, block_session_id) do update
         set state = excluded.state, marked_on = excluded.marked_on,
             marked_by_account_id = excluded.marked_by_account_id,
             -- A re-mark keeps the saved link unless the coach names another (26D-F5).
             issue_id = coalesce(excluded.issue_id, pilot.athlete_track_session_progress.issue_id),
             updated_at = now()
       returning block_id, block_session_id, state, marked_on::text as marked_on, issue_id,
                 updated_at::text as updated_at, (xmax = 0) as inserted`,
      [organizationId, input.blockId, input.blockSessionId, input.state, input.markedOn, input.actor.accountId, issueId],
    );
    const { inserted, ...mark } = written.rows[0];
    // Field names only: no state, day or issue id in the audit row.
    await writePilotAuditEvent(
      {
        event_type: inserted ? 'create' : 'update',
        actor_account_id: input.actor.accountId,
        actor_role: input.actor.role,
        organization_id: organizationId,
        entity_type: 'athlete_track_session_progress',
        entity_id: input.blockId,
        details: { athlete_id: block.athlete_id, action: 'mark_track_session', fields: FIELDS_WRITTEN },
        shadow_mirror: false,
      },
      client,
    );
    return mark;
  });
}

/** Takes a mark back. `removed` is false when there was none, which is not an error. Null for an unreachable block. */
export async function unmarkTrackSession(input: UnmarkTrackSessionInput): Promise<{ removed: boolean } | null> {
  if (!input.blockId?.trim() || !input.blockSessionId?.trim()) {
    throw new ValidationError('Name the block and the session to take the mark off.', 'TRACK_MARK_INVALID');
  }
  await assertMayWrite(input.actor);
  const block = await reachableBlock(input.actor, input.blockId);
  if (!block) return null;

  const organizationId = input.actor.organizationId;
  return withTransaction(async (client) => {
    const deleted = await client.query(
      `delete from pilot.athlete_track_session_progress
        where organization_id = $1 and block_id = $2 and block_session_id = $3`,
      [organizationId, input.blockId, input.blockSessionId],
    );
    const removed = (deleted.rowCount ?? 0) > 0;
    if (removed) {
      await writePilotAuditEvent(
        {
          event_type: 'update',
          actor_account_id: input.actor.accountId,
          actor_role: input.actor.role,
          organization_id: organizationId,
          entity_type: 'athlete_track_session_progress',
          entity_id: input.blockId,
          details: { athlete_id: block.athlete_id, action: 'unmark_track_session', fields: FIELDS_WRITTEN },
          shadow_mirror: false,
        },
        client,
      );
    }
    return { removed };
  });
}
