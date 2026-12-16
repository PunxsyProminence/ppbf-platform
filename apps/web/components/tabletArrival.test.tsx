/** @jest-environment jsdom */
/* Arrival mode on a gym tablet (ARRIVAL-1 PR d): the mark's reading and the
   way out (the tablet's own sign-out, ROUND-62 F1). What the workspace hides
   is pinned in athleteWorkspace.test.tsx. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { TabletDoneBar, TabletWho, useGymTabletMarked } from './TabletArrival';
import { resetTabletSignOutForTests } from './TabletIdleSignOut';
import { clearRoleSession } from './roleSession';
import { markSessionBoundary, setGymTabletMark } from '@/src/lib/gymTabletMark';
import { endThisSession, leaveForLogin } from '@/src/lib/signOut';

const mockOrder: string[] = [];
jest.mock('@/src/lib/signOut', () => ({
  ...jest.requireActual('@/src/lib/signOut'),
  endThisSession: jest.fn(),
  leaveForLogin: jest.fn(() => mockOrder.push('leave')),
}));
jest.mock('./roleSession', () => ({
  ...jest.requireActual('./roleSession'),
  clearRoleSession: jest.fn(() => mockOrder.push('clear')),
}));
jest.mock('@/src/lib/gymTabletMark', () => ({
  ...jest.requireActual('@/src/lib/gymTabletMark'),
  markSessionBoundary: jest.fn(() => mockOrder.push('boundary')),
}));
const mockRouter = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));

// The tablet's own sign-out cover (TabletIdleSignOut.tsx), and its words.
const SIGNING_OUT = 'Signing out…';
const KEEPS_TRYING = 'This tablet could not finish signing out. It keeps trying.';
const cover = () => document.getElementById('gym-tablet-leaving');

const mockEnd = endThisSession as jest.Mock;
let answer: (done: boolean) => void = () => {};

beforeEach(() => {
  jest.useFakeTimers();
  mockOrder.length = 0;
  jest.clearAllMocks();
  mockEnd.mockImplementation(() => {
    mockOrder.push('end');
    return new Promise<boolean>((resolve) => { answer = resolve; });
  });
});
afterEach(() => {
  cleanup();
  resetTabletSignOutForTests();
  jest.clearAllTimers();
  jest.useRealTimers();
  window.localStorage.clear();
});

function Page({ name = 'Sam Example' }: { readonly name?: string | null }) {
  return (
    <>
      <TabletWho name={name} />
      <p>This athlete&apos;s page</p>
      <TabletDoneBar />
    </>
  );
}

async function settle(done: boolean) {
  await act(async () => {
    answer(done);
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

describe.each(['Done, sign me out', 'Not you?'])('%s', (label) => {
  test('covers the page at once, ends the session, and only on the server\'s yes marks the boundary, clears the role and loads /login in full', async () => {
    const { container } = render(<Page />);
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(cover()?.textContent).toBe(SIGNING_OUT);
    expect(cover()?.getAttribute('role')).toBe('alert');
    expect(container.hasAttribute('inert')).toBe(true);
    expect(mockOrder).toEqual(['end']);
    await settle(true);
    expect(mockOrder).toEqual(['end', 'boundary', 'clear', 'leave']);
    for (const move of Object.values(mockRouter)) expect(move).not.toHaveBeenCalled();
  });

  /* ROUND-62 F1: refused and unanswered both come back not done (the
     workspace tests send each through the real signOut.ts, and a hung one).
     The page stays covered for the next child at the door, and the tablet
     keeps trying. */
  test('a sign-out that does not land keeps the page covered and inert, ends nothing here, and tries again every 15 seconds', async () => {
    const { container } = render(<Page />);
    fireEvent.click(screen.getByRole('button', { name: label }));
    await settle(false);
    expect(cover()?.textContent).toBe(KEEPS_TRYING);
    expect(container.hasAttribute('inert')).toBe(true);
    expect(markSessionBoundary).not.toHaveBeenCalled();
    expect(clearRoleSession).not.toHaveBeenCalled();
    expect(leaveForLogin).not.toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(14_999); });
    expect(mockEnd).toHaveBeenCalledTimes(1);
    act(() => { jest.advanceTimersByTime(1); });
    expect(mockEnd).toHaveBeenCalledTimes(2);
    await settle(true);
    expect(mockOrder).toEqual(['end', 'end', 'boundary', 'clear', 'leave']);
  });
});

test('one sign-out per page: further presses, on either, send nothing', () => {
  render(<Page />);
  fireEvent.click(screen.getByRole('button', { name: 'Done, sign me out' }));
  fireEvent.click(screen.getByRole('button', { name: 'Not you?' }));
  fireEvent.click(screen.getByRole('button', { name: 'Done, sign me out' }));
  expect(mockEnd).toHaveBeenCalledTimes(1);
});

test('the name is shown beside "Not you?", and "Not you?" stands alone when the name was not read', () => {
  render(<Page />);
  expect(screen.getByText('Sam Example')).toBeTruthy();
  cleanup();
  const { container } = render(<Page name={null} />);
  expect(container.querySelector('[data-section="tablet-who"]')?.textContent).toBe('Not you?');
});

test('Done is pinned to the bottom of the screen', () => {
  const { container } = render(<Page />);
  expect(container.querySelector('[data-section="tablet-done"]')?.className).toMatch(/\bsticky\b.*\bbottom-0\b/);
});

describe('the gym tablet mark', () => {
  function MarkProbe() {
    return <p>{useGymTabletMarked() ? 'marked' : 'not marked'}</p>;
  }

  test('is not read on the server: the first paint is the ordinary page, even on a marked device', () => {
    setGymTabletMark(true);
    expect(renderToStaticMarkup(<MarkProbe />)).toBe('<p>not marked</p>');
  });

  test('is followed both ways without a reload', () => {
    render(<MarkProbe />);
    expect(screen.getByText('not marked')).toBeTruthy();
    act(() => { setGymTabletMark(true); });
    expect(screen.getByText('marked')).toBeTruthy();
    act(() => { setGymTabletMark(false); });
    expect(screen.getByText('not marked')).toBeTruthy();
  });

  /* The athlete cannot set the mark: no screen but the gym admin's Customize
     the Gym calls setGymTabletMark. */
  test('only the gym admin\'s settings set it', () => {
    const root = path.resolve(__dirname, '..');
    const callers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', '.next', '.next-offline'].includes(entry.name) || entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
          && /setGymTabletMark\(/.test(fs.readFileSync(full, 'utf8'))) callers.push(path.relative(root, full).replace(/\\/g, '/'));
      }
    };
    for (const dir of ['app', 'components', 'src']) walk(path.join(root, dir));
    expect(callers.sort()).toEqual(['components/GymTabletSettings.tsx', 'src/lib/gymTabletMark.ts']);
  });
});
