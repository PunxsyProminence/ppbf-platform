'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';

import RoleSessionGate from '@/components/RoleSessionGate';
import { REFUSED_TEAM_CLIPS_CHANGED } from '@/components/SafetyAttentionBadge';
import { getRoleSessionSnapshot } from '@/components/roleSession';
import { apiBase } from '@/lib/apiBase';
import { formatGymStamp, formatGymTimeOfDay } from '@/src/lib/gymTime';
import { STAFF_LIST_NAME_FLOOR } from '@/src/shared/staffListNames';

interface HumanReviewSummary {
  /** The person who blocked it, by name (never the account id). */
  decided_by_name: string;
  decided_at: string | null;
  notes: string | null;
}

interface QuarantinedVideoItem {
  video_session_id: string;
  title: string;
  notes: string;
  file_name: string;
  file_size_bytes: number;
  mime_type: string;
  status: string;
  scan_state: string;
  athlete_id: string | null;
  /** The athlete's name; null for a team clip or a name not on file. Never print athlete_id. */
  athlete_name?: string | null;
  uploaded_by_account_id: string;
  /** Who filmed it, by name; the screen prints this and never the account id. */
  uploaded_by_name?: string;
  created_at: string;
  /** "Blocked by a person" view only. */
  human_review?: HumanReviewSummary;
}

/*
 * ?filter=refused-team: the view behind the top bar's refused-team-clips count
 * (#1445). It lists exactly the set the badge counted -- team clips the
 * content screen refused that no administrator has decided yet -- read by the
 * server with the same predicate (src/server/pilot/refusedTeamClips.ts),
 * rather than filtered from a capped page of everything.
 */
const REFUSED_TEAM_FILTER = 'refused-team';
const REFUSED_TEAM_LIMIT = 100;

// The ordinary review's two views, read by the server (heldVideos.ts): waiting, and ?view=blocked.
const BLOCKED_VIEW = 'blocked';
const HELD_LIMIT = 100;

/** One deadline over the whole request, the body included. */
const REQUEST_DEADLINE_MS = 30_000;

// The link's lifetime counts from when its request was SENT, by the device
// clock (Overwatch on #2784, change 3). Approve stops this long before its end.
const LINK_MARGIN_MS = 30_000;

type ReviewView = 'waiting' | 'blocked' | 'refused';

/** The device clock, read in handlers only (never during render). */
function deviceNow(): number {
  return Date.now();
}

interface ActiveReviewLinkState {
  videoSessionId: string;
  url: string;
  scanDetail?: string;
  /** Date.now() when the link's request was sent, plus its lifetime. */
  expiresAt: number;
}

type Answer =
  | { kind: 'answer'; status: number; ok: boolean; body: Record<string, unknown> | null }
  | { kind: 'lost' };

// A dropped connection, or no full answer within the deadline, is 'lost'. An
// unreadable body is null: a read needs its list; a send with a 2xx is done.
async function requestWithDeadline(url: string, init: RequestInit): Promise<Answer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_DEADLINE_MS);
  try {
    const response = await fetch(url, { ...init, credentials: 'include', signal: controller.signal });
    let body: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = await response.json();
      body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      if (controller.signal.aborted) return { kind: 'lost' };
      body = null;
    }
    return { kind: 'answer', status: response.status, ok: response.ok, body };
  } catch {
    return { kind: 'lost' };
  } finally {
    clearTimeout(timer);
  }
}

function listUrlFor(view: ReviewView): string {
  // scope=all, because safeguarding review is the one surface whose job is
  // every file in the organization. Everything else -- including Film
  // Study, which an admin may also open -- gets the Film-Study-only
  // default. See the note in that route.
  if (view === 'refused') {
    return `${apiBase()}/api/pilot/video/list?scope=all&filter=refused_team&limit=${REFUSED_TEAM_LIMIT + 1}`;
  }
  const filter = view === 'blocked' ? 'blocked_by_person' : 'held';
  return `${apiBase()}/api/pilot/video/list?scope=all&filter=${filter}&limit=${HELD_LIMIT}`;
}

type ListRead = { ok: true; items: QuarantinedVideoItem[]; more: boolean } | { ok: false; error: string };

/** A read is good only with a 2xx and the list it promised. */
async function readList(view: ReviewView): Promise<ListRead> {
  const answer = await requestWithDeadline(listUrlFor(view), { method: 'GET' });
  if (answer.kind === 'lost') {
    return { ok: false, error: 'The list could not be read: the connection was lost or took too long.' };
  }
  const items = answer.body?.items;
  if (!answer.ok || !Array.isArray(items)) {
    const words = typeof answer.body?.error === 'string' ? answer.body.error : '';
    return { ok: false, error: words || 'Unable to load videos for review' };
  }
  if (view === 'refused') {
    return { ok: true, items: items.slice(0, REFUSED_TEAM_LIMIT), more: items.length > REFUSED_TEAM_LIMIT };
  }
  if (typeof answer.body?.has_more !== 'boolean') {
    return { ok: false, error: 'Unable to load videos for review' };
  }
  return { ok: true, items, more: answer.body.has_more };
}

function clipName(video: Pick<QuarantinedVideoItem, 'title' | 'file_name'>): string {
  return video.title || video.file_name || 'This clip';
}

function athleteWords(video: QuarantinedVideoItem): string {
  if (!video.athlete_id) return 'Team clip, no athlete';
  return video.athlete_name || 'Athlete name not on file';
}

interface PageNotice {
  tone: 'done' | 'plain';
  text: string;
}

function VideoReviewConsoleContent() {
  const searchParams = useSearchParams();
  // From the address, so following the badge -- or a view link -- while already
  // on this page switches the view and re-reads the list.
  const view: ReviewView = searchParams.get('filter') === REFUSED_TEAM_FILTER
    ? 'refused'
    : searchParams.get('view') === BLOCKED_VIEW ? 'blocked' : 'waiting';
  const refusedOnly = view === 'refused';

  const [videos, setVideos] = useState<QuarantinedVideoItem[]>([]);
  // Three-valued on purpose. `error` cannot stand in for "the list was not
  // read": the review-link and decision calls write to it too, and a failed
  // read used to leave `videos` at [] under a heading that counted it -- "(0)"
  // and "No quarantined videos" on the safeguarding queue, beside the alert.
  const [listState, setListState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [listError, setListError] = useState('');
  // The server had more than the page shows.
  const [moreThanShown, setMoreThanShown] = useState(false);
  const [activeReviewLink, setActiveReviewLink] = useState<ActiveReviewLinkState | null>(null);
  const [linkLoadingId, setLinkLoadingId] = useState<string | null>(null);
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  // Words about one clip, shown on that clip's card and nowhere else.
  const [cardNotices, setCardNotices] = useState<Record<string, string>>({});
  // Words about a clip that has left this view.
  const [pageNotice, setPageNotice] = useState<PageNotice | null>(null);
  // Which videos this reviewer has opened, and until when that link is good.
  // Approve asks this, not whether the player is on screen.
  const [inspectedUntil, setInspectedUntil] = useState<Record<string, number>>({});
  // Ref guards: a second press sends nothing while the first is out.
  const decidingRef = useRef(false);
  const linkingRef = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  // Only the newest read may land: switching views while a read is slow must
  // not leave the other view's rows under this view's heading.
  const loadSeq = useRef(0);
  // The view on screen. A decision's re-read belongs to the view it was made
  // in, and is dropped once the admin has moved to another (review of #2784).
  const viewRef = useRef(view);

  const setCardNotice = useCallback((videoSessionId: string, text: string | null) => {
    setCardNotices((prev) => {
      const next = { ...prev };
      if (text === null) delete next[videoSessionId];
      else next[videoSessionId] = text;
      return next;
    });
  }, []);

  /*
   * Reads this view; lands only if still the newest read and still the view on
   * screen. Null when superseded. A quiet re-read (after a decision) keeps the
   * rows on screen while it runs, so focus and the place on the page hold; its
   * failure still replaces them with "unavailable".
   */
  const loadQuarantinedVideos = useCallback(async (quiet = false): Promise<ListRead | null> => {
    if (viewRef.current !== view) return null;
    const seq = ++loadSeq.current;
    setListError('');
    if (!quiet) setListState('loading');
    const result = await readList(view);
    if (seq !== loadSeq.current || viewRef.current !== view) {
      return null;
    }
    if (result.ok) {
      setVideos(result.items);
      setMoreThanShown(result.more);
      setListState('loaded');
    } else {
      setListError(result.error);
      setListState('unavailable');
    }
    return result;
  }, [view]);

  useEffect(() => {
    viewRef.current = view;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadQuarantinedVideos();
  }, [loadQuarantinedVideos, view]);

  function forgetLink(videoSessionId: string) {
    setActiveReviewLink((current) => (current?.videoSessionId === videoSessionId ? null : current));
    setInspectedUntil((prev) => {
      const next = { ...prev };
      delete next[videoSessionId];
      return next;
    });
  }

  async function openReviewLink(videoSessionId: string) {
    if (linkingRef.current) return;
    linkingRef.current = true;
    setCardNotice(videoSessionId, null);
    setLinkLoadingId(videoSessionId);
    const sentAt = deviceNow();
    try {
      const answer = await requestWithDeadline(`${apiBase()}/api/pilot/video/review-link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ video_session_id: videoSessionId }),
      });
      const url = answer.kind === 'answer' && answer.ok && answer.body?.ok && typeof answer.body.url === 'string'
        ? answer.body.url
        : null;
      if (answer.kind === 'lost' || !url) {
        const words = answer.kind === 'answer' && typeof answer.body?.error === 'string' ? answer.body.error : '';
        setCardNotice(videoSessionId, words || 'Could not generate review link. Try again.');
        return;
      }
      const minutes = typeof answer.body?.expires_in_minutes === 'number' ? answer.body.expires_in_minutes : 15;
      const expiresAt = sentAt + minutes * 60_000;
      setActiveReviewLink({
        videoSessionId,
        url,
        scanDetail: typeof answer.body?.scan_detail === 'string' ? answer.body.scan_detail : undefined,
        expiresAt,
      });
      // Recorded only after the link actually resolves: a failed attempt is not
      // an inspection, and must not unlock Approve.
      setInspectedUntil((prev) => ({ ...prev, [videoSessionId]: expiresAt }));
    } finally {
      linkingRef.current = false;
      setLinkLoadingId(null);
    }
  }

  /*
   * Where the clip is now, after an answer that was lost. A decision is named
   * only when a read shows it (Overwatch on #2784, change 4): gone from a view
   * can also mean another admin decided it.
   */
  async function sayWhereItIsNow(video: QuarantinedVideoItem) {
    const unknown = 'It is not known whether this decision was recorded.';
    const name = clipName(video);
    const reread = await loadQuarantinedVideos(true);
    if (reread === null) {
      setPageNotice({ tone: 'plain', text: `"${name}": ${unknown}` });
      return;
    }
    if (!reread.ok) {
      setPageNotice({ tone: 'plain', text: `"${name}": ${unknown} The list could not be read again, so its state is not known. Reload to check.` });
      return;
    }
    if (reread.items.some((item) => item.video_session_id === video.video_session_id)) {
      setCardNotice(
        video.video_session_id,
        `${unknown} ${view === 'blocked' ? 'It is still under Blocked by a person.' : 'It is still waiting for a decision.'} You can try again.`,
      );
      return;
    }
    if (view === 'blocked') {
      setPageNotice({ tone: 'plain', text: `"${name}": ${unknown} It is no longer under Blocked by a person.` });
      return;
    }
    const blocked = await readList('blocked');
    const nowBlocked = blocked.ok && blocked.items.some((item) => item.video_session_id === video.video_session_id);
    setPageNotice({
      tone: 'plain',
      text: `"${name}": ${unknown} ${nowBlocked ? 'It is now under Blocked by a person.' : 'It is no longer waiting for a decision.'}`,
    });
  }

  /** Focus follows a card that has left the list, only if it held focus or nothing did. */
  function moveFocusAfter(hadFocus: boolean) {
    if (!hadFocus) return;
    // After the notice has rendered.
    window.setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      (noticeRef.current ?? headingRef.current)?.focus({ preventScroll: true });
    }, 0);
  }

  async function handleDecision(video: QuarantinedVideoItem, decision: 'approve' | 'block', button: HTMLElement) {
    const videoSessionId = video.video_session_id;
    if (decidingRef.current) return;

    if (decision === 'approve') {
      const until = inspectedUntil[videoSessionId];
      if (until === undefined) return;
      // The link has run out (or is about to): say so, before the confirm.
      if (deviceNow() >= until - LINK_MARGIN_MS) {
        forgetLink(videoSessionId);
        setCardNotice(videoSessionId, 'The review link has run out. Open it again with Inspect / Watch Video before you approve.');
        return;
      }
      // Approving is the irreversible direction: it takes footage of a minor out
      // of quarantine and makes it playable. Blocking only keeps the status quo,
      // so it is deliberately NOT confirmed -- the guard belongs on the release,
      // not on the refusal. (Before this, video-compliance demanded a typed reason
      // to REJECT while approve went through on one click, which had the friction
      // exactly backwards.)
      const confirmed = window.confirm(
        'Approve this video and set it to ready? It becomes playable to everyone with access to the athlete’s footage. This is footage of a minor — confirm you have watched it.',
      );
      if (!confirmed) return;
      // A confirm left open can outlast the link: check again before sending.
      if (deviceNow() >= until - LINK_MARGIN_MS) {
        forgetLink(videoSessionId);
        setCardNotice(videoSessionId, 'The review link has run out. Open it again with Inspect / Watch Video before you approve.');
        return;
      }
    }

    decidingRef.current = true;
    setSubmittingId(videoSessionId);
    setCardNotice(videoSessionId, null);
    setPageNotice(null);
    const card = button.closest('li');

    try {
      const answer = await requestWithDeadline(`${apiBase()}/api/pilot/video/scan-review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video_session_id: videoSessionId,
          decision,
          notes: decisionNotes[videoSessionId] || '',
        }),
      });

      // A refusal: the server's words on this card, the note kept.
      if (answer.kind === 'answer' && answer.status >= 400 && answer.status < 500) {
        const words = typeof answer.body?.error === 'string' ? answer.body.error : '';
        if (decision === 'approve' && answer.status === 403) {
          forgetLink(videoSessionId);
        }
        const refusal = words || 'This decision was refused.';
        setCardNotice(videoSessionId, refusal);
        if (answer.status === 409) {
          // The clip changed state underneath (often: another admin approved
          // it, or its coach released it). Read again, quietly. If its card
          // goes, its words go to the page, so a vanished card never reads as
          // a decision that landed (Overwatch on #2784).
          window.dispatchEvent(new Event(REFUSED_TEAM_CLIPS_CHANGED));
          const active = document.activeElement;
          const hadFocus = !active || active === document.body || (card !== null && card.contains(active));
          const reread = await loadQuarantinedVideos(true);
          const stillListed = reread !== null && reread.ok
            && reread.items.some((item) => item.video_session_id === videoSessionId);
          if (!stillListed) {
            setPageNotice({ tone: 'plain', text: `"${clipName(video)}": ${refusal}` });
            moveFocusAfter(hadFocus);
          }
        }
        return;
      }

      // The top bar's count re-reads now rather than at its next tick, so it
      // and this list agree (#1445).
      window.dispatchEvent(new Event(REFUSED_TEAM_CLIPS_CHANGED));
      const active = document.activeElement;
      const hadFocus = !active || active === document.body || (card !== null && card.contains(active));

      // A 2xx is done, whatever its body.
      if (answer.kind === 'answer' && answer.ok) {
        setDecisionNotes((prev) => {
          const next = { ...prev };
          delete next[videoSessionId];
          return next;
        });
        forgetLink(videoSessionId);
        setPageNotice({
          tone: 'done',
          text: decision === 'approve'
            ? `"${clipName(video)}" approved: it is ready.`
            : `"${clipName(video)}" blocked: it stays locked away.`,
        });
        // Read again after every decision, so the next one waiting comes in.
        await loadQuarantinedVideos(true);
        moveFocusAfter(hadFocus);
        return;
      }

      // A 5xx, a dropped connection or no answer in time: not known.
      await sayWhereItIsNow(video);
      moveFocusAfter(hadFocus);
    } finally {
      decidingRef.current = false;
      setSubmittingId(null);
    }
  }

  // The refused-team heading is as before; the two held views say "100+" when cut.
  const count = moreThanShown && view !== 'refused' ? `${videos.length}+` : String(videos.length);
  const headingWords = view === 'refused'
    ? 'Refused team clips awaiting a decision'
    : view === 'blocked' ? 'Blocked by a person' : 'Waiting for a decision';

  return (
    <main className="room room--office min-h-screen bg-[var(--hide-950)] px-[var(--s4)] py-[var(--s5)] text-[color:var(--bone-200)] sm:px-[var(--s5)]">
      <div className="mx-auto w-full max-w-4xl space-y-[var(--s5)]">
        <header data-kept="" className="mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]">
          <p className="t-eyebrow">Gym Admin Safeguarding Control</p>
          <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>
            Video Scan Review
          </h1>
          <p className="t-body mt-[var(--s3)]">
            Review quarantined video uploads. Inspect the footage using a secure temporary link and record an explicit human attestation to approve or block the video.
          </p>
          {!refusedOnly && (
            <nav className="mt-[var(--s3)] flex flex-wrap gap-[var(--s4)] t-body" aria-label="Review views">
              <Link href="/admin/video-review" aria-current={view === 'waiting' ? 'page' : undefined}>
                Waiting for a decision
              </Link>
              <Link href={`/admin/video-review?view=${BLOCKED_VIEW}`} aria-current={view === 'blocked' ? 'page' : undefined}>
                Blocked by a person
              </Link>
            </nav>
          )}
        </header>

        {listError && (
          <div
            className="rounded-[var(--r-md)] border border-[color:var(--brass-700)] bg-[var(--rust-900)] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-sm)] text-[color:var(--restricted-ink)]"
            role="alert"
          >
            {listError}
          </div>
        )}

        {pageNotice && (
          <div
            ref={noticeRef}
            tabIndex={-1}
            role="status"
            className={pageNotice.tone === 'done'
              ? 'rounded-[var(--r-md)] border border-[color:var(--cleared)] bg-[color-mix(in_srgb,var(--cleared)_16%,var(--hide-950))] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-sm)] text-[color:var(--cleared-ink)]'
              : 'rounded-[var(--r-md)] border border-[color:var(--hide-700)] px-[var(--s4)] py-[var(--s3)] t-body'}
          >
            {pageNotice.tone === 'done' ? `✓ ${pageNotice.text}` : pageNotice.text}
          </div>
        )}

        <section className="frame">
          <span className="rivet rivet--tl" />
          <span className="rivet rivet--tr" />
          <span className="rivet rivet--bl" />
          <span className="rivet rivet--br" />
          <div className="frame-in mat-leather p-[var(--s4)]">
            <h2 className="t-eyebrow" ref={headingRef} tabIndex={-1}>
              {listState === 'loaded' ? `${headingWords} (${count})` : headingWords}
            </h2>
            {refusedOnly && (
              <p className="t-body mt-[var(--s2)]">
                Team clips the content screen refused that no administrator has approved or blocked yet.
                {listState === 'loaded' && moreThanShown && ` The newest ${REFUSED_TEAM_LIMIT} are shown.`}
                {' '}
                <Link href="/admin/video-review">Back to the review list</Link>
              </p>
            )}
            {view === 'blocked' && (
              <p className="t-body mt-[var(--s2)]">
                Clips an administrator has blocked. They stay locked away. A wrong Block can be put right here: watch the clip, then approve it.
              </p>
            )}
            {listState === 'loaded' && moreThanShown && view !== 'refused' && (
              <p className="t-body mt-[var(--s2)]">
                {view === 'blocked'
                  ? `More than ${HELD_LIMIT} are blocked. The newest ${HELD_LIMIT} decisions are shown.`
                  : `More than ${HELD_LIMIT} are waiting. The ${HELD_LIMIT} that have waited longest are shown.`}
              </p>
            )}

            {listState === 'loading' ? (
              <p className="t-body mt-[var(--s4)]">Loading...</p>
            ) : listState === 'unavailable' ? (
              // Also replaces a list read earlier: after a decision whose
              // re-read fails, the rows on screen are no longer known to be
              // the queue.
              <p className="t-body mt-[var(--s4)]">
                These videos could not be loaded. The list is unavailable, not empty. Reload to retry.
              </p>
            ) : (
              <ul className="mt-[var(--s3)] space-y-[var(--s4)]">
                {videos.map((video) => {
                  const isLinkActive = activeReviewLink?.videoSessionId === video.video_session_id;
                  const isInspected = inspectedUntil[video.video_session_id] !== undefined;
                  const isBusy = submittingId === video.video_session_id;
                  const anyBusy = submittingId !== null;
                  const cardNotice = cardNotices[video.video_session_id];
                  const review = video.human_review;
                  const blockedByPerson = view === 'blocked' && review !== undefined;
                  const decidedAt = review?.decided_at ? formatGymStamp(review.decided_at) : null;

                  return (
                    <li
                      key={video.video_session_id}
                      className="mat-leather rounded-[var(--r-md)] border border-[color:var(--hide-700)] p-[var(--s4)] space-y-[var(--s3)]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-[var(--s2)]">
                        <div>
                          <h3 className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
                            {clipName(video)}
                          </h3>
                          <p className="t-data mt-[var(--s1)] text-[color:var(--bone-400)]">
                            Athlete: {athleteWords(video)} | Filmed by: {video.uploaded_by_name ?? STAFF_LIST_NAME_FLOOR}
                          </p>
                          <p className="t-data mt-[var(--s1)] text-[color:var(--bone-400)]">
                            Uploaded: {formatGymStamp(video.created_at)}
                          </p>
                        </div>
                        <span className="badge badge--restricted">
                          <i>▲</i>
                          {blockedByPerson ? 'blocked by a person' : (video.scan_state || video.status)}
                        </span>
                      </div>

                      {blockedByPerson && review && (
                        <div className="t-body space-y-[var(--s1)]" data-testid={`human-review-${video.video_session_id}`}>
                          <p>
                            {decidedAt
                              ? `Blocked by ${review.decided_by_name} on ${decidedAt}.`
                              : `Blocked by ${review.decided_by_name}.`}
                          </p>
                          <p>{review.notes ? `Their note: ${review.notes}` : 'No note was left.'}</p>
                          <p>It stays locked away.</p>
                        </div>
                      )}

                      {/* Video Inspection Panel */}
                      {isLinkActive && activeReviewLink ? (
                        <div className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.3)] bg-[var(--hide-950)] p-[var(--s4)] space-y-[var(--s3)]">
                          <p className="t-label text-[color:var(--brass-500)]">
                            Temporary inspection link, open until {formatGymTimeOfDay(activeReviewLink.expiresAt) ?? 'it runs out'}
                          </p>
                          {activeReviewLink.scanDetail && (
                            <p className="t-data text-[color:var(--bone-300)]">
                              Automated Scanner Detail: {activeReviewLink.scanDetail}
                            </p>
                          )}
                          <div className="aspect-video w-full rounded border border-[color:var(--hide-700)] bg-black flex items-center justify-center">
                            <video
                              src={activeReviewLink.url}
                              controls
                              className="h-full w-full max-h-[360px]"
                            >
                              Your browser does not support video playback.
                            </video>
                          </div>
                          <a
                            href={activeReviewLink.url}
                            target="_blank"
                            rel="noreferrer"
                            className="btn btn--ghost text-[length:var(--t-xs)]"
                          >
                            Open raw video stream in new tab ↗
                          </a>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void openReviewLink(video.video_session_id)}
                          aria-disabled={linkLoadingId !== null}
                          aria-busy={linkLoadingId === video.video_session_id}
                          className="btn btn--ghost text-[length:var(--t-sm)]"
                        >
                          {linkLoadingId === video.video_session_id ? 'Generating link...' : 'Inspect / Watch Video'}
                        </button>
                      )}

                      {/* Decision Form */}
                      <div className="space-y-[var(--s2)] border-t border-[color:var(--hide-700)] pt-[var(--s3)]">
                        <div className="field">
                          <label htmlFor={`notes-${video.video_session_id}`} className="t-label">
                            Reviewer Notes (Optional)
                          </label>
                          <input
                            id={`notes-${video.video_session_id}`}
                            type="text"
                            value={decisionNotes[video.video_session_id] || ''}
                            onChange={(event) =>
                              setDecisionNotes((prev) => ({
                                ...prev,
                                [video.video_session_id]: event.target.value,
                              }))
                            }
                            placeholder="Reason for decision..."
                            className="input font-mono text-[length:var(--t-sm)]"
                          />
                        </div>

                        {/* Words, not just a disabled control (Law 3): a greyed
                            button with no sentence leaves the reviewer guessing
                            why they cannot proceed. */}
                        {!isInspected && (
                          <p className="t-body" data-testid={`approve-gate-${video.video_session_id}`}>
                            Watch the video before approving it — use “Inspect / Watch Video” above.
                            {!blockedByPerson && ' Blocking it does not require watching.'}
                          </p>
                        )}

                        {cardNotice && (
                          <p className="t-body" role="status" data-testid={`card-notice-${video.video_session_id}`}>
                            {cardNotice}
                          </p>
                        )}

                        <div className="flex flex-wrap gap-[var(--s3)] pt-[var(--s2)]">
                          <button
                            type="button"
                            onClick={(event) => void handleDecision(video, 'approve', event.currentTarget)}
                            aria-disabled={anyBusy || !isInspected}
                            aria-busy={isBusy}
                            className="btn"
                          >
                            {isBusy ? 'Submitting...' : 'Approve Video (Set Ready)'}
                          </button>
                          {/* Not on a clip a person already blocked: pressing it
                              again would only overwrite their record. */}
                          {!blockedByPerson && (
                            <button
                              type="button"
                              onClick={(event) => void handleDecision(video, 'block', event.currentTarget)}
                              aria-disabled={anyBusy}
                              aria-busy={isBusy}
                              className="btn btn--ghost text-[color:var(--brass-400)]"
                            >
                              {isBusy ? 'Submitting...' : 'Block Video (Keep Quarantined)'}
                            </button>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}

                {videos.length === 0 && (
                  <li className="t-body mt-[var(--s2)]">
                    {view === 'refused'
                      ? 'No refused team clips are waiting for a decision.'
                      : view === 'blocked'
                        ? 'No video is blocked by a person.'
                        : 'No videos are waiting for a decision.'}
                  </li>
                )}
              </ul>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}

function WrongRoleNotice() {
  return (
    <main className="room room--office room--lit-center grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
      <div className="mx-auto max-w-xl space-y-[var(--s5)] text-center">
        <p className="t-eyebrow">Different Console</p>
        <h1 className="t-command" style={{ fontSize: 'var(--t-xl)' }}>
          Video review escalation is managed per gym
        </h1>
        <p className="t-body">
          This console allows organization administrators to review quarantined video footage. As platform owner you manage organizations and platform settings.
        </p>
        <Link href="/admin/platform" className="btn btn--ghost">
          Omega
        </Link>
      </div>
    </main>
  );
}

function VideoReviewRoleSwitch({ children }: Readonly<{ children: React.ReactNode }>) {
  const session = getRoleSessionSnapshot();

  if (session?.role === 'platform_owner') {
    return <WrongRoleNotice />;
  }

  return <>{children}</>;
}

export default function VideoReviewManagementPage() {
  return (
    <RoleSessionGate allowedRoles={['admin', 'platform_owner']}>
      <VideoReviewRoleSwitch>
        {/* useSearchParams needs a Suspense boundary to prerender (the
            pattern app/admin/payments/page.tsx uses). */}
        <Suspense
          fallback={(
            <main className="min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
              <p className="t-body">Loading...</p>
            </main>
          )}
        >
          <VideoReviewConsoleContent />
        </Suspense>
      </VideoReviewRoleSwitch>
    </RoleSessionGate>
  );
}
