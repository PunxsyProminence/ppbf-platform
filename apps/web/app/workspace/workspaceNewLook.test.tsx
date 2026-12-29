/**
 * @jest-environment jsdom
 */

// THE STAFF AND VOLUNTEER WORKSPACE IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the
// same words, links and requests, in the same order, whatever the reads bring. In the new look each room this person may
// open is a key on its hook.

import type { ReactNode } from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

import WorkspacePage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const notice = (announcement_id: string, message: string, author_role = 'coach') => ({ announcement_id, message, author_name: 'Coach M.', author_role, created_at: '2026-07-30T12:00:00.000Z' });
const NOTICES = [notice('a', 'Open gym moves to 6pm on Thursday.'), notice('b', `Bring wraps. ${'Longword'.repeat(20)}`, 'board-secretary')];
const FLOOR = {
  ok: true, read_at: '2026-11-25T23:12:00.000Z', rounds: [],
  classes: [{ title: 'Bag work', start_at: '2026-11-25T23:00:00.000Z', end_at: '2026-11-26T00:00:00.000Z', room: 'Ring 1', count: 3 }],
};
type Read = object | 'fails' | 'lost' | 'waiting';
interface Server { role?: string | null; session?: Read; notices?: Read; floor?: Read }
let asked: string[] = [];

async function open(look: 'old' | 'new', { role = 'volunteer', session, notices = { ok: true, announcements: NOTICES }, floor = FLOOR }: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  act(() => { createPersistentRoleSession((role ?? 'staff') as 'staff'); });
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const read = url.includes('/auth/session') ? session ?? { authenticated: true, role, account_id: 'vol@example.com', organization_id: 'ppbf-default-org' }
      : url.includes('/announcements/get') ? notices : url.includes('/on-the-floor/classes') ? floor : 'fails';
    if (read === 'waiting') return new Promise(() => {});
    if (read === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve({ ok: read !== 'fails', status: read === 'fails' ? 500 : 200, json: async () => (read === 'fails' ? {} : read) });
  }) as unknown as typeof fetch;
  const { container } = render(<WorkspacePage />);
  await act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });
  return container;
}

/** Every word with the kind of part it stands in, every link, every spoken part, what was asked, and the gate. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  return {
    words,
    links: [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => `${one.tagName} ${one.getAttribute('href')} ${one.textContent}`),
    spoken: [...box.querySelectorAll('[role], [aria-label], [aria-live]')].map((one) => `${one.tagName} ${one.getAttribute('role')} ${one.getAttribute('aria-label')} ${one.textContent}`),
    asked: [...asked],
    gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'),
  };
}
async function bothWays(server: Server) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toBe('staff,volunteer');
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); act(() => clearRoleSession()); });

const EMPTY = 'P No notices have been posted yet.';
const FAILED = 'P Gym notices are temporarily unavailable.';
const LOADING = 'P Loading notices...';
describe('says, links to and asks for what the old look does', () => {
  it.each([
    ['notices up', {}, 'P Open gym moves to 6pm on Thursday.', [EMPTY, FAILED, LOADING]],
    ['a staff member', { role: 'staff' }, 'H1 Staff Workspace', [EMPTY, FAILED, LOADING]],
    ['no notices', { notices: { ok: true, announcements: [] } }, EMPTY, [FAILED, LOADING]],
    ['an answer without a list', { notices: { ok: true } }, EMPTY, [FAILED, LOADING]],
    ['the notices on their way', { notices: 'waiting' }, LOADING, [EMPTY, FAILED]],
    ['notices that failed', { notices: 'fails' }, FAILED, [EMPTY, LOADING]],
    ['notices that never came', { notices: 'lost' }, FAILED, [EMPTY, LOADING]],
    ['the sign-in still being read', { session: 'waiting' }, 'DD Loading...', ['DD Unknown']],
    ['a sign-in that could not be read', { session: 'fails' }, 'DD Unknown', ['DD Loading...']],
    ['a role the page has no word for', { role: 'timekeeper' }, 'H1 timekeeper Workspace', []],
    ['the floor on its way', { floor: 'waiting' }, 'P Checking who is on the floor...', []],
    ['a floor that failed', { floor: 'fails' }, 'P Who is on the floor could not be checked.', ['P No class is running now.']],
    ['nobody on the floor', { floor: { ...FLOOR, classes: [] } }, 'P No class is running now.', []],
  ] as [string, Server, string, string[]][])('with %s', async (_what, server, says, never) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    for (const word of never) expect(seen.words).not.toContain(word);
    expect(seen.asked).toContain('POST /api/pilot/announcements/get {"limit":5}');
  });
});

describe('the key cabinet', () => {
  it('hangs a key, with its tag and its door, for each room and for nothing else', async () => {
    const box = await open('new', {});
    const keys = [...screen.getByRole('heading', { name: 'What You Can Open' }).closest('section')!.querySelectorAll('article')];
    expect(keys.map((key) => [within(key).getByRole('heading').textContent, within(key).getByRole('link').textContent, within(key).getByRole('link').getAttribute('href')])).toEqual([
      ['The Library', 'Open The Library', '/research/chat'],
      ['Research Inbox', 'Open Research Inbox', '/research'],
      ['My Credentials', 'Open My Credentials', '/coach/credentials'],
      ['Your Coaching Growth', 'Open Your Coaching Growth', '/coach/development'],
      ['Help Center', 'Open Help Center', '/help'],
    ]);
    expect(keys.every((key) => key.className === 'key')).toBe(true);
    expect(within(screen.getByRole('heading', { name: 'What Your Sign-In Does Not Open' }).closest('section')!).queryByRole('link')).toBeNull();
    expect(box.innerHTML).not.toMatch(/vol@example\.com|ppbf-default-org/);
  });

  it('keeps a notice that could not be read from looking like an empty spike', async () => {
    await open('new', { notices: 'fails' });
    expect(screen.getByRole('status').className).toContain('unread');
    expect(screen.queryByRole('list')).toBeNull();
  });
});
