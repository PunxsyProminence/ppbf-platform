// Real PostgreSQL contract test for pilot_slice_postgres_athlete_weight_cut_plans_migration.sql (lane NUTRI-2, N2-4, M5: pilot.athlete_weight_cut_plans).
//
// What needs a real database to prove: a plan's typing-slip bounds and paired terms (acute loss with its window, minimum weight with its source), NaN refused;
// the status and role sets; a change pointing at the row it replaces and staying with its own athlete, one correction per row, several plans per athlete;
// no exception_id column; newest by plan_seq; the cascade with the athlete; a re-run that converges and leaves stored rows untouched; nothing destructive in
// the file; and the runner's readiness refusing each object it did not produce. Spins up the disposable local embedded Postgres the other migration suites
// use. It never connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

jest.setTimeout(180_000);
// initdb alone has taken ~170 s on a loaded Windows laptop (2026-10-18); CI starts in seconds.
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-weight-cut-plans-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-weight-cut-plans-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_weight_cut_plans_migration.sql';


const ORG = 'org-plans';
const OTHER_ORG = 'org-plans-other';
const COACH = 'acct-plans-coach';
const OTHER_COACH = 'acct-plans-coach-other';
const ATHLETE = 'ATH-PLANS-1';
const OTHER_ATHLETE = 'ATH-PLANS-2';

const CHECK_VIOLATION = '23514';
const FK_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';

type Apply = (client: Client, sql: string) => Promise<void>;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let applyRunner: Apply;
let migrationSql: string;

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

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  // The whole schema in the `all` order, which includes this migration.
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  for (const [org, coach] of [[ORG, COACH], [OTHER_ORG, OTHER_COACH]]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [coach, org],
    );
    // The same athlete id in a second gym: the keys must still keep the gyms apart.
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
         emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Plans Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
      [org, ATHLETE, coach],
    );
  }
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Other Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG, OTHER_ATHLETE, COACH],
  );
  return client;
}



const T = 'athlete_weight_cut_plans';

interface PlanValues {
  id: string; org?: string; athlete?: string; start?: unknown; target?: unknown; descent?: unknown; acuteLoss?: unknown; acuteHours?: unknown;
  minWeight?: unknown; minSource?: unknown; status?: unknown; supersedes?: string | null; role?: string;
}
function addPlan(client: Client, v: PlanValues) {
  return client.query(
    `insert into pilot.${T} (organization_id, plan_id, athlete_id, weigh_in_at, start_on, start_weight_kg, target_weight_kg, descent_ceiling_pct_week,
       acute_loss_pct, acute_window_hours, minimum_weight_kg, minimum_weight_source, status, supersedes_plan_id, set_by_account_id, set_by_role, set_at)
     values ($1, $2, $3, '2027-01-16T15:00:00Z', '2026-12-19', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())`,
    [v.org ?? ORG, v.id, v.athlete ?? ATHLETE, v.start === undefined ? 70 : v.start, v.target === undefined ? 66 : v.target, v.descent === undefined ? 1.5 : v.descent,
      v.acuteLoss === undefined ? null : v.acuteLoss, v.acuteHours === undefined ? null : v.acuteHours, v.minWeight === undefined ? null : v.minWeight,
      v.minSource === undefined ? null : v.minSource, v.status === undefined ? 'draft' : v.status, v.supersedes ?? null, COACH, v.role ?? 'coach'],
  );
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string } | null> {
  return promise.then(
    () => null,
    (error: { code?: string; constraint?: string }) => ({ code: error.code, constraint: error.constraint }),
  );
}
const ck = (table: string, name: string) => `pilot_${table}_${name}`;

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
  applyRunner = (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
}, STARTUP_TIMEOUT_MS + 30_000);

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

describe('athlete weight-cut plans migration (NUTRI-2 N2-4, M5)', () => {
  test('applies on top of the full schema; re-applying through the runner is a no-op and keeps stored rows', async () => {
    const client = await freshDatabase('wp_rerun');
    try {
      await addPlan(client, { id: 'p1' });
      await addPlan(client, { id: 'p2', supersedes: 'p1', status: 'active', acuteLoss: 3, acuteHours: 24, minWeight: 64.5, minSource: 'coach, from the 2026 test' });
      const snapshot = async () => (await client.query(`select * from pilot.${T} order by plan_id`)).rows;
      const before = await snapshot();
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect(await snapshot()).toEqual(before);
      const counts = await client.query(
        `select count(*)::int as n from pg_constraint where conrelid = to_regclass('pilot.${T}') and contype in ('p', 'u', 'f', 'c', 'x', 't')`,
      );
      expect(counts.rows[0].n).toBe(11);
      // No exception_id (nor any youth column) until N2-9b: the columns are exactly the planned set.
      const columns = await client.query(
        `select column_name from information_schema.columns where table_schema = 'pilot' and table_name = '${T}' order by ordinal_position`,
      );
      expect(columns.rows.map((r: { column_name: string }) => r.column_name)).toEqual([
        'organization_id', 'plan_id', 'athlete_id', 'weigh_in_at', 'start_on', 'start_weight_kg', 'target_weight_kg', 'descent_ceiling_pct_week',
        'acute_loss_pct', 'acute_window_hours', 'minimum_weight_kg', 'minimum_weight_source', 'status', 'supersedes_plan_id', 'set_by_account_id',
        'set_by_role', 'set_at', 'plan_seq',
      ]);
    } finally {
      await client.end();
    }
  });

  test('the file is additive: it drops, truncates and deletes nothing, and alters no earlier table', () => {
    const code = migrationSql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\bdrop\s+(table|column|constraint|index)\b/i);
    expect(code).not.toMatch(/\b(truncate|delete\s+from)\b/i);
    expect(code).not.toMatch(/^\s*(begin|commit)\s*;/im);
    expect(code).not.toMatch(/alter\s+table\s+pilot\.(?!athlete_weight_cut_plans\b)/i);
  });

  test('bounds, paired terms, status and role; NaN is refused', async () => {
    const client = await freshDatabase('wp_bounds');
    try {
      await addPlan(client, { id: 'edge-low', start: 20, target: 20, descent: 0.01 });
      await addPlan(client, { id: 'edge-high', start: 250, target: 250, descent: 10, acuteLoss: 20, acuteHours: 168, minWeight: 250, minSource: 'x', status: 'cancelled' });
      await addPlan(client, { id: 'regain', start: 60, target: 65 });
      for (const [i, status] of ['draft', 'active', 'ended', 'cancelled'].entries()) await addPlan(client, { id: `status-${i}`, status });
      const bad: Array<[string, Partial<PlanValues>, string]> = [
        ['start under', { start: 19.9 }, 'weights_check'],
        ['start over', { start: 250.1 }, 'weights_check'],
        ['target under', { target: 19.9 }, 'weights_check'],
        ['target over', { target: 250.1 }, 'weights_check'],
        ['start NaN', { start: 'NaN' }, 'weights_check'],
        ['target NaN', { target: 'NaN' }, 'weights_check'],
        ['descent zero', { descent: 0 }, 'descent_check'],
        ['descent negative', { descent: -1 }, 'descent_check'],
        ['descent over', { descent: 10.01 }, 'descent_check'],
        ['descent NaN', { descent: 'NaN' }, 'descent_check'],
        ['acute loss without hours', { acuteLoss: 3 }, 'acute_check'],
        ['acute hours without loss', { acuteHours: 24 }, 'acute_check'],
        ['acute loss zero', { acuteLoss: 0, acuteHours: 24 }, 'acute_check'],
        ['acute loss over', { acuteLoss: 20.01, acuteHours: 24 }, 'acute_check'],
        ['acute loss NaN', { acuteLoss: 'NaN', acuteHours: 24 }, 'acute_check'],
        ['acute hours zero', { acuteLoss: 3, acuteHours: 0 }, 'acute_check'],
        ['acute hours over', { acuteLoss: 3, acuteHours: 169 }, 'acute_check'],
        ['minimum without a source', { minWeight: 60 }, 'minimum_check'],
        ['source without a minimum', { minSource: 'test' }, 'minimum_check'],
        ['minimum under', { minWeight: 19.9, minSource: 'x' }, 'minimum_check'],
        ['minimum NaN', { minWeight: 'NaN', minSource: 'x' }, 'minimum_check'],
        ['blank source', { minWeight: 60, minSource: '  ' }, 'minimum_check'],
        ['source too long', { minWeight: 60, minSource: 's'.repeat(121) }, 'minimum_check'],
        ['unknown status', { status: 'paused' }, 'status_check'],
        ['athlete as the setter', { role: 'athlete' }, 'role_check'],
      ];
      for (const [label, values, check] of bad) {
        expect({ label, ...(await refusal(addPlan(client, { id: `bad-${label}`, ...values }))) }).toEqual({ label, code: CHECK_VIOLATION, constraint: ck(T, check) });
      }
      for (const [label, values] of [['null start', { start: null }], ['null target', { target: null }], ['null descent', { descent: null }], ['null status', { status: null }]] as const) {
        expect({ label, code: (await refusal(addPlan(client, { id: `bad-${label}`, ...values })))?.code }).toEqual({ label, code: '23502' });
      }
    } finally {
      await client.end();
    }
  });

  test('a change points at the row it replaces, within its own athlete; one correction per row; several plans per athlete', async () => {
    const client = await freshDatabase('wp_chain');
    try {
      await addPlan(client, { id: 'plan-a' });
      await addPlan(client, { id: 'plan-b' });
      await addPlan(client, { id: 'plan-a', org: OTHER_ORG });
      await addPlan(client, { id: 'other-athlete-plan', athlete: OTHER_ATHLETE });
      await addPlan(client, { id: 'a2', supersedes: 'plan-a', status: 'active' });
      expect(await refusal(addPlan(client, { id: 'a2b', supersedes: 'plan-a', status: 'ended' }))).toEqual({ code: UNIQUE_VIOLATION, constraint: 'idx_athlete_weight_cut_plans_successor' });
      await addPlan(client, { id: 'a3', supersedes: 'a2', status: 'ended' });
      expect(await refusal(addPlan(client, { id: 'cross-athlete', supersedes: 'other-athlete-plan' }))).toEqual({ code: FK_VIOLATION, constraint: ck(T, 'supersedes_fk') });
      expect(await refusal(addPlan(client, { id: 'ghost', supersedes: 'no-such' }))).toEqual({ code: FK_VIOLATION, constraint: ck(T, 'supersedes_fk') });
      expect(await refusal(addPlan(client, { id: 'selfie', supersedes: 'selfie' }))).toEqual({ code: CHECK_VIOLATION, constraint: ck(T, 'not_self_check') });
      // Newest by plan_seq, even for rows written in one transaction; the identity cannot be set by hand.
      await client.query('begin');
      await addPlan(client, { id: 'x1', supersedes: 'plan-b' }); await addPlan(client, { id: 'x2', supersedes: 'x1', status: 'active' });
      await client.query('commit');
      expect((await client.query(`select plan_id from pilot.${T} where athlete_id = $1 and plan_id in ('plan-b', 'x1', 'x2') order by plan_seq desc limit 1`, [ATHLETE])).rows).toEqual([{ plan_id: 'x2' }]);
      expect((await refusal(client.query(
        `insert into pilot.${T} (organization_id, plan_id, athlete_id, weigh_in_at, start_on, start_weight_kg, target_weight_kg, descent_ceiling_pct_week, status,
           set_by_account_id, set_by_role, set_at, plan_seq)
         values ($1, 'forced', $2, now(), '2026-12-19', 70, 66, 1.5, 'draft', 'x', 'coach', now(), 1)`, [ORG, ATHLETE],
      )))?.code).toBe('428C9');
    } finally {
      await client.end();
    }
  });

  test('deleting an athlete removes their plans in one statement, and only theirs', async () => {
    const client = await freshDatabase('wp_cascade');
    try {
      await addPlan(client, { id: 'p1' }); await addPlan(client, { id: 'p2', supersedes: 'p1' }); await addPlan(client, { id: 'p3', supersedes: 'p2' }); await addPlan(client, { id: 'q1' });
      await addPlan(client, { id: 'o1', athlete: OTHER_ATHLETE });
      await addPlan(client, { id: 'p1', org: OTHER_ORG });
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      expect((await client.query(`select organization_id, plan_id from pilot.${T} order by 1, 2`)).rows)
        .toEqual([{ organization_id: ORG, plan_id: 'o1' }, { organization_id: OTHER_ORG, plan_id: 'p1' }]);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses an object it did not produce', async () => {
    const weakened: Array<[string, string]> = [
      ['a weights check with no upper bound', `alter table pilot.${T} drop constraint ${ck(T, 'weights_check')}, add constraint ${ck(T, 'weights_check')} check (start_weight_kg >= 20 and target_weight_kg >= 20)`],
      ['a descent check at a trillion', `alter table pilot.${T} drop constraint ${ck(T, 'descent_check')}, add constraint ${ck(T, 'descent_check')} check (descent_ceiling_pct_week > 0 and descent_ceiling_pct_week < 1000000000000)`],
      ['an acute check that does not pair its terms', `alter table pilot.${T} drop constraint ${ck(T, 'acute_check')}, add constraint ${ck(T, 'acute_check')} check (acute_loss_pct is null or acute_loss_pct > 0)`],
      ['a minimum check that does not pair its source', `alter table pilot.${T} drop constraint ${ck(T, 'minimum_check')}, add constraint ${ck(T, 'minimum_check')} check (minimum_weight_kg is null or minimum_weight_kg >= 20)`],
      ['a status check that admits another status', `alter table pilot.${T} drop constraint ${ck(T, 'status_check')}, add constraint ${ck(T, 'status_check')} check (status in ('draft', 'active', 'ended', 'cancelled', 'paused'))`],
      ['an athlete key that does not cascade', `alter table pilot.${T} drop constraint ${ck(T, 'athlete_fk')}, add constraint ${ck(T, 'athlete_fk')} foreign key (organization_id, athlete_id) references pilot.athletes (organization_id, athlete_id)`],
    ];
    for (const [label, statement] of weakened) {
      const client = await freshDatabase('wp_ready');
      try {
        await client.query(statement);
        const outcome = await applyRunner(client, migrationSql).then(() => 'accepted', (error: Error) => error.message);
        expect({ label, outcome: outcome.slice(0, 40) }).toEqual({ label, outcome: expect.stringMatching(/^ATHLETE_WEIGHT_CUT_PLANS_NOT_READY/) });
      } finally {
        await client.end();
      }
    }
    const plain = await freshDatabase('wp_ready_identity');
    try {
      await plain.query(`alter table pilot.${T} alter column plan_seq drop identity`);
      const outcome = await applyRunner(plain, migrationSql).then(() => 'accepted', (error: Error) => error.message);
      expect(outcome).toMatch(/\bt0_plan_seq_column_ready/);
    } finally {
      await plain.end();
    }
    const nonUnique = await freshDatabase('wp_ready_index');
    try {
      await nonUnique.query('drop index pilot.idx_athlete_weight_cut_plans_successor');
      await nonUnique.query(`create index idx_athlete_weight_cut_plans_successor on pilot.${T} (organization_id, supersedes_plan_id) where supersedes_plan_id is not null`);
      const outcome = await applyRunner(nonUnique, migrationSql).then(() => 'accepted', (error: Error) => error.message);
      expect(outcome).toMatch(/idx_athlete_weight_cut_plans_successor_ready/);
    } finally {
      await nonUnique.end();
    }
  });
});
