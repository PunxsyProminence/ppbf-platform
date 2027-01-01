/**
 * @jest-environment jsdom
 */

/*
 * The coach screen for jump tests and skill ratings. What is pinned here:
 * the page shows ONE athlete's own history, adds nothing up (no total, no
 * average, no rank), sends only the families the coach actually rated, and
 * says so when a save fails instead of pretending it worked.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';

import { ASSESSMENTS_PAGE, PASSBOOK_PAGE } from '@/components/athleteRecordPages';
import { handOffArrivalAthlete, takeArrivalAthlete } from '@/components/decisionLoopArrival';
import { wearTheOldLook } from '@/src/testing/openDrawers';
import CoachAssessmentsPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

// The mobility panel fetches on its own and has its own suite (MobilityTestsPanel.test.tsx).
// Here it only records each mount, so the page's athlete key is pinned.
const mockMobilityMounts: string[] = [];
jest.mock('@/components/MobilityTestsPanel', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: function MockMobilityPanel({ athleteId, athleteName, onSaved }: { athleteId: string; athleteName: string; onSaved?: () => void }) {
      useEffect(() => { mockMobilityMounts.push(`${athleteId}|${athleteName}`); }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return <div data-testid="mobility-panel" data-athlete={athleteId}><button type="button" onClick={onSaved}>mobility saved</button></div>;
    },
  };
});

// The timed-test panel (ATHL-1b) is the same: its own suite (AthleticismTestsPanel.test.tsx), mounts recorded here.
const mockTimedMounts: string[] = [];
jest.mock('@/components/AthleticismTestsPanel', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: function MockTimedPanel({ athleteId, athleteName, onSaved }: { athleteId: string; athleteName: string; onSaved?: () => void }) {
      useEffect(() => { mockTimedMounts.push(`${athleteId}|${athleteName}`); }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return <div data-testid="timed-panel" data-athlete={athleteId}><button type="button" onClick={onSaved}>timed saved</button></div>;
    },
  };
});

// The between-two-tests panel (ADAPT-1b) is the same: its own suite (RetestTrainingPanel.test.tsx), mounts recorded here.
const mockRetestMounts: string[] = [];
jest.mock('@/components/RetestTrainingPanel', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: function MockRetestPanel({ athleteId, athleteName, revision }: { athleteId: string; athleteName: string; revision?: number }) {
      useEffect(() => { mockRetestMounts.push(`${athleteId}|${athleteName}`); }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return <div data-testid="retest-panel" data-athlete={athleteId} data-revision={revision} />;
    },
  };
});

const PAYLOAD = {
  ok: true,
  jump_protocols: [
    { protocol_id: 'ppbf-jump-cmj-height', name: 'Countermovement jump height', summary: 'Jump up.', equipment: 'Jump app' },
    { protocol_id: 'ppbf-jump-broad-distance', name: 'Standing broad jump distance', summary: 'Jump forward.', equipment: 'Tape' },
  ],
  skill_families: [
    { skill_family_id: 'SKILL-01', name: 'Stance / Guard / Reset' },
    { skill_family_id: 'SKILL-02', name: 'Jab System' },
  ],
  rating_levels: [
    { level: 1, label: 'Learning', description: 'a' },
    { level: 2, label: 'Developing', description: 'b' },
    { level: 3, label: 'Solid', description: 'c' },
    { level: 4, label: 'Applies', description: 'd' },
    { level: 5, label: 'Sharp', description: 'e' },
  ],
  history: [
    { assessment_id: 'h1', protocol_id: 'ppbf-jump-cmj-height', kind: 'jump', administered_on: '2026-10-01', value: 41.5, skill_family_id: null, note: '' },
    { assessment_id: 'h2', protocol_id: 'ppbf-skill-rating-skill-01', kind: 'skill_rating', administered_on: '2026-10-02', value: 3, skill_family_id: 'SKILL-01', note: '' },
    { assessment_id: 'h3', protocol_id: 'ppbf-skill-rating-skill-02', kind: 'skill_rating', administered_on: '2026-10-02', value: 4, skill_family_id: 'SKILL-02', note: '' },
    // From the test day (OD-2026-10-17-026): level and shuttle as the beep track showed them.
    { assessment_id: 'h4', protocol_id: 'ppbf-shuttle-20m', kind: 'shuttle', administered_on: '2026-10-03', value: 6, shuttle: 3, skill_family_id: null, note: '' },
  ],
};

// Shaped like DataCollectionRequestRow (src/server/pilot/assessmentProtocols.ts),
// trimmed to the fields the page reads, in the server's order.
const QUEUE = [
  { request_id: 'r1', athlete_id: 'ath-1', request_kind: 'physical_test', prompt_text: 'Retest broad jump', capture_hint: 'Tape at the line', due_on: '2026-10-20', priority: 'high' },
  { request_id: 'r2', athlete_id: 'ath-1', request_kind: 'video', prompt_text: 'Film the jab', capture_hint: '', due_on: '2026-10-01', priority: 'high' },
  { request_id: 'r3', athlete_id: 'ath-1', request_kind: 'skill_rubric', prompt_text: 'Rate guard again', capture_hint: '', due_on: null, priority: 'normal' },
  { request_id: 'r4', athlete_id: 'ath-1', request_kind: 'physical_test', prompt_text: 'Retest CMJ', capture_hint: '', due_on: '2026-10-05', priority: 'low' },
];
let queueResponse: { status: number; body: unknown } = { status: 200, body: { requests: QUEUE } };
let holdQueueAna: Promise<void> | null = null;

let postResponse: { status: number; body: unknown } = { status: 201, body: { ok: true } };
let fetchMock: jest.Mock;
let holdAna: Promise<void> | null = null;
let benHistory: unknown[] = [];
let holdPost: Promise<void> | null = null;

beforeEach(() => {
  window.localStorage.clear();
  holdAna = null;
  benHistory = [];
  holdPost = null;
  postResponse = { status: 201, body: { ok: true } };
  queueResponse = { status: 200, body: { requests: QUEUE } };
  holdQueueAna = null;
  fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const respond = (status: number, body: unknown) =>
      ({ ok: status < 400, status, json: async () => body }) as Response;
    if (url.endsWith('/api/pilot/coach/athletes')) {
      return respond(200, { items: [
        { athlete_id: 'ath-1', full_name: 'Ana Boxer' },
        { athlete_id: 'ath-2', full_name: 'Ben Boxer' },
      ] });
    }
    if (url.endsWith('/api/pilot/data-collection-requests') && init?.method === 'PATCH') return respond(200, { ok: true });
    if (url.includes('/api/pilot/data-collection-requests?athlete_id=ath-1')) {
      if (holdQueueAna) await holdQueueAna;
      return respond(queueResponse.status, queueResponse.body);
    }
    if (url.includes('/api/pilot/data-collection-requests?athlete_id=ath-2')) {
      return respond(200, { requests: [] });
    }
    if (url.includes('/api/pilot/coach/assessments') && init?.method === 'POST') {
      if (holdPost) await holdPost;
      return respond(postResponse.status, postResponse.body);
    }
    if (url.includes('/api/pilot/coach/assessments?athlete_id=ath-1')) {
      if (holdAna) await holdAna;
      return respond(200, PAYLOAD);
    }
    if (url.includes('/api/pilot/coach/assessments?athlete_id=ath-2')) {
      return respond(200, { ...PAYLOAD, history: benHistory, history_truncated: benHistory.length > 0 });
    }
    return respond(404, {});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

async function chooseAthlete() {
  render(<CoachAssessmentsPage />);
  await act(async () => {});
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
  });
}

// Lane AS-11 (app scrub CF-15; Q2 = A): Passbook's line opens this page on
// the athlete, taken from page memory and chosen only when the access
// contract's roster lists them. No athlete id is read from the address.
describe('arriving from a link (lane AS-11)', () => {
  const athleteReads = () => fetchMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => /\/api\/pilot\/(coach\/assessments|data-collection-requests)\?athlete_id=/.test(url));
  const picked = () => (screen.getByLabelText('Which athlete') as HTMLSelectElement).value;

  async function arrive(strict = false) {
    render(strict ? <StrictMode><CoachAssessmentsPage /></StrictMode> : <CoachAssessmentsPage />);
    await act(async () => {});
    await act(async () => {});
  }

  afterEach(() => {
    takeArrivalAthlete(ASSESSMENTS_PAGE);
    takeArrivalAthlete(PASSBOOK_PAGE);
    window.history.replaceState(null, '', '/');
  });

  test('a hand-off opens the rostered athlete it names: their history and their retest queue', async () => {
    handOffArrivalAthlete('ath-1', ASSESSMENTS_PAGE);
    await arrive();
    expect(picked()).toBe('ath-1');
    expect(athleteReads().every((url) => url.endsWith('athlete_id=ath-1'))).toBe(true);
    expect(athleteReads().some((url) => url.includes('/coach/assessments?'))).toBe(true);
    expect(athleteReads().some((url) => url.includes('/data-collection-requests?'))).toBe(true);
    expect(screen.getByText('Retest broad jump')).toBeTruthy();
  });

  test('a hand-off for an athlete the roster does not list chooses nobody and reads nothing', async () => {
    handOffArrivalAthlete('ath-9', ASSESSMENTS_PAGE);
    await arrive();
    expect(picked()).toBe('');
    expect(athleteReads()).toEqual([]);
  });

  test('a hand-off with a roster that fails to load chooses nobody and reads nothing', async () => {
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/api/pilot/coach/athletes')
        ? ({ ok: false, status: 500, json: async () => ({}) }) as Response
        : answer(input, init));
    handOffArrivalAthlete('ath-1', ASSESSMENTS_PAGE);
    await arrive();
    expect(picked()).toBe('');
    expect(athleteReads()).toEqual([]);
  });

  test('a hand-off meant for another page is not taken here', async () => {
    handOffArrivalAthlete('ath-1', PASSBOOK_PAGE);
    await arrive();
    expect(picked()).toBe('');
    expect(athleteReads()).toEqual([]);
  });

  test('an athlete id in the address opens nothing', async () => {
    window.history.replaceState(null, '', '/coach/assessments?athlete_id=ath-1');
    await arrive();
    expect(picked()).toBe('');
    expect(athleteReads()).toEqual([]);
  });

  test('under StrictMode the hand-off opens the athlete, and each of their reads is made once', async () => {
    handOffArrivalAthlete('ath-1', ASSESSMENTS_PAGE);
    await arrive(true);
    expect(picked()).toBe('ath-1');
    expect(athleteReads()).toHaveLength(2);
  });

  test('a hand-off is taken once: the next visit opens with nobody chosen', async () => {
    handOffArrivalAthlete('ath-1', ASSESSMENTS_PAGE);
    await arrive();
    document.body.innerHTML = '';
    fetchMock.mockClear();
    await arrive();
    expect(picked()).toBe('');
    expect(athleteReads()).toEqual([]);
  });
});

test('shows the one athlete\'s dated history with no total, average or rank', async () => {
  await chooseAthlete();
  const history = screen.getByRole('heading', { name: 'History for Ana Boxer' }).closest('section')!;
  const text = history.textContent ?? '';
  expect(text).toContain('41.5 cm');
  expect(text).toContain('3 Solid');
  expect(text).toContain('4 Applies');
  // The shuttle under its own heading, never as a skill rating or a jump.
  expect(within(history).getByRole('heading', { name: '20-m shuttle run' })).toBeTruthy();
  expect(text).toContain('Level 6, shuttle 3');
  expect(text).not.toMatch(/6 cm|6 Solid|6 Applies/);
  expect(text).not.toMatch(/total|average|rank|score|percentile/i);
  // 3 + 4 would be 7; it must not appear as a combined figure.
  expect(text).not.toMatch(/\b7\b/);
});

test('sends only the families the coach rated', async () => {
  // The old page's list to pick a rating from; the new one's boxes are in assessmentsNewLook.test.tsx.
  wearTheOldLook();
  await chooseAthlete();
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Jab System'), { target: { value: '2' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save ratings' }));
  });
  const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
  expect(JSON.parse(post![1].body)).toEqual({
    athlete_id: 'ath-1',
    kind: 'skill_ratings',
    ratings: [{ skill_family_id: 'SKILL-02', level: 2 }],
    note: '',
  });
  expect(screen.getByRole('status').textContent).toBe('1 rating saved.');
});

test('a refused save is shown as not saved', async () => {
  postResponse = { status: 400, body: { error: 'The test date cannot be in the future.' } };
  await chooseAthlete();
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Best of 3 (cm)'), { target: { value: '40' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save jump' }));
  });
  const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
  expect(JSON.parse(post![1].body)).toMatchObject({ kind: 'jump', protocol_id: 'ppbf-jump-cmj-height', value_cm: 40 });
  expect(screen.getByRole('alert').textContent).toBe('The test date cannot be in the future.');
});

test('a draft typed for one athlete is cleared when the coach switches athlete', async () => {
  // The old page's list to pick a rating from; the new one's boxes are in assessmentsNewLook.test.tsx.
  wearTheOldLook();
  await chooseAthlete();
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Best of 3 (cm)'), { target: { value: '62' } });
    fireEvent.change(screen.getByLabelText('Jab System'), { target: { value: '5' } });
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
  });
  expect((screen.getByLabelText('Best of 3 (cm)') as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText('Jab System') as HTMLSelectElement).value).toBe('');
});

// REREAD-1 (20D-F3): a test saved here, by this page or by either sibling panel, makes the
// between-two-tests panel read again (its revision moves); a refused save does not.
test('a rating saved on the page, and a time or a reading saved in a sibling panel, each move the retest panel to a new revision', async () => {
  // The old page's list to pick a rating from; the new one's boxes are in assessmentsNewLook.test.tsx.
  wearTheOldLook();
  await chooseAthlete();
  const revision = () => screen.getByTestId('retest-panel').getAttribute('data-revision');
  expect(revision()).toBe('0');
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Jab System'), { target: { value: '2' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save ratings' }));
  });
  expect(revision()).toBe('1');
  fireEvent.click(screen.getByRole('button', { name: 'timed saved' }));
  expect(revision()).toBe('2');
  fireEvent.click(screen.getByRole('button', { name: 'mobility saved' }));
  expect(revision()).toBe('3');
});

test('the mobility, timed-test and between-two-tests panels start afresh for each athlete the coach picks (keyed by athlete)', async () => {
  mockMobilityMounts.length = 0;
  mockTimedMounts.length = 0;
  mockRetestMounts.length = 0;
  await chooseAthlete();
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
  });
  expect(mockMobilityMounts).toEqual(['ath-1|Ana Boxer', 'ath-2|Ben Boxer']);
  expect(mockTimedMounts).toEqual(['ath-1|Ana Boxer', 'ath-2|Ben Boxer']);
  expect(mockRetestMounts).toEqual(['ath-1|Ana Boxer', 'ath-2|Ben Boxer']);
});

// ATHL-1 fix (Codex P1 on #2531): the two panels are siblings, so they need
// distinct keys. With one shared key, React kept every earlier athlete's timed
// panel on screen beside the newly picked athlete's.
// ADAPT-1b: the between-two-tests panel is a third sibling with its own key.
test('switching athlete leaves exactly one timed, one mobility and one between-two-tests panel, all for the new athlete', async () => {
  const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await chooseAthlete();
    for (const id of ['ath-2', 'ath-1']) {
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: id } });
      });
    }
    expect(screen.getAllByTestId('timed-panel').map((el) => el.getAttribute('data-athlete'))).toEqual(['ath-1']);
    expect(screen.getAllByTestId('mobility-panel').map((el) => el.getAttribute('data-athlete'))).toEqual(['ath-1']);
    expect(screen.getAllByTestId('retest-panel').map((el) => el.getAttribute('data-athlete'))).toEqual(['ath-1']);
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/);
  } finally {
    errors.mockRestore();
  }
});

test('a slow load for the previous athlete never renders under the new one', async () => {
  let release!: () => void;
  holdAna = new Promise<void>((resolve) => { release = resolve; });
  render(<CoachAssessmentsPage />);
  await act(async () => {});
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
  });
  await act(async () => { release(); });
  const history = screen.getByRole('heading', { name: 'History for Ben Boxer' }).closest('section')!;
  expect(history.textContent).toContain('Nothing recorded yet.');
  expect(document.body.textContent).not.toContain('41.5 cm');
});

test('a save that finishes after switching athlete leaves the new athlete untouched', async () => {
  let release!: () => void;
  holdPost = new Promise<void>((resolve) => { release = resolve; });
  await chooseAthlete();
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Best of 3 (cm)'), { target: { value: '40' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save jump' }));
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Best of 3 (cm)'), { target: { value: '55' } });
  });
  await act(async () => { release(); });
  expect((screen.getByLabelText('Best of 3 (cm)') as HTMLInputElement).value).toBe('55');
  expect(screen.queryByRole('status')).toBeNull();
  const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
  expect(JSON.parse(post![1].body).athlete_id).toBe('ath-1');
});

test('a truncated history says so', async () => {
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('assessments?athlete_id=ath-1')) {
      return { ok: true, status: 200, json: async () => ({ ...PAYLOAD, history_truncated: true }) } as Response;
    }
    return original(input, init);
  });
  await chooseAthlete();
  expect(document.body.textContent).toContain('Older entries exist and are not shown here.');
});

function queueSection(name: string) {
  return screen.getByRole('heading', { name: `Open test and rating requests for ${name}` }).closest('section')!;
}

test('the retest queue asks for the chosen athlete only and keeps tests and ratings in the server\'s order', async () => {
  await chooseAthlete();
  const queueCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/pilot/data-collection-requests'));
  expect(queueCalls.map(([url]) => String(url))).toEqual([
    expect.stringMatching(/\/api\/pilot\/data-collection-requests\?athlete_id=ath-1$/),
  ]);
  const items = Array.from(queueSection('Ana Boxer').querySelectorAll('li')).map((li) => li.textContent ?? '');
  expect(items).toHaveLength(3);
  expect(items[0]).toContain('Retest broad jump');
  expect(items[0]).toContain('Due October 20, 2026');
  expect(items[0]).toContain('priority high');
  expect(items[0]).toContain('Tape at the line');
  expect(items[1]).toContain('Rate guard again');
  expect(items[1]).toContain('No due date');
  expect(items[2]).toContain('Retest CMJ');
  // A video request is not a test or a rating; nothing is called overdue.
  expect(queueSection('Ana Boxer').textContent).not.toContain('Film the jab');
  expect(queueSection('Ana Boxer').textContent).not.toMatch(/overdue|late/i);
});

test('no request is fetched before an athlete is chosen', async () => {
  render(<CoachAssessmentsPage />);
  await act(async () => {});
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes('data-collection-requests'))).toBe(false);
  expect(screen.queryByRole('heading', { name: /Open test and rating requests/ })).toBeNull();
});

test('a request about another athlete is never listed under this one', async () => {
  queueResponse = { status: 200, body: { requests: [{ ...QUEUE[0], request_id: 'rx', athlete_id: 'ath-9', prompt_text: 'Someone else' }] } };
  await chooseAthlete();
  expect(queueSection('Ana Boxer').textContent).not.toContain('Someone else');
  expect(queueSection('Ana Boxer').textContent).toContain('No open test or rating requests for this athlete.');
});

test('an empty queue says so', async () => {
  queueResponse = { status: 200, body: { requests: [] } };
  await chooseAthlete();
  expect(queueSection('Ana Boxer').textContent).toContain('No open test or rating requests for this athlete.');
});

test('a queue that fails to load is not shown as empty, and a refusal shows nothing from it', async () => {
  for (const status of [403, 500]) {
    queueResponse = { status, body: { requests: QUEUE } };
    const view = render(<CoachAssessmentsPage />);
    await act(async () => {});
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
    });
    const section = queueSection('Ana Boxer');
    expect(section.textContent).toContain('The open requests could not be loaded.');
    expect(section.textContent).not.toContain('No open test or rating requests');
    expect(section.textContent).not.toContain('Retest broad jump');
    view.unmount();
  }
});

test('a slow queue for the previous athlete never renders under the new one', async () => {
  let release!: () => void;
  holdQueueAna = new Promise<void>((resolve) => { release = resolve; });
  render(<CoachAssessmentsPage />);
  await act(async () => {});
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
  });
  await act(async () => { release(); });
  expect(queueSection('Ben Boxer').textContent).toContain('No open test or rating requests for this athlete.');
  expect(document.body.textContent).not.toContain('Retest broad jump');
});

test('a late failure from an earlier pick never hides the newer queue for the same athlete', async () => {
  let release!: () => void;
  holdQueueAna = new Promise<void>((resolve) => { release = resolve; });
  queueResponse = { status: 500, body: {} };
  render(<CoachAssessmentsPage />);
  await act(async () => {});
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
  });
  holdQueueAna = null;
  queueResponse = { status: 200, body: { requests: QUEUE } };
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
  });
  await act(async () => { release(); });
  expect(queueSection('Ana Boxer').textContent).toContain('Retest broad jump');
  expect(queueSection('Ana Boxer').textContent).not.toContain('could not be loaded');
});

// OD-2026-11-19-004: a protocol with no equipment written never reads "Needs: ."
test('equipment reads "Needs: X.", "No equipment needed." for none, and "Equipment: Not written yet." when blank', async () => {
  const base = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/pilot/coach/assessments?athlete_id=ath-1')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ...PAYLOAD,
          jump_protocols: [
            { protocol_id: 'p-filled', name: 'Filled', summary: 'Jump up.', equipment: 'Jump app' },
            { protocol_id: 'p-none', name: 'None', summary: 'Jump up.', equipment: ' None ' },
            { protocol_id: 'p-blank', name: 'Blank', summary: 'Jump up.', equipment: '  ' },
          ],
        }),
      } as Response;
    }
    return base(input, init);
  });
  await chooseAthlete();
  const field = (name: string) => screen.getByText(name).parentElement!.textContent ?? '';
  expect(field('Filled')).toContain('Jump up. Needs: Jump app.');
  expect(field('None')).toContain('Jump up. No equipment needed.');
  expect(field('None')).not.toContain('Needs:');
  expect(field('Blank')).toContain('Jump up. Equipment: Not written yet.');
  expect(field('Blank')).not.toContain('Needs: .');
});

// SKREG-1: a newer skill rating lower than an earlier one, for the coach to judge.
describe('lower than an earlier rating (SKREG-1)', () => {
  const PAIRS = [
    {
      skill_family_id: 'SKILL-02',
      skill_family_name: 'Jab System',
      compared_with: 'rating_before',
      earlier: { level: 4, label: 'Applies', administered_on: '2026-11-03', rated_by: 'Alex', rated_by_you: false },
      newer: { level: 2, label: 'Developing', administered_on: '2026-12-01', rated_by: 'you', rated_by_you: true },
    },
    {
      skill_family_id: 'SKILL-01',
      skill_family_name: 'Stance / Guard / Reset',
      compared_with: 'same_rater_before',
      earlier: { level: 5, label: 'Sharp', administered_on: '2026-10-01', rated_by: 'a coach', rated_by_you: false },
      newer: { level: 3, label: 'Solid', administered_on: '2026-12-01', rated_by: 'a coach', rated_by_you: false },
    },
  ];

  function serve(extra: Record<string, unknown>, history = PAYLOAD.history) {
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('assessments?athlete_id=ath-1') && init?.method !== 'POST') {
        return { ok: true, status: 200, json: async () => ({ ...PAYLOAD, history, ...extra }) } as Response;
      }
      return original(input, init);
    });
  }

  const block = () => screen.getByTestId('skill-ratings-went-back');

  test('each pair shows the skill, both ratings, both dates and who rated, as information only', async () => {
    serve({ skill_ratings_went_back: PAIRS });
    await chooseAthlete();
    const ratings = screen.getByRole('heading', { name: 'Skill ratings for Ana Boxer' }).closest('section')!;
    expect(ratings.contains(block())).toBe(true);
    expect(within(block()).getAllByRole('listitem')).toHaveLength(2);
    // The pair's own line (SKREG-2b puts the marks under it, in the same item).
    const items = within(block()).getAllByTestId('went-back-pair').map((line) => line.textContent ?? '');
    expect(items).toHaveLength(2);
    expect(items[0]).toMatch(/^Jab System: 4 Applies on .+ \(Alex\), then 2 Developing on .+ \(you\)$/);
    expect(items[1]).toMatch(/^Stance \/ Guard \/ Reset, against the same rater's earlier rating: 5 Sharp on .+ \(a coach\), then 3 Solid on .+ \(a coach\)$/);
    expect(block().textContent).toContain('you judge it. Nothing here changes either rating.');
    // Not an alert, not a verdict, not a count or score.
    expect(within(block()).queryByRole('alert')).toBeNull();
    expect(within(block()).queryByRole('status')).toBeNull();
    expect(block().innerHTML).not.toMatch(/--locked|restricted-ink|danger|--red/);
    expect(block().textContent).not.toMatch(/regress|declin|warning|alert|score|total|average|\b2 skills\b/i);
  });

  test('no pair says so plainly', async () => {
    serve({ skill_ratings_went_back: [] });
    await chooseAthlete();
    expect(block().textContent).toContain(
      "No skill's newest rating is lower than the rating just before it, or than its rater's own previous rating of that skill.",
    );
    expect(within(block()).queryAllByRole('listitem')).toHaveLength(0);
  });

  test('a check the server could not make never reads as "none"', async () => {
    serve({ skill_ratings_went_back_unavailable: true });
    await chooseAthlete();
    expect(block().textContent).toContain('Could not check whether a rating is lower than an earlier one.');
    expect(block().textContent).not.toContain('No skill');
    // The history still stands.
    const history = screen.getByRole('heading', { name: 'History for Ana Boxer' }).closest('section')!;
    expect(history.textContent).toContain('4 Applies');
  });

  test('an athlete with no skill ratings gets no block', async () => {
    serve({ skill_ratings_went_back: [] }, PAYLOAD.history.filter((h) => h.kind !== 'skill_rating'));
    await chooseAthlete();
    expect(screen.queryByTestId('skill-ratings-went-back')).toBeNull();
  });

  test('a cut history with no rating in it still shows the block: older ratings may exist', async () => {
    serve(
      { skill_ratings_went_back_unavailable: true, history_truncated: true },
      PAYLOAD.history.filter((h) => h.kind !== 'skill_rating'),
    );
    await chooseAthlete();
    expect(block().textContent).toContain('Could not check whether a rating is lower than an earlier one.');
  });

  test('pairs the server found are shown even when the visible history holds no rating', async () => {
    serve({ skill_ratings_went_back: PAIRS }, PAYLOAD.history.filter((h) => h.kind !== 'skill_rating'));
    await chooseAthlete();
    expect(within(block()).getAllByRole('listitem')).toHaveLength(2);
  });
});

// SKREG-2b, Jason's Q1 = A: a coach marks a pair reviewed; the line stays where it is.
describe('marked reviewed (SKREG-2b)', () => {
  const side = (id: string, level: number, label: string, on: string, by: string) =>
    ({ assessment_id: id, level, label, administered_on: on, rated_by: by, rated_by_you: by === 'you' });
  const REVIEWED = {
    skill_family_id: 'SKILL-02',
    skill_family_name: 'Jab System',
    compared_with: 'rating_before',
    earlier: side('r-jab-early', 4, 'Applies', '2026-11-03', 'Alex'),
    newer: side('r-jab-late', 2, 'Developing', '2026-12-01', 'you'),
    reviews: [
      { reviewed_by: 'Alex', reviewed_by_you: false, reviewed_at: '2026-12-09T15:00:00.000Z', note: 'Different standard.' },
      { reviewed_by: 'you', reviewed_by_you: true, reviewed_at: '2026-12-08T15:00:00.000Z', note: '' },
    ],
  };
  const UNREVIEWED = {
    skill_family_id: 'SKILL-01',
    skill_family_name: 'Stance / Guard / Reset',
    compared_with: 'rating_before',
    earlier: side('r-guard-early', 5, 'Sharp', '2026-10-01', 'a coach'),
    newer: side('r-guard-late', 3, 'Solid', '2026-12-01', 'a coach'),
    reviews: [],
  };

  let served: Record<string, unknown>;
  beforeEach(() => {
    served = { skill_ratings_went_back: [REVIEWED, UNREVIEWED] };
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('assessments?athlete_id=ath-1') && init?.method !== 'POST') {
        return { ok: true, status: 200, json: async () => ({ ...PAYLOAD, ...served }) } as Response;
      }
      return original(input, init);
    });
  });

  const block = () => screen.getByTestId('skill-ratings-went-back');
  const items = () => within(block()).getAllByRole('listitem');
  const lines = () => within(block()).getAllByTestId('went-back-pair').map((line) => line.textContent ?? '');

  test('a reviewed line stays in place with who, when and the note, newest first; an unreviewed one offers the mark', async () => {
    await chooseAthlete();
    // Same order the server gave, reviewed or not: nothing moves.
    expect(lines()[0]).toMatch(/^Jab System: /);
    expect(lines()[1]).toMatch(/^Stance \/ Guard \/ Reset: /);
    const [jab, guard] = items();
    // "Reviewed by {who} on {date}", the note on its own line under it; earlier marks beneath.
    const marks = within(jab).getAllByText(/./, { selector: 'p' }).map((line) => line.textContent);
    expect(marks).toEqual(['Reviewed by Alex on December 9, 2026', 'Different standard.', 'Earlier: reviewed by you on December 8, 2026']);
    expect(within(jab).getByRole('button', { name: 'Add another review' })).toBeTruthy();
    expect(guard.textContent).not.toMatch(/Reviewed/);
    expect(within(guard).getByRole('button', { name: 'Mark reviewed' })).toBeTruthy();
    // Information only: no alert, no colour state, no count.
    expect(within(block()).queryByRole('alert')).toBeNull();
    expect(block().innerHTML).not.toMatch(/--locked|restricted-ink|danger|--red/);
    expect(block().textContent).not.toMatch(/\b\d+ (reviewed|unreviewed|reviews)\b|score|total/i);
    for (const button of within(block()).getAllByRole('button')) expect(button.className).toContain('min-h-[var(--tap)]');
  });

  test('marking sends the pair and the optional note, then reloads; the line stays where it was', async () => {
    await chooseAthlete();
    await act(async () => {
      fireEvent.click(within(items()[1]).getByRole('button', { name: 'Mark reviewed' }));
    });
    const note = within(items()[1]).getByLabelText(/What do you make of it\? For example a hard day, a different standard or a real change\./);
    served = {
      skill_ratings_went_back: [REVIEWED, { ...UNREVIEWED, reviews: [
        { reviewed_by: 'you', reviewed_by_you: true, reviewed_at: '2026-12-09T16:00:00.000Z', note: 'A hard day.' },
      ] }],
    };
    await act(async () => {
      fireEvent.change(note, { target: { value: 'A hard day.' } });
    });
    await act(async () => {
      fireEvent.click(within(items()[1]).getByRole('button', { name: 'Save' }));
    });

    const post = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST')!;
    expect(JSON.parse(String((post[1] as RequestInit).body))).toEqual({
      athlete_id: 'ath-1',
      kind: 'skill_rating_pair_review',
      earlier_assessment_id: 'r-guard-early',
      newer_assessment_id: 'r-guard-late',
      note: 'A hard day.',
    });
    expect(screen.getByRole('status').textContent).toBe('Marked reviewed.');
    expect(lines()[1]).toMatch(/^Stance \/ Guard \/ Reset: /);
    expect(within(items()[1]).getAllByText(/./, { selector: 'p' }).map((line) => line.textContent))
      .toEqual(['Reviewed by you on December 9, 2026', 'A hard day.']);
    expect(within(items()[1]).getByRole('button', { name: 'Add another review' })).toBeTruthy();
  });

  test('a refused mark says why and keeps the note open', async () => {
    postResponse = { status: 409, body: { error: 'This pair is no longer shown as lower than an earlier rating. Reload to see the current list.' } };
    await chooseAthlete();
    await act(async () => {
      fireEvent.click(within(items()[1]).getByRole('button', { name: 'Mark reviewed' }));
    });
    await act(async () => {
      fireEvent.click(within(items()[1]).getByRole('button', { name: 'Save' }));
    });
    expect(screen.getByRole('alert').textContent).toContain('no longer shown');
    expect(within(items()[1]).getByRole('button', { name: 'Save' })).toBeTruthy();
  });

  test('marks the server could not read: the pairs stand, each says so, and nothing can be marked', async () => {
    const withoutMarks = (pair: Record<string, unknown>) => Object.fromEntries(Object.entries(pair).filter(([key]) => key !== 'reviews'));
    served = { skill_ratings_went_back: [withoutMarks(REVIEWED), withoutMarks(UNREVIEWED)], skill_rating_reviews_unavailable: true };
    await chooseAthlete();
    expect(lines()).toHaveLength(2);
    for (const item of items()) expect(item.textContent).toContain('Could not load whether this was reviewed.');
    expect(within(block()).queryAllByRole('button')).toHaveLength(0);
  });
});

// ATHL-1 (reader review): timed entries are listed by AthleticismTestsPanel, not in
// this section, so it neither counts them nor hides "Nothing recorded yet." for them.
test('the History section ignores timed entries in its empty line and its count', async () => {
  benHistory = [
    { assessment_id: 't1', protocol_id: 'ppbf-sprint-10m', kind: 'timed', administered_on: '2026-12-01', value: 2.08, skill_family_id: null, note: '' },
    { assessment_id: 't2', protocol_id: 'ppbf-sprint-10m', kind: 'timed', administered_on: '2026-11-01', value: 2.14, skill_family_id: null, note: '' },
  ];
  render(<CoachAssessmentsPage />);
  await act(async () => {});
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
  });
  const history = screen.getByRole('heading', { name: 'History for Ben Boxer' }).closest('section')!;
  expect(history.textContent).toContain('Nothing recorded yet.');
  expect(history.textContent).toContain('Showing the newest 0 entries.');
  expect(history.textContent).not.toContain('2.08');
});

// ---- REREAD-4: the screen comes back into view ----
let rereadTick = 0;
function setVisible() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
}
/** The person comes back to the tab: past the hook's one-second gap, visible, event fired. */
async function comeBack() {
  setVisible();
  rereadTick += 1;
  const at = Date.now() + 5000 * rereadTick;
  jest.spyOn(Date, 'now').mockReturnValue(at);
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}
afterAll(() => jest.restoreAllMocks());

describe('REREAD-4: the page\'s history and open requests on return', () => {
  const originalImpl = () => fetchMock.getMockImplementation()!;

  test('a test another coach saved shows in the history on return, and a draft is kept', async () => {
    await chooseAthlete();
    expect(screen.queryByText(/52/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Best of 3 (cm)'), { target: { value: '39' } });
    const answer = originalImpl();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/coach/assessments?athlete_id=ath-1')) {
        return { ok: true, status: 200, json: async () => ({ ...PAYLOAD, history: [
          { assessment_id: 'h9', protocol_id: 'ppbf-jump-cmj-height', kind: 'jump', administered_on: '2026-10-09', value: 52.5, skill_family_id: null, note: '' },
          ...PAYLOAD.history,
        ] }) } as Response;
      }
      return answer(input, init);
    });
    await comeBack();
    expect(await screen.findByText(/52\.5/)).toBeTruthy();
    expect((screen.getByLabelText('Best of 3 (cm)') as HTMLInputElement).value).toBe('39');
  });

  test('a failed re-read keeps the history and the open requests on screen', async () => {
    await chooseAthlete();
    expect(screen.getByText('Retest broad jump')).toBeTruthy();
    fetchMock.mockImplementation(async () => ({ ok: false, status: 500, json: async () => ({}) }) as Response);
    await comeBack();
    expect(screen.getByText('Retest broad jump')).toBeTruthy();
    expect(screen.getAllByText(/41\.5/).length).toBeGreaterThan(0);
  });

  test('a new open request shows on return', async () => {
    await chooseAthlete();
    queueResponse = { status: 200, body: { requests: [...QUEUE, { request_id: 'r9', athlete_id: 'ath-1', request_kind: 'physical_test', prompt_text: 'Retest sprint', capture_hint: '', due_on: null, priority: 'normal' }] } };
    await comeBack();
    expect(await screen.findByText('Retest sprint')).toBeTruthy();
  });

  test('a return re-read waits while the first load is in flight, so a failing one cannot hide it', async () => {
    let release: () => void = () => {};
    holdAna = new Promise<void>((resolve) => { release = resolve; });
    render(<CoachAssessmentsPage />);
    await act(async () => {});
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
    });
    holdAna = null; // the first load keeps waiting on the promise it already holds
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/coach/assessments?athlete_id=ath-1')
        ? ({ ok: false, status: 500, json: async () => ({}) }) as Response
        : answer(input, init));
    await comeBack();
    await act(async () => { release(); });
    expect(await screen.findAllByText(/41\.5/)).not.toHaveLength(0);
  });
});

// TESTREC-1 (D11, an AI decision under Jason's 2026-12-11 words): "Close request" ties a saved result.
describe('close request (TESTREC-1)', () => {
  const REQUESTS = [
    { request_id: 'c1', athlete_id: 'ath-1', request_kind: 'physical_test', protocol_id: 'ppbf-jump-cmj-height', prompt_text: 'Retest CMJ', capture_hint: '', due_on: null, priority: 'normal' },
    { request_id: 'c2', athlete_id: 'ath-1', request_kind: 'physical_test', protocol_id: 'ppbf-jump-broad-distance', prompt_text: 'Retest broad jump', capture_hint: '', due_on: null, priority: 'normal' },
    { request_id: 'c3', athlete_id: 'ath-1', request_kind: 'physical_test', protocol_id: null, prompt_text: 'Test with no name', capture_hint: '', due_on: null, priority: 'normal' },
    { request_id: 'c4', athlete_id: 'ath-1', request_kind: 'physical_test', protocol_id: 'PP-T17', prompt_text: 'Skinfolds', capture_hint: '', due_on: null, priority: 'normal' },
  ];
  const row = (text: string) => Array.from(queueSection('Ana Boxer').querySelectorAll('li')).find((li) => li.textContent?.includes(text))!;
  const patches = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH');

  beforeEach(() => { queueResponse = { status: 200, body: { requests: REQUESTS } }; });

  test('close request: the coach picks the result and exactly that id is sent, then the queue is read again', async () => {
    await chooseAthlete();
    await act(async () => { fireEvent.click(within(row('Retest CMJ') as HTMLElement).getByRole('button', { name: 'Close request' })); });
    const confirm = within(row('Retest CMJ') as HTMLElement).getByRole('button', { name: 'Close request' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { fireEvent.click(within(row('Retest CMJ') as HTMLElement).getByRole('radio')); });
    queueResponse = { status: 200, body: { requests: REQUESTS.slice(1) } };
    await act(async () => { fireEvent.click(within(row('Retest CMJ') as HTMLElement).getByRole('button', { name: 'Close request' })); });
    expect(patches()).toHaveLength(1);
    expect(JSON.parse(patches()[0][1].body)).toEqual({ request_id: 'c1', resulting_assessment_id: 'h1' });
    expect(queueSection('Ana Boxer').textContent).not.toContain('Retest CMJ');
  });

  test('close request: only results of the request’s own test are offered; with none it says to save one', async () => {
    await chooseAthlete();
    expect(within(row('Retest broad jump') as HTMLElement).queryByRole('button', { name: 'Close request' })).toBeNull();
    expect(row('Retest broad jump').textContent).toContain('Save the result first.');
  });

  test('close request: no test named, or a test this screen cannot record, never tells the coach to save a result', async () => {
    await chooseAthlete();
    expect(row('Test with no name').textContent).toContain('This request names no test, so no result can be tied to it.');
    expect(row('Test with no name').textContent).not.toContain('Save the result first');
    expect(row('Skinfolds').textContent).toContain('This screen cannot close a request for this test yet.');
    expect(row('Skinfolds').textContent).not.toContain('Save the result first');
    expect(patches()).toHaveLength(0);
  });

  test('close request: a refusal is shown and the request stays open', async () => {
    await chooseAthlete();
    await act(async () => { fireEvent.click(within(row('Retest CMJ') as HTMLElement).getByRole('button', { name: 'Close request' })); });
    await act(async () => { fireEvent.click(within(row('Retest CMJ') as HTMLElement).getByRole('radio')); });
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH' ? ({ ok: false, status: 400, json: async () => ({ error: 'Not this test.' }) } as Response) : base(input, init));
    await act(async () => { fireEvent.click(within(row('Retest CMJ') as HTMLElement).getByRole('button', { name: 'Close request' })); });
    expect(screen.getByRole('alert').textContent).toContain('Not this test.');
    expect(row('Retest CMJ')).toBeTruthy();
  });

  test('close request: a request for another version offers this test\'s results; a cut history never says to save a result', async () => {
    queueResponse = { status: 200, body: { requests: [
      { ...REQUESTS[0], request_id: 'v2', prompt_text: 'CMJ version two', protocol_version: 2 },
      { ...REQUESTS[1], request_id: 'tr' },
    ] } };
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/pilot/coach/assessments?athlete_id=ath-1') && init?.method !== 'POST') {
        return ({ ok: true, status: 200, json: async () => ({ ...PAYLOAD, history_truncated: true }) }) as Response;
      }
      return base(input, init);
    });
    await chooseAthlete();
    // 32D-F2: the gym's own jump results answer a request for any version of the same test.
    expect(within(row('CMJ version two') as HTMLElement).getByRole('button', { name: 'Close request' })).toBeTruthy();
    expect(row('Retest broad jump').textContent).toContain('Older results are not shown here');
    expect(row('Retest broad jump').textContent).not.toContain('Save the result first');
  });

  test('close request: a request closed elsewhere is read again and the row goes', async () => {
    await chooseAthlete();
    await act(async () => { fireEvent.click(within(row('Retest CMJ') as HTMLElement).getByRole('button', { name: 'Close request' })); });
    await act(async () => { fireEvent.click(within(row('Retest CMJ') as HTMLElement).getByRole('radio')); });
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH' ? ({ ok: false, status: 500, json: async () => ({ error: 'DATA_COLLECTION_REQUEST_NOT_FOUND_OR_NOT_OPEN' }) } as Response) : base(input, init));
    queueResponse = { status: 200, body: { requests: REQUESTS.slice(1) } };
    await act(async () => { fireEvent.click(within(row('Retest CMJ') as HTMLElement).getByRole('button', { name: 'Close request' })); });
    expect(queueSection('Ana Boxer').textContent).not.toContain('Retest CMJ');
    expect(screen.getByRole('alert').textContent).toContain('may already be closed');
    expect(document.body.textContent).not.toContain('DATA_COLLECTION');
  });

  test('close request: a lost answer says so, reads the list again, and never shows the browser’s own words', async () => {
    await chooseAthlete();
    await act(async () => { fireEvent.click(within(row('Retest CMJ') as HTMLElement).getByRole('button', { name: 'Close request' })); });
    await act(async () => { fireEvent.click(within(row('Retest CMJ') as HTMLElement).getByRole('radio')); });
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') throw new TypeError('Failed to fetch');
      return base(input, init);
    });
    queueResponse = { status: 200, body: { requests: REQUESTS.slice(1) } };
    await act(async () => { fireEvent.click(within(row('Retest CMJ') as HTMLElement).getByRole('button', { name: 'Close request' })); });
    expect(screen.getByRole('alert').textContent).toContain('may or may not be closed');
    expect(document.body.textContent).not.toContain('Failed to fetch');
    expect(queueSection('Ana Boxer').textContent).not.toContain('Retest CMJ');
  });

  test('close request: its buttons use the classes the page already uses', async () => {
    await chooseAthlete();
    const opener = within(row('Retest CMJ') as HTMLElement).getByRole('button', { name: 'Close request' });
    expect(opener.className).toContain('btn--ghost');
    await act(async () => { fireEvent.click(opener); });
    const html = row('Retest CMJ').innerHTML;
    expect(html).not.toMatch(/btn-primary|btn-secondary/);
    expect(within(row('Retest CMJ') as HTMLElement).getByRole('button', { name: 'Cancel' }).className).toContain('btn--ghost');
  });
});

// TESTREC-1 (PR b, D1: an AI decision under Jason's 2026-12-11 words): the imported tests on this page.
describe('imported test (TESTREC-1 PR b)', () => {
  const IMPORTED_TESTS = [
    { protocol_id: 'PP-T17', name: 'Sum of 7 skinfolds', summary: 'Same calipers.', unit: 'mm', max: 500, loaded: true },
    { protocol_id: 'PP-T22', name: 'Drop jump RSI', summary: 'Step off a box.', unit: 'm/s', max: 10, loaded: true },
    { protocol_id: 'PP-T29', name: '30-15 IFT', summary: 'Shuttle.', unit: 'km/h', max: 30, loaded: false },
  ];
  const IMPORTED_RESULTS = [
    { assessment_id: 'i1', protocol_id: 'PP-T17', protocol_version: 1, test_name: 'Sum of 7 skinfolds', administered_on: '2026-12-01', value: 88.5, unit: 'mm' },
    { assessment_id: 'i2', protocol_id: 'PP-T17', protocol_version: 2, test_name: 'Sum of 7 skinfolds', administered_on: '2026-12-02', value: 90, unit: 'mm' },
  ];
  const REQUESTS = [
    { request_id: 'q1', athlete_id: 'ath-1', request_kind: 'physical_test', protocol_id: 'PP-T17', protocol_version: 1, prompt_text: 'Skinfolds again', capture_hint: '', due_on: null, priority: 'normal' },
    { request_id: 'q2', athlete_id: 'ath-1', request_kind: 'physical_test', protocol_id: 'PP-T29', protocol_version: 1, prompt_text: 'Run the IFT', capture_hint: '', due_on: null, priority: 'normal' },
    { request_id: 'q3', athlete_id: 'ath-1', request_kind: 'physical_test', protocol_id: 'PP-T22', protocol_version: 1, prompt_text: 'Drop jump', capture_hint: '', due_on: null, priority: 'normal' },
  ];
  const row = (text: string) => Array.from(queueSection('Ana Boxer').querySelectorAll('li')).find((li) => li.textContent?.includes(text))!;
  let assessmentReads: () => number;

  beforeEach(() => {
    queueResponse = { status: 200, body: { requests: REQUESTS } };
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/pilot/coach/assessments?athlete_id=ath-1') && init?.method !== 'POST') {
        return ({ ok: true, status: 200, json: async () => ({ ...PAYLOAD, imported_tests: IMPORTED_TESTS, imported_results: IMPORTED_RESULTS }) }) as Response;
      }
      return base(input, init);
    });
    assessmentReads = () => fetchMock.mock.calls.filter(([url, init]) => String(url).includes('/api/pilot/coach/assessments?athlete_id=ath-1') && init?.method !== 'POST').length;
  });

  test('imported test: the panel is mounted for the chosen athlete and lists that athlete\'s saved results as value, unit and date', async () => {
    await chooseAthlete();
    expect(screen.getByRole('heading', { name: 'Other physical tests for Ana Boxer' })).toBeTruthy();
    const items = Array.from(document.querySelectorAll('li')).map((li) => li.textContent);
    expect(items).toContain('December 1, 2026: 88.5 mm');
  });

  test('imported test: saving a result reads the athlete\'s record and the open requests again', async () => {
    await chooseAthlete();
    const before = assessmentReads();
    fireEvent.change(screen.getByLabelText('Test', { selector: '#importedTest' }), { target: { value: 'PP-T22' } });
    fireEvent.change(screen.getByLabelText('Result (m/s)'), { target: { value: '1.9' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(post[1].body)).toMatchObject({ kind: 'imported_test', protocol_id: 'PP-T22', value: 1.9 });
    expect(assessmentReads()).toBe(before + 1);
  });

  test('imported test: Close request offers this test\'s results of any version, shows which, and says it after closing', async () => {
    await chooseAthlete();
    await act(async () => { fireEvent.click(within(row('Skinfolds again') as HTMLElement).getByRole('button', { name: 'Close request' })); });
    const radios = within(row('Skinfolds again') as HTMLElement).getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(row('Skinfolds again').textContent).toContain('88.5 mm (version 1)');
    expect(row('Skinfolds again').textContent).toContain('90 mm (version 2)');
    await act(async () => { fireEvent.click(radios[1]); });
    await act(async () => { fireEvent.click(within(row('Skinfolds again') as HTMLElement).getAllByRole('button', { name: 'Close request' })[0]); });
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')!;
    expect(JSON.parse(patch[1].body)).toEqual({ request_id: 'q1', resulting_assessment_id: 'i2' });
    expect(screen.getByRole('status', { name: '' }).textContent).toContain('version 2');
  });

  test('imported test: a request for a test not loaded says this screen cannot close it; one with no result yet says to save it', async () => {
    await chooseAthlete();
    expect(row('Run the IFT').textContent).toContain('This screen cannot close a request for this test yet.');
    expect(row('Drop jump').textContent).toContain('Save the result first.');
  });
});


// TESTPANELS-2 (36-F7): a read for an athlete who is no longer chosen is not sent, and its answer
// never lands. The two saves below are for athlete A and finish after the coach picked B.
describe('a save for an athlete who has been left (TESTPANELS-2, 36-F7)', () => {
  const IMPORTED_TESTS = [{ protocol_id: 'PP-T22', name: 'Drop jump RSI', summary: 'Step off a box.', unit: 'm/s', max: 10, loaded: true }];
  const A_REQUESTS = [
    { request_id: 'a1', athlete_id: 'ath-1', request_kind: 'physical_test', protocol_id: 'ppbf-jump-cmj-height', prompt_text: 'Ana only request', capture_hint: '', due_on: null, priority: 'normal' },
  ];
  const queueReadsFor = (id: string) => fetchMock.mock.calls
    .filter(([url, init]) => String(url).includes(`/api/pilot/data-collection-requests?athlete_id=${id}`) && init?.method !== 'PATCH').length;
  const historyReadsFor = (id: string) => fetchMock.mock.calls
    .filter(([url, init]) => String(url).includes(`/api/pilot/coach/assessments?athlete_id=${id}`) && init?.method !== 'POST').length;

  beforeEach(() => {
    queueResponse = { status: 200, body: { requests: A_REQUESTS } };
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/pilot/coach/assessments?athlete_id=ath-1') && init?.method !== 'POST') {
        return ({ ok: true, status: 200, json: async () => ({ ...PAYLOAD, imported_tests: IMPORTED_TESTS, imported_results: [] }) }) as Response;
      }
      return base(input, init);
    });
  });

  test('an imported test saved for A, finishing after B was picked, sends no read for A and shows none of A\'s requests under B', async () => {
    let release!: () => void;
    holdPost = new Promise<void>((resolve) => { release = resolve; });
    await chooseAthlete();
    fireEvent.change(screen.getByLabelText('Test', { selector: '#importedTest' }), { target: { value: 'PP-T22' } });
    fireEvent.change(screen.getByLabelText('Result (m/s)'), { target: { value: '1.9' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save result' })); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } }); });
    const queueBefore = queueReadsFor('ath-1');
    const historyBefore = historyReadsFor('ath-1');
    await act(async () => { release(); });
    expect(queueReadsFor('ath-1')).toBe(queueBefore);
    expect(historyReadsFor('ath-1')).toBe(historyBefore);
    expect(document.body.textContent).not.toContain('Ana only request');
    expect(document.body.textContent).toContain('Open test and rating requests for Ben Boxer');
  });

  test('a request close that fails for A, finishing after B was picked, sends no read for A and shows none of A\'s requests under B', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await chooseAthlete();
    const li = () => Array.from(queueSection('Ana Boxer').querySelectorAll('li')).find((x) => x.textContent?.includes('Ana only request'))!;
    await act(async () => { fireEvent.click(within(li() as HTMLElement).getByRole('button', { name: 'Close request' })); });
    await act(async () => { fireEvent.click(within(li() as HTMLElement).getByRole('radio')); });
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        await held;
        return ({ ok: false, status: 500, json: async () => ({}) }) as Response;
      }
      return base(input, init);
    });
    await act(async () => { fireEvent.click(within(li() as HTMLElement).getByRole('button', { name: 'Close request' })); });
    await act(async () => { fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } }); });
    const queueBefore = queueReadsFor('ath-1');
    await act(async () => { release(); });
    expect(queueReadsFor('ath-1')).toBe(queueBefore);
    expect(document.body.textContent).not.toContain('Ana only request');
  });
});
