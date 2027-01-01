'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';

import { apiBase } from '@/lib/apiBase';
import { useSaidInSight } from './useSaidInSight';
import { useRereadOnReturn } from './useRereadOnReturn';
import { formatGymDay } from '@/src/lib/gymTime';
import { leftRightDifferences, type LeftRightLine } from '@/src/lib/mobilityDifference';

/*
 * Mobility tests for ONE athlete (lane PHYS-1a, CAP-D-019): a coach records a
 * reading with its context -- date, side, number and unit, how it was
 * measured, a note -- and reads that athlete's own readings back by date. The
 * gym's test list is data the coach changes here (add, take off, put back).
 * Nothing is added up, ranked, compared with anyone else or labelled good or
 * bad; the one comparison is an athlete's own left beside right on one date,
 * as information (PHYS-1b, src/lib/mobilityDifference.ts). Mounted by app/coach/assessments/page.tsx, keyed by athlete, so a
 * switch of athlete starts from nothing.
 */

interface MobilityTest {
  protocol_id: string;
  name: string;
  how: string;
  equipment: string;
  active: boolean;
  usual_unit: string | null;
}

interface MobilityReading {
  assessment_id: string;
  protocol_id: string;
  test_name: string;
  test_active: boolean;
  administered_on: string;
  side: 'left' | 'right' | 'none';
  value: number;
  unit: string;
  method: string;
  assessor_role: string | null;
  note: string;
  recorded_at: string;
}

interface Choice {
  id: string;
  label: string;
}

interface MobilityPayload {
  mobility_tests: MobilityTest[];
  mobility_methods: Choice[];
  mobility_units: Choice[];
  mobility_readings: MobilityReading[];
  mobility_readings_truncated: boolean;
}

/** One athlete's mobility payload, or null when the read failed or came back without the mobility fields. */
async function fetchMobility(athleteId: string): Promise<MobilityPayload | null> {
  try {
    const response = await fetch(
      `${apiBase()}/api/pilot/coach/assessments?athlete_id=${encodeURIComponent(athleteId)}`,
      { method: 'GET', credentials: 'include' },
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as Partial<MobilityPayload>;
    if (!Array.isArray(payload.mobility_tests) || !Array.isArray(payload.mobility_readings)
      || !Array.isArray(payload.mobility_methods) || !Array.isArray(payload.mobility_units)) {
      return null;
    }
    return payload as MobilityPayload;
  } catch {
    return null;
  }
}

/** The module's own wording for a refused entry (400, 404, 409); plain words for the rest. */
function errorText(status: number, serverText: string | undefined): string {
  if (status === 401) return 'Not saved: your sign-in has ended. Sign in again.';
  if (status === 403) return 'Not saved: this account cannot change this athlete\'s record.';
  if (status >= 500 || !serverText) return 'Not saved: something went wrong. Try again.';
  return serverText;
}

function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `mobility-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const SIDE_LABEL = { left: 'Left', right: 'Right', none: 'No side' } as const;
const ROLE_LABEL: Record<string, string> = { coach: 'coach', organization_admin: 'gym admin', admin: 'gym admin' };

export default function MobilityTestsPanel({ athleteId, athleteName, onSaved, atTheTable = false }: {
  athleteId: string;
  athleteName: string;
  /** Told when a test is saved (before its own list reloads), so a sibling panel can read again. */
  onSaved?: () => void;
  /** On the judges' table of the new look: what a save answered is brought into sight. */
  atTheTable?: boolean;
}) {
  const [data, setData] = useState<MobilityPayload | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [testId, setTestId] = useState('');
  const [date, setDate] = useState('');
  const [method, setMethod] = useState('');
  const [unit, setUnit] = useState('deg');
  const [noSide, setNoSide] = useState(false);
  const [left, setLeft] = useState('');
  const [right, setRight] = useState('');
  const [single, setSingle] = useState('');
  const [note, setNote] = useState('');
  const [newName, setNewName] = useState('');
  const [newHow, setNewHow] = useState('');
  const [newEquipment, setNewEquipment] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  // A refusal of the gym's own list, further down, is worth the way up to here; its success shows on the list itself.
  const said = useSaidInSight(atTheTable, message, message?.tone === 'error' ? 'div' : 'section');
  const [saving, setSaving] = useState(false);
  // What is chosen now, read when a save finishes.
  const live = useRef({ testId, unit });
  useEffect(() => { live.current = { testId, unit }; }, [testId, unit]);

  // A reload after a save: a failed reload keeps what is on screen (and the save's message)
  // rather than replacing the panel with "unavailable" after a reading was written.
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
  const reload = useCallback(async (): Promise<MobilityPayload | null> => {
    if (!mounted.current) return null;
    const mine = ++newest.current;
    const payload = await fetchMobility(athleteId);
    if (!payload) return null;
    if (newest.current === mine) {
      setData(payload);
      setLoadState('loaded');
    }
    return payload;
  }, [athleteId]);

  // TESTPANELS-1: one request key per press of save of a reading. It is sent again on a retry while
  // what is being sent is unchanged, so a lost reply cannot record the reading twice. A refusal
  // (4xx) wrote nothing and drops the key.
  const pending = useRef<{ key: string; body: string; seen: Set<string> } | null>(null);
  const unknownSave = useRef(false);

  // Reads on mount and when the screen comes back into view. A re-read that fails keeps what is
  // on screen; only a panel that never read says it is unavailable.
  const read = useCallback(async (signal: AbortSignal) => {
    const mine = ++newest.current;
    const payload = await fetchMobility(athleteId);
    if (signal.aborted || newest.current !== mine) return;
    if (payload) {
      setData(payload);
      setLoadState('loaded');
    } else {
      setLoadState((state) => (state === 'loaded' ? state : 'unavailable'));
    }
  }, [athleteId]);
  useRereadOnReturn(read);

  /** `shows` marks a reading save: it is keyed, and says whether a re-read list holds what was sent. */
  async function post(
    body: Record<string, unknown>,
    done: string,
    shows?: (fresh: MobilityPayload, on: string | undefined, seen: ReadonlySet<string>) => boolean,
  ): Promise<boolean> {
    const bodyText = JSON.stringify(body);
    let key: string | undefined;
    // TESTPANELS-2 (36-F9): a blank date is sent blank and the server uses its own gym day; a retry
    // finds its own rows by the key. Only a typed date is known here.
    const on = (body.administered_on as string | undefined) || undefined;
    // The results on screen at the first press with this key: after a lost reply, only a row that
    // was not among them can show that this save was recorded.
    let seen: ReadonlySet<string> = new Set();
    if (shows) {
      const reuse = pending.current?.body === bodyText ? pending.current : null;
      key = reuse ? reuse.key : newKey();
      seen = reuse ? reuse.seen : new Set((data?.mobility_readings ?? []).map((r) => r.assessment_id));
      if (!reuse) unknownSave.current = false;
      pending.current = { key, body: bodyText, seen: new Set(seen) };
    }
    // A lost reply is not "not saved". Say it is not known, read again, then say what the list shows.
    const lostReply = async () => {
      unknownSave.current = true;
      setMessage({ tone: 'error', text: 'Not known whether this saved. Reading the list again...' });
      const fresh = await reload();
      setMessage({
        tone: 'error',
        text: !fresh
          ? 'Not known whether this saved, and the list could not be read. Press Save again: your numbers are kept, and it is recorded only if the first try did not. If you change anything, it is saved as a new result.'
          : `Not known whether this saved. The list was read again and ${shows!(fresh, on, seen) ? 'shows a reading like this one' : 'does not show this reading yet'}. Pressing Save again records it only if the first try did not. If you change anything, it is saved as a new result.`,
      });
    };
    setSaving(true);
    setMessage(null);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/assessments`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, athlete_id: athleteId, ...(key ? { request_key: key } : {}) }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        if (shows && response.status >= 500) {
          await lostReply();
          return false;
        }
        if (shows) {
          pending.current = null;
          unknownSave.current = false;
        }
        setMessage({ tone: 'error', text: errorText(response.status, payload.error) });
        return false;
      }
      const afterLostReply = !!shows && unknownSave.current;
      if (shows) {
        pending.current = null;
        unknownSave.current = false;
      }
      // The caller clears what was sent, before the list reloads.
      if (mounted.current) onSaved?.();
      const text = afterLostReply ? `${done} It is recorded once.` : done;
      const reloaded = await reload();
      setMessage({ tone: 'ok', text: reloaded ? text : `${text} The list could not be reloaded; refresh to see it.` });
      return true;
    } catch {
      if (shows) {
        await lostReply();
      } else {
        setMessage({ tone: 'error', text: 'Not saved: the server could not be reached.' });
      }
      return false;
    } finally {
      setSaving(false);
    }
  }

  // A number belongs to the test and unit it was typed for: changing either clears the numbers.
  function clearNumbers() {
    setLeft('');
    setRight('');
    setSingle('');
  }

  function chooseTest(id: string) {
    if (id !== testId) clearNumbers();
    setTestId(id);
    const usual = data?.mobility_tests.find((t) => t.protocol_id === id)?.usual_unit;
    if (usual) setUnit(usual);
  }

  async function submitReading(event: FormEvent) {
    event.preventDefault();
    // An empty box is no reading (Number('') is 0, and a saved reading cannot be corrected).
    const entries = (noSide
      ? [{ side: 'none', text: single }]
      : [{ side: 'left', text: left }, { side: 'right', text: right }]).filter((e) => e.text.trim() !== '');
    const readings = entries.map((e) => ({ side: e.side, value: Number(e.text) }));
    const activeTestId = data?.mobility_tests.some((t) => t.active && t.protocol_id === testId) ? testId : '';
    if (!activeTestId || !method || readings.length === 0 || readings.some((r) => !Number.isFinite(r.value))) {
      setMessage({ tone: 'error', text: 'Choose a test and how it was measured, and enter at least one reading.' });
      return;
    }
    const sent = { left, right, single, note };
    const sentTest = { testId: activeTestId, unit };
    const ok = await post(
      { kind: 'mobility_readings', protocol_id: activeTestId, administered_on: date || undefined, method, unit, readings, note },
      'Mobility reading saved.',
      (fresh, on, seen) => readings.every((r) => fresh.mobility_readings.some((m) => !seen.has(m.assessment_id)
        && m.protocol_id === activeTestId && (on === undefined || m.administered_on === on) && m.side === r.side && m.unit === unit && m.value === Math.round(r.value * 10) / 10)),
    );
    if (ok) {
      // Clear only what was sent: anything typed while the save ran stays. TESTPANELS-2 (36-F12): and
      // numbers go only while the test and unit chosen are still the ones sent.
      if (live.current.testId === sentTest.testId && live.current.unit === sentTest.unit) {
        setLeft((v) => (v === sent.left ? '' : v));
        setRight((v) => (v === sent.right ? '' : v));
        setSingle((v) => (v === sent.single ? '' : v));
      }
      setNote((v) => (v === sent.note ? '' : v));
    }
  }

  async function submitNewTest(event: FormEvent) {
    event.preventDefault();
    const ok = await post({ kind: 'mobility_test_add', name: newName, how: newHow, equipment: newEquipment }, 'Test added to the list.');
    if (ok) {
      setNewName('');
      setNewHow('');
      setNewEquipment('');
    }
  }

  const heading = (text: string) => `${text}${athleteName ? ` for ${athleteName}` : ''}`;
  const day = (iso: string) => formatGymDay(iso) ?? iso;
  const box = 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]';
  const muted = 'text-[color:var(--bone-300)]';

  if (loadState !== 'loaded' || !data) {
    return (
      <section className={box}>
        <h2 className="t-eyebrow">{heading('Mobility tests')}</h2>
        {loadState === 'loading'
          ? <p className="t-body">Loading mobility tests...</p>
          : <p role="alert" className="t-body text-[color:var(--restricted-ink)]">Mobility readings unavailable. Refresh to try again.</p>}
      </section>
    );
  }

  const activeTests = data.mobility_tests.filter((t) => t.active);
  const chosen = activeTests.find((t) => t.protocol_id === testId);
  const unitLabel = (id: string) => data.mobility_units.find((u) => u.id === id)?.label ?? id;
  const methodLabel = (id: string) => data.mobility_methods.find((m) => m.id === id)?.label ?? id;
  const testsWithReadings = [...new Set(data.mobility_readings.map((r) => r.protocol_id))];
  // PHYS-1b: left beside right per test and date, as information (mobilityDifference.ts).
  const leftRight = leftRightDifferences(data.mobility_readings);
  const amount = (value: number, unit: string) => `${value} ${unitLabel(unit)}`;
  const leftRightText = (l: LeftRightLine) => (l.kind === 'different_units'
    ? `${day(l.administered_on)}: left ${amount(l.left, l.left_unit)}, right ${amount(l.right, l.right_unit)}. Not compared: different units.`
    : `${day(l.administered_on)}: left ${amount(l.left, l.unit)}, right ${amount(l.right, l.unit)}; ${
      l.reads_more === 'same' ? 'both sides read the same' : `${l.reads_more} reads ${amount(l.difference, l.unit)} more`}.${
      l.methods ? ` Measured differently: left by ${methodLabel(l.methods.left)}, right by ${methodLabel(l.methods.right)}.` : ''}`);

  return (
    <>
      <section className={box}>
        <h2 className="t-eyebrow">{heading('Mobility tests')}</h2>
        {message && (
          <p ref={said} role={message.tone === 'error' ? 'alert' : 'status'} className={`t-body ${message.tone === 'error' ? 'text-[color:var(--restricted-ink)]' : ''}`}>
            {message.text}
          </p>
        )}
        <form onSubmit={submitReading} className="space-y-[var(--s4)]">
          <div className="field">
            <label htmlFor="mobilityTest" className="t-label">Test</label>
            <select id="mobilityTest" className="input input--kiosk" value={testId} onChange={(e) => chooseTest(e.target.value)}>
              <option value="">Choose a test</option>
              {activeTests.map((t) => <option key={t.protocol_id} value={t.protocol_id}>{t.name}</option>)}
            </select>
            {chosen && (
              <p className={`t-body mt-[var(--s1)] ${muted}`}>
                {chosen.how}{chosen.equipment ? ` Needs: ${chosen.equipment}.` : ''}
              </p>
            )}
          </div>
          <div className="grid gap-[var(--s4)] sm:grid-cols-3">
            <div className="field">
              <label htmlFor="mobilityMethod" className="t-label">How it was measured</label>
              <select id="mobilityMethod" className="input input--kiosk" value={method} onChange={(e) => setMethod(e.target.value)}>
                <option value="">Choose</option>
                {data.mobility_methods.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="mobilityUnit" className="t-label">Unit</label>
              <select id="mobilityUnit" className="input input--kiosk" value={unit} onChange={(e) => { if (e.target.value !== unit) clearNumbers(); setUnit(e.target.value); }}>
                {data.mobility_units.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="mobilityDate" className="t-label">Test date (blank = today)</label>
              <input id="mobilityDate" type="date" className="input input--kiosk" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
          <label className="flex min-h-[var(--tap)] items-center gap-[var(--s2)]">
            <input type="checkbox" checked={noSide} onChange={(e) => setNoSide(e.target.checked)} />
            <span>This test has no left and right</span>
          </label>
          {noSide ? (
            <div className="field">
              <label htmlFor="mobilitySingle" className="t-label">Reading ({unitLabel(unit)})</label>
              <input id="mobilitySingle" type="number" inputMode="decimal" step="0.1" min="0" className="input input--kiosk" value={single} onChange={(e) => setSingle(e.target.value)} />
            </div>
          ) : (
            <div className="grid gap-[var(--s4)] sm:grid-cols-2">
              <div className="field">
                <label htmlFor="mobilityLeft" className="t-label">Left ({unitLabel(unit)})</label>
                <input id="mobilityLeft" type="number" inputMode="decimal" step="0.1" min="0" className="input input--kiosk" value={left} onChange={(e) => setLeft(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="mobilityRight" className="t-label">Right ({unitLabel(unit)})</label>
                <input id="mobilityRight" type="number" inputMode="decimal" step="0.1" min="0" className="input input--kiosk" value={right} onChange={(e) => setRight(e.target.value)} />
              </div>
            </div>
          )}
          <div className="field">
            <label htmlFor="mobilityNote" className="t-label">Note (optional, staff only)</label>
            <input id="mobilityNote" className="input input--kiosk" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Conditions, warm-up, set-up" />
          </div>
          <button type="submit" className="btn" disabled={saving}>Save mobility reading</button>
        </form>
      </section>

      <section className={box}>
        <h2 className="t-eyebrow">{heading('Mobility readings')}</h2>
        {data.mobility_readings_truncated && (
          <p className={`t-body ${muted}`}>
            Showing the newest {data.mobility_readings.length} readings. Older readings exist and are not shown here.
          </p>
        )}
        {data.mobility_readings.length === 0 ? (
          <p className={`t-body ${muted}`}>No mobility readings recorded yet.</p>
        ) : testsWithReadings.map((id) => {
          const rows = data.mobility_readings.filter((r) => r.protocol_id === id);
          return (
            <div key={id}>
              <h3 className="t-label">{rows[0].test_name}{rows[0].test_active ? '' : ' (test taken off the list)'}</h3>
              <ul className="mt-[var(--s1)] space-y-[var(--s1)]">
                {rows.map((r) => (
                  <li key={r.assessment_id}>
                    {day(r.administered_on)}, {SIDE_LABEL[r.side]}: <span className="font-semibold">{r.value} {unitLabel(r.unit)}</span>
                    <span className={muted}>
                      {' '}({methodLabel(r.method)}{r.assessor_role ? `, ${ROLE_LABEL[r.assessor_role] ?? r.assessor_role}` : ''}){r.note ? ` — ${r.note}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </section>

      {leftRight.length > 0 && (
        <section className={box}>
          <h2 className="t-eyebrow">{heading('Left and right')}</h2>
          {leftRight.map((test) => (
            <div key={test.protocol_id}>
              <h3 className="t-label">{test.test_name}{test.test_active ? '' : ' (test taken off the list)'}</h3>
              <ul className="mt-[var(--s1)] space-y-[var(--s1)]">
                {test.lines.map((l) => <li key={l.administered_on}>{leftRightText(l)}</li>)}
              </ul>
            </div>
          ))}
          {data.mobility_readings_truncated && (
            <p className={`t-body ${muted}`}>Older dates may be missing here: only the newest readings were read.</p>
          )}
          <p className="t-body">
            A difference between sides is information to look into, not a verdict. Some difference can be normal or
            useful: a boxer&apos;s lead and rear side do different work.
          </p>
        </section>
      )}

      <section className={box}>
        <h2 className="t-eyebrow">The gym&apos;s mobility tests</h2>
        <ul className="space-y-[var(--s2)]">
          {data.mobility_tests.map((t) => (
            <li key={t.protocol_id} className="flex flex-wrap items-center justify-between gap-[var(--s2)]">
              <span>
                <span className="font-semibold">{t.name}</span>
                {t.active ? '' : <span className={muted}> (off the list)</span>}
              </span>
              <button
                type="button"
                className="btn"
                disabled={saving}
                aria-label={`${t.active ? 'Take off the list' : 'Put it back'}: ${t.name}`}
                onClick={() => void post(
                  { kind: 'mobility_test_active', protocol_id: t.protocol_id, active: !t.active },
                  t.active ? 'Test taken off the list.' : 'Test put back on the list.',
                )}
              >
                {t.active ? 'Take off the list' : 'Put it back'}
              </button>
            </li>
          ))}
        </ul>
        <form onSubmit={submitNewTest} className="space-y-[var(--s3)]">
          <h3 className="t-label">Add a test</h3>
          <div className="field">
            <label htmlFor="mobilityNewName" className="t-label">Name</label>
            <input id="mobilityNewName" className="input input--kiosk" maxLength={80} value={newName} onChange={(e) => setNewName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="mobilityNewHow" className="t-label">How it is done</label>
            <input id="mobilityNewHow" className="input input--kiosk" maxLength={500} value={newHow} onChange={(e) => setNewHow(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="mobilityNewEquipment" className="t-label">Equipment (optional)</label>
            <input id="mobilityNewEquipment" className="input input--kiosk" maxLength={200} value={newEquipment} onChange={(e) => setNewEquipment(e.target.value)} />
          </div>
          <button type="submit" className="btn" disabled={saving}>Add test</button>
        </form>
      </section>
    </>
  );
}
