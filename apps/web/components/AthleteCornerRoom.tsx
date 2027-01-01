'use client';

import Link from 'next/link';
import React from 'react';

import { useRoomNames } from '@/src/client/roomNames';
import type { AthleteCornerProps, CornerCountRead } from './AthleteCorner';

import s from './AthleteCornerRoom.module.css';

/**
 * MY CORNER IN THE NEW LOOK (issue #3131, lane D): the ring post with the athlete's name on tape, the slate with
 * tonight and the four steps, the red pad for "Hurt or sore?", the canvas apron that starts training, and four
 * patches sewn on for the rest.
 *
 * It is handed what AthleteCorner.tsx is handed, and like it reads and writes nothing. The lines about training are
 * that file's own, written a second time because the old drawing stays whole; athleteCornerRoom.test.tsx draws both
 * from the same props and fails when they say or offer different things.
 *
 * THE ORDER IS THE OLD ONE (ARRIVAL-1): Report pain, the hold and restriction notices, the steps, I'm here and How I
 * feel today, then Start training, then the menus. What the workspace hands over (those two cards, End training, the
 * after-sparring check) stands on the house look's own paper, so only the room's own pieces say data-own.
 */

/** 'unknown' is a read that has not answered or failed, 'none' a step with nothing to mark (no class today, or the coach has already said absent or excused). Neither is drawn as "not yet". */
export type StepMark = 'done' | 'open' | 'unknown' | 'none';
export interface CornerSteps {
  readonly here: StepMark;
  readonly feel: StepMark;
  readonly train: StepMark;
  readonly done: StepMark;
}

export interface AthleteCornerRoomProps extends AthleteCornerProps {
  /** The open group and tab, and what the page is for: the old page's own first words. */
  readonly group: string;
  readonly tab: string;
  readonly lead: string | null;
  /** From the fight card's read; null until it is known, and on a gym tablet, where it stands beside "Not you?". */
  readonly name: string | null;
  /** Gym time. */
  readonly clock: string | null;
  /** The next class the athlete booked, in words; null where it is not shown. */
  readonly next: string | null;
  readonly steps: CornerSteps;
}

const STEPS = [['here', 'Here'], ['feel', 'Feel'], ['train', 'Train'], ['done', 'Done']] as const;
const MARK_WORDS: Record<StepMark, string> = { done: 'Yes', open: 'Not yet', unknown: 'Not known', none: '' };

function countLine(read: CornerCountRead, none: string, some: (count: number) => string): string {
  if (read.status === 'unavailable') return 'Not available right now.';
  if (read.status === 'loading') return 'Checking...';
  return read.count === 0 ? none : some(read.count);
}

function trainingLine({ identityState, sessionState, checkedInAt, closedByApp, checkedOutToday }: AthleteCornerProps): string {
  if (identityState === 'unavailable') return 'Starting training needs an athlete sign-in. Sign in again, then start.';
  if (identityState === 'loading' || sessionState === 'loading') return 'Checking whether your training has started...';
  if (sessionState === 'unavailable') return 'Could not tell whether your training has started. Try again before you start a second time.';
  if (checkedInAt) return closedByApp ? `Training started ${checkedInAt}, closed by the app.` : `Training started ${checkedInAt}.`;
  return checkedOutToday ? 'Training ended today. Start again if you are back on the floor.' : 'Training has not started today.';
}

export default function AthleteCornerRoom(props: AthleteCornerRoomProps) {
  const {
    sessionState, identityState, checkedInAt, checkingIn, onCheckIn, onRetrySession, coachWork, onOpenFloor, goals,
    onOpenGoals, onReportPain, onAskShadow, checkInFailed = false, afterPain, beforeTraining, endTraining, afterEnd,
    checkInLineRef, tabletArrival = false, group, tab, lead, name, clock, next, steps,
  } = props;
  const ids = React.useId();
  const corner = useRoomNames().name('card:my-corner');
  const sessionKnown = identityState === 'resolved' && sessionState === 'loaded';
  const couldNotTell = identityState === 'resolved' && sessionState === 'unavailable';

  return (
    <section aria-label={corner} className={s.room}>
      <header className={s.post} data-own="">
        <div className={s.ropes} aria-hidden="true"><i /><i /><i /></div>
        <h1 className={s.pad}>{corner}</h1>
        {name ? <p className={s.who}>{name}</p> : null}
        {clock ? <p className={s.when}><span className="sr-only">Gym time </span>{clock}</p> : null}
        <p className={s.where}><b>{group}</b> <span>Athlete workspace · {tab}</span></p>
        {lead ? <p className={s.lead}>{lead}</p> : null}
      </header>

      <div className={s.hurt} data-own="" data-section="pain">
        <h2>Hurt or sore?</h2>
        <p>Tell your coach before you train. Pick where it hurts and what it feels like.</p>
        <button type="button" onClick={onReportPain}>Report pain or soreness</button>
      </div>

      {afterPain ? <div className={s.handed}>{afterPain}</div> : null}

      <div className={s.slate} data-own="" data-section="arrival-steps">
        {next ? <p className={s.next}><small>Next session</small>{next}</p> : null}
        {/* role="list": Safari drops a list's semantics under list-style: none. */}
        <ol role="list" aria-label="Arrival steps">
          {STEPS.map(([key, label]) => (
            <li key={key} data-mark={steps[key]}>
              <i aria-hidden="true">{steps[key] === 'done' ? '✓' : steps[key] === 'unknown' ? '?' : ''}</i>
              {label}{MARK_WORDS[steps[key]] ? <small>{MARK_WORDS[steps[key]]}</small> : null}
            </li>
          ))}
        </ol>
      </div>

      {beforeTraining ? <div className={s.handed} data-section="arrival">{beforeTraining}</div> : null}

      <div className={s.apron} data-own="" data-section="check-in">
        <h2>Start training</h2>
        <p ref={checkInLineRef} role={couldNotTell ? 'alert' : undefined}>{trainingLine(props)}</p>
        {sessionKnown && !checkedInAt && checkInFailed ? (
          <p role="alert">Training did not start. Try again, or tell a coach you are here.</p>
        ) : null}
        {sessionKnown && !checkedInAt ? (
          <button type="button" onClick={onCheckIn} disabled={checkingIn}>{checkingIn ? 'Starting…' : 'Start training'}</button>
        ) : null}
        {couldNotTell ? <button type="button" onClick={onRetrySession}>Try again</button> : null}
      </div>

      {sessionKnown && checkedInAt && endTraining ? (
        <div className={`${s.handed} mat-leather--raised p-[var(--s5)]`} data-section="end-training">{endTraining}</div>
      ) : null}
      {sessionKnown && !checkedInAt && afterEnd ? (
        <div data-kept="" className={`${s.handed} mat-leather--raised p-[var(--s5)] empty:hidden`} data-section="after-sparring">{afterEnd}</div>
      ) : null}

      {tabletArrival ? null : (
        <div className={s.patches} data-own="">
          <button type="button" className={s.patch} onClick={onOpenFloor} data-section="coach-work" aria-labelledby={`${ids}-coach-work`} aria-describedby={`${ids}-coach-work-says`}>
            <b id={`${ids}-coach-work`}>Open the floor</b><span>Your coach&apos;s work</span>
            <small id={`${ids}-coach-work-says`}>{countLine(coachWork, 'No assigned work recorded.', (count) => `${count} still to do.`)}</small>
          </button>
          <button type="button" className={s.patch} onClick={onOpenGoals} data-section="goals" aria-labelledby={`${ids}-goals`} aria-describedby={`${ids}-goals-says`}>
            <b id={`${ids}-goals`}>Open goals</b><span>Your goals</span>
            <small id={`${ids}-goals-says`}>{countLine(goals, 'No active goals recorded.', (count) => `${count} active.`)}</small>
          </button>
          <Link href="/schedule" className={s.patch}><b>Open Schedule</b></Link>
          <button type="button" className={s.patch} onClick={onAskShadow}><b>Ask SHADOW</b></button>
        </div>
      )}
    </section>
  );
}
