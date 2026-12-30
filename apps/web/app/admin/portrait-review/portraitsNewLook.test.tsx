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
    rows: screen.queryAllByRole('row').filter((one) => !one.classList.contains('slip')).map((one) => within(one).queryAllByRole(/^(cell|columnheader)$/ as unknown as 'cell').map((cell) => cell.textContent)),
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
    const { last } = await bothWays(which, { write: 'refused', lists: [BOTH, [{ ...BOTH[0], at: LATER }, BOTH[1]]] }, [
      () => press(ONE, 'Show portrait'), paint, () => press(ONE, page.yes),
      ...(page.asks ? [() => press(TWO, page.no)] : []),
    ], 'This portrait was already decided.');
    expect(last.said).toBe(1);
    expect(last.asked.length).toBeGreaterThan(2);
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

  it('writes each column\'s name beside what stands in it, and keeps the table a table', async () => {
    await open('new', which, {});
    const [head, ...rows] = screen.getAllByRole('row');
    const names = within(head).getAllByRole('columnheader').map((one) => one.textContent);
    expect(names).toEqual(['Name', 'Uploaded', 'Actions']);
    expect(rows).toHaveLength(2);
    for (const one of rows) expect(within(one).getAllByRole('cell').map((cell) => cell.getAttribute('data-label'))).toEqual(names);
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

  it('never sets how big a picture is', () => {
    const rules = [...css.matchAll(/([^{}]*\bimg\b[^{}]*)\{([^}]*)\}/g)];
    expect(rules.length).toBeGreaterThan(0);
    for (const [, , says] of rules) expect(says).not.toMatch(/width|height|scale|zoom|transform|filter|object-fit/);
  });
});
