'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { ATHLETE_SAFETY_PAGE, handOffArrivalAthlete, isPlainClick } from '@/components/decisionLoopArrival';
import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import { formatCalendarDay } from '@/lib/calendarDay';
import { apiBase } from '@/src/lib/apiBase';
import { gymDayIso } from '@/src/lib/gymTime';
import { MEDICAL_RESTRICTION_SOURCE_WORDS } from '@/src/lib/medicalRestrictionWords';
import { refusalWords } from '@/src/lib/serverRefusalWords';

// Bout records, the staff record (Backbone P8; lane BB-2), under Bout History
// for the athlete the coach picked, remounted (a key) for another athlete.
// BB2-9a: the list and the reading; BB2-9b: recording; BB2-9c: on a live bout,
// answering the restriction question once, linking the member's medical
// restriction once, marking it entered in error (gym admin), and on a KO the
// way to record the restriction (Rule 15.6(4)) on Athlete Safety.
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
/** The P22 sources, in the medical restrictions panel's words: one shared list (lane BB2-FU, FU-4). */
export const SOURCE_WORDS: ReadonlyArray<readonly [string, string]> = MEDICAL_RESTRICTION_SOURCE_WORDS;
const ASKED = ['ko', 'rsc', 'rsc_i'];
const ANSWER_WORDS: Readonly<Record<string, string>> = { yes: 'yes', no: 'no', unknown: 'not known' };
const question = (method: string) =>
  (method === 'ko' ? 'Was a restriction issued after this knockout?' : 'Did the ringside physician issue a Restriction Affidavit?');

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

interface Entry {
  entry_id: string; competition_name: string; competition_date: string; competition_status: string; sanctioning_body: string;
  result: string | null;
}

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
    .every((key) => typeof (e as Record<string, unknown>)[key] === 'string') && (e.result === null || typeof e.result === 'string');
};

interface Restriction { restriction_id: string; source: string; start_date: string; minimum_end_date: string; voided_at: string | null }

const isRestriction = (value: unknown): value is Restriction => {
  const r = value as Record<string, unknown> | null;
  return !!r && ['restriction_id', 'source', 'start_date', 'minimum_end_date'].every((key) => typeof r[key] === 'string')
    && (r.voided_at === null || typeof r.voided_at === 'string');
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

const NOT_LINKED = 'none';
const NOT_KNOWN = 'The answer did not come back, so this bout may or may not have saved. The list was read again: check it before recording this bout again.';
const ROW_NOT_KNOWN = 'No reply came back, so this may or may not have saved. The list was read again: check it before trying again.';
/** The route's ranges (recordInput), in words: mirrored, never stricter. */
const RANGES: ReadonlyArray<readonly ['scheduled' | 'completed' | 'length', number, number, string]> = [
  ['scheduled', 1, 15, 'Rounds scheduled is a whole number from 1 to 15.'],
  ['completed', 0, 15, 'Rounds completed is a whole number from 0 to 15.'],
  ['length', 30, 300, 'Round length is in seconds: a whole number from 30 to 300.'],
];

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
  // The bout whose action the outcome answers, shown in its row; null: the record form's.
  const [outcomeAt, setOutcomeAt] = useState<string | null>(null);
  const [acting, setActing] = useState<{ id: string; kind: 'link' | 'void' } | null>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  // Read when a link opens, never before: the bouts' read stays one read.
  const [restrictions, setRestrictions] = useState<Restriction[] | 'loading' | 'failed'>('loading');
  const restrictionSeq = useRef(0);
  const session = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null);
  // The client session names a gym admin 'admin' (ClubRole); the route admits
  // organization_admin and admin to void and refuses everyone else.
  const viewerCanVoid = session?.role === 'admin';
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

  const refuse = (text: string, at: string | null = null) => { setOutcomeAt(at); setUnsure(false); setSaved(null); setRefusal(text); };
  const clearOutcome = () => { setRefusal(null); setUnsure(false); setSaved(null); };

  /**
   * One write at a time: every caller returns while `writing` is held (a ref, so
   * two taps in one frame still send one), before any refusal of its own.
   * A 4xx changed nothing; a 5xx or no answer may have saved, so it says not
   * known. `settle` runs unless refused; the list is read again either way.
   */
  const post = async (body: Record<string, unknown>, done: string, at: string | null, notKnown: string, settle: () => void) => {
    writing.current = true;
    setBusy(true);
    setRefusal(null);
    setUnsure(false);
    setSaved(null);
    setOutcomeAt(at);
    let outcome: 'saved' | 'refused' | 'unknown' = 'unknown';
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/bout-records`, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      if (response.ok) {
        outcome = 'saved';
      } else {
        const payload = ((await response.json().catch(() => null)) ?? {}) as { error?: string };
        outcome = response.status < 500 ? 'refused' : 'unknown';
        if (live.current) {
          setUnsure(outcome === 'unknown');
          setRefusal(outcome === 'unknown' ? notKnown : refusalWords({ error: payload.error, status: response.status }));
        }
      }
    } catch {
      if (live.current) {
        setUnsure(true);
        setRefusal(notKnown);
      }
    } finally {
      if (live.current) {
        if (outcome === 'saved') setSaved(done);
        // Unknown settles too: the list, read again, shows whether it saved.
        if (outcome !== 'refused') settle();
        await read();
      }
      writing.current = false;
      if (live.current) setBusy(false);
    }
    return outcome;
  };
  // A new method asks its own restriction question afresh.
  const set = (field: keyof typeof EMPTY, value: string) =>
    setForm((f) => ({ ...f, [field]: value, ...(field === 'method' ? { restriction: '' } : {}) }));
  const today = gymDayIso();
  // Not offered: an entry a live bout already reads, a cancelled competition, or one dated after today.
  const linkable = (entries ?? []).filter((e) => e.competition_status !== 'cancelled'
    && !(bouts ?? []).some((b) => b.entry_id === e.entry_id && !b.voided_at)
    && (!today || e.competition_date.slice(0, 10) <= today));
  const entry = linkable.find((e) => e.entry_id === form.entryId) ?? null;
  // An entry chosen before the last read and no longer offered: the select never shows a choice it does not have.
  const stale = form.entryId !== '' && form.entryId !== NOT_LINKED && !entry;
  const unlinked = !entry && (form.entryId === NOT_LINKED || linkable.length === 0);
  const asked = ASKED.includes(form.method);

  const submit = async () => {
    if (writing.current) return;
    if (stale) {
      set('entryId', '');
      refuse('That competition entry is no longer on the list. Choose again, or record the bout not linked.');
      return;
    }
    if (!entry && !unlinked) {
      refuse('Choose the competition entry, or Not linked to a competition entry.');
      return;
    }
    if (!form.type || !form.method || form.completed.trim() === '') {
      refuse('Choose the bout type and the method, and enter the rounds completed; Save needs all three.');
      return;
    }
    const numbers = { scheduled: whole(form.scheduled), length: whole(form.length), completed: whole(form.completed) };
    for (const [field, min, max, rangeWords] of RANGES) {
      const n = numbers[field];
      if (n === undefined || (n !== null && (n < min || n > max))) {
        refuse(rangeWords);
        return;
      }
    }
    if (typeof numbers.scheduled === 'number' && typeof numbers.completed === 'number' && numbers.completed > numbers.scheduled) {
      refuse('Rounds completed cannot be more than the rounds scheduled.');
      return;
    }
    if (form.method === 'dev_bout' && (form.type !== 'developmental' || entry || form.result !== 'no_decision')) {
      refuse('A Dev Bout is developmental, not linked to a competition entry, with the result No decision.');
      return;
    }
    if (!entry && form.result === 'no_decision' && form.type !== 'developmental') {
      refuse('No decision is the result of a developmental bout only.');
      return;
    }
    const body: Record<string, unknown> = {
      action: 'record', athlete_id: athleteId, bout_type: form.type, method: form.method, rounds_completed: numbers.completed,
    };
    if (entry) {
      body.entry_id = entry.entry_id;
      if (!entry.sanctioning_body.trim()) {
        if (!form.body.trim()) {
          refuse('The competition has no sanctioning body on file. Enter it.');
          return;
        }
        body.sanctioning_body = form.body.trim();
      }
    } else {
      if (!form.date || !form.body.trim() || !form.result) {
        refuse('A bout not linked to a competition entry needs its date, sanctioning body and result.');
        return;
      }
      if (today && form.date > today) {
        refuse('The bout date cannot be after today.');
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
    // Unknown closes the form too: a kept form invites a second copy.
    await post(body, 'Bout saved.', null, NOT_KNOWN, () => { setOpen(false); setForm(EMPTY); });
  };

  // Each row's own inputs, by bout.
  const typed = (id: string, field: string) => inputs[`${id}:${field}`] ?? '';
  const enter = (id: string, field: string, value: string) => setInputs((all) => ({ ...all, [`${id}:${field}`]: value }));
  const forget = (id: string, field: string) => setInputs((all) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== `${id}:${field}`)));
  const close = (id: string, field: string) => { forget(id, field); setActing(null); };
  // The route's link rule: live, the member's, starting on or after the bout.
  const offered = (bout: StaffBout) =>
    (Array.isArray(restrictions) ? restrictions.filter((r) => !r.voided_at && r.start_date >= bout.bout_date) : [])
      .sort((x, y) => x.start_date.localeCompare(y.start_date));

  const answer = async (bout: StaffBout) => {
    if (writing.current) return;
    const value = typed(bout.bout_id, 'answer');
    if (value !== 'yes' && value !== 'no') {
      refuse('Choose yes or no first.', bout.bout_id);
      return;
    }
    await post({ action: 'answer_restriction', bout_id: bout.bout_id, restriction_issued: value }, 'Answer saved.', bout.bout_id,
      ROW_NOT_KNOWN, () => forget(bout.bout_id, 'answer'));
  };

  const readRestrictions = async () => {
    setRestrictions('loading');
    const seq = ++restrictionSeq.current;
    const current = () => live.current && seq === restrictionSeq.current;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/medical-restrictions?athlete_id=${encodeURIComponent(athleteId)}`,
        { method: 'GET', credentials: 'include' });
      const payload = ((await response.json().catch(() => null)) ?? {}) as { restrictions?: unknown };
      if (!current()) return;
      // One row it cannot read makes "none starts after this bout" unsayable, so the read counts as failed.
      const rows = payload.restrictions;
      setRestrictions(response.ok && Array.isArray(rows) && rows.every(isRestriction) ? rows : 'failed');
    } catch {
      if (current()) setRestrictions('failed');
    }
  };
  const openLink = (id: string) => {
    clearOutcome();
    setActing({ id, kind: 'link' });
    void readRestrictions();
  };

  const link = async (bout: StaffBout) => {
    if (writing.current) return;
    const id = typed(bout.bout_id, 'link');
    if (!offered(bout).some((r) => r.restriction_id === id)) {
      refuse('Choose the restriction first.', bout.bout_id);
      return;
    }
    const outcome = await post({ action: 'link_restriction', bout_id: bout.bout_id, restriction_id: id }, 'Restriction linked.',
      bout.bout_id, ROW_NOT_KNOWN, () => close(bout.bout_id, 'link'));
    // A refusal may mean the list changed since it was read (a restriction marked entered in error): read it again.
    if (outcome === 'refused' && live.current) void readRestrictions();
  };

  const markVoid = async (bout: StaffBout) => {
    if (writing.current) return;
    const reason = typed(bout.bout_id, 'void').trim();
    if (!reason) {
      refuse('Say why this record was entered in error.', bout.bout_id);
      return;
    }
    await post({ action: 'void', bout_id: bout.bout_id, reason }, 'Marked entered in error.', bout.bout_id, ROW_NOT_KNOWN,
      () => close(bout.bout_id, 'void'));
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
  const input = (id: string, label: string, field: keyof typeof EMPTY, type = 'text',
    extra: { inputMode?: 'numeric'; maxLength?: number; max?: string } = {}) => (
    <div className="field">
      <label className="t-label" htmlFor={id}>{label}</label>
      <input id={id} type={type} inputMode={extra.inputMode} maxLength={extra.maxLength} max={extra.max} className="input input--kiosk" value={form[field]}
        onChange={(event) => set(field, event.target.value)} />
    </div>
  );

  const retry = () => {
    setReadError(null);
    setBouts(null);
    void read();
  };

  const outcome = (
    <>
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
    </>
  );
  // A row's outcome shows in its row; one whose row is not on screen shows below.
  const outcomeBelow = outcomeAt === null || readError !== null || !(bouts ?? []).some((b) => b.bout_id === outcomeAt);

  /** What a live bout takes: the restriction answer, a link, a void (gym admin), and on a KO the way to record one. */
  const actions = (bout: StaffBout) => {
    const id = bout.bout_id;
    const linking = acting?.id === id && acting.kind === 'link';
    const voiding = acting?.id === id && acting.kind === 'void';
    // The route's guard: nothing linked yet, and not answered no or not known.
    const canLink = !bout.restriction_id && (bout.restriction_issued === null || bout.restriction_issued === 'yes');
    const choices = offered(bout);
    const cancel = (
      <button type="button" className="btn btn--ghost" onClick={() => { close(id, voiding ? 'void' : 'link'); clearOutcome(); }}>Cancel</button>
    );
    return (
      <fieldset disabled={busy} className="border-0 p-0 m-0 space-y-[var(--s2)]"
        aria-label={`The bout of ${formatCalendarDay(bout.bout_date)}${bout.competition_name ? `, ${bout.competition_name}` : ''}`}>
        {bout.restriction_issued === 'unknown' && (
          <div className="flex flex-wrap items-end gap-[var(--s3)]">
            <div className="field">
              <label className="t-label" htmlFor={`bout-answer-${id}`}>{question(bout.method)}</label>
              <select id={`bout-answer-${id}`} className="select input--kiosk" value={typed(id, 'answer')}
                onChange={(event) => enter(id, 'answer', event.target.value)}>
                <option value="">Choose yes or no</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </div>
            <button type="button" className="btn btn--ghost" onClick={() => void answer(bout)}>
              {typed(id, 'answer') === 'yes' ? 'Save answer: Yes' : typed(id, 'answer') === 'no' ? 'Save answer: No' : 'Save answer'}
            </button>
          </div>
        )}
        <div className="flex flex-wrap gap-[var(--s3)]">
          {bout.method === 'ko' && bout.result !== 'won' && !bout.restriction_id && (
            <Link href={`${ATHLETE_SAFETY_PAGE}#medical-restrictions`} className="btn btn--ghost" aria-disabled={busy || undefined}
              onClick={(event) => {
                // While a write is out, leaving would hide its outcome.
                if (busy) event.preventDefault();
                else if (isPlainClick(event)) handOffArrivalAthlete(athleteId, ATHLETE_SAFETY_PAGE);
              }}>
              Record the restriction
            </Link>
          )}
          {canLink && !linking && (
            <button type="button" className="btn btn--ghost" onClick={() => void openLink(id)}>Link a medical restriction</button>
          )}
          {viewerCanVoid && !voiding && (
            <button type="button" className="btn btn--ghost" onClick={() => { clearOutcome(); setActing({ id, kind: 'void' }); }}>
              Mark entered in error
            </button>
          )}
        </div>
        {linking && canLink && (restrictions === 'loading' ? (
          <p className="t-muted">Loading the medical restrictions…</p>
        ) : restrictions === 'failed' ? (
          <div className="space-y-[var(--s2)]">
            <p className="t-body">The medical restrictions could not be loaded, so none can be linked now. This does not mean there are none.</p>
            {cancel}
          </div>
        ) : choices.length === 0 ? (
          <div className="space-y-[var(--s2)]">
            <p className="t-body">No medical restriction of this athlete starts on or after this bout, so none can be linked.</p>
            {cancel}
          </div>
        ) : (
          <div className="flex flex-wrap items-end gap-[var(--s3)]">
            <div className="field">
              <label className="t-label" htmlFor={`bout-link-${id}`}>Medical restriction starting on or after this bout</label>
              <select id={`bout-link-${id}`} className="select input--kiosk" value={typed(id, 'link')}
                onChange={(event) => enter(id, 'link', event.target.value)}>
                <option value="">Choose the restriction</option>
                {choices.map((r) => (
                  <option key={r.restriction_id} value={r.restriction_id}>
                    From {formatCalendarDay(r.start_date)} · {words(SOURCE_WORDS, r.source)} · minimum end date {formatCalendarDay(r.minimum_end_date)}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" className="btn btn--ghost" onClick={() => void link(bout)}>Link restriction</button>
            {cancel}
          </div>
        ))}
        {voiding && (
          <div className="flex flex-wrap items-end gap-[var(--s3)]">
            <div className="field grow">
              <label className="t-label" htmlFor={`bout-void-${id}`}>Entered in error? Say why (gym admin only)</label>
              <input id={`bout-void-${id}`} className="input input--kiosk" maxLength={500} value={typed(id, 'void')}
                onChange={(event) => enter(id, 'void', event.target.value)} />
            </div>
            <button type="button" className="btn btn--ghost" onClick={() => void markVoid(bout)}>Mark entered in error</button>
            {cancel}
          </div>
        )}
      </fieldset>
    );
  };

  return (
    <section data-kept="" className="md:col-span-2 mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]"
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
        <p className="t-muted">Loading the bout records…</p>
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
                  {!bout.voided_at && actions(bout)}
                  {outcomeAt === bout.bout_id && outcome}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {open ? (
        <fieldset disabled={busy} className="mat-paper rounded-[var(--r-md)] p-[var(--s3)] space-y-[var(--s3)] border-0 m-0">
          <legend className="t-eyebrow">Record a bout</legend>
          <div className="field">
            <label className="t-label" htmlFor="bout-entry">Competition entry</label>
            <select id="bout-entry" className="select input--kiosk" aria-describedby={entries === null ? 'bout-entry-hint' : undefined}
              value={entry ? entry.entry_id : unlinked && linkable.length > 0 ? NOT_LINKED : ''} onChange={(event) => set('entryId', event.target.value)}>
              {linkable.length > 0 && <option value="">Choose the competition entry, or Not linked</option>}
              <option value={linkable.length > 0 ? NOT_LINKED : ''}>Not linked to a competition entry</option>
              {linkable.map((e) => (
                <option key={e.entry_id} value={e.entry_id}>{formatCalendarDay(e.competition_date)} · {e.competition_name}</option>
              ))}
            </select>
            {entries === null && (
              <p id="bout-entry-hint" className="t-body">The competition entries could not be loaded; a bout can still be recorded not linked.</p>
            )}
            {stale && <p className="t-body">The competition entry chosen is no longer on the list. Choose again.</p>}
          </div>
          {entry ? (
            <>
              <p className="t-body">
                {entry.sanctioning_body.trim()
                  ? `Dated ${formatCalendarDay(entry.competition_date)}, under ${entry.sanctioning_body}: the competition's day and body.`
                  : `Dated ${formatCalendarDay(entry.competition_date)}: the competition's day.`}
              </p>
              <p className="t-body">
                {entry.result
                  ? `Result: ${words(RESULT_WORDS, entry.result)} (from the competition entry).`
                  : 'No result on the competition entry yet; a gym admin records it there.'}
              </p>
              {!entry.sanctioning_body.trim()
                && input('bout-body', 'Sanctioning body (the competition has none on file)', 'body', 'text', { maxLength: 200 })}
            </>
          ) : unlinked && (
            <>
              {input('bout-date', 'Bout date', 'date', 'date', { max: today ?? undefined })}
              {input('bout-body', 'Sanctioning body', 'body', 'text', { maxLength: 200 })}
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
          {asked && select('bout-restriction', question(form.method), 'restriction', [['yes', 'Yes'], ['no', 'No']], 'Not known')}
          {input('bout-scheduled', 'Rounds scheduled', 'scheduled', 'text', { inputMode: 'numeric' })}
          {input('bout-completed', 'Rounds completed', 'completed', 'text', { inputMode: 'numeric' })}
          {input('bout-length', 'Round length (seconds)', 'length', 'text', { inputMode: 'numeric' })}
          {select('bout-headgear', 'Headgear', 'headgear', [['yes', 'Yes'], ['no', 'No']], 'Not recorded')}
          {select('bout-gloves', 'Glove weight', 'gloves', [['10', '10 oz'], ['12', '12 oz'], ['16', '16 oz']], 'Not recorded')}
          {select('bout-presentation', 'After the bout', 'presentation', PRESENTATION_WORDS, 'Not recorded')}
          <div className="field">
            <label className="t-label" htmlFor="bout-note">Coach note</label>
            <textarea id="bout-note" className="input input--kiosk" maxLength={2000} value={form.note}
              onChange={(event) => set('note', event.target.value)} />
          </div>
          <div className="flex flex-wrap gap-[var(--s3)]">
            <button type="button" className="btn" onClick={() => void submit()}>{busy ? 'Saving…' : 'Save bout'}</button>
            <button type="button" className="btn btn--ghost" onClick={() => { setOpen(false); setForm(EMPTY); clearOutcome(); }}>Cancel</button>
          </div>
        </fieldset>
      ) : (
        // Not before the first read settles: until then the entries are not known.
        <button type="button" className="btn btn--ghost" disabled={busy || readError === NO_ACCESS || (bouts === null && readError === null)}
          onClick={() => { setOpen(true); clearOutcome(); }}>
          Record a bout
        </button>
      )}

      {outcomeBelow && outcome}
    </section>
  );
}
