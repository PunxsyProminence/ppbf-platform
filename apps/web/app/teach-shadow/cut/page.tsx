"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import {
  formatDurationMs,
  formatMediaOffset,
  mediaSecondsFromMs,
  msFromMediaSeconds,
  STEP_MS,
} from '@/src/lib/clipTime';
import { CLIP_SAMPLING_REASONS } from '@/src/server/pilot/calibration/ontology';
import ClusterNav from '@/components/ClusterNav';
import { cameraViewWords } from '@/src/server/pilot/teachShadow/cameraFacts';
import TakeMarksPanel, { type TakeMarksWire } from '../capture/TakeMarksPanel';
import { postSyncCue } from '../capture/syncCue';
import { Laid, Pulled, useBench, useIntoSight } from '../bench';
import s from '../TapeBench.module.css';

/*
 * CUT A STUDY CLIP.
 *
 * THE STEP THE LOOP WAS MISSING. Teach Shadow's home page describes the work
 * as: find the thinnest area, film it, label it, measure, go again. Every one
 * of those had a screen except this one. Turning footage into clips was
 * `scripts/pilot-bootstrap-calibration-clip.ts`, run by hand with a production
 * connection string -- so a coach could film, and could open the labelling
 * page, and nothing they were able to do joined the two.
 *
 * AND THE FOOTAGE COULD NOT BE WATCHED AT ALL. Two rules landed a day apart:
 * only take-backed footage may be cut into a clip (2026-09-24), and the Film
 * Study video route refuses take-backed footage (2026-09-25). Each was right;
 * together they meant every clip that could legally exist had a source the
 * only playback route 404'd. This page plays footage through
 * /api/pilot/teach-shadow/footage/[videoId]/stream, teaching's own door, gated
 * by assertVideoClippable -- the same question the cut itself asks.
 *
 * NO ATHLETE NAME APPEARS HERE. Teaching media names nobody (TS-ANON-01), so
 * footage is identified by take, camera view and file name, exactly as the
 * held queue and the released list identify it.
 *
 * MILLISECONDS, NEVER FRAMES. The platform stores no frame rate and the
 * browser exposes no reliable frame index, so no control here is labelled with
 * a frame number and the step ladder is round milliseconds a person can reason
 * about. src/lib/clipTime.ts has the long version.
 */

interface ReleasedFootage {
  video_session_id: string;
  file_name: string;
  take_number: number | null;
  camera_view: string | null;
  created_at: string;
  status: string;
  clips_cut: number;
  clips_labelled: number;
  archived: boolean;
  /* With take marks (lane PUNCH-1, PR 2b; plan #2390 Q3 A): the take, what it
     was filming, who is in it, this file's angle (2a-Q1 A) and its sync
     cue. Before the capture-take-marks migration `marks` and `file_facts`
     are absent, and the page shows no cue and no panel. */
  capture_take_id?: string;
  training_context?: string | null;
  marks?: TakeMarksWire | null;
  file_facts?: { cameraAngle: string | null; syncCueMs: number | null };
}

interface CalibrationProject {
  calibration_project_id: string;
  name: string;
  ontology_version: string;
  status: string;
}

function readable(term: string): string {
  const words = term.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export default function CutStudyClipPage() {
  // The page's own drawing in the new look: the wrapping bench (../bench.tsx). One page, two drawings.
  const { newLook, lay, sized } = useBench('teachCut');
  const [footage, setFootage] = useState<ReleasedFootage[]>([]);
  const [marksAvailable, setMarksAvailable] = useState(false);
  /* The sync cue's saves, one entry per file, keyed by video_session_id (review
     A finding 2; automated review 4807725444): a save still running, or its
     refusal, is shown on its own file only, and a save on another angle
     neither frees this file's cue button nor drops its refusal. */
  const [cueSaves, setCueSaves] = useState<Record<string, { busy: boolean; message: string }>>({});
  const [projects, setProjects] = useState<CalibrationProject[]>([]);
  /* The vocabularies this build can label (the projects route's
     annotatable_ontology_versions). Null until read, and when the route sends
     none: then nothing is disabled here, and POST /annotation-set still
     refuses a study it cannot label. */
  const [annotatableOntologies, setAnnotatableOntologies] = useState<readonly string[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  /* Beside which button the last answer stands on the bench. A list that could not be read belongs to neither. */
  const [saidAt, setSaidAt] = useState<'' | 'study' | 'cut'>('');
  /* How many times a take was opened, "Open again" included: each brings step three into sight on the bench. */
  const [openings, setOpenings] = useState(0);
  const stepThree = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);

  const [projectId, setProjectId] = useState('');
  const [newProjectName, setNewProjectName] = useState('');
  const [videoSessionId, setVideoSessionId] = useState('');
  const [streamUrl, setStreamUrl] = useState('');
  const [streamNotice, setStreamNotice] = useState('');

  const [currentMs, setCurrentMs] = useState(0);
  const [startMs, setStartMs] = useState<number | null>(null);
  const [endMs, setEndMs] = useState<number | null>(null);
  const [clipCode, setClipCode] = useState('');
  const [samplingReason, setSamplingReason] = useState<string>(CLIP_SAMPLING_REASONS[0]);

  const videoRef = useRef<HTMLVideoElement>(null);
  /* Which read is the current one. A reply to an earlier list read, or to the
     link of a file the coach has since left, is dropped on arrival rather
     than putting another file's footage or stale marks on screen. */
  const listRead = useRef(0);
  const listsReading = useRef(0);
  const streamFor = useRef<string | null>(null);
  /** Where the keyboard was when a cut was sent. */
  const pressedAt = useRef<Element | null>(null);

  const loadLists = useCallback(async () => {
    const read = ++listRead.current;
    listsReading.current += 1;
    try {
      const [footageResponse, projectsResponse] = await Promise.all([
        // The whole gym's released footage, not only this coach's (17G-F10),
        // at the route's ceiling of 100: a gym's newest 50 files would leave a
        // coach's own older takes off the picker sooner than their own 50 did.
        fetch(`${apiBase()}/api/pilot/teach-shadow/released?scope=gym&limit=100`, { credentials: 'include' }),
        fetch(`${apiBase()}/api/pilot/calibration/projects`, { credentials: 'include' }),
      ]);

      const footagePayload = (await footageResponse.json().catch(() => ({}))) as {
        items?: ReleasedFootage[]; marks_available?: boolean; error?: string;
      };
      const projectsPayload = (await projectsResponse.json().catch(() => ({}))) as {
        projects?: CalibrationProject[]; annotatable_ontology_versions?: string[]; error?: string;
      };
      if (read !== listRead.current) return;

      if (!footageResponse.ok) throw new Error(footagePayload.error || 'Released footage could not be read.');
      if (!projectsResponse.ok) throw new Error(projectsPayload.error || 'The studies could not be read.');
      /*
       * A MISSING PAYLOAD IS AN ERROR, NOT AN EMPTY GYM. Falling back to []
       * would tell a coach they have filmed nothing, which is a specific and
       * wrong claim about their work -- the same rule the coverage read holds.
       */
      if (!footagePayload.items || !projectsPayload.projects) {
        throw new Error('This page could not be loaded.');
      }

      // Archived footage is withdrawn from the corpus, so it cannot be cut.
      // Filtered here rather than shown greyed out: this is a picker, and an
      // option that can only be refused is not an option.
      setFootage(footagePayload.items.filter((item) => !item.archived));
      setMarksAvailable(footagePayload.marks_available === true);
      setProjects(projectsPayload.projects);
      /* The LABELLABLE list, not the version new studies are created on: a
         study still running on 0.1 is labelled to the end on 0.1
         (OD-2026-10-02-008 4A), so it stays cuttable after new studies move
         to 0.4. */
      setAnnotatableOntologies(
        Array.isArray(projectsPayload.annotatable_ontology_versions)
          ? projectsPayload.annotatable_ontology_versions
          : null,
      );
      setError('');
    } catch (readError) {
      if (read !== listRead.current) return;
      setSaidAt('');
      setError(readError instanceof Error ? readError.message : 'This page could not be loaded.');
    } finally {
      listsReading.current -= 1;
      setLoaded(true);
    }
  }, []);

  /* A save while a list read is out: that read may have left before the save
     and would put the old value back on arrival (review A finding 3), so it
     is superseded by a fresh read. */
  const rereadIfReading = useCallback(() => {
    if (listsReading.current > 0) void loadLists();
  }, [loadLists]);

  useEffect(() => {
    void (async () => { await loadLists(); })();
  }, [loadLists]);

  /*
   * TEACHING FOOTAGE HAS ITS OWN PLAYBACK DOOR, and this page must never
   * borrow the safeguarding review link to get a stream: that exists so a
   * designated reviewer can look at QUARANTINED footage to decide about it,
   * and using it here would turn a narrow exception into a general way to
   * watch unscanned video. Same rule the annotation page states for itself.
   */
  const loadStream = useCallback(async (nextVideoSessionId: string) => {
    streamFor.current = nextVideoSessionId;
    setStreamNotice('');
    setStreamUrl('');
    const response = await fetch(
      `${apiBase()}/api/pilot/teach-shadow/footage/${encodeURIComponent(nextVideoSessionId)}/stream`,
      { credentials: 'include', cache: 'no-store' },
    );
    const payload = (await response.json().catch(() => ({}))) as { stream_url?: string; error?: string };
    if (streamFor.current !== nextVideoSessionId) return;
    if (!response.ok) {
      setStreamNotice(payload.error || 'That footage could not be opened.');
      return;
    }
    setStreamUrl(payload.stream_url ?? '');
  }, []);

  function chooseFootage(nextVideoSessionId: string) {
    setVideoSessionId(nextVideoSessionId);
    // In and out belong to the footage they were marked against. Carrying them
    // to a different take would offer a span that means nothing there.
    setStartMs(null);
    setEndMs(null);
    setCurrentMs(0);
    setNotice('');
    // On the bench a refused cut stands under the take it was cut from, and would be read as being about this one.
    if (newLook && saidAt === 'cut') setError('');
    // The cue's save status is kept: it is keyed to its file, so it shows on
    // that file only, including a refusal that lands after the coach left it.
    setOpenings((count) => count + 1);
    void loadStream(nextVideoSessionId);
  }

  /* ON THE BENCH THE OPENED TAKE IS BROUGHT INTO SIGHT, and the keyboard goes with it: the list above it can be a
     hundred takes long, and step three would open far below the button that was pressed. */
  useEffect(() => {
    if (!newLook || openings === 0) return;
    stepThree.current?.focus({ preventScroll: true });
    stepThree.current?.scrollIntoView?.({ block: 'start' });
  }, [newLook, openings]);

  /*
   * THE SYNC CUE (R1, comment 7398294454 on #2390): one moment every camera of
   * a take sees and hears, such as a glove slap on a pad, marked in each angle
   * at the player's current time. Stored per file in milliseconds; unmarked
   * reads "Not marked", never 0. It gates nothing.
   */
  async function saveSyncCue(syncCueMs: number | null) {
    if (!videoSessionId) return;
    const savingFor = videoSessionId;
    // A file's button is locked while its save is out (cueSaves[...].busy), so
    // at most one save per file is running, and this entry is its own.
    const settle = (message: string) => setCueSaves((now) => ({ ...now, [savingFor]: { busy: false, message } }));
    setCueSaves((now) => ({ ...now, [savingFor]: { busy: true, message: '' } }));
    try {
      const saved = await postSyncCue(savingFor, syncCueMs);
      setFootage((items) =>
        items.map((item) =>
          item.video_session_id === savingFor && item.file_facts
            ? { ...item, file_facts: { ...item.file_facts, syncCueMs: saved } }
            : item,
        ),
      );
      settle('');
      rereadIfReading();
    } catch (cueError) {
      settle(cueError instanceof Error ? cueError.message : 'The sync cue could not be saved.');
    }
  }

  function seekBy(deltaMs: number) {
    const element = videoRef.current;
    if (!element) return;
    const target = Math.max(0, msFromMediaSeconds(element.currentTime) + deltaMs);
    element.currentTime = mediaSecondsFromMs(target);
    setCurrentMs(target);
  }

  async function startStudy() {
    const name = newProjectName.trim();
    setSaidAt('study');
    if (!name) {
      setError('A study needs a name people can find it by.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/calibration/projects`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        project?: CalibrationProject; error?: string;
      };
      if (!response.ok) throw new Error(payload.error || 'That study could not be started.');
      await loadLists();
      if (payload.project) setProjectId(payload.project.calibration_project_id);
      setNewProjectName('');
      setNotice(`Study "${name}" started. Clips you cut now go into it.`);
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : 'That study could not be started.');
    } finally {
      setBusy(false);
    }
  }

  async function cutClip() {
    if (!projectId || !videoSessionId || startMs === null || endMs === null) return;
    pressedAt.current = document.activeElement;
    setBusy(true);
    setSaidAt('cut');
    setError('');
    setNotice('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/calibration/clips`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          calibration_project_id: projectId,
          video_session_id: videoSessionId,
          clip_code: clipCode.trim(),
          start_ms: startMs,
          end_ms: endMs,
          primary_sampling_reason: samplingReason,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(payload.error || 'That clip could not be cut.');

      setNotice(
        `Clip "${clipCode.trim()}" cut, ${formatDurationMs(endMs - startMs)} long. `
        + 'It is in the study and ready to label.',
      );
      // The span and the code are cleared; the footage and the study are not,
      // because the next clip is nearly always from the same take.
      setStartMs(null);
      setEndMs(null);
      setClipCode('');
      // The clip counts on the footage list have changed.
      await loadLists();
    } catch (cutError) {
      setError(cutError instanceof Error ? cutError.message : 'That clip could not be cut.');
    } finally {
      setBusy(false);
    }
  }

  const opened = footage.find((item) => item.video_session_id === videoSessionId) ?? null;
  const openedTake = marksAvailable && opened?.capture_take_id ? opened.capture_take_id : null;
  const openedCue = marksAvailable && opened?.file_facts ? opened.file_facts.syncCueMs : undefined;
  const openedCueSave = videoSessionId ? cueSaves[videoSessionId] ?? null : null;
  const footagePlaying = Boolean(streamUrl) && !streamNotice;
  const spanIsUsable = startMs !== null && endMs !== null && endMs > startMs;
  const canCut = Boolean(projectId) && Boolean(videoSessionId) && spanIsUsable && clipCode.trim().length > 0;

  /* What the server said last. On the bench it stands beside the button that was pressed; when it is that the lists
     could not be read, over the page as before, with the notice of what did work beside it. */
  const pageSaid = useIntoSight<HTMLDivElement>(newLook && footage.length > 0 && saidAt === '' && (error || notice));
  // Under the button it is in sight, but on a phone the foot bar can lie over it. Not for somebody who has gone on since.
  useEffect(() => {
    if (!newLook || saidAt !== 'cut' || !error) return;
    const on = document.activeElement;
    if (on === pressedAt.current || on === document.body) pageSaid.current?.scrollIntoView?.({ block: 'nearest' });
  }, [newLook, saidAt, error, pageSaid]);
  const said = error || notice ? (
    <div ref={pageSaid} {...lay('mat-leather mt-[var(--s4)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)] space-y-[var(--s3)]', s.alarms)}>
      {error ? (
        <div role="alert" className="alert alert--warning">
          <span className="alert-icon" aria-hidden="true">&#9650;</span>
          <div className="alert-body">
            <p className="alert-title">Attention</p>
            <p className="alert-msg">{error}</p>
          </div>
        </div>
      ) : null}

      {notice ? (
        <div role="status" className="alert">
          <div className="alert-body">
            <p className="alert-msg">{notice}</p>
          </div>
        </div>
      ) : null}
    </div>
  ) : null;
  const saidBeside = newLook ? saidAt : '';

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main {...lay('mx-auto w-full max-w-5xl px-[var(--s4)] py-[var(--s5)]', undefined)}>
      <Laid on={newLook} className={s.room}>
        {/* NO TEXT ON THE WALL. The title, the introduction and both
            messages used to stand on the bare page ground in type made for
            the dark materials, the same fault #1108 fixed on Label
            Agreement. Every word now sits on a material: the wood header, as
            on /teach-shadow, and a leather panel for the error and the
            notice (.alert is only a tint, not a ground of its own). */}
        <header {...lay('mat-wood rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', `${s.bench} ${s.snips}`)}>
          <Laid on={newLook}>
          <p {...lay('t-eyebrow text-[color:var(--brass-200)]', s.eyebrow)}>Teach Shadow</p>
          <Pulled on={newLook}>
          <h1 {...lay('t-gothic mt-[var(--s2)] text-[color:var(--bone-100)]', undefined)} style={sized('var(--t-2xl)')}>Cut Study Clips</h1>
          </Pulled>
          <ClusterNav cluster="teach-shadow" />
          </Laid>
          <p {...lay('t-body mt-[var(--s3)] max-w-3xl', undefined)}>
            A study clip is a few seconds of footage that two coaches will label separately, so their
            disagreement can be measured. Pick the take, find the moment, mark where it starts and ends,
            and give it a code you can say out loud. Nothing here scores an athlete.
          </p>
        </header>

        {saidBeside === '' ? said : null}

        <Laid on={newLook} className={s.work}>
        {/* 1. THE STUDY. First because a clip cannot exist outside one, and
            because a coach asked to cut clips has usually been told which
            study to put them in. */}
        <section {...lay('mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]', s.length, true)}>
          <p {...lay('t-eyebrow', s.eyebrow)}>Step one</p>
          <h2 {...lay('t-command mt-[var(--s2)]', s.name)} style={sized('var(--t-lg)')}>Which study</h2>
          <p {...lay('t-body mt-[var(--s2)] max-w-3xl', s.say)}>
            A study groups the clips that get labelled together and measured against each other.
            Use the one you were asked to work on, or start a new one.
          </p>
          <Laid on={newLook} className={s.under}>

          {!loaded ? (
            <p {...lay('t-body mt-[var(--s3)]', s.scrap, true)}>Reading studies&hellip;</p>
          ) : (
            <Laid on={newLook} className={`${s.sheet} ${s.halves}`} paper>
              <Laid on={newLook}>
              <label {...lay('t-eyebrow mt-[var(--s4)] block', undefined)} htmlFor="study">Study</label>
              <select
                id="study"
                {...lay('input mt-[var(--s2)]', `input ${s.field}`)}
                value={projectId}
                onChange={(event) => { setProjectId(event.target.value); }}
              >
                <option value="">Choose a study&hellip;</option>
                {projects.map((project) => (
                  <option
                    key={project.calibration_project_id}
                    value={project.calibration_project_id}
                    /* A study stamped with a vocabulary this build does not
                       implement cannot be labelled here, so it cannot honestly
                       be cut into either. */
                    disabled={annotatableOntologies !== null && !annotatableOntologies.includes(project.ontology_version)}
                  >
                    {project.name}
                    {annotatableOntologies !== null && !annotatableOntologies.includes(project.ontology_version)
                      ? ` — ${project.ontology_version}, which this page cannot label`
                      : ''}
                  </option>
                ))}
              </select>
              </Laid>

              <div {...lay('mt-[var(--s4)] flex flex-wrap items-end gap-[var(--s3)]', s.beside)}>
                <div {...lay('grow', undefined)}>
                  <label {...lay('t-eyebrow block', undefined)} htmlFor="new-study">Or start a new study</label>
                  <input
                    id="new-study"
                    {...lay('input mt-[var(--s2)]', `input ${s.field}`)}
                    type="text"
                    placeholder="Calibration round 2"
                    value={newProjectName}
                    onChange={(event) => { setNewProjectName(event.target.value); }}
                    disabled={busy}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn--ghost"
                  disabled={busy || newProjectName.trim().length === 0}
                  onClick={() => { void startStudy(); }}
                >
                  Start study
                </button>
              </div>
              {saidBeside === 'study' ? said : null}
            </Laid>
          )}
          </Laid>
        </section>

        {/* 2. THE FOOTAGE. */}
        <section {...lay('mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]', s.length, true)}>
          <p {...lay('t-eyebrow', s.eyebrow)}>Step two</p>
          <h2 {...lay('t-command mt-[var(--s2)]', s.name)} style={sized('var(--t-lg)')}>Which footage</h2>
          <p {...lay('t-body mt-[var(--s2)] max-w-3xl', s.say)}>
            Released teaching footage only. Anything still held is waiting on its content screen, and
            anything archived has been withdrawn from the corpus &mdash; neither can be cut.
          </p>
          <Laid on={newLook} className={s.under}>

          {!loaded ? (
            <p {...lay('t-body mt-[var(--s3)]', s.scrap, true)}>Reading footage&hellip;</p>
          ) : footage.length === 0 ? (
            error ? null : (
              <p {...lay('t-body mt-[var(--s3)]', s.scrap, true)}>
                Nothing to cut yet. Footage appears here once it has cleared the content screen or been
                released by hand.
              </p>
            )
          ) : (
            <ul {...lay('mt-[var(--s4)] flex flex-col gap-[var(--s3)]', s.takes)}>
              {footage.map((item) => (
                <li
                  key={item.video_session_id}
                  {...lay('rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]', videoSessionId === item.video_session_id ? `${s.take} ${s.open}` : s.take, true)}
                >
                  <p {...lay('t-data uppercase tracking-[0.12em] text-[color:var(--brass-300)]', s.tag)}>
                    {item.take_number === null ? 'Take not recorded' : `Take ${item.take_number}`}
                    {' · '}
                    {cameraViewWords(item.file_facts?.cameraAngle, item.camera_view) ?? 'View not described'}
                    {videoSessionId === item.video_session_id ? ' · Open' : ''}
                  </p>
                  <p {...lay('t-body mt-[var(--s2)]', s.file)}>{item.file_name}</p>
                  <p className="t-body mt-[var(--s2)]">
                    {item.clips_cut === 0
                      ? 'No clips cut from this yet.'
                      : `${item.clips_cut} ${item.clips_cut === 1 ? 'clip' : 'clips'} already cut.`}
                  </p>
                  <div className="mt-[var(--s3)]">
                    <button
                      type="button"
                      className={videoSessionId === item.video_session_id ? 'btn' : 'btn btn--ghost'}
                      disabled={busy}
                      onClick={() => { chooseFootage(item.video_session_id); }}
                    >
                      {videoSessionId === item.video_session_id ? 'Open again' : 'Open this take'}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          </Laid>
        </section>

        {/* 3. THE CUT. */}
        {videoSessionId ? (
          <section {...lay('mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]', s.length, true)}>
            <p {...lay('t-eyebrow', s.eyebrow)}>Step three</p>
            <h2 ref={stepThree} tabIndex={newLook ? -1 : undefined} {...lay('t-command mt-[var(--s2)]', s.name)} style={sized('var(--t-lg)')}>Mark the moment</h2>
            <Laid on={newLook} className={s.under}>
            <Laid on={newLook} className={`${s.sheet} ${s.halves}`} paper>
            <Laid on={newLook}>

            {streamNotice ? (
              <div role="alert" {...lay('alert alert--warning mt-[var(--s4)]', `alert alert--warning ${s.alarm}`)}>
                <span className="alert-icon" aria-hidden="true">&#9650;</span>
                <div className="alert-body">
                  <p className="alert-title">Attention</p>
                  <p className="alert-msg">{streamNotice}</p>
                </div>
              </div>
            ) : null}

            {streamUrl ? (
              <video
                ref={videoRef}
                controls
                data-testid="cutter-player"
                {...lay('mt-[var(--s3)] w-full max-h-[440px] rounded-[var(--r-sm)] bg-[var(--hide-950)]', s.player)}
                src={streamUrl}
                preload="metadata"
                onTimeUpdate={(event) => {
                  setCurrentMs(msFromMediaSeconds(event.currentTarget.currentTime));
                }}
                onError={() => setStreamNotice(
                  'The footage stopped loading. Playback links last 60 minutes and this platform does '
                  + 'not refresh them, so an expired link is the usual reason. Open the take again to '
                  + 'carry on.',
                )}
              >
                <track kind="captions" />
              </video>
            ) : null}

            <p {...lay('t-data mt-[var(--s3)] uppercase tracking-[0.12em] text-[color:var(--brass-300)]', s.at)}>
              At {formatMediaOffset(currentMs)}
            </p>

            {/* NUDGE CONTROLS IN MILLISECONDS, never frames. See clipTime.ts. */}
            <div {...lay('mt-[var(--s3)] flex flex-wrap gap-[var(--s2)]', s.steps)}>
              {[-STEP_MS.large, -STEP_MS.small, -STEP_MS.fine, STEP_MS.fine, STEP_MS.small, STEP_MS.large].map((step) => (
                <button
                  key={step}
                  type="button"
                  className="btn btn--ghost"
                  disabled={!streamUrl}
                  onClick={() => { seekBy(step); }}
                >
                  {step > 0 ? `+${step}ms` : `${step}ms`}
                </button>
              ))}
            </div>

            {openedCue !== undefined ? (
              <div data-surface="kiosk" data-testid="sync-cue" {...lay('mt-[var(--s4)]', s.cue)}>
                <p className="t-body">
                  <span aria-hidden="true">{openedCue === null ? '○ ' : '✓ '}</span>
                  {openedCue === null ? 'Sync cue: Not marked' : `Sync cue: ${formatMediaOffset(openedCue)}`}
                </p>
                <p className="t-body mt-[var(--s2)] max-w-3xl">
                  The cue is one moment every camera on the take sees and hears, such as a glove slap on a
                  pad. Mark it in each angle.
                </p>
                <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s3)]">
                  <button
                    type="button"
                    className="btn btn--ghost"
                    disabled={!footagePlaying || openedCueSave?.busy || busy || currentMs < 1}
                    onClick={() => { void saveSyncCue(currentMs); }}
                  >
                    <span aria-hidden="true">⌖ </span>The cue is here
                  </button>
                  {openedCue !== null ? (
                    <button
                      type="button"
                      className="btn btn--ghost"
                      disabled={openedCueSave?.busy || busy}
                      onClick={() => { void saveSyncCue(null); }}
                    >
                      <span aria-hidden="true">✕ </span>Clear the cue
                    </button>
                  ) : null}
                </div>
                {footagePlaying && currentMs < 1 ? (
                  <p className="t-body mt-[var(--s2)]">Play or step the footage to the cue, then mark it.</p>
                ) : null}
                <p role="status" className="t-body mt-[var(--s2)]">
                  {openedCueSave?.busy ? 'Saving…' : openedCueSave?.message ?? ''}
                </p>
              </div>
            ) : null}

            {openedTake && opened?.marks && footagePlaying ? (
              <div className="mt-[var(--s4)]">
                <TakeMarksPanel
                  key={openedTake}
                  captureTakeId={openedTake}
                  trainingContext={opened.training_context ?? ''}
                  marks={opened.marks}
                  lastTakeMarks={null}
                  disabled={busy}
                  onSaved={(marks) => {
                    setFootage((items) =>
                      items.map((item) => (item.capture_take_id === openedTake ? { ...item, marks } : item)),
                    );
                    rereadIfReading();
                  }}
                  onStale={() => { void loadLists(); }}
                />
              </div>
            ) : null}

            </Laid>
            <Laid on={newLook}>
            <div {...lay('mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]', s.presses)}>
              <button
                type="button"
                className="btn btn--ghost"
                disabled={!streamUrl}
                onClick={() => { setStartMs(currentMs); }}
              >
                Mark start here
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                disabled={!streamUrl}
                onClick={() => { setEndMs(currentMs); }}
              >
                Mark end here
              </button>
            </div>

            {/* On the bench this is the piece itself: an end is cut only where it has been marked, and a piece whose end
                comes before its start is not a piece. It is one length whatever the span is. */}
            <p {...lay('t-body mt-[var(--s3)]', [s.piece, startMs !== null && s.from, endMs !== null && s.to, startMs !== null && endMs !== null && !spanIsUsable && s.wrong].filter(Boolean).join(' '))}>
              {startMs === null ? 'Start not marked.' : `Starts at ${formatMediaOffset(startMs)}.`}
              {' '}
              {endMs === null ? 'End not marked.' : `Ends at ${formatMediaOffset(endMs)}.`}
              {/* SAID IN WORDS RATHER THAN DISABLING SILENTLY. A Cut button
                  that is simply dead tells somebody nothing about why. */}
              {startMs !== null && endMs !== null && endMs <= startMs
                ? ' The end must come after the start — mark them again.'
                : spanIsUsable
                  ? ` That is ${formatDurationMs(endMs! - startMs!)} of footage.`
                  : ''}
            </p>

            <div {...lay('mt-[var(--s4)] grid gap-[var(--s4)] sm:grid-cols-2', s.stack)}>
              <div>
                <label {...lay('t-eyebrow block', undefined)} htmlFor="clip-code">Clip code</label>
                <input
                  id="clip-code"
                  {...lay('input mt-[var(--s2)]', `input ${s.field}`)}
                  type="text"
                  placeholder="C-01"
                  value={clipCode}
                  onChange={(event) => { setClipCode(event.target.value); }}
                  disabled={busy}
                />
                <p className="t-body mt-[var(--s2)]">
                  How two coaches refer to this clip out loud. Unique within the study.
                </p>
              </div>
              <div>
                <label {...lay('t-eyebrow block', undefined)} htmlFor="sampling-reason">Why this moment</label>
                <select
                  id="sampling-reason"
                  {...lay('input mt-[var(--s2)]', `input ${s.field}`)}
                  value={samplingReason}
                  onChange={(event) => { setSamplingReason(event.target.value); }}
                  disabled={busy}
                >
                  {CLIP_SAMPLING_REASONS.map((reason) => (
                    <option key={reason} value={reason}>{readable(reason)}</option>
                  ))}
                </select>
                <p className="t-body mt-[var(--s2)]">
                  What made this worth labelling. It is how the corpus is shown to be sampled on purpose
                  rather than by whatever was easy to find.
                </p>
              </div>
            </div>

            <div className="mt-[var(--s4)]">
              <button
                type="button"
                className="btn"
                disabled={busy || !canCut}
                onClick={() => { void cutClip(); }}
              >
                Cut this clip
              </button>
            </div>
            {saidBeside === 'cut' ? said : null}
            </Laid>
            </Laid>
            </Laid>
          </section>
        ) : null}
        </Laid>

        <div {...lay('mt-[var(--s6)] flex flex-wrap gap-[var(--s3)]', s.doors)}>
          <Link href="/teach-shadow" className="btn btn--ghost">Back to Teach Shadow</Link>
          <Link href="/teach-shadow/annotation" className="btn btn--ghost">Go and label</Link>
        </div>
      </Laid>
      </main>
    </RoleSessionGate>
  );
}
