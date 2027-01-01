'use client';

import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';

import s from './CoachHome.module.css';

/**
 * THE REST OF THE COACH'S HOME IN THE NEW LOOK, under the board: what needs you, the tab row, and drawers for
 * what the page also holds. CoachWorkspace draws every part itself and hands them over; nothing here reads,
 * writes or decides anything.
 *
 * NEEDS YOU IS NOT A DRAWER. It stands under the tab row on the home and on every tab, as its lists do in the old
 * look, and has nothing to shut.
 *
 * ONE ORDER FOR THE HOME AND EVERY TAB. The tab row, the needs-you lists and the notices keep their place in the
 * tree, so changing tab reads nothing again and the pressed tab keeps the focus.
 */

export interface CoachHomeFold {
  readonly name: string;
  readonly holds: string;
  readonly body: ReactNode;
  /** Standing open when it is first drawn: what is in it is what the coach is working on. */
  readonly open?: boolean;
}

function Fold({ name, holds, body, open = false }: CoachHomeFold) {
  return (
    <details className={s.fold} open={open}>
      <summary className={s.front}><b>{name}</b><small>{holds}</small><i aria-hidden="true">▾</i></summary>
      <div>{body}</div>
    </details>
  );
}

/** The app's bar stays at the top of the window, one row high or three: what is jumped to must stop under it. */
function clearOfTheBar(room: HTMLElement | null) {
  room?.style.setProperty('--bar', `${document.querySelector('[data-session-bar]')?.getBoundingClientRect().height ?? 0}px`);
}

/** A link to something on this page opens the drawer it is in, before the browser goes there. */
function openItsDrawer(event: MouseEvent<HTMLElement>) {
  const href = (event.target as Element).closest('a')?.getAttribute('href') ?? '';
  if (!href.startsWith('#')) return;
  clearOfTheBar(event.currentTarget);
  for (let one = document.getElementById(href.slice(1))?.closest('details'); one; one = one.parentElement?.closest('details')) one.open = true;
}

export interface CoachHomeRoomProps {
  /** The open tab. */
  readonly tab: string;
  /** The board on the home; the tab's name on any other. */
  readonly top: ReactNode;
  readonly needsYou: CoachHomeFold;
  readonly notices: ReactNode;
  readonly tabRow: ReactNode;
  /** The home's drawers; none on another tab, whose own page is `children`. */
  readonly folds: readonly CoachHomeFold[];
  readonly children: ReactNode;
  readonly foot: ReactNode;
}

export default function CoachHomeRoom({ tab, top, needsYou, notices, tabRow, folds, children, foot }: CoachHomeRoomProps) {
  /* The board above the tab row comes and goes with the tab, so the row is brought back under the coach's hand. */
  const row = useRef<HTMLDivElement | null>(null);
  const was = useRef(tab);
  useEffect(() => {
    const measure = () => clearOfTheBar(row.current?.parentElement ?? null);
    measure();
    // It grows a row when the name, the pager or the search arrive in it.
    const bar = document.querySelector('[data-session-bar]');
    if (!bar || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(bar);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    if (was.current === tab) return;
    was.current = tab;
    clearOfTheBar(row.current?.parentElement ?? null);
    row.current?.scrollIntoView?.({ block: 'start' });
  }, [tab]);

  return (
    <div className={s.home} onClickCapture={openItsDrawer}>
      {top}
      <div ref={row} className={s.row}>{tabRow}</div>
      <section className={s.fold} aria-label={needsYou.name}>
        <div className={s.front}><b>{needsYou.name}</b><small>{needsYou.holds}</small></div>
        <div>{needsYou.body}</div>
      </section>
      {notices}
      {folds.map((fold) => <Fold key={fold.name} {...fold} />)}
      {children}
      {foot}
    </div>
  );
}
