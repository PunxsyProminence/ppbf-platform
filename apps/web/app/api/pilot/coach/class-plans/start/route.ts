import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { startAthleteOnTrack } from '@/src/server/pilot/athleteTrackStart';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Start an athlete on a class plan (lane W6-TRK, TRK-2): one DRAFT development
// block per block of the plan, dated from the start day, each pointing at the
// plan block it came from. The coach reviews and activates them on the
// development-blocks screen; a family sees a block only once it is active.
//
// POST { athlete_id, track_id, starts_on, load_tick? }
//   track_id        the plan's id as Class plans shows it
//   starts_on       first day of the first block, YYYY-MM-DD
//   load_tick       the coach's per-athlete tick, read only for a plan that
//                   carries load or taper percentages and an athlete under 18
//                   or with no date of birth; never stored
//
// WHO: the same list as the development-blocks route, 'coach',
// 'organization_admin' and 'admin' (owner decision 2026-08-28, "Admin and
// coaches"), and the athlete must be one the caller can reach. startAthleteOnTrack
// repeats both checks beside the write, because the role on this principal is the
// account's home role and the role that governs a write is the membership's.
// The organization is the principal's, always: a client-supplied
// organization_id is never read.
const AUTHOR_ROLES = ['coach', 'organization_admin', 'admin'] as const;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...AUTHOR_ROLES]);

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new ValidationError('The request body must be JSON.', 'TRACK_START_INVALID');
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new ValidationError('The request body must be a JSON object.', 'TRACK_START_INVALID');
    }

    const athleteId = text(body.athlete_id);
    if (!athleteId) {
      throw new ValidationError('Choose an athlete to start on this class plan.', 'TRACK_START_INVALID');
    }

    const result = await startAthleteOnTrack({
      actor: principal,
      athleteId,
      trackId: text(body.track_id),
      startsOn: text(body.starts_on),
      loadTickAcknowledged: body.load_tick === true,
    });

    // Null: the athlete is not in this organization or not one this caller can
    // reach. One answer for both, so the route cannot be used to find out that
    // an athlete exists.
    if (!result) {
      return NextResponse.json({ error: 'Athlete not found in this organization.' }, { status: 404 });
    }

    return NextResponse.json(
      { ok: true, ...result },
      { status: result.created ? 201 : 200, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return jsonError(error);
  }
}
