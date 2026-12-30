'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { formatGymDateNumeric, gymDayIso } from '@/src/lib/gymTime';
import { typedNumberOrText } from '@/src/shared/typedNumber';
import {
  CLEAR_SLEEP_TARGET_LABEL,
  CLEAR_TARGET_LABEL,
  COACH_CANCEL_LABEL,
  COACH_CLEARED_WORD,
  COACH_ENDS_ON_LABEL,
  COACH_HIDE_HISTORY_LABEL,
  COACH_HISTORY_LABEL,
  COACH_MAX_HOURS_LABEL,
  COACH_NO_ACCESS,
  COACH_READ_FAILED,
  COACH_MAXIMUM_LABEL,
  COACH_MEAL_PLAN_HEADING,
  COACH_MIN_HOURS_LABEL,
  COACH_MINIMUM_LABEL,
  COACH_PLAN_TEXT_LABEL,
  COACH_REASON_LABEL,
  COACH_SAVE_FAILED_LINE,
  COACH_SAVED_LINE,
  COACH_SAVING_LABEL,
  COACH_SLEEP_HEADING,
  COACH_STARTS_ON_LABEL,
  COACH_TARGET_KIND_LABELS,
  COACH_TARGET_KINDS,
  COACH_TARGET_UNIT_WORDS,
  COACH_TARGETS_HEADING,
  COACH_WITHDRAWN_WORD,
  NO_MEAL_PLAN,
  NO_SLEEP_TARGET_COACH_LINE,
  NO_TARGET_SET,
  SAVE_MEAL_PLAN_LABEL,
  SAVE_SLEEP_TARGET_LABEL,
  SET_TARGET_LABEL,
  WITHDRAW_MEAL_PLAN_LABEL,
  changedByLine,
  citedRangeLine,
  coachRangeWords,
  coachTargetsTitle,
  endedOnLine,
  planDatesLine,
  reasonLine,
  setByLine,
  sleepBandWords,
  startsOnLine,
  type CoachTargetKind,
} from '@/src/shared/coachTargetLines';

// The coach's "Targets and meal plan" section for the selected athlete (NUTRI-2 N2-11a, lane S4b; docs/current/NUTRI2_PLAN.md 4.4), over the LIVE route /api/pilot/coach/athlete-nutrition-targets
// (GET ?athlete_id, POST set_target / set_meal_plan / set_sleep_target). COACH-SET DATA ONLY: this screen proposes no number, calculates nothing from body mass or weight class, compares nothing with what
// the athlete logged, and offers no equation helper (the method is always coach_entered; the helper is pending with the weight-cut plan work). Every save is its OWN request and a NEW row on the server (the
// old ones stay in the history); the server is the gate and its refusal words are shown verbatim with the typing kept; a number that is not a plain decimal goes to the server as typed so ITS words say so.
// A target is SET only with at least one number, and CLEARED only by the explicit "Clear target" with a reason, so a blank form can never clear a target by accident. The read shows who set each row and
// why, as the route returns it. A 403 keeps the siblings' sentence and shows no form; a failed read is never "no target set".

interface TargetRow { target_id: string; kind: CoachTargetKind; value_min: number | null; value_max: number | null; reason: string | null; set_by_name: string | null; set_at: string }
interface PlanRow { plan_id: string; plan_text: string | null; starts_on: string; ends_on: string | null; set_by_name: string | null; set_at: string }
interface SleepRow { target_id: string; min_hours: number | null; max_hours: number | null; reason: string | null; set_by_name: string | null; set_at: string }
interface Plan {
  /** Null when the answer does not say: then no age-based reference is shown. */
  isMinor: boolean | null;
  targets: Record<CoachTargetKind, TargetRow | null>;
  targetHistory: TargetRow[];
  mealPlan: PlanRow | null;
  mealEnded: boolean;
  mealNotStarted: boolean;
  planHistory: PlanRow[];
  sleep: SleepRow | null;
  sleepHistory: SleepRow[];
}
type Read = { status: 'loading' } | { status: 'no_access' } | { status: 'unavailable' } | { status: 'loaded'; plan: Plan };

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const isTime = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const numOrNull = (value: unknown): value is number | null => value === null || (typeof value === 'number' && Number.isFinite(value));
/** The setter's name as the route sends it: a string, or null when nobody could be named (any other type refuses the row). */
const isNameOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string';
const textOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string';
const isKind = (value: unknown): value is CoachTargetKind => typeof value === 'string' && (COACH_TARGET_KINDS as readonly string[]).includes(value);

function targetRow(raw: unknown): TargetRow | null {
  if (!isRecord(raw) || typeof raw.target_id !== 'string' || !isKind(raw.kind) || !numOrNull(raw.value_min) || !numOrNull(raw.value_max)) return null;
  if (!textOrNull(raw.reason) || !isNameOrNull(raw.set_by_name) || !isTime(raw.set_at)) return null;
  return { target_id: raw.target_id, kind: raw.kind, value_min: raw.value_min, value_max: raw.value_max, reason: raw.reason, set_by_name: raw.set_by_name, set_at: raw.set_at };
}
function planRow(raw: unknown): PlanRow | null {
  if (!isRecord(raw) || typeof raw.plan_id !== 'string' || !textOrNull(raw.plan_text) || !isDay(raw.starts_on) || !(raw.ends_on === null || isDay(raw.ends_on))) return null;
  if (!isNameOrNull(raw.set_by_name) || !isTime(raw.set_at)) return null;
  return { plan_id: raw.plan_id, plan_text: raw.plan_text, starts_on: raw.starts_on, ends_on: raw.ends_on, set_by_name: raw.set_by_name, set_at: raw.set_at };
}
function sleepRow(raw: unknown): SleepRow | null {
  if (!isRecord(raw) || typeof raw.target_id !== 'string' || !numOrNull(raw.min_hours) || !numOrNull(raw.max_hours) || !textOrNull(raw.reason)) return null;
  if (!isNameOrNull(raw.set_by_name) || !isTime(raw.set_at)) return null;
  return { target_id: raw.target_id, min_hours: raw.min_hours, max_hours: raw.max_hours, reason: raw.reason, set_by_name: raw.set_by_name, set_at: raw.set_at };
}
function listOf<T>(raw: unknown, parse: (value: unknown) => T | null): T[] | null {
  if (!Array.isArray(raw)) return null;
  const rows: T[] = [];
  for (const item of raw) {
    const row = parse(item);
    if (row === null) return null;
    rows.push(row);
  }
  return rows;
}

function parsePlan(payload: unknown): Plan | null {
  if (!isRecord(payload) || !isRecord(payload.targets)) return null;
  const targets = {} as Record<CoachTargetKind, TargetRow | null>;
  for (const kind of COACH_TARGET_KINDS) {
    const raw = payload.targets[kind];
    if (raw === null || raw === undefined) { targets[kind] = null; continue; }
    const row = targetRow(raw);
    if (!row || row.kind !== kind) return null;
    targets[kind] = row;
  }
  const targetHistory = listOf(payload.target_history, targetRow);
  const planHistory = listOf(payload.meal_plan_history, planRow);
  const sleepHistory = listOf(payload.sleep_target_history, sleepRow);
  if (!targetHistory || !planHistory || !sleepHistory) return null;
  const mealPlan = payload.meal_plan === null || payload.meal_plan === undefined ? null : planRow(payload.meal_plan);
  const sleep = payload.sleep_target === null || payload.sleep_target === undefined ? null : sleepRow(payload.sleep_target);
  if ((payload.meal_plan && !mealPlan) || (payload.sleep_target && !sleep)) return null;
  if (typeof payload.meal_plan_ended !== 'boolean' || typeof payload.meal_plan_not_started !== 'boolean') return null;
  return { isMinor: typeof payload.athlete_is_minor === 'boolean' ? payload.athlete_is_minor : null, targets, targetHistory, mealPlan, mealEnded: payload.meal_plan_ended, mealNotStarted: payload.meal_plan_not_started, planHistory, sleep, sleepHistory };
}

/** One plain read of the athlete's plan, for the check just before a save (null when it cannot be read). */
async function readPlanOnce(athleteId: string): Promise<Plan | null> {
  try {
    const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-nutrition-targets?athlete_id=${encodeURIComponent(athleteId)}`, { method: 'GET', credentials: 'include' });
    if (!response.ok) return null;
    return parsePlan(await response.json());
  } catch {
    return null;
  }
}

/** The read of one athlete's plan, tagged by athlete so another athlete reads as loading; `reload` re-reads quietly after a save. */
function usePlanRead(athleteId: string): { read: Read; reload: () => void; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const key = `${athleteId}|${attempt}`;
  const [answer, setAnswer] = useState<{ key: string; read: Read } | null>(null);
  const read: Read = answer && answer.key === key ? answer.read : { status: 'loading' };
  const newest = useRef(0);
  const load = useCallback(async (signal: AbortSignal, tag: string, quiet = false) => {
    const mine = ++newest.current;
    const set = (value: Read) => { if (!signal.aborted && mine === newest.current) setAnswer({ key: tag, read: value }); };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-nutrition-targets?athlete_id=${encodeURIComponent(athleteId)}`, { method: 'GET', credentials: 'include', signal });
      if (signal.aborted) return;
      if (response.status === 403) return set({ status: 'no_access' });
      if (!response.ok) throw new Error(`read failed: ${response.status}`);
      const plan = parsePlan(await response.json());
      if (!plan) throw new Error('response unreadable');
      set({ status: 'loaded', plan });
    } catch (error) {
      if (signal.aborted) return;
      console.error({ event: 'coach-targets-read-failed', error });
      // A quiet re-read after a save that FAILS keeps what is on screen (the save went through; the section does not flip to "could not be loaded").
      if (!quiet) set({ status: 'unavailable' });
    }
  }, [athleteId]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal, key);
    return () => controller.abort();
  }, [load, key]);
  const reload = useCallback(() => { void load(new AbortController().signal, key, true); }, [load, key]);
  return { read, reload, retry: () => setAttempt((n) => n + 1) };
}

/** The row in force for ONE part, as the form was filled from it and as a fresh read has it (App Overwatch 2026-12-19: no server change; re-read just before the POST). */
interface InForce { id: string | null; name: string | null; at: string; words: string }
type Guard = { loadedId: string | null; inForce: (plan: Plan) => InForce };

/** One write: its own POST, the server's own words on a refusal, one request per double tap. With a guard: the athlete's rows are read again just before the POST; if the row in force for this part is not the one
 * the form was filled from, NOTHING is sent: "Changed by <name> on <date>: <value>" is shown, the typing is kept, and the next Save (with that row still the one in force) goes through. A re-read that fails sends nothing. */
function useWrite(athleteId: string, onDone: () => void) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [changed, setChanged] = useState('');
  const inFlight = useRef(false);
  const seen = useRef<string | null | undefined>(undefined);
  const run = async (body: Record<string, unknown>, guard?: Guard): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setSaving(true);
    setError('');
    setChanged('');
    setSaved(false);
    try {
      if (guard) {
        const fresh = await readPlanOnce(athleteId);
        if (!fresh) {
          setError(COACH_SAVE_FAILED_LINE);
          return false;
        }
        const now = guard.inForce(fresh);
        if (now.id !== guard.loadedId && now.id !== seen.current) {
          seen.current = now.id;
          setChanged(changedByLine(now.name, WHEN(now.at), now.words));
          return false;
        }
      }
      const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-nutrition-targets`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, athlete_id: athleteId }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
      if (response.ok) {
        setSaved(true);
        onDone();
        return true;
      }
      setError(typeof payload?.error === 'string' && payload.error !== '' ? payload.error : COACH_SAVE_FAILED_LINE);
      return false;
    } catch {
      setError(COACH_SAVE_FAILED_LINE);
      return false;
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };
  return { saving, error, saved, changed, run, clear: () => { setError(''); setSaved(false); setChanged(''); seen.current = undefined; } };
}

/** As typed (one parse for every number box): a plain decimal, ".5" and "5." included, goes as a number, anything else as the text so the server's own words say so; blank is null. */
const typed = (text: string): number | string | null => (text.trim() === '' ? null : typedNumberOrText(text));

const WHEN = (time: string): string => formatGymDateNumeric(gymDayIso(new Date(time)) ?? '') ?? '';
const ROW = 'rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] space-y-[var(--s2)]';

function Provenance({ name, at, reason }: { name: string | null; at: string; reason: string | null }) {
  return (
    <>
      <p className="t-muted">{setByLine(name, WHEN(at))}</p>
      {reason ? <p className="t-muted whitespace-pre-wrap">{reasonLine(reason)}</p> : null}
    </>
  );
}

function Field({ id, label, value, onChange, type = 'text', inputMode }: { id: string; label: string; value: string; onChange: (value: string) => void; type?: string; inputMode?: 'decimal' }) {
  return (
    <div className="space-y-[var(--s1)]">
      <label className="t-label block" htmlFor={id}>{label}</label>
      <input id={id} type={type} inputMode={inputMode} value={value} onChange={(event) => onChange(event.target.value)} className="input" />
    </div>
  );
}

function ReasonField({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  return (
    <div className="space-y-[var(--s1)]">
      <label className="t-label block" htmlFor={id}>{COACH_REASON_LABEL}</label>
      <textarea id={id} value={value} onChange={(event) => onChange(event.target.value)} rows={2} className="input" />
    </div>
  );
}

function WriteNote({ w }: { w: { error: string; saved: boolean; changed: string } }) {
  return (
    <>
      {w.changed !== '' ? <p className="t-body" role="alert" data-testid="coach-changed">{w.changed}</p> : null}
      {w.error !== '' ? <p className="t-body" role="alert">{w.error}</p> : null}
      {w.saved ? <p className="t-muted" role="status">{COACH_SAVED_LINE}</p> : null}
    </>
  );
}

// When the row in force is NONE (another coach cleared the target, withdrew the plan or cleared the band) the server returns null for it, but the history already read carries who did it and when: the newest history row of the part.
const targetInForce = (fresh: Plan, kind: CoachTargetKind): InForce => {
  const row = fresh.targets[kind];
  if (!row) {
    const last = fresh.targetHistory.find((candidate) => candidate.kind === kind);
    return { id: null, name: last?.set_by_name ?? null, at: last?.set_at ?? '', words: last ? COACH_CLEARED_WORD : NO_TARGET_SET };
  }
  const range = coachRangeWords(row.value_min, row.value_max);
  return { id: row.target_id, name: row.set_by_name, at: row.set_at, words: range ? `${range} ${COACH_TARGET_UNIT_WORDS[kind]}` : COACH_CLEARED_WORD };
};
const mealInForce = (fresh: Plan): InForce => {
  const row = fresh.mealPlan;
  if (row) return { id: row.plan_id, name: row.set_by_name, at: row.set_at, words: row.plan_text ?? COACH_WITHDRAWN_WORD };
  const last = fresh.planHistory[0];
  return { id: null, name: last?.set_by_name ?? null, at: last?.set_at ?? '', words: last ? COACH_WITHDRAWN_WORD : NO_MEAL_PLAN };
};
const sleepInForce = (fresh: Plan): InForce => {
  const row = fresh.sleep;
  if (row) return { id: row.target_id, name: row.set_by_name, at: row.set_at, words: row.min_hours !== null && row.max_hours !== null ? sleepBandWords(row.min_hours, row.max_hours) : COACH_CLEARED_WORD };
  const last = fresh.sleepHistory[0];
  return { id: null, name: last?.set_by_name ?? null, at: last?.set_at ?? '', words: last ? COACH_CLEARED_WORD : NO_SLEEP_TARGET_COACH_LINE };
};

function TargetItem({ kind, row, isMinor, athleteId, onDone }: { kind: CoachTargetKind; row: TargetRow | null; isMinor: boolean | null; athleteId: string; onDone: () => void }) {
  const [mode, setMode] = useState<null | 'set' | 'clear'>(null);
  const [min, setMin] = useState('');
  const [max, setMax] = useState('');
  const [reason, setReason] = useState('');
  const w = useWrite(athleteId, () => { setMode(null); setReason(''); onDone(); });
  const id = useId();
  const open = (next: 'set' | 'clear') => {
    w.clear();
    setMin(row?.value_min == null ? '' : String(row.value_min));
    setMax(row?.value_max == null ? '' : String(row.value_max));
    setReason('');
    setMode(next);
  };
  const range = row ? coachRangeWords(row.value_min, row.value_max) : null;
  const cited = citedRangeLine(kind, isMinor);
  const canSave = reason.trim() !== '' && (mode === 'clear' || min.trim() !== '' || max.trim() !== '');
  return (
    <li className={ROW} data-testid={`coach-target-${kind}`}>
      <p className="t-label">{COACH_TARGET_KIND_LABELS[kind]}</p>
      {row && range ? (
        <>
          <p className="t-body" data-testid={`coach-target-range-${kind}`}>{range} {COACH_TARGET_UNIT_WORDS[kind]}</p>
          <Provenance name={row.set_by_name} at={row.set_at} reason={row.reason} />
        </>
      ) : <p className="t-muted">{NO_TARGET_SET}</p>}
      {cited ? <p className="t-muted" data-testid={`coach-target-cited-${kind}`}>{cited}</p> : null}
      {mode === null ? (
        <div className="flex gap-[var(--s3)]">
          <button type="button" className="btn btn--ghost" aria-label={`${SET_TARGET_LABEL}: ${COACH_TARGET_KIND_LABELS[kind]}`} onClick={() => open('set')}>{SET_TARGET_LABEL}</button>
          {row && range ? <button type="button" className="btn btn--ghost" aria-label={`${CLEAR_TARGET_LABEL}: ${COACH_TARGET_KIND_LABELS[kind]}`} onClick={() => open('clear')}>{CLEAR_TARGET_LABEL}</button> : null}
        </div>
      ) : (
        <div className="space-y-[var(--s2)]" data-testid={`coach-target-form-${kind}`}>
          <p className="t-label">{mode === 'set' ? SET_TARGET_LABEL : CLEAR_TARGET_LABEL}</p>
          {mode === 'set' ? (
            <>
              <Field id={`${id}-min`} label={COACH_MINIMUM_LABEL} value={min} onChange={setMin} inputMode="decimal" />
              <Field id={`${id}-max`} label={COACH_MAXIMUM_LABEL} value={max} onChange={setMax} inputMode="decimal" />
            </>
          ) : null}
          <ReasonField id={`${id}-reason`} value={reason} onChange={setReason} />
          <WriteNote w={w} />
          <div className="flex gap-[var(--s3)]">
            <button
              type="button"
              className="btn"
              disabled={w.saving || !canSave}
              onClick={() => void w.run({ action: 'set_target', kind, value_min: mode === 'clear' ? null : typed(min), value_max: mode === 'clear' ? null : typed(max), method: 'coach_entered', reason: reason.trim() }, { loadedId: row?.target_id ?? null, inForce: (fresh) => targetInForce(fresh, kind) })}
            >
              {w.saving ? COACH_SAVING_LABEL : mode === 'set' ? SET_TARGET_LABEL : CLEAR_TARGET_LABEL}
            </button>
            <button type="button" className="btn btn--ghost" disabled={w.saving} onClick={() => setMode(null)}>{COACH_CANCEL_LABEL}</button>
          </div>
        </div>
      )}
      {mode === null ? <WriteNote w={w} /> : null}
    </li>
  );
}

function MealPlanPart({ plan, athleteId, onDone }: { plan: Plan; athleteId: string; onDone: () => void }) {
  const current = plan.mealPlan;
  const [text, setText] = useState(current?.plan_text ?? '');
  const [startsOn, setStartsOn] = useState(current?.starts_on ?? gymDayIso(new Date()) ?? '');
  const [endsOn, setEndsOn] = useState(current?.ends_on ?? '');
  const w = useWrite(athleteId, onDone);
  const id = useId();
  const mealGuard: Guard = { loadedId: current?.plan_id ?? null, inForce: (fresh) => mealInForce(fresh) };
  return (
    <div className="space-y-[var(--s2)]" data-testid="coach-meal-plan">
      <h4 className="t-label">{COACH_MEAL_PLAN_HEADING}</h4>
      {current ? (
        <>
          <p className="t-body whitespace-pre-wrap" data-testid="coach-meal-plan-text">{current.plan_text}</p>
          <p className="t-muted">{planDatesLine(formatCalendarDay(current.starts_on), current.ends_on ? formatCalendarDay(current.ends_on) : null)}</p>
          {plan.mealEnded && current.ends_on ? <p className="t-muted" data-testid="coach-meal-plan-ended">{endedOnLine(formatCalendarDay(current.ends_on))}</p> : null}
          {plan.mealNotStarted ? <p className="t-muted" data-testid="coach-meal-plan-not-started">{startsOnLine(formatCalendarDay(current.starts_on))}</p> : null}
          <Provenance name={current.set_by_name} at={current.set_at} reason={null} />
        </>
      ) : <p className="t-muted">{NO_MEAL_PLAN}</p>}
      <div className="space-y-[var(--s1)]">
        <label className="t-label block" htmlFor={`${id}-text`}>{COACH_PLAN_TEXT_LABEL}</label>
        <textarea id={`${id}-text`} value={text} onChange={(event) => setText(event.target.value)} rows={5} className="input" />
      </div>
      <Field id={`${id}-starts`} label={COACH_STARTS_ON_LABEL} value={startsOn} onChange={setStartsOn} type="date" />
      <Field id={`${id}-ends`} label={COACH_ENDS_ON_LABEL} value={endsOn} onChange={setEndsOn} type="date" />
      <WriteNote w={w} />
      <div className="flex gap-[var(--s3)]">
        <button type="button" className="btn" disabled={w.saving || text.trim() === '' || startsOn === ''} onClick={() => void w.run({ action: 'set_meal_plan', plan_text: text.trim(), starts_on: startsOn, ends_on: endsOn === '' ? null : endsOn }, mealGuard)}>
          {w.saving ? COACH_SAVING_LABEL : SAVE_MEAL_PLAN_LABEL}
        </button>
        {current ? (
          <button type="button" className="btn btn--ghost" disabled={w.saving} onClick={() => void w.run({ action: 'set_meal_plan', plan_text: null, starts_on: current.starts_on, ends_on: null }, mealGuard)}>
            {WITHDRAW_MEAL_PLAN_LABEL}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function SleepPart({ plan, athleteId, onDone }: { plan: Plan; athleteId: string; onDone: () => void }) {
  const current = plan.sleep && plan.sleep.min_hours !== null && plan.sleep.max_hours !== null ? plan.sleep : null;
  const [min, setMin] = useState(current ? String(current.min_hours) : '');
  const [max, setMax] = useState(current ? String(current.max_hours) : '');
  const [reason, setReason] = useState('');
  const w = useWrite(athleteId, () => { setReason(''); onDone(); });
  const id = useId();
  const sleepGuard: Guard = { loadedId: plan.sleep?.target_id ?? null, inForce: (fresh) => sleepInForce(fresh) };
  return (
    <div className="space-y-[var(--s2)]" data-testid="coach-sleep">
      <h4 className="t-label">{COACH_SLEEP_HEADING}</h4>
      {current && current.min_hours !== null && current.max_hours !== null ? (
        <>
          <p className="t-body" data-testid="coach-sleep-band">{sleepBandWords(current.min_hours, current.max_hours)}</p>
          <Provenance name={current.set_by_name} at={current.set_at} reason={current.reason} />
        </>
      ) : <p className="t-muted">{NO_SLEEP_TARGET_COACH_LINE}</p>}
      <Field id={`${id}-min`} label={COACH_MIN_HOURS_LABEL} value={min} onChange={setMin} inputMode="decimal" />
      <Field id={`${id}-max`} label={COACH_MAX_HOURS_LABEL} value={max} onChange={setMax} inputMode="decimal" />
      <ReasonField id={`${id}-reason`} value={reason} onChange={setReason} />
      <WriteNote w={w} />
      <div className="flex gap-[var(--s3)]">
        <button type="button" className="btn" disabled={w.saving || reason.trim() === '' || min.trim() === '' || max.trim() === ''} onClick={() => void w.run({ action: 'set_sleep_target', min_hours: typed(min), max_hours: typed(max), reason: reason.trim() }, sleepGuard)}>
          {w.saving ? COACH_SAVING_LABEL : SAVE_SLEEP_TARGET_LABEL}
        </button>
        {current ? (
          <button type="button" className="btn btn--ghost" disabled={w.saving || reason.trim() === ''} onClick={() => void w.run({ action: 'set_sleep_target', min_hours: null, max_hours: null, reason: reason.trim() }, sleepGuard)}>
            {CLEAR_SLEEP_TARGET_LABEL}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function History({ plan }: { plan: Plan }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-[var(--s2)]">
      <button type="button" className="btn btn--ghost" aria-expanded={open} onClick={() => setOpen((shown) => !shown)}>{open ? COACH_HIDE_HISTORY_LABEL : COACH_HISTORY_LABEL}</button>
      {open ? (
        <div className="space-y-[var(--s3)]" data-testid="coach-targets-history">
          <ul className="space-y-[var(--s2)]">
            {plan.targetHistory.map((row) => {
              const range = coachRangeWords(row.value_min, row.value_max);
              return (
                <li key={row.target_id} className={ROW}>
                  <p className="t-body">{COACH_TARGET_KIND_LABELS[row.kind]}: {range ? `${range} ${COACH_TARGET_UNIT_WORDS[row.kind]}` : COACH_CLEARED_WORD}</p>
                  <Provenance name={row.set_by_name} at={row.set_at} reason={row.reason} />
                </li>
              );
            })}
            {plan.planHistory.map((row) => (
              <li key={row.plan_id} className={ROW}>
                <p className="t-body whitespace-pre-wrap">{COACH_MEAL_PLAN_HEADING}: {row.plan_text ?? COACH_WITHDRAWN_WORD}</p>
                <p className="t-muted">{planDatesLine(formatCalendarDay(row.starts_on), row.ends_on ? formatCalendarDay(row.ends_on) : null)}</p>
                <Provenance name={row.set_by_name} at={row.set_at} reason={null} />
              </li>
            ))}
            {plan.sleepHistory.map((row) => (
              <li key={row.target_id} className={ROW}>
                <p className="t-body">{COACH_SLEEP_HEADING}: {row.min_hours !== null && row.max_hours !== null ? sleepBandWords(row.min_hours, row.max_hours) : COACH_CLEARED_WORD}</p>
                <Provenance name={row.set_by_name} at={row.set_at} reason={row.reason} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export default function CoachNutritionTargets({ athleteId, athleteName }: { athleteId: string; athleteName: string }) {
  const { read, reload, retry } = usePlanRead(athleteId);
  // The confirmation lives at the SECTION's level: the saved row remounts its form under a new id after the re-read, which would drop a line kept inside the form.
  const [savedLine, setSavedLine] = useState('');
  const done = useCallback(() => { setSavedLine(COACH_SAVED_LINE); reload(); }, [reload]);
  return (
    <section data-kept="" onClickCapture={() => { if (savedLine !== '') setSavedLine(''); }} onInputCapture={() => { if (savedLine !== '') setSavedLine(''); }} aria-labelledby="coach-targets-heading" className="md:col-span-2 mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]" data-testid="coach-targets-section">
      <h3 id="coach-targets-heading" className="t-eyebrow">{coachTargetsTitle(athleteName)}</h3>
      {savedLine !== '' ? <p className="t-muted" role="status" data-testid="coach-targets-saved">{savedLine}</p> : null}
      {read.status === 'loading' ? <p className="t-muted">Loading the targets...</p> : null}
      {read.status === 'no_access' ? <p className="t-body">{COACH_NO_ACCESS}</p> : null}
      {read.status === 'unavailable' ? (
        <div className="space-y-[var(--s2)]">
          <p className="t-body">{COACH_READ_FAILED}</p>
          <button type="button" className="btn btn--ghost" onClick={retry} aria-label="Try loading the targets again">Try again</button>
        </div>
      ) : null}
      {read.status === 'loaded' ? (
        <>
          <div className="space-y-[var(--s2)]">
            <h4 className="t-label">{COACH_TARGETS_HEADING}</h4>
            <ul className="space-y-[var(--s3)]">
              {COACH_TARGET_KINDS.map((kind) => <TargetItem key={`${kind}-${read.plan.targets[kind]?.target_id ?? 'none'}`} kind={kind} row={read.plan.targets[kind]} isMinor={read.plan.isMinor} athleteId={athleteId} onDone={done} />)}
            </ul>
          </div>
          <MealPlanPart key={`plan-${read.plan.mealPlan?.plan_id ?? 'none'}`} plan={read.plan} athleteId={athleteId} onDone={done} />
          <SleepPart key={`sleep-${read.plan.sleep?.target_id ?? 'none'}`} plan={read.plan} athleteId={athleteId} onDone={done} />
          <History plan={read.plan} />
        </>
      ) : null}
    </section>
  );
}
