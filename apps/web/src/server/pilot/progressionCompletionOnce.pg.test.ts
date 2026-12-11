/**
 * TRAIN-3 PR a, against real PostgreSQL: a completion saved twice under one
 * client key is stored and counted once (22C-F11), and every verify and
 * dispute writes one audit row that keeps the earlier verifier (TRAIN-AUDIT-1).
 *
 * Spins up the same disposable, local-only embedded Postgres the other
 * migration suites use. It NEVER connects to production or staging.
 */

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

// Routes every query into the one embedded database this suite seeds.
// Declared before the imports so jest's mock hoisting sees it.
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
  // A real BEGIN/COMMIT/ROLLBACK, so recordCompletion's lock-then-insert runs
  // its production transaction shape -- the refusal below has to roll back a
  // real transaction, not return from a stub.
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

import {
  assignDrill,
  recordCompletion,
  verifyCompletion,
} from './progression';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-progression-once-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_progression_once';

const ORG_ID = 'org-once';
const COACH_ID = 'acct-once-coach';
const ATHLETE_ID = 'ATH-ONCE-1';

/* The gym's one drill; assignDrill requires an active operational drill. */
const DRILL_ID = 'drill-once-guard';
const DRILL_NAME = 'Guard discipline';
const DRILL_FOCUS = 'Three rounds mirror work';
const DRILL_CATEGORY = 'defense';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let seededClient: Client;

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

/**
 * The whole schema, then the gym: one organization, one coach, one athlete,
 * one drill.
 *
 * THE WHOLE SCHEMA, not a hand-picked subset (see scripts/lib/full-schema.mjs).
 * The projection these writers return joins pilot.drills, which arrives with
 * the drills migration, on top of the progression migration -- and picking

 * existed anywhere.
 */
async function seededDatabase(): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${DATABASE_NAME}`);
  await admin.query(`create database ${DATABASE_NAME}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active')`,
    [ORG_ID],
  );
  await client.query(
    `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider)
     values ($1, $1 || '@ppbf.test', 'coach', $2, 'microsoft')`,
    [COACH_ID, ORG_ID],
  );
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
        active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Dispute Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG_ID, ATHLETE_ID, COACH_ID],
  );
  await client.query(
    `insert into pilot.drills (organization_id, drill_id, name, category, focus, difficulty, active, cues)
     values ($1, $2, $3, $4, $5, 'intermediate', true, '{"Fixture cue"}')`,
    [ORG_ID, DRILL_ID, DRILL_NAME, DRILL_CATEGORY, DRILL_FOCUS],
  );

  return client;
}

/**
 * One open assignment, written by the REAL writer.
 *
 * `key` names the case, so a fixture row is traceable to the test that made
 * it -- every test seeds its own, and none reads another's.
 */
async function seedOpenAssignment(key: string, frequencyPerWeek?: number, gapType = 'technique'): Promise<string> {
  const gapId = `gap-once-${key}`;
  await seededClient.query(
    `insert into pilot.progression_gaps
       (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
     values ($1, $2, $3, $4, $5, 'Drops the right hand', 'coach_observation')`,
    [gapId, ORG_ID, ATHLETE_ID, COACH_ID, gapType],
  );
  const assignment = await assignDrill({
    organizationId: ORG_ID,
    gapId,
    athleteId: ATHLETE_ID,
    assignedByAccountId: COACH_ID,
    drillId: DRILL_ID,
    repCount: 30,
    durationMinutes: 15,
    frequencyPerWeek,
    dueDate: '2026-10-01',
  });
  return assignment.assignment_id;
}

async function progress(assignmentId: string): Promise<{ completion_percentage: number; status: string }> {
  const { rows } = await seededClient.query<{ completion_percentage: number; status: string }>(
    `select completion_percentage, status from pilot.drill_assignments
     where organization_id = $1 and assignment_id = $2`,
    [ORG_ID, assignmentId],
  );
  return rows[0];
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
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = helper.applyFullSchema as typeof applyFullSchema;

  seededClient = await seededDatabase();
  activeClient = seededClient;
});

afterAll(async () => {
  activeClient = null;
  await seededClient?.end().catch(() => {});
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


const KEY_A = '11111111-1111-4111-8111-111111111111';

async function completionCount(assignmentId: string): Promise<number> {
  const { rows } = await seededClient.query<{ n: string }>(
    `select count(*)::text as n from pilot.assignment_completions where organization_id = $1 and assignment_id = $2`,
    [ORG_ID, assignmentId],
  );
  return Number(rows[0].n);
}

async function auditRows(completionId: string) {
  const { rows } = await seededClient.query<{ actor_account_id: string; details: Record<string, unknown> }>(
    `select actor_account_id, details from pilot.audit_events
     where entity_type = 'assignment_completion' and entity_id = $1 order by audit_id`,
    [completionId],
  );
  return rows;
}

describe('a completion retried after a lost reply counts once (22C-F11)', () => {
  test('the same key twice stores one row, returns the same completion, and counts once', async () => {
    const assignmentId = await seedOpenAssignment('once-same', 4);
    const send = () =>
      recordCompletion({ organizationId: ORG_ID, assignmentId, athleteId: ATHLETE_ID, repsCompleted: 10, notes: 'good', completionKey: KEY_A });
    const first = await send();
    const second = await send();

    expect(second.completion_id).toBe(first.completion_id);
    expect(await completionCount(assignmentId)).toBe(1);
    expect(await progress(assignmentId)).toEqual({ completion_percentage: 25, status: 'in_progress' });
  });

  test('two different keys are two completions', async () => {
    const assignmentId = await seedOpenAssignment('once-two', 4);
    await recordCompletion({ organizationId: ORG_ID, assignmentId, athleteId: ATHLETE_ID, completionKey: '66666666-6666-4666-8666-666666666666' });
    await recordCompletion({ organizationId: ORG_ID, assignmentId, athleteId: ATHLETE_ID, completionKey: '77777777-7777-4777-8777-777777777777' });
    expect(await completionCount(assignmentId)).toBe(2);
  });

  test('the same key with different reps is a conflict and stores nothing more', async () => {
    const assignmentId = await seedOpenAssignment('once-conflict', 4);
    const key = '33333333-3333-4333-8333-333333333333';
    await recordCompletion({ organizationId: ORG_ID, assignmentId, athleteId: ATHLETE_ID, repsCompleted: 10, completionKey: key });
    await expect(
      recordCompletion({ organizationId: ORG_ID, assignmentId, athleteId: ATHLETE_ID, repsCompleted: 11, completionKey: key }),
    ).rejects.toMatchObject({ code: 'COMPLETION_KEY_REUSED' });
    expect(await completionCount(assignmentId)).toBe(1);
  });

  test('the same key sent for a different assignment is a conflict, not a server error', async () => {
    const first = await seedOpenAssignment('once-x1', 4);
    const second = await seedOpenAssignment('once-x2', 4);
    const key = '99999999-9999-4999-8999-999999999999';
    await recordCompletion({ organizationId: ORG_ID, assignmentId: first, athleteId: ATHLETE_ID, completionKey: key });
    await expect(
      recordCompletion({ organizationId: ORG_ID, assignmentId: second, athleteId: ATHLETE_ID, completionKey: key }),
    ).rejects.toMatchObject({ code: 'COMPLETION_KEY_REUSED' });
    expect(await completionCount(second)).toBe(0);
  });

  test('a key already used in another organization is a conflict and stores nothing', async () => {
    const assignmentId = await seedOpenAssignment('once-org', 4);
    const key = '44444444-4444-4444-8444-444444444444';
    await recordCompletion({ organizationId: ORG_ID, assignmentId, athleteId: ATHLETE_ID, completionKey: key });
    await expect(
      recordCompletion({ organizationId: 'org-elsewhere', assignmentId, athleteId: ATHLETE_ID, completionKey: key }),
    ).rejects.toBeDefined();
    expect(await completionCount(assignmentId)).toBe(1);
  });

  test('a repeat is answered even after the work is cancelled; a new key on cancelled work is still refused', async () => {
    const assignmentId = await seedOpenAssignment('once-cancelled', 4);
    const key = '55555555-5555-4555-8555-555555555555';
    const first = await recordCompletion({ organizationId: ORG_ID, assignmentId, athleteId: ATHLETE_ID, completionKey: key });
    await seededClient.query(
      `update pilot.drill_assignments set status = 'cancelled' where organization_id = $1 and assignment_id = $2`,
      [ORG_ID, assignmentId],
    );
    const again = await recordCompletion({ organizationId: ORG_ID, assignmentId, athleteId: ATHLETE_ID, completionKey: key });
    expect(again.completion_id).toBe(first.completion_id);
    await expect(
      recordCompletion({ organizationId: ORG_ID, assignmentId, athleteId: ATHLETE_ID, completionKey: '88888888-8888-4888-8888-888888888888' }),
    ).rejects.toMatchObject({ code: 'ASSIGNMENT_CANCELLED' });
    expect(await completionCount(assignmentId)).toBe(1);
  });

  test('CONTROL: no key keeps today\'s behaviour, one row per call', async () => {
    const assignmentId = await seedOpenAssignment('once-nokey', 4);
    await recordCompletion({ organizationId: ORG_ID, assignmentId, athleteId: ATHLETE_ID });
    await recordCompletion({ organizationId: ORG_ID, assignmentId, athleteId: ATHLETE_ID });
    expect(await completionCount(assignmentId)).toBe(2);
  });
});

describe('every verify and dispute leaves an audit row (TRAIN-AUDIT-1)', () => {
  const SECOND_COACH = 'acct-once-coach-2';

  test('verify then dispute by a second coach writes two rows; the first verifier stays on record', async () => {
    await seededClient.query(
      `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider)
       values ($1, $1 || '@ppbf.test', 'coach', $2, 'microsoft') on conflict do nothing`,
      [SECOND_COACH, ORG_ID],
    );
    const assignmentId = await seedOpenAssignment('audit-two', 4);
    const completion = await recordCompletion({ organizationId: ORG_ID, assignmentId, athleteId: ATHLETE_ID });

    await verifyCompletion(completion.completion_id, COACH_ID, true, ORG_ID);
    await verifyCompletion(completion.completion_id, SECOND_COACH, false, ORG_ID);

    const rows = await auditRows(completion.completion_id);
    expect(rows).toHaveLength(2);
    expect(rows[0].actor_account_id).toBe(COACH_ID);
    expect(rows[0].details).toMatchObject({ action: 'verify', from_status: 'pending', to_status: 'verified', previous_verifier_account_id: null });
    expect(rows[1].actor_account_id).toBe(SECOND_COACH);
    expect(rows[1].details).toMatchObject({
      action: 'dispute',
      from_status: 'verified',
      to_status: 'disputed',
      previous_verifier_account_id: COACH_ID,
    });
  });

  test('a completion that is not in the organization writes no audit row and returns null', async () => {
    expect(await verifyCompletion('completion_missing', COACH_ID, true, ORG_ID)).toBeNull();
    expect(await auditRows('completion_missing')).toHaveLength(0);
  });
});
