'use client';

import Link from 'next/link';
import React, { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { apiBase } from '@/lib/apiBase';
import { useOrganizationProfile } from '@/components/OrganizationProfileProvider';
import { useRoomLook } from '@/components/look/roomLook';
import { sessionChanging, subscribeSessionChange } from '@/src/lib/sessionChanged';

import HonoursBoard from './HonoursBoard';

/**
 * THE WALL OF NAMES.
 *
 * Everyone who has come through this gym, in the year the gym first wrote them
 * down, and still up after they have gone. A current athlete scrolling past
 * nine years of people to find their own name is the entire point: it makes
 * them the newest part of something rather than the latest row in a table.
 *
 * WHAT IT IS NOT. It is not a roster, not a leaderboard, and not a directory.
 * There is no per-person number anywhere on it -- no session count, no years
 * served, no milestone tally -- because a shared board that puts 233 beside one
 * child and 3 beside another ranks children against each other, which this
 * platform forbids itself everywhere else (achievementPaths.ts, rule 2). There
 * is no contact detail, no photograph, and no way to click through to a person.
 *
 * NAMES. How much of a name goes up is decided server-side by the same consent
 * gate the gym's television uses (wallDisplay.ts), imported rather than
 * reimplemented. Today that resolves to initials for everybody, and the surface
 * says so in words rather than letting a room of initials read as a bug.
 */

type Standing = 'training' | 'came_through';

interface WallEntry {
  key: string;
  name: string;
  visibility: 'initials' | 'first_name' | 'full_name';
  standing: Standing;
}

interface WallYear {
  year: number | null;
  entries: WallEntry[];
}

export interface WallBoard {
  generated_at: string;
  name_mode: 'off' | 'initials' | 'consent';
  total_people: number;
  total_training: number;
  first_year: number | null;
  last_year: number | null;
  years: WallYear[];
  truncated: boolean;
}

export type LoadState = 'loading' | 'ready' | 'failed';

/**
 * Whether this window can be told of a session change at all: the same two
 * transports sessionChanged.ts listens on. Where it has neither,
 * sessionChanging() is true for good, which is not a change running, and
 * waiting for an end that cannot come would leave a member's wall empty.
 */
function canHearSessionChanges(): boolean {
  try {
    if (typeof BroadcastChannel === 'function') {
      new BroadcastChannel('ppbf-wall-of-names-probe').close();
      return true;
    }
  } catch {
    // Then storage, if there is any.
  }
  try {
    window.localStorage.getItem('ppbf-wall-of-names-probe');
    return true;
  } catch {
    return false;
  }
}

export default function WallOfNames() {
  const newLook = useRoomLook('wallNames') === 'new';
  const gym = useOrganizationProfile();
  const [board, setBoard] = useState<WallBoard | null>(null);
  const [state, setState] = useState<LoadState>('loading');

  // The height the wall had, held empty while it reads again, so that somebody
  // part way down nine years of names does not lose their place.
  const page = useRef<HTMLDivElement>(null);
  const [heldHeight, setHeldHeight] = useState<number | null>(null);

  // MEMBERS ONLY, and membership can end while the wall is open (F12-01). The
  // names come down when the session changes and when the person leaves or comes
  // back to the tab, and go up again only on the server's fresh answer.
  useEffect(() => {
    let request: AbortController | null = null;

    // Takes the names down and makes any answer still on its way worthless.
    const clear = () => {
      request?.abort();
      request = null;
      // A second clear measures the room already held, so it keeps it.
      setHeldHeight(page.current?.offsetHeight ?? null);
      setBoard(null);
      setState('loading');
    };

    const read = async () => {
      clear();
      // A tab nobody is looking at asks when it is next shown.
      if (document.visibilityState === 'hidden') return;
      const controller = new AbortController();
      request = controller;
      let next: WallBoard | null = null;
      try {
        const response = await fetch(`${apiBase()}/api/pilot/wall-of-names`, {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal,
        });
        const payload = (response.ok ? await response.json() : null) as { ok?: boolean; board?: WallBoard } | null;
        if (payload?.ok === true && payload.board) next = payload.board;
      } catch {
        // No answer: no names.
      }
      if (controller.signal.aborted) return;
      setHeldHeight(null);
      setBoard(next);
      setState(next ? 'ready' : 'failed');
    };

    // While a change is still running the old session may yet answer, so wait
    // for its end. If that never comes, the next return reads.
    const onSessionNotice = () => {
      if (sessionChanging()) clear();
      else void read();
    };
    const onReturn = () => void read();
    // Flushed: the browser may freeze the page the moment the handler returns,
    // and would show it again exactly as it was.
    const onLeave = () => flushSync(clear);
    const onVisibility = () => (document.visibilityState === 'hidden' ? onLeave() : onReturn());
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onReturn();
    };

    const unsubscribe = subscribeSessionChange(onSessionNotice);
    // Opened while a change is running (F12-02): as for a notice, wait for its
    // end or the next return. The wall starts out empty, so nothing to clear.
    if (!sessionChanging() || !canHearSessionChanges()) void read();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onReturn);
    window.addEventListener('pagehide', onLeave);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      request?.abort();
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  const span = board && board.first_year !== null && board.last_year !== null
    ? board.first_year === board.last_year
      ? String(board.first_year)
      : `${board.first_year}–${board.last_year}`
    : null;

  // The new look: the same wall as a walnut honours board. What is up, and when it comes down, is decided above.
  if (newLook) return <HonoursBoard page={page} heldHeight={heldHeight} gymBrand={gym?.brand ?? null} state={state} board={board} span={span} />;

  return (
    <main className="wall-names room room--floor min-h-screen">
      <div
        ref={page}
        className="mx-auto w-full max-w-6xl px-[var(--s5)] py-[var(--s7)]"
        style={heldHeight ? { minHeight: heldHeight } : undefined}
      >
        <header className="wall-names-head">
          {gym ? <p className="wall-names-eyebrow">{gym.brand}</p> : null}
          <h1 className="wall-names-title">The Wall of Names</h1>
          <p className="wall-names-blurb">
            Everybody who has come through this gym. Nobody comes off it. If you trained here for one week in
            2019 and never came back, you are on this wall, and you stay on it.
          </p>
        </header>

        {state === 'loading' && (
          <p className="wall-names-quiet" role="status">
            Reading the wall...
          </p>
        )}

        {state === 'failed' && (
          <div className="wall-names-empty" role="alert">
            <p className="wall-names-empty-title">The wall did not load</p>
            <p className="wall-names-quiet">
              Nothing is lost — this is a read of records that are still there. Reload the page, or come back in a
              minute.
            </p>
          </div>
        )}

        {state === 'ready' && board && (
          <>
            <dl className="wall-names-tally">
              <div>
                <dt>People on this wall</dt>
                <dd>{board.total_people}</dd>
              </div>
              <div>
                <dt>Training right now</dt>
                <dd>{board.total_training}</dd>
              </div>
              <div>
                <dt>Years covered</dt>
                <dd>{span ?? 'Not recorded'}</dd>
              </div>
            </dl>

            {/* The one honest sentence this surface cannot do without. A wall of
                initials with no explanation reads as broken software; the same
                wall with this line under it reads as a gym that did not publish
                children's names without being asked. */}
            <p className="wall-names-note">
              {board.name_mode === 'consent'
                ? 'Names appear in full only where a guardian signed a release naming a display surface. Everyone else is initials.'
                : board.name_mode === 'off'
                  ? 'Names are switched off on this gym’s display settings, so the wall is a count and a span of years. The records behind it are unchanged.'
                  : 'Everyone shows as initials. Putting a young person’s full name on a shared screen needs a signed release naming that screen, and this gym has not collected one yet — so the wall shows what it is entitled to show.'}
            </p>

            {board.total_people === 0 ? (
              /* Day one. A gym with no records yet is not a broken page, and
                 this is written to be true on the day the wall is hung. */
              <div className="wall-names-empty">
                <p className="wall-names-empty-title">Nobody is on the wall yet</p>
                <p className="wall-names-quiet">
                  The first name goes up when the first athlete is entered. After that it never comes down.
                </p>
              </div>
            ) : (
              <div className="wall-names-years">
                {board.years.map((group) => (
                  <section key={group.year ?? 'undated'} className="wall-names-year">
                    <h2 className="wall-names-year-plate">{group.year ?? 'Year not recorded'}</h2>
                    <ul className="wall-names-list">
                      {group.entries.map((entry) => (
                        <li key={entry.key} className="wall-names-item" data-standing={entry.standing}>
                          <span className="wall-names-name">{entry.name}</span>
                          {/* Law 3: never colour alone. The word is the signal
                              and the tint is decoration on top of it. */}
                          <span className="wall-names-standing">
                            {entry.standing === 'training' ? 'Training now' : 'Came through'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}

            {board.truncated && (
              <p className="wall-names-quiet">
                This wall is longer than one page will hold. The oldest {board.total_people} are shown.
              </p>
            )}

            {/* What the year actually means. Said out loud rather than left for
                somebody to infer, because the platform genuinely does not know
                the day anybody first walked in. */}
            <p className="wall-names-footnote">
              A person is filed under the year the gym first entered them into this platform. That is not always the
              year they first walked in — plenty of people trained here long before any of this existed, and their
              year is the year somebody typed their name.
            </p>
          </>
        )}

        <p className="wall-names-back">
          <Link href="/dashboard" className="btn btn--ghost">
            Back
          </Link>
        </p>
      </div>
    </main>
  );
}
