'use client';

import { useEffect, useState } from 'react';
import { classesLineSentences, FloorLines, useOnTheFloorClasses, type ClassesState } from './OnTheFloorClassesLine';
import { apiBase } from '@/lib/apiBase';

/**
 * THE "ON THE FLOOR NOW" LINE, for coaches and the gym admin (lane W4-3, FN-3;
 * W4 item 3). It reads GET /api/pilot/on-the-floor (onTheFloor.ts, FN-1) once,
 * when the page opens; a refresh of the page reads it again. Nothing is pushed
 * live (Jason, FN0-Q2 A: "the line refreshes when the page opens or is
 * refreshed"). On the coach home it is handed the home's one read instead
 * (useCoachFloorRead, CHALKBOARD-1 PR b3), which the class board shares and
 * reads again on return, focus and every two minutes (Overwatch GO, #2772).
 *
 * THE WORDS are Jason's (FN0-Q2 A) and App Overwatch's QA A (#2192, 7164371671):
 *   - "On the floor now: [names]"
 *   - "Nobody is counted on the floor right now."
 *   - "Who is on the floor could not be checked."
 *   - "Checking who is on the floor..." while the read is in progress.
 * A failed or unfinished read never reads as "Nobody" (FN-0 F15; the kernel
 * floor, "an unknown value never looks complete or zero").
 *
 * ABOVE THE NAMES (QB; FN-4b, GO on #2192, 7206014991): the classes running now
 * and each TV session's round, from the shared classes read (OnTheFloorClassesLine),
 * and "[n] on the floor now", where n is the number of names (QG A). The two reads
 * are one line: until both are in it is checking, and if either fails the whole
 * line could not be checked, so a half-read line never stands as the whole.
 * Presence only (FN-0 F12): no hold, pain or readiness.
 * Nothing from the line is kept in device storage (FN-0 F10; GO correction d).
 * No warning colour: a neutral line in the page's body type, at the floor size.
 */

export interface CountedAthlete {
  readonly athlete_id: string;
  readonly full_name: string;
}

/** The names read: the last good answer, kept when a later read fails (the coach home's board shows it as "Last known"). */
export interface FloorRead {
  readonly state: 'loading' | 'loaded' | 'failed';
  /** null until one read has answered. */
  readonly last: readonly CountedAthlete[] | null;
}

function isCountedAthlete(value: unknown): value is CountedAthlete {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  // A blank name would read "On the floor now: " with nobody after it, so it is a malformed answer.
  return typeof row.athlete_id === 'string' && typeof row.full_name === 'string' && row.full_name.trim() !== '';
}

/** One answer of GET /api/pilot/on-the-floor, checked; null for a failed or malformed one. */
export function parseFloorNames(ok: boolean, payload: unknown): readonly CountedAthlete[] | null {
  const body = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const athletes = body.athletes;
  return ok && body.ok === true && Array.isArray(athletes) && athletes.every(isCountedAthlete) ? athletes : null;
}

export const ON_THE_FLOOR_WORDS = {
  checking: 'Checking who is on the floor...',
  failed: 'Who is on the floor could not be checked.',
  nobody: 'Nobody is counted on the floor right now.',
  lead: 'On the floor now: ',
  count: ' on the floor now',
} as const;

/**
 * `read`: the coach home's one read of the names and the classes (useCoachFloorRead, CHALKBOARD-1 PR b3),
 * shared with the board so the two never differ. Without it the line reads both once, when the page opens.
 */
export default function OnTheFloorStaffLine({ read }: { readonly read?: { readonly names: FloorRead; readonly classes: ClassesState } }) {
  return read ? <StaffLines names={read.names} classes={read.classes} /> : <StaffLineOwnRead />;
}

function StaffLineOwnRead() {
  const [names, setNames] = useState<FloorRead>({ state: 'loading', last: null });
  const classes = useOnTheFloorClasses('coach');

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/on-the-floor`, {
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal,
        });
        const payload: unknown = await response.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        const athletes = parseFloorNames(response.ok, payload);
        setNames(athletes ? { state: 'loaded', last: athletes } : { state: 'failed', last: null });
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
        setNames({ state: 'failed', last: null });
      }
    })();
    return () => controller.abort();
  }, []);

  return <StaffLines names={names} classes={classes} />;
}

function StaffLines({ names, classes }: { readonly names: FloorRead; readonly classes: ClassesState }) {
  let lines: string[];
  // Failed before checking: one read failed while the other hangs reads as failed, not as checking forever.
  const failed = names.state === 'failed' || classes.state === 'failed';
  const checking = !failed && (names.state === 'loading' || classes.state === 'loading');
  const athletes = names.last ?? [];
  if (failed) lines = [ON_THE_FLOOR_WORDS.failed];
  else if (checking || classes.state !== 'read') lines = [ON_THE_FLOOR_WORDS.checking];
  else if (athletes.length === 0) lines = [...classesLineSentences(classes.read), ON_THE_FLOOR_WORDS.nobody];
  else {
    lines = [
      ...classesLineSentences(classes.read),
      `${athletes.length}${ON_THE_FLOOR_WORDS.count}`,
      `${ON_THE_FLOOR_WORDS.lead}${athletes.map((athlete) => athlete.full_name).join(', ')}`,
    ];
  }

  return (
    <section aria-label="Who is on the floor" className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
      <FloorLines lines={lines} busy={checking} />
    </section>
  );
}
