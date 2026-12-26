import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';
import { listDecisions, listDecisionTimes, recordDecision, RecommendationNotActionableError } from '@/src/server/pilot/shadowDecisions';
import { DECISION_LOOP_ROLES } from '@/src/server/pilot/shadowRoleSets';

export const runtime = 'nodejs';

// listDecisions joins the medical status on file at each decision (issue #1474).
const REQUIRED_TABLES = ['shadow_decisions', 'shadow_audit_entries', 'shadow_medical_administrative_status'];

function boundedString(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maximum;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DECISION_LOOP_ROLES]);

    const athleteId = request.nextUrl.searchParams.get('athleteId');
    if (!boundedString(athleteId, 300)) {
      return NextResponse.json({ ok: false, error: 'athleteId is required.' }, { status: 400 });
    }

    await assertActorCanAccessAthlete(principal, athleteId);
    // details=none: the class screen's read (the gym floor tablet). What that screen must not show
    // must not reach it either: no text, no outcome, no medical status (pain notes do the same,
    // OD-2026-11-23-006). Absent: the full answer. Any other value is refused, never taken for it.
    const details = request.nextUrl.searchParams.get('details');
    if (details !== null && details !== 'none') {
      return NextResponse.json({ ok: false, error: 'details is invalid.' }, { status: 400 });
    }
    await assertShadowRuntimeReadiness({ requiredTables: REQUIRED_TABLES });

    const decisions = details === 'none'
      ? await listDecisionTimes(principal.organizationId, athleteId)
      : await listDecisions(principal.organizationId, athleteId);
    return NextResponse.json({ ok: true, decisions });
  } catch (error) {
    return jsonError(error);
  }
}

interface DecisionRequestBody {
  athleteId?: unknown;
  recommendationId?: unknown;
  decisionText?: unknown;
  expectedOutcome?: unknown;
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DECISION_LOOP_ROLES]);

    const body = (await request.json().catch(() => ({}))) as DecisionRequestBody;
    if (
      !boundedString(body.athleteId, 300)
      || !boundedString(body.decisionText, 4000)
      || !boundedString(body.expectedOutcome, 2000)
      || (body.recommendationId !== undefined && body.recommendationId !== null && !boundedString(body.recommendationId, 300))
    ) {
      return NextResponse.json({ ok: false, error: 'Decision payload is invalid.' }, { status: 400 });
    }

    await assertActorCanAccessAthlete(principal, body.athleteId);
    await assertShadowRuntimeReadiness({ requiredTables: REQUIRED_TABLES });

    const decision = await recordDecision({
      organizationId: principal.organizationId,
      athleteId: body.athleteId,
      recommendationId: body.recommendationId as string | null | undefined,
      decisionText: body.decisionText,
      expectedOutcome: body.expectedOutcome,
      decidedByAccountId: principal.accountId,
      decidedByRole: principal.role,
    });

    return NextResponse.json({ ok: true, decision });
  } catch (error) {
    // Citing a lapsed recommendation is still refused. The athlete's medical
    // status never is (issue #1474): it is recorded with the decision.
    if (error instanceof RecommendationNotActionableError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 409 });
    }
    return jsonError(error);
  }
}
