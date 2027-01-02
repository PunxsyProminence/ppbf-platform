import { formatGymTimeOfDay } from '@/lib/gymTime';
import { LAST_SECONDS, SLACK_SECONDS, mmss } from './clock';
import { W } from './words';

/**
 * What the clock shows. Each kind is a moment in the design, or one the
 * package adds (PACKAGE.md, "Clock moments the working design does not
 * show"); the caller picks one from what it has read. No kind runs a timer:
 * the seconds come in as props (CHALKBOARD-1 ruling 2).
 *   before      a class not started. `minutes` to its start and `startsAt`;
 *               the part chooses: "Starts at 5:30 PM" over an hour out,
 *               "Starts in 12 minutes", "1 minute", and at 0 or later
 *               "Class time 5:30 PM, You have no session running": true before a late start, after
 *               a session that ended early, and while another coach runs the class.
 *   plan        a plain step against its planned minutes: "Plan time left".
 *               "Step time" and "Time is up" wait for PR e (a saved step start).
 *   over        the plan's minutes are used up: "Over plan +0:35".
 *   round       the round timer the coach set, work or rest. Rounds come only
 *               from that timer; plan steps hold none (ruling 10).
 *   roundReady  rounds set, not started: "Ready", the round's length, "Round 1 of 3".
 *   roundsDone  "All rounds done". Both are the timer's own words (PHASE_WORD).
 *   noSetTime   a sparring step, or any step with no set minutes: "You set the
 *               time", never a countdown (ruling 11).
 *   notRead     no number, no hand, no ring; `what` says which read failed.
 * `stale` keeps the last good reading and its top word, with the time it was
 * read under the number, and says so in the class screen's own words
 * (PACKAGE.md, failed-read table; RoundTimerControls.tsx). A value the face
 * cannot show truthfully reads as notRead.
 */
export type ClockFace =
  | { kind: 'before'; minutes: number; startsAt: Date | string }
  /** No class: "No class today", or the board's own sentence for the day ("No more classes today"). */
  | { kind: 'none'; say?: string }
  | { kind: 'after'; ranSeconds: number; plannedSeconds: number | null }
  | { kind: 'plan'; leftSeconds: number; ofSeconds: number }
  | { kind: 'over'; overSeconds: number }
  | { kind: 'round'; n: number; of: number | null; leftSeconds: number; ofSeconds: number; rest: boolean; sparring?: boolean }
  | { kind: 'roundReady'; of: number; roundSeconds: number }
  | { kind: 'roundsDone' }
  | { kind: 'noSetTime'; sparring?: boolean }
  | { kind: 'notRead'; what: 'timer' | 'time' };

type Shown = {
  a: string;
  t: string;
  b: string;
  /** Which read failed, when the face is not read. */
  notRead?: 'timer' | 'time';
  word?: boolean;
  angle: number | null;
  warn?: boolean;
  rest?: boolean;
  /** "Tap to set rounds": said only when the clock can be pressed. */
  tapToSet?: boolean;
  /** A running count (plan, over, round): its bottom line is about the count, so an old reading puts its read time there. */
  counting?: boolean;
};

const ok = (n: number) => Number.isFinite(n) && n >= 0;
const whole = (n: number) => Number.isInteger(n) && n >= 1;
/** A countdown that is not a time: NaN, negative, a length of 0, or more than a few seconds over its length. */
const badCount = (left: number, of: number) => !ok(left) || !ok(of) || of === 0 || left > of + SLACK_SECONDS;

/** Which read a bad value came from, or null when the face can be shown. */
function unreadable(face: ClockFace): 'timer' | 'time' | null {
  switch (face.kind) {
    case 'before':
      return Number.isFinite(face.minutes) && formatGymTimeOfDay(face.startsAt) ? null : 'time';
    case 'after':
      return !ok(face.ranSeconds) || (face.plannedSeconds != null && !ok(face.plannedSeconds)) ? 'time' : null;
    case 'plan':
      return badCount(face.leftSeconds, face.ofSeconds) ? 'time' : null;
    case 'over':
      return ok(face.overSeconds) ? null : 'time';
    case 'round':
      return badCount(face.leftSeconds, face.ofSeconds) || !whole(face.n) || (face.of != null && !whole(face.of)) ? 'timer' : null;
    case 'roundReady':
      return whole(face.of) && ok(face.roundSeconds) && face.roundSeconds > 0 ? null : 'timer';
    default:
      return null;
  }
}

function before(minutes: number, at: string): Shown {
  if (minutes <= 0) return { a: W.classTime, t: at, b: W.noSessionOfYours, word: true, angle: null };
  if (minutes > 60) return { a: W.startsAt, t: at, b: '', word: true, angle: null };
  const m = Math.ceil(minutes);
  return { a: W.startsIn, t: String(m), b: m === 1 ? W.minuteWord : W.minutesWord, angle: -m * 6 };
}

/** What the face says. A value it cannot show truthfully reads as "Not read": never a blank number under a claim. */
export function clockShows(face: ClockFace): Shown {
  const bad = unreadable(face);
  if (bad) return clockShows({ kind: 'notRead', what: bad });
  switch (face.kind) {
    case 'before':
      return before(face.minutes, formatGymTimeOfDay(face.startsAt) ?? '');
    case 'none':
      return face.say ? { a: '', t: face.say, b: '', word: true, angle: null } : { a: '', t: W.noClass, b: W.today, word: true, angle: null };
    case 'after':
      return {
        a: W.classRan,
        t: mmss(face.ranSeconds) ?? '',
        b: face.plannedSeconds == null ? W.plannedUnknown : W.planned(mmss(face.plannedSeconds) ?? ''),
        angle: 0,
      };
    case 'plan': {
      const left = Math.min(face.leftSeconds, face.ofSeconds);
      const warn = left <= LAST_SECONDS;
      return {
        a: W.planLeft,
        t: mmss(left) ?? '',
        b: warn ? W.lastTen : W.ofPlan(mmss(face.ofSeconds) ?? ''),
        angle: (-360 * left) / face.ofSeconds,
        warn,
        counting: true,
      };
    }
    case 'over':
      return { a: W.overPlan, t: `+${mmss(face.overSeconds) ?? ''}`, b: W.nextWhenReady, angle: 0, warn: true, counting: true };
    case 'round': {
      const left = Math.min(face.leftSeconds, face.ofSeconds);
      const warn = left <= LAST_SECONDS;
      return {
        a: face.rest ? W.rest : W.round(face.n, face.of),
        t: mmss(left) ?? '',
        b: warn ? (face.rest ? W.getReady : W.lastTen) : face.sparring ? W.sparring : '',
        angle: (-360 * left) / face.ofSeconds,
        warn: warn && !face.rest,
        rest: face.rest,
        counting: true,
      };
    }
    case 'roundReady':
      return { a: W.ready, t: mmss(face.roundSeconds) ?? '', b: W.round(1, face.of), angle: 0 };
    case 'roundsDone':
      return { a: '', t: W.allRoundsDone, b: '', word: true, angle: null };
    case 'noSetTime':
      return { a: face.sparring ? W.sparring : '', t: W.youSetTime, b: '', word: true, angle: null, tapToSet: true };
    case 'notRead':
      return { a: '', t: W.clockNotRead, b: '', notRead: face.what, word: true, angle: null };
  }
}

/**
 * The brass stopwatch. Its words are real text in the face, so a screen
 * reader gets the time without the hand (ruling 5). Under reduced motion the
 * hand is not drawn; the numbers carry it (PACKAGE.md). `bar` is the phone's
 * flat brass strip that stands in for it while a class runs.
 */
export function Stopwatch({
  face,
  paused = false,
  stale,
  variant = 'dial',
  onPress,
}: {
  face: ClockFace;
  paused?: boolean;
  /** An old reading. `failed: false` is a reading taken on purpose (the coach home reads the run every
      two minutes): it keeps its read time and says nothing about the server. */
  stale?: { at: Date | string; failed?: boolean };
  variant?: 'dial' | 'bar';
  /** With no press the clock is not a button and offers no tap (nothing offers a press that does nothing). */
  onPress?: () => void;
}) {
  const s = clockShows(face);
  const old = stale && !s.notRead ? formatGymTimeOfDay(stale.at) : null;
  const readLine = stale && !s.notRead ? (old ? W.readAt(old) : W.lastReading) : null;
  /* An old reading keeps its top word and has no red ring. On a running count the time it was read
     takes the bottom line ("Last 10" and "Get ready" are about a count that has stopped); any other
     face keeps its bottom line, and the read time goes in the note under it. */
  const timeBelow = !!readLine && !!s.counting;
  const tapToSet = !!s.tapToSet && !!onPress;
  const b = timeBelow ? (readLine as string) : tapToSet ? W.tapToSet : s.b;
  const warn = s.warn && !readLine;
  const failed = s.notRead === 'timer' ? W.timerNotLoaded : s.notRead === 'time' ? W.timeNotRead : readLine && stale?.failed !== false ? W.timerStale : null;
  const withTime = readLine ? (failed ? `${readLine}. ${failed}` : readLine) : failed;
  /* Under the watch: the read time joins the note unless it is already on the face (paused covers the bottom line). */
  const note = timeBelow && !paused ? failed : withTime;
  /* The phone bar has one small line: the bottom word, then the note with its read time. */
  const barLine = [timeBelow ? null : b, withTime].filter(Boolean).join('. ');
  const state = `${warn ? ' cb-watch--warn' : ''}${s.rest ? ' cb-watch--rest' : ''}${s.word ? ' cb-watch--word' : ''}${readLine ? ' cb-watch--stale' : ''}${!s.word && s.t.length > 4 ? ' cb-watch--long' : ''}`;
  const label = `${onPress && !tapToSet ? W.clockLabel : W.clockName} ${paused ? W.paused : ''} ${s.a} ${s.t} ${timeBelow ? '' : b} ${withTime ?? ''}`.replace(/\s+/g, ' ').trim();
  const Shell = onPress ? 'button' : 'div';
  const shell = onPress ? { type: 'button' as const, onClick: onPress } : { role: 'timer' };
  if (variant === 'bar') {
    return (
      <Shell {...shell} className={`cb-watchbar${state}`} aria-label={label}>
        <span>{paused ? [W.paused, s.a].filter(Boolean).join(' · ') : s.a}</span>
        <b>{s.t}</b>
        {barLine ? <small>{barLine}</small> : null}
      </Shell>
    );
  }
  return (
    <div className="cb-watchbox">
      <Shell {...shell} className={`cb-watch${state}`} aria-label={label}>
        {/* brass rim, dark bezel and the lit face, as in the design; drawn in CSS so no SVG id repeats */}
        <span className="cb-watch__brass" aria-hidden="true" />
        <span className="cb-watch__dial" aria-hidden="true" />
        <svg viewBox="0 0 300 300" aria-hidden="true">
          {/* sixty minute ticks and twelve five-minute ticks, as dashes round the face */}
          <circle cx="150" cy="150" r="115" className="cb-watch__ticks" strokeDasharray={`1.8 ${(Math.PI * 230) / 60 - 1.8}`} strokeDashoffset="0.9" />
          <circle cx="150" cy="150" r="113.5" className="cb-watch__ticks cb-watch__ticks--big" strokeDasharray={`4 ${(Math.PI * 227) / 12 - 4}`} strokeDashoffset="2" />
          {s.angle == null ? null : (
            <>
              <circle className="cb-watch__ring cb-watch__ring--rest" cx="150" cy="150" r="116" />
              <circle className="cb-watch__ring cb-watch__ring--warn" cx="150" cy="150" r="116" />
              <g className="cb-watch__hand" style={{ transform: `rotate(${s.angle}deg)` }}>
                <path d="M150 21L160 47L150 42L140 47Z" />
              </g>
            </>
          )}
        </svg>
        <span className="cb-watch__face" aria-hidden="true">
          <span className="cb-watch__a">{s.a}</span>
          <span className="cb-watch__t">{s.t}</span>
          <span className="cb-watch__b">{paused ? ' ' : b}</span>
        </span>
        {/* the small bell on the rim; it stands still (its ring is PR d's) */}
        <svg className="cb-watch__bell" viewBox="0 0 60 60" aria-hidden="true">
          <path className="cb-watch__bell-body" d="M30 5c3 0 5 2 5 5 9 2 13 10 13 19 0 9 3 12 6 15H6c3-3 6-6 6-15 0-9 4-17 13-19 0-3 2-5 5-5z" />
          <path className="cb-watch__bell-shine" d="M22 18c-4 4-5 10-5 16 0 2 3 2 3 0 0-6 1-11 4-14 1-1-1-3-2-2z" />
          <circle className="cb-watch__bell-clapper" cx="30" cy="49" r="6" />
        </svg>
        {paused ? (
          <span className="cb-watch__stamp" aria-hidden="true">
            {W.paused}
          </span>
        ) : null}
      </Shell>
      {note ? (
        <p className="cb-watch__note" aria-hidden="true">
          {note}
        </p>
      ) : null}
    </div>
  );
}
