'use client';

import { useEffect, useRef, useState } from 'react';
import BackHome from '@/components/BackHome';
import FamilyChildPicker, { openingChild } from '@/components/FamilyChildPicker';
import { useRoomLook } from '@/components/look/roomLook';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { apiBase } from '@/lib/apiBase';
import { formatGymStamp } from '@/src/lib/gymTime';

import s from './FilmBox.module.css';

/*
 * A GUARDIAN'S VIEW OF THEIR CHILD'S FILM.
 *
 * The parent branch of /api/pilot/video/list and the parent gate of
 * /api/pilot/video/[videoId] existed with no screen reading them. This is that
 * screen: the child picker every parent surface builds from
 * /api/pilot/athletes/list (the route that runs the guardian link gate), the
 * child's rounds, Play, and the coach's notes on the round that opened
 * (OD-2026-10-06-025 ruling 1: the athlete and their parent can read the
 * notes a coach writes on the athlete's own videos).
 *
 * Read-only. Nothing here uploads, tags, archives or edits.
 */

interface LinkedChild {
  athlete_id: string;
  full_name: string;
}

/* The family shape of a video row (videoFamilyView.ts): metadata only. */
interface VideoSession {
  video_session_id: string;
  title: string;
  file_name: string;
  file_size_bytes: number;
  status: string;
  created_at: string;
}

/* A coach's note as the server signs it for a family: the coach's display
   name, never an account id (OD-2026-10-06-025 ruling 2). */
interface CoachNote {
  text: string;
  coach_name: string;
  noted_at: string;
}

interface ActiveVideo {
  url: string;
  title: string;
  coachNotes: CoachNote[];
  /* The child it was opened for. The player is drawn only under that child's
     name (VIDPRIV-1 10E-F9). */
  childId: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Same rule as the athlete's film screen: a 409 is a stated consent refusal
 * the route authored a message for, and it reaches the guardian verbatim;
 * retrying will refuse until a guardian's consent changes. The message counts
 * guardians and names none. Every other status keeps the retry text.
 */
async function openVideoRefusal(response: Response): Promise<string> {
  const retry = 'That round would not open. Try it again.';
  if (response.status !== 409) return retry;
  try {
    const payload = (await response.json()) as { error?: unknown };
    return typeof payload.error === 'string' && payload.error ? payload.error : retry;
  } catch {
    return retry;
  }
}

const intoSight = (what: HTMLElement | null) => what?.scrollIntoView?.({ block: 'nearest' });

export default function ParentVideoPage() {
  // The box of home movies, or the page as it was: one page and one set of reads and presses, dressed two ways.
  const rebuilt = useRoomLook('familyFilm') === 'new';
  const wear = (old: string, dressed?: string) => (rebuilt ? dressed : old);
  const paper = rebuilt ? '' : undefined;
  const [children, setChildren] = useState<LinkedChild[]>([]);
  const [childrenLoading, setChildrenLoading] = useState(true);
  const [childrenFailed, setChildrenFailed] = useState(false);
  const [activeChildId, setActiveChildId] = useState<string | null>(null);
  const [videos, setVideos] = useState<VideoSession[]>([]);
  const [videosLoading, setVideosLoading] = useState(false);
  // The child the list on screen was read for. Until it is the chosen child,
  // the section says Loading, never "No film yet" for a child nobody read.
  const [videosFor, setVideosFor] = useState<string | null>(null);
  const [videoError, setVideoError] = useState('');
  // The child the error was for: it is shown only under that child's name,
  // as the player is (VIDPRIV-1 review on 10E-F9).
  const [videoErrorFor, setVideoErrorFor] = useState<string | null>(null);
  const [activeVideo, setActiveVideo] = useState<ActiveVideo | null>(null);
  const [loadingVideoId, setLoadingVideoId] = useState<string | null>(null);
  // Read by openVideo after its await, so a late response is dropped when
  // the child changed meanwhile. Written in the child effect below, never
  // during render.
  const activeChildRef = useRef<string | null>(null);
  /* The latest Play tap (VIDPRIV-1 10E-F5). An answer for an older tap is
     dropped. A child switch moves it on too, so a round still in flight
     cannot land later -- not even after switching back to its child. Close
     marks every tap so far as closed: an answer in flight cannot reopen the
     player, but a refusal for the latest tap still shows. */
  const openTicketRef = useRef(0);
  const closedThroughRef = useRef(0);
  const closeVideo = () => {
    closedThroughRef.current = openTicketRef.current;
    setActiveVideo(null);
  };

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!response.ok) throw new Error('linked athletes unavailable');
        const payload = (await response.json()) as { items?: LinkedChild[] };
        const items = payload.items ?? [];
        setChildren(items);
        // The remembered child when it is one of these, else the only child;
        // with two or more and none remembered, the picker asks (FAM-11). The
        // server checks the link on every read.
        setActiveChildId(openingChild(items));
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
        setChildren([]);
        setChildrenFailed(true);
      } finally {
        if (!controller.signal.aborted) setChildrenLoading(false);
      }
    })();
    return () => controller.abort();
  }, []);

  // One list per selected child. The abort guard keeps a slow first child's
  // rounds from landing under the second child's name after a switch.
  useEffect(() => {
    activeChildRef.current = activeChildId;
    openTicketRef.current += 1;
    const controller = new AbortController();
    void (async () => {
      setActiveVideo(null);
      setLoadingVideoId(null);
      setVideoError('');
      if (!activeChildId) {
        setVideos([]);
        return;
      }
      setVideosLoading(true);
      try {
        const res = await fetch(
          `${apiBase()}/api/pilot/video/list?athlete_id=${encodeURIComponent(activeChildId)}`,
          { credentials: 'include', signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        if (!res.ok) throw new Error('The film did not load. Try again in a minute.');
        const data = (await res.json()) as { items?: VideoSession[] };
        setVideos(data.items ?? []);
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
        setVideos([]);
        setVideoErrorFor(activeChildId);
        setVideoError(error instanceof Error ? error.message : 'The film did not load. Try again in a minute.');
      } finally {
        if (!controller.signal.aborted) {
          setVideosFor(activeChildId);
          setVideosLoading(false);
        }
      }
    })();
    return () => controller.abort();
  }, [activeChildId]);

  // The child the round was opened for. A guardian who taps Play on one
  // child's round and switches to the other before it lands must not see the
  // first child's round, notes or refusal under the second child's name.
  const openVideo = async (videoId: string, forChildId: string) => {
    openTicketRef.current += 1;
    const ticket = openTicketRef.current;
    setLoadingVideoId(videoId);
    // A new tap replaces an older tap's refusal. Play is offered only once the
    // list read, so this is never a list-read error.
    setVideoError('');
    try {
      const res = await fetch(`${apiBase()}/api/pilot/video/${videoId}`, { credentials: 'include' });
      if (!res.ok) throw new Error(await openVideoRefusal(res));
      const data = (await res.json()) as { stream_url: string; title: string; coach_notes?: CoachNote[] };
      if (ticket !== openTicketRef.current || ticket <= closedThroughRef.current || activeChildRef.current !== forChildId) return;
      setActiveVideo({ url: data.stream_url, title: data.title, coachNotes: data.coach_notes ?? [], childId: forChildId });
    } catch (err) {
      if (ticket !== openTicketRef.current || activeChildRef.current !== forChildId) return;
      setVideoErrorFor(forChildId);
      setVideoError(err instanceof Error ? err.message : 'That round would not open. Try it again.');
    } finally {
      // The latest tap owns the loading state.
      if (ticket === openTicketRef.current) setLoadingVideoId(null);
    }
  };

  // A round opens above the box it was picked from, which can be a long way up a phone's page.
  const screenRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (rebuilt && activeVideo) screenRef.current?.scrollIntoView?.({ block: 'start' });
  }, [rebuilt, activeVideo]);

  const activeChild = children.find((child) => child.athlete_id === activeChildId);
  // Drawn only under the child it was opened for: the render right after a
  // switch shows B's name before the child effect clears the player
  // (VIDPRIV-1 10E-F9).
  const shownVideo = activeVideo && activeVideo.childId === activeChildId ? activeVideo : null;
  const shownError = videoErrorFor === activeChildId ? videoError : '';

  return (
    <RoleStandaloneView roleLabel="Parent Hub" routeLabel="/parent/video" allowedRoles={['parent']} showShellHeader={false}>
      {/* Family-facing surface -- warm canvas ground (Law 6), paper panels on it. */}
      <div className={wear('on-canvas min-h-full rounded-[var(--r-lg)] p-[var(--s5)] md:p-[var(--s6)]', s.room)}>
        <div className={wear('mx-auto w-full max-w-[1080px] space-y-[var(--s6)]', s.things)}>
          <header className={wear('mat-paper rounded-[var(--r-lg)] p-[var(--s5)]', s.lid)} data-paper={paper} data-own={paper}>
            <p className={wear('t-eyebrow', s.kind)}>Film</p>
            <h1 className={wear('t-command mt-[var(--s3)]', s.whose)} style={rebuilt ? undefined : { fontSize: 'var(--t-xl)' }}>
              {activeChild ? `${activeChild.full_name || 'Your Athlete'}'s Film` : 'Your Athlete’s Film'}
            </h1>
            <p className={wear('t-body mt-[var(--s3)]')}>
              Rounds a coach has put up for your child to watch back, and the notes the coach wrote on them.
              This view is read-only.
            </p>
          </header>

          {/* The family pages' one picker (FAM-11). A pick is remembered for
              the next family page. */}
          <FamilyChildPicker
            linked={children}
            activeId={activeChildId}
            onChoose={setActiveChildId}
            className={wear('mat-paper rounded-[var(--r-lg)] p-[var(--s4)]', `mat-paper ${s.which}`)}
          />

          {childrenLoading ? (
            <div className={wear('mat-paper flex justify-center rounded-[var(--r-lg)] py-[var(--s7)]', s.note)} data-paper={paper}>
              <span className="working">Loading your linked athletes...</span>
            </div>
          ) : childrenFailed ? (
            <div className={wear('mat-paper rounded-[var(--r-lg)]', s.note)} data-paper={paper}>
              <div className="empty">
                <div className="empty-title">Could not load your linked athletes</div>
                <p className="empty-msg mx-auto">This is a loading problem, not your account. Reload to try again.</p>
              </div>
            </div>
          ) : children.length === 0 ? (
            <div className={wear('mat-paper rounded-[var(--r-lg)]', s.note)} data-paper={paper}>
              <div className="empty">
                <div className="empty-title">No linked athletes</div>
                <p className="empty-msg mx-auto">
                  Your account is not linked to an athlete yet. Ask the front desk to connect your family.
                </p>
              </div>
            </div>
          ) : !activeChildId ? null : (
            /* No child chosen yet (two or more, none remembered): the picker
               asks, and nothing here says "No film yet" for nobody. */
            <>
              {shownVideo ? (
                <section ref={screenRef} className={wear('mat-paper rounded-[var(--r-lg)] p-[var(--s4)]', s.screen)} data-paper={paper}>
                  <div className={wear('flex flex-wrap items-center justify-between gap-[var(--s3)]', s.title)}>
                    <h2 className={wear('t-command m-0')} style={rebuilt ? undefined : { fontSize: 'var(--t-md)' }}>{shownVideo.title}</h2>
                    <button onClick={closeVideo} className="btn btn--ghost min-h-[var(--tap)]">
                      Close
                    </button>
                  </div>
                  <video className={wear('mt-[var(--s4)] max-h-[480px] w-full rounded-[var(--r-md)] bg-[var(--hide-950)]', s.picture)} src={shownVideo.url} controls>
                    <track kind="captions" />
                  </video>
                  {/* Read-only. What a coach wrote on this round, signed with the
                      coach's name and dated (OD-2026-10-06-025 ruling 1). */}
                  <section aria-labelledby="coach-notes-heading" className={wear('mt-[var(--s4)]', s.notes)}>
                    <h3 id="coach-notes-heading" className={wear('t-label m-0')}>Coach notes</h3>
                    {shownVideo.coachNotes.length === 0 ? (
                      <p className={wear('t-muted mt-[var(--s2)]')}>No coach notes on this round.</p>
                    ) : (
                      <ul className={wear('mt-[var(--s2)] list-none space-y-[var(--s3)] p-0')}>
                        {shownVideo.coachNotes.map((note, index) => (
                          <li key={index} className={wear('mat-paper rounded-[var(--r-md)] p-[var(--s4)]')}>
                            <p className={wear('t-body whitespace-pre-wrap', s.said)}>{note.text}</p>
                            <p className={wear('t-muted mt-[var(--s2)]')}>
                              {[note.coach_name, formatGymStamp(note.noted_at)].filter(Boolean).join(' · ')}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </section>
              ) : null}

              <section className={wear('mat-paper rounded-[var(--r-lg)] p-[var(--s5)]', s.box)} data-paper={paper}>
                <h2 className={wear('t-command m-0', s.end)} style={rebuilt ? undefined : { fontSize: 'var(--t-md)' }}>
                  {activeChild ? `${activeChild.full_name || 'Your athlete'}'s rounds` : 'Rounds'}
                </h2>
                {shownError ? (
                  <div ref={rebuilt && videos.length > 0 ? intoSight : undefined} className={wear('alert alert--warning mt-[var(--s4)]', `alert alert--warning ${s.refused}`)} role="alert">
                    <span className="alert-icon" aria-hidden="true">▲</span>
                    <div className="alert-body">
                      <p className="alert-title">Failed</p>
                      <p className="alert-msg">{shownError}</p>
                    </div>
                  </div>
                ) : null}
                {videosLoading || videosFor !== activeChildId ? (
                  <p className={wear('t-muted mt-[var(--s4)]', s.slip)}>Loading film...</p>
                ) : !shownError && videos.length === 0 ? (
                  <p className={wear('t-body mt-[var(--s4)]', s.slip)}>No film yet. It shows up here when a coach puts some up.</p>
                ) : (
                  <div className={wear('mt-[var(--s4)] space-y-[var(--s3)]', s.reels)}>
                    {videos.map((v) => (
                      <div key={v.video_session_id} className={wear('mat-paper flex items-center justify-between gap-[var(--s4)] rounded-[var(--r-md)] p-[var(--s4)]', s.carton)}>
                        <div>
                          <p className={wear('t-body font-semibold', s.name)}>{v.title}</p>
                          <p className={wear('t-muted mt-[var(--s1)]')}>{v.file_name} · {formatBytes(v.file_size_bytes)}</p>
                          <p className={wear('t-data mt-[var(--s1)]')} style={rebuilt ? undefined : { fontSize: 'var(--t-xs)' }}>{formatGymStamp(v.created_at)}</p>
                        </div>
                        <button
                          onClick={() => { if (activeChildId) void openVideo(v.video_session_id, activeChildId); }}
                          disabled={loadingVideoId === v.video_session_id}
                          className="btn min-h-[var(--tap)] disabled:opacity-50 disabled:grayscale"
                        >
                          {loadingVideoId === v.video_session_id ? 'Loading...' : 'Play'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}

          {/* The one back link (FAM-18): it names the signed-in person's
              own home, "Back to Parent Hub" for a guardian. */}
          <div className="flex flex-wrap gap-[var(--s4)]">
            <BackHome className="btn btn--ghost min-h-[var(--tap)]" />
          </div>
        </div>
      </div>
    </RoleStandaloneView>
  );
}
