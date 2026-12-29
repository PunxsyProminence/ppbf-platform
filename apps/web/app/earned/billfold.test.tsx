/**
 * @jest-environment jsdom
 */

// MY CARD IN BOTH LOOKS (issue #3131): the billfold is the same page in other clothes. What is read, by whom, and what
// a card says are page.test.tsx's and AdultEarnedCard.test.tsx's.

import fs from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import AdultEarnedPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const CARD = {
  ok: true,
  parts: ['sessions_coached', 'drills_floor_tested', 'development_goals_completed', 'certifications', 'family_goals_met'],
  sessions_coached: [{ sessions: 13, earned_on: '2026-03-02' }],
  drills_floor_tested: [{ drill_id: 'd1', name: 'Slip line', version: 2, tested_at: '2026-03-01T15:00:00.000Z' }],
  development_goals_completed: [{ goal_id: 'g1', title: 'Wrap hands for the whole class' }],
  certifications: [{ clearance_type_id: 'c1', name: 'CPR and First Aid', issuing_authority: 'Red Cross', issued_on: '2026-01-05' }],
  family_goals_met: [{ goal_id: 'f1', title: 'Shadowbox at home', completed_at: '2026-02-04T02:00:00.000Z', child_name: LONG }],
};
type Answer = object | 'fails' | 'waiting';
const answers = (answer: Answer) => {
  global.fetch = jest.fn(() => (answer === 'waiting' ? new Promise(() => {}) : Promise.resolve({ ok: answer !== 'fails', json: async () => answer }))) as unknown as typeof fetch;
};
async function draw(look: 'old' | 'new' | null, answer: Answer) {
  cleanup();
  window.localStorage.clear();
  if (look) window.localStorage.setItem(LOOK_KEY, look);
  answers(answer);
  await act(async () => { render(<AdultEarnedPage />); });
  return screen.getByRole('main');
}
const said = (main: HTMLElement) => ({ words: main.textContent, buttons: screen.queryAllByRole('button').map((one) => one.textContent) });
const isOld = (main: HTMLElement) => main.innerHTML.includes('mat-leather');

const realFetch = global.fetch;
afterEach(() => { window.localStorage.clear(); global.fetch = realFetch; });

it.each<[string, Answer, string]>([
  ['a full card', CARD, LONG],
  ['nothing earned yet', { ...CARD, parts: [] }, 'Nothing here yet.'],
  ['a failed read', 'fails', 'This page could not be read right now.'],
  ['a read still out', 'waiting', 'Reading what you have earned…'],
])('%s: the same words and buttons in both looks', async (_what, answer, words) => {
  const old = await draw('old', answer);
  expect(isOld(old)).toBe(true);
  const before = said(old);
  expect(before.words).toContain(words);
  const drawn = await draw('new', answer);
  expect(isOld(drawn)).toBe(false);
  expect(said(drawn)).toEqual(before);
});

it('is the billfold to a device that never chose', async () => {
  expect(isOld(await draw(null, CARD))).toBe(false);
});

it('a failed read is a slip with a way to try again, never an empty pocket, and the retry fills it', async () => {
  const main = await draw('new', 'fails');
  expect(main.textContent).not.toContain('Nothing here yet');
  answers(CARD);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
  expect(screen.getByText('CPR and First Aid')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

// The sheet tells the kinds apart by the name each section already carries, so a renamed one would lose its card, and
// a coach's own goal would look like one the gym issued.
it('each kind the sheet dresses is a section of the card, and a coach\'s own goal is dressed as its own', async () => {
  const main = await draw('new', CARD);
  const sheet = fs.readFileSync(path.join(__dirname, 'Billfold.module.css'), 'utf8');
  const dressed = [...new Set([...sheet.matchAll(/\[aria-labelledby='([^']+)'\]/g)].map(([, name]) => name))];
  expect(dressed.sort()).toEqual(['earned-certifications', 'earned-development-goals', 'earned-family-goals', 'earned-sessions-coached']);
  for (const name of dressed) expect(main.querySelector(`section[aria-labelledby='${name}'] > h2`)).not.toBeNull();
  expect(sheet).toMatch(/\[aria-labelledby='earned-development-goals'\] li \{[^}]*dashed/);
});
