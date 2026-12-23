// Real PostgreSQL-backed test for the cue rule (OD-2026-10-06-026) under
// concurrent writers. The rule is "a drill in use with no coaching cue must be
// conditioning". Each edit below is legal on its own; only the pair breaks it,
// so the verdict has to be reached on the row as it stands at the write, which
// takes a row lock a mocked db cannot show.
//
// Same disposable, local-only embedded Postgres as drillsPersistence.pg.test.ts.
// It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

jest.mock('./http', () => ({
  ...jest.requireActual('./http'),
  requirePrincipal: jest.fn(async () => ({
    accountId: 'acct-drill-mod-coach-a',
    role: 'coach',
    organizationId: 'org-drill-mod-a',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  })),
}));
jest.mock('./audit', () => ({ writePilotAuditEvent: jest.fn(async () => undefined) }));

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-drill-cue-race-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_drill_cue_race';

const ORG_A = 'org-drill-mod-a';
const ORG_B = 'org-drill-mod-b';
const COACH_A = 'acct-drill-mod-coach-a';
const ATHLETE_A = 'ATH-DRILL-MOD-A';
const GAP_A = 'gap-drill-mod-a';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let drills: typeof import('./drills');
let progression: typeof import('./progression');
let route: typeof import('../../../app/api/pilot/drills/route');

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

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  const migrateClient = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await migrateClient.connect();
  await migrateClient.query(await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8'));
  // pilot.drill_assignments has to exist before the drills migration can put
  // drill_id on it; the `all` loop orders these two the same way.
  await migrateClient.query(
    await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_progression_migration.sql'), 'utf8'),
  );
  await migrateClient.query(
    await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_drills_migration.sql'), 'utf8'),
  );
  // drills.ts now reads and writes pilot.drills.reference_drill_id (promotion,
  // per OD-2026-09-16-001), so the fixture has to carry the rest of that
  // column's dependency chain in the same order the workflow's `all` list runs
  // it: drill-versioning supplies supersedes_drill_id, which the provenance
  // migration's root-scoped partial unique index predicates on;
  // drill-library-v3 supplies pilot.drill_library, which its foreign key
  // targets. Without these three, every statement in this file fails with
  // `column "reference_drill_id" does not exist` -- not a smaller production,
  // a schema nobody runs.
  await migrateClient.query(
    await fs.readFile(
      path.join(INFRA_DIR, 'pilot_slice_postgres_drill_versioning_migration.sql'), 'utf8',
    ),
  );
  await migrateClient.query(
    await fs.readFile(
      path.join(INFRA_DIR, 'pilot_slice_postgres_drill_library_v3_migration.sql'), 'utf8',
    ),
  );
  await migrateClient.query(
    await fs.readFile(
      path.join(INFRA_DIR, 'pilot_slice_postgres_drill_reference_provenance_migration.sql'), 'utf8',
    ),
  );

  for (const organizationId of [ORG_A, ORG_B]) {
    await migrateClient.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [organizationId],
    );
  }
  await migrateClient.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $2, 'microsoft') on conflict do nothing`,
    [COACH_A, ORG_A],
  );
  await migrateClient.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
        emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Drills Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG_A, ATHLETE_A, COACH_A],
  );
  await migrateClient.query(
    `insert into pilot.progression_gaps
       (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
     values ($1, $2, $3, $4, 'technique', 'Guard drops after the jab.', 'coach_observation')`,
    [GAP_A, ORG_A, ATHLETE_A, COACH_A],
  );
  await migrateClient.end();

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it), so
  // production and staging can never take this path.
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  drills = await import('./drills');
  progression = await import('./progression');
  route = await import('../../../app/api/pilot/drills/route');
});

afterAll(async () => {
  const { closePool } = await import('./db');
  await closePool();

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
});

async function patch(drillId: string, change: Record<string, unknown>): Promise<{ status: number; code?: string }> {
  const response = await route.PATCH(new NextRequest('http://localhost/api/pilot/drills', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ drill_id: drillId, ...change }),
  }));
  return { status: response.status, code: (await response.json()).code };
}

function newDrill(name: string, category: string, cues: string[]) {
  return drills.createDrill({ organizationId: ORG_A, name, category, focus: 'x', cues });
}

/** Holds one row lock from a second connection until `release` commits it. */
async function holdRow(sql: string, params: unknown[]) {
  const holder = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await holder.connect();
  // pg_stat_activity is cached for the length of a transaction, so the waiters
  // are counted from a second connection that is not in one.
  const observer = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await observer.connect();
  await holder.query('begin');
  let released = false;
  await holder.query(sql, params);
  return {
    /** Resolves once `count` other backends are waiting on a lock. */
    async waitForWaiters(count: number) {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const { rows } = await observer.query(
          `select count(*)::int as n from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if (rows[0].n >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`fewer than ${count} writers ever waited on the lock`);
    },
    /** Safe to call twice: each test also calls it from `finally`. */
    async release() {
      if (released) return;
      released = true;
      await holder.query('commit');
      await holder.end();
      await observer.end();
    },
  };
}

const lockDrill = (drillId: string) =>
  holdRow('select 1 from pilot.drills where organization_id = $1 and drill_id = $2 for update', [ORG_A, drillId]);

describe('two drill edits at once', () => {
  test.each([
    ['cue removal queued first', [{ cues: [] }, { category: 'technique' }]],
    ['category change queued first', [{ category: 'technique' }, { cues: [] }]],
  ] as const)('cannot leave a cue-less technique drill (%s)', async (label, [first, second]) => {
    const drill = await newDrill(`Race ${label}`, 'conditioning', ['Breathe out']);
    const holder = await lockDrill(drill.drill_id);

    let writers: ReturnType<typeof patch>[] = [];
    try {
      writers = [patch(drill.drill_id, first)];
      await holder.waitForWaiters(1);
      writers.push(patch(drill.drill_id, second));
      await holder.waitForWaiters(2);
    } finally {
      await holder.release();
    }
    const results = await Promise.all(writers);

    const after = await drills.getDrill(ORG_A, drill.drill_id);
    expect(after!.cues.length > 0 || after!.category === 'conditioning').toBe(true);
    expect(results.map((r) => r.status)).toEqual([200, 409]);
    expect(results[1].code).toBe('DRILL_CUE_REQUIRED');
  });
});

describe('a drill edit while the drill is being assigned', () => {
  test.each([
    ['taking the last cue off a technique drill', 'technique', ['Elbow in'], { cues: [] }],
    ['moving a cue-less conditioning drill to technique', 'conditioning', [], { category: 'technique' }],
  ] as const)('is refused: %s', async (label, category, cues, change) => {
    const drill = await newDrill(`Assign ${label}`, category, [...cues]);
    // The assignment is stopped at its gap update: judged, inserted, not committed.
    const holder = await holdRow('select 1 from pilot.progression_gaps where gap_id = $1 for update', [GAP_A]);
    const assigning = progression.assignDrill({
      organizationId: ORG_A,
      gapId: GAP_A,
      athleteId: ATHLETE_A,
      assignedByAccountId: COACH_A,
      drillId: drill.drill_id,
    });
    let edit: Awaited<ReturnType<typeof patch>>;
    try {
      await holder.waitForWaiters(1);
      edit = await patch(drill.drill_id, change);
    } finally {
      await holder.release();
    }

    expect(edit).toEqual({ status: 409, code: 'DRILL_CUE_REQUIRED' });
    await expect(assigning).resolves.toMatchObject({ drill_id: drill.drill_id });
  });
});
