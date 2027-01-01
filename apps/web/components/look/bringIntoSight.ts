/** Room left between what is brought into sight and the bar. */
const ROOM = 12;

/**
 * Brings what the server answered into sight when it is not, clear of the app's bar and a phone's foot bar, by as little as
 * will do, and never when all of it is there already.
 *
 * Not scrollIntoView with a scroll margin: that moves a page to keep the margin, too, though the words were in plain sight.
 * On the coach's Portrait Review it brought the next child's Block, which asks nothing first, under a finger that pressed
 * twice (review of caed22e). Call it once the page has settled, not while something above is still going to leave.
 */
export function bringIntoSight(one: Element | null): void {
  const at = one?.getBoundingClientRect();
  if (!at || at.height === 0) return;
  const bar = document.querySelector<HTMLElement>('header[data-session-bar]');
  const stays = bar !== null && window.getComputedStyle(bar).position === 'sticky';
  const under = stays ? Math.max(0, bar.getBoundingClientRect().bottom) : 0;
  const foot = document.querySelector('.job-bar--phone')?.getBoundingClientRect();
  const over = foot && foot.height > 0 ? foot.top : window.innerHeight;
  if (at.top >= under && at.bottom <= over) return;
  // Moving up brings the bar back if it had slid away, so there it is counted whole.
  const up = at.top - (stays ? bar.offsetHeight : 0) - ROOM;
  window.scrollBy({ top: at.top < under ? up : Math.min(up, at.bottom - over + ROOM), behavior: 'instant' });
}
