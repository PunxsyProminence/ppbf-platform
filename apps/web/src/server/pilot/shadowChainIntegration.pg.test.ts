/**
 * SHADOW integration audit, 2026-12-24 (docs/current/SHADOW_INTEGRATION_AUDIT_2026-12-24.md), against real PostgreSQL.
 *
 * It drives the chain as it stands on main for ONE gym and ONE adult athlete, on made-up data, through the real route
 * handlers, with every switch turned on here and nowhere else:
 *
 *   a class, a sampled window, taps by two coaches -> the two bars -> pattern tiers with coach calibration
 *     -> a ladder snapshot -> the ladder read                                                              (track A)
 *   check-ins and session load -> a suggested gap -> a confirmed gap -> the gap outcome under the v2 bar   (track B)
 *
 * Main moved while the audit was open. SIA-10, SIA-12 and SIA-16 were closed by #3003 (the gap-outcome bar is ratified
 * through the route and read back by the app's own reader), SIA-07 by #3009 (the lesson bar is refused), and SIA-08 and
 * SIA-13 by #2992 (the server stamps the evaluation day at confirm; the board calls work overdue by the gym's day).
 * #2994 gave the start day its column (SIA-09), which nothing writes yet. Their cases below are ordinary assertions now.
 * #3024 gave the window panel a control that adds a behaviour name (SIA-01): the first case sends that control's body.
 *
 * A link that works has an ordinary assertion. A break the audit proved is named with its id (SIA-nn):
 *   "SIA-nn today"  pins what main does now, so the reason the next case fails has been watched;
 *   test.failing    states the behaviour the named design asks for. Jest reports it green while it fails. When the break
 *                   is fixed it goes red ("Failing test passed even though it was supposed to fail").
 * (Jest's name for an expected failure is test.failing; test.fails is Vitest's.)
 *
 * WHEN A PAIR GOES RED AND EVERY OTHER CASE STAYS GREEN, THE BREAK WAS FIXED. Delete its "today" case and remove
 * `.failing` from the other, and name what is left for the link it now checks. If another case goes red with the pair,
 * a "fixture" case included, something else changed: read that first. If ONLY a "today" case goes red, main changed in
 * a way the expected failure could not recognise: read the change and rewrite the pair. A "today" case with no expected
 * failure beside it pins behaviour that is by ruling or by design, or whose fix no source read for the audit defines.
 * Neither case of a pair makes a record a later case stands on. Where a pair needs a record of its own, a case named
 * "fixture" makes it just before the pair (SIA-20): keep that case when the pair is converted. Cases run in file order
 * on one record, so a case outside a pair may be what a later case stands on: rewrite such a case, do not delete it.
 * Missing callers, missing writers and missing screens are in shadowChainWiring.test.ts, which runs with `npm test`.
 *
 * Where a stage has no source for one of its inputs on main, the test supplies that input itself and says so at the call.
 * That shows the stages after it work when fed. It is not a claim that the chain reaches them.
 *
 * WHAT IS REAL AND WHAT IS NOT. The route handlers, the writers, the engines and the database are the real ones, and the
 * role, scope and Microsoft-session checks behind the sign-in run as written. Where a screen has the step, the request is
 * that screen's: its route, and the body its code sends when nothing optional is filled in. A second coach joins a
 * window as their own class screen does (a session of their own, the athlete marked here on it, then Open for the same
 * behaviour). A behaviour name is added with the body the add-a-name control sends (components/BehaviourNameAdd.tsx, on
 * main since #3024, SIA-01; the control's own test pins that body). The names are added here before any class, where
 * the screen offers the control under a live session. Six kinds of request here are sent by no screen, each marked
 * where it is made: saving the ladder (SIA-02), the free-form report (SIA-26), the pattern read asked for no day (to
 * see its default), the probes of what another coach's session answers (SIA-18), the bars route's refusals (a coach, an
 * emailed-link session, changed numbers, the held lesson bar), and the gap filed by hand for the SIA-13 fixture. Not
 * real:
 *   - the gym, its accounts and memberships and the athlete: fixture rows inserted by SQL in beforeAll;
 *   - who is signed in: the session lookup (auth.ts resolvePrincipal) is replaced by `signIn`;
 *   - the parse of a request's body where a route reads it with request.json(): done in this file's own realm (see
 *     `call`). The bars route reads the request's text and parses it itself (since #3003, which closed SIA-16), so every
 *     ratification below goes through the route's own parser; with the replacement taken out the file passes all the same;
 *   - the clock, where a step must happen on another day: only `Date` is replaced (see `at`); timers and the database's
 *     own clock run as they are. So a class "on" an earlier day has that day only in its reports' observed time, which is
 *     all the tier engine reads; its session, presence mark and window rows carry the database's today. A session's
 *     date is in its request body, as the app sends it;
 *   - five values written by SQL, each marked at the statement: the ledger's two keys, which no writer sets, and its
 *     start time, which the route takes and no screen sends (SIA-05); and two drill assignments (SIA-13), written past
 *     the app's assign route because that route needs a library drill this fixture does not have;
 *   - the database's time zone, in the SIA-13 cases only, set through the app's own connection string;
 *   - one made-up lesson policy, marked where it is built: no lesson policy is approved (SIA-04), and the lesson engine
 *     cannot be called without one;
 *   - the three cases marked "no database" (SIA-22, SIA-23, SIA-27): they run the engines on readings made up in this
 *     file, and SIA-22 on a made-up intervention and outcome as well.
 * Some readings are taken by calling a module, not a route: the coach pair's agreement numbers (patternStanding.ts),
 * the bars in force (learningPolicies.ts; the bars route's GET returns them too) and the gap bar's reader, the stored
 * gap's rule and evidence (progression.ts), the ledger reader (lessonLedgerInputs.ts, SIA-04), the gap outcome
 * (gapOutcome.ts, SIA-11), and the database's own date (db.ts, in the SIA-13 cases). Apart from the bars, no route
 * gives these.
 *
 * The calendar is read once, when this file loads. A run that crosses the gym's midnight can fail for that reason alone;
 * the last case says so.
 *
 * Disposable, local-only embedded Postgres. It NEVER connects to production or staging. Every name, id and number below
 * is invented for this file.
 */

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

/* ts-jest compiles a plain `await import()` down to require(), which cannot load an ES module here. Building it through
   Function keeps a real dynamic import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.mock('./auth', () => {
  const actual = jest.requireActual('./auth');
  // The one stub: which session a request carries. http.ts's requirePrincipal and its Microsoft-session gate read the
  // principal from here and then run their own checks, unchanged.
  return { ...actual, resolvePrincipal: jest.fn() };
});

import { NextRequest } from 'next/server';

import { GYM_TIME_ZONE, gymDayIso } from '../../lib/gymTime';
import { POST as postLearningPolicy } from '../../../app/api/pilot/admin/learning-policies/route';
import { POST as postCheckIn } from '../../../app/api/pilot/athlete/check-in/route';
import { POST as postBehaviourKey } from '../../../app/api/pilot/coach/behaviour-keys/route';
import { POST as postBehaviourObservation } from '../../../app/api/pilot/coach/behaviour-observations/route';
import { GET as getBehaviourPatterns } from '../../../app/api/pilot/coach/behaviour-patterns/route';
import { GET as getWindow, PATCH as patchWindow } from '../../../app/api/pilot/coach/behaviour-windows/[windowId]/route';
import { GET as getWindows, POST as postWindow } from '../../../app/api/pilot/coach/behaviour-windows/route';
import { PATCH as patchExecution, POST as postExecution } from '../../../app/api/pilot/coach/intervention-executions/route';
import { POST as postProtocol } from '../../../app/api/pilot/coach/intervention-protocols/route';
import { POST as postReview } from '../../../app/api/pilot/coach/intervention-review/route';
import { POST as postKnowledgeLadder } from '../../../app/api/pilot/coach/knowledge-ladder/route';
import { GET as getGaps, POST as postGap } from '../../../app/api/pilot/progression/gaps/route';
import { GET as getSuggestions } from '../../../app/api/pilot/progression/suggestions/route';
import { POST as postRunAthlete } from '../../../app/api/pilot/session-scripts/runs/[runId]/athletes/route';
import { PATCH as patchRun } from '../../../app/api/pilot/session-scripts/runs/[runId]/route';
import { GET as getRuns, POST as postRun } from '../../../app/api/pilot/session-scripts/runs/route';
import { POST as postSession } from '../../../app/api/pilot/sessions/route';
import { POST as postSessionUpdate } from '../../../app/api/pilot/sessions/update/route';
import { POST as postKnowledgeProjection } from '../../../app/api/pilot/shadow/knowledge-projection/route';
import { type PilotPrincipal, resolvePrincipal } from './auth';
import { closePool, queryOne } from './db';
import { assessGapOutcome } from './gapOutcome';
import {
  APPROVED_GAP_OUTCOME_VERDICT_V2,
  APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
} from './gapOutcomeVerdictApprovedV2';
import { convertGapOutcomeVerdictBar, judgeGapOutcome, type RatifiedGapOutcomeVerdictBar } from './gapOutcomeVerdictPolicy';
import { KNOWLEDGE_LADDER_READER_SWITCH, type KnowledgeLadderRead, type KnowledgeLadderState } from './knowledgeLadderReader';
import { KNOWLEDGE_LADDER_WRITER_ENV, lastClosedReviewPoint } from './knowledgeLadderWriter';
import { gapOutcomeVerdictInForce, listActiveLearningPolicies } from './learningPolicies';
import {
  APPROVED_ATHLETE_LESSON_V1,
  APPROVED_CITATIONS_V1,
  APPROVED_OBSERVER_CALIBRATION_V1,
  APPROVED_PATTERN_FORMATION_V1,
} from './learningPolicyApprovedV1';
import { readLessonLedgerInputs } from './lessonLedgerInputs';
import { APPROVED_LESSON_POLICY_SETS, convertLessonBar, establishedInContextFor } from './lessonPolicyConverter';
import { evaluatePatternStanding } from './patternStanding';
import { type AthleteLessonPolicy, evaluateValidatedAthleteLesson } from './patterns/lessons';
import { evaluatePatternTiers, patternWindowPhase } from './patterns/tiers';
import type { BehaviourObservation } from './patterns/types';
import { getAthleteGapDetectionSources } from './progression';

jest.setTimeout(300_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-shadow-chain-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_shadow_chain';

// One gym, one adult athlete, three coaches and the gym's organization admin. All invented.
const ORG = 'org-sia-fixture';
const COACH_A = 'acct-sia-coach-a';
const COACH_B = 'acct-sia-coach-b';
/** A coach who has coded with nobody yet, so is in no calibrated pair. */
const COACH_C = 'acct-sia-coach-c';
const OFFICE = 'acct-sia-office';
const ATHLETE = 'ath-sia-adult';
const ATHLETE_ACCOUNT = 'acct-sia-athlete';
const SELF_REPORT = 'athlete_post_session_self_report';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let savedSwitches: Record<string, string | undefined>;

const connectionStringFor = (database: string) => `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Could not determine a free port')));
      }
    });
  });
}

// ── the gym's calendar ──────────────────────────────────────────────────────
// Every date is counted from the gym's today as a calendar day, never by subtracting 24 hours from an instant (a clock
// change would then repeat or skip a day).
const TODAY = gymDayIso(new Date())!;
function dayFromToday(offset: number): string {
  const day = new Date(`${TODAY}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}
/** 17:00 UTC is midday at the gym on that same calendar day, in both winter and summer time. */
const middayAtGym = (day: string, minute = 0) => `${day}T17:${String(minute).padStart(2, '0')}:00.000Z`;

// Only Date is replaced: with every timer left real, the database driver and the route handlers run as they always do.
const KEPT_REAL = [
  'nextTick', 'setImmediate', 'setInterval', 'setTimeout', 'clearImmediate', 'clearInterval', 'clearTimeout', 'queueMicrotask',
  'hrtime', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback',
] as const;
/** Runs `work` with the app's clock (JavaScript's Date) standing at `instant`. The database's own clock is not moved. */
async function at<T>(instant: string, work: () => Promise<T>): Promise<T> {
  jest.useFakeTimers({ doNotFake: [...KEPT_REAL], now: new Date(instant) });
  try {
    return await work();
  } finally {
    jest.useRealTimers();
  }
}

// ── who is signed in (the one stub) ─────────────────────────────────────────
type Who = 'coach-a' | 'coach-b' | 'coach-c' | 'office' | 'office-by-link' | 'athlete';
const staff = (accountId: string, role: 'coach' | 'organization_admin', signInMethod: 'microsoft' | 'magic_link' = 'microsoft'): PilotPrincipal => (
  { accountId, role, organizationId: ORG, athleteId: null, sessionToken: 't', authProvider: 'microsoft', signInMethod }
);
const PRINCIPALS: Record<Who, PilotPrincipal> = {
  'coach-a': staff(COACH_A, 'coach'),
  'coach-b': staff(COACH_B, 'coach'),
  'coach-c': staff(COACH_C, 'coach'),
  office: staff(OFFICE, 'organization_admin'),
  // The same organization admin, signed in by emailed link instead of Microsoft.
  'office-by-link': staff(OFFICE, 'organization_admin', 'magic_link'),
  athlete: { accountId: ATHLETE_ACCOUNT, role: 'athlete', organizationId: ORG, athleteId: ATHLETE, sessionToken: 't', authProvider: 'ppbf_local', signInMethod: 'pin' },
};
function signIn(who: Who): void {
  (resolvePrincipal as jest.Mock).mockResolvedValue(PRINCIPALS[who]);
}

interface Answer { status: number; json: Record<string, unknown> }
async function call<C = undefined>(
  who: Who,
  handler: (request: NextRequest, context: C) => Promise<Response>,
  url: string,
  body?: unknown,
  send: { method?: 'POST' | 'PATCH'; context?: C } = {},
): Promise<Answer> {
  signIn(who);
  const request = new NextRequest(`http://localhost${url}`, body === undefined
    ? { method: 'GET' }
    : { method: send.method ?? 'POST', body: JSON.stringify(body) });
  if (body !== undefined) {
    // Under Jest, request.json() hands back objects made outside this file's realm, so their prototype is not this
    // realm's Object.prototype (measured 2026-12-24). The bars route compares what it is sent with the approved bar,
    // prototypes included, and until #3003 it read its body with request.json(), so it refused the approved bar itself
    // (SIA-16). Since #3003 that route reads the request's text and parses it in its own realm, so this line no longer
    // touches it: every ratification in this file goes through the route's own parser. It stays for the other routes,
    // which read request.json() (kept on App Overwatch's word, PR #3002 comment 8036829339). With this line taken out the
    // whole file still passes (measured 2026-12-24, main with #3003 merged in), so nothing below depends on it.
    request.json = async () => JSON.parse(JSON.stringify(body));
  }
  const response = await handler(request, send.context as C);
  return { status: response.status, json: (await response.json().catch(() => ({}))) as Record<string, unknown> };
}

/** The answer's status, or a failure that shows what the route said. */
function expectStatus(answer: Answer, status: number): void {
  if (answer.status !== status) throw new Error(`expected ${status}, got ${answer.status}: ${JSON.stringify(answer.json)}`);
}

const rows = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const count = async (sql: string, params: unknown[] = []) => (await rows<{ n: number }>(sql, params))[0].n;

// ── track A fixture: eight classes, thirty chances of each behaviour, each tapped by both coaches ─────────────────────
// Eight gym days over 32 days, three settings, 28 shown and 2 not shown (the two misses in the first class, so the latest
// are shown). Thirty paired judgments that agree, with both answers present, is what the approved calibration bar asks
// of a coach pair (learningPolicyApprovedV1.ts: 30 judgments, 80% agreement, kappa 0.6), and both coaches read every class.
const CLASS_DAYS = [-34, -30, -25, -20, -15, -10, -6, -2];
const CHANCES_IN_CLASS = [4, 4, 4, 4, 4, 4, 3, 3];
const SETTINGS = ['session', 'open_floor', 'technical_sparring'] as const;
const REVIEW_DAY = dayFromToday(-1);
const WINDOWS = '/api/pilot/coach/behaviour-windows';
const RUNS = '/api/pilot/session-scripts/runs';

type Polarity = 'occurrence' | 'counterexample';
interface WindowPlan { behaviourKey: string; setting: string; taps: { polarity: Polarity; by: Who[] }[] }
interface LiveClass { runId: string; windowIds: string[] }

/** The three behaviour names the coach adds in the first case. */
const behaviour = { main: '', held: '', freeForm: '' };

const runContext = (runId: string) => ({ context: { params: Promise.resolve({ runId }) } });
const windowContext = (windowId: string) => ({ context: { params: Promise.resolve({ windowId }) } });
const tap = (who: Who, windowId: string, body: unknown) => call(who, patchWindow, `${WINDOWS}/${windowId}`, body, { method: 'PATCH', ...windowContext(windowId) });
// The bodies the live-session screen sends when nothing optional is typed. Finish names how the session ended, the count
// it filled in from the marks, whom its contact-level list showed, and the tap's own key (SessionScriptLiveDelivery.tsx
// finishBody and its kept save; SessionContactLevels.tsx contactLevelsBody). A presence tap carries how long ago it was
// made, the page that kept it and its own key (SessionRunPresence.tsx).
const finishRun = (who: Who, runId: string) => call(who, patchRun, `${RUNS}/${runId}`, {
  action: 'finish', run_state: 'completed', athletes_present: 1, levels_shown: [ATHLETE], request_key: randomUUID(),
}, { method: 'PATCH', ...runContext(runId) });
/** After a failed step only: end the session whatever was marked on it, so the next class can start. */
const abandonRun = (who: Who, runId: string) => call(who, patchRun, `${RUNS}/${runId}`, { action: 'finish', run_state: 'abandoned' }, { method: 'PATCH', ...runContext(runId) });
const markHere = (who: Who, runId: string) => call(who, postRunAthlete, `${RUNS}/${runId}/athletes`, {
  athlete_id: ATHLETE, present: true, tapped_ms_ago: 0, page_id: `page-sia-${who}`, request_key: randomUUID(),
}, runContext(runId));

/**
 * Another coach joins the class's windows the way their own class screen lets them (SIA-18): they start a "No class"
 * session of their own, mark the athlete here on it, and press Open for the same behaviour. The answer is the first
 * coach's window, which their screen then reads. Returns their own session's id.
 */
async function joinFromOwnScreen(who: Who, live: LiveClass, plans: WindowPlan[], started?: (runId: string) => void): Promise<string> {
  const ownRun = await call(who, postRun, RUNS, {});
  expectStatus(ownRun, 201);
  const ownRunId = (ownRun.json.run as { run_id: string }).run_id;
  started?.(ownRunId);
  expectStatus(await markHere(who, ownRunId), 200);
  // The Join list their panel reads is their own session's, so it never shows the other coach's window.
  expect(await call(who, getWindows, `${WINDOWS}?sessionRunId=${ownRunId}`)).toMatchObject({ status: 200, json: { windows: [] } });
  for (const [index, plan] of plans.entries()) {
    if (!plan.taps.some(({ by }) => by.includes(who))) continue;
    const joined = await call(who, postWindow, WINDOWS, {
      athleteId: ATHLETE, behaviourKey: plan.behaviourKey, sessionRunId: ownRunId, attemptContext: plan.setting, taskConstraint: 'controlled',
      chances: plan.taps.length,
    });
    expectStatus(joined, 201);
    expect(joined.json.window).toMatchObject({ window_id: live.windowIds[index], run_id: live.runId });
    // The screen reads the window it was handed: where the count stands, and none of the other coach's taps.
    const read = await call(who, getWindow, `${WINDOWS}/${live.windowIds[index]}`, undefined, windowContext(live.windowIds[index]));
    expect(read).toMatchObject({ status: 200, json: { currentChance: 1, myTaps: [] } });
  }
  return ownRunId;
}

/**
 * One class on one gym day, as the live-session screen runs it: coach A starts a plain session, marks the athlete here,
 * and opens one sampled window per behaviour; every other coach named joins from their own screen; each chance is tapped
 * by the coaches named; the windows are closed and the sessions finished. Every step is a request a screen sends. The
 * clock moves on a minute for each chance. If a step fails, the sessions are still finished before the failure is
 * passed on: a session left live would stop the next class from starting, and that failure would hide this one.
 */
async function runClass(day: string, plans: WindowPlan[], startMinute = 0, whileOpen?: (live: LiveClass) => Promise<void>): Promise<LiveClass> {
  let minute = startMinute;
  return at(middayAtGym(day, minute), async () => {
    const started = await call('coach-a', postRun, RUNS, {});
    expectStatus(started, 201);
    const runId = (started.json.run as { run_id: string }).run_id;
    // Every session this class starts, coach A's first; they are finished in reverse, coach A's last.
    const sessions: [Who, string][] = [['coach-a', runId]];
    const windowIds: string[] = [];
    const live = { runId, windowIds };
    try {
      expectStatus(await markHere('coach-a', runId), 200);
      for (const plan of plans) {
        const opened = await call('coach-a', postWindow, WINDOWS, {
          athleteId: ATHLETE, behaviourKey: plan.behaviourKey, sessionRunId: runId, attemptContext: plan.setting, taskConstraint: 'controlled',
          chances: plan.taps.length,
        });
        expectStatus(opened, 201);
        windowIds.push((opened.json.window as { window_id: string }).window_id);
      }
      await whileOpen?.(live);
      const others = [...new Set(plans.flatMap((plan) => plan.taps.flatMap(({ by }) => by)))].filter((who) => who !== 'coach-a');
      for (const who of others) await joinFromOwnScreen(who, live, plans, (ownRunId) => sessions.push([who, ownRunId]));
      for (const [index, plan] of plans.entries()) {
        for (const [chance, { polarity, by }] of plan.taps.entries()) {
          minute += 1;
          jest.setSystemTime(new Date(middayAtGym(day, minute)));
          for (const who of by) expectStatus(await tap(who, windowIds[index], { action: 'tap', chance: chance + 1, polarity }), 200);
        }
        expectStatus(await tap('coach-a', windowIds[index], { action: 'close' }), 200);
      }
    } catch (error) {
      for (const [who, sessionId] of [...sessions].reverse()) await abandonRun(who, sessionId).catch(() => undefined);
      throw error;
    }
    for (const [who, sessionId] of [...sessions].reverse()) expectStatus(await finishRun(who, sessionId), 200);
    return live;
  });
}

/** Class `index` of the eight: one window on each of the two behaviours, every chance tapped by coach A and coach B. */
function fixtureClass(index: number): WindowPlan[] {
  const taps = Array.from({ length: CHANCES_IN_CLASS[index] }, (_, chance) => ({
    // The two "not shown" are the first two chances of the first class.
    polarity: (index === 0 && chance < 2 ? 'counterexample' : 'occurrence') as Polarity,
    by: ['coach-a', 'coach-b'] as Who[],
  }));
  return [behaviour.main, behaviour.held].map((behaviourKey) => ({ behaviourKey, setting: SETTINGS[index % SETTINGS.length], taps }));
}

const ratify = (kind: string, parameters: unknown, citations: unknown, who: Who = 'office') =>
  call(who, postLearningPolicy, '/api/pilot/admin/learning-policies', { kind, parameters, citations });

interface Standing {
  behaviourKey: string; tier: string | null; calibrationBarInForce: boolean; singleObserver: boolean; heldForRulingConflictAttempts: number;
  standings: Record<'emerging' | 'pattern' | 'established', { met: boolean; shortfalls: string[] }>;
  counts: { sessions: number; codedChances: number; occurrences: number; contexts: number; spanDays: number | null; coaches: number; trailingMisses: number };
  unverifiedCounts: { codedChances: number };
}
interface PatternAnswer {
  reviewDate: string;
  asOf: string;
  notEvaluated: string | null;
  bars: { pattern: { version: number } | null; calibration: { version: number } | null } | null;
  behaviours: Standing[];
}
async function patterns(): Promise<PatternAnswer> {
  const answer = await call('coach-a', getBehaviourPatterns, `/api/pilot/coach/behaviour-patterns?athleteId=${ATHLETE}&reviewDate=${REVIEW_DAY}`);
  expectStatus(answer, 200);
  return answer.json as unknown as PatternAnswer;
}
const standingOf = async (behaviourKey: string) => (await patterns()).behaviours.find((standing) => standing.behaviourKey === behaviourKey)!;
/** How the two coaches' paired judgments on a behaviour stand against the calibration bar, as the tier engine computes it. */
async function pairOf(behaviourKey: string) {
  const standing = await evaluatePatternStanding({ organizationId: ORG, athleteId: ATHLETE, behaviourKey, asOf: lastClosedReviewPoint(new Date())!.asOf });
  const pair = standing.evaluation!.pairCalibrations.find((entry) => entry.observers.includes(COACH_A) && entry.observers.includes(COACH_B))!;
  return { pairedJudgments: pair.pairedJudgments, calibrated: pair.calibrated, recent: { pairedJudgments: pair.recent.pairedJudgments, observedAgreement: pair.recent.observedAgreement, kappa: pair.recent.kappa } };
}

// No screen, script or job sends this request (SIA-02): the test is the ladder writer's only caller.
const saveLadder = () => call('coach-a', postKnowledgeLadder, '/api/pilot/coach/knowledge-ladder', { athleteId: ATHLETE, behaviourKey: behaviour.main });
const readProjection = (who: Who = 'coach-a') => call(who, postKnowledgeProjection, '/api/pilot/shadow/knowledge-projection', { limit: 10 });
const snapshots = () => count('select count(*)::int as n from pilot.knowledge_ladder_snapshots where organization_id = $1', [ORG]);
async function withSwitch<T>(name: string, work: () => Promise<T>): Promise<T> {
  process.env[name] = 'true';
  try {
    return await work();
  } finally {
    delete process.env[name];
  }
}
/** The ladder as staff read it with the reader on: the main behaviour's snapshots, newest first. */
async function ladderOfMain(): Promise<KnowledgeLadderState[]> {
  const answer = await withSwitch(KNOWLEDGE_LADDER_READER_SWITCH, () => readProjection());
  expectStatus(answer, 200);
  const ladder = answer.json.ladder as KnowledgeLadderRead;
  expect(ladder.truncated).toBe(false);
  return ladder.items.filter((item) => item.behaviour_key === behaviour.main);
}
/** lessonPolicyConverter.ts's D23 rule in TypeScript, fed from one state the reader returned. Nothing on main calls it (SIA-04). */
const d23WordFor = (state: KnowledgeLadderState) => establishedInContextFor({
  tier: state.tier,
  barInForce: !state.reasons.includes('PATTERN_BAR_NOT_IN_FORCE') && !state.reasons.includes('CALIBRATION_BAR_NOT_IN_FORCE'),
  snapshotCurrent: !state.reasons.includes('SUPERSEDED') && !state.reasons.includes('NEWER_SNAPSHOT'),
});

// ── track B fixture: session load and check-ins ─────────────────────────────
// One rated session in each of the four weeks before this one (150 each), two this week (600): 4.0 times the usual week.
const SESSIONS = [
  { day: -30, rpe: 5, minutes: 30 }, { day: -23, rpe: 5, minutes: 30 }, { day: -16, rpe: 5, minutes: 30 }, { day: -9, rpe: 5, minutes: 30 },
  { day: -4, rpe: 6, minutes: 50 }, { day: -2, rpe: 6, minutes: 50 },
];
// Energy 1-5. Seven answers in the four weeks before this one, four low ones this week, then today's. Day -7 is the
// last day outside "this week" (the seven gym days ending today) and day -6 the first inside it, so the two stages that
// must agree on that edge (rule 7's window and the outcome adapter's baseline) are each pinned on both sides of it.
const EARLIER_ENERGY = [
  { day: -30, energy: 3 }, { day: -26, energy: 3 }, { day: -22, energy: 2 }, { day: -18, energy: 3 }, { day: -14, energy: 3 }, { day: -10, energy: 3 },
  { day: -7, energy: 3 },
];
const THIS_WEEK_ENERGY = [{ day: -6, energy: 1 }, { day: -5, energy: 1 }, { day: -3, energy: 2 }, { day: -1, energy: 1 }];
const TODAY_ENERGY = 2;
// What the readings would be after the work began, filed on the five days after today. No reader of these exists on main
// (SIA-11), and the U5 design's read leaves out days after the gym's today (7.1): on the day this file runs that read
// would still answer "too few after points". The gap-outcome cases hand the adapter every stored row.
const LATER_ENERGY = [{ day: 1, energy: 5 }, { day: 2, energy: 5 }, { day: 3, energy: 4 }, { day: 4, energy: 5 }, { day: 5, energy: 5 }];

/** The athlete's own check-in through the route, on the gym day the clock stands at. */
const checkInThroughRoute = (energy: number) => call('athlete', postCheckIn, '/api/pilot/athlete/check-in', { energy });

interface Card { athlete_id: string; rule: string; gap_type: string; suggested_description: string; evidence: Record<string, number | string>; blocked: string[] }
async function board(): Promise<Card[]> {
  const answer = await call('coach-a', getSuggestions, '/api/pilot/progression/suggestions');
  expectStatus(answer, 200);
  return answer.json.items as Card[];
}
let confirmedGapId: string;
const storedGap = async () => (await getAthleteGapDetectionSources(ORG, ATHLETE)).find((gap) => gap.gap_id === confirmedGapId)!;
/** This athlete's energy answers as the outcome adapter takes them (U5 design 7.1: the day as text, the value as stored). */
const energyReadings = async () => (await rows<{ day: string; energy: number | null }>(
  `select checked_in_on::text as day, energy from pilot.athlete_check_ins where organization_id = $1 and athlete_id = $2`, [ORG, ATHLETE],
)).map((row) => ({ observedAt: row.day, value: row.energy }));

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += String(chunk);
  });
  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, 280_000);
    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        // Keep draining the server's stdout, where its log goes: unread, the pipe fills and Postgres blocks.
        serverProcess.stdout.resume();
        resolve();
      }
    });
    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${DATABASE_NAME}`);
  await admin.query(`create database ${DATABASE_NAME}`);
  await admin.end();

  db = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  // The whole schema in the workflow's `all` order: every migration on main, nothing else.
  await (helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>)(db, { infraDir: INFRA_DIR });

  await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, 'Fixture Gym (synthetic)', 'active')`, [ORG]);
  for (const [accountId, role] of [[COACH_A, 'coach'], [COACH_B, 'coach'], [COACH_C, 'coach'], [OFFICE, 'organization_admin'], [ATHLETE_ACCOUNT, 'athlete']]) {
    await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, $4)`,
      [accountId, role, ORG, role === 'athlete' ? 'ppbf_local' : 'microsoft']);
    await db.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`, [accountId, ORG, role]);
  }
  // An adult: the date of birth is decades back, so no minor rule applies anywhere in this file.
  await db.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Synthetic Adult (fixture)', '1996-03-04', 'fixture', 'active', 'Fixture contact', true, $3, now(), now())`,
    [ORG, ATHLETE, COACH_A],
  );

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(DATABASE_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it).
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  // The two ladder switches, as the process started: each case that needs one on sets it and this file puts both back.
  savedSwitches = {
    [KNOWLEDGE_LADDER_WRITER_ENV]: process.env[KNOWLEDGE_LADDER_WRITER_ENV],
    [KNOWLEDGE_LADDER_READER_SWITCH]: process.env[KNOWLEDGE_LADDER_READER_SWITCH],
  };
  delete process.env[KNOWLEDGE_LADDER_WRITER_ENV];
  delete process.env[KNOWLEDGE_LADDER_READER_SWITCH];
}, 600_000);

afterAll(async () => {
  jest.useRealTimers();
  for (const [name, value] of Object.entries(savedSwitches ?? {})) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await closePool().catch(() => {});
  await db?.end().catch(() => {});
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(safetyTimer);
      resolve();
    };
    const safetyTimer = setTimeout(finish, 15_000);
    safetyTimer.unref();
    serverProcess.once('exit', finish);
    serverProcess.kill('SIGTERM');
  });
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

describe('track A: classes and taps to a ladder snapshot', () => {
  test('a coach adds behaviour names through the route, with the body the add-a-name control sends (SIA-01)', async () => {
    for (const name of ['main', 'held', 'freeForm'] as const) {
      const added = await call('coach-a', postBehaviourKey, '/api/pilot/coach/behaviour-keys', { label: `Fixture behaviour ${name} (synthetic)`, skillId: 'SK-JAB-01' });
      expectStatus(added, 201);
      behaviour[name] = (added.json.key as { behaviour_key: string }).behaviour_key;
      expect(behaviour[name]).toMatch(/^bk_[0-9a-f]{16}$/);
    }
    expect(new Set(Object.values(behaviour)).size).toBe(3);
  });

  test('SIA-18 today: a second coach reaches the first coach\'s window only through a session of their own; the Join list never shows it', async () => {
    const live = await runClass(dayFromToday(CLASS_DAYS[0]), fixtureClass(0), 0, async ({ runId, windowIds }) => {
      // Before coach B has a session of their own, their class screen has nothing to show: it reads the signed-in
      // coach's own live session, and they have none. The window panel is mounted only under that session
      // (shadowChainWiring.test.ts pins where).
      const own = await call('coach-b', getRuns, RUNS);
      expectStatus(own, 200);
      expect(own.json.run).toBeNull();
      // The next two requests are probes: no screen sends them, because no screen hands coach B another coach's
      // session id. Coach A's session reads as missing to coach B: they cannot mark anyone here on it.
      const mark = await markHere('coach-b', runId);
      expect(mark).toMatchObject({ status: 404, json: { error: 'SESSION_RUN_NOT_FOUND' } });
      // The list route would show coach B the session's open windows, given its id. No screen asks with another
      // coach's session id, so this is the server's answer only.
      const listed = await call('coach-b', getWindows, `${WINDOWS}?sessionRunId=${runId}`);
      expectStatus(listed, 200);
      expect((listed.json.windows as { window_id: string }[]).map((window) => window.window_id).sort()).toEqual([...windowIds].sort());
      // What coach B can do from their screen follows in runClass (joinFromOwnScreen): a session of their own, the
      // athlete marked here on it, Open for the same behaviour. That hands back coach A's window.
    });
    // Both coaches' taps landed on coach A's windows, under coach A's session: every chance of the class is one moment
    // read by two coaches, and nothing is filed under coach B's own session.
    expect(await rows(
      `select session_key, count(distinct episode_id)::int as chances, count(*)::int as reports, count(distinct observer_account_id)::int as coaches
         from pilot.behaviour_observations where organization_id = $1 group by session_key`, [ORG],
    )).toEqual([{ session_key: `run:${live.runId}`, chances: 2 * CHANCES_IN_CLASS[0], reports: 4 * CHANCES_IN_CLASS[0], coaches: 2 }]);
  });

  test('seven more classes: thirty chances of each behaviour, each tapped by both coaches through the window route', async () => {
    for (let index = 1; index < CLASS_DAYS.length; index += 1) await runClass(dayFromToday(CLASS_DAYS[index]), fixtureClass(index));
    for (const behaviourKey of [behaviour.main, behaviour.held]) {
      const of = [ORG, ATHLETE, behaviourKey];
      expect(await count('select count(*)::int as n from pilot.behaviour_observations where organization_id = $1 and athlete_id = $2 and behaviour_key = $3', of)).toBe(60);
      // A chance is one moment: one episode, two coaches, one time, one session, one setting.
      expect(await count(
        `select count(*)::int as n from (select episode_id from pilot.behaviour_observations where organization_id = $1 and athlete_id = $2 and behaviour_key = $3
           group by episode_id having count(distinct observer_account_id) = 2 and count(distinct observed_at) = 1
              and count(distinct session_key) = 1 and count(distinct task_context_key) = 1) paired`, of)).toBe(30);
      // A session is a class run, and a tap says nothing of whose fault it was.
      expect(await rows(
        `select count(distinct session_key)::int as sessions, bool_and(session_key like 'run:%') as from_runs,
                string_agg(distinct attribution_target, ',') as targets
           from pilot.behaviour_observations where organization_id = $1 and athlete_id = $2 and behaviour_key = $3`, of,
      )).toEqual([{ sessions: 8, from_runs: true, targets: 'unresolved' }]);
    }
  });

  test('with no bar ratified nothing is evaluated, and the ladder writer writes nothing', async () => {
    expect(await patterns()).toMatchObject({ notEvaluated: 'no_pattern_bar_in_force', behaviours: [] });
    const saved = await withSwitch(KNOWLEDGE_LADDER_WRITER_ENV, saveLadder);
    expect(saved).toMatchObject({ status: 200, json: { notEvaluated: 'no_pattern_bar_in_force', writes: [] } });
    expect(await snapshots()).toBe(0);
  });

  test('the organization admin puts the approved pattern bar in force through the route (D5), on a Microsoft session only', async () => {
    // Three requests in this case are probes of the route's refusals, sent by no screen: the bars page offers "Put in
    // force" only to the organization admin on a Microsoft sign-in, and sends the approved bar as it is.
    // The Microsoft-session gate is the app's own (http.ts): the same admin signed in by emailed link is refused.
    const byLink = await ratify('pattern_formation', APPROVED_PATTERN_FORMATION_V1, APPROVED_CITATIONS_V1.pattern_formation, 'office-by-link');
    expectStatus(byLink, 403);
    expect(await listActiveLearningPolicies(ORG)).toEqual([]);
    const saved = await ratify('pattern_formation', APPROVED_PATTERN_FORMATION_V1, APPROVED_CITATIONS_V1.pattern_formation);
    expectStatus(saved, 201);
    // A coach is refused, and so are numbers that are not the approved ones.
    const asCoach = await ratify('observer_calibration', APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_CITATIONS_V1.observer_calibration, 'coach-a');
    expectStatus(asCoach, 403);
    const loosened = await ratify('observer_calibration', { ...APPROVED_OBSERVER_CALIBRATION_V1, minimumPairedJudgments: 2 }, APPROVED_CITATIONS_V1.observer_calibration);
    expectStatus(loosened, 400);
    expect((await listActiveLearningPolicies(ORG)).map((policy) => policy.policy_kind)).toEqual(['pattern_formation']);
  });

  test('pattern bar only: the engine runs, no coach pair is calibrated, and every reading is unverified', async () => {
    const answer = await patterns();
    expect(answer).toMatchObject({ notEvaluated: null, bars: { pattern: { version: 1 }, calibration: null } });
    expect(answer.behaviours.map((standing) => standing.behaviourKey).sort()).toEqual([behaviour.main, behaviour.held].sort());
    for (const standing of answer.behaviours) {
      expect(standing).toMatchObject({ tier: null, calibrationBarInForce: false, counts: { codedChances: 0, coaches: 0 }, unverifiedCounts: { codedChances: 30 } });
    }
  });

  test('both bars: coach calibration is consumed and the athlete\'s behaviour reads established', async () => {
    const saved = await ratify('observer_calibration', APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_CITATIONS_V1.observer_calibration);
    expectStatus(saved, 201);
    const answer = await patterns();
    expect(answer).toMatchObject({ notEvaluated: null, bars: { pattern: { version: 1 }, calibration: { version: 1 } } });
    for (const behaviourKey of [behaviour.main, behaviour.held]) {
      expect(answer.behaviours.find((standing) => standing.behaviourKey === behaviourKey)).toMatchObject({
        tier: 'established',
        calibrationBarInForce: true,
        singleObserver: false,
        heldForRulingConflictAttempts: 0,
        counts: { sessions: 8, codedChances: 30, occurrences: 28, contexts: 3, spanDays: 32, coaches: 2, trailingMisses: 0 },
        unverifiedCounts: { codedChances: 0 },
      });
    }
    // The pair's latest thirty paired judgments: all agreed, and both answers among them, so kappa is 1.
    expect(await pairOf(behaviour.main)).toEqual({ pairedJudgments: 30, calibrated: true, recent: { pairedJudgments: 30, observedAgreement: 1, kappa: 1 } });
  });

  test('ladder writer switch off (the default): the route is a plain 404 and nothing is written', async () => {
    expect(process.env[KNOWLEDGE_LADDER_WRITER_ENV]).toBeUndefined();
    expect((await saveLadder()).status).toBe(404);
    expect(await snapshots()).toBe(0);
  });

  test('ladder writer switch on: the standing the pattern read shows is saved as one snapshot under both bars', async () => {
    const saved = await withSwitch(KNOWLEDGE_LADDER_WRITER_ENV, saveLadder);
    expect(saved).toMatchObject({
      status: 200,
      json: { reviewDate: REVIEW_DAY, notEvaluated: null, writes: [{ behaviourKey: behaviour.main, outcome: 'written', superseded: 0 }] },
    });
    // The writer's review point is the one the pattern read takes when it is asked for no day (its default), and the
    // instant it answers with when asked for that day by name. (The coach's review screen opens on this day and can be
    // turned to an earlier one; the writer always takes this one.) The screen always names a day, so the read below,
    // which names none, is a probe of the route's default and not a screen's request.
    const byDefault = await call('coach-a', getBehaviourPatterns, `/api/pilot/coach/behaviour-patterns?athleteId=${ATHLETE}`);
    expect(byDefault).toMatchObject({ status: 200, json: { reviewDate: REVIEW_DAY, asOf: saved.json.asOf } });
    const read = await patterns();
    expect(read.reviewDate).toBe(REVIEW_DAY);
    expect(saved.json.asOf).toBe(read.asOf);
    expect(await rows(
      `select s.policy_kind, s.tier, cardinality(s.admitted_observation_ids) as reports,
              exists (select 1 from pilot.learning_policies p where p.organization_id = s.organization_id and p.policy_id = s.policy_id
                        and p.policy_kind = 'pattern_formation' and p.version = s.policy_version and p.status = 'active') as pattern_bar,
              exists (select 1 from pilot.learning_policies p where p.organization_id = s.organization_id and p.policy_id = s.calibration_policy_id
                        and p.policy_kind = 'observer_calibration' and p.version = s.calibration_policy_version and p.status = 'active') as calibration_bar
         from pilot.knowledge_ladder_snapshots s where s.organization_id = $1 and s.athlete_id = $2 and s.behaviour_key = $3`,
      [ORG, ATHLETE, behaviour.main],
    )).toEqual([{ policy_kind: 'pattern_formation', tier: 'established', reports: 60, pattern_bar: true, calibration_bar: true }]);
  });

  test('ladder reader switch off (the default): the knowledge projection answers without a ladder', async () => {
    expect(process.env[KNOWLEDGE_LADDER_READER_SWITCH]).toBeUndefined();
    const answer = await readProjection();
    expectStatus(answer, 200);
    expect(answer.json).not.toHaveProperty('ladder');
  });

  test('ladder reader switch on: staff read the snapshot as counted (D23); an athlete is sent no ladder', async () => {
    const items = await ladderOfMain();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ policy_kind: 'pattern_formation', athlete_id: ATHLETE, tier: 'established', counted: true, reasons: [] });
    const asAthlete = await withSwitch(KNOWLEDGE_LADDER_READER_SWITCH, () => readProjection('athlete'));
    expectStatus(asAthlete, 200);
    expect(asAthlete.json).not.toHaveProperty('ladder');
  });

  test('SIA-24 today: a second save with nothing changed writes another snapshot and replaces the first', async () => {
    const again = await withSwitch(KNOWLEDGE_LADDER_WRITER_ENV, saveLadder);
    expect(again).toMatchObject({ status: 200, json: { writes: [{ behaviourKey: behaviour.main, outcome: 'written', superseded: 1 }] } });
    expect(await snapshots()).toBe(2);
    // The read returns both, newest first: the new one counts, the replaced one does not.
    const [newest, replaced] = await ladderOfMain();
    expect(newest).toMatchObject({ tier: 'established', counted: true, reasons: [] });
    expect(replaced).toMatchObject({ tier: 'established', counted: false, reasons: ['SUPERSEDED', 'NEWER_SNAPSHOT'] });
    // The database's D23 answer and the app's own D23 rule (for the lesson engine's input) give the same word for each.
    expect(d23WordFor(newest)).toBe('ESTABLISHED_IN_CONTEXT');
    expect(d23WordFor(replaced)).toBeNull();
  });

  test('SIA-21 today (by ruling): one chance a not-yet-calibrated coach taps beside a calibrated coach withholds every tier of that behaviour', async () => {
    expect((await standingOf(behaviour.held)).tier).toBe('established');
    await runClass(REVIEW_DAY, [{ behaviourKey: behaviour.held, setting: 'session', taps: [{ polarity: 'occurrence', by: ['coach-a', 'coach-c'] }] }]);
    const held = await standingOf(behaviour.held);
    // No tier, and no shortfall to explain it: the counts are what they were, and the one attempt is held for a person.
    expect(held).toMatchObject({
      tier: null,
      heldForRulingConflictAttempts: 1,
      standings: { emerging: { met: false, shortfalls: [] }, pattern: { met: false, shortfalls: [] }, established: { met: false, shortfalls: [] } },
      counts: { sessions: 8, codedChances: 30, occurrences: 28 },
      unverifiedCounts: { codedChances: 1 },
    });
    // The other behaviour, which coach C never touched, is unchanged.
    expect((await standingOf(behaviour.main)).tier).toBe('established');
  });

  test('SIA-26 today: the free-form report route files a paired report, and takes a session day and a moment on different days', async () => {
    // No screen posts to this route (the audit's wiring map, row A2): these two requests are the test's own.
    const report = {
      athleteId: ATHLETE, behaviourKey: behaviour.freeForm, sessionDate: dayFromToday(-9), attemptContext: 'session', taskConstraint: 'controlled',
      polarity: 'occurrence', attributionTarget: 'athlete', attributionCertainty: 'probable',
      // Six days after the session day it is filed under.
      observedAt: middayAtGym(dayFromToday(-3)),
    };
    const first = await call('coach-a', postBehaviourObservation, '/api/pilot/coach/behaviour-observations', report);
    expectStatus(first, 201);
    // The second coach reports the same moment, so the two reports are one attempt (a paired judgment).
    const second = await call('coach-b', postBehaviourObservation, '/api/pilot/coach/behaviour-observations', {
      ...report, observedAt: undefined, sameMomentAs: (first.json.observation as { observation_id: string }).observation_id,
    });
    expectStatus(second, 201);
    const stored = await rows<{ session_key: string; observed_at: Date; episode_id: string; observer_account_id: string }>(
      `select session_key, observed_at, episode_id, observer_account_id
         from pilot.behaviour_observations where organization_id = $1 and behaviour_key = $2 order by observer_account_id`, [ORG, behaviour.freeForm]);
    // Two reports, one moment: filed under one session day, timed on another.
    expect(stored.map((row) => ({ by: row.observer_account_id, session: row.session_key, moment: new Date(row.observed_at).toISOString() }))).toEqual([
      { by: COACH_A, session: `day:${dayFromToday(-9)}`, moment: middayAtGym(dayFromToday(-3)) },
      { by: COACH_B, session: `day:${dayFromToday(-9)}`, moment: middayAtGym(dayFromToday(-3)) },
    ]);
    expect(new Set(stored.map((row) => row.episode_id)).size).toBe(1);
  });

  // The last cases of this track take the main behaviour's tier away, so they come after everything that needs it.
  // Ruled by App Overwatch on PR #3002 (comment 8036829339, 2026-12-24): when kappa has no value because both coaches gave
  // the same answer on every judgment in the latest 30, the pair keeps the standing from its most recent window in which
  // kappa did have a value; a pair whose kappa never had a value is not calibrated, as now. A build item after the audit.
  //
  // Six cases, in two groups of three: the tier, then the ladder. In each group a "fixture" case makes the record (two
  // taps; one save) and asserts only what holds with or without the ruling while `recent` reports the latest window,
  // and a pair follows it: a "today" case and an expected failure, which read that record and change nothing.
  // WHEN THE RULING IS BUILT, and the pair then reads as `calibrated`, both pairs go red and both fixture cases stay
  // green. Delete the two "today" cases, remove `.failing` from the two expected failures, and keep the two fixture
  // cases: the cases left need the taps and the save. Then rewrite the comments left here, which speak of pairs and of
  // a tier that goes away. A build that leaves `calibrated` to the latest window and carries the ruling in another field
  // leaves the tier's expected failure as it is and turns the other three red: rewrite that pair for the new field.
  // A build that changes what `recent` reports turns the first fixture case red: rewrite its last check for that build.
  // These cases cannot tell the ruling from "no kappa in the latest window, so judge the whole record": on this record
  // both give one answer. The build brings its own unit cases for "the most recent window in which kappa had a value".
  test('SIA-20 fixture: two more agreed "shown" give the pair thirty-two paired judgments', async () => {
    // The record so far sits on the edge: its only two "not shown" are the two oldest of exactly thirty paired judgments.
    expect((await standingOf(behaviour.main)).tier).toBe('established');
    expect((await pairOf(behaviour.main)).pairedJudgments).toBe(30);
    await runClass(REVIEW_DAY, [{
      behaviourKey: behaviour.main, setting: 'open_floor',
      taps: [{ polarity: 'occurrence', by: ['coach-a', 'coach-b'] }, { polarity: 'occurrence', by: ['coach-a', 'coach-b'] }],
    }], 20);
    // Both taps are filed as paired judgments, and the latest thirty now hold one answer, so kappa has no value there.
    // That premise is checked here, where it outlives the "today" case. What standing the engine gives the pair is the
    // pair's business, below.
    expect((await pairOf(behaviour.main)).pairedJudgments).toBe(32);
    expect((await pairOf(behaviour.main)).recent).toEqual({ pairedJudgments: 30, observedAgreement: 1, kappa: null });
  });

  test('SIA-20 today: once the pair\'s latest thirty judgments are all "shown", its calibration and the tier are gone', async () => {
    // The two agreed "shown" pushed both misses out of the latest thirty. The pair still agrees on everything, kappa has
    // no value, and the engine reads an undefined kappa as not calibrated (patterns/inference/reliability.ts).
    expect(await pairOf(behaviour.main)).toEqual({ pairedJudgments: 32, calibrated: false, recent: { pairedJudgments: 30, observedAgreement: 1, kappa: null } });
    expect(await standingOf(behaviour.main)).toMatchObject({
      tier: null, calibrationBarInForce: true, counts: { sessions: 0, codedChances: 0, coaches: 0 }, unverifiedCounts: { codedChances: 32 },
    });
  });

  test.failing('SIA-20: a pair in full agreement keeps the standing of its last window in which kappa had a value, and the tier with it (ruled 2026-12-24)', async () => {
    // Only on the record the fixture case made: if its two taps were never filed, this must not read as fixed.
    expect((await pairOf(behaviour.main)).pairedJudgments).toBe(32);
    // The window before this one (judgments 2 to 31) still held one agreed "not shown": kappa 1, agreement 1, calibrated.
    expect((await pairOf(behaviour.main)).calibrated).toBe(true);
    // With the pair counting, the record is 32 chances, 30 shown, on nine days in three settings.
    expect((await standingOf(behaviour.main)).tier).toBe('established');
  });

  test('SIA-20 fixture, on the ladder: the ladder is saved once more, after those two taps', async () => {
    const saved = await withSwitch(KNOWLEDGE_LADDER_WRITER_ENV, saveLadder);
    // A third snapshot of this behaviour replaces the second, whatever tier it carries.
    expect(saved).toMatchObject({ status: 200, json: { writes: [{ behaviourKey: behaviour.main, outcome: 'written', superseded: 1 }] } });
    expect(await ladderOfMain()).toHaveLength(3);
  });

  test('SIA-20 today, on the ladder: the snapshot that save wrote has no tier and does not count', async () => {
    const [newest, ...older] = await ladderOfMain();
    expect(newest).toMatchObject({ tier: null, counted: false, reasons: ['TIER_NOT_ESTABLISHED'] });
    expect(older.map((state) => state.counted)).toEqual([false, false]);
    expect(d23WordFor(newest)).toBeNull();
  });

  test.failing('SIA-20, on the ladder: the snapshot that save wrote is established and counts (ruled 2026-12-24)', async () => {
    const [newest, ...older] = await ladderOfMain();
    // Only on the record the two fixture cases made: without the two taps, or without the save, this must not read as fixed.
    expect((await pairOf(behaviour.main)).pairedJudgments).toBe(32);
    expect(older).toHaveLength(2);
    expect(newest).toMatchObject({ tier: 'established', counted: true, reasons: [] });
    expect(older.map((state) => state.counted)).toEqual([false, false]);
    expect(d23WordFor(newest)).toBe('ESTABLISHED_IN_CONTEXT');
    // And only with the tier itself back: a snapshot that is established while the pattern read is not is a stale save.
    expect((await standingOf(behaviour.main)).tier).toBe('established');
  });
});

describe('track A, the lesson stage: held, and not fed', () => {
  let executionId: string;
  const EXECUTIONS = '/api/pilot/coach/intervention-executions';
  // No lesson policy is approved (SIA-04), and the engine cannot be called without one. These numbers are made up for
  // this file, to reach the engine's own checks; nothing here says what an approved policy should hold.
  const MADE_UP_POLICY: AthleteLessonPolicy = {
    policyVersion: 'made-up-for-this-test', ratifiedByAccountId: OFFICE, ratifiedAt: middayAtGym(dayFromToday(-40)),
    minimumTransferContexts: 1, retentionWindowDays: 1, minimumRetentionObservations: 1, requireHumanReviewedOutcome: true, acceptedMatchStates: ['match'],
  };

  test('an intervention is logged, closed and reviewed through the ledger\'s routes, with the bodies the screens send', async () => {
    // The protocol form's body (app/coach/intervention-protocols/page.tsx): every field of the form, the empty ones as
    // empty text, the athlete, and no exposure filled in.
    const protocol = await call('coach-a', postProtocol, '/api/pilot/coach/intervention-protocols', {
      title: 'Fixture protocol (synthetic)', target_problem: 'fixture', hypothesis: 'fixture', intervention_description: 'fixture',
      intended_task_context: '', expected_outcome: 'fixture', contradicting_evidence: '', alternative_explanations: '', evaluation_plan: '',
      athlete_id: ATHLETE, intended_exposure: {},
    });
    expectStatus(protocol, 200);
    // The start body of app/coach/intervention-executions/page.tsx: the athlete, the protocol and the tap's own key.
    const started = await call('coach-a', postExecution, EXECUTIONS, {
      athlete_id: ATHLETE, protocol_id: (protocol.json.item as { protocol_id: string }).protocol_id, request_key: randomUUID(),
    });
    expectStatus(started, 200);
    const startedItem = started.json.item as { execution_id: string; row_version: string };
    executionId = startedItem.execution_id;
    // That page's close body, with the version of the record the form was showing.
    const closed = await call('coach-a', patchExecution, EXECUTIONS, {
      action: 'close', execution_id: executionId, expected_row_version: startedItem.row_version, outcome: 'completed',
      adherence: 'delivered_as_planned', trained_context: 'controlled',
      deviations: '', deviation_reason: '', stop_change_reason: '', notes: 'fixture', actual_exposure: {},
    }, { method: 'PATCH' });
    expectStatus(closed, 200);
    expect(closed.json.item).toMatchObject({ status: 'completed' });
    // The review form's body (app/coach/intervention-review/page.tsx): a first review replaces none.
    const reviewed = await call('coach-a', postReview, '/api/pilot/coach/intervention-review', {
      action: 'review_outcome', execution_id: executionId, expected_review_id: null, performance_result: 'improved', performance_notes: 'fixture',
      hypothesis_result: 'supported', learning_signal: 'prior_belief_strengthened', learning_notes: '',
    });
    expectStatus(reviewed, 200);
    const inputs = await readLessonLedgerInputs(ORG, executionId);
    expect(inputs?.review).toMatchObject({ executionId, hypothesisResult: 'supported', performanceResult: 'improved', reviewedByAccountId: COACH_A });
  });

  test('SIA-05 today: that execution has no behaviour, no trained setting and no start time, so the lesson engine gets no intervention', async () => {
    const inputs = await readLessonLedgerInputs(ORG, executionId);
    expect(inputs?.gaps).toEqual(['NO_BEHAVIOUR_KEY', 'NO_TRAINED_TASK_CONTEXT', 'NO_ACTUAL_START']);
    expect(inputs?.intervention).toBeNull();
    // The row the app wrote: both keys, the start time and the decision are empty. The setting kind the close form sent is kept.
    expect(await rows(
      `select p.behaviour_key, e.trained_task_context_key, e.actual_start, e.decision_id, e.trained_context
         from pilot.intervention_executions e
         join pilot.intervention_protocols p on p.organization_id = e.organization_id and p.protocol_id = e.protocol_id
        where e.organization_id = $1 and e.execution_id = $2`, [ORG, executionId],
    )).toEqual([{ behaviour_key: null, trained_task_context_key: null, actual_start: null, decision_id: null, trained_context: 'controlled' }]);
  });

  test('SIA-05 and SIA-19, fed past the app: with those three set in the table the execution reads as an intervention, and the engine blocks it for want of a decision', async () => {
    // No writer fills the two keys and no screen sends a start time (shadowChainWiring.test.ts pins both and holds the
    // expected failures), so all three are set here by SQL: the behaviour the coaches reported on, one of the reports' own
    // setting keys, and a start time.
    const [{ setting }] = await rows<{ setting: string }>(
      `select task_context_key as setting from pilot.behaviour_observations
        where organization_id = $1 and athlete_id = $2 and behaviour_key = $3 order by task_context_key limit 1`, [ORG, ATHLETE, behaviour.main]);
    await db.query(
      `update pilot.intervention_protocols set behaviour_key = $3
        where organization_id = $1 and protocol_id = (select protocol_id from pilot.intervention_executions where organization_id = $1 and execution_id = $2)`,
      [ORG, executionId, behaviour.main]);
    // The ledger's own check on the setting key admits the reports' key as it is stored.
    await db.query(
      `update pilot.intervention_executions set trained_task_context_key = $3, actual_start = $4 where organization_id = $1 and execution_id = $2`,
      [ORG, executionId, setting, middayAtGym(dayFromToday(-8))]);

    const inputs = await readLessonLedgerInputs(ORG, executionId);
    expect(inputs?.gaps).toEqual([]);
    expect(inputs?.intervention).toMatchObject({
      interventionId: executionId, organizationId: ORG, athleteId: ATHLETE, behaviourKey: behaviour.main, trainedTaskContextKey: setting,
      startedAt: middayAtGym(dayFromToday(-8)), adherence: 'delivered_as_planned',
      // The start body carries no decision, so none is stored.
      decisionId: null,
    });
    // SIA-19: the engine takes an intervention with no decision behind it as not authorized by a person.
    const lesson = evaluateValidatedAthleteLesson({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: behaviour.main, patternState: 'ESTABLISHED_IN_CONTEXT',
      intervention: inputs!.intervention, outcome: null, postObservations: [], asOf: new Date().toISOString(), policy: MADE_UP_POLICY,
    });
    expect(lesson.eligible).toBe(false);
    expect(lesson.blockers).toContain('INTERVENTION_NOT_HUMAN_AUTHORIZED');
  });

  test('SIA-22 today (no database): the lesson engine counts readings from a coach in no calibrated pair; given none of its single-case inputs it blocks', () => {
    const reading = (id: string, day: number, context: string): BehaviourObservation => ({
      observationId: id, organizationId: ORG, athleteId: ATHLETE, behaviourKey: 'bk_made_up', sessionId: `day:${dayFromToday(day)}`,
      taskContextKey: context, taskConstraint: 'controlled', fatigueContext: 'unknown', observedAt: middayAtGym(dayFromToday(day)), opportunityKey: `ep:${id}`,
      source: { type: 'coach_tag', quality: 'moderate', referenceId: id },
      // One coach, who has coded with nobody: the tier engine would count none of these readings (tiers.ts).
      observerAccountId: COACH_C, interpretation: 'human_observed', polarity: 'counterexample',
      attribution: { target: 'unresolved', certainty: 'uncertain' }, supersedesObservationId: null,
    });
    const lesson = evaluateValidatedAthleteLesson({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: 'bk_made_up', patternState: 'ESTABLISHED_IN_CONTEXT',
      intervention: {
        interventionId: 'made-up-intervention', organizationId: ORG, athleteId: ATHLETE, behaviourKey: 'bk_made_up', decisionId: 'made-up-decision',
        startedAt: middayAtGym(dayFromToday(-20)), endedAt: middayAtGym(dayFromToday(-19)), trainedTaskContextKey: 'context:session',
        description: 'made up', adherence: 'delivered_as_planned',
      },
      outcome: {
        outcomeId: 'made-up-outcome', interventionId: 'made-up-intervention', matchState: 'match', reviewedByAccountId: COACH_A,
        reviewedAt: middayAtGym(dayFromToday(-3)),
      },
      postObservations: [reading('r1', -10, 'context:open_floor'), reading('r2', -5, 'context:technical_sparring')],
      asOf: new Date().toISOString(), policy: MADE_UP_POLICY,
    });
    // Both uncalibrated readings count as transfer and as retention...
    expect(lesson.transfer).toMatchObject({ count: 2, distinctTaskContexts: 2 });
    expect(lesson.retention).toMatchObject({ count: 2, distinctSessions: 2 });
    // ...and the one blocker left is the single-case comparison. None of its four inputs was passed here; one of them,
    // which way is better, has no stored source for a behaviour (the audit, SIA-22).
    expect(lesson.blockers).toEqual(['SCD_POLICY_MISSING']);
  });

  // Made-up readings for the two cases below, which call the tier engine with the approved bars and no database.
  let made = 0;
  const madeUp = (observerAccountId: string, day: number, minute: number, polarity: Polarity, context: string, attempt: string, session: string): BehaviourObservation => {
    made += 1;
    return {
      observationId: `00000000-0000-4000-8000-${String(made).padStart(12, '0')}`, organizationId: ORG, athleteId: ATHLETE,
      behaviourKey: 'bk_made_up', sessionId: session, taskContextKey: context, taskConstraint: 'controlled', fatigueContext: 'unknown',
      observedAt: middayAtGym(dayFromToday(day), minute), opportunityKey: attempt,
      source: { type: 'coach_tag', quality: 'moderate', referenceId: `made-up-${made}` }, observerAccountId,
      interpretation: 'human_observed', polarity, attribution: { target: 'unresolved', certainty: 'uncertain' }, supersedesObservationId: null,
    };
  };
  const CONTEXTS = SETTINGS.map((setting) => `context:${setting}`);
  /** One chance read by both coaches. */
  const paired = (day: number, minute: number, polarity: Polarity, context: string): BehaviourObservation[] => {
    const attempt = `ep:${day}:${minute}`;
    return [COACH_A, COACH_B].map((coach) => madeUp(coach, day, minute, polarity, context, attempt, `day:${dayFromToday(day)}`));
  };
  /** Thirty paired chances over eight days, as the fixture has them, with the given chances "not shown". */
  const thirtyPaired = (notShown: readonly number[]) => Array.from({ length: 30 }, (_, index) => (
    paired(CLASS_DAYS[index % CLASS_DAYS.length] - 10, index, notShown.includes(index) ? 'counterexample' : 'occurrence', CONTEXTS[index % CONTEXTS.length])
  )).flat();
  const tiersOf = (readings: readonly BehaviourObservation[], asOfDay: number) => {
    const asOf = `${dayFromToday(asOfDay)}T23:59:59.999Z`;
    return evaluatePatternTiers({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: 'bk_made_up', observations: readings, calibrationReadings: readings,
      bar: APPROVED_PATTERN_FORMATION_V1, calibration: APPROVED_OBSERVER_CALIBRATION_V1,
      calibrationPhases: patternWindowPhase(APPROVED_PATTERN_FORMATION_V1, asOf), asOf,
    });
  };

  test('SIA-23 today (no database): under the approved bars, two agreed "not shown" chances lapse an established pattern', () => {
    // An established fault, then the athlete stops showing it, which is what a lesson that works looks like.
    // One early miss: 29 of 30 shown.
    const readings = thirtyPaired([0]);
    const standing = (asOfDay: number) => {
      const result = tiersOf(readings, asOfDay);
      return { tier: result.tier, trailingMisses: result.counts.trailingMisses, established: result.standings.established.shortfalls };
    };
    expect(standing(-11)).toEqual({ tier: 'established', trailingMisses: 0, established: [] });
    readings.push(...paired(-10, 0, 'counterexample', CONTEXTS[0]));
    expect(standing(-10)).toEqual({ tier: 'established', trailingMisses: 1, established: [] });
    readings.push(...paired(-9, 0, 'counterexample', CONTEXTS[1]));
    // 29 of 32 is still over the bar's nine in ten; the lapse rule alone takes `established` away. D23 counts only
    // `established`, from the current snapshot, so a snapshot saved from here on gives a lesson nothing to stand on.
    expect(standing(-9)).toEqual({ tier: 'pattern', trailingMisses: 2, established: ['lapsed'] });
  });

  test('SIA-27 today (no database, the approved bar): a calibrated pair stops counting once fewer than one in five of its sessions on the behaviour are read by both', () => {
    // The fixture's standing: eight sessions, every one read by both coaches. Then coach A goes on alone.
    const readings = thirtyPaired([0, 1]);
    const standing = () => {
      const result = tiersOf(readings, -1);
      const pair = result.pairCalibrations.find((entry) => entry.observers.includes(COACH_A) && entry.observers.includes(COACH_B))!;
      return { tier: result.tier, calibrated: pair.calibrated, kappa: pair.recent.kappa, ongoing: pair.ongoing?.reason, share: pair.ongoing?.shares[0] };
    };
    const alone = (index: number) => madeUp(COACH_A, -9, index % 60, 'occurrence', CONTEXTS[index % CONTEXTS.length], `solo:${index}`, `solo-session:${index}`);
    expect(standing()).toEqual({ tier: 'established', calibrated: true, kappa: 1, ongoing: 'met', share: 1 });
    // Thirty-two sessions coached alone: 8 of 40 read by both is exactly the bar's one in five.
    for (let index = 0; index < 32; index += 1) readings.push(alone(index));
    expect(standing()).toEqual({ tier: 'established', calibrated: true, kappa: 1, ongoing: 'met', share: 0.2 });
    // The thirty-third: 8 of 41. The pair's agreement is untouched (kappa 1) and it is no longer current, so nothing counts.
    readings.push(alone(32));
    expect(standing()).toMatchObject({ tier: null, calibrated: false, kappa: 1, ongoing: 'share_missed' });
  });

  // The approved v1 lesson bar as a ratification would hand it to the converter. Built here, not read from the table:
  // the app no longer stores a lesson bar (SIA-07, below).
  test('SIA-04 today: no lesson policy set is approved, so the approved lesson bar converts to nothing', () => {
    expect(APPROVED_LESSON_POLICY_SETS).toHaveLength(0);
    // Handed to the converter, the approved bar is refused: the engine's fields are missing.
    expect(convertLessonBar({
      policyVersion: '1', ratifiedByAccountId: OFFICE, ratifiedAt: new Date().toISOString(), bar: APPROVED_ATHLETE_LESSON_V1,
    })).toMatchObject({ state: 'refused', missingFields: expect.arrayContaining(['minimumTransferContexts', 'minimumNonoverlap']) });
  });

  test.failing('SIA-04: at least one lesson policy set is approved', () => {
    expect(APPROVED_LESSON_POLICY_SETS.length).toBeGreaterThan(0);
  });

  // SIA-07, closed on main by #3009. D5: "the lesson bar waits for D2 and the converter". App Overwatch ruled on PR #3002
  // (comment 8036829339, 2026-12-24) that the app refuses it, and #3009 made the save answer 409 with code
  // LESSON_BAR_HELD before any write. The bars page no longer offers the bar, so this request is a probe of that refusal.
  test('the route refuses to put the lesson bar in force until D2 and the converter exist (D5), and stores nothing', async () => {
    const refused = await ratify('athlete_lesson', APPROVED_ATHLETE_LESSON_V1, APPROVED_CITATIONS_V1.athlete_lesson);
    expectStatus(refused, 409);
    expect(refused.json.code).toBe('LESSON_BAR_HELD');
    expect((await listActiveLearningPolicies(ORG)).filter((policy) => policy.policy_kind === 'athlete_lesson')).toEqual([]);
  });
});

describe('track B: check-ins and session load to a confirmed gap', () => {
  test('the athlete checks in through the route on twelve days: eleven earlier ones (the clock set to each) and today', async () => {
    for (const { day, energy } of [...EARLIER_ENERGY, ...THIS_WEEK_ENERGY]) {
      const earlier = await at(middayAtGym(dayFromToday(day)), () => checkInThroughRoute(energy));
      expect(earlier).toMatchObject({ status: 200, json: { already_checked_in: false, item: { checked_in_on: dayFromToday(day), energy } } });
    }
    const today = await checkInThroughRoute(TODAY_ENERGY);
    expect(today).toMatchObject({ status: 200, json: { already_checked_in: false, item: { checked_in_on: TODAY, energy: TODAY_ENERGY } } });
  });

  test('the athlete\'s sessions are saved as the app saves them: opened at check-in, rated with minutes at check-out', async () => {
    for (const [index, session] of SESSIONS.entries()) {
      const stamp = middayAtGym(dayFromToday(session.day));
      const row = { session_id: `sess-sia-${index}`, athlete_id: ATHLETE, date: dayFromToday(session.day), created_at: stamp, updated_at: stamp };
      // Check-in (components/AthleteWorkspace.tsx): no rating yet.
      expectStatus(await call('athlete', postSession, '/api/pilot/sessions', { ...row, rpe: null, rpe_method: 'UNKNOWN', notes: 'fixture', completed_flag: false }), 200);
      // Check-out: the athlete's own rating and minutes, and no note.
      expectStatus(await call('athlete', postSessionUpdate, '/api/pilot/sessions/update', {
        ...row, rpe: session.rpe, rpe_method: SELF_REPORT, duration_minutes: session.minutes, session_type: null, enjoyment: null, completed_flag: true,
      }), 200);
    }
    expect(await rows(
      `select count(*)::int as n, count(*) filter (where completed_flag and rpe is not null and duration_minutes is not null)::int as rated
         from pilot.sessions where organization_id = $1 and athlete_id = $2`, [ORG, ATHLETE],
    )).toEqual([{ n: SESSIONS.length, rated: SESSIONS.length }]);
  });

  test('the coach\'s board shows one suggestion for the athlete: load up, wellness down, raised on energy', async () => {
    const cards = (await board()).filter((card) => card.athlete_id === ATHLETE);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      rule: 'load_up_wellness_down',
      gap_type: 'recovery',
      blocked: [],
      // Energy: 2.86 over the four weeks before (seven answers, day -7 the last of them), 1.4 over the last seven days
      // (five answers, day -6 the first of them, today's included).
      evidence: {
        acute_load: 600, usual_weekly_load: 150, ratio: 4, prior_weeks_with_load: 4,
        energy_prior_avg: 2.86, energy_recent_avg: 1.4, energy_prior_count: 7, energy_recent_count: 5,
      },
    });
    expect(Object.keys(cards[0].evidence).sort()).toEqual([
      'acute_load', 'energy_prior_avg', 'energy_prior_count', 'energy_recent_avg', 'energy_recent_count', 'prior_weeks_with_load', 'ratio', 'usual_weekly_load',
    ]);
  });

  test('the coach confirms it through the gaps route: one gap, stored with the rule and its evidence', async () => {
    const [card] = (await board()).filter((item) => item.athlete_id === ATHLETE);
    // The body the board sends on Confirm (app/coach/progression-intelligence/page.tsx).
    const sent = {
      athlete_id: ATHLETE, gap_type: card.gap_type, gap_description: card.suggested_description, severity: 'medium',
      detected_from: `deterministic_rule:${card.rule}`, detection_data: card.evidence,
    };
    const filed = await call('coach-a', postGap, '/api/pilot/progression/gaps', sent);
    expectStatus(filed, 201);
    confirmedGapId = filed.json.gap_id as string;
    // The open recovery gap now silences the rule, and a second confirm of the same card is refused.
    expect((await board()).filter((item) => item.athlete_id === ATHLETE)).toEqual([]);
    expect((await call('coach-a', postGap, '/api/pilot/progression/gaps', sent)).status).toBe(409);
    expect(await storedGap()).toMatchObject({
      detected_from: 'deterministic_rule:load_up_wellness_down',
      detection_data: expect.objectContaining({ energy_recent_avg: 1.4, energy_prior_avg: 2.86 }),
    });
  });

  test('the adult athlete reads the gap in family words: the load sentence, no check-in item or value', async () => {
    const answer = await call('athlete', getGaps, `/api/pilot/progression/gaps?athlete_id=${ATHLETE}`);
    expectStatus(answer, 200);
    const [gap] = answer.json.items as Record<string, unknown>[];
    expect(gap.gap_description).toBe('Your training this week was about 4.0 times your usual week. Your coach is keeping an eye on it.');
    expect(gap).not.toHaveProperty('detected_from');
    expect(gap).not.toHaveProperty('detection_data');
  });
});

describe('track B, the gap outcome: the adapter and the v2 bar work when fed; main stamps the evaluation day, and has no writer of the start day and no caller', () => {
  test('the stored gap is one the outcome adapter recognizes (rule 7, raised on energy); as main stores it, the adapter stops at the start day', async () => {
    const gap = await storedGap();
    const fed = (evaluationDay: string | null) => assessGapOutcome({
      gapId: gap.gap_id, detectedFrom: gap.detected_from, detectionData: gap.detection_data, evaluationDay, deliveredDay: null, readings: [],
    });
    // Past NOT_A_RULE_GAP and TARGET_MEASURE_NOT_IN_TRIGGER: the rule name and the evidence key agree between the two stages.
    // The gap as main stores it: the evaluation day stamped (SIA-08, closed), no start day (nothing writes one, SIA-09).
    expect(fed(gap.detection_data?.evaluated_on as string)).toMatchObject({ measure: 'energy', better: 'increase', outcome: 'unassessed', reasons: ['NOT_DELIVERED'] });
    // A gap with no stamp stops one step earlier. That is a gap confirmed before #2992: nothing is back-filled (U5 design 7.2).
    expect(fed(null)).toMatchObject({ measure: 'energy', better: 'increase', outcome: 'unassessed', reasons: ['EVALUATION_DAY_UNKNOWN'] });
  });

  test('the server stamped the evaluation day on the confirmed suggestion: the gym\'s day at confirm (U5 design 7.2)', async () => {
    // SIA-08, closed on main by #2992. The body the board sent carried no such key (the card's evidence keys are pinned
    // above); the route writes it. What this case tells apart depends on the hour: the gym's day, the UTC date and the
    // date of a database kept on UTC are one date except from 00:00 UTC to the gym's midnight. The SIA-13 block confirms
    // a second card with the database a day ahead, which rules out the connection's date at any hour. That the stamp is
    // the gym's day and not the UTC date was read as well: the route stamps the gym day of the instant its re-check
    // read at (app/api/pilot/progression/gaps/route.ts).
    const gap = await storedGap();
    expect(gap.detection_data?.evaluated_on).toBe(TODAY);
  });

  test('the gaps table has a column for the coach-recorded start day (U5 design 7.3)', async () => {
    // SIA-09: the storage is on main since #2994. The finding stays open for the rest. The route that would write the
    // column is not in the tree (pinned in shadowChainWiring.test.ts); a search by hand found no other code that writes
    // it and no screen with the control (the report's SIA-09).
    expect(await rows(
      `select column_name from information_schema.columns where table_schema = 'pilot' and table_name = 'progression_gaps' and column_name = 'delivered_on'`,
    )).toEqual([{ column_name: 'delivered_on' }]);
  });

  // From here the test supplies what main still cannot: the start day (its column is on main since #2994 and nothing
  // writes it, SIA-09) and a caller that reads the gap, the check-ins and the bar in force and passes them on (SIA-11).
  // The evaluation day is the one the server stamped at confirm (since #2992, which closed SIA-08). The bar itself is
  // the app's: ratified through the route and read back by its own reader (both since #3003, which closed SIA-10 and
  // SIA-12). The suggestion was confirmed today; the work "starts" today.
  const barInForce = async () => gapOutcomeVerdictInForce(await listActiveLearningPolicies(ORG));
  const gapBarsOnFile = () => count(`select count(*)::int as n from pilot.learning_policies where organization_id = $1 and policy_kind = 'gap_outcome_verdict'`, [ORG]);
  const judge = async (ratified: RatifiedGapOutcomeVerdictBar | null) => {
    const gap = await storedGap();
    return assessGapOutcome({
      gapId: gap.gap_id, detectedFrom: gap.detected_from, detectionData: gap.detection_data,
      evaluationDay: gap.detection_data?.evaluated_on as string, deliveredDay: TODAY, readings: await energyReadings(),
    }, ratified);
  };

  test('fed both days with no gap bar in force, the check-in rows give the two phases and the adapter abstains', async () => {
    // Five later check-ins through the route, the clock set to each of the next five days.
    for (const { day, energy } of LATER_ENERGY) {
      expect(await at(middayAtGym(dayFromToday(day)), () => checkInThroughRoute(energy))).toMatchObject({ status: 200, json: { item: { checked_in_on: dayFromToday(day), energy } } });
    }
    expect(await barInForce()).toBeNull();
    expect(await judge(await barInForce())).toMatchObject({
      outcome: 'unassessed',
      // Today's answer falls on the start day, so it is in neither phase.
      reasons: ['NO_RATIFIED_V2_BAR', 'STRADDLING_POINT_EXCLUDED'],
      rulingC: 'abstains',
      thresholds: null,
      // The five latest before the start day with the firing week left out: day -7 is in, day -6 (a 1) is not.
      baseline: [2, 3, 3, 3, 3],
      after: [5, 5, 4, 5, 5],
    });
  });

  test('the organization admin puts the approved v2 gap-outcome bar in force through the route (D5); a looser bar and a coach are refused', async () => {
    // SIA-10, closed on main by #3003. The route's own parser reads the body (see `call`). The looser bar and the
    // coach's request are probes of the route's refusals, sent by no screen.
    const looser = { ...APPROVED_GAP_OUTCOME_VERDICT_V2, mannWhitneyNap: { ...APPROVED_GAP_OUTCOME_VERDICT_V2.mannWhitneyNap, minimumNonoverlap: 0.9 } };
    expectStatus(await ratify('gap_outcome_verdict', looser, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS), 400);
    expectStatus(await ratify('gap_outcome_verdict', APPROVED_GAP_OUTCOME_VERDICT_V2, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS, 'coach-a'), 403);
    expect(await gapBarsOnFile()).toBe(0);
    expectStatus(await ratify('gap_outcome_verdict', APPROVED_GAP_OUTCOME_VERDICT_V2, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS), 201);
    expect(await gapBarsOnFile()).toBe(1);
  });

  test('the bar ratified through the route reaches the judge through the app\'s own reader, and ruling C runs on the check-in rows', async () => {
    const converts = (ratified: unknown) => convertGapOutcomeVerdictBar(ratified as RatifiedGapOutcomeVerdictBar, APPROVED_GAP_OUTCOME_VERDICT_V2.scope);
    // SIA-12, closed on main by #3003. The row as the table returns it is not the judge's shape (it holds a Date, and
    // its columns are not the judge's fields) ...
    const stored = (await listActiveLearningPolicies(ORG)).find((policy) => policy.policy_kind === 'gap_outcome_verdict')!;
    expect(stored.ratified_at).toBeInstanceOf(Date);
    expect(converts(stored)).toEqual({ state: 'refused', reasons: ['RATIFICATION_NOT_PLAIN_DATA'] });
    // ... and the app's reader makes the mapping: the bar's own version word, the signer, the time as text.
    const inForce = (await barInForce())!;
    expect(inForce).toMatchObject({
      policyVersion: 'gap-outcome-verdict-v2-2026-12-23', ratifiedByAccountId: OFFICE, ratifiedByRole: 'organization_admin',
      ratifiedAt: new Date(stored.ratified_at).toISOString(),
    });
    expect(converts(inForce)).toMatchObject({ state: 'converted' });
    // The judge takes exactly the bar's five before and five after: four before is refused, not judged on less.
    expect(judgeGapOutcome(inForce, APPROVED_GAP_OUTCOME_VERDICT_V2.scope, [2, 3, 3, 3], [5, 5, 4, 5, 5])).toMatchObject({ state: 'refused', reasons: ['SERIES_OUT_OF_SCOPE'] });
    expect(await judge(inForce)).toMatchObject({
      outcome: 'improvement_supported',
      reasons: ['STRADDLING_POINT_EXCLUDED'],
      rulingC: { verdict: 'effect_supported', singleCase: { verdict: 'effect_supported' }, dualCriterion: { verdict: 'effect' } },
      thresholds: { policyVersion: 'gap-outcome-verdict-v2-2026-12-23', minimumNonoverlap: 0.96, maximumBaselineTrend: 0.9, significanceLevel: 0.05 },
    });
  });
});

describe('track B, one day (SIA-13, closed on main by #2992): rule 3 calls work overdue by the gym\'s day, whatever date the database connection is on', () => {
  /** The gym's hours from UTC right now: -5 in winter, -4 in summer. */
  const gymOffsetHours = (now = new Date()): number => {
    const part = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: GYM_TIME_ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(now).map(({ type, value }) => [type, Number(value)]));
    return Math.round((Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second) - now.getTime()) / 3_600_000);
  };
  // A zone a whole day ahead of the gym, so the database's date is the gym's tomorrow whenever this runs. On a server
  // kept on UTC the same thing happens for the last hours of every gym evening. (POSIX form: "AHEAD-19" is a zone called
  // AHEAD, 19 hours ahead of UTC. It is not called UTC: that would make the word mean this zone inside these sessions.)
  const aDayAheadOfTheGym = () => `AHEAD${-(gymOffsetHours() + 24)}`;
  /** Runs `work` with the app's own database connections in the given time zone, set through its connection string. */
  async function withDatabaseZone<T>(zone: string, work: () => Promise<T>): Promise<T> {
    const plain = process.env.AZURE_POSTGRES_CONNECTION_STRING!;
    await closePool();
    process.env.AZURE_POSTGRES_CONNECTION_STRING = `${plain}?options=${encodeURIComponent(`-c TimeZone=${zone}`)}`;
    try {
      return await work();
    } finally {
      await closePool();
      process.env.AZURE_POSTGRES_CONNECTION_STRING = plain;
    }
  }
  const overdueCards = async () => (await board()).filter((card) => card.athlete_id === ATHLETE && card.rule === 'assignments_stalled');
  /** The date the app's own SQL sees in that zone (asked through the app's pool). */
  const databaseDayIn = (zone: string) => withDatabaseZone(zone, () => queryOne<{ day: string }>(`select now()::date::text as day`));

  const YESTERDAY = dayFromToday(-1);
  /** The one card rule 3 raises for the athlete: how many assignments it calls overdue, the oldest due yesterday. */
  const counted = (count: number) => [{ rule: 'assignments_stalled', evidence: { stalled_count: count, oldest_due_date: YESTERDAY } }];

  test('two drill assignments are on file, one due on the gym\'s yesterday and one due on its today (the rows are written by SQL)', async () => {
    // A gap for the assignments to hang on, filed through the route. This step is a fixture, not a screen's request.
    const filed = await call('coach-a', postGap, '/api/pilot/progression/gaps', {
      athlete_id: ATHLETE, gap_type: 'technique', gap_description: 'Fixture gap filed by hand (synthetic)',
    });
    expectStatus(filed, 201);
    // The app's assign route needs a library drill with its cues, which this fixture has none of; rule 3 reads only
    // these rows. One is overdue by the gym's day and one is not, so each answer below is a count, never an empty board.
    for (const [id, due] of [['assignment-sia-13-yesterday', YESTERDAY], ['assignment-sia-13-today', TODAY]]) {
      await db.query(
        `insert into pilot.drill_assignments (assignment_id, organization_id, gap_id, athlete_id, assigned_by_account_id, drill_name, drill_description, due_date)
         values ($1, $2, $3, $4, $5, 'Fixture drill (synthetic)', 'fixture', $6::date)`,
        [id, ORG, filed.json.gap_id, ATHLETE, COACH_A, due]);
    }
    expect((await databaseDayIn(GYM_TIME_ZONE))?.day).toBe(TODAY);
    expect((await databaseDayIn(aDayAheadOfTheGym()))?.day).toBe(dayFromToday(1));
  });

  test('with the database on the gym\'s own day, rule 3 counts the work due yesterday and not the work due today', async () => {
    expect(await withDatabaseZone(GYM_TIME_ZONE, overdueCards)).toMatchObject(counted(1));
  });

  // SIA-13, closed on main by #2992. What this case shows is that rule 3 does not follow the database connection's date.
  // It tells the gym's day from the UTC date only from 00:00 UTC to the gym's midnight, when the two differ: a rule on
  // the UTC date then counts two, here and in the case above, and at any other hour passes both. So the change was read
  // as well: the board takes one instant from the database's clock, and rule 3 compares due dates with that instant's
  // gym day (suggestionBoard.ts, and getStalledAssignments in progressionSuggestions.ts).
  test('with the database\'s date a day ahead of the gym\'s, rule 3 still counts only the work due yesterday', async () => {
    // The same answer as on the gym's own day. A change that merely stops reporting these rows fails the case above.
    expect(await withDatabaseZone(aDayAheadOfTheGym(), overdueCards)).toMatchObject(counted(1));
  });

  test('confirmed with the database\'s date a day ahead, the rule 3 card is filed and stamped with the gym\'s day', async () => {
    // The confirm route re-checks the card as of one instant and stamps that instant's gym day (#2992). A re-check on
    // the database's date would count two and refuse this card; a stamp from the database's date would be tomorrow's.
    const filed = await withDatabaseZone(aDayAheadOfTheGym(), async () => {
      const [card] = await overdueCards();
      return call('coach-a', postGap, '/api/pilot/progression/gaps', {
        athlete_id: ATHLETE, gap_type: card.gap_type, gap_description: card.suggested_description, severity: 'medium',
        detected_from: `deterministic_rule:${card.rule}`, detection_data: card.evidence,
      });
    });
    expectStatus(filed, 201);
    const stored = (await getAthleteGapDetectionSources(ORG, ATHLETE)).find((gap) => gap.gap_id === filed.json.gap_id)!;
    expect(stored.detection_data?.evaluated_on).toBe(TODAY);
  });
});

describe('the calendar', () => {
  test('the gym\'s day did not change while this file ran (if it did, failures above are the calendar\'s: run it again)', () => {
    expect(gymDayIso(new Date())).toBe(TODAY);
  });
});
