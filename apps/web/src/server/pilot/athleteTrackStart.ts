import { randomUUID } from 'node:crypto';

import { isMinor } from '@/src/lib/minorAge';

import { type ActorIdentity, assertActorCanAccessAthlete } from './access';
import { writePilotAuditEvent } from './audit';
import {
  DEVELOPMENT_BLOCK_WRITE_ROLES,
  developmentBlockShapeError,
  hasBlockWriteMembership,
  isCalendarDate,
} from './athleteDevelopmentBlocks';
import { withTransaction } from './db';
import { ForbiddenError, ValidationError } from './errors';
import { startableTrackFor } from './startableTracks';

// Starting an athlete on a training track (lane W6-TRK, TRK-2): one DRAFT
// development block per track block, written together, each carrying the track
// block it came from (source_track_block_id, TRK-1).
//
// A COACH'S PLAN FOR THE COACH TO EDIT, COMPUTING NOTHING: no progress,
// adherence or readiness. A family sees a block only once the coach sets it
// active (the family read shows active and completed only, OD-2026-10-08-006,
// A-Q20). The athlete's place in the plan and done marks are TRK-4 to TRK-7.
//
// WHO: an active membership in a DEVELOPMENT_BLOCK_WRITE_ROLES role in this
// organization (hasBlockWriteMembership) and an athlete the actor can reach
// (assertActorCanAccessAthlete, the same chokepoint the block write uses; an
// athlete it will not reach answers null, a hidden not-found).
//
// WHICH TRACKS: startableTracks.ts, one list. The track named must be the
// CURRENT version of a listed lineage and every block needs a week count.
//
// DATES ARE TARGETS: block one starts on the coach's date, each next block the
// day after the previous one's last day, a block of w weeks runs 7*w days.
// Order inside the plan is by position, not calendar date (Jason, 2026-11-28);
// nothing here moves a date when the athlete falls behind.
//
// THE TEXT: title is the track block's title. training_emphasis is required and
// is meant to be the coach's own words, so it starts as the track block's
// description, a draft the coach edits before activating (OVERWATCH, PR 2268);
// with no description it falls back to the title, the plan's own text.
//
// THE TICK: a listed track flagged carriesLoadOrTaper needs the coach's
// per-athlete tick for an athlete under 18 or with no date of birth (a missing
// date counts as under 18). It is a request field and is never stored.
//
// ONE START PER (ATHLETE, TRACK, START DATE): an identical second request
// returns the blocks already written and writes nothing; a start day that was
// never this start's day is a new start. Overlapping blocks are the coach's
// call. Two checks, in this order, each all or nothing:
//
//   1. THE ORIGINAL DAY (lane REDATE-1, 17C-F6 = 23E-F1; App Overwatch's
//      ruling on #2619 replaces "none matching is a new one" for this case).
//      Every block one start writes carries start_day, the day the coach sent,
//      and a re-date or a block edit never changes it. A start of this athlete
//      whose start_day is the day sent and that holds every block of the plan
//      is the same start, wherever its dates have moved since: it is returned
//      as it is now and nothing is written. Before this, re-sending the
//      original day after "Re-date the rest from today" matched nothing and
//      wrote a second full set. One found on that day with a block gone is
//      refused, as below.
//   2. THE DATES AS THEY ARE NOW, unchanged: it covers re-sending a start's
//      current (re-dated) day, and every start made before start_day existed
//      (null there; nothing was backfilled, OVERWATCH Q = A on #2619). A
//      block's dates can move, so (W6-FIX, Codex on #2271; OVERWATCH Q1 A on
//      #2289) every block matching is the same start, and some matching is
//      refused with nothing written, because that request cannot be told apart
//      from a new start and writing only the unmatched blocks made half a
//      second copy.
//
// Only the original day is kept: a day a start was re-dated to and then moved
// away from again matches neither check, and is a new start.
//
// ONE START ID PER START (lane TRK-1 follow-ups, READ-1 section 3b): every
// block one start writes carries the same start_id, made once here. The plan
// reads (athletePlanProgress.ts, athletePlanAdvance.ts) group a start by it, so
// deleting or re-dating another block never moves this start's blocks into
// another start. A repeat that returns the blocks already written writes no
// id or start day. The repeat check above reads start_day and start_id first
// (REDATE-1), then the dates as they are now.
//
// CHECKED AGAIN INSIDE THE WRITE (W6-FIX, Codex on #2271): the membership and
// the athlete are read again in the write transaction, each row share-locked
// to the commit, so a membership ended or an athlete deleted while this start
// waited is seen, and one ended or deleted after it waits for this commit. A
// coach reaches any live athlete of the gym (access.ts), so the live athlete
// row is the reach check here.
//
// MEDICAL HOLDS: a plan is not an entry. The contact gate (OD-2026-11-10-002)
// stays on the sessions issued from the plan; this module adds no refusal and
// reads and stores nothing medical.

const DAY_MS = 86_400_000;

export interface StartAthleteOnTrackInput {
  actor: ActorIdentity;
  athleteId: string;
  /** The track's id as Class plans shows it (the current version's track_id). */
  trackId: string;
  /** First day of block one, YYYY-MM-DD. */
  startsOn: string;
  /** The coach's per-athlete tick; only read for a flagged track and an athlete under 18 or with no date of birth. */
  loadTickAcknowledged?: boolean;
  /**
   * Weeks the coach typed, by track block id, for blocks whose plan has no week
   * count. Saved only as that athlete's block dates; the plan is never changed.
   */
  blockWeeks?: Readonly<Record<string, number>>;
}

export const MAX_TYPED_BLOCK_WEEKS = 52;

export interface BlockNeedingWeeks {
  track_block_id: string;
  block_order: number;
  title: string;
}

/** A refusal for blocks with no week count; carries those blocks so the screen can ask for them. */
export class TrackBlockWeeksNeededError extends ValidationError {
  constructor(
    message: string,
    readonly blocks: BlockNeedingWeeks[],
  ) {
    super(message, 'TRACK_BLOCK_WITHOUT_WEEKS');
  }
}

export interface StartedTrackBlock {
  block_id: string;
  source_track_block_id: string;
  block_order: number;
  title: string;
  training_emphasis: string;
  starts_on: string;
  ends_on: string;
  status: string;
}

export interface StartAthleteOnTrackResult {
  /** False when the same start already existed and nothing was written. */
  created: boolean;
  track_id: string;
  track_name: string;
  blocks: StartedTrackBlock[];
}

export interface TrackBlockForDates {
  block_order: number;
  weeks: number | null;
  /** Weeks the coach typed for this block; read only when weeks is null. */
  typed_weeks?: number | null;
}

export interface PlannedBlockDates {
  block_order: number;
  starts_on: string;
  ends_on: string;
}

function dayString(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Pure: the target window of each block, in block order. Block one starts on
 * startsOn; a block of w weeks covers 7*w days; the next starts the day after.
 * Refuses, by block, a block with no week count, and refuses a bad start date.
 */
export function planBlockDates(startsOn: string, blocks: readonly TrackBlockForDates[]): PlannedBlockDates[] {
  if (!isCalendarDate(startsOn)) {
    throw new ValidationError('starts_on must be a calendar date written as YYYY-MM-DD.', 'TRACK_START_INVALID');
  }
  const ordered = [...blocks].sort((a, b) => a.block_order - b.block_order);
  let cursor = Date.parse(`${startsOn}T00:00:00Z`);
  return ordered.map((block) => {
    const weeks = block.weeks ?? block.typed_weeks ?? null;
    if (weeks === null || !Number.isInteger(weeks) || weeks <= 0) {
      throw new ValidationError(
        `Block ${block.block_order} of this plan has no week count yet, so it cannot be dated. Add its weeks first.`,
        'TRACK_BLOCK_WITHOUT_WEEKS',
      );
    }
    const start = cursor;
    const end = start + (weeks * 7 - 1) * DAY_MS;
    cursor = end + DAY_MS;
    return { block_order: block.block_order, starts_on: dayString(start), ends_on: dayString(end) };
  });
}

interface TrackRow {
  track_id: string;
  lineage_id: string;
  name: string;
}

interface TrackBlockRow {
  track_block_id: string;
  block_order: number;
  title: string | null;
  weeks: number | null;
  description: string | null;
}

const BLOCK_RETURNING = `block_id, source_track_block_id, title, training_emphasis,
  starts_on::text as starts_on, ends_on::text as ends_on, status`;

export async function startAthleteOnTrack(
  input: StartAthleteOnTrackInput,
): Promise<StartAthleteOnTrackResult | null> {
  // Cheap refusals first, before anything is read about the roster.
  if (!isCalendarDate(input.startsOn ?? '')) {
    throw new ValidationError('starts_on must be a calendar date written as YYYY-MM-DD.', 'TRACK_START_INVALID');
  }
  if (!input.trackId?.trim()) {
    throw new ValidationError('Choose a class plan to start the athlete on.', 'TRACK_START_INVALID');
  }
  if (!(await hasBlockWriteMembership(input.actor.accountId, input.actor.organizationId))) {
    // One message for every denial reason, as the block write gives.
    throw new ForbiddenError(
      'This account may not author development blocks in this organization.',
      'DEVELOPMENT_BLOCK_CREATOR_NOT_PERMITTED',
    );
  }
  try {
    await assertActorCanAccessAthlete(input.actor, input.athleteId);
  } catch {
    return null;
  }

  const organizationId = input.actor.organizationId;

  return withTransaction(async (client) => {
    const membership = await client.query(
      `select 1 from pilot.organization_memberships
        where account_id = $1 and organization_id = $2 and active_flag = true and role = any($3::text[])
        for share`,
      [input.actor.accountId, organizationId, [...DEVELOPMENT_BLOCK_WRITE_ROLES]],
    );
    if (membership.rowCount === 0) {
      throw new ForbiddenError(
        'This account may not author development blocks in this organization.',
        'DEVELOPMENT_BLOCK_CREATOR_NOT_PERMITTED',
      );
    }
    // dob read only to decide adult or not; never returned. Text in SQL so a
    // driver Date cannot shift a birthday by a day.
    const athlete = await client.query<{ dob: string | null }>(
      `select to_char(dob, 'YYYY-MM-DD') as dob from pilot.athletes
        where organization_id = $1 and athlete_id = $2 and deleted_at is null
        for share`,
      [organizationId, input.athleteId],
    );
    if (athlete.rowCount === 0) return null;
    const dob = athlete.rows[0].dob;
    const athleteIsAdult = dob !== null && !isMinor(dob, new Date());

    const trackResult = await client.query<TrackRow>(
      `select track_id, lineage_id, name from pilot.training_tracks
        where organization_id = $1 and track_id = $2 and superseded_at is null and active`,
      [organizationId, input.trackId],
    );
    const track = trackResult.rows[0];
    const startable = track ? startableTrackFor(track.lineage_id) : null;
    if (!track || !startable) {
      throw new ValidationError('This class plan cannot be started on an athlete.', 'TRACK_NOT_STARTABLE');
    }
    if (startable.carriesLoadOrTaper && !athleteIsAdult && input.loadTickAcknowledged !== true) {
      throw new ValidationError(
        'This plan carries load or taper percentages. For an athlete under 18, or with no date of birth on file, tick the box to confirm.',
        'TRACK_NEEDS_LOAD_TICK',
      );
    }

    const blockResult = await client.query<TrackBlockRow>(
      `select track_block_id, block_order, title, weeks, details->>'description' as description
         from pilot.track_blocks
        where organization_id = $1 and track_id = $2
        order by block_order`,
      [organizationId, track.track_id],
    );
    if (blockResult.rows.length === 0) {
      throw new ValidationError('This class plan has no blocks to start.', 'TRACK_HAS_NO_BLOCKS');
    }
    // Typed weeks: only for a block the plan left uncounted, whole weeks in range.
    const typed = input.blockWeeks ?? {};
    const planIds = new Set(blockResult.rows.map((row) => row.track_block_id));
    for (const [id, value] of Object.entries(typed)) {
      const row = blockResult.rows.find((candidate) => candidate.track_block_id === id);
      if (!planIds.has(id) || !row || row.weeks !== null || !Number.isInteger(value) || value < 1 || value > MAX_TYPED_BLOCK_WEEKS) {
        throw new ValidationError(
          `Typed weeks are for blocks with no week count, as whole weeks from 1 to ${MAX_TYPED_BLOCK_WEEKS}.`,
          'TRACK_WEEKS_NOT_ALLOWED',
        );
      }
    }
    const needing = blockResult.rows.filter(
      (row) => (row.weeks === null || !Number.isInteger(row.weeks) || row.weeks <= 0) && typed[row.track_block_id] === undefined,
    );
    if (needing.length > 0) {
      throw new TrackBlockWeeksNeededError(
        'This plan has blocks with no week count. Type the weeks for each; they are saved on this athlete only.',
        needing.map((row) => ({
          track_block_id: row.track_block_id,
          block_order: row.block_order,
          title: row.title?.trim() || `Block ${row.block_order}`,
        })),
      );
    }
    const dates = planBlockDates(
      input.startsOn,
      blockResult.rows.map((row) => ({ ...row, typed_weeks: row.weeks === null ? typed[row.track_block_id] ?? null : null })),
    );
    const weeksTypedBlocks = blockResult.rows.filter((row) => row.weeks === null).length;

    // The same athlete started twice on the same plan on the same day at once
    // must not write twice: serialize on that triple, then look.
    await client.query('select pg_advisory_xact_lock(hashtext($1))', [
      `track-start:${organizationId}:${input.athleteId}:${track.lineage_id}:${input.startsOn}`,
    ]);

    // 1. THE ORIGINAL DAY (REDATE-1): the start, if any, that was started on
    // this day, found by its stored start_day and start id, not by dates.
    const trackBlockIds = blockResult.rows.map((trackBlock) => trackBlock.track_block_id);
    const sameDay = await client.query<Omit<StartedTrackBlock, 'block_order'> & { start_id: string }>(
      `select ${BLOCK_RETURNING}, start_id::text as start_id from pilot.athlete_development_blocks
        where organization_id = $1 and athlete_id = $2 and start_day = $3::date
          and start_id is not null and source_track_block_id = any($4::text[])
        order by created_at, block_id`,
      [organizationId, input.athleteId, input.startsOn, trackBlockIds],
    );
    if (sameDay.rows.length > 0) {
      const byStart = new Map<string, typeof sameDay.rows>();
      for (const row of sameDay.rows) {
        byStart.set(row.start_id, [...(byStart.get(row.start_id) ?? []), row]);
      }
      // Whole: one block for each block of the plan, each once.
      const whole = [...byStart.values()].find(
        (rows) =>
          rows.length === trackBlockIds.length &&
          trackBlockIds.every((id) => rows.filter((row) => row.source_track_block_id === id).length === 1),
      );
      if (!whole) {
        throw new ValidationError(
          'Part of this start was changed after it was made, so it cannot be told apart from a new start. Check Development blocks.',
          'TRACK_START_CHANGED',
        );
      }
      return {
        created: false,
        track_id: track.track_id,
        track_name: track.name,
        blocks: blockResult.rows.map((trackBlock) => {
          const row = whole.find((candidate) => candidate.source_track_block_id === trackBlock.track_block_id)!;
          return {
            block_id: row.block_id,
            source_track_block_id: row.source_track_block_id,
            block_order: trackBlock.block_order,
            title: row.title,
            training_emphasis: row.training_emphasis,
            starts_on: row.starts_on,
            ends_on: row.ends_on,
            status: row.status,
          };
        }),
      };
    }

    // 2. THE DATES AS THEY ARE NOW, as before.
    type Existing = Omit<StartedTrackBlock, 'block_order'> & { written_at: string };
    const existing: Array<Existing | undefined> = [];
    for (const [index, trackBlock] of blockResult.rows.entries()) {
      const found = await client.query<Existing>(
        `select ${BLOCK_RETURNING}, created_at::text as written_at from pilot.athlete_development_blocks
          where organization_id = $1 and athlete_id = $2 and source_track_block_id = $3
            and starts_on = $4::date
          order by created_at limit 1`,
        [organizationId, input.athleteId, trackBlock.track_block_id, dates[index].starts_on],
      );
      existing.push(found.rows[0]);
    }
    const matches = existing.filter((row): row is Existing => row !== undefined);
    // One start writes all its blocks in one transaction, so they share one
    // created_at; matches from two different starts are not this start.
    const oneStart = new Set(matches.map((row) => row.written_at)).size === 1;
    const matched = matches.length;
    if (matched === blockResult.rows.length && oneStart) {
      return {
        created: false,
        track_id: track.track_id,
        track_name: track.name,
        blocks: blockResult.rows.map((trackBlock, index) => {
          const row = existing[index]!;
          return {
            block_id: row.block_id,
            source_track_block_id: row.source_track_block_id,
            block_order: trackBlock.block_order,
            title: row.title,
            training_emphasis: row.training_emphasis,
            starts_on: row.starts_on,
            ends_on: row.ends_on,
            status: row.status,
          };
        }),
      };
    }
    if (matched > 0) {
      throw new ValidationError(
        'Part of this start was changed after it was made, so it cannot be told apart from a new start. Check Development blocks.',
        'TRACK_START_CHANGED',
      );
    }

    const blocks: StartedTrackBlock[] = [];
    let wrote = 0;
    const startId = randomUUID();
    for (const [index, trackBlock] of blockResult.rows.entries()) {
      const window = dates[index];

      const title = trackBlock.title?.trim() || `Block ${trackBlock.block_order}`;
      const emphasis = trackBlock.description?.trim() || title;
      const shapeError = developmentBlockShapeError({
        title,
        trainingEmphasis: emphasis,
        startsOn: window.starts_on,
        endsOn: window.ends_on,
        status: 'draft',
      });
      if (shapeError) {
        throw new ValidationError(shapeError, 'DEVELOPMENT_BLOCK_INVALID');
      }
      const inserted = await client.query<Omit<StartedTrackBlock, 'block_order'>>(
        `insert into pilot.athlete_development_blocks
           (organization_id, block_id, athlete_id, title, training_emphasis,
            starts_on, ends_on, status, created_by_account_id, source_track_block_id, start_id, start_day)
         values ($1, $2, $3, $4, $5, $6::date, $7::date, 'draft', $8, $9, $10::uuid, $11::date)
         returning ${BLOCK_RETURNING}`,
        [
          organizationId,
          randomUUID(),
          input.athleteId,
          title,
          emphasis,
          window.starts_on,
          window.ends_on,
          input.actor.accountId,
          trackBlock.track_block_id,
          startId,
          input.startsOn,
        ],
      );
      blocks.push({ ...inserted.rows[0], block_order: trackBlock.block_order });
      wrote += 1;
    }

    if (wrote > 0) {
      // Field names and counts only: no title, emphasis or date of birth.
      await writePilotAuditEvent(
        {
          event_type: 'create',
          actor_account_id: input.actor.accountId,
          actor_role: input.actor.role,
          organization_id: organizationId,
          entity_type: 'athlete_development_block',
          entity_id: blocks[0].block_id,
          details: {
            athlete_id: input.athleteId,
            action: 'start_on_track',
            track_id: track.track_id,
            blocks_written: wrote,
            weeks_typed_blocks: weeksTypedBlocks,
            fields: ['title', 'training_emphasis', 'starts_on', 'ends_on', 'status', 'source_track_block_id', 'start_id', 'start_day'],
          },
          shadow_mirror: false,
        },
        client,
      );
    }

    return { created: wrote > 0, track_id: track.track_id, track_name: track.name, blocks };
  });
}
