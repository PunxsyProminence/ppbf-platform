/**
 * @jest-environment jsdom
 */

import { render } from '@testing-library/react';

import BarSlides from '@/components/BarSlides';
import { setGymTabletMark } from '@/src/lib/gymTabletMark';

const root = document.documentElement;
const away = () => root.hasAttribute('data-bar-away');

function page(more: React.ReactNode = null) {
  const view = render(<header data-session-bar=""><button type="button">Logout</button>{more}<BarSlides /></header>);
  Object.defineProperty(view.container.querySelector('header'), 'offsetHeight', { value: 200 });
  return view;
}
function scrollTo(...stops: number[]) {
  for (const y of stops) { Object.defineProperty(window, 'scrollY', { value: y, configurable: true }); window.dispatchEvent(new Event('scroll')); }
}

beforeEach(() => { root.dataset.look = 'new'; setGymTabletMark(false); scrollTo(0); });
afterEach(() => { delete root.dataset.look; setGymTabletMark(false); });

it('goes while a page is read down, and is back at the first move up', () => {
  page();
  scrollTo(100, 199);
  expect(away()).toBe(false); // the bar itself is still on its way past
  scrollTo(260);
  expect(away()).toBe(true);
  expect(root.style.getPropertyValue('--bar-tall')).toBe('200px');
  scrollTo(900, 897);
  expect(away()).toBe(true); // a shaking finger is not a move up
  scrollTo(890);
  expect(away()).toBe(false);
  scrollTo(900);
  expect(away()).toBe(false);
  scrollTo(930);
  expect(away()).toBe(true);
});

it('is always there at the top of a page', () => {
  page();
  scrollTo(600);
  expect(away()).toBe(true);
  scrollTo(0);
  expect(away()).toBe(false);
});

it('comes back for a control on it that is reached with the keyboard', () => {
  const { getByRole } = page();
  scrollTo(600);
  expect(away()).toBe(true);
  getByRole('button', { name: 'Logout' }).focus();
  expect(away()).toBe(false);
});

it.each([
  ['an open menu', <button key="m" type="button" aria-expanded="true">Rooms</button>],
  ['a sign-out that did not happen', <p key="p" role="alert">You are still signed in.</p>],
])('stays for %s', (_, more) => {
  page(more);
  scrollTo(600);
  expect(away()).toBe(false);
});

it('stays on a gym tablet, where Logout has to be found by somebody walking up', () => {
  setGymTabletMark(true);
  page();
  scrollTo(600);
  expect(away()).toBe(false);
});

it('does nothing in the old look, and leaves nothing behind when the bar is gone', () => {
  delete root.dataset.look;
  const old = page();
  scrollTo(600);
  expect(away()).toBe(false);
  old.unmount();
  root.dataset.look = 'new';
  scrollTo(0);
  const now = page();
  scrollTo(600);
  expect(away()).toBe(true);
  now.unmount();
  expect(away()).toBe(false);
  expect(root.style.getPropertyValue('--bar-tall')).toBe('');
});
