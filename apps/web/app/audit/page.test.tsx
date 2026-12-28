/**
 * @jest-environment jsdom
 */

// The page shipped with five invented events -- named users, plausible
// objects, "Approved"/"Pending" statuses -- and called itself ready. An audit
// trail that shows anything other than what was recorded is worse than no
// audit trail, so these tests pin the three states it must tell apart.

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

import AuditTracePage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

function jsonResponse(body: unknown, ok = true): Response {
  // A real answer is parsed afresh each time, never the same object twice.
  return { ok, json: async () => JSON.parse(JSON.stringify(body)) } as Response;
}

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

async function renderPage(fetchMock: jest.Mock) {
  global.fetch = fetchMock as unknown as typeof fetch;
  await act(async () => {
    render(<AuditTracePage />);
  });
  return fetchMock;
}

function auditCalls(fetchMock: jest.Mock): unknown[][] {
  return fetchMock.mock.calls.filter((call) => String(call[0]).includes('/api/pilot/audit/get'));
}

test('reads the real audit endpoint and renders what it returned', async () => {
  const fetchMock = await renderPage(
    jest.fn(async () =>
      jsonResponse({
        ok: true,
        events: [
          {
            audit_id: 12,
            event_type: 'create',
            actor_account_id: 'coach-1',
            actor_role: 'coach',
            entity_type: 'announcement',
            entity_id: 'ann-1',
            details: { placement: 'gym_notices' },
            created_at: '2026-07-30T12:00:00.000Z',
          },
        ],
      }),
    ),
  );

  expect(auditCalls(fetchMock)).toHaveLength(1);
  expect(screen.getByText('ann-1')).toBeTruthy();
  expect(screen.getByText('coach-1')).toBeTruthy();
  // The time is the gym's, not the raw ISO text.
  expect(screen.getByText('Jul 30, 2026, 8:00 AM')).toBeTruthy();
  expect(screen.queryByText(/2026-07-30T/)).toBeNull();

  // None of the fabricated timeline survives.
  expect(screen.queryByText(/Coach Ramos/)).toBeNull();
  expect(screen.queryByText(/Southpaw Footwork Progression Concept/)).toBeNull();
  expect(screen.queryByText(/Governance Review/)).toBeNull();
});

test('an empty trail says so, and says nothing more', async () => {
  await renderPage(jest.fn(async () => jsonResponse({ ok: true, events: [] })));

  expect(screen.getByText(/No audit events have been recorded/i)).toBeTruthy();
  expect(screen.queryByText(/could not be loaded/i)).toBeNull();
});

test('a failed load never looks like an empty trail, and offers a retry that refetches', async () => {
  const fetchMock = await renderPage(jest.fn(async () => jsonResponse({}, false)));

  expect(screen.queryByText(/No audit events have been recorded/i)).toBeNull();
  expect(screen.getByText(/nothing being read/i)).toBeTruthy();

  expect(auditCalls(fetchMock)).toHaveLength(1);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading the audit trail' }));
  });
  expect(auditCalls(fetchMock)).toHaveLength(2);
});

test('a rejected request is reported as a failed read, not as no activity', async () => {
  await renderPage(
    jest.fn(async () => {
      throw new Error('offline');
    }),
  );

  expect(screen.queryByText(/No audit events have been recorded/i)).toBeNull();
  expect(screen.getByText(/nothing being read/i)).toBeTruthy();
});

// Lane N4-04 deleted the mock /source-control pages: Audit Trace is the last
// stage, so the page must not name a next stage or link to one that is gone.
test('names no Source Control stage and links nowhere under /source-control', async () => {
  await renderPage(jest.fn(async () => jsonResponse({ ok: true, events: [] })));

  // The stat plaques render upper-case, so both matches ignore case.
  expect(screen.queryByText(/source control/i)).toBeNull();
  expect(screen.getByText(/NEXT STAGE: NONE \(LAST STAGE\)/i)).toBeTruthy();
  expect(document.querySelector('a[href^="/source-control"]')).toBeNull();
});

function auditEvent(id: number) {
  return {
    audit_id: String(id),
    event_type: 'create',
    actor_account_id: 'coach-1',
    actor_role: 'coach',
    entity_type: 'drill',
    entity_id: `drill-${id}`,
    details: {},
    created_at: '2026-07-30T12:00:00.000Z',
  };
}

const NEXT = { before: '2026-07-30T12:00:00.000123Z', before_id: '2', trail: 'mark-of-this-sign-in' };

function bodies(fetchMock: jest.Mock): Array<Record<string, unknown>> {
  return auditCalls(fetchMock).map((call) => JSON.parse(String((call[1] as RequestInit).body)));
}

/** Answers the audit reads in order; the page's other reads get nothing. */
function trailAnswers(...answers: Array<Response | Promise<Response>>): jest.Mock {
  return jest.fn(async (url: unknown) =>
    (String(url).includes('/api/pilot/audit/get') && answers.shift()) || jsonResponse({}, false));
}

async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

test('Show older adds the next page under the rows shown and stops at the end', async () => {
  const fetchMock = await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(3), auditEvent(2)], next_before: NEXT }),
      jsonResponse({ ok: true, events: [auditEvent(1)], next_before: null }),
    ),
  );
  const focus = jest.spyOn(screen.getByRole('status'), 'focus');
  // Two presses before a render send one request.
  await act(async () => {
    const button = screen.getByRole('button', { name: 'Show older' });
    button.focus();
    button.click();
    button.click();
  });

  expect(bodies(fetchMock)).toEqual([{ limit: 50 }, { limit: 50, ...NEXT }]);
  expect(screen.getAllByText(/^drill-\d$/).map((node) => node.textContent)).toEqual(['drill-3', 'drill-2', 'drill-1']);
  expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  // The end is announced, and focus lands there rather than on a button that is gone.
  expect(screen.getByRole('status').textContent).toBe('No older events to show.');
  expect(document.activeElement).toBe(screen.getByRole('status'));
  // The page is not scrolled past the rows just added.
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
});

test('a press after an older page is read, but before it is on screen, does not add it twice', async () => {
  let answerOlder: (value: Response) => void = () => {};
  const page = () => jsonResponse({ ok: true, events: [auditEvent(8)], next_before: { ...NEXT, before_id: '8' } });
  const fetchMock = await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(9)], next_before: NEXT }),
      new Promise<Response>((resolve) => { answerOlder = resolve; }),
      page(),
    ),
  );
  await click('Show older');
  await act(async () => {
    answerOlder(page());
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    // The answer is in, and the page has not drawn it yet.
    expect(screen.queryByText('drill-8')).toBeNull();
    screen.getByRole('button', { name: /older/i }).click();
  });

  expect(bodies(fetchMock)).toEqual([{ limit: 50 }, { limit: 50, ...NEXT }]);
  expect(screen.getAllByText(/^drill-\d$/).map((node) => node.textContent)).toEqual(['drill-9', 'drill-8']);
});

test('an older page that fails keeps the rows shown, says so, and can be tried again', async () => {
  const fetchMock = await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(2)], next_before: NEXT }),
      jsonResponse({}, false),
      jsonResponse({ ok: true, events: [auditEvent(1)], next_before: null }),
    ),
  );
  await click('Show older');
  expect(screen.getByText('drill-2')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toMatch(/Older events could not be read/);

  await click('Show older');
  expect(bodies(fetchMock)[2]).toEqual({ limit: 50, ...NEXT });
  expect(screen.getByText('drill-1')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a filter is sent with the first page and every older one, and Clear drops it', async () => {
  const fetchMock = await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(9)], next_before: null }),
      jsonResponse({ ok: true, events: [auditEvent(2)], next_before: NEXT }),
      jsonResponse({ ok: true, events: [], next_before: null }),
    ),
  );
  fireEvent.change(screen.getByLabelText(/Entity type/), { target: { value: ' drill ' } });
  fireEvent.change(screen.getByLabelText(/Entity ID/), { target: { value: 'drill-2' } });
  await click('Apply filter');
  expect(screen.queryByText('drill-9')).toBeNull();
  await click('Show older');
  await click('Clear filter');
  expect(document.activeElement).toBe(screen.getByLabelText(/Entity type/));

  const filter = { entity_type: 'drill', entity_id: 'drill-2' };
  expect(bodies(fetchMock)).toEqual([
    { limit: 50 }, { limit: 50, ...filter }, { limit: 50, ...filter, ...NEXT }, { limit: 50 },
  ]);
});

test('a filter with no matches, and a type the role may not read, are not reported as an empty or unread trail', async () => {
  await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(9)] }),
      jsonResponse({ ok: true, events: [] }),
      { ok: false, status: 403, json: async () => ({}) } as Response,
    ),
  );
  const region = screen.getByRole('status');
  fireEvent.change(screen.getByLabelText(/Entity type/), { target: { value: 'nothing_like_it' } });
  await click('Apply filter');
  // Announced by a region that was there before the answer came.
  expect(screen.getByRole('status')).toBe(region);
  expect(region.textContent).toMatch(/match this filter/);
  expect(screen.queryByText(/have been recorded for your organization yet/)).toBeNull();

  fireEvent.change(screen.getByLabelText(/Entity type/), { target: { value: 'training_hold' } });
  await click('Apply filter');
  expect(screen.getByText(/cannot read this entity type/)).toBeTruthy();
  expect(screen.queryByText(/nothing being read/)).toBeNull();
});

test('an older page still on its way when the filter changes is dropped', async () => {
  let answerOlder: (value: Response) => void = () => {};
  await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(5)], next_before: NEXT }),
      new Promise<Response>((resolve) => { answerOlder = resolve; }),
      jsonResponse({ ok: true, events: [auditEvent(7)], next_before: NEXT }),
    ),
  );
  await click('Show older');
  fireEvent.change(screen.getByLabelText(/Entity ID/), { target: { value: 'drill-7' } });
  await click('Apply filter');
  await act(async () => {
    answerOlder(jsonResponse({ ok: true, events: [auditEvent(1)], next_before: null }));
  });

  expect(screen.getAllByText(/^drill-\d$/).map((node) => node.textContent)).toEqual(['drill-7']);
  expect(screen.getByRole('button', { name: 'Show older' })).toBeTruthy();
});

test.each([401, 403])('an older page refused with %i clears the rows shown and says so', async (status) => {
  const fetchMock = await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(5)], next_before: NEXT }),
      { ok: false, status, json: async () => ({}) } as Response,
      jsonResponse({ ok: true, events: [auditEvent(8)], next_before: null }),
    ),
  );
  await click('Show older');
  expect(screen.queryByText('drill-5')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  expect(screen.getByRole('alert').textContent).toMatch(/refused under the current sign-in/);

  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Load the audit trail again' }));

  await click('Load the audit trail again');
  expect(document.activeElement).toBe(screen.getByRole('status'));
  expect(bodies(fetchMock)[2]).toEqual({ limit: 50 });
  expect(screen.getByText('drill-8')).toBeTruthy();
});

test('when the session changes, the loaded trail and its older page are dropped and read again', async () => {
  createPersistentRoleSession('admin');
  let answerOlder: (value: Response) => void = () => {};
  const fetchMock = await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(5)], next_before: NEXT }),
      new Promise<Response>((resolve) => { answerOlder = resolve; }),
      jsonResponse({ ok: true, events: [auditEvent(8)], next_before: null }),
    ),
  );
  // The same role confirmed again is not a change.
  await act(async () => { createPersistentRoleSession('admin'); });
  expect(auditCalls(fetchMock)).toHaveLength(1);

  await click('Show older');
  await act(async () => { createPersistentRoleSession('coach'); });
  await act(async () => {
    answerOlder(jsonResponse({ ok: true, events: [auditEvent(1)], next_before: null }));
  });

  expect(bodies(fetchMock)[2]).toEqual({ limit: 50 });
  expect(screen.getAllByText(/^drill-\d$/).map((node) => node.textContent)).toEqual(['drill-8']);
  await act(async () => { clearRoleSession(); });
  expect(screen.queryByText('drill-8')).toBeNull();
  // Then a sign-in in the role the page was first opened under: whoever it
  // is, read afresh.
  const before = auditCalls(fetchMock).length;
  await act(async () => { createPersistentRoleSession('admin'); });
  expect(auditCalls(fetchMock)).toHaveLength(before + 1);
});

test('a filter typed under one sign-in is not kept or sent under the next', async () => {
  createPersistentRoleSession('admin');
  const fetchMock = await renderPage(trailAnswers());
  fireEvent.change(screen.getByLabelText(/Entity ID/), { target: { value: 'typed-id' } });
  await click('Apply filter');
  expect(bodies(fetchMock).at(-1)).toEqual({ limit: 50, entity_id: 'typed-id' });

  await act(async () => { createPersistentRoleSession('coach'); });
  expect(bodies(fetchMock).at(-1)).toEqual({ limit: 50 });
  expect((screen.getByLabelText(/Entity ID/) as HTMLInputElement).value).toBe('');
});

test('a filter typed before an older page is refused is cleared, and not sent again', async () => {
  const fetchMock = await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(5)], next_before: NEXT }),
      jsonResponse({ ok: true, events: [auditEvent(5)], next_before: NEXT }),
      { ok: false, status: 403, json: async () => ({}) } as Response,
      jsonResponse({ ok: true, events: [auditEvent(8)], next_before: null }),
    ),
  );
  fireEvent.change(screen.getByLabelText(/Entity ID/), { target: { value: 'typed-id' } });
  await click('Apply filter');
  await click('Show older');
  expect((screen.getByLabelText(/Entity ID/) as HTMLInputElement).value).toBe('');

  await click('Load the audit trail again');
  expect(auditCalls(fetchMock)).toHaveLength(4);
  expect(bodies(fetchMock)[3]).toEqual({ limit: 50 });
});

test('from the moment the session changes, no earlier row and no empty-trail message is ever put on screen', async () => {
  createPersistentRoleSession('admin');
  let answerFirst: (value: Response) => void = () => {};
  let answerOlder: (value: Response) => void = () => {};
  await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(5)], next_before: NEXT }),
      new Promise<Response>((resolve) => { answerOlder = resolve; }),
      new Promise<Response>((resolve) => { answerFirst = resolve; }),
    ),
  );
  await click('Show older');

  const seen: string[] = [];
  const observer = new MutationObserver(() => seen.push(document.body.textContent ?? ''));
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  // Outside act, which would batch a bad commit out of sight.
  const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  flags.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    // The older answer is already past the fetch when the change comes.
    answerOlder(jsonResponse({ ok: true, events: [auditEvent(1)], next_before: NEXT }));
    await Promise.resolve();
    createPersistentRoleSession('coach');
    await new Promise((resolve) => { setTimeout(resolve, 50); });
  } finally {
    flags.IS_REACT_ACT_ENVIRONMENT = true;
  }
  await act(async () => { answerFirst(jsonResponse({ ok: true, events: [auditEvent(8)], next_before: null })); });
  observer.disconnect();

  expect(seen.length).toBeGreaterThan(0);
  expect(seen.filter((text) => /drill-[15]|No audit events|match this filter/.test(text))).toEqual([]);
  expect(screen.getByText('drill-8')).toBeTruthy();
});

test('a role change before the page has subscribed is counted, so the change back drops the rows', async () => {
  createPersistentRoleSession('coach');
  // The page subscribes in an effect; the role changes just before it does.
  const listen = window.addEventListener.bind(window);
  const spy = jest.spyOn(window, 'addEventListener').mockImplementation((type: string, ...rest: unknown[]) => {
    if (type === 'ppbf-role-session-change') {
      spy.mockRestore();
      createPersistentRoleSession('admin');
    }
    (listen as (...args: unknown[]) => void)(type, ...rest);
  });
  const fetchMock = await renderPage(jest.fn(async () => jsonResponse({ ok: true, events: [auditEvent(5)] })));
  const before = auditCalls(fetchMock).length;
  expect(before).toBeGreaterThan(0);

  await act(async () => { createPersistentRoleSession('coach'); });
  expect(auditCalls(fetchMock)).toHaveLength(before + 1);
});

test('while a new filter is being read, the rows and the status of the read before are off the page', async () => {
  await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(5)], next_before: NEXT }),
      new Promise<Response>(() => {}),
    ),
  );
  fireEvent.change(screen.getByLabelText(/Entity ID/), { target: { value: 'drill-7' } });
  await click('Apply filter');
  expect(screen.queryByText('drill-5')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('');
});

test('a failed filtered read is retried with the same filter', async () => {
  const fetchMock = await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(5)] }),
      jsonResponse({}, false),
      jsonResponse({ ok: true, events: [auditEvent(7)] }),
    ),
  );
  fireEvent.change(screen.getByLabelText(/Entity ID/), { target: { value: 'drill-7' } });
  await click('Apply filter');
  await click('Retry loading the audit trail');
  expect(bodies(fetchMock)[2]).toEqual({ limit: 50, entity_id: 'drill-7' });
  expect(screen.getByText('drill-7')).toBeTruthy();
});

test('Show older pressed in the same instant as Apply filter sends no older read', async () => {
  const fetchMock = await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(5)], next_before: NEXT }),
      jsonResponse({ ok: true, events: [auditEvent(7)], next_before: null }),
    ),
  );
  fireEvent.change(screen.getByLabelText(/Entity ID/), { target: { value: 'drill-7' } });
  await act(async () => {
    const older = screen.getByRole('button', { name: 'Show older' });
    screen.getByRole('button', { name: 'Apply filter' }).click();
    older.click();
  });
  expect(bodies(fetchMock)).toEqual([{ limit: 50 }, { limit: 50, entity_id: 'drill-7' }]);
});

test('a refusal that takes away a focused Clear filter button moves the focus to the reload button', async () => {
  let answerOlder: (value: Response) => void = () => {};
  await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [] }),
      jsonResponse({ ok: true, events: [auditEvent(5)], next_before: NEXT }),
      new Promise<Response>((resolve) => { answerOlder = resolve; }),
    ),
  );
  fireEvent.change(screen.getByLabelText(/Entity ID/), { target: { value: 'drill-5' } });
  await click('Apply filter');
  await click('Show older');
  screen.getByRole('button', { name: 'Clear filter' }).focus();
  await act(async () => { answerOlder({ ok: false, status: 403, json: async () => ({}) } as Response); });
  expect(screen.queryByRole('button', { name: 'Clear filter' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Load the audit trail again' }));
});

test('an older page with more behind it leaves the button ready for the next one', async () => {
  const next = { ...NEXT, before_id: '1' };
  const fetchMock = await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(3)], next_before: NEXT }),
      jsonResponse({ ok: true, events: [auditEvent(2)], next_before: next }),
      jsonResponse({ ok: true, events: [auditEvent(1)], next_before: null }),
    ),
  );
  screen.getByRole('button', { name: 'Show older' }).focus();
  await click('Show older');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show older' }));
  await click('Show older');
  expect(bodies(fetchMock)[2]).toEqual({ limit: 50, ...next });
  expect(screen.getAllByText(/^drill-\d$/)).toHaveLength(3);
});

test('a refused first page with no type named is a failed read, not a refused type', async () => {
  await renderPage(trailAnswers({ ok: false, status: 403, json: async () => ({}) } as Response));
  expect(screen.getByRole('alert').textContent).toMatch(/nothing being read/);
});

test.each([
  ['the last page', jsonResponse({ ok: true, events: [], next_before: null })],
  ['a refusal', { ok: false, status: 403, json: async () => ({}) } as Response],
])('%s does not take the focus from someone typing', async (_name, answer) => {
  let answerOlder: (value: Response) => void = () => {};
  await renderPage(
    trailAnswers(
      jsonResponse({ ok: true, events: [auditEvent(5)], next_before: NEXT }),
      new Promise<Response>((resolve) => { answerOlder = resolve; }),
    ),
  );
  await click('Show older');
  const field = screen.getByLabelText(/Entity type/);
  field.focus();
  await act(async () => { answerOlder(answer); });
  expect(document.activeElement).toBe(field);
});
