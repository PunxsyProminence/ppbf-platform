/**
 * @jest-environment jsdom
 */

// SESSNOTE-1, 28C-F8: a saved note is never reported as lost.
//
// When the note write's answer is UNCERTAIN -- the request threw (a reply lost
// on the way) or the server answered 5xx -- the page re-reads the session
// through POST /api/pilot/sessions/get before saying anything failed. A stored
// note equal to what was sent is shown as shared; anything else, or a re-read
// that fails too, keeps today's failure line. A 4xx is the server refusing: no
// re-read, failure line as before.
//
// Kept out of athleteWorkspace.test.tsx (held by another open lane), so this
// file carries a small fetch fake of its own: only the routes the note box
// needs answer specifically; everything else gets an empty object, as the big
// suite's default does.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: function MockLink({ href, children, ...rest }: { href: string; children: React.ReactNode }) {
    return React.createElement('a', { href, ...rest }, children);
  },
}));

import { gymDayIso } from '@/src/lib/gymTime';

import AthleteWorkspace from './AthleteWorkspace';

type FetchCall = { url: string; body: Record<string, unknown> };
type Answer = { status: number; body: unknown } | 'throw';

const SESSION_ID = 'session_sessnote_1';
const NOTE = 'Head is ringing a bit after the last round.';
const FAILED_LINE = 'That did not reach your coach -- try again.';

const PLACEHOLDER = 'No athlete note provided at check-in.';

/* The page shows a note box by GYM day, and the rows below are dated minutes
   back from "now". On the real clock a run just after gym midnight put them on
   yesterday's gym day and 11 tests failed, so the date is pinned. Both instants
   are on the 2026-12-23 UTC date; the gym is on the 22nd for the first. */
const BEFORE_GYM_MIDNIGHT = Date.parse('2026-12-23T04:59:30Z'); // 23:59:30 at the gym
const AFTER_GYM_MIDNIGHT = Date.parse('2026-12-23T05:05:00Z'); // 00:05 at the gym

/** Date only: the timers stay real, so waitFor and findBy behave as usual. */
function pinClock(now: number) {
  jest.useFakeTimers({
    now,
    doNotFake: [
      'hrtime', 'nextTick', 'performance', 'queueMicrotask',
      'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback',
      'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
    ],
  });
}

const fetchCalls: FetchCall[] = [];
let sessionNotes = 'Auto check-in readiness GREEN';
/** The session list the page reads; null means "the one open session". */
let listRows: Array<Record<string, unknown>> | null = null;
let updateAnswer: Answer = { status: 200, body: { ok: true } };
/** When set, the update answer waits until the test calls it. */
let holdUpdate: Promise<void> | null = null;
let getAnswer: Answer = { status: 200, body: { found: false } };

function response(answer: { status: number; body: unknown }): Response {
  return { ok: answer.status < 400, status: answer.status, json: async () => answer.body } as unknown as Response;
}

function parseBody(init?: RequestInit): Record<string, unknown> {
  if (typeof init?.body !== 'string') return {};
  try {
    return JSON.parse(init.body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function openSession() {
  const now = new Date().toISOString();
  return {
    session_id: SESSION_ID,
    athlete_id: 'ath_test',
    date: gymDayIso(now),
    rpe: null,
    rpe_method: 'UNKNOWN',
    notes: sessionNotes,
    completed_flag: false,
    created_at: now,
    updated_at: now,
  };
}

function storedRow(notes: string) {
  return { status: 200, body: { found: true, session: { ...openSession(), notes } } };
}

const calls = (path: string) => fetchCalls.filter((call) => call.url.includes(path));

beforeEach(() => {
  pinClock(AFTER_GYM_MIDNIGHT);
  fetchCalls.length = 0;
  sessionNotes = 'Auto check-in readiness GREEN';
  listRows = null;
  holdUpdate = null;
  updateAnswer = { status: 200, body: { ok: true } };
  getAnswer = { status: 200, body: { found: false } };
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    fetchCalls.push({ url, body: parseBody(init) });
    const json = (body: unknown) => response({ status: 200, body });

    if (url.includes('/api/pilot/auth/session')) return json({ authenticated: true, athlete_id: 'ath_test' });
    if (url.includes('/api/pilot/sessions/list')) return json({ items: listRows ?? [openSession()] });
    if (url.includes('/api/pilot/sessions/update')) {
      if (holdUpdate) await holdUpdate;
      if (updateAnswer === 'throw') throw new TypeError('Failed to fetch');
      return response(updateAnswer);
    }
    if (url.includes('/api/pilot/sessions/get')) {
      if (getAnswer === 'throw') throw new TypeError('Failed to fetch');
      return response(getAnswer);
    }
    if (url.includes('/api/pilot/athlete/check-in')) {
      return json({ today: { check_in_id: 'ci_test', checked_in_on: gymDayIso(new Date()), note: '' }, recent: [] });
    }
    if (url.includes('/api/pilot/athlete/assessments')) return response({ status: 403, body: { error: 'Forbidden' } });
    if (url.includes('/api/pilot/athlete/media-consent')) return json({ is_adult: false, consent: null, counts_for_new_publication: false });
    if (url.includes('/api/pilot/athlete/tracks')) return json({ tracks: [] });
    if (url.includes('/api/pilot/athlete/coach-messages')) return json({ ok: true, items: [] });
    if (url.includes('/api/pilot/athlete/sparring-symptoms')) {
      return json({ after_sparring: null, next_day: null, after_sparring_due: false, next_day_due: false, protocol_text: '', recipient_role: 'coach' });
    }
    if (url.includes('/api/pilot/coach-reviews/list')) return json({ items: [] });
    return json({});
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

async function shareNote() {
  render(<AthleteWorkspace />);
  await act(async () => {
    await Promise.resolve();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
  const box = await screen.findByPlaceholderText(/Session notes for your coach/);
  fireEvent.change(box, { target: { value: NOTE } });
  fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
  await waitFor(() => expect(calls('/api/pilot/sessions/update')).toHaveLength(1));
}

describe('a note save with an uncertain answer re-reads before saying it failed (SESSNOTE-1, 28C-F8)', () => {
  test('a reply lost after the write landed: the re-read finds the note, so it is shown as shared', async () => {
    updateAnswer = 'throw';
    getAnswer = storedRow(NOTE);
    await shareNote();

    expect(await screen.findByText('Your coach can read this.')).toBeTruthy();
    expect(screen.queryByText(FAILED_LINE)).toBeNull();
    expect(calls('/api/pilot/sessions/get')).toEqual([
      expect.objectContaining({ body: { session_id: SESSION_ID } }),
    ]);
  });

  test('a 5xx after the write landed: the re-read finds the note, so it is shown as shared', async () => {
    updateAnswer = { status: 503, body: { error: 'Service unavailable' } };
    getAnswer = storedRow(NOTE);
    await shareNote();

    expect(await screen.findByText('Your coach can read this.')).toBeTruthy();
    expect(screen.queryByText(FAILED_LINE)).toBeNull();
  });

  test('a 5xx where the note did not land: the re-read shows the old note, so the failure line stays', async () => {
    updateAnswer = { status: 500, body: { error: 'Internal server error' } };
    getAnswer = storedRow('Auto check-in readiness GREEN');
    await shareNote();

    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();
    expect(calls('/api/pilot/sessions/get')).toHaveLength(1);
    expect(screen.queryByText('Your coach can read this.')).toBeNull();
  });

  test('a lost reply and a failed re-read: nothing is known to have landed, so the failure line stays', async () => {
    updateAnswer = 'throw';
    getAnswer = 'throw';
    await shareNote();

    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();
    expect(screen.queryByText('Your coach can read this.')).toBeNull();
  });

  test('a 4xx is the server refusing: no re-read, the failure line as before', async () => {
    updateAnswer = { status: 403, body: { error: 'Forbidden' } };
    getAnswer = storedRow(NOTE);
    await shareNote();

    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();
    expect(calls('/api/pilot/sessions/get')).toHaveLength(0);
  });

  test('a withdrawal whose reply is lost: the re-read finds the no-note placeholder, so the withdrawal stands', async () => {
    sessionNotes = NOTE;
    updateAnswer = 'throw';
    getAnswer = storedRow(PLACEHOLDER);
    render(<AthleteWorkspace />);
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    const box = await screen.findByPlaceholderText(/Session notes for your coach/);
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw from coach' }));
    await waitFor(() => expect(calls('/api/pilot/sessions/update')).toHaveLength(1));

    expect(calls('/api/pilot/sessions/update')[0].body.notes).toBe(PLACEHOLDER);
    expect(await screen.findByText('Only you can see this until you share it.')).toBeTruthy();
    expect(screen.queryByText(FAILED_LINE)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Withdraw from coach' })).toBeNull();
  });
});

/* SESSNOTE-1 PR b, 28C-F1: after ending training the adult can still change
   or withdraw a note the coach can read (OD-2026-09-25-001), for exactly as
   long as the coach can read it: the newest session of today, closed, with a
   human note. */
function endedRow(overrides: Record<string, unknown> = {}) {
  const startedAt = new Date(Date.now() - 2 * 60 * 1000).toISOString();
  return {
    ...openSession(),
    session_id: 'session_ended_1',
    notes: NOTE,
    completed_flag: true,
    rpe: '7',
    rpe_method: 'athlete_post_session_self_report',
    created_at: startedAt,
    updated_at: startedAt,
    ...overrides,
  };
}

/** Each ended-note box is headed by its session's start time (SESSNOTE-1 PR c). */
const ENDED_LABEL = /^Your note from the session you started at /;

async function openDashboard() {
  render(<AthleteWorkspace />);
  await act(async () => {
    await Promise.resolve();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
  await screen.findByText('Your training has not started.');
}

describe("today's ended session's note stays the adult's to change or withdraw (SESSNOTE-1, 28C-F1)", () => {
  test('Withdraw writes the no-note placeholder to that session, not closing anything, and the box goes', async () => {
    listRows = [endedRow()];
    await openDashboard();

    const box = await screen.findByLabelText(ENDED_LABEL);
    expect((box as HTMLTextAreaElement).value).toBe(NOTE);
    expect(screen.getByText('Your coach can read this.')).toBeTruthy();

    fireEvent.change(box, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw from coach' }));
    await waitFor(() => expect(calls('/api/pilot/sessions/update')).toHaveLength(1));

    const [sent] = calls('/api/pilot/sessions/update');
    expect(sent.body).toEqual(expect.objectContaining({
      session_id: 'session_ended_1',
      athlete_id: 'ath_test',
      notes: PLACEHOLDER,
      // A note write; the server keeps the ended session closed (PR a).
      completed_flag: false,
    }));
    await waitFor(() => expect(screen.queryByLabelText(ENDED_LABEL)).toBeNull());
  });

  test('Update coach sends the changed words to that session and the box says the coach can read them', async () => {
    listRows = [endedRow()];
    await openDashboard();

    const box = await screen.findByLabelText(ENDED_LABEL);
    fireEvent.change(box, { target: { value: 'Wrist is fine now.' } });
    expect(screen.getByText('Your coach can still read what you shared before. This change is not shared yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));
    await waitFor(() => expect(calls('/api/pilot/sessions/update')).toHaveLength(1));

    expect(calls('/api/pilot/sessions/update')[0].body).toEqual(expect.objectContaining({ session_id: 'session_ended_1', notes: 'Wrist is fine now.' }));
    expect(await screen.findByText('Your coach can read this.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Update coach' })).toBeNull();
  });

  test('a failed send says so and keeps the button; nothing is claimed shared', async () => {
    listRows = [endedRow()];
    updateAnswer = { status: 403, body: { error: 'Forbidden' } };
    await openDashboard();

    fireEvent.change(await screen.findByLabelText(ENDED_LABEL), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw from coach' }));

    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Withdraw from coach' })).toBeTruthy();
    expect(screen.getByLabelText(ENDED_LABEL)).toBeTruthy();
  });

  test.each([
    ['the ended session holds no note (the placeholder)', () => [endedRow({ notes: PLACEHOLDER })]],
    ["the ended session is yesterday's", () => [endedRow({ created_at: new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString() })]],
    ["the row is another athlete's", () => [endedRow({ athlete_id: 'ath_other' })]],
  ])('no box when %s', async (_label, rows) => {
    listRows = rows();
    await openDashboard();

    expect(screen.queryByLabelText(ENDED_LABEL)).toBeNull();
    expect(screen.queryByRole('button', { name: /Update coach|Withdraw from coach/ })).toBeNull();
  });

  test('a withdrawal says so, in place of the check-out line that said the coach could read it', async () => {
    listRows = [endedRow()];
    await openDashboard();

    fireEvent.change(await screen.findByLabelText(ENDED_LABEL), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw from coach' }));

    expect(await screen.findAllByText('Withdrawn. Your coach can no longer read that note.')).not.toHaveLength(0);
    expect(screen.queryByText(/What you shared is on the session for your coach to read/)).toBeNull();
  });

  test('words typed while an update is sending are kept', async () => {
    listRows = [endedRow()];
    let release: () => void = () => undefined;
    holdUpdate = new Promise<void>((resolve) => { release = resolve; });
    await openDashboard();

    const box = await screen.findByLabelText(ENDED_LABEL);
    fireEvent.change(box, { target: { value: 'Wrist fine.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));
    await waitFor(() => expect(calls('/api/pilot/sessions/update')).toHaveLength(1));
    fireEvent.change(box, { target: { value: 'Wrist fine. Knee sore though.' } });
    await act(async () => {
      release();
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByRole('button', { name: 'Update coach' })).toBeTruthy());
    expect((screen.getByLabelText(ENDED_LABEL) as HTMLTextAreaElement).value).toBe('Wrist fine. Knee sore though.');
  });

  test('a withdrawal whose reply is lost is confirmed by the re-read', async () => {
    listRows = [endedRow()];
    updateAnswer = 'throw';
    getAnswer = { status: 200, body: { found: true, session: { ...endedRow(), notes: PLACEHOLDER } } };
    await openDashboard();

    fireEvent.change(await screen.findByLabelText(ENDED_LABEL), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw from coach' }));

    await waitFor(() => expect(screen.queryByLabelText(ENDED_LABEL)).toBeNull());
    expect(calls('/api/pilot/sessions/get')).toEqual([expect.objectContaining({ body: { session_id: 'session_ended_1' } })]);
    expect(screen.queryByText(FAILED_LINE)).toBeNull();
  });

  test('an older note stored with spaces at its ends is not offered as a change', async () => {
    listRows = [endedRow({ notes: `  ${NOTE}  ` })];
    await openDashboard();

    expect(((await screen.findByLabelText(ENDED_LABEL)) as HTMLTextAreaElement).value).toBe(NOTE);
    expect(screen.getByText('Your coach can read this.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Update coach|Withdraw from coach/ })).toBeNull();
  });

  /* SESSNOTE-1 PR c (Overwatch decision on #2663, condition 2): every note
     shared that gym day stays readable by the coach until withdrawn, so the
     athlete sees and can withdraw each one on its own -- after check-out, and
     while a later session is open. */
  test('a later session today with no note does not hide the earlier note from the athlete', async () => {
    listRows = [
      endedRow(),
      endedRow({ session_id: 'session_ended_2', notes: PLACEHOLDER, created_at: new Date().toISOString() }),
    ];
    await openDashboard();

    expect(((await screen.findByLabelText(ENDED_LABEL)) as HTMLTextAreaElement).value).toBe(NOTE);
  });

  test('while a later session is open, the earlier note keeps its own box beside the open one', async () => {
    listRows = [endedRow(), { ...openSession(), session_id: 'session_open_2', created_at: new Date().toISOString() }];
    render(<AthleteWorkspace />);
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    await screen.findByPlaceholderText(/Session notes for your coach/);

    expect(((await screen.findByLabelText(ENDED_LABEL)) as HTMLTextAreaElement).value).toBe(NOTE);
  });

  test('after check-out, any one of the day\'s shared notes can be withdrawn on its own; the others stay', async () => {
    const earlier = new Date(Date.now() - 4 * 60 * 1000).toISOString();
    const later = new Date(Date.now() - 60 * 1000).toISOString();
    listRows = [
      endedRow({ session_id: 'session_early', notes: 'Early note.', created_at: earlier }),
      endedRow({ session_id: 'session_late', notes: 'Late note.', created_at: later }),
    ];
    await openDashboard();

    // Wait for BOTH boxes: findAll resolves as soon as the first exists, and the second can render a tick later under load (it flaked once in CI, run 50582043687).
    await waitFor(() => expect(screen.getAllByLabelText(ENDED_LABEL).map((box) => (box as HTMLTextAreaElement).value)).toEqual(['Late note.', 'Early note.']));
    const boxes = screen.getAllByLabelText(ENDED_LABEL);

    // Withdraw the EARLIER one only.
    fireEvent.change(boxes[1], { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw from coach' }));
    await waitFor(() => expect(calls('/api/pilot/sessions/update')).toHaveLength(1));

    expect(calls('/api/pilot/sessions/update')[0].body).toEqual(expect.objectContaining({
      session_id: 'session_early',
      notes: PLACEHOLDER,
      completed_flag: false,
    }));
    await waitFor(() => expect(screen.getAllByLabelText(ENDED_LABEL)).toHaveLength(1));
    expect((screen.getByLabelText(ENDED_LABEL) as HTMLTextAreaElement).value).toBe('Late note.');
  });

  test('an older session still open today with a shared note gets its own box beside the current one', async () => {
    listRows = [
      endedRow({ session_id: 'session_open_old', completed_flag: false, rpe: null, rpe_method: 'UNKNOWN', notes: 'From the other device.' }),
      { ...openSession(), session_id: 'session_open_new', created_at: new Date().toISOString() },
    ];
    render(<AthleteWorkspace />);
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    await screen.findByPlaceholderText(/Session notes for your coach/);

    const box = await screen.findByLabelText(ENDED_LABEL);
    expect((box as HTMLTextAreaElement).value).toBe('From the other device.');
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw from coach' }));
    await waitFor(() => expect(calls('/api/pilot/sessions/update')).toHaveLength(1));
    expect(calls('/api/pilot/sessions/update')[0].body).toEqual(expect.objectContaining({ session_id: 'session_open_old', notes: PLACEHOLDER, completed_flag: false }));
  });
});

describe('which ended note gets a box turns on the gym day, on each side of gym midnight', () => {
  test.each([
    ['23:59:30, a session from two minutes before is still today', BEFORE_GYM_MIDNIGHT, '2026-12-23T04:57:30Z', true],
    ["00:05, a session from 23:58 is yesterday's", AFTER_GYM_MIDNIGHT, '2026-12-23T04:58:00Z', false],
    ['00:05, a session from 00:01 is today', AFTER_GYM_MIDNIGHT, '2026-12-23T05:01:00Z', true],
  ])('at %s', async (_label, now, startedAt, shown) => {
    jest.setSystemTime(now);
    listRows = [endedRow({ created_at: startedAt, updated_at: startedAt })];
    await openDashboard();

    if (shown) expect(await screen.findByLabelText(ENDED_LABEL)).toBeTruthy();
    else expect(screen.queryByLabelText(ENDED_LABEL)).toBeNull();
  });
});
