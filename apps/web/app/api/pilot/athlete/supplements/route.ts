import { NextResponse, type NextRequest } from 'next/server';

import { gymDayIso } from '@/src/lib/gymTime';
import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { listSupplementEntries, parseSupplementBody, saveOwnSupplementEntry } from '@/src/server/pilot/athleteNutritionLogs';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// The athlete's own supplement entries (NUTRI-1 PR 7; docs/current/NUTRI1_PLAN.md section 4.2).
//
// SELF ONLY. The athlete role alone, bound to the athlete id on the athlete's own sign-in. There is
// no athlete_id or organization_id parameter: any such key in the body is ignored. The live-row
// rule comes from assertActorCanAccessAthlete's athlete arm, so a deleted athlete's sign-in that
// outlived the deletion is refused. Every other role stops at requireRole: coach reads and
// corrections are PR 8, the parent read is PR 10; no board or platform path.
//
// GET: the athlete's own current entries (nothing replaces them), newest start first.
// POST: adds an entry, or with corrects_use_id corrects one of their own current entries with a new
// row (the original stays). Words only; nothing is calculated or looked up.

// Never cached: a possibly minor athlete's own health words, often on a shared tablet.
const NO_STORE = { 'Cache-Control': 'private, no-store' };

async function ownAthleteId(request: NextRequest) {
  const principal = await requirePrincipal(request);
  requireRole(principal, ['athlete']);
  if (!principal.athleteId) throw new ValidationError('This account is not linked to an athlete record.');
  await assertActorCanAccessAthlete(principal, principal.athleteId);
  return { principal, athleteId: principal.athleteId };
}

export async function GET(request: NextRequest) {
  try {
    const { principal, athleteId } = await ownAthleteId(request);
    const list = await listSupplementEntries(principal.organizationId, athleteId);
    return NextResponse.json({ entries: list.entries, more: list.more }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const { principal, athleteId } = await ownAthleteId(request);
    const now = new Date();
    const today = gymDayIso(now);
    if (!today) throw new Error('Could not read the gym day');
    const parsed = parseSupplementBody(await request.json().catch(() => null), today);
    if (!parsed.ok) throw new ValidationError(parsed.error, 'ATHLETE_SUPPLEMENT_INVALID');
    const entry = await saveOwnSupplementEntry(principal, athleteId, parsed.correctsUseId, parsed.values, now);
    return NextResponse.json({ entry }, { headers: NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}
