/**
 * @jest-environment jsdom
 */

// A second file rather than more cases in page.test.tsx: that one runs in the
// default 'node' environment on purpose (its own header explains why -- it
// imports escalationLadder.ts, which pulls in 'pg' at module scope, and 'pg'
// dies under this repo's jsdom environment). A jest environment is chosen per
// FILE by docblock, so rendering this page needs its own.
//
// What these pin: the resolution note -- the durable record of why a red flag
// about a child was closed -- is taken in the room, in a real dialog, and
// never in window.prompt(); an empty one refuses without closing anything; and
// a failed read does not wear the --locked red this room keeps for a medical
// or safeguarding fact (red itself is not reserved, OD-2026-09-29-001).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import EscalationsPage from './page';
import { ARM_SETTLE_MS } from '@/components/ArmedButton';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';
import {
  CLEARANCE_BOARD_PAGE,
  DECISION_LOOP_PAGE,
  takeArrivalAthlete,
} from '@/components/decisionLoopArrival';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, onClick }: { readonly children: ReactNode; readonly href: string; readonly onClick?: (event: MouseEvent) => void }) => (
    <a href={href} onClick={(event) => { event.preventDefault(); onClick?.(event.nativeEvent); }}>{children}</a>
  ),
}));

// A refusal is a 4xx unless a test names another status (only a 4xx is a
// refusal; a 5xx is a reply whose result is not known).
function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 403) {
  return { ok, status, json: async () => body } as Response;
}

const ESCALATION = {
  escalation_id: 'esc-1',
  source_type: 'pain_report' as const,
  athlete_id: 'ath-1',
  severity: 'critical' as const,
  reason: 'Reported pain in the same joint three sessions running.',
  status: 'open' as const,
  escalated_to_role: 'organization_admin',
  created_at: '2026-08-10T12:00:00.000Z',
};

const originalFetch = global.fetch;
const originalPrompt = window.prompt;

afterEach(() => {
  global.fetch = originalFetch;
  window.prompt = originalPrompt;
  jest.clearAllMocks();
});

/**
 * The page reads its own role through a POST to the session route, so an admin
 * board needs that answered before Resolve is offered at all.
 */
function mockAdminFetch(options: { escalations?: unknown[]; listOk?: boolean; post?: () => Response } = {}) {
  const posted: Array<Record<string, unknown>> = [];
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/auth/session')) {
      return jsonResponse({ ok: true, role: 'admin' });
    }
    if (init?.method === 'POST') {
      posted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      if (options.post) return options.post();
      return jsonResponse({ ok: true });
    }
    if (options.listOk === false) {
      return jsonResponse({ error: 'Unable to load escalations.' }, false);
    }
    return jsonResponse({ ok: true, escalations: options.escalations ?? [ESCALATION] });
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return { posted };
}

async function openResolveDialog() {
  await screen.findByText('Reported pain in the same joint three sessions running.');
  const resolve = await screen.findByRole('button', { name: 'Resolve' });
  fireEvent.click(resolve);
  return screen.findByRole('dialog');
}

test('resolving asks for the durable reason in the room, never in browser chrome', async () => {
  window.prompt = jest.fn();
  const harness = mockAdminFetch();

  render(<EscalationsPage />);
  const dialog = await openResolveDialog();

  expect(dialog.getAttribute('aria-modal')).toBe('true');
  expect(within(dialog).getByRole('heading', { name: 'Close this escalation' })).toBeTruthy();

  fireEvent.change(within(dialog).getByRole('textbox'), {
    target: { value: 'Seen by the office; hold placed and guardian called.' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Resolve' }));

  await waitFor(() => expect(screen.getByText('Escalation resolved.')).toBeTruthy());
  expect(harness.posted).toEqual([
    {
      action: 'resolve',
      escalation_id: 'esc-1',
      resolution_note: 'Seen by the office; hold placed and guardian called.',
    },
  ]);
  expect(window.prompt).not.toHaveBeenCalled();
});

test('an empty resolution note closes nothing and says so inside the dialog', async () => {
  window.prompt = jest.fn();
  const harness = mockAdminFetch();

  render(<EscalationsPage />);
  const dialog = await openResolveDialog();

  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '   ' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Resolve' }));

  const stillOpen = await screen.findByRole('dialog');
  expect(within(stillOpen).getByText(/needs a stated reason/)).toBeTruthy();
  expect(harness.posted).toHaveLength(0);
});

test('cancelling the dialog resolves nothing', async () => {
  window.prompt = jest.fn();
  const harness = mockAdminFetch();

  render(<EscalationsPage />);
  const dialog = await openResolveDialog();

  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(harness.posted).toHaveLength(0);
  expect(window.prompt).not.toHaveBeenCalled();
});

test('a queue that would not load is not stamped as a medical emergency', async () => {
  mockAdminFetch({ listOk: false });

  render(<EscalationsPage />);

  const alert = await screen.findByRole('alert');
  expect(alert.className).toContain('alert--warning');
  expect(alert.className).not.toContain('alert--critical');
  // Law 3: the glyph and the uppercase label carry it, never the colour alone.
  expect(within(alert).getByText('Attention')).toBeTruthy();
  expect(within(alert).getByText('Unable to load escalations.')).toBeTruthy();
});

// The list under the tiles already said "unavailable, not empty" after a failed
// read. The three tiles above it did not: the catch empties `items`, so they
// counted that empty array and read Critical 0 / High 0 / Total 0.
// Pain reports have their own tile (#1528 Q3).
function tileValues() {
  return ['Critical (this view)', 'High (this view)', 'Pain reports (this view)', 'Total (this view)'].map(
    (label) => screen.getByText(label).parentElement?.textContent?.replace(label, ''),
  );
}

test.each<[string, () => Promise<Response>]>([
  ['answers non-ok', async () => jsonResponse({ error: 'Unable to load escalations.' }, false)],
  ['rejects', async () => { throw new Error('network down'); }],
  ['rejects with no message', async () => { throw new Error(''); }],
  [
    'answers 200 with a body that will not parse',
    async () => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token'); } }) as unknown as Response,
  ],
  ['answers 200 without a list', async () => jsonResponse({ ok: true })],
])('the count tiles say unavailable, never zero, when the read %s', async (_label, listRead) => {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes('/auth/session')) return jsonResponse({ ok: true, role: 'admin' });
    return listRead();
  }) as unknown as typeof fetch;

  render(<EscalationsPage />);

  expect(await screen.findByText('Escalations could not be loaded')).toBeTruthy();
  expect(tileValues()).toEqual(['Unavailable', 'Unavailable', 'Unavailable', 'Unavailable']);
  expect(screen.queryByText('Nothing in this view')).toBeNull();
});

test('the count tiles still read zero when the read succeeded and nothing is open', async () => {
  mockAdminFetch({ escalations: [] });

  render(<EscalationsPage />);

  expect(await screen.findByText('Nothing in this view')).toBeTruthy();
  expect(tileValues()).toEqual(['0', '0', '0', '0']);
});

test('the page says no email says what happened, and an alert email is only "open the app" (lane W4-1)', async () => {
  mockAdminFetch({ escalations: [] });

  const { container } = render(<EscalationsPage />);

  await screen.findByText('Nothing in this view');
  const text = container.textContent ?? '';
  expect(text).toContain('No email says what happened');
  expect(text).toContain('Staff who switch email alerts on get only “open the app”.');
  expect(text).not.toContain('sends no email');
});

test('the count tiles count what was read', async () => {
  mockAdminFetch();

  render(<EscalationsPage />);

  await screen.findByText('Reported pain in the same joint three sessions running.');
  expect(tileValues()).toEqual(['1', '0', '0', '1']);
});

describe('a pain-report escalation reads "Pain report", not a severity word (#1528)', () => {
  const FROM_NEAR_MISS = {
    ...ESCALATION,
    escalation_id: 'esc-pain',
    reason: 'Pain 9/10 reported after sparring.',
    metadata: { trigger: 'athlete_pain_report', near_miss_id: 'nm-1' },
  };
  const REPEATED = {
    ...ESCALATION,
    escalation_id: 'esc-pattern',
    severity: 'high' as const,
    reason: 'Pain reported three sessions running.',
    metadata: { trigger_key: 'athlete_pain_report' },
  };
  const OTHER = {
    ...ESCALATION,
    escalation_id: 'esc-other',
    source_type: 'incident' as const,
    severity: 'moderate' as const,
    reason: 'Bloody nose during drills.',
    metadata: null,
  };

  const row = (reason: string) => screen.getByText(reason).closest('tr') as HTMLElement;
  const badgeOf = (reason: string) => row(reason).querySelector('.badge') as HTMLElement;
  const SEVERITY_WORD = /\b(low|moderate|high|critical)\b/i;

  test('the badge says "Pain report" for trigger and trigger_key, keeps its colour, and a non-pain row keeps its word (#1528)', async () => {
    mockAdminFetch({ escalations: [FROM_NEAR_MISS, REPEATED, OTHER] });

    render(<EscalationsPage />);
    await screen.findByText(FROM_NEAR_MISS.reason);

    const critical = badgeOf(FROM_NEAR_MISS.reason);
    // OW25-48 A: critical wears --restricted and ▲; --locked is a medical stop.
    expect(critical.textContent).toBe('▲Pain report');
    expect(critical.className).toContain('badge--restricted');
    expect(critical.className).not.toContain('badge--locked');
    expect(row(FROM_NEAR_MISS.reason).textContent).not.toMatch(SEVERITY_WORD);

    const high = badgeOf(REPEATED.reason);
    expect(high.textContent).toBe('▲Pain report');
    expect(high.className).toContain('badge--restricted');
    expect(row(REPEATED.reason).textContent).not.toMatch(SEVERITY_WORD);

    const other = badgeOf(OTHER.reason);
    expect(other.textContent).toBe('◉moderate');
    expect(other.className).toContain('badge--monitor');
  });

  test('the resolve dialog names a pain report the same way, and another escalation by its word (#1528)', async () => {
    mockAdminFetch({ escalations: [FROM_NEAR_MISS, OTHER] });

    render(<EscalationsPage />);
    await screen.findByText(FROM_NEAR_MISS.reason);

    fireEvent.click(within(row(FROM_NEAR_MISS.reason)).getByRole('button', { name: 'Resolve' }));
    let dialog = await screen.findByRole('dialog');
    const eyebrow = dialog.querySelector('.t-eyebrow') as HTMLElement;
    expect(eyebrow.textContent).toMatch(/· Pain report$/);
    expect(eyebrow.textContent).not.toMatch(SEVERITY_WORD);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(within(row(OTHER.reason)).getByRole('button', { name: 'Resolve' }));
    dialog = await screen.findByRole('dialog');
    expect((dialog.querySelector('.t-eyebrow') as HTMLElement).textContent).toMatch(/· moderate$/);
  });

  test('the tiles count pain reports on their own, not inside Critical or High (#1528 Q3)', async () => {
    const CRITICAL_OTHER = { ...OTHER, escalation_id: 'esc-crit', severity: 'critical' as const, reason: 'Head contact without clearance.' };
    mockAdminFetch({ escalations: [FROM_NEAR_MISS, REPEATED, OTHER, CRITICAL_OTHER] });

    render(<EscalationsPage />);
    await screen.findByText(FROM_NEAR_MISS.reason);

    // Critical 1 (not 2), High 0 (not 1), Pain reports 2, Total every row.
    expect(tileValues()).toEqual(['1', '0', '2', '4']);
  });

  test('a moderate pain-pattern escalation is in Total only, as any moderate is (#1528 Q3)', async () => {
    const MODERATE_PATTERN = { ...REPEATED, escalation_id: 'esc-mod', severity: 'moderate' as const, reason: 'Pain twice this month.' };
    mockAdminFetch({ escalations: [FROM_NEAR_MISS, MODERATE_PATTERN] });

    render(<EscalationsPage />);
    await screen.findByText(FROM_NEAR_MISS.reason);

    // The same set the header badge counts apart: high and critical only.
    expect(tileValues()).toEqual(['0', '0', '1', '2']);
  });
});

// Lane AS-5 (app scrub CS-08): each row reaches the athlete's Clearance Board
// row and Decision Loop, and the queue links Safety Flags once. The athlete
// goes in page memory, never in an address.
describe('a row reaches the athlete; the queue reaches Safety Flags (lane AS-5)', () => {
  afterEach(() => {
    takeArrivalAthlete(CLEARANCE_BOARD_PAGE);
    takeArrivalAthlete(DECISION_LOOP_PAGE);
    // Unmount first: clearing the session while the page is mounted
    // re-renders its RoleLinks outside act().
    cleanup();
    clearRoleSession();
  });

  const row = async () =>
    (await screen.findByText('Reported pain in the same joint three sessions running.')).closest('tr') as HTMLElement;

  test('the athlete cell links both pages by their titles, with no athlete id in either address', async () => {
    mockAdminFetch();
    render(<EscalationsPage />);
    const cells = within(await row());

    expect(cells.getByRole('link', { name: 'Clearance Board' }).getAttribute('href')).toBe('/coach/sports-medicine');
    expect(cells.getByRole('link', { name: 'SHADOW Decision Loop' }).getAttribute('href')).toBe('/coach/decision-loop');
    for (const link of cells.getAllByRole('link')) {
      expect(link.getAttribute('href')).not.toContain('ath-1');
    }
  });

  test('each link hands the row\'s athlete to its own page only', async () => {
    mockAdminFetch();
    render(<EscalationsPage />);
    const cells = within(await row());

    fireEvent.click(cells.getByRole('link', { name: 'Clearance Board' }));
    expect(takeArrivalAthlete(DECISION_LOOP_PAGE)).toBeNull();
    fireEvent.click(cells.getByRole('link', { name: 'Clearance Board' }));
    expect(takeArrivalAthlete(CLEARANCE_BOARD_PAGE)).toBe('ath-1');

    fireEvent.click(cells.getByRole('link', { name: 'SHADOW Decision Loop' }));
    expect(takeArrivalAthlete(DECISION_LOOP_PAGE)).toBe('ath-1');
  });

  test.each([
    ['ctrl', { ctrlKey: true }],
    ['cmd', { metaKey: true }],
    ['shift', { shiftKey: true }],
    ['alt', { altKey: true }],
    ['middle button', { button: 1 }],
  ])('a %s click, which opens another tab, hands nothing over', async (_name, init) => {
    mockAdminFetch();
    render(<EscalationsPage />);
    const cells = within(await row());
    // Read after each click: a second hand-off would replace the first, and
    // a wrong-page read spends it, so reading both at the end hides a leak.
    fireEvent.click(cells.getByRole('link', { name: 'Clearance Board' }), init);
    expect(takeArrivalAthlete(CLEARANCE_BOARD_PAGE)).toBeNull();
    fireEvent.click(cells.getByRole('link', { name: 'SHADOW Decision Loop' }), init);
    expect(takeArrivalAthlete(DECISION_LOOP_PAGE)).toBeNull();
  });

  // The row links are plain links, offered to everyone this queue admits, so
  // each page they open must admit exactly those roles; Safety Flags is a
  // RoleLink whose list must be its page's gate.
  test('every page these links open admits exactly the roles the link is shown to', () => {
    const gate = (route: string) => {
      const source = readFileSync(path.join(__dirname, '..', '..', ...route.split('/').filter(Boolean), 'page.tsx'), 'utf8');
      const match = source.match(/allowedRoles=\{\[([^\]]*)\]\}/);
      return match ? [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort() : null;
    };
    const queue = gate('/admin/escalations');
    expect(queue).toEqual(['admin', 'coach']);
    expect(gate('/coach/sports-medicine')).toEqual(queue);
    expect(gate('/coach/decision-loop')).toEqual(queue);
    const own = readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
    const safetyFlags = own.match(/<RoleLink href="\/admin\/safety-flags" roles=\{\[([^\]]*)\]\}/);
    expect(safetyFlags).not.toBeNull();
    expect([...safetyFlags![1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()).toEqual(gate('/admin/safety-flags'));
  });

  test.each(['coach', 'admin'] as const)('a %s is offered Safety Flags', async (role) => {
    createPersistentRoleSession(role);
    mockAdminFetch();
    render(<EscalationsPage />);
    await row();
    expect(screen.getByRole('link', { name: 'Safety Flags' }).getAttribute('href')).toBe('/admin/safety-flags');
  });
});

// Lane AS-10, AS10-5 (app scrub OFF-11): the queue leads back to Safety Review,
// which admits an admin only, so a coach is not offered it.
describe('the queue links Safety Review for an admin only (lane AS-10)', () => {
  afterEach(() => {
    cleanup();
    clearRoleSession();
  });

  test('an admin is offered Safety Review', async () => {
    createPersistentRoleSession('admin');
    mockAdminFetch();
    render(<EscalationsPage />);
    expect((await screen.findByRole('link', { name: 'Safety Review' })).getAttribute('href')).toBe('/admin/safety-review');
  });

  test('a coach is not', async () => {
    createPersistentRoleSession('coach');
    mockAdminFetch();
    render(<EscalationsPage />);
    await screen.findByRole('link', { name: 'Safety Flags' });
    expect(screen.queryByRole('link', { name: 'Safety Review' })).toBeNull();
  });
});

// Lane AS5-REST, AS5-4 (app scrub CS-08; #2131 QR6 = A): Acknowledge is the
// armed second press here too, as F-129 made it on the coach home (Jason's
// "Small fixes bundle", OWNER_DECISIONS.md:6629). One press only arms it.
test('Acknowledge is the armed second press: one press arms it, the second sends it', async () => {
  const harness = mockAdminFetch();
  let now = Date.parse('2026-11-23T08:00:00Z');
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
  try {
    render(<EscalationsPage />);
    const ack = await screen.findByRole('button', { name: 'Acknowledge' });
    now += ARM_SETTLE_MS;
    fireEvent.click(ack);
    expect(harness.posted).toEqual([]);
    const armed = screen.getByRole('button', { name: /^Press again: acknowledge / });
    // This page never shows an athlete id, not even on the armed button.
    expect(armed.textContent).not.toContain('ath-1');
    now += ARM_SETTLE_MS;
    fireEvent.click(armed);
    await waitFor(() => expect(harness.posted).toEqual([{ action: 'acknowledge', escalation_id: 'esc-1' }]));
    expect(await screen.findByText('Escalation acknowledged.')).toBeTruthy();
  } finally {
    clock.mockRestore();
  }
});

// DR-25, Q12 A on #2139: a pain-note escalation offers "Read the note"; no other row does.
test('only a pain-note escalation offers Read the note, and the press reads that row\'s note', async () => {
  const NOTE_ROW = {
    ...ESCALATION,
    escalation_id: 'esc-note',
    source_type: 'athlete_voice' as const,
    severity: 'high' as const,
    reason: 'An athlete wrote a note on a pain report that needs a person to read it.',
    metadata: { channel: 'pain_report_note', near_miss_id: 'nm-77' },
  };
  const CHAT_ROW = {
    ...ESCALATION,
    escalation_id: 'esc-chat',
    source_type: 'athlete_voice' as const,
    reason: 'An athlete said something in SHADOW chat.',
    metadata: { channel: 'shadow_chat', conversation_id: 'c1' },
  };
  const reads: string[] = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/auth/session')) return jsonResponse({ ok: true, role: 'admin' });
    if (url.includes('/pain-reports/')) {
      reads.push(url);
      return jsonResponse({ ok: true, note: 'My coach hits me', noteAdminOnly: true });
    }
    return jsonResponse({ ok: true, escalations: [NOTE_ROW, CHAT_ROW] });
  }) as unknown as typeof fetch;

  render(<EscalationsPage />);
  const noteRow = (await screen.findByText(NOTE_ROW.reason)).closest('tr') as HTMLElement;
  const chatRow = screen.getByText(CHAT_ROW.reason).closest('tr') as HTMLElement;
  expect(within(chatRow).queryByRole('button', { name: 'Read the note' })).toBeNull();
  expect(reads).toEqual([]);

  fireEvent.click(within(noteRow).getByRole('button', { name: 'Read the note' }));
  expect(await within(noteRow).findByText('My coach hits me')).toBeTruthy();
  expect(reads).toEqual(['/api/pilot/coach/pain-reports/nm-77/note']);
  expect(within(noteRow).getByText("Only admins see this note. A coach's review does not cover it.")).toBeTruthy();
});

// 9B-F2: a tab's read that answers after the reader has moved on must not
// fill the list. Open -> All -> Open: the All read is held and answers last.
test('a late answer for a tab the reader has left does not replace the tab on screen', async () => {
  const OPEN_ROW = { ...ESCALATION, escalation_id: 'esc-open', reason: 'Open row only.' };
  const RESOLVED_ROW = {
    ...ESCALATION,
    escalation_id: 'esc-closed',
    status: 'resolved' as const,
    reason: 'A row the Open tab must not show.',
  };
  let releaseAll: () => void = () => undefined;
  const allHeld = new Promise<void>((resolve) => { releaseAll = resolve; });
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/auth/session')) return jsonResponse({ ok: true, role: 'admin' });
    if (url.includes('/api/pilot/escalations?status=open')) return jsonResponse({ ok: true, escalations: [OPEN_ROW] });
    if (url.endsWith('/api/pilot/escalations')) {
      await allHeld;
      return jsonResponse({ ok: true, escalations: [OPEN_ROW, RESOLVED_ROW] });
    }
    return jsonResponse({ ok: true, items: [] });
  }) as unknown as typeof fetch;

  render(<EscalationsPage />);
  await screen.findByText(OPEN_ROW.reason);

  fireEvent.click(screen.getByRole('button', { name: 'All' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open' }));
  await waitFor(() => {
    const calls = (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url));
    expect(calls.filter((url) => url.includes('status=open'))).toHaveLength(2);
  });
  releaseAll();
  // Let the held All answer land, then check the Open tab still shows Open.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await waitFor(() => expect(screen.getByText(OPEN_ROW.reason)).toBeTruthy());
  expect(screen.queryByText(RESOLVED_ROW.reason)).toBeNull();
});

// 9B-F7: the note the Resolve dialog asks for is shown on the resolved row.
test('a resolved row shows when it was closed and why', async () => {
  const RESOLVED = {
    ...ESCALATION,
    status: 'resolved' as const,
    resolution_note: 'Seen by the office; guardian called.',
    resolved_at: '2026-08-11T14:00:00.000Z',
  };
  const LEGACY = {
    ...ESCALATION,
    escalation_id: 'esc-legacy',
    status: 'resolved' as const,
    reason: 'Closed before a reason was required.',
    resolution_note: '',
    resolved_at: '2026-08-11T15:00:00.000Z',
  };
  mockAdminFetch({ escalations: [RESOLVED, LEGACY] });

  render(<EscalationsPage />);
  const row = (await screen.findByText(ESCALATION.reason)).closest('tr') as HTMLElement;
  expect(within(row).getByText('Seen by the office; guardian called.')).toBeTruthy();
  expect(within(row).getByText('Why it was closed:', { exact: false })).toBeTruthy();
  expect(within(row).getByText(/^Closed /)).toBeTruthy();
  expect(within(row).queryByRole('button', { name: 'Resolve' })).toBeNull();

  const legacyRow = screen.getByText(LEGACY.reason).closest('tr') as HTMLElement;
  expect(within(legacyRow).getByText('No reason was recorded.')).toBeTruthy();
});

// 9B-F2: an action that finishes after a tab switch reloads the tab on
// screen, not the one open when it was pressed.
test('a scan that finishes after a tab switch reloads the tab on screen', async () => {
  const OPEN_ROW = { ...ESCALATION, escalation_id: 'esc-open', reason: 'Open row only.' };
  const ALL_ONLY = { ...ESCALATION, escalation_id: 'esc-all', status: 'resolved' as const, reason: 'Shown under All.' };
  let releaseScan: () => void = () => undefined;
  const scanHeld = new Promise<void>((resolve) => { releaseScan = resolve; });
  const reads: string[] = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/auth/session')) return jsonResponse({ ok: true, role: 'admin' });
    if (init?.method === 'POST') {
      await scanHeld;
      return jsonResponse({ ok: true, filed_count: 0 });
    }
    if (url.includes('/api/pilot/escalations')) {
      reads.push(url);
      return jsonResponse({
        ok: true,
        escalations: url.includes('status=open') ? [OPEN_ROW] : [OPEN_ROW, ALL_ONLY],
      });
    }
    return jsonResponse({ ok: true, items: [] });
  }) as unknown as typeof fetch;

  render(<EscalationsPage />);
  await screen.findByText(OPEN_ROW.reason);
  fireEvent.click(await screen.findByRole('button', { name: 'Scan for repeated patterns' }));
  fireEvent.click(screen.getByRole('button', { name: 'All' }));
  await screen.findByText(ALL_ONLY.reason);

  releaseScan();
  await screen.findByText('Scan complete: no new patterns crossed the threshold.');
  await waitFor(() => expect(reads).toHaveLength(3));
  expect(reads[2]).not.toContain('status=open');
  expect(screen.getByText(ALL_ONLY.reason)).toBeTruthy();
});

// ADMINRECS-1, 32B-F2: the dialog closes only once the escalation is known to
// be resolved. A refusal keeps it open with the reason; a lost reply reads the
// record again and says what it shows; a failed re-read never clears the list.
describe('closing an escalation that fails or whose reply is lost (ADMINRECS-1, 32B-F2)', () => {
  const REASON = 'Seen by the office; guardian called.';

  function harness(options: { post: () => Promise<Response>; reads: Array<() => Promise<Response>> }) {
    const gets: string[] = [];
    let readIndex = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/session')) return jsonResponse({ ok: true, role: 'admin' });
      if (url.includes('/athletes/list')) return jsonResponse({ ok: true, items: [] });
      if (init?.method === 'POST') return options.post();
      gets.push(url);
      // The first read is the page's own load; later ones are the re-reads.
      if (gets.length === 1) return jsonResponse({ ok: true, escalations: [ESCALATION] });
      const next = options.reads[Math.min(readIndex, options.reads.length - 1)];
      readIndex += 1;
      return next();
    }) as unknown as typeof fetch;
    return { gets };
  }

  async function pressResolve() {
    render(<EscalationsPage />);
    const dialog = await openResolveDialog();
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: REASON } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Resolve' }));
  }

  test('a refusal keeps the dialog open with the reason and the server\'s words, and reads the list again', async () => {
    const h = harness({
      post: async () => jsonResponse({ error: 'Forbidden: only organization_admin/admin can resolve an escalation' }, false),
      reads: [async () => jsonResponse({ ok: true, escalations: [ESCALATION] })],
    });
    await pressResolve();
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByText(/^Not resolved: Forbidden/)).toBeTruthy());
    expect(document.activeElement).toBe(within(dialog).getByRole('textbox'));
    expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(REASON);
    expect(h.gets.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('Escalation resolved.')).toBeNull();
  });

  test('a lost reply, and the record shows it resolved: says what the record shows, and closes', async () => {
    harness({
      post: async () => { throw new TypeError('Failed to fetch'); },
      reads: [async () => jsonResponse({ ok: true, escalations: [{ ...ESCALATION, status: 'resolved' }] })],
    });
    await pressResolve();
    await waitFor(() => expect(screen.getByText('The record shows this escalation resolved.')).toBeTruthy());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Escalation resolved.')).toBeNull();
  });

  test('a lost reply, and the record shows it open: the dialog stays with the reason', async () => {
    harness({
      post: async () => ({ ok: true, json: async () => { throw new SyntaxError('cut off'); } }) as unknown as Response,
      reads: [async () => jsonResponse({ ok: true, escalations: [ESCALATION] })],
    });
    await pressResolve();
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByText('The record does not show it resolved yet. Your reason is still here.')).toBeTruthy());
    expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(REASON);
  });

  test('a refusal because it is already resolved: says what the record shows, not "Not resolved"', async () => {
    harness({
      post: async () => jsonResponse({ error: "Unsupported transition: escalation is 'resolved' and cannot move to 'resolved'" }, false),
      reads: [async () => jsonResponse({ ok: true, escalations: [{ ...ESCALATION, status: 'resolved' }] })],
    });
    await pressResolve();
    await waitFor(() => expect(screen.getByText('The record shows this escalation resolved.')).toBeTruthy());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/^Not resolved:/)).toBeNull();
  });

  test('a lost reply, and the re-read no longer lists it: still not known, not "could not be read"', async () => {
    harness({
      post: async () => { throw new TypeError('Failed to fetch'); },
      reads: [async () => jsonResponse({ ok: true, escalations: [] })],
    });
    await pressResolve();
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByText(/^Still not known whether it was resolved: the list no longer shows this escalation\./)).toBeTruthy());
    expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(REASON);
  });

  test('while the close is being sent, Escape and Cancel do not dismiss the dialog', async () => {
    let answer: (value: Response) => void = () => undefined;
    harness({
      post: () => new Promise<Response>((resolve) => { answer = resolve; }),
      reads: [async () => jsonResponse({ ok: true, escalations: [] })],
    });
    await pressResolve();
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Resolving…' })).toBeTruthy());
    expect(dialog.closest('.room')).toBeNull();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(REASON);
    answer(jsonResponse({ ok: true }));
    await waitFor(() => expect(screen.getByText('Escalation resolved.')).toBeTruthy());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('a lost reply and a failed re-read: still not known, and the list on screen is kept', async () => {
    harness({
      post: async () => { throw new TypeError('Failed to fetch'); },
      reads: [async () => { throw new TypeError('Failed to fetch'); }],
    });
    await pressResolve();
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByText(/^Still not known whether it was resolved/)).toBeTruthy());
    expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(REASON);
    expect(screen.getByText(ESCALATION.reason)).toBeTruthy();
    expect(screen.queryByText('Unable to load escalations.')).toBeNull();
  });
});

// ADMINRECS-2 (36-F14, 36-F13, and a 5xx on Resolve). The reads are scripted in
// order: the page's own load first, then whatever follows. A GET with no
// ?status= is the record read (or the All tab); one with ?status= is a tab read.
describe('closing an escalation: the row follows the record, and the box stops waiting (ADMINRECS-2)', () => {
  const REASON = 'Seen by the office; guardian called.';
  const RESOLVED = { ...ESCALATION, status: 'resolved' as const, resolution_note: REASON, resolved_at: '2026-08-11T14:00:00.000Z' };
  const failed = async (): Promise<Response> => { throw new TypeError('Failed to fetch'); };
  const never = (): Promise<Response> => new Promise<Response>(() => undefined);

  function scripted(options: { post: () => Promise<Response>; gets: Array<() => Promise<Response>> }) {
    const urls: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/session')) return jsonResponse({ ok: true, role: 'admin' });
      if (url.includes('/athletes/list')) return jsonResponse({ ok: true, items: [] });
      if (init?.method === 'POST') return options.post();
      urls.push(url);
      const next = options.gets[urls.length - 1] ?? options.gets[options.gets.length - 1];
      return next();
    }) as unknown as typeof fetch;
    return { urls };
  }

  async function pressResolve(tab?: 'All') {
    render(<EscalationsPage />);
    if (tab) {
      await screen.findByText(ESCALATION.reason);
      fireEvent.click(screen.getByRole('button', { name: tab }));
    }
    const dialog = await openResolveDialog();
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: REASON } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Resolve' }));
    return dialog;
  }

  const staleLine = /The list could not be read again\. It shows what was read before/;

  describe('36-F14: the record shows it resolved and the tab could not be read again', () => {
    test('on Open: the row leaves the list, the tiles and the empty line say the read failed', async () => {
      scripted({
        post: failed,
        gets: [
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), // the Open tab
          async () => jsonResponse({ ok: true, escalations: [RESOLVED] }), // the record
          failed, // the Open tab again
        ],
      });
      await pressResolve();
      await waitFor(() => expect(screen.getByText('The record shows this escalation resolved.')).toBeTruthy());
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByText(ESCALATION.reason)).toBeNull();
      expect(screen.getByText(staleLine)).toBeTruthy();
      expect(screen.getAllByText('Unavailable')).toHaveLength(4);
      expect(screen.getByText('Escalations could not be read again')).toBeTruthy();
      expect(screen.queryByText(/escalations right now/)).toBeNull();
    });

    test('on All: the row stays, and reads resolved with its reason', async () => {
      scripted({
        post: failed,
        gets: [
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), // the Open tab
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), // the All tab
          async () => jsonResponse({ ok: true, escalations: [RESOLVED] }), // the record
          failed, // the All tab again
        ],
      });
      await pressResolve('All');
      await waitFor(() => expect(screen.getByText('The record shows this escalation resolved.')).toBeTruthy());
      const row = screen.getByText(ESCALATION.reason).closest('tr') as HTMLElement;
      expect(within(row).getByText(REASON)).toBeTruthy();
      expect(within(row).queryByRole('button', { name: 'Resolve' })).toBeNull();
      expect(screen.getByText(staleLine)).toBeTruthy();
      expect(screen.getAllByText('Unavailable')).toHaveLength(4);
    });

    test('a refusal because it is already resolved, then a failed re-read: the same', async () => {
      scripted({
        post: async () => jsonResponse({ error: "Unsupported transition: escalation is 'resolved'" }, false, 409),
        gets: [
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }),
          async () => jsonResponse({ ok: true, escalations: [RESOLVED] }),
          failed,
        ],
      });
      await pressResolve();
      await waitFor(() => expect(screen.getByText('The record shows this escalation resolved.')).toBeTruthy());
      expect(screen.queryByText(ESCALATION.reason)).toBeNull();
      expect(screen.getByText(staleLine)).toBeTruthy();
    });

    test('a re-read overtaken by a tab switch touches nothing, even when it then fails', async () => {
      let failReread: (error: Error) => void = () => undefined;
      scripted({
        post: failed,
        gets: [
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), // the Open tab
          async () => jsonResponse({ ok: true, escalations: [RESOLVED] }), // the record
          () => new Promise<Response>((_, reject) => { failReread = reject; }), // the Open tab again, held
          async () => jsonResponse({ ok: true, escalations: [RESOLVED] }), // the All tab
        ],
      });
      await pressResolve();
      await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.filter(([u]) => !String(u).includes('/auth/') && !String(u).includes('/athletes/')).length).toBeGreaterThanOrEqual(4));
      fireEvent.click(screen.getByRole('button', { name: 'All' }));
      await waitFor(() => expect(screen.getByText(REASON)).toBeTruthy());
      failReread(new TypeError('Failed to fetch'));
      await waitFor(() => expect(screen.getByText('The record shows this escalation resolved.')).toBeTruthy());
      expect(screen.queryByText(staleLine)).toBeNull();
      expect(screen.queryByText('Unavailable')).toBeNull();
      expect(screen.getByText(ESCALATION.reason)).toBeTruthy();
    });

    test('with no list on screen (a tab still loading), a failed re-read says the list could not be loaded, not "Loading" for good', async () => {
      let releaseRecord: (response: Response) => void = () => undefined;
      scripted({
        post: failed,
        gets: [
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), // the Open tab
          () => new Promise<Response>((resolve) => { releaseRecord = resolve; }), // the record, held
          never, // the All tab's own read, which the re-read takes over
          failed, // the re-read of All
        ],
      });
      const dialog = await pressResolve();
      await waitFor(() => expect(within(dialog).getByText('Not known whether it was resolved. Reading it again…')).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: 'All' }));
      await waitFor(() => expect(screen.getByText('Loading escalations…')).toBeTruthy());
      releaseRecord(jsonResponse({ ok: true, escalations: [RESOLVED] }));
      await waitFor(() => expect(screen.getByText('Escalations could not be loaded')).toBeTruthy());
      expect(screen.queryByText('Loading escalations…')).toBeNull();
      expect(screen.getByText('The record shows this escalation resolved.')).toBeTruthy();
    });

    test('changing tab clears the line and the tiles count again', async () => {
      scripted({
        post: failed,
        gets: [
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }),
          async () => jsonResponse({ ok: true, escalations: [RESOLVED] }),
          failed,
          async () => jsonResponse({ ok: true, escalations: [RESOLVED] }), // the All tab
        ],
      });
      await pressResolve();
      await waitFor(() => expect(screen.getByText(staleLine)).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: 'All' }));
      await waitFor(() => expect(screen.getByText(ESCALATION.reason)).toBeTruthy());
      expect(screen.queryByText(staleLine)).toBeNull();
      expect(screen.queryByText('Unavailable')).toBeNull();
    });
  });

  describe('36-F13: after 15 seconds with no answer, the box stops waiting', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    async function elapse(ms: number) {
      await act(async () => {
        jest.advanceTimersByTime(ms);
      });
    }

    test('a close that never answers: nothing is said before 15 s; then not known, the record is read, and the reason stays', async () => {
      scripted({
        post: never,
        gets: [
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }),
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), // the record: still open
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }),
        ],
      });
      const dialog = await pressResolve();
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Resolving…' })).toBeTruthy());
      await elapse(14_900);
      expect(within(dialog).getByRole('button', { name: 'Resolving…' })).toBeTruthy();
      expect(within(dialog).queryByText(/Not known/)).toBeNull();
      await elapse(200);
      // The server may still be working on it: an open record is not its answer.
      await waitFor(() => expect(within(dialog).getByText('The record does not show it resolved yet. Your reason is still here.')).toBeTruthy());
      expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(REASON);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    test('a close that never answers and a record read that never answers: still not known after another 15 s', async () => {
      scripted({
        post: never,
        gets: [async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), never, never],
      });
      const dialog = await pressResolve();
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Resolving…' })).toBeTruthy());
      await elapse(15_000);
      await waitFor(() => expect(within(dialog).getByText('Not known whether it was resolved. Reading it again…')).toBeTruthy());
      await elapse(15_000);
      await elapse(15_000);
      await waitFor(() => expect(within(dialog).getByText('Still not known whether it was resolved: the record could not be read. Your reason is still here.')).toBeTruthy());
      expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(REASON);
      expect(within(dialog).getByRole('button', { name: 'Resolve' })).toBeTruthy();
      // The tab re-read ran out of time too: the list kept says so.
      expect(screen.getByText(staleLine)).toBeTruthy();
      expect(screen.getByText(ESCALATION.reason)).toBeTruthy();
    });
  });

  describe('the dialog says the newest read, so it never contradicts the row', () => {
    test('the record read shows it open, then the re-read shows it resolved (All): the dialog says resolved and closes', async () => {
      scripted({
        post: failed,
        gets: [
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), // the Open tab
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), // the All tab
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), // the record: still open
          async () => jsonResponse({ ok: true, escalations: [RESOLVED] }), // the All tab again: the close landed
        ],
      });
      await pressResolve('All');
      await waitFor(() => expect(screen.getByText('The record shows this escalation resolved.')).toBeTruthy());
      expect(screen.queryByRole('dialog')).toBeNull();
      const row = screen.getByText(ESCALATION.reason).closest('tr') as HTMLElement;
      expect(within(row).getByText(REASON)).toBeTruthy();
    });

    test('the record read shows it open, then the Open tab no longer lists it: not known, not "not resolved yet"', async () => {
      scripted({
        post: failed,
        gets: [
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), // the Open tab
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), // the record: still open
          async () => jsonResponse({ ok: true, escalations: [] }), // the Open tab again: it moved
        ],
      });
      const dialog = await pressResolve();
      await waitFor(() => expect(within(dialog).getByText(/^Still not known whether it was resolved: the list no longer shows this escalation\./)).toBeTruthy());
      expect(within(dialog).queryByText(/resolved yet/)).toBeNull();
      expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(REASON);
    });

    test('the record could not be read, and the re-read shows it resolved (All): the dialog says resolved', async () => {
      scripted({
        post: failed,
        gets: [
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), // the Open tab
          async () => jsonResponse({ ok: true, escalations: [ESCALATION] }), // the All tab
          failed, // the record
          async () => jsonResponse({ ok: true, escalations: [RESOLVED] }), // the All tab again
        ],
      });
      await pressResolve('All');
      await waitFor(() => expect(screen.getByText('The record shows this escalation resolved.')).toBeTruthy());
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  test('a server error (5xx) on Resolve is not known, not a refusal', async () => {
    scripted({
      post: async () => jsonResponse({ error: 'Internal error' }, false, 500),
      gets: [
        async () => jsonResponse({ ok: true, escalations: [ESCALATION] }),
        async () => jsonResponse({ ok: true, escalations: [ESCALATION] }),
        async () => jsonResponse({ ok: true, escalations: [ESCALATION] }),
      ],
    });
    const dialog = await pressResolve();
    await waitFor(() => expect(within(dialog).getByText('The record does not show it resolved yet. Your reason is still here.')).toBeTruthy());
    expect(screen.queryByText(/^Not resolved:/)).toBeNull();
    expect((within(dialog).getByRole('textbox') as HTMLTextAreaElement).value).toBe(REASON);
  });
});
