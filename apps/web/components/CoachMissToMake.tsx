'use client';

import { useEffect, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import type { ClassifiedAttempt, RecoveryOutcome } from '@/src/lib/attemptRecovery';
import { formatGymDateShort, formatGymDateTimeShort } from '@/src/lib/gymTime';
import {
  buildMissToMakePairs,
  COMPARE_KEYS,
  executionStart,
  executionsDuring,
  holdEnd,
  holdsDuring,
  type CompareKey,
  type ExecutionRecord,
  type HoldRecord,
  type MissToMakeAttemptRow,
  type MissToMakePair,
} from '@/src/lib/missToMake';

// CHANGED-1 (CAP-G-017): "Missed, then made" on the coach attempt log. For one
// athlete, each miss that RECOVER-1 says was made again, beside the make, and
// what was recorded for the athlete in between. It reads three existing staff
// GETs for the athlete on screen, each behind its own gate (attempts already
// loaded by the page; intervention executions; training holds, OVERWATCH GO on
// #2526 Q1 A). It sends no write of its own; the holds GET it calls runs that
// GET's existing expired-hold sweep (trainingHolds.ts sweepExpiredHolds), as
// every staff read of it does. Differences in the records, never reasons:
// no cause, score, verdict or label. The rule is in src/lib/missToMake.ts.

// The page's own metric and context words, copied (not shared) as RECOVER-1 did.
const METRICS: Record<string, { label: string; unit: string }> = {
  reps: { label: 'Reps', unit: 'reps' },
  time_seconds: { label: 'Time', unit: 's' },
  distance_m: { label: 'Distance', unit: 'm' },
  load_kg: { label: 'Load', unit: 'kg' },
  rounds: { label: 'Rounds', unit: 'rounds' },
  hold_seconds: { label: 'Hold', unit: 's' },
};

const CONTEXTS: Record<string, string> = {
  open_floor: 'Open floor',
  session: 'Session',
  drill_assignment: 'Drill assignment',
  assessment: 'Assessment',
  film_study: 'Film study',
  technical_sparring: 'Technical sparring',
  sparring_games: 'Sparring games',
  sparring_drills: 'Sparring drills',
  open_sparring: 'Open sparring',
};

// RECOVER-1's outcome words.
const OUTCOME_WORDS: Record<RecoveryOutcome, string> = {
  made: 'made',
  missed: 'missed',
  measurement: 'measured',
  partly_done: 'partly done',
  disputed: 'disputed',
};

const LINE_LABELS: Record<CompareKey, string> = {
  target: 'Target',
  result: 'Result',
  review: 'Coach review',
  recorder: 'Recorded by',
  note: 'Note',
};

const REVIEW_WORDS: Record<string, string> = { confirmed: 'Confirmed', corrected: 'Corrected', disputed: 'Disputed' };
const RECORDER_WORDS: Record<string, string> = { athlete: 'athlete', coach: 'coach', organization_admin: 'staff', admin: 'staff' };
const EXECUTION_STATUS_WORDS: Record<string, string> = { in_progress: 'in progress', completed: 'completed', stopped: 'stopped' };
const HOLD_SCOPE_WORDS: Record<string, string> = {
  all_training: 'All training',
  contact_only: 'No contact',
  conditioning_only: 'Conditioning only',
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const when = (attempt: ClassifiedAttempt) => formatGymDateTimeShort(attempt.row.attempted_at) ?? attempt.row.attempted_at;
const day = (iso: string) => formatGymDateShort(iso) ?? iso;

function withUnit(attempt: ClassifiedAttempt, value: number): string {
  const unit = METRICS[attempt.row.metric_kind]?.unit ?? '';
  return `${value}${unit.length > 2 ? ` ${unit}` : unit}`;
}

function cell(attempt: ClassifiedAttempt, key: CompareKey): string {
  const row = attempt.row as MissToMakeAttemptRow;
  switch (key) {
    case 'target': return attempt.target === null ? 'No target' : withUnit(attempt, attempt.target);
    case 'result': return attempt.achieved === null ? 'not counted' : withUnit(attempt, attempt.achieved);
    case 'review': return REVIEW_WORDS[row.review_state ?? ''] ?? 'Not reviewed';
    case 'recorder': return RECORDER_WORDS[row.recorded_by_role ?? ''] ?? 'unknown';
    case 'note': return row.note?.trim() ? row.note.trim() : 'No note';
  }
}

function shortAttempt(attempt: ClassifiedAttempt): string {
  const achieved = attempt.achieved === null ? 'not counted' : withUnit(attempt, attempt.achieved);
  const target = attempt.target === null ? '' : ` (target ${withUnit(attempt, attempt.target)})`;
  return `${OUTCOME_WORDS[attempt.outcome]} ${achieved}${target}`;
}

function betweenLine(pair: MissToMakePair): string {
  const days = pair.daysBetween === 0 ? 'same day' : plural(pair.daysBetween, 'day');
  const same = pair.between.length === 0 ? 'no other attempts' : pair.between.map(shortAttempt).join(', ');
  return `Between them: ${days} · Read together: ${same} · ${plural(pair.otherBetween, 'attempt')} read separately`;
}

type Read<T> = { state: 'loading' } | { state: 'failed' } | { state: 'loaded'; items: T[] };

function readLines<T>(read: Read<T>, failed: string, during: (items: T[]) => T[], line: (item: T) => string): string[] {
  if (read.state === 'loading') return ['Reading…'];
  if (read.state === 'failed') return [failed];
  const items = during(read.items);
  return items.length === 0 ? ['None recorded'] : items.map(line);
}

function executionLine(item: ExecutionRecord): string {
  const start = executionStart(item);
  const from = start === null ? 'start not on this corrected record' : day(start);
  return `${item.protocol_title?.trim() || 'Untitled protocol'} · ${EXECUTION_STATUS_WORDS[item.status] ?? item.status} · `
    + `${from} to ${item.actual_end ? day(item.actual_end) : 'no end recorded'}`;
}

function holdLine(hold: HoldRecord): string {
  const end = holdEnd(hold);
  const ended = end === null ? 'still active' : `${hold.lifted_at ? 'lifted' : 'expired'} ${day(end)}`;
  return `${HOLD_SCOPE_WORDS[hold.scope] ?? hold.scope} · placed ${day(hold.placed_at)} · ${ended}`;
}

export default function CoachMissToMake({ athleteId, attempts }: { athleteId: string; attempts: readonly MissToMakeAttemptRow[] }) {
  // As RECOVER-1: a row without its reviewed result cannot be read as made or missed.
  const unreadable = attempts.some((row) => row.effective_made === undefined);
  const pairs = unreadable ? [] : buildMissToMakePairs(attempts, athleteId);
  // 27C-F3: the count actually read (the newest 50, plus any older ones the coach asked for).
  const readWords = `${attempts.length} ${attempts.length === 1 ? 'attempt' : 'attempts'}`;
  const hasPairs = pairs.length > 0;
  // CLASSRUN-1 (R2 B-F10): interventions and holds are read with each set of comparisons, not once per
  // athlete. A read belongs to the comparisons it was made for: when they change (a new attempt, older
  // ones loaded) the lines show "Reading…" until the new read answers, never "None recorded" from a
  // read made before the new pair existed. An answer for an earlier set is dropped (the read is aborted).
  const readKey = pairs.map((pair) => `${pair.miss.row.attempt_id}>${pair.make.row.attempt_id}`).join('|');
  const [executionsRead, setExecutions] = useState<{ key: string; read: Read<ExecutionRecord> } | null>(null);
  const [holdsRead, setHolds] = useState<{ key: string; read: Read<HoldRecord> } | null>(null);
  const executions: Read<ExecutionRecord> = executionsRead?.key === readKey ? executionsRead.read : { state: 'loading' };
  const holds: Read<HoldRecord> = holdsRead?.key === readKey ? holdsRead.read : { state: 'loading' };

  useEffect(() => {
    if (!hasPairs) return;
    const controller = new AbortController();
    const key = readKey;
    const query = `athlete_id=${encodeURIComponent(athleteId)}`;
    async function load<T>(path: string, pick: (payload: unknown) => unknown, set: (read: { key: string; read: Read<T> }) => void) {
      try {
        const response = await fetch(`${apiBase()}${path}?${query}`, { credentials: 'include', signal: controller.signal });
        if (!response.ok) throw new Error('not read');
        const items = pick(await response.json());
        if (!Array.isArray(items)) throw new Error('not read');
        if (!controller.signal.aborted) set({ key, read: { state: 'loaded', items: items as T[] } });
      } catch {
        if (!controller.signal.aborted) set({ key, read: { state: 'failed' } });
      }
    }
    void load<ExecutionRecord>('/api/pilot/coach/intervention-executions',
      (payload) => (payload as { items?: unknown } | null)?.items, setExecutions);
    void load<HoldRecord>('/api/pilot/training-holds', (payload) => {
      const body = payload as { ok?: unknown; holds?: unknown } | null;
      return body?.ok === true ? body.holds : null;
    }, setHolds);
    return () => controller.abort();
  }, [athleteId, hasPairs, readKey]);

  return (
    <section data-kept="" className="mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]" aria-labelledby="miss-to-make-heading">
      <h2 id="miss-to-make-heading" className="t-label">Missed, then made: what was recorded differently</h2>
      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
        Each missed attempt that was later made at the same or a harder target, beside the make, and what was
        recorded for this athlete in between. These are differences in the records, not reasons. Nothing here says why.
      </p>
      <p className="t-body text-[color:var(--bone-300)]">
        When no assignment was recorded, attempts at the same metric and place are read together, whatever the
        drill; a recorded session id is its own place. Drill and scale level are not compared here.
      </p>
      {unreadable ? (
        <p className="t-body mt-[var(--s3)]">Not shown: these attempts came without their reviewed result.</p>
      ) : !hasPairs ? (
        <p className="t-body mt-[var(--s3)]">
          No missed attempt in the {readWords} read for this athlete was made again at the same or a harder target.
        </p>
      ) : (
        <ul className="mt-[var(--s3)] space-y-[var(--s3)]">
          {pairs.map((pair) => (
            <li key={pair.miss.row.attempt_id} className="rounded-[var(--r-md)] p-[var(--s3)]">
              <p className="t-body font-semibold text-[color:var(--bone-100)]">
                Missed {when(pair.miss)}, then made {when(pair.make)} ·{' '}
                {METRICS[pair.miss.row.metric_kind]?.label ?? pair.miss.row.metric_kind} ·{' '}
                {CONTEXTS[pair.miss.row.context_type] ?? pair.miss.row.context_type}
              </p>
              <table className="t-body mt-[var(--s2)] w-full text-left">
                <thead>
                  <tr>
                    <th scope="col"><span className="sr-only">Record</span></th>
                    <th scope="col">Missed</th>
                    <th scope="col">Made</th>
                    <th scope="col"><span className="sr-only">Same or different</span></th>
                  </tr>
                </thead>
                <tbody>
                  {COMPARE_KEYS.map((key) => (
                    <tr key={key}>
                      <th scope="row">{LINE_LABELS[key]}</th>
                      <td>{cell(pair.miss, key)}</td>
                      <td>{cell(pair.make, key)}</td>
                      <td>{pair.differs[key] ? 'recorded differently' : 'same'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="t-body mt-[var(--s2)]">{betweenLine(pair)}</p>
              <p className="t-body mt-[var(--s2)]">Interventions recorded during this time:</p>
              <ul className="t-body">
                {readLines(executions, 'Interventions could not be read', (items) => executionsDuring(pair, items, athleteId), executionLine)
                  .map((line, index) => <li key={index}>{line}</li>)}
              </ul>
              <p className="t-body mt-[var(--s2)]">Training holds recorded during this time (from the training holds record):</p>
              <ul className="t-body">
                {readLines(holds, 'Holds could not be read', (items) => holdsDuring(pair, items, athleteId), holdLine)
                  .map((line, index) => <li key={index}>{line}</li>)}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
