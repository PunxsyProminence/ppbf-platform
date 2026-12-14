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
 * A CONFIRMATION GOES WITH THE PEOPLE IT WAS MADE ABOUT (plan #2390 item 1b).
 * A save that changes who is in the take sends "not confirmed", so the coach
 * taps Yes again for the new people; only the same people, in either order,
 * keep it (the rule `setTakeMarks` applies to the stored time).
 *
 * Fighter 2 empty is stored as no second boxer. On a solo take (shadowboxing,
 * heavy bag) it reads "No one else" once Fighter 1 is set; on any other take
 * it reads "Not marked", because the database cannot tell "no one else" from
 * "not marked" there (plan item 2: every unset mark reads "Not marked").
 * Before Fighter 1 is set, Fighter 2 waits for it (the database holds
 * Fighter 2 to needing Fighter 1).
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
  /** Undefined only for a boxer on the take that the list does not have yet. */
  last_filmed_at: string | null | undefined;
}

interface MarksChange {
  fighter1: string | null;
  fighter2: string | null;
  adultsOnly: boolean;
}

const NOT_MARKED = '';

/** How long the boxer list may take before the panel says it could not be read. */
export const BOXER_LIST_READ_MS = 6000;

/** Training contexts with one person in frame (plan #2390 item 2). */
const SOLO_CONTEXTS: ReadonlySet<string> = new Set(['shadowboxing', 'heavy_bag']);

const STALE_MESSAGE = 'These marks were changed on another screen. They have been read again.';

export function sameMarks(a: TakeMarksWire, b: TakeMarksWire): boolean {
  return (
    (a.fighter1?.boxerGroupId ?? null) === (b.fighter1?.boxerGroupId ?? null) &&
    (a.fighter2?.boxerGroupId ?? null) === (b.fighter2?.boxerGroupId ?? null) &&
    (a.adultsOnlyConfirmedAt !== null) === (b.adultsOnlyConfirmedAt !== null)
  );
}

function optionText(boxer: BoxerOption): string {
  // A boxer on the take that the list does not have yet: its letter only.
  if (boxer.last_filmed_at === undefined) return boxer.label;
  const filmed = boxer.last_filmed_at ? formatGymDateShort(boxer.last_filmed_at) : null;
  return filmed ? `${boxer.label} · last filmed ${filmed}` : `${boxer.label} · not filmed yet`;
}

/** The people on a take, in either order: what a confirmation was made about. */
function samePeople(a: MarksChange, b: MarksChange): boolean {
  const people = (change: MarksChange) =>
    [change.fighter1, change.fighter2].filter((id) => id !== null).sort().join(' ');
  return people(a) === people(b);
}

export default function TakeMarksPanel({
  captureTakeId,
  trainingContext,
  marks,
  lastTakeMarks,
  disabled,
  onSaved,
  onStale,
  openTakeOnly = false,
}: {
  captureTakeId: string;
  trainingContext: string;
  marks: TakeMarksWire;
  lastTakeMarks: TakeMarksWire | null;
  disabled: boolean;
  onSaved: (marks: TakeMarksWire) => void;
  /** `closedWords`: the server's sentence when the take had closed. The
   * re-read moves this panel to the new take, so the page shows it. */
  onStale: (closedWords?: string) => void;
  /** The capture screen's panel: a take that has closed since it was read is
   * refused rather than marked (WRONGREC-1 PR c). The cut screen leaves this
   * off and marks closed takes as before (PUNCH-1 Q3 A). */
  openTakeOnly?: boolean;
}) {
  const [boxers, setBoxers] = useState<BoxerOption[] | null>(null);
  const [listUnread, setListUnread] = useState(false);
  const [listTry, setListTry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  /*
   * The gym's boxers, read when the panel opens and on "Read the list
   * again"; an answer after it closes counts for nothing. Bounded in time on
   * gym wifi, and never "reload": a recording held after a failed upload
   * lives in page memory.
   */
  useEffect(() => {
    let closed = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), BOXER_LIST_READ_MS);
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/teach-shadow/boxer-groups`, {
          credentials: 'include',
          signal: controller.signal,
        });
        const payload = (await response.json().catch(() => ({}))) as { boxers?: BoxerOption[] };
        if (!response.ok) throw new Error('refused');
        if (!closed) setBoxers(Array.isArray(payload.boxers) ? payload.boxers.map((boxer) => ({ ...boxer, last_filmed_at: boxer.last_filmed_at ?? null })) : []);
      } catch {
        if (closed) return;
        setBoxers([]);
        setListUnread(true);
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => {
      closed = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [listTry]);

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
          ...(openTakeOnly ? { open_take_only: true } : {}),
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { marks?: TakeMarksWire; error?: string; code?: string };
      if (response.status === 409) {
        const closedWords = payload.code === 'TAKE_CLOSED' && payload.error ? payload.error : undefined;
        setMessage(closedWords ?? STALE_MESSAGE);
        onStale(closedWords);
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
    // New people are not confirmed until the coach says so for them.
    if (!samePeople(next, current())) next.adultsOnly = false;
    return next;
  }

  // The confirmation and "Same as last take" need no list; picking a boxer does.
  const locked = disabled || saving;
  const pickLocked = locked || boxers === null;
  const fighter1Id = marks.fighter1?.boxerGroupId ?? NOT_MARKED;
  const fighter2Id = marks.fighter2?.boxerGroupId ?? NOT_MARKED;
  const confirmed = marks.adultsOnlyConfirmedAt !== null;
  const known = boxers ?? [];
  // A boxer on the take that the list does not have yet still shows by its letter.
  const withMarked = (id: string, label: string | undefined) =>
    id && label && !known.some((boxer) => boxer.boxer_group_id === id)
      ? [...known, { boxer_group_id: id, label, last_filmed_at: undefined }]
      : known;
  const fighter2Empty = marks.fighter1 && SOLO_CONTEXTS.has(trainingContext) ? 'No one else' : 'Not marked';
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
          disabled={pickLocked}
          onChange={(event) => void save(changeWith('fighter1', event.target.value || null))}
        >
          <option value={NOT_MARKED}>Not marked</option>
          {withMarked(fighter1Id, marks.fighter1?.label).map((boxer) => (
            <option key={boxer.boxer_group_id} value={boxer.boxer_group_id}>{optionText(boxer)}</option>
          ))}
        </select>
      </label>
      <button type="button" className="btn btn--ghost mt-[var(--s2)]" disabled={pickLocked} onClick={() => void newBoxer('fighter1')}>
        <span aria-hidden="true">＋ </span>New boxer as Fighter 1
      </button>

      <label className="t-eyebrow mt-[var(--s4)] flex flex-col gap-[var(--s2)]">
        Fighter 2
        <select
          className="input"
          value={fighter2Id}
          disabled={pickLocked || !marks.fighter1}
          onChange={(event) => void save(changeWith('fighter2', event.target.value || null))}
        >
          <option value={NOT_MARKED}>{fighter2Empty}</option>
          {withMarked(fighter2Id, marks.fighter2?.label)
            .filter((boxer) => boxer.boxer_group_id !== fighter1Id)
            .map((boxer) => (
              <option key={boxer.boxer_group_id} value={boxer.boxer_group_id}>{optionText(boxer)}</option>
            ))}
        </select>
      </label>
      {marks.fighter1 ? (
        <button type="button" className="btn btn--ghost mt-[var(--s2)]" disabled={pickLocked} onClick={() => void newBoxer('fighter2')}>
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
            disabled={locked}
            onClick={() => {
              if (!confirmed) void save({ ...current(), adultsOnly: true });
            }}
          >
            <span aria-hidden="true">{confirmed ? '● ' : '○ '}</span>Yes
          </button>
          <button
            type="button"
            className={confirmed ? 'btn btn--ghost' : 'btn'}
            aria-pressed={!confirmed}
            disabled={locked}
            onClick={() => {
              if (confirmed) void save({ ...current(), adultsOnly: false });
            }}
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

      {listUnread ? (
        <div className="mt-[var(--s3)]">
          <p className="t-body">The list of boxers could not be read.</p>
          <button
            type="button"
            className="btn btn--ghost mt-[var(--s2)]"
            disabled={locked}
            onClick={() => {
              setListUnread(false);
              setBoxers(null);
              setListTry((n) => n + 1);
            }}
          >
            <span aria-hidden="true">↻ </span>Read the list again
          </button>
        </div>
      ) : null}

      <p role="status" className="t-body mt-[var(--s3)]" data-testid="take-marks-status">
        {saving ? 'Saving…' : message}
      </p>
    </div>
  );
}
