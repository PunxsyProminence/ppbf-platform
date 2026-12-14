/**
 * @jest-environment jsdom
 */

// ATHEND-1: End training after the app has closed the session.
//   35A-F2  while the closed session is held, the note line follows the new read
//   35A-F3  My Corner and a refused End training say the app closed it
//   #2733   a second background read keeps the form; a change of gym day drops
//           it; a shared note does not open the session again
// (35A-F1, the server half, is proved in src/server/pilot/sessionClose.pg.test.ts.)

import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: function MockLink({ href, children, ...rest }: { href: string; children: React.ReactNode }) {
    return React.createElement('a', { href, ...rest }, children);
  },
}));

import AthleteWorkspace, { CLOSED_BY_APP_LINE } from './AthleteWorkspace';
import { NO_ATHLETE_NOTE_PLACEHOLDER } from '../src/shared/sessionNoteSemantics';

jest.setTimeout(30000);

// Noon in the gym's day, and the same hour the next day.
const DAY_ONE = new Date('2026-12-10T17:00:00.000Z');
const DAY_TWO = new Date('2026-12-11T17:00:00.000Z');

function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 500): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
}

async function tick() {
  await act(async () => { jest.advanceTimersByTime(60_000); });
  await flush();
}

let sessions: Array<Record<string, unknown>>;
let updates: Array<Record<string, unknown>>;
let updateAnswer: (body: Record<string, unknown>) => Response | Promise<Response>;

const openRow = () => ({
  session_id: 's1', athlete_id: 'ath_test', date: '2026-12-10', created_at: '2026-12-10T16:00:00.000Z',
  rpe: null, notes: 'stored note', completed_flag: false,
});
const closedByAppRow = (overrides: Record<string, unknown> = {}) => ({
  ...openRow(), completed_flag: true, close_method: 'auto_inactivity', checked_out_at: '2026-12-10T16:20:00.000Z', ...overrides,
});
const EFFORT = (n: number) => `How hard was the session you just finished? ${n}`;
const noteBox = () => screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement;

beforeEach(() => {
  jest.useFakeTimers({ now: DAY_ONE });
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
  window.sessionStorage.clear();
  sessions = [openRow()];
  updates = [];
  updateAnswer = () => jsonResponse({ ok: true });
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/pilot/sessions/update')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      updates.push(body);
      return updateAnswer(body);
    }
    if (url.includes('/api/pilot/auth/session')) return jsonResponse({ authenticated: true, athlete_id: 'ath_test' });
    if (url.includes('/api/pilot/sessions/list')) return jsonResponse({ items: sessions });
    if (url.includes('/api/pilot/athlete/check-in')) return jsonResponse({ today: null, recent: [] });
    return jsonResponse({ ok: true, items: [] });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function openDashboard() {
  render(<AthleteWorkspace />);
  await flush();
  fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
  await flush();
}

async function openEndForm() {
  fireEvent.click(screen.getByRole('button', { name: 'End training' }));
  await screen.findByRole('group', { name: 'How hard was the session you just finished?' });
}

/** The app closes the held session; the next quiet read finds it closed. */
async function appCloses(row = closedByAppRow()) {
  sessions = [row];
  await tick();
  expect(screen.getByText(CLOSED_BY_APP_LINE)).toBeInTheDocument();
}

describe('35A-F2: the note line follows the new read while the closed session is held', () => {
  test('a note withdrawn on another device stops reading "Your coach can read this"', async () => {
    await openDashboard();
    expect(screen.getByText('Your coach can read this.')).toBeInTheDocument();
    await appCloses();
    expect(screen.getByText('Your coach can read this.')).toBeInTheDocument();

    // Withdrawn elsewhere: the store holds the no-note sentence.
    sessions = [closedByAppRow({ notes: NO_ATHLETE_NOTE_PLACEHOLDER })];
    await tick();
    expect(screen.getByText(CLOSED_BY_APP_LINE)).toBeInTheDocument();
    expect(screen.queryByText('Your coach can read this.')).toBeNull();
    expect(screen.queryByText(/Your coach can still read what you shared before/)).toBeNull();
  });

  test('text typed and not shared, and the answers picked, are not touched', async () => {
    await openDashboard();
    await openEndForm();
    fireEvent.click(screen.getByRole('button', { name: EFFORT(6) }));
    fireEvent.change(noteBox(), { target: { value: 'typed, not shared' } });
    await appCloses();
    sessions = [closedByAppRow({ notes: 'changed on another device' })];
    await tick();
    expect(noteBox().value).toBe('typed, not shared');
    expect(screen.getByRole('button', { name: EFFORT(6) })).toHaveAttribute('aria-pressed', 'true');
    // The shared note is now the other device's, so the box is a change not yet shared.
    expect(screen.getByText(/Your coach can still read what you shared before/)).toBeInTheDocument();
  });
});

describe('35A-F3: the app closed it, said in both places', () => {
  test('My Corner says the app closed the session, not only that training started', async () => {
    await openDashboard();
    expect(screen.getByText(/^Training started .+\.$/)).toBeInTheDocument();
    await appCloses();
    expect(screen.getByText(/^Training started .+, closed by the app\.$/)).toBeInTheDocument();
  });

  test('a refused End training on the closed session does not say training is still going', async () => {
    await openDashboard();
    await appCloses();
    updateAnswer = () => jsonResponse({ error: 'Refused for the test' }, false, 400);
    await openEndForm();
    fireEvent.click(screen.getByRole('button', { name: EFFORT(7) }));
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await flush();
    expect(updates).toHaveLength(1);
    expect(screen.queryAllByText(/still going/)).toHaveLength(0);
    expect(screen.getAllByText(/That did not take: Refused for the test\. The app closed this session, and your answers are still here\./).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: EFFORT(7) })).toHaveAttribute('aria-pressed', 'true');
  });

  test('a server error on the closed session is not known, not "did not take"', async () => {
    await openDashboard();
    await appCloses();
    updateAnswer = () => jsonResponse({ error: 'Bad gateway' }, false, 502);
    await openEndForm();
    fireEvent.click(screen.getByRole('button', { name: EFFORT(7) }));
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await flush();
    expect(screen.queryAllByText(/did not take/)).toHaveLength(0);
    expect(screen.getAllByText(/It is not known whether your answers were saved\. The app closed this session\./).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: EFFORT(7) })).toHaveAttribute('aria-pressed', 'true');
  });

  test('a lost reply on the closed session says the answers are not known to be saved', async () => {
    await openDashboard();
    await appCloses();
    updateAnswer = () => { throw new TypeError('Failed to fetch'); };
    await openEndForm();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await flush();
    expect(screen.queryAllByText(/still going/)).toHaveLength(0);
    expect(screen.getAllByText(/It is not known whether your answers were saved\. The app closed this session\./).length).toBeGreaterThan(0);
  });

  test('a session still open keeps its own words when End training is refused', async () => {
    await openDashboard();
    updateAnswer = () => jsonResponse({ error: 'Refused for the test' }, false, 400);
    await openEndForm();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await flush();
    expect(screen.getAllByText(/That did not take and your training is still going/).length).toBeGreaterThan(0);
  });
});

describe('#2733 follow-ups: the held closed session', () => {
  test('a second background read keeps the form and the answers picked', async () => {
    await openDashboard();
    await openEndForm();
    fireEvent.click(screen.getByRole('button', { name: EFFORT(5) }));
    await appCloses();
    await tick();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(screen.getByText(CLOSED_BY_APP_LINE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End training' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: EFFORT(5) })).toHaveAttribute('aria-pressed', 'true');
  });

  test('a change of gym day drops it', async () => {
    await openDashboard();
    await appCloses();
    jest.setSystemTime(DAY_TWO);
    await tick();
    expect(screen.queryByText(CLOSED_BY_APP_LINE)).toBeNull();
    expect(screen.queryByRole('button', { name: 'End training' })).toBeNull();
  });

  test('a shared note does not open the session again', async () => {
    await openDashboard();
    await appCloses();
    fireEvent.change(noteBox(), { target: { value: 'ribs sore' } });
    // The server keeps a closed session closed and stores the note.
    updateAnswer = (body) => {
      sessions = [closedByAppRow({ notes: String(body.notes) })];
      return jsonResponse({ ok: true });
    };
    fireEvent.click(screen.getByRole('button', { name: /update coach/i }));
    await flush();
    expect(updates).toHaveLength(1);
    expect(updates[0]).toEqual(expect.objectContaining({ session_id: 's1', notes: 'ribs sore', completed_flag: false }));
    await tick();
    expect(screen.getByText(CLOSED_BY_APP_LINE)).toBeInTheDocument();
    expect(screen.queryByText(/Session active since/)).toBeNull();
    expect(screen.getByText(/^Training started .+, closed by the app\.$/)).toBeInTheDocument();
    expect(screen.getByText('Your coach can read this.')).toBeInTheDocument();
  });
});
