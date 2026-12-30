/**
 * @jest-environment jsdom
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { render, screen } from '@testing-library/react';

import AboveTheBars from '@/components/AboveTheBars';

// jsdom computes no layers, so this pins what makes the z-index count: the box stands beside the room, in the layer the bars are in.
test('a pop-up box opened in a room stands beside the room, not inside it', () => {
  const page = (open: boolean) => (
    <div data-testid="layer"><header /><main className="room room--clinic">Words{open ? <AboveTheBars><div role="dialog">Why?</div></AboveTheBars> : null}</main></div>
  );
  const { rerender, unmount } = render(page(false));
  rerender(page(true));
  const box = screen.getByRole('dialog');
  expect(box.closest('.room')).toBeNull();
  expect(box.parentElement).toBe(screen.getByTestId('layer'));
  rerender(page(false));
  expect(screen.queryByRole('dialog')).toBeNull();
  unmount();
});

test('with no room on the page the box is drawn where it stands', () => {
  render(<section data-testid="here"><AboveTheBars><div role="dialog">Why?</div></AboveTheBars></section>);
  expect(screen.getByRole('dialog').parentElement).toBe(screen.getByTestId('here'));
});

test.each([['escalations', 1], ['video-compliance', 1], ['compliance-center', 2]])('every full-screen box of /admin/%s goes above the bars', (page, boxes) => {
  const source = readFileSync(join(__dirname, '../app/admin', page, 'page.tsx'), 'utf8');
  expect(source.match(/className="fixed inset-0 /g)).toHaveLength(boxes);
  expect(source.match(/<AboveTheBars>\s*<div className="fixed inset-0 z-\[70\] flex overflow-y-auto /g)).toHaveLength(boxes);
});
