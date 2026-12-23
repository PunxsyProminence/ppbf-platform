'use client';

import { useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';

import { mapPilotRoleToClubRole, type RoleSession } from './roleSession';

// What markSessionBoundary (gymTabletMark.ts) writes: another tab signed in or out.
const BOUNDARY_KEY = 'ppbf.device.gymTabletSignedOutAt';

/**
 * Who is signed in, asked of the server each time and kept nowhere else. The
 * bar remounts this on every pathname change (its key), so a new page starts
 * with no name. On a return to the tab, or a sign-in or sign-out elsewhere,
 * the name goes at once and only the newest request's answer is shown.
 */
export default function SignedInName({ role }: Readonly<{ role: RoleSession['role'] }>) {
  const [name, setName] = useState<string | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    const ask = async () => {
      const mine = ++latest.current;
      try {
        const response = await fetch(`${apiBase()}/api/pilot/auth/session?name=1`, {
          method: 'POST',
          credentials: 'include',
          cache: 'no-store',
        });
        const body = (response.ok ? await response.json() : null) as
          { authenticated?: unknown; role?: unknown; display_name?: unknown } | null;
        if (mine !== latest.current) return;
        // Not beside another role: the bar's role may be older than the answer.
        const theirs = body?.authenticated === true && mapPilotRoleToClubRole(body.role) === role;
        setName(theirs && typeof body.display_name === 'string' ? body.display_name.trim() || null : null);
      } catch {
        // No answer: the role stands alone.
      }
    };
    const again = () => {
      setName(null);
      void ask();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') again();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === BOUNDARY_KEY) again();
    };
    void ask();
    window.addEventListener('focus', again);
    window.addEventListener('pageshow', again);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      latest.current += 1;
      window.removeEventListener('focus', again);
      window.removeEventListener('pageshow', again);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [role]);

  if (!name) return null;
  return (
    <>
      {/* Own name only, as real text in the letters it was written in; a long
          one wraps in full, never cut, so it can be read at any width. */}
      <span data-signed-in-name="" className="min-w-0 max-w-full [overflow-wrap:anywhere] sm:max-w-[24rem] text-[length:var(--t-md)] text-[color:var(--bone-100)]">
        <span className="sr-only">Signed in as </span>
        {name}
      </span>
      <span aria-hidden="true" className="text-[color:var(--bone-400)]">·</span>
    </>
  );
}
