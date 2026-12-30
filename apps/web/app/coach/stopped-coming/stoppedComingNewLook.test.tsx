/**
 * @jest-environment jsdom
 */

// STOPPED COMING IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// stamps, status line, focus and requests, in the same order. The new one hangs a tag for each athlete on an empty hook.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CoachStoppedComingPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const MARK = { by_name: 'Sam K.', by_role: 'coach', on_day: '2026-03-09' };
const athlete = (n: number, full_name: string, reached_out: object | null = null) => ({ athlete_id: `ath-${n}`, full_name, last_came_day: '2026-02-08', days_since_came: 40 - n, reached_out });
const ROWS = [athlete(1, 'Rosa D.'), athlete(2, 'Jordan P.', MARK), athlete(3, 'Casey S.', { by_name: null, by_role: 'office', on_day: '2026-03-08' })];
const list = (more: object = {}) => ({ gap_days: 14, is_default: true, today: '2026-03-10', athletes: ROWS, ...more });
type How = object | number | 'lost' | 'waiting';
interface Server { reads?: How[]; write?: How; refusal?: object }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  const reads = [...(server.reads ?? [list()])];
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const how = init?.method === 'PUT' ? server.write ?? { outcome: 'marked' } : reads.length > 1 ? reads.shift() : reads[0];
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve(typeof how === 'number' ? { ok: false, status: how, json: async () => server.refusal ?? {} } : { ok: true, status: 200, json: async () => how });
  }) as unknown as typeof fetch;
  const { container } = render(<CoachStoppedComingPage />);
  await settle();
  return container;
}
const press = async (name: string) => { const button = screen.getByRole('button', { name }); button.focus(); fireEvent.click(button); await settle(); };

/** Every word with the kind of part it stands in, every control as it stands, every stamp and notice, what a reader hears, each tag, and where focus is. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button')].map((one) => ['aria-label', 'href', 'aria-disabled', 'aria-busy'].map((name) => one.getAttribute(name)).concat(one.textContent ?? '').join('|'));
  const notices = [...box.querySelectorAll('.alert, .empty, .working, [data-refusal-stamp], [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  const tags = [...box.querySelectorAll('li dl')].map((one) => one.closest('li')?.textContent);
  const hidden = [...box.querySelectorAll('[aria-hidden="true"]')].map((one) => one.textContent);
  const at = document.activeElement;
  return { words, offers, notices, tags, hidden, focus: at === document.body ? 'nowhere' : `${at?.tagName} ${at?.textContent}`, gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked] };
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
  expect(seen[1].gate).toBe('coach,admin');
  return seen[1];
}
const wrote = (seen: { asked: string[] }) => seen.asked.filter((one) => one.startsWith('PUT')).map((one) => JSON.parse(one.slice(one.indexOf('{'))) as object);

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['the list', {}, 'P The gym has not set its own number of days, so the default, 2 weeks, applies.'],
    ['a number the gym set', { reads: [list({ gap_days: 10, is_default: false })] }, 'P 10 days is the gym’s own setting.'],
    ['nobody on it', { reads: [list({ athletes: [] })] }, 'DIV No one this list covers has gone '],
    ['the list on its way', { reads: ['waiting'] }, 'SPAN Reading the registers...'],
    ['a list that failed', { reads: [500] }, 'P Could not read who has stopped coming, so no one is shown. This is not an empty list.'],
    ['a list that never came', { reads: ['lost'] }, 'P Could not read who has stopped coming, so no one is shown. This is not an empty list.'],
    ['an answer that is not the list', { reads: [{ ok: true }] }, 'P Could not read who has stopped coming, so no one is shown. This is not an empty list.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    expect((await bothWays(server)).words).toContain(says);
  });

  it.each([[401, 'sign in again to read who has stopped coming'], [403, 'who has stopped coming is read by a coach or the gym admin of this gym']])('with a read refused (%i): the stamp, and nobody shown', async (status, says) => {
    const seen = await bothWays({ reads: [status] });
    expect(seen.words.join(' ')).toContain(says);
    expect(seen.tags).toEqual([]);
  });

  it('with each tag in the server\'s order, and who reached out named, or by their role', async () => {
    const seen = await bothWays({});
    expect(seen.tags).toEqual([
      expect.stringMatching(/^Rosa D\.Last came.+Days since39Mark reached outOpen passbook$/),
      expect.stringMatching(/^Jordan P\.Last came.+Days since38Reached out by Sam K\. on .+\.Take back markOpen passbook$/),
      expect.stringMatching(/^Casey S\.Last came.+Days since37Reached out by the gym office on .+\.Take back markOpen passbook$/),
    ]);
  });

  it.each([
    ['saved', { outcome: 'marked' }, {}, 'Rosa D. was marked as reached out.'],
    ['already there', { outcome: 'already_marked' }, {}, 'Rosa D. was already marked as reached out, so nothing new was saved.'],
    ['changed meanwhile', 409, { code: 'REACHED_OUT_MARK_CHANGED' }, 'the mark on Rosa D. changed while it was being saved, so nothing was saved; the list was read again and shows the mark as the server holds it now'],
    ['not known to be saved', 500, {}, 'It is not known whether Rosa D. was marked as reached out. The list has been read again.'],
    ['lost', 'lost', {}, 'It is not known whether Rosa D. was marked as reached out. The list has been read again.'],
  ] as const)('with a mark that is %s: said under the tag, and read out once', async (_how, write, refusal, says) => {
    const seen = await bothWays({ write, refusal }, () => press('Mark reached out: Rosa D.'));
    expect(seen.tags[0]).toContain(says);
    expect(seen.hidden.join(' ')).toContain(says);
    expect(seen.notices.filter((one) => one.startsWith('status') && one.includes(says)).length).toBeGreaterThan(0);
    expect(wrote(seen)).toEqual([{ athlete_id: 'ath-1', reached_out: true }]);
  });

  it('with a mark on its way: every other button waits, and focus stays', async () => {
    const seen = await bothWays({ write: 'waiting' }, async () => { await press('Mark reached out: Rosa D.'); });
    expect(seen.offers.filter((one) => /Saving…$|Waiting…$/.test(one))).toHaveLength(3);
    expect(seen.focus).toBe('BUTTON Saving…');
  });

  it('with a mark taken back, after a fresh read', async () => {
    const seen = await bothWays({ write: { outcome: 'taken_back' } }, () => press('Take back mark: Jordan P.'));
    expect(seen.asked.map((one) => one.slice(0, 3))).toEqual(['GET', 'GET', 'PUT', 'GET']);
    expect(seen.tags[1]).toContain('The mark on Jordan P. was taken back.');
  });

  it('with a mark that is refused to this person: the page\'s own stamp', async () => {
    const seen = await bothWays({ write: 403 }, () => press('Mark reached out: Rosa D.'));
    expect(seen.words.join(' ')).toContain('marking who was reached out is for a coach or the gym admin of this gym');
    expect(seen.tags).toEqual([]);
  });

  it('with an athlete who came back meanwhile: said at the top, where focus goes', async () => {
    const seen = await bothWays({ reads: [list(), list({ athletes: ROWS.slice(1) })], write: 409, refusal: { code: 'NOT_ON_STOPPED_COMING_LIST' } }, () => press('Mark reached out: Rosa D.'));
    expect(seen.tags).toHaveLength(2);
    expect(seen.focus).toContain('Rosa D. is no longer on the stopped-coming list, so nothing was marked');
  });
});

it('hangs one tag on a hook for each athlete', async () => {
  const box = await open('new', {});
  expect([...box.querySelectorAll('.rail > .hook > .who')].map((one) => one.textContent)).toEqual(['Rosa D.', 'Jordan P.', 'Casey S.']);
});
