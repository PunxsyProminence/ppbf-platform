'use client';

import type { ClassifiedAttempt, RecoveryAttemptRow, RecoveryOutcome } from '@/src/lib/attemptRecovery';
import { buildBeyondBestEntries, type BeyondBestEntry } from '@/src/lib/beyondBest';
import { formatGymDateShort, formatGymDateTimeShort } from '@/src/lib/gymTime';

// GAIN-1 (CAP-G-013): "After a miss: beyond the best recorded before it" on the
// coach attempt log. It renders only the rows the page already loaded for the
// athlete on screen (the attempts the page has loaded, behind the page's existing
// gate); it fetches nothing and writes nothing. What happened, never why: no
// cause, score, rate, verdict or label. The rule is in src/lib/beyondBest.ts.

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

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const when = (attempt: ClassifiedAttempt) => formatGymDateTimeShort(attempt.row.attempted_at) ?? attempt.row.attempted_at;
const day = (attempt: ClassifiedAttempt) => formatGymDateShort(attempt.row.attempted_at) ?? attempt.row.attempted_at;

function withUnit(attempt: ClassifiedAttempt, value: number): string {
  const unit = METRICS[attempt.row.metric_kind]?.unit ?? '';
  return `${value}${unit.length > 2 ? ` ${unit}` : unit}`;
}

// RECOVER-1's form: "8 reps (target 10 reps)"; a symbol unit carries the metric's name: "Time 92s (target 90s)".
function numbers(attempt: ClassifiedAttempt, withLabel: boolean): string {
  const metric = METRICS[attempt.row.metric_kind] ?? { label: attempt.row.metric_kind.replaceAll('_', ' '), unit: '' };
  const label = withLabel && metric.unit.length <= 2 ? `${metric.label} ` : '';
  const achieved = attempt.achieved === null ? 'not counted' : withUnit(attempt, attempt.achieved);
  const target = attempt.target === null ? '' : ` (target ${withUnit(attempt, attempt.target)})`;
  return `${label}${achieved}${target}`;
}

// CHANGED-1's short form: "missed 7 reps (target 10 reps)".
const shortAttempt = (attempt: ClassifiedAttempt) => `${OUTCOME_WORDS[attempt.outcome]} ${numbers(attempt, false)}`;

function bestLine(entry: BeyondBestEntry): string {
  const { hardestTargetMade, bestResult } = entry.best;
  const target = hardestTargetMade && hardestTargetMade.target !== null
    ? `${withUnit(hardestTargetMade, hardestTargetMade.target)} (${day(hardestTargetMade)})`
    : 'none recorded';
  const result = bestResult && bestResult.achieved !== null
    ? `${withUnit(bestResult, bestResult.achieved)} (${day(bestResult)})`
    : 'none recorded';
  return `Best recorded before this miss in these attempts: hardest target made ${target} · best result ${result}`;
}

function beyondLine(entry: BeyondBestEntry): string {
  if (!entry.beyond) {
    if (!entry.best.hardestTargetMade && !entry.best.bestResult) {
      return 'No best recorded before this miss in these attempts, so nothing to go beyond';
    }
    return entry.between.length > 0 ? `Not yet beyond it · ${plural(entry.between.length, 'attempt')} since` : 'Not yet beyond it';
  }
  const { attempt, way, attemptsLater, daysLater } = entry.beyond;
  const ways = way === 'both'
    ? 'harder target made and better result'
    : way === 'harder_target_made'
      ? 'harder target made'
      : attempt.outcome === 'missed' ? 'better result (target missed)' : 'better result';
  const days = daysLater === null ? '' : daysLater === 0 ? ', same day' : `, ${plural(daysLater, 'day')} later`;
  return `Went beyond the best recorded before this miss: ${ways} · ${numbers(attempt, false)} · ${when(attempt)} · `
    + `${plural(attemptsLater, 'attempt')} later${days}`;
}

function betweenLine(entry: BeyondBestEntry): string | null {
  const label = entry.beyond ? 'In between' : 'Since this miss';
  if (entry.between.length === 0) return entry.beyond ? `${label}: no other attempts at this` : null;
  return `${label}: ${entry.between.map(shortAttempt).join(', ')}`;
}

export default function CoachBeyondBest({ athleteId, attempts }: { athleteId: string; attempts: readonly RecoveryAttemptRow[] }) {
  // As RECOVER-1: a row without its reviewed result cannot be read as made or missed.
  const unreadable = attempts.some((row) => row.effective_made === undefined);
  const entries = unreadable ? [] : buildBeyondBestEntries(attempts, athleteId);
  // How many of this athlete's attempts were read (other athletes' rows are not read).
  const readCount = attempts.filter((row) => row.athlete_id == null || row.athlete_id === athleteId).length;
  return (
    <section className="mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]" aria-labelledby="beyond-best-heading">
      <h2 id="beyond-best-heading" className="t-label">After a miss: beyond the best recorded before it</h2>
      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
        Each missed attempt below, this athlete&apos;s best at the same metric and place recorded before it, and the
        first later attempt that went beyond that best. When no assignment was recorded, attempts at the same
        metric and place are read together, whatever the drill; a recorded session id is its own place. From the{' '}
        {readCount} {readCount === 1 ? 'attempt' : 'attempts'} read for this athlete: a best recorded
        before them is not counted. Disputed and partly done attempts set no best and do not count as going beyond
        it. What happened, not why.
      </p>
      {unreadable ? (
        <p className="t-body mt-[var(--s3)]">Not shown: these attempts came without their reviewed result.</p>
      ) : entries.length === 0 ? (
        <p className="t-body mt-[var(--s3)]">No missed attempts in the {readCount} {readCount === 1 ? 'attempt' : 'attempts'} read for this athlete.</p>
      ) : (
        <ul className="mt-[var(--s3)] space-y-[var(--s2)]">
          {entries.map((entry) => {
            const between = betweenLine(entry);
            return (
              <li key={entry.miss.row.attempt_id} className="rounded-[var(--r-md)] p-[var(--s3)]">
                <p className="t-body font-semibold text-[color:var(--bone-100)]">
                  Missed · {numbers(entry.miss, true)} · {CONTEXTS[entry.miss.row.context_type] ?? entry.miss.row.context_type} · {when(entry.miss)}
                </p>
                <p className="t-body">{bestLine(entry)}</p>
                <p className="t-body">{beyondLine(entry)}</p>
                {between && <p className="t-body">{between}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
