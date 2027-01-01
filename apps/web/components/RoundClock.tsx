'use client';

import type { ReactNode } from 'react';

import s from './RoundClock.module.css';

/**
 * THE ROUND CLOCK IN THE NEW LOOK (issue #3131, lane C): a steel box with three lamps and the time in lit figures,
 * its buttons under it, and a card to set the rounds on. RoundTimerControls reads the timer and draws the buttons;
 * nothing here reads, sends or announces anything.
 */
export interface RoundClockFace {
  /** "Round 2 of 6", or empty before the first. */
  readonly round: string;
  readonly phase: string;
  /** The time left, or empty when nothing counts. */
  readonly time: string;
  readonly paused: boolean;
  /** Rest or done, the last ten seconds or paused, work: 0, 1, 2. The words say each of them too. */
  readonly lamp: number;
}

export default function RoundClock({ headingId, face, under, form, children }: {
  readonly headingId: string;
  readonly face: RoundClockFace | null;
  readonly under: ReactNode;
  /** Null when the rounds cannot be set now. */
  readonly form: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section aria-labelledby={headingId} className={s.clock}>
      <h3 id={headingId}>Round timer</h3>
      {face && (
        <div className={s.box}>
          <span className={s.lamps} aria-hidden="true">{[0, 1, 2].map((one) => <i key={one} data-lit={one === face.lamp || undefined} />)}</span>
          {/* One sentence, the same as the old look's: "Round 2 of 6 · Work · 1:41 left". */}
          <p data-testid="round-timer-status" data-own="" className={s.glass}>
            <span>
              {face.round}{face.round && <span className={face.time ? undefined : s.dot}>{' · '}</span>}{face.time && face.phase}
              {face.time && (face.paused ? ' · Paused at ' : <span className={s.dot}>{' · '}</span>)}
            </span>
            <b className={face.time ? undefined : s.words}>{face.time || face.phase}</b>
            {face.time && !face.paused && <span>{' left'}</span>}
          </p>
          <div className={s.under}>{under}</div>
        </div>
      )}
      <div className={s.acts}>{children}</div>
      {form && <div className={`mat-paper ${s.card}`}>{form}</div>}
    </section>
  );
}
