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
 * Frustration responses (CAP-J-004, CAP-G-010; lane FRUST-1, OVERWATCH: GO on #2505): a coach's
 * own entry on how one athlete responded to frustration. NOTHING IS SCORED: no count, trend,
 * summary, flag, AI reading, trait or mental-health/personality label (OWNER_DECISIONS.md:654).
 *
 * STAFF ONLY: coach, organization_admin, admin with an ACTIVE membership here, for an athlete
 * assertActorCanAccessAthlete lets them reach, run with the membership role -- sessionStaffNotes.ts's
 * staff-and-reach rule and row locks, reused. No athlete, guardian, volunteer, board or
 * platform_owner reader exists or may be added (OD-2026-10-10-003 ruling 3). Anything out of reach
 * answers as if it did not exist. Entries are never edited; only the author hides one (the
 * UPDATE's own WHERE, and the table's guard trigger).
 *
 * AUDIT: entity 'frustration_response', ids only, shadow_mirror false, in the write's transaction.
 * The type is on neither read allow-list in auditReadAllowlist.ts (COACH_ALLOWED_AUDIT_ENTITY_TYPES,
 * FAMILY_ALLOWED_AUDIT_ENTITY_TYPES), so no coach or family general reader serves these rows; an
 * organization admin's audit/get reads them (every type, ids only), as for session_staff_note.
 * details carry the athlete_id, so a write counts as activity for sessionAutoClose.ts signal 8
 * ("any audited write naming the athlete", ruling A1), as a staff note's write does.
 */

// Its own list, not an alias of STAFF_NOTE_ROLES: widening who writes staff notes must not widen this.
export const FRUSTRATION_RESPONSE_ROLES = ['coach', 'organization_admin', 'admin'] as const;
export const FRUSTRATION_TEXT_MAX = 500;
const PAGE_SIZE = 100;

/** Stored word and the words shown for it; the table's check holds the same six. */
export const RESPONSE_WORDS = [
  { word: 'kept_working', shown: 'Kept working' },
  { word: 'went_quiet', shown: 'Went quiet' },
  { word: 'showed_it', shown: 'Showed it out loud' },
  { word: 'rushed_or_forced', shown: 'Rushed or forced it' },
  { word: 'stepped_away', shown: 'Stepped away' },
  { word: 'something_else', shown: 'Something else' },
] as const;
export type ResponseWord = (typeof RESPONSE_WORDS)[number]['word'];

interface EntryRow {
  entry_id: string;
  athlete_id: string;
  observed_on: string;
  set_off_by: string;
  response_word: ResponseWord;
  response_note: string | null;
  back_to_work: string | null;
  author_account_id: string | null;
  author_role: StaffNoteRole;
  created_at: string;
}

/** As a reader sees it: the author by display name, never an account id. */
export type ListedFrustrationResponse = Omit<EntryRow, 'author_account_id'> & { author_name: string; written_by_me: boolean };

const FIELDS = `entry_id, athlete_id, to_char(observed_on, 'YYYY-MM-DD') as observed_on, set_off_by,
  response_word, response_note, back_to_work, author_account_id, author_role, created_at`;

const hidden = () => new NotFoundError('Not found', 'FRUSTRATION_RESPONSE_NOT_FOUND');
const invalid = (message: string) => new ValidationError(message, 'FRUSTRATION_RESPONSE_INVALID');

/**
 * Staff here who reach the athlete, and NOT the athlete: a login that is this athlete's own record
 * and also holds a staff seat reads, writes and hides nothing about itself (the table's guard
 * refuses the write too). The account row is read, as the guard reads it, not only the session.
 */
async function assertFrustrationAccess(actor: ActorIdentity, athleteId: string): Promise<StaffNoteRole> {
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
  if (trimmed.length > FRUSTRATION_TEXT_MAX) throw invalid(`${label} must be ${FRUSTRATION_TEXT_MAX} characters or fewer.`);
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
  if (constraint === 'pilot_frustration_responses_observed_on') return invalid('The day cannot be later than tomorrow.');
  // Reached only if the account gained the athlete record after the check above: the same hidden answer.
  if (constraint === 'pilot_frustration_responses_not_about_oneself') return hidden();
  return error;
}

function audit(client: PoolClient, actor: ActorIdentity, role: StaffNoteRole, eventType: 'create' | 'update', entryId: string, details: Record<string, unknown>) {
  return writePilotAuditEvent({
    event_type: eventType,
    actor_account_id: actor.accountId,
    actor_role: role,
    organization_id: actor.organizationId,
    entity_type: 'frustration_response',
    entity_id: entryId,
    details,
    shadow_mirror: false,
  }, client);
}

/** Records one entry, in the caller's own name, about one athlete. */
export async function recordFrustrationResponse(input: {
  actor: ActorIdentity;
  athleteId: string;
  observedOn?: unknown;
  setOffBy: unknown;
  responseWord: unknown;
  responseNote?: unknown;
  backToWork?: unknown;
}): Promise<ListedFrustrationResponse> {
  const setOffBy = text(input.setOffBy, 'What set it off', true);
  if (!RESPONSE_WORDS.some((entry) => entry.word === input.responseWord)) throw invalid('Choose one of the response words.');
  const responseNote = text(input.responseNote, 'How', false);
  const backToWork = text(input.backToWork, 'What it took to get back', false);
  const observedOn = dayFrom(input.observedOn);
  await assertFrustrationAccess(input.actor, input.athleteId);
  const entryId = randomUUID();

  const row = await withTransaction(async (client) => {
    const role = await relockWriter(client, input.actor, input.athleteId);
    const inserted = await client.query<EntryRow>(
      `insert into pilot.frustration_responses (organization_id, entry_id, athlete_id, observed_on, set_off_by,
         response_word, response_note, back_to_work, author_account_id, author_role)
       values ($1, $2, $3, coalesce($4::date, current_date), $5, $6, $7, $8, $9, $10)
       returning ${FIELDS}`,
      [input.actor.organizationId, entryId, input.athleteId, observedOn, setOffBy, input.responseWord,
        responseNote, backToWork, input.actor.accountId, role],
    ).catch((error: unknown) => { throw guardRefusal(error); });
    if (!inserted.rows[0]) throw new Error('Frustration response insert returned no row');
    await audit(client, input.actor, role, 'create', entryId, { athlete_id: input.athleteId });
    return inserted.rows[0];
  });
  return (await asListed(input.actor, [row]))[0];
}

/** One athlete's live entries, newest day first, a page at a time after `before` (an entry_id). */
export async function listFrustrationResponses(
  actor: ActorIdentity,
  athleteId: string,
  before?: string | null,
): Promise<{ entries: ListedFrustrationResponse[]; more: boolean }> {
  await assertFrustrationAccess(actor, athleteId);
  const rows = await query<EntryRow>(
    `select ${FIELDS} from pilot.frustration_responses f
      where f.organization_id = $1 and f.athlete_id = $2 and f.removed_at is null
        and ($3::uuid is null or (f.observed_on, f.created_at, f.entry_id) < (
          select b.observed_on, b.created_at, b.entry_id from pilot.frustration_responses b
           where b.organization_id = $1 and b.athlete_id = $2 and b.entry_id = $3::uuid))
      order by f.observed_on desc, f.created_at desc, f.entry_id desc
      limit ${PAGE_SIZE + 1}`,
    [actor.organizationId, athleteId, before ?? null],
  );
  return { entries: await asListed(actor, rows.slice(0, PAGE_SIZE)), more: rows.length > PAGE_SIZE };
}

/** Hides one of the caller's OWN entries. The row stays and is never listed again. */
export async function removeFrustrationResponse(actor: ActorIdentity, entryId: string): Promise<void> {
  const before = await queryOne<EntryRow>(
    `select ${FIELDS} from pilot.frustration_responses where organization_id = $1 and entry_id = $2 and removed_at is null`,
    [actor.organizationId, entryId],
  );
  if (!before) throw hidden();
  await assertFrustrationAccess(actor, before.athlete_id);

  await withTransaction(async (client) => {
    const role = await relockWriter(client, actor, before.athlete_id);
    const removed = await client.query(
      `update pilot.frustration_responses set removed_at = now(), removed_by_account_id = $3
        where organization_id = $1 and entry_id = $2 and author_account_id = $3 and removed_at is null`,
      [actor.organizationId, entryId, actor.accountId],
    );
    if (removed.rowCount !== 1) {
      if (before.author_account_id === actor.accountId) throw hidden();
      throw new ForbiddenError('Only the coach who wrote this entry may remove it.', 'FRUSTRATION_RESPONSE_AUTHOR_ONLY');
    }
    await audit(client, actor, role, 'update', entryId, { athlete_id: before.athlete_id, removed: true });
  });
}

async function asListed(actor: ActorIdentity, rows: EntryRow[]): Promise<ListedFrustrationResponse[]> {
  const names = new Map<string, string>();
  const listed: ListedFrustrationResponse[] = [];
  for (const { author_account_id: author, ...shown } of rows) {
    const key = `${shown.author_role}:${author}`;
    if (author !== null && !names.has(key)) names.set(key, await getStaffAuthorName(actor.organizationId, author, shown.author_role));
    listed.push({ ...shown, author_name: names.get(key) ?? STAFF_AUTHOR_NAME_FLOOR, written_by_me: author !== null && author === actor.accountId });
  }
  return listed;
}
