/**
 * @jest-environment jsdom
 */

// THE ESCALATIONS PAGE IN BOTH LOOKS (issue #3131, lane F). The new look is a drawing: whatever the old one says,
// offers and asks the server, the new one must too, for an admin and for a coach, with every read answered, empty,
// refused or still waiting. What each action does is page.render.test.tsx's.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { ARM_SETTLE_MS } from '@/components/ArmedButton';
import { LOOK_KEY } from '@/components/look/looks';

import EscalationsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const row = (n: number, over: object) => ({
  escalation_id: `e${n}`, source_type: 'near_miss', athlete_id: `a${n}`, severity: 'low', reason: `Reason ${n}.`, status: 'open',
  escalated_to_role: 'coach', created_at: '2026-12-01T17:00:00Z', metadata: null, ...over,
});
// Not in order of severity or date: the page keeps the server's order.
const ROWS = [
  row(1, { severity: 'moderate' }),
  row(2, { severity: 'critical', source_type: 'incident', reason: 'A long reason. '.repeat(20).trim() }),
  row(3, { severity: 'high', source_type: 'pain_report', status: 'acknowledged' }),
  row(4, { status: 'resolved', resolved_at: '2026-12-02T17:00:00Z', resolution_note: 'Talked it through.' }),
  row(5, { status: 'resolved' }),
];
const LIST = 'GET /api/pilot/escalations?status=open';
const NAMES = 'GET /api/pilot/athletes/list';
const SESSION = 'POST /api/pilot/auth/session';
const POST = 'POST /api/pilot/escalations';
const FULL: Record<string, unknown> = {
  [SESSION]: { role: 'admin' },
  [NAMES]: { items: ROWS.map((one, i) => ({ athlete_id: one.athlete_id, full_name: i === 1 ? LONG : `Child ${i + 1}` })) },
  [LIST]: { escalations: ROWS },
  'GET /api/pilot/escalations': { escalations: ROWS },
  [POST]: { ok: true, filed_count: 2 },
};

let asked: string[] = [];
const settle = (ms = 0) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
beforeEach(() => { jest.useFakeTimers({ now: Date.parse('2026-12-28T17:00:00Z') }); });
afterEach(() => { cleanup(); jest.useRealTimers(); });

async function open(look: 'old' | 'new', answers: Record<string, unknown>) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((url: unknown, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(url).replace(/^https?:\/\/[^/]+/, '')}`;
    asked.push(`${key} ${String(init?.body ?? '')}`);
    const body = answers[key];
    if (body === 'waiting') return new Promise(() => {});
    const ok = body !== undefined && !(body as { error?: string }).error;
    return Promise.resolve({ ok, status: ok ? 200 : 400, json: async () => body ?? {} });
  }) as unknown as typeof fetch;
  const { container } = render(<EscalationsPage />);
  await settle(); // drawn first, so its buttons count from here
  await settle(ARM_SETTLE_MS + 1);
  return container;
}
/** Everything the page says, in order; everything it offers; and what a screen reader is told of at once. */
function told(box: HTMLElement) {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (walker.nextNode()) { const text = walker.currentNode.textContent?.replace(/\s+/g, ' ').trim(); if (text) words.push(text); }
  // The small line over the title is the one thing that differs.
  expect(words[0]).toMatch(/^Safety( desk)?$/);
  return {
    words: words.slice(1),
    offers: [...box.querySelectorAll('a, button, textarea')].map((one) => `${one.tagName}|${one.textContent}|${one.getAttribute('href')}|${(one as HTMLButtonElement).disabled}`),
    notices: [...box.querySelectorAll('[role="alert"], [role="status"], [role="dialog"]')].map((one) => `${one.getAttribute('role')}: ${one.textContent}`),
    tags: [...box.querySelectorAll('.badge')].map((one) => `${one.className}: ${one.textContent}`),
  };
}
async function bothWays(answers: Record<string, unknown>, then: () => Promise<void> = async () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, answers);
    expect(box.querySelector('.desk') !== null).toBe(look === 'new');
    await then();
    seen.push({ ...told(box), asked: [...asked] });
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}
const press = async (name: string | RegExp) => { fireEvent.click(screen.getAllByRole('button', { name })[0]); await settle(ARM_SETTLE_MS + 1); };

describe('says, offers and asks what the old look does', () => {
  it.each([
    ['a full queue', FULL, 'A long reason. '.repeat(20).trim()],
    ['a coach, who may not resolve or scan', { ...FULL, [SESSION]: { role: 'coach' } }, LONG],
    ['a role that could not be read', { ...FULL, [SESSION]: undefined }, 'Your role could not be verified, so resolve and pattern-scan controls are hidden. Reload to retry.'],
    ['an empty queue', { ...FULL, [LIST]: { escalations: [] } }, 'Nothing in this view'],
    ['a queue still being read', { ...FULL, [LIST]: 'waiting' }, 'Loading escalations…'],
    ['a refused read', { ...FULL, [LIST]: { error: 'Not allowed here' } }, 'Unavailable'],
    ['names that could not be read', { ...FULL, [NAMES]: undefined }, 'Athlete names could not be loaded, so the Athlete column cannot tell these apart.'],
  ])('with %s', async (_what, answers, says) => {
    expect((await bothWays(answers)).words).toContain(says);
  });

  it('on another tab, and after a scan', async () => {
    expect((await bothWays(FULL, () => press('All'))).asked).toContain('GET /api/pilot/escalations ');
    expect((await bothWays(FULL, () => press('Scan for repeated patterns'))).words).toContain('Scan complete: 2 new repeated-pattern escalation(s) filed.');
  });

  it('when one is acknowledged: armed first, then sent', async () => {
    const sent = (all: string[]) => all.filter((one) => one.startsWith(POST));
    const armed = await bothWays(FULL, () => press('Acknowledge'));
    expect(armed.words).toContain('Press again: acknowledge Child 1');
    expect(sent(armed.asked)).toHaveLength(0);
    const done = await bothWays(FULL, async () => { await press('Acknowledge'); await press(/^Press again/); });
    expect(sent(done.asked)).toEqual([`${POST} {"action":"acknowledge","escalation_id":"e1"}`]);
    expect((await bothWays({ ...FULL, [POST]: { error: 'The server said no.' } }, async () => { await press('Acknowledge'); await press(/^Press again/); })).words).toContain('The server said no.');
  });

  it('when one is closed: refused without a reason, sent with one', async () => {
    const close = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Resolve' }));
    const seen = await bothWays(FULL, async () => { await press('Resolve'); close(); await settle(); });
    expect(seen.notices.join()).toContain('A resolution needs a stated reason');
    const done = await bothWays(FULL, async () => {
      await press('Resolve');
      fireEvent.change(screen.getByLabelText('Resolution note (required)'), { target: { value: 'Sorted.' } });
      close(); await settle();
    });
    expect(done.asked).toContain(`${POST} {"action":"resolve","escalation_id":"e1","resolution_note":"Sorted."}`);
    expect(done.words).toContain('Escalation resolved.');
  });
});

it('is still a table to a screen reader: six named columns, one row an escalation, in the server\'s order', async () => {
  await open('new', FULL);
  const table = screen.getByRole('table');
  const columns = ['Severity', 'Source', 'Athlete', 'Reason', 'Filed', 'Actions'];
  expect(within(table).getAllByRole('columnheader').map((one) => one.textContent)).toEqual(columns);
  // A browser drops these from a table that is not laid out as one, so each is written on the element.
  for (const one of table.querySelectorAll('thead, tbody, tr, th, td')) expect(one.hasAttribute('role')).toBe(true);
  const rows = within(table).getAllByRole('row').slice(1);
  expect(rows.map((one) => one.children[2].textContent?.replace('Clearance BoardSHADOW Decision Loop', ''))).toEqual(['Child 1', LONG, 'Child 3', 'Child 4', 'Child 5']);
  for (const one of rows) expect([...one.children].map((cell) => cell.getAttribute('data-what'))).toEqual(columns);
});

it('marks the open tab in more than colour, and follows a press', async () => {
  await open('new', FULL);
  expect(screen.getByRole('button', { name: 'Open' }).getAttribute('aria-current')).toBe('true');
  await press('Resolved');
  expect(screen.getByRole('button', { name: 'Resolved' }).getAttribute('aria-current')).toBe('true');
  expect(screen.getByRole('button', { name: 'Open' }).hasAttribute('aria-current')).toBe(false);
});
