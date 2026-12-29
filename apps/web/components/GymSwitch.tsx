'use client';

import { useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { dropStartDayRecords } from '@/src/lib/gapStartDayRecords';
import { changingSession } from '@/src/lib/sessionChanged';
import { roleWords } from '@/src/shared/roleWords';
import { loadAuthoritativeRoleSession } from './roleSession';
import { CONTROL_QUIET } from './sessionBarControls';

interface OwnGym {
  organization_id: string;
  name: string;
  role: string;
  current: boolean;
}

/** Loaded, not routed: nothing the last gym's pages held in memory may be on the next gym's screen. */
const loadPage = (to: string) => window.location.replace(to);

/**
 * The gym switch on the session bar, for a login that belongs to more than one
 * gym. Everyone else sees nothing. What may be opened is the server's answer
 * (src/server/pilot/gymSwitch.ts); this only asks.
 */
export default function GymSwitch({ goTo = loadPage }: { goTo?: (to: string) => void }) {
  const [gyms, setGyms] = useState<OwnGym[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const busy = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/auth/gyms`, { credentials: 'include', cache: 'no-store', signal: controller.signal });
        const payload = response.ok ? ((await response.json()) as { gyms?: OwnGym[] }) : {};
        if (!controller.signal.aborted && Array.isArray(payload.gyms)) setGyms(payload.gyms);
      } catch {
        // No list, no switch: the bar is as it is for everyone with one gym.
      }
    })();
    return () => controller.abort();
  }, []);

  async function open(gym: OwnGym) {
    if (busy.current) return;
    busy.current = true;
    setSwitching(true);
    setProblem(null);
    try {
      const response = await changingSession(fetch(`${apiBase()}/api/pilot/auth/gyms`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organization_id: gym.organization_id }),
      }));
      if (response.ok) {
        dropStartDayRecords();
        // The page a sign-in to that gym lands on, a board seat's own included. /dashboard asks again.
        const next = await loadAuthoritativeRoleSession(`${apiBase()}/api/pilot/auth/session`).catch(() => null);
        goTo(next?.ok ? next.destination : '/dashboard');
        return;
      }
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      setProblem(response.status === 401
        ? 'This sign-in has ended or already moved to another gym. Reload the page.'
        : (response.status === 403 && payload.error) || 'Could not switch gyms. Try again.');
    } catch {
      setProblem('Could not confirm the switch. Reload the page to see which gym you are in.');
    }
    busy.current = false;
    setSwitching(false);
  }

  const here = gyms.find((gym) => gym.current);
  const others = gyms.filter((gym) => !gym.current);
  if (!here || others.length === 0) return null;

  return (
    <div role="group" aria-label="Your gyms" className="flex flex-wrap items-center gap-[var(--s2)]">
      <span className="text-[length:var(--t-xs)] text-[color:var(--bone-200)]">{here.name}</span>
      {others.map((gym) => (
        <button key={gym.organization_id} type="button" disabled={switching} onClick={() => void open(gym)} className={CONTROL_QUIET}>
          Switch to {gym.name} ({roleWords(gym.role)})
        </button>
      ))}
      {problem ? (
        <p role="alert" className="text-[length:var(--t-md)] leading-[1.4] text-[color:var(--bone-100)]">
          <span aria-hidden="true">▲ </span>
          <span>{problem}</span>
        </p>
      ) : null}
    </div>
  );
}
