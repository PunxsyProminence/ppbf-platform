/**
 * @jest-environment jsdom
 */

// The wear hangs in the root layout and nothing above it catches: a drawing that goes wrong must take nothing with it.

import { act, render } from '@testing-library/react';
import { useEffect } from 'react';

import WallWear from './WallWear';

jest.mock('next/navigation', () => ({ usePathname: () => '/coach' }));
let mockWhen: 'drawn' | 'hung' = 'drawn';
jest.mock('./wear/DrawnWear', () => ({
  __esModule: true,
  default: function Broken() {
    if (mockWhen === 'drawn') throw new Error('no picture');
    useEffect(() => { throw new Error('no wall'); }, []);
    return <div className="wear-wall" />;
  },
}));

it.each(['drawn', 'hung'] as const)('leaves the page as it is, holds and all, when it goes wrong as it is %s', async (when) => {
  mockWhen = when;
  jest.spyOn(console, 'error').mockImplementation(() => {}); // React says what was lost.
  window.history.replaceState(null, '', '/coach');
  const page = render(<div><WallWear gym={0.5} /><p>Training hold: talk to your coach</p></div>);
  await act(async () => { await new Promise((done) => { setTimeout(done, 20); }); });
  expect(page.container.innerHTML).toBe('<div><p>Training hold: talk to your coach</p></div>');
});
