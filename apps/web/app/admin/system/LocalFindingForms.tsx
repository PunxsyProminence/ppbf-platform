'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FocusEvent, type FormEvent } from 'react';

import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';

import s from './BoilerRoom.module.css';

// SYS-2 (MISSING_WORK_MEASUREMENT_2026-12-03 part c; OD-2026-10-06-025 Q7 "Build all", re-answered by
// OD-2026-10-08-013): the raise and advance forms for admin/local-findings, on the gym's /admin/system.
//
// NOTHING IS DECIDED HERE. Each form sends what the person typed to the existing route
// (POST to raise, PATCH to advance) and shows the server's own answer. Who may raise, and who may advance
// to a weight-bearing tier, is the route's role check; this page's guard is unchanged. A refusal is
// printed as the server wrote it and the form keeps what was typed.
//
// A finding is always raised at 'observation'. The two weight-bearing tiers need a prediction stated
// before it was checked, with an outcome; the server refuses them without one, so those fields appear
// only when one of those tiers is picked.

export interface FindingChoice {
  id: string;
  title: string;
  tier: string;
}

const DOMAINS = ['technical', 'physical', 'psychological', 'operational', 'safety'] as const;
const SOURCES = [
  'coach_observation', 'drill_outcome', 'assessment_data', 'athlete_feedback', 'flag_calibration', 'session_pattern', 'other',
] as const;
const TIERS = ['observation', 'repeated_observation', 'local_pattern', 'local_tested', 'local_established', 'retired'] as const;
const OUTCOMES = ['held', 'partially_held', 'did_not_hold'] as const;
const WEIGHT_BEARING: readonly string[] = ['local_tested', 'local_established'];

const words = (value: string) => value.replaceAll('_', ' ');

type Result = { kind: 'saved'; text: string } | { kind: 'refused'; text: string } | null;

async function send(method: 'POST' | 'PATCH', body: Record<string, unknown>): Promise<Result> {
  try {
    const response = await fetch(`${apiBase()}/api/pilot/admin/local-findings`, {
      method,
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
    if (response.ok) return { kind: 'saved', text: method === 'POST' ? 'Finding raised at observation.' : 'Tier changed.' };
    const reason = payload && typeof payload.error === 'string' && payload.error ? payload.error : `The server refused it (${response.status}).`;
    return { kind: 'refused', text: `Not saved. ${reason}` };
  } catch {
    return { kind: 'refused', text: 'Not saved. The server could not be reached.' };
  }
}

/** Empty fields are left out of the body so the route sees them as not given. */
function given(entries: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, value.trim()]).filter(([, value]) => value !== ''));
}

/** A datetime-local value as an instant; what the route and the database read. */
function instant(local: string): string {
  const parsed = new Date(local);
  return Number.isNaN(parsed.getTime()) ? local : parsed.toISOString();
}

/**
 * A browser brings only the caret of a tall box, or the first part of a date box, into sight, without the margin the
 * sheet gives the whole box: in the new look the whole box comes clear of the bars.
 */
function intoSight(event: FocusEvent<HTMLElement>) {
  if (event.target.matches('textarea, [type="datetime-local"]')) event.target.scrollIntoView?.({ block: 'nearest' });
}

function Message({ result }: { result: Result }) {
  // The new look brings the server's answer into sight: the button can be the last thing on the screen.
  const newLook = useRoomLook('boilerRoom') === 'new';
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (newLook && result) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [newLook, result]);
  if (!result) return null;
  return (
    <p ref={ref} className="t-body mt-[var(--s3)]" role={result.kind === 'refused' ? 'alert' : 'status'}>
      {result.text}
    </p>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="field mt-[var(--s3)]">
      <label className="t-label" htmlFor={id}>{label}</label>
      {children}
    </div>
  );
}

export function RaiseFindingForm() {
  const router = useRouter();
  const newLook = useRoomLook('boilerRoom') === 'new';
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const get = (name: string) => String(data.get(name) ?? '');
    setBusy(true);
    const outcome = await send('POST', given({
      title: get('title'),
      statement: get('statement'),
      domain: get('domain'),
      originating_source: get('originating_source'),
      applies_to: get('applies_to'),
      competing_explanations: get('competing_explanations'),
      known_limitations: get('known_limitations'),
    }));
    setBusy(false);
    setResult(outcome);
    if (outcome?.kind === 'saved') {
      form.reset();
      router.refresh();
    }
  }

  return (
    <form aria-label="Raise a finding" onSubmit={submit} onFocus={newLook ? intoSight : undefined} className={newLook ? s.write : 'mt-[var(--s3)]'}>
      <h3 className="t-command" style={newLook ? undefined : { fontSize: 'var(--t-md)' }}>Raise a finding</h3>
      <p className="t-body mt-[var(--s2)]">A new finding starts at observation.</p>
      <Field id="raise-title" label="Title"><input id="raise-title" name="title" className="input" required /></Field>
      <Field id="raise-statement" label="What you found">
        <textarea id="raise-statement" name="statement" className="input" rows={3} required />
      </Field>
      <div className="flex flex-wrap gap-[var(--s3)]">
        <Field id="raise-domain" label="Domain">
          <select id="raise-domain" name="domain" className="select" defaultValue="technical">
            {DOMAINS.map((item) => <option key={item} value={item}>{words(item)}</option>)}
          </select>
        </Field>
        <Field id="raise-source" label="Where it came from">
          <select id="raise-source" name="originating_source" className="select" defaultValue="coach_observation">
            {SOURCES.map((item) => <option key={item} value={item}>{words(item)}</option>)}
          </select>
        </Field>
      </div>
      <Field id="raise-applies" label="Applies to"><input id="raise-applies" name="applies_to" className="input" /></Field>
      <Field id="raise-limits" label="Known limits">
        <textarea id="raise-limits" name="known_limitations" className="input" rows={2} />
      </Field>
      <Field id="raise-other" label="Other explanations">
        <textarea id="raise-other" name="competing_explanations" className="input" rows={2} />
      </Field>
      <div className="mt-[var(--s3)]">
        <button type="submit" className="btn" disabled={busy} aria-busy={busy}>Raise finding</button>
      </div>
      <Message result={result} />
    </form>
  );
}

export function AdvanceFindingForm({ findings }: { findings: FindingChoice[] }) {
  const router = useRouter();
  const newLook = useRoomLook('boilerRoom') === 'new';
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const [toTier, setToTier] = useState<string>('repeated_observation');
  const heavy = WEIGHT_BEARING.includes(toTier);

  if (findings.length === 0) {
    return <p className="t-body mt-[var(--s3)]">There is no finding to advance yet.</p>;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const get = (name: string) => String(data.get(name) ?? '');
    const body: Record<string, string> = given({
      finding_id: get('finding_id'),
      to_tier: get('to_tier'),
      rationale: get('rationale'),
      review_note: get('review_note'),
    });
    if (heavy) {
      Object.assign(body, given({
        prediction_statement: get('prediction_statement'),
        prediction_outcome: get('prediction_outcome'),
        prediction_note: get('prediction_note'),
      }));
      if (get('prediction_made_at')) body.prediction_made_at = instant(get('prediction_made_at'));
      if (get('prediction_checked_at')) body.prediction_checked_at = instant(get('prediction_checked_at'));
    }
    setBusy(true);
    const outcome = await send('PATCH', body);
    setBusy(false);
    setResult(outcome);
    if (outcome?.kind === 'saved') router.refresh();
  }

  return (
    <form aria-label="Advance a finding" onSubmit={submit} onFocus={newLook ? intoSight : undefined} className={newLook ? s.write : 'mt-[var(--s5)]'}>
      <h3 className="t-command" style={newLook ? undefined : { fontSize: 'var(--t-md)' }}>Advance a finding</h3>
      <Field id="advance-finding" label="Finding">
        <select id="advance-finding" name="finding_id" className="select" defaultValue={findings[0].id}>
          {findings.map((item) => <option key={item.id} value={item.id}>{item.title} ({words(item.tier)})</option>)}
        </select>
      </Field>
      <Field id="advance-tier" label="Move to tier">
        <select id="advance-tier" name="to_tier" className="select" value={toTier} onChange={(event) => setToTier(event.target.value)}>
          {TIERS.map((item) => <option key={item} value={item}>{words(item)}</option>)}
        </select>
      </Field>
      <Field id="advance-rationale" label="Why (at least 15 characters)">
        <textarea id="advance-rationale" name="rationale" className="input" rows={3} minLength={15} required />
      </Field>
      {heavy ? (
        <>
          <Field id="advance-prediction" label="The prediction, as stated before it was checked">
            <textarea id="advance-prediction" name="prediction_statement" className="input" rows={2} required />
          </Field>
          <div className="flex flex-wrap gap-[var(--s3)]">
            <Field id="advance-made" label="Prediction stated on">
              <input id="advance-made" name="prediction_made_at" type="datetime-local" className="input" required />
            </Field>
            <Field id="advance-checked" label="Prediction checked on">
              <input id="advance-checked" name="prediction_checked_at" type="datetime-local" className="input" required />
            </Field>
          </div>
          <Field id="advance-outcome" label="Outcome">
            <select id="advance-outcome" name="prediction_outcome" className="select" defaultValue="held">
              {OUTCOMES.map((item) => <option key={item} value={item}>{words(item)}</option>)}
            </select>
          </Field>
          <Field id="advance-prediction-note" label="Prediction note">
            <textarea id="advance-prediction-note" name="prediction_note" className="input" rows={2} />
          </Field>
          <Field id="advance-review" label="Review note">
            <textarea id="advance-review" name="review_note" className="input" rows={2} />
          </Field>
        </>
      ) : null}
      <div className="mt-[var(--s3)]">
        <button type="submit" className="btn" disabled={busy} aria-busy={busy}>Change tier</button>
      </div>
      <Message result={result} />
    </form>
  );
}
