/**
 * @jest-environment jsdom
 */

// THE AUDIT TRACE IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices and requests, in the same order. The new one is the paper tape out of an old till, and the tape is there only
// when there are lines to show.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

import AuditTracePage from './page';

const mockGates: unknown[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { mockGates.push(allowedRoles); return children; },
}));

const line = (id: number, more: object = {}) => ({
  audit_id: String(id), event_type: 'approve', actor_account_id: `coach-${id}`, actor_role: 'coach', entity_type: 'drill', entity_id: `drill-${id}`,
  details: { was: 'draft', now: 'approved' }, created_at: `2026-07-30T12:0${id}:00.000Z`, ...more,
});
const NEXT = { before: '2026-07-30T12:00:00.000123Z', before_id: '2', trail: 'mark-of-this-sign-in' };
const LINES = [line(4), line(3, { actor_account_id: null, actor_role: null, details: null }), line(2, { created_at: 'not a time', details: {} })];
const MORE = { ok: true, events: LINES, next_before: NEXT };
const LAST = { ok: true, events: [line(1)], next_before: null };
const NONE = { ok: true, events: [], next_before: null };
type Answer = object | number | 'lost' | 'waiting';

let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });
async function open(look: 'old' | 'new', answers: Answer[]) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  mockGates.length = 0;
  const left = [...answers];
  global.fetch = jest.fn((url: unknown, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${String(url).replace(/^https?:\/\/[^/]+/, '')} ${String(init?.body ?? '')}`);
    const how = left.shift() ?? 500;
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    const status = typeof how === 'number' ? how : 200;
    return Promise.resolve({ ok: status < 400, status, json: async () => (typeof how === 'number' ? {} : JSON.parse(JSON.stringify(how))) });
  }) as unknown as typeof fetch;
  const { container } = render(<AuditTracePage />);
  await settle();
  return container;
}
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Every word with the kind of part it stands in, every control and its state, every notice, and where the keyboard is. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const controls = [...box.querySelectorAll<HTMLInputElement>('a, button, input')].map((one) => [one.tagName, one.textContent, one.getAttribute('href'), one.value, one.type, one.getAttribute('aria-disabled')].join('|'));
  const notices = [...box.querySelectorAll('.badge, .plaque, [role="alert"], [role="status"], [aria-busy]')].map((one) => `${one.tagName} ${one.getAttribute('role')} ${one.textContent}`);
  return { words, controls, notices, asked: [...asked], gates: [...mockGates], focus: `${document.activeElement?.tagName} ${document.activeElement?.textContent}`.replace(/^BODY[\s\S]*$/, 'BODY') };
}
async function bothWays(answers: Answer[], then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, answers);
    expect(box.querySelectorAll('.till')).toHaveLength(look === 'new' ? 1 : 0);
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gates.length).toBeGreaterThan(0);
  for (const gate of seen[1].gates) expect(gate).toEqual(['admin', 'coach']);
  return seen[1];
}
const drawn = () => ({ tape: document.querySelectorAll('.tape').length, roll: document.querySelectorAll('.roll').length, torn: document.querySelectorAll('.torn').length });
const BARE = { tape: 0, roll: 0, torn: 0 };
const FIRST = 'POST /api/pilot/audit/get {"limit":50}';

beforeEach(() => { window.localStorage.clear(); createPersistentRoleSession('admin'); });
afterEach(() => { cleanup(); clearRoleSession(); });

describe('says, offers and asks for what the old look does', () => {
  it('with lines, and older ones behind them', async () => {
    const seen = await bothWays([MORE]);
    for (const word of ['CAPTION Organization Audit Trail', 'TD Not recorded', 'TD coach-4', 'TD not a time', 'SPAN drill-4', 'TD {"was":"draft","now":"approved"}', 'TD None recorded', 'P 3 events shown.', 'TD Jul 30, 2026, 8:04 AM']) expect(seen.words).toContain(word);
    expect(seen.notices).toContain('SPAN null EVENTS SHOWN: 3');
    expect(seen.asked).toEqual([FIRST]);
    expect(drawn()).toEqual({ tape: 1, roll: 1, torn: 0 });
  });

  it.each([
    ['nothing in it', [NONE], 'P No audit events have been recorded for your organization yet.'],
    ['a trail on its way', ['waiting'], 'SPAN Loading the audit trail...'],
    ['a trail that failed', [500], 'SPAN Trail Not Read'],
    ['a trail that never came', ['lost'], 'SPAN Trail Not Read'],
  ] as [string, Answer[], string][])('with %s, and no tape', async (_what, answers, says) => {
    const seen = await bothWays(answers);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual([FIRST]);
    expect(drawn()).toEqual(BARE);
  });

  it('with the last older page shown: the tape is torn off', async () => {
    const seen = await bothWays([MORE, LAST], () => press('Show older'));
    expect(seen.words).toContain('P No older events to show.');
    expect(seen.asked).toEqual([FIRST, `POST /api/pilot/audit/get ${JSON.stringify({ limit: 50, ...NEXT })}`]);
    expect(drawn()).toEqual({ tape: 1, roll: 0, torn: 1 });
  });

  it.each([
    ['on its way', 'waiting', 'BUTTON Loading older events...'],
    ['that failed', 500, 'P Older events could not be read. The events above are unchanged. Try again.'],
  ] as [string, Answer, string][])('with an older page %s: the lines stay, and so does the roll', async (_what, answer, says) => {
    const seen = await bothWays([MORE, answer], () => press('Show older'));
    expect(seen.words).toContain(says);
    expect(seen.words).toContain('TD coach-4');
    expect(drawn()).toEqual({ tape: 1, roll: 1, torn: 0 });
  });

  it('with an older page refused: the lines and the tape are gone, and the keyboard is on the way back', async () => {
    const seen = await bothWays([MORE, 403, LAST], () => press('Show older'));
    expect(seen.words).toContain('P Older events were refused under the current sign-in, so the events shown before were cleared.');
    expect(seen.focus).toBe('BUTTON Load the audit trail again');
    expect(drawn()).toEqual(BARE);
    await press('Load the audit trail again');
    expect(drawn()).toEqual({ tape: 1, roll: 0, torn: 1 });
  });

  it.each([
    ['nothing that matches', NONE, 'P No audit events you can read match this filter.'],
    ['a type this role may not read', 403, 'P Your role cannot read this entity type here, so nothing was read for it.'],
    ['a read that failed', 500, 'SPAN Trail Not Read'],
  ] as [string, Answer, string][])('with a filter and %s', async (_what, answer, says) => {
    const seen = await bothWays([MORE, answer], async () => { type(/^Entity type/, ' training_hold '); type(/^Entity ID/, 'hold-1'); await press('Apply filter'); });
    expect(seen.words).toContain(says);
    expect(seen.asked[1]).toBe('POST /api/pilot/audit/get {"limit":50,"entity_type":"training_hold","entity_id":"hold-1"}');
    expect(seen.controls.some((one) => one.startsWith('BUTTON|Clear filter'))).toBe(true);
    expect(drawn()).toEqual(BARE);
  });

  it('with a filter cleared again, the keyboard back in the first field', async () => {
    const seen = await bothWays([MORE, NONE, MORE], async () => { type(/^Entity ID/, 'drill-9'); await press('Apply filter'); await press('Clear filter'); });
    expect(seen.asked).toHaveLength(3);
    expect(seen.asked[2]).toBe(FIRST);
    expect(seen.focus).toBe('INPUT ');
  });
});

it('names each part of a line by its own column, which is what a narrow screen shows beside it', async () => {
  await open('new', [MORE]);
  const table = screen.getByRole('table', { name: 'Organization Audit Trail' });
  const columns = within(table).getAllByRole('columnheader').map((one) => one.textContent);
  expect(columns).toEqual(['Timestamp', 'Actor', 'Role', 'Event', 'Entity', 'Details']);
  const rows = within(table).getAllByRole('row').slice(1);
  expect(rows).toHaveLength(3);
  for (const row of rows) expect(within(row).getAllByRole('cell').map((one) => one.getAttribute('data-part'))).toEqual(columns);
});
