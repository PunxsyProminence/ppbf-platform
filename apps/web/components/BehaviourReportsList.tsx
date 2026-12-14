'use client';

import { useEffect, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDateTime } from '@/src/lib/gymTime';
import { roleWords } from '@/src/shared/roleWords';

/*
 * ONE ATHLETE'S BEHAVIOUR REPORTS, READ ONLY (lane REC, REC-2; plan #2394,
 * Overwatch GO Q2 A).
 *
 * What coaches reported this athlete did, from GET
 * /api/pilot/coach/behaviour-observations?athleteId= (staff only: the route's
 * OBSERVATION_ROLES and access check; OD-2026-10-17-022 ruling 2, "A: Staff
 * only", quoted in the route as Jason 2026-10-18 Q2). Reports are logged
 * through the sampled window on the class screen (OD-2026-11-21-004 LL-Q1);
 * nothing here writes one.
 *
 * Drawn as written, never evaluated: no tier, label, count toward a bar or bar
 * (LL-Q2 A; PATTERN-1 Q6 A). Not drawn: the observer's account id, the
 * episode, session and task-context keys, and the source quality.
 *
 * A failed read says so and is never "no reports". An answer naming another
 * athlete, or a row that is not a report, is not shown at all. The route
 * leaves out the taps of a sampled window still open (listBehaviourObservations),
 * so an empty list is "none to show", never "none recorded".
 */

/** listBehaviourObservations' default limit (behaviourObservations.ts), which the route uses: it returns at most this many rows, replaced versions included. */
const REPORT_LIMIT = 200;

type Row = Record<string, unknown>;
type Read =
  | { state: 'loading' }
  | { state: 'loaded'; rows: Row[] }
  | { state: 'not_shown' }
  | { state: 'unavailable' };

const isObject = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const humanize = (value: string) => value.replace(/_/g, ' ');

// The words the sampled window offers for a task (BehaviourSampleWindow.tsx TASKS).
const TASK_WORDS: Readonly<Record<string, string>> = { controlled: 'Controlled', constrained_live: 'Constrained live', live: 'Live' };
// PROPOSED words for whose doing it was (patterns/types.ts AttributionTarget) and how sure the coach was.
const CAUSE_WORDS: Readonly<Record<string, string>> = {
  athlete: 'The athlete',
  coach_cue: 'The coach’s cue',
  task_design: 'How the task was set',
  partner_role: 'The partner’s role',
  environment: 'The surroundings',
  equipment: 'The equipment',
};
const CERTAINTY_WORDS: Readonly<Record<string, string>> = { stated: 'said for sure', probable: 'probably', uncertain: 'not sure' };

/** A known code's words; an unknown one as written, never blank. */
function wordFor(words: Readonly<Record<string, string>>, value: unknown): string {
  const code = text(value);
  return Object.prototype.hasOwnProperty.call(words, code) ? words[code] : humanize(code) || 'Not recorded';
}

function cause(row: Row): string {
  if (row.attribution_target === 'unresolved') return 'Cause not said';
  return `Cause: ${wordFor(CAUSE_WORDS, row.attribution_target)} (${wordFor(CERTAINTY_WORDS, row.attribution_certainty)})`;
}

export default function BehaviourReportsList({ athleteId }: { athleteId: string }) {
  // Held with the athlete it is about: another athlete's answer is never drawn, even while this one loads.
  const [held, setHeld] = useState<{ athleteId: string; read: Read } | null>(null);
  const read: Read = held !== null && held.athleteId === athleteId ? held.read : { state: 'loading' };

  useEffect(() => {
    const controller = new AbortController();
    const settle = (next: Read) => {
      if (!controller.signal.aborted) setHeld({ athleteId, read: next });
    };
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/coach/behaviour-observations?athleteId=${encodeURIComponent(athleteId)}`,
          { credentials: 'include', signal: controller.signal },
        );
        // The route answers an athlete the caller may not reach exactly as one that does not exist.
        if (response.status === 403 || response.status === 404) return settle({ state: 'not_shown' });
        if (!response.ok) throw new Error('read');
        const payload: unknown = await response.json();
        if (!isObject(payload) || !Array.isArray(payload.observations)) throw new Error('read');
        const rows: unknown[] = payload.observations;
        const valid = rows.every((row) => isObject(row) && typeof row.observation_id === 'string' && row.athlete_id === athleteId);
        if (!valid) throw new Error('read');
        settle({ state: 'loaded', rows: rows as Row[] });
      } catch {
        settle({ state: 'unavailable' });
      }
    })();
    return () => controller.abort();
  }, [athleteId]);

  let body: React.ReactNode;
  if (read.state === 'loading') body = <p className="t-body">Loading behaviour reports…</p>;
  else if (read.state === 'not_shown') {
    body = <p role="alert" className="t-body text-[color:var(--restricted-ink)]">Behaviour reports could not be shown for this athlete.</p>;
  } else if (read.state === 'unavailable') {
    body = <p role="alert" className="t-body text-[color:var(--restricted-ink)]">Behaviour reports could not be loaded. Try again.</p>;
  } else if (read.rows.length === 0) {
    body = <p className="t-body text-[color:var(--bone-300)]">No behaviour reports to show.</p>;
  } else {
    // A writer's later report of the same moment replaces their first (the
    // database lets only the same account revise); only the newer one is listed.
    const replaced = new Set(read.rows.map((row) => text(row.supersedes_observation_id)).filter(Boolean));
    const shown = read.rows.filter((row) => !replaced.has(text(row.observation_id)));
    body = (
      <>
        {/* Counted on the rows read, not the rows listed: replaced versions are among the 200. */}
        {read.rows.length >= REPORT_LIMIT ? <p className="t-body">Only the newest {REPORT_LIMIT} reports were read; older ones are not listed.</p> : null}
        <ul className="space-y-[var(--s3)]">
          {shown.map((row) => (
            <li key={text(row.observation_id)} className="space-y-[var(--s1)]">
              <p className="t-body">
                <span className="font-semibold">{text(row.behaviour_label) || 'Unnamed behaviour'}</span>
                {' · '}{formatGymDateTime(text(row.observed_at)) ?? 'Time not recorded'}
                {' · '}<span className="font-semibold">{row.polarity === 'occurrence' ? 'Shown' : row.polarity === 'counterexample' ? 'Not shown' : wordFor({}, row.polarity)}</span>
              </p>
              <p className="t-body">Task: {wordFor(TASK_WORDS, row.task_constraint)} · {cause(row)}</p>
              {text(row.note).trim() ? <p className="t-body text-[color:var(--bone-300)]">{text(row.note)}</p> : null}
              <p className="t-body text-[color:var(--bone-300)]">
                Written by: {roleWords(text(row.author_role)) || 'Not recorded'}
                {text(row.supersedes_observation_id) ? ' · Changed later by the person who wrote it' : ''}
              </p>
            </li>
          ))}
        </ul>
      </>
    );
  }

  return (
    <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s3)]" aria-labelledby="passbook-behaviour-reports">
      <h2 id="passbook-behaviour-reports" className="t-eyebrow">Behaviour reports</h2>
      {body}
    </section>
  );
}
