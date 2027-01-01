/**
 * @jest-environment jsdom
 */

// THE PASSBOOK IN BOTH LOOKS, through the page itself (issue #3131). The new look is a drawing: the same reads, the same
// words, the same presses. So the page is drawn both ways from one server, and whatever the old one says or offers the
// new one must too. What the new one has of its own, the tabs, is tested here as well.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CoachPassbookPage from './page';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, className, onClick }: { href: string; children: ReactNode; className?: string; onClick?: () => void }) => <a href={href} className={className} onClick={onClick}>{children}</a>,
}));
jest.mock('@/components/RoleStandaloneView', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const EMPTY = { attendance: [], sessions: [], readiness: [], goals: [], corner: { guardians: [], observations: [] }, progression_gaps: [] };
const FULL = {
  attendance: [
    { attendance_id: 'a1', attendance_date: '2026-10-01', status: 'present', stamp_code: 'PRESENT', notes: 'Came early' },
    { attendance_id: 'a2', attendance_date: '2026-09-28', status: 'left at the door', stamp_code: null },
  ],
  sessions: [{ session_id: 's1', date: '2026-10-01', rpe: null, notes: 'Felt slow', completed_flag: true }, { session_id: 's2', date: '2026-09-28', rpe: 6, completed_flag: false }],
  readiness: [{ readiness_id: 'r1', score: 72, category: 'green', measured_at: '2026-10-01' }],
  goals: [{ goal_id: 'g1', title: 'Keep my hands up', target_date: null, metric: '', status: 'active' }],
  corner: {
    guardians: [{ parent_id: 'p1', full_name: 'Pat Parent', relationship_to_athlete: 'mother' }],
    observations: [{ note_id: 'n1', note_type: 'coach_observation', note_text: 'Guard is higher', created_at: '2026-10-02T12:00:00.000Z' }],
  },
  progression_gaps: [{ gap_id: 'x1', gap_type: 'endurance', gap_description: 'Missed 3 of 4', severity: 'high', status: 'identified', created_at: '2026-10-03T00:00:00.000Z' }],
};
const NAMES: Record<string, string> = { a1: 'Ace Example', a2: LONG };
interface Server { roster?: 'fails' | 'waiting' | 'nobody'; pages?: object; book?: number | 'waiting'; panels?: 'fail' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 15; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (url.endsWith('/coach/athletes')) {
      if (server.roster === 'waiting') return new Promise(() => {});
      return server.roster === 'fails' ? answer({}, 500) : answer({ items: server.roster === 'nobody' ? [] : Object.entries(NAMES).map(([athlete_id, full_name]) => ({ athlete_id, full_name })) });
    }
    const one = /passbook\?athlete_id=(.+)$/.exec(url)?.[1];
    if (one) {
      if (server.book === 'waiting') return new Promise(() => {});
      return server.book ? answer({}, server.book) : answer({ passbook: { athlete: { athlete_id: one, full_name: NAMES[one], weight_class: one === 'a1' ? '57 kg' : '', gym_status: 'on_leave' }, pages: server.pages ?? FULL } });
    }
    if (server.panels === 'fail') return answer({}, 500);
    if (url.includes('behaviour-observations')) return answer({ ok: true, observations: [] });
    if (url.includes('behaviour-patterns')) return answer({ ok: true, reviewDate: /reviewDate=([0-9-]+)/.exec(url)?.[1], asOf: '', bars: null, notEvaluated: null, behaviours: [] });
    const words = url.includes('reset') ? { setback: [], reset_how: [], back_on_task: [] } : url.includes('confidence') ? { moment: [], looked: [] } : [];
    if (/frustration|reset|confidence/.test(url)) return answer({ ok: true, words, text_max: 500, entries: [], more: false });
    return answer({}, 404);
  }) as unknown as typeof fetch;
  const { container } = render(<CoachPassbookPage />);
  await settle();
  return container;
}
const pick = async (id: string) => { fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: id } }); await settle(); };
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };

const clean = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim();
/** Everything the page says and offers, in the order it is read, apart from the tabs. */
function told(box: HTMLElement) {
  const copy = box.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[role="tablist"], [data-shut-notices], .hint').forEach((one) => one.remove());
  // The review of the behaviour patterns stands next to the reports in the new look, and after the Head panels in the old.
  const parts = (from: HTMLElement) => [...from.querySelectorAll('h2')].map((one) => clean(one.textContent).replace(/^(Patterns at review).*/, '$1'));
  const order = parts(copy);
  const review = [...copy.querySelectorAll('section')].find((one) => /^Patterns at review/i.test(clean(one.textContent)));
  const patterns = clean(review?.textContent ?? '');
  review?.remove();
  const say = (from: HTMLElement) => {
    const walker = document.createTreeWalker(from, NodeFilter.SHOW_TEXT);
    const words: string[] = [];
    while (walker.nextNode()) { const text = clean(walker.currentNode.textContent); if (text) words.push(text); }
    return words;
  };
  const offers = [...copy.querySelectorAll('a, button, input, select, option, textarea')].map((one) => [
    one.tagName, one.getAttribute('aria-label') ?? clean(one.textContent), one.getAttribute('href'), one.id, (one as HTMLInputElement).disabled, one.getAttribute('aria-expanded'),
  ].join('|'));
  const notices = [...copy.querySelectorAll('[role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')}: ${clean(one.textContent)}`);
  const headings = [...copy.querySelectorAll('h1, h2, h3')].map((one) => `${one.tagName} ${clean(one.textContent)}`);
  return { order, words: say(copy), offers, notices, headings, patterns, asked: [...asked].sort() };
}
async function bothWays(server: Server, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('.desk') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  // The small line over the old title.
  expect(seen[0].words.shift()).toBe('Records');
  const [{ order: before, ...was }, { order: after, ...is }] = seen;
  expect(is).toEqual(was);
  if (before.includes('Attendance')) {
    const rest = ['Behaviour reports', 'Frustration responses', 'Reset entries', 'Confidence entries'];
    const [last, own] = ['Patterns at review', 'Your double-marking'];
    expect(before.slice(-6)).toEqual([...rest, last, own]);
    expect(after.slice(-6)).toEqual([rest[0], last, ...rest.slice(1), own]);
  }
  return is;
}

beforeEach(() => { window.localStorage.clear(); window.sessionStorage.clear(); });
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['nobody chosen', {}, null, 'Choose an athlete'],
    ['the athletes on their way', { roster: 'waiting' }, null, 'Loading your athletes...'],
    ['athletes that could not be read', { roster: 'fails' }, null, /not a statement that you have none/],
    ['no athletes', { roster: 'nobody' }, null, 'No athletes are available to choose.'],
    ['a book on its way', { book: 'waiting' }, 'a1', 'Loading…'],
    ['a book this coach may not read', { book: 403 }, 'a1', /You do not have access/],
    ['no book', { book: 404 }, 'a1', 'No passbook was found for this athlete.'],
    ['a book that could not be read', { book: 500 }, 'a1', /could not be loaded/],
    ['a full book', {}, 'a1', 'Guard is higher'],
    ['a full book under a long name', {}, 'a2', LONG],
    ['an empty book', { pages: EMPTY }, 'a1', 'Nothing recorded.'],
    ['a book whose own reads all fail', { panels: 'fail' }, 'a1', /Frustration responses could not be loaded/],
  ] as [string, Server, string | null, string | RegExp][])('with %s', async (_what, server, who, says) => {
    const seen = await bothWays(server, async () => { if (who) await pick(who); });
    expect(seen.words).toContainEqual(typeof says === 'string' ? says : expect.stringMatching(says));
  });

  it('with a session and a goal opened', async () => {
    const seen = await bothWays({}, async () => { await pick('a1'); await press(/^Open session of October 1/); await press('Open goal Keep my hands up'); });
    expect(seen.asked.filter((one) => /(sessions|goals)\/get/.test(one))).toHaveLength(2);
    expect(seen.offers.join()).toContain('Close goal Keep my hands up');
  });
});

describe('the tabs', () => {
  const tabs = () => screen.getAllByRole('tab');
  const at = () => tabs().filter((tab) => tab.getAttribute('aria-selected') === 'true').map((tab) => tab.firstChild?.textContent);
  const inSight = () => screen.getAllByRole('tabpanel').filter((page) => !page.classList.contains('shut'));

  it('opens one page at a time, each panel named by its tab', async () => {
    await open('new', {});
    await pick('a1');
    expect(tabs().map((tab) => tab.firstChild?.textContent)).toEqual(['Sessions', 'Readiness', 'Goals', 'Corner', 'Progression gaps', 'Behaviour', 'Head']);
    expect(at()).toEqual(['Sessions']);
    const holds = [['Sessions'], ['Readiness'], ['Goals'], ['Corner'], ['Progression gaps'], ['Behaviour reports', 'Patterns at review'], ['Frustration responses', 'Reset entries', 'Confidence entries']];
    for (const [i, tab] of tabs().entries()) {
      fireEvent.click(tab);
      expect(within(inSight()[0]).getAllByRole('heading', { level: 2 }).map((one) => clean(one.textContent).replace(/^(Patterns at review).*/, '$1'))).toEqual(holds[i]);
      expect(at()).toEqual([tab.firstChild?.textContent]);
      expect(inSight()).toHaveLength(1);
      expect(inSight()[0].getAttribute('aria-labelledby')).toBe(tab.id);
      expect(inSight()[0].id).toBe(tab.getAttribute('aria-controls'));
    }
    expect(within(inSight()[0]).getByRole('region', { name: 'Frustration responses' })).toBeTruthy();
  });

  it('are walked with the arrow keys, round the ends, with one stop for the Tab key', async () => {
    await open('new', {});
    await pick('a1');
    const key = (name: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key: name });
    tabs()[0].focus();
    for (const [name, lands] of [['ArrowRight', 'Readiness'], ['ArrowLeft', 'Sessions'], ['ArrowLeft', 'Head'], ['Home', 'Sessions'], ['End', 'Head'], ['ArrowRight', 'Sessions']]) {
      key(name);
      expect(at()).toEqual([lands]);
      expect(document.activeElement?.firstChild?.textContent).toBe(lands);
      expect(tabs().filter((tab) => tab.tabIndex === 0)).toEqual([document.activeElement]);
    }
  });

  it('says which pages hold nothing, and never guesses for a part that reads for itself', async () => {
    const bare = () => tabs().filter((tab) => tab.textContent?.includes('nothing on record')).map((tab) => tab.firstChild?.textContent);
    await open('new', { pages: EMPTY, panels: 'fail' });
    await pick('a1');
    expect(bare()).toEqual(['Sessions', 'Readiness', 'Goals', 'Corner', 'Progression gaps']);
    await open('new', { pages: { ...FULL, corner: { ...EMPTY.corner, guardians: FULL.corner.guardians }, goals: [] } });
    await pick('a1');
    expect(bare()).toEqual(['Goals']);
  });

  it('say when there is an alert behind them, and out loud while they are shut', async () => {
    const said = () => document.querySelector('[data-shut-notices]')?.textContent;
    const marked = () => tabs().filter((tab) => tab.textContent?.includes('has a notice')).map((tab) => tab.firstChild?.textContent);
    await open('new', { panels: 'fail' });
    await pick('a1');
    expect(marked()).toEqual(['Behaviour', 'Head']);
    expect(said()).toBe('Behaviour has a notice. Head has a notice.');
    fireEvent.click(tabs()[6]);
    expect(marked()).toEqual(['Behaviour', 'Head']);
    expect(said()).toBe('Behaviour has a notice.');
    await open('new', {});
    await pick('a1');
    expect(marked()).toEqual([]);
    expect(said()).toBe('');
  });

  it('leave the browser its own Back', async () => {
    await open('new', {});
    await pick('a1');
    expect(fireEvent.keyDown(tabs()[1], { key: 'ArrowLeft', altKey: true })).toBe(true);
    expect(at()).toEqual(['Sessions']);
  });

  it.each([
    [[['high', 'identified'], ['low', 'in_progress'], ['critical', 'completed']], '2 open · high'],
    [[['medium', 'assigned'], ['critical', 'assigned'], ['high', 'assigned']], '3 open · critical'],
    [[['high', 'completed']], ''],
    [[['critical', 'deferred'], ['low', 'identified']], '1 open · low · 1 deferred'],
    [[['very bad', 'identified']], '1 open · very bad'],
    [[['very bad', 'identified'], ['high', 'identified'], ['low', 'some_new_word']], '2 open · high · very bad · 1 some new word'],
    [[], 'nothing on record'],
  ])('says on the gaps tab what is open and how bad, for %j', async (gaps, says) => {
    await open('new', { pages: { ...FULL, progression_gaps: gaps.map(([severity, status], i) => ({ ...FULL.progression_gaps[0], gap_id: `x${i}`, severity, status })) } });
    await pick('a1');
    expect(tabs()[4].textContent).toBe(`Progression gaps${says}`);
    expect(at()).toEqual(['Sessions']);
  });

  it('keeps what was typed when the page is turned, and reads nothing again', async () => {
    await open('new', {});
    await pick('a1');
    fireEvent.click(tabs()[6]);
    fireEvent.change(screen.getByLabelText('What set it off'), { target: { value: 'Lost the round' } });
    const before = asked.length;
    fireEvent.click(tabs()[2]);
    fireEvent.click(tabs()[6]);
    await settle();
    expect((screen.getByLabelText('What set it off') as HTMLTextAreaElement).value).toBe('Lost the round');
    expect(asked).toHaveLength(before);
  });

  it('go back to the first page with another athlete, and nothing of the one before stays', async () => {
    await open('new', {});
    await pick('a1');
    fireEvent.click(tabs()[6]);
    fireEvent.change(screen.getByLabelText('What set it off'), { target: { value: 'Lost the round' } });
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'a2' } });
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Ace Example' })).toBeNull();
    await settle();
    expect(at()).toEqual(['Sessions']);
    expect((screen.getByLabelText('What set it off') as HTMLTextAreaElement).value).toBe('');
  });

  it('shut a page on a screen only, so that the book prints whole', () => {
    const css = readFileSync(path.join(__dirname, 'OpenBook.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css.match(/[^{}]*\.shut\b[^}]*\}/g)).toHaveLength(1);
    expect(css).toMatch(/@media screen \{ \.shut \{ display: none; \} \}/);
    // A list that scrolls under the hand is cut short nowhere but on a screen.
    expect(css.match(/max-height/g)).toHaveLength(1);
    expect(css).toMatch(/@media screen \{ \.part > \.days \{ max-height:[^}]*\} \}/);
  });
});

it('stamps the word on record for a day, and only days on record', async () => {
  await open('new', {});
  await pick('a1');
  const stamps = within(screen.getByRole('heading', { name: 'Attendance' }).parentElement as HTMLElement).getAllByRole('listitem');
  expect(stamps.map((one) => clean(one.textContent))).toEqual(['October 1, 2026: PRESENT — Came early', 'September 28, 2026: left at the door']);
});
