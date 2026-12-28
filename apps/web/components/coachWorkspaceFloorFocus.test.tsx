/**
 * @jest-environment jsdom
 */

/**
 * The floor view mounted in the coach workspace, fed by the workspace's own
 * reads. coachFloorFocus.test.tsx pins the view on its own (no fetch, Next
 * writes nothing); this pins the wiring: what the workspace hands it, and that
 * the one write it can reach is the same acknowledge the escalation panel sends.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { pressArmed } from '@/src/testing/pressArmed';

import CoachWorkspace from './CoachWorkspace';
import { openDrawersAsTheyAreDrawn, wearTheOldLook } from '@/src/testing/openDrawers';

openDrawersAsTheyAreDrawn();

function jsonResponse(body: unknown, init?: { ok?: boolean; status?: number }): Response {
  return {
    ok: init?.ok ?? true,
    status: init?.status ?? 200,
    json: async () => body,
  } as unknown as Response;
}

type Route = () => Response;

interface Routes {
  athletesList?: Route;
  readinessBoard?: Route;
  painReports?: Route;
  barrierReports?: Route;
  escalationsGet?: Route;
  attendanceToday?: Route;
  cards?: Route;
  escalationsPost?: (body: { action?: string; escalation_id?: string }) => Response;
}

/* Every default is a HEALTHY read that found nothing, the same defaults the
   workspace honesty suite uses, so a failure rendered here is a real signal. */
function installFetch(routes: Routes = {}): jest.Mock {
  const fetchMock = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/pilot/auth/session')) return jsonResponse({ authenticated: true, account_id: 'acct_coach_1' });
    if (url.includes('/api/pilot/athletes/list')) return routes.athletesList ? routes.athletesList() : jsonResponse({ items: [] });
    if (url.includes('/api/pilot/session-scripts/runs')) return jsonResponse({ run: null });
    if (url.includes('/api/pilot/scheduler')) return jsonResponse({ ok: true, classes: [] });
    if (url.includes('/api/pilot/coach/credentials')) return jsonResponse({ ok: true, items: [] });
    if (url.includes('/api/pilot/coach/attendance-today')) {
      if (routes.attendanceToday) return routes.attendanceToday();
      return jsonResponse({ ok: true, day: '2026-08-28', covered: ['ath_1'], marks: [] });
    }
    if (url.includes('/api/pilot/coach/development')) return jsonResponse({ ok: true, goals: [], activities: [] });
    if (url.includes('/api/pilot/coach/readiness-board')) {
      return routes.readinessBoard ? routes.readinessBoard() : jsonResponse({ items: [] });
    }
    if (url.includes('/api/pilot/sessions/list')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/floor-plans')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/shadow/review-projection')) return jsonResponse({ queue: [] });
    if (url.includes('/api/pilot/shadow/observation-projection')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/coach-reviews/list')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/announcements/get')) return jsonResponse({ ok: true, announcements: [] });
    if (url.includes('/api/pilot/coach/pain-reports')) {
      return routes.painReports
        ? routes.painReports()
        : jsonResponse({ ok: true, painReports: [], windowDays: 14, truncated: false });
    }
    if (url.includes('/api/pilot/coach/shared-session-notes')) return jsonResponse({ ok: true, sharedNotes: [], truncated: false });
    if (url.includes('/api/pilot/coach/barrier-reports')) {
      return routes.barrierReports ? routes.barrierReports() : jsonResponse({ ok: true, barrierReports: [], truncated: false });
    }
    if (url.includes('/api/pilot/coach/cards')) return routes.cards ? routes.cards() : jsonResponse({ items: [], workouts: [] });
    if (url.includes('/api/pilot/escalations')) {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string; escalation_id?: string };
        if (routes.escalationsPost) return routes.escalationsPost(body);
        throw new Error('Unexpected escalation write');
      }
      return routes.escalationsGet ? routes.escalationsGet() : jsonResponse({ ok: true, escalations: [] });
    }
    // Who is on the floor (CHALKBOARD-1 PR b3): a healthy read with nobody counted.
    if (url.includes('/api/pilot/on-the-floor/classes')) return jsonResponse({ ok: true, read_at: '2026-12-14T15:00:00.000Z', classes: [], rounds: [] });
    if (url.endsWith('/api/pilot/on-the-floor')) return jsonResponse({ ok: true, day: '2026-12-14', athletes: [] });
    throw new Error(`Unexpected fetch: ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function renderWorkspace(routes: Routes = {}): Promise<jest.Mock> {
  const fetchMock = installFetch(routes);
  await act(async () => {
    render(<CoachWorkspace />);
  });
  return fetchMock;
}

const floor = () => within(screen.getByRole('region', { name: 'The floor' }));
/* CHALKBOARD-1 PR b: the floor's list of readings is on the board, opened by "Today's readings" (or
   the Readings dial); the names in it go to the athlete's row as before. */
function readings() {
  if (!screen.queryByRole('region', { name: 'Readings' })) fireEvent.click(floor().getByRole('button', { name: "Today's readings" }));
  return within(screen.getByRole('region', { name: 'Readings' }));
}
const readingsDial = () => floor().getAllByLabelText(/^Readings: /)[0].getAttribute('aria-label');
/* The "Needs you now" pager is the home's strip since lane 6C7's 7b (it was the
   board's card): the item, Open, Acknowledge and Next are found there. */
const needs = () => within(screen.getByRole('region', { name: /^Needs you now/ }));

function escalation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    escalation_id: 'esc_1',
    athlete_id: 'ath_1',
    source_type: 'pain_report',
    severity: 'high',
    reason: 'Pain score 8 reported after sparring round.',
    status: 'open',
    created_at: '2026-08-14T18:00:00.000Z',
    ...overrides,
  };
}

const roster = () => jsonResponse({ items: [{ athlete_id: 'ath_1', full_name: 'Jordan P.' }] });

afterEach(() => {
  jest.restoreAllMocks();
});

test('an open escalation is first on the floor, and acknowledging it there sends the panel\'s own request', async () => {
  const posted: Array<{ action?: string; escalation_id?: string }> = [];
  const fetchMock = await renderWorkspace({
    athletesList: roster,
    escalationsGet: () => jsonResponse({ ok: true, escalations: [escalation()] }),
    escalationsPost: (body) => {
      posted.push(body);
      return jsonResponse({ ok: true, escalation: escalation({ status: 'acknowledged' }) });
    },
  });

  expect(needs().getByText('Needs you now · 1 of 1')).toBeTruthy();
  expect(needs().getByRole('heading', { name: 'Jordan P.' })).toBeTruthy();

  const before = fetchMock.mock.calls.length;
  fireEvent.click(needs().getByRole('button', { name: 'Open' }));
  expect(fetchMock.mock.calls.length).toBe(before);

  // Two presses, each its own event: inside one act() the first would not have armed it yet.
  pressArmed(needs().getByRole('button', { name: 'Acknowledge' }));
  await act(async () => {});

  expect(posted).toEqual([{ action: 'acknowledge', escalation_id: 'esc_1' }]);
  // Seen, so it leaves the floor's queue; the panel below still lists it.
  expect(needs().queryByText('Needs you now · 1 of 1')).toBeNull();
  expect(needs().getByRole('heading', { name: 'Nothing needs you right now' })).toBeTruthy();
});

test('a failed pain-report read is shown on the floor first, never as "nothing needs you"', async () => {
  await renderWorkspace({
    painReports: () => jsonResponse({ error: 'boom' }, { ok: false, status: 500 }),
  });

  expect(needs().queryByRole('heading', { name: 'Nothing needs you right now' })).toBeNull();
  expect(needs().getByRole('heading', { name: 'Could not be read' })).toBeTruthy();
  expect(document.querySelector('[data-focus-kind="feed"]')?.textContent).toContain('Pain reports');
});

test('a pain report the coach home cannot draw marks the pain feed failed, never "nothing needs you" (lane U2-6b-2)', async () => {
  await renderWorkspace({
    painReports: () => jsonResponse({
      ok: true, windowDays: 14, truncated: false,
      painReports: [{
        nearMissId: 'nm_9', athleteId: 'ath_9', athleteName: 'Casey R.', severity: 'moderate', painScore: 4,
        location: null, painType: null, observedAt: null, recordedAt: null, reporter: 'parent', note: null, reviewed: null,
      }],
    }),
  });

  expect(needs().queryByRole('heading', { name: 'Nothing needs you right now' })).toBeNull();
  expect(needs().getByRole('heading', { name: 'Could not be read' })).toBeTruthy();
  expect(document.querySelector('[data-focus-kind="feed"]')?.textContent).toContain('Pain reports');
  // The floor says it in the panel's own failed-read words.
  expect(needs().getByText(/Unable to load athlete pain reports/)).toBeTruthy();
  // ...and the strip's pain count is "?", never the one row it could draw (7b).
  expect(document.querySelector('[data-needs-count="pain"] [data-needs-count-value]')?.textContent).toBe('?');
  expect(screen.queryByText(/No athlete on your roster has reported pain/)).toBeNull();
});

test('a failed escalation read is shown on the floor first, ahead of any report', async () => {
  await renderWorkspace({
    escalationsGet: () => jsonResponse({ error: 'boom' }, { ok: false, status: 500 }),
  });

  expect(needs().queryByRole('heading', { name: 'Nothing needs you right now' })).toBeNull();
  expect(needs().getByRole('heading', { name: 'Could not be read' })).toBeTruthy();
  expect(document.querySelector('[data-focus-kind="feed"]')?.textContent).toContain('Safety escalations');
});

test('with every read healthy and empty, the floor says nothing has been reported', async () => {
  await renderWorkspace({ athletesList: roster });
  expect(needs().getByRole('heading', { name: 'Nothing needs you right now' })).toBeTruthy();
  expect(needs().getByText(/not that everyone is fine/)).toBeTruthy();
});

test('the coach home\'s pain list now reads every two minutes, so it says a report appears within two minutes (REREAD-1; was QJ = B, #2023)', async () => {
  await renderWorkspace();
  expect(
    await screen.findByText('No athlete on your roster has reported pain in the last 14 days. A report appears here within two minutes of an athlete sending it.'),
  ).toBeTruthy();
  expect(screen.queryByText(/Press Refresh to check for new reports/)).toBeNull();
});

// REREAD-1 (20B-F4, floor timer): the coach home reads the pain feed every two minutes while the
// tab is in view, and again on return, so a new report reaches it without a Refresh press.
describe('the coach home reads the pain feed on a timer (REREAD-1)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });
  const painReads = (mock: jest.Mock) => mock.mock.calls.filter(([url]) => String(url).includes('/api/pilot/coach/pain-reports')).length;

  test('a second read goes out after two minutes in view, and none while the tab is hidden', async () => {
    const fetchMock = await renderWorkspace();
    expect(painReads(fetchMock)).toBe(1);
    await act(async () => {
      jest.advanceTimersByTime(120_000);
    });
    expect(painReads(fetchMock)).toBe(2);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await act(async () => {
      jest.advanceTimersByTime(600_000);
    });
    expect(painReads(fetchMock)).toBe(2);
  });
});

test('an unvalidated GREEN reading shows as "Not validated" on the floor, never as a band', async () => {
    wearTheOldLook();
  await renderWorkspace({
    athletesList: roster,
    readinessBoard: () => jsonResponse({
      items: [
        {
          athlete_id: 'ath_1', status: 'GREEN', score: 8,
          measured_at: '2026-08-15T12:00:00.000Z',
          method: 'staff_entered_intake',
          reliability_status: 'UNVALIDATED - PPBF MUST ESTABLISH',
          validity_status: 'UNKNOWN',
        },
      ],
    }),
  });

  expect(readings().getByRole('button', { name: 'Jordan P.: readiness Not validated' })).toBeTruthy();
  expect(readings().queryByRole('button', { name: 'Jordan P.: readiness Green' })).toBeNull();
});

test('choosing an athlete on the floor reads nothing and opens nothing', async () => {
    wearTheOldLook();
  const fetchMock = await renderWorkspace({ athletesList: roster });
  const before = fetchMock.mock.calls.length;
  Element.prototype.scrollIntoView = jest.fn();

  fireEvent.click(readings().getByRole('button', { name: 'Jordan P.: readiness No reading' }));

  expect(fetchMock.mock.calls.length).toBe(before);
  expect(document.activeElement?.getAttribute('data-roster-athlete-id')).toBe('ath_1');
});

test('every open escalation, pain report and barrier report the panels hold is on the floor\'s count', async () => {
  await renderWorkspace({
    athletesList: roster,
    escalationsGet: () => jsonResponse({
      ok: true,
      escalations: [
        escalation(),
        escalation({ escalation_id: 'esc_2', athlete_id: 'ath_unknown', severity: 'critical' }),
        // Already seen: stays in the panel, leaves the floor's queue.
        escalation({ escalation_id: 'esc_3', status: 'acknowledged' }),
      ],
    }),
    painReports: () => jsonResponse({
      ok: true,
      windowDays: 14,
      truncated: false,
      painReports: [{
        nearMissId: 'nm_1', athleteId: 'ath_1', athleteName: 'Jordan P.', severity: 'moderate', painScore: 5,
        location: 'Left shoulder', painType: null, observedAt: null, recordedAt: '2026-08-14T18:00:00.000Z', reporter: 'athlete', note: null, reviewed: null,
      }],
    }),
    barrierReports: () => jsonResponse({
      ok: true,
      truncated: false,
      barrierReports: [{
        note_id: 'note-1', athlete_id: 'ath_1', athlete_name: 'Jordan P.', reporter_role: 'parent',
        note_type: 'transportation_barrier', note_text: 'We lost our ride on Tuesdays.', created_at: '2026-08-10T10:00:00.000Z',
      }],
    }),
  });

  expect(needs().getByText('Needs you now · 1 of 4')).toBeTruthy();
  // The strip's counts, one per list: two open escalations (the acknowledged one is not counted), one pain
  // report, one barrier report, and the cards read answered with nothing to verify.
  const value = (key: string) =>
    document.querySelector(`[data-needs-count="${key}"] [data-needs-count-value]`)?.textContent;
  expect([value('escalations'), value('pain'), value('barrier'), value('cards')]).toEqual(['2', '1', '1', '0']);
  // Safety first: the open escalations lead, in the order the server sent them.
  expect(needs().getByRole('heading', { name: 'Jordan P.' })).toBeTruthy();
  fireEvent.click(needs().getByRole('button', { name: 'Next →' }));
  expect(needs().getByRole('heading', { name: 'Athlete ID ath_unknown' })).toBeTruthy();
  fireEvent.click(needs().getByRole('button', { name: 'Next →' }));
  expect(needs().getByText('Pain report')).toBeTruthy();
  fireEvent.click(needs().getByRole('button', { name: 'Next →' }));
  expect(needs().getByText('Family barrier report')).toBeTruthy();
});

/* ONE PLACE PER ACTION (Jason 2026-10-03, option A). On the Dashboard every
   report action is on the board and nowhere else, and the full lists below it
   stay complete -- acknowledged rows included -- so nothing a coach could see
   before is lost. Off the Dashboard the board is absent and the lists keep
   their own buttons, so the actions are never unreachable. */
test('on the Dashboard each report action is on the strip only, and the full lists stay complete below it', async () => {
  await renderWorkspace({
    athletesList: roster,
    escalationsGet: () => jsonResponse({
      ok: true,
      escalations: [
        escalation(),
        escalation({ escalation_id: 'esc_2', athlete_id: 'ath_unknown', severity: 'critical', reason: 'Second open one.' }),
        escalation({ escalation_id: 'esc_3', status: 'acknowledged', reason: 'Already seen.' }),
      ],
    }),
    painReports: () => jsonResponse({
      ok: true,
      windowDays: 14,
      truncated: false,
      painReports: [{
        nearMissId: 'nm_1', athleteId: 'ath_1', athleteName: 'Jordan P.', severity: 'moderate', painScore: 5,
        location: 'Left shoulder', painType: null, observedAt: null, recordedAt: '2026-08-14T18:00:00.000Z', reporter: 'athlete', note: null, reviewed: null,
      }],
    }),
    barrierReports: () => jsonResponse({
      ok: true,
      truncated: false,
      barrierReports: [{
        note_id: 'note-1', athlete_id: 'ath_1', athlete_name: 'Jordan P.', reporter_role: 'parent',
        note_type: 'transportation_barrier', note_text: 'We lost our ride on Tuesdays.', created_at: '2026-08-10T10:00:00.000Z',
      }],
    }),
  });

  // The full lists: every escalation, open and acknowledged, every report.
  expect(screen.getByRole('heading', { name: 'Athlete Pain Reports' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Safety Escalations' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Family Barrier Reports' })).toBeTruthy();
  expect(screen.getByText('Pain score 8 reported after sparring round.')).toBeTruthy();
  expect(screen.getByText('Second open one.')).toBeTruthy();
  expect(screen.getByText('Already seen.')).toBeTruthy();
  expect(screen.getAllByText(/Acknowledge it from Needs You Now/)).toHaveLength(2);
  expect(screen.getByText('Left shoulder')).toBeTruthy();
  expect(screen.getByText('We lost our ride on Tuesdays.')).toBeTruthy();

  // No action below the strip: none until the coach opens an item on it.
  expect(screen.queryAllByRole('button', { name: 'Acknowledge' })).toHaveLength(0);
  expect(screen.queryAllByRole('link', { name: /record what you did/i })).toHaveLength(0);
  expect(screen.queryAllByRole('link', { name: /Post to the Family's Page/ })).toHaveLength(0);

  // Each one, opened on the strip, is there exactly once on the page.
  fireEvent.click(needs().getByRole('button', { name: 'Open' }));
  expect(screen.getAllByRole('button', { name: 'Acknowledge' })).toHaveLength(1);
  fireEvent.click(needs().getByRole('button', { name: 'Next →' }));
  fireEvent.click(needs().getByRole('button', { name: 'Next →' }));
  fireEvent.click(needs().getByRole('button', { name: 'Open' }));
  expect(screen.getAllByRole('link', { name: /record what you did/i })).toHaveLength(1);
  fireEvent.click(needs().getByRole('button', { name: 'Next →' }));
  fireEvent.click(needs().getByRole('button', { name: 'Open' }));
  expect(screen.getAllByRole('link', { name: /Post to the Family's Page/ })).toHaveLength(1);

  // Off the Dashboard the strip and the board are gone and the lists carry the actions.
  fireEvent.click(screen.getByRole('button', { name: /^Goals/ }));
  expect(screen.queryByRole('region', { name: 'The floor' })).toBeNull();
  expect(screen.queryByRole('region', { name: /^Needs you now/ })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Acknowledge' })).toHaveLength(2);
  expect(screen.getAllByRole('link', { name: /record what you did/i })).toHaveLength(1);
  expect(screen.getAllByRole('link', { name: /Post to the Family's Page/ })).toHaveLength(1);

  // F-042: the reply hint names the panel by its heading on the Decision
  // Loop; nothing there is called Message Home.
  expect(screen.getAllByText("Answer the family through Post to the Family's Page on the Decision Loop.").length).toBeGreaterThan(0);
  expect(screen.queryAllByText(/Message Home/)).toHaveLength(0);
});

test('a live-run read that failed is said on the board, never "no session", and offers no start', async () => {
  installFetch();
  const base = global.fetch as jest.Mock;
  const fetchMock = jest.fn(async (input: unknown, init?: RequestInit) => {
    if (String(input).includes('/api/pilot/session-scripts/runs')) return jsonResponse({ error: 'boom' }, { ok: false, status: 500 });
    return base(input, init);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  await act(async () => {
    render(<CoachWorkspace />);
  });

  expect(floor().getByText(/Whether a session is running could not be read\./)).toBeTruthy();
  expect(floor().queryByRole('button', { name: 'Start or pick a session' })).toBeNull();
  expect(floor().getByRole('link', { name: 'Open Session Plans' })).toBeTruthy();
});

/* CF-05 then CF-06 (lane U1, then lane 6C7's 7a-1; Overwatch Q5 = A on #2043). The Group /
   One-on-One toggle switched only the Floor tab's code-written block template. The tab and the
   template are gone, so the toggle is gone everywhere, and the board no longer points at a tab
   that does not exist. */
test('neither the board nor any tab offers a Group / One-on-One toggle, and there is no Floor tab', async () => {
  await renderWorkspace();
  expect(floor().queryByRole('button', { name: /One-on-One/ })).toBeNull();
  expect(floor().queryByText(/block templates are on the Floor tab/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Floor' })).toBeNull();

  // Off the Dashboard, where the toggle used to stand above the tab row.
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Goals' }));
  });
  expect(screen.queryByRole('button', { name: /template$/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /One-on-One/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /Mode$/ })).toBeNull();
});

test('a readiness feed that failed shows the readings dial as unread, never 0 of N', async () => {
    wearTheOldLook();
  await renderWorkspace({
    athletesList: roster,
    readinessBoard: () => jsonResponse({ error: 'boom' }, { ok: false, status: 500 }),
  });
  expect(readingsDial()).toBe('Readings: could not be read. Readiness not read.');
});

test('acknowledging two escalations in a row takes two deliberate taps on two opened items', async () => {
  const posted: Array<{ action?: string; escalation_id?: string }> = [];
  await renderWorkspace({
    athletesList: roster,
    escalationsGet: () => jsonResponse({
      ok: true,
      escalations: [escalation(), escalation({ escalation_id: 'esc_2', athlete_id: 'ath_unknown' })],
    }),
    escalationsPost: (body) => {
      posted.push(body);
      return jsonResponse({ ok: true, escalation: escalation({ escalation_id: body.escalation_id, status: 'acknowledged' }) });
    },
  });

  fireEvent.click(needs().getByRole('button', { name: 'Open' }));
  // Two presses, each its own event: inside one act() the first would not have armed it yet.
  pressArmed(needs().getByRole('button', { name: 'Acknowledge' }));
  await act(async () => {});
  expect(posted).toEqual([{ action: 'acknowledge', escalation_id: 'esc_1' }]);
  // The second child's escalation is now in place -- closed, no Acknowledge under the coach's finger.
  expect(needs().getByRole('heading', { name: 'Athlete ID ath_unknown' })).toBeTruthy();
  expect(needs().queryByRole('button', { name: 'Acknowledge' })).toBeNull();
  expect(needs().getByText(/Acknowledged: Jordan P\./)).toBeTruthy();

  fireEvent.click(needs().getByRole('button', { name: 'Open' }));
  // Two presses, each its own event: inside one act() the first would not have armed it yet.
  pressArmed(needs().getByRole('button', { name: 'Acknowledge' }));
  await act(async () => {});
  expect(posted).toEqual([
    { action: 'acknowledge', escalation_id: 'esc_1' },
    { action: 'acknowledge', escalation_id: 'esc_2' },
  ]);
});

test('an athlete the register says this coach does not cover is marked "Not your athlete" on the floor too', async () => {
  await renderWorkspace({
    athletesList: () => jsonResponse({ items: [
      { athlete_id: 'ath_1', full_name: 'Jordan P.' },
      { athlete_id: 'ath_2', full_name: 'Casey R.' },
    ] }),
  });
  const casey = floor().getByRole('button', { name: /^Casey R\./ });
  expect(casey.textContent).toContain('Not your athlete');
  const jordan = floor().getByRole('button', { name: /^Jordan P\./ });
  expect(jordan.textContent).not.toContain('Not your athlete');
});

/* Issue #1480 PR B: a coach's register now covers the whole gym, so `covered`
   no longer says whose athlete is whose. The route sends the coach's own
   athletes as `mine`, and the floor marks the rest "Not your athlete". */
test('with the whole gym covered, an athlete outside the coach own set (`mine`) is still "Not your athlete"', async () => {
    wearTheOldLook();
  await renderWorkspace({
    athletesList: () => jsonResponse({ items: [
      { athlete_id: 'ath_1', full_name: 'Jordan P.' },
      { athlete_id: 'ath_2', full_name: 'Casey R.' },
    ] }),
    attendanceToday: () => jsonResponse({
      ok: true, day: '2026-08-28', covered: ['ath_1', 'ath_2'], mine: ['ath_1'], marks: [],
    }),
  });
  const casey = readings().getByRole('button', { name: /^Casey R\./ });
  expect(casey.textContent).toContain('Not your athlete');
  const jordan = readings().getByRole('button', { name: /^Jordan P\./ });
  expect(jordan.textContent).not.toContain('Not your athlete');
});

test('with no `mine` (an organization admin), nobody on a covered register is "Not your athlete"', async () => {
  await renderWorkspace({
    athletesList: () => jsonResponse({ items: [
      { athlete_id: 'ath_1', full_name: 'Jordan P.' },
      { athlete_id: 'ath_2', full_name: 'Casey R.' },
    ] }),
    attendanceToday: () => jsonResponse({ ok: true, day: '2026-08-28', covered: ['ath_1', 'ath_2'], marks: [] }),
  });
  expect(floor().getByRole('button', { name: /^Casey R\./ }).textContent).not.toContain('Not your athlete');
  expect(floor().getByRole('button', { name: /^Jordan P\./ }).textContent).not.toContain('Not your athlete');
});

test('the floor shows a pain report as its number only (#1528)', async () => {
  await renderWorkspace({
    athletesList: roster,
    painReports: () => jsonResponse({
      ok: true,
      windowDays: 14,
      truncated: false,
      painReports: [{
        nearMissId: 'nm_1', athleteId: 'ath_1', athleteName: 'Jordan P.', severity: 'high', painScore: 6,
        location: 'Left shoulder', painType: null, observedAt: null, recordedAt: '2026-08-14T18:00:00.000Z', reporter: 'athlete', note: null, reviewed: null,
      }],
    }),
  });
  const badge = needs().getByText('6/10');
  expect(badge.closest('.coach-floor-focus__badge')).not.toBeNull();
  expect(needs().queryByText(/\bhigh\b/i)).toBeNull();
});

test('an athlete who checked in today reads as a fresh reading on the tile and the chip (F-040)', async () => {
    wearTheOldLook();
  // The board's items come from staff intake scores; this athlete has none,
  // only their own check-in for today, which the board now names.
  await renderWorkspace({
    athletesList: roster,
    readinessBoard: () => jsonResponse({ items: [], checked_in_today: ['ath_1'] }),
  });
  expect(readingsDial()).toBe('Readings: 1 of 1. fresh check-ins.');
  expect(readings().getByRole('button', { name: 'Jordan P.: readiness Checked in' })).toBeTruthy();
});

test('without a check-in today the athlete still has no reading', async () => {
    wearTheOldLook();
  await renderWorkspace({
    athletesList: roster,
    readinessBoard: () => jsonResponse({ items: [], checked_in_today: [] }),
  });
  expect(readingsDial()).toBe('Readings: 0 of 1. fresh check-ins.');
  expect(readings().getByRole('button', { name: 'Jordan P.: readiness No reading' })).toBeTruthy();
});

test('a check-in today keeps the Readiness Alerts tile from saying there are no fresh check-ins (F-040)', async () => {
  await renderWorkspace({
    athletesList: roster,
    readinessBoard: () => jsonResponse({ items: [], checked_in_today: ['ath_1'] }),
  });
  expect(screen.queryByText(/No fresh readiness check-ins/)).toBeNull();
  expect(screen.getByText(/0 to adjust the plan, 0 to check in with, 1 not tracked/)).toBeTruthy();
});

// F-057. The roster answer carries active_flag; the workspace dropped it, so an
// athlete an admin marked inactive looked like everyone else on the floor.
test('an athlete an admin marked inactive is marked on the floor roster, and is still listed', async () => {
    wearTheOldLook();
  await renderWorkspace({
    athletesList: () => jsonResponse({
      items: [
        { athlete_id: 'ath_1', full_name: 'Jordan P.', active_flag: true },
        { athlete_id: 'ath_2', full_name: 'Sam T.', active_flag: false },
      ],
    }),
  });

  expect(readings().getByRole('button', { name: /^Sam T\. \(inactive\)/ })).toBeTruthy();
  expect(readings().getByRole('button', { name: /^Jordan P\.: readiness/ })).toBeTruthy();
  expect(readings().getAllByText('Inactive')).toHaveLength(1);
});

/* LANE 6C7 7b: the home's Needs You Now strip. */
describe('the Needs You Now strip on the coach home (7b)', () => {
  const countValue = (key: string) =>
    document.querySelector(`[data-needs-count="${key}"] [data-needs-count-value]`)?.textContent;
  const countText = (key: string) => document.querySelector(`[data-needs-count="${key}"]`)?.textContent ?? '';

  test('cards to verify counts the completions waiting on the coach, from the route Cards uses, and opens Cards', async () => {
    const fetchMock = await renderWorkspace({
      cards: () => jsonResponse({
        items: [
          { cards: [{ completions: [{ verification_status: 'pending' }, { verification_status: 'verified' }] }] },
          { cards: [{ completions: [{ verification_status: 'pending' }] }, { completions: [] }] },
        ],
        workouts: [],
      }),
    });
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/pilot/coach/cards'))).toBe(true);
    expect(countValue('cards')).toBe('2');
    expect(document.querySelector('[data-needs-count="cards"]')?.getAttribute('href')).toBe('/coach/cards');
  });

  test.each([
    ['a failed read', () => jsonResponse({ error: 'boom' }, { ok: false, status: 500 })],
    ['a refused read', () => jsonResponse({ error: 'forbidden' }, { ok: false, status: 403 })],
    ['a body without the list', () => jsonResponse({ workouts: [] })],
  ])('%s of the cards is "?" and "not checked", never 0', async (_name, cards) => {
    await renderWorkspace({ cards });
    expect(countValue('cards')).toBe('?');
    expect(countText('cards')).toContain('not checked');
    // ...and the all-clear does not say nothing needs the coach.
    expect(screen.queryByRole('heading', { name: 'Nothing needs you right now' })).toBeNull();
  });

  test('a failed barrier read makes its count "?", never 0', async () => {
    await renderWorkspace({ barrierReports: () => jsonResponse({ error: 'boom' }, { ok: false, status: 500 }) });
    expect(countValue('barrier')).toBe('?');
    expect(countText('barrier')).toContain('not checked');
  });

  test('a failed pain read makes its count "?", never 0', async () => {
    await renderWorkspace({ painReports: () => jsonResponse({ error: 'boom' }, { ok: false, status: 500 }) });
    expect(countValue('pain')).toBe('?');
    expect(countText('pain')).toContain('not checked');
  });

  test('a failed escalation read makes its count "?", never 0', async () => {
    await renderWorkspace({ escalationsGet: () => jsonResponse({ error: 'boom' }, { ok: false, status: 500 }) });
    expect(countValue('escalations')).toBe('?');
    expect(countText('escalations')).toContain('not checked');
  });

  test('the strip sits under the tab row and above the floor board and every list; each count opens a list that is on the page', async () => {
    wearTheOldLook();
    await renderWorkspace({ athletesList: roster });
    const strip = screen.getByRole('region', { name: /^Needs you now/ });
    const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(screen.getByRole('button', { name: /^Dashboard/ }), strip)).toBe(true);
    expect(follows(strip, screen.getByRole('region', { name: 'The floor' }))).toBe(true);
    expect(follows(strip, screen.getByRole('heading', { name: 'Athlete Pain Reports' }))).toBe(true);
    for (const key of ['escalations', 'pain', 'barrier']) {
      const href = document.querySelector(`[data-needs-count="${key}"]`)?.getAttribute('href') ?? '';
      expect(href.startsWith('#')).toBe(true);
      expect(document.getElementById(href.slice(1))).not.toBeNull();
    }
    // The pain count opens the pain list itself.
    expect(document.getElementById('coach-dashboard-details')?.textContent).toContain('Athlete Pain Reports');
  });

  test('the escalation list points at the strip, not at the floor board, for its Acknowledge', async () => {
    await renderWorkspace({
      athletesList: roster,
      escalationsGet: () => jsonResponse({ ok: true, escalations: [escalation()] }),
    });
    expect(screen.getByText('Open. Acknowledge it from Needs You Now at the top of the page.')).toBeTruthy();
    expect(screen.queryByText(/on the floor board above/)).toBeNull();
  });
});
