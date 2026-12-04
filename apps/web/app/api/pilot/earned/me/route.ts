import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { ADULT_CARD_ROLES, readAdultEarnedItems } from '@/src/server/pilot/adultEarnedItems';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

/**
 * WHAT THE SIGNED-IN ADULT HAS EARNED (lane FLOORCARD, FC-3a; plan
 * docs/current/FLOORCARD_PLAN.md sections 4 and 5). Read-only: the adult's own
 * card, from records the app already keeps (adultEarnedItems.ts).
 *
 * WHO MAY READ WHAT. The person only (App Overwatch, plan Q4 A). requireRole
 * admits the adult gym roles: coach, organization_admin (and its alias admin),
 * staff, volunteer, board and parent. The athlete has their own page; the
 * platform owner is not of the gym. There is no id parameter: the card read is
 * always principal.accountId's, so no request can name somebody else's.
 *
 * The path is "earned", not the page's name: the page is named by Jason
 * (FC-1b), and an API path nobody reads is not where a name lives.
 */

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...ADULT_CARD_ROLES]);

    const earned = await readAdultEarnedItems({
      organizationId: principal.organizationId,
      accountId: principal.accountId,
      role: principal.role,
    });

    return NextResponse.json({ ok: true, ...earned });
  } catch (error) {
    return jsonError(error);
  }
}
