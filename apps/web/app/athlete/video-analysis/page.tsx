'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import BackHome from '@/components/BackHome';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { useRoomLook } from '@/components/look/roomLook';
import { observationsForAthlete, reviewStateLine } from '@/components/shadowObservationsForAthlete';
import { apiBase } from '@/lib/apiBase';
import { formatGymStamp } from '@/src/lib/gymTime';

import s from './FilmRoom.module.css';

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

/* One page of My Film as the list route answers it (VIDREVIEW-1 PR b1). A read is good only when every part of its shape
   validates: an items array, a boolean has_more, and, when more exists, a cursor with a date and an id. Anything else is a
   failed read, never an empty list ("no film yet" must never come from a body that could not be read). */
interface FilmCursor {
  before_at: string;
  before_id: string;
}
interface FilmPage {
  items: VideoSession[];
  hasMore: boolean;
  cursor: FilmCursor | null;
}

function readFilmPage(data: unknown): FilmPage | null {
  if (!data || typeof data !== 'object') return null;
  const body = data as { items?: unknown; has_more?: unknown; next_cursor?: unknown };
  if (!Array.isArray(body.items) || typeof body.has_more !== 'boolean') return null;
  let cursor: FilmCursor | null = null;
  if (body.has_more) {
    const raw = body.next_cursor as Partial<FilmCursor> | null | undefined;
    if (!raw || typeof raw.before_at !== 'string' || typeof raw.before_id !== 'string') return null;
    if (raw.before_id.trim() === '' || Number.isNaN(new Date(raw.before_at).getTime())) return null;
    cursor = { before_at: raw.before_at, before_id: raw.before_id };
  }
  return { items: body.items as VideoSession[], hasMore: body.has_more, cursor };
}

/* Newest first, the same two keys the server orders by. The id tie-break is a plain string compare, where the database uses its
   own collation: it is only used to decide which shown rows are older than a fresh page's last row, so a same-millisecond tie
   at most keeps or drops one row until the next read. */
function isOlderThan(row: VideoSession, than: VideoSession): boolean {
  const a = new Date(row.created_at).getTime();
  const b = new Date(than.created_at).getTime();
  if (a !== b) return a < b;
  return row.video_session_id < than.video_session_id;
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
  const [listLoaded, setListLoaded] = useState(false);
  const [listError, setListError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState('');
  const [olderNote, setOlderNote] = useState('');
  const [checking, setChecking] = useState(false);
  /* The list on screen, its cursor, and the guards that keep a late answer off a newer list. Two request ids (the read
     again and Show older) and one generation, which a rebuild bumps: an answer is applied only if its generation and its
     id are still current. */
  const listRef = useRef<VideoSession[]>([]);
  const cursorRef = useRef<FilmCursor | null>(null);
  const generationRef = useRef(0);
  const refreshIdRef = useRef(0);
  const olderIdRef = useRef(0);
  const olderBusyRef = useRef(false);
  const refreshingRef = useRef(false);
  const refreshQueuedRef = useRef(false);
  const mountedRef = useRef(true);
  const pendingFocusRef = useRef<string | 'heading' | null>(null);
  const olderButtonRef = useRef<HTMLButtonElement>(null);
  const roundsHeadingRef = useRef<HTMLHeadingElement>(null);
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

  const applyList = (items: VideoSession[], more: boolean, cursor: FilmCursor | null) => {
    listRef.current = items;
    cursorRef.current = cursor;
    setVideos(items);
    setHasMore(more);
  };

  /* The first page. 'initial' is the load on arrival, 'return' a quiet read when the person comes back, 'manual' the
     "Check for new film" button. The list stays on screen while it runs. Reads run one at a time: a return that arrives
     while one is in flight is coalesced into a single read after it. */
  const readFirstPage = async (mode: 'initial' | 'return' | 'manual') => {
    if (refreshingRef.current) {
      refreshQueuedRef.current = true;
      return;
    }
    refreshingRef.current = true;
    setChecking(true);
    const id = ++refreshIdRef.current;
    const generation = generationRef.current;
    try {
      const res = await fetch(`${apiBase()}/api/pilot/video/list`, { credentials: 'include' });
      if (!res.ok) throw new Error('read failed');
      const page = readFilmPage(await res.json());
      if (!page) throw new Error('read failed');
      if (!mountedRef.current || id !== refreshIdRef.current || generation !== generationRef.current) return;
      const shown = listRef.current;
      const shownIds = new Set(shown.map((row) => row.video_session_id));
      const overlaps = page.items.some((row) => shownIds.has(row.video_session_id));
      if (shown.length === 0 || !overlaps) {
        // Nothing in common: the list is rebuilt from page 1 and anything still in flight for the old list is dropped.
        generationRef.current += 1;
        applyList(page.items, page.hasMore, page.cursor);
      } else {
        // The fresh page is authoritative for the range it covers; rows older than its last row stay as they are.
        const last = page.items[page.items.length - 1];
        const freshIds = new Set(page.items.map((row) => row.video_session_id));
        const kept = shown.filter((row) => !freshIds.has(row.video_session_id) && last && isOlderThan(row, last));
        if (kept.length === 0) applyList(page.items, page.hasMore, page.cursor);
        else {
          listRef.current = [...page.items, ...kept];
          setVideos(listRef.current);
        }
      }
      setListLoaded(true);
      setListError('');
    } catch {
      if (!mountedRef.current) return;
      if (mode === 'initial') {
        errorFromTapRef.current = false;
        setListError('Your film did not load. Try again in a minute.');
      } else if (mode === 'manual') setListError('Your film could not be checked just now.');
      else if (listRef.current.length === 0) setListError('Your film could not be checked just now.');
      // A failed quiet read with film on screen says nothing new: the list stays as it is.
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) setChecking(false);
      if (refreshQueuedRef.current) {
        refreshQueuedRef.current = false;
        if (mountedRef.current) void readFirstPage('return');
      }
    }
  };

  const showOlder = async () => {
    if (olderBusyRef.current || !cursorRef.current) return;
    olderBusyRef.current = true;
    setOlderLoading(true);
    setOlderError('');
    setOlderNote('');
    const id = ++olderIdRef.current;
    const generation = generationRef.current;
    const cursor = cursorRef.current;
    try {
      const query = new URLSearchParams({ before_at: cursor.before_at, before_id: cursor.before_id });
      const res = await fetch(`${apiBase()}/api/pilot/video/list?${query.toString()}`, { credentials: 'include' });
      if (!res.ok) throw new Error('read failed');
      const page = readFilmPage(await res.json());
      if (!page) throw new Error('read failed');
      if (!mountedRef.current || id !== olderIdRef.current || generation !== generationRef.current) return;
      const shownIds = new Set(listRef.current.map((row) => row.video_session_id));
      const added = page.items.filter((row) => !shownIds.has(row.video_session_id));
      pendingFocusRef.current = added[0]?.video_session_id ?? 'heading';
      applyList([...listRef.current, ...added], page.hasMore, page.cursor);
      setOlderNote(page.hasMore ? 'Older film added.' : 'That is all of your film.');
    } catch {
      if (mountedRef.current && id === olderIdRef.current && generation === generationRef.current) {
        setOlderError('Older film could not be read. Try again.');
      }
    } finally {
      // Released on every finish, failure or discard.
      olderBusyRef.current = false;
      if (mountedRef.current) setOlderLoading(false);
    }
  };

  /* When "Show older" disappears (the last page), focus stays in the list: on the first added row, or the list heading
     if none was added, never dropped to the page. */
  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    // The button is still there: focus stays on it (aria-disabled keeps it).
    if (olderButtonRef.current) return;
    const row =
      target === 'heading'
        ? null
        : Array.from(document.querySelectorAll<HTMLElement>('[data-film-row]')).find((element) => element.dataset.filmRow === target) ?? null;
    (row ?? roundsHeadingRef.current)?.focus({ preventScroll: true });
  }, [videos, hasMore]);

  useEffect(() => {
    mountedRef.current = true;
    void readFirstPage('initial');
    /* Film released while the page is open: it is read again when the person comes back to it (visible again, or restored
       from the back-forward cache). A page that stays visible gets no event, so there is also a button. */
    const onVisible = () => {
      if (document.visibilityState === 'visible') void readFirstPage('return');
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void readFirstPage('return');
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onPageShow);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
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

  /* The new look is this same markup in other clothes: a back room with a television, a reel and a yellow pad. */
  const rebuilt = useRoomLook('myFilm') === 'new';
  const wear = (old: string, dressed: string) => (rebuilt ? dressed : old);
  const headed = rebuilt ? undefined : { fontSize: 'var(--t-md)' };
  const picture = activeVideo ? (
    <video className={wear('mt-[var(--s4)] max-h-[480px] w-full rounded-[var(--r-md)] bg-[var(--hide-950)]', s.picture)} src={activeVideo.url} controls>
      <track kind="captions" />
    </video>
  ) : null;

  return (
    <RoleStandaloneView roleLabel="Athlete Workspace" routeLabel="/athlete/video-analysis" allowedRoles={['athlete']} showShellHeader={false} room="floor">
      {/* Athlete-facing floor surface: the ink ground and the floor room's
          brick wall come from the shell above (room="floor"), and the kiosk
          sizing on every control the athlete taps is Law 5. This box used to
          re-declare room--floor on top of the shell's, which painted the wall
          twice -- one screen, one room. */}
      <div className={wear('space-y-[var(--s5)]', s.room)}>
        <header className={wear('mat-leather--raised rounded-[var(--r-lg)] p-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">Film</p>
          <h1 className="t-command mt-[var(--s3)]" style={rebuilt ? undefined : { fontSize: 'var(--t-xl)' }}>My Film</h1>
          {/* The way back at the top, as My Progression and the Sparring Log
              have it (ATH-25); the link at the foot stays. */}
          <div className="mt-[var(--s3)]"><BackHome /></div>
          <p className="mt-[var(--s3)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
            Rounds your coach has put up for you to watch back.
          </p>
        </header>

        {activeVideo ? (
          <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.set)}>
            <div className="flex flex-wrap items-center justify-between gap-[var(--s3)]">
              <h2 ref={playerTitleRef} tabIndex={-1} className="t-command m-0" style={headed}>{activeVideo.title}</h2>
              <button onClick={closeVideo} className="btn btn--ghost min-h-[var(--tap)]">
                Close
              </button>
            </div>
            {rebuilt ? <div className={s.cabinet}>{picture}</div> : picture}
            {/* Read-only. What a coach wrote on this round, signed with the
                coach's name and dated (OD-2026-10-06-025 ruling 1). */}
            <section aria-labelledby="coach-notes-heading" className={wear('mt-[var(--s4)]', s.pad)} data-paper={rebuilt ? '' : undefined}>
              <h3 id="coach-notes-heading" className="t-label m-0">Coach notes</h3>
              {activeVideo.coachNotes.length === 0 ? (
                <p className="t-muted mt-[var(--s2)]">No coach notes on this round.</p>
              ) : (
                <ul className="mt-[var(--s2)] list-none space-y-[var(--s3)] p-0">
                  {activeVideo.coachNotes.map((note, index) => (
                    <li key={index} className={wear('mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]', s.note)}>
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
        {/* Switched off until a round is chosen: a drawing, with nothing to say or press, and only where there is room for it. */}
        {rebuilt && !activeVideo ? <div className={`${s.cabinet} ${s.dark}`} aria-hidden="true"><i className={s.glass} /></div> : null}

        <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', s.reel)}>
          <h2 ref={roundsHeadingRef} tabIndex={-1} className="t-command m-0" style={headed}>Your rounds</h2>
          {listError ? (
            <div className="alert alert--warning" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Failed</p>
                <p className="alert-msg">{listError}</p>
              </div>
            </div>
          ) : null}
          {videoError ? (
            <div className="alert alert--warning" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Failed</p>
                <p className="alert-msg">{videoError}</p>
              </div>
            </div>
          ) : null}
          {/* Always rendered, so a screen reader that only announces changes inside an existing live region speaks it. */}
          <p role="status" className="mt-[var(--s4)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
            {!listLoaded && !listError && videos.length === 0 ? 'Loading…' : ''}
          </p>
          {listLoaded && !listError && !videoError && videos.length === 0 ? (
            <p className="mt-[var(--s4)] text-[length:var(--t-md)] leading-relaxed text-[color:var(--bone-300)]">
              No film yet. It shows up here when your coach puts some up.
            </p>
          ) : videos.length === 0 ? null : (
            <div className="mt-[var(--s4)] space-y-[var(--s3)]">
              {videos.map((v) => (
                <div key={v.video_session_id} data-film-row={v.video_session_id} tabIndex={-1} className={wear('mat-leather--raised flex items-center justify-between gap-[var(--s4)] rounded-[var(--r-md)] p-[var(--s4)]', s.strip)}>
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
          {hasMore ? (
            <button
              ref={olderButtonRef}
              type="button"
              aria-disabled={olderLoading}
              onClick={() => { void showOlder(); }}
              className="btn btn--ghost mt-[var(--s4)] min-h-[var(--tap)]"
            >
              {olderLoading ? 'Loading…' : 'Show older'}
            </button>
          ) : null}
          {olderError ? (
            <p role="alert" className="mt-[var(--s3)] text-[length:var(--t-md)] text-[color:var(--bone-100)]">{olderError}</p>
          ) : null}
          <p role="status" className="mt-[var(--s3)] t-muted">{olderNote}</p>
          <button
            type="button"
            aria-disabled={checking}
            onClick={() => { void readFirstPage('manual'); }}
            className="btn btn--ghost mt-[var(--s3)] min-h-[var(--tap)]"
          >
            {checking ? 'Checking…' : 'Check for new film'}
          </button>
        </section>

        <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', `mat-leather ${s.sheet}`)}>
          <h2 className="t-command m-0" style={headed}>What SHADOW noticed</h2>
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

        <section className={wear('mat-leather rounded-[var(--r-lg)] p-[var(--s5)]', `mat-leather ${s.sheet}`)}>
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

        <div className={wear('flex flex-wrap gap-[var(--s4)]', s.foot)}>
          <Link href="/athlete/dashboard" className="btn btn--ghost min-h-[var(--tap)]">
            Back to your dashboard
          </Link>
        </div>
      </div>
    </RoleStandaloneView>
  );
}
