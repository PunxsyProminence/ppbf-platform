'use client';

import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { apiBase } from '@/lib/apiBase';
import { announceFirstAnswer, announceSessionChange, subscribeSessionChange } from '@/src/lib/sessionChanged';

import { mapPilotRoleToClubRole, type RoleSession } from './roleSession';

// What markSessionBoundary (gymTabletMark.ts) writes.
const BOUNDARY_KEY = 'ppbf.device.gymTabletSignedOutAt';
// Coming back to a tab fires visibilitychange and focus together: one request.
// Leaving the tab starts a new return.
const RETURN_GAP_MS = 300;
// A session ended elsewhere (expiry, revoked from another device) raises no
// event here, so a visible page asks again this often: 5 minutes.
const REFRESH_MS = 5 * 60 * 1000;

interface Answer {
  authenticated?: unknown;
  account_id?: unknown;
  role?: unknown;
  display_name?: unknown;
}

/**
 * Who is signed in, asked of the server each time and kept nowhere else. A new
 * page, a return to the tab, a session change (sessionChanged.ts) or the
 * refresh timer takes the name out of the page at once; only the newest
 * request's answer is shown. Its room is held empty, except on a new page, so
 * nothing moves under a finger.
 */
export default function SignedInName({ role, pathname }: Readonly<{ role: RoleSession['role']; pathname: string | null }>) {
  const page = `${role}:${pathname}`;
  const [seenPage, setSeenPage] = useState(page);
  const [answer, setAnswer] = useState<{ name: string; page: string } | null>(null);
  const [room, setRoom] = useState<{ width: number; height: number } | null>(null);
  const nameElement = useRef<HTMLSpanElement>(null);
  const latest = useRef(0);
  const startedAt = useRef(-Infinity);
  const request = useRef<AbortController | null>(null);
  // The account of the last answer: undefined until one comes, null for nobody.
  const account = useRef<string | null | undefined>(undefined);

  if (seenPage !== page) {
    setSeenPage(page);
    setAnswer(null);
    setRoom(null);
  }

  useEffect(() => {
    const drop = () => {
      latest.current += 1;
      request.current?.abort();
    };
    const ask = async () => {
      drop();
      const mine = latest.current;
      startedAt.current = performance.now();
      const controller = new AbortController();
      request.current = controller;
      let body: Answer | null = null;
      try {
        const response = await fetch(`${apiBase()}/api/pilot/auth/session?name=1`, {
          method: 'POST',
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal,
        });
        body = (response.ok ? await response.json() : null) as Answer | null;
      } catch {
        // No answer: the role stands alone.
      }
      if (mine !== latest.current) return;
      // Not beside another role: the bar's role may be older than the answer.
      const theirs = body?.authenticated === true && mapPilotRoleToClubRole(body.role) === role;
      const name = theirs && typeof body?.display_name === 'string' ? body.display_name.trim() : '';
      setAnswer(name ? { name, page } : null);
      setRoom(null);
      if (!body) return;
      const now = body.authenticated === true ? String(body.account_id ?? '') : null;
      const before = account.current;
      account.current = now;
      if (before !== undefined && before !== now) announceSessionChange(again);
      else if (now !== null) announceFirstAnswer(again);
    };
    const again = () => {
      const shown = nameElement.current;
      if (shown) setRoom({ width: shown.offsetWidth, height: shown.offsetHeight });
      setAnswer(null);
      void ask();
    };
    const onReturn = () => {
      if (performance.now() - startedAt.current >= RETURN_GAP_MS) again();
    };
    const left = () => {
      startedAt.current = -Infinity;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onReturn();
      else left();
    };
    // A page kept for Back must not be kept with a name in it.
    const onPageHide = () => {
      drop();
      left();
      flushSync(() => {
        setAnswer(null);
        setRoom(null);
      });
    };
    // Only a page restored from the back/forward cache; a load has just asked.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onReturn();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === BOUNDARY_KEY) again();
    };
    void ask();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') again();
    }, REFRESH_MS);
    const unsubscribe = subscribeSessionChange(again);
    window.addEventListener('focus', onReturn);
    window.addEventListener('blur', left);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      drop();
      window.clearInterval(timer);
      unsubscribe();
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('blur', left);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [role, page]);

  const separator = (hidden: string) => (
    <span aria-hidden="true" className={`${hidden}text-[color:var(--bone-400)]`}>·</span>
  );
  if (answer && answer.page === page) {
    return (
      <>
        {/* Own name only, as real text in the letters it was written in; a long
            one wraps in full, never cut, so it can be read at any width. */}
        <span ref={nameElement} data-signed-in-name="" className="min-w-0 max-w-full [overflow-wrap:anywhere] sm:max-w-[24rem] text-[length:var(--t-md)] text-[color:var(--bone-100)]">
          <span className="sr-only">Signed in as </span>
          {answer.name}
        </span>
        {separator('')}
      </>
    );
  }
  if (!room) return null;
  return (
    <>
      <span data-signed-in-room="" aria-hidden="true" className="inline-block max-w-full" style={{ minWidth: room.width, minHeight: room.height }} />
      {separator('invisible ')}
    </>
  );
}
