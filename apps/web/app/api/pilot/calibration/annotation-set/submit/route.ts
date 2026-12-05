import { NextResponse, type NextRequest } from 'next/server';

import {
  listAnnotationEvents,
  submitAnnotationSet,
} from '@/src/server/pilot/calibration/annotations';
import { ValidationError } from '@/src/server/pilot/errors';
import { jsonError, requireLabellingPrincipal } from '@/src/server/pilot/http';

import {
  assertSetInProgress,
  loadOwnAnnotationSet,
  requireAnnotator,
  writeCalibrationAuditEvent,
} from '../../annotatorGate';

export const runtime = 'nodejs';

/**
 * A body-point set (0.2 and later) cannot be submitted incomplete: the
 * database refuses with CALIBRATION_BODY_POINTS_INCOMPLETE and names every
 * missing item in the error detail (calibration-body-point-rules migration,
 * "<event_id>: <item>" joined by "; "). That list is for the annotator, so it
 * comes back as a 400 whose body carries it as `missing[]`, with a short
 * message rather than the list in prose (a bare set of twenty events is eighty
 * items). The body-points GET route reads the same list ahead of time, which
 * is what the page should gate Submit on. Anything else is rethrown as it
 * came, for jsonError to hide.
 */
class BodyPointsIncompleteError extends ValidationError {
  constructor(readonly missing: string[]) {
    super(
      `Missing body points: ${missing.length} item${missing.length === 1 ? '' : 's'} still to mark before this set can be submitted`,
      'CALIBRATION_BODY_POINTS_INCOMPLETE',
    );
  }
}

function translateIncompleteBodyPoints(error: unknown): never {
  const dbError = (error ?? {}) as { message?: unknown; detail?: unknown };
  if (dbError.message === 'CALIBRATION_BODY_POINTS_INCOMPLETE') {
    const detail = typeof dbError.detail === 'string' ? dbError.detail.trim() : '';
    throw new BodyPointsIncompleteError(detail ? detail.split('; ') : []);
  }
  throw error;
}

/**
 * THE ONE-WAY DOOR.
 *
 * Submission is the only irreversible act on this surface. After it the set
 * and its events are frozen by a database trigger: no insert, no update, no
 * delete, and no un-submit anywhere in the platform. That freeze is what makes
 * "two annotators labelled this independently" a property of the system rather
 * than a claim about intent -- if a pass could be revised after seeing the
 * other one, every agreement figure computed downstream would be worthless.
 *
 * It gets its own route rather than a PATCH on the set for exactly that
 * reason: the act that cannot be undone should not be reachable by varying a
 * field on a request that does something else.
 *
 * WHAT IS NOT CHECKED HERE, deliberately: how many events the set contains. An
 * empty submitted set is a real observation -- "I watched these six seconds
 * and saw no punch and no defensive action" -- and refusing to submit it would
 * teach annotators to invent an event to get past the gate, which is the
 * single worst thing that could happen to this dataset. Absence of annotation
 * is not absence of event, and this route is not allowed to imply otherwise;
 * the count is returned so the page can ASK the annotator to confirm an empty
 * pass, which is a prompt, not a refusal.
 */
export async function POST(request: NextRequest) {
  try {
    const principal = await requireLabellingPrincipal(request);
    requireAnnotator(principal);

    const body = (await request.json().catch(() => ({}))) as { annotation_set_id?: string };
    const annotationSetId = body.annotation_set_id?.trim() ?? '';
    if (!annotationSetId) {
      throw new Error('Missing annotation_set_id');
    }

    // Ownership first: submitting is an assertion about whose reading this is,
    // and one annotator must never be able to close another's pass -- which
    // would freeze work its author never called finished.
    const set = await loadOwnAnnotationSet(principal, annotationSetId);
    assertSetInProgress(set);

    const submitted = await submitAnnotationSet(principal.organizationId, annotationSetId)
      .catch(translateIncompleteBodyPoints);
    if (!submitted) {
      // submitAnnotationSet is scoped to status='in_progress' in its WHERE, so
      // null here means the set was submitted between the check above and this
      // update -- a double-click, or two tabs. It is not an error the
      // annotator can act on and it must not re-stamp submitted_at, so it
      // reports the same refusal a submitted set gets.
      throw new Error(
        'Forbidden: this annotation set has been submitted and can no longer be changed',
      );
    }

    const events = await listAnnotationEvents(principal.organizationId, annotationSetId);

    await writeCalibrationAuditEvent({
      // 'update', not a new 'submit' event type. The audit vocabulary is
      // closed by both a TS array and a database CHECK; the entity_type and
      // the action below carry the meaning without a migration.
      eventType: 'update',
      principal,
      entityType: 'calibration_annotation_set',
      entityId: annotationSetId,
      details: {
        action: 'submit',
        calibration_clip_id: submitted.calibration_clip_id,
        event_count: events.length,
      },
    });

    return NextResponse.json({ ok: true, set: submitted, event_count: events.length });
  } catch (error) {
    if (error instanceof BodyPointsIncompleteError) {
      return NextResponse.json(
        { error: error.message, code: error.code, missing: error.missing },
        { status: error.status },
      );
    }
    return jsonError(error);
  }
}
