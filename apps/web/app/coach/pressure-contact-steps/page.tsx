'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import RoleSessionGate from '@/components/RoleSessionGate';
import BackHome from '@/components/BackHome';
import { apiBase } from '@/lib/apiBase';

// Practice to Live (lane PRESS-1, CAP-G-009; plan docs/current/PRESS1_PLAN.md,
// OVERWATCH GO for 1b on #2523, Jason "A and A"). For one athlete and one
// measure, what was recorded in each attempt context: controlled practice, then
// live sparring. Counts and values as recorded. It says what was recorded, never
// why: no score, rate, difference, verdict, label or colour state. Read only:
// its controls are the athlete, the measure and the period.
//
// Q1 = A: inside a step the contexts are in the Attempt Log's list order, and the
// page says that is not a contact order. Q2 = A: the attempt context is the only
// level read. An answer for another athlete, measure or period is not drawn.

type Direction = 'at_least' | 'at_most';
type Outcome = 'met' | 'missed' | 'partly_done' | 'no_target';

interface Attempt {
  attempted_at: string;
  gym_day: string;
  achieved: number;
  target: number | null;
  direction: Direction;
  outcome: Outcome;
}

interface ContextLine {
  context_type: string;
  attempts: number;
  met: number;
  missed: number;
  partly_done: number;
  no_target: number;
  disputed: number;
  shown: Attempt[];
  more: number;
}

interface Step {
  step: 'controlled_practice' | 'live_sparring';
  attempts: number;
  contexts: ContextLine[];
}

interface Readout {
  days: number;
  measures: Array<{ metric_kind: string; attempts: number }>;
  metric_kind: string | null;
  steps: Step[] | null;
  not_placed: number;
  not_placed_disputed: number;
  read_limit_hit: boolean;
}

interface AthleteOption {
  athlete_id: string;
  full_name: string;
}

type Result = { key: string; readout?: Readout; failure?: 'refused' | 'failed' };

const PERIODS = [30, 60, 90] as const;

const MEASURES: Record<string, { name: string; unit: string; unitOne?: string }> = {
  reps: { name: 'Reps', unit: 'reps', unitOne: 'rep' },
  time_seconds: { name: 'Time', unit: 's' },
  distance_m: { name: 'Distance', unit: 'm' },
  load_kg: { name: 'Load', unit: 'kg' },
  rounds: { name: 'Rounds', unit: 'rounds', unitOne: 'round' },
  hold_seconds: { name: 'Hold', unit: 's' },
};

// The Attempt Log's own labels for the contexts (app/coach/attempt-log/page.tsx).
const CONTEXT_NAMES: Record<string, string> = {
  session: 'Session',
  drill_assignment: 'Drill assignment',
  assessment: 'Assessment',
  technical_sparring: 'Technical sparring',
  sparring_games: 'Sparring games',
  sparring_drills: 'Sparring drills',
  open_sparring: 'Open sparring',
};

const STEP_NAMES: Record<Step['step'], string> = {
  controlled_practice: 'Step 1 · Controlled practice',
  live_sparring: 'Step 2 · Live sparring',
};

const OUTCOME_WORDS: Record<Outcome, string> = {
  met: 'met',
  missed: 'missed',
  partly_done: 'partly done',
  no_target: 'no target',
};

// Values as stored: no rounding (the column is unbounded numeric).
const NUMBER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const measureOf = (kind: string) => MEASURES[kind] ?? { name: kind.replaceAll('_', ' '), unit: '' };

function amount(value: number, kind: string): string {
  const m = measureOf(kind);
  const unit = value === 1 && m.unitOne ? m.unitOne : m.unit;
  return unit ? `${NUMBER.format(value)} ${unit}` : NUMBER.format(value);
}

function attemptWords(a: Attempt, kind: string): string {
  const target = a.target === null
    ? ''
    : `, target ${a.direction === 'at_most' ? 'at most' : 'at least'} ${amount(a.target, kind)}`;
  // The gym's calendar day, with its year: a 90-day period can span two years.
  return `${amount(a.achieved, kind)}${target} · ${OUTCOME_WORDS[a.outcome]} · ${a.gym_day}`;
}

function lineWords(line: ContextLine): string {
  const disputed = line.disputed > 0 ? ` · ${line.disputed} disputed, left out` : '';
  if (line.attempts === 0) {
    return line.disputed > 0
      ? `No attempts with a value here in this period${disputed}`
      : 'No attempts recorded here in this period';
  }
  return `${plural(line.attempts, 'attempt', 'attempts')} · with a target: ${line.met} met, ${line.missed} missed`
    + ` · ${line.partly_done} partly done · ${line.no_target} without a target${disputed}`;
}

function notPlacedWords(placed: number, disputed: number): string {
  const tail = 'not placed on a step: the Transfer Check leaves them out the same way.';
  if (placed === 0) {
    return `${plural(disputed, 'disputed attempt', 'disputed attempts')} in open floor or film study, left out, and ${tail}`;
  }
  const also = disputed > 0 ? ` (and ${disputed} disputed, left out)` : '';
  return `${plural(placed, 'attempt', 'attempts')} in open floor or film study${also} ${placed === 1 ? 'is' : 'are'} ${tail}`;
}

function isReadout(value: unknown): value is Readout {
  const r = value as Readout | null;
  return !!r && Array.isArray(r.measures) && (r.steps === null || Array.isArray(r.steps));
}

export default function PressureContactStepsPage() {
  const [athletes, setAthletes] = useState<AthleteOption[]>([]);
  const [athleteId, setAthleteId] = useState('');
  const [metricKind, setMetricKind] = useState('');
  const [days, setDays] = useState<number>(60);
  const [result, setResult] = useState<Result | null>(null);
  const [listFailed, setListFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) {
          if (!controller.signal.aborted) setListFailed(true);
          return;
        }
        const payload = (await response.json()) as { items?: AthleteOption[] };
        if (!controller.signal.aborted) setAthletes(payload.items ?? []);
      } catch {
        // A failed list is said, so it never reads as a gym with no athletes.
        if (!controller.signal.aborted) setListFailed(true);
      }
    })();
    return () => controller.abort();
  }, []);

  const key = `${athleteId}|${metricKind}|${days}`;

  useEffect(() => {
    if (!athleteId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ athlete_id: athleteId, days: String(days) });
    if (metricKind) params.set('metric_kind', metricKind);
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/pressure-contact-steps?${params.toString()}`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 403 || response.status === 404) {
          setResult({ key, failure: 'refused' });
          return;
        }
        const body: unknown = response.ok ? await response.json() : null;
        if (controller.signal.aborted) return;
        setResult(isReadout(body) ? { key, readout: body } : { key, failure: 'failed' });
      } catch {
        if (!controller.signal.aborted) setResult({ key, failure: 'failed' });
      }
    })();
    return () => controller.abort();
  }, [athleteId, metricKind, days, key]);

  // An answer is drawn only for the athlete, measure and period it was read for.
  const current = result?.key === key ? result : null;
  const readout = current?.readout;
  const measures = readout?.measures ?? [];

  const selectAthlete = (id: string) => {
    setResult(null);
    setMetricKind('');
    setAthleteId(id);
  };

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div className="mx-auto w-full max-w-4xl">
          <header className="mb-[var(--s5)]">
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Practice to Live</h1>
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              One measure, one athlete: what was recorded in each context, step by step, from controlled
              practice to live sparring. It says what was recorded, not why. It is not a score and says
              nothing about the athlete.
            </p>
          </header>

          {listFailed && (
            <div className="alert alert--warning mb-[var(--s4)]" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Not read</p>
                <p className="alert-msg">The athlete list could not be read, so the athlete picker is empty.</p>
              </div>
            </div>
          )}

          <div className="mb-[var(--s5)] grid gap-[var(--s3)] md:grid-cols-3">
            <div className="field">
              <label className="t-label" htmlFor="press-athlete">Athlete</label>
              <select id="press-athlete" className="select" value={athleteId}
                onChange={(e) => selectAthlete(e.target.value)}>
                <option value="">Choose an athlete</option>
                {athletes.map((athlete) => (
                  <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="t-label" htmlFor="press-measure">Measure</label>
              <select id="press-measure" className="select" value={metricKind} disabled={!athleteId}
                onChange={(e) => setMetricKind(e.target.value)}>
                <option value="">Choose a measure</option>
                {/* A count shows only from an answer for this choice. The chosen measure
                    stays listed while a read is pending or failed, with no count, so an
                    unread value never looks like zero. */}
                {(metricKind && !measures.some((m) => m.metric_kind === metricKind)
                  ? [...measures, { metric_kind: metricKind, attempts: null as number | null }]
                  : measures
                ).map((m) => (
                  <option key={m.metric_kind} value={m.metric_kind}>
                    {measureOf(m.metric_kind).name}
                    {m.attempts === null ? '' : ` (${plural(m.attempts, 'attempt', 'attempts')}, all contexts)`}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="t-label" htmlFor="press-period">Period</label>
              <select id="press-period" className="select" value={days}
                onChange={(e) => setDays(Number(e.target.value))}>
                {PERIODS.map((period) => (
                  <option key={period} value={period}>Last {period} days</option>
                ))}
              </select>
            </div>
          </div>

          {athleteId && !current && (
            <div className="flex justify-center py-[var(--s6)]">
              <span className="working">Reading attempts...</span>
            </div>
          )}

          {current?.failure && (
            <div className="alert alert--warning" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Not read</p>
                <p className="alert-msg">
                  {current.failure === 'refused'
                    ? 'This athlete’s attempts cannot be read from this account.'
                    : 'Unable to read the attempts. Nothing is shown rather than a partial answer.'}
                </p>
              </div>
            </div>
          )}

          {readout && measures.length === 0 && (
            <div className="mat-leather rounded-[var(--r-lg)]">
              <div className="empty">
                <div className="empty-title">No attempts recorded in this period</div>
                <p className="empty-msg mx-auto">Attempts logged on the Attempt Log show here, one measure at a time.</p>
              </div>
            </div>
          )}

          {readout && measures.length > 0 && !readout.steps && (
            <p className="t-body">Choose a measure to see its attempts, context by context.</p>
          )}

          {readout?.steps && readout.metric_kind && measures.length > 0 && (
            <section aria-label={`${measureOf(readout.metric_kind).name}, last ${readout.days} days`}>
              <p className="t-body mb-[var(--s3)] text-[color:var(--bone-300)]">
                Inside each step, the contexts are in the Attempt Log’s list order, not an order of contact.
              </p>
              {readout.read_limit_hit && (
                <p className="t-body mb-[var(--s3)]">Only the newest 2000 attempts were read.</p>
              )}
              {readout.steps.map((step) => (
                <div key={step.step} className="mat-leather mb-[var(--s4)] rounded-[var(--r-md)] p-[var(--s4)]">
                  <h2 className="t-body font-semibold text-[color:var(--bone-100)]">{STEP_NAMES[step.step]}</h2>
                  <ul className="mt-[var(--s3)] space-y-[var(--s3)]">
                    {step.contexts.map((line) => (
                      <li key={line.context_type}>
                        <p className="t-body">
                          <span className="font-semibold">{CONTEXT_NAMES[line.context_type] ?? line.context_type}</span>
                          {' · '}{lineWords(line)}
                        </p>
                        {line.shown.length > 0 && (
                          <ul className="t-data mt-[var(--s1)] pl-[var(--s4)]">
                            {line.shown.map((a, i) => (
                              <li key={`${a.attempted_at}-${i}`}>{attemptWords(a, readout.metric_kind as string)}</li>
                            ))}
                            {line.more > 0 && <li>and {line.more} more</li>}
                          </ul>
                        )}
                      </li>
                    ))}
                  </ul>
                  <p className="t-body mt-[var(--s3)]">
                    This step rests on {plural(step.attempts, 'attempt', 'attempts')}.
                  </p>
                </div>
              ))}
              {(readout.not_placed > 0 || readout.not_placed_disputed > 0) && (
                <p className="t-body">{notPlacedWords(readout.not_placed, readout.not_placed_disputed)}</p>
              )}
            </section>
          )}

          <div className="mt-[var(--s5)]">
            <Link href="/coach/transfer-check" className="btn btn--ghost">Transfer Check</Link>{' '}
            <Link href="/coach/attempt-log" className="btn btn--ghost">Attempt Log</Link>{' '}
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
