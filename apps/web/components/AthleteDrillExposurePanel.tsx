'use client';

import { useCallback, useRef, useState } from 'react';
import { apiBase } from '@/lib/apiBase';
import { useRereadOnReturn } from './useRereadOnReturn';
import type { AthleteDrillExposure, ExposureBucket } from '@/src/server/pilot/athleteDrillExposure';

// ONE ATHLETE'S DRILL EXPOSURE, AS RAW TOTALS.
//
// Reads GET coach/athlete-drill-exposure. Shows counts and sums only: no score, no ranking against
// other athletes, no "too much" line. Planned minutes are labelled planned because nothing records
// minutes actually done. Group class sessions are not counted per athlete, and the panel says so,
// because a missing number must not read as a zero.

const CONTEXT_LABELS: Record<string, string> = {
  session: 'Session',
  drill_assignment: 'Drill assignment',
  assessment: 'Assessment',
  film_study: 'Film study',
  open_floor: 'Open floor',
  technical_sparring: 'Technical sparring',
  sparring_games: 'Sparring games',
  sparring_drills: 'Sparring drills',
  open_sparring: 'Open sparring',
};

function repsCell(bucket: ExposureBucket): string {
  if (bucket.sessionsWithReps === 0) return 'not recorded';
  const suffix = bucket.sessionsWithReps < bucket.sessions
    ? ` (${bucket.sessionsWithReps} of ${bucket.sessions} sessions)` : '';
  return `${bucket.reps}${suffix}`;
}

function minutesCell(bucket: ExposureBucket): string {
  if (bucket.sessionsWithPlannedMinutes === 0) return 'not set';
  const suffix = bucket.sessionsWithPlannedMinutes < bucket.sessions
    ? ` (${bucket.sessionsWithPlannedMinutes} of ${bucket.sessions} sessions)` : '';
  return `${bucket.plannedMinutes}${suffix}`;
}

/** A room of the new look hands its sheet over (app/coach/intelligence/RingCorner.module.css) and draws the same words
 *  and the same controls with it. Without one, this is the panel as it always was. */
type Drawn = { readonly [part: string]: string };
const drawnAs = (sheet: Drawn | undefined) => ({
  as: (mine: string, old: string, paper = false) =>
    sheet ? { className: sheet[mine], ...(paper ? { 'data-paper': true } : {}) } : { className: old },
  size: (step: string) => (sheet ? undefined : { fontSize: `var(--t-${step})` }),
});

function BucketTable({ caption, firstColumn, buckets, drawn }: {
  drawn?: Drawn;
  caption: string;
  firstColumn: string;
  buckets: ExposureBucket[];
}) {
  const { as } = drawnAs(drawn);
  // On a phone the new look lays a row out as a grid, and some browsers then stop telling a screen reader that it is one.
  const is = (role: string) => (drawn ? { role } : {});
  return (
    <div {...as('card', 'mt-[var(--s3)] overflow-x-auto', true)}>
      <table {...is('table')} {...as('totals', 'ledger')}>
        <caption {...(drawn ? {} : { className: 'text-left' })}>{caption}</caption>
        <thead {...is('rowgroup')}>
          <tr {...is('row')}>
            <th scope="col" {...is('columnheader')}>{firstColumn}</th>
            <th scope="col" {...is('columnheader')}>Sessions</th>
            <th scope="col" {...is('columnheader')}>Reps</th>
            <th scope="col" {...is('columnheader')}>Planned minutes</th>
          </tr>
        </thead>
        <tbody {...is('rowgroup')}>
          {buckets.map((bucket) => (
            <tr key={bucket.key} {...is('row')}>
              <th scope="row" {...is('rowheader')}>{bucket.label}</th>
              <td {...is('cell')}>{bucket.sessions}</td>
              <td {...is('cell')}>{repsCell(bucket)}</td>
              <td {...is('cell')}>{minutesCell(bucket)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function AthleteDrillExposurePanel({ athleteId, drawn }: { athleteId: string; drawn?: Drawn }) {
  const { as, size } = drawnAs(drawn);
  // `requested` is what the coach asked for (blank = the server's default window); `shown` is what
  // the inputs display, filled from the window the server actually used so a blank input never
  // hides which days the totals cover.
  const [requested, setRequested] = useState({ from: '', to: '' });
  const [shown, setShown] = useState({ from: '', to: '' });
  const [data, setData] = useState<AthleteDrillExposure | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const change = (end: 'from' | 'to', value: string) => {
    const next = { ...shown, [end]: value };
    setShown(next);
    setRequested(next);
    setError(null);
    // Loading starts here rather than in the effect; a new athlete remounts the panel (keyed by
    // athlete on the page), so the first read starts from the initial loading state.
    setLoading(true);
  };

  // The athlete and window the totals on screen were read for. A re-read that fails keeps them
  // (and says so); a read for another athlete or window never leaves the old totals up.
  const dataFor = useRef('');

  // Reads on mount, when the window changes, and when the screen comes back into view (REREAD-4).
  const read = useCallback(async (signal: AbortSignal) => {
    const key = `${athleteId}|${requested.from}|${requested.to}`;
    try {
      const params = new URLSearchParams({ athlete_id: athleteId });
      if (requested.from) params.set('from', requested.from);
      if (requested.to) params.set('to', requested.to);
      const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-drill-exposure?${params}`, {
        credentials: 'include',
        signal,
      });
      const payload = await response.json().catch(() => null);
      if (signal.aborted) return;
      if (!response.ok || !payload?.drillSessions) {
        const message = typeof payload?.error === 'string' ? payload.error : null;
        throw new Error(message ?? 'This athlete’s drill exposure could not be read.');
      }
      dataFor.current = key;
      setData(payload as AthleteDrillExposure);
      setError(null);
      setShown(payload.window);
    } catch (caught) {
      if (signal.aborted) return;
      if (dataFor.current !== key) setData(null);
      setError(caught instanceof Error ? caught.message : 'This athlete’s drill exposure could not be read.');
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [athleteId, requested]);
  useRereadOnReturn(read);

  const sessions = data?.drillSessions;

  return (
    <section aria-labelledby="drill-exposure-heading" {...as('side', 'mt-[var(--s5)]')}>
      <h2 id="drill-exposure-heading" {...as('pad', 't-command')} style={size('lg')}>
        Drill exposure
      </h2>
      <p {...as('scrap', 't-body mt-[var(--s2)]', true)} style={size('sm')}>
        Totals from this athlete&rsquo;s own completed drill assignments and logged rounds. Counts
        only: nothing here scores, ranks or sets a limit.
      </p>

      <div {...as('days', 'mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]', true)}>
        <div className="field">
          <label className="t-label" htmlFor="exposure-from">From</label>
          <input id="exposure-from" type="date" className="input" value={shown.from}
            onChange={(event) => change('from', event.target.value)} />
        </div>
        <div className="field">
          <label className="t-label" htmlFor="exposure-to">To</label>
          <input id="exposure-to" type="date" className="input" value={shown.to}
            onChange={(event) => change('to', event.target.value)} />
        </div>
      </div>

      {error && (
        <div {...as('failed', 'mat-leather mt-[var(--s3)] rounded-[var(--r-md)] p-[var(--s3)]', true)} role="alert">
          <p {...as('first', 't-body font-semibold text-[color:var(--bone-100)]')}>{error}</p>
        </div>
      )}

      {loading && !error && <p {...(drawn ? { className: `working ${drawn.scrap}`, 'data-paper': true } : { className: 'working mt-[var(--s3)]' })}>Reading drill exposure...</p>}

      {!loading && sessions && data && (
        <>
          {sessions.total.sessions === 0 ? (
            <p {...as('card', 't-body mt-[var(--s3)]', true)} data-testid="no-drill-sessions">
              No completed drill sessions recorded in this window.
            </p>
          ) : (
            <>
              <BucketTable drawn={drawn} caption="By contact level" firstColumn="Contact level"
                buckets={[...sessions.byContactLevel, sessions.total]} />
              <BucketTable drawn={drawn} caption="By skill family" firstColumn="Skill family"
                buckets={sessions.bySkillFamily} />
            </>
          )}
          {(sessions.pendingVerification > 0 || sessions.disputedExcluded > 0) && (
            <p {...as('card', 't-body mt-[var(--s2)]', true)} style={size('sm')}>
              {sessions.pendingVerification > 0
                && `${sessions.pendingVerification} counted session(s) are not yet verified by a coach. `}
              {sessions.disputedExcluded > 0
                && `${sessions.disputedExcluded} disputed session(s) are left out.`}
            </p>
          )}

          <h3 {...as('plate', 't-label mt-[var(--s4)]')}>Rounds logged</h3>
          {data.rounds.attempts === 0 ? (
            <p {...as('card', 't-body mt-[var(--s2)]', true)}>No rounds counted in this window.</p>
          ) : (
            <ul {...as('card', 'mt-[var(--s2)] space-y-[var(--s1)]', true)} data-testid="rounds">
              {data.rounds.byContext.map((row) => (
                <li key={row.contextType} {...(drawn ? {} : { className: 't-body' })}>
                  {CONTEXT_LABELS[row.contextType] ?? row.contextType}: {row.rounds} rounds
                  ({row.attempts} {row.attempts === 1 ? 'entry' : 'entries'})
                </li>
              ))}
              <li {...as('first', 't-body font-semibold')}>Total: {data.rounds.total} rounds</li>
            </ul>
          )}
          {data.rounds.disputedExcluded > 0 && (
            <p {...as('card', 't-body mt-[var(--s2)]', true)} style={size('sm')} data-testid="rounds-disputed">
              {data.rounds.disputedExcluded} disputed round {data.rounds.disputedExcluded === 1 ? 'entry is' : 'entries are'} left out.
            </p>
          )}

          <p {...as('scrap', 't-body mt-[var(--s3)]', true)} style={size('sm')} data-testid="group-sessions-note">
            Group class sessions are not included: a class run records how many athletes were
            there, not which ones.
          </p>
        </>
      )}
    </section>
  );
}
