// Real PostgreSQL test for NUTRI-1 PR 8: athleteNutritionLogs.ts's staff side and its two coach routes,
// /api/pilot/coach/athlete-supplements and /api/pilot/coach/athlete-intake-logs (GET, POST each), on top of the
// tables of PRs 6a and 6b and the athlete routes of PR 7.
//
// WHAT IS REAL AND WHAT IS FAKED. requirePrincipal is faked (there is no session store), and './db' is routed into
// a disposable embedded Postgres (the athleteSessionLogRoutes.pg.test.ts pattern). Everything between is the
// shipped code: the route handlers, the real requireRole and assertActorCanAccessAthlete, the module's SQL, the
// real audit writer and the real jsonError. What it proves: the role matrix (any coach of the gym, the
// organization admin and admin READ; only a COACH corrects; athlete, parent, board, platform owner, volunteer,
// staff, another gym's staff and a deleted athlete are refused before anything is read or written); a coach
// only CORRECTS (never creates a first entry or a day's first row); a correction is a new row and the original
// stays, any day, no time window; the stale and not-found answers; the coach note reads as typed; the athlete
// sees the coach's correction in their own list; the audit rows name the coach and carry ids only.
// It never connects to production or staging.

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

import { GET as intakeGet, POST as intakePost } from '../../../app/api/pilot/coach/athlete-intake-logs/route';
import { GET as supplementsGet, POST as supplementsPost } from '../../../app/api/pilot/coach/athlete-supplements/route';
import { GET as athleteIntakeGet } from '../../../app/api/pilot/athlete/intake-log/route';
import { GET as athleteSupplementsGet } from '../../../app/api/pilot/athlete/supplements/route';
import { saveOwnIntakeRow, saveOwnSupplementEntry } from './athleteNutritionLogs';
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

const ORG = 'org-coach-nutrition';
const OTHER_ORG = 'org-coach-nutrition-other';
const ATHLETE_A = 'ath-cn-a';
const ATHLETE_B = 'ath-cn-b';
const DELETED_ATHLETE = 'ath-cn-deleted';
const RECORD_COACH_PREFIX = 'acct-cn-record-coach-';
const PARENT_ACCOUNT = 'acct-cn-parent';

const mockRequirePrincipal = requirePrincipal as jest.Mock;

function principal(role: PilotRole, accountId: string, organizationId = ORG, athleteId: string | null = null): PilotPrincipal {
  return { accountId, role, organizationId, athleteId, sessionToken: 'test', authProvider: 'microsoft' };
}

// A coach reaches the whole gym (issue #1480): this one is not the coach of record of anyone.
const COACH = principal('coach', 'acct-cn-coach');
const ORG_ADMIN = principal('organization_admin', 'acct-cn-org-admin');
const ADMIN = principal('admin', 'acct-cn-admin');
const AS_A = principal('athlete', 'acct-cn-a', ORG, ATHLETE_A);
const OTHER_GYM_COACH = principal('coach', 'acct-cn-other-coach', OTHER_ORG);
const OTHER_GYM_ADMIN = principal('organization_admin', 'acct-cn-other-admin', OTHER_ORG);
const NO_ACCESS: Array<[string, PilotPrincipal]> = [
  ['athlete', AS_A],
  ['parent', principal('parent', PARENT_ACCOUNT)],
  ['platform_owner', principal('platform_owner', 'acct-cn-owner')],
  ['board', principal('board', 'acct-cn-board')],
  ['volunteer', principal('volunteer', 'acct-cn-volunteer')],
  ['staff', principal('staff', 'acct-cn-staff')],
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
  // The parent is ATHLETE_A's linked guardian, so assertActorCanAccessAthlete alone would admit them: the
  // refusals below are requireRole's.
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $2, 'microsoft')`,
    [PARENT_ACCOUNT, ORG],
  );
  await client.query(
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-cn-1', $2, 'Linked Guardian')`,
    [ORG, PARENT_ACCOUNT],
  );
  await client.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
     values ($1, 'parent-cn-1', $2, 'parent')`,
    [ORG, ATHLETE_A],
  );
  return client;
}

/** The athlete's own save, through the module (the athlete routes are PR 7's tests). */
async function athleteAdds(athleteId: string, org = ORG, values: Record<string, unknown> = {}): Promise<{ use_id: string }> {
  const actor = principal('athlete', `acct-cn-${athleteId}`, org, athleteId);
  return saveOwnSupplementEntry(actor, athleteId, null, {
    product: 'creatine', batch_number: null, started_on: '2026-12-01', ended_on: null, dose_text: null, timing: null,
    note: null, long_road_pick: null, ...values,
  } as never);
}
async function athleteSavesDay(athleteId: string, values: Record<string, unknown> = {}): Promise<{ intake_id: string }> {
  const actor = principal('athlete', `acct-cn-${athleteId}`, ORG, athleteId);
  return saveOwnIntakeRow(actor, athleteId, null, {
    intake_before: 'oats', intake_during: null, intake_after: null, hydration_note: null, tolerance_note: null,
    body_mass_coach_note: null, ...values,
  } as never);
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
  cacheControl: string | null;
}

async function answer(response: Response): Promise<Answer> {
  return { status: response.status, body: await response.json(), cacheControl: response.headers.get('cache-control') };
}

async function postTo(route: typeof supplementsPost, path: string, as: PilotPrincipal, body: unknown): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  return answer(await route(new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })));
}
const postSupplement = (as: PilotPrincipal, body: unknown) => postTo(supplementsPost, '/api/pilot/coach/athlete-supplements', as, body);
const postIntake = (as: PilotPrincipal, body: unknown) => postTo(intakePost, '/api/pilot/coach/athlete-intake-logs', as, body);

async function getFrom(route: typeof supplementsGet, path: string, as: PilotPrincipal, athleteId: string | null): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  const query = athleteId === null ? '' : `?athlete_id=${encodeURIComponent(athleteId)}`;
  return answer(await route(new NextRequest(`http://localhost${path}${query}`)));
}
const getSupplements = (as: PilotPrincipal, athleteId: string | null) => getFrom(supplementsGet, '/api/pilot/coach/athlete-supplements', as, athleteId);
const getIntake = (as: PilotPrincipal, athleteId: string | null) => getFrom(intakeGet, '/api/pilot/coach/athlete-intake-logs', as, athleteId);

async function storedSupplements(client: Client) {
  return (await client.query(
    `select organization_id, athlete_id, product, supersedes_use_id is not null as is_correction, created_by_account_id
       from pilot.athlete_supplement_uses order by created_at, use_id`,
  )).rows;
}
async function storedIntake(client: Client) {
  return (await client.query(
    `select organization_id, athlete_id, logged_on::text as logged_on, intake_before, body_mass_coach_note,
            supersedes_intake_id is not null as is_correction, created_by_account_id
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

describe('GET /api/pilot/coach/athlete-supplements and athlete-intake-logs', () => {
  test('any coach of the gym, the organization admin and the admin read an athlete\'s current entries as stored', async () => {
    await useFreshDatabase('cn_read');
    await athleteAdds(ATHLETE_A, ORG, { product: 'older', started_on: '2026-11-01', dose_text: 'as on the label' });
    await athleteAdds(ATHLETE_A, ORG, { product: 'newer', started_on: '2026-12-02' });
    await athleteSavesDay(ATHLETE_A, { intake_before: 'oats', body_mass_coach_note: 'felt light on the scale' });
    for (const who of [COACH, ORG_ADMIN, ADMIN]) {
      const supplements = await getSupplements(who, ATHLETE_A);
      expect(supplements.status).toBe(200);
      expect(supplements.cacheControl).toBe('private, no-store');
      expect((supplements.body.entries as Array<{ product: string }>).map((entry) => entry.product)).toEqual(['newer', 'older']);
      const days = await getIntake(who, ATHLETE_A);
      expect(days.status).toBe(200);
      // The coach note reads exactly as typed; nothing is derived or flagged.
      expect(days.body.days).toEqual([expect.objectContaining({ intake_before: 'oats', body_mass_coach_note: 'felt light on the scale', supersedes_intake_id: null })]);
      expect(JSON.stringify(days.body)).not.toMatch(/flag|alert|average|total|trend/i);
    }
  });

  test('only the current row of each is read: a corrected original is not listed', async () => {
    await useFreshDatabase('cn_current');
    const first = await athleteAdds(ATHLETE_A, ORG, { product: 'creatin' });
    await postSupplement(COACH, { athlete_id: ATHLETE_A, corrects_use_id: first.use_id, product: 'creatine', started_on: '2026-12-01' });
    const list = await getSupplements(ORG_ADMIN, ATHLETE_A);
    expect((list.body.entries as Array<{ product: string }>).map((entry) => entry.product)).toEqual(['creatine']);
  });

  test.each(NO_ACCESS)('%s may not read either list', async (_role, who) => {
    await useFreshDatabase('cn_read_roles');
    expect((await getSupplements(who, ATHLETE_A)).status).toBe(403);
    expect((await getIntake(who, ATHLETE_A)).status).toBe(403);
  });

  test("a missing athlete, a deleted athlete and a missing id are refused; another gym's staff read only their own gym, never this one's", async () => {
    const client = await useFreshDatabase('cn_read_scope');
    await athleteAdds(ATHLETE_A, ORG, { product: 'mine' });
    await athleteSavesDay(ATHLETE_A, { body_mass_coach_note: 'private to this gym' });
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG, DELETED_ATHLETE]);
    const refused = [
      await getSupplements(COACH, 'ath-does-not-exist'), await getSupplements(COACH, DELETED_ATHLETE),
      await getIntake(COACH, 'ath-does-not-exist'), await getIntake(COACH, DELETED_ATHLETE),
    ];
    expect(refused.map((result) => result.status >= 400)).toEqual(refused.map(() => true));
    // The other gym has an athlete with the same id: its staff reach THAT athlete, whose lists are empty. Nothing of ORG's leaks.
    for (const who of [OTHER_GYM_COACH, OTHER_GYM_ADMIN]) {
      const supplements = await getSupplements(who, ATHLETE_A);
      const days = await getIntake(who, ATHLETE_A);
      expect({ status: supplements.status, entries: supplements.body.entries }).toEqual({ status: 200, entries: [] });
      expect({ status: days.status, days: days.body.days }).toEqual({ status: 200, days: [] });
      expect(JSON.stringify([supplements.body, days.body])).not.toMatch(/mine|private to this gym/);
    }
    expect((await getSupplements(COACH, null)).status).toBe(400);
    expect((await getIntake(COACH, null)).status).toBe(400);
  });
});

describe('the writer\'s display name on the coach readers (NUTRI-2 N2-11a; plan 2.7 "Corrected by <name> on <date>")', () => {
  const NAMED_COACH = principal('coach', 'acct-cn-named-coach');
  const UNNAMED_COACH = principal('coach', 'acct-cn-unnamed-coach');

  async function seedWriters(client: Client): Promise<void> {
    for (const [id, org] of [[NAMED_COACH.accountId, ORG], [UNNAMED_COACH.accountId, ORG], ['acct-cn-other-gym-writer', OTHER_ORG]] as const) {
      await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`, [id, org]);
    }
    // The typed name is read only for an active membership here in a role that may carry a name (storedStaffNameSql).
    await client.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [NAMED_COACH.accountId, ORG]);
    await client.query(`insert into pilot.account_profiles (organization_id, account_id, staff_display_name) values ($1, $2, 'Jordan Rivera')`, [ORG, NAMED_COACH.accountId]);
    // The athlete's own account, so a row the athlete wrote reads as the athlete's.
    await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id) values ($1, 'athlete', $2, 'microsoft', $3)`, [`acct-cn-${ATHLETE_A}`, ORG, ATHLETE_A]);
  }

  test('a row a coach corrected carries the coach\'s name (the name source of the targets route); a row the athlete wrote has none; no account id is in either response', async () => {
    const client = await useFreshDatabase('cn_names');
    await seedWriters(client);
    const entry = await athleteAdds(ATHLETE_A, ORG, { product: 'creatine' });
    await athleteAdds(ATHLETE_A, ORG, { product: 'caffeine', started_on: '2026-12-05' });
    const day = await athleteSavesDay(ATHLETE_A, { intake_before: 'oats' });
    expect((await postSupplement(NAMED_COACH, { athlete_id: ATHLETE_A, corrects_use_id: entry.use_id, product: 'creatine', started_on: '2026-12-01' })).status).toBe(200);
    expect((await postIntake(NAMED_COACH, { athlete_id: ATHLETE_A, corrects_intake_id: day.intake_id, intake_before: 'oats and eggs' })).status).toBe(200);
    for (const who of [COACH, ORG_ADMIN, ADMIN]) {
      const supplements = (await getSupplements(who, ATHLETE_A)).body.entries as Array<Record<string, unknown>>;
      expect(supplements.find((row) => row.product === 'creatine')).toMatchObject({ written_by: 'staff', written_by_name: 'Coach Jordan Rivera' });
      expect(supplements.find((row) => row.product === 'caffeine')).toMatchObject({ written_by: 'athlete', written_by_name: null });
      const days = (await getIntake(who, ATHLETE_A)).body.days as Array<Record<string, unknown>>;
      expect(days).toEqual([expect.objectContaining({ written_by: 'staff', written_by_name: 'Coach Jordan Rivera' })]);
      const text = JSON.stringify([supplements, days]);
      expect(text).not.toContain('created_by_account_id');
      expect(text).not.toContain('writer');
      expect(text).not.toContain(NAMED_COACH.accountId);
      expect(text).not.toContain(`acct-cn-${ATHLETE_A}`);
    }
  });

  test('a writer with no typed name and no login reads "Your coach" (what coachDisplayNameFor gives for nobody), never an account id or any part of an email', async () => {
    const client = await useFreshDatabase('cn_names_unnamed');
    await seedWriters(client);
    const entry = await athleteAdds(ATHLETE_A, ORG, { product: 'creatine' });
    await postSupplement(UNNAMED_COACH, { athlete_id: ATHLETE_A, corrects_use_id: entry.use_id, product: 'creatine', started_on: '2026-12-01' });
    const rows = (await getSupplements(COACH, ATHLETE_A)).body.entries as Array<Record<string, unknown>>;
    expect(rows).toEqual([expect.objectContaining({ written_by: 'staff', written_by_name: 'Your coach' })]);
    expect(JSON.stringify(rows)).not.toContain(UNNAMED_COACH.accountId);
    expect(JSON.stringify(rows)).not.toContain('@');
  });

  test('another gym\'s account that wrote a row never resolves to a name here (tenancy: the lookup is by the asking gym)', async () => {
    const client = await useFreshDatabase('cn_names_tenancy');
    await seedWriters(client);
    await client.query(`insert into pilot.account_profiles (organization_id, account_id, staff_display_name) values ($1, 'acct-cn-other-gym-writer', 'Elsewhere Person')`, [OTHER_ORG]);
    const entry = await athleteAdds(ATHLETE_A, ORG, { product: 'creatine' });
    await client.query(`update pilot.athlete_supplement_uses set created_by_account_id = 'acct-cn-other-gym-writer' where use_id = $1`, [entry.use_id]);
    const rows = (await getSupplements(COACH, ATHLETE_A)).body.entries as Array<Record<string, unknown>>;
    expect(rows).toEqual([expect.objectContaining({ written_by: 'staff', written_by_name: 'Your coach' })]);
    expect(JSON.stringify(rows)).not.toContain('Elsewhere');
  });

  test('the ATHLETE\'s own routes are unchanged: no written_by_name and no account id in either response', async () => {
    const client = await useFreshDatabase('cn_names_athlete');
    await seedWriters(client);
    const entry = await athleteAdds(ATHLETE_A, ORG, { product: 'creatine' });
    await postSupplement(NAMED_COACH, { athlete_id: ATHLETE_A, corrects_use_id: entry.use_id, product: 'creatine', started_on: '2026-12-01' });
    const day = await athleteSavesDay(ATHLETE_A);
    await postIntake(NAMED_COACH, { athlete_id: ATHLETE_A, corrects_intake_id: day.intake_id, intake_before: 'x' });
    mockRequirePrincipal.mockResolvedValue(AS_A);
    const supplements = await (await athleteSupplementsGet(new NextRequest('http://localhost/api/pilot/athlete/supplements'))).text();
    const days = await (await athleteIntakeGet(new NextRequest('http://localhost/api/pilot/athlete/intake-log'))).text();
    for (const text of [supplements, days]) {
      expect(text).toContain('"written_by":"staff"');
      expect(text).not.toContain('written_by_name');
      expect(text).not.toContain('Jordan');
      expect(text).not.toContain(NAMED_COACH.accountId);
      expect(text).not.toContain('created_by_account_id');
    }
  });
});

describe('POST /api/pilot/coach/athlete-supplements', () => {
  test('a coach corrects an entry: a new row for the same athlete, the original stays, the audit names the coach', async () => {
    const client = await useFreshDatabase('cn_sup_fix');
    const first = await athleteAdds(ATHLETE_A, ORG, { product: 'creatin', started_on: '2026-11-10' });
    const fixed = await postSupplement(COACH, { athlete_id: ATHLETE_A, corrects_use_id: first.use_id, product: ' creatine ', dose_text: 'a scoop' });
    expect(fixed.status).toBe(200);
    expect(fixed.cacheControl).toBe('private, no-store');
    // No start sent: the original's start is kept.
    expect(fixed.body.entry).toMatchObject({ product: 'creatine', dose_text: 'a scoop', started_on: '2026-11-10', supersedes_use_id: first.use_id });
    expect(await storedSupplements(client)).toEqual([
      expect.objectContaining({ athlete_id: ATHLETE_A, product: 'creatin', is_correction: false, created_by_account_id: `acct-cn-${ATHLETE_A}` }),
      expect.objectContaining({ athlete_id: ATHLETE_A, product: 'creatine', is_correction: true, created_by_account_id: COACH.accountId }),
    ]);
    const rows = await audit(client, 'athlete_supplement_use');
    expect(rows.map((row) => [row.event_type, row.actor_role])).toEqual([['create', 'athlete'], ['update', 'coach']]);
    expect(rows[1].details).toEqual({ athlete_id: ATHLETE_A, use_id: (fixed.body.entry as { use_id: string }).use_id, supersedes_use_id: first.use_id });
    expect(JSON.stringify(rows)).not.toContain('creatine');
    // The athlete sees the coach's correction in their own list (PR 7's route reads the same rows).
    const mine = (await client.query(
      `select product from pilot.athlete_supplement_uses u where organization_id = $1 and athlete_id = $2
         and not exists (select 1 from pilot.athlete_supplement_uses s where s.organization_id = u.organization_id and s.supersedes_use_id = u.use_id)`,
      [ORG, ATHLETE_A],
    )).rows;
    expect(mine).toEqual([{ product: 'creatine' }]);
  });

  test('a coach never creates: no corrects_use_id is a 400, and nothing is written', async () => {
    const client = await useFreshDatabase('cn_sup_create');
    const result = await postSupplement(COACH, { athlete_id: ATHLETE_A, product: 'new product' });
    expect({ status: result.status, code: result.body.code }).toEqual({ status: 400, code: 'ATHLETE_SUPPLEMENT_INVALID' });
    expect(await storedSupplements(client)).toEqual([]);
  });

  test('the organization admin and the admin cannot correct, nor can the athlete or any other role; another gym\'s coach finds nothing to correct', async () => {
    const client = await useFreshDatabase('cn_sup_roles');
    const first = await athleteAdds(ATHLETE_A);
    for (const who of [ORG_ADMIN, ADMIN, ...NO_ACCESS.map(([, p]) => p), OTHER_GYM_ADMIN]) {
      const result = await postSupplement(who, { athlete_id: ATHLETE_A, corrects_use_id: first.use_id, product: 'changed' });
      expect({ role: who.role, status: result.status }).toEqual({ role: who.role, status: 403 });
    }
    // Another gym's coach reaches their own gym's athlete of the same id, where this entry does not exist: a 404.
    expect((await postSupplement(OTHER_GYM_COACH, { athlete_id: ATHLETE_A, corrects_use_id: first.use_id, product: 'changed' })).status).toBe(404);
    expect(await storedSupplements(client)).toHaveLength(1);
  });

  test("a stale target is a 409; another athlete's entry, another gym's, a missing one and a missing athlete id are refused", async () => {
    const client = await useFreshDatabase('cn_sup_stale');
    const first = await athleteAdds(ATHLETE_A, ORG, { product: 'one' });
    await postSupplement(COACH, { athlete_id: ATHLETE_A, corrects_use_id: first.use_id, product: 'one fixed' });
    const stale = await postSupplement(COACH, { athlete_id: ATHLETE_A, corrects_use_id: first.use_id, product: 'one again' });
    expect({ status: stale.status, code: stale.body.code }).toEqual({ status: 409, code: 'ATHLETE_SUPPLEMENT_STALE' });
    // The entry belongs to A: naming B as the athlete is a 404, and so is a missing id.
    expect((await postSupplement(COACH, { athlete_id: ATHLETE_B, corrects_use_id: first.use_id, product: 'x' })).status).toBe(404);
    expect((await postSupplement(COACH, { athlete_id: ATHLETE_A, corrects_use_id: 'no-such-entry', product: 'x' })).status).toBe(404);
    expect((await postSupplement(COACH, { corrects_use_id: first.use_id, product: 'x' })).status).toBe(400);
    expect((await postSupplement(OTHER_GYM_COACH, { athlete_id: ATHLETE_A, corrects_use_id: first.use_id, product: 'x' })).status).toBe(404);
    expect(await storedSupplements(client)).toHaveLength(2);
  });

  test('a blank product and oversized words are 400s with nothing written', async () => {
    const client = await useFreshDatabase('cn_sup_bad');
    const first = await athleteAdds(ATHLETE_A);
    for (const body of [{ product: '   ' }, { product: '' }, { product: 'x'.repeat(121) }, { product: 'a', timing: 'with lunch' }, { product: 'a', note: 'n'.repeat(301) }]) {
      const result = await postSupplement(COACH, { athlete_id: ATHLETE_A, corrects_use_id: first.use_id, ...body });
      expect({ body, status: result.status }).toEqual({ body, status: 400 });
    }
    expect(await storedSupplements(client)).toHaveLength(1);
  });
});

describe('POST /api/pilot/coach/athlete-intake-logs', () => {
  test('the coach\'s POST answers as the list will: written_by staff and the athlete\'s own earlier words in athlete_version (plan 2.7)', async () => {
    await useFreshDatabase('cn_int_version');
    const client = activeClient as Client;
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id) values ('acct-cn-ath-cn-a', 'athlete', $1, 'microsoft', $2)`,
      [ORG, ATHLETE_A],
    );
    await client.query(
      `insert into pilot.athlete_intake_logs (organization_id, intake_id, athlete_id, logged_on, intake_before, body_mass_coach_note, created_by_account_id, created_at)
       values ($1, 'mine', $2, '2026-11-02', 'my toast', 'my note', 'acct-cn-ath-cn-a', now() - interval '1 minute')`,
      [ORG, ATHLETE_A],
    );
    const fixed = await postIntake(COACH, { athlete_id: ATHLETE_A, corrects_intake_id: 'mine', intake_before: 'coach words' });
    expect(fixed.status).toBe(200);
    expect(fixed.body.day).toMatchObject({
      written_by: 'staff', intake_before: 'coach words',
      athlete_version: { intake_id: 'mine', intake_before: 'my toast', body_mass_coach_note: 'my note' },
    });
    const listed = (await getIntake(COACH, ATHLETE_A)).body.days as Array<{ written_by: string; athlete_version: { intake_id: string } | null }>;
    expect(listed[0]).toMatchObject({ written_by: 'staff', athlete_version: { intake_id: 'mine' } });
  });

  test('a coach corrects any day with a new row for the same day; the coach note round-trips; the original stays', async () => {
    const client = await useFreshDatabase('cn_int_fix');
    await client.query(
      `insert into pilot.athlete_intake_logs (organization_id, intake_id, athlete_id, logged_on, intake_before, created_by_account_id, created_at)
       values ($1, 'old-day', $2, '2026-11-02', 'toast', 'acct-cn-ath-cn-a', now() - interval '1 minute')`,
      [ORG, ATHLETE_A],
    );
    const fixed = await postIntake(COACH, { athlete_id: ATHLETE_A, corrects_intake_id: 'old-day', intake_before: 'toast and jam', body_mass_coach_note: ' asked about making weight ' });
    expect(fixed.status).toBe(200);
    expect(fixed.body.day).toMatchObject({ logged_on: '2026-11-02', intake_before: 'toast and jam', body_mass_coach_note: 'asked about making weight', supersedes_intake_id: 'old-day' });
    expect(await storedIntake(client)).toEqual([
      expect.objectContaining({ logged_on: '2026-11-02', intake_before: 'toast', is_correction: false }),
      expect.objectContaining({ logged_on: '2026-11-02', intake_before: 'toast and jam', is_correction: true, created_by_account_id: COACH.accountId }),
    ]);
    const rows = await audit(client, 'athlete_intake_log');
    expect(rows.map((row) => [row.event_type, row.actor_role])).toEqual([['update', 'coach']]);
    expect(JSON.stringify(rows)).not.toMatch(/jam|weight/);
    // A coach may clear every field (a correction), as the athlete may.
    const cleared = await postIntake(COACH, { athlete_id: ATHLETE_A, corrects_intake_id: (fixed.body.day as { intake_id: string }).intake_id });
    expect(cleared.status).toBe(200);
    expect(cleared.body.day).toMatchObject({ intake_before: null, body_mass_coach_note: null, logged_on: '2026-11-02' });
    // The athlete's own double-tap rule is untouched: today's first row is still theirs to write.
    expect((await athleteSavesDay(ATHLETE_A)).intake_id).toBeTruthy();
  });

  test('a coach never creates a first row: no corrects_intake_id is a 400 and nothing is written', async () => {
    const client = await useFreshDatabase('cn_int_create');
    const result = await postIntake(COACH, { athlete_id: ATHLETE_A, intake_before: 'oats' });
    expect({ status: result.status, code: result.body.code }).toEqual({ status: 400, code: 'ATHLETE_INTAKE_INVALID' });
    expect((await postIntake(COACH, { athlete_id: ATHLETE_A })).status).toBe(400);
    expect(await storedIntake(client)).toEqual([]);
  });

  test('the organization admin, the admin and every other role cannot correct', async () => {
    const client = await useFreshDatabase('cn_int_roles');
    const day = await athleteSavesDay(ATHLETE_A);
    for (const who of [ORG_ADMIN, ADMIN, ...NO_ACCESS.map(([, p]) => p), OTHER_GYM_ADMIN]) {
      const result = await postIntake(who, { athlete_id: ATHLETE_A, corrects_intake_id: day.intake_id, intake_before: 'changed' });
      expect({ role: who.role, status: result.status }).toEqual({ role: who.role, status: 403 });
    }
    expect((await postIntake(OTHER_GYM_COACH, { athlete_id: ATHLETE_A, corrects_intake_id: day.intake_id, intake_before: 'changed' })).status).toBe(404);
    expect(await storedIntake(client)).toHaveLength(1);
  });

  test("a stale target is a 409; another athlete's day, a missing one and a missing athlete id are refused", async () => {
    const client = await useFreshDatabase('cn_int_stale');
    const day = await athleteSavesDay(ATHLETE_A);
    await postIntake(COACH, { athlete_id: ATHLETE_A, corrects_intake_id: day.intake_id, intake_before: 'fixed' });
    const stale = await postIntake(COACH, { athlete_id: ATHLETE_A, corrects_intake_id: day.intake_id, intake_before: 'again' });
    expect({ status: stale.status, code: stale.body.code }).toEqual({ status: 409, code: 'ATHLETE_INTAKE_STALE' });
    expect((await postIntake(COACH, { athlete_id: ATHLETE_B, corrects_intake_id: day.intake_id, intake_before: 'x' })).status).toBe(404);
    expect((await postIntake(COACH, { athlete_id: ATHLETE_A, corrects_intake_id: 'no-such-day', intake_before: 'x' })).status).toBe(404);
    expect((await postIntake(COACH, { corrects_intake_id: day.intake_id, intake_before: 'x' })).status).toBe(400);
    expect(await storedIntake(client)).toHaveLength(2);
  });

  test('oversized notes are 400s with nothing written', async () => {
    const client = await useFreshDatabase('cn_int_bad');
    const day = await athleteSavesDay(ATHLETE_A);
    for (const body of [{ intake_before: 'x'.repeat(201) }, { body_mass_coach_note: 'x'.repeat(301) }, { hydration_note: 5 }]) {
      const result = await postIntake(COACH, { athlete_id: ATHLETE_A, corrects_intake_id: day.intake_id, ...body });
      expect({ body, status: result.status }).toEqual({ body, status: 400 });
    }
    expect(await storedIntake(client)).toHaveLength(1);
  });
});
