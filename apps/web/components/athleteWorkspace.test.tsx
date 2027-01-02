/**
 * @jest-environment jsdom
 */

// The athlete workspace is the one surface a minor sees as "their" data, so the
// two failure modes covered here are the ones that mislead hardest: a tile or a
// tab that states something the backend never said, and a control that looks
// like it did something it did not.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';

jest.mock('next/link', () => ({
  __esModule: true,
  default: function MockLink({ href, children, ...rest }: { href: string; children: React.ReactNode }) {
    return React.createElement('a', { href, ...rest }, children);
  },
}));

import { GOAL_CATEGORIES } from '@/src/server/pilot/contracts';
import { FORMULA_UNITS, OBSERVATION_KINDS } from '@/src/server/pilot/formulas/types';
import type { AnnouncementItem } from './AnnouncementBanner';
import type { RabbitHoleLessonItem } from './RabbitHole';
import AthleteWorkspace, { SMART_GOAL_CATEGORIES } from './AthleteWorkspace';
import { ASK_SHADOW_HELP_LINE, ASK_SHADOW_SAFESPORT_LINE, ASK_SHADOW_SENT_LINE } from './askShadowWords';
import { formatGymStamp, gymDayIso } from '@/src/lib/gymTime';
import { IssuedWorkoutsUnreadableError } from '@/src/lib/issuedWorkouts';
import { clearRoleSession } from './roleSession';
import { setGymTabletMark } from '@/src/lib/gymTabletMark';
import { LOOK_KEY } from './look/looks';
import { leaveForLogin } from '@/src/lib/signOut';
import { resetTabletSignOutForTests } from './TabletIdleSignOut';
import { useArrivalShown } from './TabletArrival';
import type { FightCardPayload } from './profileClient';
import { SPARRING_SYMPTOM_QUESTION } from '@/src/shared/sparringSymptoms';

// The tablet's way out loads /login in full, which jsdom cannot (ARRIVAL-1 PR d).
jest.mock('@/src/lib/signOut', () => ({
  ...jest.requireActual('@/src/lib/signOut'),
  leaveForLogin: jest.fn(),
}));
import { showSleep, skipToAnswers } from '@/src/testing/checkInSteps';

/* How I feel today asks its short questions one at a time (ARRIVAL-1 PR a).
   Tests about what is saved go straight to the answers, where Save is; sleep
   is behind "+ Add more detail". */
async function formAtSave(): Promise<HTMLElement> {
  await waitFor(() => expect(document.querySelector('[data-check-in-step], [data-check-in-answers]')).not.toBeNull());
  skipToAnswers();
  return screen.getByRole('button', { name: 'Save how I feel' });
}
function sleepField(): HTMLElement {
  return showSleep();
}

type FetchCall = { url: string; method: string; body: Record<string, unknown> };

const fetchCalls: FetchCall[] = [];
let authenticated = true;
let resolveGoalPost: ((value: unknown) => void) | null = null;
let painObservationResponse: Response | null = null;
let painObservationError: Error | null = null;
let liveAnnouncements: AnnouncementItem[] = [];
let announcementsFail = false;
let rabbitHolesByAnchor: Record<string, RabbitHoleLessonItem[]> = {};
let rabbitHolesFail = false;
let storedSessions: Array<Record<string, unknown>> = [];
// sessions/get, read when a past session's Details opens (lane REC, REC-1).
let sessionGetAnswer: { status: number; body: unknown } | null = null;
let sessionListFails = false;
/* Whether the server says an after-sparring answer is due (lane U3 B4 tests). */
let sparringAfterDue = false;
/* The athlete's own bookings the scheduler answers with (UXB-17's Next Session tile). */
let schedulerRegistrations: Array<Record<string, unknown>> = [];
/* Today's class and the attendance rows, when a test needs the I'm here card live (F-127). */
let schedulerToday: { classes: Array<Record<string, unknown>>; attendance: Array<Record<string, unknown>> } | null = null;
/* The scheduler's GET held open or failing (ROUND-61, 61-N2). */
let schedulerRead: 'answers' | 'hangs' | 'fails' = 'answers';

/* One Start training (lane AS-8, scrub ATH-24, Overwatch Q3 A on #2020): My
   Corner's. The Session Log keeps its pre-check-in note box, and the note still
   carries into the session, because the Corner's button calls the same
   handleCheckIn. Until AS-8 the Session Log had a second Start training. */
const corner = () => within(screen.getByRole('region', { name: 'My Corner' }));
const sessionLog = () => within(screen.getByRole('region', { name: 'Session log' }));
const startTrainingButton = async () =>
  within(await screen.findByRole('region', { name: 'My Corner' })).findByRole('button', { name: 'Start training' });
// The session read never answers: the workspace stays on 'loading'.
let sessionListHangs = false;
let sessionUpdateFails = false;
let persistSessionUpdates = false;
let holdDraftSaves = false;
// Note writes held on the wire, oldest first. A test releases them in the order
// it wants to prove against. Named for the draft autosave these used to hold;
// what they hold now is the athlete's deliberate Share, which is the same write
// on the same route (see the publication contract in AthleteWorkspace.tsx).
let heldDraftSaves: Array<() => void> = [];
// ENDTRAIN-1: a held note write, when released, is refused instead of stored.
let heldDraftSavesRefused = false;
let storedGoals: Array<Record<string, unknown>> = [];
// The athlete's own media-consent read (is_adult feeds the weight-goal hint): null = fails.
let mediaConsentIsAdult: boolean | null = false;
/* The fight card's read, and whether the next-day sparring check is due (ARRIVAL-1 PR d). */
let profileCard: FightCardPayload | null = null;
let sparringNextDayDue = false;
let logoutHangs = false;
// ROUND-62 F1: the logout's answer, when it is not the default OK.
let logoutAnswer: number | 'throw' | null = null;
let goalUpdateFails = false;
// ATHWORK-1: when set, goals/update waits for this to resolve.
let goalUpdateGate: Promise<void> | null = null;
let sessionCreateFails = false;
let sessionCreateDrops = false;
let sessionCreateLandsThenDrops = false;
let sessionListFailsAfterDrop = false;
/** The route refuses a start as already there (409): the first send landed while this one was on its way. */
let sessionCreateConflicts = false;
let createDropped = false;
let sessionUpdateDrops = false;
let storedAssignments: Array<Record<string, unknown>> = [];
/** The `workouts` the assignments read sends beside its items (lane P7c).
 * Undefined leaves the key out, as an older server's answer would. */
let storedWorkouts: unknown;
/** The closed cards' lines the athlete's read sends (lane RH-1). Undefined leaves the key out. */
let storedClosedCards: unknown;
/** How GET /api/pilot/progression/drill-instruction answers, per assignment id (RH-1). Unset: nothing to open. */
let instructionAnswer: ((assignmentId: string) => Promise<Response>) | null = null;
/**
 * W-D2: what /api/pilot/drill-library answers for an athlete -- the reference
 * drills this gym has adopted, already filtered and projected by the server.
 * The client never filters; there is nothing here for it to filter WITH.
 */
let storedReferenceDrills: Array<Record<string, unknown>> = [];
/** What POST /api/pilot/shadow/observation-projection answers (F-005). */
let storedShadowObservations: Array<Record<string, unknown>> = [];
/** W-D4A: the athlete detail for an opened drill, keyed by reference drill id. */
let storedReferenceDrillDetails: Record<string, Record<string, unknown>> = {};
/** W-D4A: make the detail read fail with a server error (not a 404). */
let detailReadFails = false;
let storedCheckIn: Record<string, unknown> | null;
let checkInReadFails: boolean;
/** A-FIN-01: hold the wellness READ open for the whole test, so "still loading" can be asserted. */
let checkInReadPending: boolean;
// GET /api/pilot/athlete/tracks: what it answers under `tracks`, or a failure.
let storedTracks: unknown = [];
let tracksReadStatus: 'ok' | 'refused' | 'offline' = 'ok';
let assignmentsFail = false;
let assignmentsPending = false;
// "From your coach" (#1542, FC-06): what the coach-messages read returns.
let storedCoachMessages: Array<Record<string, unknown>> = [];

// pilot.sessions stores date as `date` and rpe as `numeric`, so node-postgres
// hands back a timestamp and a string, and the session validator rejects
// either shape on the way back in.
//
// This fixture is deliberately a PRE-MIGRATION row: an open session carrying
// rpe '8' and no rpe_method at all. That 8 is not an effort reading -- it is
// the pre-session readiness slider, which is what check-in wrote into this
// column before pilot_slice_postgres_session_rpe_semantics_migration.sql
// separated the two. The tests below are about what the app does with such a
// row now, which is: replay it untouched on a notes save, and never promote it
// to a session RPE at check-out.
/* AN OPEN SESSION IS ONE THAT STARTED TODAY AT THE GYM.
   A-FIN-08 stopped a previous day's uncompleted row being mistaken for the
   session the athlete is standing in, so a fixture that wants to BE the open
   session has to carry a created_at on the current gym day. These are
   computed rather than written as literals for that reason: a hard-coded
   instant stops being today the moment the suite is run on another date, and
   the failure would look like a bug in the component rather than a stale
   fixture. The stale-session cases pass STALE_CREATED_AT explicitly.

   36 hours back is far enough to land on a different gym day whatever the
   clock says when the suite runs. */
const OPEN_SESSION_CREATED_AT = new Date().toISOString();
const STALE_CREATED_AT = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString();

function openSessionRow(overrides: Record<string, unknown> = {}) {
  return {
    session_id: 'session_1754000000000',
    athlete_id: 'ath_test',
    date: '2026-08-01T00:00:00.000Z',
    rpe: '8',
    notes: 'Left hook felt slow all session, right shoulder tight.',
    completed_flag: false,
    created_at: OPEN_SESSION_CREATED_AT,
    updated_at: OPEN_SESSION_CREATED_AT,
    ...overrides,
  };
}

function announcement(overrides: Partial<AnnouncementItem> = {}): AnnouncementItem {
  return {
    announcement_id: 'ann_1',
    message: 'Hands up, chin down.',
    author_name: 'Coach J.',
    author_role: 'coach',
    created_at: '2026-07-30T12:00:00.000Z',
    placement: 'athlete_workspace',
    kind: 'motivation',
    active: true,
    starts_at: null,
    ends_at: null,
    ...overrides,
  };
}

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    json: async () => body,
  } as unknown as Response;
}

function parseBody(init?: RequestInit): Record<string, unknown> {
  if (typeof init?.body !== 'string') return {};
  try {
    return JSON.parse(init.body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function postedTo(path: string): FetchCall[] {
  return fetchCalls.filter((call) => call.method === 'POST' && call.url.endsWith(path));
}

/** Every request that touched the generated-plan route, by any method. */
function floorPlanCalls(): FetchCall[] {
  return fetchCalls.filter((call) => call.url.includes('/api/pilot/floor-plans'));
}

/** The surface the masthead says is open -- the one line that follows activeTab. */
function openSurface(): string {
  return (screen.getByText(/^Athlete workspace · /).textContent ?? '').replace('Athlete workspace · ', '');
}

/**
 * The work on the Floor, in the order drawn. Read off each card's "Do it"
 * control -- every open card has one, and Log completion is inside it (RH-1) --
 * because other panels on the page draw level-4 headings of their own.
 */
function floorWorkTitles(): string[] {
  return screen
    .getAllByRole('button', { name: /^Do it: / })
    .map((button) => (button.getAttribute('aria-label') ?? '').replace('Do it: ', ''));
}

/** Opens a Floor card to level 2 ("Do it"), as an athlete does (RH-1). */
function openFloorCard(label: string): HTMLElement {
  const button = screen.getByRole('button', { name: `Do it: ${label}` });
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button);
  return button;
}

/** One coach-assigned row as GET /api/pilot/progression/assignments returns it. */
function assignment(overrides: Record<string, unknown> = {}) {
  return {
    assignment_id: 'as-1',
    drill_id: 'drl-1',
    gap_id: 'gap-1',
    drill_name: 'jab_cross',
    drill_display_name: 'Jab-cross on the bag',
    drill_description: 'Two-punch combination.',
    drill_difficulty: 'beginner',
    status: 'assigned',
    completion_percentage: 0,
    created_at: '2026-09-20T17:00:00.000Z',
    ...overrides,
  };
}

/** A stored check-in for today, in the shape GET /api/pilot/athlete/check-in
 * returns it. Every wellness value is null on purpose: absent is the normal
 * state, and a fixture full of numbers would let a component that renders
 * null as 0 or 3 pass anyway. */
function checkedInRecord(): Record<string, unknown> {
  return {
    check_in_id: 'ci_test',
    checked_in_on: '2026-08-28',
    energy: null,
    soreness: null,
    focus: null,
    sleep_hours: null,
    hydration: null,
    motivation: null,
    mental_clarity: null,
    stress: null,
    nutrition_compliance: null,
    note: '',
  };
}

beforeEach(() => {
  fetchCalls.length = 0;
  authenticated = true;
  resolveGoalPost = null;
  painObservationResponse = null;
  painObservationError = null;
  liveAnnouncements = [];
  announcementsFail = false;
  rabbitHolesByAnchor = {};
  rabbitHolesFail = false;
  storedSessions = [];
  sessionGetAnswer = null;
  sessionListFails = false;
  sparringAfterDue = false;
  schedulerRegistrations = [];
  schedulerToday = null;
  schedulerRead = 'answers';
  sessionListHangs = false;
  sessionUpdateFails = false;
  persistSessionUpdates = false;
  holdDraftSaves = false;
  heldDraftSaves = [];
  heldDraftSavesRefused = false;
  storedGoals = [];
  goalUpdateFails = false;
  goalUpdateGate = null;
  sessionCreateFails = false;
  sessionCreateDrops = false;
  sessionCreateLandsThenDrops = false;
  sessionListFailsAfterDrop = false;
  sessionCreateConflicts = false;
  createDropped = false;
  sessionUpdateDrops = false;
  storedAssignments = [];
  storedWorkouts = undefined;
  storedClosedCards = undefined;
  instructionAnswer = null;
  window.sessionStorage.clear();
  storedReferenceDrills = [];
  storedShadowObservations = [];
  storedReferenceDrillDetails = {};
  detailReadFails = false;
  assignmentsFail = false;
  assignmentsPending = false;
  storedCoachMessages = [];
  // Checked in by default. The Floor is gated on today's check-in (owner
  // decision 2026-08-28), so a workspace that had NOT checked in would hide
  // the day's work from every test below that is about the floor rather than
  // about the gate. The gate's own cases set this to null explicitly.
  storedCheckIn = checkedInRecord();
  checkInReadFails = false;
  checkInReadPending = false;
  storedTracks = [];
  tracksReadStatus = 'ok';
  mediaConsentIsAdult = false;
  profileCard = null;
  sparringNextDayDue = false;
  logoutHangs = false;
  logoutAnswer = null;

  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    fetchCalls.push({ url, method: init?.method ?? 'GET', body: parseBody(init) });

    if (url.includes('/api/pilot/shadow/formulas/observations') && painObservationError) {
      throw painObservationError;
    }
    if (url.includes('/api/pilot/shadow/formulas/observations') && painObservationResponse) {
      return painObservationResponse;
    }
    // The sparring symptom check (L58 PR-3): nothing saved, not due, unless a test says otherwise.
    if (url.includes('/api/pilot/athlete/sparring-symptoms')) {
      return jsonResponse({ after_sparring: null, next_day: null, after_sparring_due: sparringAfterDue, next_day_due: sparringNextDayDue, protocol_text: '', recipient_role: 'coach' });
    }
    // "From your coach" on the Dashboard (#1542, FC-06): none unless a test gives some.
    if (url.includes('/api/pilot/athlete/coach-messages')) {
      return jsonResponse({ ok: true, items: storedCoachMessages });
    }
    if (url.includes('/api/pilot/athlete/media-consent')) {
      if (mediaConsentIsAdult === null) return jsonResponse({ error: 'nope' }, false);
      return jsonResponse({ is_adult: mediaConsentIsAdult, consent: null, counts_for_new_publication: false });
    }
    // The adult's own assessment results: the route's one refusal (not an adult), so no tab, unless a test says otherwise.
    if (url.includes('/api/pilot/athlete/assessments')) {
      return { ok: false, status: 403, json: async () => ({ error: 'Forbidden' }) } as unknown as Response;
    }
    if (url.includes('/api/pilot/athlete/tracks')) {
      if (tracksReadStatus === 'offline') throw new Error('tracks offline');
      if (tracksReadStatus === 'refused') return jsonResponse({ error: 'Forbidden: role not allowed' }, false);
      return jsonResponse({ tracks: storedTracks });
    }
    if (url.includes('/api/pilot/athlete/check-in')) {
      if (checkInReadFails) throw new Error('check-in offline');
      if ((init?.method ?? 'GET') === 'POST') {
        storedCheckIn = { ...checkedInRecord(), ...parseBody(init) };
        return jsonResponse({ item: storedCheckIn, already_checked_in: false });
      }
      if (checkInReadPending) {
        // Never answers: the wellness read is still in flight for the whole test.
        return new Promise<Response>(() => {});
      }
      return jsonResponse({
        today: storedCheckIn,
        recent: storedCheckIn ? [storedCheckIn] : [],
      });
    }
    if (url.includes('/api/pilot/rabbit-holes/get')) {
      if (rabbitHolesFail) {
        throw new Error('rabbit holes offline');
      }
      const { anchor_type: anchorType, anchor_key: anchorKey } = parseBody(init);
      return jsonResponse({
        ok: true,
        rabbit_holes: rabbitHolesByAnchor[`${String(anchorType)}:${String(anchorKey)}`] ?? [],
      });
    }
    if (url.includes('/api/pilot/announcements/get')) {
      if (announcementsFail) {
        throw new Error('announcements offline');
      }
      const { kind } = parseBody(init);
      return jsonResponse({ ok: true, announcements: liveAnnouncements.filter((item) => item.kind === kind) });
    }
    if (/\/api\/pilot\/scheduler(\?|$)/.test(url)) {
      if ((init?.method ?? 'GET') === 'POST') return jsonResponse({ ok: true, recorded: true });
      if (schedulerRead === 'hangs') return new Promise<Response>(() => {});
      if (schedulerRead === 'fails') return jsonResponse({ ok: false }, false);
      return jsonResponse({
        ok: true,
        classes: [{
          class_id: 'cls_far', title: 'Saturday Footwork', start_at: '2099-01-03T15:00:00.000Z',
          end_at: '2099-01-03T16:00:00.000Z', location: 'Main ring', capacity: 10, status: 'open', registered_count: 2,
        }, ...(schedulerToday?.classes ?? [])],
        registrations: schedulerRegistrations,
        ...(schedulerToday ? { attendance: schedulerToday.attendance } : {}),
      });
    }
    if (url.includes('/api/pilot/auth/logout') && logoutHangs) return new Promise<Response>(() => {});
    if (url.includes('/api/pilot/auth/logout') && logoutAnswer !== null) {
      if (logoutAnswer === 'throw') throw new TypeError('Failed to fetch');
      return { ok: false, status: logoutAnswer, json: async () => ({}) } as unknown as Response;
    }
    if (url.includes('/api/pilot/profile/me')) {
      return jsonResponse({ card: profileCard });
    }
    if (url.includes('/api/pilot/auth/session')) {
      return jsonResponse(authenticated ? { authenticated: true, organization_id: 'gym_test', account_id: 'acct_test', athlete_id: 'ath_test' } : { authenticated: false });
    }
    if (createDropped && sessionListFailsAfterDrop && url.includes('/api/pilot/sessions/list')) {
      throw new TypeError('Failed to fetch');
    }
    // The athlete's own coach reviews (COACHREVIEWS-1): none unless a case says otherwise.
    if (url.includes('/api/pilot/coach-reviews/list')) {
      return { ok: true, status: 200, json: async () => ({ items: [] }) } as unknown as Response;
    }
    if (url.includes('/api/pilot/sessions/get') && sessionGetAnswer) {
      const answer = sessionGetAnswer;
      return { ok: answer.status < 400, status: answer.status, json: async () => answer.body } as unknown as Response;
    }
    if (url.includes('/api/pilot/sessions/list')) {
      if (sessionListFails) {
        throw new Error('sessions offline');
      }
      if (sessionListHangs) {
        return new Promise<Response>(() => {});
      }
      return jsonResponse({ items: storedSessions });
    }
    if (url.includes('/api/pilot/sessions/update')) {
      if (sessionUpdateDrops) throw new TypeError('Failed to fetch');
      const body = parseBody(init);
      // Applied the way pilot.sessions applies it: the write that ARRIVES last
      // wins, with no ordering check, and numeric rpe comes back as a string.
      const apply = () => {
        if (!persistSessionUpdates) return;
        storedSessions = storedSessions.map((row) => (row.session_id === body.session_id
          ? { ...row, ...body, rpe: body.rpe === null ? null : String(body.rpe) }
          : row));
      };
      if (!sessionUpdateFails && holdDraftSaves && body.completed_flag === false) {
        // A note write held on the wire until the test lets it arrive. Keyed on
        // completed_flag so a check-out is never held: the cases below need it
        // to reach the server while a note write is still in flight.
        return new Promise<Response>((resolve) => {
          heldDraftSaves.push(() => {
            if (heldDraftSavesRefused) {
              resolve(jsonResponse({ error: 'Refused' }, false));
              return;
            }
            apply();
            resolve(jsonResponse({ ok: true }));
          });
        });
      }
      if (!sessionUpdateFails) apply();
      return jsonResponse(sessionUpdateFails ? { error: 'Internal server error' } : { ok: true }, !sessionUpdateFails);
    }
    if (url.endsWith('/api/pilot/sessions') && init?.method === 'POST' && sessionCreateDrops) {
      createDropped = true;
      if (sessionCreateLandsThenDrops) {
        const body = parseBody(init);
        storedSessions = [...storedSessions, openSessionRow({ session_id: body.session_id, created_at: body.created_at, updated_at: body.created_at, rpe: null })];
      }
      throw new TypeError('Failed to fetch');
    }
    if (url.endsWith('/api/pilot/sessions') && init?.method === 'POST' && sessionCreateFails) {
      return jsonResponse({ error: 'Internal server error' }, false);
    }
    if (url.endsWith('/api/pilot/sessions') && init?.method === 'POST' && sessionCreateConflicts) {
      const body = parseBody(init);
      if (!storedSessions.some((row) => row.session_id === body.session_id)) {
        storedSessions = [...storedSessions, openSessionRow({ session_id: body.session_id, created_at: body.created_at, updated_at: body.created_at, rpe: null })];
      }
      return {
        ok: false,
        status: 409,
        json: async () => ({ error: 'A session with that id already exists. Reload before creating it again.' }),
      } as unknown as Response;
    }
    if (url.includes('/api/pilot/goals/list')) {
      // The route's own paging (ATHWORK-1): smart_only leaves own-words out in
      // the read, then limit and offset page what is left.
      const params = new URL(url, 'http://localhost').searchParams;
      let rows = storedGoals as Array<Record<string, unknown>>;
      if (params.get('smart_only') === '1') rows = rows.filter((row) => row.goal_kind !== 'own_words');
      const limit = Number(params.get('limit') ?? 200);
      const offset = Number(params.get('offset') ?? 0);
      return jsonResponse({ items: rows.slice(offset, offset + limit) });
    }
    if (url.includes('/api/pilot/goals/active-count')) {
      // Counted over every row, as the route's SQL does: no page (CORNERQ-1b).
      const rows = storedGoals as Array<Record<string, unknown>>;
      const own = rows.filter((row) => row.goal_kind === 'own_words');
      const active = (row: Record<string, unknown>) => String(row.status).toLowerCase() === 'active';
      return jsonResponse({
        smart_active: rows.filter((row) => row.goal_kind !== 'own_words' && active(row)).length,
        own_words_active: own.filter(active).length,
        own_words_total: own.length,
      });
    }
    // Must be matched before the bare /api/pilot/goals branch below, which is
    // held open on purpose for the double-click test.
    if (url.includes('/api/pilot/goals/update')) {
      if (goalUpdateGate) await goalUpdateGate;
      return jsonResponse(goalUpdateFails ? { error: 'Internal server error' } : { ok: true }, !goalUpdateFails);
    }
    // Still answered, so a component that went back to reading or writing a
    // generated plan would get a plan-shaped reply -- and the cases below that
    // assert no call reaches this route would catch it doing so.
    if (url.includes('/api/pilot/floor-plans')) {
      return jsonResponse({ items: [] });
    }
    if (url.includes('/api/pilot/progression/assignments')) {
      if (assignmentsFail) {
        throw new Error('assignments offline');
      }
      if (assignmentsPending) {
        // Never answers: the read is still in flight for the whole test.
        return new Promise<Response>(() => {});
      }
      return jsonResponse({
        items: storedAssignments,
        ...(storedWorkouts === undefined ? {} : { workouts: storedWorkouts }),
        ...(storedClosedCards === undefined ? {} : { closed_cards: storedClosedCards }),
      });
    }
    if (url.includes('/api/pilot/progression/drill-instruction')) {
      const assignmentId = decodeURIComponent(url.split('assignment_id=')[1] ?? '');
      return instructionAnswer ? instructionAnswer(assignmentId) : jsonResponse({ assignment_id: assignmentId, assigned_by: 'Coach', state: 'unavailable' });
    }
    // W-D2: the Learn surface reads the reference library, not the operational
    // drill list. Matched BEFORE any bare /api/pilot/drills branch would be,
    // and answering under `drills` -- the key that route uses -- so a client
    // reading `items` here renders empty instead of passing.
    // W-D4A: an opened drill reads the athlete DETAIL, answered under `drill`.
    // Matched first, on the query string, so a client that asked the list for a
    // detail would get no drill and fail rather than pass.
    if (url.includes('/api/pilot/drill-library?drill_id=')) {
      const drillId = decodeURIComponent(url.split('drill_id=')[1] ?? '');
      if (detailReadFails) return { ok: false, status: 500, json: async () => ({ error: 'Internal server error' }) } as unknown as Response;
      const detail = storedReferenceDrillDetails[drillId];
      return detail
        ? jsonResponse({ drill: detail })
        : ({ ok: false, status: 404, json: async () => ({ error: 'DRILL_NOT_FOUND' }) } as unknown as Response);
    }
    if (url.includes('/api/pilot/drill-library')) {
      return jsonResponse({ drills: storedReferenceDrills });
    }
    if (url.includes('/api/pilot/shadow/observation-projection')) {
      return jsonResponse({ items: storedShadowObservations });
    }
    // BASE-05: the athlete's own attempt log reads the canonical ledger.
    if (url.includes('/api/pilot/training-attempts')) {
      return jsonResponse({ items: [] });
    }
    if (url.includes('/api/pilot/athlete/chat')) {
      return jsonResponse({ state: 'ok', conversationId: 'conv_1' });
    }
    if (url.includes('/api/pilot/goals')) {
      // Held open so a second click lands while the first request is in flight.
      return new Promise((resolve) => {
        resolveGoalPost = () => resolve(jsonResponse({ ok: true, goal_id: 'goal-from-server' }));
      });
    }
    return jsonResponse({});
  }) as unknown as typeof fetch;
});

/* The workspace opens on How I feel today (lane AS-8, Overwatch Q1 A on
   #2020). Most tests in this file exercise the Dashboard, so this helper opens
   it the way an athlete does: the Dashboard surface in the Today row. The
   opening screen itself is pinned with no navigation, by renderAsOpened() in
   "the workspace opens on How I feel today" below. */
async function renderAsOpened() {
  render(<AthleteWorkspace />);
  await act(async () => {
    await Promise.resolve();
  });
}

async function renderWorkspace() {
  await renderAsOpened();
  fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
  await act(async () => {
    await Promise.resolve();
  });
}

/**
 * Which of the six groups owns each surface, mirroring TAB_GROUPS in
 * AthleteWorkspace.tsx. Kept as a literal rather than imported so that moving
 * a surface between groups has to be a deliberate edit in both places -- a
 * test that silently follows the component wherever it goes cannot catch a
 * surface being filed somewhere an athlete would not look for it.
 */
const GROUP_FOR_SURFACE: Record<string, string> = {
  Dashboard: 'Today',
  Floor: 'Today',
  Goals: 'Progress',
  Attempts: 'Progress',
  Tracks: 'Progress',
  Drills: 'Learn',
  'Rabbit Holes': 'Learn',
  Schedule: 'Schedule',
  'SHADOW Intel': 'SHADOW',
  'Ask SHADOW': 'SHADOW',
};

/**
 * Reach a surface through the two-level nav: press its group, then the surface.
 * A group holding one surface draws no second row -- pressing the group has
 * already opened the only thing in it -- so there is nothing further to press.
 */
function openTab(label: string) {
  const group = GROUP_FOR_SURFACE[label];
  if (!group) {
    fireEvent.click(screen.getByRole('button', { name: label }));
    return;
  }

  fireEvent.click(screen.getByRole('button', { name: group }));

  const surface = group === label ? null : screen.queryByRole('button', { name: label });
  if (surface) {
    fireEvent.click(surface);
  }
}

/** A-FIN-01: the one pre-session input the Session Log offers -- optional, and empty until the athlete writes. */
const PRE_CHECK_IN_NOTE = 'Anything your coach should know before you start?';
/** A-FIN-01: what check-in stores when the athlete wrote nothing, solely because pilot.sessions requires a note. */
const NO_NOTE_PLACEHOLDER = 'No athlete note provided at check-in.';
/** The removed defaulted slider's label. Only ever asserted ABSENT, so a control that returns under it fails. */
const REMOVED_SLIDER_LABEL = 'How ready do you feel today? (1-10)';

/* End training is collapsed wherever "Training started" is said (lane U3 B4,
   Overwatch Q1 B on #2006): the first End training opens the check-out
   questions in place, and theirs ends the session. A test that answers them,
   or ends, opens them first. Resolves once the questions are on screen. */
async function openEndTraining(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'End training' }));
  await screen.findByRole('group', { name: 'How hard was the session you just finished?' });
}

/* A refused End training is said twice: under the button, as an alert (lane
   U3 B4, Overwatch Q2 A), and in the message box at the foot of the page. */
async function expectEndRefusedSaid(): Promise<void> {
  const lines = await screen.findAllByText(/still going/i);
  expect(lines).toHaveLength(2);
  expect(lines.filter((line) => line.getAttribute('role') === 'alert')).toHaveLength(1);
}

/**
 * Check in from the Session Log, writing `note` into the pre-check-in box
 * first when one is given, and return the session body check-in POSTed.
 * Leaves the box untouched when `note` is undefined -- the athlete who writes
 * nothing, which is the case the placeholder exists for.
 */
async function startTrainingFromCorner(note?: string): Promise<Record<string, unknown>> {
  const box = await screen.findByLabelText(PRE_CHECK_IN_NOTE);
  if (note !== undefined) {
    fireEvent.change(box, { target: { value: note } });
  }
  const before = postedTo('/api/pilot/sessions').length;
  fireEvent.click(corner().getByRole('button', { name: 'Start training' }));
  await waitFor(() => expect(postedTo('/api/pilot/sessions')).toHaveLength(before + 1));
  return postedTo('/api/pilot/sessions')[before].body;
}

describe('one session check-in per press (#1529)', () => {
  test('two presses of Check In in the same tick open one session', async () => {
    await renderWorkspace();
    const button = await startTrainingButton();

    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    await waitFor(() => expect(openSurface()).toBe('Floor'));
    expect(postedTo('/api/pilot/sessions')).toHaveLength(1);
  });
});

/* AS8-1 (lane AS-8, plan #2020; Overwatch Q1 A, Q2 A, Q4 A): the screen the
   workspace opens on, and the order of the blocks above the tab content. */
describe('the opening screen (lane AS-8)', () => {
  const PANEL_HEADING = /^(How I feel today|Saved for today)$/;
  const precedes = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  test('the workspace opens on How I feel today, with I\'m here and My Corner on it (ATH-01)', async () => {
    await renderAsOpened();
    expect(screen.getByRole('button', { name: 'Today' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'How I feel today' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'Dashboard' }).getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('region', { name: "Today's class" })).toBeTruthy();
    const myCorner = within(screen.getByRole('region', { name: 'My Corner' }));
    expect(myCorner.getByRole('button', { name: 'Report pain or soreness' })).toBeTruthy();
    expect(await myCorner.findByRole('button', { name: 'Start training' })).toBeTruthy();
  });

  /* ARRIVAL-1 PR b (owner, 2026-12-15, "Yes, as mocked"): How I feel today
     reads in the order an athlete comes through the door. Report pain first,
     so it stays on a phone's opening screen (Overwatch Q-PHONE A on #2036,
     kept); then I'm here, How I feel today and Start training in My Corner;
     then the group nav (ATH-02: above the fight card, notices and chalkboard);
     then "Gym today", folded. On Today the steps come before the nav:
     Overwatch Q2 A on #2020 put I'm here after it, and yields there to the
     owner's order. */
  test('on How I feel today: Report pain, I\'m here, How I feel today, Start training, then the group nav, then Gym today', async () => {
    const { container } = render(<AthleteWorkspace />);
    await act(async () => {
      await Promise.resolve();
    });
    const heading = screen.getByRole('heading', { level: 1 });
    const myCorner = screen.getByRole('region', { name: 'My Corner' });
    const reportPain = within(myCorner).getByRole('button', { name: 'Report pain or soreness' });
    const imHere = within(myCorner).getByRole('region', { name: "Today's class" });
    // The panel's heading: "Saved for today" once today's is in (this file's read has one).
    const howIFeel = await within(myCorner).findByRole('heading', { name: PANEL_HEADING });
    const startTraining = await within(myCorner).findByRole('button', { name: 'Start training' });
    const nav = screen.getByRole('button', { name: 'Today' });
    const gymToday = screen.getByRole('button', { name: 'Gym today' });
    const chalkboard = container.querySelector('.chalkboard') as Element;
    expect(chalkboard).not.toBeNull();
    const order: Element[] = [heading, reportPain, imHere, howIFeel, startTraining, nav, gymToday, chalkboard];
    order.slice(1).forEach((element, index) => expect(precedes(order[index], element)).toBe(true));
    expect(precedes(myCorner, nav)).toBe(true);
    // Drawn once: in My Corner, not again as the tab's content.
    expect(screen.getAllByRole('heading', { name: PANEL_HEADING })).toHaveLength(1);
    expect(screen.getAllByRole('region', { name: "Today's class" })).toHaveLength(1);
  });

  test('"Gym today" is closed at first and holds who is on the floor, the Gym Notices and the chalkboard', async () => {
    liveAnnouncements = [announcement({ kind: 'notice', message: 'Ring two is closed tonight.' })];
    const { container } = render(<AthleteWorkspace />);
    await act(async () => {
      await Promise.resolve();
    });
    const gymToday = screen.getByRole('button', { name: 'Gym today' });
    expect(gymToday.getAttribute('aria-expanded')).toBe('false');
    const folded = document.getElementById(gymToday.getAttribute('aria-controls') as string) as HTMLElement;
    expect(folded.hidden).toBe(true);
    const notices = await screen.findByText('Gym Notices');
    for (const inside of [
      container.querySelector('.chalkboard'),
      screen.queryByRole('region', { name: 'On the floor', hidden: true }),
      notices,
    ]) {
      expect(inside).not.toBeNull();
      expect(folded.contains(inside)).toBe(true);
    }
    // Nothing of it is above the fold-out: the floor line is not beside I'm here on this tab.
    expect(precedes(gymToday, folded)).toBe(true);

    fireEvent.click(gymToday);
    expect(gymToday.getAttribute('aria-expanded')).toBe('true');
    expect(folded.hidden).toBe(false);
    fireEvent.click(gymToday);
    expect(folded.hidden).toBe(true);
  });

  /* ARRIVAL-1 PR c: the arrival steps strip, under Report pain and the hold,
     before I'm here, on How I feel today only. Each "✓ Done" comes from a
     record in hand; a read still out or failed marks nothing. */
  // In both drawings of My Corner (issue #3131): the marks follow the same records.
  describe.each(['old', 'try'])('the arrival steps (ARRIVAL-1 PR c), ?look=%s', (look) => {
    const strip = () => screen.getByRole('list', { name: 'Arrival steps' });
    const marks = () => within(strip()).getAllByRole('listitem').map((step, at) => {
      if (look === 'old') return step.textContent;
      return ["I'm here", 'How I feel', 'Training', 'Done'][at] + (step.getAttribute('data-mark') === 'done' ? '✓ Done' : '');
    }).slice(0, 3);
    // Today's check-in is from today's gym day (the shared default is a fixed date).
    beforeEach(() => {
      window.localStorage.setItem(LOOK_KEY, look);
      storedCheckIn = { ...checkedInRecord(), checked_in_on: gymDayIso() };
    });
    afterEach(() => window.localStorage.removeItem(LOOK_KEY));
    const todaysClass = (status: string, mark: string | null) => {
      const start = new Date(Date.now() + 60_000).toISOString();
      const end = new Date(Date.now() + 3_660_000).toISOString();
      schedulerRegistrations = [{ registration_id: 'reg_today', class_id: 'cls_today', athlete_id: 'ath_test', status: 'registered' }];
      schedulerToday = {
        classes: [{
          class_id: 'cls_today', title: 'Youth Boxing', start_at: start, end_at: end,
          location: 'Main ring', capacity: 10, status, registered_count: 3,
        }],
        attendance: mark ? [{ class_id: 'cls_today', athlete_id: 'ath_test', status: mark }] : [],
      };
    };

    test("drawn in My Corner after Report pain and the hold, before I'm here; on the Dashboard only in the new look", async () => {
      await renderAsOpened();
      const myCorner = screen.getByRole('region', { name: 'My Corner' });
      const reportPain = within(myCorner).getByRole('button', { name: 'Report pain or soreness' });
      const imHere = within(myCorner).getByRole('region', { name: "Today's class" });
      expect(myCorner.contains(strip())).toBe(true);
      expect(precedes(reportPain, strip())).toBe(true);
      expect(precedes(strip(), imHere)).toBe(true);
      expect(screen.getAllByRole('list', { name: 'Arrival steps' })).toHaveLength(1);

      fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
      expect(screen.queryAllByRole('list', { name: 'Arrival steps' })).toHaveLength(look === 'old' ? 0 : 1);
    });

    test('each step is marked Done from its own record: present at a class, today\'s check-in, training started', async () => {
      todaysClass('open', 'present');
      storedSessions = [openSessionRow()];
      await renderAsOpened();
      await waitFor(() => expect(marks()).toEqual(["I'm here✓ Done", 'How I feel✓ Done', 'Training✓ Done']));
    });

    test('past gym midnight, yesterday\'s marks clear: the class read and the check-in are from the day before', async () => {
      jest.useFakeTimers({ now: new Date('2026-09-26T03:50:00Z'), advanceTimers: true });
      try {
        storedCheckIn = { ...checkedInRecord(), checked_in_on: gymDayIso() };
        todaysClass('open', 'present');
        await renderAsOpened();
        await waitFor(() => expect(marks()).toEqual(["I'm here✓ Done", 'How I feel✓ Done', 'Training']));

        // Gym midnight passes with the page left open; nothing is read again.
        act(() => {
          jest.setSystemTime(new Date('2026-09-26T04:30:00Z'));
          jest.advanceTimersByTime(15_000);
        });
        await waitFor(() => expect(marks()).toEqual(["I'm here", 'How I feel', 'Training']));
      } finally {
        jest.useRealTimers();
      }
    });

    test.each([
      ['still loading', 'hangs', "Looking for today's class…"],
      ['failed', 'fails', "Today's class could not be read."],
    ] as const)('a class read %s marks nothing for I\'m here', async (_name, how, cardSays) => {
      todaysClass('open', 'present');
      schedulerRead = how;
      await renderAsOpened();
      await screen.findByText(cardSays, { exact: false });
      await waitFor(() => expect(marks()[1]).toBe('How I feel✓ Done'));
      expect(marks()[0]).toBe("I'm here");
    });

    test('nothing done yet: no class marked, no check-in, no session', async () => {
      todaysClass('open', null);
      storedCheckIn = null;
      await renderAsOpened();
      await screen.findByRole('button', { name: "I'm here" });
      await within(screen.getByRole('region', { name: 'My Corner' })).findByRole('button', { name: 'Start training' });
      expect(marks()).toEqual(["I'm here", 'How I feel', 'Training']);
    });

    test('training ended today counts as started: Done', async () => {
      const checkedOut = new Date();
      storedSessions = [openSessionRow({ completed_flag: true, checked_out_at: checkedOut.toISOString(), updated_at: checkedOut.toISOString() })];
      await renderAsOpened();
      await waitFor(() => expect(marks()[2]).toBe('Training✓ Done'));
    });

    test('marked absent or excused is not "I\'m here"; a cancelled class never counts', async () => {
      for (const [status, mark, cardSays] of [
        ['open', 'absent', 'Your coach marked you absent for this class.'],
        ['open', 'excused', 'Your coach marked you excused for this class.'],
        ['cancelled', 'present', 'This class is cancelled.'],
      ] as const) {
        todaysClass(status, mark);
        const { unmount } = render(<AthleteWorkspace />);
        // The read has landed: the card says what it found.
        expect(await screen.findByText(cardSays)).toBeTruthy();
        expect(marks()[0]).toBe("I'm here");
        unmount();
      }
    });

    test('a session the app closed still counts as started: Done, as the corner says "Training started ..., closed by the app"', async () => {
      const closed = new Date();
      storedSessions = [openSessionRow({ completed_flag: true, close_method: 'auto_inactivity', checked_out_at: closed.toISOString(), updated_at: closed.toISOString() })];
      await renderAsOpened();
      await waitFor(() => expect(marks()[2]).toBe('Training✓ Done'));
    });

    test('a check-in or session read still out marks nothing, and never says "not done"', async () => {
      checkInReadPending = true;
      sessionListHangs = true;
      await renderAsOpened();
      expect(marks()).toEqual(["I'm here", 'How I feel', 'Training']);
      expect(strip().textContent).not.toMatch(/not (yet|done)/i);
    });

    test('a failed check-in read or a failed session read marks nothing', async () => {
      checkInReadFails = true;
      sessionListFails = true;
      await renderAsOpened();
      await waitFor(() => expect(within(screen.getByRole('region', { name: 'My Corner' })).getByText(/Could not tell whether your training has started/)).toBeTruthy());
      expect(marks()).toEqual(["I'm here", 'How I feel', 'Training']);
    });

    test('marking I\'m here ticks the step once the re-read brings the mark', async () => {
      todaysClass('open', null);
      await renderAsOpened();
      const button = await screen.findByRole('button', { name: "I'm here" });
      expect(marks()[0]).toBe("I'm here");
      schedulerToday!.attendance = [{ class_id: 'cls_today', athlete_id: 'ath_test', status: 'present' }];
      await act(async () => {
        fireEvent.click(button);
      });
      await waitFor(() => expect(marks()[0]).toBe("I'm here✓ Done"));
    });

    test('the floor line is read again after I\'m here (UI walk U-08)', async () => {
      todaysClass('open', null);
      let counted = false;
      const base = global.fetch;
      global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => (
        String(input).includes('/api/pilot/on-the-floor')
          ? jsonResponse({ ok: true, on_the_floor: counted })
          : base(input, init)
      )) as unknown as typeof fetch;
      await renderAsOpened();
      expect(await screen.findByText("You're not counted on the floor right now.")).toBeTruthy();

      counted = true;
      schedulerToday!.attendance = [{ class_id: 'cls_today', athlete_id: 'ath_test', status: 'present' }];
      await act(async () => {
        fireEvent.click(await screen.findByRole('button', { name: "I'm here" }));
      });
      expect(await screen.findByText("You're on the floor now.")).toBeTruthy();
    });

    test('a training session started today adds the Start training line under "not counted"', async () => {
      storedSessions = [openSessionRow({ created_at: new Date().toISOString() })];
      const base = global.fetch;
      global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => (
        String(input).includes('/api/pilot/on-the-floor')
          ? jsonResponse({ ok: true, on_the_floor: false })
          : base(input, init)
      )) as unknown as typeof fetch;
      await renderAsOpened();
      expect(await screen.findByText("Start training does not count you here.")).toBeTruthy();
    });
  });

  test.each([['Dashboard'], ['Floor']])(
    'on %s: I\'m here before the group nav, the floor line beside it, and nothing folded',
    async (tab) => {
      const { container } = render(<AthleteWorkspace />);
      await act(async () => {
        await Promise.resolve();
      });
      fireEvent.click(screen.getByRole('button', { name: tab }));
      const heading = screen.getByRole('heading', { level: 1 });
      const nav = screen.getByRole('button', { name: 'Today' });
      const imHere = screen.getByRole('region', { name: "Today's class" });
      const onTheFloor = screen.getByRole('region', { name: 'On the floor' });
      const chalkboard = container.querySelector('.chalkboard') as Element;
      const myCorner = screen.queryByRole('region', { name: 'My Corner' });
      if (tab === 'Dashboard') {
        expect(myCorner).not.toBeNull();
        // Above My Corner in the old look, its own first words in the new one: before Report pain in both.
        expect(precedes(heading, within(myCorner as HTMLElement).getByRole('button', { name: 'Report pain or soreness' }))).toBe(true);
        expect(precedes(within(myCorner as HTMLElement).getByRole('button', { name: 'Report pain or soreness' }), imHere)).toBe(true);
        expect((myCorner as Element).contains(imHere)).toBe(false);
      } else {
        expect(myCorner).toBeNull();
      }
      expect(precedes(heading, imHere)).toBe(true);
      expect(precedes(imHere, onTheFloor)).toBe(true);
      expect(precedes(onTheFloor, nav)).toBe(true);
      expect(precedes(nav, chalkboard)).toBe(true);
      expect(screen.queryByRole('button', { name: 'Gym today' })).toBeNull();
      expect(chalkboard.closest('[hidden]')).toBeNull();
      expect(screen.queryByRole('heading', { name: PANEL_HEADING })).toBeNull();
    },
  );

  test('on a tab without My Corner the nav still comes before the chalkboard', async () => {
    const { container } = render(<AthleteWorkspace />);
    await act(async () => {
      await Promise.resolve();
    });
    openTab('Goals');
    expect(screen.queryByRole('region', { name: 'My Corner' })).toBeNull();
    expect(precedes(screen.getByRole('button', { name: 'Progress' }), container.querySelector('.chalkboard') as Element)).toBe(true);
  });

  test('the group that holds Goals, Attempts and Tracks reads "Progress" (Q14 A)', async () => {
    await renderAsOpened();
    expect(screen.getByRole('button', { name: 'Progress' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Development' })).toBeNull();
  });

  /* ATH-23: the jump to the pain report honours reduced motion. jsdom has no
     matchMedia or scrollIntoView, so both are stood in for here. */
  test.each([[true, 'auto'], [false, 'smooth']])(
    'with prefers-reduced-motion %s, Report pain scrolls with behavior %s and focuses the picker',
    async (reduce, behavior) => {
      const proto = Element.prototype as unknown as { scrollIntoView?: (arg?: unknown) => void };
      const original = proto.scrollIntoView;
      const originalMatch = window.matchMedia;
      const scrolls: unknown[] = [];
      proto.scrollIntoView = function scrollIntoView(arg?: unknown) { scrolls.push(arg); };
      window.matchMedia = ((query: string) => ({ matches: reduce && query.includes('reduce'), media: query })) as unknown as typeof window.matchMedia;
      try {
        await renderWorkspace();
        fireEvent.click(within(screen.getByRole('region', { name: 'My Corner' })).getByRole('button', { name: 'Report pain or soreness' }));
        expect(scrolls).toEqual([{ behavior, block: 'center' }]);
        expect(document.activeElement?.id).toBe('pain-location-select');
      } finally {
        if (original) proto.scrollIntoView = original;
        else delete proto.scrollIntoView;
        window.matchMedia = originalMatch;
      }
    },
  );
});

// FC-06: the Dashboard carries what the coach wrote to the athlete. Fails if
// AthleteWorkspace stops rendering <FromYourCoach />.
test('the Dashboard shows "From your coach" with a message the coach sent', async () => {
  storedCoachMessages = [
    { note_id: 'am-1', note_text: 'Great work on the jab.', created_at: '2026-10-13T22:00:00.000Z', from_name: 'Coach Pat Smith' },
  ];
  await renderWorkspace();
  openTab('Dashboard');

  const section = await screen.findByRole('region', { name: 'From your coach' });
  expect(await within(section).findByText('Great work on the jab.')).toBeTruthy();
});

/* Lane AS-8, ATH-05 (Overwatch Q10 A on #2020). My Corner's "Ask SHADOW"
   opened SHADOW Intel; it opens the tab of the same name. That tab's alert was
   titled "Not Built Yet" over a form that works: the title is gone, and the
   SafeSport sentence stays word for word. */
describe("My Corner's Ask SHADOW opens Ask SHADOW", () => {
  test('the corner button lands on the Ask SHADOW tab, which no longer says "Not Built Yet"', async () => {
    await renderWorkspace();

    fireEvent.click(corner().getByRole('button', { name: 'Ask SHADOW' }));

    // The open tab (the form's own submit button shares the name).
    expect(screen.getAllByRole('button', { name: 'Ask SHADOW' }).filter((button) => button.getAttribute('aria-current') === 'page')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'SHADOW Intel', current: 'page' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Ask SHADOW' })).toBeTruthy();
    expect(screen.queryByText('Not Built Yet')).toBeNull();
    expect(document.body.textContent).toContain(`SafeSport: ${ASK_SHADOW_SAFESPORT_LINE}`);
  });
});

describe('athlete workspace honesty', () => {
  test('the summary row claims no message count while no feed measures one', async () => {
    // "Messages 0" was a hardcoded zero: the athlete's question box is
    // write-only Ask-SHADOW, so no unread count exists to render, and a tile
    // saying 0 told a child nobody had written to them as if that had been
    // measured. The assertion targets stat tiles specifically.
    await renderWorkspace();

    expect(screen.getByText('Open Coach Work')).toBeTruthy();
    // Both label styles the summary row uses (stat tiles wear stat-label,
    // KPI tiles wear t-label), so a tile reintroduced in either dress fails;
    // the nav group's <button> matches neither.
    const messageTiles = screen
      .queryAllByText('Messages')
      .filter((element) => element.classList.contains('stat-label') || element.classList.contains('t-label'));
    expect(messageTiles).toHaveLength(0);
  });

  test('the Next Session tile does not name a class the backend never returned', async () => {
    await renderWorkspace();

    expect(screen.queryByText(/Youth Class 4:00 PM/)).toBeNull();
    // The scheduler answered with a class the athlete has not booked, and no
    // bookings: the tile says so, and does not name the unbooked class (UXB-17).
    const tile = (await screen.findByText('Next Session')).parentElement as HTMLElement;
    await waitFor(() => expect(tile.textContent).toBe('Next SessionNothing booked.'));
    expect(screen.queryByText('Nothing posted yet.')).toBeNull();
  });

  test('the Next Session tile names the athlete\'s own booked class, from the scheduler read (UXB-17)', async () => {
    schedulerRegistrations = [{ registration_id: 'reg_1', class_id: 'cls_far', status: 'registered' }];
    await renderWorkspace();

    const tile = (await screen.findByText('Next Session')).parentElement as HTMLElement;
    await waitFor(() => expect(tile.textContent).toContain('Saturday Footwork'));
    expect(tile.textContent).not.toContain('Nothing booked.');
  });

  test('the Schedule tab offers the real scheduler instead of unbookable class rows', async () => {
    await renderWorkspace();
    openTab('Schedule');

    expect(screen.queryByRole('button', { name: 'Book' })).toBeNull();
    expect(screen.queryByText(/Mon-Thu 4:00 PM Youth Class/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Open Schedule' })).toBeTruthy();
  });

  // BASE-05 Slice 1: the athlete's own record, filed under Progress beside
  // Goals. Reached through the two-level nav like every other surface, and it
  // reads the canonical training-attempts ledger for the session's athlete.
  test('the Attempts surface sits under Progress and reads the athlete\'s own ledger', async () => {
    await renderWorkspace();
    openTab('Attempts');

    await screen.findByText(/No attempts recorded yet/);
    expect(screen.getByRole('button', { name: 'Record attempt' })).toBeTruthy();
    const asked = fetchCalls.find((call) => call.url.includes('/api/pilot/training-attempts'));
    expect(asked?.url).toContain('athlete_id=ath_test');
  });

  test("the Schedule tab reads the unified scheduler when it is opened (WO-N5-01); Today reads it ONCE for Next Session and I'm here (F-127)", async () => {
    await renderWorkspace();
    const schedulerReads = () => fetchCalls.filter((call) => /\/api\/pilot\/scheduler(\?|$)/.test(call.url));
    // One on Today, shared by the Next Session tile (UXB-17) and the I'm here
    // card (lane U2, Jason 2026-10-17); no more until the tab opens.
    await waitFor(() => expect(schedulerReads()).toHaveLength(1));
    await act(async () => {});
    expect(schedulerReads()).toHaveLength(1);

    openTab('Schedule');

    await waitFor(() => expect(schedulerReads()).toHaveLength(2));
    // The lists render inside the workspace, from that read.
    expect(await screen.findByText('Saturday Footwork')).toBeTruthy();
    expect(screen.getByText('8 spots left')).toBeTruthy();
    // Booking stays in the unified scheduler: the tab sends no POST.
    expect(schedulerReads().every((call) => call.method === 'GET')).toBe(true);
    // Both reads ask from today's gym day on (SCHEDWIN-1).
    expect(schedulerReads().every((call) => call.url.endsWith(`/api/pilot/scheduler?from=${gymDayIso()}`))).toBe(true);

    // Back on Today the shared read is taken afresh, once.
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(schedulerReads()).toHaveLength(3));
    await act(async () => {});
    expect(schedulerReads()).toHaveLength(3);
  });

  test("an I'm here press re-reads the one Today read that the card and Next Session share (F-127)", async () => {
    const start = new Date(Date.now() + 60_000).toISOString();
    const end = new Date(Date.now() + 3_660_000).toISOString();
    schedulerRegistrations = [{ registration_id: 'reg_today', class_id: 'cls_today', athlete_id: 'ath_test', status: 'registered' }];
    schedulerToday = {
      classes: [{
        class_id: 'cls_today', title: 'Youth Boxing', start_at: start, end_at: end,
        location: 'Main ring', capacity: 10, status: 'open', registered_count: 3,
      }],
      attendance: [],
    };
    await renderWorkspace();
    const reads = () => fetchCalls.filter((call) => /\/api\/pilot\/scheduler(\?|$)/.test(call.url) && call.method === 'GET');
    const button = await screen.findByRole('button', { name: "I'm here" });
    await waitFor(() => expect(reads()).toHaveLength(1));

    schedulerToday.attendance = [{ class_id: 'cls_today', athlete_id: 'ath_test', status: 'present' }];
    await act(async () => {
      fireEvent.click(button);
    });

    await waitFor(() => expect(reads()).toHaveLength(2));
    expect(await screen.findByText('You are marked here. Your coach can see it.')).toBeTruthy();
    const tile = (await screen.findByText('Next Session')).parentElement as HTMLElement;
    expect(tile.textContent).toMatch(/Youth Boxing/);
  });

  test("a press in flight survives a move from How I feel today to the Dashboard: one press, one answer (ARRIVAL-1 PR b)", async () => {
    const start = new Date(Date.now() + 60_000).toISOString();
    const end = new Date(Date.now() + 3_660_000).toISOString();
    schedulerRegistrations = [{ registration_id: 'reg_today', class_id: 'cls_today', athlete_id: 'ath_test', status: 'registered' }];
    schedulerToday = {
      classes: [{
        class_id: 'cls_today', title: 'Youth Boxing', start_at: start, end_at: end,
        location: 'Main ring', capacity: 10, status: 'open', registered_count: 3,
      }],
      attendance: [],
    };
    await renderAsOpened();
    const base = global.fetch;
    let release: () => void = () => {};
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (/\/api\/pilot\/scheduler(\?|$)/.test(String(input)) && init?.method === 'POST') {
        return new Promise<Response>((resolve) => { release = () => resolve(base(input, init)); });
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    const posts = () => fetchCalls.filter((call) => /\/api\/pilot\/scheduler(\?|$)/.test(call.url) && call.method === 'POST');

    const corner = screen.getByRole('region', { name: 'My Corner' });
    fireEvent.click(await within(corner).findByRole('button', { name: "I'm here" }));
    expect(within(corner).getByRole('button', { name: 'Sending…' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    // The same press, still out: no free I'm here to press a second time.
    expect((screen.getByRole('button', { name: 'Sending…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: "I'm here" })).toBeNull();

    schedulerToday.attendance = [{ class_id: 'cls_today', athlete_id: 'ath_test', status: 'present' }];
    await act(async () => {
      release();
    });
    expect(await screen.findByText('You are marked here. Your coach can see it.')).toBeTruthy();
    expect(posts()).toHaveLength(1);
  });

  test('the Schedule tab no longer apologises for itself over the working link', async () => {
    await renderWorkspace();
    openTab('Schedule');

    // The link was always real; the NOT BUILT wrapper around it is what left.
    expect(screen.queryByText(/this tab cannot see the gym's classes/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Open Schedule' })).toBeTruthy();
  });

  test('double-clicking Create Goal posts the goal once', async () => {
    await renderWorkspace();
    openTab('Goals');
    fireEvent.click(screen.getByRole('button', { name: '+ New SMART Goal' }));

    fireEvent.change(screen.getByPlaceholderText('Goal title'), { target: { value: 'Land 100 clean jabs' } });
    fireEvent.change(screen.getByPlaceholderText('Success metric'), { target: { value: '100 reps logged' } });
    // By label, not `input[type="date"]`: the Goals tab now carries two date
    // fields -- this form's required target date, and the optional one on the
    // own-words board above it, where most goals have no date at all. The old
    // selector took whichever came first in the DOM.
    const targetDate = screen.getByLabelText('Goal target date') as HTMLInputElement;
    fireEvent.change(targetDate, { target: { value: '2026-09-01' } });

    const createGoal = screen.getByRole('button', { name: 'Create Goal' });
    fireEvent.click(createGoal);
    fireEvent.click(createGoal);

    await act(async () => {
      resolveGoalPost?.(null);
      await Promise.resolve();
    });

    expect(postedTo('/api/pilot/goals')).toHaveLength(1);
  });

  test('with no backend session, Create Goal says the goal was not saved', async () => {
    authenticated = false;
    await renderWorkspace();
    openTab('Goals');
    fireEvent.click(screen.getByRole('button', { name: '+ New SMART Goal' }));

    fireEvent.change(screen.getByPlaceholderText('Goal title'), { target: { value: 'Land 100 clean jabs' } });
    fireEvent.change(screen.getByPlaceholderText('Success metric'), { target: { value: '100 reps logged' } });
    // By label, not `input[type="date"]`: the Goals tab now carries two date
    // fields -- this form's required target date, and the optional one on the
    // own-words board above it, where most goals have no date at all. The old
    // selector took whichever came first in the DOM.
    const targetDate = screen.getByLabelText('Goal target date') as HTMLInputElement;
    fireEvent.change(targetDate, { target: { value: '2026-09-01' } });

    fireEvent.click(screen.getByRole('button', { name: 'Create Goal' }));

    // Nothing is written anywhere without a session, so the message must not
    // imply the goal survived.
    await waitFor(() => expect(screen.getByText(/That goal did not save/)).toBeTruthy());
    expect(screen.queryByText(/saved locally/i)).toBeNull();
    expect(fetchCalls.some((call) => call.url.endsWith('/api/pilot/goals'))).toBe(false);
  });
});

// Pain reports and session notes are the two things a minor types into this
// workspace that a coach has to receive. Both were being discarded, so these
// cover the payload the server accepts and the message the athlete is left
// with when it does not.
describe('athlete safety reporting', () => {
  /* A-FIN-07 changed what these helpers have to do. This used to be one
     function that opened the modal and pressed Save, because the modal opened
     already holding 'Dull' and 3 -- the defect. Answering is now a separate,
     explicit step, and every test below that files a report says out loud
     which type and which number the athlete chose. */
  async function openPainModal(location = 'Neck') {
    await renderWorkspace();
    fireEvent.change(screen.getByLabelText('Body location'), { target: { value: location } });
    fireEvent.click(screen.getByRole('button', { name: 'Report Pain' }));
  }

  function answerPain({ type = 'Sharp', severity = 4 }: { type?: string; severity?: number } = {}) {
    fireEvent.change(screen.getByLabelText('Pain Type'), { target: { value: type } });
    fireEvent.click(screen.getByRole('button', { name: `Severity ${severity}` }));
  }

  const painObservations = () => postedTo('/api/pilot/shadow/formulas/observations');

  async function openPainReport(answers?: { type?: string; severity?: number }) {
    await openPainModal();
    answerPain(answers);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  }

  /* A-FIN-07. THE PAIN FORM ANSWERS NOTHING ON THE ATHLETE'S BEHALF.
   *
   * It opened holding 'Dull' and 3, and printed "3/10" over a range input
   * already sitting at 3. A child tapping "Report Pain" on a sore shoulder was
   * shown a completed description of their own body before they had said a
   * word, and Save would file exactly that. It is the same defect A-FIN-01
   * took out of the readiness slider, on the one control whose entire purpose
   * is telling an adult something is wrong.
   *
   * These guards are written against the RENDERED modal rather than the state
   * hook, because the defect was visible before it was storable: the wrong
   * thing was on screen whether or not the athlete pressed anything.
   */
  // DR-25 (Jason 2026-11-23, DR-25 A; words approved by Overwatch on #2133): an optional note.
  describe('the pain note', () => {
    const NOTE_LABEL = 'Anything else your coach should know? (optional)';

    test('opens empty, with the help line and a 0 of 500 count', async () => {
      await openPainModal();
      const box = screen.getByLabelText(NOTE_LABEL) as HTMLTextAreaElement;
      expect(box.value).toBe('');
      expect(screen.getByText('Optional. You can leave it empty. It goes to the gym staff with your pain report.')).toBeTruthy();
      expect(screen.getByText('0 of 500')).toBeTruthy();
      fireEvent.change(box, { target: { value: '  clicks when I squat ' } });
      expect(screen.getByText('19 of 500')).toBeTruthy();
    });

    test('counts as the server does: an emoji is one character, spaces at the ends are not counted', async () => {
      await openPainModal();
      fireEvent.change(screen.getByLabelText(NOTE_LABEL), { target: { value: ` ${'\u{1F915}'.repeat(260)} ` } });
      expect(screen.getByText('260 of 500')).toBeTruthy();
      expect(screen.queryByText(/your note is too long/i)).toBeNull();
    });

    test('a note over 500 characters holds Save, with the reason on screen, and sends nothing', async () => {
      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      await openPainModal();
      answerPain({ type: 'Sharp', severity: 4 });
      fireEvent.change(screen.getByLabelText(NOTE_LABEL), { target: { value: 'é'.repeat(501) } });
      expect(screen.getByText('501 of 500')).toBeTruthy();
      expect(screen.getByText('Your note is too long. Shorten it to 500 characters or fewer to save.')).toBeTruthy();
      const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      fireEvent.click(save);
      await Promise.resolve();
      expect(painObservations()).toEqual([]);
    });

    test('a NUL typed or pasted into the note never enters it', async () => {
      await openPainModal();
      fireEvent.change(screen.getByLabelText(NOTE_LABEL), { target: { value: 'sore\u0000knee' } });
      expect((screen.getByLabelText(NOTE_LABEL) as HTMLTextAreaElement).value).toBe('soreknee');
    });

    test('a retry with the same note, padded differently, reuses the report; a changed note is a new report', async () => {
      painObservationResponse = { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
      await openPainModal();
      answerPain({ type: 'Sharp', severity: 4 });
      fireEvent.change(screen.getByLabelText(NOTE_LABEL), { target: { value: 'clicks when I squat' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(painObservations()).toHaveLength(1));
      await screen.findByText(/did not save|was not saved/i);

      fireEvent.change(screen.getByLabelText(NOTE_LABEL), { target: { value: ' clicks when I squat  ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(painObservations()).toHaveLength(2));
      await screen.findByText(/did not save|was not saved/i);

      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      fireEvent.change(screen.getByLabelText(NOTE_LABEL), { target: { value: 'clicks and swells when I squat' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByText(/flagged for a coach to look at/);

      const [first, same, changed] = painObservations();
      expect(same!.body.idempotencyKey).toBe(first!.body.idempotencyKey);
      expect(same!.body).toEqual(first!.body);
      expect(changed!.body.idempotencyKey).not.toBe(first!.body.idempotencyKey);
      expect(changed!.body.note).toBe('clicks and swells when I squat');
    });

    test('a written note is sent trimmed, on its own and not in dimensions', async () => {
      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      await openPainModal();
      answerPain({ type: 'Sharp', severity: 4 });
      fireEvent.change(screen.getByLabelText(NOTE_LABEL), { target: { value: '  clicks when I squat \n' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await screen.findByText(/flagged for a coach to look at/);
      const [observation] = painObservations();
      expect(observation.body.note).toBe('clicks when I squat');
      expect(observation.body.dimensions).not.toHaveProperty('note');
    });

    test('an empty or blank note sends no note at all', async () => {
      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      await openPainModal();
      answerPain({ type: 'Sharp', severity: 4 });
      fireEvent.change(screen.getByLabelText(NOTE_LABEL), { target: { value: '   ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await screen.findByText(/flagged for a coach to look at/);
      const [observation] = painObservations();
      expect(observation.body).not.toHaveProperty('note');
    });

    test('the next report opens with an empty note', async () => {
      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      await openPainModal();
      answerPain({ type: 'Sharp', severity: 4 });
      fireEvent.change(screen.getByLabelText(NOTE_LABEL), { target: { value: 'clicks when I squat' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByText(/flagged for a coach to look at/);

      fireEvent.click(screen.getByRole('button', { name: 'Report Pain' }));
      expect((screen.getByLabelText(NOTE_LABEL) as HTMLTextAreaElement).value).toBe('');
    });
  });

  describe('the pain form starts unanswered', () => {
    test('nothing is chosen, and nothing numeric is shown, when the modal opens', async () => {
      await openPainModal();

      expect((screen.getByLabelText('Pain Type') as HTMLSelectElement).value).toBe('');
      expect(screen.getByRole('option', { name: 'Select a pain type...' })).toBeTruthy();

      // No severity is pressed. aria-pressed is the control's own claim about
      // whether it holds an answer, so it is what gets asserted.
      const severities = screen.getAllByRole('button', { name: /^Severity \d+$/ });
      expect(severities).toHaveLength(10);
      expect(severities.filter((b) => b.getAttribute('aria-pressed') === 'true')).toEqual([]);

      // The specific lie: a number over a control nobody moved.
      expect(screen.queryByText('3/10')).toBeNull();
      expect(screen.queryByText(/\d+\/10/)).toBeNull();

      // A range input cannot express "unanswered" -- it always has a position.
      // Its absence from this modal is the structural half of the fix.
      expect(document.querySelectorAll('input[type="range"]')).toHaveLength(0);

      expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText(/choose a pain type and severity before saving/i)).toBeTruthy();
    });

    test('a type on its own is not a report, and reaches no one', async () => {
      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      await openPainModal();
      fireEvent.change(screen.getByLabelText('Pain Type'), { target: { value: 'Sharp' } });

      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await Promise.resolve();

      expect(painObservations()).toEqual([]);
      expect(screen.queryByTestId('pain-reported-indicator')).toBeNull();
      expect(screen.queryByText(/last report:/i)).toBeNull();
    });

    test('a severity on its own is not a report, and reaches no one', async () => {
      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      await openPainModal();
      fireEvent.click(screen.getByRole('button', { name: 'Severity 4' }));

      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await Promise.resolve();

      expect(painObservations()).toEqual([]);
      expect(screen.queryByTestId('pain-reported-indicator')).toBeNull();
      expect(screen.queryByText(/last report:/i)).toBeNull();
    });

    test('what is sent is exactly what the athlete chose, and nothing else', async () => {
      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      await openPainReport({ type: 'Sharp', severity: 4 });

      await screen.findByText(/flagged for a coach to look at/);
      const [observation] = painObservations();
      /* The fixture is chosen so the assertion doubles as a negative one:
         4 is not the 3 the severity control used to hold, and Sharp is not
         the Dull the type select used to open on. Pinning the exact pair is
         therefore enough -- a form that supplied its own answers again could
         not satisfy this. */
      expect(observation.body).toEqual(expect.objectContaining({
        kind: 'pain_report',
        unit: 'severity_1_10',
        value: 4,
        dimensions: expect.objectContaining({
          location: 'Neck',
          painType: 'Sharp',
          injuryFlag: true,
        }),
      }));
    });

    test('two presses of Save in the same tick send one pain report (#1529)', async () => {
      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      await openPainModal();
      answerPain({ type: 'Sharp', severity: 4 });
      const save = screen.getByRole('button', { name: 'Save' });

      await act(async () => {
        fireEvent.click(save);
        fireEvent.click(save);
      });

      await screen.findByText(/flagged for a coach to look at/);
      expect(painObservations()).toHaveLength(1);
    });

    test('a retry of the same report carries the same idempotency key, so the server can drop a duplicate (#1529)', async () => {
      painObservationResponse = { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
      await openPainReport({ type: 'Sharp', severity: 4 });
      await waitFor(() => expect(painObservations()).toHaveLength(1));
      await screen.findByText(/did not save|was not saved/i);

      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByText(/flagged for a coach to look at/);

      // Byte-identical, not just the same key: the route treats any other
      // payload under one key as a conflict and answers 409 (repository.ts).
      const [first, second] = painObservations();
      expect(second!.body).toEqual(first!.body);
    });

    test('Cancel ends the report: the next Save of the same answers is a new report (#1529)', async () => {
      painObservationResponse = { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
      await openPainReport({ type: 'Sharp', severity: 4 });
      await waitFor(() => expect(painObservations()).toHaveLength(1));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      fireEvent.click(screen.getByRole('button', { name: 'Report Pain' }));
      answerPain({ type: 'Sharp', severity: 4 });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByText(/flagged for a coach to look at/);

      const [first, second] = painObservations();
      expect(second!.body.idempotencyKey).not.toBe(first!.body.idempotencyKey);
    });

    test('changed answers are a new report, not a reuse of the failed one (#1529)', async () => {
      painObservationResponse = { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
      await openPainReport({ type: 'Sharp', severity: 4 });
      await waitFor(() => expect(painObservations()).toHaveLength(1));

      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      answerPain({ type: 'Sharp', severity: 6 });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByText(/flagged for a coach to look at/);

      const [first, second] = painObservations();
      expect(second!.body.idempotencyKey).not.toBe(first!.body.idempotencyKey);
    });

    test('the next report does not inherit the last one', async () => {
      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      await openPainReport({ type: 'Burning', severity: 9 });
      await screen.findByText(/flagged for a coach to look at/);

      // Same athlete, second report. Carrying the first one's answers forward
      // is a quieter version of the same defect: the numbers were genuinely
      // theirs once, which makes the wrong ones harder to notice.
      fireEvent.click(screen.getByRole('button', { name: 'Report Pain' }));

      expect((screen.getByLabelText('Pain Type') as HTMLSelectElement).value).toBe('');
      expect(screen.getAllByRole('button', { name: /^Severity \d+$/ })
        .filter((b) => b.getAttribute('aria-pressed') === 'true')).toEqual([]);
      expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    });

    /* FOUND BY MUTATION, and the reason this test exists separately from the
       one above it. Deleting the reset on "Report Pain" left that one GREEN,
       because it reports successfully first and the success path clears the
       answers on its own. The path that actually needs the reset is the one
       where nothing was saved: an athlete picks Sharp and 8, thinks better of
       it, presses Cancel -- and the next person to open this form on a gym
       tablet, or the same athlete about a different body part an hour later,
       finds Sharp and 8 already filled in. */
    test('answers abandoned with Cancel do not come back on the next report', async () => {
      await openPainModal();
      answerPain({ type: 'Sharp', severity: 8 });

      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(painObservations()).toEqual([]);

      fireEvent.click(screen.getByRole('button', { name: 'Report Pain' }));

      expect((screen.getByLabelText('Pain Type') as HTMLSelectElement).value).toBe('');
      expect(screen.getAllByRole('button', { name: /^Severity \d+$/ })
        .filter((b) => b.getAttribute('aria-pressed') === 'true')).toEqual([]);
      expect(screen.queryByText('8/10')).toBeNull();
    });
  });

  /* A-FIN-07, second half. A failed pain save used to be invisible.
   *
   * The catch set the message but never closed the modal, and the message
   * rendered in the card BEHIND that modal's `fixed inset-0 ... z-50` overlay.
   * So the athlete pressed Save, the report reached nobody, and the screen did
   * not change. Silence is the worst possible answer here: it is
   * indistinguishable from success to the person who most needs to know.
   */
  describe('a pain report that fails says so where the athlete is looking', () => {
    test('the failure is inside the open modal, and assertive', async () => {
      painObservationResponse = jsonResponse({}, false);
      await openPainReport({ type: 'Sharp', severity: 4 });

      const alert = await screen.findByTestId('pain-modal-alert');
      expect(alert.getAttribute('role')).toBe('alert');
      expect(alert.textContent).toMatch(/did not save\. Report it again/i);

      // Still open -- so the alert above is on top of the overlay, not under it.
      expect(screen.getByRole('heading', { name: /soreness details/i })).toBeTruthy();

      // And the answers survive, so the retry is one tap rather than the form again.
      expect((screen.getByLabelText('Pain Type') as HTMLSelectElement).value).toBe('Sharp');
      expect(screen.getByRole('button', { name: 'Severity 4' }).getAttribute('aria-pressed')).toBe('true');

      expect(screen.queryByTestId('pain-reported-indicator')).toBeNull();
      expect(screen.queryByText(/last report:/i)).toBeNull();
      expect(screen.queryByText(/flagged for a coach/i)).toBeNull();
    });

    /* A-FIN-07 R1. A 2xx IS NOT THE SAME AS "A COACH WAS TOLD".
     *
     * setInjuryFlag(true) ran on any response.ok, before the body was read,
     * and the body is parsed with `.catch(() => ({}))`. So a 200 that did not
     * parse put "Pain reported this session. A coach has been told." on the
     * card and "No coach was flagged for it" directly underneath. Both cannot
     * be true, and the child reads the reassuring one and stops looking for
     * another way to tell someone.
     *
     * The server settles it: it raises the coach alert before storing the
     * observation and returns coachNotified: true when it did. These two
     * fail-closed on anything else -- without claiming "not saved", which a
     * 2xx does not establish.
     */
    test('a 200 whose body will not parse claims nothing, and says so in the modal', async () => {
      /* A 2xx whose body is not JSON -- a gateway's HTML error page is the
         everyday cause. `response.json()` rejects, the component's
         `.catch(() => ({}))` swallows it, and the old code had already set the
         injury flag by then. Built in the same shape as `jsonResponse` above
         rather than with a real `Response`, which jsdom does not provide. */
      painObservationResponse = {
        ok: true,
        json: async () => { throw new SyntaxError('Unexpected token < in JSON at position 0'); },
      } as unknown as Response;
      await openPainReport({ type: 'Sharp', severity: 4 });

      const alert = await screen.findByTestId('pain-modal-alert');
      expect(alert.getAttribute('role')).toBe('alert');
      expect(alert.textContent).toMatch(/could not confirm that a coach was told/i);

      expect(screen.queryByTestId('pain-reported-indicator')).toBeNull();
      expect(screen.queryByText(/a coach has been told/i)).toBeNull();
      expect(screen.queryByText(/last report:/i)).toBeNull();
      expect(screen.queryByText(/flagged for a coach to look at/i)).toBeNull();

      // Not the non-2xx claim: the observation may well be stored, and the
      // client cannot see that either way.
      expect(screen.queryByText(/was not saved/i)).toBeNull();

      expect(screen.getByRole('heading', { name: /soreness details/i })).toBeTruthy();
      expect((screen.getByLabelText('Pain Type') as HTMLSelectElement).value).toBe('Sharp');
      expect(screen.getByRole('button', { name: 'Severity 4' }).getAttribute('aria-pressed')).toBe('true');
    });

    test('a 200 that parses but never says coachNotified claims nothing either', async () => {
      painObservationResponse = jsonResponse({ ok: true });
      await openPainReport({ type: 'Sharp', severity: 4 });

      const alert = await screen.findByTestId('pain-modal-alert');
      expect(alert.textContent).toMatch(/could not confirm that a coach was told/i);
      expect(screen.queryByTestId('pain-reported-indicator')).toBeNull();
      expect(screen.queryByText(/last report:/i)).toBeNull();
      expect(screen.getByRole('heading', { name: /soreness details/i })).toBeTruthy();
    });

    test('a report the server accepted closes the modal and reports in the card', async () => {
      painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true } });
      await openPainReport({ type: 'Sharp', severity: 4 });

      await screen.findByText(/flagged for a coach to look at/);
      expect(screen.queryByRole('heading', { name: /soreness details/i })).toBeNull();
      // The indicator states something that happened, so it may only appear
      // after the server said it did.
      expect(await screen.findByTestId('pain-reported-indicator')).toBeTruthy();
    });
  });

  /* Dry run (lane U1, SC2-4): on a phone the modal's title sat under the
     sticky role header (z-50). The workspace root is a .room, which is its
     own stacking context (isolation: isolate), so no z-index inside it can
     rise above the header. The modal now mounts beside the room, in the
     layer the header shares, at z-[60]; and it starts at the top and
     scrolls. jsdom computes no stacking, so this pins the structure that
     makes the z-index count: the overlay is outside the room. */
  test('the pain modal mounts outside the room, at z-[60], top-aligned and scrollable', async () => {
    await openPainModal();
    const overlay = screen.getByLabelText('Pain Type').closest('.fixed') as HTMLElement;
    const room = document.querySelector('.room') as HTMLElement;
    expect(room).toBeTruthy();
    expect(overlay.closest('.room')).toBeNull();
    expect(overlay.parentElement).toBe(room.parentElement);
    expect(overlay.className).toContain('z-[60]');
    expect(overlay.className).toContain('items-start');
    expect(overlay.className).toContain('overflow-y-auto');
    expect(screen.getByText(/Soreness Details: Neck/)).toBeTruthy();
  });

  test('a pain report is sent with a kind and unit the observations API accepts', async () => {
    painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true, severity: 'high' } });
    await openPainReport();

    await screen.findByText(/flagged for a coach to look at/);
    const [observation] = postedTo('/api/pilot/shadow/formulas/observations');
    expect(OBSERVATION_KINDS).toContain(observation.body.kind);
    expect(FORMULA_UNITS).toContain(observation.body.unit);
    expect(observation.body).toEqual(expect.objectContaining({ kind: 'pain_report', unit: 'severity_1_10' }));
  });

  test('a rejected pain report is never described as saved', async () => {
    painObservationResponse = jsonResponse({}, false);
    await openPainReport();

    await screen.findByText(/did not save\. Report it again/);
    expect(screen.queryByText(/saved locally/i)).toBeNull();
  });

  test.each([
    ['a network drop', new TypeError('Failed to fetch')],
    ['a timeout', Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' })],
    ['an aborted request', Object.assign(new Error('signal is aborted without reason'), { name: 'AbortError' })],
  ])('a pain report lost to %s says "may not have saved" and never the browser text', async (_label, failure) => {
    painObservationError = failure;
    await openPainReport();

    const alert = await screen.findByTestId('pain-modal-alert');
    expect(alert.textContent).toMatch(/may not have saved/);
    expect(alert.textContent).not.toMatch(/did not save/);
    expect(alert.textContent).not.toContain(failure.message);
    expect(screen.queryByTestId('pain-reported-indicator')).toBeNull();
    // Saving state resets: Save is usable again for the retry.
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
  });

  test('a known failure (server error status) says "did not save", not "may not have saved"', async () => {
    painObservationResponse = { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
    await openPainReport();

    const alert = await screen.findByTestId('pain-modal-alert');
    expect(alert.textContent).toMatch(/did not save\. Report it again/);
    expect(alert.textContent).not.toMatch(/may not have saved/);
    expect(screen.queryByTestId('pain-reported-indicator')).toBeNull();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
  });

  // OBS-1 PR a (REVIEW-3P 19A-F2): the coach is alerted before the report is
  // stored, so a failed save can come back saying the coach already has it.
  // The athlete is told exactly that, not "did not save" alone, and a retry
  // sends the same report (the server raises no second alert for it).
  test('a failed save the server says reached a coach says so, and the retry is the same report', async () => {
    painObservationResponse = {
      ok: false,
      status: 500,
      json: async () => ({ ok: false, error: 'x', painReport: { coachNotified: true, severity: 'high', observationSaved: false } }),
    } as unknown as Response;
    await openPainReport();

    const alert = await screen.findByTestId('pain-modal-alert');
    expect(alert.textContent).toBe('A coach has been told about this pain, but it did not save to your record. Press Save to try again.');
    expect(screen.queryByTestId('pain-reported-indicator')).toBeNull();
    expect(screen.queryByText(/last report:/i)).toBeNull();

    painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true, severity: 'high' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/flagged for a coach to look at/);
    const [first, retry] = postedTo('/api/pilot/shadow/formulas/observations');
    expect(retry!.body).toEqual(first!.body);
  });

  test('a failed save whose answer does not say a coach was told keeps "did not save"', async () => {
    painObservationResponse = {
      ok: false,
      status: 409,
      json: async () => ({ ok: false, error: 'Formula observation conflicts with an immutable record.' }),
    } as unknown as Response;
    await openPainReport();

    const alert = await screen.findByTestId('pain-modal-alert');
    expect(alert.textContent).toMatch(/did not save\. Report it again/);
    expect(alert.textContent).not.toMatch(/a coach has been told/i);
  });

  test('a rejected pain report lights NO indicator and leaves NO last-report line', async () => {
    painObservationResponse = jsonResponse({}, false);
    await openPainReport();

    await screen.findByText(/did not save\. Report it again/);
    /* The blocker this pins: the optimistic painLog/injuryFlag writes used to
       precede the fetch and survive its failure, so the card said "Pain
       reported this session. A coach has been told." directly above the
       failure message. Both lines cannot be true, and the reassuring one is
       the one a child believes. */
    expect(screen.queryByTestId('pain-reported-indicator')).toBeNull();
    expect(screen.queryByText(/a coach has been told/i)).toBeNull();
    expect(screen.queryByText(/last report:/i)).toBeNull();
  });

  /* No control on this safety card may record nothing.

     Two tickboxes stood here whose ticked value reached nobody once the
     fabricated check-in `session_rpe` observation -- the only thing that
     carried them -- was removed. The "reviewed today's safety/medical notice"
     box had no consumer at all. The "Injury or Pain Flag" box is the subtler
     one: the flag it set is written for real by the pain report below, so as
     an INDICATOR it tells the truth, but as a CONTROL a hand-tick went
     nowhere. So the affordance is gone and the signal is kept, and these pin
     both halves of that: no tickbox, and the indicator still appearing when a
     pain report is actually filed. */
  test('the Injury or Pain Flag tickbox is gone, because ticking it recorded nothing', async () => {
    await renderWorkspace();

    // The absence that matters is of a CONTROL. A child who ticks a box has
    // every reason to believe a coach will see it.
    expect(screen.queryByRole('checkbox', { name: /injury or pain flag/i })).toBeNull();
    expect(screen.queryByLabelText(/injury or pain flag/i)).toBeNull();
  });

  test('the safety/medical acknowledgement tickbox is gone entirely, because nothing stored it', async () => {
    await renderWorkspace();

    // An attestation nobody stores is not an attestation, and reads as
    // compliance to whoever ticks it. This one had no consumer at all, so
    // unlike the injury flag there is no signal underneath worth keeping.
    expect(screen.queryByRole('checkbox', { name: /safety\/medical notice/i })).toBeNull();
    expect(screen.queryByText(/reviewed today.s safety\/medical notice/i)).toBeNull();
  });

  test('the pain report is left standing, and still carries its injury flag', async () => {
    painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true, severity: 'high' } });
    await openPainReport();

    await screen.findByText(/flagged for a coach to look at/);
    const [observation] = postedTo('/api/pilot/shadow/formulas/observations');
    // The removed tickbox never fed this. `injuryFlag: true` here is a literal
    // on the pain-report payload, which is why that path is unaffected -- and
    // asserting it keeps the removal from quietly taking the real signal too.
    expect(observation.body.dimensions).toEqual(
      expect.objectContaining({ injuryFlag: true, location: 'Neck' }),
    );
  });

  test('a filed pain report leaves a read-only indicator, not something to tick', async () => {
    painObservationResponse = jsonResponse({ ok: true, painReport: { coachNotified: true, severity: 'high' } });
    await openPainReport();

    // Written by the pain report itself, so it states something that happened.
    const indicator = await screen.findByTestId('pain-reported-indicator');
    expect(indicator.textContent).toMatch(/pain reported this session/i);

    // And it is a statement, not an affordance: nothing here invites a tick,
    // which is exactly what the removed tickbox got wrong.
    expect(indicator.tagName).not.toBe('INPUT');
    expect(indicator.querySelector('input, button, select, textarea, [role="checkbox"]')).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /pain reported this session/i })).toBeNull();
  });

  // RE-POINTED IN A-FIN-08, same guarantee. This pinned "what the athlete
  // wrote for their coach is on the session record once the session closes",
  // and it read the box at check-out to prove it. Check-out no longer reads
  // the box at all -- an unshared draft must not be published by the act of
  // checking out -- so the trigger is now the athlete's own Share.
  // RE-POINTED AGAIN IN ENDTRAIN-1 (31A-F3): check-out sends no note at all,
  // so the shared one stays as the server holds it (the update route leaves
  // an absent note unchanged; sessionNoteWriterOnly.pg.test.ts proves it).
  test('check-out puts the note the athlete shared on the session record', async () => {
    await renderWorkspace();

    fireEvent.click(await startTrainingButton());
    // A stored check-in sends the athlete to their floor; the session log they
    // check out from is back on the dashboard.
    await waitFor(() => expect(openSurface()).toBe('Floor'));
    openTab('Dashboard');
    const notes = await screen.findByPlaceholderText(/Session notes for your coach/);
    expect(postedTo('/api/pilot/sessions')).toHaveLength(1);

    fireEvent.change(notes, { target: { value: 'my wrist hurts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));

    await openEndTraining();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(2));

    const [checkIn] = postedTo('/api/pilot/sessions');
    const [shared, checkOut] = postedTo('/api/pilot/sessions/update');
    // On the record while the session is still open -- a coach reads it during
    // the session, not after it.
    expect(shared.body).toEqual(expect.objectContaining({
      session_id: checkIn.body.session_id,
      notes: 'my wrist hurts',
      completed_flag: false,
    }));
    expect(checkOut.body).toEqual(expect.objectContaining({
      session_id: checkIn.body.session_id,
      completed_flag: true,
    }));
    expect(checkOut.body).not.toHaveProperty('notes');
  });

  // A check-in the app never stored has nothing to check out of, and a
  // check-out button over it collects notes only to discard them at the moment
  // the athlete tries to hand them over.
  test('a check-in that was never stored offers no check-out at all', async () => {
    authenticated = false;
    await renderWorkspace();

    expect(await screen.findByText(/not signed in as an athlete/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'End training' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start training' })).toBeNull();
    expect(screen.queryByPlaceholderText(/Session notes for your coach/)).toBeNull();
  });
});

// The session lived in React state alone, so a reload, a navigation, or the
// shared gym tablet recycling its tab made the Check Out button vanish, left
// the session row open forever, and threw away the notes written for a coach.
// The open session is the server's now, and these cover what that has to buy.
describe('an open session across a reload', () => {
  test('the open session comes back, with the notes already written for the coach', async () => {
    storedSessions = [openSessionRow()];
    await renderWorkspace();

    expect(await screen.findByRole('button', { name: 'End training' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start training' })).toBeNull();

    const notes = screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement;
    expect(notes.value).toBe('Left hook felt slow all session, right shoulder tight.');
  });

  test('check-out sends the rehydrated record in the shapes the session validator accepts', async () => {
    storedSessions = [openSessionRow()];
    await renderWorkspace();

    await openEndTraining();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));

    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));
    const [checkOut] = postedTo('/api/pilot/sessions/update');
    expect(checkOut.body).toEqual(expect.objectContaining({
      session_id: 'session_1754000000000',
      completed_flag: true,
      date: '2026-08-01',
      // Read off the fixture, not written as a literal. The instant is
      // computed now (see OPEN_SESSION_CREATED_AT) because an open session has
      // to be on TODAY'S gym day to be selected at all; what this line pins is
      // unchanged -- created_at is replayed exactly as the row carried it,
      // never re-derived from the clock at check-out.
      created_at: OPEN_SESSION_CREATED_AT,
    }));
    // No note: the stored one stays as the server holds it (ENDTRAIN-1).
    expect(checkOut.body).not.toHaveProperty('notes');
  });

  // CHANGED DELIBERATELY. This assertion used to read `rpe: 8` -- check-out
  // handed back whatever was in the column, and what was in the column was the
  // pre-session readiness slider check-in had put there. Completing the session
  // therefore stamped a "how ready did I feel beforehand" number onto the field
  // that means "how hard was that session", which is the defect
  // pilot_slice_postgres_session_rpe_semantics_migration.sql exists to end.
  //
  // Session RPE is now collected at check-out or not at all. Nothing in this
  // app collects it yet, so the honest write is null with an UNKNOWN method --
  // and the stored 8 must not be promoted into it on the way past.
  test('check-out does not turn the stored readiness reading into a session RPE', async () => {
    storedSessions = [openSessionRow()];
    await renderWorkspace();

    await openEndTraining();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));

    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));
    const [checkOut] = postedTo('/api/pilot/sessions/update');
    expect(checkOut.body.rpe).toBeNull();
    expect(checkOut.body.rpe).not.toBe(8);
    expect(checkOut.body.rpe_method).toBe('UNKNOWN');
  });

  // The check-in placeholder is stored because pilot.sessions requires a
  // non-empty note. Handing it back into the athlete's own box would present a
  // sentence the app wrote as one they wrote.
  //
  // WIDENED IN A-FIN-01, not replaced. It covered 'Auto check-in readiness
  // GREEN' alone; check-in no longer writes that form, but rows carrying all
  // three bands still exist and are deliberately not rewritten, so every band
  // stays suppressed -- and the new placeholder is suppressed the same way.
  test.each([
    'Auto check-in readiness GREEN',
    'Auto check-in readiness YELLOW',
    'Auto check-in readiness RED',
    NO_NOTE_PLACEHOLDER,
  ])('the system check-in note "%s" is not returned as the athlete own notes', async (stored) => {
    storedSessions = [openSessionRow({ notes: stored })];
    await renderWorkspace();

    await openEndTraining();
    expect((screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement).value).toBe('');
    // Nor anywhere else on the open session: the system's sentence is not
    // on screen at all.
    expect(screen.queryByText(stored)).toBeNull();
    // RE-POINTED IN A-FIN-08. The line used to read "Anything you write here
    // saves as you go.", which was true of an autosaving box and is now false:
    // the box is a private draft. The statement it makes about a system note is
    // the same one -- nothing here has been sent to anybody -- and since a
    // system note IS "nothing shared", the screen must not claim a coach can
    // read it.
    expect(screen.getByText('Only you can see this until you share it.')).toBeTruthy();
    expect(screen.queryByText('Your coach can read this.')).toBeNull();
    // And nothing to withdraw: there is no shared note behind the sentinel, so
    // no action is offered on an empty box.
    expect(screen.queryByRole('button', { name: /Share with coach|Update coach|Withdraw from coach/ })).toBeNull();
  });

  // The suppression must not over-reach: a note that merely mentions the
  // words is the athlete's own and comes back like any other.
  test('a real note that only resembles a system note is still the athlete own', async () => {
    storedSessions = [openSessionRow({ notes: 'Auto check-in readiness GREEN -- actually my knee hurts' })];
    await renderWorkspace();

    await openEndTraining();
    expect((screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement).value)
      .toBe('Auto check-in readiness GREEN -- actually my knee hurts');
  });

  // RE-POINTED IN A-FIN-08, same guarantee: a note reaches the session record
  // while the session is still OPEN, so it does not wait on a check-out that
  // may never come. What changed is the trigger. This used to happen on a
  // 1200ms timer, and the first half of the case now pins the removal of that
  // timer as hard as the second half pins the write -- an autosave that came
  // back would put half-typed sentences in front of a coach.
  test('a shared note reaches the session record before any check-out happens', async () => {
    storedSessions = [openSessionRow({ notes: 'Auto check-in readiness GREEN' })];
    await renderWorkspace();

    const notes = await screen.findByPlaceholderText(/Session notes for your coach/);
    fireEvent.change(notes, { target: { value: 'Head is ringing a bit after the last round.' } });

    // Well past the removed draft delay: typing alone sends nothing anywhere.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1600));
    });
    expect(postedTo('/api/pilot/sessions/update')).toHaveLength(0);
    expect(screen.getByText('Only you can see this until you share it.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));

    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1), { timeout: 5000 });
    const [shared] = postedTo('/api/pilot/sessions/update');
    expect(shared.body).toEqual(expect.objectContaining({
      notes: 'Head is ringing a bit after the last round.',
      // Still open: this is a note write, not an early check-out.
      completed_flag: false,
    }));
    expect(await screen.findByText('Your coach can read this.')).toBeTruthy();
  });

  test('a failed check-out leaves the session open and the notes on screen', async () => {
    storedSessions = [openSessionRow()];
    sessionUpdateFails = true;
    await renderWorkspace();

    await openEndTraining();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));

    await expectEndRefusedSaid();
    expect(screen.getByRole('button', { name: 'End training' })).toBeTruthy();
    expect((screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement).value)
      .toBe('Left hook felt slow all session, right shoulder tight.');
  });

  test('with no open session the screen says so and offers a check-in, not a check-out', async () => {
    await renderWorkspace();

    expect(await screen.findByText(/Your training has not started/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'End training' })).toBeNull();
    // One Start training on the screen, My Corner's; the Session Log keeps the note box (ATH-24).
    expect(screen.getAllByRole('button', { name: 'Start training' })).toHaveLength(1);
    expect(corner().getByRole('button', { name: 'Start training' })).toBeTruthy();
    expect(sessionLog().queryByRole('button', { name: 'Start training' })).toBeNull();
    expect(sessionLog().getByLabelText(PRE_CHECK_IN_NOTE)).toBeTruthy();
  });

  // "No open session" and "could not ask" have different answers, and telling
  // an athlete they are checked out when nobody knows is what leaves a session
  // row open forever.
  test('a session read that failed is reported as a failure, not as an empty history', async () => {
    sessionListFails = true;
    await renderWorkspace();

    expect(await screen.findByText(/Your sessions could not be read/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'End training' })).toBeNull();
    expect(screen.queryByText(/Your training has not started/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeTruthy();
  });
});

/* A-FIN-08: YESTERDAY'S OPEN ROW IS NOT TODAY'S SESSION.
   Nothing closes a session an athlete never checked out of, and the open
   session was "the first uncompleted row in the list" -- so Tuesday's
   abandoned row came back on Wednesday as "Session active", and everything
   typed wrote through to it. That was invisible while the athlete was the only
   reader of pilot.sessions.notes. Once a coach reads it, it is a child told
   their coach can see today's note while the coach's read of TODAY finds
   nothing: the athlete believes it was sent and the coach is told there is
   nothing there.

   Selection compares the GYM's day on created_at -- the same reduction
   src/server/pilot/sessionNotes.ts uses for the coach's read, so the two
   cannot disagree about which day it is. The stale row is left exactly as it
   is: not closed, not rewritten, no migration. It simply stops being mistaken
   for the session the athlete is standing in. */
describe('an uncompleted session from a previous gym day is not today\'s session', () => {
  const STALE_SESSION_ID = 'session_1753000000000';
  const STALE_NOTE = 'Tuesday: shoulder was tight the whole way through.';

  /** An open session left behind on an earlier gym day. */
  function staleRow(): Record<string, unknown> {
    return openSessionRow({
      session_id: STALE_SESSION_ID,
      notes: STALE_NOTE,
      completed_flag: false,
      created_at: STALE_CREATED_AT,
      updated_at: STALE_CREATED_AT,
    });
  }

  test('the stale row is in the list, and the workspace does not check the athlete in to it', async () => {
    storedSessions = [staleRow()];
    await renderWorkspace();

    // The athlete is offered a check-IN, not a check-out of the session they
    // walked away from yesterday.
    expect(await screen.findByText(/Your training has not started/)).toBeTruthy();

    // The row really is there and really is open, and the list really was read,
    // so this cannot pass on an empty session list or a read that never ran.
    expect(storedSessions[0]).toEqual(expect.objectContaining({
      session_id: STALE_SESSION_ID,
      completed_flag: false,
      created_at: STALE_CREATED_AT,
    }));
    expect(fetchCalls.some((call) => call.url.includes('/api/pilot/sessions/list'))).toBe(true);

    expect(screen.queryByRole('button', { name: 'End training' })).toBeNull();
    expect(corner().getByRole('button', { name: 'Start training' })).toBeTruthy();
    // Nor is yesterday's note handed back as something to send today: there is
    // no open-session box at all, and the note is nowhere on screen as a draft.
    expect(screen.queryByPlaceholderText(/Session notes for your coach/)).toBeNull();
    expect((screen.getByLabelText(PRE_CHECK_IN_NOTE) as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByText(STALE_NOTE)).toBeNull();
  });

  test('today\'s share cannot write yesterday\'s row', async () => {
    // Writes are applied the way pilot.sessions applies them, so a write aimed
    // at the stale row would show up in it rather than being invisible.
    persistSessionUpdates = true;
    storedSessions = [staleRow()];
    await renderWorkspace();

    const checkIn = await startTrainingFromCorner('Right hand is sore today.');
    expect(checkIn.session_id).not.toBe(STALE_SESSION_ID);
    openTab('Dashboard');
    await openEndTraining();
    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));

    // EVERY session write this screen makes names today's session. Asserted
    // over all of them rather than the first, so a second write aimed
    // elsewhere cannot hide behind a correct one.
    const written = postedTo('/api/pilot/sessions/update');
    expect(written).not.toHaveLength(0);
    for (const call of written) {
      expect(call.body.session_id).toBe(checkIn.session_id);
      expect(call.body.session_id).not.toBe(STALE_SESSION_ID);
    }
    expect(written[0].body.notes).toBe('Right hand is sore today.');

    // Nothing anywhere named the stale row, by any route or method -- it was
    // not closed, not rewritten, not touched.
    expect(fetchCalls.filter((call) => JSON.stringify(call.body).includes(STALE_SESSION_ID))).toEqual([]);
    expect(storedSessions).toEqual([expect.objectContaining({
      session_id: STALE_SESSION_ID,
      completed_flag: false,
      notes: STALE_NOTE,
      updated_at: STALE_CREATED_AT,
    })]);
  });

  /* THE CASE THAT CAN ACTUALLY FAIL A REVERSION TO THE UTC DAY.
     The cases above use a row 36 hours back, which BOTH a gym-day and a
     UTC-day comparison reject -- so they prove the stale row is skipped, but
     they would all stay green if someone swapped gymDayIso for
     toISOString().slice(0, 10). On CI, which runs in UTC, they would pass
     every time. A test that cannot fail for the bug it names is not a guard.

     This one stands on the boundary. The clock is frozen at 20:30 in
     Punxsutawney, already 00:30 TOMORROW in UTC, and the session started at
     18:00 that same evening. At the gym both are the 25th, so the athlete is
     mid-session and must be offered their check-out. Read in UTC, today is the
     26th and the session is on the 25th -- so a UTC implementation finds
     nothing and offers a check-IN to somebody already on the floor. */
  test('an evening session the gym still calls today is selected, though UTC has rolled over', async () => {
    jest.useFakeTimers({ now: new Date('2026-09-26T00:30:00Z'), advanceTimers: true });
    try {
      const EVENING = '2026-09-25T22:00:00.000Z';
      storedSessions = [openSessionRow({
        session_id: 'session_gym_evening',
        completed_flag: false,
        created_at: EVENING,
        updated_at: EVENING,
      })];
      await renderWorkspace();

      expect(await screen.findByRole('button', { name: 'End training' })).toBeTruthy();
      expect(screen.queryByText(/Your training has not started/)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  /* F-075: a workspace left open past gym midnight read the check-in once and
     showed it as today's all night. The clock is 23:50 at the gym on the 25th
     (03:50 UTC on the 26th). Nothing refetches before midnight; once the gym
     day is the 26th the check-in is read again, and the server's answer for
     the new day (none yet) replaces yesterday's record. */
  test('refetches the check-in when the gym day changes under an open workspace', async () => {
    jest.useFakeTimers({ now: new Date('2026-09-26T03:50:00Z'), advanceTimers: true });
    try {
      const checkInReads = () => fetchCalls.filter((call) => (
        call.url.includes('/api/pilot/athlete/check-in') && call.method === 'GET'
      )).length;
      const sessionReads = () => fetchCalls.filter((call) => (
        call.url.includes('/api/pilot/sessions/list') && call.method === 'GET'
      )).length;
      await renderWorkspace();
      const before = checkInReads();
      const sessionsBefore = sessionReads();
      expect(before).toBeGreaterThanOrEqual(1);

      // Still the 25th at the gym: nothing is read again.
      await act(async () => {
        await jest.advanceTimersByTimeAsync(5 * 60_000);
      });
      expect(checkInReads()).toBe(before);
      expect(sessionReads()).toBe(sessionsBefore);

      // Gym midnight passes; the server now has no check-in for the new day.
      storedCheckIn = null;
      await act(async () => {
        await jest.advanceTimersByTimeAsync(6 * 60_000);
      });
      await waitFor(() => expect(checkInReads()).toBeGreaterThan(before));
      await waitFor(() => expect(sessionReads()).toBeGreaterThan(sessionsBefore));
    } finally {
      jest.useRealTimers();
    }
  });

  /* The other half of the boundary, at the same frozen instant: the previous
     gym evening is still not today. Read together the pair says one thing --
     the 25th is today at the gym, the 24th is not. */
  test('the previous gym evening is still not today, at the same instant', async () => {
    jest.useFakeTimers({ now: new Date('2026-09-26T00:30:00Z'), advanceTimers: true });
    try {
      const NIGHT_BEFORE = '2026-09-24T22:00:00.000Z';
      storedSessions = [openSessionRow({
        session_id: STALE_SESSION_ID,
        completed_flag: false,
        created_at: NIGHT_BEFORE,
        updated_at: NIGHT_BEFORE,
      })];
      await renderWorkspace();

      expect(await screen.findByText(/Your training has not started/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'End training' })).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test('the athlete can still check in to today\'s session and check out of it', async () => {
    persistSessionUpdates = true;
    storedSessions = [staleRow()];
    await renderWorkspace();

    const checkIn = await startTrainingFromCorner();
    openTab('Dashboard');
    await openEndTraining();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));

    const [checkOut] = postedTo('/api/pilot/sessions/update');
    expect(checkOut.body.session_id).toBe(checkIn.session_id);
    expect(checkOut.body.session_id).not.toBe(STALE_SESSION_ID);
    expect(checkOut.body.completed_flag).toBe(true);
    // Today's check-out did not close yesterday's row on the way past.
    expect(storedSessions).toEqual([expect.objectContaining({
      session_id: STALE_SESSION_ID,
      completed_flag: false,
      notes: STALE_NOTE,
    })]);
  });
});

// Authored notices and motivational copy are data, so the workspace has to ask
// for its own surface and has to survive the answer -- including no answer at
// all.
describe('authored announcements on the athlete workspace', () => {
  test('the workspace asks for its own placement, for both kinds', async () => {
    await renderWorkspace();

    const asked = postedTo('/api/pilot/announcements/get').map((call) => call.body);
    expect(asked).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ placement: 'athlete_workspace', kind: 'notice' }),
        expect.objectContaining({ placement: 'athlete_workspace', kind: 'motivation' }),
      ]),
    );
  });

  /* CHANGED DELIBERATELY (Phase 4, community surfaces).
     The 'motivation' kind used to render as a paper card headed "From the Gym".
     It renders on the chalkboard now -- same table, same placement, same kind,
     different object (see Chalkboard.tsx). So the heading is gone on purpose
     and the assertions below moved onto the board, which is a stronger check:
     the previous ones would have passed on a heading with nothing under it. */
  test('live motivational copy is drawn where the athlete will see it', async () => {
    liveAnnouncements = [announcement()];
    const { container } = render(<AthleteWorkspace />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(await screen.findByText('Hands up, chin down.')).toBeTruthy();
    expect(container.querySelector('.chalkboard')?.getAttribute('data-state')).toBe('written');
    // The paper card it replaced is gone, not sitting beside it.
    expect(screen.queryByText('From the Gym')).toBeNull();
  });

  test('an item placed elsewhere is not drawn here', async () => {
    liveAnnouncements = [announcement({ placement: 'coach_workspace', message: 'Coaches only.' })];
    const { container } = render(<AthleteWorkspace />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByText('Coaches only.')).toBeNull();
    expect(container.querySelector('.chalkboard')?.getAttribute('data-state')).toBe('blank');
  });

  test('nothing live leaves no heading and no empty box behind', async () => {
    await renderWorkspace();

    expect(screen.queryByText('From the Gym')).toBeNull();
    expect(screen.queryByText('Gym Notices')).toBeNull();
    // The board is still hanging there, unwritten. A chalkboard with nothing on
    // it is an object, not an empty box -- unlike the notice banner above,
    // which correctly renders nothing at all when nothing is live.
    expect(screen.getByText('Nothing on the board.')).toBeTruthy();
  });

  test('a failed announcements read leaves the rest of the workspace working', async () => {
    announcementsFail = true;
    await renderWorkspace();

    expect(screen.queryByText('From the Gym')).toBeNull();
    // A board that could not be read says so, quietly (Jason 2026-10-03, Lane
    // 14 batch 8 P5): never "Nothing on the board.", and still no plumbing.
    expect(screen.queryByText('Nothing on the board.')).toBeNull();
    expect(screen.getByText("Can't read the board right now.")).toBeTruthy();
    // Anchored on the Session Log's pre-check-in note since A-FIN-01. It was
    // the "Pre-Session Self-Report" card, which went with its defaulted slider.
    expect(await screen.findByLabelText(PRE_CHECK_IN_NOTE)).toBeTruthy();
    expect(await startTrainingButton()).toBeTruthy();
  });
});

// The tab held one lesson written into the component, addressed to one role and
// unretirable without a deploy. It now reads what coaches published, which
// means the two claims it can get wrong are "the gym has written nothing" (a
// statement about the coaches, not the network) and the authority the teaching
// speaks with.
describe('the rabbit holes tab', () => {
  const LESSON: RabbitHoleLessonItem = {
    rabbit_hole_id: 'rh-1',
    title: 'Biomechanics of Kinetic Force Transfer',
    concept:
      'Power does not generate in the shoulders. Force begins with rear-foot ground rotation through hip rotation into target through clean wrist extension.',
    homework:
      'Complete 30 slow shadowboxing crosses, holding full extension for 3 seconds to confirm your rear foot heel is rotated fully outward.',
    author_display_name: 'Coach Jason',
    citation: null,
  };

  async function openRabbitHoles() {
    await renderWorkspace();
    // Opening a surface is now two presses -- the group, then the surface --
    // and the second one can only find its button after the first has
    // rendered. Nested inside an outer act() the group press would not have
    // flushed yet, so the presses happen here and the act() that follows only
    // settles the effects they kick off.
    openTab('Rabbit Holes');
    await act(async () => {
      await Promise.resolve();
    });
  }

  test('the tab asks the authored source for the development terms it covers', async () => {
    await openRabbitHoles();

    const asked = postedTo('/api/pilot/rabbit-holes/get').map(
      (call) => `${String(call.body.anchor_type)}:${String(call.body.anchor_key)}`,
    );
    expect(asked).toContain('gap_type:technique');
    expect(asked).toContain('gap_type:tactical');
    expect(asked).toContain('severity:critical');
  });

  test('a published lesson renders under its topic with concept, homework and author', async () => {
    rabbitHolesByAnchor = { 'gap_type:technique': [LESSON] };
    await openRabbitHoles();

    expect(await screen.findByText('Biomechanics of Kinetic Force Transfer')).toBeTruthy();
    expect(screen.getByText(/Power does not generate in the shoulders/)).toBeTruthy();
    expect(screen.getByText(/30 slow shadowboxing crosses/)).toBeTruthy();
    expect(screen.getByText(/Written by Coach Jason/)).toBeTruthy();
    // The topic is named in the words the rest of the app uses, not as the slug
    // the lesson is stored against.
    expect(screen.getByText('Progression gap type: Technique')).toBeTruthy();
  });

  test('the tab says whose coaching this is and borrows no evidence tier', async () => {
    rabbitHolesByAnchor = { 'gap_type:technique': [LESSON] };
    await openRabbitHoles();
    await screen.findByText('Biomechanics of Kinetic Force Transfer');

    expect(screen.getByText(/is not research and it is not SHADOW evidence/)).toBeTruthy();
    for (const tier of ['PROVEN', 'EMERGING', 'EXPERIMENTAL', 'RESEARCH_NEEDED']) {
      expect(screen.queryByText(tier)).toBeNull();
    }
  });

  test('a topic with no lesson leaves no heading and no empty card behind', async () => {
    rabbitHolesByAnchor = { 'gap_type:technique': [LESSON] };
    await openRabbitHoles();
    await screen.findByText('Biomechanics of Kinetic Force Transfer');

    expect(screen.queryByText('Progression gap type: Strength')).toBeNull();
    expect(screen.queryByText('Gap severity: Critical')).toBeNull();
  });

  test('an empty library reports the coaches, and the lesson is no longer hardcoded', async () => {
    await openRabbitHoles();

    expect(await screen.findByText(/have not published a rabbit hole yet/)).toBeTruthy();
    expect(screen.queryByText('Biomechanics of Kinetic Force Transfer')).toBeNull();
  });

  test('a failed read is never presented as an empty library', async () => {
    rabbitHolesFail = true;
    await openRabbitHoles();

    expect(await screen.findByText(/could not be loaded right now/)).toBeTruthy();
    expect(screen.queryByText(/have not published a rabbit hole yet/)).toBeNull();
  });
});

// Goal category and progress were read off every row this screen displayed and
// stored in no column, so the component supplied both: `item.category ||
// 'Boxing'` and `item.progress_percent || 0`. Every goal in the gym therefore
// rendered as an untouched boxing goal, above a progress bar drawn from the
// zero. The columns landed on 2026-08-03; these tests are the guard against the
// substitutions coming back, in either direction.
function storedGoal(overrides: Record<string, unknown> = {}) {
  return {
    goal_id: 'goal_1',
    athlete_id: 'ath_test',
    title: 'Land 100 clean jabs',
    target_date: '2026-09-01',
    metric: '100 reps logged',
    status: 'active',
    category: null,
    progress_percent: null,
    created_at: '2026-08-01T17:05:00.000Z',
    updated_at: '2026-08-01T17:05:00.000Z',
    ...overrides,
  };
}

async function openGoals() {
  await renderWorkspace();
  openTab('Goals');
  await act(async () => {
    await Promise.resolve();
  });
}

describe('goal category and progress say only what the row says', () => {
  test('a goal with no stored category is not presented as a Boxing goal', async () => {
    storedGoals = [storedGoal()];
    await openGoals();

    expect(await screen.findByText('No category')).toBeTruthy();
    expect(screen.queryByText('Boxing')).toBeNull();
  });

  // Asserted through the value element rather than by text, because the
  // reporting control's own options are the strings '0%' through '100%' and
  // 'Not reported yet' -- a bare getByText would match the control that sets
  // the value as readily as the readout that shows it.
  test('a goal with no stored progress reads as unreported and draws no bar', async () => {
    storedGoals = [storedGoal()];
    await openGoals();

    expect((await screen.findByTestId('goal-progress-value-goal_1')).textContent).toContain('Not reported yet');
    expect(screen.queryByTestId('goal-progress-bar-goal_1')).toBeNull();
  });

  // The other half of the same rule. A real report of 0 is a statement the
  // athlete made, and it has to look different from never having been asked.
  test('a reported 0% is shown as 0% with a bar, not as unreported', async () => {
    storedGoals = [storedGoal({ progress_percent: 0 })];
    await openGoals();

    expect((await screen.findByTestId('goal-progress-value-goal_1')).textContent).toContain('0%');
    expect((await screen.findByTestId('goal-progress-value-goal_1')).textContent).not.toContain('Not reported yet');
    expect(screen.getByTestId('goal-progress-bar-goal_1')).toBeTruthy();
  });

  // A bare calendar day was printed in computer form ("Target: 2026-12-26").
  test('the goal target date is written as a date a person reads', async () => {
    storedGoals = [storedGoal({ target_date: '2026-12-26' })];
    await openGoals();

    expect(await screen.findByText('Target: Dec 26, 2026')).toBeTruthy();
    expect(screen.queryByText(/2026-12-26/)).toBeNull();
  });

  test('a stored category and percentage are shown as stored', async () => {
    storedGoals = [storedGoal({ category: 'Academics', progress_percent: 40 })];
    await openGoals();

    expect(await screen.findByText('Academics')).toBeTruthy();
    expect((await screen.findByTestId('goal-progress-value-goal_1')).textContent).toContain('40%');
  });
});

describe('the category the athlete picks is the category that is sent', () => {
  test('creating a goal posts the chosen category', async () => {
    await openGoals();
    fireEvent.click(screen.getByRole('button', { name: '+ New SMART Goal' }));

    fireEvent.change(screen.getByPlaceholderText('Goal title'), { target: { value: 'Read a chapter a night' } });
    fireEvent.change(screen.getByPlaceholderText('Success metric'), { target: { value: 'chapters logged' } });
    // By label, not `input[type="date"]` -- the Goals tab carries two date
    // fields and the bare selector takes whichever comes first in the DOM.
    fireEvent.change(screen.getByLabelText('Goal target date'), { target: { value: '2026-09-01' } });
    fireEvent.change(screen.getByLabelText('Goal category'), { target: { value: 'Academics' } });

    fireEvent.click(screen.getByRole('button', { name: 'Create Goal' }));
    await act(async () => {
      resolveGoalPost?.(null);
      await Promise.resolve();
    });

    const [created] = postedTo('/api/pilot/goals');
    expect(created.body.category).toBe('Academics');
    // Not 0. A goal created a second ago has no progress report, and 0 would be
    // a report saying no progress has been made.
    expect(created.body.progress_percent).toBeUndefined();
  });

  test('the form offers exactly the categories the API accepts', () => {
    expect([...SMART_GOAL_CATEGORIES]).toEqual([...GOAL_CATEGORIES]);
  });

  // Withheld until 2026-08-28, then admitted by owner decision. This case used
  // to assert the option was absent and the guidance present; it now asserts
  // the option is present AND the guidance still appears when it is chosen.
  // The guidance surviving the decision is the point: the 2026-08-03 owner
  // principle is that the stop carries the lesson, and admitting the category
  // removed the stop, not the lesson.
  test.each(['Weight Loss', 'Weight Gain'])('%s is offered, and choosing it still points at the coach', async (category) => {
    await openGoals();
    fireEvent.click(screen.getByRole('button', { name: '+ New SMART Goal' }));

    const select = screen.getByLabelText('Goal category') as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.value)).toContain(category);

    // Not shown for an ordinary goal -- unconditional, it would be noise on a
    // jab goal.
    expect(screen.queryByText(/plan you build with your coach/)).toBeNull();

    fireEvent.change(select, { target: { value: category } });
    expect(screen.getByText(/plan you build with your coach/)).toBeTruthy();
  });
});

describe('the weight-goal hint names a guardian only for a minor (ADULTCOACH-1, 16B-F1)', () => {
  async function hintFor(isAdult: boolean | null): Promise<string> {
    mediaConsentIsAdult = isAdult;
    await openGoals();
    fireEvent.click(screen.getByRole('button', { name: '+ New SMART Goal' }));
    fireEvent.change(screen.getByLabelText('Goal category'), { target: { value: 'Weight Loss' } });
    return (await screen.findByText(/plan you build with your coach/)).textContent ?? '';
  }

  test('an adult is told the coach will set it up, with no guardian', async () => {
    await hintFor(true);
    await waitFor(() => expect(screen.getByText(/plan you build with your coach/).textContent).toContain('they will set it up.'));
    expect(screen.getByText(/plan you build with your coach/).textContent).not.toMatch(/guardian/);
  });

  test.each([[false], [null]])('a minor, or a failed answer (%s), keeps the guardian clause', async (answer) => {
    expect(await hintFor(answer)).toContain('set it up with your guardian.');
  });
});

describe('reporting progress writes it', () => {
  test('choosing a percentage posts the whole goal with the new value', async () => {
    storedGoals = [storedGoal({ category: 'Recovery' })];
    await openGoals();

    fireEvent.change(await screen.findByLabelText('Report progress for Land 100 clean jabs'), {
      target: { value: '60' },
    });
    await act(async () => {
      await Promise.resolve();
    });

    const [update] = postedTo('/api/pilot/goals/update');
    expect(update.body.progress_percent).toBe(60);
    // The route writes the record it is handed, so everything else has to make
    // the round trip untouched or the report silently clears it.
    expect(update.body).toMatchObject({
      goal_id: 'goal_1',
      title: 'Land 100 clean jabs',
      metric: '100 reps logged',
      category: 'Recovery',
      status: 'active',
      created_at: '2026-08-01T17:05:00.000Z',
    });
  });

  // F-048. The one status line under the workspace is shared by every tab, so
  // a goal's "Progress saved" stayed on screen over Wellness, Drills and the
  // rest until something else overwrote it.
  test('"Progress saved" is said on Goals and is gone from the other tabs', async () => {
    storedGoals = [storedGoal()];
    await openGoals();

    fireEvent.change(await screen.findByLabelText('Report progress for Land 100 clean jabs'), {
      target: { value: '30' },
    });
    expect(await screen.findByText('Progress saved: 30%.')).toBeTruthy();

    openTab('Drills');
    expect(screen.queryByText('Progress saved: 30%.')).toBeNull();

    // Coming back does not resurrect a message that was already left behind.
    openTab('Goals');
    expect(screen.queryByText('Progress saved: 30%.')).toBeNull();
  });

  // A save can land after the athlete has moved on. Its message has nobody to
  // tell on another tab and must not be waiting for them on the way back.
  test('a goal that finishes saving after the athlete left Goals does not say so on return', async () => {
    await openGoals();
    fireEvent.click(screen.getByRole('button', { name: '+ New SMART Goal' }));
    fireEvent.change(screen.getByPlaceholderText('Goal title'), { target: { value: 'Read a chapter a night' } });
    fireEvent.change(screen.getByPlaceholderText('Success metric'), { target: { value: 'chapters logged' } });
    fireEvent.change(screen.getByLabelText('Goal target date'), { target: { value: '2026-09-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Goal' }));

    openTab('Drills');
    await act(async () => {
      resolveGoalPost?.(null);
      await Promise.resolve();
    });
    openTab('Goals');

    expect(screen.queryByText("Goal's on the board. Now go work it.")).toBeNull();
  });

  test('clearing the report sends null rather than 0', async () => {
    storedGoals = [storedGoal({ progress_percent: 60 })];
    await openGoals();

    fireEvent.change(await screen.findByLabelText('Report progress for Land 100 clean jabs'), {
      target: { value: '' },
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(postedTo('/api/pilot/goals/update')[0].body.progress_percent).toBeNull();
  });

  test('a failed write puts the previous value back rather than leaving the new one on screen', async () => {
    goalUpdateFails = true;
    storedGoals = [storedGoal({ progress_percent: 20 })];
    await openGoals();

    fireEvent.change(await screen.findByLabelText('Report progress for Land 100 clean jabs'), {
      target: { value: '90' },
    });
    await waitFor(() => {
      expect(screen.getByTestId('goal-progress-value-goal_1').textContent).toContain('20%');
    });
    expect(screen.getByTestId('goal-progress-value-goal_1').textContent).not.toContain('90%');
  });
});

describe('what SHADOW has noticed, as the athlete reads it (F-005)', () => {
  test('system event names are left off, and the state is said in words, not as a stored value', async () => {
    storedShadowObservations = [
      { id: 'obs-1', source: 'event', label: 'SHADOW_AUDIT_LOGIN_ACCOUNT', review_state: 'unknown', created_at: '2026-10-11T12:00:00Z' },
      { id: 'obs-2', source: 'telemetry', label: 'shadow.audit.login', review_state: 'unknown', created_at: '2026-10-11T12:01:00Z' },
      { id: 'obs-3', source: 'event', label: 'You checked in tired three days running.', review_state: 'pending_review', created_at: '2026-10-11T12:02:00Z' },
    ];
    await renderWorkspace();
    openTab('SHADOW Intel');

    expect(await screen.findByText('You checked in tired three days running.')).toBeTruthy();
    expect(screen.getByText('Waiting on a coach to look at it.')).toBeTruthy();
    const page = document.body.textContent ?? '';
    expect(page).not.toMatch(/SHADOW_AUDIT_LOGIN_ACCOUNT|shadow\.audit\.login/);
    expect(page).not.toMatch(/Source: (event|telemetry)/);
    expect(page).not.toMatch(/State: (unknown|pending_review)/);
  });

  test('a feed holding only system events reads as nothing noticed yet', async () => {
    storedShadowObservations = [
      { id: 'obs-1', source: 'event', label: 'SHADOW_AUDIT_LOGIN_ACCOUNT', review_state: 'unknown', created_at: '2026-10-11T12:00:00Z' },
    ];
    await renderWorkspace();
    openTab('SHADOW Intel');

    expect(await screen.findByText('SHADOW has not noticed anything yet. Keep training and saying how you feel.')).toBeTruthy();
    expect(document.body.textContent ?? '').not.toContain('SHADOW_AUDIT_LOGIN_ACCOUNT');
  });
});

describe('the workspace nav groups its surfaces instead of listing them flat', () => {
  test('five groups are offered, and a surface inside one is not loose in the top row', async () => {
    await renderWorkspace();

    for (const group of ['Today', 'Progress', 'Learn', 'Schedule', 'SHADOW']) {
      expect(screen.getByRole('button', { name: group })).toBeTruthy();
    }
    // No Messages group (WO-N5-02, N5-02-Q1 A): the only question box is answered by SHADOW, so
    // no navigation suggests messaging a coach.
    expect(screen.queryByRole('button', { name: 'Messages' })).toBeNull();

    // Goals belongs to Progress. Until that group is open there is no Goals
    // button at all -- that is the difference between grouping the nav and
    // merely captioning it.
    expect(screen.queryByRole('button', { name: 'Goals' })).toBeNull();
  });

  test('SHADOW holds SHADOW Intel and Ask SHADOW, and Ask SHADOW is the same question box as before', async () => {
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'SHADOW' }));
    expect(screen.getByRole('button', { name: 'SHADOW Intel' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ask SHADOW' }));
    expect(screen.getByRole('heading', { name: 'Ask SHADOW' })).toBeTruthy();
  });

  test('Ask SHADOW, moved under SHADOW, still sends the question to SHADOW through the same route', async () => {
    await renderWorkspace();

    openTab('Ask SHADOW');
    fireEvent.change(screen.getByPlaceholderText('Type your question...'), { target: { value: 'How do I hold my guard?' } });
    // The nav tab and the form's submit button share the name; the submit is the one not marked current.
    const submit = screen.getAllByRole('button', { name: 'Ask SHADOW' }).find((button) => !button.hasAttribute('aria-current'));
    await act(async () => {
      fireEvent.click(submit!);
    });

    expect(postedTo('/api/pilot/athlete/chat').map((call) => call.body)).toEqual([{ message: 'How do I hold my guard?' }]);
    // HF2: the saved line says when a coach or the gym office can be alerted.
    expect(await screen.findByText(ASK_SHADOW_SENT_LINE)).toBeTruthy();
  });

  test('a surface is reachable through the group that owns it', async () => {
    await renderWorkspace();

    openTab('Goals');

    expect(screen.getByRole('button', { name: '+ New SMART Goal' })).toBeTruthy();
  });

  test('Today reports an un-checked-in athlete as not checked in', async () => {
    // No wellness check on record either: nothing today has been done.
    storedCheckIn = null;
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    expect(await screen.findByText('Training not started yet')).toBeTruthy();
  });

  // F-050. The athlete did the daily wellness check (the page says "Recorded
  // today", the Floor opens) and the chip under the tabs read "Not checked in
  // yet", which sounds like it did not count. It is about the training session.
  test('with the wellness check on record and no session open, Today says both, not "not checked in"', async () => {
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    expect(await screen.findByText("How you feel today is saved. Training not started yet.")).toBeTruthy();
    expect(screen.queryByText('Training not started yet')).toBeNull();
  });

  test('when the wellness read failed the rail claims nothing about it', async () => {
    checkInReadFails = true;
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    await waitFor(() => {
      expect(fetchCalls.some((call) => call.url.includes('/api/pilot/sessions/list'))).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText('Training not started yet')).toBeNull();
    expect(screen.queryByText(/How you feel today is saved/)).toBeNull();
  });

  test('while the wellness read is still loading the rail claims nothing', async () => {
    checkInReadPending = true;
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    await waitFor(() => {
      expect(fetchCalls.some((call) => call.url.includes('/api/pilot/sessions/list'))).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText('Training not started yet')).toBeNull();
    expect(screen.queryByText(/How you feel today is saved/)).toBeNull();
  });

  test('after check-out Today says checked out, with the time', async () => {
    // A session from today that check-out completed; its checked_out_at is
    // the check-out stamp, 61 minutes after the check-in so a label read off
    // created_at would show the wrong time. The gym day is taken from
    // created_at, so the row stays today's whatever the clock says.
    const checkedOut = new Date(Date.parse(OPEN_SESSION_CREATED_AT) + 61 * 60 * 1000);
    storedSessions = [openSessionRow({ completed_flag: true, checked_out_at: checkedOut.toISOString(), updated_at: checkedOut.toISOString() })];
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    expect(await screen.findByText(`Training ended ${formatGymStamp(checkedOut.toISOString())}`)).toBeTruthy();
    expect(screen.queryByText('Training not started yet')).toBeNull();
  });

  test('an auto-closed session shows its check-out time, not the later sweep time (28B-F1)', async () => {
    const checkedOut = new Date(Date.parse(OPEN_SESSION_CREATED_AT) + 40 * 60 * 1000);
    const sweep = new Date(checkedOut.getTime() + 5 * 60 * 60 * 1000);
    storedSessions = [openSessionRow({
      completed_flag: true,
      close_method: 'auto_inactivity',
      checked_out_at: checkedOut.toISOString(),
      updated_at: sweep.toISOString(),
    })];
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    // ENDTRAIN-1 (31A-F1): and it says the app closed it, in the coach's words.
    expect(await screen.findByText(`Training ended ${formatGymStamp(checkedOut.toISOString())}, closed by the app`)).toBeTruthy();
    expect(screen.queryByText(new RegExp(`Training ended ${formatGymStamp(sweep.toISOString())}`))).toBeNull();
  });

  test('a completed session with only updated_at shows no guessed time (28B-F1)', async () => {
    storedSessions = [openSessionRow({ completed_flag: true, updated_at: new Date(Date.parse(OPEN_SESSION_CREATED_AT) + 3600_000).toISOString() })];
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    expect(await screen.findByText('Training ended today')).toBeTruthy();
  });

  test('a check-out from a previous gym day is not counted as today', async () => {
    storedCheckIn = null;
    storedSessions = [openSessionRow({ completed_flag: true, created_at: STALE_CREATED_AT, updated_at: STALE_CREATED_AT })];
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    expect(await screen.findByText('Training not started yet')).toBeTruthy();
    expect(screen.queryByText(/^Training ended /)).toBeNull();
  });

  test('a checked-out session with no stamp still reads as checked out today', async () => {
    storedSessions = [openSessionRow({ completed_flag: true, updated_at: undefined })];
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    expect(await screen.findByText('Training ended today')).toBeTruthy();
    expect(screen.queryByText('Training not started yet')).toBeNull();
  });

  test('a failed session read does not tell the athlete they are not checked in', async () => {
    sessionListFails = true;
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    await waitFor(() => {
      expect(fetchCalls.some((call) => call.url.includes('/api/pilot/sessions/list'))).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText('Training not started yet')).toBeNull();
    expect(screen.queryByText(/^Checked (in|out) /)).toBeNull();
  });

  test('while the session read is loading the rail claims nothing', async () => {
    sessionListHangs = true;
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    await waitFor(() => {
      expect(fetchCalls.some((call) => call.url.includes('/api/pilot/sessions/list'))).toBe(true);
    });
    expect(screen.queryByText('Training not started yet')).toBeNull();
  });

  test('once the check-in is recorded Today stops saying it is missing', async () => {
    storedSessions = [openSessionRow()];
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    await waitFor(() => {
      expect(screen.queryByText('Training not started yet')).toBeNull();
    });
  });

  test('every group stays reachable without checking in first', async () => {
    // The gateway is an opening position, never a lock. An athlete who has not
    // checked in can still reach their own record, their schedule, and every
    // other group -- gating a minor's access to their own data behind a daily
    // action would be compulsion, which the engagement direction forbids.
    await renderWorkspace();

    openTab('Goals');
    expect(screen.getByRole('button', { name: '+ New SMART Goal' })).toBeTruthy();

    openTab('Rabbit Holes');
    expect(screen.getByRole('button', { name: 'Learn' })).toBeTruthy();
  });
});

describe('Today states the day back rather than offering a row of buttons', () => {
  test('an athlete who has not checked in is told so, and offered the one action', async () => {
    await renderWorkspace();

    expect(screen.getByText('Training has not started today.')).toBeTruthy();
    expect(corner().getByRole('button', { name: 'Start training' })).toBeTruthy();
  });

  test('Today offers no generated floor plan, because nothing generates one', async () => {
    // A-FIN-04. The "Your floor plan" card promised work "built for you when
    // you check in" -- the same three items for everyone, stored as if they
    // were somebody's plan. The Floor is the coach's work now, and Today
    // reaches it through the coach card below.
    await renderWorkspace();

    expect(screen.queryByText('Your floor plan')).toBeNull();
    expect(screen.queryByText('Built for you when you check in.')).toBeNull();
  });

  test('no recorded goals reads as none recorded, not as zero', async () => {
    storedGoals = [];
    await renderWorkspace();

    expect(await screen.findByText('No active goals recorded.')).toBeTruthy();
  });

  test('Start check-in performs the check-in instead of only navigating to it', async () => {
    // The Bio Check-In tab's fields are local state and persist nothing -- no
    // caller of /api/pilot/athlete/check-in exists in this app -- so a Today
    // action that merely navigated there would leave the athlete believing
    // they had checked in when no record was written. It calls the real
    // handler, the same one the Session Log's button calls.
    await renderWorkspace();

    fireEvent.click(corner().getByRole('button', { name: 'Start training' }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(postedTo('/api/pilot/sessions').length).toBeGreaterThan(0);
  });

  test('a checked-in athlete is told when, and is not asked to check in again', async () => {
    storedSessions = [openSessionRow()];
    await renderWorkspace();

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Start training' })).toBeNull();
    });
    expect(screen.queryByText('Training has not started today.')).toBeNull();
  });
});

describe('shipped features are not described to the athlete as unbuilt', () => {
  // The three cards these tests read moved from the foot of every tab to the
  // top of the Progress tabs (lane AS-8, Q6 A); the tests open Progress first.
  test('the film lane and progression are offered as working, not as coming', async () => {
    // Both pages read real routes -- /api/pilot/video/list and
    // /api/pilot/progression/gaps -- and were being advertised as "Not Built
    // Yet", one of them as "Nothing behind them works yet".
    await renderWorkspace();
    openTab('Goals');

    expect(screen.queryByText(/Video Analysis - Not Built Yet/)).toBeNull();
    expect(screen.queryByText(/Automatic Progress Tracking - Not Built Yet/)).toBeNull();
    expect(screen.queryByText(/Nothing behind them works yet/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Open My Film' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open My Progression' })).toBeTruthy();
  });

  test('the sparring log is reachable from the workspace, not only by typing the URL', async () => {
    // /athlete/dashboard/sparring had a real, tested, API-backed form and no
    // link to it anywhere in the app -- only buildingMap.ts's site search
    // knew it existed. This pins the fix, not just that a link renders: the
    // href has to be the real route.
    await renderWorkspace();
    openTab('Goals');

    const link = screen.getByRole('link', { name: 'Open Sparring Log' });
    expect(link).toBeTruthy();
    expect(link.getAttribute('href')).toBe('/athlete/dashboard/sparring');
  });

  test('the part that genuinely is not built is still said plainly', async () => {
    // Automatic technique scoring is PARKED by owner decision. Correcting the
    // stale copy must not quietly promise it.
    await renderWorkspace();
    openTab('Goals');

    expect(screen.getByText(/Nothing scores your technique automatically -- that part is not built/)).toBeTruthy();
  });
});

/* THE PROGRESS PAGES (lane AS-8, ATH-04; Overwatch Q6 A on #2020). Five
   cards in one open row at the top of each Progress tab: the three that sat in
   the collapsed "More in your workspace" at the foot of every tab, moved with
   the same words and links, and My Development Plan and Mental Skills, titled
   with their page titles. The disclosure is gone. Lane FLOORCARD (FC-1b) adds
   the sixth, Locker, the athlete's earned page (plan section 2). */
describe('the Progress tabs open with the six Progress pages', () => {
  const PAGES: Array<[string, string, string]> = [
    ['My Film', 'Open My Film', '/athlete/video-analysis'],
    ['My Progression', 'Open My Progression', '/athlete/progression-intelligence'],
    ['Sparring Log', 'Open Sparring Log', '/athlete/dashboard/sparring'],
    ['My Development Plan', 'Open My Development Plan', '/athlete/development-blocks'],
    ['Mental Skills', 'Open Mental Skills', '/athlete/mental-skills'],
    ['Locker', 'Open Locker', '/athlete/locker'],
  ];

  function progressRow(): HTMLElement | null {
    return document.querySelector<HTMLElement>('[data-progress-pages]');
  }

  test.each(['Goals', 'Attempts', 'Tracks'])('%s opens with all six cards, each titled and linked to its page', async (tab) => {
    await renderWorkspace();
    openTab(tab);

    const row = progressRow();
    expect(row).not.toBeNull();
    const cards = Array.from(row!.querySelectorAll('article'));
    expect(cards.map((card) => card.querySelector('p')?.textContent)).toEqual(PAGES.map(([title]) => title));
    for (const [title, label, href] of PAGES) {
      const card = cards.find((each) => each.querySelector('p')?.textContent === title)!;
      expect(within(card).getByRole('link', { name: label }).getAttribute('href')).toBe(href);
    }
    // Open, not behind a disclosure.
    expect(row!.closest('details')).toBeNull();
  });

  test('the new two cards are described in their pages\' own first sentence', async () => {
    await renderWorkspace();
    openTab('Goals');

    expect(screen.getByText('What your coach is working on with you over the next several weeks, in their words.')).toBeTruthy();
    expect(screen.getByText('Your self-talk cue and your imagery sessions.')).toBeTruthy();
    expect(screen.getByText('What you have earned here, and what earned it.')).toBeTruthy();
  });

  test('the row comes before the tab\'s own content', async () => {
    await renderWorkspace();
    openTab('Goals');

    const row = progressRow()!;
    const goalsHeading = screen.getByRole('button', { name: /HELP: SMART Goals/ });
    expect(row.compareDocumentPosition(goalsHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('no other group shows the row, and the foot disclosure is gone from every tab', async () => {
    await renderWorkspace();

    for (const tab of ['How I feel today', 'Dashboard', 'Floor', 'Drills', 'Rabbit Holes', 'Schedule', 'SHADOW Intel', 'Ask SHADOW']) {
      openTab(tab);
      expect(progressRow()).toBeNull();
      expect(screen.queryByText('More in your workspace')).toBeNull();
      expect(screen.queryByRole('link', { name: 'Open My Film' })).toBeNull();
    }
    openTab('Goals');
    expect(screen.queryByText('More in your workspace')).toBeNull();
    // One link per page: the cards are moved, not copied.
    for (const [, label] of PAGES) expect(screen.getAllByRole('link', { name: label })).toHaveLength(1);
  });
});

describe('the athlete question box does not imply a coach reads it', () => {
  test('it is named for what answers it, and offers no coach to pick', async () => {
    await renderWorkspace();

    openTab('Ask SHADOW');

    expect(screen.getByRole('heading', { name: 'Ask SHADOW' })).toBeTruthy();
    // The picker offered two hardcoded names and changed nothing about where
    // the message went.
    expect(screen.queryByLabelText('Coach')).toBeNull();
    expect(screen.queryByText(/Coach Jason \(Head Coach\)/)).toBeNull();
    expect(screen.queryByText(/Coach Danielle/)).toBeNull();
  });

  test('the SafeSport warning still states that no parent is copied', async () => {
    await renderWorkspace();

    openTab('Ask SHADOW');

    // HF2: it also says when a coach or the gym office can be alerted, in
    // place of "no coach is notified", which was false when a safety alert
    // was filed (askShadowWords.ts).
    expect(screen.getByText(/your parent is not automatically copied/)).toBeTruthy();
    expect(screen.getByText(/your coach or the gym office can get an alert; otherwise no coach sees it/)).toBeTruthy();
  });

  test('the Ask SHADOW help says an alert can reach a coach, and no old line remains', async () => {
    await renderWorkspace();

    openTab('Ask SHADOW');
    // The help panel opens closed.
    fireEvent.click(screen.getByRole('button', { name: /HELP: Ask SHADOW/ }));

    expect(screen.getByText(ASK_SHADOW_HELP_LINE)).toBeTruthy();
    expect(screen.queryByText(/does not reach a coach/)).toBeNull();
    expect(screen.queryByText(/No coach is notified/)).toBeNull();
  });
});

// The drills a coach assigned lived at /athlete/progression-intelligence,
// reachable from this workspace only through a collapsed <details> at the foot
// of the page. Today carries the count, and its door opens the Floor, which
// lists that work (A-FIN-04).
describe('Today shows the work a coach assigned', () => {
  test('open assignments are counted for the athlete the session names, and the card opens the floor', async () => {
    storedAssignments = [
      assignment({ assignment_id: 'as-1', status: 'assigned' }),
      assignment({ assignment_id: 'as-2', status: 'in_progress', drill_display_name: 'Slip drill' }),
      // Finished work is record, not today.
      assignment({ assignment_id: 'as-3', status: 'completed', drill_display_name: 'Old work' }),
    ];
    await renderWorkspace();

    expect(await screen.findByText('2 still to do.')).toBeTruthy();
    const asked = fetchCalls.find((call) => call.url.includes('/api/pilot/progression/assignments'));
    expect(asked?.url).toContain('athlete_id=ath_test');

    fireEvent.click(screen.getByRole('button', { name: 'Open the floor' }));
    expect(openSurface()).toBe('Floor');
    expect(screen.getByRole('heading', { level: 4, name: 'Slip drill' })).toBeTruthy();
  });

  test('no assignments reads as none recorded, not as zero', async () => {
    await renderWorkspace();

    expect(await screen.findByText('No assigned work recorded.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open the floor' })).toBeTruthy();
  });

  test('a failed read is reported as unavailable, never as no work assigned', async () => {
    assignmentsFail = true;
    await renderWorkspace();

    expect(await screen.findByText('Not available right now.')).toBeTruthy();
    expect(screen.queryByText('No assigned work recorded.')).toBeNull();
  });
});

// An issued workout template keeps its shape on the Floor (lane P7c,
// OD-2026-10-10-004 ruling 5). The Floor lists OPEN work only, so it draws the
// workout's open steps: a heading across the grid at the place of the first of
// them, a block name wherever the block changes, the steps in the coach's
// order, and beside each what the template says. jsdom proves the order and
// the words; it cannot show how this reads on a gym tablet.
describe('an issued workout keeps its shape on the Floor', () => {
  // Sent in the server's order, which is not the workout's: a piece of work in
  // no workout first, and another BETWEEN two of the workout's steps.
  const WORK = [
    assignment({ assignment_id: 'as-loose', drill_display_name: 'Shadowbox' }),
    assignment({ assignment_id: 'as-w3', drill_display_name: 'Body Sparring' }),
    assignment({ assignment_id: 'as-w1', drill_display_name: 'Skip Rope', duration_minutes: 5 }),
    assignment({ assignment_id: 'as-late', drill_display_name: 'Heavy Bag' }),
    assignment({ assignment_id: 'as-w2', drill_display_name: 'Jab Ladder', rep_count: 20, status: 'in_progress' }),
  ];

  // The ordinals are the coach's and have gaps; the steps arrive out of order.
  const WORKOUT = {
    issue_id: 'issue-1',
    athlete_id: 'athlete-001',
    template_name: 'Technical Tuesday',
    template_version: 2,
    issued_at: '2026-10-11T15:00:00.000Z',
    issued_by_name: 'Coach J Rivera',
    steps: [
      { ordinal: 7, block: 'main_work', scale_level: 'C', contact_level: 'controlled_sparring', coach_note: 'Two rounds.\nCoach watching.', assignment_id: 'as-w3' },
      { ordinal: 2, block: 'warmup', scale_level: 'A', contact_level: 'none', coach_note: 'Easy pace.', assignment_id: 'as-w1' },
      { ordinal: 5, block: 'main_work', scale_level: null, contact_level: 'light_technical', coach_note: null, assignment_id: 'as-w2' },
    ],
  };

  async function openFloorWith(work: Array<Record<string, unknown>>, workouts: unknown) {
    storedAssignments = work;
    storedWorkouts = workouts;
    await renderWorkspace();
    openTab('Floor');
  }

  /** The grid the Floor's work is drawn in, found from a piece of work on it. */
  async function floorGrid(title: string): Promise<HTMLElement> {
    const heading = await screen.findByRole('heading', { name: title });
    return heading.closest('div.grid') as HTMLElement;
  }

  /** Every heading on the grid, in document order, as "level: text". */
  const headings = (grid: HTMLElement) =>
    within(grid).getAllByRole('heading').map((heading) => `${heading.tagName.toLowerCase()}: ${heading.textContent}`);

  /** The step number each of the workout's drills carries; work in no workout has none. */
  const STEP_OF: Record<string, number> = { 'Skip Rope': 2, 'Jab Ladder': 5, 'Body Sparring': 7 };
  /** What a card's two links call its work: a step is named with its number. */
  const linkLabel = (title: string) => (STEP_OF[title] ? `Step ${STEP_OF[title]}, ${title}` : title);

  /** The card of one piece of work, found from its heading; it must hold that work's own "Do it" control. */
  function cardOf(grid: HTMLElement, title: string): HTMLElement {
    const card = within(grid).getByRole('heading', { name: title }).closest('div.mat-leather--raised') as HTMLElement;
    expect(within(card).getAllByRole('button', { name: /^Do it: / })).toHaveLength(1);
    expect(within(card).getByRole('button', { name: `Do it: ${linkLabel(title)}` })).toBeTruthy();
    return card;
  }

  /** The titles of the work cards whose PARENT is this element, in order. */
  const cardsDirectlyIn = (parent: Element) =>
    Array.from(parent.children)
      .filter((child) => child.classList.contains('mat-leather--raised'))
      .map((card) => within(card as HTMLElement).getByRole('heading').textContent);

  test('the workout is drawn once, whole, where the FIRST of its open steps stood: steps in the coach order, a block name wherever the block changes', async () => {
    await openFloorWith(WORK, [WORKOUT]);
    const grid = await floorGrid('Technical Tuesday');

    expect(headings(grid)).toEqual([
      // The server listed this work first; it stays first.
      'h4: Shadowbox',
      'h4: Technical Tuesday',
      'h5: Warm-up',
      'h6: Skip Rope',
      'h5: Main work',
      'h6: Jab Ladder',
      'h6: Body Sparring',
      // The work the server listed between two of the workout's steps is not
      // pulled into the workout: it follows it.
      'h4: Heavy Bag',
    ]);
    expect(within(grid).getAllByTestId('floor-issued-workout')).toHaveLength(1);
    expect(within(grid).getByTestId('floor-issued-workout').textContent).toBe('WorkoutTechnical Tuesday3 steps to do, in this order');
    // Five pieces of open work, five cards: none drawn twice, none dropped.
    expect(floorWorkTitles()).toEqual(['Shadowbox', 'Step 2, Skip Rope', 'Step 5, Jab Ladder', 'Step 7, Body Sparring', 'Heavy Bag']);
  });

  test('each step says its number and the contact level as written closed; the scale level when the coach set one open; never a step note', async () => {
    await openFloorWith(WORK, [WORKOUT]);
    const grid = await floorGrid('Technical Tuesday');

    expect(within(cardOf(grid, 'Skip Rope')).getByText('Step 2')).toBeTruthy();
    expect(within(cardOf(grid, 'Skip Rope')).getByText('Contact: No contact')).toBeTruthy();
    expect(within(cardOf(grid, 'Skip Rope')).queryByText('Scale: Easier (A)')).toBeNull();
    openFloorCard('Step 2, Skip Rope');
    expect(within(cardOf(grid, 'Skip Rope')).getByText('Scale: Easier (A)')).toBeTruthy();
    // A step note is written for coaches: the server sends an athlete none (STEPNOTE-1), and one sent anyway is not drawn.
    expect(cardOf(grid, 'Skip Rope').textContent).not.toContain('Easy pace.');
    // A level the coach left open is not shown and nothing stands in for it.
    openFloorCard('Step 5, Jab Ladder');
    expect(within(cardOf(grid, 'Jab Ladder')).getByText('Step 5')).toBeTruthy();
    expect(within(cardOf(grid, 'Jab Ladder')).getByText('Contact: Light technical contact')).toBeTruthy();
    expect(cardOf(grid, 'Jab Ladder').textContent).not.toMatch(/Scale:/);
    expect(within(cardOf(grid, 'Body Sparring')).getByText('Contact: Controlled sparring')).toBeTruthy();
    // Work that is a step of no workout carries no step lines at all.
    openFloorCard('Shadowbox');
    expect(cardOf(grid, 'Shadowbox').textContent).not.toMatch(/Step \d|Contact:|Scale:|Note:/);
  });

  test('the contact level is shown and nothing is said about it: a sparring step has no alert or badge, and is opened and logged like any other', async () => {
    await openFloorWith(WORK, [WORKOUT]);
    const grid = await floorGrid('Technical Tuesday');
    const sparring = cardOf(grid, 'Body Sparring');

    // Nothing on the grid is an alert, and the card carries no badge or tooltip.
    expect(within(grid).queryByRole('alert')).toBeNull();
    expect(sparring.querySelector('.alert, .badge, [title]')).toBeNull();
    // Its whole closed text: its step, its name, its contact level, the stop
    // rules line (this answer carries none, so it says they were not read),
    // and its two controls (RH-1).
    expect(sparring.textContent).toBe(
      'Step 7Body SparringContact: Controlled sparringThe stop rules for this drill, and whether it needs coach authorization, could not be read. Ask your coach how to run it.Do itFix it, scale it',
    );
    fireEvent.click(within(sparring).getByRole('button', { name: 'Fix it, scale it: Step 7, Body Sparring' }));
    expect(within(grid).queryByRole('alert')).toBeNull();
    expect(sparring.querySelector('.alert, .badge, [title]')).toBeNull();
    expect(within(sparring).getByRole('link', { name: 'Open drill: Step 7, Body Sparring' }).getAttribute('href'))
      .toBe('/athlete/progression-intelligence?assignment=as-w3&intent=instruction');
    expect(within(sparring).getByRole('link', { name: 'Log completion: Step 7, Body Sparring' }).getAttribute('href'))
      .toBe('/athlete/progression-intelligence?assignment=as-w3&intent=log');
  });

  test('two steps on the same drill are two links with two names; work in no workout is named as it always was', async () => {
    const twice = WORK.map((item) => (item.assignment_id === 'as-w2' ? { ...item, drill_display_name: 'Skip Rope' } : item));
    await openFloorWith(twice, [WORKOUT]);
    await floorGrid('Technical Tuesday');

    expect(floorWorkTitles()).toEqual(['Shadowbox', 'Step 2, Skip Rope', 'Step 5, Skip Rope', 'Step 7, Body Sparring', 'Heavy Bag']);
    for (const title of ['Shadowbox', 'Step 2, Skip Rope', 'Step 5, Skip Rope']) {
      openFloorCard(title);
      fireEvent.click(screen.getByRole('button', { name: `Fix it, scale it: ${title}` }));
    }
    expect(screen.getByRole('link', { name: 'Open drill: Step 2, Skip Rope' }).getAttribute('href')).toContain('assignment=as-w1&');
    expect(screen.getByRole('link', { name: 'Open drill: Step 5, Skip Rope' }).getAttribute('href')).toContain('assignment=as-w2&');
    expect(screen.getByRole('link', { name: 'Open drill: Shadowbox' })).toBeTruthy();
  });

  test('a step is still the work it always was: its status and its dose', async () => {
    await openFloorWith(WORK, [WORKOUT]);
    const grid = await floorGrid('Technical Tuesday');

    // Closed: the time or the reps. Open: the dose and the status, as before.
    expect(within(cardOf(grid, 'Skip Rope')).getByText('5 min')).toBeTruthy();
    const ladder = cardOf(grid, 'Jab Ladder');
    expect(within(ladder).getByText('20 reps')).toBeTruthy();
    openFloorCard('Step 5, Jab Ladder');
    expect(within(ladder).getByText('20')).toBeTruthy();
    expect(within(ladder).getByText('in progress')).toBeTruthy();
  });

  test('only OPEN steps are on the Floor, and the heading says how many of the workout that is', async () => {
    const work = WORK.map((item) => (item.assignment_id === 'as-w1' ? { ...item, status: 'completed' } : item));
    await openFloorWith(work, [WORKOUT]);
    const grid = await floorGrid('Technical Tuesday');

    expect(headings(grid)).toEqual([
      'h4: Shadowbox',
      'h4: Technical Tuesday',
      'h5: Main work',
      'h6: Jab Ladder',
      'h6: Body Sparring',
      'h4: Heavy Bag',
    ]);
    expect(within(grid).getByTestId('floor-issued-workout').textContent).toBe('WorkoutTechnical Tuesday2 of 3 steps still to do, in this order');
  });

  test('a workout with one step says "1 step"', async () => {
    await openFloorWith(WORK, [{ ...WORKOUT, steps: [WORKOUT.steps[1]] }]);
    const grid = await floorGrid('Technical Tuesday');

    expect(within(grid).getByTestId('floor-issued-workout').textContent).toBe('WorkoutTechnical Tuesday1 step to do, in this order');
  });

  test('a workout whose steps are all done is not on the Floor: no heading for it, and the rest is drawn as before', async () => {
    const allDone = WORK.map((item) => (String(item.assignment_id).startsWith('as-w') ? { ...item, status: 'completed' } : item));
    await openFloorWith(allDone, [WORKOUT]);
    const grid = await floorGrid('Shadowbox');

    expect(headings(grid)).toEqual(['h4: Shadowbox', 'h4: Heavy Bag']);
    expect(screen.queryByTestId('floor-issued-workout')).toBeNull();
    expect(screen.queryByText('Technical Tuesday')).toBeNull();
  });

  test('the workout stands where the first of its OPEN steps stood, not where a finished one did', async () => {
    // Its first two steps in the server's order are done; only Jab Ladder,
    // listed last, is open. So the workout is drawn there, after both pieces
    // of other work, and says one of its three steps is left.
    const work = WORK.map((item) => (['as-w3', 'as-w1'].includes(String(item.assignment_id)) ? { ...item, status: 'completed' } : item));
    await openFloorWith(work, [WORKOUT]);
    const grid = await floorGrid('Technical Tuesday');

    expect(headings(grid)).toEqual(['h4: Shadowbox', 'h4: Heavy Bag', 'h4: Technical Tuesday', 'h5: Main work', 'h6: Jab Ladder']);
    expect(within(grid).getByTestId('floor-issued-workout').textContent).toBe('WorkoutTechnical Tuesday1 of 3 steps still to do, in this order');
  });

  test('a workout is ONE panel across the grid: its name, its block names and its steps are inside it, and work in no workout is outside it', async () => {
    await openFloorWith(WORK, [WORKOUT]);
    const grid = await floorGrid('Technical Tuesday');
    const panel = within(grid).getByTestId('floor-issued-workout-panel');

    // The panel is a child of the grid, takes the whole row, and is the
    // leather ground its text is read against (not the room behind the grid).
    expect(panel.parentElement).toBe(grid);
    expect(panel.className.split(' ')).toEqual(expect.arrayContaining(['mat-leather', 'md:col-span-2']));
    // Inside it: the heading, both block names, and the three steps -- only those.
    expect(within(panel).getByTestId('floor-issued-workout')).toBeTruthy();
    expect(headings(panel)).toEqual(['h4: Technical Tuesday', 'h5: Warm-up', 'h6: Skip Rope', 'h5: Main work', 'h6: Jab Ladder', 'h6: Body Sparring']);
    expect(within(panel).getAllByRole('button', { name: /^Do it: / })).toHaveLength(3);
    // The work in no workout stands on the grid itself, before and after the
    // panel, so the panel's edge is where the workout ends.
    expect(cardsDirectlyIn(grid)).toEqual(['Shadowbox', 'Heavy Bag']);
    expect(Array.from(grid.children).indexOf(panel)).toBe(1);
    expect(grid.children).toHaveLength(3);
  });

  test('two workouts are two panels, each holding its own steps', async () => {
    const friday = {
      ...WORKOUT,
      issue_id: 'issue-2',
      template_name: 'Friday Rounds',
      steps: [{ ordinal: 1, block: 'main_work', scale_level: null, contact_level: 'none', coach_note: null, assignment_id: 'as-late' }],
    };
    await openFloorWith(WORK, [WORKOUT, friday]);
    const grid = await floorGrid('Technical Tuesday');
    const panels = within(grid).getAllByTestId('floor-issued-workout-panel');

    expect(panels.map((panel) => headings(panel))).toEqual([
      ['h4: Technical Tuesday', 'h5: Warm-up', 'h6: Skip Rope', 'h5: Main work', 'h6: Jab Ladder', 'h6: Body Sparring'],
      ['h4: Friday Rounds', 'h5: Main work', 'h6: Heavy Bag'],
    ]);
    expect(cardsDirectlyIn(grid)).toEqual(['Shadowbox']);
  });

  test('what the Floor does not draw cannot fail its load: a workout whose date or coach name is not text is still drawn', async () => {
    await openFloorWith(WORK, [{ ...WORKOUT, issued_at: null, issued_by_name: 5 }]);
    const grid = await floorGrid('Technical Tuesday');

    expect(within(grid).getAllByTestId('floor-issued-workout')).toHaveLength(1);
    expect(screen.queryByText("Could not load your coach's work")).toBeNull();
  });

  const NO_WORKOUTS: Array<[string, unknown]> = [
    ['an empty workouts list', []],
    ['no workouts key at all (an older server)', undefined],
  ];

  test.each(NO_WORKOUTS)('with %s the Floor is drawn as it always was, in the order the API returned', async (_label, workouts) => {
    await openFloorWith(WORK, workouts);
    const grid = await floorGrid('Shadowbox');

    expect(headings(grid)).toEqual(['h4: Shadowbox', 'h4: Body Sparring', 'h4: Skip Rope', 'h4: Heavy Bag', 'h4: Jab Ladder']);
    // Every card stands on the grid itself, named as it always was.
    expect(cardsDirectlyIn(grid)).toEqual(['Shadowbox', 'Body Sparring', 'Skip Rope', 'Heavy Bag', 'Jab Ladder']);
    expect(floorWorkTitles()).toEqual(['Shadowbox', 'Body Sparring', 'Skip Rope', 'Heavy Bag', 'Jab Ladder']);
    expect(screen.queryByTestId('floor-issued-workout-panel')).toBeNull();
    expect(screen.queryByTestId('floor-issued-workout')).toBeNull();
    expect(screen.queryByTestId('step-notes')).toBeNull();
    expect(screen.queryByText("Could not load your coach's work")).toBeNull();
  });

  const UNREADABLE: Array<[string, unknown]> = [
    ['not a list', { issue_id: 'issue-1' }],
    ['a workout with no name', [{ ...WORKOUT, template_name: null }]],
    ['a step with no block', [{ ...WORKOUT, steps: [{ ...WORKOUT.steps[0], block: undefined }] }]],
    ['a step whose contact level is missing', [{ ...WORKOUT, steps: [{ ...WORKOUT.steps[0], contact_level: null }] }]],
  ];

  test.each(UNREADABLE)('workouts the Floor cannot read (%s) are a failed load in its own words, never the steps drawn loose or an empty floor', async (_label, workouts) => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await openFloorWith(WORK, workouts);

    expect(await screen.findByText("Could not load your coach's work")).toBeTruthy();
    expect(screen.getByText('Your assigned work did not load.')).toBeTruthy();
    // What the reader refused is kept for the log; the screen says only its own words.
    expect(logged.mock.calls).toEqual([[{ event: 'athlete-floor-workouts-unreadable', error: expect.any(IssuedWorkoutsUnreadableError) }]]);
    logged.mockRestore();
    expect(screen.queryByText('Skip Rope')).toBeNull();
    expect(screen.queryByText('Shadowbox')).toBeNull();
    expect(screen.queryByText('No open work from your coach.')).toBeNull();

    // And Retry reads again and draws the workout once it can be read.
    storedWorkouts = [WORKOUT];
    fireEvent.click(screen.getByRole('button', { name: "Try loading your coach's work again" }));
    const grid = await floorGrid('Technical Tuesday');
    expect(within(grid).getAllByTestId('floor-issued-workout')).toHaveLength(1);
  });
});

// A-FIN-04: THE FLOOR IS THE WORK A COACH ASSIGNED. It used to be a plan this
// component generated at check-in -- 'Dynamic Warmup + Mobility', 'Technical
// Boxing Block', 'Cooldown + Session Journal', identical for every athlete --
// POSTed to /api/pilot/floor-plans and shown as the day's work. These pin the
// replacement: the coach's open rows, in the API's order, with the coach's
// dose or none; honest empty and failure states; links to the Progression
// page's own controls rather than copies of them; and nothing generated.
describe('the Floor is the work a coach assigned', () => {
  test('only open work is shown, in the order the API returned it', async () => {
    storedAssignments = [
      assignment({ assignment_id: 'as-2', status: 'in_progress', drill_display_name: 'Slip drill' }),
      assignment({ assignment_id: 'as-9', status: 'completed', drill_display_name: 'Finished work' }),
      assignment({ assignment_id: 'as-1', status: 'assigned', drill_display_name: 'Jab-cross on the bag' }),
      assignment({ assignment_id: 'as-7', status: 'cancelled', drill_display_name: 'Cancelled work' }),
      assignment({ assignment_id: 'as-8', status: 'incomplete', drill_display_name: 'Lapsed work' }),
    ];
    await renderWorkspace();
    openTab('Floor');

    await screen.findByRole('heading', { level: 4, name: 'Slip drill' });
    const titles = floorWorkTitles();
    // Not re-ranked: in_progress came first from the API, so it stays first.
    expect(titles).toEqual(['Slip drill', 'Jab-cross on the bag']);
    openFloorCard('Slip drill');
    openFloorCard('Jab-cross on the bag');
    expect(screen.getByText('in progress')).toBeTruthy();
    expect(screen.getByText('assigned')).toBeTruthy();
  });

  test('the dose and due date are the coach\'s, and an unset one is left out rather than filled', async () => {
    storedAssignments = [
      assignment({
        assignment_id: 'as-1',
        drill_display_name: 'Jab-cross on the bag',
        rep_count: 30,
        duration_minutes: 12,
        frequency_per_week: 3,
        due_date: '2026-09-25',
      }),
      assignment({ assignment_id: 'as-2', drill_display_name: 'Slip drill' }),
    ];
    await renderWorkspace();
    openTab('Floor');

    const dosed = (await screen.findByRole('heading', { level: 4, name: 'Jab-cross on the bag' })).closest('div.mat-leather--raised') as HTMLElement;
    // Closed: the time and the reps. Open: every figure the coach set (RH-1).
    expect(within(dosed).getByText('12 min · 30 reps')).toBeTruthy();
    expect(within(dosed).queryByText('3x/week')).toBeNull();
    openFloorCard('Jab-cross on the bag');
    openFloorCard('Slip drill');
    expect(within(dosed).getByText('30')).toBeTruthy();
    expect(within(dosed).getByText('12 min')).toBeTruthy();
    expect(within(dosed).getByText('3x/week')).toBeTruthy();
    expect(within(dosed).getByText('Due')).toBeTruthy();

    const bare = screen.getByRole('heading', { level: 4, name: 'Slip drill' }).closest('div.mat-leather--raised') as HTMLElement;
    for (const label of ['Reps', 'Duration', 'Frequency', 'Due']) {
      expect(within(bare).queryByText(label)).toBeNull();
    }
  });

  test('each card links to the Progression page\'s own opener and log form, carrying no copy of either', async () => {
    storedAssignments = [
      assignment({ assignment_id: 'as-1', drill_display_name: 'Jab-cross on the bag' }),
      // No drill behind it: nothing to open, but the work can still be logged.
      assignment({ assignment_id: 'as 2', drill_id: null, drill_display_name: 'Coach note work' }),
    ];
    await renderWorkspace();
    openTab('Floor');

    await screen.findByRole('button', { name: 'Do it: Jab-cross on the bag' });
    openFloorCard('Jab-cross on the bag');
    fireEvent.click(screen.getByRole('button', { name: 'Fix it, scale it: Jab-cross on the bag' }));
    openFloorCard('Coach note work');
    const open = await screen.findByRole('link', { name: 'Open drill: Jab-cross on the bag' });
    expect(open.getAttribute('href')).toBe('/athlete/progression-intelligence?assignment=as-1&intent=instruction');
    expect(screen.getByRole('link', { name: 'Log completion: Jab-cross on the bag' }).getAttribute('href'))
      .toBe('/athlete/progression-intelligence?assignment=as-1&intent=log');

    expect(screen.queryByRole('link', { name: 'Open drill: Coach note work' })).toBeNull();
    // The id is encoded, so it cannot smuggle a second parameter into the link.
    expect(screen.getByRole('link', { name: 'Log completion: Coach note work' }).getAttribute('href'))
      .toBe('/athlete/progression-intelligence?assignment=as%202&intent=log');

    // The Floor holds no log form and no completion control of its own.
    expect(screen.queryByRole('button', { name: 'Save log' })).toBeNull();
    expect(screen.queryByLabelText(/Reps completed/)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  test('no open work says so, and offers no check-in that would pretend to build some', async () => {
    storedAssignments = [assignment({ status: 'completed' })];
    await renderWorkspace();
    openTab('Floor');

    expect(await screen.findByText('No open work from your coach.')).toBeTruthy();
    expect(screen.queryByText(/Nothing on your floor yet/)).toBeNull();
    expect(screen.queryByText(/work gets built/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start training' })).toBeNull();
    // The history lives one link away.
    expect(screen.getByRole('link', { name: 'Open your progression' }).getAttribute('href'))
      .toBe('/athlete/progression-intelligence');
  });

  test('a failed read is reported, never drawn as an empty floor, and can be retried', async () => {
    assignmentsFail = true;
    await renderWorkspace();
    openTab('Floor');

    expect(await screen.findByText("Could not load your coach's work")).toBeTruthy();
    expect(screen.queryByText('No open work from your coach.')).toBeNull();

    assignmentsFail = false;
    storedAssignments = [assignment({ drill_display_name: 'Jab-cross on the bag' })];
    fireEvent.click(screen.getByRole('button', { name: "Try loading your coach's work again" }));
    expect(await screen.findByRole('heading', { level: 4, name: 'Jab-cross on the bag' })).toBeTruthy();
  });

  test('an account with no athlete record is told so, not left loading forever', async () => {
    // The read is never made without an athlete id, so "Loading your coach's
    // work..." would describe a request that is never going to happen.
    authenticated = false;
    await renderWorkspace();
    openTab('Floor');

    expect(await screen.findByText(/not linked to an athlete record, so there is no coach's work to show/)).toBeTruthy();
    expect(screen.queryByText(/Loading your coach's work/)).toBeNull();
    expect(screen.queryByText('No open work from your coach.')).toBeNull();
    expect(fetchCalls.some((call) => call.url.includes('/api/pilot/progression/assignments'))).toBe(false);
  });

  test('check-in generates nothing: no plan is read or written, and no synthetic work appears', async () => {
    await renderWorkspace();

    fireEvent.click(await startTrainingButton());
    await waitFor(() => expect(openSurface()).toBe('Floor'));

    expect(postedTo('/api/pilot/sessions')).toHaveLength(1);
    expect(floorPlanCalls()).toHaveLength(0);
    for (const generated of ['Dynamic Warmup + Mobility', 'Technical Boxing Block', 'Cooldown + Session Journal']) {
      expect(screen.queryByText(generated)).toBeNull();
    }
    expect(screen.getByText('No open work from your coach.')).toBeTruthy();
  });
});

// WO-N5-03 (#1465): every Floor card opens in place to show what its own row
// already carries -- what the drill is for and its coaching cues -- and
// nothing else. Cards open independently (N5-03-Q1 A); the two
// links stay usable either way; nothing new is read or written.
// Lane RH-1 (the owner's request of 2026-12-14; Overwatch GO on #2798): every
// Floor card starts closed and opens in place, level by level. Closed, it keeps
// what must never be hidden: the name, the time or reps, the contact level, the
// sign-off and the drill's own stop rules. "Do it" draws the dose, the row's own
// line and "Log completion" at once, and the library's text once its one read
// answers. The gym's rules and the re-warm line are said once, at the top.
describe('a Floor card starts closed and opens in place, level by level (RH-1)', () => {
  const REWARM = 'Re-warm before contact after twenty minutes idle.';
  const GYM_RULE = 'Stop the drill for any injury.';
  const LONG = `${'Keep the rear hand home and turn the hip through. '.repeat(40)}End of instruction.`;

  const lines = (overrides: Record<string, unknown> = {}) => ({
    contact_level: 'light_technical',
    requires_coach_authorization: false,
    stop_rules: ['Stop when the guard drops.'],
    readiness_at_top: false,
    scale_levels: [],
    level_three_text: true,
    ...overrides,
  });
  const top = (overrides: Record<string, unknown> = {}) => ({
    every_drill: [{ text: GYM_RULE, contact_levels: null }],
    before_contact: [{ text: REWARM, contact_levels: null, from_gym: false }],
    ...overrides,
  });

  /** The drill-instruction answer for an athlete, as the route sends it. */
  const libraryDrill = (assignmentId: string) => jsonResponse({
    assignment_id: assignmentId,
    assigned_by: 'Coach',
    state: 'available',
    audience: 'athlete',
    drill: {
      name: 'Jab Ladder',
      purpose: 'Library purpose.',
      setup: 'Partner holds one mitt.',
      execution: 'Step in behind the jab.\n\nBring the hand home.',
      contact_level: 'light_technical',
      requires_coach_authorization: false,
      cues: ['Library cue'],
      what_good_looks_like: 'Hand home before the next beat',
      what_bad_looks_like: 'Hand drops on the way back',
      common_errors: 'Pawing the jab',
      corrections: 'Slow the tempo',
      scale_levels: [
        { scale_level: 'A', is_starting_point: false, demand_description: 'Half pace, no partner.', constraint_applied: '', contact_level: 'none', coach_watch_point: '' },
        { scale_level: 'B', is_starting_point: true, demand_description: 'The drill as designed.', constraint_applied: '', contact_level: 'light_technical', coach_watch_point: '' },
      ],
      stop_rules: [
        { ordinal: 1, condition_text: 'Stop when the guard drops.', scope: 'drill_specific', rule_kind: 'safety', origin: 'drill' },
        { ordinal: 2, condition_text: REWARM, scope: 'universal', rule_kind: 'warmup_decay', origin: 'drill' },
      ],
      universal_stop_rules: [],
    },
  });

  const instructionReads = () => fetchCalls.filter((call) => call.url.includes('/api/pilot/progression/drill-instruction')).length;
  const doIt = (label: string) => screen.getByRole('button', { name: `Do it: ${label}` });
  const cardOf = (label: string) => doIt(label).closest('div.mat-leather--raised') as HTMLElement;
  const settle = () => act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  async function openFloorWith(work: Array<Record<string, unknown>>, closedCards: unknown, firstLabel = String(work[0].drill_display_name)) {
    storedAssignments = work;
    storedClosedCards = closedCards;
    await renderWorkspace();
    openTab('Floor');
    await screen.findByRole('button', { name: `Do it: ${firstLabel}` });
  }

  test('closed: the name, time and reps, contact, sign-off and its own stop rules; nothing else, and nothing read', async () => {
    await openFloorWith(
      [assignment({ drill_display_name: 'Jab Ladder', drill_display_description: 'Row focus.', duration_minutes: 12, rep_count: 30 })],
      { cards: { 'as-1': lines({ requires_coach_authorization: true }) }, top: top() },
    );
    const card = cardOf('Jab Ladder');
    expect(card.textContent).toBe(
      'Jab Ladder12 min · 30 repsContact: Light technical contactCoach authorization requiredStop rulesStop when the guard drops.Do itFix it, scale it',
    );
    expect(doIt('Jab Ladder').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Log completion: Jab Ladder' })).toBeNull();
    expect(instructionReads()).toBe(0);
  });

  // ALGO-IMPROVE slice 14a (#3005, 8299302130, point 4): the level a single drill was issued at may carry more contact
  // than the drill itself, and the lower one must not read as what this work is done at.
  const AT_C = { scale_levels: [{ level: 'C', is_starting_point: false, contact_level: 'controlled_sparring' }] };
  test('a drill issued at a level with more contact says that level\'s contact, and names the lower one as the drill\'s', async () => {
    // The gym's one rule covers the level's contact and not the drill's: it applies to this card.
    const atTheLevel = { text: 'Headgear on.', contact_levels: ['controlled_sparring'] };
    await openFloorWith(
      [assignment({ drill_display_name: 'Jab Ladder', demand_level: 'C' })],
      { cards: { 'as-1': lines({ contact_level: 'none', stop_rules: [], ...AT_C }) }, top: top({ every_drill: [atTheLevel], before_contact: [] }) },
    );
    const card = cardOf('Jab Ladder');
    expect(card.textContent).toContain("Jab LadderScale: Harder (C)Contact: Controlled sparringDrill's contact level: No contact");
    expect(card.textContent).toContain('No stop rules of its own. The ones at the top apply to it.');
    expect(within(card).queryByText('Contact: No contact')).toBeNull();
  });

  test('a drill issued at a level with LESS contact than its own says the level\'s first, and the higher one as the drill\'s', async () => {
    const atA = { scale_levels: [{ level: 'A', is_starting_point: false, contact_level: 'none' }] };
    instructionAnswer = async (id: string) => {
      const { drill, ...rest } = await libraryDrill(id).json();
      return jsonResponse({ ...rest, drill: { ...drill, contact_level: 'controlled_sparring', scale_levels: [{ ...LIBRARY_AT_C, scale_level: 'A', contact_level: 'none' }] } });
    };
    await openFloorWith([assignment({ drill_display_name: 'Jab Ladder', demand_level: 'A' })],
      { cards: { 'as-1': lines({ contact_level: 'controlled_sparring', ...atA }) }, top: top() });
    expect(cardOf('Jab Ladder').textContent).toContain("Jab LadderScale: Easier (A)Contact: No contactDrill's contact level: Controlled sparring");
    fireEvent.click(doIt('Jab Ladder'));
    const opened = (await within(cardOf('Jab Ladder')).findByText('Live rounds.')).closest('details') as HTMLDetailsElement;
    // The level says its own contact too, because it is not the drill's.
    expect(opened.querySelector('summary')?.textContent).toBe('Easier (A) · set for this drill · No contact');
  });

  const LIBRARY_AT_C = { scale_level: 'C', is_starting_point: false, demand_description: 'Live rounds.', constraint_applied: '', contact_level: 'controlled_sparring', coach_watch_point: '' };
  const withLevelC = async (id: string) => {
    const { drill, ...rest } = await libraryDrill(id).json();
    return jsonResponse({ ...rest, drill: { ...drill, scale_levels: [...drill.scale_levels, LIBRARY_AT_C] } });
  };
  test('a drill issued at a level: "Do it" opens that level, and never says a block chose it', async () => {
    instructionAnswer = withLevelC;
    await openFloorWith([assignment({ drill_display_name: 'Jab Ladder', demand_level: 'C' })], { cards: { 'as-1': lines(AT_C) }, top: top() });
    fireEvent.click(doIt('Jab Ladder'));
    const opened = (await within(cardOf('Jab Ladder')).findByText('Live rounds.')).closest('details') as HTMLDetailsElement;
    expect(opened.open).toBe(true);
    expect(opened.querySelector('summary')?.textContent).toBe('Harder (C) · set for this drill · Controlled sparring');
    expect(within(cardOf('Jab Ladder')).queryByText('Half pace, no partner.')).toBeNull();
    // Said once, on the card.
    expect(within(cardOf('Jab Ladder')).getAllByText('Scale: Harder (C)')).toHaveLength(1);
  });

  test('a drill issued at the only level it has offers no "Fix it, scale it": that level is the one "Do it" opens', async () => {
    const only = lines({ level_three_text: false, ...AT_C });
    await openFloorWith(
      [assignment({ drill_display_name: 'Jab Ladder', demand_level: 'C' }), assignment({ assignment_id: 'as-2', drill_display_name: 'Plain Ladder' })],
      { cards: { 'as-1': only, 'as-2': only }, top: top() },
    );
    expect(screen.queryByRole('button', { name: 'Fix it, scale it: Jab Ladder' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Fix it, scale it: Plain Ladder' })).toBeTruthy();
  });

  test.each([
    ['is the drill\'s own', { contact_level: 'controlled_sparring', ...AT_C }, 'Contact: Controlled sparring', "Drill's contact level"],
    ['is not known', { contact_level: 'none', scale_levels: [] }, "Drill's contact level: No contact", 'Contact: No contact'],
    ['is blank in the library', { contact_level: 'none', scale_levels: [{ ...AT_C.scale_levels[0], contact_level: '' }] },
      "Drill's contact level: No contact", 'Contact: No contact'],
  ])('a level whose contact %s: one line, and never one that is not so', async (_name, card, shown, absent) => {
    await openFloorWith([assignment({ drill_display_name: 'Jab Ladder', demand_level: 'C' })], { cards: { 'as-1': lines(card) }, top: top() });
    expect(cardOf('Jab Ladder').textContent).toContain(`Jab LadderScale: Harder (C)${shown}`);
    expect(cardOf('Jab Ladder').textContent).not.toContain(absent);
  });

  test('a workout\'s step keeps its own level, whatever its assignment says', async () => {
    storedWorkouts = [{
      issue_id: 'issue-1', athlete_id: 'ath_1', template_name: 'Technical Tuesday', template_version: 1, issued_at: '2026-10-11T15:00:00.000Z',
      issued_by_name: 'Coach', steps: [{ ordinal: 1, block: 'main_work', scale_level: null, contact_level: 'none', coach_note: null, assignment_id: 'as-1' }],
    }];
    instructionAnswer = withLevelC;
    await openFloorWith(
      [assignment({ drill_display_name: 'Jab Ladder', demand_level: 'C' })],
      { cards: { 'as-1': lines({ contact_level: 'none', ...AT_C }) }, top: top() }, 'Step 1, Jab Ladder',
    );
    expect(cardOf('Step 1, Jab Ladder').textContent).toContain('Contact: No contact');
    expect(cardOf('Step 1, Jab Ladder').textContent).not.toMatch(/Controlled sparring|Scale:/);
    fireEvent.click(doIt('Step 1, Jab Ladder'));
    // Its own level is none, so it opens where the drill starts.
    await within(cardOf('Step 1, Jab Ladder')).findByText('The drill as designed.');
    expect(cardOf('Step 1, Jab Ladder').textContent).not.toMatch(/Live rounds|Scale:|set for this drill|chosen for this block/);
  });

  test('a workout\'s step set at a level still says its block chose it', async () => {
    storedWorkouts = [{
      issue_id: 'issue-1', athlete_id: 'ath_1', template_name: 'Technical Tuesday', template_version: 1, issued_at: '2026-10-11T15:00:00.000Z',
      issued_by_name: 'Coach', steps: [{ ordinal: 1, block: 'main_work', scale_level: 'C', contact_level: 'controlled_sparring', coach_note: null, assignment_id: 'as-1' }],
    }];
    instructionAnswer = withLevelC;
    await openFloorWith([assignment({ drill_display_name: 'Jab Ladder' })], { cards: { 'as-1': lines(AT_C) }, top: top() }, 'Step 1, Jab Ladder');
    fireEvent.click(doIt('Step 1, Jab Ladder'));
    const opened = (await within(cardOf('Step 1, Jab Ladder')).findByText('Live rounds.')).closest('details') as HTMLDetailsElement;
    expect(opened.querySelector('summary')?.textContent).toBe('Harder (C) · chosen for this block · Controlled sparring');
  });

  test('"Do it" draws the dose, the row line and Log completion at once, the library text once read, and reads once', async () => {
    let answer: (response: Response) => void = () => {};
    instructionAnswer = () => new Promise<Response>((resolve) => { answer = resolve; });
    await openFloorWith(
      [assignment({ drill_display_name: 'Jab Ladder', drill_display_description: 'Row focus.', rep_count: 30 })],
      { cards: { 'as-1': lines() }, top: top() },
    );
    fireEvent.click(doIt('Jab Ladder'));
    // Before the read answers: what the row carries, and the log action.
    expect(screen.getByRole('link', { name: 'Log completion: Jab Ladder' }).getAttribute('href')).toBe(
      '/athlete/progression-intelligence?assignment=as-1&intent=log',
    );
    expect(within(cardOf('Jab Ladder')).getByText('Row focus.')).toBeTruthy();
    expect(within(cardOf('Jab Ladder')).getByText('Loading the drill…')).toBeTruthy();
    expect(instructionReads()).toBe(1);

    await act(async () => {
      answer(libraryDrill('as-1'));
      await Promise.resolve();
    });
    const card = cardOf('Jab Ladder');
    await within(card).findByText('Partner holds one mitt.');
    expect(within(card).queryByText('Loading the drill…')).toBeNull();
    // The row's own line wins over the library's (Overwatch change 8); the library's cues fill an empty row.
    expect(within(card).queryByText('Library purpose.')).toBeNull();
    expect(within(card).getByText('Library cue')).toBeTruthy();
    expect(within(card).getByText('Hand home before the next beat')).toBeTruthy();
    // The re-warm line is said once, above the cards, and not again on one.
    expect(within(card).queryByText(REWARM)).toBeNull();
    expect(screen.getAllByText(REWARM)).toHaveLength(1);
    // Level 3 is not drawn until it is asked for.
    expect(within(card).queryByText('Pawing the jab')).toBeNull();

    // Closing and opening again reads nothing new.
    fireEvent.click(doIt('Jab Ladder'));
    expect(within(cardOf('Jab Ladder')).queryByText('Partner holds one mitt.')).toBeNull();
    fireEvent.click(doIt('Jab Ladder'));
    expect(within(cardOf('Jab Ladder')).getByText('Partner holds one mitt.')).toBeTruthy();
    expect(instructionReads()).toBe(1);
  });

  test('"Fix it, scale it" opens errors, corrections, what to avoid and the other scale levels, and closing level 2 closes it', async () => {
    instructionAnswer = async (id) => libraryDrill(id);
    await openFloorWith([assignment({ drill_display_name: 'Jab Ladder' })], { cards: { 'as-1': lines() }, top: top() });
    const fix = screen.getByRole('button', { name: 'Fix it, scale it: Jab Ladder' });
    fireEvent.click(fix);
    expect(fix.getAttribute('aria-expanded')).toBe('true');
    expect(doIt('Jab Ladder').getAttribute('aria-expanded')).toBe('true');
    const card = cardOf('Jab Ladder');
    await within(card).findByText('Pawing the jab');
    expect(within(card).getByText('Slow the tempo')).toBeTruthy();
    expect(within(card).getByText('Hand drops on the way back')).toBeTruthy();
    expect(card.textContent).toContain('Half pace, no partner.');
    expect(screen.getByRole('link', { name: 'Open drill: Jab Ladder' }).getAttribute('href')).toBe(
      '/athlete/progression-intelligence?assignment=as-1&intent=instruction',
    );
    fireEvent.click(doIt('Jab Ladder'));
    expect(fix.getAttribute('aria-expanded')).toBe('false');
    expect(within(cardOf('Jab Ladder')).queryByText('Pawing the jab')).toBeNull();
  });

  test('a drill with nothing for level 3 offers no "Fix it, scale it", known before anything is read', async () => {
    await openFloorWith(
      [assignment({ drill_display_name: 'Bare Drill' })],
      { cards: { 'as-1': lines({ level_three_text: false, scale_levels: [] }) }, top: top() },
    );
    expect(screen.queryByRole('button', { name: /Fix it, scale it/ })).toBeNull();
    expect(instructionReads()).toBe(0);
  });

  test('the 29-drill case: its only rule is the re-warm line, so the card says the top applies and the top block says it once', async () => {
    await openFloorWith(
      [
        assignment({ assignment_id: 'as-a', drill_display_name: 'Conditioned Sparring' }),
        assignment({ assignment_id: 'as-b', drill_display_name: 'Partner Slips' }),
      ],
      {
        cards: {
          'as-a': lines({ stop_rules: [], readiness_at_top: true, contact_level: 'controlled_sparring', requires_coach_authorization: true }),
          'as-b': lines({ stop_rules: [], readiness_at_top: true }),
        },
        top: top({ every_drill: [] }),
      },
    );
    for (const name of ['Conditioned Sparring', 'Partner Slips']) {
      expect(within(cardOf(name)).getByText('No stop rules of its own. The ones at the top apply to it.')).toBeTruthy();
      expect(cardOf(name).textContent).not.toContain('No stop rules are recorded');
      expect(cardOf(name).textContent).not.toContain(REWARM);
    }
    const safety = screen.getByRole('region', { name: 'Safety' });
    expect(within(safety).getByText('Before contact or maximal effort')).toBeTruthy();
    expect(within(safety).getAllByText(REWARM)).toHaveLength(1);
    // Once in all: no step number beside it, and never under a drill's heading.
    expect(screen.getAllByText(REWARM)).toHaveLength(1);
    expect(safety.textContent).not.toMatch(/Step \d/);
  });

  test("a gym rule narrowed to some contact levels says which, at the top, readiness lines included", async () => {
    await openFloorWith(
      [assignment({ drill_display_name: 'Shadow Rounds' })],
      {
        cards: { 'as-1': lines({ stop_rules: [], contact_level: 'none' }) },
        top: {
          every_drill: [{ text: 'Stop sparring at a standing count.', contact_levels: ['controlled_sparring'] }],
          before_contact: [{ text: 'Re-warm before sparring after a long rest.', contact_levels: ['controlled_sparring'], from_gym: true }],
        },
      },
    );
    const safety = screen.getByRole('region', { name: 'Safety' });
    expect(within(safety).getByText('Stop sparring at a standing count. Only for: Controlled sparring.')).toBeTruthy();
    expect(within(safety).getByText('Re-warm before sparring after a long rest. Only for: Controlled sparring.')).toBeTruthy();
    // Neither covers a no-contact drill, so its card does not point at them.
    expect(within(cardOf('Shadow Rounds')).getByText('No stop rules are recorded for this drill.')).toBeTruthy();
  });

  test('a narrowed gym rule applies to a card when it covers the contact level the step was entered at, not only the drill\'s', async () => {
    const workout = (ordinal: number, contact: string, assignmentId: string, scale: string | null = null) => ({
      ordinal, block: 'main_work', scale_level: scale, contact_level: contact, coach_note: null, assignment_id: assignmentId,
    });
    storedWorkouts = [{
      issue_id: 'issue-1',
      athlete_id: 'athlete-001',
      template_name: 'Sparring Day',
      template_version: 1,
      issued_at: '2026-10-11T15:00:00.000Z',
      issued_by_name: 'Coach J Rivera',
      steps: [
        workout(1, 'controlled_sparring', 'as-s1'),
        workout(2, 'light_technical', 'as-s2', 'C'),
        workout(3, 'light_technical', 'as-s3'),
      ],
    }];
    const drill = lines({ stop_rules: [], contact_level: 'light_technical' });
    await openFloorWith(
      [
        assignment({ assignment_id: 'as-s1', drill_display_name: 'Entered Sparring' }),
        assignment({ assignment_id: 'as-s2', drill_display_name: 'Chosen Sparring' }),
        assignment({ assignment_id: 'as-s3', drill_display_name: 'Light Only' }),
      ],
      {
        cards: {
          'as-s1': drill,
          'as-s2': lines({ stop_rules: [], contact_level: 'light_technical', scale_levels: [{ level: 'C', is_starting_point: false, contact_level: 'controlled_sparring' }] }),
          'as-s3': drill,
        },
        top: { every_drill: [{ text: 'Stop sparring at a standing count.', contact_levels: ['controlled_sparring'] }], before_contact: [] },
      },
      'Step 1, Entered Sparring',
    );
    const card = (label: string) => screen.getByRole('button', { name: `Do it: ${label}` }).closest('div.mat-leather--raised') as HTMLElement;
    // The step's own level, as the coach entered it.
    expect(within(card('Step 1, Entered Sparring')).getByText('Contact: Controlled sparring')).toBeTruthy();
    expect(within(card('Step 1, Entered Sparring')).getByText('No stop rules of its own. The ones at the top apply to it.')).toBeTruthy();
    // The chosen scale level's.
    expect(within(card('Step 2, Chosen Sparring')).getByText('No stop rules of its own. The ones at the top apply to it.')).toBeTruthy();
    // No level the card shows is covered: DrillDetail's sentence.
    expect(within(card('Step 3, Light Only')).getByText('No stop rules are recorded for this drill.')).toBeTruthy();
  });

  test("a drill with no rule of its own and none at the top says DrillDetail's sentence", async () => {
    await openFloorWith(
      [assignment({ drill_display_name: 'Quiet Drill' })],
      { cards: { 'as-1': lines({ stop_rules: [] }) }, top: { every_drill: [], before_contact: [] } },
    );
    expect(within(cardOf('Quiet Drill')).getByText('No stop rules are recorded for this drill.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Safety' })).toBeNull();
  });

  test('an answer without the closed lines: each card says the rules and the sign-off are not known, and the top says so', async () => {
    await openFloorWith([assignment({ drill_display_name: 'Body Sparring' })], undefined);
    const card = cardOf('Body Sparring');
    expect(within(card).getByText(
      'The stop rules for this drill, and whether it needs coach authorization, could not be read. Ask your coach how to run it.',
    )).toBeTruthy();
    expect(screen.getByText('The stop rules for every drill could not be read.')).toBeTruthy();
    // Not known is never drawn as "not required" or "none".
    expect(screen.queryByText('Coach authorization required')).toBeNull();
    expect(card.textContent).not.toMatch(/No stop rules/);
    // Whether level 3 is empty is not known either: it is offered.
    expect(screen.getByRole('button', { name: 'Fix it, scale it: Body Sparring' })).toBeTruthy();
  });

  test("a Floor with only typed work still shows the gym's rule, and opening a typed card reads nothing", async () => {
    await openFloorWith(
      [assignment({ drill_id: null, drill_display_name: 'Typed Work', drill_display_description: '', drill_description: 'Three rounds as the coach wrote it.' })],
      { cards: {}, top: top({ before_contact: [] }) },
    );
    expect(within(screen.getByRole('region', { name: 'Safety' })).getByText(GYM_RULE)).toBeTruthy();
    // A typed card has no drill: no stop-rule sentence of its own, no library sentence.
    expect(cardOf('Typed Work').textContent).toBe('Typed WorkDo it');
    fireEvent.click(doIt('Typed Work'));
    expect(screen.getByText('Three rounds as the coach wrote it.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Log completion: Typed Work' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Open drill/ })).toBeNull();
    await settle();
    expect(instructionReads()).toBe(0);
  });

  test('a drill with no library instructions says so, without a reason, and reads nothing', async () => {
    await openFloorWith([assignment({ drill_display_name: 'Gym Drill' })], { cards: {}, top: top() });
    expect(within(cardOf('Gym Drill')).getByText(
      'There are no library instructions for this drill. Ask your coach how to run it.',
    )).toBeTruthy();
    fireEvent.click(doIt('Gym Drill'));
    await settle();
    expect(instructionReads()).toBe(0);
    expect(screen.getByRole('link', { name: 'Log completion: Gym Drill' })).toBeTruthy();
  });

  test('"Log completion" works while the drill read hangs', async () => {
    instructionAnswer = () => new Promise<Response>(() => {});
    await openFloorWith([assignment({ drill_display_name: 'Jab Ladder', drill_display_description: 'Row focus.' })], { cards: { 'as-1': lines() }, top: top() });
    fireEvent.click(doIt('Jab Ladder'));
    await settle();
    expect(screen.getByText('Loading the drill…')).toBeTruthy();
    const log = screen.getByRole('link', { name: 'Log completion: Jab Ladder' });
    expect(log.getAttribute('href')).toBe('/athlete/progression-intelligence?assignment=as-1&intent=log');
    expect(log.closest('[aria-busy="true"], [disabled]')).toBeNull();
  });

  test('a failed read says the drill did not load and offers Try again; the closed lines and the log action stay', async () => {
    let calls = 0;
    instructionAnswer = async (id) => {
      calls += 1;
      return calls === 1 ? jsonResponse({ error: 'unavailable' }, false) : libraryDrill(id);
    };
    await openFloorWith([assignment({ drill_display_name: 'Jab Ladder' })], { cards: { 'as-1': lines({ requires_coach_authorization: true }) }, top: top() });
    fireEvent.click(doIt('Jab Ladder'));
    const card = cardOf('Jab Ladder');
    await within(card).findByText('The drill did not load. Nothing about your assignment changed — try again in a minute.');
    expect(within(card).getByText('Coach authorization required')).toBeTruthy();
    expect(within(card).getByText('Stop when the guard drops.')).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Log completion: Jab Ladder' })).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Try again' }));
    await within(cardOf('Jab Ladder')).findByText('Partner holds one mitt.');
    expect(instructionReads()).toBe(2);
  });

  test('two cards open independently, each control a native button that keeps focus and points at its own level', async () => {
    instructionAnswer = async (id) => libraryDrill(id);
    await openFloorWith(
      [
        assignment({ assignment_id: 'as-a', drill_display_name: 'Jab Ladder', drill_display_description: 'First drill text.' }),
        assignment({ assignment_id: 'as-b', drill_display_name: 'Slip Line', drill_display_description: 'Second drill text.' }),
      ],
      { cards: { 'as-a': lines(), 'as-b': lines() }, top: top() },
    );
    const first = doIt('Jab Ladder');
    expect(first.tagName).toBe('BUTTON');
    expect(first.getAttribute('type')).toBe('button');
    first.focus();
    fireEvent.click(first);
    expect(document.activeElement).toBe(first);
    expect(screen.getByText('First drill text.')).toBeTruthy();
    expect(screen.queryByText('Second drill text.')).toBeNull();
    fireEvent.click(doIt('Slip Line'));
    expect(screen.getByText('First drill text.')).toBeTruthy();
    expect(screen.getByText('Second drill text.')).toBeTruthy();
    const [a, b] = ['Jab Ladder', 'Slip Line'].map((name) => doIt(name).getAttribute('aria-controls') ?? '');
    expect(a).not.toBe('');
    expect(a).not.toBe(b);
    expect(document.getElementById(a)?.textContent).toContain('First drill text.');
    fireEvent.click(first);
    expect(document.activeElement).toBe(first);
    expect(screen.queryByText('First drill text.')).toBeNull();
    expect(screen.getByText('Second drill text.')).toBeTruthy();
    await settle();
  });

  // jsdom cannot measure layout, so the class contract is the proof.
  test('a long row line is shown whole, not cut short, and long unbroken text wraps', async () => {
    const unbroken = `https://example.org/${'x'.repeat(300)}`;
    await openFloorWith([assignment({ drill_display_name: 'Jab Ladder', drill_display_description: `${LONG}\n${unbroken}` })], { cards: {}, top: top() });
    fireEvent.click(doIt('Jab Ladder'));
    const text = screen.getByText((_, element) => element?.tagName === 'P' && (element.textContent ?? '').startsWith('Keep the rear hand'));
    expect(text.textContent).toBe(`${LONG}\n${unbroken}`);
    const card = cardOf('Jab Ladder');
    const level = document.getElementById(doIt('Jab Ladder').getAttribute('aria-controls') ?? '') as HTMLElement;
    for (const element of [text, level, card]) {
      expect(element.className).not.toMatch(/truncate|line-clamp|overflow-hidden|max-h-/);
    }
    expect(level.className).toContain('[overflow-wrap:anywhere]');
    expect(card.className).toContain('min-w-0');
  });

  test('two steps on the same drill each name their own controls', async () => {
    storedWorkouts = [{
      issue_id: 'issue-1',
      athlete_id: 'athlete-001',
      template_name: 'Technical Tuesday',
      template_version: 1,
      issued_at: '2026-10-11T15:00:00.000Z',
      issued_by_name: 'Coach J Rivera',
      steps: [
        { ordinal: 1, block: 'main_work', scale_level: null, contact_level: 'none', coach_note: null, assignment_id: 'as-s1' },
        { ordinal: 2, block: 'main_work', scale_level: null, contact_level: 'none', coach_note: null, assignment_id: 'as-s2' },
      ],
    }];
    await openFloorWith(
      [
        assignment({ assignment_id: 'as-s1', drill_display_name: 'Jab Ladder', drill_display_description: 'First step text.' }),
        assignment({ assignment_id: 'as-s2', drill_display_name: 'Jab Ladder', drill_display_description: 'Second step text.' }),
      ],
      { cards: {}, top: top() },
      'Step 1, Jab Ladder',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Do it: Step 2, Jab Ladder' }));
    expect(screen.getByText('Second step text.')).toBeTruthy();
    expect(screen.queryByText('First step text.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Do it: Step 1, Jab Ladder' }).getAttribute('aria-expanded')).toBe('false');
  });

  test('a step whose contact differs from the drill and the chosen scale level shows each, named', async () => {
    storedWorkouts = [{
      issue_id: 'issue-1',
      athlete_id: 'athlete-001',
      template_name: 'Technical Tuesday',
      template_version: 1,
      issued_at: '2026-10-11T15:00:00.000Z',
      issued_by_name: 'Coach J Rivera',
      steps: [{ ordinal: 1, block: 'main_work', scale_level: 'A', contact_level: 'none', coach_note: null, assignment_id: 'as-1' }],
    }];
    await openFloorWith([assignment({ drill_display_name: 'Jab Ladder' })], {
      cards: { 'as-1': lines({ contact_level: 'light_technical', scale_levels: [{ level: 'A', is_starting_point: false, contact_level: 'controlled_sparring' }] }) },
      top: top(),
    }, 'Step 1, Jab Ladder');
    const card = screen.getByRole('button', { name: 'Do it: Step 1, Jab Ladder' }).closest('div.mat-leather--raised') as HTMLElement;
    expect(within(card).getByText('Contact: No contact')).toBeTruthy();
    expect(within(card).getByText("Drill's contact level: Light technical contact")).toBeTruthy();
    expect(within(card).getByText('Contact at Easier (A): Controlled sparring')).toBeTruthy();
  });

  test('a drill read that answers with nothing to open says so in level 2, never a drill with nothing written', async () => {
    // The default answer: state 'unavailable'.
    await openFloorWith([assignment({ drill_display_name: 'Jab Ladder' })], { cards: { 'as-1': lines() }, top: top() });
    fireEvent.click(doIt('Jab Ladder'));
    await within(cardOf('Jab Ladder')).findByText('There are no library instructions for this drill. Ask your coach how to run it.');
    expect(screen.getByRole('link', { name: 'Log completion: Jab Ladder' })).toBeTruthy();
  });

  test('lines not read, drill read answered: level 2 says the sign-off and the stop rules the closed card could not', async () => {
    instructionAnswer = async (id) => {
      const answer = await libraryDrill(id).json() as { drill: Record<string, unknown> };
      return jsonResponse({ ...answer, drill: { ...answer.drill, requires_coach_authorization: true, universal_stop_rules: [{ ordinal: 1, condition_text: GYM_RULE, rule_kind: 'safety', origin: 'universal' }] } });
    };
    await openFloorWith([assignment({ drill_display_name: 'Jab Ladder' })], undefined);
    expect(screen.queryByText('Coach authorization required')).toBeNull();
    fireEvent.click(doIt('Jab Ladder'));
    const card = cardOf('Jab Ladder');
    await within(card).findByText('Coach authorization required');
    expect(within(card).getByText('Stop when the guard drops.')).toBeTruthy();
    expect(within(card).getByText(GYM_RULE)).toBeTruthy();
    // The re-warm line is a readiness line: under its own heading, not with the stop rules.
    expect(within(card).getAllByText(REWARM)).toHaveLength(1);
  });

  test('a card stays open, and is not read again, while the list reads itself again on a return', async () => {
    instructionAnswer = async (id) => libraryDrill(id);
    await openFloorWith([assignment({ drill_display_name: 'Jab Ladder', drill_display_description: 'Row focus.' })], { cards: { 'as-1': lines() }, top: top() });
    fireEvent.click(doIt('Jab Ladder'));
    await within(cardOf('Jab Ladder')).findByText('Partner holds one mitt.');
    const listReads = () => fetchCalls.filter((call) => call.url.includes('/api/pilot/progression/assignments')).length;
    const before = listReads();
    storedAssignments = [assignment({ drill_display_name: 'Jab Ladder', drill_display_description: 'Row focus.', completion_percentage: 40, status: 'in_progress' })];
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(listReads()).toBeGreaterThan(before), { timeout: 3000 });
    await settle();
    expect(doIt('Jab Ladder').getAttribute('aria-expanded')).toBe('true');
    expect(within(cardOf('Jab Ladder')).getByText('Partner holds one mitt.')).toBeTruthy();
    expect(within(cardOf('Jab Ladder')).getByText('in progress')).toBeTruthy();
    expect(instructionReads()).toBe(1);
  });

  test('out to Progress, log, back: the card is still open; another athlete or a sign-out opens nothing', async () => {
    instructionAnswer = async (id) => libraryDrill(id);
    await openFloorWith([assignment({ drill_display_name: 'Jab Ladder', drill_display_description: 'Row focus.' })], { cards: { 'as-1': lines() }, top: top() });
    fireEvent.click(screen.getByRole('button', { name: 'Fix it, scale it: Jab Ladder' }));
    await within(cardOf('Jab Ladder')).findByText('Pawing the jab');
    // "Log completion" is a link to the Progress page: the workspace is taken down.
    expect(screen.getByRole('link', { name: 'Log completion: Jab Ladder' }).getAttribute('href')).toContain('intent=log');
    const stored = JSON.parse(window.sessionStorage.getItem('ppbf.athlete.openWorkCards') ?? 'null') as { athleteId: string; open: Record<string, number> };
    expect(stored.open).toEqual({ 'as-1': 3 });
    // Ids and levels only: nothing about the work.
    expect(JSON.stringify(stored)).not.toMatch(/Jab|Row focus|guard/);
    cleanup();

    // Logged on the Progress page: the row now says so. Back to the Floor.
    storedAssignments = [assignment({ drill_display_name: 'Jab Ladder', drill_display_description: 'Row focus.', status: 'in_progress', completion_percentage: 50 })];
    await renderWorkspace();
    openTab('Floor');
    const again = await screen.findByRole('button', { name: 'Do it: Jab Ladder' });
    expect(again.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Fix it, scale it: Jab Ladder' }).getAttribute('aria-expanded')).toBe('true');
    await within(cardOf('Jab Ladder')).findByText('Pawing the jab');
    cleanup();

    // Kept for another athlete: opens nothing here.
    window.sessionStorage.setItem('ppbf.athlete.openWorkCards', JSON.stringify({ athleteId: 'someone-else', open: { 'as-1': 3 } }));
    await renderWorkspace();
    openTab('Floor');
    expect((await screen.findByRole('button', { name: 'Do it: Jab Ladder' })).getAttribute('aria-expanded')).toBe('false');
    cleanup();

    // Signing out forgets it.
    window.sessionStorage.setItem('ppbf.athlete.openWorkCards', JSON.stringify({ athleteId: stored.athleteId, open: { 'as-1': 3 } }));
    clearRoleSession();
    expect(window.sessionStorage.getItem('ppbf.athlete.openWorkCards')).toBeNull();
  });
});

// The summary tile used to say "Tasks Due" over a bare number. Two claims no
// source supported: nothing reads a due date (the Floor shows every open row,
// deliberately, with no "due" window), and a read still in flight or one that
// failed rendered as 0 -- "your coach set you nothing", said about a request
// that had not answered. Only a successful read may show a number.
describe('the summary tile counts open coach work, and only a read that answered shows a number', () => {
  function summaryTile(): HTMLElement {
    return screen.getByText('Open Coach Work').parentElement as HTMLElement;
  }

  test('a successful read with nothing open shows a real 0', async () => {
    storedAssignments = [assignment({ status: 'completed' })];
    await renderWorkspace();

    await waitFor(() => expect(within(summaryTile()).getByText('0')).toBeTruthy());
  });

  test('a successful read shows the open count -- open rows only', async () => {
    storedAssignments = [
      assignment({ assignment_id: 'as-1', status: 'assigned' }),
      assignment({ assignment_id: 'as-2', status: 'in_progress' }),
      assignment({ assignment_id: 'as-3', status: 'completed' }),
      assignment({ assignment_id: 'as-4', status: 'cancelled' }),
    ];
    await renderWorkspace();

    await waitFor(() => expect(within(summaryTile()).getByText('2')).toBeTruthy());
  });

  test('a read still in flight says so, and is not 0', async () => {
    assignmentsPending = true;
    await renderWorkspace();

    expect(within(summaryTile()).getByText('Checking...')).toBeTruthy();
    expect(within(summaryTile()).queryByText('0')).toBeNull();
  });

  test('a failed read says unavailable, and is not 0', async () => {
    assignmentsFail = true;
    await renderWorkspace();

    await waitFor(() => expect(within(summaryTile()).getByText('Unavailable')).toBeTruthy());
    expect(within(summaryTile()).queryByText('0')).toBeNull();
  });

  test('an account with no athlete record is unavailable, not 0', async () => {
    authenticated = false;
    await renderWorkspace();

    await waitFor(() => expect(within(summaryTile()).getByText('Unavailable')).toBeTruthy());
    expect(within(summaryTile()).queryByText('0')).toBeNull();
  });

  test('nothing on the summary claims work is due', async () => {
    storedAssignments = [assignment({ due_date: '2026-09-25' })];
    await renderWorkspace();

    await waitFor(() => expect(within(summaryTile()).getByText('1')).toBeTruthy());
    expect(screen.queryByText('Tasks Due')).toBeNull();
    expect(screen.queryByText(/tasks due/i)).toBeNull();
  });
});

// Where a check-in takes the athlete. It used to jump to the Floor before the
// session was even sent -- so a refused check-in left the athlete on a floor,
// and one made before the day's wellness check landed them on a locked one.
describe('a session check-in goes where the day actually is', () => {
  test('stored, with wellness recorded: straight to the floor', async () => {
    await renderWorkspace();

    fireEvent.click(await startTrainingButton());

    await waitFor(() => expect(openSurface()).toBe('Floor'));
    expect(screen.getByText("Training started. Your coach's work is on your floor.")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Go to How I feel today' })).toBeNull();
  });

  test('stored, with no wellness check yet: to Wellness, which is what opens the floor', async () => {
    storedCheckIn = null;
    await renderWorkspace();

    fireEvent.click(await startTrainingButton());

    await waitFor(() => expect(openSurface()).toBe('How I feel today'));
    expect(screen.getByText('Training started. Say how you feel today next -- it opens your floor.')).toBeTruthy();
  });

  // F-042: the line is about the whole visit, so it stays on every tab. Once
  // the wellness check is recorded it stopped being true and used to stay.
  test('once the wellness check is recorded, the line no longer says to do it next', async () => {
    storedCheckIn = null;
    await renderWorkspace();

    fireEvent.click(await startTrainingButton());
    await waitFor(() => expect(openSurface()).toBe('How I feel today'));

    fireEvent.click(await formAtSave());
    await waitFor(() => expect(postedTo('/api/pilot/athlete/check-in').length).toBe(1));

    expect(await screen.findByText("Training started. Your coach's work is on your floor.")).toBeTruthy();
    expect(screen.queryByText(/Say how you feel today next/)).toBeNull();
  });

  test('a dropped connection on Start training says it is not known, never the browser text and never "nothing was saved"', async () => {
    sessionCreateDrops = true;
    await renderWorkspace();

    fireEvent.click(await startTrainingButton());

    expect(await screen.findByText(/The connection dropped, and the screen checked again: training did not start\./)).toBeTruthy();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    expect(screen.queryByText(/Nothing was saved, so there is no training to end/)).toBeNull();
  });

  test('a dropped connection where the start had landed says it saved, and does not offer a second start', async () => {
    sessionCreateDrops = true;
    sessionCreateLandsThenDrops = true;
    await renderWorkspace();

    fireEvent.click(await startTrainingButton());

    expect(await screen.findByText(/The connection dropped, and the screen checked again: your training start saved\./)).toBeTruthy();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
  });

  test('a dropped connection and a re-read that fails too says could not check, and never "nothing was saved"', async () => {
    sessionCreateDrops = true;
    sessionListFailsAfterDrop = true;
    await renderWorkspace();

    fireEvent.click(await startTrainingButton());

    expect(await screen.findByText(/It is not known whether training started, and the screen could not check\./)).toBeTruthy();
    expect(screen.queryByText(/Nothing was saved, so there is no training to end/)).toBeNull();
  });

  test('refused: the athlete stays where they pressed it, and is told nothing was saved', async () => {
    sessionCreateFails = true;
    await renderWorkspace();

    fireEvent.click(await startTrainingButton());

    expect(await screen.findByText(/Nothing was saved, so there is no training to end/)).toBeTruthy();
    expect(openSurface()).toBe('Dashboard');
  });
});

/* ONE START, ONE SESSION (P3, OD-2026-11-19-009 "Failed saves"; lane SAVEFAIL-P3).
   The session id is the start's key: the sessions route answers a POST of an id
   it already holds by writing that row again, never a second session. So a press
   after a start whose outcome is not known sends the same start again (the same
   id and gym day), after reading the athlete's sessions: a start they list has
   landed and is not sent again, because the route would write it over that
   session, closed or not; and while they cannot be read, nothing is sent. A
   start known to have landed, or a new gym day, makes the next one new. The old screen made a fresh id on every press: the cases
   that press again after an unknown outcome fail on it; the others pin when a
   kept start ends. */
describe('one Start training, one session (P3, lane SAVEFAIL-P3)', () => {
  /** The sessions POSTed so far, in order. */
  const starts = () => postedTo('/api/pilot/sessions').map((call) => call.body);
  /** My Corner's existing line for sessions that could not be read. */
  const COULD_NOT_TELL = 'Could not tell whether your training has started. Try again before you start a second time.';

  /** Two presses inside one millisecond would share an id by accident; this keeps every Date.now() distinct. */
  function distinctClock(): jest.SpyInstance {
    const realNow = Date.now.bind(Date);
    let tick = 0;
    return jest.spyOn(Date, 'now').mockImplementation(() => realNow() + (tick += 1));
  }

  test('a press after a lost answer the screen could not check sends nothing until the sessions can be read, then the same start; once it saved, the next start is a new session', async () => {
    const clock = distinctClock();
    try {
      sessionCreateDrops = true;
      sessionListFailsAfterDrop = true;
      await renderWorkspace();

      fireEvent.click(await startTrainingButton());
      expect(await screen.findByText(/It is not known whether training started, and the screen could not check\./)).toBeTruthy();

      // The sessions still cannot be read: nothing is sent, and My Corner says
      // so the way it does when the sessions cannot be read on load.
      sessionCreateDrops = false;
      fireEvent.click(await startTrainingButton());
      const corner = await screen.findByRole('region', { name: 'My Corner' });
      expect(await within(corner).findByText(COULD_NOT_TELL)).toBeTruthy();
      expect(within(corner).queryByRole('button', { name: 'Start training' })).toBeNull();
      expect(starts()).toHaveLength(1);

      // Read again, and the start is not there: the next press sends the same start.
      sessionListFailsAfterDrop = false;
      fireEvent.click(within(corner).getByRole('button', { name: 'Try again' }));
      fireEvent.click(await startTrainingButton());
      await waitFor(() => expect(openSurface()).toBe('Floor'));
      expect(starts()).toHaveLength(2);
      expect(starts()[1].session_id).toBe(starts()[0].session_id);
      expect(starts()[1].date).toBe(starts()[0].date);

      // Saved and ended: the next Start training is a new session.
      openTab('Dashboard');
      await openEndTraining();
      fireEvent.click(screen.getByRole('button', { name: 'End training' }));
      await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));
      fireEvent.click(await startTrainingButton());
      await waitFor(() => expect(starts()).toHaveLength(3));
      expect(starts()[2].session_id).not.toBe(starts()[0].session_id);
    } finally {
      clock.mockRestore();
    }
  });

  test('after the re-read found no start, and after a refusal, the next press still sends the same session id', async () => {
    const clock = distinctClock();
    try {
      sessionCreateDrops = true;
      await renderWorkspace();

      fireEvent.click(await startTrainingButton());
      expect(await screen.findByText(/The connection dropped, and the screen checked again: training did not start\./)).toBeTruthy();

      // The first send may still be on its way: the next press is the same start.
      sessionCreateDrops = false;
      sessionCreateFails = true;
      fireEvent.click(await startTrainingButton());
      expect(await screen.findByText(/Nothing was saved, so there is no training to end/)).toBeTruthy();

      // A refusal is an answer, but a server error can follow a write that landed.
      sessionCreateFails = false;
      fireEvent.click(await startTrainingButton());
      await waitFor(() => expect(openSurface()).toBe('Floor'));
      expect(starts()).toHaveLength(3);
      expect(starts().map((body) => body.session_id)).toEqual(Array(3).fill(starts()[0].session_id));
    } finally {
      clock.mockRestore();
    }
  });

  test('the re-read finding the start saved ends it: once that session is ended, the next start is a new session', async () => {
    const clock = distinctClock();
    try {
      sessionCreateDrops = true;
      sessionCreateLandsThenDrops = true;
      await renderWorkspace();

      fireEvent.click(await startTrainingButton());
      expect(await screen.findByText(/The connection dropped, and the screen checked again: your training start saved\./)).toBeTruthy();

      sessionCreateDrops = false;
      sessionCreateLandsThenDrops = false;
      persistSessionUpdates = true;
      await openEndTraining();
      fireEvent.click(screen.getByRole('button', { name: 'End training' }));
      await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));
      fireEvent.click(await startTrainingButton());
      await waitFor(() => expect(starts()).toHaveLength(2));
      expect(starts()[1].session_id).not.toBe(starts()[0].session_id);
    } finally {
      clock.mockRestore();
    }
  });

  test('a kept start that landed and was closed since is not sent again: the press is answered with it, and the next start is new', async () => {
    const clock = distinctClock();
    try {
      sessionCreateDrops = true;
      sessionCreateLandsThenDrops = true;
      sessionListFailsAfterDrop = true;
      await renderWorkspace();

      fireEvent.click(await startTrainingButton());
      expect(await screen.findByText(/It is not known whether training started, and the screen could not check\./)).toBeTruthy();
      expect(starts()).toHaveLength(1);

      // Meanwhile the session closed (the inactivity sweep, or End training elsewhere).
      sessionCreateDrops = false;
      sessionCreateLandsThenDrops = false;
      sessionListFailsAfterDrop = false;
      storedSessions = storedSessions.map((row) => ({ ...row, completed_flag: true, rpe: '6', notes: 'Shared from my phone.' }));
      fireEvent.click(await startTrainingButton());
      expect(await screen.findByText(/The connection dropped, and the screen checked again: your training start saved\./)).toBeTruthy();
      expect(starts()).toHaveLength(1);

      fireEvent.click(await startTrainingButton());
      await waitFor(() => expect(starts()).toHaveLength(2));
      expect(starts()[1].session_id).not.toBe(starts()[0].session_id);
    } finally {
      clock.mockRestore();
    }
  });

  test('a kept start is not sent while the sessions cannot be read, so a session closed since is not opened again; once read, the next start is new', async () => {
    const clock = distinctClock();
    try {
      sessionCreateDrops = true;
      sessionCreateLandsThenDrops = true;
      sessionListFailsAfterDrop = true;
      await renderWorkspace();

      fireEvent.click(await startTrainingButton());
      expect(await screen.findByText(/It is not known whether training started, and the screen could not check\./)).toBeTruthy();

      // Meanwhile the session closed (the inactivity sweep, or End training
      // elsewhere), and the sessions still cannot be read. The route would
      // write a re-sent start over it: open again, its effort and note gone.
      sessionCreateDrops = false;
      sessionCreateLandsThenDrops = false;
      storedSessions = storedSessions.map((row) => ({ ...row, completed_flag: true, rpe: '6', notes: 'Shared from my phone.' }));
      fireEvent.click(await startTrainingButton());
      const corner = await screen.findByRole('region', { name: 'My Corner' });
      expect(await within(corner).findByText(COULD_NOT_TELL)).toBeTruthy();
      expect(starts()).toHaveLength(1);

      // Read again: the start is listed, so it is over, and the next press is a new session.
      sessionListFailsAfterDrop = false;
      fireEvent.click(within(corner).getByRole('button', { name: 'Try again' }));
      fireEvent.click(await startTrainingButton());
      await waitFor(() => expect(starts()).toHaveLength(2));
      expect(starts()[1].session_id).not.toBe(starts()[0].session_id);
    } finally {
      clock.mockRestore();
    }
  });

  test('a repeat the route refuses as already there is answered with that start, never with "nothing was saved"', async () => {
    const clock = distinctClock();
    try {
      sessionCreateDrops = true;
      await renderWorkspace();

      fireEvent.click(await startTrainingButton());
      expect(await screen.findByText(/The connection dropped, and the screen checked again: training did not start\./)).toBeTruthy();

      // The first send lands while the second is on its way, and the route
      // refuses the second as a session that already exists.
      sessionCreateDrops = false;
      sessionCreateConflicts = true;
      fireEvent.click(await startTrainingButton());
      expect(await screen.findByText(/The connection dropped, and the screen checked again: your training start saved\./)).toBeTruthy();
      expect(screen.queryByText(/Nothing was saved/)).toBeNull();
      expect(starts()).toHaveLength(2);
      expect(starts()[1].session_id).toBe(starts()[0].session_id);
    } finally {
      clock.mockRestore();
    }
  });

  test('a start kept over gym midnight is not sent on the new day: the next press is a new session', async () => {
    jest.useFakeTimers({ now: new Date('2026-09-26T03:50:00Z'), advanceTimers: true });
    try {
      sessionCreateDrops = true;
      sessionListFailsAfterDrop = true;
      await renderWorkspace();

      fireEvent.click(await startTrainingButton());
      expect(await screen.findByText(/It is not known whether training started, and the screen could not check\./)).toBeTruthy();

      // Gym midnight passes before the next press.
      sessionCreateDrops = false;
      sessionListFailsAfterDrop = false;
      jest.setSystemTime(new Date('2026-09-26T04:30:00Z'));
      fireEvent.click(await startTrainingButton());
      await waitFor(() => expect(starts()).toHaveLength(2));
      expect(starts()[1].session_id).not.toBe(starts()[0].session_id);
      expect(starts()[1].date).not.toBe(starts()[0].date);
    } finally {
      jest.useRealTimers();
    }
  });
});

// Three surfaces carried nothing behind them: Bio Check-In persisted no field
// (nothing calls /api/pilot/athlete/check-in), Tracks had every value reading
// "Nobody has written this down yet", and Assessments said NOT BUILT YET over
// a disabled button. A tab is a promise that there is something behind it, so
// they were taken out of the nav until they earned their entry back.
//
// Wellness came back on 2026-08-28. TRACKS CAME BACK on 2026-10-10: the owner
// ruled that tracks are assigned to real athletes and shown on the athlete's
// Tracks tab (OD-2026-10-07-010 ruling 3), which reverses its removal. Its
// own cases are in 'the Tracks tab' below. Assessments is still not offered.
describe('tabs with nothing behind them are not offered', () => {
  test('Assessments is still gone from the nav, and Tracks is offered under Progress', async () => {
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Progress' }));
    expect(screen.getByRole('button', { name: 'Tracks' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Assessments' })).toBeNull();
  });

  test('Progress opens straight onto Goals, its first surface', async () => {
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Progress' }));

    expect(screen.getByRole('button', { name: '+ New SMART Goal' })).toBeTruthy();
  });

  test('the surfaces with something behind them still render', async () => {
    await renderWorkspace();

    openTab('Floor');
    expect(await screen.findByText('No open work from your coach.')).toBeTruthy();

    openTab('Drills');
    expect(await screen.findByText(/have not added any reference drills/)).toBeTruthy();

    openTab('Schedule');
    expect(screen.getByRole('link', { name: 'Open Schedule' })).toBeTruthy();
  });

  /* The masthead read "My Training Dashboard" on all eleven surfaces, so the
     one line claiming to say where the athlete was agreed with the nav only
     on the surface it was written for. */
  test('the masthead names the surface that is actually open', async () => {
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Learn' }));

    expect(screen.getByRole('heading', { level: 1, name: 'Learn' })).toBeTruthy();
    expect(screen.getByText('Athlete workspace · Drills')).toBeTruthy();
  });

  test('the drill library no longer offers a completion it cannot store', async () => {
    // "Mark Complete" set a React flag with no row behind it anywhere --
    // pilot.assignment_completions is keyed on a coach's assignment, and no
    // table records (athlete, library drill). Completions that ARE stored are
    // logged on the progression page against assigned drills.
    await renderWorkspace();
    openTab('Drills');

    expect(screen.queryByRole('button', { name: 'Mark Complete' })).toBeNull();
  });

  /**
   * W-D2 -- the Learn surface is Reference, and it reads the reference library.
   *
   * Before this it read /api/pilot/drills, the OPERATIONAL list a coach assigns
   * from, which meant the athlete's "Learn" tab showed the same rows as
   * assigned training and could not reach the instructional content behind them
   * at all.
   */
  describe('Learn -> Drills is the adopted reference library', () => {
    const adopted = {
      drill_id: 'drl-ref-1',
      name: 'Catch and Return',
      purpose: 'Catching the straight punch.',
      setup: 'Partners at technical distance.',
      execution: 'Partner leads; catch and return.',
      contact_level: 'light_technical',
      requires_coach_authorization: false,
      cues: ['Hand home first'],
    };

    // The athlete DETAIL (getAthleteDrillDetail): the browse fields plus the
    // practical instruction and the child sets. The drill's own stop rules are
    // one of each legacy scope, and the gym has one stored-once rule, so both
    // groupings are exercised -- and the legacy scope='universal' row has to
    // land with the drill's own (owner ruling R3), not with the gym's.
    const adoptedDetail = {
      ...adopted,
      execution: 'Partner throws the jab.\n\nCatch it on the rear glove.\n\nReturn your own jab.',
      what_good_looks_like: 'Glove meets the punch, not the face\nReturn comes straight back',
      what_bad_looks_like: 'Reaching for the punch',
      common_errors: 'Catching late',
      corrections: 'Coach calls "catch" on the contact',
      equipment_needed: 'gloves',
      scale_levels: [
        { scale_level: 'A', is_starting_point: false, demand_description: 'Partner throws at half speed.', constraint_applied: '', contact_level: 'light_technical', coach_watch_point: 'Is the athlete repeating it unprompted?' },
        { scale_level: 'B', is_starting_point: true, demand_description: 'The drill as designed.', constraint_applied: '', contact_level: 'light_technical', coach_watch_point: 'Can the athlete respond to one cue?' },
        { scale_level: 'C', is_starting_point: false, demand_description: 'Partner varies the rhythm.', constraint_applied: '', contact_level: 'light_technical', coach_watch_point: 'Does the lesson survive?' },
      ],
      stop_rules: [
        { ordinal: 1, condition_text: 'Stop when fatigue breaks decision quality.', scope: 'universal', rule_kind: 'fatigue', origin: 'drill' },
        { ordinal: 2, condition_text: 'Stop when the glove stops meeting the punch.', scope: 'drill_specific', rule_kind: 'technique_degradation', origin: 'drill' },
      ],
      universal_stop_rules: [
        { ordinal: 1, condition_text: 'Stop on any sign of injury.', rule_kind: 'safety', origin: 'universal' },
      ],
    };

    async function openAdoptedDrill() {
      storedReferenceDrills = [adopted];
      storedReferenceDrillDetails = { [adopted.drill_id]: adoptedDetail };
      await renderWorkspace();
      openTab('Drills');
      fireEvent.click(await screen.findByRole('button', { name: 'Open drill: Catch and Return' }));
      return screen.findByRole('article', { name: 'Catch and Return' });
    }

    test('it reads the reference library and not the operational drill list', async () => {
      storedReferenceDrills = [adopted];
      await renderWorkspace();
      openTab('Drills');

      expect(await screen.findByText('Catch and Return')).toBeTruthy();

      const paths = fetchCalls.map((call) => call.url);
      expect(paths.some((url) => url.includes('/api/pilot/drill-library'))).toBe(true);
      // The operational list is what this surface used to read. If a future
      // edit points it back, this fails -- the two libraries mean different
      // things and an athlete's Learn tab must not be the assignment source.
      expect(paths.some((url) => /\/api\/pilot\/drills(\?|$)/.test(url))).toBe(false);
    });

    // LEVEL 1 (OD-2026-09-19-001): a concise card, not the whole drill.
    test('the card is a concise summary: what it is for and its contact level, and a way in', async () => {
      storedReferenceDrills = [adopted];
      await renderWorkspace();
      openTab('Drills');

      await screen.findByText('Catch and Return');
      expect(screen.getByText('Catching the straight punch.')).toBeTruthy();
      // Humanized, not the raw enum.
      expect(screen.getByText('Light technical contact')).toBeTruthy();
      expect(screen.queryByText('light_technical')).toBeNull();
      // The full instructions are one click in, not dumped on the card.
      expect(screen.queryByText('Partners at technical distance.')).toBeNull();
      expect(screen.getByRole('button', { name: 'Open drill: Catch and Return' })).toBeTruthy();
    });

    // LEVEL 2: the organized detail, safety first.
    test('opening a drill shows its safety, ordered steps, practical instruction, scaling and cues', async () => {
      const detail = await openAdoptedDrill();

      expect(fetchCalls.some((call) => call.url.includes('/api/pilot/drill-library?drill_id=drl-ref-1'))).toBe(true);

      const safety = detail.parentElement as HTMLElement;
      expect(within(safety).getAllByRole('region', { name: 'Gym safety' })).toHaveLength(1);
      expect(within(safety).getByText(/Light technical contact/)).toBeTruthy();
      const stopGroup = (heading: string) =>
        [...(within(safety).getByText(heading).nextElementSibling?.querySelectorAll('li') ?? [])].map((li) => li.textContent);
      // R3: both of the drill's own rows are its own rules, whatever their
      // legacy scope label; only the gym's stored-once rule is for every drill.
      expect(stopGroup('Stop rules')).toEqual([
        'Stop when fatigue breaks decision quality.',
        'Stop when the glove stops meeting the punch.',
      ]);
      expect(stopGroup('Stop rules for every drill')).toEqual(['Stop on any sign of injury.']);

      const items = within(detail).getAllByRole('listitem').map((item) => item.textContent);
      const first = items.indexOf('Partner throws the jab.');
      expect(first).toBeGreaterThanOrEqual(0);
      expect(items.slice(first, first + 3)).toEqual([
        'Partner throws the jab.',
        'Catch it on the rear glove.',
        'Return your own jab.',
      ]);

      expect(within(detail).getByText('Partners at technical distance.')).toBeTruthy();
      expect(within(detail).getByText('Glove meets the punch, not the face')).toBeTruthy();
      expect(within(detail).getByText('Reaching for the punch')).toBeTruthy();
      expect(within(detail).getByText('Catching late')).toBeTruthy();
      expect(within(detail).getByText('Coach calls "catch" on the contact')).toBeTruthy();
      expect(within(detail).getByText(/Standard \(B\) · where to start/)).toBeTruthy();
      expect(within(detail).getByText('Partner varies the rhythm.')).toBeTruthy();
      expect(within(detail).getByText('Hand home first')).toBeTruthy();
      // Coach-voiced watch points are for coaches.
      expect(within(detail).queryByText('Can the athlete respond to one cue?')).toBeNull();
    });

    test('it presents itself as Learning and says plainly that it is not assigned work', async () => {
      storedReferenceDrills = [adopted];
      await renderWorkspace();
      openTab('Drills');

      await screen.findByText('Catch and Return');
      expect(screen.getByText('Reference · Learning')).toBeTruthy();
      expect(screen.getByText(/not training your coach has given you/)).toBeTruthy();
      expect(screen.getByText(/does not assign it to you, does not log it/)).toBeTruthy();
    });

    test('no completion, logging or progression action appears, and opening a drill writes nothing', async () => {
      // The structural half of "Learning is not Assigned Training": nothing on
      // this surface writes, whether the list is showing or a drill is open.
      // Snapshotted around the open, so a write to ANY endpoint is caught, not
      // only the two that would be most obvious.
      storedReferenceDrills = [adopted];
      storedReferenceDrillDetails = { [adopted.drill_id]: adoptedDetail };
      await renderWorkspace();
      openTab('Drills');
      await screen.findByText('Catch and Return');
      const writesBefore = fetchCalls.filter((call) => call.method !== 'GET').length;

      fireEvent.click(screen.getByRole('button', { name: 'Open drill: Catch and Return' }));
      await screen.findByRole('article', { name: 'Catch and Return' });
      fireEvent.click(screen.getByRole('button', { name: 'Back to drills' }));

      for (const name of [/mark complete/i, /log/i, /complete/i, /assign/i, /start/i]) {
        expect(screen.queryByRole('button', { name })).toBeNull();
      }
      expect(fetchCalls.filter((call) => call.method !== 'GET')).toHaveLength(writesBefore);
    });

    test('Back to drills returns to the list, un-hiding the card grid', async () => {
      await openAdoptedDrill();
      // jsdom loads no CSS, so visibility is asserted on the class that hides it.
      const grid = screen.getByRole('button', { name: 'Open drill: Catch and Return' }).closest('div.grid');
      expect(grid?.classList.contains('hidden')).toBe(true);

      fireEvent.click(screen.getByRole('button', { name: 'Back to drills' }));

      expect(screen.queryByRole('article', { name: 'Catch and Return' })).toBeNull();
      expect(grid?.classList.contains('hidden')).toBe(false);
    });

    test("legacy scope=universal rows are the drill's own stop rules, and a warm-up rule reads as readiness", async () => {
      // The corpus case: 114 of 119 drills have only rows labelled
      // scope='universal', and 63 carry a warm-up readiness rule, which is not
      // a reason to stop. Under owner ruling R3 those labelled rows are the
      // drill's own rules, so with no stored-once rule loaded nothing claims to
      // be for every drill.
      storedReferenceDrills = [adopted];
      storedReferenceDrillDetails = {
        [adopted.drill_id]: {
          ...adoptedDetail,
          stop_rules: [
            { ordinal: 1, condition_text: 'Stop when chasing replaces positioning.', scope: 'universal', rule_kind: 'intent_drift', origin: 'drill' },
            { ordinal: 2, condition_text: 'Re-warm before contact after ~20 minutes idle.', scope: 'universal', rule_kind: 'warmup_decay', origin: 'drill' },
          ],
          universal_stop_rules: [],
        },
      };
      await renderWorkspace();
      openTab('Drills');
      fireEvent.click(await screen.findByRole('button', { name: 'Open drill: Catch and Return' }));
      const safety = (await screen.findByRole('article', { name: 'Catch and Return' })).parentElement as HTMLElement;

      expect(within(safety).getByText('Stop rules')).toBeTruthy();
      expect(within(safety).getByText('Stop when chasing replaces positioning.')).toBeTruthy();
      expect(within(safety).queryByText('Stop rules for every drill')).toBeNull();
      expect(within(safety).getByText('Before contact or maximal effort')).toBeTruthy();
      expect(within(safety).getByText('Re-warm before contact after ~20 minutes idle.')).toBeTruthy();
    });

    test('an equipment-only setup reads as equipment, never as setup instructions', async () => {
      // The corpus case: standard_setup holds the same word as equipment_needed.
      storedReferenceDrills = [adopted];
      storedReferenceDrillDetails = {
        [adopted.drill_id]: { ...adoptedDetail, setup: 'focus mitt', equipment_needed: 'focus mitt' },
      };
      await renderWorkspace();
      openTab('Drills');
      fireEvent.click(await screen.findByRole('button', { name: 'Open drill: Catch and Return' }));
      const detail = await screen.findByRole('article', { name: 'Catch and Return' });

      expect(within(detail).queryByRole('heading', { name: 'Setup' })).toBeNull();
      expect(within(detail).getByRole('heading', { name: 'Equipment' })).toBeTruthy();
      expect(within(detail).getByText('focus mitt')).toBeTruthy();
    });

    test('a drill withdrawn since the list loaded says so, instead of calling it a load failure', async () => {
      storedReferenceDrills = [adopted];
      storedReferenceDrillDetails = {};
      await renderWorkspace();
      openTab('Drills');
      fireEvent.click(await screen.findByRole('button', { name: 'Open drill: Catch and Return' }));

      expect(await screen.findByText("This drill is no longer in your gym's library.")).toBeTruthy();
      expect(screen.queryByText(/failure to load the drill/)).toBeNull();
    });

    test('a drill that fails to load says so, rather than showing an empty drill', async () => {
      storedReferenceDrills = [adopted];
      storedReferenceDrillDetails = {};
      detailReadFails = true;
      await renderWorkspace();
      openTab('Drills');
      fireEvent.click(await screen.findByRole('button', { name: 'Open drill: Catch and Return' }));

      expect(await screen.findByText('This drill did not load.')).toBeTruthy();
      expect(screen.getByText(/failure to load the drill/)).toBeTruthy();
      expect(screen.queryByRole('article', { name: 'Catch and Return' })).toBeNull();
    });

    test('a coach-authorization requirement is shown, because it is a safety fact', async () => {
      storedReferenceDrills = [{ ...adopted, requires_coach_authorization: true }];
      await renderWorkspace();
      openTab('Drills');

      expect(await screen.findByText('Coach authorization required')).toBeTruthy();
    });

    /**
     * THE SCREEN MAY NOT PROMISE SAFETY CONTENT IT DOES NOT SHOW.
     *
     * A BICONDITIONAL, not a ban: the rule is "say it only if you show it".
     * Before W-D4 the cards rendered no stop rules, so the copy was held to
     * silence and this test pinned both sides false. An opened drill now
     * renders its stop rules (OD-2026-09-19-001), so the copy names them --
     * and this checks the claim against the rendering on the opened drill,
     * where the stop rules are.
     */
    test('it claims to show stop rules exactly when an opened drill renders them', async () => {
      await openAdoptedDrill();

      // THE PANEL MUST BE EXPANDED FIRST: HelpPanel renders its description and
      // usage only while expanded, so a collapsed panel would claim nothing.
      fireEvent.click(screen.getByRole('button', { name: /HELP: Reference Library/i }));
      expect(screen.getByText(/Reference material for the drills your gym has adopted/)).toBeTruthy();

      const claimsStopRules = screen.queryAllByText(/stop rule|when to stop/i).length > 0;
      const rendersStopRules = screen.queryAllByText(/Stop if|Stop when/i).length > 0;

      expect(claimsStopRules).toBe(rendersStopRules);
      expect(rendersStopRules).toBe(true);
    });
  });
});

// normalizeStoredSession is not exported, and it does not need to be: the notes
// draft save replays the rehydrated rpe and rpe_method back to
// /api/pilot/sessions/update untouched, so what it wrote is exactly what
// normalization produced. That replay is the observation point for every case
// below.
//
// The rule being pinned is one line of normalizeStoredSession: absence is
// tested BEFORE Number(), because Number(null) is 0, 0 is a real RPE, and
// coercing first turns "not rated yet" into "rated it zero".
describe('a rehydrated session keeps the RPE it was actually stored with', () => {
  /* The body of the write the app sends when the athlete SHARES a note.
     There is no autosave to wait for any more: A-FIN-08 made publication
     deliberate, so the write leaves when the button is pressed. What these
     cases are about is unchanged -- whatever else that write carries, the
     stored RPE and its method are replayed exactly as they were found, and
     the session does not close. */
  async function noteWriteBodyFor(row: Record<string, unknown>): Promise<Record<string, unknown>> {
    storedSessions = [row];
    await renderWorkspace();

    const notes = await screen.findByPlaceholderText(/Session notes for your coach/);
    fireEvent.change(notes, { target: { value: 'Ribs sore on the left side.' } });

    fireEvent.click(await screen.findByRole('button', { name: /Share with coach|Update coach/ }));

    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1), { timeout: 5000 });
    return postedTo('/api/pilot/sessions/update')[0].body;
  }

  test('a stored 0 is replayed as 0, not as null', async () => {
    // numeric 0 arrives from node-postgres as the string '0'. It is a reading
    // the athlete gave, and dropping it would erase a real self-report.
    const body = await noteWriteBodyFor(openSessionRow({ rpe: '0' }));
    expect(body.rpe).toBe(0);
    expect(body.rpe).not.toBeNull();
  });

  test('a stored null is replayed as null, not as 0', async () => {
    const body = await noteWriteBodyFor(openSessionRow({ rpe: null }));
    expect(body.rpe).toBeNull();
    expect(body.rpe).not.toBe(0);
  });

  test('a missing rpe key is replayed as null, not as 0', async () => {
    const withoutRpe = openSessionRow();
    delete (withoutRpe as Record<string, unknown>).rpe;
    const body = await noteWriteBodyFor(withoutRpe);
    expect(body.rpe).toBeNull();
  });

  test('a stored numeric string is replayed as the number it names', async () => {
    const body = await noteWriteBodyFor(openSessionRow({ rpe: '8' }));
    expect(body.rpe).toBe(8);
  });

  // A row predating the method column genuinely has unknown provenance, and
  // that is what it must claim -- not the one honest method the app has.
  test('an absent rpe_method is replayed as UNKNOWN', async () => {
    const body = await noteWriteBodyFor(openSessionRow());
    expect(body.rpe_method).toBe('UNKNOWN');
  });

  test('an unrecognised rpe_method is replayed as UNKNOWN rather than trusted', async () => {
    const body = await noteWriteBodyFor(openSessionRow({ rpe_method: 'coach_estimate' }));
    expect(body.rpe_method).toBe('UNKNOWN');
  });

  test('a genuine post-session self-report keeps its method', async () => {
    const body = await noteWriteBodyFor(openSessionRow({
      rpe: '4',
      rpe_method: 'athlete_post_session_self_report',
    }));
    expect(body.rpe).toBe(4);
    expect(body.rpe_method).toBe('athlete_post_session_self_report');
  });

  // A notes save is not a rating, and must not close the session either.
  test('sharing a note does not complete the session', async () => {
    const body = await noteWriteBodyFor(openSessionRow({ rpe: null }));
    expect(body.completed_flag).toBe(false);
  });
});

// A-FIN-05: POST-SESSION EFFORT IS THE ATHLETE'S ANSWER, GIVEN AT CHECK-OUT, OR
// NOTHING. Check-out wrote rpe null / UNKNOWN on every session because no
// control asked. The question now sits on the open session's Session Log, as
// described choices that start unanswered. These pin the whole contract:
// untouched is null / UNKNOWN; 0, an ordinary value and 10 are sent exactly,
// attributed to the athlete's post-session self-report; nothing else on the
// screen -- the pre-check-in note (the readiness slider, until A-FIN-01
// removed it), the notes, a previous session -- can become the number; a
// refused check-out keeps the answer; and the stored value comes back on the
// card the athlete already reads.
describe('post-session effort is the athlete\'s answer at check-out, or nothing', () => {
  const EFFORT_Q = 'How hard was the session you just finished?';

  // Numbers only: the session contract defines 0-10 and its provenance, not
  // any published instrument's words for the points between.
  function effortName(value: number): string {
    return `${EFFORT_Q} ${value}`;
  }

  function effortButton(value: number): HTMLElement {
    return screen.getByRole('button', { name: effortName(value) });
  }

  function checkOutBodies(): Array<Record<string, unknown>> {
    return postedTo('/api/pilot/sessions/update')
      .map((call) => call.body)
      .filter((body) => body.completed_flag === true);
  }

  async function checkOut(): Promise<Record<string, unknown>> {
    const before = checkOutBodies().length;
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(before + 1));
    return checkOutBodies()[before];
  }

  async function openSession(overrides: Record<string, unknown> = {}) {
    storedSessions = [openSessionRow({ rpe: null, ...overrides })];
    await renderWorkspace();
    await openEndTraining();
  }

  test('the question is asked only on an open session, and starts unanswered', async () => {
    await renderWorkspace();
    await screen.findByText(/Your training has not started/);
    expect(screen.queryByRole('group', { name: EFFORT_Q })).toBeNull();
    cleanup();

    await openSession();
    const group = screen.getByRole('group', { name: EFFORT_Q });
    const choices = within(group).getAllByRole('button', { pressed: false });
    // Eleven choices, 0 to 10, and none of them chosen.
    expect(within(group).queryAllByRole('button', { pressed: true })).toEqual([]);
    expect(choices.map((choice) => choice.getAttribute('aria-label'))).toEqual(
      Array.from({ length: 11 }, (_, value) => effortName(value)),
    );
    expect(within(group).getByText(/Not answered — you can skip this/)).toBeTruthy();
    // No slider: a range input always has a position, which is an answer nobody gave.
    expect(within(group).queryByRole('slider')).toBeNull();
    // The two ends are explained; nothing in between is given words.
    expect(within(group).getByText(/0 means not hard at all\. 10 means as hard as you could go\./)).toBeTruthy();
    for (const word of ['Rest', 'Moderate', 'Somewhat hard', 'Very hard', 'Maximal', 'Easy']) {
      expect(within(group).queryByText(word)).toBeNull();
    }
    expect(group.textContent ?? '').not.toMatch(/CR-10|Foster/);
  });

  test('an untouched check-out records no effort: null with an UNKNOWN method', async () => {
    await openSession();

    const body = await checkOut();
    expect(body.rpe).toBeNull();
    expect(body.rpe_method).toBe('UNKNOWN');
  });

  test.each([0, 7, 10])('an explicit %i is sent as exactly that, attributed to the athlete', async (value) => {
    await openSession();

    fireEvent.click(effortButton(value));
    expect(effortButton(value).getAttribute('aria-pressed')).toBe('true');
    const body = await checkOut();

    // toBe, not toBeFalsy/toBeTruthy: 0 must arrive as 0, never as null.
    expect(body.rpe).toBe(value);
    expect(body.rpe_method).toBe('athlete_post_session_self_report');
  });

  test('a stored pre-session reading is not promoted, answered or not', async () => {
    // The fixture's default rpe '8' is the readiness slider a pre-migration
    // check-in stored. Answered, the answer wins; unanswered, it stays unrecorded.
    storedSessions = [openSessionRow()];
    await renderWorkspace();
    await openEndTraining();

    fireEvent.click(effortButton(3));
    expect((await checkOut()).rpe).toBe(3);
  });

  // REWRITTEN IN A-FIN-01. This was 'the readiness slider cannot reach the
  // check-out RPE', and the slider is gone. The property it pinned -- nothing
  // the athlete puts in BEFORE the session can become the session's effort --
  // now has one pre-session input to hold it against: the pre-check-in note.
  // A bare number is the hardest case, so that is what goes in it, through a
  // real check-in rather than a rehydrated row. Untouched, check-out still
  // records nothing; answered, the answer wins over whatever the note said.
  test('nothing entered before check-in can reach the check-out RPE', async () => {
    await renderWorkspace();
    expect(screen.queryByRole('slider')).toBeNull();

    const checkIn = await startTrainingFromCorner('9');
    expect(checkIn.rpe).toBeNull();
    expect(checkIn.rpe_method).toBe('UNKNOWN');
    // ARRIVING IS NOT SENDING (A-FIN-08): the number is carried into the open
    // session's box as a draft, and the session is created holding the
    // sentinel. Sharing is what puts it on the record -- and it goes on as a
    // NOTE, which is the half of this case the trigger change moved.
    expect(checkIn.notes).toBe(NO_NOTE_PLACEHOLDER);
    openTab('Dashboard');
    await openEndTraining();
    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));
    const shared = postedTo('/api/pilot/sessions/update')[0].body;
    expect(shared.notes).toBe('9');
    expect(shared.rpe).toBeNull();
    expect(shared.rpe_method).toBe('UNKNOWN');
    const untouched = await checkOut();
    // ENDTRAIN-1: check-out sends no note; the shared '9' stays a note.
    expect(untouched).not.toHaveProperty('notes');
    expect(untouched.rpe).toBeNull();
    expect(untouched.rpe_method).toBe('UNKNOWN');
    cleanup();
    fetchCalls.length = 0;

    await renderWorkspace();
    await startTrainingFromCorner('2');
    openTab('Dashboard');
    await openEndTraining();
    fireEvent.click(effortButton(7));
    // ENDTRAIN-1 (Q2 A): the unshared '2' holds the first press.
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(/^Your note is not shared yet\./)).toBeTruthy();
    const answered = await checkOut();
    expect(answered).not.toHaveProperty('notes');
    expect(answered.rpe).toBe(7);
    expect(answered.rpe_method).toBe('athlete_post_session_self_report');
  });

  test('the session notes cannot become an RPE', async () => {
    await openSession();

    fireEvent.change(screen.getByPlaceholderText(/Session notes for your coach/), { target: { value: '8' } });
    // Shared deliberately (A-FIN-08): an unshared draft is not on the record at
    // all, so the case only bites once the number really IS the stored note.
    // The fixture already carries a note, so the action offered is Update.
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));
    const body = await checkOut();

    // ENDTRAIN-1: check-out sends no note; the shared '8' stays a note.
    expect(body).not.toHaveProperty('notes');
    expect(body.rpe).toBeNull();
    expect(body.rpe_method).toBe('UNKNOWN');
  });

  test('the note write never carries the answer -- only check-out does', async () => {
    await openSession();

    fireEvent.click(effortButton(7));
    fireEvent.change(screen.getByPlaceholderText(/Session notes for your coach/), { target: { value: 'Jab felt sharp.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));

    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1), { timeout: 5000 });
    const [noteWrite] = postedTo('/api/pilot/sessions/update');
    expect(noteWrite.body.completed_flag).toBe(false);
    expect(noteWrite.body.rpe).toBeNull();
    expect(noteWrite.body.rpe_method).toBe('UNKNOWN');
  });

  test('a refused check-out keeps the answer and the session, and claims nothing', async () => {
    sessionUpdateFails = true;
    await openSession();

    fireEvent.click(effortButton(7));
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));

    await expectEndRefusedSaid();
    expect(screen.getByRole('button', { name: 'End training' })).toBeTruthy();
    expect(effortButton(7).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText(/Your effort, 7 of 10, is on it too/)).toBeNull();

    // And the retry carries the same answer.
    sessionUpdateFails = false;
    const body = await checkOut();
    expect(body.rpe).toBe(7);
    expect(await screen.findByText(/Your effort, 7 of 10, is on it too/)).toBeTruthy();
  });

  // The note write and check-out both send the whole session row, and the
  // server applies whichever ARRIVES last (the fixture does the same when
  // persistSessionUpdates is on). A note write held on the wire past the
  // check-out click is the ordering that used to reopen the session and erase
  // the answer.
  test('a note write already in flight cannot land after check-out and undo it', async () => {
    persistSessionUpdates = true;
    holdDraftSaves = true;
    await openSession();

    fireEvent.change(screen.getByPlaceholderText(/Session notes for your coach/), { target: { value: 'Jab felt sharp.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));
    // The note write has left and is being held by the "server".
    await waitFor(() => expect(heldDraftSaves).toHaveLength(1), { timeout: 5000 });

    fireEvent.click(effortButton(7));
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await act(async () => {
      await Promise.resolve();
    });
    // Check-out waits for the note write on the wire instead of racing it.
    expect(checkOutBodies()).toHaveLength(0);

    await act(async () => {
      heldDraftSaves.shift()?.();
    });
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));

    // What the server holds at the end is the check-out, not the note write.
    await waitFor(() => expect(storedSessions[0]).toEqual(expect.objectContaining({
      completed_flag: true,
      rpe: '7',
      rpe_method: 'athlete_post_session_self_report',
      notes: 'Jab felt sharp.',
    })));
    expect(await screen.findByText(/Your effort, 7 of 10, is on it too/)).toBeTruthy();
  });

  /* RE-POINTED IN A-FIN-08. Two overlapping note writes is the case that
     remembering only the latest one missed: check-out would wait for the
     second while the first could still arrive last.

     Overlap is no longer REACHABLE, and that is what this now proves. The old
     overlap came from a timer firing again while the first save was on the
     wire; with publication on a button, the control is disabled for as long as
     a write is in flight, so a second one cannot be started at all. Typing
     more starts nothing either, which is the timer's removal restated.

     The rest of the case is unchanged -- everything held is released NEWEST
     FIRST, the worst order, and the row must still end as the check-out.
     What DID change is the note the row ends with: the athlete's later edit
     was never shared, and an unshared edit is not on the record. */
  test('a second note write cannot be started while one is in flight, and none can land after check-out', async () => {
    persistSessionUpdates = true;
    holdDraftSaves = true;
    await openSession();

    const box = screen.getByPlaceholderText(/Session notes for your coach/);
    fireEvent.change(box, { target: { value: 'Jab felt sharp.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));
    await waitFor(() => expect(heldDraftSaves).toHaveLength(1), { timeout: 5000 });

    // Keep typing while the first write is on the wire. Nothing follows it:
    // there is no timer to fire, and the control that would send it is held
    // shut until the one in flight lands.
    fireEvent.change(box, { target: { value: 'Jab felt sharp. Hook was late.' } });
    expect((screen.getByRole('button', { name: 'Update coach' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1600));
    });
    expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1);

    fireEvent.click(effortButton(7));
    // ENDTRAIN-1 (Q2 A): the later edit is not shared, so the first press
    // holds and writes nothing; the second ends without it.
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(/Your changed note is not shared yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));

    // Release everything held, newest first, until check-out has gone.
    await waitFor(async () => {
      await act(async () => {
        heldDraftSaves.pop()?.();
      });
      expect(checkOutBodies()).toHaveLength(1);
    }, { timeout: 5000 });
    await act(async () => {
      while (heldDraftSaves.length > 0) heldDraftSaves.pop()?.();
    });

    await waitFor(() => expect(storedSessions[0]).toEqual(expect.objectContaining({
      completed_flag: true,
      rpe: '7',
      rpe_method: 'athlete_post_session_self_report',
      // What the athlete SHARED, not what was left in the box. The later edit
      // is a draft and a coach never saw it, so check-out may not publish it.
      notes: 'Jab felt sharp.',
    })));
    // And nothing reached the server after the check-out did.
    const updates = postedTo('/api/pilot/sessions/update');
    expect(updates[updates.length - 1].body.completed_flag).toBe(true);
  });

  /* Write ORDER is not enough on its own: what check-out WRITES has to be read
     after the wait, not captured when Check Out was pressed. When the button
     went down the record still held 'old'; a note that lands during the wait
     is newer than that, and must not be overwritten by it.

     RE-POINTED IN A-FIN-08, same read. The older capture used to be the notes
     box, whose contents were check-out's fallback; check-out no longer reads
     the box at all. Emptying the box before pressing Check Out, which is what
     the old case did to force the fallback, has to change nothing at all. That
     is the retraction rule from the other side: an emptied box is not a
     withdrawal, and check-out is not a way to make it one.

     RE-POINTED IN ENDTRAIN-1 (31A-F3): check-out sends no note, so nothing it
     writes can replace the newer one; the row ends holding 'new'. */
  test('a note shared while check-out waits is kept, not replaced by the older one', async () => {
    persistSessionUpdates = true;
    holdDraftSaves = true;
    await openSession({ notes: 'old' });

    const box = screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement;
    expect(box.value).toBe('old');
    fireEvent.change(box, { target: { value: 'new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));
    await waitFor(() => expect(heldDraftSaves).toHaveLength(1), { timeout: 5000 });

    // Emptied at the moment of Check Out. It offers a withdrawal and sends
    // nothing on its own, so only the held 'new' is still in flight.
    fireEvent.change(box, { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Withdraw from coach' })).toBeTruthy();
    expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(checkOutBodies()).toHaveLength(0);

    await act(async () => {
      heldDraftSaves.shift()?.();
    });
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));

    expect(checkOutBodies()[0]).not.toHaveProperty('notes');
    await waitFor(() => expect(storedSessions[0]).toEqual(expect.objectContaining({
      completed_flag: true,
      notes: 'new',
    })));
  });

  test('the notes box takes no typing while check-out is in progress, and a refused check-out gives it back', async () => {
    holdDraftSaves = true;
    await openSession();

    const box = screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Jab felt sharp.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));
    await waitFor(() => expect(heldDraftSaves).toHaveLength(1), { timeout: 5000 });

    sessionUpdateFails = true;
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await act(async () => {
      await Promise.resolve();
    });
    // Waiting on the note write: anything typed now could not reach the session.
    expect(box.disabled).toBe(true);

    await act(async () => {
      heldDraftSaves.shift()?.();
    });
    await expectEndRefusedSaid();
    // Refused: editing is back, and what was written is still there.
    expect(box.disabled).toBe(false);
    expect(box.value).toBe('Jab felt sharp.');
  });

  test('no note write starts once check-out has begun', async () => {
    await openSession();

    const box = screen.getByPlaceholderText(/Session notes for your coach/);
    fireEvent.change(box, { target: { value: 'Last round was rough.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));

    // And then kept typing without sharing again. That edit is a draft: what
    // check-out carries is what the coach could already read.
    fireEvent.change(box, { target: { value: 'Last round was rough. Ribs too.' } });
    fireEvent.click(effortButton(5));
    // ENDTRAIN-1 (Q2 A): that draft holds the first press, which writes
    // nothing; the second ends without it, and sends no note at all.
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(/Your changed note is not shared yet/)).toBeTruthy();
    expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1);
    const body = await checkOut();
    expect(body).not.toHaveProperty('notes');

    // Past the removed draft delay: nothing else ever leaves. The only session
    // updates are the one the athlete asked for and the check-out.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1600));
    });
    expect(postedTo('/api/pilot/sessions/update')).toHaveLength(2);
  });

  test('clearing the answer puts it back to not answered, and check-out then records none', async () => {
    await openSession();

    fireEvent.click(effortButton(4));
    fireEvent.click(screen.getByRole('button', { name: 'Clear my answer' }));

    expect(screen.getByText(/Not answered — you can skip this/)).toBeTruthy();
    const body = await checkOut();
    expect(body.rpe).toBeNull();
    expect(body.rpe_method).toBe('UNKNOWN');
  });

  test('check-out sends unanswered minutes as null and feeds no observation', async () => {
    await openSession();

    fireEvent.click(effortButton(7));
    const body = await checkOut();

    expect(Object.keys(body).sort()).toEqual([
      // No 'notes' (ENDTRAIN-1, 31A-F3): check-out leaves the stored note as is.
      'athlete_id', 'completed_flag', 'created_at', 'date', 'duration_minutes', 'enjoyment', 'rpe', 'rpe_method',
      'session_id', 'session_type', 'updated_at',
    ]);
    // Empty box is "not given" -- never a default, never the check-in-to-now gap.
    expect(body.duration_minutes).toBeNull();
    // No tag picked is "not said", sent as null rather than a guessed type.
    expect(body.session_type).toBeNull();
    // No enjoyment tapped is "not answered", sent as null rather than a middle value.
    expect(body.enjoyment).toBeNull();
    expect(postedTo('/api/pilot/shadow/formulas/observations')).toHaveLength(0);
  });

  test.each([
    [0, /effort 0 of 10/],
    [7, /effort 7 of 10/],
    [null, /effort not recorded/],
  ])('what was stored comes back on the card as stored (%p)', async (value, stamp) => {
    persistSessionUpdates = true;
    await openSession();

    if (value !== null) fireEvent.click(effortButton(value));
    await checkOut();

    // Read back through the existing session list and training card -- no
    // second history. The list answers numeric RPE as a string, as node-postgres does.
    expect(await screen.findByTitle(stamp)).toBeTruthy();
    if (value === 0) expect(screen.queryByTitle(/effort not recorded/)).toBeNull();
  });

  test('check-in writes no RPE, and the next session starts unanswered after a rated one', async () => {
    persistSessionUpdates = true;
    await openSession();

    fireEvent.click(effortButton(9));
    expect((await checkOut()).rpe).toBe(9);

    fireEvent.click(await startTrainingButton());
    await waitFor(() => expect(postedTo('/api/pilot/sessions')).toHaveLength(1));
    expect(postedTo('/api/pilot/sessions')[0].body.rpe).toBeNull();
    expect(postedTo('/api/pilot/sessions')[0].body.rpe_method).toBe('UNKNOWN');

    openTab('Dashboard');
    await openEndTraining();
    const group = await screen.findByRole('group', { name: EFFORT_Q });
    expect(within(group).queryAllByRole('button', { pressed: true })).toEqual([]);
    expect(within(group).getByText(/Not answered — you can skip this/)).toBeTruthy();
  });
});

// Minutes trained, asked at check-out beside the effort question and stored as
// pilot.sessions.duration_minutes. Optional, empty until typed, whole minutes
// 1-300, and a typed answer that is not valid holds check-out rather than being
// dropped. Session load (effort x minutes) is shown back only when both
// answers are the athlete's own, and is labelled unvalidated.
describe("post-session minutes are the athlete's answer at check-out, or nothing", () => {
  const MINUTES_Q = 'How many minutes did you train?';

  function checkOutBodies(): Array<Record<string, unknown>> {
    return postedTo('/api/pilot/sessions/update')
      .map((call) => call.body)
      .filter((body) => body.completed_flag === true);
  }

  async function openSession() {
    storedSessions = [openSessionRow({ rpe: null })];
    await renderWorkspace();
    await openEndTraining();
  }

  function minutesBox(): HTMLInputElement {
    return screen.getByLabelText(MINUTES_Q) as HTMLInputElement;
  }

  test('the box starts empty on an open session and is not shown otherwise', async () => {
    await renderWorkspace();
    await screen.findByText(/Your training has not started/);
    expect(screen.queryByLabelText(MINUTES_Q)).toBeNull();
    cleanup();

    await openSession();
    expect(minutesBox().value).toBe('');
  });

  test('typed minutes are sent at check-out, and load is shown with both answers', async () => {
    await openSession();

    fireEvent.click(screen.getByRole('button', { name: 'How hard was the session you just finished? 7' }));
    fireEvent.change(minutesBox(), { target: { value: ' 45 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));

    expect(checkOutBodies()[0].duration_minutes).toBe(45);
    expect(checkOutBodies()[0].rpe).toBe(7);
    expect(await screen.findByText(/Session load: 7 × 45 = 315 \(effort × minutes; not validated for boxing\)/)).toBeTruthy();
  });

  test('minutes without an effort answer are stored, and no load is shown', async () => {
    await openSession();

    fireEvent.change(minutesBox(), { target: { value: '60' } });
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));

    expect(checkOutBodies()[0].duration_minutes).toBe(60);
    expect(checkOutBodies()[0].rpe).toBeNull();
    expect(await screen.findByText(/So are your 60 minutes/)).toBeTruthy();
    expect(screen.queryByText(/Session load:/)).toBeNull();
  });

  test.each(['301', '4.5', '-5', 'an hour', '1e2', '0 5'])(
    'an invalid entry (%p) holds check-out and says why',
    async (typed) => {
      await openSession();

      fireEvent.change(minutesBox(), { target: { value: typed } });

      expect(screen.getByRole('alert').textContent).toMatch(/whole number from 1 to 300/);
      const button = screen.getByRole('button', { name: 'End training' }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
      expect(checkOutBodies()).toHaveLength(0);

      // Clearing the box is "not given", and check-out goes through again.
      fireEvent.change(minutesBox(), { target: { value: '' } });
      expect(screen.queryByRole('alert')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'End training' }));
      await waitFor(() => expect(checkOutBodies()).toHaveLength(1));
      expect(checkOutBodies()[0].duration_minutes).toBeNull();
    },
  );

  test('zero is held without an alert, because it may be the start of "045"', async () => {
    await openSession();

    fireEvent.change(minutesBox(), { target: { value: '0' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByRole('button', { name: 'End training' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(minutesBox(), { target: { value: '045' } });
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));
    expect(checkOutBodies()[0].duration_minutes).toBe(45);
  });

  test('a refused check-out keeps the typed minutes, and the retry sends them', async () => {
    sessionUpdateFails = true;
    await openSession();

    fireEvent.change(minutesBox(), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await expectEndRefusedSaid();
    expect(minutesBox().value).toBe('45');

    sessionUpdateFails = false;
    const before = checkOutBodies().length;
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(before + 1));
    expect(checkOutBodies()[before].duration_minutes).toBe(45);
  });

  // The server keeps stored minutes only when a write OMITS the key, so a note
  // publication must never carry it -- not even as null.
  test('a note publication never carries minutes, even with minutes typed', async () => {
    await openSession();

    fireEvent.change(minutesBox(), { target: { value: '45' } });
    fireEvent.change(screen.getByPlaceholderText(/Session notes for your coach/), { target: { value: 'Jab felt sharp.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));

    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1), { timeout: 5000 });
    const [noteWrite] = postedTo('/api/pilot/sessions/update');
    expect(noteWrite.body.completed_flag).toBe(false);
    expect('duration_minutes' in noteWrite.body).toBe(false);
  });

  test.each([['1', 1], ['300', 300]])('the bounds are accepted (%p)', async (typed, expected) => {
    await openSession();
    fireEvent.change(minutesBox(), { target: { value: typed } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));
    expect(checkOutBodies()[0].duration_minutes).toBe(expected);
  });

  // Cleared by the successful check-out; this pins that the box is empty for
  // the next session, not how (the keying is pinned by the refused-check-out
  // case above, which keeps the draft for the same session).
  test('the next session starts with an empty box after a check-out with minutes', async () => {
    persistSessionUpdates = true;
    await openSession();

    fireEvent.change(minutesBox(), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));

    fireEvent.click(await startTrainingButton());
    await waitFor(() => expect(postedTo('/api/pilot/sessions')).toHaveLength(1));
    // Check-in writes no minutes: the session has not happened yet.
    expect('duration_minutes' in postedTo('/api/pilot/sessions')[0].body).toBe(false);

    openTab('Dashboard');
    await openEndTraining();
    expect((await screen.findByLabelText(MINUTES_Q) as HTMLInputElement).value).toBe('');
  });
});

// The session-type tag (Jason 2026-10-18, "Session effort (Rec.)" with a
// session-type tag), asked at check-out beside effort and minutes and stored as
// pilot.sessions.session_type. Optional, nothing picked until the athlete
// picks, and only check-out carries it.
describe("the session-type tag is the athlete's pick at check-out, or nothing", () => {
  const TYPE_Q = 'What kind of session was it?';

  function checkOutBodies(): Array<Record<string, unknown>> {
    return postedTo('/api/pilot/sessions/update')
      .map((call) => call.body)
      .filter((body) => body.completed_flag === true);
  }

  async function openSession() {
    storedSessions = [openSessionRow({ rpe: null })];
    await renderWorkspace();
    await openEndTraining();
  }

  test('nothing is picked on an open session, and a pick is sent at check-out', async () => {
    await openSession();
    for (const label of ['Technique', 'Bag or pads', 'Conditioning', 'Sparring', 'Mixed', 'Other']) {
      expect(screen.getByRole('button', { name: `${TYPE_Q} ${label}` }).getAttribute('aria-pressed')).toBe('false');
    }
    expect(screen.getByText('Not picked — you can skip this. It goes on the session when you check out.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: `${TYPE_Q} Sparring` }));
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));
    expect(checkOutBodies()[0].session_type).toBe('sparring');
    // Said back on the confirmation, since no session read returns it to the athlete.
    expect(await screen.findByText(/Tagged: Sparring\./)).toBeTruthy();
  });

  test('checking out of a Sparring session opens the after-sparring symptom check; another tag does not', async () => {
    const AFTER_Q = 'After sparring: do you have any of these right now?';
    // The check sits where End training was (lane U3 B4), so the session has to actually close.
    persistSessionUpdates = true;
    await openSession();
    fireEvent.click(screen.getByRole('button', { name: `${TYPE_Q} Technique` }));
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));
    // The check reads its status once mounted, and the server says nothing is due.
    await waitFor(() => expect(fetchCalls.some((call) => call.url.includes('/api/pilot/athlete/sparring-symptoms'))).toBe(true));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText(AFTER_Q)).toBeNull();
    cleanup();

    persistSessionUpdates = true;
    await openSession();
    fireEvent.click(screen.getByRole('button', { name: `${TYPE_Q} Sparring` }));
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(AFTER_Q)).toBeTruthy();
    expect(screen.getByRole('button', { name: `${AFTER_Q} Headache` })).toBeTruthy();
  });

  test('a cleared pick is sent as null', async () => {
    await openSession();
    fireEvent.click(screen.getByRole('button', { name: `${TYPE_Q} Bag or pads` }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear session type' }));
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));
    expect(checkOutBodies()[0].session_type).toBeNull();
  });

  test('a note publication never carries the tag, even with one picked', async () => {
    await openSession();
    fireEvent.click(screen.getByRole('button', { name: `${TYPE_Q} Technique` }));
    fireEvent.change(screen.getByPlaceholderText(/Session notes for your coach/), { target: { value: 'Jab felt sharp.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));

    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1), { timeout: 5000 });
    expect('session_type' in postedTo('/api/pilot/sessions/update')[0].body).toBe(false);
  });
});

// The enjoyment tap (OD-2026-10-17-026 (a), Jason: "A: All three (Rec.)" -- a
// 1-5 "how much did you enjoy it" tap beside the end-of-session effort
// rating), stored as pilot.sessions.enjoyment. Optional, nothing tapped until
// the athlete taps, and only check-out carries it.
describe("the enjoyment tap is the athlete's answer at check-out, or nothing", () => {
  const ENJOY_Q = 'How much did you enjoy it?';
  const LEVELS = ['1, Not at all', '2, A little', '3, Some', '4, A lot', '5, Loved it'];

  function checkOutBodies(): Array<Record<string, unknown>> {
    return postedTo('/api/pilot/sessions/update')
      .map((call) => call.body)
      .filter((body) => body.completed_flag === true);
  }

  async function openSession() {
    storedSessions = [openSessionRow({ rpe: null })];
    await renderWorkspace();
    await openEndTraining();
  }

  test('nothing is tapped on an open session, and a tap is sent at check-out and said back', async () => {
    await openSession();
    for (const level of LEVELS) {
      expect(screen.getByRole('button', { name: `${ENJOY_Q} ${level}` }).getAttribute('aria-pressed')).toBe('false');
    }
    expect(screen.getByText('Not tapped — you can skip this. It goes on the session when you check out, and your coach sees it.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: `${ENJOY_Q} 4, A lot` }));
    expect(screen.getByRole('button', { name: `${ENJOY_Q} 4, A lot` }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));
    expect(checkOutBodies()[0].enjoyment).toBe(4);
    expect(await screen.findByText(/Enjoyment: A lot \(4 of 5\)\./)).toBeTruthy();
  });

  test('a refused check-out keeps the tap, and the retry sends it', async () => {
    sessionUpdateFails = true;
    await openSession();
    fireEvent.click(screen.getByRole('button', { name: `${ENJOY_Q} 3, Some` }));
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await expectEndRefusedSaid();
    expect(screen.getByRole('button', { name: `${ENJOY_Q} 3, Some` }).getAttribute('aria-pressed')).toBe('true');

    sessionUpdateFails = false;
    const before = checkOutBodies().length;
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(before + 1));
    expect(checkOutBodies()[before].enjoyment).toBe(3);
  });

  test('the next session starts with nothing tapped after a check-out with an answer', async () => {
    persistSessionUpdates = true;
    await openSession();
    fireEvent.click(screen.getByRole('button', { name: `${ENJOY_Q} 5, Loved it` }));
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));

    fireEvent.click(await startTrainingButton());
    await waitFor(() => expect(postedTo('/api/pilot/sessions')).toHaveLength(1));
    // Check-in writes no enjoyment: the session has not happened yet.
    expect('enjoyment' in postedTo('/api/pilot/sessions')[0].body).toBe(false);

    openTab('Dashboard');
    await openEndTraining();
    const button = await screen.findByRole('button', { name: `${ENJOY_Q} 5, Loved it` });
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  test('a cleared tap is sent as null', async () => {
    await openSession();
    fireEvent.click(screen.getByRole('button', { name: `${ENJOY_Q} 2, A little` }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear enjoyment' }));
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));
    expect(checkOutBodies()[0].enjoyment).toBeNull();
  });

  test('a note publication never carries enjoyment, even with one tapped', async () => {
    await openSession();
    fireEvent.click(screen.getByRole('button', { name: `${ENJOY_Q} 5, Loved it` }));
    fireEvent.change(screen.getByPlaceholderText(/Session notes for your coach/), { target: { value: 'Jab felt sharp.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));

    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1), { timeout: 5000 });
    expect('enjoyment' in postedTo('/api/pilot/sessions/update')[0].body).toBe(false);
  });
});

// Check-in happens BEFORE the session. There is no exertion to rate yet, so
// there is nothing honest to put in the RPE column -- which is precisely why
// the column being NOT NULL produced the defect: something had to go in it, and
// what went in it was the pre-session readiness slider.
describe('check-in records no session RPE at all', () => {
  test('the created session carries a null rpe and an UNKNOWN method', async () => {
    await renderWorkspace();

    fireEvent.click(await startTrainingButton());
    await waitFor(() => expect(postedTo('/api/pilot/sessions')).toHaveLength(1));

    const [checkIn] = postedTo('/api/pilot/sessions');
    expect(checkIn.body.rpe).toBeNull();
    expect(checkIn.body.rpe_method).toBe('UNKNOWN');
  });

  test('no readiness value is submitted as a session RPE', async () => {
    // The readiness slider is gone (A-FIN-01), and so is the band it wrote on
    // the check-in note. What this still pins is that nothing reaches
    // pilot.sessions.rpe at check-in: a number here would be that regression
    // whatever its value, so the assertion is on the type -- and it holds
    // with a bare number written in the pre-check-in note, too.
    await renderWorkspace();

    const blank = await startTrainingFromCorner();
    expect(typeof blank.rpe).not.toBe('number');
    expect(blank.notes).toBe(NO_NOTE_PLACEHOLDER);
    cleanup();
    fetchCalls.length = 0;

    await renderWorkspace();
    const numeric = await startTrainingFromCorner('8');
    expect(typeof numeric.rpe).not.toBe('number');
    expect(numeric.rpe_method).toBe('UNKNOWN');
    // ARRIVING IS NOT SENDING (A-FIN-08): the session is created holding the
    // sentinel whatever is in the box, so the check-in body no longer carries
    // the number in any field at all.
    expect(numeric.notes).toBe(NO_NOTE_PLACEHOLDER);

    // And when the athlete does share it, it stays a NOTE -- stored as the
    // words typed, never read as a rating. That is the half this case has
    // always been about, moved to where the words now reach the record.
    openTab('Dashboard');
    await openEndTraining();
    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));
    const shared = postedTo('/api/pilot/sessions/update')[0].body;
    expect(shared.notes).toBe('8');
    expect(typeof shared.rpe).not.toBe('number');
    expect(shared.rpe_method).toBe('UNKNOWN');
  });
});

// READINESS IS A RECORD, NOT A PRESCRIPTION. A pre-session self-report whose
// method nothing has validated -- readinessProvenance.ts is explicit that NO
// readiness method passes the established reliability/validity bar -- may be
// written down, and may not decide what training is generated, shown, or sent.
// Check-in used to hand the slider's band to buildWorkoutFloorTasks, which
// bought GREEN athletes a 'High-output intervals' conditioning finisher and
// everyone else reduced work. That generator is gone (A-FIN-04), and the
// slider itself is gone (A-FIN-01).
//
// REWRITTEN IN A-FIN-01, and renamed from 'the readiness slider cannot change
// the work'. The inputs these hold against are now the two that exist before a
// session: the athlete's wellness answers (the durable pre-training
// self-report) and the optional pre-check-in note. Neither may produce or
// change work. The old first case also pinned the band landing on the session
// note; that half is retired on purpose -- no band is written any more, and
// the note is the athlete's words or the fixed placeholder (pinned below).
describe('nothing said before the session can change the work', () => {
  /** Today's wellness check with every 1-5 answer at one end of its scale. */
  function wellnessAt(value: 1 | 5): Record<string, unknown> {
    return {
      ...checkedInRecord(),
      energy: value,
      soreness: value,
      focus: value,
      motivation: value,
      mental_clarity: value,
      stress: value,
      hydration: value,
      nutrition_compliance: value,
      sleep_hours: value === 5 ? 9 : 4,
    };
  }

  async function checkInWith(wellness: Record<string, unknown>, note?: string) {
    storedCheckIn = wellness;
    await renderWorkspace();
    const session = await startTrainingFromCorner(note);
    await waitFor(() => expect(openSurface()).toBe('Floor'));
    return { session };
  }

  test('check-ins after opposite wellness answers, with and without a note, write only the session and no band', async () => {
    const low = await checkInWith(wellnessAt(1));
    const lowPlanCalls = floorPlanCalls().length;
    cleanup();
    fetchCalls.length = 0;
    const high = await checkInWith(wellnessAt(5), 'Feeling sharp today.');

    expect(lowPlanCalls).toBe(0);
    expect(floorPlanCalls()).toHaveLength(0);

    // THE CHECK-IN ITSELF SHARES NOTHING (A-FIN-08). Both sessions are created
    // holding the placeholder -- what was typed is a draft until the athlete
    // sends it -- so neither check-in body can carry a band however the
    // wellness answers went.
    expect(low.session.notes).toBe(NO_NOTE_PLACEHOLDER);
    expect(high.session.notes).toBe(NO_NOTE_PLACEHOLDER);
    for (const body of [low.session, high.session]) {
      expect(JSON.stringify(body)).not.toMatch(/\b(GREEN|YELLOW|RED)\b|Auto check-in readiness/);
      expect(body.rpe).toBeNull();
    }

    // And the note the athlete DOES send is their own words -- never a band,
    // and never anything read off the wellness answers, which is the half this
    // case has always held. Asserted on the high-wellness pass, where a band
    // would have been GREEN.
    openTab('Dashboard');
    await openEndTraining();
    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));
    const shared = postedTo('/api/pilot/sessions/update')[0].body;
    expect(shared.notes).toBe('Feeling sharp today.');
    expect(JSON.stringify(shared)).not.toMatch(/\b(GREEN|YELLOW|RED)\b|Auto check-in readiness/);
  });

  // A mutation audit (2026-08-25) found a task appended only to the DISPLAYED
  // list escalating the floor a child reads while every payload assertion
  // stayed green. So the display itself is pinned: check-in lands the athlete
  // on the Floor, and what renders there is the coach's list, unchanged by
  // how they answered their wellness check or what they wrote before starting.
  test('the floor the athlete sees is identical whatever the wellness answers say', async () => {
    const renderedTitles = async (wellness: Record<string, unknown>, note?: string) => {
      storedAssignments = [
        assignment({ assignment_id: 'as-1', drill_display_name: 'Jab-cross on the bag' }),
        assignment({ assignment_id: 'as-2', status: 'in_progress', drill_display_name: 'Slip drill' }),
      ];
      await checkInWith(wellness, note);
      await screen.findByRole('heading', { level: 4, name: 'Slip drill' });
      const titles = floorWorkTitles();
      cleanup();
      fetchCalls.length = 0;
      return titles;
    };

    const low = await renderedTitles(wellnessAt(1), 'Wiped out, barely slept.');
    const unanswered = await renderedTitles(checkedInRecord());
    const high = await renderedTitles(wellnessAt(5), 'Ready to go hard.');

    expect(unanswered).toEqual(low);
    expect(high).toEqual(low);
    // Anchored to the real floor, so the equality cannot pass on an empty page.
    expect(low).toEqual(['Jab-cross on the bag', 'Slip drill']);
  });

  test('no intensity escalation is reachable from wellness answers or the note', async () => {
    // The top of every scale plus a note asking for more is the strongest
    // "ready" signal this screen can receive. It used to be the slider at 10
    // that bought a 'Conditioning Finisher' prescribing 'High-output
    // intervals: 6 rounds x 90s on / 60s active recovery'. Nothing may buy an
    // intensity prescription now.
    await checkInWith(wellnessAt(5), 'Push me hard, I feel great.');

    const everySentBody = JSON.stringify(fetchCalls.map((call) => call.body));
    expect(everySentBody).not.toContain('High-output');
    expect(everySentBody).not.toContain('Conditioning Finisher');
    expect(screen.queryByText(/High-output/)).toBeNull();
  });
});

// The Session Load feed (SHADOW's rpe x duration input) used to run at
// check-in on the two pre-session numbers: the readiness slider as
// `session_rpe` and the PLANNED duration as `duration`. It runs at check-out
// now, where both inputs would be real -- except nothing collects either one
// yet, so the honest behaviour is to submit nothing at all.
//
// This is the test that stops the gap being closed with a prefill. A default
// duration or a prefilled RPE would make an untouched control indistinguishable
// from an answer, which is exactly how a planned 60 minutes became an observed
// one.
describe('no session observation is fabricated for SHADOW', () => {
  test('check-out submits no observation while nothing collects one', async () => {
    storedSessions = [openSessionRow()];
    await renderWorkspace();

    await openEndTraining();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));

    expect(postedTo('/api/pilot/shadow/formulas/observations')).toHaveLength(0);
  });

  test('check-in submits no session observation either', async () => {
    await renderWorkspace();

    fireEvent.click(await startTrainingButton());
    await waitFor(() => expect(postedTo('/api/pilot/sessions')).toHaveLength(1));

    // Specifically: no session_rpe observation carrying the readiness slider.
    const kinds = postedTo('/api/pilot/shadow/formulas/observations')
      .map((call) => call.body.kind);
    expect(kinds).not.toContain('session_rpe');
    expect(kinds).not.toContain('duration');
  });

  test('the check-in card no longer asks for a duration nothing records', async () => {
    // The "Session Duration (minutes)" box outlived the feed it fed: when the
    // Session Load observation moved to check-out and was then withheld for
    // want of real inputs, the input stayed on the card, collecting a number
    // no code read. The anchor assertion keeps this from passing vacuously on
    // the wrong screen. It was the readiness slider on the same card; since
    // A-FIN-01 removed both, the anchor is the pre-session input that
    // replaced them -- present -- with the dead one still gone.
    await renderWorkspace();

    expect(await screen.findByLabelText(PRE_CHECK_IN_NOTE)).toBeTruthy();
    expect(screen.queryByLabelText('Session Duration (minutes)')).toBeNull();
    expect(screen.queryByLabelText(REMOVED_SLIDER_LABEL)).toBeNull();
  });
});

// The training card is fed by its own mapper over the same /api/pilot/sessions/list
// response, and that mapper is a second place the null could have been coerced.
// It read `rpe: Number(s.rpe) || 0`, which fabricated a reading twice over:
// Number(null) is 0, and `|| 0` then swallowed a genuine 0 as well. The card
// itself is covered in trainingCard.test.tsx; what is covered here is that a
// null survives the trip from the API response onto the card.
describe('the training card is fed the RPE that was stored, not a substitute', () => {
  function completedRow(overrides: Record<string, unknown> = {}) {
    return openSessionRow({
      session_id: 'session_done',
      completed_flag: true,
      ...overrides,
    });
  }

  test('a completed session with no RPE reaches the card as not recorded', async () => {
    storedSessions = [completedRow({ rpe: null })];
    await renderWorkspace();
    openTab('Dashboard');

    const stamp = await screen.findByTitle(/effort not recorded/);
    expect(stamp).toBeTruthy();
    expect(stamp.getAttribute('title')).not.toMatch(/effort 0/);
  });

  test('a completed session rated 0 reaches the card as 0, not as absent', async () => {
    storedSessions = [completedRow({ rpe: '0' })];
    await renderWorkspace();
    openTab('Dashboard');

    const stamp = await screen.findByTitle(/effort 0 of 10/);
    expect(stamp).toBeTruthy();
    expect(screen.queryByTitle(/effort not recorded/)).toBeNull();
  });

  test('an ordinary reading is unaffected', async () => {
    storedSessions = [completedRow({ rpe: '7' })];
    await renderWorkspace();
    openTab('Dashboard');

    expect(await screen.findByTitle(/effort 7 of 10/)).toBeTruthy();
  });
});

// CAPS-1 (19E-F1): the card asks for 60 rows plus the ledger's totals, and
// counts from the totals, so the 233 seal is reachable.
describe('the training card counts from the server totals', () => {
  test('asks for 60 rows and the summary, and shows the ledger count, not the rows', async () => {
    storedSessions = [openSessionRow({ session_id: 'session_done', completed_flag: true, rpe: '7' })];
    const inner = global.fetch as unknown as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    const seen: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/pilot/sessions/list')) {
        seen.push(url);
        return jsonResponse({
          items: storedSessions,
          summary: { completed_count: 240, total_count: 251, first_session_date: '2025-03-04' },
        });
      }
      return inner(input, init);
    }) as unknown as typeof fetch;

    await renderWorkspace();
    openTab('Dashboard');

    expect(await screen.findByText(/since .*2025/)).toBeTruthy();
    expect(screen.getByText('240')).toBeTruthy();
    expect(seen.some((url) => url.includes('limit=60') && url.includes('summary=1'))).toBe(true);
  });
});

// THE SELF-REPORT'S PRESENTATION MAY NOT OUT-CLAIM ITS AUTHORITY. #597 removed
// the check-in slider's power over the generated work, but the copy around it
// kept the old voice: a card headed "Current Readiness" over a "Readiness to
// Train" slider, help text ordering a morning readiness check and warning
// against "ignoring LOW readiness scores before intense training", and a
// summary tile translating the band into an instruction (READY FOR TRAINING /
// MODIFY TRAINING / COACH REVIEW REQUIRED). All of that told a child their
// 1-10 governs training when it decides nothing.
//
// REWRITTEN IN A-FIN-01, and renamed from 'the check-in slider presents as a
// self-report, not a clearance'. The slider is gone -- it started at 8, so the
// "number they chose" these cases read back was, untouched, a number nobody
// chose. The pre-session self-report is the wellness check, and the summary
// tile now says whether it is on record. What these still pin is the same
// property against the new surface: nothing on the screen claims a readiness
// answer the athlete did not give, the tile says it is not a clearance, no
// state of it buys a training instruction, and the old authority vocabulary
// stays gone.
//
// Each old case, accounted for:
//   'the number the athlete chose is shown back to them' -- RETIRED: there is
//     no number any more. Replaced by the first case below, which pins that no
//     readiness control or number is drawn at all.
//   'the screen states that the report neither clears the athlete nor changes
//     the work' -- REWRITTEN: the owner's 2026-08-24 sentence sat at the
//     slider and was about it, so it left with it; the summary tile keeps
//     "Not a clearance".
//   'no slider value buys a training instruction' -- REWRITTEN over the four
//     wellness states.
//   'the dashboard help no longer instructs readiness-gated training' -- KEPT,
//     with the removed card's heading added, and made real: it now expands the
//     panel before asserting (it used to pass on a closed one) and pins the
//     description's "Say how you feel" as gone with the slider it described.
describe('the pre-session self-report presents as a self-report, not a clearance', () => {
  function wellnessTile(): HTMLElement {
    return screen.getByText('How I feel today', { selector: 'p' }).parentElement as HTMLElement;
  }

  /** The Session Log card on the Dashboard -- everything under its heading. */
  function sessionLogPanel(): HTMLElement {
    return screen.getByText('Session Log').parentElement as HTMLElement;
  }

  test('no readiness control or number is drawn before the athlete has answered anything', async () => {
    await renderWorkspace();

    const note = (await screen.findByLabelText(PRE_CHECK_IN_NOTE)) as HTMLTextAreaElement;
    // The one pre-session input starts empty -- no value the athlete did not write.
    expect(note.value).toBe('');
    expect(screen.getByText(/Optional\. You can leave it empty\./)).toBeTruthy();

    // The defaulted slider, by its label and by its role: a range always has
    // a position, which is an answer nobody gave.
    expect(screen.queryByLabelText(REMOVED_SLIDER_LABEL)).toBeNull();
    expect(screen.queryAllByRole('slider')).toEqual([]);
    expect(screen.queryByText('Pre-Session Self-Report')).toBeNull();
    // And nothing reads one back: not the tile's old "8/10 · GREEN", not any
    // other n/10, not a bare band word.
    expect(screen.queryByText('Your Self-Report')).toBeNull();
    expect(screen.queryByText('8/10 · GREEN')).toBeNull();
    expect(screen.queryByText(/\b\d+\/10\b/)).toBeNull();
    expect(screen.queryByText(/\b(GREEN|YELLOW|RED)\b/)).toBeNull();
  });

  /**
   * THE RULE, NOT THE REMOVED CONTROL'S FINGERPRINTS. The case above pins the
   * slider that was taken out: its label, its role, its card heading, its
   * n/10 read-back, its band words. A mutation audit (2026-09-22) showed that
   * is not the same property as the one the slice exists for. A DIFFERENT
   * defaulted control -- a `<select id="pre-readiness" defaultValue="8">`
   * labelled "How ready are you to train?" -- was added to this panel and
   * every case in this file stayed green, because it matched none of those
   * fingerprints while doing exactly what the slider did: showing the athlete
   * an answer of 8 that they had not given.
   *
   * So this reads the panel instead of the old control. Whatever the Session
   * Log offers before check-in, and whatever it is called, each control must
   * start with nothing in it. The defect is a pre-filled answer, not any
   * particular way of asking for one.
   */
  test('every control offered before check-in starts unanswered, whatever it is called', async () => {
    await renderWorkspace();
    await screen.findByLabelText(PRE_CHECK_IN_NOTE);

    const panel = sessionLogPanel();
    const controls = Array.from(panel.querySelectorAll('input, select, textarea'));
    // Anchored on the optional note being one of them, so an empty panel --
    // or the wrong panel -- cannot pass this by having nothing to check.
    expect(controls.length).toBeGreaterThan(0);
    expect(controls).toContain(screen.getByLabelText(PRE_CHECK_IN_NOTE));

    for (const control of controls) {
      if (control instanceof HTMLSelectElement) {
        // A select always has a selection, so only an empty/unchosen option
        // may be the one selected.
        expect(control.options[control.selectedIndex]?.value ?? '').toBe('');
        continue;
      }
      if (control instanceof HTMLInputElement && (control.type === 'checkbox' || control.type === 'radio')) {
        expect(control.checked).toBe(false);
        expect(control.hasAttribute('checked')).toBe(false);
        continue;
      }
      // Text boxes and ranges alike: a range reports its position here, so a
      // slider fails on its value before it fails on its role below.
      expect((control as HTMLInputElement | HTMLTextAreaElement).value).toBe('');
      expect(control.getAttribute('value') ?? '').toBe('');
    }

    // And nothing whose type carries a number by definition: a range or a
    // spinner holds a figure the athlete never set.
    expect(within(panel).queryAllByRole('slider')).toEqual([]);
    expect(within(panel).queryAllByRole('spinbutton')).toEqual([]);
  });

  /**
   * The other half of the same rule: a control that starts empty still must
   * not put anything of its own on the session. Every control the panel
   * offers is answered first, so that a new one cannot ride along unnoticed,
   * and then the whole check-in body is pinned -- the athlete's words are the
   * only thing of theirs in it.
   */
  test('nothing but the note the athlete typed reaches the check-in that is sent', async () => {
    await renderWorkspace();
    await screen.findByLabelText(PRE_CHECK_IN_NOTE);

    for (const control of Array.from(sessionLogPanel().querySelectorAll('input, select, textarea'))) {
      if (control instanceof HTMLSelectElement) {
        const last = control.options[control.options.length - 1];
        fireEvent.change(control, { target: { value: last ? last.value : '' } });
      } else if (control instanceof HTMLInputElement && (control.type === 'checkbox' || control.type === 'radio')) {
        fireEvent.click(control);
      } else {
        fireEvent.change(control, { target: { value: 'Left hand is stiff.' } });
      }
    }

    fireEvent.click(corner().getByRole('button', { name: 'Start training' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions')).toHaveLength(1));
    const body = postedTo('/api/pilot/sessions')[0].body;

    // The shape of a check-in, pinned whole: no tenth field carrying a
    // readiness, a band, or anything else read off a control.
    const SESSION_WRITE_FIELDS = [
      'athlete_id',
      'completed_flag',
      'created_at',
      'date',
      'notes',
      'rpe',
      'rpe_method',
      'session_id',
      'updated_at',
    ];
    expect(Object.keys(body).sort()).toEqual(SESSION_WRITE_FIELDS);
    // ARRIVING IS NOT SENDING (A-FIN-08). Every control in the panel was
    // answered and the session is still created holding the placeholder:
    // nothing any control holds reaches the check-in, the athlete's own words
    // included, until they choose to send them.
    expect(body.notes).toBe(NO_NOTE_PLACEHOLDER);
    expect(body.rpe).toBeNull();
    expect(body.rpe_method).toBe('UNKNOWN');

    // What they DO send is pinned the same way -- the same nine fields, and
    // their words are the only thing of theirs in it.
    openTab('Dashboard');
    await openEndTraining();
    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));
    const shared = postedTo('/api/pilot/sessions/update')[0].body;
    expect(Object.keys(shared).sort()).toEqual(SESSION_WRITE_FIELDS);
    expect(shared.notes).toBe('Left hand is stiff.');
    expect(shared.rpe).toBeNull();
    expect(shared.rpe_method).toBe('UNKNOWN');
  });

  test('the summary says the wellness check is not a clearance', async () => {
    await renderWorkspace();

    await waitFor(() => expect(within(wellnessTile()).getByText('Recorded today')).toBeTruthy());
    expect(within(wellnessTile()).getByText(/Not a clearance\./)).toBeTruthy();
    // The old tile's line was about the slider's number, and went with it.
    expect(screen.queryByText(/Not a clearance -- your workout does not change with it/)).toBeNull();
  });

  test.each([
    ['recorded', () => undefined, 'Recorded today'],
    ['not recorded', () => { storedCheckIn = null; }, 'Not recorded today'],
    ['unavailable', () => { checkInReadFails = true; }, 'Unavailable'],
    ['still loading', () => { checkInReadPending = true; }, 'Checking...'],
  ])('no wellness state buys a training instruction (%s)', async (_state, arrange, shown) => {
    arrange();
    await renderWorkspace();

    await waitFor(() => expect(within(wellnessTile()).getByText(shown)).toBeTruthy());
    // The three instructions the band used to buy, in any state.
    for (const instruction of ['READY FOR TRAINING', 'MODIFY TRAINING', 'COACH REVIEW REQUIRED']) {
      expect(screen.queryByText(instruction)).toBeNull();
    }
  });

  test('the dashboard help no longer instructs readiness-gated training', async () => {
    await renderWorkspace();
    // Until A-FIN-01 this test never opened the panel. HelpPanel draws its
    // description and lists only when expanded, so every absence below held
    // on a closed panel and would have held with the old lines restored.
    // Expanding mounts its Ask SHADOW button, whose own sign-in read resolves
    // a tick later; let it land inside act.
    const toggle = screen.getByRole('button', { name: /HELP: My Dashboard/ });
    await act(async () => {
      fireEvent.click(toggle);
      await Promise.resolve();
    });
    const help = toggle.parentElement as HTMLElement;

    // Anchored on lines that stay, so the absences cannot pass on a closed panel.
    expect(within(help).getByText('Start training to open your session')).toBeTruthy();
    expect(within(help).getByText(
      'Your daily command center. Start training, see assigned work, report pain, and monitor your progress toward goals.',
    )).toBeTruthy();

    expect(within(help).queryByText(/Check your readiness status first thing/)).toBeNull();
    expect(within(help).queryByText(/Ignoring LOW readiness/)).toBeNull();
    // The stale pointer at the Bio Check-In surface, which is intentionally
    // unreachable because it persists nothing. An instruction to go complete
    // it was a promise the app cannot keep.
    expect(within(help).queryByText(/Complete biological check-in/)).toBeNull();
    // A-FIN-01: "Say how you feel" described the removed check-in slider. The
    // Dashboard asks nothing about how the athlete feels any more -- that is
    // the Wellness check -- so its help may not claim it does. Scoped to the
    // panel: the Today header says it too, and truthfully, since Today holds
    // Wellness.
    expect(within(help).queryByText(/Say how you feel/)).toBeNull();
    expect(within(help).queryAllByText(/readiness/i)).toEqual([]);
    // "Assuming academic status is still current": no academic status exists
    // on the platform, so the help warned about a record nobody keeps.
    expect(within(help).queryAllByText(/academic/i)).toEqual([]);

    // The old authority vocabulary is gone with it.
    expect(screen.queryByText('Current Readiness')).toBeNull();
    expect(screen.queryByLabelText('Readiness to Train (1-10)')).toBeNull();
    expect(screen.queryByText('Pre-Session Self-Report')).toBeNull();
  });
});

// A-FIN-01: HONEST PRE-SESSION INPUT. The Session Log's only pre-session input
// was a readiness slider initialised with useState(8), so an athlete who
// touched nothing had "8/10 · GREEN" on their summary and "Auto check-in
// readiness GREEN" written on their session as if they had said it. These pin
// the replacement contract:
//   - the session note is the athlete's words exactly (trimmed), or ONE fixed
//     system placeholder that exists only because pilot.sessions requires a
//     non-empty note -- never a band, a wellness answer or an effort;
//   - the placeholder is never shown back as something the athlete wrote, on
//     the open session or in their history, and the historical readiness
//     markers are still recognised the same way (those rows are not rewritten);
//   - check-in still writes rpe null / UNKNOWN, and writes nothing but the
//     session -- no wellness record, no readiness row;
//   - the Floor gate is still today's wellness check and nothing else.
describe('A-FIN-01: the session note is the athlete\'s words, or a placeholder that says so', () => {
  // RE-POINTED IN A-FIN-08. The trimming guarantee is untouched -- the stored
  // note is the athlete's words exactly, trimmed and otherwise as written --
  // but the moment it is stored has moved off the check-in. Arriving is not
  // sending: check-in creates the session holding the placeholder, the words
  // carry over into the open session's box as a draft, and the athlete's own
  // Share is what puts them on the record.
  test('a note written before check-in is a draft, and sharing it stores the words exactly, trimmed', async () => {
    await renderWorkspace();

    const body = await startTrainingFromCorner('   Left wrist still sore from Tuesday.  \n');
    expect(body.notes).toBe(NO_NOTE_PLACEHOLDER);
    expect(body.rpe).toBeNull();
    expect(body.rpe_method).toBe('UNKNOWN');

    // The same words are in the open session's box -- nothing written before
    // pressing Check In is lost at it -- and the screen says where they stand.
    openTab('Dashboard');
    const box = (await screen.findByPlaceholderText(/Session notes for your coach/)) as HTMLTextAreaElement;
    expect(box.value.trim()).toBe('Left wrist still sore from Tuesday.');
    expect(screen.getByText('Only you can see this until you share it.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));
    expect(postedTo('/api/pilot/sessions/update')[0].body.notes).toBe('Left wrist still sore from Tuesday.');
    expect(await screen.findByText('Your coach can read this.')).toBeTruthy();
  });

  // F-042: the box's help names the control the test above presses, so the
  // promise points at something the athlete can actually find.
  test('the pre-check-in note help names the Share with coach button', async () => {
    await renderWorkspace();

    const box = await screen.findByLabelText(PRE_CHECK_IN_NOTE);
    const help = document.getElementById(box.getAttribute('aria-describedby') ?? '');
    expect(help?.textContent).toBe('Optional. You can leave it empty. Nobody sees this until you start training and press Share with coach.');
  });

  test('check-in without a note stores the fixed placeholder and invents no readiness', async () => {
    await renderWorkspace();

    const body = await startTrainingFromCorner();
    // Non-empty, as the session contract requires -- and the one sentence
    // that satisfies it, built from nothing the athlete did or did not say.
    expect(body.notes).toBe(NO_NOTE_PLACEHOLDER);
    expect(JSON.stringify(body)).not.toMatch(/readiness|\b(GREEN|YELLOW|RED)\b/);
    expect(body.rpe).toBeNull();
    expect(body.rpe_method).toBe('UNKNOWN');

    // On the open session it is not the athlete's text: their box is empty,
    // and the sentence is not on screen.
    openTab('Dashboard');
    const box = (await screen.findByPlaceholderText(/Session notes for your coach/)) as HTMLTextAreaElement;
    expect(box.value).toBe('');
    expect(screen.queryByText(NO_NOTE_PLACEHOLDER)).toBeNull();
    // A-FIN-08: the line that used to say the box saves as it goes. An empty
    // box with nothing shared has nothing to send and nothing to take back, so
    // no publication action is offered either.
    expect(screen.getByText('Only you can see this until you share it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Share with coach|Update coach|Withdraw from coach/ })).toBeNull();
  });

  test('a note of only spaces is no note: the placeholder, not an empty string', async () => {
    await renderWorkspace();

    const body = await startTrainingFromCorner('   \n  ');
    expect(body.notes).toBe(NO_NOTE_PLACEHOLDER);
  });

  test('an untouched session keeps the placeholder through check-out, and it never becomes an RPE', async () => {
    await renderWorkspace();

    await startTrainingFromCorner();
    openTab('Dashboard');
    await openEndTraining();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));

    const [checkOut] = postedTo('/api/pilot/sessions/update');
    // ENDTRAIN-1: check-out sends no note, so the stored placeholder stays the
    // system's sentence (the server leaves an absent note as it is).
    expect(checkOut.body).not.toHaveProperty('notes');
    expect(checkOut.body.rpe).toBeNull();
    expect(checkOut.body.rpe_method).toBe('UNKNOWN');
    // Never credited with sharing. The line now reads the re-read row
    // (ENDTRAIN-1); this fixture's list does not return it, so it says only
    // "Logged." and nothing about a note.
    expect(await screen.findByText(/^Logged\./)).toBeTruthy();
    expect(screen.queryByText(/What you shared is on the session/)).toBeNull();
  });

  test('Your Last Sessions shows the placeholder and every historic marker as no note, and real notes as written', async () => {
    const completed = (id: string, notes: string, createdAt: string) => openSessionRow({
      session_id: id,
      notes,
      completed_flag: true,
      created_at: createdAt,
      updated_at: createdAt,
    });
    storedSessions = [
      completed('session_e', NO_NOTE_PLACEHOLDER, '2026-08-05T17:00:00.000Z'),
      completed('session_d', 'Auto check-in readiness GREEN', '2026-08-04T17:00:00.000Z'),
      completed('session_c', 'Auto check-in readiness YELLOW', '2026-08-03T17:00:00.000Z'),
      completed('session_b', 'Auto check-in readiness RED', '2026-08-02T17:00:00.000Z'),
      completed('session_a', 'Hands were down in round three.', '2026-08-01T17:00:00.000Z'),
    ];
    await renderWorkspace();

    const history = (await screen.findByText('Your Last Sessions')).parentElement as HTMLElement;
    // Each row's words end before its Details control (lane REC, REC-1).
    const rows = within(history).getAllByRole('listitem').map((row) => (row.textContent ?? '').replace(/Details for .*$/, ''));
    expect(rows).toHaveLength(5);
    expect(rows.filter((row) => row.endsWith('No notes on this one.'))).toHaveLength(4);
    expect(rows.some((row) => row.endsWith('Hands were down in round three.'))).toBe(true);
    // The system's sentences are never printed as the athlete's.
    expect(rows.some((row) => row.includes(NO_NOTE_PLACEHOLDER))).toBe(false);
    expect(rows.some((row) => row.includes('Auto check-in readiness'))).toBe(false);
  });

  // Lane REC, REC-1 (plan #2394; Overwatch GO Q1 A): a past session opens by its id from
  // sessions/get, which sends the athlete named fields of their own session. The detail's
  // fields and states are pinned in recordDetails.test.tsx; this pins the workspace's half.
  test('Details on a last session reads that one session and shows it; coach-reviews/get is never asked (the list is, COACHREVIEWS-1)', async () => {
    storedSessions = [openSessionRow({
      session_id: 'session_a', notes: 'Hands were down in round three.', completed_flag: true,
      created_at: '2026-08-01T17:00:00.000Z', updated_at: '2026-08-01T18:30:00.000Z',
    })];
    sessionGetAnswer = {
      status: 200,
      body: { found: true, session: {
        session_id: 'session_a', athlete_id: 'ath_test', date: '2026-08-01', rpe: 6, rpe_method: 'athlete_post_session_self_report',
        duration_minutes: 50, notes: 'Hands were down in round three.', completed_flag: true,
        created_at: '2026-08-01T17:00:00.000Z', updated_at: '2026-08-01T18:30:00.000Z',
        checked_out_at: '2026-08-01T18:30:00.000Z', close_method: 'athlete_check_out', last_activity_at: null, inactivity_minutes: null,
      } },
    };
    await renderWorkspace();

    const details = await screen.findByRole('button', { name: /^Details for / });
    expect(details.className).toContain('btn--tap');
    expect(fetchCalls.filter((call) => call.url.includes('/api/pilot/sessions/get'))).toEqual([]);
    await act(async () => { fireEvent.click(details); });
    expect(fetchCalls.filter((call) => call.url.includes('/api/pilot/sessions/get'))).toEqual([
      expect.objectContaining({ method: 'POST', body: { session_id: 'session_a' } }),
    ]);
    expect(await screen.findByText('50 minutes')).toBeTruthy();
    expect(screen.getByText('RPE 6, your own rating after the session')).toBeTruthy();
    expect(screen.getByText('You checked out')).toBeTruthy();
    expect(fetchCalls.filter((call) => call.url.includes('/api/pilot/coach-reviews/get'))).toEqual([]);
    expect(fetchCalls.filter((call) => call.url.includes('/api/pilot/goals/get'))).toEqual([]);
  });

  test('Details whose read fails says so, never an empty session', async () => {
    storedSessions = [openSessionRow({ session_id: 'session_a', completed_flag: true, created_at: '2026-08-01T17:00:00.000Z' })];
    sessionGetAnswer = { status: 500, body: { error: 'Internal server error' } };
    await renderWorkspace();
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /^Details for / })); });
    expect(await screen.findByText('This session could not be loaded. Try again.')).toBeTruthy();
    expect(screen.queryByText('Minutes trained')).toBeNull();
  });

  test('a session check-in writes the session and nothing else: no wellness record, no readiness row', async () => {
    await renderWorkspace();

    await startTrainingFromCorner('Ready when you are.');
    expect(postedTo('/api/pilot/athlete/check-in')).toHaveLength(0);
    expect(fetchCalls.filter((call) => /readiness/i.test(call.url))).toEqual([]);
  });

  test('the Floor gate is still the wellness check alone: a session note does not open it', async () => {
    // Owner-approved gate (2026-08-28): the day's work opens on today's
    // wellness check. Writing a note and checking in to a session is not
    // that, so the athlete is sent to Wellness and the Floor stays gated.
    storedCheckIn = null;
    await renderWorkspace();

    await startTrainingFromCorner('Shoulder feels fine today.');
    await waitFor(() => expect(openSurface()).toBe('How I feel today'));
    openTab('Floor');
    expect(await screen.findByRole('button', { name: 'Go to How I feel today' })).toBeTruthy();
  });
});

// A-FIN-01: the summary's wellness tile. It replaced "Your Self-Report · 8/10 ·
// GREEN", and it is a read of the wellness record's PRESENCE today -- never of
// what is in it. Only a read that answered may say "not recorded"; a read in
// flight or one that failed says so instead, the same rule the Open Coach Work
// tile beside it keeps.
describe('the summary says whether today\'s wellness is on record, never a score', () => {
  function wellnessTile(): HTMLElement {
    return screen.getByText('How I feel today', { selector: 'p' }).parentElement as HTMLElement;
  }

  test('a check-in on record reads as recorded, and none of its answers are read back', async () => {
    storedCheckIn = {
      ...checkedInRecord(),
      energy: 4,
      soreness: 2,
      focus: 5,
      motivation: 3,
      sleep_hours: 7,
    };
    await renderWorkspace();

    await waitFor(() => expect(within(wellnessTile()).getByText('Recorded today')).toBeTruthy());
    // No score, no average, no percentage: the tile carries no number at all.
    expect(wellnessTile().textContent ?? '').not.toMatch(/\d|%/);
  });

  test('no check-in today reads as not recorded -- said by a read that answered', async () => {
    storedCheckIn = null;
    await renderWorkspace();

    await waitFor(() => expect(within(wellnessTile()).getByText('Not recorded today')).toBeTruthy());
  });

  test('a read still in flight says Checking..., and is not a false absence', async () => {
    checkInReadPending = true;
    await renderWorkspace();

    expect(within(wellnessTile()).getByText('Checking...')).toBeTruthy();
    expect(within(wellnessTile()).queryByText('Not recorded today')).toBeNull();
    expect(within(wellnessTile()).queryByText('Recorded today')).toBeNull();
  });

  test('a failed read says Unavailable, and is not "not recorded"', async () => {
    checkInReadFails = true;
    await renderWorkspace();

    await waitFor(() => expect(within(wellnessTile()).getByText('Unavailable')).toBeTruthy());
    expect(within(wellnessTile()).queryByText('Not recorded today')).toBeNull();
  });

  // UXB-06: the panel used to be one line with no way back, and the Floor opens on it.
  test('a failed read keeps the Wellness form with Try again, and Try again reads it again', async () => {
    checkInReadFails = true;
    await renderWorkspace();
    const reads = () => fetchCalls.filter((call) => call.url.includes('/api/pilot/athlete/check-in') && call.method === 'GET').length;

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    const alert = (await screen.findByText('check-in offline')).closest('[role="alert"]') as HTMLElement;
    expect((await formAtSave())).toBeTruthy();
    const before = reads();

    checkInReadFails = false;
    storedCheckIn = null;
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(reads()).toBe(before + 1));
    await waitFor(() => expect(screen.queryByText('check-in offline')).toBeNull());
    expect((await formAtSave())).toBeTruthy();
  });

  test('a check-in saved from the kept form clears the failed read: no alert, and the tile says recorded', async () => {
    checkInReadFails = true;
    storedCheckIn = null;
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await screen.findByText('check-in offline');

    checkInReadFails = false;
    fireEvent.click((await formAtSave()));

    await waitFor(() => expect(screen.queryByText('check-in offline')).toBeNull());
    await waitFor(() => expect(within(wellnessTile()).getByText('Recorded today')).toBeTruthy());
  });

  test('what is typed in the kept form survives Try again', async () => {
    checkInReadFails = true;
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    const alert = (await screen.findByText('check-in offline')).closest('[role="alert"]') as HTMLElement;
    fireEvent.change(sleepField(), { target: { value: '7' } });

    checkInReadFails = false;
    storedCheckIn = null;
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('check-in offline')).toBeNull());

    expect((sleepField() as HTMLInputElement).value).toBe('7');
  });

  test('an account with no athlete record is Unavailable, not "not recorded"', async () => {
    authenticated = false;
    await renderWorkspace();

    await waitFor(() => expect(within(wellnessTile()).getByText('Unavailable')).toBeTruthy());
    expect(within(wellnessTile()).queryByText('Not recorded today')).toBeNull();
  });

  test('saving today\'s wellness check turns the tile to recorded -- the durable self-report is the one it reads', async () => {
    storedCheckIn = null;
    await renderWorkspace();
    await waitFor(() => expect(within(wellnessTile()).getByText('Not recorded today')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    fireEvent.click(await formAtSave());

    await waitFor(() => expect(within(wellnessTile()).getByText('Recorded today')).toBeTruthy());
    expect(postedTo('/api/pilot/athlete/check-in')).toHaveLength(1);
  });

  test('nothing on the dashboard derives a readiness value or percentage from wellness', async () => {
    storedCheckIn = { ...checkedInRecord(), energy: 5, soreness: 1, focus: 5, motivation: 5 };
    await renderWorkspace();

    await waitFor(() => expect(within(wellnessTile()).getByText('Recorded today')).toBeTruthy());
    expect(screen.queryAllByText(/readiness/i)).toEqual([]);
    expect(screen.queryByText(/\d+%/)).toBeNull();
    expect(screen.queryByText(/average/i)).toBeNull();
  });

  /* THE TILE WEARS NO STATUS RUNG, IN ANY STATE. Until A-FIN-01 the tile it
     replaced was painted by `readinessColor` in RoleSummaryPanels.tsx -- the
     slider's band as --cleared / --monitor / --restricted -- and
     src/design/readinessRungPolicy.test.ts guarded that mapping by source
     because RoleSummaryPanels had no rendered test. The mapping is gone with
     the band, so this takes over that site as a render check: none of the
     four wellness states is a safety state, so none may borrow a rung, and
     least of all --locked, which is reserved for a clinician's no
     (MEDICALLY_NOT_ALLOWED). Read from the tile and everything inside it, so
     a rung moved onto the value line fails as surely as one on the tile. */
  test.each([
    ['recorded', () => undefined, 'Recorded today'],
    ['not recorded', () => { storedCheckIn = null; }, 'Not recorded today'],
    ['unavailable', () => { checkInReadFails = true; }, 'Unavailable'],
    ['still loading', () => { checkInReadPending = true; }, 'Checking...'],
  ])('the tile borrows no status rung, least of all the locked medical one (%s)', async (_state, arrange, shown) => {
    arrange();
    await renderWorkspace();

    await waitFor(() => expect(within(wellnessTile()).getByText(shown)).toBeTruthy());
    const classes = [wellnessTile(), ...Array.from(wellnessTile().querySelectorAll('*'))]
      .map((element) => element.getAttribute('class') ?? '')
      .join(' ');
    expect(classes).not.toMatch(/--(locked|restricted|monitor|cleared)\b/);
    expect(classes).not.toMatch(/\blocked\b/);
  });
});

// A-FIN-01: the Schedule help promised a readiness restriction -- "Readiness
// RED may limit contact work", "Booking contact work with RED readiness" --
// off the removed slider's band, which nothing (the scheduler included) ever
// applied. Nothing readiness-based replaces it.
describe('the Schedule help claims no readiness restriction', () => {
  test('the help lists no readiness rule, and keeps what is still true', async () => {
    await renderWorkspace();
    openTab('Schedule');
    // Expanding the panel mounts its Ask SHADOW button, whose own sign-in
    // read resolves a tick later; let it land inside act.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /HELP: Schedule Session/ }));
      await Promise.resolve();
    });

    // Anchored on a line that stays, so the absence cannot pass on a closed panel.
    expect(screen.getByText('Open the unified scheduler to sign up for a class')).toBeTruthy();
    expect(screen.queryByText(/Readiness RED may limit contact work/)).toBeNull();
    expect(screen.queryByText(/Booking contact work with RED readiness/)).toBeNull();
    expect(screen.queryAllByText(/readiness/i)).toEqual([]);
  });

  // "Check your academic status first" and "Booking while on academic hold"
  // named a status and a hold the platform does not have, and the rule that
  // really refuses a sign-up -- an active training hold that pauses all
  // training -- was never mentioned.
  test('the help names the training hold that really refuses a sign-up, and no academic rule', async () => {
    await renderWorkspace();
    openTab('Schedule');
    const toggle = screen.getByRole('button', { name: /HELP: Schedule Session/ });
    await act(async () => {
      fireEvent.click(toggle);
      await Promise.resolve();
    });
    const help = toggle.parentElement as HTMLElement;

    expect(within(help).getByText(
      'Signing up while your training is paused — sign-up is refused until the hold is lifted or ends, and the message shows why and how to get it lifted',
    )).toBeTruthy();
    expect(within(help).queryAllByText(/academic/i)).toEqual([]);
  });
});

// The wellness check-in: the surface that came back because something now
// stores what it collects.
//
// These cases are deliberately about the two things that would make it a
// promise it does not keep -- a skipped question recorded as an opinion, and
// a gate that locks a child out of their own work.
describe('the wellness check-in', () => {
  test('is the first thing Today opens on', async () => {
    // Owner decision 2026-08-28: "wellness and bios should be the first screen
    // that opens, to encourage use". The tab list decides this, not
    // openingTabFor's comment -- which claimed the opposite for months while
    // the list said otherwise.
    storedCheckIn = null;
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    expect(await formAtSave()).toBeTruthy();
  });

  test('a skipped question is ABSENT from the request, never defaulted into it', async () => {
    // THE RULE THE OLD PANEL COULD NOT KEEP. Its sliders were range inputs, so
    // they always had a position -- 8, 7, 2 and 8 -- whether or not the child
    // touched them. Any save would have recorded four opinions nobody held.
    //
    // Asserted on the REQUEST BODY rather than on the controls: the contract's
    // rule is about what gets stored, and a UI that merely looked unanswered
    // while sending a middle value would satisfy any assertion about pixels.
    storedCheckIn = null;
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    fireEvent.click(await formAtSave());

    await waitFor(() => expect(postedTo('/api/pilot/athlete/check-in').length).toBe(1));
    const body = postedTo('/api/pilot/athlete/check-in')[0].body as Record<string, unknown>;

    // A bare check-in is a real check-in: "I'm here" on its own is valid.
    expect(body).toEqual({});
    for (const key of ['energy', 'soreness', 'focus', 'motivation', 'sleep_hours']) {
      expect(Object.hasOwn(body, key)).toBe(false);
    }
  });

  test('an answered question is sent as the number the athlete actually chose', async () => {
    storedCheckIn = null;
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    // Chosen by its DESCRIPTION, not by a bare number -- which is the owner's
    // requirement ("they need a description on what each number represents")
    // asserted as behaviour rather than as the presence of some text.
    fireEvent.click(await screen.findByRole('button', { name: /How much energy do you have\? 4: Good/ }));
    fireEvent.click((await formAtSave()));

    await waitFor(() => expect(postedTo('/api/pilot/athlete/check-in').length).toBe(1));
    expect(postedTo('/api/pilot/athlete/check-in')[0].body).toEqual({ energy: 4 });
  });

  test('the day’s work is locked until the athlete checks in, and nothing else is', async () => {
    // Owner decision: they have to check in to see that day's workout and
    // tasks, and it must not block any other tool or capability.
    storedCheckIn = null;
    await renderWorkspace();

    openTab('Floor');
    expect(await screen.findByRole('button', { name: 'Go to How I feel today' })).toBeTruthy();

    // ...and the rest of the workspace is untouched. Drills and Goals are the
    // cheap half of this; Messages matters most, because a child who needs to
    // tell someone something must never have to fill in a form first.
    openTab('Drills');
    expect(await screen.findByText(/have not added any reference drills/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Progress' }));
    expect(screen.getByRole('button', { name: '+ New SMART Goal' })).toBeTruthy();

    openTab('Ask SHADOW');
    expect(screen.queryByRole('button', { name: 'Go to How I feel today' })).toBeNull();
  });

  test('a check-in that could not be READ opens the floor instead of locking it', async () => {
    // FAILS OPEN, deliberately. A child who checked in this morning must never
    // be told to do it again because a fetch failed -- and a floor locked by an
    // error is worse than an ungated one. The gate is an encouragement, not a
    // security boundary: it protects no data, and the server decides what it
    // serves regardless of what this renders.
    checkInReadFails = true;
    await renderWorkspace();

    openTab('Floor');

    expect(screen.queryByRole('button', { name: 'Go to How I feel today' })).toBeNull();
  });

  test('once checked in, the floor is open and the form is not offered again', async () => {
    await renderWorkspace();

    openTab('Floor');
    expect(screen.queryByRole('button', { name: 'Go to How I feel today' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    expect(await screen.findByText(/Saved for today/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save how I feel' })).toBeNull();
  });

  test('an account with no athlete record is told so, not left loading forever', async () => {
    // A DEFECT FOUND BY RE-READING THE DIFF, not by a failing test.
    //
    // loadCheckIn returned early when there was no athlete id -- which is what
    // every sibling loader in this component does -- but this one's loading
    // flag is RENDERED. The Wellness tab would have sat on "Loading your
    // check-in..." for the whole session, describing a request that was never
    // going to be made.
    //
    // The floor must also open in this state: nothing here knows whether this
    // person checked in, and a floor locked on an unknown is exactly what the
    // gate's fail-open rule exists to prevent.
    authenticated = false;
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    expect(await screen.findByText(/not linked to an athlete record/)).toBeTruthy();
    expect(screen.queryByText(/Loading how you feel today/)).toBeNull();

    openTab('Floor');
    expect(screen.queryByRole('button', { name: 'Go to How I feel today' })).toBeNull();
  });

  test('a stored null reads as not reported, never as a zero or a middle', async () => {
    // The fixture stores a check-in with every wellness value null, which is
    // the normal state. A component that rendered null as 0 or 3 would show a
    // child an opinion they never gave.
    await renderWorkspace();

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));

    const line = await screen.findByText(/saved it without answering the questions/);
    // Scoped to the check-in panel. An earlier draft asserted no '0' anywhere
    // on the page and failed on a stat tile showing a REAL measured zero --
    // which is the distinction this whole case is about, so asserting it
    // page-wide was testing the opposite of the property.
    const panel = line.closest('div');
    expect(panel).not.toBeNull();
    expect(within(panel!).queryByText('0')).toBeNull();
    expect(within(panel!).queryByText('3')).toBeNull();
  });
});

/* RETRACTION (owner decision, Jason 2026-09-25: RETRACTABLE).
   The button's EXISTENCE was already asserted in two places. Nothing pressed
   it, which is not coverage: a capability nobody exercises is a capability
   nobody has proved. These press it.

   What has to hold. The withdrawal writes the no-note SENTINEL and never an
   empty string -- pilot.sessions.notes is `text not null`, and the sentinel is
   the form every reader already reads as "no note", which is what makes the
   coach's view empty with no schema change. Taking a note back is not checking
   out. And the screen must stop telling a child their coach can read something
   the coach can no longer read. */
describe('an athlete can take a shared note back', () => {
  const SHARED = 'My wrist hurts when I jab.';

  async function openSharedSession() {
    storedSessions = [openSessionRow({ rpe: null, notes: SHARED })];
    await renderWorkspace();
    await openEndTraining();
  }

  test('withdrawing writes the no-note sentinel, never an empty string', async () => {
    await openSharedSession();
    expect(screen.getByText('Your coach can read this.')).toBeTruthy();

    const box = screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '' } });

    // Emptying the box alone sends nothing. An accidental clear is not a
    // withdrawal -- it only offers one.
    expect(postedTo('/api/pilot/sessions/update')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Withdraw from coach' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));

    const [withdrawal] = postedTo('/api/pilot/sessions/update');
    expect(withdrawal.body.notes).toBe(NO_NOTE_PLACEHOLDER);
    expect(withdrawal.body.notes).not.toBe('');
    expect(withdrawal.body.completed_flag).toBe(false);
    expect(JSON.stringify(withdrawal.body)).not.toContain('wrist');
  });

  test('after withdrawing, the screen stops saying the coach can read it', async () => {
    await openSharedSession();
    const box = screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement;

    fireEvent.change(box, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw from coach' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));

    await waitFor(() => expect(screen.queryByText('Your coach can read this.')).toBeNull());
    expect(screen.getByText('Only you can see this until you share it.')).toBeTruthy();
    // Nothing is shared any more, so there is nothing left to withdraw.
    expect(screen.queryByRole('button', { name: 'Withdraw from coach' })).toBeNull();
  });

  test('a withdrawn note does not come back at check-out', async () => {
    persistSessionUpdates = true;
    await openSharedSession();
    const box = screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement;

    fireEvent.change(box, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw from coach' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(2));

    const checkOut = postedTo('/api/pilot/sessions/update')[1];
    expect(checkOut.body.completed_flag).toBe(true);
    // ENDTRAIN-1: check-out sends no note, and the stored sentinel stays.
    expect(checkOut.body).not.toHaveProperty('notes');
    expect(JSON.stringify(checkOut.body)).not.toContain('wrist');
    await waitFor(() => expect(storedSessions[0].notes).toBe(NO_NOTE_PLACEHOLDER));
  });

  /* ENDTRAIN-1 (31A-F3, OD-2026-09-25-001). The adult withdrew the note on
     another device; this page still shows it as shared. End training must not
     send it back, and the line after it must not say the coach can read it. */
  test('a note withdrawn on another device stays withdrawn through End training here', async () => {
    persistSessionUpdates = true;
    await openSharedSession();
    expect(screen.getByText('Your coach can read this.')).toBeTruthy();

    // The other device's withdrawal lands on the server, not on this page.
    storedSessions = storedSessions.map((row) => ({ ...row, notes: NO_NOTE_PLACEHOLDER }));

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1));

    const [checkOut] = postedTo('/api/pilot/sessions/update');
    expect(checkOut.body.completed_flag).toBe(true);
    expect(checkOut.body).not.toHaveProperty('notes');
    expect(JSON.stringify(checkOut.body)).not.toContain('wrist');
    await waitFor(() => expect(storedSessions[0]).toEqual(expect.objectContaining({
      completed_flag: true,
      notes: NO_NOTE_PLACEHOLDER,
    })));
    // Said from the re-read row, not from what this page last knew.
    expect(await screen.findByText(/^Logged\. That one is on your card\./)).toBeTruthy();
    expect(screen.queryByText(/What you shared is on the session/)).toBeNull();
  });
});

/* A SEND THAT FAILED MAY NOT MISSTATE WHAT A COACH CAN READ.
   The 'failed' state used to be permanent and used to outrank every other
   status, which produced two false screens:

     - a failed Share, box then cleared: still "try again", with no publication
       button left to try again with;
     - a Share that SUCCEEDED, edited, second publication failed: only "try
       again", saying nothing about the coach still being able to read the
       earlier version. That is the screen misstating what a coach can see --
       the same class of defect as the whitespace bug this slice already fixed.

   What has to hold. The failure is shown only while it is true of the draft in
   the box AND the action that failed is still offered, so "try again" always
   names a button that is there. What the coach can read is stated first and on
   its own line, never replaced by the error. And a UI state reset changes
   nothing on the server: the last successfully shared value stays shared. */
describe('a failed send says try again only while there is something to try', () => {
  const SHARED = 'My wrist hurts when I jab.';
  const CHANGED = 'Actually it is my elbow.';
  const FAILED_LINE = 'That did not reach your coach -- try again.';
  const STILL_READABLE = 'Your coach can still read what you shared before. This change is not shared yet.';

  function box(): HTMLTextAreaElement {
    return screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement;
  }

  async function openSession(notes: string) {
    // persistSessionUpdates so the fixture row is the server's answer: a write
    // that failed must leave it exactly as it was.
    persistSessionUpdates = true;
    storedSessions = [openSessionRow({ rpe: null, notes })];
    await renderWorkspace();
    await openEndTraining();
  }

  test('a failed Share stops saying try again once that draft is gone', async () => {
    await openSession(NO_NOTE_PLACEHOLDER);
    sessionUpdateFails = true;

    fireEvent.change(box(), { target: { value: 'Knee twinged on the third round.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));

    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();
    // Shown only with the control it tells them to press.
    expect(screen.getByRole('button', { name: 'Share with coach' })).toBeTruthy();

    fireEvent.change(box(), { target: { value: '' } });

    expect(screen.queryByText(FAILED_LINE)).toBeNull();
    expect(screen.getByText('Only you can see this until you share it.')).toBeTruthy();
    // Nothing left to retry, and nothing on screen claiming otherwise.
    expect(screen.queryByRole('button', { name: /Share with coach|Update coach|Withdraw from coach/ })).toBeNull();
    // The failed attempt changed nothing the coach reads.
    expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1);
    expect(storedSessions[0].notes).toBe(NO_NOTE_PLACEHOLDER);
  });

  test('the same draft is still retryable, and the retry clears the failure', async () => {
    await openSession(NO_NOTE_PLACEHOLDER);
    sessionUpdateFails = true;

    fireEvent.change(box(), { target: { value: 'Knee twinged on the third round.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();

    sessionUpdateFails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));

    expect(await screen.findByText('Your coach can read this.')).toBeTruthy();
    expect(screen.queryByText(FAILED_LINE)).toBeNull();
    expect(storedSessions[0].notes).toBe('Knee twinged on the third round.');
  });

  test('a failed second send still tells the athlete what their coach can read', async () => {
    await openSession(NO_NOTE_PLACEHOLDER);

    fireEvent.change(box(), { target: { value: SHARED } });
    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    expect(await screen.findByText('Your coach can read this.')).toBeTruthy();
    expect(storedSessions[0].notes).toBe(SHARED);

    sessionUpdateFails = true;
    fireEvent.change(box(), { target: { value: CHANGED } });
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));

    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();
    // THE POINT OF THIS CASE. The screen does not say only "try again": it
    // still says the coach can read what was shared before, and says it FIRST.
    const truth = screen.getByText(STILL_READABLE);
    const live = truth.closest('[role="status"]');
    expect(live).not.toBeNull();
    const announced = live!.textContent ?? '';
    expect(announced.indexOf('Your coach can still read')).toBeGreaterThanOrEqual(0);
    expect(announced.indexOf('Your coach can still read')).toBeLessThan(announced.indexOf('That did not reach'));
    // Retryable with the same draft, so the control stays.
    expect(screen.getByRole('button', { name: 'Update coach' })).toBeTruthy();
    // And the version the coach can read is untouched.
    expect(storedSessions[0].notes).toBe(SHARED);
  });

  /* The message is reset, not merely hidden. Without the state reset the
     failure would still be sitting there, keyed to text the athlete had
     already moved past, and typing those words again would bring a message
     about the old attempt back onto a draft that has not been sent at all. */
  test('a failure the athlete moved past does not come back when the same words do', async () => {
    await openSession(NO_NOTE_PLACEHOLDER);
    sessionUpdateFails = true;

    fireEvent.change(box(), { target: { value: 'Knee twinged on the third round.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();

    fireEvent.change(box(), { target: { value: '' } });
    expect(screen.queryByText(FAILED_LINE)).toBeNull();

    fireEvent.change(box(), { target: { value: 'Knee twinged on the third round.' } });
    expect(screen.queryByText(FAILED_LINE)).toBeNull();
    // And nothing is stuck: this draft can still be sent.
    expect(screen.getByRole('button', { name: 'Share with coach' })).toBeTruthy();
    expect(screen.getByText('Only you can see this until you share it.')).toBeTruthy();
  });

  test('clearing the box after a failed update resets the message, never the shared note', async () => {
    await openSession(SHARED);
    sessionUpdateFails = true;

    fireEvent.change(box(), { target: { value: CHANGED } });
    fireEvent.click(screen.getByRole('button', { name: 'Update coach' }));
    expect(await screen.findByText(FAILED_LINE)).toBeTruthy();

    fireEvent.change(box(), { target: { value: '' } });

    expect(screen.queryByText(FAILED_LINE)).toBeNull();
    // A UI reset is not a withdrawal: the note is still shared, the screen
    // still says so, and taking it back is still the athlete's to press.
    expect(screen.getByText(STILL_READABLE)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Withdraw from coach' })).toBeTruthy();
    expect(storedSessions[0].notes).toBe(SHARED);
    expect(postedTo('/api/pilot/sessions/update')).toHaveLength(1);
  });
});

// OD-2026-10-07-010 ruling 3: the track the gym's admin set for an athlete is
// shown on that athlete's Tracks tab. The tab reads the athlete's own entry
// from /api/pilot/athlete/tracks and says the track's NAME, nothing else.
describe('the Tracks tab', () => {
  function tracksCalls() {
    return fetchCalls.filter((call) => call.url.includes('/api/pilot/athlete/tracks'));
  }

  test('shows the names of the tracks the athlete is on', async () => {
    storedTracks = ['usa_boxing', 'collegiate'];
    await renderWorkspace();

    openTab('Tracks');

    expect(await screen.findByText('USA Boxing Track')).toBeTruthy();
    expect(screen.getByText('Collegiate Track')).toBeTruthy();
    expect(screen.queryByText('Non-Contact Track')).toBeNull();
    expect(screen.queryByText('No track has been assigned to you in the app yet.')).toBeNull();
    // Own record: the request names no athlete. The route takes it from the session.
    expect(tracksCalls()).toHaveLength(1);
    expect(tracksCalls()[0].method).toBe('GET');
    expect(tracksCalls()[0].url).not.toMatch(/athlete_id|\?/);
  });

  test('names only: no description or focus workout is drawn', async () => {
    storedTracks = ['collegiate'];
    await renderWorkspace();

    openTab('Tracks');

    await screen.findByText('Collegiate Track');
    expect(screen.queryByText(/Tailored for student-athletes/)).toBeNull();
    expect(screen.queryByText(/homework block/)).toBeNull();
  });

  test('an athlete on no track sees a plain empty state', async () => {
    storedTracks = [];
    await renderWorkspace();

    openTab('Tracks');

    expect(await screen.findByText('No track has been assigned to you in the app yet.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('an id that is not a track this app knows is not drawn', async () => {
    storedTracks = ['made_up_track', 'pro'];
    await renderWorkspace();

    openTab('Tracks');

    expect(await screen.findByText('Pro Track')).toBeTruthy();
    expect(screen.queryByText(/made_up_track/)).toBeNull();
  });

  test.each(['refused', 'offline'] as const)(
    'a %s read says it could not be read, never that the athlete has no track',
    async (status) => {
      tracksReadStatus = status;
      await renderWorkspace();

      openTab('Tracks');

      expect(await screen.findByText(/Your tracks could not be read\. If this keeps happening, tell your coach\./)).toBeTruthy();
      expect(screen.queryByText('No track has been assigned to you in the app yet.')).toBeNull();
    },
  );

  test('a reply with no list of tracks is not read as "no track"', async () => {
    storedTracks = undefined;
    await renderWorkspace();

    openTab('Tracks');

    expect(await screen.findByText(/Your tracks could not be read\. If this keeps happening, tell your coach\./)).toBeTruthy();
    expect(screen.queryByText('No track has been assigned to you in the app yet.')).toBeNull();
  });

  test('the lines nothing ever stored are gone', async () => {
    await renderWorkspace();

    openTab('Tracks');

    await screen.findByText('No track has been assigned to you in the app yet.');
    expect(screen.queryByText(/Nobody has written this down yet/)).toBeNull();
    expect(screen.queryByText(/request upgrades/)).toBeNull();
    expect(screen.queryByText(/Your program|Where you stand|Support:|Hours you have put in/)).toBeNull();
  });
});

// Lane U3 B4 (Overwatch on #2006: Q1 B, Q2 A, Q3 A). The staging dry run found
// End training only in the Dashboard's Session Log, about nine phone screens
// down, while My Corner and the top of the Floor said "Training started" with
// nothing to press. End training now sits where that is said, collapsed to one
// button; the questions and the request are the Session Log's, moved.
describe('End training is where the athlete sees training has started', () => {
  const EFFORT_Q = 'How hard was the session you just finished?';
  const cornerEnd = () => document.querySelector('section[aria-label="My Corner"] [data-section="end-training"]') as HTMLElement | null;
  const floorEnd = () => document.querySelector('.room > div > .space-y-6 > [data-section="end-training"]') as HTMLElement | null;

  function checkOutBodies(): Array<Record<string, unknown>> {
    return postedTo('/api/pilot/sessions/update')
      .map((call) => call.body)
      .filter((body) => body.completed_flag === true);
  }

  /* The same answers each time: effort 7, enjoyment 4, Technique, 45 minutes. */
  async function endWithAnswers(section: HTMLElement): Promise<Record<string, unknown>> {
    fireEvent.click(within(section).getByRole('button', { name: 'End training' }));
    fireEvent.click(within(section).getByRole('button', { name: `${EFFORT_Q} 7` }));
    fireEvent.click(within(section).getByRole('button', { name: 'How much did you enjoy it? 4, A lot' }));
    fireEvent.click(within(section).getByRole('button', { name: 'What kind of session was it? Technique' }));
    fireEvent.change(within(section).getByLabelText('How many minutes did you train?'), { target: { value: '45' } });
    fireEvent.click(within(section).getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));
    return checkOutBodies()[0];
  }

  test('started: My Corner has End training right under "Training started", collapsed, and the Session Log has none', async () => {
    storedSessions = [openSessionRow()];
    await renderWorkspace();

    await screen.findByRole('button', { name: 'End training' });
    const checkInPanel = document.querySelector('section[aria-label="My Corner"] [data-section="check-in"]') as HTMLElement;
    expect(checkInPanel.textContent).toMatch(/Training started /);
    expect(checkInPanel.nextElementSibling).toBe(cornerEnd());
    // One End training on the screen, and the questions wait for it.
    expect(screen.getAllByRole('button', { name: 'End training' })).toHaveLength(1);
    expect(within(cornerEnd() as HTMLElement).getByRole('button', { name: 'End training' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: EFFORT_Q })).toBeNull();
    expect(sessionLog().queryByRole('button', { name: 'End training' })).toBeNull();
    // The Session Log keeps the notes.
    expect(sessionLog().getByPlaceholderText(/Session notes for your coach/)).toBeTruthy();

    // Pressed: the questions open in place, the opener gives way, focus follows.
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    const group = within(cornerEnd() as HTMLElement).getByRole('group', { name: EFFORT_Q });
    expect(screen.getAllByRole('button', { name: 'End training' })).toHaveLength(1);
    expect((document.activeElement as HTMLElement).contains(group)).toBe(true);
    expect(sessionLog().queryByRole('group', { name: EFFORT_Q })).toBeNull();
    expect(postedTo('/api/pilot/sessions/update')).toHaveLength(0);
  });

  test.each([
    ['open', true],
    ['still waiting on How I feel today', false],
  ])('started: the Floor (%s) has End training at its top, above everything else on it', async (_state, wellnessDone) => {
    if (!wellnessDone) storedCheckIn = null;
    storedSessions = [openSessionRow()];
    await renderWorkspace();
    await screen.findByRole('button', { name: 'End training' });

    openTab('Floor');
    const section = floorEnd() as HTMLElement;
    expect(section).not.toBeNull();
    expect(section.parentElement?.firstElementChild).toBe(section);
    expect(within(section).getByRole('button', { name: 'End training' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'End training' })).toHaveLength(1);
    const after = wellnessDone
      ? await screen.findByText('No open work from your coach.')
      : screen.getByRole('button', { name: 'Go to How I feel today' });
    expect(section.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('not started: no End training on the Dashboard or the Floor', async () => {
    await renderWorkspace();
    await screen.findByText(/Your training has not started/);
    expect(screen.queryByRole('button', { name: 'End training' })).toBeNull();
    expect(cornerEnd()).toBeNull();

    openTab('Floor');
    expect(screen.queryByRole('button', { name: 'End training' })).toBeNull();
    expect(floorEnd()).toBeNull();
  });

  test('ending from the Floor sends what ending from My Corner sends, and both leave training ended', async () => {
    persistSessionUpdates = true;
    storedSessions = [openSessionRow()];
    await renderWorkspace();
    await screen.findByRole('button', { name: 'End training' });
    const fromCorner = await endWithAnswers(cornerEnd() as HTMLElement);
    expect(await corner().findByText(/Training ended today/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'End training' })).toBeNull();
    cleanup();

    fetchCalls.length = 0;
    storedSessions = [openSessionRow()];
    await renderWorkspace();
    await screen.findByRole('button', { name: 'End training' });
    openTab('Floor');
    const fromFloor = await endWithAnswers(floorEnd() as HTMLElement);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'End training' })).toBeNull());
    expect(floorEnd()).toBeNull();
    expect(screen.getByText(/^Training ended /)).toBeTruthy();

    // The request the Session Log's End training sent, unchanged.
    expect(fromCorner).toEqual(expect.objectContaining({
      session_id: 'session_1754000000000',
      athlete_id: 'ath_test',
      completed_flag: true,
      rpe: 7,
      rpe_method: 'athlete_post_session_self_report',
      duration_minutes: 45,
      enjoyment: 4,
      session_type: 'technique',
      created_at: OPEN_SESSION_CREATED_AT,
    }));
    // ENDTRAIN-1: neither end sends a note (the stored one stays).
    expect(fromCorner).not.toHaveProperty('notes');
    const { updated_at: cornerStamp, ...cornerRest } = fromCorner;
    const { updated_at: floorStamp, ...floorRest } = fromFloor;
    expect(floorRest).toEqual(cornerRest);
    expect(typeof cornerStamp).toBe('string');
    expect(typeof floorStamp).toBe('string');
  });

  test('a dropped connection on End training says the plain line, never the browser text', async () => {
    sessionUpdateDrops = true;
    storedSessions = [openSessionRow()];
    await renderWorkspace();
    await screen.findByRole('button', { name: 'End training' });
    openTab('Floor');

    await openEndTraining();
    fireEvent.click(within(floorEnd() as HTMLElement).getByRole('button', { name: 'End training' }));
    const alert = await within(floorEnd() as HTMLElement).findByRole('alert');
    expect(alert.textContent).toMatch(/^The connection dropped\. It is not known whether your training was ended\./);
    expect(alert.textContent).not.toMatch(/Failed to fetch/);
  });

  test('a refused end from the Floor is said under the button there, and the retry ends it', async () => {
    sessionUpdateFails = true;
    storedSessions = [openSessionRow()];
    await renderWorkspace();
    await screen.findByRole('button', { name: 'End training' });
    openTab('Floor');

    await openEndTraining();
    fireEvent.click(within(floorEnd() as HTMLElement).getByRole('button', { name: 'End training' }));
    const alert = await within(floorEnd() as HTMLElement).findByRole('alert');
    expect(alert.textContent).toMatch(/^That did not take and your training is still going/);
    await expectEndRefusedSaid();

    sessionUpdateFails = false;
    fireEvent.click(within(floorEnd() as HTMLElement).getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(checkOutBodies()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText(/still going/i)).toBeNull());
  });

  // The Session Log's own condition, kept: End is offered only over a session
  // read that answered. The gym-day re-read holds the earlier session while it
  // asks again, and the Floor has no other gate.
  test('the Floor offers no End training while the sessions are being read again', async () => {
    jest.useFakeTimers({ now: new Date('2026-09-26T03:50:00Z'), advanceTimers: true });
    try {
      storedSessions = [openSessionRow({ created_at: '2026-09-26T03:40:00Z', updated_at: '2026-09-26T03:40:00Z' })];
      await renderWorkspace();
      await screen.findByRole('button', { name: 'End training' });
      openTab('Floor');
      expect(floorEnd()).not.toBeNull();

      // Gym midnight passes; the re-read never answers.
      sessionListHangs = true;
      await act(async () => {
        await jest.advanceTimersByTimeAsync(11 * 60_000);
      });
      await waitFor(() => expect(floorEnd()).toBeNull());
      expect(screen.queryByRole('button', { name: 'End training' })).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test('a refused end is said only under its own session\'s End training', async () => {
    jest.useFakeTimers({ now: new Date('2026-09-26T03:50:00Z'), advanceTimers: true });
    try {
      sessionUpdateFails = true;
      storedSessions = [openSessionRow({ created_at: '2026-09-26T03:40:00Z', updated_at: '2026-09-26T03:40:00Z' })];
      await renderWorkspace();
      await openEndTraining();
      fireEvent.click(within(cornerEnd() as HTMLElement).getByRole('button', { name: 'End training' }));
      expect(await within(cornerEnd() as HTMLElement).findByRole('alert')).toBeTruthy();

      // Past gym midnight the re-read finds another open session.
      storedSessions = [openSessionRow({
        session_id: 'session_next_day',
        created_at: '2026-09-26T04:05:00Z',
        updated_at: '2026-09-26T04:05:00Z',
      })];
      await act(async () => {
        await jest.advanceTimersByTimeAsync(16 * 60_000);
      });
      await waitFor(() => expect(corner().getByText(/Training started .*12:05/)).toBeTruthy());
      const end = cornerEnd() as HTMLElement;
      expect(within(end).getByRole('button', { name: 'End training' })).toBeTruthy();
      expect(within(end).queryByRole('alert')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  // Q-SPAR A: the after-sparring symptom check moves with End training.
  const AFTER_Q = 'After sparring: do you have any of these right now?';
  const cornerAfter = () => document.querySelector('section[aria-label="My Corner"] [data-section="after-sparring"]') as HTMLElement | null;
  const floorAfter = () => document.querySelector('.room > div > .space-y-6 > [data-section="after-sparring"]') as HTMLElement | null;

  test.each([
    ['My Corner', 'Dashboard'],
    ['the Floor', 'Floor'],
  ])('after a sparring end from %s, the after-sparring check is right where End training was', async (_where, tab) => {
    persistSessionUpdates = true;
    storedSessions = [openSessionRow()];
    await renderWorkspace();
    await screen.findByRole('button', { name: 'End training' });
    if (tab === 'Floor') openTab('Floor');
    const section = (tab === 'Floor' ? floorEnd() : cornerEnd()) as HTMLElement;
    fireEvent.click(within(section).getByRole('button', { name: 'End training' }));
    fireEvent.click(within(section).getByRole('button', { name: 'What kind of session was it? Sparring' }));
    fireEvent.click(within(section).getByRole('button', { name: 'End training' }));

    const question = await screen.findByText(AFTER_Q);
    expect(screen.getAllByText(AFTER_Q)).toHaveLength(1);
    const where = (tab === 'Floor' ? floorAfter() : cornerAfter()) as HTMLElement;
    expect(where.contains(question)).toBe(true);
    if (tab === 'Floor') {
      expect(where.parentElement?.firstElementChild).toBe(where);
    } else {
      expect(document.querySelector('section[aria-label="My Corner"] [data-section="check-in"]')?.nextElementSibling).toBe(where);
      expect(sessionLog().queryByText(AFTER_Q)).toBeNull();
    }
  });

  /* My Corner is on How I feel today too (lane AS-8, Q1 A), so the opening tab
     holds two checks, each with its own read of the one status route: the
     next-day check (that tab's own) and the after-sparring check in My Corner.
     Going on to the Dashboard keeps My Corner mounted, so its check is not read
     again: moved, not doubled. */
  test('the after-sparring check reads its status once; opening the Dashboard reads it no more', async () => {
    await renderAsOpened();
    const reads = () => fetchCalls.filter((call) => call.url.includes('/api/pilot/athlete/sparring-symptoms') && call.method === 'GET').length;
    await waitFor(() => expect(reads()).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    await screen.findByText(/Your training has not started/);
    await act(async () => { await Promise.resolve(); });
    expect(reads()).toBe(2);
  });

  // Q-CONFIRM A: after a successful end, the "Training ended ..." line is brought into view.
  test.each([['Dashboard'], ['Floor']])('after a successful end on the %s, the "Training ended" line is scrolled into view', async (tab) => {
    const proto = Element.prototype as unknown as { scrollIntoView?: (arg?: unknown) => void };
    const original = proto.scrollIntoView;
    const scrolled: Element[] = [];
    proto.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this); };
    try {
      persistSessionUpdates = true;
      storedSessions = [openSessionRow()];
      await renderWorkspace();
      await screen.findByRole('button', { name: 'End training' });
      if (tab === 'Floor') openTab('Floor');
      await openEndTraining();
      expect(scrolled).toHaveLength(0);
      fireEvent.click(screen.getByRole('button', { name: 'End training' }));
      await waitFor(() => expect(scrolled).toHaveLength(1));
      const line = scrolled[0];
      expect(line.textContent).toMatch(/^Training ended /);
      expect(line.closest('section[aria-label="My Corner"]') !== null).toBe(tab === 'Dashboard');
    } finally {
      if (original) proto.scrollIntoView = original;
      else delete proto.scrollIntoView;
    }
  });

  test('a refused end scrolls nothing: the alert under the button stays where the athlete is', async () => {
    const proto = Element.prototype as unknown as { scrollIntoView?: (arg?: unknown) => void };
    const original = proto.scrollIntoView;
    const scrolled: Element[] = [];
    proto.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this); };
    try {
      sessionUpdateFails = true;
      storedSessions = [openSessionRow()];
      await renderWorkspace();
      await openEndTraining();
      fireEvent.click(screen.getByRole('button', { name: 'End training' }));
      await expectEndRefusedSaid();
      await act(async () => { await Promise.resolve(); });
      expect(scrolled).toHaveLength(0);
    } finally {
      if (original) proto.scrollIntoView = original;
      else delete proto.scrollIntoView;
    }
  });

  // The after-sparring check keeps the Session Log's old conditions on the
  // Floor too, which has no gate of its own: never during an open session,
  // never over a session read that did not answer -- even when one is due.
  test('the Floor shows no after-sparring check while a session is open, even with one due', async () => {
    sparringAfterDue = true;
    storedSessions = [openSessionRow()];
    await renderWorkspace();
    await screen.findByRole('button', { name: 'End training' });
    expect(cornerAfter()).toBeNull();
    openTab('Floor');
    expect(floorEnd()).not.toBeNull();
    await act(async () => { await Promise.resolve(); });
    expect(floorAfter()).toBeNull();
    expect(screen.queryByText(AFTER_Q)).toBeNull();
  });

  test('the Floor shows no after-sparring check when the sessions could not be read, even with one due', async () => {
    sparringAfterDue = true;
    sessionListFails = true;
    await renderWorkspace();
    await screen.findByText(/Your sessions could not be read/);
    openTab('Floor');
    await act(async () => { await Promise.resolve(); });
    expect(floorAfter()).toBeNull();
    expect(screen.queryByText(AFTER_Q)).toBeNull();
  });

  test('with one due and no session open, the check is there without a fresh end (its own rule)', async () => {
    sparringAfterDue = true;
    await renderWorkspace();
    expect(await screen.findByText(AFTER_Q)).toBeTruthy();
    expect(cornerAfter()?.contains(screen.getByText(AFTER_Q))).toBe(true);
  });
});

// Lane AS4-4D4E (AS-4 part 4e; app scrub ATH-16; GO on #2128, condition 2):
// the open tab is kept in the address, so coming back opens the tab the
// athlete left. Only a tab the rail draws opens from it, and a Floor in the
// address before today's check-in still shows the lock.
describe('the open tab is kept in the address', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  test('?tab=smart-goals opens Goals', async () => {
    window.history.replaceState(null, '', '/athlete/dashboard?tab=smart-goals');
    await renderAsOpened();

    expect(screen.getByRole('button', { name: 'Goals' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: '+ New SMART Goal' })).toBeTruthy();
  });

  test.each([['assessments'], ['nonsense']])('?tab=%s opens How I feel today, as with no value', async (value) => {
    window.history.replaceState(null, '', `/athlete/dashboard?tab=${value}`);
    await renderAsOpened();

    expect(screen.getByRole('button', { name: 'How I feel today' }).getAttribute('aria-current')).toBe('page');
  });

  test('?tab=athlete-floor before the check-in today still shows the lock, not the Floor', async () => {
    storedCheckIn = null;
    window.history.replaceState(null, '', '/athlete/dashboard?tab=athlete-floor');
    await renderAsOpened();

    expect(screen.getByRole('button', { name: 'Floor' }).getAttribute('aria-current')).toBe('page');
    expect(await screen.findByText('How I feel today, first')).toBeTruthy();
  });

  test('pressing a tab writes it to the address, and the opening tab leaves none', async () => {
    window.history.replaceState(null, '', '/athlete/dashboard');
    await renderAsOpened();

    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    expect(new URLSearchParams(window.location.search).get('tab')).toBe('my-dashboard');

    fireEvent.click(screen.getByRole('button', { name: 'How I feel today' }));
    expect(window.location.search).toBe('');
  });
});


// useTabParam keeps the open tab in the address (lane AS4-4D4E, AS-4 part 4e),
// and jsdom keeps the address from one test to the next, so each test starts
// from a clean one.
afterEach(() => {
  window.history.replaceState(null, '', '/');
});

// ATHWORK-1: the adult's goals and assigned work.
describe('ATHWORK-1 goals and assigned work', () => {
  test('22B-F6: while one goal saves, every other goal\'s progress control is disabled, not dropped', async () => {
    storedGoals = [storedGoal({ goal_id: 'goal_a', title: 'Goal A' }), storedGoal({ goal_id: 'goal_b', title: 'Goal B' })];
    let release: () => void = () => {};
    goalUpdateGate = new Promise<void>((resolve) => { release = resolve; });
    await openGoals();

    fireEvent.change(await screen.findByLabelText('Report progress for Goal A'), { target: { value: '40' } });

    await waitFor(() => expect((screen.getByLabelText('Report progress for Goal B') as HTMLSelectElement).disabled).toBe(true));
    expect((screen.getByLabelText('Report progress for Goal A') as HTMLSelectElement).disabled).toBe(true);

    await act(async () => { release(); await Promise.resolve(); });
    await waitFor(() => expect((screen.getByLabelText('Report progress for Goal B') as HTMLSelectElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('Report progress for Goal B'), { target: { value: '70' } });
    await waitFor(() => expect(postedTo('/api/pilot/goals/update').map((c) => c.body.goal_id)).toEqual(['goal_a', 'goal_b']));
  });

  test('21B-F1: past 200 goals, an older SMART goal still draws and own-words rows do not take its place', async () => {
    const smart = Array.from({ length: 250 }, (_, i) => storedGoal({
      goal_id: `smart_${i}`, title: `Smart goal ${i}`, goal_kind: 'smart',
    }));
    const own = Array.from({ length: 30 }, (_, i) => storedGoal({
      goal_id: `own_${i}`, title: `Own ${i}`, goal_kind: 'own_words',
    }));
    // Newest first, as the route returns them: own-words rows crowd the front.
    storedGoals = [...own, ...smart];
    await openGoals();

    expect(await screen.findByText('Smart goal 249')).toBeTruthy();
    const listCalls = fetchCalls.filter((c) => c.url.includes('/api/pilot/goals/list'));
    expect(listCalls.some((c) => c.url.includes('smart_only=1') && c.url.includes('offset=200'))).toBe(true);
    expect(screen.getAllByLabelText(/^Report progress for Smart goal/)).toHaveLength(250);
  });

  test('28C-F6: active own-words goals older than the newest 200 goals are in the Active Goals number', async () => {
    const newer = Array.from({ length: 200 }, (_, i) => storedGoal({
      goal_id: `smart_${i}`, title: `Smart goal ${i}`, goal_kind: 'smart', status: 'completed',
    }));
    // Newest first, as the route returns them: the own-words goals fall past the page.
    storedGoals = [
      ...newer,
      storedGoal({ goal_id: 'own_old_1', title: 'Old own 1', goal_kind: 'own_words' }),
      storedGoal({ goal_id: 'own_old_2', title: 'Old own 2', goal_kind: 'own_words' }),
      storedGoal({ goal_id: 'own_old_done', title: 'Old own done', goal_kind: 'own_words', status: 'completed' }),
    ];
    await openGoals();

    await waitFor(() => expect(screen.getByText('Active Goals').parentElement?.textContent).toBe('Active Goals2'));
  });

  test('3B-F3: work a coach assigns while the athlete is away appears when they return', async () => {
    storedAssignments = [assignment({ assignment_id: 'as-1', drill_display_name: 'First drill' })];
    await renderWorkspace();
    expect(await screen.findByText('1 still to do.')).toBeTruthy();

    storedAssignments = [
      assignment({ assignment_id: 'as-1', drill_display_name: 'First drill' }),
      assignment({ assignment_id: 'as-2', drill_display_name: 'New drill' }),
    ];
    await act(async () => {
      jest.useFakeTimers();
      jest.advanceTimersByTime(2000);
      jest.useRealTimers();
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });

    expect(await screen.findByText('2 still to do.')).toBeTruthy();
  });
});

/* ENDTRAIN-1 (31A-F3, Overwatch Q2 A and condition 2 on #2704). End training
   never sends the box. A typed note the coach cannot read holds the first
   press: nothing is written and the text stays. The next press ends without
   it. Shared or emptied between the presses, the next press ends with no
   second hold. */
describe('End training holds once for a typed note that is not shared', () => {
  const HOLD = /^Your note is not shared yet\. Press Share with coach to send it to your coach, or press End training again to end without it\.$/;

  function updates(): Array<Record<string, unknown>> {
    return postedTo('/api/pilot/sessions/update').map((call) => call.body);
  }
  function endsSent(): Array<Record<string, unknown>> {
    return updates().filter((body) => body.completed_flag === true);
  }
  async function openUnsharedSession() {
    storedSessions = [openSessionRow({ rpe: null, notes: NO_NOTE_PLACEHOLDER })];
    await renderWorkspace();
    await openEndTraining();
    const box = screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement;
    expect(box.value).toBe('');
    return box;
  }
  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }

  test('the first press writes nothing and keeps the text; the second ends without the note', async () => {
    const box = await openUnsharedSession();
    fireEvent.change(box, { target: { value: 'Ribs sore on the left.' } });

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(HOLD);
    await settle();
    expect(updates()).toHaveLength(0);
    expect(box.value).toBe('Ribs sore on the left.');
    expect(screen.getByRole('button', { name: 'End training' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(endsSent()).toHaveLength(1));
    expect(updates()).toHaveLength(1);
    expect(endsSent()[0]).not.toHaveProperty('notes');
    expect(JSON.stringify(endsSent()[0])).not.toContain('Ribs');
  });

  test('shared between the presses: the next press ends with no second hold', async () => {
    const box = await openUnsharedSession();
    fireEvent.change(box, { target: { value: 'Ribs sore on the left.' } });
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(HOLD)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    await waitFor(() => expect(updates()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText(HOLD)).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(endsSent()).toHaveLength(1));
    expect(endsSent()[0]).not.toHaveProperty('notes');
  });

  // 32A-F3: words added after the hold are words the athlete has not yet been told about.
  test('words added after the hold hold again; the press after that, with the same text, ends without them', async () => {
    const box = await openUnsharedSession();
    fireEvent.change(box, { target: { value: 'Ribs sore.' } });
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(HOLD)).toBeTruthy();

    fireEvent.change(box, { target: { value: 'Ribs sore. Left wrist too.' } });
    expect(screen.queryByText(HOLD)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(HOLD)).toBeTruthy();
    await settle();
    expect(updates()).toHaveLength(0);
    expect(box.value).toBe('Ribs sore. Left wrist too.');

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(endsSent()).toHaveLength(1));
    expect(updates()).toHaveLength(1);
    expect(JSON.stringify(endsSent()[0])).not.toContain('wrist');
  });

  test('emptied between the presses: the next press ends with no second hold', async () => {
    const box = await openUnsharedSession();
    fireEvent.change(box, { target: { value: 'Ribs sore on the left.' } });
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(HOLD)).toBeTruthy();

    fireEvent.change(box, { target: { value: '' } });
    expect(screen.queryByText(HOLD)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(endsSent()).toHaveLength(1));
    expect(updates()).toHaveLength(1);
  });

  test('a note typed again after it was emptied gets its own first press', async () => {
    const box = await openUnsharedSession();
    fireEvent.change(box, { target: { value: 'Ribs sore.' } });
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(HOLD)).toBeTruthy();
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.change(box, { target: { value: 'Actually my wrist.' } });

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(HOLD)).toBeTruthy();
    await settle();
    expect(updates()).toHaveLength(0);
    expect(box.value).toBe('Actually my wrist.');
  });

  test('pressed on the Floor, the hold says where the note is', async () => {
    const box = await openUnsharedSession();
    fireEvent.change(box, { target: { value: 'Ribs sore on the left.' } });
    openTab('Floor');
    const floor = document.querySelector('.room > div > .space-y-6 > [data-section="end-training"]') as HTMLElement;
    fireEvent.click(within(floor).getByRole('button', { name: 'End training' }));
    fireEvent.click(within(floor).getByRole('button', { name: 'End training' }));
    expect((await within(floor).findByRole('alert')).textContent)
      .toBe('Your note in the Session Log on the Dashboard is not shared yet. Press Share with coach to send it to your coach, or press End training again to end without it.');
    await settle();
    expect(updates()).toHaveLength(0);
  });

  test('a changed note says Update coach in the hold', async () => {
    storedSessions = [openSessionRow({ rpe: null, notes: 'Shoulder tight.' })];
    await renderWorkspace();
    await openEndTraining();
    const box = screen.getByPlaceholderText(/Session notes for your coach/) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Shoulder tight. Wrist too.' } });

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(/^Your changed note is not shared yet\. Press Update coach/)).toBeTruthy();
    await settle();
    expect(updates()).toHaveLength(0);
  });

  test('nothing typed, or only the shared note in the box: no hold', async () => {
    await openUnsharedSession();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(endsSent()).toHaveLength(1));
    cleanup();
    fetchCalls.length = 0;

    storedSessions = [openSessionRow({ rpe: null, notes: 'Shoulder tight.' })];
    await renderWorkspace();
    await openEndTraining();
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(endsSent()).toHaveLength(1));
    expect(screen.queryByText(HOLD)).toBeNull();
  });

  test('pressed while that very note is being shared: no hold; End training waits for it', async () => {
    holdDraftSaves = true;
    persistSessionUpdates = true;
    const box = await openUnsharedSession();
    fireEvent.change(box, { target: { value: 'Ribs sore on the left.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    await waitFor(() => expect(heldDraftSaves).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await settle();
    expect(screen.queryByText(HOLD)).toBeNull();
    expect(endsSent()).toHaveLength(0);

    await act(async () => {
      heldDraftSaves.shift()?.();
    });
    await waitFor(() => expect(endsSent()).toHaveLength(1));
    expect(endsSent()[0]).not.toHaveProperty('notes');
    await waitFor(() => expect(storedSessions[0]).toEqual(expect.objectContaining({
      completed_flag: true,
      notes: 'Ribs sore on the left.',
    })));
  });

  test('held, then shared, then End pressed while that share is in flight, and it fails: it holds again', async () => {
    holdDraftSaves = true;
    heldDraftSavesRefused = true;
    const box = await openUnsharedSession();
    fireEvent.change(box, { target: { value: 'Ribs sore on the left.' } });
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(HOLD)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    await waitFor(() => expect(heldDraftSaves).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await settle();
    await act(async () => {
      heldDraftSaves.shift()?.();
    });
    expect(await screen.findByText(HOLD)).toBeTruthy();
    await settle();
    expect(endsSent()).toHaveLength(0);
    expect(box.value).toBe('Ribs sore on the left.');
  });

  test('pressed while that note is being shared, and the share fails: it holds after all', async () => {
    holdDraftSaves = true;
    heldDraftSavesRefused = true;
    const box = await openUnsharedSession();
    fireEvent.change(box, { target: { value: 'Ribs sore on the left.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Share with coach' }));
    await waitFor(() => expect(heldDraftSaves).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await settle();
    await act(async () => {
      heldDraftSaves.shift()?.();
    });
    expect(await screen.findByText(HOLD)).toBeTruthy();
    await settle();
    expect(endsSent()).toHaveLength(0);
    expect(box.value).toBe('Ribs sore on the left.');
    expect(box.disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    await waitFor(() => expect(endsSent()).toHaveLength(1));
    expect(endsSent()[0]).not.toHaveProperty('notes');
  });
});

/* ENDTRAIN-1 (31A-F1). The app closed the session after 20 minutes with
   nothing saved while this page still showed it open. End training later lands
   on the closed row (the server keeps its close record), and the line says the
   app closed it, as the coach's session picker does. */
describe('End training on a session the app already closed says so', () => {
  test('the line after End training reads "closed by the app"', async () => {
    persistSessionUpdates = true;
    storedSessions = [openSessionRow({ rpe: null, notes: NO_NOTE_PLACEHOLDER })];
    await renderWorkspace();
    await openEndTraining();

    const closedAt = new Date(Date.parse(OPEN_SESSION_CREATED_AT) + 20 * 60 * 1000).toISOString();
    storedSessions = storedSessions.map((row) => ({
      ...row,
      completed_flag: true,
      close_method: 'auto_inactivity',
      checked_out_at: closedAt,
    }));

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(`Training ended ${formatGymStamp(closedAt)}, closed by the app`)).toBeTruthy();
  });

  test('two sessions ended today: the line speaks for the latest one', async () => {
    /* The clock is frozen at 17:00 at the gym (EST). The suite's real-clock
       OPEN_SESSION_CREATED_AT plus 50 minutes lands on the next gym day when it
       runs after 23:10 there, and the line then names tomorrow's stamp. Every
       instant here is hours from gym midnight, whatever the real clock says. */
    const FROZEN = '2026-12-14T22:00:00.000Z';
    const startedAt = FROZEN;
    jest.useFakeTimers({ now: new Date(FROZEN), advanceTimers: true });
    try {
      const early = new Date(Date.parse(startedAt) + 20 * 60 * 1000).toISOString();
      const late = new Date(Date.parse(startedAt) + 50 * 60 * 1000).toISOString();
      const second = { session_id: 'session_1754000000001', created_at: new Date(Date.parse(startedAt) + 30 * 60 * 1000).toISOString() };
      storedSessions = [
        openSessionRow({ created_at: startedAt, updated_at: startedAt, completed_flag: true, close_method: 'auto_inactivity', checked_out_at: early }),
        openSessionRow({ ...second, completed_flag: true, close_method: 'athlete_check_out', checked_out_at: late }),
      ];
      await renderWorkspace();
      expect(await screen.findByText(`Training ended ${formatGymStamp(late)}`)).toBeTruthy();
      expect(screen.queryByText(/closed by the app/)).toBeNull();
      cleanup();

      storedSessions = [
        openSessionRow({ created_at: startedAt, updated_at: startedAt, completed_flag: true, close_method: 'athlete_check_out', checked_out_at: early }),
        openSessionRow({ ...second, completed_flag: true, close_method: 'auto_inactivity', checked_out_at: late }),
      ];
      await renderWorkspace();
      expect(await screen.findByText(`Training ended ${formatGymStamp(late)}, closed by the app`)).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  test('a session the athlete ended reads without it', async () => {
    persistSessionUpdates = true;
    storedSessions = [openSessionRow({ rpe: null, notes: NO_NOTE_PLACEHOLDER })];
    await renderWorkspace();
    await openEndTraining();
    // What the server stamps on the athlete's own end.
    const endedAt = new Date().toISOString();
    storedSessions = storedSessions.map((row) => ({ ...row, checked_out_at: endedAt, close_method: 'athlete_check_out' }));

    fireEvent.click(screen.getByRole('button', { name: 'End training' }));
    expect(await screen.findByText(`Training ended ${formatGymStamp(endedAt)}`)).toBeTruthy();
    expect(screen.queryByText(/closed by the app/)).toBeNull();
  });
});

/* ARRIVAL-1 PR d: arrival mode on a gym tablet (owner, 2026-12-15, "Yes, as
   mocked": the mock's "Shared door tablet"). The way out itself is pinned in
   tabletArrival.test.tsx; here, what the page draws and hides. */
describe('arrival mode on a gym tablet (ARRIVAL-1 PR d)', () => {
  afterEach(() => {
    act(() => { setGymTabletMark(false); });
    resetTabletSignOutForTests();
  });

  function zzCard(): FightCardPayload {
    return {
      accountId: null, displayName: 'ZZ-AUDIT Athlete', initials: 'ZA', ringName: null,
      corner: 'none', cornerLabel: 'No corner', program: 'youth_mentorship', programLabel: 'Youth Mentorship Program',
      coachName: null, coachAccountId: null, coachPhotoAvailable: false, coachInitials: null, timeAtGym: null,
      photoAvailable: false, portraitPath: null, coachPortraitPath: null,
    };
  }
  const profileReads = () => fetchCalls.filter((call) => call.url.includes('/api/pilot/profile/me')).length;
  const read = (route: string) => fetchCalls.some((call) => call.url.includes(route));

  function expectWholePage() {
    expect(screen.getByRole('button', { name: 'Dashboard' })).toBeTruthy();
    expect(document.querySelector('[data-section="coach-work"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Done, sign me out' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Not you?' })).toBeNull();
  }
  function expectArrivalOnly() {
    expect(screen.queryByRole('button', { name: 'Dashboard' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull();
    expect(document.querySelector('[data-section="coach-work"]')).toBeNull();
    expect(document.querySelector('[data-section="goals"]')).toBeNull();
    // The corner's Open Schedule and Ask SHADOW row. (I'm here keeps its own
    // "Open Schedule" for another class, as the mock's "Other classes today".)
    expect(document.querySelector('.athlete-corner__row, .patches')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ask SHADOW' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Gym today/ })).toBeNull();
    expect(screen.queryByText('Off the screen')).toBeNull();
    expect(screen.getByRole('button', { name: 'Done, sign me out' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not you?' })).toBeTruthy();
  }

  test('an unmarked device keeps the whole page', async () => {
    profileCard = zzCard();
    await renderAsOpened();
    await waitFor(() => expect(screen.getByLabelText('Fight card for ZZ-AUDIT Athlete')).toBeTruthy());
    expectWholePage();
    expect(screen.getByRole('button', { name: 'My cycle (private)' })).toBeTruthy();
  });

  test('on a marked tablet, How I feel today is the arrival steps, the name with "Not you?", and Done', async () => {
    setGymTabletMark(true);
    profileCard = zzCard();
    sparringNextDayDue = true;
    await renderAsOpened();
    await waitFor(() => expect(screen.getByText('ZZ-AUDIT Athlete')).toBeTruthy());
    expectArrivalOnly();
    // Shown: Report pain, the steps, I'm here, How I feel today, Start training, the next-day check.
    expect(screen.getByRole('button', { name: 'Report pain or soreness' })).toBeTruthy();
    expect(document.querySelector('[data-section="arrival-steps"]')).not.toBeNull();
    // How I feel today (this athlete has saved it today).
    expect(document.querySelector('[data-section="arrival"]')?.textContent).toMatch(/Saved for today/);
    expect(document.querySelector('[data-section="check-in"]')?.textContent).toMatch(/Start training/);
    await waitFor(() => expect(screen.getByRole('heading', { name: SPARRING_SYMPTOM_QUESTION.next_day })).toBeTruthy());
    // Hidden: the fight card (read once, for the name), injuries and the cycle card (not read).
    expect(screen.queryByLabelText('Fight card for ZZ-AUDIT Athlete')).toBeNull();
    expect(profileReads()).toBe(1);
    expect(read('/api/pilot/athlete/injuries')).toBe(false);
    expect(screen.queryByRole('button', { name: 'My cycle (private)' })).toBeNull();
  });

  test('every safety step on How I feel today stays: the hold and restriction read, and the after-sparring check', async () => {
    setGymTabletMark(true);
    sparringAfterDue = true;
    await renderAsOpened();
    expectArrivalOnly();
    // The hold read sits right after Report pain (here it could not be read, and says so).
    await waitFor(() => expect(document.querySelector('section[aria-label="My Corner"] [data-hold-read="unavailable"]')).not.toBeNull());
    await waitFor(() => expect(corner().getByRole('heading', { name: SPARRING_SYMPTOM_QUESTION.after_sparring })).toBeTruthy());
    // ROUND-62 F2: without its Sparring Log link, a page with no Done.
    expect(screen.queryByRole('link', { name: 'Sparring Log' })).toBeNull();
  });

  test('an unmarked device keeps the after-sparring check\'s Sparring Log link', async () => {
    sparringAfterDue = true;
    await renderAsOpened();
    await waitFor(() => expect(corner().getByRole('link', { name: 'Sparring Log' })).toBeTruthy());
  });

  test('Start training keeps the athlete on How I feel today, with End training and Done on screen', async () => {
    setGymTabletMark(true);
    await renderAsOpened();
    fireEvent.click(await startTrainingButton());
    await waitFor(() => expect(corner().getByRole('button', { name: 'End training' })).toBeTruthy());
    expect(openSurface()).toBe('How I feel today');
    expectArrivalOnly();
    // ROUND-62 N1: no "Your coach's work is on your floor" where the floor is not shown.
    expect(screen.getByText('Training started.')).toBeTruthy();
    expect(screen.queryByText("Training started. Your coach's work is on your floor.")).toBeNull();
  });

  test('marking and unmarking the device takes effect without a reload, and the name is not read again', async () => {
    profileCard = zzCard();
    await renderAsOpened();
    await waitFor(() => expect(screen.getByLabelText('Fight card for ZZ-AUDIT Athlete')).toBeTruthy());
    expectWholePage();
    act(() => { setGymTabletMark(true); });
    expectArrivalOnly();
    expect(screen.getByText('ZZ-AUDIT Athlete')).toBeTruthy();
    act(() => { setGymTabletMark(false); });
    expectWholePage();
    expect(profileReads()).toBe(1);
  });

  /* The shell's "OPEN SHADOW CHAT" (RoleStandaloneView) reads this: left out
     while arrival mode is on screen, there on every other tab and device. */
  function ShellButton() {
    return <p data-testid="shell-shadow">{useArrivalShown() ? 'left out' : 'shown'}</p>;
  }
  const shellButton = () => screen.getByTestId('shell-shadow').textContent;

  test('the shell\'s SHADOW chat button is left out in arrival mode only', async () => {
    setGymTabletMark(true);
    render(<ShellButton />);
    await renderAsOpened();
    expect(shellButton()).toBe('left out');
    fireEvent.click(screen.getByRole('button', { name: 'Report pain or soreness' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dashboard' }).getAttribute('aria-current')).toBe('page'));
    expect(shellButton()).toBe('shown');
  });

  test('an unmarked device keeps the shell\'s SHADOW chat button', async () => {
    render(<ShellButton />);
    await renderAsOpened();
    expect(shellButton()).toBe('shown');
  });

  test('Report pain opens the whole Dashboard, and the name, "Not you?" and Done stay on screen', async () => {
    setGymTabletMark(true);
    profileCard = zzCard();
    await renderAsOpened();
    fireEvent.click(screen.getByRole('button', { name: 'Report pain or soreness' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dashboard' }).getAttribute('aria-current')).toBe('page'));
    expect(document.querySelector('[data-section="coach-work"]')).not.toBeNull();
    expect(screen.getByLabelText('Fight card for ZZ-AUDIT Athlete')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not you?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Done, sign me out' })).toBeTruthy();
  });

  /* ROUND-62 F1: on a marked tablet the press covers the page and makes it
     inert at once, before any answer (startTabletSignOut). A refused or
     unanswered sign-out keeps the cover up and is tried again every 15
     seconds; a hung one keeps it up as the idle sign-out does. Nothing of the
     athlete's comes back for the next child at the door. */
  const coverText = () => document.getElementById('gym-tablet-leaving')?.textContent;
  const pageInert = () => document.querySelector('[data-section="tablet-done"]')?.closest('[inert]') != null;

  test.each<[string, number | 'throw']>([
    ['refused (the server said no)', 500],
    ['unanswered (a gateway answered)', 503],
    ['unanswered (no connection)', 'throw'],
  ])('a %s sign-out keeps the page covered and inert, and is tried again', async (_name, answer) => {
    setGymTabletMark(true);
    logoutAnswer = answer;
    await renderAsOpened();
    jest.useFakeTimers({ advanceTimers: true });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Done, sign me out' }));
      expect(pageInert()).toBe(true);
      await waitFor(() => expect(coverText()).toBe('This tablet could not finish signing out. It keeps trying.'));
      expect(pageInert()).toBe(true);
      expect(leaveForLogin).not.toHaveBeenCalled();
      expect(postedTo('/api/pilot/auth/logout')).toHaveLength(1);
      await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
      expect(postedTo('/api/pilot/auth/logout')).toHaveLength(2);
      expect(pageInert()).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  test('"Not you?" and Done are one way out: a hung sign-out keeps the page covered and inert, and a second press sends nothing', async () => {
    setGymTabletMark(true);
    logoutHangs = true;
    await renderAsOpened();
    fireEvent.click(screen.getByRole('button', { name: 'Not you?' }));
    expect(coverText()).toBe('Signing out…');
    expect(pageInert()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Done, sign me out' }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(coverText()).toBe('Signing out…');
    expect(pageInert()).toBe(true);
    expect(postedTo('/api/pilot/auth/logout')).toHaveLength(1);
    expect(leaveForLogin).not.toHaveBeenCalled();
  });

  test('Done ends the session with the server, then loads /login in full', async () => {
    setGymTabletMark(true);
    await renderAsOpened();
    fireEvent.click(screen.getByRole('button', { name: 'Done, sign me out' }));
    await waitFor(() => expect(leaveForLogin).toHaveBeenCalledTimes(1));
    expect(postedTo('/api/pilot/auth/logout')).toHaveLength(1);
  });
});
