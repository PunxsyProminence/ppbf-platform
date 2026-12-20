// Real PostgreSQL test for the athlete's own plan read (NUTRI-2 N2-11a, lane S4n): GET /api/pilot/athlete/nutrition-plan over the coach-set targets, meal plan, sleep target and supervision
// words. requirePrincipal is faked; everything between is the shipped code and a real PostgreSQL. It never connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const client = activeClient;
    await client.query('BEGIN');
    try {
      const result = await fn({ query: (text: string, values: unknown[]) => client.query(text, values) });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }),
}));

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

import { GET as planGet } from '../../../app/api/pilot/athlete/nutrition-plan/route';
import type { PilotPrincipal } from './auth';
import type { PilotRole } from './contracts';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-nutrition-plan-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-dose';
const OTHER_ORG = 'org-dose-other';
const ATHLETE_A = 'ath-da-a';
const ATHLETE_B = 'ath-da-b';
const DELETED_ATHLETE = 'ath-da-deleted';
const RECORD_COACH_PREFIX = 'acct-da-record-coach-';
const PARENT_ACCOUNT = 'acct-da-parent';

const mockRequirePrincipal = requirePrincipal as jest.Mock;

function principal(role: PilotRole, accountId: string, organizationId = ORG, athleteId: string | null = null): PilotPrincipal {
  return { accountId, role, organizationId, athleteId, sessionToken: 'test', authProvider: 'microsoft' };
}

// A coach reaches the whole gym (issue #1480): these are not the coach of record of anyone.
const COACH = principal('coach', 'acct-da-coach');
const OTHER_COACH = principal('coach', 'acct-da-coach-2');
const ORG_ADMIN = principal('organization_admin', 'acct-da-org-admin');
const ADMIN = principal('admin', 'acct-da-admin');
const INACTIVE_COACH = principal('coach', 'acct-da-inactive-coach');
const AS_A = principal('athlete', 'acct-da-a', ORG, ATHLETE_A);
const AS_B = principal('athlete', 'acct-da-b', ORG, ATHLETE_B);
const OTHER_GYM_COACH = principal('coach', 'acct-da-other-coach', OTHER_ORG);
const OTHER_GYM_ADMIN = principal('organization_admin', 'acct-da-other-admin', OTHER_ORG);

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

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

async function addAthlete(client: Client, org: string, athleteId: string, dob: string | null = '2012-03-04', deleted = false): Promise<void> {
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at, deleted_at)
     values ($1, $2, 'Dose Athlete', $3, 'fly', 'active', 'contact', true, $4, now(), now(), $5)`,
    [org, athleteId, dob, `${RECORD_COACH_PREFIX}${org}`, deleted ? new Date() : null],
  );
}

async function useFreshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  activeClient = client;
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  for (const org of [ORG, OTHER_ORG]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [`${RECORD_COACH_PREFIX}${org}`, org],
    );
  }
  for (const [account, org, role] of [
    [COACH.accountId, ORG, 'coach'], [OTHER_COACH.accountId, ORG, 'coach'], [ORG_ADMIN.accountId, ORG, 'organization_admin'], [ADMIN.accountId, ORG, 'admin'],
    [INACTIVE_COACH.accountId, ORG, 'coach'], [OTHER_GYM_COACH.accountId, OTHER_ORG, 'coach'], [OTHER_GYM_ADMIN.accountId, OTHER_ORG, 'organization_admin'],
  ] as const) {
    await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)`,
      [account, org, role, account !== INACTIVE_COACH.accountId],
    );
  }
  await addAthlete(client, ORG, ATHLETE_A);
  await addAthlete(client, ORG, ATHLETE_B, '2008-01-01');
  await addAthlete(client, ORG, DELETED_ATHLETE, '2012-03-04', true);
  await addAthlete(client, OTHER_ORG, ATHLETE_A);
  // The athletes' own sign-in accounts: written_by reads the writer's account, so these carry the athlete id.
  for (const [account, athlete] of [[AS_A.accountId, ATHLETE_A], [AS_B.accountId, ATHLETE_B]] as const) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id) values ($1, 'athlete', $2, 'microsoft', $3)`,
      [account, ORG, athlete],
    );
  }
  // The parent is ATHLETE_A's linked guardian, so assertActorCanAccessAthlete alone would admit them: the refusal is requireRole's.
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $2, 'microsoft')`,
    [PARENT_ACCOUNT, ORG],
  );
  await client.query(
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-da-1', $2, 'Linked Guardian')`,
    [ORG, PARENT_ACCOUNT],
  );
  await client.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-da-1', $2, 'parent')`,
    [ORG, ATHLETE_A],
  );
  return client;
}


interface Answer {
  status: number;
  body: Record<string, unknown>;
  cacheControl: string | null;
}

async function answer(response: Response): Promise<Answer> {
  return { status: response.status, body: await response.json(), cacheControl: response.headers.get('cache-control') };
}


beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += chunk.toString();
  });
  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, STARTUP_TIMEOUT_MS);
    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        resolve();
      }
    });
    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres process exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
}, STARTUP_TIMEOUT_MS + 30_000);

afterEach(async () => {
  if (activeClient) {
    await activeClient.end();
    activeClient = null;
  }
  mockRequirePrincipal.mockReset();
});

afterAll(async () => {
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





const PLAN = 'http://localhost/api/pilot/athlete/nutrition-plan';
async function getAs(as: PilotPrincipal, query = ''): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  return answer(await planGet(new NextRequest(`${PLAN}${query}`)));
}

const KINDS = ['energy_kcal_day', 'protein_g_kg_day', 'carbohydrate_g_kg_day', 'fat_g_kg_day', 'fluid_ml_day'];
const addTarget = (client: Client, athlete: string, kind: string, min: number | null, max: number | null, setAt: string, org = ORG) =>
  client.query(
    `insert into pilot.athlete_nutrition_targets (organization_id, target_id, athlete_id, kind, value_min, value_max, method, source_key, reason, set_by_account_id, set_by_role, set_at)
     values ($1, gen_random_uuid()::text, $2, $3, $4, $5, 'coach_entered', 'coach', 'PRIVATE REASON', 'acct-da-coach', 'coach', $6)`,
    [org, athlete, kind, min, max, setAt],
  );
const addPlan = (client: Client, athlete: string, text: string | null, startsOn: string, endsOn: string | null, setAt: string, org = ORG) =>
  client.query(
    `insert into pilot.athlete_meal_plans (organization_id, plan_id, athlete_id, plan_text, starts_on, ends_on, set_by_account_id, set_by_role, set_at)
     values ($1, gen_random_uuid()::text, $2, $3, $4, $5, 'acct-da-coach', 'coach', $6)`,
    [org, athlete, text, startsOn, endsOn, setAt],
  );
const addSleep = (client: Client, athlete: string, min: number | null, max: number | null, setAt: string, org = ORG) =>
  client.query(
    `insert into pilot.athlete_sleep_targets (organization_id, target_id, athlete_id, min_hours, max_hours, source_key, reason, set_by_account_id, set_by_role, set_at)
     values ($1, gen_random_uuid()::text, $2, $3, $4, 'coach', 'PRIVATE REASON', 'acct-da-coach', 'coach', $5)`,
    [org, athlete, min, max, setAt],
  );
const addSupervision = (client: Client, athlete: string, text: string | null, org = ORG) =>
  client.query(
    `insert into pilot.athlete_minor_limits (organization_id, limit_id, athlete_id, limit_type, value_number, value_text, unit, note, set_by_account_id, set_by_role)
     values ($1, gen_random_uuid(), $2, 'supervision', null, $3, 'text', 'PRIVATE NOTE', 'acct-da-coach', 'coach')`,
    [org, athlete, text],
  );

describe('GET /api/pilot/athlete/nutrition-plan', () => {
  test('an athlete with nothing set gets every part null (their own age default for sleep) and nothing else', async () => {
    await useFreshDatabase('np_empty');
    const read = await getAs(AS_A);
    expect(read.status).toBe(200);
    expect(read.cacheControl).toBe('private, no-store');
    expect(Object.keys(read.body).sort()).toEqual(['meal_plan', 'meal_plan_ended', 'meal_plan_not_started', 'sleep_target', 'supervision', 'targets']);
    expect(Object.keys(read.body.targets as object).sort()).toEqual([...KINDS].sort());
    for (const kind of KINDS) expect((read.body.targets as Record<string, unknown>)[kind]).toBeNull();
    expect(read.body.meal_plan).toBeNull();
    expect(read.body.supervision).toBeNull();
    // ATHLETE_A is 12 at the test's reading time in the seed (dob 2012-03-04) or older: the 8-to-12 gap or the 13-17 default, never an invented band for an unknown age.
    expect([null, 'default']).toContain((read.body.sleep_target as { source: string } | null)?.source ?? null);
  });

  test('the target in force per kind is the newest row as stored, in its own units, and a cleared row reads null; no reason, method, setter or history comes back', async () => {
    const client = await useFreshDatabase('np_targets');
    await addTarget(client, ATHLETE_A, 'energy_kcal_day', 2000, 2400, '2026-11-01T10:00:00Z');
    await addTarget(client, ATHLETE_A, 'energy_kcal_day', 2200, 2600, '2026-11-02T10:00:00Z');
    await addTarget(client, ATHLETE_A, 'protein_g_kg_day', 1.6, 2.2, '2026-11-02T10:00:00Z');
    await addTarget(client, ATHLETE_A, 'fluid_ml_day', 3000, null, '2026-11-01T10:00:00Z');
    await addTarget(client, ATHLETE_A, 'fluid_ml_day', null, null, '2026-11-03T10:00:00Z');
    const read = await getAs(AS_A);
    const targets = read.body.targets as Record<string, { value_min: number | null; value_max: number | null; set_at: string } | null>;
    expect(targets.energy_kcal_day).toMatchObject({ value_min: 2200, value_max: 2600 });
    expect(targets.protein_g_kg_day).toMatchObject({ value_min: 1.6, value_max: 2.2 });
    expect(targets.fluid_ml_day).toBeNull();
    expect(targets.carbohydrate_g_kg_day).toBeNull();
    expect(Object.keys(targets.energy_kcal_day as object).sort()).toEqual(['set_at', 'value_max', 'value_min']);
    const text = JSON.stringify(read.body);
    expect(text).not.toMatch(/PRIVATE|acct-da|coach_entered|equation_helper|reason|method|source_key|set_by|history|dob|minor/i);
  });

  test('the meal plan: the newest row with text, its timing flags by the gym day, and a withdrawn plan reads null', async () => {
    const client = await useFreshDatabase('np_plan');
    await addPlan(client, ATHLETE_A, 'Old plan', '2026-01-01', null, '2026-01-01T10:00:00Z');
    await addPlan(client, ATHLETE_A, 'Current plan', '2026-02-01', '2026-02-10', '2026-02-01T10:00:00Z');
    let read = await getAs(AS_A);
    expect(read.body.meal_plan).toMatchObject({ plan_text: 'Current plan', starts_on: '2026-02-01', ends_on: '2026-02-10' });
    expect(Object.keys(read.body.meal_plan as object).sort()).toEqual(['ends_on', 'plan_text', 'set_at', 'starts_on']);
    expect(read.body.meal_plan_ended).toBe(true);
    expect(read.body.meal_plan_not_started).toBe(false);
    await addPlan(client, ATHLETE_A, 'Future plan', '2999-01-01', null, '2026-03-01T10:00:00Z');
    read = await getAs(AS_A);
    expect(read.body.meal_plan).toMatchObject({ plan_text: 'Future plan' });
    expect(read.body.meal_plan_not_started).toBe(true);
    await addPlan(client, ATHLETE_A, null, '2026-04-01', null, '2026-04-01T10:00:00Z');
    read = await getAs(AS_A);
    expect(read.body.meal_plan).toBeNull();
    expect([read.body.meal_plan_ended, read.body.meal_plan_not_started]).toEqual([false, false]);
  });

  test('the sleep band is the EFFECTIVE one, resolved by the same code the recovery rules use: a coach band wins with source coach; else the age default with source default; else null', async () => {
    const client = await useFreshDatabase('np_sleep');
    const bands = async (athlete: PilotPrincipal) => (await getAs(athlete)).body.sleep_target as { min_hours: number; max_hours: number; source: string; set_at: string | null; gaps: string[] } | null;
    // A 15-year-old, an adult, a 10-year-old, a 6-year-old, and no date of birth.
    const now = new Date();
    const yearsAgo = (years: number) => `${now.getUTCFullYear() - years}-01-01`;
    await client.query(`update pilot.athletes set dob = $1 where organization_id = $2 and athlete_id = $3`, [yearsAgo(15), ORG, ATHLETE_A]);
    await client.query(`update pilot.athletes set dob = $1 where organization_id = $2 and athlete_id = $3`, [yearsAgo(30), ORG, ATHLETE_B]);
    const fifteen = await bands(AS_A);
    const adult = await bands(AS_B);
    const { nutritionValue } = await import('@/src/shared/nutritionRecoverySources');
    const { sleepTargetLowFrom } = await import('./nutritionRecoveryFacts');
    // The screen and the rules cannot disagree: the band's low end is exactly what the rules read for the same athlete.
    const lowFor = (dob: string | null, override: null) => sleepTargetLowFrom({ dob, override, now });
    expect(fifteen).toMatchObject({ source: 'default', set_at: null, min_hours: lowFor(yearsAgo(15), null) });
    expect(adult).toMatchObject({ source: 'default', set_at: null, min_hours: lowFor(yearsAgo(30), null) });
    const sleep13to17 = nutritionValue('SLEEP_13_17')?.value as { hoursPer24h: { low: number; high: number } };
    expect([fifteen?.min_hours, fifteen?.max_hours]).toEqual([sleep13to17.hoursPer24h.low, sleep13to17.hoursPer24h.high]);
    // Under 13: no band is invented.
    await client.query(`update pilot.athletes set dob = $1 where organization_id = $2 and athlete_id = $3`, [yearsAgo(10), ORG, ATHLETE_A]);
    expect(await bands(AS_A)).toBeNull();
    await client.query(`update pilot.athletes set dob = $1 where organization_id = $2 and athlete_id = $3`, [yearsAgo(6), ORG, ATHLETE_A]);
    expect(await bands(AS_A)).toBeNull();
    // (A missing date of birth cannot be stored here: the column is NOT NULL. resolveSleepBand's no-date-of-birth answer is pinned in its own unit tests.)
    // A coach's band wins at any age, with its source and when it was set; the rules read the same low end.
    await addSleep(client, ATHLETE_A, 9, 11, '2026-11-05T10:00:00Z');
    const override = await bands(AS_A);
    expect(override).toMatchObject({ min_hours: 9, max_hours: 11, source: 'coach' });
    expect(override?.set_at).toBeTruthy();
    // A cleared override is not an override: back to the age default (none under 13).
    await addSleep(client, ATHLETE_A, null, null, '2026-11-06T10:00:00Z');
    expect(await bands(AS_A)).toBeNull();
  });

  test('the supervision words: the newest supervision row, words and time only, null when none or cleared; no note or setter', async () => {
    const client = await useFreshDatabase('np_supervision');
    expect((await getAs(AS_A)).body.supervision).toBeNull();
    await addSupervision(client, ATHLETE_A, 'A coach is on the floor for every round');
    await addSupervision(client, ATHLETE_B, 'Not for athlete A');
    const read = await getAs(AS_A);
    expect(read.body.supervision).toMatchObject({ text: 'A coach is on the floor for every round' });
    expect(Object.keys(read.body.supervision as object).sort()).toEqual(['set_at', 'text']);
    expect(JSON.stringify(read.body)).not.toMatch(/PRIVATE NOTE|acct-da|Not for athlete A/);
    await addSupervision(client, ATHLETE_A, null);
    expect((await getAs(AS_A)).body.supervision).toBeNull();
  });

  test('supervision words are read only WHILE the athlete is a minor: an adult with an old stored supervision row reads null; a minor still reads them (an unknown date of birth is a minor in the rule, and cannot be stored here: the column is NOT NULL)', async () => {
    const client = await useFreshDatabase('np_supervision_age');
    const yearsAgo = (years: number) => `${new Date().getUTCFullYear() - years}-01-01`;
    await addSupervision(client, ATHLETE_A, 'A coach is on the floor for every round');
    await client.query(`update pilot.athletes set dob = $1 where organization_id = $2 and athlete_id = $3`, [yearsAgo(15), ORG, ATHLETE_A]);
    expect((await getAs(AS_A)).body.supervision).toMatchObject({ text: 'A coach is on the floor for every round' });
    // Turned 18 (the words are still stored, and still read by staff): the athlete's own screen no longer gets them.
    await client.query(`update pilot.athletes set dob = $1 where organization_id = $2 and athlete_id = $3`, [yearsAgo(30), ORG, ATHLETE_A]);
    const adult = await getAs(AS_A);
    expect(adult.status).toBe(200);
    expect(adult.body.supervision).toBeNull();
    expect(JSON.stringify(adult.body)).not.toMatch(/on the floor/);
    expect((await client.query(`select count(*)::int as n from pilot.athlete_minor_limits where organization_id = $1 and athlete_id = $2`, [ORG, ATHLETE_A])).rows[0].n).toBe(1);
    // The day before the 18th birthday (still a minor) reads them; the 18th birthday itself does not.
    // The age rule counts by the GYM's day (America/New_York), not the UTC date.
    const { gymDayIso } = await import('@/src/lib/gymTime');
    const gymToday = gymDayIso(new Date()) as string;
    const eighteenToday = `${Number(gymToday.slice(0, 4)) - 18}${gymToday.slice(4)}`;
    await client.query(`update pilot.athletes set dob = $1 where organization_id = $2 and athlete_id = $3`, [eighteenToday, ORG, ATHLETE_A]);
    expect((await getAs(AS_A)).body.supervision).toBeNull();
    const seventeenAndNearly = new Date(Date.UTC(Number(gymToday.slice(0, 4)) - 18, Number(gymToday.slice(5, 7)) - 1, Number(gymToday.slice(8, 10)) + 1)).toISOString().slice(0, 10);
    await client.query(`update pilot.athletes set dob = $1 where organization_id = $2 and athlete_id = $3`, [seventeenAndNearly, ORG, ATHLETE_A]);
    expect((await getAs(AS_A)).body.supervision).toMatchObject({ text: 'A coach is on the floor for every round' });
  });

  test('own athlete only: another athlete in the gym, and another gym, never leak; an athlete_id or organization_id in the query is ignored', async () => {
    const client = await useFreshDatabase('np_scope');
    await addTarget(client, ATHLETE_B, 'energy_kcal_day', 5000, 6000, '2026-11-01T10:00:00Z');
    await addTarget(client, ATHLETE_A, 'energy_kcal_day', 7000, 7000, '2026-11-01T10:00:00Z', OTHER_ORG);
    await addPlan(client, ATHLETE_B, 'B plan', '2026-02-01', null, '2026-02-01T10:00:00Z');
    const read = await getAs(AS_A, `?athlete_id=${ATHLETE_B}&organization_id=${OTHER_ORG}`);
    expect(read.status).toBe(200);
    expect((read.body.targets as Record<string, unknown>).energy_kcal_day).toBeNull();
    expect(read.body.meal_plan).toBeNull();
    const b = await getAs(AS_B);
    expect((b.body.targets as Record<string, { value_min: number }>).energy_kcal_day.value_min).toBe(5000);
    expect(JSON.stringify(b.body)).not.toMatch(/7000/);
  });

  test.each([
    ['coach', COACH], ['organization_admin', ORG_ADMIN], ['admin', ADMIN], ['parent', principal('parent', PARENT_ACCOUNT)],
    ['platform_owner', principal('platform_owner', 'acct-da-owner')], ['board', principal('board', 'acct-da-board')], ['volunteer', principal('volunteer', 'acct-da-volunteer')],
    ['staff', principal('staff', 'acct-da-staff')], ['another gym\'s coach', OTHER_GYM_COACH],
  ] as Array<[string, PilotPrincipal]>)('%s is refused: only the athlete reads their own plan', async (_label, who) => {
    const client = await useFreshDatabase('np_roles');
    await addTarget(client, ATHLETE_A, 'energy_kcal_day', 2000, 2400, '2026-11-01T10:00:00Z');
    const read = await getAs(who, `?athlete_id=${ATHLETE_A}`);
    expect(read.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(read.body)).not.toMatch(/2000|2400/);
  });

  test('a deleted athlete\'s sign-in and an account with no athlete are refused', async () => {
    await useFreshDatabase('np_deleted');
    const deleted = principal('athlete', 'acct-da-deleted', ORG, DELETED_ATHLETE);
    const unlinked = principal('athlete', 'acct-da-unlinked', ORG, null);
    for (const who of [deleted, unlinked]) expect((await getAs(who)).status).toBeGreaterThanOrEqual(400);
  });

  test('the whole answer or nothing: a read that fails fails the request, never a partial plan', async () => {
    const client = await useFreshDatabase('np_fail');
    await addTarget(client, ATHLETE_A, 'energy_kcal_day', 2000, 2400, '2026-11-01T10:00:00Z');
    await client.query('alter table pilot.athlete_meal_plans rename to athlete_meal_plans_gone');
    const read = await getAs(AS_A);
    expect(read.status).toBeGreaterThanOrEqual(500);
    expect(JSON.stringify(read.body)).not.toMatch(/2000|2400|targets/);
  });
});
