/**
 * TRAIN-3 PR b, against real PostgreSQL (22C-F8): staff move a training gap
 * on (defer, complete, reopen) through the real moveProgressionGap, each real
 * move writes one audit row with from/to status, completed is final, and
 * another organization's or athlete's gap is not found.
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
  assignDrill,
  cancelDrillAssignment,
  moveProgressionGap,
} from './progression';
import { getOpenGapTypes } from './progressionSuggestions';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-progression-gapmove-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_progression_gapmove';

const ORG_ID = 'org-gapmove';
const COACH_ID = 'acct-gapmove-coach';
const ATHLETE_ID = 'ATH-GAPMOVE-1';

/* The gym's one drill; assignDrill requires an active operational drill. */
const DRILL_ID = 'drill-gapmove-guard';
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
  const gapId = `gap-gapmove-${key}`;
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



async function gapStatus(gapId: string): Promise<string> {
  const { rows } = await seededClient.query<{ status: string }>(
    `select status from pilot.progression_gaps where organization_id = $1 and gap_id = $2`,
    [ORG_ID, gapId],
  );
  return rows[0].status;
}

async function bareGap(key: string): Promise<string> {
  const gapId = `gap-gapmove-bare-${key}`;
  await seededClient.query(
    `insert into pilot.progression_gaps
       (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
     values ($1, $2, $3, $4, 'technique', 'Drops the right hand', 'coach_observation')`,
    [gapId, ORG_ID, ATHLETE_ID, COACH_ID],
  );
  return gapId;
}

async function auditRows(gapId: string) {
  const { rows } = await seededClient.query<{ actor_account_id: string; actor_role: string; details: Record<string, unknown> }>(
    `select actor_account_id, actor_role, details from pilot.audit_events
     where entity_type = 'progression_gap' and entity_id = $1 order by audit_id`,
    [gapId],
  );
  return rows;
}

const move = (gapId: string, action: 'defer' | 'complete' | 'reopen', athleteId = ATHLETE_ID, organizationId = ORG_ID) =>
  moveProgressionGap({ organizationId, gapId, athleteId, action, actorAccountId: COACH_ID, actorRole: 'coach' });

describe('staff move a training gap on (22C-F8)', () => {
  test('defer then reopen: each writes the new status and one audit row; the deferral stays on record', async () => {
    const gapId = await bareGap('cycle');
    expect((await move(gapId, 'defer'))?.status).toBe('deferred');
    expect(await gapStatus(gapId)).toBe('deferred');
    expect((await move(gapId, 'reopen'))?.status).toBe('identified');

    const rows = await auditRows(gapId);
    expect(rows).toHaveLength(2);
    expect(rows[0].actor_account_id).toBe(COACH_ID);
    expect(rows[0].actor_role).toBe('coach');
    expect(rows[0].details).toMatchObject({ action: 'defer', from_status: 'identified', to_status: 'deferred' });
    expect(rows[1].details).toMatchObject({ action: 'reopen', from_status: 'deferred', to_status: 'identified' });
  });

  test('complete moves an assigned gap to completed, and completed is final', async () => {
    const assignmentGap = await seedOpenAssignment('complete', 4); // assignDrill marks its gap assigned
    const gapId = `gap-gapmove-complete`;
    expect(await gapStatus(gapId)).toBe('assigned');
    void assignmentGap;

    expect((await move(gapId, 'complete'))?.status).toBe('completed');
    await expect(move(gapId, 'reopen')).rejects.toMatchObject({ code: 'GAP_MOVE_REFUSED' });
    await expect(move(gapId, 'defer')).rejects.toMatchObject({ code: 'GAP_MOVE_REFUSED' });
    expect(await gapStatus(gapId)).toBe('completed');
    expect(await auditRows(gapId)).toHaveLength(1);
  });

  test('a repeat press (defer on deferred, complete on completed) changes nothing and writes no second row', async () => {
    const a = await bareGap('repeat-defer');
    await move(a, 'defer');
    expect((await move(a, 'defer'))?.status).toBe('deferred');
    expect(await auditRows(a)).toHaveLength(1);

    const b = await bareGap('repeat-complete');
    await move(b, 'complete');
    expect((await move(b, 'complete'))?.status).toBe('completed');
    expect(await auditRows(b)).toHaveLength(1);
  });

  test('reopen only works on a deferred gap', async () => {
    const gapId = await bareGap('reopen-open');
    await expect(move(gapId, 'reopen')).rejects.toMatchObject({ code: 'GAP_MOVE_REFUSED' });
    expect(await auditRows(gapId)).toHaveLength(0);
  });

  test('reopen returns to assigned while the gap still has open drill work, otherwise identified', async () => {
    await seedOpenAssignment('reopen-work', 4);
    const withWork = 'gap-gapmove-reopen-work';
    await move(withWork, 'defer');
    expect((await move(withWork, 'reopen'))?.status).toBe('assigned');

    const assignmentId = await seedOpenAssignment('reopen-cancelled', 4);
    const cancelledGap = 'gap-gapmove-reopen-cancelled';
    await cancelDrillAssignment({ organizationId: ORG_ID, assignmentId, athleteId: ATHLETE_ID });
    await move(cancelledGap, 'defer');
    expect((await move(cancelledGap, 'reopen'))?.status).toBe('identified');
  });

  test('assigning a drill to a closed gap leaves the gap closed and writes no unaudited status change', async () => {
    for (const action of ['complete', 'defer'] as const) {
      const gapId = await bareGap(`assign-after-${action}`);
      await move(gapId, action);
      const closed = await gapStatus(gapId);
      await assignDrill({
        organizationId: ORG_ID,
        gapId,
        athleteId: ATHLETE_ID,
        assignedByAccountId: COACH_ID,
        drillId: DRILL_ID,
      });
      expect(await gapStatus(gapId)).toBe(closed);
      expect(await auditRows(gapId)).toHaveLength(1);
    }
  });

  test('CONTROL: assigning a drill to an identified gap still marks it assigned', async () => {
    const gapId = await bareGap('assign-open');
    await assignDrill({
      organizationId: ORG_ID,
      gapId,
      athleteId: ATHLETE_ID,
      assignedByAccountId: COACH_ID,
      drillId: DRILL_ID,
    });
    expect(await gapStatus(gapId)).toBe('assigned');
  });

  test('a deferred gap keeps its suggestion quiet; a completed one does not (suggestions read)', async () => {
    const deferred = await bareGap('suggest-deferred');
    const completed = await bareGap('suggest-completed');
    await seededClient.query(`update pilot.progression_gaps set gap_type = 'endurance' where gap_id = $1`, [deferred]);
    await seededClient.query(`update pilot.progression_gaps set gap_type = 'mental' where gap_id = $1`, [completed]);
    await move(deferred, 'defer');
    await move(completed, 'complete');

    const types = (await getOpenGapTypes(ORG_ID, [ATHLETE_ID])).get(ATHLETE_ID) ?? new Set<string>();
    expect(types.has('endurance')).toBe(true);
    expect(types.has('mental')).toBe(false);
  });

  test("another organization's gap, or one under another athlete, is not found and writes nothing", async () => {
    const gapId = await bareGap('scope');
    expect(await move(gapId, 'defer', ATHLETE_ID, 'org-elsewhere')).toBeNull();
    expect(await move(gapId, 'defer', 'ATH-OTHER')).toBeNull();
    expect(await gapStatus(gapId)).toBe('identified');
    expect(await auditRows(gapId)).toHaveLength(0);
  });
});
