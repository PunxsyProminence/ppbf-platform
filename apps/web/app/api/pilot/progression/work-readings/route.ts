import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, nullIfAccessRefused, requirePrincipal, requireRole } from '@/src/server/pilot/http';
import { gapAthleteId, readWorkReadings, type WorkReadingsSubject } from '@/src/server/pilot/improvementWorkReadingsLoader';
import { DECISION_LOOP_ROLES } from '@/src/server/pilot/shadowRoleSets';

export const runtime = 'nodejs';

// "Readings around each piece of work" (ALGO-IMPROVE slice 8; docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, the route
// "Readings around the work"). Staff only, with the SHADOW decision-loop roles: no athlete or parent route reads it. Access is
// asked on the athlete stored on the row, the gap's own, and the gym is the signed-in person's. A gap of another athlete, an
// athlete of another gym, a deleted one and an id that does not exist all get the same 404. Only the listed fields are read.
// Never cached: limits, holds and restrictions are in it.

const FIELDS = new Set(['athlete_id', 'gap_id', 'behaviour_key', 'target']);

export async function GET(request: NextRequest) {
  const response = await answer(request);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

function subjectOf(params: URLSearchParams): { athleteId: string; subject: WorkReadingsSubject } {
  const names = [...params.keys()];
  if (names.some((name) => !FIELDS.has(name)) || new Set(names).size !== names.length) {
    throw new ValidationError('Only athlete_id and one of gap_id, behaviour_key or target=energy are read, each once.');
  }
  const athleteId = params.get('athlete_id');
  const gapId = params.get('gap_id');
  const behaviourKey = params.get('behaviour_key');
  const target = params.get('target');
  if (!athleteId || [gapId, behaviourKey, target].filter((value) => value !== null).length !== 1 || (target !== null && target !== 'energy')
    || gapId === '' || behaviourKey === '') {
    throw new ValidationError('Send athlete_id and one of gap_id, behaviour_key or target=energy.');
  }
  return { athleteId, subject: gapId ? { gapId } : behaviourKey ? { behaviourKey } : { energy: true } };
}

async function answer(request: NextRequest): Promise<NextResponse> {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DECISION_LOOP_ROLES]);
    const { athleteId, subject } = subjectOf(request.nextUrl.searchParams);
    const stored = 'gapId' in subject ? await gapAthleteId(principal.organizationId, subject.gapId) : athleteId;
    if (stored !== athleteId) return hiddenNotFound();
    const allowed = await nullIfAccessRefused('progression/work-readings', () => assertActorCanAccessAthlete(principal, stored));
    if (allowed === null) return hiddenNotFound();
    const read = await readWorkReadings(principal.organizationId, stored, subject);
    return read === null ? hiddenNotFound() : NextResponse.json(read);
  } catch (error) {
    return jsonError(error);
  }
}
