'use client';

import { useEffect, useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { gymDayIso } from '@/src/lib/gymTime';
import { nutritionValue } from '@/src/shared/nutritionRecoverySources';
import { typedNumberOrText } from '@/src/shared/typedNumber';
import {
  ADD_DOSE_AMOUNT_LABEL,
  AIS_CAFFEINE_SOURCE_LINE,
  CANCEL_LABEL,
  CHOOSE_LABEL,
  DOSE_AMOUNT_FIELD_LABELS,
  DOSE_AMOUNT_LABEL,
  DOSE_CHECK_LABEL,
  DOSE_REPLACE_LINE,
  DOSE_WINNER_LEAD,
  DOSE_PER_WORDS,
  DOSE_UNIT_WORDS,
  FIX_DOSE_AMOUNT_LABEL,
  HIDE_WHAT_YOU_WROTE_LABEL,
  SAVE_FAILED_LINE,
  SAVE_LABEL,
  SAVING_LABEL,
  SEE_WHAT_YOU_WROTE_LABEL,
  SPLIT_DOSE_LABEL,
  WHAT_YOU_WROTE_HEADING,
  aisCaffeineAdultLine,
  aisCaffeineYouthLine,
  correctedByCoachLine,
  type DosePerKey,
  type DoseUnitKey,
} from '@/src/shared/nutritionLogLines';

// The dose AMOUNT under one saved supplement entry (NUTRI-2 N2-11a, lane S3b; docs/current/NUTRI2_PLAN.md 2.5 and 4.4), over the live route GET and POST
// /api/pilot/athlete/supplement-doses. A number, a unit, "per dose" or "per day", and whether the dose was split: typed and shown as given, never calculated here. THE CHECK IS THE
// SERVER'S: `check.line` is shown VERBATIM under "Dose check" (App Overwatch 2026-12-19) and nothing is added to it: it only warns, it never blocks a save, and for an athlete not
// known to be an adult it compares with the coach's range only and never with the Long Road (the server guarantees it; this file never reads the Long Road table). For a
// Caffeine entry the two AIS lines from the pinned values are shown as information, the one for the athlete's age. The amount is saved on its own, after the entry: nothing is
// saved half. A value that is not a number is sent as typed so the server's own words say so.

export interface DoseCheck {
  readonly status: 'inside' | 'outside' | 'not_checked' | 'unavailable';
  readonly line: string;
}

export interface Dose {
  readonly dose_id: string;
  readonly use_id: string;
  readonly amount: number;
  readonly unit: DoseUnitKey;
  readonly per: DosePerKey;
  readonly split: boolean;
  readonly written_by: 'athlete' | 'staff';
  /** When the row was written (a parseable time, or the dose is refused). */
  readonly written_at: string;
  readonly check: DoseCheck;
  /** The athlete's own earlier dose behind a coach's correction (docs/current/NUTRI2_PLAN.md 2.7, "See what you wrote"); null when there is none, or the server sent none. It is never checked: the check judges only the dose in force. */
  readonly athlete_version: DoseWords | null;
}

/** A dose as the athlete typed it: the four things a dose is. */
export interface DoseWords {
  readonly amount: number;
  readonly unit: DoseUnitKey;
  readonly per: DosePerKey;
  readonly split: boolean;
}

// OWN keys only: `in` would let an inherited name ("constructor", "toString") pass as a unit or a per (lane A, ChatGPT check).
const hasOwn = (table: object, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key);
const isUnit = (value: unknown): value is DoseUnitKey => typeof value === 'string' && hasOwn(DOSE_UNIT_WORDS, value);
const isPer = (value: unknown): value is DosePerKey => typeof value === 'string' && hasOwn(DOSE_PER_WORDS, value);

/** The four words of a dose, or null unless every one is exactly what the route promises (a half dose is never shown). */
function wordsOf(row: Record<string, unknown>): DoseWords | null {
  if (typeof row.amount !== 'number' || !Number.isFinite(row.amount) || !isUnit(row.unit) || !isPer(row.per) || typeof row.split !== 'boolean') return null;
  return { amount: row.amount, unit: row.unit, per: row.per, split: row.split };
}

/** The line a dose reads as on this screen (the same words for the dose in force and for the athlete's own earlier one). */
const doseLine = (dose: DoseWords): string =>
  `${DOSE_AMOUNT_LABEL}: ${dose.amount} ${DOSE_UNIT_WORDS[dose.unit]} ${DOSE_PER_WORDS[dose.per].toLowerCase()}${dose.split ? `, ${SPLIT_DOSE_LABEL.toLowerCase()}` : ''}`;

/** One dose from the route, or null when it is not exactly what the route promises (a dose that cannot be shown whole is never shown in part). */
export function asDose(value: unknown): Dose | null {
  if (value === null || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const check = row.check as Record<string, unknown> | null | undefined;
  if (typeof row.dose_id !== 'string' || typeof row.use_id !== 'string' || typeof row.amount !== 'number' || !Number.isFinite(row.amount)) return null;
  if (!isUnit(row.unit) || !isPer(row.per) || typeof row.split !== 'boolean') return null;
  if (row.written_by !== 'athlete' && row.written_by !== 'staff') return null;
  if (typeof row.written_at !== 'string' || Number.isNaN(Date.parse(row.written_at))) return null;
  if (!check || typeof check !== 'object' || typeof check.line !== 'string' || check.line === '') return null;
  if (check.status !== 'inside' && check.status !== 'outside' && check.status !== 'not_checked' && check.status !== 'unavailable') return null;
  // The key is absent or null on an older server and on every dose the athlete wrote; a wrong shape refuses the dose, as a wrong amount does. Only a staff dose shows it.
  let athleteVersion: DoseWords | null = null;
  if (row.athlete_version !== null && row.athlete_version !== undefined) {
    if (typeof row.athlete_version !== 'object' || Array.isArray(row.athlete_version)) return null;
    athleteVersion = wordsOf(row.athlete_version as Record<string, unknown>);
    if (athleteVersion === null) return null;
  }
  return { dose_id: row.dose_id, use_id: row.use_id, amount: row.amount, unit: row.unit, per: row.per, split: row.split, written_by: row.written_by, written_at: row.written_at, check: { status: check.status, line: check.line }, athlete_version: row.written_by === 'staff' ? athleteVersion : null };
}

const BODY = { fontSize: 'var(--t-md)' } as const;
const isCaffeine = (pick: string | null): boolean => (pick ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === 'caffeine';

/** The AIS caffeine line for this athlete's age, from the pinned values; null when the values are not there (nothing is made up). */
function caffeineLine(isAdult: boolean): string | null {
  if (isAdult) {
    const value = nutritionValue('CAFFEINE_ADULT_REF')?.value as { mgAtOneTimeAtMost?: number; mgPerDayAllSourcesAtMost?: number } | undefined;
    return value && typeof value.mgAtOneTimeAtMost === 'number' && typeof value.mgPerDayAllSourcesAtMost === 'number' ? aisCaffeineAdultLine(value.mgAtOneTimeAtMost, value.mgPerDayAllSourcesAtMost) : null;
  }
  const value = nutritionValue('CAFFEINE_YOUTH_REF')?.value as { mgPerKgDayBelow?: number } | undefined;
  return value && typeof value.mgPerKgDayBelow === 'number' ? aisCaffeineYouthLine(value.mgPerKgDayBelow) : null;
}

export default function AthleteDoseAmount({ useId: entryUseId, longRoadPick, isAdult, dose, readTick = 0, onSaved, onRefused }: {
  useId: string;
  longRoadPick: string | null;
  isAdult: boolean;
  dose: Dose | null;
  /** Bumped by the caller each time a read of the doses has finished (landed or failed): after a 409 the wait for the winner ends with the next finished read. */
  readTick?: number;
  onSaved: (dose: Dose) => void;
  /** A refused save: the server's words, and whether it was a 409 (the entry was corrected since: the caller re-reads). */
  onRefused: (words: string, conflict: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [unit, setUnit] = useState<'' | DoseUnitKey>('');
  const [per, setPer] = useState<'' | DosePerKey>('');
  const [split, setSplit] = useState(false);
  const [saving, setSaving] = useState(false);
  // After a 409 (the dose was saved meanwhile) the SAVED dose is shown before the next Save and Save waits until it has changed on screen (App Overwatch 2026-12-19: Save must not go out until the athlete has seen the winner).
  const [conflictFrom, setConflictFrom] = useState<string | null>(null);
  const [conflictTick, setConflictTick] = useState(0);
  // The LATEST finished-read count, kept in a ref: a read that finishes between the Save click and the 409's answer must not be taken as the re-read the 409 asked for (#2902 nit).
  const latestTick = useRef(readTick);
  useEffect(() => { latestTick.current = readTick; });
  const inFlight = useRef(false);
  const idPrefix = useId();
  // The wait ends when the dose on screen is a different one, or when the re-read asked for at the 409 has finished (even if it failed or found the same dose): Save is never held until Cancel.
  const awaitingWinner = conflictFrom !== null && (dose?.dose_id ?? 'none') === conflictFrom && readTick === conflictTick;
  // "Saved now" only when the dose on screen is a DIFFERENT one from the one at the 409 (a failed or unchanged re-read shows no winner).
  const winnerShown = conflictFrom !== null && dose !== null && dose.dose_id !== conflictFrom;

  const openForm = () => {
    setConflictFrom(null);
    setAmount(dose ? String(dose.amount) : '');
    setUnit(dose ? dose.unit : '');
    setPer(dose ? dose.per : '');
    setSplit(dose ? dose.split : false);
    setOpen(true);
  };

  const save = async () => {
    if (inFlight.current || awaitingWinner || unit === '' || per === '' || amount.trim() === '') return;
    inFlight.current = true;
    setSaving(true);
    // As typed: a plain decimal (".5" and "5." included) goes as a number; anything else goes as the typed text, so the server's own words say so (one parse for every number box).
    const body = { use_id: entryUseId, amount: typedNumberOrText(amount), unit, per, split };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/supplement-doses`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => null)) as { dose?: unknown; error?: unknown } | null;
      const answered = response.ok ? asDose(payload?.dose) : null;
      // An answer about ANOTHER entry is not an answer to this save: treated as unreadable (saved, read again), never put under this entry.
      const saved = answered && answered.use_id === entryUseId ? answered : null;
      if (saved) {
        setOpen(false);
        setConflictFrom(null);
        onSaved(saved);
      } else if (response.ok) {
        // Saved, but the answer cannot be read here: close and let the caller read again, never "couldn't save" (a retry would write a second row).
        setOpen(false);
        onRefused('', true);
      } else {
        if (response.status === 409) {
          setConflictFrom(dose?.dose_id ?? 'none');
          setConflictTick(latestTick.current);
        }
        onRefused(typeof payload?.error === 'string' && payload.error !== '' ? payload.error : SAVE_FAILED_LINE, response.status === 409);
      }
    } catch {
      onRefused(SAVE_FAILED_LINE, false);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const ais = isCaffeine(longRoadPick) ? caffeineLine(isAdult) : null;
  return (
    <div className="space-y-[var(--s2)]" data-testid="dose-amount">
      {/* An always-mounted live region holding the dose in force: when a 409 brings in the winner it is announced with its lead. */}
      <div className="space-y-[var(--s1)]" role="status" data-testid="dose-saved-now-block">
        {open && winnerShown && dose ? <p className="t-label" data-testid="dose-saved-now">{DOSE_WINNER_LEAD}</p> : null}
        {dose ? <DoseShown key={dose.dose_id} dose={dose} /> : null}
      </div>
      {ais ? (
        <div className="space-y-[var(--s1)]" data-testid="ais-caffeine">
          <p className="t-data" style={BODY}>{ais}</p>
          <p className="t-data" style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>{AIS_CAFFEINE_SOURCE_LINE}</p>
        </div>
      ) : null}
      {open ? (
        <div className="space-y-[var(--s3)]" data-testid="dose-amount-form">
          {winnerShown ? <p className="t-data" style={BODY}>{DOSE_REPLACE_LINE}</p> : null}
          <div className="space-y-[var(--s2)]">
            <label className="t-label block" htmlFor={`${idPrefix}-amount`}>{DOSE_AMOUNT_FIELD_LABELS.amount}</label>
            <input id={`${idPrefix}-amount`} inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} className="input input--kiosk" />
          </div>
          <div className="space-y-[var(--s2)]">
            <label className="t-label block" htmlFor={`${idPrefix}-unit`}>{DOSE_AMOUNT_FIELD_LABELS.unit}</label>
            <select id={`${idPrefix}-unit`} value={unit} onChange={(event) => setUnit(event.target.value as '' | DoseUnitKey)} className="input input--kiosk">
              <option value="">{CHOOSE_LABEL}</option>
              {(Object.keys(DOSE_UNIT_WORDS) as DoseUnitKey[]).map((key) => <option key={key} value={key}>{DOSE_UNIT_WORDS[key]}</option>)}
            </select>
          </div>
          <div className="space-y-[var(--s2)]">
            <label className="t-label block" htmlFor={`${idPrefix}-per`}>{DOSE_AMOUNT_FIELD_LABELS.per}</label>
            <select id={`${idPrefix}-per`} value={per} onChange={(event) => setPer(event.target.value as '' | DosePerKey)} className="input input--kiosk">
              <option value="">{CHOOSE_LABEL}</option>
              {(Object.keys(DOSE_PER_WORDS) as DosePerKey[]).map((key) => <option key={key} value={key}>{DOSE_PER_WORDS[key]}</option>)}
            </select>
          </div>
          <label className="t-label flex items-center gap-[var(--s2)]" htmlFor={`${idPrefix}-split`}>
            <input id={`${idPrefix}-split`} type="checkbox" checked={split} onChange={(event) => setSplit(event.target.checked)} />
            {SPLIT_DOSE_LABEL}
          </label>
          <div className="flex gap-[var(--s3)]">
            <button type="button" onClick={() => void save()} disabled={saving || awaitingWinner || amount.trim() === '' || unit === '' || per === ''} className="btn btn--kiosk disabled:opacity-50 disabled:grayscale">
              {saving ? SAVING_LABEL : SAVE_LABEL}
            </button>
            <button type="button" onClick={() => { setOpen(false); setConflictFrom(null); }} disabled={saving} className="btn btn--kiosk btn--ghost disabled:opacity-50">{CANCEL_LABEL}</button>
          </div>
        </div>
      ) : (
        <button type="button" className="btn btn--kiosk btn--ghost" onClick={openForm}>{dose ? FIX_DOSE_AMOUNT_LABEL : ADD_DOSE_AMOUNT_LABEL}</button>
      )}
    </div>
  );
}

function DoseShown({ dose }: { dose: Dose }) {
  // A dose amount a coach wrote reads "Corrected by your coach on <date>" (plan 2.7): never as the athlete's own number, which the check then judges. "See what you wrote" opens the
  // athlete's own earlier dose when the server sent one (S2); that old dose is shown as typed and is NEVER checked.
  const [showOwn, setShowOwn] = useState(false);
  const wroteOn = dose.written_by === 'staff' ? gymDayIso(new Date(dose.written_at)) : null;
  return (
    <div className="space-y-[var(--s2)]">
      {dose.written_by === 'staff' ? <p className="t-label" data-testid="corrected-by-coach">{correctedByCoachLine(formatCalendarDay(wroteOn))}</p> : null}
      <p className="t-data" style={BODY}>
        {DOSE_AMOUNT_LABEL}: {dose.amount} {DOSE_UNIT_WORDS[dose.unit]} {DOSE_PER_WORDS[dose.per].toLowerCase()}{dose.split ? `, ${SPLIT_DOSE_LABEL.toLowerCase()}` : ''}
      </p>
      <p className="t-label">{DOSE_CHECK_LABEL}</p>
      <p className="t-data" style={BODY} data-testid="dose-check-line">{dose.check.line}</p>
      {dose.written_by === 'staff' && dose.athlete_version ? (
        <div className="space-y-[var(--s2)]">
          <button type="button" className="btn btn--kiosk btn--ghost" aria-expanded={showOwn} onClick={() => setShowOwn((shown) => !shown)}>
            {showOwn ? HIDE_WHAT_YOU_WROTE_LABEL : SEE_WHAT_YOU_WROTE_LABEL}
          </button>
          {showOwn ? (
            <div className="space-y-[var(--s2)]" data-testid="what-you-wrote-dose">
              <h4 className="t-label">{WHAT_YOU_WROTE_HEADING}</h4>
              <p className="t-data" style={BODY}>{doseLine(dose.athlete_version)}</p>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
