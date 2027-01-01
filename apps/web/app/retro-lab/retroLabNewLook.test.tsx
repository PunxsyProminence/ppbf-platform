/**
 * @jest-environment jsdom
 */

// THE RETRO LAB IN BOTH LOOKS, through the page itself (issue #3131): the same samples, words, controls and tape after the
// same presses. Nothing on this page is a record and it asks the server for nothing, in either look.

import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { ThemeProvider } from '@/components/ThemeProvider';

import RetroLabPage from './page';

const mockGates: unknown[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { mockGates.push(allowedRoles); return children; },
}));
jest.mock('@/src/lib/gymTime', () => ({ ...jest.requireActual('@/src/lib/gymTime'), formatGymClock24: () => '15:00' }));

const SHARED = ['stamp-button', 'paper-ticket', 'brass-plate', 'brass-scoreboard', 'mechanical-lock', 'gym-locker-tile', 'ledger-tape'];
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button')].map((one) => [one.tagName, one.textContent, one.getAttribute('href'), one.getAttribute('aria-pressed'), one.getAttribute('title'), (one as HTMLButtonElement).disabled].join('|'));
  const live = [...box.querySelectorAll('[role="status"], [role="log"]')].map((one) => `${one.getAttribute('role')} ${one.getAttribute('aria-live')} ${one.textContent}`);
  // The samples are the shared parts: as many of each, whatever they lie on.
  const samples = SHARED.map((name) => `${name} ${box.querySelectorAll(`.${name}`).length}`);
  return { words, offers, live, samples, gates: [...mockGates] };
}
function bothWays(then: () => void = () => {}) {
  const seen = (['old', 'new'] as const).map((look) => {
    cleanup();
    window.localStorage.clear();
    window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
    mockGates.length = 0;
    const { container } = render(<ThemeProvider><RetroLabPage /></ThemeProvider>);
    expect(container.querySelectorAll('.bench')).toHaveLength(look === 'new' ? 1 : 0);
    then();
    return told(container);
  });
  // How often the page draws is not what is compared; who it lets in is.
  for (const one of seen) { expect(one.gates.length).toBeGreaterThan(0); for (const gate of one.gates) expect(gate).toEqual(['admin', 'platform_owner']); }
  expect(seen[1].live).toHaveLength(2);
  expect({ ...seen[1], gates: 0 }).toEqual({ ...seen[0], gates: 0 });
  return seen[1];
}
const press = (name: string, nth = 0) => fireEvent.click(screen.getAllByRole('button', { name })[nth]);

const asked = jest.fn();
beforeEach(() => { asked.mockClear(); global.fetch = asked as unknown as typeof fetch; });
afterEach(() => { cleanup(); window.localStorage.clear(); expect(asked).not.toHaveBeenCalled(); });

it('says and offers what the old look does as it opens', () => {
  const seen = bothWays();
  expect(seen.words).toContain('P PPBF · Design Lab (component samples, not records)');
  expect(seen.words).toContain('P Component sample — this ticket is not a record and decides nothing');
  expect(seen.offers.length).toBeGreaterThan(30);
  expect(seen.samples.every((one) => !one.endsWith(' 0'))).toBe(true);
});

it.each([
  ['a stamped ticket', () => press('RESTRICTED'), 'LI STAMPED RESTRICTED  Sample ticket  (no athlete)'],
  ['a row marked late', () => press('LATE', 2), 'LI COACH YOU  STAMPED LATE  Sample row C'],
  ['a round run and ended', () => { press('START ROUND'); press('JAB 0'); press('JAB 1'); press('HOOK 0'); press('END ROUND'); }, 'LI COACH YOU  END ROUND  Sample round  J2 C0 H1'],
  ['keys pressed on the lock', () => { for (const key of ['1', '2', '3', '⌫', 'ENTER']) press(key); }, 'LI SYSTEM  PIN ENTRY  length=2'],
])('writes the same on the tape after %s', (_what, presses, line) => {
  expect(bothWays(presses).words).toContain(line);
});

it('changes the theme from the same button', () => {
  const seen = bothWays(() => press('Theme: Retro'));
  expect(seen.offers.some((one) => one.startsWith('BUTTON|Theme: Tactical||false|'))).toBe(true);
  expect(seen.live[0]).toContain('THEME: TACTICAL');
});

it('pulls the tape along to its newest line', () => {
  window.localStorage.setItem(LOOK_KEY, 'try');
  const { container } = render(<RetroLabPage />);
  const lines = container.querySelector('ol') as HTMLElement;
  Object.defineProperty(lines, 'scrollHeight', { value: 900 });
  press('CLEARED');
  expect(lines.scrollTop).toBe(900);
});
