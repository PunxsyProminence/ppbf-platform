/**
 * @jest-environment jsdom
 */

import * as React from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_FOR_EVERYBODY } from './roomLook';

type Module = typeof import('./roomLook');

/** The switch as a page that has just loaded sees it: nothing carried over in memory. */
function freshPage(address: string) {
  window.history.replaceState(null, '', address);
  let loaded: Module | undefined;
  jest.isolateModules(() => {
    // The same React as the renderer, so the hook runs in it.
    jest.doMock('react', () => React);
    loaded = jest.requireActual<Module>('./roomLook');
  });
  const { useRoomLook } = loaded!;
  function Room() {
    const [look, setLook] = useRoomLook('drills');
    return <button type="button" onClick={() => setLook('old')}>{look}</button>;
  }
  return render(<Room />);
}
const shown = () => screen.getByRole('button').textContent;

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  jest.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

it('shows everybody the old look', () => {
  // Turning the drill library over for everybody is this one word, and it is Jason's to say.
  expect(LOOK_FOR_EVERYBODY.drills).toBe('old');
  freshPage('/coach/drills');
  expect(shown()).toBe('old');
});

it('shows the new look on a device that asked for it, and keeps it there', () => {
  const first = freshPage('/coach/drills?look=new');
  expect(shown()).toBe('new');
  first.unmount();
  freshPage('/coach/drills');
  expect(shown()).toBe('new');
});

it('goes back to the old look from the address or from the button, and stays back', () => {
  freshPage('/coach/drills?look=new').unmount();
  freshPage('/coach/drills?look=old').unmount();
  const second = freshPage('/coach/drills');
  expect(shown()).toBe('old');
  second.unmount();

  const third = freshPage('/coach/drills?look=new');
  fireEvent.click(screen.getByRole('button'));
  expect(shown()).toBe('old');
  third.unmount();
  freshPage('/coach/drills');
  expect(shown()).toBe('old');
});

it('ignores a look it does not have, in the address and in storage', () => {
  window.localStorage.setItem('ppbf.look.drills', 'shiny');
  freshPage('/coach/drills?look=../../etc');
  expect(shown()).toBe('old');
});

it('still switches when the device blocks storage', () => {
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  freshPage('/coach/drills?look=new');
  expect(shown()).toBe('new');
  fireEvent.click(screen.getByRole('button'));
  expect(shown()).toBe('old');
});

it('follows a change made in another tab on this device', () => {
  freshPage('/coach/drills');
  act(() => {
    window.localStorage.setItem('ppbf.look.drills', 'new');
    window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.look.drills' }));
  });
  expect(shown()).toBe('new');
});
