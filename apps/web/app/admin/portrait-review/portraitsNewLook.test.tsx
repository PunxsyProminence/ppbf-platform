/**
 * @jest-environment jsdom
 */

// PORTRAIT REVIEW IN BOTH LOOKS, the office's page and the coach's (issue #3131): one server, two drawings. The same
// words, controls and requests in the same order, and above all the same picture: under the same row, only once it is
// asked for, one at a time, with the same address and the same words for it. No picture is used here: jsdom loads none.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import CoachPortraitReviewPage from '@/app/coach/portrait-review/page';
import { LOOK_KEY } from '@/components/look/looks';

import PortraitReviewPage from './page';

const mockGates: string[][] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => { mockGates.push(allowedRoles); return children; },
}));

const ONE = 'Sample Athlete One';
const TWO = 'Sample Athlete Two';
const FIRST = '2026-08-01T12:00:00Z';
const LATER = '2026-08-03T09:30:00Z';
interface Waiting { id: string; name: string; at: string }
const BOTH: Waiting[] = [{ id: 'acct-1', name: ONE, at: FIRST }, { id: 'acct-2', name: TWO, at: '2026-08-02T12:00:00Z' }];

/** What is not the same on the two pages: who may open it, its two answers, and how its list comes. */
const PAGES = {
  office: {
    Page: PortraitReviewPage, roles: ['admin'], yes: 'Approve', no: 'Reject', said: { yes: 'Portrait approved.', no: 'Portrait rejected.' },
    sent: { yes: 'approve', no: 'reject' }, list: 'GET /api/pilot/admin/portrait-review', post: 'POST /api/pilot/admin/portrait-review', empty: 'Nothing pending', lostList: 'The queue could not be loaded', loading: 'Loading the review queue…', asks: true,
    body: (rows: Waiting[]): object => ({ ok: true, portraits: rows.map((one) => ({ account_id: one.id, full_name: one.name, athlete_id: null, uploaded_at: one.at })) }),
  },
  coach: {
    Page: CoachPortraitReviewPage, roles: ['coach'], yes: 'Release', no: 'Block', said: { yes: 'Portrait released.', no: 'Portrait blocked.' },
    sent: { yes: 'release', no: 'block' }, list: 'GET /api/pilot/profile/roster?scope=organization', post: 'POST /api/pilot/profile/photo/review', empty: 'Nothing waiting', lostList: 'The list could not be loaded', loading: 'Loading…', asks: false,
    body: (rows: Waiting[]): object => ({ ok: true, items: [...rows.map((one) => ({ account_id: one.id, full_name: one.name, portrait_pending_since: one.at })), { account_id: 'acct-9', full_name: 'Sample Athlete Released' }] }),
  },
};
type Which = keyof typeof PAGES;
const WHICH = Object.keys(PAGES) as Which[];

interface Server { lists?: (Waiting[] | 'fails' | 'lost' | 'waiting')[]; write?: 'saved' | 'refused' | 'lost' | 'waiting'; sure?: boolean }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', which: Which, server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockGates.length = 0;
  asked = [];
  const { Page, body } = PAGES[which];
  const lists = [...(server.lists ?? [BOTH])];
  window.confirm = jest.fn((question?: string) => { asked.push(`confirm ${question}`); return server.sure ?? true; });
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${String(input).replace(/^https?:\/\/[^/]+/, '')} ${init?.credentials} ${JSON.stringify(init?.headers ?? null)} ${String(init?.body ?? '')}`);
    const answer = (what: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => what });
    const how = init?.method === 'POST' ? server.write ?? 'saved' : lists.length > 1 ? lists.shift() : lists[0];
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({ error: 'Database unavailable' }, 500);
    if (how === 'refused') return answer({ error: 'This portrait was already decided.' }, 409);
    return answer(Array.isArray(how) ? body(how) : { ok: true });
  }) as unknown as typeof fetch;
  const { container } = render(<Page />);
  await settle();
  expect(mockGates.length).toBeGreaterThan(0);
  for (const roles of mockGates) expect(roles).toEqual(PAGES[which].roles);
  return container;
}
const row = (name: string) => screen.getByText(name, { exact: true, selector: 'td' }).closest('tr') as HTMLElement;
const press = async (name: string, button: string) => { fireEvent.click(within(row(name)).getByRole('button', { name: button })); await settle(); };
const picture = () => document.querySelector('img') as HTMLImageElement;
const paint = async () => { fireEvent.load(picture()); await settle(); };
const breaks = async () => { fireEvent.error(picture()); await settle(); };

/** What a screen reader has in a row. One role at a time: a pattern for a role finds nothing, and says nothing. */
const cellsOf = (row: HTMLElement) => ['columnheader', 'cell'].flatMap((role) => within(row).queryAllByRole(role)).map((one) => one.textContent);
/** The row a picture stands under: the one before its own, but for the slip a decision leaves between the two. */
function envelopeOf(one: Element): Element | null | undefined {
  const before = one.closest('tr')?.previousElementSibling;
  return before?.classList.contains('slip') ? before.previousElementSibling : before;
}

/** Everything the page says and offers, and every picture with the row it stands under. The word of the last decision is counted apart: the new look leaves it, with a name, on a slip of its own. */
function told(box: HTMLElement, word = '') {
  const apart = (one: Node) => Boolean(one.parentElement?.closest('.word, .heard'));
  const words: string[] = [];
  let said = 0;
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent ?? '';
    if (word && text === word) said += 1;
    else if (text.trim() && !apart(walker.currentNode)) words.push(text);
  }
  return {
    words,
    said,
    offers: [...box.querySelectorAll('a, button')].map((one) => `${one.tagName}|${one.textContent}|${one.getAttribute('href')}|${(one as HTMLButtonElement).disabled}|${one.closest('tr')?.querySelector('td')?.textContent}`),
    alerts: [...box.querySelectorAll('[role="alert"]')].map((one) => one.textContent),
    pictures: [...box.querySelectorAll('img')].map((one) => [
      one.getAttribute('src'), one.alt, one.getAttribute('decoding'), one.className, one.previousElementSibling?.textContent, envelopeOf(one)?.querySelector('td')?.textContent,
    ].join('|')),
    drawn: box.querySelectorAll('picture, svg, canvas, video, [style*="url("]').length,
    rows: screen.queryAllByRole('row').filter((one) => !one.classList.contains('slip')).map((one) => cellsOf(one)),
    asked: [...asked],
  };
}

/** The same visit in both looks, compared after every step of it. */
async function bothWays(which: Which, server: Server, steps: (() => Promise<void>)[] = [], word = '') {
  const visits: ReturnType<typeof told>[][] = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, which, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    const seen = [told(box)];
    for (const step of steps) { await step(); seen.push(told(box, word)); }
    visits.push(seen);
  }
  expect(visits[1]).toEqual(visits[0]);
  const last = visits[1][visits[1].length - 1];
  expect(last.words.length).toBeGreaterThan(5);
  expect(last.drawn).toBe(0);
  for (const cells of last.rows) expect(cells.length).toBeGreaterThan(0);
  return { all: visits[1], last };
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe.each(WHICH)('the %s page says, offers and asks for what the old look does', (which) => {
  const page = PAGES[which];
  const alt = (name: string) => `Portrait submitted for ${name}, awaiting review`;

  it.each([
    ['two waiting', [BOTH], () => ONE],
    ['nobody waiting', [[]], () => page.empty],
    ['the list on its way', ['waiting'], () => page.loading],
    ['a list that failed', ['fails'], () => page.lostList],
    ['a list that never came', ['lost'], () => page.lostList],
  ] as [string, NonNullable<Server['lists']>, () => string][])('with %s, and no picture', async (_what, lists, says) => {
    const { last } = await bothWays(which, { lists });
    expect(last.words).toContain(says());
    expect(last.words.includes(page.empty)).toBe(says() === page.empty);
    expect(last.pictures).toEqual([]);
    expect(last.asked).toEqual([`${page.list} include null `]);
  });

  it('shows one picture at a time, under its own row, only once it is asked for, and unlocks only what has painted', async () => {
    const { all } = await bothWays(which, {}, [
      () => press(ONE, 'Show portrait'), paint, () => press(TWO, 'Show portrait'), paint, () => press(TWO, 'Hide portrait'),
    ]);
    const under = (step: number) => all[step].pictures.map((one) => one.split('|').slice(-2));
    expect(under(0)).toEqual([]);
    expect(under(1)).toEqual([[`Portrait under review — ${ONE}`, ONE]]);
    expect(all[1].pictures[0]).toContain(alt(ONE));
    expect(all[1].pictures[0]).toContain('/api/pilot/admin/portrait-review/photo/acct-1');
    expect(under(3)).toEqual([[`Portrait under review — ${TWO}`, TWO]]);
    expect(under(5)).toEqual([]);
    const open_ = (step: number) => all[step].offers.filter((one) => one.startsWith(`BUTTON|${page.yes}|null|false`)).length;
    expect([0, 1, 2, 3, 4].map(open_)).toEqual([0, 0, 1, 1, 2]);
    // Looking asks the list for nothing.
    expect(all[5].asked).toHaveLength(1);
  });

  it('says so when a picture does not come, keeps the answer locked, and puts nothing in its place', async () => {
    const { all, last } = await bothWays(which, {}, [() => press(ONE, 'Show portrait'), breaks]);
    expect(last.words).toContain('Portrait unavailable');
    expect(last.pictures).toEqual(all[1].pictures);
    expect(last.pictures).toHaveLength(1);
    expect(last.offers).toContain(`BUTTON|${page.yes}|null|true|${ONE}`);
  });

  it.each([
    ['yes', 'saved'], ['yes', 'refused'], ['yes', 'lost'], ['yes', 'waiting'],
    ['no', 'saved'], ['no', 'refused'], ['no', 'lost'], ['no', 'waiting'],
  ] as const)('with "%s" that is %s', async (answer, how) => {
    const word = { saved: page.said[answer], refused: 'This portrait was already decided.', lost: 'Failed to fetch', waiting: '' }[how];
    const { last } = await bothWays(which, { write: how, lists: [BOTH, how === 'saved' ? [BOTH[1]] : BOTH] }, [
      () => press(ONE, 'Show portrait'), paint, () => press(ONE, page[answer]),
    ], word);
    expect(last.said).toBe(how === 'waiting' ? 0 : 1);
    const posts = last.asked.filter((one) => one.startsWith('POST'));
    expect(posts).toEqual([`${page.post} include {"Content-Type":"application/json"} {"account_id":"acct-1","decision":"${page.sent[answer]}"}`]);
    expect(last.asked.filter((one) => one.startsWith('confirm'))).toHaveLength(page.asks ? 1 : 0);
    // A picture that was decided is gone; one that was not stays with the person deciding.
    expect(last.pictures).toHaveLength(how === 'saved' ? 0 : 1);
  });

  it('turns a portrait down unseen, and never lets one out unseen', async () => {
    const { last } = await bothWays(which, { lists: [BOTH, [BOTH[1]]] }, [() => press(ONE, page.yes), () => press(ONE, page.no)], page.said.no);
    expect(last.asked.filter((one) => one.startsWith('POST'))).toHaveLength(1);
    expect(last.words).not.toContain(ONE);
  });

  it('asks to be looked at again when the picture was changed meanwhile', async () => {
    // The office reads its list again only after a decision that went through, the coach's page after any.
    const { all, last } = await bothWays(which, { write: page.asks ? 'saved' : 'refused', lists: [BOTH, [{ ...BOTH[0], at: LATER }]] }, [
      () => press(ONE, 'Show portrait'), paint, page.asks ? () => press(TWO, page.no) : () => press(ONE, page.yes),
    ], page.asks ? page.said.no : 'This portrait was already decided.');
    expect(last.said).toBe(1);
    expect(all[2].offers).toContain(`BUTTON|${page.yes}|null|false|${ONE}`);
    expect(last.offers).toContain(`BUTTON|${page.yes}|null|true|${ONE}`);
    expect(last.words).toContain('Not viewed');
  });

  it('locks only the row whose decision is on its way', async () => {
    const { all, last } = await bothWays(which, { write: 'waiting' }, [
      () => press(TWO, 'Show portrait'), paint, () => press(ONE, 'Show portrait'), paint, () => press(ONE, page.no),
    ]);
    const answers = (seen: typeof last) => seen.offers.filter((one) => /^BUTTON\|(Approve|Reject|Release|Block)\|/.test(one)).map((one) => one.split('|').slice(1).join('|'));
    expect(answers(all[4])).toEqual([`${page.yes}|null|false|${ONE}`, `${page.no}|null|false|${ONE}`, `${page.yes}|null|false|${TWO}`, `${page.no}|null|false|${TWO}`]);
    expect(answers(last)).toEqual([`${page.yes}|null|true|${ONE}`, `${page.no}|null|true|${ONE}`, `${page.yes}|null|false|${TWO}`, `${page.no}|null|false|${TWO}`]);
  });

  it('says a list that failed after a decision apart from the decision', async () => {
    const { last } = await bothWays(which, { lists: [BOTH, 'fails'] }, [() => press(ONE, page.no)], page.said.no);
    expect(last.said).toBe(1);
    expect(last.alerts).toEqual(['▲Database unavailable']);
    expect(last.words).not.toContain(page.empty);
  });
});

it('sends nothing when the office is asked and is not sure', async () => {
  const { last } = await bothWays('office', { sure: false }, [() => press(ONE, 'Show portrait'), paint, () => press(ONE, 'Approve'), () => press(TWO, 'Reject')]);
  expect(last.asked.filter((one) => one.startsWith('confirm'))).toHaveLength(2);
  expect(last.asked.filter((one) => one.startsWith('POST'))).toEqual([]);
});

describe.each(WHICH)('the bench, on the %s page', (which) => {
  const page = PAGES[which];

  it('has every envelope down but the one whose print is out, and a white edge only on a print that has painted', async () => {
    await open('new', which, {});
    const up = () => [row(ONE), row(TWO)].map((one) => one.className.split(' ').includes('open'));
    const edge = () => document.querySelector('.mount')?.className.includes('seen');
    expect(up()).toEqual([false, false]);
    await press(TWO, 'Show portrait');
    expect(up()).toEqual([false, true]);
    expect(edge()).toBe(false);
    await paint();
    expect(edge()).toBe(true);
    await breaks();
    expect(edge()).toBe(false);
  });

  /** What lies on the bench, from the top: envelopes, prints and the slip, each by whose it is. */
  const bench = () => screen.getAllByRole('row').slice(1).map((one) => `${one.className.trim().split(' ')[0]} ${one.querySelector('.whose, .of, b')?.textContent}`);
  const slip = () => document.querySelector('.word') as HTMLElement;

  it('leaves the word of a decision where the envelope lay, with whose it was, and never at somebody else\'s picture', async () => {
    const three = [...BOTH, { id: 'acct-3', name: 'Sample Athlete Three', at: FIRST }];
    const box = await open('new', which, { lists: [three, [three[0], three[2]], [three[2]], []] });
    const heard = box.querySelector('[role="status"]') as HTMLElement;
    expect(heard.textContent).toBe('');
    await press(ONE, 'Show portrait');
    await paint();
    await press(TWO, page.no);
    expect(bench()).toEqual([`envelope ${ONE}`, `print Portrait under review — ${ONE}`, `slip ${TWO}:`, 'envelope Sample Athlete Three']);
    expect(slip().textContent).toBe(`${TWO}:${page.said.no}`);
    expect(slip().className).toBe(`word ${page.sent.no}`);
    expect(heard.textContent).toBe(`${TWO}: ${page.said.no}`);
    await press(ONE, page.yes);
    expect(bench()).toEqual([`slip ${ONE}:`, 'envelope Sample Athlete Three']);
    expect(slip().className).toBe(`word ${page.sent.yes}`);
    await press('Sample Athlete Three', page.no);
    expect(screen.getByText(page.empty)).toBeTruthy();
    expect(slip().textContent).toBe(`Sample Athlete Three:${page.said.no}`);
    expect(box.contains(heard)).toBe(true);
    expect(heard.textContent).toBe(`Sample Athlete Three: ${page.said.no}`);
  });

  it('marks a decision that did not go through as failed, between the envelope it is about and its picture', async () => {
    await open('new', which, { write: 'refused' });
    await press(ONE, 'Show portrait');
    await paint();
    await press(ONE, page.yes);
    expect(bench()).toEqual([`envelope ${ONE}`, `slip ${ONE}:`, `print Portrait under review — ${ONE}`, `envelope ${TWO}`]);
    expect(slip().className).toBe('word failed');
  });

  it('keeps a refusal with the row that was refused, whatever is decided after it, until that row is answered', async () => {
    const three = [...BOTH, { id: 'acct-3', name: 'Sample Athlete Three', at: FIRST }];
    const server: Server = { write: 'refused', lists: [three] };
    await open('new', which, server);
    await press(TWO, page.no);
    server.write = 'lost';
    await press('Sample Athlete Three', page.no);
    const refused = [`envelope ${ONE}`, `envelope ${TWO}`, `slip ${TWO}:`, 'envelope Sample Athlete Three', 'slip Sample Athlete Three:'];
    expect(bench()).toEqual(refused);
    const slips = () => [...document.querySelectorAll('.word')].map((one) => `${one.className} ${one.textContent}`);
    expect(slips()).toEqual([`word failed ${TWO}:This portrait was already decided.`, 'word failed Sample Athlete Three:Failed to fetch']);
    // One that goes through is said in its own place, and takes neither refusal away.
    server.write = 'saved';
    await press(ONE, page.no);
    expect(slips()).toEqual([`word ${page.sent.no} ${ONE}:${page.said.no}`, `word failed ${TWO}:This portrait was already decided.`, 'word failed Sample Athlete Three:Failed to fetch']);
    // Its own next answer does.
    await press(TWO, page.no);
    expect(slips()).toEqual([`word ${page.sent.no} ${TWO}:${page.said.no}`, 'word failed Sample Athlete Three:Failed to fetch']);
  });

  it('gives the button that lets out and the one that turns down each its own place, in every row', async () => {
    await open('new', which, {});
    await press(ONE, 'Show portrait');
    await paint();
    for (const name of [ONE, TWO]) {
      const place = (button: string) => within(row(name)).getByRole('button', { name: button }).className.split(' ')[0];
      expect([place(page.yes), place(page.no)]).toEqual(['yes', 'no']);
    }
  });

  it('writes each column\'s name beside what stands in it, and keeps the table a table', async () => {
    await open('new', which, {});
    const [head, ...rows] = screen.getAllByRole('row');
    const names = within(head).getAllByRole('columnheader').map((one) => one.textContent);
    expect(names).toEqual(['Name', 'Uploaded', 'Actions']);
    expect(rows).toHaveLength(2);
    for (const one of rows) expect(within(one).getAllByRole('cell').map((cell) => cell.getAttribute('data-label'))).toEqual(names);
  });
});

/** Where things stand in the window, which jsdom does not lay out: the app's bar, and the slip. */
function stand(slip: { top: number; bottom: number }, bar: { away: boolean } = { away: false }) {
  const header = document.createElement('header');
  header.setAttribute('data-session-bar', '');
  header.style.position = 'sticky';
  Object.defineProperty(header, 'offsetHeight', { value: 126 });
  document.body.prepend(header);
  const box = (top: number, bottom: number) => ({ top, bottom, height: bottom - top, left: 0, right: 300, width: 300, x: 0, y: top, toJSON: () => '' });
  jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function where(this: Element) {
    if (this === header) return bar.away ? box(-126, 0) : box(0, 126);
    return this.classList.contains('word') ? box(slip.top, slip.bottom) : box(0, 0);
  });
  const moves = { by: jest.fn(), into: jest.fn(), tidy: () => { header.remove(); jest.restoreAllMocks(); Reflect.deleteProperty(Element.prototype, 'scrollIntoView'); } };
  jest.spyOn(window, 'scrollBy').mockImplementation(((how: ScrollToOptions) => { moves.by(how.top); }) as typeof window.scrollBy);
  Element.prototype.scrollIntoView = moves.into;
  return moves;
}

describe.each(WHICH)('the %s page never moves by itself further than a slip needs', (which) => {
  const page = PAGES[which];

  // The next child's Block, which asks nothing first, once came under a finger that pressed twice (review of caed22e).
  it.each([
    ['is all in sight', { top: 300, bottom: 384 }, false, []],
    ['is right under the bar', { top: 126, bottom: 210 }, false, []],
    ['is in sight, with the bar away', { top: 20, bottom: 104 }, true, []],
    ['is half behind the bar', { top: 80, bottom: 164 }, false, [80 - 126 - 12]],
    ['is off the foot of the window', { top: 740, bottom: 824 }, false, [824 - 768 + 12]],
  ] as const)('when it %s', async (_where, slip, away, moves) => {
    const box = await open('new', which, { lists: [BOTH, [BOTH[1]]] });
    expect(box.querySelector('.word')).toBe(null);
    const moved = stand(slip, { away });
    try {
      await press(ONE, page.no);
      expect(box.querySelector('.word')).not.toBe(null);
      expect(moved.into).not.toHaveBeenCalled();
      expect(moved.by.mock.calls.map(([by]) => by)).toEqual(moves);
    } finally { moved.tidy(); }
  });

  it('and stays as long as it was while an envelope and its picture leave, until somebody moves', async () => {
    const box = await open('new', which, { lists: [BOTH, [BOTH[1]]] });
    const room = box.querySelector('main > .room') as HTMLElement;
    Object.defineProperty(room, 'offsetHeight', { value: 1900 });
    await press(ONE, page.no);
    expect(room.style.minHeight).toBe('1900px');
    fireEvent.scroll(window);
    expect(room.style.minHeight).toBe('');
  });

  it('nor before the list has been read again, while the envelope is still going to leave', async () => {
    await open('new', which, { lists: [BOTH, 'waiting'] });
    const moved = stand({ top: 740, bottom: 824 });
    try {
      await press(ONE, page.no);
      expect(document.querySelector('.word')).not.toBe(null);
      expect(moved.into).not.toHaveBeenCalled();
      expect(moved.by).not.toHaveBeenCalled();
    } finally { moved.tidy(); }
  });
});

describe('the sheet', () => {
  const css = readFileSync(path.join(__dirname, 'ProofEnvelopes.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  it('has the button that lets out on the left and the one that turns down on the right, at every width', () => {
    const plans = [...css.matchAll(/grid-template(?:-areas)?:([^;}]*)/g)].map(([, one]) => one).filter((one) => /\b(yes|no)\b/.test(one));
    expect(plans).toHaveLength(1);
    expect(plans[0]).toContain("'yes no'");
    expect([...css.matchAll(/\.(yes|no) \{ grid-area: (\w+)/g)].map(([, button, area]) => [button, area])).toEqual([['yes', 'yes'], ['no', 'no']]);
  });

  it('keeps the browser from bringing another envelope down under the finger when one leaves', () => {
    expect(css).toMatch(/\.bench \{ overflow-anchor: none; \}/);
  });

  it('never sets how big a picture is', () => {
    const rules = [...css.matchAll(/([^{}]*\bimg\b[^{}]*)\{([^}]*)\}/g)];
    expect(rules.length).toBeGreaterThan(0);
    for (const [, , says] of rules) expect(says).not.toMatch(/width|height|scale|zoom|transform|filter|object-fit/);
  });
});
