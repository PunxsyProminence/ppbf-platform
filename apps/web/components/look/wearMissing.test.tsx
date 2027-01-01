/**
 * @jest-environment jsdom
 */

// The wear hangs in the root layout and nothing above it catches: a drawing that never comes must take nothing with it.

import { act, render } from '@testing-library/react';

import WallWear from './WallWear';

jest.mock('next/navigation', () => ({ usePathname: () => '/coach' }));
jest.mock('./wear/DrawnWear', () => { throw new Error('ChunkLoadError'); });

it('leaves the page as it is, holds and all, when its file does not come', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {}); // React says what was lost.
  window.history.replaceState(null, '', '/coach');
  const page = render(<div><WallWear gym={0.5} /><p>Training hold: talk to your coach</p></div>);
  await act(async () => { await new Promise((done) => { setTimeout(done, 20); }); });
  expect(page.container.innerHTML).toBe('<div><p>Training hold: talk to your coach</p></div>');
});
