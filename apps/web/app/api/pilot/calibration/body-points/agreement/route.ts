import { NextResponse, type NextRequest } from 'next/server';

import { loadBodyPointAgreement } from '@/src/server/pilot/calibration/bodyPoints';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

import { requireAnnotator } from '../../annotatorGate';

export const runtime = 'nodejs';

/**
 * HOW WELL BODY-POINT MARKS AGREE, FOR ONE STUDY (lane PUNCH-1, item 5).
 * Read-only, recomputed per request, stored nowhere.
 *
 * WHO READS IT: coaches and organization administrators, the QA report's
 * roles (qa-report/route.ts; OD-2026-10-02-006). requireAnnotator, not the
 * adjudication gate, for the reason the QA report gives: this surface settles
 * no disagreement. platform_owner is absent, as from every route here.
 *
 * WHAT LEAVES: the read model's aggregates, the same for both roles. No
 * reading, set, event, labeller, clip or athlete is in it, and below the clip
 * minimum only counts leave; bodyPointAgreement.ts holds both lines. The QA
 * report shows its counts below the minimum to coaches too
 * (COACH_SEES_COUNTS_BELOW_MINIMUM). The same-coach block carries no name
 * (5a-Q2 A, comment 7406508048 on #2423).
 *
 * agreement is null when the study's vocabulary has no body points.
 *
 * NO AUDIT ROW, as qa-report/route.ts: the audit vocabulary has no read member.
 */
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireAnnotator(principal);

    const projectId = new URL(request.url).searchParams.get('calibration_project_id')?.trim() ?? '';
    if (!projectId) {
      throw new Error('Missing calibration_project_id');
    }

    // Organization from the session, never from the caller. A study in another
    // organization is indistinguishable here from one that never existed.
    const result = await loadBodyPointAgreement(principal.organizationId, projectId);
    if (!result) {
      throw new Error('Not found: no such calibration study in this organization');
    }

    return NextResponse.json({
      ok: true,
      project_name: result.projectName,
      ontology_version: result.ontologyVersion,
      agreement: result.agreement,
    }, {
      headers: { 'Cache-Control': 'private, no-store, max-age=0' },
    });
  } catch (error) {
    return jsonError(error);
  }
}
