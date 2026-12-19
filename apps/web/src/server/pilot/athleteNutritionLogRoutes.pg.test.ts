// Real PostgreSQL test for NUTRI-1 PR 7: athleteNutritionLogs.ts and its two athlete routes,
// /api/pilot/athlete/supplements and /api/pilot/athlete/intake-log (GET, POST each), on top of
// #2859's and #2860's tables.
//
// WHAT IS REAL AND WHAT IS FAKED. requirePrincipal is faked (there is no session store), and './db'
// is routed into a disposable embedded Postgres (the athleteSessionLogRoutes.pg.test.ts pattern;
// withTransaction runs a real BEGIN/COMMIT/ROLLBACK). Everything between is the shipped code: the
// route handlers, the real requireRole and assertActorCanAccessAthlete, the module's SQL, the real
// audit writer and the real jsonError. So each status below is the one a caller would receive.
//
// What it proves: the role matrix on both routes (only the athlete, only their own; every other
// role, another gym, an unlinked sign-in and a deleted athlete refused before anything is read or
// written); words only and append only (a blank product is a 400, blank optional text is stored as
// null, a correction writes a NEW row and the original stays, readers see only rows nothing
// replaces, a stale correction is a 409, someone else's entry is a 404); the intake day (today's
// first row only, a second first row for the day is a 409 that says to correct it, an empty first
// row is a 400, a correction may clear every field and keeps its day); a youth logs their own;
// one audit row per save by ids only. It never connects to production or staging.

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

import { GET as intakeGet, POST as intakePost } from '../../../app/api/pilot/athlete/intake-log/route';
import { GET as supplementsGet, POST as supplementsPost } from '../../../app/api/pilot/athlete/supplements/route';
import type { PilotPrincipal } from './auth';
import type { PilotRole } from './contracts';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-session-log-routes-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-nutrition-routes';
const OTHER_ORG = 'org-nutrition-routes-other';
const ATHLETE_A = 'ath-nut-a'; // in both gyms (pilot.athletes' key is composite)
const ATHLETE_B = 'ath-nut-b';
const DELETED_ATHLETE = 'ath-nut-deleted';
const RECORD_COACH_PREFIX = 'acct-nut-record-coach-';
const PARENT_ACCOUNT = 'acct-nut-parent';

const mockRequirePrincipal = requirePrincipal as jest.Mock;

function principal(role: PilotRole, accountId: string, organizationId = ORG, athleteId: string | null = null): PilotPrincipal {
  return { accountId, role, organizationId, athleteId, sessionToken: 'test', authProvider: 'microsoft' };
}

const AS_A = principal('athlete', 'acct-nut-a', ORG, ATHLETE_A);
const AS_B = principal('athlete', 'acct-nut-b', ORG, ATHLETE_B);
const AS_A_OTHER_GYM = principal('athlete', 'acct-nut-a-other', OTHER_ORG, ATHLETE_A);
const AS_DELETED = principal('athlete', 'acct-nut-deleted', ORG, DELETED_ATHLETE);
const AS_UNLINKED_ATHLETE = principal('athlete', 'acct-nut-unlinked', ORG, null);
const NOT_ATHLETES: Array<[string, PilotPrincipal]> = [
  ['coach', principal('coach', 'acct-nut-coach')],
  ['organization_admin', principal('organization_admin', 'acct-nut-org-admin')],
  ['admin', principal('admin', 'acct-nut-admin')],
  ['parent', principal('parent', PARENT_ACCOUNT)],
  ['platform_owner', principal('platform_owner', 'acct-nut-owner')],
  ['board', principal('board', 'acct-nut-board')],
  ['volunteer', principal('volunteer', 'acct-nut-volunteer')],
  ['staff', principal('staff', 'acct-nut-staff')],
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

async function addAthlete(client: Client, org: string, athleteId: string, dob = '2012-03-04'): Promise<void> {
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Nutrition Athlete', $3, 'fly', 'active', 'contact', true, $4, now(), now())`,
    [org, athleteId, dob, `${RECORD_COACH_PREFIX}${org}`],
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
  await addAthlete(client, ORG, ATHLETE_A);
  await addAthlete(client, ORG, ATHLETE_B, '2008-01-01');
  await addAthlete(client, ORG, DELETED_ATHLETE);
  await addAthlete(client, OTHER_ORG, ATHLETE_A);
  // The parent is ATHLETE_A's linked guardian, so assertActorCanAccessAthlete alone would admit
  // them: the refusals below are requireRole's.
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $2, 'microsoft')`,
    [PARENT_ACCOUNT, ORG],
  );
  await client.query(
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-nut-1', $2, 'Linked Guardian')`,
    [ORG, PARENT_ACCOUNT],
  );
  await client.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
     values ($1, 'parent-nut-1', $2, 'parent')`,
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

async function post(route: typeof supplementsPost, path: string, as: PilotPrincipal, body: unknown): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  return answer(await route(new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })));
}
const postSupplement = (as: PilotPrincipal, body: unknown) => post(supplementsPost, '/api/pilot/athlete/supplements', as, body);
const postIntake = (as: PilotPrincipal, body: unknown) => post(intakePost, '/api/pilot/athlete/intake-log', as, body);

async function get(route: typeof supplementsGet, path: string, as: PilotPrincipal): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  return answer(await route(new NextRequest(`http://localhost${path}`)));
}
const getSupplements = (as: PilotPrincipal) => get(supplementsGet, '/api/pilot/athlete/supplements', as);
const getIntake = (as: PilotPrincipal) => get(intakeGet, '/api/pilot/athlete/intake-log', as);

async function storedSupplements(client: Client) {
  return (await client.query(
    `select organization_id, athlete_id, product, supersedes_use_id is not null as is_correction
       from pilot.athlete_supplement_uses order by created_at, use_id`,
  )).rows;
}
async function storedIntake(client: Client) {
  return (await client.query(
    `select organization_id, athlete_id, logged_on::text as logged_on, intake_before, body_mass_coach_note,
            supersedes_intake_id is not null as is_correction
       from pilot.athlete_intake_logs order by created_at, intake_id`,
  )).rows;
}
async function audit(client: Client, entity: string) {
  return (await client.query(
    `select event_type, actor_role, entity_type, details from pilot.audit_events where entity_type = $1 order by audit_id`,
    [entity],
  )).rows;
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

const TODAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

describe('POST /api/pilot/athlete/supplements', () => {
  test('adds an entry; blank optional text is stored as null; the athlete and gym come from the sign-in', async () => {
    const client = await useFreshDatabase('nut_sup_add');
    const result = await postSupplement(AS_A, {
      product: '  creatine  ', batch_number: '   ', dose_text: 'as on the label', timing: 'after', note: '',
      athlete_id: ATHLETE_B, organization_id: OTHER_ORG,
    });
    expect(result.status).toBe(200);
    expect(result.cacheControl).toBe('private, no-store');
    const entry = result.body.entry as Record<string, unknown>;
    expect(entry).toMatchObject({
      product: 'creatine', batch_number: null, dose_text: 'as on the label', timing: 'after', note: null,
      ended_on: null, long_road_pick: null, supersedes_use_id: null,
    });
    expect(String(entry.started_on)).toMatch(TODAY_PATTERN);
    expect(await storedSupplements(client)).toEqual([
      { organization_id: ORG, athlete_id: ATHLETE_A, product: 'creatine', is_correction: false },
    ]);
  });

  test('a blank, missing or oversized product, a bad timing, bad dates and a non-object body are 400s with nothing written', async () => {
    const client = await useFreshDatabase('nut_sup_bad');
    const bad: unknown[] = [
      { product: '' }, { product: '   ' }, {}, { product: 5 }, { product: 'x'.repeat(121) },
      { product: 'a', timing: 'with breakfast' }, { product: 'a', started_on: '2026-02-30' },
      { product: 'a', started_on: '2026-12-05', ended_on: '2026-12-04' }, { product: 'a', dose_text: 'd'.repeat(121) },
      { product: 'a', note: 'n'.repeat(301) }, { product: 'a', corrects_use_id: 7 }, { product: 'a\u0000b' }, [], null, 'text',
    ];
    for (const body of bad) {
      const result = await postSupplement(AS_A, body);
      expect({ body, status: result.status }).toEqual({ body, status: 400 });
    }
    expect(await storedSupplements(client)).toEqual([]);
  });

  test('a correction writes a new row and the original stays; readers see only the current one; any date is fixable', async () => {
    const client = await useFreshDatabase('nut_sup_fix');
    const first = (await postSupplement(AS_A, { product: 'creatin', started_on: '2026-12-01' })).body.entry as { use_id: string };
    const fixed = await postSupplement(AS_A, { corrects_use_id: first.use_id, product: 'creatine', started_on: '2026-12-01', ended_on: '2026-12-03' });
    expect(fixed.status).toBe(200);
    expect(fixed.body.entry).toMatchObject({ product: 'creatine', supersedes_use_id: first.use_id, ended_on: '2026-12-03' });
    expect(await storedSupplements(client)).toEqual([
      { organization_id: ORG, athlete_id: ATHLETE_A, product: 'creatin', is_correction: false },
      { organization_id: ORG, athlete_id: ATHLETE_A, product: 'creatine', is_correction: true },
    ]);
    const list = await getSupplements(AS_A);
    expect((list.body.entries as Array<{ product: string }>).map((entry) => entry.product)).toEqual(['creatine']);
    expect(list.body.more).toBe(false);
    const second = (fixed.body.entry as { use_id: string }).use_id;
    expect((await postSupplement(AS_A, { corrects_use_id: second, product: 'creatine monohydrate', started_on: '2026-12-01' })).status).toBe(200);
  });

  test('a correction that sends no start keeps the original start; an end before the resolved start is a 400', async () => {
    const client = await useFreshDatabase('nut_sup_start');
    const first = (await postSupplement(AS_A, { product: 'creatine', started_on: '2026-11-10' })).body.entry as { use_id: string };
    const fixed = await postSupplement(AS_A, { corrects_use_id: first.use_id, product: 'creatine', dose_text: 'a scoop' });
    expect(fixed.status).toBe(200);
    expect(fixed.body.entry).toMatchObject({ started_on: '2026-11-10', dose_text: 'a scoop' });
    // The end is checked against the original's start, not against today.
    const early = await postSupplement(AS_A, { corrects_use_id: (fixed.body.entry as { use_id: string }).use_id, product: 'creatine', ended_on: '2026-11-09' });
    expect({ status: early.status, code: early.body.code }).toEqual({ status: 400, code: 'ATHLETE_SUPPLEMENT_INVALID' });
    // A new entry with no start starts today, so an end in the past is refused.
    expect((await postSupplement(AS_A, { product: 'new', ended_on: '2020-01-01' })).status).toBe(400);
    expect(await storedSupplements(client)).toHaveLength(2);
  });

  test("a correction of an entry already corrected is a 409 and writes nothing; someone else's or a missing one is a 404", async () => {
    const client = await useFreshDatabase('nut_sup_stale');
    const first = (await postSupplement(AS_A, { product: 'one' })).body.entry as { use_id: string };
    await postSupplement(AS_A, { corrects_use_id: first.use_id, product: 'one fixed' });
    const stale = await postSupplement(AS_A, { corrects_use_id: first.use_id, product: 'one again' });
    expect({ status: stale.status, code: stale.body.code }).toEqual({ status: 409, code: 'ATHLETE_SUPPLEMENT_STALE' });
    expect((await postSupplement(AS_B, { corrects_use_id: first.use_id, product: 'mine now' })).status).toBe(404);
    expect((await postSupplement(AS_A_OTHER_GYM, { corrects_use_id: first.use_id, product: 'other gym' })).status).toBe(404);
    expect((await postSupplement(AS_A, { corrects_use_id: 'no-such-entry', product: 'x' })).status).toBe(404);
    expect(await storedSupplements(client)).toHaveLength(2);
  });

  test('one audit row per save, ids only, no words', async () => {
    const client = await useFreshDatabase('nut_sup_audit');
    const first = (await postSupplement(AS_A, { product: 'secret product name' })).body.entry as { use_id: string };
    const fixed = (await postSupplement(AS_A, { corrects_use_id: first.use_id, product: 'secret product fixed' })).body.entry as { use_id: string };
    const rows = await audit(client, 'athlete_supplement_use');
    expect(rows.map((row) => row.event_type)).toEqual(['create', 'update']);
    expect(rows[0]).toMatchObject({ actor_role: 'athlete', details: { athlete_id: ATHLETE_A, use_id: first.use_id, supersedes_use_id: null } });
    expect(rows[1].details).toEqual({ athlete_id: ATHLETE_A, use_id: fixed.use_id, supersedes_use_id: first.use_id });
    expect(JSON.stringify(rows)).not.toContain('secret');
  });

  test('a youth (a child under 18) logs their own and reads it back', async () => {
    await useFreshDatabase('nut_sup_youth');
    expect((await postSupplement(AS_A, { product: 'vitamin D' })).status).toBe(200);
    expect(((await getSupplements(AS_A)).body.entries as unknown[]).length).toBe(1);
  });

  test.each(NOT_ATHLETES)('%s may not write or read', async (_role, who) => {
    const client = await useFreshDatabase('nut_sup_roles');
    expect((await postSupplement(who, { product: 'x' })).status).toBe(403);
    expect((await getSupplements(who)).status).toBe(403);
    expect(await storedSupplements(client)).toEqual([]);
  });

  test('a deleted athlete and an unlinked athlete sign-in are refused', async () => {
    const client = await useFreshDatabase('nut_sup_deleted');
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG, DELETED_ATHLETE]);
    for (const who of [AS_DELETED, AS_UNLINKED_ATHLETE]) {
      expect([(await postSupplement(who, { product: 'x' })).status >= 400, (await getSupplements(who)).status >= 400]).toEqual([true, true]);
    }
    expect(await storedSupplements(client)).toEqual([]);
  });
});

describe('GET /api/pilot/athlete/supplements', () => {
  test('the athlete reads only their own entries in their own gym, newest start first, as stored', async () => {
    const client = await useFreshDatabase('nut_sup_read');
    await postSupplement(AS_A, { product: 'older', started_on: '2026-11-01' });
    await postSupplement(AS_A, { product: 'newer', started_on: '2026-12-02' });
    await postSupplement(AS_B, { product: 'b only' });
    await postSupplement(AS_A_OTHER_GYM, { product: 'other gym' });
    const list = await getSupplements(AS_A);
    expect((list.body.entries as Array<{ product: string }>).map((entry) => entry.product)).toEqual(['newer', 'older']);
    expect(Object.keys((list.body.entries as Array<Record<string, unknown>>)[0]).sort()).toEqual([
      'athlete_version', 'batch_number', 'created_at', 'dose_text', 'ended_on', 'long_road_pick', 'note', 'product', 'started_on', 'supersedes_use_id',
      'timing', 'use_id', 'written_at', 'written_by',
    ]);
    expect(list.cacheControl).toBe('private, no-store');
    expect(await storedSupplements(client)).toHaveLength(4);
  });
});

describe('POST /api/pilot/athlete/intake-log', () => {
  test("saves today's first row; blanks are null; the coach note round-trips as typed; the gym day comes from the server", async () => {
    const client = await useFreshDatabase('nut_int_add');
    const result = await postIntake(AS_A, {
      intake_before: '  oats and a banana ', intake_during: '', hydration_note: 'two bottles', body_mass_coach_note: '  felt light on the scale ',
      logged_on: '2000-01-01', athlete_id: ATHLETE_B,
    });
    expect(result.status).toBe(200);
    const day = result.body.day as Record<string, unknown>;
    expect(day).toMatchObject({
      intake_before: 'oats and a banana', intake_during: null, intake_after: null, hydration_note: 'two bottles',
      tolerance_note: null, body_mass_coach_note: 'felt light on the scale', supersedes_intake_id: null,
    });
    expect(String(day.logged_on)).toMatch(TODAY_PATTERN);
    expect(day.logged_on).not.toBe('2000-01-01');
    expect(await storedIntake(client)).toEqual([expect.objectContaining({ organization_id: ORG, athlete_id: ATHLETE_A, is_correction: false })]);
  });

  test('an empty first row, oversized notes and a non-object body are 400s with nothing written', async () => {
    const client = await useFreshDatabase('nut_int_bad');
    const bad: unknown[] = [
      {}, { intake_before: '   ', hydration_note: '' }, { intake_before: 'x'.repeat(201) }, { tolerance_note: 'x'.repeat(201) },
      { body_mass_coach_note: 'x'.repeat(301) }, { intake_after: 5 }, { intake_after: 'a\u0000b' }, [], null, 'text',
    ];
    for (const body of bad) {
      const result = await postIntake(AS_A, body);
      expect({ body, status: result.status }).toEqual({ body, status: 400 });
    }
    expect(await storedIntake(client)).toEqual([]);
  });

  test('a second first row for the same day is a 409 that says to correct it; a double tap writes one row', async () => {
    const client = await useFreshDatabase('nut_int_twice');
    expect((await postIntake(AS_A, { intake_before: 'oats' })).status).toBe(200);
    const again = await postIntake(AS_A, { intake_before: 'eggs' });
    expect({ status: again.status, code: again.body.code }).toEqual({ status: 409, code: 'ATHLETE_INTAKE_DAY_EXISTS' });
    expect(JSON.stringify(again.body)).toMatch(/correct/i);
    expect(await storedIntake(client)).toHaveLength(1);
    expect((await postIntake(AS_B, { intake_before: 'b' })).status).toBe(200);
    expect((await postIntake(AS_A_OTHER_GYM, { intake_before: 'o' })).status).toBe(200);
  });

  test('a correction writes a new row for the same day and the original stays; it may clear every field; any day is fixable', async () => {
    const client = await useFreshDatabase('nut_int_fix');
    await client.query(
      `insert into pilot.athlete_intake_logs (organization_id, intake_id, athlete_id, logged_on, intake_before, created_by_account_id, created_at)
       values ($1, 'old-day', $2, '2026-11-02', 'toast', 'acct-nut-a', now())`,
      [ORG, ATHLETE_A],
    );
    const fixedOld = await postIntake(AS_A, { corrects_intake_id: 'old-day', intake_before: 'toast and jam' });
    expect(fixedOld.status).toBe(200);
    expect(fixedOld.body.day).toMatchObject({ logged_on: '2026-11-02', intake_before: 'toast and jam', supersedes_intake_id: 'old-day' });
    const cleared = await postIntake(AS_A, { corrects_intake_id: (fixedOld.body.day as { intake_id: string }).intake_id });
    expect(cleared.status).toBe(200);
    expect(cleared.body.day).toMatchObject({ logged_on: '2026-11-02', intake_before: null, body_mass_coach_note: null });
    expect(await storedIntake(client)).toHaveLength(3);
    const days = await getIntake(AS_A);
    expect((days.body.days as Array<{ logged_on: string }>).map((day) => day.logged_on)).toEqual(['2026-11-02']);
  });

  test("a correction of a row already corrected is a 409; another athlete's row, another gym's and a missing one are 404s", async () => {
    const client = await useFreshDatabase('nut_int_stale');
    const first = (await postIntake(AS_A, { intake_before: 'one' })).body.day as { intake_id: string };
    await postIntake(AS_A, { corrects_intake_id: first.intake_id, intake_before: 'one fixed' });
    const stale = await postIntake(AS_A, { corrects_intake_id: first.intake_id, intake_before: 'one again' });
    expect({ status: stale.status, code: stale.body.code }).toEqual({ status: 409, code: 'ATHLETE_INTAKE_STALE' });
    expect((await postIntake(AS_B, { corrects_intake_id: first.intake_id, intake_before: 'mine' })).status).toBe(404);
    expect((await postIntake(AS_A_OTHER_GYM, { corrects_intake_id: first.intake_id, intake_before: 'other gym' })).status).toBe(404);
    expect((await postIntake(AS_A, { corrects_intake_id: 'no-such-day', intake_before: 'x' })).status).toBe(404);
    expect(await storedIntake(client)).toHaveLength(2);
  });

  test('one audit row per save, ids only, no words', async () => {
    const client = await useFreshDatabase('nut_int_audit');
    const first = (await postIntake(AS_A, { body_mass_coach_note: 'secret weight worry' })).body.day as { intake_id: string };
    await postIntake(AS_A, { corrects_intake_id: first.intake_id, body_mass_coach_note: 'secret fixed' });
    const rows = await audit(client, 'athlete_intake_log');
    expect(rows.map((row) => row.event_type)).toEqual(['create', 'update']);
    expect(rows[0].details).toEqual({ athlete_id: ATHLETE_A, intake_id: first.intake_id, supersedes_intake_id: null });
    expect(JSON.stringify(rows)).not.toContain('secret');
  });

  test.each(NOT_ATHLETES)('%s may not write or read', async (_role, who) => {
    const client = await useFreshDatabase('nut_int_roles');
    expect((await postIntake(who, { intake_before: 'x' })).status).toBe(403);
    expect((await getIntake(who)).status).toBe(403);
    expect(await storedIntake(client)).toEqual([]);
  });

  test('a deleted athlete and an unlinked athlete sign-in are refused', async () => {
    const client = await useFreshDatabase('nut_int_deleted');
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG, DELETED_ATHLETE]);
    for (const who of [AS_DELETED, AS_UNLINKED_ATHLETE]) {
      expect([(await postIntake(who, { intake_before: 'x' })).status >= 400, (await getIntake(who)).status >= 400]).toEqual([true, true]);
    }
    expect(await storedIntake(client)).toEqual([]);
  });
});

describe('GET /api/pilot/athlete/intake-log', () => {
  test('the athlete reads only their own days, the current row of each, newest day first, as stored', async () => {
    const client = await useFreshDatabase('nut_int_read');
    await client.query(
      `insert into pilot.athlete_intake_logs (organization_id, intake_id, athlete_id, logged_on, intake_before, created_by_account_id, created_at)
       values ($1, 'd1', $2, '2026-11-01', 'older', 'acct-nut-a', now()), ($1, 'd2', $2, '2026-11-03', 'newer', 'acct-nut-a', now()),
              ($1, 'b1', $3, '2026-11-02', 'b only', 'acct-nut-b', now())`,
      [ORG, ATHLETE_A, ATHLETE_B],
    );
    const list = await getIntake(AS_A);
    expect((list.body.days as Array<{ intake_before: string }>).map((day) => day.intake_before)).toEqual(['newer', 'older']);
    expect(Object.keys((list.body.days as Array<Record<string, unknown>>)[0]).sort()).toEqual([
      'athlete_version', 'body_mass_coach_note', 'created_at', 'hydration_note', 'intake_after', 'intake_before', 'intake_during', 'intake_id',
      'logged_on', 'supersedes_intake_id', 'tolerance_note', 'written_at', 'written_by',
    ]);
    expect(list.cacheControl).toBe('private, no-store');
  });

  test('who wrote the current row (plan 2.7): the athlete\'s own row reads athlete with no earlier version; a staff row reads staff and carries the athlete\'s own LATEST earlier version; a row with no findable writer reads staff', async () => {
    const client = await useFreshDatabase('nut_int_writer');
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id)
       values ('acct-nut-a', 'athlete', $1, 'microsoft', $2), ('acct-nut-coach', 'coach', $1, 'microsoft', null)
       on conflict (account_id) do update set athlete_id = excluded.athlete_id`,
      [ORG, ATHLETE_A],
    );
    await client.query(
      `insert into pilot.athlete_intake_logs
         (organization_id, intake_id, athlete_id, logged_on, intake_before, body_mass_coach_note, supersedes_intake_id, created_by_account_id, created_at)
       values
         ($1, 'w1', $2, '2026-11-01', 'first words', 'my own note', null, 'acct-nut-a', '2026-11-01 08:00+00'),
         ($1, 'w2', $2, '2026-11-01', 'second words', 'my own note 2', 'w1', 'acct-nut-a', '2026-11-01 09:00+00'),
         ($1, 'w3', $2, '2026-11-01', 'coach words', 'coach note', 'w2', 'acct-nut-coach', '2026-11-01 10:00+00'),
         ($1, 'x1', $2, '2026-11-02', 'mine only', null, null, 'acct-nut-a', '2026-11-02 08:00+00'),
         ($1, 's1', $2, '2026-11-03', 'staff first', null, null, 'acct-nut-coach', '2026-11-03 08:00+00'),
         ($1, 'g1', $2, '2026-11-04', 'writer gone', null, null, 'acct-nobody', '2026-11-04 08:00+00')`,
      [ORG, ATHLETE_A],
    );
    const days = (await getIntake(AS_A)).body.days as Array<Record<string, unknown> & { intake_id?: string; athlete_version?: Record<string, unknown> | null; written_at?: string }>;
    const byId = Object.fromEntries(days.map((day) => [day.intake_id, day]));
    expect(Object.keys(byId).sort()).toEqual(['g1', 's1', 'w3', 'x1']);
    expect(byId.x1).toMatchObject({ written_by: 'athlete', athlete_version: null });
    expect(byId.w3).toMatchObject({ written_by: 'staff', intake_before: 'coach words' });
    expect(byId.w3.athlete_version).toMatchObject({ intake_id: 'w2', intake_before: 'second words', body_mass_coach_note: 'my own note 2' });
    expect(new Date(byId.w3.written_at).toISOString()).toBe('2026-11-01T10:00:00.000Z');
    expect(byId.s1).toMatchObject({ written_by: 'staff', athlete_version: null });
    expect(byId.g1).toMatchObject({ written_by: 'staff', athlete_version: null });
  });

  test('the same for supplement entries: a staff row carries the athlete\'s own latest earlier version', async () => {
    const client = await useFreshDatabase('nut_sup_writer');
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id)
       values ('acct-nut-a', 'athlete', $1, 'microsoft', $2), ('acct-nut-coach', 'coach', $1, 'microsoft', null)
       on conflict (account_id) do update set athlete_id = excluded.athlete_id`,
      [ORG, ATHLETE_A],
    );
    await client.query(
      `insert into pilot.athlete_supplement_uses
         (organization_id, use_id, athlete_id, product, started_on, supersedes_use_id, created_by_account_id, created_at)
       values
         ($1, 'u1', $2, 'creatine', '2026-11-01', null, 'acct-nut-a', '2026-11-01 08:00+00'),
         ($1, 'u2', $2, 'creatine fixed', '2026-11-01', 'u1', 'acct-nut-coach', '2026-11-01 09:00+00')`,
      [ORG, ATHLETE_A],
    );
    const entries = (await getSupplements(AS_A)).body.entries as Array<Record<string, unknown> & { intake_id?: string; athlete_version?: Record<string, unknown> | null; written_at?: string }>;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ use_id: 'u2', written_by: 'staff', athlete_version: { use_id: 'u1', product: 'creatine' } });
  });
});
