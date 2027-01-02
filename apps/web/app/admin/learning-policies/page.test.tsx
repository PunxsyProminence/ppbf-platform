/**
 * @jest-environment jsdom
 */

import type { ReactNode } from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import {
  APPROVED_CITATIONS_V1,
  APPROVED_OBSERVER_CALIBRATION_V1,
  APPROVED_PATTERN_FORMATION_V1,
} from '@/src/server/pilot/learningPolicyApprovedV1';
import {
  APPROVED_GAP_OUTCOME_VERDICT_V2,
  APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
} from '@/src/server/pilot/gapOutcomeVerdictApprovedV2';

import { APPROVED_LESSON_POLICY_V2, APPROVED_LESSON_POLICY_V2_CITATIONS } from '@/src/server/pilot/lessonPolicyApprovedV2';

import LearningBarsPage from './page';

/**
 * THE LEARNING BARS (PATTERN-1c, PunxsyProminence/ppbf-platform#2082).
 *
 * Staff read the approved bars, their sources and what is in force. Only the
 * gym's organization admin signed in with Microsoft is offered "Put in force"
 * (OD-2026-10-18-003), and it sends the approved bar exactly as approved. A
 * failed read never reads as "not in force".
 */

let session = { loading: false, role: 'organization_admin', authProvider: 'microsoft' } as Record<string, unknown>;

jest.mock('@/components/usePilotSession', () => ({
  usePilotSession: () => session,
}));

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));

jest.mock('@/components/BackHome', () => ({
  __esModule: true,
  default: () => null,
}));

// The v1 kinds whose bar is v1. The lesson bar is the v2 set (OD-2026-12-27-006), below.
const KINDS = ['pattern_formation', 'observer_calibration'] as const;
const TITLES: Record<(typeof KINDS)[number], string> = {
  pattern_formation: 'Pattern labels',
  observer_calibration: 'Coach calibration',
};

function respond(body: unknown, ok = true) {
  return Promise.resolve({ ok, status: ok ? 200 : 403, json: () => Promise.resolve(body) } as Response);
}

let fetchMock: jest.Mock;
function withPolicies(policies: unknown[]) {
  fetchMock = jest.fn((url: string, init?: RequestInit) => (init?.method === 'POST'
    ? respond({ ok: true, policy: {} })
    : respond({ ok: true, policies })));
  global.fetch = fetchMock as unknown as typeof fetch;
}

const section = (kind: (typeof KINDS)[number]) => screen.getByRole('region', { name: TITLES[kind] });

beforeEach(() => {
  session = { loading: false, role: 'organization_admin', authProvider: 'microsoft' };
  withPolicies([]);
});

describe('reading the bars', () => {
  test('each approved v1 bar on offer is shown with its cited sources, and nothing in force says so', async () => {
    render(<LearningBarsPage />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Learning Bars' })).toBeInTheDocument();
    for (const kind of KINDS) {
      const region = await waitFor(() => section(kind));
      expect(within(region).getByText('Not in force')).toBeInTheDocument();
      for (const citation of APPROVED_CITATIONS_V1[kind]) {
        expect(within(region).getByText(citation.source)).toBeInTheDocument();
      }
    }
    expect(within(section('pattern_formation')).getByText(/Pattern: 5\+ sessions/)).toBeInTheDocument();
    expect(within(section('observer_calibration')).getByText(/30\+ paired judgments/)).toBeInTheDocument();
  });

  test('a bar in force shows its version, and offers no second "Put in force"', async () => {
    withPolicies([{
      policy_id: 'p-2', policy_kind: 'pattern_formation', version: 2, status: 'active',
      ratified_at: '2026-11-20T15:00:00.000Z', parameters: APPROVED_PATTERN_FORMATION_V1, citations: [],
    }]);
    render(<LearningBarsPage />);
    const region = await waitFor(() => section('pattern_formation'));
    await waitFor(() => expect(within(region).getByText(/In force: version 2/)).toBeInTheDocument());
    expect(within(region).queryByRole('button', { name: /Put in force/ })).toBeNull();
    expect(within(section('observer_calibration')).getByRole('button', { name: /Put in force/ })).toBeInTheDocument();
  });

  test('a failed read says the bars could not be read, and never "Not in force"', async () => {
    fetchMock = jest.fn(() => respond({ ok: false, error: 'Forbidden: role not allowed' }, false));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<LearningBarsPage />);
    expect(await screen.findByText(/could not be read/)).toBeInTheDocument();
    expect(screen.getByText(/Forbidden: role not allowed/)).toBeInTheDocument();
    expect(screen.queryByText('Not in force')).toBeNull();
    expect(screen.queryByRole('button', { name: /Put in force/ })).toBeNull();
  });
});

describe('who may put a bar in force (OD-2026-10-18-003)', () => {
  test.each([
    ['a coach', { role: 'coach', authProvider: 'microsoft' }],
    ['an organization admin on a PIN sign-in', { role: 'organization_admin', authProvider: 'ppbf_local' }],
    ['the legacy admin role', { role: 'admin', authProvider: 'microsoft' }],
  ])('%s reads the bars and is offered no button, only who can', async (_label, who) => {
    session = { loading: false, ...who };
    render(<LearningBarsPage />);
    await waitFor(() => expect(within(section('pattern_formation')).getByText('Not in force')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Put in force/ })).toBeNull();
    expect(screen.getByText(/Only the gym's organization admin, signed in with Microsoft/)).toBeInTheDocument();
  });

  test('the organization admin on Microsoft confirms, and the approved bar is sent exactly as approved', async () => {
    render(<LearningBarsPage />);
    const region = await waitFor(() => section('observer_calibration'));
    fireEvent.click(await within(region).findByRole('button', { name: 'Put in force' }));
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
    fireEvent.click(within(region).getByRole('button', { name: 'Yes, put Coach calibration in force' }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1));
    const [url, init] = fetchMock.mock.calls.find(([, call]) => call?.method === 'POST')!;
    expect(String(url)).toMatch(/\/api\/pilot\/admin\/learning-policies$/);
    expect(JSON.parse(String(init.body))).toEqual({
      kind: 'observer_calibration',
      parameters: APPROVED_OBSERVER_CALIBRATION_V1,
      citations: APPROVED_CITATIONS_V1.observer_calibration,
    });
    // The list is read again after the save.
    await waitFor(() => expect(fetchMock.mock.calls.filter(([, call]) => call?.method !== 'POST')).toHaveLength(2));
  });

  test('cancel sends nothing', async () => {
    render(<LearningBarsPage />);
    const region = await waitFor(() => section('pattern_formation'));
    fireEvent.click(await within(region).findByRole('button', { name: 'Put in force' }));
    fireEvent.click(within(region).getByRole('button', { name: 'Cancel' }));
    expect(within(region).getByRole('button', { name: 'Put in force' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });

  test('a refused save shows the server\'s reason', async () => {
    fetchMock = jest.fn((url: string, init?: RequestInit) => (init?.method === 'POST'
      ? respond({ ok: false, error: 'Only an admin of this gym can ratify a bar.' }, false)
      : respond({ ok: true, policies: [] })));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<LearningBarsPage />);
    const region = await waitFor(() => section('pattern_formation'));
    fireEvent.click(await within(region).findByRole('button', { name: 'Put in force' }));
    fireEvent.click(within(region).getByRole('button', { name: 'Yes, put Pattern labels in force' }));
    expect(await within(region).findByText(/Only an admin of this gym can ratify a bar/)).toBeInTheDocument();
  });
});

describe('review fixes on #2102', () => {
  test('the summary carries the observer rules and reads minimums as minimums', async () => {
    render(<LearningBarsPage />);
    const pattern = await waitFor(() => section('pattern_formation'));
    expect(within(pattern).getByText(/Pattern: 5\+ sessions, 80%\+ of at least 8 chances.*2\+ coaches, or 20%\+ of sessions double-coded and agreeing/))
      .toBeInTheDocument();
    expect(within(pattern).getByText(/Established: .*2\+ coaches, each 3\+ sessions, agreeing;/)).toBeInTheDocument();
    expect(within(section('observer_calibration')).getByText(/below the bar, its notes stop counting/i)).toBeInTheDocument();
  });

  test('every number the admin puts in force is listed, taken from the bar itself', async () => {
    render(<LearningBarsPage />);
    const calibration = await waitFor(() => section('observer_calibration'));
    expect(within(calibration).getByText('minimumPairedJudgments: 30')).toBeInTheDocument();
    expect(within(calibration).getByText('belowBar: stop_counting')).toBeInTheDocument();
    expect(within(section('pattern_formation')).getByText('tiers.established.lapseAfterMisses: 2')).toBeInTheDocument();
    expect(within(section('pattern_formation')).getByText('tiers.pattern.observers.orDoubleCodedShare: 0.2')).toBeInTheDocument();
  });

  test('a save in flight says so and locks every button; once saved, the bar reads in force at once', async () => {
    let finishSave: (value: Response) => void = () => {};
    fetchMock = jest.fn((url: string, init?: RequestInit) => (init?.method === 'POST'
      ? new Promise<Response>((resolve) => { finishSave = resolve; })
      : (fetchMock.mock.calls.length > 2 ? new Promise<Response>(() => {}) : respond({ ok: true, policies: [] }))));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<LearningBarsPage />);
    const region = await waitFor(() => section('pattern_formation'));
    fireEvent.click(await within(region).findByRole('button', { name: 'Put in force' }));
    fireEvent.click(within(region).getByRole('button', { name: 'Yes, put Pattern labels in force' }));
    expect(await within(region).findByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(within(section('observer_calibration')).getByRole('button', { name: 'Put in force' })).toBeDisabled();
    finishSave({ ok: true, status: 201, json: () => Promise.resolve({ ok: true, policy: {
      policy_kind: 'pattern_formation', version: 1, status: 'active', ratified_at: '2026-11-22T16:00:00.000Z',
    } }) } as Response);
    // The reload never answers here: the saved version shows anyway, and no second "Put in force".
    expect(await within(region).findByText(/In force: version 1/)).toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: /Put in force/ })).toBeNull();
  });

  test('a reply that is not JSON reads as "could not be read", not as a parser error', async () => {
    fetchMock = jest.fn(() => Promise.resolve({ ok: false, status: 502, json: () => Promise.reject(new SyntaxError('Unexpected token <')) } as Response));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<LearningBarsPage />);
    expect(await screen.findByText(/could not be read/)).toBeInTheDocument();
    expect(screen.queryByText(/Unexpected token/)).toBeNull();
  });

  test('while the first read is on its way, the page says so', () => {
    fetchMock = jest.fn(() => new Promise<Response>(() => {}));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<LearningBarsPage />);
    expect(screen.getByText('Reading the bars…')).toBeInTheDocument();
    expect(screen.queryByText('Not in force')).toBeNull();
  });
});

// SHADOW U5 step 4: the gap-outcome verdict bar (OD-2026-12-23-001), put in
// force here by the organization admin (D5 of OD-2026-12-20-004).
describe('the gap-outcome verdict bar', () => {
  const gapSection = () => screen.getByRole('region', { name: 'Gap readings before and after' });

  test('it is shown with its numbers, its scope and every cited source, and is off until put in force', async () => {
    render(<LearningBarsPage />);
    const region = await waitFor(() => gapSection());
    expect(await within(region).findByText('Not in force')).toBeInTheDocument();
    expect(within(region).getByText(
      /Only "Load up, wellness down" gaps raised on energy: the last 5 energy check-ins \(1 to 5\) before the start day, leaving out the days that raised the gap, and the first 5 after\./,
    )).toBeInTheDocument();
    expect(within(region).getByText(/Check 1: 96%\+ of before\/after pairs .*\(ties count half\).*at 0\.05.*\(\|tau\| above 0\.9\)/)).toBeInTheDocument();
    expect(within(region).getByText(/Check 2: the conservative dual criterion \(a 0\.25 SD margin, alpha 0\.05.*first 3 after readings\).*\(above 0\.85\)/))
      .toBeInTheDocument();
    expect(within(region).getByText('Approved by two AI reviewers, not by the owner (OD-2026-12-23-001).')).toBeInTheDocument();
    expect(within(region).queryByText(/Nothing in the app reads this bar/)).toBeNull();
    expect(within(region).getByText('mannWhitneyNap.minimumNonoverlap: 0.96')).toBeInTheDocument();
    expect(within(region).getByText('scope.rule: load_up_wellness_down')).toBeInTheDocument();
    for (const citation of APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS) {
      expect(within(region).getByText(citation.source)).toBeInTheDocument();
    }
    // The words the U5 copy never uses (SHADOW_U5_DID_IT_WORK_DESIGN.md 4.5), outside the cited sources.
    const words = within(region).getAllByRole('listitem')
      .filter((item) => !APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS.some((c) => item.textContent?.includes(c.source)))
      .map((item) => item.textContent ?? '').join(' ');
    // As whole words: "approved" is not "proved".
    for (const word of ['worked', "didn't work", 'failed', 'regressed', 'declined', 'no effect', 'ineffective', 'proved', 'caused']) {
      expect(words.toLowerCase()).not.toMatch(new RegExp(`\\b${word}\\b`));
    }
  });

  test('the organization admin on Microsoft confirms, and the approved v2 bar and sources are sent exactly as approved', async () => {
    render(<LearningBarsPage />);
    const region = await waitFor(() => gapSection());
    fireEvent.click(await within(region).findByRole('button', { name: 'Put in force' }));
    fireEvent.click(within(region).getByRole('button', { name: 'Yes, put Gap readings before and after in force' }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1));
    const [, init] = fetchMock.mock.calls.find(([, call]) => call?.method === 'POST')!;
    expect(JSON.parse(String(init.body))).toEqual({
      kind: 'gap_outcome_verdict',
      parameters: APPROVED_GAP_OUTCOME_VERDICT_V2,
      citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
    });
  });

  test('in force, it shows its version and offers no second "Put in force"', async () => {
    withPolicies([{
      policy_id: 'p-gap', policy_kind: 'gap_outcome_verdict', version: 1, status: 'active',
      ratified_at: '2026-12-24T15:00:00.000Z', parameters: APPROVED_GAP_OUTCOME_VERDICT_V2, citations: [],
    }]);
    render(<LearningBarsPage />);
    const region = await waitFor(() => gapSection());
    await waitFor(() => expect(within(region).getByText(/In force: version 1/)).toBeInTheDocument());
    expect(within(region).queryByRole('button', { name: /Put in force/ })).toBeNull();
    expect(within(section('pattern_formation')).getByText('Not in force')).toBeInTheDocument();
  });
});

// The lesson bar is the approved v2 set (OD-2026-12-27-006), put in force like the others since the nightly job judges by it
// (#3005 comment 8308819050).
describe('the lesson bar', () => {
  const lessonSection = () => screen.getByRole('region', { name: 'Lesson results' });
  const stored = (parameters: unknown) => withPolicies([{
    policy_id: 'p-lesson', policy_kind: 'athlete_lesson', version: 1, status: 'active',
    ratified_at: '2026-12-28T15:00:00.000Z', parameters, citations: [],
  }]);
  const NOTE = 'No screen shows an answer from this bar yet.';
  const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');

  test('it is shown with its numbers, who approved which, every cited source, and that no screen shows an answer from it yet', async () => {
    render(<LearningBarsPage />);
    const region = await waitFor(() => lessonSection());
    expect(await within(region).findByText('Not in force')).toBeInTheDocument();
    expect(within(region).getByText(NOTE)).toBeInTheDocument();
    expect(within(region).getByText(/Compares 5\+ sessions before a lesson with 5\+ after/)).toBeInTheDocument();
    expect(within(region).getByText(/Check 1: 96%\+ .*at 0\.05.*\(\|tau\| above 0\.2\)/)).toBeInTheDocument();
    expect(within(region).getByText(/It misses most lessons that worked/)).toBeInTheDocument();
    expect(within(region).getByText(/Two AI reviewers, not the owner, approved the six/)).toBeInTheDocument();
    expect(within(region).getByText('engineFields.minimumNonoverlap: 0.96')).toBeInTheDocument();
    expect(within(region).getByText('bar.effectRule.shiftSd: 0.25')).toBeInTheDocument();
    for (const citation of APPROVED_LESSON_POLICY_V2_CITATIONS) {
      expect(within(region).getByText(citation.source)).toBeInTheDocument();
    }
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    expect(screen.getAllByRole('region').map((item) => item.getAttribute('aria-labelledby'))).toEqual([
      'bar-pattern_formation', 'bar-observer_calibration', 'bar-athlete_lesson', 'bar-gap_outcome_verdict',
    ]);
  });

  test('the organization admin on Microsoft confirms, and the approved v2 set and its sources are sent exactly as approved', async () => {
    render(<LearningBarsPage />);
    const region = await waitFor(() => lessonSection());
    fireEvent.click(await within(region).findByRole('button', { name: 'Put in force' }));
    expect(posts()).toHaveLength(0);
    fireEvent.click(within(region).getByRole('button', { name: 'Yes, put Lesson results in force' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(String(posts()[0][1].body))).toEqual({
      kind: 'athlete_lesson', parameters: APPROVED_LESSON_POLICY_V2, citations: APPROVED_LESSON_POLICY_V2_CITATIONS,
    });
  });

  test('cancel sends nothing, and a refused save shows the server\'s reason and leaves it not in force', async () => {
    fetchMock = jest.fn((url: string, init?: RequestInit) => (init?.method === 'POST'
      ? respond({ ok: false, error: 'Only an admin of this gym can ratify a bar.' }, false)
      : respond({ ok: true, policies: [] })));
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<LearningBarsPage />);
    const region = await waitFor(() => lessonSection());
    fireEvent.click(await within(region).findByRole('button', { name: 'Put in force' }));
    fireEvent.click(within(region).getByRole('button', { name: 'Cancel' }));
    expect(posts()).toHaveLength(0);
    fireEvent.click(within(region).getByRole('button', { name: 'Put in force' }));
    fireEvent.click(within(region).getByRole('button', { name: 'Yes, put Lesson results in force' }));
    expect(await within(region).findByText(/Only an admin of this gym can ratify a bar/)).toBeInTheDocument();
    expect(within(region).getByText('Not in force')).toBeInTheDocument();
  });

  test('in force, it shows its version, offers no second button, and still says no screen shows an answer from it', async () => {
    // Keys in another order, as the database returns them.
    stored({ engineFields: Object.fromEntries(Object.entries(APPROVED_LESSON_POLICY_V2.engineFields).reverse()), bar: APPROVED_LESSON_POLICY_V2.bar });
    render(<LearningBarsPage />);
    const region = await waitFor(() => lessonSection());
    expect(await within(region).findByText(/^In force: version 1, since /)).toBeInTheDocument();
    expect(within(region).getByText(NOTE)).toBeInTheDocument();
    expect(within(region).queryByRole('button')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Put in force' })).toHaveLength(3);
  });

  test.each([['a v1 lesson bar', APPROVED_LESSON_POLICY_V2.bar], ['no parameters', null],
    ['other engine numbers', { ...APPROVED_LESSON_POLICY_V2, engineFields: { ...APPROVED_LESSON_POLICY_V2.engineFields, minimumNonoverlap: 0.9 } }]])(
    'a stored row with %s does not read as this bar in force, and this one is offered',
    async (_label, parameters) => {
      stored(parameters);
      render(<LearningBarsPage />);
      const region = await waitFor(() => lessonSection());
      expect(await within(region).findByText('Not in force')).toBeInTheDocument();
      expect(within(region).queryByText(/In force: version/)).toBeNull();
      expect(within(region).getByRole('button', { name: 'Put in force' })).toBeInTheDocument();
    },
  );
});
