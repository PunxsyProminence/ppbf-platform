/**
 * @jest-environment jsdom
 */

// THE FAMILY HOME IN BOTH LOOKS, through the page itself (issue #3131, lane E). The new look is a drawing: the
// same reads, the same words, the same presses. So the hub is drawn both ways from one server, and what the old one
// says or offers the new one must too, on every tab, with every read answered and with every read failed.

import '@testing-library/jest-dom';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_FOR_EVERYBODY, LOOK_KEY } from './look/looks';
import ParentHub from './ParentHub';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

const TABS = ['Overview', 'Parent Floor', 'Assignments', 'Observations', 'Family Goals', 'Messages', 'Attendance', 'Progress', 'Resources', 'SHADOW Intel'];
const LONG = 'Bartholomew Montgomery-Featherstonehaugh III';
const message = (note_id: string, athlete_id: string, note_text: string, created_at: string, task: unknown = null) => ({
  note_id, athlete_id, athlete_name: athlete_id === 'a1' ? 'Ivy Doe' : LONG, sender_role: 'coach', sender_name: 'Coach Rivera', note_text, created_at, task,
});
// Monday 2027-01-04, in the evening at the gym.
const ANSWERS: Record<string, unknown> = {
  'athletes/list': { items: [{ athlete_id: 'a1', full_name: 'Ivy Doe' }, { athlete_id: 'a2', full_name: LONG }] },
  'parent/messages': { items: [
    message('n1', 'a1', 'Wash the wraps.', '2027-01-02T15:00:00Z', { due_date: '2027-01-05', completed_at: null }),
    message('n2', 'a2', 'Bring the form back.', '2027-01-03T15:00:00Z', { due_date: '2027-01-06', completed_at: '2027-01-04T15:00:00Z' }),
    message('n3', 'a1', 'Skip for ten minutes.', '2026-12-20T15:00:00Z', { due_date: '2026-12-22', completed_at: null }),
    message('n4', 'a1', 'She worked hard tonight.', '2027-01-04T15:00:00Z'),
  ] },
  'parent/message-reads': { items: [{ note_id: 'n1' }] },
  'parent/message-replies': { items: [] },
  'parent/family-threads': { items: [] },
  'profile/card': { card: { athleteId: 'a1', accountId: null, displayName: 'Ivy Doe', ringName: 'Poison', portraitPath: null, initials: 'ID', photoAvailable: false, corner: null, timeAtGym: null } },
  'parent/safety': { items: [{ athlete_name: 'Ivy Doe', hold: { reason: 'x' }, gates: [], waivers: { photo: 'missing' } }] },
  scheduler: {
    classes: [{ class_id: 'c1', title: 'Week 4 Tuesday', start_at: '2027-01-05T22:30:00Z', location: 'Main floor', status: 'open' }, { class_id: 'c2', title: 'Later class', start_at: '2027-01-07T22:30:00Z', location: 'Main floor', status: 'open' }],
    registrations: [{ registration_id: 'r2', class_id: 'c2', athlete_id: 'a1', status: 'registered' }, { registration_id: 'r1', class_id: 'c1', athlete_id: 'a1', status: 'waitlisted' }],
    attendance: [],
  },
  'achievements/milestones': { items: [], completed_sessions: 14 },
  'on-the-floor': { ok: true, on_the_floor: ['a1'] },
  'announcements/get': { ok: true, announcements: [] },
  'parent/support-status': { memberships: [], scholarship: 'none_recorded', supports: [] },
  'parent/body-mass': { body_mass: { latest: { pounds: 101, observed_at: '2027-01-03T15:00:00Z' }, flag_text: null } },
};
type Look = 'old' | 'new';
let asked: string[] = [];
let answers: Record<string, unknown> = {};

beforeEach(() => jest.useFakeTimers({ now: Date.parse('2027-01-04T23:00:00Z') }));
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

const settle = () => act(async () => { await jest.advanceTimersByTimeAsync(50); });
/** Draws the hub. An answer of 'never' leaves that read out for good. */
async function open(look: Look, { over = {}, failed = false }: { over?: Record<string, unknown>; failed?: boolean } = {}) {
  cleanup();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  answers = { ...ANSWERS, ...over };
  global.fetch = jest.fn((url: unknown, init?: RequestInit) => {
    const path = String(url).replace(/^.*\/api\/pilot\//, '');
    const method = init?.method ?? 'GET';
    asked.push(`${method} ${path} ${String(init?.body ?? '')}`);
    const body = answers[`${method === 'GET' ? '' : `${method} `}${path.split('?')[0]}`];
    if (body === 'never') return new Promise(() => {});
    const ok = body !== undefined && !failed;
    return Promise.resolve({ ok, status: ok ? 200 : 500, json: async () => (ok ? body : { error: 'It is down.' }) } as unknown as Response);
  }) as unknown as typeof fetch;
  let box!: HTMLElement;
  await act(async () => { box = render(<ParentHub />).container; });
  await settle();
  return box;
}
const press = async (name: string | RegExp, inside: HTMLElement = document.body) => {
  await act(async () => { fireEvent.click(within(inside).getAllByRole('button', { name })[0]); });
  await settle();
};
const note = (name: string | RegExp) => screen.getByRole('region', { name });
const pressed = (name: string) => screen.getAllByRole('button', { name }).find((one) => one.hasAttribute('aria-pressed'));

function wordsOf(box: HTMLElement) {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const words = new Set<string>();
  while (walker.nextNode()) { const text = walker.currentNode.textContent?.replace(/\s+/g, ' ').trim(); if (text) words.add(text); }
  return words;
}
const waysOf = (box: HTMLElement) => [...box.querySelectorAll('a')].map((one) => `${one.textContent} -> ${one.getAttribute('href')}`);
const missing = (old: Iterable<string>, now: Iterable<string>) => { const have = new Set(now); return [...old].filter((one) => !have.has(one)); };
/** Said another way on the fridge: the line over the title, and three headings over parts that hang on a note of their own. */
const RENAMED = ['Parent Support Hub', 'Quick Actions', 'For the fridge'];

it('is worn by a device that asks to try it, and never by one that keeps the old look', async () => {
  await open('new');
  expect(note('Your jobs this week')).toBeInTheDocument();
  // The page keeps its door's name (parentHubSummary.test.tsx); the fridge is said above it.
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Parent Hub');
  expect(screen.getByText('The fridge')).toBeInTheDocument();
  await open('old');
  expect(screen.queryByText('The fridge')).toBeNull();
  expect(screen.queryByText('Your jobs this week')).toBeNull();
});

it('is what everybody sees, on a device that never asked', async () => {
  await open('old');
  cleanup();
  window.localStorage.clear();
  await act(async () => { render(<ParentHub />); });
  await settle();
  expect(LOOK_FOR_EVERYBODY.familyHome).toBe('new');
  expect(note('Your jobs this week')).toBeInTheDocument();
});

describe.each([['every read answered', false], ['every read failed', true]])('with %s', (_what, failed) => {
  it.each(TABS)('says and offers on %s all that the old look does, and asks the server the same', async (tab) => {
    const look = async (which: Look) => {
      const box = await open(which, { failed });
      if (tab !== 'Overview') await press(tab, box.querySelector('.ge-family__rail') as HTMLElement);
      return { words: wordsOf(box), ways: waysOf(box), asked: [...asked].sort() };
    };
    const old = await look('old');
    const now = await look('new');
    expect(old.words.size).toBeGreaterThan(20);
    expect(missing(old.words, now.words).filter((one) => !RENAMED.includes(one))).toEqual([]);
    expect(missing(old.ways, now.ways)).toEqual([]);
    expect(now.asked).toEqual(old.asked);
  });
});

describe('the notes', () => {
  it('Safety & Consent hangs first, word for word', async () => {
    const box = await open('new');
    const safety = screen.getByTestId('parent-safety-card');
    expect(safety).toHaveTextContent('Ivy Doe: 1 active training hold, 1 waiver missing. This is not a punishment — see the Safety page for details.');
    expect(box.querySelector('.door')?.firstElementChild).toContainElement(safety);
  });

  it('the next class is the soonest one, with its standing', async () => {
    await open('new');
    const gym = note(/Next at the gym/);
    expect(gym).toHaveTextContent('Week 4 Tuesday');
    expect(gym).toHaveTextContent('Main floor | Waitlisted');
    expect(gym).not.toHaveTextContent('Later class');
  });

  it('names and dates the newest message for this child, and never prints one', async () => {
    const box = await open('new');
    const coach = note(/From the coach/);
    expect(coach).toHaveTextContent('From Coach Rivera');
    expect(coach).toHaveTextContent('Jan 4');
    expect(coach).toHaveTextContent('New');
    expect(box).not.toHaveTextContent('She worked hard tonight.');
    expect(box.querySelector('[data-read-note]')).toBeNull();

    await open('new', { over: { 'parent/message-reads': { items: [{ note_id: 'n4' }] } } });
    expect(within(note(/From the coach/)).queryByText('New')).toBeNull();
  });

  it('the jobs are every child\'s, and each says whose', async () => {
    await open('new');
    const jobs = note('Your jobs this week');
    expect(jobs).toHaveTextContent('1 of 2 done this week (January 4, 2027 to January 10, 2027).');
    const week = within(within(jobs).getByRole('list', { name: 'Due this week' })).getAllByRole('listitem');
    expect(week.map((one) => one.firstElementChild?.textContent)).toEqual(['Ivy', 'Bartholomew']);
    const late = within(jobs).getByRole('list', { name: 'Still open: earlier or no due date' });
    expect(late).toHaveTextContent('Skip for ten minutes.');
    expect(late).toHaveTextContent('Past due');
  });

  it.each([
    ['the children read failed', undefined, ['Ivy', 'Ivy']],
    ['it is still out', 'never', ['Ivy', 'Ivy']],
    ['two have no name on file', { items: [{ athlete_id: 'aaa1', full_name: null }, { athlete_id: 'bbb2', full_name: null }] }, ['Your child (aaa1)', 'Your child (bbb2)']],
    ['there is one child, whom nobody needs to name', { items: [{ athlete_id: 'a1', full_name: 'Ivy Doe' }] }, ['Wash the wraps.', 'Skip for ten minutes.']],
  ])('and still says whose when %s', async (_when, roster, firsts) => {
    const list = ANSWERS['parent/messages'] as { items: Array<ReturnType<typeof message>> };
    const noNames = firsts[0].startsWith('Your');
    const items = noNames
      ? [{ ...list.items[0], athlete_id: 'aaa1', athlete_name: null }, { ...list.items[1], athlete_id: 'bbb2', athlete_name: null }]
      : list.items.filter((one) => one.athlete_id === 'a1');
    await open('new', { over: { 'athletes/list': roster, 'parent/messages': { items } } });
    expect(within(note('Your jobs this week')).getAllByRole('listitem').map((one) => one.firstElementChild?.textContent)).toEqual(firsts);
  });

  it('a reply from the gym counts as the newest, and "none" is said only when both reads say it', async () => {
    const thread = { thread_id: 't1', athlete_id: 'a1', created_at: '2027-01-04T16:00:00Z', posts: [
      { post_id: 'p1', from: 'you', staff_name: null, text: 'Is she on Tuesday?', created_at: '2027-01-04T16:00:00Z', new_to_me: false },
      { post_id: 'p2', from: 'staff', staff_name: 'Coach Stone', text: 'Yes, she is.', created_at: '2027-01-04T17:00:00Z', new_to_me: true },
    ] };
    const box = await open('new', { over: { 'parent/family-threads': { items: [thread] } } });
    expect(note(/From the coach/)).toHaveTextContent('From Coach Stone');
    expect(within(note(/From the coach/)).getByText('New')).toBeInTheDocument();
    expect(box).not.toHaveTextContent('Yes, she is.');

    // The server's word for a coach it cannot name never reads "From Your coach".
    await open('new', { over: { 'parent/family-threads': { items: [{ ...thread, posts: [{ ...thread.posts[1], staff_name: 'Your coach' }] }] } } });
    expect(note(/From the coach/)).toHaveTextContent(/From CoachJan 4/);

    await open('new', { over: { 'parent/family-threads': undefined, 'parent/messages': { items: [] } } });
    expect(note(/From the coach/)).toHaveTextContent('Unavailable - your messages have not loaded.');
    expect(note('Your jobs this week')).toHaveTextContent('Nothing from the gym is due this week');
  });

  it('the child\'s own card hangs on it, and a card that could not be read says so', async () => {
    await open('new');
    expect(within(note(/Their card/)).getByRole('heading', { name: 'Ivy Doe' })).toBeInTheDocument();
    await open('new', { over: { 'profile/card': undefined } });
    expect(note(/Their card/)).toHaveTextContent('Unavailable - their card could not be read.');
  });

  it('a class that has started is not the next one', async () => {
    await open('new');
    jest.setSystemTime(Date.parse('2027-01-06T15:00:00Z'));
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(note(/Next at the gym/)).toHaveTextContent('Later class');
  });

  it('a tick is sent for that job, and shows what the server answered', async () => {
    await open('new', { over: { 'POST parent/messages': { ok: true, task: { due_date: '2027-01-05', completed_at: '2027-01-04T23:00:00Z' } } } });
    const box = within(note('Your jobs this week')).getByRole('checkbox', { description: 'Ivy Wash the wraps.' });
    await act(async () => { fireEvent.click(box); });
    await settle();
    expect(asked).toContain('POST parent/messages {"note_id":"n1","completed":true}');
    expect(note('Your jobs this week')).toHaveTextContent('2 of 2 done this week');
    expect(box).toBeChecked();
  });

  it('a refused tick says so on the note, whichever child is chosen, and leaves the box as it was', async () => {
    await open('new');
    await press(LONG);
    const box = within(note('Your jobs this week')).getByRole('checkbox', { description: 'Ivy Wash the wraps.' });
    await act(async () => { fireEvent.click(box); });
    await settle();
    expect(within(note('Your jobs this week')).getByRole('alert')).toHaveTextContent('That tick did not save — It is down.');
    expect(box).not.toBeChecked();
  });

  it('another child changes the notes that are about one child', async () => {
    await open('new');
    await press(LONG);
    expect(note(/Next at the gym/)).toHaveTextContent('BartholomewNo upcoming sessions this athlete is registered for.');
    expect(note(/From the coach/)).toHaveTextContent('Jan 3');
  });

  it.each([
    ['See attendance', 'Attendance'], ['Read and write back', 'Messages'], ['Open Parent Floor', 'Parent Floor'],
    ['See what they earned', 'Progress'], ['Guides and home exercises', 'Resources'],
  ])('%s opens the %s tab', async (button, tab) => {
    await open('new');
    await press(button);
    expect(pressed(tab)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Your jobs this week')).toBeNull();
  });
});

describe('a note that does not know says so', () => {
  it('while its read is out', async () => {
    await open('new', { over: { 'parent/messages': 'never', scheduler: 'never', 'achievements/milestones': 'never' } });
    expect(note(/Next at the gym/)).toHaveTextContent('Reading the schedule');
    expect(note(/From the coach/)).toHaveTextContent('Reading your messages');
    expect(note('Your jobs this week')).toHaveTextContent('Reading your messages');
    expect(note(/Their card/)).toHaveTextContent('Reading...');
  });

  it('when its read failed', async () => {
    await open('new', { over: { 'parent/messages': undefined, scheduler: undefined, 'achievements/milestones': undefined } });
    expect(note(/Next at the gym/)).toHaveTextContent('Unavailable - the schedule could not be read.');
    expect(note(/From the coach/)).toHaveTextContent('Unavailable - your messages have not loaded. This is not an empty inbox.');
    expect(note('Your jobs this week')).toHaveTextContent('Unavailable - your tasks could not be shown. This is not an empty list.');
    expect(note(/Their card/)).toHaveTextContent('Unavailable');
  });

  it('while the children are being read, when that failed, and when there are none', async () => {
    const said = () => ['Next at the gym', 'From the coach', 'Their card'].map((name) => note(new RegExp(name)).textContent);
    await open('new', { over: { 'athletes/list': 'never' } });
    said().forEach((one) => expect(one).toContain('Reading...'));
    await open('new', { over: { 'athletes/list': undefined } });
    said().forEach((one) => expect(one).toContain('Unavailable - no child selected.'));
    expect(screen.getByRole('button', { name: 'Retry loading children' })).toBeInTheDocument();
    await open('new', { over: { 'athletes/list': { items: [] } } });
    said().forEach((one) => expect(one).toContain('Unavailable - no child selected.'));
    expect(screen.getByText('No children found')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Print their card and certificate' })).toBeNull();
  });

  it('and says nothing is due only when it read that', async () => {
    await open('new', { over: { 'parent/messages': { items: [] } } });
    expect(note('Your jobs this week')).toHaveTextContent('Nothing from the gym is due this week (January 4, 2027 to January 10, 2027).');
    expect(note(/From the coach/)).toHaveTextContent('No messages yet.');
  });
});

/* The words are as large as the gym floor's in the new look alone, on every tab: jsdom reads no stylesheet, so what is held
   is the mark the sizes hang on, and that the old look has neither it nor anything new round its parts. */
it('is written large in the new look, and the old look keeps its own sizes and its own boxes', async () => {
  for (const tab of ['Overview', 'Messages']) {
    const hub = async (look: Look) => {
      const box = await open(look);
      if (tab !== 'Overview') await press(tab, box.querySelector('.ge-family__rail') as HTMLElement);
      return box.firstElementChild as HTMLElement;
    };
    const large = await hub('new');
    expect(large).toHaveAttribute('data-surface', 'kiosk');
    expect(within(large).getByText('Parent Floor tasks').closest('.tiles')).not.toBeNull();
    const old = await hub('old');
    expect(old).not.toHaveAttribute('data-surface');
    expect(old.className).toBe('ge-family on-canvas min-h-screen rounded-[var(--r-lg)] font-sans text-[color:var(--hide-900)]');
    expect(within(old).getByText('Parent Floor tasks').closest('.tiles')).toBeNull();
  }
});
