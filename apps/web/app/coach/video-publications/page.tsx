'use client';

import { type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import Link from 'next/link';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { usePilotSession } from '@/components/usePilotSession';
import { apiBase } from '@/lib/apiBase';
import { fetchCoachVideoPage, readCoachVideosThrough } from '@/lib/coachVideoList';
import ClusterNav from '@/components/ClusterNav';
import { useRoomLook } from '@/components/look/roomLook';
import { beginOlderRead, endOlderRead, useFocusAfterOlder, type OlderGuard } from '@/src/lib/showOlderFocus';

import s from './FilmLibrary.module.css';

interface VideoPublication {
  publication_id: string;
  video_session_id: string;
  athlete_id: string;
  submitted_by_account_id: string;
  publication_type: string;
  title: string;
  description: string;
  status: 'draft' | 'pending_review' | 'approved' | 'published' | 'rejected' | 'archived' | 'retracted';
  compliance_check_status: string;
  created_at: string;
  /** Set by the list read: approved and passed, but the athlete's media
   *  consent now stands withdrawn, so publish refuses it (CONSENTFIX-1 10E-F2). */
  consent_withdrawn?: boolean;
}

interface VideoSession {
  video_session_id: string;
  title: string;
  athlete_id: string | null;
  status: string;
  created_at: string;
}

/* Publication lifecycle states are queue outcomes, so they wear the design
   system's badge ladder (three rungs here) with a glyph + uppercase label,
   never colour alone (Laws 2 + 3). */
// No medical-stop rung here: a rejected or retracted publication, or a failed
// compliance check, is not a medical stop (OW25-48 A; lane U1, SC2-2). The
// word says which outcome it is.
type BadgeTone = 'cleared' | 'monitor' | 'restricted';

const STATUS_GLYPH: Record<BadgeTone, string> = {
  cleared: '✓',
  monitor: '◉',
  restricted: '▲',
};

function statusTone(status: VideoPublication['status']): BadgeTone {
  if (status === 'published' || status === 'approved') return 'cleared';
  if (status === 'rejected' || status === 'retracted') return 'restricted';
  if (status === 'pending_review') return 'restricted';
  return 'monitor'; // draft, archived: in-process / dormant, not an outcome
}

function complianceTone(check: string): BadgeTone {
  if (check === 'passed') return 'cleared';
  if (check === 'failed') return 'restricted';
  if (check === 'manual_review') return 'restricted';
  return 'monitor';
}

// The one place the workflow is described to the coach. Each publication shows
// where it stands and who has to act next, so an item that cannot be published
// says why instead of simply omitting the button. isSubmitter is null while
// the session is still resolving -- ownership is unknown, so the line stays
// neutral rather than briefly mislabeling the coach's own draft as somebody
// else's.
function nextStep(pub: VideoPublication, isSubmitter: boolean | null): string {
  // A Private Archive never goes on the research library (VIDPRIV-1 10E-F1):
  // publish refuses one, and the library hides any published before it did.
  if (
    pub.publication_type === 'private_archive'
    && (pub.status === 'published' || (pub.status === 'approved' && pub.compliance_check_status === 'passed'))
  ) {
    return 'A Private Archive. It stays off the research library, so there is nothing to publish.';
  }
  if (pub.status === 'published') {
    return 'Published to the research library.';
  }
  // Every cause that retracts (CONSENTFIX-1 16G-F1): a guardian's or an adult
  // athlete's own withdrawal or narrowing to photos only, which take the
  // athlete's published video down (publication.ts recordMediaConsentAndSuppress),
  // or an admin's retraction (retractPublication). Names nobody.
  if (pub.status === 'retracted') {
    return "Retracted from distribution: the athlete's media consent was withdrawn or narrowed to photos only, or an organization admin retracted it. An admin can reopen it for a fresh review; that review and the publish check consent again.";
  }
  if (pub.status === 'rejected' || pub.compliance_check_status === 'failed') {
    return 'A compliance check failed. This cannot be published; create a new publication once the issue is resolved.';
  }
  if (pub.status === 'archived') {
    return 'Archived.';
  }
  if (pub.compliance_check_status === 'manual_review') {
    return 'An organization admin has sent this to manual review.';
  }
  // The takedown retracts only what is published, so an approved item keeps
  // its status after a withdrawal; publish refuses it (CONSENTFIX-1 10E-F2).
  if (pub.status === 'approved' && pub.compliance_check_status === 'passed' && pub.consent_withdrawn) {
    return "This athlete's media consent has been withdrawn, so this cannot be published.";
  }
  if (pub.status === 'approved' && pub.compliance_check_status === 'passed') {
    return 'Compliance checks passed. Ready for you to publish.';
  }
  if (pub.status === 'draft') {
    if (isSubmitter === null) {
      return 'A draft.';
    }
    return isSubmitter
      ? 'A draft. Submit it for compliance review when it is ready.'
      : 'Another coach created this draft, so only they or an organization admin can submit it.';
  }
  return 'Waiting on an organization admin to record a compliance check.';
}

/** Tabbed back into, a field a coach types in is scrolled only as far as its caret, which leaves its top under the app's
 *  bar: bring all of it clear. By the keyboard only, so a press with a finger never moves the page under itself. */
function clearOfTheBar(event: KeyboardEvent<HTMLElement>) {
  if (event.key === 'Tab') event.currentTarget.scrollIntoView?.({ block: 'nearest' });
}

/** What stands on the lending counter: a hand stamp and its pad. A drawing, which says nothing and has no date on it. */
function StampAndPad() {
  return (
    <svg className={s.handstamp} viewBox="0 0 260 170" aria-hidden="true" focusable="false">
      <path d="M8 150h244v12H8z" fill="#0d0a07" opacity=".55" />
      <path d="M118 118h126v32H118z" fill="#8b8e89" stroke="#0d0a07" strokeWidth="4" />
      <path d="M118 118h126v9H118z" fill="#d5d6d1" /><path d="M128 106h106v14H128z" fill="#7a1510" stroke="#0d0a07" strokeWidth="4" />
      <path d="M130 100 146 44h88l-4 56z" fill="#5b5e5a" stroke="#0d0a07" strokeWidth="4" /><path d="M150 52h76l-3 40h-84z" fill="#6d706b" />
      <path d="M20 122h78v28H20z" fill="#2a1809" stroke="#0d0a07" strokeWidth="4" /><path d="M28 100h62v24H28z" fill="#b98a35" stroke="#0d0a07" strokeWidth="4" /><path d="M28 100h62v7H28z" fill="#f0c266" />
      <path d="M50 58h18v44H50z" fill="#8b8e89" stroke="#0d0a07" strokeWidth="4" />
      <path d="M36 34c0-34 46-34 46 0 0 16-10 18-10 30H46c0-12-10-14-10-30z" fill="#7d3a1c" stroke="#0d0a07" strokeWidth="4" /><path d="M46 28c2-12 12-14 18-12" fill="none" stroke="#e0a070" strokeWidth="5" strokeLinecap="round" />
    </svg>
  );
}

export default function CoachVideoPublicationsPage() {
  const session = usePilotSession();
  // The lending counter, or the page as it was: one page and one set of reads and presses, dressed two ways.
  const rebuilt = useRoomLook('filmLibrary') === 'new';
  const wear = (old: string | undefined, dressed?: string) => (rebuilt ? dressed : old);
  const paper = rebuilt ? '' : undefined;
  const fields = useId();
  const wire = (name: string) => (rebuilt ? `${fields}-${name}` : undefined);
  const [publications, setPublications] = useState<VideoPublication[]>([]);
  const [videos, setVideos] = useState<VideoSession[]>([]);
  const [errorMessage, setErrorMessage] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [selectedVideo, setSelectedVideo] = useState('');
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [formData, setFormData] = useState({
    title: '',
    description: '',
    publication_type: 'research_library',
    tags: '',
  });

  /* Whether the publications READ failed. Not errorMessage, which also
     carries submit-path validation -- a rejected form must not make the list
     claim it could not be read. */
  const [publicationsUnreadable, setPublicationsUnreadable] = useState(false);

  /* Whether the video list READ failed. Without it a failed read leaves the
     picker empty under "No videos linked to an athlete yet". */
  const [videosUnreadable, setVideosUnreadable] = useState(false);

  /* Whether each list was ever read. Until it was, the counter says Loading,
     never that there is nothing. */
  const [publicationsRead, setPublicationsRead] = useState(false);
  const [videosRead, setVideosRead] = useState(false);

  /* A press that was refused is told of at the head of the page, and the
     button can be far below it: each refusal is brought into sight. */
  const [refusals, setRefusals] = useState(0);
  const refusalRef = useRef<HTMLParagraphElement>(null);
  const refuse = (message: string) => {
    setErrorMessage(message);
    setRefusals((before) => before + 1);
  };
  useEffect(() => {
    if (rebuilt && refusals > 0) refusalRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [rebuilt, refusals]);

  /* The video list is the newest page of the gym's clips (COACHREACH-1 PR c;
     REVIEW-3P 30C-F2), and the picker keeps only the ready ones with an
     athlete. videosMore says older clips exist; "Show older" appends them.
     videosRef is the list as held, for the cursor and the re-read. */
  const [videosMore, setVideosMore] = useState(false);
  const [olderVideosLoading, setOlderVideosLoading] = useState(false);
  const [olderVideosFailed, setOlderVideosFailed] = useState(false);
  const videosRef = useRef<VideoSession[]>([]);
  const olderGuard = useRef<OlderGuard['current']>(null) as OlderGuard;
  const videoPickerRef = useRef<HTMLSelectElement>(null);
  const focusAfterOlder = useFocusAfterOlder();

  /* Each read of the list takes a ticket, and only the newest applies. Two
     publishes in flight each re-read the list (16G-F3); without this the
     older read could land last and put a withdrawn row back to "Ready" or a
     published one back to Publish (review finding on #2539). */
  const listTicket = useRef(0);

  const loadPublications = async () => {
    const mine = ++listTicket.current;
    let res: Response;
    try {
      res = await fetch(`${apiBase()}/api/pilot/publications/create`, { credentials: 'include' });
    } catch {
      // A reload that never came back is unreadable too, not a thrown error
      // for the caller: after a create, that throw used to report the
      // create itself as failed.
      if (mine === listTicket.current) setPublicationsUnreadable(true);
      return;
    }
    if (!res.ok) {
      // A non-ok response used to fall through this `if` silently, leaving the
      // list empty and saying nothing. On this page that reads as "you have
      // published nothing", and the natural response is to publish a minor's
      // footage that may already be published.
      if (mine === listTicket.current) setPublicationsUnreadable(true);
      return;
    }
    const data = (await res.json()) as { items?: VideoPublication[] };
    if (mine !== listTicket.current) return;
    setPublications(data.items ?? []);
    setPublicationsRead(true);
    setPublicationsUnreadable(false);
  };

  // Loads publications and videos on mount and again whenever the screen comes back into view
  // (REREAD-1), so a consent an adult withdrew stops reading "published". `listTicket` still orders
  // it against this page's own writes' reloads; a superseded or aborted read lands nothing.
  const listsReadOnce = useRef(false);
  const loadLists = useCallback(async (signal: AbortSignal) => {
    const mine = ++listTicket.current;
    try {
      // The videos are read down to the oldest one already held, so a
      // return never drops the older clips the coach paged back to.
      const heldVideos = videosRef.current;
      const [pubRes, vidPage] = await Promise.all([
        fetch(`${apiBase()}/api/pilot/publications/create`, { credentials: 'include', signal }),
        readCoachVideosThrough<VideoSession>(heldVideos, signal),
      ]);

      if (pubRes.ok) {
        const pubData = (await pubRes.json()) as { items?: VideoPublication[] };
        if (!signal.aborted && mine === listTicket.current) {
          setPublications(pubData.items ?? []);
          setPublicationsRead(true);
          setPublicationsUnreadable(false);
        }
      } else if (!signal.aborted && mine === listTicket.current) {
        setPublicationsUnreadable(true);
      }

      if (vidPage !== null) {
        if (signal.aborted) return;
        // "Show older" appended while this was in flight: keep what it
        // showed rather than cut it back to the old end; the next re-read
        // covers it.
        if (videosRef.current === heldVideos) {
          videosRef.current = vidPage.items;
          setVideos(vidPage.items);
          setVideosMore(vidPage.more);
          setOlderVideosFailed(false);
        }
        setVideosRead(true);
        setVideosUnreadable(false);
      } else if (!signal.aborted) {
        setVideosUnreadable(true);
      }

      /* Left unconditional deliberately. The read-failure signal now lives
         in publicationsUnreadable, which this load sets on its own; making
         the clear conditional as well would only preserve a stale error
         from an earlier WRITE across an unrelated reload, and no test could
         red it -- so it is not carried. A re-read on return (REREAD-1) is not an
         unrelated reload of that kind: it must not wipe the words of a write
         that just failed, so only the first read touches this message. */
      if (!listsReadOnce.current) setErrorMessage('');
      listsReadOnce.current = true;
    } catch (error) {
      if (signal.aborted) return;
      if (mine === listTicket.current) setPublicationsUnreadable(true);
      setVideosUnreadable(true);
      if (!listsReadOnce.current) setErrorMessage(error instanceof Error ? error.message : 'Unable to load data.');
    }
  }, []);
  useRereadOnReturn(loadLists);

  // A publication carries one named athlete's footage, so a session with no
  // athlete on it cannot be published. Nor can one that has not been released
  // for playback -- the create endpoint refuses both, and offering them here
  // would only produce a rejection the coach cannot act on from this screen.
  const publishableVideos = videos.filter((v) => v.athlete_id && v.status === 'ready');

  const showOlderVideos = async () => {
    const oldest = videosRef.current[videosRef.current.length - 1];
    if (!oldest) return;
    // A ref, so two quick presses send one read.
    const readOut = beginOlderRead(olderGuard, 'videos');
    if (!readOut) return;
    setOlderVideosLoading(true);
    setOlderVideosFailed(false);
    try {
      const page = await fetchCoachVideoPage<VideoSession>({ before: oldest });
      if (page === null) throw new Error('Could not load older videos.');
      // A re-read that landed meanwhile has replaced the list: drop this
      // page rather than append it twice.
      const held = videosRef.current;
      if (held[held.length - 1]?.video_session_id !== oldest.video_session_id) return;
      const next = [...held, ...page.items];
      videosRef.current = next;
      setVideos(next);
      setVideosMore(page.more);
      // The last page takes the button away: focus goes to the picker, whose options cannot take it.
      if (!page.more) {
        focusAfterOlder(() => videoPickerRef.current);
      }
    } catch {
      setOlderVideosFailed(true);
    } finally {
      endOlderRead(olderGuard, readOut);
      setOlderVideosLoading(false);
    }
  };

  const handleCreatePublication = async () => {
    if (!selectedVideo || !formData.title) {
      refuse('Please select video and enter title');
      return;
    }

    try {
      const res = await fetch(`${apiBase()}/api/pilot/publications/create`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video_session_id: selectedVideo,
          athlete_id: videos.find((v) => v.video_session_id === selectedVideo)?.athlete_id,
          publication_type: formData.publication_type,
          title: formData.title,
          description: formData.description,
          tags: formData.tags.split(',').filter((t) => t.trim()),
        }),
      });

      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? `Failed to create publication (${res.status})`);
      }

      setShowCreateForm(false);
      setFormData({ title: '', description: '', publication_type: 'research_library', tags: '' });
      setSelectedVideo('');
      setErrorMessage('');

      await loadPublications();
    } catch (error) {
      refuse(error instanceof Error ? error.message : 'Failed to create publication');
    }
  };

  const handleSubmitForReview = async (publicationId: string) => {
    setSubmittingId(publicationId);
    try {
      const res = await fetch(`${apiBase()}/api/pilot/publications/submit`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publication_id: publicationId }),
      });

      // The server names the reason a submit was refused -- ownership or a
      // status that already moved on -- so the coach learns what actually
      // happened instead of watching the button do nothing.
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? `Failed to submit for review (${res.status})`);
      }

      setErrorMessage('');
    } catch (error) {
      refuse(error instanceof Error ? error.message : 'Failed to submit for review');
    } finally {
      // Reload on every terminal outcome, not only success: a 409 means this
      // row's rendered state is stale, and leaving it would keep a Submit
      // button live on a publication that is no longer a draft. Best-effort --
      // a failed reload must not overwrite the submit's own outcome message.
      await loadPublications().catch(() => {});
      setSubmittingId(null);
    }
  };

  const handlePublish = async (publicationId: string, videoSessionId: string) => {
    setPublishingId(publicationId);
    try {
      const res = await fetch(`${apiBase()}/api/pilot/publications/publish`, {
        credentials: 'include',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          publication_id: publicationId,
          video_session_id: videoSessionId,
        }),
      });

      // The server names the reason a publish was refused -- ownership,
      // clearance, or a mismatched video. Showing it is the only way the coach
      // learns what has to happen next.
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? `Failed to publish (${res.status})`);
      }

      setErrorMessage('');
      await loadPublications();
    } catch (error) {
      refuse(error instanceof Error ? error.message : 'Failed to publish');
      // A refusal can mean the row on screen is stale (it moved, or its
      // consent was withdrawn): read the list again so the row says why
      // (CONSENTFIX-1 16G-F3). The refusal stays on screen.
      await loadPublications().catch(() => setPublicationsUnreadable(true));
    } finally {
      setPublishingId(null);
    }
  };

  return (
    <RoleStandaloneView roleLabel="Coach Workspace" routeLabel="/coach/video-publications" allowedRoles={['coach']} room="floor" showShellHeader={false}>
      <div className={wear('space-y-[var(--s5)]', s.room)}>
        <header className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', s.top)}>
          {rebuilt ? <StampAndPad /> : null}
          <p className="t-eyebrow">Video Management</p>
          <h1 className="t-command mt-[var(--s3)] text-[length:var(--t-xl)]">Video Publications</h1>
          <ClusterNav cluster="film" />
          <p className={wear('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', s.lead)}>
            Publish coaching videos to the research library. You create the publication and submit it for review, an
            organization admin records a compliance check, and a passing check clears it for you to publish.
          </p>
          <ol className={wear('mt-[var(--s3)] space-y-1 text-[length:var(--t-xs)] text-[color:var(--bone-300)]', s.steps)} data-paper={paper}>
            <li>1. You create the publication from a released video. It starts as a draft.</li>
            <li>2. You submit the draft for review when it is ready.</li>
            <li>3. An organization admin records a compliance check against it.</li>
            <li>4. A passing check approves it; a failing check rejects it.</li>
            <li>5. You publish an approved publication to the research library.</li>
          </ol>
          {errorMessage ? <p ref={refusalRef} role={wear(undefined, 'alert')} data-paper={paper} className={wear('mt-[var(--s3)] text-[length:var(--t-xs)] text-[var(--restricted-ink)]', s.refused)}>{errorMessage}</p> : null}
        </header>

        {/* Create Publication Form */}
        <div className={wear(undefined, s.counter)}>
          <div className={wear('flex items-center justify-between gap-[var(--s3)] mb-[var(--s4)]', s.rail)}>
            <h2 className="t-command text-[length:var(--t-lg)]">Create Publication</h2>
            <button
              onClick={() => setShowCreateForm(!showCreateForm)}
              className="btn btn--ghost"
            >
              {showCreateForm ? 'Cancel' : '+ New Publication'}
            </button>
          </div>

          {showCreateForm && (
            <div className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s4)] space-y-[var(--s3)]', s.slip)} data-paper={paper}>
              <div className="field">
                <label className="t-label" htmlFor={wire('video')}>Select Video</label>
                <select
                  ref={videoPickerRef}
                  id={wire('video')}
                  value={selectedVideo}
                  onChange={(e) => setSelectedVideo(e.target.value)}
                  className="select"
                >
                  <option value="">-- Choose Video --</option>
                  {publishableVideos.map((v) => (
                    <option key={v.video_session_id} value={v.video_session_id}>
                      {v.title} ({v.athlete_id}) — {v.status}
                    </option>
                  ))}
                </select>
                {videosUnreadable ? (
                  <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-300)]" data-testid="videos-unreadable">
                    The video list could not be read, so this cannot say whether any footage is ready to publish.
                    Reload to try again.
                  </p>
                ) : rebuilt && !videosRead ? (
                  <p>Loading…</p>
                ) : publishableVideos.length === 0 && !videosMore ? (
                  <p className="t-muted mt-[var(--s2)] text-[color:var(--bone-300)]">
                    No videos linked to an athlete yet. Upload footage with an athlete on it from Video Analysis.
                  </p>
                ) : null}
                {/* The list behind the picker is cut: say so, and offer the
                    older clips. A failed older page keeps what is offered. */}
                {!videosUnreadable && videosMore ? (
                  <div className="mt-[var(--s2)]" data-testid="publish-videos-cut">
                    <p className="t-muted text-[color:var(--bone-300)]">
                      {publishableVideos.length === 0
                        ? `None of the newest ${videos.length} videos is ready with an athlete on it. Show older to look further back.`
                        : `Showing videos from the newest ${videos.length} in the library. Show older to look further back.`}
                    </p>
                    {olderVideosFailed ? <p className="alert-msg" role="alert">Could not load older videos.</p> : null}
                    <button type="button" className="btn btn--ghost mt-[var(--s2)] min-h-[var(--tap)]" aria-disabled={olderVideosLoading} onClick={() => { void showOlderVideos(); }}>
                      {olderVideosLoading ? 'Loading…' : olderVideosFailed ? 'Try again' : 'Show older'}
                    </button>
                  </div>
                ) : null}
              </div>
              <div className="field">
                <label className="t-label" htmlFor={wire('title')}>Title</label>
                <input
                  type="text"
                  id={wire('title')}
                  onKeyUp={rebuilt ? clearOfTheBar : undefined}
                  value={formData.title}
                  onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                  placeholder="Publication title..."
                  className="input"
                />
              </div>
              <div className="field">
                <label className="t-label" htmlFor={wire('description')}>Description</label>
                <textarea
                  id={wire('description')}
                  onKeyUp={rebuilt ? clearOfTheBar : undefined}
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  placeholder="Publication description..."
                  className="textarea"
                  rows={3}
                />
              </div>
              <div className="field">
                <label className="t-label" htmlFor={wire('type')}>Publication Type</label>
                <select
                  id={wire('type')}
                  value={formData.publication_type}
                  onChange={(e) => setFormData({ ...formData, publication_type: e.target.value })}
                  className="select"
                >
                  <option value="research_library">Research Library</option>
                  <option value="public_coaching">Public Coaching</option>
                  <option value="private_archive">Private Archive</option>
                </select>
              </div>
              <div className="field">
                <label className="t-label" htmlFor={wire('tags')}>Tags (comma-separated)</label>
                <input
                  type="text"
                  id={wire('tags')}
                  onKeyUp={rebuilt ? clearOfTheBar : undefined}
                  value={formData.tags}
                  onChange={(e) => setFormData({ ...formData, tags: e.target.value })}
                  placeholder="technique, footwork, defense"
                  className="input"
                />
              </div>
              <button
                onClick={handleCreatePublication}
                className="btn w-full"
              >
                Create Publication
              </button>
            </div>
          )}
        </div>

        {/* Publications List */}
        <section className={wear(undefined, s.counter)}>
          <h2 className={wear('t-command mb-[var(--s4)] text-[length:var(--t-lg)]', s.name)}>
            {/* A count of a list that failed to load is not a count. */}
            {rebuilt && !publicationsRead && !publicationsUnreadable
              ? 'Publications'
              : <>Publications ({publicationsUnreadable ? 'unavailable' : publications.length})</>}
          </h2>
          <div className={wear('space-y-[var(--s3)]', s.tins)}>
            {/* Said whether the list is empty or not. A failed RELOAD leaves the
                previous answer on screen, which after a write is worse than an
                empty list: the page has just reported the write succeeded, so
                a stale row reads as confirmation of it. */}
            {publicationsUnreadable && (
              <p className={wear('t-body text-[var(--restricted-ink)]', s.unread)} data-paper={paper}>
                Your publications could not be read. Anything shown below may be out of date, and
                this is not a statement that you have published none — check before publishing
                again.
              </p>
            )}
            {rebuilt && !publicationsRead && !publicationsUnreadable ? (
              <p className={s.scrap} data-paper="">Loading…</p>
            ) : publications.length === 0 && !publicationsUnreadable ? (
              <p className={wear('t-body text-[color:var(--bone-300)]', s.scrap)} data-paper={paper}>No publications yet.</p>
            ) : (
              publications.map((pub) => {
                // Not cleared once its consent is withdrawn: publish refuses it, so no button (10E-F2).
                // Nor is a Private Archive: it never goes on the research library (10E-F1).
                const cleared = pub.status === 'approved' && pub.compliance_check_status === 'passed' && !pub.consent_withdrawn
                  && pub.publication_type !== 'private_archive';
                const isSubmitter = session.accountId !== null && pub.submitted_by_account_id === session.accountId;
                // null until the session resolves: ownership-dependent copy
                // and controls hold back rather than flashing the wrong claim.
                const ownership = session.loading ? null : isSubmitter;

                const about = (
                  <>
                    <p className={wear('font-semibold text-[color:var(--bone-100)]', s.title)}>{pub.title}</p>
                    <p className={wear('t-muted text-[color:var(--bone-300)]')}>{pub.description}</p>
                    <div className={wear('mt-[var(--s3)] flex flex-wrap gap-[var(--s3)]', s.marks)}>
                      <span className={`badge badge--${statusTone(pub.status)}`}>
                        <i>{STATUS_GLYPH[statusTone(pub.status)]}</i>
                        {pub.status}
                      </span>
                      <span className={`badge badge--${complianceTone(pub.compliance_check_status)}`}>
                        <i>{STATUS_GLYPH[complianceTone(pub.compliance_check_status)]}</i>
                        checks: {pub.compliance_check_status}
                      </span>
                    </div>
                  </>
                );
                const standing = (
                  <>
                    <p className={wear('t-muted mt-[var(--s3)] text-[color:var(--bone-300)]')}>{nextStep(pub, ownership)}</p>
                    {cleared && ownership === false ? (
                      <p className={wear('t-muted mt-[var(--s2)] text-[color:var(--bone-300)]')}>
                        Another coach submitted this one, so only they or an organization admin can publish it.
                      </p>
                    ) : null}
                  </>
                );
                const presses = (
                  <>
                    {pub.status === 'draft' && ownership === true ? (
                      <button
                        onClick={() => { void handleSubmitForReview(pub.publication_id); }}
                        disabled={submittingId === pub.publication_id}
                        className="btn disabled:opacity-50"
                      >
                        {submittingId === pub.publication_id ? 'Submitting...' : 'Submit for review'}
                      </button>
                    ) : null}
                    {cleared && ownership === true ? (
                      <button
                        onClick={() => { void handlePublish(pub.publication_id, pub.video_session_id); }}
                        disabled={publishingId === pub.publication_id}
                        className="btn disabled:opacity-50"
                      >
                        {publishingId === pub.publication_id ? 'Publishing...' : 'Publish'}
                      </button>
                    ) : null}
                  </>
                );

                if (rebuilt) {
                  // Every tin is shut. The strap is off only what is on the library's shelf; why, the words say.
                  const onTheShelf = pub.status === 'published' && pub.publication_type !== 'private_archive';
                  return (
                    <div key={pub.publication_id} className={`${s.tin} ${onTheShelf ? '' : s.strapped}`}>
                      <div className={s.card} data-paper="">{about}</div>
                      <div className={s.side}>
                        <div className={s.label} data-paper="">{standing}{presses}</div>
                      </div>
                    </div>
                  );
                }
                return (
                  <div key={pub.publication_id} className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
                    <div className="flex items-start justify-between gap-[var(--s4)]">
                      <div className="flex-1">
                        {about}
                        {standing}
                      </div>
                      {presses}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        <div className={wear('flex flex-wrap gap-[var(--s3)]', s.doors)}>
          <Link href="/coach/video-analysis" className="btn btn--ghost">
            Back to Video Analysis
          </Link>
          <Link href="/coach/video-publications/library" className="btn btn--ghost">
            Browse the published library
          </Link>
        </div>
      </div>
    </RoleStandaloneView>
  );
}
