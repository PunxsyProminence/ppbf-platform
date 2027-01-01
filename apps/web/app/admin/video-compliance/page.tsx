"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateTimeShort } from '@/src/lib/gymTime';
import { useDialogFocusTrap } from '@/src/lib/useDialogFocusTrap';
import AboveTheBars from '@/components/AboveTheBars';
import BackHome from '@/components/BackHome';

interface PendingPublication {
  publication_id: string;
  title: string;
  description: string;
  athlete_id: string;
  athlete_name: string | null;
  uploader_account_id: string;
  uploader_name: string | null;
  created_at: string;
  compliance_check_status: string;
  previous_review_note: string | null;
  stream_url: string | null;
  // Why stream_url is null when guardian consent stopped it; the route's
  // mintQueuePlayback. 'consent_unverified' has no label of its own.
  playback_blocked?: 'consent_withdrawn' | 'photo_only' | 'consent_unverified' | null;
}

// Owner ruling 2026-10-05 (option B): the two labels, in Jason's words.
const PLAYBACK_BLOCKED_LABEL: Partial<Record<NonNullable<PendingPublication['playback_blocked']>, string>> = {
  consent_withdrawn: 'Consent withdrawn',
  photo_only: 'Photos only',
};

// No name came back for the uploader: said in the platform's words for that
// (FAMILY_NAME_FLOOR, profileIdentity.ts), never by account id (A-016).
const NO_UPLOADER_NAME = 'Gym member';

interface DraftPublication {
  publication_id: string;
  title: string;
  description: string;
  athlete_id: string;
  athlete_name: string | null;
  uploader_account_id: string;
  uploader_name: string | null;
  created_at: string;
}

// Published and retracted rows share the drafts' light shape -- suppressing
// or reopening a publication is not reviewing it, so no stream or prior
// note is surfaced.
type PublishedPublication = DraftPublication;
type RetractedPublication = DraftPublication;

type Decision = 'approve' | 'reject' | 'request_changes';

/* VIDREVIEW-1 PR b2: the two waiting lists page, oldest first, and each has its own cursor. A read is good only if every
   part of ITS shape validates (the first read: both arrays and both flags; a "Show more" answer: only the named list's
   array and flag), and a cursor, when more exists, has a parseable date and a non-empty id. Anything else is a failed read,
   never "Nothing pending". */
interface QueueCursor {
  after_at: string;
  after_id: string;
}
type WaitingList = 'waiting' | 'drafts';

function readCursor(raw: unknown): QueueCursor | null | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { after_at: at, after_id: id } = raw as Partial<QueueCursor>;
  if (typeof at !== 'string' || typeof id !== 'string' || id.trim() === '' || Number.isNaN(new Date(at).getTime())) return undefined;
  return { after_at: at, after_id: id };
}

/* One list's part of an answer: its rows, whether more exist, and the cursor for them; null when the part is not good. */
function readListPart<T>(payload: Record<string, unknown>, rows: string, more: string, cursor: string): { rows: T[]; more: boolean; cursor: QueueCursor | null } | null {
  const list = payload[rows];
  const flag = payload[more];
  if (!Array.isArray(list) || typeof flag !== 'boolean') return null;
  if (!flag) return { rows: list as T[], more: false, cursor: null };
  const next = readCursor(payload[cursor]);
  return next ? { rows: list as T[], more: true, cursor: next } : null;
}

const DECISION_LABEL: Record<Decision, string> = {
  approve: 'Approve',
  reject: 'Reject',
  request_changes: 'Request Changes',
};

/**
 * The three decisions that require a written reason about footage of a child.
 * All three used to collect it in window.prompt(): unstyled browser chrome
 * with no room, no material, no glyph and no kiosk sizing, on the console
 * that decides whether a minor's video is distributed. They share one dialog
 * now, built to the shape /admin/compliance-center already uses.
 */
type ReasonDecision = 'reject' | 'request_changes' | 'retract';

const REASON_DIALOG: Record<ReasonDecision, { heading: string; label: string; body: string; confirm: string }> = {
  reject: {
    heading: 'Reject this video',
    label: 'Reason for rejecting (required)',
    body: 'The uploader is told why. Rejecting stops distribution; it does not delete the footage or the record.',
    confirm: 'Reject',
  },
  request_changes: {
    heading: 'Request changes',
    label: 'What has to change before this can be approved (required)',
    body: 'This goes back to whoever submitted it, and it is the only thing they will have to work from.',
    confirm: 'Request changes',
  },
  retract: {
    heading: 'Retract from distribution',
    label: 'Reason for retracting (required)',
    body: 'This lands on the shelf row and in the audit trail. Getting it back means a fresh review and a fresh publish, each re-checking guardian consent — not an undo.',
    confirm: 'Retract',
  },
};

function formatDate(value: string): string {
  return formatGymDateTimeShort(value) ?? value;
}

export default function VideoCompliancePage() {
  const [items, setItems] = useState<PendingPublication[] | null>(null);
  const [drafts, setDrafts] = useState<DraftPublication[]>([]);
  const [published, setPublished] = useState<PublishedPublication[]>([]);
  const [retracted, setRetracted] = useState<RetractedPublication[]>([]);
  const [errorMessage, setErrorMessage] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  // More than a page is waiting (VIDREVIEW-1 PR b2). The cursors live in refs so a press always sends the current one.
  const [itemsMore, setItemsMore] = useState(false);
  const [draftsMore, setDraftsMore] = useState(false);
  const cursors = useRef<Record<WaitingList, QueueCursor | null>>({ waiting: null, drafts: null });
  const [moreLoading, setMoreLoading] = useState<Record<WaitingList, boolean>>({ waiting: false, drafts: false });
  const [moreError, setMoreError] = useState<Record<WaitingList, string>>({ waiting: '', drafts: '' });
  const [moreNote, setMoreNote] = useState<Record<WaitingList, string>>({ waiting: '', drafts: '' });
  const moreBusy = useRef<Record<WaitingList, boolean>>({ waiting: false, drafts: false });
  const moreSeq = useRef<Record<WaitingList, number>>({ waiting: 0, drafts: 0 });
  // A reset that lands bumps the generation: a "Show more" answer sent before it is dropped.
  const generation = useRef(0);
  const itemsRef = useRef<PendingPublication[] | null>(null);
  // After a failed reset the loaded rows stay visible but are not current: play and decide wait for a re-read.
  const [stale, setStale] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const pendingFocus = useRef<{ list: WaitingList; id: string | null; more: boolean } | null>(null);
  const queueHeadingRef = useRef<HTMLHeadingElement>(null);
  const draftsHeadingRef = useRef<HTMLHeadingElement>(null);
  const showMoreRefs = useRef<Record<WaitingList, HTMLButtonElement | null>>({ waiting: null, drafts: null });
  // Per-row, not a single scalar -- deciding on one video must never disable
  // or re-enable a different row's still-in-flight buttons.
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  // Two decisions on two different rows can each trigger their own reload;
  // nothing guarantees the HTTP responses land in the order they were sent.
  // A generation counter lets a fresher request always win, even if its
  // response arrives before an older, now-stale one's.
  const loadSeq = useRef(0);
  const [reasonFor, setReasonFor] = useState<{ publicationId: string; decision: ReasonDecision } | null>(null);
  const [reason, setReason] = useState('');
  const [reasonRefusal, setReasonRefusal] = useState('');
  const closeReasonDialog = useCallback(() => {
    setReasonFor(null);
    setReason('');
    setReasonRefusal('');
  }, []);
  const reasonDialogRef = useDialogFocusTrap<HTMLDivElement>({
    open: reasonFor !== null,
    onClose: closeReasonDialog,
  });

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/video-compliance`, { credentials: 'include' });
      const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (seq !== loadSeq.current) return;
      if (!response.ok) {
        throw new Error(typeof payload.error === 'string' && payload.error ? payload.error : 'Unable to load the compliance review queue.');
      }
      const waiting = readListPart<PendingPublication>(payload, 'items', 'items_more', 'items_next_cursor');
      const draftPart = readListPart<DraftPublication>(payload, 'drafts', 'drafts_more', 'drafts_next_cursor');
      if (!waiting || !draftPart) throw new Error('Unable to load the compliance review queue.');
      generation.current += 1;
      itemsRef.current = waiting.rows;
      cursors.current = { waiting: waiting.cursor, drafts: draftPart.cursor };
      setItems(waiting.rows);
      setItemsMore(waiting.more);
      setDrafts(draftPart.rows);
      setDraftsMore(draftPart.more);
      setPublished(Array.isArray(payload.published) ? (payload.published as PublishedPublication[]) : []);
      setRetracted(Array.isArray(payload.retracted) ? (payload.retracted as RetractedPublication[]) : []);
      setMoreError({ waiting: '', drafts: '' });
      setMoreNote({ waiting: '', drafts: '' });
      setStale(false);
      setRefreshError('');
      setErrorMessage('');
    } catch (error) {
      if (seq !== loadSeq.current) return;
      if (itemsRef.current !== null) {
        // Rows are on screen: they stay, marked not current, and the page says so (never "Nothing pending", never cleared).
        setStale(true);
        setRefreshError('The queue could not be refreshed. Try again.');
        return;
      }
      itemsRef.current = [];
      setItems([]);
      setDrafts([]);
      setPublished([]);
      setRetracted([]);
      setErrorMessage(error instanceof Error ? error.message : 'Unable to load the compliance review queue.');
    }
  }, []);

  // "Show more" on one list: the same GET naming that list and its own cursor. Only the named list's part must validate.
  async function showMore(list: WaitingList) {
    const cursor = cursors.current[list];
    if (moreBusy.current[list] || stale || !cursor) return;
    moreBusy.current[list] = true;
    setMoreLoading((current) => ({ ...current, [list]: true }));
    setMoreError((current) => ({ ...current, [list]: '' }));
    setMoreNote((current) => ({ ...current, [list]: '' }));
    const id = ++moreSeq.current[list];
    const mine = generation.current;
    try {
      const query = new URLSearchParams({ list, after_at: cursor.after_at, after_id: cursor.after_id });
      const response = await fetch(`${apiBase()}/api/pilot/admin/video-compliance?${query.toString()}`, { credentials: 'include' });
      if (!response.ok) throw new Error('read failed');
      const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const part = list === 'waiting'
        ? readListPart<PendingPublication>(payload, 'items', 'items_more', 'items_next_cursor')
        : readListPart<DraftPublication>(payload, 'drafts', 'drafts_more', 'drafts_next_cursor');
      if (!part) throw new Error('read failed');
      if (id !== moreSeq.current[list] || mine !== generation.current) return;
      cursors.current[list] = part.cursor;
      if (list === 'waiting') {
        const shown = new Set((itemsRef.current ?? []).map((row) => row.publication_id));
        const added = (part.rows as PendingPublication[]).filter((row) => !shown.has(row.publication_id));
        pendingFocus.current = { list, id: added[0]?.publication_id ?? null, more: part.more };
        itemsRef.current = [...(itemsRef.current ?? []), ...added];
        setItems(itemsRef.current);
        setItemsMore(part.more);
      } else {
        const shown = new Set(drafts.map((row) => row.publication_id));
        const added = (part.rows as DraftPublication[]).filter((row) => !shown.has(row.publication_id));
        pendingFocus.current = { list, id: added[0]?.publication_id ?? null, more: part.more };
        setDrafts((current) => [...current, ...added]);
        setDraftsMore(part.more);
      }
      setMoreNote((current) => ({ ...current, [list]: part.more ? 'More added.' : 'That is all of them.' }));
    } catch {
      if (id === moreSeq.current[list] && mine === generation.current) {
        setMoreError((current) => ({ ...current, [list]: 'More could not be read. Try again.' }));
      }
    } finally {
      moreBusy.current[list] = false;
      setMoreLoading((current) => ({ ...current, [list]: false }));
    }
  }

  // Focus stays in the list: after a decision removes a row, on the next row's first control (or the list heading when none
  // is left); after "Show more" when its button goes away, on the first added row (or the list heading).
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    if (target.more && showMoreRefs.current[target.list]) return;
    const row = target.id
      ? Array.from(document.querySelectorAll<HTMLElement>('[data-queue-row]')).find((el) => el.dataset.queueRow === `${target.list}:${target.id}`)
      : undefined;
    const control = row?.querySelector<HTMLElement>('button:not([disabled])') ?? row ?? null;
    (control ?? (target.list === 'waiting' ? queueHeadingRef.current : draftsHeadingRef.current))?.focus({ preventScroll: true });
  }, [items, drafts, itemsMore, draftsMore]);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  async function decide(publicationId: string, decision: Decision, reasonText = '') {
    if (stale) return;
    let note = '';
    if (decision !== 'approve') {
      note = reasonText.trim();
      if (!note) {
        // The dialog stays open with the refusal beside the field, rather than
        // closing and dropping a message somewhere else on the page.
        setReasonRefusal(`${DECISION_LABEL[decision]} needs a stated reason — nothing was recorded.`);
        return;
      }
      closeReasonDialog();
    }

    setPendingIds((prev) => new Set(prev).add(publicationId));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/video-compliance`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publication_id: publicationId, decision, note: note || undefined }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error || 'Unable to record the decision.');
      }
      setActionMessage(
        decision === 'approve'
          ? 'Video approved for publication.'
          : decision === 'reject'
            ? 'Video rejected.'
            : 'Changes requested.',
      );
      // The decided row leaves at once; focus goes to the next row's first control, or to the list heading.
      const current = itemsRef.current ?? [];
      const at = current.findIndex((row) => row.publication_id === publicationId);
      pendingFocus.current = { list: 'waiting', id: current[at + 1]?.publication_id ?? null, more: false };
      itemsRef.current = current.filter((row) => row.publication_id !== publicationId);
      setItems(itemsRef.current);
      await load();
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : 'Unable to record the decision.');
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(publicationId);
        return next;
      });
    }
  }

  // The submit route enforces everything that matters (role, org scope,
  // draft-only CAS); this is just the console's lever for a draft whose
  // coach cannot or will not press their own button -- typically one who
  // left the gym.
  async function submitDraft(publicationId: string) {
    if (stale) return;
    setPendingIds((prev) => new Set(prev).add(publicationId));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/publications/submit`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publication_id: publicationId }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error || 'Unable to submit the draft for review.');
      }
      setActionMessage('Draft submitted into the review queue.');
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : 'Unable to submit the draft for review.');
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(publicationId);
        return next;
      });
      await load();
    }
  }

  // Retract requires a stated reason (it lands on the shelf row and in the
  // audit trail); reopen sends a retracted item back into THIS queue, never
  // directly back to published -- fresh review and fresh publish, each with
  // its own consent gate, still stand between it and distribution.
  async function lifecycle(publicationId: string, decision: 'retract' | 'reopen_review', reasonText = '') {
    // A list that is not current allows no action of any kind (also an already-open retract reason form).
    if (stale) return;
    let note = '';
    if (decision === 'retract') {
      note = reasonText.trim();
      if (!note) {
        setReasonRefusal('Retract needs a stated reason — nothing was recorded.');
        return;
      }
      closeReasonDialog();
    }

    setPendingIds((prev) => new Set(prev).add(publicationId));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/video-compliance`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publication_id: publicationId, decision, note: note || undefined }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error || 'Unable to record the change.');
      }
      setActionMessage(
        decision === 'retract'
          ? 'Publication retracted from distribution.'
          : 'Publication reopened into the review queue.',
      );
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : 'Unable to record the change.');
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(publicationId);
        return next;
      });
      await load();
    }
  }

  const isLoading = items === null;

  return (
    <RoleSessionGate allowedRoles={['admin']}>
      <main className="room room--clinic min-h-screen">
        <div className="mx-auto w-full max-w-6xl px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]">
          {/* Room DNA (clinic): cabinetry, the green banker's shade, and the
              blackletter reserved for the clinic masthead at display size only.
              The eyebrow states --brass-200 because --brass-400 is 3.34:1 on
              .mat-wood's lit edge; full note on /coach/sports-medicine. */}
          {/* Never nearer the edge than 73px: the shade is 89px and its pool of
              light 233px, centred, so 8% alone put the light past a phone's
              screen and widened the page (#1482 item 5). Unchanged above ~900px. */}
          <i aria-hidden="true" className="lamp lamp--green right-[max(8%,73px)]" />
          <header className="mat-wood rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]">
            <p className="t-eyebrow text-[color:var(--brass-200)]">Safety</p>
            <h1
              className="t-gothic mt-[var(--s3)] text-[color:var(--bone-100)]"
              style={{ fontSize: 'var(--t-2xl)' }}
            >
              Video Compliance Review
            </h1>
            <p className="t-body mt-[var(--s3)] max-w-4xl">
              Every submission waits here before it can be published. Check for appropriate content, that every
              visible athlete is covered by consent, and for privacy-violating audio -- then approve, reject, or
              request changes. Every decision is logged with who, when, and why.
            </p>
            {/* A queue that would not load is a network fact, not a medical or
                safeguarding one, and --locked red is what this room says for
                the latter. --restricted carries it, with the glyph kept and
                the uppercase label Law 3 asks for added. */}
            {errorMessage ? (
              <div role="alert" className="alert alert--warning mt-[var(--s3)]">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-title">Attention</p>
                  <p className="alert-msg">{errorMessage}</p>
                </div>
              </div>
            ) : null}
            {actionMessage ? <p className="t-body mt-[var(--s3)] font-semibold text-[color:var(--brass-300)]">{actionMessage}</p> : null}
            {refreshError ? (
              <div role="alert" className="alert alert--warning mt-[var(--s3)]">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-msg">{refreshError}</p>
                  <button type="button" onClick={() => void load()} className="btn--lever mt-[var(--s2)] min-h-[44px]">Try again</button>
                </div>
              </div>
            ) : null}
          </header>

          <h2 ref={queueHeadingRef} tabIndex={-1} className="sr-only">Waiting for review</h2>
          {isLoading ? (
            <div className="empty mt-[var(--s5)]">
              <div className="empty-glyph" aria-hidden="true">◌</div>
              <div className="empty-title">Loading the review queue…</div>
            </div>
          ) : errorMessage ? (
            <div className="empty mt-[var(--s5)]">
              <div className="empty-glyph" aria-hidden="true">✕</div>
              <div className="empty-title">The queue could not be loaded</div>
              <div className="empty-msg">The list above is unavailable, not empty. Reload to retry.</div>
            </div>
          ) : items.length === 0 && stale ? (
            <p className="t-body mt-[var(--s5)] font-semibold text-[color:var(--brass-300)]">Out of date. Disabled until the queue is refreshed.</p>
          ) : items.length === 0 ? (
            <div className="empty mt-[var(--s5)]">
              <div className="empty-glyph" aria-hidden="true">◌</div>
              <div className="empty-title">Nothing pending</div>
              <div className="empty-msg">No videos are waiting for compliance review right now.</div>
            </div>
          ) : (
            <section className="mt-[var(--s5)] flex flex-col gap-[var(--s5)]">
              {stale ? (
                <p className="t-body font-semibold text-[color:var(--brass-300)]">Out of date. Disabled until the queue is refreshed.</p>
              ) : null}
              {items.map((item) => (
                <article
                  key={item.publication_id}
                  data-queue-row={`waiting:${item.publication_id}`}
                  className="mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]"
                >
                  <div className="grid gap-[var(--s5)] md:grid-cols-2">
                    <div>
                      {item.stream_url ? (
                        <video
                          controls={!stale}
                          // Nothing can play from a link minted before a failed refresh (it may predate a consent change).
                          src={stale ? undefined : item.stream_url}
                          onPlay={(event) => { if (stale) event.currentTarget.pause(); }}
                          className="w-full rounded-[var(--r-md)] bg-black"
                        />
                      ) : item.playback_blocked && PLAYBACK_BLOCKED_LABEL[item.playback_blocked] ? (
                        <div className="empty" role="status">
                          <div className="empty-glyph" aria-hidden="true">▶</div>
                          <div className="empty-title">{PLAYBACK_BLOCKED_LABEL[item.playback_blocked]}</div>
                        </div>
                      ) : item.playback_blocked ? (
                        <div className="empty">
                          <div className="empty-glyph" aria-hidden="true">▶</div>
                          <div className="empty-title">Video not playable</div>
                        </div>
                      ) : (
                        <div className="empty">
                          <div className="empty-glyph" aria-hidden="true">▶</div>
                          <div className="empty-title">Video not playable</div>
                          <div className="empty-msg">The underlying footage isn&rsquo;t in a released state yet.</div>
                        </div>
                      )}
                    </div>
                    <div>
                      <p className="t-eyebrow">{item.title || 'Untitled Video'}</p>
                      {item.compliance_check_status === 'manual_review' ? (
                        <p role="status" className="badge badge--monitor mt-[var(--s2)]">
                          <i>◉</i>Changes were previously requested on this video
                        </p>
                      ) : null}
                      {item.previous_review_note ? (
                        <p className="t-body mt-[var(--s2)] border-l-2 border-[color:var(--brass-300)] pl-[var(--s3)] italic">
                          Previous reviewer note: {item.previous_review_note}
                        </p>
                      ) : null}
                      <p className="t-body mt-[var(--s2)]">{item.description}</p>
                      <dl className="t-body mt-[var(--s3)] grid grid-cols-[auto_1fr] gap-x-[var(--s3)] gap-y-[var(--s1)]">
                        <dt className="text-[color:var(--brass-300)]">Athlete</dt>
                        <dd>{item.athlete_name ?? item.athlete_id}</dd>
                        <dt className="text-[color:var(--brass-300)]">Uploaded by</dt>
                        <dd>{item.uploader_name ?? NO_UPLOADER_NAME}</dd>
                        <dt className="text-[color:var(--brass-300)]">Submitted</dt>
                        <dd>{formatDate(item.created_at)}</dd>
                      </dl>
                      <div className="mt-[var(--s4)] flex flex-wrap gap-[var(--s2)]">
                        {/* Approve only footage the admin can watch here
                            (VIDPRIV-1 10B-F8). No playback link means consent
                            stopped playback (owner ruling 2026-10-05, option
                            B), the footage is not released yet (the server
                            refuses that approve too), or it is a tagged clip,
                            which publish refuses. The admin can still reject
                            or send it back. */}
                        {!item.stream_url ? null : (
                          <button
                            type="button"
                            disabled={pendingIds.has(item.publication_id)}
                            aria-disabled={stale}
                            onClick={() => void decide(item.publication_id, 'approve')}
                            className="btn--lever min-h-[44px] disabled:opacity-50"
                          >
                            Approve
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={pendingIds.has(item.publication_id)}
                          aria-disabled={stale}
                          onClick={() => { if (!stale) setReasonFor({ publicationId: item.publication_id, decision: 'request_changes' }); }}
                          className="btn--lever min-h-[44px] disabled:opacity-50"
                        >
                          Request Changes
                        </button>
                        <button
                          type="button"
                          disabled={pendingIds.has(item.publication_id)}
                          aria-disabled={stale}
                          onClick={() => { if (!stale) setReasonFor({ publicationId: item.publication_id, decision: 'reject' }); }}
                          className="btn--lever min-h-[44px] disabled:opacity-50"
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              ))}
              {itemsMore ? (
                <div>
                  <p role="status" className="t-body">More videos are waiting. The ones waiting longest are shown first.</p>
                  <button
                    ref={(el) => { showMoreRefs.current.waiting = el; }}
                    type="button"
                    aria-disabled={moreLoading.waiting || stale}
                    onClick={() => void showMore('waiting')}
                    className="btn--lever mt-[var(--s2)] min-h-[44px]"
                  >
                    {moreLoading.waiting ? 'Loading…' : 'Show more'}
                  </button>
                </div>
              ) : null}
              {moreError.waiting ? <p role="alert" className="t-body">{moreError.waiting}</p> : null}
              <p role="status" className="t-body">{moreNote.waiting}</p>
            </section>
          )}

          {!isLoading && drafts.length > 0 ? (
            <section className="mt-[var(--s6)]">
              <header className="border-b-[2px] border-[color:rgb(var(--brass-400-rgb)_/_.22)] pb-[var(--s3)]">
                <h2 ref={draftsHeadingRef} tabIndex={-1} className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Drafts not yet submitted</h2>
                <p className="t-body mt-[var(--s2)] max-w-4xl">
                  A draft is normally its coach&rsquo;s to submit. Submitting one from here puts it into the
                  review queue above -- use it when the coach who created it cannot press their own button,
                  such as after they have left the gym. Submitting is not approving: the video still goes
                  through the full compliance review.
                </p>
              </header>
              <div className="mt-[var(--s4)] flex flex-col gap-[var(--s3)]">
                {drafts.map((draft) => (
                  <article
                    key={draft.publication_id}
                    data-queue-row={`drafts:${draft.publication_id}`}
                    className="mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-[var(--s4)]">
                      <div>
                        <p className="t-eyebrow">{draft.title || 'Untitled Video'}</p>
                        <p className="t-body mt-[var(--s2)]">{draft.description}</p>
                        <dl className="t-body mt-[var(--s3)] grid grid-cols-[auto_1fr] gap-x-[var(--s3)] gap-y-[var(--s1)]">
                          <dt className="text-[color:var(--brass-300)]">Athlete</dt>
                          <dd>{draft.athlete_name ?? draft.athlete_id}</dd>
                          <dt className="text-[color:var(--brass-300)]">Created by</dt>
                          <dd>{draft.uploader_name ?? NO_UPLOADER_NAME}</dd>
                          <dt className="text-[color:var(--brass-300)]">Created</dt>
                          <dd>{formatDate(draft.created_at)}</dd>
                        </dl>
                      </div>
                      <button
                        type="button"
                        disabled={pendingIds.has(draft.publication_id)}
                        aria-disabled={stale}
                        onClick={() => void submitDraft(draft.publication_id)}
                        className="btn--lever min-h-[44px] disabled:opacity-50"
                      >
                        Submit for review
                      </button>
                    </div>
                  </article>
                ))}
                {draftsMore ? (
                  <div>
                    <p role="status" className="t-body">More drafts are waiting. The oldest are shown first.</p>
                    <button
                      ref={(el) => { showMoreRefs.current.drafts = el; }}
                      type="button"
                      aria-disabled={moreLoading.drafts || stale}
                      onClick={() => void showMore('drafts')}
                      className="btn--lever mt-[var(--s2)] min-h-[44px]"
                    >
                      {moreLoading.drafts ? 'Loading…' : 'Show more'}
                    </button>
                  </div>
                ) : null}
                {moreError.drafts ? <p role="alert" className="t-body">{moreError.drafts}</p> : null}
                <p role="status" className="t-body">{moreNote.drafts}</p>
              </div>
            </section>
          ) : null}

          {!isLoading && published.length > 0 ? (
            <section className="mt-[var(--s6)]">
              <header className="border-b-[2px] border-[color:rgb(var(--brass-400-rgb)_/_.22)] pb-[var(--s3)]">
                <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Published</h2>
                <p className="t-body mt-[var(--s2)] max-w-4xl">
                  Live on the research library shelf. Retracting removes a publication from distribution
                  immediately -- the record and its history stay intact, and getting it back means a fresh
                  review and a fresh publish, not an undo.
                </p>
              </header>
              <div className="mt-[var(--s4)] flex flex-col gap-[var(--s3)]">
                {published.map((row) => (
                  <article
                    key={row.publication_id}
                    className="mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-[var(--s4)]">
                      <div>
                        <p className="t-eyebrow">{row.title || 'Untitled Video'}</p>
                        <p className="t-body mt-[var(--s2)]">{row.description}</p>
                        <dl className="t-body mt-[var(--s3)] grid grid-cols-[auto_1fr] gap-x-[var(--s3)] gap-y-[var(--s1)]">
                          <dt className="text-[color:var(--brass-300)]">Athlete</dt>
                          <dd>{row.athlete_name ?? row.athlete_id}</dd>
                          <dt className="text-[color:var(--brass-300)]">Published by</dt>
                          <dd>{row.uploader_name ?? NO_UPLOADER_NAME}</dd>
                        </dl>
                      </div>
                      <button
                        type="button"
                        disabled={pendingIds.has(row.publication_id)}
                        aria-disabled={stale}
                        onClick={() => { if (!stale) setReasonFor({ publicationId: row.publication_id, decision: 'retract' }); }}
                        className="btn--lever min-h-[44px] disabled:opacity-50"
                      >
                        Retract from distribution
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          ) : null}

          {!isLoading && retracted.length > 0 ? (
            <section className="mt-[var(--s6)]">
              <header className="border-b-[2px] border-[color:rgb(var(--brass-400-rgb)_/_.22)] pb-[var(--s3)]">
                <h2 className="t-command" style={{ fontSize: 'var(--t-lg)' }}>Retracted</h2>
                <p className="t-body mt-[var(--s2)] max-w-4xl">
                  Suppressed from distribution -- by a guardian&rsquo;s consent withdrawal, or by an admin&rsquo;s
                  retraction. Reopening sends one back into the review queue above; approving and publishing
                  it again each re-check guardian consent. Nothing here can restore a guardian&rsquo;s consent
                  on their behalf.
                </p>
              </header>
              <div className="mt-[var(--s4)] flex flex-col gap-[var(--s3)]">
                {retracted.map((row) => (
                  <article
                    key={row.publication_id}
                    className="mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-[var(--s4)]">
                      <div>
                        <p className="t-eyebrow">{row.title || 'Untitled Video'}</p>
                        <p className="t-body mt-[var(--s2)]">{row.description}</p>
                        <dl className="t-body mt-[var(--s3)] grid grid-cols-[auto_1fr] gap-x-[var(--s3)] gap-y-[var(--s1)]">
                          <dt className="text-[color:var(--brass-300)]">Athlete</dt>
                          <dd>{row.athlete_name ?? row.athlete_id}</dd>
                          <dt className="text-[color:var(--brass-300)]">Created by</dt>
                          <dd>{row.uploader_name ?? NO_UPLOADER_NAME}</dd>
                        </dl>
                      </div>
                      <button
                        type="button"
                        disabled={pendingIds.has(row.publication_id)}
                        aria-disabled={stale}
                        onClick={() => void lifecycle(row.publication_id, 'reopen_review')}
                        className="btn--lever min-h-[44px] disabled:opacity-50"
                      >
                        Reopen for review
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          ) : null}

          {/* One dialog for all three reason-taking decisions about a child's
              footage. Deliberately unriveted: ppbf.css allows "one ceremonial
              rivet per screen at most", and a riveted card is Front Office DNA,
              not this room's. */}
          {reasonFor ? (
            <AboveTheBars>
            <div className="fixed inset-0 z-[70] flex overflow-y-auto bg-black/70 p-[var(--s4)]">
              <div
                ref={reasonDialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby="video-reason-heading"
                className="m-auto mat-wood w-full max-w-lg rounded-[var(--r-lg)] border border-[color:var(--brass-700)] p-[var(--s5)]"
              >
                <p className="t-eyebrow text-[color:var(--brass-200)]">Video Compliance</p>
                <h2
                  id="video-reason-heading"
                  className="t-command mt-[var(--s3)]"
                  style={{ fontSize: 'var(--t-lg)' }}
                >
                  {REASON_DIALOG[reasonFor.decision].heading}
                </h2>
                <p className="t-body mt-[var(--s3)]">{REASON_DIALOG[reasonFor.decision].body}</p>
                <div className="field mt-[var(--s4)]">
                  <label className="t-label" htmlFor="video-reason-note">
                    {REASON_DIALOG[reasonFor.decision].label}
                  </label>
                  <textarea
                    id="video-reason-note"
                    className="textarea input--kiosk"
                    rows={3}
                    value={reason}
                    onChange={(event) => {
                      setReason(event.target.value);
                      setReasonRefusal('');
                    }}
                  />
                </div>
                {reasonRefusal ? (
                  <div role="alert" className="alert alert--warning alert--tight">
                    <span className="alert-icon" aria-hidden="true">▲</span>
                    <div className="alert-body">
                      <p className="alert-title">Attention</p>
                      <p className="alert-msg">{reasonRefusal}</p>
                    </div>
                  </div>
                ) : null}
                <div className="mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]">
                  {/* Cancel first in the DOM: the way out is the first thing a
                      keyboard user reaches and a screen reader announces. */}
                  <button type="button" onClick={closeReasonDialog} className="btn btn--ghost btn--kiosk flex-1">
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const { publicationId, decision } = reasonFor;
                      if (decision === 'retract') {
                        void lifecycle(publicationId, 'retract', reason);
                        return;
                      }
                      void decide(publicationId, decision, reason);
                    }}
                    className="btn btn--kiosk flex-1"
                  >
                    {REASON_DIALOG[reasonFor.decision].confirm}
                  </button>
                </div>
              </div>
            </div>
            </AboveTheBars>
          ) : null}

          <div className="mt-[var(--s6)] flex flex-wrap gap-[var(--s3)]">
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
