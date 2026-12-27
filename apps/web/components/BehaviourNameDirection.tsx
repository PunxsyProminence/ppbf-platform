'use client';

import { type FormEvent, useEffect, useId, useRef, useState } from 'react';

import { type AddedBehaviourName, BetterWhenPicker, storedRow } from '@/components/BehaviourNameAdd';
import { apiBase } from '@/lib/apiBase';

// WHICH WAY IS BETTER, for the name picked in the sampled window's list (SIA-22). It says what is stored,
// "not said yet" included, and any staff member the route admits can say it or correct it. It sends
// PATCH /api/pilot/coach/behaviour-keys with what this screen showed, so an answer another coach gave since
// is never overwritten unseen: the route refuses it, and the list is read again.

// The route's words for a retired name (behaviourObservations.ts setBehaviourKeyDirection).
const RETIRED = 'That behaviour name is retired.';

export default function BehaviourNameDirection({ name, shownAs, unconfirmed, busy, onBusy, onSaved, onListMoved, onUncertain, onReadAgain, onRetiredElsewhere }: {
  name: AddedBehaviourName;
  /** The name as the list shows it: the same words under two skills are two names. */
  shownAs: string;
  /** What is stored may have changed since the list was read: what the list says is not shown as stored. */
  unconfirmed: boolean;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onSaved: (name: AddedBehaviourName) => Promise<unknown>;
  /** What is stored may not be what the list held here says: read it again. */
  onListMoved: () => Promise<unknown>;
  /** It is not known what was stored, and a read now could still miss it: the coach asks for it. */
  onUncertain: () => void;
  /** The coach asks for the list again; answers whether it was read. */
  onReadAgain: () => Promise<boolean>;
  /** The save was refused because the name is retired: these words outlive this control. */
  onRetiredElsewhere: (words: string) => void;
}) {
  const [better, setBetter] = useState('');
  const [message, setMessage] = useState('');
  const id = useId();
  // The panel can be hidden while a save is out: that answer is dropped, and an open list is read again.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const readAgain = async () => {
    if (await onReadAgain()) setMessage('');
  };

  const stored = name.improvement_direction;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    onBusy(true);
    setMessage('Saving…');
    const unknown = 'It is not known whether that was saved. Read it again to see what is stored.';
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/behaviour-keys`, {
        method: 'PATCH', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ behaviourKey: name.behaviour_key, from: stored ?? null, improvementDirection: better }),
      });
      const body = (await response.json().catch(() => null)) as { key?: AddedBehaviourName; error?: unknown } | null;
      const row = response.ok ? storedRow(body?.key) : null;
      const answered = row?.behaviour_key === name.behaviour_key ? row : null;
      const refused = response.status >= 400 && response.status < 500;
      if (!answered && !refused) onUncertain();
      if (!alive.current) {
        if (answered || (refused && response.status !== 400)) await onListMoved();
        return;
      }
      if (answered) {
        await onSaved(answered);
        setBetter('');
        setMessage('Saved.');
      } else if (refused) {
        const words = `Not saved: ${typeof body?.error === 'string' ? body.error : `the server answered ${response.status}`}`;
        // A retired name leaves the picker on the next read, and this control with it: the panel says it instead.
        if (body?.error === RETIRED) {
          setMessage('');
          onRetiredElsewhere(words);
        } else {
          setMessage(words);
        }
        if (response.status !== 400) await onListMoved();
      } else {
        setMessage(unknown);
      }
    } catch {
      onUncertain();
      setMessage(unknown);
    } finally {
      onBusy(false);
    }
  };

  return (
    <form className="flex flex-wrap items-end gap-[var(--s3)]" aria-label={`Which way is better for ${shownAs}`} onSubmit={(event) => void save(event)}>
      <p id={`${id}-stored`} className="basis-full">{unconfirmed
        ? `${shownAs}: what is stored is not known just now.`
        : stored ? `${shownAs}: better when it shows ${stored === 'decrease' ? 'less often' : 'more often'}.`
          : `${shownAs}: nobody has said yet whether it is better when it shows less often or more often.`}</p>
      {unconfirmed ? (
        <button type="button" className="btn btn--tap btn--ghost" disabled={busy} aria-busy={busy} onClick={() => void readAgain()}>Read it again</button>
      ) : (
        <>
          <BetterWhenPicker id={`${id}-better`} value={better} busy={busy} about={shownAs} describedBy={`${id}-stored`} onPick={(value) => {
            setBetter(value);
            // "Saved." was about the last answer, not this one.
            setMessage('');
          }} />
          <button type="submit" className="btn btn--tap btn--ghost" disabled={busy} aria-busy={busy}>{stored ? 'Change it' : 'Save it'}</button>
        </>
      )}
      <p role="status" className="basis-full">{message}</p>
    </form>
  );
}
