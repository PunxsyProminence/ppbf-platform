'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { formatGymTimeOfDay } from '@/lib/gymTime';
import { BOARD_WORDS } from '@/src/lib/coachBoardClasses';
import { STEP_WORDS } from '@/src/lib/coachBoardSteps';
import { clockShows, contactLabel, W, type ClockFace } from './class-board';
import { CLASS_HREF, HOME, SESSIONS_HREF, useHomeBoard, useStartSession, type HomeTag } from './useCoachHomeBoard';
import { FocusBadgeMark, type CoachFloorFocusProps, type FocusAthlete, type FocusBadge } from './CoachFloorFocus';
import type { NeedsYouCount } from './CoachNeedsYouStrip';
import { ON_THE_FLOOR_WORDS } from './OnTheFloorStaffLine';
import s from './CoachHome.module.css';

/**
 * THE COACH'S HOME IN THE NEW LOOK (issue #3131, lane A): tonight's plan in chalk on a slate, a big clock
 * counting to class, the plate that starts it, a brass tag for everybody, and four doors.
 *
 * It is handed exactly what the old board (CoachFloorFocus) is handed, and reads nothing. The one thing it can
 * start is a session, the same way. What it says is worked out in useCoachHomeBoard.ts, in the same words.
 */

const SAFETY_HREF = '/coach/athlete-safety';

/** The band in the workspace's own words. UNKNOWN is "No reading", never fine. */
function readingOf(athlete: FocusAthlete): FocusBadge {
  if (athlete.readiness === 'GREEN') return { tone: 'cleared', label: 'Green' };
  if (athlete.readiness === 'YELLOW') return { tone: 'monitor', label: 'Yellow' };
  if (athlete.readiness === 'RED') return { tone: 'restricted', label: 'Red' };
  return { tone: 'neutral', label: athlete.unvalidatedReading ? 'Not validated' : athlete.checkedInToday ? 'Checked in' : 'No reading' };
}

/** What waits, in one line. A list that was not read is named, and never counted as nothing. */
export function needsWords(counts: readonly NeedsYouCount[]): { readonly n: string; readonly words: string } {
  const held = counts.filter((count) => count.state === 'loaded' || count.kept);
  const waiting = held.reduce((sum, count) => sum + count.count, 0);
  const unread = counts.filter((count) => count.state === 'error').map((count) => count.label);
  const checking = counts.some((count) => count.state === 'loading');
  const n = `${waiting}${unread.length > 0 || checking || counts.some((count) => count.floor) ? '+' : ''}`;
  const words = [
    waiting > 0 ? `${n} waiting on you.` : unread.length > 0 ? '' : checking ? 'Still checking.' : 'Nothing waiting on you.',
    held.some((count) => count.safety && count.count > 0) ? W.needsYouUrgent : '',
    unread.length > 0 ? `${W.notChecked}: ${unread.join(', ')}.` : '',
  ].filter(Boolean).join(' ');
  return { n: waiting > 0 ? n : unread.length > 0 ? '?' : '', words };
}

/** The clock on the wall. It says what the old stopwatch says, an old reading's time and a failed read included. */
function Clock({ face, paused, stale }: { readonly face: ClockFace; readonly paused: boolean; readonly stale?: { readonly at: string; readonly failed: boolean } }) {
  const shown = clockShows(face);
  const at = stale && !shown.notRead ? formatGymTimeOfDay(stale.at) : null;
  const read = stale && !shown.notRead ? (at ? W.readAt(at) : W.lastReading) : '';
  const over = [paused ? W.paused : '', shown.a].filter(Boolean);
  const failed = shown.notRead ? W.timeNotRead : read && stale?.failed ? W.timerStale : '';
  // A running count's last line is about the count, so an old reading puts its time there instead.
  const under = [read && shown.counting ? '' : shown.b, [read, failed].filter(Boolean).join('. ')].filter(Boolean);
  const lamp = paused || face.kind === 'before' ? 1 : face.kind === 'plan' || face.kind === 'noSetTime' ? 2 : face.kind === 'over' ? 0 : -1;
  return (
    <div className={s.clock} role="timer" aria-label={[W.clockName, ...over, shown.t, ...under].join(' ')}>
      <span className={s.lamps} aria-hidden="true">{[0, 1, 2].map((one) => <i key={one} data-lit={one === lamp || undefined} />)}</span>
      <span className={s.glass} aria-hidden="true">
        {over.map((line) => <small key={line}>{line}</small>)}
        <b className={shown.word ? s.words : undefined}>{shown.t}</b>
        {under.map((line) => <small key={line}>{line}</small>)}
      </span>
    </div>
  );
}

function Tag({ tag, badge, onPress }: { readonly tag: HomeTag; readonly badge?: FocusBadge; readonly onPress: () => void }) {
  const words = [tag.here ? W.here : W.away[tag.away], tag.lastKnown ? W.lastKnownShort : ''].filter(Boolean);
  const label = [tag.name, ...words, badge?.label].filter(Boolean).join(', ');
  const face = (
    <>
      <span className={s.face} aria-hidden="true">
        <b>{tag.name}</b>
        {words.map((word) => <small key={word}>{word}</small>)}
      </span>
      {badge && <span className={s.mark} aria-hidden="true"><FocusBadgeMark badge={badge} /></span>}
    </>
  );
  const kind = `${s.tag} ${tag.here ? s.here : s.out}`;
  // A name only the floor read knows has no row to go to: no press that does nothing.
  return tag.extra
    ? <div role="group" className={kind} aria-label={label}>{face}</div>
    : <button type="button" className={kind} aria-label={label} onClick={onPress}>{face}</button>;
}

/* Four plain drawings, in brass line. */
const DRAWN = {
  letter: <><path d="M5 14h54v37H5z" /><path d="M5 15l27 20 27-20M5 51l20-21M59 51L39 30" /></>,
  ring: <><path d="M9 9h46v46H9z" /><path d="M15 15h34v34H15z" /><path d="M5 5h9v9H5zM50 5h9v9h-9zM5 50h9v9H5zM50 50h9v9h-9z" /></>,
  watch: <><circle cx="32" cy="37" r="22" /><path d="M28 6h8v9h-8zM49 15l5 5M32 37l9-11M32 20v3M32 51v3M15 37h3M46 37h3" /></>,
  book: <><path d="M32 16c-8-6-18-6-26-3v38c8-3 18-3 26 3 8-6 18-6 26-3V13c-8-3-18-3-26 3z" /><path d="M32 16v38M13 24c5-1 9 0 13 2M13 33c5-1 9 0 13 2M51 24c-5-1-9 0-13 2M51 33c-5-1-9 0-13 2" /></>,
} as const;

function DoorFace({ drawn, name, words, n }: { readonly drawn: keyof typeof DRAWN; readonly name: string; readonly words: string; readonly n?: string }) {
  return (
    <>
      <svg viewBox="0 0 64 64" aria-hidden="true">{DRAWN[drawn]}</svg>
      <span><b>{name}</b><small>{words}</small></span>
      {n ? <em aria-hidden="true">{n}</em> : null}
    </>
  );
}

export interface CoachHomeBoardProps {
  /** What the old board is handed, whole. */
  readonly floor: CoachFloorFocusProps;
  readonly counts: readonly NeedsYouCount[];
  /** A hold or an injury this page already knows of, by athlete id. Nobody else is thereby clear: the note beside the tags says so. */
  readonly badges: ReadonlyMap<string, FocusBadge>;
}

export default function CoachHomeBoard({ floor, counts, badges }: CoachHomeBoardProps) {
  const {
    athletes, athletesState, athletesError, onSelectAthlete, sessionState, sessionLive, sessionPaused = false, classBoard, stepsBoard, stepsReading = false,
    onRetrySteps, onRetryReads, readsRetrying = false, liveRead, shownClass, saying,
  } = floor;
  const board = useHomeBoard(floor);
  const { starting, startError, start } = useStartSession(floor.onGoToSessions, floor.onGoToClass);
  const [openStep, setOpenStep] = useState<string | null>(null);

  /* The readings open on the slate in place of the plan; focus goes to them, and back to their door. */
  const [readingsOpen, setReadingsOpen] = useState(false);
  const readingsHeading = useRef<HTMLHeadingElement | null>(null);
  const readingsDoor = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (readingsOpen) readingsHeading.current?.focus();
    else if (wasOpen.current) readingsDoor.current?.focus();
    wasOpen.current = readingsOpen;
  }, [readingsOpen]);

  const { now } = board;
  const line = shownClass ? classBoard?.lines.find((one) => one.id === shownClass.id) : undefined;
  const others = (classBoard?.lines ?? []).filter((one) => one.id !== shownClass?.id);
  // Whether a session runs is said once, by the strip; the steps keep their own sentence and button.
  const stepsMessage = stepsBoard && stepsBoard.message !== STEP_WORDS.sessionUnknown ? stepsBoard.message : '';
  const stepsOld = stepsBoard ? stepsBoard.oldNote.replace(STEP_WORDS.sessionMayBeOld, '').trim() : '';
  const stepsUnread = ([STEP_WORDS.loading, STEP_WORDS.failed, STEP_WORDS.notFound] as string[]).includes(stepsMessage);
  const heading = stepsBoard?.heading || (stepsBoard && !sessionLive && stepsUnread ? line?.workout : '');
  const needs = needsWords(counts);
  const lastRead = liveRead ? formatGymTimeOfDay(liveRead.readAt) : null;

  const readings = (
    <section aria-labelledby="coach-floor-athletes" className={s.readings}>
      <h3 id="coach-floor-athletes" ref={readingsHeading} tabIndex={-1}>{HOME.readings}</h3>
      <p className={board.readings.read ? undefined : s.warn}>{board.readings.note}</p>
      {athletesState === 'loaded' && athletes.length === 0 && <p>{HOME.noRoster}</p>}
      {athletesState === 'loaded' && athletes.length > 0 && (
        <ul>
          {athletes.map((athlete) => {
            // No word is today's unless today's readings were read.
            const mark = board.readings.read ? readingOf(athlete) : null;
            return (
              <li key={athlete.id}>
                <button
                  type="button"
                  onClick={() => onSelectAthlete(athlete.id)}
                  aria-label={`${athlete.name}${athlete.isInactive ? ' (inactive)' : ''}${mark ? `: readiness ${mark.label}` : ''}`}
                >
                  <span>{athlete.name}</span>
                  {mark && <FocusBadgeMark badge={mark} />}
                  {athlete.isInactive && <small>Inactive</small>}
                  {athlete.isMine === false && <small>Not your athlete</small>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <button type="button" className={s.chalk} onClick={() => setReadingsOpen(false)}>{HOME.backToPlan}</button>
    </section>
  );

  const dayWords = (
    <div className={s.day}>
      {board.dayView === 'none' && saying && (
        <blockquote><p>{saying.line}</p>{saying.by && <footer>{`— ${saying.by}`}</footer>}</blockquote>
      )}
      <h3>{board.daySentence}</h3>
      {board.nextLine && <p>{board.nextLine}</p>}
    </div>
  );

  const plan = (
    <>
      {line?.cancelled && <p className={s.warn}>{BOARD_WORDS.cancelled}</p>}
      {line?.otherCoach && <p>{BOARD_WORDS.otherCoach}</p>}
      {now && stepsBoard?.notice && <p>{stepsBoard.notice}</p>}
      {now?.block.drill_withdrawn && <p className={s.warn}>{STEP_WORDS.drillWithdrawn}</p>}
      {sessionLive && sessionPaused && !board.face && <p role="status" className={s.warn}>{HOME.paused}</p>}
      {now && (
        <div className={s.now}>
          <p className={s.gold}>{W.stepOf(now.index + 1, now.total)}. {contactLabel(now.block.contact_level).label}. {lastRead ? W.lastRead(lastRead) : W.lastReadUnknownTime}</p>
          <h3>{now.block.block_label}</h3>
          {now.block.what_to_say && <p>{now.block.what_to_say}</p>}
          {now.block.what_to_watch && <p><b>{W.lookFor}</b> {now.block.what_to_watch}</p>}
          <p>{now.next ? <>{W.next} <b>{now.next.block_label}</b>, {now.next.minutes_set === false ? W.youSetTimeLower : W.minutes(now.next.end_offset_min - now.next.start_offset_min)}</> : W.lastStep}</p>
        </div>
      )}
      {stepsBoard && (
        <div role="group" aria-label="The workout's steps" className={s.workout}>
          {heading && <p>{heading}</p>}
          {!now && stepsBoard.notice && <p>{stepsBoard.notice}</p>}
          {stepsMessage && <p>{stepsMessage}</p>}
          {stepsOld && <p role="status" className={s.warn}>{stepsOld}</p>}
          {stepsBoard.link && <Link href={stepsBoard.link.href} className={s.chalk}>{stepsBoard.link.label}</Link>}
          {stepsBoard.retrySteps && onRetrySteps && (
            <button type="button" className={s.chalk} onClick={onRetrySteps} disabled={stepsReading}>{stepsReading ? W.tryingAgain : W.tryAgain}</button>
          )}
          {stepsBoard.steps.length > 0 && (
            <ol className={s.steps}>
              {stepsBoard.steps.map((step) => {
                const minutes = board.minutesOf(step.id);
                const small = [step.minutes === `${minutes} min` ? '' : step.minutes, step.contact].filter(Boolean).join(', ');
                const open = openStep === step.id;
                return (
                  <li key={step.id} aria-current={now?.block.block_id === step.id ? 'step' : undefined}>
                    <button type="button" aria-expanded={open} onClick={() => setOpenStep(open ? null : step.id)}>
                      <b>{minutes ?? <span aria-hidden="true">–</span>}</b>
                      <span>
                        {step.name}
                        {small && <small>{small}</small>}
                        {step.drillWithdrawn && <small className={s.gold}>{STEP_WORDS.drillWithdrawn}</small>}
                      </span>
                    </button>
                    {open && (step.note.length > 0
                      ? <dl>{step.note.map((note) => <div key={note.label}><dt>{note.label}</dt><dd>{note.value}</dd></div>)}</dl>
                      : <p className={s.note}>{step.noNote}</p>)}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}
      {!sessionLive && shownClass?.href && (
        <Link href={shownClass.href} className={s.chalk}>Open class screen<span className="sr-only">: {shownClass.title}</span></Link>
      )}
    </>
  );

  return (
    <section aria-label="The floor" className={s.room}>
      <div className={s.slate} data-own>
        <h2>{board.title}</h2>
        {board.sub && <p>{board.sub}</p>}
        {!board.dayView && <p>{HOME.seats}: {board.seats}</p>}
        {board.failedWords && (
          <div className={s.strip} role="status">
            <span>{board.failedWords}</span>
            {onRetryReads && <button type="button" onClick={onRetryReads} disabled={readsRetrying}>{readsRetrying ? W.tryingAgain : W.tryAgain}</button>}
          </div>
        )}
        {readingsOpen ? readings : board.dayView ? dayWords : plan}
      </div>

      <div className={s.side} data-own>
        {board.face && <Clock face={board.face} paused={sessionLive && sessionPaused} stale={sessionLive && liveRead ? { at: liveRead.readAt, failed: liveRead.mayBeOld } : undefined} />}
        {sessionState === 'loaded' && !sessionLive
          ? <button type="button" className={s.start} onClick={() => void start()} disabled={starting}>{starting ? 'Starting...' : 'Start or pick a session'}</button>
          : <Link href={sessionLive ? CLASS_HREF : SESSIONS_HREF} className={s.start}>{sessionLive ? 'Return to live delivery' : 'Open Session Plans'}</Link>}
        {startError && <p role="alert" className={s.strip}>{startError} <Link href={SESSIONS_HREF}>Open the session page</Link></p>}

        <section aria-labelledby="coach-home-here" className={s.rack}>
          <h2 id="coach-home-here">{W.whosHere}: {board.hereCount !== null ? W.hereNow(board.hereCount) : board.hereLoading ? W.dialLoading : W.dialNotRead}</h2>
          <p role="group" aria-label={W.safetyGroup} className={s.strip}>
            <span>{HOME.safety} <Link href={SAFETY_HREF}>{HOME.safetyLink}</Link>.</span>
          </p>
          {athletesState === 'loading' && <p>Loading the roster...</p>}
          {athletesState === 'error' && (
            <p role="alert" className={s.strip}>{athletesError || 'Your roster could not be loaded.'} The athletes below this panel may be incomplete.</p>
          )}
          {board.tags.length === 0 && board.hereCount !== null && <p>{athletesState === 'loaded' ? HOME.noRoster : ON_THE_FLOOR_WORDS.nobody}</p>}
          <div className={s.tags}>
            {board.tags.map((tag) => <Tag key={`${tag.extra}-${tag.id}`} tag={tag} badge={badges.get(tag.id)} onPress={() => onSelectAthlete(tag.id)} />)}
          </div>
        </section>
      </div>

      {/* The rest of the old board: today's other classes, and its two ways on. The house look draws these. */}
      <div className={s.more}>
        {classBoard && (classBoard.message || classBoard.oldNote || others.length > 0) && (
          <div role="group" aria-label="Today's classes" className="mat-paper p-[var(--s5)] space-y-[var(--s3)]">
            {classBoard.message && <p className="t-body font-semibold" role={classBoard.state === 'error' ? 'alert' : undefined}>{classBoard.message}</p>}
            {classBoard.oldNote && <p role="status" className="t-body font-semibold">{classBoard.oldNote}</p>}
            {others.length > 0 && (
              <ul className="space-y-[var(--s4)]">
                {others.map((one) => (
                  <li key={one.id} className="t-body">
                    <p className="font-semibold">{one.title}</p>
                    <p>{one.time}</p>
                    <p>{one.workout}</p>
                    {one.otherCoach && <p>{BOARD_WORDS.otherCoach}</p>}
                    {one.cancelled && <p className="font-semibold">{BOARD_WORDS.cancelled}</p>}
                    {one.href && <Link href={one.href} className="btn btn--ghost">Open class screen<span className="sr-only">: {one.title}</span></Link>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <nav aria-label="More for the floor" className={s.ways}>
          <Link href="/coach/decision-loop" className="btn btn--ghost">Open Decision Loop</Link>
          <a href={floor.everythingElseHref} className="btn btn--ghost">Everything else on the dashboard ↓</a>
        </nav>
      </div>

      <nav className={s.doors} data-own aria-label="On the floor">
        <a className={s.door} href="#coach-needs-you-heading"><DoorFace drawn="letter" name={W.needsYou} words={needs.words} n={needs.n} /></a>
        <Link className={s.door} href="/coach/floor-groups"><DoorFace drawn="ring" name="Groups" words="Split the room" /></Link>
        <Link className={s.door} href="/coach/test-day"><DoorFace drawn="watch" name="Test day" words="Stopwatch and tape" /></Link>
        <button type="button" ref={readingsDoor} className={s.door} aria-expanded={readingsOpen} onClick={() => setReadingsOpen(!readingsOpen)}>
          <DoorFace drawn="book" name="How they feel" words={board.readings.words} />
        </button>
      </nav>
    </section>
  );
}
