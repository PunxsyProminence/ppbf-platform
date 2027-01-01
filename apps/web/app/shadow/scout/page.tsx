'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import RefusalStamp from '@/components/RefusalStamp';
import RoleSessionGate from '@/components/RoleSessionGate';
import { useRoomLook } from '@/components/look/roomLook';
import type { ClubRole } from '@/components/roleRoutes';
import { usePilotSession } from '@/components/usePilotSession';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateNumeric, formatGymStamp } from '@/src/lib/gymTime';
import s from './WireDesk.module.css';

// ─── Types ────────────────────────────────────────────────────────────────────

interface JobStatusResult {
  jobId: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  sessionType: string;
  safetyStatus: 'pending' | 'passed' | 'filtered' | 'not_applicable';
  output?: {
    resultStatus?: 'ok' | 'filtered' | 'unavailable';
    summary?: string;
    strengths?: string[];
    growthAreas?: string[];
    recommendedTopics?: string[];
    openQuestions?: string[];
    insightNotes?: string;
    generatedAt?: string;
    profileTier?: string;
    response?: string;
  } | null;
  error?: string | null;
  createdAt: string;
  completedAt?: string | null;
}

interface OrgJobsResponse {
  ok: boolean;
  jobs: JobStatusResult[];
}

interface ScoreboardResponse {
  readonly organizationId: string;
  readonly period: string;
  readonly effectiveness: {
    readonly avgRecommendationScore: number | null;
    readonly concernedTopics: string[];
  };
  readonly engagement: {
    readonly dailyActiveUsers: number;
    readonly avgMessagesPerSession: number | null;
    readonly feedbackRate: number | null;
    readonly usersByTier: { bronze: number; silver: number; gold: number };
    readonly newUsersThisPeriod: number;
  };
  readonly safety: {
    readonly highRiskFlagCount: number;
    readonly escalationsToHuman: number;
    readonly flaggedTopicsNeedingReview: string[];
  };
  readonly growth: {
    readonly totalInteractions: number;
    readonly reviewedHelpfulRate: number | null;
  };
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * The gate is the server-verified one the rest of the app uses.
 *
 * What stood here instead: a client-side `router.replace` driven by
 * `readRoleSession()`, which reads an IN-MEMORY cache and nothing else. On any
 * cold load -- a new tab, a hard refresh, a pasted link -- that cache is empty,
 * so every user including an admin was sent to /login; `userRole` was a
 * `useState` with no setter, so it could never recover. And because the
 * redirect was the whole refusal, a denied role still saw the header and the
 * "Generate scout report" control render before it landed.
 *
 * RoleSessionGate verifies against /api/pilot/auth/session before anything on
 * this page renders, and the view then refuses IN PLACE -- WRONG DOOR, the same
 * mark /shadow uses -- for a signed-in role Scout Reports are not scoped for.
 * That is why the gate names every role the session route can resolve rather
 * than only the four this report serves: a narrower list would make the gate
 * redirect and the refusal unreachable, which is the silent teleport this page
 * already did. The refusal is the room's minimum deny chrome: a stamp, a
 * sentence, one way back.
 *
 * Nothing here relaxes authorization. `canAccessAdmin` still decides whether
 * ANY report data is requested, so a refused role issues no jobs or metrics
 * call at all, and every route behind those calls enforces its own role check
 * server-side regardless of what this page renders.
 */
const SHADOW_SESSION_ROLES: ClubRole[] = [
  'admin',
  'platform_owner',
  'coach',
  'athlete',
  'parent',
  'board',
  'staff',
  'volunteer',
];

export default function ScoutReportPage() {
  return (
    <RoleSessionGate allowedRoles={SHADOW_SESSION_ROLES}>
      <ScoutReportView />
    </RoleSessionGate>
  );
}

function ScoutReportView() {
  // The raw pilot role, not the ClubRole bucket: organization_admin and
  // platform_owner both map to 'admin' for routing, but only the first two of
  // the three may read organization metrics.
  const pilotSession = usePilotSession();
  /* THE NEW LOOK is the wire desk (WireDesk.module.css): the same parts in the same order. `hang` picks a part's classes
     for the look this device wears; each is a sheet of the room's own paper. */
  const newLook = useRoomLook('wireDesk') === 'new';
  const hang = (old: string, rebuilt: string, paper = true) => (newLook ? { className: rebuilt, ...(paper ? { 'data-paper': true } : {}) } : { className: old });
  const userRole = pilotSession.role ?? '';

  const [jobs, setJobs] = useState<JobStatusResult[]>([]);
  const [scoreboard, setScoreboard] = useState<ScoreboardResponse | null>(null);
  const [selectedJob, setSelectedJob] = useState<JobStatusResult | null>(null);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [error, setError] = useState('');
  // The reports' own read, kept apart from `error`: a metrics failure must not
  // hide reports that loaded (Codex review on #1144).
  const [jobsUnavailable, setJobsUnavailable] = useState(false);
  // The metrics read, likewise its own: without it a failed read hid both
  // scorecard sections and said nothing (#991 class).
  const [metricsUnavailable, setMetricsUnavailable] = useState(false);
  const [generateFocus, setGenerateFocus] = useState('');
  const [generateBusy, setGenerateBusy] = useState(false);
  const [generateNotice, setGenerateNotice] = useState('');
  const [generateError, setGenerateError] = useState('');

  // platform_owner is off both lists: the job list and the metrics read refuse
  // it (OD-2026-10-10-004 ruling 3), so it gets the refusal below and no call.
  const canAccessAdmin = ['admin', 'organization_admin', 'coach'].includes(userRole);
  const canViewOrgMetrics = ['admin', 'organization_admin'].includes(userRole);

  const loadData = useCallback(async () => {
    setLoadingJobs(true);
    setError('');
    let jobsRead = false;
    let metricsHandled = false;
    try {
      const requests: Promise<Response>[] = [
        fetch(`${apiBase()}/api/pilot/shadow/jobs?limit=30`, { credentials: 'include' }),
      ];
      if (canViewOrgMetrics) {
        requests.push(fetch(`${apiBase()}/api/pilot/shadow/metrics?days=30`, { credentials: 'include' }));
      }
      const [jobsRes, scoreRes] = await Promise.allSettled(requests);

      if (jobsRes.status === 'fulfilled' && jobsRes.value.ok) {
        const data = (await jobsRes.value.json()) as OrgJobsResponse;
        setJobs(data.jobs ?? []);
        jobsRead = true;
        setJobsUnavailable(false);
      } else {
        // No silent else: a refused or dropped jobs read used to leave the
        // list empty and the page saying "No Scout Reports yet" (#991 class,
        // Lane 14 batch 8 C8).
        setJobsUnavailable(true);
        setError('Scout Reports could not be loaded.');
      }

      if (scoreRes) {
        let metricsRead = false;
        if (scoreRes.status === 'fulfilled' && scoreRes.value.ok) {
          try {
            const data = await scoreRes.value.json() as { metrics?: ScoreboardResponse };
            setScoreboard(data.metrics ?? null);
            metricsRead = true;
          } catch {
            // A 2xx whose body does not parse is a failed read too.
          }
        }
        if (!metricsRead) setScoreboard(null);
        setMetricsUnavailable(!metricsRead);
        metricsHandled = true;
      }
    } catch {
      if (!jobsRead) setJobsUnavailable(true);
      // Thrown before the metrics answer was looked at: not read either.
      if (canViewOrgMetrics && !metricsHandled) {
        setScoreboard(null);
        setMetricsUnavailable(true);
      }
      setError('Failed to load data');
    } finally {
      setLoadingJobs(false);
    }
  }, [canViewOrgMetrics]);

  useEffect(() => {
    if (!canAccessAdmin) return undefined;
    const timer = window.setTimeout(() => {
      void loadData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadData, canAccessAdmin]);

  // The whole background pipeline existed -- executors, worker, this listing
  // page, even an unlock metric counting completed reports -- while nothing
  // in any UI could enqueue one (behavioral audit BC-3). This is the missing
  // producer: it calls the same chat endpoint any API client would, so every
  // server gate (role check on the session-type override, worker-enabled
  // check, rate limits, request validation) applies unchanged. A 503 here
  // means the worker is off, and the button says so instead of pretending.
  async function requestGeneration(kind: 'scout_report' | 'board_summary') {
    if (generateBusy) return;
    setGenerateBusy(true);
    setGenerateNotice('');
    setGenerateError('');
    const focus = generateFocus.trim();
    try {
      const response = await fetch(`${apiBase()}/api/pilot/shadow/chat`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: focus || (kind === 'scout_report'
            ? 'Generate a scout report from my current SHADOW context.'
            : 'Generate a board summary of current governance signals.'),
          sessionType: kind,
        }),
      });
      const payload = (await response.json().catch(() => null)) as
        | { state?: string; jobId?: string; response?: string; error?: string }
        | null;
      if (response.ok && payload?.state === 'queued' && payload.jobId) {
        setGenerateFocus('');
        setGenerateNotice(`Queued as job ${payload.jobId.slice(0, 8)}… — it appears below once the worker completes it.`);
        await loadData();
      } else {
        setGenerateError(payload?.response || payload?.error || 'The request was not queued.');
      }
    } catch {
      setGenerateError('The generation request could not be sent. Check your connection and try again.');
    } finally {
      setGenerateBusy(false);
    }
  }

  const scoutJobs = jobs.filter((j) => j.sessionType === 'scout_report');
  const heavyBagJobs = jobs.filter((j) => j.sessionType === 'heavy_bag');
  const boardJobs = jobs.filter((j) => j.sessionType === 'board_summary');
  const safeCompleted = (job: JobStatusResult) => (
    job.status === 'completed'
    && job.safetyStatus === 'passed'
    && job.output?.resultStatus === 'ok'
  );

  if (pilotSession.loading) {
    return (
      <main className="room room--night grid min-h-screen place-items-center bg-[var(--hide-950)] text-[color:var(--bone-200)]">
        <div className="text-center">
          <p className="t-eyebrow">Secure Session</p>
          <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-lg)' }}>Opening Scout</h1>
        </div>
      </main>
    );
  }

  // A rendered refusal, not a redirect: the gate above already proved who is
  // signed in, and a role it admits but this report is not scoped for must be
  // told so on the page rather than watching the controls flash past.
  if (!canAccessAdmin) {
    return (
      <main className="room room--night grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
        <div className="max-w-md text-center">
          <p className="t-eyebrow">SHADOW</p>
          <RefusalStamp
            kind="wrong_door"
            detail={`your signed-in role (${userRole || 'unknown'}) cannot read Scout Reports`}
            className="mt-[var(--s3)]"
          />
          <div className="mt-[var(--s5)] flex flex-wrap items-center justify-center gap-[var(--s3)]">
            <Link href="/shadow" className="btn btn--ghost">SHADOW</Link>
            {userRole === 'platform_owner' ? (
              <Link href="/admin/platform" className="btn btn--ghost">Omega</Link>
            ) : null}
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="room room--night min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
      {/* HEADER */}
      <header {...hang('mat-leather--raised border-b border-[color:rgb(var(--brass-400-rgb)_/_.22)] px-[var(--s5)] py-[var(--s5)]', s.wires, false)}>
        <div {...hang('mx-auto flex w-full max-w-[1200px] flex-wrap items-end justify-between gap-[var(--s4)]', s.mast)}>
          <div>
            <p className="t-eyebrow">SHADOW Intelligence</p>
            <h1 className="t-command mt-[var(--s2)]" style={{ fontSize: 'var(--t-xl)' }}>
              Scout Reports
            </h1>
            <p className="t-muted mt-[var(--s2)]">Profile intelligence, Recovery Round jobs, and The Scorecard</p>
          </div>
          <div className="flex flex-wrap items-center gap-[var(--s3)]">
            <Link href="/shadow" className="btn btn--ghost">
              ← SHADOW
            </Link>
          </div>
        </div>
      </header>

      <div {...hang('mx-auto w-full max-w-[1200px] space-y-[var(--s5)] p-[var(--s5)]', s.room, false)}>
        {/* The same authority boundary /shadow states. This page renders
            model-generated assessment of a person -- strengths, growth areas,
            recommended topics -- and had no boundary line anywhere on it. */}
        <section {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', s.form)}>
          <p className="t-eyebrow">Authority Boundary</p>
          <p className="t-body mt-[var(--s2)]">
            SHADOW can improve learning and generate research. SHADOW cannot clear, diagnose,
            prescribe, or override human authority.
          </p>
        </section>

        {/* Law 2: --locked is the medical/safeguarding rung. A fetch that
            failed is not a child in danger -- this reading is --restricted. */}
        {error ? (
          <div role="alert" className="mat-leather rounded-[var(--r-md)] border-2 border-[color:var(--restricted)] p-[var(--s4)]">
            <span className="badge badge--restricted">
              <i>▲</i>Load Failed
            </span>
            <p className="t-body mt-[var(--s3)]">{error}</p>
          </div>
        ) : null}

        {canViewOrgMetrics && metricsUnavailable ? (
          <p className="t-muted">Not available -- The Scorecard could not be read.</p>
        ) : null}

        {/* METRICS DASHBOARD */}
        {scoreboard ? (
          <section data-kept="" {...hang('mat-leather space-y-[var(--s4)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', `space-y-[var(--s4)] ${s.form}`)}>
            <p className="t-eyebrow">SHADOW Observed — {scoreboard.period}</p>

            {/* Profile tiers */}
            <div className="grid gap-[var(--s4)] md:grid-cols-2">
              <div>
                <p className="t-label mb-[var(--s3)]">Profile Tiers</p>
                <div className="space-y-[var(--s3)]">
                  {[
                    { label: 'Gold', count: scoreboard.engagement.usersByTier.gold, percent: ((scoreboard.engagement.usersByTier.gold / Math.max(scoreboard.engagement.usersByTier.gold + scoreboard.engagement.usersByTier.silver + scoreboard.engagement.usersByTier.bronze, 1)) * 100).toFixed(0) },
                    { label: 'Silver', count: scoreboard.engagement.usersByTier.silver, percent: ((scoreboard.engagement.usersByTier.silver / Math.max(scoreboard.engagement.usersByTier.gold + scoreboard.engagement.usersByTier.silver + scoreboard.engagement.usersByTier.bronze, 1)) * 100).toFixed(0) },
                    { label: 'Bronze', count: scoreboard.engagement.usersByTier.bronze, percent: ((scoreboard.engagement.usersByTier.bronze / Math.max(scoreboard.engagement.usersByTier.gold + scoreboard.engagement.usersByTier.silver + scoreboard.engagement.usersByTier.bronze, 1)) * 100).toFixed(0) },
                  ].map(({ label, count, percent }: { label: string; count: number; percent: string }) => (
                    <div key={label} className="space-y-[var(--s1)]">
                      <div className="t-data flex justify-between text-[color:var(--bone-300)]">
                        <span>{label} · {count} users</span>
                        <span>{percent}%</span>
                      </div>
                      {/* Law 1: the meter fill is chassis, so it is brass. */}
                      <div className="h-[var(--s2)] overflow-hidden rounded-[var(--r-sm)] border border-[color:var(--hide-600)] bg-[rgba(0,0,0,.4)]">
                        <div
                          className="h-full bg-[var(--brass-500)]"
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Rate readings ride the room's own instrument face. No
                  .gauge-arc on either: neither reading has a defined
                  "too high", and Law 2 forbids the red band as decoration. */}
              <div>
                <p className="t-label mb-[var(--s3)]">Outcome Readings</p>
                <div className="flex flex-wrap gap-[var(--s4)]">
                  <RateGauge
                    dial={newLook ? s.dial : undefined}
                    caption="Rated Helpful (Reviewed)"
                    percent={scoreboard.growth.reviewedHelpfulRate == null ? null : scoreboard.growth.reviewedHelpfulRate * 100}
                  />
                  <RateGauge
                    dial={newLook ? s.dial : undefined}
                    caption="Reviewed Score"
                    percent={scoreboard.effectiveness.avgRecommendationScore}
                  />
                  <div className="stat" data-kept="">
                    <span className="stat-label">Human Escalations</span>
                    <span {...hang('stat-val', `stat-val ${s.reading}`, false)}>{scoreboard.safety.escalationsToHuman}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Volume */}
            <div className="border-t border-[color:var(--hide-600)] pt-[var(--s4)]">
              <p className="t-label mb-[var(--s3)]">Volume</p>
              <div className="grid gap-[var(--s3)] md:grid-cols-3">
                {[
                  { label: 'Total Interactions', value: scoreboard.growth.totalInteractions },
                  { label: 'Accounts Active / Day', value: scoreboard.engagement.dailyActiveUsers },
                  { label: 'Avg Messages / Session', value: scoreboard.engagement.avgMessagesPerSession?.toFixed(1) ?? 'Unavailable' },
                ].map(({ label, value }) => (
                  <div key={label} className="stat">
                    <span className="stat-label">{label}</span>
                    <span {...hang('stat-val', `stat-val ${s.reading}`, false)}>{value}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Topics the server flagged for review -- named for what the field
                actually holds (concernedTopics), not "top engaged". */}
            {scoreboard.effectiveness.concernedTopics.length > 0 ? (
              <div className="border-t border-[color:var(--hide-600)] pt-[var(--s4)]">
                <p className="t-label mb-[var(--s3)]">Topics Needing Review</p>
                <div className="flex flex-wrap gap-[var(--s3)]">
                  {scoreboard.effectiveness.concernedTopics.map((topic, idx) => (
                    <span key={topic} {...hang('plaque', `plaque ${s.topic}`, false)}>
                      #{idx + 1} {topic.toUpperCase()}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
          </section>
        ) : null}

        {/* THE SCORECARD */}
        {scoreboard ? (
          <section {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', s.form)}>
            <p className="t-eyebrow">The Scorecard — {scoreboard.period}</p>
            <div className="mt-[var(--s4)] flex flex-wrap items-end gap-[var(--s4)]">
              {[
                { label: 'Total Interactions', value: scoreboard.growth.totalInteractions },
                { label: 'Accounts Active / Day', value: scoreboard.engagement.dailyActiveUsers },
                { label: 'Gold Profiles', value: scoreboard.engagement.usersByTier.gold },
              ].map(({ label, value }) => (
                <div key={label} className="stat flex-1 basis-[233px]">
                  <span className="stat-label">{label}</span>
                  <span {...hang('stat-val', `stat-val ${s.reading}`, false)}>{value}</span>
                </div>
              ))}
              <RateGauge
                dial={newLook ? s.dial : undefined}
                caption="Rated Helpful (Reviewed)"
                percent={scoreboard.growth.reviewedHelpfulRate == null ? null : scoreboard.growth.reviewedHelpfulRate * 100}
              />
            </div>
            <div className="mt-[var(--s4)] flex flex-wrap gap-[var(--s4)]">
              {[
                { label: 'Gold', count: scoreboard.engagement.usersByTier.gold },
                { label: 'Silver', count: scoreboard.engagement.usersByTier.silver },
                { label: 'Bronze', count: scoreboard.engagement.usersByTier.bronze },
              ].map(({ label, count }) => (
                <div key={label} className="t-data text-[color:var(--bone-300)]">
                  <span className="text-[color:var(--brass-300)]">{label}</span> {count} users
                </div>
              ))}
              {scoreboard.effectiveness.concernedTopics.length > 0 ? (
                <div className="t-data text-[color:var(--bone-300)]">
                  Topics needing review: <span className="text-[color:var(--brass-300)]">{scoreboard.effectiveness.concernedTopics.join(', ')}</span>
                </div>
              ) : null}
            </div>
          </section>
        ) : null}

        {/* SCOUT REPORTS */}
        <section data-kept="" {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', s.desk, false)}>
          <div className="flex items-center justify-between gap-[var(--s3)]">
            <h2 className="t-command" style={{ fontSize: 'var(--t-md)' }}>
              Scout Reports ({loadingJobs || jobsUnavailable ? '--' : scoutJobs.length})
            </h2>
          </div>

          <div {...hang('mat-leather--raised mt-[var(--s4)] rounded-[var(--r-md)] p-[var(--s4)]', `${s.form} ${s.blank}`)}>
            <label htmlFor="generate-focus" className="t-label block">
              Generate (optional focus)
            </label>
            <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
              <input
                id="generate-focus"
                type="text"
                value={generateFocus}
                onChange={(event) => setGenerateFocus(event.target.value)}
                maxLength={500}
                placeholder="e.g. progress since the last competition cycle"
                className="input min-w-[220px] flex-1"
                disabled={generateBusy}
              />
              <button
                type="button"
                onClick={() => void requestGeneration('scout_report')}
                disabled={generateBusy}
                className="btn disabled:cursor-not-allowed disabled:opacity-60"
              >
                {generateBusy ? 'Queuing…' : 'Generate scout report'}
              </button>
              {canViewOrgMetrics ? (
                <button
                  type="button"
                  onClick={() => void requestGeneration('board_summary')}
                  disabled={generateBusy}
                  className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Generate board summary
                </button>
              ) : null}
            </div>
            {/* CS-17 (lane U1): this replaces an always-disabled header button,
                "Scout Report worker not active", that sat beside a working
                Generate. Whether the worker runs is a deployment setting
                (PPBF_SHADOW_WORKER_ENABLED) this page cannot see, so the line
                says what is true either way. */}
            <p className="t-muted mt-[var(--s3)]">
              Reports are written by the SHADOW background worker. A queued report shows here until the worker finishes it, or until it expires or is cancelled.
            </p>
            {generateNotice ? <p role="status" className="t-body mt-[var(--s3)] text-[color:var(--brass-300)]">{generateNotice}</p> : null}
            {generateError ? (
              <div role="alert" className="mt-[var(--s3)]">
                <span className="badge badge--restricted">
                  <i>▲</i>Not Queued
                </span>
                <p className="t-body mt-[var(--s2)]">{generateError}</p>
              </div>
            ) : null}
          </div>

          {loadingJobs ? (
            <p className="t-muted mt-[var(--s4)]">Loading...</p>
          ) : jobsUnavailable ? (
            <p className="t-muted mt-[var(--s4)]">Not available -- the reports could not be read.</p>
          ) : scoutJobs.length === 0 ? (
            <p className="t-muted mt-[var(--s4)]">No Scout Reports yet. Generate one above — it is processed by the background worker and listed here when complete.</p>
          ) : (
            <div {...hang('mt-[var(--s4)] space-y-[var(--s3)]', s.pile, false)}>
              {scoutJobs.map((job) => (
                <button
                  key={job.jobId}
                  {...hang(`mat-leather--raised w-full cursor-pointer rounded-[var(--r-md)] p-[var(--s4)] text-left transition ${
                    selectedJob?.jobId === job.jobId
                      ? 'border-2 border-[color:var(--brass-400)]'
                      : 'border border-[color:rgb(var(--brass-400-rgb)_/_.18)] hover:border-[color:var(--brass-500)]'
                  }`, `${s.wire} ${selectedJob?.jobId === job.jobId ? s.open : s.folded}`)}
                  onClick={() => setSelectedJob(selectedJob?.jobId === job.jobId ? null : job)}
                >
                  <div {...hang('flex items-center justify-between gap-[var(--s3)]', s.line, false)}>
                    <div>
                      <StatusBadge status={job.status} />
                      {/* Law 4: job identity and date are records -- mono voice. */}
                      <p className="t-data mt-[var(--s2)] text-[color:var(--bone-400)]">{job.jobId.slice(0, 8)}... · {formatGymDateNumeric(job.createdAt)}</p>
                    </div>
                    {safeCompleted(job) && job.output?.profileTier ? (
                      <span {...hang('plaque', `plaque ${s.topic}`, false)}>{job.output.profileTier.toUpperCase()}</span>
                    ) : null}
                  </div>

                  {/* Expanded report */}
                  {selectedJob?.jobId === job.jobId && safeCompleted(job) && job.output ? (
                    <div {...hang('mt-[var(--s4)] space-y-[var(--s4)]', s.typed, false)}>
                      {job.output.summary ? (
                        <div>
                          <p className="t-label">Summary</p>
                          <p {...hang('t-body mt-[var(--s2)]', `t-body mt-[var(--s2)] ${s.strip}`, false)}>{job.output.summary}</p>
                        </div>
                      ) : null}
                      {job.output.strengths?.length ? (
                        <div>
                          <p className="t-label">Strengths</p>
                          <ul className="mt-[var(--s2)] space-y-[var(--s2)]">
                            {job.output.strengths.map((one) => <li key={one} {...hang('t-body', `t-body ${s.strip}`, false)}>→ {one}</li>)}
                          </ul>
                        </div>
                      ) : null}
                      {job.output.growthAreas?.length ? (
                        <div>
                          <p className="t-label">Growth Areas</p>
                          <ul className="mt-[var(--s2)] space-y-[var(--s2)]">
                            {job.output.growthAreas.map((a) => <li key={a} {...hang('t-body', `t-body ${s.strip}`, false)}>→ {a}</li>)}
                          </ul>
                        </div>
                      ) : null}
                      {job.output.recommendedTopics?.length ? (
                        <div>
                          <p className="t-label">Recommended Topics</p>
                          <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s3)]">
                            {job.output.recommendedTopics.map((t) => (
                              <span key={t} {...hang('plaque', `plaque ${s.topic}`, false)}>{t.toUpperCase()}</span>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      {job.output.insightNotes ? (
                        <div>
                          <p className="t-label">Insight Notes</p>
                          <p {...hang('t-body mt-[var(--s2)]', `t-body mt-[var(--s2)] ${s.strip}`, false)}>{job.output.insightNotes}</p>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Law 7: a result withheld at the safety boundary is a
                      governance refusal -- a static ink stamp, never a toast. */}
                  {selectedJob?.jobId === job.jobId
                    && job.status === 'completed'
                    && !safeCompleted(job) ? (
                      <div className="mt-[var(--s4)]">
                        <span className="stamp">Withheld</span>
                        <p className="t-muted mt-[var(--s3)]">
                          This result is unavailable because it did not pass the server safety boundary or the required model capability is not active.
                        </p>
                      </div>
                    ) : null}

                  {selectedJob?.jobId === job.jobId && job.status === 'pending' ? (
                    <p className="t-muted mt-[var(--s3)]">Queued for secure background processing.</p>
                  ) : null}

                  {selectedJob?.jobId === job.jobId && job.status === 'failed' ? (
                    <p className="t-data mt-[var(--s3)] text-[color:var(--restricted-ink)]">Error: {job.error}</p>
                  ) : null}

                  {selectedJob?.jobId === job.jobId && job.status === 'cancelled' ? (
                    <p className="t-muted mt-[var(--s3)]">
                      Cancelled{job.error ? `: ${job.error}` : ''} — usually the request expired before the worker reached it. Re-run it if you still need the report.
                    </p>
                  ) : null}
                </button>
              ))}
            </div>
          )}
        </section>

        {/* BOARD SUMMARIES */}
        {canViewOrgMetrics && boardJobs.length > 0 ? (
          <section {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]', s.desk, false)}>
            <h2 className="t-command" style={{ fontSize: 'var(--t-md)' }}>
              Board Summaries ({boardJobs.length})
            </h2>
            <div {...hang('mt-[var(--s4)] space-y-[var(--s3)]', s.pile, false)}>
              {boardJobs.slice(0, 10).map((job) => (
                <div key={job.jobId} {...hang('mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]', s.wire)}>
                  <div className="flex items-center justify-between gap-[var(--s3)]">
                    <StatusBadge status={job.status} />
                    <p className="t-data text-[color:var(--bone-400)]">{job.jobId.slice(0, 8)}… · {formatGymDateNumeric(job.createdAt)}</p>
                  </div>
                  {safeCompleted(job) && typeof job.output?.summary === 'string' ? (
                    <p {...hang('t-body mt-[var(--s3)] whitespace-pre-wrap', `t-body whitespace-pre-wrap ${s.strip}`, false)}>{job.output.summary}</p>
                  ) : job.status === 'completed' ? (
                    <div className="mt-[var(--s3)]">
                      <span className="stamp">Withheld</span>
                      <p className="t-muted mt-[var(--s2)]">Result withheld or unavailable — no validated summary to display.</p>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {/* HEAVY BAG HISTORY */}
        {heavyBagJobs.length > 0 ? (
          <section {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]', s.desk, false)}>
            <h2 className="t-command" style={{ fontSize: 'var(--t-md)' }}>
              Heavy Bag Session History ({heavyBagJobs.length})
            </h2>
            <div {...hang('mt-[var(--s4)] space-y-[var(--s3)]', s.pile, false)}>
              {heavyBagJobs.slice(0, 10).map((job) => (
                <div
                  key={job.jobId}
                  {...hang('mat-leather--raised flex items-center justify-between gap-[var(--s3)] rounded-[var(--r-sm)] px-[var(--s4)] py-[var(--s3)]', `${s.wire} ${s.line}`)}
                >
                  <div className="flex items-center gap-[var(--s3)]">
                    <StatusBadge status={job.status} />
                    <span className="t-data text-[color:var(--bone-400)]">{formatGymStamp(job.createdAt)}</span>
                  </div>
                  {job.status === 'completed' && job.completedAt ? (
                    <span className="t-data text-[color:var(--bone-400)]">
                      {Math.round((new Date(job.completedAt).getTime() - new Date(job.createdAt).getTime()) / 1000)}s
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          </section>
        ) : null}

      </div>
    </main>
  );
}

/**
 * The room's own instrument face, finally used in the room it was drawn for.
 * `.gauge` shipped in ppbf.css with a single consumer (an athlete page) and
 * zero here, while "telemetry" is literally this room's Feel line.
 *
 * Deliberately no `.gauge-arc`: ppbf.css limits the red band to readings with a
 * genuine danger threshold, and nothing server-side defines one for these
 * rates. A null reading draws no needle at all and says Unavailable, rather
 * than parking the needle at zero and reporting a measurement nobody took.
 */
function RateGauge({ caption, percent, dial }: { readonly caption: string; readonly percent: number | null; readonly dial?: string }) {
  const known = percent != null && Number.isFinite(percent);
  const clamped = known ? Math.min(Math.max(percent, 0), 100) : 0;
  return (
    <div className="gauge">
      <div className="gauge-bezel">
        <div className="gauge-face">
          <div className="gauge-ticks" />
          {known ? (
            <div className="gauge-needle" style={{ ['--deg' as string]: `${clamped * 1.8 - 90}deg` }} />
          ) : null}
          <div className="gauge-hub" />
        </div>
      </div>
      <div className="gauge-cap">{caption}</div>
      <div className={dial ? `gauge-val ${dial}` : 'gauge-val'}>{known ? `${Math.round(clamped)}%` : 'Unavailable'}</div>
    </div>
  );
}

/* Law 2/3: a job status is a queue outcome, so it rides the status ladder --
   glyph + uppercase label, never colour alone. Pending is not yet an outcome
   and wears a neutral chip off the saturated rungs. */
function StatusBadge({ status }: { readonly status: JobStatusResult['status'] }) {
  const badges: Record<JobStatusResult['status'], { className: string; glyph: string; label: string }> = {
    /* The sheet's own administrative rung (badge--filed) replaced the
       hand-rolled chip this entry used to carry -- same ◌, same job. */
    pending: { className: 'badge badge--filed', glyph: '◌', label: 'Pending' },
    running: { className: 'badge badge--monitor', glyph: '◉', label: 'Running' },
    completed: { className: 'badge badge--cleared', glyph: '✓', label: 'Completed' },
    failed: { className: 'badge badge--restricted', glyph: '▲', label: 'Failed' },
    cancelled: { className: 'badge badge--restricted', glyph: '▲', label: 'Cancelled' },
  };
  const badge = badges[status];
  return (
    <span className={badge.className}>
      <i>{badge.glyph}</i>
      {badge.label}
    </span>
  );
}
