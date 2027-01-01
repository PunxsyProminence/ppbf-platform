'use client';

import { type RefObject, useEffect } from 'react';

/**
 * Tab, and Shift+Tab, never stop on a box that is behind the app's bar or below the window's edge.
 *
 * A room says how much space a control keeps from both edges with `scroll-margin-block`, and a browser keeps to it for a
 * button or a link. For a box to type in it brings the CARET into sight, or the day inside a date, and stops as soon as
 * that shows, so the box itself can end up under the bar. This asks once more, for the whole box. Only after Tab: a box
 * that was pressed is where the finger is, and must not move from under it.
 */
export function useTabInSight(room: RefObject<HTMLElement | null>, on: boolean): void {
  useEffect(() => {
    if (!on) return undefined;
    const look = (event: KeyboardEvent) => {
      const at = document.activeElement;
      if (event.key === 'Tab' && at && room.current?.contains(at)) at.scrollIntoView?.({ block: 'nearest' });
    };
    document.addEventListener('keyup', look);
    return () => document.removeEventListener('keyup', look);
  }, [room, on]);
}
