// Real PostgreSQL test for NUTRI-2 N2-6b part 2: nutritionRecoverySettings.ts and its coach route /api/pilot/coach/nutrition-recovery-rules (GET, POST),
// on top of migration M2 (pilot.nutrition_recovery_gym_rule_settings and pilot.nutrition_recovery_athlete_rule_settings).
//
// WHAT IS REAL AND WHAT IS FAKED. requirePrincipal is faked (there is no session store), and './db' is routed into a disposable embedded
// Postgres (the athleteNutritionTargetRoutes.pg.test.ts pattern). Everything between is the shipped code: the route handler, the real requireRole
// and assertActorCanAccessAthlete, the module's SQL, the real audit writer and the real jsonError. What it proves: the role matrix (the gym's coaches,
// the organization admin and admin read and write; athlete, parent, platform owner, board, volunteer, staff, another gym's staff and an inactive
// membership are refused, with one message; for an athlete's override a deleted or unknown athlete and another gym's athlete are refused too);
// a setting is append-only and the newest row by setting_seq is in force; an override REPLACES the whole setting; a removal (all four null) makes the
// athlete follow the gym again, including later gym changes; every field must be present; a rule must be on the list and some need a day count or a
// band edge to be switched on; the source key is fixed; the audit rows carry ids and flags only. It never connects to production or staging.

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

import { GET as rulesGet, POST as rulesPost } from '../../../app/api/pilot/coach/nutrition-recovery-rules/route';
import type { PilotPrincipal } from './auth';
import type { PilotRole } from './contracts';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-nutrition-recovery-settings-routes-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-rules';
const OTHER_ORG = 'org-rules-other';
const ATHLETE_A = 'ath-rs-a';
const ATHLETE_B = 'ath-rs-b';
const DELETED_ATHLETE = 'ath-rs-deleted';
const RECORD_COACH_PREFIX = 'acct-rs-record-coach-';
const PARENT_ACCOUNT = 'acct-rs-parent';

const mockRequirePrincipal = requirePrincipal as jest.Mock;

function principal(role: PilotRole, accountId: string, organizationId = ORG, athleteId: string | null = null): PilotPrincipal {
  return { accountId, role, organizationId, athleteId, sessionToken: 'test', authProvider: 'microsoft' };
}

// A coach reaches the whole gym (issue #1480): these are not the coach of record of anyone.
const COACH = principal('coach', 'acct-rs-coach');
const OTHER_COACH = principal('coach', 'acct-rs-coach-2');
const ORG_ADMIN = principal('organization_admin', 'acct-rs-org-admin');
const ADMIN = principal('admin', 'acct-rs-admin');
const INACTIVE_COACH = principal('coach', 'acct-rs-inactive-coach');
const AS_A = principal('athlete', 'acct-rs-a', ORG, ATHLETE_A);
const OTHER_GYM_COACH = principal('coach', 'acct-rs-other-coach', OTHER_ORG);
const OTHER_GYM_ADMIN = principal('organization_admin', 'acct-rs-other-admin', OTHER_ORG);
const NO_ACCESS: Array<[string, PilotPrincipal]> = [
  ['athlete', AS_A],
  ['parent', principal('parent', PARENT_ACCOUNT)],
  ['platform_owner', principal('platform_owner', 'acct-rs-owner')],
  ['board', principal('board', 'acct-rs-board')],
  ['volunteer', principal('volunteer', 'acct-rs-volunteer')],
  ['staff', principal('staff', 'acct-rs-staff')],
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
     values ($1, $2, 'Rules Athlete', $3, 'fly', 'active', 'contact', true, $4, now(), now(), $5)`,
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
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-rs-1', $2, 'Linked Guardian')`,
    [ORG, PARENT_ACCOUNT],
  );
  await client.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-rs-1', $2, 'parent')`,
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
  return answer(await rulesPost(new NextRequest('http://localhost/api/pilot/coach/nutrition-recovery-rules', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })));
}
async function get(as: PilotPrincipal, athleteId: string | null): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  const query = athleteId === null ? '' : `?athlete_id=${encodeURIComponent(athleteId)}`;
  return answer(await rulesGet(new NextRequest(`http://localhost/api/pilot/coach/nutrition-recovery-rules${query}`)));
}
const setGym = (as: PilotPrincipal, over: Record<string, unknown> = {}) => post(as, {
  action: 'set_gym_rule', rule_key: 'sleep_below_target', enabled: true, threshold: null, min_days: 3, drafts_hold: false, reason: 'Gym default for camp', ...over,
});
const setAthlete = (as: PilotPrincipal, athleteId: string, over: Record<string, unknown> = {}) => post(as, {
  action: 'set_athlete_rule', athlete_id: athleteId, rule_key: 'sleep_below_target', enabled: true, threshold: null, min_days: 2, drafts_hold: true, reason: 'This athlete is cutting', ...over,
});
type Setting = { rule_key: string; enabled: boolean | null; threshold: number | null; min_days: number | null; drafts_hold: boolean | null; source_key: string; reason: string; set_by_role: string };
type Reading = { gym: Record<string, Setting | null>; athlete: null | { overrides: Record<string, Setting | null>; effective: Array<{ rule_key: string; origin: string; setting: Setting | null }> }; gym_history: unknown[]; athlete_history: unknown[] };
const effectiveOf = (reading: Reading, key: string) => reading.athlete!.effective.find((rule) => rule.rule_key === key)!;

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

describe('the coach route for the nutrition and recovery rule settings', () => {
  test('the gym\'s coaches, the organization admin and admin read and write; a coach is not limited to their own athletes', async () => {
    await useFreshDatabase('rs_roles');
    for (const [label, who] of [['coach', COACH], ['another coach', OTHER_COACH], ['organization admin', ORG_ADMIN], ['admin', ADMIN]] as const) {
      expect({ label, status: (await setGym(who, { min_days: 2 + who.accountId.length % 5 })).status }).toEqual({ label, status: 200 });
      expect({ label, status: (await setAthlete(who, ATHLETE_A)).status }).toEqual({ label, status: 200 });
      const gym = await get(who, null);
      expect({ label, status: gym.status, cache: gym.cacheControl }).toEqual({ label, status: 200, cache: 'no-store' });
      expect({ label, status: (await get(who, ATHLETE_A)).status }).toEqual({ label, status: 200 });
    }
    expect(await count('nutrition_recovery_gym_rule_settings')).toBe(4);
    expect(await count('nutrition_recovery_athlete_rule_settings')).toBe(4);
  });

  test('everyone else is refused before anything is read or written, with one message', async () => {
    await useFreshDatabase('rs_refusals');
    const messages = new Set<string>();
    for (const [label, who] of NO_ACCESS) {
      for (const result of [await get(who, null), await get(who, ATHLETE_A), await setGym(who), await setAthlete(who, ATHLETE_A)]) {
        expect({ label, status: result.status }).toEqual({ label, status: 403 });
        messages.add(String(result.body.error ?? result.body.message ?? JSON.stringify(result.body)));
      }
    }
    // Staff of another gym, and staff asking about an athlete that is deleted or does not exist, get the same refusal for an athlete.
    for (const [label, who, athleteId] of [
      ['another gym\'s coach', OTHER_GYM_COACH, ATHLETE_B], ['another gym\'s organization admin', OTHER_GYM_ADMIN, ATHLETE_B],
      ['coach, deleted athlete', COACH, DELETED_ATHLETE], ['coach, unknown athlete', COACH, 'ath-rs-nobody'], ['organization admin, deleted athlete', ORG_ADMIN, DELETED_ATHLETE],
    ] as const) {
      for (const result of [await get(who, athleteId), await setAthlete(who, athleteId)]) {
        expect({ label, status: result.status }).toEqual({ label, status: 403 });
      }
    }
    expect(await count('nutrition_recovery_gym_rule_settings')).toBe(0);
    expect(await count('nutrition_recovery_athlete_rule_settings')).toBe(0);
    expect(await count('audit_events where entity_type in (\'nutrition_recovery_gym_rule_setting\', \'nutrition_recovery_athlete_rule_setting\')')).toBe(0);
    // requireRole's own message, the gym-scope message and the athlete-scope message (the same one for an unknown, deleted or other-gym athlete): which one depends on the request's scope, never on whether an athlete exists.
    expect(messages.size).toBeLessThanOrEqual(3);
  });

  test('a gym default is append-only: the newest row per rule is in force and the history keeps every row', async () => {
    await useFreshDatabase('rs_gym');
    expect((await get(COACH, null)).body).toMatchObject({ ok: true, athlete: null, gym_history: [] });
    expect(Object.values(((await get(COACH, null)).body as unknown as Reading).gym).every((row) => row === null)).toBe(true);
    const first = await setGym(COACH, { source_key: 'S99' });
    expect(first.body).toMatchObject({ ok: true, setting: { rule_key: 'sleep_below_target', enabled: true, min_days: 3, drafts_hold: false, source_key: 'coach', reason: 'Gym default for camp', set_by_role: 'coach' } });
    await setGym(ORG_ADMIN, { min_days: 5, drafts_hold: true, reason: 'Moved up a class' });
    await setGym(COACH, { rule_key: 'checkin_fatigue_band', threshold: 3.5, min_days: null, reason: 'Fatigue band' });
    const mid = (await get(COACH, null)).body as unknown as Reading;
    expect(mid.gym.sleep_below_target).toMatchObject({ min_days: 5, drafts_hold: true, reason: 'Moved up a class', set_by_role: 'organization_admin' });
    expect(mid.gym.checkin_fatigue_band).toMatchObject({ threshold: 3.5, enabled: true });
    expect(mid.gym.dose_outside_range).toBeNull();
    expect(mid.gym_history).toHaveLength(3);
    // Switching a rule off is a new row, not an update or a delete.
    await setGym(COACH, { enabled: false, min_days: null, reason: 'Season over' });
    expect(((await get(COACH, null)).body as unknown as Reading).gym.sleep_below_target).toMatchObject({ enabled: false });
    expect(await count('nutrition_recovery_gym_rule_settings')).toBe(4);
    // Two rows written in one instant: the identity column orders them, not a timestamp.
    await activeClient!.query(
      `insert into pilot.nutrition_recovery_gym_rule_settings (organization_id, setting_id, rule_key, enabled, threshold, min_days, drafts_hold, source_key, reason, set_by_account_id, set_by_role, set_at)
       select $1, 'tie-' || n, 'dose_outside_range', true, null, null, n = 2, 'coach', 'tie', $2, 'coach', '2026-12-19T12:00:00Z' from generate_series(1, 2) as n order by n`,
      [ORG, COACH.accountId],
    );
    expect(((await get(COACH, null)).body as unknown as Reading).gym.dose_outside_range).toMatchObject({ drafts_hold: true });
    // A setter nobody can name (no membership) reads null in the history, never the floor phrase; a named setter reads their name.
    await activeClient!.query(
      `insert into pilot.nutrition_recovery_gym_rule_settings (organization_id, setting_id, rule_key, enabled, threshold, min_days, drafts_hold, source_key, reason, set_by_account_id, set_by_role, set_at)
       values ($1, 'unnamed-1', 'dose_outside_range', true, null, null, false, 'coach', 'unnamed setter', 'acct-rs-unnamed', 'coach', '2026-12-19T13:00:00Z')`,
      [ORG],
    );
    await activeClient!.query(
      `insert into pilot.account_profiles (organization_id, account_id, staff_display_name) values ($2, $1, 'Jordan Rivera')`,
      [COACH.accountId, ORG],
    );
    const read = (await get(COACH, null)).body;
    const named = (read as unknown as { gym_history: Array<{ reason: string; set_by_name: string | null }> }).gym_history;
    expect(named.find((row) => row.reason === 'unnamed setter')?.set_by_name).toBeNull();
    expect(named.find((row) => row.reason === 'Gym default for camp')?.set_by_name).toBe('Coach Jordan Rivera');
    expect(JSON.stringify(named)).not.toMatch(/A coach|Your coach/);
    // The writer's account id never leaves the server: not in a read, not in the answer to a write.
    expect(JSON.stringify(read)).not.toMatch(/_by_account_id/);
    expect(JSON.stringify(first.body)).not.toMatch(/_by_account_id/);
    // Another gym sees none of this.
    expect(Object.values(((await get(OTHER_GYM_COACH, null)).body as unknown as Reading).gym).every((row) => row === null)).toBe(true);
  });

  test('an athlete override replaces the whole setting, and a removal makes the athlete follow the gym again, later changes included', async () => {
    await useFreshDatabase('rs_athlete');
    await setGym(COACH, { min_days: 5, drafts_hold: false });
    let reading = (await get(COACH, ATHLETE_A)).body as unknown as Reading;
    expect(effectiveOf(reading, 'sleep_below_target')).toMatchObject({ origin: 'gym', setting: { min_days: 5 } });
    expect(effectiveOf(reading, 'dose_outside_range')).toMatchObject({ origin: 'none', setting: null });
    // An override: its day count is its own (a null in it would mean none, not the gym's).
    const override = await setAthlete(COACH, ATHLETE_A, { min_days: 2, drafts_hold: true, source_key: 'S99' });
    expect(override.body).toMatchObject({ ok: true, removed: false, setting: { enabled: true, min_days: 2, drafts_hold: true, source_key: 'coach', set_by_role: 'coach' } });
    reading = (await get(COACH, ATHLETE_A)).body as unknown as Reading;
    expect(effectiveOf(reading, 'sleep_below_target')).toMatchObject({ origin: 'athlete', setting: { min_days: 2, drafts_hold: true } });
    expect(reading.athlete!.overrides.sleep_below_target).toMatchObject({ min_days: 2 });
    // A later gym change does not touch the override.
    await setGym(ORG_ADMIN, { min_days: 7 });
    expect(effectiveOf((await get(COACH, ATHLETE_A)).body as unknown as Reading, 'sleep_below_target')).toMatchObject({ origin: 'athlete', setting: { min_days: 2 } });
    // The other athlete follows the gym.
    expect(effectiveOf((await get(COACH, ATHLETE_B)).body as unknown as Reading, 'sleep_below_target')).toMatchObject({ origin: 'gym', setting: { min_days: 7 } });
    // A removal: all four null. The athlete follows the gym again, and a later gym change shows.
    const removal = await setAthlete(ORG_ADMIN, ATHLETE_A, { enabled: null, threshold: null, min_days: null, drafts_hold: null, reason: 'Back to the gym default' });
    expect(removal.body).toMatchObject({ ok: true, removed: true, setting: { enabled: null, threshold: null, min_days: null, drafts_hold: null, set_by_role: 'organization_admin' } });
    reading = (await get(COACH, ATHLETE_A)).body as unknown as Reading;
    expect(reading.athlete!.overrides.sleep_below_target).toBeNull();
    expect(effectiveOf(reading, 'sleep_below_target')).toMatchObject({ origin: 'gym', setting: { min_days: 7 } });
    await setGym(COACH, { min_days: 6 });
    expect(effectiveOf((await get(COACH, ATHLETE_A)).body as unknown as Reading, 'sleep_below_target')).toMatchObject({ origin: 'gym', setting: { min_days: 6 } });
    // An override switched off wins too: this athlete has the rule off while the gym has it on.
    await setAthlete(COACH, ATHLETE_A, { enabled: false, min_days: null, drafts_hold: false, reason: 'Injured' });
    expect(effectiveOf((await get(COACH, ATHLETE_A)).body as unknown as Reading, 'sleep_below_target')).toMatchObject({ origin: 'athlete', setting: { enabled: false } });
    expect(await count('nutrition_recovery_athlete_rule_settings')).toBe(3);
    expect(((await get(COACH, ATHLETE_A)).body as unknown as Reading).athlete_history).toHaveLength(3);
    expect(((await get(COACH, ATHLETE_B)).body as unknown as Reading).athlete_history).toHaveLength(0);
  });

  test('refuses a body that is incomplete or wrong, and writes nothing', async () => {
    await useFreshDatabase('rs_validation');
    const gymBad: Array<[string, Record<string, unknown>]> = [
      ['no reason', { reason: undefined }], ['blank reason', { reason: '   ' }], ['reason too long', { reason: 'r'.repeat(501) }], ['reason not text', { reason: 5 }],
      ['enabled left out', { enabled: undefined }], ['threshold left out', { threshold: undefined }], ['min_days left out', { min_days: undefined }], ['drafts_hold left out', { drafts_hold: undefined }],
      ['enabled null on a gym default', { enabled: null }], ['drafts_hold null on a gym default', { drafts_hold: null }],
      ['enabled as text', { enabled: 'true' }], ['threshold as text', { threshold: '5' }], ['min_days as text', { min_days: '3' }],
      ['unknown rule', { rule_key: 'energy' }], ['no rule', { rule_key: undefined }], ['rule not text', { rule_key: 5 }],
      ['threshold over the bound', { threshold: 100001 }], ['negative threshold', { threshold: -1 }], ['four decimals', { threshold: 1.2345 }],
      ['min_days zero', { min_days: 0 }], ['min_days 61', { min_days: 61 }], ['min_days a fraction', { min_days: 2.5 }],
      ['a day-count rule switched on with no day count', { min_days: null }],
      ['a day count above the 7-day window', { min_days: 8 }],
      ['a coach-band rule switched on with no threshold', { rule_key: 'checkin_soreness_band', threshold: null, min_days: null }],
      ['a band threshold above the 1 to 5 scale', { rule_key: 'checkin_soreness_band', threshold: 6, min_days: null }],
      ['a band threshold below the 1 to 5 scale', { rule_key: 'session_quality_band', threshold: 0.5, min_days: null }],
      ['unknown action', { action: 'delete' }], ['no action', { action: undefined }],
    ];
    for (const [label, over] of gymBad) {
      const body: Record<string, unknown> = { action: 'set_gym_rule', rule_key: 'sleep_below_target', enabled: true, threshold: null, min_days: 3, drafts_hold: false, reason: 'ok', ...over };
      for (const key of Object.keys(body)) if (body[key] === undefined) delete body[key];
      expect({ label, status: (await post(COACH, body)).status }).toEqual({ label, status: 400 });
    }
    const athleteBad: Array<[string, Record<string, unknown>]> = [
      ['no athlete', { athlete_id: undefined }], ['enabled set, drafts_hold null', { drafts_hold: null }], ['drafts_hold set, enabled null', { enabled: null }],
      ['a removal with a day count left in', { enabled: null, threshold: null, min_days: 3, drafts_hold: null }],
      ['a removal with no reason', { enabled: null, threshold: null, min_days: null, drafts_hold: null, reason: ' ' }],
      ['a removal with a field left out', { enabled: null, threshold: null, min_days: null, drafts_hold: undefined }],
      ['a day-count rule switched on with no day count', { min_days: null }],
      ['a day count above the 7-day window', { min_days: 8 }],
    ];
    for (const [label, over] of athleteBad) {
      const body: Record<string, unknown> = { action: 'set_athlete_rule', athlete_id: ATHLETE_A, rule_key: 'sleep_below_target', enabled: true, threshold: null, min_days: 2, drafts_hold: true, reason: 'ok', ...over };
      for (const key of Object.keys(body)) if (body[key] === undefined) delete body[key];
      expect({ label, status: (await post(COACH, body)).status }).toEqual({ label, status: 400 });
    }
    expect((await post(COACH, 'not an object')).status).toBe(400);
    // A blank athlete_id on a read is a mistake, not a request for the gym view.
    expect((await get(COACH, '')).status).toBe(400);
    expect(await count('nutrition_recovery_gym_rule_settings')).toBe(0);
    expect(await count('nutrition_recovery_athlete_rule_settings')).toBe(0);
  });

  test('the database itself refuses the half-null rows the module refuses', async () => {
    const client = await useFreshDatabase('rs_constraints');
    const insert = (enabled: boolean | null, draftsHold: boolean | null, minDays: number | null) => client.query(
      `insert into pilot.nutrition_recovery_athlete_rule_settings (organization_id, setting_id, athlete_id, rule_key, enabled, threshold, min_days, drafts_hold, source_key, reason, set_by_account_id, set_by_role, set_at)
       values ($1, gen_random_uuid()::text, $2, 'sleep_below_target', $3, null, $4, $5, 'coach', 'r', $6, 'coach', now())`,
      [ORG, ATHLETE_A, enabled, minDays, draftsHold, COACH.accountId],
    );
    await expect(insert(null, null, 3)).rejects.toThrow(/inherit_check/);
    await expect(insert(true, null, null)).rejects.toThrow(/inherit_check/);
    await expect(insert(null, null, null)).resolves.toBeDefined();
  });

  test('each write records an audit row naming the actor, in the same transaction, with ids and flags only', async () => {
    const client = await useFreshDatabase('rs_audit');
    await setGym(COACH, { reason: 'private gym reason words', min_days: 4 });
    await setAthlete(ORG_ADMIN, ATHLETE_A, { reason: 'private athlete reason words', min_days: 6 });
    await setAthlete(COACH, ATHLETE_A, { enabled: null, threshold: null, min_days: null, drafts_hold: null, reason: 'zzz-removal-reason' });
    const rows = (await client.query(
      `select event_type, actor_account_id, actor_role, organization_id, entity_type, details
         from pilot.audit_events where entity_type in ('nutrition_recovery_gym_rule_setting', 'nutrition_recovery_athlete_rule_setting') order by created_at, entity_type`,
    )).rows;
    expect(rows.map((r: { entity_type: string }) => r.entity_type).sort()).toEqual([
      'nutrition_recovery_athlete_rule_setting', 'nutrition_recovery_athlete_rule_setting', 'nutrition_recovery_gym_rule_setting',
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ event_type: 'create', organization_id: ORG });
      expect(JSON.stringify(row.details)).not.toMatch(/private|zzz|\b4\b|\b6\b/);
      expect(Object.keys(row.details).sort()).toEqual(row.entity_type === 'nutrition_recovery_gym_rule_setting' ? ['enabled', 'rule_key'] : ['athlete_id', 'removed', 'rule_key']);
    }
    expect(rows.filter((r: { actor_role: string }) => r.actor_role === 'organization_admin')).toHaveLength(1);
    // The audit row rolls back with a failed write: nothing is audited for a refused body.
    expect((await setGym(COACH, { reason: '' })).status).toBe(400);
    expect((await client.query(`select count(*)::int as n from pilot.audit_events where entity_type = 'nutrition_recovery_gym_rule_setting'`)).rows[0].n).toBe(1);
  });
});
