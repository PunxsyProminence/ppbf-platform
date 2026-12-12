// Real PostgreSQL-backed test for the barrier-report-handled-marks migration
// (lane COACHNEED-1, PR b; review finding 23B-F5; Overwatch A on #2602 and GO
// on #2629: who and when only, one current mark per report, gym-wide, a
// take-back keeps the row, only a barrier report can be marked). The runner's
// exported applyMigrationTransaction (what its run() calls) is driven here, so
// the real migration and the readiness check run against a real Postgres.
// Shaped on reachedOutMarksMigration.pg.test.ts.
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

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-barrier-handled-marks-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_barrier_report_handled_marks_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-barrier-report-handled-marks-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-barrierhandled';
const OTHER_ORG_ID = 'org-barrierhandled-elsewhere';
const COACH_ID = 'acct-barrierhandled-coach';
const LEAVER_ID = 'acct-barrierhandled-leaver';
const GUARDIAN_ID = 'acct-barrierhandled-guardian';
const T = 'pilot.barrier_report_handled_marks';

/** The reports on file: two barrier reports about 'ada', one about 'ben', a non-barrier note about 'ada', and one in the other gym. */
const REPORTS = {
  adaHome: { org: ORG_ID, noteId: '11111111-1111-4111-8111-111111111111', athleteId: 'ada', noteType: 'home_barrier' },
  adaRide: { org: ORG_ID, noteId: '22222222-2222-4222-8222-222222222222', athleteId: 'ada', noteType: 'transportation_barrier' },
  benHome: { org: ORG_ID, noteId: '33333333-3333-4333-8333-333333333333', athleteId: 'ben', noteType: 'home_barrier' },
  adaNote: { org: ORG_ID, noteId: '44444444-4444-4444-8444-444444444444', athleteId: 'ada', noteType: 'coach_observation' },
  otherAda: { org: OTHER_ORG_ID, noteId: '55555555-5555-4555-8555-555555555555', athleteId: 'ada', noteType: 'home_barrier' },
} as const;
type ReportKey = keyof typeof REPORTS;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let databaseCount = 0;
let templateName: Promise<string> | null = null;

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

async function createDatabase(name: string, template?: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(template ? `create database ${name} template ${template}` : `create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/**
 * The full schema, two gyms, two coach accounts and a guardian account, two
 * athletes in the first gym and one in the other, and the reports above.
 * `runRunner: false` leaves the table as the full schema (the workflow's `all`
 * list) built it; `preMigration` drops it.
 */
async function freshDatabase({ preMigration = false, runRunner = true } = {}): Promise<{ client: Client; name: string }> {
  databaseCount += 1;
  const name = `barrierhandled_${databaseCount}`;
  const client = await createDatabase(name);
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }
  for (const [account, role] of [[COACH_ID, 'coach'], [LEAVER_ID, 'coach'], [GUARDIAN_ID, 'parent']]) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id, login_email)
       values ($1, $2, $3, 'microsoft', null, null) on conflict do nothing`,
      [account, role, ORG_ID],
    );
  }
  for (const [org, athlete] of [[ORG_ID, 'ada'], [ORG_ID, 'ben'], [OTHER_ORG_ID, 'ada']]) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
          coach_id, created_at, updated_at)
       values ($1, $2, $2, '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [org, athlete, COACH_ID],
    );
  }
  for (const report of Object.values(REPORTS)) {
    const guardian = report.noteType !== 'coach_observation';
    await client.query(
      `insert into pilot.coach_observations (organization_id, note_id, athlete_id, coach_account_id, note_type, note_text, author_role)
       values ($1, $2, $3, $4, $5, 'words of the report', $6)`,
      [report.org, report.noteId, report.athleteId, guardian ? GUARDIAN_ID : COACH_ID, report.noteType, guardian ? 'parent' : 'coach'],
    );
  }
  if (preMigration) {
    await client.query(`drop table if exists ${T} cascade`);
  } else if (runRunner) {
    await applyMigrationTransaction(client, migrationSql);
  }
  return { client, name };
}

/** A copy of one migrated database, for the readiness drifts (much faster than a fresh schema each). */
async function migratedCopy(): Promise<Client> {
  if (!templateName) {
    templateName = freshDatabase().then(async ({ client, name }) => {
      await client.end();
      return name;
    });
  }
  const template = await templateName;
  databaseCount += 1;
  return createDatabase(`barrierhandled_${databaseCount}`, template);
}

async function mark(
  client: Client,
  key: ReportKey,
  { role = 'coach', account = COACH_ID, athleteId }: { role?: string; account?: string | null; athleteId?: string } = {},
) {
  const report = REPORTS[key];
  await client.query(
    `insert into ${T} (organization_id, mark_id, note_id, athlete_id, marked_by_account_id, marked_by_role)
     values ($1, gen_random_uuid(), $2, $3, $4, $5)`,
    [report.org, report.noteId, athleteId ?? report.athleteId, account, role],
  );
}

async function takeBack(client: Client, key: ReportKey, account: string | null = COACH_ID, kind: string | null = 'taken_back') {
  const report = REPORTS[key];
  await client.query(
    `update ${T} set cleared_at = clock_timestamp(), cleared_by_account_id = $3, cleared_kind = $4
      where organization_id = $1 and note_id = $2 and cleared_at is null`,
    [report.org, report.noteId, account, kind],
  );
}

const currentCount = async (client: Client, key: ReportKey) => (await client.query(
  `select count(*)::int as n from ${T} where organization_id = $1 and note_id = $2 and cleared_at is null`,
  [REPORTS[key].org, REPORTS[key].noteId],
)).rows[0].n as number;

// Each foreign key, re-added under its own name with one thing wrong.
const FOREIGN_KEYS = [
  {
    piece: 'organization_fk_ready', name: 'barrier_report_handled_marks_organization_id_fkey',
    right: 'foreign key (organization_id) references pilot.organizations(organization_id)', onDelete: 'cascade', wrongDelete: 'no action',
    wrongColumns: 'foreign key (athlete_id) references pilot.organizations(organization_id)',
    wrongTable: 'foreign key (organization_id) references pilot.accounts(account_id)',
    wrongTarget: ['create unique index zz_target on pilot.organizations (organization_name)',
      'foreign key (organization_id) references pilot.organizations(organization_name)'],
  },
  {
    piece: 'report_fk_ready', name: 'pilot_barrier_report_handled_marks_report_fk',
    right: 'foreign key (organization_id, note_id, athlete_id) references pilot.coach_observations(organization_id, note_id, athlete_id)',
    onDelete: 'cascade', wrongDelete: 'no action',
    wrongColumns: 'foreign key (organization_id, mark_id, athlete_id) references pilot.coach_observations(organization_id, note_id, athlete_id)',
    wrongTable: 'foreign key (organization_id, note_id, athlete_id) references pilot.zz_triples(organization_id, note_id, athlete_id)',
    wrongTarget: ['create unique index zz_target on pilot.coach_observations (organization_id, note_id, note_type)',
      'foreign key (organization_id, note_id, athlete_id) references pilot.coach_observations(organization_id, note_id, note_type)'],
  },
  {
    piece: 'marked_by_fk_ready', name: 'pilot_barrier_report_handled_marks_marked_by_fk',
    right: 'foreign key (marked_by_account_id) references pilot.accounts(account_id)', onDelete: 'set null', wrongDelete: 'cascade',
    wrongColumns: 'foreign key (cleared_by_account_id) references pilot.accounts(account_id)',
    wrongTable: 'foreign key (marked_by_account_id) references pilot.organizations(organization_id)',
    wrongTarget: ['create unique index zz_target on pilot.accounts (login_email)',
      'foreign key (marked_by_account_id) references pilot.accounts(login_email)'],
  },
  {
    piece: 'cleared_by_fk_ready', name: 'pilot_barrier_report_handled_marks_cleared_by_fk',
    right: 'foreign key (cleared_by_account_id) references pilot.accounts(account_id)', onDelete: 'set null', wrongDelete: 'cascade',
    wrongColumns: 'foreign key (marked_by_account_id) references pilot.accounts(account_id)',
    wrongTable: 'foreign key (cleared_by_account_id) references pilot.organizations(organization_id)',
    wrongTarget: ['create unique index zz_target on pilot.accounts (login_email)',
      'foreign key (cleared_by_account_id) references pilot.accounts(login_email)'],
  },
];
const replaceKey = (name: string, definition: string) =>
  `alter table ${T} drop constraint ${name}, add constraint ${name} ${definition}`;
const FOREIGN_KEY_DRIFTS: Array<[string, string, string]> = FOREIGN_KEYS.flatMap((key) => [
  [key.piece, `${key.name}: on delete ${key.wrongDelete}`, replaceKey(key.name, `${key.right} on delete ${key.wrongDelete}`)],
  [key.piece, `${key.name}: on update cascade`, replaceKey(key.name, `${key.right} on delete ${key.onDelete} on update cascade`)],
  [key.piece, `${key.name}: deferrable`, replaceKey(key.name, `${key.right} on delete ${key.onDelete} deferrable`)],
  [key.piece, `${key.name}: not validated`, replaceKey(key.name, `${key.right} on delete ${key.onDelete} not valid`)],
  [key.piece, `${key.name}: from the wrong columns`, replaceKey(key.name, `${key.wrongColumns} on delete ${key.onDelete}`)],
  [key.piece, `${key.name}: to the wrong table`,
    `create table pilot.zz_triples (organization_id text, note_id uuid, athlete_id text, primary key (organization_id, note_id, athlete_id));
     ${replaceKey(key.name, `${key.wrongTable} on delete ${key.onDelete}`)}`],
  [key.piece, `${key.name}: to the wrong columns of the right table`,
    `${key.wrongTarget[0]}; ${replaceKey(key.name, `${key.wrongTarget[1]} on delete ${key.onDelete}`)}`],
]);

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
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

describe('barrier report handled marks migration', () => {
  test('the full schema (the workflow\'s `all` list) carries the table on its own, and it passes readiness', async () => {
    const { client } = await freshDatabase({ runRunner: false });
    try {
      const { rows } = await client.query(`select to_regclass('${T}') is not null as present`);
      expect(rows[0].present).toBe(true);
      await expect(applyMigrationTransaction(client, 'select 1')).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
  });

  test('creates the table from nothing, passes readiness, and a re-apply keeps the rows', async () => {
    const { client } = await freshDatabase({ preMigration: true });
    try {
      expect((await client.query(`select to_regclass('${T}') as t`)).rows[0].t).toBeNull();
      await applyMigrationTransaction(client, migrationSql);
      expect((await client.query(`select count(*)::int as n from ${T}`)).rows[0].n).toBe(0);
      await mark(client, 'adaHome');
      await applyMigrationTransaction(client, migrationSql);
      const { rows } = await client.query(`select organization_id, note_id, athlete_id, marked_by_account_id, marked_by_role from ${T}`);
      expect(rows).toEqual([{
        organization_id: ORG_ID, note_id: REPORTS.adaHome.noteId, athlete_id: 'ada', marked_by_account_id: COACH_ID, marked_by_role: 'coach',
      }]);
    } finally {
      await client.end();
    }
  });

  test('the migration refuses to run without the report index it keys to', async () => {
    const { client } = await freshDatabase({ preMigration: true });
    try {
      await client.query('drop index pilot.uq_pilot_coach_observations_org_note_athlete cascade');
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(/^BARRIER_REPORT_HANDLED_MARKS_NOT_READY/);
      expect((await client.query(`select to_regclass('${T}') is null as absent`)).rows[0].absent).toBe(true);
    } finally {
      await client.end();
    }
  });

  test('a refused readiness check rolls back everything the run did', async () => {
    const { client } = await freshDatabase();
    try {
      await client.query(`alter table ${T} add column note text`);
      await expect(applyMigrationTransaction(client, 'create table pilot.zz_barrier_handled_probe (x integer)'))
        .rejects.toThrow('BARRIER_REPORT_HANDLED_MARKS_TABLE_NOT_READY: columns_ready');
      expect((await client.query(`select to_regclass('pilot.zz_barrier_handled_probe') is null as gone`)).rows[0].gone).toBe(true);
    } finally {
      await client.end();
    }
  });

  // The COACHNEED-1 brief: the runner pins `set local search_path to pg_catalog` before its readiness read.
  test('the readiness read runs with search_path pinned to pg_catalog, and the pin ends with the transaction', async () => {
    const client = await migratedCopy();
    try {
      // A function placed ahead of pg_catalog on the session's path that would, unpinned, answer
      // the index columns wrongly and refuse a ready table.
      await client.query(`create schema zz_shadow`);
      await client.query(`create function zz_shadow.string_to_array(text, text) returns text[]
        language sql immutable as $$ select array['0']::text[] $$`);
      await client.query('set search_path to zz_shadow, pg_catalog, public');
      await expect(applyMigrationTransaction(client, 'select 1')).resolves.toBeUndefined();
      expect((await client.query('show search_path')).rows[0].search_path).toBe('zz_shadow, pg_catalog, public');
    } finally {
      await client.end();
    }
  });

  const INDEX = 'pilot.uq_barrier_report_handled_marks_current';
  const GUARD = 'trg_barrier_report_handled_marks_guard';
  const GUARD_FUNCTION = 'pilot.barrier_report_handled_marks_guard()';
  const replaceGuard = (when: string, each: string, fn: string) =>
    `drop trigger ${GUARD} on ${T}; create trigger ${GUARD} ${when} on ${T} ${each} execute function ${fn}`;
  // With no table, every piece that looks at the table fails with it.
  const NO_TABLE = [
    'table_ready', 'columns_ready', 'organization_id_ready', 'mark_id_ready', 'note_id_ready', 'athlete_id_ready',
    'marked_by_account_id_ready', 'marked_by_role_ready', 'marked_at_ready', 'cleared_at_ready', 'cleared_by_account_id_ready',
    'cleared_kind_ready', 'checks_ready', 'primary_key_ready',
    'current_mark_index_ready', 'foreign_key_count_ready', 'organization_fk_ready', 'report_fk_ready', 'marked_by_fk_ready',
    'cleared_by_fk_ready', 'guard_ready',
  ];
  // Each condition of the readiness check, drifted on its own. The refusal must name exactly the
  // pieces listed (the piece, or the 4th entry when a drift trips more), so a readiness check that
  // stops looking at any one condition turns its row red.
  test.each<[string, string, string, string[]?]>([
    ['table_ready', 'no table at all', `drop table ${T} cascade`, NO_TABLE],
    ['columns_ready', 'an extra column (a note)', `alter table ${T} add column note text`],
    ['organization_id_ready', 'organization_id with a default', `alter table ${T} alter column organization_id set default 'org-x'`],
    ['mark_id_ready', 'mark_id as text', `alter table ${T} alter column mark_id type text`],
    ['mark_id_ready', 'mark_id with a default', `alter table ${T} alter column mark_id set default gen_random_uuid()`],
    ['note_id_ready', 'note_id nullable', `alter table ${T} alter column note_id drop not null`],
    ['note_id_ready', 'note_id with a default', `alter table ${T} alter column note_id set default gen_random_uuid()`],
    ['athlete_id_ready', 'athlete_id a varchar', `alter table ${T} alter column athlete_id type varchar(200)`],
    ['marked_by_account_id_ready', 'marked_by_account_id not null (an account delete could not clear it)',
      `alter table ${T} alter column marked_by_account_id set not null`],
    ['marked_by_role_ready', 'marked_by_role with a default', `alter table ${T} alter column marked_by_role set default 'coach'`],
    ['marked_at_ready', 'marked_at with no default', `alter table ${T} alter column marked_at drop default`],
    ['marked_at_ready', 'marked_at nullable', `alter table ${T} alter column marked_at drop not null`],
    ['cleared_at_ready', 'cleared_at not null', `alter table ${T} alter column cleared_at set default now(), alter column cleared_at set not null`],
    ['cleared_by_account_id_ready', 'cleared_by_account_id with a default', `alter table ${T} alter column cleared_by_account_id set default 'x'`],
    ['cleared_kind_ready', 'cleared_kind with a default', `alter table ${T} alter column cleared_kind set default 'taken_back'`],
    ['cleared_kind_ready', 'cleared_kind as a varchar', `alter table ${T} alter column cleared_kind type varchar(20)`, ['cleared_kind_ready', 'checks_ready']],
    // Another collation leaves the CHECK's printed text as it was; only the column check sees it.
    ['cleared_kind_ready', 'cleared_kind under another collation', `alter table ${T} alter column cleared_kind type text collate "C"`],
    ['marked_by_role_ready', 'marked_by_role under another collation', `alter table ${T} alter column marked_by_role type text collate "C"`],
    ['checks_ready', 'a role list that is not the answered one',
      `alter table ${T} drop constraint pilot_barrier_report_handled_marks_role_check,
         add constraint pilot_barrier_report_handled_marks_role_check check (marked_by_role in ('coach', 'organization_admin', 'admin', 'parent'))`],
    ['checks_ready', 'the take-back rule loosened',
      `alter table ${T} drop constraint pilot_barrier_report_handled_marks_clear_check,
         add constraint pilot_barrier_report_handled_marks_clear_check check ((cleared_by_account_id is null or cleared_at is not null or marked_by_role = 'admin')
           and (cleared_at is null) = (cleared_kind is null))`],
    ['checks_ready', 'a second way for a mark to end',
      `alter table ${T} drop constraint pilot_barrier_report_handled_marks_cleared_kind_check,
         add constraint pilot_barrier_report_handled_marks_cleared_kind_check check (cleared_kind in ('taken_back', 'replaced'))`],
    ['checks_ready', 'an ended mark that need not say how',
      `alter table ${T} drop constraint pilot_barrier_report_handled_marks_clear_check,
         add constraint pilot_barrier_report_handled_marks_clear_check check (cleared_by_account_id is null or cleared_at is not null)`],
    ['checks_ready', 'a CHECK not validated',
      `alter table ${T} drop constraint pilot_barrier_report_handled_marks_clear_check,
         add constraint pilot_barrier_report_handled_marks_clear_check check ((cleared_by_account_id is null or cleared_at is not null)
           and (cleared_at is null) = (cleared_kind is null)) not valid`],
    ['checks_ready', 'a fourth CHECK', `alter table ${T} add constraint zz_extra check (marked_by_role <> '')`],
    ['primary_key_ready', 'no primary key', `alter table ${T} drop constraint barrier_report_handled_marks_pkey`],
    ['primary_key_ready', 'the primary key deferrable (an upsert could not use it)',
      `alter table ${T} drop constraint barrier_report_handled_marks_pkey, add primary key (organization_id, mark_id) deferrable`],
    ['primary_key_ready', 'the primary key on other columns',
      `alter table ${T} drop constraint barrier_report_handled_marks_pkey, add primary key (organization_id, note_id, mark_id)`],
    ['primary_key_ready', 'the primary key reversed',
      `alter table ${T} drop constraint barrier_report_handled_marks_pkey, add primary key (mark_id, organization_id)`],
    ['current_mark_index_ready', 'no current-mark index', `drop index ${INDEX}`],
    ['current_mark_index_ready', 'the index over every mark, not only current ones',
      `drop index ${INDEX}; create unique index zz_all on ${T} (organization_id, note_id)`],
    ['current_mark_index_ready', 'the index under another condition',
      `drop index ${INDEX}; create unique index zz_cond on ${T} (organization_id, note_id) where cleared_at is null and marked_by_role = 'coach'`],
    ['current_mark_index_ready', 'the index per athlete, not per report',
      `drop index ${INDEX}; create unique index zz_athlete on ${T} (organization_id, athlete_id) where cleared_at is null`],
    ['current_mark_index_ready', 'the index per coach, not gym-wide',
      `drop index ${INDEX}; create unique index zz_coach on ${T} (organization_id, note_id, marked_by_account_id) where cleared_at is null`],
    ['current_mark_index_ready', 'the index columns reversed',
      `drop index ${INDEX}; create unique index zz_rev on ${T} (note_id, organization_id) where cleared_at is null`],
    ['current_mark_index_ready', 'the index under another collation',
      `drop index ${INDEX}; create unique index zz_coll on ${T} (organization_id collate "C", note_id) where cleared_at is null`],
    ['current_mark_index_ready', 'the index on an expression',
      `drop index ${INDEX}; create unique index zz_expr on ${T} (lower(organization_id), note_id) where cleared_at is null`],
    ['current_mark_index_ready', 'a second unique index', `create unique index zz_second on ${T} (marked_by_account_id, note_id)`],
    ['current_mark_index_ready', 'the index not valid', `update pg_index set indisvalid = false where indexrelid = '${INDEX}'::regclass`],
    ['current_mark_index_ready', 'the index checked at commit, not at once',
      `update pg_index set indimmediate = false where indexrelid = '${INDEX}'::regclass`],
    // A unique constraint brings its own unique index, so the current-mark index is no longer the only one.
    ['no_unique_constraint_ready', 'a unique constraint', `alter table ${T} add constraint zz_unique unique (organization_id, marked_at)`,
      ['current_mark_index_ready', 'no_unique_constraint_ready']],
    ['no_unique_constraint_ready', 'an exclusion constraint', `alter table ${T} add constraint zz_excl exclude using btree (marked_by_role with =)`],
    ['foreign_key_count_ready', 'a fifth foreign key',
      `alter table ${T} add constraint zz_org_again foreign key (organization_id) references pilot.organizations(organization_id)`],
    ...FOREIGN_KEY_DRIFTS,
    ['guard_ready', 'no guard', `drop trigger ${GUARD} on ${T}`],
    ['guard_ready', 'the guard switched off', `alter table ${T} disable trigger ${GUARD}`],
    ['guard_ready', 'the guard on inserts only', replaceGuard('before insert', 'for each row', GUARD_FUNCTION)],
    ['guard_ready', 'the guard not on inserts', replaceGuard('before update or delete', 'for each row', GUARD_FUNCTION)],
    ['guard_ready', 'the guard after the write', replaceGuard('after insert or update or delete', 'for each row', GUARD_FUNCTION)],
    ['guard_ready', 'the guard once per statement', replaceGuard('before insert or update or delete', 'for each statement', GUARD_FUNCTION)],
    ['guard_ready', 'the guard on updates of one column only',
      replaceGuard('before insert or update of cleared_at or delete', 'for each row', GUARD_FUNCTION)],
    ['guard_ready', 'the guard with a WHEN', `drop trigger ${GUARD} on ${T};
       create trigger ${GUARD} before insert or update or delete on ${T} for each row when (false) execute function ${GUARD_FUNCTION}`],
    ['no_other_trigger_ready', 'a second trigger on the table',
      `create function pilot.zz_after() returns trigger language plpgsql as $$ begin return null; end $$;
       create trigger zz_after after insert on ${T} for each row execute function pilot.zz_after()`],
    ['no_rule_ready', 'a rule on the table', `create rule zz_drop_updates as on update to ${T} do instead nothing`],
    ['guard_ready', 'the guard calling another function',
      `create function pilot.zz_let_through() returns trigger language plpgsql as $$ begin return coalesce(new, old); end $$;
       ${replaceGuard('before insert or update or delete', 'for each row', 'pilot.zz_let_through()')}`],
  ])('readiness refuses %s: %s', async (piece, _label, alteration, pieces = [piece]) => {
    const client = await migratedCopy();
    try {
      await expect(applyMigrationTransaction(client, 'select 1')).resolves.toBeUndefined();
      await client.query(alteration);
      await expect(applyMigrationTransaction(client, 'select 1'))
        .rejects.toThrow(new RegExp(`^BARRIER_REPORT_HANDLED_MARKS_TABLE_NOT_READY: ${pieces.join(', ')}$`));
    } finally {
      await client.end();
    }
  });

  test('only the three staff roles may hold a mark', async () => {
    const { client } = await freshDatabase();
    try {
      for (const role of ['athlete', 'parent', 'board', 'volunteer', 'staff', 'platform_owner', '']) {
        await expect(mark(client, 'adaHome', { role })).rejects.toMatchObject({ code: '23514' });
      }
      await mark(client, 'adaHome', { role: 'coach' });
      await mark(client, 'benHome', { role: 'organization_admin' });
      await takeBack(client, 'adaHome');
      await mark(client, 'adaHome', { role: 'admin' });
      expect((await client.query(`select count(*)::int as n from ${T}`)).rows[0].n).toBe(3);
    } finally {
      await client.end();
    }
  });

  test('only a barrier report can be marked; a note of another kind, another athlete\'s pairing or another gym\'s id is refused', async () => {
    const { client } = await freshDatabase();
    try {
      await expect(mark(client, 'adaNote'))
        .rejects.toMatchObject({ code: '23514', constraint: 'pilot_barrier_report_handled_marks_barrier_only' });
      // The report's id with another athlete is not that report.
      await expect(mark(client, 'adaHome', { athleteId: 'ben' }))
        .rejects.toMatchObject({ code: '23514', constraint: 'pilot_barrier_report_handled_marks_barrier_only' });
      // The other gym's report id under this gym is not a report of this gym.
      await expect(client.query(
        `insert into ${T} (organization_id, mark_id, note_id, athlete_id, marked_by_account_id, marked_by_role)
         values ($1, gen_random_uuid(), $2, 'ada', $3, 'coach')`,
        [ORG_ID, REPORTS.otherAda.noteId, COACH_ID],
      )).rejects.toMatchObject({ code: '23514', constraint: 'pilot_barrier_report_handled_marks_barrier_only' });
      await mark(client, 'adaHome');
      await mark(client, 'adaRide');
      expect((await client.query(`select count(*)::int as n from ${T}`)).rows[0].n).toBe(2);
    } finally {
      await client.end();
    }
  });

  test('one current mark per report, gym-wide; a take-back keeps its row, and marking again is a new row', async () => {
    const { client } = await freshDatabase();
    try {
      await mark(client, 'adaHome');
      // A second coach cannot add a mark of their own while one is current: the mark is the report's, not per coach.
      await expect(mark(client, 'adaHome', { account: LEAVER_ID }))
        .rejects.toMatchObject({ code: '23505', constraint: 'uq_barrier_report_handled_marks_current' });
      // The current-mark index is what an "insert unless already handled" leans on.
      const again = await client.query(
        `insert into ${T} (organization_id, mark_id, note_id, athlete_id, marked_by_account_id, marked_by_role)
         values ($1, gen_random_uuid(), $2, 'ada', $3, 'coach')
         on conflict (organization_id, note_id) where cleared_at is null do nothing`,
        [ORG_ID, REPORTS.adaHome.noteId, COACH_ID],
      );
      expect(again.rowCount).toBe(0);
      // Each report is its own: ada's other report and ben's can be marked.
      await mark(client, 'adaRide');
      await mark(client, 'benHome');
      // Any current reader may take back anyone's mark (rule 2): another coach takes this one back.
      await takeBack(client, 'adaHome', LEAVER_ID);
      expect(await currentCount(client, 'adaHome')).toBe(0);
      await mark(client, 'adaHome');
      await takeBack(client, 'adaHome');
      await mark(client, 'adaHome', { account: LEAVER_ID });
      const { rows } = await client.query(
        `select marked_by_account_id, cleared_by_account_id, cleared_kind, cleared_at is not null as cleared
           from ${T} where note_id = $1 order by marked_at`,
        [REPORTS.adaHome.noteId],
      );
      expect(rows).toEqual([
        { marked_by_account_id: COACH_ID, cleared_by_account_id: LEAVER_ID, cleared_kind: 'taken_back', cleared: true },
        { marked_by_account_id: COACH_ID, cleared_by_account_id: COACH_ID, cleared_kind: 'taken_back', cleared: true },
        { marked_by_account_id: LEAVER_ID, cleared_by_account_id: null, cleared_kind: null, cleared: false },
      ]);
      // A report does not recur: there is no 'replaced' end here.
      await expect(takeBack(client, 'adaHome', COACH_ID, 'replaced'))
        .rejects.toMatchObject({ code: '23514', constraint: 'pilot_barrier_report_handled_marks_cleared_kind_check' });
    } finally {
      await client.end();
    }
  });

  test('an account\'s delete clears its id from every mark and take-back, and keeps the marks', async () => {
    const { client } = await freshDatabase();
    try {
      await mark(client, 'adaHome', { account: LEAVER_ID });
      await takeBack(client, 'adaHome', LEAVER_ID);
      await mark(client, 'adaHome', { account: LEAVER_ID });
      await mark(client, 'benHome');
      await takeBack(client, 'benHome', LEAVER_ID);
      await client.query('delete from pilot.accounts where account_id = $1', [LEAVER_ID]);
      const { rows } = await client.query(
        `select athlete_id, marked_by_account_id, marked_by_role, marked_at is not null as has_time,
                cleared_by_account_id, cleared_at is not null as cleared, cleared_kind
           from ${T} order by athlete_id, marked_at`,
      );
      expect(rows).toEqual([
        { athlete_id: 'ada', marked_by_account_id: null, marked_by_role: 'coach', has_time: true, cleared_by_account_id: null, cleared: true,
          cleared_kind: 'taken_back' },
        { athlete_id: 'ada', marked_by_account_id: null, marked_by_role: 'coach', has_time: true, cleared_by_account_id: null, cleared: false,
          cleared_kind: null },
        { athlete_id: 'ben', marked_by_account_id: COACH_ID, marked_by_role: 'coach', has_time: true, cleared_by_account_id: null, cleared: true,
          cleared_kind: 'taken_back' },
      ]);
      expect(JSON.stringify((await client.query(`select * from ${T}`)).rows)).not.toContain(LEAVER_ID);
    } finally {
      await client.end();
    }
  });

  test('the guard: a mark names who made it, starts current, and takes the database\'s time', async () => {
    const { client } = await freshDatabase();
    try {
      await expect(mark(client, 'adaHome', { account: null }))
        .rejects.toMatchObject({ code: '23514', constraint: 'pilot_barrier_report_handled_marks_names_who' });
      await expect(client.query(
        `insert into ${T} (organization_id, mark_id, note_id, athlete_id, marked_by_account_id, marked_by_role, cleared_at, cleared_by_account_id)
         values ($1, gen_random_uuid(), $2, 'ada', $3, 'coach', now(), $3)`,
        [ORG_ID, REPORTS.adaHome.noteId, COACH_ID],
      )).rejects.toMatchObject({ code: '23514', constraint: 'pilot_barrier_report_handled_marks_starts_current' });
      await expect(client.query(
        `insert into ${T} (organization_id, mark_id, note_id, athlete_id, marked_by_account_id, marked_by_role, cleared_kind)
         values ($1, gen_random_uuid(), $2, 'ada', $3, 'coach', 'taken_back')`,
        [ORG_ID, REPORTS.adaHome.noteId, COACH_ID],
      )).rejects.toMatchObject({ code: '23514', constraint: 'pilot_barrier_report_handled_marks_starts_current' });
      await client.query(
        `insert into ${T} (organization_id, mark_id, note_id, athlete_id, marked_by_account_id, marked_by_role, marked_at)
         values ($1, gen_random_uuid(), $2, 'ada', $3, 'coach', '2000-01-01T00:00:00Z')`,
        [ORG_ID, REPORTS.adaHome.noteId, COACH_ID],
      );
      const { rows } = await client.query(`select marked_at > now() - interval '1 minute' as now_ish from ${T}`);
      expect(rows).toEqual([{ now_ish: true }]);
    } finally {
      await client.end();
    }
  });

  test('the guard: a take-back is once, names who, takes the database\'s time, and nothing undoes, relabels or deletes it', async () => {
    const { client } = await freshDatabase();
    const refused = { code: '23514', constraint: 'pilot_barrier_report_handled_marks_append_only' };
    const where = `where note_id = '${REPORTS.adaHome.noteId}'`;
    try {
      await mark(client, 'adaHome');
      await expect(client.query(`update ${T} set cleared_at = now() ${where}`)).rejects.toMatchObject(refused);
      await expect(client.query(`update ${T} set marked_by_role = 'admin' ${where}`)).rejects.toMatchObject(refused);
      await expect(client.query(`update ${T} set marked_by_account_id = $1 ${where}`, [LEAVER_ID])).rejects.toMatchObject(refused);
      // Moving a mark to another report is refused.
      await expect(client.query(`update ${T} set note_id = $1 ${where}`, [REPORTS.adaRide.noteId])).rejects.toMatchObject(refused);
      // A name is cleared only once its account row is gone (an account's delete: the foreign key's own SET NULL).
      await expect(client.query(`update ${T} set marked_by_account_id = null ${where}`)).rejects.toMatchObject(refused);
      // An end that does not say how it ended is refused.
      await expect(client.query(`update ${T} set cleared_at = now(), cleared_by_account_id = $1 ${where}`, [COACH_ID]))
        .rejects.toMatchObject(refused);
      // An end that does not name who is refused.
      await expect(client.query(`update ${T} set cleared_at = now(), cleared_kind = 'taken_back' ${where}`)).rejects.toMatchObject(refused);
      await expect(client.query(
        `update ${T} set cleared_at = now(), cleared_by_account_id = $1, cleared_kind = 'sorted it out on the phone' ${where}`,
        [COACH_ID],
      )).rejects.toMatchObject({ code: '23514', constraint: 'pilot_barrier_report_handled_marks_cleared_kind_check' });
      await expect(client.query(`update ${T} set cleared_kind = 'taken_back' ${where}`)).rejects.toMatchObject(refused);
      // A take-back changes nothing else in the same statement: not the report, the athlete, who marked it, the role or the time
      // (review of #2629: the take-back branch's "nothing else moves" check had no test).
      const endAnd = (also: string, params: unknown[] = []) => client.query(
        `update ${T} set cleared_at = now(), cleared_by_account_id = $1, cleared_kind = 'taken_back', ${also} ${where}`,
        [COACH_ID, ...params],
      );
      await expect(endAnd('note_id = $2', [REPORTS.adaRide.noteId])).rejects.toMatchObject(refused);
      await expect(endAnd(`athlete_id = 'ben'`)).rejects.toMatchObject(refused);
      await expect(endAnd('marked_by_account_id = $2', [LEAVER_ID])).rejects.toMatchObject(refused);
      await expect(endAnd(`marked_by_role = 'admin'`)).rejects.toMatchObject(refused);
      await expect(endAnd(`marked_at = '2000-01-01T00:00:00Z'`)).rejects.toMatchObject(refused);
      await expect(endAnd('mark_id = gen_random_uuid()')).rejects.toMatchObject(refused);
      expect(await currentCount(client, 'adaHome')).toBe(1);
      await client.query(
        `update ${T} set cleared_at = '2000-01-01T00:00:00Z', cleared_by_account_id = $1, cleared_kind = 'taken_back' ${where}`,
        [COACH_ID],
      );
      const taken = await client.query(`select cleared_at >= marked_at as after_mark, cleared_at > now() - interval '1 minute' as now_ish from ${T}`);
      expect(taken.rows).toEqual([{ after_mark: true, now_ish: true }]);
      await expect(client.query(`update ${T} set cleared_at = null, cleared_by_account_id = null, cleared_kind = null ${where}`))
        .rejects.toMatchObject(refused);
      await expect(client.query(`update ${T} set cleared_by_account_id = $1 ${where}`, [LEAVER_ID])).rejects.toMatchObject(refused);
      await expect(client.query(`update ${T} set cleared_by_account_id = null ${where}`)).rejects.toMatchObject(refused);
      await expect(client.query(`delete from ${T} ${where}`))
        .rejects.toMatchObject({ code: '23514', constraint: 'pilot_barrier_report_handled_marks_no_delete' });
      expect((await client.query(`select count(*)::int as n from ${T} where cleared_at is not null`)).rows[0].n).toBe(1);
    } finally {
      await client.end();
    }
  });

  test('the guard holds against a write from inside another table\'s trigger: no delete, no name cleared while its account lives', async () => {
    const { client } = await freshDatabase();
    try {
      await mark(client, 'adaHome');
      await client.query(`create table pilot.zz_poke (action text)`);
      await client.query(`create function pilot.zz_poke() returns trigger language plpgsql as $$
        begin
          if new.action = 'clear name' then update ${T} set marked_by_account_id = null; end if;
          if new.action = 'delete' then delete from ${T}; end if;
          return new;
        end $$`);
      await client.query(`create trigger zz_poke after insert on pilot.zz_poke for each row execute function pilot.zz_poke()`);
      await expect(client.query(`insert into pilot.zz_poke values ('clear name')`))
        .rejects.toMatchObject({ code: '23514', constraint: 'pilot_barrier_report_handled_marks_append_only' });
      await expect(client.query(`insert into pilot.zz_poke values ('delete')`))
        .rejects.toMatchObject({ code: '23514', constraint: 'pilot_barrier_report_handled_marks_no_delete' });
      const { rows } = await client.query(`select marked_by_account_id from ${T}`);
      expect(rows).toEqual([{ marked_by_account_id: COACH_ID }]);
    } finally {
      await client.end();
    }
  });

  test('a mark names a real account; deleting the report, or its athlete, takes its marks and nothing else', async () => {
    const { client } = await freshDatabase();
    try {
      // An account column cannot hold a sentence: it must name an account.
      await expect(mark(client, 'adaHome', { account: 'handled it with the family on Tuesday' }))
        .rejects.toMatchObject({ code: '23503', constraint: 'pilot_barrier_report_handled_marks_marked_by_fk' });
      await mark(client, 'adaHome');
      await expect(takeBack(client, 'adaHome', 'not an account'))
        .rejects.toMatchObject({ code: '23503', constraint: 'pilot_barrier_report_handled_marks_cleared_by_fk' });
      await takeBack(client, 'adaHome');
      await mark(client, 'adaHome');
      await mark(client, 'adaRide');
      await mark(client, 'benHome');
      await client.query(
        `insert into ${T} (organization_id, mark_id, note_id, athlete_id, marked_by_account_id, marked_by_role)
         values ($1, gen_random_uuid(), $2, 'ada', $3, 'coach')`,
        [OTHER_ORG_ID, REPORTS.otherAda.noteId, COACH_ID],
      );
      // The report's delete takes both its marks. (The parent-authored purge does not delete a report: it
      // clears the guardian's account id from it, and the marks' own account keys do the same.)
      await client.query(`delete from pilot.coach_observations where organization_id = $1 and note_id = $2`, [ORG_ID, REPORTS.adaHome.noteId]);
      // The athlete's delete cascades to the report and on to its mark.
      await client.query(`delete from pilot.athletes where organization_id = $1 and athlete_id = 'ben'`, [ORG_ID]);
      // The other gym's athlete of the same id goes; this gym's 'ada' and her other report's mark stay.
      await client.query(`delete from pilot.athletes where organization_id = $1 and athlete_id = 'ada'`, [OTHER_ORG_ID]);
      const { rows } = await client.query(`select organization_id, note_id from ${T} order by 1, 2`);
      expect(rows).toEqual([{ organization_id: ORG_ID, note_id: REPORTS.adaRide.noteId }]);
      // The reports themselves were not touched by any mark.
      expect((await client.query(`select count(*)::int as n from pilot.coach_observations where note_id = $1`, [REPORTS.adaRide.noteId])).rows[0].n)
        .toBe(1);
    } finally {
      await client.end();
    }
  });

  test('the runner gives up after its lock timeout instead of queueing writes behind a busy reports table', async () => {
    const { client, name } = await freshDatabase({ preMigration: true });
    const holder = new Client({ connectionString: connectionStringFor(name) });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('lock table pilot.coach_observations in row exclusive mode');
      const started = Date.now();
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toMatchObject({ code: '55P03' });
      expect(Date.now() - started).toBeGreaterThanOrEqual(9_000);
      expect((await client.query(`select to_regclass('${T}') is null as absent`)).rows[0].absent).toBe(true);
    } finally {
      await holder.query('ROLLBACK').catch(() => {});
      await holder.end();
      await client.end();
    }
  });
});
