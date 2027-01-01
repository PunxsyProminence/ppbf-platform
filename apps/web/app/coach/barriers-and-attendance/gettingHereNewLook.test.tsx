/**
 * @jest-environment jsdom
 */

// BARRIERS AND ATTENDANCE IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// figures, controls, notices and requests. The new one is a timetable in its case.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import BarriersAndAttendancePage from './page';

let admits: readonly string[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: readonly string[]; children: ReactNode }) => { admits = allowedRoles; return children; },
}));

const home = { kind: 'home_barrier', status: 'available', reported: { athletes: 6, days_present_per_athlete: 4.5, present_share: 0.64 }, not_reported: { athletes: 31, days_present_per_athlete: 9, present_share: 0.81 } };
const held = (kind: string) => ({ kind, status: 'insufficient_data', reported: null, not_reported: null });
const none = (kind: string) => ({ kind, status: 'unavailable', reported: null, not_reported: null });
interface Server { how?: 'fails' | 'lost' | 'waiting' | 'signed out' | 'refused'; kinds?: object[]; minimum?: number }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', { how, kinds = [home, held('transportation_barrier')], minimum = 5 }: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  admits = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.credentials)}`);
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    const status = how === 'fails' ? 500 : how === 'refused' ? 403 : how === 'signed out' ? 401 : 200;
    const quarter = new URL(url, 'http://localhost').searchParams.get('quarter');
    return Promise.resolve({ ok: status === 200, status, json: async () => ({ ok: true, scope: 'organization_aggregate', quarter, from: '2026-07-01', to: '2026-09-30', minimum_group_size: minimum, kinds }) });
  }) as unknown as typeof fetch;
  const { container } = render(<BarriersAndAttendancePage />);
  await settle();
  return container;
}

/** Every word in its order, every control with its choices, every tag and notice, and every figure under its group and its name. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(walker.currentNode.textContent);
  return {
    words,
    offers: [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => `${one.tagName} ${one.id} ${one.textContent} ${one.getAttribute('href')} ${(one as HTMLSelectElement).value}`),
    marks: [...box.querySelectorAll('.badge, .empty, .working, .stamp, [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.className.replace(/mat-leather.*/, '')} ${one.textContent}`),
    headings: screen.queryAllByRole('heading').map((one) => `${one.tagName} ${one.textContent}`),
    barriers: screen.queryAllByRole('listitem').map((one) => one.textContent),
    figures: [...box.querySelectorAll('dl > div')].map((one) => [one.closest('dl')?.previousElementSibling?.textContent, one.querySelector('dt')?.textContent, one.querySelector('dd')?.textContent].join(' | ')),
    asked: [...asked],
    admits: [...admits],
  };
}
async function bothWays(server: Server, then: () => Promise<void> = async () => {}) {
  const old = await open('old', server);
  expect(old.querySelector('main > .room')).toBeNull();
  await then();
  const before = told(old);
  const now = await open('new', server);
  expect(now.querySelector('main > .room')).not.toBeNull();
  await then();
  expect(told(now)).toEqual(before);
  return before;
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-09T15:00:00Z'), doNotFake: ['setTimeout', 'setInterval', 'queueMicrotask', 'nextTick', 'setImmediate'] });
  window.localStorage.clear();
});
afterEach(() => { cleanup(); jest.useRealTimers(); });

it('says, offers and asks for what the old look does', async () => {
  const seen = await bothWays({});
  expect(seen.asked).toEqual(['GET /api/pilot/coach/barrier-attendance?quarter=2026-Q3 include']);
  expect(seen.admits).toEqual(['coach', 'admin']);
  expect(seen.figures).toEqual([
    'Family reported it | Athletes | 6', 'Family reported it | Days present per athlete | 4.5', 'Family reported it | Present on marked days | 64%',
    'Did not report it | Athletes | 31', 'Did not report it | Days present per athlete | 9.0', 'Did not report it | Present on marked days | 81%',
  ]);
  expect(seen.barriers).toHaveLength(2);
  expect(seen.words.some((one) => one.startsWith('This shows what went together, not what caused what.'))).toBe(true);
});

it.each([
  ['both barriers held back', { kinds: [held('home_barrier'), held('transportation_barrier')], minimum: 7 }, 'Fewer than 7 athletes in a group, so no figures are shown for this barrier.'],
  ['a quarter with nobody in it', { kinds: [none('home_barrier'), none('transportation_barrier')] }, 'No athlete has a present or absent day in this quarter.'],
  ['the record on its way', { how: 'waiting' }, 'Reading the attendance record...'],
  ['a read that failed', { how: 'fails' }, 'Could not read barriers and attendance, so no figures are shown.'],
  ['a read that never came', { how: 'lost' }, 'Could not read barriers and attendance, so no figures are shown.'],
  ['a group too small to show', { kinds: [{ ...home, reported: { ...home.reported, athletes: 2 } }, held('transportation_barrier')] }, 'Could not read barriers and attendance, so no figures are shown.'],
  ['somebody signed out', { how: 'signed out' }, 'SIGNED OUT'],
  ['somebody the server refuses', { how: 'refused' }, 'WRONG DOOR'],
] as [string, Server, string][])('says what the old look does with %s', async (_what, server, says) => {
  const seen = await bothWays(server);
  expect(seen.words).toContain(says);
  expect(seen.figures).toEqual([]);
});

it('asks for the quarter that is picked, once', async () => {
  const seen = await bothWays({}, async () => {
    fireEvent.change(screen.getByLabelText('Quarter'), { target: { value: '2025-Q4' } });
    await settle();
  });
  expect(seen.asked.map((one) => one.match(/quarter=(\S+)/)?.[1])).toEqual(['2026-Q3', '2025-Q4']);
  expect(seen.offers.some((one) => one.startsWith('SELECT barrier-quarter 2026 Q32026 Q2') && one.endsWith(' 2025-Q4'))).toBe(true);
});

it('draws both groups alike, and no line or group where no figures are shown', async () => {
  const box = await open('new', {});
  const [reported, not] = box.querySelectorAll('.route:first-child .group');
  expect(not.outerHTML.replace(/>[^<]+</g, '><')).toBe(reported.outerHTML.replace(/>[^<]+</g, '><'));
  expect(box.querySelectorAll('.route')).toHaveLength(2);
  expect(box.querySelector('.route:last-child .group')).toBeNull();
  expect(box.querySelector('.route:last-child .pasted')?.textContent).toContain('Fewer than 5 athletes');
});
