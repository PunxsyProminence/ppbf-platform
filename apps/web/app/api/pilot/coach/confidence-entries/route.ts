import { NextResponse, type NextRequest } from 'next/server';

import { type ActorIdentity, requireRole } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import {
  CONFIDENCE_ENTRY_ROLES,
  CONFIDENCE_TEXT_MAX,
  LOOKED_WORDS,
  MOMENT_WORDS,
  type ListedConfidenceEntry,
  decodeConfidenceCursor,
  looksLikeConfidenceCursor,
  hideConfidenceEntry,
  listConfidenceEntries,
  recordConfidenceEntry,
} from '@/src/server/pilot/confidenceEntries';
import { hiddenNotFound, jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * A coach's dated entries on how sure of themselves one athlete looked at one moment (CAP-J-003;
 * CONF-1). Stability is for the coach to read from the entries over time; nothing is computed.
 *   GET    ?athleteId=[&before=<entryId or the `next` of the last page>]  live entries, newest day first, 100 a page (`more`, `next`)
 *   POST   { athleteId, observedOn?, moment, looked, whatShowedIt?, contextNote? }
 *   DELETE ?entryId=                       hides one of the caller's OWN entries
 * STAFF ONLY. requireRole is the cheap first refusal; the module decides the rest (active
 * membership here + assertActorCanAccessAthlete). Out of reach answers the hidden not-found.
 * Nothing here is a score, count, trend or label. An account id is in no response.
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
const present = (row: ListedConfidenceEntry) => ({
  entry_id: row.entry_id,
  athlete_id: row.athlete_id,
  observed_on: row.observed_on,
  moment: row.moment,
  looked: row.looked,
  what_showed_it: row.what_showed_it,
  context_note: row.context_note,
  author_name: row.author_name,
  author_role: row.author_role,
  created_at: row.created_at,
  own: row.written_by_me,
});

/** The module's hidden refusal becomes exactly the shared hidden not-found. */
function answer(error: unknown): NextResponse {
  return (error as { code?: unknown })?.code === 'CONFIDENCE_ENTRY_NOT_FOUND' ? hiddenNotFound() : jsonError(error);
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...CONFIDENCE_ENTRY_ROLES]);
    const params = request.nextUrl.searchParams;
    const athleteId = athleteIdFrom(params.get('athleteId'));
    const beforeText = params.get('before')?.trim() ?? '';
    // A cursor (the `next` of a page) is a place in the list, so it pages whether or not the entry it
    // came from was removed since; a malformed one answers as an unknown id does (an empty page).
    const before = beforeText === '' ? null
      : looksLikeConfidenceCursor(beforeText) ? (decodeConfidenceCursor(beforeText) ?? '00000000-0000-4000-8000-000000000000')
        : entryIdFrom(beforeText, 'before');
    const page = await listConfidenceEntries(actorOf(principal), athleteId, before);
    return NextResponse.json(
      { ok: true, words: { moment: MOMENT_WORDS, looked: LOOKED_WORDS }, text_max: CONFIDENCE_TEXT_MAX, entries: page.entries.map(present), more: page.more, next: page.next },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return answer(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...CONFIDENCE_ENTRY_ROLES]);
    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Request body must be a JSON object.');
    const b = body as Record<string, unknown>;
    const entry = await recordConfidenceEntry({
      actor: actorOf(principal),
      athleteId: athleteIdFrom(b.athleteId),
      observedOn: b.observedOn,
      moment: b.moment,
      looked: b.looked,
      whatShowedIt: noNul(b.whatShowedIt),
      contextNote: noNul(b.contextNote),
    });
    return NextResponse.json({ ok: true, entry: present(entry) }, { status: 201 });
  } catch (error) {
    return answer(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...CONFIDENCE_ENTRY_ROLES]);
    const entryId = entryIdFrom(request.nextUrl.searchParams.get('entryId'), 'entryId');
    await hideConfidenceEntry(actorOf(principal), entryId);
    return NextResponse.json({ ok: true, entry_id: entryId });
  } catch (error) {
    return answer(error);
  }
}
