import { NextResponse, type NextRequest } from 'next/server';

import { ConflictError, ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { createBoxerGroup, listBoxerGroups, type BoxerGroup } from '@/src/server/pilot/teachShadow/takeMarks';

import { requireAnnotator } from '../../calibration/annotatorGate';

export const runtime = 'nodejs';

/*
 * The gym's boxers on teaching footage (lane PUNCH-1, PR 1b; plan PR #2390,
 * GO'd by App Overwatch, comment 7397016946).
 *
 * A BOXER HERE IS A LETTER, NEVER A PERSON. "Boxer A" is a number the server
 * mints in this gym. No route takes a name, and nothing joins a boxer to a
 * member or a participant record (takeMarksIsolation.test.ts holds that line):
 * teaching footage names nobody (OD-2026-09-28-006 ruling 2).
 *
 * WHAT THE LIST SHOWS: the letter and the last date that boxer was filmed, so
 * a coach can tell this week's Boxer C from last month's (Q7 answer A). No
 * faces, no counts of takes, no list of a boxer's takes: the footage is never
 * used to "assess, coach or report on the person in it" (same ruling).
 *
 * The same two roles as capture (coach, organization admin), org-scoped from
 * the session, never from the caller.
 *
 * BEFORE THE MIGRATION IS APPLIED the list answers available: false and the
 * screen goes on as it is today; adding a boxer is refused with a 409 that
 * says why.
 */

function toWire(group: BoxerGroup) {
  return { boxer_group_id: group.boxerGroupId, label: group.label, last_filmed_at: group.lastFilmedAt };
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireAnnotator(principal);

    const boxers = await listBoxerGroups(principal.organizationId);
    if (boxers === 'not_applied') return NextResponse.json({ ok: true, available: false, boxers: [] });
    return NextResponse.json({ ok: true, available: true, boxers: boxers.map(toWire) });
  } catch (error) {
    return jsonError(error);
  }
}

/*
 * Adds the gym's next boxer. THE SERVER MINTS THE LETTER: a body carrying any
 * field (a name, a label, an athlete id) is refused, so there is nowhere to
 * type who a boxer is (Q7 answer A). An empty body or {} is the request.
 */
export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireAnnotator(principal);

    const text = await request.text();
    if (text.trim() !== '') {
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new ValidationError('Request body must be empty: the server gives each boxer a letter');
      }
      if (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length > 0) {
        throw new ValidationError('Request body must be empty: the server gives each boxer a letter');
      }
    }

    const boxer = await createBoxerGroup(principal);
    if (boxer === 'not_applied') {
      throw new ConflictError('Boxers cannot be added yet: this part of the database is not set up');
    }
    return NextResponse.json({ ok: true, boxer: toWire(boxer) }, { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
