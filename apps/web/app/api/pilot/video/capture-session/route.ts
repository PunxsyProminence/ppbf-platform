import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import {
  advanceShownTake,
  closeRecordingSession,
  createRecordingSession,
  findMyOpenSession,
  forgetSessionJoin,
  findOpenSessionByJoinCode,
  getOpenTake,
  getSessionById,
  isCaptureTrainingContext,
  listTakeFiles,
  recordSessionJoin,
  CAPTURE_TRAINING_CONTEXTS,
  type RecordingSession,
  type CaptureTake,
} from '@/src/server/pilot/captureSessions';
import { ConflictError, ValidationError } from '@/src/server/pilot/errors';
import { hiddenNotFound, jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  readFileFacts,
  readTakeMarks,
  setFileMarks,
  setTakeMarks,
  type FileMarkChanges,
  type ShownTakeMarks,
  type TakeMarks,
} from '@/src/server/pilot/teachShadow/takeMarks';

export const runtime = 'nodejs';

/**
 * CAP-VID-01: the recording session several cameras share.
 *
 * Coaches stand around one athlete with their own phones and film the same
 * punch from different positions. Each phone produces its own file. This route
 * is how the platform learns those files are three views of one attempt rather
 * than three unrelated videos.
 *
 * THE JOIN CODE IS CORRELATION, NOT AUTHORIZATION, and every handler here is
 * written on that assumption. Typing a code grants nothing: each request is
 * independently gated on an authenticated coach or organization_admin, the
 * lookup is scoped to the caller's own organization, and a code belonging to
 * another gym is simply not found. If the code were ever allowed to stand in
 * for a session, a number read aloud across a room would become a credential.
 *
 * SAME ROLES AS UPLOAD, deliberately. The files produced here go through
 * /api/pilot/video/upload, which admits organization_admin and coach. A
 * narrower gate here would let someone start a session and then be refused the
 * upload; a wider one would let someone create sessions they cannot film.
 */

const ACTIONS = new Set(['create', 'join', 'advance_take', 'close', 'leave', 'set_take_marks', 'set_file_marks']);

/*
 * THE TAKE MARKS (lane PUNCH-1, PR 1c; plan #2390): who is in frame, the
 * adults-only confirmation, and how each file was filmed. They GATE NOTHING
 * ("Filming for teaching the ml should never be restricted", OD-2026-09-28-006):
 * no action here refuses to create, join, advance or close over a missing mark.
 *
 * BEFORE THE MIGRATION IS APPLIED (capture-take-marks), the payload says
 * marks_available: false and carries no marks, and the screen shows itself as
 * it is today. listTakeFiles is left exactly as it was: the payload for create
 * and advance is built after the commit, and a failure there makes a coach
 * retry into a second session. So a marks read that fails for ANY reason
 * (not only a missing column) is logged by its code and the payload goes out
 * as if the marks were not there: the marks gate nothing, and must never turn
 * a committed create, join or advance into a 500 (1c review A).
 */
const MARKS_NOT_AVAILABLE = 'Take marks are not available until the database is updated';

async function readOrSkip<T>(read: () => Promise<T | 'not_applied'>): Promise<T | 'not_applied'> {
  try {
    return await read();
  } catch (error) {
    const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
    console.warn('capture-session marks read failed', { code: typeof code === 'string' ? code : null });
    return 'not_applied';
  }
}

async function sessionPayload(session: RecordingSession, take: CaptureTake | null) {
  let currentTake = null;
  // No take, nothing to mark: the screen shows no marks panel.
  let marksAvailable = false;
  if (take) {
    const [files, marks] = await Promise.all([
      listTakeFiles(session.organizationId, take.captureTakeId),
      readOrSkip(() => readTakeMarks(session.organizationId, [take.captureTakeId])),
    ]);
    const facts =
      marks === 'not_applied'
        ? 'not_applied'
        : await readOrSkip(() => readFileFacts(session.organizationId, files.map((file) => file.videoSessionId)));
    marksAvailable = marks !== 'not_applied' && facts !== 'not_applied';
    currentTake = {
      capture_take_id: take.captureTakeId,
      take_number: take.takeNumber,
      state: take.state,
      files:
        marks === 'not_applied' || facts === 'not_applied'
          ? files
          : files.map((file) => {
              const fileFacts = facts.get(file.videoSessionId);
              return {
                ...file,
                cameraAngle: fileFacts?.cameraAngle ?? null,
                cameraHeight: fileFacts?.cameraHeight ?? null,
                frameWidthPx: fileFacts?.frameWidthPx ?? null,
                frameHeightPx: fileFacts?.frameHeightPx ?? null,
                syncCueMs: fileFacts?.syncCueMs ?? null,
              };
            }),
      ...(marks === 'not_applied' || facts === 'not_applied'
        ? {}
        : { marks: takeMarksWire(marks.get(take.captureTakeId) ?? null) }),
    };
  }
  return {
    recording_session_id: session.recordingSessionId,
    join_code: session.joinCode,
    training_context: session.trainingContext,
    state: session.state,
    created_at: session.createdAt,
    marks_available: marksAvailable,
    current_take: currentTake,
  };
}

function takeMarksWire(marks: TakeMarks | null) {
  if (marks === null) return { fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null };
  return { fighter1: marks.fighter1, fighter2: marks.fighter2, adultsOnlyConfirmedAt: marks.adultsOnlyConfirmedAt };
}

/*
 * A marks write names its fields; any other is refused rather than dropped,
 * so a client cannot believe it saved something it did not, and there is
 * nowhere to send a name (Q7 A). The same holds inside `shown` (1c review A).
 * The refusal names at most three of the fields, each cut to 40 characters,
 * so it never echoes back an unbounded body.
 */
function refuseOtherFields(fields: Record<string, unknown> | null, allowed: string[], prefix = ''): void {
  const other = Object.keys(fields ?? {})
    .filter((field) => (prefix !== '' || field !== 'action') && !allowed.includes(field))
    .sort();
  if (other.length === 0) return;
  const named = other.slice(0, 3).map((field) => `${prefix}${field.slice(0, 40)}`);
  const more = other.length > 3 ? ` and ${other.length - 3} more` : '';
  throw new ValidationError(`Unsupported field: ${named.join(', ')}${more}`);
}

const FILE_MARK_FIELDS: Array<[string, keyof FileMarkChanges]> = [
  ['camera_angle', 'cameraAngle'],
  ['camera_height', 'cameraHeight'],
  ['sync_cue_ms', 'syncCueMs'],
];

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin', 'coach']);

    const body = (await request.json().catch(() => null)) as
      | {
          action?: unknown;
          join_code?: unknown;
          training_context?: unknown;
          recording_session_id?: unknown;
          athlete_id?: unknown;
          capture_take_id?: unknown;
          fighter_1?: unknown;
          fighter_2?: unknown;
          adults_only?: unknown;
          video_session_id?: unknown;
          [field: string]: unknown;
        }
      | null;

    const action = typeof body?.action === 'string' ? body.action : '';
    if (!ACTIONS.has(action)) {
      throw new Error(
        'Unsupported action: expected "create", "join", "advance_take", "close", "leave", "set_take_marks" or "set_file_marks"',
      );
    }

    /*
     * Who is in frame on a take, and whether a coach confirmed everyone
     * visible is an adult. All three are written together, so a confirmation
     * always goes with the people it was made about (takeMarks.ts). A take in
     * a closed session can be marked afterwards. Another gym's take or boxer
     * is the same 404 as one that does not exist. Nothing is copied from the
     * take before (Q2 A): the screen's "Same as last take" sends the marks.
     *
     * `shown` is what the screen showed before the change. If the take no
     * longer matches it (another coach changed it since), the save is a 409
     * and nothing is written, so a stale "adults only" tick cannot confirm a
     * take again (takeMarks.ts setTakeMarks).
     */
    if (action === 'set_take_marks') {
      refuseOtherFields(body, ['capture_take_id', 'fighter_1', 'fighter_2', 'adults_only', 'shown', 'open_take_only']);
      const captureTakeId = typeof body?.capture_take_id === 'string' ? body.capture_take_id.trim() : '';
      if (!captureTakeId) throw new Error('Missing capture_take_id');
      const shown = body?.shown;
      const shownFields = shown !== null && typeof shown === 'object' && !Array.isArray(shown) ? (shown as Record<string, unknown>) : null;
      refuseOtherFields(shownFields, ['fighter_1', 'fighter_2', 'adults_only_confirmed'], 'shown.');
      const marks = await setTakeMarks({
        principal,
        captureTakeId,
        fighter1BoxerGroupId: body?.fighter_1 as string | null,
        fighter2BoxerGroupId: body?.fighter_2 as string | null,
        adultsOnly: body?.adults_only as boolean,
        // Anything but an object reaches the module as missing, which refuses it (400).
        shown: (shownFields === null
          ? undefined
          : {
              fighter1BoxerGroupId: shownFields.fighter_1,
              fighter2BoxerGroupId: shownFields.fighter_2,
              adultsOnlyConfirmed: shownFields.adults_only_confirmed,
            }) as ShownTakeMarks,
        // Sent by the capture screen only: a take closed since it was read is
        // refused there (WRONGREC-1 PR c, OVERWATCH Q1 A). The cut screen
        // sends nothing and marks closed takes as before.
        ...(body?.open_take_only === true ? { requireOpenTake: true } : {}),
      });
      if (marks === 'not_applied') throw new ConflictError(MARKS_NOT_AVAILABLE);
      return NextResponse.json({ ok: true, capture_take_id: captureTakeId, marks: takeMarksWire(marks) });
    }

    /*
     * How one capture file was filmed: its angle and height from the fixed
     * lists, and where the sync cue is. Only the fields sent change; null
     * clears one. A Film Study upload or another gym's file is a 404.
     */
    if (action === 'set_file_marks') {
      refuseOtherFields(body, ['video_session_id', ...FILE_MARK_FIELDS.map(([field]) => field)]);
      const videoSessionId = typeof body?.video_session_id === 'string' ? body.video_session_id.trim() : '';
      if (!videoSessionId) throw new Error('Missing video_session_id');
      const changes: FileMarkChanges = {};
      for (const [field, key] of FILE_MARK_FIELDS) {
        if (body && Object.prototype.hasOwnProperty.call(body, field)) {
          (changes as Record<string, unknown>)[key] = body[field];
        }
      }
      const facts = await setFileMarks({ principal, videoSessionId, changes });
      if (facts === 'not_applied') throw new ConflictError(MARKS_NOT_AVAILABLE);
      return NextResponse.json({
        ok: true,
        file: {
          videoSessionId: facts.videoSessionId,
          cameraAngle: facts.cameraAngle,
          cameraHeight: facts.cameraHeight,
          frameWidthPx: facts.frameWidthPx,
          frameHeightPx: facts.frameHeightPx,
          syncCueMs: facts.syncCueMs,
        },
      });
    }

    if (action === 'create') {
      const rawContext = typeof body?.training_context === 'string' ? body.training_context : '';
      /*
       * REFUSED SERVER-SIDE, not merely absent from the form's dropdown.
       *
       * Mitts and sparring are open (OD-2026-11-21-004, TS-Q1 A): each person
       * in a two-person take is labelled on their own events (OD-2026-10-03-006);
       * the ruled labels are Fighter 1 and Fighter 2 (OD-2026-10-08-005 A-Q10a),
       * a fixed choice once TEACH-T T-4 lands. How such a take is split for
       * training is the architect's call (TEACH-T Q2).
       * 'other' is still refused: it says nothing about what is in frame.
       * See CAPTURE_TRAINING_CONTEXTS.
       */
      if (!isCaptureTrainingContext(rawContext)) {
        throw new Error(
          `Unsupported training_context: capture accepts ${CAPTURE_TRAINING_CONTEXTS.join(', ')}`,
        );
      }

      /*
       * TS-ANON-01: THIS SESSION IS OF NOBODY.
       *
       * Teaching footage is training data for a recognizer, not a record about
       * the person in frame, so nothing here names anyone. An athlete_id is
       * REFUSED rather than accepted-and-ignored: a request carrying one was
       * written against a rule that no longer holds, and silently dropping it
       * would leave the caller believing the footage had been attributed.
       *
       * This closes a side door. The capture screen stopped sending an athlete
       * when the clearance step was deleted, but the route went on accepting
       * one -- so the invariant held on the surface and not on the server,
       * which is where invariants have to hold.
       */
      if (typeof body?.athlete_id === 'string' && body.athlete_id.trim()) {
        throw new Error(
          'Unsupported: Teach Shadow footage names nobody, so a capture session cannot be started against an athlete.',
        );
      }

      const { session, take } = await createRecordingSession({
        organizationId: principal.organizationId,
        createdByAccountId: principal.accountId,
        // isCaptureTrainingContext is a type guard, so rawContext is already
        // narrowed to a real TrainingContext by the refusal above.
        trainingContext: rawContext,
      });

      return NextResponse.json({ ok: true, session: await sessionPayload(session, take) });
    }

    if (action === 'join') {
      const rawCode = typeof body?.join_code === 'string' ? body.join_code : '';
      if (!rawCode.trim()) {
        throw new Error('Missing join_code');
      }

      // A code that belongs to another organization, or to a session that has
      // been closed, is NOT FOUND -- the same answer for both, so a caller
      // cannot use this to discover that some other gym is filming.
      const session = await findOpenSessionByJoinCode(principal.organizationId, rawCode);
      if (!session) {
        return hiddenNotFound();
      }

      // Remembered so a reload puts this phone back in the session it joined
      // (VIDSTATE-1, 11E-F3). Only after the lookup above admitted the
      // caller; it grants nothing and never fails the join.
      await recordSessionJoin({
        organizationId: principal.organizationId,
        recordingSessionId: session.recordingSessionId,
        accountId: principal.accountId,
      });

      const take = await getOpenTake(session.recordingSessionId);
      // joined, as the reload lookup says it (VIDLIST-1 PR b): a coach who
      // joins their OWN session by code from a second phone did not join
      // someone else's, so the page offers them no Leave (Q1 A).
      return NextResponse.json({
        ok: true,
        session: { ...(await sessionPayload(session, take)), joined: session.createdByAccountId !== principal.accountId },
      });
    }

    const recordingSessionId =
      typeof body?.recording_session_id === 'string' ? body.recording_session_id.trim() : '';
    if (!recordingSessionId) {
      throw new Error('Missing recording_session_id');
    }

    const session = await getSessionById(principal.organizationId, recordingSessionId);
    if (!session) {
      return hiddenNotFound();
    }

    if (action === 'advance_take') {
      // The take the screen showed (FILMCAP-1, 11E-F5). Absent from a page
      // loaded before this, which then moves on as before.
      const shownTakeId = typeof body?.capture_take_id === 'string' && body.capture_take_id.trim()
        ? body.capture_take_id.trim()
        : undefined;
      const { take, movedOnElsewhere } = await advanceShownTake({
        organizationId: principal.organizationId,
        recordingSessionId,
        shownTakeId,
      });
      return NextResponse.json({
        ok: true,
        session: await sessionPayload(session, take),
        ...(movedOnElsewhere ? { moved_on_elsewhere: true } : {}),
      });
    }

    /*
     * "LEAVE ON THIS PHONE" (VIDLIST-1 PR b; REVIEW-3P 31C-F1; OVERWATCH Q1 A).
     * A coach who JOINED takes this phone off the session: their own join row
     * goes, so a reload no longer puts them back, and nothing else changes --
     * the session stays open for every other phone, with its takes and files.
     * The coach who STARTED it is refused: their way back is that they started
     * it, which no join row decides, so Finish is their way off. Joining
     * writes no audit row, so leaving writes none either.
     */
    if (action === 'leave') {
      if (session.createdByAccountId === principal.accountId) {
        throw new ValidationError('You started this session. Finish session ends it.');
      }
      await forgetSessionJoin({
        organizationId: principal.organizationId,
        recordingSessionId,
        accountId: principal.accountId,
      });
      return NextResponse.json({ ok: true, recording_session_id: recordingSessionId, state: session.state, left: true });
    }

    await closeRecordingSession({ organizationId: principal.organizationId, recordingSessionId });
    return NextResponse.json({ ok: true, recording_session_id: recordingSessionId, state: 'closed' });
  } catch (error) {
    return jsonError(error);
  }
}

// Polled by every joined device so each one can see the other angles arriving
// against the current attempt. Read-only and organization-scoped like the rest.
export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin', 'coach']);

    /*
     * ?mine=1: the caller's own most recent open session, one they started or
     * joined by code (VIDSTATE-1), for a page that has just loaded and holds
     * nothing. The role check above and the organization scope still apply.
     * No session is `session: null`, not a 404 -- having none open is the
     * ordinary case, and a 404 would read as a fault.
     */
    if (request.nextUrl.searchParams.get('mine') === '1') {
      const mine = await findMyOpenSession(principal.organizationId, principal.accountId);
      if (!mine) {
        return NextResponse.json({ ok: true, session: null });
      }
      const mineTake = await getOpenTake(mine.recordingSessionId);
      // joined: another coach started it and this one joined by code, so the
      // page does not call it theirs or suggest Finish (OVERWATCH A on #2676).
      return NextResponse.json({
        ok: true,
        session: { ...(await sessionPayload(mine, mineTake)), joined: mine.createdByAccountId !== principal.accountId },
      });
    }

    const recordingSessionId = request.nextUrl.searchParams.get('recording_session_id')?.trim() ?? '';
    if (!recordingSessionId) {
      throw new Error('Missing recording_session_id');
    }

    const session = await getSessionById(principal.organizationId, recordingSessionId);
    if (!session) {
      return hiddenNotFound();
    }

    const take = await getOpenTake(session.recordingSessionId);
    return NextResponse.json({ ok: true, session: await sessionPayload(session, take) });
  } catch (error) {
    return jsonError(error);
  }
}
