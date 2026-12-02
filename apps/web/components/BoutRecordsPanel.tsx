'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { formatCalendarDay } from '@/lib/calendarDay';
import { apiBase } from '@/src/lib/apiBase';
import { NOT_SURE, refusalWords } from '@/src/lib/serverRefusalWords';

// Bout records, the staff record (Backbone P8; lane BB-2), under Bout History
// for the athlete the coach picked, remounted (a key) for another athlete.
// BB2-9a: the list and the reading; BB2-9b: recording; answer, link and void
// are BB2-9c.
//
// A LINKED bout reads its competition entry's result and is dated the
// competition's day under its sanctioning body (plan Q5 A); the result is
// recorded on the entry, never here. An unlinked bout carries its own.
// Unknown is never shown as none: a missing result, glove weight, headgear or
// post-bout presentation reads "not recorded".
//
// THE THIRD-KNOCKOUT READING is the server's (every USA Boxing figure with its
// source, none picked). It is shown, never enforced: nothing here refuses or
// holds anything. It reimplements no authorization: the route decides standing
// and every rule; this sends the form and shows what the server answered.

const NO_ACCESS = 'You don’t have access to this athlete’s bout records. They are shown to the coaches and organization admins of the athlete’s own gym.';
const NOT_READ = 'The bout records could not be loaded. This does not mean there are none.';

export const BOUT_TYPE_WORDS: ReadonlyArray<readonly [string, string]> = [['competitive', 'Competitive'], ['developmental', 'Developmental']];
export const METHOD_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['wp_unanimous', 'Points, unanimous (WP)'], ['wp_split', 'Points, split (WP)'], ['rsc', 'Referee stopped contest (RSC)'],
  ['rsc_i', 'Referee stopped contest, injury (RSC-I)'], ['ko', 'Knockout (KO)'], ['abd', 'Abandoned (ABD)'],
  ['dq', 'Disqualification (DQ)'], ['wo', 'Walkover (WO)'], ['no_show', 'No show'], ['dev_bout', 'Dev Bout'],
  ['other_non_usab', 'Other / non-USA Boxing'],
];
export const RESULT_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['won', 'Won'], ['lost', 'Lost'], ['draw', 'Draw'], ['no_decision', 'No decision'], ['no_contest', 'No contest'],
];
export const PRESENTATION_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['normal', 'Normal'], ['slowed', 'Slowed'], ['unsteady', 'Unsteady'], ['withdrawn', 'Withdrawn'], ['other_concern', 'Other concern'],
];
const ASKED = ['ko', 'rsc', 'rsc_i'];
const ANSWER_WORDS: Readonly<Record<string, string>> = { yes: 'yes', no: 'no', unknown: 'not known' };

const words = (pairs: ReadonlyArray<readonly [string, string]>, value: string | null) =>
  pairs.find(([key]) => key === value)?.[1] ?? value ?? 'Not recorded';
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

interface ThirdKnockout {
  status: 'third' | 'not_known';
  ko_losses: number;
  ko_result_not_recorded: number;
  from: string;
  to: string;
  figures: { text: string; source: string }[];
  counted_from: string;
}

export interface StaffBout {
  bout_id: string;
  entry_id: string | null;
  competition_name: string | null;
  bout_date: string;
  sanctioning_body: string;
  bout_type: string;
  scheduled_rounds: number | null;
  round_length_sec: number | null;
  rounds_completed: number;
  method: string;
  result: string | null;
  lesson_note: string;
  headgear: string;
  glove_oz: number | null;
  post_bout_presentation: string | null;
  coach_note: string;
  restriction_issued: string | null;
  restriction_id: string | null;
  voided_at: string | null;
  void_reason: string | null;
  third_knockout: ThirdKnockout | null;
}

interface Entry { entry_id: string; competition_name: string; competition_date: string; competition_status: string; sanctioning_body: string }

const isThirdKnockout = (value: unknown): value is ThirdKnockout => {
  const t = value as Partial<ThirdKnockout> | null;
  return !!t && (t.status === 'third' || t.status === 'not_known') && Number.isInteger(t.ko_losses)
    && Number.isInteger(t.ko_result_not_recorded) && typeof t.from === 'string' && typeof t.to === 'string'
    && typeof t.counted_from === 'string' && Array.isArray(t.figures)
    && t.figures.every((f) => !!f && typeof f.text === 'string' && typeof f.source === 'string');
};

/** A row this screen cannot draw whole is counted, never drawn half. */
function isBout(value: unknown): value is StaffBout {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  const text = (key: string) => typeof row[key] === 'string';
  const textOrNull = (key: string) => row[key] === null || typeof row[key] === 'string';
  const intOrNull = (key: string) => row[key] === null || Number.isInteger(row[key]);
  return ['bout_id', 'bout_date', 'sanctioning_body', 'bout_type', 'method', 'lesson_note', 'headgear', 'coach_note'].every(text)
    && ['entry_id', 'competition_name', 'result', 'post_bout_presentation', 'restriction_issued', 'restriction_id', 'voided_at', 'void_reason']
      .every(textOrNull)
    && ['scheduled_rounds', 'round_length_sec', 'glove_oz'].every(intOrNull) && Number.isInteger(row.rounds_completed)
    && (row.third_knockout === null || isThirdKnockout(row.third_knockout));
}

const isEntry = (value: unknown): value is Entry => {
  const e = value as Partial<Entry> | null;
  return !!e && ['entry_id', 'competition_name', 'competition_date', 'competition_status', 'sanctioning_body']
    .every((key) => typeof (e as Record<string, unknown>)[key] === 'string');
};

/** The facts of one bout, in words. Not recorded is never none. */
export function boutFacts(bout: StaffBout): string[] {
  const rounds = bout.scheduled_rounds === null
    ? `${plural(bout.rounds_completed, 'round')} completed (rounds scheduled not recorded)`
    : `${bout.rounds_completed} of ${plural(bout.scheduled_rounds, 'round')} completed`;
  const length = bout.round_length_sec === null ? 'round length not recorded' : `${bout.round_length_sec}-second rounds`;
  const headgear = bout.headgear === 'yes' ? 'headgear' : bout.headgear === 'no' ? 'no headgear' : 'headgear not recorded';
  const gloves = bout.glove_oz === null ? 'glove weight not recorded' : `${bout.glove_oz} oz gloves`;
  return [
    `${words(BOUT_TYPE_WORDS, bout.bout_type)} · ${words(METHOD_WORDS, bout.method)} · ${rounds}, ${length}`,
    `${headgear[0].toUpperCase()}${headgear.slice(1)}, ${gloves}. After the bout: ${
      bout.post_bout_presentation === null ? 'not recorded' : words(PRESENTATION_WORDS, bout.post_bout_presentation).toLowerCase()}.`,
  ];
}

export function resultWords(bout: StaffBout): string {
  if (bout.result) return `${words(RESULT_WORDS, bout.result)}${bout.entry_id ? ' (from the competition entry)' : ''}`;
  return bout.entry_id ? 'Result not recorded on the competition entry yet' : 'Result not recorded';
}

const EMPTY = {
  entryId: '', date: '', body: '', type: '', method: '', result: '', lesson: '', scheduled: '', length: '', completed: '',
  headgear: '', gloves: '', presentation: '', note: '', restriction: '',
};

/** A whole number from the form, null when empty, undefined when it is not one. */
const whole = (text: string): number | null | undefined => (text.trim() === '' ? null : /^\d+$/.test(text.trim()) ? Number(text.trim()) : undefined);

export default function BoutRecordsPanel({ athleteId, athleteName }: { athleteId: string; athleteName: string }) {
  const [bouts, setBouts] = useState<StaffBout[] | null>(null);
  const [hidden, setHidden] = useState(0);
  const [readError, setReadError] = useState<string | null>(null);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [unsure, setUnsure] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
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
    const q = `athlete_id=${encodeURIComponent(athleteId)}`;
    const parsed = async (r: Response) => ((await r.json().catch(() => null)) ?? {}) as { error?: string; bouts?: unknown; items?: unknown };
    const [boutAnswer, entryAnswer] = await Promise.allSettled([
      fetch(`${apiBase()}/api/pilot/coach/bout-records?${q}`, { method: 'GET', credentials: 'include' })
        .then(async (r) => ({ status: r.status, ok: r.ok, payload: await parsed(r) })),
      fetch(`${apiBase()}/api/pilot/coach/athlete-competition-history?${q}`, { method: 'GET', credentials: 'include' })
        .then(async (r) => (r.ok ? (await parsed(r)).items : undefined)),
    ]);
    if (!current()) return;
    const items = entryAnswer.status === 'fulfilled' ? entryAnswer.value : undefined;
    setEntries(Array.isArray(items) ? items.filter(isEntry) : null);
    if (boutAnswer.status === 'rejected') {
      setReadError(NOT_READ);
      return;
    }
    const { status, ok, payload } = boutAnswer.value;
    if (status === 403) {
      setReadError(NO_ACCESS);
      return;
    }
    if (!ok || !Array.isArray(payload.bouts)) {
      setReadError(NOT_READ);
      return;
    }
    const shown = payload.bouts.filter(isBout);
    setReadError(null);
    setHidden(payload.bouts.length - shown.length);
    setBouts(shown);
  }, [athleteId]);

  // The read is the outside system this effect keeps in step with; its state lands after the fetch.
  useEffect(() => { void read(); }, [read]);

  const refuse = (text: string) => { setUnsure(false); setSaved(null); setRefusal(text); };
  const set = (field: keyof typeof EMPTY, value: string) => setForm((f) => ({ ...f, [field]: value }));
  const entry = entries?.find((e) => e.entry_id === form.entryId) ?? null;
  // An entry a live bout already reads, or one in a cancelled competition, is not offered.
  const linkable = (entries ?? []).filter((e) => e.competition_status !== 'cancelled'
    && !(bouts ?? []).some((b) => b.entry_id === e.entry_id && !b.voided_at));
  const asked = ASKED.includes(form.method);

  const submit = async () => {
    if (writing.current) return;
    if (!form.type || !form.method || form.completed.trim() === '') {
      refuse('Choose the bout type and the method, and enter the rounds completed; Save needs all three.');
      return;
    }
    if (form.entryId && !entry) {
      refuse('That competition entry is no longer on the list. Choose it again, or record the bout unlinked.');
      return;
    }
    const numbers = { scheduled: whole(form.scheduled), length: whole(form.length), completed: whole(form.completed) };
    if (Object.values(numbers).some((n) => n === undefined)) {
      refuse('Rounds and round length are whole numbers.');
      return;
    }
    const body: Record<string, unknown> = {
      action: 'record', athlete_id: athleteId, bout_type: form.type, method: form.method, rounds_completed: numbers.completed,
    };
    if (entry) {
      body.entry_id = entry.entry_id;
      if (!entry.sanctioning_body.trim() && form.body.trim()) body.sanctioning_body = form.body.trim();
    } else {
      if (!form.date || !form.body.trim() || !form.result) {
        refuse('A bout not linked to a competition entry needs its date, sanctioning body and result.');
        return;
      }
      if (form.result === 'lost' && !form.lesson.trim()) {
        refuse('A loss needs its lesson.');
        return;
      }
      Object.assign(body, { bout_date: form.date, sanctioning_body: form.body.trim(), result: form.result });
      if (form.lesson.trim()) body.lesson_note = form.lesson.trim();
    }
    if (numbers.scheduled !== null) body.scheduled_rounds = numbers.scheduled;
    if (numbers.length !== null) body.round_length_sec = numbers.length;
    if (form.headgear) body.headgear = form.headgear;
    if (form.gloves) body.glove_oz = Number(form.gloves);
    if (form.presentation) body.post_bout_presentation = form.presentation;
    if (form.note.trim()) body.coach_note = form.note.trim();
    if (asked && form.restriction) body.restriction_issued = form.restriction;

    writing.current = true;
    setBusy(true);
    setRefusal(null);
    setUnsure(false);
    setSaved(null);
    let outcome: 'saved' | 'refused' | 'unknown' = 'unknown';
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/bout-records`, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      if (response.ok) {
        outcome = 'saved';
      } else {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        outcome = response.status < 500 ? 'refused' : 'unknown';
        if (live.current) {
          setUnsure(outcome === 'unknown');
          setRefusal(refusalWords({ error: payload.error, status: response.status }));
        }
      }
    } catch {
      if (live.current) {
        setUnsure(true);
        setRefusal(NOT_SURE);
      }
    } finally {
      if (live.current) {
        if (outcome === 'saved') setSaved('Bout saved.');
        // Unknown closes the form too: the list, read again, shows whether it saved.
        if (outcome !== 'refused') {
          setOpen(false);
          setForm(EMPTY);
        }
        await read();
      }
      writing.current = false;
      if (live.current) setBusy(false);
    }
  };

  const select = (id: string, label: string, field: keyof typeof EMPTY, options: ReadonlyArray<readonly [string, string]>, blank: string) => (
    <div className="field">
      <label className="t-label" htmlFor={id}>{label}</label>
      <select id={id} className="select input--kiosk" value={form[field]} onChange={(event) => set(field, event.target.value)}>
        <option value="">{blank}</option>
        {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </div>
  );
  const input = (id: string, label: string, field: keyof typeof EMPTY, type = 'text', inputMode?: 'numeric') => (
    <div className="field">
      <label className="t-label" htmlFor={id}>{label}</label>
      <input id={id} type={type} inputMode={inputMode} className="input input--kiosk" value={form[field]}
        onChange={(event) => set(field, event.target.value)} />
    </div>
  );

  const retry = () => {
    setReadError(null);
    setBouts(null);
    void read();
  };

  return (
    <section className="md:col-span-2 mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]"
      aria-label={`Bout records: ${athleteName}`} data-testid="bout-records">
      <h3 className="t-eyebrow">Bout Records: {athleteName}</h3>

      {readError ? (
        <div className="space-y-[var(--s2)]">
          <p className="t-body" role="alert">{readError}</p>
          {readError === NOT_READ && (
            <button type="button" className="btn btn--ghost" onClick={retry} aria-label="Try loading the bout records again">Try again</button>
          )}
        </div>
      ) : bouts === null ? (
        <p className="t-muted">Loading the bout records...</p>
      ) : (
        <>
          {hidden > 0 && (
            <p className="t-body" data-testid="bout-records-hidden">
              {plural(hidden, 'bout record')} could not be shown, so this list is not complete.
            </p>
          )}
          {bouts.length === 0 && hidden === 0 && <p className="t-body">No bout recorded for this athlete.</p>}
          <ul className="space-y-[var(--s3)]">
            {bouts.map((bout) => {
              const tk = bout.voided_at ? null : bout.third_knockout;
              const restriction = [
                bout.restriction_issued && `Restriction issued: ${ANSWER_WORDS[bout.restriction_issued] ?? bout.restriction_issued}.`,
                bout.restriction_id && 'A medical restriction is linked to this bout; Medical restrictions shows its current state.',
              ].filter(Boolean).join(' ');
              return (
                <li key={bout.bout_id} data-testid="bout-record"
                  className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s3)] space-y-[var(--s2)]">
                  <p className="t-body font-semibold">
                    {formatCalendarDay(bout.bout_date)} · {bout.competition_name ?? 'Not linked to a competition'} · {bout.sanctioning_body}
                  </p>
                  {bout.voided_at ? (
                    <p className="t-body">Marked entered in error{bout.void_reason ? `: ${bout.void_reason}` : ''}. What was entered is kept below.</p>
                  ) : (
                    <p className="t-body">{resultWords(bout)}</p>
                  )}
                  {boutFacts(bout).map((line) => <p key={line} className="t-body">{line}</p>)}
                  {restriction && <p className="t-body">{restriction}</p>}
                  {bout.lesson_note && <p className="t-body whitespace-pre-wrap">Lesson: {bout.lesson_note}</p>}
                  {bout.coach_note && <p className="t-body whitespace-pre-wrap text-[color:var(--bone-300)]">{bout.coach_note}</p>}
                  {tk && (
                    <div className="mat-paper rounded-[var(--r-md)] p-[var(--s3)] space-y-[var(--s2)]" data-testid="bout-third-knockout">
                      <p className="t-label">
                        {tk.status === 'third'
                          ? 'Three or more knockout losses in the 365 days ending on this bout'
                          : 'Knockout losses in the 365 days ending on this bout: not every result is known'}
                      </p>
                      <p className="t-body">
                        From {formatCalendarDay(tk.from)} to {formatCalendarDay(tk.to)}: {plural(tk.ko_losses, 'KO loss', 'KO losses')}
                        {tk.ko_result_not_recorded > 0
                          ? `, and ${plural(tk.ko_result_not_recorded, 'KO bout')} whose record does not say who was knocked out (result not recorded, draw, no decision or no contest)`
                          : ''}.
                        USA Boxing&apos;s documents give different periods, listed below; none is picked here.
                      </p>
                      <ul className="space-y-[var(--s1)]">
                        {tk.figures.map((figure) => (
                          <li key={figure.source} className="t-body">{figure.text} Source: {figure.source}.</li>
                        ))}
                      </ul>
                      <p className="t-body text-[color:var(--bone-300)]">{tk.counted_from}</p>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {refusal && (
        <div className="alert alert--warning" role="alert">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <div className="alert-body">
            <p className="alert-title">{unsure ? 'Not known if saved' : 'Not saved'}</p>
            <p className="alert-msg">{refusal}</p>
          </div>
        </div>
      )}
      {saved && <p className="t-body" role="status">{saved}</p>}

      {open ? (
        <fieldset disabled={busy} className="mat-paper rounded-[var(--r-md)] p-[var(--s3)] space-y-[var(--s3)] border-0 m-0">
          <legend className="t-eyebrow">Record a bout</legend>
          <div className="field">
            <label className="t-label" htmlFor="bout-entry">Competition entry</label>
            <select id="bout-entry" className="select input--kiosk" value={form.entryId} onChange={(event) => set('entryId', event.target.value)}>
              <option value="">Not linked to a competition entry</option>
              {linkable.map((e) => (
                <option key={e.entry_id} value={e.entry_id}>{formatCalendarDay(e.competition_date)} · {e.competition_name}</option>
              ))}
            </select>
            {entries === null && <p className="t-body">The competition entries could not be loaded; a bout can still be recorded unlinked.</p>}
          </div>
          {entry ? (
            <>
              <p className="t-body">
                Dated {formatCalendarDay(entry.competition_date)}, the competition&apos;s day. The result is the entry&apos;s: record it on the competition entry.
              </p>
              {!entry.sanctioning_body.trim() && input('bout-body', 'Sanctioning body (the competition has none on file)', 'body')}
            </>
          ) : (
            <>
              {input('bout-date', 'Bout date', 'date', 'date')}
              {input('bout-body', 'Sanctioning body', 'body')}
              {select('bout-result', 'Result', 'result', RESULT_WORDS, 'Choose the result')}
              <div className="field">
                <label className="t-label" htmlFor="bout-lesson">Lesson (needed on a loss)</label>
                <textarea id="bout-lesson" className="input input--kiosk" maxLength={2000} value={form.lesson}
                  onChange={(event) => set('lesson', event.target.value)} />
              </div>
            </>
          )}
          {select('bout-type', 'Bout type', 'type', BOUT_TYPE_WORDS, 'Choose the bout type')}
          {select('bout-method', 'Method', 'method', METHOD_WORDS, 'Choose the method')}
          {asked && select('bout-restriction',
            form.method === 'ko' ? 'Was a restriction issued after this knockout?' : 'Did the ringside physician issue a Restriction Affidavit?',
            'restriction', [['yes', 'Yes'], ['no', 'No']], 'Not known')}
          {input('bout-scheduled', 'Rounds scheduled', 'scheduled', 'text', 'numeric')}
          {input('bout-completed', 'Rounds completed', 'completed', 'text', 'numeric')}
          {input('bout-length', 'Round length (seconds)', 'length', 'text', 'numeric')}
          {select('bout-headgear', 'Headgear', 'headgear', [['yes', 'Yes'], ['no', 'No']], 'Not recorded')}
          {select('bout-gloves', 'Glove weight', 'gloves', [['10', '10 oz'], ['12', '12 oz'], ['16', '16 oz']], 'Not recorded')}
          {select('bout-presentation', 'After the bout', 'presentation', PRESENTATION_WORDS, 'Not recorded')}
          <div className="field">
            <label className="t-label" htmlFor="bout-note">Coach note</label>
            <textarea id="bout-note" className="input input--kiosk" maxLength={2000} value={form.note}
              onChange={(event) => set('note', event.target.value)} />
          </div>
          <div className="flex flex-wrap gap-[var(--s3)]">
            <button type="button" className="btn" onClick={() => void submit()}>Save bout</button>
            <button type="button" className="btn btn--ghost" onClick={() => { setOpen(false); setForm(EMPTY); }}>Cancel</button>
          </div>
        </fieldset>
      ) : (
        <button type="button" className="btn btn--ghost" disabled={busy || readError === NO_ACCESS}
          onClick={() => { setOpen(true); setSaved(null); }}>
          Record a bout
        </button>
      )}
    </section>
  );
}
