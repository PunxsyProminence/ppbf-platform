'use client';

import React, { useEffect, useState } from 'react';

import { apiBase } from '@/lib/apiBase';

/* EXERCISES TO DO AT HOME (lane HOME-1, CAP-L-014 "Parent-safe exercise
   library"): the drills this gym's coaches marked safe to do at home, read
   only, from GET /api/pilot/drill-library?home_safe=1. A parent receives the
   athlete version of a drill (OD-2026-10-08-008 D9): name, purpose, setup,
   how to do it, and its coaching cues. Nothing here is per child; the list is
   the gym's. A read that did not answer says so; it is never "none marked". */

interface HomeExercise {
  drill_id: string;
  name: string;
  purpose: string;
  setup: string;
  execution: string;
  cues: string[];
}

type ReadState = { state: 'loading' } | { state: 'failed' } | { state: 'loaded'; drills: HomeExercise[] };

function isHomeExercise(value: unknown): value is HomeExercise {
  const row = value as Partial<HomeExercise> | null;
  return typeof row === 'object' && row !== null
    && typeof row.drill_id === 'string' && typeof row.name === 'string'
    && typeof row.purpose === 'string' && typeof row.setup === 'string'
    && typeof row.execution === 'string'
    && Array.isArray(row.cues) && row.cues.every((cue) => typeof cue === 'string');
}

export default function ParentHomeExercises() {
  const [read, setRead] = useState<ReadState>({ state: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/drill-library?home_safe=1`, {
          credentials: 'include',
          signal: controller.signal,
        });
        const payload = (await response.json().catch(() => ({}))) as { drills?: unknown };
        if (controller.signal.aborted) return;
        setRead(response.ok && Array.isArray(payload.drills) && payload.drills.every(isHomeExercise)
          ? { state: 'loaded', drills: payload.drills }
          : { state: 'failed' });
      } catch {
        if (!controller.signal.aborted) setRead({ state: 'failed' });
      }
    })();
    return () => controller.abort();
  }, []);

  return (
    <section aria-labelledby="home-exercises-heading" className="space-y-[var(--s3)]">
      <h3 id="home-exercises-heading" className="t-label">Exercises to do at home</h3>
      <p className="t-body">Drills the gym marked safe to do at home.</p>
      {read.state === 'loading' && <p className="t-muted">Loading…</p>}
      {read.state === 'failed' && (
        <p role="alert" className="t-body">
          The home exercises could not be loaded. This is not a statement that none have been marked.
        </p>
      )}
      {read.state === 'loaded' && read.drills.length === 0 && (
        <p className="t-muted">The gym has not marked any exercises safe to do at home yet.</p>
      )}
      {read.state === 'loaded' && read.drills.length > 0 && (
        <ul className="space-y-[var(--s3)]">
          {read.drills.map((drill) => (
            <li key={drill.drill_id} className="rounded-[var(--r-md)] border border-[color:rgba(0,0,0,.14)] bg-[var(--paper-2)] p-[var(--s4)]">
              <h4 className="t-body font-semibold">{drill.name}</h4>
              {drill.purpose && <p className="t-body mt-[var(--s2)]">{drill.purpose}</p>}
              {drill.setup && (
                <>
                  <p className="t-label mt-[var(--s3)]">Setup</p>
                  <p className="t-body">{drill.setup}</p>
                </>
              )}
              {drill.execution && (
                <>
                  <p className="t-label mt-[var(--s3)]">How to do it</p>
                  <p className="t-body whitespace-pre-line">{drill.execution}</p>
                </>
              )}
              {drill.cues.length > 0 && (
                <>
                  <p className="t-label mt-[var(--s3)]">Coaching cues</p>
                  <ul className="list-disc pl-[var(--s5)] t-body">
                    {drill.cues.map((cue, index) => <li key={`${index}-${cue}`}>{cue}</li>)}
                  </ul>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
