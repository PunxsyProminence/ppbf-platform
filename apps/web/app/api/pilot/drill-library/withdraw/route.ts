import { NextResponse, type NextRequest } from 'next/server';

import { parseWithdrawRequest, withdrawLibraryDrill } from '@/src/server/pilot/drillLibraryWithdraw';
import { ForbiddenError } from '@/src/server/pilot/errors';
import { jsonError, requireMicrosoftAuthenticatedPrincipal, requireRole } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

/**
 * The gym admin withdraws a catalog drill (lane DRILLOUT-1, D26: an AI
 * decision made under Jason's words of 2026-12-11, not his own ruling). The
 * write, its locks and its audit row are drillLibraryWithdraw.ts's; this is
 * the gate.
 *
 * THE CONTENT IMPORT ROUTE'S GATE, unchanged (admin/content-import/route.ts
 * admit()): Microsoft sign-in, then requireRole organization_admin and admin.
 * A coach, an athlete and a guardian are refused here; the writer then checks
 * the account again in the database (contentImport/actor.ts: active, not
 * deleted, not the platform owner, an ACTIVE membership in this gym).
 *
 * THE GYM IS THE SESSION'S. The organization comes from
 * principal.organizationId only; a body that names one has no effect.
 */
export async function POST(request: NextRequest) {
  try {
    const principal = await requireMicrosoftAuthenticatedPrincipal(request);
    requireRole(principal, ['organization_admin', 'admin']);
    const organizationId = principal.organizationId;
    if (!organizationId) {
      throw new ForbiddenError('No organization on this session.');
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const { drillId } = parseWithdrawRequest(body && typeof body === 'object' ? body : {});
    const result = await withdrawLibraryDrill({
      organizationId,
      actorAccountId: principal.accountId,
      actorRole: principal.role,
      drillId,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return jsonError(error);
  }
}
