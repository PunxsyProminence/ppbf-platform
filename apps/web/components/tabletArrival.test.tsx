/** @jest-environment jsdom */
/* Arrival mode on a gym tablet (ARRIVAL-1 PR d): the mark's reading and the
   way out. What the workspace hides is pinned in athleteWorkspace.test.tsx. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { TabletDoneBar, TabletWho, useGymTabletMarked, useTabletLeave } from './TabletArrival';
import { clearRoleSession } from './roleSession';
import { markSessionBoundary, setGymTabletMark } from '@/src/lib/gymTabletMark';
import { endThisSessionWithOutcome, leaveForLogin, SIGN_OUT_WORDS, type SignOutOutcome } from '@/src/lib/signOut';

const mockOrder: string[] = [];
jest.mock('@/src/lib/signOut', () => ({
  ...jest.requireActual('@/src/lib/signOut'),
  endThisSessionWithOutcome: jest.fn(),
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

const mockEnd = endThisSessionWithOutcome as jest.Mock;
let answer: (outcome: SignOutOutcome) => void = () => {};

beforeEach(() => {
  mockOrder.length = 0;
  jest.clearAllMocks();
  mockEnd.mockImplementation(() => {
    mockOrder.push('end');
    return new Promise<SignOutOutcome>((resolve) => { answer = resolve; });
  });
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function Probe({ name = 'Sam Example' }: { readonly name?: string | null }) {
  const leave = useTabletLeave();
  return (
    <>
      <TabletWho name={name} {...leave} />
      <TabletDoneBar {...leave} />
    </>
  );
}

async function settle(outcome: SignOutOutcome) {
  await act(async () => {
    answer(outcome);
    await Promise.resolve();
  });
}

describe.each(['Done, sign me out', 'Not you?'])('%s', (label) => {
  test('ends the session, waits for the answer, then marks the boundary, clears the role and loads /login in full', async () => {
    render(<Probe />);
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(mockOrder).toEqual(['end']);
    await settle('done');
    expect(mockOrder).toEqual(['end', 'boundary', 'clear', 'leave']);
    for (const move of Object.values(mockRouter)) expect(move).not.toHaveBeenCalled();
  });

  test.each(['refused', 'unanswered'] as const)('a %s sign-out keeps the athlete signed in and says so in the session bar\'s words', async (outcome) => {
    render(<Probe />);
    fireEvent.click(screen.getByRole('button', { name: label }));
    await settle(outcome);
    expect(screen.getByRole('alert').textContent).toBe(`▲ ${SIGN_OUT_WORDS[outcome]}`);
    expect(mockOrder).toEqual(['end']);
    expect(markSessionBoundary).not.toHaveBeenCalled();
    expect(clearRoleSession).not.toHaveBeenCalled();
    expect(leaveForLogin).not.toHaveBeenCalled();
    // It can be pressed again.
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(mockEnd).toHaveBeenCalledTimes(2);
  });
});

test('while the answer is out, both are held and a second press sends nothing', () => {
  render(<Probe />);
  fireEvent.click(screen.getByRole('button', { name: 'Done, sign me out' }));
  expect((screen.getByRole('button', { name: 'Signing out…' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Not you?' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Not you?' }));
  expect(mockEnd).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('one press at a time, even when two land before the page draws again', () => {
  function DoublePress() {
    const { leave } = useTabletLeave();
    return <button type="button" onClick={() => { leave(); leave(); }}>Twice</button>;
  }
  render(<DoublePress />);
  fireEvent.click(screen.getByRole('button', { name: 'Twice' }));
  expect(mockEnd).toHaveBeenCalledTimes(1);
});

test('the name is shown beside "Not you?", and "Not you?" stands alone when the name was not read', () => {
  render(<Probe />);
  expect(screen.getByText('Sam Example')).toBeTruthy();
  cleanup();
  const { container } = render(<Probe name={null} />);
  expect(container.querySelector('[data-section="tablet-who"]')?.textContent).toBe('Not you?');
});

test('Done is pinned to the bottom of the screen', () => {
  const { container } = render(<Probe />);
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
