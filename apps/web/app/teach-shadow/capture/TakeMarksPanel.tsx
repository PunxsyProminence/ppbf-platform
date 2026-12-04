"use client";

import { useEffect, useState } from 'react';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateShort } from '@/lib/gymTime';

/*
 * WHO IS IN THIS TAKE (lane PUNCH-1, PR 2a; plan #2390 item 2).
 *
 * Fighter 1, Fighter 2 and the adults-only confirmation, for one take. Shown
 * only when the session payload says marks_available. It GATES NOTHING:
 * recording, attaching and labelling work the same with every mark unset
 * (OD-2026-09-28-006). No warning text and nothing about minors (L1).
 *
 * NO NAMES (Q7 A). A boxer is a letter the server gives ("Boxer A") and the
 * date it was last filmed: no faces, no counts, nowhere to type a name.
 *
 * EVERY SAVE SAYS WHAT THIS SCREEN SHOWED (`shown`). If another phone changed
 * the marks since, the server refuses with 409 and the take is re-read, so a
 * stale screen cannot overwrite a newer mark.
 *
 * "Same as last take" copies the marks this page last saw on the take before
 * (Q2 A: nothing carries over by itself; the copy is the coach's own tap).
 *
 * Fighter 2 empty is stored as no second boxer, so once Fighter 1 is set it
 * reads "No one else"; before that it reads "Not marked" and waits for
 * Fighter 1 (the database holds Fighter 2 to needing Fighter 1).
 */

export interface TakeBoxerWire {
  boxerGroupId: string;
  label: string;
}

export interface TakeMarksWire {
  fighter1: TakeBoxerWire | null;
  fighter2: TakeBoxerWire | null;
  adultsOnlyConfirmedAt: string | null;
}

interface BoxerOption {
  boxer_group_id: string;
  label: string;
  last_filmed_at: string | null;
}

interface MarksChange {
  fighter1: string | null;
  fighter2: string | null;
  adultsOnly: boolean;
}

const NOT_MARKED = '';

export function sameMarks(a: TakeMarksWire, b: TakeMarksWire): boolean {
  return (
    (a.fighter1?.boxerGroupId ?? null) === (b.fighter1?.boxerGroupId ?? null) &&
    (a.fighter2?.boxerGroupId ?? null) === (b.fighter2?.boxerGroupId ?? null) &&
    (a.adultsOnlyConfirmedAt !== null) === (b.adultsOnlyConfirmedAt !== null)
  );
}

function optionText(boxer: BoxerOption): string {
  const filmed = boxer.last_filmed_at ? formatGymDateShort(boxer.last_filmed_at) : null;
  return filmed ? `${boxer.label} · last filmed ${filmed}` : `${boxer.label} · not filmed yet`;
}

export default function TakeMarksPanel({
  captureTakeId,
  marks,
  lastTakeMarks,
  disabled,
  onSaved,
  onStale,
}: {
  captureTakeId: string;
  marks: TakeMarksWire;
  lastTakeMarks: TakeMarksWire | null;
  disabled: boolean;
  onSaved: (marks: TakeMarksWire) => void;
  onStale: () => void;
}) {
  const [boxers, setBoxers] = useState<BoxerOption[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  // The gym's boxers, read once when the panel opens; an answer after it closes counts for nothing.
  useEffect(() => {
    let closed = false;
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/teach-shadow/boxer-groups`, { credentials: 'include' });
        const payload = (await response.json().catch(() => ({}))) as { boxers?: BoxerOption[] };
        if (!response.ok) throw new Error('refused');
        if (!closed) setBoxers(Array.isArray(payload.boxers) ? payload.boxers : []);
      } catch {
        if (closed) return;
        setBoxers([]);
        setMessage('The list of boxers could not be read. Reload the page to try again.');
      }
    })();
    return () => {
      closed = true;
    };
  }, []);

  async function save(change: MarksChange) {
    setSaving(true);
    setMessage('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/video/capture-session`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_take_marks',
          capture_take_id: captureTakeId,
          fighter_1: change.fighter1,
          fighter_2: change.fighter2,
          adults_only: change.adultsOnly,
          shown: {
            fighter_1: marks.fighter1?.boxerGroupId ?? null,
            fighter_2: marks.fighter2?.boxerGroupId ?? null,
            adults_only_confirmed: marks.adultsOnlyConfirmedAt !== null,
          },
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { marks?: TakeMarksWire; error?: string };
      if (response.status === 409) {
        setMessage(payload.error || 'These marks were changed on another screen. They have been re-read.');
        onStale();
        return;
      }
      if (!response.ok || !payload.marks) throw new Error(payload.error || 'The marks could not be saved.');
      onSaved(payload.marks);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The marks could not be saved.');
    } finally {
      setSaving(false);
    }
  }

  async function newBoxer(slot: 'fighter1' | 'fighter2') {
    setSaving(true);
    setMessage('');
    let created: BoxerOption | null = null;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/teach-shadow/boxer-groups`, {
        method: 'POST',
        credentials: 'include',
      });
      const payload = (await response.json().catch(() => ({}))) as { boxer?: BoxerOption; error?: string };
      if (!response.ok || !payload.boxer) throw new Error(payload.error || 'A new boxer could not be added.');
      created = payload.boxer;
      setBoxers((current) => [...(current ?? []), payload.boxer as BoxerOption]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'A new boxer could not be added.');
    } finally {
      setSaving(false);
    }
    if (created) await save(changeWith(slot, created.boxer_group_id));
  }

  function current(): MarksChange {
    return {
      fighter1: marks.fighter1?.boxerGroupId ?? null,
      fighter2: marks.fighter2?.boxerGroupId ?? null,
      adultsOnly: marks.adultsOnlyConfirmedAt !== null,
    };
  }

  function changeWith(slot: 'fighter1' | 'fighter2', boxerGroupId: string | null): MarksChange {
    const next = current();
    if (slot === 'fighter1') {
      next.fighter1 = boxerGroupId;
      // Fighter 2 needs Fighter 1 and is a different boxer.
      if (boxerGroupId === null || next.fighter2 === boxerGroupId) next.fighter2 = null;
    } else {
      next.fighter2 = boxerGroupId;
    }
    return next;
  }

  const locked = disabled || saving || boxers === null;
  const fighter1Id = marks.fighter1?.boxerGroupId ?? NOT_MARKED;
  const fighter2Id = marks.fighter2?.boxerGroupId ?? NOT_MARKED;
  const confirmed = marks.adultsOnlyConfirmedAt !== null;
  const known = boxers ?? [];
  // A boxer on the take that the list does not have yet still shows by its letter.
  const withMarked = (id: string, label: string | undefined) =>
    id && label && !known.some((boxer) => boxer.boxer_group_id === id)
      ? [...known, { boxer_group_id: id, label, last_filmed_at: null }]
      : known;
  const offerSameAsLast = lastTakeMarks !== null && lastTakeMarks.fighter1 !== null && !sameMarks(lastTakeMarks, marks);

  return (
    <div
      data-surface="kiosk"
      data-testid="take-marks"
      className="mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]"
    >
      <h2 className="t-eyebrow">Who is in this take</h2>

      <label className="t-eyebrow mt-[var(--s3)] flex flex-col gap-[var(--s2)]">
        Fighter 1
        <select
          className="input"
          value={fighter1Id}
          disabled={locked}
          onChange={(event) => void save(changeWith('fighter1', event.target.value || null))}
        >
          <option value={NOT_MARKED}>Not marked</option>
          {withMarked(fighter1Id, marks.fighter1?.label).map((boxer) => (
            <option key={boxer.boxer_group_id} value={boxer.boxer_group_id}>{optionText(boxer)}</option>
          ))}
        </select>
      </label>
      <button type="button" className="btn btn--ghost mt-[var(--s2)]" disabled={locked} onClick={() => void newBoxer('fighter1')}>
        <span aria-hidden="true">＋ </span>New boxer as Fighter 1
      </button>

      <label className="t-eyebrow mt-[var(--s4)] flex flex-col gap-[var(--s2)]">
        Fighter 2
        <select
          className="input"
          value={fighter2Id}
          disabled={locked || !marks.fighter1}
          onChange={(event) => void save(changeWith('fighter2', event.target.value || null))}
        >
          <option value={NOT_MARKED}>{marks.fighter1 ? 'No one else' : 'Not marked'}</option>
          {withMarked(fighter2Id, marks.fighter2?.label)
            .filter((boxer) => boxer.boxer_group_id !== fighter1Id)
            .map((boxer) => (
              <option key={boxer.boxer_group_id} value={boxer.boxer_group_id}>{optionText(boxer)}</option>
            ))}
        </select>
      </label>
      {marks.fighter1 ? (
        <button type="button" className="btn btn--ghost mt-[var(--s2)]" disabled={locked} onClick={() => void newBoxer('fighter2')}>
          <span aria-hidden="true">＋ </span>New boxer as Fighter 2
        </button>
      ) : (
        <p className="t-body mt-[var(--s2)]">Pick Fighter 1 first.</p>
      )}

      <fieldset className="mt-[var(--s4)]">
        <legend className="t-eyebrow">Everyone you can see in this take is an adult</legend>
        <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s3)]">
          <button
            type="button"
            className={confirmed ? 'btn' : 'btn btn--ghost'}
            aria-pressed={confirmed}
            disabled={locked || confirmed}
            onClick={() => void save({ ...current(), adultsOnly: true })}
          >
            <span aria-hidden="true">{confirmed ? '● ' : '○ '}</span>Yes
          </button>
          <button
            type="button"
            className={confirmed ? 'btn btn--ghost' : 'btn'}
            aria-pressed={!confirmed}
            disabled={locked || !confirmed}
            onClick={() => void save({ ...current(), adultsOnly: false })}
          >
            <span aria-hidden="true">{confirmed ? '○ ' : '● '}</span>Not confirmed
          </button>
        </div>
      </fieldset>

      {offerSameAsLast && lastTakeMarks ? (
        <button
          type="button"
          className="btn btn--ghost mt-[var(--s4)]"
          disabled={locked}
          onClick={() =>
            void save({
              fighter1: lastTakeMarks.fighter1?.boxerGroupId ?? null,
              fighter2: lastTakeMarks.fighter2?.boxerGroupId ?? null,
              adultsOnly: lastTakeMarks.adultsOnlyConfirmedAt !== null,
            })
          }
        >
          <span aria-hidden="true">↺ </span>Same as last take
        </button>
      ) : null}

      <p role="status" className="t-body mt-[var(--s3)]" data-testid="take-marks-status">
        {saving ? 'Saving…' : message}
      </p>
    </div>
  );
}
