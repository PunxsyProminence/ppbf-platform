/**
 * @jest-environment jsdom
 */

// BOARD SEATS IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices and requests, in the same order. In the new one a seat is a chair, and one nobody holds is under its sheet.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import BoardSeatsPage from './page';

const gates: unknown[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { gates.push(allowedRoles); return children; },
}));
let mockSession = { role: 'organization_admin', accountId: 'office' };
jest.mock('@/components/usePilotSession', () => ({ ...jest.requireActual('@/components/usePilotSession'), usePilotSession: () => ({ ...mockSession, loading: false }) }));

const holds = (seat: string, account_id: string, is_primary = true) => ({ seat, account_id, is_primary, assigned_at: '2026-07-01T00:00:00.000Z' });
const HOLDERS = [holds('president', 'nadia'), holds('chair', 'dana'), holds('chair', 'rosa', false), holds('treasurer', 'rosa', false)];
const MEMBERS = ['nadia', 'dana', 'rosa', 'nils'].map((account_id) => ({ account_id, login_email: `${account_id}@example.org`, role: account_id === 'nils' ? 'coach' : 'board' }));

type How = 'fails' | 'lost' | 'waiting';
interface Server { role?: string; accountId?: string; holders?: unknown[] | How; members?: unknown[] | How; write?: 'saved' | 'refused' | 'lost' | 'waiting'; again?: 'fails' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'old' ? 'old' : 'try');
  mockSession = { role: server.role ?? 'organization_admin', accountId: server.accountId ?? 'office' };
  asked = [];
  gates.length = 0;
  let reads = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const staff = url.endsWith('/staff');
    const read = (init?.method ?? 'GET') === 'GET';
    if (read && !staff) reads += 1;
    const how = !read ? server.write ?? 'saved' : staff ? server.members ?? MEMBERS : reads > 1 && server.again ? server.again : server.holders ?? HOLDERS;
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'That seat was taken a moment ago.' }, 409);
    if (!read) return answer({ ok: true });
    return answer(staff ? { ok: true, members: how } : { ok: true, organization_id: 'org-ppbf', holders: how });
  }) as unknown as typeof fetch;
  const { container } = render(<BoardSeatsPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const choose = (label: string, value: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); };

/** Every word in its order, every control and what it holds, every tag and notice, and every seat with what is on it. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(walker.currentNode.textContent);
  const offers = [...box.querySelectorAll('a, button, input, select')].map((one) => [
    one.tagName, one.id, one.getAttribute('type'), (one as HTMLInputElement).labels?.[0]?.textContent, one.textContent, one.getAttribute('href'), one.getAttribute('placeholder'), (one as HTMLInputElement).value, (one as HTMLInputElement).checked, (one as HTMLInputElement).disabled,
  ].join('|'));
  const notices = [...box.querySelectorAll('.badge, .alert, [role="alert"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  const seats = [...box.querySelectorAll('section > div > ul > li')].map((one) => one.textContent);
  return { words, offers, notices, seats, gate: gates.at(-1), asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    expect(box.querySelector('.rivet') !== null).toBe(look === 'old');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].words.length).toBeGreaterThan(5);
  expect(seen[1].gate).toEqual(['admin', 'board']);
  return seen[1];
}

const sight = jest.fn();
beforeEach(() => { window.localStorage.clear(); sight.mockClear(); Element.prototype.scrollIntoView = sight; });
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it('with seats held, shared and unfilled', async () => {
    const seen = await bothWays({});
    expect(seen.seats).toHaveLength(8);
    expect(seen.seats[0]).toBe('PresidentNadia✓Holds the seatRemove');
    expect(seen.seats[1]).toBe('Board ChairDana✓Holds the seatRemoveRosaAdditional holderHand Seat OverRemove');
    expect(seen.seats[3]).toBe('Treasurer◌UnfilledRosaAdditional holderGive The SeatRemove');
    expect(seen.notices.filter((one) => one.endsWith('Unfilled'))).toHaveLength(6);
    expect(seen.asked).toEqual(['GET /api/pilot/board/seats ', 'GET /api/pilot/admin/staff ']);
  });

  it.each([
    ['nobody seated', { holders: [] }, 'Assign a seat'],
    ['the roster on its way', { holders: 'waiting' }, 'Loading the board roster...'],
    ['a roster that failed', { holders: 'fails' }, 'The board roster could not be loaded, so who holds each seat is not known here.'],
    ['a roster that never came', { holders: 'lost' }, 'Failed to fetch'],
    ['no staff list', { members: 'fails' }, 'Type the sign-in ID of the board member taking the seat.'],
    ['a staff list that never came', { members: 'lost' }, 'Type the sign-in ID of the board member taking the seat.'],
    ['the President', { role: 'board', accountId: 'nadia', members: 'fails' }, 'Board Hub'],
    ['a board member who may only look', { role: 'board', accountId: 'rosa', members: 'fails' }, 'You can see the roster but not change it. Seats are assigned by a gym admin, or by the board member holding the President seat.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    const read = !['waiting', 'fails', 'lost'].includes(server.holders as string);
    expect(seen.seats).toHaveLength(read ? 8 : 0);
    expect(seen.notices.some((one) => one.endsWith('Unfilled'))).toBe(read);
    expect(seen.offers.some((one) => /\|(Remove|Assign Seat|Hand Seat Over)\|/.test(one))).toBe(read && server.accountId !== 'rosa');
  });

  it.each(['saved', 'refused', 'lost', 'waiting'] as const)('with a seat given that is %s', async (how) => {
    const seen = await bothWays({ write: how }, async () => { choose('Seat', 'secretary'); choose('Member', 'nils'); await press('Assign Seat'); });
    expect(seen.asked[2]).toBe('POST /api/pilot/board/seats {"seat":"secretary","account_id":"nils","is_primary":true}');
    expect(seen.asked).toHaveLength(how === 'waiting' ? 3 : 5);
    expect(seen.words.includes('Nils now holds Secretary.')).toBe(how === 'saved');
    expect(seen.words.includes('That seat was taken a moment ago.')).toBe(how === 'refused');
    expect(seen.words.includes('Saving…')).toBe(how === 'waiting');
  });

  it.each([
    ['taken off', 'Remove', 0, 'DELETE /api/pilot/board/seats?seat=president&account_id=nadia ', 'Nadia was removed from President.'],
    ['handed over', 'Hand Seat Over', 0, 'PATCH /api/pilot/board/seats {"seat":"chair","account_id":"rosa"}', 'Rosa now holds Board Chair.'],
    ['given where nobody held it', 'Give The Seat', 0, 'PATCH /api/pilot/board/seats {"seat":"treasurer","account_id":"rosa"}', 'Rosa now holds Treasurer.'],
  ] as const)('with a holder %s', async (_what, button, nth, request, says) => {
    const seen = await bothWays({}, () => press(button, nth));
    expect(seen.asked[2]).toBe(request);
    expect(seen.words).toContain(says);
  });

  it('with a seat that is held already, and both ways out of it', async () => {
    const clash = async () => { choose('Seat', 'chair'); choose('Member', 'nils'); await settle(); };
    const seen = await bothWays({}, clash);
    expect(seen.notices.at(-1)).toContain('Board Chair is held by Dana.');
    expect(seen.offers.find((one) => one.includes('|Assign Seat|'))).toMatch(/\|true$/);
    const over = await bothWays({}, async () => { await clash(); await press('Hand The Seat Over'); });
    expect(over.asked.slice(2, 4)).toEqual(['POST /api/pilot/board/seats {"seat":"chair","account_id":"nils","is_primary":false}', 'PATCH /api/pilot/board/seats {"seat":"chair","account_id":"nils"}']);
    const beside = await bothWays({}, async () => { await clash(); await press('Add As Additional Holder'); await press('Assign Seat'); });
    expect(beside.asked[2]).toBe('POST /api/pilot/board/seats {"seat":"chair","account_id":"nils","is_primary":false}');
    const already = await bothWays({}, () => { choose('Seat', 'chair'); choose('Member', 'rosa'); });
    expect(already.words.join('')).toContain('Rosa is already on Board Chair.');
  });

  it('with a seat given and a roster that then could not be read: no chair is called unfilled', async () => {
    const seen = await bothWays({ again: 'fails' }, () => press('Remove'));
    expect(seen.seats).toEqual([]);
    expect(seen.words).toContain('Nadia was removed from President.');
    expect(seen.words).toContain('Unable to load the board roster');
  });
});

describe('the chairs', () => {
  it('stand under a sheet when nobody holds the seat, and only then', async () => {
    const box = await open('new', {});
    const chairs = [...box.querySelectorAll('.chair')];
    expect(chairs.map((one) => one.classList.contains('sheeted'))).toEqual([false, false, true, true, true, true, true, true]);
    for (const one of chairs) expect(within(one as HTMLElement).queryByText('Unfilled') !== null).toBe(one.classList.contains('sheeted'));
  });

  it('have on each card the presses for whoever is named on it, and none between two cards', async () => {
    const box = await open('new', {});
    const presses = [...box.querySelectorAll('.chair button')].map((one) => `${one.closest('.card, .other')?.querySelector('.name')?.textContent}: ${one.textContent}`);
    expect(presses).toEqual(['Nadia: Remove', 'Dana: Remove', 'Rosa: Hand Seat Over', 'Rosa: Remove', 'Rosa: Give The Seat', 'Rosa: Remove']);
    await press('Remove', 1);
    expect(asked[2]).toBe('DELETE /api/pilot/board/seats?seat=chair&account_id=dana ');
  });

  it('are listed in a box that grows with a long name on a phone', () => {
    const css = readFileSync(path.join(__dirname, 'BoardChairs.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const boxes = [...css.matchAll(/([^{};]*\bselect\b[^{};]*)\{([^{}]*)\}/g)].map(([, , says]) => says);
    expect(boxes.filter((says) => says.includes('min-height:'))).toHaveLength(2);
    // A drop-down is one line tall by itself, however many lines it says: this is what lets it grow.
    expect(boxes.filter((says) => says.includes('field-sizing: content'))).toHaveLength(1);
    expect(boxes.filter((says) => /(?<!-)height: \d/.test(says))).toEqual([]);
  });

  it('bring what a press came to into sight, each time', async () => {
    await open('new', {});
    expect(sight).not.toHaveBeenCalled();
    await press('Remove');
    expect((sight.mock.contexts[0] as HTMLElement).textContent).toContain('Nadia was removed from President.');
    await open('new', { write: 'refused' });
    sight.mockClear();
    await press('Remove');
    await press('Remove');
    expect(sight).toHaveBeenCalledTimes(2);
    expect(sight.mock.contexts[1]).toBe(screen.getByRole('alert'));
  });
});
