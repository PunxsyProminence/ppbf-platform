import { useCallback, useEffect, useRef } from 'react';

/**
 * A press that is answered out of sight, below the window's edge or under a bar, brings the answer into sight: only for
 * somebody who is still where they pressed. Anyone who has scrolled, touched, typed or pressed elsewhere since is left
 * alone, because a page that moves by itself puts another row's button under the finger. Call `pressed` as the press is
 * taken, and hang `answered` on what is said (as its ref) or hand it that element.
 */
export function useAnswerInSight() {
  const left = useRef(true);
  const from = useRef(0);
  useEffect(() => {
    const leave = () => { left.current = true; };
    const ways = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
    ways.forEach((way) => window.addEventListener(way, leave, { capture: true, passive: true }));
    return () => ways.forEach((way) => window.removeEventListener(way, leave, { capture: true }));
  }, []);
  const pressed = useCallback(() => { left.current = false; from.current = window.scrollY; }, []);
  const answered = useCallback((said: HTMLElement | null) => {
    if (!said || left.current || Math.abs(window.scrollY - from.current) > 4) return;
    left.current = true;
    said.scrollIntoView?.({ block: 'nearest' });
  }, []);
  return { pressed, answered };
}
