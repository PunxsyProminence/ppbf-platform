/**
 * @jest-environment jsdom
 */

// THE BOARD'S TOTALS IN BOTH LOOKS, through the page itself: three reads, two drawings, the same words. On the scoreboard
// a number plate holds a counted figure and nothing else does, and a suppressed one is never an empty slot.

import type { ReactNode } from 'react';
import { act, cleanup, render } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { toldBy } from '@/src/testing/bothLooks';

import BoardAggregatesPage from './page';

let gate: string[] | null = null;
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { gate = allowedRoles; return children; },
}));

const counted = (count: number) => ({ status: 'available', count });
const none = { status: 'unavailable', count: null };
const held = { status: 'insufficient_data', count: null };
const about = { scope: 'organization_aggregate', minimumCohortSize: 6, generatedAt: '2026-08-10T12:00:00.000Z' };
const SUMMARIES: Record<string, object> = {
  volunteer: { ...about, volunteersByStatus: { active: counted(12), pending: held, inactive: none }, newVolunteers30Days: counted(1234) },
  'external-competition': { ...about, competitionsByStatus: { planned: 3, completed: 14, cancelled: 0 }, entriesByResult: { won: held, lost: held, draw: none, no_contest: none } },
  'wrestling-league': { ...about, seasonsByStatus: { planned: 1, active: 0, completed: 2 }, rosteredAthletes: counted(9) },
};
type How = 'fails' | 'lost' | 'waiting' | 'half';
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Record<string, How>) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  gate = null;
  global.fetch = jest.fn((input: unknown) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(url);
    const which = url.replace('/api/pilot/board/', '').replace('-summary', '');
    const how = server[which];
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'half') return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true, summary: SUMMARIES[which] }) });
    return Promise.resolve({ ok: how !== 'fails', status: how ? 500 : 200, json: async () => ({ ok: !how, summary: how ? undefined : SUMMARIES[which] }) });
  }) as unknown as typeof fetch;
  const { container } = render(<BoardAggregatesPage />);
  await settle();
  return container;
}
async function bothWays(server: Record<string, How>) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    const figures = [...box.querySelectorAll('article')].map((one) => [...one.children].map((part) => part.textContent));
    seen.push({ ...toldBy(box), figures, asked: [...asked], gate });
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toEqual(['board']);
  expect(seen[1].figures).toHaveLength(15);
  expect(seen[1].asked).toEqual(['/api/pilot/board/volunteer-summary', '/api/pilot/board/external-competition-summary', '/api/pilot/board/wrestling-league-summary']);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

it.each([
  ['counted, suppressed, empty and zero', {}, 'Fewer than 6 volunteers are behind this figure, so it is suppressed rather than reduced.'],
  ['one read refused, the other two standing', { volunteer: 'fails' }, 'Unable to load the volunteer aggregate.'],
  ['one that never came', { 'wrestling-league': 'lost' }, 'Failed to fetch'],
  ['one that came in another envelope', { 'external-competition': 'half' }, 'Unable to load the external competition aggregate.'],
  ['all three on their way', { volunteer: 'waiting', 'external-competition': 'waiting', 'wrestling-league': 'waiting' }, 'Loading...'],
] as [string, Record<string, How>, string][])('says what the old look does with %s', async (_what, server, says) => {
  const seen = await bothWays(server);
  expect(seen.words).toContain(says);
});

it('hangs a plate for a counted figure only, zero included, and a shutter with the stamp for a suppressed one only', async () => {
  const box = await open('new', { 'wrestling-league': 'fails' });
  expect([...box.querySelectorAll('.number')].map((one) => one.textContent)).toEqual(['12', '1234', '3', '14', '0']);
  const shut = [...box.querySelectorAll('.shut')];
  expect(shut.map((one) => one.textContent)).toEqual(['Suppressed', 'Suppressed', 'Suppressed']);
  expect(shut.every((one) => one.querySelector('.stamp') !== null)).toBe(true);
  expect([...box.querySelectorAll('.words')].map((one) => one.textContent)).toEqual(['None recorded', 'None recorded', 'None recorded', 'Not read', 'Not read', 'Not read', 'Not read']);
});
