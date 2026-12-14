// READY-1 (CAP-J-013; docs/current/READY1_PLAN.md, OVERWATCH GO on #2533):
// one athlete's own check-in answers beside what was recorded for learning,
// day by day. Pure: it groups and words what GET /api/pilot/coach/learning-days
// returned. Each answered item is its own line, on its own scale, in the words
// the athlete picked it by; nothing is computed from a check-in value (no total,
// average, band, colour or verdict; never ordered by value; wellnessScales.ts
// "NOT A READINESS SCORE"). Recorded the same day, never "because".
// Attempts are worded as the coach attempt log words them
// (app/coach/attempt-log/page.tsx): source numbers, a coach review beside them.

import { WELLNESS_SCALES, type WellnessScaleKey, wellnessAnchor } from '../shared/wellnessScales';
import { formatGymTimeOfDay, gymDayIso } from './gymTime';

/** Gym days in the window, today included; the most attempts read (listAttempts' ceiling). */
export const LEARNING_DAYS_WINDOW = 14;
export const LEARNING_DAYS_ATTEMPT_LIMIT = 200;

export type LearningCheckIn = { checked_in_on: string; sleep_hours: number | null } & Record<WellnessScaleKey, number | null>;

export interface LearningAttempt {
  attempted_at: string;
  metric_kind: string;
  direction: string;
  context_type: string;
  target_value: string | null;
  achieved_value: string;
  made: boolean | null;
  review_state: 'confirmed' | 'corrected' | 'disputed' | null;
  corrected_target_value: string | null;
  corrected_achieved_value: string | null;
  corrected_made: boolean | null;
  partly_done: boolean;
}

export interface LearningMark { performed_on: string; drill_name: string; marked_by_name: string | null }

export interface LearningDaysPayload {
  from: string;
  to: string;
  check_ins: LearningCheckIn[];
  attempts: LearningAttempt[];
  attempts_truncated: boolean;
  independent: LearningMark[];
}

/** One gym day; attempts oldest first, as they happened. */
export interface LearningDay { day: string; checkIn: LearningCheckIn | null; attempts: LearningAttempt[]; marks: LearningMark[] }

const DAY_MS = 86_400_000;

/** The first gym day of the window ending on `today` (a 'YYYY-MM-DD' gym day). */
export function windowStart(today: string, days: number = LEARNING_DAYS_WINDOW): string {
  const [y, m, d] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - (days - 1) * DAY_MS).toISOString().slice(0, 10);
}

export function inWindow(day: string | null, from: string, to: string): day is string {
  return day !== null && day >= from && day <= to;
}

/** The gym day an attempt happened on, not the server's (UTC) day. */
export function attemptDay(attempt: Pick<LearningAttempt, 'attempted_at'>): string | null {
  return gymDayIso(attempt.attempted_at);
}

/** Every day in the window with a check-in or a learning record, newest first. */
export function buildLearningDays(payload: LearningDaysPayload): LearningDay[] {
  const days = new Map<string, LearningDay>();
  const dayFor = (day: string) => {
    let entry = days.get(day);
    if (!entry) {
      entry = { day, checkIn: null, attempts: [], marks: [] };
      days.set(day, entry);
    }
    return entry;
  };
  for (const checkIn of payload.check_ins) {
    if (inWindow(checkIn.checked_in_on, payload.from, payload.to)) dayFor(checkIn.checked_in_on).checkIn = checkIn;
  }
  for (const attempt of payload.attempts) {
    const day = attemptDay(attempt);
    if (inWindow(day, payload.from, payload.to)) dayFor(day).attempts.push(attempt);
  }
  for (const mark of payload.independent) {
    if (inWindow(mark.performed_on, payload.from, payload.to)) dayFor(mark.performed_on).marks.push(mark);
  }
  for (const entry of days.values()) {
    entry.attempts.sort((a, b) => Date.parse(a.attempted_at) - Date.parse(b.attempted_at));
  }
  return [...days.values()].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

const itemLabel = (key: WellnessScaleKey) => key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, ' ');

/** The athlete's own answers in WELLNESS_SCALES order (never by value); a skipped
 * item is named in notReported ("Not reported", the owner's wording: what the record
 * holds, never what the athlete did with the question). */
export function checkInWords(checkIn: LearningCheckIn): { answered: string[]; sleep: string | null; notReported: string[] } {
  const answered: string[] = [];
  const notReported: string[] = [];
  for (const scale of WELLNESS_SCALES) {
    const value = checkIn[scale.key];
    if (value === null || value === undefined) {
      notReported.push(itemLabel(scale.key));
      continue;
    }
    const anchor = wellnessAnchor(scale.key, value);
    // Out of scale: the number alone, never another number's words (as the coach panel does).
    answered.push(anchor === null ? `${scale.question} ${value}` : `${scale.question} ${value} of 5 — ${anchor}`);
  }
  const hours = checkIn.sleep_hours;
  const sleep = hours === null || hours === undefined ? null : `Sleep: ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  if (sleep === null) notReported.unshift('Sleep');
  return { answered, sleep, notReported };
}

// The attempt log's own units, copied (not shared) so its page is untouched.
const UNITS: Record<string, string> = { reps: 'reps', time_seconds: 's', distance_m: 'm', load_kg: 'kg', rounds: 'rounds', hold_seconds: 's' };

const spokenUnit = (unit: string) => (unit.length > 2 ? ` ${unit}` : unit);

function numbers(achieved: string | null, target: string | null, unit: string): string {
  const spoken = spokenUnit(unit);
  return `${achieved ?? '?'}${spoken}${target ? ` / target ${target}${spoken}` : ''}`;
}

// The log's own two words for "no verdict": 'measured' on the source badge,
// 'measurement' on a coach correction (attempt-log/page.tsx:110-113, :224, :255).
const verdict = (made: boolean | null, none: string) => (made === null ? none : made ? 'made' : 'missed');

/** One attempt, in the attempt log's words: "8 reps / target 10 reps — missed · open floor · 6:42 PM". */
export function attemptWords(attempt: LearningAttempt): { line: string; review: string | null } {
  const unit = UNITS[attempt.metric_kind] ?? '';
  const outcome = attempt.partly_done ? 'partly done' : verdict(attempt.made, 'measured');
  const kind = attempt.metric_kind === unit ? '' : `${attempt.metric_kind.replaceAll('_', ' ')} · `;
  const time = formatGymTimeOfDay(attempt.attempted_at);
  const line = `${numbers(attempt.achieved_value, attempt.target_value, unit)} — ${outcome} · ${kind}${attempt.context_type.replaceAll('_', ' ')}${time ? ` · ${time}` : ''}`;
  const review = attempt.review_state === 'confirmed' ? 'Coach confirmed this attempt.'
    : attempt.review_state === 'disputed' ? 'Coach disputed this attempt.'
    : attempt.review_state === 'corrected'
      ? `Coach correction: ${numbers(attempt.corrected_achieved_value, attempt.corrected_target_value, unit)} — ${verdict(attempt.corrected_made, 'measurement')}`
      : null;
  return { line, review };
}

/** One independent execution mark (CAP-F-013), as "Did it on their own" names it. */
export function markWords(mark: LearningMark): string {
  return `Did ${mark.drill_name} on their own for the first time${mark.marked_by_name ? ` · marked by ${mark.marked_by_name}` : ''}`;
}
