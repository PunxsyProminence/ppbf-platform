// Real PostgreSQL contract test for readAdultEarnedItems (lane FLOORCARD, FC-3a; plan
// docs/current/FLOORCARD_PLAN.md section 4). An adult's card holds only their own records, read
// at request time:
//
//   1. SESSIONS COACHED: a seal per rung (5, 13, ...) the coach's COMPLETED runs have crossed,
//      dated by the gym's night of the crossing run; an abandoned, live or state-less run never
//      counts, nor another coach's, nor a run in another gym;
//   2. DRILLS FLOOR-TESTED: each drill version this coach marked in this gym, once, dated by their
//      first mark;
//   3. DEVELOPMENT GOALS: the coach's own goals in this gym marked completed, and only those;
//   4. CERTIFICATIONS (Q5 A): current, unexpired (an expiry of today still counts), of an active
//      type, and never state-statutory, revoked or stored as expired; never the document, the
//      verifier or the verifier's note;
//   5. FAMILY GOALS MET (Q8 A): for this guardian's linked children under 18, the completed goals
//      the family goals page shows them, never another guardian's, a retired one, an adult
//      child's, a deleted child's or an unlinked child's; a child who leaves the guardian's page
//      mid-read takes only their own goals off the card;
//   6. WHICH PARTS: each role's card carries only its own parts; the board's is empty.
//
// Spins up the same disposable, local-only embedded Postgres the other suites use. It NEVER
// connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows[0] ?? null;
  }),
}));

import { readAdultEarnedItems } from './adultEarnedItems';
import type { PilotRole } from './contracts';
import * as guardianAccessModule from './guardianAccess';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-adult-earned-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const TEMPLATE_DB = 'adult_earned_template';

const ORG = 'org-adult-earned';
const OTHER_ORG = 'org-adult-earned-other';
const COACH = 'acct-ae-coach';
const OTHER_COACH = 'acct-ae-coach-two';
const ADMIN = 'acct-ae-admin';
const STAFF = 'acct-ae-staff';
const VOLUNTEER = 'acct-ae-volunteer';
const BOARD = 'acct-ae-board';
const GUARDIAN = 'acct-ae-guardian';
const OTHER_GUARDIAN = 'acct-ae-guardian-two';
const KID = 'ATH-AE-KID';
const SIBLING = 'ATH-AE-SIBLING';
const ADULT_KID = 'ATH-AE-ADULT';
const DELETED_KID = 'ATH-AE-DELETED';
const OTHER_KID = 'ATH-AE-OTHER';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let databaseCounter = 0;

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
      if (address === null || typeof address === 'string') {
        reject(new Error('Could not determine a free port'));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function createDatabase(name: string, template?: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(template ? `create database ${name} template ${template}` : `create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** The whole schema (in the `all` order), two gyms, the adults and the children, built once. */
async function buildTemplate(): Promise<void> {
  const client = await createDatabase(TEMPLATE_DB);
  try {
    await applyFullSchema(client, { infraDir: INFRA_DIR });
    for (const org of [ORG, OTHER_ORG]) {
      await client.query(
        `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
        [org],
      );
      await client.query(
        `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
         values ($1, 'boxing', 'Boxing', 'striking', 'head_impact') on conflict do nothing`,
        [org],
      );
    }
    for (const [accountId, role] of [
      [COACH, 'coach'], [OTHER_COACH, 'coach'], [ADMIN, 'organization_admin'], [STAFF, 'staff'],
      [VOLUNTEER, 'volunteer'], [BOARD, 'board'], [GUARDIAN, 'parent'], [OTHER_GUARDIAN, 'parent'],
    ] as const) {
      await client.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`,
        [accountId, role, ORG],
      );
      await client.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role) values ($1, $2, $3)`,
        [accountId, ORG, role],
      );
    }
    // The coach also coaches at the second gym.
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role) values ($1, $2, 'coach')`,
      [COACH, OTHER_ORG],
    );
    for (const [athleteId, name, dob, deleted] of [
      [KID, 'Avery Doe', '2012-03-04', false],
      [SIBLING, 'Blake Doe', '2014-05-06', false],
      [ADULT_KID, 'Casey Doe', '2000-01-01', false],
      [DELETED_KID, 'Drew Doe', '2012-03-04', true],
      [OTHER_KID, 'Emery Roe', '2012-03-04', false],
    ] as const) {
      await client.query(
        `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
           emergency_contact, active_flag, coach_id, created_at, updated_at, deleted_at)
         values ($1, $2, $3, $4, 'fly', 'active', 'contact', true, $5, now(), now(), $6)`,
        [ORG, athleteId, name, dob, COACH, deleted ? new Date().toISOString() : null],
      );
    }
    for (const [account, parentId, athleteId] of [
      [GUARDIAN, 'P-AE-1', KID],
      [GUARDIAN, 'P-AE-1', SIBLING],
      [GUARDIAN, 'P-AE-1', ADULT_KID],
      [GUARDIAN, 'P-AE-1', DELETED_KID],
      [OTHER_GUARDIAN, 'P-AE-2', KID],
      [OTHER_GUARDIAN, 'P-AE-2', OTHER_KID],
    ] as const) {
      await client.query(
        `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, $2, $3, 'A Guardian')
         on conflict do nothing`,
        [ORG, parentId, account],
      );
      await client.query(
        `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
         values ($1, $2, $3, 'parent')`,
        [ORG, parentId, athleteId],
      );
    }
  } finally {
    await client.end();
  }
}

async function withDatabase(run: (client: Client) => Promise<void>): Promise<void> {
  databaseCounter += 1;
  const client = await createDatabase(`adult_earned_${databaseCounter}`, TEMPLATE_DB);
  activeClient = client;
  try {
    await run(client);
  } finally {
    activeClient = null;
    await client.end();
  }
}

function read(accountId: string, role: PilotRole, organizationId = ORG) {
  return readAdultEarnedItems({ organizationId, accountId, role });
}

/** One run a coach delivered, on a calendar day, in a state ('legacy' is a row with no state). */
async function run(
  client: Client,
  runId: string,
  coach: string,
  day: string,
  state: 'completed' | 'abandoned' | 'in_progress' | 'legacy',
  organizationId = ORG,
) {
  if (state === 'legacy') {
    await client.query(
      `insert into pilot.session_scripts (organization_id, script_id, lineage_id, version, name, created_by_account_id)
       values ($1, 'scr-ae', 'scr-ae', 1, 'Round work', $2) on conflict do nothing`,
      [organizationId, coach],
    );
    await client.query(
      `insert into pilot.session_script_runs (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on)
       values ($1, $2, 'scr-ae', 1, $3, $4::date)`,
      [organizationId, runId, coach, day],
    );
    return;
  }
  await client.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
        run_state, started_at, ended_at, paused_seconds)
     values ($1, $2, null, null, $3, $4::date, $5, $4::date + time '17:00',
             case when $5 = 'in_progress' then null else $4::date + time '18:00' end, 0)`,
    [organizationId, runId, coach, day, state],
  );
}

const day = (n: number) => `2026-01-${String(n).padStart(2, '0')}`;

async function drill(
  client: Client,
  drillId: string,
  name: string,
  { organizationId = ORG, lineageId = drillId, version = 1, active = true, supersedes = null as string | null } = {},
) {
  await client.query(
    // A version no longer active is a superseded one (one head per lineage).
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, version, active, superseded_at, supersedes_drill_id, name, category,
        target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like, field_provenance)
     values ($1, $2, $3, $4, $5, case when $5 then null else now() end, $6, $7, 'technical', 't', 'p', 's', 'e', 'g', 'b',
             'COACHING-CRAFT DRAFT — no directly relevant research retrieved; REQUIRES FLOOR VALIDATION')`,
    [organizationId, drillId, lineageId, version, active, supersedes, name],
  );
}

async function floorTest(
  client: Client,
  validationId: string,
  drillId: string,
  by: string,
  role: string,
  at: string,
  organizationId = ORG,
) {
  await client.query(
    `insert into pilot.drill_floor_validations
       (organization_id, validation_id, drill_id, validated_by_account_id, validated_by_role, validated_at)
     values ($1, $2, $3, $4, $5, $6)`,
    [organizationId, validationId, drillId, by, role, at],
  );
}

async function developmentGoal(
  client: Client,
  goalId: string,
  coach: string,
  title: string,
  status: string,
  organizationId = ORG,
) {
  await client.query(
    `insert into pilot.coach_development_goals (organization_id, goal_id, coach_account_id, title, development_focus, status)
     values ($1, $2, $3, $4, 'Their own words.', $5)`,
    [organizationId, goalId, coach, title, status],
  );
}

async function clearanceType(client: Client, typeId: string, name: string, kind: string, active = true) {
  await client.query(
    `insert into pilot.clearance_types (organization_id, clearance_type_id, name, issuing_authority, authority_kind, active)
     values ($1, $2, $3, 'An Authority', $4, $5)`,
    [ORG, typeId, name, kind, active],
  );
}

async function clearance(
  client: Client,
  person: string,
  typeId: string,
  status: string,
  { issuedOn = '2026-01-10', expiresOn = null as string | null } = {},
) {
  const checked = status === 'current';
  await client.query(
    `insert into pilot.person_clearances
       (organization_id, clearance_id, person_account_id, clearance_type_id, status, issued_on, expires_on,
        document_ref, verified_by_account_id, verified_at, verification_note)
     values ($1, $2, $3, $4, $5, $6, $7, 'blob/secret-document-path', $8, $9, 'checked against the original')`,
    [ORG, `clr-${person}-${typeId}`, person, typeId, status, issuedOn, expiresOn,
      checked ? ADMIN : null, checked ? new Date().toISOString() : null],
  );
}

async function familyGoal(
  client: Client,
  athleteId: string,
  title: string,
  writer: string,
  role: string,
  { completed = true, retired = false } = {},
) {
  await client.query(
    `insert into pilot.family_goals
       (organization_id, athlete_id, title, support_action, created_by_account_id, created_by_role, state, completed_at, retired_at)
     values ($1, $2, $3, 'Clear space at home.', $4, $5, $6, $7, $8)`,
    [ORG, athleteId, title, writer, role, completed ? 'completed' : 'active',
      completed ? new Date().toISOString() : null, retired ? new Date().toISOString() : null],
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
    }, 120_000);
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
  await buildTemplate();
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

describe('sessions coached', () => {
  test('a seal per rung the coach\'s completed runs crossed, dated by the crossing run; nothing else counts', async () => {
    await withDatabase(async (client) => {
      // Before the first completed run: abandoned, state-less and live runs, none of which counts.
      await run(client, 'run-ab-1', COACH, '2025-12-01', 'abandoned');
      await run(client, 'run-ab-2', COACH, '2025-12-02', 'abandoned');
      await run(client, 'run-legacy', COACH, '2025-12-03', 'legacy');
      for (let n = 1; n <= 13; n += 1) {
        await run(client, `run-c-${n}`, COACH, day(n), 'completed');
      }
      await run(client, 'run-live', COACH, day(20), 'in_progress');
      // Another coach's runs, and this coach's runs at another gym.
      for (let n = 1; n <= 6; n += 1) {
        await run(client, `run-other-${n}`, OTHER_COACH, '2025-11-0' + n, 'completed');
        await run(client, `run-elsewhere-${n}`, COACH, '2025-11-0' + n, 'completed', OTHER_ORG);
      }

      expect((await read(COACH, 'coach')).sessions_coached).toEqual([
        { sessions: 13, earned_on: day(13) },
        { sessions: 5, earned_on: day(5) },
      ]);
      expect((await read(OTHER_COACH, 'coach')).sessions_coached).toEqual([{ sessions: 5, earned_on: '2025-11-05' }]);
    });
  });

  test('a coach with four completed runs has no seal yet: the first step is the athletes\' alone', async () => {
    await withDatabase(async (client) => {
      for (let n = 1; n <= 4; n += 1) await run(client, `run-c-${n}`, COACH, day(n), 'completed');
      expect((await read(COACH, 'coach')).sessions_coached).toEqual([]);
    });
  });

  test.each(['in_progress', 'abandoned', 'legacy'] as const)(
    'a %s run never makes up the fifth: four completed runs and one more that is not completed earn nothing',
    async (state) => {
      await withDatabase(async (client) => {
        for (let n = 1; n <= 4; n += 1) await run(client, `run-c-${n}`, COACH, day(n), 'completed');
        await run(client, 'run-not-completed', COACH, day(5), state);
        expect((await read(COACH, 'coach')).sessions_coached).toEqual([]);
      });
    },
  );

  test('a seal is dated by the gym\'s night: an evening class the server filed under the next UTC day, and a date the coach gave kept as given', async () => {
    await withDatabase(async (client) => {
      // Production and staging report TimeZone = UTC (athleteCheckIns.ts).
      await client.query(`set time zone 'UTC'`);
      for (let n = 1; n <= 4; n += 1) await run(client, `run-c-${n}`, COACH, day(n), 'completed');
      // The fifth: 7:15pm Eastern on Mon 5 Jan, which is already 6 Jan in UTC, so the writer's
      // default (the server's current_date) stored 6 Jan.
      await client.query(
        `insert into pilot.session_script_runs
           (organization_id, run_id, delivered_by_account_id, delivered_on, run_state, started_at, ended_at, paused_seconds)
         values ($1, 'run-evening', $2, '2026-01-06', 'completed', '2026-01-06T00:15:00Z', '2026-01-06T01:30:00Z', 0)`,
        [ORG, COACH],
      );
      for (let n = 6; n <= 12; n += 1) await run(client, `run-c-${n}`, COACH, day(n + 4), 'completed');
      // The thirteenth: started on 31 Jan, but the coach said it was the night of 20 Jan.
      await client.query(
        `insert into pilot.session_script_runs
           (organization_id, run_id, delivered_by_account_id, delivered_on, run_state, started_at, ended_at, paused_seconds)
         values ($1, 'run-said', $2, '2026-01-20', 'completed', '2026-01-31T15:00:00Z', '2026-01-31T16:00:00Z', 0)`,
        [ORG, COACH],
      );

      expect((await read(COACH, 'coach')).sessions_coached).toEqual([
        { sessions: 13, earned_on: '2026-01-20' },
        { sessions: 5, earned_on: '2026-01-05' },
      ]);
    });
  });
});

describe('drills floor-tested', () => {
  test('each drill the coach marked, once, dated by their first mark; another person\'s marks are not theirs', async () => {
    await withDatabase(async (client) => {
      await drill(client, 'drl-slip', 'Slip line');
      await drill(client, 'drl-pads', 'Pad rounds');
      await floorTest(client, 'v-1', 'drl-slip', COACH, 'coach', '2026-01-05T15:00:00.000Z');
      await floorTest(client, 'v-2', 'drl-slip', COACH, 'coach', '2026-02-01T15:00:00.000Z');
      await floorTest(client, 'v-3', 'drl-pads', OTHER_COACH, 'coach', '2026-01-07T15:00:00.000Z');
      // The same coach's mark at the other gym is that gym's, not this card's.
      await drill(client, 'drl-elsewhere', 'Rope work', { organizationId: OTHER_ORG });
      await floorTest(client, 'v-4', 'drl-elsewhere', COACH, 'coach', '2026-01-08T15:00:00.000Z', OTHER_ORG);

      expect((await read(COACH, 'coach')).drills_floor_tested).toEqual([
        { drill_id: 'drl-slip', name: 'Slip line', version: 1, tested_at: '2026-01-05T15:00:00.000Z' },
      ]);
    });
  });

  test('two versions of one drill are two floor tests, told apart by the version', async () => {
    await withDatabase(async (client) => {
      await drill(client, 'drl-slip', 'Slip line', { active: false });
      await drill(client, 'drl-slip-2', 'Slip line', { lineageId: 'drl-slip', version: 2, supersedes: 'drl-slip' });
      await floorTest(client, 'v-1', 'drl-slip', COACH, 'coach', '2026-01-05T15:00:00.000Z');
      await floorTest(client, 'v-2', 'drl-slip-2', COACH, 'coach', '2026-03-01T15:00:00.000Z');

      expect((await read(COACH, 'coach')).drills_floor_tested).toEqual([
        { drill_id: 'drl-slip-2', name: 'Slip line', version: 2, tested_at: '2026-03-01T15:00:00.000Z' },
        { drill_id: 'drl-slip', name: 'Slip line', version: 1, tested_at: '2026-01-05T15:00:00.000Z' },
      ]);
    });
  });
});

describe('development goals completed', () => {
  test('only the coach\'s own goals in this gym marked completed', async () => {
    await withDatabase(async (client) => {
      for (const [goalId, coach, title, status] of [
        ['cdg-1', COACH, 'Wrap hands for the whole class', 'completed'],
        ['cdg-2', COACH, 'Run a pad-work clinic', 'active'],
        ['cdg-3', COACH, 'Learn the new scoring', 'draft'],
        ['cdg-4', COACH, 'Referee a bout', 'cancelled'],
        ['cdg-5', OTHER_COACH, 'Not this coach\'s goal', 'completed'],
      ] as const) {
        await developmentGoal(client, goalId, coach, title, status);
      }
      // The same coach's completed goal at the other gym belongs to that gym's card.
      await developmentGoal(client, 'cdg-6', COACH, 'A goal at the other gym', 'completed', OTHER_ORG);
      expect((await read(COACH, 'coach')).development_goals_completed).toEqual([
        { goal_id: 'cdg-1', title: 'Wrap hands for the whole class' },
      ]);
    });
  });
});

describe('certifications', () => {
  test('current, unexpired, of an active type, never state-statutory, and never the document or the verifier', async () => {
    await withDatabase(async (client) => {
      await clearanceType(client, 'ct-safesport', 'SafeSport Core', 'governing_body');
      await clearanceType(client, 'ct-coach', 'USA Boxing Coach', 'governing_body');
      await clearanceType(client, 'ct-cpr', 'CPR and First Aid', 'internal_approval');
      await clearanceType(client, 'ct-first', 'First Steps', 'federal');
      await clearanceType(client, 'ct-bg', 'Background Check', 'state_statutory');
      await clearanceType(client, 'ct-retired', 'Retired Course', 'governing_body', false);
      await clearanceType(client, 'ct-revoked', 'Officiating Basics', 'governing_body');
      await clearanceType(client, 'ct-stored-expired', 'Hand Wrapping', 'internal_approval');
      await clearanceType(client, 'ct-today', 'Ringside Safety', 'governing_body');
      await clearance(client, STAFF, 'ct-safesport', 'current');
      await clearance(client, STAFF, 'ct-coach', 'current', { issuedOn: '2025-06-01', expiresOn: '2099-01-01' });
      // Its expiry has quietly passed: lapsed, as Certified & Cleared reads it.
      await clearance(client, STAFF, 'ct-cpr', 'current', { issuedOn: '2024-01-01', expiresOn: '2025-01-01' });
      await clearance(client, STAFF, 'ct-first', 'submitted');
      await clearance(client, STAFF, 'ct-bg', 'current');
      await clearance(client, STAFF, 'ct-retired', 'current');
      // Revoked, and stored as expired, each with an expiry still ahead: neither is held.
      await clearance(client, STAFF, 'ct-revoked', 'revoked', { expiresOn: '2099-01-01' });
      await clearance(client, STAFF, 'ct-stored-expired', 'expired', { expiresOn: '2099-01-01' });
      // It expires today (UTC): still held today, as Certified & Cleared reads it (deriveCredentialBand).
      const { rows: [{ today }] } = await client.query<{ today: string }>(
        `select to_char((now() at time zone 'UTC')::date, 'YYYY-MM-DD') as today`,
      );
      await clearance(client, STAFF, 'ct-today', 'current', { expiresOn: today });
      await clearance(client, VOLUNTEER, 'ct-coach', 'current');

      const card = await read(STAFF, 'staff');
      expect(card.certifications).toEqual([
        { clearance_type_id: 'ct-today', name: 'Ringside Safety', issuing_authority: 'An Authority', issued_on: '2026-01-10' },
        { clearance_type_id: 'ct-safesport', name: 'SafeSport Core', issuing_authority: 'An Authority', issued_on: '2026-01-10' },
        { clearance_type_id: 'ct-coach', name: 'USA Boxing Coach', issuing_authority: 'An Authority', issued_on: '2025-06-01' },
      ]);
      const text = JSON.stringify(card);
      expect(text).not.toContain('secret-document-path');
      expect(text).not.toContain('checked against the original');
      expect(text).not.toContain(ADMIN);
    });
  });

  test.each([
    [COACH, 'coach'], [ADMIN, 'organization_admin'], [ADMIN, 'admin'], [STAFF, 'staff'], [VOLUNTEER, 'volunteer'],
  ] as const)('a %s with the role %s carries their certifications', async (account, role) => {
    await withDatabase(async (client) => {
      await clearanceType(client, 'ct-safesport', 'SafeSport Core', 'governing_body');
      await clearance(client, account, 'ct-safesport', 'current');
      expect((await read(account, role)).certifications.map((each) => each.clearance_type_id)).toEqual(['ct-safesport']);
    });
  });
});

describe('family goals met', () => {
  test('the completed goals this guardian may read, for linked children under 18, each with the child\'s name', async () => {
    await withDatabase(async (client) => {
      await familyGoal(client, KID, 'Shadowbox at home', GUARDIAN, 'parent');
      await familyGoal(client, KID, 'Pack the bag the night before', COACH, 'coach');
      await familyGoal(client, SIBLING, 'Walk to the gym together', ADMIN, 'organization_admin');
      // None of these is this guardian's to see as met.
      await familyGoal(client, KID, 'Another family\'s goal', OTHER_GUARDIAN, 'parent');
      await familyGoal(client, KID, 'Still working on it', GUARDIAN, 'parent', { completed: false });
      await familyGoal(client, KID, 'Set aside', COACH, 'coach', { retired: true });
      await familyGoal(client, ADULT_KID, 'Their own now', COACH, 'coach');
      await familyGoal(client, DELETED_KID, 'A deleted record', COACH, 'coach');
      await familyGoal(client, OTHER_KID, 'Not their child', COACH, 'coach');

      const met = (await read(GUARDIAN, 'parent')).family_goals_met;
      expect(met.map(({ title, child_name }) => ({ title, child_name })).sort((a, b) => a.title.localeCompare(b.title))).toEqual([
        { title: 'Pack the bag the night before', child_name: 'Avery Doe' },
        { title: 'Shadowbox at home', child_name: 'Avery Doe' },
        { title: 'Walk to the gym together', child_name: 'Blake Doe' },
      ]);
      for (const goal of met) expect(goal.completed_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(JSON.stringify(met)).not.toContain(COACH);
    });
  });

  test('a child who leaves the guardian\'s page mid-read takes only their own goals off the card', async () => {
    await withDatabase(async (client) => {
      await familyGoal(client, KID, 'Shadowbox at home', GUARDIAN, 'parent');
      // The child list still names a child whose link is gone by the time their goals are read
      // (deleted, or 18 at the gym's midnight, in between): the reader refuses that child.
      const realIds = guardianAccessModule.guardianAthleteIds;
      const spy = jest
        .spyOn(guardianAccessModule, 'guardianAthleteIds')
        .mockImplementationOnce(async (organizationId, accountId) => [...(await realIds(organizationId, accountId)), OTHER_KID]);
      try {
        const met = (await read(GUARDIAN, 'parent')).family_goals_met;
        expect(met.map((goal) => goal.title)).toEqual(['Shadowbox at home']);
      } finally {
        spy.mockRestore();
      }
    });
  });

  test('newest met first', async () => {
    await withDatabase(async (client) => {
      await familyGoal(client, KID, 'Met first', GUARDIAN, 'parent');
      await client.query('select pg_sleep(0.02)');
      await familyGoal(client, SIBLING, 'Met second', GUARDIAN, 'parent');
      expect((await read(GUARDIAN, 'parent')).family_goals_met.map((goal) => goal.title)).toEqual(['Met second', 'Met first']);
    });
  });
});

describe('which parts each card carries', () => {
  test.each([
    [COACH, 'coach', ['sessions_coached', 'drills_floor_tested', 'development_goals_completed', 'certifications']],
    [ADMIN, 'organization_admin', ['certifications']],
    [STAFF, 'staff', ['certifications']],
    [VOLUNTEER, 'volunteer', ['certifications']],
    [GUARDIAN, 'parent', ['family_goals_met']],
    [BOARD, 'board', []],
  ] as const)('%s (%s): only its own parts, with every other list empty', async (account, role, parts) => {
    await withDatabase(async (client) => {
      // Records of every kind, all under this one account.
      await clearanceType(client, 'ct-safesport', 'SafeSport Core', 'governing_body');
      await clearance(client, account, 'ct-safesport', 'current');
      for (let n = 1; n <= 5; n += 1) await run(client, `run-${n}`, account, day(n), 'completed');
      await drill(client, 'drl-slip', 'Slip line');
      await floorTest(client, 'v-1', 'drl-slip', account, 'organization_admin', '2026-01-05T15:00:00.000Z');
      await developmentGoal(client, 'cdg-1', account, 'Their completed goal', 'completed');
      // A family goal the guardian of KID may read (a staff goal).
      await familyGoal(client, KID, 'Pack the bag the night before', COACH, 'coach');

      const card = await read(account, role);
      expect(card.parts).toEqual(parts);
      // Every part the role carries is filled from those records, and no other part is.
      const filled = (['sessions_coached', 'drills_floor_tested', 'development_goals_completed', 'certifications', 'family_goals_met'] as const)
        .filter((part) => card[part].length > 0);
      expect(filled).toEqual(parts);
    });
  });

  test('a role with no card gets no parts and reads nothing', async () => {
    await withDatabase(async (client) => {
      await clearanceType(client, 'ct-safesport', 'SafeSport Core', 'governing_body');
      await clearance(client, STAFF, 'ct-safesport', 'current');
      expect(await read(STAFF, 'athlete')).toEqual({
        parts: [],
        sessions_coached: [],
        drills_floor_tested: [],
        development_goals_completed: [],
        certifications: [],
        family_goals_met: [],
      });
    });
  });
});
