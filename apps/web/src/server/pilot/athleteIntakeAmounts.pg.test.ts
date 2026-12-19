// Real PostgreSQL contract test for pilot_slice_postgres_athlete_intake_amounts_migration.sql (lane NUTRI-2, N2-3, M3: pilot.athlete_intake_amounts).
//
// What needs a real database to prove: a day has one chain (one first row per athlete and day, one correction per row, a correction staying with its own
// athlete and day); the typing-slip bounds and NaN; the cascade with the athlete; a re-run that converges and leaves stored rows untouched; nothing
// destructive in the file; and the runner's readiness refusing each object it did not produce. Spins up the disposable local embedded Postgres the other
// migration suites use. It never connects to production or staging.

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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-intake-amounts-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-intake-amounts-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_intake_amounts_migration.sql';


const ORG = 'org-amounts';
const OTHER_ORG = 'org-amounts-other';
const COACH = 'acct-amounts-coach';
const OTHER_COACH = 'acct-amounts-coach-other';
const ATHLETE = 'ATH-AMOUNTS-1';
const OTHER_ATHLETE = 'ATH-AMOUNTS-2';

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
       values ($1, $2, 'Amounts Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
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



const T = 'athlete_intake_amounts';

interface AmountValues { id: string; org?: string; athlete?: string; day?: string; supersedes?: string | null; energy?: unknown; protein?: unknown; carb?: unknown; fat?: unknown; fluid?: unknown }
function addAmount(client: Client, v: AmountValues) {
  return client.query(
    `insert into pilot.${T} (organization_id, amount_id, athlete_id, logged_on, energy_kcal, protein_g, carbohydrate_g, fat_g, fluid_ml, supersedes_amount_id,
       created_by_account_id, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())`,
    [v.org ?? ORG, v.id, v.athlete ?? ATHLETE, v.day ?? '2026-12-18', v.energy ?? null, v.protein ?? null, v.carb ?? null, v.fat ?? null, v.fluid ?? null,
      v.supersedes ?? null, COACH],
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

describe('athlete intake amounts migration (NUTRI-2 N2-3, M3)', () => {
  test('applies on top of the full schema; re-applying through the runner is a no-op and keeps stored rows', async () => {
    const client = await freshDatabase('ia_rerun');
    try {
      await addAmount(client, { id: 'a1', energy: 2400, protein: 120.5 });
      await addAmount(client, { id: 'a2', supersedes: 'a1', energy: 2500 });
      const snapshot = async () => (await client.query(`select * from pilot.${T} order by amount_id`)).rows;
      const before = await snapshot();
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect(await snapshot()).toEqual(before);
      const counts = await client.query(
        `select count(*)::int as n from pg_constraint where conrelid = to_regclass('pilot.${T}') and contype in ('p', 'u', 'f', 'c', 'x', 't')`,
      );
      expect(counts.rows[0].n).toBe(10);
      const indexes = await client.query(
        `select indexname from pg_indexes where schemaname = 'pilot' and tablename = '${T}' and indexname like 'idx_%' order by 1`,
      );
      expect(indexes.rows.map((r: { indexname: string }) => r.indexname)).toEqual([
        'idx_athlete_intake_amounts_athlete', 'idx_athlete_intake_amounts_day_root', 'idx_athlete_intake_amounts_successor',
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
    expect(code).not.toMatch(/alter\s+table\s+pilot\.(?!athlete_intake_amounts\b)/i);
  });

  test('every column is optional and the bounds are typing-slip bounds; NaN is refused', async () => {
    const client = await freshDatabase('ia_bounds');
    try {
      await addAmount(client, { id: 'empty' });
      await addAmount(client, { id: 'zero', day: '2026-12-01', energy: 0, protein: 0, carb: 0, fat: 0, fluid: 0 });
      await addAmount(client, { id: 'edge', day: '2026-12-02', energy: 20000, protein: 2000, carb: 2000, fat: 2000, fluid: 20000 });
      await addAmount(client, { id: 'decimal', day: '2026-12-03', protein: 120.5, carb: 300.3, fat: 70.7 });
      const bad: Array<[string, Partial<AmountValues>, string]> = [
        ['energy negative', { energy: -1 }, 'energy_check'],
        ['energy over', { energy: 20001 }, 'energy_check'],
        ['protein negative', { protein: -0.1 }, 'protein_check'],
        ['protein over', { protein: 2000.1 }, 'protein_check'],
        ['protein NaN', { protein: 'NaN' }, 'protein_check'],
        ['carbohydrate over', { carb: 2000.1 }, 'carbohydrate_check'],
        ['carbohydrate NaN', { carb: 'NaN' }, 'carbohydrate_check'],
        ['fat negative', { fat: -5 }, 'fat_check'],
        ['fat NaN', { fat: 'NaN' }, 'fat_check'],
        ['fluid negative', { fluid: -1 }, 'fluid_check'],
        ['fluid over', { fluid: 20001 }, 'fluid_check'],
      ];
      let day = 10;
      for (const [label, values, check] of bad) {
        expect({ label, ...(await refusal(addAmount(client, { id: `bad-${label}`, day: `2026-11-${String(day++).padStart(2, '0')}`, ...values }))) })
          .toEqual({ label, code: CHECK_VIOLATION, constraint: ck(T, check) });
      }
    } finally {
      await client.end();
    }
  });

  test('a day has one chain: one first row, one correction per row, a correction stays with its own athlete and day', async () => {
    const client = await freshDatabase('ia_chain');
    try {
      await addAmount(client, { id: 'root', energy: 2000 });
      // A second first row for the same athlete and day is refused; another day, athlete or gym is not.
      expect(await refusal(addAmount(client, { id: 'second-root' }))).toEqual({ code: UNIQUE_VIOLATION, constraint: 'idx_athlete_intake_amounts_day_root' });
      await addAmount(client, { id: 'next-day-root', day: '2026-12-19' });
      await addAmount(client, { id: 'other-athlete-root', athlete: OTHER_ATHLETE });
      await addAmount(client, { id: 'root', org: OTHER_ORG });
      // One correction per row.
      await addAmount(client, { id: 'fix1', supersedes: 'root', energy: 2100 });
      expect(await refusal(addAmount(client, { id: 'fix1b', supersedes: 'root', energy: 2200 }))).toEqual({ code: UNIQUE_VIOLATION, constraint: 'idx_athlete_intake_amounts_successor' });
      await addAmount(client, { id: 'fix2', supersedes: 'fix1', energy: 2300 });
      // A correction cannot point at another day's, another athlete's or a missing row, or at itself.
      expect(await refusal(addAmount(client, { id: 'cross-day', day: '2026-12-17', supersedes: 'next-day-root' }))).toEqual({ code: FK_VIOLATION, constraint: ck(T, 'supersedes_fk') });
      expect(await refusal(addAmount(client, { id: 'cross-athlete', supersedes: 'other-athlete-root' }))).toEqual({ code: FK_VIOLATION, constraint: ck(T, 'supersedes_fk') });
      expect(await refusal(addAmount(client, { id: 'ghost', day: '2026-12-16', supersedes: 'no-such' }))).toEqual({ code: FK_VIOLATION, constraint: ck(T, 'supersedes_fk') });
      expect(await refusal(addAmount(client, { id: 'selfie', day: '2026-12-15', supersedes: 'selfie' }))).toEqual({ code: CHECK_VIOLATION, constraint: ck(T, 'not_self_check') });
    } finally {
      await client.end();
    }
  });

  test('deleting an athlete removes their chains in one statement, and only theirs', async () => {
    const client = await freshDatabase('ia_cascade');
    try {
      await addAmount(client, { id: 'r1', energy: 1 }); await addAmount(client, { id: 'r1b', supersedes: 'r1', energy: 2 }); await addAmount(client, { id: 'r1c', supersedes: 'r1b', energy: 3 });
      await addAmount(client, { id: 'o1', athlete: OTHER_ATHLETE });
      await addAmount(client, { id: 'r1', org: OTHER_ORG });
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      expect((await client.query(`select organization_id, amount_id from pilot.${T} order by 1, 2`)).rows)
        .toEqual([{ organization_id: ORG, amount_id: 'o1' }, { organization_id: OTHER_ORG, amount_id: 'r1' }]);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses an object it did not produce', async () => {
    const weakened: Array<[string, string]> = [
      ['an energy check with no upper bound', `alter table pilot.${T} drop constraint ${ck(T, 'energy_check')}, add constraint ${ck(T, 'energy_check')} check (energy_kcal is null or energy_kcal >= 0)`],
      ['a protein check at a trillion', `alter table pilot.${T} drop constraint ${ck(T, 'protein_check')}, add constraint ${ck(T, 'protein_check')} check (protein_g is null or protein_g < 1000000000000)`],
      ['a supersedes key that drops the day', `alter table pilot.${T} drop constraint ${ck(T, 'supersedes_fk')}, add constraint ${ck(T, 'supersedes_fk')} foreign key (organization_id, athlete_id, supersedes_amount_id) references pilot.${T} (organization_id, athlete_id, amount_id)`],
      ['an athlete key that does not cascade', `alter table pilot.${T} drop constraint ${ck(T, 'athlete_fk')}, add constraint ${ck(T, 'athlete_fk')} foreign key (organization_id, athlete_id) references pilot.athletes (organization_id, athlete_id)`],
    ];
    for (const [label, statement] of weakened) {
      const client = await freshDatabase('ia_ready');
      try {
        if (label.startsWith('a supersedes key')) {
          await client.query(`alter table pilot.${T} add constraint tmp_key unique (organization_id, athlete_id, amount_id)`);
        }
        await client.query(statement);
        const outcome = await applyRunner(client, migrationSql).then(() => 'accepted', (error: Error) => error.message);
        expect({ label, outcome: outcome.slice(0, 40) }).toEqual({ label, outcome: expect.stringMatching(/^ATHLETE_INTAKE_AMOUNTS_NOT_READY/) });
      } finally {
        await client.end();
      }
    }
    // The day-root index made total (no partial predicate), and the successor index made non-unique, are each refused.
    for (const [label, drop, create] of [
      ['a day-root index with no predicate', 'idx_athlete_intake_amounts_day_root', `create unique index idx_athlete_intake_amounts_day_root on pilot.${T} (organization_id, athlete_id, logged_on)`],
      ['a non-unique successor index', 'idx_athlete_intake_amounts_successor', `create index idx_athlete_intake_amounts_successor on pilot.${T} (organization_id, supersedes_amount_id) where supersedes_amount_id is not null`],
    ]) {
      const client = await freshDatabase('ia_ready_index');
      try {
        await client.query(`drop index pilot.${drop}`);
        await client.query(create);
        const outcome = await applyRunner(client, migrationSql).then(() => 'accepted', (error: Error) => error.message);
        expect({ label, refused: new RegExp(`${drop}_ready`).test(outcome) }).toEqual({ label, refused: true });
      } finally {
        await client.end();
      }
    }
  });
});
