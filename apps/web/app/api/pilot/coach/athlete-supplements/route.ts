import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import {
  correctSupplementEntryAsCoach,
  listSupplementEntries,
  parseSupplementBody,
  readSupplementWriterIds,
} from '@/src/server/pilot/athleteNutritionLogs';
import { withWriterNames } from '@/src/server/pilot/coachWriterNames';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// Staff read and coach correction of ONE athlete's supplement entries (NUTRI-1 PR 8;
// docs/current/NUTRI1_PLAN.md section 4.2). The athlete's own route (/api/pilot/athlete/supplements) is
// self only; this is the separate staff surface, as coach/athlete-check-in is for the check-in.
//
// TWO GATES, IN ORDER, BEFORE ANY READ OR WRITE. requireRole says which staff may do this at all; then
// assertActorCanAccessAthlete says whose: any live athlete of the caller's own gym (issue #1480 for a coach;
// the organization arm for an admin). A deleted athlete, another gym's athlete and an id that names no one
// get the same refusal. Athlete, parent, board, platform owner and every other role stop at the first gate.
//
// GET: coach, organization_admin and admin read the athlete's current entries (nothing replaces them), newest
// start first, as stored. Nothing derived, null where not given.
// POST: a COACH ONLY corrects one of the athlete's current entries with a new row (the original stays, no time
// window; OD-2026-12-04-029). The organization admin and admin read but do not correct (the body-mass split),
// and nobody here CREATES a first entry: corrects_use_id is required. The body is the whole corrected entry.
// A stale target is a 409, an entry that is not this athlete's is a 404. The organization is the caller's own
// and never taken from the request.

const SUPPLEMENT_READ_ROLES = ['coach', 'organization_admin', 'admin'] as const;
const SUPPLEMENT_CORRECT_ROLES = ['coach'] as const;

// Never cached: a possibly minor athlete's own health words.
const NO_STORE = { 'Cache-Control': 'private, no-store' };

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...SUPPLEMENT_READ_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athlete_id')?.trim();
    if (!athleteId) throw new ValidationError('Missing athlete_id.');
    await assertActorCanAccessAthlete(principal, athleteId);

    const list = await listSupplementEntries(principal.organizationId, athleteId);
    // Who wrote each row a coach corrected, by name (never by account id): the same name source as the targets route.
    const entries = await withWriterNames(principal.organizationId, list.entries, (entry) => entry.use_id, await readSupplementWriterIds(principal.organizationId, athleteId, list.entries.map((entry) => entry.use_id)));
    return NextResponse.json({ entries, more: list.more }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...SUPPLEMENT_CORRECT_ROLES]);

    const body: unknown = await request.json().catch(() => null);
    const athleteId = body !== null && typeof body === 'object' && !Array.isArray(body)
      && typeof (body as Record<string, unknown>).athlete_id === 'string'
      ? ((body as Record<string, unknown>).athlete_id as string).trim()
      : '';
    if (!athleteId) throw new ValidationError('Missing athlete_id.');
    await assertActorCanAccessAthlete(principal, athleteId);

    const parsed = parseSupplementBody(body);
    if (!parsed.ok) throw new ValidationError(parsed.error, 'ATHLETE_SUPPLEMENT_INVALID');
    const entry = await correctSupplementEntryAsCoach(principal, athleteId, parsed.correctsUseId, parsed.values);
    return NextResponse.json({ entry }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
