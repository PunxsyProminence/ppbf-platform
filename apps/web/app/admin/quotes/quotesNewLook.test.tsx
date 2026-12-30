/**
 * @jest-environment jsdom
 */

// QUOTES IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// marks, notices and requests, in the same order, for the same people. page.test.tsx holds what the page promises and
// runs on the new look. In the new one a line that is on is a poster and one that is off is the type in its tray.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import QuotesPage from './page';

let mockLetsIn: unknown[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, ...gate }: { children: ReactNode }) => { mockLetsIn.push(gate); return children; },
}));
let mockSession = { role: 'admin', expiresAt: 0 };
jest.mock('@/components/roleSession', () => ({ ...jest.requireActual('@/components/roleSession'), getRoleSessionSnapshot: () => mockSession }));

const QUOTES = [
  { quote_id: 'q-1', quote_text: 'HANDS UP. HEAD CLEAR.', speaker: 'the wall', quote_type: 'gym_saying', source: '', shown: ['after-hard-session', 'at-a-milestone'], active: true },
  { quote_id: 'q-2', quote_text: 'Float like a butterfly.', speaker: 'Ali', quote_type: 'boxing_quote', source: 'Interview, 1964', shown: ['anywhere'], active: false },
  { quote_id: 'q-3', quote_text: `Show up. ${'Then show up again. '.repeat(8)}`, speaker: '', quote_type: 'motivational', source: '', shown: ['anywhere'], active: true },
];
type Answer = object | 'refused' | 'fails' | 'lost' | 'waiting' | 'saved';
/** What each read says, one after another; the last one again after that. And what a write says. */
interface Server { role?: string; reads?: Answer[]; write?: Answer }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', { role = 'admin', reads = [{ quotes: QUOTES }], write = 'saved' }: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockSession = { role, expiresAt: Date.now() + 3_600_000 };
  asked = [];
  mockLetsIn = [];
  let read = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${String(input).replace(/^https?:\/\/[^/]+/, '')} ${String(init?.credentials)} ${String(init?.body ?? '')}`);
    const how = init?.method ? write : reads[Math.min(read++, reads.length - 1)];
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    const status = how === 'fails' ? 500 : how === 'refused' ? 403 : 200;
    return Promise.resolve({ ok: status < 400, status, json: async () => (typeof how === 'object' ? how : how === 'refused' ? { error: 'That cannot be done.' } : {}) });
  }) as unknown as typeof fetch;
  const { container } = render(<QuotesPage />);
  await settle();
  return container;
}
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Every word with the part it stands in, every control with all a screen reader is told of it, every mark and notice, and what was asked. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const says = (one: Element) => [...one.attributes].filter(({ name }) => !['class', 'style'].includes(name)).map(({ name, value }) => `${name}=${value}`).sort().join(' ');
  const offers = [...box.querySelectorAll('a, button, input, select, textarea, option')].map((one) => `${one.tagName} ${says(one)} ${(one as HTMLInputElement).value} ${(one as HTMLInputElement).checked} ${one.textContent}`);
  const marks = [...box.querySelectorAll('.badge, .alert, .empty, .working')].map((one) => `${one.className.match(/(badge|alert)--\w+/)?.[0] ?? ''} ${one.getAttribute('role')} ${one.textContent}`);
  return { words, offers, marks, rows: box.querySelectorAll('li').length, asked: [...asked], letsIn: mockLetsIn.at(-1) };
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
    ['quotes on and off', {}, 'P Ali — Interview, 1964'],
    ['none yet', { reads: [{ quotes: [] }] }, 'DIV No quotes yet'],
    ['the list on its way', { reads: ['waiting'] }, 'SPAN Loading quotes...'],
    ['a list that failed', { reads: ['fails'] }, 'P Unable to load the quotes.'],
    ['a list that never came', { reads: ['lost'] }, 'P Failed to fetch'],
    ['a coach, who may add and not change', { role: 'coach' }, 'P HANDS UP. HEAD CLEAR.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual(['GET /api/pilot/quotes include ']);
    expect(seen.letsIn).toEqual({ allowedRoles: ['admin', 'coach'] });
    if (typeof server.reads?.[0] === 'string') expect(seen.words.join()).not.toContain('No quotes yet');
    expect(seen.offers.filter((one) => /aria-label=(Edit|Switch)/.test(one))).toHaveLength(server.reads || server.role ? 0 : 6);
  });

  it.each([
    ['saved', ''],
    ['refused', 'alert--warning alert ▲FailedThat cannot be done.'],
    ['fails', 'alert--warning alert ▲FailedUnable to add the quote. (500)'],
    ['lost', 'alert--warning alert ▲FailedFailed to fetch'],
  ] as const)('with a new line that is %s', async (write, says) => {
    const seen = await bothWays({ write }, async () => { fill('Quote', 'No hype. Just work.'); fill('Type', 'motivational'); fill('Said by (optional)', 'Coach'); fireEvent.click(screen.getByLabelText('Switch it on now')); await press('Add quote'); });
    expect(seen.marks.filter((one) => one.startsWith('alert')).join()).toBe(says);
    expect(seen.asked[1]).toBe('POST /api/pilot/quotes include {"quote_text":"No hype. Just work.","speaker":"Coach","quote_type":"motivational","source":"","shown":["anywhere"],"active":false}');
  });

  it('with no words in it: said, and nothing sent', async () => {
    const seen = await bothWays({}, () => press('Add quote'));
    expect(seen.words).toContain('P A quote needs its words.');
    expect(seen.asked).toHaveLength(1);
  });

  it('with a new line on its way: pressed twice, sent once', async () => {
    const seen = await bothWays({ write: 'waiting' }, async () => { fill('Quote', 'Work.'); await press('Add quote'); await press('Saving…'); });
    expect(seen.asked).toHaveLength(2);
  });

  it('saved, with a list that could not be read again', async () => {
    const seen = await bothWays({ reads: [{ quotes: QUOTES }, 'fails'] }, async () => { fill('Quote', 'Work.'); await press('Add quote'); });
    expect(seen.words).toContain('P Saved, but the list could not be refreshed. Reload the page.');
    expect(seen.rows).toBe(3);
  });

  it('with one opened to edit, saved, or put back', async () => {
    const seen = await bothWays({}, async () => { await press(/^Edit:/, 1); fill('Source or citation (optional)', ''); });
    expect(seen.words).toEqual(expect.arrayContaining(['H2 Edit quote', 'BUTTON Save changes', 'BUTTON Cancel']));
    expect((await bothWays({}, async () => { await press(/^Edit:/, 1); await press('Save changes'); })).asked[1]).toContain('PATCH /api/pilot/quotes include {"quote_id":"q-2"');
    expect((await bothWays({}, async () => { await press(/^Edit:/, 1); await press('Cancel'); })).words).toContain('H2 Add a quote');
  });

  it.each([[/^Switch off:/, 'q-1', false], [/^Switch on:/, 'q-2', true]] as const)('with %s pressed', async (button, id, active) => {
    const seen = await bothWays({}, () => press(button));
    expect(seen.asked[1]).toBe(`PATCH /api/pilot/quotes include {"quote_id":"${id}","active":${active}}`);
  });
});

describe('the shop', () => {
  const drawn = (box: HTMLElement) => [...box.querySelectorAll('li')].map((one) => one.className);

  it('hangs a line that is on as a poster, keeps one that is off in its tray, and sets each kind in its own face', async () => {
    const box = await open('new', { reads: [{ quotes: QUOTES }, { quotes: QUOTES.map((one) => ({ ...one, active: !one.active })) }] });
    expect(drawn(box)).toEqual(['poster slab', 'tray typed', 'poster gothic']);
    await press(/^Switch off:/);
    expect(drawn(box)).toEqual(['tray slab', 'poster typed', 'tray gothic']);
    expect([...box.querySelectorAll('li .badge')].map((one) => one.textContent)).toEqual(['▣off', '●on', '▣off']);
  });

  it('sets the line in the face of its kind as it is typed, and never touches the words', async () => {
    await open('new', {});
    fill('Quote', 'Hands home.');
    fill('Type', 'boxing_quote');
    const stick = screen.getByLabelText('Quote') as HTMLTextAreaElement;
    expect(stick.className).toBe('input stick typed');
    expect(stick.value).toBe('Hands home.');
  });

  it('brings the form into sight when a line is opened to edit', async () => {
    const seen = jest.fn();
    Element.prototype.scrollIntoView = function look() { seen(this.textContent); };
    await open('new', {});
    await press(/^Edit:/);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a change that is refused', { write: 'refused' }, /^Switch off:/, '▲FailedThat cannot be done.'],
    ['a change that is saved, with a list that is not read again', { reads: [{ quotes: QUOTES }, 'fails'] }, /^Switch off:/, '▲FailedSaved, but the list could not be refreshed. Reload the page.'],
    ['a quote with no words', {}, 'Add quote', '▲FailedA quote needs its words.'],
  ] as [string, Server, string | RegExp, string][])('brings what went wrong into sight, each time it is said: %s', async (_what, server, button, says) => {
    // At once, and never on a later frame: a frame can come before the notice is on the page, and then nothing moved.
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function look(this: Element) { seen.push(`${this.getAttribute('role')} ${this.textContent}`); };
    await open('new', server);
    expect(seen).toEqual([]);
    await press(button);
    await press(button);
    expect(seen).toEqual([`alert ${says}`, `alert ${says}`]);
    await open('old', server);
    await press(button);
    expect(screen.getByRole('alert').textContent).toBe(says);
    expect(seen).toHaveLength(2);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('keeps that notice clear of the bars', () => {
    const css = readFileSync(path.join(__dirname, 'PrintShop.module.css'), 'utf8');
    expect(css).toMatch(/\.room :is\([^)]*\.failed\) \{ scroll-margin-block: min\(280px, 60vh\)/);
  });
});
