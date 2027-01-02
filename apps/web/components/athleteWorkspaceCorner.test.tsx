/**
 * @jest-environment jsdom
 */

/**
 * My Corner mounted in the athlete workspace, fed by the workspace's own reads.
 * athleteCorner.test.tsx pins the corner alone; this pins the wiring:
 *  - the corner's Start training is the one Start training (lane AS-8,
 *    ATH-24, Overwatch Q3 A on #2020); the Session Log keeps its note box;
 *  - the workspace opens on How I feel today with the corner on it (Q1 A), and
 *    Report pain from there opens the Dashboard at the location picker;
 *  - "checked in" follows the session read, and a read in flight or a failed
 *    read is said as that;
 *  - Report pain takes the athlete to the existing Pain/Soreness Report's
 *    location picker, and that report is still the one that files the pain.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: function MockLink({ href, children, ...rest }: { href: string; children: React.ReactNode }) {
    return React.createElement('a', { href, ...rest }, children);
  },
}));

import AthleteWorkspace from './AthleteWorkspace';
import { PAIN_REPORT_HREF, PAIN_REPORT_MARK } from '@/src/shared/painReportLink';
import { setGymTabletMark } from '@/src/lib/gymTabletMark';
import { answerShortQuestion, openMoreDetail, showShortQuestion, showSleep, typeSleep } from '@/src/testing/checkInSteps';

type FetchCall = { url: string; method: string; body: Record<string, unknown> };

const fetchCalls: FetchCall[] = [];
let storedSessions: Array<Record<string, unknown>> = [];
let sessionListMode: 'answer' | 'fail' | 'pending' = 'answer';
let checkInPostFails = false;
let activeHold: Record<string, unknown> | null = null;
let restriction: Record<string, unknown> | null = null;

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, json: async () => body } as unknown as Response;
}

function parseBody(init?: RequestInit): Record<string, unknown> {
  if (typeof init?.body !== 'string') return {};
  try {
    return JSON.parse(init.body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

beforeEach(() => {
  fetchCalls.length = 0;
  storedSessions = [];
  sessionListMode = 'answer';
  checkInPostFails = false;
  activeHold = null;
  restriction = null;
  Element.prototype.scrollIntoView = jest.fn();
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    fetchCalls.push({ url, method, body: parseBody(init) });
    if (url.includes('/api/pilot/auth/session')) return jsonResponse({ authenticated: true, athlete_id: 'ath_test' });
    if (url.includes('/api/pilot/sessions/list')) {
      if (sessionListMode === 'fail') throw new Error('sessions offline');
      if (sessionListMode === 'pending') return new Promise<Response>(() => {});
      return jsonResponse({ items: storedSessions });
    }
    if (url.endsWith('/api/pilot/sessions') && method === 'POST') {
      return checkInPostFails ? jsonResponse({ error: 'Internal server error' }, false) : jsonResponse({ ok: true });
    }
    if (url.includes('/api/pilot/training-holds')) return jsonResponse({ ok: true, hold: activeHold });
    if (url.includes('/api/pilot/athlete/medical-restriction')) return jsonResponse({ ok: true, medical_restriction: restriction });
    if (url.includes('/api/pilot/athlete/check-in')) return jsonResponse({ today: null, recent: [] });
    if (url.includes('/api/pilot/progression/assignments')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/goals/list')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/goals/active-count')) return jsonResponse({ smart_active: 0, own_words_active: 0, own_words_total: 0 });
    if (url.includes('/api/pilot/announcements/get')) return jsonResponse({ ok: true, announcements: [] });
    if (url.includes('/api/pilot/drill-library')) return jsonResponse({ drills: [] });
    if (url.includes('/api/pilot/shadow/observation-projection')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/training-attempts')) return jsonResponse({ items: [] });
    return jsonResponse({});
  }) as unknown as typeof fetch;
});

async function renderWorkspace() {
  render(<AthleteWorkspace />);
  await act(async () => {
    await Promise.resolve();
  });
}

const corner = () => within(screen.getByRole('region', { name: 'My Corner' }));

function checkInPosts(): FetchCall[] {
  return fetchCalls.filter((call) => call.method === 'POST' && call.url.endsWith('/api/pilot/sessions'));
}

/** The request body without the fields that are minted per click. */
function stable(body: Record<string, unknown>): Record<string, unknown> {
  const { session_id: _id, created_at: _created, updated_at: _updated, ...rest } = body;
  void _id; void _created; void _updated;
  return rest;
}

test('the corner\'s Start training is the one Start training, and sends the session request', async () => {
  await renderWorkspace();
  // The opening tab, How I feel today, carries the corner (Q1 A).
  fireEvent.click(await corner().findByRole('button', { name: 'Start training' }));
  await waitFor(() => expect(checkInPosts()).toHaveLength(1));
  const fromCorner = checkInPosts()[0].body;
  expect(fromCorner.athlete_id).toBe('ath_test');
  expect(Object.keys(fromCorner).sort()).toEqual(
    ['athlete_id', 'completed_flag', 'created_at', 'date', 'notes', 'rpe', 'rpe_method', 'session_id', 'updated_at'],
  );
  expect(stable(fromCorner)).toEqual(expect.objectContaining({ athlete_id: 'ath_test', completed_flag: false }));
});

test('on the Dashboard the Session Log keeps its note box and offers no second Start training (ATH-24)', async () => {
  await renderWorkspace();
  fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
  const log = within(await screen.findByRole('region', { name: 'Session log' }));
  expect(await log.findByLabelText('Anything your coach should know before you start?')).toBeTruthy();
  expect(log.queryByRole('button', { name: 'Start training' })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Start training' })).toHaveLength(1);
  expect(corner().getByRole('button', { name: 'Start training' })).toBeTruthy();
});

test('with a session open today, the corner says checked in and offers no second check-in', async () => {
  const now = new Date().toISOString();
  storedSessions = [{
    session_id: 'session_1', athlete_id: 'ath_test', date: now.slice(0, 10), rpe: null,
    notes: '', completed_flag: false, created_at: now, updated_at: now,
  }];
  await renderWorkspace();
  expect(await corner().findByText(/^Training started /)).toBeTruthy();
  expect(corner().queryByRole('button', { name: 'Start training' })).toBeNull();
});

test('while the session read is in flight, the corner says it is checking -- not "not checked in"', async () => {
  sessionListMode = 'pending';
  await renderWorkspace();
  expect(await corner().findByText('Checking whether your training has started...')).toBeTruthy();
  expect(corner().queryByText('Training has not started today.')).toBeNull();
  expect(corner().queryByRole('button', { name: 'Start training' })).toBeNull();
});

test('a failed session read is said as a failure, and Try again asks the same read again', async () => {
  sessionListMode = 'fail';
  await renderWorkspace();
  expect(await corner().findByText(/Could not tell whether your training has started/)).toBeTruthy();
  expect(corner().queryByText('Training has not started today.')).toBeNull();
  expect(corner().queryByRole('button', { name: 'Start training' })).toBeNull();

  const before = fetchCalls.filter((call) => call.url.includes('/api/pilot/sessions/list')).length;
  sessionListMode = 'answer';
  await act(async () => {
    fireEvent.click(corner().getByRole('button', { name: 'Try again' }));
  });
  const after = fetchCalls.filter((call) => call.url.includes('/api/pilot/sessions/list')).length;
  expect(after).toBe(before + 1);
  expect(await corner().findByText('Training has not started today.')).toBeTruthy();
});

test('Report pain takes the athlete to the existing report\'s location picker, which still files the pain', async () => {
  sessionListMode = 'pending';
  await renderWorkspace();
  fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
  await act(async () => {
    await Promise.resolve();
  });
  const before = fetchCalls.length;

  fireEvent.click(corner().getByRole('button', { name: 'Report pain or soreness' }));

  const picker = document.getElementById('pain-location-select');
  expect(picker).not.toBeNull();
  expect(document.activeElement).toBe(picker);
  expect(document.getElementById('athlete-pain-report')?.contains(picker)).toBe(true);
  // Getting there sent nothing.
  expect(fetchCalls.length).toBe(before);

  // The existing report, unchanged: pick a place, then its own Report Pain.
  fireEvent.change(picker as HTMLSelectElement, { target: { value: 'Shoulders' } });
  fireEvent.click(screen.getByRole('button', { name: 'Report Pain' }));
  expect(await screen.findByRole('heading', { name: 'Soreness Details: Shoulders' })).toBeTruthy();
});

test('Report pain from the opening tab opens the Dashboard at the location picker and writes nothing', async () => {
  sessionListMode = 'pending';
  await renderWorkspace();
  // The workspace opens on How I feel today; the pain card is on the Dashboard.
  expect(screen.getByRole('button', { name: 'How I feel today' }).getAttribute('aria-current')).toBe('page');
  expect(document.getElementById('pain-location-select')).toBeNull();
  const writesBefore = fetchCalls.filter((call) => call.method !== 'GET').length;

  fireEvent.click(corner().getByRole('button', { name: 'Report pain or soreness' }));

  await waitFor(() => expect(document.activeElement?.id).toBe('pain-location-select'));
  expect(screen.getByRole('button', { name: 'Dashboard' }).getAttribute('aria-current')).toBe('page');
  expect(document.getElementById('athlete-pain-report')?.contains(document.activeElement)).toBe(true);
  // Getting there wrote nothing (the Dashboard's own reads may run).
  expect(fetchCalls.filter((call) => call.method !== 'GET').length).toBe(writesBefore);
});

test('the old Today section no longer repeats the corner\'s controls below it', async () => {
  await renderWorkspace();
  fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
  // One Start training, the corner's (ATH-24); the old Today section adds none.
  expect(screen.getAllByRole('button', { name: 'Start training' })).toHaveLength(1);
  expect(corner().getAllByRole('button', { name: 'Start training' })).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: 'Open the floor' })).toHaveLength(1);
});

test('after today\'s session was checked out, the corner says so instead of "not checked in"', async () => {
  const now = new Date().toISOString();
  storedSessions = [{
    session_id: 'session_done', athlete_id: 'ath_test', date: now.slice(0, 10), rpe: '6', rpe_method: 'SESSION_RPE',
    notes: '', completed_flag: true, created_at: now, updated_at: now,
  }];
  await renderWorkspace();
  expect(await corner().findByText(/^Training ended today\./)).toBeTruthy();
  expect(corner().queryByText('Training has not started today.')).toBeNull();
});

test('a check-in that fails says so in the corner', async () => {
  checkInPostFails = true;
  await renderWorkspace();
  fireEvent.click(await corner().findByRole('button', { name: 'Start training' }));
  expect(await corner().findByText(/Training did not start/)).toBeTruthy();
});

test('with a training hold, the hold notice comes right after Report pain, inside the corner', async () => {
  activeHold = {
    scope: 'all_training',
    athlete_explanation: 'Rest the shoulder this week.',
    placed_by_name: 'Coach J.',
    lift_condition_text: null,
  };
  await renderWorkspace();
  const headline = await corner().findByText('Training is paused for you right now');
  const pain = corner().getByRole('button', { name: 'Report pain or soreness' });
  // Document order: the pain button comes first.
  expect(pain.compareDocumentPosition(headline) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  // And it is shown once, not again above the corner.
  expect(screen.getAllByText('Training is paused for you right now')).toHaveLength(1);
});

/* Lane AS-8 review (AS8-1). Report pain sits right above the How I feel today
   form and opens the Dashboard, which unmounts the form. The athlete's unsaved
   answers are held by the workspace and come back with the form. */
test('unsaved How I feel today answers survive Report pain and the way back, and nothing is written', async () => {
  await renderWorkspace();
  const sore4 = /^How sore are you\? 4:/;
  await waitFor(() => expect(document.querySelector('[data-check-in-step="1"]')).not.toBeNull());
  answerShortQuestion('How sore are you?', 4);
  typeSleep('7.5');
  openMoreDetail();

  fireEvent.click(corner().getByRole('button', { name: 'Report pain or soreness' }));
  expect(screen.getByRole('button', { name: 'Dashboard' }).getAttribute('aria-current')).toBe('page');
  expect(screen.queryByRole('button', { name: sore4 })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'How I feel today' }));
  // Back on the answers, with the detail open as it was left (ARRIVAL-1 PR a).
  await screen.findByLabelText('Body mass (optional)');
  expect(showSleep().value).toBe('7.5');
  showShortQuestion('How sore are you?');
  expect(screen.getByRole('button', { name: sore4 }).getAttribute('aria-pressed')).toBe('true');
  // Kept, not sent: no check-in, pain report or session write.
  const writes = ['/api/pilot/athlete/check-in', '/api/pilot/shadow/formulas/observations', '/api/pilot/sessions'];
  expect(fetchCalls.filter((call) => call.method !== 'GET' && writes.some((path) => call.url.includes(path)))).toHaveLength(0);
});

test('Report pain from How I feel today honours reduced motion after the tab change (ATH-23)', async () => {
  const originalMatch = window.matchMedia;
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduce'), media: query })) as unknown as typeof window.matchMedia;
  try {
    await renderWorkspace();
    fireEvent.click(corner().getByRole('button', { name: 'Report pain or soreness' }));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'center' });
    expect(document.activeElement?.id).toBe('pain-location-select');
  } finally {
    window.matchMedia = originalMatch;
  }
});

/* "Tell my coach" on the SHADOW page (8305327945, 8305580218): its link ends
   where Report pain or soreness does, once. */
describe('the link from SHADOW to the pain report', () => {
  const HOLD = { scope: 'all_training', athlete_explanation: 'Rest the shoulder this week.', placed_by_name: 'Coach J.', lift_condition_text: null };
  const RESTRICTION = { on_file: true, minimum_end_date: '2030-01-31', release_needed: true };
  const arrive = async () => {
    window.history.replaceState(null, '', PAIN_REPORT_HREF);
    await renderWorkspace();
  };
  const WRITES = ['/api/pilot/athlete/check-in', '/api/pilot/shadow/formulas/observations', '/api/pilot/shadow/chat'];
  const writes = () => fetchCalls.filter((call) => call.method !== 'GET' && (call.url.endsWith('/api/pilot/sessions') || WRITES.some((path) => call.url.includes(path))));
  afterEach(() => { act(() => { setGymTabletMark(false); }); });

  test.each([
    ['as it is', () => {}, null],
    ['with a training hold', () => { activeHold = HOLD; }, 'Training is paused for you right now'],
    ['with a medical restriction', () => { restriction = RESTRICTION; }, 'USA Boxing medical restriction on file'],
    ['on a gym tablet', () => { setGymTabletMark(true); }, 'Not you?'],
  ] as [string, () => void, string | null][])('%s: opens the Dashboard with the cursor in Body location, writes nothing, and the report opens', async (_how, prepare, says) => {
    prepare();
    await arrive();
    expect(document.activeElement).toBe(screen.getByLabelText('Body location'));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
    expect(screen.getByRole('button', { name: 'Dashboard' }).getAttribute('aria-current')).toBe('page');
    if (says) expect(await screen.findByText(says)).toBeTruthy();
    expect(writes()).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('Body location'), { target: { value: 'Knees' } });
    fireEvent.click(screen.getByRole('button', { name: 'Report Pain' }));
    expect(screen.getByRole('heading', { name: 'Soreness Details: Knees' })).toBeTruthy();
    expect(writes()).toHaveLength(0);
  });

  test('the mark is out of the address as soon as it is used, so nobody lands there a second time', async () => {
    const entries = window.history.length;
    window.history.replaceState(null, '', `${PAIN_REPORT_HREF}&kept=1#place`);
    const view = render(<AthleteWorkspace />);
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe('/athlete/dashboard?tab=my-dashboard&kept=1#place');
    expect(window.history).toHaveLength(entries);
    expect(document.activeElement?.id).toBe('pain-location-select');
    // A refresh, or Back to this address.
    view.unmount();
    await renderWorkspace();
    expect(screen.getByLabelText('Body location')).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  /* Seen in a browser: the cards read after the landing pushed the report two screens down. */
  describe('while the page above the report is still being read', () => {
    let grow: () => void;
    let watching: boolean;
    const real = window.ResizeObserver;
    beforeEach(() => {
      watching = false;
      window.ResizeObserver = class {
        constructor(tell: () => void) { grow = () => { if (watching) tell(); }; }
        observe(what: Element) { watching = what === document.body; }
        unobserve() {}
        disconnect() { watching = false; }
      } as unknown as typeof ResizeObserver;
    });
    afterEach(() => { window.ResizeObserver = real; });
    const scrolls = () => (Element.prototype.scrollIntoView as jest.Mock).mock.calls.length;

    test('the report is held in view', async () => {
      await arrive();
      const before = scrolls();
      grow();
      grow();
      expect(scrolls()).toBe(before + 2);
      expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'instant', block: 'center' });
      expect((Element.prototype.scrollIntoView as jest.Mock).mock.contexts.at(-1)).toBe(screen.getByLabelText('Body location'));
    });

    test.each(['pointerdown', 'touchstart', 'wheel', 'keydown'])('until the athlete touches anything (%s)', async (touch) => {
      await arrive();
      const before = scrolls();
      fireEvent(document.body, new Event(touch, { bubbles: true }));
      grow();
      expect(scrolls()).toBe(before);
    });

    // A screen reader scrolls without any of these.
    test('until ten seconds are over', async () => {
      const timers = jest.spyOn(window, 'setTimeout');
      await arrive();
      const over = timers.mock.calls.filter(([, ms]) => ms === 10_000).map(([run]) => run as () => void);
      timers.mockRestore();
      const before = scrolls();
      over.forEach((run) => run());
      grow();
      expect(scrolls()).toBe(before);
      expect(watching).toBe(false);
    });

    test('until the cursor leaves it', async () => {
      await arrive();
      const before = scrolls();
      (document.activeElement as HTMLElement).blur();
      grow();
      expect(scrolls()).toBe(before);
      expect(watching).toBe(false);
    });
  });

  test('without the mark the Dashboard opens as before', async () => {
    window.history.replaceState(null, '', '/athlete/dashboard?tab=my-dashboard');
    const write = jest.spyOn(window.history, 'replaceState');
    await renderWorkspace();
    expect(document.activeElement).toBe(document.body);
    expect(write).not.toHaveBeenCalled();
    write.mockRestore();
    expect(new URL(PAIN_REPORT_HREF, 'https://gym.test').searchParams.has(PAIN_REPORT_MARK)).toBe(true);
  });
});

/* A child who writes "my knee hurts" must find the knee (8305407714 point 3). */
test.each(['Knees', 'Ankles/Feet', 'Elbows', 'Somewhere else'])('the pain report has "%s", and sends it as picked', async (place) => {
  await renderWorkspace();
  fireEvent.click(corner().getByRole('button', { name: 'Report pain or soreness' }));
  fireEvent.change(screen.getByLabelText('Body location'), { target: { value: place } });
  fireEvent.click(screen.getByRole('button', { name: 'Report Pain' }));
  fireEvent.change(screen.getByLabelText('Pain Type'), { target: { value: 'Sharp' } });
  fireEvent.click(screen.getByRole('button', { name: 'Severity 6' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
  const [sent, ...more] = fetchCalls.filter((call) => call.url.includes('/api/pilot/shadow/formulas/observations'));
  expect(more).toHaveLength(0);
  expect(sent.body).toMatchObject({ kind: 'pain_report', value: 6, dimensions: { location: place, painType: 'Sharp' } });
});

describe('where the hold notice stands (lane AS-8)', () => {
  const HOLD = 'Training is paused for you right now';
  beforeEach(() => {
    activeHold = {
      scope: 'all_training',
      athlete_explanation: 'Rest the shoulder this week.',
      placed_by_name: 'Coach J.',
      lift_condition_text: null,
    };
  });

  test('on the Dashboard it is inside My Corner, after Report pain, once', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    const headline = await corner().findByText(HOLD);
    const pain = corner().getByRole('button', { name: 'Report pain or soreness' });
    expect(pain.compareDocumentPosition(headline) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByText(HOLD)).toHaveLength(1);
  });

  test('on a tab without My Corner it stands above the nav, once', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: 'Progress' }));
    expect(screen.queryByRole('region', { name: 'My Corner' })).toBeNull();
    const headline = await screen.findByText(HOLD);
    const nav = screen.getByRole('button', { name: 'Today' });
    expect(headline.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByText(HOLD)).toHaveLength(1);
  });
});

// useTabParam keeps the open tab in the address (lane AS4-4D4E, AS-4 part 4e),
// and jsdom keeps the address from one test to the next, so each test starts
// from a clean one.
afterEach(() => {
  window.history.replaceState(null, '', '/');
});
