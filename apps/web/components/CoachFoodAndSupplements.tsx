'use client';

import { useEffect, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { formatGymDateNumeric, gymDayIso } from '@/src/lib/gymTime';
import { COACH_CORRECT_LABEL, COACH_CORRECT_SAVED_LINE } from '@/src/shared/coachCorrectLines';
import { readWriterName } from '@/src/shared/coachWriterName';
import {
  COACH_DOSE_AMOUNT_LABEL,
  COACH_DOSE_CHECK_LABEL,
  COACH_DOSE_PER_WORDS,
  COACH_DOSE_UNIT_WORDS,
  COACH_NUMBER_KEYS,
  COACH_NUMBER_LABELS,
  COACH_DOSES_UNAVAILABLE,
  COACH_NO_ACCESS,
  COACH_NOTHING_RECORDED,
  COACH_NUMBERS_HEADING,
  COACH_OLDER_NOT_SHOWN,
  COACH_READ_FAILED,
  COACH_SPLIT_DOSE_WORD,
  COACH_SUPPLEMENTS_HEADING,
  COACH_WORDS_HEADING,
  WRITTEN_BY_THE_ATHLETE,
  bodyMassNoteAthleteLabel,
  bodyMassNoteCorrectedLabel,
  coachFoodTitle,
  correctedByLine,
  type CoachNumberKey,
  hideWhatAthleteWroteLabel,
  seeWhatAthleteWroteLabel,
  whatAthleteWroteHeading,
} from '@/src/shared/coachFoodLines';
import { CorrectDoseForm, CorrectNumbersForm } from './CoachCorrectNumbers';
import { CorrectDayForm, CorrectEntryForm } from './CoachCorrectWords';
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

// The coach's READ-ONLY "Food and supplements" section for the athlete the coach selected (NUTRI-1 PR 9 / NUTRI-2 N2-11a, lane S4a; docs/current/NUTRI2_PLAN.md 2.7 and 4.4), over the LIVE coach
// routes athlete-intake-logs, athlete-intake-amounts, athlete-supplements and athlete-supplement-doses. Like its siblings in CoachAthleteRecords.tsx: each part fetches its own route, which decides
// server-side whether this staff member may see this athlete; a 403 keeps its own sentence and a failed read is never shown as "nothing recorded". What it shows is what was stored, as stored:
// "Not reported" for a blank, the dose check's words VERBATIM (the server's, reviewed in #2882), who wrote each row ("Written by the athlete", or "Corrected by a coach on <date>" with the athlete's own
// earlier words one press away, and the body-mass note with the athlete's words first and the correction under them: plan 2.7). NOTHING is added up, scored or compared. The only forms here are the coach's
// "Correct" forms for the athlete's WORDS (S4d, CoachCorrectWords.tsx); settings and numbers are other steps. The writer's NAME is a pending follow-up (the coach readers return none yet).

type Read<T> = { readonly status: 'loading' } | { readonly status: 'no_access' } | { readonly status: 'unavailable' } | { readonly status: 'loaded'; readonly value: T };

const isText = (value: unknown): value is string | null => value === null || typeof value === 'string';
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const isTime = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value));
// OWN keys only: `in` would let an inherited name ("constructor", "toString") pass as a timing, unit or per (lane A, ChatGPT check).
const hasOwn = (table: object, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key);
const isWriter = (value: unknown): value is 'athlete' | 'staff' => value === 'athlete' || value === 'staff';

/** One part's read: its own request, tagged so another athlete or a retry reads as loading until its own answer lands. */
function useCoachRead<T>(path: string, athleteId: string, attempt: number, parse: (payload: unknown) => T | null): Read<T> {
  const requestKey = `${path}|${athleteId}|${attempt}`;
  const [answer, setAnswer] = useState<{ key: string; read: Read<T> } | null>(null);
  const read: Read<T> = answer && answer.key === requestKey ? answer.read : { status: 'loading' };
  useEffect(() => {
    const controller = new AbortController();
    const set = (value: Read<T>) => setAnswer({ key: requestKey, read: value });
    (async () => {
      try {
        const response = await fetch(`${apiBase()}${path}?athlete_id=${encodeURIComponent(athleteId)}`, { method: 'GET', credentials: 'include', signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 403) return set({ status: 'no_access' });
        if (!response.ok) throw new Error(`read failed: ${response.status}`);
        const value = parse(await response.json());
        if (controller.signal.aborted) return;
        if (value === null) throw new Error('response unreadable');
        set({ status: 'loaded', value });
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error({ event: 'coach-food-read-failed', path, error });
        set({ status: 'unavailable' });
      }
    })();
    return () => controller.abort();
    // `parse` is a module-level function in every call below: the request key already names what is read.
  }, [path, athleteId, requestKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return read;
}

// ---- The four reads, strictly parsed: anything not exactly what the route promises makes that PART unreadable, never shown in part ----

interface DayWords { intake_before: string | null; intake_during: string | null; intake_after: string | null; hydration_note: string | null; tolerance_note: string | null; body_mass_coach_note: string | null }
interface Day extends DayWords { intake_id: string; logged_on: string; written_by: 'athlete' | 'staff'; written_by_name: string | null; written_at: string; athlete_version: DayWords | null }

function dayWordsOf(row: Record<string, unknown>): DayWords | null {
  for (const key of [...INTAKE_BOX_KEYS, 'body_mass_coach_note']) if (row[key] !== undefined && !isText(row[key])) return null;
  const text = (key: string): string | null => (typeof row[key] === 'string' ? (row[key] as string) : null);
  return { intake_before: text('intake_before'), intake_during: text('intake_during'), intake_after: text('intake_after'), hydration_note: text('hydration_note'), tolerance_note: text('tolerance_note'), body_mass_coach_note: text('body_mass_coach_note') };
}

function parseDays(payload: unknown): { days: Day[]; more: boolean } | null {
  if (!isRecord(payload) || !Array.isArray(payload.days)) return null;
  const days: Day[] = [];
  for (const raw of payload.days) {
    if (!isRecord(raw) || typeof raw.intake_id !== 'string' || !isDay(raw.logged_on) || !isWriter(raw.written_by) || !isTime(raw.written_at)) return null;
    const words = dayWordsOf(raw);
    if (!words) return null;
    let version: DayWords | null = null;
    if (raw.athlete_version !== null && raw.athlete_version !== undefined) {
      if (!isRecord(raw.athlete_version)) return null;
      version = dayWordsOf(raw.athlete_version);
      if (!version) return null;
    }
    const writer = readWriterName(raw);
    if (!writer.ok) return null;
    days.push({ ...words, intake_id: raw.intake_id, logged_on: raw.logged_on, written_by: raw.written_by, written_by_name: writer.name, written_at: raw.written_at, athlete_version: raw.written_by === 'staff' ? version : null });
  }
  return { days, more: payload.more === true };
}

type Amounts = Record<CoachNumberKey, number | null>;
interface AmountDay extends Amounts { amount_id: string; logged_on: string; written_by: 'athlete' | 'staff'; written_by_name: string | null; written_at: string; athlete_version: Amounts | null }

/** The five numbers of a row, each a finite number, null or absent; null when any is something else. */
function amountsOf(raw: Record<string, unknown>): Amounts | null {
  const numbers = {} as Amounts;
  for (const key of COACH_NUMBER_KEYS) {
    const value = raw[key];
    if (value === undefined || value === null) numbers[key] = null;
    else if (typeof value === 'number' && Number.isFinite(value)) numbers[key] = value;
    else return null;
  }
  return numbers;
}

function parseAmounts(payload: unknown): { days: AmountDay[]; more: boolean } | null {
  if (!isRecord(payload) || !Array.isArray(payload.days)) return null;
  const days: AmountDay[] = [];
  for (const raw of payload.days) {
    if (!isRecord(raw) || typeof raw.amount_id !== 'string' || !isDay(raw.logged_on) || !isWriter(raw.written_by) || !isTime(raw.written_at)) return null;
    const numbers = amountsOf(raw);
    if (numbers === null) return null;
    const writer = readWriterName(raw);
    if (!writer.ok) return null;
    // The athlete's own latest earlier numbers behind a staff row (plan 2.7): absent or null on an older server and on every athlete row; a wrong shape refuses the read, as a wrong number does.
    let version: Amounts | null = null;
    if (raw.athlete_version !== null && raw.athlete_version !== undefined) {
      if (!isRecord(raw.athlete_version)) return null;
      // All five numbers must be there (null for a blank): {} is not a version, and would show a button over five "Not reported".
      const own = raw.athlete_version;
      if (!COACH_NUMBER_KEYS.every((key) => Object.prototype.hasOwnProperty.call(own, key))) return null;
      version = amountsOf(own);
      if (version === null) return null;
    }
    days.push({ ...numbers, amount_id: raw.amount_id, logged_on: raw.logged_on, written_by: raw.written_by, written_by_name: writer.name, written_at: raw.written_at, athlete_version: raw.written_by === 'staff' ? version : null });
  }
  return { days, more: payload.more === true };
}

interface EntryWords { product: string; batch_number: string | null; started_on: string; ended_on: string | null; dose_text: string | null; timing: keyof typeof TIMING_LABELS | null; note: string | null; long_road_pick: string | null }
interface Entry extends EntryWords { use_id: string; written_by: 'athlete' | 'staff'; written_by_name: string | null; written_at: string; athlete_version: EntryWords | null }

function entryWordsOf(raw: Record<string, unknown>): EntryWords | null {
  if (typeof raw.product !== 'string' || !isDay(raw.started_on)) return null;
  for (const key of ['batch_number', 'dose_text', 'note', 'long_road_pick']) if (raw[key] !== undefined && !isText(raw[key])) return null;
  if (raw.ended_on !== undefined && raw.ended_on !== null && !isDay(raw.ended_on)) return null;
  const timing = raw.timing;
  if (timing !== undefined && timing !== null && !(typeof timing === 'string' && hasOwn(TIMING_LABELS, timing))) return null;
  const text = (key: string): string | null => (typeof raw[key] === 'string' ? (raw[key] as string) : null);
  return { product: raw.product, batch_number: text('batch_number'), started_on: raw.started_on, ended_on: typeof raw.ended_on === 'string' ? raw.ended_on : null, dose_text: text('dose_text'), timing: typeof timing === 'string' ? (timing as keyof typeof TIMING_LABELS) : null, note: text('note'), long_road_pick: text('long_road_pick') };
}

function parseEntries(payload: unknown): { entries: Entry[]; more: boolean } | null {
  if (!isRecord(payload) || !Array.isArray(payload.entries)) return null;
  const entries: Entry[] = [];
  for (const raw of payload.entries) {
    if (!isRecord(raw) || typeof raw.use_id !== 'string' || !isWriter(raw.written_by) || !isTime(raw.written_at)) return null;
    const words = entryWordsOf(raw);
    if (!words) return null;
    let version: EntryWords | null = null;
    if (raw.athlete_version !== null && raw.athlete_version !== undefined) {
      if (!isRecord(raw.athlete_version)) return null;
      version = entryWordsOf(raw.athlete_version);
      if (!version) return null;
    }
    const writer = readWriterName(raw);
    if (!writer.ok) return null;
    entries.push({ ...words, use_id: raw.use_id, written_by: raw.written_by, written_by_name: writer.name, written_at: raw.written_at, athlete_version: raw.written_by === 'staff' ? version : null });
  }
  return { entries, more: payload.more === true };
}

interface DoseRow { dose_id: string; use_id: string; amount: number; unit: keyof typeof COACH_DOSE_UNIT_WORDS; per: keyof typeof COACH_DOSE_PER_WORDS; split: boolean; written_by: 'athlete' | 'staff'; written_by_name: string | null; written_at: string; check: { line: string }; athlete_version: DoseWords | null }

/** A dose as the athlete typed it: the four things a dose is. */
interface DoseWords { amount: number; unit: keyof typeof COACH_DOSE_UNIT_WORDS; per: keyof typeof COACH_DOSE_PER_WORDS; split: boolean }

/** The four words of a dose, or null unless every one is exactly what the route promises (a half dose is never shown). */
function doseWordsOf(raw: Record<string, unknown>): DoseWords | null {
  if (typeof raw.amount !== 'number' || !Number.isFinite(raw.amount) || typeof raw.split !== 'boolean') return null;
  if (typeof raw.unit !== 'string' || !hasOwn(COACH_DOSE_UNIT_WORDS, raw.unit) || typeof raw.per !== 'string' || !hasOwn(COACH_DOSE_PER_WORDS, raw.per)) return null;
  return { amount: raw.amount, unit: raw.unit as DoseWords['unit'], per: raw.per as DoseWords['per'], split: raw.split };
}

const coachDoseLine = (dose: DoseWords): string => `${COACH_DOSE_AMOUNT_LABEL}: ${dose.amount} ${COACH_DOSE_UNIT_WORDS[dose.unit]} ${COACH_DOSE_PER_WORDS[dose.per]}${dose.split ? `, ${COACH_SPLIT_DOSE_WORD}` : ''}`;

function parseDoses(payload: unknown): Map<string, DoseRow> | null {
  if (!isRecord(payload) || !Array.isArray(payload.doses)) return null;
  const byUse = new Map<string, DoseRow>();
  for (const raw of payload.doses) {
    if (!isRecord(raw) || typeof raw.dose_id !== 'string' || typeof raw.use_id !== 'string' || typeof raw.amount !== 'number' || !Number.isFinite(raw.amount) || typeof raw.split !== 'boolean') return null;
    if (typeof raw.unit !== 'string' || !hasOwn(COACH_DOSE_UNIT_WORDS, raw.unit) || typeof raw.per !== 'string' || !hasOwn(COACH_DOSE_PER_WORDS, raw.per)) return null;
    if (!isWriter(raw.written_by) || !isTime(raw.written_at) || !isRecord(raw.check) || typeof raw.check.line !== 'string' || raw.check.line === '') return null;
    const writer = readWriterName(raw);
    if (!writer.ok) return null;
    // The athlete's own earlier dose behind a staff dose (plan 2.7; S2): absent or null on an older server and on every athlete dose; a wrong shape refuses the part, as a wrong amount does.
    let version: DoseWords | null = null;
    if (raw.athlete_version !== null && raw.athlete_version !== undefined) {
      if (!isRecord(raw.athlete_version)) return null;
      version = doseWordsOf(raw.athlete_version);
      if (version === null) return null;
    }
    byUse.set(raw.use_id, { dose_id: raw.dose_id, use_id: raw.use_id, amount: raw.amount, unit: raw.unit as DoseRow['unit'], per: raw.per as DoseRow['per'], split: raw.split, written_by: raw.written_by, written_by_name: writer.name, written_at: raw.written_at, check: { line: raw.check.line }, athlete_version: raw.written_by === 'staff' ? version : null });
  }
  return byUse;
}

// ---- Display ----

const WHEN = (time: string): string => formatGymDateNumeric(gymDayIso(new Date(time)) ?? '') ?? '';
const ROW = 'rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] space-y-[var(--s1)]';

function PartState({ read, onRetry, label }: { read: Read<unknown>; onRetry: () => void; label: string }) {
  if (read.status === 'loading') return <p className="t-muted">Loading {label}...</p>;
  if (read.status === 'no_access') return <p className="t-body">{COACH_NO_ACCESS}</p>;
  if (read.status === 'unavailable') {
    return (
      <div className="space-y-[var(--s2)]">
        <p className="t-body">{COACH_READ_FAILED}</p>
        <button type="button" className="btn btn--ghost" onClick={onRetry} aria-label={`Try loading ${label} again`}>Try again</button>
      </div>
    );
  }
  return null;
}

function Writer({ by, name, at }: { by: 'athlete' | 'staff'; name: string | null; at: string }) {
  return <p className="t-muted" data-testid={by === 'staff' ? 'corrected-by-a-coach' : 'written-by-athlete'}>{by === 'staff' ? correctedByLine(name, WHEN(at)) : WRITTEN_BY_THE_ATHLETE}</p>;
}

function DayView({ day, name, athleteId, onCorrected }: { day: Day; name: string; athleteId: string; onCorrected: () => void }) {
  const [own, setOwn] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const note = (words: DayWords) => words.body_mass_coach_note ?? NOT_REPORTED;
  return (
    <li className={ROW} data-testid="coach-food-day">
      <p className="t-data">{formatCalendarDay(day.logged_on)}</p>
      <Writer by={day.written_by} name={day.written_by_name} at={day.written_at} />
      {INTAKE_BOX_KEYS.map((key) => <p key={key} className="t-body whitespace-pre-wrap">{INTAKE_BOX_LABELS[key]}: {day[key] ?? NOT_REPORTED}</p>)}
      {day.athlete_version ? (
        <>
          {/* The body-mass note: the athlete's own words FIRST, the correction under them (plan 2.7). */}
          <p className="t-body whitespace-pre-wrap" data-testid="body-mass-note-athlete">{bodyMassNoteAthleteLabel(BODY_MASS_NOTE_LABEL, name)}: {note(day.athlete_version)}</p>
          <p className="t-body whitespace-pre-wrap" data-testid="body-mass-note-corrected">{bodyMassNoteCorrectedLabel(BODY_MASS_NOTE_LABEL)}: {note(day)}</p>
        </>
      ) : (
        <p className="t-body whitespace-pre-wrap">{BODY_MASS_NOTE_LABEL}: {note(day)}</p>
      )}
      {day.athlete_version ? (
        <div className="space-y-[var(--s1)]">
          <button type="button" className="btn btn--ghost" aria-expanded={own} onClick={() => setOwn((shown) => !shown)}>{own ? hideWhatAthleteWroteLabel(name) : seeWhatAthleteWroteLabel(name)}</button>
          {own ? (
            <div className="space-y-[var(--s1)]" data-testid="what-athlete-wrote">
              <p className="t-label">{whatAthleteWroteHeading(name)}</p>
              {INTAKE_BOX_KEYS.map((key) => <p key={key} className="t-body whitespace-pre-wrap">{INTAKE_BOX_LABELS[key]}: {day.athlete_version?.[key] ?? NOT_REPORTED}</p>)}
            </div>
          ) : null}
        </div>
      ) : null}
      {correcting ? (
        <CorrectDayForm athleteId={athleteId} day={day} onDone={onCorrected} onCancel={() => setCorrecting(false)} />
      ) : (
        <button type="button" className="btn btn--ghost" aria-label={`${COACH_CORRECT_LABEL}: ${formatCalendarDay(day.logged_on)}`} onClick={() => setCorrecting(true)}>{COACH_CORRECT_LABEL}</button>
      )}
    </li>
  );
}

function EntryView({ entry, dose, dosesRead, name, athleteId, onCorrected }: { entry: Entry; dose: DoseRow | null; dosesRead: Read<unknown>; name: string; athleteId: string; onCorrected: () => void }) {
  const [own, setOwn] = useState(false);
  const [ownDose, setOwnDose] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [correctingDose, setCorrectingDose] = useState(false);
  const lines = (words: EntryWords): Array<[string, string]> => [
    [PRODUCT_LABEL, words.product],
    [DOSE_LABEL, words.dose_text ?? NOT_REPORTED],
    [WHEN_LABEL, words.timing ? TIMING_LABELS[words.timing] : NOT_REPORTED],
    [BATCH_LABEL, words.batch_number ?? NOT_REPORTED],
    [STARTED_LABEL, formatCalendarDay(words.started_on)],
    [ENDED_LABEL, words.ended_on ? formatCalendarDay(words.ended_on) : NOT_REPORTED],
    [SUPPLEMENT_NOTE_LABEL, words.note ?? NOT_REPORTED],
  ];
  return (
    <li className={ROW} data-testid="coach-supplement-entry">
      <Writer by={entry.written_by} name={entry.written_by_name} at={entry.written_at} />
      {lines(entry).map(([label, value]) => <p key={label} className="t-body whitespace-pre-wrap">{label}: {value}</p>)}
      {dose ? (
        <div className="space-y-[var(--s1)]" data-testid="coach-dose">
          {dose.written_by === 'staff' ? <p className="t-muted" data-testid="dose-corrected-by-a-coach">{correctedByLine(dose.written_by_name, WHEN(dose.written_at))}</p> : null}
          <p className="t-body">{coachDoseLine(dose)}</p>
          <p className="t-label">{COACH_DOSE_CHECK_LABEL}</p>
          <p className="t-body" data-testid="coach-dose-check-line">{dose.check.line}</p>
          {dose.athlete_version ? (
            <div className="space-y-[var(--s1)]">
              <button type="button" className="btn btn--ghost" aria-expanded={ownDose} aria-label={`${ownDose ? hideWhatAthleteWroteLabel(name) : seeWhatAthleteWroteLabel(name)}: ${COACH_DOSE_AMOUNT_LABEL}`} onClick={() => setOwnDose((shown) => !shown)}>{ownDose ? hideWhatAthleteWroteLabel(name) : seeWhatAthleteWroteLabel(name)}</button>
              {ownDose ? (
                <div className="space-y-[var(--s1)]" data-testid="what-athlete-wrote-dose">
                  <p className="t-label">{whatAthleteWroteHeading(name)}</p>
                  <p className="t-body">{coachDoseLine(dose.athlete_version)}</p>
                </div>
              ) : null}
            </div>
          ) : null}
          {correctingDose ? (
            <CorrectDoseForm athleteId={athleteId} dose={dose} onDone={onCorrected} onCancel={() => setCorrectingDose(false)} />
          ) : (
            <button type="button" className="btn btn--ghost" aria-label={`${COACH_CORRECT_LABEL}: ${COACH_DOSE_AMOUNT_LABEL} ${entry.product}`} onClick={() => setCorrectingDose(true)}>{COACH_CORRECT_LABEL}</button>
          )}
        </div>
      ) : dosesRead.status === 'unavailable' ? <p className="t-muted">{COACH_DOSES_UNAVAILABLE}</p> : null}
      {entry.athlete_version ? (
        <div className="space-y-[var(--s1)]">
          <button type="button" className="btn btn--ghost" aria-expanded={own} onClick={() => setOwn((shown) => !shown)}>{own ? hideWhatAthleteWroteLabel(name) : seeWhatAthleteWroteLabel(name)}</button>
          {own ? (
            <div className="space-y-[var(--s1)]" data-testid="what-athlete-wrote">
              <p className="t-label">{whatAthleteWroteHeading(name)}</p>
              {lines(entry.athlete_version).map(([label, value]) => <p key={label} className="t-body whitespace-pre-wrap">{label}: {value}</p>)}
            </div>
          ) : null}
        </div>
      ) : null}
      {correcting ? (
        <CorrectEntryForm athleteId={athleteId} entry={entry} onDone={onCorrected} onCancel={() => setCorrecting(false)} />
      ) : (
        <button type="button" className="btn btn--ghost" aria-label={`${COACH_CORRECT_LABEL}: ${entry.product}`} onClick={() => setCorrecting(true)}>{COACH_CORRECT_LABEL}</button>
      )}
    </li>
  );
}

function NumbersDayView({ day, name, athleteId, onCorrected }: { day: AmountDay; name: string; athleteId: string; onCorrected: () => void }) {
  const [correcting, setCorrecting] = useState(false);
  const [own, setOwn] = useState(false);
  return (
    <li className={ROW} data-testid="coach-numbers-day">
      <p className="t-data">{formatCalendarDay(day.logged_on)}</p>
      <Writer by={day.written_by} name={day.written_by_name} at={day.written_at} />
      {COACH_NUMBER_KEYS.map((key) => <p key={key} className="t-body">{COACH_NUMBER_LABELS[key]}: {day[key] === null ? NOT_REPORTED : day[key]}</p>)}
      {day.athlete_version ? (
        <div className="space-y-[var(--s1)]">
          <button type="button" className="btn btn--ghost" aria-expanded={own} onClick={() => setOwn((shown) => !shown)}>{own ? hideWhatAthleteWroteLabel(name) : seeWhatAthleteWroteLabel(name)}</button>
          {own ? (
            <div className="space-y-[var(--s1)]" data-testid="what-athlete-wrote-numbers">
              <p className="t-label">{whatAthleteWroteHeading(name)}</p>
              {COACH_NUMBER_KEYS.map((key) => <p key={key} className="t-body">{COACH_NUMBER_LABELS[key]}: {day.athlete_version?.[key] ?? NOT_REPORTED}</p>)}
            </div>
          ) : null}
        </div>
      ) : null}
      {correcting ? (
        <CorrectNumbersForm athleteId={athleteId} day={day} onDone={onCorrected} onCancel={() => setCorrecting(false)} />
      ) : (
        <button type="button" className="btn btn--ghost" aria-label={`${COACH_CORRECT_LABEL}: ${COACH_NUMBERS_HEADING} ${formatCalendarDay(day.logged_on)}`} onClick={() => setCorrecting(true)}>{COACH_CORRECT_LABEL}</button>
      )}
    </li>
  );
}

const SHOWN = 14;

export default function CoachFoodAndSupplements({ athleteId, athleteName }: { athleteId: string; athleteName: string }) {
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt((n) => n + 1);
  // The confirmation lives at the SECTION's level (a saved correction re-reads the parts, which remounts the rows and their forms).
  const [savedLine, setSavedLine] = useState('');
  const corrected = () => { setSavedLine(COACH_CORRECT_SAVED_LINE); retry(); };
  const words = useCoachRead('/api/pilot/coach/athlete-intake-logs', athleteId, attempt, parseDays);
  const numbers = useCoachRead('/api/pilot/coach/athlete-intake-amounts', athleteId, attempt, parseAmounts);
  const entries = useCoachRead('/api/pilot/coach/athlete-supplements', athleteId, attempt, parseEntries);
  const doses = useCoachRead('/api/pilot/coach/athlete-supplement-doses', athleteId, attempt, parseDoses);
  return (
    <section data-kept="" aria-labelledby="coach-food-heading" className="md:col-span-2 mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]" data-testid="coach-food-section">
      <h3 id="coach-food-heading" className="t-eyebrow">{coachFoodTitle(athleteName)}</h3>
      {savedLine !== '' ? <p className="t-muted" role="status" data-testid="coach-food-saved">{savedLine}</p> : null}

      <div className="space-y-[var(--s2)]">
        <h4 className="t-label">{COACH_WORDS_HEADING}</h4>
        {words.status !== 'loaded' ? <PartState read={words} onRetry={retry} label="the food and fluid words" />
          : words.value.days.length === 0 ? <p className="t-muted">{COACH_NOTHING_RECORDED}</p>
            : (
              <>
                <ul className="space-y-[var(--s3)]">{words.value.days.slice(0, SHOWN).map((day) => <DayView key={day.intake_id} day={day} name={athleteName} athleteId={athleteId} onCorrected={corrected} />)}</ul>
                {words.value.more || words.value.days.length > SHOWN ? <p className="t-muted">{COACH_OLDER_NOT_SHOWN}</p> : null}
              </>
            )}
      </div>

      <div className="space-y-[var(--s2)]">
        <h4 className="t-label">{COACH_NUMBERS_HEADING}</h4>
        {numbers.status !== 'loaded' ? <PartState read={numbers} onRetry={retry} label="the numbers" />
          : numbers.value.days.length === 0 ? <p className="t-muted">{COACH_NOTHING_RECORDED}</p>
            : (
              <>
                <ul className="space-y-[var(--s3)]">
                  {numbers.value.days.slice(0, SHOWN).map((day) => <NumbersDayView key={day.amount_id} day={day} name={athleteName} athleteId={athleteId} onCorrected={corrected} />)}
                </ul>
                {numbers.value.more || numbers.value.days.length > SHOWN ? <p className="t-muted">{COACH_OLDER_NOT_SHOWN}</p> : null}
              </>
            )}
      </div>

      <div className="space-y-[var(--s2)]">
        <h4 className="t-label">{COACH_SUPPLEMENTS_HEADING}</h4>
        {entries.status !== 'loaded' ? <PartState read={entries} onRetry={retry} label="the supplements" />
          : entries.value.entries.length === 0 ? <p className="t-muted">{COACH_NOTHING_RECORDED}</p>
            : (
              <>
                <ul className="space-y-[var(--s3)]">
                  {entries.value.entries.slice(0, SHOWN).map((entry) => (
                    <EntryView key={entry.use_id} entry={entry} dose={doses.status === 'loaded' ? doses.value.get(entry.use_id) ?? null : null} dosesRead={doses} name={athleteName} athleteId={athleteId} onCorrected={corrected} />
                  ))}
                </ul>
                {entries.value.more || entries.value.entries.length > SHOWN ? <p className="t-muted">{COACH_OLDER_NOT_SHOWN}</p> : null}
              </>
            )}
      </div>
    </section>
  );
}
