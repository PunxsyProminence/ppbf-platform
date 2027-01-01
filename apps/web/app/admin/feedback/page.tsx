"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { FEEDBACK_ACKNOWLEDGEMENT } from '@/lib/feedbackWording';
import { formatGymStamp } from '@/src/lib/gymTime';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';

import { clearOfTheBars } from '../../coach/class-plans/clearOfTheBars';
import s from './SuggestionBox.module.css';

/**
 * The queue an administrator works.
 *
 * Two shapes arrive here and the server decides which: a gym administrator gets
 * their own gym with submitters named and the controls to act; the platform
 * owner gets every gym with the submitter reduced to a role and a gym name, and
 * no controls, because acting on a submission means knowing whose it is.
 *
 * The de-identification is done by the query, not by this file. Nothing here
 * would leak a name it was never sent, and nothing here should be trusted to
 * hide one it was.
 *
 * SAFEGUARDING IS NOT A FILTER YOU HAVE TO REMEMBER TO APPLY. Those submissions
 * arrive first from the server, and they render first, in their own banded
 * section, above everything else on the page.
 */

/** One page, two drawings: the reads, the order, the words and the buttons are the same lines below, and only what a
    part is drawn on is chosen here. `paper` is a sheet of the room's own: dark ink on it. */
type Draw = (old: string, tin: string, paper?: boolean) => { className: string; 'data-paper'?: true };
const drawIn = (newLook: boolean): Draw => (old, tin, paper = false) =>
  newLook ? { className: tin, ...(paper ? { 'data-paper': true } : {}) } : { className: old };

const TRIAGE_STATUSES = ['new', 'triaged', 'planned', 'declined', 'done'] as const;
type TriageStatus = (typeof TRIAGE_STATUSES)[number];

interface FeedbackItem {
  submission_id: string;
  organization_id: string;
  organization_name?: string | null;
  submitted_by_role: string;
  submitter_name?: string | null;
  kind: string;
  // Null on the cross-gym view for every safeguarding row -- the server
  // withholds it deliberately. Declared honestly so a consumer cannot be
  // written assuming there is always text.
  body: string | null;
  route: 'product' | 'safeguarding';
  triage_status: TriageStatus;
  triage_note?: string | null;
  created_at: string;
}

type Scope = 'organization' | 'platform';

/** Open means a person still has something to do; a closed report is done or declined. */
const OPEN_STATUSES: ReadonlySet<TriageStatus> = new Set<TriageStatus>(['new', 'triaged', 'planned']);
const CLOSED_SHOWN = 100;
const REQUEST_DEADLINE_MS = 20_000;

type Answer = { kind: 'answered'; ok: boolean; status: number; body: unknown } | { kind: 'lost' };

/** One request under one deadline, the body included. No status by the deadline, or a dropped connection, is 'lost': not known. */
async function requestWithDeadline(url: string, init: RequestInit): Promise<Answer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_DEADLINE_MS);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    // The status has arrived: whatever happens to the body now, this is an answer (a 2xx send is done).
    const body: unknown = await response.json().catch(() => undefined);
    return { kind: 'answered', ok: response.ok, status: response.status, body: controller.signal.aborted ? undefined : body };
  } catch {
    return { kind: 'lost' };
  } finally {
    clearTimeout(timer);
  }
}

/** What became of one triage save: the card shows the line, and clears its note only when it landed. */
interface TriageResult { landed: boolean; line: string; /** What a re-read after a lost answer shows, if it could. */ reportReads?: TriageStatus | null }

function formatWhen(value: string): string {
  const parsed = Date.parse(value);
  return formatGymStamp(parsed) ?? value;
}

/**
 * Presentation only: the triage vocabulary mapped onto the badge ladder so the
 * state carries a glyph and a label (Law 3), never colour alone. `new` is the
 * rung that demands attention; `done` is the cleared outcome; `declined` is a
 * closed refusal; the two in-between states are being watched.
 */
function triageBadge(status: TriageStatus): { className: string; glyph: string } {
  if (status === 'done') return { className: 'badge badge--cleared', glyph: '✓' };
  if (status === 'declined') return { className: 'badge badge--restricted', glyph: '▲' };
  if (status === 'new') return { className: 'badge badge--restricted', glyph: '▲' };
  return { className: 'badge badge--monitor', glyph: '◉' };
}

interface SubmissionCardProps {
  readonly newLook: boolean;
  /** It hangs with the closed ones: once done or declined, its slip is on the spike. */
  readonly amongClosed?: boolean;
  readonly item: FeedbackItem;
  readonly scope: Scope;
  /** Sends this report's status and its typed note; the page keeps the note, the answer and the saving mark. */
  readonly onSave: (status: TriageStatus) => Promise<boolean>;
  /** Kept by the page by report, so a re-read that moves the card never loses them. */
  readonly note: string;
  readonly setNote: (update: (current: string) => string) => void;
  readonly answerLine: string;
  readonly isSaving: boolean;
  /** This person's status choice, kept by the page by report, so a card that moves between lists keeps it. */
  readonly choice: { readonly chosen: StatusChoice | null; readonly setChosen: (update: StatusChoice | null | ((current: StatusChoice | null) => StatusChoice | null)) => void };
}

/** A status this person chose, with the status the report had when they chose it. */
interface StatusChoice { readonly status: TriageStatus; readonly from: TriageStatus }

/* The server writes a typed line that could read as a signature as "Typed: ..."
   (feedback.ts readsLikeSignature); the same test here, so the words compare. */
function readsLikeSignature(line: string): boolean {
  return /\bby\b[\s\S]*:$/iu.test(line.normalize('NFKC').replace(/[\p{Cf}\p{Zl}\p{Zp}\r]/gu, '').trim());
}

/** How many added entries in these notes carry exactly these words. */
function noteEndings(notes: string, words: string): number {
  const typed = words.trim().split('\n').map((line) => (readsLikeSignature(line) ? `Typed: ${line}` : line)).join('\n');
  if (!typed) return 0;
  return noteEntries(notes).filter((entry) => entry.startsWith('Added ') && entry.slice(entry.indexOf(':\n') + 2) === typed).length;
}

/** The notes on a report, one entry each: the server starts every added entry "Added <when> by <name>:". */
function noteEntries(note: string): string[] {
  return note.split(/\n\n(?=Added [^\n]* by [^\n]*:\n)/);
}

function SubmissionCard({ newLook, amongClosed = false, item, scope, onSave, note, setNote, answerLine, isSaving, choice }: SubmissionCardProps) {
  const draw = drawIn(newLook);
  const isSafeguarding = item.route === 'safeguarding';
  // The box follows the report until this person changes it. Once they have,
  // their choice is kept with the status the report had when they made it.
  const { chosen, setChosen } = choice;
  const following = chosen === null || chosen.status === item.triage_status;
  const status = following ? item.triage_status : chosen.status;
  // Another admin moved the report after this person chose: said on the card before anything is sent.
  const movedSince = !following && chosen.from !== item.triage_status;
  const [askedToChoose, setAskedToChoose] = useState(false);

  const statusBadge = triageBadge(item.triage_status);

  return (
    <article
      {...draw(
        isSafeguarding
          ? 'mat-leather--raised rounded-[var(--r-lg)] border border-[color:var(--restricted)] p-[var(--s4)]'
          : 'mat-leather rounded-[var(--r-lg)] border border-[color:var(--hide-700)] p-[var(--s4)]',
        [
          s.slip,
          isSafeguarding ? s.person : s.plain,
          scope === 'organization' ? s.worked : '',
          amongClosed && !OPEN_STATUSES.has(item.triage_status) ? s.spiked : '',
        ].filter(Boolean).join(' '),
        true,
      )}
    >
      {isSafeguarding ? (
        <p {...draw('mb-[var(--s3)]', s.flag)}>
          <span className="badge badge--restricted"><i>▲</i>Safeguarding — a person must read this</span>
        </p>
      ) : null}

      <div {...draw('flex flex-wrap items-center gap-[var(--s2)] font-mono text-[length:var(--t-xs)] uppercase tracking-[0.12em] text-[color:var(--bone-400)]', s.facts)}>
        <span {...draw('rounded-[var(--r-sm)] border border-[color:var(--hide-600)] bg-[var(--hide-900)] px-[var(--s2)] py-[var(--s1)] text-[color:var(--bone-300)]', s.fact)}>
          {item.submitted_by_role}
        </span>
        <span {...draw('rounded-[var(--r-sm)] border border-[color:var(--hide-600)] bg-[var(--hide-900)] px-[var(--s2)] py-[var(--s1)] text-[color:var(--bone-300)]', s.fact)}>
          {item.kind}
        </span>
        {scope === 'platform' && item.organization_name ? (
          <span {...draw('rounded-[var(--r-sm)] border border-[color:var(--hide-600)] bg-[var(--hide-900)] px-[var(--s2)] py-[var(--s1)] text-[color:var(--bone-300)]', s.fact)}>
            {item.organization_name}
          </span>
        ) : null}
        {scope === 'organization' && item.submitter_name ? (
          <span {...draw('rounded-[var(--r-sm)] border border-[color:var(--hide-600)] bg-[var(--hide-900)] px-[var(--s2)] py-[var(--s1)] text-[color:var(--bone-300)]', s.fact)}>
            {item.submitter_name}
          </span>
        ) : null}
        <span {...draw('t-data text-[color:var(--bone-400)]', s.when)}>{formatWhen(item.created_at)}</span>
        <span className={statusBadge.className}><i>{statusBadge.glyph}</i>{item.triage_status}</span>
      </div>

      {/*
        A safeguarding body is nulled by the query for the cross-gym view, on
        purpose: what a child disclosed belongs to the gym handling it, not to
        whoever is looking across gyms. The withholding is correct. Rendering it
        as an empty card was not -- it reads as a submission with no text, or as
        a page that failed to load, and it invites someone to go looking for the
        text somewhere it should not be found.
      */}
      {item.body === null || item.body === '' ? (
        <p {...draw('mt-[var(--s3)] border-l-2 border-[color:var(--hide-600)] bg-[var(--hide-900)] px-[var(--s3)] py-[var(--s2)] text-[length:var(--t-sm)] leading-6 text-[color:var(--bone-400)]', s.withheld)}>
          Withheld. This was routed to a person at {item.organization_name ?? 'the gym'}, and what the
          submitter wrote stays with them. Nothing failed to load and there is nothing to open.
        </p>
      ) : (
        <p {...draw('t-body mt-[var(--s3)] whitespace-pre-wrap', s.words)}>{item.body}</p>
      )}

      {item.triage_note ? (
        // Oldest first, newest last.
        <div {...draw('mt-[var(--s3)] space-y-[var(--s2)]', s.notes)}>
          {noteEntries(item.triage_note).map((entry, index) => (
            <p key={index} {...draw('whitespace-pre-wrap border-l-2 border-[color:var(--brass-700)] bg-[var(--hide-900)] px-[var(--s3)] py-[var(--s2)] text-[length:var(--t-sm)] leading-6 text-[color:var(--bone-300)] [overflow-wrap:anywhere]', s.note)}>
              {entry}
            </p>
          ))}
        </div>
      ) : null}

      {scope === 'organization' ? (
        <div {...draw('mt-[var(--s4)] space-y-[var(--s2)] border-t border-[color:var(--hide-600)] pt-[var(--s3)]', s.ticket)}>
          <label className="t-label block">
            Status
            <select
              aria-label={`Status for submission ${item.submission_id}`}
              value={status}
              onChange={(event) => {
                setChosen({ status: event.target.value as TriageStatus, from: item.triage_status });
                setAskedToChoose(false);
              }}
              className="select mt-[var(--s2)] normal-case tracking-normal"
            >
              {TRIAGE_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          {movedSince ? (
            <div id={`moved-${item.submission_id}`} tabIndex={-1} role={askedToChoose ? 'alert' : undefined} {...draw('space-y-[var(--s2)] text-[length:var(--t-sm)] text-[color:var(--bone-100)]', s.moved)}>
              <p>This report was marked {item.triage_status} while you were here. You chose {status}.</p>
              <div className="flex flex-wrap gap-[var(--s2)]">
                <button type="button" className="btn btn--ghost" onClick={() => { setChosen({ status, from: item.triage_status }); setAskedToChoose(false); }}>
                  Keep {status}
                </button>
                <button type="button" className="btn btn--ghost" onClick={() => { setChosen(null); setAskedToChoose(false); }}>
                  Use {item.triage_status}
                </button>
              </div>
            </div>
          ) : null}
          <label className="t-label block" htmlFor={`note-${item.submission_id}`}>Add a note</label>
          <textarea
            id={`note-${item.submission_id}`}
            aria-label={`Add a note for submission ${item.submission_id}`}
            aria-describedby={`note-kept-${item.submission_id}`}
            value={note}
            onChange={(event) => {
              const value = event.target.value;
              setNote(() => value);
            }}
            placeholder="What was done about it"
            className="textarea h-20"
          />
          <p id={`note-kept-${item.submission_id}`} className="text-[length:var(--t-sm)] text-[color:var(--bone-400)]">
            Earlier notes are kept. This one is added under them, with the time and your name.
          </p>
          {/* aria-disabled, not disabled: a disabled button drops focus to the top of the page. */}
          <button
            type="button"
            aria-disabled={isSaving}
            aria-busy={isSaving}
            onClick={() => {
              // A report moved by someone else is never saved over without this person choosing first.
              if (movedSince) {
                setAskedToChoose(true);
                document.getElementById(`moved-${item.submission_id}`)?.focus({ preventScroll: true });
                return;
              }
              const sentStatus = status;
              void onSave(sentStatus).then((settled) => {
                // The box follows the report again from here, unless the person chose again while it was on its way.
                if (settled) {
                  setChosen((current) => (current !== null && current.status !== sentStatus ? current : null));
                }
              });
            }}
            className="btn w-full"
          >
            {isSaving ? 'Saving…' : 'Save Triage'}
          </button>
          {answerLine ? (
            // tabIndex -1: focus is sent here when the card has moved and its button has gone.
            <p id={`answer-${item.submission_id}`} tabIndex={-1} role="status" {...draw('text-[length:var(--t-sm)] font-semibold text-[color:var(--bone-100)]', s.answer)}>{answerLine}</p>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export default function FeedbackTriagePage() {
  // The page's own drawing in the new look: the tin box on the wall, opened, and every slip out of it unfolded.
  const newLook = useRoomLook('suggestionBox') === 'new';
  const draw = drawIn(newLook);
  const [scope, setScope] = useState<Scope>('organization');
  // Open reports (the gym's view), or the owner's whole cross-gym list.
  const [items, setItemsState] = useState<FeedbackItem[]>([]);
  // The gym's newest closed reports, behind "Show closed"; and whether there are more than those.
  const [closed, setClosedState] = useState<FeedbackItem[]>([]);
  const [closedMore, setClosedMore] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const itemsRef = useRef<FeedbackItem[]>([]);
  const closedRef = useRef<FeedbackItem[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const newestRead = useRef(0);
  // Saves that landed, by report, with the number of the newest read when they did.
  const landedSaves = useRef(new Map<string, { read: number; fields: Partial<FeedbackItem> }>());
  // Status choices by report, kept here for the same reason as the notes below.
  const [choices, setChoices] = useState<Record<string, StatusChoice | null>>({});
  const choiceFor = (submissionId: string) => ({
    chosen: choices[submissionId] ?? null,
    setChosen: (update: StatusChoice | null | ((current: StatusChoice | null) => StatusChoice | null)) =>
      setChoices((current) => ({
        ...current,
        [submissionId]: typeof update === 'function' ? update(current[submissionId] ?? null) : update,
      })),
  });
  // Typed triage notes, answers and saves by report, so a card that moves or leaves on a re-read keeps them.
  const [notes, setNotes] = useState<Record<string, string>>({});
  const notesRef = useRef<Record<string, string>>({});
  const [answerLines, setAnswerLines] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  // Set before the first await, so a second press that lands before React re-renders sends nothing.
  const savingRef = useRef(new Set<string>());
  const noteSetter = useCallback((submissionId: string) => (update: (current: string) => string) => {
    const next = { ...notesRef.current, [submissionId]: update(notesRef.current[submissionId] ?? '') };
    if (!next[submissionId]) delete next[submissionId];
    notesRef.current = next;
    setNotes(next);
  }, []);

  const setLists = useCallback((nextItems: FeedbackItem[], nextClosed: FeedbackItem[]) => {
    itemsRef.current = nextItems;
    closedRef.current = nextClosed;
    setItemsState(nextItems);
    setClosedState(nextClosed);
  }, []);

  /** Reads the queue; reads are numbered and only the newest is shown. A 2xx without its lists is a failed read. */
  const load = useCallback(async (): Promise<'shown' | 'failed' | 'stale'> => {
    const mine = ++newestRead.current;
    const answer = await requestWithDeadline(`${apiBase()}/api/pilot/feedback/list`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      // queue: the gym's whole open list and its newest closed ones; the owner's answer ignores it.
      body: JSON.stringify({ queue: true, limit: 100 }),
    });
    if (mine !== newestRead.current) return 'stale';
    const payload = (answer.kind === 'answered' ? answer.body : undefined) as {
      error?: string;
      scope?: Scope;
      items?: unknown;
      closed?: unknown;
      closed_more?: unknown;
    } | undefined;
    const nextScope: Scope = payload?.scope === 'platform' ? 'platform' : 'organization';
    const readable = answer.kind === 'answered' && answer.ok && Array.isArray(payload?.items)
      && (nextScope === 'platform' || Array.isArray(payload?.closed));
    if (!readable) {
      setErrorMessage((answer.kind === 'answered' && !answer.ok && payload?.error) || 'Unable to load submissions.');
      setIsLoaded(true);
      return 'failed';
    }
    setScope(nextScope);
    // A save that landed after this read set out wins over what the read found for that report.
    const kept = (rows: FeedbackItem[]) => rows.map((item) => {
      const landed = landedSaves.current.get(item.submission_id);
      return landed && mine <= landed.read ? { ...item, ...landed.fields } : item;
    });
    for (const [id, landed] of landedSaves.current) if (mine > landed.read) landedSaves.current.delete(id);
    setLists(kept(payload?.items as FeedbackItem[]), nextScope === 'platform' ? [] : kept(payload?.closed as FeedbackItem[]));
    setClosedMore(nextScope === 'organization' && payload?.closed_more === true);
    setErrorMessage('');
    setIsLoaded(true);
    return 'shown';
  }, [setLists]);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  // Every row on the page, wherever it sits; a closed one re-opened from "Show closed" counts as open.
  const allRows = useMemo(() => [...items, ...closed], [items, closed]);
  const openSafeguarding = useMemo(
    () => allRows.filter((item) => item.route === 'safeguarding' && OPEN_STATUSES.has(item.triage_status)).length,
    [allRows],
  );
  const safeguarding = useMemo(() => items.filter((item) => item.route === 'safeguarding'), [items]);
  const product = useMemo(() => items.filter((item) => item.route !== 'safeguarding'), [items]);
  // A closed report is shown when asked for; one re-opened here stays on screen whatever the control says.
  // A report with a note typed on it stays shown too.
  const closedShown = useMemo(
    // A closed report carrying an answer or a typed note stays shown too: words never go into hiding with their card.
    () => closed.filter((item) => showClosed || OPEN_STATUSES.has(item.triage_status)
      || Boolean(notes[item.submission_id]?.trim()) || Boolean(answerLines[item.submission_id])),
    [closed, showClosed, notes, answerLines],
  );
  // A note typed on a report the newest list no longer holds: kept on screen, never dropped without a word.
  const notesNotSent = useMemo(
    () => Object.entries(notes).filter(([id, text]) => text.trim() && !allRows.some((item) => item.submission_id === id)),
    [notes, allRows],
  );

  // The box on the wall stays shut until a list has come out of it, and is locked when one could not be read, so that is
  // never taken for an empty one. Until there is an answer it has no lock on it: nothing has been refused yet. Slips from
  // the last list that could be read keep it open, with the failure said on its front.
  const lid = !isLoaded ? 'waiting' : !errorMessage || allRows.length > 0 ? 'up' : 'shut';

  const statusNow = (submissionId: string): TriageStatus | null =>
    [...itemsRef.current, ...closedRef.current].find((item) => item.submission_id === submissionId)?.triage_status ?? null;

  // After a save settles, if its card moved (a new card, so its button has gone) and nothing else
  // holds focus, focus that card's answer line.
  const [settledSave, setSettledSave] = useState<{ id: string; count: number } | null>(null);
  useEffect(() => {
    if (!settledSave) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    document.getElementById(`answer-${settledSave.id}`)?.focus({ preventScroll: true });
  }, [settledSave]);

  /** True when the save landed, or a re-read after a lost answer shows the status that was sent. */
  async function saveTriage(submissionId: string, status: TriageStatus): Promise<boolean> {
    if (savingRef.current.has(submissionId)) return false;
    savingRef.current.add(submissionId);
    setSaving(new Set(savingRef.current));
    setAnswerLines((current) => ({ ...current, [submissionId]: '' }));
    const sent = notesRef.current[submissionId] ?? '';
    try {
      const result = await handleTriage(submissionId, status, sent);
      setAnswerLines((current) => ({ ...current, [submissionId]: result.line }));
      // Only a save that landed takes the note out of the box. Words typed while it was on its way
      // stay; the words that went are taken out, so a second save does not add them again.
      if (result.landed) {
        noteSetter(submissionId)((current) => {
          if (current === sent) return '';
          return sent && current.startsWith(sent) ? current.slice(sent.length).replace(/^\s+/, '') : current;
        });
      }
      // The box may follow the report again when the save landed, or when a re-read shows the status sent.
      return result.landed || result.reportReads === status;
    } finally {
      savingRef.current.delete(submissionId);
      setSaving(new Set(savingRef.current));
      setSettledSave((current) => ({ id: submissionId, count: (current?.count ?? 0) + 1 }));
    }
  }

  const noteNow = (submissionId: string) =>
    [...itemsRef.current, ...closedRef.current].find((item) => item.submission_id === submissionId)?.triage_note ?? '';

  async function handleTriage(submissionId: string, status: TriageStatus, note: string): Promise<TriageResult> {
    // Taken at the press: a read that lands while this is on its way may already hold this note.
    const before = noteEndings(noteNow(submissionId), note);
    const answer = await requestWithDeadline(`${apiBase()}/api/pilot/feedback/triage`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ submission_id: submissionId, triage_status: status, triage_note: note }),
    });

    if (answer.kind === 'lost' || answer.status >= 500) {
      // Not known: read again, then say what the record shows.
      const read = await load();
      if (read === 'stale') {
        // A newer read is on its way; the lists on the page may be from before this save.
        return { landed: false, line: 'Not known whether this was saved. The list is being read again: look at this report before saving again. Your note is kept.' };
      }
      const now = read === 'failed' ? null : statusNow(submissionId);
      // An entry with these words that was not there before the send: it may be this one.
      const seen = now !== null && note.trim() !== '' && noteEndings(noteNow(submissionId), note) > before;
      return {
        landed: false,
        reportReads: now,
        line: now
          ? `Not known whether this was saved. The list was read again: this report reads ${now}. ${seen
            ? 'Its notes now hold a new entry with your words, so it may have been saved: look before saving again. Your note is kept.'
            : 'Your note is kept.'}`
          : 'Not known whether this was saved, and the list could not show this report. Your note is kept.',
      };
    }

    const payload = answer.body as {
      error?: string;
      updated?: boolean;
      submission?: { triage_status: TriageStatus; triage_note: string | null };
    } | undefined;

    if (!answer.ok) {
      return { landed: false, line: payload?.error || 'Unable to update this submission. Your note is kept.' };
    }

    // The route answers 200 with updated=false when no row in this gym
    // carries that id, so an ok response alone does not mean a disclosure
    // was actually picked up.
    if (payload?.updated === false) {
      return { landed: false, line: 'That submission is no longer in this gym’s queue, so nothing was changed.' };
    }

    const submission = payload?.submission;
    // What this landed save makes the report: the answer's row, or, with none, the status sent.
    const landedAs = submission
      ? { triage_status: submission.triage_status, triage_note: submission.triage_note }
      : { triage_status: status };
    // A read that set out before now cannot put the report back to what it was before this save.
    landedSaves.current.set(submissionId, { read: newestRead.current, fields: landedAs });
    const update = (rows: FeedbackItem[]) => rows.map((item) => (item.submission_id === submissionId ? { ...item, ...landedAs } : item));
    // The report stays where it is, with its answer, until the list is next read.
    setLists(update(itemsRef.current), update(closedRef.current));
    if (!submission) {
      // A 2xx is a save that landed, whatever its body; the list is read again for what it now holds.
      void load();
      return { landed: true, line: `Marked ${status}.` };
    }
    return { landed: true, line: `Marked ${submission.triage_status}.` };
  }

  return (
    <RoleSessionGate allowedRoles={['admin', 'platform_owner']}>
      <main className="room room--clinic min-h-screen">
        <div {...draw('mx-auto w-full max-w-5xl px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]', s.room)} onKeyUp={newLook ? clearOfTheBars : undefined}>
          {/* Room DNA (clinic): cabinetry, the green banker's shade, and the
              blackletter reserved for the clinic masthead at display size only.
              The eyebrow states --brass-200 because --brass-400 is 3.34:1 on
              .mat-wood's lit edge; full note on /coach/sports-medicine. */}
          {/* Never nearer the edge than 73px: the shade is 89px and its pool of
              light 233px, centred, so 8% alone put the light past a phone's
              screen and widened the page (#1482 item 5). Unchanged above ~900px. */}
          {newLook ? null : <i aria-hidden="true" className="lamp lamp--green right-[max(8%,73px)]" />}
          <header data-kept=""
            {...draw('mat-wood space-y-[var(--s3)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', s.box)}
            {...(newLook ? { 'data-own': true, 'data-lid': lid } : {})}
          >
            <p className="t-eyebrow text-[color:var(--brass-200)]">Safety</p>
            <h1 {...draw('t-gothic text-[color:var(--bone-100)]', s.nameplate)} style={newLook ? undefined : { fontSize: 'var(--t-2xl)' }}>Feedback Triage</h1>
            <p {...draw('t-body max-w-3xl', s.card)}>
              {scope === 'platform'
                ? 'Every gym, with the person who wrote each one reduced to their role and their gym. This view shows whether a frustration is one person or a pattern; the gym that received a submission is the one that works it.'
                : 'Every open report this gym has been told about, with anything an athlete wrote about being hurt or frightened at the top. Closed reports are below.'}
            </p>
            {/* This was the room's one true Law 3 break: --locked-ink as bare
                text, with no glyph, no uppercase label and no .alert chassis --
                colour carrying the whole meaning on its own, in the red this
                room reserves for a medical stop (OW25-48 A), over a failed
                read of the feedback queue. It gets the chassis every other
                notice in this room now wears, one rung down. */}
            {errorMessage ? (
              <div role="alert" className="alert alert--warning">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-title">Attention</p>
                  <p className="alert-msg">{errorMessage}</p>
                </div>
              </div>
            ) : null}
          </header>

          {/* The old look says nothing while the list is on its way; here a shut box would say it for us, wrongly. */}
          {newLook && !isLoaded ? <p role="status" className={s.slate} data-paper>Loading…</p> : null}

          {notesNotSent.map(([id, text]) => (
            <div key={id} role="status" className={newLook ? 'alert alert--warning' : 'alert alert--warning mt-[var(--s5)]'}>
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">No longer in the list</p>
                <p className="alert-msg">A report you typed a note on is no longer in this list. Your note was not sent:</p>
                <p className="t-body mt-[var(--s2)] whitespace-pre-wrap">{text}</p>
                <button type="button" className="btn btn--ghost mt-[var(--s2)]" onClick={() => noteSetter(id)(() => '')}>
                  Put away
                </button>
              </div>
            </div>
          ))}

          {/* Counted by status over every row on the page, wherever it sits: only open safeguarding reports. None open, no banner. */}
          {openSafeguarding > 0 ? (
            <section className={newLook ? undefined : 'mt-[var(--s5)]'}>
              <div {...draw('mat-leather--raised rounded-[var(--r-lg)] border border-[color:var(--restricted)] px-[var(--s4)] py-[var(--s3)]', s.today, true)}>
                <h2 className="t-command" style={newLook ? undefined : { fontSize: 'var(--t-lg)' }}>
                  {openSafeguarding === 1
                    ? '1 submission needs a person today'
                    : `${openSafeguarding} submissions need a person today`}
                </h2>
                <p className="t-body mt-[var(--s2)]">
                  An athlete wrote about being hurt, frightened, or not wanting to be here. All they were
                  told is: &ldquo;{FEEDBACK_ACKNOWLEDGEMENT}&rdquo; They were not promised a reply or a
                  conversation, so they do not know one is coming.
                </p>
                {errorMessage ? (
                  <p className="t-body mt-[var(--s2)]">
                    The list could not be read again, so this count is from the last list that could be read.
                  </p>
                ) : null}
              </div>
            </section>
          ) : null}

          {safeguarding.length > 0 ? (
            <section className={newLook ? undefined : 'mt-[var(--s5)]'}>
              <div {...draw('grid gap-[var(--s4)]', s.slips)}>
                {safeguarding.map((item) => (
                  <SubmissionCard
                    newLook={newLook}
                    key={item.submission_id}
                    item={item}
                    scope={scope}
                    onSave={(status) => saveTriage(item.submission_id, status)}
                    note={notes[item.submission_id] ?? ''}
                    setNote={noteSetter(item.submission_id)}
                    answerLine={answerLines[item.submission_id] ?? ''}
                    isSaving={saving.has(item.submission_id)}
                    choice={choiceFor(item.submission_id)}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {product.length > 0 ? (
            <section className={newLook ? undefined : 'mt-[var(--s6)]'}>
              <h2 {...draw('t-command', s.strip)} style={newLook ? undefined : { fontSize: 'var(--t-lg)' }}>
                Bugs, frustrations and ideas
              </h2>
              <div {...draw('mt-[var(--s4)] grid gap-[var(--s4)]', s.slips)}>
                {product.map((item) => (
                  <SubmissionCard
                    newLook={newLook}
                    key={item.submission_id}
                    item={item}
                    scope={scope}
                    onSave={(status) => saveTriage(item.submission_id, status)}
                    note={notes[item.submission_id] ?? ''}
                    setNote={noteSetter(item.submission_id)}
                    answerLine={answerLines[item.submission_id] ?? ''}
                    isSaving={saving.has(item.submission_id)}
                    choice={choiceFor(item.submission_id)}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {scope === 'organization' && isLoaded && !errorMessage && items.length === 0 && (closed.length > 0 || closedMore) ? (
            <p {...draw('t-body mt-[var(--s5)]', s.slate, true)}>No open reports.</p>
          ) : null}

          {scope === 'organization' && (closed.length > 0 || closedMore) ? (
            <section {...draw('mt-[var(--s6)]', s.closed)}>
              <h2 {...draw('t-command', s.strip)} style={newLook ? undefined : { fontSize: 'var(--t-lg)' }}>Closed reports</h2>
              <button
                type="button"
                className={newLook ? 'btn btn--ghost' : 'btn btn--ghost mt-[var(--s3)]'}
                aria-expanded={showClosed}
                onClick={() => setShowClosed((shown) => !shown)}
              >
                {showClosed ? 'Hide closed' : 'Show closed'}
              </button>
              {showClosed && closedMore ? (
                <p {...draw('t-body mt-[var(--s3)]', s.slate, true)}>
                  Showing the newest {CLOSED_SHOWN} closed reports. Older closed reports are not shown here.
                </p>
              ) : null}
              {closedShown.length > 0 ? (
                <div {...draw('mt-[var(--s4)] grid gap-[var(--s4)]', s.slips)}>
                  {closedShown.map((item) => (
                    <SubmissionCard
                      newLook={newLook}
                      amongClosed
                      key={item.submission_id}
                      item={item}
                      scope={scope}
                      onSave={(status) => saveTriage(item.submission_id, status)}
                      note={notes[item.submission_id] ?? ''}
                      setNote={noteSetter(item.submission_id)}
                      answerLine={answerLines[item.submission_id] ?? ''}
                      isSaving={saving.has(item.submission_id)}
                    choice={choiceFor(item.submission_id)}
                    />
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}

          {isLoaded && !errorMessage && items.length === 0 && closed.length === 0 ? (
            <p {...draw('t-body mt-[var(--s6)]', s.slate, true)}>Nobody has sent anything yet.</p>
          ) : null}

          <div className={newLook ? undefined : 'mt-[var(--s6)]'}>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
