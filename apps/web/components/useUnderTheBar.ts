'use client';

import { useEffect, type RefObject } from 'react';

/**
 * For a room of the new look with something that stays in sight under the app's own bar. That bar is one row high or
 * three, so the room is told how high (`--bar`), and the page is told to stop what the keyboard moves to clear of the
 * bar and of one slip under it. It is said of the whole page and not of each field, because the day, month and year of
 * a date field are stops of the browser's own. Does nothing while `on` is false, which is the old look.
 */
export function useUnderTheBar(on: boolean, room: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const bar = document.querySelector('[data-session-bar]');
    if (!on || !bar) return undefined;
    const page = document.documentElement;
    const measure = () => {
      const high = bar.getBoundingClientRect().height;
      room.current?.style.setProperty('--bar', `${high}px`);
      page.style.scrollPaddingTop = `min(${high + 90}px, 45vh)`;
    };
    measure();
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    watch?.observe(bar);
    return () => {
      watch?.disconnect();
      page.style.scrollPaddingTop = '';
    };
  }, [on, room]);
}
