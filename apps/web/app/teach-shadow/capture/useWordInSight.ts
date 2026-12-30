'use client';

import { useEffect, useRef } from 'react';

/**
 * For what the camera page says went wrong: hang the ref on it, and it is brought into sight as it is said, for somebody
 * who is still where they pressed. Not for somebody who has scrolled, touched or typed since, who may have a thumb over
 * another button by then; and not when it is in sight already.
 */
export function useWordInSight<Part extends HTMLElement>(says: string | false) {
  const part = useRef<Part>(null);
  const moved = useRef(true);
  useEffect(() => {
    const went = () => { moved.current = true; };
    const pressed = () => { moved.current = false; };
    const goes = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
    for (const one of goes) window.addEventListener(one, went, { capture: true, passive: true });
    window.addEventListener('click', pressed, { capture: true });
    return () => {
      for (const one of goes) window.removeEventListener(one, went, { capture: true });
      window.removeEventListener('click', pressed, { capture: true });
    };
  }, []);
  useEffect(() => {
    const one = part.current;
    if (!says || !one || moved.current) return;
    const at = one.getBoundingClientRect();
    const bar = document.querySelector('header[data-session-bar]')?.getBoundingClientRect().bottom ?? 0;
    if (at.top < Math.max(0, bar) || at.bottom > window.innerHeight) one.scrollIntoView?.({ block: 'nearest' });
  }, [says]);
  return part;
}
