'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';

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

/** A gym that has asked this person to join it, and waits for their answer. */
interface Invitation {
  organization_id: string;
  name: string;
  role: string;
}

/** Loaded, not routed: nothing the last gym's pages held in memory may be on the next gym's screen. */
const loadPage = (to: string) => window.location.replace(to);

/**
 * The gym switch on the session bar, for a login that belongs to more than one
 * gym, or that another gym has asked to join it (OD-2026-12-31-001). Everyone
 * else sees nothing. What may be opened, and what an answer does, is the
 * server's to say (src/server/pilot/gymSwitch.ts, gymInvitations.ts).
 */
export default function GymSwitch({ goTo = loadPage }: { goTo?: (to: string) => void }) {
  const [gyms, setGyms] = useState<OwnGym[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [joined, setJoined] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [open, setOpen] = useState(false);
  const busy = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/auth/gyms`, { credentials: 'include', cache: 'no-store', signal });
      const payload = response.ok ? ((await response.json()) as { gyms?: OwnGym[]; invitations?: Invitation[] }) : {};
      if (signal?.aborted || !Array.isArray(payload.gyms)) return;
      setGyms(payload.gyms);
      setInvitations(Array.isArray(payload.invitations) ? payload.invitations : []);
    } catch {
      // No list, no switch: the bar is as it is for everyone with one gym.
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    // After the first paint, not in this effect's own turn.
    void Promise.resolve().then(() => load(controller.signal));
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', away);
    return () => window.removeEventListener('mousedown', away);
  }, [open]);

  async function enter(gym: OwnGym) {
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

  async function answer(invitation: Invitation, accept: boolean) {
    if (busy.current) return;
    busy.current = true;
    setSwitching(true);
    setProblem(null);
    setJoined(null);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/auth/gyms/invitations`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organization_id: invitation.organization_id, role: invitation.role, accept }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (response.ok) {
        // Shown at once, so a re-read that fails cannot leave the answered question beside the answer.
        setInvitations((open) => open.filter((one) => one.organization_id !== invitation.organization_id));
        if (accept) {
          setGyms((own) => [...own.filter((gym) => gym.organization_id !== invitation.organization_id), { ...invitation, current: false }]);
          setJoined(invitation.name);
        }
      } else {
        setProblem(([403, 404, 409].includes(response.status) && payload.error) || 'Could not save your answer. Try again.');
      }
      // Either way, what the server now holds.
      await load();
    } catch {
      setProblem('Could not confirm your answer. Reload the page to see whether it was saved.');
    }
    busy.current = false;
    setSwitching(false);
    // The button pressed is gone or was disabled: keep the keyboard here, where Escape shuts the list.
    trigger.current?.focus();
  }

  const here = gyms.find((gym) => gym.current);
  const others = gyms.filter((gym) => !gym.current);
  // A refusal stays readable after the question it was about has gone.
  if (!here || (others.length === 0 && invitations.length === 0 && !problem)) return null;

  // ONE CONTROL ON THE BAR, whatever the number of gyms. A button for each stood
  // the phone bar 279px tall, from 130 (measured at 390px on the local replica).
  return (
    <div
      ref={box}
      role="group"
      aria-label="Your gyms"
      className="relative inline-flex min-w-0"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        setOpen(false);
        trigger.current?.focus();
      }}
    >
      <button ref={trigger} type="button" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen(!open)} className={`${CONTROL_QUIET} min-w-0 max-w-[9.5rem] sm:max-w-[11rem]`}>
        <span className="sr-only">Gym: </span>
        {/* Wrapped, not cut to one line: two gyms whose names start alike would read the same. */}
        <span className="min-w-0 text-left leading-[1.2] tracking-[0.06em]">
          <span className={invitations.length > 0 ? 'line-clamp-2' : 'line-clamp-3'}>{here.name}</span>
          {invitations.length > 0 ? <span className="block text-[color:var(--brass-200)]">● Asked to join</span> : null}
        </span>
        <span aria-hidden="true" className="ml-[var(--s2)]">{open ? '▴' : '▾'}</span>
      </button>
      {open ? (
        // On a phone or tablet it spans the bar, wherever the button wrapped to.
        <div id={listId} className="fixed inset-x-[var(--s4)] z-50 mt-[calc(var(--tap)_+_var(--s2))] rounded-[var(--r-sm)] border border-[color:var(--brass-700)] bg-[color:var(--hide-950)] p-[var(--s3)] shadow-[0_8px_24px_rgba(0,0,0,.6)] lg:absolute lg:inset-x-auto lg:left-0 lg:w-[20rem]">
          {joined ? (
            <p role="status" className="mb-[var(--s2)] text-[length:var(--t-md)] leading-[1.4] text-[color:var(--bone-100)]">
              You are now in {joined} as well. Switch to it here at any time.
            </p>
          ) : null}
          {invitations.map((invitation) => (
            <div key={invitation.organization_id} className="mb-[var(--s2)]">
              <p className="mb-[var(--s2)] text-[length:var(--t-md)] leading-[1.4] text-[color:var(--bone-100)]">
                {invitation.name} has asked you to join as: {roleWords(invitation.role)}. You are not in that gym unless you join, and you stay in this one either way.
              </p>
              <div className="grid grid-cols-2 gap-[var(--s2)]">
                <button type="button" disabled={switching} aria-label={`Join ${invitation.name} (${roleWords(invitation.role)})`} onClick={() => void answer(invitation, true)} className={`${CONTROL_QUIET} justify-center`}>
                  Join
                </button>
                <button type="button" disabled={switching} aria-label={`No thanks to ${invitation.name}`} onClick={() => void answer(invitation, false)} className={`${CONTROL_QUIET} justify-center`}>
                  No thanks
                </button>
              </div>
            </div>
          ))}
          <ul className="grid gap-[var(--s2)]">
            {others.map((gym) => (
              <li key={gym.organization_id}>
                <button type="button" disabled={switching} onClick={() => void enter(gym)} className={`${CONTROL_QUIET} w-full text-left`}>
                  Switch to {gym.name} ({roleWords(gym.role)})
                </button>
              </li>
            ))}
          </ul>
          {problem ? (
            <p role="alert" className="mt-[var(--s2)] text-[length:var(--t-md)] leading-[1.4] text-[color:var(--bone-100)]">
              <span aria-hidden="true">▲ </span>
              <span>{problem}</span>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
