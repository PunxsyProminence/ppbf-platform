'use client';

import { useState } from 'react';

import { leaveLabelling, startLabellingMode } from './labellingModeClient';
import { isOrganizationAdminSessionRole, usePilotSession } from './usePilotSession';

/**
 * "Start labelling mode" on Teach Shadow (PUNCH-1 4b; 4b-Q1 A, 7431777214).
 * Drawn for coaches and organization admins only: the roles POST
 * labelling-mode admits (requireAnnotator; OD-2026-10-03-001 H1). The server
 * checks again: this only decides what is drawn.
 *
 * Starting signs this device out of the full app and makes it a labelling
 * tablet for 60 minutes (H7), then loads the hand-over screen as a new
 * document.
 */
export default function StartLabellingModePanel() {
  const session = usePilotSession();
  if (session.loading || !(session.role === 'coach' || isOrganizationAdminSessionRole(session.role))) {
    return null;
  }
  return <StartLabellingModeForm />;
}

function StartLabellingModeForm() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function start() {
    setBusy(true);
    setError('');
    const result = await startLabellingMode();
    if (result.ok) {
      leaveLabelling('/teach-shadow/labelling');
      return;
    }
    setBusy(false);
    setError(result.error ?? 'Could not start labelling mode. Try again.');
  }

  return (
    <section className="mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]">
      <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Labelling Tablet</h2>
      <p className="t-body mt-[var(--s3)] max-w-3xl">
        Turn this device into a labelling tablet for the next 60 minutes. You are signed out of the full app here,
        and the device can only label clips. Coaches hand it over by picking their name and entering their
        labelling PIN.
      </p>
      {error && (
        <p role="alert" className="t-body mt-[var(--s3)] text-[color:var(--restricted-ink)]">{error}</p>
      )}
      <button
        type="button"
        className="btn mt-[var(--s4)] min-h-[var(--tap)] disabled:opacity-50"
        disabled={busy}
        onClick={() => void start()}
      >
        {busy ? 'Starting…' : '▶ Start labelling mode'}
      </button>
    </section>
  );
}
