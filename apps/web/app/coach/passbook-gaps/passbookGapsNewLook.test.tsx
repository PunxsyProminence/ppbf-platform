/**
 * @jest-environment jsdom
 */

// PASSBOOK GAPS IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, tags,
// links, notices and requests, in the server's order. The new one is a tray of open passbooks. One word is in another
// place in it: a gap's tag stands with the gap and not by the child's name. So the tags are compared as tags, and where
// each one stands is held by itself.

import type { ReactNode } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import PassbookGapsPage from './page';

let admits: readonly string[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: readonly string[]; children: ReactNode }) => { admits = allowedRoles; return children; },
}));

const gap = (id: string, athlete_name: string, more: object = {}) => ({
  gap_id: id, gap_type: 'guard_discipline', gap_description: 'Drops the right hand under pressure', severity: 'high', detected_from: 'coach_observation', status: 'confirmed',
  created_at: '2026-07-02T15:00:00.000Z', athlete_id: `ath-${id}`, athlete_name, coach_id: 'coach-1', last_attended_on: '2026-07-28', recorded_absences_since_last_visit: 6, ...more,
});
// Not in the order of the tags, of the days or of the alphabet: only the server knows this order.
const ITEMS = [
  gap('1', 'Rosa D.', { severity: 'low' }),
  gap('2', 'Jordan P.', { severity: 'critical', last_attended_on: null, recorded_absences_since_last_visit: 0 }),
  gap('3', 'Ace T.', { severity: 'medium', status: 'in_progress', recorded_absences_since_last_visit: 12 }),
  gap('4', 'Rosa D.', { severity: 'moderate', gap_type: 'conditioning', gap_description: 'Fades in round 3' }),
  gap('5', 'Bo K.', { severity: 'something_new' }),
];
interface Server { how?: 'fails' | 'lost' | 'waiting' | 'signed out' | 'refused'; body?: object }
let asked: string[] = [];

async function open(look: 'old' | 'new', { how, body = { items: ITEMS } }: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  admits = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${String(input).replace(/^https?:\/\/[^/]+/, '')} ${String(init?.credentials)}`);
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    const status = how === 'fails' ? 500 : how === 'refused' ? 403 : how === 'signed out' ? 401 : 200;
    return Promise.resolve({ ok: status === 200, status, json: async () => body });
  }) as unknown as typeof fetch;
  const { container } = render(<PassbookGapsPage />);
  await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
  return container;
}

/** Every word with the kind of part it stands in, every link, every tag and notice, and each gap with what is in it. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim() && !walker.currentNode.parentElement?.closest('li .badge')) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  return {
    words,
    offers: [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => `${one.tagName} ${one.textContent} ${one.getAttribute('href')}`),
    marks: [...box.querySelectorAll('.badge, .empty, .working, .stamp, [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.className.replace(/mat-leather.*/, '')} ${one.textContent}`),
    gaps: screen.queryAllByRole('listitem').map((one) => {
      const tags = [...one.querySelectorAll('.badge')].map((tag) => tag.textContent ?? '');
      return [tags.reduce((all, tag) => all.replace(tag, ''), one.textContent ?? ''), ...tags];
    }),
    asked: [...asked],
    admits: [...admits],
  };
}
async function bothWays(server: Server) {
  const old = await open('old', server);
  expect(old.querySelector('main > .room')).toBeNull();
  const before = told(old);
  const now = await open('new', server);
  expect(now.querySelector('main > .room')).not.toBeNull();
  expect(told(now)).toEqual(before);
  return before;
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

it('says, offers and asks for what the old look does, gap by gap in the server\'s order', async () => {
  const seen = await bothWays({});
  expect(seen.asked).toEqual(['GET /api/pilot/passbook/gaps include']);
  expect(seen.admits).toEqual(['coach', 'admin']);
  expect(seen.gaps.map(([one]) => one.match(/^(Rosa D\.|Jordan P\.|Ace T\.|Bo K\.)/)?.[0])).toEqual(['Rosa D.', 'Jordan P.', 'Ace T.', 'Rosa D.', 'Bo K.']);
  expect(seen.gaps[1][0]).toContain('No recorded visit');
  expect(seen.gaps.map(([, ...tags]) => tags.map((one) => one.replace(/^[^a-z]*/, '')))).toEqual([['low'], ['critical'], ['medium'], ['moderate'], ['something_new']]);
  expect(seen.offers.filter((one) => one === 'A Open passbook /coach/passbook')).toHaveLength(ITEMS.length);
  expect(seen.offers.filter((one) => one === 'A Assign a drill /coach/progression-intelligence')).toHaveLength(ITEMS.length);
  expect(seen.marks.filter((one) => one.includes('badge--'))).toHaveLength(ITEMS.length);
});

it.each([
  ['no gap open', { body: { items: [] } }, 'DIV No open gaps in these books'],
  ['the books on their way', { how: 'waiting' }, 'SPAN Reading the books...'],
  ['a read that failed', { how: 'fails' }, 'P Unable to read the gap queue.'],
  ['a read that never came', { how: 'lost' }, 'P Failed to fetch'],
  ['somebody signed out', { how: 'signed out' }, 'SPAN WRONG DOOR'],
  ['somebody the server refuses', { how: 'refused' }, 'SPAN WRONG DOOR'],
] as [string, Server, string][])('says what the old look does with %s', async (_what, server, says) => {
  const seen = await bothWays(server);
  expect(seen.words).toContain(says);
  expect(seen.gaps).toEqual([]);
});

it('lays out no tray, not even an empty one, until the books have been read', async () => {
  for (const how of ['waiting', 'fails', 'lost', 'refused'] as const) expect((await open('new', { how })).querySelector('.tray')).toBeNull();
  expect((await open('new', { body: { items: [] } })).querySelector('.tray > .empty')).not.toBeNull();
});

it('opens a book for each gap, all in the same cloth, whatever its tag says', async () => {
  const box = await open('new', {});
  const books = [...box.querySelectorAll('.tray > li')];
  expect(books).toHaveLength(ITEMS.length);
  expect(new Set(books.map((one) => one.className))).toEqual(new Set(['book']));
  expect(books.map((one) => one.querySelector('.left .name')?.textContent)).toEqual(ITEMS.map((one) => one.athlete_name));
  expect(books.every((one) => one.querySelector('.right .entry') && one.querySelectorAll('.right a').length === 2)).toBe(true);
});

it('puts the tag right over the gap it is about, and nothing of it on the page with the child\'s name and days', async () => {
  const box = await open('new', {});
  const books = [...box.querySelectorAll('.tray > li')];
  expect(books).toHaveLength(ITEMS.length);
  books.forEach((one, i) => {
    expect(one.querySelector('.left .badge')).toBeNull();
    expect(one.querySelector('.right > .entry')?.previousElementSibling?.querySelector('.badge')?.textContent).toContain(ITEMS[i].severity);
  });
});
