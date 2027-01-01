'use client';

import { useEffect, useRef, type RefObject } from 'react';

/**
 * What a form answered stands at its head, and on the judges' table it sticks there under the bar, except while something
 * in that form has the keyboard: then it lies where it is and covers nothing (JudgesTable.module.css). So once, as it is
 * said, it is brought into sight. Only for somebody who is still there (`near` is on the screen): an answer that comes
 * late never pulls the page out from under a coach who went on to score somewhere else on it.
 */
export function useSaidInSight(on: boolean, message: unknown, near: 'section' | 'div' = 'section'): RefObject<HTMLParagraphElement | null> {
  const said = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    const word = said.current;
    if (!on || !message || !word) return;
    const onScreen = (one: Element | null) => {
      const at = one?.getBoundingClientRect();
      return at !== undefined && at.bottom > 0 && at.top < window.innerHeight;
    };
    const stuck = window.getComputedStyle(word).position === 'sticky' && onScreen(word);
    if (!stuck && onScreen(word.closest(near))) word.scrollIntoView?.({ block: 'nearest' });
  }, [on, message, near]);
  return said;
}
