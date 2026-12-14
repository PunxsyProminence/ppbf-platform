// Real PostgreSQL-backed test for the usab-membership migration (Backbone P12
// as SP-3; lane BB-2, PR BB2-3). The migration only: the code that writes these
// fields arrives in BB2-10.
//
// What needs a real database to prove:
//   * existing and newly imported members read not recorded (null) or
//     unknown -- never active, "with member" or "no" -- and a re-apply leaves
//     every recorded fact and its signature as they were;
//   * the type check is replaced, by definition whatever its name, by one
//     that admits masters; the roster import's insert and club-members' own
//     runner still pass;
//   * the real runner refuses each readiness break and passes once repaired;
//     a re-run restores a weakened check;
//   * each field admits exactly its values; a membership expires on 31
//     December; only an athlete row may say "also Masters";
//   * a recorded fact always carries its signature, a change is signed at a
//     later time, and other edits to the member are untouched.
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-usab-membership-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_usab_membership_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-usab-membership-migration.mjs');
const CLUB_MEMBERS_FILE = 'pilot_slice_postgres_club_members_migration.sql';
const CLUB_MEMBERS_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-club-members-migration.mjs');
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

const ORG_ID = 'org-usab';
const COACH_ID = 'acct-usab-coach';
const ATHLETE_ID = 'ath-usab-1';

async function dropMigration(client: Client): Promise<void> {
  await client.query('drop trigger if exists trg_club_members_usab_signed on pilot.club_members');
  await client.query('drop function if exists pilot.club_members_usab_signed_guard()');
  for (const name of [
    'pilot_club_members_membership_type_check',
    'pilot_club_members_also_masters_check',
    'pilot_club_members_usab_member_id_check',
    'pilot_club_members_usab_status_check',
    'pilot_club_members_usab_expires_check',
    'pilot_club_members_passbook_check',
    'pilot_club_members_professional_check',
    'pilot_club_members_usab_recorded_check',
  ]) {
    await client.query(`alter table pilot.club_members drop constraint if exists ${name}`);
  }
  for (const column of [
    'also_masters', 'usab_member_id', 'usab_status', 'usab_expires_on', 'passbook_status',
    'competed_as_professional', 'usab_recorded_by_account_id', 'usab_recorded_at',
  ]) {
    await client.query(`alter table pilot.club_members drop column if exists ${column}`);
  }
  // Put back the club-members migration's own inline check, under the name PostgreSQL gave it.
  await client.query(
    `alter table pilot.club_members add constraint club_members_membership_type_check
       check (membership_type in ('athlete', 'non_athlete', 'junior_fitness_non_contact', 'adult_fitness_non_contact'))`,
  );
}

/** Full production schema, one gym, a coach, one athlete. */
async function freshDatabase(name: string, { preMigration = false } = {}): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [
    ORG_ID,
  ]);
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id)
     values ($1, 'coach', $2, 'microsoft', null)`,
    [COACH_ID, ORG_ID],
  );
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
        emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'USAB Test Athlete', '1988-01-01', '75', 'active', 'contact', true, $3, now(), now())`,
    [ORG_ID, ATHLETE_ID, COACH_ID],
  );
  if (preMigration) await dropMigration(client);
  return client;
}

let memberCounter = 0;
/** The roster import's own insert (clubMembers.ts): it names none of the new columns. */
async function importMember(
  client: Client,
  { membershipType = 'non_athlete', athleteId = null as string | null } = {},
): Promise<string> {
  memberCounter += 1;
  const id = `mem-${memberCounter}`;
  await client.query(
    `insert into pilot.club_members
       (organization_id, member_id, athlete_id, full_name, membership_type, address_line1, city, state, postal_code, created_by_account_id)
     values ($1, $2, $3, $4, $5, '', '', '', '', $6)`,
    [ORG_ID, id, athleteId, athleteId ? null : 'Member Name', membershipType, COACH_ID],
  );
  return id;
}

function updateMember(client: Client, id: string, set: string, values: unknown[] = []) {
  return client.query(`update pilot.club_members set ${set} where organization_id = $1 and member_id = $2`, [
    ORG_ID,
    id,
    ...values,
  ]);
}

/** A USA Boxing write, signed the way the app will sign it. */
function recordUsab(client: Client, id: string, set: string, values: unknown[] = []) {
  return updateMember(
    client,
    id,
    `${set}, usab_recorded_by_account_id = '${COACH_ID}', usab_recorded_at = clock_timestamp()`,
    values,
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

const ALL_FACTS = `also_masters = true, usab_member_id = 'A1234567', usab_status = 'active', usab_expires_on = '2026-12-31',
  passbook_status = 'with_member', competed_as_professional = 'no'`;

async function readUsab(client: Client, id: string) {
  const { rows } = await client.query(
    `select membership_type, also_masters, usab_member_id, usab_status, usab_expires_on::text as usab_expires_on,
            passbook_status, competed_as_professional, usab_recorded_by_account_id, usab_recorded_at
       from pilot.club_members where organization_id = $1 and member_id = $2`,
    [ORG_ID, id],
  );
  return rows[0];
}

const NOT_RECORDED = {
  also_masters: null,
  usab_member_id: null,
  usab_status: null,
  usab_expires_on: null,
  passbook_status: 'unknown',
  competed_as_professional: 'unknown',
  usab_recorded_by_account_id: null,
  usab_recorded_at: null,
};

describe('usab-membership migration: apply and readiness', () => {
  test('existing and newly imported members read not recorded or unknown, never active, with member or no; a re-apply changes no row', async () => {
    const client = await freshDatabase('usab_fresh', { preMigration: true });
    try {
      const existing = await importMember(client, { membershipType: 'athlete', athleteId: ATHLETE_ID });
      await expect(importMember(client, { membershipType: 'masters' })).rejects.toThrow(/club_members_membership_type_check/);

      await applyMigrationTransaction(client, migrationSql);
      await applyMigrationTransaction(client, migrationSql);

      expect(await readUsab(client, existing)).toEqual({ membership_type: 'athlete', ...NOT_RECORDED });
      // The roster import's insert still works, its new rows read not recorded, and masters is now a type.
      const imported = await importMember(client, { membershipType: 'masters' });
      expect(await readUsab(client, imported)).toEqual({ membership_type: 'masters', ...NOT_RECORDED });
      const { rows: checks } = await client.query(
        `select conname from pg_constraint
          where conrelid = 'pilot.club_members'::regclass and contype = 'c' and conname like '%membership_type%'`,
      );
      expect(checks.map((row) => row.conname)).toEqual(['pilot_club_members_membership_type_check']);

      // A re-apply leaves every recorded fact and its signature as they were.
      await recordUsab(client, existing, ALL_FACTS);
      const recorded = await readUsab(client, existing);
      await applyMigrationTransaction(client, migrationSql);
      await applyMigrationTransaction(client, migrationSql);
      expect(await readUsab(client, existing)).toEqual(recorded);

      // The "all" run re-applies club-members after this: its own readiness still passes.
      const clubMembersRunner = await nativeDynamicImport(pathToFileURL(CLUB_MEMBERS_RUNNER_PATH).href);
      const applyClubMembers = clubMembersRunner.applyMigrationTransaction as (c: Client, sql: string) => Promise<void>;
      await expect(
        applyClubMembers(client, await fs.readFile(path.join(INFRA_DIR, CLUB_MEMBERS_FILE), 'utf8')),
      ).resolves.toBeUndefined();
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
  });

  // Each break is refused by readiness and each repair passes again before the next.
  const READINESS_BREAKS: Array<[string, string, string]> = [
    ['a column', 'alter table pilot.club_members drop column usab_status', 'MIGRATION'],
    ['also_masters left with a default', `alter table pilot.club_members alter column also_masters set default false`,
      'alter table pilot.club_members alter column also_masters drop default'],
    ['also_masters made NOT NULL', 'alter table pilot.club_members alter column also_masters set not null',
      'alter table pilot.club_members alter column also_masters drop not null'],
    ['the passbook default', `alter table pilot.club_members alter column passbook_status set default 'with_member'`,
      `alter table pilot.club_members alter column passbook_status set default 'unknown'`],
    ['the passbook NOT NULL', 'alter table pilot.club_members alter column passbook_status drop not null',
      'alter table pilot.club_members alter column passbook_status set not null'],
    ['the professional default', 'alter table pilot.club_members alter column competed_as_professional drop default',
      `alter table pilot.club_members alter column competed_as_professional set default 'unknown'`],
    ['the professional NOT NULL', 'alter table pilot.club_members alter column competed_as_professional drop not null',
      'alter table pilot.club_members alter column competed_as_professional set not null'],
    ...[
      'pilot_club_members_membership_type_check',
      'pilot_club_members_also_masters_check',
      'pilot_club_members_usab_member_id_check',
      'pilot_club_members_usab_status_check',
      'pilot_club_members_usab_expires_check',
      'pilot_club_members_passbook_check',
      'pilot_club_members_professional_check',
      'pilot_club_members_usab_recorded_check',
    ].map((name): [string, string, string] => [name, `alter table pilot.club_members drop constraint ${name}`, 'MIGRATION']),
    ['the named type check without masters',
      `alter table pilot.club_members drop constraint pilot_club_members_membership_type_check;
       alter table pilot.club_members add constraint pilot_club_members_membership_type_check
         check (membership_type in ('athlete', 'non_athlete', 'junior_fitness_non_contact', 'adult_fitness_non_contact'))`,
      'MIGRATION'],
    ['an old type check under its system name',
      `alter table pilot.club_members add constraint club_members_membership_type_check
         check (membership_type in ('athlete', 'non_athlete', 'junior_fitness_non_contact', 'adult_fitness_non_contact'))`,
      'MIGRATION'],
    ['an old type check under another name',
      `alter table pilot.club_members add constraint club_members_membership_type_check1
         check (membership_type in ('athlete', 'non_athlete', 'junior_fitness_non_contact', 'adult_fitness_non_contact'))`,
      'MIGRATION'],
    ['the trigger disabled', 'alter table pilot.club_members disable trigger trg_club_members_usab_signed',
      'alter table pilot.club_members enable trigger trg_club_members_usab_signed'],
    ['the trigger firing in replica mode only', 'alter table pilot.club_members enable replica trigger trg_club_members_usab_signed',
      'alter table pilot.club_members enable trigger trg_club_members_usab_signed'],
    ['the trigger', 'drop trigger trg_club_members_usab_signed on pilot.club_members', 'MIGRATION'],
  ];

  test.each(READINESS_BREAKS)('the real runner REFUSES a database with %s broken, and passes once repaired', async (_label, breakSql, repairSql) => {
    const client = await freshDatabase(`usab_ready_${READINESS_BREAKS.findIndex(([label]) => label === _label)}`);
    try {
      await expect(applyMigrationTransaction(client, 'select 1')).resolves.toBeUndefined();
      await client.query(breakSql);
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/USAB_MEMBERSHIP_NOT_READY/);
      if (repairSql === 'MIGRATION') await applyMigrationTransaction(client, migrationSql);
      else await client.query(repairSql);
      await expect(applyMigrationTransaction(client, 'select 1')).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
  });

  test('a re-run restores a weakened check to its exact definition; the runner refuses a database without the migration', async () => {
    const client = await freshDatabase('usab_restore');
    try {
      const member = await importMember(client);
      await client.query(
        `alter table pilot.club_members drop constraint pilot_club_members_usab_expires_check;
         alter table pilot.club_members add constraint pilot_club_members_usab_expires_check
           check (usab_expires_on is null or extract(day from usab_expires_on) = 31)`,
      );
      await expect(recordUsab(client, member, `usab_expires_on = '2027-01-31'`)).resolves.toBeDefined();
      await recordUsab(client, member, `usab_expires_on = null`);
      await applyMigrationTransaction(client, migrationSql);
      await expect(recordUsab(client, member, `usab_expires_on = '2027-01-31'`)).rejects.toThrow(
        /pilot_club_members_usab_expires_check/,
      );

      await dropMigration(client);
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/USAB_MEMBERSHIP_NOT_READY/);
    } finally {
      await client.end();
    }
  });
});

describe('usab membership: vocabularies and rules', () => {
  test('each field admits exactly its values', async () => {
    const client = await freshDatabase('usab_vocab');
    try {
      const athlete = await importMember(client, { membershipType: 'athlete', athleteId: ATHLETE_ID });
      const member = await importMember(client, { membershipType: 'masters' });

      for (const status of ['active', 'administrative_hold', 'medical_suspension', 'in_progress', 'suspended']) {
        await expect(recordUsab(client, member, `usab_status = $3`, [status])).resolves.toBeDefined();
      }
      await expect(recordUsab(client, member, `usab_status = 'cleared'`)).rejects.toThrow(/pilot_club_members_usab_status_check/);
      for (const passbook of ['with_member', 'sent_to_lbc', 'not_issued', 'unknown']) {
        await expect(recordUsab(client, member, `passbook_status = $3`, [passbook])).resolves.toBeDefined();
      }
      await expect(recordUsab(client, member, `passbook_status = 'lost'`)).rejects.toThrow(/pilot_club_members_passbook_check/);
      for (const professional of ['yes', 'no', 'unknown']) {
        await expect(recordUsab(client, member, `competed_as_professional = $3`, [professional])).resolves.toBeDefined();
      }
      await expect(recordUsab(client, member, `competed_as_professional = 'maybe'`)).rejects.toThrow(
        /pilot_club_members_professional_check/,
      );
      await expect(recordUsab(client, member, `competed_as_professional = null`)).rejects.toThrow(/null value/);

      // A membership expires on 31 December: not the 30th, not another month's 31st.
      await expect(recordUsab(client, member, `usab_expires_on = '2026-12-31'`)).resolves.toBeDefined();
      for (const day of ['2026-12-30', '2027-01-31']) {
        await expect(recordUsab(client, member, `usab_expires_on = $3`, [day])).rejects.toThrow(
          /pilot_club_members_usab_expires_check/,
        );
      }
      await expect(recordUsab(client, member, `usab_member_id = '  '`)).rejects.toThrow(/pilot_club_members_usab_member_id_check/);
      await expect(recordUsab(client, member, `usab_member_id = $3`, ['x'.repeat(41)])).rejects.toThrow(
        /pilot_club_members_usab_member_id_check/,
      );
      await expect(recordUsab(client, member, `usab_member_id = $3`, ['x'.repeat(40)])).resolves.toBeDefined();
      await expect(recordUsab(client, member, `usab_member_id = 'A1234567'`)).resolves.toBeDefined();

      // A 35-40 athlete may also hold Masters, or be recorded as not; no other type carries "yes".
      await expect(recordUsab(client, athlete, `also_masters = false`)).resolves.toBeDefined();
      await expect(recordUsab(client, athlete, `also_masters = true`)).resolves.toBeDefined();
      await expect(recordUsab(client, member, `also_masters = true`)).rejects.toThrow(/pilot_club_members_also_masters_check/);
      await expect(recordUsab(client, athlete, `membership_type = 'masters'`)).rejects.toThrow(
        /pilot_club_members_also_masters_check/,
      );
      await expect(importMember(client, { membershipType: 'pro' })).rejects.toThrow(/pilot_club_members_membership_type_check/);
    } finally {
      await client.end();
    }
  });

  test('a recorded USA Boxing fact always carries its signature; a change is signed at a later time; other edits are untouched', async () => {
    const client = await freshDatabase('usab_recorded');
    try {
      const member = await importMember(client);
      await expect(updateMember(client, member, `usab_recorded_by_account_id = $3`, [COACH_ID])).rejects.toThrow(
        /pilot_club_members_usab_recorded_check/,
      );
      await expect(updateMember(client, member, `usab_recorded_at = clock_timestamp()`)).rejects.toThrow(
        /pilot_club_members_usab_recorded_check/,
      );
      await recordUsab(client, member, `usab_status = 'active'`);
      const first = await readUsab(client, member);
      expect(first.usab_recorded_by_account_id).toBe(COACH_ID);

      // Unsigned changes, a signature cleared while a fact stands, a new name at the old time, a back-dated time.
      for (const set of [
        `usab_status = 'suspended'`,
        `usab_member_id = 'B7654321'`,
        `usab_expires_on = '2027-12-31'`,
        `passbook_status = 'not_issued'`,
        `competed_as_professional = 'no'`,
        `membership_type = 'adult_fitness_non_contact'`,
        `usab_recorded_by_account_id = null, usab_recorded_at = null`,
        `usab_status = 'in_progress', usab_recorded_by_account_id = 'acct-usab-other'`,
        `usab_status = 'in_progress', usab_recorded_at = '2001-01-01'`,
      ]) {
        await expect(updateMember(client, member, set)).rejects.toThrow(/USAB_MEMBERSHIP_UNSIGNED/);
      }
      const athlete = await importMember(client, { membershipType: 'athlete', athleteId: ATHLETE_ID });
      await expect(updateMember(client, athlete, `also_masters = true`)).rejects.toThrow(/USAB_MEMBERSHIP_UNSIGNED/);

      // Signed at a later time it is accepted (the database proves the stamp moved, not who wrote).
      await recordUsab(client, member, `usab_status = 'suspended'`);
      expect((await readUsab(client, member)).usab_status).toBe('suspended');
      // Two writes stamped now() in one transaction carry one time: the second is refused (the app stamps clock_timestamp()).
      await client.query('begin');
      try {
        await updateMember(client, member, `usab_status = 'active', usab_recorded_by_account_id = $3, usab_recorded_at = now()`, [COACH_ID]);
        await expect(
          updateMember(client, member, `usab_status = 'in_progress', usab_recorded_by_account_id = $3, usab_recorded_at = now()`, [COACH_ID]),
        ).rejects.toThrow(/USAB_MEMBERSHIP_UNSIGNED/);
      } finally {
        await client.query('rollback');
      }
      // Other edits to the member are untouched.
      await expect(updateMember(client, member, `city = 'Elsewhere'`)).resolves.toBeDefined();

      // A new row carrying any USA Boxing fact names its recorder; the roster import's own row needs none.
      let inserted = 0;
      const insertWith = (columns: string, values: unknown[], athleteId: string | null = null) => {
        inserted += 1;
        return client.query(
          `insert into pilot.club_members
             (organization_id, member_id, athlete_id, full_name, membership_type, created_by_account_id, ${columns})
           values ($1, $2, $3, $4, $5, $6, ${values.map((_, i) => `$${i + 7}`).join(', ')})`,
          [ORG_ID, `mem-signed-${inserted}`, athleteId, athleteId ? null : 'Member Name', athleteId ? 'athlete' : 'non_athlete', COACH_ID, ...values],
        );
      };
      await client.query(`delete from pilot.club_members where organization_id = $1 and member_id = $2`, [ORG_ID, athlete]);
      await expect(insertWith('also_masters', [true], ATHLETE_ID)).rejects.toThrow(/USAB_MEMBERSHIP_UNSIGNED/);
      for (const [column, value] of [
        ['usab_member_id', 'A1234567'],
        ['usab_status', 'active'],
        ['usab_expires_on', '2026-12-31'],
        ['passbook_status', 'with_member'],
        ['competed_as_professional', 'no'],
      ]) {
        await expect(insertWith(column, [value])).rejects.toThrow(/USAB_MEMBERSHIP_UNSIGNED/);
      }
      await expect(
        insertWith('usab_status, usab_recorded_by_account_id, usab_recorded_at', ['active', COACH_ID, new Date().toISOString()]),
      ).resolves.toBeDefined();
    } finally {
      await client.end();
    }
  });
});
