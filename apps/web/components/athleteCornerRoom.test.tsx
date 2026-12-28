/**
 * @jest-environment jsdom
 */

// MY CORNER IN BOTH LOOKS (issue #3131, lane D). The new corner is a drawing: whatever the old one says or offers from
// the same props the new one must too, in every state, in the same order. Then the page itself, which chooses.

import '@testing-library/jest-dom';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import AthleteCorner, { type AthleteCornerProps } from './AthleteCorner';
import AthleteCornerRoom, { type CornerSteps } from './AthleteCornerRoom';
import AthleteWorkspace from './AthleteWorkspace';
import { setGymTabletMark } from '@/src/lib/gymTabletMark';
import { LOOK_FOR_EVERYBODY, LOOK_KEY } from './look/looks';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

const UNKNOWN: CornerSteps = { here: 'unknown', feel: 'unknown', train: 'unknown', done: 'unknown' };
const PAGE = { group: 'Today', tab: 'Dashboard', lead: 'Lead.', name: 'Ivy', clock: '5:18 PM', next: 'Nothing booked.', steps: UNKNOWN };
const HANDLERS = ['onCheckIn', 'onRetrySession', 'onOpenFloor', 'onOpenGoals', 'onReportPain', 'onAskShadow'] as const;

function props(over: Partial<AthleteCornerProps> = {}): AthleteCornerProps {
  return {
    sessionState: 'loaded', identityState: 'resolved', checkedInAt: null, checkingIn: false,
    coachWork: { status: 'read', count: 2 }, goals: { status: 'read', count: 1 },
    onCheckIn: jest.fn(), onRetrySession: jest.fn(), onOpenFloor: jest.fn(), onOpenGoals: jest.fn(), onReportPain: jest.fn(), onAskShadow: jest.fn(),
    afterPain: <p>HOLD NOTICE</p>, beforeTraining: <p>ARRIVAL CARDS</p>, endTraining: <p>END TRAINING</p>, afterEnd: <p>AFTER SPARRING</p>,
    ...over,
  };
}

const STATES: ReadonlyArray<[string, Partial<AthleteCornerProps>]> = [
  ['not started', {}],
  ['starting', { checkingIn: true }],
  ['a start that failed', { checkInFailed: true }],
  ['training', { checkedInAt: '5:30 PM' }],
  ['training, closed by the app', { checkedInAt: '5:30 PM', closedByApp: true }],
  ['ended today', { checkedOutToday: true }],
  ['the session read in flight', { sessionState: 'loading' }],
  ['the session read failed', { sessionState: 'unavailable' }],
  ['the session read failed after a failed start', { sessionState: 'unavailable', checkInFailed: true }],
  ['the sign-in in flight', { identityState: 'loading' }],
  ['no athlete sign-in', { identityState: 'unavailable' }],
  ['no athlete sign-in and no session read', { identityState: 'unavailable', sessionState: 'unavailable' }],
  ['counts in flight', { coachWork: { status: 'loading' }, goals: { status: 'loading' } }],
  ['counts that failed', { coachWork: { status: 'unavailable' }, goals: { status: 'unavailable' } }],
  ['nothing assigned, no goals', { coachWork: { status: 'read', count: 0 }, goals: { status: 'read', count: 0 } }],
  ['a marked gym tablet', { tabletArrival: true }],
  ['no hold, no cards', { afterPain: undefined, beforeTraining: undefined, endTraining: undefined, afterEnd: undefined }],
];

/** Every line of text and every control, whatever it is drawn on; and what is an alert. */
function says(box: HTMLElement) {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const words = new Set<string>();
  while (walker.nextNode()) { const text = walker.currentNode.textContent?.trim(); if (text) words.add(text); }
  return {
    words,
    controls: [...box.querySelectorAll('button, a')].map((one) => one as HTMLElement),
    alerts: [...box.querySelectorAll('[role=alert]')].map((one) => one.textContent),
    order: ['HOLD NOTICE', 'ARRIVAL CARDS', 'END TRAINING', 'AFTER SPARRING', 'Report pain or soreness', 'Ask SHADOW'].filter((one) => words.has(one)).sort((a, b) => (box.textContent ?? '').indexOf(a) - (box.textContent ?? '').indexOf(b)),
  };
}

describe.each(STATES)('the corner, both looks: %s', (_state, over) => {
  afterEach(cleanup);

  it('says and offers the same, in the same order, and each control does the same', () => {
    const [was, is] = [props(over), props(over)];
    const old = says(render(<AthleteCorner {...was} />).container);
    const now = says(render(<AthleteCornerRoom {...is} {...PAGE} />).container);
    expect([...old.words].filter((one) => !now.words.has(one))).toEqual([]);
    expect(now.alerts).toEqual(old.alerts);
    expect(now.order).toEqual(old.order);
    expect(now.controls).toHaveLength(old.controls.length);
    old.controls.forEach((one, i) => {
      expect(now.controls[i].textContent).toContain(one.textContent);
      expect(now.controls[i]).toHaveAccessibleName(one.textContent ?? '');
      expect(now.controls[i].getAttribute('href')).toBe(one.getAttribute('href'));
      expect((now.controls[i] as HTMLButtonElement).disabled).toBe((one as HTMLButtonElement).disabled);
    });
    // After each press, not at the end: two doors swapped would add up the same.
    const pressed = (from: AthleteCornerProps) => HANDLERS.map((handler) => (from[handler] as jest.Mock).mock.calls.length);
    old.controls.forEach((one, i) => {
      if (one.tagName !== 'BUTTON') return;
      fireEvent.click(one);
      fireEvent.click(now.controls[i]);
      expect(pressed(is)).toEqual(pressed(was));
    });
  });
});

describe('what the new corner adds', () => {
  afterEach(cleanup);
  const step = (name: string) => within(screen.getByRole('list', { name: 'Arrival steps' })).getByText(name).closest('li') as HTMLElement;

  it('says each step in words, and never "Not yet" for one it does not know', () => {
    render(<AthleteCornerRoom {...props()} {...PAGE} steps={{ here: 'done', feel: 'open', train: 'unknown', done: 'open' }} />);
    expect(step('Here')).toHaveTextContent('Yes');
    expect(step('Feel')).toHaveTextContent('Not yet');
    expect(step('Train')).toHaveTextContent('Not known');
    expect(step('Train')).not.toHaveTextContent('Not yet');
  });

  it('hands back the line about training, which the page brings into view when training ends', () => {
    const line = { current: null as HTMLParagraphElement | null };
    render(<AthleteCornerRoom {...props({ checkedOutToday: true, checkInLineRef: line })} {...PAGE} />);
    expect(line.current).toHaveTextContent('Training ended today.');
  });

  it('draws no empty tape or slate line for what it was not given', () => {
    const { container } = render(<AthleteCornerRoom {...props()} {...PAGE} name={null} clock={null} next={null} lead={null} />);
    expect(container.querySelectorAll('.who, .when, .next, .lead')).toHaveLength(0);
  });
});

describe('the page chooses', () => {
  const NOW = Date.parse('2027-01-04T22:18:00Z');
  let calls: string[] = [];
  let answers: Record<string, unknown> = {};
  const CLASS = { class_id: 'c1', title: 'Week 4 Monday', start_at: '2027-01-04T22:30:00Z', end_at: '2027-01-04T23:15:00Z', status: 'open', capacity: 16, registered_count: 4 };
  const ANSWERS = {
    'auth/session': { authenticated: true, athlete_id: 'ath_test' },
    'sessions/list': { items: [] },
    'athlete/check-in': { today: null, recent: [] },
    scheduler: { ok: true, classes: [CLASS], registrations: [{ registration_id: 'r1', class_id: 'c1', athlete_id: 'ath_test', status: 'registered' }], attendance: [] },
    'training-holds': { ok: true, hold: null },
  };
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    window.localStorage.clear();
    window.history.replaceState(null, '', '/athlete/dashboard');
    Element.prototype.scrollIntoView = jest.fn();
  });
  afterEach(() => { cleanup(); jest.useRealTimers(); });

  async function open(look: 'old' | 'try' | null, over: Record<string, unknown> = {}) {
    cleanup();
    if (look) window.localStorage.setItem(LOOK_KEY, look); else window.localStorage.removeItem(LOOK_KEY);
    calls = [];
    answers = { ...ANSWERS, ...over };
    global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
      const path = String(url).replace(/^.*\/api\/pilot\//, '').split('?')[0];
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      const body = path in answers ? answers[path] : {};
      return { ok: body !== null, status: body === null ? 500 : 200, json: async () => body ?? { error: 'x' } } as unknown as Response;
    }) as unknown as typeof fetch;
    let box!: HTMLElement;
    await act(async () => { box = render(<AthleteWorkspace />).container; });
    await act(async () => { await jest.advanceTimersByTimeAsync(50); });
    return box;
  }
  const isNew = (box: HTMLElement) => box.querySelector('.pad') !== null;
  const steps = () => [...screen.getByRole('list', { name: 'Arrival steps' }).querySelectorAll('li')].map((one) => one.getAttribute('data-mark'));

  it('everybody has the look that is switched on, and a device that asks for the other has that', async () => {
    expect(isNew(await open(null))).toBe((LOOK_FOR_EVERYBODY.athleteCorner as string) === 'new');
    expect(isNew(await open('old'))).toBe(false);
    expect(isNew(await open('try'))).toBe(true);
  });

  it('asks the server the same things in both looks', async () => {
    await open('old');
    const old = [...calls].sort();
    await open('try');
    expect([...calls].sort()).toEqual(old);
  });

  it('opens in the arrival order, with one list of steps and the next class', async () => {
    const box = await open('try');
    const order = ['pain', 'arrival-steps', 'arrival', 'check-in'].map((name) => box.querySelector(`[data-section="${name}"]`) as HTMLElement);
    order.slice(1).forEach((one, i) => expect(order[i].compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
    expect(screen.getAllByRole('list', { name: 'Arrival steps' })).toHaveLength(1);
    expect(box.querySelector('.next')).toHaveTextContent('Week 4 Monday');
    expect(box.querySelector('.when')).toHaveTextContent('5:18 PM');
    expect(steps()).toEqual(['open', 'open', 'open', 'open']);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('a read that failed is not known, not "not yet"', async () => {
    await open('try', { scheduler: null, 'sessions/list': null, 'athlete/check-in': null });
    expect(steps()).toEqual(['unknown', 'unknown', 'unknown', 'unknown']);
  });

  it('marks what is on record', async () => {
    await open('try', {
      scheduler: { ...ANSWERS.scheduler, attendance: [{ class_id: 'c1', athlete_id: 'ath_test', status: 'present' }] },
      'athlete/check-in': { today: { check_in_id: 'k1', checked_in_on: '2027-01-04', energy: 3, soreness: null, focus: null, sleep_hours: null, hydration: null, motivation: null, mental_clarity: null, stress: null, nutrition_compliance: null, mood: null, note: '' }, recent: [] },
    });
    expect(steps()).toEqual(['done', 'done', 'open', 'open']);
  });

  it.each([
    ['no class today', { ...ANSWERS.scheduler, classes: [], registrations: [] }],
    ['a cancelled class', { ...ANSWERS.scheduler, classes: [{ ...CLASS, status: 'cancelled' }] }],
    ['marked excused', { ...ANSWERS.scheduler, attendance: [{ class_id: 'c1', athlete_id: 'ath_test', status: 'excused' }] }],
  ])('%s: "Here" is plain, not "Not yet"', async (_what, scheduler) => {
    await open('try', { scheduler });
    expect(steps()[0]).toBe('none');
    expect(screen.getByRole('list', { name: 'Arrival steps' }).firstElementChild).not.toHaveTextContent(/yet|known|yes/i);
  });

  const SESSION = { session_id: 's1', athlete_id: 'ath_test', date: '2027-01-04', created_at: '2027-01-04T21:00:00Z', updated_at: '2027-01-04T21:00:00Z', completed_flag: false, notes: '' };
  it.each([
    ['open', {}, ['done', 'open']],
    ['ended', { completed_flag: true, checked_out_at: '2027-01-04T22:00:00Z' }, ['done', 'done']],
  ])('training %s today', async (_what, over, marks) => {
    await open('try', { 'sessions/list': { items: [{ ...SESSION, ...over }] } });
    expect(steps().slice(2)).toEqual(marks);
  });

  it('a session the app closes under an open page is done, as its line says', async () => {
    const box = await open('try', { 'sessions/list': { items: [SESSION] } });
    expect(steps().slice(2)).toEqual(['done', 'open']);
    answers['sessions/list'] = { items: [{ ...SESSION, completed_flag: true, close_method: 'auto_inactivity', checked_out_at: '2027-01-04T22:18:30Z', updated_at: '2027-01-04T22:18:30Z' }] };
    await act(async () => { await jest.advanceTimersByTimeAsync(120_000); window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); await jest.advanceTimersByTimeAsync(100); });
    expect(box.querySelector('[data-section="check-in"]')).toHaveTextContent('closed by the app');
    expect(steps().slice(2)).toEqual(['done', 'done']);
  });

  it('a change of tab asks what it asks in the old look', async () => {
    const asked: string[][] = [];
    // The first page of a run also fills caches that outlive it, so it is drawn once and not counted.
    for (const look of ['old', 'old', 'try'] as const) {
      await open(look);
      calls = [];
      for (const name of ['Dashboard', 'How I feel today', 'Dashboard']) {
        await act(async () => { fireEvent.click(screen.getByRole('button', { name })); await jest.advanceTimersByTimeAsync(50); });
      }
      asked.push([...calls].sort());
    }
    expect(asked[2]).toEqual(asked[1]);
  });

  it('a hold stands straight after Report pain, once, and Report pain still lands on the picker', async () => {
    const box = await open('try', { 'training-holds': { ok: true, hold: { scope: 'all_training', athlete_explanation: 'Rest this week.', placed_by_name: 'Coach J.', lift_condition_text: null } } });
    const hold = screen.getAllByText(/Rest this week\./);
    expect(hold).toHaveLength(1);
    expect(box.querySelector('[data-section="pain"]')?.nextElementSibling).toContainElement(hold[0]);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Report pain or soreness' })); });
    expect(document.activeElement?.id).toBe('pain-location-select');
    expect(isNew(box)).toBe(true);
  });

  it('a tab without the corner keeps the page heading', async () => {
    const box = await open('try');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open goals' })); });
    expect(isNew(box)).toBe(false);
    expect(screen.getByRole('heading', { level: 1, name: 'Progress' })).toBeInTheDocument();
  });

  it('a marked gym tablet: the steps, no menus, no next class, and the way out', async () => {
    setGymTabletMark(true);
    const box = await open('try');
    expect(box.querySelector('[data-section="tablet-done"]')).not.toBeNull();
    expect(box.querySelector('.patches, .next, .who')).toBeNull();
    expect(steps()).toHaveLength(4);
  });
});
