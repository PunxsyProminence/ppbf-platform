import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { NotFoundError, ValidationError } from '@/src/server/pilot/errors';
import { isCalendarDay, readGapStartDays, recordGapStartDay } from '@/src/server/pilot/gapStartDay';
import { hiddenNotFound, isUuid, jsonError, nullIfAccessRefused, requirePrincipal, requireRole } from '@/src/server/pilot/http';
import { refuseSaveMadeByAnotherAccount, SAVE_MADE_BY_FIELD } from '@/src/server/pilot/queuedSaveAccount';

export const runtime = 'nodejs';

/*
  /api/pilot/progression/gaps/start-day -- the first day a gap's work was done (SHADOW U5 design 7.3).

  POST sets, changes or clears it. GET is what the control on the gap's card reads: the start-day
  fields only, for the gaps that can take one. No reading, outcome or verdict is on this route.
  GET also names the account that read (the caller's own), so the page saves as the account whose read it shows.

  WHO: staff of the athlete's gym. The organization is the session's, never the body's. An athlete or
  gap in another gym, one that is not there and one that was deleted all answer the same hidden not-found.
*/

const ROUTE = 'progression/gaps/start-day';
const MAX_VERSION = 2_147_483_646;

/** Never cached, refusals included: a possibly minor athlete's record, and the caller's account id, on a shared tablet. */
function uncached(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

function requiredId(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '' || value.includes('\u0000')) {
    throw new ValidationError(`${field} is required.`);
  }
  return value;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'admin', 'organization_admin']);
    const athleteId = requiredId(request.nextUrl.searchParams.get('athlete_id'), 'athlete_id');

    const items = await nullIfAccessRefused(ROUTE, async () => {
      await assertActorCanAccessAthlete(principal, athleteId);
      return readGapStartDays(principal.organizationId, athleteId);
    });
    return uncached(items ? NextResponse.json({ items, read_by_account_id: principal.accountId }) : hiddenNotFound());
  } catch (error) {
    return uncached(jsonError(error));
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['coach', 'admin', 'organization_admin']);

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ValidationError('The request body must be a JSON object.');
    }
    // Required here, and checked before the helper, which lets a missing one through.
    requiredId(body[SAVE_MADE_BY_FIELD], SAVE_MADE_BY_FIELD);
    refuseSaveMadeByAnotherAccount(body, principal);

    const athleteId = requiredId(body.athlete_id, 'athlete_id');
    const gapId = requiredId(body.gap_id, 'gap_id');
    const { day, request_id: requestId, expected_start_day_version: expectedVersion } = body;
    if (day !== null && !isCalendarDay(day)) {
      throw new ValidationError('day must be a calendar day (YYYY-MM-DD), or null to clear it.');
    }
    if (!isUuid(requestId)) throw new ValidationError('request_id must be a UUID.');
    if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 0 || expectedVersion > MAX_VERSION) {
      throw new ValidationError('expected_start_day_version must be a whole number.');
    }

    const result = await nullIfAccessRefused(ROUTE, async () => {
      await assertActorCanAccessAthlete(principal, athleteId);
      return recordGapStartDay({
        actor: principal, athleteId, gapId, day, requestId: requestId.toLowerCase(), expectedVersion,
      });
    });
    if (!result) return uncached(hiddenNotFound());

    const stored = { gap_id: gapId, start_day: result.startDay, start_day_version: result.version };
    return uncached(result.status === 'version_conflict'
      ? NextResponse.json({
        error: 'The start day was changed since this page read it. Check it and save again.',
        code: 'START_DAY_VERSION_CONFLICT',
        ...stored,
      }, { status: 409 })
      : NextResponse.json({ ...stored, status: result.status }));
  } catch (error) {
    return uncached(error instanceof NotFoundError ? hiddenNotFound() : jsonError(error));
  }
}
