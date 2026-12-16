/**
 * @jest-environment jsdom
 */

// ATHWS-1: the athlete's workspace keeps up with the day.
//   R1 C-F6  upcoming/finished follows the ticking clock, not the read time
//   3B-F2    a session the app closed the same day stops showing as active
//   3B-F4    the check-in form is empty after a save and never sends yesterday's answers
//   3B-F12   text typed after pressing send survives a successful send

import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: function MockLink({ href, children, ...rest }: { href: string; children: React.ReactNode }) {
    return React.createElement('a', { href, ...rest }, children);
  },
}));

import AthleteCheckInPanel, { CHECK_IN_YESTERDAY_LINE } from './AthleteCheckInPanel';
import { openMoreDetail } from '@/src/testing/checkInSteps';
import AthleteWorkspace, { AthleteScheduleView, CLOSED_BY_APP_LINE, scheduleLists } from './AthleteWorkspace';

jest.setTimeout(30000);

// Noon in the gym's day, and the same hour the next day.
const DAY_ONE = new Date('2026-12-10T17:00:00.000Z');
const DAY_TWO = new Date('2026-12-11T17:00:00.000Z');

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: async () => body } as unknown as Response;
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
}

beforeEach(() => jest.useFakeTimers({ now: DAY_ONE }));
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('R1 C-F6: the schedule follows the ticking clock', () => {
  const start = DAY_ONE.getTime() + 20_000;
  const classes = [{
    class_id: 'c1', title: 'Soon Class', start_at: new Date(start).toISOString(),
    end_at: new Date(start + 3_600_000).toISOString(), location: null, capacity: 10, status: 'open', registered_count: 0,
  }];

  test('scheduleLists drops a class once the clock passes its start', () => {
    expect(scheduleLists(classes as never, [], start - 1).available).toHaveLength(1);
    expect(scheduleLists(classes as never, [], start + 1).available).toHaveLength(0);
  });

  test('the Schedule tab moves a class out of Upcoming when it starts, with no re-read', async () => {
    const fetchMock = jest.fn(async () => jsonResponse({ ok: true, classes, registrations: [] }));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<AthleteScheduleView />);
    await flush();
    expect(screen.getByText('Soon Class')).toBeInTheDocument();
    const reads = fetchMock.mock.calls.length;
    await act(async () => { jest.advanceTimersByTime(30_000); });
    expect(screen.queryByText('Soon Class')).toBeNull();
    expect(fetchMock.mock.calls.length).toBe(reads);
  });
});

describe('3B-F4: the check-in form and the gym day', () => {
  function panel(onSaved = jest.fn(), onDraftChange = jest.fn(), readDraft?: () => never) {
    render(
      <AthleteCheckInPanel today={null} recent={[]} loading={false} loadError={null} onSaved={onSaved} onDraftChange={onDraftChange} readDraft={readDraft} />,
    );
    return { onSaved, onDraftChange };
  }
  // Sleep sits behind "+ Add more detail" (ARRIVAL-1 PR a), and a cleared
  // form goes back to its first question: open the detail to read the field.
  const sleep = () => {
    if (!screen.queryByLabelText(/How many hours did you sleep/)) openMoreDetail();
    return screen.getByLabelText(/How many hours did you sleep/) as HTMLInputElement;
  };

  test('a save empties the form', async () => {
    global.fetch = jest.fn(async () => jsonResponse({ item: { check_in_id: 'ci1', checked_in_on: '2026-12-10' } })) as unknown as typeof fetch;
    const { onSaved } = panel();
    fireEvent.change(sleep(), { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: /save how i feel/i }));
    await flush();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(sleep().value).toBe('');
  });

  test('a weight that did not save stays, for the add-weight control', async () => {
    global.fetch = jest.fn(async () => jsonResponse({
      item: { check_in_id: 'ci1', checked_in_on: '2026-12-10' }, body_mass_failed: true,
    })) as unknown as typeof fetch;
    panel();
    openMoreDetail();
    fireEvent.change(screen.getByLabelText(/Body mass|weigh/i, { selector: '#check-in-body-mass' }), { target: { value: '150' } });
    fireEvent.change(sleep(), { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: /save how i feel/i }));
    await flush();
    expect(sleep().value).toBe('');
    expect((document.getElementById('check-in-body-mass') as HTMLInputElement).value).toBe('150');
  });

  test('midnight passing while a save is on the wire does not say the answers were for yesterday', async () => {
    let answer: (() => void) | null = null;
    global.fetch = jest.fn(() => new Promise<Response>((resolve) => {
      answer = () => resolve(jsonResponse({ item: { check_in_id: 'ci1', checked_in_on: '2026-12-10' } }));
    })) as unknown as typeof fetch;
    panel();
    fireEvent.change(sleep(), { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: /save how i feel/i }));
    jest.setSystemTime(DAY_TWO);
    await act(async () => { jest.advanceTimersByTime(30_000); });
    await act(async () => { (answer as (() => void) | null)?.(); });
    await flush();
    expect(screen.queryByText(CHECK_IN_YESTERDAY_LINE)).toBeNull();
  });

  test('typed answers left past the gym midnight are cleared and said to be for yesterday', async () => {
    global.fetch = jest.fn() as unknown as typeof fetch;
    const { onDraftChange } = panel();
    fireEvent.change(sleep(), { target: { value: '8' } });
    jest.setSystemTime(DAY_TWO);
    await act(async () => { jest.advanceTimersByTime(30_000); });
    expect(sleep().value).toBe('');
    expect(screen.getByText(CHECK_IN_YESTERDAY_LINE)).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(onDraftChange).toHaveBeenLastCalledWith(expect.objectContaining({ sleepHours: '', day: '2026-12-11' }));
  });

  test('pressing save after midnight, before any timer has run, sends nothing', async () => {
    global.fetch = jest.fn() as unknown as typeof fetch;
    panel();
    fireEvent.change(sleep(), { target: { value: '8' } });
    jest.setSystemTime(DAY_TWO); // a hidden page's timers were paused
    fireEvent.click(screen.getByRole('button', { name: /save how i feel/i }));
    await flush();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(screen.getByText(CHECK_IN_YESTERDAY_LINE)).toBeInTheDocument();
  });

  test('a stored draft from an earlier day is not put back', () => {
    global.fetch = jest.fn() as unknown as typeof fetch;
    panel(jest.fn(), jest.fn(), () => ({
      answers: {}, sleepHours: '9', bodyMass: '', bodyMassUnit: 'lb', note: '', showExtended: false, day: '2026-12-09',
    }) as never);
    expect(sleep().value).toBe('');
    expect(screen.getByText(CHECK_IN_YESTERDAY_LINE)).toBeInTheDocument();
  });
});

describe('workspace: 3B-F2 and 3B-F12', () => {
  let sessions: unknown[];
  let listHangs: boolean;
  let listCalls: number;
  let chatGate: (() => void) | null;
  let updates: Array<Record<string, unknown>>;

  const openRow = () => ({
    session_id: 's1', athlete_id: 'ath_test', date: '2026-12-10', created_at: '2026-12-10T16:00:00.000Z',
    rpe: null, notes: 'stored note', completed_flag: false,
  });

  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    window.localStorage.clear();
    window.sessionStorage.clear();
    sessions = [openRow()];
    listHangs = false;
    listCalls = 0;
    chatGate = null;
    updates = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/pilot/sessions/update')) {
        updates.push(JSON.parse(String(init?.body ?? '{}')));
        return jsonResponse({ ok: true });
      }
      if (url.includes('/api/pilot/auth/session')) return jsonResponse({ authenticated: true, athlete_id: 'ath_test' });
      if (url.includes('/api/pilot/sessions/list')) {
        listCalls += 1;
        if (listHangs && listCalls > 1) return new Promise<Response>(() => {});
        return jsonResponse({ items: sessions });
      }
      if (url.includes('/api/pilot/athlete/chat')) {
        await new Promise<void>((resolve) => { chatGate = resolve; });
        return jsonResponse({ state: 'ok', conversationId: 'conv1' });
      }
      if (url.includes('/api/pilot/athlete/check-in')) return jsonResponse({ today: null, recent: [] });
      return jsonResponse({ ok: true, items: [] });
    }) as unknown as typeof fetch;
  });

  async function openDashboard() {
    render(<AthleteWorkspace />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    await flush();
  }

  test('a session the app closed meanwhile stops showing as active after the timer', async () => {
    await openDashboard();
    expect(screen.getByRole('button', { name: 'End training' })).toBeInTheDocument();
    sessions = [{ ...openRow(), completed_flag: true }];
    await act(async () => { jest.advanceTimersByTime(60_000); });
    await flush();
    expect(screen.queryByRole('button', { name: 'End training' })).toBeNull();
  });

  test('the quiet re-read shows no "checking" state while it is out', async () => {
    await openDashboard();
    listHangs = true;
    await act(async () => { jest.advanceTimersByTime(60_000); });
    await flush();
    expect(screen.getByRole('button', { name: 'End training' })).toBeInTheDocument();
    expect(screen.queryByText(/Checking whether your training is still going/)).toBeNull();
  });

  test('the quiet re-read does not put a note the athlete emptied back in the box', async () => {
    await openDashboard();
    const box = screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement;
    expect(box.value).toBe('stored note');
    fireEvent.change(box, { target: { value: '' } });
    await act(async () => { jest.advanceTimersByTime(60_000); });
    await flush();
    expect((screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement).value).toBe('');
  });

  // 33D-F1: the app closes a session after 20 minutes with nothing saved, and
  // any read of the list runs that close. The End training form must stay.
  const closedByAppRow = () => ({
    ...openRow(), completed_flag: true, close_method: 'auto_inactivity', checked_out_at: '2026-12-10T16:20:00.000Z',
  });
  const EFFORT = (n: number) => `How hard was the session you just finished? ${n}`;
  async function openEndForm() {
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await screen.findByRole('group', { name: 'How hard was the session you just finished?' });
  }

  test('33D-F1: a session the app closed keeps the End training form and the answers already picked, and the line says so', async () => {
    await openDashboard();
    await openEndForm();
    fireEvent.click(screen.getByRole('button', { name: EFFORT(6) }));
    sessions = [closedByAppRow()];
    await act(async () => { jest.advanceTimersByTime(60_000); });
    await flush();
    expect(screen.getByText(CLOSED_BY_APP_LINE)).toBeInTheDocument();
    expect(screen.queryByText(/Session active since/)).toBeNull();
    expect(screen.getByRole('button', { name: EFFORT(6) })).toHaveAttribute('aria-pressed', 'true');
  });

  test('33D-F1: after the app closed it, answering and pressing End training is sent for that session', async () => {
    await openDashboard();
    sessions = [closedByAppRow()];
    await act(async () => { jest.advanceTimersByTime(60_000); });
    await flush();
    await openEndForm();
    fireEvent.click(screen.getByRole('button', { name: EFFORT(7) }));
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await flush();
    expect(updates).toHaveLength(1);
    expect(updates[0]).toEqual(expect.objectContaining({ session_id: 's1', rpe: 7, completed_flag: true }));
    // Once answered the held session is dropped (the re-read finds it closed).
    expect(screen.queryByText(CLOSED_BY_APP_LINE)).toBeNull();
  });

  test('33D-F1: returning to the page (not the timer) keeps the form too', async () => {
    await openDashboard();
    sessions = [closedByAppRow()];
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(screen.getByText(CLOSED_BY_APP_LINE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End training' })).toBeInTheDocument();
  });

  test('33D-F1: a session checked out another way still goes', async () => {
    await openDashboard();
    sessions = [{ ...closedByAppRow(), close_method: 'athlete_check_out' }];
    await act(async () => { jest.advanceTimersByTime(60_000); });
    await flush();
    expect(screen.queryByRole('button', { name: 'End training' })).toBeNull();
    expect(screen.queryByText(CLOSED_BY_APP_LINE)).toBeNull();
  });

  test('3B-F12: text typed in the message box while it sends survives the send', async () => {
    await openDashboard();
    fireEvent.click(screen.getByRole('button', { name: 'SHADOW' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ask SHADOW' }));
    const box = () => screen.getByLabelText('Your Question') as HTMLTextAreaElement;
    fireEvent.change(box(), { target: { value: 'first question' } });
    fireEvent.submit(box().closest('form') as HTMLFormElement);
    await flush();
    fireEvent.change(box(), { target: { value: 'first question and more' } });
    await act(async () => { chatGate?.(); });
    await flush();
    expect(box().value).toBe('first question and more');
  });

  test('3B-F12: an untouched message box is cleared after a send', async () => {
    await openDashboard();
    fireEvent.click(screen.getByRole('button', { name: 'SHADOW' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ask SHADOW' }));
    const box = () => screen.getByLabelText('Your Question') as HTMLTextAreaElement;
    fireEvent.change(box(), { target: { value: 'first question' } });
    fireEvent.submit(box().closest('form') as HTMLFormElement);
    await flush();
    await act(async () => { chatGate?.(); });
    await flush();
    expect(box().value).toBe('');
  });
});
