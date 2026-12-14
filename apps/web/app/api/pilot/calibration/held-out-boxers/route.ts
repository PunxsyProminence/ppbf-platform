import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { holdOutBoxerGroup, listHeldOutBoxerGroups } from '@/src/server/pilot/calibration/gold';
import { NotFoundError, ServiceUnavailableError, ValidationError } from '@/src/server/pilot/errors';
import { isUuid, jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { listBoxerGroups } from '@/src/server/pilot/teachShadow/takeMarks';

import { writeCalibrationAuditEvent } from '../annotatorGate';

export const runtime = 'nodejs';

/**
 * Held-out boxers (PUNCH-1 item 7, PR 7b-2; design comment 7412496660 on
 * #2390, GO 7412772776, 7-Q3 A).
 *
 *   GET   this gym's held-out boxers: the letter and the day held out, nothing
 *         else (Q7 A: no faces, no counts, no names).
 *   POST  { boxer_group_id }: hold ONE boxer out for good. In the same
 *         transaction every gold record whose clip's take names that boxer
 *         tightens to LOCKED_TEST (gold.ts holdOutBoxerGroup). There is no
 *         way back (7-Q3 A): no PUT, no DELETE.
 *
 * WHO: an organization admin only, the same as the gold route's GOLD_ROLES
 * (route.test.ts holds the two equal).
 *
 * A boxer is a numbered group from the take marks; it names nobody. The audit
 * row records the act: the letter and how many records tightened.
 */

export const HELD_OUT_ROLES = ['organization_admin'] as const;

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0' } as const;

/** This gym's boxers' letters by id, or a refusal before the take-marks migration is applied. */
async function lettersById(organizationId: string): Promise<Map<string, string>> {
  const groups = await listBoxerGroups(organizationId);
  if (groups === 'not_applied') {
    throw new ServiceUnavailableError('Held-out boxers are not set up yet', 'CALIBRATION_GOLD_HELD_OUT_NOT_APPLIED');
  }
  return new Map(groups.map((group) => [group.boxerGroupId, group.label]));
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...HELD_OUT_ROLES]);

    const [heldOut, letters] = await Promise.all([
      listHeldOutBoxerGroups(principal.organizationId),
      lettersById(principal.organizationId),
    ]);
    const boxers = heldOut.map((row) => {
      const boxer = letters.get(row.boxer_group_id);
      // Read in two statements, so a boxer made and held out between them has no letter yet. A held-out boxer
      // without its letter cannot be told apart, so this is a failure (try again), never a null.
      if (!boxer) throw new Error('CALIBRATION_HELDOUT_BOXER_WITHOUT_LETTER');
      return { boxer, held_out_at: row.held_out_at };
    });
    return NextResponse.json({ ok: true, boxers }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...HELD_OUT_ROLES]);

    const raw: unknown = await request.json().catch(() => null);
    const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const boxerGroupId = typeof body.boxer_group_id === 'string' ? body.boxer_group_id.trim() : '';
    if (!isUuid(boxerGroupId)) {
      throw new ValidationError('Missing boxer_group_id');
    }
    const letter = (await lettersById(principal.organizationId)).get(boxerGroupId);
    if (!letter) {
      throw new NotFoundError('Not found: no such boxer in this organization');
    }

    // The audit row commits in the hold-out's own transaction: the held-out
    // table keeps no actor, so a hold-out with no row would be for good and
    // unattributed.
    const { goldRecordsTightened } = await holdOutBoxerGroup({
      organizationId: principal.organizationId,
      boxerGroupId,
      recordWithin: (client, result) =>
        writeCalibrationAuditEvent({
          eventType: 'create',
          principal,
          entityType: 'calibration_heldout_boxer_group',
          entityId: boxerGroupId,
          details: { boxer: letter, gold_records_tightened: result.goldRecordsTightened },
          client,
        }),
    });
    return NextResponse.json(
      { ok: true, boxer: letter, gold_records_tightened: goldRecordsTightened },
      { headers: PRIVATE_NO_STORE },
    );
  } catch (error) {
    return jsonError(error);
  }
}
