import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { closeBehaviourDraft, readBehaviourDraft, tapBehaviourDraft, withdrawBehaviourDraft } from '@/src/server/pilot/behaviourDrafts';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// One pose draft (ALGO-POSE-SLICE-4, issue #3005, GO 8143179056; docs/current/SHADOW_POSE_LINK_DESIGN.md 5.4, 5.5). GET reads it:
// while it is open, without the model's readings or anyone else's taps. PATCH, by action: `tap` a chance shown or not shown,
// `close`, or `withdraw` (the organization admin's alone). Staff only. Who may do what, and the locks, are the server functions'
// (behaviourDrafts.ts), and their refusals go out as they are. The actor is the session's, never the body's.

const DRAFT_ROLES = ['coach', 'organization_admin', 'admin'] as const;

interface RouteContext {
  params: Promise<{ draftId: string }>;
}

const refuse = (error: string) => NextResponse.json({ ok: false, error }, { status: 400 });

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DRAFT_ROLES]);
    const { draftId } = await context.params;
    const draft = await readBehaviourDraft({ actor: principal, draftId });
    return NextResponse.json({ ok: true, draft }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return jsonError(error);
  }
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DRAFT_ROLES]);
    // A body of null, a number or a list is not a request: read as empty, refused below.
    const parsed: unknown = await request.json().catch(() => null);
    const body = (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}) as Record<string, unknown>;
    const { draftId } = await context.params;
    if (body.action === 'tap') {
      if (!Number.isInteger(body.chance) || typeof body.polarity !== 'string' || body.polarity === '') {
        return refuse('A tap takes a whole-number chance and a polarity.');
      }
      const tap = await tapBehaviourDraft({ actor: principal, draftId, chance: body.chance as number, polarity: body.polarity });
      // Named one by one: nothing else a tap may come to return leaves an open draft.
      return NextResponse.json({ ok: true, tap: { chance: tap.chance, polarity: tap.polarity } });
    }
    if (body.action === 'close') {
      // Never read as false: closing ends the reading for every coach.
      if (typeof body.evenIfOneReader !== 'boolean') return refuse('evenIfOneReader is true or false.');
      const { closed, stopped } = await closeBehaviourDraft({ actor: principal, draftId, evenIfOneReader: body.evenIfOneReader });
      return NextResponse.json({ ok: true, closed, stopped });
    }
    if (body.action === 'withdraw') {
      await withdrawBehaviourDraft({ actor: principal, draftId });
      return NextResponse.json({ ok: true });
    }
    return refuse('action is one of tap, close, withdraw.');
  } catch (error) {
    return jsonError(error);
  }
}
