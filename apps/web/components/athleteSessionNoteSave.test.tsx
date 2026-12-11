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

import AthleteWorkspace from './AthleteWorkspace';

type FetchCall = { url: string; body: Record<string, unknown> };
type Answer = { status: number; body: unknown } | 'throw';

const SESSION_ID = 'session_sessnote_1';
const NOTE = 'Head is ringing a bit after the last round.';
const FAILED_LINE = 'That did not reach your coach -- try again.';

const PLACEHOLDER = 'No athlete note provided at check-in.';

const fetchCalls: FetchCall[] = [];
let sessionNotes = 'Auto check-in readiness GREEN';
let updateAnswer: Answer = { status: 200, body: { ok: true } };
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
    date: now.slice(0, 10),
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
  fetchCalls.length = 0;
  sessionNotes = 'Auto check-in readiness GREEN';
  updateAnswer = { status: 200, body: { ok: true } };
  getAnswer = { status: 200, body: { found: false } };
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    fetchCalls.push({ url, body: parseBody(init) });
    const json = (body: unknown) => response({ status: 200, body });

    if (url.includes('/api/pilot/auth/session')) return json({ authenticated: true, athlete_id: 'ath_test' });
    if (url.includes('/api/pilot/sessions/list')) return json({ items: [openSession()] });
    if (url.includes('/api/pilot/sessions/update')) {
      if (updateAnswer === 'throw') throw new TypeError('Failed to fetch');
      return response(updateAnswer);
    }
    if (url.includes('/api/pilot/sessions/get')) {
      if (getAnswer === 'throw') throw new TypeError('Failed to fetch');
      return response(getAnswer);
    }
    if (url.includes('/api/pilot/athlete/check-in')) {
      return json({ today: { check_in_id: 'ci_test', checked_in_on: new Date().toISOString().slice(0, 10), note: '' }, recent: [] });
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
