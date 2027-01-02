/**
 * @jest-environment jsdom
 */

// Every intake write on this console (upload, case review-action, document
// review, feedback promotion) is refused for a platform owner by the route
// behind it, so the controls must not offer the action.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import AdminShadowConsolePage from './page';
import { wearTheOldLook } from '@/src/testing/openDrawers';
import { usePilotSession, type PilotSessionState } from '@/components/usePilotSession';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

jest.mock('@/components/usePilotSession', () => ({
  ...jest.requireActual('@/components/usePilotSession'),
  usePilotSession: jest.fn(),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

// IMPORT is hidden on the real page (importOffered.ts). The tests of what it does turn it on, so the handler stays
// proved for the day it is offered again; the hidden state has its own tests below.
let mockImportOffered = true;
jest.mock('./importOffered', () => ({ __esModule: true, get INTAKE_IMPORT_OFFERED() { return mockImportOffered; } }));

const mockUsePilotSession = usePilotSession as jest.Mock;

const originalFetch = global.fetch;

beforeAll(() => {
  window.HTMLElement.prototype.scrollIntoView = jest.fn();
});

function session(role: PilotSessionState['role']): PilotSessionState {
  return {
    role,
    organizationId: 'org-1',
    authProvider: 'microsoft',
    accountId: 'someone@punxsyprominence.org',
    mustChangePin: false,
    loading: false,
  };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as Response;
}

const queueEntry = {
  intake_case_id: 'case-1',
  status: 'pending_review' as const,
  summary: 'Board packet intake',
  primary_athlete_id: null,
  created_at: '2026-07-30T12:00:00.000Z',
  updated_at: '2026-07-30T12:00:00.000Z',
  document_count: 1,
};

const feedbackItem = {
  feedback_id: 42,
  account_id: 'athlete-1',
  role: 'athlete',
  helpful: false,
  rating: 2,
  comment: 'Missed the point',
  outcome_signal: 'negative',
  correlation_type: 'shadow_message',
  correlation_id: 'msg-1',
  verification_state: 'durable_client' as const,
  human_review_required: true,
  created_at: '2026-07-30T12:00:00.000Z',
};

function capabilityOff(implemented: boolean) {
  return {
    dataSufficient: false,
    implemented,
    activated: false,
    measuredPerformance: null,
    unavailableReasons: { measuredPerformance: 'NOT_MEASURED' },
  };
}

// Enough of OrgMetrics for the SHADOW Intelligence panel to render its
// readings; the panel binds to the interface by import, so a shape change is a
// compile error rather than a NaN tile.
const growthMetrics = {
  period: 'Last 30 days',
  effectiveness: {
    unavailableReasons: {},
    avgRecommendationScore: 72,
    libraryUtilization: null,
    topicsWithGoodCoverage: [],
    concernedTopics: [],
  },
  engagement: {
    unavailableReasons: {},
    dailyActiveUsers: 4,
    avgMessagesPerSession: null,
    feedbackRate: null,
    usersByTier: { bronze: 1, silver: 0, gold: 0 },
    newUsersThisPeriod: 0,
  },
  safety: {
    unavailableReasons: {},
    highRiskFlagCount: 0,
    escalationsToHuman: 0,
    flaggedTopicsNeedingReview: [],
  },
  growth: {
    unavailableReasons: {},
    avgComplexityProgression: null,
    profileCompletionRate: null,
    tierAdvancementCount: null,
    totalInteractions: 88,
    reviewedHelpfulRate: null,
    filterRate: 0.125,
    avgSatisfaction: null,
    reviewedOutcomes: 3,
    researchRequirementsCreated: 2,
    researchRequirementsClosed: 1,
    newLibrarySources: 0,
  },
  viewerUnlocks: {
    strongPersonalization: capabilityOff(true),
    autoLibraryUpdates: capabilityOff(true),
    aggressiveResearchGeneration: capabilityOff(false),
    fineTuningPipeline: capabilityOff(false),
  },
};

const feedbackSummary = {
  total_responses: 12,
  helpful_count: 9,
  satisfaction_rate: 0.75,
  avg_rating: null,
};

// `reads` replaces the answer for any route whose URL contains the key, so a
// test can fail exactly one read and leave the rest of the console loading.
type ReadOverrides = Record<string, () => Promise<Response>>;

type ProjectionEntry = { intake_case_id: string; status: string; case_status?: string };

// The review projection answers as the route does (OFFICE-1): a `total`, the
// status filter on the case's own status, one case by id, limit and offset.
// The header's two count reads (limit 1 with a status) are answered from the
// last list read, without touching a test's own read counter.
function asProjection(response: Response, body: Record<string, unknown>, remember: (queue: ProjectionEntry[]) => void): Promise<Response> {
  return (async () => {
    const payload = await response.json().catch(() => undefined) as { ok?: unknown; queue?: unknown; total?: unknown } | undefined;
    if (!response.ok || !payload || payload.ok !== true || !Array.isArray(payload.queue) || 'total' in payload) {
      return { ...response, json: async () => payload } as Response;
    }
    const all = payload.queue as ProjectionEntry[];
    remember(all);
    const matching = all
      .filter((entry) => !body.status || (entry.case_status ?? entry.status) === body.status)
      .filter((entry) => !body.intake_case_id || entry.intake_case_id === body.intake_case_id);
    const offset = typeof body.offset === 'number' ? body.offset : 0;
    const limit = typeof body.limit === 'number' ? body.limit : 25;
    return jsonResponse({ ...payload, queue: matching.slice(offset, offset + limit), total: matching.length });
  })();
}

function consoleFetchMock({ withMetrics = false, reads = {} as ReadOverrides } = {}) {
  let lastQueue: ProjectionEntry[] = [];
  const remember = (queue: ProjectionEntry[]) => { lastQueue = queue; };
  return jest.fn(async (url: string, init?: RequestInit) => {
    const target = String(url);
    if (target.includes('/shadow/review-projection')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (body.limit === 1 && typeof body.status === 'string') {
        if (reads['#status-count']) await reads['#status-count']();
        return jsonResponse({
          ok: true,
          queue: [],
          total: lastQueue.filter((entry) => (entry.case_status ?? entry.status) === body.status).length,
        });
      }
      const override = Object.entries(reads).find(([fragment]) => target.includes(fragment));
      return asProjection(override ? await override[1]() : jsonResponse({ ok: true, queue: [queueEntry] }), body, remember);
    }
    for (const [fragment, answer] of Object.entries(reads)) {
      if (target.includes(fragment)) return answer();
    }
    if (target.includes('/shadow/metrics')) {
      return jsonResponse({ ok: true, metrics: withMetrics ? growthMetrics : null });
    }
    if (target.includes('/shadow/feedback')) {
      return jsonResponse({
        ok: true,
        summary: withMetrics ? feedbackSummary : null,
        items: [feedbackItem],
      });
    }
    if (target.includes('/shadow/telemetry')) {
      return jsonResponse({ ok: true, telemetry: [] });
    }
    if (target.includes('/shadow/authority')) {
      return jsonResponse({ ok: true, authority_checks: [] });
    }
    if (target.includes('/shadow/library/review-flags')) {
      return jsonResponse({ ok: true, flags: [] });
    }
    if (target.includes('/shadow/unlocks')) {
      return jsonResponse({ ok: true, thresholds: [], state: { features: {} } });
    }
    return jsonResponse({ ok: true, metrics: null });
  });
}

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
  window.localStorage.clear();
});

async function renderConsole(role: PilotSessionState['role'], options?: { withMetrics: boolean }) {
  const fetchMock = consoleFetchMock(options);
  mockUsePilotSession.mockReturnValue(session(role));
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<AdminShadowConsolePage />);
  await screen.findByText(/Board packet intake/);
  return fetchMock;
}

// The gym-only reads on this console refuse the platform owner
// (OD-2026-10-10-004 ruling 3; OD-2026-10-08-003): their panels are not drawn
// and their requests are not sent. What it may still read stays.
const GYM_ONLY_READS = ['/shadow/authority', '/shadow/review-projection', '/shadow/metrics', '/shadow/unlocks'];
const SHARED_READS = ['/shadow/telemetry', '/shadow/feedback', '/shadow/library/review-flags'];

function callsTo(fetchMock: jest.Mock, fragment: string) {
  return fetchMock.mock.calls.filter(([url]) => String(url).includes(fragment));
}

async function renderPlatformOwnerConsole() {
  const fetchMock = consoleFetchMock();
  mockUsePilotSession.mockReturnValue(session('platform_owner'));
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<AdminShadowConsolePage />);
  for (const fragment of SHARED_READS) {
    await waitFor(() => expect(callsTo(fetchMock, fragment).length).toBeGreaterThan(0));
  }
  return fetchMock;
}

it('sends a platform owner none of the gym-only reads and draws none of their panels', async () => {
  const fetchMock = await renderPlatformOwnerConsole();

  for (const fragment of GYM_ONLY_READS) {
    expect(callsTo(fetchMock, fragment)).toHaveLength(0);
  }
  expect(screen.queryByText(/SHADOW Intelligence/)).toBeNull();
  expect(screen.queryByText('Feature Unlock Thresholds')).toBeNull();
  expect(screen.queryByText('PENDING REVIEW QUEUE')).toBeNull();
  expect(screen.queryByText(/Board packet intake/)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: /show telemetry stream/i }));
  expect(screen.queryByText('SHADOW authority read model')).toBeNull();
  expect(screen.getByText('SHADOW telemetry read model')).toBeTruthy();
});

it('offers no intake write control to a platform owner', async () => {
  const fetchMock = await renderPlatformOwnerConsole();

  expect(screen.queryByRole('button', { name: /upload pdf/i })).toBeNull();
  expect(screen.getAllByText(/read-only in a platform-owner session/i).length).toBeGreaterThan(0);
  expect((screen.getByRole('button', { name: /approve for learning/i }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole('button', { name: /document security review/i })).toBeNull();
  for (const action of ['APPROVE', 'REJECT', 'IMPORT']) {
    expect(screen.queryByRole('button', { name: action })).toBeNull();
  }

  // No queue is read or drawn for this role, so no row can be selected and
  // the review keys have nothing to act on; nothing reaches the review route.
  expect(callsTo(fetchMock, '/intake/review-action')).toHaveLength(0);
  expect(screen.getByRole('link', { name: 'Omega' }).getAttribute('href')).toBe('/admin/platform');
});

it('asks nothing while the session is still being read', async () => {
  const fetchMock = consoleFetchMock();
  mockUsePilotSession.mockReturnValue({ ...session(null), loading: true });
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<AdminShadowConsolePage />);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  // Not even the console's shared reads: it starts once, when the role is
  // known. (The library review-flags panel reads on its own; that is shared.)
  for (const fragment of [...GYM_ONLY_READS, '/shadow/telemetry', '/shadow/feedback']) {
    expect(callsTo(fetchMock, fragment)).toHaveLength(0);
  }
});

it.each(['organization_admin', 'admin'] as const)('%s keeps every read and every panel', async (role) => {
  const fetchMock = await renderConsole(role, { withMetrics: true });

  for (const fragment of [...GYM_ONLY_READS, ...SHARED_READS]) {
    await waitFor(() => expect(callsTo(fetchMock, fragment).length).toBeGreaterThan(0));
  }
  await screen.findByText(/SHADOW Intelligence/);
  await screen.findByText('Feature Unlock Thresholds');
  expect(screen.getByText('PENDING REVIEW QUEUE')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /show telemetry and authority streams/i }));
  expect(screen.getByText('SHADOW authority read model')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Capabilities' }).getAttribute('href')).toBe('/admin');
});

it('leaves the intake write controls to a gym admin', async () => {
  await renderConsole('organization_admin');

  await waitFor(() => expect(screen.getByRole('button', { name: /upload pdf/i })).toBeTruthy());
  expect(screen.queryByText(/read-only in a platform-owner session/i)).toBeNull();
  expect((screen.getByRole('button', { name: 'APPROVE' }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole('button', { name: /approve for learning/i }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByRole('button', { name: /document security review/i })).toBeTruthy();
});

// ── After Hours room DNA ────────────────────────────────────────────────────

it('reads its rates off the room instrument and its counts off .stat', async () => {
  await renderConsole('organization_admin', { withMetrics: true });

  await waitFor(() => expect(document.querySelectorAll('.gauge-bezel').length).toBeGreaterThan(0));

  const captions = [...document.querySelectorAll('.gauge-cap')].map((node) => node.textContent);
  expect(captions).toContain('Filter Rate');
  expect(captions).toContain('Satisfaction');

  const values = [...document.querySelectorAll('.gauge-val')].map((node) => node.textContent);
  expect(values).toContain('12.5%');
  expect(values).toContain('75.0%');

  // Law 2: the red band is only for a reading with a genuine danger threshold,
  // and nothing server-side defines one for these rates.
  expect(document.querySelector('.gauge-arc')).toBeNull();

  // Counts are figures, not dials.
  const statLabels = [...document.querySelectorAll('.stat-label')].map((node) => node.textContent);
  expect(statLabels).toContain('Interactions');
  expect(statLabels).toContain('Research Created');
  // The count is new rows on the Library's sources shelf, not patterns.
  expect(statLabels).toContain('New Library Sources');
  expect(statLabels).not.toContain('New Patterns');
  expect(document.querySelectorAll('.stat-val').length).toBeGreaterThan(0);
});

// How the OLD look draws it; the new one hangs its orders under glass (shadowDeskNewLook.test.tsx).
it('wears the slate instrument panel, not the Front Office rivets', async () => {
  wearTheOldLook();
  await renderConsole('organization_admin');

  expect(await screen.findByText('SHADOW Data Intake + Command Console')).toBeTruthy();
  expect(document.querySelector('.rivet')).toBeNull();
  expect(document.querySelector('.frame')).toBeNull();
  expect(document.querySelectorAll('.mat-slate').length).toBeGreaterThan(0);
});

// ── A failed read is not zero ───────────────────────────────────────────────
//
// Each list on this console used to answer a failed read with its own empty
// state: the catch emptied the array (or nothing caught at all) and the render
// counted it. These pin, per list, that a read which did not come back says
// "unavailable" -- no empty sentence and no zero -- and that a read which came
// back empty still says so.

const notOk = async () => jsonResponse({ error: 'Database unavailable' }, false, 500);
const rejects = async (): Promise<Response> => {
  throw new Error('network down');
};
const unparseable = async () =>
  ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token'); } }) as unknown as Response;
const FAILED_READS: Array<[string, () => Promise<Response>]> = [
  ['answers non-ok', notOk],
  ['rejects', rejects],
  ['answers 200 with a body that will not parse', unparseable],
];

function renderConsoleWith(reads: ReadOverrides) {
  const fetchMock = consoleFetchMock({ reads });
  mockUsePilotSession.mockReturnValue(session('organization_admin'));
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<AdminShadowConsolePage />);
  return fetchMock;
}

function pageText() {
  return document.body.textContent ?? '';
}

function runCommand(command: string) {
  fireEvent.change(screen.getByPlaceholderText(/merge \| status \| list/), { target: { value: command } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit Command' }));
}

const INTAKE_UNAVAILABLE =
  'The intake queue could not be loaded. The list is unavailable, not empty. Reload to retry.';
const INTAKE_EMPTY = 'No pending intake items. Use Upload File to create staging entries.';

describe('the intake queue', () => {
  it.each(FAILED_READS)('says unavailable, never zero or empty, when the read %s', async (_label, read) => {
    renderConsoleWith({ '/shadow/review-projection': read });

    expect(await screen.findByText(INTAKE_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryByText(INTAKE_EMPTY)).toBeNull();
    expect(pageText()).toContain('Pending: unavailable');
    expect(pageText()).toContain('Approved: unavailable');
    expect(pageText()).not.toContain('Pending: 0');
    expect(pageText()).not.toContain('Approved: 0');
  });

  it.each(FAILED_READS)('answers the typed commands without claiming an empty queue when the read %s', async (_label, read) => {
    renderConsoleWith({ '/shadow/review-projection': read });
    await screen.findByText(INTAKE_UNAVAILABLE);

    runCommand('status');
    await screen.findByText(/MESSAGE: Queue=unavailable/);
    expect(pageText()).not.toContain('Queue=0');

    runCommand('list');
    await screen.findByText(/STATUS: List/);
    expect(pageText()).not.toContain('No pending intake items in queue.');

    runCommand('summarize');
    await screen.findByText(/STATUS: Summary/);
    expect(pageText()).not.toContain('0 pending item(s)');
    expect(pageText()).not.toMatch(/Queue status: \d/);
  });

  it('still says the queue is empty, and counts zero, when the read came back empty', async () => {
    renderConsoleWith({ '/shadow/review-projection': async () => jsonResponse({ ok: true, queue: [] }) });

    expect(await screen.findByText(INTAKE_EMPTY)).toBeTruthy();
    expect(pageText()).toContain('Pending: 0');
    expect(pageText()).toContain('Approved: 0');
    expect(screen.queryByText(INTAKE_UNAVAILABLE)).toBeNull();

    runCommand('status');
    await screen.findByText(/MESSAGE: Queue=0 /);
    runCommand('list');
    await screen.findByText(/MESSAGE: No pending intake items in queue\./);
    runCommand('summarize');
    await screen.findByText(/MESSAGE: Queue status: 0 of 0 case\(s\) shown/);
  });

  it('does not print the empty sentence before the first read has answered', async () => {
    let release: (response: Response) => void = () => {};
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    renderConsoleWith({ '/shadow/review-projection': () => held });

    expect(await screen.findByText('Loading intake queue…')).toBeTruthy();
    expect(screen.queryByText(INTAKE_EMPTY)).toBeNull();
    expect(pageText()).not.toContain('Pending: 0');

    release(jsonResponse({ ok: true, queue: [] }));
    expect(await screen.findByText(INTAKE_EMPTY)).toBeTruthy();
  });

  // The read runs again after every upload, review action and promotion. The
  // state is set by the read itself, so a re-read that fails cannot leave the
  // earlier count and rows standing as if they were the queue.
  it('says unavailable, and refuses the review keys, when a re-read after an upload fails', async () => {
    let queueReads = 0;
    const fetchMock = renderConsoleWith({
      '/shadow/review-projection': async () => {
        queueReads += 1;
        return queueReads > 1 ? notOk() : jsonResponse({ ok: true, queue: [queueEntry] });
      },
      '/shadow/upload': async () =>
        jsonResponse({
          ok: true,
          intake_case_id: 'case-2',
          classification: 'general',
          routed_queue: 'admin',
          document_type: 'general_intake',
        }),
    });
    await screen.findByText(/Board packet intake/);
    expect(pageText()).toContain('Pending: 1');

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File(['%PDF'], 'waiver.pdf', { type: 'application/pdf' })] } });

    expect(await screen.findByText(INTAKE_UNAVAILABLE)).toBeTruthy();
    expect(pageText()).toContain('Pending: unavailable');
    expect(pageText()).not.toMatch(/Pending: \d/);
    expect(screen.queryByRole('button', { name: 'APPROVE' })).toBeNull();
    expect(queueReads).toBe(2);

    // The upload left its row selected and in memory. With the list gone, the
    // keys and the typed commands are refused in words, before any write is
    // launched. (A refusal that threw instead would fail this test: jest
    // fails on the unhandled rejection.)
    const refusals = () => (pageText().match(/blocked: backend review queue is unavailable\./g) ?? []).length;
    fireEvent.keyDown(window, { key: 'a' });
    await waitFor(() => expect(refusals()).toBe(1));
    fireEvent.keyDown(window, { key: 'r' });
    await waitFor(() => expect(refusals()).toBe(2));
    fireEvent.keyDown(window, { key: 'i' });
    await waitFor(() => expect(refusals()).toBe(3));
    expect(pageText()).toContain('MESSAGE: Promotion blocked: backend review queue is unavailable.');
    runCommand('approve');
    await waitFor(() => expect(refusals()).toBe(4));
    runCommand('reject');
    await waitFor(() => expect(refusals()).toBe(5));
    expect(pageText()).toContain('MESSAGE: Review action blocked: backend review queue is unavailable.');

    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/intake/review-action'))).toBe(false);
    expect(queueReads).toBe(2);
  });
});

const FEEDBACK_UNAVAILABLE =
  'Feedback awaiting review could not be loaded. The list is unavailable, not empty. Refresh to retry.';
const FEEDBACK_EMPTY = 'No feedback is awaiting human review.';

describe('the feedback review queue', () => {
  it.each(FAILED_READS)('says unavailable, never zero or empty, when the read %s', async (_label, read) => {
    renderConsoleWith({ '/shadow/feedback': read });

    expect(await screen.findByText(FEEDBACK_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryByText(FEEDBACK_EMPTY)).toBeNull();
    expect(pageText()).not.toMatch(/Awaiting review \(\d+\)/);
  });

  it('still says nothing is awaiting review when the read came back empty', async () => {
    renderConsoleWith({ '/shadow/feedback': async () => jsonResponse({ ok: true, summary: null, items: [] }) });

    expect(await screen.findByText(FEEDBACK_EMPTY)).toBeTruthy();
    expect(pageText()).toContain('Awaiting review (0)');
    expect(screen.queryByText(FEEDBACK_UNAVAILABLE)).toBeNull();
  });

  it('drops the list it had when a later Refresh fails', async () => {
    let fail = false;
    renderConsoleWith({
      '/shadow/feedback': async () =>
        fail ? notOk() : jsonResponse({ ok: true, summary: null, items: [feedbackItem] }),
    });
    await screen.findByText('Missed the point');
    expect(pageText()).toContain('Awaiting review (1)');

    fail = true;
    // The Learning Review panel is the first panel with a Refresh lever.
    fireEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[0]);

    expect(await screen.findByText(FEEDBACK_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryByText('Missed the point')).toBeNull();
    expect(pageText()).not.toMatch(/Awaiting review \(\d+\)/);

    // And comes back, with its count, once a read answers again.
    fail = false;
    fireEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[0]);

    expect(await screen.findByText('Missed the point')).toBeTruthy();
    expect(pageText()).toContain('Awaiting review (1)');
    expect(screen.queryByText(FEEDBACK_UNAVAILABLE)).toBeNull();
  });
});

const TELEMETRY_UNAVAILABLE = 'SHADOW telemetry could not be loaded. Unavailable, not empty.';
const AUTHORITY_UNAVAILABLE = 'SHADOW authority checks could not be loaded. Unavailable, not empty.';
const TELEMETRY_EMPTY = 'No SHADOW telemetry events returned.';
const AUTHORITY_EMPTY = 'No SHADOW authority checks returned.';

async function openStreams() {
  await screen.findByText(/Board packet intake/);
  fireEvent.click(screen.getByRole('button', { name: /telemetry and authority streams/ }));
}

describe('the telemetry and authority streams', () => {
  it.each(FAILED_READS)('says telemetry is unavailable, not "none returned", when its read %s', async (_label, read) => {
    renderConsoleWith({ '/shadow/telemetry': read });
    await openStreams();

    expect(await screen.findByText(TELEMETRY_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryByText(TELEMETRY_EMPTY)).toBeNull();
  });

  it.each(FAILED_READS)('says authority checks are unavailable, not "none returned", when their read %s', async (_label, read) => {
    renderConsoleWith({ '/shadow/authority': read });
    await openStreams();

    expect(await screen.findByText(AUTHORITY_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryByText(AUTHORITY_EMPTY)).toBeNull();
  });

  it('keeps the stream that did answer when only the other one is refused', async () => {
    renderConsoleWith({ '/shadow/telemetry': notOk });
    await openStreams();

    expect(await screen.findByText(TELEMETRY_UNAVAILABLE)).toBeTruthy();
    expect(await screen.findByText(AUTHORITY_EMPTY)).toBeTruthy();
    expect(screen.queryByText(AUTHORITY_UNAVAILABLE)).toBeNull();
  });

  it('still says none were returned when both reads came back empty', async () => {
    renderConsoleWith({});
    await openStreams();

    expect(await screen.findByText(TELEMETRY_EMPTY)).toBeTruthy();
    expect(await screen.findByText(AUTHORITY_EMPTY)).toBeTruthy();
    expect(screen.queryByText(TELEMETRY_UNAVAILABLE)).toBeNull();
    expect(screen.queryByText(AUTHORITY_UNAVAILABLE)).toBeNull();
  });
});

// A body that parses is not yet a read. Each list takes its answer only when
// the application says ok AND the list is actually in it; `{ ok: false, <list>:
// [] }` and `{ ok: true }` used to be taken as "loaded, and empty".
describe('a 200 that parses but is not the list', () => {
  interface ListUnderTest {
    route: string;
    key: string;
    unavailable: string;
    empty: string;
    // The zero this list would print if the body were taken as loaded-empty.
    zero: RegExp | null;
    behindLever: boolean;
  }
  const lists: Array<[string, ListUnderTest]> = [
    ['intake queue', { route: '/shadow/review-projection', key: 'queue', unavailable: INTAKE_UNAVAILABLE, empty: INTAKE_EMPTY, zero: /Pending: \d/, behindLever: false }],
    ['feedback review queue', { route: '/shadow/feedback', key: 'items', unavailable: FEEDBACK_UNAVAILABLE, empty: FEEDBACK_EMPTY, zero: /Awaiting review \(\d+\)/, behindLever: false }],
    ['telemetry stream', { route: '/shadow/telemetry', key: 'telemetry', unavailable: TELEMETRY_UNAVAILABLE, empty: TELEMETRY_EMPTY, zero: null, behindLever: true }],
    ['authority stream', { route: '/shadow/authority', key: 'authority_checks', unavailable: AUTHORITY_UNAVAILABLE, empty: AUTHORITY_EMPTY, zero: null, behindLever: true }],
  ];
  const shapes: Array<[string, (key: string) => unknown]> = [
    ['ok:false with an empty list present', (key) => ({ ok: false, [key]: [] })],
    ['ok:true with the list absent', () => ({ ok: true })],
    // The two halves are exact: only `true` is ok, and only an array is a list.
    ['a truthy ok that is not true, with an empty list', (key) => ({ ok: 1, [key]: [] })],
    ['ok:true with an object where the list should be', (key) => ({ ok: true, [key]: {} })],
    ['a null body', () => null],
  ];
  const cases = lists.flatMap(([name, list]) =>
    shapes.map(([shape, body]) => [name, shape, list, body] as const),
  );

  it.each(cases)('%s is unavailable, never empty or zero, for %s', async (_name, _shape, list, body) => {
    renderConsoleWith({ [list.route]: async () => jsonResponse(body(list.key)) });
    if (list.behindLever) {
      fireEvent.click(await screen.findByRole('button', { name: /telemetry and authority streams/ }));
    }

    expect(await screen.findByText(list.unavailable)).toBeTruthy();
    expect(screen.queryByText(list.empty)).toBeNull();
    if (list.zero) expect(pageText()).not.toMatch(list.zero);
  });

  it.each(shapes)('review flags heading carries no count for %s', async (_shape, body) => {
    renderConsoleWith({ '/shadow/library/review-flags': async () => jsonResponse(body('flags')) });
    await screen.findByText(/Board packet intake/);

    await waitFor(() => expect(screen.queryByText('Loading flags…')).toBeNull());
    expect(screen.getByRole('heading', { name: /Review Flags/ }).textContent).toBe('Review Flags');
    expect(screen.queryByText(/No pending flags\./)).toBeNull();
    expect(screen.getByText('Failed to load library review flags')).toBeTruthy();
  });
});

describe('the library review flags heading', () => {
  it.each(FAILED_READS)('carries no count when the read %s', async (_label, read) => {
    renderConsoleWith({ '/shadow/library/review-flags': read });
    await screen.findByText(/Board packet intake/);

    await waitFor(() => expect(screen.queryByText('Loading flags…')).toBeNull());
    expect(screen.getByRole('heading', { name: /Review Flags/ }).textContent).toBe('Review Flags');
    expect(pageText()).not.toContain('Review Flags (0)');
    expect(screen.queryByText(/No pending flags\./)).toBeNull();
  });

  it('counts zero when the read came back empty', async () => {
    renderConsoleWith({});

    expect(await screen.findByText(/No pending flags\./)).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Review Flags/ }).textContent).toBe('Review Flags (0)');
  });
});

describe('the console names itself and reads its dials honestly (F-024)', () => {
  it('has one page heading', async () => {
    await renderConsole('organization_admin');

    expect(screen.getByRole('heading', { level: 1, name: 'SHADOW Admin Console' })).toBeTruthy();
  });

  it('says no outcome was reviewed, not "Unavailable", when that is the reason there is no effectiveness score', async () => {
    const noReviews = {
      ...growthMetrics,
      effectiveness: {
        ...growthMetrics.effectiveness,
        avgRecommendationScore: null,
        unavailableReasons: { avgRecommendationScore: 'NO_HUMAN_REVIEWED_OUTCOMES_IN_PERIOD' },
      },
    };
    renderConsoleWith({ '/shadow/metrics': async () => jsonResponse({ ok: true, metrics: noReviews }) });

    expect(await screen.findByText('No reviewed outcomes yet')).toBeTruthy();
    const effectivenessGauge = screen.getByText('Effectiveness').closest('.gauge');
    expect(effectivenessGauge?.textContent).not.toContain('Unavailable');
  });
});

describe('the feature unlock panel reports each fact on its own (L46 item 13)', () => {
  const fineTuningThreshold = {
    featureKey: 'fine_tuning_pipeline',
    metricKey: 'org_labeled_training_examples',
    minValue: 500,
    activationMode: 'enabled',
    description: 'Disabled until an approved training-data process exists.',
  };

  it('says a switched-on, counter-met fine-tuning pipeline is not built, not on and not measured', async () => {
    renderConsoleWith({
      '/shadow/unlocks': async () => jsonResponse({
        ok: true,
        thresholds: [fineTuningThreshold],
        state: {
          features: {
            fine_tuning_pipeline: {
              unlocked: false,
              activationMode: 'enabled',
              satisfied: true,
              implemented: false,
              measuredPerformance: null,
              currentValue: 600,
              thresholdValue: 500,
            },
          },
        },
      }),
    });

    expect(await screen.findByText('Not built: the app has no fine-tuning code.')).toBeTruthy();
    expect(screen.getByText('Reviewed feedback with a message (not training data)')).toBeTruthy();
    expect(pageText()).toContain('Enough data: yes (600 / 500) \u00b7 Built: no \u00b7 On: no \u00b7 Measured: not measured');
    // The raw counter key no longer stands in for what it counts.
    expect(pageText()).not.toContain('org_labeled_training_examples: 600');
    expect(pageText()).not.toContain('Counter has not reached the threshold.');
  });
});

describe('the feature unlock panel says what Library proposals do to the concern list', () => {
  it('notes it on the auto_library_updates row', async () => {
    renderConsoleWith({
      '/shadow/unlocks': async () => jsonResponse({
        ok: true,
        thresholds: [{
          featureKey: 'auto_library_updates',
          metricKey: 'org_recommendation_outcomes',
          minValue: 40,
          activationMode: 'observation',
          description: 'Enable automatic promote/demote updates.',
        }],
        state: {
          features: {
            auto_library_updates: {
              unlocked: false,
              activationMode: 'observation',
              satisfied: false,
              implemented: true,
              measuredPerformance: null,
              currentValue: 3,
              thresholdValue: 40,
            },
          },
        },
      }),
    });

    expect(await screen.findByText('With proposals on, a pending promote can keep a topic off the concern list until a curator acts.')).toBeTruthy();
  });
});

describe('IMPORT is hidden until it works', () => {
  beforeEach(() => { mockImportOffered = jest.requireActual<{ INTAKE_IMPORT_OFFERED: boolean }>('./importOffered').INTAKE_IMPORT_OFFERED; });
  afterEach(() => { mockImportOffered = true; });

  async function openCase(status: string) {
    const fetchMock = consoleFetchMock({
      reads: {
        '/shadow/review-projection': async () => jsonResponse({ ok: true, queue: [{ ...queueEntry, status }] }),
        '/intake/review-action': async () => jsonResponse({ ok: true }),
      },
    });
    mockUsePilotSession.mockReturnValue(session('organization_admin'));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<AdminShadowConsolePage />);
    await screen.findByText(/Board packet intake/);
    fireEvent.click(screen.getByRole('button', { name: 'VIEW' }));
    return fetchMock;
  }

  it('draws no IMPORT button, and the I key sends and says nothing, even on an approved case with a payload', async () => {
    const fetchMock = await openCase('approved');
    fireEvent.change(await screen.findByLabelText('Notes'), { target: { value: '{"athlete_id":"a-1"}' } });

    expect(screen.queryByRole('button', { name: 'IMPORT' })).toBeNull();
    await act(async () => { fireEvent.keyDown(window, { key: 'i' }); });

    expect(callsTo(fetchMock, '/intake/review-action')).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/Promot|Import blocked/);
  });

  it('names no I key and no IMPORT in its help', async () => {
    await openCase('pending_review');
    expect(screen.getByText('Shortcuts: V view, A approve, R reject on selected item.')).toBeTruthy();
    runCommand('summarize');
    expect(await screen.findByText(/Review documents, then APPROVE or REJECT\./)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/then APPROVE and IMPORT|I import/);
  });

  it.each([['APPROVE', 'a', 'approve'], ['REJECT', 'r', 'reject']])('%s still works by its button and its key', async (button, key, action) => {
    const byButton = await openCase('pending_review');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: button })); });
    expect(JSON.parse(String((callsTo(byButton, '/intake/review-action')[0][1] as RequestInit).body)).action).toBe(action);
    cleanup();

    const byKey = await openCase('pending_review');
    await act(async () => { fireEvent.keyDown(window, { key }); });
    expect(JSON.parse(String((callsTo(byKey, '/intake/review-action')[0][1] as RequestInit).body)).action).toBe(action);
  });
});

// TSCAP-1 (21A-F1): a refused Promote is shown on the row it was for.
it("shows the server's reason for a refused Promote on that row", async () => {
  const reason = 'This case was already promoted to another athlete.';
  const fetchMock = consoleFetchMock({
    reads: {
      '/shadow/review-projection': async () =>
        jsonResponse({ ok: true, queue: [{ ...queueEntry, status: 'approved' }] }),
      '/intake/review-action': async () => jsonResponse({ error: reason }, false, 409),
    },
  });
  mockUsePilotSession.mockReturnValue(session('organization_admin'));
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<AdminShadowConsolePage />);
  await screen.findByText(/Board packet intake/);

  fireEvent.click(screen.getByRole('button', { name: 'VIEW' }));
  fireEvent.change(await screen.findByLabelText('Notes'), {
    target: { value: '{"athlete_id":"a-1"}' },
  });
  expect(screen.queryByTestId('promote-refusal')).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'IMPORT' }));
  });

  const refusal = await screen.findByTestId('promote-refusal');
  expect(refusal.textContent).toContain(reason);
  expect(refusal.getAttribute('role')).toBe('alert');
  expect(callsTo(fetchMock, '/intake/review-action')).toHaveLength(1);
});

it('does not call a lost connection on Promote a refusal', async () => {
  const fetchMock = consoleFetchMock({
    reads: {
      '/shadow/review-projection': async () =>
        jsonResponse({ ok: true, queue: [{ ...queueEntry, status: 'approved' }] }),
      '/intake/review-action': async () => {
        throw new TypeError('Failed to fetch');
      },
    },
  });
  mockUsePilotSession.mockReturnValue(session('organization_admin'));
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<AdminShadowConsolePage />);
  await screen.findByText(/Board packet intake/);
  fireEvent.click(screen.getByRole('button', { name: 'VIEW' }));
  fireEvent.change(await screen.findByLabelText('Notes'), { target: { value: '{"athlete_id":"a-1"}' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'IMPORT' }));
  });
  // ADMINFORMS-1b: the row says it is not known and what the record shows.
  // Approved after a Promote means it was not imported yet.
  await waitFor(() => expect(screen.getByTestId('row-notice').textContent).toContain('It is not known whether this went through. The record shows Approved, which means it was not imported yet.'));
  expect(screen.queryByTestId('promote-refusal')).toBeNull();
  expect(document.body.textContent).not.toContain('Failed to fetch');
});

// ---------------------------------------------------------------------------
// ADMINFORMS-1b
// ---------------------------------------------------------------------------

const entryB = { ...queueEntry, intake_case_id: 'case-2', summary: 'Waiver scan', document_count: 3 };

function reviewBodies(fetchMock: jest.Mock) {
  return callsTo(fetchMock, '/intake/review-action').map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

async function openConsole(entries: unknown[], extra: ReadOverrides = {}) {
  const fetchMock = renderConsoleWith({
    '/shadow/review-projection': async () => jsonResponse({ ok: true, queue: entries }),
    ...extra,
  });
  await screen.findByText(/Board packet intake/);
  return fetchMock;
}

const viewFirst = () => fireEvent.click(screen.getAllByRole('button', { name: 'VIEW' })[0]);
const notesBox = () => screen.getByLabelText('Notes') as HTMLTextAreaElement;

describe('ADMINFORMS-1b: the panel shows the record, not made-up boxes', () => {
  it('has none of the five boxes, no Quick Add, no made-up confidence, and no page-made type or destination on the row', async () => {
    await openConsole([queueEntry]);
    viewFirst();
    await screen.findByTestId('record-status');

    for (const label of ['Detected Type', 'Suggested Destination', 'Confidence', 'Requires Jason Review', 'Destination Route']) {
      expect(screen.queryByLabelText(label)).toBeNull();
      expect(pageText()).not.toContain(label);
    }
    expect(pageText()).not.toContain('Quick Add');
    expect(pageText()).not.toContain('Medium');
    expect(pageText()).not.toContain('Data Type:');
  });

  it('the badge reads the record: pending review stays pending, and approved reads Approved', async () => {
    await openConsole([queueEntry]);
    viewFirst();
    expect((await screen.findByTestId('record-status')).textContent).toContain('Pending review');
    expect(pageText()).not.toContain('APPROVED FOR IMPORT');
    expect(pageText()).not.toContain('PENDING JASON REVIEW');
  });

  it('an approved record reads Approved', async () => {
    await openConsole([{ ...queueEntry, status: 'approved' }]);
    viewFirst();
    expect((await screen.findByTestId('record-status')).textContent).toContain('Approved');
  });

  it('shows the case facts from the server as plain text, outside the notes box', async () => {
    await openConsole([{ ...queueEntry, primary_athlete_id: 'a-9', shadow_event_name: 'Spring card' }]);
    viewFirst();
    expect((await screen.findByTestId('case-facts')).textContent).toBe('Documents in case: 1 | Athlete: a-9 | Event: Spring card');
    expect(notesBox().value).toBe('');
  });

  it('keeps the upload answer after the re-read rebuilds the queue', async () => {
    let reads = 0;
    await openConsole([queueEntry], {
      '/shadow/review-projection': async () => {
        reads += 1;
        return jsonResponse({ ok: true, queue: reads > 1 ? [entryB, queueEntry] : [queueEntry] });
      },
      '/shadow/upload': async () =>
        jsonResponse({ ok: true, intake_case_id: 'case-2', classification: 'waiver', routed_queue: 'admin', document_type: 'general_intake' }),
    });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File(['%PDF'], 'waiver.pdf', { type: 'application/pdf' })] } });
    await waitFor(() => expect(reads).toBe(2));
    const answer = await screen.findByTestId('upload-answer');
    expect(answer.textContent).toContain('Classification: waiver');
    expect(answer.textContent).toContain('Queue: admin');
    expect(answer.textContent).toContain('Document type: general_intake');
  });

  it('after a failed queue read the panel says so and shows no status badge', async () => {
    let reads = 0;
    await openConsole([queueEntry], {
      '/shadow/review-projection': async () => {
        reads += 1;
        return reads > 1 ? notOk() : jsonResponse({ ok: true, queue: [queueEntry] });
      },
      '/intake/review-action': async () => jsonResponse({ ok: true }),
    });
    viewFirst();
    await screen.findByTestId('record-status');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'APPROVE' }));
    });
    expect((await screen.findByTestId('panel-not-read')).textContent).toContain('could not be read');
    expect(screen.queryByTestId('record-status')).toBeNull();
  });
});

describe('ADMINFORMS-1b: typed notes belong to their case', () => {
  it('survives an Approve and its re-read, never shows under another case, and Import sends it', async () => {
    let approved = false;
    const fetchMock = await openConsole([queueEntry, entryB], {
      '/shadow/review-projection': async () =>
        jsonResponse({ ok: true, queue: [{ ...queueEntry, status: approved ? 'approved' : 'pending_review' }, entryB] }),
      '/intake/review-action': async () => {
        approved = true;
        return jsonResponse({ ok: true });
      },
    });
    const views = screen.getAllByRole('button', { name: 'VIEW' });
    fireEvent.click(views[0]);
    fireEvent.change(await screen.findByLabelText('Notes'), { target: { value: '{"athlete_id":"a-1"}' } });
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'APPROVE' })[0]);
    });
    await waitFor(() => expect(screen.getByTestId('record-status').textContent).toContain('Approved'));
    expect(notesBox().value).toBe('{"athlete_id":"a-1"}');
    expect(reviewBodies(fetchMock)[0]).toMatchObject({ action: 'approve', notes: '{"athlete_id":"a-1"}' });

    fireEvent.click(screen.getAllByRole('button', { name: 'VIEW' })[1]);
    await waitFor(() => expect(screen.getByText(/Selected: Waiver scan/)).toBeTruthy());
    expect(notesBox().value).toBe('');
    fireEvent.click(screen.getAllByRole('button', { name: 'VIEW' })[0]);
    await waitFor(() => expect(notesBox().value).toBe('{"athlete_id":"a-1"}'));

    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'IMPORT' })[0]);
    });
    expect(reviewBodies(fetchMock)[1]).toMatchObject({ action: 'promote', promotion: { athlete_id: 'a-1' } });
    await waitFor(() => expect(notesBox().value).toBe(''));
  });

  it('sends only what was typed with a Reject: nothing when nothing was typed', async () => {
    const fetchMock = await openConsole([queueEntry], { '/intake/review-action': async () => jsonResponse({ ok: true }) });
    viewFirst();
    await screen.findByTestId('record-status');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'REJECT' }));
    });
    expect(reviewBodies(fetchMock)[0]).toEqual({ intake_case_id: 'case-1', action: 'reject', notes: '', expected_status: 'pending_review' });
  });

  it('keeps notes the admin added while a Reject was running', async () => {
    let release: (value: Response) => void = () => {};
    await openConsole([queueEntry], {
      '/intake/review-action': () => new Promise<Response>((resolve) => { release = resolve; }),
    });
    viewFirst();
    fireEvent.change(await screen.findByLabelText('Notes'), { target: { value: 'first' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'REJECT' }));
    });
    fireEvent.change(notesBox(), { target: { value: 'first and more' } });
    await act(async () => {
      release(jsonResponse({ ok: true }));
    });
    await waitFor(() => expect(pageText()).toContain('Backend rejection recorded'));
    expect(notesBox().value).toBe('first and more');
  });

  it('clears notes after a Reject that went through when nothing was added', async () => {
    await openConsole([queueEntry], { '/intake/review-action': async () => jsonResponse({ ok: true }) });
    viewFirst();
    fireEvent.change(await screen.findByLabelText('Notes'), { target: { value: 'done with this' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'REJECT' }));
    });
    await waitFor(() => expect(notesBox().value).toBe(''));
  });
});

describe('ADMINFORMS-1b: a refused or unknown Approve or Reject is shown on the row', () => {
  it('shows the server words for a 4xx, and keeps the typed notes', async () => {
    await openConsole([queueEntry], {
      '/intake/review-action': async () => jsonResponse({ error: 'This case is already closed.' }, false, 409),
    });
    viewFirst();
    fireEvent.change(await screen.findByLabelText('Notes'), { target: { value: 'keep me' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'APPROVE' }));
    });
    expect((await screen.findByTestId('row-notice')).textContent).toBe('Approve refused: This case is already closed.');
    expect(notesBox().value).toBe('keep me');
  });

  it('says not known after a 5xx, reads again, and then says what the record shows', async () => {
    const fetchMock = await openConsole([queueEntry], {
      '/intake/review-action': async () => jsonResponse({ error: 'boom' }, false, 502),
    });
    viewFirst();
    await screen.findByTestId('record-status');
    const before = callsTo(fetchMock, '/shadow/review-projection').length;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'REJECT' }));
    });
    const notice = (await screen.findByTestId('row-notice')).textContent ?? '';
    expect(notice).toBe('It is not known whether this went through. The record shows Pending review.');
    // OFFICE-1: that one case is asked for by id, whatever the filter.
    const after = callsTo(fetchMock, '/shadow/review-projection').slice(before).map(([, init]) => JSON.parse(String((init as RequestInit).body)));
    expect(after).toContainEqual({ intake_case_id: 'case-1', limit: 1 });
    expect(notice).not.toMatch(/refused|saved|recorded/i);
  });

  it('says not known after a dropped connection, and says so when the re-read fails too', async () => {
    let reads = 0;
    await openConsole([queueEntry], {
      '/shadow/review-projection': async () => {
        reads += 1;
        return reads > 1 ? notOk() : jsonResponse({ ok: true, queue: [queueEntry] });
      },
      '/intake/review-action': rejects,
    });
    viewFirst();
    await screen.findByTestId('record-status');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'APPROVE' }));
    });
    expect((await screen.findByTestId('row-notice')).textContent).toBe(
      'Board packet intake: It is not known whether this went through, and the queue could not be read again to check.',
    );
  });

  // Leftover 3 (PR b): the one-case read fails but the queue read again
  // works. The words say what that fresh read shows, from the rows it
  // returned, or that the case is not in the part read.
  it.each([
    ['in the fresh read, says what the record shows', [{ ...queueEntry, status: 'approved', case_status: 'approved' }], 'It is not known whether this went through. The record shows Approved.'],
    ['not in the fresh read, says so', [entryB], 'It is not known whether this went through. The queue was read again, and this case is not in the part read.'],
  ])('one-case read fails, queue read works: the case %s', async (_label, fresh, words) => {
    let reads = 0;
    await openConsole([queueEntry], {
      '/shadow/review-projection': async () => {
        reads += 1;
        if (reads === 1) return jsonResponse({ ok: true, queue: [queueEntry] });
        // The one-case read after the lost answer fails; the queue read after it works.
        return reads === 2 ? notOk() : jsonResponse({ ok: true, queue: fresh });
      },
      '/intake/review-action': rejects,
    });
    viewFirst();
    await screen.findByTestId('record-status');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'APPROVE' }));
    });
    const notice = (await screen.findByTestId('row-notice')).textContent ?? '';
    expect(notice).toContain(words);
    expect(notice).not.toMatch(/could not be read again/);
  });

  it('a 5xx on Promote is not called a refusal', async () => {
    await openConsole([{ ...queueEntry, status: 'approved' }], {
      '/intake/review-action': async () => jsonResponse({ error: 'boom' }, false, 500),
    });
    viewFirst();
    fireEvent.change(await screen.findByLabelText('Notes'), { target: { value: '{"athlete_id":"a-1"}' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'IMPORT' }));
    });
    expect(screen.queryByTestId('promote-refusal')).toBeNull();
    expect((await screen.findByTestId('row-notice')).textContent).toContain('not imported yet');
  });
});

describe('ADMINFORMS-1b: accepted, but the read-back fails', () => {
  it('Approve: says the server accepted it and the queue could not be read again', async () => {
    let reads = 0;
    await openConsole([queueEntry], {
      '/shadow/review-projection': async () => {
        reads += 1;
        return reads > 1 ? notOk() : jsonResponse({ ok: true, queue: [queueEntry] });
      },
      '/intake/review-action': async () => jsonResponse({ ok: true }),
    });
    viewFirst();
    await screen.findByTestId('record-status');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'APPROVE' }));
    });
    expect((await screen.findByTestId('row-notice')).textContent).toContain('The server accepted this, but the queue could not be read again');
  });

  it('a telemetry-only failure after an accepted Approve does not blame the queue', async () => {
    let telemetryReads = 0;
    await openConsole([queueEntry], {
      '/shadow/telemetry': async () => {
        telemetryReads += 1;
        return telemetryReads > 1 ? notOk() : jsonResponse({ ok: true, telemetry: [] });
      },
      '/intake/review-action': async () => jsonResponse({ ok: true }),
    });
    viewFirst();
    await screen.findByTestId('record-status');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'APPROVE' }));
    });
    await waitFor(() => expect(pageText()).toContain('Backend approval recorded'));
    expect(screen.queryByTestId('row-notice')).toBeNull();
  });

  it('Promote: the server accepted, the queue read fails: the row says so and the used notes are cleared', async () => {
    let reads = 0;
    await openConsole([{ ...queueEntry, status: 'approved' }], {
      '/shadow/review-projection': async () => {
        reads += 1;
        return reads > 1 ? notOk() : jsonResponse({ ok: true, queue: [{ ...queueEntry, status: 'approved' }] });
      },
      '/intake/review-action': async () => jsonResponse({ ok: true }),
    });
    viewFirst();
    fireEvent.change(await screen.findByLabelText('Notes'), { target: { value: '{"athlete_id":"a-1"}' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'IMPORT' }));
    });
    expect((await screen.findByTestId('row-notice')).textContent).toContain('The server accepted this');
    // The server used the notes, so the box is empty even though the re-read failed.
    expect(notesBox().value).toBe('');
  });

  it('a Reject refused with a 4xx shows the words and keeps the typed notes', async () => {
    await openConsole([queueEntry], {
      '/intake/review-action': async () => jsonResponse({ error: 'Not allowed for this case.' }, false, 403),
    });
    viewFirst();
    fireEvent.change(await screen.findByLabelText('Notes'), { target: { value: 'my reason' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'REJECT' }));
    });
    expect((await screen.findByTestId('row-notice')).textContent).toBe('Reject refused: Not allowed for this case.');
    expect(notesBox().value).toBe('my reason');
  });
});

describe('ADMINFORMS-1b: row messages stay true and say which case', () => {
  it('names the case in a message shown while the rows are off the screen', async () => {
    let reads = 0;
    await openConsole([queueEntry], {
      '/shadow/review-projection': async () => {
        reads += 1;
        return reads > 1 ? notOk() : jsonResponse({ ok: true, queue: [queueEntry] });
      },
      '/intake/review-action': async () => jsonResponse({ ok: true }),
    });
    viewFirst();
    await screen.findByTestId('record-status');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'APPROVE' }));
    });
    expect((await screen.findByTestId('row-notice')).textContent).toBe(
      'Board packet intake: The server accepted this, but the queue could not be read again to show it. Reload the queue to see the record.',
    );
  });

  it('drops a "could not be read again" message once a queue read works, and keeps a refusal', async () => {
    let reads = 0;
    await openConsole([queueEntry, entryB], {
      '/shadow/review-projection': async () => {
        reads += 1;
        // read 1 loads; read 2 (after Approve) fails; read 3 (after an upload) works
        return reads === 2 ? notOk() : jsonResponse({ ok: true, queue: [queueEntry, entryB] });
      },
      '/intake/review-action': async () => jsonResponse({ ok: true }),
      '/shadow/upload': async () =>
        jsonResponse({ ok: true, intake_case_id: 'case-3', classification: 'waiver', routed_queue: 'admin', document_type: 'general_intake' }),
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'VIEW' })[0]);
    await screen.findByTestId('record-status');
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'APPROVE' })[0]);
    });
    expect((await screen.findByTestId('row-notice')).textContent).toContain('could not be read again');

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File(['%PDF'], 'waiver.pdf', { type: 'application/pdf' })] } });
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(3));
    await waitFor(() => expect(screen.queryByTestId('row-notice')).toBeNull());
  });
});


// ---------------------------------------------------------------------------
// OFFICE-1 items 3, 4 and 5
// ---------------------------------------------------------------------------

function uploadFile(name = 'waiver.pdf') {
  const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(fileInput, { target: { files: [new File(['%PDF'], name, { type: 'application/pdf' })] } });
}

function projectionBodies(fetchMock: jest.Mock) {
  return callsTo(fetchMock, '/shadow/review-projection').map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
}

describe('OFFICE-1 item 3: an upload that worked is never called a failure', () => {
  it('says the file is in, with its case, when only the list refresh after it fails', async () => {
    let reads = 0;
    renderConsoleWith({
      '/shadow/review-projection': async () => {
        reads += 1;
        return reads > 1 ? notOk() : jsonResponse({ ok: true, queue: [queueEntry] });
      },
      '/shadow/upload': async () =>
        jsonResponse({ ok: true, intake_case_id: 'case-2', classification: 'general', routed_queue: 'admin', document_type: 'general_intake' }),
    });
    await screen.findByText(/Board packet intake/);

    uploadFile();

    expect((await screen.findByTestId('upload-notice')).textContent).toContain('waiver.pdf is in as case case-2. The list could not be refreshed. Do not upload it again');
    expect(pageText()).not.toContain('Upload processing failed');
    expect(screen.queryByText(/Ingest request failed/)).toBeNull();
  });

  it('after a lost answer, reads the queue and shows a case with that file name and when it was added', async () => {
    const named = { ...queueEntry, intake_case_id: 'case-9', summary: 'SHADOW upload: waiver.pdf', created_at: '2026-12-14T15:30:00.000Z' };
    let uploaded = false;
    const fetchMock = renderConsoleWith({
      '/shadow/review-projection': async () => jsonResponse({ ok: true, queue: uploaded ? [named, queueEntry] : [queueEntry] }),
      '/shadow/upload': async () => {
        uploaded = true;
        throw new TypeError('Failed to fetch');
      },
    });
    await screen.findByText(/Board packet intake/);

    uploadFile();

    const notice = (await screen.findByTestId('upload-notice')).textContent ?? '';
    expect(notice).toMatch(/^▲It is not known whether waiver\.pdf went in\. The queue shows waiver\.pdf, added .+, as case case-9\. If that is this upload, do not send it again\.$/);
    // The newest rows, with no status filter.
    expect(projectionBodies(fetchMock)).toContainEqual({ limit: 25 });
  });

  it('after a lost answer, finds the case under the name the server stores: "waiver (1).pdf" is "waiver _1_.pdf"', async () => {
    const named = { ...queueEntry, intake_case_id: 'case-9', summary: 'SHADOW upload: waiver _1_.pdf', created_at: '2026-12-14T15:30:00.000Z' };
    let uploaded = false;
    renderConsoleWith({
      '/shadow/review-projection': async () => jsonResponse({ ok: true, queue: uploaded ? [named, queueEntry] : [queueEntry] }),
      '/shadow/upload': async () => {
        uploaded = true;
        throw new TypeError('Failed to fetch');
      },
    });
    await screen.findByText(/Board packet intake/);

    uploadFile('waiver (1).pdf');

    const notice = (await screen.findByTestId('upload-notice')).textContent ?? '';
    expect(notice).toMatch(/The queue shows waiver _1_\.pdf, added .+, as case case-9\. If that is this upload, do not send it again\.$/);
    expect(notice).not.toContain('does not show');
  });

  it('after a lost answer with no such case, says the queue does not show it yet', async () => {
    renderConsoleWith({
      '/shadow/upload': async () => jsonResponse({ error: 'upstream' }, false, 503),
    });
    await screen.findByText(/Board packet intake/);

    uploadFile();

    expect((await screen.findByTestId('upload-notice')).textContent).toContain('The queue does not show waiver.pdf yet');
  });
});

describe('OFFICE-1 item 4: the queue says how many there are, and reaches the older ones', () => {
  const many = Array.from({ length: 30 }, (_, index) => ({
    ...queueEntry,
    intake_case_id: `case-${index + 1}`,
    summary: `Case ${index + 1}`,
    status: index < 20 ? 'pending_review' as const : 'approved' as const,
  }));

  it('shows 25 of 30, and Show older reads the next ones after the rows on screen', async () => {
    const fetchMock = renderConsoleWith({ '/shadow/review-projection': async () => jsonResponse({ ok: true, queue: many }) });
    await screen.findByText('Case 1');

    expect(screen.getByTestId('queue-shown').textContent).toContain('Showing 25 of 30 cases');
    expect(screen.queryByText('Case 30')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });

    expect(await screen.findByText('Case 30')).toBeTruthy();
    expect(screen.getByTestId('queue-shown').textContent).toContain('Showing 30 of 30 cases');
    expect(projectionBodies(fetchMock)).toContainEqual({ limit: 25, offset: 25 });
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  });

  // A queue whose case 1 reads Approved once the Approve is in; reads made
  // after it are held until the test lets them answer, in the order it picks.
  function heldQueue() {
    const state = { approved: false, holding: false };
    const held: Array<() => void> = [];
    const fetchMock = renderConsoleWith({
      '/shadow/review-projection': async () => {
        const queue = many.map((entry, index) => (index === 0 && state.approved ? { ...entry, status: 'approved' as const } : entry));
        const answer = jsonResponse({ ok: true, queue });
        if (!state.holding) return answer;
        return new Promise<Response>((resolve) => { held.push(() => resolve(answer)); });
      },
      '/intake/review-action': async () => {
        state.approved = true;
        return jsonResponse({ ok: true });
      },
    });
    return { state, held, fetchMock };
  }
  const caseOneRow = () => Array.from(document.querySelectorAll('article')).find((row) => /Item Name: Case 1Source/.test(row.textContent ?? ''));
  const listReads = (fetchMock: jest.Mock) => projectionBodies(fetchMock).filter((body) => 'offset' in body);

  async function approveCaseOne() {
    fireEvent.click(screen.getAllByRole('button', { name: 'VIEW' })[0]);
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'APPROVE' })[0]);
    });
  }

  it('Show older does nothing while the re-read after an Approve is out', async () => {
    const { state, held, fetchMock } = heldQueue();
    await screen.findByText('Case 1');
    state.holding = true;

    await approveCaseOne();
    await waitFor(() => expect(held.length).toBe(1));
    const readsBefore = listReads(fetchMock).length;
    expect(screen.getByRole('button', { name: 'Show older' }).getAttribute('aria-disabled')).toBe('true');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });
    expect(listReads(fetchMock)).toHaveLength(readsBefore);

    await act(async () => { held[0](); });
    await waitFor(() => expect(caseOneRow()?.textContent).toMatch(/Status: \S*Approved/));
    expect(screen.getByTestId('queue-shown').textContent).toContain('Showing 25 of 30 cases');
  });

  it.each([
    ['the re-read lands first', [0, 1]],
    ['the older page lands first', [1, 0]],
  ])('an Approve made while Show older is out: its page is dropped and the row is not put back as pending (%s)', async (_label, order) => {
    const { state, held } = heldQueue();
    await screen.findByText('Case 1');
    state.holding = true;

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });
    await waitFor(() => expect(held.length).toBe(1));
    await approveCaseOne();
    await waitFor(() => expect(held.length).toBe(2));
    // held[0] is the older page, held[1] the re-read after the Approve.
    const releases = [held[1], held[0]];
    await act(async () => { releases[order[0]](); });
    await act(async () => { releases[order[1]](); });

    await waitFor(() => expect(caseOneRow()?.textContent).toMatch(/Status: \S*Approved/));
    expect(screen.getByTestId('queue-shown').textContent).toContain('Showing 25 of 30 cases');
    expect(screen.queryByText('Case 30')).toBeNull();
  });

  it('a new filter says it is being read until its read lands, and Show older waits for it', async () => {
    const { state, held, fetchMock } = heldQueue();
    await screen.findByText('Case 1');
    state.holding = true;

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Filter Status'), { target: { value: 'Approved' } });
    });
    await waitFor(() => expect(held.length).toBe(1));
    expect(screen.getByTestId('queue-shown').textContent).toBe('Reading the approved cases…');
    expect(screen.queryByText('No cases with this status.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    const readsBefore = listReads(fetchMock).length;

    await act(async () => { held[0](); });
    await waitFor(() => expect(screen.getByTestId('queue-shown').textContent).toContain('Showing 10 of 10 approved cases'));
    expect(listReads(fetchMock)).toHaveLength(readsBefore);
  });

  it('the A and R keys are refused while a new filter is being read, so a hidden case is not acted on', async () => {
    const { state, held, fetchMock } = heldQueue();
    await screen.findByText('Case 1');
    fireEvent.click(screen.getAllByRole('button', { name: 'VIEW' })[0]);
    state.holding = true;

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Filter Status'), { target: { value: 'Approved' } });
    });
    await waitFor(() => expect(held.length).toBe(1));
    fireEvent.keyDown(window, { key: 'a' });
    fireEvent.keyDown(window, { key: 'r' });

    await waitFor(() => expect((pageText().match(/the list for this filter is still being read\. Nothing was sent\./g) ?? []).length).toBe(2));
    expect(callsTo(fetchMock, '/intake/review-action')).toHaveLength(0);
  });

  it('the re-read ends when a read adds no row, past 200 shown and with a case moving up between reads', async () => {
    const count = 225;
    const first = Array.from({ length: count }, (_, index) => ({ ...queueEntry, intake_case_id: `big-${index + 1}`, summary: `Big ${index + 1}` }));
    // The last case moves to the top between the re-read's reads.
    const moved = [first[count - 1], ...first.slice(0, count - 1)];
    let reads = 0;
    let movedFrom = Infinity;
    const fetchMock = renderConsoleWith({
      '/shadow/review-projection': async () => {
        reads += 1;
        return jsonResponse({ ok: true, queue: reads > movedFrom ? moved : first });
      },
      '/intake/review-action': async () => jsonResponse({ ok: true }),
    });
    await screen.findByText('Big 1');
    for (let press = 0; press < 8; press += 1) {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
      });
      await waitFor(() => expect(screen.getByTestId('queue-shown').textContent).toContain(`Showing ${Math.min(count, 25 * (press + 2))} of ${count}`));
    }

    movedFrom = reads + 1;
    fireEvent.click(screen.getAllByRole('button', { name: 'VIEW' })[0]);
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'APPROVE' })[0]);
    });

    await waitFor(() => expect(screen.getByTestId('queue-shown').textContent).toContain(`Showing 224 of ${count}`));
    const after = listReads(fetchMock).slice(-3);
    expect(after).toEqual([{ limit: 200, offset: 0 }, { limit: 25, offset: 200 }, { limit: 1, offset: 224 }]);
  }, 30_000);

  it('sends the filter to the server, so it filters before the cut', async () => {
    const fetchMock = renderConsoleWith({ '/shadow/review-projection': async () => jsonResponse({ ok: true, queue: many }) });
    await screen.findByText('Case 1');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Filter Status'), { target: { value: 'Approved' } });
    });

    expect(await screen.findByText('Case 21')).toBeTruthy();
    expect(projectionBodies(fetchMock)).toContainEqual({ limit: 25, offset: 0, status: 'approved' });
    expect(screen.getByTestId('queue-shown').textContent).toContain('Showing 10 of 10 approved cases');
  });

  it('the header says — for Pending and Approved until their own read has settled', async () => {
    let releaseCounts: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { releaseCounts = resolve; });
    renderConsoleWith({
      '/shadow/review-projection': async () => jsonResponse({ ok: true, queue: many }),
      '#status-count': async () => { await gate; return jsonResponse({}); },
    });
    await screen.findByText('Case 1');

    expect(pageText()).toContain('Pending: —');
    expect(pageText()).not.toContain('Pending: unavailable');
    await act(async () => { releaseCounts?.(); });
    await waitFor(() => expect(pageText()).toContain('Pending: 20'));
  });

  it('counts Pending and Approved from the server, not from the rows on screen', async () => {
    renderConsoleWith({ '/shadow/review-projection': async () => jsonResponse({ ok: true, queue: many }) });
    await screen.findByText('Case 1');

    await waitFor(() => expect(pageText()).toContain('Pending: 20'));
    expect(pageText()).toContain('Approved: 10');
  });

  it('says Oldest First sorts only the cases shown while older ones are not loaded', async () => {
    renderConsoleWith({ '/shadow/review-projection': async () => jsonResponse({ ok: true, queue: many }) });
    await screen.findByText('Case 1');

    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'oldest' } });

    expect(screen.getByTestId('queue-shown').textContent).toContain('Sorted among the 25 shown; 5 older are not loaded.');
  });
});

describe('OFFICE-1 item 5: Approve and Reject carry the case status the screen showed', () => {
  it('sends the case\'s own status, not the one its latest event suggests', async () => {
    // Rejected, then a later event (a document review): the projection's
    // event-derived status reads pending, the case's own status is rejected.
    // An Approve from this screen is the deliberate undo of that Reject.
    const fetchMock = await openConsole([{ ...queueEntry, status: 'pending_review', case_status: 'rejected' }], {
      '/intake/review-action': async () => jsonResponse({ ok: true, status: 'approved' }),
    });
    viewFirst();
    await screen.findByTestId('record-status');
    expect(pageText()).toContain('Rejected');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'APPROVE' }));
    });

    await waitFor(() => expect(reviewBodies(fetchMock)).toHaveLength(1));
    expect(reviewBodies(fetchMock)[0]).toEqual(expect.objectContaining({ action: 'approve', expected_status: 'rejected' }));
  });

  it('a 409 shows the server words, reads the queue again, and keeps the words when the row leaves the filter', async () => {
    let decided = false;
    const fetchMock = renderConsoleWith({
      '/shadow/review-projection': async () => jsonResponse({
        ok: true,
        queue: [{ ...queueEntry, status: decided ? 'promoted' : 'pending_review', case_status: decided ? 'promoted' : 'pending_review' }],
      }),
      '/intake/review-action': async () => {
        decided = true;
        return jsonResponse({ error: 'This case changed since your screen read it: it is now promoted. Nothing was saved.', code: 'INTAKE_CASE_CHANGED' }, false, 409);
      },
    });
    await screen.findByText(/Board packet intake/);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Filter Status'), { target: { value: 'Pending' } });
    });
    await screen.findByText(/Board packet intake/);
    const readsBefore = callsTo(fetchMock, '/shadow/review-projection').length;

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'REJECT' }));
    });

    const notice = await screen.findByTestId('row-notice');
    expect(notice.textContent).toBe('Board packet intake: Reject refused: This case changed since your screen read it: it is now promoted. Nothing was saved.');
    expect(callsTo(fetchMock, '/shadow/review-projection').length).toBeGreaterThan(readsBefore);
    expect(screen.getByText('No cases with this status.')).toBeTruthy();
  });
});
