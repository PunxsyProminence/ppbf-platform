/**
 * @jest-environment jsdom
 */

// PUBLIC INTEREST IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices and requests, for the same two roles. The new one says a refusal on the slip that was pressed.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import PublicInterestReviewPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, ...shell }: { children: ReactNode }) => <div data-shell={JSON.stringify(shell)}>{children}</div>,
}));

const caller = (submission_id: string, full_name: string, review_state: string, more: object = {}) => ({
  submission_id, full_name, email: `${submission_id}@example.invalid`, phone: null, visitor_type: 'parent', program_interest: 'youth boxing',
  preferred_contact_method: 'email', message: null, review_state, created_at: '2026-08-03T17:00:00.000Z', ...more,
});
const CALLERS = [
  caller('one', 'Ana Boxer', 'new', { phone: '555-0100', preferred_contact_method: 'phone', message: 'Is there room on Tuesdays?' }),
  caller('two', 'Ben Boxer', 'contacted'),
  caller('three', 'Cy Boxer', 'archived', { visitor_type: 'volunteer' }),
];
type Read = typeof CALLERS | 'fails' | 'lost' | 'waiting';
interface Server { list?: Read; write?: 'saved' | 'refused' | 'refused without a word' | 'lost' | 'waiting' | 'saved, then the list fails' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    const written = asked.some((one) => one.startsWith('PATCH'));
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const how = init?.method ? server.write ?? 'saved' : written && server.write === 'saved, then the list fails' ? 'fails' : server.list ?? CALLERS;
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails' || how === 'refused without a word') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'That cannot be done.' }, 403);
    return answer(Array.isArray(how) ? { items: how } : { ok: true });
  }) as unknown as typeof fetch;
  const { container } = render(<PublicInterestReviewPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };

/** Every word with the kind of part it stands in, every control as it stands, and the notices, which may stand elsewhere. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const part = walker.currentNode.parentElement as HTMLElement;
    if (walker.currentNode.textContent?.trim() && !part.closest('[role="alert"]')) words.push(`${part.tagName} ${walker.currentNode.textContent}`);
  }
  const offers = [...box.querySelectorAll('a, button, input, select, textarea, [aria-label], [title]')].map((one) => [
    one.tagName, one.getAttribute('aria-label'), one.textContent, one.getAttribute('aria-pressed'), (one as HTMLButtonElement).disabled,
  ].join('|'));
  return { words, offers, notices: [...box.querySelectorAll('[role="alert"]')].map((one) => one.textContent), shell: box.querySelector('[data-shell]')?.getAttribute('data-shell'), asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('[data-shell] > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(JSON.parse(seen[1].shell ?? '')).toEqual({ roleLabel: 'Public Interest', routeLabel: '/admin/public-interest', allowedRoles: ['admin', 'platform_owner'], room: 'office' });
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['one of each', {}, 'P Is there room on Tuesdays?'],
    ['nobody waiting', { list: [] }, 'P No submissions match this filter.'],
    ['the list on its way', { list: 'waiting' }, 'P Loading submissions...'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.words.filter((one) => /No submissions|Loading/.test(one)).length).toBe(server.list ? 1 : 0);
    expect(seen.asked).toEqual(['GET /api/pilot/public-interest/review?limit=100&review_state=new ']);
  });

  it('with everything a caller left on the slip, and nothing they did not leave', async () => {
    const { words } = await bothWays({});
    for (const one of ['one@example.invalid', '555-0100', 'phone', 'Ana Boxer', 'new']) expect(words.some((word) => word.endsWith(` ${one}`))).toBe(true);
    expect(words.filter((word) => word === 'P two@example.invalid')).toHaveLength(1);
  });

  it.each([['fails', 'Unable to load public interest submissions.'], ['lost', 'Failed to fetch']] as const)('with a list that %s: never as if nobody asked', async (list, says) => {
    const seen = await bothWays({ list });
    expect(seen.notices).toEqual([`▲${says}`]);
    expect(seen.words).not.toContain('P No submissions match this filter.');
  });

  it.each([['contacted', '&review_state=contacted'], ['archived', '&review_state=archived'], ['ALL', '']])('with the list for %s', async (name, wanted) => {
    const seen = await bothWays({}, () => press(name));
    expect(seen.asked[1]).toBe(`GET /api/pilot/public-interest/review?limit=100${wanted} `);
    expect(seen.offers).toContain(`BUTTON||${name}|true|false`);
  });

  it.each([
    ['saved', []],
    ['refused', ['▲That cannot be done.']],
    ['refused without a word', ['▲Unable to update this submission.']],
    ['lost', ['▲Failed to fetch']],
    ['waiting', []],
    ['saved, then the list fails', ['▲Unable to load public interest submissions.']],
  ] as const)('with a mark that is %s', async (write, notices) => {
    const seen = await bothWays({ write }, () => press('Mark contacted'));
    expect(seen.notices).toEqual(notices);
    expect(seen.asked.filter((one) => one.startsWith('PATCH'))).toEqual(['PATCH /api/pilot/public-interest/review {"submission_id":"one","review_state":"contacted"}']);
    expect(seen.asked).toHaveLength(write.startsWith('saved') ? 3 : 2);
  });
});

describe('the slips', () => {
  it('are kept by how each caller stands', async () => {
    const box = await open('new', {});
    expect([...box.querySelectorAll('article')].map((one) => one.className)).toEqual(['slip onThePad', 'slip onTheSpike', 'slip inTheClip']);
  });

  it('an empty list wears none of that: it is a note, and no slip', async () => {
    await open('new', { list: [] });
    expect(screen.getByText('No submissions match this filter.').className).toBe('blank');
  });

  it('say a refusal on the one that was pressed, and in sight', async () => {
    const seen = jest.fn();
    Element.prototype.scrollIntoView = seen;
    const box = await open('new', { write: 'refused' });
    await press('Mark archived', 1);
    expect([...box.querySelectorAll('article')].map((one) => one.querySelector('[role="alert"]')?.textContent)).toEqual([undefined, '▲That cannot be done.', undefined]);
    expect(seen).toHaveBeenCalledTimes(1);
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it('say nothing of a list that failed after a saved mark: that stands over them all', async () => {
    const box = await open('new', { write: 'saved, then the list fails' });
    await press('Mark contacted');
    expect(box.querySelector('article [role="alert"]')).toBeNull();
    expect(box.querySelector('.room > [role="alert"]')).not.toBeNull();
  });
});
