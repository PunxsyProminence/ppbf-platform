/**
 * @jest-environment jsdom
 */

// SESSNOTE-1, 28C-F3: the coach's one-athlete session-note panel follows a
// withdrawal without new polling (Overwatch ruling on the lane brief). It
// re-reads in the background when the coach comes back to the page, and when
// the needs-you list's own re-read shows that athlete's shared note changed.
// A background read that fails shows the unavailable line, never "no note"
// (OD-2026-09-25-001 item 6: a withdrawal has to reach an open coach screen,
// and a failure must never be dressed up as one).
//
// A small fetch fake of its own, trimmed from coachWellnessCheckIn.test.tsx.

import { act, fireEvent, render, screen, within } from '@testing-library/react';

import CoachWorkspace from './CoachWorkspace';
import { openDrawersAsTheyAreDrawn } from '@/src/testing/openDrawers';

openDrawersAsTheyAreDrawn();

jest.mock('./CoachFloorFocus', () => ({ __esModule: true, default: () => null }));

const ATHLETES = [
  { athlete_id: 'ath_1', full_name: 'Jordan P.' },
  { athlete_id: 'ath_2', full_name: 'Sam R.' },
] as const;
const NOTE = 'Ankle rolled at school yesterday.\nWould rather do footwork than spar.';
const NO_NOTE_WRITTEN = 'No session note written today.';
const NOTE_READ_FAILED =
  'Today’s session note could not be loaded. This is not a statement that no note was written -- try again.';

function jsonResponse(body: unknown, init?: { ok?: boolean; status?: number }): Response {
  return { ok: init?.ok ?? true, status: init?.status ?? 200, json: async () => body } as unknown as Response;
}

/** What the coach routes answer right now; tests change these between reads. */
let noteAnswer: () => Response;
let sharedNotes: Array<Record<string, unknown>>;
let sharedFails = false;

function installFetch(): jest.Mock {
  const fetchMock = jest.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes('/api/pilot/coach/athlete-session-note')) return noteAnswer();
    if (url.includes('/api/pilot/coach/shared-session-notes')) {
      if (sharedFails) return jsonResponse({ error: 'x' }, { ok: false, status: 500 });
      return jsonResponse({ ok: true, sharedNotes, truncated: false });
    }
    if (url.includes('/api/pilot/coach/athlete-check-in')) return jsonResponse({ today: null });
    if (url.includes('/api/pilot/coach/athlete-body-mass')) return jsonResponse({ body_mass: null });
    if (url.includes('/api/pilot/coach/athlete-height')) return jsonResponse({ ok: true, readings: [] });
    if (url.includes('/api/pilot/athletes/list')) return jsonResponse({ items: ATHLETES });
    if (url.includes('/api/pilot/profile/roster')) return jsonResponse({ ok: true, items: [] });
    if (url.includes('/api/pilot/auth/session')) return jsonResponse({ authenticated: true, account_id: 'acct_coach_1' });
    if (url.includes('/api/pilot/session-scripts/runs')) return jsonResponse({ run: null });
    if (url.includes('/api/pilot/scheduler')) return jsonResponse({ ok: true, classes: [] });
    if (url.includes('/api/pilot/coach/credentials')) return jsonResponse({ ok: true, items: [] });
    if (url.includes('/api/pilot/coach/attendance-today')) return jsonResponse({ ok: true, day: '2026-09-22', covered: ['ath_1', 'ath_2'], marks: [] });
    if (url.includes('/api/pilot/coach/development')) return jsonResponse({ ok: true, goals: [], activities: [] });
    if (url.includes('/api/pilot/coach/readiness-board')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/shadow/review-projection')) return jsonResponse({ queue: [] });
    if (url.includes('/api/pilot/shadow/observation-projection')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/announcements/get')) return jsonResponse({ ok: true, announcements: [] });
    if (url.includes('/api/pilot/coach/pain-reports')) return jsonResponse({ ok: true, painReports: [], windowDays: 14, truncated: false });
    if (url.includes('/api/pilot/coach/barrier-reports')) return jsonResponse({ ok: true, barrierReports: [], truncated: false });
    if (url.includes('/api/pilot/escalations')) return jsonResponse({ ok: true, escalations: [] });
    if (url.includes('/api/pilot/coach/athlete-sleep-trend')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/coach/athlete-competition-history')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/coach/athlete-session-logs')) return jsonResponse({ logs: [], more: false });
    if (url.includes('/api/pilot/coach/learning-days')) {
      return jsonResponse({ from: '2026-10-05', to: '2026-10-18', check_ins: [], attempts: [], attempts_truncated: false, independent: [] });
    }
    if (url.includes('/api/pilot/coach/athlete-attendance')) return jsonResponse({ ok: false }, { ok: false, status: 500 });
    return jsonResponse({});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

const noteReads = (fetchMock: jest.Mock) => fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/pilot/coach/athlete-session-note'));
const sharedReads = (fetchMock: jest.Mock) => fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/pilot/coach/shared-session-notes'));
const notePanel = () => screen.getByRole('region', { name: 'Session note' });

async function renderAndPick(name: string): Promise<jest.Mock> {
  const fetchMock = installFetch();
  await act(async () => {
    render(<CoachWorkspace />);
  });
  await screen.findAllByText(name);
  const row = screen.getAllByText(name)
    .map((element) => element.closest('button'))
    .filter((button): button is HTMLButtonElement => button !== null)
    // The roster's row: a name's tag on the board, above it, only goes there.
    .at(-1);
  if (!row) throw new Error(`No roster row for ${name}`);
  await act(async () => {
    fireEvent.click(row);
  });
  return fetchMock;
}

async function waitForText(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
  expect(check()).toBe(true);
}

async function returnToPage() {
  // Past the hook's one-second gap, so the return is its own read.
  await act(async () => {
    jest.advanceTimersByTime(1500);
  });
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  jest.useFakeTimers({ advanceTimers: true });
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  noteAnswer = () => jsonResponse({ today: { note: NOTE } });
  sharedNotes = [];
  sharedFails = false;
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('the session-note panel follows a withdrawal without polling (SESSNOTE-1, 28C-F3)', () => {
  test('the pick reads once, not twice', async () => {
    const fetchMock = await renderAndPick('Jordan P.');
    expect(await within(notePanel()).findByText(/Ankle rolled at school yesterday\./)).toBeTruthy();
    expect(noteReads(fetchMock)).toHaveLength(1);
  });

  test('coming back to the page re-reads it: a withdrawal shows without a reload or a click', async () => {
    const fetchMock = await renderAndPick('Jordan P.');
    await within(notePanel()).findByText(/Ankle rolled at school yesterday\./);

    noteAnswer = () => jsonResponse({ today: { note: null } });
    await returnToPage();

    expect(await within(notePanel()).findByText(NO_NOTE_WRITTEN)).toBeTruthy();
    expect(within(notePanel()).queryByText(/Ankle rolled at school yesterday\./)).toBeNull();
    expect(noteReads(fetchMock).length).toBeGreaterThanOrEqual(2);
    expect(String(noteReads(fetchMock).at(-1)?.[0])).toContain('athlete_id=ath_1');
  });

  test('no timer of its own: with the page left alone, it is not read again', async () => {
    const fetchMock = await renderAndPick('Jordan P.');
    await within(notePanel()).findByText(/Ankle rolled at school yesterday\./);
    const sharedBefore = sharedReads(fetchMock).length;

    await act(async () => {
      jest.advanceTimersByTime(10 * 60 * 1000);
    });

    expect(noteReads(fetchMock)).toHaveLength(1);
    // The needs-you list's own timer did run, and its answer did not change.
    expect(sharedReads(fetchMock).length).toBeGreaterThan(sharedBefore);
  });

  test("the needs-you re-read that drops this athlete's note makes the panel re-read", async () => {
    sharedNotes = [{ athlete_id: 'ath_1', athlete_name: 'Jordan P.', note: NOTE, session_started_at: '2026-09-22T21:05:00.000Z' }];
    const fetchMock = await renderAndPick('Jordan P.');
    await within(notePanel()).findByText(/Ankle rolled at school yesterday\./);
    expect(noteReads(fetchMock)).toHaveLength(1);

    // The athlete withdraws: both routes now say no note.
    sharedNotes = [];
    noteAnswer = () => jsonResponse({ today: { note: null } });
    await act(async () => {
      jest.advanceTimersByTime(10 * 60 * 1000);
    });

    expect(await within(notePanel()).findByText(NO_NOTE_WRITTEN)).toBeTruthy();
    expect(noteReads(fetchMock)).toHaveLength(2);
  });

  test('one failed needs-you read in between does not hide a withdrawal from the panel', async () => {
    sharedNotes = [{ athlete_id: 'ath_1', athlete_name: 'Jordan P.', note: NOTE, session_started_at: '2026-09-22T21:05:00.000Z' }];
    const fetchMock = await renderAndPick('Jordan P.');
    await within(notePanel()).findByText(/Ankle rolled at school yesterday\./);

    sharedFails = true;
    await act(async () => {
      jest.advanceTimersByTime(10 * 60 * 1000);
    });
    expect(noteReads(fetchMock)).toHaveLength(1);

    sharedFails = false;
    sharedNotes = [];
    noteAnswer = () => jsonResponse({ today: { note: null } });
    await act(async () => {
      jest.advanceTimersByTime(10 * 60 * 1000);
    });

    expect(await within(notePanel()).findByText(NO_NOTE_WRITTEN)).toBeTruthy();
    expect(noteReads(fetchMock)).toHaveLength(2);
  });

  test("another athlete's change in the needs-you list does not re-read this panel", async () => {
    sharedNotes = [{ athlete_id: 'ath_2', athlete_name: 'Sam R.', note: 'Tired.', session_started_at: '2026-09-22T21:05:00.000Z' }];
    const fetchMock = await renderAndPick('Jordan P.');
    await within(notePanel()).findByText(/Ankle rolled at school yesterday\./);

    sharedNotes = [];
    await act(async () => {
      jest.advanceTimersByTime(10 * 60 * 1000);
    });

    expect(noteReads(fetchMock)).toHaveLength(1);
    expect(within(notePanel()).getByText(/Ankle rolled at school yesterday\./)).toBeTruthy();
  });

  test('a background read that fails shows the unavailable line, never a withdrawal', async () => {
    const fetchMock = await renderAndPick('Jordan P.');
    await within(notePanel()).findByText(/Ankle rolled at school yesterday\./);

    noteAnswer = () => jsonResponse({ error: 'Internal server error' }, { ok: false, status: 500 });
    await returnToPage();

    expect(await within(notePanel()).findByText(NOTE_READ_FAILED)).toBeTruthy();
    expect(within(notePanel()).queryByText(NO_NOTE_WRITTEN)).toBeNull();
    expect(noteReads(fetchMock).length).toBeGreaterThanOrEqual(2);
  });

  /* SESSNOTE-1 PR c: every note shared that gym day, each on its own. */
  test('the panel lists each of the day\'s notes, newest first; a withdrawal of one re-reads it and the other stays', async () => {
    const LATER = 'Shoulder fine now.';
    const two = [
      { note: LATER, session_started_at: '2026-09-22T22:05:00.000Z' },
      { note: NOTE, session_started_at: '2026-09-22T21:05:00.000Z' },
    ];
    noteAnswer = () => jsonResponse({ today: { note: LATER, notes: two } });
    sharedNotes = two.map((entry) => ({ athlete_id: 'ath_1', athlete_name: 'Jordan P.', ...entry }));
    const fetchMock = await renderAndPick('Jordan P.');

    const notes = await within(notePanel()).findAllByText(/Shoulder fine now\.|Ankle rolled at school yesterday\./);
    expect(notes.map((element) => element.textContent)).toEqual([LATER, NOTE]);
    expect(within(notePanel()).getAllByText(/^Session started /)).toHaveLength(2);

    // The athlete withdraws the EARLIER note only.
    sharedNotes = [{ athlete_id: 'ath_1', athlete_name: 'Jordan P.', ...two[0] }];
    noteAnswer = () => jsonResponse({ today: { note: LATER, notes: [two[0]] } });
    await act(async () => {
      jest.advanceTimersByTime(10 * 60 * 1000);
    });

    await waitForText(() => within(notePanel()).queryByText(/Ankle rolled at school yesterday\./) === null);
    expect(within(notePanel()).getByText(LATER)).toBeTruthy();
    expect(noteReads(fetchMock)).toHaveLength(2);
  });

  test('an older server answering note alone still shows that note', async () => {
    noteAnswer = () => jsonResponse({ today: { note: NOTE } });
    await renderAndPick('Jordan P.');
    expect(await within(notePanel()).findByText(/Ankle rolled at school yesterday\./)).toBeTruthy();
  });

  test('the needs-you list holds one item per shared note, and the strip names only withdrawal and day end', async () => {
    sharedNotes = [
      { athlete_id: 'ath_1', athlete_name: 'Jordan P.', note: 'Shoulder fine now.', session_started_at: '2026-09-22T22:05:00.000Z' },
      { athlete_id: 'ath_1', athlete_name: 'Jordan P.', note: NOTE, session_started_at: '2026-09-22T21:05:00.000Z' },
    ];
    installFetch();
    await act(async () => {
      render(<CoachWorkspace />);
    });
    const needs = within(await screen.findByRole('region', { name: /^Needs you now/ }));
    expect(await needs.findByText('Needs you now · 1 of 2')).toBeTruthy();
    fireEvent.click(needs.getByRole('button', { name: 'Open' }));
    expect(needs.getByText(/It leaves this list if it is withdrawn, or when the gym day ends\./)).toBeTruthy();
  });

  test('two notes whose sessions started at the same instant are two items, and Next reaches the second', async () => {
    const at = '2026-09-22T22:05:00.000Z';
    sharedNotes = [
      { athlete_id: 'ath_1', athlete_name: 'Jordan P.', note: 'First of the pair.', session_started_at: at },
      { athlete_id: 'ath_1', athlete_name: 'Jordan P.', note: 'Second of the pair.', session_started_at: at },
    ];
    installFetch();
    await act(async () => {
      render(<CoachWorkspace />);
    });
    const needs = within(await screen.findByRole('region', { name: /^Needs you now/ }));
    expect(await needs.findByText('Needs you now · 1 of 2')).toBeTruthy();
    fireEvent.click(needs.getByRole('button', { name: /Next/ }));
    expect(await needs.findByText('Needs you now · 2 of 2')).toBeTruthy();
  });

  /* SESSNOTE-1 PR d (Codex P2 on #2681): the needs-you strip keeps the open
     item by its id, so a re-read that adds or drops a note ahead of it must
     not move the coach off the note they are reading. */
  async function openSamsNote() {
    installFetch();
    await act(async () => {
      render(<CoachWorkspace />);
    });
    const needs = within(await screen.findByRole('region', { name: /^Needs you now/ }));
    expect(await needs.findByText('Needs you now · 1 of 2')).toBeTruthy();
    fireEvent.click(needs.getByRole('button', { name: /Next/ }));
    expect(await needs.findByText('Needs you now · 2 of 2')).toBeTruthy();
    fireEvent.click(needs.getByRole('button', { name: 'Open' }));
    expect(needs.getByText("Sam's note.")).toBeTruthy();
    return needs;
  }
  const jordan = { athlete_id: 'ath_1', athlete_name: 'Jordan P.', note: "Jordan's note.", session_started_at: '2026-09-22T22:05:00.000Z' };
  const sam = { athlete_id: 'ath_2', athlete_name: 'Sam R.', note: "Sam's note.", session_started_at: '2026-09-22T21:05:00.000Z' };

  test('a re-read that adds a newer note keeps the coach on the note they opened', async () => {
    sharedNotes = [jordan, sam];
    const needs = await openSamsNote();

    sharedNotes = [
      { athlete_id: 'ath_1', athlete_name: 'Jordan P.', note: 'A newer note.', session_started_at: '2026-09-22T23:05:00.000Z' },
      jordan,
      sam,
    ];
    await act(async () => {
      jest.advanceTimersByTime(10 * 60 * 1000);
    });

    expect(await needs.findByText('Needs you now · 3 of 3')).toBeTruthy();
    expect(needs.getByText("Sam's note.")).toBeTruthy();
  });

  test('withdrawing a note that sits ahead of the open one keeps the coach on the open note', async () => {
    sharedNotes = [jordan, sam];
    const needs = await openSamsNote();

    sharedNotes = [sam];
    await act(async () => {
      jest.advanceTimersByTime(10 * 60 * 1000);
    });

    expect(await needs.findByText('Needs you now · 1 of 1')).toBeTruthy();
    expect(needs.getByText("Sam's note.")).toBeTruthy();
  });
});

