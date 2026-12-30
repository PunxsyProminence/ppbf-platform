/**
 * @jest-environment jsdom
 */

// COACH COVERAGE IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls, choices, notices and requests, in the same order.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

import CoachCoveragePage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const grant = (coverage_id: string, athlete_full_name: string, covering_coach_id: string, more: object = {}) => ({
  coverage_id, athlete_id: `a-${coverage_id}`, athlete_full_name, covering_coach_id, covering_coach_email: null, granted_by_account_id: 'admin-1', granted_by_email: null, starts_at: '2026-08-01T12:00:00Z', expires_at: '2026-08-02T12:00:00Z', ...more,
});
const GRANTS = [grant('g1', 'Ace Example', 'coach-1'), grant('g2', 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude', 'coach-left', { expires_at: 'not a date' })];
const member = (account_id: string, role: string, staff_display_name: string | null) => ({ account_id, login_email: 'info@example.org', staff_display_name, role, active_flag: true, membership_active: true });
const STAFF = [member('coach-1', 'coach', 'Sam Example'), member('admin-1', 'organization_admin', null)];
type Read = object[] | 'fails' | 'lost' | 'waiting';
type Write = 'saved' | 'refused' | 'lost' | 'waiting';
interface Server { grants?: Read; roster?: Read; staff?: Read; write?: Write }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  createPersistentRoleSession('admin');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const from = (how: Read | Write, body: object) => (how === 'waiting' ? new Promise(() => {}) : how === 'lost' ? Promise.reject(new TypeError('Failed to fetch')) : how === 'fails' ? answer({}, 500) : how === 'refused' ? answer({ error: 'That cannot be done.' }, 400) : answer(body));
    if (init?.method) return from(server.write ?? 'saved', { ok: true });
    if (url.includes('/athletes/list')) return from(server.roster ?? [], { items: server.roster ?? [{ athlete_id: 'a1', full_name: 'Ace Example' }, { athlete_id: 'a2' }] });
    if (url.includes('/admin/staff')) return from(server.staff ?? [], { members: server.staff ?? STAFF });
    return from(server.grants ?? [], { coverage: server.grants ?? GRANTS });
  }) as unknown as typeof fetch;
  const { container } = render(<CoachCoveragePage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const write = async () => {
  fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'a1' } });
  fireEvent.change(screen.getByLabelText('Covering coach'), { target: { value: 'coach-1' } });
  fireEvent.change(screen.getByLabelText('Hours (default 24, max 336)'), { target: { value: '48' } });
  await press('Grant');
};

/** Every word with the kind of part it stands in, every control, every notice, every row, who is let in and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.textContent, one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('min'), one.getAttribute('max'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, (one as HTMLInputElement).required,
  ].join('|'));
  const notices = [...box.querySelectorAll('.alert, .empty, [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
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
  expect(seen[1].gate).toBe('admin');
  return seen[1];
}
const text = (seen: { words: string[] }) => seen.words.map((one) => one.replace(/^\S+ /, '')).join('');

beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); clearRoleSession(); jest.restoreAllMocks(); });

describe('the slate says, offers and asks for what the old look does', () => {
  it('with who covers whom, who said so and until when', async () => {
    const seen = await bothWays({});
    expect(seen.rows[0]).toEqual(['Athlete', 'Covering coach', 'Granted by', 'Expires', 'Actions']);
    expect(seen.rows[1].slice(0, 3)).toEqual(['Ace Example', 'Sam Example', 'Gym office']);
    expect(seen.rows[2][3]).toBe('not a date');
    expect(text(seen)).not.toMatch(/coach-left|@example/);
    expect(seen.asked).toHaveLength(3);
  });

  it.each([
    ['no grants', { grants: [] }, 'No active coverage grants'],
    ['the grants on their way', { grants: 'waiting' }, 'Loading active grants…'],
    ['grants that failed', { grants: 'fails' }, 'The list above is unavailable, not empty. Reload to retry.'],
    ['grants that never came', { grants: 'lost' }, 'Failed to fetch'],
  ] as [string, Server, string][])('with %s, and only that', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(text(seen)).toContain(says);
    expect(['No active coverage grants', 'Loading active grants', 'could not be loaded'].filter((one) => text(seen).includes(one))).toHaveLength(1);
    expect(seen.rows).toHaveLength(0);
  });

  it.each([
    ['both lists on their way', { roster: 'waiting', staff: 'waiting' }, 'Loading athletes...'],
    ['no roster', { roster: 'fails' }, 'The athlete roster could not be loaded. Granting is disabled until the lists load'],
    ['no coach list', { staff: 'fails' }, 'The coach list could not be loaded. Granting is disabled until the lists load'],
    ['no coaches', { staff: [] }, 'No active coach accounts exist in this organization'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(text(seen)).toContain(says);
    expect(seen.offers.some((one) => one.startsWith('BUTTON|Grant|') && one.endsWith('|true|'))).toBe(!Array.isArray(server.staff));
  });

  it.each([['saved', 'Coverage granted.'], ['refused', 'That cannot be done.'], ['lost', 'Failed to fetch'], ['waiting', 'Grant coverage']] as const)('with a grant that is %s', async (how, says) => {
    const seen = await bothWays({ write: how }, write);
    expect(text(seen)).toContain(says);
    expect(seen.asked[3]).toBe('POST /api/pilot/admin/coach-coverage {"athlete_id":"a1","covering_coach_id":"coach-1","ttl_hours":48}');
    expect(seen.asked).toHaveLength(how === 'saved' ? 5 : 4);
  });

  it.each([['saved', 'Coverage revoked.'], ['refused', 'That cannot be done.'], ['lost', 'Failed to fetch'], ['waiting', 'Revoke']] as const)('with a revoke that is %s, asked first', async (how, says) => {
    const ask = jest.spyOn(window, 'confirm').mockReturnValue(true);
    const seen = await bothWays({ write: how }, () => press('Revoke', 1));
    expect(ask).toHaveBeenCalledTimes(2);
    expect(text(seen)).toContain(says);
    expect(seen.asked[3]).toBe('DELETE /api/pilot/admin/coach-coverage {"coverage_id":"g2"}');
  });

  it('with a revoke thought better of', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(false);
    expect((await bothWays({}, () => press('Revoke'))).asked).toHaveLength(3);
  });

  it('and has each column\'s name beside its fact', async () => {
    await open('new', {});
    const [head, ...rows] = screen.getAllByRole('row');
    const names = within(head).getAllByRole('columnheader').map((one) => one.textContent);
    for (const row of rows) expect(within(row).getAllByRole('cell').map((one) => one.getAttribute('data-label'))).toEqual(names);
  });
});
