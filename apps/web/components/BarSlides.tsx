'use client';

import { useEffect } from 'react';

import { isGymTabletMarked, subscribeGymTabletMark } from '@/src/lib/gymTabletMark';

/** How far down a page is read before the bar goes, and how little back up brings it again. */
const DOWN = 24;
const UP = 6;
/** Room left under the bar, and how long after a control is reached the bar still makes way for it. */
const ROOM = 12;
const JUST_REACHED = 500;
/** Whether something is pinned to the screen, itself or by what it is in: scrolling the page never moves it out from under the bar. */
function pinned(one: Element | null): boolean {
  for (let at = one; at && at !== document.body; at = at.parentElement) if (/fixed|sticky/.test(window.getComputedStyle(at).position)) return true;
  return false;
}
/** What keeps the bar in sight, as app/house-look.css has it: a flag, a flag that could not be read, a sign-out that did not happen. */
const HELD = "a > .badge, [data-unread], [role='alert']";

/**
 * The bar gets out of the way while somebody reads down a page, and is back at
 * the first move up. It is two or three rows tall, because no control on it may
 * be small, and on a phone or a small laptop that was a quarter of the screen.
 *
 * It says so on the root element (`data-bar-away`, and the bar's height beside
 * it); app/house-look.css does the moving, and there the bar stays while a
 * safety flag hangs on it. Nothing is hidden from a keyboard or a screen reader:
 * a control reached with Tab brings the bar with it.
 *
 * And it never stands over what the keyboard is on: if it comes back over that, the
 * page moves the rest of the way, so the control is under it and not behind it.
 *
 * It never goes from a gym tablet, where a person must find Logout standing up
 * (`data-gym-tablet` on the root element, for the style sheet, which lets the bar
 * of any other low window go),
 * from under an open menu, or while it says that a sign-out did not happen.
 * Only in the new look. Draws nothing.
 */
export default function BarSlides() {
  useEffect(() => {
    const root = document.documentElement;
    const bar = document.querySelector<HTMLElement>('header[data-session-bar]');
    if (!bar || root.dataset.look !== 'new') return undefined;

    const show = () => root.removeAttribute('data-bar-away');
    // A day or time field reached going backwards has the keyboard on its own little calendar, and is then not :focus-visible itself.
    const byKeyboard = (one: Element | null) => one !== null && one !== document.body
      && one.matches(':focus-visible, input:is([type="date"], [type="time"], [type="datetime-local"], [type="month"], [type="week"])');

    let reached = -Infinity;
    /** Never for a wheel or a finger, which would pull the page out from under somebody: only just after the keyboard moved. */
    const makeWay = () => {
      const on = document.activeElement;
      if (performance.now() - reached > JUST_REACHED || !on || !byKeyboard(on) || bar.contains(on)) return;
      const gone = root.hasAttribute('data-bar-away') && bar.querySelector(HELD) === null;
      if (gone || window.getComputedStyle(bar).position !== 'sticky') return;
      const at = on.getBoundingClientRect();
      const under = bar.offsetHeight + ROOM;
      if (at.bottom <= 0 || at.top >= under || at.height >= window.innerHeight - under || pinned(on)) return;
      reached = -Infinity; // once for each move of the keyboard, however the page answers
      window.scrollBy(0, at.top - under);
    };
    const focused = () => {
      reached = performance.now();
      window.requestAnimationFrame(makeWay);
    };
    const inUse = () => isGymTabletMarked()
      || bar.querySelector(`[aria-expanded="true"], ${HELD}`) !== null
      || (bar.contains(document.activeElement) && byKeyboard(document.activeElement));

    let turn = window.scrollY; // where the page last changed direction
    let last = turn;
    let down = false;
    const moved = () => {
      // Held between the two ends: a phone lets a page be pulled past them, and springs it back.
      const now = Math.min(Math.max(0, window.scrollY), Math.max(0, root.scrollHeight - window.innerHeight));
      if (now === last) return;
      if (now > last !== down) { down = now > last; turn = last; }
      last = now;
      const tall = bar.offsetHeight;
      if (now <= tall || (!down && turn - now >= UP)) {
        show();
        makeWay();
      }
      else if (down && now - turn >= DOWN && !inUse()) {
        root.style.setProperty('--bar-tall', `${tall}px`);
        root.setAttribute('data-bar-away', '');
      }
    };

    const tablet = () => {
      // Marked while the bar was away: it comes back, and stays.
      if (root.toggleAttribute('data-gym-tablet', isGymTabletMarked())) show();
    };
    tablet();
    const unmark = subscribeGymTabletMark(tablet);
    window.addEventListener('scroll', moved, { passive: true });
    bar.addEventListener('focusin', show);
    document.addEventListener('focusin', focused);
    return () => {
      window.removeEventListener('scroll', moved);
      unmark();
      root.removeAttribute('data-gym-tablet');
      bar.removeEventListener('focusin', show);
      document.removeEventListener('focusin', focused);
      show();
      root.style.removeProperty('--bar-tall');
    };
  }, []);

  return null;
}
