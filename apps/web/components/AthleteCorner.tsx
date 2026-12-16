'use client';

import Link from 'next/link';
import React from 'react';

import { useRoomNames } from '@/src/client/roomNames';

/**
 * MY CORNER: THE ATHLETE'S DAY, AT THE TOP OF THE SCREEN.
 *
 * This was the "Today" section of My Dashboard. It sits at the top of the
 * workspace, on How I feel today and the Dashboard, and set in the canvas-and-leather look Jason chose from his Canva
 * references ("Look into canva again for one that has cotton old brown leather
 * cartoonist gages and buttons", 2026-10-03). It used to sit about 1,900px
 * down a 390px phone, under the fight card, the notices, the chalkboard and the
 * tab rail; the pain report sat 2,800px down.
 *
 * IT READS NOTHING AND WRITES NOTHING OF ITS OWN. Every value is a prop from
 * AthleteWorkspace, and every button calls a handler the workspace already
 * had: Start training is the workspace's handleCheckIn, and the two
 * "Open" buttons switch tabs. athleteCorner.test.tsx pins that it fetches
 * nothing.
 *
 * REPORT PAIN IS FIRST, ONE TAP, AND IT IS THE SAME REPORT. First so that on a
 * 390px phone it is on the opening screen without a scroll. The pain report needs a
 * body location before it can open (its form is headed by that location), so
 * this button does not open a second report: it takes the athlete to the
 * existing Pain/Soreness Report card and puts the cursor in its location
 * picker. The card, its form and its endpoint are untouched. It never waits on
 * a read. A training hold, when there is one, renders directly AFTER it (the
 * afterPain slot) rather than above the corner, where a full hold notice
 * pushed it off a phone's first screen.
 *
 * CHECKED IN ONLY WHEN THE READ SAYS SO. "Checked in" comes from the session
 * read the Session Log uses. While that read is in flight the corner says it
 * is checking, and if it failed the corner says it could not tell -- never
 * "not checked in" (which invites a second check-in) and never "checked in".
 * Start check-in is offered only when the read answered and found no open
 * session. While one is open, the workspace's own End training control sits
 * right under that line (the endTraining slot); the corner only places it.
 *
 * ARRIVAL ORDER (ARRIVAL-1 PR b; owner, 2026-12-15, "Yes, as mocked"). On How
 * I feel today the workspace puts I'm here and the How I feel today panel in
 * the beforeTraining slot, so the day reads in the order a door is walked
 * through: Report pain (and any hold), I'm here, How I feel today, Start
 * training. The corner only places them.
 *
 * NOT HERE, ON PURPOSE: the mock-up's "CLEARED" (the workspace reads no
 * clearance) and "Next session" (it reads no schedule; the Schedule tab hands
 * off to the unified scheduler). The athlete's name is on the fight card below.
 */

export type CornerCountRead =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'read'; readonly count: number };

export interface AthleteCornerProps {
  /** The session read: 'unavailable' means it could not be asked, not "none". */
  readonly sessionState: 'loading' | 'loaded' | 'unavailable';
  /** Whether the athlete is signed in as an athlete at all. */
  readonly identityState: 'loading' | 'resolved' | 'unavailable';
  /** Gym-time stamp of today's open session, or null when none is open. */
  readonly checkedInAt: string | null;
  readonly checkingIn: boolean;
  readonly onCheckIn: () => void;
  readonly onRetrySession: () => void;
  readonly coachWork: CornerCountRead;
  readonly onOpenFloor: () => void;
  readonly goals: CornerCountRead;
  readonly onOpenGoals: () => void;
  readonly onReportPain: () => void;
  readonly onAskShadow: () => void;
  /** Today's session was already checked out of (no session open now). */
  readonly checkedOutToday?: boolean;
  /** The session still held for End training was closed by the app (35A-F3). */
  readonly closedByApp?: boolean;
  /** The last check-in attempt failed; its full explanation is further down. */
  readonly checkInFailed?: boolean;
  /** Rendered right after the pain panel, full width: the training-hold notice. */
  readonly afterPain?: React.ReactNode;
  /** After that, before Start training, full width: I'm here and How I feel today, each on its own ground. */
  readonly beforeTraining?: React.ReactNode;
  /**
   * The workspace's End training (lane U3 B4), rendered right after the Start
   * training panel, full width, only while that panel says "Training started".
   */
  readonly endTraining?: React.ReactNode;
  /** In the same place once no session is open: the after-sparring check (by its own rule, nothing unless one is due or was answered today). */
  readonly afterEnd?: React.ReactNode;
  /** The "Training started / ended" line, for the workspace to bring into view after an end. */
  readonly checkInLineRef?: React.Ref<HTMLParagraphElement>;
  /**
   * Arrival mode on a gym tablet (ARRIVAL-1 PR d): only the arrival steps, so
   * coach's work, goals, Schedule and Ask SHADOW are not drawn.
   */
  readonly tabletArrival?: boolean;
}

function countLine(read: CornerCountRead, none: string, some: (count: number) => string): string {
  if (read.status === 'unavailable') return 'Not available right now.';
  if (read.status === 'loading') return 'Checking...';
  return read.count === 0 ? none : some(read.count);
}

export default function AthleteCorner({
  sessionState,
  identityState,
  checkedInAt,
  checkingIn,
  onCheckIn,
  onRetrySession,
  coachWork,
  onOpenFloor,
  goals,
  onOpenGoals,
  onReportPain,
  onAskShadow,
  checkedOutToday = false,
  closedByApp = false,
  checkInFailed = false,
  afterPain,
  beforeTraining,
  endTraining,
  afterEnd,
  checkInLineRef,
  tabletArrival = false,
}: AthleteCornerProps) {
  // "My Corner" in the gym's own words (lane W4-9, RN-3; OW27-40 A).
  const names = useRoomNames();
  const sessionKnown = identityState === 'resolved' && sessionState === 'loaded';

  let checkInLine: string;
  if (identityState === 'unavailable') {
    checkInLine = 'Starting training needs an athlete sign-in. Sign in again, then start.';
  } else if (identityState === 'loading' || sessionState === 'loading') {
    checkInLine = 'Checking whether your training has started...';
  } else if (sessionState === 'unavailable') {
    checkInLine = 'Could not tell whether your training has started. Try again before you start a second time.';
  } else if (checkedInAt && closedByApp) {
    // The app closed the held session (35A-F3): said, in the rail's words.
    checkInLine = `Training started ${checkedInAt}, closed by the app.`;
  } else if (checkedInAt) {
    checkInLine = `Training started ${checkedInAt}.`;
  } else if (checkedOutToday) {
    checkInLine = 'Training ended today. Start again if you are back on the floor.';
  } else {
    checkInLine = 'Training has not started today.';
  }

  return (
    <section aria-label={names.name('card:my-corner')} className="athlete-corner rounded-[var(--r-lg)]">
      <h2 className="athlete-corner__title">{names.name('card:my-corner')}</h2>

      <div className="athlete-corner__grid">
        <div className="athlete-corner__panel athlete-corner__panel--pain" data-section="pain">
          <p className="athlete-corner__label">Hurt or sore?</p>
          <p>Tell your coach before you train. Pick where it hurts and what it feels like.</p>
          <button type="button" onClick={onReportPain} className="btn athlete-corner__btn athlete-corner__pain">
            Report pain or soreness
          </button>
        </div>

        {afterPain ? <div className="athlete-corner__wide">{afterPain}</div> : null}

        {/* Not an athlete-corner__wide: what goes here brings its own ground,
            so it is not set on a second leather panel. */}
        {beforeTraining ? (
          <div className="col-span-full min-w-0 space-y-[var(--s3)]" data-section="arrival">
            {beforeTraining}
          </div>
        ) : null}

        <div className="athlete-corner__panel" data-section="check-in">
          <p className="athlete-corner__label">Start training</p>
          <p
            ref={checkInLineRef}
            className={sessionState === 'unavailable' && identityState === 'resolved' ? 'athlete-corner__alert' : undefined}
            role={sessionState === 'unavailable' && identityState === 'resolved' ? 'alert' : undefined}
          >
            {checkInLine}
          </p>
          {sessionKnown && !checkedInAt && checkInFailed && (
            <p role="alert" className="athlete-corner__alert">
              Training did not start. Try again, or tell a coach you are here.
            </p>
          )}
          {sessionKnown && !checkedInAt && (
            <button
              type="button"
              onClick={onCheckIn}
              disabled={checkingIn}
              className="btn athlete-corner__btn disabled:opacity-50 disabled:grayscale"
            >
              {checkingIn ? 'Starting…' : 'Start training'}
            </button>
          )}
          {identityState === 'resolved' && sessionState === 'unavailable' && (
            <button type="button" onClick={onRetrySession} className="btn btn--ghost athlete-corner__btn">
              Try again
            </button>
          )}
        </div>

        {/* End training (lane U3 B4): full width, so its questions keep
            their grid on a tablet, where the panel above is half the corner. */}
        {sessionKnown && checkedInAt && endTraining ? (
          <div className="athlete-corner__panel athlete-corner__wide athlete-corner__end" data-section="end-training">
            {endTraining}
          </div>
        ) : null}
        {sessionKnown && !checkedInAt && afterEnd ? (
          <div className="athlete-corner__panel athlete-corner__wide athlete-corner__end" data-section="after-sparring">
            {afterEnd}
          </div>
        ) : null}

        {tabletArrival ? null : (<>
        <div className="athlete-corner__panel" data-section="coach-work">
          <p className="athlete-corner__label">Your coach&apos;s work</p>
          <p>{countLine(coachWork, 'No assigned work recorded.', (count) => `${count} still to do.`)}</p>
          <button type="button" onClick={onOpenFloor} className="btn btn--ghost athlete-corner__btn">
            Open the floor
          </button>
        </div>

        <div className="athlete-corner__panel" data-section="goals">
          <p className="athlete-corner__label">Your goals</p>
          <p>{countLine(goals, 'No active goals recorded.', (count) => `${count} active.`)}</p>
          <button type="button" onClick={onOpenGoals} className="btn btn--ghost athlete-corner__btn">
            Open goals
          </button>
        </div>
        </>)}
      </div>

      {tabletArrival ? null : (
      <div className="athlete-corner__row">
        <Link href="/schedule" className="btn btn--ghost athlete-corner__btn">
          Open Schedule
        </Link>
        <button type="button" onClick={onAskShadow} className="btn btn--ghost athlete-corner__btn">
          Ask SHADOW
        </button>
      </div>
      )}
    </section>
  );
}
