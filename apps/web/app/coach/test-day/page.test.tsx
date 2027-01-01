/**
 * @jest-environment jsdom
 */

/*
 * The test-day screen (OD-2026-10-17-026). The route decides who may record for whom
 * (route.test.ts, testDay.pg.test.ts). Pinned here: only the athletes the route will record for
 * are offered; a blank box sends nothing and an all-blank athlete is left off; a non-number or an
 * out-of-bounds box is caught before anything is sent, naming the athlete; the save key is kept
 * from the first press until the server answers 2xx (even across edits), a 409 clears the form (but not the one that says the sign-in changed),
 * and a refusal drops the key only when no earlier press went unanswered; a confirmed save clears
 * the boxes; a refusal says nothing from this press was saved, an unknown outcome never does;
 * cells an earlier press saved are named.
 */

import { createHash, webcrypto } from 'node:crypto';
import { TextEncoder as NodeTextEncoder } from 'node:util';

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import TestDayPage from './page';
import { gymDayIso } from '@/src/lib/gymTime';
import { announceSessionChange } from '@/src/lib/sessionChanged';

/** Every sound asked for, in order. A sound goes with an answer that it went through, never with the tap. */
const mockSounds: string[] = [];
jest.mock('@/components/useGymSound', () => ({
  ...jest.requireActual('@/components/useGymSound'),
  playGymSound: (voice: string) => { mockSounds.push(voice); return true; },
}));
beforeEach(() => { mockSounds.length = 0; });

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

const ROSTER = [
  { athlete_id: 'ath-1', full_name: 'Ana Boxer' },
  { athlete_id: 'ath-2', full_name: 'Ben Boxer' },
  { athlete_id: 'ath-3', full_name: 'Not Yours' },
];

function respond(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

let saveAnswers: Array<Response | Error>;
// Who POST /api/pilot/auth/session says is signed in.
let signedIn: Record<string, unknown>;
const COACH_A = { authenticated: true, account_id: 'coach-a@example.com', organization_id: 'gym-1' };
const COACH_B = { ...COACH_A, account_id: 'coach-b@example.com' };
const STORE = `ppbf.testDay.pendingSave:${createHash('sha256').update(JSON.stringify(['gym-1', 'coach-a@example.com'])).digest('hex')}`;
// jsdom has neither: a secure page in a browser has both.
const setSubtle = (subtle: unknown) => Object.defineProperty(globalThis.crypto, 'subtle', { value: subtle, configurable: true });
// Answers at once, so a render's act() sees it; the hash is Node's own.
const HASHING = {
  digest: async (name: string, data: Uint8Array) => {
    if (name !== 'SHA-256') throw new Error('unexpected hash');
    return new Uint8Array(createHash('sha256').update(Buffer.from(data)).digest()).buffer;
  },
};
globalThis.TextEncoder ??= NodeTextEncoder as unknown as typeof TextEncoder;
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: { randomUUID: () => webcrypto.randomUUID() }, configurable: true });
let fetchMock: jest.Mock;
// What GET /api/pilot/scheduler answers ("Whose numbers", lane 6C7): a schedule with no class
// unless a test sets one.
const NO_CLASSES = { ok: true, classes: [], registrations: [], coaching_requests: [], attendance: [] };
let schedulerAnswer: (url: string) => Response | Promise<Response>;

beforeEach(() => {
  window.sessionStorage.clear();
  saveAnswers = [];
  signedIn = COACH_A;
  setSubtle(HASHING);
  schedulerAnswer = () => respond(200, NO_CLASSES);
  fetchMock = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/pilot/auth/session')) {
      // The route has only POST, and answers from the cookie.
      return init?.method === 'POST' && init.credentials === 'include' ? respond(200, signedIn) : respond(405, {});
    }
    if (url.includes('/api/pilot/scheduler')) {
      if (init?.method && init.method !== 'GET') throw new Error('Test Day never writes to the scheduler');
      return schedulerAnswer(url);
    }
    if (url.includes('/api/pilot/coach/test-day')) {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.action === 'accessible_athletes') return rosterAnswer(body);
      const next = saveAnswers.shift();
      if (next instanceof Error) throw next;
      return next ?? respond(201, { ok: true, written: 1, already_saved: 0, earlier_not_on_form: [] });
    }
    return respond(404, {});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

const asksRoster = (init?: RequestInit) => String(init?.body ?? '').includes('accessible_athletes');
// The route's own rule: a roster only for the account and gym signed in when it is asked.
function rosterAnswer(body: Record<string, unknown>, athletes: unknown[] = ROSTER.slice(0, 2)): Response {
  const now = signedIn as Partial<typeof COACH_A>;
  return body.expected_account_id === now.account_id && body.expected_organization_id === now.organization_id
    ? respond(200, { ok: true, athletes, max_rows: 100 })
    : respond(409, { error: 'The signed-in account changed, so nothing from this press was saved.', code: 'TEST_DAY_SIGN_IN_CHANGED' });
}

async function renderPage() {
  await act(async () => {
    render(<TestDayPage />);
  });
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function pressSave() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save test day' }));
  });
}

function saves(): Array<Record<string, unknown>> {
  return fetchMock.mock.calls
    .filter(([url, init]) => String(url).includes('/api/pilot/coach/test-day')
      && JSON.parse(String((init as RequestInit).body)).action === undefined)
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

test('offers the athletes the route answers for this account and gym, and asks no wider list', async () => {
  await renderPage();
  const asked = fetchMock.mock.calls.filter(([, init]) => asksRoster(init as RequestInit));
  expect(asked).toHaveLength(1);
  expect(JSON.parse(String((asked[0][1] as RequestInit).body)))
    .toEqual({ action: 'accessible_athletes', expected_organization_id: 'gym-1', expected_account_id: 'coach-a@example.com' });
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/pilot/athletes/list'))).toBe(false);
  expect(screen.getByText('Ana Boxer')).toBeTruthy();
  expect(screen.getByText('Ben Boxer')).toBeTruthy();
  expect(screen.queryByText('Not Yours')).toBeNull();
});

test('a roster that cannot be read is never shown as "no athletes"', async () => {
  const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
  fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => (
    asksRoster(init) ? respond(500, {}) : answered(input, init)));
  await renderPage();
  expect(screen.getByRole('alert').textContent).toMatch(/roster could not be loaded/);
  expect(screen.queryByText(/No athletes/)).toBeNull();
});

test('a blank box sends nothing and an all-blank athlete is left off', async () => {
  await renderPage();
  type('Ana Boxer: Height (cm)', '151.4');
  type('Ana Boxer: Shuttle level', '7');
  type('Ana Boxer: Shuttle number', '4');
  await pressSave();
  const [body] = saves();
  expect(body.rows).toEqual([{ athlete_id: 'ath-1', height_cm: 151.4, shuttle_level: 7, shuttle_number: 4 }]);
  expect(body.administered_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(typeof body.request_key).toBe('string');
});

test('a typed non-number is caught on the screen and nothing is sent', async () => {
  await renderPage();
  type('Ben Boxer: CMJ (cm)', '31,5');
  await pressSave();
  expect(screen.getByRole('alert').textContent).toBe('Ben Boxer: CMJ (cm) "31,5" is not a number. Nothing was sent.');
  expect(saves()).toHaveLength(0);
});

test('nothing filled in sends nothing', async () => {
  await renderPage();
  await pressSave();
  expect(screen.getByRole('alert').textContent).toBe('Fill in at least one box first.');
  expect(saves()).toHaveLength(0);
});

test('a retry after a lost reply reuses the key, never claims "not saved", and a confirmed save clears the boxes', async () => {
  saveAnswers = [new Error('network'), respond(201, { ok: true, written: 1, already_saved: 0, earlier_not_on_form: [] })];
  await renderPage();
  type('Ana Boxer: Height (cm)', '151.4');
  await pressSave();
  expect(screen.getByRole('alert').textContent).toMatch(/may or may not have saved/);
  expect(screen.getByRole('alert').textContent).not.toMatch(/Nothing was saved/);
  expect(mockSounds).toEqual([]);
  await pressSave();
  expect(screen.getByRole('status').textContent).toMatch(/saved: 1 result\./);
  expect(mockSounds).toEqual(['stamp']);
  expect((screen.getByLabelText('Ana Boxer: Height (cm)') as HTMLInputElement).value).toBe('');
  const [first, second] = saves();
  expect(second.request_key).toBe(first.request_key);
});

test('an edited form after a lost reply is still the same save, so nothing is saved twice', async () => {
  saveAnswers = [respond(502, {}), respond(201, { ok: true, written: 1, already_saved: 1, earlier_not_on_form: [] })];
  await renderPage();
  type('Ana Boxer: Height (cm)', '151.4');
  await pressSave();
  type('Ben Boxer: Broad jump (cm)', '160.2');
  await pressSave();
  const [first, second] = saves();
  expect(second.request_key).toBe(first.request_key);
  expect(second.rows).toHaveLength(2);
});

test('a refusal says nothing was saved, in the server\'s words, and the next press is a new save', async () => {
  saveAnswers = [respond(400, { error: 'The shuttle level must be a whole number from 1 to 21.' })];
  await renderPage();
  type('Ana Boxer: Shuttle level', '21');
  type('Ana Boxer: Shuttle number', '1');
  await pressSave();
  expect(screen.getByRole('alert').textContent).toBe('The shuttle level must be a whole number from 1 to 21.');
  type('Ana Boxer: Shuttle level', '20');
  await pressSave();
  const [first, second] = saves();
  expect(second.request_key).not.toBe(first.request_key);
});

test('cells an earlier press saved that this form no longer carries are named', async () => {
  saveAnswers = [respond(201, {
    ok: true,
    written: 0,
    already_saved: 2,
    earlier_not_on_form: [{ athlete_id: 'ath-1', measure: 'ppbf-jump-cmj-height' }],
  })];
  await renderPage();
  type('Ana Boxer: Height (cm)', '151.4');
  await pressSave();
  const status = screen.getByRole('status').textContent ?? '';
  expect(status).toMatch(/saved: 2 results \(2 of them from an earlier press\)\./);
  expect(status).toMatch(/Ana Boxer: CMJ/);
});

test('an out-of-bounds box is caught on the screen, naming the athlete and the box', async () => {
  await renderPage();
  for (const [label, typed, words] of [
    ['Ana Boxer: Height (cm)', '15', 'must be 50 to 250 cm'],
    ['Ana Boxer: CMJ (cm)', '0', 'must be more than 0 and under 500 cm'],
    ['Ana Boxer: Broad jump (cm)', '1720', 'must be more than 0 and under 500 cm'],
  ] as const) {
    type(label, typed);
    await pressSave();
    expect(screen.getByRole('alert').textContent).toBe(`${label} "${typed}" ${words}. Nothing was sent.`);
    type(label, '');
  }
  type('Ben Boxer: Shuttle level', '7.5');
  type('Ben Boxer: Shuttle number', '3');
  await pressSave();
  expect(screen.getByRole('alert').textContent).toBe('Ben Boxer: Shuttle level "7.5" must be a whole number from 1 to 21. Nothing was sent.');
  type('Ben Boxer: Shuttle level', '22');
  await pressSave();
  expect(screen.getByRole('alert').textContent).toMatch(/Shuttle level "22" must be a whole number from 1 to 21/);
  type('Ben Boxer: Shuttle level', '7');
  type('Ben Boxer: Shuttle number', '17');
  await pressSave();
  expect(screen.getByRole('alert').textContent).toMatch(/Shuttle number "17" must be a whole number from 1 to 16/);
  type('Ben Boxer: Shuttle number', '');
  await pressSave();
  expect(screen.getByRole('alert').textContent).toBe('Ben Boxer: enter both the shuttle level and the shuttle number, or neither. Nothing was sent.');
  expect(saves()).toHaveLength(0);
});

test('an empty test date is refused on the screen', async () => {
  await renderPage();
  fireEvent.change(screen.getByLabelText('Test date'), { target: { value: '' } });
  type('Ana Boxer: Height (cm)', '151.4');
  await pressSave();
  expect(screen.getByRole('alert').textContent).toBe('Choose the test date first. Nothing was sent.');
  expect(saves()).toHaveLength(0);
});

test('a refusal after an unanswered press keeps the key, so the retry stays one save', async () => {
  saveAnswers = [
    new Error('network'),
    respond(401, { error: 'Unauthorized' }),
    respond(201, { ok: true, written: 0, already_saved: 1, earlier_not_on_form: [] }),
  ];
  await renderPage();
  type('Ana Boxer: Height (cm)', '151.4');
  await pressSave();
  await pressSave();
  await pressSave();
  const keys = saves().map((body) => body.request_key);
  expect(new Set(keys).size).toBe(1);
});

test('"already recorded with different numbers" clears the boxes and the next press is a new save', async () => {
  saveAnswers = [
    new Error('network'),
    respond(409, { error: 'This save was already recorded with different numbers. The first numbers are kept, and nothing from this attempt was saved.' }),
  ];
  await renderPage();
  type('Ana Boxer: Height (cm)', '151.4');
  await pressSave();
  type('Ana Boxer: Height (cm)', '152.4');
  await pressSave();
  expect(screen.getByRole('alert').textContent).toMatch(/first numbers are kept/);
  expect((screen.getByLabelText('Ana Boxer: Height (cm)') as HTMLInputElement).value).toBe('');
  type('Ben Boxer: Height (cm)', '140.0');
  await pressSave();
  const keys = saves().map((body) => body.request_key);
  expect(keys[2]).not.toBe(keys[0]);
});

test('a roster whose access check fails is never shown as "no athletes"', async () => {
  const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
  fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => (
    String(input).includes('/api/pilot/coach/test-day') ? respond(500, {}) : answered(input, init)));
  await renderPage();
  expect(screen.getByRole('alert').textContent).toMatch(/roster could not be loaded/);
  expect(screen.queryByText(/No athletes/)).toBeNull();
});

test('a second press while saving sends nothing more', async () => {
  let release: (response: Response) => void = () => {};
  saveAnswers = [];
  const original = fetchMock.getMockImplementation();
  fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
    if (String(input).includes('/api/pilot/auth/session')) return respond(200, signedIn);
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (String(input).includes('/api/pilot/coach/test-day') && body.action === undefined) {
      return new Promise<Response>((resolve) => { release = resolve; });
    }
    return original!(input, init);
  });
  await renderPage();
  type('Ana Boxer: Height (cm)', '151.4');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save test day' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Saving…' }));
  });
  expect(saves()).toHaveLength(1);
  await act(async () => {
    release(respond(201, { ok: true, written: 1, already_saved: 0, earlier_not_on_form: [] }));
  });
});

test('two athletes with the same name are told apart', async () => {
  fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
    if (String(input).includes('/api/pilot/auth/session')) return respond(200, signedIn);
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (body.action === 'accessible_athletes') {
      return rosterAnswer(body, [{ athlete_id: 'ath-1001', full_name: 'Sam Lee' }, { athlete_id: 'ath-2002', full_name: 'Sam Lee' }]);
    }
    return respond(404, {});
  });
  await renderPage();
  expect(screen.getByLabelText('Sam Lee (1001): Height (cm)')).toBeTruthy();
  expect(screen.getByLabelText('Sam Lee (2002): Height (cm)')).toBeTruthy();
});

test('the saved line names the test date', async () => {
  await renderPage();
  fireEvent.change(screen.getByLabelText('Test date'), { target: { value: '2026-10-03' } });
  type('Ana Boxer: Height (cm)', '151.4');
  await pressSave();
  expect(screen.getByRole('status').textContent).toMatch(/^Test day for 10\/3\/2026 saved: 1 result\./);
  expect(saves()[0].administered_on).toBe('2026-10-03');
});

test('centimetres are rounded as the server rounds them before the bounds are checked', async () => {
  await renderPage();
  type('Ana Boxer: CMJ (cm)', '0.04');
  await pressSave();
  expect(screen.getByRole('alert').textContent).toMatch(/CMJ \(cm\) "0\.04" must be more than 0/);
  type('Ana Boxer: CMJ (cm)', '31.46');
  await pressSave();
  expect(saves()[0].rows).toEqual([{ athlete_id: 'ath-1', cmj_cm: 31.5 }]);
});

test('more than 100 athletes in one save is refused before sending', async () => {
  const many = Array.from({ length: 101 }, (_, i) => ({ athlete_id: `ath-m${i}`, full_name: `Athlete ${i}` }));
  fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
    if (String(input).includes('/api/pilot/auth/session')) return respond(200, signedIn);
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (body.action === 'accessible_athletes') return rosterAnswer(body, many);
    return respond(201, { ok: true, written: 1, already_saved: 0, earlier_not_on_form: [] });
  });
  await renderPage();
  // One query, then every athlete's first box (Height): five boxes per card.
  const boxes = screen.getAllByRole('textbox');
  for (let i = 0; i < boxes.length; i += 5) fireEvent.change(boxes[i], { target: { value: '150' } });
  await pressSave();
  expect(screen.getByRole('alert').textContent).toBe('At most 100 athletes per save; save this group in two parts. Nothing was sent.');
  expect(saves()).toHaveLength(0);
}, 30_000);

test('an unanswered press is still the same save after the page is opened again in this tab', async () => {
  saveAnswers = [new Error('network'), respond(201, { ok: true, written: 0, already_saved: 1, earlier_not_on_form: [] })];
  let first: ReturnType<typeof render> | null = null;
  await act(async () => {
    first = render(<TestDayPage />);
  });
  type('Ana Boxer: Height (cm)', '151.4');
  await pressSave();
  first!.unmount();
  await renderPage();
  type('Ana Boxer: Height (cm)', '151.4');
  await pressSave();
  const [a, b] = saves();
  expect(b.request_key).toBe(a.request_key);
  // Settled: the stored key is gone.
  expect(window.sessionStorage.getItem(STORE)).toBeNull();
});

/*
 * ONE KEY, ONE TEST DATE (25D-F8). The server's save ids are made from the key and not the date
 * (testDay.ts cellKey, saveEntityId), so a key carried to another date is answered from the first
 * date's save. What the page sends is what decides it, so that is what is pinned.
 */
describe('the save key belongs to one test date', () => {
  const pickDate = (value: string) => fireEvent.change(screen.getByLabelText('Test date'), { target: { value } });
  const line = () => screen.getByTestId('unanswered-line').textContent;
  const sent = () => saves().map((body) => ({ date: body.administered_on, key: body.request_key }));

  test('a retry after the test date changed is a new save for the new date, and retries of that one keep its key', async () => {
    saveAnswers = [new Error('network'), new Error('network')];
    await renderPage();
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    pickDate('2026-09-02');
    await pressSave();
    await pressSave();
    const [first, second, third] = sent();
    expect([first.date, second.date, third.date]).toEqual(['2026-09-01', '2026-09-02', '2026-09-02']);
    expect(second.key).not.toBe(first.key);
    expect(third.key).toBe(second.key);
    // The first date's press is still unanswered, so the page still says it may be there too.
    expect(screen.getByRole('status').textContent).toMatch(/saved: 1 result\.$/);
    expect(line()).toMatch(/^An earlier press for 0?9\/0?1\/2026 got no answer and may have saved\. To finish it, choose that test date/);
  });

  test.each([
    ['refused', () => respond(400, { error: 'No.' })],
    ['signed out', () => respond(401, { error: 'Unauthorized' })],
    ['unanswered', () => new Error('network')],
    ['saved', () => respond(201, { ok: true, written: 1, already_saved: 0, earlier_not_on_form: [] })],
    ['a conflict', () => respond(409, { error: 'Other numbers.' })],
  ])('going back to an unanswered date after a press on another date (%s) is still the first save', async (_word, answer) => {
    saveAnswers = [new Error('network'), answer()];
    await renderPage();
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    pickDate('2026-09-02');
    await pressSave();
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    const [first, second, third] = sent();
    expect(second.key).not.toBe(first.key);
    expect(third).toEqual(first);
  });

  test('the new date does not inherit "went unanswered": a refusal on it drops its key and leaves the first date\'s', async () => {
    saveAnswers = [new Error('network'), respond(400, { error: 'No.' })];
    await renderPage();
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    pickDate('2026-09-02');
    await pressSave();
    expect(JSON.parse(window.sessionStorage.getItem(STORE) ?? 'null'))
      .toEqual({ '2026-09-01': { key: sent()[0].key, uncertain: true, press: expect.any(String) } });
  });

  test('a date changed and put back before the retry is still the same save', async () => {
    saveAnswers = [new Error('network')];
    await renderPage();
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    expect(screen.getByRole('alert').textContent).toMatch(/a retry with the same test date is the same save/);
    pickDate('2026-09-02');
    pickDate('2026-09-01');
    await pressSave();
    const [first, second] = sent();
    expect(second).toEqual(first);
  });

  test('after the page is opened again, the key is reused for its own date and not for another', async () => {
    saveAnswers = [new Error('network'), new Error('network')];
    const first = render(<TestDayPage />);
    await act(async () => {});
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    first.unmount();
    const second = render(<TestDayPage />);
    await act(async () => {});
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    second.unmount();
    await renderPage();
    pickDate('2026-09-02');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    const [a, b, c] = sent();
    expect(b.key).toBe(a.key);
    expect(c.key).not.toBe(a.key);
  });

  test('a press cut off by a reload counts as unanswered: a refusal keeps its key, and another date names it', async () => {
    const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    let hang = true;
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => (
      hang && String(init?.body ?? '').includes('request_key') ? new Promise<Response>(() => {}) : answered(input, init)));
    const first = render(<TestDayPage />);
    await act(async () => {});
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    first.unmount();
    hang = false;
    saveAnswers = [respond(401, { error: 'Unauthorized' })];
    await renderPage();
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    pickDate('2026-09-02');
    await pressSave();
    expect(line()).toMatch(/An earlier press for 0?9\/0?1\/2026 got no answer/);
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    const [cut, refused, , again] = sent();
    expect(refused).toEqual(cut);
    expect(again).toEqual(cut);
    // Everything is settled, so no earlier press is named on any date.
    pickDate('2026-09-03');
    expect(line()).toBe('');
  });

  test('after a reload the box opens on the unanswered date, the line shows before any press, and the retry saves nothing on today', async () => {
    saveAnswers = [new Error('network')];
    const first = render(<TestDayPage />);
    await act(async () => {});
    expect((screen.getByLabelText('Test date') as HTMLInputElement).value).toBe(gymDayIso());
    expect(line()).toBe('');
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    first.unmount();
    await renderPage();
    expect((screen.getByLabelText('Test date') as HTMLInputElement).value).toBe('2026-09-01');
    expect(sent()).toHaveLength(1);
    expect(line()).toMatch(/^The test date is set to 0?9\/0?1\/2026\. An earlier press for it got no answer and may have saved\./);
    expect(line()).toMatch(/For another day, or if this date was a mistake, change the test date first\.$/);
    // The coach picks no date: the retry is the held save, never a second one on today.
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    const [a, b] = sent();
    expect(b).toEqual(a);
    expect(sent()).toHaveLength(2);
    // Finished, but the box is still on the past date: the page goes on saying so until the coach picks one.
    expect(line()).toMatch(/^The test date is still set to 0?9\/0?1\/2026\. For another day, change the test date first\.$/);
    pickDate(String(gymDayIso()));
    expect(line()).toBe('');
  });

  test('two unanswered dates are both named', async () => {
    saveAnswers = [new Error('network'), new Error('network')];
    await renderPage();
    type('Ana Boxer: Height (cm)', '151.4');
    pickDate('2026-09-01');
    await pressSave();
    pickDate('2026-09-02');
    await pressSave();
    pickDate('2026-09-03');
    expect(line()).toMatch(/0?9\/0?1\/2026, 0?9\/0?2\/2026 got no answer .* choose each of those test dates/);
    expect(line()).toMatch(/If you chose that date by mistake, do not save on it again\.$/);
  });

  test('a conflict on the date the page opened on names that date, and the page still says the box is set to it', async () => {
    window.sessionStorage.setItem(STORE, JSON.stringify({ '2026-09-01': { key: 'key-a', uncertain: true } }));
    saveAnswers = [respond(409, { error: 'Other numbers.' })];
    await renderPage();
    type('Ana Boxer: Height (cm)', '152.4');
    await pressSave();
    expect(screen.getByRole('alert').textContent).toMatch(/enter only the missing boxes for 0?9\/0?1\/2026 again\.$/);
    expect(line()).toMatch(/^The test date is still set to 0?9\/0?1\/2026\./);
  });

  test.each([['2999-01-01', '', /^▲Check the date on this device/], ['1999-12-31', gymDayIso(), /^$/]])('a date the server never records (%s) is caught on the screen, and is not opened on', async (day, opensOn, says) => {
    window.sessionStorage.setItem(STORE, JSON.stringify({ [day]: { key: 'old-key', uncertain: true } }));
    await renderPage();
    expect((screen.getByLabelText('Test date') as HTMLInputElement).value).toBe(opensOn);
    expect(line()).toMatch(says);
    pickDate(day);
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    expect(screen.getByRole('alert').textContent).toBe('The test date must be from the year 2000 up to today. Nothing was sent.');
    expect(sent()).toHaveLength(0);
  });

  test('a device clock that moves back and is put right never loses an unanswered key', async () => {
    const clock = (day: string) => jest.useFakeTimers({ now: new Date(`${day}T16:00:00Z`), advanceTimers: true });
    const reopen = async () => {
      const page = render(<TestDayPage />);
      await act(async () => {});
      return page;
    };
    try {
      clock('2026-09-10');
      saveAnswers = [new Error('network')];
      let page = await reopen();
      type('Ana Boxer: Height (cm)', '151.4');
      await pressSave();
      page.unmount();
      clock('2026-09-08');
      page = await reopen();
      // The clock is in doubt: the page says so before any press, and offers no date of its own.
      expect((screen.getByLabelText('Test date') as HTMLInputElement).value).toBe('');
      expect(line()).toMatch(/This device says today is 0?9\/0?8\/2026, but an earlier press for 0?9\/10\/2026 got no answer and may have saved\./);
      type('Ben Boxer: Height (cm)', '140');
      await pressSave();
      expect(screen.getByRole('alert').textContent).toBe('Choose the test date first. Nothing was sent.');
      expect(sent()).toHaveLength(1);
      // Only a date the coach picks is sent.
      pickDate('2026-09-08');
      await pressSave();
      expect(sent()).toHaveLength(2);
      page.unmount();
      clock('2026-09-10');
      await reopen();
      expect((screen.getByLabelText('Test date') as HTMLInputElement).value).toBe('2026-09-10');
      expect(line()).toMatch(/^The test date is set to 0?9\/10\/2026\./);
      type('Ana Boxer: Height (cm)', '151.4');
      await pressSave();
      const [first, other, retry] = sent();
      expect(other.date).toBe('2026-09-08');
      expect(retry).toEqual(first);
    } finally {
      jest.useRealTimers();
    }
  });

  test('with two unanswered dates a reload opens on the earliest and names the other', async () => {
    window.sessionStorage.setItem(STORE, JSON.stringify({
      '2026-09-02': { key: 'key-b', uncertain: true }, '2026-09-01': { key: 'key-a', uncertain: true },
    }));
    await renderPage();
    expect(line()).toMatch(/^The test date is set to 0?9\/0?1\/2026\..*An earlier press for 0?9\/0?2\/2026 got no answer/);
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    expect(sent()).toEqual([{ date: '2026-09-01', key: 'key-a' }]);
  });

  test('a held date that can be saved is still opened on when another is after today, and the clock warning shows too', async () => {
    window.sessionStorage.setItem(STORE, JSON.stringify({
      '2999-01-01': { key: 'key-b', uncertain: true }, '2026-09-01': { key: 'key-a', uncertain: true },
    }));
    await renderPage();
    expect((screen.getByLabelText('Test date') as HTMLInputElement).value).toBe('2026-09-01');
    expect(line()).toMatch(/Check the date on this device.*The test date is set to 0?9\/0?1\/2026\./);
  });

  test.each([['another coach', COACH_B], ['the same coach at another gym', { ...COACH_A, organization_id: 'gym-2' }]])(
    'a held save is not shown to, sent by or settled by %s on the same tab, and its own coach still finishes it', async (_word, other) => {
      const openAs = async (who: Record<string, unknown>) => {
        signedIn = who;
        const page = render(<TestDayPage />);
        await act(async () => {});
        return page;
      };
      saveAnswers = [new Error('network')];
      let page = await openAs(COACH_A);
      pickDate('2026-09-01');
      type('Ana Boxer: Height (cm)', '151.4');
      await pressSave();
      page.unmount();
      // The server's rule: the first key again with other numbers is a conflict that names the first save.
      const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
      const firstKey = String(sent()[0].key);
      fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => (
        signedIn === other && String(init?.body ?? '').includes(firstKey) ? respond(409, { error: 'Other numbers.' }) : answered(input, init)));
      page = await openAs(other);
      expect((screen.getByLabelText('Test date') as HTMLInputElement).value).toBe(gymDayIso());
      expect(line()).toBe('');
      pickDate('2026-09-01');
      expect(line()).toBe('');
      type('Ana Boxer: Height (cm)', '149');
      await pressSave();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('status').textContent).toMatch(/saved: 1 result\.$/);
      expect(screen.queryByText(/Still saved from an earlier press/)).toBeNull();
      page.unmount();
      await openAs(COACH_A);
      expect((screen.getByLabelText('Test date') as HTMLInputElement).value).toBe('2026-09-01');
      type('Ana Boxer: Height (cm)', '151.4');
      await pressSave();
      const [first, theirs, retry] = sent();
      expect(theirs.date).toBe('2026-09-01');
      expect(theirs.key).not.toBe(first.key);
      expect(retry).toEqual(first);
    });

  test('someone else signed in from another tab: the press sends nothing, and the form becomes theirs', async () => {
    window.sessionStorage.setItem(STORE, JSON.stringify({ '2026-09-01': { key: 'key-a', uncertain: true } }));
    await renderPage();
    type('Ana Boxer: Height (cm)', '151.4');
    signedIn = COACH_B;
    await pressSave();
    expect(sent()).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toMatch(/^The account or gym signed in on this device has changed, so the form was cleared\. Nothing was sent\. Check who is signed in\.$/);
    expect((screen.getByLabelText('Ana Boxer: Height (cm)') as HTMLInputElement).value).toBe('');
    expect(line()).toBe('');
    expect(JSON.parse(window.sessionStorage.getItem(STORE) ?? 'null')).toEqual({ '2026-09-01': { key: 'key-a', uncertain: true } });
    // Their own save is theirs, and the notice does not outlive it.
    type('Ana Boxer: Height (cm)', '149');
    await pressSave();
    expect(sent()).toHaveLength(1);
    expect(sent()[0].key).not.toBe('key-a');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // Holds the sign-in answers from now on; each release answers with who was signed in when it was asked.
  const holdSignIn = () => {
    const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    const held: Array<() => void> = [];
    let holding = true;
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => {
      if (!holding || !String(input).includes('/api/pilot/auth/session')) return answered(input, init);
      const answer = respond(200, signedIn);
      return new Promise<Response>((resolve) => { held.push(() => resolve(answer)); });
    });
    return { stop: () => { holding = false; }, release: () => act(async () => { held.forEach((go) => go()); }) };
  };

  test('a press left behind while the sign-in is asked is never sent; the page names it, and the retry is one save', async () => {
    const first = render(<TestDayPage />);
    await act(async () => {});
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    const check = holdSignIn();
    await pressSave();
    // A second press while it is asked does nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Saving…' }));
    const pressed = JSON.parse(window.sessionStorage.getItem(STORE) ?? 'null')['2026-09-01'].key;
    first.unmount();
    check.stop();
    await renderPage();
    expect(line()).toMatch(/^The test date is set to 0?9\/0?1\/2026\. An earlier press for it got no answer/);
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    await check.release();
    expect(sent()).toEqual([{ date: '2026-09-01', key: pressed }]);
  });

  test('a press left behind, giving up late, leaves a later unanswered press on that date held', async () => {
    const first = render(<TestDayPage />);
    await act(async () => {});
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    const check = holdSignIn();
    await pressSave();
    first.unmount();
    check.stop();
    saveAnswers = [new Error('network')];
    await renderPage();
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    const stored = window.sessionStorage.getItem(STORE);
    await check.release();
    expect(sent()).toHaveLength(1);
    expect(window.sessionStorage.getItem(STORE)).toBe(stored);
  });

  test('a press left behind is not sent under the next coach, and stays its own coach\'s', async () => {
    window.sessionStorage.setItem(STORE, JSON.stringify({ '2026-09-01': { key: 'key-a', uncertain: true } }));
    const first = render(<TestDayPage />);
    await act(async () => {});
    type('Ana Boxer: Height (cm)', '151.4');
    const check = holdSignIn();
    await pressSave();
    first.unmount();
    check.stop();
    signedIn = COACH_B;
    await renderPage();
    await check.release();
    expect(sent()).toHaveLength(0);
    expect(line()).toBe('');
    expect(JSON.parse(window.sessionStorage.getItem(STORE) ?? 'null')['2026-09-01'].key).toBe('key-a');
  });

  test('a slow answer to an earlier press leaves a newer unanswered press on the same date held', async () => {
    const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    let settle: ((value: Response) => void) | null = null;
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => (
      !settle && String(init?.body ?? '').includes('request_key')
        ? new Promise<Response>((resolve) => { settle = resolve; }) : answered(input, init)));
    saveAnswers = [new Error('network')];
    const first = render(<TestDayPage />);
    await act(async () => {});
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    first.unmount();
    const second = render(<TestDayPage />);
    await act(async () => {});
    type('Ana Boxer: Height (cm)', '151.4');
    type('Ben Boxer: Height (cm)', '140');
    await pressSave();
    await act(async () => { settle?.(respond(201, { ok: true, written: 1, already_saved: 0, earlier_not_on_form: [] })); });
    second.unmount();
    await renderPage();
    type('Ben Boxer: Height (cm)', '140');
    await pressSave();
    const [a, b, c] = sent();
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  // Holds the first save's answer until `answer` is called; later saves are answered as usual.
  const slowFirstSave = () => {
    const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    let held: { resolve: (value: Response) => void; reject: (reason: Error) => void } | null = null;
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => (
      !held && String(init?.body ?? '').includes('request_key')
        ? new Promise<Response>((resolve, reject) => { held = { resolve, reject }; }) : answered(input, init)));
    return { answer: () => act(async () => { held?.resolve(respond(201, { ok: true, written: 1, already_saved: 0, earlier_not_on_form: [] })); }),
      lose: () => act(async () => { held?.reject(new Error('network')); }) };
  };
  const openPage = async () => {
    const page = render(<TestDayPage />);
    await act(async () => {});
    return page;
  };
  const saveHeight = async (day: string, name: string) => {
    pickDate(day);
    type(`${name}: Height (cm)`, '140');
    await pressSave();
  };

  test('an earlier press lost late does not bring back its key over a newer press on the same date', async () => {
    const slow = slowFirstSave();
    const first = await openPage();
    await saveHeight('2026-09-01', 'Ana Boxer');
    first.unmount();
    const second = await openPage();
    await saveHeight('2026-09-01', 'Ana Boxer');
    saveAnswers = [new Error('network')];
    await saveHeight('2026-09-01', 'Ben Boxer');
    await slow.lose();
    second.unmount();
    await openPage();
    await saveHeight('2026-09-01', 'Ben Boxer');
    const [one, two, three, four] = sent();
    expect(two).toEqual(one);
    expect(three.key).not.toBe(one.key);
    expect(four).toEqual(three);
  });

  test('an earlier press lost late does not name a date a later press finished', async () => {
    const slow = slowFirstSave();
    const first = await openPage();
    await saveHeight('2026-09-01', 'Ana Boxer');
    first.unmount();
    await openPage();
    await saveHeight('2026-09-01', 'Ana Boxer');
    await slow.lose();
    expect(window.sessionStorage.getItem(STORE)).toBeNull();
  });

  test('an earlier copy of the page does not bring back an old key for another date', async () => {
    window.sessionStorage.setItem(STORE, JSON.stringify({ '2026-09-02': { key: 'key-b', uncertain: true } }));
    const slow = slowFirstSave();
    const first = await openPage();
    await saveHeight('2026-09-01', 'Ana Boxer');
    first.unmount();
    const second = await openPage();
    await saveHeight('2026-09-02', 'Ana Boxer');
    saveAnswers = [new Error('network')];
    await saveHeight('2026-09-02', 'Ben Boxer');
    await slow.answer();
    second.unmount();
    await openPage();
    await saveHeight('2026-09-02', 'Ben Boxer');
    const [, finished, lost, retry] = sent();
    expect(finished.key).toBe('key-b');
    expect(lost.key).not.toBe('key-b');
    expect(retry).toEqual(lost);
  });

  test('the account and gym are never written to browser storage in plain text', async () => {
    saveAnswers = [new Error('network')];
    await renderPage();
    await saveHeight('2026-09-01', 'Ana Boxer');
    expect(Object.keys(window.sessionStorage)).toEqual([STORE]);
    expect(`${STORE}${window.sessionStorage.getItem(STORE)}`).not.toMatch(/coach-a|example\.com|gym-1/);
  });

  test('where the browser cannot hash, nothing is stored, and a retry on the open page is still the same save', async () => {
    setSubtle(undefined);
    saveAnswers = [new Error('network')];
    await renderPage();
    await saveHeight('2026-09-01', 'Ana Boxer');
    expect(window.sessionStorage).toHaveLength(0);
    await pressSave();
    const [first, retry] = sent();
    expect(retry).toEqual(first);
    // Another coach is still told apart.
    signedIn = COACH_B;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(line()).toBe('');
    expect(screen.getByRole('alert').textContent).toMatch(/has changed, so the form was cleared/);
  });

  test('coming back while the sign-in cannot be read keeps the form and its numbers', async () => {
    await renderPage();
    type('Ana Boxer: Height (cm)', '151.4');
    signedIn = {};
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect((screen.getByLabelText('Ana Boxer: Height (cm)') as HTMLInputElement).value).toBe('151.4');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('someone else signed in from another tab: coming back to this one takes the form down before any press', async () => {
    window.sessionStorage.setItem(STORE, JSON.stringify({ '2026-09-01': { key: 'key-a', uncertain: true } }));
    await renderPage();
    type('Ana Boxer: Height (cm)', '151.4');
    // The same coach coming back loses nothing.
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect((screen.getByLabelText('Ana Boxer: Height (cm)') as HTMLInputElement).value).toBe('151.4');
    signedIn = COACH_B;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect((screen.getByLabelText('Ana Boxer: Height (cm)') as HTMLInputElement).value).toBe('');
    expect(line()).toBe('');
    expect(screen.getByRole('alert').textContent).toBe('The account or gym signed in on this device has changed, so the form was cleared. Check who is signed in.');
    expect(sent()).toHaveLength(0);
  });

  // Each sign-in check from now on waits for its own answer, in the order asked.
  const deferSignIn = () => {
    const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    const asked: Array<(value: Response) => void> = [];
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => (
      String(input).includes('/api/pilot/auth/session') ? new Promise<Response>((resolve) => { asked.push(resolve); }) : answered(input, init)));
    return { asked, answer: (at: number, who: Record<string, unknown>) => act(async () => { asked[at](respond(200, who)); }) };
  };
  const comeBack = () => act(async () => { window.dispatchEvent(new Event('focus')); });

  test.each([['older answer first', [0, 1]], ['newer answer first', [1, 0]]])(
    'a check asked after the press decides, not the press\'s own older answer (%s): nothing is sent', async (_word, order) => {
      await renderPage();
      type('Ana Boxer: Height (cm)', '151.4');
      const checks = deferSignIn();
      signedIn = COACH_B;
      await pressSave();
      await comeBack();
      expect(checks.asked).toHaveLength(2);
      for (const at of order) {
        expect(sent()).toHaveLength(0);
        await checks.answer(at, at === 0 ? COACH_A : COACH_B);
      }
      expect(sent()).toHaveLength(0);
      expect(screen.getByRole('alert').textContent).toMatch(/has changed, so the form was cleared/);
      // The new form's own roster check.
      await checks.answer(2, COACH_B);
      expect((screen.getByLabelText('Ana Boxer: Height (cm)') as HTMLInputElement).value).toBe('');
    });

  test.each([['older answer first', [0, 1]], ['newer answer first', [1, 0]]])(
    'a check asked before the press is dropped for the press\'s newer one (%s): one save, and the form stays', async (_word, order) => {
      await renderPage();
      type('Ana Boxer: Height (cm)', '151.4');
      const checks = deferSignIn();
      await comeBack();
      await pressSave();
      expect(checks.asked).toHaveLength(2);
      for (const at of order) await checks.answer(at, at === 0 ? COACH_B : COACH_A);
      expect(sent()).toHaveLength(1);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('status').textContent).toMatch(/saved: 1 result\.$/);
    });

  test('the same coach coming back during a press: one save, and a middle check that never answers holds nothing up', async () => {
    await renderPage();
    type('Ana Boxer: Height (cm)', '151.4');
    const checks = deferSignIn();
    await pressSave();
    await comeBack();
    // The press's own answer is older by now, so it waits for a newer one; the second never comes.
    await checks.answer(0, COACH_A);
    expect(sent()).toHaveLength(0);
    await comeBack();
    await checks.answer(2, COACH_A);
    expect(sent()).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // Holds the first roster reply, which carries another gym's athlete; later reads are the usual roster.
  const slowFirstRoster = () => {
    const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    let release: ((value: Response) => void) | null = null;
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => (
      !release && asksRoster(init)
        ? new Promise<Response>((resolve) => { release = resolve; }) : answered(input, init)));
    return { land: () => act(async () => { release?.(respond(200, { ok: true, athletes: [{ athlete_id: 'ath-1', full_name: 'Other Gym Boxer' }] })); }) };
  };

  test('a roster reply for the old owner that lands after the sign-in changed is not shown', async () => {
    const roster = slowFirstRoster();
    await renderPage();
    // No notice and no focus: only the check after the read can tell.
    signedIn = COACH_B;
    await roster.land();
    expect(screen.queryByText('Other Gym Boxer')).toBeNull();
    expect(screen.getByText('Ana Boxer')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('The account or gym signed in on this device has changed, so the form was cleared. Check who is signed in.');
  });

  test('another gym signed in while the roster is read, then the first coach again, with no notice: none of its athletes is shown', async () => {
    // Each answer is the server's for whoever is signed in when it is asked, the two reads the page used to make included.
    const others = [{ athlete_id: 'ath-9', full_name: 'Other Gym Boxer' }];
    const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    let refused = 0;
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      if (String(input).includes('/api/pilot/athletes/list')) return respond(200, { items: others });
      if (!asksRoster(init)) return answered(input, init);
      const body = JSON.parse(String(init?.body));
      if (body.athlete_ids) return respond(200, { ok: true, athlete_ids: ['ath-9'] });
      signedIn = { ...COACH_B, organization_id: 'gym-2' };
      const answer = rosterAnswer(body, others);
      if (answer.status === 409) refused += 1;
      signedIn = COACH_A;
      return answer;
    });
    await renderPage();
    expect(screen.queryByText('Other Gym Boxer')).toBeNull();
    expect(refused).toBe(1);
    expect(screen.getByRole('alert').textContent).toMatch(/roster could not be loaded/);
  });

  test('a roster read while someone else was signed in and then the same coach again is read again, not shown', async () => {
    const roster = slowFirstRoster();
    await renderPage();
    await act(async () => { announceSessionChange(); });
    await roster.land();
    expect(screen.queryByText('Other Gym Boxer')).toBeNull();
    expect(screen.getByText('Ana Boxer')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a roster refused because someone else is signed in says to check who is signed in', async () => {
    const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      if (signedIn === COACH_B || !asksRoster(init)) return answered(input, init);
      signedIn = COACH_B;
      return respond(403, { error: 'Forbidden' });
    });
    await renderPage();
    // The next coach's own form and roster.
    expect(screen.getByText('Ana Boxer')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('The account or gym signed in on this device has changed, so the form was cleared. Check who is signed in.');
  });

  test('one sign-in check that fails after the roster is in does not lose the roster', async () => {
    const roster = slowFirstRoster();
    await renderPage();
    const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    let lost = 0;
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => (
      String(input).includes('/api/pilot/auth/session') && lost++ === 0
        ? Promise.reject(new Error('offline')) : answered(input, init)));
    await roster.land();
    expect(lost).toBe(2);
    expect(screen.getByText('Other Gym Boxer')).toBeTruthy();
  });

  test('a roster whose owner cannot be confirmed is not shown', async () => {
    const roster = slowFirstRoster();
    await renderPage();
    signedIn = {};
    await roster.land();
    expect(screen.queryByText('Other Gym Boxer')).toBeNull();
    expect(screen.getByRole('alert').textContent).toMatch(/roster could not be loaded/);
  });

  test('a save refused because the sign-in changed takes the form down at once when someone else is signed in', async () => {
    const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      if (!String(init?.body ?? '').includes('request_key')) return answered(input, init);
      signedIn = COACH_B;
      return respond(409, { error: 'The signed-in account changed, so nothing from this press was saved.', code: 'TEST_DAY_SIGN_IN_CHANGED' });
    });
    await renderPage();
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    expect(sent()).toHaveLength(1);
    expect((screen.getByLabelText('Ana Boxer: Height (cm)') as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('alert').textContent)
      .toBe('The account or gym signed in on this device has changed, so the form was cleared. Nothing from that press was saved. Check who is signed in.');
  });

  test('a sign-in check that never answers gives up: nothing is sent, and the button and numbers come back', async () => {
    await renderPage();
    type('Ana Boxer: Height (cm)', '151.4');
    const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => (
      String(input).includes('/api/pilot/auth/session')
        ? new Promise<Response>((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))); })
        : answered(input, init)));
    jest.useFakeTimers();
    try {
      await pressSave();
      await act(async () => { await jest.advanceTimersByTimeAsync(14_000); });
      expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy();
      await act(async () => { await jest.advanceTimersByTimeAsync(2_000); });
    } finally {
      jest.useRealTimers();
    }
    expect(sent()).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toMatch(/could not be checked, so nothing was sent/);
    expect(screen.getByRole('button', { name: 'Save test day' })).toBeTruthy();
    expect((screen.getByLabelText('Ana Boxer: Height (cm)') as HTMLInputElement).value).toBe('151.4');
  });

  test.each([['an unanswered save held', true], ['nothing held', false]])(
    'a save the server refuses because the sign-in changed takes the roster down and keeps what was held (%s)', async (_word, isHeld) => {
      const before = isHeld ? JSON.stringify({ '2026-09-01': { key: 'key-a', uncertain: true, press: 'press-a' } }) : null;
      if (before) window.sessionStorage.setItem(STORE, before);
      saveAnswers = [respond(409, { error: 'The signed-in account changed, so nothing from this press was saved.', code: 'TEST_DAY_SIGN_IN_CHANGED' })];
      await renderPage();
      pickDate('2026-09-01');
      type('Ana Boxer: Height (cm)', '151.4');
      await pressSave();
      expect(saves()[0]).toMatchObject({ expected_organization_id: 'gym-1', expected_account_id: 'coach-a@example.com' });
      expect(screen.getByText('Signed-in account changed; check who is signed in, then save again. Nothing from this press was saved.')).toBeTruthy();
      // No roster, so no Save, even for the same coach (page.roleGate.test.tsx reads it again and retries).
      expect(screen.queryByText('Ana Boxer')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Save test day' })).toBeNull();
      expect(window.sessionStorage.getItem(STORE)).toBe(before);
      expect(sent()).toHaveLength(1);
    });

  test('a sign-in that cannot be read sends nothing and keeps the numbers; at the start it loads no form', async () => {
    const page = render(<TestDayPage />);
    await act(async () => {});
    type('Ana Boxer: Height (cm)', '151.4');
    signedIn = { authenticated: false };
    await pressSave();
    expect(sent()).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toMatch(/could not be checked, so nothing was sent/);
    expect((screen.getByLabelText('Ana Boxer: Height (cm)') as HTMLInputElement).value).toBe('151.4');
    expect(window.sessionStorage.getItem(STORE)).toBeNull();
    // The button works again, and the next press goes out.
    signedIn = COACH_A;
    await pressSave();
    expect(sent()).toHaveLength(1);
    signedIn = { ...COACH_A, authenticated: false };
    page.unmount();
    await renderPage();
    expect(screen.getByRole('alert').textContent).toMatch(/Your sign-in could not be checked\. Reload/);
    expect(screen.queryByLabelText('Test date')).toBeNull();
  });

  test('an earlier copy of the page settling its own date leaves another date\'s stored key', async () => {
    const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    let settle: (value: Response) => void = () => {};
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => (
      String(init?.body ?? '').includes('"administered_on":"2026-09-01"')
        ? new Promise<Response>((resolve) => { settle = resolve; }) : answered(input, init)));
    saveAnswers = [new Error('network')];
    const first = render(<TestDayPage />);
    await act(async () => {});
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    first.unmount();
    await renderPage();
    pickDate('2026-09-02');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    await act(async () => { settle(respond(201, { ok: true, written: 1, already_saved: 0, earlier_not_on_form: [] })); });
    expect(JSON.parse(window.sessionStorage.getItem(STORE) ?? 'null'))
      .toEqual({ '2026-09-02': { key: sent()[1].key, uncertain: true, press: expect.any(String) } });
  });

  test.each([
    ['a record with no date', { key: 'old-key', uncertain: true }],
    ['a list', [{ key: 'old-key', uncertain: true }]],
    ['an empty key', { '2026-09-01': { key: '', uncertain: true } }],
    ['a null entry', { '2026-09-01': null }],
    ['a number entry', { '2026-09-01': 7 }],
    ['a key that is not text', { '2026-09-01': { key: 7, uncertain: true } }],
    ['a name that is not a date', { x: { key: 'old-key', uncertain: true } }],
  ])('%s in storage is not reused and is never named as an earlier press', async (_word, stored) => {
    window.sessionStorage.setItem(STORE, JSON.stringify(stored));
    await renderPage();
    pickDate('2026-09-01');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    expect(sent()[0].key).toMatch(/^\S{8,}$/);
    expect(sent()[0].key).not.toBe('old-key');
    expect(line()).toBe('');
  });
});

/*
 * WHOSE NUMBERS (lane 6C7, U2-6c; app scrub CF-13: "Let the coach pick a class or program first";
 * Overwatch Q3 = A on #2043: a "Whose numbers" choice, "everyone" stays the default, no new route).
 * The classes come from GET /api/pilot/scheduler, the read /schedule makes for the same reader.
 */
describe('Whose numbers: one class, or everyone', () => {
  const TODAY = gymDayIso() as string;
  const OTHER_DAY = '2026-01-05';
  const at = (day: string, hourUtc: number) => `${day}T${String(hourUtc).padStart(2, '0')}:00:00.000Z`;
  const klass = (id: string, title: string, day = TODAY, over: Record<string, unknown> = {}) => ({
    class_id: id, title, start_at: at(day, 17), end_at: at(day, 18), location: 'Main Floor', capacity: 16, status: 'open', ...over,
  });
  const registered = (classId: string, athleteId: string, status = 'registered') => ({
    registration_id: `reg-${classId}-${athleteId}`, class_id: classId, athlete_id: athleteId, status, parent_reviewed: true,
  });
  const marked = (classId: string, athleteId: string, status = 'present') => ({
    attendance_id: `att-${classId}-${athleteId}`, class_id: classId, athlete_id: athleteId, status, method: 'self',
  });
  const schedule = (over: Record<string, unknown>) => () => respond(200, { ...NO_CLASSES, ...over });
  const listed = () => ROSTER.map((athlete) => athlete.full_name).filter((name) => screen.queryByText(name) !== null);
  const choose = (value: string) => fireEvent.change(screen.getByLabelText('Whose numbers'), { target: { value } });
  const optionNames = () => Array.from((screen.getByLabelText('Whose numbers') as HTMLSelectElement).options).map((option) => option.textContent);

  test('with no class to pick from, no choice is offered, everyone is listed and the page says why', async () => {
    await renderPage();
    expect(screen.queryByLabelText('Whose numbers')).toBeNull();
    expect(screen.getByText('No class on this date has a register you can pick from here, so everyone you can record for is listed.')).toBeTruthy();
    expect(listed()).toEqual(['Ana Boxer', 'Ben Boxer']);
  });

  test('everyone is the default; a class narrows the list to its registered and Present athletes the route will record for', async () => {
    schedulerAnswer = schedule({
      classes: [klass('c-1', 'Evening Fundamentals'), klass('c-2', 'Evening Sparring', TODAY, { start_at: at(TODAY, 19), end_at: at(TODAY, 20) })],
      // Not Yours is registered too, and the route will not record for them: never listed.
      registrations: [registered('c-1', 'ath-1'), registered('c-1', 'ath-3')],
      attendance: [marked('c-2', 'ath-2')],
    });
    await renderPage();

    expect((screen.getByLabelText('Whose numbers') as HTMLSelectElement).value).toBe('');
    expect(optionNames()).toEqual([
      'Everyone you can record for',
      expect.stringMatching(/^Evening Fundamentals, .+-.+$/),
      expect.stringMatching(/^Evening Sparring, .+-.+$/),
    ]);
    expect(listed()).toEqual(['Ana Boxer', 'Ben Boxer']);

    choose('c-1');
    expect(listed()).toEqual(['Ana Boxer']);
    const count = screen.getByText('Registered for, or marked Present on, Evening Fundamentals, whom you can record for: 1. An athlete with a number typed stays listed.');
    // Inside the page's always-present live region, so the narrowing is read out.
    expect(count.closest('[aria-live="polite"]')).toBe(screen.getByTestId('class-lines'));
    choose('c-2');
    expect(listed()).toEqual(['Ben Boxer']);
    choose('');
    expect(listed()).toEqual(['Ana Boxer', 'Ben Boxer']);
    expect(screen.queryByText(/^Registered for, or marked Present on/)).toBeNull();
  });

  test('a class on another date, a cancelled class, and a class with nobody the route will record for are not offered', async () => {
    schedulerAnswer = schedule({
      classes: [
        klass('c-other-day', 'Last Week', OTHER_DAY),
        klass('c-cancelled', 'Called Off', TODAY, { status: 'cancelled' }),
        klass('c-not-yours', 'Somebody Else Runs This'),
        klass('c-waitlist-only', 'Waitlist Only'),
        klass('c-absent-only', 'Absent Only'),
        klass('c-1', 'Evening Fundamentals'),
      ],
      registrations: [
        registered('c-other-day', 'ath-1'),
        registered('c-cancelled', 'ath-1'),
        registered('c-not-yours', 'ath-3'),
        registered('c-waitlist-only', 'ath-1', 'waitlisted'),
        registered('c-1', 'ath-2'),
      ],
      attendance: [marked('c-absent-only', 'ath-1', 'absent')],
    });
    await renderPage();
    expect(optionNames()).toEqual(['Everyone you can record for', expect.stringMatching(/^Evening Fundamentals, /)]);
  });

  test('changing the test date drops a class that is not on that date, and everyone is listed again', async () => {
    schedulerAnswer = schedule({ classes: [klass('c-1', 'Evening Fundamentals')], registrations: [registered('c-1', 'ath-1')] });
    await renderPage();
    choose('c-1');
    expect(listed()).toEqual(['Ana Boxer']);

    fireEvent.change(screen.getByLabelText('Test date'), { target: { value: OTHER_DAY } });
    expect(screen.queryByLabelText('Whose numbers')).toBeNull();
    expect(listed()).toEqual(['Ana Boxer', 'Ben Boxer']);
  });

  /* SCHEDWIN-1: the class read asks from the test date on, again for each whole, real date, and
     the newest date's answer is the only one that lands. */
  const schedulerQueries = () => fetchMock.mock.calls
    .filter(([url]) => String(url).includes('/api/pilot/scheduler'))
    .map(([url]) => String(url).split('?')[1] ?? '');

  test('the class read asks from the test date on, and again when the date changes', async () => {
    await renderPage();
    expect(schedulerQueries()).toEqual([`from=${TODAY}`]);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Test date'), { target: { value: OTHER_DAY } });
    });
    expect(schedulerQueries()).toEqual([`from=${TODAY}`, `from=${OTHER_DAY}`]);
  });

  test('a half-typed or impossible date asks for nothing, and offers no class from the date before', async () => {
    schedulerAnswer = schedule({ classes: [klass('c-1', 'Evening Fundamentals')], registrations: [registered('c-1', 'ath-1')] });
    await renderPage();
    expect(screen.getByLabelText('Whose numbers')).toBeTruthy();
    for (const value of ['0002-01-05', '2026-02-30', '202-01-05', '']) {
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Test date'), { target: { value } });
      });
      expect(screen.queryByLabelText('Whose numbers')).toBeNull();
    }
    expect(schedulerQueries()).toEqual([`from=${TODAY}`]);
  });

  test('the newest date wins: a slow answer for an earlier date never lands', async () => {
    let releaseFirst: (response: Response) => void = () => {};
    schedulerAnswer = (url) => (url.includes(`from=${TODAY}`)
      ? new Promise<Response>((resolve) => { releaseFirst = resolve; })
      : respond(200, { ...NO_CLASSES, classes: [klass('c-old', 'Old Day Class', OTHER_DAY)], registrations: [registered('c-old', 'ath-2')] }));
    await renderPage();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Test date'), { target: { value: OTHER_DAY } });
    });
    expect(optionNames()).toEqual(['Everyone you can record for', expect.stringMatching(/^Old Day Class, /)]);
    await act(async () => {
      releaseFirst(respond(200, { ...NO_CLASSES, classes: [klass('c-1', 'Evening Fundamentals')], registrations: [registered('c-1', 'ath-1')] }));
    });
    expect(optionNames()).toEqual(['Everyone you can record for', expect.stringMatching(/^Old Day Class, /)]);
  });

  test("a failed read for the new date never leaves the last date's class choice standing", async () => {
    schedulerAnswer = (url) => (url.includes(`from=${TODAY}`)
      ? respond(200, { ...NO_CLASSES, classes: [klass('c-1', 'Evening Fundamentals'), klass('c-old', 'Old Day Class', OTHER_DAY)], registrations: [registered('c-1', 'ath-1'), registered('c-old', 'ath-1')] })
      : respond(500, { error: 'down' }));
    await renderPage();
    choose('c-1');
    expect(listed()).toEqual(['Ana Boxer']);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Test date'), { target: { value: OTHER_DAY } });
    });
    expect(screen.queryByLabelText('Whose numbers')).toBeNull();
    expect(screen.getByText('The classes could not be loaded, so everyone you can record for is listed.')).toBeTruthy();
    expect(listed()).toEqual(['Ana Boxer', 'Ben Boxer']);
  });

  test('an athlete with a number typed stays listed when a class is chosen, so nothing typed is hidden or sent unseen', async () => {
    schedulerAnswer = schedule({ classes: [klass('c-1', 'Evening Fundamentals')], registrations: [registered('c-1', 'ath-1')] });
    await renderPage();
    type('Ben Boxer: Height (cm)', '148');
    choose('c-1');
    // Ben is not on the class, and stays because a number is typed for him.
    expect(listed()).toEqual(['Ana Boxer', 'Ben Boxer']);
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    const [body] = saves();
    expect(body.rows).toEqual([{ athlete_id: 'ath-1', height_cm: 151.4 }, { athlete_id: 'ath-2', height_cm: 148 }]);
    // The save cleared the boxes: only the class is listed now.
    expect(listed()).toEqual(['Ana Boxer']);
  });

  test.each([
    ['the read fails', () => respond(500, {})],
    ['the answer is not a schedule', () => respond(200, { ok: true, classes: 'none' })],
    ['the connection drops', () => { throw new Error('network'); }],
    // One class row that cannot be read: "no class on this date" would be a claim the page cannot make.
    ['a class row cannot be read', () => respond(200, {
      ...NO_CLASSES,
      classes: [klass('c-1', 'Evening Fundamentals'), { class_id: 'c-2' }],
      registrations: [registered('c-1', 'ath-1')],
    })],
  ])('when %s, the page says the classes could not be loaded and lists everyone', async (_label, answer) => {
    schedulerAnswer = answer as () => Response;
    await renderPage();
    const warning = screen.getByText('The classes could not be loaded, so everyone you can record for is listed.').closest('.alert') as HTMLElement;
    // Set apart from an empty answer (a warning with a glyph and a title) and announced, not an alert.
    expect(warning.className).toContain('alert--warning');
    expect(warning.closest('[aria-live="polite"]')).toBe(screen.getByTestId('class-lines'));
    expect(warning.textContent).toContain('Classes not loaded');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/No class on this date/)).toBeNull();
    expect(screen.queryByLabelText('Whose numbers')).toBeNull();
    expect(listed()).toEqual(['Ana Boxer', 'Ben Boxer']);
    // The form still saves: the class choice is a convenience, not a gate.
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    expect(saves()).toHaveLength(1);
  });

  test('"already recorded with different numbers" clears the boxes and lists everyone again, so no missing box is hidden', async () => {
    schedulerAnswer = schedule({ classes: [klass('c-1', 'Evening Fundamentals')], registrations: [registered('c-1', 'ath-1')] });
    saveAnswers = [
      new Error('network'),
      respond(409, { error: 'This save was already recorded with different numbers. The first numbers are kept, and nothing from this attempt was saved.' }),
    ];
    await renderPage();
    type('Ben Boxer: Height (cm)', '148');
    choose('c-1');
    type('Ana Boxer: Height (cm)', '151.4');
    await pressSave();
    type('Ana Boxer: Height (cm)', '152.4');
    await pressSave();
    expect(screen.getByRole('alert').textContent).toMatch(/enter only the missing boxes for \S+ again/);
    expect((screen.getByLabelText('Whose numbers') as HTMLSelectElement).value).toBe('');
    expect(listed()).toEqual(['Ana Boxer', 'Ben Boxer']);
  });

  test('a roster that failed says only that: no class line stands in for it', async () => {
    const answered = fetchMock.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => (
      asksRoster(init) ? respond(500, {}) : answered(input, init)));
    await renderPage();
    expect(screen.getByRole('alert').textContent).toMatch(/could not be loaded/);
    expect(screen.queryByText(/so everyone you can record for is listed/)).toBeNull();
    expect(screen.queryByLabelText('Whose numbers')).toBeNull();
  });
});
