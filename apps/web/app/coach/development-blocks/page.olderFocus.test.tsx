/**
 * @jest-environment jsdom
 */

// SHOWOLDER-1: the "Show older sessions" button of the session picker keeps the
// reader's place. The older reads are held and released by hand so a press, a
// change of the day filter and an answer can be put in any order. Kept in its
// own file beside page.test.tsx.

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import CoachDevelopmentBlocksPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));

const run = (id: string) => ({ run_id: id, script_id: 'scr-1', script_name: `Plan ${id}`, delivered_on: '2026-09-08', run_state: 'completed' });
const BLOCK = {
  block_id: 'blk-1', athlete_id: 'ath-1', title: 'Winter technical block', training_emphasis: 'Guard recovery.',
  starts_on: '2026-09-01', ends_on: '2026-10-13', status: 'draft', target_competition_id: null, target_wrestling_event_id: null,
  target: null, created_by_account_id: 'acct-coach-a', created_by_name: 'Coach Rivera',
  created_at: '2026-08-28T00:00:00.000Z', updated_at: '2026-08-28T00:00:00.000Z',
};

type Held = { url: string; resolve: (body: unknown) => void; reject: () => void };
let held: Held[];
let runReads: string[];
// What the first page of the picker answers, by the day filter ('' for none).
let firstPage: Record<string, { runs: unknown[]; has_more: boolean }>;

const json = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body }) as Response;

beforeEach(() => {
  held = [];
  runReads = [];
  firstPage = {
    '': { runs: [run('run-1'), run('run-2')], has_more: true },
    '2026-01-31': { runs: [run('run-9')], has_more: true },
  };
  global.fetch = jest.fn((input: RequestInfo | URL) => new Promise<Response>((resolve, reject) => {
    const url = String(input);
    const reply = (body: unknown) => resolve(json(body));
    if (url.includes('/api/pilot/coach/athletes')) return reply({ ok: true, items: [{ athlete_id: 'ath-1', full_name: 'Rosa Delgado' }] });
    if (url.includes('/development-block-templates')) return reply({ ok: true, athlete_is_adult: true, templates: [], withheld_reason: null });
    if (url.includes('/development-block-objectives')) return reply(url.includes('domains=options') ? { ok: true, domains: ['technical'] } : { ok: true, objectives: [] });
    if (url.includes('/development-blocks')) return reply(url.includes('targets=options') ? { ok: true, options: [] } : { ok: true, blocks: [BLOCK] });
    if (url.includes('/block-review')) return reply({ ok: true, reviews: [], evidence: [] });
    if (url.includes('/session-objective-links')) return reply({ ok: true, objectives: [], links: [] });
    if (url.includes('/session-objective-outcomes')) return reply({ ok: true, outcomes: [] });
    if (url.includes('/progression/gaps')) return reply({ items: [] });
    if (url.includes('/session-block-links')) {
      if (!url.includes('runs=options')) return reply({ ok: true, sessions: [] });
      runReads.push(url);
      if (/[?&]before=/.test(url)) {
        held.push({ url, resolve: (body) => resolve(json({ ok: true, ...(body as object) })), reject: () => reject(new TypeError('Failed to fetch')) });
        return;
      }
      const day = /on_or_before=([^&]+)/.exec(url)?.[1] ?? '';
      return reply({ ok: true, ...firstPage[day] });
    }
    return reply({ ok: true });
  })) as unknown as typeof fetch;
});

afterEach(() => {
  jest.restoreAllMocks();
});

const olderReads = () => runReads.filter((url) => /[?&]before=/.test(url));
const olderButton = () => screen.getByRole('button', { name: /Show older sessions|Loading older sessions…/ });
const picker = () => screen.getByLabelText('Link a session') as HTMLSelectElement;
const optionValues = () => Array.from(picker().options).map((o) => o.value).filter(Boolean);

async function open() {
  await act(async () => { render(<CoachDevelopmentBlocksPage />); });
  await act(async () => { fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } }); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sessions' })); });
  expect(optionValues()).toEqual(['run-1', 'run-2']);
}

test('the button is aria-disabled, never disabled, while the read is out; a second press sends nothing', async () => {
  await open();
  const button = olderButton();
  expect(button.hasAttribute('disabled')).toBe(false);
  button.focus();
  await act(async () => { fireEvent.click(button); fireEvent.click(button); });
  expect(olderReads()).toHaveLength(1);
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(button.hasAttribute('disabled')).toBe(false);
  expect(document.activeElement).toBe(button);
  await act(async () => { fireEvent.click(button); });
  expect(olderReads()).toHaveLength(1);
});

test('the last page puts focus on the "Link a session" picker', async () => {
  await open();
  olderButton().focus();
  await act(async () => { fireEvent.click(olderButton()); });
  await act(async () => { held[0].resolve({ runs: [run('run-3')], has_more: false }); });
  expect(screen.queryByRole('button', { name: /Show older sessions/ })).toBeNull();
  expect(optionValues()).toEqual(['run-1', 'run-2', 'run-3']);
  expect(document.activeElement).toBe(picker());
});

test('the last page leaves focus alone when a field holds it', async () => {
  await open();
  await act(async () => { fireEvent.click(olderButton()); });
  const day = screen.getByLabelText('Delivered on or before');
  day.focus();
  await act(async () => { held[0].resolve({ runs: [run('run-3')], has_more: false }); });
  expect(document.activeElement).toBe(day);
});

test('a changed day filter starts its own read at once; the old answer landing late changes nothing', async () => {
  await open();
  await act(async () => { fireEvent.click(olderButton()); });
  expect(olderReads()).toHaveLength(1);
  // The coach changes the day while the old filter's older read is still out.
  await act(async () => { fireEvent.change(screen.getByLabelText('Delivered on or before'), { target: { value: '2026-01-31' } }); });
  await act(async () => {});
  expect(optionValues()).toEqual(['run-9']);
  const button = olderButton();
  expect(button.getAttribute('aria-disabled')).toBe('false');
  await act(async () => { fireEvent.click(button); });
  // Exactly one new request, for the new filter, after the last run of the new list.
  expect(olderReads()).toHaveLength(2);
  expect(olderReads()[1]).toContain('on_or_before=2026-01-31');
  expect(olderReads()[1]).toContain('before=run-9');
  // The old filter's answer lands late: the list and the button's state do not move.
  await act(async () => { held[0].resolve({ runs: [run('run-3')], has_more: false }); });
  expect(optionValues()).toEqual(['run-9']);
  expect(screen.getByRole('button', { name: 'Loading older sessions…' }).getAttribute('aria-disabled')).toBe('true');
  // The new filter's own answer lands.
  await act(async () => { held[1].resolve({ runs: [run('run-8')], has_more: false }); });
  expect(optionValues()).toEqual(['run-9', 'run-8']);
  expect(screen.queryByRole('button', { name: /Show older sessions/ })).toBeNull();
});

test('an old filter\'s failed read, landing late, says nothing under the new filter', async () => {
  await open();
  await act(async () => { fireEvent.click(olderButton()); });
  await act(async () => { fireEvent.change(screen.getByLabelText('Delivered on or before'), { target: { value: '2026-01-31' } }); });
  await act(async () => {});
  await act(async () => { held[0].reject(); });
  expect(screen.queryByText(/Older sessions could not be read just now/)).toBeNull();
  expect(optionValues()).toEqual(['run-9']);
});

test('a failed read keeps focus on the button and says so; a retry press clears the line while it runs', async () => {
  await open();
  olderButton().focus();
  await act(async () => { fireEvent.click(olderButton()); });
  await act(async () => { held[0].reject(); });
  const button = screen.getByRole('button', { name: 'Show older sessions' });
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute('aria-disabled')).toBe('false');
  expect(screen.getByText(/Older sessions could not be read just now/)).toBeTruthy();
  // Retry: the old line is gone while the second read runs, and comes back if it fails too.
  await act(async () => { fireEvent.click(button); });
  expect(olderReads()).toHaveLength(2);
  expect(screen.queryByText(/Older sessions could not be read just now/)).toBeNull();
  expect(document.activeElement).toBe(button);
  await act(async () => { held[1].reject(); });
  expect(screen.getByText(/Older sessions could not be read just now/)).toBeTruthy();
  expect(optionValues()).toEqual(['run-1', 'run-2']);
});
