'use client';

import { formatGymDateTimeShort } from '@/src/lib/gymTime';
import {
  buildRecoveryEntries,
  type ClassifiedAttempt,
  type RecoveryAttemptRow,
  type RecoveryEntry,
  type RecoveryOutcome,
} from '@/src/lib/attemptRecovery';

// RECOVER-1 (CAP-G-018, CAP-G-019): "After a miss" on the coach attempt log.
// It renders only the rows the page already loaded for the athlete on screen
// (the attempts GET's newest 50, behind the page's existing gate); it fetches
// nothing and writes nothing. What happened, never why: no score, rate,
// average, flag or comparison. The rule is in src/lib/attemptRecovery.ts.

// The page's own metric words, copied (not shared) so the page is untouched.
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

const OUTCOME_WORDS: Record<RecoveryOutcome, string> = {
  made: 'made',
  missed: 'missed',
  measurement: 'measured',
  partly_done: 'partly done',
  disputed: 'disputed',
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

// "8 reps (target 10 reps)"; a symbol unit carries the metric's name: "Time 92s (target 90s)".
function numbers(attempt: ClassifiedAttempt, withLabel: boolean): string {
  const metric = METRICS[attempt.row.metric_kind] ?? { label: attempt.row.metric_kind.replaceAll('_', ' '), unit: '' };
  const spoken = metric.unit.length > 2 ? ` ${metric.unit}` : metric.unit;
  const label = withLabel && metric.unit.length <= 2 ? `${metric.label} ` : '';
  const achieved = attempt.achieved === null ? 'not counted' : `${attempt.achieved}${spoken}`;
  const target = attempt.target === null ? '' : ` (target ${attempt.target}${spoken})`;
  return `${label}${achieved}${target}`;
}

const when = (attempt: ClassifiedAttempt) => formatGymDateTimeShort(attempt.row.attempted_at) ?? attempt.row.attempted_at;

function recoveryLine(entry: RecoveryEntry): string {
  if (entry.madeAgain) {
    const { attemptsLater, daysLater } = entry.madeAgain;
    const days = daysLater === 0 ? 'same day' : `${plural(daysLater, 'day')} later`;
    return `Made again: ${plural(attemptsLater, 'attempt')} later, ${days}`;
  }
  return entry.attemptsSince > 0
    ? `Not made again yet · ${plural(entry.attemptsSince, 'attempt')} since`
    : 'Not made again yet';
}

export default function CoachAttemptRecovery({ attempts }: { attempts: readonly RecoveryAttemptRow[] }) {
  // The attempts GET returns the reviewed result on every row. A row without it
  // cannot be read as made or missed, so the section says so rather than
  // showing "no missed attempts" it does not know.
  const unreadable = attempts.some((row) => row.effective_made === undefined);
  const entries = unreadable ? [] : buildRecoveryEntries(attempts);
  // 27C-F3: the count actually read (the newest 50, plus any older ones the coach asked for).
  const readWords = `${attempts.length} ${attempts.length === 1 ? 'attempt' : 'attempts'}`;
  return (
    <section className="mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]" aria-labelledby="attempt-recovery-heading">
      <h2 id="attempt-recovery-heading" className="t-label">After a miss</h2>
      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
        Each missed attempt below, the next attempt at the same metric and place, and when it was made
        again. Without an assignment, attempts at the same metric and place are read together, whatever the
        drill; a session picked for an attempt is its own place. From the {readWords} read for this athlete. What
        happened, not why.
      </p>
      {unreadable ? (
        <p className="t-body mt-[var(--s3)]">Not shown: these attempts came without their reviewed result.</p>
      ) : entries.length === 0 ? (
        <p className="t-body mt-[var(--s3)]">No missed attempts in the {readWords} read for this athlete.</p>
      ) : (
        <ul className="mt-[var(--s3)] space-y-[var(--s2)]">
          {entries.map((entry) => (
            <li key={entry.miss.row.attempt_id} className="rounded-[var(--r-md)] p-[var(--s3)]">
              <p className="t-body font-semibold text-[color:var(--bone-100)]">
                Missed · {numbers(entry.miss, true)} · {CONTEXTS[entry.miss.row.context_type] ?? entry.miss.row.context_type} · {when(entry.miss)}
              </p>
              <p className="t-body">
                {entry.next
                  ? `Next attempt: ${OUTCOME_WORDS[entry.next.outcome]} · ${numbers(entry.next, false)} · ${when(entry.next)}`
                  : 'No attempt at this since'}
              </p>
              <p className="t-body">{recoveryLine(entry)}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
