'use client';

import { useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { formatGymDateNumeric, gymDayIso } from '@/src/lib/gymTime';
import {
  COACH_CORRECT_CANCEL_LABEL,
  COACH_CORRECT_CHANGED_AGAIN_LINE,
  COACH_CORRECT_EMPTY_CLEARED_LINE,
  COACH_CORRECT_FAILED_LINE,
  COACH_CORRECT_LONG_ROAD_LABEL,
  COACH_CORRECT_PICK_CLEARED_LINE,
  COACH_CORRECT_SAVE_LABEL,
  COACH_CORRECT_SAVING_LABEL,
  coachChangedByLine,
} from '@/src/shared/coachCorrectLines';
import { readWriterName } from '@/src/shared/coachWriterName';
import {
  BATCH_LABEL,
  BODY_MASS_NOTE_LABEL,
  DOSE_LABEL,
  ENDED_LABEL,
  INTAKE_BOX_KEYS,
  INTAKE_BOX_LABELS,
  NOT_REPORTED,
  PRODUCT_LABEL,
  STARTED_LABEL,
  SUPPLEMENT_NOTE_LABEL,
  TIMING_LABELS,
  WHEN_LABEL,
} from '@/src/shared/nutritionLogLines';

// The coach's CORRECT forms for the athlete's WORDS (NUTRI-2 N2-11a, lane S4d), over the LIVE routes POST coach/athlete-intake-logs and coach/athlete-supplements (coach only; the server refuses anyone else and its own
// words are shown verbatim with the typing kept). The form opens FILLED from the stored row, because a correction posts the WHOLE day or entry and a box left empty is cleared (said on the form). Just before the POST
// the athlete's rows are read again: if the day's current row, or the entry, is not the one the form was filled from, NOTHING is sent: "Changed by <the athlete | a coach> on <date>:" and the words now in force are
// shown, the typing is kept, the form now corrects THAT row, and the next Save goes through. A re-read that fails sends nothing. No reason box (neither route has one), no number or dose here (that is S4e).

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
/** The writer's name on a re-read row, by the one rule (coachWriterName.ts): a non-empty string, else null ("a coach"). */
const nameOf = (row: Record<string, unknown>): string | null => { const writer = readWriterName(row); return writer.ok ? writer.name : null; };
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
export const WHEN = (time: string): string => formatGymDateNumeric(gymDayIso(new Date(time)) ?? '') ?? '';
const hasOwn = (table: object, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key);

type DayKey = (typeof INTAKE_BOX_KEYS)[number] | 'body_mass_coach_note';
const DAY_KEYS: readonly DayKey[] = [...INTAKE_BOX_KEYS, 'body_mass_coach_note'];
const dayLabel = (key: DayKey): string => (key === 'body_mass_coach_note' ? BODY_MASS_NOTE_LABEL : INTAKE_BOX_LABELS[key]);

export interface DayToCorrect { intake_id: string; logged_on: string; intake_before: string | null; intake_during: string | null; intake_after: string | null; hydration_note: string | null; tolerance_note: string | null; body_mass_coach_note: string | null }
export interface EntryToCorrect {
  use_id: string;
  product: string;
  batch_number: string | null;
  started_on: string;
  ended_on: string | null;
  dose_text: string | null;
  timing: keyof typeof TIMING_LABELS | null;
  note: string | null;
  long_road_pick: string | null;
}

export interface Changed { by: 'athlete' | 'staff'; name?: string | null; at: string; lines: Array<[string, string]> }
/** The row now in force. For an entry, `pick` is ITS Long Road match: after a retarget the correction carries that one, never the stale pick the form was filled with. */
export type Found = { id: string; changed: Changed; pick?: string | null };

/** The coach's one POST with its own gate: re-read, compare, send. `check` returns the row now in force (its id, and what changed), or null when it cannot be read. */
export type Now = Found | 'lost' | null;
export function useCorrect(post: (targetId: string, retargetedPick: string | null | undefined) => Promise<Response>, check: (targetId: string) => Promise<Now>, firstId: string, onDone: () => void) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [changed, setChanged] = useState<Changed | null>(null);
  const [pick, setPick] = useState<string | null | undefined>(undefined);
  const inFlight = useRef(false);
  const target = useRef(firstId);
  const save = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError('');
    setChanged(null);
    try {
      // The search is for the row the form NOW targets (after one retarget it is the newer row), so a second change by someone else is followed too.
      const now = await check(target.current);
      if (now === 'lost') {
        setError(COACH_CORRECT_CHANGED_AGAIN_LINE);
        return;
      }
      if (!now) {
        setError(COACH_CORRECT_FAILED_LINE);
        return;
      }
      if (now.id !== target.current) {
        target.current = now.id;
        if (now.pick !== undefined) setPick(now.pick);
        setChanged(now.changed);
        return;
      }
      const response = await post(target.current, pick);
      const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
      if (response.ok) {
        onDone();
        return;
      }
      setError(typeof payload?.error === 'string' && payload.error !== '' ? payload.error : COACH_CORRECT_FAILED_LINE);
    } catch {
      setError(COACH_CORRECT_FAILED_LINE);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };
  return { saving, error, changed, save, pick };
}

export function Notes({ changed, error }: { changed: Changed | null; error: string }) {
  return (
    <>
      {changed ? (
        <div className="space-y-[var(--s1)]" role="alert" data-testid="coach-correct-changed">
          <p className="t-label">{coachChangedByLine(changed.by, WHEN(changed.at), changed.name ?? null)}</p>
          {changed.lines.map(([label, value]) => <p key={label} className="t-body whitespace-pre-wrap">{label}: {value}</p>)}
        </div>
      ) : null}
      {error !== '' ? <p className="t-body" role="alert">{error}</p> : null}
    </>
  );
}

export function Buttons({ saving, onSave, onCancel, saveBlocked = false }: { saving: boolean; onSave: () => void; onCancel: () => void; saveBlocked?: boolean }) {
  return (
    <div className="flex gap-[var(--s3)]">
      <button type="button" className="btn" disabled={saving || saveBlocked} onClick={onSave}>{saving ? COACH_CORRECT_SAVING_LABEL : COACH_CORRECT_SAVE_LABEL}</button>
      <button type="button" className="btn btn--ghost" disabled={saving} onClick={onCancel}>{COACH_CORRECT_CANCEL_LABEL}</button>
    </div>
  );
}

// ---- A food day's words ----

function dayLines(row: Record<string, unknown>): Array<[string, string]> {
  return DAY_KEYS.map((key) => [dayLabel(key), text(row[key]) ?? NOT_REPORTED]);
}

async function readCurrentDay(athleteId: string, loggedOn: string): Promise<Found | null> {
  try {
    const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-intake-logs?athlete_id=${encodeURIComponent(athleteId)}`, { method: 'GET', credentials: 'include' });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    if (!isRecord(payload) || !Array.isArray(payload.days)) return null;
    for (const raw of payload.days) {
      if (!isRecord(raw) || typeof raw.intake_id !== 'string' || typeof raw.logged_on !== 'string' || (raw.written_by !== 'athlete' && raw.written_by !== 'staff') || typeof raw.written_at !== 'string' || Number.isNaN(Date.parse(raw.written_at))) return null;
    }
    const row = (payload.days as Array<Record<string, unknown>>).find((candidate) => candidate.logged_on === loggedOn);
    if (!row) return null;
    return { id: row.intake_id as string, changed: { by: row.written_by as 'athlete' | 'staff', name: nameOf(row), at: row.written_at as string, lines: dayLines(row) } };
  } catch {
    return null;
  }
}

export function CorrectDayForm({ athleteId, day, onDone, onCancel }: { athleteId: string; day: DayToCorrect; onDone: () => void; onCancel: () => void }) {
  const id = useId();
  const [values, setValues] = useState<Record<DayKey, string>>(() => Object.fromEntries(DAY_KEYS.map((key) => [key, day[key] ?? ''])) as Record<DayKey, string>);
  const { saving, error, changed, save } = useCorrect(
    async (targetId) => fetch(`${apiBase()}/api/pilot/coach/athlete-intake-logs`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ athlete_id: athleteId, corrects_intake_id: targetId, ...Object.fromEntries(DAY_KEYS.map((key) => [key, values[key].trim() === '' ? null : values[key]])) }),
    }),
    () => readCurrentDay(athleteId, day.logged_on),
    day.intake_id,
    onDone,
  );
  return (
    <div className="space-y-[var(--s2)]" data-testid="coach-correct-day-form">
      <p className="t-label">{formatCalendarDay(day.logged_on)}</p>
      {DAY_KEYS.map((key) => (
        <div key={key} className="space-y-[var(--s1)]">
          <label className="t-label block" htmlFor={`${id}-${key}`}>{dayLabel(key)}</label>
          <textarea id={`${id}-${key}`} rows={2} className="input" disabled={saving} value={values[key]} onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))} />
        </div>
      ))}
      <p className="t-muted">{COACH_CORRECT_EMPTY_CLEARED_LINE}</p>
      <Notes changed={changed} error={error} />
      <Buttons saving={saving} onSave={() => void save()} onCancel={onCancel} />
    </div>
  );
}

// ---- A supplement entry's words ----

function entryLines(row: Record<string, unknown>): Array<[string, string]> {
  const timing = text(row.timing);
  return [
    [PRODUCT_LABEL, text(row.product) ?? NOT_REPORTED],
    [DOSE_LABEL, text(row.dose_text) ?? NOT_REPORTED],
    [WHEN_LABEL, timing !== null && hasOwn(TIMING_LABELS, timing) ? TIMING_LABELS[timing as keyof typeof TIMING_LABELS] : NOT_REPORTED],
    [BATCH_LABEL, text(row.batch_number) ?? NOT_REPORTED],
    [STARTED_LABEL, text(row.started_on) ? formatCalendarDay(row.started_on as string) : NOT_REPORTED],
    [ENDED_LABEL, text(row.ended_on) ? formatCalendarDay(row.ended_on as string) : NOT_REPORTED],
    [SUPPLEMENT_NOTE_LABEL, text(row.note) ?? NOT_REPORTED],
    ...(text(row.long_road_pick) ? ([[COACH_CORRECT_LONG_ROAD_LABEL, text(row.long_road_pick) as string]] as Array<[string, string]>) : []),
  ];
}

/** The entry's id as it stands now: the same id while it is current, else the entry that replaced it (the list holds only current entries). Null when it cannot be told. */
async function readCurrentEntry(athleteId: string, useId: string): Promise<Now> {
  try {
    const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-supplements?athlete_id=${encodeURIComponent(athleteId)}`, { method: 'GET', credentials: 'include' });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    if (!isRecord(payload) || !Array.isArray(payload.entries)) return null;
    for (const raw of payload.entries) {
      if (!isRecord(raw) || typeof raw.use_id !== 'string' || (raw.written_by !== 'athlete' && raw.written_by !== 'staff') || typeof raw.written_at !== 'string' || Number.isNaN(Date.parse(raw.written_at))) return null;
    }
    const entries = payload.entries as Array<Record<string, unknown>>;
    const row = entries.find((candidate) => candidate.use_id === useId) ?? entries.find((candidate) => candidate.supersedes_use_id === useId);
    if (!row) return 'lost';
    return { id: row.use_id as string, pick: text(row.long_road_pick), changed: { by: row.written_by as 'athlete' | 'staff', name: nameOf(row), at: row.written_at as string, lines: entryLines(row) } };
  } catch {
    return null;
  }
}

export function CorrectEntryForm({ athleteId, entry, onDone, onCancel }: { athleteId: string; entry: EntryToCorrect; onDone: () => void; onCancel: () => void }) {
  const id = useId();
  const [product, setProduct] = useState(entry.product);
  const [dose, setDose] = useState(entry.dose_text ?? '');
  const [timing, setTiming] = useState<string>(entry.timing ?? '');
  const [batch, setBatch] = useState(entry.batch_number ?? '');
  const [started, setStarted] = useState(entry.started_on);
  const [ended, setEnded] = useState(entry.ended_on ?? '');
  const [note, setNote] = useState(entry.note ?? '');
  const norm = (value: string): string => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const matches = (candidate: string | null): string | null => (candidate !== null && norm(product) === norm(candidate) ? candidate : null);
  const blank = (value: string): string | null => (value.trim() === '' ? null : value);
  const { saving, error, changed, save, pick } = useCorrect(
    async (targetId, retargetedPick) => fetch(`${apiBase()}/api/pilot/coach/athlete-supplements`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      // The Long Road pick is carried through only while the product still IS that Long Road name (the athlete form's rule: a pick means the product is the name); a changed product sends no pick, so the words and the dose check never disagree.
      body: JSON.stringify({ athlete_id: athleteId, corrects_use_id: targetId, product, batch_number: blank(batch), dose_text: blank(dose), timing: blank(timing), started_on: blank(started), ended_on: blank(ended), note: blank(note), long_road_pick: matches(retargetedPick === undefined ? entry.long_road_pick : retargetedPick) }),
    }),
    (targetId) => readCurrentEntry(athleteId, targetId),
    entry.use_id,
    onDone,
  );
  // The pick is the one of the row the form corrects: the entry it was filled from, or (after a "Changed by" retarget) the newer row's.
  const pickNow = pick === undefined ? entry.long_road_pick : pick;
  const pickStillMatches = pickNow !== null && matches(pickNow) !== null;
  const box = (key: string, label: string, value: string, set: (next: string) => void, kind: 'text' | 'date' | 'area' = 'text') => (
    <div className="space-y-[var(--s1)]">
      <label className="t-label block" htmlFor={`${id}-${key}`}>{label}</label>
      {kind === 'area'
        ? <textarea id={`${id}-${key}`} rows={2} className="input" disabled={saving} value={value} onChange={(event) => set(event.target.value)} />
        : <input id={`${id}-${key}`} type={kind} className="input" disabled={saving} value={value} onChange={(event) => set(event.target.value)} />}
    </div>
  );
  return (
    <div className="space-y-[var(--s2)]" data-testid="coach-correct-entry-form">
      {box('product', PRODUCT_LABEL, product, setProduct)}
      {pickNow !== null && !pickStillMatches ? <p className="t-muted" data-testid="coach-correct-pick-cleared">{COACH_CORRECT_PICK_CLEARED_LINE}</p> : null}
      {box('dose', DOSE_LABEL, dose, setDose)}
      <div className="space-y-[var(--s1)]">
        <label className="t-label block" htmlFor={`${id}-timing`}>{WHEN_LABEL}</label>
        <select id={`${id}-timing`} className="input" disabled={saving} value={timing} onChange={(event) => setTiming(event.target.value)}>
          <option value="" />
          {(Object.keys(TIMING_LABELS) as Array<keyof typeof TIMING_LABELS>).map((key) => <option key={key} value={key}>{TIMING_LABELS[key]}</option>)}
        </select>
      </div>
      {box('batch', BATCH_LABEL, batch, setBatch)}
      {box('started', STARTED_LABEL, started, setStarted, 'date')}
      {box('ended', ENDED_LABEL, ended, setEnded, 'date')}
      {box('note', SUPPLEMENT_NOTE_LABEL, note, setNote, 'area')}
      <p className="t-muted">{COACH_CORRECT_EMPTY_CLEARED_LINE}</p>
      <Notes changed={changed} error={error} />
      <Buttons saving={saving} onSave={() => void save()} onCancel={onCancel} />
    </div>
  );
}
