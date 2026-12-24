import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  isKnowledgeLadderReader,
  isKnowledgeLadderReaderEnabled,
  readKnowledgeLadderStates,
} from '@/src/server/pilot/knowledgeLadderReader';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';
import { getShadowKnowledgeProjection } from '@/src/server/pilot/shadowReadModels';
import { SHADOW_PROJECTION_READ_ROLES } from '@/src/server/pilot/shadowRoleSets';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...SHADOW_PROJECTION_READ_ROLES]);
    // The knowledge ladder (SHADOW item 16, knowledgeLadderReader.ts): only with its switch on, and only for gym staff.
    // Anyone else, or everyone with the switch off, gets exactly the answer this route gave before it.
    const withLadder = isKnowledgeLadderReaderEnabled() && isKnowledgeLadderReader(principal.role);
    await assertShadowRuntimeReadiness({
      requiredTables: withLadder
        ? ['shadow_events', 'knowledge_ladder_snapshots', 'knowledge_ladder_supersessions']
        : ['shadow_events'],
    });

    const body = (await request.json().catch(() => ({}))) as {
      limit?: number;
      offset?: number;
      created_after?: string;
    };

    const items = await getShadowKnowledgeProjection(
      {
        organizationId: principal.organizationId,
        actorAccountId: principal.accountId,
        actorRole: principal.role,
        athleteId: principal.athleteId,
      },
      {
        limit: body.limit,
        offset: body.offset,
        createdAfter: body.created_after,
      },
    );

    return NextResponse.json({
      ok: true,
      organization_id: principal.organizationId,
      items,
      ...(withLadder ? { ladder: await readKnowledgeLadderStates(principal) } : {}),
    });
  } catch (error) {
    return jsonError(error);
  }
}
