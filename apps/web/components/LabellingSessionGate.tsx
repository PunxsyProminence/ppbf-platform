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
 * again on the server (requireLabellingPrincipal on the 18 handlers, 4a-2).
 *
 * - The labelling view is drawn only after GET labelling-mode says this device
 *   is in labelling mode, with an end time still ahead.
 * - Anything else that is an answer (a full session, 401, 403) draws
 *   `renderNotLabelling`, which is the page's ordinary gate, unchanged.
 * - No answer draws a retry and nothing else.
 * - When the end time passes, checked every 15 seconds and when the tablet
 *   wakes, the page stops drawing and loads /login as a new document, so
 *   nothing of the last labeller stays on screen. On waking it also asks the
 *   server again, so a mode ended elsewhere stops drawing too.
 */

export const LABELLING_RECHECK_MS = 15_000;

type GateState =
  | { readonly kind: 'checking' }
  | { readonly kind: 'error' }
  | { readonly kind: 'not_labelling' }
  | { readonly kind: 'labelling'; readonly state: LabellingModeState }
  | { readonly kind: 'ended' };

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

  useEffect(() => {
    if (endsAt === null) return undefined;
    let live = true;
    const end = () => {
      if (!live) return;
      live = false;
      setGate({ kind: 'ended' });
      leaveLabelling();
    };
    const checkClock = () => {
      if (Date.now() >= endsAt) end();
    };
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      checkClock();
      void readLabellingMode()
        .then((read) => {
          if (read.kind === 'not_labelling') end();
        })
        .catch(() => undefined);
    };
    const timer = window.setInterval(checkClock, LABELLING_RECHECK_MS);
    document.addEventListener('visibilitychange', onVisible);
    checkClock();
    return () => {
      live = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [endsAt]);

  if (gate.kind === 'labelling') return <>{renderLabelling(gate.state)}</>;
  if (gate.kind === 'not_labelling') return <>{renderNotLabelling()}</>;

  return (
    <main className="grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
      <div className="text-center">
        <p className="t-eyebrow">Secure Session</p>
        <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>
          {gate.kind === 'error' ? 'Unable to verify access' : gate.kind === 'ended' ? 'Labelling mode has ended' : 'Checking access'}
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
