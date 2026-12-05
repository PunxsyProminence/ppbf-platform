'use client';

import { useEffect, useState, type ReactNode } from 'react';

import { leaveLabelling, readLabellingMode, type LabellingModeState } from './labellingModeClient';

/**
 * What a page draws for a labelling session (PUNCH-1 4b; 4b-Q1 A, OVERWATCH
 * 7431777214 on #2390). Used by exactly two pages: the annotation page and
 * the labelling page (labellingPageAdmission.convention.test.ts). Every other
 * page keeps RoleSessionGate, which asks /api/pilot/auth/session, and that
 * route answers { authenticated: false } for a labelling session.
 *
 * THIS DRAWS; IT DOES NOT ADMIT. Every request either page makes is checked
 * again on the server (the labelling gate in http.ts, on the 18 handlers, 4a-2).
 *
 * - The labelling view is drawn only after GET labelling-mode says this device
 *   is in labelling mode, with an end time still ahead.
 * - Anything else that is an answer (a full session, 401, 403) draws
 *   `renderNotLabelling`, which is the page's ordinary gate, unchanged.
 * - No answer draws a retry and nothing else.
 * - When the end time passes, the page stops drawing and loads /login as a
 *   new document, so nothing of the last labeller stays on screen. The end is
 *   checked at the end time itself, every 15 seconds, when the tablet wakes and
 *   when the page comes back from the back-forward cache; on the device's clock
 *   and on its monotonic clock, so a clock set back does not keep the view up.
 * - Each of those checks but the first also asks the server again. A mode
 *   ended elsewhere (another tab, a revoked session) stops drawing and loads
 *   /login. A different labeller (switched in another tab on this tablet)
 *   stops drawing and loads the hand-over screen, so the last labeller's work
 *   is never shown under the new labeller's sign-in.
 */

export const LABELLING_RECHECK_MS = 15_000;

type GateState =
  | { readonly kind: 'checking' }
  | { readonly kind: 'error' }
  | { readonly kind: 'not_labelling' }
  | { readonly kind: 'labelling'; readonly state: LabellingModeState }
  | { readonly kind: 'ended' }
  | { readonly kind: 'changed' };

interface LabellingSessionGateProps {
  readonly renderLabelling: (state: LabellingModeState) => ReactNode;
  readonly renderNotLabelling: () => ReactNode;
}

export default function LabellingSessionGate({ renderLabelling, renderNotLabelling }: LabellingSessionGateProps) {
  const [gate, setGate] = useState<GateState>({ kind: 'checking' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void readLabellingMode(controller.signal)
      .then((read) => {
        if (!controller.signal.aborted) setGate(read);
      })
      .catch(() => {
        if (!controller.signal.aborted) setGate({ kind: 'error' });
      });
    return () => controller.abort();
  }, [attempt]);

  const endsAt = gate.kind === 'labelling' ? gate.state.endsAtLocalMs : null;
  const drawnName = gate.kind === 'labelling' ? gate.state.displayName : null;

  useEffect(() => {
    if (endsAt === null) return undefined;
    let live = true;
    // The same end on the monotonic clock: setting the device's clock back does not move it.
    const monotonicEnd = performance.now() + (endsAt - Date.now());
    const leave = (next: 'ended' | 'changed') => {
      if (!live) return;
      live = false;
      setGate({ kind: next });
      if (next === 'changed') leaveLabelling('/teach-shadow/labelling');
      else leaveLabelling();
    };
    const checkClock = () => {
      if (Date.now() >= endsAt || performance.now() >= monotonicEnd) leave('ended');
    };
    const recheck = () => {
      checkClock();
      void readLabellingMode()
        .then((read) => {
          if (read.kind === 'not_labelling') leave('ended');
          else if (read.kind === 'labelling' && read.state.displayName !== drawnName) leave('changed');
        })
        .catch(() => undefined);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') recheck();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) recheck();
    };
    const timer = window.setInterval(recheck, LABELLING_RECHECK_MS);
    const atEnd = window.setTimeout(checkClock, Math.max(0, endsAt - Date.now()));
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onPageShow);
    checkClock();
    return () => {
      live = false;
      window.clearInterval(timer);
      window.clearTimeout(atEnd);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [endsAt, drawnName]);

  if (gate.kind === 'labelling') return <>{renderLabelling(gate.state)}</>;
  if (gate.kind === 'not_labelling') return <>{renderNotLabelling()}</>;

  return (
    <main data-surface="kiosk" className="grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
      <div className="text-center">
        <p className="t-eyebrow">Secure Session</p>
        <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>
          {gate.kind === 'error'
            ? 'Unable to verify access'
            : gate.kind === 'ended'
              ? 'Labelling mode has ended'
              : gate.kind === 'changed'
                ? 'The labeller has changed'
                : 'Checking access'}
        </h1>
        {gate.kind === 'checking' && (
          <p className="t-body mt-[var(--s3)]">Checking your sign-in. This can take a few seconds.</p>
        )}
        {gate.kind === 'error' && (
          <button
            type="button"
            className="btn mt-[var(--s5)] min-h-[var(--tap)]"
            onClick={() => {
              setGate({ kind: 'checking' });
              setAttempt((value) => value + 1);
            }}
          >
            ↻ Retry
          </button>
        )}
      </div>
    </main>
  );
}
