"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { useCameraRecorder } from '@/components/useCameraRecorder';
import { apiBase } from '@/lib/apiBase';
import { chosenFileIds, isUploadNotKnown, postUpload } from '@/lib/uploadId';
import { CAPTURE_MAX_BLOB_BYTES } from '@/lib/capturePolicy';
import { formatGymDateTime } from '@/lib/gymTime';
import ClusterNav from '@/components/ClusterNav';
import { formatMediaOffset } from '@/src/lib/clipTime';
import { readVideoFrameSize } from '@/src/lib/videoFrameSize';
import {
  CAMERA_ANGLES,
  CAMERA_ANGLE_WORDS as ANGLE_WORDS,
  CAMERA_HEIGHTS,
  cameraViewWords,
  isCameraAngle,
  isCameraHeight,
  type CameraAngle,
  type CameraHeight,
} from '@/src/server/pilot/teachShadow/cameraFacts';
import { Laid, Pulled, useBench } from '../bench';
import s from '../TapeBench.module.css';
import t from './CameraBench.module.css';
import TakeMarksPanel, { type TakeMarksWire } from './TakeMarksPanel';
import { useUnderTheBar } from '@/components/useUnderTheBar';
import { useInSight, useStayed } from './useWordInSight';

/*
 * TEACH SHADOW: the capture surface.
 *
 * ITS OWN DOCUMENT, NOT A MODAL, and that is forced by the platform rather
 * than chosen for layout. Permissions-Policy is a per-response header, so a
 * page served with camera=() can never open a camera however its buttons are
 * written. next.config.ts grants camera=(self) to this route and to the Film
 * Study recorder, and to nothing else. Moving this UI onto another page would
 * silently break it.
 *
 * WHAT IT IS FOR: several coaches, each on their own phone, filming the same
 * punch from different positions. They coordinate out loud, as they already
 * would. The platform's job is only to remember that the separate files are
 * views of one attempt.
 *
 * WHY IT IS NOT UNDER /coach/. It used to be, at /coach/video-analysis/
 * capture, which put machine teaching inside Film Study's route hierarchy and
 * made one journey look like two halves of another. The owner's ruling is that
 * the two never mix: what is recorded here becomes evidence for teaching the
 * recognizer and CANNOT be moved into Film Study, and what is recorded in Film
 * Study cannot be moved here. There is no promotion path in either direction,
 * which is exactly why the destination is stated above the controls -- the
 * decision has to be made before the bytes exist, not regretted afterwards.
 */

/*
 * THE CONTEXTS CAPTURE ACCEPTS (captureSessions.ts, CAPTURE_TRAINING_CONTEXTS),
 * and the server refuses any other independently rather than trusting this
 * list. Mitts and sparring are open (OD-2026-11-21-004, TS-Q1 A); each person
 * is labelled later on their own events. 'other' is not offered: it says
 * nothing about what is in frame.
 */
const TRAINING_CONTEXTS: Array<{ value: string; label: string }> = [
  { value: 'shadowboxing', label: 'Shadowboxing' },
  { value: 'heavy_bag', label: 'Heavy bag' },
  { value: 'mitts', label: 'Mitts' },
  { value: 'sparring', label: 'Sparring' },
];

interface TakeFile {
  videoSessionId: string;
  cameraView: string | null;
  uploadedByAccountId: string;
  status: string;
  // How the file was filmed: present only when the payload has marks (PR 1c).
  cameraAngle?: string | null;
  cameraHeight?: string | null;
  frameWidthPx?: number | null;
  frameHeightPx?: number | null;
  syncCueMs?: number | null;
}

interface CurrentTake {
  capture_take_id: string;
  take_number: number;
  state: string;
  files: TakeFile[];
  marks?: TakeMarksWire;
}

interface SessionState {
  recording_session_id: string;
  join_code: string;
  training_context: string;
  state: string;
  created_at?: string;
  marks_available?: boolean;
  // Only on the reload lookup (?mine=1): true when another coach started the
  // session and this coach joined it by code (VIDSTATE-1).
  joined?: boolean;
  current_take: CurrentTake | null;
}

/**
 * Everything about a recording that is settled when RECORD is pressed.
 *
 * Not just the take. cameraView is here for the same reason: a coach who
 * repositions the phone mid-rep and retypes the field, or types ahead for the
 * next angle, would otherwise have this recording filed under the viewpoint
 * that was in the box when they pressed STOP. The description belongs to the
 * footage that was actually shot.
 */
interface TakeContext {
  captureTakeId: string;
  cameraView: string;
  /* With marks (lane PUNCH-1, PR 2a): the angle and height from the fixed
     lists replace the typed view, settled at RECORD for the same reason. */
  marksOn: boolean;
  cameraAngle: CameraAngle | '';
  cameraHeight: CameraHeight | '';
}

/*
 * THE FIXED LISTS, IN WORDS. The angles' words are in cameraFacts.ts (Q1 A),
 * shared with the lists that show a file's angle; the heights are PR 1a's.
 * The angle is where the camera is as seen from Fighter 1. Not known is left
 * unpicked, never a list value.
 */
const HEIGHT_WORDS: Record<CameraHeight, string> = {
  floor: 'Floor',
  waist: 'Waist',
  chest: 'Chest',
  head: 'Head',
  above_head: 'Above head',
};

/*
 * One line per fact for a file on this take, each a word and a glyph (✓ set,
 * ○ not set), never colour alone and never a blank or a 0. An older file
 * keeps its typed view. "Angle not saved" is this phone's own upload that the
 * server answered not_saved for; the payload cannot say that for another
 * phone's file, which then reads "Angle not picked".
 */
interface FactLine {
  glyph: '✓' | '○';
  words: string;
}

function fileFactLines(file: TakeFile, angleNotSaved: boolean): FactLine[] {
  const set = (words: string): FactLine => ({ glyph: '✓', words });
  const unset = (words: string): FactLine => ({ glyph: '○', words });
  const view = cameraViewWords(file.cameraAngle, file.cameraView);
  const angle = view ? set(view) : angleNotSaved ? unset('Angle not saved') : unset('Angle not picked');
  const height = isCameraHeight(file.cameraHeight)
    ? set(`Height: ${HEIGHT_WORDS[file.cameraHeight]}`)
    : unset('Height: Not recorded');
  const frame =
    typeof file.frameWidthPx === 'number' && typeof file.frameHeightPx === 'number'
      ? set(`Frame: ${file.frameWidthPx} × ${file.frameHeightPx}`)
      : unset('Frame: Not recorded');
  const cue =
    typeof file.syncCueMs === 'number'
      ? set(`Sync cue: ${formatMediaOffset(file.syncCueMs)}`)
      : unset('Sync cue: Not marked');
  return [angle, height, frame, cue];
}

/*
 * What a coach reads for an angle's status. The raw word is the scan's state,
 * not a verdict: every upload is 'quarantined' until the scan finishes, so
 * printing it told a coach their own footage had been put in quarantine.
 */
function angleStatusLabel(status: string): string {
  if (status === 'quarantined') return 'Uploaded, being checked';
  if (status === 'ready') return 'Ready';
  return status;
}

// How long the reload lookup may take before the page stops waiting for it.
const RESUME_LOOKUP_MS = 6000;

interface UploadAnswer {
  error?: string;
  video_session_id?: string;
  file_marks?: { camera_angle?: string };
}

/*
 * HOW THE FILE WAS FILMED, ADDED TO ITS UPLOAD. Without marks this is today's
 * typed view and nothing else. With marks: the picked angle and height, and
 * the frame size read from the file itself (videoFrameSize.ts); a size that
 * cannot be read is left out, never sent as 0. None of these can stop the
 * upload: the server saves the file without any fact it cannot keep (PR 1c).
 */
async function appendHowFilmed(form: FormData, file: Blob, context: TakeContext): Promise<void> {
  if (!context.marksOn) {
    if (context.cameraView) form.append('camera_view', context.cameraView);
    return;
  }
  if (context.cameraAngle) form.append('camera_angle', context.cameraAngle);
  if (context.cameraHeight) form.append('camera_height', context.cameraHeight);
  const size = await readVideoFrameSize(file);
  if (size) {
    form.append('frame_width_px', String(size.widthPx));
    form.append('frame_height_px', String(size.heightPx));
  }
}

export default function TeachShadowCapturePage() {
  const { newLook, lay } = useBench('teachShadow');
  const [bench, setBench] = useState<HTMLDivElement | null>(null);
  useUnderTheBar(newLook ? bench : null);
  const [session, setSession] = useState<SessionState | null>(null);
  const [trainingContext, setTrainingContext] = useState('shadowboxing');
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [cameraView, setCameraView] = useState('');
  const [cameraAngle, setCameraAngle] = useState<CameraAngle | ''>('');
  const [cameraHeight, setCameraHeight] = useState<CameraHeight | ''>('');
  /* The marks this page last saw on the take before this one, for "Same as
     last take" (Q2 A). Page memory only: nothing is copied by itself. */
  const [lastTakeMarks, setLastTakeMarks] = useState<TakeMarksWire | null>(null);
  const seenTakeRef = useRef<{ sessionId: string; takeId: string; marks: TakeMarksWire | null } | null>(null);
  /* Counts this page's saved marks. A re-read that began before the latest
     save may carry the marks from before it, so it keeps the saved ones. */
  const marksSavesRef = useRef(0);
  /* The session this page has seen marks on. A later re-read that comes back
     without them (a failed marks read) leaves the angle and height pickers up,
     so a picked angle is still sent rather than silently dropped. */
  const [marksSeenFor, setMarksSeenFor] = useState<string | null>(null);
  /* This phone's uploads whose angle the server answered not_saved. */
  const [angleNotSaved, setAngleNotSaved] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  /*
   * A CHOSEN FILE CAN BE 45 MB ON GYM WIFI. Without this the only sign
   * anything is happening is every control greying out at once, which reads as
   * the page having broken rather than as an upload in flight -- and a coach
   * who concludes that presses the button again.
   */
  const [attaching, setAttaching] = useState(false);
  /* Whether the last re-read of this take failed. Its list is then stale,
     and an empty stale list must not say nothing was recorded: the angle
     just uploaded may be the one it is missing. */
  const [anglesUnreadable, setAnglesUnreadable] = useState(false);
  /* True until the look for this coach's own open session has answered. The
     start and join buttons wait for it: pressing Start before a session that
     is already open has come back would open a second one and split the
     punch's angles across two takes. */
  const [resuming, setResuming] = useState(true);
  /* Set when the session on screen was picked up by the reload lookup rather
     than started or joined here. An abandoned session stays open, so the one
     found may not be the one the coach meant; the notice says which it is. */
  const [resumedFrom, setResumedFrom] = useState<string | null>(null);
  // The picked-up session was one this coach joined, not started: Finish then
  // ends another coach's filming, so the notice does not suggest it.
  const [resumedJoined, setResumedJoined] = useState(false);
  /* The session on screen is one this coach JOINED (by code here, or picked
     up as joined on a reload), not one they started. Only then is "Leave on
     this phone" offered (VIDLIST-1 PR b, 31C-F1; OVERWATCH Q1 A): the coach
     who started it is put back by having started it, so Finish is their way
     off. Kept apart from resumedJoined, which is about the notice only. Set
     wherever a session is put on screen (Start, Join, the reload lookup);
     with no session on screen it is not read. */
  const [sessionJoined, setSessionJoined] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  /* The held panel, focused when a button waits on it so its three ways out are in view (FILMCAP-1). */
  const heldPanelRef = useRef<HTMLDivElement | null>(null);
  // Focus without the browser's jump, then bring the panel into view (OVERWATCH GO item 4).
  const showHeldPanel = () => {
    const panel = heldPanelRef.current;
    if (!panel) return;
    panel.focus({ preventScroll: true });
    panel.scrollIntoView?.({ block: 'nearest' });
  };
  /* "Next take" answered with a take another press had already opened (FILMCAP-1, 11E-F5). */
  // Keyed to the take it was about: a later take on screen (a refresh, another press) is not what it said.
  const [movedOnNotice, setMovedOnNotice] = useState<string | null>(null);
  /* The take "Add an angle from a file" was pressed on. The file goes to it,
     never to whichever take is current when the picker returns (WRONGREC-1
     PR c, 11E-F9): a take that closed meanwhile is refused by the server. */
  const pickerTakeRef = useRef<string | null>(null);
  // Ids of files chosen on this page, in its memory only (OVERWATCH, PR b point 3).
  const [idForChosen] = useState(chosenFileIds);
  /* Bumped each time this page puts a session on screen or takes it off
     (start, join, resume, Next take, Finish). A re-read begun before then
     answers about a session or take no longer shown, and is dropped
     (WRONGREC-1 PR c, 11E-F4 / 17G-F7). */
  const sessionTicketRef = useRef(0);
  /* Re-reads in the order they were sent. A change made on another phone
     moves no ticket here, so an older poll answering after a newer one would
     put the old take (or an open session finished elsewhere) back: it is
     dropped instead. */
  const readsSentRef = useRef(0);
  const readAppliedRef = useRef(0);
  const showSession = useCallback((next: SessionState | null) => {
    sessionTicketRef.current += 1;
    setSession(next);
    // Nothing said about the session before belongs to this one.
    setResumedFrom(null);
    setResumedJoined(false);
    setAnglesUnreadable(false);
    setMovedOnNotice(null);
  }, []);

  /* Never throws. A re-read that fails after an upload used to surface as
     the UPLOAD failing ("could not be added"), for a file the server had. */
  const refresh = useCallback(async (recordingSessionId: string) => {
    const savesAtStart = marksSavesRef.current;
    const ticketAtStart = sessionTicketRef.current;
    readsSentRef.current += 1;
    const readNumber = readsSentRef.current;
    const stillShown = () => sessionTicketRef.current === ticketAtStart && readNumber > readAppliedRef.current;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/video/capture-session?recording_session_id=${encodeURIComponent(recordingSessionId)}`,
        { credentials: 'include' },
      );
      const payload = (await response.json().catch(() => ({}))) as { session?: SessionState; error?: string };
      if (!response.ok) throw new Error(payload.error || 'Unable to read the recording session.');
      if (!stillShown()) return;
      readAppliedRef.current = readNumber;
      const next = payload.session;
      if (next) {
        setSession((current) => {
          // Only the session on screen is refreshed: a Finish since leaves it off.
          if (!current || current.recording_session_id !== next.recording_session_id) return current;
          const sameTake =
            current?.current_take && next.current_take?.capture_take_id === current.current_take.capture_take_id;
          return marksSavesRef.current !== savesAtStart && sameTake && current.current_take?.marks
            ? { ...next, current_take: { ...next.current_take!, marks: current.current_take.marks } }
            : next;
        });
      }
      setAnglesUnreadable(false);
    } catch {
      if (stillShown()) setAnglesUnreadable(true);
    }
  }, []);

  /*
   * THE TEACH SHADOW UPLOAD ALWAYS CARRIES A TAKE. That is the whole
   * difference from the Film Study recorder, which sends none: a take is what
   * groups the angles of one attempt and what makes this footage part of the
   * recognition corpus at all. Sharing the camera machinery with Film Study is
   * fine; sharing this would erase the separation.
   */
  const recorder = useCameraRecorder<TakeContext>({
    unsupportedFormatMessage:
      'This browser cannot record a format the platform accepts. Use "Add an angle from a file" to attach one to this take instead.',
    onRecorded: async (file, { recordedAt, context, uploadId }) => {
      const form = new FormData();
      form.append('file', file);
      form.append('capture_take_id', context.captureTakeId);
      form.append('capture_source', 'in_app_recording');
      await appendHowFilmed(form, file, context);
      form.append('recorded_at', recordedAt);
      // One id per recording, sent with every try: it is stored once (FILMCAP-1 PR b).
      if (uploadId) form.append('video_session_id', uploadId);

      // A 2xx is done; a 4xx is a refusal; a lost answer is "not known".
      const payload = await postUpload<UploadAnswer>(`${apiBase()}/api/pilot/video/upload`, form, 'The recording could not be uploaded.');
      noteAngleNotSaved(payload);

      if (session) await refresh(session.recording_session_id);
    },
    // A failed upload keeps the footage on this phone; see the held panel.
    keepFailedRecording: true,
  });

  // Destructured rather than read through `recorder.` at each use: the hook
  // hands back a ref among its values, and the lint rule reads a member
  // access on that object as touching a ref during render.
  const {
    phase, errorMessage, setErrorMessage, videoRef, recordedBytes, stoppedAtLimit, stop,
    held, retryHeld, saveHeld, discardHeld, heldSavedToPhone,
  } = recorder;

  /*
   * WHY "LEAVE ON THIS PHONE" WAITS. Leaving loses no recorded clip: an
   * uploaded clip is already on the server under its take. A clip still being
   * recorded or uploaded, or one kept on this page after a failed upload, is
   * not, so Leave waits and says why.
   */
  const leaveWaitReason =
    phase === 'starting' || phase === 'recording'
      ? 'Stop recording before you leave this session.'
      : phase === 'uploading' || attaching
        ? 'A clip is still uploading. You can leave when it has finished.'
        : held
          ? 'A recording on this page has not uploaded. Try again, save it to this phone, or discard it before you leave.'
          : null;

  /*
   * A RELOAD GOES BACK INTO THE COACH'S OWN OPEN SESSION. The session lived in
   * page memory only, so a phone that slept or reloaded landed on "Start a
   * session" with no way to see its join code again, and starting a new one
   * split a punch's angles across two takes. The server answers with this
   * coach's most recent open session, or none.
   */
  useEffect(() => {
    /*
     * BOUNDED. On gym wifi this request can hang, and Start and Join wait on it,
     * so without a bound a coach could be unable to record at all. When the
     * bound passes the lookup is given up on: the controls come back, the page
     * says it could not check, and `gaveUp` makes any late answer count for
     * nothing -- a reply must never replace a session the coach has since
     * started or joined.
     */
    let gaveUp = false;
    const controller = new AbortController();
    const giveUp = () => {
      if (gaveUp) return;
      gaveUp = true;
      controller.abort();
      setErrorMessage('Could not check whether you already have a session open. If you do, starting a new one will split your angles from it.');
      setResuming(false);
    };
    const timer = setTimeout(giveUp, RESUME_LOOKUP_MS);
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/video/capture-session?mine=1`, {
          credentials: 'include',
          signal: controller.signal,
        });
        const payload = (await response.json().catch(() => ({}))) as { session?: SessionState | null };
        if (!response.ok) throw new Error('lookup refused');
        if (gaveUp) return;
        clearTimeout(timer);
        gaveUp = true;
        if (payload.session) {
          showSession(payload.session);
          setResumedFrom(payload.session.created_at ?? 'earlier');
          setResumedJoined(payload.session.joined === true);
          setSessionJoined(payload.session.joined === true);
        }
        setResuming(false);
      } catch {
        clearTimeout(timer);
        giveUp();
      }
    })();
    return () => {
      gaveUp = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [setErrorMessage, showSession]);

  /*
   * NO ROSTER IS READ HERE, and that absence is the point of the slice.
   * Who is being filmed was settled at clearance, before this document
   * existed, and the server resolves it from the capture session. A picker on
   * this screen would put the name back on the one surface that must not
   * carry it -- and the upload route now REFUSES a take-backed upload that
   * names an athlete, so it could not work anyway.
   */

  async function post(body: unknown): Promise<Record<string, unknown>> {
    const response = await fetch(`${apiBase()}/api/pilot/video/capture-session`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) throw new Error(payload.error || 'That did not work.');
    return payload as Record<string, unknown>;
  }

  /*
   * Polled while a session is open so each device sees the other angles
   * arriving against the current attempt. Polling rather than a live channel:
   * this is a handful of coaches for a few minutes, and the honest measure of
   * whether the grouping worked is what the server says, not what this tab
   * believes it uploaded.
   */
  useEffect(() => {
    if (!session || session.state !== 'open') return;
    const id = setInterval(() => {
      void refresh(session.recording_session_id).catch(() => {});
    }, 5000);
    return () => clearInterval(id);
  }, [session, refresh]);

  /* The take's marks as this page last saw them, kept when the take changes
     so "Same as last take" can offer them on the next one. */
  const sessionId = session?.recording_session_id ?? null;
  const takeId = session?.current_take?.capture_take_id ?? null;
  /* The take on screen right now, for a late answer from a marks save: the
     closure it was sent from may belong to a take Finish has since taken off
     (TSCAP-1, 21A-F3). */
  const shownTakeIdRef = useRef<string | null>(null);
  // Layout effect: set at commit, before any later reply can run.
  useLayoutEffect(() => {
    shownTakeIdRef.current = takeId;
  }, [takeId]);
  const takeMarks = session?.current_take?.marks ?? null;
  useEffect(() => {
    if (takeId === null || sessionId === null) return;
    const seen = seenTakeRef.current;
    // Another session's take is not "the last take": nothing is offered across sessions.
    if (seen && seen.takeId !== takeId) setLastTakeMarks(seen.sessionId === sessionId ? seen.marks : null);
    seenTakeRef.current = { sessionId, takeId, marks: takeMarks };
  }, [sessionId, takeId, takeMarks]);

  function noteAngleNotSaved(payload: UploadAnswer) {
    const videoSessionId = payload.video_session_id;
    if (typeof videoSessionId !== 'string' || payload.file_marks?.camera_angle !== 'not_saved') return;
    setAngleNotSaved((current) => new Set(current).add(videoSessionId));
  }

  function contextFor(captureTakeId: string): TakeContext {
    return {
      captureTakeId,
      cameraView: cameraView.trim(),
      marksOn,
      cameraAngle,
      cameraHeight,
    };
  }

  async function guarded(work: () => Promise<void>) {
    setBusy(true);
    setErrorMessage('');
    try {
      await work();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  }

  /*
   * "LEAVE ON THIS PHONE" (VIDLIST-1 PR b; REVIEW-3P 31C-F1). Takes this phone
   * off a session it joined; the session stays open for every other phone.
   * The server forgets this coach's join, so a reload does not put them back.
   *
   * A REFUSAL is shown in the server's words and the session stays on screen.
   * A LOST ANSWER (no response, or one with no words: the network, a gateway)
   * says nothing about whether the join was forgotten, so the page does not
   * say it left: it asks the server which session this coach is in now and
   * shows that (OVERWATCH condition 3). Leave is safe to press again.
   */
  async function leaveOnThisPhone(recordingSessionId: string) {
    setBusy(true);
    setErrorMessage('');
    try {
      await leaveAndCheck(recordingSessionId);
    } finally {
      setBusy(false);
    }
  }

  async function leaveAndCheck(recordingSessionId: string) {
    let refused = '';
    let lost = false;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/video/capture-session`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'leave', recording_session_id: recordingSessionId }),
      });
      const payload = (await response.json().catch(() => null)) as { left?: boolean; error?: string } | null;
      if (response.ok && payload?.left === true) {
        showSession(null);
        return;
      }
      if (payload?.error) refused = payload.error;
      else lost = true;
    } catch {
      lost = true;
    }
    try {
      if (refused) {
        setErrorMessage(refused);
        return;
      }
      if (!lost) return;
      const response = await fetch(`${apiBase()}/api/pilot/video/capture-session?mine=1`, { credentials: 'include' });
      const payload = (await response.json().catch(() => null)) as { session?: SessionState | null } | null;
      if (!response.ok || !payload || payload.session === undefined) throw new Error('unread');
      if (payload.session && payload.session.recording_session_id === recordingSessionId) {
        setErrorMessage('Leaving did not go through. This phone is still in the session.');
        return;
      }
      // The read names only the coach's NEWEST open session. Another one there
      // says nothing about this one, whose join may still be on file: unknown,
      // so the session stays and Leave can be pressed again.
      if (payload.session) throw new Error('unknown');
      showSession(null);
    } catch {
      setErrorMessage('Could not check whether this phone left the session. Press Leave on this phone again.');
    }
  }

  function record() {
    const currentTake = session?.current_take;
    if (!currentTake) {
      setErrorMessage('Start or join a recording session first.');
      return;
    }
    void recorder.start(contextFor(currentTake.capture_take_id));
  }

  /*
   * An angle that was shot outside this page. It carries the SAME take, so it
   * groups with the recorded angles -- and it declares capture_source
   * 'file_upload', because calling a file this app never recorded an
   * in-app recording would be a false provenance claim.
   */
  async function uploadExistingFile(chosen: File, captureTakeId: string) {
    setErrorMessage('');
    setAttaching(true);
    setBusy(true);
    // The same file for the same take keeps its id, so choosing it again is stored once.
    const uploadId = idForChosen(chosen, captureTakeId);
    try {
      const form = new FormData();
      form.append('file', chosen);
      form.append('capture_take_id', captureTakeId);
      form.append('capture_source', 'file_upload');
      await appendHowFilmed(form, chosen, contextFor(captureTakeId));
      if (uploadId) form.append('video_session_id', uploadId);

      const payload = await postUpload<UploadAnswer>(`${apiBase()}/api/pilot/video/upload`, form, 'That file could not be added to this take.');
      noteAngleNotSaved(payload);
      if (session) await refresh(session.recording_session_id);
    } catch (error) {
      // A chosen file has no held panel: its only next step is choosing it again.
      const again = isUploadNotKnown(error) && uploadId ? ' Choose the same file again for this same take: it is never stored twice.' : '';
      setErrorMessage((error instanceof Error ? error.message : 'That file could not be added to this take.') + again);
    } finally {
      setAttaching(false);
      setBusy(false);
    }
  }

  const stayed = useStayed();
  const wrongRef = useInSight<HTMLDivElement>(newLook && errorMessage, stayed);
  // The plate that says it is recording stands over Stop, and pushes it down as the recording begins.
  const stopRef = useInSight<HTMLButtonElement>(newLook && phase === 'recording', stayed);
  const take = session?.current_take ?? null;
  /*
   * NEXT TAKE AND FINISH WAIT FOR A HELD FILE OF THE OPEN TAKE (FILMCAP-1,
   * 11E-F6): either one closes the take, and the server then rightly refuses
   * the file. A file for a take already closed locks nothing, and neither does
   * one the person has pressed Save to this phone for. Another phone can still
   * move on; the held panel says what that means.
   */
  const heldTakeClosed = held !== null && (!take || take.capture_take_id !== held.context.captureTakeId);
  /* A lost answer for a file with an id: it may have landed before its take
     closed, and a repeat of one that landed is saved, not refused (PR b). */
  const heldMayHaveArrived = held !== null && held.notKnown && held.uploadId !== null;
  const heldLocksTake = held !== null && take !== null && held.context.captureTakeId === take.capture_take_id && !heldSavedToPhone;
  const marksNow = session?.marks_available === true && Boolean(take?.marks);
  if (marksNow && sessionId !== null && marksSeenFor !== sessionId) setMarksSeenFor(sessionId);
  const marksOn = marksNow || (sessionId !== null && marksSeenFor === sessionId);
  const megabytes = (recordedBytes / (1024 * 1024)).toFixed(1);
  const limitMb = Math.round(CAPTURE_MAX_BLOB_BYTES / (1024 * 1024));

  /* What went wrong, and what is kept on this page. On the bench both stand under the camera's own buttons while a session
     is open, where the press was made, and not at the head of the page; with no session, where they always were. */
  const wrong = errorMessage ? (
    <div {...lay('mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]', s.alarms)}>
      <div ref={wrongRef} role="alert" className="alert alert--warning">
        <span className="alert-icon" aria-hidden="true">▲</span>
        <div className="alert-body">
          <p className="alert-title">Attention</p>
          <p className="alert-msg">{errorMessage}</p>
        </div>
      </div>
    </div>
  ) : null;
  const kept = held ? (
    <div
      ref={heldPanelRef}
      tabIndex={-1}
      data-testid="held-panel"
      {...lay('mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]', t.held, true)}
    >
      <p role="status" className="t-body" data-testid="held-recording">
        {/* A lost answer is not "did not upload": it may have arrived (GO 13). */}
        {held.notKnown
          ? (held.uploadId
            ? 'It is not known whether this recording arrived. Try again: it is never stored twice. '
            : 'It is not known whether this recording arrived. ')
          : 'A recording did not upload. '}
        It is being kept on this page ({(held.file.size / (1024 * 1024)).toFixed(1)} MB
        {held.context.marksOn
          ? held.context.cameraAngle ? `, ${ANGLE_WORDS[held.context.cameraAngle]}` : ''
          : held.context.cameraView ? `, ${held.context.cameraView}` : ''}) and nothing has been thrown away.{' '}
        {heldSavedToPhone
          ? 'Save to this phone was pressed. Check that the copy is on your phone before you discard it here or close this page. When the recording is in the app, delete the copy on this phone.'
          : 'It is not saved to your phone yet: use Save to this phone, and do not close or reload this page until you have.'}
      </p>
      {heldTakeClosed ? (
        <p role="status" className="t-body mt-[var(--s2)]" data-testid="held-take-closed">
          {heldMayHaveArrived
            ? 'The take it was recorded for has since been closed. If it arrived before that, Try again says so; if it did not, it will be refused. Save it to this phone to keep it.'
            : 'The take it was recorded for has since been closed, so it will be refused. Save it to this phone to keep it.'}
        </p>
      ) : null}
      <div {...lay('mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]', t.presses)}>
        <button
          type="button"
          className="btn"
          disabled={phase !== 'idle' || (heldTakeClosed && !heldMayHaveArrived)}
          onClick={() => void retryHeld()}
        >
          {phase === 'uploading' ? 'Uploading…' : 'Try again'}
        </button>
        <button type="button" className="btn btn--ghost" onClick={saveHeld}>Save to this phone</button>
        <button
          type="button"
          className="btn btn--ghost"
          disabled={phase !== 'idle'}
          onClick={() => {
            if (window.confirm(heldSavedToPhone
              ? 'Discard this recording? Check first that the copy is on this phone.'
              : held.notKnown
                ? 'Discard this recording? It is not known whether it arrived, and it is not saved on this phone.'
                : 'Discard this recording? It is not saved anywhere else.')) discardHeld();
          }}
        >
          Discard recording
        </button>
      </div>
    </div>
  ) : null;

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      {/* No room modifier class here. Rooms were retired as a VISUAL concept
          by owner decision: buildingMap.ts still files this door under a room
          as structural metadata, but a screen is no longer required to paint
          it. Until 2026-10-02 legacyVisualVocabulary.test.ts capped that
          retired vocabulary by string occurrences anywhere in the file,
          comments included, which is why this note does not spell the class
          out; the cap is gone (OD-2026-10-02-004). */}
      <main className="min-h-screen">
        <div ref={setBench} {...lay('mx-auto w-full max-w-4xl px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]', `${s.room} ${t.filming}`)}>
          <header {...lay('mat-wood rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', s.bench)}>
            <Laid on={newLook}>
            <p {...lay('t-eyebrow text-[color:var(--brass-200)]', s.eyebrow)}>Teach Shadow</p>
            <Pulled on={newLook}>
            <h1 {...lay('t-gothic mt-[var(--s3)] text-[color:var(--bone-100)]', undefined)} style={{ fontSize: newLook ? 'clamp(28px, 8.4vw, 54px)' : 'var(--t-2xl)' }}>
              Capture Examples
            </h1>
            </Pulled>
            <ClusterNav cluster="teach-shadow" />
            </Laid>
            <p {...lay('t-body mt-[var(--s3)] max-w-3xl', undefined)}>
              Short teaching captures. Recording stops itself at {limitMb} MB, which is a deliberate margin under
              the upload limit rather than the limit itself, so a take is never lost to a refused upload. Several
              coaches can film the same punch from different positions: one starts a session, the others join it
              with the code, and every phone records its own angle.
            </p>
          </header>

          {/* WHERE THIS FOOTAGE GOES, SAID BEFORE ANY CONTROL APPEARS. There
              is no promotion path in either direction, so the choice has to be
              made before the bytes exist. The failure this prevents is a coach
              filming a genuinely useful teaching sequence on the wrong surface
              and only realising afterwards, when moving it is forbidden. */}
          {/* ON A MATERIAL GROUND, not bare on the page. `.t-body` resolves
              to a light ink (var(--bone-200)) meant for the dark panels the
              rest of this screen is built from; the sheet only darkens it
              under `.on-canvas` and `.mat-paper`. Standing alone on the page
              background it was cream on cream -- unreadable, on the one
              paragraph the owner made an acceptance requirement. */}
          <div {...lay('mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s4)]', t.note, true)}>
            <p role="note" className="t-body">
            For teaching Shadow. Media recorded here belongs to the recognition-teaching workflow, not Film Study.
            </p>
          </div>

          {/* ON A MATERIAL, not the bare wall: .alert--warning is only a
              tint with light type, so standing alone on the page ground it
              was unreadable (same fault #1108 fixed on Label Agreement). */}
          {newLook && session ? null : wrong}

          {/* OUTSIDE the session branch on purpose: the footage is kept
              whether or not the session is still open, and this is the only
              place it can be sent again, saved, or let go. On the bench it
              stands under the camera while a session is open, and here when
              none is. */}
          {newLook && session ? null : kept}

          {!session ? (
            <section {...lay('mt-[var(--s5)] flex flex-col gap-[var(--s5)]', t.ways)}>
              <div {...lay('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]', s.sheet, true)}>
                <h2 {...lay('t-eyebrow', s.name)}>Start a session</h2>
                {/* NOTHING STANDS IN FRONT OF THIS. Filming to teach the
                    recognizer is not gated: no consent, no clearance, no
                    participant, no page to pass through first. Choose what is
                    being filmed and record. */}
                <label {...lay('t-eyebrow mt-[var(--s3)] flex flex-col gap-[var(--s2)]', undefined)}>
                  What is being filmed
                  <select className="input" value={trainingContext} onChange={(e) => setTrainingContext(e.target.value)}>
                    {TRAINING_CONTEXTS.map((context) => (
                      <option key={context.value} value={context.value}>{context.label}</option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="btn mt-[var(--s4)]"
                  disabled={busy || resuming}
                  onClick={() => guarded(async () => {
                    const payload = await post({ action: 'create', training_context: trainingContext });
                    showSession(payload.session as SessionState);
                    setSessionJoined(false);
                  })}
                >
                  Start recording session
                </button>
              </div>

              <div {...lay('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]', s.sheet, true)}>
                <h2 {...lay('t-eyebrow', s.name)}>Join a session</h2>
                {/* The code says WHICH session, never that this device may
                    join it -- the server checks the signed-in coach and the
                    organization independently. */}
                <p className="t-body mt-[var(--s2)]">
                  Enter the code shown on the phone that started the session. You still need to be signed in.
                </p>
                <label {...lay('t-eyebrow mt-[var(--s3)] flex flex-col gap-[var(--s2)]', undefined)}>
                  Join code
                  <input
                    className="input"
                    value={joinCodeInput}
                    onChange={(e) => setJoinCodeInput(e.target.value)}
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </label>
                <button
                  type="button"
                  className="btn mt-[var(--s4)]"
                  disabled={busy || resuming || !joinCodeInput.trim()}
                  onClick={() => guarded(async () => {
                    const payload = await post({ action: 'join', join_code: joinCodeInput });
                    showSession(payload.session as SessionState);
                    // False when this coach started it (on another phone).
                    setSessionJoined((payload.session as SessionState).joined === true);
                  })}
                >
                  Join session
                </button>
              </div>
            </section>
          ) : (
            <section {...lay('mt-[var(--s5)] flex flex-col gap-[var(--s5)]', t.open)}>
              <div {...lay('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]', t.code, true)}>
                {resumedFrom && resumedJoined ? (
                  <p role="status" className="t-body mb-[var(--s3)]" data-testid="session-resumed">
                    Picked up the session you joined. Finish session ends it for every phone; Leave on this phone
                    takes only this phone off it.
                  </p>
                ) : resumedFrom ? (
                  <p role="status" className="t-body mb-[var(--s3)]" data-testid="session-resumed">
                    Picked up your open session
                    {formatGymDateTime(resumedFrom) ? `, started ${formatGymDateTime(resumedFrom)}` : ''}
                    . If this is not the one you meant, press Finish session.
                  </p>
                ) : null}
                {/* 17G-F8 (OVERWATCH Q2 A): only a re-read puts a closed
                    session here, since this phone's own Finish takes it off. */}
                {session.state !== 'open' ? (
                  <p role="status" className="t-body mb-[var(--s3)]" data-testid="session-finished-elsewhere">
                    This session was finished on another phone. Press Finish session to leave it.
                  </p>
                ) : null}
                <p {...lay('t-eyebrow', undefined)}>Join code</p>
                <p {...lay('t-gothic text-[color:var(--bone-100)]', t.letters)} style={newLook ? undefined : { fontSize: 'var(--t-2xl)', letterSpacing: '0.18em' }}>
                  {session.join_code}
                </p>
                <p className="t-body mt-[var(--s2)]">
                  Take {take?.take_number ?? '—'} · {session.training_context.replace('_', ' ')}
                </p>
              </div>

              {marksOn && take?.marks ? (
                <Laid on={newLook} className={t.who}>
                <TakeMarksPanel
                  key={take.capture_take_id}
                  captureTakeId={take.capture_take_id}
                  trainingContext={session.training_context}
                  marks={take.marks}
                  lastTakeMarks={lastTakeMarks}
                  disabled={busy || phase === 'recording'}
                  onSaved={(marks) => {
                    marksSavesRef.current += 1;
                    setSession((current) =>
                      current?.current_take?.capture_take_id === take.capture_take_id
                        ? { ...current, current_take: { ...current.current_take, marks } }
                        : current,
                    );
                  }}
                  openTakeOnly
                  onStale={(closedWords) => {
                    // A take Finish or Next take has taken off the screen: its
                    // closed words belong to nothing now shown.
                    if (shownTakeIdRef.current !== take.capture_take_id) return;
                    if (closedWords) setErrorMessage(closedWords);
                    void refresh(session.recording_session_id);
                  }}
                />
                </Laid>
              ) : null}

              <div {...lay('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]', phase === 'recording' ? `${t.bed} ${t.running}` : t.bed)}>
                {marksOn ? (
                  /* THE FIXED LISTS REPLACE THE TYPED VIEW (T7 A, plan #2390
                     item 2): the free-text "This camera's view" box is not
                     shown while marks are available. Both stay optional, and
                     the choice is settled when RECORD is pressed. */
                  <div data-surface="kiosk" {...lay('flex flex-col gap-[var(--s3)]', t.stand)}>
                    <label {...lay('t-eyebrow mt-[var(--s3)] flex flex-col gap-[var(--s2)]', undefined)}>
                      This phone&rsquo;s angle, as seen from Fighter 1
                      <select
                        className="input"
                        value={cameraAngle}
                        onChange={(e) => setCameraAngle(isCameraAngle(e.target.value) ? e.target.value : '')}
                      >
                        <option value="">Angle not picked</option>
                        {CAMERA_ANGLES.map((angle) => (
                          <option key={angle} value={angle}>{ANGLE_WORDS[angle]}</option>
                        ))}
                      </select>
                    </label>
                    <label {...lay('t-eyebrow flex flex-col gap-[var(--s2)]', undefined)}>
                      This phone&rsquo;s height
                      <select
                        className="input"
                        value={cameraHeight}
                        onChange={(e) => setCameraHeight(isCameraHeight(e.target.value) ? e.target.value : '')}
                      >
                        <option value="">Height not recorded</option>
                        {CAMERA_HEIGHTS.map((height) => (
                          <option key={height} value={height}>{HEIGHT_WORDS[height]}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                ) : (
                  <label {...lay('t-eyebrow mt-[var(--s3)] flex flex-col gap-[var(--s2)]', undefined)}>
                    This camera&rsquo;s view (optional)
                    {/* Free text and allowed to stay empty. Only a human in the
                        gym can say "side on, southpaw side"; the browser knows
                        which lens it used and nothing about where it was aimed. */}
                    <input
                      className="input"
                      value={cameraView}
                      onChange={(e) => setCameraView(e.target.value)}
                      placeholder="front, side, behind"
                    />
                  </label>
                )}

                <video
                  ref={videoRef}
                  muted
                  playsInline
                  {...lay('mt-[var(--s4)] w-full rounded-[var(--r-md)] bg-[color:var(--hide-900)]', t.preview)}
                  style={{ aspectRatio: '16 / 9' }}
                />

                {phase === 'recording' ? (
                  <p role="status" {...lay('t-data mt-[var(--s3)] uppercase tracking-[0.14em] text-[color:var(--brass-300)]', t.rolling)}>
                    Recording · {megabytes} MB of {limitMb} MB
                  </p>
                ) : null}
                {attaching ? (
                  <p role="status" className="t-body mt-[var(--s3)]">
                    Adding that file to this take&hellip; large files take a while on gym wifi.
                  </p>
                ) : null}
                {/* Not over a held file: the held panel says what to do with it. */}
                {stoppedAtLimit && phase !== 'recording' && !held ? (
                  <p role="status" className="t-body mt-[var(--s3)]">
                    Recording stopped at the {limitMb} MB limit and is being kept. Start the next take to carry on.
                  </p>
                ) : null}

                <div {...lay('mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]', `${t.presses} ${t.shutter}`)}>
                  {phase === 'recording' ? (
                    <button ref={stopRef} type="button" className="btn" onClick={stop}>Stop</button>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      disabled={phase !== 'idle' || busy || !take || held !== null}
                      onClick={record}
                    >
                      {phase === 'uploading' ? 'Uploading…' : phase === 'starting' ? 'Opening camera…' : 'Record Example for Shadow'}
                    </button>
                  )}
                  {/* THE SAME TAKE, FROM A FILE. A browser whose recorder
                      this platform cannot use still has a camera app, and an
                      angle shot outside the page is still an angle of this
                      attempt. Previously the only advice was to go back to the
                      ordinary uploader, which sends no take and would have
                      silently produced an ungrouped video. */}
                  <button
                    type="button"
                    className="btn btn--ghost"
                    disabled={phase !== 'idle' || busy || !take}
                    onClick={() => {
                      pickerTakeRef.current = take?.capture_take_id ?? null;
                      fileInputRef.current?.click();
                    }}
                  >
                    {attaching ? 'Adding…' : 'Add an angle from a file'}
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="video/*"
                    className="hidden"
                    onChange={(event) => {
                      const chosen = event.target.files?.[0];
                      event.target.value = '';
                      const forTake = pickerTakeRef.current;
                      pickerTakeRef.current = null;
                      if (chosen && forTake) void uploadExistingFile(chosen, forTake);
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn--ghost"
                    disabled={busy || phase !== 'idle' || session.state !== 'open'}
                    aria-disabled={heldLocksTake || undefined}
                    aria-describedby={heldLocksTake ? 'held-locks-take' : undefined}
                    onClick={() => {
                      if (heldLocksTake) {
                        showHeldPanel();
                        return;
                      }
                      void guarded(async () => {
                        // The take on screen, so a second press moves on once (11E-F5).
                        const payload = await post({
                          action: 'advance_take',
                          recording_session_id: session.recording_session_id,
                          ...(take ? { capture_take_id: take.capture_take_id } : {}),
                        });
                        const shown = payload.session as SessionState;
                        showSession(shown);
                        if (payload.moved_on_elsewhere === true) setMovedOnNotice(shown?.current_take?.capture_take_id ?? null);
                        recorder.dismissLimitNotice();
                      });
                    }}
                  >
                    Next take
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost"
                    disabled={busy || phase !== 'idle'}
                    aria-disabled={heldLocksTake || undefined}
                    aria-describedby={heldLocksTake ? 'held-locks-take' : undefined}
                    onClick={() => {
                      if (heldLocksTake) {
                        showHeldPanel();
                        return;
                      }
                      void guarded(async () => {
                        await post({ action: 'close', recording_session_id: session.recording_session_id });
                        showSession(null);
                      });
                    }}
                  >
                    Finish session
                  </button>
                  {sessionJoined ? (
                    <button
                      type="button"
                      className="btn btn--ghost"
                      disabled={busy || leaveWaitReason !== null}
                      onClick={() => void leaveOnThisPhone(session.recording_session_id)}
                    >
                      Leave on this phone
                    </button>
                  ) : null}
                </div>
                {heldLocksTake ? (
                  <p id="held-locks-take" className="t-body mt-[var(--s2)]" data-testid="held-locks-take">
                    {held?.notKnown
                      ? 'A recording for this take is not confirmed yet. Send it again, save it to this phone, or discard it first.'
                      : 'A recording for this take has not uploaded. Send it again, save it to this phone, or discard it first.'}
                  </p>
                ) : null}
                {movedOnNotice !== null && movedOnNotice === take?.capture_take_id ? (
                  <p role="status" className="t-body mt-[var(--s2)]" data-testid="moved-on-elsewhere">
                    The next take was already open. This is the take that is open now.
                  </p>
                ) : null}
                {sessionJoined && leaveWaitReason ? (
                  <p role="status" className="t-body mt-[var(--s2)]" data-testid="leave-wait">
                    {leaveWaitReason}
                  </p>
                ) : null}
                {newLook ? wrong : null}
              </div>
              {newLook ? kept : null}

              <div {...lay('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]', s.sheet, true)}>
                <h2 {...lay('t-eyebrow', s.name)}>Angles on this take</h2>
                {anglesUnreadable ? (
                  <p className="t-body mt-[var(--s2)]" role="status" data-testid="angles-unreadable">
                    This take could not be re-read just now, so the list may be missing angles. It tries again every few seconds.
                  </p>
                ) : null}
                {take && take.files.length > 0 ? (
                  <ul {...lay('mt-[var(--s3)] flex flex-col gap-[var(--s2)]', t.angles)} data-surface={marksOn ? 'kiosk' : undefined}>
                    {take.files.map((takeFile) =>
                      marksOn ? (
                        <li key={takeFile.videoSessionId} className="t-body" data-testid="take-file">
                          {fileFactLines(takeFile, angleNotSaved.has(takeFile.videoSessionId)).map((line) => (
                            <span key={line.words}>
                              <span aria-hidden="true">{line.glyph} </span>
                              {line.words}
                              {' · '}
                            </span>
                          ))}
                          {angleStatusLabel(takeFile.status)}
                        </li>
                      ) : (
                        <li key={takeFile.videoSessionId} className="t-body">
                          {takeFile.cameraView ?? 'View not described'} · {angleStatusLabel(takeFile.status)}
                        </li>
                      ),
                    )}
                  </ul>
                ) : anglesUnreadable ? null : (
                  <p className="t-body mt-[var(--s2)]">
                    Nothing recorded against this take yet. Angles from other phones appear here as they upload.
                  </p>
                )}
              </div>
            </section>
          )}

          <div {...lay('mt-[var(--s6)] flex flex-wrap gap-[var(--s3)]', s.doors)}>
            {/* Leaving by anchor: a soft navigation would carry
                camera=(self) onto the home page, which was never granted
                it, for as long as the tab lives. */}
            <a href="/teach-shadow" className="btn btn--ghost">Back to Teach Shadow</a>
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
