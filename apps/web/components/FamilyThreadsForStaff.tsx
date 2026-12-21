'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDateTimeShort } from '@/src/lib/gymTime';

/**
 * MESSAGES FROM THE FAMILY (W4 item 4, scrub FAM-09; Overwatch Q4 A on #2161).
 *
 * Under "From the family" on /coach/decision-loop: the messages a guardian
 * started to the coach about the selected athlete, newest first, each with the
 * guardian's name and the time (gym time), every reply under it, and a reply
 * box. Only the guardian who started a message sees it and the replies under
 * it (OD-2026-10-12-024); the panel says so.
 *
 * Read from GET /api/pilot/coach/family-threads (staff only). A failed read
 * says so, with Check again, which re-runs this read only (UXB-05); it is never
 * shown as "no messages".
 *
 * NEW TO ME: a guardian post this staff member had not seen when the panel
 * first loaded carries "New", kept for the visit. It is recorded as seen when
 * at least half of it is on screen (FC-05 Q-1 A, as FC-09b's replies), once
 * per visit; a failed write is not repeated at once (a refusal would only come
 * back again), but the post is watched afresh on the panel's next read.
 * Everything shown is tagged with the athlete it was read for: after a switch,
 * the last child's messages are never left on screen under the next. Unsent
 * reply drafts are kept per message across switches, as the page keeps its own
 * drafts per athlete (UXB-13). A reply that fails after the coach has moved to
 * another athlete is told on the athlete now on screen too, as the page tells a
 * late failure for the athlete before (PREVIOUS_ATHLETE_WRITE_FAILED).
 */

export interface StaffThreadPostView {
  post_id: string;
  from: 'guardian' | 'staff';
  staff_name: string | null;
  text: string;
  created_at: string;
  new_to_me: boolean;
}

export interface StaffThreadView {
  thread_id: string;
  athlete_id: string;
  created_at: string;
  guardian_name: string;
  posts: StaffThreadPostView[];
}

/* PMD-1b: SHADOW drafts a reply for the coach (the route is PMD-1a's). The coach reads and edits the draft and sends it with
   the existing Send reply; nothing here sends anything. The request, the preview and the note belong to the athlete AND thread
   they were made for: a change of athlete, thread or note invalidates an outstanding request and clears the preview, and a
   late answer (success, error or 404) for another request is dropped. The screen waits 30 seconds, then says SHADOW is slow
   and leaves the reply box working; the button stays off until the call itself settles, so a second press cannot start a
   second call. A failure never touches what the coach typed. */
const AI_WAIT_MS = 30_000;
const AI_NOTE_MAX = 500;
const AI_NOTHING_NEWER = 'There is nothing newer to reply to, so SHADOW has no draft. You can write the reply yourself.';
const AI_COULD_NOT = 'SHADOW could not write a draft. You can write the reply yourself.';
const AI_UNAVAILABLE = 'SHADOW is unavailable right now. You can write the reply yourself.';
const AI_LIMIT = 'SHADOW has reached its limit for now. You can write the reply yourself.';
const AI_SLOW = 'SHADOW is slow. You can write the reply yourself.';

interface AiDraft {
  note: string;
  busy: boolean;
  waiting: boolean;
  draft: string;
  message: string;
  confirmReplace: boolean;
}
const AI_IDLE: AiDraft = { note: '', busy: false, waiting: false, draft: '', message: '', confirmReplace: false };

// newIds: the guardian posts new to this staff member on this visit, so far.
type ReadState =
  | { state: 'loading' }
  | { state: 'failed'; athleteId: string }
  | { state: 'loaded'; athleteId: string; items: StaffThreadView[]; newIds: ReadonlySet<string> };

function when(at: string): string {
  return formatGymDateTimeShort(at) ?? at;
}

export default function FamilyThreadsForStaff({
  athleteId,
  onSeen,
  canReply = true,
}: Readonly<{ athleteId: string; onSeen?: () => void; canReply?: boolean }>) {
  // canReply false (an adult athlete, ADULTWORDS-2, OD-2026-10-07-008): the guardian link is dormant at 18 and
  // the guardian no longer sees the thread, so the reply box is not offered. The thread stays readable.
  const [read, setRead] = useState<ReadState>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<Record<string, boolean>>({});
  // The threads with a reply in flight, held synchronously: two submits in the same tick (a double
  // press) both run before the `sending` state disables the button, and the post is append-only, so
  // the second would reach the guardian twice (Overwatch 7183603899 on #2210; as the parent panel's
  // sendingKeys and the hub's replySendingRef).
  const sendingThreads = useRef<Set<string>>(new Set());
  const [replyErrors, setReplyErrors] = useState<Record<string, string>>({});
  // A reply that failed for another athlete than the one on screen: told here until the coach goes back.
  const [elsewhere, setElsewhere] = useState<{ athleteId: string; text: string } | null>(null);
  const seq = useRef(0);
  // PMD-1b: whether the draft button shows for this athlete (the route answers 404 to anyone it is off for), and the per-thread
  // note, call and preview. The epoch changes with the athlete; a thread's generation changes with each request and each note
  // edit: an answer is applied only if both are still the ones it was sent under.
  const [aiAvailable, setAiAvailable] = useState<{ athleteId: string; ok: boolean } | null>(null);
  const [ai, setAi] = useState<Record<string, AiDraft>>({});
  const aiEpoch = useRef(0);
  const aiGens = useRef<Record<string, number>>({});
  const availSeq = useRef(0);
  // The athlete on screen now, for a reply that answers after a switch. Set in the commit that puts
  // the athlete on screen (a layout effect), not in a passive effect: a reply's callback can run
  // between that commit and the passive effects, and would then compare against the athlete before
  // (Codex 4702043483 on #2204). Each async path carries the athlete it was started for: the list
  // read (the sequence and the athlete tag on what it read), the seen record (its visit's own set),
  // and the reply (sentFor, compared with this ref).
  const onScreen = useRef(athleteId);
  useLayoutEffect(() => {
    onScreen.current = athleteId;
  }, [athleteId]);
  const listRef = useRef<HTMLDivElement>(null);
  // Held in a ref so a caller's new function does not re-start the watch.
  const onSeenRef = useRef(onSeen);
  useEffect(() => {
    onSeenRef.current = onSeen;
  }, [onSeen]);
  // This visit to this athlete: the guardian posts that were new (New stays after a re-read),
  // and the reads sent (a failed write leaves the set, so the next read watches it again).
  const visit = useRef<{ athleteId: string; newIds: Set<string>; readsSent: Set<string> }>(
    { athleteId: '', newIds: new Set(), readsSent: new Set() },
  );

  useEffect(() => {
    if (!athleteId) return;
    const mine = ++seq.current;
    if (visit.current.athleteId !== athleteId) {
      visit.current = { athleteId, newIds: new Set(), readsSent: new Set() };
    }
    // A re-read after a reply keeps this athlete's list on screen; anything else reads as loading.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRead((held) => (held.state === 'loaded' && held.athleteId === athleteId ? held : { state: 'loading' }));
    // Back on the athlete whose reply failed: the message is under its thread again.
    setElsewhere((held) => (held && held.athleteId === athleteId ? null : held));
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/coach/family-threads?athlete_id=${encodeURIComponent(athleteId)}`,
          { credentials: 'include' },
        );
        const payload = (await response.json().catch(() => ({}))) as { items?: unknown };
        if (mine !== seq.current) return;
        if (!response.ok || !Array.isArray(payload.items)) {
          setRead({ state: 'failed', athleteId });
          return;
        }
        const items = payload.items as StaffThreadView[];
        for (const thread of items) {
          for (const post of thread.posts) {
            if (post.from === 'guardian' && post.new_to_me) visit.current.newIds.add(post.post_id);
          }
        }
        setRead({ state: 'loaded', athleteId, items, newIds: new Set(visit.current.newIds) });
      } catch {
        if (mine === seq.current) setRead({ state: 'failed', athleteId });
      }
    })();
  }, [athleteId, attempt]);

  useEffect(() => {
    // A new athlete: whatever was asked, drafted or noted for the last one is gone, and its answers will not land here.
    aiEpoch.current += 1;
    aiGens.current = {};
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAi({});
    setAiAvailable(null);
    if (!athleteId || !canReply) return;
    const mine = ++availSeq.current;
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/shadow/family-reply-draft?athlete_id=${encodeURIComponent(athleteId)}`,
          { credentials: 'include' },
        );
        if (mine === availSeq.current) setAiAvailable({ athleteId, ok: response.ok });
      } catch {
        if (mine === availSeq.current) setAiAvailable({ athleteId, ok: false });
      }
    })();
  }, [athleteId, canReply]);

  /* SEEING A GUARDIAN'S POST: at least half of it on screen, or, for a post
     taller than the screen, half the screen filled with it. */
  useEffect(() => {
    // read.athleteId: a second line; `shown` below already keeps another athlete's posts off the page.
    if (read.state !== 'loaded' || read.athleteId !== athleteId || !listRef.current) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const sent = visit.current.readsSent;
    const unseen = new Set(
      read.items.flatMap((thread) => thread.posts)
        .filter((post) => post.from === 'guardian' && post.new_to_me && !sent.has(post.post_id))
        .map((post) => post.post_id),
    );
    if (unseen.size === 0) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const fillsHalfTheScreen = entry.rootBounds !== null
          && entry.intersectionRect.height >= 0.5 * entry.rootBounds.height;
        if (!entry.isIntersecting || (entry.intersectionRatio < 0.5 && !fillsHalfTheScreen)) continue;
        const postId = (entry.target as HTMLElement).dataset.readPost;
        if (!postId || sent.has(postId)) continue;
        sent.add(postId);
        observer.unobserve(entry.target);
        // Not watched again at once: a refusal (an ended session, no seat here) would only come
        // back again, in a loop. The panel's next read watches the post afresh.
        const failed = () => {
          sent.delete(postId);
        };
        void fetch(`${apiBase()}/api/pilot/coach/family-thread-reads`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ post_id: postId }),
        })
          .then((response) => {
            if (response.ok) onSeenRef.current?.();
            else failed();
          })
          .catch(failed);
      }
    // Every 1%: a tall post changes its visible share only a little as it scrolls.
    }, { threshold: Array.from({ length: 101 }, (_, step) => step / 100) });
    listRef.current.querySelectorAll<HTMLElement>('[data-read-post]').forEach((element) => {
      if (unseen.has(element.dataset.readPost ?? '')) observer.observe(element);
    });
    return () => observer.disconnect();
  }, [read, athleteId]);

  const aiOf = (threadId: string): AiDraft => ai[threadId] ?? AI_IDLE;
  const patchAi = (threadId: string, change: Partial<AiDraft>) =>
    setAi((held) => ({ ...held, [threadId]: { ...(held[threadId] ?? AI_IDLE), ...change } }));

  // Any edit of the note invalidates an outstanding request and clears the preview.
  function editAiNote(threadId: string, note: string) {
    aiGens.current[threadId] = (aiGens.current[threadId] ?? 0) + 1;
    patchAi(threadId, { note, draft: '', message: '', waiting: false, confirmReplace: false });
  }

  async function requestAiDraft(threadId: string) {
    const held = aiOf(threadId);
    if (held.busy) return;
    const sentFor = athleteId;
    const epoch = aiEpoch.current;
    const generation = (aiGens.current[threadId] = (aiGens.current[threadId] ?? 0) + 1);
    const current = () => aiEpoch.current === epoch && aiGens.current[threadId] === generation && onScreen.current === sentFor;
    let timedOut = false;
    patchAi(threadId, { busy: true, waiting: true, draft: '', message: '', confirmReplace: false });
    const timer = setTimeout(() => {
      timedOut = true;
      if (current()) patchAi(threadId, { waiting: false, message: AI_SLOW });
    }, AI_WAIT_MS);
    const fail = (message: string) => {
      if (current() && !timedOut) patchAi(threadId, { waiting: false, message });
    };
    try {
      const note = held.note.trim();
      const response = await fetch(`${apiBase()}/api/pilot/shadow/family-reply-draft`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ athlete_id: sentFor, thread_id: threadId, ...(note ? { note } : {}) }),
      });
      const payload = (await response.json().catch(() => ({}))) as { draft?: unknown; reason?: unknown };
      if (!current() || timedOut) return;
      if (response.ok && typeof payload.draft === 'string' && payload.draft.trim() !== '') {
        patchAi(threadId, { waiting: false, draft: payload.draft, message: '' });
      } else if (response.status === 429) fail(AI_LIMIT);
      else if (payload.reason === 'nothing_newer') fail(AI_NOTHING_NEWER);
      else if (response.status === 503 || payload.reason === 'unavailable') fail(AI_UNAVAILABLE);
      else fail(AI_COULD_NOT);
    } catch {
      fail(AI_UNAVAILABLE);
    } finally {
      clearTimeout(timer);
      // The call has settled: the button comes back, whatever happened to its answer.
      if (aiEpoch.current === epoch) patchAi(threadId, { busy: false, ...(timedOut && current() ? { waiting: false } : {}) });
    }
  }

  // Never silently overwrites what the coach typed: with text in the box it asks first.
  function putDraftInBox(threadId: string) {
    const held = aiOf(threadId);
    if (!held.draft) return;
    if ((drafts[threadId] ?? '').trim() !== '') {
      patchAi(threadId, { confirmReplace: true });
      return;
    }
    replaceWithDraft(threadId);
  }

  function replaceWithDraft(threadId: string) {
    const held = aiOf(threadId);
    if (!held.draft) return;
    setDrafts((current) => ({ ...current, [threadId]: held.draft.slice(0, 2000) }));
    patchAi(threadId, { draft: '', confirmReplace: false });
  }

  async function sendReply(threadId: string) {
    const sentFor = athleteId;
    const failed = (message: string) => {
      setReplyErrors((held) => ({ ...held, [threadId]: message }));
      if (onScreen.current !== sentFor) {
        setElsewhere({
          athleteId: sentFor,
          // No name, as the page's own notice for a late failure: another athlete's people stay off this one's screen.
          text: 'A reply you wrote for another athlete was not sent. It is still in its box under their messages.',
        });
      }
    };
    const text = (drafts[threadId] ?? '').trim();
    if (!text) {
      setReplyErrors((held) => ({ ...held, [threadId]: 'Write a reply before sending.' }));
      return;
    }
    if (sendingThreads.current.has(threadId)) return;
    sendingThreads.current.add(threadId);
    setSending((held) => ({ ...held, [threadId]: true }));
    setReplyErrors((held) => ({ ...held, [threadId]: '' }));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/family-threads`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ thread_id: threadId, text }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: unknown };
        // The server's own words only for a refusal of this request (4xx), never a server fault.
        const reason = response.status < 500 && typeof payload.error === 'string' ? ` ${payload.error}` : '';
        failed(`Your reply was not sent; it is still in the box.${reason}`);
        return;
      }
      setDrafts((held) => ({ ...held, [threadId]: '' }));
      setAttempt((n) => n + 1);
    } catch {
      failed('Your reply was not sent; it is still in the box. Check the connection and send again.');
    } finally {
      sendingThreads.current.delete(threadId);
      setSending((held) => ({ ...held, [threadId]: false }));
    }
  }

  if (!athleteId) return null;
  // What is on screen belongs to the athlete selected now, or it reads as loading.
  const shown: ReadState = read.state !== 'loading' && read.athleteId !== athleteId ? { state: 'loading' } : read;

  return (
    <div ref={listRef} className="mt-[var(--s4)]">
      <h3 className="t-label">Messages from the family</h3>
      <p className="t-muted mt-[var(--s1)]">
        Messages a guardian started to the coach. The gym&apos;s staff can read them; of the family, only the guardian
        who wrote one sees it and the replies under it.
      </p>
      {elsewhere && elsewhere.athleteId !== athleteId ? (
        <p role="alert" className="t-body mt-[var(--s2)]">{elsewhere.text}</p>
      ) : null}
      {shown.state === 'loading' ? (
        <p className="t-muted mt-[var(--s2)]">Loading messages from the family…</p>
      ) : shown.state === 'failed' ? (
        <div role="alert" className="mt-[var(--s2)]">
          <p className="t-body">
            Messages from the family could not be loaded. This is not a statement that there are none.
          </p>
          <button type="button" className="btn btn--ghost mt-[var(--s2)]" onClick={() => setAttempt((n) => n + 1)}>
            Check again
          </button>
        </div>
      ) : shown.items.length === 0 ? (
        <p className="t-muted mt-[var(--s2)]">No messages from the family yet.</p>
      ) : (
        <ul aria-label="Messages from the family" className="mt-[var(--s2)] space-y-[var(--s3)]">
          {shown.items.map((thread) => (
            <li key={thread.thread_id} className="rounded-[var(--r-md)] mat-leather--raised p-[var(--s3)]">
              <ul aria-label={`Message from ${thread.guardian_name}`} className="space-y-[var(--s2)]">
                {thread.posts.map((post) => (
                  <li key={post.post_id} data-read-post={post.from === 'guardian' ? post.post_id : undefined}>
                    <p className="t-label">
                      {post.from === 'guardian' ? thread.guardian_name : post.staff_name ?? 'Staff'}
                      <span className="t-muted"> · {when(post.created_at)}</span>
                      {post.from === 'guardian' && shown.newIds.has(post.post_id) ? (
                        <span className="badge badge--filed ml-[var(--s2)]"><i aria-hidden="true">◉</i><span>New</span></span>
                      ) : null}
                    </p>
                    <p className="t-body mt-[var(--s1)] whitespace-pre-wrap">{post.text}</p>
                  </li>
                ))}
              </ul>
              {canReply && (
                <form
                  className="mt-[var(--s3)] space-y-[var(--s2)]"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void sendReply(thread.thread_id);
                  }}
                >
                  <label className="field block">
                    <span className="t-label">Reply to {thread.guardian_name}</span>
                    <textarea
                      value={drafts[thread.thread_id] ?? ''}
                      onChange={(event) => setDrafts((held) => ({ ...held, [thread.thread_id]: event.target.value }))}
                      maxLength={2000}
                      // Words typed while sending would be cleared when it succeeds.
                      readOnly={Boolean(sending[thread.thread_id])}
                      className="textarea"
                    />
                  </label>
                  {aiAvailable && aiAvailable.athleteId === athleteId && aiAvailable.ok ? (
                    <div className="space-y-[var(--s2)]">
                      <label className="field block">
                        <span className="t-label">What should the reply say? (optional)</span>
                        <textarea
                          value={aiOf(thread.thread_id).note}
                          onChange={(event) => editAiNote(thread.thread_id, event.target.value)}
                          maxLength={AI_NOTE_MAX}
                          className="textarea"
                        />
                      </label>
                      <button
                        type="button"
                        className="btn btn--ghost"
                        aria-disabled={aiOf(thread.thread_id).busy}
                        onClick={() => { void requestAiDraft(thread.thread_id); }}
                      >
                        {aiOf(thread.thread_id).busy ? 'SHADOW is drafting…' : 'Draft a reply with SHADOW'}
                      </button>
                      {aiOf(thread.thread_id).waiting ? <p role="status" className="t-muted">SHADOW is drafting a reply. Your reply box still works.</p> : null}
                      {aiOf(thread.thread_id).message ? <p role="alert" className="t-body">{aiOf(thread.thread_id).message}</p> : null}
                      {aiOf(thread.thread_id).draft ? (
                        <section aria-label="SHADOW draft" className="rounded-[var(--r-md)] mat-leather--raised p-[var(--s3)]">
                          <p className="t-label">SHADOW draft. Check it and edit it before you send anything.</p>
                          <p className="t-body mt-[var(--s1)] whitespace-pre-wrap">{aiOf(thread.thread_id).draft}</p>
                          {aiOf(thread.thread_id).confirmReplace ? (
                            <div role="group" aria-label="Replace what you typed?" className="mt-[var(--s2)] space-x-[var(--s2)]">
                              <p className="t-body">Replace what you typed with the draft?</p>
                              <button type="button" className="btn btn--ghost" onClick={() => replaceWithDraft(thread.thread_id)}>Replace</button>
                              <button type="button" className="btn btn--ghost" onClick={() => patchAi(thread.thread_id, { confirmReplace: false })}>Keep mine</button>
                            </div>
                          ) : (
                            <button type="button" className="btn btn--ghost mt-[var(--s2)]" onClick={() => putDraftInBox(thread.thread_id)}>Put draft in reply box</button>
                          )}
                        </section>
                      ) : null}
                    </div>
                  ) : null}
                  <button
                    type="submit"
                    className="btn btn--ghost"
                    disabled={sending[thread.thread_id]}
                    aria-label={`${sending[thread.thread_id] ? 'Sending reply to' : 'Send reply to'} ${thread.guardian_name}`}
                  >
                    {sending[thread.thread_id] ? 'Sending…' : 'Send reply'}
                  </button>
                  {replyErrors[thread.thread_id] ? (
                    <p role="alert" className="t-body">{replyErrors[thread.thread_id]}</p>
                  ) : null}
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type UnseenState = { state: 'loading' } | { state: 'failed' } | { state: 'loaded'; items: Array<{ athlete_id: string; unseen: number }> };

/**
 * One line under the Athlete picker (Q4.4 A, Q4.5 A): the athletes with guardian
 * messages this staff member has not seen, and how many. A tap chooses that
 * athlete (`onChoose`, the page's own selection). Read from GET
 * /api/pilot/coach/family-threads/unread whenever `refreshKey` changes; names
 * come from the page's roster, and an athlete not on it is left out. Nothing
 * shows when there is nothing new; until the first answer it says it is
 * checking, and a failed read says so.
 */
export function FamilyThreadsUnread({
  athletes,
  refreshKey,
  onChoose,
}: Readonly<{
  athletes: ReadonlyArray<{ athlete_id: string; full_name?: string | null }>;
  refreshKey: string;
  onChoose: (athleteId: string) => void;
}>) {
  const [read, setRead] = useState<UnseenState>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const mine = ++seq.current;
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/coach/family-threads/unread`, { credentials: 'include' });
        const payload = (await response.json().catch(() => ({}))) as { items?: unknown };
        if (mine !== seq.current) return;
        setRead(response.ok && Array.isArray(payload.items)
          ? { state: 'loaded', items: payload.items as Array<{ athlete_id: string; unseen: number }> }
          : { state: 'failed' });
      } catch {
        if (mine === seq.current) setRead({ state: 'failed' });
      }
    })();
  }, [refreshKey, attempt]);

  // Not yet answered: says so, never reads as "nothing new" (an unknown value never looks like none).
  if (read.state === 'loading') {
    return <p className="t-muted mt-[var(--s3)]">Checking for new messages from families…</p>;
  }
  if (read.state === 'failed') {
    return (
      <div className="mt-[var(--s3)] flex flex-wrap items-center gap-[var(--s3)]">
        <p className="t-muted">New messages from families could not be checked.</p>
        {/* Its own name: the picker's section has the records' Check again too. */}
        <button type="button" className="btn btn--ghost" onClick={() => setAttempt((n) => n + 1)}>
          Check for new messages again
        </button>
      </div>
    );
  }
  const named = read.items.flatMap((item) => {
    const athlete = athletes.find((candidate) => candidate.athlete_id === item.athlete_id);
    return athlete && item.unseen > 0
      ? [{ athleteId: item.athlete_id, name: athlete.full_name?.trim() || 'Unnamed athlete', unseen: item.unseen }]
      : [];
  });
  if (named.length === 0) return null;
  return (
    <div role="group" aria-label="New messages from families" className="mt-[var(--s3)] flex flex-wrap items-center gap-[var(--s2)]">
      <p className="t-body" aria-hidden="true">New messages from families:</p>
      {named.map((item) => (
        <button key={item.athleteId} type="button" className="btn btn--ghost" onClick={() => onChoose(item.athleteId)}>
          {item.name} ({item.unseen} new)
        </button>
      ))}
    </div>
  );
}
