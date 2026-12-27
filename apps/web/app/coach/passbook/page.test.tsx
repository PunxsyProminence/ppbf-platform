/**
 * @jest-environment jsdom
 */

/*
 * One athlete's Passbook for staff (work order N7-01). What is pinned here:
 * nothing is fetched until an athlete is chosen; exactly one athlete_id goes
 * per request; a refusal, a missing book and a failed load each read as what
 * they are and never as an empty book; a slow book for the previous athlete
 * never renders under the next; a link's hand-off opens only an athlete on the
 * coach's own roster, and an athlete id in the address opens nothing (lane
 * AS-11 Q3 = A); account ids and date of birth are not rendered; gap text is
 * shown as the server sent it.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';

import {
  ATHLETE_RECORD_PAGES,
  DEVELOPMENT_PLANS_PAGE,
  PASSBOOK_PAGE,
  PROGRESSION_INTELLIGENCE_PAGE,
  THE_WORK_PAGE,
} from '@/components/athleteRecordPages';
import { handOffArrivalAthlete, takeArrivalAthlete } from '@/components/decisionLoopArrival';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';
import CoachPassbookPage from './page';

// A plain anchor that runs the link's own onClick, as next/link does, without
// navigating (the pattern of the Escalations test, lane AS-5).
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, className, onClick }: {
    readonly children: ReactNode;
    readonly href: string;
    readonly className?: string;
    readonly onClick?: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  }) => (
    <a href={href} className={className} onClick={(event) => { event.preventDefault(); onClick?.(event); }}>{children}</a>
  ),
}));

const standaloneProps: Array<{ allowedRoles: string[] }> = [];
jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { readonly children: ReactNode; readonly allowedRoles: string[] }) => {
    standaloneProps.push({ allowedRoles });
    return <div>{children}</div>;
  },
}));

// Shaped like AthletePassbook for a staff reader (src/server/pilot/passbook.ts).
function book(athleteId: string, name: string) {
  return {
    athlete: {
      athlete_id: athleteId,
      full_name: name,
      dob: '2012-03-04',
      weight_class: '57 kg',
      gym_status: 'active',
      active_flag: true,
      coach_id: 'coach.login@example.org',
      created_at: '2026-01-01T00:00:00.000Z',
      canonical_gym_status: 'active',
      gym_status_domain: 'canonical',
    },
    pages: {
      attendance: [
        { attendance_id: 'a1', attendance_date: '2026-10-01', status: 'present', canonical_status: 'present', stamp_code: 'PRESENT', domain_status: 'canonical', notes: 'Came early' },
      ],
      sessions: [
        // rpe is nullable in the type (session_rpe_semantics migration); kept to pin the 'not recorded' branch.
        { session_id: 's1', date: '2026-10-01', rpe: null, notes: 'Felt slow', completed_flag: true },
        { session_id: 's2', date: '2026-09-28', rpe: 6, completed_flag: false },
      ],
      readiness: [{ readiness_id: 'rd1', score: 72, category: 'green', measured_at: '2026-10-01' }],
      goals: [
        { goal_id: 'go1', title: 'Make weight', target_date: '2026-11-15', metric: 'kg', status: 'active' },
        // An own-words goal as createPersonalGoal stores it: no metric, no date.
        { goal_id: 'go2', title: 'Keep my hands up', target_date: null, metric: '', status: 'active' },
      ],
      corner: {
        coach: { account_id: 'coach.login@example.org' },
        guardians: [{ parent_id: 'p1', full_name: 'Pat Parent', relationship_to_athlete: 'mother' }],
        observations: [
          { note_id: 'n1', coach_account_id: 'coach.login@example.org', note_type: 'coach_observation', note_text: 'Guard is higher', created_at: '2026-10-02T12:00:00.000Z' },
        ],
      },
      progression_gaps: [
        { gap_id: 'g1', gap_type: 'endurance', gap_description: 'Missed 3 of the last 4 sessions (rule: 3 in 14 days)', severity: 'high', detected_from: 'attendance', status: 'identified', created_at: '2026-10-03T00:00:00.000Z' },
      ],
    },
  };
}

let passbookResponses: Record<string, { status: number; body: unknown }>;
let holdAna: Promise<void> | null;
let holdAnaOnce: Promise<void> | null;
let fetchMock: jest.Mock;
// Answers for the record reads a row opens (lane REC, REC-1), by path.
let detailAnswers: Record<string, { status: number; body: unknown }>;
let holdDetail: Promise<void> | null;
// Behaviour reports by athlete (lane REC, REC-2); unlisted athletes have none. A hold delays Ana's.
let behaviourAnswers: Record<string, { status: number; body: unknown }>;
let holdAnaReports: Promise<void> | null;
let frustrationAnswers: Record<string, { status: number; body: unknown }>;
let holdAnaFrustration: Promise<void> | null;
let resetAnswers: Record<string, { status: number; body: unknown }>;
let holdAnaReset: Promise<void> | null;
let confidenceAnswers: Record<string, { status: number; body: unknown }>;
let holdAnaConfidence: Promise<void> | null;

beforeEach(() => {
  holdAna = null;
  holdAnaOnce = null;
  holdDetail = null;
  detailAnswers = {};
  holdAnaReports = null;
  frustrationAnswers = {};
  holdAnaFrustration = null;
  resetAnswers = {};
  holdAnaReset = null;
  confidenceAnswers = {};
  holdAnaConfidence = null;
  behaviourAnswers = {};
  passbookResponses = {
    'ath-1': { status: 200, body: { passbook: book('ath-1', 'Ana Boxer') } },
    'ath-2': { status: 200, body: { passbook: { ...book('ath-2', 'Ben Boxer'), pages: { ...book('ath-2', 'Ben Boxer').pages, attendance: [], sessions: [], readiness: [], goals: [], progression_gaps: [], corner: { coach: {}, guardians: [], observations: [] } } } } },
  };
  window.history.replaceState(null, '', '/coach/passbook');
  fetchMock = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const respond = (status: number, body: unknown) =>
      ({ ok: status < 400, status, json: async () => body }) as Response;
    if (url.endsWith('/api/pilot/coach/athletes')) {
      return respond(200, { items: [
        { athlete_id: 'ath-1', full_name: 'Ana Boxer' },
        { athlete_id: 'ath-2', full_name: 'Ben Boxer' },
      ] });
    }
    const match = /\/api\/pilot\/passbook\?athlete_id=([^&]+)$/.exec(url);
    if (match) {
      const id = decodeURIComponent(match[1]);
      if (id === 'ath-1' && holdAna) await holdAna;
      const r = passbookResponses[id] ?? { status: 404, body: { error: 'Not found' } };
      if (id === 'ath-1' && holdAnaOnce) {
        const wait = holdAnaOnce;
        holdAnaOnce = null;
        await wait;
        return respond(500, {});
      }
      return respond(r.status, r.body);
    }
    const reports = /\/api\/pilot\/coach\/behaviour-observations\?athleteId=([^&]+)$/.exec(url);
    if (reports) {
      const id = decodeURIComponent(reports[1]);
      if (id === 'ath-1' && holdAnaReports) await holdAnaReports;
      const r = behaviourAnswers[id] ?? { status: 200, body: { ok: true, observations: [] } };
      return respond(r.status, r.body);
    }
    // The frustration-response panel under the reports (FRUST-1c): no entries by default.
    const frustration = /\/api\/pilot\/coach\/frustration-responses\?athleteId=([^&]+)$/.exec(url);
    if (frustration) {
      const id = decodeURIComponent(frustration[1]);
      if (id === 'ath-1' && holdAnaFrustration) await holdAnaFrustration;
      const r = frustrationAnswers[id] ?? { status: 200, body: { ok: true, words: [], text_max: 500, entries: [], more: false } };
      return respond(r.status, r.body);
    }
    // The reset-entry panel beside it (RESET-1c): no entries by default.
    const reset = /\/api\/pilot\/coach\/reset-entries\?athleteId=([^&]+)$/.exec(url);
    if (reset) {
      if (reset[1] === 'ath-1' && holdAnaReset) await holdAnaReset;
      const r = resetAnswers[decodeURIComponent(reset[1])] ?? { status: 200, body: { ok: true, words: { setback: [], reset_how: [], back_on_task: [] }, text_max: 500, entries: [], more: false } };
      return respond(r.status, r.body);
    }
    // The confidence-entry panel beside them (CONF-1c): no entries by default.
    const confidence = /\/api\/pilot\/coach\/confidence-entries\?athleteId=([^&]+)$/.exec(url);
    if (confidence) {
      if (confidence[1] === 'ath-1' && holdAnaConfidence) await holdAnaConfidence;
      const r = confidenceAnswers[decodeURIComponent(confidence[1])] ?? { status: 200, body: { ok: true, words: { moment: [], looked: [] }, text_max: 500, entries: [], more: false } };
      return respond(r.status, r.body);
    }
    // The pattern review under the reports (lane FPR-1): none to show by default.
    const patterns = /\/api\/pilot\/coach\/behaviour-patterns\?athleteId=[^&]+&reviewDate=([0-9-]+)$/.exec(url);
    if (patterns) {
      return respond(200, { ok: true, reviewDate: patterns[1], asOf: '', bars: null, notEvaluated: null, behaviours: [] });
    }
    // The coach's own double-marking block beside it (ALGO-PAIR-SHARE-WARN): no pairs by default.
    if (url.endsWith('/api/pilot/coach/behaviour-double-read')) {
      return respond(200, { ok: true, asOfDay: '2026-12-06', notEvaluated: null, calibrationBarInForce: true, minimumShare: 0.2, windowDays: 84, pairs: [] });
    }
    const detail = Object.keys(detailAnswers).find((path) => url.includes(path));
    if (detail) {
      if (holdDetail) await holdDetail;
      return respond(detailAnswers[detail].status, detailAnswers[detail].body);
    }
    return respond(404, {});
  });
  global.fetch = fetchMock as unknown as typeof fetch;
});

function passbookCalls(): string[] {
  return fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/api/pilot/passbook'));
}

async function open(id = 'ath-1') {
  render(<CoachPassbookPage />);
  await act(async () => {});
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: id } });
  });
}

test('nothing is fetched until an athlete is chosen', async () => {
  render(<CoachPassbookPage />);
  await act(async () => {});
  expect(passbookCalls()).toEqual([]);
  expect(screen.queryByText('Attendance')).toBeNull();
});

test('opens one athlete\'s book with exactly one athlete_id', async () => {
  await open();
  expect(passbookCalls()).toHaveLength(1);
  expect(passbookCalls()[0]).toMatch(/\/api\/pilot\/passbook\?athlete_id=ath-1$/);
  const text = document.body.textContent ?? '';
  expect(screen.getByRole('heading', { name: 'Ana Boxer' })).toBeTruthy();
  expect(text).toContain('PRESENT');
  expect(text).toContain('Came early');
  expect(text).toContain('RPE not recorded');
  expect(text).toContain('RPE 6');
  expect(text).toContain('Guard is higher');
  expect(text).toContain('Pat Parent (mother)');
  // Gap text is the server's, shown verbatim, rule numbers and all, for staff.
  expect(text).toContain('Missed 3 of the last 4 sessions (rule: 3 in 14 days)');
  // Date-only columns render as the stored calendar day, not the day before.
  expect(text).toContain('October 1, 2026: PRESENT');
  expect(text).toContain('Make weight · kg · by November 15, 2026');
  // An empty page says so instead of vanishing.
  const readiness = screen.getByRole('heading', { name: 'Readiness' }).closest('section')!;
  expect(readiness.textContent).not.toContain('Nothing recorded.');
});

test('account ids and date of birth are not rendered', async () => {
  await open();
  const text = document.body.textContent ?? '';
  expect(text).not.toContain('coach.login@example.org');
  expect(text).not.toContain('2012');
});

test('a refused athlete shows the refusal and nothing from any book', async () => {
  passbookResponses['ath-1'] = { status: 403, body: { error: 'Forbidden' } };
  await open();
  expect(screen.getByRole('alert').textContent).toContain('You do not have access to this athlete');
  expect(screen.queryByRole('heading', { name: 'Attendance' })).toBeNull();
  expect(document.body.textContent).not.toContain('Nothing recorded.');
});

test('a missing book reads as missing, not empty', async () => {
  passbookResponses['ath-1'] = { status: 404, body: { error: 'Not found' } };
  await open();
  expect(document.body.textContent).toContain('No passbook was found for this athlete.');
  expect(screen.queryByRole('heading', { name: 'Attendance' })).toBeNull();
});

test('a failed load reads as unavailable, never as an empty book', async () => {
  passbookResponses['ath-1'] = { status: 500, body: { error: 'boom' } };
  await open();
  expect(screen.getByRole('alert').textContent).toContain('This passbook could not be loaded.');
  expect(document.body.textContent).not.toContain('Nothing recorded.');
});

test('a book for a different athlete than the one asked for is not shown', async () => {
  passbookResponses['ath-1'] = { status: 200, body: { passbook: book('ath-2', 'Ben Boxer') } };
  await open();
  expect(screen.getByRole('alert').textContent).toContain('This passbook could not be loaded.');
  expect(screen.queryByRole('heading', { name: 'Ben Boxer' })).toBeNull();
});

test('a slow book for the previous athlete never renders under the next', async () => {
  let release!: () => void;
  holdAna = new Promise<void>((resolve) => { release = resolve; });
  render(<CoachPassbookPage />);
  await act(async () => {});
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
  });
  await act(async () => { release(); });
  expect(screen.getByRole('heading', { name: 'Ben Boxer' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Ana Boxer' })).toBeNull();
  expect(document.body.textContent).not.toContain('Guard is higher');
});

// Lane AS-11 (app scrub CF-23; Q3 = A): a link that names an athlete opens
// this page on them in page memory; the address carries no athlete id, and an
// old link that carries one opens the picker.
describe('arriving from a link (lane AS-11)', () => {
  afterEach(() => {
    takeArrivalAthlete(PASSBOOK_PAGE);
  });

  test('a hand-off opens the rostered athlete it names', async () => {
    handOffArrivalAthlete('ath-2', PASSBOOK_PAGE);
    render(<CoachPassbookPage />);
    await act(async () => {});
    await act(async () => {});
    expect(passbookCalls()).toEqual([expect.stringMatching(/athlete_id=ath-2$/)]);
    expect(screen.getByRole('heading', { name: 'Ben Boxer' })).toBeTruthy();
    expect((screen.getByLabelText('Which athlete') as HTMLSelectElement).value).toBe('ath-2');
  });

  test('a hand-off for an athlete not on the roster is ignored, not fetched', async () => {
    handOffArrivalAthlete('ath-9', PASSBOOK_PAGE);
    render(<CoachPassbookPage />);
    await act(async () => {});
    await act(async () => {});
    expect(passbookCalls()).toEqual([]);
    expect((screen.getByLabelText('Which athlete') as HTMLSelectElement).value).toBe('');
  });

  test('a hand-off meant for another page is not taken here', async () => {
    handOffArrivalAthlete('ath-2', PROGRESSION_INTELLIGENCE_PAGE);
    render(<CoachPassbookPage />);
    await act(async () => {});
    await act(async () => {});
    expect(passbookCalls()).toEqual([]);
    expect((screen.getByLabelText('Which athlete') as HTMLSelectElement).value).toBe('');
  });

  test('an athlete id in the address opens nothing', async () => {
    window.history.replaceState(null, '', '/coach/passbook?athlete_id=ath-2');
    render(<CoachPassbookPage />);
    await act(async () => {});
    await act(async () => {});
    expect(passbookCalls()).toEqual([]);
    expect((screen.getByLabelText('Which athlete') as HTMLSelectElement).value).toBe('');
  });

  test('under StrictMode, with fetch honouring the abort, the hand-off opens the athlete once', async () => {
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await answer(input, init);
      // As a browser does: a request whose controller was aborted rejects.
      if (init?.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      return response;
    });
    handOffArrivalAthlete('ath-2', PASSBOOK_PAGE);
    render(<StrictMode><CoachPassbookPage /></StrictMode>);
    await act(async () => {});
    await act(async () => {});
    expect(passbookCalls()).toEqual([expect.stringMatching(/athlete_id=ath-2$/)]);
    expect((screen.getByLabelText('Which athlete') as HTMLSelectElement).value).toBe('ath-2');
  });

  test('a hand-off with a roster that fails to load chooses nobody and reads no book', async () => {
    fetchMock.mockImplementation(async () => ({ ok: false, status: 500, json: async () => ({}) }) as Response);
    handOffArrivalAthlete('ath-2', PASSBOOK_PAGE);
    render(<CoachPassbookPage />);
    await act(async () => {});
    await act(async () => {});
    expect(passbookCalls()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain('This is not a statement that you have none');
  });

  test('a hand-off is taken once: the next visit opens with nobody chosen', async () => {
    handOffArrivalAthlete('ath-2', PASSBOOK_PAGE);
    const first = render(<CoachPassbookPage />);
    await act(async () => {});
    await act(async () => {});
    first.unmount();
    fetchMock.mockClear();
    render(<CoachPassbookPage />);
    await act(async () => {});
    await act(async () => {});
    expect(passbookCalls()).toEqual([]);
  });
});

// Lane AS-11 (app scrub CF-15; Q1 = A, Q2 = A): Passbook is the athlete page.
// Under the athlete's name, one line names the other pages that hold part of
// their record, and each link opens its page on the athlete whose book this
// is. The line itself is pinned in components/athleteRecordLinks.test.tsx.
describe('the rest of the athlete\'s record (lane AS-11)', () => {
  beforeEach(() => {
    createPersistentRoleSession('coach');
  });
  afterEach(() => {
    clearRoleSession();
    for (const page of ATHLETE_RECORD_PAGES) takeArrivalAthlete(page);
  });

  test('a loaded book carries the line, named by the athlete, and a link hands over that athlete', async () => {
    await open('ath-1');
    const line = screen.getByRole('navigation', { name: 'Ana Boxer' });
    expect(within(line).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([...ATHLETE_RECORD_PAGES]);
    fireEvent.click(within(line).getByRole('link', { name: 'Development Plans' }));
    expect(takeArrivalAthlete(DEVELOPMENT_PLANS_PAGE)).toBe('ath-1');
  });

  test('the line follows the book: after another pick it hands over the new athlete', async () => {
    await open('ath-1');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    expect(screen.queryByRole('navigation', { name: 'Ana Boxer' })).toBeNull();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Ben Boxer' })).getByRole('link', { name: 'The Work' }));
    expect(takeArrivalAthlete(THE_WORK_PAGE)).toBe('ath-2');
  });

  test('there is no line before a pick, while a book loads, or when it is refused, missing or unread', async () => {
    const noLine = () => expect(screen.queryByRole('link', { name: 'Development Plans' })).toBeNull();
    render(<CoachPassbookPage />);
    await act(async () => {});
    noLine();

    let release = () => {};
    holdAna = new Promise<void>((resolve) => { release = resolve; });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
    });
    noLine();
    await act(async () => { release(); });
    expect(screen.getByRole('link', { name: 'Development Plans' })).toBeTruthy();

    for (const status of [403, 404, 500]) {
      passbookResponses['ath-2'] = { status, body: {} };
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: '' } });
      });
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
      });
      noLine();
    }
  });

  test('the line adds no athlete id to any address on the page', async () => {
    await open('ath-1');
    for (const link of screen.getAllByRole('link')) expect(link.getAttribute('href')).not.toContain('ath-1');
  });
});

test('a roster that fails to load is not read as having no athletes', async () => {
  fetchMock.mockImplementation(async () => ({ ok: false, status: 500, json: async () => ({}) }) as Response);
  render(<CoachPassbookPage />);
  await act(async () => {});
  expect(screen.getByRole('alert').textContent).toContain('This is not a statement that you have none');
  expect(document.body.textContent).not.toContain('No athletes are on your list.');
});

test('an empty page of the book says so', async () => {
  await open('ath-2');
  const goals = screen.getByRole('heading', { name: 'Goals' }).closest('section')!;
  expect(goals.textContent).toContain('Nothing recorded.');
});

test('while a book loads, it says so and shows no page of any book', async () => {
  let release!: () => void;
  holdAna = new Promise<void>((resolve) => { release = resolve; });
  await open();
  expect(document.body.textContent).toContain('Loading…');
  expect(screen.queryByRole('heading', { name: 'Attendance' })).toBeNull();
  await act(async () => { release(); });
  expect(screen.getByRole('heading', { name: 'Attendance' })).toBeTruthy();
});

test('a lapsed sign-in (401) is not told it has no access to the athlete', async () => {
  passbookResponses['ath-1'] = { status: 401, body: { error: 'Unauthorized' } };
  await open();
  expect(screen.getByRole('alert').textContent).toContain('This passbook could not be loaded.');
  expect(document.body.textContent).not.toContain('You do not have access');
});

test('a late failure from an earlier pick never hides a newer book for the same athlete', async () => {
  let release!: () => void;
  holdAnaOnce = new Promise<void>((resolve) => { release = resolve; });
  await open('ath-1');
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
  });
  await act(async () => { release(); });
  expect(screen.getByRole('heading', { name: 'Ana Boxer' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('the page is for staff only: coach and admin, never athlete or parent', async () => {
  render(<CoachPassbookPage />);
  await act(async () => {});
  const roles = standaloneProps[standaloneProps.length - 1].allowedRoles;
  expect([...roles].sort()).toEqual(['admin', 'coach']);
});

test('the door to the page is shown to the same roles as the page', async () => {
  const { BUILDING } = await import('@/components/buildingMap');
  const door = BUILDING.find((d) => d.href === '/coach/passbook');
  expect([...(door?.roles ?? [])].sort()).toEqual(['admin', 'coach']);
});

test('an own-words goal with no metric and no date reads as such, with no blank fields', async () => {
  await open();
  const goals = screen.getByRole('heading', { name: 'Goals' }).closest('section')!;
  // The row's own words; its Open control (lane REC, REC-1) sits beside them.
  const lines = Array.from(goals.querySelectorAll('li')).map((li) => li.querySelector('span')?.textContent ?? '');
  expect(lines[1]).toBe('Keep my hands up · no target date · active');
  expect(goals.textContent).not.toMatch(/·\s*·|by\s*·/);
});

// Lane REC, REC-1 (plan #2394): a session or goal row opens that one record by
// its id. The detail's own fields and states are pinned in
// components/recordDetails.test.tsx; this pins the page's half: the id sent is
// the row's, the athlete is the book's, and a pick of another athlete closes
// what was open.
describe('opening one record (lane REC, REC-1)', () => {
  const session = {
    session_id: 's1', athlete_id: 'ath-1', date: '2026-10-01', rpe: null, rpe_method: 'UNKNOWN', duration_minutes: 45,
    notes: 'Felt slow', completed_flag: true, created_at: '2026-10-01T22:00:00.000Z', updated_at: '2026-10-01T23:30:00.000Z',
    checked_out_at: '2026-10-01T23:30:00.000Z', close_method: 'athlete_check_out', coach_id: 'coach.login@example.org',
  };

  function posted(path: string): Array<Record<string, unknown>> {
    return fetchMock.mock.calls
      .filter(([url]) => String(url).includes(path))
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
  }

  beforeEach(() => {
    detailAnswers = {
      '/api/pilot/sessions/get': { status: 200, body: { found: true, session } },
      '/api/pilot/coach-reviews/list': { status: 200, body: { items: [] } },
      '/api/pilot/goals/get': {
        status: 200,
        body: { found: true, goal: { goal_id: 'go1', athlete_id: 'ath-1', title: 'Make weight', target_date: '2026-11-15', metric: 'kg', status: 'active', category: null, progress_percent: null, goal_kind: 'smart', own_words: '', why_it_matters: '', created_at: '2026-09-01T12:00:00.000Z', updated_at: '2026-09-01T12:00:00.000Z' } },
      },
    };
  });

  test('nothing is read until a row is opened', async () => {
    await open();
    expect(posted('/api/pilot/sessions/get')).toEqual([]);
    expect(posted('/api/pilot/goals/get')).toEqual([]);
  });

  test('Open on a session reads that one session and shows it; account ids stay off the page', async () => {
    await open();
    const toggle = screen.getByRole('button', { name: 'Open session of October 1, 2026' });
    expect(toggle.className).toContain('btn--tap');
    await act(async () => { fireEvent.click(toggle); });
    expect(posted('/api/pilot/sessions/get')).toEqual([{ session_id: 's1' }]);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const text = document.body.textContent ?? '';
    expect(text).toContain('45 minutes');
    expect(text).toContain('No coach reviews of this session.');
    expect(text).not.toContain('coach.login@example.org');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close session of October 1, 2026' })); });
    expect(document.body.textContent).not.toContain('45 minutes');
  });

  test('Open on a goal reads that one goal', async () => {
    await open();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open goal Make weight' })); });
    expect(posted('/api/pilot/goals/get')).toEqual([{ goal_id: 'go1' }]);
    expect(document.body.textContent).toContain('ProgressNot reported yet');
  });

  test('choosing another athlete closes what was open, and coming back opens nothing', async () => {
    await open();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open session of October 1, 2026' })); });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    expect(document.body.textContent).not.toContain('45 minutes');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
    });
    expect(screen.getByRole('button', { name: 'Open session of October 1, 2026' }).getAttribute('aria-expanded')).toBe('false');
    expect(document.body.textContent).not.toContain('45 minutes');
    expect(posted('/api/pilot/sessions/get')).toHaveLength(1);
  });

  test('a session answer still on its way when another athlete is chosen never renders', async () => {
    // Ben's book has rows with the same ids, so his session row is on screen when Ana's answer lands.
    passbookResponses['ath-2'] = { status: 200, body: { passbook: book('ath-2', 'Ben Boxer') } };
    let release!: () => void;
    await open();
    holdDetail = new Promise<void>((resolve) => { release = resolve; });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open session of October 1, 2026' })); });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    await act(async () => { release(); });
    expect(screen.getByRole('heading', { name: 'Ben Boxer' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open session of October 1, 2026' }).getAttribute('aria-expanded')).toBe('false');
    expect(document.body.textContent).not.toContain('45 minutes');
    expect(posted('/api/pilot/sessions/get')).toHaveLength(1);
  });

  test('another athlete whose rows carry the same ids opens neither the session nor the goal', async () => {
    passbookResponses['ath-2'] = { status: 200, body: { passbook: book('ath-2', 'Ben Boxer') } };
    await open();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open session of October 1, 2026' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open goal Make weight' })); });
    expect(document.body.textContent).toContain('ProgressNot reported yet');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    expect(screen.getByRole('heading', { name: 'Ben Boxer' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open session of October 1, 2026' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('button', { name: 'Open goal Make weight' }).getAttribute('aria-expanded')).toBe('false');
    expect(document.body.textContent).not.toContain('ProgressNot reported yet');
    expect(posted('/api/pilot/sessions/get')).toHaveLength(1);
    expect(posted('/api/pilot/goals/get')).toHaveLength(1);
  });
});

describe('your double-marking beside the book (ALGO-PAIR-SHARE-WARN)', () => {
  const doubleReads = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/pilot/coach/behaviour-double-read'));

  test('nothing is read until a book is open', async () => {
    render(<CoachPassbookPage />);
    await act(async () => {});
    expect(doubleReads()).toEqual([]);
    expect(screen.queryByRole('region', { name: 'Your double-marking' })).toBeNull();
  });

  test('an open book shows the block, read once', async () => {
    await open();
    expect(screen.getByRole('region', { name: 'Your double-marking' }).textContent).toContain('there is no share to keep up');
    expect(doubleReads()).toHaveLength(1);
  });
});

describe('behaviour reports on the book (lane REC, REC-2)', () => {
  const reportCalls = () => fetchMock.mock.calls
    .filter(([url]) => String(url).includes('/api/pilot/coach/behaviour-observations'))
    .map(([url, init]) => ({ url: String(url), method: (init as RequestInit | undefined)?.method ?? 'GET' }));
  const anaReport = {
    observation_id: 'obs-1', athlete_id: 'ath-1', behaviour_label: 'Drops the right hand after the jab', polarity: 'occurrence',
    task_constraint: 'live', attribution_target: 'unresolved', attribution_certainty: 'uncertain', author_role: 'coach',
    observer_account_id: 'coach.login@example.org', supersedes_observation_id: null, note: '', observed_at: '2026-10-05T22:15:00.000Z',
  };

  test('nothing is read before an athlete is chosen', async () => {
    render(<CoachPassbookPage />);
    await act(async () => {});
    expect(reportCalls()).toEqual([]);
  });

  test('a loaded book reads that athlete\'s reports once, by GET, and shows them', async () => {
    behaviourAnswers['ath-1'] = { status: 200, body: { ok: true, observations: [anaReport] } };
    await open();
    expect(reportCalls()).toEqual([{ url: expect.stringMatching(/behaviour-observations\?athleteId=ath-1$/), method: 'GET' }]);
    const section = screen.getByRole('region', { name: 'Behaviour reports' });
    expect(section.textContent).toContain('Drops the right hand after the jab');
    expect(document.body.outerHTML).not.toContain('coach.login@example.org');
  });

  test('a book that is not loaded reads no reports', async () => {
    passbookResponses['ath-1'] = { status: 403, body: { error: 'Forbidden' } };
    await open();
    expect(reportCalls()).toEqual([]);
    expect(screen.queryByRole('region', { name: 'Behaviour reports' })).toBeNull();
  });

  test('the previous athlete\'s reports, still on their way, never show under the next athlete', async () => {
    behaviourAnswers['ath-1'] = { status: 200, body: { ok: true, observations: [anaReport] } };
    let release!: () => void;
    holdAnaReports = new Promise<void>((resolve) => { release = resolve; });
    await open();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    await act(async () => { release(); });
    expect(screen.getByRole('heading', { name: 'Ben Boxer' })).toBeTruthy();
    expect(reportCalls().map((call) => call.url.split('athleteId=')[1])).toEqual(['ath-1', 'ath-2']);
    expect(screen.getByRole('region', { name: 'Behaviour reports' }).textContent).toContain('No behaviour reports to show.');
    expect(document.body.textContent).not.toContain('Drops the right hand after the jab');
  });
});

describe('frustration responses on the book (lane FRUST-1c)', () => {
  const frustrationCalls = () => fetchMock.mock.calls
    .filter(([url]) => String(url).includes('/api/pilot/coach/frustration-responses'))
    .map(([url, init]) => ({ url: String(url), method: (init as RequestInit | undefined)?.method ?? 'GET' }));
  const words = [{ word: 'went_quiet', shown: 'Went quiet' }];
  const anaEntry = {
    entry_id: '00000000-0000-4000-8000-000000000001', athlete_id: 'ath-1', observed_on: '2026-12-01',
    set_off_by: 'Lost the round on points', response_word: 'went_quiet', response_note: null, back_to_work: null,
    author_name: 'Coach Rivera', own: true,
  };

  test('nothing is read before an athlete is chosen, or for a book that is not loaded', async () => {
    render(<CoachPassbookPage />);
    await act(async () => {});
    expect(frustrationCalls()).toEqual([]);
    passbookResponses['ath-1'] = { status: 403, body: { error: 'Forbidden' } };
    await act(async () => { fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } }); });
    expect(frustrationCalls()).toEqual([]);
    expect(screen.queryByRole('region', { name: 'Frustration responses' })).toBeNull();
  });

  test('a loaded book reads that athlete\'s entries once, by GET, and shows them', async () => {
    frustrationAnswers['ath-1'] = { status: 200, body: { ok: true, words, text_max: 500, entries: [anaEntry], more: false } };
    await open();
    expect(frustrationCalls()).toEqual([{ url: expect.stringMatching(/frustration-responses\?athleteId=ath-1$/), method: 'GET' }]);
    expect(screen.getByRole('region', { name: 'Frustration responses' }).textContent).toContain('Lost the round on points');
  });

  test('switching athlete drops the draft, and the previous athlete\'s late entries never show', async () => {
    frustrationAnswers['ath-1'] = { status: 200, body: { ok: true, words, text_max: 500, entries: [anaEntry], more: false } };
    frustrationAnswers['ath-2'] = { status: 200, body: { ok: true, words, text_max: 500, entries: [], more: false } };
    await open();
    fireEvent.change(screen.getByLabelText('What set it off'), { target: { value: 'A draft about the first athlete' } });
    let release!: () => void;
    holdAnaFrustration = new Promise<void>((resolve) => { release = resolve; });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    await act(async () => { release(); });
    expect(screen.getByRole('heading', { name: 'Ben Boxer' })).toBeTruthy();
    expect(frustrationCalls().map((call) => call.url.split('athleteId=')[1])).toEqual(['ath-1', 'ath-2']);
    const panel = screen.getByRole('region', { name: 'Frustration responses' });
    expect(panel.textContent).toContain('No frustration responses recorded yet.');
    expect(panel.textContent).not.toContain('Lost the round on points');
    expect((screen.getByLabelText('What set it off') as HTMLTextAreaElement).value).toBe('');
  });
});

describe('reset entries on the book (lane RESET-1c)', () => {
  const resetCalls = () => fetchMock.mock.calls
    .filter(([url]) => String(url).includes('/api/pilot/coach/reset-entries'))
    .map(([url, init]) => ({ url: String(url), method: (init as RequestInit | undefined)?.method ?? 'GET' }));
  const words = { setback: [{ word: 'mistake', shown: 'A mistake' }], reset_how: [{ word: 'breath', shown: 'A breath' }], back_on_task: [] };

  test('nothing is read before an athlete is chosen, or for a book that is not loaded', async () => {
    render(<CoachPassbookPage />);
    await act(async () => {});
    expect(resetCalls()).toEqual([]);
    passbookResponses['ath-1'] = { status: 403, body: { error: 'Forbidden' } };
    await act(async () => { fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } }); });
    expect(resetCalls()).toEqual([]);
    expect(screen.queryByRole('region', { name: 'Reset entries' })).toBeNull();
  });

  test('a loaded book reads that athlete\'s entries once, by GET, beside the frustration responses', async () => {
    resetAnswers['ath-1'] = { status: 200, body: { ok: true, words, text_max: 500, entries: [{
      entry_id: '00000000-0000-4000-8000-000000000001', athlete_id: 'ath-1', observed_on: '2026-12-01', setback: 'mistake',
      what_happened: 'Dropped the hands on the jab', reset_how: 'breath', reset_note: null, back_on_task: null, author_name: 'Coach Rivera', own: false,
    }], more: false } };
    await open();
    expect(resetCalls()).toEqual([{ url: expect.stringMatching(/reset-entries\?athleteId=ath-1$/), method: 'GET' }]);
    const panel = screen.getByRole('region', { name: 'Reset entries' });
    expect(panel.textContent).toContain('Dropped the hands on the jab');
    expect(screen.getByRole('region', { name: 'Frustration responses' })).toBeTruthy();
  });

  test('switching athlete drops the draft, and the previous athlete\'s late entries never show', async () => {
    const anaEntry = {
      entry_id: '00000000-0000-4000-8000-000000000001', athlete_id: 'ath-1', observed_on: '2026-12-01', setback: 'mistake',
      what_happened: 'Dropped the hands on the jab', reset_how: 'breath', reset_note: null, back_on_task: null, author_name: 'Coach Rivera', own: true,
    };
    resetAnswers['ath-1'] = { status: 200, body: { ok: true, words, text_max: 500, entries: [anaEntry], more: false } };
    resetAnswers['ath-2'] = { status: 200, body: { ok: true, words, text_max: 500, entries: [], more: false } };
    await open();
    fireEvent.change(screen.getByLabelText('How, in your words (optional)'), { target: { value: 'A draft about the first athlete' } });
    let release!: () => void;
    holdAnaReset = new Promise<void>((resolve) => { release = resolve; });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    await act(async () => { release(); });
    expect(screen.getByRole('heading', { name: 'Ben Boxer' })).toBeTruthy();
    expect(resetCalls().map((call) => call.url.split('athleteId=')[1])).toEqual(['ath-1', 'ath-2']);
    const panel = screen.getByRole('region', { name: 'Reset entries' });
    expect(panel.textContent).toContain('No reset entries recorded yet.');
    expect(panel.textContent).not.toContain('Dropped the hands on the jab');
    expect((screen.getByLabelText('How, in your words (optional)') as HTMLTextAreaElement).value).toBe('');
  });

  test('its controls are named apart from the frustration panel\'s', async () => {
    await open();
    expect(screen.getAllByRole('button', { name: 'Save entry' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Save reset entry' })).toHaveLength(1);
    expect(screen.getAllByLabelText('Day')).toHaveLength(1);
    expect(screen.getAllByLabelText('Day of the setback')).toHaveLength(1);
  });
});

describe('confidence entries on the book (lane CONF-1c)', () => {
  const confidenceCalls = () => fetchMock.mock.calls
    .filter(([url]) => String(url).includes('/api/pilot/coach/confidence-entries'))
    .map(([url, init]) => ({ url: String(url), method: (init as RequestInit | undefined)?.method ?? 'GET' }));
  const words = { moment: [{ word: 'before_sparring', shown: 'Before sparring' }], looked: [{ word: 'looked_unsure', shown: 'Looked unsure' }] };

  test('nothing is read before an athlete is chosen, or for a book that is not loaded', async () => {
    render(<CoachPassbookPage />);
    await act(async () => {});
    expect(confidenceCalls()).toEqual([]);
    passbookResponses['ath-1'] = { status: 403, body: { error: 'Forbidden' } };
    await act(async () => { fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } }); });
    expect(confidenceCalls()).toEqual([]);
    expect(screen.queryByRole('region', { name: 'Confidence entries' })).toBeNull();
  });

  test('a loaded book reads that athlete\'s entries once, by GET, beside the reset entries', async () => {
    confidenceAnswers['ath-1'] = { status: 200, body: { ok: true, words, text_max: 500, entries: [{
      entry_id: '00000000-0000-4000-8000-000000000001', athlete_id: 'ath-1', observed_on: '2026-12-01', moment: 'before_sparring',
      looked: 'looked_unsure', what_showed_it: 'Kept checking the door', context_note: null, author_name: 'Coach Rivera', own: false,
    }], more: false } };
    await open();
    expect(confidenceCalls()).toEqual([{ url: expect.stringMatching(/confidence-entries\?athleteId=ath-1$/), method: 'GET' }]);
    const panel = screen.getByRole('region', { name: 'Confidence entries' });
    expect(panel.textContent).toContain('Kept checking the door');
    expect(screen.getByRole('region', { name: 'Reset entries' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Frustration responses' })).toBeTruthy();
  });

  test('switching athlete drops the draft, and the previous athlete\'s late entries never show', async () => {
    const anaEntry = {
      entry_id: '00000000-0000-4000-8000-000000000001', athlete_id: 'ath-1', observed_on: '2026-12-01', moment: 'before_sparring',
      looked: 'looked_unsure', what_showed_it: 'Kept checking the door', context_note: null, author_name: 'Coach Rivera', own: true,
    };
    confidenceAnswers['ath-1'] = { status: 200, body: { ok: true, words, text_max: 500, entries: [anaEntry], more: false } };
    confidenceAnswers['ath-2'] = { status: 200, body: { ok: true, words, text_max: 500, entries: [], more: false } };
    await open();
    fireEvent.change(screen.getByLabelText('What was going on (optional)'), { target: { value: 'A draft about the first athlete' } });
    let release!: () => void;
    holdAnaConfidence = new Promise<void>((resolve) => { release = resolve; });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    await act(async () => { release(); });
    expect(screen.getByRole('heading', { name: 'Ben Boxer' })).toBeTruthy();
    expect(confidenceCalls().map((call) => call.url.split('athleteId=')[1])).toEqual(['ath-1', 'ath-2']);
    const panel = screen.getByRole('region', { name: 'Confidence entries' });
    expect(panel.textContent).toContain('No confidence entries recorded yet.');
    expect(panel.textContent).not.toContain('Kept checking the door');
    expect((screen.getByLabelText('What was going on (optional)') as HTMLTextAreaElement).value).toBe('');
  });

  test('its controls are named apart from the frustration and reset panels\'', async () => {
    await open();
    expect(screen.getAllByRole('button', { name: 'Save entry' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Save reset entry' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Save confidence entry' })).toHaveLength(1);
    expect(screen.getAllByLabelText('Day')).toHaveLength(1);
    expect(screen.getAllByLabelText('Day of the setback')).toHaveLength(1);
    expect(screen.getAllByLabelText('Day you saw it')).toHaveLength(1);
  });
});
