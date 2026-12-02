'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

import AdultPathwayPanel, {
  type PathwayStageOption,
  groupStagesBySegment,
  pathwaySegmentLabel,
  pathwayStageLabel,
} from '@/components/AdultPathwayPanel';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { goalSetForStage } from '@/src/shared/adultPathwayStages';
import BackHome from '@/components/BackHome';

// The pathway: this gym's stages on the Backbone spine (Jason 2026-10-24,
// D1), and the goals a coach checks off under T1, T2, AM1 and AM2 (D2).
//
// Each athlete this coach may open (the pathway route's accessible_athletes,
// so a coach sees their own and covered athletes, an admin the whole gym)
// gets a closed AdultPathwayPanel: the stage and lane a coach placed them on,
// and the goals a coach has ticked. Below, the stage list as the gym's
// catalog holds it. Nothing on this page moves anyone up, and nothing here is
// worked out from hours or levels (OD-2026-10-04-002).

interface RosterAthlete { athlete_id: string; full_name?: string }

/** The route's per-call cap (MAX_ROSTER_IDS in its route.ts). */
const ROSTER_BATCH = 1000;
const ENDPOINT = '/api/pilot/coach/adult-pathway';

function useRoster(): { roster: RosterAthlete[] | null; failed: boolean } {
  const [roster, setRoster] = useState<RosterAthlete[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(`${apiBase()}/api/pilot/athletes/list`, { method: 'GET', credentials: 'include' });
        const payload = res.ok ? ((await res.json()) as { items?: unknown } | null) : null;
        if (!payload || !Array.isArray(payload.items)) throw new Error('roster');
        const all = payload.items as RosterAthlete[];
        // The route takes at most ROSTER_BATCH ids per call; a large gym is
        // asked in batches rather than failing as "could not be loaded".
        const ids = new Set<string>();
        for (let i = 0; i < all.length; i += ROSTER_BATCH) {
          const allowedRes = await fetch(`${apiBase()}${ENDPOINT}`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              action: 'accessible_athletes',
              athlete_ids: all.slice(i, i + ROSTER_BATCH).map((a) => a.athlete_id),
            }),
          });
          const allowed = allowedRes.ok ? ((await allowedRes.json()) as { athlete_ids?: unknown } | null) : null;
          if (!allowed || !Array.isArray(allowed.athlete_ids)) throw new Error('roster');
          for (const id of allowed.athlete_ids as string[]) ids.add(id);
        }
        setRoster(all.filter((a) => ids.has(a.athlete_id)));
      } catch {
        // A roster that could not be read is never shown as "no athletes".
        setFailed(true);
      }
    })();
  }, []);
  return { roster, failed };
}

function useStages(): { stages: PathwayStageOption[] | null; failed: boolean } {
  const [stages, setStages] = useState<PathwayStageOption[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(`${apiBase()}${ENDPOINT}`, { method: 'GET', credentials: 'include' });
        const payload = res.ok ? ((await res.json()) as { stages?: unknown } | null) : null;
        if (!payload || !Array.isArray(payload.stages)) throw new Error('stages');
        setStages(payload.stages as PathwayStageOption[]);
      } catch {
        // A list that could not be read is never shown as "no stages".
        setFailed(true);
      }
    })();
  }, []);
  return { stages, failed };
}

function StageList() {
  const { stages, failed } = useStages();
  if (failed) {
    return <p className="t-body mt-[var(--s3)]" role="alert">The stage list could not be loaded. Reload to try again.</p>;
  }
  if (stages === null) return <p className="t-body mt-[var(--s3)]" role="status">Loading the stages…</p>;
  if (stages.length === 0) return <p className="t-body mt-[var(--s3)]">This gym&apos;s stage list is not loaded yet.</p>;
  return (
    <div className="mt-[var(--s3)] space-y-[var(--s5)]" data-pathway-ladder="">
      {groupStagesBySegment(stages).map((group) => (
        <section key={group.stages[0].stage_key} aria-label={pathwaySegmentLabel(group.segment)}>
          <h3 className="t-eyebrow">{pathwaySegmentLabel(group.segment)}</h3>
          <ol className="mt-[var(--s2)] space-y-[var(--s3)]">
            {group.stages.map((stage) => {
              const goals = goalSetForStage(stage.stage_key)?.goals ?? null;
              return (
                <li key={stage.stage_key} className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)]">
                  <h4 className="t-command text-[length:var(--t-lg)]">{pathwayStageLabel(stage)}</h4>
                  {goals ? (
                    <>
                      <h5 className="t-eyebrow mt-[var(--s4)]">Checkpoints a coach confirms</h5>
                      <ul className="mt-[var(--s2)] list-disc space-y-[var(--s1)] pl-[var(--s5)]">
                        {goals.map((goal) => (
                          <li key={goal.key} className="t-body text-[color:var(--bone-200)]">{goal.text}</li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}

function CoachAdultPathway() {
  const { roster, failed } = useRoster();
  return (
    <main className="room room--office min-h-screen bg-[var(--hide-950)] px-[var(--s5)] py-[var(--s6)] text-[color:var(--bone-200)]">
      <div className="mx-auto max-w-5xl">
        <header className="border-b-[3px] border-[color:var(--brass-700)] pb-[var(--s5)]">
          <p className="t-eyebrow">Coach</p>
          <h1 className="t-command mt-[var(--s3)] text-[length:var(--t-2xl)]">Pathway</h1>
          <div className="mt-[var(--s3)]"><BackHome /></div>
          <Link href="/coach/cohorts" className="btn btn--ghost mt-[var(--s4)]">
            Back to cohorts
          </Link>
        </header>

        <section className="mt-[var(--s6)]" aria-labelledby="pathway-athletes">
          <h2 id="pathway-athletes" className="t-command text-[length:var(--t-lg)]">Athletes</h2>
          {failed ? (
            <p className="t-body mt-[var(--s3)]" role="alert">Your roster could not be loaded. Reload to try again.</p>
          ) : roster === null ? (
            <p className="t-body mt-[var(--s3)]" role="status">Loading your roster…</p>
          ) : roster.length === 0 ? (
            <p className="t-body mt-[var(--s3)]">No athletes you can open.</p>
          ) : (
            <ul className="mt-[var(--s3)] space-y-[var(--s3)]" data-pathway-roster="">
              {roster.map((athlete) => (
                <li key={athlete.athlete_id} className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
                  <span className="t-body font-semibold text-[color:var(--bone-100)]">
                    {athlete.full_name || athlete.athlete_id}
                  </span>
                  <AdultPathwayPanel athleteId={athlete.athlete_id} athleteName={athlete.full_name || athlete.athlete_id} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <h2 className="t-command mt-[var(--s6)] text-[length:var(--t-lg)]">The stages</h2>
        <StageList />
      </div>
    </main>
  );
}

export default function CoachAdultPathwayPage() {
  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <CoachAdultPathway />
    </RoleSessionGate>
  );
}
