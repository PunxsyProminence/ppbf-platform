'use client';

import { useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';

import { apiBase } from '@/lib/apiBase';
import { changingSession } from '@/src/lib/sessionChanged';
import { requiresDocumentLoad } from '@/components/cameraDocuments';
import KeyWindow from '@/components/KeyWindow';
import s from '@/components/KeyWindow.module.css';
import { useRoomLook } from '@/components/look/roomLook';
import { clearRoleSession } from '@/components/roleSession';
import { CONTROL_EXIT } from '@/components/sessionBarControls';
import { endThisSessionWithOutcome, SIGN_OUT_WORDS, type SignOutOutcome } from '@/src/lib/signOut';
import { DEFAULT_PIN_LENGTH, PIN_RULE_SUMMARY } from '@/src/server/pilot/pinPolicy';

const PIN_PATTERN = /^\d{6}$/;

/**
 * Where a signed-in account still flagged must_change_pin lands: the page
 * guard, the two client role gates and /login all send it here
 * (/athlete/sign-in is a redirect to /login's PIN form since ATH-15, Jason's
 * Q5 "A"). The page also opens when someone types its address (Overwatch's
 * staging check, 2026-11-22), so its words name no cause: Jason 2026-11-23,
 * Q8 "A: New words" (lane SIGNIN-FIX #2143). The server refuses every other
 * route until this is done (see
 * requirePrincipal), so there is deliberately no way to skip it and no
 * navigation off this page other than completing it or signing out.
 *
 * It is no longer every athlete's first sign-in. A new athlete account and the
 * admin's reset both leave must_change_pin false (activation.ts): the athlete
 * chooses the PIN at /activate, so nobody else knows it. Only an account row
 * that already carries the flag reaches this page. So its eyebrow, "First
 * sign-in", is gone (lane AS-8, scrub ATH-17, Q15 A on #2020).
 *
 * SIGNING OUT HAS TO BE ON THIS PAGE. The session bar (GlobalRoleHeader)
 * carries the app's Logout everywhere else, but it draws its signed-in
 * controls from the role-session cache, and a session that still owes a PIN
 * change is never written to that cache (roleSession.ts: must_change_pin
 * resolves to pin_change_required, not ok). So here the bar is the signed-out
 * mark alone, and until this control existed the only way off a shared gym
 * tablet was to choose a PIN or walk away signed in. The control below is the
 * bar's own: same label, same classes, same signOut sequence
 * (GlobalRoleHeader.tsx), against POST /api/pilot/auth/logout, whose session
 * reader admits a session owing a PIN change (http.ts, the sign-out reader).
 */
export default function ChangePinPage() {
  const router = useRouter();
  const pathname = usePathname();
  // The new look only puts the same parts in the key window's booth: every word, field and request below is both looks'.
  const rebuilt = useRoomLook('firstTimeIn') === 'new';
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  /* The Logout below: pending while its request is out, then what came back
     when it did not end the session (SIGNOUT-2). */
  const [signOutState, setSignOutState] = useState<'idle' | 'pending' | Exclude<SignOutOutcome, 'done'>>('idle');

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');

    if (!PIN_PATTERN.test(newPin)) {
      setError('Your new PIN must be exactly 6 digits.');
      return;
    }
    if (newPin !== confirmPin) {
      setError('The two new PINs do not match.');
      return;
    }
    if (newPin === currentPin) {
      setError('Your new PIN must be different from the one you were given.');
      return;
    }

    setBusy(true);
    try {
      const response = await changingSession(fetch(`${apiBase()}/api/pilot/auth/change-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ current_pin: currentPin, new_pin: newPin }),
      }));
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };

      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || 'Could not change your PIN');
      }

      // The server revoked every session for this account, including this
      // one, so there is nothing to navigate to while signed in.
      setDone(true);
      setTimeout(() => router.push('/login'), 1800);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Could not change your PIN');
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    // The session bar's signOut (GlobalRoleHeader.tsx): it waits for the
    // answer through endThisSessionWithOutcome (src/lib/signOut.ts), whose
    // request carries credentials (the cross-origin cookie there is to revoke)
    // and keepalive (it outlives a page left while it is out). Only a done
    // sign-out (OK or 401) clears the cache and leaves; a refusal or no answer
    // stays here and says so, and Logout can be pressed again (SIGNOUT-2).
    // The PIN-change flow above posts no logout: the change-pin route ends
    // every session itself, so it is unchanged.
    if (signOutState === 'pending') return;
    setSignOutState('pending');
    const outcome = await endThisSessionWithOutcome();
    if (outcome !== 'done') {
      setSignOutState(outcome);
      return;
    }
    setSignOutState('idle');
    clearRoleSession();
    if (requiresDocumentLoad(pathname, '/login')) window.location.replace('/login');
    else router.replace('/login');
  }

  if (done) {
    const updated = (
      <>
        {/* Law 3: the confirmation carries its glyph and uppercase label. */}
        <span className="badge badge--cleared">
          <i>✓</i>PIN updated
        </span>
        <h1 className="t-command mt-[var(--s4)]" style={{ fontSize: 'var(--t-xl)' }}>
          PIN updated
        </h1>
        <p className="t-body mt-[var(--s4)]">
          Sign in again with your new PIN. Taking you to the sign-in page...
        </p>
      </>
    );
    if (rebuilt) {
      return (
        <main className={s.page}>
          <div className={s.booth}>
            <KeyWindow cuts="all" tagged />
            <div className={s.tag} data-paper>{updated}</div>
          </div>
        </main>
      );
    }
    return (
      /* Ink ground (Law 6): change-pin is part of the sign-in chassis, same
         ground as /login's map row. Paper carries the message inside it. */
      <main className="grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
        <div className="mat-leather w-full max-w-md rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s6)] text-center">
          {updated}
        </div>
      </main>
    );
  }

  return (
    <main className={rebuilt ? s.page : 'grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s4)] py-[var(--s6)] text-[color:var(--bone-200)]'}>
      <div className={rebuilt ? undefined : 'w-full max-w-md'}>
        <div className={rebuilt ? undefined : 'frame'}>
          {!rebuilt && (
            <>
              <span className="rivet rivet--tl" />
              <span className="rivet rivet--tr" />
              <span className="rivet rivet--bl" />
              <span className="rivet rivet--br" />
            </>
          )}
          {/* Leather rather than paper inside the frame: the ink-tuned .t-label
              and .input read correctly against it, while .mat-paper
              only gets its type restated under .on-canvas — a ground this
              staff-side page must not take (Law 6). */}
          <div className={rebuilt ? s.booth : 'frame-in mat-leather'} style={rebuilt ? undefined : { padding: 'var(--s6)' }}>
            <header className={rebuilt ? s.sign : undefined}>
              <h1 className="t-command" style={{ fontSize: 'var(--t-xl)' }}>
                Choose your PIN
              </h1>
              <p className="t-body mt-[var(--s3)]">
                Choose a new PIN before you go any further. Nobody at the gym can see what you choose.
              </p>
            </header>

            {rebuilt && <KeyWindow cuts={newPin.length} old />}

            <form
              onSubmit={submit}
              className={rebuilt ? s.slip : 'mt-[var(--s5)] space-y-[var(--s5)]'}
              data-paper={rebuilt || undefined}
            >
              {error && (
                /* Law 3: glyph + uppercase label carry the refusal, so it
                   survives greyscale. Not a medical stop, so the restricted
                   rung (OW25-48 A). The page is a kiosk surface, and the
                   refusal must not be its smallest text: the alert sizes come
                   from the unlayered design sheet, so they are lifted inline. */
                <div id="change-pin-error" role="alert" className="alert alert--warning alert--tight">
                  <span className="alert-icon" aria-hidden="true">▲</span>
                  <div className="alert-body">
                    <p className="alert-title" style={{ fontSize: 'var(--t-md)' }}>PIN refused</p>
                    <p className="alert-msg" style={{ fontSize: 'var(--t-md)' }}>{error}</p>
                  </div>
                </div>
              )}

              <div className="field">
                <label htmlFor="current-pin" className="t-label">
                  Your current PIN
                </label>
                {/* Law 5: an athlete does this on a shared tablet with wrapped
                    hands, so every PIN well clears --tap via the kiosk input. */}
                <input
                  id="current-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="current-password"
                  required
                  value={currentPin}
                  maxLength={DEFAULT_PIN_LENGTH}
                  onChange={(event) => setCurrentPin(event.target.value.replace(/\D/g, '').slice(0, DEFAULT_PIN_LENGTH))}
                  className="input input--kiosk font-[family-name:var(--font-mono)] tracking-[0.3em]"
                  aria-invalid={error !== ''}
                  aria-describedby={error ? 'change-pin-error' : undefined}
                />
              </div>

              <div className="field">
                <label htmlFor="new-pin" className="t-label">
                  Your new PIN
                </label>
                <p className="t-muted mb-[var(--s3)]">{PIN_RULE_SUMMARY}</p>
                <input
                  id="new-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  required
                  value={newPin}
                  maxLength={DEFAULT_PIN_LENGTH}
                  onChange={(event) => setNewPin(event.target.value.replace(/\D/g, '').slice(0, DEFAULT_PIN_LENGTH))}
                  className="input input--kiosk font-[family-name:var(--font-mono)] tracking-[0.3em]"
                  aria-invalid={error !== ''}
                  aria-describedby={error ? 'change-pin-error' : undefined}
                />
              </div>

              <div className="field">
                <label htmlFor="confirm-pin" className="t-label">
                  Type your new PIN again
                </label>
                <input
                  id="confirm-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  required
                  value={confirmPin}
                  maxLength={DEFAULT_PIN_LENGTH}
                  onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, '').slice(0, DEFAULT_PIN_LENGTH))}
                  className="input input--kiosk font-[family-name:var(--font-mono)] tracking-[0.3em]"
                  aria-invalid={error !== ''}
                  aria-describedby={error ? 'change-pin-error' : undefined}
                />
              </div>

              <button
                type="submit"
                disabled={busy || !currentPin || !newPin || !confirmPin}
                className="btn btn--kiosk disabled:cursor-not-allowed disabled:opacity-60 disabled:grayscale"
              >
                {busy ? 'Saving…' : 'Save My PIN'}
              </button>
            </form>

            {/* Outside the form so it can never be the form's submit, and
                after it so Save My PIN stays the first control in tab order:
                the person who should be here is the one choosing a PIN; the
                one who should not is the next athlete at the tablet. */}
            <div className={rebuilt ? s.out : 'mt-[var(--s5)] flex flex-col items-end gap-[var(--s3)]'}>
              <button
                type="button"
                onClick={() => void signOut()}
                disabled={signOutState === 'pending'}
                className={CONTROL_EXIT}
              >
                Logout
              </button>
              {/* The session bar's line (GlobalRoleHeader.tsx): bone at the
                  kiosk minimum with the ▲ mark, so colour is not the only
                  channel; no .t-body, whose 14px rule would outrank it. */}
              {signOutState === 'refused' || signOutState === 'unanswered' ? (
                <p role="alert" className="text-[length:var(--t-md)] leading-[1.4] text-[color:var(--bone-100)]">
                  <span aria-hidden="true">▲ </span>
                  <span>{SIGN_OUT_WORDS[signOutState]}</span>
                </p>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
