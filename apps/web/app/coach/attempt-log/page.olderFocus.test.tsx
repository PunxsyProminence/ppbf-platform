/**
 * @jest-environment jsdom
 */

// SHOWOLDER-1: the coach attempt log's "Show older" keeps the reader's place.
// Older reads are held and released by hand, so a press, a change of athlete
// and an answer can be put in any order.

import { act, fireEvent, render, screen } from '@testing-library/react';

import AttemptLogPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
// getSnapshot must return a stable reference across renders.
const mockedSnapshot = { role: 'coach' };
jest.mock('@/components/roleSession', () => ({
  getRoleSessionSnapshot: () => mockedSnapshot,
  subscribeRoleSession: () => () => {},
}));

const row = (id: string, minute: number) => ({
  attempt_id: id,
  athlete_name: 'Jordan P.',
  context_type: 'open_floor',
  metric_kind: 'reps',
  direction: 'at_least',
  target_value: '10',
  achieved_value: '8',
  made: false,
  note: `note ${id}`,
  attempted_at: new Date(Date.UTC(2026, 8, 7, 18, 0, 0) - minute * 60000).toISOString(),
});

type Held = { url: string; resolve: (body: unknown) => void; reject: () => void };
let held: Held[];
let calls: string[];
// What the first page (and any re-read) of each athlete answers.
let firstPage: Record<string, { items: unknown[]; has_more: boolean }>;

beforeEach(() => {
  held = [];
  calls = [];
  firstPage = {
    'ath-a': { items: [row('a-1', 1)], has_more: true },
    'ath-b': { items: [row('b-1', 1)], has_more: true },
  };
  global.fetch = jest.fn((input: RequestInfo | URL) => new Promise<Response>((resolve, reject) => {
    const url = String(input);
    const reply = (body: unknown) => resolve({ ok: true, status: 200, json: async () => body } as Response);
    if (url.includes('/athletes/list')) {
      reply({ items: [{ athlete_id: 'ath-a', full_name: 'Athlete A' }, { athlete_id: 'ath-b', full_name: 'Athlete B' }] });
      return;
    }
    calls.push(url);
    if (url.includes('before_id=')) {
      held.push({ url, resolve: reply, reject: () => reject(new TypeError('Failed to fetch')) });
      return;
    }
    const athlete = /athlete_id=([^&]+)/.exec(url)?.[1] ?? '';
    reply(firstPage[athlete] ?? { items: [], has_more: false });
  })) as unknown as typeof fetch;
});

afterEach(() => {
  jest.restoreAllMocks();
});

const olderCalls = () => calls.filter((url) => url.includes('before_id='));
const olderButton = () => screen.getByRole('button', { name: /Show older|Try again|Loading/ });

async function pick(id: string) {
  await act(async () => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: id } }); });
}
async function open(id = 'ath-a') {
  await act(async () => { render(<AttemptLogPage />); });
  await pick(id);
  await screen.findByText(/note a-1|note b-1/);
}

test('the button is aria-disabled, never disabled, while the older read is out; a second press sends nothing', async () => {
  await open();
  const button = olderButton();
  expect(button.hasAttribute('disabled')).toBe(false);
  button.focus();
  await act(async () => { fireEvent.click(button); fireEvent.click(button); });
  expect(olderCalls()).toHaveLength(1);
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(button.hasAttribute('disabled')).toBe(false);
  expect(document.activeElement).toBe(button);
  await act(async () => { fireEvent.click(button); });
  expect(olderCalls()).toHaveLength(1);
});

test('the last page moves focus to the first row added', async () => {
  await open();
  olderButton().focus();
  await act(async () => { fireEvent.click(olderButton()); });
  await act(async () => { held[0].resolve({ items: [row('a-0', 2), row('a--1', 3)], has_more: false }); });
  expect(screen.queryByRole('button', { name: /Show older/ })).toBeNull();
  const first = document.querySelector('li[data-row-key="a-0"]');
  expect(first).not.toBeNull();
  expect(document.activeElement).toBe(first);
});

test('the last page with no row added moves focus to the page heading', async () => {
  await open();
  olderButton().focus();
  await act(async () => { fireEvent.click(olderButton()); });
  await act(async () => { held[0].resolve({ items: [], has_more: false }); });
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Attempt Log' }));
});

test('the last page leaves focus alone when a field holds it', async () => {
  await open();
  await act(async () => { fireEvent.click(olderButton()); });
  const field = screen.getByLabelText(/Achieved/);
  field.focus();
  await act(async () => { held[0].resolve({ items: [row('a-0', 2)], has_more: false }); });
  expect(document.activeElement).toBe(field);
});

test("athlete A's failed older read says nothing on athlete B's list; B's press starts at once", async () => {
  await open('ath-a');
  await act(async () => { fireEvent.click(olderButton()); });
  await pick('ath-b');
  await screen.findByText('note b-1');
  const b = screen.getByRole('button', { name: 'Show older' });
  expect(b.getAttribute('aria-disabled')).toBe('false');
  // B's own press goes out although A's read is still out.
  await act(async () => { fireEvent.click(b); });
  expect(olderCalls()).toHaveLength(2);
  expect(olderCalls()[1]).toContain('athlete_id=ath-b');
  await act(async () => { held[0].reject(); });
  expect(screen.queryByText('Could not load older attempts.')).toBeNull();
  // A's end did not clear B's read.
  expect(screen.getByRole('button', { name: 'Loading…' }).getAttribute('aria-disabled')).toBe('true');
});

test("athlete A's failed older read, landing after B is picked and before B is pressed, says nothing on B", async () => {
  await open('ath-a');
  await act(async () => { fireEvent.click(olderButton()); });
  await pick('ath-b');
  await screen.findByText('note b-1');
  await act(async () => { held[0].reject(); });
  expect(screen.queryByText('Could not load older attempts.')).toBeNull();
  expect(screen.getByRole('button', { name: 'Show older' }).getAttribute('aria-disabled')).toBe('false');
});

test('a re-read that takes the button away does not move focus', async () => {
  await open();
  olderButton().focus();
  firstPage['ath-a'] = { items: [row('a-1', 1)], has_more: false };
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 1100));
  });
  expect(screen.queryByRole('button', { name: /Show older/ })).toBeNull();
  expect(document.activeElement).toBe(document.body);
});
