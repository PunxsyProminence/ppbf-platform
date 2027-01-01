'use client';

import { useCallback, useEffect, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { roleWords } from '@/src/shared/roleWords';

interface SentInvitation {
  login_email: string;
  role: string;
  invited_at: string;
}

type Waiting = { state: 'reading' } | { state: 'unread' } | { state: 'read'; list: SentInvitation[] };

/**
 * The people this gym has asked to join and who have not answered
 * (src/server/pilot/gymInvitations.ts). Nobody here is in the gym. `asked`
 * changes when the form above has just asked someone, and the list is read again.
 * `onTooLate` is told when a question was gone before it could be taken back, so
 * the page can read its people again: the person may be in the gym by now.
 */
export default function WaitingInvitations({ asked, onTooLate }: { readonly asked: number; readonly onTooLate: () => void }) {
  const [waiting, setWaiting] = useState<Waiting>({ state: 'reading' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    const next = await fetch(`${apiBase()}/api/pilot/admin/staff/invitations`, { credentials: 'include', cache: 'no-store', signal })
      .then(async (response): Promise<Waiting> => {
        const payload = (await response.json()) as { invitations?: SentInvitation[] };
        return response.ok && Array.isArray(payload.invitations) ? { state: 'read', list: payload.invitations } : { state: 'unread' };
      })
      .catch((): Waiting => ({ state: 'unread' }));
    if (!signal?.aborted) setWaiting(next);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => load(controller.signal));
    return () => controller.abort();
  }, [load, asked]);

  async function takeBack(email: string) {
    setBusy(true);
    setProblem(null);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/staff/invitations`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login_email: email }),
      });
      if (response.status === 404) {
        // Never as if it had worked: they may have said yes, and be in the gym.
        setProblem(`Too late to take back the question to ${email}: they have answered, or someone else took it back. Look for them in your list of people.`);
        onTooLate();
      } else if (!response.ok) {
        setProblem(`Could not take back the question to ${email}. Try again.`);
      }
      await load();
    } catch {
      setProblem(`Could not confirm that the question to ${email} was taken back. Reload the page to see.`);
    }
    setBusy(false);
  }

  if (waiting.state === 'reading') return null;
  if (waiting.state === 'unread') {
    return <p role="alert" className="t-body">▲ Could not read who is still waiting to answer. Reload the page.</p>;
  }
  if (waiting.list.length === 0 && !problem) return null;
  return (
    <section aria-labelledby="waiting-invitations" className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
      <h3 id="waiting-invitations" className="t-eyebrow">Asked, and not answered yet</h3>
      {problem ? <p role="alert" className="t-body mt-[var(--s2)]">▲ {problem}</p> : null}
      <p className="t-body mt-[var(--s2)]">
        {waiting.list.length > 0 ? 'These people already have a login. They are not in your gym until they accept.' : 'Nobody is waiting to answer.'}
      </p>
      <ul className="mt-[var(--s3)] space-y-[var(--s3)]">
        {waiting.list.map((invitation) => (
          <li key={invitation.login_email} className="flex flex-wrap items-center justify-between gap-[var(--s3)]">
            <span className="t-body min-w-0 break-words">{invitation.login_email} ({roleWords(invitation.role)})</span>
            <button type="button" disabled={busy} aria-label={`Take back the question to ${invitation.login_email}`} onClick={() => void takeBack(invitation.login_email)} className="btn btn--ghost whitespace-nowrap disabled:opacity-50">
              Take Back
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
