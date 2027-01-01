'use client';

import { useCallback, useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { gymDayIso } from '@/src/lib/gymTime';
import { typedNumberOrText } from '@/src/shared/typedNumber';
import {
  CANCEL_LABEL,
  FIX_LABEL,
  HIDE_WHAT_YOU_WROTE_LABEL,
  NOT_REPORTED,
  NUMBERS_HEADING,
  NUMBERS_LOAD_FAILED_LINE,
  NUMBERS_REPLACE_LINE,
  NUMBERS_WINNER_LEAD,
  NUMBER_BOX_KEYS,
  NUMBER_BOX_LABELS,
  SAVED_LINE,
  SAVE_FAILED_LINE,
  SAVE_LABEL,
  SAVING_LABEL,
  SEE_WHAT_YOU_WROTE_LABEL,
  TRY_AGAIN_LABEL,
  WHAT_YOU_WROTE_HEADING,
  correctedByCoachLine,
  type NumberBoxKey,
} from '@/src/shared/nutritionLogLines';

import { coachTargetLine, NUMBER_BOX_TARGET_KIND, TARGETS_UNAVAILABLE_LINE } from '@/src/shared/ownPlanLines';

import type { OwnPlanRead } from './useOwnNutritionPlan';
import { useRereadOnReturn } from './useRereadOnReturn';

// The athlete's NUMBERS under one food day (NUTRI-2 N2-11a, lane S3a; docs/current/NUTRI2_PLAN.md 4.4: "optional number boxes under each day's words"), over the live routes
// GET and POST /api/pilot/athlete/intake-amounts. Five optional boxes in the units the route stores (kcal, g, g, g, ml), typed and shown exactly as given: NOTHING here adds up,
// scores, compares or sets a target (targets are not on this screen yet: no athlete route for them exists). A blank box is not reported ("Not reported"); a first row is for
// TODAY only (the server's rule), so an earlier day without numbers just says "Not reported"; a Fix saves a NEW row through corrects_amount_id and the original stays; a row a
// coach wrote reads "Corrected by your coach on <date>" (written_by, plan 2.7) and a row that does not say who wrote it is refused. What the athlete types goes to the server
// as typed: a value that is not a number is sent as it is so the server's own words say so. A 409 (the day's numbers changed since this was read) re-reads and re-points a Fix at the
// newest row of that day with the typing kept. Nothing is shown as saved until the server says so.

interface Amount {
  amount_id: string;
  logged_on: string;
  energy_kcal: number | null;
  protein_g: number | null;
  carbohydrate_g: number | null;
  fat_g: number | null;
  fluid_ml: number | null;
  written_by: 'athlete' | 'staff';
  written_at: string;
  /** The athlete's own latest earlier numbers behind a coach's correction (docs/current/NUTRI2_PLAN.md 2.7, "See what you wrote"); null when there are none, or the server sent none. */
  athlete_version: Record<NumberBoxKey, number | null> | null;
}

type ReadState = { readonly state: 'loading' } | { readonly state: 'failed' } | { readonly state: 'ready'; readonly days: readonly Amount[] };
type Fields = Record<NumberBoxKey, string>;

const BLANK: Fields = { energy_kcal: '', protein_g: '', carbohydrate_g: '', fat_g: '', fluid_ml: '' };
const BODY = { fontSize: 'var(--t-md)' } as const;

/** The five numbers of a row, each a finite number, null or absent; null when any is something else. */
function numbersOf(row: Record<string, unknown>): Record<NumberBoxKey, number | null> | null {
  const numbers = {} as Record<NumberBoxKey, number | null>;
  for (const key of NUMBER_BOX_KEYS) {
    const raw = row[key];
    if (raw === undefined || raw === null) numbers[key] = null;
    else if (typeof raw === 'number' && Number.isFinite(raw)) numbers[key] = raw;
    else return null;
  }
  return numbers;
}

function asAmount(value: unknown): Amount | null {
  if (value === null || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (typeof row.amount_id !== 'string' || typeof row.logged_on !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.logged_on)) return null;
  const numbers = numbersOf(row);
  if (numbers === null) return null;
  if (row.written_by !== 'athlete' && row.written_by !== 'staff') return null;
  if (typeof row.written_at !== 'string' || Number.isNaN(Date.parse(row.written_at))) return null;
  // The key is absent or null on an older server and on every row the athlete wrote; a wrong shape refuses the row, as a wrong number does. Only a staff row shows it.
  let athleteVersion: Record<NumberBoxKey, number | null> | null = null;
  if (row.athlete_version !== null && row.athlete_version !== undefined) {
    if (typeof row.athlete_version !== 'object' || Array.isArray(row.athlete_version)) return null;
    // The server always sends all five numbers of the version (null for a blank): an object without them (for example {}) is not a version, and would show a button over five "Not reported".
    const version = row.athlete_version as Record<string, unknown>;
    if (!NUMBER_BOX_KEYS.every((key) => Object.prototype.hasOwnProperty.call(version, key))) return null;
    athleteVersion = numbersOf(version);
    if (athleteVersion === null) return null;
  }
  return { amount_id: row.amount_id, logged_on: row.logged_on, ...numbers, written_by: row.written_by, written_at: row.written_at, athlete_version: row.written_by === 'staff' ? athleteVersion : null };
}

const fieldsOf = (amount: Amount): Fields => Object.fromEntries(NUMBER_BOX_KEYS.map((key) => [key, amount[key] === null ? '' : String(amount[key])])) as Fields;

function Saved({ amount, targetBeside }: { amount: Amount; targetBeside: (key: NumberBoxKey) => string | null }) {
  const [showOwn, setShowOwn] = useState(false);
  const wroteOn = amount.written_by === 'staff' ? gymDayIso(new Date(amount.written_at)) : null;
  return (
    <div className="space-y-[var(--s2)]" data-testid="saved-numbers">
      {amount.written_by === 'staff' ? <p className="t-label" data-testid="corrected-by-coach">{correctedByCoachLine(formatCalendarDay(wroteOn))}</p> : null}
      {NUMBER_BOX_KEYS.map((key) => (
        <div key={key} className="space-y-[var(--s1)]">
          <p className="t-data" style={BODY}>{NUMBER_BOX_LABELS[key]}: {amount[key] === null ? NOT_REPORTED : amount[key]}</p>
          {targetBeside(key) ? <p className="t-data" style={BODY} data-testid={`target-${key}`}>{targetBeside(key)}</p> : null}
        </div>
      ))}
      {amount.written_by === 'staff' && amount.athlete_version ? (
        <div className="space-y-[var(--s2)]">
          <button type="button" className="btn btn--kiosk btn--ghost" aria-expanded={showOwn} onClick={() => setShowOwn((shown) => !shown)}>
            {showOwn ? HIDE_WHAT_YOU_WROTE_LABEL : SEE_WHAT_YOU_WROTE_LABEL}
          </button>
          {showOwn ? (
            <div className="space-y-[var(--s2)]" data-testid="what-you-wrote-numbers">
              <h4 className="t-label">{WHAT_YOU_WROTE_HEADING}</h4>
              {NUMBER_BOX_KEYS.map((key) => <p key={key} className="t-data" style={BODY}>{NUMBER_BOX_LABELS[key]}: {amount.athlete_version?.[key] ?? NOT_REPORTED}</p>)}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The numbers under ONE food day. `loggedOn` is the gym day; `isToday` says whether a first row may be added (the server allows a first row for today only). */
export default function AthleteIntakeNumbers({ loggedOn, isToday, ownPlan }: { loggedOn: string; isToday: boolean; ownPlan?: OwnPlanRead }) {
  const [read, setRead] = useState<ReadState>({ state: 'loading' });
  const [fields, setFields] = useState<Fields | null>(null);
  const [fixing, setFixing] = useState<Amount | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [savedLine, setSavedLine] = useState('');
  // After a 409 (the day's numbers were saved meanwhile) the WINNING row is shown before the next Save, and Save waits until it is (App Overwatch 2026-12-19: Save must not go out until the athlete has seen the winner).
  const [winner, setWinner] = useState<Amount | null>(null);
  const [awaitingWinner, setAwaitingWinner] = useState(false);
  const newest = useRef(0);
  const loadedOnce = useRef(false);
  const inFlight = useRef(false);
  const conflict = useRef(false);
  const idPrefix = useId();

  const readAgain = useCallback(async (signal: AbortSignal) => {
    const mine = ++newest.current;
    const fail = () => {
      if (signal.aborted || mine !== newest.current) return;
      if (!loadedOnce.current) setRead({ state: 'failed' });
      // The re-read after a refused save failed: do not hold Save forever (the 409 words stay on screen and a later read can still show the winner).
      if (conflict.current) setAwaitingWinner(false);
    };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/intake-amounts`, { method: 'GET', credentials: 'include', signal });
      if (signal.aborted || mine !== newest.current) return;
      if (!response?.ok) return fail();
      const payload = (await response.json()) as { days?: unknown };
      if (signal.aborted || mine !== newest.current) return;
      if (!Array.isArray(payload?.days)) return fail();
      const days = payload.days.map(asAmount);
      if (days.some((day) => day === null)) return fail();
      loadedOnce.current = true;
      setRead({ state: 'ready', days: days as Amount[] });
      if (conflict.current) {
        conflict.current = false;
        const won = (days as Amount[]).find((day) => day.logged_on === loggedOn) ?? null;
        if (won) {
          setFixing(won);
          setWinner(won);
        }
        setAwaitingWinner(false);
      }
    } catch {
      fail();
    }
  }, [loggedOn]);
  const readNow = useRereadOnReturn(readAgain);

  if (read.state === 'loading') return <p className="t-data" role="status" style={BODY}>…</p>;
  if (read.state === 'failed') {
    return (
      <div className="space-y-[var(--s3)]">
        <h5 className="t-label">{NUMBERS_HEADING}</h5>
        <p className="t-data" role="status" style={BODY}>{NUMBERS_LOAD_FAILED_LINE}</p>
        <button type="button" className="btn btn--kiosk" aria-label={`${TRY_AGAIN_LABEL}: ${NUMBERS_HEADING}`} onClick={() => { setRead({ state: 'loading' }); readNow(); }}>{TRY_AGAIN_LABEL}</button>
      </div>
    );
  }

  const current = read.days.find((day) => day.logged_on === loggedOn) ?? null;
  // The form shows for today's first row (nothing saved yet, today only), or while a Fix is open.
  const formOpen = fields !== null || (current === null && isToday);
  const shownFields = fields ?? BLANK;
  // A Save corrects ONLY the row a Fix was opened on (or that a 409 re-pointed at). A first-row form keeps posting a first row even if numbers have arrived since: the server
  // then answers 409 with its words, and only then is the form re-pointed. It never silently becomes a correction of a row the athlete has not seen (lane B).
  const target = fixing;
  // The coach's target beside a box, TODAY only (the target in force now is not the target of a past day), exactly as stored and in its own units; nothing when none is set; never compared.
  const targetBeside = (key: NumberBoxKey): string | null => {
    if (!isToday || !ownPlan || ownPlan.state !== 'ready') return null;
    const stored = ownPlan.plan.targets[NUMBER_BOX_TARGET_KIND[key]];
    return stored ? coachTargetLine(NUMBER_BOX_TARGET_KIND[key], stored.value_min, stored.value_max) : null;
  };

  const openFix = (amount: Amount) => {
    conflict.current = false;
    setWinner(null);
    setAwaitingWinner(false);
    setFixing(amount);
    setFields(fieldsOf(amount));
    setSaveError('');
    setSavedLine('');
  };
  const close = () => {
    conflict.current = false;
    setWinner(null);
    setAwaitingWinner(false);
    setFixing(null);
    setFields(null);
    setSaveError('');
  };
  const set = (key: NumberBoxKey, value: string) => setFields({ ...shownFields, [key]: value });

  const save = async () => {
    if (inFlight.current || awaitingWinner) return;
    inFlight.current = true;
    setSaving(true);
    setSaveError('');
    setSavedLine('');
    const body: Record<string, number | string> = {};
    for (const key of NUMBER_BOX_KEYS) {
      const text = shownFields[key].trim();
      if (text === '') continue;
      // As typed: a plain decimal (".5" and "5." included) goes as a number; anything else goes as the typed text, so the server's own words say so (one parse for every number box).
      body[key] = typedNumberOrText(text);
    }
    if (target) body.corrects_amount_id = target.amount_id;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/intake-amounts`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => null)) as { day?: unknown; error?: unknown } | null;
      const saved = response.ok ? asAmount(payload?.day) : null;
      if (saved) {
        newest.current += 1;
        setRead((shown) => {
          if (shown.state !== 'ready') return shown;
          const replaced = target ? shown.days.map((day) => (day.amount_id === target.amount_id ? saved : day)) : null;
          return { ...shown, days: replaced ?? [saved, ...shown.days] };
        });
        setFixing(null);
        setFields(null);
        setWinner(null);
        setSavedLine(SAVED_LINE);
      } else if (response.ok) {
        // Saved, but the answer cannot be read here: say saved and read again, never "couldn't save" (a retry would write a second row).
        setFixing(null);
        setFields(null);
        setSavedLine(SAVED_LINE);
        readNow();
      } else {
        setSaveError(typeof payload?.error === 'string' && payload.error !== '' ? payload.error : SAVE_FAILED_LINE);
        if (response.status === 409) {
          conflict.current = true;
          setWinner(null);
          setAwaitingWinner(true);
          readNow();
        }
      }
    } catch {
      setSaveError(SAVE_FAILED_LINE);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="space-y-[var(--s3)]" data-testid="intake-numbers">
      <h5 className="t-label">{NUMBERS_HEADING}</h5>
      {isToday && ownPlan?.state === 'failed' ? <p className="t-data" role="status" style={BODY} data-testid="targets-unavailable">{TARGETS_UNAVAILABLE_LINE}</p> : null}
      {savedLine !== '' && <p className="t-data" role="status" style={BODY}>{savedLine}</p>}
      {saveError !== '' && <p className="t-data" role="alert" style={BODY}>{saveError}</p>}
      {formOpen ? (
        <div className="space-y-[var(--s3)]">
          {/* An always-mounted live region: some screen readers announce a role="status" container only when its content changes after it is mounted. */}
          <div role="status" data-testid="winning-numbers-region">
            {winner ? (
              <div className="space-y-[var(--s2)]" data-testid="winning-numbers">
                <p className="t-label">{NUMBERS_WINNER_LEAD}</p>
                <Saved key={winner.amount_id} amount={winner} targetBeside={targetBeside} />
                <p className="t-data" style={BODY}>{NUMBERS_REPLACE_LINE}</p>
              </div>
            ) : null}
          </div>
          {NUMBER_BOX_KEYS.map((key) => (
            <div key={key} className="space-y-[var(--s2)]">
              <label className="t-label block" htmlFor={`${idPrefix}-${key}`}>{NUMBER_BOX_LABELS[key]}</label>
              <input id={`${idPrefix}-${key}`} inputMode="decimal" value={shownFields[key]} onChange={(event) => set(key, event.target.value)} aria-describedby={targetBeside(key) ? `${idPrefix}-${key}-target` : undefined} className="input input--kiosk" />
              {targetBeside(key) ? <p id={`${idPrefix}-${key}-target`} className="t-data" style={BODY} data-testid={`target-${key}`}>{targetBeside(key)}</p> : null}
            </div>
          ))}
          <div className="flex gap-[var(--s3)]">
            <button type="button" onClick={() => void save()} disabled={saving || awaitingWinner} className="btn btn--kiosk disabled:opacity-50 disabled:grayscale">{saving ? SAVING_LABEL : SAVE_LABEL}</button>
            {fields !== null ? <button type="button" onClick={close} disabled={saving} className="btn btn--kiosk btn--ghost disabled:opacity-50">{CANCEL_LABEL}</button> : null}
          </div>
        </div>
      ) : current ? (
        <div className="space-y-[var(--s3)]">
          <Saved key={current.amount_id} amount={current} targetBeside={targetBeside} />
          <button type="button" className="btn btn--kiosk btn--ghost" onClick={() => openFix(current)}>{FIX_LABEL}</button>
        </div>
      ) : (
        <p className="t-data" style={BODY}>{NOT_REPORTED}</p>
      )}
    </div>
  );
}
