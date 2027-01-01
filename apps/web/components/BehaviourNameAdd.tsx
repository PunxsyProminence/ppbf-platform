'use client';

import { type FormEvent, useEffect, useId, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';

// ADD A BEHAVIOUR NAME, from the sampled window's list (A-004; OD-2026-10-17-022 ruling 1: coaches
// "pick from the list or add a new name there"). It posts to POST /api/pilot/coach/behaviour-keys
// and nothing else: the route decides who may add and what a name and its skill must be, and its
// refusal is shown as it says it. The skills offered are the codes the route's GET gave. No skill is
// picked for the coach, and neither is which way is better, which the lesson engine needs (SIA-22). A save with no readable answer can be sent again: the writer gives back the
// name already there for the same words under the same skill (createBehaviourKey).

export type BetterWhen = 'decrease' | 'increase';
export interface AddedBehaviourName { behaviour_key: string; label: string; status: string; improvement_direction?: BetterWhen | null }

/** A save's answer counts as what is stored only when it says which name and which way. */
export function storedRow(key: Partial<AddedBehaviourName> | null | undefined): AddedBehaviourName | null {
  return typeof key?.behaviour_key === 'string' && (key.improvement_direction === 'decrease' || key.improvement_direction === 'increase')
    ? key as AddedBehaviourName : null;
}

/**
 * An add's answer is this add's only when it is a whole, active row for the same skill, way and words, matched
 * as the writer matches them (createBehaviourKey: lower(btrim(label))). Any other 2xx is an unknown outcome.
 */
function addedRow(
  key: (Partial<AddedBehaviourName> & { skill_id?: unknown }) | null | undefined,
  sent: { label: string; skillId: string; better: string },
): AddedBehaviourName | null {
  const row = storedRow(key);
  return row && typeof row.label === 'string' && row.label.trim() !== '' && row.status === 'active' && row.improvement_direction === sent.better
    && key?.skill_id === sent.skillId && row.label.trim().toLowerCase() === sent.label.trim().toLowerCase() ? row : null;
}

const UNKNOWN = 'It is not known whether the name was added. Saving it again will not add it twice.';

/** Which way is better, asked in one set of words wherever it is asked. Nothing is picked for the coach. */
export function BetterWhenPicker({ id, value, busy, onPick, about, describedBy }: {
  id: string; value: string; busy: boolean; onPick: (value: string) => void;
  /** The name it is about, for a screen reader: two of these can be on one screen. */
  about: string;
  /** The id of the words that say what is stored, read out with the picker. */
  describedBy?: string;
}) {
  return (
    <div className="flex flex-col"><label htmlFor={id}>Better when it shows<span className="sr-only">{` (${about})`}</span></label>
      <select id={id} className="select input--kiosk" value={value} disabled={busy} aria-describedby={describedBy} onChange={(event) => onPick(event.target.value)}>
        <option value="">Pick one</option>
        <option value="decrease">Less often (a fault)</option>
        <option value="increase">More often (a skill)</option>
      </select>
    </div>
  );
}

export default function BehaviourNameAdd({ skillCodes, busy, onBusy, onAdded, onListMoved, onUncertain, unconfirmed }: {
  skillCodes: string[];
  // The panel's own busy flag: while a name is saving, no window is opened or joined on the old list
  // and nothing typed or picked can be replaced by the answer.
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onAdded: (name: AddedBehaviourName) => Promise<unknown>;
  /** What is stored may not be what the list held here says: read it again. */
  onListMoved: () => Promise<unknown>;
  /** It is not known what was stored, and a read now could still miss it: the list is not to be trusted. */
  onUncertain: () => void;
  /** The list is not to be trusted; once it is read again, it says whether the name was added. */
  unconfirmed: boolean;
}) {
  const [shown, setShown] = useState(false);
  const [label, setLabel] = useState('');
  const [skillId, setSkillId] = useState('');
  const [better, setBetter] = useState('');
  const [message, setMessage] = useState('');
  const id = useId();
  // The panel this form sits on can be hidden or moved on while a save is out: that answer is dropped.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    onBusy(true);
    setMessage('Saving…');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/behaviour-keys`, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label, skillId, improvementDirection: better }),
      });
      const body = (await response.json().catch(() => null)) as { key?: AddedBehaviourName; error?: unknown } | null;
      const answered = response.ok ? addedRow(body?.key, { label, skillId, better }) : null;
      const refused = response.status >= 400 && response.status < 500;
      if (!answered && !refused) onUncertain();
      if (!alive.current) {
        if (answered || (refused && response.status !== 400)) await onListMoved();
        return;
      }
      if (answered) {
        await onAdded(answered);
        setLabel('');
        setBetter('');
        // "Saved", not "Added": the writer may answer with the name that was already there.
        setMessage(`Saved: ${answered.label}`);
      } else if (refused) {
        setMessage(`Not added: ${typeof body?.error === 'string' ? body.error : `the server answered ${response.status}`}`);
        if (response.status !== 400) await onListMoved();
      } else {
        setMessage(UNKNOWN);
      }
    } catch {
      onUncertain();
      setMessage(UNKNOWN);
    } finally {
      // Released even when this form has gone: the flag belongs to the panel.
      onBusy(false);
    }
  };

  return (
    <div className="space-y-[var(--s3)]">
      <button type="button" className="btn btn--tap btn--ghost" aria-expanded={shown} aria-controls={`${id}-add`}
        onClick={() => setShown(!shown)}>
        Add a behaviour name
      </button>
      {shown ? (
        <form id={`${id}-add`} aria-label="Add a behaviour name" className="flex flex-wrap items-end gap-[var(--s3)]" onSubmit={(event) => void save(event)}>
          <div className="flex flex-col"><label htmlFor={`${id}-label`}>New behaviour name</label>
            <input id={`${id}-label`} className="input input--kiosk" type="text" value={label} readOnly={busy}
              onChange={(event) => setLabel(event.target.value)} />
          </div>
          <div className="flex flex-col"><label htmlFor={`${id}-skill`}>Skill</label>
            <select id={`${id}-skill`} className="select input--kiosk" value={skillId} disabled={busy}
              onChange={(event) => setSkillId(event.target.value)}>
              <option value="">Pick a skill</option>
              {skillCodes.map((code) => <option key={code} value={code}>{code}</option>)}
            </select>
          </div>
          <BetterWhenPicker id={`${id}-better`} value={better} busy={busy} onPick={setBetter} about="the new name" />
          <button type="submit" className="btn btn--tap" disabled={busy} aria-busy={busy}>Save the name</button>
        </form>
      ) : null}
      <p role="status">{message === UNKNOWN && !unconfirmed ? '' : message}</p>
    </div>
  );
}
