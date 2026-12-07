/*
 * GOAL LINKS (CAP-C-012, lane GOAL-1; plan docs/current/GOAL1_PLAN.md): a
 * coach's record that some of one athlete's goals are worked on together, and
 * which of them leads. Stored in pilot.goal_links, one row per goal.
 *
 * What this never does: write a goal. It reads pilot.goals and
 * pilot.family_goals only to check that each goal named is this athlete's and
 * still open, and writes only pilot.goal_links. The athlete's goals stay the
 * athlete's to write and a family's goal stays the family's.
 *
 * Who: a coach of this gym. The caller (the route) has gated the athlete with
 * assertActorCanAccessAthlete; every statement here is also bound to the
 * caller's gym and that athlete, and the database checks the writer's coach
 * seat on every insert and change (the migration's guard).
 */
import type { PoolClient } from 'pg';

import { withTransaction, query } from './db';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from './errors';

export type GoalSource = 'athlete' | 'family';

export interface GoalRef {
  source: GoalSource;
  goal_id: string;
}

export interface GoalLinkMember extends GoalRef {
  is_lead: boolean;
}

export interface GoalLink {
  link_id: string;
  members: GoalLinkMember[];
}

export interface GoalLinkWriter {
  organizationId: string;
  accountId: string;
  role: string;
}

/** The most goals one request may name: far above a real athlete's open goals. */
export const GOAL_LINK_MAX_GOALS = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One sentence for a forged id, another child's or gym's goal, a closed goal
// and an ended link: which it was is not this caller's to learn.
const NOT_LINKABLE = 'Not found: that goal is not one you can link.';
const NOT_A_LINK = 'Not found: that link is not one you can change.';

type Db = Pick<PoolClient, 'query'>;

/**
 * Every writer of one athlete's links takes this lock first, inside its
 * transaction, so a link, a lead change and an unlink of the same child run one
 * after another. Without it an unlink and a join of the same link could each
 * miss the other's row under READ COMMITTED and leave a live goal in an ended
 * link (review on #2486, reproduced). Exported so the pg suite holds the same key.
 */
export const GOAL_LINK_LOCK_SQL = `select pg_advisory_xact_lock(hashtextextended('goal_links:' || $1::text || ':' || $2::text, 0))`;

async function lockAthlete(db: Db, organizationId: string, athleteId: string): Promise<void> {
  await db.query(GOAL_LINK_LOCK_SQL, [organizationId, athleteId]);
}

function assertCoach(writer: GoalLinkWriter): void {
  if (writer.role !== 'coach') throw new ForbiddenError('Forbidden: role not allowed');
}

function cleanRef(value: unknown): GoalRef {
  const ref = (value ?? {}) as { source?: unknown; goal_id?: unknown };
  const goalId = typeof ref.goal_id === 'string' ? ref.goal_id.trim() : '';
  if ((ref.source !== 'athlete' && ref.source !== 'family') || !goalId || goalId.length > 200) {
    throw new ValidationError('Each goal needs a source (athlete or family) and a goal_id.');
  }
  // A family goal's id is a uuid; anything else names no goal.
  if (ref.source === 'family' && !UUID.test(goalId)) throw new NotFoundError(NOT_LINKABLE);
  return { source: ref.source, goal_id: ref.source === 'family' ? goalId.toLowerCase() : goalId };
}

const keyOf = (ref: GoalRef) => `${ref.source}:${ref.goal_id}`;

/** The database refused the writer's seat, or a race took a unique slot. */
function mapWriteError(error: unknown): unknown {
  const e = (error ?? {}) as { code?: unknown; constraint?: unknown };
  if (e.code === '23514' && e.constraint === 'pilot_goal_links_writer_of_this_gym') {
    return new ForbiddenError('Forbidden: your coach seat in this gym is not active.');
  }
  if (e.code === '23514' && e.constraint === 'pilot_goal_links_goal_of_athlete') return new NotFoundError(NOT_LINKABLE);
  if (e.code === '23505' || e.code === '40P01' || e.code === '40001'
      || (e.code === '23514' && e.constraint === 'pilot_goal_links_one_live_link')) {
    return new ConflictError('These goals changed while you were linking them. Reload and try again.');
  }
  return error;
}

// A member is read back only while its goal is still this athlete's: the guard
// checks that at insert, and pilot.goals.athlete_id is not itself guarded, so
// the read checks it again rather than trust it (review on #2486).
const SELECT_LIVE = `
  select l.link_id::text as link_id,
         case when l.athlete_goal_id is not null then 'athlete' else 'family' end as source,
         coalesce(l.athlete_goal_id, l.family_goal_id::text) as goal_id,
         l.is_lead
    from pilot.goal_links l
   where l.organization_id = $1 and l.athlete_id = $2 and l.unlinked_at is null
     and (l.athlete_goal_id is null or exists (
           select 1 from pilot.goals g
            where g.organization_id = l.organization_id and g.goal_id = l.athlete_goal_id and g.athlete_id = l.athlete_id))
     and (l.family_goal_id is null or exists (
           select 1 from pilot.family_goals f
            where f.organization_id = l.organization_id and f.goal_id = l.family_goal_id and f.athlete_id = l.athlete_id))`;

function group(rows: Array<Record<string, unknown>>): GoalLink[] {
  const links = new Map<string, GoalLink>();
  for (const row of rows) {
    const linkId = String(row.link_id);
    const link = links.get(linkId) ?? { link_id: linkId, members: [] };
    link.members.push({ source: row.source as GoalSource, goal_id: String(row.goal_id), is_lead: row.is_lead === true });
    links.set(linkId, link);
  }
  return [...links.values()];
}

/**
 * Every live link of one athlete in this gym. The caller has gated the athlete.
 * Ids and the lead mark only, no goal text. Its one caller is the coach-only
 * goal-overlap route (GOAL-1b): links are read by the coach and nobody else.
 */
export async function listGoalLinks(organizationId: string, athleteId: string): Promise<GoalLink[]> {
  return group(await query(`${SELECT_LIVE} order by l.link_id, l.created_at, l.member_id`, [organizationId, athleteId]));
}

async function readLink(db: Db, organizationId: string, athleteId: string, linkId: string): Promise<GoalLink | null> {
  const { rows } = await db.query(`${SELECT_LIVE} and l.link_id = $3::uuid order by l.created_at, l.member_id`, [organizationId, athleteId, linkId]);
  return group(rows)[0] ?? null;
}

/** Every named goal is this athlete's, in this gym, and still open; otherwise one 404. */
async function assertOpenGoals(db: Db, organizationId: string, athleteId: string, refs: GoalRef[]): Promise<void> {
  const athleteIds = refs.filter((r) => r.source === 'athlete').map((r) => r.goal_id);
  const familyIds = refs.filter((r) => r.source === 'family').map((r) => r.goal_id);
  const { rows } = await db.query(
    `select (select count(*) from pilot.goals
               where organization_id = $1 and athlete_id = $2 and goal_id = any($3::text[])
                 and status <> 'completed')::int as athlete_open,
            (select count(*) from pilot.family_goals
               where organization_id = $1 and athlete_id = $2 and goal_id = any($4::uuid[])
                 and retired_at is null and state = 'active')::int as family_open`,
    [organizationId, athleteId, athleteIds, familyIds],
  );
  if (rows[0]?.athlete_open !== athleteIds.length || rows[0]?.family_open !== familyIds.length) {
    throw new NotFoundError(NOT_LINKABLE);
  }
}

async function setLead(db: Db, writer: GoalLinkWriter, athleteId: string, linkId: string, lead: GoalRef): Promise<void> {
  const params = [writer.organizationId, athleteId, linkId, writer.accountId,
    lead.source === 'athlete' ? lead.goal_id : null, lead.source === 'family' ? lead.goal_id : null];
  // Two statements, the old lead cleared first: one live lead per link is a
  // unique index, checked row by row.
  await db.query(
    `update pilot.goal_links set is_lead = false, updated_by_account_id = $4
      where organization_id = $1 and athlete_id = $2 and link_id = $3::uuid and unlinked_at is null and is_lead
        and not (athlete_goal_id is not distinct from $5::text and family_goal_id is not distinct from $6::uuid)`,
    params,
  );
  const { rows } = await db.query(
    `update pilot.goal_links set is_lead = true, updated_by_account_id = $4
      where organization_id = $1 and athlete_id = $2 and link_id = $3::uuid and unlinked_at is null and not is_lead
        and athlete_goal_id is not distinct from $5::text and family_goal_id is not distinct from $6::uuid
      returning member_id`,
    params,
  );
  if (rows.length === 0) {
    const current = await readLink(db, writer.organizationId, athleteId, linkId);
    if (!current?.members.some((m) => m.is_lead && keyOf(m) === keyOf(lead))) throw new NotFoundError(NOT_LINKABLE);
  }
}

/**
 * Link two or more of one athlete's open goals. Goals already in one live link
 * join it; goals spread over two live links are refused (409), so the coach
 * unlinks one first. `lead`, if given, must be one of the goals named.
 */
export async function linkGoals(input: {
  writer: GoalLinkWriter;
  athleteId: string;
  goals: unknown;
  lead?: unknown;
}): Promise<GoalLink> {
  assertCoach(input.writer);
  if (!Array.isArray(input.goals) || input.goals.length > GOAL_LINK_MAX_GOALS) {
    throw new ValidationError(`Name between 2 and ${GOAL_LINK_MAX_GOALS} goals to link.`);
  }
  // Distinct, in one fixed order, so two writers never take row locks crosswise.
  const refs = [...new Map(input.goals.map(cleanRef).map((r) => [keyOf(r), r])).values()]
    .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0));
  if (refs.length < 2) throw new ValidationError(`Name between 2 and ${GOAL_LINK_MAX_GOALS} goals to link.`);
  const lead = input.lead === undefined || input.lead === null ? null : cleanRef(input.lead);
  if (lead && !refs.some((r) => keyOf(r) === keyOf(lead))) throw new ValidationError('The lead goal must be one of the goals linked.');
  const { organizationId } = input.writer;

  try {
    return await withTransaction(async (db) => {
      await lockAthlete(db, organizationId, input.athleteId);
      await assertOpenGoals(db, organizationId, input.athleteId, refs);
      const { rows: touched } = await db.query(
        `select distinct link_id::text as link_id from pilot.goal_links
          where organization_id = $1 and athlete_id = $2 and unlinked_at is null
            and (athlete_goal_id = any($3::text[]) or family_goal_id = any($4::uuid[]))`,
        [organizationId, input.athleteId,
          refs.filter((r) => r.source === 'athlete').map((r) => r.goal_id),
          refs.filter((r) => r.source === 'family').map((r) => r.goal_id)],
      );
      if (touched.length > 1) {
        throw new ConflictError('Some of these goals are already in two different links. Unlink one first.');
      }
      const existing = touched.length === 1 ? await readLink(db, organizationId, input.athleteId, String(touched[0].link_id)) : null;
      const inLink = new Set((existing?.members ?? []).map(keyOf));
      let linkId = existing?.link_id ?? null;
      for (const ref of refs.filter((r) => !inLink.has(keyOf(r)))) {
        const { rows } = await db.query(
          `insert into pilot.goal_links
             (organization_id, link_id, athlete_id, athlete_goal_id, family_goal_id, created_by_account_id, created_by_role)
           values ($1, coalesce($2::uuid, gen_random_uuid()), $3, $4, $5::uuid, $6, 'coach')
           returning link_id::text as link_id`,
          [organizationId, linkId, input.athleteId,
            ref.source === 'athlete' ? ref.goal_id : null, ref.source === 'family' ? ref.goal_id : null,
            input.writer.accountId],
        );
        linkId = String(rows[0].link_id);
      }
      if (!linkId) throw new Error('Unable to link the goals.');
      if (lead) await setLead(db, input.writer, input.athleteId, linkId, lead);
      const link = await readLink(db, organizationId, input.athleteId, linkId);
      if (!link) throw new Error('Unable to link the goals.');
      return link;
    });
  } catch (error) {
    throw mapWriteError(error);
  }
}

/** Make one goal of a live link its lead (and no other). */
export async function setGoalLinkLead(input: {
  writer: GoalLinkWriter;
  athleteId: string;
  linkId: unknown;
  goal: unknown;
}): Promise<GoalLink> {
  assertCoach(input.writer);
  const linkId = typeof input.linkId === 'string' ? input.linkId.trim() : '';
  if (!UUID.test(linkId)) throw new NotFoundError(NOT_A_LINK);
  const goal = cleanRef(input.goal);
  try {
    return await withTransaction(async (db) => {
      await lockAthlete(db, input.writer.organizationId, input.athleteId);
      const current = await readLink(db, input.writer.organizationId, input.athleteId, linkId);
      if (!current) throw new NotFoundError(NOT_A_LINK);
      if (!current.members.some((m) => keyOf(m) === keyOf(goal))) throw new NotFoundError(NOT_LINKABLE);
      await setLead(db, input.writer, input.athleteId, linkId, goal);
      const link = await readLink(db, input.writer.organizationId, input.athleteId, linkId);
      if (!link) throw new NotFoundError(NOT_A_LINK);
      return link;
    });
  } catch (error) {
    throw mapWriteError(error);
  }
}

/** End a live link: every row is stamped unlinked, none deleted, no goal touched. */
export async function unlinkGoalLink(input: { writer: GoalLinkWriter; athleteId: string; linkId: unknown }): Promise<void> {
  assertCoach(input.writer);
  const linkId = typeof input.linkId === 'string' ? input.linkId.trim() : '';
  if (!UUID.test(linkId)) throw new NotFoundError(NOT_A_LINK);
  try {
    await withTransaction(async (db) => {
      // The lock first, so the UPDATE's snapshot sees every row a join committed.
      await lockAthlete(db, input.writer.organizationId, input.athleteId);
      const { rows } = await db.query(
        `update pilot.goal_links set unlinked_at = now(), updated_by_account_id = $4
          where organization_id = $1 and athlete_id = $2 and link_id = $3::uuid and unlinked_at is null
          returning member_id`,
        [input.writer.organizationId, input.athleteId, linkId, input.writer.accountId],
      );
      if (rows.length === 0) throw new NotFoundError(NOT_A_LINK);
    });
  } catch (error) {
    throw mapWriteError(error);
  }
}
