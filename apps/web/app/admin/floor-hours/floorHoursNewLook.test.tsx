/**
 * @jest-environment jsdom
 */

// FLOOR HOURS IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, figures,
// controls, notices and requests, in the same order. Hours are used for real letters and reports, so every figure is
// compared as it is printed.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import AdminFloorHoursPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const total = (person_account_id: string, more: object = {}) => ({
  person_account_id, athlete_id: null, activity_domain: 'boxing', period_year: 2026, period_quarter: 3, hours: '5.5', recorded_minutes: '360', adjustment_minutes: '-30',
  sessions_recorded: '6', first_recorded: '2026-07-01', last_recorded: '2026-08-01', ...more,
});
const session = (activity_id: string, occurred_on: string, adjustment_minutes = 0) => ({
  activity_id, person_account_id: 'coach-1', activity_domain: 'boxing', activity_type: 'session', occurred_on, recorded_minutes: 90, adjustment_minutes, effective_minutes: 90 + adjustment_minutes,
});
const ROWS = [total('coach-1'), total('coach-1', { period_quarter: 2, hours: '0.0', recorded_minutes: '0', adjustment_minutes: '0', sessions_recorded: '0' }), total('not-named', { activity_domain: 'community_service', hours: '1234.5', recorded_minutes: '74070', adjustment_minutes: '15' })];
const SESSIONS = [session('act-1', '2026-08-03'), session('act-2', '2026-08-02', -30), session('act-3', '2026-08-01', 15)];
const OLDER = [session('act-4', '2026-07-30')];
const FILED = { adjustment_id: 'adj-0', activity_id: 'act-1', delta_minutes: -15, reason: 'Session ended early, timer kept running', adjusted_by_account_id: 'coach-1', adjusted_by_role: 'organization_admin', adjusted_at: '2026-08-27T10:00:00.000Z' };

type How = 'fails' | 'lost' | 'waiting';
interface Server { totals?: object[] | How; sessions?: object[] | How; count?: number; next?: boolean; older?: How; trail?: object[] | How; write?: 'saved' | 'refused' | 'broken' | 'lost' | 'waiting'; names?: How }
let asked: string[] = [];
let server: Server = {};
const settle = () => act(async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', asks: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  server = { ...asks };
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    // The shell's own question, who is signed in, is not the page's.
    if (!url.includes('/auth/session')) asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const read = (what: unknown, body: object) => (what === 'waiting' ? new Promise(() => {}) : what === 'lost' ? Promise.reject(new TypeError('Failed to fetch')) : what === 'fails' ? answer({}, 500) : answer(body));
    if (url.includes('/admin/staff')) return read(server.names, { members: [{ account_id: 'coach-1', login_email: 'sam@example.org', staff_display_name: 'Sam Example', role: 'coach', membership_active: true }] });
    if (url.includes('/athlete-pin-directory')) return read(server.names, { items: [] });
    if (init?.method === 'POST') {
      const how = server.write ?? 'saved';
      if (how === 'refused') return answer({ error: 'That cannot be done.' }, 400);
      return read(how === 'broken' ? 'fails' : how, { adjustment: { ...FILED, delta_minutes: Number(JSON.parse(String(init.body)).delta_minutes) } });
    }
    const sessions = server.sessions ?? SESSIONS;
    const list = { rows: sessions, total: server.count ?? 3, limit: 200, next: server.next ? { occurred_on: '2026-08-01', activity_id: 'act-3' } : null };
    if (url.includes('activity_id=act') && !url.includes('&activity_id=')) return read(server.older, { activities: { ...list, rows: OLDER, next: null } });
    if (url.includes('&activity_id=')) return read(server.trail, { activities: list, adjustments: server.trail ?? [] });
    if (url.includes('person_account_id=')) return read(sessions, { activities: list });
    return read(server.totals, { floor_hours: server.totals ?? ROWS });
  }) as unknown as typeof fetch;
  const { container } = render(<AdminFloorHoursPage />);
  await settle();
  return container;
}
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const take = () => press(/Open the sessions behind/);
const slip = async (nth = 0) => { await take(); await press(/Correct the session on/, nth); };
const write = async (minutes = '-15', why = 'Timer was left running') => {
  fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: minutes } });
  fireEvent.change(screen.getByLabelText('Why this correction is being made'), { target: { value: why } });
  await press('File the correction');
};

/** Every word with the kind of part it stands in, every control, every notice, every row, who is let in and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.getAttribute('aria-label') ?? one.textContent, one.textContent, one.getAttribute('href'), one.getAttribute('type'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const notices = [...box.querySelectorAll('[role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  const rows = screen.queryAllByRole('row').map((row) => ['columnheader', 'cell'].flatMap((what) => within(row).queryAllByRole(what)).map((one) => one.textContent));
  return { words, offers, notices, rows, gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked] };
}
async function bothWays(asks: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, asks);
    expect(box.querySelector('main > section > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toBe('admin');
  return seen[1];
}
const text = (seen: { words: string[] }) => seen.words.map((one) => one.replace(/^\S+ /, '')).join('');

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('the rack says, offers and asks for what the old look does', () => {
  it('with every total: recorded, corrected and counted apart, to the digit', async () => {
    const seen = await bothWays({});
    expect(seen.rows).toEqual([
      ['Person', 'Domain', 'Period', 'Recorded', 'Adjusted', 'Hours', 'Sessions', ''],
      ['Sam Example', 'boxing', '2026 Q3', '360 min', '-30 min', '5.5', '6', 'Open sessions'],
      ['Sam Example', 'boxing', '2026 Q2', '0 min', '0 min', '0.0', '0', 'Open sessions'],
      ['Person (name not loaded)', 'community_service', '2026 Q3', '74070 min', '15 min', '1234.5', '6', 'Open sessions'],
    ]);
    expect(seen.asked).toHaveLength(3);
  });

  it.each([
    ['nothing recorded', { totals: [] }, 'No hours are recorded for this gym yet.'],
    ['the ledger on its way', { totals: 'waiting' }, 'Loading the ledger...'],
    ['a ledger that failed', { totals: 'fails' }, 'The ledger could not be read. This is not the same as there being no recorded hours'],
    ['a ledger that never came', { totals: 'lost' }, 'reload before concluding the clock is empty.'],
  ] as [string, Server, string][])('with %s, and only that', async (_what, asks, says) => {
    const seen = await bothWays(asks);
    expect(text(seen)).toContain(says);
    const others = ['No hours are recorded', 'Loading the ledger', 'could not be read'].filter((one) => text(seen).includes(one));
    expect(others).toHaveLength(1);
    expect(seen.rows).toHaveLength(0);
  });

  it('with names that could not be read: never an account id', async () => {
    const seen = await bothWays({ names: 'fails' });
    expect(text(seen)).not.toMatch(/coach-1|not-named/);
  });
});

describe('a card that is taken out says, offers and asks for what the old look does', () => {
  it.each([
    ['its sessions', {}, '-30 corrected · 60 min counted'],
    ['its sessions on their way', { sessions: 'waiting' }, 'Loading sessions...'],
    ['sessions that failed', { sessions: 'fails' }, 'Those sessions could not be read. Reload before concluding there are none.'],
    ['no sessions', { sessions: [], count: 0 }, 'No sessions recorded for this person.'],
    ['more than are shown', { count: 400, next: true }, 'Showing 3 of 400 sessions, newest first. Older sessions can be read below.'],
    ['one added since', { count: 4 }, 'The total is 4, and 3 are listed here'],
  ] as [string, Server, string][])('with %s', async (_what, asks, says) => {
    const seen = await bothWays(asks, take);
    expect(text(seen).replaceAll(' ', '')).toContain(says.replaceAll(' ', ''));
  });

  it.each([['read', undefined], ['that could not be read', 'fails'], ['on their way', 'waiting']] as const)('with older ones %s', async (_what, older) => {
    const seen = await bothWays({ count: 4, next: true, older }, async () => { await take(); await press('Show older'); });
    expect(text(seen).includes('Older sessions could not be read. The sessions above are unchanged.')).toBe(older === 'fails');
    expect(seen.offers.filter((one) => one.includes('Correct the session on'))).toHaveLength(older ? 3 : 4);
  });

  it('and read again', async () => { await bothWays({ count: 4 }, async () => { await take(); await press('Read the list again'); }); });
});

describe('a correction', () => {
  it.each([
    ['none before it', {}, 'No corrections filed against this session yet.'],
    ['one before it', { trail: [FILED] }, 'Sam Example'],
    ['those before it on their way', { trail: 'waiting' }, 'Reading the corrections already filed...'],
    ['those before it not read', { trail: 'fails' }, 'The corrections already filed could not be read.'],
  ] as [string, Server, string][])('is written with %s', async (_what, asks, says) => {
    const seen = await bothWays(asks, () => slip(1));
    expect(text(seen)).toContain(says);
    expect(seen.asked.at(-1)).toContain('before_activity_id=act-1');
  });

  it.each([
    ['saved', 'Correction recorded: -15 minutes on'],
    ['refused', 'That cannot be done.'],
    ['broken', 'It is not known whether the correction was recorded.'],
    ['lost', 'It is not known whether the correction was recorded.'],
    ['waiting', 'Recording…'],
  ] as const)('that is %s says so', async (how, says) => {
    const seen = await bothWays({ write: how }, async () => { await slip(); await write(); });
    expect(text(seen)).toContain(says);
    expect(seen.asked.filter((one) => one.startsWith('POST'))).toEqual(['POST /api/pilot/admin/floor-hours {"activity_id":"act-1","person_account_id":"coach-1","delta_minutes":-15,"reason":"Timer was left running"}']);
  });

  it('that is saved, on a session that then cannot be read again', async () => {
    const seen = await bothWays({}, async () => { await slip(); server.trail = 'fails'; await write(); });
    expect(text(seen)).toContain('The correction is recorded, and this session’s minutes could not be read again.');
  });

  it.each([['0', 'Timer was left running', 'and not zero.'], ['-15', 'typo', 'cannot be told apart from tampering.']])('of %s minutes for "%s" is not sent', async (minutes, why, says) => {
    const seen = await bothWays({}, async () => { await slip(); await write(minutes, why); });
    expect(text(seen)).toContain(says);
    expect(seen.asked.filter((one) => one.startsWith('POST'))).toHaveLength(0);
  });

  it('is put away', async () => { await bothWays({}, async () => { await slip(); await press('Cancel'); }); });
});

it('draws a clock that tells no time: nobody can take it for the real one', () => {
  const clock = readFileSync(path.join(__dirname, 'time-clock.svg'), 'utf8');
  const [, x, y] = (/<circle cx="(\d+)" cy="(\d+)" r="74"/.exec(clock) ?? []).map(Number);
  const starts = [...clock.matchAll(/ d="M([\d.]+) ([\d.]+)/g)].map(([, left, top]) => Math.hypot(Number(left) - x, Number(top) - y));
  expect(starts.length).toBeGreaterThan(5);
  // A hand starts at the middle of the face. The marks for the hours start at its edge.
  expect(starts.filter((far) => far < 40)).toEqual([]);
});

describe('the cards', () => {
  it('have each column\'s name printed beside its figure, and the ones taken out stand up', async () => {
    await open('new', {});
    await take();
    const [head, ...rows] = screen.getAllByRole('row');
    const names = within(head).getAllByRole('columnheader').map((one) => one.textContent);
    for (const row of rows) expect(within(row).getAllByRole('cell').map((one) => one.getAttribute('data-label'))).toEqual(names);
    expect(rows.map((row) => row.className)).toEqual(['slot out', 'slot out', 'slot']);
  });

  it('are brought into sight when one is taken out, and stay put while it is worked on', async () => {
    const shown = jest.fn();
    Element.prototype.scrollIntoView = shown;
    try {
      await open('new', { count: 4 });
      expect(shown).not.toHaveBeenCalled();
      await take();
      expect(shown.mock.contexts.map((one) => (one as HTMLElement).className)).toEqual(['card']);
      await press(/Correct the session on/);
      await write();
      await press('Read the list again');
      expect(shown).toHaveBeenCalledTimes(1);
      await press(/Open the sessions behind Person/);
      expect(shown).toHaveBeenCalledTimes(2);
    } finally { delete (Element.prototype as Partial<Element>).scrollIntoView; }
  });
});
