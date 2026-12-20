// Real PostgreSQL test for NUTRI-2 N2-6a: athleteNutritionTargets.ts and its coach route /api/pilot/coach/athlete-nutrition-targets (GET, POST),
// on top of migration M1 (pilot.athlete_nutrition_targets, pilot.athlete_meal_plans and, from N2-6b, pilot.athlete_sleep_targets).
//
// WHAT IS REAL AND WHAT IS FAKED. requirePrincipal is faked (there is no session store), and './db' is routed into a disposable embedded
// Postgres (the athleteSessionLogRoutes.pg.test.ts pattern). Everything between is the shipped code: the route handler, the real requireRole
// and assertActorCanAccessAthlete, the module's SQL, the real audit writer and the real jsonError. What it proves: the role matrix (the
// gym's coaches, the organization admin and admin read and write; athlete, parent, platform owner, board, volunteer, staff, another gym's
// staff, an inactive membership and a deleted athlete are refused before anything is read or written, with one message); a target is
// append-only (a change and a clear are new rows, the newest is in force, the history keeps them all); a reason is required; both values
// must be present; the source key comes from the method, never from the request; a meal plan is append-only and a withdrawal keeps the
// dates; the audit rows name the actor and carry ids only (no value, no text, no reason). It never connects to production or staging.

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

import { GET as targetsGet, POST as targetsPost } from '../../../app/api/pilot/coach/athlete-nutrition-targets/route';
import type { PilotPrincipal } from './auth';
import type { PilotRole } from './contracts';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-nutrition-target-routes-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-targets';
const OTHER_ORG = 'org-targets-other';
const ATHLETE_A = 'ath-nt-a';
const ATHLETE_B = 'ath-nt-b';
const DELETED_ATHLETE = 'ath-nt-deleted';
const RECORD_COACH_PREFIX = 'acct-nt-record-coach-';
const PARENT_ACCOUNT = 'acct-nt-parent';

const mockRequirePrincipal = requirePrincipal as jest.Mock;

function principal(role: PilotRole, accountId: string, organizationId = ORG, athleteId: string | null = null): PilotPrincipal {
  return { accountId, role, organizationId, athleteId, sessionToken: 'test', authProvider: 'microsoft' };
}

// A coach reaches the whole gym (issue #1480): these are not the coach of record of anyone.
const COACH = principal('coach', 'acct-nt-coach');
const OTHER_COACH = principal('coach', 'acct-nt-coach-2');
const ORG_ADMIN = principal('organization_admin', 'acct-nt-org-admin');
const ADMIN = principal('admin', 'acct-nt-admin');
const INACTIVE_COACH = principal('coach', 'acct-nt-inactive-coach');
const AS_A = principal('athlete', 'acct-nt-a', ORG, ATHLETE_A);
const OTHER_GYM_COACH = principal('coach', 'acct-nt-other-coach', OTHER_ORG);
const OTHER_GYM_ADMIN = principal('organization_admin', 'acct-nt-other-admin', OTHER_ORG);
const NO_ACCESS: Array<[string, PilotPrincipal]> = [
  ['athlete', AS_A],
  ['parent', principal('parent', PARENT_ACCOUNT)],
  ['platform_owner', principal('platform_owner', 'acct-nt-owner')],
  ['board', principal('board', 'acct-nt-board')],
  ['volunteer', principal('volunteer', 'acct-nt-volunteer')],
  ['staff', principal('staff', 'acct-nt-staff')],
  ['coach whose membership is inactive', INACTIVE_COACH],
];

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
     values ($1, $2, 'Targets Athlete', $3, 'fly', 'active', 'contact', true, $4, now(), now(), $5)`,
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
  // The parent is ATHLETE_A's linked guardian, so assertActorCanAccessAthlete alone would admit them: the refusal is requireRole's.
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $2, 'microsoft')`,
    [PARENT_ACCOUNT, ORG],
  );
  await client.query(
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-nt-1', $2, 'Linked Guardian')`,
    [ORG, PARENT_ACCOUNT],
  );
  await client.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-nt-1', $2, 'parent')`,
    [ORG, ATHLETE_A],
  );
  return client;
}

async function count(table: string): Promise<number> {
  return Number((await activeClient!.query(`select count(*)::int as n from pilot.${table}`)).rows[0].n);
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
  cacheControl: string | null;
}

async function answer(response: Response): Promise<Answer> {
  return { status: response.status, body: await response.json(), cacheControl: response.headers.get('cache-control') };
}

async function post(as: PilotPrincipal, body: unknown): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  return answer(await targetsPost(new NextRequest('http://localhost/api/pilot/coach/athlete-nutrition-targets', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })));
}
async function get(as: PilotPrincipal, athleteId: string | null): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  const query = athleteId === null ? '' : `?athlete_id=${encodeURIComponent(athleteId)}`;
  return answer(await targetsGet(new NextRequest(`http://localhost/api/pilot/coach/athlete-nutrition-targets${query}`)));
}
const setTarget = (as: PilotPrincipal, athleteId: string, over: Record<string, unknown> = {}) => post(as, {
  action: 'set_target', athlete_id: athleteId, kind: 'energy_kcal_day', value_min: 2400, value_max: 2800, method: 'coach_entered', reason: 'Camp starts Monday', ...over,
});
const setSleep = (as: PilotPrincipal, athleteId: string, over: Record<string, unknown> = {}) => post(as, {
  action: 'set_sleep_target', athlete_id: athleteId, min_hours: 8, max_hours: 10, reason: 'Off-season', ...over,
});
const setPlan = (as: PilotPrincipal, athleteId: string, over: Record<string, unknown> = {}) => post(as, {
  action: 'set_meal_plan', athlete_id: athleteId, plan_text: 'Oats and eggs before training', starts_on: '2026-12-20', ends_on: null, ...over,
});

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

describe('the coach route for nutrition targets, the meal plan and the sleep target', () => {
  test('the gym\'s coaches, the organization admin and admin read and write; a coach is not limited to their own athletes', async () => {
    await useFreshDatabase('nt_roles');
    for (const [label, who] of [['coach', COACH], ['another coach', OTHER_COACH], ['organization admin', ORG_ADMIN], ['admin', ADMIN]] as const) {
      const written = await setTarget(who, ATHLETE_A, { value_min: 2000 + who.accountId.length });
      expect({ label, status: written.status }).toEqual({ label, status: 200 });
      const read = await get(who, ATHLETE_A);
      expect({ label, status: read.status, cache: read.cacheControl }).toEqual({ label, status: 200, cache: 'no-store' });
      expect(await setPlan(who, ATHLETE_A, { plan_text: `plan by ${label}` })).toMatchObject({ status: 200 });
      expect(await setSleep(who, ATHLETE_A)).toMatchObject({ status: 200 });
    }
    expect(await count('athlete_nutrition_targets')).toBe(4);
    expect(await count('athlete_meal_plans')).toBe(4);
    expect(await count('athlete_sleep_targets')).toBe(4);
  });

  test('everyone else is refused before anything is read or written, with one message', async () => {
    await useFreshDatabase('nt_refusals');
    const messages = new Set<string>();
    for (const [label, who] of NO_ACCESS) {
      for (const result of [await get(who, ATHLETE_A), await setTarget(who, ATHLETE_A), await setPlan(who, ATHLETE_A), await setSleep(who, ATHLETE_A)]) {
        expect({ label, status: result.status }).toEqual({ label, status: 403 });
        messages.add(String(result.body.error ?? result.body.message ?? JSON.stringify(result.body)));
      }
    }
    // Staff of another gym, and staff asking about an athlete that is deleted or does not exist, get the same refusal.
    for (const [label, who, athleteId] of [
      ['another gym\'s coach', OTHER_GYM_COACH, ATHLETE_B], ['another gym\'s organization admin', OTHER_GYM_ADMIN, ATHLETE_B],
      ['coach, deleted athlete', COACH, DELETED_ATHLETE], ['coach, unknown athlete', COACH, 'ath-nt-nobody'],
      ['organization admin, deleted athlete', ORG_ADMIN, DELETED_ATHLETE],
    ] as const) {
      for (const result of [await get(who, athleteId), await setTarget(who, athleteId), await setPlan(who, athleteId), await setSleep(who, athleteId)]) {
        expect({ label, status: result.status }).toEqual({ label, status: 403 });
      }
    }
    expect(await count('athlete_nutrition_targets')).toBe(0);
    expect(await count('athlete_meal_plans')).toBe(0);
    expect(await count('athlete_sleep_targets')).toBe(0);
    expect(await count('audit_events where entity_type in (\'athlete_nutrition_target\', \'athlete_meal_plan\', \'athlete_sleep_target\')')).toBe(0);
    expect(messages.size).toBeLessThanOrEqual(2); // requireRole's own message, and the module's one message
  });

  test('a target is append-only: a change and a clear are new rows, the newest is in force, the history keeps every row', async () => {
    await useFreshDatabase('nt_targets');
    expect((await get(COACH, ATHLETE_A)).body).toMatchObject({ ok: true, athlete_is_minor: true, target_history: [], meal_plan: null, meal_plan_ended: false });
    expect((await get(COACH, ATHLETE_A)).body.targets).toEqual({
      energy_kcal_day: null, protein_g_kg_day: null, carbohydrate_g_kg_day: null, fat_g_kg_day: null, fluid_ml_day: null,
    });
    const first = await setTarget(COACH, ATHLETE_A);
    expect(first.body).toMatchObject({ ok: true, target: { kind: 'energy_kcal_day', value_min: 2400, value_max: 2800, method: 'coach_entered', source_key: 'coach', reason: 'Camp starts Monday', set_by_role: 'coach' } });
    await setTarget(ORG_ADMIN, ATHLETE_A, { value_min: 2500, value_max: 2900, reason: 'Moved up a class' });
    await setTarget(COACH, ATHLETE_A, { kind: 'protein_g_kg_day', value_min: 1.6, value_max: 2.2, method: 'equation_helper', reason: 'From the helper' });
    const mid = (await get(COACH, ATHLETE_A)).body as { targets: Record<string, { value_min: number; value_max: number; reason: string; source_key: string; set_by_role: string } | null>; target_history: unknown[] };
    expect(mid.targets.energy_kcal_day).toMatchObject({ value_min: 2500, value_max: 2900, reason: 'Moved up a class', set_by_role: 'organization_admin' });
    expect(mid.targets.protein_g_kg_day).toMatchObject({ value_min: 1.6, value_max: 2.2, source_key: 'S6' });
    expect(mid.targets.fat_g_kg_day).toBeNull();
    expect(mid.target_history).toHaveLength(3);
    // Clearing is a new row with both values null; the kind then reads "no target set" and the old rows stay in the history.
    const cleared = await setTarget(COACH, ATHLETE_A, { value_min: null, value_max: null, reason: 'Camp over' });
    expect(cleared.body).toMatchObject({ ok: true, target: null, written: { value_min: null, value_max: null, reason: 'Camp over' } });
    const after = (await get(COACH, ATHLETE_A)).body as { targets: Record<string, unknown>; target_history: Array<{ value_min: number | null }> };
    expect(after.targets.energy_kcal_day).toBeNull();
    expect(after.targets.protein_g_kg_day).not.toBeNull();
    expect(after.target_history).toHaveLength(4);
    expect(await count('athlete_nutrition_targets')).toBe(4);
    // One value alone is allowed.
    expect((await setTarget(COACH, ATHLETE_A, { kind: 'fluid_ml_day', value_min: null, value_max: 4000 })).body).toMatchObject({ target: { value_min: null, value_max: 4000 } });
    // The other athlete and the other gym's athlete with the same id have nothing.
    expect((await get(COACH, ATHLETE_B)).body.targets).toMatchObject({ energy_kcal_day: null });
    expect((await get(COACH, ATHLETE_B)).body).toMatchObject({ athlete_is_minor: false });
  });

  test('set_by_name on targets, the meal plan and the sleep target: a typed name reads "Coach Jordan Rivera"; a setter nobody can name reads NULL (never "Your coach")', async () => {
    const client = await useFreshDatabase('nt_names');
    const named = principal('coach', 'acct-name-named');
    const unnamed = principal('coach', 'acct-name-unnamed');
    for (const who of [named, unnamed]) await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`, [who.accountId, ORG]);
    // The typed name is read only for an active membership here in a role that may carry a name; both coaches are active staff here (a write needs it); only the first has a typed name, the other has neither a typed name nor a login.
    for (const who of [named, unnamed]) await client.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true) on conflict do nothing`, [who.accountId, ORG]);
    await client.query(`insert into pilot.account_profiles (organization_id, account_id, staff_display_name) values ($1, $2, 'Jordan Rivera')`, [ORG, named.accountId]);
    await setTarget(named, ATHLETE_A);
    const wrote = await setTarget(unnamed, ATHLETE_A, { kind: 'protein_g_kg_day', value_min: 1.6, value_max: 2.2 });
    const wroteSleep = await setSleep(unnamed, ATHLETE_A);
    // The writer's account id never leaves the server: not in the answer to a write, not in a read.
    expect(JSON.stringify(wrote.body)).not.toMatch(/_by_account_id/);
    expect(JSON.stringify(wroteSleep.body)).not.toMatch(/_by_account_id/);
    for (const who of [COACH, ORG_ADMIN]) {
      const body = (await get(who, ATHLETE_A)).body as unknown as { targets: Record<string, { set_by_name: string | null } | null>; sleep_target: { set_by_name: string | null } | null };
      expect(body.targets.energy_kcal_day?.set_by_name).toBe('Coach Jordan Rivera');
      expect(body.targets.protein_g_kg_day?.set_by_name).toBeNull();
      expect(body.sleep_target?.set_by_name).toBeNull();
      expect(JSON.stringify(body)).not.toContain('Your coach');
      expect(JSON.stringify(body)).not.toMatch(/_by_account_id/);
    }
  });

  test('refuses a body that is incomplete or wrong, and writes nothing', async () => {
    await useFreshDatabase('nt_validation');
    const bad: Array<[string, Record<string, unknown>]> = [
      ['no reason', { reason: undefined }],
      ['blank reason', { reason: '   ' }],
      ['reason too long', { reason: 'r'.repeat(501) }],
      ['reason not text', { reason: 5 }],
      ['value_max left out (a partial client must not clear)', { value_max: undefined }],
      ['value_min left out', { value_min: undefined }],
      ['both left out', { value_min: undefined, value_max: undefined }],
      ['value as text', { value_min: '2400' }],
      ['unknown kind', { kind: 'sodium' }],
      ['unknown method', { method: 'ai_suggested' }],
      ['energy over the bound', { value_max: 20001 }],
      ['negative', { value_min: -1 }],
      ['low above high', { value_min: 3000, value_max: 2000 }],
      ['four decimals', { kind: 'protein_g_kg_day', value_min: 1.2345, value_max: 2 }],
      ['no athlete', { athlete_id: undefined }],
      ['unknown action', { action: 'delete' }],
      ['no action', { action: undefined }],
    ];
    for (const [label, over] of bad) {
      const body: Record<string, unknown> = { action: 'set_target', athlete_id: ATHLETE_A, kind: 'energy_kcal_day', value_min: 2400, value_max: 2800, method: 'coach_entered', reason: 'ok', ...over };
      for (const key of Object.keys(body)) if (body[key] === undefined) delete body[key];
      expect({ label, status: (await post(COACH, body)).status }).toEqual({ label, status: 400 });
    }
    expect((await post(COACH, 'not an object')).status).toBe(400);
    expect((await get(COACH, null)).status).toBe(400);
    expect(await count('athlete_nutrition_targets')).toBe(0);
  });

  test('the source key comes from the method; a source key in the request is ignored', async () => {
    await useFreshDatabase('nt_source');
    const forged = await setTarget(COACH, ATHLETE_A, { source_key: 'S99', method: 'coach_entered' });
    expect(forged.body).toMatchObject({ written: { source_key: 'coach' } });
    const helper = await setTarget(COACH, ATHLETE_A, { kind: 'fat_g_kg_day', value_min: 1, value_max: 1.2, method: 'equation_helper', source_key: 'coach' });
    expect(helper.body).toMatchObject({ written: { source_key: 'S6', method: 'equation_helper' } });
  });

  test('a meal plan is append-only; a withdrawal keeps the dates; an ended plan is reported with its dates', async () => {
    await useFreshDatabase('nt_plan');
    const first = await setPlan(COACH, ATHLETE_A);
    expect(first.body).toMatchObject({ ok: true, meal_plan: { plan_text: 'Oats and eggs before training', starts_on: '2026-12-20', ends_on: null, set_by_role: 'coach' } });
    expect((await get(COACH, ATHLETE_A)).body).toMatchObject({ meal_plan: { plan_text: 'Oats and eggs before training' }, meal_plan_ended: false });
    // A trimmed text; a newer plan replaces the older one in force, and the history keeps both.
    await setPlan(ORG_ADMIN, ATHLETE_A, { plan_text: '  Rice, chicken, greens  ', starts_on: '2026-12-27', ends_on: '2099-01-01' });
    const second = (await get(COACH, ATHLETE_A)).body as { meal_plan: { plan_text: string; ends_on: string }; meal_plan_ended: boolean; meal_plan_history: unknown[] };
    expect(second.meal_plan).toMatchObject({ plan_text: 'Rice, chicken, greens', ends_on: '2099-01-01' });
    expect(second.meal_plan_ended).toBe(false);
    expect(second.meal_plan_history).toHaveLength(2);
    // A plan whose end date has passed is still shown, with its dates, and flagged as ended.
    await setPlan(COACH, ATHLETE_A, { plan_text: 'Old camp plan', starts_on: '2020-01-01', ends_on: '2020-02-01' });
    expect((await get(COACH, ATHLETE_A)).body).toMatchObject({ meal_plan: { plan_text: 'Old camp plan', ends_on: '2020-02-01' }, meal_plan_ended: true });
    // A plan written ahead of time is the newest, so it is reported as not started (with its dates), not hidden.
    await setPlan(COACH, ATHLETE_A, { plan_text: 'Next camp plan', starts_on: '2099-06-01', ends_on: null });
    expect((await get(COACH, ATHLETE_A)).body).toMatchObject({ meal_plan: { plan_text: 'Next camp plan', starts_on: '2099-06-01' }, meal_plan_not_started: true, meal_plan_ended: false });
    await setPlan(COACH, ATHLETE_A, { plan_text: 'Old camp plan', starts_on: '2020-01-01', ends_on: '2020-02-01' });
    // Withdrawing writes a row with no text and the withdrawn plan's dates; nothing is then in force.
    const withdrawn = await setPlan(COACH, ATHLETE_A, { plan_text: null, starts_on: '2020-01-01', ends_on: '2020-02-01' });
    expect(withdrawn.body).toMatchObject({ ok: true, meal_plan: null, written: { plan_text: null, starts_on: '2020-01-01' } });
    expect((await get(COACH, ATHLETE_A)).body).toMatchObject({ meal_plan: null, meal_plan_ended: false });
    expect(await count('athlete_meal_plans')).toBe(6);
    // Refusals.
    const bad: Array<[string, Record<string, unknown>]> = [
      ['no start', { starts_on: undefined }], ['bad start', { starts_on: '2026-02-30' }], ['end before start', { ends_on: '2026-12-01' }], ['empty text', { plan_text: '  ' }],
      ['text too long', { plan_text: 'p'.repeat(4001) }], ['plan_text left out', { plan_text: undefined }], ['ends_on left out', { ends_on: undefined }], ['text not a string', { plan_text: 5 }],
    ];
    for (const [label, over] of bad) {
      const body: Record<string, unknown> = { action: 'set_meal_plan', athlete_id: ATHLETE_A, plan_text: 'x', starts_on: '2026-12-20', ends_on: null, ...over };
      for (const key of Object.keys(body)) if (body[key] === undefined) delete body[key];
      expect({ label, status: (await post(COACH, body)).status }).toEqual({ label, status: 400 });
    }
    expect(await count('athlete_meal_plans')).toBe(6);
  });

  test('a sleep target is append-only: a change and a clear are new rows, the newest is in force, and a client cannot forge the source', async () => {
    await useFreshDatabase('nt_sleep');
    expect((await get(COACH, ATHLETE_A)).body).toMatchObject({ sleep_target: null, sleep_target_history: [] });
    const first = await setSleep(COACH, ATHLETE_A, { source_key: 'S99' });
    expect(first.body).toMatchObject({ ok: true, sleep_target: { min_hours: 8, max_hours: 10, source_key: 'coach', reason: 'Off-season', set_by_role: 'coach' } });
    await setSleep(ORG_ADMIN, ATHLETE_A, { min_hours: 9.5, max_hours: 11, reason: 'Growth spurt' });
    const mid = (await get(COACH, ATHLETE_A)).body as { sleep_target: { min_hours: number; max_hours: number; set_by_role: string }; sleep_target_history: unknown[] };
    expect(mid.sleep_target).toMatchObject({ min_hours: 9.5, max_hours: 11, set_by_role: 'organization_admin' });
    expect(mid.sleep_target_history).toHaveLength(2);
    // Clearing is a new row with both hours null; the athlete then reads "no sleep target set" and the old rows stay in the history.
    const cleared = await setSleep(COACH, ATHLETE_A, { min_hours: null, max_hours: null, reason: 'Season over' });
    expect(cleared.body).toMatchObject({ ok: true, sleep_target: null, written: { min_hours: null, max_hours: null, reason: 'Season over' } });
    expect((await get(COACH, ATHLETE_A)).body).toMatchObject({ sleep_target: null });
    expect(((await get(COACH, ATHLETE_A)).body as { sleep_target_history: unknown[] }).sleep_target_history).toHaveLength(3);
    expect(await count('athlete_sleep_targets')).toBe(3);
    // Another athlete has none, and the sleep row is not a nutrition target or a meal plan.
    expect((await get(COACH, ATHLETE_B)).body).toMatchObject({ sleep_target: null });
    expect(await count('athlete_nutrition_targets')).toBe(0);
    // The newest row wins even when two rows are written in one transaction instant: the identity column orders them.
    await activeClient!.query(
      `insert into pilot.athlete_sleep_targets (organization_id, target_id, athlete_id, min_hours, max_hours, source_key, reason, set_by_account_id, set_by_role, set_at)
       select $1, 'tie-' || n, $2, n, n + 1, 'coach', 'tie', $3, 'coach', '2026-12-19T12:00:00Z' from generate_series(7, 8) as n order by n`,
      [ORG, ATHLETE_B, COACH.accountId],
    );
    expect((await get(COACH, ATHLETE_B)).body).toMatchObject({ sleep_target: { min_hours: 8, max_hours: 9 } });
  });

  test('refuses a sleep body that is incomplete or wrong, and writes nothing', async () => {
    await useFreshDatabase('nt_sleep_validation');
    const bad: Array<[string, Record<string, unknown>]> = [
      ['no reason', { reason: undefined }], ['blank reason', { reason: '   ' }], ['reason too long', { reason: 'r'.repeat(501) }], ['reason not text', { reason: 5 }],
      ['min left out (a partial client must not clear)', { min_hours: undefined }], ['max left out', { max_hours: undefined }],
      ['only a low', { max_hours: null }], ['only a high', { min_hours: null }],
      ['hours as text', { min_hours: '8' }], ['negative', { min_hours: -1 }], ['over 24', { max_hours: 25 }], ['two decimals', { min_hours: 7.25 }],
      ['low above high', { min_hours: 11, max_hours: 9 }], ['no athlete', { athlete_id: undefined }],
    ];
    for (const [label, over] of bad) {
      const body: Record<string, unknown> = { action: 'set_sleep_target', athlete_id: ATHLETE_A, min_hours: 8, max_hours: 10, reason: 'ok', ...over };
      for (const key of Object.keys(body)) if (body[key] === undefined) delete body[key];
      expect({ label, status: (await post(COACH, body)).status }).toEqual({ label, status: 400 });
    }
    expect(await count('athlete_sleep_targets')).toBe(0);
  });

  test('each write records an audit row naming the actor, in the same transaction, with ids only', async () => {
    const client = await useFreshDatabase('nt_audit');
    await setTarget(COACH, ATHLETE_A, { reason: 'private reason words' });
    await setTarget(ORG_ADMIN, ATHLETE_A, { value_min: null, value_max: null, reason: 'zzz-reason-two' });
    await setPlan(COACH, ATHLETE_A, { plan_text: 'private plan words' });
    await setPlan(COACH, ATHLETE_A, { plan_text: null });
    await setSleep(COACH, ATHLETE_A, { min_hours: 8.5, max_hours: 10.5, reason: 'private sleep reason' });
    await setSleep(ORG_ADMIN, ATHLETE_A, { min_hours: null, max_hours: null, reason: 'zzz-sleep-clear' });
    const rows = (await client.query(
      `select event_type, actor_account_id, actor_role, organization_id, entity_type, details
         from pilot.audit_events where entity_type in ('athlete_nutrition_target', 'athlete_meal_plan', 'athlete_sleep_target') order by created_at, entity_type`,
    )).rows;
    expect(rows.map((r: { entity_type: string }) => r.entity_type).sort()).toEqual([
      'athlete_meal_plan', 'athlete_meal_plan', 'athlete_nutrition_target', 'athlete_nutrition_target', 'athlete_sleep_target', 'athlete_sleep_target',
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ event_type: 'create', organization_id: ORG });
      const text = JSON.stringify(row.details);
      expect(text).not.toMatch(/private|2400|2800|zzz|Oats|8\.5|10\.5/);
      expect(Object.keys(row.details).sort()).toEqual(
        row.entity_type === 'athlete_nutrition_target' ? ['athlete_id', 'cleared', 'kind', 'method']
          : row.entity_type === 'athlete_sleep_target' ? ['athlete_id', 'cleared'] : ['athlete_id', 'withdrawn'],
      );
    }
    expect(rows.filter((r: { entity_type: string; details: { cleared?: boolean } }) => r.entity_type === 'athlete_nutrition_target').map((r: { details: { cleared: boolean } }) => r.details.cleared).sort()).toEqual([false, true]);
    expect(rows.filter((r: { actor_role: string }) => r.actor_role === 'organization_admin')).toHaveLength(2);
    // The audit row rolls back with a failed write: nothing is audited for a refused body.
    expect((await setTarget(COACH, ATHLETE_A, { reason: '' })).status).toBe(400);
    expect((await setSleep(COACH, ATHLETE_A, { reason: '' })).status).toBe(400);
    expect((await client.query(`select count(*)::int as n from pilot.audit_events where entity_type = 'athlete_sleep_target'`)).rows[0].n).toBe(2);
    expect((await client.query(`select count(*)::int as n from pilot.audit_events where entity_type = 'athlete_nutrition_target'`)).rows[0].n).toBe(2);
  });
});
