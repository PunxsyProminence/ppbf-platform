/**
 * @jest-environment jsdom
 */

// The register's lifecycle levers. These pin the two ways the buttons could
// mislead an admin: offering an action the server will refuse from the row's
// current state, and claiming success the server never committed.

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import ComplianceCenterPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

function violation(overrides: Record<string, unknown> = {}) {
  return {
    violation_id: 'v1',
    rule_id: 'rule-1',
    athlete_id: 'ath-1',
    severity: 'high',
    status: 'new',
    created_at: '2026-08-10T00:00:00.000Z',
    ...overrides,
  };
}

const originalFetch = global.fetch;
const originalPrompt = window.prompt;

afterEach(() => {
  global.fetch = originalFetch;
  window.prompt = originalPrompt;
  jest.clearAllMocks();
});

/**
 * Resolving or dismissing a violation on a child's record takes a written
 * reason, and that reason used to be collected in window.prompt(): browser
 * chrome, no room, no glyph, no kiosk sizing. It is a role="dialog" now.
 * window.prompt stays mocked in every test that drives one so
 * `expect(window.prompt).not.toHaveBeenCalled()` keeps its teeth -- putting
 * the browser prompt back fails these rather than quietly passing.
 */
async function closeWithReason(reason: string, confirmName: 'Resolve' | 'Dismiss') {
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: reason } });
  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: confirmName }));
  });
}

async function renderWithViolations(
  items: Array<Record<string, unknown>>,
  patchResponse?: () => Response,
  readLimit = 50,
  nextBefore: string | null = null,
) {
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      return patchResponse
        ? patchResponse()
        : ({ ok: true, json: async () => ({ ok: true }) } as Response);
    }
    const one = new URL(String(input), 'http://localhost').searchParams.get('violation_id');
    if (one) {
      return { ok: true, json: async () => ({ items: items.filter((item) => item.violation_id === one), limit: readLimit, next_before: null }) } as Response;
    }
    return { ok: true, json: async () => ({ items, limit: readLimit, next_before: nextBefore }) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  await act(async () => {
    render(<ComplianceCenterPage />);
  });
  return fetchMock;
}

test('a new violation offers acknowledge, escalate, and dismiss -- not resolve', async () => {
  await renderWithViolations([violation()]);

  expect(screen.getByRole('button', { name: 'Acknowledge' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Escalate' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Resolve' })).toBeNull();
});

// Lane N4-01: the one cleared-tonight answer lives on Waiver Compliance. The
// link opens that screen on every athlete, not on its "Missing a waiver"
// default, which would hide an athlete on a hold whose papers are all signed.
// The link is named by its page's title, Waiver Compliance; it was "Cleared
// tonight" (lane AS-10, AS10-6a, OFF-15). It still opens every athlete.
test('the Waiver Compliance link opens Waiver Compliance on every athlete', async () => {
  await renderWithViolations([violation()]);

  expect(screen.getByRole('link', { name: 'Waiver Compliance' }).getAttribute('href')).toBe('/admin/waiver-status?view=all');
  expect(screen.queryByRole('link', { name: 'Cleared tonight' })).toBeNull();
});

test('an escalated violation offers resolve only -- it comes back down the ladder, never dismissed', async () => {
  await renderWithViolations([violation({ status: 'escalated' })]);

  expect(screen.getByRole('button', { name: 'Resolve' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Acknowledge' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Escalate' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
});

test.each(['resolved', 'dismissed'])('a %s violation is terminal: no lifecycle buttons at all', async (status) => {
  await renderWithViolations([violation({ status })]);

  for (const name of ['Acknowledge', 'Escalate', 'Resolve', 'Dismiss']) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
});

// The badge ladder is what a reviewer scans, so these hold the one rule the
// room cannot afford to lose: red is a medical or safeguarding fact.
function badgeFor(text: string): HTMLElement {
  // The status filter bar carries the same words as the badges, so the lookup
  // has to name the badge and not the button beside it.
  const badge = screen.getAllByText(text).find((node) => node.className.includes('badge'));
  expect(badge).toBeTruthy();
  return badge as HTMLElement;
}

test('escalated is a workflow state and does not wear the room\u2019s medical red', async () => {
  await renderWithViolations([violation({ status: 'escalated', severity: 'low' })]);

  const status = badgeFor('escalated');
  expect(status.className).toContain('badge--restricted');
  expect(status.className).not.toContain('badge--locked');
  // A distinct glyph is what keeps it apart from `new` now that they share a
  // rung -- Law 3 was never colour's job alone.
  expect(status.textContent).toContain('\u25c8');
});

/* Changed by lane U1, SC2-3: this used to pin critical severity to the medical
   red. Jason's card OW25-48 A ("Medical-stop mark only for a medical stop"),
   applied to the whole app by Overwatch (Q6), moves it: a critical compliance
   violation is not a medical stop. The word still says critical. */
test('critical severity is on the restricted rung with its word, not the medical-stop mark', async () => {
  await renderWithViolations([violation({ severity: 'critical' })]);

  const severity = badgeFor('critical');
  expect(severity.className).toContain('badge--restricted');
  expect(severity.className).not.toContain('badge--locked');
  expect(severity.textContent).toContain('\u25b2');
});

test('a register that would not load is not stamped as a medical emergency', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({}) }) as Response) as unknown as typeof fetch;

  await act(async () => {
    render(<ComplianceCenterPage />);
  });

  const alert = await screen.findByRole('alert');
  expect(alert.className).toContain('alert--warning');
  expect(alert.className).not.toContain('alert--critical');
  expect(within(alert).getByText('Attention')).toBeTruthy();
});

test('acknowledge PATCHes the violation and needs no reason', async () => {
  const fetchMock = await renderWithViolations([violation()]);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
  });

  const patch = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH');
  expect(patch).toBeTruthy();
  expect(JSON.parse(String((patch![1] as RequestInit).body))).toEqual({ violation_id: 'v1', action: 'acknowledge' });
});

test('dismiss asks for its reason in the room, not in browser chrome', async () => {
  window.prompt = jest.fn();
  await renderWithViolations([violation()]);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  });

  const dialog = await screen.findByRole('dialog');
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  expect(within(dialog).getByRole('heading', { name: 'Dismiss this violation' })).toBeTruthy();
  expect(window.prompt).not.toHaveBeenCalled();
});

test('dismiss with the dialog cancelled sends nothing', async () => {
  window.prompt = jest.fn();
  const fetchMock = await renderWithViolations([violation()]);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  });
  const dialog = await screen.findByRole('dialog');
  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  });

  expect(screen.queryByRole('dialog')).toBeNull();
  expect(fetchMock.mock.calls.every(([, init]) => (init as RequestInit | undefined)?.method !== 'PATCH')).toBe(true);
});

test('a closing reason of only whitespace keeps the dialog open and sends nothing', async () => {
  window.prompt = jest.fn();
  const fetchMock = await renderWithViolations([violation({ status: 'acknowledged' })]);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
  });
  await closeWithReason('   ', 'Resolve');

  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText(/needs a stated reason/)).toBeTruthy();
  expect(fetchMock.mock.calls.every(([, init]) => (init as RequestInit | undefined)?.method !== 'PATCH')).toBe(true);
});

test('resolve sends the stated reason and reconciles with the server', async () => {
  window.prompt = jest.fn();
  const fetchMock = await renderWithViolations([violation({ status: 'acknowledged' })]);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
  });
  await closeWithReason('Coach retrained; footage reviewed.', 'Resolve');

  expect(window.prompt).not.toHaveBeenCalled();
  const patch = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH');
  expect(JSON.parse(String((patch![1] as RequestInit).body))).toEqual({
    violation_id: 'v1',
    action: 'resolve',
    note: 'Coach retrained; footage reviewed.',
  });
  // Reconciliation: a reload follows the PATCH rather than an optimistic
  // local flip.
  const loads = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method !== 'PATCH');
  expect(loads.length).toBeGreaterThanOrEqual(2);
});

test("the server's refusal is shown, not swallowed into a fake success", async () => {
  await renderWithViolations(
    [violation({ status: 'acknowledged' })],
    () => ({
      ok: false,
      status: 409,
      json: async () => ({ error: 'This violation cannot be resolved from its current state.', status: 'dismissed' }),
    }) as Response,
  );
  window.prompt = jest.fn();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
  });
  await closeWithReason('reason', 'Resolve');

  await waitFor(() => {
    expect(screen.getByText('This violation cannot be resolved from its current state.')).toBeTruthy();
  });
});

// READ HONESTY (shapes 2 and 4: a count of the page shown as a count of the
// set, and severity aggregates over an incomplete window).
//
// GET /api/pilot/compliance/violations reads
// `order by created_at desc limit N` (parseSafeLimit default 50, hard max
// 100) and this page sends no limit at all, so it always holds the 50 most
// recently filed rows. Every figure on the page was then computed off that
// slice and labelled as if it were the register: a "Total" tile, and two
// "X of Y" counts whose Y is the page size.
//
// So a gym with 320 violations on file reads "Total 50". Worse, the severity
// tiles are aggregates over the same slice: two critical violations filed
// three months ago sit outside the 50 newest rows and the tile reads
// "Critical 0". An admin closes the page believing there are none.
//
// The honest fix is the one /notices took -- name the window; not a pager.
//
// WATCHED TO FAIL: put the bare "Total" label back and the first test goes
// red on the word; drop the window line and the second does.
test('the metric tiles never call a capped slice the whole register', async () => {
  await renderWithViolations([violation()]);

  const total = await screen.findByText(/^Total/);
  const tile = total.closest('article') as HTMLElement;
  // Not vacuous: the tile really is on the page, carrying its figure.
  expect(tile).toBeTruthy();
  expect(within(tile).getByText('1')).toBeTruthy();

  // "Total" alone is a claim about the register. It must be qualified.
  expect(total.textContent ?? '').toMatch(/this view/i);
});

test('the page states the read window its figures were computed over', async () => {
  await renderWithViolations([violation()]);

  expect(await screen.findByText(/These figures cover the 1 violation shown/i)).toBeTruthy();
  expect(screen.getByText(/There are no older ones in this view\./)).toBeTruthy();
});

test('the stated window follows the page size the server actually applied', async () => {
  await renderWithViolations([violation()], undefined, 100, '2026-08-09T00:00:00.000000Z|v0');

  expect(await screen.findByText(/Show older reads the next 100\./)).toBeTruthy();
  expect(screen.queryByText(/There are no older ones/)).toBeNull();
});

// READ HONESTY (shape 6). The header already refuses to draw the metrics as
// zeroes when the read failed ("intentionally not shown as zero"), but the
// list below it did not hold the same line: violations stays [] after a
// failed read, so the register rendered "No violations match the current
// filters", inviting the admin to widen filters that were never the reason
// they saw nothing.
//
// WATCHED TO FAIL: drop the dataAuthoritative guard on the empty state and
// this goes red on the filter wording.
test('a failed read does not render the register as filtered-to-empty', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({}) }) as Response) as unknown as typeof fetch;

  await act(async () => {
    render(<ComplianceCenterPage />);
  });

  // The failure is stated.
  expect(await screen.findByText(/Unable to load compliance violations/i)).toBeTruthy();

  // The tiles withhold their figures rather than printing zeroes.
  const total = screen.getByText(/^Total/).closest('article') as HTMLElement;
  expect(total).toBeTruthy();
  expect(within(total).queryByText('0')).toBeNull();

  // ...and the list does not blame the filters for it.
  expect(screen.queryByText(/No violations match the current filters/i)).toBeNull();
  expect(screen.getByText(/could not be loaded/i)).toBeTruthy();
});

// LANE N4-01 (ADMIN-05): the card read "Athlete: ath-017 / Rule: rule-xxx" and
// the status tabs had no Dismissed tab.
test('a violation is identified by the athlete’s name and the rule’s name, not two ids', async () => {
  await renderWithViolations([violation({ athlete_name: 'Jordan T.', rule_name: 'Headgear worn' })]);

  expect(screen.getByText('Athlete: Jordan T.')).toBeTruthy();
  expect(screen.getByText('Rule: Headgear worn')).toBeTruthy();
  expect(screen.queryByText(/ath-1/)).toBeNull();
  expect(screen.queryByText(/rule-1/)).toBeNull();
});

test('a record whose names are not on file still shows its ids rather than a blank', async () => {
  await renderWithViolations([violation({ athlete_name: null, rule_name: null })]);

  expect(screen.getByText('Athlete: ath-1')).toBeTruthy();
  expect(screen.getByText('Rule: rule-1')).toBeTruthy();
});

test('the escalate dialog names the athlete it is about', async () => {
  await renderWithViolations([violation({ athlete_name: 'Jordan T.' })]);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Escalate' }));
  });

  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('Jordan T.')).toBeTruthy();
});

/** Every read of the violations register the page made, as the URL it asked for. */
function readsOf(fetchMock: jest.Mock): string[] {
  return fetchMock.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method !== 'PATCH')
    .map(([input]) => String(input))
    // The deletion-request queue on the same page reads its own route.
    .filter((url) => url.includes('/api/pilot/compliance/violations'));
}

function statusOf(input: RequestInfo | URL): string {
  return new URL(String(input), 'http://localhost').searchParams.get('status') ?? 'all';
}

/** A server that answers each status tab with its own rows. */
function serveByStatus(byStatus: Record<string, Array<Record<string, unknown>>>, failing: string[] = []) {
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      return { ok: true, json: async () => ({ ok: true }) } as Response;
    }
    const one = new URL(String(input), 'http://localhost').searchParams.get('violation_id');
    if (one) {
      const row = Object.values(byStatus).flat().find((item) => item.violation_id === one);
      return { ok: true, json: async () => ({ items: row ? [row] : [], limit: 50 }) } as Response;
    }
    const status = statusOf(input);
    if (failing.includes(status)) {
      return { ok: false, json: async () => ({}) } as Response;
    }
    return { ok: true, json: async () => ({ items: byStatus[status] ?? [], limit: 50 }) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function openTab(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

test('the Dismissed tab retrieves dismissed records from the server, beyond the newest rows of the register', async () => {
  // The register's newest rows hold no dismissed record at all: the one on
  // file is older than that window, which is the case a client-side filter
  // over "all" could never reach.
  const fetchMock = serveByStatus({
    all: [violation({ violation_id: 'v-new', athlete_name: 'Sam R.' })],
    dismissed: [violation({ violation_id: 'v-old', status: 'dismissed', athlete_name: 'Jordan T.' })],
  });

  await act(async () => {
    render(<ComplianceCenterPage />);
  });
  expect(screen.getByText('Athlete: Sam R.')).toBeTruthy();
  expect(screen.queryByText('Athlete: Jordan T.')).toBeNull();

  await openTab('dismissed');

  expect(await screen.findByText('Athlete: Jordan T.')).toBeTruthy();
  expect(screen.queryByText('Athlete: Sam R.')).toBeNull();
  expect(readsOf(fetchMock).some((url) => url.endsWith('/api/pilot/compliance/violations?status=dismissed'))).toBe(true);
  // Identifiable as dismissed, and terminal: nothing left to press.
  expect(badgeFor('dismissed')).toBeTruthy();
  for (const name of ['Acknowledge', 'Escalate', 'Resolve', 'Dismiss']) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
  expect(screen.getByText(/1 violation shown, status dismissed/i)).toBeTruthy();
});

test('"all" still asks for the whole register and still shows a dismissed record, labelled', async () => {
  const fetchMock = serveByStatus({
    all: [violation(), violation({ violation_id: 'v2', status: 'dismissed', athlete_name: 'Jordan T.' })],
  });

  await act(async () => {
    render(<ComplianceCenterPage />);
  });

  const reads = readsOf(fetchMock);
  expect(reads).toHaveLength(1);
  expect(reads[0].endsWith('/api/pilot/compliance/violations')).toBe(true);
  expect(screen.getByText('Athlete: Jordan T.')).toBeTruthy();
  expect(badgeFor('dismissed')).toBeTruthy();
});

test('a status tab keeps resolved, dismissed and open records apart', async () => {
  serveByStatus({
    all: [],
    resolved: [violation({ violation_id: 'v-res', status: 'resolved', athlete_name: 'Resolved Kid' })],
    dismissed: [violation({ violation_id: 'v-dis', status: 'dismissed', athlete_name: 'Dismissed Kid' })],
  });

  await act(async () => {
    render(<ComplianceCenterPage />);
  });
  await openTab('resolved');

  expect(await screen.findByText('Athlete: Resolved Kid')).toBeTruthy();
  expect(screen.queryByText('Athlete: Dismissed Kid')).toBeNull();
});

test('a Dismissed tab that would not load says unavailable, never "no dismissed records"', async () => {
  serveByStatus({ all: [violation()] }, ['dismissed']);

  await act(async () => {
    render(<ComplianceCenterPage />);
  });
  await openTab('dismissed');

  expect(await screen.findByText(/could not be loaded/i)).toBeTruthy();
  expect(screen.queryByText(/No violations match the current filters/i)).toBeNull();
});

test('an empty Dismissed tab is a loaded, empty answer', async () => {
  serveByStatus({ all: [violation()], dismissed: [] });

  await act(async () => {
    render(<ComplianceCenterPage />);
  });
  await openTab('dismissed');

  expect(await screen.findByText(/No violations match the current filters/i)).toBeTruthy();
  expect(screen.queryByText(/could not be loaded/i)).toBeNull();
});

// COMPREG-1 item 3: an action no longer re-reads the tab, which put the
// list back to its first page. It reads the one row again.
test('after a transition the page reads that one row again, not the tab', async () => {
  const fetchMock = serveByStatus({ all: [], new: [violation()] });

  await act(async () => {
    render(<ComplianceCenterPage />);
  });
  await openTab('new');
  await screen.findByRole('button', { name: 'Acknowledge' });
  const tabReadsBefore = readsOf(fetchMock).filter((url) => !url.includes('violation_id=')).length;
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
  });

  const reads = readsOf(fetchMock);
  expect(reads[reads.length - 1].endsWith('?violation_id=v1')).toBe(true);
  expect(reads.filter((url) => !url.includes('violation_id=')).length).toBe(tabReadsBefore);
});

/** A response the test releases by hand, to put two reads in a chosen order. */
function deferred() {
  let release!: (response: Response) => void;
  const promise = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const rowsResponse = (items: Array<Record<string, unknown>>) =>
  ({ ok: true, json: async () => ({ items, limit: 50, next_before: null }) }) as Response;

const isRowRead = (input: RequestInfo | URL) => String(input).includes('violation_id=');

// REVIEW FINDING (PR #1456), kept for the row re-read that replaced the tab
// re-read: an answer sent from one tab and landing after the admin moved to
// another must not put the old tab's row under the new tab. A row that is not
// in the list is never added.
test('a row re-read that answers after the tab changed does not add the row to the new tab', async () => {
  const lateRow = deferred();
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PATCH') return { ok: true, json: async () => ({ ok: true }) } as Response;
    if (isRowRead(input)) return lateRow.promise;
    const status = statusOf(input);
    if (status === 'new') return rowsResponse([violation({ athlete_name: 'New Kid' })]);
    if (status === 'dismissed') {
      return rowsResponse([violation({ violation_id: 'v-dis', status: 'dismissed', athlete_name: 'Dismissed Kid' })]);
    }
    return rowsResponse([]);
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<ComplianceCenterPage />);
  });
  await openTab('new');
  await screen.findByText('Athlete: New Kid');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
  });
  await openTab('dismissed');
  expect(await screen.findByText('Athlete: Dismissed Kid')).toBeTruthy();

  await act(async () => {
    lateRow.release(rowsResponse([violation({ status: 'dismissed', athlete_name: 'New Kid' })]));
  });

  expect(screen.getByText('Athlete: Dismissed Kid')).toBeTruthy();
  expect(screen.queryByText('Athlete: New Kid')).toBeNull();
});

test('the tiles count the rows on screen after a row leaves its tab', async () => {
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PATCH') return { ok: true, json: async () => ({ ok: true }) } as Response;
    // Acknowledged, so it has left the "new" tab when it is read again.
    if (isRowRead(input)) return rowsResponse([violation({ severity: 'critical', status: 'acknowledged' })]);
    if (statusOf(input) !== 'new') return rowsResponse([]);
    return rowsResponse([violation({ severity: 'critical' })]);
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<ComplianceCenterPage />);
  });
  await openTab('new');
  const tile = () => screen.getByText(/^Total/).closest('article') as HTMLElement;
  await waitFor(() => expect(within(tile()).getByText('1')).toBeTruthy());

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
  });

  await waitFor(() => expect(within(tile()).getByText('0')).toBeTruthy());
  expect(screen.getByText(/Violations \(0 shown\)/)).toBeTruthy();
});

test('while a tab’s read is in flight no count is stated over the previous tab’s rows', async () => {
  const slowTab = deferred();
  global.fetch = jest.fn(async (input: RequestInfo | URL) =>
    (statusOf(input) === 'dismissed' ? slowTab.promise : rowsResponse([violation(), violation({ violation_id: 'v2' })]))) as unknown as typeof fetch;

  await act(async () => {
    render(<ComplianceCenterPage />);
  });
  expect(screen.getByText(/Violations \(2 shown\)/)).toBeTruthy();

  await openTab('dismissed');

  expect(screen.getByText(/Violations \(\.\.\. shown\)/)).toBeTruthy();
  expect(screen.queryByText(/These figures cover/i)).toBeNull();
  expect(screen.queryByText(/No violations match the current filters/i)).toBeNull();

  await act(async () => {
    slowTab.release(rowsResponse([]));
  });
  expect(await screen.findByText(/Violations \(0 shown\)/)).toBeTruthy();
});

// CODEX REVIEW (PR #1456, P2): dropping an answer by comparing the tab NAME
// was not enough. Tab A, then B, then back to A makes an old answer for A
// acceptable again, and it can land after the newer read of A. Every list
// read takes a number when it is sent, and only the latest one may put rows
// on the screen.
test('A, then B, then back to A: a late answer to the first read of A does not replace the newer rows', async () => {
  const lateRead = deferred();
  let newTabReads = 0;
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    if (statusOf(input) !== 'new') return rowsResponse([]);
    newTabReads += 1;
    if (newTabReads === 1) return lateRead.promise;
    return rowsResponse([
      violation({ violation_id: 'v-a', athlete_name: 'Newer Kid' }),
      violation({ violation_id: 'v-b', athlete_name: 'Second Newer Kid' }),
    ]);
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<ComplianceCenterPage />);
  });
  await openTab('new');
  await openTab('dismissed');
  await openTab('new');
  expect(await screen.findByText('Athlete: Newer Kid')).toBeTruthy();

  await act(async () => {
    lateRead.release(rowsResponse([violation({ violation_id: 'v-old', athlete_name: 'Stale Kid' })]));
  });

  expect(screen.getByText('Athlete: Newer Kid')).toBeTruthy();
  expect(screen.queryByText('Athlete: Stale Kid')).toBeNull();
  expect(screen.getByText(/Violations \(2 shown\)/)).toBeTruthy();
  const total = screen.getByText(/^Total/).closest('article') as HTMLElement;
  expect(within(total).getByText('2')).toBeTruthy();
});

// OVERWATCH GO item 8: a list read sent BEFORE an action's answer and landing
// after it carries the row as it was. The tab re-read used to cover that; now
// the row is read again once that list read has landed.
test('pressed on tab A, then tab B; B\u2019s older answer lands last and the row is read again after it', async () => {
  const heldPatch = deferred();
  const heldAllRead = deferred();
  let acknowledged = false;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PATCH') return heldPatch.promise;
    if (isRowRead(input)) {
      return rowsResponse([violation({ status: acknowledged ? 'acknowledged' : 'new', athlete_name: 'Jordan T.' })]);
    }
    if (statusOf(input) === 'new') return rowsResponse([violation({ athlete_name: 'Jordan T.' })]);
    return heldAllRead.promise;
  }) as unknown as typeof fetch;

  // The first read is "all" too; it stays out and is dropped as an old view.
  await act(async () => {
    render(<ComplianceCenterPage />);
  });
  await openTab('new');
  await screen.findByRole('button', { name: 'Acknowledge' });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
  });
  await openTab('all');

  // The action is recorded and answers while B's read, sent before, is out.
  acknowledged = true;
  await act(async () => {
    heldPatch.release({ ok: true, json: async () => ({ ok: true }) } as Response);
  });
  // B's read, served before the action committed, lands last with the old row.
  await act(async () => {
    heldAllRead.release(rowsResponse([violation({ status: 'new', athlete_name: 'Jordan T.' })]));
  });

  await waitFor(() => expect(badgeFor('acknowledged')).toBeTruthy());
  expect(screen.queryByRole('button', { name: 'Acknowledge' })).toBeNull();
});

test('a refusal whose row re-read fails leaves the rows on screen, the refusal standing, and says the row could not be read', async () => {
  let reads = 0;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      return { ok: false, status: 409, json: async () => ({ error: 'This violation cannot be acknowledged from its current state.' }) } as Response;
    }
    // The deletion-request queue on the same page reads its own route.
    if (!String(input).includes('/api/pilot/compliance/violations')) return rowsResponse([]);
    reads += 1;
    return reads === 1 ? rowsResponse([violation({ athlete_name: 'Jordan T.' })]) : ({ ok: false, status: 500, json: async () => ({}) } as Response);
  }) as unknown as typeof fetch;

  await act(async () => {
    render(<ComplianceCenterPage />);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
  });

  expect(await screen.findByText('This violation cannot be acknowledged from its current state.')).toBeTruthy();
  expect(screen.getByText('Athlete: Jordan T.')).toBeTruthy();
  expect(screen.getByText('Its current state could not be read. Reload to see it.')).toBeTruthy();
  expect(screen.getByText(/these figures may be out of date/i)).toBeTruthy();
  expect(screen.queryByText(/could not be loaded/i)).toBeNull();
});

// Lane AS-10, AS10-5 (app scrub OFF-20, a named move): the SHADOW deletion
// queue sat between the filters and the violations list; it now follows the list.
test('the deletion queue comes after the violations list, not between it and its filters', async () => {
  await renderWithViolations([violation()]);
  const violations = screen.getByRole('heading', { name: /^Violations \(/ });
  const queue = await screen.findByRole('heading', { name: 'SHADOW history deletion requests' });
  expect(violations.compareDocumentPosition(queue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
