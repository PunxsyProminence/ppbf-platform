"use client";

import { useEffect, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { useRoomLook } from '@/components/look/roomLook';
import { useCameraRecorder } from '@/components/useCameraRecorder';
import { apiBase } from '@/lib/apiBase';
import { CAPTURE_MAX_BLOB_BYTES } from '@/lib/capturePolicy';
import { fileKey, filmedAtLine, filmedAtMemory, readFilmedAt } from '@/lib/filmedAt';
import { chosenFileIds, isUploadNotKnown, postUpload, UploadRefusedError } from '@/lib/uploadId';

import s from './Camera.module.css';

/*
 * FILM STUDY: the recorder.
 *
 * ITS OWN DOCUMENT, NOT A MODAL, and that is forced by the platform rather
 * than chosen for layout. Permissions-Policy is a per-response header, so a
 * page served with camera=() can never open a camera however its buttons are
 * written. next.config.ts grants camera=(self) to this route and to the Teach
 * Shadow recorder, and to nothing else.
 *
 * WHAT MAKES IT FILM STUDY IS WHAT IT DOES NOT SEND. There is no recording
 * session here, no join code, no take, and no "next take" -- and that absence
 * is the product contract, not a missing feature. A take is what groups the
 * angles of one attempt and what makes footage part of the recognition corpus;
 * an upload with no take cannot join one, so nothing recorded here can ever
 * become teaching evidence. The owner ruled there is no promotion path, and
 * this is where that ruling is enforced rather than merely stated.
 *
 * IT STILL NAMES ITS ATHLETE, and the server refuses it otherwise. The
 * guardian-consent check in the scan sweep only runs for a video that carries
 * an athlete_id, so an unattributed recording of a minor would reach the
 * vision screen with that check skipped. That refusal is keyed on
 * capture_source rather than on take-presence for exactly this page's sake.
 */

export default function FilmStudyCapturePage() {
  /* The new look is this same markup in other clothes: a film camera on its legs, with the slate it is told by. */
  const rebuilt = useRoomLook('filmIt') === 'new';
  const wear = (old: string, dressed: string) => (rebuilt ? dressed : old);
  const [athletes, setAthletes] = useState<Array<{ athlete_id: string; full_name: string }>>([]);
  const [athleteId, setAthleteId] = useState('');
  // Read by a late upload answer, which must not clear another athlete's title.
  const athleteIdRef = useRef('');
  useEffect(() => {
    athleteIdRef.current = athleteId;
  }, [athleteId]);
  const [title, setTitle] = useState('');
  // When a chosen file was filmed, in gym time (5-B). Both empty send none, but for a retry of the same file (filmedAtMemory).
  const [filmedDay, setFilmedDay] = useState('');
  const [filmedTime, setFilmedTime] = useState('');
  const filmedDayRef = useRef<HTMLInputElement | null>(null);
  const filmedTimeRef = useRef<HTMLInputElement | null>(null);
  // After a chosen file's send: the filming time it carried, and why when it is not the boxes'.
  const [filmedLine, setFilmedLine] = useState('');
  const [uploaded, setUploaded] = useState(0);
  const [busy, setBusy] = useState(false);
  // See the note on the Teach Shadow recorder: a chosen file can be large, and
  // controls greying out with no other sign reads as a broken page.
  const [attaching, setAttaching] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  /* Focused when Record waits on it, so its three ways out are in view (FILMCAP-1). */
  const heldPanelRef = useRef<HTMLDivElement | null>(null);
  // Focus without the browser's jump, then bring the panel into view (OVERWATCH GO item 4).
  const showHeldPanel = () => {
    const panel = heldPanelRef.current;
    if (!panel) return;
    panel.focus({ preventScroll: true });
    panel.scrollIntoView?.({ block: 'nearest' });
  };

  // WRONGREC-1 (10D-F11): the athlete AND the title are fixed when Record (or
  // "Choose a file instead") is pressed, and the upload uses those, never
  // what the boxes hold by the time the bytes are ready.
  async function sendToFilmStudy(
    file: File,
    subject: { athleteId: string; title: string },
    recordedAt: string | null,
    source: string,
    uploadId: string | null,
  ) {
    const form = new FormData();
    form.append('file', file);
    form.append('athlete_id', subject.athleteId);
    form.append('capture_source', source);
    if (subject.title.trim()) form.append('title', subject.title.trim());
    if (recordedAt) form.append('recorded_at', recordedAt);
    // One id per recording, sent with every try: it is stored once (FILMCAP-1 PR b).
    if (uploadId) form.append('video_session_id', uploadId);
    // No capture_take_id, deliberately. See the note at the top of this file.

    // A 2xx is done; a 4xx is a refusal; a lost answer is "not known".
    const answer = await postUpload<{ error?: string; already_saved?: unknown }>(`${apiBase()}/api/pilot/video/upload`, form, 'The recording could not be uploaded.');
    setUploaded((count) => count + 1);
    // The title named that footage; the next recording starts without it,
    // unless the coach has already typed a new one, or the box is now about
    // another athlete (a held file sent again after the box moved on).
    if (athleteIdRef.current === subject.athleteId) {
      setTitle((current) => (current === subject.title ? '' : current));
    }
    return answer;
  }

  const recorder = useCameraRecorder<{ athleteId: string; title: string }>({
    unsupportedFormatMessage:
      'This browser cannot record a format the platform accepts. Use "Choose a file instead" to upload footage shot elsewhere.',
    onRecorded: async (file, { recordedAt, context, uploadId }) => {
      await sendToFilmStudy(file, context, recordedAt, 'in_app_recording', uploadId);
    },
    /*
     * A FAILED UPLOAD KEEPS THE FOOTAGE (FILMCAP-1, 10D-F1): it is held in this
     * page's memory, with the athlete and title fixed at Record, until the
     * coach sends it again, saves it to the phone or discards it.
     */
    keepFailedRecording: true,
    // Nothing recorded here goes to SHADOW, so the saved file is not called a shadow capture.
    savedFileName: 'film-study',
  });

  // Destructured rather than read through `recorder.` at each use: the hook
  // hands back a ref among its values, and the lint rule reads a member
  // access on that object as touching a ref during render.
  const {
    phase, errorMessage, setErrorMessage, videoRef, recordedBytes, stoppedAtLimit, stop,
    held, retryHeld, saveHeld, discardHeld, heldSavedToPhone,
  } = recorder;
  // The held file's athlete as the roster names it; the panel still reads without it.
  const heldAthleteName = held
    ? athletes.find((athlete) => athlete.athlete_id === held.context.athleteId)?.full_name ?? null
    : null;

  /*
   * The roster, because this recording MUST name the athlete it is of -- both
   * because Film Study footage is reviewed with a named athlete and because
   * the server will not store an in-app recording without one.
   */
  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, { credentials: 'include' });
        // A refused read is a failed read, not an empty roster: without this
        // the required picker came up empty and said nothing.
        if (!response.ok) throw new Error('athlete list refused');
        const payload = (await response.json().catch(() => ({}))) as {
          items?: Array<{ athlete_id: string; full_name: string }>;
        };
        setAthletes(payload.items ?? []);
      } catch {
        setErrorMessage('The athlete list could not be loaded, so recording is unavailable.');
      }
    })();
  }, [setErrorMessage]);

  function record() {
    // The line was about a chosen file's send; it is not left beside a recording's.
    setFilmedLine('');
    // Record waits while a file is held (the hook refuses too, and says why).
    if (held) {
      void recorder.start({ athleteId, title });
      showHeldPanel();
      return;
    }
    if (!athleteId) {
      setErrorMessage('Choose which athlete this is of before recording.');
      return;
    }
    void recorder.start({ athleteId, title });
  }

  // Fixed when the file picker is opened, for the same reason, with the filming time read from the boxes.
  const fileSubject = useRef<{ athleteId: string; title: string; filmedAt: string | null; day: string; time: string } | null>(null);
  // Ids of files chosen on this page, in its memory only (OVERWATCH, PR b point 3).
  const [idForChosen] = useState(chosenFileIds);
  // The filming time each id was first sent with (lib/filmedAt.ts).
  const [filmedTimes] = useState(filmedAtMemory);

  async function uploadExistingFile(chosen: File) {
    const subject = fileSubject.current;
    fileSubject.current = null;
    if (!subject) return;
    setErrorMessage('');
    setAttaching(true);
    setBusy(true);
    // The same file for the same athlete keeps its id, so choosing it again is stored once.
    const uploadId = idForChosen(chosen, subject.athleteId);
    const file = fileKey(chosen, subject.athleteId);
    const sent = filmedTimes.timeFor(uploadId, filmedTimes.typedOrRetry(file, subject.filmedAt));
    // The boxes named this file, so, as with the title, the next starts without them unless they were changed since.
    const emptyBoxes = () => {
      setFilmedDay((current) => (current === subject.day ? '' : current));
      setFilmedTime((current) => (current === subject.time ? '' : current));
    };
    try {
      // capture_source says a file was chosen, not recorded. Calling a file
      // this app never recorded an in-app recording would be a false
      // provenance claim on somebody else's bytes.
      const answer = await sendToFilmStudy(chosen, subject, sent, 'file_upload', uploadId);
      filmedTimes.answered(uploadId, 'stored');
      filmedTimes.retryAfter(file, 'stored', sent);
      setFilmedLine(filmedAtLine(sent, subject.filmedAt, answer.already_saved === true));
      emptyBoxes();
    } catch (error) {
      const outcome = error instanceof UploadRefusedError ? 'refused' : 'not_known';
      filmedTimes.answered(uploadId, outcome);
      // This file's retry keeps its time without the boxes (retryAfter), so they would only carry it into another.
      filmedTimes.retryAfter(file, outcome, sent);
      emptyBoxes();
      setFilmedLine(filmedAtLine(sent, subject.filmedAt, false));
      // A chosen file has no held panel: its only next step is choosing it again.
      const again = isUploadNotKnown(error) && uploadId ? ' Choose the same file again for the same athlete: it is never stored twice.' : '';
      setErrorMessage((error instanceof Error ? error.message : 'That file could not be uploaded.') + again);
    } finally {
      setAttaching(false);
      setBusy(false);
    }
  }

  const megabytes = (recordedBytes / (1024 * 1024)).toFixed(1);
  const limitMb = Math.round(CAPTURE_MAX_BLOB_BYTES / (1024 * 1024));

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
        <div className={wear('mx-auto w-full max-w-4xl px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]', s.room)}>
          <header className={wear('mat-wood rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', '')}>
            <p className="t-eyebrow text-[color:var(--brass-200)]">Coach Workspace</p>
            <h1 className="t-gothic mt-[var(--s3)] text-[color:var(--bone-100)]" style={rebuilt ? undefined : { fontSize: 'var(--t-2xl)' }}>
              Record for Film Study
            </h1>
            <p className="t-body mt-[var(--s3)] max-w-3xl">
              Film an athlete to review with them. Recording stops itself at {limitMb} MB, which is a deliberate
              margin under the upload limit rather than the limit itself, so a take is never lost to a refused
              upload. The footage lands in the athlete&rsquo;s video library once it has been scanned.
            </p>
          </header>

          {/* WHERE THIS FOOTAGE GOES, SAID BEFORE ANY CONTROL APPEARS. There
              is no promotion path in either direction, so the choice has to be
              made before the bytes exist. The failure this prevents is a coach
              filming a genuinely useful teaching sequence here and only
              realising afterwards, when moving it is forbidden. */}
          {/* ON A MATERIAL GROUND, not bare on the page. `.t-body` resolves
              to a light ink (var(--bone-200)) meant for the dark panels the
              rest of this screen is built from; the sheet only darkens it
              under `.on-canvas` and `.mat-paper`. Standing alone on the page
              background it was cream on cream -- unreadable, on the one
              paragraph the owner made an acceptance requirement. */}
          <div className={wear('mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s4)]', s.tag)} data-paper={rebuilt ? '' : undefined}>
            <p role="note" className="t-body">
            For coaching review of an athlete. Media recorded here stays in Film Study and cannot be moved into
            Teach Shadow.{' '}
            {/* Both ends of this are camera documents; a soft navigation
                between them would leave the second one running inside the
                first one’s policy. */}
            <a href="/teach-shadow/capture" className="underline">
              Recording an example to teach Shadow instead?
            </a>
            </p>
          </div>

          {errorMessage ? (
            <div role="alert" className="alert alert--warning mt-[var(--s5)]">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Attention</p>
                <p className="alert-msg">{errorMessage}</p>
              </div>
            </div>
          ) : null}

          {/* The footage is kept, and this is the only place it can be sent
              again, saved or let go. It names the athlete and title fixed at
              Record, whatever the boxes below hold now. */}
          {held ? (
            <div
              ref={heldPanelRef}
              tabIndex={-1}
              data-testid="held-panel"
              className={wear('mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]', s.kept)}
              data-paper={rebuilt ? '' : undefined}
            >
              <p role="status" className="t-body" data-testid="held-recording">
                {/* A lost answer is not "did not upload": it may have arrived (GO 13). */}
                {held.notKnown ? (held.uploadId
                    ? 'It is not known whether this recording arrived. Try again: it is never stored twice. '
                    : 'It is not known whether this recording arrived. ') : null}
                A recording of {heldAthleteName ?? 'the athlete it was recorded for'}
                {held.context.title.trim() ? <>, &ldquo;{held.context.title.trim()}&rdquo;,</> : null}{' '}
                {held.notKnown ? 'is' : 'did not upload. It is'} being kept on this page
                ({(held.file.size / (1024 * 1024)).toFixed(1)} MB) and nothing has been thrown away.{' '}
                {heldSavedToPhone
                  ? 'Save to this phone was pressed. Check that the copy is on your phone before you discard it here or close this page. When the recording is in the app, delete the copy on this phone.'
                  : 'It is not saved to your phone yet: use Save to this phone, and do not close or reload this page until you have.'}
              </p>
              <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
                <button
                  type="button"
                  className="btn"
                  aria-disabled={phase !== 'idle' || busy ? true : undefined}
                  onClick={() => {
                    if (phase !== 'idle' || busy) return;
                    void retryHeld();
                  }}
                >
                  {phase === 'uploading' ? 'Uploading…' : 'Try again'}
                </button>
                <button type="button" className="btn btn--ghost" onClick={saveHeld}>Save to this phone</button>
                <button
                  type="button"
                  className="btn btn--ghost"
                  aria-disabled={phase !== 'idle' ? true : undefined}
                  onClick={() => {
                    if (phase !== 'idle') return;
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
          ) : null}

          <section className={wear('mt-[var(--s5)] flex flex-col gap-[var(--s5)]', s.legs)}>
            <div className={wear('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]', phase === 'recording' ? `${s.camera} ${s.rolling}` : s.camera)}>
              {/* REQUIRED, and the server refuses without it. An unattributed
                  recording would reach the vision content screen with the
                  guardian-consent check skipped, because that check only runs
                  for a video that names an athlete. */}
              <label className={wear('t-eyebrow flex flex-col gap-[var(--s2)]', `flex flex-col gap-[var(--s2)] ${s.slate}`)}>
                Which athlete is this of
                {/* Held while a recording or upload is under way: the footage
                    already belongs to the athlete it was started for (WRONGREC-1). */}
                <select
                  className="input"
                  value={athleteId}
                  disabled={phase !== 'idle' || busy}
                  onChange={(e) => {
                    // A title or an error about the athlete before is not left
                    // for the next one; a title typed before the first pick stays.
                    if (athleteId && e.target.value !== athleteId) {
                      setTitle('');
                      // The boxes said when that athlete's file was filmed, not this one's.
                      setFilmedDay('');
                      setFilmedTime('');
                      setFilmedLine('');
                      // An error about a held file is about that file, not this box (FILMCAP-1).
                      if (!held) setErrorMessage('');
                    }
                    setAthleteId(e.target.value);
                  }}
                >
                  <option value="">Choose an athlete</option>
                  {athletes.map((athlete) => (
                    <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
                  ))}
                </select>
              </label>

              <label className={wear('t-eyebrow mt-[var(--s3)] flex flex-col gap-[var(--s2)]', `flex flex-col gap-[var(--s2)] ${s.chalk}`)}>
                What this is (optional)
                <input
                  className="input"
                  value={title}
                  disabled={phase !== 'idle' || busy}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Southpaw counter work"
                />
              </label>

              <video
                ref={videoRef}
                muted
                playsInline
                className={wear('mt-[var(--s4)] w-full rounded-[var(--r-md)] bg-[color:var(--hide-900)]', s.finder)}
                style={{ aspectRatio: '16 / 9' }}
              />

              {phase === 'recording' ? (
                <p role="status" className="t-data mt-[var(--s3)] uppercase tracking-[0.14em] text-[color:var(--brass-300)]">
                  Recording · {megabytes} MB of {limitMb} MB
                </p>
              ) : null}
              {attaching ? (
                <p role="status" className="t-body mt-[var(--s3)]">
                  Uploading that file&hellip; large files take a while on gym wifi.
                </p>
              ) : null}
              {/* Not over a held file: the held panel says what to do with it. */}
              {stoppedAtLimit && phase !== 'recording' && !held ? (
                <p role="status" className="t-body mt-[var(--s3)]">
                  Recording stopped at the {limitMb} MB limit and is being kept. Record again to carry on.
                </p>
              ) : null}
              {filmedLine ? <p role="status" className="t-body mt-[var(--s3)]">{filmedLine}</p> : null}
              {uploaded > 0 && phase === 'idle' ? (
                <p role="status" className="t-body mt-[var(--s3)]">
                  {uploaded === 1 ? 'One recording has' : `${uploaded} recordings have`} been sent to Film Study.
                  Each one is scanned before it can be played.
                </p>
              ) : null}

              {/* For a chosen file only: Record sends the recorder's own time. */}
              <fieldset className={wear('mt-[var(--s4)]', s.dated)}>
                <legend className="t-eyebrow">When a chosen file was filmed, in gym time (optional)</legend>
                <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s3)]">
                  <label className="t-eyebrow flex flex-col gap-[var(--s2)]">
                    Day filmed
                    <input ref={filmedDayRef} type="date" className="input" value={filmedDay} disabled={phase !== 'idle' || busy} onChange={(e) => setFilmedDay(e.target.value)} />
                  </label>
                  <label className="t-eyebrow flex flex-col gap-[var(--s2)]">
                    Time filmed
                    <input ref={filmedTimeRef} type="time" className="input" value={filmedTime} disabled={phase !== 'idle' || busy} onChange={(e) => setFilmedTime(e.target.value)} />
                  </label>
                </div>
              </fieldset>
              <div className={wear('mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]', s.presses)}>
                {phase === 'recording' ? (
                  <button type="button" className="btn" onClick={stop}>Stop</button>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    disabled={phase !== 'idle' || busy}
                    aria-disabled={held ? true : undefined}
                    onClick={record}
                  >
                    {phase === 'uploading' ? 'Uploading…' : phase === 'starting' ? 'Opening camera…' : 'Record for Film Study'}
                  </button>
                )}
                {/* A browser whose recorder this platform cannot use still has
                    a camera app, and footage shot on it is still Film Study
                    footage. It goes to the same place by the same route, and
                    declares that it was chosen rather than recorded here. */}
                <button
                  type="button"
                  className="btn btn--ghost"
                  disabled={phase !== 'idle' || busy || !athleteId}
                  aria-disabled={held ? true : undefined}
                  onClick={() => {
                    // Waits while a file is held, as Record does, so nothing
                    // said about another file shows beside it (FILMCAP-1).
                    if (held) {
                      showHeldPanel();
                      return;
                    }
                    // Read now, with the athlete and title: a refusal says which, and opens no picker.
                    setFilmedLine('');
                    // A box the browser holds as part typed or impossible reports no value: it is refused, not taken as empty.
                    if ([filmedDayRef.current, filmedTimeRef.current].some((box) => box && (box.validity.badInput || !box.validity.valid))) {
                      setErrorMessage('The day or the time it was filmed could not be read.');
                      return;
                    }
                    const filmed = readFilmedAt(filmedDay, filmedTime, new Date());
                    if (!filmed.ok) {
                      setErrorMessage(filmed.reason);
                      return;
                    }
                    setErrorMessage('');
                    fileSubject.current = { athleteId, title, filmedAt: filmed.instant, day: filmedDay, time: filmedTime };
                    fileInputRef.current?.click();
                  }}
                >
                  {attaching ? 'Uploading…' : 'Choose a file instead'}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/*"
                  className="hidden"
                  onChange={(event) => {
                    const chosen = event.target.files?.[0];
                    event.target.value = '';
                    if (chosen) void uploadExistingFile(chosen);
                  }}
                />
              </div>
            </div>
          </section>

          <div className="mt-[var(--s6)] flex flex-wrap gap-[var(--s3)]">
            {/* Leaving by anchor too: a soft navigation would carry
                camera=(self) onto a page that was never granted it, for as
                long as the tab lives. */}
            <a href="/coach/video-analysis" className="btn btn--ghost">Back to Video Analysis</a>
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
