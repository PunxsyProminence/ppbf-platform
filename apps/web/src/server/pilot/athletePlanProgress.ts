import { type ActorIdentity, assertActorCanAccessAthlete } from './access';
import { hasBlockWriteMembership } from './athleteDevelopmentBlocks';
import { query } from './db';
import { ForbiddenError } from './errors';

// Where an athlete is in each plan the coach started them on (lane W6-TRK,
// TRK-6a): for each started plan, its blocks in order, each block's sessions in
// order with the coach's mark on them, the NEXT session, the last day a mark was
// made, and the blocks' target days. Read only.
//
// FACTS ONLY (Jason, 2026-11-28, "A: Facts only (Recommended)"). Nothing here
// is counted, scored or judged: no percent complete, no number of sessions done
// or left, no "behind", no lateness of any kind. The shape below carries none,
// and the test pins the exact keys. A caller that adds the arrays up is doing
// arithmetic this module does not offer and does not vouch for.
//
// THE PLACE IS DERIVED, NEVER STORED. The next session is the first session, in
// plan order (block order, then ordinal), with no mark. A skipped session counts
// as passed, because skipping is the coach saying that one is not coming back.
// A cancelled block's sessions are not offered, and a completed block's unmarked sessions read as skipped (derived, not written), so the next session is in a later block, a block that lists no session
// has nothing to offer, and the calendar plays no part: the days on a block are
// targets, not locks, and the coach's marks are what move an athlete along.
//
// ONE ENTRY PER START. An athlete can be started on the same plan more than
// once; each start wrote its own set of blocks, so two starts read as two
// entries that never share a mark. Which blocks are one start is
// STARTED_PLAN_BLOCKS below, shared with athletePlanAdvance.ts: the start id
// the start path stores on every block of one start (lane TRK-1 follow-ups,
// READ-1 section 3b) where it is set, and, for a block written before that
// column existed, the computed start as before (the k-th such block the
// athlete holds for a given plan block, oldest first, belongs to start k).
//
// IN THE ORDER THEY WERE STARTED (W6-FIX, Codex on #2275 and #2280). The
// starts come back oldest first: by the earliest time any of a start's blocks
// was written, which also orders starts made on two versions of the plan
// (version ids say nothing about when). The start number is a number in the
// query, so start 10 follows start 9. The time is used only to order and is
// not in the answer.
//
// WHO. Block authors only: an active membership in a development-block writing
// role (the floor the marks write uses) and an athlete the actor can reach. An
// athlete this actor does not reach answers null, the hidden not-found. No
// family route reads this; the family sees blocks once active, as before.

export type PlanMarkState = 'done' | 'skipped';

/** `withdrawn`: the gym has withdrawn the template, so it cannot be issued. */
export interface PlanTemplate {
  template_id: string;
  name: string;
  withdrawn: boolean;
}

export interface PlanSession {
  block_session_id: string;
  ordinal: number;
  week: number;
  day: string;
  /** The workout template the session names, by its current version, or null when the gym has none. */
  template: PlanTemplate | null;
  /**
   * The coach's mark, or null when there is none. In a block the coach has
   * completed, a session with no mark reads 'skipped' with marked_on null: derived
   * here, never written (OD-2026-11-28-012 ruling 3; Overwatch ruling on #2639).
   */
  state: PlanMarkState | null;
  marked_on: string | null;
  issue_id: string | null;
}

export interface PlanBlock {
  block_id: string;
  block_order: number;
  title: string;
  status: string;
  starts_on: string;
  ends_on: string;
  sessions: PlanSession[];
}

export interface PlanNextSession {
  block_id: string;
  block_order: number;
  block_session_id: string;
  ordinal: number;
  week: number;
  day: string;
  template: PlanTemplate | null;
}

export interface StartedPlan {
  track_id: string;
  /** The id the plan keeps in every version, so a start made on an older version of the plan is still this plan. */
  track_lineage_id: string;
  track_name: string;
  /** 1 for the first start of this plan for this athlete, 2 for the next, and so on. */
  start_number: number;
  blocks: PlanBlock[];
  /** The first session with no mark, or null when every offered session has one. */
  next: PlanNextSession | null;
  /** The latest day any session of this start was marked, or null when none was. */
  last_marked_on: string | null;
}

export interface AthletePlanProgress {
  athlete_id: string;
  plans: StartedPlan[];
}

interface BlockRow {
  block_id: string;
  title: string;
  status: string;
  starts_on: string;
  ends_on: string;
  track_id: string;
  track_lineage_id: string;
  track_name: string;
  block_order: number;
  start_number: number;
  created_at: Date;
}

interface SessionRow {
  track_id: string;
  block_order: number;
  block_session_id: string;
  ordinal: number;
  week: number;
  day: string;
  template_id: string | null;
  template_name: string | null;
  template_active: boolean | null;
}

interface MarkRow {
  block_id: string;
  block_session_id: string;
  state: PlanMarkState;
  marked_on: string;
  issue_id: string | null;
}

/**
 * The athlete's blocks that were started from a plan, each with the start it
 * belongs to, as SQL common table expressions ending in `started_plan_blocks`
 * ($1 the organization, $2 the athlete). Shared by this read and
 * athletePlanAdvance.ts so the two can never disagree on what one start is.
 *
 *   * A block with a start_id belongs to that start: the start path writes one
 *     id on every block of one start, so deleting or re-dating another block
 *     never moves it into another start.
 *   * A block with none (every block written before the column existed) keeps
 *     the computed grouping it always had: the k-th such block the athlete
 *     holds for its plan block, oldest first, is in start k. It is counted
 *     among blocks with no start id only, so on those rows it is exactly the
 *     number it was.
 *   * start_number: a plan version's starts numbered 1, 2, ... in the order
 *     they were written (a start's earliest block; the computed k, then the
 *     id, break a tie). On blocks with no start id this is the same k as
 *     before: the k-th block of a plan block is never older than the (k-1)-th.
 */
export const STARTED_PLAN_BLOCKS = `
  plan_blocks as (
    select d.organization_id, d.block_id, d.athlete_id, d.title, d.status, d.starts_on, d.ends_on,
           d.created_at, d.start_id, b.track_id, b.block_order,
           case when d.start_id is null then
             row_number() over (
               partition by d.source_track_block_id, d.start_id is null order by d.created_at, d.block_id)
           end as computed_start
      from pilot.athlete_development_blocks d
      join pilot.track_blocks b
        on b.organization_id = d.organization_id and b.track_block_id = d.source_track_block_id
     where d.organization_id = $1 and d.athlete_id = $2 and d.source_track_block_id is not null
  ),
  plan_starts as (
    select p.*,
           min(p.created_at) over (partition by p.track_id, p.start_id, p.computed_start) as start_written_at
      from plan_blocks p
  ),
  started_plan_blocks as (
    select s.*,
           dense_rank() over (
             partition by s.track_id order by s.start_written_at, s.computed_start, s.start_id) as start_number
      from plan_starts s
  )`;

/** The athlete's started plans, or null when the athlete is not in this organization or not one the actor reaches. */
export async function getAthletePlanProgress(
  actor: ActorIdentity,
  athleteId: string,
  /** Optional: keep only the starts of the plan this track id belongs to, whichever version each was started on. */
  trackId: string | null = null,
): Promise<AthletePlanProgress | null> {
  if (!(await hasBlockWriteMembership(actor.accountId, actor.organizationId))) {
    throw new ForbiddenError(
      'This account may not author development blocks in this organization.',
      'DEVELOPMENT_BLOCK_CREATOR_NOT_PERMITTED',
    );
  }
  try {
    await assertActorCanAccessAthlete(actor, athleteId);
  } catch {
    return null;
  }

  const organizationId = actor.organizationId;
  const blocks = await query<BlockRow>(
    `with ${STARTED_PLAN_BLOCKS}
     select d.block_id, d.title, d.status, d.starts_on::text as starts_on, d.ends_on::text as ends_on,
            d.track_id, t.lineage_id as track_lineage_id, t.name as track_name, d.block_order,
            d.start_number::int as start_number, d.created_at
       from started_plan_blocks d
       join pilot.training_tracks t
         on t.organization_id = d.organization_id and t.track_id = d.track_id
      where ($3::text is null or t.lineage_id = (
          select lineage_id from pilot.training_tracks where organization_id = $1 and track_id = $3))
      order by d.track_id, d.start_number, d.block_order`,
    [organizationId, athleteId, trackId],
  );
  if (blocks.length === 0) return { athlete_id: athleteId, plans: [] };

  const trackIds = [...new Set(blocks.map((block) => block.track_id))];
  const sessions = await query<SessionRow>(
    `select s.track_id, s.block_order, s.block_session_id, s.ordinal, s.week, s.day,
            h.template_id, h.name as template_name, h.active as template_active
       from pilot.track_block_sessions s
       left join pilot.workout_templates h
         on h.organization_id = s.organization_id and h.lineage_id = s.template_lineage_id and h.superseded_at is null
      where s.organization_id = $1 and s.track_id = any($2::text[])
      order by s.track_id, s.block_order, s.ordinal`,
    [organizationId, trackIds],
  );
  const marks = await query<MarkRow>(
    `select block_id, block_session_id, state, marked_on::text as marked_on, issue_id
       from pilot.athlete_track_session_progress
      where organization_id = $1 and block_id = any($2::text[])`,
    [organizationId, blocks.map((block) => block.block_id)],
  );
  const markOf = new Map(marks.map((mark) => [`${mark.block_id}|${mark.block_session_id}`, mark]));

  const plans = new Map<string, StartedPlan>();
  const startedAt = new Map<StartedPlan, number>();
  for (const block of blocks) {
    const key = `${block.track_id}|${block.start_number}`;
    let plan = plans.get(key);
    if (!plan) {
      plan = {
        track_id: block.track_id,
        track_lineage_id: block.track_lineage_id,
        track_name: block.track_name,
        start_number: block.start_number,
        blocks: [],
        next: null,
        last_marked_on: null,
      };
      plans.set(key, plan);
    }
    const written = new Date(block.created_at).getTime();
    startedAt.set(plan, Math.min(startedAt.get(plan) ?? written, written));
    const planSessions: PlanSession[] = sessions
      .filter((session) => session.track_id === block.track_id && session.block_order === block.block_order)
      .map((session) => {
        const mark = markOf.get(`${block.block_id}|${session.block_session_id}`);
        return {
          block_session_id: session.block_session_id,
          ordinal: session.ordinal,
          week: session.week,
          day: session.day,
          template: session.template_id && session.template_name
            ? { template_id: session.template_id, name: session.template_name, withdrawn: session.template_active === false }
            : null,
          // A completed block is closed: a session the coach never marked there is passed, shown skipped.
          state: mark?.state ?? (block.status === 'completed' ? 'skipped' : null),
          marked_on: mark?.marked_on ?? null,
          issue_id: mark?.issue_id ?? null,
        };
      });
    plan.blocks.push({
      block_id: block.block_id,
      block_order: block.block_order,
      title: block.title,
      status: block.status,
      starts_on: block.starts_on,
      ends_on: block.ends_on,
      sessions: planSessions,
    });
    for (const session of planSessions) {
      if (session.marked_on !== null && (plan.last_marked_on === null || session.marked_on > plan.last_marked_on)) {
        plan.last_marked_on = session.marked_on;
      }
    }
    // Blocks arrive in plan order, so the first unmarked session of an uncancelled block is the next one.
    if (plan.next === null && block.status !== 'cancelled') {
      const open = planSessions.find((session) => session.state === null);
      if (open) {
        plan.next = {
          block_id: block.block_id,
          block_order: block.block_order,
          block_session_id: open.block_session_id,
          ordinal: open.ordinal,
          week: open.week,
          day: open.day,
          template: open.template,
        };
      }
    }
  }
  const oldestFirst = [...plans.values()].sort((a, b) =>
    (startedAt.get(a) as number) - (startedAt.get(b) as number)
    || a.track_id.localeCompare(b.track_id)
    || a.start_number - b.start_number);
  return { athlete_id: athleteId, plans: oldestFirst };
}
