'use client';

import { type FormEvent, useEffect, useId, useRef, useState } from 'react';

import { type AddedBehaviourName, BetterWhenPicker } from '@/components/BehaviourNameAdd';
import { apiBase } from '@/lib/apiBase';

// WHICH WAY IS BETTER, for the name picked in the sampled window's list (SIA-22). It says what is stored,
// "not said yet" included, and any staff member the route admits can say it or correct it. It sends
// PATCH /api/pilot/coach/behaviour-keys; a refusal is shown as the route says it.

export default function BehaviourNameDirection({ name, busy, onBusy, onSaved }: {
  name: AddedBehaviourName;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onSaved: (name: AddedBehaviourName) => Promise<void>;
}) {
  const [better, setBetter] = useState('');
  const [message, setMessage] = useState('');
  const id = useId();
  // Another name may be picked, or the panel hidden, while a save is out: that answer is dropped.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    onBusy(true);
    setMessage('Saving…');
    const unknown = 'It is not known whether that was saved. It is safe to save it again.';
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/behaviour-keys`, {
        method: 'PATCH', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ behaviourKey: name.behaviour_key, improvementDirection: better }),
      });
      const body = (await response.json().catch(() => null)) as { key?: AddedBehaviourName; error?: unknown } | null;
      if (!alive.current) return;
      if (response.ok && body?.key) {
        await onSaved(body.key);
        setBetter('');
        setMessage('Saved.');
      } else if (response.status >= 400 && response.status < 500) {
        setMessage(`Not saved: ${typeof body?.error === 'string' ? body.error : `the server answered ${response.status}`}`);
      } else {
        setMessage(unknown);
      }
    } catch {
      setMessage(unknown);
    } finally {
      onBusy(false);
    }
  };

  const stored = name.improvement_direction;
  return (
    <form className="flex flex-wrap items-end gap-[var(--s3)]" aria-label={`Which way is better for ${name.label}`} onSubmit={(event) => void save(event)}>
      <p className="basis-full">{stored
        ? `${name.label}: better when it shows ${stored === 'decrease' ? 'less often' : 'more often'}.`
        : `${name.label}: nobody has said yet whether it is better when it shows less often or more often.`}</p>
      <BetterWhenPicker id={`${id}-better`} value={better} busy={busy} onPick={setBetter} />
      <button type="submit" className="btn btn--tap btn--ghost" disabled={busy} aria-busy={busy}>{stored ? 'Change it' : 'Save it'}</button>
      <p role="status" className="basis-full">{message}</p>
    </form>
  );
}
