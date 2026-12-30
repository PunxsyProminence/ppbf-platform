'use client';

import { useCallback, useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDateNumeric, gymDayIso } from '@/src/lib/gymTime';
import { INTAKE_COACH_NOTE_MAX, INTAKE_NOTE_MAX } from '@/src/shared/nutritionLogLimits';
import {
  BODY_MASS_NOTE_LABEL,
  CANCEL_LABEL,
  EARLIER_DAYS_HEADING,
  FIX_LABEL,
  FOOD_LOG_HEADING,
  HIDE_WHAT_YOU_WROTE_LABEL,
  INTAKE_BOX_KEYS,
  INTAKE_BOX_LABELS,
  LOADING_LINE,
  LOAD_FAILED_LINE,
  MORE_DAYS_LINE,
  NOT_REPORTED,
  NUTRITION_CARD_TITLE,
  SAVED_LINE,
  SAVE_FAILED_LINE,
  SAVE_LABEL,
  SAVING_LABEL,
  SEE_WHAT_YOU_WROTE_LABEL,
  TRY_AGAIN_LABEL,
  WHAT_YOU_WROTE_HEADING,
  correctedByCoachLine,
  type IntakeBoxKey,
} from '@/src/shared/nutritionLogLines';
import { WINNER_LEAD, WINNER_REPLACE_LINE } from '@/src/shared/conflictLines';
import { RECOVERY_SEEN_BY_CARD_LINE } from '@/src/shared/recoverySeenByLines';

import AthleteLearnMore from './AthleteLearnMore';
import AthleteIntakeNumbers from './AthleteIntakeNumbers';
import AthleteSupplements from './AthleteSupplements';
import { useOwnNutritionPlan } from './useOwnNutritionPlan';
import { useRereadOnReturn } from './useRereadOnReturn';

// The athlete's "Food and supplements" card, part 1: TODAY'S FOOD AND FLUID LOG (NUTRI-1 PR 9, lane S2a; docs/current/NUTRI1_PLAN.md 4.3). Over the routes that are
// already live: GET and POST /api/pilot/athlete/intake-log. The supplements part and "Learn more" are the next parts (S2b, S2c) and mount inside this card.
//
// WHAT IT SAYS AND DOES (the plan's words, in nutritionLogLines.ts, PROPOSED for Jason's look):
//   * The five boxes in the plan's order, then the optional "Note for the coach about body mass", then "Save".
//   * A blank box reads "Not reported" once saved; nothing is defaulted or filled in. A saved day shows its text and "Fix". Earlier days open from a short list by date and
//     can be fixed too. A fix saves a NEW row and keeps the original (the server's chain); this screen never edits a row in place.
//   * For an athlete NOT known to be an adult, the line "who can see this" (RECOVERY_SEEN_BY_CARD_LINE, reused unchanged) shows once above the log and once directly under
//     the body-mass note box. Today a parent reading these entries (PR 10) is not built yet, so the line names more readers than can see them: the safe side for a privacy
//     notice (App Overwatch 2026-12-19; OD-2026-12-16-005 rules that parents read).
//   * No calories, no score, no band, no colour for a value, no warning: it shows what the athlete wrote (the plan's last bullet of 4.3).
//
// NOTHING IS SHOWN AS SAVED UNTIL THE SERVER SAYS SO. A late answer for an older read is dropped (useRereadOnReturn aborts the one before it and the panel checks the
// signal), a failed first read says so with "Try again" and no form that could save over unseen data, and a failed save keeps what was typed.

interface IntakeWords {
  intake_before: string | null;
  intake_during: string | null;
  intake_after: string | null;
  hydration_note: string | null;
  tolerance_note: string | null;
  body_mass_coach_note: string | null;
}

interface IntakeDay extends IntakeWords {
  intake_id: string;
  logged_on: string;
  /** Who wrote the current row (NUTRI-2 plan 2.7). The server always says; a row that does not say is refused, never guessed as the athlete's own. */
  written_by: 'athlete' | 'staff';
  written_at: string;
  /** For a staff-written row: the athlete's own latest earlier words, when there are any. */
  athlete_version: IntakeWords | null;
}

type Fields = Record<IntakeBoxKey | 'body_mass_coach_note', string>;

type ReadState =
  | { readonly state: 'loading' }
  | { readonly state: 'failed' }
  | { readonly state: 'ready'; readonly days: readonly IntakeDay[]; readonly more: boolean };

const PANEL_RAISED_CLASS = 'mat-leather--raised rounded-[var(--r-lg)] p-[var(--s5)]';
const BLANK: Fields = { intake_before: '', intake_during: '', intake_after: '', hydration_note: '', tolerance_note: '', body_mass_coach_note: '' };
const EARLIER_DAYS_SHOWN = 14;

function isText(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

/** A stored day as the route returns it, or null: a shape this screen cannot show honestly is refused, not shown half-filled. */
function asIntakeDay(value: unknown): IntakeDay | null {
  if (value === null || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (typeof row.intake_id !== 'string' || typeof row.logged_on !== 'string') return null;
  for (const key of [...INTAKE_BOX_KEYS, 'body_mass_coach_note']) {
    if (row[key] !== undefined && !isText(row[key])) return null;
  }
  if (row.written_by !== 'athlete' && row.written_by !== 'staff') return null;
  // A time that cannot be read would print "Corrected by your coach on " with no date: refuse the row instead.
  if (typeof row.written_at !== 'string' || Number.isNaN(Date.parse(row.written_at))) return null;
  const wordsOf = (source: Record<string, unknown>): IntakeWords => {
    const text = (key: string): string | null => (typeof source[key] === 'string' ? (source[key] as string) : null);
    return {
      intake_before: text('intake_before'),
      intake_during: text('intake_during'),
      intake_after: text('intake_after'),
      hydration_note: text('hydration_note'),
      tolerance_note: text('tolerance_note'),
      body_mass_coach_note: text('body_mass_coach_note'),
    };
  };
  let athleteVersion: IntakeWords | null = null;
  if (row.athlete_version !== null && row.athlete_version !== undefined) {
    if (typeof row.athlete_version !== 'object') return null;
    const version = row.athlete_version as Record<string, unknown>;
    for (const key of [...INTAKE_BOX_KEYS, 'body_mass_coach_note']) {
      if (version[key] !== undefined && !isText(version[key])) return null;
    }
    athleteVersion = wordsOf(version);
  }
  return {
    intake_id: row.intake_id,
    logged_on: row.logged_on,
    ...wordsOf(row),
    written_by: row.written_by,
    written_at: String(row.written_at),
    athlete_version: row.written_by === 'staff' ? athleteVersion : null,
  };
}

function fieldsOf(day: IntakeDay): Fields {
  return {
    intake_before: day.intake_before ?? '',
    intake_during: day.intake_during ?? '',
    intake_after: day.intake_after ?? '',
    hydration_note: day.hydration_note ?? '',
    tolerance_note: day.tolerance_note ?? '',
    body_mass_coach_note: day.body_mass_coach_note ?? '',
  };
}

function Words({ words }: { words: IntakeWords }) {
  return (
    <div className="space-y-[var(--s2)]">
      {INTAKE_BOX_KEYS.map((key) => (
        <p key={key} className="t-data" style={{ fontSize: 'var(--t-md)' }}>
          {INTAKE_BOX_LABELS[key]}: {words[key] ?? NOT_REPORTED}
        </p>
      ))}
      <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>
        {BODY_MASS_NOTE_LABEL}: {words.body_mass_coach_note ?? NOT_REPORTED}
      </p>
    </div>
  );
}

/** A saved day. When a coach wrote the current row it says so (plan 2.7), and "See what you wrote" opens the athlete's own earlier words when there are any. */
function SavedDay({ day }: { day: IntakeDay }) {
  const [showOwn, setShowOwn] = useState(false);
  const wroteOn = day.written_by === 'staff' ? gymDayIso(new Date(day.written_at)) : null;
  return (
    <div className="space-y-[var(--s2)]">
      {day.written_by === 'staff' ? (
        <p className="t-label" data-testid="corrected-by-coach">
          {correctedByCoachLine(formatGymDateNumeric(wroteOn ?? '') ?? wroteOn ?? '')}
        </p>
      ) : null}
      <Words words={day} />
      {day.written_by === 'staff' && day.athlete_version ? (
        <div className="space-y-[var(--s2)]">
          <button type="button" className="btn btn--kiosk btn--ghost" aria-expanded={showOwn} onClick={() => setShowOwn((shown) => !shown)}>
            {showOwn ? HIDE_WHAT_YOU_WROTE_LABEL : SEE_WHAT_YOU_WROTE_LABEL}
          </button>
          {showOwn ? (
            <div className="space-y-[var(--s2)]" data-testid="what-you-wrote">
              <h4 className="t-label">{WHAT_YOU_WROTE_HEADING}</h4>
              <Words words={day.athlete_version} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default function AthleteNutritionLog({ isAdult, isAdultKnown = true }: { isAdult: boolean; isAdultKnown?: boolean }) {
  const [read, setRead] = useState<ReadState>({ state: 'loading' });
  const [fields, setFields] = useState<Fields>(BLANK);
  // The row being fixed (a new row replaces it), or null for today's first row. `open` is whether the form shows.
  const [fixing, setFixing] = useState<IntakeDay | null>(null);
  const [opening, setOpening] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [savedLine, setSavedLine] = useState('');
  // A refused save (409: the day was changed since this screen read it) re-reads, and when a read lands after that the form is re-pointed at the newest row of the
  // same day, keeping what was typed, so the next Save is a correction of the newest row instead of the same refusal again.
  const conflictDay = useRef<string | null>(null);
  // After a 409 the WINNING day is shown before the next Save and Save waits until it is (App Overwatch 2026-12-19: Save must not go out until the athlete has seen the winner).
  const [winnerDay, setWinnerDay] = useState<IntakeDay | null>(null);
  const [awaitingWinner, setAwaitingWinner] = useState(false);
  const inFlight = useRef(false);
  const newest = useRef(0);
  const loadedOnce = useRef(false);
  const idPrefix = useId();

  const readAgain = useCallback(async (signal: AbortSignal) => {
    const mine = ++newest.current;
    const fail = () => {
      if (signal.aborted || mine !== newest.current) return;
      if (!loadedOnce.current) setRead({ state: 'failed' });
      // The re-read after a refused save failed: do not hold Save forever (the refusal's words stay on screen).
      if (conflictDay.current !== null) setAwaitingWinner(false);
    };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/intake-log`, { method: 'GET', credentials: 'include', signal });
      if (signal.aborted || mine !== newest.current) return;
      if (!response?.ok) return fail();
      const payload = (await response.json()) as { days?: unknown; more?: unknown };
      if (signal.aborted || mine !== newest.current) return;
      if (!Array.isArray(payload?.days)) return fail();
      const days = payload.days.map(asIntakeDay);
      if (days.some((day) => day === null)) return fail();
      loadedOnce.current = true;
      setRead({ state: 'ready', days: days as IntakeDay[], more: payload.more === true });
      if (conflictDay.current !== null) {
        const winner = (days as IntakeDay[]).find((day) => day.logged_on === conflictDay.current) ?? null;
        conflictDay.current = null;
        if (winner) {
          setFixing(winner);
          setOpening(true);
          setWinnerDay(winner);
        }
        setAwaitingWinner(false);
      }
    } catch {
      fail();
    }
  }, []);
  const readNow = useRereadOnReturn(readAgain);
  // The athlete's own coach-set plan (targets beside the numbers, supervision for a youth): ONE read for the whole card, passed down.
  const ownPlan = useOwnNutritionPlan();

  const today = gymDayIso(new Date());

  if (read.state === 'loading') {
    return <p className="t-data" role="status">{LOADING_LINE}</p>;
  }
  if (read.state === 'failed') {
    return (
      <div data-kept="" className={`${PANEL_RAISED_CLASS} space-y-[var(--s3)]`}>
        <h3 className="t-label">{NUTRITION_CARD_TITLE}</h3>
        <p className="t-data" role="status">{LOAD_FAILED_LINE}</p>
        {/* The accessible name says WHICH read: the workspace has other "Try again" buttons on the same page. */}
        <button type="button" className="btn btn--kiosk" aria-label={`${TRY_AGAIN_LABEL}: ${NUTRITION_CARD_TITLE}`} onClick={() => { setRead({ state: 'loading' }); readNow(); }}>
          {TRY_AGAIN_LABEL}
        </button>
        <AthleteSupplements isAdult={isAdult} isAdultKnown={isAdultKnown} ownPlan={ownPlan} />
        <AthleteLearnMore />
      </div>
    );
  }

  const todayRow = read.days.find((day) => day.logged_on === today) ?? null;
  const earlierAll = read.days.filter((day) => day.logged_on !== today);
  const earlier = earlierAll.slice(0, EARLIER_DAYS_SHOWN);
  const viewedRow = viewing === null ? null : earlierAll.find((day) => day.intake_id === viewing) ?? null;
  const target: IntakeDay | null = fixing;
  // TODAY's form: the day's first row (nothing saved yet), or fixing today's row. An EARLIER day's form shows in the earlier-days list, under its own date.
  const fixingEarlier = target !== null && target.logged_on !== today;
  const todayFormOpen = !fixingEarlier && (opening || todayRow === null);

  const openFix = (day: IntakeDay) => {
    conflictDay.current = null;
    setWinnerDay(null);
    setAwaitingWinner(false);
    setFixing(day);
    setOpening(true);
    setFields(fieldsOf(day));
    setSaveError('');
    setSavedLine('');
  };
  const closeForm = () => {
    // A re-point still waiting for a read must not pop the form open again, empty, after Cancel.
    conflictDay.current = null;
    setWinnerDay(null);
    setAwaitingWinner(false);
    setFixing(null);
    setOpening(false);
    setFields(BLANK);
    setSaveError('');
  };

  const save = async () => {
    if (inFlight.current || awaitingWinner) return;
    inFlight.current = true;
    setSaving(true);
    setSaveError('');
    setSavedLine('');
    const body: Record<string, string> = {};
    for (const key of [...INTAKE_BOX_KEYS, 'body_mass_coach_note'] as const) {
      const value = fields[key].trim();
      if (value !== '') body[key] = value;
    }
    if (target) body.corrects_intake_id = target.intake_id;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/intake-log`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => null)) as { day?: unknown; error?: unknown } | null;
      const saved = response.ok ? asIntakeDay(payload?.day) : null;
      if (saved) {
        // The server has answered: the saved row replaces the one it corrected (which stays on the server), or is today's first row.
        newest.current += 1;
        setRead((shown) => {
          if (shown.state !== 'ready') return shown;
          // A fix replaces the row it corrected, in place; today's first row goes on the top (today is the newest day).
          const replaced = target ? shown.days.map((day) => (day.intake_id === target.intake_id ? saved : day)) : null;
          return { ...shown, days: replaced ?? [saved, ...shown.days] };
        });
        setFixing(null);
        setOpening(false);
        setViewing(null);
        setFields(BLANK);
        setWinnerDay(null);
        setSavedLine(SAVED_LINE);
      } else if (response.ok) {
        // The server SAVED it but the answer cannot be read here (an older server, or a changed shape): say saved and read the days again, never "couldn't save",
        // which would invite a retry that writes a second correction.
        setFixing(null);
        setOpening(false);
        setViewing(null);
        setFields(BLANK);
        setWinnerDay(null);
        setSavedLine(SAVED_LINE);
        readNow();
      } else {
        // The server's own words when it gave them (a refusal is written for the reader); else the generic line. What was typed stays.
        setSaveError(typeof payload?.error === 'string' && payload.error !== '' ? payload.error : SAVE_FAILED_LINE);
        if (response.status === 409) {
          conflictDay.current = target?.logged_on ?? today ?? null;
          setWinnerDay(null);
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

  const setField = (key: keyof Fields, value: string) => setFields((current) => ({ ...current, [key]: value }));
  const form = (
    <div className="space-y-[var(--s4)]">
      {/* An always-mounted live region: some screen readers announce a role="status" container only when its content changes after it is mounted. */}
      <div role="status" data-testid="winning-day-region">
        {winnerDay ? (
          <div className="space-y-[var(--s2)]" data-testid="winning-day">
            <p className="t-label">{WINNER_LEAD}</p>
            <SavedDay key={winnerDay.intake_id} day={winnerDay} />
            <p className="t-data">{WINNER_REPLACE_LINE}</p>
          </div>
        ) : null}
      </div>
      {INTAKE_BOX_KEYS.map((key) => (
        <div key={key} className="space-y-[var(--s2)]">
          <label className="t-label block" htmlFor={`${idPrefix}-${key}`}>{INTAKE_BOX_LABELS[key]}</label>
          <textarea
            id={`${idPrefix}-${key}`}
            value={fields[key]}
            onChange={(event) => setField(key, event.target.value)}
            maxLength={INTAKE_NOTE_MAX}
            rows={2}
            className="input input--kiosk"
          />
          <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>{fields[key].length}/{INTAKE_NOTE_MAX}</p>
        </div>
      ))}
      <div className="space-y-[var(--s2)]">
        <label className="t-label block" htmlFor={`${idPrefix}-body_mass_coach_note`}>{BODY_MASS_NOTE_LABEL}</label>
        <textarea
          id={`${idPrefix}-body_mass_coach_note`}
          value={fields.body_mass_coach_note}
          onChange={(event) => setField('body_mass_coach_note', event.target.value)}
          maxLength={INTAKE_COACH_NOTE_MAX}
          rows={2}
          className="input input--kiosk"
        />
        <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>{fields.body_mass_coach_note.length}/{INTAKE_COACH_NOTE_MAX}</p>
        {!isAdult && isAdultKnown ? <p className="t-data" data-seen-by-line="body_mass_note">{RECOVERY_SEEN_BY_CARD_LINE}</p> : null}
      </div>
      <div className="flex gap-[var(--s3)]">
        <button type="button" onClick={() => void save()} disabled={saving || awaitingWinner} className="btn btn--kiosk disabled:opacity-50 disabled:grayscale">
          {saving ? SAVING_LABEL : SAVE_LABEL}
        </button>
        {opening ? (
          <button type="button" onClick={closeForm} disabled={saving} className="btn btn--kiosk btn--ghost disabled:opacity-50">
            {CANCEL_LABEL}
          </button>
        ) : null}
      </div>
    </div>
  );

  return (
    <div data-kept="" className={`${PANEL_RAISED_CLASS} space-y-[var(--s5)]`} data-testid="nutrition-log-card">
      <h3 className="t-label">{NUTRITION_CARD_TITLE}</h3>
      <div className="space-y-[var(--s4)]">
        <h4 className="t-label">{FOOD_LOG_HEADING}</h4>
        {!isAdult && isAdultKnown ? <p className="t-data" data-seen-by-line="food_log">{RECOVERY_SEEN_BY_CARD_LINE}</p> : null}
        {savedLine !== '' && <p className="t-data" role="status">{savedLine}</p>}
        {/* At card level, not inside the form: a refusal's words must stay readable when the re-read changes which form (or saved day) shows. */}
        {saveError !== '' && <p className="t-data" role="alert">{saveError}</p>}
        {todayFormOpen ? form : todayRow ? (
          <div className="space-y-[var(--s3)]">
            <SavedDay key={todayRow.intake_id} day={todayRow} />
            <button type="button" className="btn btn--kiosk btn--ghost" onClick={() => openFix(todayRow)}>{FIX_LABEL}</button>
          </div>
        ) : null}
        {/* The day's numbers under its words (NUTRI-2 N2-11a, plan 4.4): their own file and reads. A first row is for today only. */}
        {today ? <AthleteIntakeNumbers key={today} loggedOn={today} isToday ownPlan={ownPlan} /> : null}
      </div>
      {earlier.length > 0 && (
        <div className="space-y-[var(--s3)]">
          <h4 className="t-label">{EARLIER_DAYS_HEADING}</h4>
          <ul className="space-y-[var(--s2)]">
            {earlier.map((day) => (
              <li key={day.intake_id}>
                <button
                  type="button"
                  className="btn btn--kiosk btn--ghost"
                  aria-expanded={viewing === day.intake_id}
                  onClick={() => setViewing(viewing === day.intake_id ? null : day.intake_id)}
                >
                  {formatGymDateNumeric(day.logged_on) ?? day.logged_on}
                </button>
              </li>
            ))}
          </ul>
          {read.more || earlierAll.length > EARLIER_DAYS_SHOWN ? (
            <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>{MORE_DAYS_LINE}</p>
          ) : null}
          {fixingEarlier && target ? (
            <div className="space-y-[var(--s3)]" data-testid="fix-earlier-day">
              <h4 className="t-label">{formatGymDateNumeric(target.logged_on) ?? target.logged_on}</h4>
              {form}
            </div>
          ) : viewedRow ? (
            <div className="space-y-[var(--s3)]">
              <SavedDay key={viewedRow.intake_id} day={viewedRow} />
              <button type="button" className="btn btn--kiosk btn--ghost" onClick={() => openFix(viewedRow)}>{FIX_LABEL}</button>
              <AthleteIntakeNumbers key={viewedRow.logged_on} loggedOn={viewedRow.logged_on} isToday={false} />
            </div>
          ) : null}
        </div>
      )}
      {/* PART 2 of the card (NUTRI1_PLAN 4.3): its own file, its own reads. */}
      <AthleteSupplements isAdult={isAdult} isAdultKnown={isAdultKnown} ownPlan={ownPlan} />
      <AthleteLearnMore />
    </div>
  );
}
