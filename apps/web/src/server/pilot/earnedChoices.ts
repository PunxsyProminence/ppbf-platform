import { MILESTONE_UNDO_WINDOW_MINUTES, RECOGNITION_PAGE_MAX, type PersonalGoal } from './achievements';
import { writePilotAuditEvent } from './audit';
import type { PilotRole } from './contracts';
import { query, withTransaction } from './db';
import { NotFoundError, ValidationError } from './errors';
import { CONSISTENCY_THRESHOLDS } from '@/src/shared/achievementPaths';

/**
 * THE ATHLETE'S OWN CHOICES ON THEIR LOCKER (lane FLOORCARD, FC-2b; plan
 * docs/current/FLOORCARD_PLAN.md section 3; App Overwatch comments 7896013464
 * and 7896095822 on PR 2408). Tables: FC-2a's earned_choices migration.
 *
 * Per earned item, out or in the bag; one locker finish; one pinned own-words
 * goal. Everyone who may open the Locker sees the same Locker. A choice affects
 * display only while its award is live, and resumes if the same award returns
 * (change 6): the read applies it to live items only, and nothing is deleted.
 * An item is its award record's own key, per athlete and kind.
 *
 * One field per write (changes 1 to 4), in one statement that checks and
 * writes together; anything not live, earned, unlocked or this athlete's own
 * is one plain 404. Only a change writes an audit event, naming only the
 * field. No row means the defaults (FC-2a: out, plank, no pin), so writing a
 * default where no row exists stores nothing and is no change.
 */

export const EARNED_ITEM_KINDS = ['session_seal', 'milestone', 'recognition', 'goal', 'one_percent_club'] as const;
export type EarnedItemKind = (typeof EARNED_ITEM_KINDS)[number];

/** FC-2a's fixed list. The order ranks nothing: finishes look equal (7896095822). */
export const LOCKER_FINISHES = ['plank', 'canvas', 'hide', 'brass'] as const;
export type LockerFinish = (typeof LOCKER_FINISHES)[number];

/** Call (b): an item with no stored choice, including one earned before this shipped, is out. */
export const ITEM_DEFAULT_OUT = true;

/** FC-2a's CHECKs on item_key and pinned_goal_id. */
const KEY_MAX = 200;
const SEAL_KEY = /^[1-9][0-9]*$/;
/** A seal's key is a rung of the page's seal ladder (earnedItems.ts SESSION_SEAL_THRESHOLDS). */
const SEAL_RUNGS = new Set<string>(CONSISTENCY_THRESHOLDS.map(String));

export type ChoiceWrite =
  | { field: 'item'; kind: EarnedItemKind; key: string; out: boolean }
  | { field: 'finish'; finish: LockerFinish }
  | { field: 'pinned_goal_id'; goalId: string | null };

export interface StoredChoices {
  finish: string | null;
  pinnedGoalId: string | null;
  /** On display or not, by displayKey(kind, key). */
  display: Map<string, boolean>;
  /** The finishes unlocked now, by FINISH_UNLOCKED. */
  unlocked: LockerFinish[];
}

/** The pinned goal as every reader gets it: the athlete's words, never why it matters. */
export interface EarnedPin {
  goal_id: string;
  title: string;
  /** False reads as "Working toward:" on the page (call (c)), never as earned. */
  reached: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

/** No control characters: Postgres refuses a NUL in text, which would be a 500, not a 400. */
function isKey(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= KEY_MAX && !/\p{Cc}/u.test(value);
}

function refusal(detail: string): ValidationError {
  return new ValidationError(`Request body ${detail}`);
}

/**
 * Strict (change 2): exactly one of `item` (kind, key and out, nothing else),
 * `finish` or `pinned_goal_id`; anything else is a 400. The cap is one item.
 * The athlete is never named here: the session names them.
 */
export function parseChoiceWrite(body: unknown): ChoiceWrite {
  if (!isPlainObject(body)) throw refusal('must be a JSON object');
  const fields = Object.keys(body);
  if (fields.length !== 1 || !['item', 'finish', 'pinned_goal_id'].includes(fields[0])) {
    throw refusal('must set exactly one of item, finish or pinned_goal_id, and nothing else');
  }

  if (fields[0] === 'item') {
    const raw = body.item;
    if (!isPlainObject(raw) || !hasExactly(raw, ['kind', 'key', 'out'])) {
      throw refusal('item must be one object of kind, key and out');
    }
    const { kind, key, out } = raw;
    if (typeof kind !== 'string' || !(EARNED_ITEM_KINDS as readonly string[]).includes(kind)) {
      throw refusal('item.kind is not a kind of earned item');
    }
    if (!isKey(key) || (kind === 'session_seal' && !SEAL_KEY.test(key))) {
      throw refusal('item.key is not an item key');
    }
    if (typeof out !== 'boolean') throw refusal('item.out must be true or false');
    return { field: 'item', kind: kind as EarnedItemKind, key, out };
  }

  if (fields[0] === 'finish') {
    const finish = body.finish;
    if (typeof finish !== 'string' || !(LOCKER_FINISHES as readonly string[]).includes(finish)) {
      throw refusal('finish is not a locker finish');
    }
    return { field: 'finish', finish: finish as LockerFinish };
  }

  const goalId = body.pinned_goal_id;
  if (goalId !== null && !isKey(goalId)) throw refusal('pinned_goal_id must be a goal id or null');
  return { field: 'pinned_goal_id', goalId };
}

/**
 * The finish as every reader gets it: the stored one while it is unlocked,
 * otherwise plank, with no loss message. The stored choice is kept, and
 * `finish_waiting` lets the picker say it comes back when its award does,
 * without naming a locked finish. Only unlocked finishes are sent.
 */
export function finishOf(stored: StoredChoices): { finish: LockerFinish; finishes_unlocked: LockerFinish[]; finish_waiting: boolean } {
  const finish = stored.unlocked.find((candidate) => candidate === stored.finish) ?? 'plank';
  return { finish, finishes_unlocked: [...stored.unlocked], finish_waiting: stored.finish !== null && stored.finish !== finish };
}

function displayKey(kind: string, key: string): string {
  return JSON.stringify([kind, key]);
}

export function isOut(stored: StoredChoices, kind: EarnedItemKind, key: string): boolean {
  return stored.display.get(displayKey(kind, key)) ?? ITEM_DEFAULT_OUT;
}

/** The pin, if it still names one of the athlete's own-words goals (listPersonalGoals). */
export function pinnedGoalOf(goals: readonly PersonalGoal[], pinnedGoalId: string | null): EarnedPin | null {
  const goal = pinnedGoalId === null ? undefined : goals.find((candidate) => candidate.goal_id === pinnedGoalId);
  if (!goal) return null;
  return { goal_id: goal.goal_id, title: goal.title, reached: goal.reached_at !== null && goal.reached_at !== undefined };
}

/* Every statement below takes $1 organization and $2 athlete from the session. */

const ATHLETE_LIVE = `exists (select 1 from pilot.athletes a
  where a.organization_id = $1::text and a.athlete_id = $2::text and a.deleted_at is null)`;

const COMPLETED_SESSIONS = `(select count(*) from pilot.sessions s
  where s.organization_id = $1::text and s.athlete_id = $2::text and s.completed_flag = true)`;

/** When an item is live: the rule the read lists it by (earnedItems.ts). $4 is the item's key. */
const ITEM_LIVE: Record<EarnedItemKind, string> = {
  session_seal: `${COMPLETED_SESSIONS} >= ($4::text)::int`,
  milestone: `exists (select 1 from pilot.athlete_milestones m
    where m.organization_id = $1::text and m.athlete_id = $2::text and m.milestone_key = $4::text
      and m.undone_at is null)`,
  // The newest page only: the read gives no older recognition a choice.
  recognition: `$4::text in (select r.recognition_id from pilot.recognitions r
    where r.organization_id = $1::text and r.athlete_id = $2::text
    order by r.created_at desc, r.recognition_id desc limit ${RECOGNITION_PAGE_MAX})`,
  goal: `exists (select 1 from pilot.goals g
    where g.organization_id = $1::text and g.athlete_id = $2::text and g.goal_id = $4::text
      and g.goal_kind = 'own_words' and g.reached_at is not null)`,
  one_percent_club: `exists (select 1 from pilot.one_percent_nominations n
    where n.organization_id = $1::text and n.athlete_id = $2::text and n.nomination_id = $4::text
      and n.status = 'confirmed')`,
};

const [FIRST_SEAL, SECOND_SEAL, THIRD_SEAL] = CONSISTENCY_THRESHOLDS;

/**
 * The finishes (comment 7896095822): plank from the start; canvas with the
 * first seal or milestone; hide with the second seal or a coach recognition;
 * brass with the third seal or a confirmed 1% Club membership. One item is
 * enough. A milestone counts once it can no longer be taken back: only the
 * athlete's own mark can be, inside its undo window (undoSelfMilestone).
 */
const FINISH_UNLOCKED: Record<LockerFinish, string> = {
  plank: 'true',
  canvas: `(${COMPLETED_SESSIONS} >= ${FIRST_SEAL} or exists (select 1 from pilot.athlete_milestones m
    where m.organization_id = $1::text and m.athlete_id = $2::text and m.undone_at is null
      and (m.awarded_by_role <> 'self' or m.awarded_at < now() - ${MILESTONE_UNDO_WINDOW_MINUTES} * interval '1 minute')))`,
  hide: `(${COMPLETED_SESSIONS} >= ${SECOND_SEAL} or exists (select 1 from pilot.recognitions r
    where r.organization_id = $1::text and r.athlete_id = $2::text))`,
  brass: `(${COMPLETED_SESSIONS} >= ${THIRD_SEAL} or exists (select 1 from pilot.one_percent_nominations n
    where n.organization_id = $1::text and n.athlete_id = $2::text and n.status = 'confirmed'))`,
};

/** $3 is the goal id, or null to unpin. */
const PIN_ALLOWED = `($3::text is null or exists (select 1 from pilot.goals g
  where g.organization_id = $1::text and g.athlete_id = $2::text and g.goal_id = $3::text
    and g.goal_kind = 'own_words'))`;

const ITEM_UPSERT = `insert into pilot.athlete_earned_item_display
    (organization_id, athlete_id, item_kind, item_key, on_display, updated_at)
  select $1::text, $2::text, $3::text, $4::text, $5::boolean, now() from eligible
  where $5::boolean <> ${ITEM_DEFAULT_OUT} or exists (select 1 from pilot.athlete_earned_item_display d
    where d.organization_id = $1::text and d.athlete_id = $2::text and d.item_kind = $3::text and d.item_key = $4::text)
  on conflict (organization_id, athlete_id, item_kind, item_key) do update
    set on_display = excluded.on_display, updated_at = excluded.updated_at
    where pilot.athlete_earned_item_display.on_display is distinct from excluded.on_display`;

/** `fallback` is the column's value when no row exists. */
function choicesUpsert(column: 'finish' | 'pinned_goal_id', fallback: string): string {
  return `insert into pilot.athlete_earned_choices (organization_id, athlete_id, ${column}, updated_at)
  select $1::text, $2::text, $3::text, now() from eligible
  where $3::text is distinct from ${fallback} or exists (select 1 from pilot.athlete_earned_choices c
    where c.organization_id = $1::text and c.athlete_id = $2::text)
  on conflict (organization_id, athlete_id) do update
    set ${column} = excluded.${column}, updated_at = excluded.updated_at
    where pilot.athlete_earned_choices.${column} is distinct from excluded.${column}`;
}

/** The stored choices, and the finishes unlocked now by the same SQL the write checks. */
export async function readStoredChoices(organizationId: string, athleteId: string): Promise<StoredChoices> {
  const who = [organizationId, athleteId];
  const [choices, display, unlocked] = await Promise.all([
    query<{ finish: string; pinned_goal_id: string | null }>(
      'select finish, pinned_goal_id from pilot.athlete_earned_choices where organization_id = $1 and athlete_id = $2', who),
    query<{ item_kind: string; item_key: string; on_display: boolean }>(
      'select item_kind, item_key, on_display from pilot.athlete_earned_item_display where organization_id = $1 and athlete_id = $2', who),
    query<Record<LockerFinish, boolean>>(
      `select ${LOCKER_FINISHES.map((finish) => `${FINISH_UNLOCKED[finish]} as ${finish}`).join(', ')}`, who),
  ]);
  return {
    finish: choices[0]?.finish ?? null,
    pinnedGoalId: choices[0]?.pinned_goal_id ?? null,
    display: new Map(display.map((row) => [displayKey(row.item_kind, row.item_key), row.on_display])),
    unlocked: LOCKER_FINISHES.filter((finish) => unlocked[0]?.[finish] === true),
  };
}

/**
 * The check and the write in one statement (change 4): the row is written only
 * from `eligible`, and an upsert whose value is already stored updates
 * nothing, so `changed` is 0 for an identical retry.
 */
function checkedWrite(condition: string, upsert: string): string {
  return `with eligible as (select 1 where ${ATHLETE_LIVE} and ${condition}),
    written as (${upsert} returning 1)
  select (select count(*) from eligible)::int as eligible, (select count(*) from written)::int as changed`;
}

function statementFor(write: ChoiceWrite, organizationId: string, athleteId: string) {
  const who = [organizationId, athleteId];
  if (write.field === 'item') {
    const text = checkedWrite(ITEM_LIVE[write.kind], ITEM_UPSERT);
    return { text, values: [...who, write.kind, write.key, write.out], column: 'on_display' };
  }
  if (write.field === 'finish') {
    const text = checkedWrite(FINISH_UNLOCKED[write.finish], choicesUpsert('finish', "'plank'"));
    return { text, values: [...who, write.finish], column: 'finish' };
  }
  return { text: checkedWrite(PIN_ALLOWED, choicesUpsert('pinned_goal_id', 'null')), values: [...who, write.goalId], column: 'pinned_goal_id' };
}

/** One choice, for the athlete the route took from the session. Returns whether a row changed. */
export async function writeEarnedChoice(params: {
  organizationId: string;
  athleteId: string;
  actorAccountId: string;
  actorRole: PilotRole;
  write: ChoiceWrite;
}): Promise<{ changed: boolean }> {
  const { organizationId, athleteId, write } = params;
  // Any other number names no seal, and is never cast in the statement.
  if (write.field === 'item' && write.kind === 'session_seal' && !SEAL_RUNGS.has(write.key)) {
    throw new NotFoundError('Not found');
  }
  const statement = statementFor(write, organizationId, athleteId);

  return withTransaction(async (client) => {
    const result = await client.query<{ eligible: number; changed: number }>(statement.text, statement.values);
    const row = result.rows[0];
    if (!row || row.eligible === 0) throw new NotFoundError('Not found');
    if (row.changed === 0) return { changed: false };

    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: params.actorAccountId,
      actor_role: params.actorRole,
      organization_id: organizationId,
      entity_type: 'athlete_earned_choices',
      entity_id: athleteId,
      // Field names only: never the item's key, the finish or the goal.
      details: { athlete_id: athleteId, fields: [statement.column] },
    }, client);
    return { changed: true };
  });
}
