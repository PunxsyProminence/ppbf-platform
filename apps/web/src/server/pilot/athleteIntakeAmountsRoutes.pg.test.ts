// Real PostgreSQL test for NUTRI-2 N2-7 part a: athleteIntakeAmounts.ts and its two routes, /api/pilot/athlete/intake-amounts (GET, POST) and
// /api/pilot/coach/athlete-intake-amounts (GET, POST), on top of migration M3 (pilot.athlete_intake_amounts).
//
// WHAT IS REAL AND WHAT IS FAKED. requirePrincipal is faked (there is no session store), and './db' is routed into a disposable embedded Postgres
// (the athleteNutritionLogRoutes.pg.test.ts pattern). Everything between is the shipped code: the route handlers, the real requireRole and
// assertActorCanAccessAthlete, the module's SQL, the real audit writer and the real jsonError. What it proves: the role matrix (only an athlete uses the
// athlete route, bound to their own athlete id; the gym's coaches, the organization admin and admin READ on the coach route; only a COACH corrects; every
// other role, another gym, a deleted and an unknown athlete are refused); a day is one append-only chain with one newest row (a second first row and a
// second correction of one row are 409s); a coach's correction is a new row, the original kept, and reads back as written_by staff; the bounds, decimals
// and types; the audit rows carry ids only. It never connects to production or staging.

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

import { GET as ownGet, POST as ownPost } from '../../../app/api/pilot/athlete/intake-amounts/route';
import { GET as staffGet, POST as staffPost } from '../../../app/api/pilot/coach/athlete-intake-amounts/route';
import type { PilotPrincipal } from './auth';
import type { PilotRole } from './contracts';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-intake-amount-routes-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-amt';
const OTHER_ORG = 'org-amt-other';
const ATHLETE_A = 'ath-ia-a';
const ATHLETE_B = 'ath-ia-b';
const DELETED_ATHLETE = 'ath-ia-deleted';
const RECORD_COACH_PREFIX = 'acct-ia-record-coach-';
const PARENT_ACCOUNT = 'acct-ia-parent';

const mockRequirePrincipal = requirePrincipal as jest.Mock;

function principal(role: PilotRole, accountId: string, organizationId = ORG, athleteId: string | null = null): PilotPrincipal {
  return { accountId, role, organizationId, athleteId, sessionToken: 'test', authProvider: 'microsoft' };
}

// A coach reaches the whole gym (issue #1480): these are not the coach of record of anyone.
const COACH = principal('coach', 'acct-ia-coach');
const OTHER_COACH = principal('coach', 'acct-ia-coach-2');
const ORG_ADMIN = principal('organization_admin', 'acct-ia-org-admin');
const ADMIN = principal('admin', 'acct-ia-admin');
const INACTIVE_COACH = principal('coach', 'acct-ia-inactive-coach');
const AS_A = principal('athlete', 'acct-ia-a', ORG, ATHLETE_A);
const AS_B = principal('athlete', 'acct-ia-b', ORG, ATHLETE_B);
const OTHER_GYM_COACH = principal('coach', 'acct-ia-other-coach', OTHER_ORG);
const OTHER_GYM_ADMIN = principal('organization_admin', 'acct-ia-other-admin', OTHER_ORG);
const NO_ACCESS: Array<[string, PilotPrincipal]> = [
  ['athlete', AS_A],
  ['parent', principal('parent', PARENT_ACCOUNT)],
  ['platform_owner', principal('platform_owner', 'acct-ia-owner')],
  ['board', principal('board', 'acct-ia-board')],
  ['volunteer', principal('volunteer', 'acct-ia-volunteer')],
  ['staff', principal('staff', 'acct-ia-staff')],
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
     values ($1, $2, 'Amounts Athlete', $3, 'fly', 'active', 'contact', true, $4, now(), now(), $5)`,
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
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-ia-1', $2, 'Linked Guardian')`,
    [ORG, PARENT_ACCOUNT],
  );
  await client.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-ia-1', $2, 'parent')`,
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

const OWN = 'http://localhost/api/pilot/athlete/intake-amounts';
const STAFF = 'http://localhost/api/pilot/coach/athlete-intake-amounts';
async function ownPostAs(as: PilotPrincipal, body: unknown): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  return answer(await ownPost(new NextRequest(OWN, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })));
}
async function ownGetAs(as: PilotPrincipal): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  return answer(await ownGet(new NextRequest(OWN)));
}
async function staffPostAs(as: PilotPrincipal, body: unknown): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  return answer(await staffPost(new NextRequest(STAFF, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })));
}
async function staffGetAs(as: PilotPrincipal, athleteId: string | null): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  const query = athleteId === null ? '' : `?athlete_id=${encodeURIComponent(athleteId)}`;
  return answer(await staffGet(new NextRequest(`${STAFF}${query}`)));
}
type Day = { amount_id: string; logged_on: string; energy_kcal: number | null; protein_g: number | null; carbohydrate_g: number | null; fat_g: number | null; fluid_ml: number | null; supersedes_amount_id: string | null; written_by: string };
const days = (a: Answer) => a.body.days as Day[];
const DAY = { energy_kcal: 2400, protein_g: 150.5, carbohydrate_g: 300, fat_g: 70, fluid_ml: 3000 };
async function count(): Promise<number> {
  return Number((await activeClient!.query('select count(*)::int as n from pilot.athlete_intake_amounts')).rows[0].n);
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


describe('athlete intake amounts, through the athlete route and the coach route', () => {
  test('the athlete route: only an athlete, bound to their own id; every other role is refused', async () => {
    await useFreshDatabase('ia_own_roles');
    expect((await ownPostAs(AS_A, DAY)).status).toBe(200);
    // Another athlete never sees it, and a body athlete_id changes nothing: the id is the sign-in's.
    expect(days(await ownGetAs(AS_B))).toHaveLength(0);
    expect((await ownPostAs(AS_B, { ...DAY, athlete_id: ATHLETE_A, energy_kcal: 1000 })).status).toBe(200);
    expect(days(await ownGetAs(AS_A))).toHaveLength(1);
    expect((await ownGetAs(AS_A)).cacheControl).toBe('private, no-store');
    const rows = (await activeClient!.query('select athlete_id from pilot.athlete_intake_amounts order by created_at')).rows.map((r) => r.athlete_id);
    expect(rows).toEqual([ATHLETE_A, ATHLETE_B]);
    const refusals = new Set<string>();
    for (const who of [COACH, ORG_ADMIN, ADMIN, principal('parent', PARENT_ACCOUNT), principal('platform_owner', 'acct-ia-owner'), principal('volunteer', 'acct-ia-volunteer')]) {
      const reading = await ownGetAs(who);
      const writing = await ownPostAs(who, DAY);
      expect({ role: who.role, read: reading.status, write: writing.status }).toEqual({ role: who.role, read: 403, write: 403 });
      refusals.add(String(reading.body.error));
    }
    expect(await count()).toBe(2);
  });

  test('the coach route: the gym\'s coaches, the organization admin and admin read; only a coach corrects; everyone else and every unreachable athlete is refused', async () => {
    await useFreshDatabase('ia_staff_roles');
    const first = days(await (async () => { await ownPostAs(AS_A, DAY); return ownGetAs(AS_A); })())[0];
    for (const who of [COACH, OTHER_COACH, ORG_ADMIN, ADMIN]) {
      const read = await staffGetAs(who, ATHLETE_A);
      expect({ role: who.accountId, status: read.status, days: days(read).length }).toEqual({ role: who.accountId, status: 200, days: 1 });
      expect(read.cacheControl).toBe('private, no-store');
    }
    for (const [label, who] of NO_ACCESS) {
      expect({ label, read: (await staffGetAs(who, ATHLETE_A)).status }).toEqual({ label, read: 403 });
      expect({ label, write: (await staffPostAs(who, { athlete_id: ATHLETE_A, corrects_amount_id: first.amount_id, ...DAY })).status }).toEqual({ label, write: 403 });
    }
    // The organization admin and admin read but do not correct.
    for (const who of [ORG_ADMIN, ADMIN]) {
      expect((await staffPostAs(who, { athlete_id: ATHLETE_A, corrects_amount_id: first.amount_id, ...DAY })).status).toBe(403);
    }
    // Another gym's staff, a deleted athlete and an unknown id are refused with one message.
    const messages = new Set<string>();
    for (const [who, athlete] of [[OTHER_GYM_COACH, ATHLETE_B], [OTHER_GYM_ADMIN, ATHLETE_B], [COACH, DELETED_ATHLETE], [COACH, 'no-such-athlete']] as const) {
      const read = await staffGetAs(who, athlete);
      expect({ who: who.accountId, athlete, status: read.status }).toEqual({ who: who.accountId, athlete, status: 403 });
      messages.add(String(read.body.error));
      const write = await staffPostAs(who, { athlete_id: athlete, corrects_amount_id: first.amount_id, ...DAY });
      expect(write.status).toBe(403);
      // A non-coach's write is stopped earlier, by requireRole, with its own message; a coach's reaches the athlete gate.
      if (who.role === 'coach') messages.add(String(write.body.error));
    }
    expect(messages.size).toBe(1);
    // The other gym has an athlete with the same id: they reach their own, and none of this gym's rows are in it (every query is scoped by organization).
    expect(days(await staffGetAs(OTHER_GYM_COACH, ATHLETE_A))).toHaveLength(0);
    expect((await staffGetAs(COACH, null)).status).toBe(400);
    expect(await count()).toBe(1);
  });

  test('a day is one append-only chain: a second first row and a second correction are 409s; a correction keeps the original and the day', async () => {
    const client = await useFreshDatabase('ia_chain');
    expect((await ownPostAs(AS_A, DAY)).status).toBe(200);
    const again = await ownPostAs(AS_A, DAY);
    expect(again.status).toBe(409);
    expect(String(again.body.error)).toMatch(/Correct them instead/);
    const original = days(await ownGetAs(AS_A))[0];
    expect(original).toMatchObject({ ...DAY, supersedes_amount_id: null, written_by: 'athlete' });
    // The athlete corrects their own day.
    const own = await ownPostAs(AS_A, { corrects_amount_id: original.amount_id, energy_kcal: 2500, fluid_ml: 3500 });
    expect(own.status).toBe(200);
    expect((own.body.day as Day)).toMatchObject({ energy_kcal: 2500, protein_g: null, fluid_ml: 3500, supersedes_amount_id: original.amount_id, logged_on: original.logged_on, written_by: 'athlete' });
    // The original is still there, and only the newest shows.
    expect(await count()).toBe(2);
    expect(days(await ownGetAs(AS_A))).toHaveLength(1);
    // A second correction of the SAME row is stale.
    const stale = await ownPostAs(AS_A, { corrects_amount_id: original.amount_id, energy_kcal: 1 });
    expect(stale.status).toBe(409);
    expect(String(stale.body.error)).toMatch(/already corrected/);
    expect((await staffPostAs(COACH, { athlete_id: ATHLETE_A, corrects_amount_id: original.amount_id, energy_kcal: 1 })).status).toBe(409);
    // A coach corrects the newest row: a new row, the athlete's rows kept, written_by staff.
    const newest = days(await ownGetAs(AS_A))[0];
    const coach = await staffPostAs(COACH, { athlete_id: ATHLETE_A, corrects_amount_id: newest.amount_id, energy_kcal: 2600, protein_g: 160 });
    expect(coach.status).toBe(200);
    expect(coach.body.day).toMatchObject({ energy_kcal: 2600, protein_g: 160, fat_g: null, written_by: 'staff', logged_on: original.logged_on });
    expect(await count()).toBe(3);
    expect(days(await ownGetAs(AS_A)).map((d) => d.written_by)).toEqual(['staff']);
    expect(days(await staffGetAs(ORG_ADMIN, ATHLETE_A)).map((d) => d.written_by)).toEqual(['staff']);
    // Nothing was updated or deleted: the original row is exactly as typed.
    const stored = (await client.query('select energy_kcal, protein_g::float8 as protein_g from pilot.athlete_intake_amounts where amount_id = $1', [original.amount_id])).rows[0];
    expect(stored).toEqual({ energy_kcal: 2400, protein_g: 150.5 });
  });

  test('athlete_version: a staff row carries the athlete\'s own latest earlier numbers from its chain (never another staff row\'s), on the athlete route, the coach route and the coach\'s save answer; every other row says null', async () => {
    const client = await useFreshDatabase('ia_version');
    // One day, one chain: the athlete's first numbers, the athlete's own correction, then two coach corrections.
    const first = await ownPostAs(AS_A, DAY);
    expect(first.body.day).toMatchObject({ written_by: 'athlete', athlete_version: null });
    const firstId = (first.body.day as Day).amount_id;
    const own = await ownPostAs(AS_A, { corrects_amount_id: firstId, energy_kcal: 2500, protein_g: 155, fluid_ml: 3500 });
    expect((own.body.day as { athlete_version: unknown }).athlete_version).toBeNull();
    const ownId = (own.body.day as Day).amount_id;
    const c1 = await staffPostAs(COACH, { athlete_id: ATHLETE_A, corrects_amount_id: ownId, energy_kcal: 2600 });
    // The coach's save answer carries it too: the athlete's latest numbers are the second row (a1 is older).
    expect(c1.body.day).toMatchObject({ written_by: 'staff', athlete_version: { amount_id: ownId, energy_kcal: 2500, protein_g: 155, carbohydrate_g: null, fat_g: null, fluid_ml: 3500 } });
    const c1Id = (c1.body.day as Day).amount_id;
    const c2 = await staffPostAs(COACH, { athlete_id: ATHLETE_A, corrects_amount_id: c1Id, energy_kcal: 2700, protein_g: 170 });
    // A second coach correction still points at the athlete's own numbers, not at the first coach row.
    expect((c2.body.day as { athlete_version: { amount_id: string } }).athlete_version.amount_id).toBe(ownId);
    for (const read of [await ownGetAs(AS_A), await staffGetAs(COACH, ATHLETE_A), await staffGetAs(ORG_ADMIN, ATHLETE_A)]) {
      const rows = read.body.days as Array<Day & { athlete_version: Record<string, unknown> | null }>;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ written_by: 'staff', energy_kcal: 2700, athlete_version: { amount_id: ownId, energy_kcal: 2500, protein_g: 155, fluid_ml: 3500 } });
      expect(Object.keys(rows[0].athlete_version!).sort()).toEqual(['amount_id', 'carbohydrate_g', 'energy_kcal', 'fat_g', 'fluid_ml', 'protein_g', 'written_at']);
    }
    // Rows the athlete wrote, a day staff wrote first, and a writer whose account is gone (reads staff, keeps the athlete's earlier numbers).
    await client.query(
      `insert into pilot.athlete_intake_amounts (organization_id, amount_id, athlete_id, logged_on, energy_kcal, supersedes_amount_id, created_by_account_id, created_at)
       values ($1, 'mine', $2, '2026-10-01', 2000, null, 'acct-ia-a', '2026-10-01 08:00+00'),
              ($1, 'staff-first', $2, '2026-10-02', 1900, null, 'acct-ia-coach', '2026-10-02 08:00+00'),
              ($1, 'gone-1', $2, '2026-10-03', 1800, null, 'acct-ia-a', '2026-10-03 08:00+00'),
              ($1, 'gone-2', $2, '2026-10-03', 1700, 'gone-1', 'acct-ia-nobody', '2026-10-03 09:00+00')`,
      [ORG, ATHLETE_A],
    );
    // Another athlete's chain never leaks into this one (same id shape, different athlete).
    await client.query(
      `insert into pilot.athlete_intake_amounts (organization_id, amount_id, athlete_id, logged_on, energy_kcal, supersedes_amount_id, created_by_account_id, created_at)
       values ($1, 'b-mine', $2, '2026-10-01', 111, null, 'acct-ia-b', '2026-10-01 08:00+00'), ($1, 'b-coach', $2, '2026-10-01', 222, 'b-mine', 'acct-ia-coach', '2026-10-01 09:00+00')`,
      [ORG, ATHLETE_B],
    );
    const byId = Object.fromEntries((days(await ownGetAs(AS_A)) as Array<Day & { athlete_version: { amount_id: string; energy_kcal: number } | null }>).map((d) => [d.amount_id, d]));
    expect(byId.mine).toMatchObject({ written_by: 'athlete', athlete_version: null });
    expect(byId['staff-first']).toMatchObject({ written_by: 'staff', athlete_version: null });
    expect(byId['gone-2']).toMatchObject({ written_by: 'staff', energy_kcal: 1700, athlete_version: { amount_id: 'gone-1', energy_kcal: 1800 } });
    const theirs = (await ownGetAs(AS_B)).body.days as Array<{ amount_id: string; athlete_version: { amount_id: string; energy_kcal: number } | null }>;
    expect(theirs).toHaveLength(1);
    expect(theirs[0]).toMatchObject({ amount_id: 'b-coach', athlete_version: { amount_id: 'b-mine', energy_kcal: 111 } });
  });

  test('the coach reader names who wrote a staff row (written_by_name, the targets route\'s name source); the athlete\'s own rows and the athlete route carry no name and no account id', async () => {
    const client = await useFreshDatabase('ia_names');
    // The typed name is read only for an active membership here in a role that may carry a name (storedStaffNameSql); COACH is named, OTHER_COACH is not.
    await client.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true) on conflict do nothing`, [COACH.accountId, ORG]);
    await client.query(`insert into pilot.account_profiles (organization_id, account_id, staff_display_name) values ($1, $2, 'Jordan Rivera') on conflict do nothing`, [ORG, COACH.accountId]);
    expect((await ownPostAs(AS_A, DAY)).status).toBe(200);
    const mine = days(await ownGetAs(AS_A))[0];
    for (const who of [COACH, ORG_ADMIN, ADMIN]) expect((days(await staffGetAs(who, ATHLETE_A))[0] as Record<string, unknown>)).toMatchObject({ written_by: 'athlete', written_by_name: null });
    expect((await staffPostAs(COACH, { athlete_id: ATHLETE_A, corrects_amount_id: mine.amount_id, energy_kcal: 2600 })).status).toBe(200);
    const next = days(await ownGetAs(AS_A))[0];
    expect((await staffPostAs(OTHER_COACH, { athlete_id: ATHLETE_A, corrects_amount_id: next.amount_id, energy_kcal: 2700 })).status).toBe(200);
    const staffRows = days(await staffGetAs(ORG_ADMIN, ATHLETE_A)) as Array<Record<string, unknown>>;
    expect(staffRows).toEqual([expect.objectContaining({ written_by: 'staff', written_by_name: null, energy_kcal: 2700 })]);
    // Name the second writer too: the typed name shows, one lookup per distinct account.
    await client.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true) on conflict do nothing`, [OTHER_COACH.accountId, ORG]);
    await client.query(`insert into pilot.account_profiles (organization_id, account_id, staff_display_name) values ($1, $2, 'Sam Ortiz') on conflict do nothing`, [ORG, OTHER_COACH.accountId]);
    expect((days(await staffGetAs(COACH, ATHLETE_A))[0] as Record<string, unknown>).written_by_name).toBe('Coach Sam Ortiz');
    const staffText = JSON.stringify((await staffGetAs(ORG_ADMIN, ATHLETE_A)).body);
    const ownText = JSON.stringify((await ownGetAs(AS_A)).body);
    for (const text of [staffText, ownText]) {
      expect(text).not.toContain('created_by_account_id');
      expect(text).not.toContain(COACH.accountId);
      expect(text).not.toContain(OTHER_COACH.accountId);
    }
    expect(ownText).not.toContain('written_by_name');
    expect(ownText).not.toContain('Jordan');
  });

  test('a coach corrects any day, never creates one, and never reaches another athlete\'s row', async () => {
    const client = await useFreshDatabase('ia_coach_any_day');
    await client.query(
      `insert into pilot.athlete_intake_amounts (organization_id, amount_id, athlete_id, logged_on, energy_kcal, created_by_account_id, created_at)
       values ($1, 'old-day', $2, '2026-01-05', 1800, $3, now()), ($1, 'b-day', $4, '2026-01-05', 1900, $3, now())`,
      [ORG, ATHLETE_A, AS_A.accountId, ATHLETE_B],
    );
    const fixed = await staffPostAs(COACH, { athlete_id: ATHLETE_A, corrects_amount_id: 'old-day', energy_kcal: 2000 });
    expect(fixed.status).toBe(200);
    expect(fixed.body.day).toMatchObject({ logged_on: '2026-01-05', energy_kcal: 2000, written_by: 'staff' });
    // A coach never creates a first row.
    const create = await staffPostAs(COACH, { athlete_id: ATHLETE_A, energy_kcal: 2000 });
    expect(create.status).toBe(400);
    expect(String(create.body.error)).toMatch(/corrects an existing day/);
    // A row that is another athlete's is not found, and no row is written.
    const wrong = await staffPostAs(COACH, { athlete_id: ATHLETE_A, corrects_amount_id: 'b-day', energy_kcal: 1 });
    expect(wrong.status).toBe(404);
    expect((await ownPostAs(AS_A, { corrects_amount_id: 'b-day', energy_kcal: 1 })).status).toBe(404);
    expect((await ownPostAs(AS_A, { corrects_amount_id: 'no-such-row', energy_kcal: 1 })).status).toBe(404);
    expect(await count()).toBe(3);
  });

  test('numbers are bounded, typed and not silently rounded; a first day needs one number; a correction may clear them all', async () => {
    await useFreshDatabase('ia_validation');
    const bad: Array<[string, Record<string, unknown>]> = [
      ['empty first day', {}],
      ['all null first day', { energy_kcal: null, protein_g: null }],
      ['energy over the bound', { energy_kcal: 20001 }],
      ['negative energy', { energy_kcal: -1 }],
      ['fractional energy', { energy_kcal: 2400.5 }],
      ['protein over the bound', { protein_g: 2000.1 }],
      ['two decimals of grams', { fat_g: 10.25 }],
      ['fluid over the bound', { fluid_ml: 20001 }],
      ['a string number', { energy_kcal: '2400' }],
      ['a boolean', { protein_g: true }],
      ['a bad correction id', { corrects_amount_id: 12, energy_kcal: 1 }],
    ];
    for (const [label, body] of bad) {
      expect({ label, status: (await ownPostAs(AS_A, body)).status }).toEqual({ label, status: 400 });
    }
    expect((await ownPostAs(AS_A, 'not an object')).status).toBe(400);
    expect(await count()).toBe(0);
    // The bounds themselves are inside.
    const edge = await ownPostAs(AS_A, { energy_kcal: 20000, protein_g: 2000, carbohydrate_g: 0, fat_g: 0.1, fluid_ml: 20000 });
    expect(edge.status).toBe(200);
    expect(edge.body.day).toMatchObject({ energy_kcal: 20000, protein_g: 2000, carbohydrate_g: 0, fat_g: 0.1, fluid_ml: 20000 });
    // A correction may clear every number: a legitimate answer.
    const cleared = await ownPostAs(AS_A, { corrects_amount_id: (edge.body.day as Day).amount_id });
    expect(cleared.status).toBe(200);
    expect(cleared.body.day).toMatchObject({ energy_kcal: null, protein_g: null, carbohydrate_g: null, fat_g: null, fluid_ml: null });
  });

  test('each save records an audit row naming the actor, with ids only, in the same transaction', async () => {
    const client = await useFreshDatabase('ia_audit');
    const first = (await ownPostAs(AS_A, { energy_kcal: 4321, protein_g: 123.4 })).body.day as Day;
    await staffPostAs(COACH, { athlete_id: ATHLETE_A, corrects_amount_id: first.amount_id, energy_kcal: 8765 });
    const rows = (await client.query(
      `select event_type, actor_account_id, actor_role, organization_id, entity_type, details
         from pilot.audit_events where entity_type = 'athlete_intake_amount' order by created_at`,
    )).rows;
    expect(rows.map((r) => [r.event_type, r.actor_role])).toEqual([['create', 'athlete'], ['update', 'coach']]);
    for (const row of rows) {
      expect(row.organization_id).toBe(ORG);
      expect(JSON.stringify(row.details)).not.toMatch(/4321|8765|123\.4/);
      expect(Object.keys(row.details).sort()).toEqual(['amount_id', 'athlete_id', 'supersedes_amount_id']);
    }
    // A refused body writes no audit row.
    expect((await ownPostAs(AS_A, { energy_kcal: -5 })).status).toBe(400);
    expect((await client.query(`select count(*)::int as n from pilot.audit_events where entity_type = 'athlete_intake_amount'`)).rows[0].n).toBe(2);
  });
});
