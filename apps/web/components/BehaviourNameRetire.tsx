'use client';

import { useEffect, useId, useRef, useState } from 'react';

import type { AddedBehaviourName } from '@/components/BehaviourNameAdd';
import { apiBase } from '@/lib/apiBase';

// RETIRE A BEHAVIOUR NAME (SIA-01), beside where one is added. It sends PATCH
// /api/pilot/coach/behaviour-keys {behaviourKey, status: 'retired'} and nothing else: the route
// decides who may and whether now, and its refusal is shown as it says it. Retiring cannot be undone,
// so it is asked twice, and the question is about one name: picking another puts it away. A save with
// no readable answer can be sent again: a name already retired is answered as it stands.
//
// Each press takes its own button away, so focus is put somewhere each time: on "Keep it" when asked
// (its warning read out with it), back on the button it came from, or on the words saying what happened.

const UNKNOWN = 'It is not known whether the name was retired. Trying again is safe.';

export default function BehaviourNameRetire<Name extends AddedBehaviourName>({ name, shownAs, busy, onBusy, onRetired, onListMoved, onUncertain, unconfirmed }: {
  /** The active name picked for the next window; none when the gym has none. */
  name: Name | undefined;
  shownAs: (name: Name) => string;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onRetired: (name: AddedBehaviourName) => Promise<unknown>;
  /** What is stored may not be what the list held here says: read it again. */
  onListMoved: () => Promise<unknown>;
  /** It is not known what was stored: the list is not to be trusted. */
  onUncertain: () => void;
  /** The list is not to be trusted; once it is read again, it says whether the name was retired. */
  unconfirmed: boolean;
}) {
  const [asking, setAsking] = useState('');
  // The words, and the name they are about. They stay until the next press: a read that moves the picker on
  // by itself must not take a refusal with it, so under another name they say which one they mean.
  const [said, setSaid] = useState({ words: '', about: '', aboutShown: '' });
  const warningId = useId();
  const triggerButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  // The button to focus once it is on screen.
  const focusNext = useRef<'trigger' | 'keep' | null>(null);
  useEffect(() => {
    if (!focusNext.current) return;
    (focusNext.current === 'keep' ? keepButton : triggerButton).current?.focus();
    focusNext.current = null;
  });
  // Another name picked: the question about the last one is put away, not kept for when it is picked again.
  if (asking && asking !== name?.behaviour_key) setAsking('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const retire = async (behaviourKey: string, shown: string) => {
    const say = (words: string) => setSaid({ words, about: behaviourKey, aboutShown: shown });
    // Before the button goes: the status is always on screen.
    status.current?.focus();
    onBusy(true);
    setAsking('');
    say('Saving…');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/behaviour-keys`, {
        method: 'PATCH', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ behaviourKey, status: 'retired' }),
      });
      const body = (await response.json().catch(() => null)) as { key?: Partial<AddedBehaviourName>; error?: unknown } | null;
      // This save's answer only when it is this name's row, retired. Any other 2xx is an unknown outcome.
      const retired = response.ok && body?.key?.behaviour_key === behaviourKey && body.key.status === 'retired'
        && typeof body.key.label === 'string' ? (body.key as AddedBehaviourName) : null;
      const refused = response.status >= 400 && response.status < 500;
      if (!retired && !refused) onUncertain();
      if (!alive.current) {
        if (retired || (refused && response.status !== 400)) await onListMoved();
        return;
      }
      if (retired) {
        // No `about`: these words name the name themselves.
        setSaid({ words: `Retired: ${retired.label}`, about: '', aboutShown: '' });
        await onRetired(retired);
      } else if (refused) {
        say(`Not retired: ${typeof body?.error === 'string' ? body.error : `the server answered ${response.status}`}`);
        if (response.status !== 400) await onListMoved();
      } else {
        say(UNKNOWN);
      }
    } catch {
      onUncertain();
      say(UNKNOWN);
    } finally {
      // Released even when this control has gone: the flag belongs to the panel.
      onBusy(false);
    }
  };

  // "Not known" goes once the list has been read again: the list then says. Dropped for good, so that a
  // later doubt about something else does not bring it back.
  if (said.words === UNKNOWN && !unconfirmed) setSaid({ words: '', about: '', aboutShown: '' });
  const named = said.about !== '' && said.about !== name?.behaviour_key ? `${said.aboutShown}: ${said.words}` : said.words;

  return (
    <div className="space-y-[var(--s2)]">
      {name && asking !== name.behaviour_key ? (
        <button ref={triggerButton} type="button" className="btn btn--tap btn--ghost" disabled={busy} aria-busy={busy}
          onClick={() => { focusNext.current = 'keep'; setSaid({ words: '', about: '', aboutShown: '' }); setAsking(name.behaviour_key); }}>
          Retire this name<span className="sr-only">{` (${shownAs(name)})`}</span>
        </button>
      ) : null}
      {name && asking === name.behaviour_key ? (
        <div role="group" aria-label="Retire this name" aria-describedby={warningId} className="space-y-[var(--s2)]">
          <p id={warningId}>{`Retire ${shownAs(name)} for the whole gym? No new window, tap or report can be filed under it, and filed reports cannot be corrected. Reports already filed are kept. Test plans that name it stay active and can still be started, but get no new reports on it. This cannot be undone. Adding the same words again makes a new name with no reports.`}</p>
          <div className="flex flex-wrap gap-[var(--s4)]">
            <button type="button" className="btn btn--tap" disabled={busy} aria-busy={busy} aria-describedby={warningId}
              onClick={() => void retire(name.behaviour_key, shownAs(name))}>
              Yes, retire it<span className="sr-only">{` (${shownAs(name)})`}</span>
            </button>
            <button ref={keepButton} type="button" className="btn btn--tap btn--ghost" disabled={busy} aria-describedby={warningId}
              onClick={() => { focusNext.current = 'trigger'; setAsking(''); }}>
              Keep it<span className="sr-only">{` (${shownAs(name)})`}</span>
            </button>
          </div>
        </div>
      ) : null}
      <p ref={status} role="status" tabIndex={-1}>{named}</p>
    </div>
  );
}
