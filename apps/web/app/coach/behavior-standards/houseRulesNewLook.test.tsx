/**
 * @jest-environment jsdom
 */

// STANDARDS IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices and requests, in the same order. The new one paints the standards on a roller door.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import BehaviorStandardsPage from './page';

let admits: readonly string[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: readonly string[]; children: ReactNode }) => { admits = allowedRoles; return children; },
}));
// The client role: 'admin' is how the client carries an organization admin. One object for each, as the back link asks.
let mockRole: 'coach' | 'admin' = 'coach';
const mockSessions = { coach: { role: 'coach', expiresAt: 9e15 }, admin: { role: 'admin', expiresAt: 9e15 } };
jest.mock('@/components/roleSession', () => ({ getRoleSessionSnapshot: () => mockSessions[mockRole], subscribeRoleSession: () => () => {} }));

const STANDARDS = [
  { standard_id: 's2', standard_name: 'Reset after frustration', description: 'walk it off, come back', recognition_kind: 'took_the_correction', active: true },
  { standard_id: 's1', standard_name: 'Look after someone new', description: '', recognition_kind: 'looked_after_someone_new', active: true },
];
const ATHLETES = [{ athlete_id: 'a1', full_name: 'Jordan P.' }, { athlete_id: 'a2', full_name: 'Ace T.' }];
const NOTES = [
  { note_id: 'n1', athlete_id: 'a1', athlete_name: 'Jordan P.', note_text: 'Stayed after to\nre-rack the bags.', created_at: '2026-10-08T22:30:00.000Z' },
  { note_id: 'n2', athlete_id: 'a2', athlete_name: null, note_text: 'Held the door.', created_at: '2026-10-07T22:30:00.000Z' },
];
type How = 'fails' | 'lost' | 'waiting';
interface Server { role?: 'coach' | 'admin'; standards?: object[] | How; athletes?: object[] | How; notes?: object[] | How; truncated?: boolean; write?: How | 'refused' | 'saved' }
let asked: string[] = [];
const sight = jest.fn();
const settle = () => act(async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', { role = 'coach', standards = STANDARDS, athletes = ATHLETES, notes = NOTES, truncated, write = 'saved' }: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockRole = role;
  asked = [];
  admits = [];
  sight.mockClear();
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    // A recognition's own id is new on every page: that there is one is the promise here, and page.test.tsx holds the rest.
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.credentials)} ${String(init?.body ?? '').replace(/("recognition_id":")[0-9a-f-]{36}/, '$1an id')}`);
    const how = init?.method === 'POST' ? write : url.endsWith('/behavior-notes') ? notes : url.endsWith('/athletes/list') ? athletes : standards;
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'refused') return Promise.resolve({ ok: false, status: 403, json: async () => ({ error: 'That cannot be done.' }) });
    return Promise.resolve({ ok: how !== 'fails', status: how === 'fails' ? 500 : 200, json: async () => ({ items: how, truncated }) });
  }) as unknown as typeof fetch;
  const { container } = render(<BehaviorStandardsPage />);
  await settle();
  return container;
}
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const fill = (id: string, value: string) => fireEvent.change(document.getElementById(id) as HTMLElement, { target: { value } });

/** Every word with the kind of part it stands in, every control as it stands, every tag and notice, and every row. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  return {
    words,
    offers: [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
      one.tagName, one.id, (one as HTMLInputElement).labels?.[0]?.textContent, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
    ].join('|')),
    marks: [...box.querySelectorAll('.badge, .empty, .working, [role="alert"], [role="status"], [data-testid]')].map((one) => `${one.getAttribute('role')} ${one.getAttribute('data-testid')} ${one.textContent}`),
    rows: screen.queryAllByRole('listitem').map((one) => one.textContent),
    asked: [...asked],
    admits: [...admits],
  };
}
async function bothWays(server: Server, then: () => Promise<void> = async () => {}) {
  const old = await open('old', server);
  expect(old.querySelector('main > .room')).toBeNull();
  await then();
  expect(sight).not.toHaveBeenCalled();
  const before = told(old);
  const now = await open('new', server);
  expect(now.querySelector('main > .room')).not.toBeNull();
  await then();
  expect(told(now)).toEqual(before);
  return before;
}

beforeEach(() => { window.localStorage.clear(); Element.prototype.scrollIntoView = sight; });
afterEach(cleanup);

const READS = ['GET /api/pilot/coach/behavior-standards include ', 'GET /api/pilot/athletes/list include ', 'GET /api/pilot/coach/behavior-notes include '];

describe('says, offers and asks for what the old look does', () => {
  it.each([['coach', 0], ['admin', 2]] as const)('for the %s', async (role, retires) => {
    const seen = await bothWays({ role });
    expect(seen.asked).toEqual(READS);
    expect(seen.admits).toEqual(['coach', 'admin']);
    expect(seen.rows).toHaveLength(4);
    expect(seen.rows[0]).toMatch(/^Reset after frustration/);
    expect(seen.rows[3]).toMatch(/^a2/);
    expect(seen.offers.filter((one) => one.includes('|Retire '))).toHaveLength(retires);
    expect(seen.words.includes('H2 Post a standard')).toBe(role === 'admin');
  });

  it.each([
    ['no standard posted', { standards: [] }, 'P No standards posted yet. An admin posts them, and each one names the recognition that evidences it.'],
    ['the lists on their way', { standards: 'waiting', notes: 'waiting' }, 'SPAN Loading standards...'],
    ['standards that failed', { standards: 'fails' }, 'P The standards could not be read, so this page cannot say whether any are posted. Reload to try again.'],
    ['standards that never came', { standards: 'lost', role: 'admin' }, 'P The standards could not be read, so this page cannot say whether any are posted. Reload to try again.'],
    ['athletes that failed', { athletes: 'fails' }, 'H2 Raise a concern'],
    ['no note saved', { notes: [] }, 'P No notes saved yet. Log one from the Decision Loop.'],
    ['notes that failed', { notes: 'fails' }, 'P The notes could not be read, so this page cannot say whether any are saved. Reload to try again.'],
    ['only the newest notes', { truncated: true }, 'P  notes. Older notes are kept and are not listed here.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toHaveLength(3);
  });

  const recognize = async () => { fill('rec-standard', 's1'); fill('rec-athlete', 'a2'); fill('rec-note', ' Showed her the ropes. '); await press('Record recognition'); };
  const concern = async () => { fill('con-athlete', 'a1'); fill('con-severity', 'high'); fill('con-reason', 'ignored a stop instruction'); await press('Send to safeguarding'); };
  const post = async () => { fill('post-name', 'Shake hands after'); fill('post-kind', 'took_the_correction'); fill('post-description', 'Both corners.'); await press('Post standard'); };
  const retire = () => press('Retire Look after someone new');
  it.each([
    ['a recognition', recognize, 'recognize', 'Recognition recorded — it is in that athlete’s own record, in your name.'],
    ['a concern', concern, 'raise_concern', 'Concern filed to the safeguarding queue. An org admin sees it and it stays open until resolved.'],
    ['a new standard', post, 'post_standard', 'Standard posted.'],
    ['a standard retired', retire, 'retire_standard', 'Standard retired. Recognitions already recorded against it stay.'],
  ] as const)('with %s: saved, refused, lost and on its way', async (_what, send, action, says) => {
    for (const [write, mark] of [['saved', `status null ✓Recorded${says}`], ['refused', 'alert null ▲FailedThat cannot be done.'], ['lost', 'alert null ▲FailedFailed to fetch'], ['waiting', null]] as const) {
      const seen = await bothWays({ role: 'admin', write }, send);
      expect(seen.asked.filter((one) => one.startsWith('POST'))).toEqual([expect.stringContaining(`"action":"${action}"`)]);
      if (mark) expect(seen.marks).toContain(mark);
      else expect(seen.offers.some((one) => one.startsWith('BUTTON') && one.endsWith('|true'))).toBe(true);
    }
  });

  it.each([
    ['Record recognition', 'Pick a standard and an athlete.'],
    ['Send to safeguarding', 'A concern needs an athlete and a reason in your own words.'],
    ['Post standard', 'A standard needs a name and the recognition that evidences it.'],
  ])('with nothing filled in: %s sends nothing', async (button, says) => {
    const seen = await bothWays({ role: 'admin' }, () => press(button));
    expect(seen.marks).toContain(`alert null ▲Failed${says}`);
    expect(seen.asked).toEqual(READS);
  });
});

describe('the door', () => {
  it('is hung only for standards that were read, with every one in the same paint', async () => {
    const box = await open('new', {});
    expect([...box.querySelectorAll('.door .rule > .painted')].map((one) => one.textContent)).toEqual(['Reset after frustration', 'Look after someone new']);
    expect(new Set([...box.querySelectorAll('.door li')].map((one) => one.className))).toEqual(new Set(['rule']));
    for (const standards of [[], 'fails', 'lost', 'waiting'] as const) {
      const bare = await open('new', { standards: standards as object[] | How });
      expect(bare.querySelector('.door')).toBeNull();
      expect(bare.querySelector('.slip.unread') !== null).toBe(standards === 'fails' || standards === 'lost');
    }
  });

  it('brings what the page says to a press into sight, each time it is pressed', async () => {
    await open('new', {});
    expect(sight).not.toHaveBeenCalled();
    await press('Record recognition');
    await press('Record recognition');
    expect(sight).toHaveBeenCalledTimes(2);
    expect((sight.mock.contexts[1] as HTMLElement).textContent).toContain('Pick a standard and an athlete.');
    fill('rec-standard', 's1');
    fill('rec-athlete', 'a2');
    await press('Record recognition');
    expect((sight.mock.contexts[2] as HTMLElement).textContent).toContain('Recognition recorded');
  });
});
