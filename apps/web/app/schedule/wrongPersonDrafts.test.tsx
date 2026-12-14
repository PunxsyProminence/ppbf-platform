/**
 * @jest-environment jsdom
 */

// WRONGREC-1 (12B-F1, 12B-F2, 12B-F5). The scheduler has one athlete choice
// shared by the coaching request and the staff register, and one class
// choice. What a coach typed for one athlete (or one class) is never sent for
// another: the coaching request's goals and time, and a register mark's
// status and note, belong to who and what they were typed for. An answer that
// lands after the athlete changed is not shown as the new athlete's.
//
// Pinned on the rendered DOM (jsdom) and on the POST bodies the page sends.

import '@testing-library/jest-dom';

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { readonly href: string; readonly children: ReactNode }) => <a href={href}>{children}</a>,
}));

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <>{children}</>,
}));

import SchedulerPage from './page';

const MINUTE = 60_000;
// The page's clock is pinned to gym noon (12:00 America/New_York), so "ten minutes ago" and "in thirty
// minutes" are the same gym day whatever time the suite really runs (CI ran this at 00:08 gym time).
const GYM_NOON = Date.parse('2026-10-14T16:00:00.000Z');

function classAt(class_id: string, title: string, startOffsetMinutes: number) {
  const start = GYM_NOON + startOffsetMinutes * MINUTE;
  return {
    class_id,
    title,
    start_at: new Date(start).toISOString(),
    end_at: new Date(start + 60 * MINUTE).toISOString(),
    location: 'Main Floor',
    capacity: 16,
    coach_account_id: 'account-coach',
    status: 'open',
    registered_count: 0,
  };
}

function jsonResponse(payload: unknown) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(payload) } as Response);
}

let posts: Array<Record<string, unknown>> = [];
// When set, every action POST waits for it and answers with what it resolves to.
let heldAnswer: Promise<{ ok: boolean; error?: string }> | null = null;

function installFetchMock() {
  jest.spyOn(Date, 'now').mockReturnValue(GYM_NOON);
  posts = [];
  heldAnswer = null;
  const classes = [classAt('class-now', 'Tonight', -10), classAt('class-later', 'Later tonight', 30)];
  // The register as the server holds it: a plain answered mark is stored, a note kept when none
  // is sent (18A-F5), so a read after a save shows what was saved.
  const register: Array<Record<string, unknown>> = [];
  const store = (body: Record<string, unknown>) => {
    if (body.action !== 'attendance_checkin') return;
    const at = register.findIndex((row) => row.class_id === body.class_id && row.athlete_id === body.athlete_id);
    const before = at === -1 ? { note: '' } : register[at];
    const row = {
      attendance_id: `att-${String(body.athlete_id)}`, class_id: body.class_id, athlete_id: body.athlete_id,
      status: body.status, method: 'coach_override', checked_in_at: '2026-10-14T16:00:00.000Z',
      note: typeof body.note === 'string' ? body.note.trim() : before.note,
    };
    if (at === -1) register.push(row);
    else register[at] = row;
  };
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/pilot/auth/session')) {
      return jsonResponse({ authenticated: true, role: 'coach', athlete_id: null });
    }
    if (url.endsWith('/api/pilot/athletes/list')) {
      return jsonResponse({
        items: [
          { athlete_id: 'athlete-1', full_name: 'First Athlete' },
          { athlete_id: 'athlete-2', full_name: 'Second Athlete' },
        ],
      });
    }
    if (url.endsWith('/api/pilot/admin/staff')) {
      return jsonResponse({ members: [] });
    }
    if (url.split('?')[0].endsWith('/api/pilot/scheduler') && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      if (heldAnswer) {
        return heldAnswer.then((answer) => ({
          ok: answer.ok, status: answer.ok ? 200 : 403, json: () => Promise.resolve(answer),
        } as Response));
      }
      store(posts[posts.length - 1]);
      return jsonResponse({ ok: true });
    }
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) {
      return jsonResponse({ ok: true, role: 'coach', classes, registrations: [], coaching_requests: [], attendance: [...register] });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as unknown as typeof fetch;
}

afterEach(() => {
  jest.restoreAllMocks();
});

async function openAsCoach() {
  installFetchMock();
  render(<SchedulerPage />);
  await screen.findByText('Class Schedule');
  const classPicker = (await screen.findByRole('combobox', { name: 'Class' })) as HTMLSelectElement;
  await waitFor(() => expect(classPicker.value).toBe('class-now'));
  const athletePicker = screen.getByRole('combobox', { name: 'Athlete to mark' }) as HTMLSelectElement;
  await waitFor(() => expect(athletePicker.value).toBe('athlete-1'));
  return { classPicker, athletePicker };
}

const goalsBox = () => screen.getByPlaceholderText('Goals and focus areas') as HTMLTextAreaElement;
const timeBox = () => screen.getByLabelText('Preferred coaching time') as HTMLInputElement;
const noteBox = () => screen.getByPlaceholderText('Attendance notes') as HTMLTextAreaElement;
const statusBox = () => screen.getByRole('combobox', { name: 'Mark as' }) as HTMLSelectElement;

test('WRONGREC-1 12B-F1: coaching goals and time typed for one athlete are not sent for the next', async () => {
  const { athletePicker } = await openAsCoach();
  fireEvent.change(goalsBox(), { target: { value: 'Goals for the first athlete' } });
  fireEvent.change(timeBox(), { target: { value: '2030-01-01T17:00' } });

  fireEvent.change(athletePicker, { target: { value: 'athlete-2' } });
  expect(goalsBox().value).toBe('');
  expect(timeBox().value).toBe('');

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Submit Request' }));
  });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({ action: 'request_coaching', athlete_id: 'athlete-2', goals: '', preferred_at: '' });

  // Back on the first athlete, their own draft is still theirs.
  fireEvent.change(athletePicker, { target: { value: 'athlete-1' } });
  expect(goalsBox().value).toBe('Goals for the first athlete');
});

test('WRONGREC-1 12B-F2: a register status and note typed for one athlete are not sent for the next', async () => {
  const { athletePicker } = await openAsCoach();
  fireEvent.change(statusBox(), { target: { value: 'absent' } });
  fireEvent.change(noteBox(), { target: { value: 'Note about the first athlete' } });

  fireEvent.change(athletePicker, { target: { value: 'athlete-2' } });
  expect(statusBox().value).toBe('present');
  expect(noteBox().value).toBe('');

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({
    action: 'attendance_checkin', class_id: 'class-now', athlete_id: 'athlete-2', status: 'present',
  });
  // Nothing typed for this athlete, so no note goes: the stored one is kept (18A-F5).
  expect(posts[0]).not.toHaveProperty('note');
});

test('WRONGREC-1 12B-F5: a register status and note typed for one class are not sent for another', async () => {
  const { classPicker } = await openAsCoach();
  fireEvent.change(statusBox(), { target: { value: 'absent' } });
  fireEvent.change(noteBox(), { target: { value: 'Note about the first class' } });

  fireEvent.change(classPicker, { target: { value: 'class-later' } });
  expect(statusBox().value).toBe('present');
  expect(noteBox().value).toBe('');

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({ class_id: 'class-later', status: 'present' });
  expect(posts[0]).not.toHaveProperty('note');
});

describe('WRONGREC-1 an answer for the athlete chosen before', () => {
  async function saveThenSwitch(answer: { ok: boolean; error?: string }) {
    const { athletePicker } = await openAsCoach();
    let release: (value: { ok: boolean; error?: string }) => void = () => {};
    heldAnswer = new Promise((resolve) => { release = resolve; });
    fireEvent.change(statusBox(), { target: { value: 'absent' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ athlete_id: 'athlete-1', status: 'absent' });
    fireEvent.change(athletePicker, { target: { value: 'athlete-2' } });
    await act(async () => {
      release(answer);
      await heldAnswer;
    });
  }

  test('WRONGREC-1 a refusal after the switch says so in the ruled words, not as the new athlete\'s', async () => {
    await saveThenSwitch({ ok: false, error: 'Refused for the first athlete' });
    expect(await screen.findByText(
      'Something you submitted for the athlete you were on before did not go through. Go back to them and check.',
    )).toBeInTheDocument();
    expect(screen.queryByText(/Refused for the first athlete/)).toBeNull();
  });

  test('WRONGREC-1 a success after the switch carries nothing read about the athlete before', async () => {
    const { athletePicker } = await openAsCoach();
    let release: (value: Record<string, unknown>) => void = () => {};
    const held = new Promise<Record<string, unknown>>((resolve) => { release = resolve; });
    heldAnswer = held as Promise<{ ok: boolean }>;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    fireEvent.change(athletePicker, { target: { value: 'athlete-2' } });
    await act(async () => {
      release({ ok: true, method: 'walk_in', membership_flags: [{ program_name: 'Youth', status: 'lapsed' }] });
      await held;
    });
    await waitFor(() => expect(posts).toHaveLength(1));
    // Not the walk-in line, not the membership note, and not a plain "saved"
    // that would hide that this answer was a walk-in.
    expect(screen.queryByText(/walk-in/)).toBeNull();
    expect(screen.queryByText(/membership is not active/)).toBeNull();
    expect(screen.queryByText(/Attendance saved\./)).toBeNull();
  });

  test('WRONGREC-1 a plain success after the switch shows nothing under the new athlete', async () => {
    await saveThenSwitch({ ok: true });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(/Attendance saved\./)).toBeNull();
  });
});

// WRONGREC-1 PR b (12B-F2; OVERWATCH: B, 2026-12-10T17:09Z): after a save the
// form keeps showing the mark just stored for that athlete and class, so a
// second press stores the same mark; switching athlete still empties it.
// Since 18A-F5 (OVERWATCH: GO on #2756, condition 1) the saved note counts as
// not changed, so the second press sends the status and leaves the stored note.
describe('WRONGREC-1 PR b a saved register mark stays on screen', () => {
  test('WRONGREC-1 PR b after a save, the status and note stay, and a second press sends the same mark', async () => {
    const { athletePicker } = await openAsCoach();
    fireEvent.change(statusBox(), { target: { value: 'absent' } });
    fireEvent.change(noteBox(), { target: { value: 'Called in sick' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    await screen.findByText('Attendance saved.');
    expect(statusBox().value).toBe('absent');
    expect(noteBox().value).toBe('Called in sick');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toMatchObject({ athlete_id: 'athlete-1', status: 'absent' });
    expect(posts[1]).not.toHaveProperty('note');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false));
    expect(noteBox().value).toBe('Called in sick');

    fireEvent.change(athletePicker, { target: { value: 'athlete-2' } });
    expect(statusBox().value).toBe('present');
    expect(noteBox().value).toBe('');
  });
});
