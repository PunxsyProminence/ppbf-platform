import type { ReactNode } from 'react';
import { formatGymTimeOfDay } from '@/lib/gymTime';
import { GLYPH, W } from './words';

/**
 * The tags in the board's header, and the "Check before contact" box on a
 * contact step. A USA Boxing restriction is a stop: "No sparring". A training
 * hold warns and the coach decides: "Contact hold, your call"
 * (OD-2026-11-29-001, OD-2026-10-06-024, OD-2026-11-10-002). Only names show:
 * no reason, no date, no report text (ruling 4). Both are optional (ruling 7):
 * with nobody to name they draw nothing.
 *
 * Two names show, then a count; every name is in the accessible name, and a
 * press is the caller's cue to list everyone.
 *
 * When holds could not be read, the last known names show with the time of
 * that read, and it says it could not be read; never loaded, it says "Holds
 * not read. Check before contact." It never shows as clear (PACKAGE.md rule 2).
 */
export type LastKnown = { at: Date | string; stopped: string[]; held: string[] };

const lastKnownText = (k: LastKnown) => {
  const at = formatGymTimeOfDay(k.at);
  const names = [...k.stopped.map((n) => `${GLYPH.stop} ${n}`), ...k.held.map((n) => `${GLYPH.hold} ${n}`)].join(', ');
  return `${at ? W.lastKnown(at) : W.lastKnownShort}: ${names}`;
};

function Shell({ className, label, onPress, children }: { className: string; label: string; onPress?: () => void; children: ReactNode }) {
  return onPress ? (
    <button type="button" className={className} aria-label={label} onClick={onPress}>
      {children}
    </button>
  ) : (
    <div className={className} role="group" aria-label={label}>
      {children}
    </div>
  );
}

export type SafetyTagProps =
  | { kind: 'restriction' | 'hold'; names: string[]; onPress?: () => void }
  | { kind: 'notRead'; lastKnown: LastKnown | null; onPress?: () => void };

export function SafetyTag(props: SafetyTagProps) {
  if (props.kind === 'notRead') {
    const text = props.lastKnown ? lastKnownText(props.lastKnown) : W.holdsNeverRead;
    return (
      <Shell className="cb-stag cb-stag--stop" label={`${W.holdsNotRead}. ${text}`} onPress={props.onPress}>
        <b>{`${GLYPH.unknown} ${W.holdsNotRead}`}</b>
        <span>{props.lastKnown ? text : W.checkFirst}</span>
      </Shell>
    );
  }
  const n = props.names;
  if (n.length === 0) return null;
  const stop = props.kind === 'restriction';
  const word = stop ? W.noSparring : W.holdYourCall;
  const head = `${stop ? GLYPH.stop : GLYPH.hold} ${word}`;
  return (
    <Shell className={`cb-stag ${stop ? 'cb-stag--stop' : 'cb-stag--hold'}`} label={`${word}: ${n.join(', ')}.${props.onPress ? ` ${W.openList}` : ''}`} onPress={props.onPress}>
      <b>{n.length > 1 ? `${head} (${n.length})` : head}</b>
      <span>{n.length < 3 ? n.join(', ') : `${n[0]}, ${n[1]} ${W.more(n.length - 2)}`}</span>
    </Shell>
  );
}

/**
 * On a contact step: who to check first. The caller decides who is stopped
 * for this step's contact level and who is held; the box only draws them.
 * `notHere` names are marked "(not here yet)", never dropped.
 */
export type CheckState =
  | { kind: 'read'; stopped: string[]; held: string[]; notHere?: string[] }
  | { kind: 'failed'; lastKnown: LastKnown | null };

export function CheckBeforeContact({ state, onRetry }: { state: CheckState; onRetry?: () => void }) {
  if (state.kind === 'failed') {
    return (
      <div className="cb-check" role="status">
        <b>{state.lastKnown ? W.checkFailed : W.holdsNeverRead}</b>
        {state.lastKnown ? <span>{lastKnownText(state.lastKnown)}</span> : null}
        {onRetry ? (
          <button type="button" className="cb-chalk-btn" onClick={onRetry}>
            {W.tryAgain}
          </button>
        ) : null}
      </div>
    );
  }
  const { stopped, held, notHere = [] } = state;
  if (stopped.length === 0 && held.length === 0) return null;
  const who = (names: string[]) => names.map((n) => (notHere.includes(n) ? `${n} ${W.notHereYetShort}` : n)).join(', ');
  return (
    <div className="cb-check">
      <b>{W.checkFirst}</b>
      {stopped.length ? <span>{`${GLYPH.stop} ${W.noSparring}: ${who(stopped)}`}</span> : null}
      {held.length ? <span>{`${GLYPH.hold} ${W.holdYourCall}: ${who(held)}`}</span> : null}
    </div>
  );
}
