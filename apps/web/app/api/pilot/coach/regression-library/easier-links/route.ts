import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { COACHING_CONTENT_READER_ROLES } from '@/src/server/pilot/coachingContentAccess';
import { addEasierLink, cleanDrillId, cleanNote, removeEasierLink } from '@/src/server/pilot/drillEasierLinks';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// Drill easier links (CAP-D-011, lane EASYLINK-1, PR 1b; plan
// docs/current/EASYLINK1_PLAN.md sections 2-4): a coach or organization admin
// records that drill Y of this gym is an easier option for drill X, or removes
// that record. Writes pilot.drill_easier_links only; never a drill.
//
// WHO MAY WRITE (the brief; plan section 3): the roles that read the full
// current library -- the Regression Library route's two requireRole lines,
// unchanged ('admin' is organization_admin's legacy row name, roleAlias.ts).
// Every other role is refused with 403 before any read or body parse. The
// database guard checks the seat again on every insert and on the removal.
//
// ORGANIZATION: always the principal's. No request field names one; a drill or
// link of another gym answers exactly as one that does not exist (404).

async function readBody(request: NextRequest): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError('The request body must be a JSON object.', 'VALIDATION');
  }
  return body as Record<string, unknown>;
}

const writerOf = (principal: PilotPrincipal) => ({
  organizationId: principal.organizationId,
  accountId: principal.accountId,
  role: principal.role,
});

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...COACHING_CONTENT_READER_ROLES]);
    requireRole(principal, ['coach', 'organization_admin']);

    const body = await readBody(request);
    const drillId = cleanDrillId(body.drill_id, 'drill_id');
    const easierDrillId = cleanDrillId(body.easier_drill_id, 'easier_drill_id');
    const note = cleanNote(body.note);
    const link = await addEasierLink(writerOf(principal), drillId, easierDrillId, note);
    return NextResponse.json({ link }, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...COACHING_CONTENT_READER_ROLES]);
    requireRole(principal, ['coach', 'organization_admin']);

    const linkId = new URL(request.url).searchParams.get('link_id')?.trim() ?? '';
    if (!linkId) throw new ValidationError('Missing link_id.', 'VALIDATION');
    const link = await removeEasierLink(writerOf(principal), linkId);
    return NextResponse.json({ link });
  } catch (error) {
    return jsonError(error);
  }
}
