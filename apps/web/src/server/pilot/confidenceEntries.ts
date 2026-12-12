import { randomUUID } from 'node:crypto';

import type { PoolClient } from 'pg';

import type { ActorIdentity } from './access';
import { getStaffAuthorName, STAFF_AUTHOR_NAME_FLOOR } from './achievements';
import { writePilotAuditEvent } from './audit';
import { query, queryOne, withTransaction } from './db';
import { ForbiddenError, NotFoundError, ValidationError } from './errors';
import {
  type StaffNoteRole,
  lockLiveAthlete,
  lockStaffMembership,
  staffRoleReachingAthlete,
} from './sessionStaffNotes';

/**
 * Confidence entries (CAP-J-003 "Confidence stability"; lane CONF-1, OVERWATCH: GO on #2512, option
 * (b)): a coach's own dated entry on how sure of themselves one athlete looked at one moment -- before
 * sparring, after a loss, in training -- in one plain word for the moment and one for how they looked,
 * with the coach's own words. "Stability" is for the coach to read from the entries over time; NOTHING
 * IS COMPUTED: no stability score, index, count, streak, trend, arrow, summary, flag, AI reading,
 * trait or mental-health/personality label (OWNER_DECISIONS.md:654; PRODUCT_CAPABILITIES.json
 * "without clinical labeling"). `looked` is a word, never a number. This neither reads nor links to
 * the athlete's check-in (the athlete-side item stays queued, OD-2026-10-17-026 ruling 3), FRUST-1's
 * frustration responses or RESET-1's reset entries.
 *
 * STAFF ONLY: coach, organization_admin, admin with an ACTIVE membership here, for an athlete
 * assertActorCanAccessAthlete lets them reach, run with the membership role -- sessionStaffNotes.ts's
 * staff-and-reach rule and row locks, reused. No athlete, guardian, volunteer, board or
 * platform_owner reader exists or may be added (OD-2026-10-10-003 ruling 3). A guardian who also
 * holds a staff seat here reads as staff, as for the sibling records (QUESTION FOR Jason on #2513;
 * today's rule stands until he answers, per OVERWATCH on #2513). Anything out of reach answers as if
 * it did not exist. Entries are never edited; only the author hides one (the UPDATE's own WHERE, and
 * the table's guard trigger).
 *
 * AUDIT: entity 'confidence_entry', ids only, shadow_mirror false, in the write's transaction.
 * The type is on neither read allow-list in auditReadAllowlist.ts (COACH_ALLOWED_AUDIT_ENTITY_TYPES,
 * FAMILY_ALLOWED_AUDIT_ENTITY_TYPES), so no coach or family general reader serves these rows; an
 * organization admin's audit/get reads them (every type, ids only), as for session_staff_note.
 * details carry the athlete_id, so a write counts as activity for sessionAutoClose.ts signal 8
 * ("any audited write naming the athlete", ruling A1), as a staff note's write does.
 */

// Its own list, not an alias of STAFF_NOTE_ROLES, FRUSTRATION_RESPONSE_ROLES or RESET_ENTRY_ROLES:
// widening who writes any of those must not widen this.
export const CONFIDENCE_ENTRY_ROLES = ['coach', 'organization_admin', 'admin'] as const;
export const CONFIDENCE_TEXT_MAX = 500;
const PAGE_SIZE = 100;

/** Stored words and the words shown for them; the table's checks hold the same lists. What the
 * coach saw at that moment, never a trait, a mood label or a finding (CONF1_PLAN.md section 5). */
export const MOMENT_WORDS = [
  { word: 'before_sparring', shown: 'Before sparring' },
  { word: 'after_sparring', shown: 'After sparring' },
  { word: 'before_a_bout', shown: 'Before a bout' },
  { word: 'after_a_loss', shown: 'After a loss' },
  { word: 'after_a_win', shown: 'After a win' },
  { word: 'in_training', shown: 'In training' },
  { word: 'something_else', shown: 'Something else' },
] as const;
export const LOOKED_WORDS = [
  { word: 'looked_sure', shown: 'Looked sure of themselves' },
  { word: 'looked_settled', shown: 'Looked settled' },
  { word: 'looked_unsure', shown: 'Looked unsure' },
  { word: 'looked_shaken', shown: 'Looked shaken' },
  { word: 'hard_to_tell', shown: 'Hard to tell' },
] as const;
export type MomentWord = (typeof MOMENT_WORDS)[number]['word'];
export type LookedWord = (typeof LOOKED_WORDS)[number]['word'];

interface EntryRow {
  entry_id: string;
  athlete_id: string;
  observed_on: string;
  moment: MomentWord;
  looked: LookedWord;
  what_showed_it: string | null;
  context_note: string | null;
  author_account_id: string | null;
  author_role: StaffNoteRole;
  created_at: string;
}

/** As a reader sees it: the author by display name, never an account id. */
export type ListedConfidenceEntry = Omit<EntryRow, 'author_account_id'> & { author_name: string; written_by_me: boolean };

const FIELDS = `entry_id, athlete_id, to_char(observed_on, 'YYYY-MM-DD') as observed_on, moment,
  looked, what_showed_it, context_note, author_account_id, author_role, created_at`;

const hidden = () => new NotFoundError('Not found', 'CONFIDENCE_ENTRY_NOT_FOUND');
const invalid = (message: string) => new ValidationError(message, 'CONFIDENCE_ENTRY_INVALID');

/**
 * Staff here who reach the athlete, and NOT the athlete: a login that is this athlete's own record
 * and also holds a staff seat reads, writes and hides nothing about itself (the table's guard
 * refuses the write too). The account row is read, as the guard reads it, not only the session.
 */
async function assertConfidenceAccess(actor: ActorIdentity, athleteId: string): Promise<StaffNoteRole> {
  const role = await staffRoleReachingAthlete(actor, athleteId);
  if (!role || actor.athleteId === athleteId) throw hidden();
  const self = await queryOne<{ one: number }>(
    'select 1 as one from pilot.accounts where account_id = $1 and athlete_id = $2', [actor.accountId, athleteId]);
  if (self) throw hidden();
  return role;
}

/** Inside the write's transaction: still staff here and the athlete still live, rows share-locked. */
async function relockWriter(client: PoolClient, actor: ActorIdentity, athleteId: string): Promise<StaffNoteRole> {
  const role = await lockStaffMembership(client, actor);
  if (!role || !(await lockLiveAthlete(client, actor.organizationId, athleteId))) throw hidden();
  return role;
}

function text(value: unknown, label: string, required: boolean): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed && !required && (value === undefined || value === null || typeof value === 'string')) return null;
  if (!trimmed) throw invalid(`${label} is required.`);
  if (trimmed.length > CONFIDENCE_TEXT_MAX) throw invalid(`${label} must be ${CONFIDENCE_TEXT_MAX} characters or fewer.`);
  return trimmed;
}

/** A calendar day as YYYY-MM-DD, or null for today. "Not later than tomorrow" is the table's rule. */
function dayFrom(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const day = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
  const parsed = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) throw invalid('The day must be a date (YYYY-MM-DD).');
  return day;
}

/** The guard's refusals a write can still meet after the checks above, as the caller should read them. */
function guardRefusal(error: unknown): unknown {
  const constraint = (error as { constraint?: unknown })?.constraint;
  if (constraint === 'pilot_confidence_entries_observed_on') return invalid('The day cannot be later than tomorrow.');
  // Reached only if the account gained the athlete record after the check above: the same hidden answer.
  if (constraint === 'pilot_confidence_entries_not_about_oneself') return hidden();
  return error;
}

function audit(client: PoolClient, actor: ActorIdentity, role: StaffNoteRole, eventType: 'create' | 'update', entryId: string, details: Record<string, unknown>) {
  return writePilotAuditEvent({
    event_type: eventType,
    actor_account_id: actor.accountId,
    actor_role: role,
    organization_id: actor.organizationId,
    entity_type: 'confidence_entry',
    entity_id: entryId,
    details,
    shadow_mirror: false,
  }, client);
}

/** Records one entry, in the caller's own name, about one athlete. */
export async function recordConfidenceEntry(input: {
  actor: ActorIdentity;
  athleteId: string;
  observedOn?: unknown;
  moment: unknown;
  looked: unknown;
  whatShowedIt?: unknown;
  contextNote?: unknown;
}): Promise<ListedConfidenceEntry> {
  if (!MOMENT_WORDS.some((entry) => entry.word === input.moment)) throw invalid('Choose when.');
  if (!LOOKED_WORDS.some((entry) => entry.word === input.looked)) throw invalid('Choose how sure of themselves they looked.');
  const whatShowedIt = text(input.whatShowedIt, 'What you saw', false);
  const contextNote = text(input.contextNote, 'What was going on', false);
  const observedOn = dayFrom(input.observedOn);
  await assertConfidenceAccess(input.actor, input.athleteId);
  const entryId = randomUUID();

  const row = await withTransaction(async (client) => {
    const role = await relockWriter(client, input.actor, input.athleteId);
    const inserted = await client.query<EntryRow>(
      `insert into pilot.confidence_entries (organization_id, entry_id, athlete_id, observed_on, moment,
         looked, what_showed_it, context_note, author_account_id, author_role)
       values ($1, $2, $3, coalesce($4::date, current_date), $5, $6, $7, $8, $9, $10)
       returning ${FIELDS}`,
      [input.actor.organizationId, entryId, input.athleteId, observedOn, input.moment, input.looked,
        whatShowedIt, contextNote, input.actor.accountId, role],
    ).catch((error: unknown) => { throw guardRefusal(error); });
    if (!inserted.rows[0]) throw new Error('Confidence entry insert returned no row');
    await audit(client, input.actor, role, 'create', entryId, { athlete_id: input.athleteId });
    return inserted.rows[0];
  });
  return (await asListed(input.actor, [row]))[0];
}

const CURSOR_PREFIX = 'c1.';
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const STAMP_SHAPE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;

/** A place in the list: the day, time and id of the last entry sent. It names no organization and no athlete. */
export type ConfidenceCursor = { observedOn: string; createdAt: string; entryId: string };

export function encodeConfidenceCursor(cursor: ConfidenceCursor): string {
  return CURSOR_PREFIX + Buffer.from(JSON.stringify([cursor.observedOn, cursor.createdAt, cursor.entryId])).toString('base64url');
}

/** True when the text is written as a cursor (whether or not it is a good one). */
export const looksLikeConfidenceCursor = (text: string): boolean => text.startsWith(CURSOR_PREFIX);

/** The place a cursor names, or null for a malformed one (which the list answers as an unknown id). */
export function decodeConfidenceCursor(text: string): ConfidenceCursor | null {
  if (!looksLikeConfidenceCursor(text) || text.length > 200) return null;
  try {
    const parts: unknown = JSON.parse(Buffer.from(text.slice(CURSOR_PREFIX.length), 'base64url').toString('utf8'));
    if (!Array.isArray(parts) || parts.length !== 3 || !parts.every((part) => typeof part === 'string')) return null;
    const [observedOn, createdAt, entryId] = parts as string[];
    if (!DAY_SHAPE.test(observedOn) || !STAMP_SHAPE.test(createdAt) || !UUID_SHAPE.test(entryId)) return null;
    if (new Date(`${observedOn}T00:00:00Z`).toISOString().slice(0, 10) !== observedOn) return null;
    return { observedOn, createdAt, entryId };
  } catch {
    return null;
  }
}

/**
 * One athlete's live entries, newest day first, a page at a time after `before`: an entry_id (that
 * entry must be live, or the page is empty, as for an unknown id) or a cursor (28D-F1: the place
 * itself, so paging does not need the entry it came from to still be there). `next` is the cursor
 * for the page after this one. A cursor is only a place in this athlete's list: the organization
 * and athlete always come from the caller and the access check.
 */
export async function listConfidenceEntries(
  actor: ActorIdentity,
  athleteId: string,
  before?: string | ConfidenceCursor | null,
): Promise<{ entries: ListedConfidenceEntry[]; more: boolean; next: string | null }> {
  await assertConfidenceAccess(actor, athleteId);
  const byPlace = typeof before === 'object' && before !== null;
  const rows = await query<EntryRow & { cursor_created_at: string }>(
    `select ${FIELDS}, f.created_at::text as cursor_created_at from pilot.confidence_entries f
      where f.organization_id = $1 and f.athlete_id = $2 and f.removed_at is null
        and (${byPlace
    ? '(f.observed_on, f.created_at, f.entry_id) < ($4::date, $5::timestamptz, $6::uuid)'
    : `$3::uuid is null or (f.observed_on, f.created_at, f.entry_id) < (
          select b.observed_on, b.created_at, b.entry_id from pilot.confidence_entries b
           where b.organization_id = $1 and b.athlete_id = $2 and b.entry_id = $3::uuid and b.removed_at is null)`})
      order by f.observed_on desc, f.created_at desc, f.entry_id desc
      limit ${PAGE_SIZE + 1}`,
    byPlace
      ? [actor.organizationId, athleteId, null, before.observedOn, before.createdAt, before.entryId]
      : [actor.organizationId, athleteId, before ?? null],
  );
  const page = rows.slice(0, PAGE_SIZE);
  const last = page[page.length - 1];
  const next = last ? encodeConfidenceCursor({ observedOn: last.observed_on, createdAt: last.cursor_created_at, entryId: last.entry_id }) : null;
  return { entries: await asListed(actor, page.map((row) => { const { cursor_created_at: placeOnly, ...shown } = row; void placeOnly; return shown; })), more: rows.length > PAGE_SIZE, next };
}

/** Hides one of the caller's OWN entries. The row stays and is never listed again. */
export async function hideConfidenceEntry(actor: ActorIdentity, entryId: string): Promise<void> {
  const before = await queryOne<EntryRow>(
    `select ${FIELDS} from pilot.confidence_entries where organization_id = $1 and entry_id = $2 and removed_at is null`,
    [actor.organizationId, entryId],
  );
  if (!before) throw hidden();
  await assertConfidenceAccess(actor, before.athlete_id);

  await withTransaction(async (client) => {
    const role = await relockWriter(client, actor, before.athlete_id);
    const removed = await client.query(
      `update pilot.confidence_entries set removed_at = now(), removed_by_account_id = $3
        where organization_id = $1 and entry_id = $2 and author_account_id = $3 and removed_at is null`,
      [actor.organizationId, entryId, actor.accountId],
    );
    if (removed.rowCount !== 1) {
      if (before.author_account_id === actor.accountId) throw hidden();
      throw new ForbiddenError('Only the coach who wrote this entry may hide it.', 'CONFIDENCE_ENTRY_AUTHOR_ONLY');
    }
    await audit(client, actor, role, 'update', entryId, { athlete_id: before.athlete_id, removed: true });
  });
}

async function asListed(actor: ActorIdentity, rows: EntryRow[]): Promise<ListedConfidenceEntry[]> {
  const names = new Map<string, string>();
  const listed: ListedConfidenceEntry[] = [];
  for (const { author_account_id: author, ...shown } of rows) {
    const key = `${shown.author_role}:${author}`;
    if (author !== null && !names.has(key)) names.set(key, await getStaffAuthorName(actor.organizationId, author, shown.author_role));
    listed.push({ ...shown, author_name: names.get(key) ?? STAFF_AUTHOR_NAME_FLOOR, written_by_me: author !== null && author === actor.accountId });
  }
  return listed;
}
