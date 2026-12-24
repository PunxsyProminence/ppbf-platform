'use client';

import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { apiBase } from '@/lib/apiBase';
import { sessionChanging, subscribeSessionChange } from '@/src/lib/sessionChanged';

import { mapPilotRoleToClubRole, type RoleSession } from './roleSession';

// What markSessionBoundary (gymTabletMark.ts) writes.
const BOUNDARY_KEY = 'ppbf.device.gymTabletSignedOutAt';
// A session ended elsewhere (expiry, revoked from another device) raises no
// event here, so a focused page asks again this often: 5 minutes.
const REFRESH_MS = 5 * 60 * 1000;

/**
 * Who is signed in, asked of the server each time and kept nowhere else. THE
 * RULE: the name is shown only in the focused window, confirmed after it
 * gained focus; anything uncertain hides it. Leaving the window or a session
 * notice takes it out of the page, its room held empty so nothing moves. After
 * a change starts, nothing is asked until it ends or this window is focused or
 * shown again (sessionChanged.ts). The bar remounts this on every role or
 * pathname change (its key).
 */
export default function SignedInName({ role }: Readonly<{ role: RoleSession['role'] }>) {
  const [name, setName] = useState<string | null>(null);
  const [room, setRoom] = useState<{ width: number; height: number } | null>(null);
  const nameElement = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let latest = 0;
    let request: AbortController | null = null;
    const present = () => document.visibilityState === 'visible' && document.hasFocus();

    // Takes the name down and makes every request already out worthless.
    const hide = () => {
      latest += 1;
      request?.abort();
      const shown = nameElement.current;
      if (shown) setRoom({ width: shown.offsetWidth, height: shown.offsetHeight });
      setName(null);
    };
    const check = async () => {
      hide();
      if (!present() || sessionChanging()) return;
      const mine = latest;
      const controller = new AbortController();
      request = controller;
      let next: string | null = null;
      try {
        const response = await fetch(`${apiBase()}/api/pilot/auth/session?name=1`, {
          method: 'POST',
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal,
        });
        const body = (response.ok ? await response.json() : null) as
          { authenticated?: unknown; role?: unknown; display_name?: unknown } | null;
        // Not beside another role: the bar's role may be older than the answer.
        const theirs = body?.authenticated === true && mapPilotRoleToClubRole(body.role) === role;
        if (theirs && typeof body.display_name === 'string') next = body.display_name.trim() || null;
      } catch {
        // No answer: the role stands alone.
      }
      if (mine !== latest || !present()) return;
      setName(next);
      setRoom(null);
    };
    // Flushed: the page may be frozen or covered the moment the handler returns.
    const leave = () => flushSync(hide);
    const again = () => void check();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') again();
      else leave();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) again();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === BOUNDARY_KEY) again();
    };

    // Subscribed first: it may find that no notice can ever be heard.
    const unsubscribe = subscribeSessionChange(again);
    again();
    // check() hides and asks nothing while the window is away.
    const timer = window.setInterval(again, REFRESH_MS);
    window.addEventListener('focus', again);
    window.addEventListener('blur', leave);
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      latest += 1;
      request?.abort();
      window.clearInterval(timer);
      unsubscribe();
      window.removeEventListener('focus', again);
      window.removeEventListener('blur', leave);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [role]);

  const separator = (hidden: string) => (
    <span aria-hidden="true" className={`${hidden}text-[color:var(--bone-400)]`}>·</span>
  );
  if (name) {
    return (
      <>
        {/* Own name only, as real text in the letters it was written in; a long
            one wraps in full, never cut, so it can be read at any width. */}
        <span ref={nameElement} data-signed-in-name="" className="min-w-0 max-w-full [overflow-wrap:anywhere] sm:max-w-[24rem] text-[length:var(--t-md)] text-[color:var(--bone-100)]">
          <span className="sr-only">Signed in as </span>
          {name}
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
