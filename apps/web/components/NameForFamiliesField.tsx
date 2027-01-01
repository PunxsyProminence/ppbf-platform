'use client';

import { useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDateShort } from '@/src/lib/gymTime';
import { NAME_FOR_FAMILIES_MAX, refusalForNameForFamilies, suggestNameForFamilies } from '@/src/shared/nameForFamilies';

const SAVE_DEADLINE_MS = 15_000;

/** What the last save did. It names the athlete: another may be open when it lands. */
export interface NameForFamiliesOutcome {
  ok: boolean;
  message: string;
  /**
   * Set when saved: what was written ('' when taken away), with the server's
   * time. The page says `message` only while its newest read shows exactly this.
   */
  saved?: { athleteId: string; recordedName: string; name: string; confirmedAt: string | null };
}

export interface NameForFamiliesFieldProps {
  athleteId: string;
  /** The recorded name as stored, not as the form above currently reads. */
  recordedName: string;
  confirmedName: string | null;
  confirmedAt: string | null;
  /** Shown under the button. The page keeps it, so it outlasts a switch of athlete. */
  outcome: NameForFamiliesOutcome | null;
  /** null when a save starts, then what happened; resolves once the page has read the record again. */
  onOutcome: (outcome: NameForFamiliesOutcome | null) => void | Promise<void>;
}

/**
 * The name other families see for one athlete (WORK ITEM FAMILY-NAME-1 PR b;
 * Jason 2026-12-26: "prefilled First + last initial, which staff confirm once").
 * The suggestion is only the box's starting text: nothing is saved, and
 * families see no name, until the button is pressed. The page keys this by
 * athlete and recorded name, so it never carries text over to another. A save
 * does not remount it: the button keeps the keyboard's focus.
 */
export default function NameForFamiliesField({
  athleteId, recordedName, confirmedName, confirmedAt, outcome, onOutcome,
}: NameForFamiliesFieldProps) {
  const id = useId();
  const [draft, setDraft] = useState(confirmedName ?? suggestNameForFamilies(recordedName));
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const name = draft.trim();
  const idle = name === (confirmedName ?? '');

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current || idle) return;
    const notSaved = (why: string) => ({ ok: false, message: `The name other families see for ${recordedName} was not saved. ${why}` });
    const refusal = name ? refusalForNameForFamilies(name, recordedName) : null;
    if (refusal) {
      void onOutcome(notSaved(refusal));
      return;
    }
    busyRef.current = true;
    setBusy(true);
    void onOutcome(null);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SAVE_DEADLINE_MS);
    let result: NameForFamiliesOutcome = {
      ok: false,
      message: `It is not known whether the name other families see for ${recordedName} was saved. Check it above before trying again.`,
    };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athletes/name-for-families`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ athlete_id: athleteId, name, recorded_name: recordedName, shown_name: confirmedName }),
        signal: controller.signal,
      });
      if (response.ok) {
        const body = (await response.json()) as { confirmed_at?: string | null };
        result = {
          ok: true,
          saved: { athleteId, recordedName, name, confirmedAt: body.confirmed_at ?? null },
          message: name
            ? `Other families now see ${recordedName} as "${name}"`
            : `Other families no longer see a name for ${recordedName}.`,
        };
      } else if (response.status < 500) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        result = notSaved(body.error || 'It was refused.');
      }
    } catch {
      // The connection dropped or the deadline passed: not known, as worded above.
    } finally {
      clearTimeout(timer);
    }
    try {
      await onOutcome(result);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="mat-leather space-y-[var(--s4)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]">
      <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Name other families see</h2>
      <p className="t-body">
        When this athlete is paired up with another, the other athlete&apos;s family sees this name. Use the first name
        and last initial. Changing the full name above clears it, and it has to be confirmed again.
      </p>
      <p className="t-body" data-testid="name-for-families-state">
        {confirmedName
          ? `Confirmed${confirmedAt ? ` ${formatGymDateShort(confirmedAt)}` : ''}. Other families see "${confirmedName}"`
          : 'Not confirmed. Other families see "your partner", with no name.'}
      </p>
      <div className="field">
        <label htmlFor={id} className="t-label">Name other families see</label>
        <input
          id={id}
          type="text"
          autoComplete="off"
          maxLength={NAME_FOR_FAMILIES_MAX}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          className="input"
        />
      </div>
      <button type="submit" aria-disabled={busy || idle} className="btn w-full">
        {busy ? 'Saving…'
          : idle ? (confirmedName ? 'Confirmed' : 'Type a name to confirm')
            : name ? 'Confirm this name' : 'Take the name away'}
      </button>
      <p role="status" className={outcome && !outcome.ok ? 't-body font-semibold text-[color:var(--restricted-ink)]' : 't-body'} data-testid="name-for-families-outcome">
        {outcome ? `${outcome.ok ? '' : '▲ '}${outcome.message}` : ''}
      </p>
    </form>
  );
}
