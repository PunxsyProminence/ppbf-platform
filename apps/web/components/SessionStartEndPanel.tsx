'use client';

import { useEffect, useState, type ReactNode } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDayShort, formatGymTimeOfDay } from '@/src/lib/gymTime';

// Start and end of a session (lane FATIGUE-1, CAP-D-021; OVERWATCH GO on
// #2520). One athlete's first 3 and last 3 attempts of one measure in one
// session, side by side, read the right way round for the measure's direction.
// It says what changed, never why: no score, grade, label or verdict, and no
// colour carries meaning. Read only: its one control is the period.
//
// A gym-day group is labelled as attempts on a day, never as one named session
// (OVERWATCH Q = A condition). An answer for another athlete or period is not
// drawn: each answer carries the request it answers.

type Direction = 'at_least' | 'at_most';

interface Attempt {
  attempted_at: string;
  achieved: number;
  target: number | null;
  outcome: 'met' | 'missed' | 'partly_done' | 'no_target';
}

interface Comparison {
  grouped_by: 'recorded_session' | 'gym_day';
  gym_day: string;
  metric_kind: string;
  direction: Direction;
  attempt_count: number;
  disputed_count: number;
  partly_done_count: number;
  first: Attempt[];
  last: Attempt[];
  first_average: number;
  last_average: number;
  difference: number;
  reading: 'better' | 'same' | 'not_as_good';
  first_tally: { met: number; targeted: number };
  last_tally: { met: number; targeted: number };
  targets_differ: boolean;
}

interface Readout {
  days: number;
  comparisons: Comparison[];
  too_small_groups: number;
  read_full: boolean;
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

// Numbers, not dates: the locale is pinned so a viewer's device never decides it.
const TWO_PLACES = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const TWO_SIGNIFICANT = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 2 });
const num = (value: number) => TWO_PLACES.format(value);
// A difference never prints as 0 unless it is 0: below 0.005, two significant digits.
const diffNum = (value: number) =>
  value !== 0 && Math.abs(value) < 0.005 ? TWO_SIGNIFICANT.format(value) : num(value);

function isComparison(value: unknown): value is Comparison {
  const c = value as Comparison | null;
  return !!c && Array.isArray(c.first) && Array.isArray(c.last) && c.first.length > 0 && c.last.length > 0
    && typeof c.difference === 'number' && typeof c.first_average === 'number' && typeof c.last_average === 'number'
    && !!c.first_tally && !!c.last_tally;
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function sideWords(label: string, side: Attempt[], average: number): string {
  const from = formatGymTimeOfDay(side[0]?.attempted_at);
  const to = formatGymTimeOfDay(side[side.length - 1]?.attempted_at);
  const when = from && to ? ` (${from === to ? from : `${from} to ${to}`})` : '';
  return `${label}${when}: ${side.map((a) => num(a.achieved)).join(', ')} (average ${num(average)}).`;
}

function changeWords(c: Comparison, measure: { unit: string; unitOne?: string }): string {
  const better = c.direction === 'at_most' ? 'lower' : 'higher';
  if (c.reading === 'same') return 'The end matched the start.';
  const way = c.difference > 0 ? 'higher' : 'lower';
  const verdict = c.reading === 'better' ? 'the end was better than the start' : 'the end was not as good as the start';
  const size = Math.abs(c.difference);
  const unit = size === 1 && measure.unitOne ? measure.unitOne : measure.unit;
  return `The last 3 were ${[diffNum(size), unit].filter(Boolean).join(' ')} ${way}. For this measure, ${better} is better, so ${verdict}.`;
}

function ComparisonItem({ c }: { c: Comparison }) {
  const measure = MEASURES[c.metric_kind] ?? { name: c.metric_kind.replaceAll('_', ' '), unit: '' };
  const day = formatGymDayShort(c.gym_day) ?? c.gym_day;
  const label = c.grouped_by === 'recorded_session' ? `Recorded session, ${day}` : `Session attempts on ${day}`;
  const targeted = c.first_tally.targeted + c.last_tally.targeted > 0;
  return (
    <li className="mat-leather rounded-[var(--r-md)] p-[var(--s3)]">
      <p className="t-body font-semibold text-[color:var(--bone-100)]">
        {measure.name} · {label} · {plural(c.attempt_count, 'attempt', 'attempts')}
      </p>
      <p className="t-body mt-[var(--s2)]">{sideWords('First 3', c.first, c.first_average)}</p>
      <p className="t-body">{sideWords('Last 3', c.last, c.last_average)}</p>
      <p className="t-body mt-[var(--s2)]">{changeWords(c, measure)}</p>
      {targeted && (
        <p className="t-body">
          Targets met: first 3, {c.first_tally.met} of {c.first_tally.targeted}; last 3, {c.last_tally.met} of {c.last_tally.targeted}.
        </p>
      )}
      {c.targets_differ && <p className="t-body">Targets were not the same across these attempts.</p>}
      {c.disputed_count > 0 && (
        <p className="t-body">{plural(c.disputed_count, 'attempt', 'attempts')} left out: under dispute.</p>
      )}
      {c.partly_done_count > 0 && (
        <p className="t-body">{c.partly_done_count} partly done, counted as neither met nor missed.</p>
      )}
    </li>
  );
}

export default function SessionStartEndPanel({ athleteId }: { athleteId: string }) {
  const [days, setDays] = useState<number>(60);
  const [result, setResult] = useState<Result | null>(null);
  const requestKey = `${athleteId}|${days}`;

  useEffect(() => {
    const controller = new AbortController();
    const key = `${athleteId}|${days}`;
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/coach/session-start-end?athlete_id=${encodeURIComponent(athleteId)}&days=${days}`,
          { credentials: 'include', signal: controller.signal },
        );
        if (response.status === 403 || response.status === 404) {
          if (!controller.signal.aborted) setResult({ key, failure: 'refused' });
          return;
        }
        if (!response.ok) throw new Error('failed');
        const readout = (await response.json()) as Partial<Readout> | null;
        // An answer of the wrong shape is a failed read, never "not enough attempts".
        if (!readout || !Array.isArray(readout.comparisons) || !readout.comparisons.every(isComparison)) {
          throw new Error('failed');
        }
        if (!controller.signal.aborted) setResult({ key, readout: readout as Readout });
      } catch {
        if (!controller.signal.aborted) setResult({ key, failure: 'failed' });
      }
    })();
    return () => controller.abort();
  }, [athleteId, days]);

  const current = result?.key === requestKey ? result : null;
  let body: ReactNode;
  if (!current) {
    body = <span className="working">Reading session attempts...</span>;
  } else if (current.failure === 'refused') {
    body = <p role="alert" className="t-body">Not shown for this athlete.</p>;
  } else if (current.failure || !current.readout) {
    body = <p role="alert" className="t-body">The start and end of sessions could not be loaded. Try again.</p>;
  } else if (current.readout.comparisons.length === 0) {
    body = (
      <p className="t-body">
        Not enough attempts in one session yet. A comparison needs 6 attempts of one measure in one session.
      </p>
    );
  } else {
    const { comparisons, too_small_groups: tooSmall } = current.readout;
    body = (
      <>
        <ul className="space-y-[var(--s2)]">
          {comparisons.map((c, index) => <ComparisonItem key={index} c={c} />)}
        </ul>
        {tooSmall > 0 && (
          <p className="t-body mt-[var(--s2)]">
            In this period, {tooSmall === 1 ? '1 other measure in a session had' : `${tooSmall} other measures in a session had`} fewer than 6 attempts.
          </p>
        )}
      </>
    );
  }

  return (
    <section aria-labelledby="session-start-end" className="mt-[var(--s6)]">
      <h2 id="session-start-end" className="t-eyebrow">Start and end of a session</h2>
      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
        The first 3 and last 3 attempts logged for one measure in one session, side by side. What changed, not why.
      </p>
      <div className="field my-[var(--s3)] md:max-w-sm">
        <label className="t-label" htmlFor="session-start-end-period">Period</label>
        <select id="session-start-end-period" className="select input--kiosk" value={days}
          onChange={(e) => setDays(Number(e.target.value))}>
          {PERIODS.map((p) => <option key={p} value={p}>Last {p} days</option>)}
        </select>
      </div>
      {body}
      {current?.readout?.read_full && (
        <p className="t-body mt-[var(--s2)]">Only the newest 2,000 session attempts in this period were read, and the oldest session among them was left out.</p>
      )}
    </section>
  );
}
