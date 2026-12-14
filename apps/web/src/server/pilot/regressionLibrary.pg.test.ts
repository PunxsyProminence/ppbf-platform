// The Regression Library read (CAP-D-011, lane REGLAD-1) against a real, fully
// migrated PostgreSQL. What only a real database can prove:
//
// 1. ANOTHER GYM'S DRILL NEVER APPEARS. Drill ids and lineage ids are
//    per-organization keys, so another gym may hold the very same strings, with
//    the same skill; the drill read, the same-skill list and the label read all
//    filter by organization.
// 2. ONLY CURRENT VERSIONS in the same-skill list: a superseded version (still
//    active under R2 for the gyms that adopted it) and a withdrawn (inactive)
//    one are left out, as the drill page's list leaves them out.
// 3. The drill page's readers and the batch label read run as written against
//    the real tables.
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

import { readEasierOptions } from './regressionLibrary';
import { createSeedingGym, openFullSchemaDatabase } from '../../testing/referenceContentFixture';

jest.setTimeout(300_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATABASE = 'regression_library';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-regression-library-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const ORG_A = 'org-regression-a';
const ORG_B = 'org-regression-b';
const SKILL = 'SK-HOOK-01';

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
  name: string;
  difficulty: string;
  lineageId?: string;
  version?: number;
  active?: boolean;
  supersededAt?: string | null;
  supersedes?: string | null;
  skillId?: string | null;
}): Promise<void> {
  await client.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, version, supersedes_drill_id, superseded_at, name, discipline,
        category, difficulty, skill_id, target_behavior, purpose, standard_setup, execution, what_good_looks_like,
        what_bad_looks_like, active)
     values ($1,$2,$3,$4,$5,$6,$7,'boxing','offense',$8,$9,'T.','P.','S.','E.','G.','B.',$10)`,
    [
      opts.organizationId,
      opts.drillId,
      opts.lineageId ?? opts.drillId,
      opts.version ?? 1,
      opts.supersedes ?? null,
      opts.supersededAt ?? null,
      opts.name,
      opts.difficulty,
      opts.skillId === undefined ? SKILL : opts.skillId,
      opts.active ?? true,
    ],
  );
}

async function insertLevel(organizationId: string, drillId: string, level: 'A' | 'B' | 'C', demand: string): Promise<void> {
  await client.query(
    `insert into pilot.drill_scale_levels
       (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description)
     values ($1,$2,$3,$4,$5,$6)`,
    [organizationId, `${drillId}-${level}`, drillId, level, level === 'B', demand],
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

  // Gym A: the drill (intermediate), its own older version (beginner, same lineage),
  // a current beginner drill of the skill, a superseded and a withdrawn beginner
  // one, an advanced one, and a beginner drill of another skill.
  await insertDrill({ organizationId: ORG_A, drillId: 'hook-v1', lineageId: 'hook', name: 'Hook, first wording', difficulty: 'beginner', supersededAt: '2026-12-01T00:00:00Z' });
  await insertDrill({ organizationId: ORG_A, drillId: 'hook', lineageId: 'hook', version: 2, supersedes: 'hook-v1', name: 'Lead hook on pads', difficulty: 'intermediate' });
  await insertLevel(ORG_A, 'hook', 'A', 'Slow hook, hold the finish');
  await insertLevel(ORG_A, 'hook', 'B', 'Hook at pace');
  await insertLevel(ORG_A, 'hook', 'C', 'Hook under pressure');
  await insertDrill({ organizationId: ORG_A, drillId: 'wall', name: 'Hook against the wall', difficulty: 'beginner' });
  await insertDrill({ organizationId: ORG_A, drillId: 'wall-old', lineageId: 'wall-old', name: 'Superseded wall hook', difficulty: 'beginner', supersededAt: '2026-12-01T00:00:00Z' });
  await insertDrill({ organizationId: ORG_A, drillId: 'gone', name: 'Withdrawn hook drill', difficulty: 'beginner', active: false });
  await insertDrill({ organizationId: ORG_A, drillId: 'slip-hook', name: 'Hook off the slip', difficulty: 'advanced' });
  await insertDrill({ organizationId: ORG_A, drillId: 'jab', name: 'Jab line', difficulty: 'beginner', skillId: 'SK-NOT-THIS-ONE' });
  // A label row for gym A's wall drill that marks its band as an AI draft.
  await client.query(
    `insert into pilot.content_record_labels
       (organization_id, target_kind, target_lineage_id, target_version, field_labels, import_id,
        recorded_by_account_id, recorded_by_role)
     values ($1, 'drill', 'wall', 1, $2::jsonb, 'import-test', 'seed-admin@org-regression-a', 'organization_admin')`,
    [ORG_A, JSON.stringify({ difficulty: { draft: {} } })],
  );

  // Gym B holds the SAME drill ids, with its own words, and a beginner drill of the same skill.
  await insertDrill({ organizationId: ORG_B, drillId: 'hook', name: 'Other gym hook', difficulty: 'intermediate' });
  await insertLevel(ORG_B, 'hook', 'A', 'Other gym easier wording');
  await insertDrill({ organizationId: ORG_B, drillId: 'b-only', name: 'Other gym beginner hook', difficulty: 'beginner' });
  await client.query(
    `insert into pilot.content_record_labels
       (organization_id, target_kind, target_lineage_id, target_version, field_labels, import_id,
        recorded_by_account_id, recorded_by_role)
     values ($1, 'drill', 'wall', 1, $2::jsonb, 'import-test', 'seed-admin@org-regression-b', 'organization_admin')`,
    [ORG_B, JSON.stringify({ difficulty: { status: 'confirmed' } })],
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

test("a gym reads its drill's own levels and its current same-skill drills at an earlier band, nothing of another gym's", async () => {
  const options = await readEasierOptions(ORG_A, 'hook');

  expect(options?.as_designed?.demand_description).toBe('Hook at pace');
  expect(options?.easier?.demand_description).toBe('Slow hook, hold the finish');
  expect(options?.drill).toMatchObject({ name: 'Lead hook on pads', current_version: true, lifecycle: 'available' });
  expect(options?.earlier_bands).toEqual({
    status: 'listed',
    bands: [{ band: 'beginner', drills: [expect.objectContaining({ drill_id: 'wall', labelled: true, difficulty_draft: true, lifecycle: 'available' })] }],
  });
  // The full schema holds the links table (EASYLINK-1); none recorded reads as none, not as a failed read.
  expect(options?.easier_links).toEqual([]);
  const text = JSON.stringify(options);
  for (const absent of ['Hook, first wording', 'Superseded wall hook', 'Withdrawn hook drill', 'Hook off the slip', 'Jab line', 'Other gym']) {
    expect(text).not.toContain(absent);
  }
});

test("the other gym, holding the same drill id, reads only its own drill and drills", async () => {
  const options = await readEasierOptions(ORG_B, 'hook');

  expect(options?.easier?.demand_description).toBe('Other gym easier wording');
  expect(options?.as_designed).toBeNull();
  expect(options?.earlier_bands).toEqual({
    status: 'listed',
    bands: [{ band: 'beginner', drills: [expect.objectContaining({ drill_id: 'b-only', labelled: false, difficulty_draft: null })] }],
  });
  expect(JSON.stringify(options)).not.toContain('Lead hook on pads');
});

test("a drill id another gym holds, and one nobody holds, read as not found", async () => {
  expect(await readEasierOptions(ORG_B, 'wall')).toBeNull();
  expect(await readEasierOptions(ORG_A, 'nobody-has-this')).toBeNull();
});
