import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { withTransaction } from '@/src/server/pilot/db';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { parseNameForFamiliesInput, setNameForFamilies } from '@/src/server/pilot/nameForFamilies';

export const runtime = 'nodejs';

/**
 * Staff confirm the name other families see for an athlete (WORK ITEM
 * FAMILY-NAME-1 PR b). The staff who may correct the recorded name
 * (athletes/update), without the athlete that route also admits: "which staff
 * confirm once" (Jason 2026-12-26).
 */
export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin', 'coach']);

    const input = parseNameForFamiliesInput(await request.json().catch(() => null));
    await assertActorCanAccessAthlete(principal, input.athleteId);

    const { confirmedAt } = await withTransaction(async (client) => {
      const done = await setNameForFamilies(client, principal.organizationId, principal.accountId, input);
      // The field's name, never the text: audit details are mirrored into
      // SHADOW's event stream (athletes/update states the same rule).
      await writePilotAuditEvent({
        event_type: 'update',
        actor_account_id: principal.accountId,
        actor_role: principal.role,
        organization_id: principal.organizationId,
        entity_type: 'athlete',
        entity_id: input.athleteId,
        details: { changed_fields: ['name_for_families'], name_for_families: input.name ? 'confirmed' : 'removed' },
      }, client);
      return done;
    });

    return NextResponse.json({ ok: true, confirmed_at: confirmedAt });
  } catch (error) {
    return jsonError(error);
  }
}
