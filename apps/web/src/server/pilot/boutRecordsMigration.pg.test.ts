// Real PostgreSQL-backed test for the bout-records migration (Backbone P8;
// lane BB-2, PR BB2-2). The migration only: the code that writes these rows
// arrives in BB2-8.
//
// What needs a real database to prove:
//   * the migration creates the table from nothing and re-applies as a no-op;
//   * the real runner refuses a database without the table, an index, a guard
//     or either trigger;
//   * an entry a live bout links stays entered (App Overwatch on #2312, A):
//     voiding the bout releases it, and re-entry still works;
//   * the vocabularies (eleven USA Boxing methods, two bout types, results,
//     yes/no/unknown, 10/12/16 oz, the segment presentation words) admit
//     exactly their values, and rounds completed never exceed rounds scheduled;
//   * the result lives in one place (plan Q5 A): a linked bout stores none and
//     its entry is the same member's and still entered, one live bout per
//     entry; an unlinked bout stores one, and a loss needs a lesson;
//   * a Dev Bout is developmental and has no winner;
//   * "was a restriction issued?" is asked on KO, RSC and RSC-I only, moves
//     from unknown once, and the linked restriction is the same member's;
//   * the facts are fixed, only a gym admin voids, a voided record takes
//     nothing more, a row is never deleted directly but goes with its member,
//     and an entry's deletion clears only the link.
//
// Test data only. Disposable, local-only embedded Postgres; it NEVER connects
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-bout-records-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_bout_records_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-bout-records-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-bouts';
const OTHER_ORG_ID = 'org-bouts-elsewhere';
const COACH_ID = 'acct-bouts-coach';
const ADMIN_ID = 'acct-bouts-admin';
const ATHLETE_ID = 'ath-bouts-1';
const OTHER_ATHLETE_ID = 'ath-bouts-2';

const METHODS = [
  'wp_unanimous', 'wp_split', 'rsc', 'rsc_i', 'ko', 'abd', 'dq', 'wo', 'no_show', 'dev_bout', 'other_non_usab',
];
const RESTRICTION_METHODS = new Set(['ko', 'rsc', 'rsc_i']);

/** The gym's today (America/New_York), the day the guard reads. */
function gymToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}
function addDays(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
const TODAY = gymToday();
const BOUT_DAY = addDays(TODAY, -10);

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

async function dropMigration(client: Client): Promise<void> {
  await client.query('drop trigger if exists trg_external_competition_entries_bout_guard on pilot.external_competition_entries');
  await client.query('drop function if exists pilot.bout_records_entry_withdraw_guard()');
  await client.query('drop table if exists pilot.bout_records');
  await client.query('drop function if exists pilot.bout_records_guard()');
}

/**
 * Full production schema, two gyms, a coach, an admin, two athletes in this
 * gym and one in the other (same id), a competition in each gym with an
 * entry 'entry-1' for the athlete (same id in both gyms), a withdrawn entry
 * and an entry for the other athlete.
 */
async function freshDatabase(name: string, { preMigration = false } = {}): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active'), ($2, $2, 'active')`,
    [ORG_ID, OTHER_ORG_ID],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id)
     values ($1, 'coach', $3, 'microsoft', null), ($2, 'organization_admin', $3, 'microsoft', null)`,
    [COACH_ID, ADMIN_ID, ORG_ID],
  );
  for (const [org, athleteId] of [[ORG_ID, ATHLETE_ID], [ORG_ID, OTHER_ATHLETE_ID], [OTHER_ORG_ID, ATHLETE_ID]]) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Bout Test Athlete', '2010-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [org, athleteId, COACH_ID],
    );
  }
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.external_competitions
         (organization_id, competition_id, competition_name, competition_date, sanctioning_body, created_by_account_id)
       values ($1, 'comp-1', 'Test Open', $2::date, 'USA Boxing', $3)`,
      [org, BOUT_DAY, COACH_ID],
    );
    await client.query(
      `insert into pilot.external_competition_entries
         (organization_id, entry_id, competition_id, athlete_id, status, created_by_account_id)
       values ($1, 'entry-1', 'comp-1', $2, 'entered', $3)`,
      [org, ATHLETE_ID, COACH_ID],
    );
  }
  await client.query(
    `insert into pilot.external_competitions
       (organization_id, competition_id, competition_name, competition_date, sanctioning_body, created_by_account_id)
     values ($1, 'comp-2', 'Second Open', $2::date, 'USA Boxing', $3)`,
    [ORG_ID, BOUT_DAY, COACH_ID],
  );
  await client.query(
    `insert into pilot.external_competition_entries
       (organization_id, entry_id, competition_id, athlete_id, status, created_by_account_id)
     values ($1, 'entry-withdrawn', 'comp-2', $2, 'withdrawn', $4),
            ($1, 'entry-other', 'comp-1', $3, 'entered', $4)`,
    [ORG_ID, ATHLETE_ID, OTHER_ATHLETE_ID, COACH_ID],
  );
  if (preMigration) await dropMigration(client);
  return client;
}

type BoutFields = Partial<{
  bout_id: string;
  organization_id: string;
  athlete_id: string;
  entry_id: string | null;
  bout_date: string;
  sanctioning_body: string;
  bout_type: string;
  scheduled_rounds: number | null;
  round_length_sec: number | null;
  rounds_completed: number;
  method: string;
  result: string | null;
  lesson_note: string;
  headgear: string;
  glove_oz: number | null;
  post_bout_presentation: string | null;
  restriction_issued: string | null;
  restriction_id: string | null;
  restriction_answered_by_account_id: string | null;
  recorded_by_role: string;
  voided_at: string | null;
  voided_by_account_id: string | null;
  voided_by_role: string | null;
  void_reason: string | null;
}>;

let boutCounter = 0;
/** An unlinked competitive bout won on points, unless the fields say otherwise. */
async function insertBout(client: Client, fields: BoutFields = {}): Promise<string> {
  boutCounter += 1;
  const id = fields.bout_id ?? `00000000-0000-4000-8000-${String(boutCounter).padStart(12, '0')}`;
  const method = fields.method ?? 'wp_unanimous';
  const pick = <K extends keyof BoutFields>(key: K, fallback: BoutFields[K]) =>
    (key in fields ? fields[key] : fallback);
  await client.query(
    `insert into pilot.bout_records
       (organization_id, bout_id, athlete_id, entry_id, bout_date, sanctioning_body, bout_type,
        scheduled_rounds, round_length_sec, rounds_completed, method, result, lesson_note,
        headgear, glove_oz, post_bout_presentation, restriction_issued, restriction_id,
        recorded_by_account_id, recorded_by_role, voided_at, voided_by_account_id, voided_by_role, void_reason,
        restriction_linked_by_account_id, restriction_linked_at,
        restriction_answered_by_account_id, restriction_answered_at)
     values ($1, $2::uuid, $3, $4, $5::date, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::uuid,
             $19, $20, $21::timestamptz, $22, $23, $24, $25, $26::timestamptz, $27, $28::timestamptz)`,
    [
      fields.organization_id ?? ORG_ID,
      id,
      fields.athlete_id ?? ATHLETE_ID,
      pick('entry_id', null),
      fields.bout_date ?? BOUT_DAY,
      fields.sanctioning_body ?? 'USA Boxing',
      fields.bout_type ?? 'competitive',
      pick('scheduled_rounds', 3),
      pick('round_length_sec', 120),
      fields.rounds_completed ?? 3,
      method,
      pick('result', 'won'),
      fields.lesson_note ?? '',
      fields.headgear ?? 'unknown',
      pick('glove_oz', null),
      pick('post_bout_presentation', null),
      pick('restriction_issued', RESTRICTION_METHODS.has(method) ? 'unknown' : null),
      pick('restriction_id', null),
      COACH_ID,
      fields.recorded_by_role ?? 'coach',
      fields.voided_at ?? null,
      fields.voided_by_account_id ?? null,
      fields.voided_by_role ?? null,
      fields.void_reason ?? null,
      fields.restriction_id ? COACH_ID : null,
      fields.restriction_id ? new Date().toISOString() : null,
      fields.restriction_answered_by_account_id ?? null,
      fields.restriction_answered_by_account_id ? new Date().toISOString() : null,
    ],
  );
  return id;
}

let restrictionCounter = 0;
async function insertRestriction(client: Client, athleteId = ATHLETE_ID): Promise<string> {
  restrictionCounter += 1;
  const id = `00000000-0000-4000-9000-${String(restrictionCounter).padStart(12, '0')}`;
  await client.query(
    `insert into pilot.medical_restrictions
       (organization_id, restriction_id, athlete_id, source, loss_of_consciousness, start_date, minimum_end_date,
        recorded_by_account_id, recorded_by_role)
     values ($1, $2::uuid, $3, 'ringside_affidavit', 'unknown', $4::date, $5::date, $6, 'coach')`,
    [ORG_ID, id, athleteId, BOUT_DAY, addDays(BOUT_DAY, 30), COACH_ID],
  );
  return id;
}

function updateBout(client: Client, id: string, set: string, values: unknown[] = []) {
  return client.query(
    `update pilot.bout_records set ${set} where organization_id = $1 and bout_id = $2::uuid`,
    [ORG_ID, id, ...values],
  );
}

/** A later answer to "was a restriction issued?", signed the way the app will sign it. */
function answerRestriction(client: Client, id: string, value: string, recorder = COACH_ID) {
  return updateBout(
    client,
    id,
    `restriction_issued = $3, restriction_answered_by_account_id = $4, restriction_answered_at = clock_timestamp()`,
    [value, recorder],
  );
}

/** The link to the member's restriction, signed the way the app will sign it. */
function linkRestriction(client: Client, id: string, restrictionId: string, recorder = COACH_ID) {
  return updateBout(
    client,
    id,
    `restriction_id = $3::uuid, restriction_linked_by_account_id = $4, restriction_linked_at = clock_timestamp()`,
    [restrictionId, recorder],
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

describe('bout-records migration: apply and readiness', () => {
  test('creates the table from nothing; a re-apply changes nothing and keeps rows', async () => {
    const client = await freshDatabase('bouts_fresh', { preMigration: true });
    try {
      expect((await client.query(`select to_regclass('pilot.bout_records') as t`)).rows[0].t).toBeNull();
      await applyMigrationTransaction(client, migrationSql);
      await applyMigrationTransaction(client, migrationSql);
      await insertBout(client);
      await applyMigrationTransaction(client, migrationSql);
      expect((await client.query('select count(*)::int as n from pilot.bout_records')).rows[0].n).toBe(1);
    } finally {
      await client.end();
    }
  });

  test('the real runner REFUSES a database without the table, an index, a guard or either trigger', async () => {
    const client = await freshDatabase('bouts_not_ready');
    try {
      await applyMigrationTransaction(client, 'select 1');

      await client.query('alter table pilot.bout_records drop constraint pilot_bout_records_dev_bout_check');
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/BOUT_RECORDS_TABLE_NOT_READY/);
      // `create table if not exists` does not repair a table it finds; an
      // empty table is recreated whole.
      await client.query('drop table pilot.bout_records');
      await applyMigrationTransaction(client, migrationSql);

      await client.query('drop index pilot.idx_bout_records_one_live_bout_per_entry');
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/BOUT_RECORDS_TABLE_NOT_READY/);
      await applyMigrationTransaction(client, migrationSql);

      await client.query('alter table pilot.bout_records disable trigger trg_bout_records_guard');
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/BOUT_RECORDS_TABLE_NOT_READY/);
      await client.query('alter table pilot.bout_records enable trigger trg_bout_records_guard');
      await client.query('alter table pilot.bout_records enable replica trigger trg_bout_records_guard');
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/BOUT_RECORDS_TABLE_NOT_READY/);
      await client.query('alter table pilot.bout_records enable trigger trg_bout_records_guard');
      await expect(applyMigrationTransaction(client, 'select 1')).resolves.toBeUndefined();

      // The entry guard (App Overwatch on #2312, A) is part of this migration too.
      await client.query(
        'alter table pilot.external_competition_entries disable trigger trg_external_competition_entries_bout_guard',
      );
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/BOUT_RECORDS_TABLE_NOT_READY/);
      await client.query(
        'alter table pilot.external_competition_entries enable replica trigger trg_external_competition_entries_bout_guard',
      );
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/BOUT_RECORDS_TABLE_NOT_READY/);
      await client.query(
        'alter table pilot.external_competition_entries enable trigger trg_external_competition_entries_bout_guard',
      );
      await expect(applyMigrationTransaction(client, 'select 1')).resolves.toBeUndefined();
      await client.query('drop trigger trg_external_competition_entries_bout_guard on pilot.external_competition_entries');
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/BOUT_RECORDS_TABLE_NOT_READY/);
      await applyMigrationTransaction(client, migrationSql);

      await dropMigration(client);
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/BOUT_RECORDS_TABLE_NOT_READY/);
    } finally {
      await client.end();
    }
  });
});

describe('bout records: vocabularies and rounds', () => {
  test('each vocabulary admits exactly its values', async () => {
    const client = await freshDatabase('bouts_vocab');
    try {
      for (const method of METHODS) {
        const devBout = method === 'dev_bout';
        await expect(
          insertBout(client, devBout ? { method, bout_type: 'developmental', result: 'no_decision' } : { method }),
        ).resolves.toBeDefined();
      }
      for (const result of ['won', 'draw', 'no_contest']) {
        await expect(insertBout(client, { result })).resolves.toBeDefined();
      }
      for (const headgear of ['yes', 'no', 'unknown']) {
        await expect(insertBout(client, { headgear })).resolves.toBeDefined();
      }
      for (const gloveOz of [10, 12, 16, null]) {
        await expect(insertBout(client, { glove_oz: gloveOz })).resolves.toBeDefined();
      }
      for (const presentation of ['normal', 'slowed', 'unsteady', 'withdrawn', 'other_concern', null]) {
        await expect(insertBout(client, { post_bout_presentation: presentation })).resolves.toBeDefined();
      }
      await expect(insertBout(client, { method: 'tko' })).rejects.toThrow(/pilot_bout_records_method_check/);
      await expect(insertBout(client, { result: 'win' })).rejects.toThrow(/pilot_bout_records_result_check/);
      await expect(insertBout(client, { bout_type: 'exhibition' })).rejects.toThrow(/pilot_bout_records_type_check/);
      await expect(insertBout(client, { headgear: 'maybe' })).rejects.toThrow(/pilot_bout_records_headgear_check/);
      await expect(insertBout(client, { glove_oz: 8 })).rejects.toThrow(/pilot_bout_records_glove_check/);
      await expect(insertBout(client, { post_bout_presentation: 'fine' })).rejects.toThrow(
        /pilot_bout_records_presentation_check/,
      );
      await expect(insertBout(client, { sanctioning_body: '  ' })).rejects.toThrow(/pilot_bout_records_sanctioning_body_check/);
      await expect(insertBout(client, { recorded_by_role: 'athlete' })).rejects.toThrow(
        /pilot_bout_records_recorded_role_check/,
      );
    } finally {
      await client.end();
    }
  });

  test('rounds: completed never above scheduled; unknown schedule stays null; a bout is not in the future', async () => {
    const client = await freshDatabase('bouts_rounds');
    try {
      await expect(insertBout(client, { scheduled_rounds: 3, rounds_completed: 4 })).rejects.toThrow(
        /pilot_bout_records_rounds_completed_check/,
      );
      await expect(insertBout(client, { scheduled_rounds: 16, rounds_completed: 1 })).rejects.toThrow(
        /pilot_bout_records_scheduled_rounds_check/,
      );
      await expect(insertBout(client, { round_length_sec: 20 })).rejects.toThrow(/pilot_bout_records_round_length_check/);
      await expect(
        insertBout(client, { method: 'wo', scheduled_rounds: null, round_length_sec: null, rounds_completed: 0 }),
      ).resolves.toBeDefined();
      await expect(insertBout(client, { rounds_completed: -1, scheduled_rounds: null })).rejects.toThrow(
        /pilot_bout_records_rounds_completed_check/,
      );
      await expect(insertBout(client, { bout_date: TODAY })).resolves.toBeDefined();
      await expect(insertBout(client, { bout_date: addDays(TODAY, 1) })).rejects.toThrow(/BOUT_RECORD_DATE_IN_FUTURE/);
    } finally {
      await client.end();
    }
  });
});

describe('bout records: where the result lives (plan Q5 A)', () => {
  test('an unlinked bout records its own result, and a loss needs a lesson', async () => {
    const client = await freshDatabase('bouts_unlinked');
    try {
      await expect(insertBout(client, { result: null })).rejects.toThrow(/BOUT_RECORD_RESULT_REQUIRED/);
      await expect(insertBout(client, { result: 'lost' })).rejects.toThrow(/pilot_bout_records_loss_lesson_check/);
      await expect(insertBout(client, { result: 'lost', lesson_note: '   ' })).rejects.toThrow(
        /pilot_bout_records_loss_lesson_check/,
      );
      await expect(insertBout(client, { result: 'lost', lesson_note: 'kept the hands low late' })).resolves.toBeDefined();
    } finally {
      await client.end();
    }
  });

  test('a linked bout reads its entry\'s result: it stores none, its entry is the athlete\'s and still entered, one live bout per entry', async () => {
    const client = await freshDatabase('bouts_linked');
    try {
      await expect(insertBout(client, { entry_id: 'entry-1', result: 'won' })).rejects.toThrow(
        /pilot_bout_records_linked_result_check/,
      );
      await expect(insertBout(client, { entry_id: 'entry-1', result: null, lesson_note: 'a note' })).rejects.toThrow(
        /pilot_bout_records_linked_result_check/,
      );
      await expect(insertBout(client, { entry_id: 'entry-other', result: null })).rejects.toThrow(
        /BOUT_RECORD_ENTRY_OTHER_ATHLETE/,
      );
      await expect(insertBout(client, { entry_id: 'entry-withdrawn', result: null })).rejects.toThrow(
        /BOUT_RECORD_ENTRY_WITHDRAWN/,
      );
      await expect(insertBout(client, { entry_id: 'entry-missing', result: null })).rejects.toThrow(
        /pilot_bout_records_entry_fk/,
      );

      const linked = await insertBout(client, { entry_id: 'entry-1', result: null });
      await expect(insertBout(client, { entry_id: 'entry-1', result: null })).rejects.toThrow(
        /idx_bout_records_one_live_bout_per_entry/,
      );
      // Marked entered in error, it frees the entry for the right record.
      await updateBout(
        client,
        linked,
        `voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = 'organization_admin', void_reason = 'wrong bout'`,
        [ADMIN_ID],
      );
      const relinked = await insertBout(client, { entry_id: 'entry-1', result: null });
      // The other gym's entry-1 is its own: one live bout each.
      await expect(
        insertBout(client, { organization_id: OTHER_ORG_ID, entry_id: 'entry-1', result: null }),
      ).resolves.toBeDefined();
      // While the entry exists, the link is not cleared by hand.
      await expect(updateBout(client, relinked, `entry_id = null`)).rejects.toThrow(/BOUT_RECORD_FIXED_FIELDS/);

      // An entry deleted: both bouts keep their rows and lose only the link.
      await client.query(`delete from pilot.external_competition_entries where organization_id = $1 and entry_id = 'entry-1'`, [ORG_ID]);
      const { rows } = await client.query(
        `select bout_id::text, entry_id, result from pilot.bout_records where organization_id = $1 and bout_id in ($2::uuid, $3::uuid)
          order by bout_id`,
        [ORG_ID, linked, relinked],
      );
      expect(rows).toEqual([
        { bout_id: linked, entry_id: null, result: null },
        { bout_id: relinked, entry_id: null, result: null },
      ]);
    } finally {
      await client.end();
    }
  });

  test('a Dev Bout is developmental and has no winner', async () => {
    const client = await freshDatabase('bouts_dev');
    try {
      await expect(insertBout(client, { method: 'dev_bout', result: 'no_decision' })).rejects.toThrow(
        /pilot_bout_records_dev_bout_check/,
      );
      await expect(insertBout(client, { method: 'dev_bout', bout_type: 'developmental', result: 'won' })).rejects.toThrow(
        /pilot_bout_records_dev_bout_check/,
      );
      await expect(insertBout(client, { result: 'no_decision' })).rejects.toThrow(/pilot_bout_records_dev_bout_check/);
      // Linked (no result of its own), a Dev Bout is still developmental.
      await expect(insertBout(client, { method: 'dev_bout', entry_id: 'entry-1', result: null })).rejects.toThrow(
        /pilot_bout_records_dev_bout_check/,
      );
      // Nor is it linked: the entry's result cannot say "no decision", so it would read a winner.
      await expect(
        insertBout(client, { method: 'dev_bout', bout_type: 'developmental', entry_id: 'entry-1', result: null }),
      ).rejects.toThrow(/pilot_bout_records_dev_bout_check/);
      // A developmental bout can still be stopped.
      await expect(
        insertBout(client, { method: 'rsc', bout_type: 'developmental', result: 'no_decision' }),
      ).resolves.toBeDefined();
    } finally {
      await client.end();
    }
  });
});

describe('bout records: an entry a live bout links stays entered (App Overwatch on #2312, A)', () => {
  test('withdrawal is refused while a live bout links the entry; voiding the bout releases it; re-entry still works', async () => {
    const client = await freshDatabase('bouts_entry_guard');
    const withdraw = (org: string, entryId: string) =>
      client.query(
        `update pilot.external_competition_entries set status = 'withdrawn', updated_at = now()
          where organization_id = $1 and entry_id = $2 and status = 'entered'
          returning entry_id`,
        [org, entryId],
      );
    // addCompetitionEntry's re-entry upsert (src/server/pilot/externalCompetition.ts).
    const reenter = (org: string, athleteId: string) =>
      client.query(
        `insert into pilot.external_competition_entries
           (organization_id, entry_id, competition_id, athlete_id, created_by_account_id)
         values ($1, 'entry-new', 'comp-1', $2, $3)
         on conflict (organization_id, competition_id, athlete_id) do update
           set status = 'entered', result = null, lesson_note = '',
               created_by_account_id = excluded.created_by_account_id, updated_at = now()
           where pilot.external_competition_entries.status = 'withdrawn'
         returning entry_id`,
        [org, athleteId, COACH_ID],
      );
    try {
      const bout = await insertBout(client, { entry_id: 'entry-1', result: null });
      // The entry still takes its result while the bout links it.
      await client.query(
        `update pilot.external_competition_entries set result = 'won' where organization_id = $1 and entry_id = 'entry-1'`,
        [ORG_ID],
      );
      await expect(withdraw(ORG_ID, 'entry-1')).rejects.toThrow(/COMPETITION_ENTRY_HAS_BOUT/);
      // Nor does it move to another member or competition (Codex P2 on #2312).
      await client.query(
        `insert into pilot.external_competitions
           (organization_id, competition_id, competition_name, competition_date, sanctioning_body, created_by_account_id)
         values ($1, 'comp-3', 'Third Open', $2::date, 'USA Boxing', $3)`,
        [ORG_ID, BOUT_DAY, COACH_ID],
      );
      const moveEntry = (set: string) =>
        client.query(`update pilot.external_competition_entries set ${set} where organization_id = $1 and entry_id = 'entry-1'`, [
          ORG_ID,
        ]);
      for (const set of [`athlete_id = '${OTHER_ATHLETE_ID}'`, `competition_id = 'comp-3'`]) {
        await expect(moveEntry(set)).rejects.toThrow(/COMPETITION_ENTRY_HAS_BOUT/);
      }

      // Another gym's entry of the same name, and an entry with no bout, withdraw and re-enter as before.
      expect((await withdraw(OTHER_ORG_ID, 'entry-1')).rows).toEqual([{ entry_id: 'entry-1' }]);
      expect((await reenter(OTHER_ORG_ID, ATHLETE_ID)).rows).toEqual([{ entry_id: 'entry-1' }]);
      expect((await withdraw(ORG_ID, 'entry-other')).rows).toEqual([{ entry_id: 'entry-other' }]);
      expect((await reenter(ORG_ID, OTHER_ATHLETE_ID)).rows).toEqual([{ entry_id: 'entry-other' }]);

      // Marked entered in error, the bout releases its entry.
      await updateBout(
        client,
        bout,
        `voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = 'organization_admin', void_reason = 'wrong entry'`,
        [ADMIN_ID],
      );
      expect((await withdraw(ORG_ID, 'entry-1')).rows).toEqual([{ entry_id: 'entry-1' }]);
      expect((await reenter(ORG_ID, ATHLETE_ID)).rows).toEqual([{ entry_id: 'entry-1' }]);
      const { rows } = await client.query(
        `select status, result from pilot.external_competition_entries where organization_id = $1 and entry_id = 'entry-1'`,
        [ORG_ID],
      );
      expect(rows).toEqual([{ status: 'entered', result: null }]);
      // Released, the entry moves again.
      expect((await moveEntry(`competition_id = 'comp-3'`)).rowCount).toBe(1);
    } finally {
      await client.end();
    }
  });

  test('a bout and a withdrawal at the same moment: the second waits for the first, then is refused', async () => {
    const client = await freshDatabase('bouts_entry_race');
    const other = new Client({ connectionString: connectionStringFor('bouts_entry_race') });
    const watcher = new Client({ connectionString: connectionStringFor('bouts_entry_race') });
    await other.connect();
    await watcher.connect();
    const otherPid: number = (await other.query('select pg_backend_pid() as pid')).rows[0].pid;
    // Polled from a third connection: an open transaction sees a cached pg_stat_activity.
    const otherWaitsOnLock = async () => {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const { rowCount } = await watcher.query(
          `select 1 from pg_stat_activity where pid = $1 and wait_event_type = 'Lock'`,
          [otherPid],
        );
        if (rowCount) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error('the second write never waited for the first');
    };
    const withdrawSql = `update pilot.external_competition_entries set status = 'withdrawn', updated_at = now()
                          where organization_id = $1 and entry_id = 'entry-1' and status = 'entered'`;
    try {
      // Withdrawal first: the bout waits, then finds the entry withdrawn.
      await client.query('begin');
      await client.query(withdrawSql, [ORG_ID]);
      const lateBout = insertBout(other, { entry_id: 'entry-1', result: null });
      lateBout.catch(() => {});
      await otherWaitsOnLock();
      await client.query('commit');
      await expect(lateBout).rejects.toThrow(/BOUT_RECORD_ENTRY_WITHDRAWN/);
      await client.query(`update pilot.external_competition_entries set status = 'entered' where organization_id = $1 and entry_id = 'entry-1'`, [ORG_ID]);

      // Bout first: the withdrawal waits, then finds the live bout.
      await client.query('begin');
      await insertBout(client, { entry_id: 'entry-1', result: null });
      const lateWithdraw = other.query(withdrawSql, [ORG_ID]);
      lateWithdraw.catch(() => {});
      await otherWaitsOnLock();
      await client.query('commit');
      await expect(lateWithdraw).rejects.toThrow(/COMPETITION_ENTRY_HAS_BOUT/);
    } finally {
      await other.end();
      await watcher.end();
      await client.end();
    }
  });
});

describe('bout records: restriction link, fixed facts, void, delete, tenancy', () => {
  test('"was a restriction issued?" is asked on KO, RSC and RSC-I only; unknown moves once; the link is the same member\'s and set once', async () => {
    const client = await freshDatabase('bouts_restriction');
    try {
      await expect(insertBout(client, { method: 'ko', result: 'lost', lesson_note: 'x', restriction_issued: null })).rejects.toThrow(
        /pilot_bout_records_restriction_asked_check/,
      );
      await expect(insertBout(client, { restriction_issued: 'no' })).rejects.toThrow(
        /pilot_bout_records_restriction_asked_check/,
      );
      await expect(
        insertBout(client, { method: 'rsc', result: 'lost', lesson_note: 'x', restriction_issued: 'no', restriction_id: await insertRestriction(client) }),
      ).rejects.toThrow(/pilot_bout_records_restriction_link_check/);
      await expect(
        insertBout(client, { method: 'ko', result: 'lost', lesson_note: 'x', restriction_id: await insertRestriction(client) }),
      ).rejects.toThrow(/pilot_bout_records_restriction_link_check/);
      // Any other bout links an outside suspension without the question (e.g. a points bout at an unsanctioned event).
      await expect(
        insertBout(client, { method: 'other_non_usab', restriction_id: await insertRestriction(client) }),
      ).resolves.toBeDefined();
      const points = await insertBout(client);
      await linkRestriction(client, points, await insertRestriction(client));

      const ko = await insertBout(client, { method: 'ko', result: 'lost', lesson_note: 'chin up on the exit' });
      const ownRestriction = await insertRestriction(client);
      const otherRestriction = await insertRestriction(client, OTHER_ATHLETE_ID);
      // Linked with the bout or later, the restriction is the same member's.
      await expect(
        insertBout(client, { method: 'ko', result: 'won', restriction_issued: 'yes', restriction_id: otherRestriction }),
      ).rejects.toThrow(/BOUT_RECORD_RESTRICTION_OTHER_ATHLETE/);
      // A later answer names who gave it; an answer given with the bout is the bout recorder's.
      await expect(updateBout(client, ko, `restriction_issued = 'yes'`)).rejects.toThrow(/BOUT_RECORD_ANSWER_UNSIGNED/);
      await expect(
        insertBout(client, { method: 'ko', result: 'won', restriction_issued: 'yes', restriction_answered_by_account_id: ADMIN_ID }),
      ).rejects.toThrow(/BOUT_RECORD_ANSWER_AT_INSERT/);
      await answerRestriction(client, ko, 'yes', ADMIN_ID);
      await expect(linkRestriction(client, ko, otherRestriction)).rejects.toThrow(/BOUT_RECORD_RESTRICTION_OTHER_ATHLETE/);
      await expect(linkRestriction(client, ko, '00000000-0000-4000-9000-999999999999')).rejects.toThrow(
        /pilot_bout_records_restriction_fk/,
      );
      await expect(updateBout(client, ko, `restriction_id = $3::uuid`, [ownRestriction])).rejects.toThrow(
        /pilot_bout_records_restriction_linked_check/,
      );
      await linkRestriction(client, ko, ownRestriction, COACH_ID);
      const { rows } = await client.query(
        `select restriction_answered_by_account_id as answered_by, restriction_linked_by_account_id as linked_by
           from pilot.bout_records where organization_id = $1 and bout_id = $2::uuid`,
        [ORG_ID, ko],
      );
      expect(rows[0]).toEqual({ answered_by: ADMIN_ID, linked_by: COACH_ID });

      // Each, once on file, changes neither its fact nor its recorder.
      await expect(answerRestriction(client, ko, 'no')).rejects.toThrow(/BOUT_RECORD_SET_ONCE/);
      await expect(linkRestriction(client, ko, await insertRestriction(client))).rejects.toThrow(/BOUT_RECORD_SET_ONCE/);
      await expect(updateBout(client, ko, `restriction_answered_by_account_id = $3`, [COACH_ID])).rejects.toThrow(
        /BOUT_RECORD_SET_ONCE/,
      );
      await expect(updateBout(client, ko, `restriction_linked_at = clock_timestamp()`)).rejects.toThrow(/BOUT_RECORD_SET_ONCE/);

      const rsc = await insertBout(client, { method: 'rsc', result: 'won' });
      await answerRestriction(client, rsc, 'no');
      await expect(answerRestriction(client, rsc, 'unknown')).rejects.toThrow(/BOUT_RECORD_SET_ONCE/);
      // Answered yes with the bout, the restriction is linked later.
      const answeredAtInsert = await insertBout(client, {
        method: 'rsc_i', result: 'lost', lesson_note: 'covered up too long', restriction_issued: 'yes',
      });
      await linkRestriction(client, answeredAtInsert, await insertRestriction(client));
    } finally {
      await client.end();
    }
  });

  test('facts are fixed; only a gym admin voids, with a reason; a voided record takes nothing more', async () => {
    const client = await freshDatabase('bouts_void');
    try {
      await expect(
        insertBout(client, {
          voided_at: new Date().toISOString(),
          voided_by_account_id: ADMIN_ID,
          voided_by_role: 'organization_admin',
          void_reason: 'wrong member',
        }),
      ).rejects.toThrow(/BOUT_RECORD_INSERT_VOIDED/);

      for (const role of ['organization_admin', 'admin']) {
        await expect(insertBout(client, { recorded_by_role: role })).resolves.toBeDefined();
      }

      const id = await insertBout(client, { method: 'rsc', result: 'won' });
      for (const set of [
        `rounds_completed = 2`,
        `coach_note = 'changed'`,
        `entry_id = 'entry-1'`,
        `result = 'lost', lesson_note = 'rewritten'`,
        `athlete_id = '${OTHER_ATHLETE_ID}'`,
        `bout_date = bout_date - 1`,
        `method = 'wp_split'`,
        `sanctioning_body = 'Other body'`,
        `recorded_by_account_id = '${ADMIN_ID}'`,
        `recorded_at = recorded_at - interval '1 day'`,
      ]) {
        await expect(updateBout(client, id, set)).rejects.toThrow(/BOUT_RECORD_FIXED_FIELDS/);
      }

      const voidAs = (role: string, reason: string | null) =>
        updateBout(
          client,
          id,
          `voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = $4, void_reason = $5`,
          [ADMIN_ID, role, reason],
        );
      await expect(voidAs('coach', 'wrong member')).rejects.toThrow(/pilot_bout_records_void_check/);
      await expect(voidAs('organization_admin', '   ')).rejects.toThrow(/pilot_bout_records_void_check/);
      // A void with no role is refused (`role in (...)` alone is null, and a CHECK passes on null).
      await expect(
        updateBout(client, id, `voided_at = clock_timestamp(), voided_by_account_id = '${ADMIN_ID}', voided_by_role = null, void_reason = 'wrong member'`),
      ).rejects.toThrow(/pilot_bout_records_void_check/);
      // The UPDATE that voids changes nothing else (Codex review on #2311).
      const voidSet = `voided_at = clock_timestamp(), voided_by_account_id = '${ADMIN_ID}', voided_by_role = 'organization_admin', void_reason = 'wrong member'`;
      const restrictionForVoid = await insertRestriction(client);
      for (const extra of [
        `restriction_issued = 'no', restriction_answered_by_account_id = '${ADMIN_ID}', restriction_answered_at = clock_timestamp()`,
        `restriction_issued = 'yes', restriction_answered_by_account_id = '${ADMIN_ID}', restriction_answered_at = clock_timestamp(),
         restriction_id = '${restrictionForVoid}'::uuid, restriction_linked_by_account_id = '${ADMIN_ID}', restriction_linked_at = clock_timestamp()`,
      ]) {
        await expect(updateBout(client, id, `${voidSet}, ${extra}`)).rejects.toThrow(/BOUT_RECORD_VOID_ONLY/);
      }
      await voidAs('organization_admin', 'recorded against the wrong member');
      await expect(answerRestriction(client, id, 'no')).rejects.toThrow(/BOUT_RECORD_VOIDED/);
      await expect(voidAs('admin', 'second reason')).rejects.toThrow(/BOUT_RECORD_VOIDED/);
      await expect(
        updateBout(client, id, `voided_at = null, voided_by_account_id = null, voided_by_role = null, void_reason = null`),
      ).rejects.toThrow(/BOUT_RECORD_VOIDED/);
      // The 'admin' role voids too.
      const second = await insertBout(client);
      await updateBout(
        client,
        second,
        `voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = 'admin', void_reason = 'duplicate'`,
        [ADMIN_ID],
      );
    } finally {
      await client.end();
    }
  });

  test('never deleted directly; goes with its member; another gym\'s entry cannot be pointed at', async () => {
    const client = await freshDatabase('bouts_delete');
    try {
      const id = await insertBout(client);
      await expect(
        client.query(`delete from pilot.bout_records where organization_id = $1 and bout_id = $2::uuid`, [ORG_ID, id]),
      ).rejects.toThrow(/BOUT_RECORD_NOT_DELETABLE/);

      // The other gym has an entry with the same id; the bout's gym decides which one it is.
      const elsewhere = await insertBout(client, { organization_id: OTHER_ORG_ID, entry_id: 'entry-1', result: null });
      await expect(
        insertBout(client, { organization_id: OTHER_ORG_ID, entry_id: 'entry-other', result: null }),
      ).rejects.toThrow(/pilot_bout_records_entry_fk/);

      // A KO bout linked to a restriction: removing the member removes both.
      const ko = await insertBout(client, { method: 'ko', result: 'won', restriction_issued: 'yes' });
      await linkRestriction(client, ko, await insertRestriction(client));
      await client.query(`delete from pilot.athletes where organization_id = $1 and athlete_id = $2`, [ORG_ID, ATHLETE_ID]);
      const { rows } = await client.query(`select organization_id, bout_id::text from pilot.bout_records`);
      expect(rows).toEqual([{ organization_id: OTHER_ORG_ID, bout_id: elsewhere }]);

      // A gym is never deleted around a bout: its athletes block that.
      await expect(
        client.query(`delete from pilot.organizations where organization_id = $1`, [OTHER_ORG_ID]),
      ).rejects.toThrow(/athletes_organization_id_fkey/);
    } finally {
      await client.end();
    }
  });
});
