/**
 * @jest-environment jsdom
 */

// THE WRESTLING LEAGUE AND THE OUTSIDE COMPETITIONS IN BOTH LOOKS, through the pages themselves (issue #3131): the same
// words in the same order, the same controls, tags and notices, and the same requests. A list that could not be read
// never looks empty, and a bout with no result on file carries no tag at all: never a loss, never a zero.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

import ExternalCompetitionPlatformPage from './external-competition/page';
import WrestlingLeagueManagementPage from './wrestling-league/page';

const mockGate = jest.fn();
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { mockGate(allowedRoles); return children; },
}));

const COMPETITIONS = [
  { competition_id: 'c1', competition_name: 'Regional Open 2026', competition_date: '2026-12-05', location: 'Pittsburgh', sanctioning_body: 'USA Boxing', status: 'planned', notes: '' },
  { competition_id: 'c2', competition_name: 'Fall Show', competition_date: '2026-11-01', location: '', sanctioning_body: '', status: 'completed', notes: '' },
  { competition_id: 'c3', competition_name: 'River Card', competition_date: '2026-10-01', location: '', sanctioning_body: '', status: 'cancelled', notes: '' },
];
const entry = (n: number, athlete_name: string, status: string, result: string | null = null, lesson_note = '') => ({ entry_id: `e${n}`, athlete_id: `a${n}`, athlete_name, status, result, lesson_note });
const ENTRIES = [
  entry(1, 'Jordan Little', 'entered'), entry(2, 'Riley Shaw', 'entered', 'lost', 'Keep the right hand home.'), entry(3, 'Casey Stone', 'entered', 'no_contest'),
  entry(4, 'Drew Hale', 'entered', 'smudged'), entry(5, 'Sam Pike', 'withdrawn', 'won', 'Breathe.'), entry(6, 'Lee Marsh', 'withdrawn'),
];
const SEASONS = [
  { season_id: 's1', season_name: 'Winter League', starts_on: '2027-01-05', ends_on: '2027-03-20', status: 'planned', notes: '' },
  { season_id: 's2', season_name: 'Spring League', starts_on: '2027-04-05', ends_on: null, status: 'active', notes: '' },
  { season_id: 's3', season_name: 'Last Winter', starts_on: '2026-01-05', ends_on: '2026-03-20', status: 'completed', notes: '' },
];
const EVENTS = [{ event_id: 'v1', event_name: 'Duals', event_date: '2027-01-16', location: 'Main gym', status: 'planned' }, { event_id: 'v2', event_name: 'Open mat', event_date: '2027-01-30', location: '', status: 'planned' }];
const ROSTER = [entry(1, 'Jordan Little', 'active'), entry(2, 'Riley Shaw', 'active'), entry(3, 'Casey Stone', 'inactive')];
const ATHLETES = [{ athlete_id: 'a1', full_name: 'Jordan Little' }, { athlete_id: 'a9', full_name: 'Quinn Reed' }];

type Answer = unknown[] | 'fails' | 'lost' | 'waiting';
interface Server { trips?: Answer; inside?: Answer; athletes?: Answer; write?: 'saved' | 'refused' | 'lost' | 'waiting' }
type Page = 'league' | 'away';
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', page: Page, server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  createPersistentRoleSession('coach');
  mockGate.mockClear();
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    const method = init?.method ?? 'GET';
    asked.push(`${method} ${url} ${String(init?.body ?? '')}`);
    const how = method !== 'GET' ? server.write ?? 'saved'
      : url.includes('/athletes/list') ? server.athletes ?? ATHLETES
        : /\/(competitions|seasons)$/.test(url) ? server.trips ?? (page === 'away' ? COMPETITIONS : SEASONS)
          : server.inside ?? (url.includes('/events') ? EVENTS : url.includes('/roster') ? ROSTER : ENTRIES);
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (how === 'fails') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'The server says no to that.' }, 409);
    return answer(how === 'saved' ? { item: {} } : { items: how });
  }) as unknown as typeof fetch;
  const { container } = render(page === 'away' ? <ExternalCompetitionPlatformPage /> : <WrestlingLeagueManagementPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Every word with the kind of part it stands in, every control, every tag and notice as it is drawn, and every named list. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.id, one.getAttribute('type'), one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, one.className,
  ].join('|'));
  const tags = [...box.querySelectorAll('.badge, .alert, .empty, .working, [role="alert"], [role="status"]')].map((one) => `${one.className} ${one.textContent}`);
  const lists = screen.queryAllByRole('list').map((one) => `${one.getAttribute('aria-labelledby')} ${one.children.length}`);
  return { words, offers, tags: tags.map((one) => one.replace(/^alert alert--warning \S+/, 'alert')), lists, asked: [...asked], gate: mockGate.mock.calls.map(([roles]) => roles.join()) };
}
async function bothWays(page: Page, server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, page, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    await settle();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(new Set(seen[1].gate)).toEqual(new Set(['coach,admin']));
  return seen[1];
}

const fetchBefore = global.fetch;
beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); clearRoleSession(); jest.restoreAllMocks(); global.fetch = fetchBefore; });

describe.each([
  ['away', 'Open entries', 'No competitions on record', 'Could not load competitions', 'Loading competitions...', 'Loading entries...', 'No athletes entered.', 'The entry list could not be loaded just now.'],
  ['league', 'Open detail', 'No seasons on record', 'Unable to load league seasons.', 'Loading seasons...', 'Loading season detail...', 'No active athletes on this season roster.', 'Unable to load the season detail.'],
] as const)('%s says, offers and asks for what the old look does', (page, opens, none, unread, loading, loadingInside, nobody, unreadInside) => {
  const says = (seen: ReturnType<typeof told>, line: string) => seen.words.some((one) => one.endsWith(` ${line}`));

  it('with trips on file, planned and past', async () => {
    const seen = await bothWays(page, {});
    expect(seen.tags.filter((one) => one.startsWith('badge'))).toHaveLength(3);
    expect(seen.asked).toHaveLength(2);
  });

  it('with none on file, with the list on its way, and with a list that failed: three different pages', async () => {
    const empty = await bothWays(page, { trips: [] });
    const waiting = await bothWays(page, { trips: 'waiting' });
    const failed = [await bothWays(page, { trips: 'fails' }), await bothWays(page, { trips: 'lost' })];
    expect(says(empty, none)).toBe(true);
    expect(says(waiting, loading)).toBe(true);
    expect(says(failed[0], unread)).toBe(true);
    for (const one of [waiting, ...failed]) expect(says(one, none)).toBe(false);
  });

  it('with one opened: read, empty, on its way and failed', async () => {
    const full = await bothWays(page, {}, () => press(opens));
    expect(full.words.join()).toContain('Jordan Little');
    const empty = await bothWays(page, { inside: [] }, () => press(opens));
    const waiting = await bothWays(page, { inside: 'waiting' }, () => press(opens));
    const failed = await bothWays(page, { inside: 'fails' }, () => press(opens));
    expect(says(empty, nobody)).toBe(true);
    expect(says(waiting, loadingInside)).toBe(true);
    expect(says(failed, unreadInside)).toBe(true);
    for (const one of [waiting, failed]) expect(says(one, nobody)).toBe(false);
  });

  it('with an athlete list that could not be read, and read again', async () => {
    const seen = await bothWays(page, { athletes: 'fails' }, async () => { await press(opens); await press('Try again'); });
    expect(seen.words.join()).toContain('The athlete list could not be read.');
    expect(seen.asked.filter((one) => one.includes('/athletes/list'))).toHaveLength(2);
  });

  it.each(['saved', 'refused', 'lost', 'waiting'] as const)('with a new one that is %s', async (write) => {
    const seen = await bothWays(page, { write }, async () => {
      await press(page === 'away' ? 'Add competition' : 'Add season');
      type(page === 'away' ? 'Competition name' : 'Season name', 'Demo Card');
      type(page === 'away' ? 'Date' : 'Starts', '2027-05-01');
      await press(page === 'away' ? 'Save competition' : 'Save season');
    });
    expect(seen.asked.filter((one) => one.startsWith('POST'))).toHaveLength(1);
    expect(seen.tags.join()).toContain({ saved: '', refused: 'The server says no to that.', lost: 'Failed to fetch', waiting: '' }[write]);
  });

  it.each(['saved', 'refused'] as const)('with an athlete put on the list: %s', async (write) => {
    const seen = await bothWays(page, { write }, async () => {
      await press(opens);
      type(page === 'away' ? 'Enter athlete' : 'Add athlete', 'a9');
      await press(page === 'away' ? 'Add entry' : 'Add to roster');
    });
    expect(seen.asked.filter((one) => one.startsWith('POST')).join()).toContain('"athlete_id":"a9"');
  });

  it.each([[true, 1], [false, 0]])('with an athlete taken off, asked first (answered %s)', async (answer, sent) => {
    const ask = jest.spyOn(window, 'confirm').mockReturnValue(answer);
    const seen = await bothWays(page, {}, async () => { await press(opens); await press(page === 'away' ? 'Withdraw' : 'Mark inactive'); });
    expect(ask.mock.calls[1]).toEqual(ask.mock.calls[0]);
    expect(seen.asked.filter((one) => one.startsWith('PATCH'))).toHaveLength(sent);
  });

  it('with an athlete put back, and a trip moved on', async () => {
    await bothWays(page, {}, async () => { await press(opens); await press(page === 'away' ? 'Re-enter' : 'Re-add Casey Stone'); });
    const seen = await bothWays(page, {}, () => press(page === 'away' ? 'Mark completed' : 'Start season'));
    expect(seen.asked.filter((one) => one.startsWith('PATCH'))).toHaveLength(1);
  });
});

describe('a result', () => {
  it('that is not on file has no tag, and one that is keeps its own', async () => {
    const seen = await bothWays('away', {}, () => press('Open entries'));
    expect(seen.tags.filter((one) => /lost|won|draw|contest|smudged/.test(one))).toEqual(['badge badge--filed ▣lost', 'badge badge--filed ▣no contest', 'badge badge--filed ▣smudged', 'badge badge--cleared ✓won']);
    for (const name of ['Jordan Little', 'Lee Marsh']) expect(screen.getByText(new RegExp(`^${name} ·`)).closest('li')?.querySelector('.badge')).toBeNull();
  });

  it('is recorded, corrected from what is stored, and refused as a loss with no lesson', async () => {
    const kept = await bothWays('away', {}, async () => { await press('Open entries'); await press('Record result'); await press('Record'); });
    expect(kept.asked).toContain('PATCH /api/pilot/operations/external-competition/entries {"entry_id":"e1","result":"won","lesson_note":""}');
    const lost = await bothWays('away', {}, async () => { await press('Open entries'); await press('Record result'); type('Result', 'lost'); await press('Record'); });
    expect(lost.tags.join()).toContain('A loss cannot be recorded without its lesson. What did it teach?');
    expect(lost.words).toContain('LABEL (required — a loss without a lesson is refused)');
    expect(lost.asked.some((one) => one.startsWith('PATCH'))).toBe(false);
    const stored = await bothWays('away', {}, async () => { await press('Open entries'); await press('Correct result'); });
    expect(stored.offers.join()).toContain('Keep the right hand home.');
  });

  it('that cannot be read is said to be unreadable, and cannot be saved over', async () => {
    const seen = await bothWays('away', {}, async () => { await press('Open entries'); await press('Correct result', 2); });
    expect(seen.tags.join()).toContain("The stored result could not be read, so it can't be corrected here.");
    expect(seen.offers.some((one) => /\|Record\|.*\|true\|/.test(one))).toBe(true);
  });
});
