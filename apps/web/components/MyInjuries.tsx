'use client';

import { useCallback, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { useRereadOnReturn } from './useRereadOnReturn';
import { formatGymDateNumeric } from '@/src/lib/gymTime';

/**
 * The athlete's injury record, read-only, for the athlete (no athleteId: the
 * route uses the signed-in athlete) and for a linked guardian (athleteId of
 * the child). Owner decision 2026-10-04. It shows only what
 * /api/pilot/athlete/injuries sends -- no staff note ever reaches this
 * audience -- and a failed read says so instead of reading as "no injuries".
 */

interface FamilyInjury {
  injury_id: string;
  injury_date: string;
  body_area: string;
  injury_type: string;
  context: string;
  reported_by: string;
  expected_return_date: string | null;
  returned_on: string | null;
}

const TYPES: Record<string, string> = {
  sprain_strain: 'Sprain / strain', cut: 'Cut', fracture: 'Fracture', head_injury: 'Head injury', other: 'Other',
};
const REPORTED_BY: Record<string, string> = {
  athlete: 'Reported by the athlete', parent_guardian: 'Reported by a parent or guardian',
  coach_observed: 'Seen by a coach', clinician: 'Stated by a clinician',
};

function words(value: string): string {
  const text = value.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function day(value: string): string {
  return formatGymDateNumeric(`${value.slice(0, 10)}T12:00:00Z`) ?? value;
}

export default function MyInjuries({ athleteId }: { readonly athleteId?: string }) {
  const [injuries, setInjuries] = useState<FamilyInjury[] | null>(null);
  const [failed, setFailed] = useState(false);

  // Each read is for one athlete; a parent page mounts one per child. A new
  // athleteId makes a new read, and the hook drops the old person's late answer.
  // Read again when the screen comes back into view (REREAD-1).
  const read = useCallback(async (signal: AbortSignal) => {
    const query = athleteId ? `?athlete_id=${encodeURIComponent(athleteId)}` : '';
    try {
      const res = await fetch(`${apiBase()}/api/pilot/athlete/injuries${query}`, { credentials: 'include', signal });
      const payload = res.ok ? ((await res.json()) as { injuries?: unknown } | null) : null;
      if (signal.aborted) return;
      if (!payload || !Array.isArray(payload.injuries)) throw new Error('unreadable');
      setInjuries(payload.injuries as FamilyInjury[]);
      setFailed(false);
    } catch {
      if (!signal.aborted) setFailed(true);
    }
  }, [athleteId]);
  useRereadOnReturn(read);

  return (
    <section aria-label="Injury record" className="mt-[var(--s4)]">
      <p className="t-label">Injury record</p>
      {failed ? (
        <p className="t-body mt-[var(--s2)]">The injury record could not be read right now. Ask your coach.</p>
      ) : injuries === null ? (
        <p className="working mt-[var(--s2)]">Loading...</p>
      ) : injuries.length === 0 ? (
        <p className="t-body mt-[var(--s2)]">No injuries on record.</p>
      ) : (
        <ul className="mt-[var(--s2)] flex flex-col gap-[var(--s2)]">
          {injuries.map((i) => (
            /* The rows speak in the design system's voices, not raw sizes
               and colours: body for what happened, muted for who reported it
               and when the athlete is expected back. The raw --bone-400 this
               line carried was written for leather and read 2.11:1 to 1.74:1
               on the parent Safety page's paper (AS9-5, Overwatch Q-D = A);
               .t-muted is restated in ink for paper and canvas and stays bone
               on the athlete's dark floor. Both pages that draw this list are
               kiosk surfaces, where the floor lifts both voices to --t-md. */
            <li key={i.injury_id} className="t-body">
              <p>
                {day(i.injury_date)} · {words(i.body_area)} · {TYPES[i.injury_type] ?? words(i.injury_type)} ·{' '}
                {i.context === 'competition' ? 'Competition' : 'Training'}
              </p>
              <p className="t-muted">
                {REPORTED_BY[i.reported_by] ?? words(i.reported_by)}
                {i.returned_on
                  ? ` · Back ${day(i.returned_on)}`
                  : i.expected_return_date
                    ? ` · Expected back ${day(i.expected_return_date)}`
                    : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
