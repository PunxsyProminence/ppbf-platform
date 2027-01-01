'use client';

import { useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDay } from '@/src/lib/gymTime';

/*
 * THE CALLER'S OWN COACH PAIRS AGAINST THE DOUBLE-CODING SHARE, READ ONLY
 * (ALGO-PAIR-SHARE-WARN, PunxsyProminence/ppbf-platform#3005; audit SIA-27).
 *
 * From GET /api/pilot/coach/behaviour-double-read (staff only). A pair that
 * passes the agreement check stops counting once too few of its sessions are
 * marked by both, so this says how close each one is before that happens. It
 * covers every athlete, not the one whose passbook is open, and is counted to
 * the end of the last gym day that has ended. Every figure in the words comes
 * from the bars in force. A failed read says so and is never "no pairs".
 *
 * All words are in WORDS, approved on #3005 (comment 8095627978). Each sentence
 * that states a rule is held to the engine in pairDoubleReadShare.test.ts.
 * "Your own marks count only if ..." is tiers.ts: a person's reading counts
 * only when its coach is in some calibrated pair.
 */

const WORDS = {
  heading: 'Your double-marking',
  intro: (pct: string, days: number, day: string) => `All athletes. To stay calibrated with a colleague on a behaviour, you must both mark the same attempt in at least ${pct}% of the sessions where either of you marked it, over the last ${days} days. You must also keep agreeing, which this does not show. Counted to the end of ${day}.`,
  line: (behaviour: string, name: string, both: number, either: number) => `${behaviour}, with ${name}: you both marked the same attempt in ${both} of ${either} sessions.`,
  room: (n: number) => `If nothing else changes, the share still holds with ${n === 1 ? '1 more session' : `up to ${n} more sessions`} where you don’t both mark the same attempt.`,
  atBar: 'One more session without an attempt you both mark puts this pair under. Next time, both mark the same attempts, each on your own screen, without comparing.',
  below: (day: string) => `At the end of ${day} this pair was under the share, so attempts you both marked did not count. Your own marks count only if you are calibrated with another colleague. Both mark the same attempts, separately, in more sessions.`,
  noSessions: (days: number) => `Neither of you marked it in the last ${days} days, so the pair is not calibrated.`,
  ages: (days: number) => `Sessions drop out after ${days} days, so this can fall even if nobody marks alone. Reports filed or changed later can change it too.`,
  none: 'No behaviour has a pair of yours with a current colleague that passes the agreement check, so there is no share to keep up.',
  noCalibrationBar: 'No calibration bar is in force, so no pair is calibrated.',
  notEvaluated: {
    no_pattern_bar_in_force: 'No pattern bar is in force, so this is not worked out.',
    pattern_bar_unreadable: 'The pattern bar in force cannot be read, so this is not worked out.',
    calibration_bar_unreadable: 'The calibration bar in force cannot be read, so this is not worked out.',
  } as Readonly<Record<string, string>>,
  loading: 'Checking your double-marking…',
  failed: 'Your double-marking could not be checked.',
  retry: 'Try again',
};

interface Pair {
  behaviour: string; colleague: string; sharedSessions: number; sessions: number; moreAllowed: number;
  state: 'room' | 'at_bar' | 'below' | 'no_sessions';
}
type Answer =
  | { kind: 'said'; words: string }
  | { kind: 'pairs'; day: string; pct: string; days: number; pairs: Pair[] };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isPair = (value: unknown): value is Pair => isObject(value) && typeof value.behaviour === 'string' && typeof value.colleague === 'string'
  && isCount(value.sharedSessions) && isCount(value.sessions) && isCount(value.moreAllowed)
  && ['room', 'at_bar', 'below', 'no_sessions'].includes(value.state as string);

/** The route's answer, or a throw: a shape not understood is a read that failed. */
function read(body: unknown): Answer {
  if (!isObject(body) || body.ok !== true) throw new Error('read');
  if (typeof body.notEvaluated === 'string') {
    const words = WORDS.notEvaluated[body.notEvaluated];
    if (!words) throw new Error('read');
    return { kind: 'said', words };
  }
  if (body.calibrationBarInForce === false) return { kind: 'said', words: WORDS.noCalibrationBar };
  const day = typeof body.asOfDay === 'string' ? formatGymDay(body.asOfDay) : null;
  const { minimumShare, windowDays, pairs } = body;
  if (!day || typeof minimumShare !== 'number' || typeof windowDays !== 'number' || !Array.isArray(pairs) || !pairs.every(isPair)) throw new Error('read');
  return { kind: 'pairs', day, pct: String(Math.round(minimumShare * 10000) / 100), days: windowDays, pairs };
}

function howClose(pair: Pair, day: string, days: number): string {
  if (pair.state === 'room') return WORDS.room(pair.moreAllowed);
  if (pair.state === 'at_bar') return WORDS.atBar;
  if (pair.state === 'below') return WORDS.below(day);
  return WORDS.noSessions(days);
}

export default function BehaviourPairShare() {
  const [attempt, setAttempt] = useState(0);
  // Held with the attempt it answers, so a retry shows "checking" and not the old failure.
  const [held, setHeld] = useState<{ attempt: number; answer: Answer | 'failed' } | null>(null);
  const answer = held !== null && held.attempt === attempt ? held.answer : null;
  const statusRef = useRef<HTMLDivElement>(null);
  // The button goes away on press, so focus is put on the region that will say what happened.
  const retry = () => {
    statusRef.current?.focus();
    setAttempt((n) => n + 1);
  };

  useEffect(() => {
    const controller = new AbortController();
    const settle = (next: Answer | 'failed') => {
      if (!controller.signal.aborted) setHeld({ attempt, answer: next });
    };
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/behaviour-double-read`, { credentials: 'include', signal: controller.signal });
        if (!response.ok) throw new Error('read');
        settle(read(await response.json()));
      } catch {
        settle('failed');
      }
    })();
    return () => controller.abort();
  }, [attempt]);

  // Loading, the answer and a failure all go into one status region that stays put, so each is announced.
  let body: React.ReactNode;
  if (answer === null) body = <p className="t-body">{WORDS.loading}</p>;
  else if (answer === 'failed') body = <p className="t-body text-[color:var(--restricted-ink)]">{WORDS.failed}</p>;
  else if (answer.kind === 'said') body = <p className="t-body">{answer.words}</p>;
  else {
    body = (
      <>
        <p className="t-body">{WORDS.intro(answer.pct, answer.days, answer.day)}</p>
        {answer.pairs.length === 0 ? <p className="t-body">{WORDS.none}</p> : (
          <>
            <ul className="space-y-[var(--s3)]">
              {answer.pairs.map((pair, index) => (
                <li key={index} className="space-y-[var(--s1)]">
                  <p className="t-body font-semibold">{WORDS.line(pair.behaviour, pair.colleague, pair.sharedSessions, pair.sessions)}</p>
                  <p className="t-body">{howClose(pair, answer.day, answer.days)}</p>
                </li>
              ))}
            </ul>
            <p className="t-body text-[color:var(--bone-300)]">{WORDS.ages(answer.days)}</p>
          </>
        )}
      </>
    );
  }

  return (
    <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s3)]" aria-labelledby="passbook-pair-share">
      <h2 id="passbook-pair-share" className="t-eyebrow">{WORDS.heading}</h2>
      <div ref={statusRef} role="status" tabIndex={-1} className="space-y-[var(--s3)]">{body}</div>
      {answer === 'failed' ? (
        <button type="button" className="btn btn--ghost" onClick={retry}>{WORDS.retry}</button>
      ) : null}
    </section>
  );
}
