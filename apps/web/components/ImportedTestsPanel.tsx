'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';

import { apiBase } from '@/lib/apiBase';
import { useSaidInSight } from './useSaidInSight';
import { formatGymDay } from '@/src/lib/gymTime';

/*
 * One number for three of the imported physical tests, for ONE athlete (TESTREC-1 PR b, D1: an AI
 * decision under Jason's 2026-12-11 words, not his own ruling). A coach picks a test, types the number
 * in the unit the protocol's own text states, and reads that athlete's saved results back: value, unit
 * and date, as recorded. No total, average, change, better or worse word. A test the gym has not loaded
 * is listed with no box. Data comes from the coach assessments page (it reads the same GET); this
 * panel only sends the save and tells the page to read again. Mounted by app/coach/assessments/page.tsx,
 * keyed by athlete.
 */

export interface ImportedTestInfo {
  protocol_id: string;
  name: string;
  summary: string;
  unit: string;
  max: number;
  entry_note?: string;
  loaded: boolean;
}

export interface ImportedResultInfo {
  assessment_id: string;
  protocol_id: string;
  protocol_version: number;
  test_name: string;
  administered_on: string;
  value: number;
  unit: string;
}

function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `imported-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function errorText(status: number, serverText: string | undefined): string {
  if (status === 401) return 'Not saved: your sign-in has ended. Sign in again.';
  if (status === 403) return 'Not saved: this account cannot change this athlete\'s record.';
  if (status >= 500 || !serverText) return 'Not saved: something went wrong. Try again.';
  return serverText;
}

export default function ImportedTestsPanel({ athleteId, athleteName, tests, results, truncated, unavailable, onSaved, atTheTable = false }: {
  athleteId: string;
  athleteName: string;
  tests: ImportedTestInfo[];
  results: ImportedResultInfo[];
  truncated: boolean;
  unavailable: boolean;
  /** Told when a result is saved, so the page reads this athlete's record again. False: that read failed. */
  onSaved: () => Promise<boolean | void> | void;
  /** On the judges' table of the new look: what a save answered is brought into sight. */
  atTheTable?: boolean;
}) {
  const [testId, setTestId] = useState('');
  const [value, setValue] = useState('');
  const [date, setDate] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const said = useSaidInSight(atTheTable, message);
  const [saving, setSaving] = useState(false);
  // TESTPANELS-1: one request key per press of save, sent again on a retry while what is sent is
  // unchanged, so a lost reply cannot record the result twice. A refusal (4xx) wrote nothing.
  const pending = useRef<{ key: string; body: string } | null>(null);
  const unknownSave = useRef(false);
  // TESTPANELS-2 (36-F7): set inside the effect. A save that finishes after the coach chose another
  // athlete tells nobody to read again.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // The test chosen now, read when a save finishes.
  const liveTestId = useRef(testId);
  useEffect(() => { liveTestId.current = testId; }, [testId]);

  const heading = (text: string) => `${text}${athleteName ? ` for ${athleteName}` : ''}`;
  const day = (iso: string) => formatGymDay(iso) ?? iso;
  const box = 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]';
  const muted = 'text-[color:var(--bone-300)]';

  if (unavailable) {
    return (
      <section className={box}>
        <h2 className="t-eyebrow">{heading('Other physical tests')}</h2>
        <p role="alert" className="t-body text-[color:var(--restricted-ink)]">These tests could not be loaded. Refresh to try again.</p>
      </section>
    );
  }

  const loaded = tests.filter((t) => t.loaded);
  const notLoaded = tests.filter((t) => !t.loaded);
  const chosen = loaded.find((t) => t.protocol_id === testId);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!chosen) {
      setMessage({ tone: 'error', text: 'Choose a test.' });
      return;
    }
    // An empty box is no number (Number('') is 0, and a saved result cannot be corrected).
    const number = value.trim() === '' ? Number.NaN : Number(value);
    if (!Number.isFinite(number)) {
      setMessage({ tone: 'error', text: `Enter the result in ${chosen.unit}.` });
      return;
    }
    const sentValue = value;
    const fields = { kind: 'imported_test', athlete_id: athleteId, protocol_id: chosen.protocol_id, value: number, administered_on: date || undefined };
    const bodyText = JSON.stringify(fields);
    const reuse = pending.current?.body === bodyText ? pending.current : null;
    const key = reuse ? reuse.key : newKey();
    // TESTPANELS-2 (36-F9): a blank date is sent blank and the server uses its own gym day; a retry
    // finds its own row by the key.
    if (!reuse) unknownSave.current = false;
    pending.current = { key, body: bodyText };
    const sentTestId = chosen.protocol_id;
    // A lost reply is not "not saved". Say it is not known and ask the page to read again. This panel
    // is not told whether that read worked, so it does not claim it did: it points at the list below.
    const lostReply = async () => {
      unknownSave.current = true;
      setMessage({ tone: 'error', text: 'Not known whether this saved. Reading the list again...' });
      if (mounted.current) await Promise.resolve(onSaved()).catch(() => undefined);
      setMessage({
        tone: 'error',
        text: 'Not known whether this saved. Look for this result under "Other physical test results" below; if the list looks out of date, refresh the page. Pressing Save again records it only if the first try did not. If you change anything, it is saved as a new result.',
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
      // Clear only what was sent: a number typed while the save ran stays.
      // TESTPANELS-2 (36-F12): the number goes only while the test chosen is still the one sent.
      if (liveTestId.current === sentTestId) setValue((v) => (v === sentValue ? '' : v));
      const reread = mounted.current ? await Promise.resolve(onSaved()).catch(() => undefined) : undefined;
      const done = afterLostReply ? 'Result saved. It is recorded once.' : 'Result saved.';
      setMessage({ tone: 'ok', text: reread === false ? `${done} The list could not be reloaded; refresh to see it.` : done });
    } catch {
      await lostReply();
    } finally {
      setSaving(false);
    }
  }

  const groups = tests
    .map((t) => ({ test: t, lines: results.filter((r) => r.protocol_id === t.protocol_id) }))
    .filter((g) => g.lines.length > 0);

  return (
    <>
      <section className={box}>
        <h2 className="t-eyebrow">{heading('Other physical tests')}</h2>
        {message && (
          <p ref={said} role={message.tone === 'error' ? 'alert' : 'status'} className={`t-body ${message.tone === 'error' ? 'text-[color:var(--restricted-ink)]' : ''}`}>
            {message.text}
          </p>
        )}
        {loaded.length === 0 ? (
          <p className={`t-body ${muted}`}>None of these tests is loaded for this gym.</p>
        ) : (
          <form onSubmit={submit} className="space-y-[var(--s4)]">
            <div className="field">
              <label htmlFor="importedTest" className="t-label">Test</label>
              <select id="importedTest" className="input input--kiosk" value={testId} onChange={(e) => { setTestId(e.target.value); setValue(''); }}>
                <option value="">Choose a test</option>
                {loaded.map((t) => <option key={t.protocol_id} value={t.protocol_id}>{t.name}</option>)}
              </select>
              {chosen && <p className={`t-body mt-[var(--s1)] ${muted}`}>{chosen.summary}</p>}
            </div>
            <div className="grid gap-[var(--s4)] sm:grid-cols-2">
              <div className="field">
                <label htmlFor="importedValue" className="t-label">{chosen ? `Result (${chosen.unit})` : 'Result'}</label>
                <input id="importedValue" type="number" inputMode="decimal" step="0.01" min="0" className="input input--kiosk" value={value} onChange={(e) => setValue(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="importedDate" className="t-label">Test date (blank = today)</label>
                <input id="importedDate" type="date" className="input input--kiosk" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            </div>
            {chosen?.entry_note && <p className={`t-body ${muted}`}>{chosen.entry_note}</p>}
            <button type="submit" className="btn min-h-[var(--tap)]" disabled={saving}>Save result</button>
          </form>
        )}
        {notLoaded.length > 0 && (
          <ul className={`t-body ${muted}`}>
            {notLoaded.map((t) => <li key={t.protocol_id}>{t.name}: not loaded for this gym.</li>)}
          </ul>
        )}
      </section>

      <section className={box}>
        <h2 className="t-eyebrow">{heading('Other physical test results')}</h2>
        {truncated && <p className={`t-body ${muted}`}>Only the newest results were read. Older results may exist and are not shown here.</p>}
        {groups.length === 0 ? (
          <p className={`t-body ${muted}`}>No results recorded yet.</p>
        ) : groups.map(({ test, lines }) => (
          <div key={test.protocol_id}>
            <h3 className="t-label">{test.name}</h3>
            <ul className="mt-[var(--s1)] space-y-[var(--s1)]">
              {lines.map((r) => (
                <li key={r.assessment_id}>{day(r.administered_on)}: <span className="font-semibold">{r.value} {r.unit}</span></li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </>
  );
}
