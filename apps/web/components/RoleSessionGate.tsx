'use client';

import { Activity, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import {
  clearRoleSession,
  persistAuthoritativeRoleSession,
  isRoleSessionAllowed,
  loadAuthoritativeRoleSession,
  type AuthoritativeRoleSessionResolution,
} from './roleSession';
import { requiresDocumentLoad } from './cameraDocuments';
import type { ClubRole } from './roleRoutes';
import { groundClasses } from './roleGround';
import { apiBase } from '@/lib/apiBase';
import { SIGNED_OUT_KEY, readGymTabletSignedOutAt } from '@/src/lib/gymTabletMark';
import { sessionChangeRunning, subscribeSessionChange } from '@/src/lib/sessionChanged';

interface RoleSessionGateProps {
  readonly allowedRoles: ClubRole[];
  readonly children: ReactNode;
}

/** A return to the tab asks the server at most this often (A-018). */
export const RETURN_CHECK_MS = 30_000;
/** A page left in view is asked about this often, as the session bar's name is
    (SignedInName): a membership ended on another device raises no event here. */
export const IN_VIEW_CHECK_MS = 5 * 60 * 1000;
/** With a page already drawn, a check out this long is no answer. */
export const NO_ANSWER_MS = 20_000;

/*
 * checking     the first check is out: nothing behind the gate is drawn
 * held         hidden by a session-change notice, until the server answers
 * ended        this tab ended its own session; its control is leaving
 * refused      any other refusal after a change made in this tab: Retry
 * retryable    no answer, and nothing on screen to keep: Retry
 * authorized   the server's last answer allows this page
 * unconfirmed  the page stays up, but the last check got no answer: Retry
 */
type View = 'checking' | 'held' | 'ended' | 'refused' | 'retryable' | 'authorized' | 'unconfirmed';

/**
 * Asks the server who is signed in, and draws the page only for an allowed
 * role: on mount, on a session-change notice (hidden first), and, kept on
 * screen while asking, when the person comes back to the tab and every few
 * minutes in view. Only the newest check may change what is shown.
 *
 * THIS DRAWS; IT DOES NOT ADMIT. The server checks every request itself. A role
 * removed on another device is seen here at the next check, not before.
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
  const leaveFor = useEffectEvent((destination: string) => {
    const here = typeof window === 'undefined' ? null : window.location.pathname;
    if (requiresDocumentLoad(here, destination)) {
      window.location.replace(destination);
      return;
    }
    router.replace(destination);
  });
  const allowedRolesKey = [...allowedRoles].sort().join('|');
  // `kept`: the page's content is still mounted, on screen or hidden.
  const [access, setAccess] = useState<{ rolesKey: string; view: View; kept: boolean } | null>(null);
  const { view, kept } = access?.rolesKey === allowedRolesKey ? access : { view: 'checking' as View, kept: false };
  // Whether the content is on screen or hidden. Null until an answer has
  // allowed it, and again once one refuses it.
  const drawn = useRef<{ rolesKey: string; onScreen: boolean } | null>(null);
  // Who this page was first answered for ('' when the answer named nobody).
  // Never forgotten while it is mounted: the page component around this gate
  // may still hold what it read for them, even after a refusal.
  const pageOf = useRef<string | null>(null);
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
    // Another tab changed the session before this page had its first answer.
    let changedBeforeFirst = false;
    // Refused, and on its way to another page: a notice has nothing to add.
    let leaving = false;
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
      leaving = false;
      const mine = latest;
      const controller = new AbortController();
      request = controller;
      const giveUp = drawn.current ? window.setTimeout(() => controller.abort(), NO_ANSWER_MS) : undefined;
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
      ).catch((): AuthoritativeRoleSessionResolution => ({ ok: false, reason: 'server_error' }));
      window.clearTimeout(giveUp);
      if (mine !== latest) return;

      const before = drawn.current;
      if (!resolution.ok) {
        // A page already drawn is lost only to a refusal: 401, 403, nobody
        // signed in, or a session this gate cannot use. A server error, a 429
        // or a cut-off body is no answer.
        const noAnswer = resolution.reason === 'server_error'
          || (before !== null && (resolution.unreadable === true || (resolution.statusCode !== undefined
            && resolution.statusCode !== 401 && resolution.statusCode !== 403)));
        if (noAnswer) {
          show(before?.onScreen ? 'unconfirmed' : 'retryable', before !== null);
          return;
        }

        // This tab ended the session itself (a sign-out, say). The control that
        // did it leaves for its own page; a second redirect from here would
        // race it. The holding screen's button, or Back to this page, asks
        // again and leaves.
        drawn.current = null;
        leaving = true;
        if (before && ownChange) {
          waiting = true;
          const ended = resolution.signedOut === true || resolution.statusCode === 401;
          // Or the session bar goes on showing somebody signed in.
          if (ended) clearRoleSession();
          show(ended ? 'ended' : 'refused', false);
          return;
        }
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

      // Somebody else, or the same person in another gym or role (even one this
      // page allows: what it read was for the old one), or no way to tell. A
      // new document, not a soft navigation: nothing the page read for the last
      // person survives it.
      if (pageOf.current !== null && resolution.identity !== pageOf.current) {
        drawn.current = null;
        leaving = true;
        show('checking', false);
        clearRoleSession();
        window.location.replace(resolution.destination);
        return;
      }
      // Nobody had been named yet, but the page's own reads may have gone out
      // as the person before the change.
      if (pageOf.current === null && changedBeforeFirst) {
        window.location.reload();
        return;
      }
      pageOf.current = resolution.identity ?? '';

      const session = persistAuthoritativeRoleSession(resolution.session);
      if (!isRoleSessionAllowed(session, expectedRoles)) {
        drawn.current = null;
        leaving = true;
        show('checking', false);
        leaveFor(resolution.destination);
        return;
      }

      drawn.current = { rolesKey: allowedRolesKey, onScreen: true };
      show('authorized', true);
    };

    // Nothing drawn yet, and a change is running: an answer now may be for the
    // session that is ending.
    const holdUndrawn = () => {
      drop();
      waiting = true;
      show('held', false);
    };

    const onNotice = (own: boolean) => {
      if (leaving) return;
      if (drawn.current) {
        drop();
        drawn.current.onScreen = false;
        ownChange = own;
        waiting = true;
        show('held', true);
        // Hiding does not stop sound. A live camera preview has none, and must
        // run on if the page comes back.
        document.querySelectorAll<HTMLMediaElement>('video, audio').forEach((media) => {
          if (!media.srcObject) media.pause();
        });
      } else if (!own && pageOf.current === null) {
        changedBeforeFirst = true;
      }
      if (!drawn.current && sessionChangeRunning()) holdUndrawn();
      // While a change is still running the server may answer for the session
      // before it. Its end is a notice too; a return, focus or Retry also asks.
      if (!sessionChangeRunning()) void ask();
    };

    // Another tab was told that nobody is signed in, or signed somebody in. It
    // does not take over from a change this tab made itself.
    const onStorage = (event: StorageEvent) => {
      if (event.key === SIGNED_OUT_KEY && event.newValue) onNotice(ownChange && !drawn.current?.onScreen);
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
      if (!event.persisted) return;
      // A frozen page hears no storage event either.
      if (!leaving && (readGymTabletSignedOutAt() ?? 0) > askedAt.wall) onNotice(false);
      else onReturn();
    };
    const onFocus = () => {
      if (waiting && !leaving) void ask();
    };

    askAgain.current = () => {
      ownChange = false;
      if (!drawn.current?.onScreen) show('checking', drawn.current !== null);
      void ask();
    };

    // Subscribed first: its own focus and visibility listeners end a change
    // that never reported its end, and must run before the ones below.
    const unsubscribe = subscribeSessionChange(onNotice);
    if (sessionChangeRunning()) {
      changedBeforeFirst = pageOf.current === null;
      holdUndrawn();
    } else {
      void ask();
    }
    const timer = window.setInterval(() => {
      if (drawn.current?.onScreen && document.visibilityState === 'visible') onReturn();
    }, IN_VIEW_CHECK_MS);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onFocus);
    return () => {
      drop();
      unsubscribe();
      window.clearInterval(timer);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', onFocus);
    };
  }, [allowedRolesKey]);

  const onScreen = view === 'authorized' || view === 'unconfirmed';
  const retry = (
    <button type="button" onClick={() => askAgain.current()} className="btn">
      {view === 'ended' ? 'Sign in' : 'Retry'}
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
            {view === 'retryable' ? 'Unable to verify access' : view === 'ended' ? 'Signed out' : view === 'refused' ? 'Not available' : 'Checking access'}
          </h1>
          {/* What the wait is, said once (parent walk item 13: this screen sat
              for 2-5 s with no word of why). It is the sign-in check above. A
              read the page component starts itself, outside this gate, runs
              alongside it (a read inside the children waits for it), and
              nothing behind the gate renders until it passes. Wording
              PROPOSED. */}
          {(view === 'checking' || view === 'held') && (
            <p className="t-body mt-[var(--s3)]">Checking your sign-in. This can take a few seconds.</p>
          )}
          {/* Wording PROPOSED. */}
          {view === 'refused' && (
            <p className="t-body mt-[var(--s3)]">This page isn&apos;t available for this sign-in. Retry, or sign in again.</p>
          )}
          {view === 'ended' && (
            <>
              <p className="t-body mt-[var(--s3)]">This device is signed out. Sign in again to go on.</p>
              {/* "Sign out of every device" can end here with nothing signed out elsewhere (24F-F6). */}
              <p className="t-body mt-[var(--s3)]">If this screen stays up after you pressed Sign out of every device, sign in and press it again.</p>
            </>
          )}
          {view !== 'checking' && <div className="mt-[var(--s5)]">{retry}</div>}
        </div>
      </main>
      )}
      {view === 'unconfirmed' && (
        // Its own dark plate, as the page's ground may be light or dark. Sticky,
        // so it is seen however far down a form the person is; over the
        // session bar (z-50) once scrolled, under a page's own dialogs (z-60).
        <div
          role="alert"
          className="mat-leather sticky top-0 z-[55] flex flex-wrap items-center justify-center gap-x-[var(--s4)] gap-y-[var(--s2)] px-[var(--s4)] py-[var(--s2)]"
        >
          <p className="t-body text-[color:var(--bone-100)]">Unable to verify access</p>
          {retry}
        </div>
      )}
      {kept && <Activity mode={onScreen ? 'visible' : 'hidden'}>{children}</Activity>}
    </>
  );
}
