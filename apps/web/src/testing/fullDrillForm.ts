import { fireEvent, screen } from '@testing-library/react';

import { DRILL_WORDS } from '@/components/drills/DrillDetail';

/**
 * The open drill in its full form, as a coach reaches it: presses "Full details
 * and review" when the short card is showing, and returns the article that
 * replaced it. Already in full, it presses nothing.
 */
export function fullForm(article: HTMLElement): HTMLElement {
  const headingId = article.getAttribute('aria-labelledby') as string;
  const shown = () => document.getElementById(headingId)?.closest('article') as HTMLElement;
  const name = shown().querySelector('h2')?.textContent ?? '';
  const press = screen.queryByRole('button', { name: `${DRILL_WORDS.full}: ${name}` });
  if (press && shown().contains(press)) fireEvent.click(press);
  return shown();
}
