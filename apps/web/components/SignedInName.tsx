'use client';

import { useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';

import { mapPilotRoleToClubRole, type RoleSession } from './roleSession';

// What markSessionBoundary (gymTabletMark.ts) writes.
const BOUNDARY_KEY = 'ppbf.device.gymTabletSignedOutAt';
// Coming back to a tab fires visibilitychange and focus together: one request.
const RETURN_GAP_MS = 300;

/**
 * Who is signed in, asked of the server each time and kept nowhere else. The
 * bar remounts this on every pathname change (its key), so a new page starts
 * with no name. On a return to the tab the name is hidden at once, its width
 * held so nothing moves under a finger, and only the newest request's answer
 * is shown.
 *
 * It is also asked again when another tab of this browser records a session
 * boundary (a PIN or link sign-in, the tablet's idle sign-out, a check that
 * finds nobody signed in). Not every change records one (a Microsoft sign-in,
 * /login?logout=true): another visible window, or another device, keeps the
 * old name until its next focus, visibility change or page change.
 */
export default function SignedInName({ role }: Readonly<{ role: RoleSession['role'] }>) {
  const [name, setName] = useState<string | null>(null);
  // True while a newer request is out: the old name takes its room, unseen.
  const [stale, setStale] = useState(false);
  const latest = useRef(0);
  const startedAt = useRef(0);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const ask = async () => {
      const mine = ++latest.current;
      startedAt.current = performance.now();
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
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
      if (mine !== latest.current) return;
      setName(next);
      setStale(false);
    };
    const again = () => {
      setStale(true);
      void ask();
    };
    const onReturn = () => {
      if (performance.now() - startedAt.current >= RETURN_GAP_MS) again();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') onReturn();
    };
    // Only a page restored from the back/forward cache; a load has just asked.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onReturn();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === BOUNDARY_KEY) again();
    };
    void ask();
    window.addEventListener('focus', onReturn);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      request.current?.abort();
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [role]);

  if (!name) return null;
  return (
    <>
      {/* Own name only, as real text in the letters it was written in; a long
          one wraps in full, never cut, so it can be read at any width. */}
      <span data-signed-in-name="" aria-hidden={stale || undefined} className={`${stale ? 'invisible ' : ''}min-w-0 max-w-full [overflow-wrap:anywhere] sm:max-w-[24rem] text-[length:var(--t-md)] text-[color:var(--bone-100)]`}>
        <span className="sr-only">Signed in as </span>
        {name}
      </span>
      <span aria-hidden="true" className={`${stale ? 'invisible ' : ''}text-[color:var(--bone-400)]`}>·</span>
    </>
  );
}
