'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import {
  CLEARED_OUTCOMES, EKG_WORDS, KIND_WORDS, NO_OUTCOME, OUTCOMES_BY_KIND, OUTCOME_WORDS, SIGNERS_BY_KIND, commissionReadingWords,
  isPhysical, isReading, rowStates, through, usabReadingWords, words, type Kind, type Pairs, type Physical, type PhysicalReading,
} from '@/components/athletePhysicalsWords';
import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import { formatCalendarDay as day } from '@/lib/calendarDay';
import { apiBase } from '@/src/lib/apiBase';
import { refusalWords } from '@/src/lib/serverRefusalWords';

// A member's physicals, the staff record (Backbone P12 as SP-5; lane BB-2, PR
// BB2-11), on /coach/usa-boxing for the member the page picked; remounted (a
// key) for another. The app stores the details, never the form image.
// Its words, readings and reading rules are in athletePhysicalsWords.ts.
// It reimplements NO authorization: the route decides standing and every rule
// (the Handbook's MD/DO is a note, never a refusal); void is shown to a gym
// admin only because the route refuses anyone else.

const NO_ACCESS = 'You don’t have access to this member’s physicals. They are shown to the coaches and gym admins of the member’s own gym.';
const NOT_READ = 'The physicals could not be read. This does not mean there are none.';
// Said with what the re-read found, when the alert is drawn.
const NOT_KNOWN = 'No answer came back, so this may or may not have saved.';
const REREAD = 'The list was read again: check it before trying again.';
const NOT_REREAD = 'The list could not be read again: use Try again at the top and check it before trying again.';
const KIOSK_TEXT = { fontSize: 'var(--t-md)' } as const;
const KIOSK_TITLE = { fontSize: 'var(--t-md)', lineHeight: 1.25 } as const;

const EMPTY = { kind: '', exam: '', signer: '', outcome: '', eye: '', ekg: '', ekgOn: '', note: '' };

export default function AthletePhysicalsPanel({ athleteId, athleteName, locked = false, onBusy }: {
  athleteId: string;
  athleteName: string;
  /** The page's other panel has a write out: one write across the page. */
  locked?: boolean;
  /** Told when a write starts and ends, so the page can lock its member pick and the other panel. */
  onBusy?: (busy: boolean) => void;
}) {
  const session = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null);
  // The client session names a gym admin 'admin' (ClubRole); the route admits organization_admin and admin to void.
  const viewerCanVoid = session?.role === 'admin';
  const [onFile, setOnFile] = useState<{ today: string; physicals: Physical[]; hidden: number; reading: PhysicalReading } | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [unsure, setUnsure] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  // The physical whose action the outcome answers, shown in its row; null: the record form's.
  const [outcomeAt, setOutcomeAt] = useState<string | null>(null);
  const [focusSeq, setFocusSeq] = useState(0);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const outcomeTarget = useRef<HTMLDivElement>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  const writing = useRef(false);
  const readSeq = useRef(0);

  const read = useCallback(async () => {
    const seq = ++readSeq.current;
    const current = () => live.current && seq === readSeq.current;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-physicals?athlete_id=${encodeURIComponent(athleteId)}`,
        { method: 'GET', credentials: 'include' });
      if (!current()) return;
      const payload = ((await response.json().catch(() => null)) ?? {}) as { today?: unknown; physicals?: unknown; reading?: unknown };
      if (!current()) return;
      if (response.status === 403) {
        setReadError(NO_ACCESS);
      } else if (response.ok && typeof payload.today === 'string' && Array.isArray(payload.physicals) && isReading(payload.reading)) {
        const physicals = payload.physicals.filter(isPhysical);
        setReadError(null);
        setOnFile({ today: payload.today, physicals, hidden: payload.physicals.length - physicals.length, reading: payload.reading });
      } else {
        setReadError(NOT_READ);
      }
    } catch {
      if (current()) setReadError(NOT_READ);
    }
  }, [athleteId]);

  // The read is the outside system this effect keeps in step with; its state lands after the fetch.
  useEffect(() => { void read(); }, [read]);
  useEffect(() => { onBusy?.(busy); }, [busy, onBusy]);
  useEffect(() => () => onBusy?.(false), [onBusy]);
  // A write settled and its form or row action closed: focus goes to what it answered.
  useEffect(() => { if (focusSeq) outcomeTarget.current?.focus(); }, [focusSeq]);

  const refuse = (text: string, at: string | null = null) => { setOutcomeAt(at); setUnsure(false); setSaved(null); setRefusal(text); };
  const clearOutcome = () => { setRefusal(null); setUnsure(false); setSaved(null); };

  /**
   * One write at a time: every caller returns while `writing` is held (a ref,
   * so two taps in one frame still send one) or the other panel writes. A 4xx
   * changed nothing; a 5xx or no answer may have saved, so it says not known.
   * `settle` runs unless refused; the list is read again either way.
   */
  const post = async (body: Record<string, unknown>, done: string, at: string | null, settle: () => void) => {
    writing.current = true;
    setBusy(true);
    clearOutcome();
    setOutcomeAt(at);
    let outcome: 'saved' | 'refused' | 'unknown' = 'unknown';
    let refused = '';
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-physicals`, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      if (response.ok) {
        outcome = 'saved';
      } else if (response.status < 500) {
        const payload = ((await response.json().catch(() => null)) ?? {}) as { error?: string };
        outcome = 'refused';
        refused = refusalWords({ error: payload.error, status: response.status });
      }
    } catch {
      outcome = 'unknown';
    } finally {
      if (live.current) {
        if (outcome !== 'refused') settle();
        await read();
      }
      if (live.current) {
        if (outcome === 'saved') setSaved(done);
        else {
          setUnsure(outcome === 'unknown');
          setRefusal(outcome === 'unknown' ? NOT_KNOWN : refused);
        }
        if (outcome !== 'refused') setFocusSeq((n) => n + 1);
      }
      writing.current = false;
      if (live.current) setBusy(false);
    }
  };

  const today = onFile?.today ?? '';
  const kind = (KIND_WORDS.some(([k]) => k === form.kind) ? form.kind : '') as Kind | '';
  // A new form keeps only what it allows: its signers and outcomes, and the Masters extras on Masters.
  const setKind = (next: string) => setForm((f) => {
    const allowed = (SIGNERS_BY_KIND[next as Kind] ?? []).includes(f.signer);
    return { ...f, kind: next, outcome: '', signer: allowed ? f.signer : '', ...(next === 'usab_masters' ? {} : { eye: '', ekg: '', ekgOn: '' }) };
  });
  const set = (field: keyof typeof EMPTY, value: string) => setForm((f) => ({ ...f, [field]: value }));

  const submit = async () => {
    if (writing.current || locked) return;
    const needsOutcome = kind !== '' && kind !== 'commission_annual';
    if (!kind || !form.exam || !form.signer || (needsOutcome && !form.outcome)) {
      refuse(`Choose the form, the exam date and who signed${needsOutcome ? ', and the outcome as printed' : ''}; Save needs ${needsOutcome ? 'all four' : 'all three'}.`);
      return;
    }
    if (!form.ekg !== !form.ekgOn) {
      refuse('Enter the EKG result with its date.');
      return;
    }
    if ([form.exam, form.eye, form.ekgOn].some((d) => d && today && d > today)) {
      refuse('A date cannot be after today.');
      return;
    }
    const masters = kind === 'usab_masters';
    await post({
      action: 'record', athlete_id: athleteId, form_kind: kind, exam_date: form.exam, signer_credential: form.signer,
      outcome: needsOutcome ? form.outcome : null, eye_exam_on: masters && form.eye ? form.eye : null,
      ekg_result: masters && form.ekg ? form.ekg : null, ekg_on: masters && form.ekgOn ? form.ekgOn : null, note: form.note.trim(),
    }, 'Physical saved.', null, () => { setOpen(false); setForm(EMPTY); });
  };

  const typed = (id: string, field: string) => inputs[`${id}:${field}`] ?? '';
  const enter = (id: string, field: string, value: string) => setInputs((all) => ({ ...all, [`${id}:${field}`]: value }));
  const forget = (id: string) => setInputs((all) => Object.fromEntries(Object.entries(all).filter(([k]) => !k.startsWith(`${id}:`))));

  const rescind = async (row: Physical) => {
    if (writing.current || locked) return;
    const on = typed(row.physical_id, 'rescind');
    if (!on) {
      refuse('Enter the date the physician rescinded the clearance first.', row.physical_id);
      return;
    }
    // The route refuses these by field name, which reads only "Nothing was changed"; say it here instead.
    if (on < row.exam_date || (today && on > today)) {
      refuse(`The rescission date must be on or after the exam date (${day(row.exam_date)}) and not after today.`, row.physical_id);
      return;
    }
    await post({ action: 'rescind', physical_id: row.physical_id, rescinded_on: on }, 'Rescission saved.', row.physical_id,
      () => forget(row.physical_id));
  };

  const markVoid = async (row: Physical) => {
    if (writing.current || locked) return;
    const reason = typed(row.physical_id, 'void').trim();
    if (!reason) {
      refuse('Say why this record was entered in error.', row.physical_id);
      return;
    }
    await post({ action: 'void', physical_id: row.physical_id, reason }, 'Marked entered in error.', row.physical_id,
      () => { forget(row.physical_id); setVoiding(null); });
  };

  const select = (id: string, label: string, value: string, onChange: (v: string) => void, options: Pairs, blank: string) => (
    <div className="field">
      <label className="t-label" htmlFor={id}>{label}</label>
      <select id={id} className="select input--kiosk" value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{blank}</option>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </div>
  );
  const dateInput = (id: string, label: string, field: keyof typeof EMPTY) => (
    <div className="field">
      <label className="t-label" htmlFor={id}>{label}</label>
      <input id={id} type="date" className="input input--kiosk" max={today || undefined} value={form[field]}
        onChange={(event) => set(field, event.target.value)} />
    </div>
  );

  const message = refusal === NOT_KNOWN ? `${NOT_KNOWN} ${readError ? NOT_REREAD : REREAD}` : refusal;
  // Every outcome area is always drawn, its status region with it; only the one the write answers holds words.
  const outcomeArea = (here: boolean) => (
    <div ref={here ? outcomeTarget : undefined} tabIndex={-1} className="space-y-[var(--s2)]">
      {here && message && (
        <div className="alert alert--warning" role="alert">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <div className="alert-body">
            <p className="alert-title" style={KIOSK_TITLE}>{unsure ? 'Not known if saved' : 'Not saved'}</p>
            <p className="alert-msg" style={KIOSK_TEXT}>{message}</p>
          </div>
        </div>
      )}
      <p className="t-body" role="status">{here && saved ? saved : ''}</p>
    </div>
  );
  const rows = onFile?.physicals ?? [];
  const outcomeBelow = outcomeAt === null || readError !== null || !rows.some((r) => r.physical_id === outcomeAt);
  const states = rowStates(rows, today);
  const reading = onFile?.reading;
  const masters = reading?.usab_masters;
  // A line only for each kind with rows (the server's reading counts rows this screen could not draw).
  const has = (k: Kind) => !!reading && (rows.some((row) => row.form_kind === k) || reading[k].status !== 'none');
  const lines = reading && masters ? [
    has('usab_athlete') && `USA Boxing athlete physical: ${usabReadingWords(reading.usab_athlete)}.`,
    has('usab_masters') && `USA Boxing Masters physical: ${usabReadingWords(masters)}.`,
    has('usab_masters') && masters.status !== 'none' && [
      masters.eye_exam_on
        ? `Eye exam dated ${day(masters.eye_exam_on)}; ${masters.eye_exam_current ? 'current through' : 'expired: current through'} ${through(masters.eye_exam_expires_on)}.`
        : 'Eye exam: not recorded.',
      masters.ekg_result ? `Exercise EKG: ${words(EKG_WORDS, masters.ekg_result)} on ${day(masters.ekg_on)}.` : 'Exercise EKG: not recorded.',
    ].join(' '),
    has('commission_annual') && `Commission annual physical: ${commissionReadingWords(reading.commission_annual)}`,
  ].filter((line): line is string => !!line) : [];

  return (
    <section className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s3)]" data-kept="" aria-label={`Physicals: ${athleteName}`}
      data-testid="physicals">
      {readError ? (
        <div className="space-y-[var(--s2)]">
          <p className="t-body" role="alert">{readError}</p>
          {readError === NOT_READ && <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => void read()}>Try again</button>}
        </div>
      ) : !onFile || !masters ? (
        <p className="t-muted">Reading the physicals…</p>
      ) : (
        <>
          {lines.length === 0 ? (
            <p className="t-body" data-testid="physicals-reading">No physical on file.</p>
          ) : (
            <ul className="space-y-[var(--s1)]" aria-label="Reading" data-testid="physicals-reading">
              {lines.map((line) => <li key={line} className="t-body">{line}</li>)}
            </ul>
          )}
          <p className="t-body text-[color:var(--bone-300)]">
            A USA Boxing physical is current for 12 months from its exam date: the reading of the Medical Handbook’s “repeated
            annually according to the date” (3.1). A Masters eye exam lasts 5 years.
          </p>
          {onFile.hidden > 0 && (
            <p className="t-body" data-testid="physicals-hidden">
              {onFile.hidden === 1 ? '1 physical' : `${onFile.hidden} physicals`} could not be shown, so this list is not complete.
            </p>
          )}
          <ul className="space-y-[var(--s3)]" aria-label="Physicals on file">
            {rows.map((row) => {
              const id = row.physical_id;
              const { state, current } = states.get(id) ?? { state: '', current: false };
              const canRescind = current && row.outcome !== null && CLEARED_OUTCOMES.includes(row.outcome);
              const named = `${words(KIND_WORDS, row.form_kind)} dated ${day(row.exam_date)}, signed by ${row.signer_credential}`;
              return (
                <li key={id} data-testid="physical" className="rounded-[var(--r-md)] border border-[color:var(--bone-300)] p-[var(--s3)] space-y-[var(--s2)]">
                  <p className="t-body font-semibold">{words(KIND_WORDS, row.form_kind)} · dated {day(row.exam_date)} · signed by {row.signer_credential}</p>
                  <p className="t-body">{state}.</p>
                  <p className="t-body">{row.outcome ? `Outcome as printed: ${words(OUTCOME_WORDS, row.outcome)}` : NO_OUTCOME}</p>
                  {row.form_kind === 'usab_masters' && (
                    <p className="t-body">
                      Eye exam: {row.eye_exam_on ? day(row.eye_exam_on) : 'not recorded'}. Exercise EKG: {row.ekg_result ? `${words(EKG_WORDS, row.ekg_result)} on ${day(row.ekg_on)}` : 'not recorded'}.
                    </p>
                  )}
                  {row.note && <p className="t-body whitespace-pre-wrap text-[color:var(--bone-300)]">{row.note}</p>}
                  {!row.voided_at && (canRescind || viewerCanVoid) && (
                    <fieldset disabled={busy || locked} className="border-0 p-0 m-0 space-y-[var(--s2)]" aria-label={named}>
                      {canRescind && (
                        <div className="flex flex-wrap items-end gap-[var(--s3)]">
                          <div className="field">
                            <label className="t-label" htmlFor={`rescind-${id}`}>Date a physician rescinded this clearance</label>
                            <input id={`rescind-${id}`} type="date" className="input input--kiosk" min={row.exam_date} max={today}
                              value={typed(id, 'rescind')} onChange={(event) => enter(id, 'rescind', event.target.value)} />
                          </div>
                          <button type="button" className="btn btn--ghost" onClick={() => void rescind(row)}>Record rescission</button>
                        </div>
                      )}
                      {viewerCanVoid && (voiding === id ? (
                        <div className="flex flex-wrap items-end gap-[var(--s3)]">
                          <div className="field grow">
                            <label className="t-label" htmlFor={`physical-void-${id}`}>Entered in error? Say why (gym admin only)</label>
                            <input id={`physical-void-${id}`} className="input input--kiosk" maxLength={500} value={typed(id, 'void')}
                              onChange={(event) => enter(id, 'void', event.target.value)} />
                          </div>
                          <button type="button" className="btn btn--ghost" onClick={() => void markVoid(row)}>Mark entered in error</button>
                          <button type="button" className="btn btn--ghost" onClick={() => { forget(id); setVoiding(null); clearOutcome(); }}>Cancel</button>
                        </div>
                      ) : (
                        <button type="button" className="btn btn--ghost" onClick={() => { clearOutcome(); setVoiding(id); }}>Mark entered in error</button>
                      ))}
                    </fieldset>
                  )}
                  {outcomeArea(!outcomeBelow && outcomeAt === id)}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {open ? (
        <fieldset disabled={busy || locked} className="mat-paper rounded-[var(--r-md)] p-[var(--s3)] space-y-[var(--s3)] border-0 m-0">
          <legend className="t-eyebrow">Record a physical</legend>
          {select('physical-kind', 'Form', form.kind, setKind, KIND_WORDS, 'Choose the form')}
          {dateInput('physical-exam', 'Exam date', 'exam')}
          {select('physical-signer', 'Signed by', form.signer, (v) => set('signer', v),
            (kind ? SIGNERS_BY_KIND[kind] : []).map((s) => [s, s] as const), kind ? 'Choose who signed' : 'Choose the form first')}
          {kind === 'usab_athlete' && (
            <p className="t-body text-[color:var(--bone-300)]">
              The athlete physical form (rev. 6/2026) accepts an MD, DO, NP or PA. The Medical Handbook (rev. 15 May 2026, 1.6) names
              an MD or DO. Record whoever signed.
            </p>
          )}
          {kind && kind !== 'commission_annual' && select('physical-outcome', 'Outcome, as the form prints it', form.outcome,
            (v) => set('outcome', v), OUTCOME_WORDS.filter(([o]) => OUTCOMES_BY_KIND[kind].includes(o)), 'Choose the outcome')}
          {kind === 'usab_masters' && (
            <>
              {dateInput('physical-eye', 'Eye exam date (every 5 years)', 'eye')}
              {select('physical-ekg', 'Exercise EKG result', form.ekg, (v) => set('ekg', v), EKG_WORDS, 'Not recorded')}
              {dateInput('physical-ekg-on', 'Exercise EKG date', 'ekgOn')}
            </>
          )}
          <div className="field">
            <label className="t-label" htmlFor="physical-note">Note</label>
            <textarea id="physical-note" className="textarea input--kiosk" rows={2} maxLength={500} value={form.note}
              onChange={(event) => set('note', event.target.value)} />
          </div>
          <div className="flex flex-wrap gap-[var(--s3)]">
            <button type="button" className="btn" onClick={() => void submit()}>{busy ? 'Saving…' : 'Save physical'}</button>
            <button type="button" className="btn btn--ghost" onClick={() => { setOpen(false); setForm(EMPTY); clearOutcome(); }}>Cancel</button>
          </div>
        </fieldset>
      ) : onFile && !readError && (
        <button type="button" className="btn btn--ghost" disabled={busy || locked} onClick={() => { setOpen(true); clearOutcome(); setOutcomeAt(null); }}>
          Record a physical
        </button>
      )}

      {outcomeArea(outcomeBelow)}
    </section>
  );
}
