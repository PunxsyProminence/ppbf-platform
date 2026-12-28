/** The edge of the app's own bar at the top (`y` near 0) or the foot of the screen, whatever its height for this role and phone. */
function barAt(y: number): DOMRect | null {
  let bar: Element | null = document.elementFromPoint?.(window.innerWidth / 2, y) ?? null;
  while (bar && !/sticky|fixed/.test(window.getComputedStyle(bar).position)) bar = bar.parentElement;
  const box = bar?.getBoundingClientRect() ?? null;
  // The room's wall is sticky too, and fills the screen: not a bar.
  return box && box.height < window.innerHeight * 0.9 ? box : null;
}

/**
 * Moves what the keyboard landed on clear of those bars. A browser counts a field
 * under a sticky header as on screen, and lets somebody type into it unseen.
 * Never for a mouse press, which would move the button out from under it.
 */
export function keepInSight(target: Element) {
  window.requestAnimationFrame(() => {
    if (document.activeElement !== target || !target.matches(':focus-visible')) return;
    const room = 12;
    const top = (barAt(2)?.bottom ?? 0) + room;
    const foot = (barAt(window.innerHeight - 2)?.top ?? window.innerHeight) - room;
    const at = target.getBoundingClientRect();
    const move = at.top < top ? at.top - top : Math.max(0, Math.min(at.bottom - foot, at.top - top));
    if (move) window.scrollBy(0, move);
  });
}
