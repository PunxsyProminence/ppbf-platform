'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { gymDayIso } from '@/src/lib/gymTime';
import {
  CHANGE_DOSE_RANGE_LABEL,
  CLEAR_DOSE_RANGE_LABEL,
  CONFIRM_CLEAR_DOSE_RANGE_LABEL,
  DOSE_RANGE_ADULT_REFERENCE_LINE,
  DOSE_RANGE_CANCEL_LABEL,
  DOSE_RANGE_CLEARED_WORD,
  DOSE_RANGE_HEADING,
  DOSE_RANGE_HIDE_HISTORY_LABEL,
  DOSE_RANGE_HIGH_LABEL,
  DOSE_RANGE_HISTORY_LABEL,
  DOSE_RANGE_LOW_LABEL,
  DOSE_RANGE_NAMES_UNAVAILABLE,
  DOSE_RANGE_NO_ACCESS,
  DOSE_RANGE_PER_LABEL,
  DOSE_RANGE_PER_WORDS,
  DOSE_RANGE_PICK_LABEL,
  DOSE_RANGE_PICK_PLACEHOLDER,
  DOSE_RANGE_READ_FAILED,
  DOSE_RANGE_REASON_LABEL,
  DOSE_RANGE_SAVED_LINE,
  DOSE_RANGE_SAVE_FAILED_LINE,
  DOSE_RANGE_SAVING_LABEL,
  DOSE_RANGE_UNIT_LABEL,
  DOSE_RANGE_UNIT_WORDS,
  NO_DOSE_RANGES,
  SAVE_DOSE_RANGE_LABEL,
  SET_DOSE_RANGE_LABEL,
  coachDoseRangesTitle,
  doseRangeAisAdultLine,
  doseRangeAisYouthLine,
  doseRangeChangedByLine,
  doseRangeExistingLine,
  doseRangeReasonLine,
  doseRangeSetByLine,
  doseRangeWords,
} from '@/src/shared/coachDoseRangeLines';
import { typedNumberOrText } from '@/src/shared/typedNumber';

// The coach's "Dose ranges" section for the selected athlete (NUTRI-2 N2-11a, lane S4c; docs/current/NUTRI2_PLAN.md 2.5), over the LIVE route /api/pilot/coach/athlete-dose-ranges (GET ?athlete_id, POST one range per
// supplement). COACH-SET DATA ONLY: nothing is suggested, prefilled from the Long Road, capped or compared; the Long Road row's own dosing is SHOWN beside the form as the adult reference, for every athlete alike. The
// supplement is chosen from the Long Road list (never typed: no free text, so a pick always names a row); when that list cannot be read the setter is hidden. The route lets only a coach save: the form is shown to
// everyone who can read and the SERVER's refusal words are shown verbatim with the typing kept. A save re-reads the athlete's ranges just before the POST: if the range in force for that supplement is not the one the
// form was filled from, nothing is sent, "Changed by <name> on <date>: <value>" is shown, the typing is kept, and the next Save goes through. A range is CLEARED only through "Clear range" with a reason.

interface RangeRow {
  range_id: string;
  long_road_pick: string;
  range_low: number | null;
  range_high: number | null;
  unit: string | null;
  per: string | null;
  reason: string;
  set_by_name: string | null;
  set_at: string;
}
interface Reading { ranges: RangeRow[]; history: RangeRow[]; units: string[]; pers: string[] }
type ReadResult = { kind: 'ok'; reading: Reading } | { kind: 'no_access' } | { kind: 'failed' };
interface ChartRow { supplement: string; dosing: string }
type Chart = { state: 'loading' } | { state: 'unavailable' } | { state: 'ready'; rows: ChartRow[] };

const DASH = '—';
const PICK_MAX = 120;
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const numOrNull = (value: unknown): value is number | null => value === null || (typeof value === 'number' && Number.isFinite(value));
const textOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string';
const norm = (text: string): string => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const WHEN = (time: string): string => formatCalendarDay(gymDayIso(new Date(time)));
const ROW = 'rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] space-y-[var(--s2)]';

function rangeRow(raw: unknown): RangeRow | null {
  if (!isRecord(raw) || typeof raw.range_id !== 'string' || typeof raw.long_road_pick !== 'string' || !numOrNull(raw.range_low) || !numOrNull(raw.range_high)) return null;
  if (!textOrNull(raw.unit) || !textOrNull(raw.per) || typeof raw.reason !== 'string' || !(raw.set_by_name === null || typeof raw.set_by_name === 'string') || typeof raw.set_at !== 'string' || Number.isNaN(Date.parse(raw.set_at))) return null;
  return { range_id: raw.range_id, long_road_pick: raw.long_road_pick, range_low: raw.range_low, range_high: raw.range_high, unit: raw.unit, per: raw.per, reason: raw.reason, set_by_name: raw.set_by_name, set_at: raw.set_at };
}
function rows(raw: unknown): RangeRow[] | null {
  if (!Array.isArray(raw)) return null;
  const out: RangeRow[] = [];
  for (const item of raw) {
    const row = rangeRow(item);
    if (!row) return null;
    out.push(row);
  }
  return out;
}
const words = (row: RangeRow): string => (row.range_low !== null && row.range_high !== null && row.unit !== null && row.per !== null ? doseRangeWords(row.range_low, row.range_high, row.unit, row.per) : DOSE_RANGE_CLEARED_WORD);

async function readRanges(athleteId: string, signal?: AbortSignal): Promise<ReadResult> {
  try {
    const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-dose-ranges?athlete_id=${encodeURIComponent(athleteId)}`, { method: 'GET', credentials: 'include', signal });
    if (response.status === 403) return { kind: 'no_access' };
    if (!response.ok) return { kind: 'failed' };
    const payload: unknown = await response.json();
    if (!isRecord(payload)) return { kind: 'failed' };
    const ranges = rows(payload.ranges);
    const history = rows(payload.history);
    const units = Array.isArray(payload.units) && payload.units.every((unit) => typeof unit === 'string') ? (payload.units as string[]) : null;
    const pers = Array.isArray(payload.pers) && payload.pers.every((per) => typeof per === 'string') ? (payload.pers as string[]) : null;
    return ranges && history && units && pers ? { kind: 'ok', reading: { ranges, history, units, pers } } : { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  }
}

/** The Long Road rows that have a dose and a name a range can hold (the same rows the athlete's list offers). Null when the table cannot be read. */
async function readChart(signal?: AbortSignal): Promise<ChartRow[] | null> {
  try {
    const response = await fetch(`${apiBase()}/api/pilot/nutrition-information`, { method: 'GET', credentials: 'include', signal });
    if (!response.ok) return null;
    const table = ((await response.json()) as { supplement_table?: { available?: unknown; rows?: unknown } } | null)?.supplement_table;
    if (!table || table.available !== true || !Array.isArray(table.rows)) return null;
    const out: ChartRow[] = [];
    for (const item of table.rows) {
      if (!isRecord(item) || typeof item.supplement !== 'string' || typeof item.dosing !== 'string') return null;
      out.push({ supplement: item.supplement, dosing: item.dosing });
    }
    return out.filter((row) => row.dosing.trim() !== '' && row.dosing.trim() !== DASH && row.supplement.length <= PICK_MAX);
  } catch {
    return null;
  }
}

/** The newest row written for one supplement (history is newest first and keeps the cleared ones; the in-force list covers anything older than the history window). */
function newestFor(reading: Reading, pick: string): RangeRow | null {
  const key = norm(pick);
  return reading.history.find((row) => norm(row.long_road_pick) === key) ?? reading.ranges.find((row) => norm(row.long_road_pick) === key) ?? null;
}

type Editing = null | { mode: 'set' } | { mode: 'change' | 'clear'; row: RangeRow };

function Editor({ editing, reading, chart, athleteId, onDone, onCancel }: { editing: NonNullable<Editing>; reading: Reading; chart: Chart; athleteId: string; onDone: () => void; onCancel: () => void }) {
  const id = useId();
  const fixed = editing.mode === 'set' ? null : editing.row;
  const [pick, setPick] = useState(fixed ? fixed.long_road_pick : '');
  const [low, setLow] = useState(editing.mode === 'change' && fixed?.range_low != null ? String(fixed.range_low) : '');
  const [high, setHigh] = useState(editing.mode === 'change' && fixed?.range_high != null ? String(fixed.range_high) : '');
  const [unit, setUnit] = useState(editing.mode === 'change' && fixed?.unit ? fixed.unit : '');
  const [per, setPer] = useState(editing.mode === 'change' && fixed?.per ? fixed.per : '');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [changed, setChanged] = useState('');
  const inFlight = useRef(false);
  const seen = useRef<string | null | undefined>(undefined);
  const clearing = editing.mode === 'clear';
  const chartRow = chart.state === 'ready' && pick !== '' ? chart.rows.find((row) => norm(row.supplement) === norm(pick)) ?? null : null;
  const caffeine = norm(pick).includes('caffeine');
  // Picking a supplement that already has a range in force: say so (Save would replace it; the form is not filled from it).
  const existingForPick = pick !== '' ? reading.ranges.find((candidate) => norm(candidate.long_road_pick) === norm(pick)) ?? null : null;
  const canSave = pick !== '' && reason.trim() !== '' && (clearing || (low.trim() !== '' && high.trim() !== '' && unit !== '' && per !== ''));

  const save = async () => {
    if (inFlight.current || !canSave) return;
    inFlight.current = true;
    setSaving(true);
    setError('');
    setChanged('');
    try {
      const loadedId = newestFor(reading, pick)?.range_id ?? null;
      const fresh = await readRanges(athleteId);
      if (fresh.kind !== 'ok') {
        setError(DOSE_RANGE_SAVE_FAILED_LINE);
        return;
      }
      const now = newestFor(fresh.reading, pick);
      if ((now?.range_id ?? null) !== loadedId && (now?.range_id ?? null) !== seen.current) {
        seen.current = now?.range_id ?? null;
        setChanged(doseRangeChangedByLine(now?.set_by_name ?? null, now ? WHEN(now.set_at) : '', now ? words(now) : DOSE_RANGE_CLEARED_WORD));
        return;
      }
      const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-dose-ranges`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          athlete_id: athleteId,
          long_road_pick: pick,
          range_low: clearing ? null : typedNumberOrText(low),
          range_high: clearing ? null : typedNumberOrText(high),
          unit: clearing ? null : unit,
          per: clearing ? null : per,
          reason: reason.trim(),
        }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
      if (response.ok) {
        onDone();
        return;
      }
      setError(typeof payload?.error === 'string' && payload.error !== '' ? payload.error : DOSE_RANGE_SAVE_FAILED_LINE);
    } catch {
      setError(DOSE_RANGE_SAVE_FAILED_LINE);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="space-y-[var(--s2)]" data-testid="coach-dose-range-form">
      {fixed ? <p className="t-label">{fixed.long_road_pick}</p> : (
        <div className="space-y-[var(--s1)]">
          <label className="t-label block" htmlFor={`${id}-pick`}>{DOSE_RANGE_PICK_LABEL}</label>
          <select id={`${id}-pick`} className="input" value={pick} onChange={(event) => setPick(event.target.value)}>
            <option value="">{DOSE_RANGE_PICK_PLACEHOLDER}</option>
            {chart.state === 'ready' ? chart.rows.map((row) => <option key={row.supplement} value={row.supplement}>{row.supplement}</option>) : null}
          </select>
        </div>
      )}
      {editing.mode === 'set' && existingForPick ? <p className="t-body" data-testid="coach-dose-range-existing">{doseRangeExistingLine(words(existingForPick))}</p> : null}
      {chartRow ? (
        <div className="space-y-[var(--s1)]" data-testid="coach-dose-range-reference">
          <p className="t-label">{DOSE_RANGE_ADULT_REFERENCE_LINE}</p>
          <p className="t-data">{chartRow.dosing}</p>
          {caffeine && doseRangeAisAdultLine() ? <p className="t-muted">{doseRangeAisAdultLine()}</p> : null}
          {caffeine && doseRangeAisYouthLine() ? <p className="t-muted">{doseRangeAisYouthLine()}</p> : null}
        </div>
      ) : null}
      {clearing ? null : (
        <>
          <div className="space-y-[var(--s1)]">
            <label className="t-label block" htmlFor={`${id}-low`}>{DOSE_RANGE_LOW_LABEL}</label>
            <input id={`${id}-low`} inputMode="decimal" className="input" value={low} onChange={(event) => setLow(event.target.value)} />
          </div>
          <div className="space-y-[var(--s1)]">
            <label className="t-label block" htmlFor={`${id}-high`}>{DOSE_RANGE_HIGH_LABEL}</label>
            <input id={`${id}-high`} inputMode="decimal" className="input" value={high} onChange={(event) => setHigh(event.target.value)} />
          </div>
          <div className="space-y-[var(--s1)]">
            <label className="t-label block" htmlFor={`${id}-unit`}>{DOSE_RANGE_UNIT_LABEL}</label>
            <select id={`${id}-unit`} className="input" value={unit} onChange={(event) => setUnit(event.target.value)}>
              <option value="" />
              {reading.units.map((value) => <option key={value} value={value}>{DOSE_RANGE_UNIT_WORDS[value] ?? value}</option>)}
            </select>
          </div>
          <div className="space-y-[var(--s1)]">
            <label className="t-label block" htmlFor={`${id}-per`}>{DOSE_RANGE_PER_LABEL}</label>
            <select id={`${id}-per`} className="input" value={per} onChange={(event) => setPer(event.target.value)}>
              <option value="" />
              {reading.pers.map((value) => <option key={value} value={value}>{DOSE_RANGE_PER_WORDS[value] ?? value}</option>)}
            </select>
          </div>
        </>
      )}
      <div className="space-y-[var(--s1)]">
        <label className="t-label block" htmlFor={`${id}-reason`}>{DOSE_RANGE_REASON_LABEL}</label>
        <textarea id={`${id}-reason`} rows={2} className="input" value={reason} onChange={(event) => setReason(event.target.value)} />
      </div>
      {changed !== '' ? <p className="t-body" role="alert" data-testid="coach-dose-range-changed">{changed}</p> : null}
      {error !== '' ? <p className="t-body" role="alert">{error}</p> : null}
      <div className="flex gap-[var(--s3)]">
        <button type="button" className="btn" disabled={saving || !canSave} onClick={() => void save()}>
          {saving ? DOSE_RANGE_SAVING_LABEL : clearing ? CONFIRM_CLEAR_DOSE_RANGE_LABEL : SAVE_DOSE_RANGE_LABEL}
        </button>
        <button type="button" className="btn btn--ghost" disabled={saving} onClick={onCancel}>{DOSE_RANGE_CANCEL_LABEL}</button>
      </div>
    </div>
  );
}

export default function CoachDoseRanges({ athleteId, athleteName }: { athleteId: string; athleteName: string }) {
  const [attempt, setAttempt] = useState(0);
  const key = `${athleteId}|${attempt}`;
  const [answer, setAnswer] = useState<{ key: string; result: ReadResult } | null>(null);
  const [chartAnswer, setChartAnswer] = useState<{ key: string; chart: Chart } | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [savedLine, setSavedLine] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const newest = useRef(0);
  const result: ReadResult | null = answer && answer.key === key ? answer.result : null;
  const chart: Chart = chartAnswer && chartAnswer.key === key ? chartAnswer.chart : { state: 'loading' };

  useEffect(() => {
    const controller = new AbortController();
    const mine = ++newest.current;
    void readRanges(athleteId, controller.signal).then((next) => { if (!controller.signal.aborted && mine === newest.current) setAnswer({ key, result: next }); });
    void readChart(controller.signal).then((rowsRead) => { if (!controller.signal.aborted) setChartAnswer({ key, chart: rowsRead ? { state: 'ready', rows: rowsRead } : { state: 'unavailable' } }); });
    return () => controller.abort();
  }, [athleteId, key]);

  // After a save: the confirmation lives here (the saved row's editor closes), and the ranges are read again quietly (a failed re-read keeps what is on screen).
  const done = useCallback(() => {
    setEditing(null);
    setSavedLine(DOSE_RANGE_SAVED_LINE);
    const mine = ++newest.current;
    void readRanges(athleteId).then((next) => { if (next.kind === 'ok' && mine === newest.current) setAnswer({ key, result: next }); });
  }, [athleteId, key]);

  const reading = result?.kind === 'ok' ? result.reading : null;
  return (
    <section onClickCapture={() => { if (savedLine !== '') setSavedLine(''); }} onInputCapture={() => { if (savedLine !== '') setSavedLine(''); }} aria-labelledby="coach-dose-ranges-heading" className="md:col-span-2 mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]" data-testid="coach-dose-ranges-section">
      <h3 id="coach-dose-ranges-heading" className="t-eyebrow">{coachDoseRangesTitle(athleteName)}</h3>
      {savedLine !== '' ? <p className="t-muted" role="status" data-testid="coach-dose-ranges-saved">{savedLine}</p> : null}
      {result === null ? <p className="t-muted">Loading the dose ranges...</p> : null}
      {result?.kind === 'no_access' ? <p className="t-body">{DOSE_RANGE_NO_ACCESS}</p> : null}
      {result?.kind === 'failed' ? (
        <div className="space-y-[var(--s2)]">
          <p className="t-body">{DOSE_RANGE_READ_FAILED}</p>
          <button type="button" className="btn btn--ghost" aria-label="Try loading the dose ranges again" onClick={() => { setAnswer(null); setAttempt((n) => n + 1); }}>Try again</button>
        </div>
      ) : null}
      {reading ? (
        <>
          <h4 className="t-label">{DOSE_RANGE_HEADING}</h4>
          {reading.ranges.length === 0 ? <p className="t-muted">{NO_DOSE_RANGES}</p> : null}
          <ul className="space-y-[var(--s3)]">
            {reading.ranges.map((row) => (
              <li key={row.range_id} className={ROW} data-testid="coach-dose-range-row">
                <p className="t-label">{row.long_road_pick}</p>
                <p className="t-body">{words(row)}</p>
                <p className="t-muted">{doseRangeSetByLine(row.set_by_name, WHEN(row.set_at))}</p>
                <p className="t-muted whitespace-pre-wrap">{doseRangeReasonLine(row.reason)}</p>
                {editing && editing.mode !== 'set' && editing.row.range_id === row.range_id ? (
                  <Editor key={`${editing.mode}-${row.range_id}`} editing={editing} reading={reading} chart={chart} athleteId={athleteId} onDone={done} onCancel={() => setEditing(null)} />
                ) : (
                  <div className="flex gap-[var(--s3)]">
                    <button type="button" className="btn btn--ghost" aria-label={`${CHANGE_DOSE_RANGE_LABEL}: ${row.long_road_pick}`} onClick={() => { setSavedLine(''); setEditing({ mode: 'change', row }); }}>{CHANGE_DOSE_RANGE_LABEL}</button>
                    <button type="button" className="btn btn--ghost" aria-label={`${CLEAR_DOSE_RANGE_LABEL}: ${row.long_road_pick}`} onClick={() => { setSavedLine(''); setEditing({ mode: 'clear', row }); }}>{CLEAR_DOSE_RANGE_LABEL}</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {editing?.mode === 'set' ? (
            <Editor key="set" editing={editing} reading={reading} chart={chart} athleteId={athleteId} onDone={done} onCancel={() => setEditing(null)} />
          ) : chart.state === 'ready' ? (
            <button type="button" className="btn btn--ghost" onClick={() => { setSavedLine(''); setEditing({ mode: 'set' }); }}>{SET_DOSE_RANGE_LABEL}</button>
          ) : chart.state === 'unavailable' ? <p className="t-body" data-testid="coach-dose-range-names-unavailable">{DOSE_RANGE_NAMES_UNAVAILABLE}</p> : null}
          <div className="space-y-[var(--s2)]">
            <button type="button" className="btn btn--ghost" aria-expanded={historyOpen} onClick={() => setHistoryOpen((shown) => !shown)}>{historyOpen ? DOSE_RANGE_HIDE_HISTORY_LABEL : DOSE_RANGE_HISTORY_LABEL}</button>
            {historyOpen ? (
              <ul className="space-y-[var(--s2)]" data-testid="coach-dose-ranges-history">
                {reading.history.map((row) => (
                  <li key={row.range_id} className={ROW}>
                    <p className="t-body">{row.long_road_pick}: {words(row)}</p>
                    <p className="t-muted">{doseRangeSetByLine(row.set_by_name, WHEN(row.set_at))}</p>
                    <p className="t-muted whitespace-pre-wrap">{doseRangeReasonLine(row.reason)}</p>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}
