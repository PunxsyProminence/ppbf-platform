// Real PostgreSQL contract test for pilot_slice_postgres_athlete_supplement_doses_migration.sql (lane NUTRI-2, N2-3, M4:
// pilot.athlete_supplement_dose_amounts and pilot.athlete_supplement_dose_ranges).
//
// What needs a real database to prove: a dose naming only its own athlete's supplement use; one chain per use (one first row, one correction per row,
// a correction staying with its own use); the units, per, bounds and NaN; a coach's range being a real range or a clear, with a reason, newest by range_seq;
// the cascade with the athlete in one statement (uses, doses and ranges together); a re-run that converges and leaves stored rows untouched; nothing
// destructive in the file and the supplement uses table not altered; and the runner's readiness refusing each object it did not produce. Spins up the
// disposable local embedded Postgres the other migration suites use. It never connects to production or staging.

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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-supplement-doses-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-supplement-doses-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_supplement_doses_migration.sql';


const ORG = 'org-doses';
const OTHER_ORG = 'org-doses-other';
const COACH = 'acct-doses-coach';
const OTHER_COACH = 'acct-doses-coach-other';
const ATHLETE = 'ATH-DOSES-1';
const OTHER_ATHLETE = 'ATH-DOSES-2';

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
       values ($1, $2, 'Doses Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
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



const D = 'athlete_supplement_dose_amounts';
const R = 'athlete_supplement_dose_ranges';

async function addUse(client: Client, id: string, athlete = ATHLETE, org = ORG) {
  await client.query(
    `insert into pilot.athlete_supplement_uses (organization_id, use_id, athlete_id, product, started_on, created_by_account_id, created_at)
     values ($1, $2, $3, 'Creatine', '2026-12-01', $4, now())`, [org, id, athlete, COACH]);
}

interface DoseValues { id: string; org?: string; athlete?: string; use?: string; amount?: unknown; unit?: unknown; per?: unknown; split?: unknown; supersedes?: string | null }
function addDose(client: Client, v: DoseValues) {
  return client.query(
    `insert into pilot.${D} (organization_id, dose_id, athlete_id, use_id, amount, unit, per, split, supersedes_dose_id, created_by_account_id, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())`,
    [v.org ?? ORG, v.id, v.athlete ?? ATHLETE, v.use ?? 'u1', v.amount === undefined ? 5 : v.amount, v.unit === undefined ? 'g' : v.unit,
      v.per === undefined ? 'day' : v.per, v.split === undefined ? false : v.split, v.supersedes ?? null, COACH],
  );
}

interface RangeValues { id: string; org?: string; athlete?: string; pick?: unknown; low?: unknown; high?: unknown; unit?: unknown; per?: unknown; reason?: unknown; role?: string }
function addRange(client: Client, v: RangeValues) {
  return client.query(
    `insert into pilot.${R} (organization_id, range_id, athlete_id, long_road_pick, range_low, range_high, unit, per, reason, set_by_account_id, set_by_role, set_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())`,
    [v.org ?? ORG, v.id, v.athlete ?? ATHLETE, v.pick === undefined ? 'LR-100' : v.pick, v.low === undefined ? 3 : v.low, v.high === undefined ? 6 : v.high,
      v.unit === undefined ? 'g' : v.unit, v.per === undefined ? 'day' : v.per, v.reason === undefined ? 'smaller athlete' : v.reason, COACH, v.role ?? 'coach'],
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

describe('athlete supplement doses migration (NUTRI-2 N2-3, M4)', () => {
  test('applies on top of the full schema; re-applying through the runner is a no-op and keeps stored rows', async () => {
    const client = await freshDatabase('sd_rerun');
    try {
      await addUse(client, 'u1');
      await addDose(client, { id: 'd1' });
      await addDose(client, { id: 'd2', supersedes: 'd1', amount: 6 });
      await addRange(client, { id: 'r1' });
      const snapshot = async () => ({
        doses: (await client.query(`select * from pilot.${D} order by dose_id`)).rows,
        ranges: (await client.query(`select * from pilot.${R} order by range_id`)).rows,
      });
      const before = await snapshot();
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect(await snapshot()).toEqual(before);
      const counts = await client.query(
        `select c.relname, count(*)::int as n from pg_constraint k join pg_class c on c.oid = k.conrelid
          where c.relnamespace = to_regnamespace('pilot') and c.relname in ('${D}', '${R}') and k.contype in ('p', 'u', 'f', 'c', 'x', 't')
          group by c.relname order by c.relname`,
      );
      expect(counts.rows).toEqual([{ relname: D, n: 9 }, { relname: R, n: 8 }]);
    } finally {
      await client.end();
    }
  });

  test('the file is additive: it drops, truncates and deletes nothing, and alters no earlier table', () => {
    const code = migrationSql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\bdrop\s+(table|column|constraint|index)\b/i);
    expect(code).not.toMatch(/\b(truncate|delete\s+from)\b/i);
    expect(code).not.toMatch(/^\s*(begin|commit)\s*;/im);
    expect(code).not.toMatch(/alter\s+table\s+pilot\.(?!athlete_supplement_dose_(amounts|ranges)\b)/i);
  });

  test('doses: units, per, bounds and NaN; a dose names only its own athlete\'s use', async () => {
    const client = await freshDatabase('sd_doses');
    try {
      await addUse(client, 'u1'); await addUse(client, 'u2'); await addUse(client, 'u-other', OTHER_ATHLETE);
      // Every unit and both per values are accepted, one use each (a use has one chain), and the amount edges are accepted.
      for (const [i, unit] of ['g', 'mg', 'mmol', 'g_per_kg', 'mg_per_kg'].entries()) {
        await addUse(client, `u-unit-${i}`);
        await addDose(client, { id: `unit-${i}`, use: `u-unit-${i}`, unit, amount: 0.001 * (i + 1), per: i % 2 ? 'dose' : 'day', split: i % 2 === 0 });
      }
      await addUse(client, 'u-zero'); await addDose(client, { id: 'zero', use: 'u-zero', amount: 0 });
      await addUse(client, 'u-edge'); await addDose(client, { id: 'edge', use: 'u-edge', amount: 100000 });
      const bad: Array<[string, Partial<DoseValues>, string]> = [
        ['unknown unit', { unit: 'oz' }, 'unit_check'],
        ['unknown per', { per: 'week' }, 'per_check'],
        ['amount negative', { amount: -0.001 }, 'amount_check'],
        ['amount over', { amount: 100000.001 }, 'amount_check'],
        ['amount NaN', { amount: 'NaN' }, 'amount_check'],
      ];
      for (const [label, values, check] of bad) {
        expect({ label, ...(await refusal(addDose(client, { id: `bad-${label}`, use: 'u1', ...values }))) }).toEqual({ label, code: CHECK_VIOLATION, constraint: ck(D, check) });
      }
      expect((await refusal(addDose(client, { id: 'null-amount', use: 'u1', amount: null })))?.code).toBe('23502');
      expect((await refusal(addDose(client, { id: 'null-split', use: 'u1', split: null })))?.code).toBe('23502');
      // The key carries the athlete: another athlete's use, a missing use and another gym's use are refused.
      expect(await refusal(addDose(client, { id: 'cross-athlete', use: 'u-other' }))).toEqual({ code: FK_VIOLATION, constraint: ck(D, 'use_fk') });
      expect(await refusal(addDose(client, { id: 'ghost', use: 'no-such' }))).toEqual({ code: FK_VIOLATION, constraint: ck(D, 'use_fk') });
      expect(await refusal(addDose(client, { id: 'cross-gym', use: 'u1', org: OTHER_ORG }))).toEqual({ code: FK_VIOLATION, constraint: ck(D, 'use_fk') });
    } finally {
      await client.end();
    }
  });

  test('a use has one chain: one first row, one correction per row, a correction stays with its own use', async () => {
    const client = await freshDatabase('sd_chain');
    try {
      await addUse(client, 'u1'); await addUse(client, 'u2');
      await addDose(client, { id: 'root', use: 'u1' });
      expect(await refusal(addDose(client, { id: 'second-root', use: 'u1' }))).toEqual({ code: UNIQUE_VIOLATION, constraint: 'idx_athlete_supplement_dose_amounts_use_root' });
      await addDose(client, { id: 'other-use-root', use: 'u2' });
      await addDose(client, { id: 'fix1', use: 'u1', supersedes: 'root', amount: 6 });
      expect(await refusal(addDose(client, { id: 'fix1b', use: 'u1', supersedes: 'root', amount: 7 }))).toEqual({ code: UNIQUE_VIOLATION, constraint: 'idx_athlete_supplement_dose_amounts_successor' });
      await addDose(client, { id: 'fix2', use: 'u1', supersedes: 'fix1', amount: 8 });
      expect(await refusal(addDose(client, { id: 'cross-use', use: 'u1', supersedes: 'other-use-root', amount: 9 }))).toEqual({ code: FK_VIOLATION, constraint: ck(D, 'supersedes_fk') });
      expect(await refusal(addDose(client, { id: 'selfie', use: 'u2', supersedes: 'selfie' }))).toEqual({ code: CHECK_VIOLATION, constraint: ck(D, 'not_self_check') });
    } finally {
      await client.end();
    }
  });

  test('ranges: a real range or a clear, with a reason; the newest by range_seq is in force', async () => {
    const client = await freshDatabase('sd_ranges');
    try {
      await addRange(client, { id: 'ok' });
      await addRange(client, { id: 'point', pick: 'LR-101', low: 5, high: 5, unit: 'mg_per_kg', per: 'dose' });
      await addRange(client, { id: 'clear', pick: 'LR-102', low: null, high: null, unit: null, per: null, reason: 'range removed' });
      const bad: Array<[string, Partial<RangeValues>, string]> = [
        ['low above high', { low: 7, high: 6 }, 'range_check'],
        ['only a low', { high: null }, 'range_check'],
        ['only a high', { low: null, unit: null, per: null }, 'range_check'],
        ['low negative', { low: -1 }, 'range_check'],
        ['high over', { high: 100000.001 }, 'range_check'],
        ['high NaN', { high: 'NaN' }, 'range_check'],
        ['unit unknown', { unit: 'oz' }, 'unit_check'],
        ['range without a unit', { unit: null }, 'unit_check'],
        ['unit without a range', { low: null, high: null, per: null }, 'unit_check'],
        ['per unknown', { per: 'week' }, 'per_check'],
        ['range without a per', { per: null }, 'per_check'],
        ['blank pick', { pick: '   ' }, 'pick_check'],
        ['pick too long', { pick: 'p'.repeat(121) }, 'pick_check'],
        ['blank reason', { reason: '  ' }, 'reason_check'],
        ['reason too long', { reason: 'r'.repeat(501) }, 'reason_check'],
        ['athlete as the setter', { role: 'athlete' }, 'role_check'],
      ];
      for (const [label, values, check] of bad) {
        expect({ label, ...(await refusal(addRange(client, { id: `bad-${label}`, ...values }))) }).toEqual({ label, code: CHECK_VIOLATION, constraint: ck(R, check) });
      }
      expect((await refusal(addRange(client, { id: 'null-reason', reason: null })))?.code).toBe('23502');
      // Newest by range_seq, even for rows written in one transaction; the identity cannot be set by hand.
      await client.query('begin');
      await addRange(client, { id: 'x1', pick: 'LR-200', low: 1, high: 2 }); await addRange(client, { id: 'x2', pick: 'LR-200', low: 2, high: 4 });
      await client.query('commit');
      expect((await client.query(`select range_id from pilot.${R} where athlete_id = $1 and long_road_pick = 'LR-200' order by range_seq desc limit 1`, [ATHLETE])).rows).toEqual([{ range_id: 'x2' }]);
      expect((await refusal(client.query(
        `insert into pilot.${R} (organization_id, range_id, athlete_id, long_road_pick, reason, set_by_account_id, set_by_role, set_at, range_seq)
         values ($1, 'forced', $2, 'LR-300', 'r', 'x', 'coach', now(), 1)`, [ORG, ATHLETE],
      )))?.code).toBe('428C9');
    } finally {
      await client.end();
    }
  });

  test('deleting an athlete removes their uses, doses and ranges in one statement, and only theirs', async () => {
    const client = await freshDatabase('sd_cascade');
    try {
      await addUse(client, 'u1'); await addDose(client, { id: 'd1' }); await addDose(client, { id: 'd2', supersedes: 'd1', amount: 6 }); await addRange(client, { id: 'r1' });
      await addUse(client, 'u-other', OTHER_ATHLETE); await addDose(client, { id: 'd3', athlete: OTHER_ATHLETE, use: 'u-other' }); await addRange(client, { id: 'r2', athlete: OTHER_ATHLETE });
      await addUse(client, 'u1', ATHLETE, OTHER_ORG); await addDose(client, { id: 'd1', org: OTHER_ORG }); await addRange(client, { id: 'r1', org: OTHER_ORG });
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      expect((await client.query(`select organization_id, dose_id from pilot.${D} order by 1, 2`)).rows)
        .toEqual([{ organization_id: ORG, dose_id: 'd3' }, { organization_id: OTHER_ORG, dose_id: 'd1' }]);
      expect((await client.query(`select organization_id, range_id from pilot.${R} order by 1, 2`)).rows)
        .toEqual([{ organization_id: ORG, range_id: 'r2' }, { organization_id: OTHER_ORG, range_id: 'r1' }]);
      expect((await client.query('select organization_id, use_id from pilot.athlete_supplement_uses order by 1, 2')).rows)
        .toEqual([{ organization_id: ORG, use_id: 'u-other' }, { organization_id: OTHER_ORG, use_id: 'u1' }]);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses an object it did not produce', async () => {
    const weakened: Array<[string, string]> = [
      ['a use key that does not cascade', `alter table pilot.${D} drop constraint ${ck(D, 'use_fk')}, add constraint ${ck(D, 'use_fk')} foreign key (organization_id, athlete_id, use_id) references pilot.athlete_supplement_uses (organization_id, athlete_id, use_id)`],
      ['an amount check at a trillion', `alter table pilot.${D} drop constraint ${ck(D, 'amount_check')}, add constraint ${ck(D, 'amount_check')} check (amount >= 0 and amount < 1000000000000)`],
      ['a unit check that admits another unit', `alter table pilot.${D} drop constraint ${ck(D, 'unit_check')}, add constraint ${ck(D, 'unit_check')} check (unit in ('g', 'mg', 'mmol', 'g_per_kg', 'mg_per_kg', 'oz'))`],
      ['a range check that admits low above high', `alter table pilot.${R} drop constraint ${ck(R, 'range_check')}, add constraint ${ck(R, 'range_check')} check ((range_low is null) = (range_high is null))`],
      ['a reason check that admits blanks', `alter table pilot.${R} drop constraint ${ck(R, 'reason_check')}, add constraint ${ck(R, 'reason_check')} check (char_length(reason) <= 500)`],
    ];
    for (const [label, statement] of weakened) {
      const client = await freshDatabase('sd_ready');
      try {
        await client.query(statement);
        const outcome = await applyRunner(client, migrationSql).then(() => 'accepted', (error: Error) => error.message);
        expect({ label, outcome: outcome.slice(0, 40) }).toEqual({ label, outcome: expect.stringMatching(/^ATHLETE_SUPPLEMENT_DOSES_NOT_READY/) });
      } finally {
        await client.end();
      }
    }
    const plain = await freshDatabase('sd_ready_identity');
    try {
      await plain.query(`alter table pilot.${R} alter column range_seq drop identity`);
      const outcome = await applyRunner(plain, migrationSql).then(() => 'accepted', (error: Error) => error.message);
      expect(outcome).toMatch(/\bt1_range_seq_column_ready/);
    } finally {
      await plain.end();
    }
    for (const [label, drop, create] of [
      ['a use-root index with no predicate', 'idx_athlete_supplement_dose_amounts_use_root', `create unique index idx_athlete_supplement_dose_amounts_use_root on pilot.${D} (organization_id, athlete_id, use_id)`],
      ['a non-unique successor index', 'idx_athlete_supplement_dose_amounts_successor', `create index idx_athlete_supplement_dose_amounts_successor on pilot.${D} (organization_id, supersedes_dose_id) where supersedes_dose_id is not null`],
    ]) {
      const client = await freshDatabase('sd_ready_index');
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
