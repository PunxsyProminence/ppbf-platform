import { saveQueueAccountConfirmed, saveQueueGeneration, subscribeSaveQueue } from '@/src/lib/saveQueue';

/*
 * END SESSION NOTES KEPT AFTER A REFUSAL (lane LIVESESS-1 PR a; App Overwatch's ruling in the wave 2
 * brief, and OVERWATCH GO on #2705). End session refused because someone marked here was not on the
 * levels list (SESSION_RUN_PRESENT_NOT_SHOWN) saves nothing, so the coach's three notes would live only
 * in the console that sent it. They are kept here until a finish of that run is saved or the coach
 * clears them, and the console of that run puts them back in the End session form.
 *
 * IN MEMORY ONLY, as the save queue is (OD-2026-11-21-006, OW27-34 A: "In the open page; dropped at
 * sign-out"). Nothing is written to localStorage, sessionStorage, IndexedDB or a cookie; a reload or a
 * closed tab loses them, as it loses the kept save itself. Nothing here is sent anywhere.
 *
 * TIED TO THE ACCOUNT THAT TYPED THEM. They are kept only under the save queue's generation in which
 * the refused finish was sent, and the queue moves to a new generation at every drop: a sign-out, a
 * sign-in or sign-out mark on the device, a 401, or another account confirmed (saveQueue.ts
 * confirmAccount -> dropAll). An unchanged generation is therefore the same account, even while the
 * account is being checked again; the caller keeps only a finish that was tied to an account when sent
 * (kept by the queue, or sent while the account was confirmed). An entry made under an older generation
 * is forgotten at once. They are handed to a screen only while the queue has confirmed the account, so
 * nobody being checked again is handed them.
 *
 * One entry at a time: the last refused finish's run.
 */

export const FINISH_NOTE_FIELDS = ['deviation_note', 'what_worked', 'what_did_not'] as const;
export type FinishNoteField = (typeof FINISH_NOTE_FIELDS)[number];
export type FinishNotes = Readonly<Record<FinishNoteField, string>>;
/** Older text the form could not take back because the coach had typed new text in that field. */
export type OlderFinishNotes = Readonly<Partial<Record<FinishNoteField, string>>>;

export interface KeptFinishNotes {
  readonly notes: FinishNotes;
  readonly older: OlderFinishNotes;
}

interface Entry extends KeptFinishNotes {
  readonly runId: string;
  readonly generation: number;
}

let entry: Entry | null = null;
const listeners = new Set<() => void>();
let unsubscribeQueue: (() => void) | null = null;

function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A screen's listener never stops the others.
    }
  }
}

function install(): void {
  if (unsubscribeQueue) return;
  // Every notice of the queue: a drop forgets the entry, and a confirmation lets a waiting screen take it.
  unsubscribeQueue = subscribeSaveQueue(() => {
    if (entry && entry.generation !== saveQueueGeneration()) entry = null;
    notify();
  });
}

function isEmpty(notes: FinishNotes, older: OlderFinishNotes): boolean {
  return FINISH_NOTE_FIELDS.every((field) => notes[field].trim() === '' && (older[field] ?? '').trim() === '');
}

/**
 * Keep the notes of a refused finish of this run, sent under the queue generation `sentGeneration`:
 * only if no drop came since. Nothing to keep forgets the entry.
 */
export function keepFinishNotes(runId: string, notes: FinishNotes, older: OlderFinishNotes, sentGeneration: number): boolean {
  install();
  if (saveQueueGeneration() !== sentGeneration) return false;
  if (isEmpty(notes, older)) {
    forgetFinishNotes(runId);
    return false;
  }
  entry = { runId, generation: saveQueueGeneration(), notes, older };
  notify();
  return true;
}

/**
 * What the form holds as it leaves the page, for a run whose notes are kept: kept in place of what was
 * kept, under the same generation only (a drop since then has already forgotten them). Emptied by the
 * coach: forgotten.
 */
export function updateFinishNotes(runId: string, notes: FinishNotes, older: OlderFinishNotes): void {
  if (!entry || entry.runId !== runId || entry.generation !== saveQueueGeneration()) return;
  if (isEmpty(notes, older)) {
    forgetFinishNotes(runId);
    return;
  }
  entry = { ...entry, notes, older };
  notify();
}

/** The notes kept for this run, or null: another run, a drop since, or the account not confirmed now. */
export function finishNotesFor(runId: string): KeptFinishNotes | null {
  install();
  if (!entry || entry.runId !== runId) return null;
  if (entry.generation !== saveQueueGeneration()) {
    entry = null;
    return null;
  }
  if (!saveQueueAccountConfirmed()) return null;
  return { notes: entry.notes, older: entry.older };
}

/** A finish of this run was saved, the run is no longer live, or the coach cleared the notes. */
export function forgetFinishNotes(runId: string): void {
  if (!entry || entry.runId !== runId) return;
  entry = null;
  notify();
}

export function subscribeFinishNotes(listener: () => void): () => void {
  install();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tests only: a fresh page. */
export function resetFinishNotesForTests(): void {
  entry = null;
  listeners.clear();
  unsubscribeQueue?.();
  unsubscribeQueue = null;
}
