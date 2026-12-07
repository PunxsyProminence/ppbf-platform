import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import {
  type CoachDoctrineEntry,
  createDoctrineEntry,
  editDoctrineEntry,
  listDoctrine,
  normalizeDoctrineContent,
  retireDoctrineEntry,
} from '@/src/server/pilot/coachDoctrine';
import type { PilotRole } from '@/src/server/pilot/contracts';
import { ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, isUuid, jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

// Coach doctrine (core capability CAP-O-002; lane DOC-1, PR DOC-1b; plan
// docs/current/DOC1_COACH_DOCTRINE_PLAN.md, OVERWATCH GO comment 7473507259 on
// #2480). The gym's written coaching principles: information only, no athlete
// in it, and it gates nothing.
//
// READERS (Overwatch, Q1 answer A on #2480): staff only. Not
// COACHING_CONTENT_READER_ROLES: OD-2026-08-28-005 names drills, cues, session
// scripts and workout templates, not doctrine, and athlete and parent views
// are out of this lane's scope.
//
// WRITERS: the drill-author roles (drills/route.ts DRILL_AUTHOR_ROLES), as the
// GO accepted. organization_admin and the legacy admin are one role to
// requireRole (access.test.ts, "legacy compat").
//
// ORGANIZATION: always the principal's. No request field names one, and an
// entry of another gym answers exactly as an entry that does not exist.
//
// The role gate runs straight after requirePrincipal and before any query or
// body parsing, so "may I?" never depends on how well-formed the request is
// (coachingContentAccess.ts, "Where the gate goes").

const DOCTRINE_READER_ROLES: readonly PilotRole[] = ['coach', 'organization_admin', 'admin'];
const DOCTRINE_WRITER_ROLES: readonly PilotRole[] = ['coach', 'organization_admin', 'admin'];

async function readBody(request: NextRequest): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError('The request body must be a JSON object.');
  }
  return body as Record<string, unknown>;
}

const writerOf = (principal: PilotPrincipal) => ({
  organizationId: principal.organizationId,
  accountId: principal.accountId,
  role: principal.role,
});

/**
 * One audit row per write; the entry's words are never copied into it. Not
 * mirrored to SHADOW's events: SHADOW reading the doctrine is out of this
 * lane's scope (reviewer finding on #2488).
 */
async function audit(
  principal: PilotPrincipal,
  eventType: 'create' | 'update',
  item: CoachDoctrineEntry,
  action: 'add' | 'edit' | 'retire',
) {
  await writePilotAuditEvent({
    event_type: eventType,
    actor_account_id: principal.accountId,
    actor_role: principal.role,
    organization_id: principal.organizationId,
    entity_type: 'coach_doctrine_entry',
    entity_id: item.entry_id,
    details: { action, area: item.area },
    shadow_mirror: false,
  });
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DOCTRINE_READER_ROLES]);

    const includeRetired = request.nextUrl.searchParams.get('include_retired') === 'true';
    const items = await listDoctrine(principal.organizationId, includeRetired);
    return NextResponse.json({ items });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DOCTRINE_WRITER_ROLES]);

    const content = normalizeDoctrineContent(await readBody(request));
    const item = await createDoctrineEntry(writerOf(principal), content);
    if (!item) return hiddenNotFound();

    await audit(principal, 'create', item, 'add');
    return NextResponse.json({ item }, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...DOCTRINE_WRITER_ROLES]);

    const body = await readBody(request);
    const entryId = typeof body.entry_id === 'string' ? body.entry_id.trim() : '';
    if (!entryId) throw new ValidationError('Missing entry_id.');
    // Ids are randomUUID()s: anything else names no entry, and answers as one
    // that does not exist (a NUL never reaches the database as a 500).
    if (!isUuid(entryId)) return hiddenNotFound();

    // An edit replaces the whole entry: title, text and area (none if left out).
    if (body.action === 'edit') {
      const content = normalizeDoctrineContent(body);
      const item = await editDoctrineEntry(writerOf(principal), entryId, content);
      if (!item) return hiddenNotFound();
      await audit(principal, 'update', item, 'edit');
      return NextResponse.json({ item });
    }

    if (body.action === 'retire') {
      const item = await retireDoctrineEntry(writerOf(principal), entryId);
      if (!item) return hiddenNotFound();
      await audit(principal, 'update', item, 'retire');
      return NextResponse.json({ item });
    }

    throw new ValidationError("action must be 'edit' or 'retire'.");
  } catch (error) {
    return jsonError(error);
  }
}
