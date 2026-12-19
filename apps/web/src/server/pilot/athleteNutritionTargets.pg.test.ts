// Real PostgreSQL contract test for pilot_slice_postgres_athlete_nutrition_targets_migration.sql (lane NUTRI-2, N2-1:
// pilot.athlete_nutrition_targets, pilot.athlete_meal_plans and pilot.athlete_sleep_targets).
//
// What needs a real database to prove: the kinds, methods and roles; the typing-slip bounds (and that a bound is not a
// policy: a coach's value inside them is stored as typed); a target or a sleep target cleared by a row of nulls; the row in
// force decided by the identity column, so two rows written in one transaction still have one order; the athlete key and the
// cascade; a re-run that converges and leaves stored rows untouched; nothing destructive in the file; and the runner's
// readiness refusing each object it did not produce. Spins up the disposable local embedded Postgres the other migration
// suites use. It never connects to production or staging.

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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-nutrition-targets-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-nutrition-targets-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_nutrition_targets_migration.sql';

const ORG = 'org-targets';
const OTHER_ORG = 'org-targets-other';
const COACH = 'acct-targets-coach';
const OTHER_COACH = 'acct-targets-coach-other';
const ATHLETE = 'ATH-TARGETS-1';
const OTHER_ATHLETE = 'ATH-TARGETS-2';

const CHECK_VIOLATION = '23514';
const FK_VIOLATION = '23503';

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
       values ($1, $2, 'Targets Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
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


const COACH_ROLE = 'coach';

interface TargetValues { id: string; org?: string; athlete?: string; kind?: string; min?: unknown; max?: unknown; method?: string; source?: unknown; reason?: unknown; role?: string }

function addTarget(client: Client, v: TargetValues) {
  return client.query(
    `insert into pilot.athlete_nutrition_targets (organization_id, target_id, athlete_id, kind, value_min, value_max, method, source_key,
       reason, set_by_account_id, set_by_role, set_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())`,
    [v.org ?? ORG, v.id, v.athlete ?? ATHLETE, v.kind ?? 'energy_kcal_day', v.min === undefined ? 2500 : v.min, v.max === undefined ? null : v.max,
      v.method ?? 'coach_entered', v.source === undefined ? 'S6' : v.source, v.reason === undefined ? null : v.reason, COACH, v.role ?? COACH_ROLE],
  );
}

function addPlan(client: Client, v: { id: string; org?: string; athlete?: string; text?: unknown; start?: string; end?: unknown; role?: string }) {
  return client.query(
    `insert into pilot.athlete_meal_plans (organization_id, plan_id, athlete_id, plan_text, starts_on, ends_on, set_by_account_id, set_by_role, set_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, now())`,
    [v.org ?? ORG, v.id, v.athlete ?? ATHLETE, v.text === undefined ? 'oats, eggs, rice' : v.text, v.start ?? '2026-12-20', v.end === undefined ? null : v.end, COACH, v.role ?? COACH_ROLE],
  );
}

function addSleep(client: Client, v: { id: string; org?: string; athlete?: string; min?: unknown; max?: unknown; source?: unknown; reason?: unknown; role?: string }) {
  return client.query(
    `insert into pilot.athlete_sleep_targets (organization_id, target_id, athlete_id, min_hours, max_hours, source_key, reason, set_by_account_id, set_by_role, set_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())`,
    [v.org ?? ORG, v.id, v.athlete ?? ATHLETE, v.min === undefined ? 8 : v.min, v.max === undefined ? 10 : v.max, v.source === undefined ? 'S3' : v.source,
      v.reason === undefined ? null : v.reason, COACH, v.role ?? COACH_ROLE],
  );
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string } | null> {
  return promise.then(
    () => null,
    (error: { code?: string; constraint?: string }) => ({ code: error.code, constraint: error.constraint }),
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

describe('athlete nutrition targets migration (NUTRI-2 N2-1)', () => {
  test('applies on top of the full schema; re-applying through the runner is a no-op and keeps stored rows', async () => {
    const client = await freshDatabase('nt_rerun');
    try {
      await addTarget(client, { id: 't1', min: 2400, max: 2600, reason: 'cutting phase' });
      await addPlan(client, { id: 'p1' });
      await addSleep(client, { id: 's1' });
      const snapshot = async () => ({
        targets: (await client.query('select * from pilot.athlete_nutrition_targets order by target_id')).rows,
        plans: (await client.query('select * from pilot.athlete_meal_plans order by plan_id')).rows,
        sleep: (await client.query('select * from pilot.athlete_sleep_targets order by target_id')).rows,
      });
      const before = await snapshot();
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect(await snapshot()).toEqual(before);
      const counts = await client.query(
        `select c.relname, count(*)::int as n from pg_constraint k join pg_class c on c.oid = k.conrelid
          where c.relnamespace = to_regnamespace('pilot') and c.relname in ('athlete_nutrition_targets', 'athlete_meal_plans', 'athlete_sleep_targets')
            and k.contype in ('p', 'u', 'f', 'c', 'x', 't') group by c.relname order by c.relname`,
      );
      expect(counts.rows).toEqual([
        { relname: 'athlete_meal_plans', n: 5 }, { relname: 'athlete_nutrition_targets', n: 8 }, { relname: 'athlete_sleep_targets', n: 6 },
      ]);
    } finally {
      await client.end();
    }
  });

  test('the file is additive: it drops, truncates and deletes nothing, and alters no NUTRI-1 table', () => {
    const code = migrationSql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\bdrop\s+(table|column|constraint|index)\b/i);
    expect(code).not.toMatch(/\b(truncate|delete\s+from)\b/i);
    expect(code).not.toMatch(/^\s*(begin|commit)\s*;/im);
    expect(code).not.toMatch(/alter\s+table\s+pilot\.(athlete_supplement_uses|athlete_intake_logs|athlete_session_logs|athlete_check_ins)/i);
  });

  test('targets: the five kinds and two methods, the typing-slip bounds, and a clear by nulls', async () => {
    const client = await freshDatabase('nt_targets');
    try {
      for (const [index, kind] of ['energy_kcal_day', 'protein_g_kg_day', 'carbohydrate_g_kg_day', 'fat_g_kg_day', 'fluid_ml_day'].entries()) {
        await addTarget(client, { id: `k${index}`, kind, min: 1, max: 40 });
      }
      await addTarget(client, { id: 'helper', method: 'equation_helper', min: 3100, max: null });
      // At the bounds: 20000 for energy and fluid, 50 for the g-per-kg kinds, and 0.
      await addTarget(client, { id: 'top-e', kind: 'energy_kcal_day', min: 0, max: 20000 });
      await addTarget(client, { id: 'top-f', kind: 'fluid_ml_day', min: 0, max: 20000 });
      await addTarget(client, { id: 'top-p', kind: 'protein_g_kg_day', min: 0, max: 50 });
      // A clear: both null.
      await addTarget(client, { id: 'clear', min: null, max: null });
      const bad: Array<[string, Partial<TargetValues>, string]> = [
        ['unknown kind', { kind: 'sodium_mg_day' }, 'kind_check'],
        ['unknown method', { method: 'ai_suggested' }, 'method_check'],
        ['blank source', { source: '   ' }, 'source_key_check'],
        ['source too long', { source: 's'.repeat(81) }, 'source_key_check'],
        ['reason too long', { reason: 'r'.repeat(501) }, 'reason_check'],
        ['athlete as a setting role', { role: 'athlete' }, 'role_check'],
        ['energy over the bound', { kind: 'energy_kcal_day', min: 20001, max: null }, 'values_check'],
        ['fluid over the bound', { kind: 'fluid_ml_day', min: 1, max: 20001 }, 'values_check'],
        ['protein over the bound', { kind: 'protein_g_kg_day', min: 51, max: null }, 'values_check'],
        ['negative', { min: -1, max: null }, 'values_check'],
        ['min above max', { min: 3000, max: 2000 }, 'values_check'],
      ];
      for (const [label, values, check] of bad) {
        expect({ label, ...(await refusal(addTarget(client, { id: `bad-${label}`, ...values }))) })
          .toEqual({ label, code: CHECK_VIOLATION, constraint: `pilot_athlete_nutrition_targets_${check}` });
      }
      // A required text left null is a not-null violation (23502), not stored.
      expect((await refusal(addTarget(client, { id: 'no-source', source: null })))?.code).toBe('23502');
    } finally {
      await client.end();
    }
  });

  test('the row in force is the newest by the identity column, even for two rows written in one transaction', async () => {
    const client = await freshDatabase('nt_seq');
    try {
      await client.query('begin');
      await addTarget(client, { id: 'first', min: 2000, max: 2200 });
      await addTarget(client, { id: 'second', min: 2300, max: 2500 });
      await client.query('commit');
      const inForce = await client.query(
        `select target_id from pilot.athlete_nutrition_targets
          where organization_id = $1 and athlete_id = $2 and kind = 'energy_kcal_day' order by target_seq desc limit 1`,
        [ORG, ATHLETE],
      );
      expect(inForce.rows).toEqual([{ target_id: 'second' }]);
      // set_at is identical inside one transaction (now()), which is why the order is not decided by it.
      const stamps = await client.query('select count(distinct set_at)::int as n from pilot.athlete_nutrition_targets');
      expect(stamps.rows[0].n).toBe(1);
      // The identity column cannot be set by hand.
      expect((await refusal(client.query(
        `insert into pilot.athlete_nutrition_targets (organization_id, target_id, athlete_id, kind, value_min, method, source_key, set_by_account_id, set_by_role, set_at, target_seq)
         values ($1, 'forced', $2, 'energy_kcal_day', 1, 'coach_entered', 'S6', 'x', 'coach', now(), 1)`, [ORG, ATHLETE],
      )))?.code).toBe('428C9');
    } finally {
      await client.end();
    }
  });

  test('meal plans: text is bounded and not blank (null withdraws the plan), the end is not before the start, and the role is a setting role', async () => {
    const client = await freshDatabase('nt_plans');
    try {
      await addPlan(client, { id: 'ok' });
      await addPlan(client, { id: 'one-day', start: '2026-12-20', end: '2026-12-20' });
      await addPlan(client, { id: 'long', text: 'x'.repeat(4000) });
      // A withdrawal: the newest row has no text (the plan was cleared); the older rows stay.
      await addPlan(client, { id: 'withdrawn', text: null });
      const bad: Array<[string, Parameters<typeof addPlan>[1], string]> = [
        ['blank', { id: 'b1', text: '   ' }, 'text_check'],
        ['empty', { id: 'b2', text: '' }, 'text_check'],
        ['too long', { id: 'b3', text: 'x'.repeat(4001) }, 'text_check'],
        ['end before start', { id: 'b4', start: '2026-12-20', end: '2026-12-19' }, 'dates_check'],
        ['athlete role', { id: 'b5', role: 'athlete' }, 'role_check'],
      ];
      for (const [label, values, check] of bad) {
        expect({ label, ...(await refusal(addPlan(client, values))) }).toEqual({ label, code: CHECK_VIOLATION, constraint: `pilot_athlete_meal_plans_${check}` });
      }
    } finally {
      await client.end();
    }
  });

  test('sleep targets: both hours or neither, min not above max, 0 to 24, source required', async () => {
    const client = await freshDatabase('nt_sleep');
    try {
      await addSleep(client, { id: 'ok', min: 8, max: 10 });
      await addSleep(client, { id: 'same', min: 9, max: 9 });
      await addSleep(client, { id: 'edge', min: 0, max: 24 });
      await addSleep(client, { id: 'clear', min: null, max: null });
      const bad: Array<[string, Parameters<typeof addSleep>[1], string]> = [
        ['only min', { id: 'b1', min: 8, max: null }, 'hours_check'],
        ['only max', { id: 'b2', min: null, max: 10 }, 'hours_check'],
        ['min above max', { id: 'b3', min: 10, max: 8 }, 'hours_check'],
        ['over 24', { id: 'b4', min: 8, max: 24.1 }, 'hours_check'],
        ['negative', { id: 'b5', min: -1, max: 8 }, 'hours_check'],
        ['blank source', { id: 'b6', source: '' }, 'source_key_check'],
        ['athlete role', { id: 'b7', role: 'athlete' }, 'role_check'],
      ];
      for (const [label, values, check] of bad) {
        const result = await refusal(addSleep(client, values));
        // 24.1 does not fit numeric(3,1) arithmetic problems; it fits (3,1): 24.1 is valid storage and refused by the check.
        expect({ label, ...result }).toEqual({ label, code: CHECK_VIOLATION, constraint: `pilot_athlete_sleep_targets_${check}` });
      }
    } finally {
      await client.end();
    }
  });

  test('the athlete key: no athlete that is not there or is another gym\'s, and a delete removes every row of the athlete only', async () => {
    const client = await freshDatabase('nt_cascade');
    try {
      expect(await refusal(addTarget(client, { id: 'x', athlete: 'ATH-NOT-THERE' }))).toEqual({ code: FK_VIOLATION, constraint: 'pilot_athlete_nutrition_targets_athlete_fk' });
      expect(await refusal(addPlan(client, { id: 'x', athlete: OTHER_ATHLETE, org: OTHER_ORG }))).toEqual({ code: FK_VIOLATION, constraint: 'pilot_athlete_meal_plans_athlete_fk' });
      expect(await refusal(addSleep(client, { id: 'x', athlete: 'ATH-NOT-THERE' }))).toEqual({ code: FK_VIOLATION, constraint: 'pilot_athlete_sleep_targets_athlete_fk' });
      await addTarget(client, { id: 'a' }); await addPlan(client, { id: 'a' }); await addSleep(client, { id: 'a' });
      await addTarget(client, { id: 'b', athlete: OTHER_ATHLETE }); await addTarget(client, { id: 'a', org: OTHER_ORG });
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      expect((await client.query('select organization_id, target_id from pilot.athlete_nutrition_targets order by 1, 2')).rows)
        .toEqual([{ organization_id: ORG, target_id: 'b' }, { organization_id: OTHER_ORG, target_id: 'a' }]);
      expect((await client.query('select count(*)::int as n from pilot.athlete_meal_plans')).rows[0].n).toBe(0);
      expect((await client.query('select count(*)::int as n from pilot.athlete_sleep_targets')).rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses an object it did not produce', async () => {
    const weakened: Array<[string, string, string, string]> = [
      ['a target bound at 2000000', 'athlete_nutrition_targets', 'pilot_athlete_nutrition_targets_values_check', 'check (value_min is null or value_min <= 2000000)'],
      ['a kind check that admits any word', 'athlete_nutrition_targets', 'pilot_athlete_nutrition_targets_kind_check', 'check (char_length(kind) > 0)'],
      ['a plan text check that admits blank', 'athlete_meal_plans', 'pilot_athlete_meal_plans_text_check', 'check (char_length(plan_text) <= 4000)'],
      ['a sleep check that admits one hour', 'athlete_sleep_targets', 'pilot_athlete_sleep_targets_hours_check', 'check (min_hours is null or max_hours is null or min_hours <= max_hours)'],
    ];
    for (const [label, table, name, replacement] of weakened) {
      const client = await freshDatabase('nt_ready');
      try {
        await client.query(`alter table pilot.${table} drop constraint ${name}`);
        await client.query(`alter table pilot.${table} add constraint ${name} ${replacement}`);
        await expect(applyRunner(client, migrationSql)).rejects.toThrow(/ATHLETE_NUTRITION_TARGETS_NOT_READY/);
        expect({ label, rows: (await client.query(`select 1 from pilot.${table}`)).rowCount }).toEqual({ label, rows: 0 });
      } finally {
        await client.end();
      }
    }
    // A *_seq column that is a plain bigint (an older table of the same name) is refused: the one-order claim needs the identity.
    // The alias prefix t0, t1, t2 names the table in the order the migration creates them: targets, meal plans, sleep targets.
    for (const [index, [table, column]] of [['athlete_nutrition_targets', 'target_seq'], ['athlete_meal_plans', 'plan_seq'], ['athlete_sleep_targets', 'target_seq']].entries()) {
      const plain = await freshDatabase('nt_ready_identity');
      try {
        await plain.query(`alter table pilot.${table} alter column ${column} drop identity`);
        await expect(applyRunner(plain, migrationSql)).rejects.toThrow(new RegExp(`\\bt${index}_${column}_column_ready`));
      } finally {
        await plain.end();
      }
    }
    // An index created the other way round (ascending) is refused too.
    const client = await freshDatabase('nt_ready_index');
    try {
      await client.query('drop index pilot.idx_athlete_meal_plans_athlete_seq');
      await client.query('create index idx_athlete_meal_plans_athlete_seq on pilot.athlete_meal_plans (organization_id, athlete_id, plan_seq)');
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(/\bt1_idx_athlete_meal_plans_athlete_seq_ready/);
    } finally {
      await client.end();
    }
  });
});
