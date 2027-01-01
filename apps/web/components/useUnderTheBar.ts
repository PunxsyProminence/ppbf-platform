'use client';

import { useEffect } from 'react';

/**
 * For a room of the new look with something that stays in sight under the app's own bar. That bar is one row high or
 * three, so the room is told how much of the screen it keeps (`--bar`; nothing, where the bar scrolls away with the page
 * as on a phone on its side), and its sheet measures from there: what sticks under the bar, and where the keyboard stops.
 *
 * It takes the room itself, out of a state that its `ref` sets, and not a ref: the room stands behind a gate that asks
 * the server first, so it comes on the page after this has run. Null, which is the old look too, does nothing.
 */
export function useUnderTheBar(room: HTMLElement | null): void {
  useEffect(() => {
    const bar = document.querySelector('[data-session-bar]');
    if (!room || !bar) return undefined;
    const measure = () => room.style.setProperty('--bar', window.getComputedStyle(bar).position === 'relative' ? '0px' : `${bar.getBoundingClientRect().height}px`);
    measure();
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    watch?.observe(bar);
    // A safety flag that comes to hang on it holds it in sight, and need not make it any taller.
    const flagged = new MutationObserver(measure);
    flagged.observe(bar, { childList: true, subtree: true });
    // Nor does the mark of a gym tablet, which holds it in a low window (BarSlides, house-look.css).
    flagged.observe(document.documentElement, { attributes: true, attributeFilter: ['data-gym-tablet'] });
    return () => { watch?.disconnect(); flagged.disconnect(); };
  }, [room]);
}
