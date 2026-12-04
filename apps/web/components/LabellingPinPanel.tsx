'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDate } from '@/src/lib/gymTime';
import { isOrganizationAdminSessionRole, usePilotSession } from '@/components/usePilotSession';

/**
 * Your labelling PIN (lane OFF, OFF-3; OVERWATCH GO Q2 A on #2395): a coach or
 * organization admin sets or replaces their OWN four-digit labelling PIN over
 * the unchanged GET/PUT /api/pilot/teach-shadow/labeller-pin
 * (labellerCredentials.ts; rulings OD-2026-10-03-001 H2 and H3, PIN rule "B").
 *
 * The route admits exactly those two roles (ANNOTATOR_ROLES, with 'admin' as
 * the organization admin alias), so nothing is drawn or asked for anyone else.
 *
 * THE PIN IS NEVER SHOWN BACK, LOGGED OR PUT IN A URL. It lives only in the
 * password box until the save is sent: the box is uncontrolled, so React never
 * copies what is typed into the page's HTML, and it is marked as a new
 * password, as the repo's other new-PIN boxes are, so a password manager does
 * not fill a sign-in password into it. The PIN goes only in the PUT's JSON
 * body, and the box is emptied the moment the save is sent, whatever the
 * answer. The form posts and no field has a name, so it cannot fall back to an
 * address. No notice, error or console line carries it.
 */

const PIN_URL = '/api/pilot/teach-shadow/labeller-pin';

// LABELLER_DISPLAY_NAME_MAX in labellerCredentials.ts (a server module).
const NAME_MAX = 40;

interface PinStatus {
  has_pin: boolean;
  display_name: string | null;
  set_at: string | null;
}

/** The caller's own status: whether they have a PIN, its name and day. Never the PIN or hash. */
async function fetchStatus(): Promise<PinStatus | null> {
  try {
    const response = await fetch(`${apiBase()}${PIN_URL}`, { credentials: 'include' });
    if (!response.ok) return null;
    return (await response.json()) as PinStatus;
  } catch {
    return null;
  }
}

export default function LabellingPinPanel() {
  const session = usePilotSession();
  if (session.loading || !(session.role === 'coach' || isOrganizationAdminSessionRole(session.role))) {
    return null;
  }
  return <LabellingPinForm />;
}

function LabellingPinForm() {
  const [status, setStatus] = useState<PinStatus | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [name, setName] = useState('');
  const pinBox = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  function showStatus(read: PinStatus | null) {
    setStatus(read);
    setReadFailed(read === null);
    if (read?.display_name) setName((current) => current || (read.display_name ?? ''));
  }

  useEffect(() => {
    let live = true;
    void fetchStatus().then((read) => {
      if (live) showStatus(read);
    });
    return () => {
      live = false;
    };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const box = pinBox.current;
    const entered = box?.value ?? '';
    if (box) box.value = '';
    setNotice('');
    setError('');
    if (!/^[0-9]{4}$/.test(entered)) {
      setError('The labelling PIN must be exactly 4 digits.');
      return;
    }
    const displayName = name.trim();
    if (!displayName || displayName.length > NAME_MAX) {
      setError(`Enter a name, up to ${NAME_MAX} characters.`);
      return;
    }
    const replacing = status?.has_pin === true;
    setBusy(true);
    try {
      const response = await fetch(`${apiBase()}${PIN_URL}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: displayName, pin: entered }),
      });
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!response.ok || !payload.ok) {
        setError(payload.error || 'Could not save your labelling PIN.');
        return;
      }
      setNotice(replacing ? 'Your labelling PIN is replaced.' : 'Your labelling PIN is saved.');
      showStatus(await fetchStatus());
    } catch {
      setError('Could not save your labelling PIN.');
    } finally {
      setBusy(false);
    }
  }

  const setOn = status?.has_pin ? formatGymDate(status.set_at ?? '') : null;
  // Save waits for the first read, so whether this saves or replaces is known,
  // and no earlier read can land after a save and stand over its answer.
  const firstReadBack = status !== null || readFailed;

  return (
    <section className="mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]">
      <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Your Labelling PIN</h2>
      <p className="t-body mt-[var(--s3)] max-w-3xl">
        Four digits under a name you choose. It is not how you sign in. Once saved, nobody can see it, you
        included. An organization admin of this gym can clear it; you then set a new one here.
      </p>
      <p className="t-body mt-[var(--s3)] font-semibold">
        {readFailed
          ? 'Could not read whether you have a labelling PIN.'
          : status === null
            ? 'Checking…'
            : status.has_pin
              ? `Set, under the name ${status.display_name ?? ''}${setOn ? `, on ${setOn}` : ''}.`
              : 'Not set.'}
      </p>
      {/* Always mounted: a live region inserted already filled is often not announced. */}
      <p role="status" className={notice ? 't-body mt-[var(--s3)]' : 't-body'}>
        {notice}
      </p>
      {error && (
        <p role="alert" className="t-body mt-[var(--s3)] text-[color:var(--restricted-ink)]">
          {error}
        </p>
      )}
      <form method="post" onSubmit={(event) => void save(event)} className="mt-[var(--s4)] grid gap-[var(--s3)] sm:grid-cols-2">
        <label className="field">
          <span className="t-label">Name</span>
          <input
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={NAME_MAX}
            autoComplete="off"
            className="input"
          />
        </label>
        <label className="field">
          <span className="t-label">PIN</span>
          <input
            ref={pinBox}
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            maxLength={4}
            className="input font-mono"
          />
        </label>
        <button type="submit" disabled={busy || !firstReadBack} className="btn sm:col-span-2 disabled:opacity-50">
          {busy ? 'Saving…' : status?.has_pin ? 'Replace My PIN' : 'Save My PIN'}
        </button>
      </form>
    </section>
  );
}
