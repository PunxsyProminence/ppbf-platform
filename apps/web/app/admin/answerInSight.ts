import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

/** How far a row may stir on the screen, in pixels, and still be where it was. */
const STIR = 8;
interface Press { readonly about: string; readonly row: Element | null; top: number; scrolled: number; readonly moves: number }

const topOf = (row: Element | null) => (row ?? document.body).getBoundingClientRect().top;
/** How far the window, and every list the row slides in, has been scrolled. */
function scrolledOf(row: Element | null): number {
  let sum = window.scrollY;
  for (let at = row?.parentElement; at && at !== document.body; at = at.parentElement) sum += at.scrollTop;
  return sum;
}
/** Whether all of it can be seen: not past the window's edge, and not under a bar. */
function inSight(said: Element): boolean {
  if (typeof document.elementFromPoint !== 'function') return false;
  const { left, top, bottom } = said.getBoundingClientRect();
  return [top + 3, bottom - 3].every((y) => said.contains(document.elementFromPoint(left + 20, y)));
}

/**
 * What a press is answered with is brought into sight, for the press it is about and for nobody else: only the LAST
 * thing pressed, and only for somebody who is still where they pressed it (nothing else touched, typed in or reached
 * since, and the row still in its place on the screen). Otherwise a page that moves by itself puts another row's button
 * under a finger that is already coming down.
 *
 * For the same reason the row that was pressed is held where it is on the screen while the page changes round it: what
 * comes or goes above it moves the page along with it. Some browsers do that by themselves; an iPhone does not.
 *
 * `pressed(about)` as the press is taken; `answered` as the ref of what is said, which carries `data-about={about}`. A
 * row says `data-row` or `data-row-key`.
 */
export function useAnswerInSight() {
  const moves = useRef(0);
  const clicked = useRef<Element | null>(null);
  const last = useRef<Press | null>(null);
  /** Somebody writes in the row they pressed: it is held still for them, and they are not taken from their words. */
  const writes = useRef(false);

  useEffect(() => {
    const here = (event: Event) => event.target instanceof Node && (last.current?.row?.contains(event.target) ?? false);
    // Before the page answers it. A form sent with Enter clicks its button, too.
    // Somebody at work in the row they pressed is still with it, wherever they have brought it on the screen.
    const stays = () => {
      const at = last.current;
      if (!at) return;
      at.top = topOf(at.row);
      at.scrolled = scrolledOf(at.row);
    };
    const elsewhere = (event: Event) => {
      if (here(event)) stays();
      else moves.current += 1;
    };
    const click = (event: Event) => {
      elsewhere(event);
      clicked.current = event.target instanceof Element ? event.target.closest('button') : null;
    };
    const type = (event: KeyboardEvent) => {
      const again = (event.key === 'Enter' || event.key === ' ') && event.target instanceof HTMLButtonElement;
      if (again || ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
      clicked.current = null;
      if (here(event)) {
        writes.current = true;
        stays();
      } else moves.current += 1;
    };
    document.addEventListener('click', click, true);
    document.addEventListener('pointerdown', elsewhere, true);
    document.addEventListener('focusin', elsewhere, true);
    document.addEventListener('keydown', type, true);
    return () => {
      document.removeEventListener('click', click, true);
      document.removeEventListener('pointerdown', elsewhere, true);
      document.removeEventListener('focusin', elsewhere, true);
      document.removeEventListener('keydown', type, true);
    };
  }, []);

  /** The press, if whoever made it is still there; its row is put back where it was first, if only the page moved it. */
  const stillThere = useCallback((): Press | null => {
    const at = last.current;
    if (!at || at.moves !== moves.current || (at.row && !at.row.isConnected)) return null;
    const drift = topOf(at.row) - at.top;
    if (Math.abs(drift) <= 1) return at;
    // Scrolled since: by somebody, who has gone on, or by the browser as it kept the row in its place.
    if (Math.abs(scrolledOf(at.row) - at.scrolled) > 1) return Math.abs(drift) <= STIR ? at : null;
    if (at.row) window.scrollBy({ top: drift, behavior: 'instant' });
    at.top = topOf(at.row);
    at.scrolled = scrolledOf(at.row);
    return at;
  }, []);
  useLayoutEffect(() => { stillThere(); });

  const pressed = useCallback((about: string) => {
    const row = clicked.current?.closest('[data-row], [data-row-key]') ?? clicked.current;
    writes.current = false;
    last.current = { about, row, top: topOf(row), scrolled: scrolledOf(row), moves: moves.current };
  }, []);
  const answered = useCallback((said: HTMLElement | null) => {
    if (!said || said.dataset.about !== last.current?.about) return;
    const at = stillThere();
    if (!at || writes.current || inSight(said)) return;
    said.scrollIntoView?.({ block: 'nearest' });
    at.top = topOf(at.row);
    at.scrolled = scrolledOf(at.row);
  }, [stillThere]);
  return { pressed, answered };
}
