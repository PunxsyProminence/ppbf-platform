/**
 * @jest-environment jsdom
 */

// THE WALL OF NAMES IN BOTH LOOKS (issue #3131). wallOfNames.test.tsx holds what the wall must do, the taking down of
// names above all, and runs in the look everybody sees. It is run here again in the old one, and the two drawings are
// held to the same words in every state.

import { act, cleanup, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from './look/looks';
import WallOfNames from './WallOfNames';

type Look = 'old' | 'new';
const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const person = (key: string, name: string, standing: string) => ({ key, name, visibility: 'full_name', standing });
const BOARD = {
  generated_at: '', name_mode: 'consent', total_people: 4, total_training: 2, first_year: 2017, last_year: 2026, truncated: false,
  years: [
    { year: null, entries: [person('a', 'A.D.', 'came_through')] },
    { year: 2017, entries: [person('b', LONG, 'came_through')] },
    { year: 2026, entries: [person('c', 'B.K.', 'training'), person('d', 'C.L.', 'training')] },
  ],
};
const NOBODY = { ...BOARD, total_people: 0, total_training: 0, first_year: null, last_year: null, years: [] };

async function draw(look: Look, answer: object | 'fails' | 'waiting') {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look);
  global.fetch = jest.fn(() => (answer === 'waiting' ? new Promise(() => {}) : Promise.resolve({
    ok: answer !== 'fails', json: async () => ({ ok: true, board: answer }),
  }))) as unknown as typeof fetch;
  await act(async () => { render(<WallOfNames />); });
  return screen.getByRole('main');
}
/** Every run of words on the page, in order, and what can be pressed. */
function said(main: HTMLElement) {
  const words: string[] = [];
  const walk = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) words.push((walk.currentNode.textContent ?? '').replace(/\s+/g, ' ').trim());
  return { words: words.filter(Boolean), doors: within(main).getAllByRole('link').map((a) => `${a.textContent} ${a.getAttribute('href')}`) };
}

const realFetch = global.fetch;
beforeEach(() => window.localStorage.setItem(LOOK_KEY, 'old'));
afterEach(() => { window.localStorage.clear(); global.fetch = realFetch; });

it.each([
  ['a wall of names', BOARD],
  ['initials only', { ...BOARD, name_mode: 'initials' }],
  ['names switched off', { ...BOARD, name_mode: 'off', years: [] }],
  ['one year', { ...BOARD, first_year: 2026 }],
  ['a wall longer than a page', { ...BOARD, truncated: true }],
  ['nobody yet', NOBODY],
  ['a failed read', 'fails' as const],
  ['a read still out', 'waiting' as const],
])('%s: the same words and doors in both looks', async (_what, answer) => {
  const old = said(await draw('old', answer));
  const drawn = said(await draw('new', answer));
  expect(old.words).toContain('The Wall of Names');
  expect(drawn).toEqual(old);
});

it('is the honours board to a device that never chose, and the old wall to one that asked for it', async () => {
  expect((await draw('old', BOARD)).className).toContain('wall-names');
  window.localStorage.clear();
  cleanup();
  await act(async () => { render(<WallOfNames />); });
  expect(screen.getByRole('main').className).not.toContain('wall-names');
  expect(screen.getByText(LONG).closest('li')?.textContent).toBe(`${LONG}Came through`);
});

it('puts nothing but a name and its word on a line, and no way through to a person', async () => {
  const lines = within(await draw('new', BOARD)).getAllByRole('listitem');
  expect(lines.map((line) => line.textContent)).toEqual(['A.D.Came through', `${LONG}Came through`, 'B.K.Training now', 'C.L.Training now']);
  for (const line of lines) expect(line.querySelector('a, button, img')).toBeNull();
});

describe('in the old look', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- the same tests, registered a second time
  require('./wallOfNames.test');
});
