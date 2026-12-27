'use client';

import { type ReactNode, type Ref, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { humanizeContactLevel, LIFECYCLE_LABELS } from '@/src/lib/drillPresentation';
import type { DrillLibraryRow, ReferenceLifecycle } from '@/src/server/pilot/drillLibraryV3';

import styles from './DrillCabinet.module.css';

/**
 * THE DRILL CABINET: the new look of the Drill Library (Jason, 2026-12-27).
 *
 * A card catalog. Every category in the library is a drawer with its count on
 * it; pulling a drawer lays its cards out, and pulling a card opens the drill
 * where the cards were. The old page draws every drill in the library at once;
 * this draws the drawer somebody pulled.
 *
 * LOOK ONLY. It reads nothing and writes nothing. The page owns every read,
 * action, refusal and focus move, and passes in what it already renders: the
 * opened drill with its actions, the notices, the gym's own drills and the Add
 * a drill form are the same elements the old look shows. A drawer is the old
 * Category filter, under the same state.
 */
export interface DrillCabinetProps {
  /** Every reference drill the server sent; empty while loading, after a failed read, or when there are none. */
  drills: DrillLibraryRow[];
  lifecycle: Record<string, ReferenceLifecycle>;
  search: string;
  onSearch: (value: string) => void;
  /** The open drawer's category, or '' when every drawer is shut. */
  drawer: string;
  onDrawer: (category: string) => void;
  /** Whether a drill passes the search and the filters; `anyDrawer` leaves the open drawer out of it. */
  matches: (drill: DrillLibraryRow, anyDrawer: boolean) => boolean;
  /** How many of the filters other than Category are set. */
  filtersOn: number;
  onClear: () => void;
  /** The filters other than Category, as the page draws them. */
  filterFields: ReactNode;
  /** The opened drill's id, or ''. */
  openId: string;
  /** An action or an edit is running, or something typed would be lost: the cabinet is shut and no other drill may be opened. */
  shut: boolean;
  onOpen: (drillId: string) => void;
  /** Where the page scrolls to when a drill opens. */
  tableRef: Ref<HTMLElement>;
  /** Notices, refusals, and the loading, failed and empty states of the library; null while the opened card carries them (CardNews). */
  news: ReactNode;
  opened: ReactNode;
  gymDrills: ReactNode;
  addADrill: ReactNode;
  whatToScore: ReactNode;
  backHome: ReactNode;
}

/** Cards laid out at a time. The biggest drawer holds well over a hundred. */
const A_HANDFUL = 24;

/* The drawers in the order a class runs, then whatever else this gym files. */
const CLASS_ORDER = [
  'warmup', 'mobility', 'footwork', 'technical', 'defense', 'head_movement', 'punch_integration', 'shadow', 'bagwork',
  'padwork', 'partner', 'tactical', 'sparring', 'conditioning', 'strength', 'power', 'exercise', 'cooldown', 'film', 'craft', 'rest',
];
const DRAWER_NAMES: Record<string, string> = {
  warmup: 'Warm-up', cooldown: 'Cool down', padwork: 'Pad work', bagwork: 'Bag work', shadow: 'Shadow boxing',
};

/** "head_movement" -> "Head movement". A category this list never met still reads as words. */
export function drawerName(category: string): string {
  const words = DRAWER_NAMES[category] ?? category.replace(/_/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Not filed';
}

export function drawersInOrder(categories: Iterable<string>): string[] {
  const place = (category: string) => (CLASS_ORDER.includes(category) ? CLASS_ORDER.indexOf(category) : CLASS_ORDER.length);
  return [...new Set(categories)].sort((a, b) => place(a) - place(b) || drawerName(a).localeCompare(drawerName(b)));
}

/** The edge of the app's own bar at the top (`y` near 0) or the foot of the screen, whatever its height for this role and phone. */
function barAt(y: number): DOMRect | null {
  let bar: Element | null = document.elementFromPoint?.(window.innerWidth / 2, y) ?? null;
  while (bar && !/sticky|fixed/.test(window.getComputedStyle(bar).position)) bar = bar.parentElement;
  const box = bar?.getBoundingClientRect() ?? null;
  // The room's wall is sticky too, and fills the screen: not a bar.
  return box && box.height < window.innerHeight * 0.9 ? box : null;
}

/**
 * Moves what the keyboard landed on clear of those bars. A browser counts a field
 * under a sticky header as on screen, and lets somebody type into it unseen.
 * Never for a mouse press, which would move the button out from under it.
 */
function keepInSight(target: Element) {
  window.requestAnimationFrame(() => {
    if (document.activeElement !== target || !target.matches(':focus-visible')) return;
    const room = 12;
    const top = (barAt(2)?.bottom ?? 0) + room;
    const foot = (barAt(window.innerHeight - 2)?.top ?? window.innerHeight) - room;
    const at = target.getBoundingClientRect();
    const move = at.top < top ? at.top - top : Math.max(0, Math.min(at.bottom - foot, at.top - top));
    if (move) window.scrollBy(0, move);
  });
}

const cards = (count: number) => `${count} ${count === 1 ? 'card' : 'cards'}`;

export default function DrillCabinet({
  drills, lifecycle, search, onSearch, drawer, onDrawer, matches, filtersOn, onClear, filterFields, openId, shut, onOpen,
  tableRef, news, opened, gymDrills, addADrill, whatToScore, backHome,
}: DrillCabinetProps) {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const [pulled, setPulled] = useState(0);
  // A drawer was pulled: on a phone its cards land below the cabinet, so the reader is taken to them.
  useEffect(() => {
    if (pulled) headingRef.current?.focus();
  }, [pulled]);

  const inDrawer = new Map<string, number>();
  for (const drill of drills) {
    if (matches(drill, true)) inDrawer.set(drill.category, (inDrawer.get(drill.category) ?? 0) + 1);
  }
  const narrowed = search.trim() !== '' || filtersOn > 0;
  const laying = drawer !== '' || narrowed;
  const laidOut = laying
    ? drills.filter((drill) => matches(drill, false)).sort((a, b) => a.name.localeCompare(b.name))
    : [];
  const table = drawer ? drawerName(drawer) : 'Every drawer';

  return (
    <main className={styles.room} data-look="new">
      <div className={styles.wall} aria-hidden="true" />
      <div className={styles.inside}>
        <header className={styles.top}>
          <div>
            {/* The page's own name for this heading: where Back puts focus when the library could not be read. */}
            <h1 id="reference-library-heading" tabIndex={-1}>Drill cabinet</h1>
            <p>Pull a drawer to lay its cards out, or type a drill&apos;s name.</p>
          </div>
          {backHome}
        </header>

        <div className={styles.bench} data-open={openId ? '' : undefined}>
          {drills.length > 0 && (
            <fieldset className={styles.cabinet} aria-label="The cabinet" disabled={shut}>
              <label htmlFor="reference-search" className={styles.find}>Find a drill by name</label>
              <input
                id="reference-search"
                type="search"
                autoComplete="off"
                value={search}
                onChange={(event) => onSearch(event.target.value)}
                className={styles.box}
              />
              <details className={styles.narrow}>
                <summary>Narrow it down{filtersOn > 0 && ` (${filtersOn} on)`}</summary>
                <div className={styles.fields}>{filterFields}</div>
              </details>
              <div className={styles.drawers} role="group" aria-label="Drawers">
                {drawersInOrder(drills.map((drill) => drill.category)).map((category) => {
                  const count = inDrawer.get(category) ?? 0;
                  return (
                    <button
                      key={category}
                      type="button"
                      className={styles.drawer}
                      aria-pressed={drawer === category}
                      onClick={() => {
                        // With a card open, its own drawer lays the cards back out; otherwise it shuts.
                        const pulling = drawer !== category || openId !== '';
                        onDrawer(pulling ? category : '');
                        if (pulling) setPulled((times) => times + 1);
                      }}
                    >
                      <span className={styles.plate}>
                        <b>{drawer === category && <span aria-hidden="true">✓ </span>}{drawerName(category)}</b>
                        <span>{cards(count)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}

          <div className={styles.right}>
            <section ref={tableRef} className={styles.table} aria-label="On the table" onFocus={(event) => keepInSight(event.target)}>
              <div className={styles.news}>{news}</div>
              {openId && (
                <p className={styles.note}>
                  Promoting a drill adopts this exact version: coaches can assign it, and athletes can read it in Learn. It does
                  not assign it to anybody.
                </p>
              )}
              {opened}
              {/* Always here, so a screen reader hears the count change. No count when there is no library to count. */}
              <p role="status" className="sr-only">{laying && !openId && drills.length > 0 ? `${table}: ${cards(laidOut.length)} of ${drills.length}` : ''}</p>
              {drills.length > 0 && (
                <div hidden={Boolean(openId)}>
                  {!laying ? (
                    <div className={styles.blank}>
                      <h2>Nothing on the table</h2>
                      <p>Open a card to read all of it.</p>
                    </div>
                  ) : (
                    <>
                      <div className={styles.label}>
                        <h2 ref={headingRef} tabIndex={-1}>{table}</h2>
                        <p>{cards(laidOut.length)} of {drills.length}</p>
                        <button type="button" className={styles.plain} onClick={onClear}>
                          {drawer && !narrowed ? 'Shut the drawer' : 'Clear it all'}
                        </button>
                      </div>
                      {laidOut.length === 0 && <p className={styles.none}>No card in here matches that.</p>}
                      <Handful
                        key={`${drawer}|${search}`}
                        drills={laidOut}
                        lifecycle={lifecycle}
                        showDrawer={drawer === ''}
                        shut={shut}
                        onOpen={onOpen}
                      />
                    </>
                  )}
                </div>
              )}
            </section>
            {/* Above the gym's drills, whose empty state says "add one above". */}
            <details className={styles.fold}>
              <summary>Write a new card</summary>
              {addADrill}
            </details>
            <div className={styles.below}>{gymDrills}</div>
            <div className={styles.below}>{whatToScore}</div>
            {/* A link, not a switch: the page loads again in the old look, like leaving it any other way. */}
            <a className={styles.plain} href="?look=old">Use the old page</a>
          </div>
        </div>
      </div>
    </main>
  );
}

/**
 * What the last action came to, on the opened card, right under the buttons.
 * Above the card, a phone had a refusal a screen away from the button that was
 * pressed, which then looked like a button that does nothing.
 */
export function CardNews({ told, children }: { /** The notice or refusal in words, or ''. */ told: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!told) return undefined;
    // The page puts focus back on the button on the next frame and keepInSight moves
    // on the one after, so this goes third: where both do not fit, the words win.
    let frames = 3;
    let frame = 0;
    const next = () => {
      if (frames === 0) ref.current?.scrollIntoView?.({ block: 'nearest' });
      else {
        frames -= 1;
        frame = window.requestAnimationFrame(next);
      }
    };
    next();
    return () => window.cancelAnimationFrame(frame);
  }, [told]);
  return <div ref={ref} className={styles.cardNews}>{children}</div>;
}

function Handful({ drills, lifecycle, showDrawer, shut, onOpen }: Pick<DrillCabinetProps, 'drills' | 'lifecycle' | 'shut' | 'onOpen'> & {
  showDrawer: boolean;
}) {
  const [count, setCount] = useState(A_HANDFUL);
  const left = drills.length - count;
  function layOutMore() {
    const next = drills[count];
    flushSync(() => setCount(count + A_HANDFUL));
    // The last press takes this button away; focus goes to the first new card, not the page body.
    document.getElementById(`view-reference-${next.drill_id}`)?.focus();
  }
  return (
    <>
      <ul className={styles.stack}>
        {drills.slice(0, count).map((drill) => {
          const id = `view-reference-${drill.drill_id}`;
          const state = lifecycle[drill.drill_id]?.state;
          return (
            <li key={drill.drill_id}>
              <button
                type="button"
                id={id}
                className={styles.card}
                aria-labelledby={`${id}-name`}
                aria-describedby={`${id}-facts`}
                disabled={shut}
                onClick={() => onOpen(drill.drill_id)}
              >
                <b id={`${id}-name`}>{drill.name}</b>
                <span className={styles.purpose}>{drill.purpose}</span>
                <span id={`${id}-facts`} className={styles.facts}>
                  {showDrawer && <span>{drawerName(drill.category)}</span>}
                  <span>{drill.difficulty}</span>
                  <span>{drill.contact_level ? humanizeContactLevel(drill.contact_level) : 'Contact not stated'}</span>
                  {drill.requires_coach_authorization && <span><span aria-hidden="true">▲ </span>Coach authorization required</span>}
                  {state && state !== 'available' && <span className={styles.standing}>{LIFECYCLE_LABELS[state]}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {left > 0 && (
        <button type="button" className={styles.more} onClick={layOutMore}>
          Lay out more ({left} left)
        </button>
      )}
    </>
  );
}
