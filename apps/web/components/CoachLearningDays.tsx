'use client';

import { useEffect, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { attemptWords, buildLearningDays, checkInWords, type LearningDay, type LearningDaysPayload,
  LEARNING_DAYS_ATTEMPT_LIMIT, markWords } from '@/src/lib/learningDays';
import { WELLNESS_SCALE_KEYS } from '@/src/shared/wellnessScales';

// READY-1 (CAP-J-013): the selected athlete's own check-in answers beside what
// was recorded for learning, day by day. The route decides access; read only.
// The rule and the words are in src/lib/learningDays.ts.

type Read =
  | { status: 'loading' }
  | { status: 'no_access' }
  | { status: 'unavailable' }
  | { status: 'loaded'; payload: LearningDaysPayload };

export const LEARNING_DAYS_INTRO = (name: string) =>
  `What ${name} answered on their own check-in each day, every 1-5 answer on its own scale in the words they picked it by and sleep in hours, beside what was recorded for learning that day. They were recorded the same day; nothing here says one caused or predicts the other.`;
export const LEARNING_DAYS_LEFT_OUT = 'Days with no check-in and nothing recorded for learning are left out.';
export const LEARNING_DAYS_NONE = 'No check-ins and nothing recorded for learning in the last 14 days.';
export const LEARNING_DAYS_TRUNCATED = `Only the newest ${LEARNING_DAYS_ATTEMPT_LIMIT} attempts were read, so earlier days here may hold more attempts than are listed.`;
// The two sentences CoachAthleteRecords.tsx uses for the same outcomes.
const NO_ACCESS = 'You don’t have access to this athlete’s records. They are shown to the coaches and organization admins of the athlete’s own gym.';
const READ_FAILED = 'This could not be loaded. That is not a statement that nothing is recorded -- try again in a minute.';

// A stored answer is a finite number or null; anything else (a missing key, a
// string) makes the response unreadable rather than sliding into "Not reported"
// (CoachWorkspace.tsx isStoredAnswer, same rule).
const isAnswer = (value: unknown) => value === null || (typeof value === 'number' && Number.isFinite(value));

function isPayload(value: unknown): value is LearningDaysPayload {
  const v = value as Partial<LearningDaysPayload> | null;
  return !!v && typeof v.from === 'string' && typeof v.to === 'string' && Array.isArray(v.check_ins)
    && Array.isArray(v.attempts) && Array.isArray(v.independent) && typeof v.attempts_truncated === 'boolean'
    && v.check_ins.every((row) => typeof row?.checked_in_on === 'string'
      && ['sleep_hours', ...WELLNESS_SCALE_KEYS].every((key) => isAnswer((row as Record<string, unknown>)[key])));
}

function Day({ entry }: { entry: LearningDay }) {
  const checkIn = entry.checkIn ? checkInWords(entry.checkIn) : null;
  const nothingForLearning = entry.attempts.length === 0 && entry.marks.length === 0;
  return (
    <li className="rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s3)] space-y-[var(--s2)]">
      <h4 className="t-label">{formatCalendarDay(entry.day)}</h4>
      <div className="grid gap-[var(--s3)] md:grid-cols-2">
        <div className="space-y-[var(--s1)]">
          <p className="t-eyebrow">Check-in</p>
          {!checkIn ? (
            <p className="t-muted">No check-in recorded this day.</p>
          ) : (
            <ul className="space-y-[var(--s1)]">
              {checkIn.sleep && <li className="t-data">{checkIn.sleep}</li>}
              {checkIn.answered.map((line) => <li key={line} className="t-data">{line}</li>)}
              {checkIn.notReported.length > 0 && (
                <li className="t-muted">Not reported: {checkIn.notReported.join(', ')}</li>
              )}
            </ul>
          )}
        </div>
        <div className="space-y-[var(--s1)]">
          <p className="t-eyebrow">Recorded for learning</p>
          {nothingForLearning ? (
            <p className="t-muted">Nothing recorded for learning this day.</p>
          ) : (
            <ul className="space-y-[var(--s1)]">
              {entry.attempts.map((attempt) => {
                const words = attemptWords(attempt);
                return (
                  <li key={`${attempt.attempted_at}|${words.line}`} className="t-data">
                    {words.line}
                    {words.review && <span className="block t-muted">{words.review}</span>}
                  </li>
                );
              })}
              {entry.marks.map((mark) => (
                <li key={`mark|${mark.drill_name}`} className="t-data">{markWords(mark)}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </li>
  );
}

export default function CoachLearningDays({ athleteId, athleteName }: { athleteId: string; athleteName: string }) {
  const [attempt, setAttempt] = useState(0);
  // Each answer is tagged with the request it answers, so another athlete or a
  // retry reads as loading until its own answer lands (as CoachAthleteRecords does).
  const requestKey = `${athleteId}|${attempt}`;
  const [answer, setAnswer] = useState<{ key: string; read: Read } | null>(null);
  const read: Read = answer && answer.key === requestKey ? answer.read : { status: 'loading' };

  useEffect(() => {
    const controller = new AbortController();
    const setRead = (value: Read) => setAnswer({ key: requestKey, read: value });
    (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/coach/learning-days?athlete_id=${encodeURIComponent(athleteId)}`,
          { method: 'GET', credentials: 'include', signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        if (response.status === 403) return setRead({ status: 'no_access' });
        if (!response.ok) throw new Error(`read failed: ${response.status}`);
        const payload: unknown = await response.json();
        if (controller.signal.aborted) return;
        if (!isPayload(payload)) throw new Error('response unreadable');
        setRead({ status: 'loaded', payload });
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error({ event: 'coach-learning-days-load-failed', error });
        setRead({ status: 'unavailable' });
      }
    })();
    return () => controller.abort();
  }, [athleteId, requestKey]);

  const days = read.status === 'loaded' ? buildLearningDays(read.payload) : [];
  return (
    <section
      aria-labelledby="coach-learning-days-heading"
      className="md:col-span-2 mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s3)]"
    >
      <h3 id="coach-learning-days-heading" className="t-eyebrow">Check-ins beside learning, day by day: {athleteName}</h3>
      <p className="t-body">{LEARNING_DAYS_INTRO(athleteName)}</p>
      {read.status === 'loading' && <p className="t-muted">Loading the check-ins and learning records...</p>}
      {read.status === 'no_access' && <p className="t-body">{NO_ACCESS}</p>}
      {read.status === 'unavailable' && (
        <div className="space-y-[var(--s2)]">
          <p className="t-body">{READ_FAILED}</p>
          <button type="button" className="btn btn--ghost" onClick={() => setAttempt((n) => n + 1)} aria-label="Try loading the check-ins and learning records again">
            Try again
          </button>
        </div>
      )}
      {read.status === 'loaded' && (days.length === 0 ? (
        <p className="t-muted">{LEARNING_DAYS_NONE}</p>
      ) : (
        <>
          <ul className="space-y-[var(--s3)]">
            {days.map((entry) => <Day key={entry.day} entry={entry} />)}
          </ul>
          <p className="t-muted">{LEARNING_DAYS_LEFT_OUT}</p>
          {read.payload.attempts_truncated && <p className="t-muted">{LEARNING_DAYS_TRUNCATED}</p>}
        </>
      ))}
    </section>
  );
}
