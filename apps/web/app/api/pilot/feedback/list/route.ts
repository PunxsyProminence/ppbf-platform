import { NextResponse, type NextRequest } from 'next/server';

import { isOrganizationAdminRole } from '@/src/server/pilot/access';
import {
  isFeedbackRoute,
  isFeedbackTriageStatus,
  listOrganizationFeedback,
  listOrganizationFeedbackQueue,
  listPlatformFeedback,
  type OrganizationFeedbackItem,
} from '@/src/server/pilot/feedback';
import { jsonError, requireMicrosoftAuthenticatedPrincipal } from '@/src/server/pilot/http';
import { staffNamesByAccount } from '@/src/server/pilot/staffNameLookup';
import { canCarryStaffDisplayName } from '@/src/shared/staffDisplayName';
import { STAFF_LIST_NAME_FLOOR, numberSharedNames } from '@/src/shared/staffListNames';

export const runtime = 'nodejs';

/**
 * The triage read, and the only place either queue is served.
 *
 * Two scopes, and which one a caller gets is decided by their session role
 * alone -- there is no organization parameter, and no way to ask for the other
 * shape:
 *
 *   platform_owner   every gym, submitters de-identified by the query itself
 *   organization_admin / admin   their own gym, submitters named
 *
 * Every other role is refused outright. A coach, a parent, an athlete or a
 * board member reading this queue would be reading other people's submissions,
 * and on this platform some of those people are children writing about being
 * hurt.
 */
export async function POST(request: NextRequest) {
  try {
    const principal = await requireMicrosoftAuthenticatedPrincipal(request);
    const payload = (await request.json().catch(() => ({}))) as {
      route?: unknown;
      triage_status?: unknown;
      limit?: unknown;
      queue?: unknown;
    };

    const route = typeof payload.route === 'string' && payload.route ? payload.route : null;
    const triageStatus =
      typeof payload.triage_status === 'string' && payload.triage_status ? payload.triage_status : null;
    const limit = typeof payload.limit === 'number' ? payload.limit : undefined;

    if (route !== null && !isFeedbackRoute(route)) {
      throw new Error('Unsupported route');
    }

    if (triageStatus !== null && !isFeedbackTriageStatus(triageStatus)) {
      throw new Error('Unsupported triage_status');
    }

    if (principal.role === 'platform_owner') {
      const items = await listPlatformFeedback({ route, triageStatus, limit });

      return NextResponse.json({ ok: true, scope: 'platform', items });
    }

    if (!isOrganizationAdminRole(principal.role)) {
      throw new Error('Forbidden: role not allowed');
    }

    /* THE GYM'S PAGE ASKS WITH queue: true (SAFEQUEUE-1): every open report,
       then the newest closed ones and whether there are more. It is a whole
       view of its own, so it IGNORES route, triage_status and limit; the
       answer without it is exactly what it always was (the office queues
       count new reports through triage_status). The owner's cross-gym answer
       above never reads it. */
    const asQueue = payload.queue === true;
    const queue = asQueue ? await listOrganizationFeedbackQueue(principal.organizationId) : null;
    const listed: OrganizationFeedbackItem[] = queue
      ? [...queue.open, ...queue.closed]
      : await listOrganizationFeedback(principal.organizationId, { route, triageStatus, limit });

    /* A STAFF SUBMITTER IS NAMED, NOT ADDRESSED. The query returns the login
       for anyone who is not an athlete; for a coach, staff member, volunteer
       or admin the screen prints the gym-typed name, else the login's name,
       else the floor (OD-2026-10-06-025, "Show coach name, hide ID"). Two
       different staff who read the same are numbered, in account-id order so
       the number does not move as new submissions arrive: on this queue, which
       carries safeguarding reports, "who wrote it" must stay answerable. A
       parent keeps the login: no staff name helper applies to a family, and the
       admin needs it to reach them. A submission whose account is gone stays
       null. One pass over every row returned, open and closed together, so one
       person never carries two numbers. */
    const isStaffRow = (item: (typeof listed)[number]) =>
      item.submitter_name !== null && item.submitted_by_account_id !== null && canCarryStaffDisplayName(item.submitted_by_role);
    const staffIds = [...new Set(listed.filter(isStaffRow).map((item) => item.submitted_by_account_id as string))].sort();
    const staffNames = await staffNamesByAccount(principal.organizationId, staffIds);
    const staffLabels = numberSharedNames(staffIds.map((id) => [id, staffNames.get(id) ?? STAFF_LIST_NAME_FLOOR] as const));
    const items = listed.map((item) => (isStaffRow(item)
      ? { ...item, submitter_name: staffLabels.get(item.submitted_by_account_id as string) ?? STAFF_LIST_NAME_FLOOR }
      : item));

    if (queue) {
      return NextResponse.json({
        ok: true,
        scope: 'organization',
        organization_id: principal.organizationId,
        items: items.slice(0, queue.open.length),
        closed: items.slice(queue.open.length),
        closed_more: queue.closedMore,
      });
    }

    return NextResponse.json({
      ok: true,
      scope: 'organization',
      organization_id: principal.organizationId,
      items,
    });
  } catch (error) {
    return jsonError(error);
  }
}
