// Real PostgreSQL contract test for pilot_slice_postgres_athlete_nutrition_intake_migration.sql
// (lane NUTRI-1, PR 6a: pilot.athlete_supplement_uses, the supplements half of the food and
// supplements log).
//
// What needs a real database to prove: the text lengths; no numeric column anywhere; a correction chain
// that is one unbranched line per athlete per gym day (at most one successor, one first row per day, no
// correction across athletes, days or gyms, none of itself, two concurrent first rows or corrections
// refused for the second); deleting an athlete removing a whole chain in one statement; a re-run that
// converges and leaves stored rows untouched; nothing destructive in the file; and the runner's
// readiness refusing each object it did not produce. Spins up the disposable local embedded Postgres
// the other migration suites use. It never connects to production or staging.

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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-nutrition-intake-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-nutrition-intake-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_nutrition_intake_migration.sql';

const ORG = 'org-intake';
const OTHER_ORG = 'org-intake-other';
const COACH = 'acct-intake-coach';
const OTHER_COACH = 'acct-intake-coach-other';
const ATHLETE = 'ATH-INTAKE-1';
const OTHER_ATHLETE = 'ATH-INTAKE-2';

const PREFIX = 'pilot_athlete_intake_logs_';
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
       values ($1, $2, 'Intake Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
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


interface IntakeValues {
  org?: string;
  id: string;
  athlete?: string;
  day?: string;
  intake_before?: unknown;
  intake_during?: unknown;
  intake_after?: unknown;
  hydration_note?: unknown;
  tolerance_note?: unknown;
  body_mass_coach_note?: unknown;
  supersedes?: unknown;
}

function addIntake(client: Client, values: IntakeValues) {
  return client.query(
    `insert into pilot.athlete_intake_logs (organization_id, intake_id, athlete_id, logged_on, intake_before,
       intake_during, intake_after, hydration_note, tolerance_note, body_mass_coach_note, supersedes_intake_id,
       created_by_account_id, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())`,
    [
      values.org ?? ORG,
      values.id,
      values.athlete ?? ATHLETE,
      values.day ?? '2026-12-01',
      values.intake_before ?? null,
      values.intake_during ?? null,
      values.intake_after ?? null,
      values.hydration_note ?? null,
      values.tolerance_note ?? null,
      values.body_mass_coach_note ?? null,
      values.supersedes ?? null,
      COACH,
    ],
  );
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string } | null> {
  return promise.then(
    () => null,
    (error: { code?: string; constraint?: string }) => ({ code: error.code, constraint: error.constraint }),
  );
}

async function intakeCount(client: Client): Promise<number> {
  return (await client.query('select count(*)::int as n from pilot.athlete_intake_logs')).rows[0].n;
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

describe('athlete intake logs migration (NUTRI-1 PR 6b)', () => {
  test('applies on top of the full schema; re-applying through the runner is a no-op and keeps stored rows', async () => {
    const client = await freshDatabase('intake_rerun');
    try {
      await addIntake(client, { id: 'i1', intake_before: 'oats and banana', hydration_note: '', body_mass_coach_note: 'felt light' });
      const before = (await client.query('select * from pilot.athlete_intake_logs order by intake_id')).rows;
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect((await client.query('select * from pilot.athlete_intake_logs order by intake_id')).rows).toEqual(before);
      // A blank box is kept as blank, not turned into null.
      expect(before[0].hydration_note).toBe('');
      const constraints = await client.query(
        `select conname from pg_constraint
          where conrelid = 'pilot.athlete_intake_logs'::regclass and contype <> 'n' order by conname`,
      );
      expect(constraints.rows).toHaveLength(11);
      const indexes = await client.query(
        `select indexname from pg_indexes where schemaname = 'pilot' and tablename = 'athlete_intake_logs' order by indexname`,
      );
      expect(indexes.rows.map((row) => row.indexname).filter((name) => name.startsWith('idx_'))).toEqual([
        'idx_athlete_intake_logs_athlete',
        'idx_athlete_intake_logs_day_root',
        'idx_athlete_intake_logs_successor',
      ]);
    } finally {
      await client.end();
    }
  });

  test('the file is additive: it drops, truncates and deletes nothing', () => {
    const code = migrationSql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\bdrop\s+(table|column|constraint|index)\b/i);
    expect(code).not.toMatch(/\b(truncate|delete\s+from)\b/i);
    expect(code).not.toMatch(/^\s*(begin|commit)\s*;/im);
  });

  test('no column of the table is numeric: text, dates, times and keys only', async () => {
    const client = await freshDatabase('intake_types');
    try {
      const columns = await client.query(
        `select column_name, data_type from information_schema.columns
          where table_schema = 'pilot' and table_name = 'athlete_intake_logs' order by ordinal_position`,
      );
      expect(columns.rows).toHaveLength(13);
      expect(columns.rows.filter((row) => !['text', 'date', 'timestamp with time zone'].includes(row.data_type))).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('every note is optional and stays null; the lengths are at 200 and 300', async () => {
    const client = await freshDatabase('intake_checks');
    try {
      await addIntake(client, { id: 'empty-day' });
      expect((await client.query(`select intake_before, intake_during, intake_after, hydration_note, tolerance_note, body_mass_coach_note from pilot.athlete_intake_logs where intake_id = 'empty-day'`)).rows)
        .toEqual([{ intake_before: null, intake_during: null, intake_after: null, hydration_note: null, tolerance_note: null, body_mass_coach_note: null }]);
      await addIntake(client, {
        id: 'max', day: '2026-12-02', intake_before: 'a'.repeat(200), intake_during: 'b'.repeat(200), intake_after: 'c'.repeat(200),
        hydration_note: 'd'.repeat(200), tolerance_note: 'e'.repeat(200), body_mass_coach_note: 'f'.repeat(300),
      });
      const bad: Array<[string, Partial<IntakeValues>]> = [
        ['intake_before', { intake_before: 'a'.repeat(201) }],
        ['intake_during', { intake_during: 'a'.repeat(201) }],
        ['intake_after', { intake_after: 'a'.repeat(201) }],
        ['hydration_note', { hydration_note: 'a'.repeat(201) }],
        ['tolerance_note', { tolerance_note: 'a'.repeat(201) }],
        ['body_mass_coach_note', { body_mass_coach_note: 'a'.repeat(301) }],
      ];
      for (const [field, values] of bad) {
        expect({ field, ...(await refusal(addIntake(client, { id: `bad-${field}`, day: '2026-12-03', ...values }))) })
          .toEqual({ field, code: CHECK_VIOLATION, constraint: `${PREFIX}${field}_check` });
      }
    } finally {
      await client.end();
    }
  });

  test('one first row per athlete per day, in each gym separately', async () => {
    const client = await freshDatabase('intake_root');
    try {
      await addIntake(client, { id: 'day1' });
      // A second first row for the same athlete and day (a double tap, two devices) is refused.
      expect(await refusal(addIntake(client, { id: 'day1-again' })))
        .toEqual({ code: UNIQUE_VIOLATION, constraint: 'idx_athlete_intake_logs_day_root' });
      // Another day, another athlete, and the other gym's athlete with the same id are all fine.
      await addIntake(client, { id: 'day2', day: '2026-12-02' });
      await addIntake(client, { id: 'other-athlete', athlete: OTHER_ATHLETE });
      await addIntake(client, { org: OTHER_ORG, id: 'day1' });
      expect(await intakeCount(client)).toBe(4);
    } finally {
      await client.end();
    }
  });

  test('the correction chain: one successor, the same athlete, the same day, the same gym, never itself', async () => {
    const client = await freshDatabase('intake_chain');
    try {
      await addIntake(client, { id: 'first' });
      await addIntake(client, { id: 'fix1', supersedes: 'first', intake_before: 'oats, banana and honey' });
      // A second correction of the same row is refused (one successor).
      expect(await refusal(addIntake(client, { id: 'fix1b', supersedes: 'first' })))
        .toEqual({ code: UNIQUE_VIOLATION, constraint: 'idx_athlete_intake_logs_successor' });
      // Corrections of the current head that change the athlete or the day are refused by the key.
      expect(await refusal(addIntake(client, { id: 'cross-athlete', athlete: OTHER_ATHLETE, supersedes: 'fix1' })))
        .toEqual({ code: FK_VIOLATION, constraint: `${PREFIX}supersedes_fk` });
      expect(await refusal(addIntake(client, { id: 'cross-day', day: '2026-12-02', supersedes: 'fix1' })))
        .toEqual({ code: FK_VIOLATION, constraint: `${PREFIX}supersedes_fk` });
      // Another gym's row with the same id is not this gym's row.
      await addIntake(client, { org: OTHER_ORG, id: 'first' });
      expect(await refusal(addIntake(client, { org: OTHER_ORG, id: 'cross-gym', supersedes: 'fix1' })))
        .toEqual({ code: FK_VIOLATION, constraint: `${PREFIX}supersedes_fk` });
      // A row cannot correct itself or a row that is not there.
      expect(await refusal(addIntake(client, { id: 'self', supersedes: 'self' })))
        .toEqual({ code: CHECK_VIOLATION, constraint: `${PREFIX}not_self_check` });
      expect(await refusal(addIntake(client, { id: 'ghost', supersedes: 'no-such-row' })))
        .toEqual({ code: FK_VIOLATION, constraint: `${PREFIX}supersedes_fk` });
      // The chain goes on, and the original stays.
      await addIntake(client, { id: 'fix2', supersedes: 'fix1' });
      expect(await intakeCount(client)).toBe(4);
      expect((await client.query(`select intake_before from pilot.athlete_intake_logs where intake_id = 'first' and organization_id = $1`, [ORG])).rows)
        .toEqual([{ intake_before: null }]);
    } finally {
      await client.end();
    }
  });

  test('two concurrent first rows for a day, or two concurrent corrections of one row: one is saved, one refused', async () => {
    const client = await freshDatabase('intake_race');
    const second = new Client({ connectionString: connectionStringFor('intake_race') });
    await second.connect();
    try {
      const firsts = await Promise.all([
        refusal(addIntake(client, { id: 'race-first-a' })),
        refusal(addIntake(second, { id: 'race-first-b' })),
      ]);
      expect(firsts.filter((result) => result === null)).toHaveLength(1);
      expect(firsts.filter((result) => result !== null)).toEqual([{ code: UNIQUE_VIOLATION, constraint: 'idx_athlete_intake_logs_day_root' }]);
      const head = (await client.query('select intake_id from pilot.athlete_intake_logs')).rows[0].intake_id as string;
      const fixes = await Promise.all([
        refusal(addIntake(client, { id: 'race-fix-a', supersedes: head })),
        refusal(addIntake(second, { id: 'race-fix-b', supersedes: head })),
      ]);
      expect(fixes.filter((result) => result === null)).toHaveLength(1);
      expect(fixes.filter((result) => result !== null)).toEqual([{ code: UNIQUE_VIOLATION, constraint: 'idx_athlete_intake_logs_successor' }]);
      expect(await intakeCount(client)).toBe(2);
    } finally {
      await second.end();
      await client.end();
    }
  });

  test('deleting an athlete removes the whole correction chain in one cascade, and only theirs', async () => {
    const client = await freshDatabase('intake_cascade');
    try {
      await addIntake(client, { id: 'a1' });
      await addIntake(client, { id: 'a2', supersedes: 'a1' });
      await addIntake(client, { id: 'a3', supersedes: 'a2' });
      await addIntake(client, { id: 'b1', athlete: OTHER_ATHLETE });
      await addIntake(client, { org: OTHER_ORG, id: 'a1' });
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      expect((await client.query('select organization_id, intake_id from pilot.athlete_intake_logs order by organization_id, intake_id')).rows)
        .toEqual([{ organization_id: ORG, intake_id: 'b1' }, { organization_id: OTHER_ORG, intake_id: 'a1' }]);
    } finally {
      await client.end();
    }
  });

  test('a row cannot name an athlete that is not there or is another gym\'s', async () => {
    const client = await freshDatabase('intake_tenancy');
    try {
      expect(await refusal(addIntake(client, { id: 'nobody', athlete: 'ATH-NOT-THERE' })))
        .toEqual({ code: FK_VIOLATION, constraint: `${PREFIX}athlete_fk` });
      expect(await refusal(addIntake(client, { id: 'other-gym', athlete: OTHER_ATHLETE, org: OTHER_ORG })))
        .toEqual({ code: FK_VIOLATION, constraint: `${PREFIX}athlete_fk` });
    } finally {
      await client.end();
    }
  });

  test('the runner refuses an object it did not produce', async () => {
    const weakened: Array<[string, string, string]> = [
      ['a note check that admits any length', `${PREFIX}intake_before_check`, 'check (intake_before is null or char_length(intake_before) <= 2000)'],
      ['a coach-note check at 200 instead of 300', `${PREFIX}body_mass_coach_note_check`, 'check (body_mass_coach_note is null or char_length(body_mass_coach_note) <= 200)'],
      ['a not-self check that admits a self-correction', `${PREFIX}not_self_check`, 'check (supersedes_intake_id is null or supersedes_intake_id <> intake_id || \'x\')'],
    ];
    for (const [label, name, replacement] of weakened) {
      const client = await freshDatabase('intake_ready');
      try {
        await client.query(`alter table pilot.athlete_intake_logs drop constraint ${name}`);
        await client.query(`alter table pilot.athlete_intake_logs add constraint ${name} ${replacement}`);
        await expect(applyRunner(client, migrationSql)).rejects.toThrow(/ATHLETE_INTAKE_LOGS_NOT_READY/);
        expect({ label, rows: (await client.query('select 1 from pilot.athlete_intake_logs')).rowCount }).toEqual({ label, rows: 0 });
      } finally {
        await client.end();
      }
    }
    // The two unique partial indexes: a plain (non-unique) copy of either is refused.
    for (const [index, columns, predicate, ready] of [
      ['idx_athlete_intake_logs_successor', 'organization_id, supersedes_intake_id', 'supersedes_intake_id is not null', 'successor_index_ready'],
      ['idx_athlete_intake_logs_day_root', 'organization_id, athlete_id, logged_on', 'supersedes_intake_id is null', 'day_root_index_ready'],
    ]) {
      const client = await freshDatabase('intake_ready_index');
      try {
        await client.query(`drop index pilot.${index}`);
        await client.query(`create index ${index} on pilot.athlete_intake_logs (${columns}) where ${predicate}`);
        await expect(applyRunner(client, migrationSql)).rejects.toThrow(new RegExp(ready));
      } finally {
        await client.end();
      }
    }
  });
});
