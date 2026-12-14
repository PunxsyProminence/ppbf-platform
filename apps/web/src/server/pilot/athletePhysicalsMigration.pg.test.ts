// Real PostgreSQL-backed test for the athlete-physicals migration (Backbone
// P12 as SP-5; lane BB-2, PR BB2-4). The migration only: the code that writes
// these rows arrives in BB2-10.
//
// What needs a real database to prove:
//   * the migration creates the table from nothing and re-applies as a no-op;
//   * the real runner refuses a database without the table, the index, a guard
//     or the trigger;
//   * each form allows what it prints: the athlete form's four outcomes and
//     MD, DO, NP or PA; the Masters form's fit / not fit and MD or DO, with
//     the eye exam and EKG (result and date together); a commission physical
//     with no outcome (plan Q7 A);
//   * no exam date is in the future; a rescission is set once with its
//     recorder, on or after the exam, not in the future;
//   * the facts are fixed, only a gym admin voids, a voided record takes
//     nothing more, and a row is never deleted directly but goes with its member.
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-physicals-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_physicals_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-physicals-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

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

const ORG_ID = 'org-physicals';
const OTHER_ORG_ID = 'org-physicals-elsewhere';
const COACH_ID = 'acct-physicals-coach';
const ADMIN_ID = 'acct-physicals-admin';
const ATHLETE_ID = 'ath-physicals-1';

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
const EXAM_DAY = addDays(TODAY, -30);

/** The gym's today as the guard reads it, at the moment of the check (a run may cross midnight). */
async function dbGymToday(client: Client): Promise<string> {
  const { rows } = await client.query(`select ((clock_timestamp() at time zone 'America/New_York')::date)::text as day`);
  return rows[0].day;
}

async function dropMigration(client: Client): Promise<void> {
  await client.query('drop table if exists pilot.athlete_physicals');
  await client.query('drop function if exists pilot.athlete_physicals_guard()');
}

/** Full production schema, two gyms, a coach, an admin, the same athlete id in each gym. */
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
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Physical Test Athlete', '1980-01-01', '75', 'active', 'contact', true, $3, now(), now())`,
      [org, ATHLETE_ID, COACH_ID],
    );
  }
  if (preMigration) await dropMigration(client);
  return client;
}

type PhysicalFields = Partial<{
  organization_id: string;
  form_kind: string;
  exam_date: string;
  signer_credential: string;
  outcome: string | null;
  eye_exam_on: string | null;
  ekg_result: string | null;
  ekg_on: string | null;
  note: string;
  rescinded_on: string | null;
  recorded_by_role: string;
  voided_at: string | null;
  voided_by_account_id: string | null;
  voided_by_role: string | null;
  void_reason: string | null;
}>;

let physicalCounter = 0;
/** An athlete-form physical, cleared without restriction, unless the fields say otherwise. */
async function insertPhysical(client: Client, fields: PhysicalFields = {}): Promise<string> {
  physicalCounter += 1;
  const id = `00000000-0000-4000-8000-${String(physicalCounter).padStart(12, '0')}`;
  const pick = <K extends keyof PhysicalFields>(key: K, fallback: PhysicalFields[K]) =>
    (key in fields ? fields[key] : fallback);
  await client.query(
    `insert into pilot.athlete_physicals
       (organization_id, physical_id, athlete_id, form_kind, exam_date, signer_credential, outcome,
        eye_exam_on, ekg_result, ekg_on, note, rescinded_on, rescinded_by_account_id, rescinded_at,
        recorded_by_account_id, recorded_by_role, voided_at, voided_by_account_id, voided_by_role, void_reason)
     values ($1, $2::uuid, $3, $4, $5::date, $6, $7, $8::date, $9, $10::date, $11, $12::date, $13, $14::timestamptz,
             $15, $16, $17::timestamptz, $18, $19, $20)`,
    [
      fields.organization_id ?? ORG_ID,
      id,
      ATHLETE_ID,
      fields.form_kind ?? 'usab_athlete',
      fields.exam_date ?? EXAM_DAY,
      fields.signer_credential ?? 'MD',
      pick('outcome', 'cleared_without_restriction'),
      pick('eye_exam_on', null),
      pick('ekg_result', null),
      pick('ekg_on', null),
      fields.note ?? '',
      pick('rescinded_on', null),
      fields.rescinded_on ? COACH_ID : null,
      fields.rescinded_on ? new Date().toISOString() : null,
      COACH_ID,
      fields.recorded_by_role ?? 'coach',
      fields.voided_at ?? null,
      fields.voided_by_account_id ?? null,
      fields.voided_by_role ?? null,
      fields.void_reason ?? null,
    ],
  );
  return id;
}

function updatePhysical(client: Client, id: string, set: string, values: unknown[] = []) {
  return client.query(`update pilot.athlete_physicals set ${set} where organization_id = $1 and physical_id = $2::uuid`, [
    ORG_ID,
    id,
    ...values,
  ]);
}

/** A rescission, signed the way the app will sign it. */
function rescind(client: Client, id: string, day: string, recorder = COACH_ID) {
  return updatePhysical(
    client,
    id,
    `rescinded_on = $3::date, rescinded_by_account_id = $4, rescinded_at = clock_timestamp()`,
    [day, recorder],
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

describe('athlete-physicals migration: apply and readiness', () => {
  test('creates the table from nothing; a re-apply changes nothing and keeps rows', async () => {
    const client = await freshDatabase('physicals_fresh', { preMigration: true });
    try {
      expect((await client.query(`select to_regclass('pilot.athlete_physicals') as t`)).rows[0].t).toBeNull();
      await applyMigrationTransaction(client, migrationSql);
      await applyMigrationTransaction(client, migrationSql);
      await insertPhysical(client);
      await applyMigrationTransaction(client, migrationSql);
      expect((await client.query('select count(*)::int as n from pilot.athlete_physicals')).rows[0].n).toBe(1);
    } finally {
      await client.end();
    }
  });

  // Each break is refused by readiness and each repair passes again before the next.
  // `create table if not exists` does not repair a table it finds; an empty
  // table is recreated whole ('RECREATE').
  const READINESS_BREAKS: Array<[string, string, string]> = [
    ...[
      'pilot_athlete_physicals_form_check',
      'pilot_athlete_physicals_signer_check',
      'pilot_athlete_physicals_ekg_result_check',
      'pilot_athlete_physicals_note_check',
      'pilot_athlete_physicals_athlete_fk',
      'pilot_athlete_physicals_masters_signer_check',
      'pilot_athlete_physicals_outcome_check',
      'pilot_athlete_physicals_masters_extras_check',
      'pilot_athlete_physicals_ekg_check',
      'pilot_athlete_physicals_rescind_check',
      'pilot_athlete_physicals_recorded_role_check',
      'pilot_athlete_physicals_void_check',
    ].map((name): [string, string, string] => [name, `alter table pilot.athlete_physicals drop constraint ${name}`, 'RECREATE']),
    ['the index', 'drop index pilot.idx_athlete_physicals_athlete', 'MIGRATION'],
    ['the trigger disabled', 'alter table pilot.athlete_physicals disable trigger trg_athlete_physicals_guard',
      'alter table pilot.athlete_physicals enable trigger trg_athlete_physicals_guard'],
    ['the trigger firing in replica mode only', 'alter table pilot.athlete_physicals enable replica trigger trg_athlete_physicals_guard',
      'alter table pilot.athlete_physicals enable trigger trg_athlete_physicals_guard'],
    ['the trigger', 'drop trigger trg_athlete_physicals_guard on pilot.athlete_physicals', 'MIGRATION'],
    ['the table', 'drop table pilot.athlete_physicals', 'MIGRATION'],
  ];

  test.each(READINESS_BREAKS)('the real runner REFUSES a database with %s broken, and passes once repaired', async (label, breakSql, repairSql) => {
    const client = await freshDatabase(`physicals_ready_${READINESS_BREAKS.findIndex(([name]) => name === label)}`);
    try {
      await expect(applyMigrationTransaction(client, 'select 1')).resolves.toBeUndefined();
      await client.query(breakSql);
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/ATHLETE_PHYSICALS_TABLE_NOT_READY/);
      if (repairSql === 'RECREATE') {
        await client.query('drop table pilot.athlete_physicals');
        await applyMigrationTransaction(client, migrationSql);
      } else if (repairSql === 'MIGRATION') {
        await applyMigrationTransaction(client, migrationSql);
      } else {
        await client.query(repairSql);
      }
      await expect(applyMigrationTransaction(client, 'select 1')).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
  });

  test('the real runner refuses a database without the migration', async () => {
    const client = await freshDatabase('physicals_dropped');
    try {
      await dropMigration(client);
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/ATHLETE_PHYSICALS_TABLE_NOT_READY/);
    } finally {
      await client.end();
    }
  });

  test('a re-run restores a check weakened under its own name, and keeps the rows', async () => {
    const client = await freshDatabase('physicals_restore');
    try {
      const kept = await insertPhysical(client);
      for (const name of ['outcome_check', 'void_check', 'rescind_check']) {
        await client.query(`alter table pilot.athlete_physicals drop constraint pilot_athlete_physicals_${name}`);
        await client.query(`alter table pilot.athlete_physicals add constraint pilot_athlete_physicals_${name} check (true)`);
      }
      await applyMigrationTransaction(client, migrationSql);
      await expect(insertPhysical(client, { outcome: null })).rejects.toThrow(/pilot_athlete_physicals_outcome_check/);
      await expect(
        updatePhysical(client, kept, `voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = 'coach', void_reason = 'x'`, [ADMIN_ID]),
      ).rejects.toThrow(/pilot_athlete_physicals_void_check/);
      await expect(rescind(client, await insertPhysical(client, { outcome: 'not_cleared' }), EXAM_DAY)).rejects.toThrow(
        /pilot_athlete_physicals_rescind_check/,
      );
      const { rows } = await client.query(`select physical_id::text from pilot.athlete_physicals where physical_id = $1::uuid`, [kept]);
      expect(rows).toHaveLength(1);
    } finally {
      await client.end();
    }
  });
});

describe('athlete physicals: what each form allows', () => {
  test('outcomes as each form prints them; a commission physical has none', async () => {
    const client = await freshDatabase('physicals_outcomes');
    try {
      for (const outcome of [
        'cleared_without_restriction', 'cleared_with_recommendation', 'not_cleared', 'not_cleared_until_evaluation',
      ]) {
        await expect(insertPhysical(client, { outcome })).resolves.toBeDefined();
      }
      for (const outcome of ['fit_to_box', 'not_fit_to_box']) {
        await expect(insertPhysical(client, { form_kind: 'usab_masters', outcome })).resolves.toBeDefined();
      }
      await expect(insertPhysical(client, { form_kind: 'commission_annual', outcome: null })).resolves.toBeDefined();

      await expect(insertPhysical(client, { outcome: 'fit_to_box' })).rejects.toThrow(/pilot_athlete_physicals_outcome_check/);
      await expect(insertPhysical(client, { form_kind: 'usab_masters', outcome: 'not_cleared' })).rejects.toThrow(
        /pilot_athlete_physicals_outcome_check/,
      );
      await expect(insertPhysical(client, { outcome: null })).rejects.toThrow(/pilot_athlete_physicals_outcome_check/);
      await expect(insertPhysical(client, { form_kind: 'usab_masters', outcome: null })).rejects.toThrow(
        /pilot_athlete_physicals_outcome_check/,
      );
      // "Cleared" is derived by the app, never stored.
      for (const formKind of ['usab_athlete', 'usab_masters']) {
        await expect(insertPhysical(client, { form_kind: formKind, outcome: 'cleared' })).rejects.toThrow(
          /pilot_athlete_physicals_outcome_check/,
        );
      }
      await expect(insertPhysical(client, { form_kind: 'commission_annual', outcome: 'cleared_without_restriction' })).rejects.toThrow(
        /pilot_athlete_physicals_outcome_check/,
      );
      await expect(insertPhysical(client, { form_kind: 'state_license', outcome: null })).rejects.toThrow(
        /pilot_athlete_physicals_form_check/,
      );
    } finally {
      await client.end();
    }
  });

  test('signer by form: athlete MD, DO, NP or PA; Masters MD or DO; never a chiropractor', async () => {
    const client = await freshDatabase('physicals_signer');
    try {
      for (const signer of ['MD', 'DO', 'NP', 'PA']) {
        await expect(insertPhysical(client, { signer_credential: signer })).resolves.toBeDefined();
        await expect(
          insertPhysical(client, { form_kind: 'commission_annual', outcome: null, signer_credential: signer }),
        ).resolves.toBeDefined();
      }
      for (const signer of ['MD', 'DO']) {
        await expect(
          insertPhysical(client, { form_kind: 'usab_masters', outcome: 'fit_to_box', signer_credential: signer }),
        ).resolves.toBeDefined();
      }
      for (const signer of ['NP', 'PA']) {
        await expect(
          insertPhysical(client, { form_kind: 'usab_masters', outcome: 'fit_to_box', signer_credential: signer }),
        ).rejects.toThrow(/pilot_athlete_physicals_masters_signer_check/);
      }
      await expect(insertPhysical(client, { signer_credential: 'DC' })).rejects.toThrow(/pilot_athlete_physicals_signer_check/);
    } finally {
      await client.end();
    }
  });

  test('eye exam and EKG are Masters-only; an EKG result has its date; no date is in the future', async () => {
    const client = await freshDatabase('physicals_masters');
    try {
      const masters = { form_kind: 'usab_masters', outcome: 'fit_to_box' };
      await expect(
        insertPhysical(client, { ...masters, eye_exam_on: EXAM_DAY, ekg_result: 'passed', ekg_on: EXAM_DAY }),
      ).resolves.toBeDefined();
      await expect(insertPhysical(client, { ...masters, ekg_result: 'failed', ekg_on: EXAM_DAY })).resolves.toBeDefined();
      await expect(insertPhysical(client, { eye_exam_on: EXAM_DAY })).rejects.toThrow(
        /pilot_athlete_physicals_masters_extras_check/,
      );
      await expect(insertPhysical(client, { ekg_result: 'passed', ekg_on: EXAM_DAY })).rejects.toThrow(
        /pilot_athlete_physicals_masters_extras_check/,
      );
      const commission = { form_kind: 'commission_annual', outcome: null };
      await expect(insertPhysical(client, { ...commission, eye_exam_on: EXAM_DAY })).rejects.toThrow(
        /pilot_athlete_physicals_masters_extras_check/,
      );
      await expect(insertPhysical(client, { ...commission, ekg_result: 'passed', ekg_on: EXAM_DAY })).rejects.toThrow(
        /pilot_athlete_physicals_masters_extras_check/,
      );
      await expect(insertPhysical(client, { ...masters, ekg_result: 'passed' })).rejects.toThrow(/pilot_athlete_physicals_ekg_check/);
      await expect(insertPhysical(client, { ...masters, ekg_on: EXAM_DAY })).rejects.toThrow(/pilot_athlete_physicals_ekg_check/);
      await expect(insertPhysical(client, { ...masters, ekg_result: 'normal', ekg_on: EXAM_DAY })).rejects.toThrow(
        /pilot_athlete_physicals_ekg_result_check/,
      );

      // Today is allowed and tomorrow is not, for every date, whatever the
      // session's time zone: the guard reads New York's day, not the server's
      // or the session's (Kiritimati is ahead of New York, GMT+12 behind it,
      // so at any hour one of them is on a different day).
      for (const zone of ['Pacific/Kiritimati', 'Etc/GMT+12']) {
        await client.query(`set time zone '${zone}'`);
        const today = await dbGymToday(client);
        const tomorrow = addDays(today, 1);
        await expect(insertPhysical(client, { exam_date: today })).resolves.toBeDefined();
        await expect(insertPhysical(client, { ...masters, eye_exam_on: today })).resolves.toBeDefined();
        await expect(insertPhysical(client, { ...masters, ekg_result: 'passed', ekg_on: today })).resolves.toBeDefined();
        await expect(insertPhysical(client, { exam_date: tomorrow })).rejects.toThrow(/ATHLETE_PHYSICAL_DATE_IN_FUTURE/);
        await expect(insertPhysical(client, { ...masters, eye_exam_on: tomorrow })).rejects.toThrow(
          /ATHLETE_PHYSICAL_DATE_IN_FUTURE/,
        );
        await expect(
          insertPhysical(client, { ...masters, ekg_result: 'passed', ekg_on: tomorrow }),
        ).rejects.toThrow(/ATHLETE_PHYSICAL_DATE_IN_FUTURE/);
      }
      await client.query('reset time zone');
      await expect(insertPhysical(client, { note: 'x'.repeat(500) })).resolves.toBeDefined();
      await expect(insertPhysical(client, { note: 'x'.repeat(501) })).rejects.toThrow(/pilot_athlete_physicals_note_check/);
    } finally {
      await client.end();
    }
  });
});

describe('athlete physicals: rescission, fixed facts, void, delete, tenancy', () => {
  test('a rescission is set once with its recorder, not before the exam, not in the future', async () => {
    const client = await freshDatabase('physicals_rescind');
    try {
      await expect(insertPhysical(client, { rescinded_on: EXAM_DAY })).rejects.toThrow(/ATHLETE_PHYSICAL_INSERT_RESCINDED/);
      const id = await insertPhysical(client);
      // Each part of the rescission comes with the others, or none does.
      for (const [set, values] of [
        [`rescinded_on = $3::date`, [TODAY]],
        [`rescinded_on = $3::date, rescinded_at = clock_timestamp()`, [TODAY]],
        [`rescinded_on = $3::date, rescinded_by_account_id = $4`, [TODAY, COACH_ID]],
        [`rescinded_by_account_id = $3`, [COACH_ID]],
        [`rescinded_at = clock_timestamp()`, []],
      ] as Array<[string, unknown[]]>) {
        await expect(updatePhysical(client, id, set, values)).rejects.toThrow(/pilot_athlete_physicals_rescind_check/);
      }
      await expect(rescind(client, id, addDays(EXAM_DAY, -1))).rejects.toThrow(/pilot_athlete_physicals_rescind_check/);
      const today = await dbGymToday(client);
      await expect(rescind(client, id, addDays(today, 1))).rejects.toThrow(/ATHLETE_PHYSICAL_DATE_IN_FUTURE/);
      await rescind(client, id, today, ADMIN_ID);
      await expect(rescind(client, id, addDays(today, -1))).rejects.toThrow(/ATHLETE_PHYSICAL_SET_ONCE/);
      // Each part, changed alone, is refused too.
      for (const set of [
        `rescinded_on = rescinded_on - 1`,
        `rescinded_at = rescinded_at - interval '1 hour'`,
        `rescinded_by_account_id = '${COACH_ID}'`,
      ]) {
        await expect(updatePhysical(client, id, set)).rejects.toThrow(/ATHLETE_PHYSICAL_SET_ONCE/);
      }
      // A rescission on the exam day itself is accepted.
      await rescind(client, await insertPhysical(client), EXAM_DAY);
      // Only a clearance is rescinded: a not-cleared outcome or a commission physical has none.
      for (const fields of [
        { outcome: 'not_cleared' },
        { outcome: 'not_cleared_until_evaluation' },
        { form_kind: 'usab_masters', outcome: 'not_fit_to_box' },
        { form_kind: 'commission_annual', outcome: null },
      ] as PhysicalFields[]) {
        const notCleared = await insertPhysical(client, fields);
        await expect(rescind(client, notCleared, TODAY)).rejects.toThrow(/pilot_athlete_physicals_rescind_check/);
      }
      for (const fields of [
        { outcome: 'cleared_with_recommendation' },
        { form_kind: 'usab_masters', outcome: 'fit_to_box' },
      ] as PhysicalFields[]) {
        await rescind(client, await insertPhysical(client, fields), TODAY);
      }
      await expect(updatePhysical(client, id, `rescinded_by_account_id = $3`, [COACH_ID])).rejects.toThrow(
        /ATHLETE_PHYSICAL_SET_ONCE/,
      );
    } finally {
      await client.end();
    }
  });

  test('facts are fixed; only a gym admin voids, with a reason; a voided record takes nothing more', async () => {
    const client = await freshDatabase('physicals_void');
    try {
      await expect(
        insertPhysical(client, {
          voided_at: new Date().toISOString(),
          voided_by_account_id: ADMIN_ID,
          voided_by_role: 'organization_admin',
          void_reason: 'wrong member',
        }),
      ).rejects.toThrow(/ATHLETE_PHYSICAL_INSERT_VOIDED/);
      for (const role of ['organization_admin', 'admin']) {
        await expect(insertPhysical(client, { recorded_by_role: role })).resolves.toBeDefined();
      }
      await expect(insertPhysical(client, { recorded_by_role: 'athlete' })).rejects.toThrow(
        /pilot_athlete_physicals_recorded_role_check/,
      );

      const id = await insertPhysical(client);
      for (const set of [
        `outcome = 'not_cleared'`,
        `exam_date = exam_date - 1`,
        `signer_credential = 'DO'`,
        `form_kind = 'commission_annual', outcome = null`,
        `note = 'changed'`,
        `recorded_by_role = 'admin'`,
        `recorded_by_account_id = '${ADMIN_ID}'`,
        `recorded_at = recorded_at - interval '1 day'`,
        `athlete_id = 'ath-elsewhere'`,
        `physical_id = '00000000-0000-4000-8000-999999999999'`,
        // The same athlete id exists in the other gym: a physical never moves there.
        `organization_id = '${OTHER_ORG_ID}'`,
      ]) {
        await expect(updatePhysical(client, id, set)).rejects.toThrow(/ATHLETE_PHYSICAL_FIXED_FIELDS/);
      }

      // The void group comes whole: each part missing is refused; a reason of
      // 500 characters is accepted, 501 refused.
      const scratch = await insertPhysical(client);
      for (const [set, values] of [
        [`voided_at = clock_timestamp(), voided_by_role = 'admin', void_reason = 'x'`, []],
        [`voided_by_account_id = $3, voided_by_role = 'admin', void_reason = 'x'`, [ADMIN_ID]],
        [`voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = 'admin', void_reason = $4`, [ADMIN_ID, 'x'.repeat(501)]],
      ] as Array<[string, unknown[]]>) {
        await expect(updatePhysical(client, scratch, set, values)).rejects.toThrow(/pilot_athlete_physicals_void_check/);
      }
      await updatePhysical(
        client,
        scratch,
        `voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = 'admin', void_reason = $4`,
        [ADMIN_ID, 'x'.repeat(500)],
      );
      // Each part of a void, changed alone, is refused.
      for (const set of [
        `voided_at = voided_at - interval '1 hour'`,
        `voided_by_account_id = '${COACH_ID}'`,
        `voided_by_role = 'organization_admin'`,
        `void_reason = 'another reason'`,
      ]) {
        await expect(updatePhysical(client, scratch, set)).rejects.toThrow(/ATHLETE_PHYSICAL_VOIDED/);
      }

      const voidAs = (role: string, reason: string | null) =>
        updatePhysical(
          client,
          id,
          `voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = $4, void_reason = $5`,
          [ADMIN_ID, role, reason],
        );
      await expect(voidAs('coach', 'wrong member')).rejects.toThrow(/pilot_athlete_physicals_void_check/);
      await expect(voidAs('organization_admin', '   ')).rejects.toThrow(/pilot_athlete_physicals_void_check/);
      // A void with no role is refused (`role in (...)` alone is null, and a CHECK passes on null).
      await expect(
        updatePhysical(client, id, `voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = null, void_reason = 'wrong member'`, [ADMIN_ID]),
      ).rejects.toThrow(/pilot_athlete_physicals_void_check/);
      // The UPDATE that voids changes nothing else.
      await expect(
        updatePhysical(
          client,
          id,
          `voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = 'admin', void_reason = 'wrong member',
           rescinded_on = $4::date, rescinded_by_account_id = $3, rescinded_at = clock_timestamp()`,
          [ADMIN_ID, TODAY],
        ),
      ).rejects.toThrow(/ATHLETE_PHYSICAL_VOID_ONLY/);
      await voidAs('admin', 'recorded against the wrong member');
      await expect(rescind(client, id, TODAY)).rejects.toThrow(/ATHLETE_PHYSICAL_VOIDED/);
      await expect(voidAs('organization_admin', 'second reason')).rejects.toThrow(/ATHLETE_PHYSICAL_VOIDED/);
      await expect(
        updatePhysical(client, id, `voided_at = null, voided_by_account_id = null, voided_by_role = null, void_reason = null`),
      ).rejects.toThrow(/ATHLETE_PHYSICAL_VOIDED/);

      // Masters extras are fixed too; the organization_admin role voids as well.
      const masters = await insertPhysical(client, {
        form_kind: 'usab_masters', outcome: 'fit_to_box', eye_exam_on: EXAM_DAY, ekg_result: 'passed', ekg_on: EXAM_DAY,
      });
      for (const set of [`eye_exam_on = null`, `ekg_result = 'failed'`, `ekg_on = ekg_on - 1`]) {
        await expect(updatePhysical(client, masters, set)).rejects.toThrow(/ATHLETE_PHYSICAL_FIXED_FIELDS/);
      }
      await updatePhysical(
        client,
        masters,
        `voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = 'organization_admin', void_reason = 'duplicate'`,
        [ADMIN_ID],
      );
    } finally {
      await client.end();
    }
  });

  test('never deleted directly; goes with its member; each gym keeps its own', async () => {
    const client = await freshDatabase('physicals_delete');
    try {
      const id = await insertPhysical(client);
      await expect(
        client.query(`delete from pilot.athlete_physicals where organization_id = $1 and physical_id = $2::uuid`, [ORG_ID, id]),
      ).rejects.toThrow(/ATHLETE_PHYSICAL_NOT_DELETABLE/);
      const elsewhere = await insertPhysical(client, { organization_id: OTHER_ORG_ID });
      await client.query(`delete from pilot.athletes where organization_id = $1 and athlete_id = $2`, [ORG_ID, ATHLETE_ID]);
      const { rows } = await client.query(`select organization_id, physical_id::text from pilot.athlete_physicals`);
      expect(rows).toEqual([{ organization_id: OTHER_ORG_ID, physical_id: elsewhere }]);

      // A gym is never deleted around a physical: its athletes block that.
      await expect(
        client.query(`delete from pilot.organizations where organization_id = $1`, [OTHER_ORG_ID]),
      ).rejects.toThrow(/athletes_organization_id_fkey|ATHLETE_PHYSICAL_NOT_DELETABLE/);
      expect(
        (await client.query(`select count(*)::int as n from pilot.athlete_physicals where organization_id = $1`, [OTHER_ORG_ID]))
          .rows[0].n,
      ).toBe(1);
    } finally {
      await client.end();
    }
  });
});
