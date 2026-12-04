import { randomUUID } from 'node:crypto';

import { NextResponse, type NextRequest } from 'next/server';

import {
  listAnnotationEvents,
  openAnnotationSet,
  openNextAnnotationPass,
} from '@/src/server/pilot/calibration/annotations';
import {
  ANNOTATABLE_ONTOLOGY_VERSIONS,
  PROJECT_CREATION_ONTOLOGY_VERSION,
  isInVocabulary,
} from '@/src/server/pilot/calibration/ontology';
import { getCalibrationProject } from '@/src/server/pilot/calibration/projects';
import { jsonError, requireLabellingPrincipal } from '@/src/server/pilot/http';

import {
  findOwnAnnotationSetForClip,
  loadPlayableClip,
  requireAnnotator,
  writeCalibrationAuditEvent,
} from '../annotatorGate';

export const runtime = 'nodejs';

/**
 * ONE ANNOTATOR'S WORKSPACE ON ONE CLIP.
 *
 * GET assembles everything the player needs and nothing it does not: the clip
 * (bounds, sampling reason, and the video id the caller then opens through the
 * ordinary protected video route), the caller's OWN set if they have opened
 * one, and that set's events.
 *
 * WHAT IS ABSENT, DELIBERATELY. Any trace of the other annotator. Not their
 * set, not their event count, not a flag saying they have started. This
 * response is the whole of what the annotator screen knows, so a field added
 * here is a field that can be read off the wire -- and the entire value of the
 * study rests on neither annotator being able to see the other's unsubmitted
 * work. The cross-annotator view exists (listAnnotationSetsForClip) and is for
 * adjudication, behind a gate that is not this slice's to build.
 */
export async function GET(request: NextRequest) {
  try {
    const principal = await requireLabellingPrincipal(request);
    requireAnnotator(principal);

    const { searchParams } = new URL(request.url);
    const clipId = searchParams.get('calibration_clip_id')?.trim() ?? '';
    if (!clipId) {
      throw new Error('Missing calibration_clip_id');
    }

    // Re-checked on every read, never cached from clip selection: a video that
    // has left 'ready' since the workspace was opened must stop being
    // annotatable immediately, including on a refresh of a tab that has been
    // sitting open.
    const clip = await loadPlayableClip(principal.organizationId, clipId);
    const project = await getCalibrationProject(
      principal.organizationId,
      clip.calibration_project_id,
    );

    const set = await findOwnAnnotationSetForClip(principal, clipId);
    const events = set
      ? await listAnnotationEvents(principal.organizationId, set.annotation_set_id)
      : [];

    return NextResponse.json({
      ok: true,
      supported_ontology_version: PROJECT_CREATION_ONTOLOGY_VERSION,
      annotatable_ontology_versions: ANNOTATABLE_ONTOLOGY_VERSIONS,
      project,
      clip,
      set,
      events,
    }, {
      // The response carries no media and no SAS, but it does say which video
      // id a study clip points at. Kept out of shared caches for the same
      // reason the video read route keeps its own body out of them.
      headers: { 'Cache-Control': 'private, no-store, max-age=0' },
    });
  } catch (error) {
    return jsonError(error);
  }
}

/**
 * Opens the caller's pass over one clip, or hands back the one they already
 * have.
 *
 * IDEMPOTENT ON PURPOSE. pilot_calibration_sets_one_per_annotator_pass_uq
 * makes a second first pass for the same annotator and clip impossible at the
 * database level, which is right -- one annotator, one clip, one first
 * reading is the unit of measurement. But a coach who reopens the page and presses "Start" again has
 * not asked for a second set, and letting the unique violation reach them as
 * an opaque 500 would look like the platform losing their work. So an existing
 * set is returned as-is, including a SUBMITTED one: a submitted set is not an
 * error, it is a finished pass, and the page renders it read-only.
 *
 * There is no un-submit here and there must never be one. A genuine
 * re-annotation is a NEW set -- by a different annotator, or by the same one
 * as a later pass (below); un-submitting would destroy the only evidence that
 * a pass was completed independently.
 *
 * `remark: true` OPENS THE CALLER'S NEXT PASS on a clip they have labelled
 * and submitted: the same clip again, blind, in a later session. It is asked
 * for in so many words, never inferred, because it is the one request here
 * that takes something away -- from the moment the new pass exists, the
 * earlier one is no longer served to its annotator (annotatorGate.ts).
 *
 *   - latest pass submitted          -> a new pass, `created: true`
 *   - latest pass is an open re-mark -> that pass, `created: false`, so a
 *                                       double press never opens a third
 *   - no pass, or pass 1 still open  -> 403; there is nothing finished to
 *                                       repeat
 */
export async function POST(request: NextRequest) {
  try {
    const principal = await requireLabellingPrincipal(request);
    requireAnnotator(principal);

    const body = (await request.json().catch(() => ({}))) as {
      calibration_clip_id?: string;
      remark?: unknown;
    };
    const clipId = body.calibration_clip_id?.trim() ?? '';
    if (!clipId) {
      throw new Error('Missing calibration_clip_id');
    }
    // A boolean or nothing. 'true', 1 and 'yes' are refused rather than read
    // as a yes or quietly as a no: one opens a pass nobody asked for, the
    // other hands back the finished pass to somebody who asked to repeat it.
    if (body.remark !== undefined && typeof body.remark !== 'boolean') {
      throw new Error('Missing remark: expected true or false');
    }
    const remark = body.remark === true;

    const clip = await loadPlayableClip(principal.organizationId, clipId);

    const existing = await findOwnAnnotationSetForClip(principal, clipId);
    if (remark) {
      if (existing && existing.status === 'in_progress' && existing.pass_number > 1) {
        return NextResponse.json({ ok: true, created: false, set: existing });
      }
      if (!existing || existing.status !== 'submitted') {
        throw new Error(
          'Forbidden: a clip can be re-marked once your first pass on it has been submitted',
        );
      }
    } else if (existing) {
      // No audit row: nothing changed. An audit stream that records "opened a
      // set" once per page load cannot be read for when a set was actually
      // created.
      return NextResponse.json({ ok: true, created: false, set: existing });
    }

    const project = await getCalibrationProject(
      principal.organizationId,
      clip.calibration_project_id,
    );
    if (!project) {
      throw new Error('Not found: no such calibration project in this organization');
    }

    /* THE VOCABULARY THIS BUILD CAN ACTUALLY VALIDATE.
     *
     * The set is stamped with the PROJECT's ontology version, because a set
     * must carry the vocabulary it was created under -- that stamp is what
     * stops a March study under 0.1 and a July study under 0.2 being pooled by
     * accident.
     *
     * And that is exactly why a project under any other version is refused
     * here rather than annotated. The forms on the annotator page are built
     * from this build's arrays, and recordAnnotationEvent validates against
     * the same ones. Opening a 0.2 project would put 0.1's dropdowns in front
     * of a coach and store their answers under a 0.2 stamp -- data labelled
     * with a vocabulary that never produced it, which is worse than refusing.
     * The refusal is a code change (a new build implements the new version),
     * never a migration. A version this build merely KNOWS (0.2, before its
     * rules and screen exist) is refused the same way: knowing a vocabulary is
     * not being able to label it.
     */
    if (!isInVocabulary(ANNOTATABLE_ONTOLOGY_VERSIONS, project.ontology_version)) {
      throw new Error(
        `Forbidden: this project is stamped ${project.ontology_version} and this build `
        + `can label ${ANNOTATABLE_ONTOLOGY_VERSIONS.join(', ')}, so it cannot annotate it`,
      );
    }
    // A repeat pass is the same reading made again, so it is made under the
    // vocabulary the pass before it was. Nothing in the application changes a
    // project's version; this refuses rather than assumes, because two passes
    // under two vocabularies are two measurements and could never be compared.
    if (remark && existing && existing.ontology_version !== project.ontology_version) {
      throw new Error(
        `Forbidden: your last pass on this clip was labelled under ${existing.ontology_version} `
        + `and its project is now stamped ${project.ontology_version}, so it cannot be re-marked`,
      );
    }

    const opening = {
      organizationId: principal.organizationId,
      annotationSetId: randomUUID(),
      calibrationClipId: clip.calibration_clip_id,
      annotatorAccountId: principal.accountId,
      ontologyVersion: project.ontology_version,
    };
    const set = remark && existing
      // The pass decided on above, by number: the insert opens the one after
      // THAT pass or nothing.
      ? await openNextAnnotationPass({ ...opening, afterPassNumber: existing.pass_number })
      : await openAnnotationSet(opening);
    if (!set) {
      // Only a re-mark answers null: the pass read as submitted above was not
      // the latest by the time of the insert -- another window got there
      // first. If that window's pass is still open it is the caller's open
      // re-mark, and is handed back as a double press is. If it has already
      // been submitted too, the caller is looking at a stale page. Either way
      // nothing was written here and nothing is audited.
      const latest = await findOwnAnnotationSetForClip(principal, clipId);
      if (latest && latest.status === 'in_progress' && latest.pass_number > 1) {
        return NextResponse.json({ ok: true, created: false, set: latest });
      }
      throw new Error(
        'Forbidden: this clip was re-marked from another window while this request waited; '
        + 'reload it before re-marking again',
      );
    }

    const auditEvent = {
      eventType: 'create' as const,
      principal,
      entityType: 'calibration_annotation_set' as const,
      entityId: set.annotation_set_id,
      // The clip id and the vocabulary, and nothing about the athlete or the
      // footage. An audit row is not a second copy of the record.
      details: {
        calibration_clip_id: set.calibration_clip_id,
        ontology_version: set.ontology_version,
        pass_number: set.pass_number,
      },
    };
    if (!remark) {
      await writeCalibrationAuditEvent(auditEvent);
      return NextResponse.json({ ok: true, created: true, set });
    }

    /* A RE-MARK THAT COULD NOT BE AUDITED IS SAID TO EXIST.
     *
     * The pass is committed before its audit row is attempted and cannot be
     * rolled back from here, and it is the one request on this surface that
     * takes something away: the earlier pass is already out of reach. A bare
     * 500 would leave the coach not knowing the clip is now on its next
     * pass, and a retry would hand that pass back as `created: false` with
     * no audit row ever written and nothing saying so. Returned rather than
     * thrown for the reason clips/route.ts gives: jsonError would replace
     * this sentence with "Internal server error".
     */
    try {
      await writeCalibrationAuditEvent(auditEvent);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return NextResponse.json(
        {
          error: `${reason} -- pass ${set.pass_number} on this clip was opened before its audit `
            + 'record could be written and still exists, unaudited. Do not re-mark again; '
            + 'reload the clip to continue on it.',
          reason: 'CALIBRATION_REMARK_AUDIT_FAILED',
          annotation_set_id: set.annotation_set_id,
        },
        { status: 500 },
      );
    }

    return NextResponse.json({ ok: true, created: true, set });
  } catch (error) {
    return jsonError(error);
  }
}
