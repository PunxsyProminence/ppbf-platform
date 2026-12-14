// The Constraint Library read (CAP-F-007, lane CONSTR-1) against a real,
// fully migrated PostgreSQL. What only a real database can prove:
//
// 1. ANOTHER GYM'S DRILL NEVER APPEARS. Drill ids and lineage ids are
//    per-organization keys, so another gym may hold the very same strings; the
//    read joins on organization as well as drill id, and its label read filters
//    by organization too.
// 2. ONLY THE CURRENT VERSION of each drill: a superseded version (still active
//    under R2 for the gyms that adopted it) and a withdrawn (inactive) one are
//    left out, as listDrillLibrary and listCueLibrary leave them out.
// 3. The batch label read and the lifecycle read run as written against the real
//    tables (a mocked query cannot tell a typo in either from a correct one).
//
// Spins up the same disposable, local-only embedded Postgres the other pg
// suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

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
}));

import { listConstraintLibrary } from './constraintLibrary';
import { createSeedingGym, openFullSchemaDatabase } from '../../testing/referenceContentFixture';

jest.setTimeout(300_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATABASE = 'constraint_library';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-constraint-library-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const ORG_A = 'org-constraint-a';
const ORG_B = 'org-constraint-b';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;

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

async function insertDrill(opts: {
  organizationId: string;
  drillId: string;
  lineageId?: string;
  version?: number;
  name: string;
  active?: boolean;
  supersededAt?: string | null;
  supersedes?: string | null;
}): Promise<void> {
  await client.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, version, supersedes_drill_id, superseded_at, name, discipline,
        category, difficulty, target_behavior, purpose, standard_setup, execution, what_good_looks_like,
        what_bad_looks_like, active)
     values ($1,$2,$3,$4,$5,$6,$7,'boxing','defense','intermediate','T.','P.','S.','E.','G.','B.',$8)`,
    [
      opts.organizationId,
      opts.drillId,
      opts.lineageId ?? opts.drillId,
      opts.version ?? 1,
      opts.supersedes ?? null,
      opts.supersededAt ?? null,
      opts.name,
      opts.active ?? true,
    ],
  );
}

async function insertLevel(organizationId: string, drillId: string, level: 'A' | 'B' | 'C', constraint: string): Promise<void> {
  await client.query(
    `insert into pilot.drill_scale_levels
       (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description, constraint_applied)
     values ($1,$2,$3,$4,$5,'Demand.',$6)`,
    [organizationId, `${drillId}-${level}`, drillId, level, level === 'B', constraint],
  );
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => { stderrOutput += chunk.toString(); });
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
  serverProcess.stdout.resume();

  client = await openFullSchemaDatabase(Client, connectionStringFor, DATABASE);
  activeClient = client;
  for (const organizationId of [ORG_A, ORG_B]) {
    await createSeedingGym(client, organizationId);
    // pilot.drill_library.discipline references pilot.disciplines.
    await client.query(
      `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
       values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`,
      [organizationId],
    );
  }

  // Gym A: a drill revised to v2 (v1 superseded, still active under R2), a withdrawn drill, and a current one.
  await insertDrill({ organizationId: ORG_A, drillId: 'slip-v1', lineageId: 'slip', name: 'Slip line', supersededAt: '2026-12-01T00:00:00Z' });
  await insertLevel(ORG_A, 'slip-v1', 'A', 'Old wording only in v1');
  await insertLevel(ORG_A, 'slip-v1', 'B', 'Hands up');
  await insertDrill({ organizationId: ORG_A, drillId: 'slip-v2', lineageId: 'slip', version: 2, supersedes: 'slip-v1', name: 'Slip line v2' });
  await insertLevel(ORG_A, 'slip-v2', 'A', 'Hands up ');
  await insertLevel(ORG_A, 'slip-v2', 'B', '');
  await insertDrill({ organizationId: ORG_A, drillId: 'gone', name: 'Withdrawn drill', active: false });
  await insertLevel(ORG_A, 'gone', 'B', 'Withdrawn wording');
  await insertDrill({ organizationId: ORG_A, drillId: 'parry', name: 'Parry ladder' });
  await insertLevel(ORG_A, 'parry', 'C', 'hands UP');
  // A label row for gym A's v2 that marks the scale levels as an AI draft.
  await client.query(
    `insert into pilot.content_record_labels
       (organization_id, target_kind, target_lineage_id, target_version, field_labels, import_id,
        recorded_by_account_id, recorded_by_role)
     values ($1, 'drill', 'slip', 2, $2::jsonb, 'import-test', 'seed-admin@org-constraint-a', 'organization_admin')`,
    [ORG_A, JSON.stringify({ scale_levels: { draft: {} } })],
  );

  // Gym B holds the SAME drill id and lineage, with its own words.
  await insertDrill({ organizationId: ORG_B, drillId: 'parry', name: 'Parry ladder' });
  await insertLevel(ORG_B, 'parry', 'B', 'Other gym wording');
  // ...and a label row of its own under that shared lineage id, which gym A's read must not pick up.
  await client.query(
    `insert into pilot.content_record_labels
       (organization_id, target_kind, target_lineage_id, target_version, field_labels, import_id,
        recorded_by_account_id, recorded_by_role)
     values ($1, 'drill', 'parry', 1, $2::jsonb, 'import-test', 'seed-admin@org-constraint-b', 'organization_admin')`,
    [ORG_B, JSON.stringify({ scale_levels: { draft: {} } })],
  );
});

afterAll(async () => {
  activeClient = null;
  await client?.end().catch(() => {});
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

test("a gym reads its own current drills' constraints and nothing of another gym's", async () => {
  const library = await listConstraintLibrary(ORG_A);

  expect(library.entries.map((entry) => entry.text)).toEqual(['Hands up']);
  const [entry] = library.entries;
  expect(entry.also_written).toEqual(['hands UP']);
  expect(entry.uses.map((use) => [use.drill_id, use.scale_level])).toEqual([
    ['parry', 'C'],
    ['slip-v2', 'A'],
  ]);
  // v2's blank B level is counted; v1's and the withdrawn drill's levels are not read at all.
  expect(library.levels_without_constraint).toBe(1);
  const text = JSON.stringify(library);
  expect(text).not.toContain('Old wording only in v1');
  expect(text).not.toContain('Withdrawn wording');
  expect(text).not.toContain('Other gym wording');
});

test("each use carries the drill's adoption and draft state, read from the real tables", async () => {
  const library = await listConstraintLibrary(ORG_A);
  const uses = Object.fromEntries(library.entries[0].uses.map((use) => [use.drill_id, use]));

  expect(uses['slip-v2']).toMatchObject({ lifecycle: 'available', labelled: true, draft: true });
  // No label row for gym A's parry (gym B's row for the same lineage id is not gym A's): nothing records it.
  expect(uses.parry).toMatchObject({ lifecycle: 'available', labelled: false, draft: null });
});

test("the other gym, holding the same drill id, reads only its own words", async () => {
  const library = await listConstraintLibrary(ORG_B);

  expect(library.entries.map((entry) => entry.text)).toEqual(['Other gym wording']);
  expect(library.entries[0].uses).toEqual([
    expect.objectContaining({ drill_id: 'parry', scale_level: 'B', labelled: true, draft: true }),
  ]);
});
