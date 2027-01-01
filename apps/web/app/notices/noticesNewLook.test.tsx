/**
 * @jest-environment jsdom
 */

// NOTICES IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices and requests, in the same order. The new one hangs each row of the register as a sheet of its own.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import type { AnnouncementItem } from '@/components/AnnouncementBanner';
import { LOOK_KEY } from '@/components/look/looks';

import NoticesPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
let mockRole = 'coach';
jest.mock('@/components/usePilotSession', () => ({ usePilotSession: () => ({ role: mockRole, loading: false }) }));

const notice = (announcement_id: string, message: string, more: Partial<AnnouncementItem> = {}): AnnouncementItem => ({
  announcement_id, message, author_name: 'Coach M.', author_role: 'coach', created_at: '2026-07-30T12:00:00.000Z', placement: 'gym_notices', kind: 'notice', active: true, starts_at: null, ends_at: null, ...more,
});
const ITEMS = [
  notice('live', 'Gloves on at 5.'),
  notice('up', 'Hands up, chin down.', { kind: 'motivation', placement: 'everywhere', author_role: 'board-secretary' }),
  notice('soon', 'Sign-ups open Monday.', { starts_at: '2099-01-01T00:00:00.000Z', placement: 'parent_hub' }),
  notice('over', 'Last week only.', { ends_at: '2020-01-01T00:00:00.000Z', author_role: '' }),
  notice('down', 'Pulled down.', { active: false }),
];
// What the server sends the board: no text and no author (announcements.ts projectAnnouncementForBoard).
const FOR_THE_BOARD = ITEMS.map((one) => ({ ...one, message: undefined, author_name: undefined }));
interface Server { role?: string; list?: unknown[] | 'fails' | 'lost' | 'waiting'; more?: object; write?: 'refused' | 'lost' | 'saved' | 'waiting' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockRole = server.role ?? 'coach';
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const how = url.endsWith('/get') ? server.list ?? ITEMS : server.write ?? 'saved';
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'That cannot be done.' }, 403);
    if (url.endsWith('/get')) return answer({ ok: true, announcements: how, ...server.more });
    const sent = JSON.parse(String(init?.body)) as { announcement_id?: string; active?: boolean };
    return answer({ ok: true, announcement: { ...ITEMS.find((one) => one.announcement_id === sent.announcement_id), active: sent.active } });
  }) as unknown as typeof fetch;
  const { container } = render(<NoticesPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const write = () => {
  fireEvent.change(screen.getByPlaceholderText('What should this surface say?'), { target: { value: 'Ring is closed Friday.' } });
  fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Coach M.' } });
  fireEvent.change(screen.getByLabelText('Placement'), { target: { value: 'coach_workspace' } });
};

/** Every word with the kind of part it stands in, every control, every notice, and every row as a screen reader has it. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.id, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), one.getAttribute('placeholder'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const notices = [...box.querySelectorAll('.badge, .empty, [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  const rows = screen.queryAllByRole('row').map((row) => [...within(row).queryAllByRole('columnheader'), ...within(row).queryAllByRole('cell')].map((cell) => cell.textContent));
  return { words, offers, notices, rows, asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['live, waiting, run out and taken down', {}, 'SPAN RETIRED'],
    ['nothing posted yet', { list: [] }, 'DIV Nothing on the board.'],
    ['the list on its way', { list: 'waiting' }, 'P Reading notices...'],
    ['a list that failed', { list: 'fails' }, 'P Could not be read. Whether this surface shows a banner is unknown.'],
    ['a list that never came', { list: 'lost' }, 'P Failed to fetch'],
    ['the board, who are not sent the text', { role: 'board', list: FOR_THE_BOARD, more: { author_seats: ['board-treasurer', 'board-secretary'] } }, 'P Notice text and author names are not shown to the board role.'],
    ['a board member with no seat', { role: 'board', list: [], more: { author_seats: [] } }, 'P You hold no board seat, so you cannot post a notice as one.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual(['POST /api/pilot/announcements/get {"view":"authoring","limit":25}']);
  });

  it('has a row, with every cell in it, for each notice on the board', async () => {
    const { rows } = await bothWays({});
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((row) => row.length > 1 && row.some(Boolean))).toBe(true);
  });

  it('with somebody else\'s notice among them: no button on it', async () => {
    const seen = await bothWays({ more: { editable_announcement_ids: ['live'] } });
    expect(seen.offers.filter((one) => /\|(Retire|Restore)\|/.test(one))).toHaveLength(1);
  });

  it.each([
    ['saved', 'status ▣Desk notePublished.'],
    ['refused', 'status ▣Desk noteThat cannot be done.'],
    ['lost', 'status ▣Desk noteFailed to fetch'],
  ] as const)('with a new notice that is %s', async (how, says) => {
    const seen = await bothWays({ write: how }, async () => { write(); await press('Publish'); });
    expect(seen.notices).toContain(says);
    expect(seen.asked.filter((one) => one.includes('/post'))).toHaveLength(1);
  });

  it('with a new notice on its way: pressed twice, sent once', async () => {
    const seen = await bothWays({ write: 'waiting' }, async () => { write(); await press('Publish'); await press('Publishing...'); });
    expect(seen.asked.filter((one) => one.includes('/post'))).toHaveLength(1);
  });

  it('with a window that closes before it opens', async () => {
    const seen = await bothWays({}, () => {
      write();
      fireEvent.change(screen.getByLabelText('Starts (optional)'), { target: { value: '2026-08-08T10:00' } });
      fireEvent.change(screen.getByLabelText('Ends (optional)'), { target: { value: '2026-08-01T10:00' } });
    });
    expect(seen.words).toContain('P The end time must be after the start time.');
    expect(seen.offers).toContain('BUTTON||Publish||||true');
  });

  it.each([
    ['Retire', 'saved', 'Retired. It no longer renders anywhere.'],
    ['Restore', 'saved', 'Restored.'],
    ['Retire', 'refused', 'That cannot be done.'],
    ['Retire', 'lost', 'Failed to fetch'],
  ] as const)('with %s that is %s', async (button, how, says) => {
    const seen = await bothWays({ write: how }, () => press(button));
    expect(seen.notices).toContain(`status ▣Desk note${says}`);
    expect(seen.asked.filter((one) => one.includes('/update'))).toHaveLength(1);
  });
});

describe('the sheets', () => {
  it('hang by how they stand, and every fact has its column\'s name beside it', async () => {
    await open('new', {});
    const [head, ...rows] = screen.getAllByRole('row');
    const names = within(head).getAllByRole('columnheader').map((one) => one.textContent);
    expect(rows.map((row) => row.className.split(' ')[1])).toEqual(['live', 'live', 'scheduled', 'expired', 'retired']);
    for (const row of rows) expect(within(row).getAllByRole('cell').map((one) => one.getAttribute('data-label'))).toEqual(names);
  });

  it('are hung again when one is taken down', async () => {
    await open('new', {});
    await press('Retire');
    const row = screen.getAllByRole('row')[1];
    expect(row.className).toContain('retired');
    expect(within(row).getByText('RETIRED')).toBeTruthy();
  });

  it('are typed for a notice and written by hand for a line to lift people, on the board, in the machine and in the preview', async () => {
    const box = await open('new', {});
    expect([...box.querySelectorAll('li.written')].every((one) => one.textContent?.startsWith('Motivation'))).toBe(true);
    const machine = screen.getByPlaceholderText('What should this surface say?');
    expect(machine.className).toContain('typed');
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'motivation' } });
    expect(machine.className).toContain('written');
    expect(box.querySelector('article.sheet')?.className).toContain('written');
  });
});
