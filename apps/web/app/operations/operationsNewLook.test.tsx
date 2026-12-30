/**
 * @jest-environment jsdom
 */

// OPERATIONS IN BOTH LOOKS, through the page itself (issue #3131): the same words, links, lines of the register and
// requests. The new one is the lobby: the signs to the other desks hang before the board, where the old page had half of
// them after it, so the parts are compared by what they are and the board line by line.

import type { ReactNode } from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import type { ClubRole } from '@/components/roleRoutes';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

import OperationsHubPage from './page';

const mockGate = jest.fn();
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { mockGate(allowedRoles); return children; },
}));

const NOTICE = {
  announcement_id: 'n-1', message: 'Ring is closed Friday.', author_name: 'Coach M.', author_role: 'coach', created_at: '2026-07-30T12:00:00.000Z',
  placement: 'everywhere', kind: 'notice', active: true, starts_at: null, ends_at: null,
};
type Notices = 'none' | 'one' | 'waiting' | 'fails' | 'lost';
let asked: string[] = [];

/** As wide as a phone, or not: jsdom has no screen of its own. */
function screenOf(phone: boolean) {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: phone && query === '(max-width: 620px)', addEventListener: () => {}, removeEventListener: () => {} }) });
}

async function open(look: 'old' | 'new', role: ClubRole, notices: Notices) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  createPersistentRoleSession(role);
  mockGate.mockClear();
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${String(input).replace(/^https?:\/\/[^/]+/, '')} ${String(init?.body ?? '')}`);
    if (notices === 'waiting') return new Promise(() => {});
    if (notices === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (notices === 'fails') return Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, announcements: notices === 'one' ? [NOTICE] : [] }) });
  }) as unknown as typeof fetch;
  const { container } = render(<OperationsHubPage />);
  await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
  return container;
}

/** Every word with the kind of part it stands in, every link with where it goes, and the register as a screen reader has it. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => `${one.tagName}|${one.getAttribute('aria-label') ?? one.textContent}|${one.getAttribute('href')}`);
  const parts = [...box.querySelectorAll('section')].map((one) => `${one.getAttribute('aria-label')} ${one.getAttribute('aria-labelledby')} ${one.querySelector(':scope > h2')?.textContent}`);
  const table = screen.getByRole('table', { name: 'The capability register' });
  const rows = within(table).getAllByRole('row').map((row) => [...within(row).queryAllByRole('columnheader'), ...within(row).queryAllByRole('cell')].map((cell) => cell.textContent));
  return { words: words.sort(), offers: offers.sort(), parts: parts.sort(), rows, asked: [...asked], gate: mockGate.mock.calls.map(([roles]) => roles) };
}
async function bothWays(role: ClubRole, notices: Notices) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, role, notices);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

const sessionBefore = global.fetch;
beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); clearRoleSession(); global.fetch = sessionBefore; delete (window as Partial<Window>).matchMedia; });

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['admin', 'none'], ['admin', 'one'], ['admin', 'waiting'], ['admin', 'fails'], ['admin', 'lost'], ['platform_owner', 'one'],
  ] as [ClubRole, Notices][])('to %s, with the gym-wide notice: %s', async (role, notices) => {
    const seen = await bothWays(role, notices);
    expect(new Set(seen.gate.map((roles) => roles.join()))).toEqual(new Set(['admin,platform_owner']));
    expect(seen.asked).toEqual(['POST /api/pilot/announcements/get {"placement":"everywhere","kind":"notice","limit":3}']);
    expect(seen.words.includes('P Ring is closed Friday.')).toBe(notices === 'one');
    expect(seen.rows).toHaveLength(24);
    expect(seen.rows.every((row) => row.length === 5)).toBe(true);
  });

  it('offers the platform owner no desk whose gate refuses it, and keeps the line', async () => {
    const seen = await bothWays('platform_owner', 'none');
    expect(seen.offers.join()).not.toMatch(/Audit Trace|Video Analysis\||Revenue Center|Open Coach Coverage/);
    expect(seen.rows.find(([name]) => name === 'Coach Coverage')?.[4]).toBe('—');
  });

  it('would hold the lab desks and lab lines back from anybody else, should the gate ever widen', async () => {
    const seen = await bothWays('coach', 'none');
    expect(seen.words).not.toContain('H2 OTHER DESKS');
    expect(seen.rows.map(([name]) => name)).not.toContain('SHADOW Monitoring');
  });
});

describe('the lobby', () => {
  it('hangs every sign before the board, the everyday ones first', async () => {
    await open('new', 'admin', 'none');
    expect(screen.getAllByRole('heading', { level: 2 }).map((one) => one.textContent)).toEqual(['Around The Building', 'After Hours', 'OTHER DESKS', 'What This Gym Can Do Today']);
    const signs = within(screen.getByRole('complementary')).getAllByRole('link').map((one) => one.textContent);
    expect(signs.slice(0, 4)).toEqual(['Notices & Motivation', 'Home', 'Revenue Center', 'SHADOW Admin Console']);
    expect(signs).toHaveLength(10);
  });

  it('on a phone hangs only the desks before the board, as the old page did, and still everything once', async () => {
    screenOf(true);
    const old = [...(await open('old', 'admin', 'none')).querySelectorAll('h2')].map((one) => one.textContent);
    expect(old.slice(0, 2)).toEqual(['OTHER DESKS', 'What This Gym Can Do Today']);
    await open('new', 'admin', 'none');
    expect(screen.getAllByRole('heading', { level: 2 }).map((one) => one.textContent)).toEqual(['OTHER DESKS', 'What This Gym Can Do Today', 'Around The Building', 'After Hours']);
    const seen = await bothWays('admin', 'one');
    expect(seen.rows).toHaveLength(24);
    screenOf(false);
    await open('new', 'admin', 'none');
    expect(screen.getAllByRole('heading', { level: 2 })[0].textContent).toBe('Around The Building');
  });

  it('gives every line its plate, and never a colour of the safety ladder', async () => {
    const box = await open('new', 'admin', 'none');
    const plates = [...box.querySelectorAll('.plate')].map((one) => `${one.className.split(' ')[1]} ${one.textContent}`);
    expect(new Set(plates)).toEqual(new Set(['inUse ✓IN USE', 'inPart ▲IN PART', 'notBuilt ✕NOT BUILT']));
    expect(plates).toHaveLength(23);
    expect(box.querySelector('[class*="badge"], [class*="stamp"]')).toBeNull();
  });

  it('writes its column\'s name beside every fact, for a phone', async () => {
    await open('new', 'admin', 'none');
    const [head, ...lines] = within(screen.getByRole('table')).getAllByRole('row');
    const names = within(head).getAllByRole('columnheader').map((one) => one.textContent);
    for (const line of lines) expect(within(line).getAllByRole('cell').map((one) => one.getAttribute('data-label'))).toEqual(names);
  });
});
