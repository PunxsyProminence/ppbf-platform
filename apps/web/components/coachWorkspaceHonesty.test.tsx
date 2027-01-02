/**
 * @jest-environment jsdom
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { GYM_TIME_ZONE, formatGymDateNumeric, formatGymTimeOfDay } from '@/src/lib/gymTime';
import { armOnly, pressArmed } from '@/src/testing/pressArmed';

import type { AnnouncementItem } from './AnnouncementBanner';
import CoachWorkspace from './CoachWorkspace';
import { BUILDING } from './buildingMap';
import { openDrawersAsTheyAreDrawn, wearTheOldLook } from '@/src/testing/openDrawers';

/** Every sound asked for, in order. A sound goes with an answer that it went through, never with the tap. */
const mockSounds: string[] = [];
jest.mock('@/components/useGymSound', () => ({
  ...jest.requireActual('@/components/useGymSound'),
  playGymSound: (voice: string) => { mockSounds.push(voice); return true; },
}));
beforeEach(() => { mockSounds.length = 0; });

openDrawersAsTheyAreDrawn();

// The floor view at the top of the dashboard repeats names and reports that
// the panels below also show, which would make every query here ambiguous. It
// is props-only and reads nothing (coachFloorFocus.test.tsx pins that), and
// coachWorkspaceFloorFocus.test.tsx covers it mounted in this workspace, so
// these tests keep to the panels by leaving it out.
jest.mock('./CoachFloorFocus', () => ({ __esModule: true, default: () => null }));
// The Needs You Now strip (lane 6C7 7b) is the board's old card, moved: it pages
// through the same reports, so it is left out for the same reason.
// coachNeedsYouStrip.test.tsx pins it on its own and coachWorkspaceFloorFocus.test.tsx
// mounted in this workspace.
jest.mock('./CoachNeedsYouStrip', () => ({ __esModule: true, default: () => null }));

interface RouteResponses {
  liveRunMarks?: () => Response;
  floorPlans?: () => Promise<Response>;
  reviewProjection?: (signal?: AbortSignal | null) => Promise<Response>;
  observationProjection?: () => Promise<Response>;
  coachReviews?: () => Promise<Response>;
  announcements?: () => Promise<Response>;
  intakeReviewAction?: (body: { intake_case_id?: string; action?: string }, signal?: AbortSignal | null) => Promise<Response>;
  painReports?: () => Promise<Response>;
  barrierReports?: () => Promise<Response>;
  athletesList?: () => Promise<Response> | Response;
  readinessBoard?: () => Promise<Response> | Response;
  sessionsList?: (athleteId: string) => Promise<Response> | Response;
  coachReviewsList?: (sessionId: string) => Promise<Response> | Response;
  escalationsGet?: () => Promise<Response> | Response;
  escalationsPost?: (body: { action?: string; escalation_id?: string }) => Promise<Response> | Response;
  liveRun?: () => Promise<Response> | Response;
  scheduler?: () => Promise<Response> | Response;
  credentials?: () => Promise<Response> | Response;
  development?: () => Promise<Response> | Response;
  attendanceToday?: () => Promise<Response> | Response;
}

function announcement(overrides: Partial<AnnouncementItem> = {}): AnnouncementItem {
  return {
    announcement_id: 'ann_1',
    message: 'Lock the room in before the first bell.',
    author_name: 'Coach J.',
    author_role: 'coach',
    created_at: '2026-07-30T12:00:00.000Z',
    placement: 'coach_workspace',
    kind: 'motivation',
    active: true,
    starts_at: null,
    ends_at: null,
    ...overrides,
  };
}

function jsonResponse(body: unknown, init?: { ok?: boolean; status?: number }): Response {
  return {
    ok: init?.ok ?? true,
    status: init?.status ?? 200,
    json: async () => body,
  } as unknown as Response;
}

function installFetch(routes: RouteResponses = {}): jest.Mock {
  const fetchMock = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);

    if (url.includes('/api/pilot/auth/session')) {
      return jsonResponse({ authenticated: true, account_id: 'acct_coach_1' });
    }
    if (url.includes('/api/pilot/athletes/list')) {
      return routes.athletesList ? routes.athletesList() : jsonResponse({ items: [] });
    }
    // { run: null } is the route's own success shape for "you have nothing
    // running" -- not a 404 -- so the default here is a HEALTHY read of an
    // idle coach, which is what makes an 'unavailable' rendering in these
    // tests a real signal rather than a mock artefact.
    // Who the coach marked here in the live run (F-067): its own read, by run id.
    if (url.includes('/api/pilot/session-scripts/runs/') && url.endsWith('/athletes')) {
      return routes.liveRunMarks ? routes.liveRunMarks() : jsonResponse({ present: [], gym: [] });
    }
    if (url.includes('/api/pilot/session-scripts/runs')) {
      return routes.liveRun ? routes.liveRun() : jsonResponse({ run: null });
    }
    if (url.includes('/api/pilot/scheduler')) {
      return routes.scheduler ? routes.scheduler() : jsonResponse({ ok: true, classes: [] });
    }
    if (url.includes('/api/pilot/coach/credentials')) {
      return routes.credentials ? routes.credentials() : jsonResponse({ ok: true, items: [] });
    }
    // Default: a HEALTHY read of a coach who has written nothing down yet.
    // That matters for the same reason the live-run default does -- it makes
    // an 'unavailable' rendering in these tests a real signal rather than an
    // unstubbed-fetch artefact.
    if (url.includes('/api/pilot/coach/attendance-today')) {
      // Default is a HEALTHY read that found no marks -- an unregistered gym,
      // which is the ordinary state before class. That makes an 'Unavailable'
      // rendering in these tests a real signal rather than a mock artefact.
      return routes.attendanceToday
        ? routes.attendanceToday()
        : jsonResponse({ ok: true, day: '2026-08-28', covered: ['ath_1', 'ath_2'], marks: [] });
    }
    // Who is on a hold or a restriction: HEALTHY, nobody, for the same reason as the reads around it.
    if (url.endsWith('/api/pilot/coach/safety-tags')) return jsonResponse({ held: [], restricted: [], covered: ['ath_1', 'ath_2'] });
    if (url.includes('/api/pilot/on-the-floor/classes')) {
      // The classes and rounds above the line's names (lane W4-3, FN-4b): HEALTHY, as below.
      return jsonResponse({ ok: true, read_at: '2026-08-28T16:00:00.000Z', classes: [], rounds: [] });
    }
    if (url.includes('/api/pilot/on-the-floor')) {
      // The "on the floor now" line (lane W4-3, FN-3). Default is a HEALTHY read
      // with nobody counted, for the same reason as the reads above: a "could
      // not be checked" rendering in these tests must come from the read a test
      // breaks on purpose, not from an unstubbed fetch.
      return jsonResponse({ ok: true, day: '2026-08-28', athletes: [] });
    }
    if (url.includes('/api/pilot/coach/development')) {
      return routes.development
        ? routes.development()
        : jsonResponse({ ok: true, goals: [], activities: [] });
    }
    if (url.includes('/api/pilot/coach/readiness-board')) {
      // Default: a healthy feed with no fresh check-ins -- everyone UNKNOWN.
      return routes.readinessBoard ? routes.readinessBoard() : jsonResponse({ items: [] });
    }
    if (url.includes('/api/pilot/sessions/list')) {
      const athleteId = new URL(url, 'http://localhost').searchParams.get('athlete_id') ?? '';
      return routes.sessionsList ? routes.sessionsList(athleteId) : jsonResponse({ items: [] });
    }
    if (url.includes('/api/pilot/floor-plans')) {
      return routes.floorPlans ? routes.floorPlans() : jsonResponse({ items: [] });
    }
    if (url.includes('/api/pilot/shadow/review-projection')) {
      return routes.reviewProjection ? routes.reviewProjection(init?.signal) : jsonResponse({ queue: [] });
    }
    if (url.includes('/api/pilot/shadow/observation-projection')) {
      return routes.observationProjection ? routes.observationProjection() : jsonResponse({ items: [] });
    }
    if (url.includes('/api/pilot/coach-reviews/list')) {
      const sessionId = new URL(url, 'http://localhost').searchParams.get('session_id') ?? '';
      return routes.coachReviewsList ? routes.coachReviewsList(sessionId) : jsonResponse({ items: [] });
    }
    if (url.includes('/api/pilot/coach-reviews')) {
      return routes.coachReviews ? routes.coachReviews() : jsonResponse({ ok: true });
    }
    if (url.includes('/api/pilot/announcements/get')) {
      return routes.announcements ? routes.announcements() : jsonResponse({ ok: true, announcements: [] });
    }
    if (url.includes('/api/pilot/coach/pain-reports')) {
      return routes.painReports ? routes.painReports() : jsonResponse({ ok: true, painReports: [], windowDays: 14, truncated: false });
    }
    if (url.includes('/api/pilot/coach/shared-session-notes')) return jsonResponse({ ok: true, sharedNotes: [], truncated: false });
    if (url.includes('/api/pilot/coach/barrier-reports')) {
      return routes.barrierReports ? routes.barrierReports() : jsonResponse({ ok: true, barrierReports: [], truncated: false });
    }
    if (url.includes('/api/pilot/escalations')) {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string; escalation_id?: string };
        if (routes.escalationsPost) return routes.escalationsPost(body);
        return jsonResponse({ ok: true, escalation: { escalation_id: body.escalation_id, status: 'acknowledged' } });
      }
      return routes.escalationsGet ? routes.escalationsGet() : jsonResponse({ ok: true, escalations: [] });
    }
    if (url.includes('/api/pilot/intake/review-action')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { intake_case_id?: string; action?: string };
      if (routes.intakeReviewAction) return routes.intakeReviewAction(body, init?.signal);
      const status = body.action === 'approve' ? 'approved' : 'rejected';
      return jsonResponse({ ok: true, intake_case_id: body.intake_case_id, status });
    }

    throw new Error(`Unexpected fetch: ${url}`);
  });

  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function renderWorkspace(routes: RouteResponses = {}): Promise<jest.Mock> {
  const fetchMock = installFetch(routes);
  await act(async () => {
    render(<CoachWorkspace />);
  });
  return fetchMock;
}

// A tab carrying a pending-count badge (see StatusBadge in CoachWorkspace.tsx)
// has that count in its accessible name too -- "Tasks 3 pending", not just
// "Tasks" -- so this matches on the label as a prefix rather than requiring
// an exact string that only holds when the queue happens to be empty.
function openTab(label: string): void {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${label}\\b`) }));
}

afterEach(() => {
  jest.restoreAllMocks();
});

/** A pilot.sessions row as GET /api/pilot/sessions/list returns it. */
function sessionRow(sessionId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: sessionId,
    athlete_id: 'ath_1',
    date: '2026-08-10',
    rpe: 6,
    notes: 'Worked angles off the jab.',
    completed_flag: true,
    created_at: '2026-08-10T18:00:00.000Z',
    updated_at: '2026-08-10T19:00:00.000Z',
    ...overrides,
  };
}

/** Selects an athlete on the review picker and waits for the session list. */
async function pickReviewAthlete(athleteId: string): Promise<void> {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: athleteId } });
  });
}

/**
 * A staff credential row as GET /api/pilot/coach/credentials returns it.
 * `band` is the SERVER's derivation (deriveCredentialBand), which is why these
 * fixtures set it explicitly rather than letting the component infer one --
 * a second derivation on the client is the thing these tests exist to keep out.
 */
function credentialRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    clearance_type_id: 'clr_safesport',
    name: 'SafeSport Training',
    issuing_authority: 'U.S. Center for SafeSport',
    validity_months: 12,
    status: 'current',
    band: 'current',
    issued_on: '2026-02-01',
    expires_on: '2027-02-01',
    verification_note: null,
    has_document: true,
    ...overrides,
  };
}

/** A live run as GET /api/pilot/session-scripts/runs returns it in `run`. */
function liveRunRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    run_id: 'run_1',
    script_id: 'scr_1',
    script_version: 3,
    activity_id: null,
    delivered_by_account_id: 'acct_coach_1',
    delivered_on: '2026-08-28',
    athletes_present: 11,
    run_state: 'in_progress',
    started_at: '2026-08-28T22:00:00.000Z',
    ended_at: null,
    current_block_id: 'blk_2',
    paused_at: null,
    paused_seconds: 0,
    elapsed_seconds: 1530,
    is_paused: false,
    ...overrides,
  };
}

/**
 * Midday at the gym, on whatever day it is there right now.
 *
 * `now + 1 hour` -- what this fixture used -- is the gym's TOMORROW for the
 * last hour of every gym day. The dashboard filters classes to the gym's own
 * calendar day, so between 11pm and midnight Eastern the "class scheduled
 * today" was scheduled for tomorrow and the two tests below failed. Not a
 * flake and not a race: a one-hour window, every day, in which the suite is
 * red for a reason that has nothing to do with the code under test.
 *
 * Anchoring to midday keeps the fixture RELATIVE -- which is the reason it
 * was built from the clock in the first place, and still right, since a
 * frozen literal would drift out of "today" tomorrow -- while putting it
 * twelve hours from either boundary. The shift is computed in the gym's zone
 * from the same constant gymDayIso() uses, so the fixture and the filter
 * cannot disagree about which day it is.
 */
function gymMiddayToday(): Date {
  const now = new Date();
  const gymHour = Number(new Intl.DateTimeFormat('en-US', {
    timeZone: GYM_TIME_ZONE,
    hour: 'numeric',
    hour12: false,
  }).format(now));
  return new Date(now.getTime() + (12 - gymHour) * 60 * 60 * 1000);
}

/**
 * A scheduled class starting around midday TODAY at the gym, as
 * GET /api/pilot/scheduler returns it in `classes`.
 *
 * Built from the current instant rather than a frozen literal because the
 * dashboard filters to the gym's own calendar day; a fixed date would make
 * this suite pass on one day and fail on the next.
 */
function classToday(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  // Anchored to NOW. It used to be now + 1h, and that made the suite depend on
  // what time of day it ran.
  //
  // CoachWorkspace keeps only classes whose gym-date equals today's -- it
  // filters on formatGymDateNumeric, and GYM_TIME_ZONE is America/New_York.
  // A class an hour in the future is TOMORROW's class during the last hour
  // before gym midnight, so the panel correctly rendered "No class is
  // scheduled for you today" and these assertions failed -- every night
  // between 23:00 and 00:00 New York, and passed the other twenty-three hours.
  //
  // That is what turned main red on 2026-08-29: 74d81b0 went green at 22:58 NY
  // and the very same code failed at 23:07 NY, with nothing changed in between
  // but the clock.
  //
  // Any FIXED offset from now can cross the boundary -- a positive one at
  // 23:59, a negative one at 00:01 -- so the offset has to be computed from
  // where in the gym's day we actually are. gymMiddayToday() does that,
  // landing twelve hours from either edge. Cases that need a different day
  // override start_at outright, the way "a class on another day" does.
  //
  // TWO LANES FIXED THIS FLAKE AT ONCE and a merge kept both of their `start`
  // lines, which is what took main red on TS2451 immediately after it had
  // just been taken green. The other line was `const start = now`: correct on
  // its own -- a zero offset cannot cross either -- and dropped rather than
  // merged because keeping it would leave gymMiddayToday() defined,
  // documented and uncalled. Midday keeps the wider margin of the two.
  const now = new Date();
  const start = gymMiddayToday();
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  return {
    class_id: 'cls_1',
    title: 'Foundations Boxing',
    start_at: start.toISOString(),
    end_at: end.toISOString(),
    location: 'Main Floor',
    capacity: 20,
    scheduled_by_account_id: 'acct_coach_1',
    coach_account_id: 'acct_coach_1',
    status: 'open',
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
    registered_count: 4,
    ...overrides,
  };
}

/*
 * THE HUB USED TO DENY CAPABILITIES THIS PLATFORM ALREADY HAS.
 *
 * Three claims sat on the Coach Workspace against three shipped backends:
 *
 *   "Live session tracking is not built yet."   pilot.session_script_runs +
 *                                               /api/pilot/session-scripts/runs
 *   "There is no backend feed for coach         pilot.person_clearances +
 *    certifications yet"                        /api/pilot/coach/credentials
 *   "Video Upload: FRONT-END PLACEHOLDER"       /api/pilot/video/* +
 *                                               /coach/video-analysis
 *
 * Two more were added to that list when coach self-development shipped, and
 * they are the same defect one more time:
 *
 *   "There is no backend feed for coach         pilot.coach_development_goals +
 *    goals yet, so this section is always       /api/pilot/coach/development
 *    empty."
 *   "There is no backend store for              pilot.coach_development_activities
 *    completion yet"                            + the same route
 *
 * A denial is the same defect as a fabrication, pointed the other way. The
 * coach acts on the sentence either way: told the platform cannot hold a
 * SafeSport certificate, they do not upload one -- on a safeguarding record
 * about work with minors. These tests pin the direction the copy may not drift
 * back in, by naming the exact words that were on the screen.
 */
describe('the hub does not deny a capability the platform has', () => {
  test('the dashboard does not say live session tracking is unbuilt, while the run route answers', async () => {
    await renderWorkspace();

    expect(screen.queryByText(/Live session tracking is not built/i)).toBeNull();
    expect(screen.queryByText(/There is no scheduling backend feed/i)).toBeNull();
    expect(screen.queryByText(/not yet tracked/i)).toBeNull();
  });

  test('the dashboard actually reads the live-run route rather than assuming an answer', async () => {
    const fetchMock = await renderWorkspace();

    const runCalls = fetchMock.mock.calls.filter((call) =>
      String(call[0]).includes('/api/pilot/session-scripts/runs'),
    );
    expect(runCalls.length).toBeGreaterThan(0);
  });

  test('a session in progress is shown with the server\'s own clock, not a local count', async () => {
    wearTheOldLook();
    await renderWorkspace({ liveRun: () => jsonResponse({ run: liveRunRow() }) });

    // 1530s from the server -> 25m 30s. The component must never derive this
    // from started_at and the browser's clock: that is the reading a phone
    // that slept through half the class would get wrong.
    expect(screen.queryByText('25m 30s')).not.toBeNull();
    // The head count the coach entered when they started this delivery --
    // shown as the number they stated, never as the roster-derived guess the old panel used.
    expect(screen.queryByText('11')).not.toBeNull();
    expect(screen.queryByText('Not recorded for this run')).toBeNull();
    // Nobody marked here yet: said so, not shown as a number.
    expect(screen.getByTestId('live-run-marks').textContent).toBe('Nobody marked here yet');
    // The way back to the run is the floor board's Run the Room button
    // (coachFloorFocus.test.tsx pins its href); Today's Session no longer
    // repeats it.
    expect(screen.queryByRole('link', { name: 'Return to live delivery' })).toBeNull();
  });

  test('the Athletes Present row is the marks the coach made in this run, read by its id; a failed read says so', async () => {
    const fetchMock = await renderWorkspace({
      liveRun: () => jsonResponse({ run: liveRunRow() }),
      liveRunMarks: () => jsonResponse({
        present: [
          { athlete_id: 'ath_1', full_name: 'Ada Reyes', marked_at: '2026-08-28T22:05:00.000Z' },
          { athlete_id: 'ath_2', full_name: 'Ben Ortiz', marked_at: '2026-08-28T22:06:00.000Z' },
          { athlete_id: 'ath_3', full_name: 'Cy Marsh', marked_at: '2026-08-28T22:07:00.000Z' },
        ],
        gym: [],
      }),
    });

    expect(screen.getByTestId('live-run-marks').textContent).toBe('3 marked here');
    const markReads = fetchMock.mock.calls.filter((call) => String(call[0]).endsWith('/athletes'));
    expect(markReads.length).toBe(1);
    expect(String(markReads[0][0])).toContain(`/api/pilot/session-scripts/runs/${encodeURIComponent(String(liveRunRow().run_id))}/athletes`);
    expect((markReads[0][1] as RequestInit | undefined)?.method ?? 'GET').toBe('GET');
  });

  test('a mark read that fails is "could not be read", never "nobody marked"', async () => {
    await renderWorkspace({
      liveRun: () => jsonResponse({ run: liveRunRow() }),
      liveRunMarks: () => jsonResponse({ error: 'boom' }, { ok: false, status: 500 }),
    });

    expect(screen.getByTestId('live-run-marks').textContent).toBe('Could not be read just now');
  });

  test('a paused run says paused rather than showing a clock that looks like it is running', async () => {
    await renderWorkspace({
      liveRun: () => jsonResponse({ run: liveRunRow({ is_paused: true, paused_at: '2026-08-28T22:20:00.000Z' }) }),
    });

    expect(screen.queryByText('Paused')).not.toBeNull();
  });

  test('a failed live-run read is UNKNOWN, never "no session in progress"', async () => {
    // The distinction is operational, not cosmetic: /coach/session-scripts
    // disables its start button while this check is failing, precisely so a
    // coach cannot open a second delivery over a live one. A hub that answered
    // "nothing is running" here would undo that.
    await renderWorkspace({ liveRun: () => jsonResponse({}, { ok: false, status: 503 }) });

    // Both places that report it say so, and a coach who reads either one
    // must not be told the opposite by the other: Today's Session on the
    // Dashboard, and the summary line, which shows on the other tabs (the
    // floor board's Session gauge takes its place on the Dashboard).
    expect(screen.queryAllByText(/could not be checked/i).length).toBe(1);
    expect(screen.queryByText('No session in progress.')).toBeNull();
    openTab('Goals');
    expect(screen.queryAllByText(/could not be checked/i).length).toBe(1);
    expect(screen.queryByText(/No session in progress/i)).toBeNull();
  });

  test('a healthy read with nothing running says so plainly', async () => {
    await renderWorkspace();

    expect(screen.queryByText('No session in progress.')).not.toBeNull();
    expect(screen.queryAllByText(/could not be checked/i)).toHaveLength(0);
  });
});

/*
 * THE FIXTURE ITSELF, TESTED, because it is the thing that was wrong.
 *
 * The two tests below assert that a class scheduled today is drawn under
 * today's heading. They can only do that if the fixture really does schedule
 * one for today -- and for the last hour of every gym day, `now + 1 hour`
 * did not. The suite went red at 11pm Eastern and green again at midnight,
 * for a reason with nothing to do with the code under test.
 *
 * So the fixture is checked at the boundary hours rather than at whatever
 * hour the suite happens to run. `formatGymDateNumeric` is the component's
 * own filter (CoachWorkspace's loadTodayClasses compares exactly these two
 * values), so this asserts against the real comparison and not a restatement
 * of it.
 */
describe('the "class scheduled today" fixture is scheduled today, at every hour', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test.each([
    ['the last hour of the gym\'s day', '2026-08-29T03:30:00Z'],
    ['the first hour of the next one', '2026-08-29T04:30:00Z'],
    ['the middle of the gym\'s afternoon', '2026-08-29T18:00:00Z'],
    ['the small hours', '2026-08-29T07:00:00Z'],
    ['a winter instant, when the offset is an hour different', '2026-01-15T04:30:00Z'],
  ])('holds at %s', (_label, instant) => {
    jest.useFakeTimers().setSystemTime(new Date(instant));

    const scheduled = classToday().start_at as string;
    expect([instant, formatGymDateNumeric(scheduled)])
      .toEqual([instant, formatGymDateNumeric(new Date())]);
  });
});

describe("today's schedule comes from the scheduler, and a failed read is not an empty evening", () => {
  test("a class scheduled today is named with its real title and time", async () => {
    wearTheOldLook();
    await renderWorkspace({ scheduler: () => jsonResponse({ ok: true, classes: [classToday()] }) });

    expect(screen.queryByText('Foundations Boxing')).not.toBeNull();
    expect(screen.queryByText(/No class is scheduled for you today/i)).toBeNull();
  });

  // Until the class is over the board at the top of the page lists it too, so it is there twice in the morning and
  // once in the evening. Wherever it is listed it says Cancelled beside it. The clock is held, so that the hour the
  // suite runs at decides nothing.
  test.each([
    ['before it was to start', '2026-12-29T14:00:00Z', 2],
    ['after it was to end', '2026-12-30T01:00:00Z', 1],
  ])('a cancelled class stays listed and is marked cancelled, %s', async (_when, now, places) => {
    // Dropping it would leave a coach who remembers it on the calendar unable
    // to tell a cancellation from a class the read never returned.
    jest.useFakeTimers({ now: new Date(now), advanceTimers: true });
    try {
      await renderWorkspace({
        scheduler: () => jsonResponse({ ok: true, classes: [classToday({ status: 'cancelled' })] }),
      });

      const listed = screen.getAllByText('Foundations Boxing');
      expect(listed).toHaveLength(places);
      for (const title of listed) {
        const row = title.closest('li, article, div') as HTMLElement;
        expect(within(row).queryAllByText('Cancelled')).toHaveLength(1);
      }
    } finally {
      jest.useRealTimers();
    }
  });

  test("a class on another day is not drawn under today's heading", async () => {
    const start = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    await renderWorkspace({
      scheduler: () => jsonResponse({
        ok: true,
        classes: [classToday({
          title: 'Thursday Sparring',
          start_at: start.toISOString(),
          end_at: new Date(start.getTime() + 3600000).toISOString(),
        })],
      }),
    });

    expect(screen.queryByText('Thursday Sparring')).toBeNull();
    expect(screen.queryByText(/No class is scheduled for you today/i)).not.toBeNull();
  });

  // SCHED-2 31B-F2, what remains (round 32): every private session is stored as "Private session".
  // The coach reads whose it is and when, as on the Schedule page, from the coaching requests and
  // the roster the page already reads. No new reader.
  test('a private session today reads "Private session: <athlete>, <time>"; a group class keeps its title', async () => {
    wearTheOldLook();
    const privateToday = classToday({ class_id: 'class-private', title: 'Private session', coaching_request_id: 'req-1' });
    await renderWorkspace({
      athletesList: () => jsonResponse({ items: [{ athlete_id: 'ath_private', full_name: 'Private Athlete' }] }),
      scheduler: () => jsonResponse({
        ok: true,
        classes: [privateToday, classToday({ coaching_request_id: null })],
        coaching_requests: [{ request_id: 'req-1', athlete_id: 'ath_private', status: 'approved' }],
      }),
    });

    const time = formatGymTimeOfDay(privateToday.start_at as string);
    expect(await screen.findByText(`Private session: Private Athlete, ${time}`)).not.toBeNull();
    expect(screen.queryByText('Private session')).toBeNull();
    expect(screen.queryByText('Foundations Boxing')).not.toBeNull();
  });

  test('a private session whose athlete is not on the roster never shows an id', async () => {
    wearTheOldLook();
    const privateToday = classToday({ class_id: 'class-private', title: 'Private session', coaching_request_id: 'req-1' });
    await renderWorkspace({
      scheduler: () => jsonResponse({
        ok: true,
        classes: [privateToday],
        coaching_requests: [{ request_id: 'req-1', athlete_id: 'ath_unknown', status: 'approved' }],
      }),
    });

    const time = formatGymTimeOfDay(privateToday.start_at as string);
    expect(await screen.findByText(`Private session: athlete name not available, ${time}`)).not.toBeNull();
    expect(screen.queryByText(/ath_unknown/)).toBeNull();
  });

  test('a failed schedule read never renders as "nothing is on tonight"', async () => {
    wearTheOldLook();
    await renderWorkspace({ scheduler: () => jsonResponse({}, { ok: false, status: 500 }) });

    expect(screen.queryByText(/schedule could not be loaded/i)).not.toBeNull();
    expect(screen.queryByText(/No class is scheduled for you today/i)).toBeNull();
  });
});

describe("the Development tab shows the coach's real credential record", () => {
  test('the certification panel no longer denies that a credential backend exists', async () => {
    await renderWorkspace({ credentials: () => jsonResponse({ ok: true, items: [credentialRow()] }) });
    openTab('Your Growth');

    expect(screen.queryByText(/no backend feed for coach certifications/i)).toBeNull();
    expect(screen.queryByText('SafeSport Training')).not.toBeNull();
    expect(screen.queryByText('Current')).not.toBeNull();
    expect(screen.queryByText(/Expires Feb 1, 2027/)).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Manage your credentials' }).getAttribute('href'))
      .toBe('/coach/credentials');
  });

  test("the server's band is displayed, not recomputed -- an expired row reads expired", async () => {
    await renderWorkspace({
      credentials: () => jsonResponse({
        ok: true,
        items: [credentialRow({ status: 'expired', band: 'expired', expires_on: '2025-01-01' })],
      }),
    });
    openTab('Your Growth');

    expect(screen.queryByText('Expired')).not.toBeNull();
    expect(screen.queryByText(/Expired Jan 1, 2025/)).not.toBeNull();
  });

  test('a submitted credential is not dated, because nobody has confirmed the dates yet', async () => {
    await renderWorkspace({
      credentials: () => jsonResponse({
        ok: true,
        items: [credentialRow({ status: 'submitted', band: 'submitted', issued_on: null, expires_on: '2027-02-01' })],
      }),
    });
    openTab('Your Growth');

    expect(screen.queryByText('Awaiting review')).not.toBeNull();
    expect(screen.queryByText(/Expires Feb 1, 2027/)).toBeNull();
  });

  test('an unrecognised band falls to "Not on file", never to "Current"', async () => {
    await renderWorkspace({
      credentials: () => jsonResponse({ ok: true, items: [credentialRow({ band: 'some_future_band' })] }),
    });
    openTab('Your Growth');

    expect(screen.queryByText('Not on file')).not.toBeNull();
    expect(screen.queryByText('Current')).toBeNull();
  });

  test('a failed credential read is UNAVAILABLE, not "nothing on file"', async () => {
    await renderWorkspace({ credentials: () => jsonResponse({}, { ok: false, status: 503 }) });
    openTab('Your Growth');

    // Named specifically. The development panel beside this one has its own
    // "could not be read" box, and a bare /could not be read/ match would go
    // green whichever of the two failed -- including when this one did not.
    expect(screen.queryByText(/credential record could not be read/i)).not.toBeNull();
    expect(screen.queryByText(/no active credential types/i)).toBeNull();
  });

  test('a gym with no credential types says so in the page\'s own words (AS-13 CS-18i)', async () => {
    await renderWorkspace({ credentials: () => jsonResponse({ ok: true, items: [] }) });
    openTab('Your Growth');

    expect(screen.queryByText(/no active credential types configured/i)).not.toBeNull();
    expect(screen.queryByText(/clearance types/i)).toBeNull();
  });

  test('no document reference reaches this hub, even for the document\'s own owner', async () => {
    // The list response withholds document_ref on purpose;
    // /api/pilot/credentials/document is the single path to the bytes. If this
    // panel ever starts rendering a link to a file, that decision gets made
    // deliberately rather than by a spread of the row.
    await renderWorkspace({ credentials: () => jsonResponse({ ok: true, items: [credentialRow()] }) });
    openTab('Your Growth');

    const documentLinks = screen.queryAllByRole('link').filter((node) =>
      (node.getAttribute('href') ?? '').includes('/credentials/document'),
    );
    expect(documentLinks).toHaveLength(0);
  });

  test('Development topics are a reference list, not a checklist', async () => {
    await renderWorkspace();
    openTab('Your Growth');

    // Still named, and still nothing to tick. Ticking one off would need this
    // platform to decide what "completed Adaptive Coaching" means, which is
    // coaching curriculum it does not possess -- so a topic a coach worked
    // through is recorded as work they did, in their own words.
    expect(screen.queryByText(/Injury Prevention Basics/)).not.toBeNull();
    expect(screen.queryByText(/reference list, not a syllabus and not a checklist/i)).not.toBeNull();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });
});

describe('Film Study names the human workflow that exists and the machine one that does not', () => {
  test('the tab no longer calls video upload a front-end placeholder', async () => {
    await renderWorkspace();
    openTab('Film Study');

    expect(screen.queryByText(/FRONT-END PLACEHOLDER/i)).toBeNull();
    expect(screen.queryByText(/Coming soon: Video upload/i)).toBeNull();
    expect(screen.getByRole('link', { name: 'Open Video Analysis' }).getAttribute('href'))
      .toBe('/coach/video-analysis');
  });

  test('the tab offers a coach no door into the athlete-only video page', async () => {
    // "Athlete Feedback Surface" linked to /athlete/video-analysis, which
    // admits athletes only: a coach who clicked it was sent straight back
    // out. The coach's own film page is the button above; there is no
    // coach-side view of the athlete's page to send them to instead.
    await renderWorkspace();
    openTab('Film Study');

    expect(screen.queryByRole('link', { name: 'Athlete Feedback Surface' })).toBeNull();
    expect(document.querySelector('a[href="/athlete/video-analysis"]')).toBeNull();
    expect(document.querySelectorAll('a[href^="/athlete/"]')).toHaveLength(0);
  });

  test('automatic technique scoring is still refused, and is not promised as coming soon', async () => {
    // BACKLOG-video-skill-scoring is parked by owner decision, not queued.
    // "Coming soon" would be a schedule nobody agreed to for machine
    // judgements about a child's athletic ability.
    await renderWorkspace();
    openTab('Film Study');

    expect(screen.queryByText(/parked, not scheduled/i)).not.toBeNull();
    expect(screen.queryByText(/Per-skill machine scoring/i)).not.toBeNull();
  });
});

describe('the Athlete Reviews tab does not call progression intelligence a placeholder', () => {
  test('the surface is described as real, and coach confirmation is still stated', async () => {
    await renderWorkspace();
    openTab('Athlete Reviews');

    expect(screen.queryByText(/PLACEHOLDER/)).toBeNull();
    expect(screen.queryByText(/Closed-Loop Progression Intelligence - Planned/i)).toBeNull();
    expect(screen.queryByText(/until a coach confirms or dismisses/i)).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Open Progression Intelligence' }).getAttribute('href'))
      .toBe('/coach/progression-intelligence');
  });
});

/*
 * The coach home's "Floor" tab is gone, and this pins the removal (lane 6C7, 7a-1; app scrub
 * CF-06; Overwatch Q5 = A on #2043, stage 2 section 3.4 rows 13 and 14: "Removed"). It drew a
 * five-block workout written in the component as if it were the gym's plan for the night, under
 * help text promising "Start session when class begins" and "Record quick observations", which the
 * tab could not do. The Group / One-on-One template toggle switched only that template and went
 * with it. Three tests here used to pin that the template claimed no progress; they went with it.
 */
describe("the coach home's code-written Floor tab and its template toggle are gone", () => {
  // Words that only the removed tab and its template drew.
  const GONE = [
    /Session Workout Plan/i,
    /block template/i,
    /Group Warmup Flow/,
    /Start session when class begins/,
    /Record quick observations for each athlete/,
    /Planned Training/,
  ];

  test('there is no Floor tab, and no tab draws the template or its toggle', async () => {
    await renderWorkspace();

    expect(screen.queryByRole('button', { name: /^Floor\b/ })).toBeNull();
    for (const tab of ['Dashboard', 'Your Growth', 'Goals', 'Tasks', 'Assessments', 'Film Study', 'Athlete Reviews', 'SHADOW Intel']) {
      openTab(tab);
      for (const words of GONE) expect(screen.queryByText(words)).toBeNull();
      expect(screen.queryByRole('button', { name: /template$/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /^(Group|One-on-One)\b/ })).toBeNull();
    }
  });

  test('every remaining tab still opens, eight in all', async () => {
    await renderWorkspace();
    const tabs = ['Dashboard', 'Your Growth', 'Goals', 'Tasks', 'Assessments', 'Film Study', 'Athlete Reviews', 'SHADOW Intel'];
    for (const tab of tabs) {
      openTab(tab);
      expect(screen.getByRole('button', { name: new RegExp(`^${tab}\\b`) }).getAttribute('aria-current')).toBe('page');
    }
    expect(screen.getAllByRole('button').filter((button) => button.getAttribute('aria-current') === 'page')).toHaveLength(1);
  });
});

/*
 * The "Athlete Floor Plans" tab is deliberately gone, and this pins the
 * removal. Every plan it listed was auto-generated at athlete check-in from
 * the unvalidated readiness slider and headed with a CLIENT-SUPPLIED
 * athleteName -- the literal 'Current Athlete' -- which the panel rendered as
 * if it were a real athlete's identity over individualized work. A test here
 * used to pin that panel's error handling; it went with the panel.
 */
describe('the auto-generated athlete floor-plan surface is gone', () => {
  test('no floor-plans tab, no floor-plans read, and no client-supplied name shown as identity', async () => {
    // The stub answers with exactly the payload the old panel displayed. If
    // anything in this workspace still fetched it, the name would be on the
    // screen and the call in the log.
    const fetchMock = await renderWorkspace({
      floorPlans: async () => jsonResponse({
        items: [{
          athleteName: 'Current Athlete',
          readiness: 'GREEN',
          generatedAt: '2026-08-20T17:00:00.000Z',
          tasks: [{ id: 'wf_1', title: 'Conditioning Finisher', category: 'Training', description: 'High-output intervals: 6 rounds x 90s on / 60s active recovery.', dueDate: '5:30 PM', priority: 'Normal' }],
        }],
      }),
    });

    expect(screen.queryByRole('button', { name: /^Athlete Floor Plans\b/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review Athlete Plans' })).toBeNull();
    expect(screen.queryByText('Current Athlete')).toBeNull();

    const floorPlanCalls = fetchMock.mock.calls.filter((call) =>
      String(call[0]).includes('/api/pilot/floor-plans'),
    );
    expect(floorPlanCalls).toHaveLength(0);
  });
});

describe('read failures are never rendered as an empty queue', () => {
  test('failed review-queue fetch stops the Tasks board claiming the queue is clear', async () => {
    await renderWorkspace({
      reviewProjection: async () => jsonResponse({}, { ok: false, status: 503 }),
    });
    openTab('Tasks');

    expect(screen.queryByText(/Unable to load the SHADOW review queue/i)).not.toBeNull();
    expect(screen.queryByText(/No open tasks\. Items appear here/i)).toBeNull();
    expect(screen.queryByText(/an empty board means the queue is clear/i)).toBeNull();
  });

  test('a healthy but empty review queue still says the board is clear', async () => {
    await renderWorkspace();
    openTab('Tasks');

    expect(screen.queryByText(/Unable to load the SHADOW review queue/i)).toBeNull();
    expect(screen.queryByText(/No open tasks\. Items appear here/i)).not.toBeNull();
  });
});

describe('coach review submission', () => {
  test('a double-click persists exactly one review', async () => {
    let releaseReview: (() => void) | undefined;
    const fetchMock = await renderWorkspace({
      athletesList: () => jsonResponse({ items: [{ athlete_id: 'ath_1', full_name: 'Jordan P.' }] }),
      sessionsList: () => jsonResponse({ items: [sessionRow('session_1')] }),
      coachReviews: () =>
        new Promise<Response>((resolve) => {
          releaseReview = () => resolve(jsonResponse({ ok: true }));
        }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    fireEvent.change(screen.getByLabelText('Session'), {
      target: { value: 'session_1' },
    });

    const saveButton = screen.getByRole('button', { name: /Save Coach Review/i });
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);
    fireEvent.click(screen.getByRole('button', { name: /Saving/i }));

    const reviewCalls = () =>
      fetchMock.mock.calls.filter((call) =>
        String(call[0]).includes('/api/pilot/coach-reviews') && !String(call[0]).includes('/list')).length;
    expect(reviewCalls()).toBe(1);

    await act(async () => {
      releaseReview?.();
    });
    await waitFor(() => expect(screen.queryByText('Coach review saved.')).not.toBeNull());
    // The minted review id is not shown to the coach (F-072).
    expect(document.body.textContent).not.toMatch(/review_\w/);
    expect(reviewCalls()).toBe(1);

    // The guard releases after the request settles, so a genuine second review
    // is still possible.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save Coach Review/i }));
    });
    expect(reviewCalls()).toBe(2);
  });
});

// The escalation inbox: /api/pilot/escalations already authorizes coaches
// (roster + coverage scoped, athlete_voice excluded) and lets them
// acknowledge -- and no coach surface consumed it, so the platform's only
// safety-alarm mechanism had no bell on the coach side.
describe('safety escalations inbox', () => {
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

  const rosterWithNames = () =>
    jsonResponse({ items: [{ athlete_id: 'ath_1', full_name: 'Jordan P.' }] });

  test('open escalations reach the coach with the athlete named and the reason in full', async () => {
    await renderWorkspace({
      athletesList: rosterWithNames,
      escalationsGet: () =>
        jsonResponse({
          ok: true,
          escalations: [
            escalation(),
            escalation({ escalation_id: 'esc_2', source_type: 'near_miss', severity: 'critical', athlete_id: 'ath_unknown' }),
          ],
        }),
    });

    expect(screen.queryByText('Safety Escalations')).not.toBeNull();
    // The name also renders on the roster tab, so assert presence, not
    // uniqueness.
    expect(screen.queryAllByText('Jordan P.').length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/Pain score 8 reported after sparring round/).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/Pain report/).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/Near miss/).length).toBeGreaterThan(0);
    // An athlete the roster read could not name is shown by id, not dropped.
    expect(screen.queryByText('Athlete ID ath_unknown')).not.toBeNull();
    // On the Dashboard the board is the one place to acknowledge (pinned in
    // coachWorkspaceFloorFocus.test.tsx); on any other tab the board is
    // absent and the panel offers it on every open row.
    expect(screen.queryAllByRole('button', { name: 'Acknowledge' })).toHaveLength(0);
    openTab('Goals');
    expect(screen.getAllByRole('button', { name: 'Acknowledge' })).toHaveLength(2);
  });

  test('acknowledge posts the escalation id and shows the state the server returned', async () => {
    const posted: Array<{ action?: string; escalation_id?: string }> = [];
    await renderWorkspace({
      athletesList: rosterWithNames,
      escalationsGet: () => jsonResponse({ ok: true, escalations: [escalation()] }),
      escalationsPost: (body) => {
        posted.push(body);
        return jsonResponse({ ok: true, escalation: escalation({ status: 'acknowledged' }) });
      },
    });
    // The panel's own button: off the Dashboard, where the board is absent.
    openTab('Goals');

    pressArmed(screen.getByRole('button', { name: 'Acknowledge' }));
    await act(async () => {});

    expect(posted).toEqual([{ action: 'acknowledge', escalation_id: 'esc_1' }]);
    expect(screen.queryByRole('button', { name: 'Acknowledge' })).toBeNull();
    expect(screen.queryByText(/Closing it out is an admin decision/)).not.toBeNull();
  });

  test('acknowledge takes the armed second press, as on the board (F-129): one press sends nothing', async () => {
    const posted: unknown[] = [];
    await renderWorkspace({
      athletesList: rosterWithNames,
      escalationsGet: () => jsonResponse({ ok: true, escalations: [escalation()] }),
      escalationsPost: (body) => {
        posted.push(body);
        return jsonResponse({ ok: true, escalation: escalation({ status: 'acknowledged' }) });
      },
    });
    openTab('Goals');

    // A fast double tap as the button appears does not even arm it.
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    expect(posted).toHaveLength(0);

    armOnly(screen.getByRole('button', { name: 'Acknowledge' }));
    expect(posted).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Press again: acknowledge Jordan P.' })).toBeTruthy();
  });

  test('a press while the acknowledge is in flight sends nothing more', async () => {
    let release: (() => void) | undefined;
    const posted: unknown[] = [];
    await renderWorkspace({
      athletesList: rosterWithNames,
      escalationsGet: () => jsonResponse({ ok: true, escalations: [escalation()] }),
      escalationsPost: (body) => {
        posted.push(body);
        return new Promise<Response>((resolve) => {
          release = () => resolve(jsonResponse({ ok: true, escalation: escalation({ status: 'acknowledged' }) }));
        });
      },
    });
    openTab('Goals');

    pressArmed(screen.getByRole('button', { name: 'Acknowledge' }));
    pressArmed(screen.getByRole('button', { name: /Acknowledg/ }));
    expect(posted).toHaveLength(1);

    await act(async () => {
      release?.();
    });
    expect(screen.queryByText(/Closing it out is an admin decision/)).not.toBeNull();
  });

  test('the server\'s refusal is surfaced, and the row stays open rather than pretending', async () => {
    await renderWorkspace({
      athletesList: rosterWithNames,
      escalationsGet: () => jsonResponse({ ok: true, escalations: [escalation()] }),
      escalationsPost: () => jsonResponse({ error: 'Missing escalation record' }, { ok: false, status: 400 }),
    });
    openTab('Goals');

    pressArmed(screen.getByRole('button', { name: 'Acknowledge' }));
    await act(async () => {});

    expect(screen.queryByText('Missing escalation record')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Acknowledge' })).not.toBeNull();
  });

  test('a failed read never renders as "no escalations"', async () => {
    await renderWorkspace({
      escalationsGet: () => jsonResponse({ error: 'boom' }, { ok: false, status: 500 }),
    });

    expect(screen.queryByText(/Escalations may exist that are not shown here/)).not.toBeNull();
    expect(screen.queryByText(/No open escalations for your athletes/)).toBeNull();
  });

  test('a healthy empty inbox says an escalation would appear here', async () => {
    await renderWorkspace({});

    expect(screen.queryByText(/No open escalations for your athletes/)).not.toBeNull();
    expect(screen.queryByText(/Escalations may exist that are not shown here/)).toBeNull();
  });

  // REREAD-1 (20B-F5): the inbox reads again when the screen comes back into view and every two
  // minutes while it is in view. The read is quiet, a failure shows as it always has, and an
  // acknowledgement already shown is never taken back by a read that still says "open".
  describe('re-reads on return (REREAD-1)', () => {
    async function comeBack() {
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }

    test('a new escalation appears on return, with no "checking" flash over the list', async () => {
      let list = [escalation()];
      let gate: ((response: Response) => void) | null = null;
      let reads = 0;
      await renderWorkspace({
        athletesList: rosterWithNames,
        escalationsGet: () => {
          reads += 1;
          if (reads === 1) return jsonResponse({ ok: true, escalations: list });
          return new Promise<Response>((resolve) => { gate = resolve; }) as unknown as Response;
        },
      });
      openTab('Goals');
      expect(screen.queryAllByText(/Pain score 8 reported after sparring round/).length).toBeGreaterThan(0);
      list = [escalation(), escalation({ escalation_id: 'esc_2', source_type: 'near_miss', severity: 'critical', reason: 'Second one just in.' })];
      await comeBack();
      // The read is out: the list stays and nothing says it is checking.
      expect(screen.queryByText('Checking for open escalations...')).toBeNull();
      expect(screen.queryAllByText(/Pain score 8 reported after sparring round/).length).toBeGreaterThan(0);
      await act(async () => {
        gate!(jsonResponse({ ok: true, escalations: list }));
      });
      expect(screen.queryAllByText(/Second one just in\./).length).toBeGreaterThan(0);
    });

    test('a failed read on return says so, and never "no escalations"', async () => {
      let reads = 0;
      await renderWorkspace({
        athletesList: rosterWithNames,
        escalationsGet: () => {
          reads += 1;
          return reads === 1
            ? jsonResponse({ ok: true, escalations: [escalation()] })
            : jsonResponse({ error: 'boom' }, { ok: false, status: 500 });
        },
      });
      openTab('Goals');
      await comeBack();
      expect(screen.queryByText(/Escalations may exist that are not shown here/)).not.toBeNull();
      expect(screen.queryByText(/No open escalations for your athletes/)).toBeNull();
    });

    test('a read that still says "open" does not take back an acknowledgement the coach already made', async () => {
      await renderWorkspace({
        athletesList: rosterWithNames,
        escalationsGet: () => jsonResponse({ ok: true, escalations: [escalation()] }),
        escalationsPost: () => jsonResponse({ ok: true, escalation: escalation({ status: 'acknowledged' }) }),
      });
      openTab('Goals');
      pressArmed(screen.getByRole('button', { name: 'Acknowledge' }));
      await act(async () => {});
      expect(screen.queryByRole('button', { name: 'Acknowledge' })).toBeNull();
      await comeBack();
      expect(screen.queryByRole('button', { name: 'Acknowledge' })).toBeNull();
      expect(screen.queryByText(/Closing it out is an admin decision/)).not.toBeNull();
    });
  });
});

// The read-back: what has already been said about a session, shown before the
// coach writes more. POST /api/pilot/coach-reviews keeps every review (a new
// review_id is minted per submit), so the only duplicate protection a coach
// has is seeing the existing reviews first.
describe('coach review read-back', () => {
  function review(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      review_id: 'rev_1',
      session_id: 'session_1',
      coach_id: 'acct_coach_1',
      decision: 'approved',
      notes: 'Clean angles all night.',
      approved_flag: true,
      created_at: '2026-08-13T22:30:00.000Z',
      updated_at: '2026-08-13T22:30:00.000Z',
      ...overrides,
    };
  }

  const oneAthlete = () =>
    jsonResponse({ items: [{ athlete_id: 'ath_1', full_name: 'Jordan P.' }] });

  async function pickSession(sessionId: string): Promise<void> {
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Session'), { target: { value: sessionId } });
    });
  }

  test('selecting a session shows its existing reviews, attributed honestly', async () => {
    const fetchMock = await renderWorkspace({
      athletesList: oneAthlete,
      sessionsList: () => jsonResponse({ items: [sessionRow('session_1')] }),
      coachReviewsList: () =>
        jsonResponse({
          items: [
            review(),
            review({ review_id: 'rev_2', coach_id: 'acct_coach_2', decision: 'hold', notes: '' }),
          ],
        }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    await pickSession('session_1');

    const listCalls = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/api/pilot/coach-reviews/list'));
    expect(listCalls).toHaveLength(1);
    expect(String(listCalls[0][0])).toContain('session_id=session_1');

    expect(screen.queryByText('Reviews already on this session')).not.toBeNull();
    expect(screen.queryByText(/your review/)).not.toBeNull();
    expect(screen.queryByText('Clean angles all night.')).not.toBeNull();
    // The other coach's review is attributed to another coach, not to this one,
    // and their account id is not printed (F-072).
    expect(screen.queryByText(/another coach/)).not.toBeNull();
    expect(document.body.textContent).not.toContain('acct_coach_2');
    // Nor is the picked session's id (F-072: "Session ID session_...").
    expect(document.body.textContent).not.toContain('Session ID');
    expect(document.body.textContent).not.toContain('session_1');
    // The review's day and time are the gym's: 22:30 UTC is 6:30 PM at the gym.
    expect(document.body.textContent).toContain('Aug 13, 2026, 6:30 PM');
    // The saved decision reads in the picker's words, not as the stored code.
    expect(screen.queryByText('Approved', { selector: 'span' })).not.toBeNull();
    expect(screen.queryByText('Not decided yet', { selector: 'span' })).not.toBeNull();
    expect(screen.queryByText('hold', { selector: 'span' })).toBeNull();
  });

  test('a session with no reviews says so, without the failure warning', async () => {
    await renderWorkspace({
      athletesList: oneAthlete,
      sessionsList: () => jsonResponse({ items: [sessionRow('session_1')] }),
      coachReviewsList: () => jsonResponse({ items: [] }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    await pickSession('session_1');

    expect(screen.queryByText('No reviews on this session yet.')).not.toBeNull();
    expect(screen.queryByText(/Reviews may exist on this session/)).toBeNull();
  });

  test('a failed review read admits it rather than claiming the session is unreviewed', async () => {
    await renderWorkspace({
      athletesList: oneAthlete,
      sessionsList: () => jsonResponse({ items: [sessionRow('session_1')] }),
      coachReviewsList: () => jsonResponse({ error: 'Internal error' }, { ok: false, status: 500 }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    await pickSession('session_1');

    expect(screen.queryByText(/Reviews may exist on this session that are not shown/)).not.toBeNull();
    expect(screen.queryByText('No reviews on this session yet.')).toBeNull();
  });

  test('a persisted review appears in the panel from the server\'s own read, not from local echo', async () => {
    let listCalls = 0;
    const fetchMock = await renderWorkspace({
      athletesList: oneAthlete,
      sessionsList: () => jsonResponse({ items: [sessionRow('session_1')] }),
      coachReviewsList: () => {
        listCalls += 1;
        // Empty before the submit; the server's stored row after it.
        return listCalls === 1
          ? jsonResponse({ items: [] })
          : jsonResponse({ items: [review({ notes: 'Stored by the server.' })] });
      },
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    await pickSession('session_1');
    expect(screen.queryByText('No reviews on this session yet.')).not.toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save Coach Review/i }));
    });

    expect(
      fetchMock.mock.calls.filter((call) => String(call[0]).includes('/api/pilot/coach-reviews/list')),
    ).toHaveLength(2);
    expect(screen.queryByText('Stored by the server.')).not.toBeNull();
  });

  test('switching athletes clears the panel -- one session\'s reviews never sit under another athlete', async () => {
    await renderWorkspace({
      athletesList: () =>
        jsonResponse({
          items: [
            { athlete_id: 'ath_1', full_name: 'Jordan P.' },
            { athlete_id: 'ath_2', full_name: 'Sam R.' },
          ],
        }),
      sessionsList: () => jsonResponse({ items: [sessionRow('session_1')] }),
      coachReviewsList: () => jsonResponse({ items: [review()] }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    await pickSession('session_1');
    expect(screen.queryByText('Reviews already on this session')).not.toBeNull();

    await pickReviewAthlete('ath_2');

    expect(screen.queryByText('Reviews already on this session')).toBeNull();
    expect(screen.queryByText('Clean angles all night.')).toBeNull();
  });
});

// The session picker replaced a free-text Session ID input: a coach selects a
// real, server-listed session instead of transcribing an opaque id. The
// athlete list is the roster the coach already reads (which, by design, names
// the whole gym), and GET /api/pilot/sessions/list stays the sole authority
// on whether this coach may see this athlete's sessions -- its refusal is
// shown, never smoothed into an empty list.
describe('coach review session picker', () => {
  const twoAthletes = () =>
    jsonResponse({
      items: [
        { athlete_id: 'ath_1', full_name: 'Jordan P.' },
        { athlete_id: 'ath_2', full_name: 'Sam R.' },
      ],
    });

  test('selecting an athlete lists exactly the sessions the server returned, labelled from real fields', async () => {
    const fetchMock = await renderWorkspace({
      athletesList: twoAthletes,
      sessionsList: () =>
        jsonResponse({
          items: [
            sessionRow('session_a', { date: '2026-08-10', rpe: 6, completed_flag: true, created_at: '2026-08-10T18:00:00.000Z' }),
            sessionRow('session_b', { date: '2026-08-12', rpe: 4, completed_flag: false, created_at: '2026-08-12T18:00:00.000Z' }),
          ],
        }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');

    const listCalls = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/api/pilot/sessions/list'));
    expect(listCalls).toHaveLength(1);
    expect(String(listCalls[0][0])).toContain('athlete_id=ath_1');

    const options = Array.from(
      (screen.getByLabelText('Session') as HTMLSelectElement).options,
    ).map((option) => ({ value: option.value, label: option.textContent }));
    // Newest first (created_at), one option per returned row plus the empty
    // prompt -- nothing invented, nothing dropped.
    expect(options).toEqual([
      { value: '', label: 'Select a session' },
      { value: 'session_b', label: 'Aug 12, 2026 - open - RPE 4' },
      { value: 'session_a', label: 'Aug 10, 2026 - completed - RPE 6' },
    ]);
  });

  test("the athlete's own enjoyment answer is on the label when there is one, and only a whole 1-5 counts", async () => {
    await renderWorkspace({
      athletesList: twoAthletes,
      sessionsList: () =>
        jsonResponse({
          items: [
            sessionRow('session_a', { date: '2026-08-10', rpe: 6, completed_flag: true, enjoyment: 4, created_at: '2026-08-10T18:00:00.000Z' }),
            sessionRow('session_b', { date: '2026-08-11', rpe: 5, completed_flag: true, enjoyment: null, created_at: '2026-08-11T18:00:00.000Z' }),
            sessionRow('session_c', { date: '2026-08-12', rpe: 7, completed_flag: true, enjoyment: 9, created_at: '2026-08-12T18:00:00.000Z' }),
          ],
        }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');

    const labels = Array.from((screen.getByLabelText('Session') as HTMLSelectElement).options).map((option) => option.textContent);
    expect(labels).toEqual([
      'Select a session',
      'Aug 12, 2026 - completed - RPE 7',
      'Aug 11, 2026 - completed - RPE 5',
      'Aug 10, 2026 - completed - RPE 6 - enjoyed 4 of 5',
    ]);
  });

  test('a session the app closed says so, with the close time (28B-F3)', async () => {
    await renderWorkspace({
      athletesList: twoAthletes,
      sessionsList: () =>
        jsonResponse({
          items: [
            sessionRow('session_a', { date: '2026-08-10', rpe: null, completed_flag: true, close_method: 'auto_inactivity', checked_out_at: '2026-08-10T19:10:00.000Z', created_at: '2026-08-10T18:00:00.000Z' }),
            sessionRow('session_b', { date: '2026-08-11', rpe: null, completed_flag: true, close_method: 'auto_inactivity', checked_out_at: null, created_at: '2026-08-11T18:00:00.000Z' }),
            sessionRow('session_c', { date: '2026-08-12', rpe: 7, completed_flag: true, close_method: 'athlete_check_out', checked_out_at: '2026-08-12T19:00:00.000Z', created_at: '2026-08-12T18:00:00.000Z' }),
          ],
        }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');

    const labels = Array.from((screen.getByLabelText('Session') as HTMLSelectElement).options).map((option) => option.textContent);
    expect(labels[1]).toBe('Aug 12, 2026 - completed - RPE 7');
    expect(labels[2]).toBe('Aug 11, 2026 - closed by the app');
    expect(labels[3]).toMatch(/^Aug 10, 2026 - closed by the app at .*3:10/);
  });

  test('a valid selection submits that real session id on the unchanged contract', async () => {
    const fetchMock = await renderWorkspace({
      athletesList: twoAthletes,
      sessionsList: () => jsonResponse({ items: [sessionRow('session_a'), sessionRow('session_b')] }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    fireEvent.change(screen.getByLabelText('Session'), { target: { value: 'session_b' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save Coach Review/i }));
    });

    const reviewCall = fetchMock.mock.calls.find((call) =>
      String(call[0]).includes('/api/pilot/coach-reviews') && !String(call[0]).includes('/list'));
    expect(reviewCall).toBeDefined();
    const body = JSON.parse(String(reviewCall?.[1]?.body)) as Record<string, unknown>;
    expect(body.session_id).toBe('session_b');
    expect(body.coach_id).toBe('acct_coach_1');
    expect(body.decision).toBe('approved');
  });

  test('no selection blocks submission -- no request leaves with a blank session id', async () => {
    const fetchMock = await renderWorkspace({
      athletesList: twoAthletes,
      sessionsList: () => jsonResponse({ items: [sessionRow('session_a')] }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save Coach Review/i }));
    });

    expect(screen.queryByText('Select a session to review.')).not.toBeNull();
    expect(
      fetchMock.mock.calls.filter((call) => String(call[0]).includes('/api/pilot/coach-reviews')),
    ).toHaveLength(0);
  });

  test('the server\'s refusal for an athlete outside this coach\'s scope is shown in words, not as an empty list', async () => {
    await renderWorkspace({
      athletesList: twoAthletes,
      sessionsList: () =>
        jsonResponse({ error: 'Forbidden: coach not assigned to athlete' }, { ok: false, status: 403 }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_2');

    // Its reason in words, never the access layer's "Forbidden:" (UXB-09).
    expect(screen.queryByText(/Your account cannot do this here\. Coach not assigned to athlete\./)).not.toBeNull();
    expect(screen.queryByText(/Forbidden/)).toBeNull();
    expect(screen.queryByText(/Sessions may exist that are not listed here/)).not.toBeNull();
    // The refusal must not be dressed as "this athlete has no sessions".
    expect(screen.queryByText(/No sessions are recorded for this athlete yet/)).toBeNull();
    expect(screen.queryByLabelText('Session')).toBeNull();
  });

  test('a failed session read is distinct from an empty one', async () => {
    await renderWorkspace({
      athletesList: twoAthletes,
      sessionsList: () => jsonResponse({ error: 'Internal error' }, { ok: false, status: 500 }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');

    expect(screen.queryByText(/Sessions may exist that are not listed here/)).not.toBeNull();
    expect(screen.queryByText(/No sessions are recorded for this athlete yet/)).toBeNull();
  });

  test('an athlete with no sessions says so, without the failure warning', async () => {
    await renderWorkspace({
      athletesList: twoAthletes,
      sessionsList: () => jsonResponse({ items: [] }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');

    expect(screen.queryByText(/No sessions are recorded for this athlete yet/)).not.toBeNull();
    expect(screen.queryByText(/Sessions may exist that are not listed here/)).toBeNull();
    expect(screen.queryByLabelText('Session')).toBeNull();
  });

  test('rows without a usable session_id or date are dropped, never rendered as blank options', async () => {
    await renderWorkspace({
      athletesList: twoAthletes,
      sessionsList: () =>
        jsonResponse({
          items: [
            sessionRow('session_ok'),
            sessionRow('', {}),
            { ...sessionRow('session_no_date'), date: null },
            'not-an-object',
          ],
        }),
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');

    const options = Array.from((screen.getByLabelText('Session') as HTMLSelectElement).options);
    expect(options.map((option) => option.value)).toEqual(['', 'session_ok']);
  });

  test('switching athletes clears the selection and a late response for the old athlete never renders under the new one', async () => {
    let releaseFirst: (() => void) | undefined;
    await renderWorkspace({
      athletesList: twoAthletes,
      sessionsList: (athleteId) => {
        if (athleteId === 'ath_1') {
          return new Promise<Response>((resolve) => {
            releaseFirst = () => resolve(jsonResponse({ items: [sessionRow('session_of_ath_1')] }));
          });
        }
        return jsonResponse({ items: [sessionRow('session_of_ath_2', { athlete_id: 'ath_2' })] });
      },
    });

    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    // ath_1's read is still in flight; the coach moves on to ath_2.
    await pickReviewAthlete('ath_2');
    fireEvent.change(screen.getByLabelText('Session'), { target: { value: 'session_of_ath_2' } });

    // The slow response for ath_1 lands now -- it must be discarded.
    await act(async () => {
      releaseFirst?.();
    });

    const options = Array.from((screen.getByLabelText('Session') as HTMLSelectElement).options);
    expect(options.map((option) => option.value)).toEqual(['', 'session_of_ath_2']);
    expect((screen.getByLabelText('Session') as HTMLSelectElement).value).toBe('session_of_ath_2');
  });

  test('a failed roster read says the roster is unavailable, not that there are no athletes', async () => {
    await renderWorkspace({
      athletesList: () => jsonResponse({ error: 'Internal error' }, { ok: false, status: 500 }),
    });

    openTab('Athlete Reviews');

    await waitFor(() => expect(screen.queryByText(/The athlete roster could not be loaded/)).not.toBeNull());
    expect(screen.queryByText(/No athletes are on the roster yet/)).toBeNull();
  });
});

// The Tasks tab's own copy tells a coach to "use the SHADOW tab to act on
// review-queue items" -- these prove that action actually exists and works.
// /api/pilot/intake/review-action already authorizes 'coach' for
// approve/reject server-side; before this, nothing in the coach-facing UI
// ever called it, so the promise in the Tasks tab's copy was false.
describe('the SHADOW tab lets a coach act on review-queue items, as the Tasks tab promises', () => {
  function queueItem(overrides: Record<string, unknown> = {}) {
    return {
      intake_case_id: 'case_1',
      status: 'pending_review',
      summary: 'New athlete intake: Jordan T.',
      document_count: 2,
      updated_at: '2026-08-01T00:00:00.000Z',
      ...overrides,
    };
  }

  function reviewActionCalls(fetchMock: jest.Mock): Array<Record<string, unknown>> {
    return fetchMock.mock.calls
      .filter((call) => String(call[0]).includes('/api/pilot/intake/review-action'))
      .map((call) => JSON.parse(String((call[1] as RequestInit | undefined)?.body ?? '{}')) as Record<string, unknown>);
  }

  test('a pending_review item shows working Approve/Reject buttons', async () => {
    const fetchMock = await renderWorkspace({
      reviewProjection: async () => jsonResponse({ queue: [queueItem()] }),
    });
    openTab('SHADOW Intel');

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(reviewActionCalls(fetchMock)).toEqual([
      { intake_case_id: 'case_1', action: 'approve', expected_status: 'pending_review' },
    ]));
    await waitFor(() => expect(screen.queryByText('Status: approved')).not.toBeNull());
  });

  // Lane 6C7, 7c (app scrub CF-21, CF-25).
  test('a read-only task card links to its SHADOW Intel item, on the Dashboard and on the Tasks tab', async () => {
    await renderWorkspace({
      reviewProjection: async () => jsonResponse({ queue: [queueItem()] }),
    });
    const links = await screen.findAllByRole('button', { name: 'Open in SHADOW Intel' });
    fireEvent.click(links[0]);
    expect(document.getElementById('shadow-intel-case_1')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeNull();

    openTab('Tasks');
    expect(screen.getAllByRole('button', { name: 'Open in SHADOW Intel' }).length).toBeGreaterThan(0);
  });

  test('the open tab says so in a word and a glyph, and only that tab', async () => {
    await renderWorkspace();
    const open = screen.getByRole('button', { name: /^Dashboard/ });
    expect(open.textContent).toContain('(open)');
    // Research finding F-2 (2026-11-22): the word was --t-xs (11.8px) on a
    // kiosk page. It now takes the tab's own size, in bold.
    const word = Array.from(open.querySelectorAll('span')).find((span) => span.textContent === '(open)')!;
    expect(word.className).not.toMatch(/--t-xs|font-normal|text-\[length/);
    expect(word.className).toContain('font-bold');
    expect(open.textContent).toContain('◉');
    expect(open.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: /^Tasks/ }).textContent).not.toContain('(open)');
  });

  test('an already-decided item shows no action buttons', async () => {
    await renderWorkspace({
      reviewProjection: async () => jsonResponse({ queue: [queueItem({ status: 'approved' })] }),
    });
    openTab('SHADOW Intel');

    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });

  test('a rejection outside the coach\'s assigned athletes surfaces the server\'s refusal, not a silent no-op', async () => {
    const fetchMock = await renderWorkspace({
      reviewProjection: async () => jsonResponse({ queue: [queueItem()] }),
      intakeReviewAction: async () => jsonResponse({ error: 'Forbidden: coach not assigned to athlete' }, { ok: false, status: 403 }),
    });
    openTab('SHADOW Intel');

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    // The refusal is words, with its reason, never the access layer's "Forbidden:" (UXB-09).
    await waitFor(() => expect(screen.queryByText('Your account cannot do this here. Coach not assigned to athlete.')).not.toBeNull());
    // The item's own local status must not be optimistically flipped on a
    // refused request -- it is still exactly what the server last said.
    expect(screen.queryByText('Status: waiting for review')).not.toBeNull();
    expect(reviewActionCalls(fetchMock)).toHaveLength(1);
  });

  // OFFICE-1: the card shows the case's own status, and sends it.
  test('a case whose latest event reads pending but which is approved shows no action buttons', async () => {
    await renderWorkspace({
      reviewProjection: async () => jsonResponse({ queue: [queueItem({ status: 'pending_review', case_status: 'approved' })] }),
    });
    openTab('SHADOW Intel');

    expect(screen.queryByText('Status: approved')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  test('a 409 shows the server\'s words on the card and reads the queue again', async () => {
    let queueReads = 0;
    await renderWorkspace({
      reviewProjection: async () => {
        queueReads += 1;
        return jsonResponse({ queue: [queueItem(queueReads > 1 ? { status: 'promoted', case_status: 'promoted' } : {})] });
      },
      intakeReviewAction: async () => jsonResponse(
        { error: 'This case changed since your screen read it: it is now promoted. Nothing was saved.', code: 'INTAKE_CASE_CHANGED' },
        { ok: false, status: 409 },
      ),
    });
    openTab('SHADOW Intel');
    const readsBefore = queueReads;

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    await waitFor(() => expect(screen.queryByText(/This case changed since your screen read it/)).not.toBeNull());
    await waitFor(() => expect(queueReads).toBeGreaterThan(readsBefore));
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });

  test('a lost answer says it is not known, never "not applied", and reads the queue again', async () => {
    let queueReads = 0;
    await renderWorkspace({
      reviewProjection: async () => {
        queueReads += 1;
        return jsonResponse({ queue: [queueItem()] });
      },
      intakeReviewAction: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    openTab('SHADOW Intel');
    const readsBefore = queueReads;

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(screen.queryByText(/It is not known whether this went through/)).not.toBeNull());
    expect(screen.queryByText(/not applied/)).toBeNull();
    await waitFor(() => expect(queueReads).toBeGreaterThan(readsBefore));
  });

  test('a review action that never answers ends at its deadline as not known', async () => {
    await renderWorkspace({
      reviewProjection: async () => jsonResponse({ queue: [queueItem()] }),
      intakeReviewAction: (_body, signal) => new Promise<Response>((_, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }),
    });
    openTab('SHADOW Intel');

    jest.useFakeTimers({ advanceTimers: true });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
      await act(async () => { jest.advanceTimersByTime(15_000); });
      await waitFor(() => expect(screen.queryByText(/It is not known whether this went through/)).not.toBeNull());
    } finally {
      jest.useRealTimers();
    }
  });

  // Leftover 2 (PR b): after a lost answer, the busy mark is cleared before
  // the queue is read again, and only the case acted on is held: no buttons
  // until a read that started after the loss comes back.
  const pending = (id: string) => queueItem({ intake_case_id: id, summary: `Intake ${id}` });
  const card = (id: string) => within(document.getElementById(`shadow-intel-${id}`)!);
  function gate() {
    let open!: () => void;
    const shut = new Promise<void>((resolve) => { open = resolve; });
    return { shut, open: () => open() };
  }

  test('while the re-read after a lost answer hangs, another case can be acted on; the case acted on shows Checking…', async () => {
    const reread = gate();
    let reads = 0;
    const fetchMock = await renderWorkspace({
      reviewProjection: async () => {
        reads += 1;
        if (reads > 1) await reread.shut;
        return jsonResponse({ queue: [pending('case_1'), pending('case_2')] });
      },
      intakeReviewAction: async (body) => {
        if (body.intake_case_id === 'case_1') throw new TypeError('Failed to fetch');
        return jsonResponse({ ok: true, intake_case_id: body.intake_case_id, status: 'approved' });
      },
    });
    openTab('SHADOW Intel');

    fireEvent.click(card('case_1').getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(card('case_1').queryByText('Checking…')).not.toBeNull());
    expect(card('case_1').queryByRole('button', { name: 'Approve' })).toBeNull();

    fireEvent.click(card('case_2').getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(card('case_2').queryByText('Status: approved')).not.toBeNull());
    expect(reviewActionCalls(fetchMock).map((call) => call.intake_case_id)).toEqual(['case_1', 'case_2']);

    await act(async () => { reread.open(); });
    await waitFor(() => expect(card('case_1').queryByText('Checking…')).toBeNull());
    expect(card('case_1').getByRole('button', { name: 'Approve' })).toBeDefined();
    // The re-read started before case 2 was approved, so it says nothing
    // about case 2: the card keeps "approved", with no buttons.
    expect(card('case_2').queryByText('Status: approved')).not.toBeNull();
    expect(card('case_2').queryByRole('button', { name: 'Approve' })).toBeNull();
    // "Being read again" is no longer true once it has been.
    expect(card('case_1').queryByText(/being read again/)).toBeNull();
    expect(card('case_1').queryByText(/The queue has been read again: check the status above before acting again\./)).not.toBeNull();
  });

  test("a second case being sent stays busy when the first case's re-read lands", async () => {
    const reread = gate();
    const send = gate();
    let reads = 0;
    const fetchMock = await renderWorkspace({
      reviewProjection: async () => {
        reads += 1;
        if (reads > 1) await reread.shut;
        return jsonResponse({ queue: [pending('case_1'), pending('case_2')] });
      },
      intakeReviewAction: async (body) => {
        if (body.intake_case_id === 'case_1') throw new TypeError('Failed to fetch');
        await send.shut;
        return jsonResponse({ ok: true, intake_case_id: body.intake_case_id, status: 'approved' });
      },
    });
    openTab('SHADOW Intel');

    fireEvent.click(card('case_1').getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(card('case_1').queryByText('Checking…')).not.toBeNull());
    fireEvent.click(card('case_2').getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(reviewActionCalls(fetchMock)).toHaveLength(2));

    await act(async () => { reread.open(); });
    await waitFor(() => expect(card('case_1').queryByText('Checking…')).toBeNull());

    const approve2 = card('case_2').getByRole('button', { name: 'Approve' });
    expect(approve2.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(approve2);
    fireEvent.click(card('case_1').getByRole('button', { name: 'Reject' }));
    expect(reviewActionCalls(fetchMock)).toHaveLength(2);

    await act(async () => { send.open(); });
    await waitFor(() => expect(card('case_2').queryByText('Status: approved')).not.toBeNull());
  });

  test('a queue read that started before the action does not bring the buttons back', async () => {
    const before = gate();
    const after = gate();
    let reads = 0;
    let notes = 0;
    await renderWorkspace({
      reviewProjection: async () => {
        reads += 1;
        if (reads === 2) {
          await before.shut;
          // Read before the action: it does not list the case at all.
          return jsonResponse({ queue: [] });
        }
        if (reads === 3) await after.shut;
        return jsonResponse({ queue: [pending('case_1')] });
      },
      // The first notes read fails, so the tab offers Retry: a queue read to start before the action.
      observationProjection: async () => {
        notes += 1;
        return notes === 1 ? jsonResponse({}, { ok: false, status: 503 }) : jsonResponse({ items: [] });
      },
      intakeReviewAction: async () => { throw new TypeError('Failed to fetch'); },
    });
    openTab('SHADOW Intel');

    fireEvent.click(screen.getByRole('button', { name: 'Retry loading SHADOW queue' }));
    await waitFor(() => expect(reads).toBe(2));
    fireEvent.click(card('case_1').getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(reads).toBe(3));
    expect(card('case_1').queryByText('Checking…')).not.toBeNull();

    await act(async () => { before.open(); });
    expect(card('case_1').queryByText('Checking…')).not.toBeNull();
    expect(card('case_1').queryByRole('button', { name: 'Approve' })).toBeNull();

    await act(async () => { after.open(); });
    await waitFor(() => expect(card('case_1').queryByRole('button', { name: 'Approve' })).not.toBeNull());
  });

  test('while the read after the loss is out, a failed older read leaves the card on "Checking…"', async () => {
    const before = gate();
    const after = gate();
    let reads = 0;
    let notes = 0;
    await renderWorkspace({
      reviewProjection: async () => {
        reads += 1;
        if (reads === 2) { await before.shut; return jsonResponse({}, { ok: false, status: 503 }); }
        if (reads === 3) await after.shut;
        return jsonResponse({ queue: [pending('case_1')] });
      },
      observationProjection: async () => {
        notes += 1;
        return notes === 1 ? jsonResponse({}, { ok: false, status: 503 }) : jsonResponse({ items: [] });
      },
      intakeReviewAction: async () => { throw new TypeError('Failed to fetch'); },
    });
    openTab('SHADOW Intel');

    fireEvent.click(screen.getByRole('button', { name: 'Retry loading SHADOW queue' }));
    await waitFor(() => expect(reads).toBe(2));
    fireEvent.click(card('case_1').getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(reads).toBe(3));

    await act(async () => { before.open(); });
    expect(screen.getByText('The review queue could not be read.')).toBeDefined();
    expect(screen.getByText('Checking…')).toBeDefined();
    expect(screen.queryByText(/Press Retry below/)).toBeNull();

    await act(async () => { after.open(); });
    await waitFor(() => expect(card('case_1').queryByRole('button', { name: 'Approve' })).not.toBeNull());
  });

  test('a notes reply without a list says the notes could not be loaded, not that there are none', async () => {
    await renderWorkspace({ observationProjection: async () => jsonResponse({ ok: true }) });
    openTab('SHADOW Intel');

    expect(screen.getByText('Observations could not be read.')).toBeDefined();
    expect(screen.queryByText('No SHADOW observation items returned.')).toBeNull();
  });

  test('a case off the screen when its approval answer came is not brought back as pending by an older read', async () => {
    const readA = gate();
    const readB = gate();
    const send = gate();
    let reads = 0;
    let notes = 0;
    await renderWorkspace({
      reviewProjection: async () => {
        reads += 1;
        if (reads === 2) { await readA.shut; return jsonResponse({ queue: [pending('case_1')] }); }
        if (reads === 3) await readB.shut;
        return jsonResponse({ queue: [pending('case_1'), pending('case_2')] });
      },
      observationProjection: async () => {
        notes += 1;
        return notes <= 3 ? jsonResponse({}, { ok: false, status: 503 }) : jsonResponse({ items: [] });
      },
      intakeReviewAction: async (body) => {
        await send.shut;
        return jsonResponse({ ok: true, intake_case_id: body.intake_case_id, status: 'approved' });
      },
    });
    openTab('SHADOW Intel');

    // Two reads out, both started before the approval.
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading SHADOW queue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading SHADOW queue' }));
    await waitFor(() => expect(reads).toBe(3));
    fireEvent.click(card('case_2').getByRole('button', { name: 'Approve' }));

    // The first lands without case 2, so its card goes; then the approval answers.
    await act(async () => { readA.open(); });
    expect(document.getElementById('shadow-intel-case_2')).toBeNull();
    await act(async () => { send.open(); });
    // The second, also from before the approval, lists case 2 as pending.
    await act(async () => { readB.open(); });

    await waitFor(() => expect(document.getElementById('shadow-intel-case_2')).not.toBeNull());
    expect(card('case_2').queryByText('Status: approved')).not.toBeNull();
    expect(card('case_2').queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  test('a queue read that started after an approval wins over the answer', async () => {
    let reads = 0;
    let notes = 0;
    await renderWorkspace({
      reviewProjection: async () => {
        reads += 1;
        // Read after the approval: the case is waiting for review again.
        return jsonResponse({ queue: [pending('case_2')] });
      },
      observationProjection: async () => {
        notes += 1;
        return notes === 1 ? jsonResponse({}, { ok: false, status: 503 }) : jsonResponse({ items: [] });
      },
    });
    openTab('SHADOW Intel');

    fireEvent.click(card('case_2').getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(card('case_2').queryByText('Status: approved')).not.toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Retry loading SHADOW queue' }));
    await waitFor(() => expect(card('case_2').queryByText('Status: waiting for review')).not.toBeNull());
    expect(card('case_2').getByRole('button', { name: 'Approve' })).toBeDefined();
    expect(reads).toBe(2);
  });

  test('sending the same case again before its first re-read lands: that re-read does not clear the new send\'s mark', async () => {
    const firstReread = gate();
    const secondSend = gate();
    let reads = 0;
    let notes = 0;
    let sends = 0;
    const fetchMock = await renderWorkspace({
      reviewProjection: async () => {
        reads += 1;
        if (reads === 2) await firstReread.shut;
        return jsonResponse({ queue: [pending('case_1')] });
      },
      observationProjection: async () => {
        notes += 1;
        // The notes fail until the Retry, so the tab keeps offering it.
        return notes <= 2 ? jsonResponse({}, { ok: false, status: 503 }) : jsonResponse({ items: [] });
      },
      intakeReviewAction: async (body) => {
        sends += 1;
        if (sends === 1) throw new TypeError('Failed to fetch');
        await secondSend.shut;
        return jsonResponse({ ok: true, intake_case_id: body.intake_case_id, status: 'approved' });
      },
    });
    openTab('SHADOW Intel');

    fireEvent.click(card('case_1').getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(card('case_1').queryByText('Checking…')).not.toBeNull());
    // Retry: a read after the loss lands first and brings the buttons back.
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading SHADOW queue' }));
    await waitFor(() => expect(card('case_1').queryByRole('button', { name: 'Approve' })).not.toBeNull());
    fireEvent.click(card('case_1').getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(reviewActionCalls(fetchMock)).toHaveLength(2));

    await act(async () => { firstReread.open(); });
    const approve = card('case_1').getByRole('button', { name: 'Approve' });
    expect(approve.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(approve);
    expect(reviewActionCalls(fetchMock)).toHaveLength(2);

    await act(async () => { secondSend.open(); });
    await waitFor(() => expect(card('case_1').queryByText('Status: approved')).not.toBeNull());
  });

  test('a re-read that never answers ends at 15 seconds, and the card says what to do', async () => {
    let reads = 0;
    await renderWorkspace({
      reviewProjection: (signal) => {
        reads += 1;
        if (reads === 1) return Promise.resolve(jsonResponse({ queue: [pending('case_1')] }));
        return new Promise<Response>((_, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      },
      intakeReviewAction: async () => { throw new TypeError('Failed to fetch'); },
    });
    openTab('SHADOW Intel');

    jest.useFakeTimers({ advanceTimers: true });
    try {
      fireEvent.click(card('case_1').getByRole('button', { name: 'Approve' }));
      await waitFor(() => expect(screen.queryByText('Checking…')).not.toBeNull());
      await act(async () => { jest.advanceTimersByTime(15_000); });
      await waitFor(() => expect(screen.queryByText(/The queue could not be read again, so it is not known whether this went through\. Press Retry below/)).not.toBeNull());
      expect(screen.queryByText('Checking…')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test('a double-click sends exactly one review-action request', async () => {
    let releaseAction: (() => void) | undefined;
    const fetchMock = await renderWorkspace({
      reviewProjection: async () => jsonResponse({ queue: [queueItem()] }),
      intakeReviewAction: (body) =>
        new Promise<Response>((resolve) => {
          releaseAction = () => resolve(jsonResponse({ ok: true, intake_case_id: body.intake_case_id, status: 'approved' }));
        }),
    });
    openTab('SHADOW Intel');

    const approveButton = screen.getByRole('button', { name: 'Approve' });
    fireEvent.click(approveButton);
    fireEvent.click(approveButton);

    expect(reviewActionCalls(fetchMock)).toHaveLength(1);

    await act(async () => {
      releaseAction?.();
    });
    await waitFor(() => expect(screen.queryByText('Status: approved')).not.toBeNull());
    expect(reviewActionCalls(fetchMock)).toHaveLength(1);
  });
});

// Authored notices and motivational copy are data, so the workspace has to ask
// for its own surface and has to survive the answer -- including no answer at
// all.
describe('the review queue admits what it is not showing', () => {
  function queueItem(id: string, overrides: Record<string, unknown> = {}) {
    return {
      intake_case_id: id,
      status: 'pending_review',
      summary: `New athlete intake ${id}`,
      document_count: 1,
      updated_at: '2026-08-01T00:00:00.000Z',
      ...overrides,
    };
  }

  // The panel rendered slice(0, 6) against a request for 20, so fourteen
  // pending cases could sit behind the last card with nothing on screen
  // suggesting they existed. On a queue of decisions waiting on a person, an
  // undisclosed cap means the work silently disappears.
  test('renders every case it fetched, not the first six', async () => {
    const ten = Array.from({ length: 10 }, (_, i) => queueItem(`case_${i}`));
    await renderWorkspace({
      reviewProjection: async () => jsonResponse({ queue: ten, total: 10 }),
    });
    openTab('SHADOW Intel');

    await waitFor(() => {
      expect(screen.getByText('New athlete intake case_9')).toBeTruthy();
    });
    expect(screen.getByText('New athlete intake case_6')).toBeTruthy();
  });

  test('states how many cases exist beyond the ones listed', async () => {
    const twenty = Array.from({ length: 20 }, (_, i) => queueItem(`case_${i}`));
    await renderWorkspace({
      reviewProjection: async () => jsonResponse({ queue: twenty, total: 34 }),
    });
    openTab('SHADOW Intel');

    await waitFor(() => {
      expect(screen.getByText(/Showing 20 of 34/)).toBeTruthy();
    });
    expect(screen.getByText(/14 more cases are in the queue/)).toBeTruthy();
  });

  test('says nothing when it is showing the whole queue', async () => {
    await renderWorkspace({
      reviewProjection: async () => jsonResponse({ queue: [queueItem('case_1')], total: 1 }),
    });
    openTab('SHADOW Intel');

    await waitFor(() => {
      expect(screen.getByText('New athlete intake case_1')).toBeTruthy();
    });
    expect(screen.queryByText(/Showing/)).toBeNull();
  });

  // A projection that omits `total` must not produce "Showing 3 of undefined".
  test('stays quiet rather than guessing when the projection reports no total', async () => {
    const three = Array.from({ length: 3 }, (_, i) => queueItem(`case_${i}`));
    await renderWorkspace({
      reviewProjection: async () => jsonResponse({ queue: three }),
    });
    openTab('SHADOW Intel');

    await waitFor(() => {
      expect(screen.getByText('New athlete intake case_0')).toBeTruthy();
    });
    expect(screen.queryByText(/Showing/)).toBeNull();
    expect(screen.queryByText(/undefined/)).toBeNull();
  });

  test('uses the singular for a single withheld case', async () => {
    const two = Array.from({ length: 2 }, (_, i) => queueItem(`case_${i}`));
    await renderWorkspace({
      reviewProjection: async () => jsonResponse({ queue: two, total: 3 }),
    });
    openTab('SHADOW Intel');

    await waitFor(() => {
      expect(screen.getByText(/1 more case is in the queue/)).toBeTruthy();
    });
  });
});

describe('authored announcements on the coach workspace', () => {
  function announcementRequests(fetchMock: jest.Mock): Array<Record<string, unknown>> {
    return fetchMock.mock.calls
      .filter((call) => String(call[0]).includes('/api/pilot/announcements/get'))
      .map((call) => JSON.parse(String((call[1] as RequestInit | undefined)?.body ?? '{}')) as Record<string, unknown>);
  }

  test('the workspace asks for its own placement, for both kinds', async () => {
    const fetchMock = await renderWorkspace();

    expect(announcementRequests(fetchMock)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ placement: 'coach_workspace', kind: 'notice' }),
        expect.objectContaining({ placement: 'coach_workspace', kind: 'motivation' }),
      ]),
    );
  });

  test('live motivational copy is drawn where the coach will see it', async () => {
    await renderWorkspace({
      announcements: async () => jsonResponse({ ok: true, announcements: [announcement()] }),
    });

    expect(screen.queryByText('Lock the room in before the first bell.')).not.toBeNull();
    expect(screen.queryByText('From the Gym')).not.toBeNull();
  });

  test('nothing live leaves no heading and no empty box behind', async () => {
    await renderWorkspace();

    expect(screen.queryByText('From the Gym')).toBeNull();
    expect(screen.queryByText('Gym Notices')).toBeNull();
  });

  test('a failed announcements read leaves the rest of the workspace working', async () => {
    wearTheOldLook();
    await renderWorkspace({
      announcements: async () => {
        throw new Error('announcements offline');
      },
    });

    expect(screen.queryByText('From the Gym')).toBeNull();
    // The masthead. It named the workspace on every tab until the approved
    // board (AF-09) put the open surface in the heading and the workspace's
    // name on the line under it -- this checks the line, which is the half
    // that does not move when the coach changes tabs.
    expect(screen.queryByText('Coach workspace · Live session management')).not.toBeNull();

    // Another tab still opens (the Floor tab this used to open is gone: lane 6C7, 7a-1).
    openTab('Goals');
    expect(screen.getByRole('button', { name: /^Goals\b/ }).getAttribute('aria-current')).toBe('page');
  });
});

// The readiness feed (register module 169): real statuses from fresh
// check-ins color the roster; everyone else stays UNKNOWN, and unknown is
// never presented as clear. A failed feed must look like "no signal", never
// like "zero flags".
describe('roster readiness comes from the board feed, honestly', () => {
  const threeAthletes = () =>
    jsonResponse({
      items: [
        { athlete_id: 'ath_1', full_name: 'Jordan P.' },
        { athlete_id: 'ath_2', full_name: 'Sam R.' },
        { athlete_id: 'ath_3', full_name: 'Rosa D.' },
      ],
    });

  /** A board entry from a method somebody actually established. Nothing in
   *  production produces one today -- that is the point of the gate -- so the
   *  cases that need an authoritative band have to construct it. */
  const validatedEntry = (athleteId: string, status: string, score: number) => ({
    athlete_id: athleteId,
    status,
    score,
    measured_at: '2026-08-15T12:00:00.000Z',
    method: 'established_instrument',
    reliability_status: 'ESTABLISHED',
    validity_status: 'ESTABLISHED',
    evidence_class: 'ESTABLISHED',
  });

  test('validated statuses color the tile and the absent athlete stays unknown, said out loud', async () => {
    await renderWorkspace({
      athletesList: threeAthletes,
      readinessBoard: () => jsonResponse({
        items: [validatedEntry('ath_1', 'GREEN', 8), validatedEntry('ath_2', 'RED', 2)],
      }),
    });

    // One RED, zero YELLOW; ath_3 has no fresh reading and is counted as
    // unknown rather than silently folded into "no alerts".
    expect(screen.getByText(/1 to adjust the plan, 0 to check in with, 1 not tracked \(not tracked is not clear\)/)).toBeTruthy();
    expect(screen.queryByText(/No fresh readiness check-ins/)).toBeNull();
  });

  /* THE GATE ITSELF. The same two entries, from the method every stored row
     actually has, must NOT become a band. GREEN/YELLOW/RED here is an
     authoritative reading a coach acts on; a staff judgement cannot carry it.
     The athletes fall back to unknown -- which this tile already refuses to
     read as "clear" -- and the judgements are still shown, as judgements. */
  test('an unvalidated reading is not promoted into a RED or YELLOW count', async () => {
    await renderWorkspace({
      athletesList: threeAthletes,
      readinessBoard: () => jsonResponse({
        items: [
          {
            athlete_id: 'ath_1', status: 'GREEN', score: 8,
            measured_at: '2026-08-15T12:00:00.000Z',
            method: 'staff_entered_intake',
            reliability_status: 'UNVALIDATED - PPBF MUST ESTABLISH',
            validity_status: 'UNKNOWN',
          },
          {
            athlete_id: 'ath_2', status: 'RED', score: 2,
            measured_at: '2026-08-15T12:00:00.000Z',
            method: 'staff_entered_intake',
            reliability_status: 'UNVALIDATED - PPBF MUST ESTABLISH',
            validity_status: 'UNKNOWN',
          },
        ],
      }),
    });

    expect(screen.getByText(/0 to adjust the plan, 0 to check in with, 3 not tracked \(not tracked is not clear\)/)).toBeTruthy();
    // Not deleted, not hidden: still on screen, as something written down.
    expect(screen.getByText(/staff judgement\(s\) recorded but not counted above/i)).toBeTruthy();
    expect(screen.getByText(/written down, not measured/i)).toBeTruthy();
    // AND NOT "No signal". A feed that answered is not a feed that failed --
    // gating the bands made every athlete unknown, which briefly flipped this
    // tile to the failure copy and took the caveat down with it.
    expect(screen.queryByText('No signal')).toBeNull();
  });

  // The scores driving these colours are typed by staff during intake review;
  // no validated formula produces them (see
  // docs/capabilities/READINESS_PROVENANCE_FACTS.md). The rule that already
  // governs assessment results -- a value is never read without its
  // measurement properties -- applies here too.
  test('an unvalidated readiness method is caveated beside the count, not hidden in a help panel', async () => {
    await renderWorkspace({
      athletesList: threeAthletes,
      readinessBoard: () => jsonResponse({
        items: [
          {
            athlete_id: 'ath_1',
            status: 'GREEN',
            score: 8,
            measured_at: '2026-08-15T12:00:00.000Z',
            method: 'staff_entered_intake',
            reliability_status: 'UNVALIDATED - PPBF MUST ESTABLISH',
            validity_status: 'UNKNOWN',
            evidence_class: 'INSUFFICIENT EVIDENCE',
          },
        ],
      }),
    });

    expect(screen.getByText(/entered by staff during intake review/i)).toBeTruthy();
    expect(screen.getByText(/not as a measurement/i)).toBeTruthy();
  });

  /* PER ATHLETE, NOT ACROSS THE FEED. This was `items.some(...)`: one validated
     reading anywhere in the organization retired the caveat for every athlete
     on the tile, including the ones still carrying staff judgements. A mixed
     feed is exactly what the first validated method will produce, and it is
     exactly when the old flag went quiet. */
  test('one validated reading does not retire the caveat for the unvalidated ones', async () => {
    await renderWorkspace({
      athletesList: threeAthletes,
      readinessBoard: () => jsonResponse({
        items: [
          validatedEntry('ath_1', 'GREEN', 8),
          {
            athlete_id: 'ath_2', status: 'RED', score: 2,
            measured_at: '2026-08-15T12:00:00.000Z',
            method: 'staff_entered_intake',
            reliability_status: 'UNVALIDATED - PPBF MUST ESTABLISH',
            validity_status: 'UNKNOWN',
          },
        ],
      }),
    });

    // ath_1 is a real reading; ath_2 and ath_3 are not, and the caveat says so
    // rather than disappearing because ath_1 qualified.
    expect(screen.getByText(/staff judgement\(s\) recorded but not counted above/i)).toBeTruthy();
  });

  // Fail-closed: a feed that omits provenance entirely (an older server, or a
  // shape change) must be treated as unvalidated, never as validated-by-absence.
  test('a feed carrying no provenance at all is still caveated', async () => {
    await renderWorkspace({
      athletesList: threeAthletes,
      readinessBoard: () => jsonResponse({
        items: [
          { athlete_id: 'ath_1', status: 'GREEN', score: 8, measured_at: '2026-08-15T12:00:00.000Z' },
        ],
      }),
    });

    expect(screen.getByText(/entered by staff during intake review/i)).toBeTruthy();
  });

  // The caveat must not become a permanent fixture nobody can remove: it is
  // computed from the feed, so an established method retires it automatically.
  test('a validated method retires the caveat without a code change', async () => {
    await renderWorkspace({
      athletesList: threeAthletes,
      readinessBoard: () => jsonResponse({
        items: [
          {
            athlete_id: 'ath_1',
            status: 'GREEN',
            score: 8,
            measured_at: '2026-08-15T12:00:00.000Z',
            method: 'some_future_validated_method',
            reliability_status: 'ESTABLISHED',
            validity_status: 'ESTABLISHED',
            evidence_class: 'ESTABLISHED',
          },
        ],
      }),
    });

    // The tile is live (one GREEN reading, two athletes without one), so the
    // caveat's absence is a real decision rather than the tile being empty.
    expect(screen.getByText(/0 to adjust the plan, 0 to check in with, 2 not tracked/)).toBeTruthy();
    expect(screen.queryByText(/entered by staff during intake review/i)).toBeNull();
  });

  // Was "reads as no signal": "No fresh readiness check-ins" is still a claim a
  // failed read cannot support (Lane 14, batch 3), so the tile says it failed.
  test('a failed feed reads as could-not-be-read, never as zero flags or no check-ins', async () => {
    wearTheOldLook();
    await renderWorkspace({
      athletesList: threeAthletes,
      readinessBoard: () => jsonResponse({}, { ok: false, status: 500 }),
    });

    expect(screen.getByText(/Readiness could not be read/)).toBeTruthy();
    expect(screen.getByText(/do not read this as .zero flags./)).toBeTruthy();
    expect(screen.queryByText('No signal')).toBeNull();
    expect(screen.queryByText(/No fresh readiness check-ins/)).toBeNull();
  });

  test('a healthy feed with no fresh check-ins reads the same as no signal', async () => {
    await renderWorkspace({ athletesList: threeAthletes });

    expect(screen.getByText('No signal')).toBeTruthy();
  });
});

// The read side of ParentHub's "Sent to your child's coach": the barrier
// panel is where that promise is kept, so its two hazards are pinned -- a
// report rendering as a coach's note, and a failed read rendering as an
// empty inbox.
describe('family barrier reports', () => {
  test('a report is attributed to a guardian, named for the child, and shown in full', async () => {
    await renderWorkspace({
      barrierReports: async () => jsonResponse({
        ok: true,
        truncated: false,
        barrierReports: [{
          note_id: 'note-1',
          athlete_id: 'ath-1',
          athlete_name: 'Rosa Delgado',
          reporter_role: 'parent',
          note_type: 'transportation_barrier',
          note_text: 'We lost our ride on Tuesdays.',
          created_at: '2026-08-10T10:00:00.000Z',
        }],
      }),
    });

    expect(screen.getByText('Rosa Delgado')).not.toBeNull();
    expect(screen.getByText(/Getting to the gym/)).not.toBeNull();
    expect(screen.getByText(/reported by a guardian/)).not.toBeNull();
    expect(screen.getByText('We lost our ride on Tuesdays.')).not.toBeNull();
  });

  test('a failed read never renders as "no family asked for help"', async () => {
    await renderWorkspace({
      barrierReports: async () => jsonResponse({ error: 'offline' }, { ok: false, status: 500 }),
    });

    expect(screen.getByText(/Do not read this as .no family asked for/)).not.toBeNull();
    expect(screen.queryByText(/No guardian on your roster has reported a barrier/)).toBeNull();
  });

  test('an empty inbox says a report would appear here, not that none was ever sent', async () => {
    await renderWorkspace();

    expect(screen.getByText(/No guardian on your roster has reported a barrier/)).not.toBeNull();
  });
});

describe('the hub links to the session-delivery surfaces', () => {
  // The delivery loop worked end to end while nothing linked to it: the
  // scripts page, floor groups, the drill library, the cue library and the
  // template catalog were all reachable only by typing the URL. These pin
  // that each stays one tap from the dashboard. Session Plans left this row on
  // 2026-10-03: the floor board's Run the Room is the one door to it on the
  // Dashboard (coachFloorFocus.test.tsx). Since lane 6C7's 7a-2 the links are
  // in the home's four jobs (Class and Plan, stage 2 section 3.4 row 21), by
  // their door labels; coachHomeLayout.test.tsx pins which job holds each.
  test.each([
    '/coach/floor-groups',
    '/coach/drills',
    '/coach/cue-library',
    '/coach/workout-templates',
    '/schedule',
  ])('the dashboard links %s', async (href) => {
    await renderWorkspace();

    const label = BUILDING.find((door) => door.href === href)?.label;
    expect(label).toBeTruthy();
    const link = screen.getAllByRole('link', { name: label }).find((candidate) => candidate.getAttribute('href') === href);
    expect(link).toBeTruthy();
  });

  // Operations V1 (2026-08-21): the SHADOW Chat launcher and the Rabbit Hole
  // shortcut left the quick-action row -- a coach's Quick Actions are
  // operational work. Neither surface lost any access: the SHADOW Intel tab
  // below remains the coach's own intelligence surface, and /rabbit-holes
  // keeps its corridor door for the coach role.
  test('the lab shortcuts are gone from Quick Actions, and SHADOW Intel stays', async () => {
    await renderWorkspace();

    expect(screen.queryByRole('link', { name: /SHADOW Chat/ })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Write a Rabbit Hole' })).toBeNull();
    // The tab row is the one door to SHADOW Intel; the Quick Actions copy of
    // it left on 2026-10-03, along with Open Live Floor and Process Tasks.
    expect(screen.getByRole('button', { name: /^SHADOW Intel/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open SHADOW Intel' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Live Floor' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Process Tasks' })).toBeNull();
  });
});

// pilot.sessions.rpe is nullable as of
// pilot_slice_postgres_session_rpe_semantics_migration.sql, and the review
// picker labels each session with its RPE. normalizeReviewableSession ran
// `Number(record.rpe)` straight into `Number.isFinite`, and since Number(null)
// is 0 and Number.isFinite(0) is true, every unrated session was labelled for a
// coach as "RPE 0" -- a self-report the athlete never gave, on the screen where
// a coach decides what to say about that session.
describe('the review picker does not invent an RPE for a session nobody rated', () => {
  async function sessionOptionLabel(row: Record<string, unknown>): Promise<string> {
    await renderWorkspace({
      athletesList: () => jsonResponse({ items: [{ athlete_id: 'ath_1', full_name: 'Jordan P.' }] }),
      sessionsList: () => jsonResponse({ items: [row] }),
    });
    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');

    const option = screen
      .getAllByRole('option')
      .find((element) => (element as HTMLOptionElement).value === 'session_1');
    expect(option).toBeTruthy();
    return option?.textContent ?? '';
  }

  test('a null RPE is left off the label rather than shown as 0', async () => {
    const label = await sessionOptionLabel(sessionRow('session_1', { rpe: null }));
    expect(label).not.toMatch(/RPE/);
    expect(label).not.toMatch(/RPE 0/);
    // The rest of the label is real stored data and still has to be there.
    expect(label).toContain('Aug 10, 2026');
    expect(label).toContain('completed');
  });

  test('a missing rpe key is left off the label too', async () => {
    const withoutRpe = sessionRow('session_1');
    delete withoutRpe.rpe;
    expect(await sessionOptionLabel(withoutRpe)).not.toMatch(/RPE/);
  });

  // The other half of the same rule: 0 is a real rung on this scale, so a
  // session the athlete genuinely rated 0 must still be labelled 0.
  test('a genuine RPE of 0 is still shown as 0', async () => {
    expect(await sessionOptionLabel(sessionRow('session_1', { rpe: 0 }))).toContain('RPE 0');
  });

  test('an ordinary reading is unaffected', async () => {
    expect(await sessionOptionLabel(sessionRow('session_1', { rpe: 6 }))).toContain('RPE 6');
  });
});

/*
 * COACH SELF-DEVELOPMENT: the hub's last two "not built" claims.
 *
 * The Goals tab said "There is no backend feed for coach goals yet, so this
 * section is always empty", and the Development tab said "There is no backend
 * store for completion yet". Both were true when written. Both stopped being
 * true when /api/pilot/coach/development shipped, and a coach reading either
 * one keeps their development in a notebook.
 *
 * The other half of this is a fabrication rather than a denial, and it is the
 * more dangerous of the two: the Goals tab shipped with three hardcoded goals
 * carrying progress bars -- "68%", "45%" -- rendered identically for every
 * coach who logged in. The goals were deleted; the BAR AND THE PERCENTAGE
 * STAYED, dead code over an always-empty list, waiting for somebody to point a
 * real feed at them. That is exactly what this slice does, so the shape is
 * asserted gone rather than assumed gone.
 */
function developmentGoalRow(overrides: Record<string, unknown> = {}) {
  return {
    goal_id: 'goal-1',
    title: 'Corner work under pressure',
    development_focus: 'Keep the anxious kids in the room during hard rounds.',
    target_on: '2026-12-01',
    status: 'draft',
    ...overrides,
  };
}

function developmentActivityRow(overrides: Record<string, unknown> = {}) {
  return {
    activity_id: 'act-1',
    title: 'Youth coaching clinic',
    provider: 'USA Boxing',
    occurred_on: '2026-03-12',
    duration_minutes: 180,
    ...overrides,
  };
}

describe("the hub reads the coach's own development record", () => {
  test('the Goals tab no longer denies that a coach-goal backend exists', async () => {
    await renderWorkspace({
      development: () => jsonResponse({ ok: true, goals: [developmentGoalRow()], activities: [] }),
    });
    openTab('Goals');

    expect(screen.queryByText(/no backend feed for coach goals/i)).toBeNull();
    expect(screen.queryByText(/Planned — Not Yet Implemented/)).toBeNull();
    expect(screen.queryByText('Corner work under pressure')).not.toBeNull();
    expect(screen.queryByText(/Keep the anxious kids in the room/)).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Write or change a goal' }).getAttribute('href'))
      .toBe('/coach/development');
  });

  test('the Development tab no longer denies that recorded work can be stored', async () => {
    await renderWorkspace({
      development: () => jsonResponse({
        ok: true, goals: [], activities: [developmentActivityRow()],
      }),
    });
    openTab('Your Growth');

    expect(screen.queryByText(/no backend store for completion/i)).toBeNull();
    expect(screen.queryByText('Youth coaching clinic')).not.toBeNull();
    expect(screen.queryByText('March 12, 2026 · USA Boxing')).not.toBeNull();
  });

  test('the hub actually reads the development route rather than assuming an answer', async () => {
    const fetchMock = await renderWorkspace();
    const called = fetchMock.mock.calls.some(([url]) =>
      String(url).includes('/api/pilot/coach/development'));
    expect(called).toBe(true);
  });

  test('NO PROGRESS BAR AND NO PERCENTAGE survives against a real goal', async () => {
    await renderWorkspace({
      development: () => jsonResponse({
        ok: true,
        goals: [
          developmentGoalRow(),
          developmentGoalRow({ goal_id: 'goal-2', title: 'Read the room', status: 'active' }),
        ],
        activities: [],
      }),
    });
    openTab('Goals');

    /* The dead bar this slice removed rendered `{goal.progress}%` inside the
       goal's own card, above a div whose width was set from it. Both shapes
       are asserted absent -- the word, and the element that would draw one
       without it.

       Scoped to the card, because an unscoped /Progress/i match hits the
       dashboard's "No session in progress" line, which renders whatever tab is
       open and has nothing to do with this.

       `.mat-leather`, not `div`: the first version of this said
       `.closest('div')`, which lands on the flex row holding the title and the
       badge -- NOT the card. A mutation adding a progress bar below that row
       survived it. The card is the mat-leather panel, and that is what has to
       be free of one. */
    const card = screen.getByText('Corner work under pressure').closest('.mat-leather') as HTMLElement;
    expect(card.textContent ?? '').not.toMatch(/progress/i);
    expect(card.textContent ?? '').not.toMatch(/\d+\s*%/);
    expect(card.querySelectorAll('[style*="width"]')).toHaveLength(0);
    expect(document.querySelectorAll('progress')).toHaveLength(0);
    expect(document.querySelectorAll('[role="progressbar"]')).toHaveLength(0);

    // Guards the guard: both goals really did render.
    expect(screen.queryByText('Read the room')).not.toBeNull();
  });

  test('a goal with no target date shows no date line rather than an empty "Due:"', async () => {
    await renderWorkspace({
      development: () => jsonResponse({
        ok: true, goals: [developmentGoalRow({ target_on: null })], activities: [],
      }),
    });
    openTab('Goals');

    expect(screen.queryByText('Corner work under pressure')).not.toBeNull();
    expect(screen.queryByText(/Target date/)).toBeNull();
    expect(document.body.textContent ?? '').not.toContain('Due:');
    expect(document.body.textContent ?? '').not.toContain('null');
  });

  test('a failed development read is UNAVAILABLE, not "you have written nothing down"', async () => {
    await renderWorkspace({ development: () => jsonResponse({}, { ok: false, status: 503 }) });
    openTab('Goals');

    expect(screen.queryByText(/goals could not be read/i)).not.toBeNull();
    // The claim this must never collapse into. A coach who reads it writes
    // down a goal they already had.
    expect(screen.queryByText(/have not written down a development goal/i)).toBeNull();
  });

  test('a failed development read does not blank the credential panel beside it', async () => {
    await renderWorkspace({
      development: () => jsonResponse({}, { ok: false, status: 503 }),
      credentials: () => jsonResponse({ ok: true, items: [credentialRow()] }),
    });
    openTab('Your Growth');

    // Two records of very different standing on one tab. One read failing
    // must not take the other down with it -- the credential panel is the
    // verified one, and it answered.
    expect(screen.queryByText('SafeSport Training')).not.toBeNull();
    expect(screen.queryByText('Current')).not.toBeNull();
    expect(screen.queryByText(/development record could not be read/i)).not.toBeNull();
  });

  test('recorded work is never presented as a verified credential', async () => {
    await renderWorkspace({
      development: () => jsonResponse({
        ok: true,
        goals: [],
        activities: [developmentActivityRow({
          title: 'SafeSport refresher', provider: 'US Center for SafeSport',
        })],
      }),
    });
    openTab('Your Growth');

    // A coach may well log this. What must never appear with it is a band, an
    // expiry or the word verified -- that record lives in
    // pilot.person_clearances and an administrator confirms it.
    expect(screen.queryByText('SafeSport refresher')).not.toBeNull();
    // The panel says plainly which record is the verified one, rather than
    // leaving a coach to work out that this list is not it.
    expect(screen.queryByText(/Self-entered/i)).not.toBeNull();
    /* Scoped to the ROW, not the panel: the panel's own sentence contains the
       word "verified" on purpose, and asserting over the whole panel would
       force that sentence to be deleted to make a test pass. What must carry
       no verification language is the entry itself. */
    const row = screen.getByText('SafeSport refresher').closest('li') as HTMLElement;
    expect(row.textContent ?? '').not.toMatch(/verified|expires|awaiting review|current/i);
    expect(row.querySelectorAll('.badge')).toHaveLength(0);
  });
});

/*
 * A GOAL STATE THIS BUILD DOES NOT KNOW.
 *
 * The status union was written down three times -- server, hub, standalone
 * page -- so a fifth state added server-side compiled clean everywhere and
 * failed only once a coach had one. The union now has one home
 * (src/shared/coachDevelopment.ts) and both surfaces read it, but a client is
 * always some deploys behind a server, so an unknown state still has to
 * render, and it has to render honestly.
 */
describe('a goal state the hub does not recognise', () => {
  const unknownStatusGoal = () => jsonResponse({
    ok: true,
    goals: [developmentGoalRow({ status: 'paused' })],
    activities: [],
  });

  test('the card survives, rather than taking the tab down with it', async () => {
    await renderWorkspace({ development: unknownStatusGoal });
    openTab('Goals');

    expect(screen.queryByText('Corner work under pressure')).not.toBeNull();
    expect(screen.queryByText(/goals could not be read/i)).toBeNull();
  });

  test('the state is shown as the word it arrived as, never as a state we do know', async () => {
    await renderWorkspace({ development: unknownStatusGoal });
    openTab('Goals');

    const card = screen.getByText('Corner work under pressure').closest('.mat-leather') as HTMLElement;
    expect(card.textContent ?? '').toContain('paused');
    for (const known of ['Draft', 'Working on it', 'Completed', 'Cancelled']) {
      expect([known, (card.textContent ?? '').includes(known)]).toEqual([known, false]);
    }
  });

  /* THE FALLBACK'S SHAPE, which nothing checked. It supplied a `className`
     while this render reads `badge.tone`, so an unknown status produced
     `class="badge badge--undefined"` and no glyph -- a badge that renders as
     an unstyled word. TypeScript could not see it: Record<K, V> indexing is
     typed non-nullable, so `?? fallback` narrows to the left operand and the
     fallback is checked against nothing at all. */
  test('the badge is a real neutral badge, not an undefined one', async () => {
    await renderWorkspace({ development: unknownStatusGoal });
    openTab('Goals');

    const card = screen.getByText('Corner work under pressure').closest('.mat-leather') as HTMLElement;
    const badge = card.querySelector('.badge') as HTMLElement;
    expect(badge).not.toBeNull();
    expect(badge.className).toContain('badge--filed');
    expect(badge.className).not.toContain('undefined');
    expect(document.querySelectorAll('[class*="badge--undefined"]')).toHaveLength(0);
    // 'neutral' renders the open circle. No glyph at all is what the broken
    // shape produced.
    expect(badge.textContent ?? '').toContain('◌');
  });

  test('a known state is unaffected and still reads in the shared wording', async () => {
    await renderWorkspace({
      development: () => jsonResponse({
        ok: true, goals: [developmentGoalRow({ status: 'active' })], activities: [],
      }),
    });
    openTab('Goals');

    const card = screen.getByText('Corner work under pressure').closest('.mat-leather') as HTMLElement;
    expect(card.textContent ?? '').toContain('Working on it');
  });
});

/*
 * DATES READ AS DAYS, NOT AS COLUMNS. These are calendar days a coach typed,
 * and 'YYYY-MM-DD' is the storage spelling, not a rendering. formatGymDay
 * formats a date-only value in UTC deliberately -- it was parsed as UTC
 * midnight, so any other zone can only move it backwards a day.
 */
describe("the hub's development dates are days", () => {
  test('a goal target date is written out', async () => {
    await renderWorkspace({
      development: () => jsonResponse({
        ok: true, goals: [developmentGoalRow({ target_on: '2026-12-01' })], activities: [],
      }),
    });
    openTab('Goals');

    expect(screen.queryByText('Target date December 1, 2026')).not.toBeNull();
    expect(document.body.textContent ?? '').not.toContain('2026-12-01');
  });

  test('a date on the first of a month does not slip to the last of the one before', async () => {
    await renderWorkspace({
      development: () => jsonResponse({
        ok: true, goals: [developmentGoalRow({ target_on: '2026-01-01' })], activities: [],
      }),
    });
    openTab('Goals');

    expect(screen.queryByText('Target date January 1, 2026')).not.toBeNull();
    expect(document.body.textContent ?? '').not.toContain('December 31, 2025');
  });
});

/*
 * ONE ATHLETE'S SESSIONS UNDER ANOTHER ATHLETE'S NAME.
 *
 * loadReviewSessions checked `reviewAthleteRef.current !== athleteId` once,
 * straight after `await fetch`. Reading the body is a SECOND suspension
 * point, and a coach who changed athlete during it landed the previous
 * athlete's session list under the new athlete's name -- one athlete's
 * training record attributed to another, with nothing on screen saying so.
 *
 * The existing "switching athletes clears the panel" test above cannot see
 * this: it switches between two loads that have already finished.
 */
describe('a slow session read that lands after the coach moved on', () => {
  function deferredBody(body: unknown): { response: Response; release: () => void } {
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const response = {
      ok: true,
      status: 200,
      json: async () => { await gate; return body; },
    } as unknown as Response;
    return { response, release };
  }

  test("the stale athlete's sessions never replace the athlete the coach is on", async () => {
    const stale = deferredBody({ items: [sessionRow('session_stale', { date: '2026-01-01' })] });

    await renderWorkspace({
      athletesList: () =>
        jsonResponse({
          items: [
            { athlete_id: 'ath_1', full_name: 'Jordan P.' },
            { athlete_id: 'ath_2', full_name: 'Sam R.' },
          ],
        }),
      sessionsList: (athleteId: string) =>
        athleteId === 'ath_1'
          ? stale.response
          : jsonResponse({ items: [sessionRow('session_fresh', { date: '2026-08-10' })] }),
    });

    openTab('Athlete Reviews');
    // Parks inside `await response.json()` -- the fetch has resolved and the
    // first guard has already passed.
    await pickReviewAthlete('ath_1');
    // The coach moves on. This load completes.
    await pickReviewAthlete('ath_2');

    const optionValues = () =>
      screen.queryAllByRole('option').map((element) => (element as HTMLOptionElement).value);
    expect(optionValues()).toContain('session_fresh');

    // Now the abandoned read finishes.
    await act(async () => { stale.release(); });

    expect(optionValues()).toContain('session_fresh');
    expect(optionValues()).not.toContain('session_stale');
  });
});

/*
 * THE SUMMARY ROW AT THE TOP OF THE COACH'S OWN SCREEN.
 *
 * Four tiles and one empty-floor line, and every one of them was making a
 * claim from something the platform does not actually read. This is the
 * highest-traffic surface in the building -- it is what a coach sees before
 * anything else -- and it is the last place in the room where the null
 * contract ParentSummaryPanel documents had not been applied.
 */
describe('the coach summary row claims only what was actually read', () => {
  const roster = () => jsonResponse({
    items: [
      { athlete_id: 'ath_1', full_name: 'Jordan P.' },
      { athlete_id: 'ath_2', full_name: 'Rosa D.' },
    ],
  });

  test('a coach with a roster is not told nobody is assigned to them', async () => {
    /* THE ONE THAT WAS WRONG FOR EVERY COACH, ALWAYS. The empty-floor branch
       keyed off athletes whose attendance was not 'Unknown', and loadAthletes
       hardcodes 'Unknown' for all of them because no attendance feed exists.
       So the count was permanently 0 and this sentence printed above every
       real roster in the gym. */
    await renderWorkspace({ athletesList: roster });
    // The summary row is off the Dashboard (the floor board's gauges cover it there).
    openTab('Goals');

    expect(screen.queryByText(/Nobody is assigned to you yet/i)).toBeNull();
  });

  test('a coach who genuinely has nobody is still told so', async () => {
    // The other direction. An empty floor is a real state and keeps its line;
    // it is just no longer the only state the panel can reach.
    await renderWorkspace({ athletesList: () => jsonResponse({ items: [] }) });
    // The summary row is off the Dashboard (the floor board's gauges cover it there).
    openTab('Goals');

    expect(screen.queryByText(/Nobody is assigned to you yet/i)).not.toBeNull();
  });

  /* Read ONE named tile's value, by walking from its label to the tile.
     A bare queryAllByText('Unavailable') is not good enough here and proved
     it: the word appears elsewhere on this screen, so that assertion passed
     against a panel still printing 0 on every tile. The mutation survived
     until this helper replaced it. */
  function tileValue(label: string): string {
    const labels = Array.from(document.querySelectorAll('.stat-label, .t-label'))
      .filter((node) => node.textContent?.trim() === label);
    expect(labels).toHaveLength(1);
    const tile = labels[0].parentElement;
    // The label itself is stripped so only the value remains to assert on.
    return (tile?.textContent ?? '').replace(label, '').trim();
  }

  const INJURIES_ELSEWHERE = 'Injuries: on Athlete Safety. This page does not count them.';

  test('the summary tiles say Unavailable rather than 0 when nothing answered', async () => {
    /* coachTasks is empty whenever the review queue read failed, so both
       counts derived from it were 0 -- a confident "nothing waiting for you"
       over a queue nobody could look at. And injuryFlag is null for every
       athlete: this page counts no injuries, and its tile says where they are. */
    await renderWorkspace({
      athletesList: roster,
      reviewProjection: async () => jsonResponse({}, { ok: false, status: 503 }),
    });
    // The summary row is off the Dashboard (the floor board's gauges cover it there).
    openTab('Goals');

    for (const label of ['Reviews', 'Due']) {
      expect([label, tileValue(label)]).toEqual([label, 'Unavailable']);
    }
    expect(tileValue('Injuries')).toBe(INJURIES_ELSEWHERE);
  });

  test('a real count still renders as a number, including a real zero', async () => {
    /* The other direction, and the one that keeps the fix honest: a panel
       that printed "Unavailable" unconditionally would satisfy the test above
       while telling a coach nothing. A queue that WAS read and holds nothing
       is the good news they came for. */
    await renderWorkspace({ athletesList: roster });
    // The summary row is off the Dashboard (the floor board's gauges cover it there).
    openTab('Goals');

    expect(tileValue('Reviews')).toBe('0');
    expect(tileValue('Due')).toBe('0');
    // This page counts no injuries, so even on a good read the tile says where they are, never a number.
    expect(tileValue('Injuries')).toBe(INJURIES_ELSEWHERE);
    const injuries = screen.getByText('Injuries', { selector: '.t-label' }).parentElement as HTMLElement;
    expect(within(injuries).getByRole('link', { name: 'Athlete Safety' }).getAttribute('href')).toBe('/coach/athlete-safety');
  });

  test('the Open Reviews tile says the queue could not be read, not "0"', async () => {
    /* Its two siblings in the same section already guarded this exact case
       and said so out loud. This tile alone rendered the bare count. */
    await renderWorkspace({
      athletesList: roster,
      reviewProjection: async () => jsonResponse({}, { ok: false, status: 503 }),
    });

    expect(
      screen.queryByText(/The review queue could not be read -- do not read this as "no reviews"/i),
    ).not.toBeNull();
  });

  test('a healthy queue still shows its real counts, including a real zero', async () => {
    /* Without this, a panel that rendered "Unavailable" unconditionally would
       pass every test above. A genuine 0 from a queue that WAS read is the
       good news a coach came for, and it must survive. */
    await renderWorkspace({ athletesList: roster });

    expect(
      screen.queryByText(/The review queue could not be read/i),
    ).toBeNull();
    expect(screen.queryByText(/Resolve queue items this session/i)).not.toBeNull();
  });

  test('the dashboard injury tile says injuries are on Athlete Safety, not that there is no feed', async () => {
    // The tile on the Dashboard, asserted here so the summary-row change above
    // cannot be mistaken for the whole story.
    await renderWorkspace({ athletesList: roster });

    const tile = screen.getByText('Injury Flags').closest('article') as HTMLElement;
    expect(tile.textContent).toContain(INJURIES_ELSEWHERE);
    expect(tile.textContent).not.toMatch(/Not tracked|No backend injury feed/);
    expect(within(tile).getByRole('link', { name: 'Athlete Safety' }).getAttribute('href')).toBe('/coach/athlete-safety');
    // Pain a child reported is a different feed, and the line about it stays.
    expect(tile.textContent).toContain('Pain an athlete reported themselves is a separate feed, higher up this page.');
  });

  test('an empty floor is not told that injuries will start counting here', async () => {
    await renderWorkspace({ athletesList: () => jsonResponse({ items: [] }) });
    openTab('Goals');

    const floor = screen.getByText(/Nobody is assigned to you yet/i).parentElement as HTMLElement;
    expect(floor.textContent).toContain('Reviews and assignments start counting here the moment an athlete lands on your roster.');
    expect(floor.textContent).toContain(INJURIES_ELSEWHERE);
    expect(floor.textContent).not.toMatch(/Injuries, reviews/);
  });
});

/*
 * TODAY'S REGISTER ON THE ROSTER.
 *
 * This column read "Unknown" for every athlete since the workspace was built,
 * because `attendance` was hardcoded with no feed behind it. Wiring a real one
 * introduces the failure this whole file exists to prevent: a register that
 * did not load looks exactly like a register in which nobody is marked, and
 * "Absent" next to a child's name is a claim the platform has to have earned.
 */
describe('the roster shows today\'s marks, and says which ones it does not have', () => {
  const roster = () => jsonResponse({
    items: [
      { athlete_id: 'ath_1', full_name: 'Jordan P.' },
      { athlete_id: 'ath_2', full_name: 'Rosa D.' },
    ],
  });

  test('a recorded mark is shown as itself', async () => {
    await renderWorkspace({
      athletesList: roster,
      attendanceToday: () => jsonResponse({
        ok: true,
        day: '2026-08-28',
        covered: ['ath_1', 'ath_2'],
        marks: [{ athlete_id: 'ath_1', status: 'present', source: 'activity_log' }],
      }),
    });

    expect(screen.queryByText('Present')).not.toBeNull();
  });

  test('an athlete nobody has marked reads "No mark yet", never "Absent"', async () => {
    wearTheOldLook();
    /* THE ONE THAT MATTERS MOST. Before the register is taken every athlete
       is in this state. Rendering it as Absent would report a child missed
       training because a coach had not got to the tablet yet. */
    await renderWorkspace({
      athletesList: roster,
      attendanceToday: () => jsonResponse({
        ok: true,
        day: '2026-08-28',
        covered: ['ath_1', 'ath_2'],
        marks: [{ athlete_id: 'ath_1', status: 'present', source: 'activity_log' }],
      }),
    });

    expect(screen.queryByText('No mark yet')).not.toBeNull();
    expect(screen.queryByText('Absent')).toBeNull();
  });

  test('a register that could not be read says so, for everyone', async () => {
    wearTheOldLook();
    await renderWorkspace({
      athletesList: roster,
      attendanceToday: () => jsonResponse({}, { ok: false, status: 503 }),
    });

    /* Everyone, not just the unmarked: the read that failed covered the whole
       roster, so no athlete's attendance on this screen rests on anything. */
    expect(screen.queryAllByText('Register unavailable')).toHaveLength(2);
    expect(screen.queryByText('No mark yet')).toBeNull();
    expect(screen.queryByText('Absent')).toBeNull();
  });

  test('a failed register does not take the roster down with it', async () => {
    wearTheOldLook();
    // The reason this is a separate read from the athlete list at all: the
    // names are the more important half and must survive.
    await renderWorkspace({
      athletesList: roster,
      attendanceToday: () => jsonResponse({}, { ok: false, status: 503 }),
    });

    expect(screen.queryByText('Jordan P.')).not.toBeNull();
    expect(screen.queryByText('Rosa D.')).not.toBeNull();
  });

  test('a genuinely absent athlete is still shown as absent', async () => {
    wearTheOldLook();
    /* The other direction. A feed that rendered everything as "No mark yet"
       would satisfy every test above while telling a coach nothing -- a
       recorded absence is a real mark and must survive. */
    await renderWorkspace({
      athletesList: roster,
      attendanceToday: () => jsonResponse({
        ok: true,
        day: '2026-08-28',
        covered: ['ath_1', 'ath_2'],
        marks: [
          { athlete_id: 'ath_1', status: 'absent', source: 'scheduler_attendance' },
          { athlete_id: 'ath_2', status: 'excused', source: 'attendance' },
        ],
      }),
    });

    expect(screen.queryByText('Absent')).not.toBeNull();
    expect(screen.queryByText('Excused')).not.toBeNull();
    expect(screen.queryByText('Register unavailable')).toBeNull();
  });
});

/*
 * THE ROSTER IS WIDER THAN THE REGISTER, AND THE GAP IS A THIRD STATE.
 *
 * /api/pilot/athletes/list returns EVERY athlete in the organization to a
 * coach -- it is a display projection and redacts fields rather than rows.
 * The register is read through the access contract instead, so it is
 * deliberately narrower. An athlete on screen but outside it was never asked
 * about, and the first version of this feature rendered them "No mark yet":
 * the platform claiming it looked, about a child it never looked at.
 *
 * Found by a review bot on the pull request, verified against the roster
 * query, and fixed here rather than argued with.
 */
describe('an athlete the register did not cover is not an athlete with no mark', () => {
  const wholeOrgRoster = () => jsonResponse({
    items: [
      { athlete_id: 'ath_1', full_name: 'Jordan P.' },
      { athlete_id: 'ath_2', full_name: 'Rosa D.' },
      // On the roster, outside this coach's authorized set.
      { athlete_id: 'ath_other', full_name: 'Sam K.' },
    ],
  });

  test('an athlete outside the covered set reads "Not your athlete", never "No mark yet"', async () => {
    wearTheOldLook();
    await renderWorkspace({
      athletesList: wholeOrgRoster,
      attendanceToday: () => jsonResponse({
        ok: true,
        day: '2026-08-28',
        covered: ['ath_1', 'ath_2'],
        marks: [{ athlete_id: 'ath_1', status: 'present', source: 'activity_log' }],
      }),
    });

    expect(screen.queryByText('Not your athlete')).not.toBeNull();
    // ath_2 IS covered and unmarked, so exactly one "No mark yet" -- the
    // uncovered athlete must not have joined it.
    expect(screen.queryAllByText('No mark yet')).toHaveLength(1);
  });

  test('a covered athlete with no mark still reads "No mark yet"', async () => {
    wearTheOldLook();
    /* The other direction. A build that rendered everything unmarked as
       "Not your athlete" would satisfy the test above while telling a coach
       their own athletes are somebody else's. */
    await renderWorkspace({
      athletesList: wholeOrgRoster,
      attendanceToday: () => jsonResponse({
        ok: true,
        day: '2026-08-28',
        covered: ['ath_1', 'ath_2', 'ath_other'],
        marks: [],
      }),
    });

    expect(screen.queryAllByText('No mark yet')).toHaveLength(3);
    expect(screen.queryByText('Not your athlete')).toBeNull();
  });

  test('a failed register still covers everyone, uncovered athletes included', async () => {
    wearTheOldLook();
    // The read failed, so nothing on this column rests on anything -- the
    // covered/uncovered distinction is not knowable either.
    await renderWorkspace({
      athletesList: wholeOrgRoster,
      attendanceToday: () => jsonResponse({}, { ok: false, status: 503 }),
    });

    expect(screen.queryAllByText('Register unavailable')).toHaveLength(3);
    expect(screen.queryByText('Not your athlete')).toBeNull();
    expect(screen.queryByText('No mark yet')).toBeNull();
  });
});

// LC-02, LC-03, LC-04: tabs on the coach home that read as placeholders or as
// the builder's vocabulary.
describe('coach home tabs read in a coach\'s words', () => {
  test('Assessments is not a "planned, coming soon" placeholder; it opens the real page', async () => {
    await renderWorkspace();
    openTab('Assessments');

    expect(screen.queryByText(/Not Yet Implemented/i)).toBeNull();
    expect(screen.queryByText(/Coming soon/i)).toBeNull();
    expect(screen.getByRole('link', { name: 'Open Assessments' }).getAttribute('href')).toBe('/coach/assessments');
  });

  test('Athlete Reviews says "Write a review" and offers the decision in words', async () => {
    await renderWorkspace();
    openTab('Athlete Reviews');

    expect(screen.queryByText(/Persist Coach Review/i)).toBeNull();
    expect(screen.getByText('Write a review')).toBeTruthy();
    const options = [...screen.getByLabelText('Decision').querySelectorAll('option')].map((option) => option.textContent);
    expect(options).toEqual(['Approved', 'Needs follow-up', 'Not decided yet']);
    expect((screen.getByLabelText('Decision') as HTMLSelectElement).value).toBe('approved');
  });

  test('SHADOW Intel reads event names as words', async () => {
    await renderWorkspace({
      observationProjection: async () => jsonResponse({
        items: [
          { id: 'o1', source: 'telemetry', label: 'shadow.audit.login', review_state: 'unknown', created_at: '2026-10-12T12:00:00.000Z' },
          { id: 'o2', source: 'event', label: 'SHADOW_AUDIT_CREATE_DRILL', review_state: 'pending_review', created_at: '2026-10-12T12:00:00.000Z' },
          { id: 'o3', source: 'event', label: 'Pain report: Jordan P. Doe at left shoulder (strain), severity 7/10, pending review', review_state: 'pending_review', created_at: '2026-10-12T12:00:00.000Z' },
        ],
      }),
    });
    openTab('SHADOW Intel');

    expect(await screen.findByText('Shadow audit login')).toBeTruthy();
    // A sentence the feed built is left as it is: names and places keep their case.
    expect(screen.getByText('Pain report: Jordan P. Doe at left shoulder (strain), severity 7/10, pending review')).toBeTruthy();
    expect(screen.getByText('Shadow audit create drill')).toBeTruthy();
    expect(screen.getByText('From: system activity')).toBeTruthy();
    expect(screen.getByText('Review: not reviewed')).toBeTruthy();
    expect(screen.getAllByText('Review: waiting for review').length).toBeGreaterThan(0);
    expect(screen.queryByText(/State: unknown/)).toBeNull();

    expect(screen.queryByText(/Projection/)).toBeNull();
    expect(screen.getByText('SHADOW review queue')).toBeTruthy();
    expect(screen.getByText('What SHADOW has noticed')).toBeTruthy();
  });
});

// WRONGREC-1 (4A-F2), the defect OD-2026-10-01-002 section 5 rules on
// ("we need to fix this"): notes and a decision written about one athlete's
// session are never filed on another athlete's session, and a late answer
// for the session the coach left is not shown as the new one's.
describe('WRONGREC-1 the review form belongs to the session it was written for', () => {
  const routes = {
    athletesList: () => jsonResponse({
      items: [{ athlete_id: 'ath_1', full_name: 'First Athlete' }, { athlete_id: 'ath_2', full_name: 'Second Athlete' }],
    }),
    sessionsList: (athleteId: string) => jsonResponse({
      items: athleteId === 'ath_1'
        ? [sessionRow('session_a1'), sessionRow('session_a2', { created_at: '2026-08-11T18:00:00.000Z', date: '2026-08-11' })]
        : [sessionRow('session_b1', { athlete_id: 'ath_2' })],
    }),
  };

  async function typeReview(sessionId: string) {
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Session'), { target: { value: sessionId } });
    });
    fireEvent.change(screen.getByLabelText('Decision'), { target: { value: 'follow_up' } });
    expect((screen.getByLabelText('Decision') as HTMLSelectElement).value).toBe('follow_up');
    fireEvent.change(screen.getByLabelText('Review notes'), { target: { value: 'About the first athlete' } });
  }

  const reviewPosts = (fetchMock: jest.Mock) => fetchMock.mock.calls
    .filter((call) => String(call[0]).includes('/api/pilot/coach-reviews') && !String(call[0]).includes('/list'))
    .map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>);

  test('WRONGREC-1 switching athlete empties the notes and decision; the save carries none of them', async () => {
    const fetchMock = await renderWorkspace(routes);
    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    await typeReview('session_a1');

    await pickReviewAthlete('ath_2');
    expect((screen.getByLabelText('Review notes') as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByLabelText('Decision') as HTMLSelectElement).value).toBe('approved');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Session'), { target: { value: 'session_b1' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save Coach Review/i }));
    });
    const posts = reviewPosts(fetchMock);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ session_id: 'session_b1', decision: 'approved', approved_flag: true });
    expect(posts[0]!.notes).not.toBe('About the first athlete');
  });

  test('WRONGREC-1 moving to another session empties the form; the first pick keeps what was typed', async () => {
    await renderWorkspace(routes);
    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    // Typed before any session was picked: picking the first one keeps it.
    fireEvent.change(screen.getByLabelText('Review notes'), { target: { value: 'Typed before picking' } });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Session'), { target: { value: 'session_a1' } });
    });
    expect((screen.getByLabelText('Review notes') as HTMLTextAreaElement).value).toBe('Typed before picking');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Session'), { target: { value: 'session_a2' } });
    });
    expect((screen.getByLabelText('Review notes') as HTMLTextAreaElement).value).toBe('');
  });

  test('WRONGREC-1 notes typed before the first athlete is picked stay for that athlete', async () => {
    await renderWorkspace(routes);
    openTab('Athlete Reviews');
    fireEvent.change(screen.getByLabelText('Review notes'), { target: { value: 'Typed before any athlete' } });
    await pickReviewAthlete('ath_1');
    expect((screen.getByLabelText('Review notes') as HTMLTextAreaElement).value).toBe('Typed before any athlete');
  });

  test('WRONGREC-1 16D-F2: after a save the form is emptied, so a second press does not repeat the notes', async () => {
    const fetchMock = await renderWorkspace(routes);
    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    await typeReview('session_a1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save Coach Review/i }));
    });
    await screen.findByText('Coach review saved.');
    expect((screen.getByLabelText('Review notes') as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByLabelText('Decision') as HTMLSelectElement).value).toBe('approved');
    const posts = reviewPosts(fetchMock);
    expect(posts[0]).toMatchObject({ session_id: 'session_a1', decision: 'follow_up', notes: 'About the first athlete' });
  });

  test('WRONGREC-1 16D-F3: a save that finishes after a switch leaves no "Checking for existing reviews" behind', async () => {
    let answer: (response: Response) => void = () => {};
    await renderWorkspace({
      ...routes,
      coachReviews: () => new Promise<Response>((resolve) => { answer = resolve; }),
    });
    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    await typeReview('session_a1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save Coach Review/i }));
    });
    await pickReviewAthlete('ath_2');
    await act(async () => {
      answer(jsonResponse({ ok: true }));
    });
    expect(screen.queryByText('Checking for existing reviews...')).toBeNull();
    expect(screen.queryByText('Coach review saved.')).toBeNull();
  });

  test('WRONGREC-1 a save that fails after the coach moved on says so in the ruled words; a late success says nothing', async () => {
    let answer: (response: Response) => void = () => {};
    await renderWorkspace({
      ...routes,
      coachReviews: () => new Promise<Response>((resolve) => { answer = resolve; }),
    });
    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    await typeReview('session_a1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save Coach Review/i }));
    });
    await pickReviewAthlete('ath_2');
    await act(async () => {
      answer(jsonResponse({ error: 'Forbidden' }, { ok: false, status: 403 }));
    });
    expect(await screen.findByText(
      'Something you submitted for the athlete you were on before did not go through. Go back to them and check.',
    )).toBeTruthy();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Session'), { target: { value: 'session_b1' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save Coach Review/i }));
    });
    await pickReviewAthlete('ath_1');
    await act(async () => {
      answer(jsonResponse({ ok: true }));
    });
    expect(screen.queryByText('Coach review saved.')).toBeNull();
    expect(mockSounds).toEqual([]);
  });

  test('WRONGREC-1 PR b notes typed while a save is out are kept when it lands', async () => {
    let answer: (response: Response) => void = () => {};
    await renderWorkspace({
      ...routes,
      coachReviews: () => new Promise<Response>((resolve) => { answer = resolve; }),
    });
    openTab('Athlete Reviews');
    await pickReviewAthlete('ath_1');
    await typeReview('session_a1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save Coach Review/i }));
    });
    fireEvent.change(screen.getByLabelText('Review notes'), { target: { value: 'A second thought, not yet sent' } });
    await act(async () => {
      answer(jsonResponse({ ok: true }));
    });
    await screen.findByText('Coach review saved.');

    expect((screen.getByLabelText('Review notes') as HTMLTextAreaElement).value).toBe('A second thought, not yet sent');
    // The decision stays with the notes it was written beside.
    expect((screen.getByLabelText('Decision') as HTMLSelectElement).value).toBe('follow_up');
  });
});
