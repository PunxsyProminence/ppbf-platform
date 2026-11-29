import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { completeBlockAndOpenNext } from '@/src/server/pilot/athletePlanAdvance';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// "Complete this block and open the next" on a started class plan (lane W6-TRK,
// TRK-6b).
//
// POST { block_id }
//      sets the block completed and opens the next block of the same plan when
//      it is still a draft. A coach's click, never automatic (OVERWATCH, PR 2268,
//      O-ADVANCE A): a status change is what the family sees. Answers the two
//      block rows; `opened` is null when there is no next block to open.
//
// WHO: the same list as the development-blocks route. The module repeats the
// membership floor and checks that the actor reaches the block's athlete; a
// block it will not reach is a hidden 404. The organization is the principal's,
// always.
const AUTHOR_ROLES = ['coach', 'organization_admin', 'admin'] as const;

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...AUTHOR_ROLES]);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError('The request body must be JSON.', 'PLAN_ADVANCE_INVALID');
    }
    const blockId = body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>).block_id
      : undefined;

    const result = await completeBlockAndOpenNext(principal, typeof blockId === 'string' ? blockId.trim() : '');
    if (!result) return NextResponse.json({ error: 'Block not found in this organization.' }, { status: 404 });
    return NextResponse.json({ ok: true, ...result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
