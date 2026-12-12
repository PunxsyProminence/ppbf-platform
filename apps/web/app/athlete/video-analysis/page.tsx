'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import BackHome from '@/components/BackHome';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { observationsForAthlete, reviewStateLine } from '@/components/shadowObservationsForAthlete';
import { apiBase } from '@/lib/apiBase';
import { formatGymStamp } from '@/src/lib/gymTime';

// capabilityStatus constant available for future use in capability assessment framework
  // const capabilityStatus = 'PLANNED | FRONT-END PLACEHOLDER | NOT YET AUTOMATED | BACKEND REQUIRED | HUMAN REVIEW REQUIRED';

interface ShadowObservationItem {
  id: string;
  /* 'film_study': a note about this athlete's film that a coach accepted
     (SHADOW-1 17F-F6). The server sends it to this athlete only. */
  source: 'event' | 'telemetry' | 'film_study';
  label: string;
  entity_type: string | null;
  entity_id: string | null;
  review_state: 'pending_review' | 'approved' | 'rejected' | 'promoted' | 'unknown';
  created_at: string;
  /* A film_study note's video, set by the server only when this athlete may
     open it; null or absent means no link. */
  video_session_id?: string | null;
}

/* Notes shown before "Show all". */
const OBSERVATIONS_SHOWN_FIRST = 5;

/* NOT BUILT YET, said the way the athlete workspace already says it. The
   pipe-delimited status enum this used to render -- 'PLANNED | ML REQUIRED |
   NOT YET AUTOMATED' -- is a release-board cell, on a child's screen, telling
   them nothing they can act on. The fact is unchanged: nothing scores their
   technique automatically, and nothing here pretends to. */
const ML_PLACEHOLDER = 'Not built. Nothing here watches your film and scores it.';

/* The family shape of a video row (videoFamilyView.ts): metadata only. The
   coach's notes arrive with the playback response below, after the server's
   consent check, so a round the athlete may not play carries none. */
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
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * "Try it again" is the right thing to say about a hiccup and the WRONG thing
 * to say about a guardian consent refusal, which will refuse every retry until
 * a guardian signs. A 409 from GET /api/pilot/video/[videoId] is a stated
 * refusal the route authored a specific message for; it reaches the athlete
 * verbatim rather than being flattened into a retry prompt they could sit on
 * forever. Every other status keeps the retry text: 404 is deliberately
 * indistinguishable between "not there" and "not yours", and a 500 body is a
 * fixed "Internal server error" -- both genuinely are worth another try.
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

export default function AthleteVideoAnalysisPage() {
  const [videos, setVideos] = useState<VideoSession[]>([]);
  const [videoError, setVideoError] = useState('');
  const [observations, setObservations] = useState<ShadowObservationItem[]>([]);
  const [observationError, setObservationError] = useState('');
  const [showAllObservations, setShowAllObservations] = useState(false);
  const [activeVideo, setActiveVideo] = useState<ActiveVideo | null>(null);
  const [loadingVideoId, setLoadingVideoId] = useState<string | null>(null);
  /* The latest Play tap (VIDPRIV-1 10E-F5). An answer for an older tap is
     dropped, so a slow first round never replaces the round chosen after it.
     Close marks every tap so far as closed: an answer in flight cannot reopen
     the player, but a refusal for the latest tap still shows. */
  const openTicketRef = useRef(0);
  const closedThroughRef = useRef(0);
  // Whether the error on screen is a Play refusal, which a newer tap replaces
  // (a list-read error stays: notes' Watch links can be tapped without it).
  const errorFromTapRef = useRef(false);
  const closeVideo = () => {
    closedThroughRef.current = openTicketRef.current;
    setActiveVideo(null);
  };
  /* The player is drawn above the list, so on a phone a round opened from
     further down started out of sight (lane AS-8, ATH-25; Overwatch Q8 A on
     #2020). Opening one brings the player into view and puts the keyboard on
     its title. A JS scroll with an explicit behavior ignores the CSS
     reduced-motion rule, so the check is made here, as the athlete workspace
     does for its own jumps. */
  const playerTitleRef = useRef<HTMLHeadingElement>(null);
  const openedUrl = activeVideo?.url ?? null;
  useEffect(() => {
    if (!openedUrl) return;
    const title = playerTitleRef.current;
    if (!title) return;
    const still = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    title.scrollIntoView?.({ behavior: still ? 'auto' : 'smooth', block: 'start' });
    title.focus({ preventScroll: true });
  }, [openedUrl]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(`${apiBase()}/api/pilot/video/list`, { credentials: 'include' });
        if (!res.ok) throw new Error('Your film did not load. Try again in a minute.');
        const data = (await res.json()) as { items: VideoSession[] };
        setVideos(data.items ?? []);
      } catch (err) {
        errorFromTapRef.current = false;
        setVideoError(err instanceof Error ? err.message : 'Your film did not load. Try again in a minute.');
      }
    })();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/shadow/observation-projection`, {
        credentials: 'include',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit: 30 }),
        });
        if (!response.ok) throw new Error('observations unavailable');
        const payload = (await response.json()) as { items?: ShadowObservationItem[] };
        setObservations(payload.items ?? []);
      } catch {
        setObservationError('This part did not load. Nothing is lost — try again in a minute.');
      }
    })();
  }, []);

  const openVideo = async (videoId: string) => {
    openTicketRef.current += 1;
    const ticket = openTicketRef.current;
    setLoadingVideoId(videoId);
    if (errorFromTapRef.current) {
      errorFromTapRef.current = false;
      setVideoError('');
    }
    try {
      const res = await fetch(`${apiBase()}/api/pilot/video/${videoId}`, { credentials: 'include' });
      if (!res.ok) throw new Error(await openVideoRefusal(res));
      const data = (await res.json()) as { stream_url: string; title: string; coach_notes?: CoachNote[] };
      if (ticket !== openTicketRef.current || ticket <= closedThroughRef.current) return;
      setActiveVideo({ url: data.stream_url, title: data.title, coachNotes: data.coach_notes ?? [] });
    } catch (err) {
      if (ticket !== openTicketRef.current) return;
      errorFromTapRef.current = true;
      setVideoError(err instanceof Error ? err.message : 'That round would not open. Try it again.');
    } finally {
      // The latest tap owns the loading state.
      if (ticket === openTicketRef.current) setLoadingVideoId(null);
    }
  };

  /* A coach-accepted note is kept as written, even one word ("Balanced."),
     which the system-event-name test would otherwise read as an event name.
     Every other item is filtered as before. */
  const athleteObservations = observations.filter((item) =>
    item.source === 'film_study' ? item.label.trim() !== '' : observationsForAthlete([item]).length === 1,
  );

  return (
    <RoleStandaloneView roleLabel="Athlete Workspace" routeLabel="/athlete/video-analysis" allowedRoles={['athlete']} showShellHeader={false} room="floor">
      {/* Athlete-facing floor surface: the ink ground and the floor room's
          brick wall come from the shell above (room="floor"), and the kiosk
          sizing on every control the athlete taps is Law 5. This box used to
          re-declare room--floor on top of the shell's, which painted the wall
          twice -- one screen, one room. */}
      <div className="space-y-[var(--s5)]">
        <header className="mat-leather--raised rounded-[var(--r-lg)] p-[var(--s5)]">
          <p className="t-eyebrow">Film</p>
          <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>My Film</h1>
          {/* The way back at the top, as My Progression and the Sparring Log
              have it (ATH-25); the link at the foot stays. */}
          <div className="mt-[var(--s3)]"><BackHome /></div>
          <p className="mt-[var(--s3)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
            Rounds your coach has put up for you to watch back.
          </p>
        </header>

        {activeVideo ? (
          <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
            <div className="flex flex-wrap items-center justify-between gap-[var(--s3)]">
              <h2 ref={playerTitleRef} tabIndex={-1} className="t-command m-0" style={{ fontSize: 'var(--t-md)' }}>{activeVideo.title}</h2>
              <button onClick={closeVideo} className="btn btn--ghost min-h-[var(--tap)]">
                Close
              </button>
            </div>
            <video className="mt-[var(--s4)] max-h-[480px] w-full rounded-[var(--r-md)] bg-[var(--hide-950)]" src={activeVideo.url} controls>
              <track kind="captions" />
            </video>
            {/* Read-only. What a coach wrote on this round, signed with the
                coach's name and dated (OD-2026-10-06-025 ruling 1). */}
            <section aria-labelledby="coach-notes-heading" className="mt-[var(--s4)]">
              <h3 id="coach-notes-heading" className="t-label m-0">Coach notes</h3>
              {activeVideo.coachNotes.length === 0 ? (
                <p className="t-muted mt-[var(--s2)]">No coach notes on this round.</p>
              ) : (
                <ul className="mt-[var(--s2)] list-none space-y-[var(--s3)] p-0">
                  {activeVideo.coachNotes.map((note, index) => (
                    <li key={index} className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                      <p className="whitespace-pre-wrap text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-100)]">{note.text}</p>
                      <p className="t-muted mt-[var(--s2)]">
                        {[note.coach_name, formatGymStamp(note.noted_at)].filter(Boolean).join(' · ')}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </section>
        ) : null}

        <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)]">
          <h2 className="t-command m-0" style={{ fontSize: 'var(--t-md)' }}>Your rounds</h2>
          {videoError ? (
            <div className="alert alert--warning" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Failed</p>
                <p className="alert-msg">{videoError}</p>
              </div>
            </div>
          ) : null}
          {!videoError && videos.length === 0 ? (
            <p className="mt-[var(--s4)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
              No film yet. It shows up here when your coach puts some up.
            </p>
          ) : (
            <div className="mt-[var(--s4)] space-y-[var(--s3)]">
              {videos.map((v) => (
                <div key={v.video_session_id} className="mat-leather--raised flex items-center justify-between gap-[var(--s4)] rounded-[var(--r-md)] p-[var(--s4)]">
                  <div>
                    <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">{v.title}</p>
                    <p className="t-muted mt-[var(--s1)]">{v.file_name} · {formatBytes(v.file_size_bytes)} · {v.status}</p>
                    <p className="t-data mt-[var(--s1)]" style={{ fontSize: 'var(--t-md)' }}>{formatGymStamp(v.created_at)}</p>
                  </div>
                  <button
                    onClick={() => { void openVideo(v.video_session_id); }}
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

        <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)]">
          <h2 className="t-command m-0" style={{ fontSize: 'var(--t-md)' }}>What SHADOW noticed</h2>
          <div className="mt-[var(--s4)] space-y-[var(--s3)]">
            {observationError ? (
              <div className="alert alert--warning" role="alert">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-title">Failed</p>
                  <p className="alert-msg">{observationError}</p>
                </div>
              </div>
            ) : null}
            {(showAllObservations ? athleteObservations : athleteObservations.slice(0, OBSERVATIONS_SHOWN_FIRST)).map((item) => (
              <article key={item.id} className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">{item.label}</p>
                <p className="t-muted mt-[var(--s2)]">{reviewStateLine(item.review_state)}</p>
                {item.source === 'film_study' && item.video_session_id ? (
                  <button
                    type="button"
                    onClick={() => { void openVideo(item.video_session_id as string); }}
                    disabled={loadingVideoId === item.video_session_id}
                    className="btn btn--ghost mt-[var(--s3)] min-h-[var(--tap)] disabled:opacity-50"
                  >
                    {loadingVideoId === item.video_session_id ? 'Loading...' : 'Watch this round'}
                  </button>
                ) : null}
              </article>
            ))}
            {athleteObservations.length > OBSERVATIONS_SHOWN_FIRST ? (
              <button
                type="button"
                onClick={() => setShowAllObservations((open) => !open)}
                aria-expanded={showAllObservations}
                className="btn btn--ghost min-h-[var(--tap)]"
              >
                {showAllObservations ? 'Show fewer' : `Show all ${athleteObservations.length}`}
              </button>
            ) : null}
            {!observationError && athleteObservations.length === 0 ? (
              <p className="t-muted">Nothing noticed yet.</p>
            ) : null}
          </div>
        </section>

        <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)]">
          <h2 className="t-label m-0">Automatic scoring — not built</h2>
          <div className="mt-[var(--s3)] grid gap-[var(--s3)] sm:grid-cols-2">
            {['Skill Recognition', 'Technique Scoring'].map((p) => (
              <div key={p} className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-300)]">{p}</p>
                <p className="t-label mt-[var(--s2)]">{ML_PLACEHOLDER}</p>
              </div>
            ))}
          </div>
        </section>

        <div className="flex flex-wrap gap-[var(--s4)]">
          <Link href="/athlete/dashboard" className="btn btn--ghost min-h-[var(--tap)]">
            Back to your dashboard
          </Link>
        </div>
      </div>
    </RoleStandaloneView>
  );
}
