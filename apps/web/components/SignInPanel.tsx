'use client';

import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import AnnouncementBanner from '@/components/AnnouncementBanner';
import { useRoomLook } from '@/components/look/roomLook';
import RefusalStamp, { type RefusalStampKind } from '@/components/RefusalStamp';
import SignInRoom from '@/components/SignInRoom';
import WorkAxis from '@/components/WorkAxis';
import { apiBase } from '@/lib/apiBase';
import {
  clearRoleSession,
  persistAuthoritativeRoleSession,
  loadAuthoritativeRoleSession,
} from '@/components/roleSession';
import { createMicrosoftSignInHandler } from '@/src/client/loginPageHelpers';
import { DEFAULT_PIN_LENGTH } from '@/src/server/pilot/pinPolicy';
import { markSessionBoundary } from '@/src/lib/gymTabletMark';
import { changingSession } from '@/src/lib/sessionChanged';
import { endThisSessionWithOutcome, SIGN_OUT_WORDS, signOutsAnswered, type SignOutOutcome } from '@/src/lib/signOut';

/**
 * RefusalStamp's `detail` is appended after the stamp's standard sentence,
 * so a caller-supplied clause that already ends in a period would double up
 * ("...approved — Invalid account ID or PIN. Please try again or contact
 * an admin.."). Trimming one trailing period keeps every existing error
 * string's exact wording while letting it sit naturally inside the stamp's
 * own sentence.
 */
function trimTrailingPeriod(message: string): string {
  return message.endsWith('.') ? message.slice(0, -1) : message;
}

/** What the PIN box can hold, typed or pressed on the pad of keys: digits, and no more than a PIN has. */
const asPin = (text: string) => text.replace(/\D/g, '').slice(0, DEFAULT_PIN_LENGTH);

/**
 * SIGNOUT-3: once a sign-in may have made a session in this browser, the
 * address no longer says ?logout=true / ?reset=true. That address signs out
 * whoever is signed in each time it loads (the effect below), so a reload or
 * Back after the sign-in would end the NEW session. Until then it stays, so a
 * reload still retries a sign-out that was refused or not answered. Next.js
 * takes the native replaceState into its router (its linking-and-navigating
 * guide, "Native History API").
 */
function dropSignOutFromAddress(): void {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  let changed = false;
  for (const key of ['logout', 'reset']) {
    if (params.get(key) === 'true') {
      params.delete(key);
      changed = true;
    }
  }
  if (!changed) return;
  const query = params.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
}

/**
 * The rule between two ways in. Purely a separator, so the word is hidden
 * from the accessibility tree -- each method already carries its own heading,
 * and a screen reader announcing "OR" between two named sections would be
 * reading the furniture.
 */
function MethodRule() {
  return (
    <div className="my-[var(--s6)] flex items-center gap-[var(--s4)]" aria-hidden="true">
      <span className="h-px flex-1 bg-[rgba(0,0,0,0.16)]" />
      <span className="t-label">Or</span>
      <span className="h-px flex-1 bg-[rgba(0,0,0,0.16)]" />
    </div>
  );
}

/**
 * Every refusal this panel can be redirected here with (`?error=`), and the
 * stamp that tells the truth about each one. The kind and the sentence sit in
 * one table because they answer the same question: two switches over the same
 * query parameter is how a mark and its copy drift apart.
 *
 * Not one of them is red, and that is the whole point. The owner's locked art
 * policy of 2026-08-19 for the refusal-stamp family (RefusalStamp's header
 * carries it) keeps the red / --locked stamp for MEDICALLY_NOT_ALLOWED alone.
 * (That is the stamp family's own rule; red elsewhere is not reserved,
 * OD-2026-09-29-001.) A sign-in refusal is never
 * medical, so it renders brass/bone like every other non-medical "no".
 *
 * The sentences are unchanged from the copy this table replaced. Each is
 * passed as the stamp's `detail`, which is appended to the stamp's own
 * standard sentence rather than replacing it.
 */
const AUTH_ERROR_REFUSALS: Readonly<
  Record<string, { readonly kind: Exclude<RefusalStampKind, 'training_hold'>; readonly message: string }>
> = {
  // Nothing is wrong with the credential and nothing the user can type fixes
  // it: an org admin has to invite or reactivate the account first.
  'not-invited': {
    kind: 'get_permission',
    message: 'This Microsoft account is not invited or not active.',
  },
  // The half-finished sign-in no longer exists to complete -- its state or its
  // cookie is gone. SIGNED_OUT is literally that, and the way out is to start
  // again rather than to ask anyone for anything.
  'auth-state-expired': {
    kind: 'signed_out',
    message:
      'Your sign-in session expired or the browser blocked the login cookies. Please try again.',
  },
  // The credential was accepted; the account still has nowhere to land until
  // someone else finishes setting it up.
  'auth-forbidden': {
    kind: 'get_permission',
    message:
      'This account signed in, but its role has no workspace yet. Ask your organization admin to finish setting it up.',
  },
  // RoleSessionGate emits these two; without a case they fell through to the
  // Microsoft message even when the user had signed in with a PIN. Both are a
  // WRONG DOOR rather than a hard no -- the person is real and may well be
  // allowed in, just not through the door they used or into that room.
  privileged_auth_required: {
    kind: 'wrong_door',
    // Jason 2026-11-23, Q6 "A: Say where" (lane SIGNIN-FIX #2143): Microsoft
    // is the last way on the page (Q2 "C: Parents first"), so the line says so.
    message: 'That area requires a Microsoft sign-in. Please use Continue With Microsoft, the last way below.',
  },
  unsupported_role: {
    kind: 'wrong_door',
    message: 'Your account role cannot open that area.',
  },
};

/**
 * Anything else that arrives in `?error=`. The panel knows only that the
 * sign-in did not complete, so CANNOT BE DONE is the honest mark: it names no
 * cause, blames no credential, and promises no one who could unblock it.
 */
const UNKNOWN_AUTH_ERROR_REFUSAL: {
  readonly kind: Exclude<RefusalStampKind, 'training_hold'>;
  readonly message: string;
} = {
  kind: 'cannot_be_done',
  // Q6 "A: Say where", as above.
  message: 'Microsoft sign-in failed. Please try again with Continue With Microsoft, the last way below.',
};

/**
 * What the Email Link door says when the request did not get a 202: the
 * sentence the password door and the link page already use for the gym not
 * answering. The browser knows only that no "accepted" came back: a 500 means
 * nothing was sent, but a dropped connection or a gateway's 502 can arrive
 * after the server already sent the link, so a flat "not sent" would
 * sometimes be false. This sentence claims nothing about sending, and above
 * all it is not "on its way". One string for the fetch failing and for every
 * non-accepted status, because to the person at the form those are the same
 * event.
 */
const MAGIC_LINK_NOT_SENT = 'Could not reach the gym right now. Try again in a moment.';

/**
 * THE BELL -- the platform's one sign-in flow, in one place.
 *
 * Extracted from what used to be login/page.tsx's whole body so the popover
 * on /public and the standalone /login route run the exact same auth logic
 * rather than a copy of it -- two auth implementations drifting apart is a
 * security bug waiting to happen, not a styling risk.
 *
 * `embedded` controls only the two things that differ by context: the close
 * affordance (a link back to /public standalone, an actual close button in
 * the popover) and nothing about the auth flow itself.
 */
export default function SignInPanel({
  embedded = false,
  onClose,
}: {
  embedded?: boolean;
  onClose?: () => void;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // The new look is the page's. The popover, where it is used, keeps the old drawing.
  const rebuilt = useRoomLook('signIn') === 'new' && !embedded;
  // THERE IS NO LONGER A SELECTED METHOD, and that is the point of the
  // approved layout (AF-01, AF-M02): all three doors stand open on the page at
  // once. The picker this replaces had to choose a default, and every choice
  // was wrong for somebody -- it opened on PIN, so every coach, parent and
  // staff member met a form that could not authenticate them (PIN sign-in
  // admits only athletes: credentialPolicy says so and loginWithAccountIdAndPin
  // enforces it), and the refusal blamed their credential instead of the door.
  // Defaulting to Microsoft moved the same problem onto athletes. Showing all
  // three removes the problem rather than relocating it.
  const [loginAccountId, setLoginAccountId] = useState('');
  const [loginPin, setLoginPin] = useState('');
  const [magicLinkEmail, setMagicLinkEmail] = useState('');
  const [magicLinkBusy, setMagicLinkBusy] = useState(false);
  const [magicLinkSent, setMagicLinkSent] = useState(false);
  const [magicLinkError, setMagicLinkError] = useState('');
  // Tracks only whether the current magicLinkError came from an HTTP 429.
  // Every other magic-link failure (bad address, unreachable server, and so
  // on) is a genuine refusal, not a WAIT state -- see loginRateLimited below,
  // the same distinction applies here.
  const [magicLinkRateLimited, setMagicLinkRateLimited] = useState(false);
  // A parent's password, typed under the same email box. Never trimmed: a
  // space at either end is part of the password (the server does not trim).
  const [emailPassword, setEmailPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  // A 429 is a WAIT state, not a refusal: the refusal-stamp family's locked
  // art policy keeps its red/--locked stamp for medical/safety only, and a
  // rate limit is neither. Every other loginError (wrong PIN length, invalid credentials,
  // timeout, network failure, ...) is a genuine non-medical refusal. This
  // flag is the only thing that tells the render below which of the two
  // RefusalStamp kinds applies -- it is reset at the top of every fresh
  // attempt and set true only in the 429 branch.
  const [loginRateLimited, setLoginRateLimited] = useState(false);
  // A PIN typed on a shared gym tablet with cold hands is worth being able to
  // check before submitting -- the alternative is the rate limiter. Off by
  // default: this is a reveal an athlete asks for, never the resting state.
  const [showPin, setShowPin] = useState(false);
  // What /login?logout=true got back when it did not end the session (SIGNOUT-2).
  const [signOutProblem, setSignOutProblem] = useState<Exclude<SignOutOutcome, 'done'> | null>(null);
  // That sign-out's outcome, for the doors below to wait on (SIGNOUT-3).
  const signOutSent = useRef<Promise<SignOutOutcome> | null>(null);
  // The Microsoft door and the activate link are waiting to leave (SIGNOUT-3).
  const leaving = useRef(false);
  // A door whose wait ends after the person has left this page does nothing
  // (SIGNOUT-3): the wait has no clock, so that can be minutes later.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const authErrorParam = searchParams.get('error');
  const authErrorRefusal = authErrorParam
    ? AUTH_ERROR_REFUSALS[authErrorParam] ?? UNKNOWN_AUTH_ERROR_REFUSAL
    : null;

  useEffect(() => {
    const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
    const shouldLogout = params.get('logout') === 'true' || params.get('reset') === 'true';

    if (shouldLogout) {
      /* Waits for the answer through endThisSessionWithOutcome
         (src/lib/signOut.ts; its request carries credentials and keepalive),
         as the session bar's Logout does. This used to fire the request and
         show the form as if this browser were signed out whatever came back.
         The cache is still cleared first, as before: this page is where the
         next person signs in, and a kept cache would put the last person's
         bar over the next sign-in (review of #2582). Only the words are new:
         a refusal or no answer is said on the panel; done says nothing.
         An answer that lands after the panel has gone has nothing left to
         change (SIGNOUT-2). */
      clearRoleSession();
      let current = true;
      signOutSent.current = endThisSessionWithOutcome();
      void signOutSent.current.then((outcome) => {
        if (current && outcome !== 'done') setSignOutProblem(outcome);
      });
      return () => {
        current = false;
      };
    }

    const controller = new AbortController();

    void (async () => {
      try {
        const resolution = await loadAuthoritativeRoleSession(
          `${apiBase()}/api/pilot/auth/session`,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) {
          return;
        }

        if (!resolution.ok) {
          if (resolution.reason === 'pin_change_required') {
            router.replace('/change-pin');
            return;
          }
          if (resolution.reason !== 'server_error') {
            clearRoleSession();
          }
          // Nobody is signed in on this device, the server says: every sign-in
          // starts here, so a gym tablet's idle clock starts fresh (lane U1,
          // AS2-b). Not on the line above's other refusals: those may be a
          // live session.
          if (resolution.signedOut) markSessionBoundary();
          return;
        }

        persistAuthoritativeRoleSession(resolution.session);
        router.replace(resolution.destination);
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
          return;
        }
      }
    })();

    return () => controller.abort();
  }, [router]);

  /* SIGNOUT-3: every way to sign in from this panel waits here first. A
     sign-out this page sent (/login?logout=true above) clears the session
     cookie whenever its answer arrives; a sign-in sent before that answer
     would have its fresh cookie wiped by it. So the sign-in goes only after
     every sign-out has answered (src/lib/signOut.ts, signOutsAnswered; no
     clock of its own, Q1 A). The PIN, password and link doors show their
     busy state meanwhile. A refusal that lands during the wait stays on the
     panel: the last person is still signed in here, and nobody saw it yet.
     Says whether this page's own sign-out ended the session (true when it
     sent none): only then may a door that does not itself put a session in
     this browser drop ?logout=true from the address. With the last person
     still signed in, a reload of plain /login would open their page. */
  async function waitForSignOut(): Promise<boolean> {
    await signOutsAnswered();
    return (await (signOutSent.current ?? Promise.resolve<SignOutOutcome>('done'))) === 'done';
  }

  async function requestMagicLink() {
    const email = magicLinkEmail.trim();
    // The sign-out line was about the last session; a new attempt is not it.
    setSignOutProblem(null);
    setMagicLinkError('');
    setMagicLinkRateLimited(false);
    // A notice from an earlier request must not survive a later one that
    // fails: the words on the page describe THIS request.
    setMagicLinkSent(false);

    if (!email) {
      setMagicLinkError('Enter your email address.');
      return;
    }

    setMagicLinkBusy(true);
    try {
      const lastSignedOut = await waitForSignOut();
      if (!mounted.current) return;
      const response = await fetch(`${apiBase()}/api/pilot/auth/magic-link/request`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });

      if (response.status === 429) {
        setMagicLinkRateLimited(true);
        setMagicLinkError('Too many requests. Wait a few minutes and try again.');
        return;
      }
      if (response.status === 400) {
        setMagicLinkError('That does not look like an email address.');
        return;
      }

      // Only the answer the route defines as "accepted" reads as sent. The
      // server answers 202 whether or not the address has an account, and the
      // confirmation below says the same thing either way -- reporting a
      // distinction the server refused to make would put the enumeration leak
      // back in the client. Anything else (a 500 from a rate-limit store that
      // could not be reached, a 503, a proxy's page) is the gym not answering,
      // and this used to show it as "on its way" -- a link that may never have
      // existed. Those answers are the same for every address, so naming them
      // reveals nothing the route does not.
      if (response.status !== 202) {
        setMagicLinkError(MAGIC_LINK_NOT_SENT);
        return;
      }

      // The link may be opened in another tab and sign in there; a reload
      // here must not sign that session out (SIGNOUT-3), unless the last
      // person is still signed in (waitForSignOut).
      if (lastSignedOut) dropSignOutFromAddress();
      setMagicLinkSent(true);
    } catch {
      setMagicLinkError(MAGIC_LINK_NOT_SENT);
    } finally {
      setMagicLinkBusy(false);
    }
  }

  async function loginWithPassword() {
    const email = magicLinkEmail.trim();
    // The sign-out line was about the last session; a new attempt is not it.
    setSignOutProblem(null);
    setMagicLinkError('');
    setMagicLinkRateLimited(false);
    setMagicLinkSent(false);

    if (!email || !emailPassword) {
      setMagicLinkError('Enter your email address and your password.');
      return;
    }

    setPasswordBusy(true);
    // Before the ten seconds start, so the wait does not use them up. The
    // wait itself has no clock (SIGNOUT-3 Q1 A): the link button stays off
    // until the sign-out answers or the browser gives up on it.
    await waitForSignOut();
    if (!mounted.current) return;
    // The PIN door's ten seconds. While this request is out, the link button
    // is off too, so a request that never answers must not hold it shut.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await changingSession(fetch(`${apiBase()}/api/pilot/auth/password/login`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: emailPassword }),
        signal: controller.signal,
      }));

      if (response.status === 429) {
        setMagicLinkRateLimited(true);
        setMagicLinkError('Too many attempts. Wait a few minutes and try again.');
        return;
      }

      // One sentence for every refusal. The server answers the same 401 for a
      // wrong password, an address with no account, an account with no
      // password and an account that may not use one; saying more here would
      // put back the distinction it refuses to make.
      if (response.status === 401) {
        setMagicLinkError('Email or password not recognised. Try again, or use Email Me A Link Instead.');
        return;
      }

      // Anything else that is not a yes is the server failing, not the
      // password: telling a parent who typed it correctly that it was not
      // recognised sends them to retry into the attempt limit.
      if (!response.ok) {
        setMagicLinkError('Could not reach the gym right now. Try again in a moment.');
        return;
      }

      // A session now exists in this browser (SIGNOUT-3).
      dropSignOutFromAddress();

      // The same ten seconds cover this request too: it carries the signal,
      // so a session check that never answers ends in the catch below and
      // the buttons come back.
      const resolution = await loadAuthoritativeRoleSession(
        `${apiBase()}/api/pilot/auth/session`,
        { signal: controller.signal },
      );
      if (!resolution.ok) {
        if (resolution.reason === 'pin_change_required') {
          router.replace('/change-pin');
          return;
        }
        if (resolution.reason !== 'server_error') {
          clearRoleSession();
        }
        setMagicLinkError('The server session could not be verified. Please sign in again.');
        return;
      }

      // A fresh sign-in: a fresh gym tablet idle clock, and older tabs leave (lane U1, AS2-b).
      markSessionBoundary();
      persistAuthoritativeRoleSession(resolution.session);
      router.replace(resolution.destination);
    } catch {
      setMagicLinkError('Could not reach the gym right now. Try again in a moment.');
    } finally {
      clearTimeout(timeout);
      setPasswordBusy(false);
    }
  }

  async function loginWithPin() {
    const acctId = loginAccountId.trim();
    // The sign-out line was about the last session; a new attempt is not it.
    setSignOutProblem(null);
    const pinCode = loginPin.trim();
    setLoginRateLimited(false);

    if (!acctId || !pinCode) {
      setLoginError('Account ID and PIN are required.');
      return;
    }

    // Caught here so a wrong-length PIN is named as a wrong length. The server
    // answers every failure with the same "Invalid account ID or PIN", and this
    // label used to read "4+ digits" -- so someone who followed it and entered
    // four was told their PIN was wrong, retried the same four, and hit the
    // rate limiter. The policy is exactly DEFAULT_PIN_LENGTH digits.
    if (!new RegExp(`^\\d{${DEFAULT_PIN_LENGTH}}$`).test(pinCode)) {
      setLoginError(`Your PIN is exactly ${DEFAULT_PIN_LENGTH} digits.`);
      return;
    }

    setLoginBusy(true);
    setLoginError('');

    try {
      // Before the ten seconds start, so the wait does not use them up.
      await waitForSignOut();
      if (!mounted.current) return;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);

      const response = await changingSession(fetch(`${apiBase()}/api/pilot/auth/login`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          account_id: acctId,
          pin: pinCode,
        }),
        signal: controller.signal,
      }));

      clearTimeout(timeout);

      const result = (await response.json().catch(() => ({ error: 'Login failed' }))) as {
        error?: string;
        role?: string;
        has_master_shadow_access?: boolean;
      };

      if (response.status === 429) {
        setLoginRateLimited(true);
        setLoginError('Too many login attempts. Please wait a few minutes before trying again.');
        return;
      }

      if (!response.ok || !result.role) {
        setLoginError(result.error || 'Invalid account ID or PIN. Please try again or contact an admin.');
        return;
      }

      // A session now exists in this browser (SIGNOUT-3).
      dropSignOutFromAddress();

      const resolution = await loadAuthoritativeRoleSession(`${apiBase()}/api/pilot/auth/session`);
      if (!resolution.ok) {
        if (resolution.reason === 'pin_change_required') {
          router.replace('/change-pin');
          return;
        }
        if (resolution.reason !== 'server_error') {
          clearRoleSession();
        }
        setLoginError('The server session could not be verified. Please sign in again.');
        return;
      }

      // A fresh sign-in: a fresh gym tablet idle clock, and older tabs leave (lane U1, AS2-b).
      markSessionBoundary();
      persistAuthoritativeRoleSession(resolution.session);
      router.replace(resolution.destination);
    } catch (error) {
      if (error instanceof Error) {
        if (error.name === 'AbortError') {
          setLoginError('Login request timed out. Check your internet connection and try again.');
        } else {
          setLoginError('Network error. Check your connection and try again.');
        }
      } else {
        setLoginError('An unexpected error occurred. Please try again.');
      }
    } finally {
      setLoginBusy(false);
    }
  }

  const startMicrosoftSignIn = createMicrosoftSignInHandler(apiBase());
  // The Microsoft door leaves the page; it waits first, and Back must not
  // return to an address that signs out the new session (SIGNOUT-3). A
  // second press while it waits does nothing more.
  async function microsoftSignIn() {
    if (leaving.current) return;
    leaving.current = true;
    try {
      const lastSignedOut = await waitForSignOut();
      if (!mounted.current) return;
      if (lastSignedOut) dropSignOutFromAddress();
      startMicrosoftSignIn();
    } finally {
      leaving.current = false;
    }
  }

  // Activation signs in on /activate, reached without a full load: the same
  // wait and the same address rule (SIGNOUT-3 Q3 A). A click that opens a new
  // tab or window is left to the browser (another tab is not covered, Q2 A).
  async function openActivate(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (leaving.current) return;
    leaving.current = true;
    try {
      const lastSignedOut = await waitForSignOut();
      if (!mounted.current) return;
      if (lastSignedOut) dropSignOutFromAddress();
      router.push('/activate');
    } finally {
      leaving.current = false;
    }
  }

  /* EVERY PART OF THE PAGE IS DRAWN ONCE, here, for both looks: the same words,
     fields, buttons and refusals. The two only put them in different places. */
  const topRail = (
    <div className="flex flex-wrap items-start justify-between gap-[var(--s4)]">
      <div className="t-eyebrow">Member Access</div>
      {embedded ? (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close sign in"
          className="btn btn--ghost"
        >
          Close
        </button>
      ) : (
        <Link href="/" className="btn btn--ghost">
          Public Page
        </Link>
      )}
    </div>
  );
  const masthead = (
    <header className="mb-[var(--s6)] mt-[var(--s5)] text-center">
      {/* The bell itself. Decorative: it is the room's mark (The Bell),
          and the heading directly below says what the page is for.
          Announcing a bell to a screen reader would be noise. Drawn rather
          than set in an emoji or an icon font: neither is a system glyph
          and neither holds its shape at this size. */}
      <svg
        aria-hidden="true"
        viewBox="0 0 48 48"
        className="mx-auto block h-[42px] w-[42px]"
        fill="none"
        stroke="var(--brass-800)"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M24 7c-6.6 0-12 5.4-12 12v8l-3.5 6h31L36 27v-8c0-6.6-5.4-12-12-12Z" />
        <path d="M24 4v3" />
        <path d="M20 37a4 4 0 0 0 8 0" />
      </svg>
      <h1 className="t-painted mt-[var(--s4)]" style={{ fontSize: 'var(--t-2xl)' }}>
        Sign In
      </h1>
      {/* THE HEADING AND THE ORDER ARE JASON'S (app scrub FAM-15, lane
          SIGNIN-FIX #2143): Q3 "A: Sign In" -- the page says what it is
          for, and The Bell stays the room's name everywhere else; Q2 "C:
          Parents first" -- Email Link, then Account ID & PIN, then
          Microsoft. The lead line tells a parent which block is theirs, in
          body type rather than the small muted line. */}
      <p className="t-body mt-[var(--s3)]">
        Sign in to continue. Parents: Email Link, the first way below, is
        yours.
      </p>
      <p className="t-muted mx-auto mt-[var(--s3)] max-w-[52ch]" style={{ fontSize: 'var(--t-sm)' }}>
        Once you are signed in, you will land on the right dashboard for
        your role.
      </p>
    </header>
  );
  const refusedHere = (
    <>
      {/* Sign-in failures arrive as a full-page redirect, which resets the
          tab to PIN. While this banner lived inside the Microsoft panel a
          rejected user saw an empty PIN form and no reason at all. */}
      {/* Brass/bone, never red -- the same treatment the PIN and magic-link
          refusals below already use, and for the same reason. The comment
          that stood here defended the red on Law 3 grounds: the glyph and
          the uppercase label carry the state too, so the colour was never
          the only channel. That reasoning is sound and it is not the rule
          that governs. The locked art policy of 2026-08-19 is NARROWER than
          Law 3 -- red/--locked belongs to medically_not_allowed alone, so
          that an unscoped coach and a same-day medical hold never wear the
          same colour of "no" -- and the narrower rule wins. A sign-in
          refusal is not medical.

          role="alert" stays on this wrapper. RefusalStamp gives its six
          non-medical kinds role="status" (its header explains why), which is
          that component's decision to make rather than this caller's; but a
          refusal the user was redirected here to read is the reason they are
          looking at the page at all, so the wrapper keeps the assertive
          role this panel has always announced with. */}
      {/* The session bar's two sentences (src/lib/signOut.ts), with its ▲
          so colour is not the only channel; .t-body is this paper's ink. */}
      {signOutProblem && (
        <p className="t-body mb-[var(--s5)]" role="alert">
          <span aria-hidden="true">▲ </span>
          <span>{SIGN_OUT_WORDS[signOutProblem]}</span>
        </p>
      )}

      {authErrorRefusal && (
        <div className="mb-[var(--s5)]" role="alert">
          <RefusalStamp
            kind={authErrorRefusal.kind}
            detail={trimTrailingPeriod(authErrorRefusal.message)}
          />
        </div>
      )}
    </>
  );
  const emailForm = (
    <form
      aria-labelledby="signin-magic-link-heading"
      // Two buttons and neither is the form's default, so Enter is
      // answered by the box it was pressed in: in the email box it asks
      // for the link, exactly as it did before the password box existed
      // (whatever a browser may have filled into the other box); in the
      // password box it signs in.
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
        e.preventDefault();
        if (passwordBusy || magicLinkBusy) return;
        void (e.target.id === 'magic-link-password' ? loginWithPassword() : requestMagicLink());
      }}
      // A submit that arrives without that key (a password manager, an
      // on-screen keyboard that names its Go key something else) has no
      // box to go by, so it goes by whether a password is there.
      onSubmit={(e) => {
        e.preventDefault();
        if (passwordBusy || magicLinkBusy) return;
        void (emailPassword ? loginWithPassword() : requestMagicLink());
      }}
      className="grid gap-[var(--s5)]"
    >
      <div>
        <h2 id="signin-magic-link-heading" className="t-command" style={{ fontSize: 'var(--t-lg)' }}>
          Email Link
        </h2>
        <p className="t-body mt-[var(--s3)]">
          For parents, and for coaches, staff and volunteers. Enter your
          email and we will send a link that signs you in. Parents who have
          made a password can type it instead.
        </p>
      </div>
      <div className="field">
        <label className="t-label" htmlFor="magic-link-email">
          Email Address
        </label>
        <input
          id="magic-link-email"
          type="email"
          value={magicLinkEmail}
          onChange={(event) => setMagicLinkEmail(event.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
          className="input input--kiosk"
        />
      </div>
      <div className="field">
        <label className="t-label" htmlFor="magic-link-password">
          Password (If You Made One)
        </label>
        <input
          id="magic-link-password"
          type="password"
          value={emailPassword}
          onChange={(event) => setEmailPassword(event.target.value)}
          autoComplete="current-password"
          className="input input--kiosk"
        />
      </div>
      {/* Deliberately the same message whether the address has an
          account or not. The server answers identically for both --
          saying "sent!" for one and "not found" for the other would
          make this form a way to ask which families attend the gym. */}
      {magicLinkSent && (
        <div className="rounded-[var(--r-md)] border-2 border-[color:var(--proven)] p-[var(--s4)]" role="status">
          <p className="t-body">
            If that address has an account, a sign-in link is on its way. It
            works once and expires in 15 minutes.
          </p>
        </div>
      )}
      {/* A 429 here is a WAIT state (kind="wait"), never a refusal --
          the refusal-stamp family keeps its red/--locked stamp for
          medically_not_allowed alone.
          Every other magic-link failure is a genuine, non-medical
          refusal (kind="cannot_be_done"): brass/bone, same as PIN
          login's own error treatment below, never the clinic-red
          these used to share. */}
      {magicLinkError && (
        <RefusalStamp
          kind={magicLinkRateLimited ? 'wait' : 'cannot_be_done'}
          detail={magicLinkRateLimited ? 'a few minutes' : trimTrailingPeriod(magicLinkError)}
        />
      )}
      {/* The visible words are the owner's (OD-2026-10-01-002 section 3
          item 4). The accessible name of the first says which Sign In it
          is: the PIN form below has a button with the same two words. */}
      <button
        type="button"
        onClick={() => void loginWithPassword()}
        disabled={passwordBusy || magicLinkBusy || !magicLinkEmail.trim() || !emailPassword}
        aria-label={passwordBusy ? 'Signing In…' : 'Sign In With Password'}
        className="btn btn--kiosk disabled:cursor-not-allowed disabled:opacity-60 disabled:grayscale"
      >
        {passwordBusy ? 'Signing In…' : 'Sign In'}
      </button>
      <button
        type="button"
        onClick={() => void requestMagicLink()}
        disabled={magicLinkBusy || passwordBusy}
        className="btn btn--kiosk"
      >
        {magicLinkBusy ? 'Sending…' : 'Email Me A Link Instead'}
      </button>
    </form>
  );
  const pinWords = (
    <div>
      <h2 id="signin-pin-heading" className="t-command" style={{ fontSize: 'var(--t-lg)' }}>
        Account ID &amp; PIN
      </h2>
      <p className="t-body mt-[var(--s3)]">
        Enter your Account ID and PIN. Ask the gym office if you do not have one.
      </p>
      <p className="t-body mt-[var(--s4)] rounded-[var(--r-sm)] border border-[rgba(0,0,0,0.14)] bg-[var(--paper-2)] px-[var(--s4)] py-[var(--s3)]">
        First time here with an activation code?{' '}
        {/* The athlete sign-in page's words for the same link (lane AS-8, scrub ATH-15, Q14 A on #2020). */}
        <Link href="/activate" onClick={(event) => void openActivate(event)} className="font-semibold text-[color:var(--brass-800)] underline">
          Set up your sign-in
        </Link>
      </p>
    </div>
  );
  const accountField = (
    <div className="field">
      <label className="t-label" htmlFor="login-account-id">
        Account ID
      </label>
      <input
        id="login-account-id"
        type="text"
        value={loginAccountId}
        onChange={(event) => setLoginAccountId(event.target.value)}
        placeholder="account-001"
        autoComplete="username"
        className="input input--kiosk"
      />
    </div>
  );
  const pinField = (
    <div className="field relative">
      <label className="t-label" htmlFor="login-pin">
        PIN ({DEFAULT_PIN_LENGTH} digits)
      </label>
      <input
        id="login-pin"
        type={showPin ? 'text' : 'password'}
        inputMode="numeric"
        value={loginPin}
        // Non-digits dropped and the value capped, so the field
        // cannot hold something the policy will reject. The old
        // field took any length and any character, and the server
        // refused it with a message about the wrong thing.
        onChange={(event) =>
          setLoginPin(asPin(event.target.value))
        }
        maxLength={DEFAULT_PIN_LENGTH}
        placeholder={'•'.repeat(DEFAULT_PIN_LENGTH)}
        autoComplete="current-password"
        className="input input--kiosk pr-[var(--s7)]"
      />
      {/* The reveal sits inside the field's own box so it cannot be
          mistaken for a second control in the form. aria-pressed
          carries the state; the glyph is on top of it, not instead
          of it (Law 3). */}
      <button
        type="button"
        onClick={() => setShowPin((shown) => !shown)}
        aria-pressed={showPin}
        aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
        className="absolute bottom-0 right-0 grid h-[var(--tap)] w-[var(--tap)] place-items-center text-[color:var(--brass-800)]"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="h-[21px] w-[21px]"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M1.8 12S5.4 5.4 12 5.4 22.2 12 22.2 12 18.6 18.6 12 18.6 1.8 12 1.8 12Z" />
          <circle cx="12" cy="12" r="3.1" />
          {showPin ? <path d="M4.4 19.6 19.6 4.4" /> : null}
        </svg>
      </button>
    </div>
  );
  const pinRefusal = (
    <>
      {/* A 429 is a WAIT state, not a refusal -- the confirmed bug
          this fixes. Everything else here (wrong PIN length, an
          invalid account/PIN pair, a session that failed to verify,
          timeout, network) is a genuine but non-medical refusal, so
          it drops the "Sign-in refused" badge and red/--locked too:
          only medically_not_allowed gets that treatment. */}
      {loginError && (
        <RefusalStamp
          kind={loginRateLimited ? 'wait' : 'cannot_be_done'}
          detail={loginRateLimited ? 'a few minutes' : trimTrailingPeriod(loginError)}
        />
      )}
    </>
  );
  const pinSubmit = (
    <button
      type="submit"
      disabled={loginBusy || !loginAccountId.trim() || !loginPin.trim()}
      /* A brass face at reduced opacity still reads as a live
         control. Desaturating it too drops it off the chassis
         entirely, which is what "not yet" should look like. */
      className="btn btn--kiosk disabled:cursor-not-allowed disabled:opacity-60 disabled:grayscale"
    >
      {loginBusy ? 'Signing In…' : 'Sign In'}
    </button>
  );
  const microsoft = (
    <section className="grid gap-[var(--s5)]" aria-labelledby="signin-microsoft-heading">
      <div>
        <h2 id="signin-microsoft-heading" className="t-command" style={{ fontSize: 'var(--t-lg)' }}>
          Microsoft Sign In
        </h2>
        <p className="t-body mt-[var(--s3)]">
          For coaches, staff and admins. Your organization admin manages who can access the platform.
          Parents: Email Link is above.
        </p>
      </div>
      <button type="button" onClick={() => void microsoftSignIn()} className="btn btn--kiosk">
        Continue With Microsoft
      </button>
    </section>
  );
  const recorded = (
    <>
      {/* "Access logged" stood here and was false, shipped by the same
          commit that removed "Your PIN is local and never leaves your
          device" for being false (#555). Replacing one false security claim
          with another is the failure that comment was written to prevent.

          No door on this panel records a refusal. PIN returns 401 in
          login/route.ts before auditLoginEvent is reached; magic-link
          consume returns 401 before its own write; requesting a link writes
          nothing by design, because a row keyed to a real account is exactly
          the address-enumeration signal that route exists to suppress. There
          is no vocabulary for a refusal either -- auditEventTypes.ts carries
          'login' and no failure type. Nor is the rate limiter the missing
          record: a successful sign-in DELETES the attempt bucket
          (clearDurableRateLimit in rateLimit.ts).

          So the line claims only what all three doors do: on success they
          write a 'login' row to pilot.audit_events -- login/route.ts,
          magic-link/consume/route.ts and microsoft/callback/route.ts.
          Recording refusals needs a new event type, a widened check
          constraint and a migration; that is an owner decision, not a copy
          fix, and until it is made this line must not imply it.

          The PIN line is still not shipped, for the reason it never was: the
          PIN is POSTed to /api/pilot/auth/login and saying otherwise on a
          sign-in form would be a false security claim to a child. */}
      <p
        className="t-muted mt-[var(--s6)] text-center"
        style={{ fontSize: 'var(--t-sm)' }}
      >
        Secure sign-in · Successful sign-ins are recorded
      </p>
    </>
  );
  const help = (
    <>
      {/* Help and gym notices sit outside the frame: the framed paper is the
          thing you fill in, and this is what's tacked up next to it. Kept in
          both contexts (embedded or standalone) -- forgetting a PIN is exactly
          as real from the popover as from the standalone page. The link to a
          second, "simple" athlete PIN form is gone: there is one PIN form,
          above (ATH-15, Q5 "A"). */}
      <section className="mt-[var(--s6)] grid gap-[var(--s5)] md:grid-cols-[var(--split-major)_var(--split-minor)]">
        <div>
          <h2 className="t-command" style={{ fontSize: 'var(--t-md)' }}>
            Need Help?
          </h2>
          <p className="t-body mt-[var(--s3)] max-w-[54ch]">
            {/* OW25-46 A: only the office (organization admin) can create an
                account, issue an activation code or reset a PIN, so the help
                sends people there and not to a coach. */}
            If you do not have an Account ID or PIN, or if you have forgotten your PIN, ask the gym office. The
            office can create a new account or reset your PIN.
          </p>
        </div>
        <div>
          <h2 className="t-label mb-[var(--s3)]">Gym Notice</h2>
          <AnnouncementBanner placement="gym_notices" source="public" limit={3} />
        </div>
      </section>
    </>
  );

  if (rebuilt) {
    return (
      <SignInRoom
        topRail={topRail}
        masthead={masthead}
        refusedHere={refusedHere}
        emailForm={emailForm}
        pinWords={pinWords}
        accountField={accountField}
        pinField={pinField}
        pinRefusal={pinRefusal}
        pinSubmit={pinSubmit}
        microsoft={microsoft}
        recorded={recorded}
        help={help}
        foot={<WorkAxis />}
        pinCount={loginPin.length}
        onPinSubmit={() => void loginWithPin()}
        onDigit={(digit) => setLoginPin((pin) => asPin(pin + digit))}
        onTakeBack={() => setLoginPin((pin) => pin.slice(0, -1))}
        onClear={() => setLoginPin('')}
      />
    );
  }

  return (
    <div>
      <div className="frame">
      <span className="rivet rivet--tl" />
      <span className="rivet rivet--tr" />
      <span className="rivet rivet--bl" />
      <span className="rivet rivet--br" />
      <div className="frame-in mat-paper" style={{ padding: 'var(--s6)' }}>
        {/* The eyebrow and the way out stay on the top rail; the masthead is
            centred under them, the way the approved board is laid out. */}
        {topRail}

        {masthead}

        {refusedHere}

        {emailForm}

        <MethodRule />

        <form
          aria-labelledby="signin-pin-heading"
          /* THE ONE ATHLETE PIN FORM (scrub ATH-15; Jason 2026-11-23, Q5 "A",
             lane SIGNIN-FIX #2143). /athlete/sign-in now redirects here, to
             this form's heading. A child signs in here at the gym tablet, so
             the form is a gym-floor surface: the design system's kiosk floor
             (ppbf-foundation.css, [data-surface="kiosk"]) lifts its labels and
             body text to 19.1px and every control to 55px, as the old athlete
             page did by hand. */
          data-surface="kiosk"
          onSubmit={(e) => {
            e.preventDefault();
            void loginWithPin();
          }}
          className="grid gap-[var(--s5)]"
        >
          {pinWords}
          <div className="grid gap-[var(--s4)]">
            {/* Law 5: --tap and --t-md are the gym-floor floor. An athlete
                signs in on a shared tablet with sweaty hands, so the PIN
                pair gets kiosk sizing even though the desk could go
                smaller — the old 48px/16px pair cleared neither. */}
            {accountField}
            {pinField}
            {pinRefusal}
            {pinSubmit}
          </div>
        </form>

        <MethodRule />

        {microsoft}

        {recorded}
      </div>
    </div>

      {help}

      {/* The foot of the door, in both mockups that show one. Not rendered in
          the popover: it is the foot of a PAGE, and the popover is a panel
          floating over one that has its own. */}
      {embedded ? null : <WorkAxis className="mt-[var(--s6)]" />}
    </div>
  );
}
