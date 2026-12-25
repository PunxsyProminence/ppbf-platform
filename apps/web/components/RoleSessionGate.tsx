'use client';

import { Activity, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import {
  clearRoleSession,
  persistAuthoritativeRoleSession,
  isRoleSessionAllowed,
  loadAuthoritativeRoleSession,
} from './roleSession';
import { requiresDocumentLoad } from './cameraDocuments';
import type { ClubRole } from './roleRoutes';
import { groundClasses } from './roleGround';
import { apiBase } from '@/lib/apiBase';
import { sessionChanging, subscribeSessionChange } from '@/src/lib/sessionChanged';

interface RoleSessionGateProps {
  readonly allowedRoles: ClubRole[];
  readonly children: ReactNode;
}

/** A return to the tab asks the server at most this often (A-018). */
export const RETURN_CHECK_MS = 30_000;

/*
 * checking     the first check is out: nothing behind the gate is drawn
 * held         hidden by a session-change notice, until the server answers
 * retryable    no answer, and nothing on screen to keep: Retry
 * authorized   the server's last answer allows this page
 * unconfirmed  the page stays up, but the last check got no answer: Retry
 */
type View = 'checking' | 'held' | 'retryable' | 'authorized' | 'unconfirmed';

/**
 * Asks the server who is signed in, and draws the page only for an allowed
 * role: on mount, on a session-change notice (hidden first), and when the
 * person comes back to the tab (kept on screen while asking). Only the newest
 * check may change what is shown.
 *
 * THIS DRAWS; IT DOES NOT ADMIT. The server checks every request itself. A role
 * removed on another device is seen here at the next return, not before.
 */
export default function RoleSessionGate({ allowedRoles, children }: RoleSessionGateProps) {
  const router = useRouter();

  /*
   * THE GATE ITSELF CAN LEAVE A CAMERA DOCUMENT, and it does so more often
   * than any link.
   *
   * This component wraps both recorders. When it finds an expired session, a
   * starting PIN, or a role that may not be here, it redirects -- and
   * router.replace is a SOFT navigation, so the login page it sends the coach
   * to would run inside the document that was served camera=(self). The
   * capability would outlive the session that was just cleared.
   *
   * Every redirect out of here therefore goes through this, which loads a
   * document when either end is a camera route and otherwise behaves exactly
   * as before. See components/cameraDocuments.ts.
   *
   * The current path is read from window.location rather than from
   * usePathname, and that is the more correct of the two as well as the less
   * invasive: what decides which Permissions-Policy is in force is the
   * DOCUMENT that was served, and window.location is that document. The
   * router's pathname is the route it believes it is showing, which after a
   * soft navigation is a different thing.
   */
  const leaveFor = useCallback((destination: string) => {
    const here = typeof window === 'undefined' ? null : window.location.pathname;
    if (requiresDocumentLoad(here, destination)) {
      window.location.replace(destination);
      return;
    }
    router.replace(destination);
  }, [router]);
  const allowedRolesKey = [...allowedRoles].sort().join('|');
  // `kept`: the page's content is still mounted, on screen or hidden.
  const [access, setAccess] = useState<{ rolesKey: string; view: View; kept: boolean } | null>(null);
  const { view, kept } = access?.rolesKey === allowedRolesKey ? access : { view: 'checking' as View, kept: false };
  // Who the content was drawn for, and whether it is on screen now. Null until
  // an answer has allowed it, and again once one refuses it.
  const drawn = useRef<{ rolesKey: string; identity: string | undefined; onScreen: boolean } | null>(null);
  const askAgain = useRef<() => void>(() => {});

  useEffect(() => {
    if (drawn.current?.rolesKey !== allowedRolesKey) drawn.current = null;
    const expectedRoles = allowedRolesKey
      .split('|')
      .filter((role): role is ClubRole => role.length > 0);
    const show = (next: View, keep: boolean) => setAccess({ rolesKey: allowedRolesKey, view: next, kept: keep });
    let latest = 0;
    let request: AbortController | null = null;
    let askedAt = { wall: 0, monotonic: 0 };
    let later: number | null = null;
    // Hidden by a notice, with the server still to be asked: a return or focus
    // asks at once, whatever the time since the last check.
    let waiting = false;
    // The change being checked was made in this tab.
    let ownChange = false;

    // Makes every check already out worthless.
    const drop = () => {
      latest += 1;
      request?.abort();
      if (later !== null) window.clearTimeout(later);
      later = null;
    };

    const ask = async () => {
      drop();
      waiting = false;
      const mine = latest;
      const controller = new AbortController();
      request = controller;
      askedAt = { wall: Date.now(), monotonic: performance.now() };
      // POST: /api/pilot/auth/session only ever implemented POST (see its
      // route.ts -- there is no GET export). This briefly read 'GET' here,
      // which 405s on every request; loadAuthoritativeRoleSession treats
      // any non-401 failure status as 'unauthenticated', so every gated
      // page cleared a perfectly valid session and bounced its owner to
      // /login on arrival -- indistinguishable from being logged out.
      const resolution = await loadAuthoritativeRoleSession(
        `${apiBase()}/api/pilot/auth/session`,
        { signal: controller.signal },
      ).catch(() => ({ ok: false, reason: 'server_error' }) as const);
      if (mine !== latest) return;

      const before = drawn.current;
      if (!resolution.ok) {
        const status = 'statusCode' in resolution ? resolution.statusCode : undefined;
        // With the page on screen, only a refusal takes it down: 401, 403, or
        // an answer that names no usable session. Any other failure is no answer.
        const noAnswer = resolution.reason === 'server_error'
          || (before?.onScreen === true && status !== undefined && status !== 401 && status !== 403);
        if (noAnswer) {
          show(before?.onScreen ? 'unconfirmed' : 'retryable', before !== null);
          return;
        }

        // This tab ended the session itself (a sign-out, or starting labelling
        // mode). The control that did it leaves for its own page; a second
        // redirect from here would race it. The content stays hidden, with
        // Retry, and Back to this page asks again and leaves.
        if (before && ownChange) {
          waiting = true;
          return;
        }

        drawn.current = null;
        show('checking', false);

        // Still on the gym-issued starting PIN. The session is valid, so
        // this must not clear it or route to /login -- signing in again
        // would only arrive back in the same state. Send them to the one
        // page the server still allows.
        if (resolution.reason === 'pin_change_required') {
          leaveFor('/change-pin');
          return;
        }

        clearRoleSession();
        leaveFor(resolution.reason === 'privileged_auth_required'
          ? '/login?error=privileged_auth_required'
          : resolution.reason === 'unsupported_role'
            ? '/login?error=unsupported_role'
            : '/login');
        return;
      }

      // Somebody else, or the same person in another gym, or no way to tell. A
      // new document, not a soft navigation: the page component around this
      // gate may hold what it read for the last person.
      if (before && (!resolution.identity || resolution.identity !== before.identity)) {
        drawn.current = null;
        show('checking', false);
        clearRoleSession();
        window.location.replace(resolution.destination);
        return;
      }

      const session = persistAuthoritativeRoleSession(resolution.session);
      if (!isRoleSessionAllowed(session, expectedRoles)) {
        drawn.current = null;
        show('checking', false);
        leaveFor(resolution.destination);
        return;
      }

      drawn.current = { rolesKey: allowedRolesKey, identity: resolution.identity, onScreen: true };
      show('authorized', true);
    };

    const onNotice = (own: boolean) => {
      if (drawn.current) {
        drop();
        drawn.current.onScreen = false;
        ownChange = own;
        waiting = true;
        show('held', true);
      }
      // While a change is still running the server may answer for the session
      // before it. Its end is a notice too; a return, focus or Retry also asks.
      if (!sessionChanging()) void ask();
    };

    const onReturn = () => {
      ownChange = false;
      if (waiting) {
        void ask();
        return;
      }
      if (later !== null) return;
      // Two clocks, as one can be set back and the other can stop in sleep; a
      // gap that makes no sense asks at once.
      const gaps = [Date.now() - askedAt.wall, performance.now() - askedAt.monotonic];
      const gap = gaps.every((value) => value >= 0) ? Math.max(...gaps) : RETURN_CHECK_MS;
      if (gap >= RETURN_CHECK_MS) {
        void ask();
        return;
      }
      // Too soon to ask, but the return is real: asked when the time is up.
      later = window.setTimeout(() => {
        later = null;
        if (document.visibilityState === 'visible') void ask();
      }, RETURN_CHECK_MS - gap);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onReturn();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onReturn();
    };
    const onFocus = () => {
      if (waiting) void ask();
    };

    askAgain.current = () => {
      ownChange = false;
      if (!drawn.current?.onScreen) show('checking', drawn.current !== null);
      void ask();
    };

    // Subscribed first: its own focus and visibility listeners end a change
    // that never reported its end, and must run before the ones below.
    const unsubscribe = subscribeSessionChange(onNotice);
    void ask();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onFocus);
    return () => {
      drop();
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', onFocus);
    };
  }, [allowedRolesKey, leaveFor]);

  const onScreen = view === 'authorized' || view === 'unconfirmed';
  const retry = (
    <button type="button" onClick={() => askAgain.current()} className="btn mt-[var(--s5)]">
      Retry
    </button>
  );

  // The content keeps one place in the tree, so what is typed in it survives a
  // check. Hidden, it is display: none with its effects stopped (React Activity).
  return (
    <>
      {!onScreen && (
      <main className={`grid min-h-screen place-items-center px-[var(--s5)] ${groundClasses(allowedRoles)}`}>
        <div className="text-center">
          <p className="text-xs font-mono uppercase tracking-[0.35em] text-[color:var(--brass-600)]">Secure Session</p>
          <h1 className="mt-3 font-display text-3xl tracking-tight">
            {view === 'retryable' ? 'Unable to verify access' : 'Checking access'}
          </h1>
          {/* What the wait is, said once (parent walk item 13: this screen sat
              for 2-5 s with no word of why). It is the sign-in check above. A
              read the page component starts itself, outside this gate, runs
              alongside it (a read inside the children waits for it), and
              nothing behind the gate renders until it passes. Wording
              PROPOSED. */}
          {view !== 'retryable' && (
            <p className="t-body mt-[var(--s3)]">Checking your sign-in. This can take a few seconds.</p>
          )}
          {view !== 'checking' && retry}
        </div>
      </main>
      )}
      {view === 'unconfirmed' && (
        <div role="alert" className="flex flex-wrap items-center justify-center gap-[var(--s4)] p-[var(--s4)]">
          <p className="t-body">Unable to verify access</p>
          {retry}
        </div>
      )}
      {kept && <Activity mode={onScreen ? 'visible' : 'hidden'}>{children}</Activity>}
    </>
  );
}
