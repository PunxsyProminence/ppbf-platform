import { NextResponse, type NextRequest } from 'next/server';

import { type ActorIdentity, requireRole } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import {
  BACK_ON_TASK_WORDS,
  RESET_ENTRY_ROLES,
  RESET_TEXT_MAX,
  RESET_WORDS,
  SETBACK_WORDS,
  type ListedResetEntry,
  hideResetEntry,
  listResetEntries,
  recordResetEntry,
} from '@/src/server/pilot/resetEntries';
import { hiddenNotFound, jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * A coach's entries on how one athlete reset after something went wrong (CAP-J-005; RESET-1).
 *   GET    ?athleteId=[&before=<entryId>]  live entries, newest day first, 100 a page (`more`)
 *   POST   { athleteId, observedOn?, setback, whatHappened?, resetHow, resetNote?, backOnTask? }
 *   DELETE ?entryId=                       hides one of the caller's OWN entries
 * STAFF ONLY. requireRole is the cheap first refusal; the module decides the rest (active
 * membership here + assertActorCanAccessAthlete). Out of reach answers the hidden not-found.
 * Nothing here is a score, count or label. An account id is in no response.
 */

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUL = '\u0000';

const actorOf = (p: ActorIdentity): ActorIdentity => ({ accountId: p.accountId, role: p.role, organizationId: p.organizationId, athleteId: p.athleteId });

function athleteIdFrom(value: unknown): string {
  const athleteId = typeof value === 'string' ? value.trim() : '';
  if (!athleteId || athleteId.length > 300 || athleteId.includes(NUL)) throw new ValidationError('athleteId is required.');
  return athleteId;
}

function entryIdFrom(value: unknown, field: string): string {
  const entryId = typeof value === 'string' ? value.trim() : '';
  if (!UUID_SHAPE.test(entryId)) throw new ValidationError(`${field} must be an entry id.`);
  return entryId;
}

/** Postgres text cannot hold a NUL byte: refused here, not answered as a 500. */
function noNul(value: unknown): unknown {
  if (typeof value === 'string' && value.includes(NUL)) throw new ValidationError('Text cannot contain a NUL character.');
  return value;
}

// Field by field, so a column added to the module's row never reaches a response by default.
const present = (row: ListedResetEntry) => ({
  entry_id: row.entry_id,
  athlete_id: row.athlete_id,
  observed_on: row.observed_on,
  setback: row.setback,
  what_happened: row.what_happened,
  reset_how: row.reset_how,
  reset_note: row.reset_note,
  back_on_task: row.back_on_task,
  author_name: row.author_name,
  author_role: row.author_role,
  created_at: row.created_at,
  own: row.written_by_me,
});

/** The module's hidden refusal becomes exactly the shared hidden not-found. */
function answer(error: unknown): NextResponse {
  return (error as { code?: unknown })?.code === 'RESET_ENTRY_NOT_FOUND' ? hiddenNotFound() : jsonError(error);
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...RESET_ENTRY_ROLES]);
    const params = request.nextUrl.searchParams;
    const athleteId = athleteIdFrom(params.get('athleteId'));
    const before = params.get('before') ? entryIdFrom(params.get('before'), 'before') : null;
    const page = await listResetEntries(actorOf(principal), athleteId, before);
    return NextResponse.json(
      { ok: true, words: { setback: SETBACK_WORDS, reset_how: RESET_WORDS, back_on_task: BACK_ON_TASK_WORDS }, text_max: RESET_TEXT_MAX, entries: page.entries.map(present), more: page.more },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return answer(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...RESET_ENTRY_ROLES]);
    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Request body must be a JSON object.');
    const b = body as Record<string, unknown>;
    const entry = await recordResetEntry({
      actor: actorOf(principal),
      athleteId: athleteIdFrom(b.athleteId),
      observedOn: b.observedOn,
      setback: b.setback,
      whatHappened: noNul(b.whatHappened),
      resetHow: b.resetHow,
      resetNote: noNul(b.resetNote),
      backOnTask: b.backOnTask,
    });
    return NextResponse.json({ ok: true, entry: present(entry) }, { status: 201 });
  } catch (error) {
    return answer(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...RESET_ENTRY_ROLES]);
    const entryId = entryIdFrom(request.nextUrl.searchParams.get('entryId'), 'entryId');
    await hideResetEntry(actorOf(principal), entryId);
    return NextResponse.json({ ok: true, entry_id: entryId });
  } catch (error) {
    return answer(error);
  }
}
