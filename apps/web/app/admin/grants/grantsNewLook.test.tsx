/**
 * @jest-environment jsdom
 */

// GRANT OBLIGATIONS IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls, notices, figures and requests, in the same order. The new one is the cash book and the strongbox.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import GrantObligationsPage from './page';

const gates: unknown[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { gates.push(allowedRoles); return children; },
}));

const promise = (obligation_id: string, more: object = {}) => ({
  obligation_id, grant_name: 'Community Youth Grant', funder_name: 'Foundation X', obligation_type: 'report', description: 'Quarterly outcomes report.', due_date: '2020-01-01', status: 'open', completed_at: null, notes: '', ...more,
});
const ITEMS = [
  promise('late'),
  promise('working', { status: 'in_progress', due_date: '2020-03-01', obligation_type: 'acknowledgment' }),
  promise('ahead', { due_date: '2099-01-01', funder_name: 'Foundation Y' }),
  promise('sent', { status: 'submitted', due_date: '2020-01-02', grant_name: 'Equipment Grant', funder_name: '' }),
  promise('done', { status: 'complete', grant_name: 'Equipment Grant', funder_name: '' }),
  promise('let-off', { status: 'waived', obligation_type: 'other' }),
  promise('newer', { status: 'a_word_added_later', due_date: '2099-02-01' }),
];

type Answer = 'saved' | 'refused' | 'lost' | 'waiting';
interface Server { list?: unknown[] | 'fails' | 'lost' | 'waiting'; write?: Answer; csv?: Answer; again?: 'fails' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'old' ? 'old' : 'try');
  asked = [];
  gates.length = 0;
  let reads = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body, blob: async () => new Blob(['x']) });
    const sends = init?.method === 'POST' || init?.method === 'PATCH';
    const csv = url.includes('format=csv');
    if (!sends && !csv) reads += 1;
    const how = sends ? server.write ?? 'saved' : csv ? server.csv ?? 'saved' : reads > 1 && server.again ? server.again : server.list ?? ITEMS;
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'That cannot be done.' }, 403);
    return answer(Array.isArray(how) ? { items: how } : { item: {} });
  }) as unknown as typeof fetch;
  const { container } = render(<GrantObligationsPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const type = (label: string, value: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); };
const fill = async () => {
  await press('Add obligation');
  for (const [label, value] of [['Grant', 'Ring Fund'], ['Funder', 'Foundation Z'], ['Type', 'renewal'], ['Due date', '2027-02-01'], ['What is owed', 'A letter.']]) type(label, value);
};

/** Every word in its order, every control and what it holds, every notice, and every row of the book as a screen reader has it. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(walker.currentNode.textContent);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.id, one.getAttribute('type'), (one as HTMLInputElement).labels?.[0]?.textContent, one.textContent, one.getAttribute('href'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const notices = [...box.querySelectorAll('.badge, .empty, .working, [role="alert"]')].map((one) => `${one.className.replace(/ print.*/, '')} ${one.textContent}`);
  const rows = screen.queryAllByRole('row').map((row) => [...within(row).queryAllByRole('columnheader'), ...within(row).queryAllByRole('cell')].map((cell) => cell.textContent));
  const tickets = [...box.querySelectorAll('ul > li')].map((one) => one.textContent);
  const onPaper = [...box.querySelectorAll(String.raw`.print\:hidden`)].map((one) => one.textContent);
  return { words, offers, notices, rows, tickets, onPaper, gate: gates.at(-1), asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    expect(box.querySelector('.box') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].words.length).toBeGreaterThan(5);
  expect(seen[1].gate).toEqual(['admin']);
  return seen[1];
}

const sight = jest.fn();
beforeEach(() => {
  window.localStorage.clear();
  sight.mockClear();
  Element.prototype.scrollIntoView = sight;
  Object.assign(URL, { createObjectURL: jest.fn(() => 'blob:report'), revokeObjectURL: jest.fn() });
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
});
afterEach(() => { cleanup(); jest.restoreAllMocks(); });

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['promises late, under way, ahead and settled', {}, 'Quarterly outcomes report.'],
    ['none on record', { list: [] }, 'No obligations on record'],
    ['the list on its way', { list: 'waiting' }, 'Loading obligations...'],
    ['a list that failed', { list: 'fails' }, 'Obligations could not be read'],
    ['a list that never came', { list: 'lost' }, 'Failed to fetch'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.words.includes('No obligations on record')).toBe(says === 'No obligations on record');
    expect(seen.asked).toEqual(['GET /api/pilot/admin/grant-obligations ']);
  });

  it('with every ticket, tag and figure where it was', async () => {
    const seen = await bothWays({});
    expect(seen.tickets).toHaveLength(ITEMS.length);
    expect(seen.notices.filter((one) => one.endsWith('overdue'))).toHaveLength(2);
    expect(seen.rows).toHaveLength(4);
    expect(seen.rows).toContainEqual(['Community Youth Grant', 'Foundation X', '4', '3', '1', '2']);
    expect(seen.rows).toContainEqual(['Equipment Grant', '—', '2', '0', '2', '0']);
    expect(seen.offers.filter((one) => /\|(Start|Mark submitted|Mark complete|Back to in progress|Reopen)\|/.test(one))).toHaveLength(10);
  });

  it.each(['saved', 'refused', 'lost', 'waiting'] as const)('with a new promise that is %s', async (how) => {
    const seen = await bothWays({ write: how }, async () => { await fill(); await press('Save obligation'); });
    expect(seen.asked.filter((one) => one.startsWith('POST'))).toEqual(['POST /api/pilot/admin/grant-obligations {"grant_name":"Ring Fund","funder_name":"Foundation Z","obligation_type":"renewal","description":"A letter.","due_date":"2027-02-01","notes":""}']);
    expect(seen.words.includes('Close form')).toBe(how !== 'saved');
    expect(seen.words.includes('Saving…')).toBe(how === 'waiting');
    expect(seen.notices.some((one) => one.startsWith('alert'))).toBe(how === 'refused' || how === 'lost');
  });

  it.each(['saved', 'refused', 'lost', 'waiting'] as const)('with a ticket moved on that is %s', async (how) => {
    const seen = await bothWays({ write: how }, () => press('Mark submitted'));
    expect(seen.asked.filter((one) => one.startsWith('PATCH'))).toEqual(['PATCH /api/pilot/admin/grant-obligations {"obligation_id":"late","status":"submitted"}']);
    expect(seen.asked).toHaveLength(how === 'saved' ? 3 : 2);
    expect(seen.offers.filter((one) => one.endsWith('|true'))).toHaveLength(how === 'waiting' ? 2 : 0);
  });

  it('with a save that worked and a list that then could not be read: the tickets stay, the report goes', async () => {
    const seen = await bothWays({ again: 'fails' }, () => press('Mark submitted'));
    expect(seen.tickets).toHaveLength(ITEMS.length);
    expect(seen.rows).toEqual([]);
    expect(seen.words).toContain('Unable to load grant obligations.');
  });

  it('with the report narrowed, turned round and downloaded', async () => {
    const narrowed = await bothWays({}, async () => { type('Show', 'open'); type('Due to', '2020-02-01'); await press('Download CSV'); });
    expect(narrowed.rows).toContainEqual(['Community Youth Grant', 'Foundation X', '1', '1', '0', '1']);
    expect(narrowed.asked.at(-1)).toContain('format=csv&state=open&to=2020-02-01');
    const none = await bothWays({}, () => type('Due from', '2100-01-01'));
    expect(none.words).toContain('No obligations match.');
    const print = jest.spyOn(window, 'print').mockImplementation(() => undefined);
    const turned = await bothWays({}, async () => { type('Due from', '2020-02-01'); type('Due to', '2020-01-01'); await press('Print'); await press('Download CSV'); });
    expect(print).not.toHaveBeenCalled();
    expect(turned.words.filter((one) => one === 'Choose a From date on or before the To date.')).toHaveLength(2);
    expect(turned.asked).toHaveLength(1);
    expect((await bothWays({ csv: 'refused' }, () => press('Download CSV'))).words).toContain('Download failed');
  });
});

describe('the strongbox', () => {
  it('has a red stub for what is overdue and a punched ticket for what is settled, and no other', async () => {
    const box = await open('new', {});
    const drawn = [...box.querySelectorAll('.ticket')].map((one) => [one.classList.contains('late'), one.classList.contains('punched')].join());
    expect(drawn).toEqual(['true,false', 'true,false', 'false,false', 'false,true', 'false,true', 'false,true', 'false,false']);
    for (const one of box.querySelectorAll('.ticket')) expect(within(one as HTMLElement).queryByText('overdue') !== null).toBe(one.classList.contains('late'));
  });

  it('calls nothing overdue on the day it is due, by the gym\'s own calendar', async () => {
    // Ten at night on the first of July at the gym, and already the second by the server's clock.
    jest.useFakeTimers({ now: new Date('2026-07-02T02:00:00.000Z'), doNotFake: ['queueMicrotask', 'nextTick'] });
    try {
      const list = [promise('yesterday', { due_date: '2026-06-30', description: 'Due yesterday.' }), promise('today', { due_date: '2026-07-01', description: 'Due today.' }), promise('tomorrow', { due_date: '2026-07-02', description: 'Due tomorrow.' })];
      const seen = await bothWays({ list });
      expect(seen.tickets.map((one) => [one?.match(/Due \w+\./)?.[0], one?.includes('overdue')])).toEqual([['Due yesterday.', true], ['Due today.', false], ['Due tomorrow.', false]]);
      expect(seen.rows).toContainEqual(['Community Youth Grant', 'Foundation X', '3', '3', '0', '1']);
      const box = await open('new', { list });
      expect([...box.querySelectorAll('.ticket')].map((one) => one.classList.contains('late'))).toEqual([true, false, false]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('names each figure in the book by its column', async () => {
    await open('new', {});
    const [head, ...rows] = screen.getAllByRole('row');
    const names = within(head).getAllByRole('columnheader').map((one) => one.textContent);
    expect(names).toEqual(['Grant', 'Funder', 'Obligations', 'Open', 'Settled', 'Overdue']);
    for (const row of rows) expect(within(row).getAllByRole('cell').map((one) => one.getAttribute('data-label'))).toEqual(names);
  });

  it('brings a refusal into sight, each time, and nothing when it works', async () => {
    await open('new', { write: 'refused' });
    expect(sight).not.toHaveBeenCalled();
    await press('Mark submitted');
    await press('Mark submitted');
    expect(sight).toHaveBeenCalledTimes(2);
    expect(sight.mock.contexts[0]).toBe(screen.getByRole('alert'));
    sight.mockClear();
    await open('new', {});
    await press('Mark submitted');
    expect(sight).not.toHaveBeenCalled();
  });
});
