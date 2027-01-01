import Link from 'next/link';
import type { RefObject } from 'react';

import s from './HonoursBoard.module.css';
import type { LoadState, WallBoard } from './WallOfNames';

/**
 * THE WALL OF NAMES IN THE NEW LOOK (issue #3131): a varnished honours board in a walnut frame, gilt lettering, a
 * dotted line from each name to its word. A drawing only: WallOfNames.tsx reads the wall, decides when the names come
 * down, and hands over what may be shown. Its words are the old drawing's, and its two rules hold: no number beside
 * a name, and no way to click through to a person.
 */
export default function HonoursBoard({ page, heldHeight, gymBrand, state, board, span }: {
  readonly page: RefObject<HTMLDivElement | null>;
  readonly heldHeight: number | null;
  readonly gymBrand: string | null;
  readonly state: LoadState;
  readonly board: WallBoard | null;
  readonly span: string | null;
}) {
  return (
    <main className="room room--floor min-h-screen">
      <div ref={page} className={s.hall} style={heldHeight ? { minHeight: heldHeight } : undefined}>
        <div className={s.frame}>
          <div className={s.board}>
            <header className={s.head}>
              {gymBrand ? <p className={s.gym}>{gymBrand}</p> : null}
              <h1>The Wall of Names</h1>
              <p>
                Everybody who has come through this gym. Nobody comes off it. If you trained here for one week in
                2019 and never came back, you are on this wall, and you stay on it.
              </p>
            </header>

            {state === 'loading' && <p className={s.quiet} role="status">Reading the wall...</p>}

            {state === 'failed' && (
              <div className={s.bare} role="alert">
                <p>The wall did not load</p>
                <p>
                  Nothing is lost — this is a read of records that are still there. Reload the page, or come back in a
                  minute.
                </p>
              </div>
            )}

            {state === 'ready' && board && (
              <>
                <dl className={s.tally}>
                  <div><dt>People on this wall</dt><dd>{board.total_people}</dd></div>
                  <div><dt>Training right now</dt><dd>{board.total_training}</dd></div>
                  <div><dt>Years covered</dt><dd>{span ?? 'Not recorded'}</dd></div>
                </dl>

                {/* Why a wall of initials is not broken software. */}
                <p className={s.note}>
                  {board.name_mode === 'consent'
                    ? 'Names appear in full only where a guardian signed a release naming a display surface. Everyone else is initials.'
                    : board.name_mode === 'off'
                      ? 'Names are switched off on this gym’s display settings, so the wall is a count and a span of years. The records behind it are unchanged.'
                      : 'Everyone shows as initials. Putting a young person’s full name on a shared screen needs a signed release naming that screen, and this gym has not collected one yet — so the wall shows what it is entitled to show.'}
                </p>

                {board.total_people === 0 ? (
                  <div className={s.bare}>
                    <p>Nobody is on the wall yet</p>
                    <p>The first name goes up when the first athlete is entered. After that it never comes down.</p>
                  </div>
                ) : board.years.map((group) => (
                  <section key={group.year ?? 'undated'} className={s.year}>
                    <h2>{group.year ?? 'Year not recorded'}</h2>
                    <ul className={s.names} role="list">
                      {group.entries.map((entry) => (
                        <li key={entry.key} className={entry.standing === 'training' ? s.now : undefined}>
                          <b>{entry.name}</b>
                          {/* The word says it; the brighter gilt only repeats it. */}
                          <span>{entry.standing === 'training' ? 'Training now' : 'Came through'}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}

                {board.truncated && (
                  <p className={s.quiet}>
                    This wall is longer than one page will hold. The oldest {board.total_people} are shown.
                  </p>
                )}

                <p className={s.foot}>
                  A person is filed under the year the gym first entered them into this platform. That is not always the
                  year they first walked in — plenty of people trained here long before any of this existed, and their
                  year is the year somebody typed their name.
                </p>
              </>
            )}
          </div>
        </div>

        <p className={s.back}><Link href="/dashboard" className="btn btn--ghost">Back</Link></p>
      </div>
    </main>
  );
}
