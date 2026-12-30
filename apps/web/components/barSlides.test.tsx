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
Object.defineProperty(root, 'scrollHeight', { value: 5000, configurable: true });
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

it('makes way for what the keyboard is on, when it comes back over it', () => {
  const by = jest.spyOn(window, 'scrollBy').mockImplementation(() => {});
  const frame = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => { run(0); return 0; });
  const clock = jest.spyOn(performance, 'now').mockReturnValue(1000);
  const { container } = page();
  container.querySelector('header')!.style.position = 'sticky';
  const field = document.body.appendChild(document.createElement('input'));
  field.getBoundingClientRect = () => ({ top: 40, bottom: 84, height: 44 }) as DOMRect;
  jest.spyOn(field, 'matches').mockReturnValue(true);
  scrollTo(600);
  field.focus();
  expect(by).not.toHaveBeenCalled(); // the bar is away: nothing stands over it
  scrollTo(560);
  expect(away()).toBe(false);
  expect(by).toHaveBeenLastCalledWith(0, 40 - 200 - 12);
  by.mockClear();
  scrollTo(500, 460); // the page answered with more scrolling: it was moved once, and is left alone
  expect(by).not.toHaveBeenCalled();
  // In a box pinned to the screen nothing is gained by moving the page, which would run away behind it.
  const box = document.body.appendChild(document.createElement('div'));
  box.style.position = 'fixed';
  field.blur();
  box.append(field);
  field.focus();
  expect(by).not.toHaveBeenCalled();
  // Later on, a wheel or a finger moves the page: it is never pulled out from under them.
  clock.mockReturnValue(9000);
  scrollTo(620, 580);
  expect(by).not.toHaveBeenCalled();
  field.remove();
  for (const one of [by, frame, clock]) one.mockRestore();
});

it.each(['date', 'time', 'datetime-local', 'month', 'week', 'text'])('makes way at once for a %s field reached going backwards behind it: a day or time field is not :focus-visible then', (type) => {
  const by = jest.spyOn(window, 'scrollBy').mockImplementation(() => {});
  const frame = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => { run(0); return 0; });
  const { container } = page();
  container.querySelector('header')!.style.position = 'sticky';
  const field = document.body.appendChild(document.createElement('input'));
  field.type = type;
  field.getBoundingClientRect = () => ({ top: 150, bottom: 204, height: 54 }) as DOMRect;
  // The browser puts the keyboard on the field's own calendar button: the field has the focus, and does not match :focus-visible.
  const real = Element.prototype.matches;
  jest.spyOn(field, 'matches').mockImplementation((selector) => real.call(field, selector.replace(':focus-visible', '.not-now')));
  expect(field.matches(':focus-visible')).toBe(false);
  field.focus();
  // A field with no buttons of its own that is not :focus-visible was reached with a finger, and is left where it is.
  if (type === 'text') expect(by).not.toHaveBeenCalled();
  else expect(by).toHaveBeenLastCalledWith(0, 150 - 200 - 12);
  field.remove();
  for (const one of [by, frame]) one.mockRestore();
});

it.each([
  ['an open menu', <button key="m" type="button" aria-expanded="true">Rooms</button>],
  ['a safety flag', <a key="a" href="/x"><span className="badge">1 high</span></a>],
  ['a flag that could not be read', <a key="u" href="/x" data-unread="">Safety: unread</a>],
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

it('tells the style sheet that this is a gym tablet, so a low window does not let the bar go either', () => {
  const drawn = page();
  expect(root.hasAttribute('data-gym-tablet')).toBe(false);
  setGymTabletMark(true);
  expect(root.hasAttribute('data-gym-tablet')).toBe(true);
  setGymTabletMark(false);
  expect(root.hasAttribute('data-gym-tablet')).toBe(false);
  // Marked while the bar was away: it comes back.
  scrollTo(600);
  expect(away()).toBe(true);
  setGymTabletMark(true);
  expect(away()).toBe(false);
  drawn.unmount();
  expect(root.hasAttribute('data-gym-tablet')).toBe(false);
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
