'use client';

import { useCallback, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDay } from '@/src/lib/gymTime';
import { useRereadOnReturn } from './useRereadOnReturn';

/*
 * Between two tests, for ONE athlete (lane ADAPT-1, CAP-D-009; docs/current/ADAPT1_PLAN.md):
 * each physical test the athlete repeated, one result beside the next, and the training
 * recorded in the days between (register, attempts logged, holds, rest and away marks), from
 * GET /api/pilot/coach/retest-training. Side by side as recorded: no verdict, score, label,
 * better/worse word or claim that training caused a difference; a part that could not be read
 * says so and never shows zero. Mounted by app/coach/assessments/page.tsx, keyed by athlete.
 */

interface Result { administered_on: string; value: number; shuttle: number | null; method: string | null }
type Difference = { kind: 'more' | 'less'; amount: number } | { kind: 'same' | 'not_compared' | 'not_computed' };
type Part<T> = { status: 'read'; value: T } | { status: 'unavailable' | 'not_on_roster' };
interface Between {
  first_day: string;
  last_day: string;
  days: number;
  register: Part<{ present: number; absent: number; excused: number }>;
  attempts: Part<{ total: number; by_measure: { metric_kind: string; count: number }[] }>;
  holds: Part<{ scope: string; first_day: string; last_day: string | null }[]>;
  rest_marks: Part<{ kind: string; first_day: string; last_day: string }[]>;
}
interface Pair { earlier: Result; later: Result; difference: Difference; between: Between | null }
interface Group {
  protocol_id: string;
  test_name: string;
  kind: 'jump' | 'shuttle' | 'timed' | 'mobility';
  side: 'left' | 'right' | 'none';
  unit: string;
  results: number;
  pairs: Pair[];
}
interface Payload { athlete_id: string; groups: Group[]; truncated: boolean }

async function fetchRetest(athleteId: string, signal?: AbortSignal): Promise<Payload | null> {
  try {
    const response = await fetch(
      `${apiBase()}/api/pilot/coach/retest-training?athlete_id=${encodeURIComponent(athleteId)}`,
      { method: 'GET', credentials: 'include', signal },
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as Partial<Payload>;
    if (payload.athlete_id !== athleteId || !Array.isArray(payload.groups)) return null;
    return { athlete_id: athleteId, groups: payload.groups, truncated: payload.truncated === true };
  } catch {
    return null;
  }
}

const SIDE_TITLE: Record<Group['side'], string> = { left: ', left', right: ', right', none: '' };
/** The 505's side is the turning foot (ATHL-1's words, AthleticismTestsPanel). */
const TURN_TITLE: Record<Group['side'], string> = { left: ', turning off the left foot', right: ', turning off the right foot', none: '' };
const sideTitle = (g: Group) => (g.kind === 'timed' ? TURN_TITLE : SIDE_TITLE)[g.side];
/** The fixed method choices (assessmentResults TIMING_METHODS, mobilityTests MOBILITY_METHODS). */
const METHOD_WORDS: Record<string, string> = {
  phone_app: 'phone timing app', stopwatch: 'stopwatch', timing_gates: 'timing gates', goniometer: 'goniometer',
  phone_angle_app: 'phone angle app', tape_measure: 'tape measure', by_eye: 'by eye', other: 'other',
};
const UNIT_WORDS: Record<string, string> = { cm: 'cm', s: 's', deg: 'degrees' };
const MEASURE_WORDS: Record<string, string> = {
  reps: 'reps', time_seconds: 'time', distance_m: 'distance', load_kg: 'load', rounds: 'rounds', hold_seconds: 'hold time',
};
/** conditioning_only: an older hold type the app recorded but never acted on (trainingHolds.ts
 *  OPERATIONAL_TRAINING_HOLD_SCOPES; the admin waiver page's words). */
const HOLD_WORDS: Record<string, string> = {
  all_training: 'Hold on all training',
  contact_only: 'Hold on contact work',
  conditioning_only: 'Hold, conditioning only (recorded; the app does not act on this hold type)',
};
const MARK_WORDS: Record<string, string> = { rest: 'Rest', away: 'Away' };
const NOT_READ = 'Could not be read.';

const day = (iso: string) => formatGymDay(iso) ?? iso;
const span = (first: string, last: string) => (first === last ? day(first) : `${day(first)} to ${day(last)}`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function amount(value: number, unit: string): string {
  const words = UNIT_WORDS[unit] ?? unit;
  return unit === 's' ? `${value.toFixed(2)} ${words}` : `${value} ${words}`;
}

function resultText(group: Group, r: Result): string {
  if (group.kind === 'shuttle') return `level ${r.value}, shuttle ${r.shuttle ?? '?'}`;
  return amount(r.value, group.unit);
}

function differenceText(group: Group, pair: Pair): string {
  const on = day(pair.earlier.administered_on);
  const d = pair.difference;
  if (d.kind === 'more' || d.kind === 'less') return `${amount(d.amount, group.unit)} ${d.kind} than on ${on}.`;
  if (d.kind === 'same') return `The same as on ${on}.`;
  if (d.kind === 'not_compared') {
    // A blank method is unknown, not different (retestTraining.ts differenceBetween).
    const earlier = pair.earlier.method?.trim() ? pair.earlier.method : null;
    const later = pair.later.method?.trim() ? pair.later.method : null;
    if (!earlier || !later) {
      const which = earlier ? 'the later result' : later ? 'the earlier result' : 'either result';
      return `No method recorded for ${which}, so not compared.`;
    }
    return `Taken another way on ${on} (${METHOD_WORDS[earlier] ?? earlier}), so not compared.`;
  }
  return 'No difference is worked out for this test; both results are shown as recorded.';
}

function betweenLines(b: Between): string[] {
  const lines: string[] = [];
  if (b.register.status !== 'read') lines.push(`Register: ${NOT_READ}`);
  else {
    const { present, absent, excused } = b.register.value;
    lines.push(present + absent + excused === 0
      ? 'No register marks in these days.'
      : `Register: present on ${plural(present, 'day')}, absent on ${absent}, excused on ${excused}.`);
  }
  if (b.attempts.status !== 'read') lines.push(`Attempts: ${NOT_READ}`);
  else if (b.attempts.value.total === 0) lines.push('No attempts logged in these days.');
  else {
    const parts = b.attempts.value.by_measure.map((m) => `${MEASURE_WORDS[m.metric_kind] ?? m.metric_kind} ${m.count}`).join(', ');
    lines.push(`${plural(b.attempts.value.total, 'attempt')} logged (${parts}).`);
  }
  if (b.holds.status !== 'read') lines.push(`Holds: ${NOT_READ}`);
  else if (b.holds.value.length === 0) lines.push('No holds in these days.');
  else {
    for (const h of b.holds.value) {
      const what = HOLD_WORDS[h.scope] ?? `Hold (${h.scope})`;
      lines.push(h.last_day ? `${what}, ${span(h.first_day, h.last_day)}.` : `${what}, from ${day(h.first_day)}, still on.`);
    }
  }
  if (b.rest_marks.status === 'not_on_roster') lines.push('Rest and away marks are not shown for an athlete who is no longer on the gym\'s roster.');
  else if (b.rest_marks.status !== 'read') lines.push(`Rest and away marks: ${NOT_READ}`);
  else if (b.rest_marks.value.length === 0) lines.push('No rest or away marks in these days.');
  else for (const m of b.rest_marks.value) lines.push(`${MARK_WORDS[m.kind] ?? m.kind}, ${span(m.first_day, m.last_day)}.`);
  return lines;
}

export default function RetestTrainingPanel({ athleteId, athleteName, revision = 0 }: {
  athleteId: string;
  athleteName: string;
  /** The page counts the tests it knows were just saved; a new count reads again. */
  revision?: number;
}) {
  // Each answer remembers whose it is; one athlete's record is never drawn while another is chosen
  // (the page also keys the panel).
  const [answer, setAnswer] = useState<{ athleteId: string; payload: Payload | null } | null>(null);

  // Reads on mount, when the screen comes back into view, and when `revision` changes (a test
  // was just saved on this page). An answer for another athlete, or an older read, is dropped.
  const read = useCallback(async (signal: AbortSignal) => {
    const payload = await fetchRetest(athleteId, signal);
    if (signal.aborted) return;
    setAnswer({ athleteId, payload });
  }, [athleteId, revision]); // eslint-disable-line react-hooks/exhaustive-deps -- revision is the re-read trigger
  useRereadOnReturn(read);

  const current = answer && answer.athleteId === athleteId ? answer : null;
  const loadState: 'loading' | 'loaded' | 'unavailable' = !current ? 'loading' : current.payload ? 'loaded' : 'unavailable';
  const data = current?.payload ?? null;

  const muted = 'text-[color:var(--bone-300)]';
  const repeated = data?.groups.filter((g) => g.pairs.length > 0) ?? [];
  const once = data?.groups.filter((g) => g.pairs.length === 0) ?? [];

  return (
    <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]" aria-labelledby="retest-heading">
      <h2 id="retest-heading" className="t-eyebrow">{`Between two tests${athleteName ? ` for ${athleteName}` : ''}`}</h2>
      <p className="t-body">
        Each physical test this athlete has repeated: one result beside the next, and the training recorded in the
        days between, side by side as recorded.
      </p>
      <p className={`t-body ${muted}`}>
        No reliability, smallest real change or retest interval is established for these tests here, so a difference
        is shown as recorded and is not called an improvement or a drop. Nothing here says the training caused it.
      </p>
      {loadState === 'loading' && <p className="t-body">Loading tests and training...</p>}
      {loadState === 'unavailable' && (
        <p role="alert" className="t-body text-[color:var(--restricted-ink)]">
          Tests and the training between them could not be read. Refresh to try again.
        </p>
      )}
      {loadState === 'loaded' && data && (
        <>
          {data.truncated && <p className={`t-body ${muted}`}>Older results exist and are not shown here.</p>}
          {repeated.length === 0 && (
            <p className={`t-body ${muted}`}>No physical test repeated yet. A pair needs the same test done twice.</p>
          )}
          {repeated.map((group) => (
            <div key={`${group.protocol_id}|${group.side}|${group.unit}`} data-testid="retest-group">
              <h3 className="t-label">{group.test_name}{sideTitle(group)}</h3>
              <ul className="mt-[var(--s1)] space-y-[var(--s3)]">
                {group.pairs.map((pair, index) => (
                  <li key={`${pair.later.administered_on}|${index}`}>
                    <p className="t-body">
                      {day(pair.later.administered_on)}: <span className="font-semibold">{resultText(group, pair.later)}</span>
                      {' · '}{day(pair.earlier.administered_on)}: <span className="font-semibold">{resultText(group, pair.earlier)}</span>
                    </p>
                    <p className={`t-body ${muted}`}>{differenceText(group, pair)}</p>
                    {pair.between ? (
                      <div className="mt-[var(--s1)]">
                        <p className="t-label">
                          {`Between: ${span(pair.between.first_day, pair.between.last_day)} (${plural(pair.between.days, 'day')})`}
                        </p>
                        <ul className="t-body">
                          {betweenLines(pair.between).map((line, i) => <li key={i}>{line}</li>)}
                        </ul>
                      </div>
                    ) : (
                      <p className={`t-body ${muted}`}>
                        {pair.earlier.administered_on === pair.later.administered_on ? 'Same day, no days between.' : 'Next day, no days between.'}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {once.length > 0 && (
            <p className={`t-body ${muted}`}>
              {`Done once so far: ${once.map((g) => `${g.test_name}${sideTitle(g)}`).join('; ')}.`}
            </p>
          )}
        </>
      )}
    </section>
  );
}
