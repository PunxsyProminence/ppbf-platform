'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';

import { apiBase } from '@/lib/apiBase';
import { useSaidInSight } from './useSaidInSight';
import { useRereadOnReturn } from './useRereadOnReturn';
import { formatGymDay } from '@/src/lib/gymTime';
import { timedTestChanges, type TimedChange, type TimedReading } from '@/src/lib/timedTestChange';

/*
 * Speed and change-of-direction tests for ONE athlete (lane ATHL-1, CAP-D-005;
 * docs/current/ATHL1_PLAN.md): a coach records a 10-m sprint, 505 or 4 x 10 m shuttle time
 * with how it was timed, and reads that athlete's own times back, each beside the one before it
 * as a plain difference in seconds. No score, ranking, average, "best", or better/worse word
 * (Jason's Q3 = A: times only). Mounted by app/coach/assessments/page.tsx, keyed by athlete.
 */

interface TimedProtocol {
  protocol_id: string;
  name: string;
  summary: string;
  equipment: string;
  sided: boolean;
  best_of: number;
  max_seconds: number;
}

interface Choice {
  id: string;
  label: string;
}

interface Entry extends TimedReading {
  kind: string;
  assessor_role: string | null;
  note: string;
}

interface Payload {
  timed_protocols: TimedProtocol[];
  timing_methods: Choice[];
  history: Entry[];
  history_truncated: boolean;
}

async function fetchTimed(athleteId: string): Promise<Payload | null> {
  try {
    const response = await fetch(
      `${apiBase()}/api/pilot/coach/assessments?athlete_id=${encodeURIComponent(athleteId)}`,
      { method: 'GET', credentials: 'include' },
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as Partial<Payload>;
    if (!Array.isArray(payload.timed_protocols) || !Array.isArray(payload.timing_methods) || !Array.isArray(payload.history)) {
      return null;
    }
    return { ...payload, history: payload.history.filter((h) => h.kind === 'timed' && h.timing) } as Payload;
  } catch {
    return null;
  }
}

function errorText(status: number, serverText: string | undefined): string {
  if (status === 401) return 'Not saved: your sign-in has ended. Sign in again.';
  if (status === 403) return 'Not saved: this account cannot change this athlete\'s record.';
  if (status >= 500 || !serverText) return 'Not saved: something went wrong. Try again.';
  return serverText;
}

function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `timed-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const SIDE_TITLE = { left: ', turning off the left foot', right: ', turning off the right foot', none: '' } as const;
const ROLE_LABEL: Record<string, string> = { coach: 'coach', organization_admin: 'gym admin', admin: 'gym admin' };

export default function AthleticismTestsPanel({ athleteId, athleteName, onSaved, atTheTable = false }: {
  athleteId: string;
  athleteName: string;
  /** Told when a time is saved (before its own list reloads), so a sibling panel can read again. */
  onSaved?: () => void;
  /** On the judges' table of the new look: what a save answered is brought into sight. */
  atTheTable?: boolean;
}) {
  const [data, setData] = useState<Payload | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [testId, setTestId] = useState('');
  const [method, setMethod] = useState('');
  const [date, setDate] = useState('');
  const [single, setSingle] = useState('');
  const [left, setLeft] = useState('');
  const [right, setRight] = useState('');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const said = useSaidInSight(atTheTable, message);
  const [saving, setSaving] = useState(false);
  // The test chosen now, read when a save finishes.
  const liveTestId = useRef(testId);
  useEffect(() => { liveTestId.current = testId; }, [testId]);

  // Every read is numbered; only the newest may set state, so an older answer (a slow return
  // read, a reload begun before another) never replaces a newer one (REREAD-4).
  const newest = useRef(0);
  // TESTPANELS-2 (36-F7): set inside the effect, so a second mount also leaves it true. A save
  // that finishes after the coach chose another athlete reads nothing and tells nobody.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const reload = useCallback(async (): Promise<Payload | null> => {
    if (!mounted.current) return null;
    const mine = ++newest.current;
    const payload = await fetchTimed(athleteId);
    if (!payload) return null;
    if (newest.current === mine) {
      setData(payload);
      setLoadState('loaded');
    }
    return payload;
  }, [athleteId]);

  // TESTPANELS-1: one request key per press of save. It is sent again on a retry while what is
  // being sent is unchanged, so a lost reply cannot record the result twice. A refusal (4xx)
  // wrote nothing and drops the key.
  const pending = useRef<{ key: string; body: string; seen: Set<string> } | null>(null);
  const unknownSave = useRef(false);

  // Reads on mount and when the screen comes back into view. A re-read that fails keeps what is
  // on screen; only a panel that never read says it is unavailable.
  const read = useCallback(async (signal: AbortSignal) => {
    const mine = ++newest.current;
    const payload = await fetchTimed(athleteId);
    if (signal.aborted || newest.current !== mine) return;
    if (payload) {
      setData(payload);
      setLoadState('loaded');
    } else {
      setLoadState((state) => (state === 'loaded' ? state : 'unavailable'));
    }
  }, [athleteId]);
  useRereadOnReturn(read);

  const heading = (text: string) => `${text}${athleteName ? ` for ${athleteName}` : ''}`;
  const day = (iso: string) => formatGymDay(iso) ?? iso;
  const box = 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]';
  const muted = 'text-[color:var(--bone-300)]';

  if (loadState !== 'loaded' || !data) {
    return (
      <section className={box}>
        <h2 className="t-eyebrow">{heading('Speed and change-of-direction tests')}</h2>
        {loadState === 'loading'
          ? <p className="t-body">Loading speed tests...</p>
          : <p role="alert" className="t-body text-[color:var(--restricted-ink)]">Speed and change-of-direction times unavailable. Refresh to try again.</p>}
      </section>
    );
  }

  const chosen = data.timed_protocols.find((p) => p.protocol_id === testId);
  const methodLabel = (id: string) => data.timing_methods.find((m) => m.id === id)?.label ?? id;
  const testName = (id: string) => data.timed_protocols.find((p) => p.protocol_id === id)?.name ?? id;
  const groups = timedTestChanges(data.history, data.timed_protocols.map((p) => p.protocol_id));
  const seconds = (value: number) => `${value.toFixed(2)} s`;
  const changeText = (change: TimedChange) => {
    if (change.kind === 'first') return null;
    if (change.kind === 'no_method') {
      return `Not compared with ${day(change.previous_on)}: the way a time was taken is not recorded.`;
    }
    if (change.kind === 'different_method') {
      return `Not compared with ${day(change.previous_on)}: that time was taken another way (${methodLabel(change.previous_method)}).`;
    }
    if (change.kind === 'same') return `The same as on ${day(change.previous_on)}.`;
    return `${seconds(change.amount)} ${change.kind} than on ${day(change.previous_on)}.`;
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!chosen || !method) {
      setMessage({ tone: 'error', text: 'Choose a test and how it was timed.' });
      return;
    }
    // An empty box is no time (Number('') is 0, and a saved time cannot be corrected).
    const typed = (chosen.sided
      ? [{ side: 'left', text: left }, { side: 'right', text: right }]
      : [{ side: 'none', text: single }]).filter((t) => t.text.trim() !== '');
    const times = typed.map((t) => ({ side: t.side, seconds: Number(t.text) }));
    if (times.length === 0 || times.some((t) => !Number.isFinite(t.seconds))) {
      setMessage({ tone: 'error', text: 'Enter at least one time in seconds.' });
      return;
    }
    const sent = { single, left, right, note };
    const fields = {
      kind: 'timed_test', athlete_id: athleteId, protocol_id: chosen.protocol_id, method, times,
      administered_on: date || undefined, note,
    };
    const bodyText = JSON.stringify(fields);
    const reuse = pending.current?.body === bodyText ? pending.current : null;
    const key = reuse ? reuse.key : newKey();
    // TESTPANELS-2 (36-F9): a blank date is sent blank and the server uses its own gym day; a retry
    // finds its own rows by the key. Only a typed date is known here.
    // The results on screen at the first press with this key: after a lost reply, only a row that
    // was not among them can show that this save was recorded.
    const seen = reuse ? reuse.seen : new Set((data?.history ?? []).map((h) => h.assessment_id));
    if (!reuse) unknownSave.current = false;
    pending.current = { key, body: bodyText, seen: new Set(seen) };
    const sentTestId = chosen.protocol_id;
    // A lost reply is not "not saved". Say it is not known, read again, then say what the list shows.
    const typedOn = date || undefined;
    const lostReply = async () => {
      unknownSave.current = true;
      setMessage({ tone: 'error', text: 'Not known whether this saved. Reading the list again...' });
      const fresh = await reload();
      const shows = !!fresh && times.every((t) => fresh.history.some((h) => !seen.has(h.assessment_id)
        && h.protocol_id === chosen.protocol_id
        && (typedOn === undefined || h.administered_on === typedOn) && h.timing.side === t.side && h.value === Math.round(t.seconds * 100) / 100));
      setMessage({
        tone: 'error',
        text: !fresh
          ? 'Not known whether this saved, and the list could not be read. Press Save again: your numbers are kept, and it is recorded only if the first try did not. If you change anything, it is saved as a new result.'
          : `Not known whether this saved. The list was read again and ${shows ? 'shows a time like this one' : 'does not show this time yet'}. Pressing Save again records it only if the first try did not. If you change anything, it is saved as a new result.`,
      });
    };
    setSaving(true);
    setMessage(null);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/assessments`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...fields, request_key: key }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        if (response.status >= 500) {
          await lostReply();
          return;
        }
        pending.current = null;
        unknownSave.current = false;
        setMessage({ tone: 'error', text: errorText(response.status, payload.error) });
        return;
      }
      pending.current = null;
      const afterLostReply = unknownSave.current;
      unknownSave.current = false;
      // Clear only what was sent: anything typed while the save ran stays.
      // TESTPANELS-2 (36-F12): numbers go only while the test chosen is still the one sent.
      if (liveTestId.current === sentTestId) {
        setSingle((v) => (v === sent.single ? '' : v));
        setLeft((v) => (v === sent.left ? '' : v));
        setRight((v) => (v === sent.right ? '' : v));
      }
      setNote((v) => (v === sent.note ? '' : v));
      if (mounted.current) onSaved?.();
      const reloaded = await reload();
      const done = afterLostReply ? 'Time saved. It is recorded once.' : 'Time saved.';
      setMessage({ tone: 'ok', text: reloaded ? done : `${done} The list could not be reloaded; refresh to see it.` });
    } catch {
      await lostReply();
    } finally {
      setSaving(false);
    }
  }

  const timeBox = (id: string, label: string, value: string, set: (v: string) => void) => (
    <div className="field">
      <label htmlFor={id} className="t-label">{label}</label>
      <input id={id} type="number" inputMode="decimal" step="0.01" min="0" className="input input--kiosk" value={value} onChange={(e) => set(e.target.value)} />
    </div>
  );
  const tries = (p: TimedProtocol) => (p.best_of === 1 ? 'one try' : `best of ${p.best_of}`);

  return (
    <>
      <section className={box}>
        <h2 className="t-eyebrow">{heading('Speed and change-of-direction tests')}</h2>
        {message && (
          <p ref={said} role={message.tone === 'error' ? 'alert' : 'status'} className={`t-body ${message.tone === 'error' ? 'text-[color:var(--restricted-ink)]' : ''}`}>
            {message.text}
          </p>
        )}
        <form onSubmit={submit} className="space-y-[var(--s4)]">
          <div className="field">
            <label htmlFor="timedTest" className="t-label">Test</label>
            <select id="timedTest" className="input input--kiosk" value={testId} onChange={(e) => { setTestId(e.target.value); setSingle(''); setLeft(''); setRight(''); }}>
              <option value="">Choose a test</option>
              {data.timed_protocols.map((p) => <option key={p.protocol_id} value={p.protocol_id}>{p.name}</option>)}
            </select>
            {chosen && <p className={`t-body mt-[var(--s1)] ${muted}`}>{chosen.summary} Needs: {chosen.equipment}.</p>}
          </div>
          <div className="grid gap-[var(--s4)] sm:grid-cols-2">
            <div className="field">
              <label htmlFor="timedMethod" className="t-label">How it was timed</label>
              <select id="timedMethod" className="input input--kiosk" value={method} onChange={(e) => setMethod(e.target.value)}>
                <option value="">Choose</option>
                {data.timing_methods.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="timedDate" className="t-label">Test date (blank = today)</label>
              <input id="timedDate" type="date" className="input input--kiosk" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
          {chosen?.sided ? (
            <div className="grid gap-[var(--s4)] sm:grid-cols-2">
              {timeBox('timedLeft', `Turning off the left foot, ${tries(chosen)} (seconds)`, left, setLeft)}
              {timeBox('timedRight', `Turning off the right foot, ${tries(chosen)} (seconds)`, right, setRight)}
            </div>
          ) : timeBox('timedSingle', `Time${chosen ? `, ${tries(chosen)}` : ''} (seconds)`, single, setSingle)}
          <div className="field">
            <label htmlFor="timedNote" className="t-label">Note (optional, staff only)</label>
            <input id="timedNote" className="input input--kiosk" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Surface, footwear, conditions" />
          </div>
          <button type="submit" className="btn" disabled={saving}>Save time</button>
        </form>
      </section>

      <section className={box}>
        <h2 className="t-eyebrow">{heading('Speed and change-of-direction times')}</h2>
        {data.history_truncated && (
          <p className={`t-body ${muted}`}>Only the newest entries were read. Older times may exist and are not shown here.</p>
        )}
        {groups.length === 0 ? (
          <p className={`t-body ${muted}`}>No times recorded yet.</p>
        ) : groups.map((group) => (
          <div key={`${group.protocol_id}-${group.side}`}>
            <h3 className="t-label">{testName(group.protocol_id)}{SIDE_TITLE[group.side]}</h3>
            <ul className="mt-[var(--s1)] space-y-[var(--s1)]">
              {group.lines.map(({ reading, change }) => (
                <li key={reading.assessment_id}>
                  {day(reading.administered_on)}: <span className="font-semibold">{seconds(reading.value)}</span>
                  <span className={muted}>
                    {' '}({reading.timing.method?.trim() ? methodLabel(reading.timing.method) : 'way not recorded'}{reading.assessor_role ? `, ${ROLE_LABEL[reading.assessor_role] ?? reading.assessor_role}` : ''}){reading.note ? ` — ${reading.note}` : ''}
                  </span>
                  {changeText(change) && <span className={`block ${muted}`}>{changeText(change)}</span>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </>
  );
}
