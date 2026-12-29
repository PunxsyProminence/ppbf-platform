import type { KeyboardEvent } from 'react';

/**
 * Tab has just stopped on a field: bring it clear of the app's bars. A browser keeps the room's scroll-margin for a
 * link, a button or a one-line field by itself, but scrolls to the inside of a box of several lines or of a date and
 * forgets it. Only Tab does this, so a press of the finger or the mouse never moves the page; and nothing is said of the
 * whole page (scroll-padding), because a browser takes that off what Page Down scrolls.
 */
export function clearOfTheBars(event: KeyboardEvent<HTMLElement>): void {
  const field = event.target as HTMLElement;
  if (event.key === 'Tab' && field.matches('textarea, input[type="date"]')) field.scrollIntoView?.({ block: 'nearest' });
}
