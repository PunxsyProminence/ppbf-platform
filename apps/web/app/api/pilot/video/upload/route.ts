import { randomUUID } from 'node:crypto';

import { NextResponse, type NextRequest } from 'next/server';

import { assertActorCanAccessAthlete, requireRole } from '@/src/server/pilot/access';
import { deletePilotVideoFile, uploadPilotVideoFile } from '@/src/server/pilot/blob';
import { query, queryOne, withPoolClient, withTransaction } from '@/src/server/pilot/db';
import { ConflictError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { emitShadowEvent } from '@/src/server/pilot/shadowEvents';
import {
  enforceShadowRateLimit,
  resolveShadowRateLimit,
  shadowRateLimitMessage,
  ShadowRateLimitExceeded,
} from '@/src/server/pilot/shadowRateLimit';
import { writeShadowTelemetryEvent } from '@/src/server/pilot/shadowTelemetry';
import { isCameraAngle, isCameraHeight, isFrameSide } from '@/src/server/pilot/teachShadow/cameraFacts';
import { isVideoScanConfigured, resolveVideoScanConfig } from '@/src/server/pilot/videoScanPolicy';
import { UPLOAD_ID_PATTERN } from '@/lib/uploadId';
import { rowIdFor } from '@/src/server/pilot/uploadRowId';
import {
  describeVideoUpload,
  validateVideoUploadSignature,
  validateVideoUploadTransport,
} from '@/src/server/pilot/videoUploadPolicy';


const TAKE_CLOSED_WORDS = 'That attempt is already closed. Start the next take and record again.';
// One answer for every repeat that does not match, so it tells nothing about the other video.
const NOT_MATCHED_WORDS = 'That recording could not be matched. Save it to this phone or record again.';

/*
 * A ROW ALREADY STORED UNDER AN ID (FILMCAP-1 PR b). Read by id alone, in any
 * gym, because the id is the table's primary key: whether it matches is
 * decided by the caller, and a mismatch answers the same in every case.
 */
interface StoredVideo {
  organization_id: string;
  uploaded_by_account_id: string;
  athlete_id: string | null;
  capture_take_id: string | null;
  file_size_bytes: string | number;
  title: string;
  status: string;
  blob_path: string;
  camera_angle?: string | null;
  camera_height?: string | null;
  frame_width_px?: number | null;
}

async function readStoredVideo(videoSessionId: string): Promise<{ row: StoredVideo; factColumns: boolean } | null> {
  const columns = 'organization_id, uploaded_by_account_id, athlete_id, capture_take_id, file_size_bytes, title, status, blob_path';
  try {
    const row = await queryOne<StoredVideo>(
      `select ${columns}, camera_angle, camera_height, frame_width_px from pilot.video_sessions where video_session_id = $1`,
      [videoSessionId],
    );
    return row ? { row, factColumns: true } : null;
  } catch (error) {
    // Before the facts migration (42703) the row is read without them.
    if (!(error && typeof error === 'object' && (error as { code?: unknown }).code === '42703')) throw error;
    const row = await queryOne<StoredVideo>(`select ${columns} from pilot.video_sessions where video_session_id = $1`, [videoSessionId]);
    return row ? { row, factColumns: false } : null;
  }
}

interface ThisSend {
  organizationId: string;
  accountId: string;
  athleteId: string | null;
  captureTakeId: string | null;
  size: number;
}

/*
 * THE ANSWER TO A REPEAT: the same shape as a first send, read from the row.
 * It matches only with the same gym, uploader and size, and the same take
 * (Teach Shadow) or the same athlete and no take (Film Study). Anything else
 * is one plain refusal. The row's real status is given; the words say it has
 * arrived, never that it can be watched.
 */
function answerStored(stored: { row: StoredVideo; factColumns: boolean }, videoSessionId: string, send: ThisSend, facts: UploadFacts) {
  const { row } = stored;
  const matches = row.organization_id === send.organizationId
    && row.uploaded_by_account_id === send.accountId
    && Number(row.file_size_bytes) === send.size
    && (send.captureTakeId !== null
      ? row.capture_take_id === send.captureTakeId
      : row.capture_take_id === null && (row.athlete_id ?? null) === send.athleteId);
  // reason: this 409 says a row has the id, so it does not settle a lost answer on the page.
  if (!matches) return NextResponse.json({ error: NOT_MATCHED_WORDS, reason: 'not_matched' }, { status: 409 });
  // A mark that was sent and is not on the row is not_saved.
  const onRow: Record<FactKey, unknown> = {
    camera_angle: row.camera_angle ?? null,
    camera_height: row.camera_height ?? null,
    frame_size: row.frame_width_px ?? null,
  };
  for (const key of factsToSave(facts)) {
    if (stored.factColumns && onRow[key] !== null) {
      facts.status[key] = 'saved';
    } else {
      facts.status[key] = 'not_saved';
      facts.reasons[key] = stored.factColumns ? 'not_accepted' : 'not_available_yet';
    }
  }
  return NextResponse.json(
    {
      video_session_id: videoSessionId,
      title: row.title,
      status: row.status,
      accepted_for_security_review: true,
      scan_pending: isVideoScanConfigured(resolveVideoScanConfig()),
      already_saved: true,
      file_marks: { ...facts.status, ...(Object.keys(facts.reasons).length > 0 ? { not_saved_reasons: facts.reasons } : {}) },
      message: 'This recording had already arrived. It was not stored twice.',
    },
    { status: 202 },
  );
}

export const runtime = 'nodejs';

/*
 * HOW THIS FILE WAS FILMED (lane PUNCH-1, PR 1c; plan #2390): the angle and
 * height the coach picked on this phone, from the fixed lists, and the frame
 * size the browser read from the file (R1, comment 7398079840). All optional.
 *
 * AN UPLOAD IS NEVER REFUSED OVER THEM. "Filming for teaching the ml should
 * never be restricted." (OD-2026-09-28-006.) The route checks each value
 * against the fixed lists before it stores the row, and the insert carries
 * only the valid ones. Whether the columns exist is not looked up first: the
 * insert is tried with them, and a missing column (42703) or a refused value
 * (23514) fails that insert before any row is written, so the file is stored
 * by the next try without the fact(s) concerned. Before the migration, each
 * upload with facts therefore logs one failed insert in PostgreSQL. The
 * response says which was not saved and why, which the screen shows on that
 * file ("Angle not saved"). Nothing is dropped silently, and nothing is
 * written twice.
 *
 * TEACHING FOOTAGE ONLY: a Film Study upload (no take) never carries them
 * (OD-2026-09-28-006 ruling 1, the two never mix).
 */
type FactStatus = 'saved' | 'not_sent' | 'not_saved';
type NotSavedReason = 'not_teaching_footage' | 'not_on_the_list' | 'not_a_frame_size' | 'not_available_yet' | 'not_accepted';
const FACT_KEYS = ['camera_angle', 'camera_height', 'frame_size'] as const;
type FactKey = (typeof FACT_KEYS)[number];

interface UploadFacts {
  values: { cameraAngle: string | null; cameraHeight: string | null; frameWidthPx: number | null; frameHeightPx: number | null };
  status: Record<FactKey, FactStatus>;
  reasons: Partial<Record<FactKey, NotSavedReason>>;
}

function formText(value: FormDataEntryValue | null): string {
  return typeof value === 'string' ? value.trim() : '';
}

function readUploadFacts(formData: FormData, teachingFootage: boolean): UploadFacts {
  const facts: UploadFacts = {
    values: { cameraAngle: null, cameraHeight: null, frameWidthPx: null, frameHeightPx: null },
    status: { camera_angle: 'not_sent', camera_height: 'not_sent', frame_size: 'not_sent' },
    reasons: {},
  };
  const notSaved = (key: FactKey, reason: NotSavedReason) => {
    facts.status[key] = 'not_saved';
    facts.reasons[key] = reason;
  };
  const angle = formText(formData.get('camera_angle'));
  const height = formText(formData.get('camera_height'));
  const width = formText(formData.get('frame_width_px'));
  const heightPx = formText(formData.get('frame_height_px'));

  if (angle) {
    if (!teachingFootage) notSaved('camera_angle', 'not_teaching_footage');
    else if (!isCameraAngle(angle)) notSaved('camera_angle', 'not_on_the_list');
    else facts.values.cameraAngle = angle;
  }
  if (height) {
    if (!teachingFootage) notSaved('camera_height', 'not_teaching_footage');
    else if (!isCameraHeight(height)) notSaved('camera_height', 'not_on_the_list');
    else facts.values.cameraHeight = height;
  }
  if (width || heightPx) {
    // Both sides, each a whole number of pixels from 1 to 16384, or neither: a
    // size the browser could not read stays "Not recorded", never 0.
    const w = /^[0-9]{1,5}$/.test(width) ? Number(width) : null;
    const h = /^[0-9]{1,5}$/.test(heightPx) ? Number(heightPx) : null;
    if (!teachingFootage) notSaved('frame_size', 'not_teaching_footage');
    else if (!isFrameSide(w) || !isFrameSide(h)) notSaved('frame_size', 'not_a_frame_size');
    else {
      facts.values.frameWidthPx = w;
      facts.values.frameHeightPx = h;
    }
  }
  return facts;
}

/** The facts with a valid value, which the insert will try to carry. */
function factsToSave(facts: UploadFacts): FactKey[] {
  const { cameraAngle, cameraHeight, frameWidthPx } = facts.values;
  const value: Record<FactKey, unknown> = { camera_angle: cameraAngle, camera_height: cameraHeight, frame_size: frameWidthPx };
  return FACT_KEYS.filter((key) => value[key] !== null);
}

/** The check on video_sessions that holds each fact (PR 1a's migration). */
const FACT_CHECKS: Record<string, FactKey> = {
  video_sessions_camera_angle_check: 'camera_angle',
  video_sessions_camera_height_check: 'camera_height',
  video_sessions_frame_size_check: 'frame_size',
};

/*
 * Which facts an insert failed over, and why, when the file can still be
 * stored without them. A failed insert writes no row, so the next try is the
 * only row. 42703: a fact column is missing (1a's migration is not applied),
 * so none of the facts can go in. 23514 on a fact's own check: only that fact
 * is refused and the others are tried again (1c review A: one bad value must
 * not cost the good ones). This route's own lists should catch every such
 * value first, so the refusal is logged by its check's name. 23514 on any
 * other check: all the facts are set aside, and the insert without them fails
 * the same way and is handled as before.
 */
function factsThatFailed(error: unknown, tried: readonly FactKey[]): { keys: FactKey[]; reason: NotSavedReason } | null {
  const fields = error && typeof error === 'object' ? (error as { code?: unknown; constraint?: unknown }) : {};
  if (fields.code === '42703') return { keys: [...tried], reason: 'not_available_yet' };
  if (fields.code !== '23514') return null;
  const own = typeof fields.constraint === 'string' ? FACT_CHECKS[fields.constraint] : undefined;
  console.warn('video upload fact refused by a check', { constraint: typeof fields.constraint === 'string' ? fields.constraint : null });
  return { keys: own && tried.includes(own) ? [own] : [...tried], reason: 'not_accepted' };
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin', 'coach']);
    const transport = validateVideoUploadTransport(request.headers);
    if (!transport.ok) {
      return NextResponse.json({ error: transport.error }, { status: transport.status });
    }
    await enforceShadowRateLimit({
      organizationId: principal.organizationId,
      accountId: principal.accountId,
      ...resolveShadowRateLimit('video_upload'),
    });

    const formData = await request.formData();
    const file = formData.get('file');
    const athleteIdValue = formData.get('athlete_id');
    const titleValue = formData.get('title');
    const notesValue = formData.get('notes');
    // CAP-VID-01 capture provenance. All optional: an ordinary file upload
    // from the Video Analysis page sends none of them and is unchanged.
    const captureTakeIdValue = formData.get('capture_take_id');
    const cameraViewValue = formData.get('camera_view');
    const recordedAtValue = formData.get('recorded_at');
    const captureSourceValue = formData.get('capture_source');

    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Missing video file' }, { status: 400 });
    }
    const uploadDescriptor = describeVideoUpload(file);
    if (!uploadDescriptor) {
      return NextResponse.json(
        { error: 'Only bounded MP4, MOV, AVI, WebM, and MPEG video files are accepted.' },
        { status: 415 },
      );
    }
    const signatureBytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    if (!validateVideoUploadSignature(uploadDescriptor, signatureBytes)) {
      return NextResponse.json(
        { error: 'The video content does not match its declared file type.' },
        { status: 415 },
      );
    }

    const athleteId = typeof athleteIdValue === 'string' ? athleteIdValue.trim() : null;
    const title = typeof titleValue === 'string' && titleValue.trim()
      ? titleValue.trim()
      : uploadDescriptor.safeOriginalName;
    const notes = typeof notesValue === 'string' ? notesValue.trim() : '';
    if (title.length > 200 || notes.length > 2_000) {
      return NextResponse.json({ error: 'Video title or notes exceed the allowed size.' }, { status: 400 });
    }

    if (athleteId) {
      await assertActorCanAccessAthlete(principal, athleteId);
    }

    /*
     * WHAT PRODUCED THESE BYTES, taken from the client rather than inferred.
     *
     * Inferring 'in_app_recording' from the mere presence of a take was wrong:
     * an angle that arrives as an EXISTING FILE chosen from the device -- the
     * fallback for a browser whose recorder this platform cannot use -- also
     * belongs to a take, and labelling it as recorded in-app would be a false
     * provenance claim on a file this app never recorded.
     *
     * Validated against the closed vocabulary because the column's CHECK will
     * refuse anything else as an opaque 500 otherwise.
     */
    const rawCaptureSource = typeof captureSourceValue === 'string' ? captureSourceValue.trim() : '';
    if (rawCaptureSource && !['in_app_recording', 'file_upload'].includes(rawCaptureSource)) {
      return NextResponse.json(
        { error: 'Unsupported capture_source: expected "in_app_recording" or "file_upload".' },
        { status: 400 },
      );
    }
    const captureSource = rawCaptureSource || 'file_upload';

    /*
     * CAP-VID-01: which attempt this file is a view of.
     *
     * RESOLVED SERVER-SIDE FROM THE TAKE, never taken from the client. The
     * request supplies only capture_take_id; the recording session is read
     * back from that take within this organization. A client that could name
     * its own recording_session_id could attach a file to one session while
     * claiming a take from another, and the grouping would be a lie that looks
     * like data. An unknown or other-organization take is refused outright
     * rather than silently dropped, because a coach whose angle quietly failed
     * to join the take would never find out.
     */
    const captureTakeId = typeof captureTakeIdValue === 'string' ? captureTakeIdValue.trim() : '';
    let recordingSessionId: string | null = null;
    let captureTakeIdForRow: string | null = null;
    let takeIsOpen = false;
    if (captureTakeId) {
      const take = await query<{ recording_session_id: string; state: string }>(
        `select t.recording_session_id, t.state
           from pilot.capture_takes t
           join pilot.recording_sessions s
             on s.recording_session_id = t.recording_session_id
          where t.capture_take_id = $1 and s.organization_id = $2`,
        [captureTakeId, principal.organizationId],
      );
      if (take.length === 0) {
        return NextResponse.json({ error: 'Not found: no such capture take' }, { status: 404 });
      }
      // The closed-take refusal waits until every other check and the repeat
      // lookup have run: a first send that landed is saved, not refused (PR b).
      takeIsOpen = take[0].state === 'open';
      recordingSessionId = take[0].recording_session_id;
      captureTakeIdForRow = captureTakeId;

    }

    /*
     * A CAPTURE RECORDING MUST NAME ITS SUBJECT. Refused here, on the server,
     * not merely required by the form.
     *
     * Without this the capture surfaces recreate a bypass that already exists
     * for ungrouped team uploads: videoScanSweep only asserts guardian consent
     * when a video carries an athlete_id, because a video with none "has no
     * guardian to ask". An ordinary unattributed upload is a known, accepted
     * gap. A dedicated recorder is not: it exists to film athletes, so footage
     * of a minor would enter the vision content screen with the consent check
     * skipped.
     *
     * "Not ML-eligible yet" does not answer that. The refusal does.
     *
     * KEYED ON WHAT PRODUCED THE BYTES, NOT ON WHETHER THERE IS A TAKE. This
     * used to test take-presence, which held only while the single in-app
     * recorder was the grouped Teach Shadow one. Film Study now has its own
     * recorder and sends NO take -- deliberately, because a takeless upload is
     * what keeps its footage out of the recognition corpus -- so a take-keyed
     * rule would let a dedicated capture UI store an unattributed recording of
     * a minor again, which is the exact defect this refusal exists to prevent.
     * capture_source says what the surface was; a file chosen from the
     * ordinary video library declares none and keeps its known, accepted gap.
     *
     * The consequence is deliberate and narrow: both recorders film ROSTERED
     * ATHLETES ONLY. Filming a coach demonstrating has no athlete to name and
     * is refused here rather than quietly stored as unattributed. Supporting
     * it needs a participant model that says who is in the frame, which is an
     * owner decision and is not invented here.
     */
    /*
     * TS-ANON-01: THE RULE NOW BRANCHES BY DESTINATION, because the two
     * recorders have opposite requirements.
     *
     * TEACHING MEDIA NAMES NOBODY. A take-backed upload is Teach Shadow
     * footage, and its row must carry no athlete. A client that sends one is
     * REFUSED rather than quietly stripped: silently accepting it would let a
     * stale client keep believing it had attributed the footage, and would
     * leave an identifier arriving at this boundary with nothing to say it was
     * ignored. Refusing is how a stale client finds out.
     *
     * The participant is resolved SERVER-SIDE from the capture session, which
     * is where clearance recorded it. It is never taken from the request: a
     * client that could name its own participant could attribute one child's
     * footage to another child's consent.
     *
     * FILM STUDY STILL NAMES ITS ATHLETE, and its recorder still refuses an
     * unnamed recording. The original reasoning holds unchanged there: the
     * scan sweep only asserts consent when a video carries an identity, so a
     * dedicated recorder storing an unattributed minor would enter the content
     * screen with the check skipped.
     *
     * Teaching footage does not carry that identity anywhere. It is training
     * data for a recognizer rather than a record about the person filmed, so
     * it names nobody and no consent is asked of anybody.
     */
    if (captureTakeIdForRow && athleteId) {
      return NextResponse.json(
        {
          error:
            'Teach Shadow footage is anonymous and must not name an athlete.',
        },
        { status: 400 },
      );
    }

    if (!athleteId && !captureTakeIdForRow && captureSource === 'in_app_recording') {
      return NextResponse.json(
        {
          error:
            'A recording must say which athlete it is of. Choose an athlete before recording.',
        },
        { status: 400 },
      );
    }

    /*
     * TS-ANON-01: NOBODY IS RESOLVED, because teaching footage is of nobody.
     * A take-backed upload carries its take and no identity at all -- the
     * refusal above is the whole of the rule.
     */

    // Free text and allowed to be unknown. "Rear phone camera" is a fact about
    // hardware; "rear view of the athlete" is a fact about the gym. Only a
    // human can say the second, so nothing here infers it.
    const cameraView = typeof cameraViewValue === 'string' && cameraViewValue.trim()
      ? cameraViewValue.trim().slice(0, 120)
      : null;

    /*
     * WHEN THE FOOTAGE WAS SHOT, which is not when the row was written. A
     * phone that recorded in a basement and uploaded on the drive home has
     * hours between the two, and the dataset wants the former.
     *
     * Validated against the calendar, not just Date.parse: V8 rolls an
     * out-of-range day over ("2026-02-30" becomes March 2) while the
     * timestamptz column refuses it, so an unchecked value either stores a
     * different instant than the client meant or surfaces as an opaque 500.
     */
    let recordedAt: string | null = null;
    if (typeof recordedAtValue === 'string' && recordedAtValue.trim()) {
      const raw = recordedAtValue.trim();
      const shape = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.exec(raw);
      const parsed = shape ? new Date(raw) : null;
      const roundTrips =
        parsed !== null
        && Number.isFinite(parsed.getTime())
        && parsed.getUTCFullYear() === Number(shape![1])
        && parsed.getUTCMonth() + 1 === Number(shape![2])
        && parsed.getUTCDate() === Number(shape![3]);
      if (!roundTrips) {
        return NextResponse.json(
          { error: 'Unsupported recorded_at: must be an ISO 8601 UTC timestamp naming a real calendar day.' },
          { status: 400 },
        );
      }
      recordedAt = raw;
    }


    const facts = readUploadFacts(formData, captureTakeIdForRow !== null);

    /*
     * ONE RECORDING IS STORED ONCE (FILMCAP-1 PR b). The page sends the id it
     * made when the recording was finished or the file chosen, with every try.
     * A repeat is found here, after every check above and BEFORE any byte is
     * stored, so it can never overwrite or delete the first file. Without an
     * id the upload works as before.
     */
    const sentId = formText(formData.get('video_session_id')).toLowerCase();
    if (sentId && !UPLOAD_ID_PATTERN.test(sentId)) {
      return NextResponse.json({ error: 'Unsupported video_session_id: expected the id the page made for this recording.' }, { status: 400 });
    }
    const thisSend: ThisSend = {
      organizationId: principal.organizationId,
      accountId: principal.accountId,
      athleteId: captureTakeIdForRow ? null : athleteId || null,
      captureTakeId: captureTakeIdForRow,
      size: file.size,
    };
    const rowId = sentId ? rowIdFor(principal.organizationId, sentId) : null;
    if (rowId) {
      const earlier = await readStoredVideo(rowId);
      if (earlier) return answerStored(earlier, rowId, thisSend, facts);
    }
    if (captureTakeIdForRow && !takeIsOpen) {
      return NextResponse.json({ error: TAKE_CLOSED_WORDS }, { status: 409 });
    }

    const videoSessionId = rowId ?? randomUUID();
    // With an id, each try stores under its own folder: two sends at once
    // can never write over each other, and each removes only its own file.
    const blobPath = rowId
      ? `${principal.organizationId}/${videoSessionId}/${randomUUID()}/${uploadDescriptor.generatedFileName}`
      : `${principal.organizationId}/${videoSessionId}/${uploadDescriptor.generatedFileName}`;

    await uploadPilotVideoFile(blobPath, file);

    // The bytes are stored before the row exists. If the row then fails, take
    // the bytes back out (audit CL-B13): footage of a child with no row naming
    // it can never be reviewed, exported or deleted. A failed clean-up must
    // not mask the insert error, which is what the caller needs to see.
    //
    // An insert can report failure after it committed (the connection drops
    // between the commit and the reply), so look for the row first and delete
    // only when the database says there is none. If even that lookup fails,
    // keep the bytes: deleting footage a row may name cannot be undone, and an
    // unreferenced file is what this route left behind before the fix.
    const rowValues = [
      videoSessionId,
      principal.organizationId,
      principal.accountId,
      // NULL for teaching media, by the rule above -- and nowhere else
      // either. Teaching footage names nobody at all.
      captureTakeIdForRow ? null : athleteId,
      title,
      notes,
      blobPath,
      uploadDescriptor.safeOriginalName,
      file.size,
      uploadDescriptor.contentType,
      recordingSessionId,
      captureTakeIdForRow,
      // A PPBF identity for this view, minted here. Never a browser device
      // id or hardware fingerprint: those follow a person's phone across
      // sessions, which this has no need to know. It only has to tell this
      // camera apart from the others in the same take.
      captureTakeIdForRow ? randomUUID() : null,
      cameraView,
      recordedAt,
      captureSource,
    ];
    // The fact columns are named only when there are facts to try; a fact not in `keys` goes in as NULL.
    type RunInsert = (text: string, params: unknown[]) => Promise<unknown>;
    const insertRow = (keys: readonly FactKey[], run: RunInsert) =>
      keys.length > 0
        ? run(
            `insert into pilot.video_sessions
               (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title, notes, blob_path, file_name, file_size_bytes, mime_type, status,
                recording_session_id, capture_take_id, camera_view_id, camera_view, recorded_at, capture_source, created_at, updated_at,
                camera_angle, camera_height, frame_width_px, frame_height_px)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'quarantined',
                     $11, $12, $13, $14, $15, $16, now(), now(),
                     $17, $18, $19, $20)`,
            [
              ...rowValues,
              keys.includes('camera_angle') ? facts.values.cameraAngle : null,
              keys.includes('camera_height') ? facts.values.cameraHeight : null,
              keys.includes('frame_size') ? facts.values.frameWidthPx : null,
              keys.includes('frame_size') ? facts.values.frameHeightPx : null,
            ],
          )
        : run(
            `insert into pilot.video_sessions
               (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title, notes, blob_path, file_name, file_size_bytes, mime_type, status,
                recording_session_id, capture_take_id, camera_view_id, camera_view, recorded_at, capture_source, created_at, updated_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'quarantined',
                     $11, $12, $13, $14, $15, $16, now(), now())`,
            rowValues,
          );
    const insertWithFacts = async (run: RunInsert) => {
      // Each failed try sets aside at least one fact, so this ends by the fourth try.
      let toTry = factsToSave(facts);
      for (;;) {
        try {
          await insertRow(toTry, run);
          for (const key of toTry) facts.status[key] = 'saved';
          break;
        } catch (factsError) {
          const failed = toTry.length > 0 ? factsThatFailed(factsError, toTry) : null;
          if (failed === null) throw factsError;
          for (const key of failed.keys) {
            facts.status[key] = 'not_saved';
            facts.reasons[key] = failed.reason;
          }
          toTry = toTry.filter((key) => !failed.keys.includes(key));
        }
      }
    };
    // Set just before the insert goes out: before it, a failure stored no row.
    let insertSent = false;
    try {
      if (captureTakeIdForRow && recordingSessionId) {
        /*
         * THE TAKE IS CHECKED AGAIN AS THE ROW GOES IN (WRONGREC-1 PR c,
         * 11E-F6). The check above ran before the bytes went to storage, which
         * can take minutes on gym wifi; a take closed meanwhile (Next take or
         * Finish on any phone) must not get this file, or it inherits the
         * previous pair's boxers and adults-only mark. The session row is
         * locked FOR SHARE first, the order advanceTake and
         * closeRecordingSession lock in (session, then take), so either they
         * wait for this insert or this sees their close. Each insert try runs
         * under a savepoint, so a fact the database refuses is set aside and
         * the next try runs as before.
         */
        await withTransaction(async (client) => {
          await client.query(
            `select 1 from pilot.recording_sessions
              where organization_id = $1 and recording_session_id = $2
              for share`,
            [principal.organizationId, recordingSessionId],
          );
          const takeNow = await client.query<{ state: string }>(
            'select state from pilot.capture_takes where organization_id = $1 and capture_take_id = $2',
            [principal.organizationId, captureTakeIdForRow],
          );
          if (takeNow.rows[0]?.state !== 'open') throw new ConflictError(TAKE_CLOSED_WORDS);
          await insertWithFacts(async (text, params) => {
            await client.query('savepoint upload_row');
            try {
              insertSent = true;
              await client.query(text, params);
            } catch (rowError) {
              await client.query('rollback to savepoint upload_row');
              throw rowError;
            }
            await client.query('release savepoint upload_row');
          });
        });
      } else {
        // A connection is held before the flag is set: a pool that cannot connect sent nothing.
        await withPoolClient((client) => insertWithFacts(async (text, params) => {
          insertSent = true;
          await client.query(text, params);
        }));
      }
    } catch (insertError) {
      /*
       * WHAT THE DATABASE HOLDS DECIDES. A row with this request's own file
       * means the insert landed and its answer was lost: saved, the same
       * answer as a repeat. A row with another file is a send of the same id
       * that won: this request removes only its own file and answers as a
       * repeat. Otherwise the first error stands. This request's own path is
       * on no row, whatever the lookup says, when the insert was never sent,
       * or the take was found closed, or the database refused the statement
       * (a SQLSTATE: no class starts with E, as socket codes like EPIPE do;
       * classes 08, 57 and XX are a lost connection or a crash, not a
       * refusal). Then the file is removed. An insert sent and then cut off
       * may still be committing, so its file is kept.
       */
      const code = insertError && typeof insertError === 'object' ? (insertError as { code?: unknown }).code : undefined;
      const failedForSure = !insertSent
        || insertError instanceof ConflictError
        || (typeof code === 'string' && /^[0-9A-DF-Z][0-9A-Z]{4}$/.test(code) && !/^(08|57|XX)/.test(code));
      let stored: { row: StoredVideo; factColumns: boolean } | null | undefined;
      try {
        stored = await readStoredVideo(videoSessionId);
      } catch {
        stored = undefined;
      }
      if (!stored) {
        if (failedForSure) await deletePilotVideoFile(blobPath).catch(() => undefined);
        throw insertError;
      }
      if (stored.row.blob_path !== blobPath) await deletePilotVideoFile(blobPath).catch(() => undefined);
      return answerStored(stored, videoSessionId, thisSend, facts);
    }

    /*
     * THE ROW IS IN, SO THE FOOTAGE IS SAVED (FILMCAP-1, 11E-F2). Neither of the
     * two writes below may turn that into a failure: the phone would send the
     * same footage again. Each failure is logged by its step and error code
     * only, and the answer stays 202.
     */
    const logNotWritten = (step: string, error: unknown) => {
      const raw = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
      // A SQLSTATE only (as db.ts sanitizedSqlState): a driver can put any text in `code`.
      const code = typeof raw === 'string' && /^[0-9A-Z]{5}$/.test(raw) ? raw : null;
      console.error('video upload saved; a record of it was not written', { step, code });
    };
    /*
     * BOUNDED: a write that hangs (a full pool waits for a connection without
     * end) would hold the 202 until the phone gives up and sends the footage
     * again. After the deadline the answer goes; the write may still finish.
     */
    const RECORD_WRITE_DEADLINE_MS = 5_000;
    const bounded = async (step: string, write: Promise<void>) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), RECORD_WRITE_DEADLINE_MS);
      });
      try {
        const outcome = await Promise.race([write.then(() => 'written' as const), deadline]);
        if (outcome === 'timeout') console.error('video upload saved; a record of it was not written', { step, code: 'timeout' });
      } catch (error) {
        logNotWritten(step, error);
      } finally {
        clearTimeout(timer);
      }
    };

    await bounded('shadow_event', emitShadowEvent({
      organizationId: principal.organizationId,
      eventName: 'video.uploaded',
      entityType: 'video_session',
      entityId: videoSessionId,
      actorAccountId: principal.accountId,
      actorRole: principal.role,
      payload: {
        title,
        // Absent for teaching media. An event stream carrying the athlete
        // would reintroduce the identity this slice just removed, in the one
        // place nobody thinks to look.
        athlete_id: captureTakeIdForRow ? null : athleteId,
        file_name: uploadDescriptor.safeOriginalName,
        file_size_bytes: file.size,
        status: 'quarantined',
      },
    }));

    await bounded('telemetry', writeShadowTelemetryEvent({
      organizationId: principal.organizationId,
      metricName: 'video.uploaded',
      actorAccountId: principal.accountId,
      actorRole: principal.role,
      dimensions: {
        mime_type: uploadDescriptor.contentType,
        video_session_id: videoSessionId,
        status: 'quarantined',
      },
    }));

    // Say whether anything will actually review it. Until #49 the answer was
    // "no" in every environment -- nothing in the platform could move a video
    // off 'quarantined' -- while this response still reported it as accepted
    // for security review. The scan sweep is the reviewer now, but it is off
    // unless a gate is configured, so the uploader is told which case they are
    // in rather than being left to infer it from a video that never appears.
    const scanConfigured = isVideoScanConfigured(resolveVideoScanConfig());

    return NextResponse.json(
      {
        video_session_id: videoSessionId,
        title,
        status: 'quarantined',
        accepted_for_security_review: true,
        scan_pending: scanConfigured,
        file_marks: { ...facts.status, ...(Object.keys(facts.reasons).length > 0 ? { not_saved_reasons: facts.reasons } : {}) },
        message: scanConfigured
          ? 'Uploaded. The video stays quarantined until an automated scan clears it.'
          : 'Uploaded. No video scanner is configured in this environment, so this video will stay quarantined until an administrator enables one.',
      },
      { status: 202 },
    );
  } catch (error) {
    if (error instanceof ShadowRateLimitExceeded) {
      return NextResponse.json(
        { error: shadowRateLimitMessage(error.retryAfterSeconds, 'video upload') },
        { status: 429, headers: { 'Retry-After': String(error.retryAfterSeconds) } },
      );
    }
    return jsonError(error);
  }
}
