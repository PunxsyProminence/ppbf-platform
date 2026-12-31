'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

import { apiBase } from '@/lib/apiBase';
import { usePilotSession } from '@/components/usePilotSession';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';

import s from '../../organizations/CircuitMap.module.css';

interface CountMetric {
  status: 'available' | 'unavailable' | 'insufficient_data';
  count: number | null;
}

interface BoardSummary {
  activeAthletes: CountMetric;
  trainingSessions30Days: CountMetric;
  coachReviews30Days: CountMetric;
}

interface GymOverviewRow {
  organizationId: string;
  organizationName: string;
  status: string;
  board: BoardSummary | null;
  /** SHADOW use in 30 days, floored by the route (lane W5-BUG, B4): a count from 5 up, otherwise suppressed. */
  shadowUses?: unknown;
  capabilityCount: number;
  trackAssignmentCount: number;
  error?: string;
}

function metricLabel(metric: CountMetric | undefined): string {
  if (!metric) {
    return 'No data yet';
  }
  if (metric.status === 'available') {
    return String(metric.count);
  }
  if (metric.status === 'insufficient_data') {
    return 'Suppressed';
  }
  return 'No data yet';
}

// SHADOW Uses (lane W5-BUG, B4). The route floors the count; this reads only a count from 5 up or
// "Suppressed", and a missing or malformed figure as "No data yet", never as a number or a zero.
function shadowUsesLabel(value: unknown): string {
  if (!value || typeof value !== 'object') return 'No data yet';
  const metric = value as Record<string, unknown>;
  if (metric.status === 'insufficient_data' && metric.count === null) return 'Suppressed';
  if (metric.status === 'available' && Number.isInteger(metric.count) && (metric.count as number) >= 5) {
    return String(metric.count);
  }
  return 'No data yet';
}

/** A figure on a gym's plaque: a number on its plate, and a word where there is no number to read. */
function Figure({ says }: { says: string }) {
  return <span className={/^\d/.test(says) ? s.figure : `${s.figure} ${s.taped}`}>{says}</span>;
}

export default function PlatformOverview() {
  const wall = useRoomLook('allGyms') === 'new';
  const session = usePilotSession();
  const isMicrosoftSession = session.authProvider === 'microsoft';
  const authChecked = !session.loading;
  const hasPlatformAccess = isMicrosoftSession && session.role === 'platform_owner';

  const [gyms, setGyms] = useState<GymOverviewRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    if (!hasPlatformAccess) {
      return;
    }
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/platform/overview`, { credentials: 'include' });
        if (!response.ok) {
          setLoadError('Failed to load gyms overview');
          return;
        }
        const data = (await response.json()) as { gyms?: GymOverviewRow[] };
        setGyms(data.gyms ?? []);
      } catch {
        setLoadError('Failed to load gyms overview');
      } finally {
        setLoading(false);
      }
    })();
  }, [hasPlatformAccess]);

  if (!authChecked) {
    return (
      <main className="room room--office room--lit-center grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
        <p className="t-eyebrow">Loading...</p>
      </main>
    );
  }

  if (!hasPlatformAccess) {
    return (
      <main className="room room--office room--lit-center grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
        <div
          data-paper={wall ? true : undefined}
          className={wall ? `${s.away} text-center` : 'mat-leather mx-auto max-w-2xl space-y-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s6)] text-center'}
        >
          <p className="t-eyebrow">Access Denied</p>
          <h1 className="t-command" style={{ fontSize: 'var(--t-xl)' }}>Platform Owner Access Required</h1>
          {/* A platform owner not signed in with Microsoft is refused at Omega
              too, so their way forward is Sign In, not a second refusal. */}
          {session.role === 'platform_owner' ? (
            <Link href="/login" className="btn">
              Sign In With Microsoft
            </Link>
          ) : (
            <BackHome />
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="room room--office min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
      <div className={wall ? s.map : 'mx-auto w-full max-w-5xl space-y-[var(--s6)] px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]'}>
        <header
          data-paper={wall ? true : undefined}
          className={wall ? s.title : 'mat-leather space-y-[var(--s4)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]'}
        >
          <p className="t-eyebrow">Platform Desk</p>
          <h1 className="t-command" style={wall ? undefined : { fontSize: 'var(--t-xl)' }}>All Gyms Overview</h1>
          <p className="t-body">
            Every gym on the platform, one row each. Aggregate operational figures only.
          </p>
          <Link href="/admin/platform" className="btn btn--ghost">
            Omega
          </Link>
        </header>

        {loading && <p data-paper={wall ? true : undefined} className={wall ? s.slip : 't-muted'}>Loading...</p>}
        {loadError && (
          <p role="alert" className="alert alert--warning">
            <span className="alert-icon">▲</span>
            <span className="alert-msg">{loadError}</span>
          </p>
        )}

        {!loading && !loadError && (
          <div className={wall ? undefined : 'mat-leather overflow-x-auto rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)]'}>
            <table className={wall ? s.circuit : 'w-full min-w-[720px] text-left text-[length:var(--t-sm)]'}>
              <thead>
                <tr className="border-b border-[color:rgb(var(--brass-400-rgb)_/_.28)]">
                  <th className="t-label px-[var(--s4)] py-[var(--s4)]">Gym</th>
                  <th className="t-label px-[var(--s4)] py-[var(--s4)]">Status</th>
                  <th className="t-label px-[var(--s4)] py-[var(--s4)]">Active Athletes</th>
                  <th className="t-label px-[var(--s4)] py-[var(--s4)]">Sessions (30d)</th>
                  <th className="t-label px-[var(--s4)] py-[var(--s4)]">Coach Reviews (30d)</th>
                  <th className="t-label px-[var(--s4)] py-[var(--s4)]">SHADOW Uses (30d)</th>
                  <th className="t-label px-[var(--s4)] py-[var(--s4)]">Marked In Record</th>
                </tr>
              </thead>
              <tbody>
                {gyms.map((gym) => (
                  wall ? (
                    <tr key={gym.organizationId} className={gym.status === 'active' ? s.plaque : `${s.plaque} ${s.idle}`}>
                      <td className={s.name}>{gym.organizationName}</td>
                      <td className={s.standing}>{gym.status}</td>
                      {gym.error ? (
                        <td className={s.failed} colSpan={4}>
                          <span className={`${s.figure} ${s.taped}`}><span><span aria-hidden>▲</span> {gym.error}</span></span>
                        </td>
                      ) : (
                        <>
                          <td data-label="Active Athletes"><Figure says={metricLabel(gym.board?.activeAthletes)} /></td>
                          <td data-label="Sessions (30d)"><Figure says={metricLabel(gym.board?.trainingSessions30Days)} /></td>
                          <td data-label="Coach Reviews (30d)"><Figure says={metricLabel(gym.board?.coachReviews30Days)} /></td>
                          <td data-label="SHADOW Uses (30d)"><Figure says={shadowUsesLabel(gym.shadowUses)} /></td>
                        </>
                      )}
                      <td data-label="Marked In Record"><Figure says={String(gym.capabilityCount)} /></td>
                    </tr>
                  ) : (
                  <tr key={gym.organizationId} className="border-b border-[color:var(--hide-700)] last:border-0">
                    <td className="px-[var(--s4)] py-[var(--s4)] font-semibold text-[color:var(--bone-100)]">{gym.organizationName}</td>
                    <td className="t-data px-[var(--s4)] py-[var(--s4)] uppercase">{gym.status}</td>
                    {gym.error ? (
                      <td className="px-[var(--s4)] py-[var(--s4)] text-[color:var(--bone-300)]" colSpan={4}>
                        <span aria-hidden>▲</span> {gym.error}
                      </td>
                    ) : (
                      <>
                        <td className="t-data px-[var(--s4)] py-[var(--s4)]">{metricLabel(gym.board?.activeAthletes)}</td>
                        <td className="t-data px-[var(--s4)] py-[var(--s4)]">{metricLabel(gym.board?.trainingSessions30Days)}</td>
                        <td className="t-data px-[var(--s4)] py-[var(--s4)]">{metricLabel(gym.board?.coachReviews30Days)}</td>
                        <td className="t-data px-[var(--s4)] py-[var(--s4)]">{shadowUsesLabel(gym.shadowUses)}</td>
                      </>
                    )}
                    <td className="t-data px-[var(--s4)] py-[var(--s4)]">{gym.capabilityCount}</td>
                  </tr>
                  )
                ))}
                {gyms.length === 0 && (
                  <tr className={wall ? `${s.plaque} ${s.idle}` : undefined}>
                    <td className={wall ? s.none : 't-muted px-[var(--s4)] py-[var(--s5)] text-center'} colSpan={7}>No gyms yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </main>
  );
}
