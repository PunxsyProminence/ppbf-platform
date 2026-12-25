import { NextResponse, type NextRequest } from 'next/server';

import { gymDayIso } from '@/src/lib/gymTime';
import { type ActorIdentity, requireRole } from '@/src/server/pilot/access';
import { HEIGHT_ROLES, heightAccessibleAthleteIds } from '@/src/server/pilot/athleteHeights';
import { getAthletesForCoach } from '@/src/server/pilot/entities';
import { ConflictError, ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { TEST_DAY_MAX_ROWS, parseTestDay, recordTestDay } from '@/src/server/pilot/testDay';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The quarterly test day (OD-2026-10-17-026): height, jumps and the 20-m
 * shuttle for a group, on one date, in one save.
 *
 *   POST { action: 'accessible_athletes', expected_organization_id,
 *          expected_account_id }
 *                       the athletes of this gym this caller may record for,
 *                       by name and id
 *   POST { administered_on?, request_key, expected_organization_id,
 *          expected_account_id, rows: [{ athlete_id, height_cm?,
 *          cmj_cm?, broad_cm?, shuttle_level?, shuttle_number? }] }
 *                       writes every filled cell and its audit rows in one
 *                       transaction, or nothing; a retry of the same
 *                       request_key writes nothing new, says how many were
 *                       already saved, and names any cell an earlier attempt
 *                       saved that this form no longer carries
 *
 * The expected ids are the gym and account the form was filled in under. Another
 * tab can change the sign-in before the save arrives, and athlete ids are unique
 * only within a gym, so a save whose ids are not the session's own is refused
 * before anything is written (DF-05), and so is the roster read, before any
 * athlete is read (DF-07). They only refuse: the actor is always the
 * session's.
 *
 * Authorization lives in testDay.ts / athleteHeights.ts (an active staff seat
 * here + the athlete chokepoint for every row); requireRole is the cheap first
 * refusal for roles that can never pass it.
 */

function actorOf(principal: ActorIdentity): ActorIdentity {
  return {
    accountId: principal.accountId,
    role: principal.role,
    organizationId: principal.organizationId,
    athleteId: principal.athleteId,
  };
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...HEIGHT_ROLES]);
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('The request body must be JSON.');
    const actor = actorOf(principal);

    if (body.action !== undefined && body.action !== 'accessible_athletes') {
      throw new ValidationError("action must be 'accessible_athletes', or omitted to save.");
    }

    if (typeof body.expected_organization_id !== 'string' || typeof body.expected_account_id !== 'string') {
      // A page opened before this check existed does not say whose form it is. No save may skip the
      // check, and that page's own held key does not survive the reload, so the words say to look first.
      throw new ValidationError(
        'This page is out of date, so nothing from this press was saved. Reload the page and enter the numbers again. '
          + "If an earlier press got no answer, check the athletes' results before entering them again.",
        'TEST_DAY_SIGN_IN_MISSING',
      );
    }
    if (body.expected_organization_id !== actor.organizationId || body.expected_account_id !== actor.accountId) {
      throw new ConflictError('The signed-in account changed, so nothing from this press was saved.', 'TEST_DAY_SIGN_IN_CHANGED');
    }

    if (body.action === 'accessible_athletes') {
      // Names and ids only: the form shows nothing else of an athlete.
      const live = await getAthletesForCoach(actor.organizationId, actor.accountId);
      const allowed = await heightAccessibleAthleteIds(actor, live.map((athlete) => athlete.athlete_id));
      const athletes = live.filter((athlete) => allowed.has(athlete.athlete_id))
        .map(({ athlete_id, full_name }) => ({ athlete_id, full_name }));
      return NextResponse.json({ ok: true, athletes, max_rows: TEST_DAY_MAX_ROWS }, { headers: { 'Cache-Control': 'private, no-store' } });
    }

    const today = gymDayIso();
    if (!today) throw new Error('Unable to resolve the gym date.');
    // The audit rows (the save's and each height's) are written by
    // recordTestDay in the same transaction as the results.
    const result = await recordTestDay(actor, parseTestDay(body, today));
    return NextResponse.json({ ok: true, ...result }, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
