'use client';

import { useCallback, useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { gymDayIso } from '@/src/lib/gymTime';
import {
  SUPPLEMENT_BATCH_MAX,
  SUPPLEMENT_DOSE_TEXT_MAX,
  SUPPLEMENT_NOTE_MAX,
  SUPPLEMENT_PRODUCT_MAX,
  SUPPLEMENT_TIMINGS,
  type SupplementTiming,
} from '@/src/shared/nutritionLogLimits';
import {
  ADD_LABEL,
  BATCH_LABEL,
  CANCEL_LABEL,
  CHART_UNAVAILABLE_LINE,
  DOSES_LOAD_FAILED_LINE,
  DOSE_LABEL,
  ENDED_LABEL,
  ENTRY_CHANGED_AGAIN_LINE,
  FIX_LABEL,
  HIDE_WHAT_YOU_WROTE_LABEL,
  LONG_ROAD_DOSE_LINE,
  NOT_REPORTED,
  NO_SUPPLEMENTS_LINE,
  PICK_LABEL,
  PRODUCT_LABEL,
  SAVED_LINE,
  SAVE_FAILED_LINE,
  SAVE_LABEL,
  SAVING_LABEL,
  SEE_WHAT_YOU_WROTE_LABEL,
  STARTED_LABEL,
  SUPPLEMENTS_HEADING,
  SUPPLEMENTS_LOADING_LINE,
  SUPPLEMENTS_LOAD_FAILED_LINE,
  SUPPLEMENT_NOTE_LABEL,
  TIMING_LABELS,
  TRY_AGAIN_LABEL,
  USE_THIS_DOSE_LABEL,
  WHAT_YOU_WROTE_HEADING,
  WHEN_LABEL,
  correctedByCoachLine,
} from '@/src/shared/nutritionLogLines';

import { WINNER_LEAD, WINNER_REPLACE_LINE } from '@/src/shared/conflictLines';
import { NO_SUPERVISION_SET_LINE, SUPERVISION_LEAD, SUPERVISION_UNAVAILABLE_LINE } from '@/src/shared/ownPlanLines';
import { RECOVERY_SEEN_BY_CARD_LINE } from '@/src/shared/recoverySeenByLines';

import AthleteDoseAmount, { asDose, type Dose } from './AthleteDoseAmount';
import type { OwnPlanRead } from './useOwnNutritionPlan';
import { useRereadOnReturn } from './useRereadOnReturn';

// The athlete's "Supplements" part of the Food and supplements card (NUTRI-1 PR 9, lane S2b; docs/current/NUTRI1_PLAN.md 4.3), over the live routes GET and POST
// /api/pilot/athlete/supplements and GET /api/pilot/nutrition-information (the Long Road table only; "Learn more" is its own part). WORDS ONLY, as the plan says:
//   * The saved entries, newest first, each with "Fix"; none reads "No supplements logged". "Add" opens the form in the plan's order. A blank optional field reads
//     "Not reported" once saved, and nothing is defaulted except "Started on" (today at the gym).
//   * "Choose from the Long Road list (optional)" offers only the table's rows that HAVE a dose ("Everything else ..." has "—" and is not offered). Choosing one fills
//     "Product". Editing Product afterwards clears the pick and the dose information beside "Dose", never what was typed in "Dose". A typed product is never matched to
//     a Long Road row, even if the words agree.
//   * The Long Road dose shows as written, beside the box, under "Long Road dose (information). Source: LR-160" with "Use this dose", for every athlete the same way
//     (App Overwatch 2026-12-19: OD-2026-12-16-005 Q3(b); OD-2026-12-19-001: information and a default, never a rule). Nothing is calculated, compared or checked here.
//   * When the chart cannot be read the picker and the dose line are replaced by one line saying so; the athlete can still log by typing.
//   * A day or entry a coach wrote reads "Corrected by your coach on <date>" with "See what you wrote" (NUTRI-2 plan 2.7), and an entry that does not say who wrote
//     it is refused, never shown as the athlete's own.
//   * The "who can see this" line (RECOVERY_SEEN_BY_CARD_LINE, unchanged) shows once above the part for an athlete not known to be an adult.
// Nothing is shown as saved until the server says so; a failed first read says so with no form; a refused save keeps what was typed.

type Timing = SupplementTiming;

interface EntryWords {
  product: string;
  batch_number: string | null;
  started_on: string;
  ended_on: string | null;
  dose_text: string | null;
  timing: Timing | null;
  note: string | null;
  long_road_pick: string | null;
}

interface Entry extends EntryWords {
  use_id: string;
  supersedes_use_id: string | null;
  written_by: 'athlete' | 'staff';
  written_at: string;
  athlete_version: EntryWords | null;
}

interface ChartRow {
  readonly supplement: string;
  readonly dosing: string;
}

type ReadState =
  | { readonly state: 'loading' }
  | { readonly state: 'failed' }
  | { readonly state: 'ready'; readonly entries: readonly Entry[]; readonly more: boolean };

/** The chart for the form and for the saved entries: null when it cannot be read (every reason alike), else every row. */
type ChartState = { readonly state: 'loading' } | { readonly state: 'unavailable' } | { readonly state: 'ready'; readonly rows: readonly ChartRow[] };

interface Fields {
  pick: string;
  product: string;
  dose: string;
  timing: '' | Timing;
  batch: string;
  startedOn: string;
  endedOn: string;
  note: string;
}

const PANEL_CLASS = 'space-y-[var(--s3)]';
const DASH = '—';
const isText = (value: unknown): value is string | null => value === null || typeof value === 'string';
const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

function wordsOf(source: Record<string, unknown>): EntryWords | null {
  if (typeof source.product !== 'string' || !isDay(source.started_on)) return null;
  for (const key of ['batch_number', 'dose_text', 'note', 'long_road_pick'] as const) {
    if (source[key] !== undefined && !isText(source[key])) return null;
  }
  if (source.ended_on !== undefined && source.ended_on !== null && !isDay(source.ended_on)) return null;
  const timing = source.timing;
  if (timing !== undefined && timing !== null && !(SUPPLEMENT_TIMINGS as readonly unknown[]).includes(timing)) return null;
  const text = (key: string): string | null => (typeof source[key] === 'string' ? (source[key] as string) : null);
  return {
    product: source.product,
    batch_number: text('batch_number'),
    started_on: source.started_on,
    ended_on: typeof source.ended_on === 'string' ? source.ended_on : null,
    dose_text: text('dose_text'),
    timing: typeof timing === 'string' ? (timing as Timing) : null,
    note: text('note'),
    long_road_pick: text('long_road_pick'),
  };
}

function asEntry(value: unknown): Entry | null {
  if (value === null || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (typeof row.use_id !== 'string') return null;
  const words = wordsOf(row);
  if (!words) return null;
  if (row.written_by !== 'athlete' && row.written_by !== 'staff') return null;
  if (typeof row.written_at !== 'string' || Number.isNaN(Date.parse(row.written_at))) return null;
  let version: EntryWords | null = null;
  if (row.athlete_version !== null && row.athlete_version !== undefined) {
    if (typeof row.athlete_version !== 'object') return null;
    version = wordsOf(row.athlete_version as Record<string, unknown>);
    if (!version) return null;
  }
  return {
    ...words,
    use_id: row.use_id,
    supersedes_use_id: typeof row.supersedes_use_id === 'string' ? row.supersedes_use_id : null,
    written_by: row.written_by,
    written_at: row.written_at,
    athlete_version: row.written_by === 'staff' ? version : null,
  };
}

function asChartRows(value: unknown): ChartRow[] | null {
  if (value === null || typeof value !== 'object') return null;
  const table = (value as { supplement_table?: unknown }).supplement_table as { available?: unknown; rows?: unknown } | undefined;
  if (!table || table.available !== true || !Array.isArray(table.rows)) return null;
  const rows: ChartRow[] = [];
  for (const row of table.rows) {
    if (row === null || typeof row !== 'object') return null;
    const { supplement, dosing } = row as { supplement?: unknown; dosing?: unknown };
    if (typeof supplement !== 'string' || typeof dosing !== 'string') return null;
    rows.push({ supplement, dosing });
  }
  return rows;
}

/** The rows the list offers: only those with a dose, and a name the Product box can hold. ("Everything else ..." has "—" and a long name.) */
function offered(rows: readonly ChartRow[]): ChartRow[] {
  return rows.filter((row) => row.dosing.trim() !== '' && row.dosing.trim() !== DASH && row.supplement.length <= SUPPLEMENT_PRODUCT_MAX);
}

const dateLine = (day: string) => formatCalendarDay(day);

function fieldsOf(entry: Entry): Fields {
  return {
    pick: entry.long_road_pick ?? '',
    product: entry.product,
    dose: entry.dose_text ?? '',
    timing: entry.timing ?? '',
    batch: entry.batch_number ?? '',
    startedOn: entry.started_on,
    endedOn: entry.ended_on ?? '',
    note: entry.note ?? '',
  };
}

function Words({ words, chart }: { words: EntryWords; chart: ChartState }) {
  const row = words.long_road_pick !== null && chart.state === 'ready' ? chart.rows.find((candidate) => candidate.supplement === words.long_road_pick) ?? null : null;
  return (
    <div className="space-y-[var(--s2)]">
      <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>{PRODUCT_LABEL}: {words.product}</p>
      <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>{DOSE_LABEL}: {words.dose_text ?? NOT_REPORTED}</p>
      {row ? <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>{LONG_ROAD_DOSE_LINE}: {row.dosing}</p> : null}
      <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>{WHEN_LABEL}: {words.timing ? TIMING_LABELS[words.timing] : NOT_REPORTED}</p>
      <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>{BATCH_LABEL}: {words.batch_number ?? NOT_REPORTED}</p>
      <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>{STARTED_LABEL}: {dateLine(words.started_on)}</p>
      <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>{ENDED_LABEL}: {words.ended_on ? dateLine(words.ended_on) : NOT_REPORTED}</p>
      <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>{SUPPLEMENT_NOTE_LABEL}: {words.note ?? NOT_REPORTED}</p>
    </div>
  );
}

function SavedEntry({ entry, chart, onFix, doseControl }: { entry: Entry; chart: ChartState; onFix: () => void; doseControl: React.ReactNode }) {
  const [showOwn, setShowOwn] = useState(false);
  const wroteOn = entry.written_by === 'staff' ? gymDayIso(new Date(entry.written_at)) : null;
  return (
    <li className="space-y-[var(--s2)]" data-testid="supplement-entry">
      {entry.written_by === 'staff' ? (
        <p className="t-label" data-testid="corrected-by-coach">{correctedByCoachLine(dateLine(wroteOn ?? ''))}</p>
      ) : null}
      <Words words={entry} chart={chart} />
      {entry.written_by === 'staff' && entry.athlete_version ? (
        <div className="space-y-[var(--s2)]">
          <button type="button" className="btn btn--kiosk btn--ghost" aria-expanded={showOwn} onClick={() => setShowOwn((shown) => !shown)}>
            {showOwn ? HIDE_WHAT_YOU_WROTE_LABEL : SEE_WHAT_YOU_WROTE_LABEL}
          </button>
          {showOwn ? (
            <div className="space-y-[var(--s2)]" data-testid="what-you-wrote">
              <h5 className="t-label">{WHAT_YOU_WROTE_HEADING}</h5>
              <Words words={entry.athlete_version} chart={chart} />
            </div>
          ) : null}
        </div>
      ) : null}
      {doseControl}
      <button type="button" className="btn btn--kiosk btn--ghost" onClick={onFix}>{FIX_LABEL}</button>
    </li>
  );
}

export default function AthleteSupplements({ isAdult, isAdultKnown = true, ownPlan }: { isAdult: boolean; /** False while the age read is still loading: the supervision words (true only for a minor) wait for it, so an adult never sees one. */ isAdultKnown?: boolean; ownPlan?: OwnPlanRead }) {
  const [read, setRead] = useState<ReadState>({ state: 'loading' });
  const [chart, setChart] = useState<ChartState>({ state: 'loading' });
  const [fields, setFields] = useState<Fields | null>(null);
  // The entry being fixed (a new row replaces it), or null for a new entry. `fields` non-null is "the form is open".
  const [fixing, setFixing] = useState<Entry | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [savedLine, setSavedLine] = useState('');
  // The entry being fixed was changed again and can no longer be found to correct (a 409 whose re-read shows nothing that replaced it directly).
  const [staleFix, setStaleFix] = useState(false);
  // The dose AMOUNTS (N2-11a, S3b): their own route and read, keyed by entry. Never shown in part: a failed read says so and offers no amount form over unseen doses.
  // Counts every finished read of the doses (landed or failed): the dose form waits for the winner after a 409 only until the re-read it asked for has finished (#2893 nit).
  const [doseReadTick, setDoseReadTick] = useState(0);
  const [doses, setDoses] = useState<{ readonly state: 'loading' } | { readonly state: 'failed' } | { readonly state: 'ready'; readonly byUse: ReadonlyMap<string, Dose> }>({ state: 'loading' });
  const newestDoses = useRef(0);
  const newest = useRef(0);
  const newestChart = useRef(0);
  const loadedOnce = useRef(false);
  const inFlight = useRef(false);
  // A refused save (409: the entry was corrected since this screen read it) re-reads, and the next read re-points the form at the entry that replaced it, typing kept.
  const conflictOn = useRef<string | null>(null);
  // After a 409 the entry that REPLACED the one being fixed is shown before the next Save and Save waits until it is (App Overwatch 2026-12-19).
  const [winnerEntry, setWinnerEntry] = useState<Entry | null>(null);
  const [awaitingWinner, setAwaitingWinner] = useState(false);
  const idPrefix = useId();

  const readAgain = useCallback(async (signal: AbortSignal) => {
    const mine = ++newest.current;
    const fail = () => {
      if (signal.aborted || mine !== newest.current) return;
      if (!loadedOnce.current) setRead({ state: 'failed' });
      // The re-read after a refused save failed: do not hold Save forever (the refusal's words stay on screen).
      if (conflictOn.current !== null) setAwaitingWinner(false);
    };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/supplements`, { method: 'GET', credentials: 'include', signal });
      if (signal.aborted || mine !== newest.current) return;
      if (!response?.ok) return fail();
      const payload = (await response.json()) as { entries?: unknown; more?: unknown };
      if (signal.aborted || mine !== newest.current) return;
      if (!Array.isArray(payload?.entries)) return fail();
      const entries = payload.entries.map(asEntry);
      if (entries.some((entry) => entry === null)) return fail();
      loadedOnce.current = true;
      setRead({ state: 'ready', entries: entries as Entry[], more: payload.more === true });
      if (conflictOn.current !== null) {
        const fixingId = conflictOn.current;
        const successor = (entries as Entry[]).find((entry) => entry.supersedes_use_id === fixingId) ?? null;
        conflictOn.current = null;
        if (successor) {
          setFixing(successor);
          setWinnerEntry(successor);
        } else if (!(entries as Entry[]).some((entry) => entry.use_id === fixingId)) setStaleFix(true);
        setAwaitingWinner(false);
      }
    } catch {
      fail();
    }
  }, []);
  const readNow = useRereadOnReturn(readAgain);

  const readChart = useCallback(async (signal: AbortSignal) => {
    const mine = ++newestChart.current;
    const fail = () => {
      if (!signal.aborted && mine === newestChart.current) setChart({ state: 'unavailable' });
    };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/nutrition-information`, { method: 'GET', credentials: 'include', signal });
      if (signal.aborted || mine !== newestChart.current) return;
      if (!response?.ok) return fail();
      const rows = asChartRows(await response.json());
      if (signal.aborted || mine !== newestChart.current) return;
      if (!rows) return fail();
      setChart({ state: 'ready', rows });
    } catch {
      fail();
    }
  }, []);
  useRereadOnReturn(readChart);

  const readDoses = useCallback(async (signal: AbortSignal) => {
    const mine = ++newestDoses.current;
    const fail = () => {
      if (signal.aborted || mine !== newestDoses.current) return;
      setDoses((shown) => (shown.state === 'ready' ? shown : { state: 'failed' }));
      setDoseReadTick((n) => n + 1);
    };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/supplement-doses`, { method: 'GET', credentials: 'include', signal });
      if (signal.aborted || mine !== newestDoses.current) return;
      if (!response?.ok) return fail();
      const payload = (await response.json()) as { doses?: unknown };
      if (signal.aborted || mine !== newestDoses.current) return;
      if (!Array.isArray(payload?.doses)) return fail();
      const parsed = payload.doses.map(asDose);
      if (parsed.some((dose) => dose === null)) return fail();
      setDoses({ state: 'ready', byUse: new Map((parsed as Dose[]).map((dose) => [dose.use_id, dose])) });
      setDoseReadTick((n) => n + 1);
    } catch {
      fail();
    }
  }, []);
  const readDosesNow = useRereadOnReturn(readDoses);

  if (read.state === 'loading') return <p className="t-data" role="status">{SUPPLEMENTS_LOADING_LINE}</p>;
  if (read.state === 'failed') {
    return (
      <div className={PANEL_CLASS}>
        <h4 className="t-label">{SUPPLEMENTS_HEADING}</h4>
        <p className="t-data" role="status">{SUPPLEMENTS_LOAD_FAILED_LINE}</p>
        <button type="button" className="btn btn--kiosk" aria-label={`${TRY_AGAIN_LABEL}: ${SUPPLEMENTS_HEADING}`} onClick={() => { setRead({ state: 'loading' }); readNow(); }}>
          {TRY_AGAIN_LABEL}
        </button>
      </div>
    );
  }

  const today = gymDayIso(new Date()) ?? '';
  const rows = chart.state === 'ready' ? offered(chart.rows) : [];
  const pickedRow = fields && fields.pick !== '' && chart.state === 'ready' ? chart.rows.find((row) => row.supplement === fields.pick) ?? null : null;

  const openAdd = () => {
    conflictOn.current = null;
    setWinnerEntry(null);
    setAwaitingWinner(false);
    setStaleFix(false);
    setFixing(null);
    setFields({ pick: '', product: '', dose: '', timing: '', batch: '', startedOn: today, endedOn: '', note: '' });
    setSaveError('');
    setSavedLine('');
  };
  const openFix = (entry: Entry) => {
    conflictOn.current = null;
    setWinnerEntry(null);
    setAwaitingWinner(false);
    setStaleFix(false);
    setFixing(entry);
    setFields(fieldsOf(entry));
    setSaveError('');
    setSavedLine('');
  };
  const closeForm = () => {
    conflictOn.current = null;
    setWinnerEntry(null);
    setAwaitingWinner(false);
    setStaleFix(false);
    setFixing(null);
    setFields(null);
    setSaveError('');
  };
  const set = (patch: Partial<Fields>) => setFields((shown) => (shown ? { ...shown, ...patch } : shown));

  const choosePick = (name: string) => {
    if (name === '') return set({ pick: '' });
    // Choosing a row fills Product with its name; the Dose box is never touched.
    set({ pick: name, product: name });
  };
  const editProduct = (value: string) => {
    // Editing Product after a pick clears the pick (and so the dose information beside Dose), never what was typed in Dose.
    set({ product: value, pick: fields && value !== fields.pick ? '' : fields?.pick ?? '' });
  };

  const save = async () => {
    if (!fields || inFlight.current || staleFix || awaitingWinner) return;
    inFlight.current = true;
    setSaving(true);
    setSaveError('');
    setSavedLine('');
    const body: Record<string, string> = { product: fields.product.trim() };
    if (fields.batch.trim() !== '') body.batch_number = fields.batch.trim();
    if (fields.dose.trim() !== '') body.dose_text = fields.dose.trim();
    if (fields.note.trim() !== '') body.note = fields.note.trim();
    if (fields.timing !== '') body.timing = fields.timing;
    if (fields.pick !== '') body.long_road_pick = fields.pick;
    if (fields.startedOn !== '') body.started_on = fields.startedOn;
    if (fields.endedOn !== '') body.ended_on = fields.endedOn;
    if (fixing) body.corrects_use_id = fixing.use_id;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/supplements`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => null)) as { entry?: unknown; error?: unknown } | null;
      const saved = response.ok ? asEntry(payload?.entry) : null;
      if (saved) {
        newest.current += 1;
        setRead((shown) => {
          if (shown.state !== 'ready') return shown;
          const replaced = fixing ? shown.entries.map((entry) => (entry.use_id === fixing.use_id ? saved : entry)) : null;
          return { ...shown, entries: replaced ?? [saved, ...shown.entries] };
        });
        setFixing(null);
        setFields(null);
        setWinnerEntry(null);
        setSavedLine(SAVED_LINE);
        // A dose typed for the older version of an entry follows it to the corrected one: read the doses again.
        if (fixing) readDosesNow();
      } else if (response.ok) {
        // Saved, but the answer cannot be read here: say saved and read again, never "couldn't save" (a retry would write a second entry).
        setFixing(null);
        setFields(null);
        setWinnerEntry(null);
        setSavedLine(SAVED_LINE);
        readNow();
      } else {
        setSaveError(typeof payload?.error === 'string' && payload.error !== '' ? payload.error : SAVE_FAILED_LINE);
        if (response.status === 409 && fixing) {
          conflictOn.current = fixing.use_id;
          setWinnerEntry(null);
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

  const form = fields ? (
    <div className="space-y-[var(--s4)]" data-testid="supplement-form">
      {/* An always-mounted live region: some screen readers announce a role="status" container only when its content changes after it is mounted. */}
      <div role="status" data-testid="winning-entry-region">
        {winnerEntry ? (
          <div className="space-y-[var(--s2)]" data-testid="winning-entry">
            <p className="t-label">{WINNER_LEAD}</p>
            {winnerEntry.written_by === 'staff' ? (
              <p className="t-label" data-testid="corrected-by-coach">{correctedByCoachLine(dateLine(gymDayIso(new Date(winnerEntry.written_at)) ?? ''))}</p>
            ) : null}
            <Words words={winnerEntry} chart={chart} />
            <p className="t-data">{WINNER_REPLACE_LINE}</p>
          </div>
        ) : null}
      </div>
      {chart.state === 'ready' && rows.length > 0 ? (
        <div className="space-y-[var(--s2)]">
          <label className="t-label block" htmlFor={`${idPrefix}-pick`}>{PICK_LABEL}</label>
          <select id={`${idPrefix}-pick`} value={fields.pick} onChange={(event) => choosePick(event.target.value)} className="input input--kiosk">
            <option value="" />
            {rows.map((row) => <option key={row.supplement} value={row.supplement}>{row.supplement}</option>)}
          </select>
        </div>
      ) : chart.state === 'unavailable' ? (
        <p className="t-data" data-testid="chart-unavailable">{CHART_UNAVAILABLE_LINE}</p>
      ) : null}
      <div className="space-y-[var(--s2)]">
        <label className="t-label block" htmlFor={`${idPrefix}-product`}>{PRODUCT_LABEL}</label>
        <input id={`${idPrefix}-product`} value={fields.product} onChange={(event) => editProduct(event.target.value)} maxLength={SUPPLEMENT_PRODUCT_MAX} className="input input--kiosk" />
      </div>
      <div className="space-y-[var(--s2)]">
        <label className="t-label block" htmlFor={`${idPrefix}-dose`}>{DOSE_LABEL}</label>
        <input id={`${idPrefix}-dose`} value={fields.dose} onChange={(event) => set({ dose: event.target.value })} maxLength={SUPPLEMENT_DOSE_TEXT_MAX} className="input input--kiosk" />
        {pickedRow ? (
          <div className="space-y-[var(--s2)]" data-testid="long-road-dose">
            <p className="t-data">{LONG_ROAD_DOSE_LINE}: {pickedRow.dosing}</p>
            {/* Never cut: a dose text longer than the Dose box holds is not offered for copying (a half-sentence would be saved as the athlete's dose). The text above is still shown whole. */}
            {pickedRow.dosing.length <= SUPPLEMENT_DOSE_TEXT_MAX ? (
              <button type="button" className="btn btn--kiosk btn--ghost" onClick={() => set({ dose: pickedRow.dosing })}>{USE_THIS_DOSE_LABEL}</button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="space-y-[var(--s2)]">
        <label className="t-label block" htmlFor={`${idPrefix}-when`}>{WHEN_LABEL}</label>
        <select id={`${idPrefix}-when`} value={fields.timing} onChange={(event) => set({ timing: event.target.value as Fields['timing'] })} className="input input--kiosk">
          <option value="">{NOT_REPORTED}</option>
          {SUPPLEMENT_TIMINGS.map((timing) => <option key={timing} value={timing}>{TIMING_LABELS[timing]}</option>)}
        </select>
      </div>
      <div className="space-y-[var(--s2)]">
        <label className="t-label block" htmlFor={`${idPrefix}-batch`}>{BATCH_LABEL}</label>
        <input id={`${idPrefix}-batch`} value={fields.batch} onChange={(event) => set({ batch: event.target.value })} maxLength={SUPPLEMENT_BATCH_MAX} className="input input--kiosk" />
      </div>
      <div className="space-y-[var(--s2)]">
        <label className="t-label block" htmlFor={`${idPrefix}-started`}>{STARTED_LABEL}</label>
        <input id={`${idPrefix}-started`} type="date" value={fields.startedOn} onChange={(event) => set({ startedOn: event.target.value })} className="input input--kiosk" />
      </div>
      <div className="space-y-[var(--s2)]">
        <label className="t-label block" htmlFor={`${idPrefix}-ended`}>{ENDED_LABEL}</label>
        <input id={`${idPrefix}-ended`} type="date" value={fields.endedOn} onChange={(event) => set({ endedOn: event.target.value })} className="input input--kiosk" />
      </div>
      <div className="space-y-[var(--s2)]">
        <label className="t-label block" htmlFor={`${idPrefix}-note`}>{SUPPLEMENT_NOTE_LABEL}</label>
        <textarea id={`${idPrefix}-note`} value={fields.note} onChange={(event) => set({ note: event.target.value })} maxLength={SUPPLEMENT_NOTE_MAX} rows={2} className="input input--kiosk" />
      </div>
      <div className="flex gap-[var(--s3)]">
        <button type="button" onClick={() => void save()} disabled={saving || staleFix || awaitingWinner} className="btn btn--kiosk disabled:opacity-50 disabled:grayscale">
          {saving ? SAVING_LABEL : SAVE_LABEL}
        </button>
        <button type="button" onClick={closeForm} disabled={saving} className="btn btn--kiosk btn--ghost disabled:opacity-50">{CANCEL_LABEL}</button>
      </div>
    </div>
  ) : null;

  return (
    <div className="space-y-[var(--s4)]" data-testid="supplements-part">
      <h4 className="t-label">{SUPPLEMENTS_HEADING}</h4>
      {/* The same "who can see this" line as the food log, once above this part, for an athlete not known to be an adult (App Overwatch 2026-12-19: NUTRI1_PLAN's role table gives a
          linked parent read access to a youth's entries, supplements included). The parent route (PR 10) is not built yet, so today it names more readers than can see: the safe side. */}
      {!isAdult && isAdultKnown ? <p className="t-data" data-seen-by-line="supplements">{RECOVERY_SEEN_BY_CARD_LINE}</p> : null}
      {/* The coach-set supervision words, for an athlete not known to be an adult only (NUTRI2 2.5: the minor's area), from the athlete's own plan read; verbatim. Failed = said in words, never silence. */}
      {!isAdult && isAdultKnown && ownPlan && ownPlan.state === 'ready' ? (
        <p className="t-data whitespace-pre-wrap" data-testid="supervision-line">
          {ownPlan.plan.supervision ? `${SUPERVISION_LEAD} ${ownPlan.plan.supervision.text}` : NO_SUPERVISION_SET_LINE}
        </p>
      ) : null}
      {!isAdult && isAdultKnown && ownPlan && ownPlan.state === 'failed' ? <p className="t-data" role="status" data-testid="supervision-line">{SUPERVISION_UNAVAILABLE_LINE}</p> : null}
      {savedLine !== '' && <p className="t-data" role="status">{savedLine}</p>}
      {/* At the part's level, not inside the form: a refusal's words must stay readable when a re-read changes what shows. */}
      {saveError !== '' && <p className="t-data" role="alert">{saveError}</p>}
      {staleFix ? <p className="t-data" role="alert" data-testid="entry-changed-again">{ENTRY_CHANGED_AGAIN_LINE}</p> : null}
      {doses.state === 'failed' ? <p className="t-data" role="status" data-testid="doses-failed">{DOSES_LOAD_FAILED_LINE}</p> : null}
      {read.entries.length === 0 && !form ? <p className="t-data">{NO_SUPPLEMENTS_LINE}</p> : null}
      {read.entries.length > 0 ? (
        <ul className="space-y-[var(--s4)]">
          {read.entries.map((entry) => (
            fields && fixing?.use_id === entry.use_id
              ? <li key={entry.use_id}>{form}</li>
              : (
                <SavedEntry
                  key={entry.use_id}
                  entry={entry}
                  chart={chart}
                  onFix={() => openFix(entry)}
                  doseControl={doses.state === 'ready' ? (
                    <AthleteDoseAmount
                      useId={entry.use_id}
                      longRoadPick={entry.long_road_pick}
                      isAdult={isAdult}
                      dose={doses.byUse.get(entry.use_id) ?? null}
                      readTick={doseReadTick}
                      onSaved={(saved) => {
                        setSaveError('');
                        setDoses((shown) => (shown.state === 'ready' ? { state: 'ready', byUse: new Map(shown.byUse).set(saved.use_id, saved) } : shown));
                      }}
                      onRefused={(words, conflict) => {
                        // The server's words at the part's level (the entry may be replaced by the re-read); a 409, or a saved-but-unreadable answer, reads both lists again.
                        setSaveError(words);
                        if (conflict) { readNow(); readDosesNow(); }
                      }}
                    />
                  ) : null}
                />
              )
          ))}
        </ul>
      ) : null}
      {/* The form shows here for a NEW entry, and also when the entry being fixed is no longer in the list (it changed again): the typing stays on screen with its Cancel. */}
      {fields && (!fixing || !read.entries.some((entry) => entry.use_id === fixing.use_id)) ? form : null}
      {!fields ? <button type="button" className="btn btn--kiosk" onClick={openAdd}>{ADD_LABEL}</button> : null}
    </div>
  );
}
