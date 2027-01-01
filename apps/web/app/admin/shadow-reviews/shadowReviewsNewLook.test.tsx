/**
 * @jest-environment jsdom
 */

// SHADOW HUMAN REVIEW IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls, notices and requests. Where the new one differs on purpose it is held at the foot of this file: a refusal
// stands on the ticket it is about, and tickets of the last list never hang under the name of the next.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import ShadowReviewsPage from './page';

const mockGate: string[][] = [];
jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => { mockGate.push(allowedRoles); return <main>{children}</main>; },
}));

const ticket = (review_id: string, more: object = {}) => ({
  review_id, conversation_id: 'conv-1', category: 'urgent_personal_symptom', severity: 'critical', summary: `Summary of ${review_id}.`, status: 'open',
  metadata: { classification: 'urgent_personal_symptom', safetyReasons: ['chest_pain'] }, reviewed: false, reviewed_at: null, created_at: '2026-08-01T12:00:00.000Z',
  account_name: 'Sample Athlete', account_role: 'athlete', account_age_band: 'under_18', reviewer_name: null, reviewer_role: null, ...more,
});
/** Every severity and status the server can send, one of each it cannot, and a ticket with nothing recorded. */
const TICKETS = [
  ticket('one'),
  ticket('two', { severity: 'high', status: 'in_review', reviewed: true, reviewed_at: '2026-08-02T09:00:00.000Z', reviewer_name: 'Sample Office Admin', reviewer_role: 'organization_admin' }),
  ticket('three', { severity: 'moderate', metadata: null, category: 'library_no_evidence', account_name: null, account_role: 'parent', account_age_band: null }),
  ticket('four', { severity: 'unheard_of', status: 'resolved', metadata: {} }),
  ticket('five', { status: 'dismissed', reviewed: true, reviewer_role: 'organization_admin' }),
  ticket('six', { status: 'unheard_of', created_at: 'not a date' }),
];
const EXCHANGE = {
  recorded: true, subject: { role: 'athlete', ageBand: 'under_18' },
  userMessage: { messageId: 'u1', content: 'A made-up question.\nOn two lines.', createdAt: '2026-08-01T12:00:00.000Z' },
  assistantMessage: { messageId: 'a1', content: 'A made-up answer.', createdAt: '2026-08-01T12:00:00.001Z', responseState: 'filtered' },
};
type Answer = object | 'fails' | 'lost' | 'waiting';
interface Server { list?: Answer; overflow?: Answer; next?: Answer; exchange?: Answer; write?: Answer | ((id: string) => Answer | Promise<Answer>) }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
const list = (reviews: unknown[], nextCursor: string | null = null) => ({ reviews, nextCursor });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    let how: Answer;
    if (init?.method === 'PATCH') {
      const write = server.write ?? { ok: true };
      how = typeof write === 'function' ? await write((JSON.parse(String(init.body)) as { reviewId: string }).reviewId) : write;
    } else if (url.includes('reviewId=')) how = server.exchange ?? { exchange: EXCHANGE };
    else if (url.includes('after=')) how = server.next ?? list([]);
    else how = (url.includes('list=overflow') ? server.overflow : undefined) ?? server.list ?? list(TICKETS);
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') throw new TypeError('Failed to fetch');
    if (how === 'fails') return { ok: false, status: 500, json: async () => ({}) };
    const refused = 'error' in (how as object);
    return { ok: !refused, status: refused ? 403 : 200, json: async () => how };
  }) as unknown as typeof fetch;
  const { container } = render(<ShadowReviewsPage />);
  await settle();
  expect(container.querySelector('main > .room') !== null).toBe(look === 'new');
  return container;
}
const press = async (name: string | RegExp, inside?: HTMLElement) => {
  fireEvent.click((inside ? within(inside) : screen).getAllByRole('button', { name })[0]);
  await settle();
};
const row = (id: string) => screen.getAllByRole('listitem').find((one) => one.textContent?.includes(`Summary of ${id}.`)) as HTMLElement;

/** Every word with the kind of part it stands in, every control, every notice, and what was asked of the server. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('button, summary, nav, section')].map((one) => [one.tagName, one.textContent, one.getAttribute('aria-label'), one.getAttribute('aria-pressed'), one.getAttribute('aria-current'), (one as HTMLButtonElement).disabled].join('|'));
  const notices = [...box.querySelectorAll('[role="alert"], [role="status"], .badge')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  return { words, offers, notices, asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> = async () => {}, moved = false) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    await then();
    const one = told(box);
    // A refusal that stands on its ticket is the same words in another place.
    seen.push(moved ? { ...one, words: one.words.sort(), notices: one.notices.sort() } : one);
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

it.each(['old', 'new'] as const)('lets in an administrator and nobody else, in the %s look', async (look) => {
  mockGate.length = 0;
  await open(look, {});
  expect(mockGate.length).toBeGreaterThan(0);
  for (const roles of mockGate) expect(roles).toEqual(['admin']);
});

describe('says, offers and asks for what the old look does', () => {
  it('with a ticket in every state, one nobody has heard of among them', async () => {
    const seen = await bothWays({});
    expect(seen.notices).toEqual([
      expect.stringContaining('status ▲3 critical tickets waiting.'),
      'null ▲CRITICAL', 'null ▲HIGH', 'null ◉MODERATE', 'null ◉MODERATE', 'null ▲CRITICAL', 'null ▲CRITICAL',
    ]);
    expect(seen.asked).toEqual(['GET /api/pilot/shadow/reviews?status=open ']);
    // The three that are open or in review have their controls; the closed, and the unheard of, have none.
    expect(seen.offers.filter((one) => one.startsWith('BUTTON|Resolved — acted on in the gym'))).toHaveLength(3);
    expect(seen.offers.filter((one) => one.startsWith('BUTTON|I am looking at this'))).toHaveLength(2);
    expect(seen.offers.filter((one) => one.startsWith('SUMMARY|What the boundary recorded'))).toHaveLength(4);
  });

  it.each([
    ['nothing waiting', { list: list([]) }, 'P Nothing waiting. Tickets appear when SHADOW sends a chat or generated result for human review.'],
    ['the list on its way', { list: 'waiting' }, 'P Loading…'],
    ['a list that failed', { list: 'fails' }, 'SPAN Could not load the review queue.'],
    ['a list that was refused', { list: { error: 'Not for this account.' } }, 'SPAN Not for this account.'],
    ['a list that was refused without a word', { list: { error: '' } }, 'SPAN Could not load the review queue.'],
    ['a list that never came', { list: 'lost' }, 'SPAN Could not reach the review queue.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const { words } = await bothWays(server);
    expect(words).toContain(says);
    expect(words.filter((one) => /Nothing waiting|Loading|Could not|Not for this/.test(one))).toEqual([says]);
  });

  it('with Overflow picked, and then a status in it', async () => {
    const seen = await bothWays({ overflow: list([]) }, async () => { await press('Overflow'); await press('Dismissed'); });
    expect(seen.words).toContain('P No dismissed tickets in Overflow.');
    expect(seen.words.some((one) => one.startsWith('P Overflow holds tickets that came in after'))).toBe(true);
    expect(seen.offers).toContain('BUTTON|Overflow||true||false');
    expect(seen.offers).toContain('BUTTON|Dismissed|||page|false');
    expect(seen.asked).toHaveLength(3);
  });

  it.each([
    ['read', {}, 'DT What SHADOW sent instead (the answer was withheld)'],
    ['read, its question not stored and its asker not known', { exchange: { exchange: { ...EXCHANGE, subject: { role: null, ageBand: 'age_not_on_record' }, userMessage: null, assistantMessage: { ...EXCHANGE.assistantMessage, responseState: 'ok' } } } }, 'DD The question is not stored.'],
    ['not recorded', { exchange: { exchange: { recorded: false, reason: 'x' } } }, 'P Exchange not recorded — this ticket does not name a stored message.'],
    ['on its way', { exchange: 'waiting' }, 'P Reading the flagged exchange…'],
    ['refused', { exchange: { error: 'Not found' } }, 'SPAN Not found'],
    ['failed', { exchange: 'fails' }, 'SPAN Could not read this exchange.'],
    ['lost', { exchange: 'lost' }, 'SPAN Could not reach the review queue.'],
  ] as [string, Server, string][])('with an exchange that is %s', async (_what, server, says) => {
    const seen = await bothWays(server, () => press(/Read the flagged exchange/));
    expect(seen.words).toContain(says);
    expect(seen.asked.slice(1)).toEqual(['GET /api/pilot/shadow/reviews?reviewId=one ']);
  });

  it.each([
    ['I am looking at this', 'in_review'], ['Resolved — acted on in the gym', 'resolved'], ['Dismiss — nothing to act on', 'dismissed'],
  ])('with "%s" pressed: one change sent, and the list read again', async (name, status) => {
    const seen = await bothWays({}, () => press(name));
    expect(seen.asked.slice(1)).toEqual([`PATCH /api/pilot/shadow/reviews {"reviewId":"one","status":"${status}"}`, 'GET /api/pilot/shadow/reviews?status=open ']);
  });

  it('with a change on its way: that ticket\'s buttons wait, and so does the next 200', async () => {
    const seen = await bothWays({ list: list(TICKETS, 'six'), write: 'waiting' }, () => press('I am looking at this'));
    expect(seen.offers.filter((one) => one.endsWith('|true'))).toHaveLength(4);
  });

  it.each([
    ['refused', { error: 'review not found' }, 'review not found'], ['failed', 'fails', 'That change was refused.'], ['lost', 'lost', 'Could not reach the review queue.'],
  ] as [string, Answer, string][])('with a change that is %s', async (_what, write, says) => {
    const seen = await bothWays({ write }, () => press('I am looking at this'), true);
    expect(seen.words).toContain(`SPAN ${says}`);
  });

  it.each([
    ['comes', list([ticket('seven')]), 'P Summary of seven.'],
    ['fails', 'fails', 'SPAN Could not load the next tickets. Reload the page to start the list again.'],
    ['is lost', 'lost', 'SPAN Could not reach the review queue.'],
  ] as [string, Answer, string][])('with a next 200 that %s', async (_what, next, says) => {
    const seen = await bothWays({ list: list(TICKETS, 'six'), next }, () => press('Show the next 200'), true);
    expect(seen.words).toContain(says);
    expect(seen.asked.slice(1)).toEqual(['GET /api/pilot/shadow/reviews?status=open&after=six ']);
  });
});

describe('the clipboards', () => {
  it('draw nothing with a class no sheet has, and every button and tag is the house look\'s', async () => {
    const box = await open('new', { list: list(TICKETS, 'six') });
    await press(/Read the flagged exchange/);
    await press('Overflow');
    await press(/Read the flagged exchange/);
    const sheet = readFileSync(path.join(__dirname, 'Clipboards.module.css'), 'utf8');
    const used = new Set([...box.querySelectorAll('[class]')].flatMap((one) => one.className.split(/\s+/)).filter((one) => !/^(btn|badge|alert|t)(-|$)/.test(one)));
    expect(used.size).toBeGreaterThan(12);
    expect([...used].filter((one) => !new RegExp(`\\.${one}\\b`).test(sheet))).toEqual([]);
    const buttons = screen.getAllByRole('button');
    expect(buttons.length).toBeGreaterThan(10);
    for (const button of buttons) expect(button.className).toMatch(/\bbtn\b/);
    expect(within(row('one')).getByText('CRITICAL').className).toBe('badge badge--restricted');
    expect(within(row('three')).getByText('MODERATE').className).toBe('badge badge--monitor');
  });

  it('names people by recorded name, role and age band, says when no name is recorded, and prints no login', async () => {
    // The server sends neither of these two fields; they are here so that a page which read one would be caught.
    const stray = { account_id: 'sample.login@example.invalid', reviewed_by: 'office.login@example.invalid' };
    let say: (answer: Answer) => void = () => {};
    const box = await open('new', {
      list: list([
        ticket('one', { ...stray, reviewed: true, reviewer_name: 'Sample Office Admin', reviewer_role: 'organization_admin' }),
        ticket('two', { ...stray, account_name: null }),
      ]),
      overflow: list([]),
      write: () => new Promise<Answer>((resolve) => { say = resolve; }),
    });
    const said = (id: string, term: string) => within(row(id)).getByText(term).nextElementSibling?.textContent;
    expect(said('one', 'Person')).toBe('Sample Athlete · Athlete · under 18');
    expect(said('one', 'Last touched by')).toMatch(/^Sample Office Admin · Gym Admin · /);
    expect(said('two', 'Person')).toBe('Athlete · name not recorded · under 18');
    // Markup and all, so an accessible name or a title is read too.
    expect(box.innerHTML).not.toMatch(/login|@|undefined/);
    // The one notice that names a ticket away from its form.
    await press(/^Dismiss/, row('two'));
    await press('Overflow');
    say({ error: 'review not found' });
    await settle();
    expect(screen.getByRole('alert').textContent).toContain(' · Athlete · name not recorded · under 18: review not found');
    expect(box.innerHTML).not.toMatch(/login|@|undefined/);
  });

  it('two changes out at once: each ticket waits for its own answer, and each keeps its own refusal', async () => {
    const say: Record<string, (answer: Answer) => void> = {};
    await open('new', { write: (id) => new Promise<Answer>((resolve) => { say[id] = resolve; }) });
    await press(/^Dismiss/, row('one'));
    await press(/^Dismiss/, row('two'));
    const waits = (id: string) => (within(row(id)).getByRole('button', { name: /^Dismiss/ }) as HTMLButtonElement).disabled;
    expect([waits('one'), waits('two'), waits('three')]).toEqual([true, true, false]);

    say.one({ error: 'The first no.' });
    await settle();
    expect([waits('one'), waits('two')]).toEqual([false, true]);
    expect(within(row('one')).getByRole('alert').textContent).toContain('The first no.');

    say.two({ error: 'The second no.' });
    await settle();
    expect(within(row('one')).getByRole('alert').textContent).toContain('The first no.');
    expect(within(row('two')).getByRole('alert').textContent).toContain('The second no.');
    expect(screen.getAllByRole('alert')).toHaveLength(2);

    // Pressed again, that ticket's word goes and the other's stays; and another ticket that goes through takes neither away.
    await press(/^Resolved — /, row('one'));
    expect(screen.getAllByRole('alert').map((one) => one.textContent)).toEqual(['▲The second no.']);
    say.one({ ok: true });
    await settle();
    expect(within(row('two')).getByRole('alert').textContent).toContain('The second no.');
  });

  it('a refusal that comes after another list was picked is said over it, and names its ticket', async () => {
    let say: (answer: Answer) => void = () => {};
    await open('new', { overflow: list([]), write: () => new Promise<Answer>((resolve) => { say = resolve; }) });
    await press(/^Dismiss/, row('one'));
    await press('Overflow');
    say({ error: 'review not found' });
    await settle();
    expect(screen.getByRole('alert').textContent).toMatch(/^▲urgent personal symptom · .+ · Sample Athlete · Athlete · under 18: review not found$/);
    // The list itself was read, and is empty: it still says so.
    expect(screen.getByText('Nothing in Overflow.')).toBeTruthy();
  });

  it.each(['old', 'new'] as const)('while another status is read, no ticket of the last one hangs under its name, or is counted, in the %s look', async (look) => {
    const box = await open(look, {});
    expect(screen.getAllByRole('listitem')).toHaveLength(TICKETS.length);
    (global.fetch as jest.Mock).mockImplementation(() => new Promise(() => {}));
    await press('Resolved');
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    await press('Open');
    expect(box.querySelector('[role="status"]')).toBeNull();
  });

  it('a ticket refused after another was pressed says so on its form, and moves the page to nobody', async () => {
    const moved = jest.fn();
    window.HTMLElement.prototype.scrollIntoView = moved;
    const say: Record<string, (answer: Answer) => void> = {};
    await open('new', { write: (id) => new Promise<Answer>((resolve) => { say[id] = resolve; }) });
    await press(/^Dismiss/, row('three'));
    await press(/^Dismiss/, row('one'));
    say.three({ error: 'The first no.' });
    await settle();
    expect(within(row('three')).getByRole('alert').textContent).toContain('The first no.');
    expect(moved).not.toHaveBeenCalled();
    say.one({ error: 'The second no.' });
    await settle();
    expect(moved.mock.instances).toEqual([within(row('one')).getByRole('alert')]);
  });

  it.each([
    ['I am looking at this', 'In review'], ['Resolved — acted on in the gym', 'Resolved'], ['Dismiss — nothing to act on', 'Dismissed'],
  ])('a second "%s" where the first was pressed never reaches the next ticket', async (button, says) => {
    const left = new Set(['one', 'three', 'seven']);
    const now = () => list(['one', 'three', 'seven'].filter((id) => left.has(id)).map((id) => ticket(id)));
    await open('new', { list: now(), write: (id) => { left.delete(id); return { ok: true }; } });
    const read = (global.fetch as jest.Mock).getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<unknown>;
    (global.fetch as jest.Mock).mockImplementation((input: unknown, init?: RequestInit) => (init?.method === 'PATCH' || String(input).includes('reviewId=') ? read(input, init) : Promise.resolve({ ok: true, json: async () => now() })));
    const order = () => screen.getAllByRole('listitem').map((one) => /Summary of (\w+)/.exec(one.textContent ?? '')?.[1]);
    // Opened first, so its words stand over the buttons: they stay, and nothing below comes up.
    await press(/Read the flagged exchange/, row('one'));
    await press(button, row('one'));
    expect(order()).toEqual(['one', 'three', 'seven']);
    expect(within(row('one')).queryAllByRole('button')).toHaveLength(0);
    expect(within(row('one')).getByRole('status').textContent).toBe(says);
    expect(within(row('one')).getByText('A made-up answer.')).toBeTruthy();
    expect(screen.getAllByRole('status')[0].textContent).toContain('2 critical tickets waiting.');
    expect(within(row('three')).getAllByRole('button')).toHaveLength(4);
    await press(button, row('three'));
    await press(button, row('seven'));
    expect(order()).toEqual(['one', 'three', 'seven']);
    expect(screen.getByText(/^Nothing waiting\./)).toBeTruthy();
    expect(asked.filter((one) => one.startsWith('PATCH')).map((one) => (JSON.parse(one.slice(one.indexOf('{'))) as { reviewId: string }).reviewId)).toEqual(['one', 'three', 'seven']);
    // Another status reads them away.
    await press('Dismissed');
    await press('Open');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('a decision that was taken is still said on its ticket when the list cannot be read after it', async () => {
    let read = 0;
    await open('new', {});
    const answer = (global.fetch as jest.Mock).getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<unknown>;
    (global.fetch as jest.Mock).mockImplementation((input: unknown, init?: RequestInit) => { if (init?.method === 'PATCH') return answer(input, init); read += 1; return Promise.reject(new TypeError('Failed to fetch')); });
    await press(/^Resolved — /, row('one'));
    expect(read).toBe(1);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(within(row('one')).getByRole('status').textContent).toBe('Resolved');
    expect(screen.getByRole('alert').textContent).toBe('▲Could not reach the review queue.');
  });

  it.each(['old', 'new'] as const)('a list that could not be read is never called empty, whatever another ticket is told meanwhile, in the %s look', async (look) => {
    // Two decisions out at once. The first is taken and the list cannot be read after it; then the second is refused.
    const say: Record<string, (answer: Answer) => void> = {};
    let readable = true;
    await open(look, { write: (id) => new Promise<Answer>((resolve) => { say[id] = resolve; }) });
    const answer = (global.fetch as jest.Mock).getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<unknown>;
    (global.fetch as jest.Mock).mockImplementation((input: unknown, init?: RequestInit) => (init?.method === 'PATCH' || readable ? answer(input, init) : Promise.reject(new TypeError('Failed to fetch'))));
    await press(/^Dismiss/, row('one'));
    await press(/^Dismiss/, row('two'));
    readable = false;
    say.one({ ok: true });
    await settle();
    const told = () => screen.getAllByRole('alert').map((one) => one.textContent);
    expect(told()).toEqual(['▲Could not reach the review queue.']);
    say.two({ error: 'The second no.' });
    await settle();
    expect(screen.queryByText(/^Nothing waiting/)).toBeNull();
    expect(told()).toEqual(['▲Could not reach the review queue.', '▲The second no.']);
    // Once a list is read, nothing is said over it.
    readable = true;
    await press('Resolved');
    expect(screen.queryByText(/Could not reach the review queue/)).toBeNull();
  });

  it('and once a list is read again, by the next decision, nothing is said over it any more', async () => {
    const say: Record<string, (answer: Answer) => void> = {};
    let readable = true;
    await open('new', { write: (id) => new Promise<Answer>((resolve) => { say[id] = resolve; }) });
    const answer = (global.fetch as jest.Mock).getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<unknown>;
    (global.fetch as jest.Mock).mockImplementation((input: unknown, init?: RequestInit) => (init?.method === 'PATCH' || readable ? answer(input, init) : Promise.reject(new TypeError('Failed to fetch'))));
    await press(/^Dismiss/, row('one'));
    await press(/^Dismiss/, row('two'));
    readable = false;
    say.one({ ok: true });
    await settle();
    expect(screen.getByRole('alert').textContent).toBe('▲Could not reach the review queue.');
    readable = true;
    say.two({ ok: true });
    await settle();
    expect(screen.queryAllByRole('alert')).toEqual([]);
    // And one that could not be read is not said over the next list while that is on its way.
    readable = false;
    await press('Resolved');
    expect(screen.getByRole('alert').textContent).toBe('▲Could not reach the review queue.');
    (global.fetch as jest.Mock).mockImplementation(() => new Promise(() => {}));
    await press('Open');
    expect(screen.queryAllByRole('alert')).toEqual([]);
  });

  it('the list and the status that are picked are drawn apart from the others, and each severity has its own tag', async () => {
    const box = await open('new', {});
    const filled = (nav: string) => within(screen.getByRole('navigation', { name: nav })).getAllByRole('button').filter((one) => one.className === 'btn').map((one) => one.textContent);
    const plain = (nav: string) => within(screen.getByRole('navigation', { name: nav })).getAllByRole('button').filter((one) => one.className === 'btn btn--ghost').map((one) => one.textContent);
    expect([filled('Review status'), plain('Review status')]).toEqual([['Open'], ['In review', 'Resolved', 'Dismissed']]);
    expect([filled('Which list'), plain('Which list')]).toEqual([['Review'], ['Overflow']]);
    await press('Resolved');
    expect([filled('Review status'), plain('Review status')]).toEqual([['Resolved'], ['Open', 'In review', 'Dismissed']]);
    expect(Object.fromEntries([...box.querySelectorAll('.badge')].map((one) => [one.textContent, one.className]))).toEqual({
      '▲CRITICAL': 'badge badge--restricted', '▲HIGH': 'badge badge--restricted', '◉MODERATE': 'badge badge--monitor',
    });
    const acts = within(row('one')).getAllByRole('button').map((one) => `${one.className}: ${one.textContent}`);
    expect(acts.slice(1)).toEqual(['btn btn--secondary: I am looking at this', 'btn: Resolved — acted on in the gym', 'btn btn--ghost: Dismiss — nothing to act on']);
  });

  it('brings a refusal into sight for somebody still where they pressed, and moves nobody who has gone on', async () => {
    const moved = jest.fn();
    window.HTMLElement.prototype.scrollIntoView = moved;
    await open('new', { write: { error: 'No.' } });
    await press(/^Dismiss/, row('one'));
    expect(moved).toHaveBeenCalledTimes(1);

    let say: (answer: Answer) => void = () => {};
    await open('new', { write: () => new Promise<Answer>((resolve) => { say = resolve; }) });
    await press(/^Dismiss/, row('one'));
    fireEvent.keyDown(document.body, { key: 'Tab' });
    say({ error: 'No.' });
    await settle();
    expect(within(row('one')).getByRole('alert')).toBeTruthy();
    expect(moved).toHaveBeenCalledTimes(1);
  });
});
