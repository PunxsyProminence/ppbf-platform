'use client';

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { apiBase } from '@/lib/apiBase';
import { humanizeContactLevel } from '@/src/lib/drillPresentation';
import { formatGymDateNumeric } from '@/src/lib/gymTime';

// The "Return plan" block under one injury in the Injury Record section of
// /coach/athlete-safety (lane P8 PR 2):
// the plan's own answers as the coach gave them (event, who set the rest
// period, rest days, earliest return, clearance on file, note; RETURN-1
// 25E-F3), the plan's steps in week order with the current step marked,
// Advance (with the coach's note), Add step, and Finish this plan once every
// step is advanced (RETURN-1 25E-F2); and, on an injury with no plan, Start a
// return plan (PR 3).
//
// THE COACH'S DECISION, RECORDED AND SHOWN. Nothing here advises, scores,
// diagnoses or proposes a step: no week is prefilled, no contact level is
// preselected, and the only step marked is the one the route calls current
// (the earliest not yet advanced). Not a medical clearance and it lifts no
// training hold (route header, OD-2026-09-21-001). Where the route would save
// a value nobody chose (contact "none", event "injury", clearance "no"), the
// page asks for the choice instead of sending nothing.
//
// Authorization and every rule are the route's
// (/api/pilot/coach/return-to-training): this block sends what the coach
// entered and shows the route's own answer. A reply that could not be read is
// never shown as an empty plan.
//
// Law 5. data-surface="kiosk" on the root gives the 19.1px type floor and the
// 55px floor on .btn. It does NOT floor .input/.select/.textarea, whose
// unlayered 46px beats the layered kiosk rule, so each field asks for the floor
// by class (input--kiosk).
//
// One block per plan: the page keys it by plan, so what was typed here never
// outlives the plan it was typed for. The page keeps the block mounted when it
// reads the same athlete's injuries again; the steps are not re-read then.

/** The route's contact values, lowest first. Pinned to route.ts by ReturnPlanBlock.test.tsx. */
export const RTT_CONTACT = ['none', 'light_technical', 'conditioned', 'controlled_sparring', 'open_sparring'] as const;
/** The route's scale levels. Pinned to route.ts by ReturnPlanBlock.test.tsx. */
export const RTT_SCALE = ['A', 'B', 'C'] as const;
/** The route's triggering events. Pinned to route.ts by ReturnPlanBlock.test.tsx. */
export const RTT_EVENTS = ['confirmed_concussion', 'knockout', 'technical_knockout', 'injury', 'illness', 'other'] as const;

interface Step {
  step_id: string;
  week_number: number;
  intensity_label: string;
  permitted_contact: string;
  permitted_scale_level: string | null;
  planned_note: string;
  advanced_at: string | null;
  advancement_note: string | null;
}

interface Plan {
  plan_id: string;
  status: string;
  triggering_event: string;
  event_date: string;
  authority_source: string;
  rest_period_days: number | null;
  earliest_return_date: string | null;
  medical_clearance_on_file: boolean;
  note: string;
  entered_at: string;
  steps: Step[];
  current_step_id: string | null;
}

type Reading =
  | { state: 'loading' }
  | { state: 'refused'; text: string }
  | { state: 'failed' }
  | { state: 'missing' }
  | { state: 'loaded'; plan: Plan };

const EMPTY_STEP = { week: '', intensity: '', contact: '', scale: '', plannedNote: '' };
const EMPTY_PLAN = { event: '', clearance: '', authority: '', restDays: '', earliest: '', note: '' };
/** What a coach typed to start a plan. */
export type PlanDraft = typeof EMPTY_PLAN;

function words(value: string): string {
  const text = value.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A plan that is no longer active, in words rather than its stored status (UXB-11). PROPOSED. */
function endedPlanWords(status: string): string {
  if (status === 'completed') return 'This plan is finished.';
  if (status === 'cancelled') return 'This plan was cancelled.';
  return `This plan is ${words(status).toLowerCase()}.`;
}

/** A date-only value (YYYY-MM-DD), shown as that calendar day. */
function day(value: string): string {
  return formatGymDateNumeric(`${value.slice(0, 10)}T12:00:00Z`) ?? value;
}

function isStep(value: unknown): value is Step {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  return typeof s.step_id === 'string'
    && typeof s.week_number === 'number'
    && typeof s.intensity_label === 'string'
    && typeof s.permitted_contact === 'string'
    && (s.permitted_scale_level === null || typeof s.permitted_scale_level === 'string')
    && typeof s.planned_note === 'string'
    && (s.advanced_at === null || typeof s.advanced_at === 'string')
    && (s.advancement_note === null || typeof s.advancement_note === 'string');
}

function isPlan(value: unknown): value is Plan {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  // Every plan answer must be there: one missing is a reply that could not be
  // read, never an answer shown blank.
  return typeof p.plan_id === 'string'
    && typeof p.status === 'string'
    && typeof p.triggering_event === 'string'
    && typeof p.event_date === 'string'
    && typeof p.authority_source === 'string'
    && (p.rest_period_days === null || typeof p.rest_period_days === 'number')
    && (p.earliest_return_date === null || typeof p.earliest_return_date === 'string')
    && typeof p.medical_clearance_on_file === 'boolean'
    && typeof p.note === 'string'
    && typeof p.entered_at === 'string'
    && Array.isArray(p.steps) && p.steps.every(isStep)
    && (p.current_step_id === null || typeof p.current_step_id === 'string');
}

function errorText(payload: unknown): string | null {
  const error = (payload as { error?: unknown } | null)?.error;
  return typeof error === 'string' && error ? error : null;
}

interface ReturnPlanBlockProps {
  athleteId: string;
  planId: string | null;
  /** The injury this block sits under: a plan is started on it. */
  injuryId: string;
  /** The injury's own date and "Expected back", as the coach recorded them. */
  injuryDate: string;
  expectedBack: string | null;
  /** This injury's own edit form is open on the page: no plan is started under it. */
  editing: boolean;
  /** The page is saving, reading the injuries again, or another block is writing: this block's controls wait. */
  pageBusy: boolean;
  /** Told true when a write from this block starts and false when it has been answered and re-read. */
  onSending: (sending: boolean) => void;
  /** The athlete's active plans that no listed injury links to, already worded for display. */
  loosePlans: string[];
  /** Called after every attempt to start a plan, with what came of it; the page reads the injuries again. */
  onChanged: (tried: Outcome) => void;
  /**
   * What this coach typed for a start the route refused, held by the page so
   * it outlives this block: a refusal because another coach's plan was linked
   * first remounts the block on that plan (HOLDFORM-1 PR c, 20G-F6).
   */
  keptStart?: PlanDraft | null;
  /** Told the typing to keep after a refusal, and null once it is saved or cleared. */
  onKeepStart?: (draft: PlanDraft | null) => void;
}

export interface Outcome { kind: 'saved' | 'refused' | 'unknown'; text: string; code?: string }

const UNKNOWN = 'No readable answer came back, so it is not known whether that was saved. Check the steps here before trying again.';
const START_UNKNOWN = 'No readable answer came back, so it is not known whether the plan was saved. '
  + 'A saved plan shows on this injury once the page has read again. Check before starting another.';

export default function ReturnPlanBlock(props: ReturnPlanBlockProps) {
  const { athleteId, planId, injuryId, injuryDate, expectedBack, editing, pageBusy, loosePlans, onSending, onChanged, keptStart = null, onKeepStart } = props;
  // What was read, with the athlete and plan it was read for: a reading for any
  // other athlete or plan is never shown, it reads as loading.
  const key = `${athleteId}|${planId ?? ''}`;
  const [stored, setStored] = useState<{ key: string; reading: Reading }>({ key, reading: { state: 'loading' } });
  const reading: Reading = stored.key === key ? stored.reading : { state: 'loading' };
  // The note belongs to the step it was written for. If the current step
  // changes under it (another coach advanced, or an answer was lost), the next
  // step's box is empty: a note is never carried onto a different decision.
  const [note, setNote] = useState({ stepId: '', text: '' });
  const [adding, setAdding] = useState(false);
  const [starting, setStarting] = useState(keptStart !== null);
  // The "Finish this plan?" confirm is open for the plan as it stood when the
  // coach asked (its steps and their advanced marks). If the steps change
  // under it (a week added, then advanced), the confirm closes and Finish
  // must be asked again: an answer is never carried to a different plan.
  const [finishing, setFinishing] = useState<string | null>(null);
  const [draft, setDraft] = useState<PlanDraft>(keptStart ?? EMPTY_PLAN);
  // True once the route said the plan was saved; while the page reads it in,
  // the block does not also say there is no plan.
  const [started, setStarted] = useState(false);
  const [step, setStep] = useState(EMPTY_STEP);
  const [busy, setBusy] = useState(false);
  // `where` is the step the notice is about, or 'add' or 'start': it is shown
  // beside the control that caused it.
  const [notice, setNotice] = useState<{ text: string; error: boolean; where: string } | null>(null);
  const id = useId();
  // Each read gets a number and only the newest may land, so one plan's steps
  // never show under another injury or another athlete.
  const latest = useRef(0);
  // One write at a time, held from the tap itself rather than from the next render.
  const sending = useRef(false);
  const off = busy || pageBusy;

  // The steps already on screen stay there while a read is in flight.
  const read = useCallback(async () => {
    if (!planId) return;
    const ticket = latest.current + 1;
    latest.current = ticket;
    const land = (next: Reading) => { if (latest.current === ticket) setStored({ key, reading: next }); };
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/return-to-training?athlete_id=${encodeURIComponent(athleteId)}`,
        { method: 'GET', credentials: 'include' },
      );
      const payload = (await response.json().catch(() => null)) as { ok?: unknown; plans?: unknown } | null;
      if (!response.ok) {
        const text = response.status < 500 ? errorText(payload) : null;
        land(text ? { state: 'refused', text } : { state: 'failed' });
        return;
      }
      if (!payload || payload.ok !== true || !Array.isArray(payload.plans)) throw new Error('unreadable');
      const plan = payload.plans.find((p) => (p as { plan_id?: unknown } | null)?.plan_id === planId);
      if (plan !== undefined && !isPlan(plan)) throw new Error('unreadable');
      land(plan ? { state: 'loaded', plan } : { state: 'missing' });
    } catch {
      land({ state: 'failed' });
    }
  }, [athleteId, planId, key]);

  useEffect(() => {
    void read();
    return () => { latest.current += 1; };
  }, [read]);

  const retry = () => {
    setStored({ key, reading: { state: 'loading' } });
    void read();
  };

  /** Send one write and show the route's answer. Null when a write was already in flight. */
  const send = async (method: 'POST' | 'PATCH', body: Record<string, unknown>, done: string, where: string, unsure = UNKNOWN): Promise<Outcome | null> => {
    if (sending.current) return null;
    sending.current = true;
    // The page locks its athlete picker and its saves until this is answered.
    onSending(true);
    setBusy(true);
    setNotice(null);
    // No readable answer, a server fault, or a failure without the route's words: unknown stands.
    let outcome: Outcome = { kind: 'unknown', text: unsure };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/return-to-training`, {
        method, credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: unknown } | null;
      // A refusal is a 4xx in the route's own words. A server fault can come
      // back after the write landed (the audit row is a separate write), so it
      // is unknown, like no answer at all.
      const refusal = !response.ok && response.status < 500 ? errorText(payload) : null;
      const code = (payload as { code?: unknown } | null)?.code;
      if (refusal) outcome = { kind: 'refused', text: refusal, ...(typeof code === 'string' ? { code } : {}) };
      else if (response.ok && payload?.ok === true) outcome = { kind: 'saved', text: done };
    } catch {
      // The connection failed: unknown stands.
    }
    setNotice({ text: outcome.text, error: outcome.kind !== 'saved', where });
    // Saved, refused or unknown: the steps are read again, because a refusal
    // usually means this screen was behind what is recorded.
    await read();
    sending.current = false;
    onSending(false);
    setBusy(false);
    return outcome;
  };

  const advance = async (event: FormEvent, current: Step) => {
    event.preventDefault();
    if (!planId || off) return;
    const text = note.stepId === current.step_id ? note.text : '';
    if (!text.trim()) {
      setNotice({ text: 'Write your note first: a step is advanced with the coach’s note.', error: true, where: current.step_id });
      return;
    }
    const outcome = await send(
      'PATCH',
      { athlete_id: athleteId, plan_id: planId, step_id: current.step_id, advancement_note: text },
      `Week ${current.week_number} advanced.`,
      current.step_id,
    );
    if (outcome?.kind === 'saved') setNote({ stepId: '', text: '' });
  };

  const addStep = async (event: FormEvent) => {
    event.preventDefault();
    if (!planId || off) return;
    // The route saves a missing contact as "none"; nobody would have chosen that.
    if (!step.contact) {
      setNotice({ text: 'Choose the contact for this week.', error: true, where: 'add' });
      return;
    }
    const week = step.week.trim();
    const outcome = await send(
      'POST',
      {
        action: 'add_step', athlete_id: athleteId, plan_id: planId,
        // Anything that is not a whole number goes as typed, so the route words the refusal.
        week_number: /^\d+$/.test(week) ? Number(week) : week,
        intensity_label: step.intensity, permitted_contact: step.contact,
        permitted_scale_level: step.scale || null, planned_note: step.plannedNote,
      },
      'Step added.',
      'add',
    );
    if (outcome?.kind === 'saved') {
      setStep(EMPTY_STEP);
      setAdding(false);
    }
  };

  const startPlan = async (event: FormEvent) => {
    event.preventDefault();
    if (planId || editing || off) return;
    // The route saves a missing event as "injury" and a missing clearance as "no"; nobody would have chosen either.
    if (!draft.event) {
      setNotice({ text: 'Choose the triggering event.', error: true, where: 'start' });
      return;
    }
    if (!draft.clearance) {
      setNotice({ text: 'Say whether a medical clearance is on file: Yes or No.', error: true, where: 'start' });
      return;
    }
    const days = draft.restDays.trim();
    let restDays: number | string | null = null;
    // Anything that is not a whole number goes as typed, so the route words the refusal.
    if (days !== '') restDays = /^\d+$/.test(days) ? Number(days) : days;
    const outcome = await send(
      'POST',
      {
        action: 'create_plan', injury_id: injuryId, triggering_event: draft.event,
        medical_clearance_on_file: draft.clearance === 'yes', authority_source: draft.authority,
        rest_period_days: restDays, earliest_return_date: draft.earliest || null, note: draft.note,
      },
      'Return plan started.',
      'start',
      START_UNKNOWN,
    );
    if (!outcome) return;
    if (outcome.kind === 'saved') {
      setDraft(EMPTY_PLAN);
      setStarting(false);
      setStarted(true);
    }
    // Refused because another plan was linked first: nothing was written, and
    // what the coach typed is kept until they leave it, under the plan the page
    // then shows. Any other answer drops a kept copy: after an unknown answer
    // the plan on this injury may be this coach's own, and kept typing would
    // then read as "not saved".
    onKeepStart?.(outcome.kind === 'refused' && outcome.code === 'RTT_PLAN_ALREADY_LINKED' ? draft : null);
    // Saved, refused or unknown: the page reads the injuries again. The route
    // writes the plan, its audit row and the link in one transaction, so after
    // an unknown answer the plan either exists, linked to this injury, or does
    // not exist.
    onChanged(outcome);
  };

  const finish = async () => {
    if (!planId || off) return;
    const outcome = await send(
      'POST',
      { action: 'complete_plan', athlete_id: athleteId, plan_id: planId },
      'Plan finished.',
      'finish',
    );
    if (!outcome) return;
    setFinishing(null);
    // The page reads the athlete's injuries again, as after a start, so the
    // injury's edit form stops listing this plan as active (REVIEW-3P 30C-F5).
    // Not after a refusal: nothing changed, and the page would repeat the
    // block's own words for an injury that still has its plan.
    if (outcome.kind !== 'refused') onChanged(outcome);
  };

  const field = (name: keyof typeof EMPTY_STEP) => ({
    id: `${id}-${name}`,
    value: step[name],
    disabled: off,
    onChange: (e: { target: { value: string } }) => setStep((s) => ({ ...s, [name]: e.target.value })),
  });

  const planField = (name: keyof typeof EMPTY_PLAN) => ({
    id: `${id}-plan-${name}`,
    value: draft[name],
    disabled: off,
    onChange: (e: { target: { value: string } }) => {
      const next = { ...draft, [name]: e.target.value };
      setDraft(next);
      // Once kept, the page's copy follows the typing, so a later remount shows it as it is now.
      if (keptStart !== null) onKeepStart?.(next);
    },
  });

  const clearKept = () => {
    setDraft(EMPTY_PLAN);
    onKeepStart?.(null);
  };

  // The start form's fields, also used to show a refused start's typing under the plan that won.
  const planFields = () => (
    <>
      <div className="mt-[var(--s3)] grid gap-[var(--s3)] sm:grid-cols-2">
        <div className="field"><label className="t-label" htmlFor={`${id}-plan-event`}>Triggering event</label>
          <select className="select input--kiosk" required {...planField('event')}>
            <option value="">Choose</option>
            {RTT_EVENTS.map((e) => <option key={e} value={e}>{words(e)}</option>)}
          </select></div>
        <div className="field"><label className="t-label" htmlFor={`${id}-plan-clearance`}>Medical clearance on file</label>
          <select className="select input--kiosk" required {...planField('clearance')}>
            <option value="">Choose</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select></div>
        <div className="field"><label className="t-label" htmlFor={`${id}-plan-authority`}>Who set the rest period (rulebook, physician)</label>
          <input type="text" className="input input--kiosk" maxLength={2000} required {...planField('authority')} /></div>
        <div className="field"><label className="t-label" htmlFor={`${id}-plan-restDays`}>Rest period, days (optional)</label>
          <input type="number" className="input input--kiosk" min={1} max={3650} step={1} {...planField('restDays')} /></div>
        <div className="field"><label className="t-label" htmlFor={`${id}-plan-earliest`}>Earliest return date (optional)</label>
          <input type="date" className="input input--kiosk" {...planField('earliest')} />
          {expectedBack && !planId && (
            <p className="t-muted">The plan&apos;s earliest return date replaces this injury&apos;s Expected back date ({day(expectedBack)}). Left blank, that date is used.</p>
          )}</div>
      </div>
      <div className="field mt-[var(--s3)]"><label className="t-label" htmlFor={`${id}-plan-note`}>Plan note (optional)</label>
        <textarea className="textarea input--kiosk" rows={2} maxLength={2000} {...planField('note')} /></div>
    </>
  );

  const plan = reading.state === 'loaded' ? reading.plan : null;
  const active = plan?.status === 'active';
  // Offered only when the route would accept it: an active plan with steps, every one advanced.
  const canFinish = plan !== null && active && plan.steps.length > 0 && plan.current_step_id === null;
  const stepsAsShown = plan ? plan.steps.map((s) => `${s.step_id}:${s.advanced_at ?? ''}`).join('|') : '';
  const confirming = canFinish && finishing === stepsAsShown;

  const say = (where: string | null) => {
    if (!notice || (where !== null && notice.where !== where)) return null;
    return notice.error
      ? <p role="alert" className="mt-[var(--s2)] font-semibold text-[var(--restricted-ink)]"><span aria-hidden="true">▲ </span>{notice.text}</p>
      : <p role="status" className="mt-[var(--s2)] font-semibold"><span aria-hidden="true">✓ </span>{notice.text}</p>;
  };
  // Beside its control when that control is on screen; otherwise under the heading, never dropped.
  const placed = notice !== null && (notice.where === 'start'
    ? !planId
    : plan !== null && (notice.where === 'add' ? active
      : notice.where === 'finish' ? canFinish
        : plan.steps.some((s) => s.step_id === notice.where)));

  return (
    <section aria-label="Return plan" data-kept="" data-surface="kiosk"
      className="mt-[var(--s3)] rounded-[var(--r-md)] border border-[var(--hide-700)] p-[var(--s3)] text-[length:var(--t-md)]">
      <h3 className="t-label">Return plan</h3>

      {!placed && say(null)}

      {!planId && !(started && pageBusy) && (
        <>
          <p className="t-body mt-[var(--s2)]">No return plan on this injury.</p>
          {loosePlans.length > 0 && (
            <p className="t-body mt-[var(--s2)]">
              Return plans for this athlete not linked to an injury listed here: {loosePlans.join('; ')}. To use one, link it
              under Edit, Return-to-training plan.
            </p>
          )}
          {editing ? (
            <p className="t-body mt-[var(--s2)]">Save or cancel the edit of this injury before starting a return plan.</p>
          ) : (
          <div className="mt-[var(--s3)]">
            <button type="button" className="btn btn--ghost" aria-expanded={starting} aria-controls={starting ? `${id}-start` : undefined}
              disabled={off} onClick={() => setStarting((open) => !open)}>
              Start a return plan
            </button>
            {starting && (
              <form id={`${id}-start`} aria-label="Start a return plan" className="mt-[var(--s3)]" onSubmit={(e) => void startPlan(e)}>
                <p className="t-body">Event date: the injury&apos;s date, {day(injuryDate)}.</p>
                {planFields()}
                <button type="submit" className="btn mt-[var(--s3)]" disabled={off}>Save plan</button>
              </form>
            )}
          </div>
          )}
        </>
      )}
      {!planId && say('start')}
      {planId && reading.state === 'loading' && <p className="t-body mt-[var(--s2)]">Loading return plan…</p>}
      {planId && reading.state === 'refused' && (
        <p role="alert" className="mt-[var(--s2)] font-semibold text-[var(--restricted-ink)]">
          <span aria-hidden="true">▲ </span>Not shown: {reading.text}
        </p>
      )}
      {planId && (reading.state === 'failed' || reading.state === 'missing') && (
        <div role="alert" className="mt-[var(--s2)]">
          <p className="font-semibold text-[var(--restricted-ink)]">
            <span aria-hidden="true">▲ </span>
            {reading.state === 'failed'
              ? 'The return plan could not be loaded.'
              : 'This injury is linked to a return plan that was not in the list the server sent.'}
          </p>
          <button type="button" className="btn btn--ghost mt-[var(--s2)]" onClick={retry}>Try again</button>
        </div>
      )}

      {plan && (
        <>
          {!active && <p className="t-body mt-[var(--s2)]">{endedPlanWords(plan.status)} Its steps are shown as recorded.</p>}
          <div aria-label="The plan as entered" role="group" className="mt-[var(--s2)]">
            <p className="t-body">Event: {words(plan.triggering_event)}, {day(plan.event_date)}</p>
            <p className="t-body">Who set the rest period: {plan.authority_source || 'Not set'}</p>
            <p className="t-body">
              Rest period: {plan.rest_period_days === null ? 'Not set' : `${plan.rest_period_days} ${plan.rest_period_days === 1 ? 'day' : 'days'}`}
            </p>
            <p className="t-body">Earliest return date: {plan.earliest_return_date ? day(plan.earliest_return_date) : 'Not set'}</p>
            <p className="t-body">Medical clearance on file: {plan.medical_clearance_on_file ? 'Yes' : 'No'}</p>
            {plan.note && <p className="t-body">Note on the plan: {plan.note}</p>}
            <p className="t-body">Started {formatGymDateNumeric(plan.entered_at) ?? plan.entered_at.slice(0, 10)}</p>
          </div>
          {plan.steps.length === 0 ? (
            <p className="t-body mt-[var(--s2)]">No steps on this plan yet.</p>
          ) : (
            <ol className="mt-[var(--s2)] grid gap-[var(--s3)]">
              {plan.steps.map((s) => {
                // "Current" is said only on an active plan: a completed or cancelled plan is not on any step.
                const current = active && s.step_id === plan.current_step_id;
                return (
                  <li key={s.step_id} aria-current={current ? 'step' : undefined} className="border-t border-[var(--hide-700)] pt-[var(--s2)]">
                    <p className="t-body font-semibold">
                      Week {s.week_number} · {s.intensity_label}{current ? ' · ▸ Current step' : ''}
                    </p>
                    <p className="t-body">
                      Contact: {humanizeContactLevel(s.permitted_contact)}
                      {s.permitted_scale_level ? ` · Scale ${s.permitted_scale_level}` : ''}
                    </p>
                    {s.planned_note && <p className="t-body">Plan note: {s.planned_note}</p>}
                    {s.advanced_at && (
                      <p className="t-body">
                        Advanced {formatGymDateNumeric(s.advanced_at) ?? s.advanced_at.slice(0, 10)}
                        {s.advancement_note ? ` · Coach’s note: ${s.advancement_note}` : ''}
                      </p>
                    )}
                    {current && (
                      <form aria-label={`Advance week ${s.week_number}`} className="mt-[var(--s2)]" onSubmit={(e) => void advance(e, s)}>
                        <div className="field">
                          <label className="t-label" htmlFor={`${id}-note`}>Your note on this decision (required)</label>
                          <textarea id={`${id}-note`} className="textarea input--kiosk" rows={2} maxLength={2000} required
                            value={note.stepId === s.step_id ? note.text : ''} disabled={off}
                            onChange={(e) => setNote({ stepId: s.step_id, text: e.target.value })} />
                        </div>
                        <button type="submit" className="btn mt-[var(--s2)]" disabled={off}>Advance</button>
                      </form>
                    )}
                    {say(s.step_id)}
                  </li>
                );
              })}
            </ol>
          )}
          {active && plan.steps.length > 0 && plan.current_step_id === null && (
            <p className="t-body mt-[var(--s2)]">Every step of this plan has been advanced.</p>
          )}
          {canFinish && (
            <div className="mt-[var(--s3)]">
              {confirming ? (
                <div role="group" aria-label="Finish this plan">
                  <p className="t-body font-semibold">Finish this plan? Steps can no longer be added or advanced.</p>
                  <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s3)]">
                    <button type="button" className="btn" disabled={off} onClick={() => void finish()}>Yes, finish</button>
                    <button type="button" className="btn btn--ghost" disabled={off} onClick={() => setFinishing(null)}>Keep it open</button>
                  </div>
                </div>
              ) : (
                <button type="button" className="btn" disabled={off} onClick={() => setFinishing(stepsAsShown)}>Finish this plan</button>
              )}
              {say('finish')}
            </div>
          )}

          {active && (
            <div className="mt-[var(--s3)]">
              <button type="button" className="btn btn--ghost" aria-expanded={adding} aria-controls={adding ? `${id}-add` : undefined}
                disabled={off} onClick={() => setAdding((open) => !open)}>
                Add step
              </button>
              {adding && (
                <form id={`${id}-add`} aria-label="Add a step" className="mt-[var(--s3)]" onSubmit={(e) => void addStep(e)}>
                  <div className="grid gap-[var(--s3)] sm:grid-cols-2">
                    <div className="field"><label className="t-label" htmlFor={`${id}-week`}>Week number</label>
                      <input type="number" className="input input--kiosk" min={1} max={520} step={1} required {...field('week')} /></div>
                    <div className="field"><label className="t-label" htmlFor={`${id}-contact`}>Contact</label>
                      <select className="select input--kiosk" required {...field('contact')}>
                        <option value="">Choose</option>
                        {RTT_CONTACT.map((c) => <option key={c} value={c}>{humanizeContactLevel(c)}</option>)}
                      </select></div>
                    <div className="field"><label className="t-label" htmlFor={`${id}-intensity`}>This week&apos;s ceiling, in your words</label>
                      <input type="text" className="input input--kiosk" maxLength={2000} required {...field('intensity')} /></div>
                    <div className="field"><label className="t-label" htmlFor={`${id}-scale`}>Scale (optional)</label>
                      <select className="select input--kiosk" {...field('scale')}>
                        <option value="">Not set</option>
                        {RTT_SCALE.map((level) => <option key={level} value={level}>{level}</option>)}
                      </select></div>
                  </div>
                  <div className="field mt-[var(--s3)]"><label className="t-label" htmlFor={`${id}-plannedNote`}>Plan note (optional)</label>
                    <textarea className="textarea input--kiosk" rows={2} maxLength={2000} {...field('plannedNote')} /></div>
                  <button type="submit" className="btn mt-[var(--s3)]" disabled={off}>Save step</button>
                </form>
              )}
              {say('add')}
            </div>
          )}
        </>
      )}

      {planId && keptStart !== null && (
        <form aria-label="What you typed for a return plan" className="mt-[var(--s3)] border-t border-[var(--hide-700)] pt-[var(--s2)]"
          onSubmit={(e) => e.preventDefault()}>
          <p className="t-body font-semibold">
            What you typed to start a return plan is kept here. It was not saved: this injury already has the plan above.
            It stays until you clear it or leave this athlete.
          </p>
          {planFields()}
          <button type="button" className="btn btn--ghost mt-[var(--s3)]" disabled={off} onClick={clearKept}>Clear what I typed</button>
        </form>
      )}
    </section>
  );
}
