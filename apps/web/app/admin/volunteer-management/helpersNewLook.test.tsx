/**
 * @jest-environment jsdom
 */

// THE HELPERS' ROOM IN BOTH LOOKS, through its two pages themselves (issue #3131): volunteers and community service.
// One server, two drawings, the same words, figures, controls, notices and requests, in the same order.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

import CommunityServicePage from '../community-service/page';
import VolunteersPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const volunteer = (volunteer_id: string, full_name: string, more: object = {}) => ({
  volunteer_id, full_name, role_focus: 'Front door', availability: 'Weekdays', certification_status: 'Pending', background_check_status: 'Pending', status: 'pending', notes: null, ...more,
});
const VOLUNTEERS = [volunteer('v1', 'Ace Example'), volunteer('v2', LONG, { status: 'active', background_check_status: 'Clear until next September', notes: 'Has a key.' }), volunteer('v3', 'Cruz Example', { status: 'inactive', certification_status: 'Not recorded', background_check_status: '' })];
const entry = (activity_id: string, verified: boolean, more: object = {}) => ({ activity_id, activity_type: 'food_bank', occurred_on: '2026-08-10', duration_minutes: 119, what_was_worked_on: 'sorting donations', verified, ...more });
const SERVICE = [
  { person_account_id: 'acct-a', verified_minutes: 179, unverified_minutes: 119, entry_count: 2, entries: [entry('e1', true), entry('e2', false, { activity_type: 'gym_cleanup', what_was_worked_on: '' })] },
  { person_account_id: 'acct-b', verified_minutes: 0, unverified_minutes: 45, entry_count: 1, entries: [entry('e3', false)] },
  { person_account_id: 'acct-c', verified_minutes: 60, unverified_minutes: 0, entry_count: 1, entries: [entry('e4', true)] },
];
type Read = object[] | 'fails' | 'lost' | 'waiting';
type Write = 'saved' | 'gone' | 'refused' | 'lost' | 'waiting';
interface Server { page?: 'service'; list?: Read; write?: Write; role?: 'admin' | 'platform_owner' | 'coach' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  createPersistentRoleSession(server.role ?? 'admin');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${String(input).replace(/^https?:\/\/[^/]+/, '')} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const how = init?.method ? server.write ?? 'saved' : server.list ?? (server.page ? SERVICE : VOLUNTEERS);
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'That cannot be done.' }, 403);
    return answer(init?.method ? { ok: true, updated: how !== 'gone', volunteer_id: 'v9' } : { items: how });
  }) as unknown as typeof fetch;
  const { container } = render(server.page ? <CommunityServicePage /> : <VolunteersPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Every word with the kind of part it stands in, every control, every notice, every row, who is let in and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('placeholder'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, one.getAttribute('aria-expanded'),
  ].join('|'));
  const notices = [...box.querySelectorAll('.badge, .empty, .working, [role="alert"], [role="status"]')].map((one) => `${one.className.split(' ').filter((name) => !name.startsWith('mt-')).join(' ')}|${one.getAttribute('role')}|${one.textContent}`);
  const rows = screen.queryAllByRole('row').map((row) => ['columnheader', 'cell'].flatMap((what) => within(row).queryAllByRole(what)).map((one) => one.textContent));
  return { words, offers, notices, rows, gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > [class~="room"]') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toBe(server.page ? 'coach,admin' : 'admin,platform_owner');
  return seen[1];
}
const text = (seen: { words: string[] }) => seen.words.map((one) => one.replace(/^\S+ /, '')).join('');

beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); clearRoleSession(); });

describe('volunteers: the aprons say, offer and ask for what the old look does', () => {
  it('with every check as it was written, an empty one empty', async () => {
    const seen = await bothWays({});
    expect(seen.rows).toEqual([
      ['Volunteer', 'Role focus', 'Availability', 'Certification', 'Background check', 'Status', 'Set status'],
      ['Ace Example', 'Front door', 'Weekdays', 'Pending', 'Pending', '▲pending', 'activependinginactive'],
      [`${LONG}Has a key.`, 'Front door', 'Weekdays', 'Pending', 'Clear until next September', '✓active', 'activependinginactive'],
      ['Cruz Example', 'Front door', 'Weekdays', 'Not recorded', '', '◉inactive', 'activependinginactive'],
    ]);
    expect(seen.asked).toHaveLength(1);
  });

  it.each([
    ['nobody on record', [], 'No volunteers on record yet', '000'],
    ['the roster on its way', 'waiting', 'Loading the volunteer roster…', '———'],
    ['a roster that failed', 'fails', 'This list is unavailable, not empty — volunteers may be on record that are not shown here. Reload to retry.', '———'],
    ['a roster that never came', 'lost', 'Failed to fetch', '———'],
  ] as [string, Read, string, string][])('with %s, and the counts to match', async (_what, list, says, counts) => {
    const seen = await bothWays({ list });
    expect(text(seen)).toContain(says);
    expect([...document.querySelectorAll('article > p:last-child')].map((one) => one.textContent).join('')).toBe(counts);
    expect(['No volunteers on record yet', 'Loading the volunteer roster', 'could not be loaded'].filter((one) => text(seen).includes(one))).toHaveLength(1);
  });

  it('to the platform owner, who is not offered Staff Credentials', async () => {
    const seen = await bothWays({ role: 'platform_owner' });
    expect(seen.offers.some((one) => one.includes('/admin/credentials'))).toBe(false);
  });

  it.each([['saved', 'Volunteer created.'], ['refused', 'That cannot be done.'], ['lost', 'Failed to fetch'], ['waiting', 'Creating...']] as const)('with a new one that is %s', async (write, says) => {
    const seen = await bothWays({ write }, async () => {
      type('Full name', ' Dee Example '); type('Notes', 'Fridays only.'); type('Background check status', 'Submitted');
      await press('Create Volunteer');
      if (write === 'waiting') await press('Creating...');
    });
    expect(text(seen)).toContain(says);
    expect(seen.asked.slice(1)).toEqual(['POST /api/admin/volunteers {"full_name":"Dee Example","role_focus":"General Support","availability":"Weekdays","certification_status":"Pending","background_check_status":"Submitted","notes":"Fridays only."}']);
    expect(seen.rows).toHaveLength(write === 'saved' ? 5 : 4);
  });

  it.each([['saved', 'Volunteer status updated to active.', '✓active'], ['gone', 'That volunteer is no longer on this roster, so nothing was changed.', '▲pending'], ['refused', 'That cannot be done.', '▲pending'], ['lost', 'Failed to fetch', '▲pending']] as const)('with a state that is %s', async (write, says, stands) => {
    const seen = await bothWays({ write }, () => press('active'));
    expect(text(seen)).toContain(says);
    expect(seen.rows[1][5]).toBe(stands);
    expect(seen.asked.slice(1)).toEqual(['PATCH /api/admin/volunteers {"volunteer_id":"v1","status":"active"}']);
  });

  it('and hang by how they stand, with each column\'s name beside its fact', async () => {
    await open('new', {});
    const [head, ...rows] = screen.getAllByRole('row');
    const names = within(head).getAllByRole('columnheader').map((one) => one.textContent);
    expect(rows.map((row) => row.className)).toEqual(['apron pending', 'apron active', 'apron inactive']);
    for (const row of rows) expect(within(row).getAllByRole('cell').map((one) => one.getAttribute('data-label'))).toEqual(names);
    await press('inactive');
    expect(screen.getAllByRole('row')[1].className).toBe('apron inactive');
  });
});

describe('community service: the gloves say, offer and ask for what the old look does', () => {
  it('with verified and waiting hours apart, rounded down', async () => {
    const seen = await bothWays({ page: 'service' });
    expect(seen.notices).toEqual(['badge badge--cleared|null|✓2h verified', 'badge badge--monitor|null|◉1h awaiting verification', 'badge badge--cleared|null|✓0h verified', 'badge badge--monitor|null|◉0h awaiting verification', 'badge badge--cleared|null|✓1h verified']);
    expect(seen.asked).toEqual(['GET /api/pilot/admin/community-service ']);
  });

  it('with the entries of one person open, then of another', async () => {
    const seen = await bothWays({ page: 'service', role: 'coach' }, async () => { await press('Show entries', 1); await press('Show entries', 0); });
    expect([...document.querySelectorAll('ul ul > li')].map((one) => one.textContent)).toEqual(['2026-08-10 · food bank · 119 min · verified — sorting donations', '2026-08-10 · gym cleanup · 119 min · awaiting verification']);
    expect(seen.offers.filter((one) => one.includes('Hide entries'))).toHaveLength(1);
  });

  it.each([
    ['nothing recorded', [], 'No community service recorded'],
    ['the records on their way', 'waiting', 'Loading service records...'],
    ['records that failed', 'fails', 'Unable to load community service records.'],
    ['records that never came', 'lost', 'Failed to fetch'],
  ] as [string, Read, string][])('with %s, and only that', async (_what, list, says) => {
    const seen = await bothWays({ page: 'service', list });
    expect(text(seen)).toContain(says);
    expect(text(seen).includes('No community service recorded')).toBe(Array.isArray(list));
    expect(text(seen)).not.toMatch(/\d+h /);
  });
});
