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
 * counting to class, the plate that starts it, a brass tag for everybody, and four leather doors, the first of them
 * who needs the coach.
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

/** Until it is known what the clock says: the box, unlit, holding its place so the plate under it never slides. */
function ClockWaiting() {
  return (
    <div className={s.waiting} aria-hidden="true">
      <span className={s.lamps}>{[0, 1, 2].map((one) => <i key={one} />)}</span>
      <span className={s.glass} />
    </div>
  );
}

/**
 * Here or not here, then a training hold or a medical restriction: that there is one, never why. They come from the
 * holds themselves (useSafetyTags.ts), not from this page's open notices, which an acknowledged one leaves while the
 * hold still stands. One that could not be read says so, and the strip over the tags says when they were checked.
 */
function Tag({ tag, onPress }: { readonly tag: HomeTag; readonly onPress: () => void }) {
  const words = [tag.here ? W.here : W.away[tag.away], tag.lastKnown ? W.lastKnownShort : ''].filter(Boolean);
  const label = [tag.name, ...words, ...tag.safety.map(({ word }) => word)].join(', ');
  const face = (
    <span className={s.face} aria-hidden="true">
      <b>{tag.name}</b>
      {words.map((word) => <small key={word}>{word}</small>)}
      {tag.safety.map(({ glyph, word }) => <small key={word} className={s.flag}>{`${glyph}\u00a0${word}`}</small>)}
    </span>
  );
  const kind = `${s.tag} ${tag.here ? s.here : s.out}`;
  // A name only the floor read knows has no row to go to: no press that does nothing.
  return tag.extra
    ? <div role="group" className={kind} aria-label={label}>{face}</div>
    : <button type="button" className={kind} aria-label={label} onClick={onPress}>{face}</button>;
}

/* What hangs on each door: an envelope sealed in red wax, a ring from above, a stopwatch, a composition book. */
const DRAWN = {
  letter: (
    <>
      <defs><linearGradient id="coach-home-l1" x2="0" y2="1"><stop stopColor="#ead3a2" /><stop offset="1" stopColor="#c39b62" /></linearGradient></defs>
      <path fill="#120a05" opacity=".5" d="M4 17h58v38H4z" /><path fill="url(#coach-home-l1)" d="M3 13h58v38H3z" /><path fill="#b88d55" d="M3 51l23-20h12l23 20z" />
      <path fill="#dcc08a" stroke="#8a6537" strokeWidth="1.2" d="M3 13l29 23 29-23z" /><circle cx="32" cy="35" r="7.5" fill="#8c1712" />
      <path fill="#b93327" d="M27 32c2-3 7-4 10-1-4-1-7 0-10 1z" />
    </>
  ),
  ring: (
    <>
      <path fill="#120a05" opacity=".5" d="M7 9h54v52H7z" /><path fill="#3b2a1c" d="M4 5h55v54H4z" /><path fill="#b9b49c" d="M10 11h43v42H10z" />
      <path fill="#9c967c" d="M10 40c12-9 26 6 43-6v19H10zM22 11c4 8 14 9 17 0z" opacity=".6" /><path fill="#7e2018" opacity=".55" d="M34 27c5-3 10 2 7 6s-9 2-10-1 1-4 3-5z" />
      <path fill="none" stroke="#9c1f18" strokeWidth="2.4" d="M9 10h45v44H9z" /><path fill="none" stroke="#eee3c6" strokeWidth="2" d="M13 14h37v36H13z" />
      <path fill="#d9a545" stroke="#3d280d" d="M4 5h9v9H4zM50 5h9v9h-9zM4 50h9v9H4zM50 50h9v9h-9z" />
    </>
  ),
  watch: (
    <>
      <defs><radialGradient id="coach-home-w1" cx=".35" cy=".3"><stop stopColor="#fffdf0" /><stop offset="1" stopColor="#d5cbab" /></radialGradient><linearGradient id="coach-home-w2" x2="1" y2="1"><stop stopColor="#f3f0e6" /><stop offset=".5" stopColor="#85806f" /><stop offset="1" stopColor="#d9d4c3" /></linearGradient></defs>
      <ellipse cx="34" cy="41" rx="23" ry="22" fill="#120a05" opacity=".55" /><path fill="#9d978a" stroke="#3a352c" d="M27 5h10v10H27zM49 13l7 7-4 4-7-7z" />
      <circle cx="32" cy="37" r="23" fill="url(#coach-home-w2)" stroke="#3a352c" /><circle cx="32" cy="37" r="18" fill="url(#coach-home-w1)" stroke="#4d483c" />
      <path stroke="#241a10" strokeWidth="2.4" strokeLinecap="round" d="M32 21v4M32 49v4M16 37h4M44 37h4" />
      <path stroke="#a3211a" strokeWidth="2.8" strokeLinecap="round" d="M32 37l9-11" /><circle cx="32" cy="37" r="2.6" fill="#241a10" />
    </>
  ),
  book: (
    <>
      <path fill="#120a05" opacity=".5" d="M12 9h44v52H12z" /><path fill="#efe6cd" d="M11 6h43v50H11z" /><path fill="#1c1a18" d="M8 4h43v51H8z" />
      <path fill="#fff" opacity=".5" d="M20 9c3 4 6-2 9 2s7-1 10 2 6 0 8 3l1 5c-3-3-6 1-9-2s-6 2-9-1-6 1-9-2zM20 41c4-3 6 2 10 0s6 3 9 0 6 1 8-1v6c-3 3-6-1-9 1s-6-2-9 0-6-2-9 0z" />
      <path fill="#7a1a14" d="M8 4h9v51H8z" /><path fill="#f4ecd6" stroke="#241a10" d="M22 20h24v16H22z" /><path stroke="#241a10" strokeWidth="1.8" d="M25 25h18M25 30h13" />
    </>
  ),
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
}

export default function CoachHomeBoard({ floor, counts }: CoachHomeBoardProps) {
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
      <p className={board.readings.read ? undefined : s.warn}>{board.readings.words}</p>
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
      {/* First on the page at every width: who needs the coach, above what is planned. */}
      <div className={s.first} data-own>
        <a className={`${s.door} ${s.needs}`} href="#coach-needs-you-heading" data-kept=""><DoorFace drawn="letter" name={W.needsYou} words={needs.words} n={needs.n} /></a>
      </div>

      <div className={s.go} data-own>
        {sessionState === 'loaded' && !sessionLive
          ? <button type="button" className={s.start} onClick={() => void start()} disabled={starting}>{starting ? 'Starting...' : 'Start or pick a session'}</button>
          : <Link href={sessionLive ? CLASS_HREF : SESSIONS_HREF} className={s.start}>{sessionLive ? 'Return to live delivery' : 'Open Session Plans'}</Link>}
        {startError && <p role="alert" className={s.strip}>{startError} <Link href={SESSIONS_HREF}>Open the session page</Link></p>}
        {board.face
          ? <Clock face={board.face} paused={sessionLive && sessionPaused} stale={sessionLive && liveRead ? { at: liveRead.readAt, failed: liveRead.mayBeOld } : undefined} />
          : <ClockWaiting />}
      </div>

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

      <section aria-labelledby="coach-home-here" className={s.rack} data-own>
        <h2 id="coach-home-here">{W.whosHere}: {board.hereCount !== null ? W.hereNow(board.hereCount) : board.hereLoading ? W.dialLoading : W.dialNotRead}</h2>
        <p role="group" aria-label={W.safetyGroup} className={s.strip}>
          <span role={board.safetyLine.failed ? 'alert' : undefined}>{board.safetyLine.text} <Link href={SAFETY_HREF}>{HOME.safetyLink}</Link>.</span>
        </p>
        {athletesState === 'loading' && <p>Loading the roster...</p>}
        {athletesState === 'error' && (
          <p role="alert" className={s.strip}>{athletesError || 'Your roster could not be loaded.'} The athletes below this panel may be incomplete.</p>
        )}
        {board.tags.length === 0 && board.hereCount !== null && <p>{athletesState === 'loaded' ? HOME.noRoster : ON_THE_FLOOR_WORDS.nobody}</p>}
        <div className={s.tags}>
          {board.tags.map((tag) => <Tag key={`${tag.extra}-${tag.id}`} tag={tag} onPress={() => onSelectAthlete(tag.id)} />)}
        </div>
      </section>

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
        <Link className={s.door} href="/coach/floor-groups"><DoorFace drawn="ring" name="Groups" words="Split the room" /></Link>
        <Link className={s.door} href="/coach/test-day"><DoorFace drawn="watch" name="Test day" words="Stopwatch and tape" /></Link>
        <button data-kept="" type="button" ref={readingsDoor} className={s.door} aria-expanded={readingsOpen} onClick={() => setReadingsOpen(!readingsOpen)}>
          <DoorFace drawn="book" name="How they feel" words={board.readings.words} />
        </button>
      </nav>
    </section>
  );
}
