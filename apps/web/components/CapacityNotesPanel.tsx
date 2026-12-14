'use client';

import { useCallback, useRef, useState } from 'react';
import { findAddedRow, useFocusAfterOlder } from '@/src/lib/showOlderFocus';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateNumeric, formatGymDateTimeShort } from '@/src/lib/gymTime';

// A coach's physical capacity notes for one athlete (module 013's slice,
// OD-2026-10-08-002): what a coach saw of the athlete's capacity, in the
// coach's own words, dated and kept as history newest first. Rendered closed
// under the selected athlete on the coach dashboard, and in the organization
// admin's coach-notes block on the admin athlete-records page
// (AdminAthleteCoachNotes.tsx); it reads nothing until it is opened.
//
// WORDS, NOT NUMBERS. The panel shows the text the server stored and sends the
// text the coach typed. Nothing here parses, counts, grades or colours a note:
// module 013's boundaries (no automatic safety-gate changes, no invented
// sensor readings, no board rows) and OD-2026-09-21-001 (in-app AI never
// diagnoses) hold by there being nothing to compute. The author is shown by
// NAME (the server's author_name); the panel never sees an account id.
//
// HISTORY. A note is never edited. The coach who wrote one may withdraw it
// (`own` from the server); it leaves the list, the server keeps the row. An
// organization admin is also offered Withdraw on a note whose author has left
// the gym (`can_withdraw` from the server, OD-2026-10-10-003 ruling 4) -- the
// server decides who that is, and decides again on the withdrawal itself.
//
// Authorization is the route's: this panel sends the form and shows what the
// server answers. Whether the athlete or family sees these notes is NOT
// decided; nothing here is reachable by them.

interface NoteRow {
  note_id: string;
  note: string;
  author_name: string;
  created_at: string;
  own: boolean;
  can_withdraw?: boolean;
}

type Reading =
  | { state: 'closed' }
  | { state: 'loading' }
  | { state: 'unavailable' }
  | { state: 'loaded'; notes: NoteRow[]; noteMax: number; olderNotes: boolean };

function isNoteRow(value: unknown): value is NoteRow {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.note_id === 'string'
    && typeof row.note === 'string'
    && typeof row.author_name === 'string'
    && typeof row.created_at === 'string'
    && typeof row.own === 'boolean'
    && (row.can_withdraw === undefined || typeof row.can_withdraw === 'boolean');
}

export default function CapacityNotesPanel({
  athleteId,
  athleteName,
  confirmWithdraw = false,
}: {
  athleteId: string;
  athleteName: string;
  /** Withdraw takes two taps: the first asks, the second does it. The admin's
   *  screen asks, as its Deactivate button does (F-058); the coach's own panel
   *  is unchanged. */
  confirmWithdraw?: boolean;
}) {
  const [reading, setReading] = useState<Reading>({ state: 'closed' });
  const [armedNoteId, setArmedNoteId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  // Whether anything (a save, a withdrawal, an older page) is out, as a ref: a press that comes
  // before React renders still finds it set, and does nothing.
  const busyRef = useRef(false);
  const markBusy = useCallback((value: boolean) => {
    busyRef.current = value;
    setBusy(value);
  }, []);
  const notesListRef = useRef<HTMLUListElement>(null);
  const notesHeadingRef = useRef<HTMLParagraphElement>(null);
  const focusAfterOlder = useFocusAfterOlder();
  const [olderFailed, setOlderFailed] = useState(false);
  // The id made for the note being saved. It stays the same across retries of
  // the same draft, so the server can refuse a second copy; it is renewed once
  // the note is saved or the text changes.
  const pendingNoteId = useRef<string | null>(null);
  // The text in the box right now, for answers that land after the coach typed on.
  const draftNow = useRef('');
  // The heading names the action that failed: a refused withdrawal is not
  // "not saved".
  const [refusal, setRefusal] = useState<{ heading: string; text: string } | null>(null);
  // Each read gets a number; only the newest read of an OPEN panel may land.
  // A reply that arrives after the coach closed the panel, or after a newer
  // read started, is dropped -- so a panel never reopens itself.
  const latestRead = useRef(0);
  const isOpen = useRef(false);

  // One page of the list. Throws when the answer is not a readable list.
  const fetchPage = useCallback(async (before?: string) => {
    const response = await fetch(
      `${apiBase()}/api/pilot/coach/athlete-capacity-notes?athlete_id=${encodeURIComponent(athleteId)}${
        before ? `&before_note_id=${encodeURIComponent(before)}` : ''
      }`,
      { method: 'GET', credentials: 'include' },
    );
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (
      !response.ok
      || !payload
      || payload.ok !== true
      || !Array.isArray(payload.notes)
      || !payload.notes.every(isNoteRow)
      || typeof payload.note_max !== 'number'
    ) {
      throw new Error('unreadable');
    }
    return {
      notes: payload.notes as NoteRow[],
      noteMax: payload.note_max,
      olderNotes: payload.older_notes === true,
    };
  }, [athleteId]);

  const read = useCallback(async () => {
    const ticket = latestRead.current + 1;
    latestRead.current = ticket;
    isOpen.current = true;
    setReading({ state: 'loading' });
    const landed = () => isOpen.current && latestRead.current === ticket;
    try {
      const page = await fetchPage();
      if (!landed()) return;
      setReading({ state: 'loaded', ...page });
    } catch {
      // Unknown is never shown as "no notes".
      if (landed()) setReading({ state: 'unavailable' });
    }
  }, [fetchPage]);

  // "Show older": the next page below the last note shown, appended. A page
  // that fails leaves the notes already shown and says so.
  const showOlder = useCallback(async () => {
    if (reading.state !== 'loaded' || reading.notes.length === 0) return;
    if (busyRef.current) return;
    const ticket = latestRead.current;
    const last = reading.notes[reading.notes.length - 1].note_id;
    setOlderFailed(false);
    markBusy(true);
    try {
      const page = await fetchPage(last);
      if (!isOpen.current || latestRead.current !== ticket) return;
      const shown = new Set(reading.notes.map((row) => row.note_id));
      const firstAdded = page.notes.find((row) => !shown.has(row.note_id))?.note_id ?? null;
      setReading((current) => {
        if (current.state !== 'loaded') return current;
        const seen = new Set(current.notes.map((row) => row.note_id));
        return {
          ...current,
          notes: [...current.notes, ...page.notes.filter((row) => !seen.has(row.note_id))],
          olderNotes: page.olderNotes,
        };
      });
      // The last page takes the button away: focus goes to the first note added, else the title.
      if (!page.olderNotes) focusAfterOlder(() => findAddedRow(notesListRef.current, firstAdded) ?? notesHeadingRef.current);
    } catch {
      if (isOpen.current && latestRead.current === ticket) setOlderFailed(true);
    } finally {
      markBusy(false);
    }
  }, [fetchPage, focusAfterOlder, markBusy, reading]);

  const toggle = useCallback(() => {
    setRefusal(null);
    setOlderFailed(false);
    // Closing or opening starts clean: a question asked on a previous opening
    // is not waiting one tap from "Yes".
    setArmedNoteId(null);
    if (isOpen.current) {
      isOpen.current = false;
      setReading({ state: 'closed' });
    } else {
      void read();
    }
  }, [read]);

  const describeFailure = (payload: { error?: unknown } | null, status: number, verb: string) =>
    typeof payload?.error === 'string' && payload.error ? payload.error : `The note was not ${verb} (${status}).`;

  const add = useCallback(async () => {
    setRefusal(null);
    if (draft.trim() === '') {
      setRefusal({ heading: 'NOT SAVED', text: 'Write the note first.' });
      return;
    }
    if (pendingNoteId.current === null && typeof globalThis.crypto?.randomUUID === 'function') {
      pendingNoteId.current = globalThis.crypto.randomUUID();
    }
    const clientNoteId = pendingNoteId.current;
    const sentDraft = draft;
    markBusy(true);

    const saved = async () => {
      // Text typed while the save was in flight is the next note: keep it.
      if (draftNow.current === sentDraft) draftNow.current = '';
      setDraft((current) => (current === sentDraft ? '' : current));
      pendingNoteId.current = null;
      // The read that follows shows the list with the new note first -- only
      // if the coach has not closed the panel meanwhile: read() opens the
      // panel, and a save must never reopen what the coach closed.
      if (isOpen.current) await read();
    };
    // The answer was lost or unreadable, so the save may or may not have
    // happened: read the list before saying anything. The same id is kept, so
    // pressing Add note again cannot make a second copy.
    // The promise "no second copy" holds only for the same text AND the same id (typing
    // renews the id, even if the text is later typed back). If the
    // coach typed on after sending, pressing Add again is a new note with a
    // new id, so the promise is dropped and the list is the thing to check.
    const unsure = () => (draftNow.current === sentDraft && pendingNoteId.current === clientNoteId
      ? 'Press Add note again without changing the text to make sure; it will not make a second copy. Changed text is saved as a new note.'
      : 'The text has changed since it was sent, so adding it again would make a new note. Check the list first.');
    const settle = async () => {
      if (!clientNoteId) {
        setRefusal({ heading: 'NOT CONFIRMED', text: 'The answer did not arrive, so it is not known whether the note was saved. Check the list before adding it again.' });
        return;
      }
      try {
        const page = await fetchPage();
        if (page.notes.some((row) => row.note_id === clientNoteId)) {
          await saved();
        } else {
          // Not on the list YET: a save that was still finishing can land
          // after this read, so "nothing changed" is not claimed.
          setRefusal({ heading: 'NOT CONFIRMED', text: `The answer did not arrive and the note is not on the list yet. ${unsure()}` });
        }
      } catch {
        setRefusal({ heading: 'NOT CONFIRMED', text: `The answer did not arrive, so it is not known whether the note was saved. ${unsure()}` });
      }
    };

    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/athlete-capacity-notes`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ athlete_id: athleteId, note: draft, ...(clientNoteId ? { client_note_id: clientNoteId } : {}) }),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: unknown; error?: unknown } | null;
      if (response.ok && payload?.ok === true) {
        await saved();
      } else if (response.status >= 500 || (response.ok && !payload)) {
        await settle();
      } else {
        // The server answered and refused: nothing was written.
        setRefusal({ heading: 'NOT SAVED', text: describeFailure(payload, response.status, 'saved') });
      }
    } catch {
      await settle();
    } finally {
      markBusy(false);
    }
  }, [athleteId, draft, read, fetchPage, markBusy]);

  const withdraw = useCallback(
    async (noteId: string) => {
      setRefusal(null);
      markBusy(true);
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/coach/athlete-capacity-notes?athlete_id=${encodeURIComponent(athleteId)}&note_id=${encodeURIComponent(noteId)}`,
          { method: 'DELETE', credentials: 'include' },
        );
        const payload = (await response.json().catch(() => null)) as { ok?: unknown; error?: unknown } | null;
        if (!response.ok || !payload || payload.ok !== true) {
          setRefusal({ heading: 'NOT WITHDRAWN', text: describeFailure(payload, response.status, 'withdrawn') });
          // Not permitted, or already gone: what is listed is out of date (the
          // author came back, or somebody else withdrew it). Read again so a
          // Withdraw the server no longer allows does not stay on screen.
          if ((response.status === 403 || response.status === 404) && isOpen.current) await read();
          return;
        }
        if (isOpen.current) await read();
      } catch {
        setRefusal({ heading: 'NOT WITHDRAWN', text: 'The note was not withdrawn — the connection failed. Nothing changed.' });
      } finally {
        markBusy(false);
      }
    },
    [athleteId, markBusy, read],
  );

  const open = reading.state !== 'closed';
  const panelId = `capacity-notes-${athleteId}`;

  return (
    <div className="mt-[var(--s3)]">
      <button
        type="button"
        className="btn btn--ghost"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={toggle}
      >
        {open ? 'Hide capacity notes' : 'Capacity notes'}
      </button>

      {open ? (
        <div id={panelId} className="mat-paper mt-[var(--s3)] rounded-[var(--r-md)] p-[var(--s3)]">
          <p ref={notesHeadingRef} tabIndex={-1} className="t-eyebrow">Capacity notes — {athleteName}</p>

          {reading.state === 'loading' ? (
            <p className="t-body mt-[var(--s2)]" role="status">Reading…</p>
          ) : null}

          {reading.state === 'unavailable' ? (
            <div className="mt-[var(--s2)]" role="alert">
              <p className="t-body" style={{ fontSize: 'var(--t-sm)' }}>
                This athlete’s notes could not be read just now. Unknown is not “no notes” — check again.
              </p>
              <button type="button" className="btn btn--ghost mt-[var(--s2)]" onClick={() => void read()}>
                Check again
              </button>
            </div>
          ) : null}

          {reading.state === 'loaded' ? (
            <>
              <div className="field mt-[var(--s3)]">
                <label className="t-label" htmlFor={`${panelId}-draft`}>New note — what you saw, in your words</label>
                <textarea
                  id={`${panelId}-draft`}
                  className="input"
                  rows={3}
                  maxLength={reading.noteMax}
                  aria-describedby={`${panelId}-draft-hint`}
                  value={draft}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    draftNow.current = event.target.value;
                    pendingNoteId.current = null;
                  }}
                />
                <p id={`${panelId}-draft-hint`} className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-xs)' }}>
                  Staff only; dated and kept with the athlete’s history. {draft.length} of {reading.noteMax} characters.
                </p>
              </div>
              <div className="mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
                <button
                  type="button"
                  className="btn"
                  disabled={busy || draft.trim() === ''}
                  aria-busy={busy}
                  onClick={() => void add()}
                >
                  {busy ? 'Saving…' : 'Add note'}
                </button>
              </div>

              {refusal ? (
                <div className="mt-[var(--s3)]" role="alert">
                  {/* Plain body text, not the brass stamp: brass ink on this
                      paper panel reads below text contrast. ▲ is the
                      CANNOT_BE_DONE glyph, never the medical red. */}
                  <p className="t-body font-semibold">
                    <span aria-hidden="true">▲ </span>{refusal.heading}
                  </p>
                  <p className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>{refusal.text}</p>
                </div>
              ) : null}

              <div className="mt-[var(--s3)]" data-notes-state={reading.notes.length > 0 ? 'some' : 'none'}>
                {reading.notes.length === 0 ? (
                  <p className="t-body">No capacity notes yet for this athlete.</p>
                ) : (
                  <ul ref={notesListRef} className="space-y-[var(--s2)]" aria-label="Capacity notes, newest first">
                    {reading.notes.map((row) => (
                      <li key={row.note_id} data-row-key={row.note_id} tabIndex={-1} className="t-body">
                        <p className="t-data" style={{ fontSize: 'var(--t-xs)' }}>
                          {formatGymDateTimeShort(row.created_at) ?? formatGymDateNumeric(row.created_at)} · {row.author_name}
                        </p>
                        <p style={{ whiteSpace: 'pre-wrap' }}>{row.note}</p>
                        {(row.own || row.can_withdraw === true) && armedNoteId === row.note_id ? (
                          <div className="mt-[var(--s2)] space-y-[var(--s2)]">
                            <p className="t-body font-semibold">
                              {`Withdraw the note from ${formatGymDateNumeric(row.created_at)}?`}
                            </p>
                            <div className="flex flex-wrap gap-[var(--s3)]">
                              <button
                                type="button"
                                className="btn"
                                disabled={busy}
                                onClick={() => {
                                  setArmedNoteId(null);
                                  void withdraw(row.note_id);
                                }}
                              >
                                Yes, Withdraw It
                              </button>
                              <button
                                type="button"
                                className="btn btn--ghost"
                                disabled={busy}
                                onClick={() => setArmedNoteId(null)}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : row.own || row.can_withdraw === true ? (
                          <button
                            type="button"
                            className="btn btn--ghost mt-[var(--s1)]"
                            disabled={busy}
                            onClick={() => (confirmWithdraw ? setArmedNoteId(row.note_id) : void withdraw(row.note_id))}
                            aria-label={row.own
                              ? `Withdraw your note from ${formatGymDateNumeric(row.created_at)}`
                              : `Withdraw the note ${row.author_name} wrote on ${formatGymDateNumeric(row.created_at)}`}
                          >
                            Withdraw
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
                {reading.olderNotes ? (
                  <div className="mt-[var(--s2)]">
                    <button type="button" className="btn btn--ghost" aria-disabled={busy} onClick={() => void showOlder()}>
                      Show older
                    </button>
                    {olderFailed ? (
                      <p className="t-body mt-[var(--s1)]" role="alert" style={{ fontSize: 'var(--t-xs)' }}>
                        Older notes could not be read just now. The notes shown are unchanged — try again.
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
