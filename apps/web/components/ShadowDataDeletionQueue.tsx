'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymStamp } from '@/src/lib/gymTime';

/**
 * The review that POST /api/pilot/shadow/data has been promising.
 *
 * That route answers `fulfillment: 'manual_review_required'` and files a row
 * in pilot.shadow_data_deletion_requests. Until this queue existed, the only
 * read of that table anywhere was the writer's own idempotency check -- so the
 * review was a promise nothing could keep.
 *
 * WHY IT LIVES ON THE COMPLIANCE CENTER. This is a data-subject request queue,
 * and the compliance center is where this platform already puts rows a human
 * owes an answer to. A deletion request buried on a SHADOW admin page would be
 * reachable and still not looked at.
 */

export type ShadowDeletionRequestStatus = 'pending' | 'approved' | 'completed' | 'denied';

export interface ShadowDeletionRequestRow {
  requestId: string;
  accountId: string;
  status: ShadowDeletionRequestStatus;
  requestedAt: string;
  completedAt: string | null;
  processedBy: string | null;
  conversationsPending: number;
  /** Flagged for review (a review entry or a safety escalation points at it): kept, not cleared. */
  conversationsHeld?: number;
}

/* Law 3: state carries a glyph and an uppercase word, never colour alone --
   the same ladder the rest of this room uses.

   `pending` is --restricted and NOT --locked. --locked means the top of the
   safety ladder, a person who may not participate; a data
   request waiting on an admin is work owed, not a child in danger. */
const STATUS_BADGE: Record<ShadowDeletionRequestStatus, { rung: string; glyph: string; label: string }> = {
  pending: { rung: 'badge--restricted', glyph: '▲', label: 'AWAITING REVIEW' },
  approved: { rung: 'badge--restricted', glyph: '◈', label: 'APPROVED' },
  completed: { rung: 'badge--cleared', glyph: '✓', label: 'CLEARED' },
  denied: { rung: 'badge--monitor', glyph: '◉', label: 'DENIED' },
};

// A request that has not answered in this long, headers and body together, is
// given up: a send as "not known", a read as failed.
const REQUEST_TIMEOUT_MS = 30_000;

// body is undefined when it could not be read (not JSON, or it stalled).
async function request(url: string, init: RequestInit = {}): Promise<{ ok: boolean; status: number; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, credentials: 'include', signal: controller.signal });
    const body: unknown = await res.json().catch(() => undefined);
    return { ok: res.ok, status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

type QueueRead = { kind: 'read'; rows: ShadowDeletionRequestRow[] } | { kind: 'failed' };

const QUEUE_URL = () => `${apiBase()}/api/pilot/admin/shadow-data-requests`;

export default function ShadowDataDeletionQueue() {
  const [rows, setRows] = useState<ShadowDeletionRequestRow[]>([]);
  /* Four states, not two. "Nobody has asked" and "nobody could tell whether
     anybody asked" are opposite facts about a queue of children's data
     requests, and rendering the second as the first is how an unread queue
     looks handled. */
  const [state, setState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  // A read after the first one failed: the rows stay, and the page says they
  // may be out of date.
  const [rereadFailed, setRereadFailed] = useState(false);
  const [moreDecided, setMoreDecided] = useState<number | null>(null);
  // While a decision is out, and until the queue has been read after it,
  // every row's buttons are aria-disabled (a disabled button drops focus)
  // and the ref makes a second press send nothing.
  const busyRef = useRef(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [armedId, setArmedId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  // Reads are numbered; only the newest lands. The first load, a read after a
  // decision and one after an unknown answer can overlap.
  const readSeqRef = useRef(0);
  const loadedOnceRef = useRef(false);
  const noticeRef = useRef<HTMLParagraphElement | null>(null);
  const rowMessageRefs = useRef<Map<string, HTMLParagraphElement>>(new Map());
  const rowRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  const pendingFocusRef = useRef<string | null>(null);

  const load = useCallback(async (): Promise<QueueRead> => {
    const seq = ++readSeqRef.current;
    let read: QueueRead;
    let decidedLimit: number | null = null;
    try {
      const res = await request(QUEUE_URL(), { method: 'GET' });
      const payload = res.body as { ok?: boolean; items?: unknown; decidedLimit?: unknown; moreDecided?: unknown } | undefined;
      if (!res.ok || payload?.ok !== true || !Array.isArray(payload.items)) throw new Error('queue read failed');
      read = { kind: 'read', rows: payload.items as ShadowDeletionRequestRow[] };
      if (payload.moreDecided === true && typeof payload.decidedLimit === 'number') decidedLimit = payload.decidedLimit;
    } catch {
      read = { kind: 'failed' };
    }
    if (seq !== readSeqRef.current) return read;
    if (read.kind === 'read') {
      loadedOnceRef.current = true;
      setRows(read.rows);
      setMoreDecided(decidedLimit);
      setRereadFailed(false);
      setState('loaded');
    } else if (loadedOnceRef.current) {
      setRereadFailed(true);
    } else {
      setState('unavailable');
    }
    return read;
  }, []);

  /* The IIFE is not decoration: react-hooks/set-state-in-effect reads through
     a useCallback declared in the same component and flags `void load()` as a
     synchronous setState in an effect body. Wrapping the await keeps the rule
     satisfied and matches how every other admin surface here loads (see
     compliance-center/page.tsx). */
  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  // After a decision, focus goes to the line that says what happened, without
  // scrolling, and only if nothing else holds it (the body, or this row).
  useEffect(() => {
    const target = pendingFocusRef.current;
    if (target === null) return;
    pendingFocusRef.current = null;
    const element = target === '' ? noticeRef.current : rowMessageRefs.current.get(target);
    element?.focus({ preventScroll: true });
  }, [notice, rowErrors, rows]);

  const planFocus = (requestId: string, onNotice: boolean) => {
    const active = document.activeElement;
    const free = !active || active === document.body || Boolean(rowRefs.current.get(requestId)?.contains(active));
    if (free) pendingFocusRef.current = onNotice ? '' : requestId;
  };

  const sayOnRow = (requestId: string, words: string) =>
    setRowErrors((prev) => ({ ...prev, [requestId]: words }));

  async function act(row: ShadowDeletionRequestRow, action: 'complete' | 'deny') {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyId(row.requestId);
    setSendingId(row.requestId);
    sayOnRow(row.requestId, '');
    setNotice('');
    let res: Awaited<ReturnType<typeof request>> | null = null;
    try {
      res = await request(QUEUE_URL(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ request_id: row.requestId, action }),
      });
    } catch {
      res = null;
    }
    setSendingId(null);
    const payload = (res?.body ?? {}) as {
      error?: unknown;
      conversationsCleared?: number;
      conversationsHeld?: number;
      correctionTextsCleared?: number;
    };

    if (res?.ok) {
      /* A 2xx is recorded, whatever its body. The count comes from the
         SERVER's answer, not from the conversationsPending this row was
         rendered with: the person can have deleted conversations themselves
         since. Without a count, nothing is said about one. */
      const cleared = payload.conversationsCleared;
      const held = typeof payload.conversationsHeld === 'number' ? payload.conversationsHeld : 0;
      const typed = payload.correctionTextsCleared;
      planFocus(row.requestId, true);
      setNotice(
        action === 'deny'
          ? 'Request denied. Nothing was deleted, and the denial is on the record with your name against it.'
          : typeof cleared === 'number'
            ? `Cleared ${cleared} ${cleared === 1 ? 'conversation' : 'conversations'}.`
              + (held > 0 ? ` Kept ${held} flagged for review for two years.` : '')
              + (typeof typed === 'number'
                ? ` Cleared what they typed into ${typed} ${typed === 1 ? 'memory correction' : 'memory corrections'};`
                  + ' the record of each correction is kept.'
                : '')
            : 'Request completed.',
      );
      setArmedId(null);
      await load();
    } else if (res && res.status >= 400 && res.status < 500) {
      // A refusal, in the server's words. The queue is read again so the row
      // shows how it was decided instead of keeping live buttons.
      planFocus(row.requestId, false);
      sayOnRow(row.requestId, typeof payload.error === 'string' && payload.error ? payload.error : 'The request was not updated.');
      await load();
    } else {
      // A 5xx, a dropped connection or no answer: not known.
      planFocus(row.requestId, false);
      sayOnRow(row.requestId, 'It is not known whether this was recorded. The queue is being read again.');
      const read = await load();
      const now = read.kind === 'read' ? read.rows.find((item) => item.requestId === row.requestId) : undefined;
      sayOnRow(row.requestId, `It is not known whether this was recorded. ${
        read.kind === 'failed'
          ? 'The queue could not be read again. Reload before acting on it.'
          : !now
            ? 'The queue no longer shows this request.'
            : now.status === 'completed'
              ? 'The queue now shows this request as cleared.'
              : now.status === 'denied'
                ? 'The queue now shows this request as denied.'
                : 'The queue still shows this request waiting. You can try again.'
      }`);
    }
    busyRef.current = false;
    setBusyId(null);
  }

  const open = rows.filter((row) => row.status === 'pending' || row.status === 'approved');

  return (
    <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)]">
      <h3 className="t-eyebrow">SHADOW history deletion requests</h3>
      {/* "Flagged for review", not "under a safeguarding review": the review
          entry the Library-empty notice writes cannot be told apart from a
          safety entry and holds a chat the same way (Overwatch, Q3 = A + C on
          #2062). The member's words are Jason's (Q1, "A for both"). */}
      <p className="t-muted mt-[var(--s2)]">
        A member asked for their SHADOW conversation history to be cleared. Completing a request
        clears it now, except a conversation flagged for review, which is kept for two years. It
        also clears what they typed into a memory correction; the record of each correction is
        kept. Nothing here touches their account, sessions or records.
      </p>

      {state === 'loading' && <p className="t-muted mt-[var(--s3)]">Loading requests...</p>}

      {state === 'unavailable' && (
        /* Never "no requests". An unreadable queue and an empty one are
           opposite answers to "does anybody here owe a child a decision". */
        <p className="t-body mt-[var(--s3)] text-[color:var(--restricted-ink)]">
          The request queue could not be read. This is not the same as there being none —
          reload before concluding the queue is clear.
        </p>
      )}

      {state === 'loaded' && rereadFailed && (
        <p role="alert" className="t-body mt-[var(--s3)] text-[color:var(--restricted-ink)]">
          The queue could not be read again, so what is shown may be out of date. Reload before
          concluding anything from it.
        </p>
      )}

      {/* Said only over a read that succeeded: the server reads every open
          request, so none in it means none is on file. */}
      {state === 'loaded' && !rereadFailed && open.length === 0 && (
        <p className="t-muted mt-[var(--s3)]">No requests are waiting on a decision.</p>
      )}

      {notice && <p ref={noticeRef} tabIndex={-1} role="status" className="t-body mt-[var(--s3)]">{notice}</p>}

      {state === 'loaded' && rows.length > 0 && (
        <ul className="mt-[var(--s3)] space-y-[var(--s3)]">
          {rows.map((row) => {
            const badge = STATUS_BADGE[row.status];
            const armed = armedId === row.requestId;
            const sending = sendingId === row.requestId;
            const actionable = row.status === 'pending' || row.status === 'approved';
            return (
              <li
                key={row.requestId}
                ref={(element) => {
                  if (element) rowRefs.current.set(row.requestId, element);
                  else rowRefs.current.delete(row.requestId);
                }}
                className="rounded-[var(--r-sm)] border border-[color:rgb(var(--brass-400-rgb)_/_.18)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-[var(--s2)]">
                  <span className="t-body font-semibold">{row.accountId}</span>
                  <span className={`badge ${badge.rung}`}>{badge.glyph} {badge.label}</span>
                </div>
                <p className="t-muted mt-[var(--s2)]">
                  Asked {formatGymStamp(row.requestedAt) ?? row.requestedAt}
                  {row.completedAt
                    ? ` · handled ${formatGymStamp(row.completedAt) ?? row.completedAt}`
                    : ''}
                </p>
                {actionable && (
                  <p className="t-muted">
                    {row.conversationsPending}{' '}
                    {row.conversationsPending === 1 ? 'conversation' : 'conversations'} would be
                    cleared.
                    {(row.conversationsHeld ?? 0) > 0
                      ? ` ${row.conversationsHeld} flagged for review would be kept for two years.`
                      : ''}
                  </p>
                )}

                {actionable && (armed ? (
                  <>
                    <p className="t-body mt-[var(--s2)]">
                      This clears their SHADOW conversation history now: what they typed is
                      deleted, and SHADOW&apos;s replies are kept with their account and the names on
                      record for them taken off. A conversation flagged for review is kept as it is
                      for two years, then cleared the same way. What they typed into a memory
                      correction is cleared too; the record of each correction is kept. It cannot be
                      undone from here.
                    </p>
                    <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
                      <button
                        type="button"
                        aria-disabled={busyId !== null}
                        aria-busy={sending}
                        onClick={() => void act(row, 'complete')}
                        className="btn btn--ghost"
                      >
                        {sending ? 'Clearing…' : 'Clear the history'}
                      </button>
                      <button
                        type="button"
                        aria-disabled={busyId !== null}
                        onClick={() => { if (!busyRef.current) setArmedId(null); }}
                        className="btn btn--ghost"
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]">
                    <button
                      type="button"
                      aria-disabled={busyId !== null}
                      aria-label={`Review the deletion request from ${row.accountId}`}
                      onClick={() => { if (!busyRef.current) setArmedId(row.requestId); }}
                      className="btn btn--ghost"
                    >
                      Review
                    </button>
                    <button
                      type="button"
                      aria-disabled={busyId !== null}
                      aria-busy={sending}
                      aria-label={`Deny the deletion request from ${row.accountId}`}
                      onClick={() => void act(row, 'deny')}
                      className="btn btn--ghost"
                    >
                      Deny
                    </button>
                  </div>
                ))}

                {rowErrors[row.requestId] && (
                  <p
                    ref={(element) => {
                      if (element) rowMessageRefs.current.set(row.requestId, element);
                      else rowMessageRefs.current.delete(row.requestId);
                    }}
                    tabIndex={-1}
                    aria-live="polite"
                    className="mt-[var(--s2)] text-[color:var(--restricted-ink)]"
                  >
                    {rowErrors[row.requestId]}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {state === 'loaded' && moreDecided !== null && (
        <p className="t-muted mt-[var(--s3)]">
          Showing the {moreDecided} most recently decided requests. Older decided requests are on
          file and not shown here.
        </p>
      )}
    </section>
  );
}
