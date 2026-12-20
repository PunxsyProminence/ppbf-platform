// Real PostgreSQL test for NUTRI-2 N2-7 part b: athleteDoseAmounts.ts and its two routes, /api/pilot/athlete/supplement-doses (GET, POST) and
// /api/pilot/coach/athlete-supplement-doses (GET, POST), on top of migration M4 (pilot.athlete_supplement_dose_amounts).
//
// WHAT IS REAL AND WHAT IS FAKED. requirePrincipal is faked (there is no session store; a faked principal is why this suite can build an "ended membership"
// that the real session layer would never resolve), and './db' is routed into a disposable embedded Postgres. Everything between is the shipped code: the route
// handlers, the real requireRole and assertActorCanAccessAthlete, the module's SQL, the real audit writer and the real jsonError. What it proves: the role
// matrix (only an athlete uses the athlete route, bound to their own id and their own entries; the gym's coaches, the organization admin and admin READ on the
// coach route; only a COACH corrects, and never creates a first dose); a dose is append-only (a second save is a correction, the original kept); a dose typed
// for an older version of an entry still applies to the corrected entry, and a new dose on the newer entry starts its own chain; a replaced entry is a 409;
// bounds, units and types; the audit rows carry ids only. It never connects to production or staging.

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

import { GET as ownGet, POST as ownPost } from '../../../app/api/pilot/athlete/supplement-doses/route';
import { GET as staffGet, POST as staffPost } from '../../../app/api/pilot/coach/athlete-supplement-doses/route';
import type { PilotPrincipal } from './auth';
import type { PilotRole } from './contracts';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-dose-amount-routes-pg-test-${Date.now()}`);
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
const NO_ACCESS: Array<[string, PilotPrincipal]> = [
  ['athlete', AS_A],
  ['parent', principal('parent', PARENT_ACCOUNT)],
  ['platform_owner', principal('platform_owner', 'acct-da-owner')],
  ['board', principal('board', 'acct-da-board')],
  ['volunteer', principal('volunteer', 'acct-da-volunteer')],
  ['staff', principal('staff', 'acct-da-staff')],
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

const OWN = 'http://localhost/api/pilot/athlete/supplement-doses';
const STAFF = 'http://localhost/api/pilot/coach/athlete-supplement-doses';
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
type Dose = { dose_id: string; use_id: string; typed_for_use_id: string | null; amount: number; unit: string; per: string; split: boolean; supersedes_dose_id: string | null; written_by: string };
const doses = (a: Answer) => a.body.doses as Dose[];
const DOSE = { amount: 5, unit: 'g', per: 'day', split: false };
async function count(): Promise<number> {
  return Number((await activeClient!.query('select count(*)::int as n from pilot.athlete_supplement_dose_amounts')).rows[0].n);
}
let nextTrack = 1;
/** The gym's Long Road supplement track (the current head of its own lineage, citing LR-160). */
async function addTrack(client: Client, over: { rows?: unknown[] } = {}): Promise<void> {
  const id = `trk_${String(nextTrack).padStart(14, '0')}`.replace(/0/g, 'a').slice(0, 18);
  nextTrack += 1;
  const rows = over.rows ?? [
    { Supplement: 'Creatine monohydrate', Dosing: '3–5 g/day continuously; optional 20 g/day loading × 5–7 days' },
    { Supplement: 'Caffeine', Dosing: '3–6 mg/kg, 45–60 min pre-competition' },
  ];
  await client.query(
    `insert into pilot.training_tracks (organization_id, track_id, lineage_id, version, name, lane, status, sources, details, active)
     values ($1, $2, $2, 1, 'Nutrition', 'standard', 'REPORTED', array['LR-160'], $3::jsonb, true)`,
    [ORG, id, JSON.stringify({ groups: [{ blocks: [{ type: 'table', rows }] }] })],
  );
}
/** A supplement entry as the words module would have written it; supersedes makes it the correction of an older one. */
async function addUse(client: Client, useId: string, athleteId: string, supersedes: string | null = null, org = ORG): Promise<void> {
  await client.query(
    `insert into pilot.athlete_supplement_uses (organization_id, use_id, athlete_id, product, started_on, supersedes_use_id, created_by_account_id, created_at)
     values ($1, $2, $3, 'Creatine', '2026-12-01', $4, 'seed', now())`,
    [org, useId, athleteId, supersedes],
  );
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



describe('athlete supplement dose amounts, through the athlete route and the coach route', () => {
  test('the athlete route: only an athlete, for their own entries; every other role is refused', async () => {
    const client = await useFreshDatabase('da_own_roles');
    await addUse(client, 'use-a', ATHLETE_A);
    await addUse(client, 'use-b', ATHLETE_B);
    expect((await ownPostAs(AS_A, { use_id: 'use-a', ...DOSE })).status).toBe(200);
    expect(doses(await ownGetAs(AS_A))).toHaveLength(1);
    expect((await ownGetAs(AS_A)).cacheControl).toBe('private, no-store');
    // Another athlete never sees it, and cannot dose it: an entry that is not theirs is not found (the athlete id is the sign-in's, never the body's).
    expect(doses(await ownGetAs(AS_B))).toHaveLength(0);
    expect((await ownPostAs(AS_B, { use_id: 'use-a', ...DOSE })).status).toBe(404);
    expect((await ownPostAs(AS_B, { use_id: 'use-a', athlete_id: ATHLETE_A, ...DOSE })).status).toBe(404);
    expect((await ownPostAs(AS_A, { use_id: 'use-b', ...DOSE })).status).toBe(404);
    expect((await ownPostAs(AS_A, { use_id: 'no-such-use', ...DOSE })).status).toBe(404);
    for (const who of [COACH, ORG_ADMIN, ADMIN, principal('parent', PARENT_ACCOUNT), principal('platform_owner', 'acct-da-owner'), principal('volunteer', 'acct-da-volunteer')]) {
      const reading = await ownGetAs(who);
      const writing = await ownPostAs(who, { use_id: 'use-a', ...DOSE });
      expect({ role: who.role, read: reading.status, write: writing.status }).toEqual({ role: who.role, read: 403, write: 403 });
    }
    expect(await count()).toBe(1);
  });

  test('the coach route: the gym\'s coaches, the organization admin and admin read; only a coach corrects; everyone else and every unreachable athlete is refused', async () => {
    const client = await useFreshDatabase('da_staff_roles');
    await addUse(client, 'use-a', ATHLETE_A);
    await ownPostAs(AS_A, { use_id: 'use-a', ...DOSE });
    for (const who of [COACH, OTHER_COACH, ORG_ADMIN, ADMIN]) {
      const read = await staffGetAs(who, ATHLETE_A);
      expect({ who: who.accountId, status: read.status, doses: doses(read).length }).toEqual({ who: who.accountId, status: 200, doses: 1 });
      expect(read.cacheControl).toBe('private, no-store');
    }
    const fix = { athlete_id: ATHLETE_A, use_id: 'use-a', ...DOSE, amount: 4 };
    for (const [label, who] of NO_ACCESS) {
      expect({ label, read: (await staffGetAs(who, ATHLETE_A)).status }).toEqual({ label, read: 403 });
      expect({ label, write: (await staffPostAs(who, fix)).status }).toEqual({ label, write: 403 });
    }
    for (const who of [ORG_ADMIN, ADMIN]) expect((await staffPostAs(who, fix)).status).toBe(403);
    const messages = new Set<string>();
    for (const [who, athlete] of [[OTHER_GYM_COACH, ATHLETE_B], [OTHER_GYM_ADMIN, ATHLETE_B], [COACH, DELETED_ATHLETE], [COACH, 'no-such-athlete']] as const) {
      const read = await staffGetAs(who, athlete);
      expect({ who: who.accountId, athlete, status: read.status }).toEqual({ who: who.accountId, athlete, status: 403 });
      messages.add(String(read.body.error));
      const write = await staffPostAs(who, { ...fix, athlete_id: athlete });
      expect(write.status).toBe(403);
      if (who.role === 'coach') messages.add(String(write.body.error));
    }
    expect(messages.size).toBe(1);
    expect(doses(await staffGetAs(OTHER_GYM_COACH, ATHLETE_A))).toHaveLength(0);
    expect((await staffGetAs(COACH, null)).status).toBe(400);
    expect(await count()).toBe(1);
  });

  test('a dose is append-only: the second save corrects, the original stays, a coach\'s correction reads back as staff, and a coach never creates a first dose', async () => {
    const client = await useFreshDatabase('da_chain');
    await addUse(client, 'use-a', ATHLETE_A);
    const none = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-a', ...DOSE });
    expect(none.status).toBe(400);
    expect(String(none.body.error)).toMatch(/corrects an existing dose/);
    const first = await ownPostAs(AS_A, { use_id: 'use-a', amount: 3.5, unit: 'g', per: 'day', split: false });
    expect(first.status).toBe(200);
    expect(first.body.dose).toMatchObject({ use_id: 'use-a', typed_for_use_id: null, amount: 3.5, unit: 'g', per: 'day', split: false, supersedes_dose_id: null, written_by: 'athlete' });
    const second = await ownPostAs(AS_A, { use_id: 'use-a', amount: 5, unit: 'g', per: 'day', split: true });
    expect(second.status).toBe(200);
    expect(second.body.dose).toMatchObject({ amount: 5, split: true, supersedes_dose_id: (first.body.dose as Dose).dose_id, written_by: 'athlete' });
    const coach = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-a', amount: 4, unit: 'g', per: 'day', split: false });
    expect(coach.status).toBe(200);
    expect(coach.body.dose).toMatchObject({ amount: 4, supersedes_dose_id: (second.body.dose as Dose).dose_id, written_by: 'staff' });
    expect(await count()).toBe(3);
    expect(doses(await ownGetAs(AS_A)).map((d) => [d.amount, d.written_by])).toEqual([[4, 'staff']]);
    const stored = (await client.query('select amount::float8 as amount, split from pilot.athlete_supplement_dose_amounts where dose_id = $1', [(first.body.dose as Dose).dose_id])).rows[0];
    expect(stored).toEqual({ amount: 3.5, split: false });
  });

  test('athlete_version for a dose: a staff dose carries the athlete\'s own latest earlier dose from ITS OWN chain (never a staff dose), on the athlete route, the coach route and the coach\'s save answer; athlete doses and a staff-first dose say null', async () => {
    const client = await useFreshDatabase('da_version');
    await addUse(client, 'use-a', ATHLETE_A);
    const first = (await ownPostAs(AS_A, { use_id: 'use-a', amount: 3.5, unit: 'g', per: 'day', split: false })).body.dose as Dose & { athlete_version: unknown };
    expect(first.athlete_version).toBeNull();
    const second = (await ownPostAs(AS_A, { use_id: 'use-a', amount: 5, unit: 'g', per: 'day', split: true })).body.dose as Dose;
    const c1 = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-a', amount: 4, unit: 'g', per: 'day', split: false });
    expect(c1.body.dose).toMatchObject({ written_by: 'staff', athlete_version: { dose_id: second.dose_id, amount: 5, unit: 'g', per: 'day', split: true } });
    const c2 = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-a', amount: 6, unit: 'g', per: 'day', split: false });
    // A second coach correction still points at the athlete's own dose, not at the first coach dose.
    expect((c2.body.dose as { athlete_version: { dose_id: string } }).athlete_version.dose_id).toBe(second.dose_id);
    for (const read of [await ownGetAs(AS_A), await staffGetAs(COACH, ATHLETE_A), await staffGetAs(ORG_ADMIN, ATHLETE_A)]) {
      const rows = doses(read) as Array<Dose & { athlete_version: Record<string, unknown> | null }>;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ written_by: 'staff', amount: 6, athlete_version: { dose_id: second.dose_id, amount: 5, split: true } });
      expect(Object.keys(rows[0].athlete_version!).sort()).toEqual(['amount', 'dose_id', 'per', 'split', 'unit', 'written_at']);
    }
    // A dose staff wrote first reads null, and another athlete's chain never enters this one.
    await addUse(client, 'use-s', ATHLETE_A);
    await addUse(client, 'use-b', ATHLETE_B);
    await client.query(
      `insert into pilot.athlete_supplement_dose_amounts (organization_id, dose_id, athlete_id, use_id, amount, unit, per, split, supersedes_dose_id, created_by_account_id, created_at)
       values ($1, 'staff-first', $2, 'use-s', 2, 'g', 'day', false, null, 'acct-da-coach', now()),
              ($1, 'b-1', $3, 'use-b', 1, 'g', 'day', false, null, 'acct-da-b', now() - interval '2 minutes'),
              ($1, 'b-2', $3, 'use-b', 2, 'g', 'day', false, 'b-1', 'acct-da-coach', now() - interval '1 minute')`,
      [ORG, ATHLETE_A, ATHLETE_B],
    );
    const mine = Object.fromEntries((doses(await ownGetAs(AS_A)) as Array<Dose & { athlete_version: unknown }>).map((d) => [d.dose_id, d]));
    expect(mine['staff-first']).toMatchObject({ written_by: 'staff', athlete_version: null });
    const theirs = doses(await ownGetAs(AS_B)) as Array<Dose & { athlete_version: { dose_id: string; amount: number } | null }>;
    expect(theirs).toHaveLength(1);
    expect(theirs[0]).toMatchObject({ dose_id: 'b-2', athlete_version: { dose_id: 'b-1', amount: 1 } });
  });

  test('athlete_version across a corrected entry (S2b): a coach who replaces a carried athlete dose sees the athlete\'s dose; a carried dose nobody replaced gets nothing from the older entry; a coach who replaces a carried coach dose sees the athlete\'s dose only if one exists further back', async () => {
    const client = await useFreshDatabase('da_carry_version');
    type V = { dose_id: string; amount: number } | null;
    const version = (row: unknown): V => (row as { athlete_version: V }).athlete_version;
    // (1) The athlete types 5 g on use-1; the entry is corrected twice (use-2, then use-3); the dose is carried to use-3. A coach replaces it there.
    await addUse(client, 'use-1', ATHLETE_A);
    const a1 = (await ownPostAs(AS_A, { use_id: 'use-1', amount: 5, unit: 'g', per: 'day', split: false })).body.dose as Dose;
    await addUse(client, 'use-2', ATHLETE_A, 'use-1');
    await addUse(client, 'use-3', ATHLETE_A, 'use-2');
    // (2) A carried dose nobody replaced: the athlete's own, no version.
    const carriedOnly = doses(await ownGetAs(AS_A));
    expect(carriedOnly).toHaveLength(1);
    expect(carriedOnly[0]).toMatchObject({ dose_id: a1.dose_id, use_id: 'use-3', typed_for_use_id: 'use-1', written_by: 'athlete', athlete_version: null });
    const s1 = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-3', amount: 4, unit: 'g', per: 'day', split: false });
    expect(s1.body.dose).toMatchObject({ written_by: 'staff', supersedes_dose_id: null, typed_for_use_id: null, athlete_version: { dose_id: a1.dose_id, amount: 5, unit: 'g', per: 'day', split: false } });
    for (const read of [await ownGetAs(AS_A), await staffGetAs(COACH, ATHLETE_A)]) {
      expect(version(doses(read)[0])).toMatchObject({ dose_id: a1.dose_id, amount: 5 });
    }
    // (3a) The entry is corrected again (use-4): the coach's dose is now CARRIED and nobody has replaced it: only the version from its own chain (none: it began as a replacement), so null.
    await addUse(client, 'use-4', ATHLETE_A, 'use-3');
    const carriedStaff = doses(await ownGetAs(AS_A))[0];
    expect(carriedStaff).toMatchObject({ dose_id: (s1.body.dose as Dose).dose_id, use_id: 'use-4', typed_for_use_id: 'use-3', written_by: 'staff' });
    // A coach replaces the carried COACH dose: the athlete's dose exists further back (use-1), so it shows.
    const s2 = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-4', amount: 3, unit: 'g', per: 'day', split: false });
    expect(s2.body.dose).toMatchObject({ written_by: 'staff', supersedes_dose_id: null, athlete_version: { dose_id: a1.dose_id, amount: 5 } });
    // A carried coach dose whose own chain holds an athlete dose keeps THAT version (its own chain, not the older entry): the athlete corrects use-4's dose, the coach corrects it, the entry is corrected.
    const a2 = (await ownPostAs(AS_A, { use_id: 'use-4', amount: 2, unit: 'g', per: 'day', split: false })).body.dose as Dose;
    const s3 = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-4', amount: 1, unit: 'g', per: 'day', split: false });
    expect(version(s3.body.dose)).toMatchObject({ dose_id: a2.dose_id, amount: 2 });
    await addUse(client, 'use-5', ATHLETE_A, 'use-4');
    expect(doses(await ownGetAs(AS_A))[0]).toMatchObject({ dose_id: (s3.body.dose as Dose).dose_id, use_id: 'use-5', typed_for_use_id: 'use-4', athlete_version: { dose_id: a2.dose_id, amount: 2 } });
    // A coach corrects his own replacement again on the same entry (athlete 5, coach 4, coach 3.5): the athlete's dose is still shown (the chain's root replaced the carry).
    await addUse(client, 'use-c1', ATHLETE_A);
    const c0 = (await ownPostAs(AS_A, { use_id: 'use-c1', amount: 5, unit: 'g', per: 'day', split: false })).body.dose as Dose;
    await addUse(client, 'use-c2', ATHLETE_A, 'use-c1');
    const k1 = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-c2', amount: 4, unit: 'g', per: 'day', split: false });
    expect(version(k1.body.dose)).toMatchObject({ dose_id: c0.dose_id, amount: 5 });
    const k2 = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-c2', amount: 3.5, unit: 'g', per: 'day', split: false });
    expect(k2.body.dose).toMatchObject({ supersedes_dose_id: (k1.body.dose as Dose).dose_id, athlete_version: { dose_id: c0.dose_id, amount: 5 } });
    for (const read of [await ownGetAs(AS_A), await staffGetAs(COACH, ATHLETE_A)]) {
      const mine = (doses(read) as Array<Dose & { athlete_version: V }>).find((d) => d.dose_id === (k2.body.dose as Dose).dose_id);
      expect(mine?.athlete_version).toMatchObject({ dose_id: c0.dose_id, amount: 5 });
    }
    // The entry is corrected again (use-c3): the coach chain (k1 -> k2) is carried, and a coach replaces the carry. The chain holds no athlete dose, but its root replaced the carry
    // from use-c1, so the athlete's 5 g is still found.
    await addUse(client, 'use-c3', ATHLETE_A, 'use-c2');
    const k3 = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-c3', amount: 3, unit: 'g', per: 'day', split: false });
    expect(k3.body.dose).toMatchObject({ supersedes_dose_id: null, athlete_version: { dose_id: c0.dose_id, amount: 5 } });
    // A long coach-only chain with nothing behind it reads null.
    await addUse(client, 'use-n1', ATHLETE_A);
    await client.query(
      `insert into pilot.athlete_supplement_dose_amounts (organization_id, dose_id, athlete_id, use_id, amount, unit, per, split, supersedes_dose_id, created_by_account_id, created_at)
       values ($1, 'n-root', $2, 'use-n1', 2, 'g', 'day', false, null, 'acct-da-coach', now() - interval '3 minutes'),
              ($1, 'n-next', $2, 'use-n1', 3, 'g', 'day', false, 'n-root', 'acct-da-coach', now() - interval '2 minutes')`,
      [ORG, ATHLETE_A],
    );
    const nothing = (doses(await staffGetAs(COACH, ATHLETE_A)) as Array<Dose & { athlete_version: V }>).find((d) => d.dose_id === 'n-next');
    expect(nothing).toMatchObject({ written_by: 'staff', athlete_version: null });
    // (3b) Nothing further back: a coach dose seeded as the first dose of an entry, the entry corrected, a coach replaces it: no athlete dose anywhere, so null.
    await addUse(client, 'use-s1', ATHLETE_A);
    await client.query(
      `insert into pilot.athlete_supplement_dose_amounts (organization_id, dose_id, athlete_id, use_id, amount, unit, per, split, supersedes_dose_id, created_by_account_id, created_at)
       values ($1, 'staff-only', $2, 'use-s1', 2, 'g', 'day', false, null, 'acct-da-coach', now())`,
      [ORG, ATHLETE_A],
    );
    await addUse(client, 'use-s2', ATHLETE_A, 'use-s1');
    const s4 = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-s2', amount: 7, unit: 'g', per: 'day', split: false });
    expect(s4.status).toBe(200);
    expect(version(s4.body.dose)).toBeNull();
  });

  test('the coach reader names who wrote a staff dose (written_by_name, the targets route\'s name source); the athlete\'s own dose and the athlete route carry no name and no account id', async () => {
    const client = await useFreshDatabase('da_names');
    // The typed name is read only for an active membership here in a role that may carry a name (storedStaffNameSql); COACH is named, OTHER_COACH is not.
    await client.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true) on conflict do nothing`, [COACH.accountId, ORG]);
    await client.query(`insert into pilot.account_profiles (organization_id, account_id, staff_display_name) values ($1, $2, 'Jordan Rivera') on conflict do nothing`, [ORG, COACH.accountId]);
    await addUse(client, 'use-a', ATHLETE_A);
    expect((await ownPostAs(AS_A, { use_id: 'use-a', ...DOSE })).status).toBe(200);
    for (const who of [COACH, ORG_ADMIN, ADMIN]) expect((doses(await staffGetAs(who, ATHLETE_A))[0] as Record<string, unknown>)).toMatchObject({ written_by: 'athlete', written_by_name: null });
    expect((await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-a', amount: 4, unit: 'g', per: 'day', split: false })).status).toBe(200);
    for (const who of [COACH, ORG_ADMIN, ADMIN]) expect((doses(await staffGetAs(who, ATHLETE_A))[0] as Record<string, unknown>)).toMatchObject({ written_by: 'staff', written_by_name: 'Coach Jordan Rivera', amount: 4 });
    const staffText = JSON.stringify((await staffGetAs(ORG_ADMIN, ATHLETE_A)).body);
    const ownText = JSON.stringify((await ownGetAs(AS_A)).body);
    for (const text of [staffText, ownText]) {
      expect(text).not.toContain('created_by_account_id');
      expect(text).not.toContain(COACH.accountId);
    }
    expect(ownText).not.toContain('written_by_name');
    expect(ownText).not.toContain('Jordan');
  });

  test('a dose typed for an older version of an entry still applies to the corrected entry; a replaced entry is a 409', async () => {
    const client = await useFreshDatabase('da_carry');
    await addUse(client, 'use-1', ATHLETE_A);
    const first = (await ownPostAs(AS_A, { use_id: 'use-1', ...DOSE })).body.dose as Dose;
    // The athlete corrects the entry's words: a new use_id that replaces use-1.
    await addUse(client, 'use-2', ATHLETE_A, 'use-1');
    const carried = doses(await ownGetAs(AS_A));
    expect(carried).toHaveLength(1);
    expect(carried[0]).toMatchObject({ dose_id: first.dose_id, use_id: 'use-2', typed_for_use_id: 'use-1', amount: 5 });
    // The old entry is replaced: no new dose can be put on it.
    expect((await ownPostAs(AS_A, { use_id: 'use-1', ...DOSE })).status).toBe(409);
    // A coach corrects the carried dose: a new row on the CURRENT entry (the old one is not rewritten).
    const fixed = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-2', amount: 4, unit: 'g', per: 'day', split: false });
    expect(fixed.status).toBe(200);
    expect(fixed.body.dose).toMatchObject({ use_id: 'use-2', typed_for_use_id: null, amount: 4, supersedes_dose_id: null, written_by: 'staff' });
    // athlete_version: the carried dose is the athlete's own and shows no version (nothing from the older entry for a dose nobody replaced); a coach's correction of the carried
    // dose starts its own chain (supersedes null) and shows the athlete's dose that it replaced (S2b, App Overwatch 2026-12-20).
    expect(carried[0]).toMatchObject({ written_by: 'athlete', athlete_version: null });
    expect((fixed.body.dose as { athlete_version: unknown }).athlete_version).toMatchObject({ dose_id: first.dose_id, amount: 5 });
    expect(doses(await ownGetAs(AS_A))[0]).toMatchObject({ written_by: 'staff', athlete_version: { dose_id: first.dose_id, amount: 5 } });
    expect(await count()).toBe(2);
    expect(doses(await ownGetAs(AS_A)).map((d) => [d.use_id, d.amount, d.typed_for_use_id])).toEqual([['use-2', 4, null]]);
    // The athlete changes it again: now a correction of the dose typed for this entry.
    const again = await ownPostAs(AS_A, { use_id: 'use-2', amount: 3, unit: 'g', per: 'day', split: false });
    expect(again.body.dose).toMatchObject({ amount: 3, supersedes_dose_id: (fixed.body.dose as Dose).dose_id });
    const old = (await client.query('select amount::float8 as amount from pilot.athlete_supplement_dose_amounts where dose_id = $1', [first.dose_id])).rows[0];
    expect(old).toEqual({ amount: 5 });
  });

  test('an entry corrected twice: the dose follows the chain to the nearest version that has one, and a dose typed on the middle version wins over the oldest', async () => {
    const client = await useFreshDatabase('da_two_step');
    await addUse(client, 'use-1', ATHLETE_A);
    const oldest = (await ownPostAs(AS_A, { use_id: 'use-1', ...DOSE })).body.dose as Dose;
    await addUse(client, 'use-2', ATHLETE_A, 'use-1');
    await addUse(client, 'use-3', ATHLETE_A, 'use-2');
    // Two corrections later the oldest dose still applies, to the newest entry only (one row, not three).
    const carried = doses(await ownGetAs(AS_A));
    expect(carried).toHaveLength(1);
    expect(carried[0]).toMatchObject({ dose_id: oldest.dose_id, use_id: 'use-3', typed_for_use_id: 'use-1' });
    // Neither replaced entry can take a dose.
    expect((await ownPostAs(AS_A, { use_id: 'use-1', ...DOSE })).status).toBe(409);
    expect((await ownPostAs(AS_A, { use_id: 'use-2', ...DOSE })).status).toBe(409);
    // A fresh chain: a dose typed on the middle version, then the entry corrected again.
    await addUse(client, 'chain-1', ATHLETE_B);
    expect((await ownPostAs(AS_B, { use_id: 'chain-1', amount: 1, unit: 'g', per: 'day', split: false })).status).toBe(200);
    await addUse(client, 'chain-2', ATHLETE_B, 'chain-1');
    expect((await ownPostAs(AS_B, { use_id: 'chain-2', amount: 2, unit: 'g', per: 'day', split: false })).status).toBe(200);
    await addUse(client, 'chain-3', ATHLETE_B, 'chain-2');
    const middle = doses(await ownGetAs(AS_B));
    expect(middle).toHaveLength(1);
    expect(middle[0]).toMatchObject({ use_id: 'chain-3', typed_for_use_id: 'chain-2', amount: 2 });
    expect(await count()).toBe(3);
  });

  test('the dose check: an adult against the Long Road, a minor only against a coach range, and a dose outside a range still saves', async () => {
    const client = await useFreshDatabase('da_check');
    await addTrack(client);
    // ATHLETE_B is an adult (born 2008-01-01); ATHLETE_A is a minor (born 2012-03-04).
    await addUse(client, 'use-b', ATHLETE_B);
    await client.query(`update pilot.athlete_supplement_uses set long_road_pick = 'Creatine monohydrate' where use_id = 'use-b'`);
    const inside = await ownPostAs(AS_B, { use_id: 'use-b', amount: 4, unit: 'g', per: 'day', split: false });
    expect(inside.status).toBe(200);
    expect((inside.body.dose as Dose & { check: { status: string; reference: string; line: string } }).check).toMatchObject({ status: 'inside', reference: 'long_road' });
    expect(inside.body.long_road).toEqual({ available: true, reason: null });
    // Far outside the range: warned in words, and the number is SAVED (nothing is refused).
    const above = await ownPostAs(AS_B, { use_id: 'use-b', amount: 40, unit: 'g', per: 'day', split: false });
    expect(above.status).toBe(200);
    expect((above.body.dose as { check: unknown }).check).toMatchObject({ status: 'outside', direction: 'above', reference: 'long_road' });
    expect((await client.query(`select amount::float8 as amount from pilot.athlete_supplement_dose_amounts where athlete_id = $1 order by created_at desc limit 1`, [ATHLETE_B])).rows[0].amount).toBe(40);
    // The staff read carries the same check.
    expect(((await staffGetAs(COACH, ATHLETE_B)).body.doses as Array<{ check: { status: string } }>)[0].check.status).toBe('outside');

    // A minor with no coach range: no Long Road number is ever used.
    await addUse(client, 'use-a', ATHLETE_A);
    await client.query(`update pilot.athlete_supplement_uses set long_road_pick = 'Creatine monohydrate' where use_id = 'use-a'`);
    const minor = await ownPostAs(AS_A, { use_id: 'use-a', amount: 4, unit: 'g', per: 'day', split: false });
    expect(minor.status).toBe(200);
    expect((minor.body.dose as { check: unknown }).check).toMatchObject({ status: 'not_checked', reason: 'no_dose_range_set', line: 'No dose range set: ask the coach' });
    // With a coach's range (the newest row for the pick is in force), the minor is compared with that and only that.
    await client.query(
      `insert into pilot.athlete_supplement_dose_ranges (organization_id, range_id, athlete_id, long_road_pick, range_low, range_high, unit, per, reason, set_by_account_id, set_by_role, set_at)
       values ($1, 'rg-1', $2, 'creatine monohydrate', 1, 2, 'g', 'day', 'coach call', $3, 'coach', now())`,
      [ORG, ATHLETE_A, COACH.accountId],
    );
    const ranged = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-a', amount: 4, unit: 'g', per: 'day', split: false });
    expect(ranged.status).toBe(200);
    expect((ranged.body.dose as { check: unknown }).check).toMatchObject({ status: 'outside', direction: 'above', reference: 'coach_range', range: { low: 1, high: 2, unit: 'g', per: 'day' } });
  });

  test('the Long Road table missing or unreadable: the response says why (a code, no content), nothing is compared, the save still works', async () => {
    const client = await useFreshDatabase('da_check_nolr');
    await addUse(client, 'use-b', ATHLETE_B);
    await client.query(`update pilot.athlete_supplement_uses set long_road_pick = 'Creatine monohydrate' where use_id = 'use-b'`);
    const none = await ownPostAs(AS_B, { use_id: 'use-b', amount: 4, unit: 'g', per: 'day', split: false });
    expect(none.status).toBe(200);
    expect(none.body.long_road).toEqual({ available: false, reason: 'no_current_track' });
    expect((none.body.dose as { check: unknown }).check).toMatchObject({ status: 'not_checked', reason: 'long_road_unavailable', range: null, compared: null });
    await addTrack(client, { rows: [{ Supplement: 'Creatine monohydrate', Dosing: 'Take 12 or so' }] });
    const bad = await ownGetAs(AS_B);
    expect(bad.body.long_road).toEqual({ available: false, reason: 'malformed_table' });
    expect(JSON.stringify(bad.body.long_road)).not.toMatch(/Creatine|Take 12/);
    // Nothing to check: no Long Road reading is made.
    expect((await ownGetAs(AS_A)).body.long_road).toBeNull();
  });

  test('a failure in the check never fails a save that was made: the dose comes back saved with an unavailable check (and no duplicate is made)', async () => {
    const client = await useFreshDatabase('da_check_soft');
    await addUse(client, 'use-b', ATHLETE_B);
    await ownPostAs(AS_B, { use_id: 'use-b', amount: 4, unit: 'g', per: 'day', split: false });
    // Break the check's own read (the Long Road reader's table), not the save's.
    await client.query('alter table pilot.training_tracks rename to training_tracks_gone');
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const saved = await ownPostAs(AS_B, { use_id: 'use-b', amount: 6, unit: 'g', per: 'day', split: false });
    expect(saved.status).toBe(200);
    expect(saved.body.dose).toMatchObject({ amount: 6, check: { status: 'unavailable', reason: 'check_failed' } });
    expect(saved.body.long_road).toEqual({ available: false, reason: 'check_failed' });
    expect(await count()).toBe(2);
    const read = await ownGetAs(AS_B);
    expect(read.status).toBe(200);
    expect((read.body.doses as Array<{ amount: number; check: { status: string } }>)[0]).toMatchObject({ amount: 6, check: { status: 'unavailable' } });
    expect((await staffGetAs(COACH, ATHLETE_B)).status).toBe(200);
    expect((await staffPostAs(COACH, { athlete_id: ATHLETE_B, use_id: 'use-b', amount: 5, unit: 'g', per: 'day', split: false })).status).toBe(200);
    expect(await count()).toBe(3);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  test('a dose carried to a corrected entry is not checked against the new words', async () => {
    const client = await useFreshDatabase('da_check_carried');
    await addTrack(client);
    await addUse(client, 'use-1', ATHLETE_B);
    await ownPostAs(AS_B, { use_id: 'use-1', amount: 4, unit: 'g', per: 'day', split: false });
    await addUse(client, 'use-2', ATHLETE_B, 'use-1');
    await client.query(`update pilot.athlete_supplement_uses set long_road_pick = 'Creatine monohydrate' where use_id = 'use-2'`);
    const read = await ownGetAs(AS_B);
    expect((read.body.doses as Array<{ typed_for_use_id: string; check: unknown }>)[0]).toMatchObject({ typed_for_use_id: 'use-1', check: { status: 'not_checked', reason: 'typed_for_earlier_entry' } });
  });

  test('amount, unit, per and split are all required, typed and bounded; a refused body writes nothing', async () => {
    const client = await useFreshDatabase('da_validation');
    await addUse(client, 'use-a', ATHLETE_A);
    const ok = { use_id: 'use-a', ...DOSE };
    const drop = (key: string) => { const body: Record<string, unknown> = { ...ok }; delete body[key]; return body; };
    const bad: Array<[string, unknown]> = [
      ['no use_id', drop('use_id')], ['no amount', drop('amount')], ['no unit', drop('unit')], ['no per', drop('per')], ['no split', drop('split')],
      ['amount over the bound', { ...ok, amount: 100001 }], ['negative amount', { ...ok, amount: -1 }], ['four decimals', { ...ok, amount: 1.2345 }],
      ['a string amount', { ...ok, amount: '5' }], ['a bad unit', { ...ok, unit: 'kg' }], ['a bad per', { ...ok, per: 'week' }], ['a string split', { ...ok, split: 'yes' }],
      ['a numeric use_id', { ...ok, use_id: 12 }], ['not an object', 'x'],
    ];
    for (const [label, body] of bad) expect({ label, status: (await ownPostAs(AS_A, body)).status }).toEqual({ label, status: 400 });
    expect(await count()).toBe(0);
    for (const unit of ['g', 'mg', 'mmol', 'g_per_kg', 'mg_per_kg']) {
      expect({ unit, status: (await ownPostAs(AS_A, { ...ok, unit, amount: 0.001 })).status }).toEqual({ unit, status: 200 });
    }
    expect((await ownPostAs(AS_A, { ...ok, amount: 100000, per: 'dose' })).body.dose).toMatchObject({ amount: 100000, per: 'dose' });
  });

  test('each save records an audit row naming the actor, with ids only, in the same transaction', async () => {
    const client = await useFreshDatabase('da_audit');
    await addUse(client, 'use-a', ATHLETE_A);
    await ownPostAs(AS_A, { use_id: 'use-a', amount: 4321, unit: 'mg', per: 'day', split: false });
    await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-a', amount: 8765, unit: 'mg', per: 'day', split: false });
    const rows = (await client.query(
      `select event_type, actor_role, organization_id, details from pilot.audit_events where entity_type = 'athlete_supplement_dose' order by created_at`,
    )).rows;
    expect(rows.map((r) => [r.event_type, r.actor_role])).toEqual([['create', 'athlete'], ['update', 'coach']]);
    for (const row of rows) {
      expect(row.organization_id).toBe(ORG);
      expect(JSON.stringify(row.details)).not.toMatch(/4321|8765|\bmg\b/);
      expect(Object.keys(row.details).sort()).toEqual(['athlete_id', 'carried_dose_id', 'dose_id', 'supersedes_dose_id', 'use_id']);
    }
    expect((await ownPostAs(AS_A, { use_id: 'use-a', amount: -5, unit: 'mg', per: 'day', split: false })).status).toBe(400);
    expect((await client.query(`select count(*)::int as n from pilot.audit_events where entity_type = 'athlete_supplement_dose'`)).rows[0].n).toBe(2);
    // A correction of a dose carried from an older entry version is an update that names the carried dose.
    await addUse(client, 'use-b', ATHLETE_A, 'use-a');
    const carriedFix = await staffPostAs(COACH, { athlete_id: ATHLETE_A, use_id: 'use-b', amount: 9, unit: 'mg', per: 'day', split: false });
    expect(carriedFix.status).toBe(200);
    const last = (await client.query(`select event_type, details from pilot.audit_events where entity_type = 'athlete_supplement_dose' order by created_at desc limit 1`)).rows[0];
    expect(last.event_type).toBe('update');
    expect(last.details.supersedes_dose_id).toBeNull();
    expect(typeof last.details.carried_dose_id).toBe('string');
  });
});
