'use client';

import React, { useCallback, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { useRereadOnReturn } from './useRereadOnReturn';
import type { OwnAssessmentResult, OwnAssessmentsResponse } from '@/app/api/pilot/athlete/assessments/route';

/*
 * AN ADULT ATHLETE'S OWN ASSESSMENT RESULTS, READ ONLY (ADULTTESTS-1, 20D-F1).
 *
 * Jason's 20D-F1 "A: Yes, read only (Recommended)": adults (18+) see their own
 * results; youth stay as they are. Whether this athlete is an adult is the
 * server's answer, never worked out here: /api/pilot/athlete/assessments
 * answers 200 only for the signed-in athlete's own record when the stored date
 * of birth says 18 or over, and one refusal otherwise. No date of birth reaches
 * this page.
 *
 * Read only: no button, input or link. A value is shown as recorded, with no
 * better or worse, score or comparison (the "times only" rule in
 * assessmentResults.ts). The coach's notes are never sent to this page.
 */

export type OwnAssessmentsRead =
  | { state: 'loading' }
  | { state: 'refused' }
  | { state: 'failed' }
  /* `refreshFailed`: a read after a good one failed; the last good data stays (REREAD-3, 21F-F2). */
  | { state: 'readable'; data: OwnAssessmentsResponse; refreshFailed?: boolean };

const KINDS: readonly string[] = ['jump', 'timed', 'shuttle', 'skill_rating', 'mobility'];

/** Only a well-formed result is drawn; anything else is left out rather than crash the workspace. */
function isDrawable(value: unknown): value is OwnAssessmentResult {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  const number = entry.kind === 'shuttle' || entry.kind === 'skill_rating' ? entry.level : entry.value;
  return typeof entry.kind === 'string' && KINDS.includes(entry.kind)
    && typeof entry.test === 'string' && typeof entry.administered_on === 'string'
    && typeof number === 'number' && Number.isFinite(number);
}

/**
 * The route is read on mount and again each time the screen comes back into view (REREAD-3,
 * 21F-F1). While no read has succeeded the tab stays hidden and the next return tries again: a
 * refusal and a failure both look like nothing, so minors and unknown ages see today's rail. Once
 * a read has succeeded, a failed re-read keeps the tab and the last results and says they could
 * not be refreshed; a refusal after a good read (the server now says not an adult) drops the tab.
 */
export function useOwnAssessmentResults(): OwnAssessmentsRead {
  const [read, setRead] = useState<OwnAssessmentsRead>({ state: 'loading' });

  const readOnce = useCallback(async (signal: AbortSignal) => {
    const failed = () => setRead((shown) => (shown.state === 'readable' ? { ...shown, refreshFailed: true } : { state: 'failed' }));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/assessments`, {
        method: 'GET',
        credentials: 'include',
        signal,
      });
      if (signal.aborted) return;
      if (response.status === 403) {
        setRead({ state: 'refused' });
        return;
      }
      const payload = response.ok ? ((await response.json()) as Partial<OwnAssessmentsResponse>) : null;
      if (signal.aborted) return;
      if (!payload || payload.ok !== true || !Array.isArray(payload.results) || !Array.isArray(payload.mobility)) {
        failed();
        return;
      }
      setRead({
        state: 'readable',
        data: {
          ...(payload as OwnAssessmentsResponse),
          results: payload.results.filter(isDrawable),
          mobility: payload.mobility.filter(isDrawable),
        },
      });
    } catch {
      if (!signal.aborted) failed();
    }
  }, []);
  useRereadOnReturn(readOnce);

  return read;
}

interface TabGroupShape<T extends string> {
  id: string;
  label: string;
  tabs: { id: T; label: string }[];
}

export const ASSESSMENTS_TAB = { id: 'assessments', label: 'Assessments' } as const;

/**
 * The tab groups this reader is drawn. `base` comes back unchanged (the same
 * object) unless the route answered `readable`. Only then is Assessments added
 * to the Progress group (id 'development'). Minors, unknown ages, a failed read
 * and a read still loading all keep today's rail.
 */
export function athleteTabGroups<T extends string, G extends TabGroupShape<T>>(
  base: readonly G[],
  read: OwnAssessmentsRead,
): readonly G[] {
  if (read.state !== 'readable') return base;
  return base.map((group) =>
    group.id === 'development' && !group.tabs.some((tab) => tab.id === ASSESSMENTS_TAB.id)
      ? ({ ...group, tabs: [...group.tabs, { id: ASSESSMENTS_TAB.id as T, label: ASSESSMENTS_TAB.label }] } as G)
      : group,
  );
}

const TIMING_METHOD_WORDS: Record<string, string> = {
  phone_app: 'phone timing app',
  stopwatch: 'stopwatch',
  timing_gates: 'timing gates',
};

const SIDE_WORDS: Record<'left' | 'right', string> = { left: 'left side', right: 'right side' };

const UNIT_WORDS: Record<string, string> = { cm: 'cm', s: 's', deg: '°' };

function valueLine(result: OwnAssessmentResult): string {
  switch (result.kind) {
    case 'jump':
      return `${result.value} cm`;
    case 'timed': {
      const parts = [`${result.value} s`];
      if (result.side !== 'none') parts.push(SIDE_WORDS[result.side]);
      if (result.best_of > 1) parts.push(`best of ${result.best_of}`);
      const method = TIMING_METHOD_WORDS[result.method];
      if (method) parts.push(`by ${method}`);
      return parts.join(', ');
    }
    case 'shuttle':
      return result.shuttle === null ? `Level ${result.level}` : `Level ${result.level}, shuttle ${result.shuttle}`;
    case 'skill_rating':
      return result.level_label ? `Level ${result.level} of 5: ${result.level_label}` : `Level ${result.level} of 5`;
    case 'mobility': {
      const unit = UNIT_WORDS[result.unit] ?? result.unit;
      const value = unit === '°' ? `${result.value}°` : `${result.value} ${unit}`;
      return result.side === 'none' ? value : `${value}, ${SIDE_WORDS[result.side]}`;
    }
  }
}

const SECTIONS: { kind: OwnAssessmentResult['kind']; title: string }[] = [
  { kind: 'jump', title: 'Jumps' },
  { kind: 'timed', title: 'Timed runs' },
  { kind: 'shuttle', title: '20-m shuttle' },
  { kind: 'skill_rating', title: 'Skill ratings' },
  { kind: 'mobility', title: 'Mobility' },
];

const BODY = 'text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]';

/** The adult athlete's own results, newest first within each kind, read only. */
export default function AthleteAssessmentResults({ data, refreshFailed = false }: { data: OwnAssessmentsResponse; refreshFailed?: boolean }) {
  const all = [...data.results, ...data.mobility];
  return (
    <>
      <h3 className="t-label">Your assessments</h3>
      <p className={BODY}>What your coaches recorded when you took a test, as they recorded it.</p>
      {all.length === 0 && !data.mobility_unavailable && <p className={BODY}>Nothing recorded yet.</p>}
      {SECTIONS.map(({ kind, title }) => {
        const rows = all.filter((result) => result.kind === kind);
        if (rows.length === 0) return null;
        return (
          <section key={kind} aria-label={title} className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
            <h4 className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">{title}</h4>
            <ul className="mt-[var(--s2)] space-y-[var(--s2)]">
              {rows.map((result, index) => (
                <li key={`${kind}-${index}`} className={BODY}>
                  <span className="font-semibold text-[color:var(--bone-100)]">{result.test}</span>
                  {' — '}
                  {valueLine(result)}
                  {' — '}
                  <span>{formatCalendarDay(result.administered_on) || result.administered_on}</span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {(data.results_truncated || data.mobility_truncated) && (
        <p className={BODY}>Older results are not shown here.</p>
      )}
      {data.mobility_unavailable && <p className={BODY}>Mobility results could not be loaded.</p>}
      {refreshFailed && <p className={BODY} role="status">Your results could not be refreshed just now.</p>}
    </>
  );
}
