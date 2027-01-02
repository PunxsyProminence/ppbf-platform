/**
 * "Readings around each piece of work" (ALGO-IMPROVE slice 8) against real PostgreSQL: GET /api/pilot/progression/work-readings
 * with the real access check, reads and engines over the full schema. Only the sign-in is stubbed.
 *
 *   - design 7.2's refusals that need a database: a deleted athlete, a coach of another gym, another gym's gap named by its
 *     id, and a gap of another athlete;
 *   - the accepted row (App Overwatch 8281330162): an execution whose decision an accepted draft outcome names, read by rule 2;
 *   - corrected work: only the standing version, with its sessions carried over;
 *   - a gap with no target is "not measured"; a rule 7 gap's energy is work that cannot be identified;
 *   - the gym's reports judge the coach pairs, and no other athlete's row or id reaches the answer or a log;
 *   - how long the read takes for ten pieces of work on one target (8281437526).
 *
 * Disposable, local-only embedded Postgres. It NEVER connects to production or staging. Every id and reading is made up.
 */

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<Record<string, unknown>>;

jest.mock('./http', () => ({ ...jest.requireActual('./http'), requirePrincipal: jest.fn() }));

import { NextRequest } from 'next/server';

import { GET } from '../../../app/api/pilot/progression/work-readings/route';
import { parseInstantAsGymTime } from '../../lib/gymTime';
import type { PilotPrincipal } from './auth';
import { closePool } from './db';
import { requirePrincipal } from './http';
import { readWorkReadings } from './improvementWorkReadingsLoader';
import { ratifyLearningPolicy } from './learningPolicies';
import { APPROVED_CITATIONS_V1, APPROVED_OBSERVER_CALIBRATION_V1 } from './learningPolicyApprovedV1';

jest.setTimeout(300_000);

const DATA_DIR = path.join(os.tmpdir(), `ppbf-work-readings-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_work_readings';

const GYM = 'org-wr-a';
const OTHER_GYM = 'org-wr-b';
const KEY = 'steps_out_after_the_cross';
const ATHLETE = 'ath-wr-1';
const TEAMMATE = 'ath-wr-teammate';
const TEN = 'ath-wr-ten';
const GONE = 'ath-wr-gone';
const ELSEWHERE = 'ath-wr-elsewhere';
const COACH = (org: string) => `acct-${org}-coach`;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : null;
      server.close(() => (port ? resolve(port) : reject(new Error('Could not determine a free port'))));
    });
  });
}

const connectionStringFor = (database: string) => `postgres://postgres:postgres@localhost:${PG_PORT}/${database}`;

function as(role: string, organizationId = GYM): void {
  (requirePrincipal as jest.Mock).mockResolvedValue({
    accountId: COACH(organizationId), role, organizationId, athleteId: null, sessionToken: 'token', authProvider: 'microsoft',
  } as PilotPrincipal);
}

const get = (search: string) => GET(new NextRequest(`http://localhost/api/pilot/progression/work-readings${search}`));

const addDays = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

let pairs = 0;
/** One coach's report of one chance, at 15:00 on the gym's clock. */
async function observe(athlete: string, day: string, coach: string, session: string, chance: string, polarity: string, setting = 'context:mitts', quality = 'moderate'): Promise<void> {
  await db.query(
    `insert into pilot.behaviour_observations
       (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint, polarity,
        attribution_target, attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at)
     values ($1, $2, $3, $4, $5, $9, 'controlled', $6, 'athlete', 'probable', 'coach_tag', $10, $7, 'coach', $8)`,
    [GYM, athlete, KEY, `attempt:${chance}`, `run:${session}`, polarity, coach, parseInstantAsGymTime(`${day}T15:00:00`)!.toISOString(), setting, quality],
  );
}

/** The teammate's session that coach-a and coach-b both coded alike: they are checked together. */
async function pairedSession(day: string): Promise<void> {
  pairs += 1;
  const polarity = pairs % 3 === 0 ? 'counterexample' : 'occurrence';
  for (const coach of ['acct-wr-coach-a', 'acct-wr-coach-b']) await observe(TEAMMATE, day, coach, `pair-${day}`, `pair-${day}`, polarity);
}

async function reading(athlete: string, day: string, polarity = 'occurrence'): Promise<void> {
  await observe(athlete, day, 'acct-wr-coach-a', `${athlete}-${day}`, `${athlete}-${day}`, polarity);
}

async function athlete(org: string, id: string, deleted = false): Promise<void> {
  await db.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
       active_flag, coach_id, created_at, updated_at, deleted_at)
     values ($1, $2, 'Made Up', '2010-05-06', 'fly', 'active', 'contact', true, $3, now(), now(), $4)`,
    [org, id, COACH(org), deleted ? new Date() : null],
  );
}

async function gap(org: string, athleteId: string, gapId: string, detectedFrom = 'coach', data: Record<string, unknown> = {}): Promise<void> {
  await db.query(
    `insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from, detection_data)
     values ($1, $2, $3, $4, 'technique', 'Made-up gap', $5, $6::jsonb)`,
    [gapId, org, athleteId, COACH(org), detectedFrom, JSON.stringify(data)],
  );
}

async function decision(athleteId: string): Promise<string> {
  const { rows } = await db.query(
    `insert into pilot.shadow_decisions (organization_id, athlete_id, decision_text, expected_outcome, decided_by_account_id, decided_by_role)
     values ($1, $2, 'Made-up decision', 'Made-up outcome', $3, 'coach') returning decision_id::text`, [GYM, athleteId, COACH(GYM)],
  );
  return rows[0].decision_id;
}

const LIMITS = {
  heat_exposure_minutes_per_session: 'not_set', weight_cut_max_percent_body_weight: 'not_set', supervision: 'not_set',
  highest_allowed_stage: 'not_set', max_hard_open_sessions_per_7_days: 'not_set',
};

/**
 * An asked draft on the behaviour for this gap, and, when `accepted`, its accepted outcome for that decision. The guard dates
 * every row today, so a past row is written with the guard off, its days set as the guard would have set them.
 */
async function draft(athleteId: string, gapId: string | null, days: { asked: string; chosen: string }, accepted?: { decision: string; on: string; version?: number }): Promise<void> {
  const insert = async (row: Record<string, unknown>) => {
    await db.query('begin');
    await db.query(`set local session_replication_role = 'replica'`);
    await db.query(
      'insert into pilot.improvement_drafts select * from jsonb_populate_record(null::pilot.improvement_drafts, $1::jsonb)', [JSON.stringify(row)],
    );
    await db.query('commit');
  };
  const draftId = randomUUID();
  await insert({
    organization_id: GYM, row_id: draftId, draft_id: draftId, row_kind: 'asked', athlete_id: athleteId, created_by_account_id: COACH(GYM),
    limit_rows: LIMITS, target_kind: 'behaviour', behaviour_key: KEY, gap_id: gapId, asked_on: days.asked, target_chosen_on: days.chosen,
    created_at: parseInstantAsGymTime(`${days.asked}T12:00:00`)!.toISOString(),
    algorithm_version: 'improve-fixture-1', ordering: 'unordered', list: { options: [] },
  });
  if (!accepted) return;
  await insert({
    organization_id: GYM, row_id: randomUUID(), draft_id: draftId, row_kind: 'outcome', athlete_id: athleteId, created_by_account_id: COACH(GYM),
    limit_rows: LIMITS, outcome: 'accepted', option_kind: 'drill', option_lineage: 'lin-slip', option_version: accepted.version ?? 1,
    option_demand_level: 'B', option_contact_level: 'none', option_from_full_list: false, confirmations: [], without_7_day_number: false,
    decided_on: accepted.on, decision_id: accepted.decision, created_at: parseInstantAsGymTime(`${accepted.on}T12:00:00`)!.toISOString(),
  });
}

/** A piece of work on the behaviour: drill lin-slip v1 at B, recorded on `recorded`, delivered on `days`. */
async function work(athleteId: string, id: string, days: string[], recorded: string, options: { decision?: string; corrects?: string; trained?: string } = {}): Promise<void> {
  if (options.corrects) {
    await db.query(`update pilot.intervention_executions set status = 'superseded' where organization_id = $1 and execution_id = $2`, [GYM, options.corrects]);
  }
  await db.query(
    `insert into pilot.intervention_executions
       (organization_id, execution_id, lineage_id, version, supersedes_execution_id, athlete_id, decision_id, protocol_id, protocol_version,
        recorded_by_account_id, actual_start, status, adherence, deviations, stop_change_reason, correction_reason,
        option_kind, option_lineage_id, option_version, option_demand_level, option_recorded_on, delivered_session_days, trained_task_context_key)
     values ($1, $2, $3, $4, $5, $6, $7::uuid, 'pro-wr', 1, $8, $9, 'completed', 'delivered_as_planned', '', '', $10,
             'drill', 'lin-slip', 1, 'B', $11, $12::date[], $13)`,
    [GYM, id, options.corrects ?? id, options.corrects ? 2 : 1, options.corrects ?? null, athleteId, options.decision ?? null, COACH(GYM),
      parseInstantAsGymTime(`${days[0]}T16:00:00`)!.toISOString(), options.corrects ? 'Made-up correction' : '', recorded, days, options.trained ?? null],
  );
}

const BEFORE = ['2026-03-02', '2026-03-04', '2026-03-06', '2026-03-08', '2026-03-10'];
const AFTER = ['2026-03-16', '2026-03-18', '2026-03-20', '2026-03-22', '2026-03-24'];

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => { stderrOutput += chunk.toString(); });
  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => { rl.close(); reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`)); }, 120_000);
    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) { clearTimeout(timeout); rl.close(); resolve(); }
    });
    serverProcess.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`)); });
  });
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`create database ${DATABASE_NAME}`);
  await admin.end();
  db = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>)(db, { infraDir: INFRA_DIR });

  for (const org of [GYM, OTHER_GYM]) {
    await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
    for (const [account, role] of [[COACH(org), 'coach'], [`acct-${org}-organization_admin`, 'organization_admin']]) {
      await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
      await db.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`, [account, org, role]);
    }
    await db.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id, improvement_direction)
       values ($1, $2, 'Steps out after the cross', 'SK-JAB-01', $3, 'decrease')`, [org, KEY, COACH(org)],
    );
  }
  for (const coach of ['acct-wr-coach-a', 'acct-wr-coach-b']) {
    await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`, [coach, GYM]);
    await db.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [coach, GYM]);
  }
  await db.query(
    `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
     values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`, [GYM],
  );
  await db.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, version, name, category, target_behavior, purpose, standard_setup, execution,
        what_good_looks_like, what_bad_looks_like, contact_level, skill_id)
     values ($1, 'drl-slip', 'lin-slip', 1, 'Slip and return', 'technical', 'b', 'p', 's', 'e', 'g', 'bad', 'none', 'SK-JAB-01')`, [GYM],
  );
  await db.query(
    `insert into pilot.drill_scale_levels (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description)
     values ($1, 'drl-slip-B', 'drl-slip', 'B', true, 'Made-up demand')`, [GYM],
  );
  await db.query(
    `insert into pilot.intervention_protocols
       (organization_id, protocol_id, lineage_id, version, status, title, target_problem, hypothesis, intervention_description,
        expected_outcome, created_by_account_id, behaviour_key)
     values ($1, 'pro-wr', 'pro-wr', 1, 'active', 'Made-up protocol', 'P.', 'H.', 'I.', 'E.', $2, $3)`, [GYM, COACH(GYM), KEY],
  );
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(DATABASE_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  await ratifyLearningPolicy({
    organizationId: GYM, kind: 'observer_calibration', parameters: APPROVED_OBSERVER_CALIBRATION_V1,
    citations: APPROVED_CITATIONS_V1.observer_calibration, ratifiedByAccountId: `acct-${GYM}-organization_admin`, ratifiedByRole: 'organization_admin',
  });

  for (const id of [ATHLETE, TEAMMATE, TEN]) await athlete(GYM, id);
  await athlete(GYM, GONE, true);
  await athlete(OTHER_GYM, ELSEWHERE);
  // Coach-a and coach-b code a teammate's session together every week, on days none of these athletes has one.
  for (let week = 0; week < 40; week += 1) await pairedSession(addDays('2025-10-05', week * 7 + 1));

  // ATHLETE: one piece of work, accepted through "Show options" on 03-01 and then corrected, with five readings each side.
  for (const [index, day] of [...BEFORE, ...AFTER].entries()) await reading(ATHLETE, day, index % 2 ? 'occurrence' : 'counterexample');
  const decided = await decision(ATHLETE);
  await gap(GYM, ATHLETE, 'gap-wr-1');
  await draft(ATHLETE, 'gap-wr-1', { asked: '2026-03-01', chosen: '2026-03-01' }, { decision: decided, on: '2026-03-01' });
  await work(ATHLETE, 'exe-wr-1', ['2026-03-12'], '2026-03-01', { decision: decided, trained: 'context:drill_assignment' });
  await work(ATHLETE, 'exe-wr-1b', ['2026-03-12', '2026-03-14'], '2026-03-01', { decision: decided, corrects: 'exe-wr-1', trained: 'context:drill_assignment' });
  // A coach in no checked pair sees the wanted side in another setting two days after the work: it does not count, so it is
  // no sighting either.
  await observe(ATHLETE, '2026-03-17', COACH(GYM), `${ATHLETE}-elsewhere`, `${ATHLETE}-elsewhere`, 'counterexample', 'context:open_floor');
  // A hold lifted after two days, and a restriction released on 03-09: both ended, both overlap the days read around.
  await db.query(
    `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation, placed_by_account_id, placed_by_role,
       placed_at, status, lifted_at, lifted_by_account_id)
     values ($1, 'hold-wr-0', $2, 'all_training', 'fatigue', 'Made-up explanation', $3, 'coach', '2026-03-05T15:00:00Z', 'lifted', '2026-03-07T15:00:00Z', $3)`,
    [GYM, ATHLETE, COACH(GYM)],
  );
  await db.query(
    `insert into pilot.medical_restrictions (organization_id, restriction_id, athlete_id, source, loss_of_consciousness, start_date, minimum_end_date,
       release_signed_on, release_recorded_by_account_id, release_recorded_by_role, release_recorded_at, recorded_by_account_id, recorded_by_role)
     values ($1, gen_random_uuid(), $2, 'other', 'none', '2026-03-01', '2026-03-03', '2026-03-09', $3, 'coach', now(), $3, 'coach'),
            ($1, gen_random_uuid(), $2, 'other', 'none', '2026-03-10', '2026-03-13', '2026-03-11', $3, 'coach', now(), $3, 'coach')`,
    [GYM, ATHLETE, COACH(GYM)],
  );
  await db.query(
    `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, reason_text, athlete_explanation, placed_by_account_id, placed_by_role, placed_at)
     values ($1, 'hold-wr-1', $2, 'contact_only', 'medical', 'Private reason words', 'Private explanation words', $3, 'coach', '2026-03-19T15:00:00Z')`,
    [GYM, ATHLETE, COACH(GYM)],
  );
  await db.query(
    `insert into pilot.medical_restrictions (organization_id, restriction_id, athlete_id, source, loss_of_consciousness, start_date, minimum_end_date, note, recorded_by_account_id, recorded_by_role)
     values ($1, gen_random_uuid(), $2, 'training_knockout_or_concussion', 'under_1_min', '2026-03-23', '2026-04-20', 'Private medical words', $3, 'coach')`,
    [GYM, ATHLETE, COACH(GYM)],
  );
  // A gap raised by a rule on energy, and one with no target at all.
  await gap(GYM, ATHLETE, 'gap-wr-energy', 'deterministic_rule:load_up_wellness_down', { energy_recent_avg: 2.5, evaluated_on: '2026-03-10' });
  await gap(GYM, ATHLETE, 'gap-wr-none');
  await gap(GYM, TEAMMATE, 'gap-wr-teammate');
  await gap(GYM, GONE, 'gap-wr-gone');
  await gap(OTHER_GYM, ELSEWHERE, 'gap-wr-elsewhere');
});

afterAll(async () => {
  await closePool().catch(() => undefined);
  await db?.end().catch(() => undefined);
  if (serverProcess && serverProcess.exitCode === null) {
    const exited = new Promise((resolve) => serverProcess.once('exit', resolve));
    serverProcess.kill('SIGTERM');
    await exited;
  }
});

beforeEach(() => as('coach'));

async function answer(search: string) {
  const response = await get(search);
  expect(response.status).toBe(200);
  return response.json();
}

describe('the refusals that need a database (design 7.2)', () => {
  test.each([
    ['a deleted athlete', `?athlete_id=${GONE}&gap_id=gap-wr-gone`],
    ['another gym\'s gap named by its id', `?athlete_id=${ELSEWHERE}&gap_id=gap-wr-elsewhere`],
    ['a gap of another athlete', `?athlete_id=${ATHLETE}&gap_id=gap-wr-teammate`],
    ['an athlete of another gym asked by target', `?athlete_id=${ELSEWHERE}&behaviour_key=${KEY}`],
    ['a behaviour this gym does not have', `?athlete_id=${ATHLETE}&behaviour_key=no_such_behaviour`],
  ])('%s is the plain 404', async (_name, search) => {
    const response = await get(search);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Not found' });
  });

  test('a coach of another gym gets the same 404 for this gym\'s gap', async () => {
    as('coach', OTHER_GYM);
    expect((await get(`?athlete_id=${ATHLETE}&gap_id=gap-wr-1`)).status).toBe(404);
  });

  test('the read itself answers nothing for a deleted athlete or another gym\'s, behind the reach check', async () => {
    expect(await readWorkReadings(GYM, GONE, { behaviourKey: KEY })).toBeNull();
    expect(await readWorkReadings(GYM, ELSEWHERE, { behaviourKey: KEY })).toBeNull();
    expect(await readWorkReadings(GYM, ATHLETE, { behaviourKey: KEY })).toMatchObject({ state: 'read' });
  });

  test('an organization admin of the gym may read it', async () => {
    as('organization_admin');
    expect((await get(`?athlete_id=${ATHLETE}&gap_id=gap-wr-1`)).status).toBe(200);
  });
});

describe('the read', () => {
  test('the accepted row counts by rule 2, and only the standing version of corrected work is listed, its sessions carried over', async () => {
    const read = await answer(`?athlete_id=${ATHLETE}&gap_id=gap-wr-1`);
    expect(read.state).toBe('read');
    const [target] = read.targets;
    expect(target).toMatchObject({ target: { kind: 'behaviour', behaviour_key: KEY }, state: 'read', check_in_force: true, removed_by_rule_4: 0 });
    expect(target.pieces).toHaveLength(1);
    const [piece] = target.pieces;
    expect(piece).toMatchObject({
      execution_id: 'exe-wr-1b', chosen_through_options: true, usable: true, reasons: [], session_days: ['2026-03-12', '2026-03-14'],
      option: { kind: 'drill', lineage: 'lin-slip', version: 1, demand_level: 'B', name: 'Slip and return' },
    });
    expect(piece.before.map((each: { day: string }) => each.day)).toEqual(BEFORE);
    expect(piece.after.map((each: { day: string }) => each.day)).toEqual(AFTER);
    expect(piece.costs.sessions).toEqual({ known: true, value: 2 });
    // Kind and days only: no reason, explanation, note or source.
    expect(piece.holds).toEqual([{ kind: 'all_training', from_day: '2026-03-05', to_day: '2026-03-07' }, { kind: 'contact_only', from_day: '2026-03-19', to_day: null }]);
    // Released on 03-09, past its minimum end: in force to the day before. Released on 03-11, before its minimum end of 03-13:
    // in force to that end.
    expect(piece.restrictions).toEqual([
      { from_day: '2026-03-01', to_day: '2026-03-08' }, { from_day: '2026-03-10', to_day: '2026-03-13' }, { from_day: '2026-03-23', to_day: null },
    ]);
    // The setting reads only the reports that count: the unchecked coach's on 03-17 is listed, and is no sighting.
    expect(piece.setting).toMatchObject({ standing: 'not_known' });
    expect(piece.sessions_without_reading).toEqual([{ days: ['2026-03-17'], phase: 'after', reasons: ['COACHES_NOT_CHECKED'] }]);
    expect(JSON.stringify(read)).not.toMatch(/Private|medical|concussion|under_1_min|change|average|rate/i);
  });

  test('an acceptance of another option version is read as hand-picked', async () => {
    const decided = await decision(TEN);
    await draft(TEN, null, { asked: '2026-03-01', chosen: '2026-03-01' }, { decision: decided, on: '2026-03-01', version: 2 });
    await work(TEN, 'exe-wr-ten-0', ['2026-03-12'], '2026-03-01', { decision: decided });
    const read = await answer(`?athlete_id=${TEN}&behaviour_key=${KEY}`);
    expect(read.targets[0].pieces[0]).toMatchObject({ execution_id: 'exe-wr-ten-0', chosen_through_options: false });
  });

  test('a confounded review on an earlier version of the work removes it by rule 4', async () => {
    const CONFOUNDED = 'ath-wr-confounded';
    await athlete(GYM, CONFOUNDED);
    for (const day of [...BEFORE, ...AFTER]) await reading(CONFOUNDED, day);
    await work(CONFOUNDED, 'exe-wr-conf', ['2026-03-12', '2026-03-14'], '2026-03-01');
    await db.query(
      `insert into pilot.intervention_outcome_reviews
         (organization_id, review_id, execution_id, performance_result, performance_notes, hypothesis_result, learning_signal, reviewed_by_account_id)
       values ($1, 'rev-wr-conf', 'exe-wr-conf', 'mixed', 'Made-up note', 'confounded', 'unresolved', $2)`, [GYM, COACH(GYM)],
    );
    await work(CONFOUNDED, 'exe-wr-conf-2', ['2026-03-12', '2026-03-14'], '2026-03-01', { corrects: 'exe-wr-conf' });
    const [target] = (await answer(`?athlete_id=${CONFOUNDED}&behaviour_key=${KEY}`)).targets;
    expect(target.pieces.map((piece: { execution_id: string; reasons: string[] }) => [piece.execution_id, piece.reasons])).toEqual([['exe-wr-conf-2', ['CONFOUNDED']]]);
    expect(target.removed_by_rule_4).toBe(1);
  });

  test('the reports are read as the lesson path reads them: a failed capture that names a report takes nothing away', async () => {
    const FAILED = 'ath-wr-failed';
    await athlete(GYM, FAILED);
    for (const day of [...BEFORE, ...AFTER]) await reading(FAILED, day);
    await work(FAILED, 'exe-wr-failed', ['2026-03-12', '2026-03-14'], '2026-03-01');
    await db.query(
      `insert into pilot.behaviour_observations
         (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint, polarity, attribution_target,
          attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at, supersedes_observation_id)
       select organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint, polarity, attribution_target,
              attribution_certainty, source_type, 'failed', observer_account_id, author_role, observed_at, observation_id
         from pilot.behaviour_observations where organization_id = $1 and athlete_id = $2 and session_key = $3`,
      [GYM, FAILED, `run:${FAILED}-${BEFORE[2]}`],
    );
    const [piece] = (await answer(`?athlete_id=${FAILED}&behaviour_key=${KEY}`)).targets[0].pieces;
    expect(piece.before.map((each: { day: string }) => each.day)).toEqual(BEFORE);
    expect(piece).toMatchObject({ usable: true, reasons: [] });
  });

  test('a session on two days gives no setting sighting through the route, and is listed with both days (8284867659 point 1)', async () => {
    const SPLIT = 'ath-wr-split';
    await athlete(GYM, SPLIT);
    for (const day of [...BEFORE, ...AFTER]) await reading(SPLIT, day);
    await work(SPLIT, 'exe-wr-split', ['2026-03-12', '2026-03-14'], '2026-03-01', { trained: 'context:drill_assignment' });
    // A checked coach sees the wanted side in Open floor on 03-17; a coach in no checked pair files the same session on 03-21.
    await observe(SPLIT, '2026-03-17', 'acct-wr-coach-a', `${SPLIT}-two`, `${SPLIT}-two-1`, 'counterexample', 'context:open_floor');
    await observe(SPLIT, '2026-03-21', COACH(GYM), `${SPLIT}-two`, `${SPLIT}-two-2`, 'occurrence', 'context:drill_assignment');
    const [piece] = (await answer(`?athlete_id=${SPLIT}&behaviour_key=${KEY}`)).targets[0].pieces;
    expect(piece.reasons).toContain('SESSION_ON_TWO_DAYS');
    expect(piece.setting.standing).toBe('not_known');
    expect(piece.setting.reasons).toContain('SESSION_ON_TWO_DAYS');
    expect(piece.sessions_without_reading).toContainEqual({ days: ['2026-03-17', '2026-03-21'], phase: 'after', reasons: ['ON_TWO_DAYS'] });
  });

  test('a session whose only report is a failed capture is listed with its day and its own code (8284867659 point 2)', async () => {
    const CAPTURE = 'ath-wr-capture';
    await athlete(GYM, CAPTURE);
    for (const day of [...BEFORE, ...AFTER]) await reading(CAPTURE, day);
    await work(CAPTURE, 'exe-wr-capture', ['2026-03-12', '2026-03-14'], '2026-03-01');
    await observe(CAPTURE, '2026-03-09', 'acct-wr-coach-a', `${CAPTURE}-failed`, `${CAPTURE}-failed`, 'occurrence', 'context:mitts', 'failed');
    const [piece] = (await answer(`?athlete_id=${CAPTURE}&behaviour_key=${KEY}`)).targets[0].pieces;
    expect(piece).toMatchObject({ usable: true, reasons: [] });
    expect(piece.before.map((each: { day: string }) => each.day)).toEqual(BEFORE);
    expect(piece.sessions_without_reading).toEqual([{ days: ['2026-03-09'], phase: 'before', reasons: ['CAPTURE_FAILED'] }]);
  });

  test('the target says whether the gym\'s check is in force: the other gym has none (8284867659 point 4)', async () => {
    as('coach', OTHER_GYM);
    expect(await answer(`?athlete_id=${ELSEWHERE}&behaviour_key=${KEY}`)).toEqual({
      state: 'read', targets: [{ target: { kind: 'behaviour', behaviour_key: KEY }, state: 'read', check_in_force: false, pieces: [], removed_by_rule_4: 0 }],
    });
  });

  describe('practice only is said only where no report, counted or not, shows the wanted side elsewhere (8285340808)', () => {
    // Every reading in the trained setting, the wanted side (less often: a counterexample) in the window after the work.
    async function practised(id: string): Promise<void> {
      await athlete(GYM, id);
      for (const day of [...BEFORE, ...AFTER]) await observe(id, day, 'acct-wr-coach-a', `${id}-${day}`, `${id}-${day}`, 'counterexample', 'context:drill_assignment');
      await work(id, `exe-${id}`, ['2026-03-12', '2026-03-14'], '2026-03-01', { trained: 'context:drill_assignment' });
    }
    const settingOf = async (id: string) => (await answer(`?athlete_id=${id}&behaviour_key=${KEY}`)).targets[0].pieces[0].setting;

    test('only a coach in no checked pair sees it in Open floor: practice only before, not known after', async () => {
      const ALONE = 'ath-wr-alone';
      await practised(ALONE);
      expect(await settingOf(ALONE)).toEqual({ standing: 'practice_only' });
      await observe(ALONE, '2026-03-17', COACH(GYM), `${ALONE}-open`, `${ALONE}-open`, 'counterexample', 'context:open_floor');
      expect(await settingOf(ALONE)).toEqual({ standing: 'not_known', reasons: ['NOT_COUNTED_DIFFER'] });
    });

    test('a checked coach and a new coach both see it there on one chance: the attempt is held, and the standing is not known', async () => {
      const HELD = 'ath-wr-held';
      await practised(HELD);
      for (const coach of ['acct-wr-coach-a', COACH(GYM)]) await observe(HELD, '2026-03-17', coach, `${HELD}-open`, `${HELD}-open`, 'counterexample', 'context:open_floor');
      const [piece] = (await answer(`?athlete_id=${HELD}&behaviour_key=${KEY}`)).targets[0].pieces;
      expect(piece.sessions_without_reading).toEqual([{ days: ['2026-03-17'], phase: 'after', reasons: ['ATTEMPT_HELD', 'COACHES_NOT_CHECKED'] }]);
      expect(piece.setting).toEqual({ standing: 'not_known', reasons: ['NOT_COUNTED_DIFFER'] });
    });
  });

  test('an unreadable target says so too: a session keyed to a day that does not exist, in the gym with no check', async () => {
    const BAD = 'ath-wr-bad-day';
    await athlete(OTHER_GYM, BAD);
    await db.query(
      `insert into pilot.behaviour_observations
         (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint, polarity,
          attribution_target, attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at)
       values ($1, $2, $3, 'attempt:bad-day', 'day:2026-02-30', 'context:mitts', 'controlled', 'occurrence', 'athlete', 'probable', 'coach_tag', 'moderate', $4, 'coach', $5)`,
      [OTHER_GYM, BAD, KEY, COACH(OTHER_GYM), parseInstantAsGymTime('2026-03-02T15:00:00')!.toISOString()],
    );
    as('coach', OTHER_GYM);
    expect(await answer(`?athlete_id=${BAD}&behaviour_key=${KEY}`)).toEqual({
      state: 'read', targets: [{ target: { kind: 'behaviour', behaviour_key: KEY }, state: 'unreadable', check_in_force: false, reasons: ['UNREADABLE_DAY'] }],
    });
  });

  test('a gap with no target is not measured by the app; a rule gap on energy is work that cannot be identified', async () => {
    expect(await answer(`?athlete_id=${ATHLETE}&gap_id=gap-wr-none`)).toEqual({ state: 'not_measured' });
    expect(await answer(`?athlete_id=${ATHLETE}&gap_id=gap-wr-energy`)).toEqual({
      state: 'read', targets: [{ target: { kind: 'energy' }, state: 'work_not_identified' }],
    });
  });

  test('the teammate\'s reports judge the coaches, and no row or id of theirs reaches the answer or a log', async () => {
    const logged: unknown[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => jest.spyOn(console, method).mockImplementation((...args) => { logged.push(args); }));
    try {
      const read = await answer(`?athlete_id=${ATHLETE}&gap_id=gap-wr-1`);
      const { rows } = await db.query(`select observation_id::text from pilot.behaviour_observations where athlete_id = $1`, [TEAMMATE]);
      // Only the teammate's sessions check coach-a, so the piece counts because of them.
      expect(read.targets[0].pieces[0].usable).toBe(true);
      const text = JSON.stringify(read);
      expect(text).not.toContain(TEAMMATE);
      expect(text).not.toContain('pair-');
      for (const row of rows) expect(text).not.toContain(row.observation_id);
      expect(JSON.stringify(logged)).not.toContain(TEAMMATE);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe('cost (8281437526)', () => {
  test('ten pieces of work on one target: the read\'s time', async () => {
    // Ten pieces, each with five readings before and five after, one week apart from the next.
    for (let index = 0; index < 10; index += 1) {
      const start = addDays('2026-04-06', index * 28);
      for (let day = 0; day < 10; day += 2) await reading(TEN, addDays(start, day));
      for (let day = 14; day < 24; day += 2) await reading(TEN, addDays(start, day));
      await work(TEN, `exe-wr-ten-${index + 1}`, [addDays(start, 11)], addDays(start, -1));
    }
    const runs: number[] = [];
    for (let run = 0; run < 3; run += 1) {
      const began = performance.now();
      const read = await readWorkReadings(GYM, TEN, { behaviourKey: KEY });
      runs.push(performance.now() - began);
      expect(read).toMatchObject({ state: 'read', targets: [{ state: 'read' }] });
      if (read?.state === 'read' && read.targets[0].state === 'read') expect(read.targets[0].pieces).toHaveLength(11);
    }
    process.stdout.write(`WORK_READINGS_TEN_PIECES_MS ${runs.map((ms) => ms.toFixed(0)).join(' ')}\n`);
  });
});
