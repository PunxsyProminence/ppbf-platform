/**
 * SHADOW integration audit, 2026-12-24 (docs/current/SHADOW_INTEGRATION_AUDIT_2026-12-24.md), against real PostgreSQL.
 *
 * It drives the chain as it stands on main for ONE gym and ONE adult athlete, on made-up data, through the real routes and
 * writers, with every switch turned on here and nowhere else:
 *
 *   coach reports -> the two bars -> pattern tiers with coach calibration -> a ladder snapshot -> the ladder read (track A)
 *   check-ins and session load -> a suggested gap -> a confirmed gap -> the gap outcome under the v2 bar (track B)
 *
 * A link that works has an ordinary assertion. A break the audit proved has two cases named with its id (SIA-nn):
 *   "SIA-nn today"  pins what main does now, so the reason the next case fails has been watched;
 *   test.failing    states the behaviour the named design asks for. Jest reports it green while it fails. When the break
 *                   is fixed it goes red ("Failing test passed even though it was supposed to fail").
 * (Jest's name for an expected failure is test.failing; test.fails is Vitest's.)
 *
 * WHEN A PAIR GOES RED, THE BREAK WAS FIXED. Delete its "today" case and remove `.failing` from the other: what is left
 * is the ordinary assertion for the link that now works. Seen on 2026-12-24 with each open fix merged into main in a
 * throwaway worktree: #2992 turns the SIA-08 pair red, #2994 the SIA-09 pair. Missing callers are in
 * shadowChainWiring.test.ts, which runs with `npm test`.
 *
 * Where a stage has no source for one of its inputs on main, the test supplies that input itself and says so at the call.
 * That shows the stages after it work when fed. It is not a claim that the chain reaches them.
 *
 * Only the sign-in is stubbed, and a request's body is parsed in this file's own realm (see `call`). Disposable,
 * local-only embedded Postgres. It NEVER connects to production or staging. Every name, id and number below is invented
 * for this file.
 */

import { type ChildProcessByStdio, spawn } from 'node:child_process';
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

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  // requireMicrosoftAuthenticatedPrincipal calls requirePrincipal inside its own module, where this mock cannot reach, so
  // the sign-in stub covers both. The role check and the table's own ratifier check still run.
  return { ...actual, requirePrincipal: jest.fn(), requireMicrosoftAuthenticatedPrincipal: jest.fn() };
});

import { NextRequest } from 'next/server';

import { gymDayIso } from '../../lib/gymTime';
import { POST as postLearningPolicy } from '../../../app/api/pilot/admin/learning-policies/route';
import { POST as postCheckIn } from '../../../app/api/pilot/athlete/check-in/route';
import { POST as postBehaviourKey } from '../../../app/api/pilot/coach/behaviour-keys/route';
import { POST as postBehaviourObservation } from '../../../app/api/pilot/coach/behaviour-observations/route';
import { GET as getBehaviourPatterns } from '../../../app/api/pilot/coach/behaviour-patterns/route';
import { POST as postKnowledgeLadder } from '../../../app/api/pilot/coach/knowledge-ladder/route';
import { GET as getGaps, POST as postGap } from '../../../app/api/pilot/progression/gaps/route';
import { GET as getSuggestions } from '../../../app/api/pilot/progression/suggestions/route';
import { POST as postKnowledgeProjection } from '../../../app/api/pilot/shadow/knowledge-projection/route';
import { checkIn } from './athleteCheckIns';
import type { PilotPrincipal } from './auth';
import { closePool } from './db';
import { upsertSession } from './entities';
import { assessGapOutcome } from './gapOutcome';
import {
  APPROVED_GAP_OUTCOME_VERDICT_V2,
  APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
} from './gapOutcomeVerdictApprovedV2';
import type { RatifiedGapOutcomeVerdictBar } from './gapOutcomeVerdictPolicy';
import { requireMicrosoftAuthenticatedPrincipal, requirePrincipal } from './http';
import { reviewOutcome } from './interventionEvidence';
import { closeExecution, startExecution } from './interventionExecutions';
import { createProtocol } from './interventionProtocols';
import { KNOWLEDGE_LADDER_READER_SWITCH, type KnowledgeLadderRead } from './knowledgeLadderReader';
import { KNOWLEDGE_LADDER_WRITER_ENV, lastClosedReviewPoint } from './knowledgeLadderWriter';
import { listActiveLearningPolicies } from './learningPolicies';
import {
  APPROVED_ATHLETE_LESSON_V1,
  APPROVED_CITATIONS_V1,
  APPROVED_OBSERVER_CALIBRATION_V1,
  APPROVED_PATTERN_FORMATION_V1,
} from './learningPolicyApprovedV1';
import { readLessonLedgerInputs } from './lessonLedgerInputs';
import { APPROVED_LESSON_POLICY_SETS, convertLessonBar, establishedInContextFor } from './lessonPolicyConverter';
import { getAthleteGapDetectionSources } from './progression';

jest.setTimeout(300_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-shadow-chain-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_shadow_chain';

// One gym, one adult athlete, two coaches and the gym's organization admin. All invented.
const ORG = 'org-sia-fixture';
const COACH_A = 'acct-sia-coach-a';
const COACH_B = 'acct-sia-coach-b';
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
  const at = new Date(`${TODAY}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + offset);
  return at.toISOString().slice(0, 10);
}
/** 17:00 UTC is midday at the gym on that same calendar day, in both winter and summer time. */
const middayAtGym = (day: string) => `${day}T17:00:00.000Z`;

// ── who is signed in (the only stub) ────────────────────────────────────────
type Who = 'coach-a' | 'coach-b' | 'office' | 'athlete';
const PRINCIPALS: Record<Who, PilotPrincipal> = {
  'coach-a': { accountId: COACH_A, role: 'coach', organizationId: ORG, athleteId: null, sessionToken: 't', authProvider: 'microsoft', signInMethod: 'microsoft' },
  'coach-b': { accountId: COACH_B, role: 'coach', organizationId: ORG, athleteId: null, sessionToken: 't', authProvider: 'microsoft', signInMethod: 'microsoft' },
  office: { accountId: OFFICE, role: 'organization_admin', organizationId: ORG, athleteId: null, sessionToken: 't', authProvider: 'microsoft', signInMethod: 'microsoft' },
  athlete: { accountId: ATHLETE_ACCOUNT, role: 'athlete', organizationId: ORG, athleteId: ATHLETE, sessionToken: 't', authProvider: 'ppbf_local', signInMethod: 'pin' },
};
function signIn(who: Who): void {
  (requirePrincipal as jest.Mock).mockResolvedValue(PRINCIPALS[who]);
  (requireMicrosoftAuthenticatedPrincipal as jest.Mock).mockResolvedValue(PRINCIPALS[who]);
}

type Handler = (request: NextRequest) => Promise<Response>;
async function call(who: Who, handler: Handler, url: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  signIn(who);
  const request = new NextRequest(`http://localhost${url}`, body === undefined
    ? { method: 'GET' }
    : { method: 'POST', body: JSON.stringify(body) });
  if (body !== undefined) {
    // Under Jest, request.json() hands back objects made outside this file's realm, so their prototype is not this
    // realm's Object.prototype (measured 2026-12-24). learningPolicies.ts assertApprovedBar compares with
    // isDeepStrictEqual, prototypes included, and so refuses the approved bar itself when it arrives that way. One Node
    // process has one realm, so the same JSON parsed here stands in for a server. Inferred, not seen: nothing in this
    // repository sends a parsed body through that check on a running server (SIA-16).
    request.json = async () => JSON.parse(JSON.stringify(body));
  }
  const response = await handler(request);
  return { status: response.status, json: (await response.json().catch(() => ({}))) as Record<string, unknown> };
}

/** The answer's status, or a failure that shows what the route said. */
function expectStatus(answer: { status: number; json: Record<string, unknown> }, status: number): void {
  if (answer.status !== status) throw new Error(`expected ${status}, got ${answer.status}: ${JSON.stringify(answer.json)}`);
}

const rows = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const count = async (sql: string, params: unknown[] = []) => (await rows<{ n: number }>(sql, params))[0].n;

// ── track A fixture: thirty attempts, each read by both coaches ─────────────
// Eight gym days over 32 days, three settings, 28 shown and 2 not shown (the two misses early, so the latest are shown).
// Thirty paired judgments that agree, with both answers present, is what the approved calibration bar asks of a coach pair
// (learningPolicyApprovedV1.ts: 30 judgments, 80% agreement, kappa 0.6), and every session is read by both coaches.
const REPORT_DAYS = [-34, -30, -25, -20, -15, -10, -6, -2];
const SETTINGS = ['session', 'open_floor', 'technical_sparring'] as const;
const ATTEMPTS = Array.from({ length: 30 }, (_, index) => ({
  day: dayFromToday(REPORT_DAYS[index % REPORT_DAYS.length]),
  setting: SETTINGS[index % SETTINGS.length],
  // Attempts 0 and 1 fall on the two oldest days.
  polarity: index < 2 ? 'counterexample' : 'occurrence',
}));
const REVIEW_DAY = dayFromToday(-1);
let behaviourKey: string;

async function fileReports(): Promise<void> {
  for (const attempt of ATTEMPTS) {
    const report = {
      athleteId: ATHLETE,
      behaviourKey,
      sessionDate: attempt.day,
      attemptContext: attempt.setting,
      taskConstraint: 'controlled',
      polarity: attempt.polarity,
      attributionTarget: 'athlete',
      attributionCertainty: 'probable',
      observedAt: middayAtGym(attempt.day),
    };
    const first = await call('coach-a', postBehaviourObservation, '/api/pilot/coach/behaviour-observations', report);
    expectStatus(first, 201);
    const firstId = (first.json.observation as { observation_id: string }).observation_id;
    // The second coach reports the same moment, so the two reports are one attempt (a paired judgment).
    const second = await call('coach-b', postBehaviourObservation, '/api/pilot/coach/behaviour-observations', {
      ...report, observedAt: undefined, sameMomentAs: firstId,
    });
    expectStatus(second, 201);
  }
}

const ratify = (kind: string, parameters: unknown, citations: unknown) =>
  call('office', postLearningPolicy, '/api/pilot/admin/learning-policies', { kind, parameters, citations });

interface PatternAnswer {
  notEvaluated: string | null;
  bars: { pattern: { version: number } | null; calibration: { version: number } | null } | null;
  behaviours: {
    behaviourKey: string; tier: string | null; calibrationBarInForce: boolean; singleObserver: boolean;
    counts: { sessions: number; codedChances: number; occurrences: number; contexts: number; spanDays: number; coaches: number; trailingMisses: number };
    unverifiedCounts: { codedChances: number };
  }[];
}
async function patterns(): Promise<PatternAnswer> {
  const answer = await call('coach-a', getBehaviourPatterns, `/api/pilot/coach/behaviour-patterns?athleteId=${ATHLETE}&reviewDate=${REVIEW_DAY}`);
  expectStatus(answer, 200);
  return answer.json as unknown as PatternAnswer;
}

const saveLadder = () => call('coach-a', postKnowledgeLadder, '/api/pilot/coach/knowledge-ladder', { athleteId: ATHLETE, behaviourKey });
const readProjection = () => call('coach-a', postKnowledgeProjection, '/api/pilot/shadow/knowledge-projection', { limit: 10 });
const snapshots = () => count('select count(*)::int as n from pilot.knowledge_ladder_snapshots where organization_id = $1', [ORG]);

// ── track B fixture: session load and check-ins ─────────────────────────────
// One rated session in each of the four weeks before this one (150 each), two this week (600): 4.0 times the usual week.
const SESSIONS = [
  { day: -30, rpe: 5, minutes: 30 }, { day: -23, rpe: 5, minutes: 30 }, { day: -16, rpe: 5, minutes: 30 }, { day: -9, rpe: 5, minutes: 30 },
  { day: -4, rpe: 6, minutes: 50 }, { day: -2, rpe: 6, minutes: 50 },
];
// Energy 1-5. Six answers in the four weeks before this one, three low ones this week; today's goes through the route.
const EARLIER_ENERGY = [{ day: -30, energy: 3 }, { day: -26, energy: 3 }, { day: -22, energy: 2 }, { day: -18, energy: 3 }, { day: -14, energy: 3 }, { day: -10, energy: 3 }];
const THIS_WEEK_ENERGY = [{ day: -5, energy: 1 }, { day: -3, energy: 2 }, { day: -1, energy: 1 }];
const TODAY_ENERGY = 2;
// What the readings would be after the work began. No reader of these exists on main (SIA-11); see the gap-outcome tests.
const LATER_ENERGY = [{ day: 1, energy: 5 }, { day: 2, energy: 5 }, { day: 3, energy: 4 }, { day: 4, energy: 5 }, { day: 5, energy: 5 }];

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
  for (const [accountId, role] of [[COACH_A, 'coach'], [COACH_B, 'coach'], [OFFICE, 'organization_admin'], [ATHLETE_ACCOUNT, 'athlete']]) {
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
  // The two ladder switches, as the process started: each test that needs one on sets it and this file puts both back.
  savedSwitches = {
    [KNOWLEDGE_LADDER_WRITER_ENV]: process.env[KNOWLEDGE_LADDER_WRITER_ENV],
    [KNOWLEDGE_LADDER_READER_SWITCH]: process.env[KNOWLEDGE_LADDER_READER_SWITCH],
  };
  delete process.env[KNOWLEDGE_LADDER_WRITER_ENV];
  delete process.env[KNOWLEDGE_LADDER_READER_SWITCH];
}, 600_000);

afterAll(async () => {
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

describe('track A: coach reports to a ladder snapshot', () => {
  test('a coach adds a behaviour name through the route (the route works; no screen calls it, SIA-01)', async () => {
    const added = await call('coach-a', postBehaviourKey, '/api/pilot/coach/behaviour-keys', { label: 'Fixture behaviour (synthetic)', skillId: 'SK-JAB-01' });
    expectStatus(added, 201);
    behaviourKey = (added.json.key as { behaviour_key: string }).behaviour_key;
    expect(behaviourKey).toMatch(/^bk_[0-9a-f]{16}$/);
  });

  test('two coaches file thirty paired reports through the report route', async () => {
    await fileReports();
    expect(await count('select count(*)::int as n from pilot.behaviour_observations where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE])).toBe(60);
    expect(await count('select count(distinct episode_id)::int as n from pilot.behaviour_observations where organization_id = $1', [ORG])).toBe(30);
    // The second report joined the first one's moment: same time, same session, same setting.
    expect(await count(
      `select count(*)::int as n from (select episode_id from pilot.behaviour_observations where organization_id = $1
         group by episode_id having count(distinct observer_account_id) = 2 and count(distinct observed_at) = 1
            and count(distinct session_key) = 1 and count(distinct task_context_key) = 1) paired`, [ORG])).toBe(30);
  });

  test('with no bar ratified nothing is evaluated, and the ladder writer writes nothing', async () => {
    expect(await patterns()).toMatchObject({ notEvaluated: 'no_pattern_bar_in_force', behaviours: [] });
    process.env[KNOWLEDGE_LADDER_WRITER_ENV] = 'true';
    try {
      const saved = await saveLadder();
      expect(saved).toMatchObject({ status: 200, json: { notEvaluated: 'no_pattern_bar_in_force', writes: [] } });
    } finally {
      delete process.env[KNOWLEDGE_LADDER_WRITER_ENV];
    }
    expect(await snapshots()).toBe(0);
  });

  test('the organization admin puts the approved pattern bar in force through the route (D5)', async () => {
    const saved = await ratify('pattern_formation', APPROVED_PATTERN_FORMATION_V1, APPROVED_CITATIONS_V1.pattern_formation);
    expectStatus(saved, 201);
    // A coach is refused, and so are numbers that are not the approved ones.
    const asCoach = await call('coach-a', postLearningPolicy, '/api/pilot/admin/learning-policies', {
      kind: 'observer_calibration', parameters: APPROVED_OBSERVER_CALIBRATION_V1, citations: APPROVED_CITATIONS_V1.observer_calibration,
    });
    expectStatus(asCoach, 403);
    const loosened = await ratify('observer_calibration', { ...APPROVED_OBSERVER_CALIBRATION_V1, minimumPairedJudgments: 2 }, APPROVED_CITATIONS_V1.observer_calibration);
    expectStatus(loosened, 400);
    expect((await listActiveLearningPolicies(ORG)).map((policy) => policy.policy_kind)).toEqual(['pattern_formation']);
  });

  test('pattern bar only: the engine runs, no coach pair is calibrated, and every reading is unverified', async () => {
    const answer = await patterns();
    expect(answer).toMatchObject({ notEvaluated: null, bars: { pattern: { version: 1 }, calibration: null } });
    expect(answer.behaviours).toHaveLength(1);
    expect(answer.behaviours[0]).toMatchObject({
      behaviourKey, tier: null, calibrationBarInForce: false, counts: { codedChances: 0, coaches: 0 }, unverifiedCounts: { codedChances: 30 },
    });
  });

  test('both bars: coach calibration is consumed and the athlete\'s behaviour reads established', async () => {
    const saved = await ratify('observer_calibration', APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_CITATIONS_V1.observer_calibration);
    expectStatus(saved, 201);
    const answer = await patterns();
    expect(answer).toMatchObject({ notEvaluated: null, bars: { pattern: { version: 1 }, calibration: { version: 1 } } });
    expect(answer.behaviours).toHaveLength(1);
    expect(answer.behaviours[0]).toMatchObject({
      behaviourKey,
      tier: 'established',
      calibrationBarInForce: true,
      singleObserver: false,
      counts: { sessions: 8, codedChances: 30, occurrences: 28, contexts: 3, spanDays: 32, coaches: 2, trailingMisses: 0 },
      unverifiedCounts: { codedChances: 0 },
    });
  });

  test('ladder writer switch off (the default): the route is a plain 404 and nothing is written', async () => {
    expect(process.env[KNOWLEDGE_LADDER_WRITER_ENV]).toBeUndefined();
    expect((await saveLadder()).status).toBe(404);
    expect(await snapshots()).toBe(0);
  });

  test('ladder writer switch on: the standing the pattern read shows is saved as one snapshot under both bars', async () => {
    process.env[KNOWLEDGE_LADDER_WRITER_ENV] = 'true';
    try {
      const saved = await saveLadder();
      expect(saved).toMatchObject({
        status: 200,
        json: { reviewDate: REVIEW_DAY, notEvaluated: null, writes: [{ behaviourKey, outcome: 'written', superseded: 0 }] },
      });
      // The writer's review point is the one the pattern read used for the same day.
      expect(saved.json.asOf).toBe(lastClosedReviewPoint(new Date())?.asOf);
    } finally {
      delete process.env[KNOWLEDGE_LADDER_WRITER_ENV];
    }
    const saved = await rows<{ policy_kind: string; tier: string; reports: number; pattern_bar: boolean; calibration_bar: boolean }>(
      `select s.policy_kind, s.tier, cardinality(s.admitted_observation_ids) as reports,
              exists (select 1 from pilot.learning_policies p where p.organization_id = s.organization_id and p.policy_id = s.policy_id
                        and p.policy_kind = 'pattern_formation' and p.version = s.policy_version and p.status = 'active') as pattern_bar,
              exists (select 1 from pilot.learning_policies p where p.organization_id = s.organization_id and p.policy_id = s.calibration_policy_id
                        and p.policy_kind = 'observer_calibration' and p.version = s.calibration_policy_version and p.status = 'active') as calibration_bar
         from pilot.knowledge_ladder_snapshots s where s.organization_id = $1 and s.athlete_id = $2 and s.behaviour_key = $3`,
      [ORG, ATHLETE, behaviourKey],
    );
    expect(saved).toEqual([{ policy_kind: 'pattern_formation', tier: 'established', reports: 60, pattern_bar: true, calibration_bar: true }]);
  });

  test('ladder reader switch off (the default): the knowledge projection answers without a ladder', async () => {
    expect(process.env[KNOWLEDGE_LADDER_READER_SWITCH]).toBeUndefined();
    const answer = await readProjection();
    expectStatus(answer, 200);
    expect(answer.json).not.toHaveProperty('ladder');
  });

  test('ladder reader switch on: staff read the snapshot as counted (D23), and the app\'s own D23 word agrees', async () => {
    process.env[KNOWLEDGE_LADDER_READER_SWITCH] = 'true';
    let ladder: KnowledgeLadderRead;
    try {
      const answer = await readProjection();
      expectStatus(answer, 200);
      ladder = answer.json.ladder as KnowledgeLadderRead;
      // An athlete is sent no ladder, switch on or not.
      const asAthlete = await call('athlete', postKnowledgeProjection, '/api/pilot/shadow/knowledge-projection', { limit: 10 });
      expectStatus(asAthlete, 200);
      expect(asAthlete.json).not.toHaveProperty('ladder');
    } finally {
      delete process.env[KNOWLEDGE_LADDER_READER_SWITCH];
    }
    expect(ladder.truncated).toBe(false);
    expect(ladder.items).toHaveLength(1);
    expect(ladder.items[0]).toMatchObject({
      policy_kind: 'pattern_formation', athlete_id: ATHLETE, behaviour_key: behaviourKey, tier: 'established', counted: true, reasons: [],
    });
    // lessonPolicyConverter.ts has the same rule in TypeScript for the lesson engine's input. Nothing calls it (SIA-04);
    // fed from the reader's answer it gives the engine's word for this snapshot.
    const [state] = ladder.items;
    expect(establishedInContextFor({
      tier: state.tier,
      barInForce: !state.reasons.includes('PATTERN_BAR_NOT_IN_FORCE') && !state.reasons.includes('CALIBRATION_BAR_NOT_IN_FORCE'),
      snapshotCurrent: !state.reasons.includes('SUPERSEDED') && !state.reasons.includes('NEWER_SNAPSHOT'),
    })).toBe('ESTABLISHED_IN_CONTEXT');
  });
});

describe('track A, the lesson stage: held, and not yet fed', () => {
  let executionId: string;

  test('an intervention is logged, closed and reviewed through the ledger\'s own writers, and its review is read back', async () => {
    const protocol = await createProtocol({
      organizationId: ORG, athleteId: ATHLETE, createdByAccountId: COACH_A, title: 'Fixture protocol (synthetic)',
      targetProblem: 'fixture', hypothesis: 'fixture', interventionDescription: 'fixture', expectedOutcome: 'fixture',
    });
    const started = await startExecution({
      organizationId: ORG, athleteId: ATHLETE, protocolId: protocol!.protocol_id, recordedByAccountId: COACH_A, actualStart: middayAtGym(dayFromToday(-8)),
    });
    executionId = started!.execution_id;
    const closed = await closeExecution({
      organizationId: ORG, executionId, outcome: 'completed', adherence: 'delivered_as_planned', actualEnd: middayAtGym(dayFromToday(-7)),
    });
    expect(closed?.status).toBe('completed');
    await reviewOutcome({
      organizationId: ORG, executionId, performanceResult: 'improved', performanceNotes: 'fixture', hypothesisResult: 'supported',
      learningSignal: 'prior_belief_strengthened', reviewedByAccountId: COACH_A,
    });
    const inputs = await readLessonLedgerInputs(ORG, executionId);
    expect(inputs?.review).toMatchObject({ executionId, hypothesisResult: 'supported', performanceResult: 'improved', reviewedByAccountId: COACH_A });
  });

  test('SIA-05 today: that execution has no behaviour and no trained setting, so the lesson engine gets no intervention', async () => {
    const inputs = await readLessonLedgerInputs(ORG, executionId);
    expect(inputs?.gaps).toEqual(['NO_BEHAVIOUR_KEY', 'NO_TRAINED_TASK_CONTEXT']);
    expect(inputs?.intervention).toBeNull();
    // Neither column is set by any writer: both are empty on the row the app wrote.
    expect(await rows(
      `select p.behaviour_key, e.trained_task_context_key from pilot.intervention_executions e
         join pilot.intervention_protocols p on p.organization_id = e.organization_id and p.protocol_id = e.protocol_id
        where e.organization_id = $1 and e.execution_id = $2`, [ORG, executionId],
    )).toEqual([{ behaviour_key: null, trained_task_context_key: null }]);
  });

  test.failing('SIA-05: an execution logged through the ledger\'s writers converts to the lesson engine\'s intervention', async () => {
    const inputs = await readLessonLedgerInputs(ORG, executionId);
    expect(inputs?.gaps).toEqual([]);
  });

  test('SIA-04 today: no lesson policy set is approved, so a ratified lesson bar converts to nothing', async () => {
    expect(APPROVED_LESSON_POLICY_SETS).toHaveLength(0);
    // SIA-07: D5 says the lesson bar waits, yet the route puts the approved v1 lesson bar in force today.
    const saved = await ratify('athlete_lesson', APPROVED_ATHLETE_LESSON_V1, APPROVED_CITATIONS_V1.athlete_lesson);
    expectStatus(saved, 201);
    const stored = (await listActiveLearningPolicies(ORG)).find((policy) => policy.policy_kind === 'athlete_lesson')!;
    // No evaluator reads that row. Handed to the converter as it is stored, it is refused: the engine's fields are missing.
    expect(convertLessonBar({
      policyVersion: String(stored.version),
      ratifiedByAccountId: stored.ratified_by_account_id,
      ratifiedAt: new Date(stored.ratified_at).toISOString(),
      bar: stored.parameters as typeof APPROVED_ATHLETE_LESSON_V1,
    })).toMatchObject({ state: 'refused', missingFields: expect.arrayContaining(['minimumTransferContexts', 'minimumNonoverlap']) });
  });

  test.failing('SIA-04: a lesson policy set is approved, so a ratified lesson bar can drive the lesson engine', () => {
    expect(APPROVED_LESSON_POLICY_SETS.length).toBeGreaterThan(0);
  });
});

describe('track B: check-ins and session load to a confirmed gap', () => {
  test('the athlete checks in today through the route; earlier days go through the same writer', async () => {
    for (const { day, energy } of [...EARLIER_ENERGY, ...THIS_WEEK_ENERGY]) {
      // The writer's own seam for the clock: no route can file a check-in for another day.
      const written = await checkIn({ organizationId: ORG, athleteId: ATHLETE, energy, now: new Date(middayAtGym(dayFromToday(day))) });
      expect(written).toMatchObject({ created: true, row: { checked_in_on: dayFromToday(day), energy } });
    }
    const today = await call('athlete', postCheckIn, '/api/pilot/athlete/check-in', { energy: TODAY_ENERGY });
    expect(today).toMatchObject({ status: 200, json: { already_checked_in: false, item: { checked_in_on: TODAY, energy: TODAY_ENERGY } } });
  });

  test('the athlete\'s rated sessions are saved through the session writer', async () => {
    for (const [index, session] of SESSIONS.entries()) {
      const stamp = middayAtGym(dayFromToday(session.day));
      await upsertSession(ORG, {
        session_id: `sess-sia-${index}`, athlete_id: ATHLETE, date: dayFromToday(session.day), rpe: session.rpe, rpe_method: SELF_REPORT,
        duration_minutes: session.minutes, notes: 'fixture', completed_flag: true, created_at: stamp, updated_at: stamp,
      }, { mode: 'create' });
    }
    expect(await count('select count(*)::int as n from pilot.sessions where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE])).toBe(SESSIONS.length);
  });

  test('the coach\'s board shows one suggestion for the athlete: load up, wellness down, raised on energy', async () => {
    const cards = (await board()).filter((card) => card.athlete_id === ATHLETE);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      rule: 'load_up_wellness_down',
      gap_type: 'recovery',
      blocked: [],
      // Energy: 2.83 over the four weeks before, 1.5 over the last seven days (today's answer included).
      evidence: {
        acute_load: 600, usual_weekly_load: 150, ratio: 4, prior_weeks_with_load: 4,
        energy_prior_avg: 2.83, energy_recent_avg: 1.5, energy_prior_count: 6, energy_recent_count: 4,
      },
    });
    expect(Object.keys(cards[0].evidence).sort()).toEqual([
      'acute_load', 'energy_prior_avg', 'energy_prior_count', 'energy_recent_avg', 'energy_recent_count', 'prior_weeks_with_load', 'ratio', 'usual_weekly_load',
    ]);
  });

  test('the coach confirms it through the gaps route: one gap, stored with the rule and its evidence', async () => {
    const [card] = (await board()).filter((item) => item.athlete_id === ATHLETE);
    const sent = {
      athlete_id: ATHLETE, gap_type: card.gap_type, gap_description: card.suggested_description,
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
      detection_data: expect.objectContaining({ energy_recent_avg: 1.5, energy_prior_avg: 2.83 }),
    });
  });

  test('the adult athlete reads the gap in family words: the load sentence, no check-in item or value (D6)', async () => {
    const answer = await call('athlete', getGaps, `/api/pilot/progression/gaps?athlete_id=${ATHLETE}`);
    expectStatus(answer, 200);
    const [gap] = answer.json.items as Record<string, unknown>[];
    expect(gap.gap_description).toBe('Your training this week was about 4.0 times your usual week. Your coach is keeping an eye on it.');
    expect(gap).not.toHaveProperty('detected_from');
    expect(gap).not.toHaveProperty('detection_data');
  });
});

describe('track B, the gap outcome: the adapter and the v2 bar work when fed, and main feeds them nothing', () => {
  test('the stored gap is one the outcome adapter recognizes: rule 7, raised on energy', async () => {
    const gap = await storedGap();
    const outcome = assessGapOutcome({
      gapId: gap.gap_id, detectedFrom: gap.detected_from, detectionData: gap.detection_data, evaluationDay: null, deliveredDay: null, readings: [],
    });
    // Past NOT_A_RULE_GAP and TARGET_MEASURE_NOT_IN_TRIGGER: the rule name and the evidence key agree between the two stages.
    expect(outcome).toMatchObject({ measure: 'energy', better: 'increase', outcome: 'unassessed', reasons: ['EVALUATION_DAY_UNKNOWN'] });
  });

  test('SIA-08 today: the confirmed gap carries no evaluation day, so the adapter can only answer EVALUATION_DAY_UNKNOWN', async () => {
    const gap = await storedGap();
    expect(gap.detection_data).not.toHaveProperty('evaluated_on');
  });

  test.failing('SIA-08: the server stamps the evaluation day on a confirmed suggestion (U5 design 7.2)', async () => {
    const gap = await storedGap();
    expect(gap.detection_data?.evaluated_on).toBe(TODAY);
  });

  test('SIA-09 today: a gap has nowhere to keep the coach-recorded start day', async () => {
    expect(await rows(
      `select column_name from information_schema.columns where table_schema = 'pilot' and table_name = 'progression_gaps' and column_name = 'delivered_on'`,
    )).toEqual([]);
  });

  test.failing('SIA-09: a gap stores the coach-recorded start day (U5 design 7.3)', async () => {
    expect(await rows(
      `select column_name from information_schema.columns where table_schema = 'pilot' and table_name = 'progression_gaps' and column_name = 'delivered_on'`,
    )).toEqual([{ column_name: 'delivered_on' }]);
  });

  test('SIA-10 today: the route refuses to put the approved v2 gap-outcome bar in force', async () => {
    const refused = await ratify('gap_outcome_verdict', APPROVED_GAP_OUTCOME_VERDICT_V2, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS);
    expectStatus(refused, 400);
    expect(String(refused.json.error)).toContain('kind must be one of: pattern_formation, athlete_lesson, observer_calibration');
    expect(await count(`select count(*)::int as n from pilot.learning_policies where organization_id = $1 and policy_kind = 'gap_outcome_verdict'`, [ORG])).toBe(0);
  });

  test.failing('SIA-10: the organization admin puts the approved v2 gap-outcome bar in force through the route (D5)', async () => {
    // A first-ever ratification answers 201; after one exists the answer is still 201 (a new version), so this holds on a re-run.
    const saved = await ratify('gap_outcome_verdict', APPROVED_GAP_OUTCOME_VERDICT_V2, APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS);
    expectStatus(saved, 201);
  });

  // From here the test supplies what main cannot: the evaluation day (SIA-08), the start day (SIA-09), the later readings'
  // reader (SIA-11) and the ratification (SIA-10). The day the suggestion was confirmed is today; the work "starts" today.
  const judge = async (ratified: RatifiedGapOutcomeVerdictBar | null) => {
    const gap = await storedGap();
    return assessGapOutcome({
      gapId: gap.gap_id, detectedFrom: gap.detected_from, detectionData: gap.detection_data,
      evaluationDay: TODAY, deliveredDay: TODAY, readings: await energyReadings(),
    }, ratified);
  };

  test('fed both days, the check-in rows give the two phases: five before (the firing week left out) and five after', async () => {
    for (const { day, energy } of LATER_ENERGY) {
      await checkIn({ organizationId: ORG, athleteId: ATHLETE, energy, now: new Date(middayAtGym(dayFromToday(day))) });
    }
    expect(await judge(null)).toMatchObject({
      outcome: 'unassessed',
      // Today's answer falls on the start day, so it is in neither phase.
      reasons: ['NO_RATIFIED_V2_BAR', 'STRADDLING_POINT_EXCLUDED'],
      rulingC: 'abstains',
      thresholds: null,
      baseline: [3, 2, 3, 3, 3],
      after: [5, 5, 4, 5, 5],
    });
  });

  test('SIA-12: a v2 ratification stored in the bars table judges only once its row is mapped to the judge\'s own shape', async () => {
    // The table admits the kind (the gap_outcome_verdict migration); the app's save does not (SIA-10). Written past the app.
    await db.query(
      `insert into pilot.learning_policies (organization_id, policy_kind, version, parameters, citations, ratified_by_account_id, ratified_by_role)
       values ($1, 'gap_outcome_verdict', 1, $2::jsonb, $3::jsonb, $4, 'organization_admin')`,
      [ORG, JSON.stringify(APPROVED_GAP_OUTCOME_VERDICT_V2), JSON.stringify(APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS), OFFICE],
    );
    // The app's own read of the bars in force returns it, typed as one of three kinds it is not.
    const stored = (await listActiveLearningPolicies(ORG)).find((policy) => (policy.policy_kind as string) === 'gap_outcome_verdict')!;
    expect(stored).toMatchObject({ version: 1, status: 'active', ratified_by_role: 'organization_admin' });
    // The row declares ratified_at a string; the driver returns a Date.
    expect(stored.ratified_at).toBeInstanceOf(Date);

    const mapped: RatifiedGapOutcomeVerdictBar = {
      policyVersion: (stored.parameters as unknown as { version: string }).version,
      ratifiedByAccountId: stored.ratified_by_account_id,
      ratifiedByRole: stored.ratified_by_role,
      ratifiedAt: new Date(stored.ratified_at).toISOString(),
      bar: stored.parameters,
      citations: stored.citations,
    };
    // The row's own version number is not the bar's version word, and its timestamp is not the judge's text.
    expect(await judge({ ...mapped, policyVersion: String(stored.version) })).toMatchObject({ outcome: 'unassessed', reasons: ['V2_BAR_REFUSED', 'STRADDLING_POINT_EXCLUDED'] });
    expect(await judge({ ...mapped, ratifiedAt: stored.ratified_at as unknown as string })).toMatchObject({ outcome: 'unassessed', reasons: ['V2_BAR_REFUSED', 'STRADDLING_POINT_EXCLUDED'] });

    // Mapped, ruling C runs on the real check-in rows under the approved numbers.
    expect(await judge(mapped)).toMatchObject({
      outcome: 'improvement_supported',
      reasons: ['STRADDLING_POINT_EXCLUDED'],
      rulingC: { verdict: 'effect_supported', singleCase: { verdict: 'effect_supported' }, dualCriterion: { verdict: 'effect' } },
      thresholds: { policyVersion: 'gap-outcome-verdict-v2-2026-12-23', minimumNonoverlap: 0.96, maximumBaselineTrend: 0.9, significanceLevel: 0.05 },
    });
  });

  test('SIA-14: the gap track leaves the ladder as track A left it', async () => {
    expect(await rows('select policy_kind, athlete_id, behaviour_key from pilot.knowledge_ladder_snapshots where organization_id = $1', [ORG]))
      .toEqual([{ policy_kind: 'pattern_formation', athlete_id: ATHLETE, behaviour_key: behaviourKey }]);
  });
});
