'use client';

import { type ReactNode, useRef, useState } from 'react';

import { apiBase } from '@/src/lib/apiBase';
import { formatGymDateTime } from '@/src/lib/gymTime';

// The P14 notes a save answered with (Backbone app_notes; lane BB-2, BB2-13),
// staff only: the coach Sparring Exposure save and P20's incident save.
//
// NOTES INFORM AND NEVER BLOCK (OD-2026-10-10-007 ruling 3). Nothing here holds
// or gates a save or any control: information cards like the incident notes
// (mat-paper), never a warning or the --locked red.
//
// FULL OR BADGE (PK-01) is the server's call; this only draws `display`. A badge
// names the note and opens to its full text. The one-tap "seen" posts only the
// showing's event_id: who and when, no reason. UNKNOWN IS NEVER NONE: every
// unchecked note is "could not check", and a save whose notes did not come back
// says so.

export interface NoteLine { text: string; sources: readonly string[] }

/** A note as the routes send it. `display` and `event_id` come only with a showing (a save's answer). */
export interface ShownNote {
  key: string;
  athlete_id?: string;
  text: string;
  sources: readonly string[];
  lines?: readonly NoteLine[];
  also_not_covered?: readonly NoteLine[];
  display?: 'full' | 'badge';
  event_id?: string | null;
  /**
   * When this showing was already marked seen. Sent only by the class screen's reload of a finish
   * (FLOOR-1, 27D-F5), for the caller's own replayed showings; a fresh save never sends it.
   */
  seen_at?: string | null;
}

export interface UncheckedNote { key: string; athlete_id: string; reason: 'could_not_read' | 'not_recorded'; detail: string }

/** A save's app_notes as this screen can draw it; 'not_checked' = null, missing or unreadable. */
export type NotesAnswer = { notes: ShownNote[]; unchecked: UncheckedNote[]; hidden: number } | 'not_checked';

/** The line naming each note (a badge, and the card title). Copy PROPOSED, lane BB-2; Jason's to change. */
export const APP_NOTE_TITLES: Readonly<Record<string, string>> = {
  no_current_physical: 'No current physical on file',
  under_8_contact: 'Under 8',
  not_covered_usab: 'Not covered by USA Boxing insurance',
  usab_pairing: 'USA Boxing pairing',
  masters_check: 'Masters check',
  usab_incident_report: 'USA Boxing incident report',
  concussion_information: 'Concussion information',
};
const titleOf = (key: string) => APP_NOTE_TITLES[key] ?? key;
/** Neutral names for a note that could not be checked: never the note's own negative. Copy PROPOSED, lane BB-2. */
const UNCHECKED_TITLES: Readonly<Record<string, string>> = {
  no_current_physical: 'Current physical', under_8_contact: 'Age', not_covered_usab: 'USA Boxing insurance cover',
  usab_pairing: 'USA Boxing pairing', masters_check: 'Masters check',
};
const REASON_WORDS = { not_recorded: 'not recorded', could_not_read: 'could not be read' } as const;

const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every((s) => typeof s === 'string');
const isLine = (value: unknown): value is NoteLine => {
  const line = value as Partial<NoteLine> | null;
  return !!line && typeof line.text === 'string' && texts(line.sources);
};
const lines = (value: unknown) => value === undefined || (Array.isArray(value) && value.every(isLine));

/** A note this screen can draw whole: its text and sources, and a showing's display and event if it has one. */
export function isShownNote(value: unknown): value is ShownNote {
  const note = value as Record<string, unknown> | null;
  if (!note || typeof note.key !== 'string' || typeof note.text !== 'string' || !texts(note.sources)) return false;
  if (!lines(note.lines) || !lines(note.also_not_covered)) return false;
  if (note.display === undefined) return note.event_id === undefined;
  return (note.display === 'full' || note.display === 'badge') && (note.event_id === null || typeof note.event_id === 'string');
}

const isUnchecked = (value: unknown): value is UncheckedNote => {
  const item = value as Record<string, unknown> | null;
  return !!item && typeof item.key === 'string' && typeof item.athlete_id === 'string' && typeof item.detail === 'string'
    && (item.reason === 'not_recorded' || item.reason === 'could_not_read');
};

/** The sparring save's app_notes. A note that cannot be drawn is counted, never dropped silently. */
export function readNotesAnswer(value: unknown): NotesAnswer {
  const answer = value as { notes?: unknown; unchecked?: unknown } | null;
  if (!answer || !Array.isArray(answer.notes) || !Array.isArray(answer.unchecked)) return 'not_checked';
  const notes = answer.notes.filter(isShownNote);
  const unchecked = answer.unchecked.filter(isUnchecked);
  return { notes, unchecked, hidden: answer.notes.length - notes.length + answer.unchecked.length - unchecked.length };
}

type Seen = 'ready' | 'sending' | 'already' | 'failed' | 'final' | { at: string | null };
/** app-notes/route.ts: 400 a body it refuses, 403 a role or session it refuses, 404 gone or not yours. A retry cannot change those. */
const FINAL = new Set([400, 403, 404]);

/** The one-tap "seen": POST { event_id } only. */
function SeenTap({ eventId, seenAt = null }: { eventId: string; seenAt?: string | null }) {
  // Already seen (a finish read back after a reload): said as seen, with no tap to make again.
  const [seen, setSeen] = useState<Seen>(seenAt ? { at: seenAt } : 'ready');
  const sending = useRef(false);
  const tap = async () => {
    if (sending.current) return;
    sending.current = true;
    setSeen('sending');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/app-notes`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ event_id: eventId }),
      });
      const payload = (await response.json().catch(() => null)) as { event?: { seen_at?: unknown } } | null;
      const at = payload?.event?.seen_at;
      setSeen(response.ok ? { at: typeof at === 'string' ? at : null }
        : response.status === 409 ? 'already' : FINAL.has(response.status) ? 'final' : 'failed');
    } catch {
      setSeen('failed');
    } finally {
      sending.current = false;
    }
  };
  const when = typeof seen === 'object' && seen.at ? formatGymDateTime(seen.at) : null;
  const said = typeof seen === 'object' ? (when ? `Seen ${when}.` : 'Seen.')
    : seen === 'already' ? 'Already marked seen.'
      : seen === 'final' ? 'This showing cannot be marked seen.'
        : seen === 'failed' ? 'Seen was not recorded. Try again.' : null;
  // The outcome is announced politely: information, never an alert.
  return (
    <div className="space-y-[var(--s2)]">
      <div aria-live="polite">{said && <p className="t-body font-semibold">{said}</p>}</div>
      {(seen === 'ready' || seen === 'sending' || seen === 'failed') && (
        <button type="button" className="btn" onClick={() => void tap()}>
          {seen === 'sending' ? 'Saving…' : seen === 'failed' ? 'Try again' : 'Seen'}
        </button>
      )}
    </div>
  );
}

function LineList({ items }: { items: readonly NoteLine[] }) {
  return (
    <ul className="space-y-[var(--s2)]">
      {items.map((line, index) => (
        <li key={index}>
          <p className="t-body">{line.text}</p>
          {line.sources.length > 0 && (
            <p className="t-body text-[color:var(--bone-300)]">Sources: {line.sources.join('; ')}</p>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * One note: full, or a badge that opens to the full text. `children` (the incident report tap) shows either way:
 * a badge never hides a control.
 */
export function AppNoteCard({ note, who, testId, children }: {
  note: ShownNote;
  /** Whose note, when it is not about the member on screen. */
  who?: string | null;
  testId?: string;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const full = note.display !== 'badge' || open;
  return (
    <div className="mat-paper rounded-[var(--r-md)] p-[var(--s3)] space-y-[var(--s2)]" data-testid={testId}
      data-display={note.display}>
      <p className="t-label">{titleOf(note.key)}</p>
      {who && <p className="t-body">About {who}.</p>}
      {note.display === 'badge' && (
        <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
          {open ? 'Hide the note' : 'Read the note'}
        </button>
      )}
      {full && (
        <>
          <p className="t-body">{note.text}</p>
          {note.lines && note.lines.length > 0 && <LineList items={note.lines} />}
          {note.also_not_covered && note.also_not_covered.length > 0 && (
            <>
              <p className="t-label">Also not covered</p>
              <LineList items={note.also_not_covered} />
            </>
          )}
          <p className="t-body text-[color:var(--bone-300)]">Sources: {note.sources.join('; ')}</p>
        </>
      )}
      {children}
      {note.display !== undefined && (note.event_id
        ? <SeenTap eventId={note.event_id} seenAt={typeof note.seen_at === 'string' ? note.seen_at : null} />
        : <p className="t-body">This showing was not recorded, so it cannot be marked seen.</p>)}
    </div>
  );
}

/** A save's notes and what could not be checked. `whoOf` names a member other than the one on screen. */
export default function AppNotesList({ answer, whoOf }: {
  answer: NotesAnswer;
  whoOf?: (athleteId: string) => string | null;
}) {
  if (answer === 'not_checked') {
    return (
      <p className="t-body" data-testid="app-notes-not-checked">
        The notes could not be checked for this save. That does not mean there are none.
      </p>
    );
  }
  const { notes, unchecked, hidden } = answer;
  if (!notes.length && !unchecked.length && !hidden) return null;
  const who = (id?: string) => (id && whoOf ? whoOf(id) : null);
  return (
    <section className="space-y-[var(--s3)]" aria-label="Notes" data-testid="app-notes">
      <h3 className="t-eyebrow">Notes</h3>
      {notes.map((note) => (
        <AppNoteCard key={`${note.key}:${note.athlete_id ?? ''}`} note={note} who={who(note.athlete_id)}
          testId={`app-note-${note.key}`} />
      ))}
      {unchecked.length > 0 && (
        <div className="mat-paper rounded-[var(--r-md)] p-[var(--s3)] space-y-[var(--s2)]" data-testid="app-notes-unchecked">
          <p className="t-label">Could not check</p>
          <ul className="space-y-[var(--s2)]">
            {unchecked.map((item) => (
              <li key={`${item.key}:${item.athlete_id}`} className="t-body">
                {UNCHECKED_TITLES[item.key] ?? item.key}: could not check, {REASON_WORDS[item.reason]}. {who(item.athlete_id) ? `About ${who(item.athlete_id)}. ` : ''}{item.detail}
              </li>
            ))}
          </ul>
        </div>
      )}
      {hidden > 0 && (
        <p className="t-body">
          {hidden === 1 ? '1 note' : `${hidden} notes`} could not be shown. That does not mean there are none.
        </p>
      )}
    </section>
  );
}
