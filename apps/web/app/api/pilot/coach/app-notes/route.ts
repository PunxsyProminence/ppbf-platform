import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { getNoteEvent, markNoteSeen } from '@/src/server/pilot/appNotes';
import { NotFoundError, ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// The one-tap "seen" on an app note (Backbone P14; spine.json app_notes rule:
// who and when, no reason). Lane BB-2, PR BB2-12.
//
// WHO. Coaches, organization admins and admins, and only on a showing whose
// member assertActorCanAccessAthlete admits -- the sparring-exposure and P22
// pattern (plan PR #2309 "Permissions"). Athletes and parents stop at the role
// gate. The organization is always the principal's own.
//
// WHAT IS WRITTEN. seen_by is the principal, never a body field; the database
// stamps seen_at and keeps both set once (the app-note-events migration's
// guard). A second tap is a 409. "Not yours" and "not real" are the same 404,
// so ids cannot be probed. Nothing here holds or changes any save.
//
// STRICT BODY: { event_id } only.

const APP_NOTE_ROLES = ['coach', 'organization_admin', 'admin'] as const;
const NO_STORE = { 'cache-control': 'private, no-store' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...APP_NOTE_ROLES]);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError('Request body must be JSON.');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ValidationError('Request body must be a JSON object.');
    }
    const input = body as Record<string, unknown>;
    const unknownKeys = Object.keys(input).filter((key) => key !== 'event_id');
    if (unknownKeys.length > 0) throw new ValidationError(`Unsupported field(s): ${unknownKeys.join(', ')}`);
    if (typeof input.event_id !== 'string' || !input.event_id.trim()) throw new ValidationError('Missing event_id');

    const eventId = input.event_id.trim();
    const notFound = new NotFoundError('Not found: no such note showing');
    if (!UUID.test(eventId)) throw notFound;
    const event = await getNoteEvent(principal.organizationId, eventId);
    if (!event) throw notFound;
    try {
      await assertActorCanAccessAthlete(principal, event.athlete_id);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Forbidden')) throw notFound;
      throw error;
    }

    const seen = await markNoteSeen({ organizationId: principal.organizationId, eventId, accountId: principal.accountId });
    if (!seen) throw notFound;
    return NextResponse.json({ ok: true, event: seen }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
