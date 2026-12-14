// Real PostgreSQL-backed test for the earned-choices migration (lane FLOORCARD,
// FC-2a; plan docs/current/FLOORCARD_PLAN.md section 3). Nothing is mocked: the
// migration SQL is applied through the runner's applyMigrationTransaction (not
// its run(), which only adds the operator's target check), so its readiness
// check and its lock timeout run against a real Postgres. The store that reads
// and writes these tables is FC-2b, with its own suite.
//
// It NEVER connects to production or staging: an embedded server on a free
// local port, in a throwaway data directory.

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

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-earned-choices-migration-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_earned_choices_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-earned-choices-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-earnedch';
const OTHER_ORG = 'org-earnedch-elsewhere';
const COACH = 'acct-earnedch-coach';
const ATHLETE = 'ath-earnedch-one';
const OTHER_ATHLETE = 'ath-earnedch-two';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;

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

/** The full schema, two gyms, a coach and two athletes in the first. */
async function freshDatabase(name: string, { preMigration = false } = {}): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  for (const org of [ORG, OTHER_ORG]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id, login_email)
     values ($1, 'coach', $2, 'magic_link', null, null) on conflict do nothing`,
    [COACH, ORG],
  );
  for (const athlete of [ATHLETE, OTHER_ATHLETE]) {
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
         emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Earned Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
      [ORG, athlete, COACH],
    );
  }

  if (preMigration) {
    await client.query('drop table if exists pilot.athlete_earned_item_display cascade');
    await client.query('drop table if exists pilot.athlete_earned_choices cascade');
  } else {
    // Idempotent: a no-op once the workflow's `all` list carries it.
    await applyMigrationTransaction(client, migrationSql);
  }
  return client;
}

async function choiceRows(client: Client) {
  const { rows } = await client.query(
    `select organization_id, athlete_id, finish, pinned_goal_id
       from pilot.athlete_earned_choices order by organization_id, athlete_id`,
  );
  return rows;
}

async function displayRows(client: Client) {
  const { rows } = await client.query(
    `select organization_id, athlete_id, item_kind, item_key, on_display
       from pilot.athlete_earned_item_display order by organization_id, athlete_id, item_kind, item_key`,
  );
  return rows;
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

  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
  const runnerModule = await nativeDynamicImport(pathToFileURL(MIGRATION_RUNNER_PATH).href);
  applyMigrationTransaction = runnerModule.applyMigrationTransaction as (client: Client, sql: string) => Promise<void>;
});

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

describe('earned choices migration', () => {
  test('creates both tables from nothing, passes readiness, and a re-apply keeps every choice', async () => {
    const client = await freshDatabase('earnedch_fresh', { preMigration: true });
    try {
      const before = await client.query(
        `select to_regclass('pilot.athlete_earned_choices') as a, to_regclass('pilot.athlete_earned_item_display') as b`,
      );
      expect(before.rows[0]).toEqual({ a: null, b: null });

      await applyMigrationTransaction(client, migrationSql);
      await client.query(
        `insert into pilot.athlete_earned_choices (organization_id, athlete_id, finish, pinned_goal_id)
         values ($1, $2, 'canvas', 'goal-1')`,
        [ORG, ATHLETE],
      );
      await client.query(
        `insert into pilot.athlete_earned_item_display (organization_id, athlete_id, item_kind, item_key, on_display)
         values ($1, $2, 'session_seal', '5', false), ($1, $2, 'milestone', 'consistency.first_session', true)`,
        [ORG, ATHLETE],
      );
      await applyMigrationTransaction(client, migrationSql);

      expect(await choiceRows(client)).toEqual([
        { organization_id: ORG, athlete_id: ATHLETE, finish: 'canvas', pinned_goal_id: 'goal-1' },
      ]);
      expect(await displayRows(client)).toEqual([
        { organization_id: ORG, athlete_id: ATHLETE, item_kind: 'milestone', item_key: 'consistency.first_session', on_display: true },
        { organization_id: ORG, athlete_id: ATHLETE, item_kind: 'session_seal', item_key: '5', on_display: false },
      ]);
    } finally {
      await client.end();
    }
  });

  test('a row given only the athlete takes the defaults: the starting finish and no pin', async () => {
    const client = await freshDatabase('earnedch_default');
    try {
      await client.query(
        'insert into pilot.athlete_earned_choices (organization_id, athlete_id) values ($1, $2)',
        [ORG, ATHLETE],
      );
      expect(await choiceRows(client)).toEqual([
        { organization_id: ORG, athlete_id: ATHLETE, finish: 'plank', pinned_goal_id: null },
      ]);
    } finally {
      await client.end();
    }
  });

  test('the readiness check refuses a database the migration never reached', async () => {
    const client = await freshDatabase('earnedch_unreached', { preMigration: true });
    try {
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        'EARNED_CHOICES_NOT_READY: choices_ready, item_display_ready, choices_pkey_ready, finish_check_ready, '
        + 'pinned_goal_check_ready, item_display_pkey_ready, item_kind_check_ready, item_key_check_ready, '
        + 'choices_columns_ready, item_display_columns_ready',
      );
    } finally {
      await client.end();
    }
  });

  test.each([
    ['athlete_earned_choices', 'choices_ready'],
    ['athlete_earned_item_display', 'item_display_ready'],
  ])('the readiness check refuses a same-named %s whose rows would outlive a purged athlete', async (table, ready) => {
    const client = await freshDatabase(`earnedch_nocascade_${ready}`);
    try {
      await client.query(`
        alter table pilot.${table} drop constraint pilot_${table}_athlete_fk;
        alter table pilot.${table} add constraint pilot_${table}_athlete_fk
          foreign key (organization_id, athlete_id) references pilot.athletes (organization_id, athlete_id);
      `);
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(`EARNED_CHOICES_NOT_READY: ${ready}`);
    } finally {
      await client.end();
    }
  });

  test('the readiness check refuses a cascading foreign key to a table other than pilot.athletes', async () => {
    const client = await freshDatabase('earnedch_lookalike_target');
    try {
      await client.query(`
        create table pilot.athletes_lookalike (
          organization_id text not null, athlete_id text not null, primary key (organization_id, athlete_id)
        );
        alter table pilot.athlete_earned_choices drop constraint pilot_athlete_earned_choices_athlete_fk;
        alter table pilot.athlete_earned_choices add constraint pilot_athlete_earned_choices_athlete_fk
          foreign key (organization_id, athlete_id) references pilot.athletes_lookalike (organization_id, athlete_id) on delete cascade;
        alter table pilot.athlete_earned_item_display drop constraint pilot_athlete_earned_item_display_athlete_fk;
        alter table pilot.athlete_earned_item_display add constraint pilot_athlete_earned_item_display_athlete_fk
          foreign key (organization_id, athlete_id) references pilot.athletes_lookalike (organization_id, athlete_id) on delete cascade;
      `);
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(
        'EARNED_CHOICES_NOT_READY: choices_ready, item_display_ready',
      );
    } finally {
      await client.end();
    }
  });

  test('the readiness check reads each CHECK in full: a same-named looser one is refused', async () => {
    const client = await freshDatabase('earnedch_loose_checks');
    try {
      for (const [table, name] of [
        ['athlete_earned_choices', 'pilot_athlete_earned_choices_finish_check'],
        ['athlete_earned_choices', 'pilot_athlete_earned_choices_pinned_goal_check'],
        ['athlete_earned_item_display', 'pilot_athlete_earned_item_display_kind_check'],
        ['athlete_earned_item_display', 'pilot_athlete_earned_item_display_key_check'],
      ]) {
        await client.query(`alter table pilot.${table} drop constraint ${name}`);
        await client.query(`alter table pilot.${table} add constraint ${name} check (organization_id <> '')`);
      }
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(
        'EARNED_CHOICES_NOT_READY: finish_check_ready, pinned_goal_check_ready, item_kind_check_ready, item_key_check_ready',
      );
    } finally {
      await client.end();
    }
  });

  test.each([
    [
      'dropped',
      `alter table pilot.athlete_earned_choices drop constraint pilot_athlete_earned_choices_pkey;
       alter table pilot.athlete_earned_item_display drop constraint pilot_athlete_earned_item_display_pkey;`,
      'choices_pkey_ready, item_display_pkey_ready',
    ],
    [
      'narrowed to leave out the kind, so a milestone and a goal with one key would collide',
      `alter table pilot.athlete_earned_item_display drop constraint pilot_athlete_earned_item_display_pkey;
       alter table pilot.athlete_earned_item_display add constraint pilot_athlete_earned_item_display_pkey
         primary key (organization_id, athlete_id, item_key);`,
      'item_display_pkey_ready',
    ],
  ])('the readiness check refuses a primary key that was %s', async (_label, sql, missing) => {
    const client = await freshDatabase('earnedch_pkey');
    try {
      await client.query(sql);
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(`EARNED_CHOICES_NOT_READY: ${missing}`);
    } finally {
      await client.end();
    }
  });

  test('the readiness check refuses a table with a column the migration does not add', async () => {
    const client = await freshDatabase('earnedch_extra_column');
    try {
      await client.query('alter table pilot.athlete_earned_choices add column points integer');
      await client.query('alter table pilot.athlete_earned_item_display add column score integer');
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(
        'EARNED_CHOICES_NOT_READY: choices_columns_ready, item_display_columns_ready',
      );
    } finally {
      await client.end();
    }
  });

  test('a re-run puts back a closed list that was dropped', async () => {
    const client = await freshDatabase('earnedch_reconcile');
    try {
      await client.query('alter table pilot.athlete_earned_choices drop constraint pilot_athlete_earned_choices_finish_check');
      await client.query('alter table pilot.athlete_earned_item_display drop constraint pilot_athlete_earned_item_display_kind_check');
      await applyMigrationTransaction(client, migrationSql);
      await expect(client.query(
        `insert into pilot.athlete_earned_choices (organization_id, athlete_id, finish) values ($1, $2, 'gold')`,
        [ORG, ATHLETE],
      )).rejects.toMatchObject({ code: '23514', constraint: 'pilot_athlete_earned_choices_finish_check' });
    } finally {
      await client.end();
    }
  });

  test.each([
    ['a finish off the list', `insert into pilot.athlete_earned_choices (organization_id, athlete_id, finish) values ($1, $2, 'gold')`, 'pilot_athlete_earned_choices_finish_check'],
    ['an empty pinned goal', `insert into pilot.athlete_earned_choices (organization_id, athlete_id, pinned_goal_id) values ($1, $2, '')`, 'pilot_athlete_earned_choices_pinned_goal_check'],
    ['an item kind off the list', `insert into pilot.athlete_earned_item_display (organization_id, athlete_id, item_kind, item_key, on_display) values ($1, $2, 'points', '5', true)`, 'pilot_athlete_earned_item_display_kind_check'],
    ['a seal key that is not a session count', `insert into pilot.athlete_earned_item_display (organization_id, athlete_id, item_kind, item_key, on_display) values ($1, $2, 'session_seal', 'five', true)`, 'pilot_athlete_earned_item_display_key_check'],
    ['a seal key of zero', `insert into pilot.athlete_earned_item_display (organization_id, athlete_id, item_kind, item_key, on_display) values ($1, $2, 'session_seal', '0', true)`, 'pilot_athlete_earned_item_display_key_check'],
    ['an empty item key', `insert into pilot.athlete_earned_item_display (organization_id, athlete_id, item_kind, item_key, on_display) values ($1, $2, 'milestone', '', true)`, 'pilot_athlete_earned_item_display_key_check'],
  ])('the database refuses %s, by its own CHECK', async (_label, sql, constraint) => {
    const client = await freshDatabase('earnedch_check');
    try {
      await expect(client.query(sql, [ORG, ATHLETE])).rejects.toMatchObject({ code: '23514', constraint });
      expect(await choiceRows(client)).toEqual([]);
      expect(await displayRows(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('a pinned goal id and an item key may be 200 characters, and no longer', async () => {
    const client = await freshDatabase('earnedch_caps');
    try {
      await client.query(
        'insert into pilot.athlete_earned_choices (organization_id, athlete_id, pinned_goal_id) values ($1, $2, $3)',
        [ORG, ATHLETE, 'g'.repeat(200)],
      );
      await client.query(
        `insert into pilot.athlete_earned_item_display (organization_id, athlete_id, item_kind, item_key, on_display)
         values ($1, $2, 'goal', $3, true)`,
        [ORG, ATHLETE, 'k'.repeat(200)],
      );
      await expect(client.query(
        'insert into pilot.athlete_earned_choices (organization_id, athlete_id, pinned_goal_id) values ($1, $2, $3)',
        [ORG, OTHER_ATHLETE, 'g'.repeat(201)],
      )).rejects.toMatchObject({ code: '23514', constraint: 'pilot_athlete_earned_choices_pinned_goal_check' });
      await expect(client.query(
        `insert into pilot.athlete_earned_item_display (organization_id, athlete_id, item_kind, item_key, on_display)
         values ($1, $2, 'goal', $3, true)`,
        [ORG, ATHLETE, 'k'.repeat(201)],
      )).rejects.toMatchObject({ code: '23514', constraint: 'pilot_athlete_earned_item_display_key_check' });
    } finally {
      await client.end();
    }
  });

  test('a choice for an athlete of another gym is refused: the gym and the athlete go together', async () => {
    const client = await freshDatabase('earnedch_crossgym');
    try {
      await expect(client.query(
        'insert into pilot.athlete_earned_choices (organization_id, athlete_id) values ($1, $2)',
        [OTHER_ORG, ATHLETE],
      )).rejects.toMatchObject({ code: '23503', constraint: 'pilot_athlete_earned_choices_athlete_fk' });
      await expect(client.query(
        `insert into pilot.athlete_earned_item_display (organization_id, athlete_id, item_kind, item_key, on_display)
         values ($1, $2, 'goal', 'goal-1', true)`,
        [OTHER_ORG, ATHLETE],
      )).rejects.toMatchObject({ code: '23503', constraint: 'pilot_athlete_earned_item_display_athlete_fk' });
    } finally {
      await client.end();
    }
  });

  test('a purged athlete takes their choices with them; another athlete keeps theirs', async () => {
    const client = await freshDatabase('earnedch_cascade');
    try {
      for (const athlete of [ATHLETE, OTHER_ATHLETE]) {
        await client.query(
          `insert into pilot.athlete_earned_choices (organization_id, athlete_id, finish) values ($1, $2, 'hide')`,
          [ORG, athlete],
        );
        await client.query(
          `insert into pilot.athlete_earned_item_display (organization_id, athlete_id, item_kind, item_key, on_display)
           values ($1, $2, 'recognition', 'rec-1', true)`,
          [ORG, athlete],
        );
      }
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);

      expect(await choiceRows(client)).toEqual([
        { organization_id: ORG, athlete_id: OTHER_ATHLETE, finish: 'hide', pinned_goal_id: null },
      ]);
      expect(await displayRows(client)).toEqual([
        { organization_id: ORG, athlete_id: OTHER_ATHLETE, item_kind: 'recognition', item_key: 'rec-1', on_display: true },
      ]);
    } finally {
      await client.end();
    }
  });

  test('there is no points, score, rank, level or count column: the columns are exactly these', async () => {
    const client = await freshDatabase('earnedch_columns');
    try {
      const { rows } = await client.query(
        `select table_name, column_name from information_schema.columns
          where table_schema = 'pilot' and table_name in ('athlete_earned_choices', 'athlete_earned_item_display')
          order by table_name, ordinal_position`,
      );
      expect(rows.map((row) => `${row.table_name}.${row.column_name}`)).toEqual([
        'athlete_earned_choices.organization_id',
        'athlete_earned_choices.athlete_id',
        'athlete_earned_choices.finish',
        'athlete_earned_choices.pinned_goal_id',
        'athlete_earned_choices.updated_at',
        'athlete_earned_item_display.organization_id',
        'athlete_earned_item_display.athlete_id',
        'athlete_earned_item_display.item_kind',
        'athlete_earned_item_display.item_key',
        'athlete_earned_item_display.on_display',
        'athlete_earned_item_display.updated_at',
      ]);
    } finally {
      await client.end();
    }
  });

  test('the first apply gives up after the lock timeout behind a held lock on pilot.athletes, and creates nothing', async () => {
    const client = await freshDatabase('earnedch_locktimeout', { preMigration: true });
    const holder = new Client({ connectionString: connectionStringFor('earnedch_locktimeout') });
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('lock table pilot.athletes in access exclusive mode');

      const started = Date.now();
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toMatchObject({ code: '55P03' });
      const waited = Date.now() - started;
      // Bounded by the runner's set local lock_timeout = '10s', not by the holder.
      expect(waited).toBeGreaterThanOrEqual(9_000);
      expect(waited).toBeLessThan(15_000);

      await holder.query('rollback');
      const after = await client.query(
        `select to_regclass('pilot.athlete_earned_choices') as a, to_regclass('pilot.athlete_earned_item_display') as b`,
      );
      expect(after.rows[0]).toEqual({ a: null, b: null });
      // The lock setting was local to the failed transaction.
      expect((await client.query('show lock_timeout')).rows[0].lock_timeout).toBe('0');
    } finally {
      await holder.end().catch(() => {});
      await client.end();
    }
  });
  test('a re-run takes no table lock, and the lock timeout does not outlive a committed apply', async () => {
    const client = await freshDatabase('earnedch_rerun_locks');
    try {
      // Every release re-runs the `all` list, so a re-run must not queue behind
      // anything: it holds no lock on any pilot table once the file has run.
      await client.query('BEGIN');
      try {
        await client.query(migrationSql);
        const held = await client.query(
          `select c.relname, l.mode from pg_locks l join pg_class c on c.oid = l.relation
            where l.pid = pg_backend_pid() and c.relnamespace = 'pilot'::regnamespace
            order by 1, 2`,
        );
        expect(held.rows).toEqual([]);
      } finally {
        await client.query('ROLLBACK');
      }

      // A committed apply through the runner: its lock timeout was set local
      // to that transaction, so the session is back at no timeout.
      await applyMigrationTransaction(client, migrationSql);
      expect((await client.query('show lock_timeout')).rows[0].lock_timeout).toBe('0');
    } finally {
      await client.end();
    }
  });
});
