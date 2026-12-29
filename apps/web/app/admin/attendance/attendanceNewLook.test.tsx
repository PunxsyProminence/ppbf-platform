/**
 * @jest-environment jsdom
 */

// ATTENDANCE IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices, figures and requests, in the same order.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import AttendanceDashboardPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const athlete = (athlete_id: string, full_name: string, present_count: number, excused_count: number, attendance_rate: number | null) => ({
  athlete_id, full_name, present_count, absent_count: 0, excused_count, total_marked: present_count + excused_count, last_marked_at: present_count ? '2026-08-01T16:00:00.000Z' : null, attendance_rate,
});
const ROWS = [athlete('a1', 'Ace Example', 3, 0, 1), athlete('a2', LONG, 4, 1, 0.5), athlete('a3', 'Only Excused', 0, 2, null), athlete('a4', 'No Mark Yet', 0, 0, null)];
const week = (week_start: string, total_marked: number, attendance_rate: number | null) => ({ week_start, present_count: total_marked, absent_count: 0, excused_count: 0, total_marked, attendance_rate });
const WEEKS = [week('2026-07-20', 0, null), week('2026-07-27', 6, 0.833)];
const CLASSES = [
  { class_id: 'c1', title: 'Sparring', start_at: '2026-08-01T22:00:00.000Z', status: 'open', registered_count: 3, present_count: 1, absent_count: 1, excused_count: 0, unmarked_count: 1, attendance_rate: 0.5 },
  { class_id: 'c2', title: 'Open Gym', start_at: '2026-08-02T22:00:00.000Z', status: 'cancelled', registered_count: 2, present_count: 0, absent_count: 0, excused_count: 0, unmarked_count: 2, attendance_rate: null },
];
const TOTALS = { classes: 1, cancelled: 1, registered_count: 3, present_count: 1, absent_count: 1, excused_count: 0, unmarked_count: 1, attendance_rate: 0.5 };
type Read = object[] | 'refused' | 'fails' | 'waiting';
interface Server { rows?: Read; trend?: Read; report?: Read }
let asked: string[] = [];
const settle = async () => { await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); }); await act(async () => { await new Promise((done) => { setTimeout(done, 0); }); }); };

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url}`);
    const what = url.includes('trend=1') ? server.trend ?? WEEKS : url.includes('from=') ? server.report ?? CLASSES : server.rows ?? ROWS;
    if (what === 'waiting') return new Promise(() => {});
    if (what === 'fails') return Promise.reject(new TypeError('Failed to fetch'));
    if (what === 'refused') return Promise.resolve({ ok: false, status: 403, json: async () => ({ error: 'That is not for this sign-in.' }) });
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ athletes: what, trend: what, classes: what, totals: TOTALS }) });
  }) as unknown as typeof fetch;
  const { container } = render(<AttendanceDashboardPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };

/** Every word with the kind of part it stands in, every control, every bar of the weeks, every notice and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input')].map((one) => [
    one.tagName, one.textContent, one.getAttribute('href'), one.getAttribute('type'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, one.closest('label')?.textContent,
  ].join('|'));
  const drawn = [...box.querySelectorAll('[role="img"], section[aria-label], [scope]')].map((one) => ['role', 'aria-label', 'title', 'scope'].map((what) => one.getAttribute(what)).join('|') + ((one as HTMLElement).style.height ?? ''));
  const notices = [...box.querySelectorAll('.alert, .empty, .badge, [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  return { words, offers, drawn, notices, asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['marks, a long name, no rate and nobody marked', {}, `TD ${LONG}`],
    ['everything on its way', { rows: 'waiting', trend: 'waiting' }, 'DIV Loading attendance…'],
    ['a list that was refused', { rows: 'refused' }, 'SPAN That is not for this sign-in.'],
    ['a list that could not be read', { rows: 'fails', trend: 'fails' }, 'DIV Attendance could not be loaded'],
    ['nobody in scope', { rows: [], trend: [] }, 'DIV No active athletes in scope yet'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    expect((await bothWays(server)).words).toContain(says);
  });

  it.each([
    ['on its way', { report: 'waiting' }, 'BUTTON Working…'],
    ['refused', { report: 'refused' }, 'SPAN That is not for this sign-in.'],
    ['empty', { report: [] }, 'P No classes from '],
    ['shown', {}, 'SPAN  (cancelled)'],
  ] as [string, Server, string][])('with the report by class %s', async (_what, server, says) => {
    const seen = await bothWays(server, () => press('Show'));
    expect(seen.words).toContain(says);
    expect(seen.asked.filter((one) => one.includes('report=classes'))).toHaveLength(1);
  });

  it('with a report by athlete that is refused, and one asked for with its dates the wrong way round', async () => {
    expect((await bothWays({ report: 'refused' }, () => press('Download CSV'))).notices).toContain('alert ▲That is not for this sign-in.');
    const wrong = await bothWays({}, async () => { fireEvent.change(screen.getAllByLabelText('From')[0], { target: { value: '2099-01-01' } }); await press('Download CSV'); });
    expect(wrong.notices).toContain('alert ▲Choose a From date on or before the To date.');
    expect(wrong.asked.filter((one) => one.includes('from='))).toHaveLength(0);
  });
});

it('never puts a figure on a counter for a list that was not read', async () => {
  for (const rows of ['waiting', 'fails', 'refused'] as const) {
    const box = await open('new', { rows });
    expect([...box.querySelectorAll('.wheels')].map((one) => one.textContent)).toEqual(['—', '—', '—']);
    expect(within(box).queryByRole('table')).toBeNull();
  }
});

it.each(['old', 'new'] as const)('stands behind the same door in the %s look', async (look) => {
  const box = await open(look, {});
  expect([...box.querySelectorAll('[data-gate]')].map((one) => one.getAttribute('data-gate'))).toEqual(['admin,coach']);
});
