// Real PostgreSQL contract test for the gym-invitations migration
// (docs/current/GYM2_PLAN.md 1c): who has been asked to join a gym and has not
// answered. Storage only: no product code reads or writes the table yet, so
// every row here is written by this suite.
//
// The whole schema (scripts/lib/full-schema.mjs) is built once and copied per
// case. "Before" copies have this one table dropped, so the migration creates
// it from nothing. Disposable, local-only embedded Postgres; it NEVER connects
// to production or staging.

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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-gym-invitations-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_gym_invitations_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-gym-invitations-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs file; same pattern as the other pg suites.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const TABLE = 'pilot.gym_invitations';
const TEMPLATE_DB = 'gym_inv_template';
const NOT_READY = /GYM_INVITATIONS_NOT_READY/;

const GYM = 'org-inv-asks';
const HOME = 'org-inv-home';
const ADMIN = 'acct-inv-admin';
const COACH = 'acct-inv-coach';

type RetryOptions = { attempts?: number; delayMs?: () => number; onRetry?: (attempt: number, error: Error) => unknown };

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
let applyMigrationWithRetry: (client: Client, sql: string, options?: RetryOptions) => Promise<number>;
let describeFailure: (error: unknown) => string;
const open: Client[] = [];

async function connect(database: string): Promise<Client> {
  const client = new Client({ connectionString: `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}` });
  await client.connect();
  open.push(client);
  return client;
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

async function seed(client: Client) {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active'), ($2, $2, 'active')`,
    [GYM, HOME],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'organization_admin', $2, 'microsoft'), ($3, 'coach', $4, 'microsoft')`,
    [ADMIN, GYM, COACH, HOME],
  );
}

/** A copy of the whole seeded schema; `migrated: false` drops this migration's table first. */
async function database(name: string, { migrated = true } = {}): Promise<Client> {
  const admin = await connect('postgres');
  await admin.query(`create database ${name} template ${TEMPLATE_DB}`);
  const client = await connect(name);
  if (!migrated) await client.query(`drop table ${TABLE}; drop function pilot.gym_invitation_settled() cascade`);
  return client;
}

function ask(client: Client, { gym = GYM, login = COACH, email = 'coach@example.test', role = 'coach', by = ADMIN as string | null } = {}) {
  return client.query(
    `insert into ${TABLE} (organization_id, account_id, invited_email, role, invited_by_account_id) values ($1, $2, $3, $4, $5)`,
    [gym, login, email, role, by],
  );
}

const asked = async (client: Client) =>
  (await client.query(`select organization_id, account_id, role, invited_by_account_id from ${TABLE} order by organization_id, account_id`)).rows;

const tableExists = async (client: Client) =>
  (await client.query(`select to_regclass('${TABLE}') is not null as there`)).rows[0].there as boolean;

/** Everything the catalog holds about the table, with object ids, so a rebuilt object shows as a change. */
async function catalog(client: Client) {
  const result = await client.query(
    `select t.oid::text as table_oid, t.relfilenode::text, obj_description(t.oid) as comment, t.relacl::text, t.relrowsecurity,
            (select jsonb_agg(jsonb_build_array(a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
                                                pg_get_expr(d.adbin, d.adrelid), col_description(t.oid, a.attnum)) order by a.attnum)
               from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
              where a.attrelid = t.oid and a.attnum > 0) as columns,
            (select jsonb_agg(jsonb_build_array(c.oid::text, c.conname, pg_get_constraintdef(c.oid)) order by c.conname)
               from pg_constraint c where c.conrelid = t.oid and c.contype in ('p', 'f', 'c', 'u')) as constraints,
            (select jsonb_agg(jsonb_build_array(i.indexrelid::text, pg_get_indexdef(i.indexrelid)) order by i.indexrelid::text)
               from pg_index i where i.indrelid = t.oid) as indexes
       from pg_class t where t.oid = to_regclass($1)`,
    [TABLE],
  );
  return result.rows[0];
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
  const applyFullSchema = fullSchema.applyFullSchema as (client: Client, opts: { infraDir: string }) => Promise<unknown>;
  const runner = await nativeDynamicImport(pathToFileURL(MIGRATION_RUNNER_PATH).href);
  applyMigrationTransaction = runner.applyMigrationTransaction as typeof applyMigrationTransaction;
  applyMigrationWithRetry = runner.applyMigrationWithRetry as typeof applyMigrationWithRetry;
  describeFailure = runner.describeFailure as typeof describeFailure;

  await (await connect('postgres')).query(`create database ${TEMPLATE_DB}`);
  const template = await connect(TEMPLATE_DB);
  await applyFullSchema(template, { infraDir: INFRA_DIR });
  await seed(template);
  await template.end();
});

afterEach(async () => {
  await Promise.all(open.splice(0).map((client) => client.end().catch(() => {})));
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

describe('the migration', () => {
  test('the runner creates it from nothing, and a second apply changes nothing and keeps the rows', async () => {
    const client = await database('gym_inv_twice', { migrated: false });
    expect(await tableExists(client)).toBe(false);
    await applyMigrationTransaction(client, migrationSql);
    await ask(client);
    const before = { catalog: await catalog(client), rows: (await client.query(`select * from ${TABLE}`)).rows };
    expect(before.rows).toHaveLength(1);

    await applyMigrationTransaction(client, migrationSql);
    expect({ catalog: await catalog(client), rows: (await client.query(`select * from ${TABLE}`)).rows }).toEqual(before);
  });

  test('the whole schema, applied in release order, has it as the runner wants it', async () => {
    const client = await database('gym_inv_full');
    expect(await tableExists(client)).toBe(true);
    await client.query('set search_path to pilot, public');
    await applyMigrationTransaction(client, migrationSql);
  });

  test('refuses by name when the logins are absent', async () => {
    const client = await database('gym_inv_without', { migrated: false });
    await client.query('drop table pilot.accounts cascade');
    await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(NOT_READY);
    expect(await tableExists(client)).toBe(false);
  });
});

describe('what a row can be', () => {
  test('one gym has one open question to one login; another gym may ask the same login', async () => {
    const client = await database('gym_inv_one');
    await ask(client);
    await expect(ask(client, { role: 'staff' })).rejects.toThrow(/pilot_gym_invitations_pkey/);
    await ask(client, { gym: HOME, by: null });
    expect(await asked(client)).toHaveLength(2);
  });

  test('never an athlete, an owner, an address not in lower case, or a gym or a login that is not there', async () => {
    const client = await database('gym_inv_roles');
    for (const role of ['athlete', 'platform_owner', 'admin', 'Coach', '']) {
      await expect(ask(client, { role })).rejects.toThrow(/pilot_gym_invitations_role_check/);
    }
    for (const email of ['', 'Coach@example.test']) {
      await expect(ask(client, { email })).rejects.toThrow(/pilot_gym_invitations_email_check/);
    }
    await expect(ask(client, { gym: 'org-inv-missing' })).rejects.toThrow(/pilot_gym_invitations_organization_fk/);
    await expect(ask(client, { login: 'acct-inv-missing' })).rejects.toThrow(/pilot_gym_invitations_account_fk/);
    await expect(ask(client, { by: 'acct-inv-missing' })).rejects.toThrow(/pilot_gym_invitations_invited_by_fk/);
    expect(await asked(client)).toEqual([]);
    for (const role of ['organization_admin', 'board', 'coach', 'staff', 'volunteer', 'parent']) {
      await ask(client, { role });
      await client.query(`delete from ${TABLE}`);
    }
  });

  test('any write of the person\'s membership in that gym closes it, whoever writes; no other question, and the write itself stands', async () => {
    const client = await database('gym_inv_settled');
    const seat = (sql: string) => client.query(sql, [COACH, GYM]);
    for (const write of [
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
      'update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2',
      'update pilot.organization_memberships set active_flag = true, updated_at = now() where account_id = $1 and organization_id = $2',
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'staff', false)
       on conflict (account_id, organization_id) do update set role = excluded.role, active_flag = excluded.active_flag`,
    ]) {
      await client.query(`delete from ${TABLE}`);
      await ask(client);
      await ask(client, { gym: HOME, by: null });
      await ask(client, { login: ADMIN, email: 'admin@example.test' });
      expect((await seat(write)).rowCount).toBe(1);
      expect((await asked(client)).map((row) => [row.organization_id, row.account_id])).toEqual([[GYM, ADMIN], [HOME, COACH]]);
    }
    expect((await client.query('select role, active_flag from pilot.organization_memberships where account_id = $1', [COACH])).rows).toEqual([{ role: 'staff', active_flag: false }]);
  });

  test('a changed function is put right by a re-run', async () => {
    const client = await database('gym_inv_function');
    await client.query(`create or replace function pilot.gym_invitation_settled() returns trigger language plpgsql as $$ begin return null; end; $$`);
    await applyMigrationTransaction(client, migrationSql);
    await ask(client);
    await client.query(`insert into pilot.organization_memberships (account_id, organization_id, role) values ($1, $2, 'coach')`, [COACH, GYM]);
    expect(await asked(client)).toEqual([]);
  });

  test('it goes with its login and with its gym, and outlives the admin who asked', async () => {
    const client = await database('gym_inv_gone');
    await ask(client);
    await client.query('delete from pilot.accounts where account_id = $1', [ADMIN]);
    expect(await asked(client)).toEqual([{ organization_id: GYM, account_id: COACH, role: 'coach', invited_by_account_id: null }]);
    await ask(client, { gym: HOME, by: null });
    await client.query('delete from pilot.organizations where organization_id = $1', [GYM]);
    expect((await asked(client)).map((row) => row.organization_id)).toEqual([HOME]);
    await client.query('delete from pilot.accounts where account_id = $1', [COACH]);
    expect(await asked(client)).toEqual([]);
  });
});

describe('the runner', () => {
  test('refuses a database the migration never reached', async () => {
    const client = await database('gym_inv_gate', { migrated: false });
    await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
      'GYM_INVITATIONS_NOT_READY: columns_ready, pkey_ready, email_check_ready, role_check_ready, organization_fk_ready, account_fk_ready, invited_by_fk_ready, constraint_count_ready, account_index_ready, trigger_ready, function_ready',
    );
  });

  test('refuses a same-named table or index of another shape, naming what is wrong', async () => {
    const client = await database('gym_inv_drift');
    const key = (name: string) => `alter table ${TABLE} drop constraint pilot_gym_invitations_${name}`;
    const add = (name: string, body: string) => `${key(name)}, add constraint pilot_gym_invitations_${name} ${body}`;
    const index = 'idx_gym_invitations_by_account';
    for (const [drift, named] of [
      [`alter table ${TABLE} add column note text`, 'columns_ready'],
      [`alter table ${TABLE} alter column invited_at drop not null`, 'columns_ready'],
      [add('pkey', 'primary key (organization_id, account_id, role)'), 'pkey_ready'],
      [add('email_check', "check (invited_email <> '')"), 'email_check_ready'],
      [add('role_check', "check (role in ('coach', 'athlete'))"), 'role_check_ready'],
      [add('organization_fk', 'foreign key (organization_id) references pilot.organizations(organization_id)'), 'organization_fk_ready'],
      // The shape that would hold up the purge of a login.
      [add('account_fk', 'foreign key (account_id) references pilot.accounts(account_id)'), 'account_fk_ready'],
      [add('invited_by_fk', 'foreign key (invited_by_account_id) references pilot.accounts(account_id) on delete cascade'), 'invited_by_fk_ready'],
      [`alter table ${TABLE} add constraint stray check (role <> 'z')`, 'constraint_count_ready'],
      [`drop index pilot.${index}; create index ${index} on ${TABLE}(role)`, 'account_index_ready'],
      ['alter table pilot.organization_memberships disable trigger trg_gym_invitation_settled', 'trigger_ready'],
      [`drop trigger trg_gym_invitation_settled on pilot.organization_memberships;
        create trigger trg_gym_invitation_settled after insert on pilot.organization_memberships for each row execute function pilot.gym_invitation_settled()`, 'trigger_ready'],
    ]) {
      await client.query(drift);
      // The real file, re-run: it repairs none of these, so readiness has to refuse.
      const error = await applyMigrationTransaction(client, migrationSql).then(() => null, (caught: Error) => caught);
      expect(error?.message).toMatch(NOT_READY);
      expect(error?.message.split(': ')[1]).toBe(named);
      // Back to the real shape for the next drift.
      await client.query(`drop table ${TABLE}; drop function pilot.gym_invitation_settled() cascade`);
      await applyMigrationTransaction(client, migrationSql);
    }
  });
});

describe('locks', () => {
  test('a first apply gives way at once to busy logins, applies nothing, and the retry applies', async () => {
    const client = await database('gym_inv_busy', { migrated: false });
    const writer = await connect('gym_inv_busy');
    await writer.query('begin');
    await writer.query('lock table pilot.accounts in row exclusive mode');
    const busy: string[] = [];
    const attempts = await applyMigrationWithRetry(client, migrationSql, {
      delayMs: () => 50,
      onRetry: async (_attempt, error) => {
        busy.push(error.message);
        expect(await tableExists(client)).toBe(false);
        // Nothing is still held on the gyms: a write there goes straight through.
        await writer.query('update pilot.organizations set updated_at = updated_at where organization_id = $1', [GYM]);
        await writer.query('commit');
      },
    });
    expect(attempts).toBe(2);
    expect(busy).toEqual(['could not obtain lock on relation "pilot.accounts"']);
    expect(await tableExists(client)).toBe(true);
  });

  test('so it does to busy memberships, which only the trigger needs', async () => {
    const client = await database('gym_inv_busy_seats', { migrated: false });
    const writer = await connect('gym_inv_busy_seats');
    await writer.query('begin');
    await writer.query('lock table pilot.organization_memberships in row exclusive mode');
    await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow('could not obtain lock on relation "pilot.organization_memberships"');
    expect(await tableExists(client)).toBe(false);
    await writer.query('commit');
    await applyMigrationTransaction(client, migrationSql);
  });

  test('gives up with nothing applied after the last attempt, and does not retry another failure', async () => {
    const client = await database('gym_inv_held', { migrated: false });
    const writer = await connect('gym_inv_held');
    await writer.query('begin');
    await writer.query('lock table pilot.accounts in row exclusive mode');
    await expect(applyMigrationWithRetry(client, migrationSql, { attempts: 2, delayMs: () => 10 })).rejects.toThrow(
      'GYM_INVITATIONS_LOCK_BUSY: a lock was still held after 2 attempts (SQLSTATE 55P03); nothing was applied, re-run in a quiet window',
    );
    expect(await tableExists(client)).toBe(false);
    const onRetry = jest.fn();
    await expect(applyMigrationWithRetry(client, 'select 1', { onRetry })).rejects.toThrow(NOT_READY);
    expect(onRetry).not.toHaveBeenCalled();
  });

  test('a re-run waits for no open write to the table or to the three it is tied to, and every wait is bounded', async () => {
    const client = await database('gym_inv_rerun');
    const writer = await connect('gym_inv_rerun');
    await writer.query('begin');
    await ask(writer);
    await writer.query('update pilot.accounts set updated_at = updated_at where account_id = $1', [COACH]);
    await writer.query('update pilot.organizations set updated_at = updated_at where organization_id = $1', [GYM]);
    await writer.query(`insert into pilot.organization_memberships (account_id, organization_id, role) values ($1, $2, 'coach')`, [COACH, HOME]);
    // One attempt; a wait would end in 55P03 after the runner's 10 s.
    await applyMigrationTransaction(client, migrationSql);
    await writer.query('commit');

    await client.query('create table public.seen (lock_timeout text, statement_timeout text)');
    await applyMigrationTransaction(client, "insert into public.seen values (current_setting('lock_timeout'), current_setting('statement_timeout'))");
    expect((await client.query('select * from public.seen')).rows).toEqual([{ lock_timeout: '10s', statement_timeout: '30s' }]);
  });
});

describe('what the runner prints', () => {
  const FAIL = 'PILOT GYM INVITATIONS MIGRATION FAIL';
  const at = (name: string) => `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${name}`;

  /** The runner as the workflow starts it: its own process, given only the environment. */
  async function runCli(connectionString: string, expectedDatabase: string): Promise<{ code: number | null; output: string }> {
    const child = spawn(process.execPath, [MIGRATION_RUNNER_PATH], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PPBF_POSTGRES_DISABLE_SSL: 'true',
        AZURE_POSTGRES_CONNECTION_STRING: connectionString,
        PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
        PPBF_EXPECTED_POSTGRES_DATABASE: expectedDatabase,
      },
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    const code = await new Promise<number | null>((resolve) => { child.once('close', resolve); });
    return { code, output };
  }

  test('it applies from the command line, and a refusal or a failed connect prints fixed words only', async () => {
    const client = await database('gym_inv_cli', { migrated: false });
    const applied = await runCli(at('gym_inv_cli'), 'gym_inv_cli');
    expect(applied.output).toContain('PILOT GYM INVITATIONS MIGRATION PASS');
    expect(applied.code).toBe(0);
    expect(await tableExists(client)).toBe(true);

    expect(await runCli(at('gym_inv_absent'), 'gym_inv_absent')).toEqual({
      code: 1, output: `${FAIL}\nGYM_INVITATIONS_CONNECT_FAILED (SQLSTATE 3D000)\n`,
    });
    expect(await runCli(at('gym_inv_cli'), 'another_database')).toEqual({ code: 1, output: `${FAIL}\nPOSTGRES_TARGET_MISMATCH\n` });
    expect(await runCli('', 'postgres')).toEqual({ code: 1, output: `${FAIL}\nMISSING_AZURE_POSTGRES_CONNECTION_STRING\n` });

    const bare = await database('gym_inv_cli_bare', { migrated: false });
    await bare.query('drop table pilot.accounts cascade');
    expect(await runCli(at('gym_inv_cli_bare'), 'gym_inv_cli_bare')).toEqual({
      code: 1,
      output: `${FAIL}\nGYM_INVITATIONS_NOT_READY: pilot.organizations, pilot.accounts or pilot.organization_memberships does not exist -- apply the base schema first\n`,
    });
  });

  test('a failure this runner did not word is never printed in its own words', () => {
    const withCode = (code: unknown) => Object.assign(new Error('postgres://user:secret@host/db refused'), { code });
    expect(describeFailure(withCode('42501'))).toBe('GYM_INVITATIONS_APPLY_FAILED (SQLSTATE 42501)');
    for (const code of ['EPIPE', '42501 secret', 42501, undefined]) {
      expect(describeFailure(withCode(code))).toBe('GYM_INVITATIONS_APPLY_FAILED (no SQLSTATE)');
    }
    expect(describeFailure('postgres://user:secret@host/db')).toBe('GYM_INVITATIONS_APPLY_FAILED (no SQLSTATE)');
  });
});
