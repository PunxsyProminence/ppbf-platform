import type { PersonalGoal } from './achievements';
import { writePilotAuditEvent } from './audit';
import type { PilotRole } from './contracts';
import { query, withTransaction } from './db';
import { NotFoundError, ValidationError } from './errors';
import { CONSISTENCY_THRESHOLDS } from '@/src/shared/achievementPaths';

/**
 * THE ATHLETE'S OWN CHOICES ON THEIR LOCKER (lane FLOORCARD, FC-2b; plan
 * docs/current/FLOORCARD_PLAN.md section 3; App Overwatch comment 7896013464 on
 * PR 2408, under OD-2026-12-11-005). Tables: FC-2a's earned_choices migration.
 *
 * Per earned item, out or in the bag; one locker finish; one pinned own-words
 * goal. "You choose what is on display; you do not choose what you have" (the
 * design mock), and everyone who may open the Locker sees the same Locker.
 *
 * A choice affects display only while its award is live, and resumes if the
 * same award returns (change 6): the read applies it only to the live items
 * it returns, and nothing is deleted when an award goes. An item is its award
 * record's own key, per athlete and per kind (FC-2a's primary key).
 *
 * One field per write (changes 1 to 4), never the whole set, so two tabs
 * cannot undo each other. Each write is one statement that checks and writes
 * together; anything not live, earned, unlocked or this athlete's own is one
 * plain 404. Only a change writes an audit event, naming only the field.
 */

export const EARNED_ITEM_KINDS = ['session_seal', 'milestone', 'recognition', 'goal', 'one_percent_club'] as const;
export type EarnedItemKind = (typeof EARNED_ITEM_KINDS)[number];

/** In ladder order. FC-2a's CHECK holds the same four. */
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

function isKey(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= KEY_MAX;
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
 * Ladder A (App Overwatch, 2026-12-20): each finish with the first live award
 * of one kind already on the page, and no counts. Only unlocked finishes are
 * returned; a locked one is never shown, and never as "next".
 */
export function unlockedFinishes(held: { milestones: number; recognitions: number; memberships: number }): LockerFinish[] {
  const unlocked: LockerFinish[] = ['plank'];
  if (held.milestones > 0) unlocked.push('canvas');
  if (held.recognitions > 0) unlocked.push('hide');
  if (held.memberships > 0) unlocked.push('brass');
  return unlocked;
}

/** The stored finish while it is unlocked; otherwise plank. The stored choice is kept either way. */
export function finishShown(stored: string | null, unlocked: readonly LockerFinish[]): LockerFinish {
  return unlocked.find((finish) => finish === stored) ?? 'plank';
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

export async function readStoredChoices(organizationId: string, athleteId: string): Promise<StoredChoices> {
  const [choices, display] = await Promise.all([
    query<{ finish: string; pinned_goal_id: string | null }>(
      `select finish, pinned_goal_id from pilot.athlete_earned_choices
       where organization_id = $1 and athlete_id = $2`,
      [organizationId, athleteId],
    ),
    query<{ item_kind: string; item_key: string; on_display: boolean }>(
      `select item_kind, item_key, on_display from pilot.athlete_earned_item_display
       where organization_id = $1 and athlete_id = $2`,
      [organizationId, athleteId],
    ),
  ]);
  return {
    finish: choices[0]?.finish ?? null,
    pinnedGoalId: choices[0]?.pinned_goal_id ?? null,
    display: new Map(display.map((row) => [displayKey(row.item_kind, row.item_key), row.on_display])),
  };
}

/* Every statement below takes $1 organization and $2 athlete from the session. */

const ATHLETE_LIVE = `exists (select 1 from pilot.athletes a
  where a.organization_id = $1::text and a.athlete_id = $2::text and a.deleted_at is null)`;

/** When an item is live: the rule the read lists it by (earnedItems.ts). $4 is the item's key. */
const ITEM_LIVE: Record<EarnedItemKind, string> = {
  session_seal: `(select count(*) from pilot.sessions s
    where s.organization_id = $1::text and s.athlete_id = $2::text and s.completed_flag = true) >= ($4::text)::int`,
  milestone: `exists (select 1 from pilot.athlete_milestones m
    where m.organization_id = $1::text and m.athlete_id = $2::text and m.milestone_key = $4::text
      and m.undone_at is null)`,
  recognition: `exists (select 1 from pilot.recognitions r
    where r.organization_id = $1::text and r.athlete_id = $2::text and r.recognition_id = $4::text)`,
  goal: `exists (select 1 from pilot.goals g
    where g.organization_id = $1::text and g.athlete_id = $2::text and g.goal_id = $4::text
      and g.goal_kind = 'own_words' and g.reached_at is not null)`,
  one_percent_club: `exists (select 1 from pilot.one_percent_nominations n
    where n.organization_id = $1::text and n.athlete_id = $2::text and n.nomination_id = $4::text
      and n.status = 'confirmed')`,
};

/** Ladder A, from the same live records the read counts. */
const FINISH_UNLOCKED: Record<LockerFinish, string> = {
  plank: 'true',
  canvas: `exists (select 1 from pilot.athlete_milestones m
    where m.organization_id = $1::text and m.athlete_id = $2::text and m.undone_at is null)`,
  hide: `exists (select 1 from pilot.recognitions r
    where r.organization_id = $1::text and r.athlete_id = $2::text)`,
  brass: `exists (select 1 from pilot.one_percent_nominations n
    where n.organization_id = $1::text and n.athlete_id = $2::text and n.status = 'confirmed')`,
};

/** $3 is the goal id, or null to unpin. */
const PIN_ALLOWED = `($3::text is null or exists (select 1 from pilot.goals g
  where g.organization_id = $1::text and g.athlete_id = $2::text and g.goal_id = $3::text
    and g.goal_kind = 'own_words'))`;

const ITEM_UPSERT = `insert into pilot.athlete_earned_item_display
    (organization_id, athlete_id, item_kind, item_key, on_display, updated_at)
  select $1::text, $2::text, $3::text, $4::text, $5::boolean, now() from eligible
  on conflict (organization_id, athlete_id, item_kind, item_key) do update
    set on_display = excluded.on_display, updated_at = excluded.updated_at
    where pilot.athlete_earned_item_display.on_display is distinct from excluded.on_display`;

function choicesUpsert(column: 'finish' | 'pinned_goal_id'): string {
  return `insert into pilot.athlete_earned_choices (organization_id, athlete_id, ${column}, updated_at)
  select $1::text, $2::text, $3::text, now() from eligible
  on conflict (organization_id, athlete_id) do update
    set ${column} = excluded.${column}, updated_at = excluded.updated_at
    where pilot.athlete_earned_choices.${column} is distinct from excluded.${column}`;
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
    const text = checkedWrite(FINISH_UNLOCKED[write.finish], choicesUpsert('finish'));
    return { text, values: [...who, write.finish], column: 'finish' };
  }
  return { text: checkedWrite(PIN_ALLOWED, choicesUpsert('pinned_goal_id')), values: [...who, write.goalId], column: 'pinned_goal_id' };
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
