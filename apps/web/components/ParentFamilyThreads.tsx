'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDateTimeShort } from '@/src/lib/gymTime';

/**
 * WRITE TO THE COACH (W4 item 4, scrub FAM-09; Jason, OW27-24: "A: A message box
 * on the Parent Hub (Recommended)"; Q4.1 A, the Messages tab).
 *
 * A guardian writes to the coach about the child chosen in the hub's picker,
 * then reads their own messages with the gym's replies under them, and may
 * write again under a message they started (Overwatch Q2 A on #2161). Only
 * they and the gym's staff see it: the other guardian does not
 * (OD-2026-10-12-024), nor the child.
 *
 * Read from GET /api/pilot/parent/family-threads once the hub opens
 * (`useParentFamilyThreads`), so the summary tile can count unseen replies;
 * the panel shows on the Messages tab. The hook also holds what the panel
 * must not lose when the guardian moves between tabs: unsent words, the notes
 * under each box, what is being sent, and which replies were recorded as seen.
 * A failed read says so, a failed re-read too; neither is shown as "none". A
 * reply from the gym this guardian had not seen carries "New" for the visit
 * and is recorded as seen when at least half of it is on screen (FC-05 Q-1 A);
 * a failed write is not repeated at once: the watch is set again 30 seconds later, at most
 * MARK_TRIES times for a reply in a visit; a reply that used them up is watched again when Messages
 * is opened again (REREAD-6, 14B-F4).
 *
 * The box for a new message is kept per child: words written about one child
 * are never sent about another after the picker changes.
 */

/** A failed read-mark is watched again after this wait, never at once (a refusal would come straight back). */
export const MARK_RETRY_MS = 30_000;
/** At most this many failed marks per reply in one visit; after that it stays "New" until the next visit. */
export const MARK_TRIES = 3;

export interface GuardianThreadPostView {
  post_id: string;
  from: 'you' | 'staff';
  staff_name: string | null;
  text: string;
  created_at: string;
  new_to_me: boolean;
}

export interface GuardianThreadView {
  thread_id: string;
  athlete_id: string;
  created_at: string;
  posts: GuardianThreadPostView[];
}

type ThreadsRead =
  | { state: 'loading' }
  | { state: 'failed' }
  // newIds: the gym's replies new to this guardian on this visit, so far ("New" stays for the visit).
  // stale: the last re-read failed; what is shown is the last list that was read.
  | { state: 'loaded'; items: GuardianThreadView[]; newIds: ReadonlySet<string>; stale: boolean };

export interface BoxNote {
  text: string;
  failed: boolean;
}

export interface ParentFamilyThreadsState {
  read: ThreadsRead;
  reload: () => void;
  /** The gym's replies recorded as seen on this visit. */
  seen: ReadonlySet<string>;
  markSeen: (postId: string) => void;
  /** Per child, the gym's replies not yet seen; null until the read answers. */
  unseenByChild: ReadonlyMap<string, number> | null;
  /** Unsent words per box: `new:<child id>` for a new message, the thread id to write again. */
  drafts: Readonly<Record<string, string>>;
  setDraft: (key: string, text: string) => void;
  notes: Readonly<Record<string, BoxNote | undefined>>;
  sending: Readonly<Record<string, boolean>>;
  send: (key: string, body: { athlete_id: string } | { thread_id: string }) => Promise<void>;
  /** Replies whose seen-write was sent on this visit (a failed one leaves). */
  readsSent: { readonly current: Set<string> };
  /** PMD-1c: the server says the coach-side SHADOW draft is on, so the line about it shows. False until a read says true. */
  aiDraftNotice: boolean;
}

export function useParentFamilyThreads(): ParentFamilyThreadsState {
  const [read, setRead] = useState<ThreadsRead>({ state: 'loading' });
  const [aiDraftNotice, setAiDraftNotice] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, BoxNote | undefined>>({});
  const [sending, setSending] = useState<Record<string, boolean>>({});
  const seq = useRef(0);
  const newThisVisit = useRef<Set<string>>(new Set());
  const readsSent = useRef<Set<string>>(new Set());
  // The latest drafts for send(), which runs outside a render.
  const draftsRef = useRef(drafts);
  // The boxes with a send in flight, held synchronously: two submits in the same tick (a double
  // press) both run before the `sending` state disables the button, and the post is append-only,
  // so the second would be a duplicate message (Codex 4704019860 on #2210; as the hub's own
  // replySendingRef).
  const sendingKeys = useRef<Set<string>>(new Set());
  useEffect(() => {
    draftsRef.current = drafts;
  }, [drafts]);

  useEffect(() => {
    const mine = ++seq.current;
    void (async () => {
      // A re-read that fails keeps the last list and says so; a first read that fails is a failed read.
      const failed = () => setRead((held) => (held.state === 'loaded' ? { ...held, stale: true } : { state: 'failed' }));
      try {
        const response = await fetch(`${apiBase()}/api/pilot/parent/family-threads`, { credentials: 'include' });
        const payload = (await response.json().catch(() => ({}))) as { items?: unknown; ai_draft_notice?: unknown };
        if (mine !== seq.current) return;
        if (!response.ok || !Array.isArray(payload.items)) {
          failed();
          return;
        }
        // Only an exact true shows the line; a missing or odd value is off.
        setAiDraftNotice(payload.ai_draft_notice === true);
        const items = payload.items as GuardianThreadView[];
        for (const post of items.flatMap((thread) => thread.posts)) {
          if (post.from === 'staff' && post.new_to_me) newThisVisit.current.add(post.post_id);
        }
        setRead({ state: 'loaded', items, newIds: new Set(newThisVisit.current), stale: false });
      } catch {
        if (mine === seq.current) failed();
      }
    })();
  }, [attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const markSeen = useCallback((postId: string) => {
    setSeen((held) => (held.has(postId) ? held : new Set([...held, postId])));
  }, []);
  const setDraft = useCallback((key: string, text: string) => {
    setDrafts((held) => ({ ...held, [key]: text }));
  }, []);

  const send = useCallback(async (key: string, body: { athlete_id: string } | { thread_id: string }) => {
    const raw = draftsRef.current[key] ?? '';
    const text = raw.trim();
    if (!text) {
      setNotes((held) => ({ ...held, [key]: { text: 'Write a message before sending.', failed: true } }));
      return;
    }
    if (sendingKeys.current.has(key)) return;
    sendingKeys.current.add(key);
    setSending((held) => ({ ...held, [key]: true }));
    setNotes((held) => ({ ...held, [key]: undefined }));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/parent/family-threads`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, text }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: unknown };
        // The server's own words only for a refusal of this request (4xx), never a server fault.
        const reason = response.status < 500 && typeof payload.error === 'string' ? ` ${payload.error}` : '';
        setNotes((held) => ({ ...held, [key]: { text: `Not sent; your words are still in the box.${reason}`, failed: true } }));
        return;
      }
      // Cleared only if nothing was typed while it was sending, as the hub's own replies are.
      setDrafts((held) => (held[key] === raw ? { ...held, [key]: '' } : held));
      setNotes((held) => ({ ...held, [key]: { text: 'Sent. The coach’s reply will show under it.', failed: false } }));
      setAttempt((n) => n + 1);
    } catch {
      setNotes((held) => ({
        ...held,
        [key]: { text: 'Not sent; your words are still in the box. Check the connection and send again.', failed: true },
      }));
    } finally {
      sendingKeys.current.delete(key);
      setSending((held) => ({ ...held, [key]: false }));
    }
  }, []);

  let unseenByChild: Map<string, number> | null = null;
  if (read.state === 'loaded') {
    unseenByChild = new Map();
    for (const thread of read.items) {
      for (const post of thread.posts) {
        if (post.from === 'staff' && post.new_to_me && !seen.has(post.post_id)) {
          unseenByChild.set(thread.athlete_id, (unseenByChild.get(thread.athlete_id) ?? 0) + 1);
        }
      }
    }
  }
  return { read, reload, seen, markSeen, unseenByChild, drafts, setDraft, notes, sending, send, readsSent, aiDraftNotice };
}

function when(at: string): string {
  return formatGymDateTimeShort(at) ?? at;
}

function Note({ note }: Readonly<{ note: BoxNote | undefined }>) {
  if (!note) return null;
  return note.failed
    ? <p role="alert" className="t-body font-bold text-[var(--restricted-ink)]">{note.text}</p>
    : <p role="status" className="t-body">{note.text}</p>;
}

export default function ParentFamilyThreads({
  threads,
  childNames,
  activeChildId,
}: Readonly<{
  threads: ParentFamilyThreadsState;
  /** The guardian's children, id to name, from the hub's roster. */
  childNames: ReadonlyMap<string, string>;
  activeChildId: string | null;
}>) {
  const { read, reload, seen, markSeen, drafts, setDraft, notes, sending, send, readsSent, aiDraftNotice } = threads;
  const listRef = useRef<HTMLDivElement>(null);
  // Read when a watch starts: a reply recorded as seen is not watched again.
  const seenRef = useRef(seen);
  useEffect(() => {
    seenRef.current = seen;
  }, [seen]);
  // A failed read-mark sets the watch again later: `rewatch` is bumped by a timer and re-runs the
  // watch below. Tries are counted per reply; the timers die with the panel.
  const [rewatch, setRewatch] = useState(0);
  const markFailures = useRef<Map<string, number>>(new Map());
  // Replies whose mark failed MARK_TRIES times in this visit: not watched until the panel is
  // opened again (a new instance). Kept here, not in the hook's readsSent, which outlives the panel.
  const markGaveUp = useRef<Set<string>>(new Set());
  // Replies whose own MARK_RETRY_MS wait is running: another reply's timer, or a re-read, must not
  // watch them early and spend a try.
  const markWaiting = useRef<Set<string>>(new Set());
  const panelLive = useRef(true);
  const rewatchTimers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  useEffect(() => {
    const timers = rewatchTimers.current;
    panelLive.current = true;
    return () => {
      panelLive.current = false;
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, []);

  /* SEEING A REPLY FROM THE GYM: at least half of it on screen, or, for one
     taller than the screen, half the screen filled with it. */
  useEffect(() => {
    if (read.state !== 'loaded' || !listRef.current || typeof IntersectionObserver === 'undefined') return;
    const sent = readsSent.current;
    const recorded = seenRef.current;
    const unseen = new Set(
      read.items.flatMap((thread) => thread.posts)
        .filter((post) => post.from === 'staff' && post.new_to_me && !recorded.has(post.post_id) && !sent.has(post.post_id) && !markGaveUp.current.has(post.post_id) && !markWaiting.current.has(post.post_id))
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
        // Not watched again at once: a refusal would only come back again, in a loop. It is watched
        // again after MARK_RETRY_MS, up to MARK_TRIES times, and whenever the panel is reopened.
        const failed = () => {
          sent.delete(postId);
          const tries = (markFailures.current.get(postId) ?? 0) + 1;
          markFailures.current.set(postId, tries);
          if (tries >= MARK_TRIES) {
            markGaveUp.current.add(postId);
            return;
          }
          if (!panelLive.current) return;
          markWaiting.current.add(postId);
          const timer = setTimeout(() => {
            rewatchTimers.current.delete(timer);
            markWaiting.current.delete(postId);
            setRewatch((n) => n + 1);
          }, MARK_RETRY_MS);
          rewatchTimers.current.add(timer);
        };
        void fetch(`${apiBase()}/api/pilot/parent/family-thread-reads`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ post_id: postId }),
        })
          .then((response) => {
            if (response.ok) markSeen(postId);
            else failed();
          })
          .catch(failed);
      }
    // Every 1%: a tall reply changes its visible share only a little as it scrolls.
    }, { threshold: Array.from({ length: 101 }, (_, step) => step / 100) });
    listRef.current.querySelectorAll<HTMLElement>('[data-read-post]').forEach((element) => {
      if (unseen.has(element.dataset.readPost ?? '')) observer.observe(element);
    });
    return () => observer.disconnect();
  }, [read, markSeen, readsSent, rewatch]);

  const activeName = activeChildId ? childNames.get(activeChildId) ?? 'your child' : null;
  const nameOf = (athleteId: string) => childNames.get(athleteId) ?? 'Your child';
  const newKey = activeChildId ? `new:${activeChildId}` : '';

  return (
    <section className="mat-paper rounded-[var(--r-md)] p-[var(--s4)]" aria-label="Write to the coach">
      <h3 className="t-command text-[length:var(--t-lg)]">Write to the coach</h3>
      <p className="t-muted mt-[var(--s1)]">
        Only you and the gym&apos;s staff see what you write here, and the replies.
      </p>
      {/* PMD-1c: shown every time, not once, and only while the feature is on (App Overwatch's words, 2026-12-20). */}
      {aiDraftNotice ? (
        <p className="t-muted mt-[var(--s1)]" data-ai-draft-notice>
          Gym staff read your messages. A coach may use SHADOW, an AI helper, to draft a reply; SHADOW reads the messages in the
          thread as written. The coach reads every draft, and nothing is sent without them. The AI service&apos;s provider may
          review samples of messages to prevent abuse.
        </p>
      ) : null}
      {activeChildId ? (
        <form
          className="mt-[var(--s3)] space-y-[var(--s2)]"
          onSubmit={(event) => {
            event.preventDefault();
            void send(newKey, { athlete_id: activeChildId });
          }}
        >
          <label className="field block">
            <span className="t-label">Your message about {activeName}</span>
            <textarea
              value={drafts[newKey] ?? ''}
              onChange={(event) => setDraft(newKey, event.target.value)}
              maxLength={2000}
              className="textarea min-h-[56px]"
            />
          </label>
          <button type="submit" className="btn btn--ghost" disabled={sending[newKey]}>
            {sending[newKey] ? 'Sending…' : 'Send to the coach'}
          </button>
          <Note note={notes[newKey]} />
        </form>
      ) : (
        <p className="t-body mt-[var(--s3)]">Choose your child above to write to the coach.</p>
      )}

      <div ref={listRef} className="mt-[var(--s4)]">
        <h4 className="t-label">Your messages to the coach</h4>
        {read.state === 'loaded' && read.stale ? (
          <div role="alert" className="mt-[var(--s2)]">
            <p className="t-body">
              Your messages to the coach could not be read again. What shows below is from the last read.
            </p>
            <button type="button" className="btn btn--ghost mt-[var(--s2)]" onClick={reload}>
              Check for your messages again
            </button>
          </div>
        ) : null}
        {read.state === 'loading' ? (
          <p className="working mt-[var(--s2)]">Reading your messages to the coach</p>
        ) : read.state === 'failed' ? (
          <div role="alert" className="mt-[var(--s2)]">
            <p className="t-body">
              Your messages to the coach could not be loaded. This is not a statement that you have written none.
            </p>
            <button type="button" className="btn btn--ghost mt-[var(--s2)]" onClick={reload}>
              Check for your messages again
            </button>
          </div>
        ) : read.items.length === 0 ? (
          read.stale ? null : <p className="t-muted mt-[var(--s2)]">You have not written to the coach yet.</p>
        ) : (
          <ul aria-label="Your messages to the coach" className="mt-[var(--s2)] space-y-[var(--s3)]">
            {read.items.map((thread) => (
              <li key={thread.thread_id} className="rounded-[var(--r-md)] border border-[color:rgba(0,0,0,.14)] p-[var(--s3)]">
                <p className="t-body font-semibold">
                  About {nameOf(thread.athlete_id)}
                  <span className="t-muted font-normal"> · started {when(thread.created_at)}</span>
                </p>
                <ul aria-label={`Your message about ${nameOf(thread.athlete_id)}`} className="mt-[var(--s2)] space-y-[var(--s2)]">
                  {thread.posts.map((post) => (
                    <li key={post.post_id} data-read-post={post.from === 'staff' ? post.post_id : undefined}>
                      <p className="t-label">
                        {post.from === 'you' ? 'You' : post.staff_name ?? 'The gym'}
                        <span className="t-muted"> · {when(post.created_at)}</span>
                        {post.from === 'staff' && read.newIds.has(post.post_id) ? (
                          <span className="badge badge--filed ml-[var(--s2)]"><i aria-hidden="true">◉</i><span>New</span></span>
                        ) : null}
                      </p>
                      <p className="t-body mt-[var(--s1)] whitespace-pre-wrap">{post.text}</p>
                    </li>
                  ))}
                </ul>
                <form
                  className="mt-[var(--s3)] space-y-[var(--s2)]"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void send(thread.thread_id, { thread_id: thread.thread_id });
                  }}
                >
                  <label className="field block">
                    <span className="t-label">Write again about {nameOf(thread.athlete_id)}</span>
                    <span className="sr-only"> (message started {when(thread.created_at)})</span>
                    <textarea
                      value={drafts[thread.thread_id] ?? ''}
                      onChange={(event) => setDraft(thread.thread_id, event.target.value)}
                      maxLength={2000}
                      className="textarea min-h-[56px]"
                    />
                  </label>
                  <button
                    type="submit"
                    className="btn btn--ghost"
                    disabled={sending[thread.thread_id]}
                    aria-label={`${sending[thread.thread_id] ? 'Sending' : 'Send'} again about ${nameOf(thread.athlete_id)} (message started ${when(thread.created_at)})`}
                  >
                    {sending[thread.thread_id] ? 'Sending…' : 'Send'}
                  </button>
                  <Note note={notes[thread.thread_id]} />
                </form>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
