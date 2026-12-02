// Real PostgreSQL-backed test for the sparring-incidents migration (Backbone
// P20; lane BB-2, PR BB2-1). The migration only: the code that writes these
// rows arrives in BB2-6.
//
// What needs a real database to prove:
//   * the migration creates the table and the mouthpiece column from nothing,
//     re-applies as a no-op, and existing segments read 'unknown', never 'yes';
//   * the real runner refuses a database without the table, a guard, the
//     trigger or the mouthpiece check;
//   * the vocabularies (six types, three "involved", the 20 IOC 2020 body
//     areas, yes/no/unknown) admit exactly their values;
//   * days lost cannot be typed: only two dates, checked against the
//     segment's own sparring day (session_date, or its activity's day) and
//     the gym's today;
//   * the facts are fixed, each follow-up fact is set once and signed, a
//     voided record takes nothing more, and only a gym admin can void;
//   * a row is never deleted directly, but goes with its segment;
//   * a segment of another gym cannot be pointed at.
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-sparring-incidents-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_sparring_incidents_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-sparring-incidents-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-incidents';
const OTHER_ORG_ID = 'org-incidents-elsewhere';
const COACH_ID = 'acct-incidents-coach';
const ADMIN_ID = 'acct-incidents-admin';
const ATHLETE_ACCOUNT_ID = 'acct-incidents-athlete';
const ATHLETE_ID = 'ath-incidents-1';
const PARTNER_ID = 'ath-incidents-2';

const IOC_BODY_AREAS = [
  'head', 'neck', 'shoulder', 'upper_arm', 'elbow', 'forearm', 'wrist', 'hand',
  'chest', 'thoracic_spine', 'lumbosacral', 'abdomen', 'hip_groin', 'thigh',
  'knee', 'lower_leg', 'ankle', 'foot', 'region_unspecified', 'multiple_regions',
];
const INCIDENT_TYPES = [
  'H1_harder_than_agreed',
  'H2_knockdown_or_count',
  'H3_stopped_head_or_suspected_concussion',
  'H4_first_aid_injury',
  'H5_etiquette_breach',
  'H6_gear_failure',
];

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
const SPAR_DAY = addDays(TODAY, -10);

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
  await client.query('drop table if exists pilot.sparring_incidents');
  await client.query('drop function if exists pilot.sparring_incidents_guard()');
  await client.query('alter table pilot.sparring_exposure drop constraint if exists pilot_sparring_exposure_mouthpiece_check');
  await client.query('alter table pilot.sparring_exposure drop column if exists mouthpiece_worn');
}

/** Full production schema, two gyms, a coach, an admin, two athletes, one segment each gym. */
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
     values ($1, 'coach', $3, 'microsoft', null), ($2, 'organization_admin', $3, 'microsoft', null),
            ($4, 'athlete', $3, 'microsoft', $5)`,
    [COACH_ID, ADMIN_ID, ORG_ID, ATHLETE_ACCOUNT_ID, ATHLETE_ID],
  );
  for (const [org, athleteId] of [[ORG_ID, ATHLETE_ID], [ORG_ID, PARTNER_ID], [OTHER_ORG_ID, ATHLETE_ID]]) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Incident Test Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [org, athleteId, COACH_ID],
    );
  }
  // One unlinked segment per gym, under the SAME exposure id, so only the
  // organization keeps them apart.
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.sparring_exposure
         (organization_id, exposure_id, athlete_id, segment_number, sparring_type, time_under_impact_sec,
          partner_athlete_id, coach_observed_intensity, coach_observed_head_contact,
          supervising_coach_account_id, session_date)
       values ($1, 'seg-1', $2, 1, 'technical', 90, $3, 'moderate', 'incidental', $4, $5::date)`,
      [org, ATHLETE_ID, org === ORG_ID ? PARTNER_ID : null, COACH_ID, SPAR_DAY],
    );
  }
  if (preMigration) await dropMigration(client);
  return client;
}

type IncidentFields = Partial<{
  incident_id: string;
  organization_id: string;
  exposure_id: string;
  incident_type: string;
  involved: string;
  body_area: string | null;
  time_loss_from: string | null;
  fully_available_on: string | null;
  recorded_by_role: string;
  voided_at: string | null;
  voided_by_account_id: string | null;
  voided_by_role: string | null;
  void_reason: string | null;
}>;

let incidentCounter = 0;
async function insertIncident(client: Client, fields: IncidentFields = {}): Promise<string> {
  incidentCounter += 1;
  const id = fields.incident_id ?? `00000000-0000-4000-8000-${String(incidentCounter).padStart(12, '0')}`;
  await client.query(
    `insert into pilot.sparring_incidents
       (organization_id, incident_id, exposure_id, incident_type, involved, body_area,
        time_loss_from, fully_available_on, recorded_by_account_id, recorded_by_role,
        voided_at, voided_by_account_id, voided_by_role, void_reason,
        time_loss_recorded_by_account_id, time_loss_recorded_at, return_recorded_by_account_id, return_recorded_at)
     values ($1, $2::uuid, $3, $4, $5, $6, $7::date, $8::date, $9, $10, $11::timestamptz, $12, $13, $14,
             $15, $16::timestamptz, $17, $18::timestamptz)`,
    [
      fields.organization_id ?? ORG_ID,
      id,
      fields.exposure_id ?? 'seg-1',
      fields.incident_type ?? 'H4_first_aid_injury',
      fields.involved ?? 'athlete',
      fields.body_area ?? null,
      fields.time_loss_from ?? null,
      fields.fully_available_on ?? null,
      COACH_ID,
      fields.recorded_by_role ?? 'coach',
      fields.voided_at ?? null,
      fields.voided_by_account_id ?? null,
      fields.voided_by_role ?? null,
      fields.void_reason ?? null,
      fields.time_loss_from ? COACH_ID : null,
      fields.time_loss_from ? new Date().toISOString() : null,
      fields.fully_available_on ? COACH_ID : null,
      fields.fully_available_on ? new Date().toISOString() : null,
    ],
  );
  return id;
}

const FOLLOW_UP_GROUPS = {
  time_loss: ['time_loss_from', 'time_loss_recorded_by_account_id', 'time_loss_recorded_at'],
  return: ['fully_available_on', 'return_recorded_by_account_id', 'return_recorded_at'],
  note: ['follow_up_note', 'follow_up_recorded_by_account_id', 'follow_up_recorded_at'],
} as const;
type FollowUpGroup = keyof typeof FOLLOW_UP_GROUPS;

/** One follow-up fact, signed the way the app will sign it: the fact, its recorder, the time. */
function followUp(client: Client, id: string, group: FollowUpGroup, value: string, recorder = COACH_ID) {
  const [fact, by, at] = FOLLOW_UP_GROUPS[group];
  return client.query(
    `update pilot.sparring_incidents set ${fact} = $3, ${by} = $4, ${at} = clock_timestamp()
      where organization_id = $1 and incident_id = $2::uuid`,
    [ORG_ID, id, value, recorder],
  );
}

function updateIncident(client: Client, id: string, set: string) {
  return client.query(`update pilot.sparring_incidents set ${set} where organization_id = $1 and incident_id = $2::uuid`, [
    ORG_ID,
    id,
  ]);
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

describe('sparring-incidents migration: apply and readiness', () => {
  test('creates the table and the column from nothing; existing segments read unknown; a re-apply changes nothing', async () => {
    const client = await freshDatabase('incidents_fresh', { preMigration: true });
    try {
      expect((await client.query(`select to_regclass('pilot.sparring_incidents') as t`)).rows[0].t).toBeNull();

      await applyMigrationTransaction(client, migrationSql);
      await applyMigrationTransaction(client, migrationSql);

      const { rows } = await client.query(
        `select organization_id, mouthpiece_worn from pilot.sparring_exposure order by organization_id`,
      );
      expect(rows).toEqual([
        { organization_id: ORG_ID, mouthpiece_worn: 'unknown' },
        { organization_id: OTHER_ORG_ID, mouthpiece_worn: 'unknown' },
      ]);
      await insertIncident(client);
      await applyMigrationTransaction(client, migrationSql);
      expect((await client.query('select count(*)::int as n from pilot.sparring_incidents')).rows[0].n).toBe(1);
    } finally {
      await client.end();
    }
  });

  test('the real runner REFUSES a database without the table, a guard, the trigger or the mouthpiece check', async () => {
    const client = await freshDatabase('incidents_not_ready');
    try {
      await applyMigrationTransaction(client, 'select 1');

      await client.query('alter table pilot.sparring_incidents drop constraint pilot_sparring_incidents_body_area_check');
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/SPARRING_INCIDENTS_TABLE_NOT_READY/);
      // `create table if not exists` does not repair a table it finds; an
      // empty table is recreated whole.
      await client.query('drop table pilot.sparring_incidents');
      await applyMigrationTransaction(client, migrationSql);

      await client.query('alter table pilot.sparring_incidents disable trigger trg_sparring_incidents_guard');
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/SPARRING_INCIDENTS_TABLE_NOT_READY/);
      await client.query('alter table pilot.sparring_incidents enable trigger trg_sparring_incidents_guard');
      // A replica-only trigger does not fire on ordinary writes.
      await client.query('alter table pilot.sparring_incidents enable replica trigger trg_sparring_incidents_guard');
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/SPARRING_INCIDENTS_TABLE_NOT_READY/);
      await client.query('alter table pilot.sparring_incidents enable always trigger trg_sparring_incidents_guard');
      await applyMigrationTransaction(client, 'select 1');
      await client.query('alter table pilot.sparring_incidents enable trigger trg_sparring_incidents_guard');
      await applyMigrationTransaction(client, 'select 1');

      await client.query('drop index pilot.idx_sparring_incidents_exposure');
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/SPARRING_INCIDENTS_TABLE_NOT_READY/);
      await applyMigrationTransaction(client, migrationSql);

      await client.query('alter table pilot.sparring_exposure drop constraint pilot_sparring_exposure_mouthpiece_check');
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/SPARRING_INCIDENTS_TABLE_NOT_READY/);
      await applyMigrationTransaction(client, migrationSql);
      await applyMigrationTransaction(client, 'select 1');

      await client.query('drop table pilot.sparring_incidents');
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/SPARRING_INCIDENTS_TABLE_NOT_READY/);

      await dropMigration(client);
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/SPARRING_INCIDENTS_TABLE_NOT_READY/);
    } finally {
      await client.end();
    }
  });
});

describe('sparring incidents: vocabularies and dates', () => {
  test('each vocabulary admits exactly its values', async () => {
    const client = await freshDatabase('incidents_vocab');
    try {
      for (const incidentType of INCIDENT_TYPES) {
        await expect(insertIncident(client, { incident_type: incidentType })).resolves.toBeDefined();
      }
      for (const involved of ['athlete', 'partner', 'both']) {
        await expect(insertIncident(client, { involved })).resolves.toBeDefined();
      }
      for (const bodyArea of IOC_BODY_AREAS) {
        await expect(insertIncident(client, { body_area: bodyArea })).resolves.toBeDefined();
      }
      await expect(insertIncident(client, { incident_type: 'H7_other' })).rejects.toThrow(/pilot_sparring_incidents_type_check/);
      await expect(insertIncident(client, { involved: 'coach' })).rejects.toThrow(/pilot_sparring_incidents_involved_check/);
      await expect(insertIncident(client, { body_area: 'face' })).rejects.toThrow(/pilot_sparring_incidents_body_area_check/);
      await expect(insertIncident(client, { recorded_by_role: 'athlete' })).rejects.toThrow(
        /pilot_sparring_incidents_recorded_role_check/,
      );

      for (const value of ['yes', 'no', 'unknown']) {
        await client.query(`update pilot.sparring_exposure set mouthpiece_worn = $1 where organization_id = $2`, [value, ORG_ID]);
      }
      await expect(
        client.query(`update pilot.sparring_exposure set mouthpiece_worn = 'maybe' where organization_id = $1`, [ORG_ID]),
      ).rejects.toThrow(/pilot_sparring_exposure_mouthpiece_check/);
      await expect(
        client.query(`update pilot.sparring_exposure set mouthpiece_worn = null where organization_id = $1`, [ORG_ID]),
      ).rejects.toThrow(/null value/);
    } finally {
      await client.end();
    }
  });

  test('days lost come from two dates: day 1 is after the sparring day, a return is not before it or in the future', async () => {
    const client = await freshDatabase('incidents_dates');
    try {
      // Day 1 is the day AFTER the sparring day (IOC 2020).
      await expect(insertIncident(client, { time_loss_from: SPAR_DAY })).rejects.toThrow(/SPARRING_INCIDENT_TIME_LOSS_BEFORE_DAY_1/);
      await expect(insertIncident(client, { time_loss_from: addDays(SPAR_DAY, 1) })).resolves.toBeDefined();
      // A return with no day lost: the sparring day or the next day, time_loss_from left null.
      await expect(insertIncident(client, { fully_available_on: SPAR_DAY })).resolves.toBeDefined();
      await expect(insertIncident(client, { fully_available_on: addDays(SPAR_DAY, -1) })).rejects.toThrow(
        /SPARRING_INCIDENT_RETURN_BEFORE_DAY/,
      );
      await expect(insertIncident(client, { fully_available_on: addDays(TODAY, 1) })).rejects.toThrow(
        /SPARRING_INCIDENT_DATE_IN_FUTURE/,
      );
      // At least one day lost when both dates are on file.
      await expect(
        insertIncident(client, { time_loss_from: addDays(SPAR_DAY, 2), fully_available_on: addDays(SPAR_DAY, 2) }),
      ).rejects.toThrow(/pilot_sparring_incidents_time_loss_check/);
      await expect(
        insertIncident(client, { time_loss_from: addDays(SPAR_DAY, 1), fully_available_on: addDays(SPAR_DAY, 5) }),
      ).resolves.toBeDefined();
      // Recorded on the sparring day, day 1 is tomorrow; later than that is refused.
      await expect(insertIncident(client, { time_loss_from: addDays(TODAY, 1) })).resolves.toBeDefined();
      await expect(insertIncident(client, { time_loss_from: addDays(TODAY, 2) })).rejects.toThrow(
        /SPARRING_INCIDENT_DATE_IN_FUTURE/,
      );
      await expect(
        insertIncident(client, { time_loss_from: addDays(SPAR_DAY, 1), fully_available_on: TODAY }),
      ).resolves.toBeDefined();
      // 0 days lost only for a return on the sparring day or the next; a later
      // return without day 1 is refused, so an unknown never reads as 0.
      await expect(insertIncident(client, { fully_available_on: addDays(SPAR_DAY, 1) })).resolves.toBeDefined();
      await expect(insertIncident(client, { fully_available_on: addDays(SPAR_DAY, 2) })).rejects.toThrow(
        /SPARRING_INCIDENT_DAY_1_MISSING/,
      );

      const report = await insertIncident(client, { incident_type: 'H2_knockdown_or_count' });
      await expect(
        client.query(
          `update pilot.sparring_incidents set usab_report_filed_on = $3::date
            where organization_id = $1 and incident_id = $2::uuid`,
          [ORG_ID, report, SPAR_DAY],
        ),
      ).rejects.toThrow(/pilot_sparring_incidents_report_check/);
      await expect(
        client.query(
          `update pilot.sparring_incidents
              set usab_report_filed_on = $3::date, usab_report_recorded_by_account_id = $4,
                  usab_report_recorded_at = clock_timestamp()
            where organization_id = $1 and incident_id = $2::uuid`,
          [ORG_ID, report, addDays(SPAR_DAY, -1), COACH_ID],
        ),
      ).rejects.toThrow(/SPARRING_INCIDENT_REPORT_BEFORE_DAY/);
      await expect(
        client.query(
          `update pilot.sparring_incidents
              set usab_report_filed_on = $3::date, usab_report_recorded_by_account_id = $4,
                  usab_report_recorded_at = clock_timestamp()
            where organization_id = $1 and incident_id = $2::uuid`,
          [ORG_ID, report, addDays(TODAY, 1), COACH_ID],
        ),
      ).rejects.toThrow(/SPARRING_INCIDENT_DATE_IN_FUTURE/);
      await client.query(
        `update pilot.sparring_incidents
            set usab_report_filed_on = $3::date, usab_report_recorded_by_account_id = $4,
                usab_report_recorded_at = clock_timestamp()
          where organization_id = $1 and incident_id = $2::uuid`,
        [ORG_ID, report, TODAY, COACH_ID],
      );
      await expect(
        client.query(
          `update pilot.sparring_incidents set usab_report_filed_on = $3::date
            where organization_id = $1 and incident_id = $2::uuid`,
          [ORG_ID, report, SPAR_DAY],
        ),
      ).rejects.toThrow(/SPARRING_INCIDENT_SET_ONCE/);
      await expect(
        client.query(
          `update pilot.sparring_incidents set usab_report_recorded_by_account_id = $3
            where organization_id = $1 and incident_id = $2::uuid`,
          [ORG_ID, report, ADMIN_ID],
        ),
      ).rejects.toThrow(/SPARRING_INCIDENT_SET_ONCE/);
    } finally {
      await client.end();
    }
  });

  test('the same date rules hold when the dates arrive later, at follow-up', async () => {
    const client = await freshDatabase('incidents_followup_dates');
    try {
      const id = await insertIncident(client);
      await expect(followUp(client, id, 'time_loss', SPAR_DAY)).rejects.toThrow(
        /SPARRING_INCIDENT_TIME_LOSS_BEFORE_DAY_1/,
      );
      await expect(followUp(client, id, 'time_loss', addDays(TODAY, 2))).rejects.toThrow(
        /SPARRING_INCIDENT_DATE_IN_FUTURE/,
      );
      await expect(followUp(client, id, 'return', addDays(SPAR_DAY, -1))).rejects.toThrow(
        /SPARRING_INCIDENT_RETURN_BEFORE_DAY/,
      );
      await expect(followUp(client, id, 'return', addDays(TODAY, 1))).rejects.toThrow(
        /SPARRING_INCIDENT_DATE_IN_FUTURE/,
      );
      await expect(followUp(client, id, 'return', addDays(SPAR_DAY, 3))).rejects.toThrow(
        /SPARRING_INCIDENT_DAY_1_MISSING/,
      );
      // A return the next day is 0 days lost; day 1 can no longer be added to it.
      const quick = await insertIncident(client);
      await followUp(client, quick, 'return', addDays(SPAR_DAY, 1));
      await expect(followUp(client, quick, 'time_loss', addDays(SPAR_DAY, 1))).rejects.toThrow(
        /pilot_sparring_incidents_time_loss_check/,
      );
    } finally {
      await client.end();
    }
  });

  test('a segment linked to an activity is checked against the activity day', async () => {
    const client = await freshDatabase('incidents_linked');
    try {
      const activityDay = addDays(TODAY, -3);
      await client.query(
        `insert into pilot.activity_log
           (organization_id, activity_id, person_account_id, athlete_id, activity_domain, activity_type,
            occurred_on, duration_minutes, capture_method, recorded_by_role, recorded_by_account_id)
         values ($1, 'act-1', $2, $3, 'boxing_training', 'sparring_session', $4::date, 60, 'door_terminal', 'coach', $5)`,
        [ORG_ID, ATHLETE_ACCOUNT_ID, ATHLETE_ID, activityDay, COACH_ID],
      );
      await client.query(
        `insert into pilot.sparring_exposure
           (organization_id, exposure_id, activity_id, athlete_id, segment_number, sparring_type, time_under_impact_sec,
            coach_observed_intensity, coach_observed_head_contact, supervising_coach_account_id)
         values ($1, 'seg-linked', 'act-1', $2, 1, 'hard', 60, 'firm', 'regular', $3)`,
        [ORG_ID, ATHLETE_ID, COACH_ID],
      );
      await expect(
        insertIncident(client, { exposure_id: 'seg-linked', time_loss_from: activityDay }),
      ).rejects.toThrow(/SPARRING_INCIDENT_TIME_LOSS_BEFORE_DAY_1/);
      await expect(
        insertIncident(client, { exposure_id: 'seg-linked', time_loss_from: addDays(activityDay, 1) }),
      ).resolves.toBeDefined();
    } finally {
      await client.end();
    }
  });
});

describe('sparring incidents: fixed facts, set-once follow-up, void, delete, tenancy', () => {
  test('facts are fixed; each follow-up fact is set once and signed', async () => {
    const client = await freshDatabase('incidents_setonce');
    try {
      const id = await insertIncident(client, { incident_type: 'H4_first_aid_injury' });
      await expect(
        client.query(
          `update pilot.sparring_incidents set incident_type = 'H1_harder_than_agreed'
            where organization_id = $1 and incident_id = $2::uuid`,
          [ORG_ID, id],
        ),
      ).rejects.toThrow(/SPARRING_INCIDENT_FIXED_FIELDS/);
      await expect(
        client.query(
          `update pilot.sparring_incidents set coach_note = 'changed' where organization_id = $1 and incident_id = $2::uuid`,
          [ORG_ID, id],
        ),
      ).rejects.toThrow(/SPARRING_INCIDENT_FIXED_FIELDS/);
      for (const set of [
        `exposure_id = 'seg-other'`,
        `involved = 'both'`,
        `recorded_by_role = 'admin'`,
        `recorded_at = recorded_at - interval '1 day'`,
      ]) {
        await expect(
          client.query(`update pilot.sparring_incidents set ${set} where organization_id = $1 and incident_id = $2::uuid`, [
            ORG_ID,
            id,
          ]),
        ).rejects.toThrow(/SPARRING_INCIDENT_FIXED_FIELDS/);
      }

      // The body area is an incident fact, fixed with the rest.
      await expect(updateIncident(client, id, `body_area = 'wrist'`)).rejects.toThrow(/SPARRING_INCIDENT_FIXED_FIELDS/);

      // A follow-up fact without its recorder, or a recorder without its fact, is refused.
      await expect(updateIncident(client, id, `time_loss_from = '${addDays(SPAR_DAY, 1)}'`)).rejects.toThrow(
        /pilot_sparring_incidents_time_loss_signed_check/,
      );
      await expect(
        updateIncident(client, id, `return_recorded_by_account_id = '${COACH_ID}', return_recorded_at = clock_timestamp()`),
      ).rejects.toThrow(/pilot_sparring_incidents_return_signed_check/);
      await expect(updateIncident(client, id, `follow_up_note = 'unsigned'`)).rejects.toThrow(
        /pilot_sparring_incidents_follow_up_check/,
      );

      // Still out: day 1 on file, recorded by the coach, no return yet.
      await followUp(client, id, 'time_loss', addDays(SPAR_DAY, 1));
      // Back, recorded later by the admin: the coach stays the recorder of day 1.
      await followUp(client, id, 'return', addDays(SPAR_DAY, 8), ADMIN_ID);
      await followUp(client, id, 'note', 'back to full training', ADMIN_ID);
      const { rows } = await client.query(
        `select (fully_available_on - time_loss_from) as days_lost, time_loss_recorded_by_account_id as day_1_by,
                return_recorded_by_account_id as return_by, follow_up_recorded_by_account_id as note_by
           from pilot.sparring_incidents where organization_id = $1 and incident_id = $2::uuid`,
        [ORG_ID, id],
      );
      expect(rows[0]).toEqual({ days_lost: 7, day_1_by: COACH_ID, return_by: ADMIN_ID, note_by: ADMIN_ID });

      // Each group, once on file, changes neither its fact nor its recorder.
      await expect(followUp(client, id, 'return', addDays(SPAR_DAY, 9))).rejects.toThrow(/SPARRING_INCIDENT_SET_ONCE/);
      await expect(followUp(client, id, 'time_loss', addDays(SPAR_DAY, 2))).rejects.toThrow(/SPARRING_INCIDENT_SET_ONCE/);
      await expect(followUp(client, id, 'note', 'rewritten')).rejects.toThrow(/SPARRING_INCIDENT_SET_ONCE/);
      for (const set of [
        `time_loss_recorded_by_account_id = '${ADMIN_ID}'`,
        `return_recorded_at = clock_timestamp()`,
        `follow_up_recorded_by_account_id = '${COACH_ID}'`,
      ]) {
        await expect(updateIncident(client, id, set)).rejects.toThrow(/SPARRING_INCIDENT_SET_ONCE/);
      }
    } finally {
      await client.end();
    }
  });

  test('only a gym admin voids, with a reason; a voided record takes nothing more; nothing is recorded already voided', async () => {
    const client = await freshDatabase('incidents_void');
    try {
      await expect(
        insertIncident(client, {
          voided_at: new Date().toISOString(),
          voided_by_account_id: ADMIN_ID,
          voided_by_role: 'organization_admin',
          void_reason: 'wrong member',
        }),
      ).rejects.toThrow(/SPARRING_INCIDENT_INSERT_VOIDED/);

      const id = await insertIncident(client);
      const voidAs = (role: string, reason: string | null) =>
        client.query(
          `update pilot.sparring_incidents
              set voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = $4, void_reason = $5
            where organization_id = $1 and incident_id = $2::uuid`,
          [ORG_ID, id, ADMIN_ID, role, reason],
        );
      await expect(voidAs('coach', 'wrong member')).rejects.toThrow(/pilot_sparring_incidents_void_check/);
      await expect(voidAs('organization_admin', '   ')).rejects.toThrow(/pilot_sparring_incidents_void_check/);
      // A void with no role is refused (`role in (...)` alone is null, and a CHECK passes on null).
      await expect(
        updateIncident(client, id, `voided_at = clock_timestamp(), voided_by_account_id = '${ADMIN_ID}', voided_by_role = null, void_reason = 'wrong member'`),
      ).rejects.toThrow(/pilot_sparring_incidents_void_check/);
      // The UPDATE that voids changes nothing else (Codex review on #2311).
      const voidSet = `voided_at = clock_timestamp(), voided_by_account_id = '${ADMIN_ID}', voided_by_role = 'organization_admin', void_reason = 'wrong member'`;
      for (const extra of [
        `time_loss_from = '${addDays(SPAR_DAY, 1)}'::date, time_loss_recorded_by_account_id = '${ADMIN_ID}', time_loss_recorded_at = clock_timestamp()`,
        `fully_available_on = '${SPAR_DAY}'::date, return_recorded_by_account_id = '${ADMIN_ID}', return_recorded_at = clock_timestamp()`,
        `follow_up_note = 'late note', follow_up_recorded_by_account_id = '${ADMIN_ID}', follow_up_recorded_at = clock_timestamp()`,
        `usab_report_filed_on = '${TODAY}'::date, usab_report_recorded_by_account_id = '${ADMIN_ID}', usab_report_recorded_at = clock_timestamp()`,
      ]) {
        await expect(updateIncident(client, id, `${voidSet}, ${extra}`)).rejects.toThrow(/SPARRING_INCIDENT_VOID_ONLY/);
      }
      await voidAs('organization_admin', 'recorded against the wrong member');
      for (const [group, value] of [
        ['time_loss', addDays(SPAR_DAY, 1)],
        ['return', SPAR_DAY],
        ['note', 'late note'],
      ] as Array<[FollowUpGroup, string]>) {
        await expect(followUp(client, id, group, value, ADMIN_ID)).rejects.toThrow(/SPARRING_INCIDENT_VOIDED/);
      }
      await expect(
        client.query(
          `update pilot.sparring_incidents
              set usab_report_filed_on = $3::date, usab_report_recorded_by_account_id = $4,
                  usab_report_recorded_at = clock_timestamp()
            where organization_id = $1 and incident_id = $2::uuid`,
          [ORG_ID, id, TODAY, COACH_ID],
        ),
      ).rejects.toThrow(/SPARRING_INCIDENT_VOIDED/);
      await expect(voidAs('admin', 'second reason')).rejects.toThrow(/SPARRING_INCIDENT_VOIDED/);
      // Un-voiding is refused too.
      await expect(
        client.query(
          `update pilot.sparring_incidents
              set voided_at = null, voided_by_account_id = null, voided_by_role = null, void_reason = null
            where organization_id = $1 and incident_id = $2::uuid`,
          [ORG_ID, id],
        ),
      ).rejects.toThrow(/SPARRING_INCIDENT_VOIDED/);

      // Both admin roles record and void; the 'admin' void is accepted.
      for (const role of ['organization_admin', 'admin']) {
        await expect(insertIncident(client, { recorded_by_role: role })).resolves.toBeDefined();
      }
      const second = await insertIncident(client);
      await client.query(
        `update pilot.sparring_incidents
            set voided_at = clock_timestamp(), voided_by_account_id = $3, voided_by_role = 'admin', void_reason = 'duplicate'
          where organization_id = $1 and incident_id = $2::uuid`,
        [ORG_ID, second, ADMIN_ID],
      );
    } finally {
      await client.end();
    }
  });

  test('never deleted directly; goes with its segment; another gym\'s segment cannot be pointed at', async () => {
    const client = await freshDatabase('incidents_delete');
    try {
      const id = await insertIncident(client);
      await expect(
        client.query(`delete from pilot.sparring_incidents where organization_id = $1 and incident_id = $2::uuid`, [ORG_ID, id]),
      ).rejects.toThrow(/SPARRING_INCIDENT_NOT_DELETABLE/);

      // The other gym has a segment with the same id; the incident's gym decides which one it is.
      const elsewhere = await insertIncident(client, { organization_id: OTHER_ORG_ID });
      await expect(
        insertIncident(client, { organization_id: OTHER_ORG_ID, exposure_id: 'seg-missing' }),
      ).rejects.toThrow(/pilot_sparring_incidents_exposure_fk/);

      // Removing this gym's athlete removes the segment and its incident, not the other gym's.
      await client.query(`delete from pilot.athletes where organization_id = $1 and athlete_id = $2`, [ORG_ID, ATHLETE_ID]);
      const { rows } = await client.query(`select organization_id, incident_id::text from pilot.sparring_incidents`);
      expect(rows).toEqual([{ organization_id: OTHER_ORG_ID, incident_id: elsewhere }]);

      // A gym is never deleted around an incident: its athletes block that.
      await expect(
        client.query(`delete from pilot.organizations where organization_id = $1`, [OTHER_ORG_ID]),
      ).rejects.toThrow(/athletes_organization_id_fkey/);
    } finally {
      await client.end();
    }
  });
});
