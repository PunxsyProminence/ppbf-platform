import { formatGymTimeOfDay } from '@/lib/gymTime';
import { W } from './words';

/**
 * The yellow strip: says in words that the wifi is gone or a read failed, and
 * stays until a full read succeeds (PACKAGE.md). Green "Back online" says what
 * was saved and what was refused, from the server's answers, never from the
 * taps alone. Only kept taps say "kept, not saved yet" (ruling 9).
 */
export type StripState =
  | { kind: 'offline'; since: Date | string | null; kept: number }
  /** `aboutPeople`: the read was about athletes, so the board shows nobody as clear meanwhile. */
  | { kind: 'readFailed'; what: string; aboutPeople?: boolean }
  | { kind: 'back'; saved: number; refused: number };

/** `retrying`: the reads asked for again are still out; the button says so and is off. */
export function ConnectionStrip({ state, onRetry, retrying = false }: { state: StripState; onRetry?: () => void; retrying?: boolean }) {
  let text: string;
  if (state.kind === 'offline') {
    const since = state.since ? formatGymTimeOfDay(state.since) : null;
    text = [since ? W.noWifi(since) : W.noWifiNoTime, state.kept > 0 ? W.keptTaps(state.kept) : ''].filter(Boolean).join(' ');
  } else if (state.kind === 'readFailed') {
    text = state.aboutPeople ? `${W.readFailed(state.what)} ${W.nobodyMarkedFine}` : W.readFailed(state.what);
  } else {
    text = [W.backOnline, state.saved > 0 ? W.tapsSaved(state.saved) : '', state.refused > 0 ? W.tapsRefused(state.refused) : ''].filter(Boolean).join(' ');
  }
  return (
    <div className={`cb-strip${state.kind === 'back' && state.refused === 0 ? ' cb-strip--ok' : ''}`} role="status">
      <span>{text}</span>
      {state.kind !== 'back' && onRetry ? (
        <button type="button" className="cb-strip__retry" onClick={onRetry} disabled={retrying}>
          {retrying ? W.tryingAgain : W.tryAgain}
        </button>
      ) : null}
    </div>
  );
}
