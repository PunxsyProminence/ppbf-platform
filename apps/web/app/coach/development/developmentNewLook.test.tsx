/**
 * @jest-environment jsdom
 */

// YOUR COACHING GROWTH IN BOTH LOOKS, through the page itself: one server, two drawings, the same words, controls and
// requests, in the same order. The new one is the coach's own composition book.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import Page from './page';

// The gate itself has tests of its own; what this page asks of it is on the wall here, to be compared.
jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, allowedRoles, roleLabel, routeLabel, room }: { children: ReactNode; allowedRoles: string[]; roleLabel: string; routeLabel: string; room: string }) => (
    <main data-gate={[allowedRoles.join('+'), roleLabel, routeLabel, room].join('|')}>{children}</main>
  ),
}));

const goal = (goal_id: string, title: string, status: string, target_on: string | null = null) => ({ goal_id, title, development_focus: `${title}: one thing at a time.`, target_on, status, created_at: '2026-08-28T00:00:00.000Z', updated_at: '2026-08-28T00:00:00.000Z' });
const GOALS = [goal('g-1', 'Corner work', 'active', '2026-12-01'), goal('g-2', 'Read the room', 'draft'), goal('g-3', 'Say less', 'completed'), goal('g-4', 'Hold pads', 'cancelled'), goal('g-5', 'Later', 'paused')];
const did = (activity_id: string, title: string, more: object = {}) => ({ activity_id, goal_id: null, title, provider: '', occurred_on: '2026-03-12', duration_minutes: null, notes: '', created_at: '2026-08-28T00:00:00.000Z', ...more });
const DONE = [did('a-1', 'Youth clinic', { provider: 'USA Boxing', duration_minutes: 95, notes: 'Two things to try.', goal_id: 'g-1' }), did('a-2', 'Watched a class')];

type How = 'waits' | 'lost' | 'fails' | 'refused' | 'works';
interface Server { read?: How; goals?: object[]; done?: object[]; write?: How }
let asked: string[] = [];
let server: Server = {};
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', how: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  server = { ...how };
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${String(input).replace(/^https?:\/\/[^/]+/, '')} ${String(init?.body ?? '')}`);
    const how = (init?.method === 'GET' ? server.read : server.write) ?? 'works';
    if (how === 'waits') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (how === 'fails') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'Say what it is.' }, 400);
    return answer({ goals: server.goals ?? GOALS, activities: server.done ?? DONE });
  }) as unknown as typeof fetch;
  const { container } = render(<Page />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Every word with the kind of part it stands in, every control as it is, every tag, who may come in, and what was asked for. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.id, one.textContent, one.getAttribute('href'), one.getAttribute('placeholder'), one.getAttribute('aria-expanded'), (one as HTMLInputElement).type, (one as HTMLInputElement).min, (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
    [...((one as HTMLInputElement).labels ?? [])].map((label) => label.textContent).join(),
  ].join('|'));
  const tags = [...box.querySelectorAll('.badge')].map((one) => `${one.className} ${one.textContent}`);
  return { words, offers, tags, gate: box.querySelector('main')?.getAttribute('data-gate'), asked: [...asked] };
}
async function same(how: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, how);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].words.length).toBeGreaterThan(20);
  expect(seen[1].offers.length).toBeGreaterThan(10);
  expect(seen[1].gate).toBe('coach+admin+staff+volunteer|Coach Workspace|/coach/development|floor');
  return seen[1];
}
const wrote = (seen: { asked: string[] }) => seen.asked.filter((one) => !one.startsWith('GET'));

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it('with goals of every state, one it does not know, and work that was done', async () => {
    const seen = await same({});
    expect(seen.tags).toEqual(['badge badge--cleared Working on it', 'badge badge--filed Draft', 'badge badge--monitor Completed', 'badge badge--filed Cancelled', 'badge badge--filed paused']);
    expect(seen.words).toEqual(expect.arrayContaining(['H3 Corner work', 'P Two things to try.']));
    expect(seen.words.filter((one) => one.includes('Toward: Corner work'))).toHaveLength(1);
    expect(seen.words.join()).toContain('no other coach sees it');
    expect(seen.words.join()).toContain('self-entered and confirms nothing');
    expect(seen.asked).toEqual(['GET /api/pilot/coach/development ']);
  });

  it.each([
    ['nothing written yet', { goals: [], done: [] }, ['P You have not written down a development goal yet.', 'P You have not recorded any development work yet.']],
    ['the record on its way', { read: 'waits' }, ['P Loading your development record...']],
    ['a record that failed', { read: 'fails' }, ['P Your development record could not be read. This does not mean you have nothing recorded — nobody could look. Reload and try again before writing anything down twice.']],
    ['a line that is down', { read: 'lost' }, ['P Your development record could not be read. This does not mean you have nothing recorded — nobody could look. Reload and try again before writing anything down twice.']],
  ] as [string, Server, string[]][])('with %s', async (what, how, says) => {
    const seen = await same(how);
    expect(seen.words).toEqual(expect.arrayContaining(says));
    if (what !== 'nothing written yet') expect(seen.words.join()).not.toMatch(/You have not (written|recorded)/);
  });

  it.each([
    ['works', 'P Goal saved.'], ['refused', 'P Say what it is.'], ['lost', 'P That goal could not be saved. Nothing was stored.'],
  ] as const)('with a new goal that %s', async (write, says) => {
    const seen = await same({ write }, async () => { type('Title', 'Breathe'); type('What you are trying to get better at', 'Slow down.'); type('Target date (optional)', '2027-01-02'); await press('Save goal'); });
    expect(seen.words).toContain(says);
    expect(wrote(seen)).toEqual(['POST /api/pilot/coach/development {"kind":"goal","title":"Breathe","development_focus":"Slow down.","target_on":"2027-01-02","status":"draft"}']);
  });

  it.each([['works', 'P Recorded.'], ['fails', 'P That activity could not be saved.']] as const)('with work put down that %s', async (write, says) => {
    const seen = await same({ write }, async () => { await press('Adaptive Coaching'); type('When it happened', '2026-05-01'); type('How long, in minutes (optional)', '40'); type('Toward a goal (optional)', 'g-2'); await press('Record it'); });
    expect(seen.words).toContain(says);
    expect(wrote(seen)).toHaveLength(1);
  });

  it('with a goal on its way: pressed twice, sent once', async () => {
    const seen = await same({ write: 'waits' }, async () => { type('Title', 'Breathe'); await press('Save goal'); await press('Saving…'); });
    expect(wrote(seen)).toHaveLength(1);
  });

  it('with a goal corrected, and with one moved to another state', async () => {
    const open = await same({}, () => press('Correct wording'));
    expect(open.words).toContain('P Clear the date to remove the deadline.');
    const seen = await same({}, async () => { await press('Correct wording'); type('Corrected title', 'Corner'); type('Corrected target date', ''); await press('Save correction'); await press('Cancelled'); });
    expect(wrote(seen)).toEqual([
      'PATCH /api/pilot/coach/development {"goal_id":"g-1","title":"Corner","development_focus":"Corner work: one thing at a time.","target_on":""}',
      'PATCH /api/pilot/coach/development {"goal_id":"g-1","status":"cancelled"}',
    ]);
  });
});

describe('the notebook', () => {
  it('hears what the server said, from a place that is there before it speaks', async () => {
    await open('new', { write: 'refused' });
    const place = screen.getByRole('status');
    expect(place.textContent).toBe('');
    await press('Save goal');
    expect(screen.getByRole('status')).toBe(place);
    expect(place.textContent).toBe('Say what it is.');
  });

  it('brings the whole box into sight after Tab, never after a press, and leaves the old look as it was', async () => {
    const scroll = jest.fn();
    window.HTMLElement.prototype.scrollIntoView = scroll;
    for (const [look, times] of [['old', 0], ['new', 1]] as const) {
      await open(look, {});
      scroll.mockClear();
      const box = screen.getByLabelText('Notes (optional)');
      box.focus();
      fireEvent.keyUp(box, { key: 'a' });
      expect(scroll).not.toHaveBeenCalled();
      fireEvent.keyUp(box, { key: 'Tab' });
      expect(scroll).toHaveBeenCalledTimes(times);
    }
  });

  it('draws every goal on the same leaf, whatever its state', async () => {
    const box = await open('new', {});
    expect([...box.querySelectorAll('article.leaf')].map((one) => one.className)).toEqual(GOALS.map(() => 'leaf'));
    expect(box.querySelectorAll('progress, meter, [role="progressbar"]')).toHaveLength(0);
  });
});
