import type { HouseRoom } from '../roomOf';
import { bare, drawing } from './compose';
import { rule } from './rules';

/**
 * WHERE THE WEAR IS DRAWN, A LITTLE AT A TIME. All of it at once kept a phone from answering a tap for most of a second. So
 * only what this page carries is drawn (stamp.ts says what), one picture after another, and a wall mark by mark, while the
 * browser has nothing else to do. What was drawn before stays until its new picture is done, so nothing goes and comes.
 */
export type Drawn = readonly (readonly [mark: string, says: string])[];

/** As long as it goes on before the browser gets its turn, in milliseconds, whatever else there is to do. */
const TURN = 8;
/** Rooms are left and come back to. This many pictures are kept, about eight rooms' worth. */
const KEPT = 60;
let kept = new Map<string, string>();
let keptAt = -1;

/** Calls back when there is time, and says until when. */
function whenIdle(work: (until: number) => void): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const turn = window.requestIdleCallback((idle) => { const now = performance.now(); work(now + Math.max(TURN, Math.min(40, idle.timeRemaining()))); }, { timeout: 400 });
    return () => window.cancelIdleCallback(turn);
  }
  const turn = window.setTimeout(() => work(performance.now() + TURN), 16);
  return () => window.clearTimeout(turn);
}

export interface Easel {
  /** What is to be drawn from now on: this share, in this room. */
  turn: (share: number, room: HouseRoom) => void;
  /** Something on the page carries this mark. */
  need: (mark: string) => void;
  drawn: () => Drawn;
  subscribe: (tell: () => void) => () => void;
  stop: () => void;
}

export function makeEasel(): Easel {
  let share = 0; let room: HouseRoom | null = null;
  const done = new Map<string, { readonly says: string; readonly at: number }>();
  const needed = new Set<string>();
  /** The picture that is being drawn. It is finished as it was begun: names in it count up from its first mark (draw.ts). */
  let now: { readonly mark: string; readonly at: number; readonly slowly: Generator<undefined, string> } | null = null;
  let shown: Drawn = []; let rest: (() => void) | null = null;
  const listeners = new Set<() => void>();

  const show = () => { shown = [...done].filter(([, { says }]) => says).map(([mark, { says }]) => [mark, says] as const); for (const tell of listeners) tell(); };
  const place = (mark: string) => `${room}/${mark}`;
  /** Takes what was drawn before for this share. True if there was something. */
  function fromBefore(mark: string): boolean {
    const says = kept.get(place(mark));
    if (says === undefined) return false;
    done.set(mark, { says, at: share });
    return true;
  }
  const waiting = () => [...needed].filter((mark) => done.get(mark)?.at !== share);

  function work(until: number) {
    rest = null;
    let finished = false;
    do {
      if (!now) {
        // The one that has waited longest: what was just drawn goes to the end of the line.
        const mark = waiting()[0];
        if (mark === undefined) break;
        needed.delete(mark); needed.add(mark);
        now = { mark, at: share, slowly: drawing(mark, share, room!) };
      }
      const { mark, at, slowly } = now;
      let says = '';
      try {
        const step = slowly.next();
        if (!step.done) continue;
        says = rule(mark, step.value, room === 'cabinet');
      } catch { /* That picture is left out, and the rest are drawn. */ }
      now = null; finished = true;
      done.set(mark, { says, at });
      if (at === share) {
        kept.set(place(mark), says);
        if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
      }
    } while (performance.now() < until);
    if (finished) show();
    goOn();
  }
  function goOn() { if (!rest && room && (now || waiting().length > 0)) rest = whenIdle(work); }

  return {
    turn(nowShare, nowRoom) {
      if (nowRoom !== room) { room = nowRoom; now = null; done.clear(); needed.clear(); for (const mark of bare(room)) needed.add(mark); }
      share = nowShare;
      if (keptAt !== share) { kept = new Map(); keptAt = share; }
      for (const mark of needed) fromBefore(mark);
      show();
      goOn();
    },
    need(mark) {
      if (!room || needed.has(mark)) return;
      needed.add(mark);
      if (fromBefore(mark)) show();
      goOn();
    },
    drawn: () => shown,
    subscribe(tell) { listeners.add(tell); return () => { listeners.delete(tell); }; },
    stop() { rest?.(); rest = null; now = null; room = null; done.clear(); needed.clear(); },
  };
}
