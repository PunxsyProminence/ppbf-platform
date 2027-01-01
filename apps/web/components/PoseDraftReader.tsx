'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDay } from '@/src/lib/gymTime';

// THE POSE-DRAFT READER (ALGO-POSE-SLICE-5, 5-A2; docs/current/SHADOW_POSE_LINK_DESIGN.md 5.4, 5.5; plan on #3140).
// A coach watches each chance the pose model marked in a draft and answers Shown or Not shown, blind: while a draft
// is open this draws nothing of the model's readings or anyone else's taps, by its state, whatever an answer carries.
// Once closed, it compares, chance by chance. AI drafts, coaches decide. The list is the page's read (which also holds
// back the Film Study notes on every open draft's video); on any change this asks the page to read it again. Shown and
// Not shown differ by word and icon, not colour. Every control is .btn--tap, the two answers twice it. Wording PROPOSED.
// 5-C: for the organization admin alone (the page decides, the server too), the make form and Withdraw, with a confirm.

export interface PoseDraftRow {
  draftId: string; athleteId: string | null; behaviourKey: string; filmedOn: string;
  state: 'open' | 'closed' | 'stopped' | 'withdrawn'; mayTap: boolean; canTapNow: boolean;
}

/* 'not_here': lock 1, or a platform owner, whom every drafts route refuses. */
export type PoseDraftList =
  | { kind: 'list'; drafts: PoseDraftRow[] }
  | { kind: 'not_here' }
  | { kind: 'refused'; words: string }
  | { kind: 'unreadable' };

interface Chance {
  chance: number; startMs: number; middleMs: number; endMs: number; mine: string | null; taps: { shown: number; notShown: number } | null; reading: string | null;
}
interface DraftView extends PoseDraftRow { videoSessionId: string | null; chances: Chance[] }
interface Panel {
  draftId: string; draft: DraftView | null;
  /** clipRetry: the clip failed, not a 409 refusal, so loading it again can help. */
  clip: string | null; clipError: string; clipLoaded: boolean; clipRetry: boolean;
  /** The server has said this clip may not be used: a link that lands after is dropped, and only Open asks again. */
  barred: boolean;
  /** Per source, list row and draft read: whether the clip was asked for while it showed the draft blocked, until it shows it clear. */
  asked: { row: boolean; read: boolean } | null;
  /** The chance shown, by index; chances.length is the end. */
  at: number;
}
type Closing = { draftId: string; ask: 'confirm' | 'one_reader' | 'withdraw'; words: string };

const DRAFTS = '/api/pilot/coach/behaviour-drafts';
const REFUSAL_STATUSES = new Set([400, 401, 403, 404, 409, 422]);
const BUTTON = 'btn btn--tap';
const BIG_SIZE = { minHeight: 'calc(var(--tap) * 2)', minWidth: '160px' };
const TEXT = 't-body mt-[var(--s2)] text-[color:var(--bone-300)]';
const ANSWER_WORD: Record<string, string> = { occurrence: 'Shown', counterexample: 'Not shown' };
const READING_WORD: Record<string, string> = { shown: 'Shown', not_shown: 'Not shown', cannot_tell: 'Could not tell' };
const SAME_AS: Record<string, string> = { shown: 'occurrence', not_shown: 'counterexample' };

// No clip: a stopped draft, or one the server refused, keeps no playback (R3149-C03). Barred: the draft stopped or its clip
// was lost, or access or a consent was refused (http.ts jsonError sends the code; consent codes name CONSENT). Open asks
// the server again. So does the server's word that the draft is gone or de-identified, which has no code (R3149-C03a).
const NO_CLIP = { clip: null, clipError: '', clipLoaded: false, clipRetry: false, barred: true };
const clipBarred = (status: number, { code, error }: { code?: unknown; error?: unknown }) => status === 401 || status === 403 || status === 404
  || code === 'POSE_DRAFT_STOPPED' || code === 'POSE_DRAFT_CLIP_LOST' || error === 'That draft is not in this gym.' || (typeof code === 'string' && code.includes('CONSENT'));
// Blocked: a coach who may tap it, but its clip or a consent fails a check that can be put right; a maker never is.
const blockedNow = (view?: { mayTap: boolean; canTapNow: boolean } | null) => Boolean(view?.mayTap && !view.canTapNow);
const call = (path: string, init?: RequestInit) => fetch(`${apiBase()}${path}`, { credentials: 'include', ...init });
const patch = (draftId: string, body: unknown) => call(`${DRAFTS}/${encodeURIComponent(draftId)}`, {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const wordsOf = (body: { error?: unknown }, status: number) => (typeof body.error === 'string' && body.error ? body.error : `The server answered ${status}.`);

function Retry({ words, label, onClick }: { words: string; label: string; onClick: () => void }) {
  return <div><p className={TEXT}>{words}</p><button type="button" className={`${BUTTON} mt-[var(--s2)]`} onClick={onClick}>{label}</button></div>;
}

export default function PoseDraftReader({ list, athleteName, onChanged, clipRefusal, mayWithdraw = false, make = null }: {
  list: Exclude<PoseDraftList, { kind: 'not_here' }>;
  /** The roster's name for an athlete, or null: never a raw id. */
  athleteName: (athleteId: string) => string | null;
  /** The page reads the list again (and with it, which notes are held). */
  onChanged: () => void;
  /** The page's own words for a refused playback read. */
  clipRefusal: (response: Response) => Promise<string>;
  /** Withdraw on an open row: the page passes true only for the organization admin. */
  mayWithdraw?: boolean;
  /** The make form, shown only while the latest list read succeeded, and kept mounted from the first one. */
  make?: ReactNode;
}) {
  const headingId = useId();
  // Once a list is read, the make form stays mounted, hidden while a re-read fails, so a make out keeps its guard and its answer.
  const [listSeen, setListSeen] = useState(false);
  if (list.kind === 'list' && !listSeen) setListSeen(true);
  const [names, setNames] = useState<Record<string, string> | 'failed' | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [message, setMessage] = useState('');
  const [closing, setClosing] = useState<Closing | null>(null);
  const [busy, setBusy] = useState(false);
  // Numbered openings: an answer for a draft no longer in the panel is dropped.
  const opening = useRef(0);
  const tapping = useRef(false);
  const closingNow = useRef(false);
  const stopAt = useRef<number | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const namesAsked = useRef(false);
  const reads = useRef(0);
  const clipAsks = useRef(0);

  const readNames = async () => {
    setNames(null);
    try {
      const res = await call('/api/pilot/coach/behaviour-keys');
      const body = (await res.json().catch(() => ({}))) as { keys?: Array<{ behaviour_key: string; label: string }> };
      if (!res.ok || !Array.isArray(body.keys)) throw new Error('unread');
      setNames(Object.fromEntries(body.keys.map((key) => [key.behaviour_key, key.label])));
    } catch {
      setNames('failed');
    }
  };
  const hasRows = list.kind === 'list' && list.drafts.length > 0;
  useEffect(() => {
    if (hasRows && !namesAsked.current) {
      namesAsked.current = true;
      void readNames();
    }
  }, [hasRows]);
  const nameOf = (key: string) => (names && names !== 'failed' ? names[key] ?? null : null);
  // A names read without a listed draft's key counts as unread: the key may be newer than the read (plan section 5).
  const namesShort = names === 'failed' || (names !== null && list.kind === 'list' && list.drafts.some((row) => names[row.behaviourKey] === undefined));
  const describe = (row: PoseDraftRow) => [
    row.athleteId === null ? 'An athlete you cannot see' : athleteName(row.athleteId) ?? 'An athlete whose name could not be read',
    nameOf(row.behaviourKey) ?? 'a behaviour whose name could not be read',
    `filmed ${formatGymDay(row.filmedOn) ?? 'on a day that could not be read'}`,
  ].join(' · ');

  const update = (mine: number, change: (p: Panel) => Panel) => {
    if (mine === opening.current) setPanel((p) => (p ? change(p) : p));
  };

  // Only the newest ask is drawn, so a link asked for before a block cannot land over the fresh ask (R3149-C03b).
  const loadClip = async (videoSessionId: string, mine: number, blocked: boolean) => {
    const ask = ++clipAsks.current;
    const drawn = (p: Panel) => p.barred || ask !== clipAsks.current;
    update(mine, (p) => ({ ...p, clip: null, clipError: '', clipLoaded: false, clipRetry: false, asked: { row: blocked, read: blocked } }));
    try {
      const res = await call(`/api/pilot/video/${encodeURIComponent(videoSessionId)}`);
      if (!res.ok) {
        const words = await clipRefusal(res);
        update(mine, (p) => (drawn(p) ? p : { ...p, clipError: words, clipRetry: res.status !== 409 }));
        return;
      }
      const data = (await res.json()) as { stream_url?: unknown };
      if (typeof data.stream_url !== 'string') throw new Error('no link');
      update(mine, (p) => (drawn(p) ? p : { ...p, clip: data.stream_url as string }));
    } catch {
      update(mine, (p) => (drawn(p) ? p : { ...p, clipError: 'Could not load video', clipRetry: true }));
    }
  };

  // Returns the draft read, or null when it was refused, failed, or answered for a panel since replaced or after a newer
  // read was sent: only the newest is drawn, so an Open's answer cannot land over a Withdraw's (R3149 L-04).
  const readDraft = async (draftId: string, mine: number, at?: number): Promise<DraftView | null> => {
    const read = ++reads.current;
    let words = 'This draft could not be read.';
    try {
      const res = await call(`${DRAFTS}/${encodeURIComponent(draftId)}`, { cache: 'no-store' });
      const body = (await res.json().catch(() => ({}))) as { draft?: DraftView; error?: unknown };
      if (read !== reads.current) return null;
      if (!res.ok) words = wordsOf(body, res.status);
      else if (body.draft && Array.isArray(body.draft.chances) && mine === opening.current) {
        const draft = body.draft;
        const first = draft.chances.findIndex((each) => each.mine === null);
        setPanel((p) => (p ? { ...p, draft, at: at ?? (first < 0 ? 0 : first), ...(draft.state === 'stopped' ? NO_CLIP : {}) } : p));
        return draft;
      }
    } catch { /* No answer: the words above. */ }
    if (read === reads.current && mine === opening.current) {
      setMessage(words);
      setPanel(null);
    }
    return null;
  };

  // Not while a tap or a close is out: its answer belongs to the panel it was sent from.
  const open = async (draftId: string) => {
    if (tapping.current || closingNow.current) return;
    const mine = ++opening.current;
    stopAt.current = null;
    setMessage('');
    setClosing(null);
    setPanel({ draftId, draft: null, clip: null, clipError: '', clipLoaded: false, clipRetry: false, barred: false, asked: null, at: 0 });
    onChanged();
    const draft = await readDraft(draftId, mine);
    if (draft?.videoSessionId && draft.state !== 'stopped') await loadClip(draft.videoSessionId, mine, blockedNow(draft));
  };

  const tap = async (polarity: 'occurrence' | 'counterexample') => {
    const chance = panel?.draft?.chances[panel.at];
    if (!panel || !chance || tapping.current || closingNow.current) return;
    const { draftId, at } = panel;
    const mine = opening.current;
    tapping.current = true;
    setBusy(true);
    setMessage('');
    try {
      const res = await patch(draftId, { action: 'tap', chance: chance.chance, polarity });
      const body = (await res.json().catch(() => ({}))) as { tap?: { polarity?: unknown }; error?: unknown; code?: unknown };
      if (mine !== opening.current) return;
      if (res.ok) {
        const saved = typeof body.tap?.polarity === 'string' ? body.tap.polarity : polarity;
        setPanel((p) => (p?.draft ? {
          ...p, at: at + 1,
          draft: { ...p.draft, chances: p.draft.chances.map((each, i) => (i === at ? { ...each, mine: saved } : each)) },
        } : p));
        return;
      }
      if (!REFUSAL_STATUSES.has(res.status)) throw new Error('unknown');
      if (clipBarred(res.status, body)) update(mine, (p) => ({ ...p, ...NO_CLIP }));
      setMessage(wordsOf(body, res.status));
      onChanged();
      await readDraft(draftId, mine, at);
    } catch {
      if (mine !== opening.current) return;
      setMessage('It is not known whether that tap was saved. Your own answer, as saved, is shown below.');
      await readDraft(draftId, mine, at);
    } finally {
      if (mine === opening.current) {
        tapping.current = false;
        setBusy(false);
      }
    }
  };

  const close = async (evenIfOneReader: boolean) => {
    if (!closing || closingNow.current || tapping.current) return;
    const { draftId } = closing;
    const mine = opening.current;
    closingNow.current = true;
    setBusy(true);
    // Held until the re-read lands, as a tap is, so no press can race its answer (R3149-C04).
    try {
      try {
        const res = await patch(draftId, { action: 'close', evenIfOneReader });
        const body = (await res.json().catch(() => ({}))) as { error?: unknown; code?: unknown; stopped?: unknown };
        if (res.status === 409 && body.code === 'POSE_DRAFT_ONE_READER') {
          setClosing({ draftId, ask: 'one_reader', words: wordsOf(body, res.status) });
          return;
        }
        if (res.ok ? body.stopped === true : clipBarred(res.status, body)) update(mine, (p) => (p.draftId === draftId ? { ...p, ...NO_CLIP } : p));
        setClosing(null);
        setMessage(res.ok ? '' : REFUSAL_STATUSES.has(res.status) ? wordsOf(body, res.status) : 'It is not known whether the draft was closed.');
      } catch {
        setClosing(null);
        setMessage('It is not known whether the draft was closed.');
      }
      onChanged();
      if (panel?.draftId === draftId) await readDraft(draftId, mine, 0);
    } finally {
      closingNow.current = false;
      setBusy(false);
    }
  };

  // Withdraw takes the draft away and frees its clip; the server allows it only before the first tap.
  const withdraw = async () => {
    if (!closing || closingNow.current || tapping.current) return;
    const { draftId } = closing;
    const mine = opening.current;
    closingNow.current = true;
    setBusy(true);
    try {
      try {
        const res = await patch(draftId, { action: 'withdraw' });
        const body = (await res.json().catch(() => ({}))) as { error?: unknown; code?: unknown };
        if (!res.ok && clipBarred(res.status, body)) update(mine, (p) => (p.draftId === draftId ? { ...p, ...NO_CLIP } : p));
        setMessage(res.ok ? 'The draft was withdrawn.' : REFUSAL_STATUSES.has(res.status) ? wordsOf(body, res.status) : 'It is not known whether the draft was withdrawn.');
      } catch {
        setMessage('It is not known whether the draft was withdrawn.');
      }
      setClosing(null);
      onChanged();
      if (panel?.draftId === draftId) await readDraft(draftId, mine, 0);
    } finally {
      closingNow.current = false;
      setBusy(false);
    }
  };

  const play = (from: number, to: number | null) => {
    const element = video.current;
    if (!element) return;
    element.currentTime = from / 1000;
    stopAt.current = to === null ? null : to / 1000;
    if (to === null) element.pause();
    else void Promise.resolve(element.play()).catch(() => undefined);
  };

  const closeButton = (draftId: string) => (
    <button type="button" className={`${BUTTON} mt-[var(--s2)]`} disabled={busy} onClick={() => setClosing({ draftId, ask: 'confirm', words: '' })}>
      Close this draft
    </button>
  );

  // The list is the server's word too (R3149-C03). A refused list, or one where this panel's row has left or left this
  // coach's reach, drops the panel and its link, so no later list brings the clip back without an Open. A row that says
  // stopped takes the clip at once, and the draft is read again. Set while rendering, as React's guide does for a prop
  // that changes; Open clears the stop time.
  const panelRow = panel && list.kind === 'list' ? list.drafts.find((row) => row.draftId === panel.draftId && row.athleteId !== null) : undefined;
  // A move to blocked in the list or a read, even with the other still blocked, drops the clip before paint and asks afresh (R3149-C03b).
  const rowBlocked = blockedNow(panelRow), readBlocked = blockedNow(panel?.draft), blocked = rowBlocked || readBlocked;
  if (panel && (list.kind === 'refused' || (list.kind === 'list' && !panelRow))) setPanel(null);
  else if (panel && panelRow?.state === 'stopped' && !panel.barred) setPanel({ ...panel, ...NO_CLIP });
  else if (panel?.asked && ((panel.asked.row && !rowBlocked) || (panel.asked.read && !readBlocked)))
    setPanel({ ...panel, asked: { row: panel.asked.row && rowBlocked, read: panel.asked.read && readBlocked } });
  // Only a draft already read and drawn as not stopped: while Open's read is out, that read answers (R3149 M-02).
  const stoppedInList = panel?.draft && panelRow?.state === 'stopped' && panel.draft.state !== 'stopped' ? panel.draftId : null;
  useEffect(() => {
    if (stoppedInList) void readDraft(stoppedInList, opening.current);
  }, [stoppedInList]);
  const staleClip = panel?.asked && !panel.barred && ((rowBlocked && !panel.asked.row) || (readBlocked && !panel.asked.read)) ? panel.draft?.videoSessionId ?? null : null;
  useLayoutEffect(() => {
    if (staleClip) void loadClip(staleClip, opening.current, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staleClip]);
  const closingRow = closing && list.kind === 'list' ? list.drafts.find((row) => row.draftId === closing.draftId) : undefined;
  const draft = panel?.draft ?? null;
  const name = draft ? nameOf(draft.behaviourKey) : null;
  const chance = draft && panel ? draft.chances[panel.at] : undefined;
  const canAnswer = Boolean(draft && panel && chance && draft.state === 'open' && draft.mayTap && draft.canTapNow && panel.clipLoaded && name);
  const unanswered = draft ? draft.chances.filter((each) => each.mine === null) : [];

  return (
    <section data-kept="" data-surface="kiosk" aria-labelledby={headingId} className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
      <h2 id={headingId} className="t-eyebrow">Pose drafts</h2>
      {list.kind === 'refused' ? <p className={TEXT}>{list.words}</p> : null}
      {list.kind === 'unreadable' ? <Retry words="Pose drafts could not be read." label="Read pose drafts again" onClick={onChanged} /> : null}
      {list.kind === 'list' && list.drafts.length === 0 ? <p className={TEXT}>No pose drafts for athletes you can see.</p> : null}
      {namesShort ? <Retry words="The behaviour name could not be read." label="Read the names again" onClick={() => void readNames()} /> : null}
      {list.kind === 'list' && list.drafts.length > 0 ? (
        <ul className="mt-[var(--s3)] space-y-[var(--s3)]">
          {list.drafts.map((row) => (
            <li key={row.draftId} className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s3)]">
              <p className="t-body">{`${describe(row)} · ${row.state}`}</p>
              {row.athleteId === null ? closeButton(row.draftId) : (
                <button type="button" className={`${BUTTON} mt-[var(--s2)]`} disabled={busy} onClick={() => void open(row.draftId)}>Open</button>
              )}
              {mayWithdraw && row.athleteId !== null && row.state === 'open' ? (
                // Not while this row's draft is being opened: its re-read would answer instead of Open's (R3149 M-01).
                <button type="button" className={`${BUTTON} mt-[var(--s2)] ml-[var(--s2)]`}
                  disabled={busy || (panel?.draftId === row.draftId && !panel.draft)}
                  onClick={() => setClosing({ draftId: row.draftId, ask: 'withdraw', words: '' })}>
                  Withdraw this draft
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {message ? <p role="status" className={TEXT}>{message}</p> : null}
      {closing?.ask === 'withdraw' ? (
        <div role="group" aria-label="Withdraw this draft" className="mt-[var(--s3)]">
          {closingRow ? <p className="t-body">{describe(closingRow)}</p> : null}
          <p className="t-body">Withdrawing takes this draft away for every coach and frees its clip. It can be done only before anyone has tapped it.</p>
          <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
            <button type="button" className={BUTTON} disabled={busy} onClick={() => void withdraw()}>Withdraw it</button>
            <button type="button" className={BUTTON} disabled={busy} onClick={() => setClosing(null)}>Keep it</button>
          </div>
        </div>
      ) : closing ? (
        <div role="group" aria-label="Close this draft" className="mt-[var(--s3)]">
          {closingRow ? <p className="t-body">{describe(closingRow)}</p> : null}
          <p className="t-body">{closing.ask === 'one_reader' ? closing.words : 'Closing ends this draft for every coach, and no one can tap it again.'}</p>
          <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
            <button type="button" className={BUTTON} disabled={busy} onClick={() => void close(closing.ask === 'one_reader')}>
              {closing.ask === 'one_reader' ? 'Close anyway' : 'Close it'}
            </button>
            <button type="button" className={BUTTON} disabled={busy} onClick={() => setClosing(null)}>Keep it open</button>
          </div>
        </div>
      ) : null}
      {panel ? (
        <div className="mt-[var(--s4)]">
          {!draft ? <p className={TEXT}>Reading the draft.</p> : null}
          {draft && draft.videoSessionId === null ? <p className={TEXT}>This draft&apos;s video is no longer on file, so it cannot be played.</p> : null}
          {panel.clip ? (
            <video
              ref={video} src={panel.clip} controls preload="metadata"
              className="mt-[var(--s3)] w-full max-h-[480px] rounded-[var(--r-sm)] bg-[var(--hide-950)]"
              onLoadedMetadata={() => update(opening.current, (p) => ({ ...p, clipLoaded: true }))}
              onError={() => update(opening.current, (p) => ({ ...p, clipLoaded: false, clipError: 'The clip could not be played.', clipRetry: true }))}
              onTimeUpdate={(event) => {
                if (stopAt.current !== null && event.currentTarget.currentTime >= stopAt.current) {
                  stopAt.current = null;
                  event.currentTarget.pause();
                }
              }}
            >
              <track kind="captions" />
            </video>
          ) : null}
          {panel.clipError && panel.clipRetry && draft?.videoSessionId
            ? <Retry words={panel.clipError} label="Load the clip again" onClick={() => void loadClip(draft.videoSessionId as string, opening.current, blocked)} />
            : panel.clipError ? <p className={TEXT}>{panel.clipError}</p> : null}
          {draft?.state === 'open' && chance ? (
            <div className="mt-[var(--s3)]">
              <p className="t-body">Chance {chance.chance} of {draft.chances.length}</p>
              <p className={TEXT}>{chance.mine ? `Your answer: ${ANSWER_WORD[chance.mine] ?? chance.mine}` : 'You have not answered this chance.'}</p>
              {panel.clipLoaded ? (
                <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
                  <button type="button" className={BUTTON} onClick={() => play(chance.startMs, chance.endMs)}>Play this chance</button>
                  <button type="button" className={BUTTON} onClick={() => play(chance.middleMs, null)}>Pause at the middle</button>
                </div>
              ) : null}
              {!draft.mayTap ? <p className={TEXT}>This draft takes no taps from you.</p>
                : !draft.canTapNow ? <p className={TEXT}>The clip or a consent does not pass a check just now. That can be put right.</p> : null}
              {canAnswer ? (
                <div className="mt-[var(--s3)]">
                  <p className="t-body">{name}</p>
                  <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s3)]">
                    <button type="button" className={`${BUTTON} flex-1`} style={BIG_SIZE} disabled={busy} aria-busy={busy} onClick={() => void tap('occurrence')}>
                      <span aria-hidden="true">✓ </span>Shown
                    </button>
                    <button type="button" className={`${BUTTON} flex-1`} style={BIG_SIZE} disabled={busy} aria-busy={busy} onClick={() => void tap('counterexample')}>
                      <span aria-hidden="true">✗ </span>Not shown
                    </button>
                  </div>
                </div>
              ) : null}
              <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
                <button type="button" className={BUTTON} disabled={busy} onClick={() => setPanel((p) => p && { ...p, at: p.at + 1 })}>
                  <span aria-hidden="true">↷ </span>Skip this chance
                </button>
                {panel.at > 0 ? (
                  <button type="button" className={BUTTON} disabled={busy} onClick={() => setPanel((p) => p && { ...p, at: p.at - 1 })}>
                    <span aria-hidden="true">↶ </span>Back
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {draft?.state === 'open' && !chance ? (
            <div className="mt-[var(--s3)]">
              {unanswered.length === 0 ? <p className="t-body">You have answered every chance.</p> : (
                <>
                  <p className="t-body">No answer from you yet for {unanswered.map((each) => `chance ${each.chance}`).join(', ')}.</p>
                  <button type="button" className={`${BUTTON} mt-[var(--s2)]`} disabled={busy}
                    onClick={() => setPanel((p) => p && { ...p, at: draft.chances.indexOf(unanswered[0]!) })}>
                    Go to chance {unanswered[0]!.chance}
                  </button>
                </>
              )}
              {draft.chances.length > 0 ? (
                <button type="button" className={`${BUTTON} mt-[var(--s2)]`} disabled={busy} onClick={() => setPanel((p) => p && { ...p, at: draft.chances.length - 1 })}>
                  <span aria-hidden="true">↶ </span>Back
                </button>
              ) : null}
            </div>
          ) : null}
          {draft?.state === 'open' ? closeButton(draft.draftId) : null}
          {draft?.state === 'withdrawn' ? <p className={TEXT}>This draft was withdrawn.</p> : null}
          {draft && (draft.state === 'closed' || draft.state === 'stopped') ? (
            <div className="mt-[var(--s3)]">
              <p className="t-body">{name ?? 'A behaviour whose name could not be read'}: each chance of this AI draft, after it closed</p>
              {draft.state === 'stopped' ? (
                <p className={TEXT}>This draft stopped: its video may no longer be used. Taps already made count. The AI draft&apos;s readings are not shown.</p>
              ) : null}
              <ul className="mt-[var(--s2)] space-y-[var(--s2)]">
                {draft.chances.map((each) => {
                  const reading = draft.state === 'closed' ? each.reading : null;
                  const differs = reading !== null && each.mine !== null && SAME_AS[reading] !== undefined && SAME_AS[reading] !== each.mine;
                  return (
                    <li key={each.chance} className="t-body">
                      {`Chance ${each.chance}: you, ${each.mine ? ANSWER_WORD[each.mine] ?? each.mine : 'no answer'}`}
                      {each.taps ? ` · coaches, ${each.taps.shown} shown, ${each.taps.notShown} not shown` : ''}
                      {reading !== null ? ` · AI draft, ${READING_WORD[reading] ?? reading}` : ''}
                      {differs ? ' · differs' : ''}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
      {make && listSeen ? <div hidden={list.kind !== 'list'}>{make}</div> : null}
    </section>
  );
}
