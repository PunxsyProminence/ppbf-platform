import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { readNutritionInformation } from '@/src/server/pilot/nutritionInformation';

export const runtime = 'nodejs';

// The Long Road nutrition information (NUTRI-1 PR 9 route; docs/current/NUTRI1_PLAN.md 4.2): the supplement table (five columns), the evidence note and the anti-doping text,
// each with its source, and (lane S2c) the nutrition track's own readings, group by group. READ ONLY CONTENT for the caller's own organization: the organization comes from the sign-in, the request names nothing, and the response holds no
// athlete data, no body mass and nothing calculated. Who: an athlete, a coach, an organization admin or an admin; every other role is refused (a parent's reading of an
// athlete's supplements is a different route).
//
// THE TABLE IS THE DOSE CHECK'S OWN TABLE (the training-track row, one reader), so the screen and the check cannot disagree; when that reading is unavailable the response says why
// with a code and no table. A missing, unrecognised or disagreeing text (stored at several stages with different words) is a code too, never a guess; each part fails on its own, and a text is one AGREED copy.

const NUTRITION_INFORMATION_ROLES = ['athlete', 'coach', 'organization_admin', 'admin'] as const;

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...NUTRITION_INFORMATION_ROLES]);
    const information = await readNutritionInformation(principal.organizationId);
    // Content, not an athlete's record, but it is behind a sign-in: private, and short-lived.
    return NextResponse.json(information, { headers: { 'Cache-Control': 'private, max-age=300' } });
  } catch (error) {
    return jsonError(error);
  }
}
