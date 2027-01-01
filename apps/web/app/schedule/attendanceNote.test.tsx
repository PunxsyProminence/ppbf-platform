/**
 * @jest-environment jsdom
 */

// The staff register's stored note (18A-F5, CLASSEDIT-1 PR c; OVERWATCH: GO on #2756).
// The form shows the stored mark (status and note) when nothing is typed, sends the note only
// when the coach changed it (a box cleared on purpose erases), and after a save counts the
// note as not changed (condition 1). A draft holds only what was touched (condition 2). A lost
// answer keeps the draft (condition 3), reads the register again and says what it shows; a 5xx
// is a lost answer (wave 5). A read that failed while older lists stay says so (Q2 = A).
//
// Pinned on the rendered DOM (jsdom) and the POST bodies. Not seen in a browser.

import '@testing-library/jest-dom';

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

/** Every sound asked for, in order. A sound goes with an answer that it went through, never with the tap. */
const mockSounds: string[] = [];
jest.mock('@/components/useGymSound', () => ({
  ...jest.requireActual('@/components/useGymSound'),
  playGymSound: (voice: string) => { mockSounds.push(voice); return true; },
}));
beforeEach(() => { mockSounds.length = 0; });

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
const GYM_NOON = Date.parse('2026-10-14T16:00:00.000Z');
const CLASS = {
  class_id: 'class-now',
  title: 'Tonight',
  start_at: new Date(GYM_NOON - 10 * MINUTE).toISOString(),
  end_at: new Date(GYM_NOON + 50 * MINUTE).toISOString(),
  location: 'Main Floor',
  capacity: 16,
  coach_account_id: 'account-coach',
  status: 'open',
  registered_count: 1,
};

type Mark = { athlete_id: string; status: 'present' | 'absent' | 'excused'; note?: string };
type Answer = { status: number; body: unknown } | 'lost';

function row(mark: Mark) {
  return {
    attendance_id: `att-${mark.athlete_id}`, class_id: 'class-now', athlete_id: mark.athlete_id, status: mark.status,
    method: 'coach_override', checked_in_at: '2026-10-14T15:55:00.000Z',
    ...(mark.note === undefined ? {} : { note: mark.note }),
  };
}

let posts: Array<Record<string, unknown>> = [];
// The page's clock, moved on by a return to the page so its two-second guard lets the read run.
let clock = GYM_NOON;

/** A fake server holding one register. Answers are the real route's shapes; `answer` overrides. */
function installServer(options: {
  role?: 'coach' | 'organization_admin' | 'athlete';
  register: Mark[];
  answer?: (body: Record<string, unknown>) => Answer | Promise<Answer>;
  readFails?: () => boolean;
  storeOnPost?: boolean;
  /** Called on each schedule read; a promise holds that read's answer, taken when it began. */
  holdRead?: () => Promise<void> | null;
}) {
  const role = options.role ?? 'organization_admin';
  clock = GYM_NOON;
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
  posts = [];
  const register = options.register.map((mark) => ({ ...mark }));
  const json = (payload: unknown, status = 200) =>
    Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(payload) } as Response);
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/pilot/auth/session')) {
      return json({ authenticated: true, role, athlete_id: role === 'athlete' ? 'athlete-1' : null });
    }
    if (url.endsWith('/api/pilot/athletes/list')) {
      return json({ items: [{ athlete_id: 'athlete-1', full_name: 'First Athlete' }, { athlete_id: 'athlete-2', full_name: 'Second Athlete' }] });
    }
    if (url.endsWith('/api/pilot/admin/staff')) return json({ members: [] });
    if (url.split('?')[0].endsWith('/api/pilot/scheduler') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push(body);
      if (options.storeOnPost !== false) {
        const at = register.findIndex((mark) => mark.athlete_id === body.athlete_id);
        const before = at === -1 ? '' : register[at].note ?? '';
        const stored: Mark = {
          athlete_id: String(body.athlete_id),
          status: body.status as Mark['status'],
          note: typeof body.note === 'string' ? body.note.trim() : before,
        };
        if (at === -1) register.push(stored);
        else register[at] = stored;
      }
      const answer = (await options.answer?.(body)) ?? { status: 200, body: { ok: true, method: 'coach_override', recorded: true } };
      if (answer === 'lost') throw new TypeError('Failed to fetch');
      return json(answer.body, answer.status);
    }
    if (url.split('?')[0].endsWith('/api/pilot/scheduler')) {
      if (options.readFails?.()) throw new TypeError('Failed to fetch');
      const snapshot = register.map((mark) => ({ ...mark }));
      const hold = options.holdRead?.();
      if (hold) await hold;
      return json({
        ok: true, role, classes: [CLASS],
        registrations: [{ registration_id: 'r1', class_id: 'class-now', athlete_id: 'athlete-1', requested_by_role: 'coach', parent_reviewed: true, status: 'registered', created_at: '2026-10-01T00:00:00.000Z' }],
        coaching_requests: [],
        attendance: snapshot.map((mark) => row(role === 'athlete' ? { athlete_id: mark.athlete_id, status: mark.status } : mark)),
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as unknown as typeof fetch;
  return { register };
}

afterEach(() => {
  jest.restoreAllMocks();
});

const noteBox = () => screen.getByPlaceholderText('Attendance notes') as HTMLTextAreaElement;
const statusBox = () => screen.getByRole('combobox', { name: 'Mark as' }) as HTMLSelectElement;
const saveButton = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;

async function openStaff() {
  render(<SchedulerPage />);
  await screen.findByText('Class Schedule');
  const classPicker = (await screen.findByRole('combobox', { name: 'Class' })) as HTMLSelectElement;
  await waitFor(() => expect(classPicker.value).toBe('class-now'));
  const athletePicker = screen.getByRole('combobox', { name: 'Athlete to mark' }) as HTMLSelectElement;
  await waitFor(() => expect(athletePicker.value).toBe('athlete-1'));
  return { athletePicker };
}

async function save() {
  await act(async () => {
    fireEvent.click(saveButton());
  });
  await waitFor(() => expect(saveButton().disabled).toBe(false));
}

/** Reads the schedule again, as a return to the page does. */
async function reread() {
  clock += 5000;
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
}

describe('18A-F5: the stored note is shown and kept', () => {
  test('the form opens on the stored status and note', async () => {
    installServer({ register: [{ athlete_id: 'athlete-1', status: 'excused', note: 'Called in sick' }] });
    await openStaff();
    expect(statusBox().value).toBe('excused');
    expect(noteBox().value).toBe('Called in sick');
  });

  test('an untouched press sends the stored status and no note, so the note is kept', async () => {
    const server = installServer({ register: [{ athlete_id: 'athlete-1', status: 'excused', note: 'Called in sick' }] });
    await openStaff();
    await save();
    expect(posts[0]).toMatchObject({ action: 'attendance_checkin', athlete_id: 'athlete-1', status: 'excused' });
    expect(posts[0]).not.toHaveProperty('note');
    expect(server.register[0].note).toBe('Called in sick');
    expect(mockSounds).toEqual(['chalk']);
  });

  test('a box cleared on purpose sends an empty note, which erases', async () => {
    installServer({ register: [{ athlete_id: 'athlete-1', status: 'present', note: 'Late again' }] });
    await openStaff();
    fireEvent.change(noteBox(), { target: { value: '' } });
    await save();
    expect(posts[0]).toMatchObject({ athlete_id: 'athlete-1', note: '' });
  });

  test('another athlete, with no row, opens on Present and an empty note', async () => {
    installServer({ register: [{ athlete_id: 'athlete-1', status: 'absent', note: 'Away' }] });
    const { athletePicker } = await openStaff();
    fireEvent.change(athletePicker, { target: { value: 'athlete-2' } });
    expect(statusBox().value).toBe('present');
    expect(noteBox().value).toBe('');
  });

  test('a coach beyond reach is sent no note, and sees none', async () => {
    // registerOnlyAttendance (route.ts) sends note: '' for an athlete beyond reach.
    installServer({ role: 'coach', register: [{ athlete_id: 'athlete-1', status: 'absent', note: '' }] });
    await openStaff();
    expect(noteBox().value).toBe('');
    expect(statusBox().value).toBe('absent');
  });

  test('a family has no note box and no note', async () => {
    installServer({ role: 'athlete', register: [{ athlete_id: 'athlete-1', status: 'present', note: 'Staff only words' }] });
    render(<SchedulerPage />);
    await screen.findByText('Class Schedule');
    expect(screen.queryByPlaceholderText('Attendance notes')).not.toBeInTheDocument();
    expect(screen.queryByText('Staff only words')).not.toBeInTheDocument();
  });
});

describe('GO conditions on #2756', () => {
  test('1: after a save the note counts as not changed: the next press sends none, and a note written since shows', async () => {
    const server = installServer({ register: [{ athlete_id: 'athlete-1', status: 'present', note: '' }] });
    await openStaff();
    fireEvent.change(noteBox(), { target: { value: 'Hurt wrist' } });
    await save();
    expect(posts[0]).toMatchObject({ note: 'Hurt wrist' });
    expect(noteBox().value).toBe('Hurt wrist');

    // Another coach writes a note; the next read shows it, and a press sends no old note over it.
    server.register[0].note = 'Wrist checked by the office';
    await reread();
    await waitFor(() => expect(noteBox().value).toBe('Wrist checked by the office'));
    await save();
    expect(posts[1]).not.toHaveProperty('note');
    expect(server.register[0].note).toBe('Wrist checked by the office');
  });

  test('1: more typed while the save ran stays changed and is sent next', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let first = true;
    installServer({
      register: [],
      answer: async () => {
        if (first) {
          first = false;
          await held;
        }
        return { status: 200, body: { ok: true, method: 'coach_override', recorded: true } };
      },
    });
    await openStaff();
    fireEvent.change(noteBox(), { target: { value: 'Hurt' } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    fireEvent.change(noteBox(), { target: { value: 'Hurt wrist, iced' } });
    await act(async () => {
      release();
      await held;
    });
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(noteBox().value).toBe('Hurt wrist, iced');
    await save();
    expect(posts[1]).toMatchObject({ note: 'Hurt wrist, iced' });
  });

  test('2: typing a note does not freeze the status: the select follows a stored change', async () => {
    const server = installServer({ register: [{ athlete_id: 'athlete-1', status: 'present', note: '' }] });
    await openStaff();
    fireEvent.change(noteBox(), { target: { value: 'Typing' } });
    server.register[0].status = 'excused';
    await reread();
    await waitFor(() => expect(statusBox().value).toBe('excused'));
    expect(noteBox().value).toBe('Typing');
  });

  test('2: touching the status does not freeze the note: the box follows a stored change', async () => {
    const server = installServer({ register: [{ athlete_id: 'athlete-1', status: 'present', note: 'Old' }] });
    await openStaff();
    fireEvent.change(statusBox(), { target: { value: 'absent' } });
    server.register[0].note = 'New from the office';
    await reread();
    await waitFor(() => expect(noteBox().value).toBe('New from the office'));
    expect(statusBox().value).toBe('absent');
    await save();
    expect(posts[0]).not.toHaveProperty('note');
  });

  test('3: a lost answer keeps the draft and its changed note, so the next press sends the same', async () => {
    let lose = true;
    installServer({ register: [], storeOnPost: false, answer: () => (lose ? 'lost' : { status: 200, body: { ok: true, method: 'coach_override', recorded: true } }) });
    await openStaff();
    fireEvent.change(statusBox(), { target: { value: 'absent' } });
    fireEvent.change(noteBox(), { target: { value: 'Away' } });
    await save();
    expect(await screen.findByText('The register was read again: it does not show this mark yet. Check it before saving again.')).toBeInTheDocument();
    expect(noteBox().value).toBe('Away');
    lose = false;
    await save();
    expect(posts[1]).toMatchObject({ status: 'absent', note: 'Away' });
  });
});

describe('an older read never puts the old mark back (OVERWATCH on #2756, item 1)', () => {
  test('a read begun before the save that answers after it is dropped: the form keeps the saved mark', async () => {
    const held: Array<() => void> = [];
    let holding = false;
    installServer({
      register: [{ athlete_id: 'athlete-1', status: 'present', note: '' }],
      holdRead: () => (holding ? new Promise<void>((resolve) => { held.push(resolve); }) : null),
    });
    await openStaff();
    // A return to the page starts a read; it holds the register as it was (Present).
    holding = true;
    await reread();
    await waitFor(() => expect(held).toHaveLength(1));
    // The coach marks Absent; the save answers, and the read after it is held too.
    fireEvent.change(statusBox(), { target: { value: 'absent' } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    await waitFor(() => expect(held.length).toBeGreaterThanOrEqual(2));
    holding = false;
    expect(statusBox().value).toBe('absent');
    // The older read answers first, then the newer one.
    await act(async () => {
      held[0]();
    });
    expect(statusBox().value).toBe('absent');
    await act(async () => {
      for (const resolve of held.slice(1)) resolve();
    });
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(statusBox().value).toBe('absent');
    await save();
    expect(posts[1]).toMatchObject({ status: 'absent' });
  });

  test('an older read answering last, after the read after a lost answer failed, is dropped: the form still says it may be out of date', async () => {
    let release!: () => void;
    let holding = false;
    let posted = false;
    installServer({
      register: [{ athlete_id: 'athlete-1', status: 'present', note: 'Old' }],
      holdRead: () => (holding ? new Promise<void>((resolve) => { release = resolve; holding = false; }) : null),
      readFails: () => posted,
      answer: () => {
        posted = true;
        return 'lost';
      },
    });
    await openStaff();
    holding = true;
    await reread();
    await waitFor(() => expect(holding).toBe(false));
    fireEvent.change(noteBox(), { target: { value: 'Hurt wrist' } });
    await save();
    expect(await screen.findByText('Not known whether the mark was saved: the register could not be read again. Check it before saving again.')).toBeInTheDocument();
    // The read begun before the press now answers with the register as it was.
    await act(async () => {
      release();
    });
    expect(screen.getByText('The schedule could not be read again, so this mark and note may be out of date.')).toBeInTheDocument();
    expect(noteBox().value).toBe('Hurt wrist');
  });
});

describe('a lost answer or a 5xx is not known (wave 5; Q1 = A)', () => {
  test.each([
    ['a dropped connection', 'lost' as Answer],
    ['the app\'s own 500', { status: 500, body: { error: 'Internal server error' } } as Answer],
    ['a gateway page', { status: 502, body: '<html>' } as Answer],
  ])('%s that landed: read again, the register shows this mark', async (_name, answer) => {
    installServer({ register: [], answer: () => answer });
    await openStaff();
    fireEvent.change(noteBox(), { target: { value: 'Landed' } });
    await save();
    expect(await screen.findByText('The register was read again: it shows this mark.')).toBeInTheDocument();
    expect(screen.queryByText('Internal server error')).not.toBeInTheDocument();
    expect(screen.queryByText(/did not go through/)).not.toBeInTheDocument();
    expect(mockSounds).toEqual([]);
  });

  test('a lost answer whose read fails too: not known, check the register; the form and list say they may be out of date', async () => {
    let posted = false;
    installServer({
      register: [],
      answer: () => {
        posted = true;
        return 'lost';
      },
      readFails: () => posted,
    });
    await openStaff();
    await save();
    expect(await screen.findByText('Not known whether the mark was saved: the register could not be read again. Check it before saving again.')).toBeInTheDocument();
    expect(screen.getByText('The schedule could not be read again, so this mark and note may be out of date.')).toBeInTheDocument();
    expect(screen.getByText('The schedule could not be read again, so these records may be out of date.')).toBeInTheDocument();
    expect(screen.queryByText('No registration or attendance records visible for your role.')).not.toBeInTheDocument();
  });

  test('a lost answer after the coach moved to another athlete says it is not known for the one before', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    installServer({
      register: [],
      answer: async () => {
        await held;
        return { status: 502, body: '<html>' };
      },
    });
    const { athletePicker } = await openStaff();
    fireEvent.change(noteBox(), { target: { value: 'For the first athlete' } });
    await act(async () => {
      fireEvent.click(saveButton());
    });
    fireEvent.change(athletePicker, { target: { value: 'athlete-2' } });
    await act(async () => {
      release();
      await held;
    });
    expect(await screen.findByText('Not known whether the mark for the athlete you were on before was saved. Go back to them and check.')).toBeInTheDocument();
    expect(screen.queryByText(/did not go through/)).not.toBeInTheDocument();
    expect(screen.queryByText(/The register was read again/)).not.toBeInTheDocument();
    expect(noteBox().value).toBe('');
  });

  test('a mark that lands after the coach moved to another athlete makes no sound: nothing on screen is about it', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    installServer({
      register: [],
      answer: async () => {
        await held;
        return { status: 200, body: { ok: true, method: 'coach_override', recorded: true } };
      },
    });
    const { athletePicker } = await openStaff();
    await act(async () => {
      fireEvent.click(saveButton());
    });
    fireEvent.change(athletePicker, { target: { value: 'athlete-2' } });
    await act(async () => {
      release();
      await held;
    });
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(posts).toHaveLength(1);
    expect(mockSounds).toEqual([]);
  });

  test('a 4xx is a refusal: the server words show, not "not known"', async () => {
    installServer({ register: [], storeOnPost: false, answer: () => ({ status: 400, body: { error: 'This class was cancelled.' } }) });
    await openStaff();
    await save();
    expect(await screen.findByText('This class was cancelled.')).toBeInTheDocument();
    expect(screen.queryByText(/Not known whether the mark was saved/)).not.toBeInTheDocument();
  });
});
