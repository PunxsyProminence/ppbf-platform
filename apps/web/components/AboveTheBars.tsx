'use client';

import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * Draws a pop-up box over the app's own bars. A `.room` is its own layer
 * (isolation: isolate), so no z-index inside it rises above the header (z-50)
 * or the phone's foot bar (z-45). So the box goes beside the room, into the
 * layer those bars are in, as AthleteWorkspace does with its own.
 *
 * For a box that opens on a press: by then the room is on the page.
 */
export default function AboveTheBars({ children }: { children: ReactNode }) {
  const beside = typeof document === 'undefined' ? null : document.querySelector('.room')?.parentElement;
  return beside ? createPortal(children, beside) : <>{children}</>;
}
