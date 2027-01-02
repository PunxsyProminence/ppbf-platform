/**
 * @jest-environment jsdom
 */

// THE COACH HOME IN BOTH LOOKS, through the page itself (issue #3131, lane A). The
// new look is a drawing: the same reads, the same words, the same presses. So the
// page is drawn both ways from one server, and whatever the old one says or offers
// the new one must too, on every tab, with every read answered and with every read
// failed.

import '@testing-library/jest-dom';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import CoachWorkspace from './CoachWorkspace';
import { LOOK_FOR_EVERYBODY, LOOK_KEY, type LookRoom } from './look/looks';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

const at = (time: string) => `2027-01-04T${time}:00Z`;
beforeEach(() => {
  jest.useFakeTimers({ now: Date.parse(at('22:18')) });
  window.history.replaceState(null, '', '/coach/environment/intake-router');
  window.localStorage.clear();
  Element.prototype.scrollIntoView = jest.fn();
});
afterEach(() => { cleanup(); jest.useRealTimers(); });

const PEOPLE = ['Ace Adams', 'Dee Dunn', 'Finn Foster', 'Gia Grant'].map((full_name, i) => ({ athlete_id: `a${i}`, full_name, gym_status: 'Foundations', active_flag: true }));
const CLASS = { class_id: 'c1', title: 'Week 4 Monday', start_at: at('22:30'), end_at: at('23:15'), location: 'Main floor', status: 'open', plan_name: 'Week 4 Monday', plan_script_id: 's1', capacity: 16, registered_count: 4, coach_account_id: 'me' };
const ANSWERS: Record<string, unknown> = {
  'auth/session': { authenticated: true, account_id: 'me' },
  'athletes/list': { items: PEOPLE },
  'profile/roster': { items: PEOPLE.map((one, i) => ({ athlete_id: one.athlete_id, account_id: `p${i}`, initials: 'XX', ring_name: i === 0 ? 'Aces' : null, photo_available: false, is_mine: true })) },
  'coach/readiness-board': { items: [], checked_in_today: ['a0', 'a2'] },
  'coach/attendance-today': { ok: true, covered: PEOPLE.map((one) => one.athlete_id), marks: [{ athlete_id: 'a3', status: 'excused' }] },
  'on-the-floor/classes': { ok: true, read_at: at('22:18'), classes: [], rounds: [] },
  'on-the-floor': { ok: true, athletes: PEOPLE.slice(0, 2) },
  scheduler: { classes: [CLASS], coaching_requests: [], registrations: [], attendance: [] },
  'session-scripts/runs': { run: null },
  'session-scripts': { script: { script_id: 's1', name: 'Week 4 Monday', authoring_state: 'published', blocks: [{ block_id: 'b0', block_label: 'Warm-Up', start_offset_min: 0, end_offset_min: 5, contact_level: 'none', minutes_set: true }] }, scripts: [{}] },
  escalations: { escalations: [{ escalation_id: 'e1', athlete_id: 'a1', source_type: 'training_hold', severity: 'high', reason: 'Headache after rounds.', status: 'open', created_at: at('14:00'), metadata: null }] },
  'coach/pain-reports': { ok: true, windowDays: 7, truncated: false, count: 1, painReports: [{ nearMissId: 'n1', athleteId: 'a2', athleteName: 'Finn Foster', severity: 'moderate', painScore: 6, location: 'Left wrist', painType: 'Sharp', observedAt: at('16:00'), recordedAt: at('16:05'), reporter: 'athlete', note: 'Hurts when I hook.', reviewed: null }] },
  'coach/barrier-reports': { barrierReports: [{ note_id: 'b1', athlete_id: 'a3', athlete_name: 'Gia Grant', athlete_is_adult: false, note_type: 'transportation_barrier', note_text: 'The car is in the shop.', reporter_role: 'parent', created_at: at('13:00'), handled: null }], truncated: false },
  'coach/shared-session-notes': { sharedNotes: [{ athlete_id: 'a0', athlete_name: 'Ace Adams', note: 'Slept badly.', session_started_at: at('17:00') }], truncated: false },
  'coach/cards': { items: [] },
  'announcements/get': { ok: true, announcements: [] },
  'shadow/review-projection': { queue: [{ intake_case_id: 'i1', summary: 'Paperwork', status: 'pending_review', case_status: 'pending_review', updated_at: at('15:00') }], total: 1 },
  'shadow/observation-projection': { observations: [] },
  'coach/development': { goals: [], activities: [] },
  'coach/credentials': { items: [] },
  'coach/athlete-check-in': { today: null, hold_warning: { scope: 'contact_only', reason_category: 'Medical', athlete_explanation: 'No contact until the doctor clears you.', lift_condition_text: '' } },
};
type Look = 'old' | 'new';
let asked: string[] = [];
/** The one read the new look adds: the good nights on its wall. */
const TAPE = 'GET good-nights ';
/** What the server says now; a test may change its mind after the page is open. */
let answers: Record<string, unknown> = {};

async function open(look: Look, { over = {}, failed = false }: { over?: Record<string, unknown>; failed?: boolean } = {}) {
  cleanup();
  // The new one is what a coach gets who asked for nothing.
  if (look === 'old') window.localStorage.setItem(LOOK_KEY, 'old');
  else window.localStorage.removeItem(LOOK_KEY);
  asked = [];
  answers = { ...ANSWERS, ...over };
  global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
    const path = String(url).replace(/^.*\/api\/pilot\//, '');
    asked.push(`${init?.method ?? 'GET'} ${path} ${String(init?.body ?? '')}`);
    const body = answers[path.split('?')[0]];
    const ok = body !== undefined && (!failed || path.startsWith('auth/'));
    return { ok, status: ok ? 200 : 500, json: async () => (ok ? body : { error: 'x' }) } as unknown as Response;
  }) as unknown as typeof fetch;
  let box!: HTMLElement;
  await act(async () => { box = render(<CoachWorkspace />).container; });
  await act(async () => { await jest.advanceTimersByTimeAsync(50); });
  return box;
}
const settle = () => act(async () => { await jest.advanceTimersByTimeAsync(50); });
const isNew = (box: HTMLElement) => box.querySelector('.slate') !== null;
const row = (id: string) => document.querySelector(`[data-roster-athlete-id="${id}"]`) as HTMLElement;

/** Every sentence, control and way out of the page below the board. The board itself is coachHomeBoard.test.tsx's. */
function below(box: HTMLElement) {
  const copy = box.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('.coach-floor-focus, .room').forEach((one) => one.remove());
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (walker.nextNode()) { const text = walker.currentNode.textContent?.replace(/\s+/g, ' ').trim(); if (text) words.push(text); }
  return {
    words,
    controls: [...copy.querySelectorAll('button, a, input, select, textarea, summary')].map((one) => `${one.tagName} ${one.getAttribute('aria-label') ?? one.textContent} ${one.getAttribute('href') ?? ''}${(one as HTMLButtonElement).disabled ? ' (off)' : ''}`),
    alerts: [...copy.querySelectorAll('[role=alert], [role=status], .badge')].map((one) => one.textContent),
  };
}
/** What is in the first and not in the second, counting repeats. */
const lost = (first: readonly (string | null)[], second: readonly (string | null)[]) => {
  const left = [...second];
  return first.filter((one) => { const i = left.indexOf(one); if (i < 0) return true; left.splice(i, 1); return false; });
};

/* The first words of the old home: the open tab's name and what the page is for. The new home opens on the slate instead. */
const MASTHEAD = ['Coach home', 'Dashboard', 'Coach workspace · Live session management', 'Manage your program floor, develop yourself, and track athlete progress with SMART goals and assessments.'];
const TABS = ['Your Growth', 'Goals', 'Tasks', 'Assessments', 'Film Study', 'Athlete Reviews', 'SHADOW Intel'];
const tabNamed = (box: HTMLElement, name: string) => within(box.querySelector('.tab-rail') as HTMLElement).getByRole('button', { name: new RegExp(`^${name}`) });
const drawer = (name: string) => screen.getByText(name, { selector: 'summary > b' }).closest('details') as HTMLDetailsElement;

describe('which look the page wears', () => {
  it('everybody has the new one, once', async () => {
    expect(LOOK_FOR_EVERYBODY.coachHome).toBe('new');
    const box = await open('new');
    expect(isNew(box)).toBe(true);
    expect(box).not.toHaveTextContent(/old look|new look/i);
    expect(box.querySelector('.coach-floor-focus--board')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Start or pick a session' })).toHaveLength(1);
  });

  it('is its own switch: any other room turned on leaves this page alone', async () => {
    const asked: Record<LookRoom, 'old' | 'new'> = LOOK_FOR_EVERYBODY;
    const before = { ...asked };
    try {
      for (const room of Object.keys(asked) as LookRoom[]) asked[room] = room === 'coachHome' ? 'old' : 'new';
      expect(isNew(await open('new'))).toBe(false);
      for (const room of Object.keys(asked) as LookRoom[]) asked[room] = room === 'coachHome' ? 'new' : 'old';
      expect(isNew(await open('new'))).toBe(true);
    } finally {
      Object.assign(asked, before);
    }
  });
});

describe.each([['every read answered', false], ['every read failed', true]])('%s', (_name, failed) => {
  it('asks the server for the same things, in the same order, and for the tape on its wall', async () => {
    await open('old', { failed });
    const before = asked;
    await open('new', { failed });
    expect(before.length).toBeGreaterThan(15);
    expect(before).not.toContain(TAPE);
    expect(asked.filter((one) => one === TAPE)).toHaveLength(1);
    expect(asked.filter((one) => one !== TAPE)).toEqual(before);
  });

  it('nothing the old page says or offers is gone, on the home and on every tab', async () => {
    const pages: Record<Look, ReturnType<typeof below>[]> = { old: [], new: [] };
    for (const look of ['old', 'new'] as const) {
      const box = await open(look, { failed });
      pages[look].push(below(box));
      if (!failed) {
        fireEvent.click(row('a0'));
        await settle();
        pages[look].push(below(box));
      }
      for (const tab of TABS) {
        fireEvent.click(tabNamed(box, tab));
        await settle();
        pages[look].push(below(box));
      }
    }
    expect(pages.old.length).toBeGreaterThan(7);
    pages.old.forEach((before, i) => {
      const after = pages.new[i];
      const home = i < pages.old.length - TABS.length;
      expect(lost(before.words, after.words).sort()).toEqual(home ? [...MASTHEAD].sort() : []);
      expect(lost(before.controls, after.controls)).toEqual([]);
      expect(lost(before.alerts, after.alerts)).toEqual([]);
    });
  });
});

describe('a tag', () => {
  it('goes to that athlete on the roster, out of its closed drawer', async () => {
    await open('new');
    expect(drawer('Athletes').open).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Finn Foster, No mark yet' }));
    expect(row('a2')).toHaveFocus();
    expect(row('a2')).toBeVisible();
  });

  /* Opening a child's own check-in is a read of its own, and the coach's to ask for. */
  it('reads nothing and opens nothing about that athlete; nor does a name in the readings', async () => {
    await open('new');
    fireEvent.click(screen.getByRole('button', { name: /^How they feel/ }));
    const before = [...asked];
    fireEvent.click(screen.getByRole('button', { name: 'Finn Foster, No mark yet' }));
    await settle();
    fireEvent.click(within(screen.getByRole('heading', { name: 'Readings' }).closest('section') as HTMLElement).getByRole('button', { name: /^Dee Dunn/ }));
    await settle();
    expect(row('a1')).toHaveFocus();
    expect(asked).toEqual(before);
    // The press that does ask is the one on the roster itself.
    fireEvent.click(row('a1'));
    await settle();
    expect(asked.slice(before.length).join()).toContain('coach/athlete-check-in');
  });

  /* An acknowledged hold leaves this page's lists while it still stands (trainingHolds.ts), and a read can fail. A tag
     that showed the holds it had heard of would clear a held athlete the moment it stopped hearing. */
  it('never shows a hold, known here or not, so none can go missing from it; the note says where holds are', async () => {
    const box = await open('new');
    fireEvent.click(row('a0'));
    await settle();
    expect(screen.getByRole('button', { name: 'Dee Dunn, Here' })).toBeInTheDocument();
    expect(box.querySelectorAll('.tag .badge')).toHaveLength(0);
    expect(within(box.querySelector('.room') as HTMLElement).getByText(/Holds and restrictions are not on this board yet/)).toBeInTheDocument();
  });
});

describe('the drawers', () => {
  it('needs you is no drawer: every list in it is on the home and on every tab; the rest are closed drawers', async () => {
    const box = await open('new');
    const lists = ['Athlete Pain Reports', 'Safety Escalations', 'Family Barrier Reports'];
    for (const tab of ['Dashboard', ...TABS]) {
      fireEvent.click(tabNamed(box, tab));
      await settle();
      // Right under the tab row, which a press brings to the top.
      const needs = screen.getByRole('region', { name: 'Needs you' });
      expect(box.querySelector('.row')?.nextElementSibling).toBe(needs);
      expect(needs.closest('details')).toBeNull();
      for (const list of lists) expect(within(needs).getByRole('heading', { name: list })).toBeVisible();
      // One press from the home and from every tab, not two: the drawer of every page is shut.
      expect(within(within(needs).getByRole('navigation', { name: 'Safety pages' })).getAllByRole('link').map((one) => [one.textContent, one.getAttribute('href')])).toEqual([
        ['Clearance Board', '/coach/sports-medicine'], ['Athlete Safety', '/coach/athlete-safety'], ['Sparring and Limits', '/coach/sparring-exposure'],
      ]);
    }
    fireEvent.click(tabNamed(box, 'Dashboard'));
    expect([...box.querySelectorAll('details.fold')].map((one) => [one.querySelector('b')?.textContent, (one as HTMLDetailsElement).open])).toEqual([
      ['Athletes', false], ["Today's session", false], ['Readiness, reviews and tasks', false], ['Every page, by job', false],
    ]);
  });

  it('needs you now stands over the lists it pages through', async () => {
    await open('new');
    const strip = screen.getByRole('region', { name: /^Needs you now/ });
    for (const list of ['Athlete Pain Reports', 'Safety Escalations', 'Family Barrier Reports']) {
      expect(strip.compareDocumentPosition(screen.getByRole('heading', { name: list })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('a link to a list goes to a list that is on the page, and opens the drawer it is in', async () => {
    const box = await open('new');
    expect(box.querySelector('.front')).toHaveTextContent('4 waiting on you. A safety report is among them.');
    for (const link of box.querySelectorAll('a[href^="#"]')) {
      const there = document.getElementById((link.getAttribute('href') ?? '').slice(1));
      expect(there).not.toBeNull();
      fireEvent.click(link);
      expect(there?.closest('details:not([open])') ?? null).toBeNull();
    }
  });

  it('the athletes drawer stands open while the coach has somebody picked, back from another tab too', async () => {
    const box = await open('new');
    fireEvent.click(row('a1'));
    fireEvent.click(tabNamed(box, 'Goals'));
    await settle();
    fireEvent.click(tabNamed(box, 'Dashboard'));
    await settle();
    expect(drawer('Athletes').open).toBe(true);
  });

  it('a review queue that was not read says so on the front of its drawer', async () => {
    await open('new', { over: { 'shadow/review-projection': undefined } });
    expect(drawer('Readiness, reviews and tasks').querySelector('summary')).toHaveTextContent('The review queue could not be read');
  });

  it('reviews still open are counted on the front of their drawer', async () => {
    await open('new');
    expect(drawer('Readiness, reviews and tasks').querySelector('small')).toHaveTextContent(/^Open reviews: 1$/);
    // The server holds more than it sent.
    await open('new', { over: { 'shadow/review-projection': { ...(ANSWERS['shadow/review-projection'] as object), total: 4 } } });
    expect(drawer('Readiness, reviews and tasks').querySelector('small')).toHaveTextContent(/^Open reviews: 1\+$/);
  });

  it('readiness that was not read says so there too', async () => {
    await open('new', { over: { 'coach/readiness-board': undefined } });
    expect(drawer('Readiness, reviews and tasks').querySelector('small')).toHaveTextContent(/^Not read: readiness\. Open reviews: 1$/);
  });

  it('a list that failed is named over the lists', async () => {
    await open('new', { over: { 'coach/pain-reports': undefined } });
    expect(screen.getByRole('region', { name: 'Needs you' }).querySelector('.front')).toHaveTextContent('Not checked: Pain reports.');
  });
});

describe('the tab row', () => {
  it('keeps the pressed tab in the page, under the hand, and reads what the old look reads', async () => {
    const reads: Record<Look, string[]> = { old: [], new: [] };
    for (const look of ['old', 'new'] as const) {
      const box = await open(look);
      const pressed = tabNamed(box, 'Goals');
      pressed.focus();
      fireEvent.click(pressed);
      await settle();
      expect(pressed).toHaveFocus();
      expect(pressed).toHaveAttribute('aria-current', 'page');
      if (look === 'new') expect((Element.prototype.scrollIntoView as jest.Mock).mock.contexts).toEqual([box.querySelector('.row')]);
      fireEvent.click(tabNamed(box, 'Dashboard'));
      await settle();
      expect(isNew(box)).toBe(look === 'new');
      reads[look] = [...asked].sort();
    }
    expect(reads.new.filter((one) => one !== TAPE)).toEqual(reads.old);
  });
});
