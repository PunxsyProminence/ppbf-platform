/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

import { LOOK_FOR_EVERYBODY, useRoomLook } from './roomLook';

function Room() {
  return <p>{useRoomLook('drills')}</p>;
}
/** The page as it loads at an address, or as it is reloaded where the last one left off. */
function load(address = window.location.pathname + window.location.search) {
  window.history.replaceState(null, '', address);
  document.body.innerHTML = '';
  render(<Room />);
  act(() => { jest.runAllTimers(); });
  return screen.getByRole('paragraph').textContent;
}
const address = () => window.location.pathname + window.location.search;

beforeEach(() => {
  jest.useFakeTimers();
  window.localStorage.clear();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

it('shows everybody the new look', () => {
  // What everybody sees is Jason's to say, and he said it on 2026-12-27.
  expect(LOOK_FOR_EVERYBODY).toEqual({ house: 'new', drills: 'new' });
  expect(load('/coach/drills')).toBe('new');
});

it('goes back when asked, and stays back through a reload', () => {
  expect(load('/coach/drills?look=old')).toBe('old');
  expect(load()).toBe('old');
  expect(load('/coach/drills')).toBe('old');
});

it('comes round again on a device that went back, and stays', () => {
  load('/coach/drills?look=old');
  expect(load('/coach/drills?look=new')).toBe('new');
  expect(load('/coach/drills')).toBe('new');
});

it('takes only the look out of the address, so a copied link switches nobody else', () => {
  load('/coach/drills?drill_id=d-7&look=new#card');
  expect(address()).toBe('/coach/drills?drill_id=d-7');
  expect(window.location.hash).toBe('#card');
});

it('leaves the address alone until Next has taken over the history, or Back would go dead', () => {
  window.history.replaceState(null, '', '/coach/drills?look=new');
  const write = jest.spyOn(window.history, 'replaceState');
  render(<Room />);
  expect(write).not.toHaveBeenCalled();
  act(() => { jest.runAllTimers(); });
  expect(write).toHaveBeenCalledTimes(1);
});

it('ignores a look it does not have, in the address and in storage', () => {
  window.localStorage.setItem('ppbf.look', 'shiny');
  expect(load('/coach/drills?look=../../etc')).toBe('new');
});

it('works from the address alone when the device blocks storage, a reload included', () => {
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  expect(load('/coach/drills?look=old')).toBe('old');
  expect(load()).toBe('old');
  expect(load('/coach/drills?look=new')).toBe('new');
});

it('never changes a page that is open, whatever another tab chooses', () => {
  window.history.replaceState(null, '', '/coach/drills');
  const page = render(<Room />);
  act(() => {
    window.localStorage.setItem('ppbf.look', 'old');
    window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.look' }));
  });
  page.rerender(<Room />);
  expect(screen.getByRole('paragraph')).toHaveTextContent('new');
});

it('takes the server\'s page over without a mismatch, then wears its own look', async () => {
  const complaints = jest.spyOn(console, 'error').mockImplementation(() => {});
  window.history.replaceState(null, '', '/coach/drills?look=old');
  const box = document.createElement('div');
  document.body.append(box);
  box.innerHTML = '<p>new</p>';
  const mismatch = jest.fn();
  const root = await act(async () => hydrateRoot(box, <Room />, { onRecoverableError: mismatch }));
  expect(box).toHaveTextContent('old');
  expect(mismatch).not.toHaveBeenCalled();
  expect(complaints).not.toHaveBeenCalled();
  act(() => root.unmount());
  // What the server sends, whatever it is asked.
  expect(renderToString(<Room />)).toBe('<p>new</p>');
});
