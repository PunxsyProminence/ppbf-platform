import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { listFamilyThreadsForStaff } from '@/src/server/pilot/familyThreads';
import { hiddenNotFound, jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  enforceShadowRateLimit,
  resolveShadowRateLimit,
  ShadowRateLimitExceeded,
  shadowRateLimitMessage,
} from '@/src/server/pilot/shadowRateLimit';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';
import {
  buildFamilyReplyModelInput,
  cleanFamilyReplyNote,
  familyReplyDraftFloor,
  generateFamilyReplyDraft,
} from '@/src/server/pilot/shadowFamilyReplyDraft';

export const runtime = 'nodejs';

/*
 * PMD-1a: SHADOW drafts a coach's reply in a family thread (CAP-AA-004). Coach only; GET says whether the button shows, POST
 * makes the draft. Nothing is stored and nothing is sent: the coach edits the draft and sends it through the existing reply
 * route. While the feature is off (the flag, or a missing or future go-live floor) BOTH verbs answer the same plain 404 a
 * non-coach gets, after the session is known and before any thread is read or any model call is made. Every answer, errors
 * included, is Cache-Control: no-store: a draft is text about a child.
 */
const NO_STORE = 'private, no-store, max-age=0';

function noStore(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', NO_STORE);
  return response;
}

function bounded(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

async function coachForAthlete(request: NextRequest, athleteId: string) {
  const principal = await requirePrincipal(request);
  // Off is the same plain 404, and it comes before anything else is read.
  const floor = familyReplyDraftFloor();
  if (!floor) return null;
  if (principal.role !== 'coach') return null;
  try {
    await assertActorCanAccessAthlete(principal, athleteId);
  } catch (error) {
    // Refused reach reads as not found. Anything else (a database failure) is a server error, not a missing athlete.
    if (error instanceof Error && error.message.startsWith('Forbidden')) return null;
    throw error;
  }
  return { principal, floor };
}

// No model call and no thread text: whether the coach may see the button.
export async function GET(request: NextRequest) {
  try {
    const athleteId = request.nextUrl.searchParams.get('athlete_id');
    if (!bounded(athleteId, 300)) {
      return noStore(NextResponse.json({ ok: false, error: 'athlete_id is required.' }, { status: 400 }));
    }
    const gate = await coachForAthlete(request, athleteId);
    if (!gate) return noStore(hiddenNotFound());
    return noStore(NextResponse.json({ ok: true }));
  } catch (error) {
    return noStore(jsonError(error));
  }
}

interface DraftRequest {
  athlete_id?: unknown;
  thread_id?: unknown;
  note?: unknown;
}

// Only athlete_id, thread_id and note are read from the body. Text sent in it is never forwarded to the model.
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as DraftRequest;
    if (!bounded(body.athlete_id, 300) || !bounded(body.thread_id, 300)) {
      return noStore(NextResponse.json({ ok: false, error: 'athlete_id and thread_id are required.' }, { status: 400 }));
    }
    const gate = await coachForAthlete(request, body.athlete_id);
    if (!gate) return noStore(hiddenNotFound());
    const { principal, floor } = gate;

    // The server reads that one thread again itself, through the same gated store read the thread list uses (it checks the
    // role, the reach and the seat again inside its own SQL). A thread that is not among this athlete's is the same plain 404.
    const threads = await listFamilyThreadsForStaff(principal, body.athlete_id);
    const thread = threads.find((candidate) => candidate.thread_id === body.thread_id);
    if (!thread) return noStore(hiddenNotFound());

    // Refused before any model call: a note over 500 characters or containing NUL.
    const note = cleanFamilyReplyNote(body.note);
    const input = buildFamilyReplyModelInput(thread, note, floor);
    if (!input.hasGuardianPost) {
      // Nothing newer than the floor from the family: nothing to reply to, and no model call is made.
      return noStore(NextResponse.json({ ok: false, state: 'no_draft', reason: 'nothing_newer' }, { status: 422 }));
    }

    await assertShadowRuntimeReadiness({ requiredTables: ['shadow_rate_limit_buckets'] });
    // A draft is a model call, so it spends the coach's SHADOW chat buckets, the limits that throttle all of SHADOW.
    await enforceShadowRateLimit({
      organizationId: principal.organizationId, accountId: principal.accountId,
      ...resolveShadowRateLimit('chat'),
    });
    await enforceShadowRateLimit({
      organizationId: principal.organizationId, accountId: principal.accountId,
      ...resolveShadowRateLimit('chat_daily'),
    });

    const result = await generateFamilyReplyDraft(input);
    if (result.kind === 'draft') return noStore(NextResponse.json({ ok: true, draft: result.draft }));
    return noStore(
      NextResponse.json(
        { ok: false, state: 'no_draft', reason: result.reason },
        { status: result.reason === 'unavailable' ? 503 : 422 },
      ),
    );
  } catch (error) {
    if (error instanceof ShadowRateLimitExceeded) {
      return noStore(
        NextResponse.json(
          { ok: false, error: shadowRateLimitMessage(error.retryAfterSeconds) },
          { status: 429, headers: { 'Retry-After': String(error.retryAfterSeconds) } },
        ),
      );
    }
    return noStore(jsonError(error));
  }
}
