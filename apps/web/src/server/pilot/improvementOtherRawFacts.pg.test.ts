/**
 * "Other raw facts" (ALGO-IMPROVE slice 15a) against real PostgreSQL: GET /api/pilot/progression/raw-facts with the real access
 * check, reads and pure modules over the full schema. Only the sign-in is stubbed.
 *
 *   - design 7.2's refusals that need a database: a deleted athlete, one of another gym, an unknown one, a coach of another gym;
 *   - one piece of work with everything stored, answered in full: these are all the fields there are;
 *   - what stands beside each row: another athlete's, behaviour's and gym's, a lesson's, and a replaced save that stood at the start;
 *   - a fact that refuses answers for itself, and a query that fails fails the answer;
 *   - heights only for who may read them, and every result and height however many there are;
 *   - the load is the one the readings route beside it says; and how long ten and fifty pieces take.
 *
 * Rows are seeded with triggers and foreign keys off, because a save's own guard takes its time from the clock. Disposable, local-only
 * embedded Postgres. It NEVER connects to production or staging. Every id and number is made up.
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

jest.mock('./databaseClock', () => ({ ...jest.requireActual('./databaseClock'), databaseNow: jest.fn(jest.requireActual('./databaseClock').databaseNow) }));
jest.mock('./http', () => ({ ...jest.requireActual('./http'), requirePrincipal: jest.fn() }));

import { NextRequest } from 'next/server';

import { GET } from '../../../app/api/pilot/progression/raw-facts/route';
import { parseInstantAsGymTime } from '../../lib/gymTime';
import { HISTORY_LIMIT, skillRubricProtocolId, SHUTTLE_4X10_PROTOCOL_ID, SPRINT_10M_PROTOCOL_ID } from './assessmentResults';
import type { PilotPrincipal } from './auth';
import { databaseNow } from './databaseClock';
import { closePool } from './db';
import { requirePrincipal } from './http';
import { type OtherRawFactsAnswer, readOtherRawFacts } from './improvementOtherRawFacts';
import { readWorkReadings } from './improvementWorkReadingsLoader';
import { KNOWLEDGE_LADDER_READER_SWITCH } from './knowledgeLadderReader';
import { type PatternTier, ratifyLearningPolicy } from './learningPolicies';
import { APPROVED_CITATIONS_V1, APPROVED_OBSERVER_CALIBRATION_V1 } from './learningPolicyApprovedV1';

jest.setTimeout(300_000);
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

const DATA_DIR = path.join(os.tmpdir(), `ppbf-raw-facts-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE = 'ppbf_test_raw_facts';

const GYM = 'org-rf-a';
const OTHER_GYM = 'org-rf-b';
const KEY = 'steps_out_after_the_cross';
const OTHER_KEY = 'drops_the_lead_hand';
const TEAMMATE = 'ath-rf-teammate';
const GONE = 'ath-rf-gone';
const ELSEWHERE = 'ath-rf-elsewhere';
const COACH = (org: string) => `acct-${org}-coach`;
const BARS = { pattern: randomUUID(), calibration: randomUUID() };

let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;

const at = (day: string, clock = '12:00:00'): string => parseInstantAsGymTime(`${day}T${clock}`)!.toISOString();
const addDays = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const insert = async (table: string, ...rows: Record<string, unknown>[]): Promise<void> => {
  const names = Object.keys(rows[0]);
  for (let from = 0; from < rows.length; from += 500) {
    const part = rows.slice(from, from + 500);
    await db.query(
      `insert into pilot.${table} (${names.join(', ')}) values ${part.map((_, row) => `(${names.map((__, column) => `$${row * names.length + column + 1}`).join(', ')})`).join(', ')}`,
      part.flatMap((row) => names.map((name) => row[name])),
    );
  }
};

let made = 0;
const next = () => { made += 1; return made; };
async function athlete(org = GYM, over: Record<string, unknown> = {}): Promise<string> {
  const id = `ath-rf-${next()}`;
  await insert('athletes', {
    organization_id: org, athlete_id: id, full_name: 'Made Up', dob: '2010-05-06', weight_class: 'fly', gym_status: 'active', emergency_contact: 'contact',
    active_flag: true, coach_id: COACH(org), created_at: at('2025-01-01'), updated_at: at('2025-01-01'), ...over,
  });
  return (over.athlete_id as string | undefined) ?? id;
}
async function protocol(key: string | null, org = GYM): Promise<string> {
  const id = `pro-${next()}`;
  await insert('intervention_protocols', {
    organization_id: org, protocol_id: id, lineage_id: id, title: 'A drill', target_problem: 'p', hypothesis: 'h', intervention_description: 'd', expected_outcome: 'o',
    created_by_account_id: COACH(org), behaviour_key: key,
  });
  return id;
}
async function work(athleteId: string, days: readonly string[], over: Record<string, unknown> = {}): Promise<string> {
  const id = (over.execution_id as string | undefined) ?? `exe-${next()}`;
  await insert('intervention_executions', {
    organization_id: GYM, execution_id: id, lineage_id: id, athlete_id: athleteId, protocol_id: over.protocol_id ?? await protocol(KEY), protocol_version: 1,
    recorded_by_account_id: COACH(GYM), actual_start: days.length > 0 ? at(days[0]) : null, status: 'completed', adherence: 'delivered_as_planned',
    delivered_session_days: days.length > 0 ? days : null, created_at: new Date(Date.parse(at('2026-04-01')) + made * 1000), ...over,
  });
  return id;
}

const SPAN: Record<PatternTier | 'none', PatternTier[]> = { none: ['emerging', 'pattern', 'established'], emerging: ['pattern', 'established'], pattern: ['established'], established: [] };
interface Save { tier: PatternTier | 'none'; reports?: string[]; code?: string; evaluation?: Record<string, unknown>; over?: Record<string, unknown> }
/** A save cut off at the end of a gym day, made three hours later. */
async function save(athleteId: string, day: string, { tier, reports = [randomUUID()], code = 'span', evaluation = {}, over = {} }: Save): Promise<string> {
  const id = randomUUID();
  const standings = Object.fromEntries((['emerging', 'pattern', 'established'] as const).map((each) => (
    [each, SPAN[tier].includes(each) ? { met: false, shortfalls: [code] } : { met: true, shortfalls: [] }])));
  await insert('knowledge_ladder_snapshots', {
    snapshot_id: id, organization_id: GYM, athlete_id: athleteId, behaviour_key: KEY, policy_kind: 'pattern_formation', policy_id: BARS.pattern, policy_version: 1,
    calibration_policy_id: BARS.calibration, calibration_policy_version: 1, evidence_cutoff: at(addDays(day, 1), '00:00:00'),
    algorithm_version: 'tiers@5+abc', admitted_observation_ids: reports, tier: tier === 'none' ? null : tier, created_at: at(addDays(day, 1), '03:00:00'),
    evaluation: JSON.stringify({
      standings, withheld: [], singleObserver: false, disputedObservationIds: [], uncountedDissentObservationIds: [], heldForRulingConflictObservationIds: [],
      unverifiedObservationIds: [], ...evaluation,
    }),
    ...over,
  });
  // The review point is the last microsecond of the day, which no time of JavaScript's holds.
  await db.query("update pilot.knowledge_ladder_snapshots set evidence_cutoff = evidence_cutoff - interval '1 microsecond' where snapshot_id = $1", [id]);
  return id;
}

const JUMP = 'ppbf-jump-cmj-height';
const SHUTTLE = 'ppbf-shuttle-20m';
const TURN = 'ppbf-cod-505-5m';
const KNEE = 'ppbf-mobility-knee-to-wall';
const RATING = skillRubricProtocolId('SKILL-01');
async function result(athleteId: string, day: string, protocolId: string, stored: Record<string, unknown>, over: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await insert('assessments', {
    organization_id: GYM, assessment_id: id, athlete_id: athleteId, assessor_account_id: COACH(GYM), assessor_role: 'coach', assessment_type: 'physical_test',
    result: JSON.stringify(stored), protocol_id: protocolId, protocol_version: 1, administered_on: day, created_at: at(day, '19:00:00'), ...over,
  });
  return id;
}
async function height(athleteId: string, day: string, cm: number, over: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await insert('athlete_heights', {
    organization_id: GYM, height_id: id, athlete_id: athleteId, measured_on: day, height_cm: cm, recorded_by_account_id: COACH(GYM), recorded_by_role: 'coach',
    recorded_at: at(day, '19:00:00'), request_key: id, ...over,
  });
  return id;
}
/** A session: sixty minutes at six out of ten, or with no rating. */
const session = (athleteId: string, day: string, rated = true, over: Record<string, unknown> = {}) => insert('sessions', {
  organization_id: GYM, session_id: `ses-${next()}`, athlete_id: athleteId, date: day, rpe: rated ? 6 : null, rpe_method: rated ? 'athlete_post_session_self_report' : 'UNKNOWN', notes: 'n',
  completed_flag: true, created_at: at(day), updated_at: at(day), duration_minutes: rated ? 60 : null, ...over,
});
const checkIn = (athleteId: string, day: string, energy: number | null, soreness: number | null) => insert('athlete_check_ins', {
  organization_id: GYM, check_in_id: `chk-${next()}`, athlete_id: athleteId, checked_in_on: day, energy, soreness,
});

function as(role: string, organizationId = GYM, accountId = COACH(organizationId)): PilotPrincipal {
  const principal = { accountId, role, organizationId, athleteId: null, sessionToken: 'token', authProvider: 'microsoft' } as PilotPrincipal;
  (requirePrincipal as jest.Mock).mockResolvedValue(principal);
  return principal;
}
const get = (athleteId: string) => GET(new NextRequest(`http://localhost/api/pilot/progression/raw-facts?athlete_id=${athleteId}`));
async function answer(athleteId: string): Promise<OtherRawFactsAnswer> {
  const response = await get(athleteId);
  expect(response.status).toBe(200);
  return response.json();
}
/** The one piece of an athlete who has one. */
const pieceOf = async (athleteId: string) => {
  const { pieces } = await answer(athleteId);
  expect(pieces).toHaveLength(1);
  return pieces[0];
};

beforeAll(async () => {
  port = await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('Could not determine a free port'))));
    });
  });
  server = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  server.stderr.on('data', (chunk) => { stderr += String(chunk); });
  await new Promise<void>((resolve, reject) => {
    const lines = readline.createInterface({ input: server.stdout });
    const timeout = setTimeout(() => reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderr}`)), 280_000);
    lines.on('line', (line) => {
      if (!line.includes('EMBEDDED_PG_READY')) return;
      clearTimeout(timeout);
      lines.close();
      // Keep draining the server's stdout, where its log goes: unread, the pipe fills and Postgres blocks (#2967 round 6).
      server.stdout.resume();
      resolve();
    });
    server.once('exit', (code) => reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderr}`)));
  });
  const url = (database: string) => `postgres://postgres:postgres@localhost:${port}/${database}`;
  const admin = new Client({ connectionString: url('postgres') });
  await admin.connect();
  await admin.query(`create database ${DATABASE}`);
  await admin.end();
  db = new Client({ connectionString: url(DATABASE) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (helper.applyFullSchema as (client: Client, opts: { infraDir: string }) => Promise<unknown>)(db, { infraDir: INFRA_DIR });
  process.env.AZURE_POSTGRES_CONNECTION_STRING = url(DATABASE);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  await db.query('set session_replication_role = replica');
  for (const org of [GYM, OTHER_GYM]) {
    await insert('organizations', { organization_id: org, organization_name: org, status: 'active' });
    for (const [account, role] of [[COACH(org), 'coach'], [`acct-${org}-office`, 'organization_admin']]) {
      await insert('accounts', { account_id: account, role, organization_id: org, auth_provider: 'microsoft' });
      await insert('organization_memberships', { account_id: account, organization_id: org, role, active_flag: true });
    }
    for (const [key, direction] of [[KEY, 'decrease'], [OTHER_KEY, 'increase'], ['no_direction', null]]) {
      await insert('behaviour_keys', { organization_id: org, behaviour_key: key, label: 'Made-up', skill_id: 'SK-JAB-01', created_by_account_id: COACH(org), improvement_direction: direction });
    }
    for (const [id, name] of [[JUMP, 'Countermovement jump height'], [SHUTTLE, '20-m shuttle run'], [TURN, '505 out-and-back (5 m)'],
      [KNEE, 'Knee-to-wall (ankle)'], ['PP-T17', 'Skinfold sum'], [RATING, 'Skill rating']]) {
      await insert('assessment_protocols', { organization_id: org, protocol_id: id, protocol_version: 1, name, measure_kind: 'physical_test', quality_measured: 'q', protocol_summary: 's' });
    }
  }
  await athlete(GYM, { athlete_id: TEAMMATE });
  await athlete(GYM, { athlete_id: GONE, deleted_at: at('2026-04-02') });
  await athlete(OTHER_GYM, { athlete_id: ELSEWHERE });
}, 600_000);

afterAll(async () => {
  await closePool().catch(() => {});
  await db?.end().catch(() => {});
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 15_000);
    timer.unref();
    server.once('exit', () => { clearTimeout(timer); resolve(); });
    server.kill('SIGTERM');
  });
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

beforeEach(() => {
  as('coach');
  process.env[KNOWLEDGE_LADDER_READER_SWITCH] = 'true';
});
afterEach(() => { delete process.env[KNOWLEDGE_LADDER_READER_SWITCH]; });

describe('the refusals that need a database (design 7.2)', () => {
  test.each([['a deleted athlete', GONE], ['an athlete of another gym', ELSEWHERE], ['one that does not exist', 'ath-rf-nobody']])('%s is the plain 404', async (_name, id) => {
    const response = await get(id);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Not found' });
  });

  test('a coach of another gym gets the same 404, and the read itself answers nothing for an athlete who is not live in the gym', async () => {
    const principal = as('coach', OTHER_GYM);
    expect((await get(TEAMMATE)).status).toBe(404);
    expect(await readOtherRawFacts(principal, TEAMMATE)).toBeNull();
    expect(await readOtherRawFacts(as('coach'), GONE)).toBeNull();
  });

  test('an organization admin may read it, and an athlete with no work has no pieces', async () => {
    as('organization_admin', GYM, `acct-${GYM}-office`);
    expect(await answer(TEAMMATE)).toEqual({ heights: 'read', tests_left_out: [], pieces: [] });
  });
});

describe('the answer', () => {
  const DAYS = ['2026-03-14', '2026-03-12'];

  test('one piece with everything stored: these are all its fields, and no id of a report, a save, a bar, a result or a height is among them', async () => {
    const id = await athlete();
    const [kept, left, joined] = [randomUUID(), randomUUID(), randomUUID()];
    const execution = await work(id, DAYS);
    const ids = [
      kept, left, joined, BARS.pattern, BARS.calibration,
      await save(id, '2026-03-11', { tier: 'established', reports: [kept, left] }),
      await save(id, '2026-03-14', { tier: 'pattern', code: 'lapsed', reports: [kept, joined], evaluation: { singleObserver: true, disputedObservationIds: [joined] }, over: { algorithm_version: 'tiers@6+def' } }),
      await result(id, '2026-03-02', JUMP, { value: 31.5, unit: 'cm' }),
      await result(id, '2026-03-13', JUMP, { value: 32, unit: 'cm' }),
      await result(id, '2026-03-20', JUMP, { value: 33, unit: 'cm' }),
      await result(id, '2026-03-27', JUMP, { value: 30, unit: 'cm' }),
      await result(id, '2026-03-20', RATING, { level: 3, skill_family_id: 'SKILL-01' }),
      await result(id, '2026-03-20', 'PP-T17', { value: 61, unit: 'mm' }),
      await height(id, '2026-02-20', 160.5),
      await height(id, '2026-03-16', 161),
    ];
    for (const day of ['2026-03-10', '2026-03-12', '2026-03-14', '2026-03-05']) await session(id, day);
    await session(id, '2026-02-26', false);
    await insert('athlete_rest_marks', { organization_id: GYM, mark_id: randomUUID(), athlete_id: id, kind: 'rest', first_day: '2026-02-16', last_day: '2026-02-18', marked_by_account_id: COACH(GYM), marked_by_role: 'coach' });
    for (const [day, energy] of [['2026-03-09', 2], ['2026-03-13', 2], ['2026-02-20', 4], ['2026-02-24', 4]] as const) await checkIn(id, day, energy, null);
    const read = await answer(id);
    const standing = (tier: string, shortfalls: string[] = []) => ({ tier, met: shortfalls.length === 0, shortfalls });
    expect(read).toEqual({
      heights: 'read',
      tests_left_out: [{ protocol_id: 'PP-T17', test_name: 'Skinfold sum', results: 1 }],
      pieces: [{
        execution_id: execution,
        status: 'completed',
        behaviour_key: KEY,
        tier: {
          state: 'stated',
          direction: 'decrease',
          before: {
            reports_until: '2026-03-12T03:59:59.999Z', saved_at: '2026-03-12T07:00:00.000Z', tier: 'established',
            standings: [standing('emerging'), standing('pattern'), standing('established')], withheld: [], single_observer: false,
          },
          after: {
            reports_until: '2026-03-15T03:59:59.999Z', saved_at: '2026-03-15T07:00:00.000Z', tier: 'pattern',
            standings: [standing('emerging'), standing('pattern'), standing('established', ['lapsed'])], withheld: [], single_observer: true,
          },
          changes: [{ tier: 'established', change: 'lost', side: 'wanted', lost_because: 'no_longer_met' }],
          between: {
            reports_left: true, reports_joined: true, newly_disputed: true, newly_uncounted_dissent: false, newly_held_for_ruling_conflict: false,
            newly_unverified: false, no_longer_disputed: false, no_longer_uncounted_dissent: false, no_longer_held_for_ruling_conflict: false,
            no_longer_unverified: false, pattern_bar_changed: false, calibration_bar_changed: false, engine_changed: true,
          },
        },
        test_days: {
          state: 'read', first_session_day: '2026-03-12', last_session_day: '2026-03-14',
          tests: [{
            protocol_id: JUMP, test_name: 'Countermovement jump height', side: 'none', kind: 'jump',
            before: [{ day: '2026-03-02', value: 31.5, shuttle: null, unit: 'cm', method: null, protocol_version: 1, height: { height_cm: 160.5, measured_on: '2026-02-20' } }],
            after: [{ day: '2026-03-20', value: 33, shuttle: null, unit: 'cm', method: null, protocol_version: 1, height: { height_cm: 161, measured_on: '2026-03-16' } }],
            during_days: ['2026-03-13'], later_days: ['2026-03-27'], difference: { kind: 'more', amount: 1.5 }, reasons: [],
          }],
        },
        load: {
          state: 'read', last_session_day: '2026-03-14', work_began_before_weeks: null,
          weeks: [
            { from_day: '2026-03-08', to_day: '2026-03-14', attended: 3, rated: 3, marked_days: 0, status: 'fully_rated', load: 1080 },
            { from_day: '2026-03-01', to_day: '2026-03-07', attended: 1, rated: 1, marked_days: 0, status: 'fully_rated', load: 360 },
            { from_day: '2026-02-22', to_day: '2026-02-28', attended: 1, rated: 0, marked_days: 0, status: 'not_fully_rated', load: null },
            { from_day: '2026-02-15', to_day: '2026-02-21', attended: 0, rated: 0, marked_days: 3, status: 'not_logged', load: null },
            { from_day: '2026-02-08', to_day: '2026-02-14', attended: 0, rated: 0, marked_days: 0, status: 'not_logged', load: null },
          ],
          check_ins: [
            {
              item: 'energy', state: 'decline_flagged', reason: null,
              recent: { from_day: '2026-03-08', to_day: '2026-03-14', average: 2, count: 2 }, prior: { from_day: '2026-02-08', to_day: '2026-03-07', average: 4, count: 2 },
            },
            {
              item: 'soreness', state: 'not_known', reason: 'TOO_FEW_CHECK_INS',
              recent: { from_day: '2026-03-08', to_day: '2026-03-14', average: null, count: 0 }, prior: { from_day: '2026-02-08', to_day: '2026-03-07', average: null, count: 0 },
            },
          ],
        },
      }],
    });
    for (const each of ids) expect(JSON.stringify(read)).not.toContain(each);
  });

  test('a piece with no session day, no behaviour and nothing stored says so for each fact', async () => {
    const id = await athlete();
    await work(id, [], { protocol_id: await protocol(null) });
    expect(await pieceOf(id)).toMatchObject({
      behaviour_key: null,
      tier: { state: 'not_stated', reasons: ['NO_BEHAVIOUR'], before: null, after: null },
      test_days: { state: 'not_stated', reasons: ['NO_SESSION_DAYS'] },
      load: { state: 'not_stated', reasons: ['NO_SESSION_DAYS'] },
    });
  });

  test('the standing version of each piece is listed, the last recorded first, each with its own behaviour', async () => {
    const id = await athlete();
    const first = await work(id, DAYS, { status: 'superseded' });
    const corrected = await work(id, ['2026-03-12'], { lineage_id: first, version: 2, supersedes_execution_id: first, correction_reason: 'Made-up correction' });
    const other = await work(id, ['2026-03-20'], { protocol_id: await protocol(OTHER_KEY) });
    await work(TEAMMATE, DAYS);
    const { pieces } = await answer(id);
    expect(pieces.map((piece) => [piece.execution_id, piece.behaviour_key])).toEqual([[other, OTHER_KEY], [corrected, KEY]]);
  });

  test('work still in progress is listed and says so, and so does work that was stopped', async () => {
    const id = await athlete();
    await work(id, DAYS, { status: 'in_progress', adherence: 'unknown' });
    await work(id, DAYS, { status: 'stopped', stop_change_reason: 'Made up' });
    expect((await answer(id)).pieces).toMatchObject([{ status: 'stopped', test_days: { state: 'read' } }, { status: 'in_progress', test_days: { state: 'read' } }]);
  });

  test('a day in the year 26, which the form and the table take, is refused by its code, and the athlete\'s other piece still answers', async () => {
    const id = await athlete();
    await work(id, ['2026-03-12'], { delivered_session_days: ['0026-03-12'] });
    await work(id, DAYS);
    await session(id, '2026-03-14');
    const { pieces } = await answer(id);
    const refused = { state: 'refused', reasons: ['UNREADABLE_SESSION_DAY'] };
    expect(pieces).toMatchObject([{ load: { state: 'read' } }, { tier: refused, test_days: { state: 'read', first_session_day: '0026-03-12' }, load: refused }]);
  });

  test('an athlete, a piece and its option with the same ids in another gym change nothing, and nor does that gym\'s direction', async () => {
    const id = await athlete();
    await athlete(OTHER_GYM, { athlete_id: id });
    const option = await protocol(KEY);
    await insert('intervention_protocols', {
      organization_id: OTHER_GYM, protocol_id: option, lineage_id: option, title: 'A drill', target_problem: 'p', hypothesis: 'h', intervention_description: 'd',
      expected_outcome: 'o', created_by_account_id: COACH(OTHER_GYM), behaviour_key: OTHER_KEY,
    });
    const piece = await work(id, DAYS, { protocol_id: option });
    await save(id, '2026-03-11', { tier: 'none' });
    await save(id, '2026-03-14', { tier: 'emerging' });
    await result(id, '2026-03-02', JUMP, { value: 30, unit: 'cm' });
    await session(id, '2026-03-14');
    const alone = await answer(id);
    expect(alone.pieces).toMatchObject([{ behaviour_key: KEY, tier: { state: 'stated', direction: 'decrease' } }]);
    await work(id, ['2026-02-01'], { execution_id: piece, protocol_id: option, organization_id: OTHER_GYM, recorded_by_account_id: COACH(OTHER_GYM) });
    await save(id, '2026-03-14', { tier: 'established', over: { organization_id: OTHER_GYM } });
    await result(id, '2026-03-20', JUMP, { value: 99, unit: 'cm' }, { organization_id: OTHER_GYM, assessor_account_id: COACH(OTHER_GYM) });
    await session(id, '2026-03-13', true, { organization_id: OTHER_GYM });
    const turn = (direction: string) => db.query('update pilot.behaviour_keys set improvement_direction = $3 where organization_id = $1 and behaviour_key = $2', [OTHER_GYM, KEY, direction]);
    await turn('increase');
    try {
      expect(await answer(id)).toEqual(alone);
    } finally {
      await turn('decrease');
    }
  });

  test('everything is read at one moment: what is stored while it reads is not in it', async () => {
    const id = await athlete();
    await work(id, DAYS);
    await result(id, '2026-03-02', JUMP, { value: 31, unit: 'cm' });
    (databaseNow as jest.Mock).mockImplementationOnce(async () => {
      await result(id, '2026-03-20', JUMP, { value: 33, unit: 'cm' });
      return jest.requireActual('./databaseClock').databaseNow();
    });
    const groupOf = async () => (await pieceOf(id)).test_days;
    expect(await groupOf()).toMatchObject({ tests: [{ after: [], reasons: ['NO_RESULT_AFTER'] }] });
    expect(await groupOf()).toMatchObject({ tests: [{ after: [{ value: 33 }], reasons: [] }] });
  });

  test('a query that fails fails the whole answer, which says nothing of why', async () => {
    const id = await athlete();
    await work(id, DAYS);
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const table of ['knowledge_ladder_snapshots', 'athlete_heights', 'athlete_check_ins']) {
        await db.query(`alter table pilot.${table} rename to hidden_for_test`);
        try {
          const response = await get(id);
          expect(response.status).toBe(500);
          expect(JSON.stringify(await response.json())).not.toMatch(/relation|pilot|pieces/);
        } finally {
          await db.query(`alter table pilot.hidden_for_test rename to ${table}`);
        }
      }
      expect((await get(id)).status).toBe(200);
    } finally {
      logged.mockRestore();
    }
  });
});

describe('the tier', () => {
  const DAYS = ['2026-03-12', '2026-03-14'];
  const tierOf = async (id: string) => (await pieceOf(id)).tier;

  const replace = (superseded: string, by: string) => insert('knowledge_ladder_supersessions', {
    organization_id: GYM, superseded_snapshot_id: superseded, superseding_snapshot_id: by, recorded_at: at('2026-03-20'),
  });

  test('the save at the start is the one before, though the one after replaced it', async () => {
    const id = await athlete();
    await work(id, DAYS);
    await replace(await save(id, '2026-03-11', { tier: 'pattern' }), await save(id, '2026-03-14', { tier: 'established' }));
    expect(await tierOf(id)).toMatchObject({ state: 'stated', before: { tier: 'pattern' }, after: { tier: 'established' }, changes: [{ tier: 'established', change: 'reached', side: 'other' }] });
  });

  test('a save at the start that another replaced since still says that the start is not known, when the two differ', async () => {
    const id = await athlete();
    await work(id, DAYS);
    await replace(await save(id, '2026-03-11', { tier: 'pattern' }), await save(id, '2026-03-11', { tier: 'emerging', over: { created_at: at('2026-03-20') } }));
    await save(id, '2026-03-14', { tier: 'established' });
    expect(await tierOf(id)).toMatchObject({ state: 'not_stated', reasons: ['START_DISAGREES'], before: { tier: 'emerging' }, after: { tier: 'established' } });
  });

  test('only this athlete\'s pattern saves on the piece\'s own behaviour, in this gym, are read', async () => {
    const id = await athlete();
    await work(id, DAYS);
    await save(id, '2026-03-11', { tier: 'emerging' });
    await save(id, '2026-03-14', { tier: 'pattern' });
    for (const over of [
      { athlete_id: TEAMMATE }, { behaviour_key: OTHER_KEY }, { organization_id: OTHER_GYM },
      { policy_kind: 'athlete_lesson', intervention_id: 'exe-none', tier: null },
    ]) for (const day of ['2026-03-11', '2026-03-14']) await save(id, day, { tier: 'established', over: { ...over, created_at: at(addDays(day, 1), '04:00:00') } });
    expect(await tierOf(id)).toMatchObject({ before: { tier: 'emerging' }, after: { tier: 'pattern' } });
  });

  /** What can differ between two saves, and the save before and after that differ in it alone. Both have the one report. */
  const REPORT = randomUUID();
  const listed = (list: string): Partial<Save> => ({ evaluation: { [`${list}ObservationIds`]: [REPORT] } });
  const between: readonly [string, Partial<Save>, Partial<Save>][] = [
    ['reports_left', { reports: [REPORT, randomUUID()] }, {}],
    ['reports_joined', {}, { reports: [REPORT, randomUUID()] }],
    ...([['disputed', 'disputed'], ['uncounted_dissent', 'uncountedDissent'], ['held_for_ruling_conflict', 'heldForRulingConflict'], ['unverified', 'unverified']] as const)
      .flatMap(([name, list]): [string, Partial<Save>, Partial<Save>][] => [[`newly_${name}`, {}, listed(list)], [`no_longer_${name}`, listed(list), {}]]),
    ['pattern_bar_changed', {}, { over: { policy_id: randomUUID() } }],
    ['calibration_bar_changed', {}, { over: { calibration_policy_version: 2 } }],
    ['engine_changed', {}, { over: { algorithm_version: 'tiers@6+def' } }],
  ];
  test.each(between)('of all that can differ between the two saves, only %s is said when only that does', async (name, was, now) => {
    const id = await athlete();
    await work(id, DAYS);
    await save(id, '2026-03-11', { tier: 'none', reports: [REPORT], ...was });
    await save(id, '2026-03-14', { tier: 'none', reports: [REPORT], ...now });
    const fact = await tierOf(id);
    if (fact.state !== 'stated') throw new Error(`expected a stated move, got ${JSON.stringify(fact)}`);
    expect(Object.keys(fact.between).sort()).toEqual(between.map(([each]) => each).sort());
    expect(Object.entries(fact.between).filter(([, said]) => said)).toEqual([[name, true]]);
  });

  test('a tier lost only to the latest chances says so, and a standing that was withheld says by what', async () => {
    const [lapsed, withheld] = [await athlete(), await athlete()];
    for (const id of [lapsed, withheld]) await work(id, DAYS);
    await save(lapsed, '2026-03-11', { tier: 'established', reports: [REPORT] });
    await save(lapsed, '2026-03-14', { tier: 'pattern', code: 'lapsed', reports: [REPORT, randomUUID()] });
    expect(await tierOf(lapsed)).toMatchObject({ changes: [{ tier: 'established', change: 'lost', lost_because: 'latest_chances_misses' }] });
    await save(withheld, '2026-03-11', { tier: 'none' });
    await save(withheld, '2026-03-14', { tier: 'none', evaluation: { withheld: ['VIDEO_CONTRADICTS_OBSERVER'] } });
    expect(await tierOf(withheld)).toMatchObject({ before: { withheld: [] }, after: { withheld: ['VIDEO_CONTRADICTS_OBSERVER'] } });
  });

  test('two pieces on two behaviours each read their own saves and their own direction', async () => {
    const id = await athlete();
    await work(id, DAYS);
    await work(id, DAYS, { protocol_id: await protocol(OTHER_KEY) });
    await work(id, DAYS, { protocol_id: await protocol('no_direction') });
    for (const [key, tier] of [[KEY, 'emerging'], [OTHER_KEY, 'pattern'], ['no_direction', 'pattern']] as const) {
      await save(id, '2026-03-11', { tier: 'none', over: { behaviour_key: key } });
      await save(id, '2026-03-14', { tier, over: { behaviour_key: key } });
    }
    const { pieces } = await answer(id);
    expect(pieces.map(({ tier }) => tier)).toMatchObject([
      { state: 'not_stated', reasons: ['NO_DIRECTION'], before: null, after: null },
      { state: 'stated', direction: 'increase', after: { tier: 'pattern' } },
      { state: 'stated', direction: 'decrease', after: { tier: 'emerging' } },
    ]);
  });

  test('while the ladder reader is not switched on, the tier says that alone and its rows are not read', async () => {
    const id = await athlete();
    await work(id, DAYS);
    await save(id, '2026-03-11', { tier: 'emerging' });
    for (const value of [undefined, 'false', 'TRUE']) {
      if (value === undefined) delete process.env[KNOWLEDGE_LADDER_READER_SWITCH]; else process.env[KNOWLEDGE_LADDER_READER_SWITCH] = value;
      await db.query('alter table pilot.knowledge_ladder_snapshots rename to hidden_for_test');
      try { expect(await tierOf(id)).toEqual({ state: 'switched_off' }); } finally { await db.query('alter table pilot.hidden_for_test rename to knowledge_ladder_snapshots'); }
    }
  });

  test('a saved standing that cannot be read is refused by its code once, and the other two facts still answer', async () => {
    const id = await athlete();
    await work(id, DAYS);
    for (const day of ['2026-03-11', '2026-03-14']) await save(id, day, { tier: 'emerging', evaluation: { note: 'Private words' } });
    await result(id, '2026-03-02', JUMP, { value: 31, unit: 'cm' });
    const piece = await pieceOf(id);
    expect(piece.tier).toEqual({ state: 'refused', reasons: [expect.stringMatching(/^[A-Z_]+$/)] });
    expect(piece).toMatchObject({ test_days: { state: 'read', tests: [{ protocol_id: JUMP }] }, load: { state: 'read' } });
    expect(JSON.stringify(piece)).not.toContain('Private');
  });
});

describe('the test days', () => {
  const DAYS = ['2026-03-12', '2026-03-14'];
  const daysOf = async (id: string) => {
    const fact = (await pieceOf(id)).test_days;
    if (fact.state !== 'read') throw new Error(`expected a reading, got ${JSON.stringify(fact)}`);
    return fact.tests;
  };

  test('each kind of test is read with its own side, unit, method and number, and no other is compared', async () => {
    const id = await athlete();
    await work(id, DAYS);
    for (const [day, better] of [['2026-03-02', 0], ['2026-03-20', 1]] as const) {
      await result(id, day, SHUTTLE, { level: 5 + better, shuttle: 3, unit: 'ignored' });
      await result(id, day, TURN, { value: 2.61 - better * 0.1, side: 'left', method: 'gates', best_of: 3 });
      await result(id, day, KNEE, { value: 9 + better, unit: 'cm', side: 'right', method: 'tape', device: 'd' });
      await result(id, day, 'ppbf-mobility-hip-ir', { value: 35 + better, unit: 'deg', side: 'left', method: 'inclinometer' });
      await result(id, day, 'ppbf-jump-broad-distance', { value: 180 + better, unit: 'cm' });
      for (const timed of [SPRINT_10M_PROTOCOL_ID, SHUTTLE_4X10_PROTOCOL_ID]) await result(id, day, timed, { value: 10 - better, method: 'stopwatch' });
      for (const other of ['PP-T17', 'PP-T22']) await result(id, day, other, { value: 9 });
    }
    const tests = await daysOf(id);
    expect(tests.map((test) => [test.protocol_id, test.kind, test.side, test.before, test.after].map((each) => (
      Array.isArray(each) ? each.map(({ value, shuttle, unit, method, height: tall }) => [value, shuttle, unit, method, tall]) : each)))).toEqual(expect.arrayContaining([
      [SHUTTLE, 'shuttle', 'none', [[5, 3, 'level', null, null]], [[6, 3, 'level', null, null]]],
      [TURN, 'timed', 'left', [[2.61, null, 's', 'gates', null]], [[2.51, null, 's', 'gates', null]]],
      [KNEE, 'mobility', 'right', [[9, null, 'cm', 'tape', null]], [[10, null, 'cm', 'tape', null]]],
      ['ppbf-mobility-hip-ir', 'mobility', 'left', [[35, null, 'deg', 'inclinometer', null]], [[36, null, 'deg', 'inclinometer', null]]],
      ['ppbf-jump-broad-distance', 'jump', 'none', [[180, null, 'cm', null, null]], [[181, null, 'cm', null, null]]],
      ...[SPRINT_10M_PROTOCOL_ID, SHUTTLE_4X10_PROTOCOL_ID].map((timed) => [timed, 'timed', 'none', [[10, null, 's', 'stopwatch', null]], [[9, null, 's', 'stopwatch', null]]]),
    ]));
    expect(tests).toHaveLength(7);
    // A test with no row of its own in the gym's list is named by its id.
    expect((await answer(id)).tests_left_out).toEqual([{ protocol_id: 'PP-T17', test_name: 'Skinfold sum', results: 2 }, { protocol_id: 'PP-T22', test_name: 'PP-T22', results: 2 }]);
  });

  test('only this athlete\'s dated results and heights, in this gym, are read, each with its protocol version', async () => {
    const id = await athlete();
    await work(id, DAYS);
    await result(id, '2026-03-02', JUMP, { value: 31, unit: 'cm' });
    await result(id, '2026-03-20', JUMP, { value: 33, unit: 'cm' }, { protocol_version: 2 });
    await height(id, '2026-02-01', 150);
    for (const over of [{ athlete_id: TEAMMATE }, { organization_id: OTHER_GYM }]) {
      await result(id, '2026-03-05', JUMP, { value: 99, unit: 'cm' }, over);
      await height(id, '2026-03-04', 199, over);
    }
    await result(id, '2026-03-05', JUMP, { value: 99, unit: 'cm' }, { administered_on: null });
    expect(await daysOf(id)).toMatchObject([{
      before: [{ day: '2026-03-02', value: 31, protocol_version: 1, height: { height_cm: 150 } }], after: [{ value: 33, protocol_version: 2 }], difference: null, reasons: ['VERSIONS_DIFFER'],
    }]);
  });

  test('a test with two versions is counted once for each result, under the name its newest result has', async () => {
    const id = await athlete();
    const test = `PP-MADE-${next()}`;
    for (const [version, name] of [[1, 'Old name'], [2, 'New name']] as const) {
      await insert('assessment_protocols', { organization_id: GYM, protocol_id: test, protocol_version: version, name, measure_kind: 'physical_test', quality_measured: 'q', protocol_summary: 's' });
      await result(id, `2026-03-0${version}`, test, { value: 9 }, { protocol_version: version });
    }
    expect((await answer(id)).tests_left_out).toEqual([{ protocol_id: test, test_name: 'New name', results: 2 }]);
  });

  test('a height corrected to another day is beside the results as corrected, and the wrong one beside none', async () => {
    const id = await athlete();
    await work(id, DAYS);
    await result(id, '2026-03-02', JUMP, { value: 31, unit: 'cm' });
    const wrong = await height(id, '2026-03-01', 150);
    await height(id, '2026-02-01', 152, { supersedes_height_id: wrong, recorded_at: at('2026-03-03') });
    expect(await daysOf(id)).toMatchObject([{ before: [{ height: { height_cm: 152, measured_on: '2026-02-01' } }] }]);
  });

  test('a number that is not stored is refused for the test days alone, and is never a zero', async () => {
    const id = await athlete();
    await work(id, DAYS);
    await result(id, '2026-03-02', JUMP, { value: '', unit: 'cm' });
    await result(id, '2026-03-20', JUMP, { value: null, unit: 'cm' });
    expect(await pieceOf(id)).toMatchObject({ test_days: { state: 'refused', reasons: ['UNREADABLE_RESULT'] }, load: { state: 'read' } });
  });

  test(`a result older than the newest ${HISTORY_LIMIT} and a height older than the newest 24 are still the ones before the work`, async () => {
    const id = await athlete();
    await work(id, DAYS);
    await result(id, '2026-03-02', JUMP, { value: 31, unit: 'cm' });
    await height(id, '2026-02-01', 150);
    await height(id, '2026-02-01', 151, { recorded_at: at('2026-02-01', '20:00:00') });
    for (let index = 0; index <= HISTORY_LIMIT; index += 1) await result(id, addDays('2026-03-15', index % 200), TURN, { value: 2.5, side: 'left', method: 'gates' });
    for (let index = 0; index < 30; index += 1) await height(id, addDays('2026-03-15', index), 160);
    // Of two measured on one day, the one recorded later.
    expect((await daysOf(id)).find(({ protocol_id }) => protocol_id === JUMP)).toMatchObject({ before: [{ value: 31, height: { height_cm: 151, measured_on: '2026-02-01' } }] });
  });

  test('whoever may not read heights gets the same test days with none, and is told so', async () => {
    const account = 'acct-rf-left';
    await insert('accounts', { account_id: account, role: 'coach', organization_id: GYM, auth_provider: 'microsoft' });
    await insert('organization_memberships', { account_id: account, organization_id: GYM, role: 'coach', active_flag: false });
    const id = await athlete(GYM, { coach_id: account });
    await work(id, DAYS);
    await result(id, '2026-03-02', JUMP, { value: 31, unit: 'cm' });
    await height(id, '2026-02-20', 160);
    expect((await daysOf(id))[0].before).toMatchObject([{ value: 31, height: { height_cm: 160 } }]);
    const read = (await readOtherRawFacts(as('coach', GYM, account), id))!;
    expect(read.heights).toBe('HEIGHT_NOT_PERMITTED');
    expect(read.pieces[0].test_days).toMatchObject({ state: 'read', tests: [{ before: [{ value: 31, height: null }] }] });
    expect(JSON.stringify(read)).not.toContain('160');
  });
});

describe('the load with check-in flags', () => {
  const loadOf = async (id: string) => (await pieceOf(id)).load;

  test('for one record, its weeks and the readings route\'s beside it say the same (8304862796)', async () => {
    await ratifyLearningPolicy({
      organizationId: GYM, kind: 'observer_calibration', parameters: APPROVED_OBSERVER_CALIBRATION_V1,
      citations: APPROVED_CITATIONS_V1.observer_calibration, ratifiedByAccountId: `acct-${GYM}-office`, ratifiedByRole: 'organization_admin',
    });
    const observe = (athleteId: string, day: string, coach: string, polarity = 'occurrence') => insert('behaviour_observations', {
      organization_id: GYM, athlete_id: athleteId, behaviour_key: KEY, episode_id: `attempt:${athleteId}-${day}`, session_key: `run:${athleteId}-${day}`,
      task_context_key: 'context:mitts', task_constraint: 'controlled', polarity, attribution_target: 'athlete', attribution_certainty: 'probable',
      source_type: 'coach_tag', source_quality: 'moderate', observer_account_id: coach, author_role: 'coach', observed_at: at(day, '15:00:00'),
    });
    // Two coaches who mark a teammate's chances alike every week: the readings route counts their reports.
    for (let week = 0; week < 40; week += 1) {
      for (const coach of ['acct-rf-a', 'acct-rf-b']) await observe(TEAMMATE, addDays('2025-10-06', week * 7), coach, week % 3 === 0 ? 'counterexample' : 'occurrence');
    }
    const id = await athlete();
    const last = '2026-03-22';
    // Five readings each side of the work, over three whole weeks, which is when that route gives a load; and a second piece that ends there.
    for (const day of ['2026-03-02', '2026-03-04', '2026-03-06', '2026-03-08', '2026-03-10', '2026-03-16', '2026-03-17', '2026-03-18', '2026-03-20', last]) await observe(id, day, 'acct-rf-a');
    await work(id, ['2026-03-12'], { option_kind: 'drill', option_lineage_id: 'lin', option_version: 1, option_demand_level: 'B', option_recorded_on: '2026-03-01' });
    const ending = await work(id, [last], { protocol_id: await protocol(OTHER_KEY) });
    for (let day = '2026-03-02'; day <= last; day = addDays(day, 2)) await session(id, day);
    const both = async () => {
      const beside = await readWorkReadings(GYM, id, { behaviourKey: KEY });
      const costs = beside?.state === 'read' && beside.targets[0].state === 'read' ? beside.targets[0].pieces[0].costs.load : null;
      const mine = (await answer(id)).pieces.find((piece) => piece.execution_id === ending)!.load;
      if (mine.state !== 'read' || costs === null) throw new Error('expected both to be read');
      return { costs, mine: mine.weeks.slice(0, 3) };
    };
    const sayingOf = ({ from_day: fromDay, to_day: toDay, attended, rated, status }: Record<string, unknown>) => ({ fromDay, toDay, attended, rated, status });
    const rated = await both();
    expect(rated.costs).toMatchObject({ known: true, value: rated.mine.reduce((sum, week) => sum + week.load!, 0), weeks: rated.mine.map(sayingOf) });
    expect(rated.costs).toMatchObject({ value: 11 * 360 });
    await session(id, '2026-03-11', false);
    const unrated = await both();
    expect(unrated.costs).toMatchObject({ known: false, reason: 'WEEK_NOT_FULLY_RATED', weeks: unrated.mine.map(sayingOf) });
    expect(unrated.mine.map((week) => week.load === null)).toEqual([false, true, false]);
  });

  test('only this athlete\'s sessions and check-ins, in this gym, are in its weeks, and a session with no rating leaves its week without a load', async () => {
    const id = await athlete();
    const last = '2026-03-25';
    await work(id, ['2026-03-12', last]);
    for (let day = '2026-02-20'; day <= last; day = addDays(day, 2)) await session(id, day, day !== '2026-02-24');
    for (const over of [{ athlete_id: TEAMMATE }, { organization_id: OTHER_GYM }]) {
      await session(id, last, true, over);
      await session(id, last, false, { ...over, completed_flag: false });
    }
    await checkIn(TEAMMATE, last, 1, 5);
    const fact = await loadOf(id);
    if (fact.state !== 'read') throw new Error(`expected a reading, got ${JSON.stringify(fact)}`);
    expect(fact.weeks.map((week) => [week.from_day, week.attended, week.rated, week.load])).toEqual([
      ['2026-03-19', 3, 3, 1080], ['2026-03-12', 4, 4, 1440], ['2026-03-05', 3, 3, 1080], ['2026-02-26', 4, 4, 1440], ['2026-02-19', 3, 2, null],
    ]);
    expect(fact.check_ins).toMatchObject([{ recent: { count: 0 } }, { recent: { count: 0 } }]);
    expect(fact.work_began_before_weeks).toBeNull();
  });

  test('a session still open on the last day, and a last day that has not ended, are said by their codes', async () => {
    const [open, running] = [await athlete(), await athlete()];
    await work(open, ['2026-03-12']);
    await session(open, '2026-03-12', false, { completed_flag: false });
    expect(await loadOf(open)).toEqual({ state: 'not_stated', reasons: ['SESSION_OPEN'] });
    // One left open on an earlier day is none of the last day's.
    await work(open, ['2026-03-13']);
    await session(open, '2026-03-13');
    expect((await answer(open)).pieces[0].load).toMatchObject({ state: 'read', last_session_day: '2026-03-13' });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    await work(running, [today]);
    await session(running, today);
    expect(await loadOf(running)).toEqual({ state: 'not_stated', reasons: ['DAY_NOT_ENDED'] });
  });

  test('work longer than the five weeks says so, and two pieces that end on two days each read their own weeks', async () => {
    const id = await athlete();
    await work(id, ['2026-01-05', '2026-03-14']);
    await work(id, ['2026-03-21']);
    await session(id, '2026-03-14');
    await session(id, '2026-03-21');
    const { pieces } = await answer(id);
    expect(pieces.map(({ load }) => load)).toMatchObject([
      { last_session_day: '2026-03-21', work_began_before_weeks: null, weeks: [{ to_day: '2026-03-21', attended: 1 }, { to_day: '2026-03-14', attended: 1 }, {}, {}, {}] },
      { last_session_day: '2026-03-14', work_began_before_weeks: { first_session_day: '2026-01-05', first_week_day: '2026-02-08' }, weeks: [{ to_day: '2026-03-14', attended: 1 }, {}, {}, {}, {}] },
    ]);
  });
});

describe('cost', () => {
  test.each([10, 50])('%i pieces, each with its own last day, a year of sessions, check-ins, saves and results: the read\'s time', async (count) => {
    const id = await athlete();
    for (let day = '2025-03-01'; day < '2026-03-01'; day = addDays(day, 2)) {
      await session(id, day);
      await checkIn(id, day, 4, 3);
      await save(id, day, { tier: 'emerging' });
      await result(id, day, JUMP, { value: 30, unit: 'cm' });
    }
    for (let index = 0; index < count; index += 1) await work(id, [addDays('2025-04-01', index * 6), addDays('2025-04-03', index * 6)]);
    const principal = as('coach');
    const runs: number[] = [];
    for (let run = 0; run < 3; run += 1) {
      const began = performance.now();
      const read = await readOtherRawFacts(principal, id);
      runs.push(performance.now() - began);
      expect(read!.pieces).toHaveLength(count);
      for (const piece of read!.pieces) expect(piece).toMatchObject({ tier: { state: 'stated' }, test_days: { state: 'read' }, load: { state: 'read' } });
    }
    process.stdout.write(`OTHER_RAW_FACTS_${count}_PIECES_MS ${runs.map((ms) => ms.toFixed(0)).join(' ')}\n`);
  });
});
