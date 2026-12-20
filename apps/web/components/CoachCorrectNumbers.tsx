'use client';

import { useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { COACH_CORRECT_EMPTY_CLEARED_LINE } from '@/src/shared/coachCorrectLines';
import { COACH_DOSE_AMOUNT_LABEL, COACH_NUMBER_KEYS, COACH_NUMBER_LABELS, COACH_SPLIT_DOSE_WORD, type CoachNumberKey } from '@/src/shared/coachFoodLines';
import { DOSE_AMOUNT_FIELD_LABELS, DOSE_PER_WORDS, DOSE_UNIT_WORDS, NOT_REPORTED, SPLIT_DOSE_LABEL } from '@/src/shared/nutritionLogLines';
import { readWriterName } from '@/src/shared/coachWriterName';
import { typedNumberOrText } from '@/src/shared/typedNumber';

import { Buttons, type Found, Notes, type Now, useCorrect } from './CoachCorrectWords';

// The coach's CORRECT forms for the athlete's NUMBERS and DOSE AMOUNT (NUTRI-2 N2-11a, lane S4e; App Overwatch 2026-12-20: scope and words OK as PROPOSED), over the LIVE routes POST coach/athlete-intake-amounts
// (corrects_amount_id) and coach/athlete-supplement-doses (use_id). Same pattern as the words forms (CoachCorrectWords.tsx): the form opens FILLED from the stored row; the whole day is posted (a box left empty is
// cleared); the server is the gate and its refusal words show verbatim with the typing kept; just before the POST the athlete's rows are read again and a row changed meanwhile sends NOTHING ("Changed by <the athlete |
// a coach> on <date>:" and what is there now, the form now corrects THAT row, one explicit Save after). A number goes to the server as typed (the shared parse), so ITS words answer a bad value. NOTHING is calculated,
// converted, compared or suggested here, and the coach's own dose is not checked: the server's check line already shows on the dose block.

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (table: object, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key);
const isWriter = (value: unknown): value is 'athlete' | 'staff' => value === 'athlete' || value === 'staff';
/** The writer's name on a re-read row, by the one rule (coachWriterName.ts): a non-empty string, else null ("a coach"). */
const nameOf = (row: Record<string, unknown>): string | null => { const writer = readWriterName(row); return writer.ok ? writer.name : null; };
const readable = (row: Record<string, unknown>): boolean => isWriter(row.written_by) && typeof row.written_at === 'string' && !Number.isNaN(Date.parse(row.written_at));

// ---- A day's numbers ----

export type NumbersToCorrect = { amount_id: string; logged_on: string } & Record<CoachNumberKey, number | null>;

const numberLines = (row: Record<string, unknown>): Array<[string, string]> => COACH_NUMBER_KEYS.map((key) => [COACH_NUMBER_LABELS[key], typeof row[key] === 'number' ? String(row[key]) : NOT_REPORTED]);

async function readCurrentNumbers(athleteId: string, loggedOn: string): Promise<Now> {
  try {
    const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-intake-amounts?athlete_id=${encodeURIComponent(athleteId)}`, { method: 'GET', credentials: 'include' });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    if (!isRecord(payload) || !Array.isArray(payload.days)) return null;
    for (const raw of payload.days) if (!isRecord(raw) || typeof raw.amount_id !== 'string' || typeof raw.logged_on !== 'string' || !readable(raw)) return null;
    const row = (payload.days as Array<Record<string, unknown>>).find((candidate) => candidate.logged_on === loggedOn);
    if (!row) return null;
    return { id: row.amount_id as string, changed: { by: row.written_by as 'athlete' | 'staff', name: nameOf(row), at: row.written_at as string, lines: numberLines(row) } } satisfies Found;
  } catch {
    return null;
  }
}

export function CorrectNumbersForm({ athleteId, day, onDone, onCancel }: { athleteId: string; day: NumbersToCorrect; onDone: () => void; onCancel: () => void }) {
  const id = useId();
  const [values, setValues] = useState<Record<CoachNumberKey, string>>(() => Object.fromEntries(COACH_NUMBER_KEYS.map((key) => [key, day[key] === null ? '' : String(day[key])])) as Record<CoachNumberKey, string>);
  const { saving, error, changed, save } = useCorrect(
    async (targetId) => fetch(`${apiBase()}/api/pilot/coach/athlete-intake-amounts`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ athlete_id: athleteId, corrects_amount_id: targetId, ...Object.fromEntries(COACH_NUMBER_KEYS.map((key) => [key, values[key].trim() === '' ? null : typedNumberOrText(values[key])])) }),
    }),
    () => readCurrentNumbers(athleteId, day.logged_on),
    day.amount_id,
    onDone,
  );
  return (
    <div className="space-y-[var(--s2)]" data-testid="coach-correct-numbers-form">
      <p className="t-label">{formatCalendarDay(day.logged_on)}</p>
      {COACH_NUMBER_KEYS.map((key) => (
        <div key={key} className="space-y-[var(--s1)]">
          <label className="t-label block" htmlFor={`${id}-${key}`}>{COACH_NUMBER_LABELS[key]}</label>
          <input id={`${id}-${key}`} inputMode="decimal" className="input" disabled={saving} value={values[key]} onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))} />
        </div>
      ))}
      <p className="t-muted">{COACH_CORRECT_EMPTY_CLEARED_LINE}</p>
      <Notes changed={changed} error={error} />
      <Buttons saving={saving} onSave={() => void save()} onCancel={onCancel} />
    </div>
  );
}

// ---- An entry's dose amount ----

export interface DoseToCorrect { dose_id: string; use_id: string; amount: number; unit: keyof typeof DOSE_UNIT_WORDS; per: keyof typeof DOSE_PER_WORDS; split: boolean }

const doseLines = (row: Record<string, unknown>): Array<[string, string]> => {
  const unit = typeof row.unit === 'string' && hasOwn(DOSE_UNIT_WORDS, row.unit) ? DOSE_UNIT_WORDS[row.unit as keyof typeof DOSE_UNIT_WORDS] : NOT_REPORTED;
  const per = typeof row.per === 'string' && hasOwn(DOSE_PER_WORDS, row.per) ? DOSE_PER_WORDS[row.per as keyof typeof DOSE_PER_WORDS].toLowerCase() : NOT_REPORTED;
  return [[COACH_DOSE_AMOUNT_LABEL, `${typeof row.amount === 'number' ? row.amount : NOT_REPORTED} ${unit} ${per}${row.split === true ? `, ${COACH_SPLIT_DOSE_WORD}` : ''}`]];
};

/**
 * The dose now in force for an entry that was REPLACED (corrected) once after the form opened, when the dose was replaced too: neither the dose id nor the old entry id is on
 * the list any more (the list holds only current entries). The entries list says which entry replaced which: the entry in force names the one it replaced, so find it and take
 * ITS dose. The walk follows more links if the list holds them, but in production the list holds only current entries, so a SECOND replacement leaves no link from the old entry
 * and ends in "changed again" (nothing sent). Undefined when the entry was not replaced or the entry in force has no dose (the caller says "changed again"); null when the entries cannot be read (the caller
 * says "Couldn't save"). Nothing is guessed: a link that is not in the list ends the walk.
 */
async function doseOnReplacedEntry(athleteId: string, useId: string, doses: Array<Record<string, unknown>>): Promise<Record<string, unknown> | undefined | null> {
  const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-supplements?athlete_id=${encodeURIComponent(athleteId)}`, { method: 'GET', credentials: 'include' });
  if (!response.ok) return null;
  const payload: unknown = await response.json();
  if (!isRecord(payload) || !Array.isArray(payload.entries)) return null;
  for (const raw of payload.entries) if (!isRecord(raw) || typeof raw.use_id !== 'string') return null;
  const entries = payload.entries as Array<Record<string, unknown>>;
  let cursor = useId;
  for (let hops = 0; hops < entries.length; hops += 1) {
    const next = entries.find((candidate) => candidate.supersedes_use_id === cursor);
    if (!next) break;
    cursor = next.use_id as string;
  }
  if (cursor === useId) return undefined;
  return doses.find((candidate) => candidate.use_id === cursor);
}

/** The dose in force for this entry: the same dose id while it stands, else the dose now in force for the entry (the entry itself may have been corrected, which moves its dose to the new entry id). Null when it cannot be read. */
async function readCurrentDose(athleteId: string, doseId: string, useId: string, useIdOf: { current: string }): Promise<Now> {
  try {
    const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-supplement-doses?athlete_id=${encodeURIComponent(athleteId)}`, { method: 'GET', credentials: 'include' });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    if (!isRecord(payload) || !Array.isArray(payload.doses)) return null;
    for (const raw of payload.doses) if (!isRecord(raw) || typeof raw.dose_id !== 'string' || typeof raw.use_id !== 'string' || !readable(raw)) return null;
    const doses = payload.doses as Array<Record<string, unknown>>;
    const row = doses.find((candidate) => candidate.dose_id === doseId) ?? doses.find((candidate) => candidate.use_id === useId) ?? (await doseOnReplacedEntry(athleteId, useId, doses));
    if (row === null) return null;
    if (!row) return 'lost';
    // The save goes to the entry the dose is NOW on (a corrected entry has a new id).
    useIdOf.current = row.use_id as string;
    return { id: row.dose_id as string, changed: { by: row.written_by as 'athlete' | 'staff', name: nameOf(row), at: row.written_at as string, lines: doseLines(row) } };
  } catch {
    return null;
  }
}

export function CorrectDoseForm({ athleteId, dose, onDone, onCancel }: { athleteId: string; dose: DoseToCorrect; onDone: () => void; onCancel: () => void }) {
  const id = useId();
  const [amount, setAmount] = useState(String(dose.amount));
  const [unit, setUnit] = useState<string>(dose.unit);
  const [per, setPer] = useState<string>(dose.per);
  const [split, setSplit] = useState(dose.split);
  const useIdNow = useRef(dose.use_id);
  const { saving, error, changed, save } = useCorrect(
    async () => fetch(`${apiBase()}/api/pilot/coach/athlete-supplement-doses`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ athlete_id: athleteId, use_id: useIdNow.current, amount: typedNumberOrText(amount), unit, per, split }),
    }),
    (targetDoseId) => readCurrentDose(athleteId, targetDoseId, dose.use_id, useIdNow),
    dose.dose_id,
    onDone,
  );
  const canSave = amount.trim() !== '' && unit !== '' && per !== '';
  return (
    <div className="space-y-[var(--s2)]" data-testid="coach-correct-dose-form">
      <div className="space-y-[var(--s1)]">
        <label className="t-label block" htmlFor={`${id}-amount`}>{DOSE_AMOUNT_FIELD_LABELS.amount}</label>
        <input id={`${id}-amount`} inputMode="decimal" className="input" disabled={saving} value={amount} onChange={(event) => setAmount(event.target.value)} />
      </div>
      <div className="space-y-[var(--s1)]">
        <label className="t-label block" htmlFor={`${id}-unit`}>{DOSE_AMOUNT_FIELD_LABELS.unit}</label>
        <select id={`${id}-unit`} className="input" disabled={saving} value={unit} onChange={(event) => setUnit(event.target.value)}>
          {(Object.keys(DOSE_UNIT_WORDS) as Array<keyof typeof DOSE_UNIT_WORDS>).map((key) => <option key={key} value={key}>{DOSE_UNIT_WORDS[key]}</option>)}
        </select>
      </div>
      <div className="space-y-[var(--s1)]">
        <label className="t-label block" htmlFor={`${id}-per`}>{DOSE_AMOUNT_FIELD_LABELS.per}</label>
        <select id={`${id}-per`} className="input" disabled={saving} value={per} onChange={(event) => setPer(event.target.value)}>
          {(Object.keys(DOSE_PER_WORDS) as Array<keyof typeof DOSE_PER_WORDS>).map((key) => <option key={key} value={key}>{DOSE_PER_WORDS[key]}</option>)}
        </select>
      </div>
      <label className="t-label flex items-center gap-[var(--s2)]" htmlFor={`${id}-split`}>
        <input id={`${id}-split`} type="checkbox" disabled={saving} checked={split} onChange={(event) => setSplit(event.target.checked)} />
        {SPLIT_DOSE_LABEL}
      </label>
      <Notes changed={changed} error={error} />
      <Buttons saving={saving} saveBlocked={!canSave} onSave={() => void save()} onCancel={onCancel} />
    </div>
  );
}
