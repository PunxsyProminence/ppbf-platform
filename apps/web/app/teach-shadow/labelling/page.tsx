'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

import LabellerPinPad from '@/components/LabellerPinPad';
import LabellingSessionGate, { LABELLING_RECHECK_MS } from '@/components/LabellingSessionGate';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import {
  endLabellingMode,
  leaveLabelling,
  minutesLeft,
  switchLabeller,
  type LabellerChoice,
  type LabellingModeState,
} from '@/components/labellingModeClient';

import { Laid, Pulled, useBench, useIntoSight } from '../bench';
import s from '../TapeBench.module.css';

/**
 * The tablet hand-over screen (PUNCH-1 4b; design comment 7411059591 on #2390;
 * 4b-Q1 A, 7431777214; OD-2026-10-03-001 H1-H8).
 *
 * In labelling mode it shows who is labelling, the time left, the picker of
 * labellers (the names they chose, H1/H2), a PIN pad, "Forgot your PIN?"
 * (4-Q1 A) and End labelling. A switch, and the end, each load a new document,
 * so nothing of the last labeller stays on screen (OD-2026-10-02-010 s2 item 4).
 *
 * The server decides everything: a wrong PIN is the route's own 403 or 429,
 * the hour is the database's (H7), and full app access needs the person's own
 * sign-in (H5). This page only draws.
 */

const PANEL = 'mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]';
const BUTTON = 'btn min-h-[var(--tap)] text-[length:var(--t-md)] disabled:opacity-50';

function HandOver({ state }: { readonly state: LabellingModeState }) {
  // The page's own drawing in the new look: the wrapping bench (../bench.tsx). One page, two drawings; the pad, its
  // order and what it forgets are LabellerPinPad's in both.
  const { newLook, lay, sized } = useBench('labellingTablet');
  const [now, setNow] = useState(() => Date.now());
  const [chosen, setChosen] = useState<LabellerChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /* Which of the two was refused: on the bench it says so beside that one. */
  const [failedAt, setFailedAt] = useState<'switch' | 'end'>('switch');
  const refusal = useIntoSight<HTMLParagraphElement>(newLook && error);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), LABELLING_RECHECK_MS);
    return () => window.clearInterval(timer);
  }, []);

  async function handOver(pin: string) {
    if (!chosen) return;
    setBusy(true);
    setError('');
    const result = await switchLabeller(chosen.account_id, pin);
    if (result.ok) {
      leaveLabelling('/teach-shadow/annotation');
      return;
    }
    if (result.status === 401) {
      // This device's labelling session is gone (ended elsewhere, or its hour is up): nothing here works any more.
      leaveLabelling('/login');
      return;
    }
    setBusy(false);
    setFailedAt('switch');
    setError(result.error ?? 'Could not switch labeller. Try again.');
  }

  async function end() {
    setBusy(true);
    setError('');
    const result = await endLabellingMode();
    if (result.ok || result.status === 401) {
      leaveLabelling('/login');
      return;
    }
    setBusy(false);
    setFailedAt('end');
    setError(result.error ?? 'Could not end labelling mode. Try again.');
  }

  const left = minutesLeft(state.endsAtLocalMs, now);

  const refused = error ? (
    <p ref={refusal} role="alert" {...lay('t-body mt-[var(--s4)] text-[color:var(--restricted-ink)]', s.refused, true)}>{error}</p>
  ) : null;

  return (
    <main data-surface="kiosk" className="min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
      <div {...lay('mx-auto w-full max-w-3xl px-[var(--s5)] py-[var(--s6)]', `${s.room} ${s.narrow}`)}>
        <header {...lay(undefined, s.bench)}>
          <Laid on={newLook}>
          <p {...lay('t-eyebrow', s.eyebrow)}>Labelling tablet</p>
          <Pulled on={newLook}>
          <h1 {...lay('t-command mt-[var(--s3)]', undefined)} style={sized('var(--t-xl)')}>Labelling mode</h1>
          </Pulled>
          </Laid>
          <Laid on={newLook} className={s.told}>
          <p {...lay('t-body mt-[var(--s3)]', s.who)}>
            {state.displayName === null ? (
              'Nobody is chosen to label yet. Pick your name below and enter your PIN.'
            ) : (
              <>Labelling now: <strong>{state.displayName}</strong></>
            )}
          </p>
          <p className="t-body mt-[var(--s2)]">
            {`Ends in ${left} ${left === 1 ? 'minute' : 'minutes'}. This device can only label clips until then.`}
          </p>
          {/* With nobody chosen, Clip Annotation would only send them back here. */}
          {state.displayName === null ? null : (
            <Link href="/teach-shadow/annotation" className={`${BUTTON} mt-[var(--s4)] inline-flex items-center`}>
              ▶ Go to Clip Annotation
            </Link>
          )}
          </Laid>
        </header>

        {newLook ? null : refused}

        <section {...lay(PANEL, s.sheet, true)} aria-labelledby="switch-labeller">
          <h2 id="switch-labeller" {...lay('t-command', s.name)} style={sized('var(--t-lg)')}>Switch labeller</h2>
          {state.picker.length === 0 ? (
            <p className="t-body mt-[var(--s3)]">
              Nobody in this gym has a labelling PIN yet. Each coach sets their own on Teach Shadow while signed in
              normally.
            </p>
          ) : chosen ? (
            <div className="mt-[var(--s3)]">
              <p className="t-body">{`Enter ${chosen.display_name}'s labelling PIN.`}</p>
              {newLook && failedAt === 'switch' ? refused : null}
              <LabellerPinPad forName={chosen.display_name} busy={busy} onSubmit={(pin) => void handOver(pin)} />
              <button
                type="button"
                className={`${BUTTON} mt-[var(--s3)]`}
                disabled={busy}
                onClick={() => {
                  setChosen(null);
                  setError('');
                }}
              >
                ← Choose someone else
              </button>
            </div>
          ) : (
            <ul {...lay('mt-[var(--s3)] grid gap-[var(--s2)] sm:grid-cols-2', s.names)} data-own={newLook || undefined} aria-label="Labellers">
              {state.picker.map((entry) => (
                <li key={entry.account_id}>
                  <button type="button" className={newLook ? `${BUTTON} ${s.nametape}` : `${BUTTON} w-full`} disabled={busy} onClick={() => setChosen(entry)}>
                    ☰ {entry.display_name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <details className="mt-[var(--s4)]">
            <summary className="t-body min-h-[var(--tap)] cursor-pointer">Forgot your PIN?</summary>
            <p className="t-body mt-[var(--s2)]">
              Sign in with your own account, the way you usually do, on any device. Then set a new PIN on Teach
              Shadow, under Your Labelling PIN.
            </p>
          </details>
        </section>

        <section {...lay(PANEL, s.sheet, true)} aria-labelledby="end-labelling">
          <h2 id="end-labelling" {...lay('t-command', s.name)} style={sized('var(--t-lg)')}>Finish</h2>
          <p className="t-body mt-[var(--s3)]">
            To use the full app, end labelling and sign in with your own account.
          </p>
          <button type="button" className={`${BUTTON} mt-[var(--s3)]`} disabled={busy} onClick={() => void end()}>
            ■ End labelling
          </button>
          {newLook && (failedAt === 'end' || !chosen) ? refused : null}
        </section>
      </div>
    </main>
  );
}

/** Inside the ordinary gate, on a device that is not in labelling mode. */
function NotLabelling() {
  const { newLook, lay, sized } = useBench('labellingTablet');
  return (
    <div {...lay('mx-auto w-full max-w-3xl', `${s.room} ${s.narrow}`)}>
      <Laid on={newLook} className={s.sheet} paper>
        <h1 {...lay('t-command', undefined)} style={sized('var(--t-xl)')}>Labelling mode</h1>
        <p className="t-body mt-[var(--s3)]">
          This device is not in labelling mode. A coach or organization admin starts it from Teach Shadow.
        </p>
        <Link href="/teach-shadow" className={`${BUTTON} mt-[var(--s4)] inline-flex items-center`}>
          ← Teach Shadow
        </Link>
      </Laid>
    </div>
  );
}

export default function LabellingPage() {
  return (
    <LabellingSessionGate
      renderLabelling={(state) => <HandOver state={state} />}
      renderNotLabelling={() => (
        <RoleStandaloneView roleLabel="Coach Workspace" routeLabel="/teach-shadow/labelling" allowedRoles={['coach', 'admin']}>
          <NotLabelling />
        </RoleStandaloneView>
      )}
    />
  );
}
