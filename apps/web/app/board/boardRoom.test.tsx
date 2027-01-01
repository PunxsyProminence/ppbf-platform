/**
 * @jest-environment jsdom
 */

// THE BOARD ROOM IN BOTH LOOKS (issue #3131): the hub with its real panels, in other clothes. What each panel says and
// to whom is its own suite's; this holds the two looks to the same words, ways in and refusals.

import fs from 'node:fs';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { useBoardSession } from '@/components/BoardRoleGate';
import { LOOK_KEY } from '@/components/look/looks';

import BoardHubPage from './page';

jest.mock('@/components/BoardRoleGate', () => ({ __esModule: true, useBoardSession: jest.fn() }));

type Look = 'old' | 'new';
type Session = ReturnType<typeof useBoardSession>;
const count = (n: number) => ({ status: 'available', count: n });
const HIDDEN = { status: 'insufficient_data', count: null };
const NONE = { status: 'unavailable', count: null };
const SUMMARY = {
  scope: 'organization_aggregate', minimumCohortSize: 5, generatedAt: '2026-12-28T12:00:00.000Z', activeAthletes: count(12),
  trainingSessions30Days: { ...count(40), completedCount: 30, completionRate: 0.75 },
  goalStatusBuckets: { active: HIDDEN, completed: NONE, other: count(7) },
  coachReviews30Days: { ...HIDDEN, approvedCount: null, approvalRate: null },
};
const REPORT = { ...SUMMARY, window: { from: '2026-11-01', to: '2026-11-30' }, timeZone: 'America/New_York' };
const BOARD = { role: 'board', seats: ['secretary'] } as Session;
type Server = 'reads' | 'fails' | 'waiting';

const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); });
async function open(look: Look, session: Session, server: Server = 'reads') {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look);
  jest.mocked(useBoardSession).mockReturnValue(session);
  global.fetch = jest.fn((input: unknown) => {
    const url = String(input);
    if (server === 'waiting') return new Promise(() => {});
    const body = url.includes('/on-the-floor/') ? { ok: true, read_at: '2026-12-28T23:12:00.000Z', classes: [], rounds: [], total: HIDDEN }
      : { success: true, ...(url.includes('from=') ? { report: REPORT } : { summary: SUMMARY }) };
    return Promise.resolve({ ok: server === 'reads', status: server === 'reads' ? 200 : 500, json: async () => body });
  }) as unknown as typeof fetch;
  render(<BoardHubPage />);
  await settle();
  return screen.getByRole('main');
}
const page = (main: HTMLElement) => ({
  words: main.textContent,
  stamps: [...main.querySelectorAll('.stamp')].map((one) => one.textContent),
  controls: [...main.querySelectorAll('a, button, input')].map((one) => `${one.tagName} ${one.textContent} ${one.getAttribute('href') ?? ''}`),
});
const isNew = (main: HTMLElement) => Boolean(main.firstElementChild?.id);
const makeReport = async () => { fireEvent.click(screen.getByRole('button', { name: 'Make report' })); await settle(); };

const realFetch = global.fetch;
afterEach(() => { window.localStorage.clear(); global.fetch = realFetch; });

it.each<[string, Session, Server, () => Promise<void>, string]>([
  ['a board member with a seat', BOARD, 'reads', async () => {}, 'Open Your Workspace'],
  ['the president', { role: 'board', seats: ['president'] } as Session, 'reads', async () => {}, 'Open Governance Workspace'],
  ['a board member with no seat', { role: 'board', seats: [] } as Session, 'reads', async () => {}, 'Not your seat'],
  ['the platform owner', { role: 'platform_owner', seats: [] } as Session, 'reads', async () => {}, 'Board Hub'],
  ['a report made', BOARD, 'reads', makeReport, 'Board summary report'],
  ['figures that could not be read', BOARD, 'fails', async () => {}, 'Unable to load the organization aggregate.'],
  ['figures still out', BOARD, 'waiting', async () => {}, 'Loading figures...'],
])('%s: the same words, stamps and ways in, in both looks', async (_what, session, server, doing, words) => {
  const old = await open('old', session, server);
  expect(isNew(old)).toBe(false);
  await doing();
  const before = page(old);
  expect(before.words).toContain(words);
  const drawn = await open('new', session, server);
  // The id is what lets the sheet outrank the house look's paper.
  expect(isNew(drawn)).toBe(true);
  await doing();
  expect(page(drawn)).toEqual(before);
});

it('is the board room to a device that never chose', async () => {
  await open('old', BOARD);
  cleanup();
  window.localStorage.clear();
  render(<BoardHubPage />);
  await settle();
  expect(isNew(screen.getByRole('main'))).toBe(true);
});

// The sheet finds the parts by where they stand, and lays flat the seats with no way in.
it('the parts stand where the sheet looks for them, for a board member and for the owner', async () => {
  for (const session of [BOARD, { role: 'platform_owner', seats: [] } as Session]) {
    const room = (await open('new', session)).firstElementChild as HTMLElement;
    const seats = room.lastElementChild as HTMLElement;
    expect(seats.matches('section')).toBe(true);
    expect(within(seats).getAllByRole('article')).toHaveLength(8);
    expect([...room.querySelectorAll(':scope > div > section')].map((one) => within(one as HTMLElement).getByRole('heading', { level: 2 }).textContent)).toEqual(['Organization-level figures']);
    expect(within(room.querySelector(':scope > section') as HTMLElement).getByRole('heading').textContent).toBe('Aggregate boundary');
    const flat = [...seats.children].filter((seat) => !seat.querySelector('a'));
    expect(flat.map((seat) => seat.querySelectorAll('.stamp').length)).toEqual(flat.map(() => 1));
  }
});

it('says nothing to a printer: every rule is for the screen, so the report prints as it did', () => {
  const sheet = fs.readFileSync(path.join(__dirname, 'BoardRoom.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0;
  const outermost = sheet.split(/(?<=[{}])/).filter((part) => {
    const top = depth === 0;
    depth += part.endsWith('{') ? 1 : part.endsWith('}') ? -1 : 0;
    return top && part.trim();
  });
  expect(outermost.length).toBeGreaterThan(3);
  for (const rule of outermost) expect(rule.trim()).toMatch(/^@media screen\b/);
});
