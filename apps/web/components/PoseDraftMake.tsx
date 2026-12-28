'use client';

import { useEffect, useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';

// MAKING A POSE DRAFT (ALGO-POSE-SLICE-5, 5-C; docs/current/SHADOW_POSE_LINK_DESIGN.md 5.4; plan on #3140, section 4).
// The organization admin's form. The reader draws it inside the Pose drafts section after a list read that succeeded,
// and the page asks for it only for a session whose role is exactly organization_admin. That is a display choice: the
// server decides who may make a draft, and the four locks. The run file is read as text when it is sent, and is never
// drawn, logged or kept. Refusals show as the route sent them. The page holds the video's notes back from the moment
// the make is sent, lets go on a refusal, and keeps them held for a draft made, or one that may have been. A 409 is
// told apart: the clip may already have an open draft, so the page keeps it held until a list read settles (R3149-C01).
// Every control takes the kiosk floors (.btn--tap, .input--kiosk). Wording PROPOSED.

// The window's lists (BehaviourSampleWindow.tsx); the test pins them to the server's.
export const CONTEXTS: Array<{ value: string; label: string }> = [
  { value: 'session', label: 'Session' },
  { value: 'drill_assignment', label: 'Drill assignment' },
  { value: 'assessment', label: 'Assessment' },
  { value: 'film_study', label: 'Film study' },
  { value: 'open_floor', label: 'Open floor' },
  { value: 'technical_sparring', label: 'Technical sparring' },
  { value: 'sparring_games', label: 'Sparring games' },
  { value: 'sparring_drills', label: 'Sparring drills' },
  { value: 'open_sparring', label: 'Open sparring' },
];
export const TASKS: Array<{ value: string; label: string }> = [
  { value: 'controlled', label: 'Controlled' },
  { value: 'constrained_live', label: 'Constrained live' },
  { value: 'live', label: 'Live' },
];

// The route's own refusals: the server said no and made nothing. Any other answer may have made a draft.
const REFUSAL_STATUSES = new Set([400, 401, 403, 404, 409, 413, 422]);
const TEXT = 't-body mt-[var(--s2)] text-[color:var(--bone-300)]';
const EMPTY = { athleteId: '', videoSessionId: '', behaviourKey: '', attemptContext: '', taskConstraint: '' };
type Field = keyof typeof EMPTY;

/* FileReader, not File.text(): the test DOM has none (as admin/content-import/page.tsx). As text, UTF-8, as File.text() reads. */
const readText = (chosen: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('unread')));
  reader.onerror = () => reject(reader.error ?? new Error('unread'));
  reader.readAsText(chosen);
});

interface Key { behaviour_key: string; label: string; status: string }
/** The page's library rows, as far as the form needs them. Released is `ready`. */
export type MakeOutcome = 'made' | 'refused' | 'conflict' | 'not_known';

export interface MakeVideo { video_session_id: string; title: string; file_name: string; athlete_id: string | null; status: string }

export default function PoseDraftMake({ athletes, videos, onMake }: {
  athletes: Array<{ athlete_id: string; full_name: string }>;
  /** The library the page holds. */
  videos: MakeVideo[];
  /** Called just before the make goes out: the page holds the video's notes back, and is given the answer through the
   *  function it returns. */
  onMake: (videoSessionId: string) => (outcome: MakeOutcome) => void;
}) {
  const id = useId();
  const file = useRef<HTMLInputElement>(null);
  const making = useRef(false);
  const [names, setNames] = useState<Key[] | 'failed' | null>(null);
  const [fileChosen, setFileChosen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const readNames = async () => {
    try {
      const res = await fetch(`${apiBase()}/api/pilot/coach/behaviour-keys`, { credentials: 'include' });
      const body = (await res.json().catch(() => ({}))) as { keys?: Key[] };
      if (!res.ok || !Array.isArray(body.keys)) throw new Error('unread');
      setNames(body.keys.filter((key) => key.status === 'active'));
    } catch {
      setNames('failed');
    }
  };
  useEffect(() => { void readNames(); }, []);

  const athleteVideos = videos.filter((video) => video.athlete_id === form.athleteId && video.status === 'ready');
  const ready = fileChosen && Object.values(form).every((value) => value !== '')
    && athleteVideos.some((video) => video.video_session_id === form.videoSessionId);

  const make = async () => {
    const chosen = file.current?.files?.[0];
    if (!chosen || !ready || making.current) return;
    making.current = true;
    setBusy(true);
    setMessage('');
    const sent = { ...form };
    let outcome: MakeOutcome = 'not_known';
    let words = 'It is not known whether the draft was made, so that video\'s Film Study notes are not shown here until this page is opened again.';
    let answered: ((outcome: MakeOutcome) => void) | null = null;
    try {
      const runFile = await readText(chosen).catch(() => null);
      if (runFile === null) {
        outcome = 'refused';
        words = 'The run file could not be read, so nothing was sent.';
      } else {
        answered = onMake(sent.videoSessionId);
        const res = await fetch(`${apiBase()}/api/pilot/coach/behaviour-drafts`, {
          method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runFile, ...sent }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: unknown; draft?: { chances?: unknown } };
        if (res.ok) {
          outcome = 'made';
          words = typeof body.draft?.chances === 'number' ? `The draft was made, with ${body.draft.chances} chances.` : 'The draft was made.';
        } else if (REFUSAL_STATUSES.has(res.status)) {
          outcome = res.status === 409 ? 'conflict' : 'refused';
          words = typeof body.error === 'string' && body.error ? body.error : `The server answered ${res.status}.`;
        }
      }
    } catch { /* No answer: not known. */ }
    setMessage(words);
    if (outcome === 'made') {
      if (file.current) file.current.value = '';
      setFileChosen(false);
      setForm((now) => ({ ...now, videoSessionId: '' }));
    }
    making.current = false;
    setBusy(false);
    answered?.(outcome);
  };

  const select = (field: Field, label: string, options: Array<{ value: string; label: string }>) => (
    <div className="flex flex-col">
      <label htmlFor={`${id}-${field}`} className="t-label">{label}</label>
      <select id={`${id}-${field}`} className="select input--kiosk" value={form[field]} disabled={busy}
        onChange={(event) => setForm({ ...form, [field]: event.target.value, ...(field === 'athleteId' ? { videoSessionId: '' } : {}) })}>
        <option value="">Choose</option>
        {options.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
      </select>
    </div>
  );

  return (
    <div role="group" aria-labelledby={`${id}-heading`} className="mt-[var(--s4)]">
      <h3 id={`${id}-heading`} className="t-eyebrow">Make a pose draft</h3>
      <div className="mt-[var(--s2)] flex flex-wrap items-end gap-[var(--s3)]">
        <div className="flex flex-col">
          <label htmlFor={`${id}-file`} className="t-label">Run file</label>
          <input id={`${id}-file`} ref={file} type="file" accept="application/json,.json" className="input input--kiosk" disabled={busy}
            onChange={(event) => setFileChosen(Boolean(event.target.files?.length))} />
        </div>
        {select('athleteId', 'Athlete', athletes.map((athlete) => ({ value: athlete.athlete_id, label: athlete.full_name })))}
        {select('videoSessionId', 'Released video', athleteVideos.map((video) => ({ value: video.video_session_id, label: video.title || video.file_name })))}
        {Array.isArray(names) ? select('behaviourKey', 'Behaviour', names.map((key) => ({ value: key.behaviour_key, label: key.label }))) : null}
        {select('attemptContext', 'What they are doing', CONTEXTS)}
        {select('taskConstraint', 'Task', TASKS)}
      </div>
      {names === 'failed' ? (
        <div>
          <p className={TEXT}>The behaviour names could not be read.</p>
          <button type="button" className="btn btn--tap mt-[var(--s2)]" onClick={() => { setNames(null); void readNames(); }}>Read the behaviour names again</button>
        </div>
      ) : null}
      {form.athleteId && athleteVideos.length === 0 ? <p className={TEXT}>No released video of this athlete is in the library on this page.</p> : null}
      <button type="button" className="btn btn--tap mt-[var(--s3)]" disabled={busy || !ready} onClick={() => void make()}>Make the draft</button>
      {message ? <p role="status" className={TEXT}>{message}</p> : null}
    </div>
  );
}
