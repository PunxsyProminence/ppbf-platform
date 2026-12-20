import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { parseChoiceWrite, writeEarnedChoice } from '@/src/server/pilot/earnedChoices';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';

export const runtime = 'nodejs';

/**
 * THE ATHLETE'S OWN CHOICES ON THEIR LOCKER (lane FLOORCARD, FC-2b; plan
 * sections 3 and 5 line 4; App Overwatch comment 7896013464 on PR 2408): one
 * item out or in the bag, the finish, or the pin per request (earnedChoices.ts).
 *
 * The athlete only, on their own record: the session names the athlete, never
 * the request, and the own-id arm of assertActorCanAccessAthlete checks the
 * record is live. A coach or guardian reads these choices and never sets them.
 *
 * Cross-site requests: the session cookie is SameSite=Lax (every sign-in route
 * sets it), so a cross-site PATCH arrives with no session and is refused. Lax
 * does send it on a cross-site link, which is a GET: so PATCH only here.
 */

const CHOICE_WRITER_ROLES = ['athlete'] as const;

export async function PATCH(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...CHOICE_WRITER_ROLES]);

    const athleteId = principal.athleteId;
    if (!athleteId) {
      throw new Error('Forbidden: this session has no athlete record');
    }
    await assertActorCanAccessAthlete(principal, athleteId);

    const write = parseChoiceWrite(await request.json().catch(() => undefined));
    const result = await writeEarnedChoice({
      organizationId: principal.organizationId,
      athleteId,
      actorAccountId: principal.accountId,
      actorRole: principal.role,
      write,
    });

    return NextResponse.json({ ok: true, changed: result.changed });
  } catch (error) {
    return jsonError(error);
  }
}
