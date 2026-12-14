import type { ReactNode } from 'react';
import { formatGymTimeOfDay } from '@/lib/gymTime';
import { GLYPH, W } from './words';

/**
 * The tags in the board's header, and the "Check before contact" box on a
 * contact step. A USA Boxing restriction is a stop: "No sparring". A training
 * hold warns and the coach decides: "Training hold, your call"
 * (OD-2026-11-29-001, OD-2026-10-06-024, OD-2026-11-10-002). Only names show:
 * no reason, no date, no report text (ruling 4). Both are optional (ruling 7):
 * with nobody to name they draw nothing.
 *
 * Two names show, then a count; every name is in the accessible name, and a
 * press is the caller's cue to list everyone.
 *
 * Holds and USA Boxing restrictions are two reads, and either can fail alone.
 * `what` says which was not read: "Holds not read", "Restrictions not read" or
 * "Holds and restrictions not read". The last known names of what was not read
 * show with the time of that read; never loaded, it adds "Check before
 * contact." It never shows as clear (PACKAGE.md rule 2).
 */
export type LastKnown = { at: Date | string; stopped: string[]; held: string[] };
export type Unread = 'holds' | 'restrictions' | 'both';

const lastKnownText = (k: LastKnown, what: Unread) => {
  const at = formatGymTimeOfDay(k.at);
  /* The words go with the glyphs (ruling 4): "▲ No sparring: Dee; ‖ Training hold, your call: Jax". Only what was not read. */
  const parts = [
    /* A no-break space keeps each glyph on the line with its word. */
    what !== 'holds' && k.stopped.length ? `${GLYPH.stop}\u00a0${W.noSparring}: ${k.stopped.join(', ')}` : '',
    what !== 'restrictions' && k.held.length ? `${GLYPH.hold}\u00a0${W.holdYourCall}: ${k.held.join(', ')}` : '',
  ].filter(Boolean);
  return `${at ? W.lastKnown(at) : W.lastKnownShort}: ${parts.length ? parts.join('; ') : W.nobodyFlagged[what]}`;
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
  | { kind: 'notRead'; what: Unread; lastKnown: LastKnown | null; onPress?: () => void };

export function SafetyTag(props: SafetyTagProps) {
  if (props.kind === 'notRead') {
    const { what } = props;
    const text = props.lastKnown ? lastKnownText(props.lastKnown, what) : W.neverRead[what];
    return (
      <Shell className="cb-stag cb-stag--stop" label={props.lastKnown ? `${W.notReadWhat[what]}. ${text}` : W.neverRead[what]} onPress={props.onPress}>
        <b>{`${GLYPH.unknown} ${W.notReadWhat[what]}`}</b>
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
 * `notHere` names are marked "(not here yet)", never dropped. When one of the
 * two reads failed, `read` carries the names from the one that worked, shown
 * as usual above the failure.
 */
export type CheckState =
  | { kind: 'read'; stopped: string[]; held: string[]; notHere?: string[] }
  | { kind: 'failed'; what: Unread; lastKnown: LastKnown | null; read?: { stopped?: string[]; held?: string[] } };

export function CheckBeforeContact({ state, onRetry }: { state: CheckState; onRetry?: () => void }) {
  if (state.kind === 'failed') {
    const { what } = state;
    const stopped = what === 'holds' ? (state.read?.stopped ?? []) : [];
    const held = what === 'restrictions' ? (state.read?.held ?? []) : [];
    return (
      <div className="cb-check cb-check--failed" role="status">
        {stopped.length ? <span>{`${GLYPH.stop} ${W.noSparring}: ${stopped.join(', ')}`}</span> : null}
        {held.length ? <span>{`${GLYPH.hold} ${W.holdYourCall}: ${held.join(', ')}`}</span> : null}
        <b>{state.lastKnown ? W.checkFailed[what] : W.neverRead[what]}</b>
        {state.lastKnown ? <span className="cb-check__known">{lastKnownText(state.lastKnown, what)}</span> : null}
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
