// Real PostgreSQL contract test for pilot_slice_postgres_athlete_recovery_checkin_measures_migration.sql
// (lane NUTRI-1, PR 1: sleep opportunity and perceived fatigue on pilot.athlete_check_ins).
//
// What needs a real database to prove: that each new value is refused outside its range and absent
// stays absent, with no default invented; that a re-run converges, including on a database that
// already has the columns without their checks; that rows already stored keep every value; that
// the file holds nothing destructive; and that the runner's readiness refuses a result it did not
// produce. Spins up the disposable local embedded Postgres the other migration suites use. It
// never connects to production or staging.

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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-recovery-checkin-measures-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-recovery-checkin-measures-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_recovery_checkin_measures_migration.sql';

const ORG = 'org-recovery';
const COACH = 'acct-recovery-coach';
const ATHLETE = 'ATH-RECOVERY-1';

const SLEEP_CHECK = 'pilot_athlete_check_ins_sleep_opportunity_hours_check';
const FATIGUE_CHECK = 'pilot_athlete_check_ins_fatigue_check';
const CHECK_VIOLATION = '23514';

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

async function freshDatabase(name: string, schema: 'full' | 'none' = 'full'): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  if (schema === 'none') return client;

  // The whole schema in the `all` order, which now includes this migration.
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
    [COACH, ORG],
  );
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Recovery Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG, ATHLETE, COACH],
  );
  return client;
}

// Stand the database where production is today: neither column, neither check.
async function dropThisMigration(client: Client): Promise<void> {
  await client.query('alter table pilot.athlete_check_ins drop column sleep_opportunity_hours, drop column fatigue');
}

let nextDay = 1;
function checkIn(client: Client, values: { sleep_opportunity_hours?: unknown; fatigue?: unknown } = {}) {
  // One check-in per athlete per day, so every insert gets its own day.
  const day = new Date(Date.UTC(2026, 0, 1) + nextDay++ * 86_400_000).toISOString().slice(0, 10);
  return client.query(
    `insert into pilot.athlete_check_ins (organization_id, check_in_id, athlete_id, checked_in_on, energy,
       sleep_opportunity_hours, fatigue)
     values ($1, $2, $3, $4::date, 4, $5, $6)
     returning sleep_opportunity_hours, fatigue`,
    [ORG, `ci-${day}`, ATHLETE, day, values.sleep_opportunity_hours ?? null, values.fatigue ?? null],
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

describe('athlete recovery check-in measures migration (NUTRI-1 PR 1)', () => {
  test('applies on top of the full schema, and re-applying through the runner is a no-op', async () => {
    const client = await freshDatabase('recovery_rerun');
    try {
      await checkIn(client, { sleep_opportunity_hours: 8.5, fatigue: 2 });
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);

      expect((await client.query('select sleep_opportunity_hours, fatigue from pilot.athlete_check_ins')).rows)
        .toEqual([{ sleep_opportunity_hours: '8.5', fatigue: 2 }]);
      const checks = await client.query(
        `select conname from pg_constraint
          where conrelid = 'pilot.athlete_check_ins'::regclass and conname = any ($1::text[]) order by conname`,
        [[SLEEP_CHECK, FATIGUE_CHECK]],
      );
      // Exactly one of each: the re-run added no second copy.
      expect(checks.rows.map((row) => row.conname)).toEqual([FATIGUE_CHECK, SLEEP_CHECK]);
    } finally {
      await client.end();
    }
  });

  test('rows stored before the migration keep every value; the new fields start absent', async () => {
    const client = await freshDatabase('recovery_existing');
    try {
      await dropThisMigration(client);
      await client.query(
        `insert into pilot.athlete_check_ins (organization_id, check_in_id, athlete_id, checked_in_on, energy, soreness,
           focus, sleep_hours, hydration, motivation, mental_clarity, stress, nutrition_compliance, mood, note)
         values ($1, 'ci-old', $2, '2026-10-01', 3, 2, 4, 7.5, 5, 1, 2, 4, 3, 5, 'tired')`,
        [ORG, ATHLETE],
      );
      await client.query(
        `insert into pilot.athlete_check_ins (organization_id, check_in_id, athlete_id, checked_in_on)
         values ($1, 'ci-bare', $2, '2026-10-02')`,
        [ORG, ATHLETE],
      );
      const before = await client.query('select * from pilot.athlete_check_ins order by check_in_id');

      await applyRunner(client, migrationSql);

      const after = await client.query('select * from pilot.athlete_check_ins order by check_in_id');
      expect(after.rows).toEqual(
        before.rows.map((row) => ({ ...row, sleep_opportunity_hours: null, fatigue: null })),
      );
    } finally {
      await client.end();
    }
  });

  test('a check-in that does not name the new fields stores them absent: no default is invented', async () => {
    const client = await freshDatabase('recovery_no_default');
    try {
      await client.query(
        `insert into pilot.athlete_check_ins (organization_id, check_in_id, athlete_id, checked_in_on)
         values ($1, 'ci-bare', $2, '2026-10-03')`,
        [ORG, ATHLETE],
      );
      expect((await client.query('select sleep_opportunity_hours, fatigue from pilot.athlete_check_ins')).rows)
        .toEqual([{ sleep_opportunity_hours: null, fatigue: null }]);
      const defaults = await client.query(
        `select column_name, column_default, is_nullable, data_type, numeric_precision, numeric_scale
           from information_schema.columns
          where table_schema = 'pilot' and table_name = 'athlete_check_ins'
            and column_name in ('sleep_opportunity_hours', 'fatigue')
          order by column_name`,
      );
      expect(defaults.rows).toEqual([
        { column_name: 'fatigue', column_default: null, is_nullable: 'YES', data_type: 'integer', numeric_precision: 32, numeric_scale: 0 },
        { column_name: 'sleep_opportunity_hours', column_default: null, is_nullable: 'YES', data_type: 'numeric', numeric_precision: 3, numeric_scale: 1 },
      ]);
    } finally {
      await client.end();
    }
  });

  test('sleep opportunity is 0-24 hours or absent', async () => {
    const client = await freshDatabase('recovery_sleep');
    try {
      for (const bad of [-0.1, -1, 24.1, 25, 99.9]) {
        expect({ bad, refused: await refusal(checkIn(client, { sleep_opportunity_hours: bad })) })
          .toEqual({ bad, refused: { code: CHECK_VIOLATION, constraint: SLEEP_CHECK } });
      }
      // numeric(3,1) rounds to one decimal before the check: 24.05 is 24.1 and refused.
      expect(await refusal(checkIn(client, { sleep_opportunity_hours: 24.05 })))
        .toEqual({ code: CHECK_VIOLATION, constraint: SLEEP_CHECK });
      // 100 and above do not fit numeric(3,1) at all: refused as an overflow, before the check.
      expect(await refusal(checkIn(client, { sleep_opportunity_hours: 100 }))).toEqual({ code: '22003', constraint: undefined });
      for (const good of [0, 0.5, 7.5, 24]) {
        const stored = await checkIn(client, { sleep_opportunity_hours: good });
        expect(Number(stored.rows[0].sleep_opportunity_hours)).toBe(good);
      }
      expect((await checkIn(client, { sleep_opportunity_hours: null })).rows[0].sleep_opportunity_hours).toBeNull();
      // Every refused insert stored nothing.
      expect((await client.query('select count(*)::int as n from pilot.athlete_check_ins')).rows[0].n).toBe(5);
      // The stored value of 24.04 is 24.0: inside the range, so accepted as the rounded number.
      expect((await checkIn(client, { sleep_opportunity_hours: 24.04 })).rows[0].sleep_opportunity_hours).toBe('24.0');
    } finally {
      await client.end();
    }
  });

  test('fatigue is 1-5 or absent', async () => {
    const client = await freshDatabase('recovery_fatigue');
    try {
      for (const bad of [0, 6, -1, 10]) {
        expect({ bad, refused: await refusal(checkIn(client, { fatigue: bad })) })
          .toEqual({ bad, refused: { code: CHECK_VIOLATION, constraint: FATIGUE_CHECK } });
      }
      for (const good of [1, 2, 3, 4, 5]) {
        expect((await checkIn(client, { fatigue: good })).rows[0].fatigue).toBe(good);
      }
      expect((await checkIn(client, { fatigue: null })).rows[0].fatigue).toBeNull();
      expect((await client.query('select count(*)::int as n from pilot.athlete_check_ins')).rows[0].n).toBe(6);
    } finally {
      await client.end();
    }
  });

  test('a re-run over a database that already has the columns without their checks adds the checks', async () => {
    // `add column if not exists x integer check (...)` adds nothing when the column is already
    // there -- not the column, and not the check. The do $$ block is what makes this converge.
    const client = await freshDatabase('recovery_converge');
    try {
      await dropThisMigration(client);
      await client.query(`
        alter table pilot.athlete_check_ins add column sleep_opportunity_hours numeric(3,1) null;
        alter table pilot.athlete_check_ins add column fatigue integer null`);
      await checkIn(client, { sleep_opportunity_hours: 9, fatigue: 3 });
      // Without the checks, the database takes what it should not (the control for this test).
      expect((await checkIn(client, { fatigue: 47 })).rows[0].fatigue).toBe(47);
      await client.query('delete from pilot.athlete_check_ins where fatigue = 47');

      await applyRunner(client, migrationSql);

      expect(await refusal(checkIn(client, { fatigue: 6 }))).toEqual({ code: CHECK_VIOLATION, constraint: FATIGUE_CHECK });
      expect(await refusal(checkIn(client, { sleep_opportunity_hours: 30 })))
        .toEqual({ code: CHECK_VIOLATION, constraint: SLEEP_CHECK });
      expect((await client.query('select sleep_opportunity_hours, fatigue from pilot.athlete_check_ins')).rows)
        .toEqual([{ sleep_opportunity_hours: '9.0', fatigue: 3 }]);
    } finally {
      await client.end();
    }
  });

  test('the file holds nothing destructive, changes no access and opens no transaction of its own', () => {
    // One left-to-right pass: a string literal (prose, which may hold "--") becomes '', and a line
    // comment (which may hold an apostrophe) is removed, whichever starts first.
    const sql = migrationSql
      .toLowerCase()
      .replace(/'(?:[^']|'')*'|--[^\n]*/g, (token) => (token.startsWith("'") ? "''" : ''));
    // No word that drops, rewrites, fills, renames or re-defaults anything, that changes who can
    // read or write (grant, revoke, policy, owner, security, view, trigger, function), or that
    // hides a statement from these checks (dynamic SQL, quoted identifiers).
    for (const word of [
      'drop', 'truncate', 'delete', 'update', 'insert', 'rename', 'default', 'grant', 'revoke', 'policy',
      'owner', 'security', 'view', 'trigger', 'function', 'execute', 'perform', 'begin;', 'commit', 'rollback',
      'alter column', 'not valid', 'comment on table',
    ]) {
      expect({ word, found: sql.includes(word) }).toEqual({ word, found: false });
    }
    expect(sql).not.toContain('"');

    // Allow-list. Outside the do block: the two columns and the two column comments, nothing else.
    const doStart = sql.indexOf('do $$');
    const doEnd = sql.indexOf('$$;', doStart + 5);
    expect(doStart).toBeGreaterThan(0);
    expect(doEnd).toBeGreaterThan(doStart);
    const topLevel = (sql.slice(0, doStart) + sql.slice(doEnd + 3))
      .split(';')
      .map((statement) => statement.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    expect(topLevel).toEqual([
      'alter table pilot.athlete_check_ins add column if not exists sleep_opportunity_hours numeric(3,1) null',
      'alter table pilot.athlete_check_ins add column if not exists fatigue integer null',
      "comment on column pilot.athlete_check_ins.sleep_opportunity_hours is ''",
      "comment on column pilot.athlete_check_ins.fatigue is ''",
    ]);
    // Inside it: two catalog-guarded `add constraint ... check`, nothing else.
    const body = sql.slice(doStart + 5, doEnd).replace(/\s+/g, ' ').trim();
    const guarded = (name: string, check: string) =>
      `if not exists ( select 1 from pg_constraint where conname = '' and conrelid = to_regclass('') ) then `
      + `alter table pilot.athlete_check_ins add constraint ${name} check (${check}); end if;`;
    expect(body).toBe([
      'begin',
      guarded(SLEEP_CHECK, 'sleep_opportunity_hours is null or sleep_opportunity_hours between 0 and 24'),
      guarded(FATIGUE_CHECK, 'fatigue is null or fatigue between 1 and 5'),
      'end',
    ].join(' '));
  });

  // Each readiness probe, broken on its own, is the ONE probe named in the refusal. The runner
  // rolls back every failed attempt, so one database serves every case.
  const BROKEN_OBJECTS: ReadonlyArray<readonly [probe: string, breakIt: string]> = [
    ['sleep_opportunity_hours_column_ready', 'alter table pilot.athlete_check_ins alter column sleep_opportunity_hours set default 8'],
    ['sleep_opportunity_hours_check_ready', `alter table pilot.athlete_check_ins drop constraint ${SLEEP_CHECK};
      alter table pilot.athlete_check_ins add constraint ${SLEEP_CHECK}
        check (sleep_opportunity_hours is null or sleep_opportunity_hours between 0 and 99)`],
    ['fatigue_column_ready', 'alter table pilot.athlete_check_ins alter column fatigue set not null'],
    ['fatigue_check_ready', `alter table pilot.athlete_check_ins drop constraint ${FATIGUE_CHECK};
      alter table pilot.athlete_check_ins add constraint ${FATIGUE_CHECK} check (fatigue is null or fatigue between 0 and 10)`],
    ['pre_existing_intact', 'alter table pilot.athlete_check_ins drop column soreness'],
  ];

  test('each readiness probe refuses its own object when it alone is wrong', async () => {
    const client = await freshDatabase('recovery_probes');
    try {
      for (const [probe, breakIt] of BROKEN_OBJECTS) {
        const refused = await applyRunner(client, breakIt).then(() => null, (error: Error) => error.message);
        expect({ probe, refused }).toEqual({ probe, refused: `ATHLETE_RECOVERY_CHECKIN_MEASURES_NOT_READY: ${probe}` });
      }
      // And the database those attempts rolled back from is still ready.
      await applyRunner(client, migrationSql);
    } finally {
      await client.end();
    }
  });

  test('a same-named check left NOT VALID is refused, not repaired: the file never drops a constraint', async () => {
    const client = await freshDatabase('recovery_not_valid');
    try {
      await client.query(`alter table pilot.athlete_check_ins drop constraint ${FATIGUE_CHECK};
        alter table pilot.athlete_check_ins add constraint ${FATIGUE_CHECK}
          check (fatigue is null or fatigue between 1 and 5) not valid`);
      await expect(applyRunner(client, migrationSql))
        .rejects.toThrow('ATHLETE_RECOVERY_CHECKIN_MEASURES_NOT_READY: fatigue_check_ready');
    } finally {
      await client.end();
    }
  });

  test('a column of the wrong precision is not ready', async () => {
    const client = await freshDatabase('recovery_precision');
    try {
      await dropThisMigration(client);
      await client.query('alter table pilot.athlete_check_ins add column sleep_opportunity_hours numeric(5,2) null');
      await expect(applyRunner(client, migrationSql))
        .rejects.toThrow('ATHLETE_RECOVERY_CHECKIN_MEASURES_NOT_READY: sleep_opportunity_hours_column_ready');
    } finally {
      await client.end();
    }
  });

  test('the pre-deploy schema check expects every object this file adds', async () => {
    // Importing the verifier runs its main() unless this is set (pilot-verify-schema.mjs).
    process.env.PPBF_SCHEMA_VERIFY_SKIP_MAIN = 'true';
    const verifier = await nativeDynamicImport(pathToFileURL(path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs')).href);
    const expected = (verifier.expectedObjectsFrom as (files: string[]) => Record<string, Set<string>>)([
      path.join(INFRA_DIR, MIGRATION_FILE),
    ]);
    expect([...expected.tables]).toEqual([]);
    expect([...expected.columns].sort()).toEqual([
      'athlete_check_ins.fatigue', 'athlete_check_ins.sleep_opportunity_hours',
    ]);
    expect([...expected.constraints].sort()).toEqual([FATIGUE_CHECK, SLEEP_CHECK]);
  });

  test('the runner refuses a result it did not produce', async () => {
    // An empty database: "applying" a statement that creates nothing must not commit.
    const client = await freshDatabase('recovery_not_ready', 'none');
    try {
      await expect(applyRunner(client, 'select 1')).rejects.toThrow('ATHLETE_RECOVERY_CHECKIN_MEASURES_NOT_READY');
    } finally {
      await client.end();
    }
  });
});
