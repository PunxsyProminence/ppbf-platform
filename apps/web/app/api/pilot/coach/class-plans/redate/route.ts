import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { redateRestFromToday } from '@/src/server/pilot/athletePlanAdvance';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// "Re-date the rest from today" on a started class plan (lane W6-TRK, TRK-6b).
//
// POST { block_id }
//      block_id is any block of the plan. The first block still a draft or
//      active, and every later one, move later by the same number of days so
//      the first starts today. Nothing moves on its own (OVERWATCH, PR 2268,
//      O-REDATE A); completed and cancelled blocks keep their dates. Refused
//      when nothing would move. Answers the moved blocks' new dates and no
//      number of days (facts only, Jason, 2026-11-28).
//
// WHO: the same list as the development-blocks route; the module repeats the
// membership floor and the athlete reach check, and a block it will not reach
// is a hidden 404.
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

    const result = await redateRestFromToday(principal, typeof blockId === 'string' ? blockId.trim() : '');
    if (!result) return NextResponse.json({ error: 'Block not found in this organization.' }, { status: 404 });
    return NextResponse.json({ ok: true, ...result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}
