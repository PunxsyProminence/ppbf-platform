/**
 * @jest-environment jsdom
 */

/**
 * UI walk 2026-12-23, U-12: at the kiosk's .t-data size the fixed side columns
 * broke the date and pushed "not answered" to the panel edge. jsdom lays
 * nothing out, so the classes that let a row wrap whole are what is held.
 */

import '@testing-library/jest-dom';
import { render } from '@testing-library/react';

import SleepTrend from './SleepTrend';

test('a row wraps whole: neither the date nor the answer breaks, and the bar has its own line', () => {
  const { container } = render(
    <SleepTrend heading="Your sleep on recent days" items={[{ checked_in_on: '2026-12-23', sleep_hours: null }]} />,
  );
  const [date, bar, answer] = Array.from(container.querySelector('li')!.children);
  expect(container.querySelector('li')).toHaveClass('flex', 'flex-wrap');
  expect(container.querySelector('li')!.className).not.toContain('grid-cols');
  expect(date).toHaveClass('whitespace-nowrap');
  expect(answer).toHaveClass('whitespace-nowrap');
  expect(answer).toHaveTextContent('not answered');
  expect(bar).toHaveClass('basis-full', 'order-last');
  // Wider between rows than inside one, or a bar reads with the next date.
  expect(container.querySelector('ul')).toHaveClass('space-y-[var(--s3)]');
  expect(container.querySelector('li')).toHaveClass('gap-y-[var(--s1)]');
});
