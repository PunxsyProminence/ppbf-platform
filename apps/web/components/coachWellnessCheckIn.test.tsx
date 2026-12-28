/**
 * @jest-environment jsdom
 */

/**
 * A-FIN-03 -- a coach reads the wellness check-in of the athlete they picked.
 * A-FIN-08 -- and, in the same panel and on the same click, the note that
 * athlete shared with their coach for today's session.
 *
 * The routes decide WHO may read (see
 * app/api/pilot/coach/athlete-check-in/route.test.ts and
 * app/api/pilot/coach/athlete-session-note/route.test.ts). These cases are
 * about what the coach is then told, and the ways that can go wrong on a
 * screen: a skipped question shown as a number, a failed read shown as "no
 * check-in", a refusal shown as either, one child's answers or one child's
 * message drawn under another child's name, a band/average appearing that
 * nobody measured, or -- the A-FIN-08 one -- text the system wrote presented
 * as something a child said, or a note presented as the athlete's when the
 * row cannot say who wrote it.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';

import { WELLNESS_SCALES, wellnessAnchor, type WellnessScaleKey } from '@/src/shared/wellnessScales';

import CoachWorkspace from './CoachWorkspace';
import { openDrawersAsTheyAreDrawn } from '@/src/testing/openDrawers';

openDrawersAsTheyAreDrawn();

// The floor view at the top of the dashboard repeats names and reports that
// the panels below also show, which would make every query here ambiguous. It
// is props-only and reads nothing (coachFloorFocus.test.tsx pins that), and
// coachWorkspaceFloorFocus.test.tsx covers it mounted in this workspace, so
// these tests keep to the panels by leaving it out.
jest.mock('./CoachFloorFocus', () => ({ __esModule: true, default: () => null }));

const ATHLETES = [
  { athlete_id: 'ath_1', full_name: 'Jordan P.' },
  { athlete_id: 'ath_2', full_name: 'Sam R.' },
] as const;

/** The panel's sentences, pinned here as literals: a test that imported them
 *  from the component would pass whatever the component said. */
const NO_CHECK_IN_TODAY = 'No wellness check-in recorded today.';
/** A value the record does not hold. The owner's wording (2026-09-22): the
 *  panel reports what is stored, so a null is "Not reported" and never the
 *  "Not answered" the athlete's own screen uses about its own form. */
const NOT_REPORTED = 'Not reported';
const READ_FAILED =
  'Today’s wellness check-in could not be loaded. This is not a statement that the athlete did not check in -- try again in a minute.';
/** The refusal sentence as OD-2026-10-05-024 ruling 2 leaves it: the
 *  athlete's own coach, a covering coach and organization admins. Pinned as a literal for the same reason as
 *  the rest -- imported copy would pass whatever the component said. */
const NO_ACCESS =
  'You don’t have access to this athlete’s wellness check-ins. They are shown to the coaches and organization admins of the athlete’s own gym.';

/** The panel's one empty state, which A-FIN-08 made cover both subsections.
 *  The wellness-only sentence it replaces would otherwise have stood beside a
 *  second "select an athlete" line -- one panel telling a coach the same thing
 *  twice, in two wordings, about one roster. */
const NO_SELECTION = 'Select an athlete in the roster to see today’s wellness check-in and session note.';

/** The A-FIN-08 subsection's sentences, pinned as literals for the same reason
 *  as the wellness ones above: copy imported from the component would pass
 *  whatever the component happened to say. */
const NOTE_LOADING = 'Loading today’s session note...';
/** Two different facts about a child's day, in two sets of words: nobody has
 *  begun a session, versus a session is under way carrying no message. */
const NO_SESSION_TODAY = 'No session started today.';
const NO_NOTE_WRITTEN = 'No session note written today.';
const NOTE_READ_FAILED =
  'Today’s session note could not be loaded. This is not a statement that no note was written -- try again.';
/** Where the text lives and the limit of what is known about it. Both halves
 *  are asserted, because dropping either turns it into a claim: without the
 *  first it does not say the text is on the session record, and without the
 *  second the screen stops admitting that the row records no author. */
const NOTE_ATTRIBUTION =
  'Recorded on this session. The session row does not record who wrote or last edited this text.';

/** The two strings pilot.sessions carries when nobody wrote anything: today's
 *  placeholder, and the pre-A-FIN-01 readiness marker that wrote "GREEN" onto
 *  a session for an athlete who touched nothing. Pinned by value rather than
 *  imported from src/shared/sessionNoteSemantics because these are the exact
 *  bytes sitting in rows nobody is rewriting, and the point of the assertions
 *  below is that THESE cannot reach a coach's eye -- a constant imported from
 *  the recogniser would move with it. */
const SYSTEM_PLACEHOLDER = 'No athlete note provided at check-in.';
const HISTORICAL_AUTO_NOTE = 'Auto check-in readiness GREEN';

/** A shared note with the writer's own line break in it: the thing "exactly as
 *  stored" is about. */
const SHARED_NOTE = 'Ankle rolled at school yesterday.\nWould rather do footwork than spar.';

/** The coach-facing name of every 1-5 measure, as the owner listed them. */
const MEASURE_LABELS: Readonly<Record<WellnessScaleKey, string>> = {
  energy: 'Energy',
  soreness: 'Soreness',
  focus: 'Focus',
  motivation: 'Motivation',
  hydration: 'Hydration',
  mental_clarity: 'Mental clarity',
  stress: 'Stress',
  nutrition_compliance: 'Nutrition compliance',
  mood: 'Mood',
  fatigue: 'Fatigue',
};

const JORDAN_NOTE = 'Left knee is "tight" after sparring.\nStill want to work pads.';

/** A pilot.athlete_check_ins row as the coach route returns it in `today`. */
function checkInRow(athleteId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    organization_id: 'org-1',
    check_in_id: `ci-${athleteId}`,
    athlete_id: athleteId,
    checked_in_on: '2026-09-22',
    energy: 4,
    soreness: 2,
    focus: 5,
    sleep_hours: 7.5,
    hydration: 3,
    motivation: 1,
    mental_clarity: 2,
    stress: 5,
    nutrition_compliance: 4,
    mood: 3,
    sleep_opportunity_hours: 8.5,
    fatigue: 4,
    note: JORDAN_NOTE,
    created_at: '2026-09-22T21:05:00.000Z',
    ...overrides,
  };
}

/** A bare check-in: here, and every question skipped. */
function bareRow(athleteId: string): Record<string, unknown> {
  return checkInRow(athleteId, {
    energy: null,
    soreness: null,
    focus: null,
    sleep_hours: null,
    hydration: null,
    motivation: null,
    mental_clarity: null,
    stress: null,
    nutrition_compliance: null,
    mood: null,
    sleep_opportunity_hours: null,
    fatigue: null,
    note: '',
  });
}

function jsonResponse(body: unknown, init?: { ok?: boolean; status?: number }): Response {
  return {
    ok: init?.ok ?? true,
    status: init?.status ?? 200,
    json: async () => body,
  } as unknown as Response;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

type AthleteRoute = (athleteId: string, init?: RequestInit) => Promise<Response> | Response;

interface WorkspaceOptions {
  /** Which athletes the attendance read reports as covered today. Default:
   *  both, which is what the rest of these cases assume. */
  readonly covered?: readonly string[];
  /** GET /api/pilot/coach/athlete-body-mass. Default: no weigh-in. */
  readonly bodyMass?: AthleteRoute;
  /** GET /api/pilot/coach/athlete-height (OD-2026-10-17-026 (b)). Default: no reading. */
  readonly heights?: AthleteRoute;
}

function heightsPayload(readings: Array<{ height_id: string; measured_on: string; height_cm: number }>) {
  const rows = readings.map((row) => ({ ...row, supersedes_height_id: null, superseded: false }));
  return { ok: true, readings: rows, latest: rows[0] ?? null, growth: null, growth_min_days: 60, height_cm_min: 50, height_cm_max: 250 };
}

/** The session-note route for the cases that are not about it: a gym day with
 *  no session yet. The quietest true answer, and one whose sentence no
 *  wellness assertion in this file looks for. */
const NO_SESSION_TODAY_ROUTE: AthleteRoute = () => jsonResponse({ today: null });

function installFetch(
  athleteCheckIn: AthleteRoute,
  sessionNote: AthleteRoute = NO_SESSION_TODAY_ROUTE,
  options: WorkspaceOptions = {},
): jest.Mock {
  const fetchMock = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);

    if (url.includes('/api/pilot/coach/athlete-check-in')) {
      const athleteId = new URL(url, 'http://localhost').searchParams.get('athlete_id') ?? '';
      return athleteCheckIn(athleteId, init);
    }
    if (url.includes('/api/pilot/coach/athlete-body-mass')) {
      const athleteId = new URL(url, 'http://localhost').searchParams.get('athlete_id') ?? '';
      return (options.bodyMass ?? (() => jsonResponse({ body_mass: null })))(athleteId, init);
    }
    if (url.includes('/api/pilot/coach/athlete-session-note')) {
      const athleteId = new URL(url, 'http://localhost').searchParams.get('athlete_id') ?? '';
      return sessionNote(athleteId, init);
    }
    if (url.includes('/api/pilot/coach/athlete-height')) {
      const athleteId = new URL(url, 'http://localhost').searchParams.get('athlete_id') ?? '';
      return (options.heights ?? (() => jsonResponse(heightsPayload([]))))(athleteId, init);
    }
    if (url.includes('/api/pilot/athletes/list')) return jsonResponse({ items: ATHLETES });
    if (url.includes('/api/pilot/profile/roster')) return jsonResponse({ ok: true, items: [] });
    if (url.includes('/api/pilot/auth/session')) {
      return jsonResponse({ authenticated: true, account_id: 'acct_coach_1' });
    }
    if (url.includes('/api/pilot/session-scripts/runs')) return jsonResponse({ run: null });
    if (url.includes('/api/pilot/scheduler')) return jsonResponse({ ok: true, classes: [] });
    if (url.includes('/api/pilot/coach/credentials')) return jsonResponse({ ok: true, items: [] });
    if (url.includes('/api/pilot/coach/attendance-today')) {
      return jsonResponse({
        ok: true,
        day: '2026-09-22',
        covered: [...(options.covered ?? ['ath_1', 'ath_2'])],
        marks: [],
      });
    }
    if (url.includes('/api/pilot/coach/development')) return jsonResponse({ ok: true, goals: [], activities: [] });
    if (url.includes('/api/pilot/coach/readiness-board')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/shadow/review-projection')) return jsonResponse({ queue: [] });
    if (url.includes('/api/pilot/shadow/observation-projection')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/announcements/get')) return jsonResponse({ ok: true, announcements: [] });
    if (url.includes('/api/pilot/coach/pain-reports')) {
      return jsonResponse({ ok: true, painReports: [], windowDays: 14, truncated: false });
    }
    if (url.includes('/api/pilot/coach/shared-session-notes')) return jsonResponse({ ok: true, sharedNotes: [], truncated: false });
    if (url.includes('/api/pilot/coach/barrier-reports')) {
      return jsonResponse({ ok: true, barrierReports: [], truncated: false });
    }
    // NUTRI-2 N2-11a (S4c): the selected athlete's dose ranges section reads its route and the Long Road list; nothing set here.
    if (url.includes('/api/pilot/coach/athlete-dose-ranges')) return jsonResponse({ ok: true, units: [], pers: [], ranges: [], history: [] });
    if (url.includes('/api/pilot/nutrition-information')) return jsonResponse({ supplement_table: { available: false } });
    if (url.includes('/api/pilot/escalations')) return jsonResponse({ ok: true, escalations: [] });
    // NUTRI-2 N2-11a (S4b): the selected athlete's targets and meal plan section reads one route; nothing set here.
    if (url.includes('/api/pilot/coach/athlete-nutrition-targets')) {
      return jsonResponse({
        ok: true, athlete_is_minor: false, target_kinds: [], target_methods: [],
        targets: { energy_kcal_day: null, protein_g_kg_day: null, carbohydrate_g_kg_day: null, fat_g_kg_day: null, fluid_ml_day: null },
        target_history: [], meal_plan: null, meal_plan_ended: false, meal_plan_not_started: false, meal_plan_history: [], sleep_target: null, sleep_target_history: [],
      });
    }
    // Map items 20 and 10: the selected athlete's sleep trend and bout history.
    if (url.includes('/api/pilot/coach/athlete-sleep-trend')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/coach/athlete-competition-history')) return jsonResponse({ items: [] });
    if (url.includes('/api/pilot/coach/athlete-session-logs')) return jsonResponse({ logs: [], more: false });
    // NUTRI-1 PR 9 / NUTRI-2 N2-11a (S4a): the selected athlete's food and supplements section reads four routes; nothing recorded here.
    if (url.includes('/api/pilot/coach/athlete-intake-logs')) return jsonResponse({ days: [], more: false });
    if (url.includes('/api/pilot/coach/athlete-intake-amounts')) return jsonResponse({ days: [], more: false });
    if (url.includes('/api/pilot/coach/athlete-supplement-doses')) return jsonResponse({ doses: [], long_road: null, more: false });
    if (url.includes('/api/pilot/coach/athlete-supplements')) return jsonResponse({ entries: [], more: false });
    if (url.includes('/api/pilot/coach/learning-days')) return jsonResponse({ from: '2026-10-05', to: '2026-10-18', check_ins: [], attempts: [], attempts_truncated: false, independent: [] });
    if (url.includes('/api/pilot/coach/athlete-attendance')) {
      const athleteId = new URL(url, 'http://localhost').searchParams.get('athlete_id') ?? '';
      return jsonResponse({
        ok: true,
        attendance: {
          athlete_id: athleteId, window_from: '2026-09-21', window_to: '2026-10-18', days_present: 3, days_absent: 1,
          days_excused: 0, attendance_rate: 0.75, last_present_day: '2026-10-06', days_since_last_present: 12,
        },
      });
    }

    throw new Error(`Unexpected fetch: ${url}`);
  });

  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function renderWorkspace(
  athleteCheckIn: AthleteRoute,
  sessionNote: AthleteRoute = NO_SESSION_TODAY_ROUTE,
  options: WorkspaceOptions = {},
): Promise<jest.Mock> {
  const fetchMock = installFetch(athleteCheckIn, sessionNote, options);
  await act(async () => {
    render(<CoachWorkspace />);
  });
  await screen.findAllByText('Jordan P.');
  return fetchMock;
}

/** The roster row for an athlete -- the whole card is the select. */
function rosterRow(name: string): HTMLButtonElement {
  const row = screen.getAllByText(name)
    .map((element) => element.closest('button'))
    .filter((button): button is HTMLButtonElement => button !== null)
    // The roster's row: a name's tag on the board, above it, only goes there.
    .at(-1);
  if (!row) throw new Error(`No roster row for ${name}`);
  return row;
}

async function pickAthlete(name: string): Promise<void> {
  await act(async () => {
    fireEvent.click(rosterRow(name));
  });
}

/** Whether a row is wearing the selected look. Pinned to the two classes the
 *  roster uses for it, checked as whole class tokens: the UNSELECTED row
 *  carries `hover:border-[color:var(--brass-500)]`, so a substring test for the
 *  brass border would report every row as selected. */
function looksSelected(row: HTMLButtonElement): boolean {
  return row.classList.contains('bg-[rgb(var(--brass-400-rgb)_/_.10)]')
    && row.classList.contains('border-[color:var(--brass-500)]');
}

function panel(): HTMLElement {
  return screen.getByRole('region', { name: 'Wellness Check-In' });
}

/** The A-FIN-08 subsection inside that panel. It only exists once a coach has
 *  picked somebody, so asking for it is itself an assertion that a pick
 *  happened. */
function notePanel(): HTMLElement {
  return screen.getByRole('region', { name: 'Session note' });
}

/** The rendered note text, read off the DOM rather than matched with
 *  getByText, which normalises whitespace: a note reflowed onto one line would
 *  pass a text match and fail a coach reading a three-line list. Selecting the
 *  pre-wrap paragraph also asserts the class that keeps the line breaks
 *  visible. Null when no note text is drawn at all. */
function noteText(): string | null {
  const paragraph = notePanel().querySelector('p.whitespace-pre-wrap');
  return paragraph === null ? null : paragraph.textContent;
}

/** The displayed value under a measure's label. */
function measure(label: string): string {
  const term = within(panel()).getByText(label, { selector: 'dt' });
  return term.nextElementSibling?.textContent ?? '';
}

function checkInRequests(fetchMock: jest.Mock): Array<[unknown, RequestInit | undefined]> {
  return fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/pilot/coach/athlete-check-in')) as Array<
    [unknown, RequestInit | undefined]
  >;
}

function sessionNoteRequests(fetchMock: jest.Mock): Array<[unknown, RequestInit | undefined]> {
  return fetchMock.mock.calls.filter(
    ([input]) => String(input).includes('/api/pilot/coach/athlete-session-note'),
  ) as Array<[unknown, RequestInit | undefined]>;
}

/** /api/pilot/sessions/list keeps the narrower coach-of-record-or-coverage
 *  gate and was deliberately NOT widened for this slice, so the note surface
 *  must never be found asking it. */
function sessionsListRequests(fetchMock: jest.Mock): unknown[] {
  return fetchMock.mock.calls.filter(([input]) => String(input).includes('/api/pilot/sessions/list'));
}

let consoleError: jest.SpyInstance;

beforeEach(() => {
  // Failure cases log the status for diagnosis; the log is asserted where it
  // matters and kept out of the test output everywhere else.
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the read starts from a deliberate pick', () => {
  it('reads nothing for the roster\'s seeded selection, and says how to start', async () => {
    const fetchMock = await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }));

    expect(checkInRequests(fetchMock)).toHaveLength(0);
    expect(within(panel()).getByText(NO_SELECTION)).not.toBeNull();
    // And the panel is the only thing on screen making a claim about the
    // selection: nothing is loading, and no answer of any kind is drawn.
    expect(within(panel()).queryAllByRole('term')).toHaveLength(0);
    expect(within(panel()).queryByText(/Loading today's wellness check-in/)).toBeNull();
  });

  it('leaves every roster row unselected while the selection is only the seeded one', async () => {
    /* The roster seeds `selectedAthleteId` with the first athlete when it
       loads (CoachWorkspace.loadAthletes). The seed stays -- other behaviour
       needs it -- but nothing on screen may present it as the coach's choice.

       A lit row and a coach's pick are two different claims, and only the
       second is a person deciding to look at a particular child's
       self-report. So on arrival no row is lit, the panel says how to start,
       and nothing has been asked for. */
    const fetchMock = await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }));

    expect(looksSelected(rosterRow('Jordan P.'))).toBe(false);
    expect(looksSelected(rosterRow('Sam R.'))).toBe(false);
    expect(checkInRequests(fetchMock)).toHaveLength(0);
    expect(within(panel()).queryAllByRole('term')).toHaveLength(0);
  });

  it('asks the coach route for the picked athlete, by GET, with the session cookie', async () => {
    const fetchMock = await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_2') }));

    await pickAthlete('Sam R.');

    const requests = checkInRequests(fetchMock);
    expect(requests).toHaveLength(1);
    const [url, init] = requests[0];
    expect(String(url)).toContain('/api/pilot/coach/athlete-check-in?athlete_id=ath_2');
    expect(init?.method).toBe('GET');
    expect(init?.credentials).toBe('include');
  });

  it('gives the picked row the selected look, and only that row', async () => {
    await renderWorkspace((athleteId) => jsonResponse({ today: checkInRow(athleteId) }));

    await pickAthlete('Sam R.');
    expect(looksSelected(rosterRow('Sam R.'))).toBe(true);
    expect(looksSelected(rosterRow('Jordan P.'))).toBe(false);

    // Including when the coach then picks the athlete the roster had seeded:
    // the look follows the pick, it does not accumulate.
    await pickAthlete('Jordan P.');
    expect(looksSelected(rosterRow('Jordan P.'))).toBe(true);
    expect(looksSelected(rosterRow('Sam R.'))).toBe(false);
  });

  it('reads once for the athlete that was clicked, and for nobody else', async () => {
    const fetchMock = await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_2') }));

    await pickAthlete('Sam R.');

    const requests = checkInRequests(fetchMock).map(([url]) => String(url));
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain('athlete_id=ath_2');
    expect(requests[0]).not.toContain('athlete_id=ath_1');
    expect(within(panel()).getByText(/Today's report for Sam R\./)).not.toBeNull();
  });
});

describe('the attendance lines (OD-2026-10-17-026 (c)) sit in the picked athlete\'s wellness view', () => {
  it('asks the attendance route for the picked athlete and shows the register\'s numbers', async () => {
    const fetchMock = await renderWorkspace((athleteId) => jsonResponse({ today: checkInRow(athleteId) }));
    await pickAthlete('Sam R.');
    const calls = fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/api/pilot/coach/athlete-attendance'));
    expect(calls).toEqual([expect.stringContaining('athlete_id=ath_2')]);
    const lines = await within(panel()).findByTestId('coach-athlete-attendance');
    expect(within(lines).getByText(/75% \(present 3 of 4 days marked on the class register\)/)).not.toBeNull();
  });
});

describe('a check-in that exists is read back exactly as stored', () => {
  it('shows the date, every measure, sleep in hours and the note verbatim', async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }));
    await pickAthlete('Jordan P.');

    expect(within(panel()).getByText(/checked in on Sep 22, 2026\./)).not.toBeNull();
    expect(within(panel()).getByText(/Today's report for Jordan P\./)).not.toBeNull();

    // Sleep is a quantity: the stored hours, not a rating and not rounded.
    expect(measure('Sleep')).toBe('7.5 hours');

    // Each 1-5 answer is the stored number AND the words the athlete picked it
    // by -- taken from the shared scales module, not restated here.
    const row = checkInRow('ath_1');
    for (const scale of WELLNESS_SCALES) {
      const value = row[scale.key] as number;
      expect({ key: scale.key, shown: measure(MEASURE_LABELS[scale.key]) })
        .toEqual({ key: scale.key, shown: `${value} — ${wellnessAnchor(scale.key, value)}` });
    }
    // Pinned once by value too, so a change of wording in the shared module
    // is a visible diff here and not only a silent re-derivation.
    expect(measure('Stress')).toBe('5 — Very stressed');
    expect(measure('Soreness')).toBe('2 — A little stiff');
    expect(measure('Mood')).toBe('3 — Okay');
    // NUTRI-1: hours set aside for sleep read back as hours; fatigue in the
    // athlete's own words, higher is worse.
    expect(measure('Set aside for sleep')).toBe('8.5 hours');
    expect(measure('Fatigue')).toBe('4 — Very tired');

    const noteLabel = within(panel()).getByText("Athlete's note");
    expect(noteLabel.nextElementSibling?.textContent).toBe(JORDAN_NOTE);
  });

  it('lists every measure, including the ones the owner named, and nothing it did not store', async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }));
    await pickAthlete('Jordan P.');

    const terms = within(panel()).getAllByRole('term').map((term) => term.textContent);
    expect(terms).toEqual(['Sleep', 'Set aside for sleep', ...WELLNESS_SCALES.map((scale) => MEASURE_LABELS[scale.key])]);
  });

  it('shows a stored null as "Not reported" -- never 0, never 3', async () => {
    await renderWorkspace(() => jsonResponse({ today: bareRow('ath_1') }));
    await pickAthlete('Jordan P.');

    expect(measure('Sleep')).toBe(NOT_REPORTED);
    expect(measure('Set aside for sleep')).toBe(NOT_REPORTED);
    expect(measure('Fatigue')).toBe(NOT_REPORTED);
    for (const scale of WELLNESS_SCALES) {
      expect({ key: scale.key, shown: measure(MEASURE_LABELS[scale.key]) })
        .toEqual({ key: scale.key, shown: NOT_REPORTED });
    }
    const definitions = within(panel()).getAllByRole('definition').map((node) => node.textContent ?? '');
    for (const text of definitions) {
      expect(text).not.toMatch(/\d/);
    }
    expect(within(panel()).getByText('No note written.')).not.toBeNull();
  });

  it('keeps no record, a null value and an empty note in three separate sets of words', async () => {
    /* A check-in EXISTS here and every field in it is empty, which is the one
       case where the three could be run together. They are not: the row is
       there, so "No wellness check-in recorded today." would be false; each
       missing value says only that it was not reported; and the note gets its
       own sentence rather than the measures' words. */
    await renderWorkspace(() => jsonResponse({ today: bareRow('ath_1') }));
    await pickAthlete('Jordan P.');

    expect(within(panel()).queryByText(NO_CHECK_IN_TODAY)).toBeNull();
    expect(within(panel()).getAllByText(NOT_REPORTED).length).toBe(WELLNESS_SCALES.length + 2);
    expect(within(panel()).getByText('No note written.')).not.toBeNull();
    // The wording the owner ruled against, in case it comes back by habit.
    expect(panel().textContent).not.toMatch(/Not answered/);
  });

  it('shows a whitespace-only note as stored, not relabelled as "No note written."', async () => {
    // The athlete route stores body.note untrimmed, so this can be stored.
    const spacesNote = '  \n ';
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1', { note: spacesNote }) }));
    await pickAthlete('Jordan P.');

    const noteLabel = within(panel()).getByText("Athlete's note");
    expect(noteLabel.nextElementSibling?.textContent).toBe(spacesNote);
    expect(within(panel()).queryByText('No note written.')).toBeNull();
  });

  it('shows a partly answered check-in with each answer in its own place', async () => {
    await renderWorkspace(() => jsonResponse({
      today: checkInRow('ath_1', { focus: null, sleep_hours: 9, stress: null, sleep_opportunity_hours: null, fatigue: null }),
    }));
    await pickAthlete('Jordan P.');

    expect(measure('Set aside for sleep')).toBe(NOT_REPORTED);
    expect(measure('Fatigue')).toBe(NOT_REPORTED);
    expect(measure('Focus')).toBe(NOT_REPORTED);
    expect(measure('Stress')).toBe(NOT_REPORTED);
    expect(measure('Energy')).toBe(`4 — ${wellnessAnchor('energy', 4)}`);
    expect(measure('Sleep')).toBe('9 hours');
  });

  it('derives nothing: no band, no average, no score, no clearance', async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }));
    await pickAthlete('Jordan P.');

    const text = panel().textContent ?? '';
    expect(text).not.toMatch(/\b(GREEN|YELLOW|RED)\b/);
    expect(text).not.toMatch(/readiness|average|score|clearance|cleared|ready to train/i);
    // Nothing on the panel is badged, and nothing is coloured by the value.
    expect(panel().querySelector('.badge')).toBeNull();
    expect(panel().innerHTML).not.toMatch(/--(cleared|monitor|restricted|locked)\b/);
  });
});

describe('an empty day, a failed read and a refusal are three different answers', () => {
  it('no row today is said plainly, and is not a failure or a refusal', async () => {
    await renderWorkspace(() => jsonResponse({ today: null }));
    await pickAthlete('Jordan P.');

    expect(within(panel()).getByText(NO_CHECK_IN_TODAY)).not.toBeNull();
    expect(within(panel()).queryByText(READ_FAILED)).toBeNull();
    expect(within(panel()).queryByText(NO_ACCESS)).toBeNull();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('a server failure is a failure, in plain words, with the status kept off the screen', async () => {
    await renderWorkspace(() => jsonResponse({ error: 'Internal server error' }, { ok: false, status: 500 }));
    await pickAthlete('Jordan P.');

    expect(within(panel()).getByText(READ_FAILED)).not.toBeNull();
    expect(within(panel()).queryByText(NO_CHECK_IN_TODAY)).toBeNull();
    expect(within(panel()).queryByText(NO_ACCESS)).toBeNull();
    expect(panel().textContent).not.toMatch(/500|Internal server error/);
    // The status is not lost -- it goes where a person diagnosing it looks.
    expect(consoleError).toHaveBeenCalledWith(expect.objectContaining({
      event: 'coach-wellness-check-in-load-failed',
      error: expect.objectContaining({ cause: { status: 500 } }),
    }));
  });

  it('a request that never landed is a failure, not an empty day', async () => {
    await renderWorkspace(() => {
      throw new TypeError('Failed to fetch');
    });
    await pickAthlete('Jordan P.');

    expect(within(panel()).getByText(READ_FAILED)).not.toBeNull();
    expect(within(panel()).queryByText(NO_CHECK_IN_TODAY)).toBeNull();
    expect(panel().textContent).not.toMatch(/Failed to fetch/);
  });

  it.each([
    ['a body with no `today` at all', {}],
    ['a row with a measure missing', { today: (() => { const row = checkInRow('ath_1'); delete row.stress; return row; })() }],
    ['a row with sleep sent as text', { today: checkInRow('ath_1', { sleep_hours: '7.5' }) }],
    ['a row with no sleep opportunity key', { today: (() => { const row = checkInRow('ath_1'); delete row.sleep_opportunity_hours; return row; })() }],
    ['a row with sleep opportunity sent as text', { today: checkInRow('ath_1', { sleep_opportunity_hours: '8' }) }],
    ['a row with no fatigue key', { today: (() => { const row = checkInRow('ath_1'); delete row.fatigue; return row; })() }],
    ['a row for a different athlete', { today: checkInRow('ath_2') }],
  ])('%s is an unreadable response, never "no check-in" or "Not reported"', async (_label, body) => {
    await renderWorkspace(() => jsonResponse(body));
    await pickAthlete('Jordan P.');

    expect(within(panel()).getByText(READ_FAILED)).not.toBeNull();
    expect(within(panel()).queryByText(NO_CHECK_IN_TODAY)).toBeNull();
    expect(within(panel()).queryByText(NOT_REPORTED)).toBeNull();
    expect(within(panel()).queryByText(/Left knee/)).toBeNull();
  });

  it('a refusal says only that this coach has no access, and shows no wellness data', async () => {
    // The message the route now refuses with: the athlete is not a live
    // athlete in this session's organization.
    await renderWorkspace(() => jsonResponse({ error: 'Forbidden: athlete does not belong to organization' }, { ok: false, status: 403 }));
    await pickAthlete('Jordan P.');

    expect(within(panel()).getByText(NO_ACCESS)).not.toBeNull();
    expect(within(panel()).queryByText(NO_CHECK_IN_TODAY)).toBeNull();
    expect(within(panel()).queryByText(READ_FAILED)).toBeNull();
    expect(within(panel()).queryAllByRole('term')).toHaveLength(0);
    expect(panel().textContent).not.toMatch(/Forbidden|403/);
  });

  it('the refusal names the rule the route enforces: the coaches of the athlete\'s own gym', async () => {
    /* Issue #1480 (OD-2026-10-11-007, replacing OD-2026-10-05-024 ruling 2):
       any coach of the athlete's gym reads wellness, so a 403 now means
       another gym's athlete or a deleted one. A refusal that still said "the
       athlete's own coach, a coach covering for them" would be a true refusal
       behind a false explanation. */
    await renderWorkspace(() => jsonResponse({ error: 'Missing athlete record' }, { ok: false, status: 403 }));
    await pickAthlete('Jordan P.');

    const text = panel().textContent ?? '';
    expect(text).toContain(NO_ACCESS);
    expect(text).toMatch(/coaches and organization admins of the athlete.s own gym/i);
    expect(text).not.toMatch(/covering/i);
    expect(text).not.toMatch(/athlete.s own coach/i);
  });

  it('a failed read can be tried again, and the retry reads the same athlete', async () => {
    let attempts = 0;
    const fetchMock = await renderWorkspace(() => {
      attempts += 1;
      return attempts === 1
        ? jsonResponse({ error: 'Internal server error' }, { ok: false, status: 500 })
        : jsonResponse({ today: checkInRow('ath_1') });
    });
    await pickAthlete('Jordan P.');
    expect(within(panel()).getByText(READ_FAILED)).not.toBeNull();

    await act(async () => {
      fireEvent.click(within(panel()).getByRole('button', { name: 'Try loading the wellness check-in again' }));
    });

    expect(within(panel()).queryByText(READ_FAILED)).toBeNull();
    expect(measure('Sleep')).toBe('7.5 hours');
    const requests = checkInRequests(fetchMock).map(([url]) => String(url));
    expect(requests).toHaveLength(2);
    expect(requests.every((url) => url.includes('athlete_id=ath_1'))).toBe(true);
  });
});

describe('one athlete\'s answers never appear under another\'s name', () => {
  it('a slow response for the first athlete cannot overwrite the second', async () => {
    const slowJordan = deferred<Response>();
    const signals: Record<string, AbortSignal | undefined> = {};
    await renderWorkspace((athleteId, init) => {
      signals[athleteId] = init?.signal ?? undefined;
      return athleteId === 'ath_1'
        ? slowJordan.promise
        : jsonResponse({ today: checkInRow('ath_2', { note: 'Sam feels fine.', energy: 2 }) });
    });

    await pickAthlete('Jordan P.');
    await pickAthlete('Sam R.');

    // Picking Sam cancelled Jordan's request outright.
    expect(signals.ath_1?.aborted).toBe(true);
    expect(signals.ath_2?.aborted).toBe(false);
    expect(within(panel()).getByText(/Today's report for Sam R\./)).not.toBeNull();

    // Jordan's answer arrives anyway (a fetch that ignores the signal). It is
    // dropped: Sam's check-in stays on screen, and none of Jordan's does.
    await act(async () => {
      slowJordan.resolve(jsonResponse({ today: checkInRow('ath_1') }));
    });

    expect(within(panel()).getByText(/Today's report for Sam R\./)).not.toBeNull();
    expect(measure('Energy')).toBe(`2 — ${wellnessAnchor('energy', 2)}`);
    expect(within(panel()).getByText('Sam feels fine.')).not.toBeNull();
    expect(within(panel()).queryByText(/Left knee/)).toBeNull();
    expect(within(panel()).queryByText(/Jordan P\./)).toBeNull();
  });

  it('a first athlete\'s answer landing while the second is still loading is not shown', async () => {
    const slowJordan = deferred<Response>();
    const slowSam = deferred<Response>();
    await renderWorkspace((athleteId) => (athleteId === 'ath_1' ? slowJordan.promise : slowSam.promise));

    await pickAthlete('Jordan P.');
    await pickAthlete('Sam R.');

    await act(async () => {
      slowJordan.resolve(jsonResponse({ today: checkInRow('ath_1') }));
    });

    // Still Sam's loading line -- not Jordan's answers, and not a failure.
    expect(within(panel()).getByText(/Loading today's wellness check-in for Sam R\./)).not.toBeNull();
    expect(within(panel()).queryByText(/Left knee/)).toBeNull();
    expect(within(panel()).queryAllByRole('term')).toHaveLength(0);
    expect(within(panel()).queryByText(READ_FAILED)).toBeNull();

    await act(async () => {
      slowSam.resolve(jsonResponse({ today: null }));
    });
    expect(within(panel()).getByText(NO_CHECK_IN_TODAY)).not.toBeNull();
  });

  it('a stale failure for the first athlete does not paint the second as failed', async () => {
    const slowJordan = deferred<Response>();
    await renderWorkspace((athleteId) => (athleteId === 'ath_1'
      ? slowJordan.promise
      : jsonResponse({ today: null })));

    await pickAthlete('Jordan P.');
    await pickAthlete('Sam R.');

    await act(async () => {
      slowJordan.resolve(jsonResponse({ error: 'Internal server error' }, { ok: false, status: 500 }));
    });

    expect(within(panel()).getByText(NO_CHECK_IN_TODAY)).not.toBeNull();
    expect(within(panel()).queryByText(READ_FAILED)).toBeNull();
  });
});

/* ---------------------------------------------------------------------------
   A-FIN-08: the session note reaches the coach.

   The athlete has been answering "Anything your coach should know before you
   start?" since A-FIN-01. The text went onto pilot.sessions and stopped there:
   no coach screen has ever shown it. These cases are about the subsection that
   closes that, and the specific ways a screen can turn a child's message into
   something false -- opening it for nobody, drawing it under the wrong name,
   printing the system's own filler as a sentence a child wrote, saying "no
   note" when nobody could look, or naming an author the row does not record.
   --------------------------------------------------------------------------- */

describe('the note read starts from a deliberate pick', () => {
  it('asks for no note at all until a coach clicks a roster row', async () => {
    /* The roster seeds `selectedAthleteId` with its first athlete
       (CoachWorkspace.loadAthletes), and a seeded id is not permission to open
       a message a child addressed to a coach. So: nothing asked for, no
       subsection on screen, and one sentence telling the coach how to start. */
    const fetchMock = await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => jsonResponse({ today: { note: SHARED_NOTE } }),
    );

    expect(sessionNoteRequests(fetchMock)).toHaveLength(0);
    expect(within(panel()).getByText(NO_SELECTION)).not.toBeNull();
    expect(screen.queryByRole('region', { name: 'Session note' })).toBeNull();
    expect(panel().textContent).not.toContain('Ankle rolled');
  });

  it('starts exactly one read, for the athlete clicked, by GET with the session cookie', async () => {
    const fetchMock = await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_2') }),
      () => jsonResponse({ today: { note: SHARED_NOTE } }),
    );

    await pickAthlete('Sam R.');

    const requests = sessionNoteRequests(fetchMock);
    expect(requests).toHaveLength(1);
    const [url, init] = requests[0];
    expect(String(url)).toContain('/api/pilot/coach/athlete-session-note?athlete_id=ath_2');
    expect(String(url)).not.toContain('athlete_id=ath_1');
    expect(init?.method).toBe('GET');
    expect(init?.credentials).toBe('include');
  });

  it('shows the note to a coach this screen holds no assignment or coverage for', async () => {
    /* WHO MAY READ is the route's decision and is proved there
       (app/api/pilot/coach/athlete-session-note/route.test.ts): any coach or
       organization admin in the athlete's own organization, per Jason
       2026-09-25. What this case proves is the part the SCREEN owns -- that it
       reads the organization-scoped note route and consults nothing about a
       relationship first. The attendance read reports nobody covered, so the
       roster itself marks this athlete NotCovered, and the note still arrives;
       and /api/pilot/sessions/list, whose narrower gate this slice
       deliberately did not widen, is never asked. */
    const fetchMock = await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_2') }),
      () => jsonResponse({ today: { note: SHARED_NOTE } }),
      { covered: [] },
    );

    await pickAthlete('Sam R.');

    expect(noteText()).toBe(SHARED_NOTE);
    expect(sessionNoteRequests(fetchMock)).toHaveLength(1);
    expect(sessionsListRequests(fetchMock)).toHaveLength(0);
  });
});

describe('a shared note is read back exactly as stored, and claims no author', () => {
  it('renders the text verbatim, line breaks and all, under the neutral attribution', async () => {
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => jsonResponse({ today: { note: SHARED_NOTE } }),
    );
    await pickAthlete('Jordan P.');

    expect(noteText()).toBe(SHARED_NOTE);
    // The line break specifically: not asserted by the equality above alone,
    // because a reflowed note would differ in a way easy to miss in a diff.
    expect(noteText()).toContain('\n');
    expect(within(notePanel()).getByText(NOTE_ATTRIBUTION)).not.toBeNull();
    expect(within(notePanel()).queryByText(NO_NOTE_WRITTEN)).toBeNull();
    expect(within(notePanel()).queryByText(NO_SESSION_TODAY)).toBeNull();
  });

  it('heads the block "Session note" and names nobody as its writer', async () => {
    /* pilot.sessions.notes records no writer and no last editor, and a coach or
       an organization_admin can write that column through
       /api/pilot/sessions/update -- so every one of these wordings would be the
       screen asserting an authorship the row cannot establish. The wellness
       record above IS athlete-owned and keeps its own caption; this block may
       not borrow it, which is why the caption is also checked to be still
       where it belongs. */
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => jsonResponse({ today: { note: SHARED_NOTE } }),
    );
    await pickAthlete('Jordan P.');

    expect(within(notePanel()).getByRole('heading', { name: 'Session note' })).not.toBeNull();

    const text = notePanel().textContent ?? '';
    expect(text).not.toMatch(/self-reported/i);
    expect(text).not.toMatch(/athlete['’]s note/i);
    expect(text).not.toMatch(/written by the athlete/i);
    expect(text).not.toMatch(/before you start/i);

    // Both halves of the attribution, asserted separately: dropping the first
    // stops saying where the text lives, dropping the second stops admitting
    // the row records no author.
    expect(text).toContain('Recorded on this session.');
    expect(text).toMatch(/does not record who wrote or last edited/);

    expect(within(panel()).getByText('Self-reported by the athlete.')).not.toBeNull();
  });

  it('a session with no human note gets its own sentence and no empty note block', async () => {
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => jsonResponse({ today: { note: null } }),
    );
    await pickAthlete('Jordan P.');

    expect(within(notePanel()).getByText(NO_NOTE_WRITTEN)).not.toBeNull();
    expect(within(notePanel()).queryByText(NO_SESSION_TODAY)).toBeNull();
    expect(noteText()).toBeNull();
    // "this text" has no referent when there is none, so the attribution is not
    // printed over an empty block.
    expect(within(notePanel()).queryByText(NOTE_ATTRIBUTION)).toBeNull();
  });

  it.each([
    ['the A-FIN-01 placeholder', SYSTEM_PLACEHOLDER],
    ['the pre-A-FIN-01 readiness marker', HISTORICAL_AUTO_NOTE],
    ['a readiness marker for another band', 'Auto check-in readiness RED'],
    ['a note stored empty', ''],
    ['a note of whitespace only', '  \n\t '],
  ])('shows %s as no note written, never as somebody\'s words', async (_label, note) => {
    /* getTodaySessionNote already turns all five into note: null before the
       response leaves the server. These cases put them on the wire anyway,
       because this is the one failure the subsection cannot recover from: a
       coach reading "Auto check-in readiness GREEN" as a sentence a child wrote
       about themselves is not undone by fixing the server afterwards. The
       component recognises them from the same shared definition, so the two
       gates cannot drift apart. */
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => jsonResponse({ today: { note } }),
    );
    await pickAthlete('Jordan P.');

    expect(within(notePanel()).getByText(NO_NOTE_WRITTEN)).not.toBeNull();
    expect(noteText()).toBeNull();
    expect(within(notePanel()).queryByText(NOTE_ATTRIBUTION)).toBeNull();
    expect(panel().textContent).not.toContain('No athlete note provided');
    expect(panel().textContent).not.toContain('Auto check-in readiness');
  });
});

describe('no session, no note and no read are three different answers', () => {
  it('no session today is said plainly, and is not a failed read', async () => {
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => jsonResponse({ today: null }),
    );
    await pickAthlete('Jordan P.');

    expect(within(notePanel()).getByText(NO_SESSION_TODAY)).not.toBeNull();
    expect(within(notePanel()).queryByText(NO_NOTE_WRITTEN)).toBeNull();
    expect(within(notePanel()).queryByText(NOTE_READ_FAILED)).toBeNull();
    expect(within(notePanel()).queryByText(NOTE_ATTRIBUTION)).toBeNull();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('a server failure says the read did not land, with the status kept off the screen', async () => {
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => jsonResponse({ error: 'Internal server error' }, { ok: false, status: 500 }),
    );
    await pickAthlete('Jordan P.');

    expect(within(notePanel()).getByText(NOTE_READ_FAILED)).not.toBeNull();
    expect(within(notePanel()).queryByText(NO_SESSION_TODAY)).toBeNull();
    expect(within(notePanel()).queryByText(NO_NOTE_WRITTEN)).toBeNull();
    expect(notePanel().textContent).not.toMatch(/500|Internal server error/);
    expect(consoleError).toHaveBeenCalledWith(expect.objectContaining({
      event: 'coach-session-note-load-failed',
      error: expect.objectContaining({ cause: { status: 500 } }),
    }));
  });

  it('a request that never landed is a failed read, not an absent session', async () => {
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => {
        throw new TypeError('Failed to fetch');
      },
    );
    await pickAthlete('Jordan P.');

    expect(within(notePanel()).getByText(NOTE_READ_FAILED)).not.toBeNull();
    expect(within(notePanel()).queryByText(NO_SESSION_TODAY)).toBeNull();
    expect(notePanel().textContent).not.toMatch(/Failed to fetch/);
  });

  it.each([
    ['a body with no `today` at all', {}],
    ['a `today` that is not an object', { today: 'nothing today' }],
    ['a `today` carrying no `note` key', { today: {} }],
    ['a note sent as a number', { today: { note: 7 } }],
  ])('%s is a failed read, never "no session" and never "no note written"', async (_label, body) => {
    /* `payload.today ?? null` would turn every one of these into "No session
       started today." -- a claim about a child's day that nothing made. */
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => jsonResponse(body),
    );
    await pickAthlete('Jordan P.');

    expect(within(notePanel()).getByText(NOTE_READ_FAILED)).not.toBeNull();
    expect(within(notePanel()).queryByText(NO_SESSION_TODAY)).toBeNull();
    expect(within(notePanel()).queryByText(NO_NOTE_WRITTEN)).toBeNull();
  });

  it('a refusal is reported as a read that did not land, not as an absent note', async () => {
    /* Both routes gate on organization membership, so a refusal arrives on
       both. The wellness block carries the sentence that names the audience;
       the note block says only that it could not be read, and deliberately
       gets no second refusal sentence of its own. What it must never do is
       answer a refusal with "No session note written today." -- a claim about
       a child nobody is cleared to make a claim about. */
    const forbidden = () => jsonResponse(
      { error: 'Forbidden: athlete does not belong to organization' },
      { ok: false, status: 403 },
    );
    await renderWorkspace(forbidden, forbidden);
    await pickAthlete('Jordan P.');

    expect(within(panel()).getByText(NO_ACCESS)).not.toBeNull();
    expect(within(notePanel()).getByText(NOTE_READ_FAILED)).not.toBeNull();
    expect(within(notePanel()).queryByText(NO_NOTE_WRITTEN)).toBeNull();
    expect(within(notePanel()).queryByText(NO_SESSION_TODAY)).toBeNull();
    expect(notePanel().textContent).not.toMatch(/Forbidden|403/);
  });

  it('a failed note read can be tried again, and the retry reads the same athlete', async () => {
    let attempts = 0;
    const fetchMock = await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => {
        attempts += 1;
        return attempts === 1
          ? jsonResponse({ error: 'Internal server error' }, { ok: false, status: 500 })
          : jsonResponse({ today: { note: SHARED_NOTE } });
      },
    );
    await pickAthlete('Jordan P.');
    expect(within(notePanel()).getByText(NOTE_READ_FAILED)).not.toBeNull();

    await act(async () => {
      fireEvent.click(within(notePanel()).getByRole('button', { name: 'Try loading the session note again' }));
    });

    expect(within(notePanel()).queryByText(NOTE_READ_FAILED)).toBeNull();
    expect(noteText()).toBe(SHARED_NOTE);
    const urls = sessionNoteRequests(fetchMock).map(([url]) => String(url));
    expect(urls).toHaveLength(2);
    expect(urls.every((url) => url.includes('athlete_id=ath_1'))).toBe(true);
  });
});

describe('one athlete\'s note never appears under another\'s name', () => {
  const JORDAN_SHARED = 'Jordan: knee is bad, no sparring tonight.';
  const SAM_SHARED = 'Sam: shoulder feels fine.';

  it('a late note for the first athlete cannot render under the second', async () => {
    const slowJordan = deferred<Response>();
    const signals: Record<string, AbortSignal | undefined> = {};
    await renderWorkspace(
      (athleteId) => jsonResponse({ today: checkInRow(athleteId) }),
      (athleteId, init) => {
        signals[athleteId] = init?.signal ?? undefined;
        return athleteId === 'ath_1' ? slowJordan.promise : jsonResponse({ today: { note: SAM_SHARED } });
      },
    );

    await pickAthlete('Jordan P.');
    await pickAthlete('Sam R.');

    // Picking Sam cancelled Jordan's note request outright.
    expect(signals.ath_1?.aborted).toBe(true);
    expect(signals.ath_2?.aborted).toBe(false);
    expect(noteText()).toBe(SAM_SHARED);

    // Jordan's note arrives anyway (a fetch that ignores the signal). It is
    // dropped: Sam's stays on screen and Jordan's never appears.
    await act(async () => {
      slowJordan.resolve(jsonResponse({ today: { note: JORDAN_SHARED } }));
    });

    expect(noteText()).toBe(SAM_SHARED);
    expect(panel().textContent).not.toContain('no sparring tonight');
  });

  it('a first athlete\'s note landing while the second is still loading is not shown', async () => {
    const slowJordan = deferred<Response>();
    const slowSam = deferred<Response>();
    await renderWorkspace(
      (athleteId) => jsonResponse({ today: checkInRow(athleteId) }),
      (athleteId) => (athleteId === 'ath_1' ? slowJordan.promise : slowSam.promise),
    );

    await pickAthlete('Jordan P.');
    await pickAthlete('Sam R.');

    await act(async () => {
      slowJordan.resolve(jsonResponse({ today: { note: JORDAN_SHARED } }));
    });

    // Still Sam's loading line -- not Jordan's note, and not a failure.
    expect(within(notePanel()).getByText(NOTE_LOADING)).not.toBeNull();
    expect(noteText()).toBeNull();
    expect(panel().textContent).not.toContain('no sparring tonight');
    expect(within(notePanel()).queryByText(NOTE_READ_FAILED)).toBeNull();

    await act(async () => {
      slowSam.resolve(jsonResponse({ today: { note: null } }));
    });
    expect(within(notePanel()).getByText(NO_NOTE_WRITTEN)).not.toBeNull();
  });

  it('a stale note failure for the first athlete does not paint the second as failed', async () => {
    const slowJordan = deferred<Response>();
    await renderWorkspace(
      (athleteId) => jsonResponse({ today: checkInRow(athleteId) }),
      (athleteId) => (athleteId === 'ath_1' ? slowJordan.promise : jsonResponse({ today: null })),
    );

    await pickAthlete('Jordan P.');
    await pickAthlete('Sam R.');

    await act(async () => {
      slowJordan.resolve(jsonResponse({ error: 'Internal server error' }, { ok: false, status: 500 }));
    });

    expect(within(notePanel()).getByText(NO_SESSION_TODAY)).not.toBeNull();
    expect(within(notePanel()).queryByText(NOTE_READ_FAILED)).toBeNull();
  });
});

describe('the check-in and the note fail separately', () => {
  /* Two routes, two states, two controllers. A wellness outage says nothing
     about whether a note was written, and a note outage says nothing about
     whether the athlete checked in -- so neither may be found wearing the
     other's outcome. */

  it('a failed wellness read leaves a good note read intact', async () => {
    await renderWorkspace(
      () => jsonResponse({ error: 'Internal server error' }, { ok: false, status: 500 }),
      () => jsonResponse({ today: { note: SHARED_NOTE } }),
    );
    await pickAthlete('Jordan P.');

    expect(within(panel()).getByText(READ_FAILED)).not.toBeNull();
    expect(noteText()).toBe(SHARED_NOTE);
    expect(within(notePanel()).queryByText(NOTE_READ_FAILED)).toBeNull();
  });

  it('a failed note read leaves a good wellness read intact', async () => {
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => jsonResponse({ error: 'Internal server error' }, { ok: false, status: 500 }),
    );
    await pickAthlete('Jordan P.');

    expect(within(notePanel()).getByText(NOTE_READ_FAILED)).not.toBeNull();
    expect(measure('Sleep')).toBe('7.5 hours');
    expect(within(panel()).queryByText(READ_FAILED)).toBeNull();
    expect(within(panel()).queryByText(NO_CHECK_IN_TODAY)).toBeNull();
  });

  it('an absent check-in and an absent session are reported one each', async () => {
    await renderWorkspace(
      () => jsonResponse({ today: null }),
      () => jsonResponse({ today: null }),
    );
    await pickAthlete('Jordan P.');

    expect(within(panel()).getByText(NO_CHECK_IN_TODAY)).not.toBeNull();
    expect(within(notePanel()).getByText(NO_SESSION_TODAY)).not.toBeNull();
    expect(consoleError).not.toHaveBeenCalled();
  });
});

/* RETRACTION REACHES A SCREEN THAT IS ALREADY OPEN.
   The note is read once, when the coach deliberately picks a roster row, and
   nothing revalidated it afterwards. So the sequence the owner decision of
   2026-09-25 exists to permit -- an athlete shares, thinks again, withdraws --
   left the withdrawn words rendered on any coach screen that happened to be
   sitting on that athlete, for as long as it stayed there. The server had
   retracted it; this panel had not, and the only path back to the server was
   to click away and click back.

   These pin the re-read, and the distinction that makes it safe: a refresh
   that FAILS says the read did not land. It must never be allowed to look
   like a withdrawal, because "the athlete took it back" and "we could not ask"
   are different facts about a child. */
describe('a withdrawn note can be cleared from an already-open coach screen', () => {
  it('refreshing after a withdrawal drops the text and shows the no-note state', async () => {
    let withdrawn = false;
    await renderWorkspace(
      (athleteId) => jsonResponse({ today: checkInRow(athleteId) }),
      () => jsonResponse({ today: { note: withdrawn ? null : SHARED_NOTE } }),
    );

    await pickAthlete('Jordan P.');
    expect(noteText()).toBe(SHARED_NOTE);

    // The athlete withdraws it in their own browser. Nothing tells this screen,
    // and nothing should: the point is that the coach can ask again.
    withdrawn = true;
    expect(noteText()).toBe(SHARED_NOTE);

    await act(async () => {
      fireEvent.click(within(notePanel()).getByRole('button', { name: 'Refresh session note' }));
    });

    expect(within(notePanel()).getByText(NO_NOTE_WRITTEN)).not.toBeNull();
    expect(notePanel().textContent).not.toContain('Ankle rolled');
  });

  it('a failed refresh reports the failure and never implies a withdrawal', async () => {
    let fail = false;
    await renderWorkspace(
      (athleteId) => jsonResponse({ today: checkInRow(athleteId) }),
      () => (fail
        ? jsonResponse({ error: 'Internal server error' }, { ok: false, status: 500 })
        : jsonResponse({ today: { note: SHARED_NOTE } })),
    );

    await pickAthlete('Jordan P.');
    expect(noteText()).toBe(SHARED_NOTE);

    fail = true;
    await act(async () => {
      fireEvent.click(within(notePanel()).getByRole('button', { name: 'Refresh session note' }));
    });

    expect(within(notePanel()).getByText(NOTE_READ_FAILED)).not.toBeNull();
    expect(within(notePanel()).queryByText(NO_NOTE_WRITTEN)).toBeNull();
    expect(within(notePanel()).queryByText(NO_SESSION_TODAY)).toBeNull();
  });

  it('offers the re-read in every successful state, not only where text is showing', async () => {
    await renderWorkspace(
      (athleteId) => jsonResponse({ today: checkInRow(athleteId) }),
      () => jsonResponse({ today: null }),
    );

    await pickAthlete('Jordan P.');

    expect(within(notePanel()).getByText(NO_SESSION_TODAY)).not.toBeNull();
    expect(within(notePanel()).getByRole('button', { name: 'Refresh session note' })).not.toBeNull();
  });

  it('is not offered before a coach has picked anybody', async () => {
    await renderWorkspace(
      (athleteId) => jsonResponse({ today: checkInRow(athleteId) }),
      () => jsonResponse({ today: { note: SHARED_NOTE } }),
    );

    expect(screen.queryByRole('button', { name: 'Refresh session note' })).toBeNull();
  });
});

describe('body mass rides beside the check-in from its own route (elite-boxing item 5)', () => {
  const FLAG = 'Weight down 6.0% in 7 days (132.3 lb → 124.3 lb). Check in with the athlete.';
  const summary = (flagText: string | null) => ({
    body_mass: {
      latest: { kilograms: 56.4, pounds: 124.3, observed_at: '2026-09-21T17:00:00.000Z' },
      change: null,
      flagged: flagText !== null,
      flag_text: flagText,
      threshold_percent: 5,
      window_days: 7,
    },
  });

  it("shows the latest weight and the server's flag sentence as written", async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }), NO_SESSION_TODAY_ROUTE, {
      bodyMass: () => jsonResponse(summary(FLAG)),
    });
    await pickAthlete('Jordan P.');

    const block = await within(panel()).findByTestId('coach-body-mass');
    expect(block.textContent).toContain('Body mass: 124.3 lb');
    expect(within(block).getByRole('status').textContent).toBe(FLAG);
  });

  it('a gain a larger loss would hide has its own line; the same sentence is never shown twice (build item 25, D17)', async () => {
    const GAIN = 'Weight up 7.1% in 3 days (154.3 lb → 165.3 lb). Check in with the athlete.';
    const withGain = (gain: string) => ({ body_mass: { ...summary(FLAG).body_mass, gain_flag_text: gain } });
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }), NO_SESSION_TODAY_ROUTE, {
      bodyMass: () => jsonResponse(withGain(GAIN)),
    });
    await pickAthlete('Jordan P.');
    const block = await within(panel()).findByTestId('coach-body-mass');
    expect(within(block).getAllByRole('status').map((line) => line.textContent)).toEqual([FLAG, GAIN]);
  });

  it('a gain that is itself the larger change is one line', async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }), NO_SESSION_TODAY_ROUTE, {
      bodyMass: () => jsonResponse({ body_mass: { ...summary(FLAG).body_mass, gain_flag_text: FLAG } }),
    });
    await pickAthlete('Jordan P.');
    const block = await within(panel()).findByTestId('coach-body-mass');
    expect(within(block).getAllByRole('status')).toHaveLength(1);
  });

  it('no flag sentence, no flag line', async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }), NO_SESSION_TODAY_ROUTE, {
      bodyMass: () => jsonResponse(summary(null)),
    });
    await pickAthlete('Jordan P.');

    const block = await within(panel()).findByTestId('coach-body-mass');
    expect(within(block).queryByRole('status')).toBeNull();
  });

  it("null (no weigh-in, or not this coach's to see) shows nothing, and the check-in is unaffected", async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }));
    await pickAthlete('Jordan P.');

    await within(panel()).findByText(/Today's report for Jordan P\./);
    expect(within(panel()).queryByTestId('coach-body-mass')).toBeNull();
  });

  it('a failed weight read never fails the check-in, and says it failed rather than looking like no weight', async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }), NO_SESSION_TODAY_ROUTE, {
      bodyMass: () => jsonResponse({}, { ok: false, status: 500 }),
    });
    await pickAthlete('Jordan P.');

    await within(panel()).findByText(/Today's report for Jordan P\./);
    expect(within(panel()).queryByTestId('coach-body-mass')).toBeNull();
    expect((await within(panel()).findByTestId('coach-body-mass-unavailable')).textContent)
      .toMatch(/could not be loaded/);
  });

  it('an unreadable weight body is a failed read too', async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }), NO_SESSION_TODAY_ROUTE, {
      bodyMass: () => jsonResponse({ body_mass: { latest: 'nonsense' } }),
    });
    await pickAthlete('Jordan P.');

    await within(panel()).findByTestId('coach-body-mass-unavailable');
  });
});

describe('the athlete\'s own coach can correct a mistyped weight (Jason 2026-10-04, "Athlete or their coach")', () => {
  const FLAG = 'Weight down 6.0% in 7 days (132.3 lb → 124.3 lb). Check in with the athlete.';
  const ENTRIES = [
    { observation_id: 'obs-typo', kilograms: 56.4, pounds: 124.3, observed_at: '2026-09-21T17:00:00.000Z' },
    { observation_id: 'obs-prior', kilograms: 60, pounds: 132.3, observed_at: '2026-09-14T17:00:00.000Z' },
  ];
  const read = (canCorrect: boolean) => ({
    body_mass: {
      latest: ENTRIES[0],
      correctable_entries: ENTRIES,
      flagged: true,
      flag_text: FLAG,
    },
    can_correct: canCorrect,
  });
  const correctButton = (block: HTMLElement, pounds: number) =>
    within(block).getByRole('button', { name: new RegExp(`^Correct the ${pounds} lb entry`) });

  it('no "Correct" for a coach the route does not allow', async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }), NO_SESSION_TODAY_ROUTE, {
      bodyMass: () => jsonResponse(read(false)),
    });
    await pickAthlete('Jordan P.');

    const block = await within(panel()).findByTestId('coach-body-mass');
    expect(within(block).queryByRole('button', { name: /^Correct/ })).toBeNull();
  });

  it('corrects the entry chosen, not just the latest, then shows the corrected weight and the recomputed flag', async () => {
    const posts: unknown[] = [];
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }), NO_SESSION_TODAY_ROUTE, {
      bodyMass: (_athleteId, init) => {
        if (init?.method === 'POST') {
          posts.push(JSON.parse(String(init.body)));
          return jsonResponse({
            corrected: { observation_id: 'obs-fixed', supersedes_observation_id: 'obs-prior' },
            body_mass: {
              latest: ENTRIES[0],
              correctable_entries: [ENTRIES[0], { ...ENTRIES[1], observation_id: 'obs-fixed', pounds: 125.7 }],
              flagged: false,
              flag_text: null,
            },
            can_correct: true,
          });
        }
        return jsonResponse(read(true));
      },
    });
    await pickAthlete('Jordan P.');

    const block = await within(panel()).findByTestId('coach-body-mass');
    fireEvent.click(correctButton(block, 132.3));
    fireEvent.change(within(block).getByLabelText('Correct weight'), { target: { value: '125.7' } });
    await act(async () => {
      fireEvent.click(within(block).getByRole('button', { name: 'Save correction' }));
    });

    expect(posts).toEqual([{ athlete_id: 'ath_1', observation_id: 'obs-prior', body_mass: 125.7, body_mass_unit: 'lb' }]);
    const after = await within(panel()).findByTestId('coach-body-mass');
    expect(after.textContent).not.toContain(FLAG);
    expect(after.textContent).toContain('125.7 lb');
    expect(after.textContent).not.toContain('132.3 lb');
    expect(after.textContent).toContain('Corrected to 125.7 lb. The earlier entry stays on record.');
  });

  it('a refusal shows the server\'s reason and keeps the form and what was typed', async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }), NO_SESSION_TODAY_ROUTE, {
      bodyMass: (_athleteId, init) => (init?.method === 'POST'
        ? jsonResponse({ error: 'Only the athlete or their own coach can correct a body mass entry.' }, { ok: false, status: 403 })
        : jsonResponse(read(true))),
    });
    await pickAthlete('Jordan P.');

    const block = await within(panel()).findByTestId('coach-body-mass');
    fireEvent.click(correctButton(block, 124.3));
    fireEvent.change(within(block).getByLabelText('Correct weight'), { target: { value: '131' } });
    await act(async () => {
      fireEvent.click(within(block).getByRole('button', { name: 'Save correction' }));
    });

    const after = await within(panel()).findByTestId('coach-body-mass');
    expect(after.textContent).toContain('Body mass: 124.3 lb');
    expect(after.textContent).toContain('Only the athlete or their own coach can correct a body mass entry.');
    expect((within(after).getByLabelText('Correct weight') as HTMLInputElement).value).toBe('131');
  });
});

// BODYMASS-1 (OVERWATCH GO on #2725). 19A-F5: an athlete whose only weight in
// the last month is out of range (a stored 0, a 700-for-70 slip) still gets
// "Correct" from their coach. 19A-F7: a correction whose results could not be
// worked out again says so. Q3: a lost reply is read again, never "not saved".
describe('BODYMASS-1: the coach corrects an out-of-range weight, and hears how it went', () => {
  const ZERO = { observation_id: 'obs-zero', kilograms: 0, pounds: 0, observed_at: '2026-09-21T17:00:00.000Z' };
  const FIXED = { observation_id: 'obs-fixed', kilograms: 52, pounds: 114.6, observed_at: '2026-09-21T17:00:00.000Z' };
  const onlyZero = {
    body_mass: { latest: null, correctable_entries: [ZERO], flagged: false, flag_text: null },
    can_correct: true,
  };
  const afterFix = {
    body_mass: { latest: FIXED, correctable_entries: [FIXED], flagged: false, flag_text: null },
    can_correct: true,
  };

  async function correctZero(post: (init: RequestInit) => Response | Promise<Response>, reads: Array<Record<string, unknown>> = []) {
    let read = 0;
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }), NO_SESSION_TODAY_ROUTE, {
      bodyMass: (_athleteId, init) => {
        if (init?.method === 'POST') return post(init);
        const answer = read === 0 ? onlyZero : (reads[read - 1] ?? onlyZero);
        read += 1;
        return jsonResponse(answer);
      },
    });
    await pickAthlete('Jordan P.');
    const block = await within(panel()).findByTestId('coach-body-mass');
    fireEvent.click(within(block).getByRole('button', { name: /^Correct the 0 lb entry/ }));
    fireEvent.change(within(block).getByLabelText('Correct weight'), { target: { value: '114.6' } });
    await act(async () => {
      fireEvent.click(within(block).getByRole('button', { name: 'Save correction' }));
    });
    return within(panel()).findByTestId('coach-body-mass');
  }

  it('with no in-range weight, the stored 0 is listed with Correct, and no weight line or flag is invented', async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }), NO_SESSION_TODAY_ROUTE, {
      bodyMass: () => jsonResponse(onlyZero),
    });
    await pickAthlete('Jordan P.');

    const block = await within(panel()).findByTestId('coach-body-mass');
    expect(block.textContent).not.toContain('Body mass:');
    expect(within(block).queryByRole('status')).toBeNull();
    expect(within(block).getByRole('button', { name: /^Correct the 0 lb entry/ })).toBeTruthy();
  });

  it('a reader the route does not let correct sees nothing for that athlete, as before', async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }), NO_SESSION_TODAY_ROUTE, {
      bodyMass: () => jsonResponse({ ...onlyZero, can_correct: false }),
    });
    await pickAthlete('Jordan P.');

    await within(panel()).findByText(/Today's report for Jordan P\./);
    expect(within(panel()).queryByTestId('coach-body-mass')).toBeNull();
    expect(within(panel()).queryByTestId('coach-body-mass-unavailable')).toBeNull();
  });

  it('the correction lands and the corrected weight is shown', async () => {
    const after = await correctZero(() => jsonResponse({
      corrected: { observation_id: 'obs-fixed', supersedes_observation_id: 'obs-zero', calculation_failed: false },
      ...afterFix,
    }));
    expect(after.textContent).toContain('Body mass: 114.6 lb');
    expect(after.textContent).toContain('Corrected to 114.6 lb. The earlier entry stays on record.');
    expect(after.textContent).not.toContain('could not be calculated');
  });

  it('a correction whose results could not be worked out again stands, and says so', async () => {
    const after = await correctZero(() => jsonResponse({
      corrected: { observation_id: 'obs-fixed', supersedes_observation_id: 'obs-zero', calculation_failed: true },
      ...afterFix,
    }));
    expect(after.textContent).toContain('Body mass: 114.6 lb');
    expect(after.textContent).toContain(
      'Corrected to 114.6 lb. The earlier entry stays on record. Its results could not be calculated.',
    );
  });

  it('a lost reply is read again: an entry no longer listed is said as exactly that, never as saved or not saved', async () => {
    const after = await correctZero(() => { throw new TypeError('Failed to fetch'); }, [afterFix]);
    expect(after.textContent).toContain('No answer came back, so whether the correction saved was not known.');
    expect(after.textContent).toContain('Reading again, the earlier entry is no longer listed to correct.');
    expect(after.textContent).toContain('Body mass: 114.6 lb');
    expect(after.textContent).not.toMatch(/was not saved/);
  });

  it('a lost reply whose read still lists the entry says the record shows the earlier weight, form kept', async () => {
    const after = await correctZero(() => { throw new TypeError('Failed to fetch'); }, [onlyZero]);
    expect(after.textContent).toContain('Reading again, the record still shows the earlier weight. Try again.');
    expect((within(after).getByLabelText('Correct weight') as HTMLInputElement).value).toBe('114.6');
    expect(after.textContent).not.toMatch(/was not saved/);
  });

  it.each([
    ['the read fails too', () => jsonResponse({}, { ok: false, status: 500 })],
    ['a server fault answers the correction, and the read fails', null],
  ])('%s: not known, and the screen says to reload before correcting again', async (_label, readAnswer) => {
    let read = 0;
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }), NO_SESSION_TODAY_ROUTE, {
      bodyMass: (_athleteId, init) => {
        if (init?.method === 'POST') {
          if (readAnswer) throw new TypeError('Failed to fetch');
          return jsonResponse({ error: 'Internal error' }, { ok: false, status: 502 });
        }
        read += 1;
        return read === 1 ? jsonResponse(onlyZero) : jsonResponse({}, { ok: false, status: 500 });
      },
    });
    await pickAthlete('Jordan P.');
    const block = await within(panel()).findByTestId('coach-body-mass');
    fireEvent.click(within(block).getByRole('button', { name: /^Correct the 0 lb entry/ }));
    fireEvent.change(within(block).getByLabelText('Correct weight'), { target: { value: '114.6' } });
    await act(async () => {
      fireEvent.click(within(block).getByRole('button', { name: 'Save correction' }));
    });
    const after = await within(panel()).findByTestId('coach-body-mass');
    expect(after.textContent).toContain(
      'No answer came back, so whether the correction saved was not known. The weights could not be read again. '
      + 'Reload to check before correcting again.',
    );
    expect(after.textContent).not.toMatch(/was not saved/);
  });
});

// OD-2026-10-06-024 ruling 1, "Warn only, both places": a staff member reading an
// athlete's wellness check-in is told when that athlete is under an active
// training hold. The check-in reads exactly as before and nothing is blocked.
// Pinned on the rendered DOM (jsdom); how it looks has not been checked.
describe('an active training hold is shown beside the wellness check-in and blocks nothing', () => {
  const HOLD_WARNING = {
    hold_id: 'hold-1',
    scope: 'contact_only',
    reason_category: 'medical',
    athlete_explanation: 'Your knee needs a rest from contact.',
    lift_condition_text: 'Cleared by the doctor.',
    expires_at: null,
  };

  function holdNotice(): HTMLElement | undefined {
    return within(panel()).queryAllByRole('status').find((element) => element.textContent?.includes('Active Training Hold'));
  }

  it('shows the hold facts above a check-in that still reads exactly as stored', async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1', { note: JORDAN_NOTE }), hold_warning: HOLD_WARNING }));
    await pickAthlete('Jordan P.');

    const notice = holdNotice();
    expect(notice).toBeDefined();
    expect(notice?.textContent).toContain('CONTACT WORK for this athlete (medical).');
    expect(notice?.textContent).toContain('Your knee needs a rest from contact.');
    expect(notice?.textContent).toContain('To lift it: Cleared by the doctor.');
    // The check-in is untouched by the warning.
    expect(measure('Energy')).not.toBe('');
    expect(panel().textContent).toContain('Left knee is "tight" after sparring.');
  });

  it('shows the hold even when there is no check-in today', async () => {
    await renderWorkspace(() => jsonResponse({ today: null, hold_warning: HOLD_WARNING }));
    await pickAthlete('Jordan P.');

    expect(holdNotice()).toBeDefined();
    expect(within(panel()).getByText(NO_CHECK_IN_TODAY)).not.toBeNull();
  });

  it('a hold written without a lift condition says so rather than inventing one', async () => {
    await renderWorkspace(() => jsonResponse({ today: null, hold_warning: { ...HOLD_WARNING, lift_condition_text: '' } }));
    await pickAthlete('Jordan P.');

    expect(holdNotice()?.textContent).toContain('To lift it: not written down — ask whoever placed the hold.');
  });

  it('no hold: nothing about a hold appears', async () => {
    await renderWorkspace(() => jsonResponse({ today: checkInRow('ath_1') }));
    await pickAthlete('Jordan P.');

    expect(panel().textContent).not.toMatch(/training hold/i);
  });

  it('a hold the server could not read is said to be unknown, never "no hold"', async () => {
    await renderWorkspace(() => jsonResponse({ today: null, hold_warning: 'unreadable' }));
    await pickAthlete('Jordan P.');

    expect(panel().textContent).toContain('Training hold: could not be read');
    expect(panel().textContent).toContain('UNKNOWN');
    expect(holdNotice()).toBeUndefined();
  });

  it('a hold_warning this panel cannot read is never drawn as a hold, and never as "no hold"', async () => {
    await renderWorkspace(() => jsonResponse({ today: null, hold_warning: { scope: 'made_up', reason_category: 'x', athlete_explanation: 'y' } }));
    await pickAthlete('Jordan P.');

    expect(panel().textContent).toContain('Training hold: could not be read');
    expect(holdNotice()).toBeUndefined();
  });

  it('the hold does not follow the coach to the next athlete', async () => {
    await renderWorkspace((athleteId) => jsonResponse(
      athleteId === 'ath_1' ? { today: null, hold_warning: HOLD_WARNING } : { today: null },
    ));
    await pickAthlete('Jordan P.');
    expect(holdNotice()).toBeDefined();

    await pickAthlete('Sam R.');
    await within(panel()).findByText(NO_CHECK_IN_TODAY);
    expect(holdNotice()).toBeUndefined();
  });
});

/* F-067: a coach's run under way, with no session row of the athlete's own,
   used to read "No session started today". The route now says so in
   `session_running`; the panel says a session is running instead. */
const SESSION_RUNNING_NO_NOTE = 'A session is running today. No session note written for this athlete yet.';

describe('a session run under way is not "no session started today" (F-067)', () => {
  it('says a session is running when the route says so and there is no session row', async () => {
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => jsonResponse({ today: null, session_running: true }),
    );
    await pickAthlete('Jordan P.');

    expect(within(notePanel()).getByText(SESSION_RUNNING_NO_NOTE)).not.toBeNull();
    expect(within(notePanel()).queryByText(NO_SESSION_TODAY)).toBeNull();
    expect(within(notePanel()).queryByText(NOTE_READ_FAILED)).toBeNull();
    expect(within(notePanel()).queryByText(NOTE_ATTRIBUTION)).toBeNull();
  });

  it('keeps "No session started today" when no run is under way', async () => {
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => jsonResponse({ today: null, session_running: false }),
    );
    await pickAthlete('Jordan P.');

    expect(within(notePanel()).getByText(NO_SESSION_TODAY)).not.toBeNull();
    expect(within(notePanel()).queryByText(SESSION_RUNNING_NO_NOTE)).toBeNull();
  });

  it('reads only an explicit true: a missing or odd value keeps the older sentence', async () => {
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      (athleteId) => jsonResponse(athleteId === 'ath_1' ? { today: null, session_running: 'yes' } : { today: null }),
    );
    await pickAthlete('Jordan P.');
    expect(within(notePanel()).getByText(NO_SESSION_TODAY)).not.toBeNull();
    expect(within(notePanel()).queryByText(SESSION_RUNNING_NO_NOTE)).toBeNull();

    await pickAthlete('Sam R.');
    await within(notePanel()).findByText(NO_SESSION_TODAY);
    expect(within(notePanel()).queryByText(SESSION_RUNNING_NO_NOTE)).toBeNull();
  });

  it('a session row of the athlete\'s own still answers as before, whatever the run says', async () => {
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      () => jsonResponse({ today: { note: null }, session_running: true }),
    );
    await pickAthlete('Jordan P.');

    expect(within(notePanel()).getByText(NO_NOTE_WRITTEN)).not.toBeNull();
    expect(within(notePanel()).queryByText(SESSION_RUNNING_NO_NOTE)).toBeNull();
  });

  it('the running sentence belongs to the athlete it was read for', async () => {
    await renderWorkspace(
      () => jsonResponse({ today: checkInRow('ath_1') }),
      (athleteId) => jsonResponse({ today: null, session_running: athleteId === 'ath_1' }),
    );
    await pickAthlete('Jordan P.');
    expect(within(notePanel()).getByText(SESSION_RUNNING_NO_NOTE)).not.toBeNull();

    await pickAthlete('Sam R.');
    await within(notePanel()).findByText(NO_SESSION_TODAY);
    expect(within(notePanel()).queryByText(SESSION_RUNNING_NO_NOTE)).toBeNull();
  });
});

describe('the standing-height panel (OD-2026-10-17-026 (b)) sits in the picked athlete\'s wellness view', () => {
  it('asks the height route for the picked athlete and shows that athlete\'s reading', async () => {
    const fetchMock = await renderWorkspace((athleteId) => jsonResponse({ today: checkInRow(athleteId) }), NO_SESSION_TODAY_ROUTE, {
      heights: () => jsonResponse(heightsPayload([{ height_id: '11111111-1111-4111-8111-111111111111', measured_on: '2026-10-01', height_cm: 151.4 }])),
    });
    await pickAthlete('Sam R.');
    const heightCalls = fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/api/pilot/coach/athlete-height'));
    expect(heightCalls).toEqual([expect.stringContaining('athlete_id=ath_2')]);
    const growth = await within(panel()).findByTestId('coach-athlete-growth');
    expect(within(growth).getByText(/Height: 151\.4 cm/)).not.toBeNull();
  });

  it('a slow height reply for the first athlete never draws under the second', async () => {
    const slowJordan = deferred<Response>();
    await renderWorkspace((athleteId) => jsonResponse({ today: checkInRow(athleteId) }), NO_SESSION_TODAY_ROUTE, {
      heights: (athleteId) => (athleteId === 'ath_1'
        ? slowJordan.promise
        : jsonResponse(heightsPayload([{ height_id: '22222222-2222-4222-8222-222222222222', measured_on: '2026-10-01', height_cm: 160.2 }]))),
    });
    await pickAthlete('Jordan P.');
    await pickAthlete('Sam R.');
    await within(panel()).findByText(/Height: 160\.2 cm/);
    await act(async () => {
      slowJordan.resolve(jsonResponse(heightsPayload([{ height_id: '33333333-3333-4333-8333-333333333333', measured_on: '2026-10-01', height_cm: 120.5 }])));
    });
    expect(within(panel()).getByText(/Height: 160\.2 cm/)).not.toBeNull();
    expect(within(panel()).queryByText(/120\.5/)).toBeNull();
  });
});
