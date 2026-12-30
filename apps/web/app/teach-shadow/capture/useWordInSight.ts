'use client';

import { useCallback, useEffect, useRef } from 'react';

/** As tall as the bar fixed to a phone's foot, and a little over: what lies behind it is not in sight. */
const FOOT = 72;

/** Brings a part of the page into sight if it is not: whole, under the app's bar and over the one at a phone's foot. */
export function bringIntoSight(one: Element | null) {
  if (!one) return;
  const at = one.getBoundingClientRect();
  const bar = document.querySelector('header[data-session-bar]')?.getBoundingClientRect().bottom ?? 0;
  if (at.top < Math.max(0, bar) || at.bottom > window.innerHeight - FOOT) one.scrollIntoView?.({ block: 'nearest' });
}

/**
 * Whether somebody is still where they pressed: they have not scrolled, touched or typed since, and so do not have a
 * thumb over another button by now. The page moves by itself for nobody else, and not for somebody who pressed nothing.
 */
export function useStayed() {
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
  return useCallback(() => !moved.current, []);
}

/** For a part that can come to be off the screen: hang the ref on it, and it is brought into sight when `says` comes on or changes. */
export function useInSight<Part extends HTMLElement>(says: string | boolean, stayed: () => boolean) {
  const part = useRef<Part>(null);
  useEffect(() => {
    if (says && stayed()) bringIntoSight(part.current);
  }, [says, stayed]);
  return part;
}
