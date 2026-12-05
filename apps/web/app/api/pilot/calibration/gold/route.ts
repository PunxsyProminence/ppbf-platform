import { randomUUID } from 'node:crypto';

import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import {
  GOLD_ELIGIBILITIES,
  listGoldRecordSummaries,
  nominateGoldCandidate,
  promoteGoldRecord,
  type GoldEligibility,
} from '@/src/server/pilot/calibration/gold';
import { isInVocabulary } from '@/src/server/pilot/calibration/ontology';
import { ValidationError } from '@/src/server/pilot/errors';
import { isUuid, jsonError, requirePrincipal } from '@/src/server/pilot/http';

import { writeCalibrationAuditEvent } from '../annotatorGate';

export const runtime = 'nodejs';

/**
 * Gold reference records (PUNCH-1 item 7, PR 7b-2; design comment 7412496660
 * on #2390, GO 7412772776: 7-Q1 to 7-Q4 A).
 *
 *   GET   ?calibration_project_id=   the study's records: state, eligibility,
 *         the adjudication's resolution, whose body points, promoted date.
 *         No account id, no annotator's set.
 *   POST  { action: 'nominate', adjudication_id, eligibility, notes? }
 *         the server mints the id; nominateGoldCandidate reads everything else
 *         from the adjudication. A take that names a held-out boxer takes
 *         LOCKED_TEST only.
 *   POST  { action: 'promote', gold_record_id, body_points_from }
 *         ONE record. body_points_from is 'a', 'b' or null, and must be sent:
 *         whose body marks become the answer key is said out loud, never
 *         defaulted (7-Q1 A). Promotion may tighten eligibility, never loosens it.
 *
 * Exclude and tighten have no route here, and there is no PUT or DELETE.
 *
 * WHO: an organization admin only (requireRole from access.ts, which reads the
 * legacy 'admin' spelling as the same role). No coach, and no platform_owner,
 * as for adjudication: gold is the organization's own reference data.
 *
 * Every rule that matters is in gold.ts and the database under it. This route
 * checks shapes, decides who, and writes the audit row (shadow_mirror: false,
 * forced by writeCalibrationAuditEvent).
 */
export const GOLD_ROLES = ['organization_admin'] as const;

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0' } as const;

function uuidField(body: Record<string, unknown>, field: string): string {
  const value = typeof body[field] === 'string' ? (body[field] as string).trim() : '';
  if (!isUuid(value)) {
    throw new ValidationError(`Missing ${field}`);
  }
  return value;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...GOLD_ROLES]);

    const projectId = (new URL(request.url).searchParams.get('calibration_project_id') ?? '').trim();
    if (!isUuid(projectId)) {
      throw new ValidationError('Missing calibration_project_id');
    }
    const records = await listGoldRecordSummaries(principal.organizationId, projectId);
    return NextResponse.json({ ok: true, records }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...GOLD_ROLES]);

    const raw: unknown = await request.json().catch(() => null);
    const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

    if (body.action === 'nominate') {
      const adjudicationId = uuidField(body, 'adjudication_id');
      if (!isInVocabulary(GOLD_ELIGIBILITIES, body.eligibility)) {
        throw new ValidationError('Missing eligibility: must be one of TRAINING_ELIGIBLE, VALIDATION_ONLY, LOCKED_TEST');
      }
      const eligibility = body.eligibility as GoldEligibility;
      const notes = typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
      const record = await nominateGoldCandidate({
        organizationId: principal.organizationId,
        goldRecordId: randomUUID(),
        adjudicationId,
        eligibility,
        notes,
      });
      await writeCalibrationAuditEvent({
        eventType: 'create',
        principal,
        entityType: 'calibration_gold_record',
        entityId: record.gold_record_id,
        details: { eligibility: record.eligibility },
      });
      return NextResponse.json(
        { ok: true, gold_record_id: record.gold_record_id, governance_state: record.governance_state, eligibility: record.eligibility },
        { headers: PRIVATE_NO_STORE },
      );
    }

    if (body.action === 'promote') {
      const goldRecordId = uuidField(body, 'gold_record_id');
      if (!('body_points_from' in body) || !(body.body_points_from === null || body.body_points_from === 'a' || body.body_points_from === 'b')) {
        throw new ValidationError("Missing body_points_from: 'a', 'b' or null");
      }
      const bodyPointsFrom = body.body_points_from as 'a' | 'b' | null;
      const record = await promoteGoldRecord({
        organizationId: principal.organizationId,
        goldRecordId,
        promotedByAccountId: principal.accountId,
        bodyPointsFrom,
      });
      await writeCalibrationAuditEvent({
        eventType: 'update',
        principal,
        entityType: 'calibration_gold_record',
        entityId: record.gold_record_id,
        details: {
          action: 'promote',
          eligibility: record.eligibility,
          held_out_tightened: record.heldOutTightened,
          body_points_from: bodyPointsFrom,
        },
      });
      return NextResponse.json(
        {
          ok: true,
          gold_record_id: record.gold_record_id,
          governance_state: record.governance_state,
          eligibility: record.eligibility,
          held_out_tightened: record.heldOutTightened,
          body_points_from: bodyPointsFrom,
        },
        { headers: PRIVATE_NO_STORE },
      );
    }

    throw new ValidationError("Missing action: 'nominate' or 'promote'");
  } catch (error) {
    return jsonError(error);
  }
}
