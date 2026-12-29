'use client';

import { useEffect } from 'react';

import { isGymTabletMarked } from '@/src/lib/gymTabletMark';

/** How far down a page is read before the bar goes, and how little back up brings it again. */
const DOWN = 24;
const UP = 6;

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
 * It never goes from a gym tablet, where a person must find Logout standing up,
 * from under an open menu, or while it says that a sign-out did not happen.
 * Only in the new look. Draws nothing.
 */
export default function BarSlides() {
  useEffect(() => {
    const root = document.documentElement;
    const bar = document.querySelector<HTMLElement>('header[data-session-bar]');
    if (!bar || root.dataset.look !== 'new') return undefined;

    const show = () => root.removeAttribute('data-bar-away');
    const inUse = () => isGymTabletMarked()
      || bar.querySelector('[aria-expanded="true"], [role="alert"]') !== null
      || (bar.contains(document.activeElement) && document.activeElement?.matches(':focus-visible') === true);

    let turn = window.scrollY; // where the page last changed direction
    let last = turn;
    let down = false;
    const moved = () => {
      const now = Math.max(0, window.scrollY);
      if (now === last) return;
      if (now > last !== down) { down = now > last; turn = last; }
      last = now;
      const tall = bar.offsetHeight;
      if (now <= tall || (!down && turn - now >= UP)) show();
      else if (down && now - turn >= DOWN && !inUse()) {
        root.style.setProperty('--bar-tall', `${tall}px`);
        root.setAttribute('data-bar-away', '');
      }
    };

    window.addEventListener('scroll', moved, { passive: true });
    bar.addEventListener('focusin', show);
    return () => {
      window.removeEventListener('scroll', moved);
      bar.removeEventListener('focusin', show);
      show();
      root.style.removeProperty('--bar-tall');
    };
  }, []);

  return null;
}
