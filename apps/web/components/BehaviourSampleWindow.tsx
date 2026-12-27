'use client';

import { type FormEvent, useId, useRef, useState } from 'react';

import BehaviourNameAdd, { type AddedBehaviourName } from '@/components/BehaviourNameAdd';
import BehaviourNameDirection from '@/components/BehaviourNameDirection';
import BehaviourNameRetire from '@/components/BehaviourNameRetire';
import { apiBase } from '@/lib/apiBase';

// A SAMPLED WINDOW on one athlete, from the live session screen (PATTERN-1f; PunxsyProminence/ppbf-platform#2082).
// A coach watching one behaviour taps Shown or Not shown once per chance; each tap is a behaviour
// report (PATTERN-1e routes, app/api/pilot/coach/behaviour-windows). Opened from the class that is
// running, on an athlete marked present (Q5 A); the task is set once and the cause is left unsaid
// (Q3 A); ten chances unless set, closable early (Q7 A); "Change last tap" flips the coach's own
// last tap, as a revision (Q8 A). A coach who joins, or comes back to, a window starts at the chance
// the count stands at (Overwatch 7084899452 point 2) and sees no one else's taps (Q2 A); from there
// each of their taps moves them on one chance. "Skip this chance" (Jason 2026-11-22, "yes add it";
// Overwatch 7088785576 on #2082) moves this coach's own count on one with no answer saved, for an
// attempt they missed, so their later taps stay paired with the right attempts. It is held on this
// screen only: a skip sends nothing, so a coach who comes back starts where the count stands.
// "Undo skip" (Overwatch 7093381575, inside the same "yes add it") moves back one chance, offered
// only while this coach has made no save since the skip: a stray skip would otherwise mis-pair every
// later tap.
//
// JOINING A COLLEAGUE (SHADOW-JOIN-1; audit SIA-18). The Join list is the gym's open windows on this athlete,
// whoever opened them, not only this session's. Without a runId (ColleagueBehaviourWindows, on the class
// screen) a coach joins with no session of their own: nothing is opened, added or closed there, and the
// joining coach's taps go through the same route as any other, filed under the window's own session. The
// class screen shows that block only while the coach has no live session, so one window never has two panels.
//
// WHAT IT SHOWS. Only what this coach tapped: x shown of n. No tier, label or bar (Q6, LL-Q2), and
// nothing of another coach. Staff only, like the routes it calls. Shown and Not shown differ by word
// and icon, not colour. Gym-floor sizes: every button takes the sheet's tap floor (.btn--tap) and
// the two tap buttons twice it, inline, because a utility class cannot beat .btn; the live screen
// is a kiosk surface, which sets --t-md on every control. It reads nothing until the coach opens it.
// A read that failed says so; it is never "none". Wording PROPOSED.

const CONTEXTS: Array<{ value: string; label: string }> = [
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
const TASKS: Array<{ value: string; label: string }> = [
  { value: 'controlled', label: 'Controlled' },
  { value: 'constrained_live', label: 'Constrained live' },
  { value: 'live', label: 'Live' },
];

// The routes' own refusals: the server said no and saved nothing.
const REFUSAL_STATUSES = new Set([400, 401, 403, 404, 409, 422]);
/** One row of the gym list: an open window and the athlete's name. */
type GymRow = WindowRow & { athlete_name: string };
const BUTTON = 'btn btn--tap';
// The open route's words for a name that is not active (behaviourSampleWindows.ts).
const NOT_ACTIVE = 'That behaviour name is not on the active list.';
// The two tap buttons: twice --tap tall and at least 160px wide (the plan's floor for a tablet).
const BIG_SIZE = { minHeight: 'calc(var(--tap) * 2)', minWidth: '160px' };
const WINDOWS = '/api/pilot/coach/behaviour-windows';
const GYM_WINDOWS = `${WINDOWS}?open=gym`;

type Polarity = 'occurrence' | 'counterexample';
interface BehaviourName extends AddedBehaviourName { skill_id?: string }
interface WindowRow {
  window_id: string; athlete_id: string; behaviour_key: string; context_kind: string; context_id: string;
  task_constraint: string; chances: number; closed_at: string | null;
}
interface Tap { chance: number; polarity: Polarity }
type View =
  | { state: 'closed' }
  | { state: 'loading' }
  | { state: 'unavailable'; what: string; windowId?: string; names?: BehaviourName[] }
  | { state: 'choose'; names: BehaviourName[]; open: WindowRow[]; skillCodes: string[] }
  | { state: 'window'; names: BehaviourName[]; window: WindowRow; next: number; taps: Tap[] };

const call = (path: string, init?: RequestInit) => fetch(`${apiBase()}${path}`, { credentials: 'include', ...init });
const jsonBody = (body: unknown): RequestInit => ({ headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const wordOf = (list: Array<{ value: string; label: string }>, value: string) => list.find((item) => item.value === value)?.label ?? value;
// A name is shown with the skill it sits under: the same words under two skills are two names.
const shownName = (name: BehaviourName) => (name.skill_id ? `${name.label} (${name.skill_id})` : name.label);
const contextOf = (row: WindowRow) => (row.context_kind === 'context' ? wordOf(CONTEXTS, row.context_id)
  : row.context_kind === 'drill' ? 'a library drill' : 'a plan block');
const polarityWord = (polarity: Polarity) => (polarity === 'occurrence' ? 'Shown' : 'Not shown');

async function reasonOf(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === 'string' ? body.error : `the server answered ${response.status}`;
}

export default function BehaviourSampleWindow({ runId, athleteId, athleteName, onRefused, onUnsaved, onGymRead, listedRows, onGone }: {
  /** The coach's own live session, where a window can be opened. Absent: join only. */
  runId?: string;
  athleteId: string;
  athleteName: string;
  /** Told when a read or a save is refused as signed out or not allowed. */
  onRefused?: (saving: boolean) => void;
  /** Told the words when a save is refused or its outcome is unknown (this panel may be gone by then), '' when one lands. */
  onUnsaved?: (words: string) => void;
  /** Called before this panel reads the gym list; what it returns takes that read's answer. */
  onGymRead?: () => (rows: GymRow[]) => void;
  /** This athlete's windows in the last gym answer the block accepted: what a join-only panel lists. */
  listedRows?: WindowRow[];
  /** Told that the server answered this panel's window as not found: it may be an athlete out of reach. */
  onGone?: () => void;
}) {
  const [view, setView] = useState<View>({ state: 'closed' });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  // A Join read is out: the window it brings replaces the add-a-name form, so no name is saved meanwhile.
  const [joining, setJoining] = useState(false);
  // The one rule for a direction shown as stored: it came from a good read, or from a save the server answered
  // with its row. Any other outcome of a save may have changed what is stored, so from that moment the list is
  // unconfirmed, until a read asked for since then succeeds. `asked` numbers those moments.
  const [unconfirmed, setUnconfirmed] = useState(false);
  const asked = useRef(0);
  const doubtNames = () => {
    asked.current += 1;
    setUnconfirmed(true);
  };
  // The last tap this coach made on this screen: what "Change last tap" flips. Forgotten whenever it
  // is not known which tap is the coach's last (a lost answer, another window, a reload).
  const [lastTap, setLastTap] = useState<Tap | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  // Skips made since this coach's last save, on this screen: what "Undo skip" may take back.
  const [skips, setSkips] = useState(0);
  const [form, setForm] = useState({ behaviourKey: '', context: 'session', task: 'controlled', chances: '10' });
  // Each opening of the panel is a new generation: an answer for a panel since hidden is dropped.
  const generation = useRef(0);
  const id = useId();

  const show = (seen: number, next: View) => {
    if (seen === generation.current) setView(next);
  };

  // Signed out, or no longer allowed: whoever holds this panel takes the names off the screen.
  const refused = (response: Response, saving: boolean) => {
    if (!onRefused || (response.status !== 401 && response.status !== 403)) return false;
    onRefused(saving);
    return true;
  };

  const readList = async (seen: number) => {
    setJoining(false);
    const mine = asked.current;
    show(seen, { state: 'loading' });
    const failed: View = { state: 'unavailable', what: 'The behaviour names or the open windows' };
    // A refusal is acted on as soon as its own answer arrives, whatever the other request does.
    const answered = (request: Promise<Response>) => request.then((response) => {
      refused(response, false);
      return response;
    });
    const listed = onGymRead?.();
    try {
      const [keys, windowsBody] = await Promise.all([
        answered(call('/api/pilot/coach/behaviour-keys')),
        answered(call(GYM_WINDOWS)).then(async (response) => {
          const body = response.ok ? ((await response.json().catch(() => null)) as { windows?: unknown } | null) : null;
          if (Array.isArray(body?.windows)) listed?.(body.windows as GymRow[]);
          return body;
        }),
      ]);
      const keysBody = keys.ok ? ((await keys.json().catch(() => null)) as { keys?: unknown; skillCodes?: unknown } | null) : null;
      if (!Array.isArray(keysBody?.keys) || !Array.isArray(windowsBody?.windows)) {
        show(seen, failed);
        return;
      }
      const names = keysBody.keys as BehaviourName[];
      // A read since replaced (hidden and opened again) must not take back the name picked since.
      if (seen === generation.current) {
        setForm((now) => ({ ...now, behaviourKey: names.find((name) => name.status === 'active')?.behaviour_key ?? '' }));
      }
      const skillCodes = Array.isArray(keysBody.skillCodes) ? (keysBody.skillCodes as string[]) : [];
      const open = (windowsBody.windows as WindowRow[]).filter((row) => row.athlete_id === athleteId);
      if (seen === generation.current) setUnconfirmed(mine !== asked.current);
      show(seen, { state: 'choose', names, open, skillCodes });
    } catch {
      show(seen, failed);
    }
  };

  // The names are read again and the list changes in place, so nothing else on the screen moves. A save the
  // server answered puts its row on the list first, picked for the next window; with no such row the list is
  // unconfirmed until this read lands. Answers whether it did.
  const readNames = async (saved?: AddedBehaviourName): Promise<boolean> => {
    const seen = generation.current;
    if (saved) {
      const held = (names: BehaviourName[]) => (names.some((name) => name.behaviour_key === saved.behaviour_key)
        ? names.map((name) => (name.behaviour_key === saved.behaviour_key ? { ...name, ...saved } : name)) : [...names, saved]);
      setView((now) => (now.state !== 'choose' ? now : { ...now, names: held(now.names) }));
      setForm((now) => ({ ...now, behaviourKey: saved.behaviour_key }));
      asked.current += 1;
    } else {
      doubtNames();
    }
    const mine = asked.current;
    let read: BehaviourName[] | null = null;
    try {
      const response = await call('/api/pilot/coach/behaviour-keys');
      const body = response.ok ? ((await response.json()) as { keys?: unknown }) : null;
      if (Array.isArray(body?.keys)) read = body.keys as BehaviourName[];
    } catch {
      // Unread: the list stays as it is, and unconfirmed if it was.
    }
    // Hidden since, or something was saved after this read was asked for: it says nothing about now.
    if (read === null || seen !== generation.current || mine !== asked.current) return false;
    const names = read;
    setView((now) => (now.state !== 'choose' ? now : { ...now, names }));
    // The pick is kept while it is still an active name; otherwise it is the one the picker falls back to showing.
    setForm((now) => (names.some((name) => name.behaviour_key === now.behaviourKey && name.status === 'active') ? now
      : { ...now, behaviourKey: names.find((name) => name.status === 'active')?.behaviour_key ?? '' }));
    setUnconfirmed(false);
    return true;
  };

  // A name just retired leaves the picker at once, whether or not the read that follows lands.
  const nameRetired = async (retired: AddedBehaviourName) => {
    setView((now) => (now.state !== 'choose' ? now : {
      ...now, names: now.names.map((name) => (name.behaviour_key === retired.behaviour_key ? { ...name, ...retired } : name)),
    }));
    setForm((now) => (now.behaviourKey !== retired.behaviour_key ? now : {
      ...now,
      behaviourKey: view.state === 'choose'
        ? view.names.find((name) => name.status === 'active' && name.behaviour_key !== retired.behaviour_key)?.behaviour_key ?? '' : '',
    }));
    await readNames();
  };

  const readNamesAgain = async (): Promise<boolean> => {
    setBusy(true);
    try {
      return await readNames();
    } finally {
      setBusy(false);
    }
  };

  // keepNext: the coach is mid-window, so they keep their place (moved on past any tap of theirs the
  // read shows there). Without it they are joining: they start where the count stands.
  const readWindow = async (seen: number, windowId: string, names: BehaviourName[], keepNext?: number) => {
    try {
      const response = await call(`${WINDOWS}/${encodeURIComponent(windowId)}`);
      if (refused(response, false)) return;
      if (response.status === 404 && onGone) {
        onGone();
        return;
      }
      const body = response.ok ? ((await response.json().catch(() => null)) as Record<string, unknown> | null) : null;
      if (!body?.window || typeof body.currentChance !== 'number' || !Array.isArray(body.myTaps)) throw new Error('unreadable');
      const taps = body.myTaps as Tap[];
      const ownNext = Math.max(0, ...taps.map((tap) => tap.chance)) + 1;
      const next = keepNext === undefined ? body.currentChance : Math.max(keepNext, ownNext);
      show(seen, { state: 'window', names, window: body.window as WindowRow, next, taps });
    } catch {
      show(seen, { state: 'unavailable', what: 'This window', windowId, names });
    }
  };

  // Each Join is a new generation, so only the latest choice can land (Codex P2 on #2120).
  const join = async (windowId: string, names: BehaviourName[]) => {
    generation.current += 1;
    setLastTap(null);
    setConfirmClose(false);
    setSkips(0);
    setMessage('');
    setJoining(true);
    await readWindow(generation.current, windowId, names);
  };

  const open = async (event: FormEvent) => {
    event.preventDefault();
    if (view.state !== 'choose' || runId === undefined) return;
    // A new generation: a Join read still in flight cannot land over this open (review of 2b).
    generation.current += 1;
    const seen = generation.current;
    // Words and state for this panel only: dropped once the coach has hidden it or chosen again.
    const live = () => seen === generation.current;
    setBusy(true);
    // This open drops any Join still out.
    setJoining(false);
    setSkips(0);
    setMessage('Saving…');
    try {
      const response = await call(WINDOWS, {
        method: 'POST',
        ...jsonBody({
          athleteId, behaviourKey: form.behaviourKey, sessionRunId: runId, attemptContext: form.context,
          taskConstraint: form.task, chances: Number(form.chances),
        }),
      });
      if (response.ok) {
        // The answer may be a window another coach opened first, which this coach joins (one open
        // window per athlete and behaviour, PATTERN-2a): read it as Join does, so the coach starts
        // where the count stands and sees their own taps, not chance 1.
        const body = (await response.json()) as { window: WindowRow };
        if (live()) setLastTap(null);
        if (live()) setConfirmClose(false);
        if (live()) setMessage('');
        try {
          await readWindow(seen, body.window.window_id, view.names);
        } finally {
          setBusy(false);
        }
        return;
      }
      if (REFUSAL_STATUSES.has(response.status)) {
        const reason = await reasonOf(response);
        if (live()) setMessage(`Not opened: ${reason}`);
        // The name picked was retired since the list was read: read the names, so it leaves the picker.
        if (live() && reason === NOT_ACTIVE) await readNames();
        setBusy(false);
        return;
      }
      if (live()) setMessage(`It is not known whether the window was opened (${response.status}); reading the list again.`);
    } catch {
      if (live()) setMessage('It is not known whether the window was opened; reading the list again.');
    }
    try {
      await readList(seen);
    } finally {
      setBusy(false);
    }
  };

  const send = async (body: { action: string; chance?: number; polarity?: Polarity }, what: string) => {
    if (view.state !== 'window') return;
    const current = view;
    const seen = generation.current;
    const live = () => seen === generation.current;
    setBusy(true);
    setSkips(0);
    setMessage('Saving…');
    try {
      const response = await call(`${WINDOWS}/${encodeURIComponent(current.window.window_id)}`, { method: 'PATCH', ...jsonBody(body) });
      if (refused(response, true)) return;
      if (response.ok) {
        onUnsaved?.('');
        const answer = (await response.json()) as { tap?: Tap; window?: WindowRow };
        if (live()) setConfirmClose(false);
        if (answer.window) {
          if (live()) setMessage('');
          show(seen, { ...current, window: answer.window });
        } else if (answer.tap) {
          const tap = answer.tap;
          if (live()) setLastTap(tap);
          if (live()) setMessage(`Saved: chance ${tap.chance}, ${polarityWord(tap.polarity)}.`);
          const next = body.action === 'tap' ? tap.chance + 1 : current.next;
          show(seen, { ...current, next, taps: [...current.taps.filter((mine) => mine.chance !== tap.chance), tap] });
        }
        setBusy(false);
        return;
      }
      if (REFUSAL_STATUSES.has(response.status)) {
        const words = `Not saved: ${await reasonOf(response)}`;
        if (live()) setMessage(words);
        onUnsaved?.(words);
        if (response.status === 404 && onGone) {
          onGone();
          return;
        }
      } else {
        onUnsaved?.(`It is not known whether the ${what} was saved.`);
        if (live()) setLastTap(null);
        if (live()) setMessage(`It is not known whether the ${what} was saved (${response.status}); reading the window again.`);
      }
    } catch {
      onUnsaved?.(`It is not known whether the ${what} was saved.`);
      if (live()) setLastTap(null);
      if (live()) setMessage(`It is not known whether the ${what} was saved; reading the window again.`);
    }
    // Held until the re-read settles (Codex P1 on #2120): a tap that did commit must not be sent
    // again on the old chance while the read is slow.
    try {
      await readWindow(seen, current.window.window_id, current.names, current.next);
    } finally {
      setBusy(false);
    }
  };

  // No request: the chance gets no answer from this coach, and their place moves on one (2b).
  const skip = () => {
    if (view.state !== 'window' || busy) return;
    setConfirmClose(false);
    setMessage(`Skipped chance ${view.next}: nothing saved for it. A skip is kept on this screen only.`);
    setSkips((count) => count + 1);
    setView({ ...view, next: view.next + 1 });
  };

  // Back one chance, only over a skip made since this coach's last save (Overwatch 7093381575).
  const undoSkip = () => {
    if (view.state !== 'window' || busy || skips === 0) return;
    setConfirmClose(false);
    setMessage(`Back to chance ${view.next - 1}: the skip is undone.`);
    setSkips((count) => count - 1);
    setView({ ...view, next: view.next - 1 });
  };

  const nameOf = (names: BehaviourName[], key: string) => {
    const found = names.find((name) => name.behaviour_key === key);
    return found ? shownName(found) : 'A behaviour';
  };
  const panelId = `${id}-panel`;
  const working = view.state === 'window' ? view : null;
  const asksDirection = runId !== undefined && view.state === 'choose'
    ? view.names.find((name) => name.behaviour_key === form.behaviourKey && name.improvement_direction !== undefined) : undefined;
  const shown = working ? working.taps.filter((tap) => tap.polarity === 'occurrence').length : 0;

  return (
    <div className="mt-[var(--s2)]">
      <button
        type="button"
        className={`${BUTTON} btn--ghost`}
        aria-expanded={view.state !== 'closed'}
        aria-controls={panelId}
        onClick={() => {
          generation.current += 1;
          setMessage('');
          setConfirmClose(false);
          setSkips(0);
          if (view.state === 'closed') void readList(generation.current);
          else setView({ state: 'closed' });
        }}
      >
        {/* Join only has no roster row above it, so the athlete's name is on the button itself. */}
        {runId === undefined ? `${view.state === 'closed' ? 'Join on' : 'Hide'} ${athleteName}` : view.state === 'closed' ? 'Watch a behaviour' : 'Hide'}
        {runId !== undefined ? (
          <span className="sr-only">{view.state === 'closed' ? ` for ${athleteName}` : ` the behaviour window for ${athleteName}`}</span>
        ) : null}
      </button>

      {view.state !== 'closed' ? (
        <div id={panelId} className="mt-[var(--s3)] space-y-[var(--s3)] text-[length:var(--t-md)]">
          {view.state === 'loading' ? <p>Reading the behaviour names and the open windows&hellip;</p> : null}

          {view.state === 'unavailable' ? (
            <>
              <p>{`${view.what} could not be read just now.`}</p>
              <button type="button" className={BUTTON} onClick={() => {
                const { windowId, names } = view;
                if (windowId && names) void readWindow(generation.current, windowId, names);
                else void readList(generation.current);
              }}>Read again</button>
            </>
          ) : null}

          {view.state === 'choose' ? (
            <>
              {(listedRows ?? view.open).length > 0 ? (
                <ul className="space-y-[var(--s2)]" aria-label={`Open windows on ${athleteName}`}>
                  {(listedRows ?? view.open).map((row) => (
                    <li key={row.window_id}>
                      <button type="button" className={BUTTON} disabled={busy} onClick={() => void join(row.window_id, view.names)}>
                        {`Join: ${nameOf(view.names, row.behaviour_key)} (${wordOf(TASKS, row.task_constraint)}, ${contextOf(row)}, ${row.chances} chances)`}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {runId === undefined ? (
                (listedRows ?? view.open).length === 0 ? <p>{`No window is open on ${athleteName} now.`}</p> : null
              ) : view.names.some((name) => name.status === 'active') ? (
                <form className="flex flex-wrap items-end gap-[var(--s3)]" onSubmit={(event) => void open(event)}>
                  <div className="flex flex-col"><label htmlFor={`${id}-name`}>Behaviour</label>
                    <select id={`${id}-name`} className="select input--kiosk" value={form.behaviourKey} disabled={busy}
                      onChange={(event) => setForm({ ...form, behaviourKey: event.target.value })}>
                      {view.names.filter((name) => name.status === 'active').map((name) => (
                        <option key={name.behaviour_key} value={name.behaviour_key}>{shownName(name)}</option>
                      ))}
                    </select>
                  </div>
                  <div className="flex flex-col"><label htmlFor={`${id}-context`}>What they are doing</label>
                    <select id={`${id}-context`} className="select input--kiosk" value={form.context}
                      onChange={(event) => setForm({ ...form, context: event.target.value })}>
                      {CONTEXTS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </select>
                  </div>
                  <div className="flex flex-col"><label htmlFor={`${id}-task`}>Task</label>
                    <select id={`${id}-task`} className="select input--kiosk" value={form.task}
                      onChange={(event) => setForm({ ...form, task: event.target.value })}>
                      {TASKS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </select>
                  </div>
                  <div className="flex flex-col"><label htmlFor={`${id}-chances`}>Chances</label>
                    <input id={`${id}-chances`} className="input input--kiosk" type="number" min={1} max={50} value={form.chances}
                      onChange={(event) => setForm({ ...form, chances: event.target.value })} />
                  </div>
                  <button type="submit" className={BUTTON} disabled={busy} aria-busy={busy}>Open the window</button>
                </form>
              ) : unconfirmed ? null : (
                <p>This gym has no active behaviour name yet, so a window cannot be opened.</p>
              )}
              {/* Only for a name the read gave a direction, or a null, for: an answer without the field says nothing. */}
              {asksDirection ? (
                <BehaviourNameDirection key={asksDirection.behaviour_key} name={asksDirection} shownAs={shownName(asksDirection)} unconfirmed={unconfirmed}
                  busy={busy || joining} onBusy={setBusy} onSaved={readNames} onListMoved={readNames} onUncertain={doubtNames} onReadAgain={readNamesAgain} onRetiredElsewhere={setMessage} />
              ) : runId !== undefined && unconfirmed ? (
                <div className="space-y-[var(--s2)]">
                  <p>The list of behaviour names may be out of date.</p>
                  <button type="button" className={`${BUTTON} btn--ghost`} disabled={busy} aria-busy={busy} onClick={() => void readNamesAgain()}>Read it again</button>
                </div>
              ) : null}
              {/* Offered to whoever is offered the add; it stays mounted so its answer outlives the name's place on the picker. */}
              {runId !== undefined && view.skillCodes.length > 0 ? (
                <BehaviourNameRetire name={view.names.find((name) => name.behaviour_key === form.behaviourKey && name.status === 'active')}
                  shownAs={shownName} busy={busy || joining} onBusy={setBusy} onRetired={nameRetired} onListMoved={readNames}
                  onUncertain={doubtNames} unconfirmed={unconfirmed} />
              ) : null}
              {runId !== undefined && view.skillCodes.length > 0 ? <BehaviourNameAdd skillCodes={view.skillCodes} busy={busy || joining} onBusy={setBusy} onAdded={readNames} onListMoved={readNames} onUncertain={doubtNames} unconfirmed={unconfirmed} /> : null}
            </>
          ) : null}

          {working ? (
            <>
              <p className="font-semibold">
                {`${nameOf(working.names, working.window.behaviour_key)}: ${athleteName} (${wordOf(TASKS, working.window.task_constraint)}, ${contextOf(working.window)})`}
              </p>
              {working.window.closed_at ? (
                <p>This window is closed.</p>
              ) : working.next > working.window.chances ? (
                <p>No chances left: the window is full.</p>
              ) : (
                <>
                  <p className="font-semibold">{`Chance ${working.next} of ${working.window.chances}`}</p>
                  <div className="flex flex-wrap gap-[var(--s4)]">
                    <button type="button" className="btn flex-1" style={BIG_SIZE} disabled={busy} aria-busy={busy}
                      onClick={() => void send({ action: 'tap', chance: working.next, polarity: 'occurrence' }, 'tap')}>
                      <span aria-hidden="true">✓ </span>Shown
                      <span className="sr-only">{` for ${athleteName}, chance ${working.next}`}</span>
                    </button>
                    <button type="button" className="btn flex-1" style={BIG_SIZE} disabled={busy} aria-busy={busy}
                      onClick={() => void send({ action: 'tap', chance: working.next, polarity: 'counterexample' }, 'tap')}>
                      <span aria-hidden="true">✗ </span>Not shown
                      <span className="sr-only">{` for ${athleteName}, chance ${working.next}`}</span>
                    </button>
                  </div>
                  <button type="button" className={`${BUTTON} btn--ghost`} disabled={busy} aria-busy={busy} onClick={skip}>
                    <span aria-hidden="true">↷ </span>Skip this chance
                    <span className="sr-only">{` (chance ${working.next}, nothing saved)`}</span>
                  </button>
                </>
              )}
              {!working.window.closed_at && skips > 0 ? (
                <button type="button" className={`${BUTTON} btn--ghost`} disabled={busy} aria-busy={busy} onClick={undoSkip}>
                  <span aria-hidden="true">↶ </span>Undo skip
                  <span className="sr-only">{` (back to chance ${working.next - 1})`}</span>
                </button>
              ) : null}
              {!working.window.closed_at && lastTap ? (
                <button type="button" className={`${BUTTON} btn--ghost`} disabled={busy} aria-busy={busy}
                  onClick={() => void send({ action: 'change_last', polarity: lastTap.polarity === 'occurrence' ? 'counterexample' : 'occurrence' }, 'change')}>
                  {`Change last tap (chance ${lastTap.chance}) to ${polarityWord(lastTap.polarity === 'occurrence' ? 'counterexample' : 'occurrence')}`}
                </button>
              ) : null}
              <p>{working.taps.length === 0 ? 'You: no taps yet' : `You: ${shown} shown of ${working.taps.length} tapped`}</p>
              {runId !== undefined && !working.window.closed_at && !confirmClose ? (
                <button type="button" className={`${BUTTON} btn--ghost`} disabled={busy} onClick={() => setConfirmClose(true)}>
                  Close the window
                </button>
              ) : null}
              {!working.window.closed_at && confirmClose ? (
                <div className="space-y-[var(--s2)]">
                  <p>Closing ends this window for every coach, and it cannot be opened again.</p>
                  <div className="flex flex-wrap gap-[var(--s3)]">
                    <button type="button" className={BUTTON} disabled={busy} aria-busy={busy} onClick={() => void send({ action: 'close' }, 'close')}>
                      Yes, close it
                    </button>
                    <button type="button" className={`${BUTTON} btn--ghost`} disabled={busy} onClick={() => setConfirmClose(false)}>
                      Keep it open
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}

          <p role="status">{message}</p>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The gym's open windows, athlete by athlete, for a coach to join a colleague's with no session of their own
 * (SHADOW-JOIN-1). It reads nothing until asked. A read that failed says so; it is never "none", and the names
 * already listed stay. Every gym read that succeeds, a panel's own included, lists what the server answered,
 * the later-asked one winning: an athlete still in it keeps their window, place and skips; one no longer in it
 * is taken off. A window answered as not found takes its athlete off and the list is read again. A refusal as
 * signed out or not allowed, to the block or to any athlete's panel, takes every name off.
 */
export function ColleagueBehaviourWindows() {
  const [rows, setRows] = useState<GymRow[] | null>(null);
  const athletes = rows && [...new Map(rows.map((row) => [row.athlete_id, row])).values()];
  // Set while a refusal has the names off: nothing but the coach's own press reads the list then.
  const cleared = useRef(false);
  const [failed, setFailed] = useState(false);
  const [noneOpen, setNoneOpen] = useState(false);
  const [reading, setReading] = useState(false);
  const [refusal, setRefusal] = useState('');
  // The last save that did not land, shown here only once its athlete's panel has gone.
  const [unsaved, setUnsaved] = useState<{ athleteId: string; words: string; gone: boolean } | null>(null);
  // One order for gym reads and removals: an answer asked for before the last one applied, a refusal or a
  // removal is dropped, so it cannot put a name back.
  const asked = useRef(0);
  const applied = useRef(0);
  const headingId = useId();

  // A refused save's own line is kept apart from the refusal's, so a later refusal cannot replace it.
  const takeNamesOff = (unsavedOn: string | null) => {
    applied.current = ++asked.current;
    cleared.current = true;
    setRows(null);
    if (unsavedOn !== null) setUnsaved({ athleteId: unsavedOn, words: 'Not saved: this screen is signed out or not allowed.', gone: true });
    setRefusal('This screen is signed out or not allowed, so the names were taken off.');
  };

  const gymRead = () => {
    const ticket = ++asked.current;
    return (answer: GymRow[]) => {
      if (ticket < applied.current) return;
      applied.current = ticket;
      setFailed(false);
      setNoneOpen(answer.length === 0);
      setRows(answer);
    };
  };

  const read = async () => {
    cleared.current = false;
    setReading(true);
    setFailed(false);
    setRefusal('');
    const listed = gymRead();
    const ticket = asked.current;
    try {
      const response = await call(GYM_WINDOWS);
      if (response.status === 401 || response.status === 403) {
        applied.current = ++asked.current;
        cleared.current = true;
        setRows(null);
        setFailed(true);
      } else {
        const body = response.ok ? ((await response.json()) as { windows?: unknown }) : null;
        if (!Array.isArray(body?.windows)) throw new Error('unreadable');
        listed(body.windows as GymRow[]);
      }
    } catch {
      if (ticket >= applied.current) setFailed(true);
    }
    setReading(false);
  };

  const remove = (athleteId: string) => {
    applied.current = ++asked.current;
    setRows((now) => now?.filter((row) => row.athlete_id !== athleteId) ?? null);
    setUnsaved((now) => (now?.athleteId === athleteId ? { ...now, gone: true } : now));
    if (!cleared.current) void read();
  };

  return (
    <section aria-labelledby={headingId} className="mt-[var(--s6)] text-[length:var(--t-md)]">
      <h2 id={headingId} className="font-semibold">Open behaviour windows</h2>
      <p>Join a window open in a running session. Your taps are your own.</p>
      <button type="button" className={`${BUTTON} btn--ghost mt-[var(--s2)]`} disabled={reading} aria-busy={reading} onClick={() => {
        setUnsaved(null);
        void read();
      }}>
        {athletes === null && !failed ? 'Show open windows' : 'Read the open windows again'}
      </button>
      <div role="status">
        {refusal ? <p>{refusal}</p> : null}
        {unsaved && (unsaved.gone || !athletes?.some((athlete) => athlete.athlete_id === unsaved.athleteId))
          ? <p>{athletes?.some((athlete) => athlete.athlete_id === unsaved.athleteId)
            ? unsaved.words : `${unsaved.words} That athlete is no longer listed.`}</p> : null}
        {failed ? <p>The open windows could not be read just now.</p> : null}
        {!failed && noneOpen && athletes !== null ? <p>No window was open when this was read.</p> : null}
      </div>
      {athletes?.map((athlete) => (
        <BehaviourSampleWindow key={athlete.athlete_id} athleteId={athlete.athlete_id} athleteName={athlete.athlete_name} onRefused={(saving) => takeNamesOff(saving ? athlete.athlete_id : null)}
          listedRows={rows?.filter((row) => row.athlete_id === athlete.athlete_id)}
          onGymRead={gymRead} onGone={() => remove(athlete.athlete_id)}
          onUnsaved={(words) => setUnsaved((now) => (words ? { athleteId: athlete.athlete_id, words, gone: false }
            : now?.athleteId === athlete.athlete_id ? null : now))} />
      ))}
    </section>
  );
}
