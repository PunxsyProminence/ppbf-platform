import { formatGymTimeOfDay } from '@/lib/gymTime';
import { LAST_SECONDS, mmss } from './clock';
import { W } from './words';

/**
 * What the clock shows. Each kind is a moment in the design; the caller picks
 * one from what it has read. No kind runs a timer: the seconds come in as
 * props (CHALKBOARD-1 ruling 2).
 *   plan       a plain step against its planned minutes: "Plan time left".
 *              "Step time" and "Time is up" wait for PR e (a saved step start).
 *   over       the plan's minutes are used up: "Over plan +0:35".
 *   round      the round timer the coach set, work or rest. Rounds come only
 *              from that timer; plan steps hold none (ruling 10).
 *   noSetTime  a sparring step, or any step with no set minutes: "You set the
 *              time", never a countdown (ruling 11).
 *   notRead    the round timer could not be loaded: no number, no hand, no ring.
 * `stale` keeps the last good reading on the face, with the time it was read,
 * and says so in the class screen's own words (PACKAGE.md, failed-read table;
 * RoundTimerControls.tsx). Bad values (NaN, negative, a length of 0) read as
 * notRead.
 */
export type ClockFace =
  | { kind: 'before'; minutes: number }
  | { kind: 'none' }
  | { kind: 'after'; ranSeconds: number; plannedSeconds: number | null }
  | { kind: 'plan'; leftSeconds: number; ofSeconds: number }
  | { kind: 'over'; overSeconds: number }
  | { kind: 'round'; n: number; of: number | null; leftSeconds: number; ofSeconds: number; rest: boolean; sparring?: boolean }
  | { kind: 'noSetTime'; sparring?: boolean }
  | { kind: 'notRead' };

type Shown = { a: string; t: string; b: string; notRead?: boolean; word?: boolean; angle: number | null; warn?: boolean; rest?: boolean };

const ok = (n: number) => Number.isFinite(n) && n >= 0;
/** A value the face cannot show truthfully: NaN, negative, or a length of 0. */
function unreadable(face: ClockFace): boolean {
  switch (face.kind) {
    case 'before':
      return !ok(face.minutes);
    case 'after':
      return !ok(face.ranSeconds) || (face.plannedSeconds != null && !ok(face.plannedSeconds));
    case 'plan':
    case 'round':
      return !ok(face.leftSeconds) || !ok(face.ofSeconds) || face.ofSeconds === 0 || face.leftSeconds > face.ofSeconds;
    case 'over':
      return !ok(face.overSeconds);
    default:
      return false;
  }
}

/** What the face says. A value it cannot show truthfully reads as "Not read": never a blank number under a claim. */
export function clockShows(face: ClockFace): Shown {
  if (unreadable(face)) return clockShows({ kind: 'notRead' });
  switch (face.kind) {
    case 'before':
      return { a: W.startsIn, t: String(face.minutes), b: W.minutesWord, angle: -face.minutes * 6 };
    case 'none':
      return { a: '', t: W.noClass, b: W.today, word: true, angle: null };
    case 'after':
      return {
        a: W.classRan,
        t: mmss(face.ranSeconds) ?? '',
        b: face.plannedSeconds == null ? W.plannedUnknown : W.planned(mmss(face.plannedSeconds) ?? ''),
        angle: 0,
      };
    case 'plan': {
      const warn = face.leftSeconds <= LAST_SECONDS;
      return {
        a: W.planLeft,
        t: mmss(face.leftSeconds) ?? '',
        b: warn ? W.lastTen : W.ofPlan(mmss(face.ofSeconds) ?? ''),
        angle: face.ofSeconds > 0 ? (-360 * face.leftSeconds) / face.ofSeconds : 0,
        warn,
      };
    }
    case 'over':
      return { a: W.overPlan, t: `+${mmss(face.overSeconds) ?? ''}`, b: W.nextWhenReady, angle: 0, warn: true };
    case 'round': {
      const warn = face.leftSeconds <= LAST_SECONDS;
      return {
        a: face.rest ? W.rest : W.round(face.n, face.of),
        t: mmss(face.leftSeconds) ?? '',
        b: warn ? (face.rest ? W.getReady : W.lastTen) : face.sparring ? W.sparring : '',
        angle: face.ofSeconds > 0 ? (-360 * face.leftSeconds) / face.ofSeconds : 0,
        warn: warn && !face.rest,
        rest: face.rest,
      };
    }
    case 'noSetTime':
      return { a: face.sparring ? W.sparring : '', t: W.youSetTime, b: W.tapToSet, word: true, angle: null };
    case 'notRead':
      return { a: '', t: W.clockNotRead, b: '', notRead: true, word: true, angle: null };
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
  stale?: { at: Date | string };
  variant?: 'dial' | 'bar';
  onPress?: () => void;
}) {
  const s = clockShows(face);
  const notRead = !!s.notRead;
  const at = stale ? formatGymTimeOfDay(stale.at) : null;
  const top = stale && !notRead ? (at ? W.readAt(at) : W.lastReading) : s.a;
  const note = notRead ? W.timerNotLoaded : stale ? W.timerStale : null;
  const state = `${s.warn ? ' cb-watch--warn' : ''}${s.rest ? ' cb-watch--rest' : ''}${s.word ? ' cb-watch--word' : ''}${stale ? ' cb-watch--stale' : ''}${!s.word && s.t.length > 4 ? ' cb-watch--long' : ''}`;
  const label = `${W.clockLabel} ${paused ? W.paused : ''} ${top} ${s.t} ${paused ? '' : s.b} ${note ?? ''}`.replace(/\s+/g, ' ').trim();
  if (variant === 'bar') {
    return (
      <button type="button" className={`cb-watchbar${state}`} aria-label={label} onClick={onPress}>
        <span>{paused ? W.paused : top}</span>
        <b>{s.t}</b>
        {note ? <small>{note}</small> : null}
      </button>
    );
  }
  return (
    <div className="cb-watchbox">
      <button type="button" className={`cb-watch${state}`} aria-label={label} onClick={onPress}>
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
          <span className="cb-watch__a">{top}</span>
          <span className="cb-watch__t">{s.t}</span>
          <span className="cb-watch__b">{paused ? ' ' : s.b}</span>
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
      </button>
      {note ? (
        <p className="cb-watch__note" aria-hidden="true">
          {note}
        </p>
      ) : null}
    </div>
  );
}
