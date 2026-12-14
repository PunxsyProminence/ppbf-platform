// Real PostgreSQL-backed test for the app-note-events migration (Backbone P14
// as SP-4, PK-01; lane BB-2, PR BB2-5). The migration only: the notes engine
// that writes these rows arrives in BB2-12.
//
// What needs a real database to prove:
//   * the migration creates the table from nothing and re-applies as a no-op;
//   * the real runner refuses a database without the table, a check, the index
//     (or one on other columns), the athlete key (or one that does not cascade)
//     or the trigger;
//   * a re-run restores a check weakened under its own name, the guard function
//     and its trigger;
//   * the nine spine note keys, six save kinds and full/badge admit exactly
//     their values; ids are never blank; the member is in the same gym;
//   * a re-run keeps a showing on a drill assignment or a workout issue (lane
//     BB2-FU, PR FU-3): the re-added save-kind check admits both;
//   * a re-run keeps a showing on a session's end (SP-14; lane SP14, PR
//     SP14-1): the re-added save-kind check admits 'session_run';
//   * the database stamps when a note was shown and when it was seen;
//   * the PK-01 lookup (the last full showing of a note for a member in the
//     rolling 7 days) reads what was shown, through its index;
//   * a showing is fixed; "seen" is set once; nothing is recorded already seen;
//     a row is never deleted directly but goes with its member.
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-app-note-events-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_app_note_events_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-app-note-events-migration.mjs');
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

const ORG_ID = 'org-notes';
const OTHER_ORG_ID = 'org-notes-elsewhere';
const COACH_ID = 'acct-notes-coach';
const ADMIN_ID = 'acct-notes-admin';
const ATHLETE_ID = 'ath-notes-1';

const NOTE_KEYS = [
  'no_current_physical', 'under_8_contact', 'not_covered_usab', 'usab_pairing', 'masters_check',
  'pro_override_docs', 'usab_incident_report', 'usab_medical_restriction', 'concussion_information',
];

const CHECKS = ['key_check', 'source_kind_check', 'source_id_check', 'display_check', 'shown_to_check', 'seen_check'].map(
  (name) => `pilot_app_note_events_${name}`,
);

async function dropMigration(client: Client): Promise<void> {
  await client.query('drop table if exists pilot.app_note_events');
  await client.query('drop function if exists pilot.app_note_events_guard()');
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
       values ($1, $2, 'Note Test Athlete', '2012-01-01', '50', 'active', 'contact', true, $3, now(), now())`,
      [org, ATHLETE_ID, COACH_ID],
    );
  }
  if (preMigration) await dropMigration(client);
  return client;
}

/** The database's own clock, exact to the microsecond, as text. */
async function dbNow(client: Client, offset = '0 seconds'): Promise<string> {
  return (await client.query(`select (clock_timestamp() + $1::interval)::text as t`, [offset])).rows[0].t;
}

/** The quoted values a check admits, read back from its definition. */
async function admittedValues(client: Client, name: string): Promise<string[]> {
  const { rows } = await client.query(
    `select pg_get_constraintdef(oid) as d from pg_constraint
      where conrelid = to_regclass('pilot.app_note_events') and conname = $1`,
    [name],
  );
  return [...(rows[0].d as string).matchAll(/'([a-z0-9_]+)'::text/g)].map((m) => m[1]).sort();
}

type EventFields = Partial<{
  organization_id: string;
  athlete_id: string;
  note_key: string;
  source_kind: string;
  source_id: string;
  display: string;
  shown_at: string;
  shown_to_account_id: string;
  seen_by_account_id: string | null;
  seen_at: string | null;
}>;

let eventCounter = 0;
/** A full showing of no_current_physical on a sparring save, unless the fields say otherwise. */
async function insertEvent(client: Client, fields: EventFields = {}): Promise<string> {
  eventCounter += 1;
  const id = `00000000-0000-4000-8000-${String(eventCounter).padStart(12, '0')}`;
  await client.query(
    `insert into pilot.app_note_events
       (organization_id, event_id, note_key, athlete_id, source_kind, source_id, display, shown_to_account_id,
        seen_by_account_id, seen_at, shown_at)
     values ($1, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, coalesce($11::timestamptz, clock_timestamp()))`,
    [
      fields.organization_id ?? ORG_ID,
      id,
      fields.note_key ?? 'no_current_physical',
      fields.athlete_id ?? ATHLETE_ID,
      fields.source_kind ?? 'sparring_exposure',
      fields.source_id ?? 'seg-1',
      fields.display ?? 'full',
      fields.shown_to_account_id ?? COACH_ID,
      fields.seen_by_account_id ?? null,
      'seen_at' in fields ? fields.seen_at : fields.seen_by_account_id ? new Date().toISOString() : null,
      fields.shown_at ?? null,
    ],
  );
  return id;
}

function updateEvent(client: Client, id: string, set: string, values: unknown[] = []) {
  return client.query(`update pilot.app_note_events set ${set} where organization_id = $1 and event_id = $2::uuid`, [
    ORG_ID,
    id,
    ...values,
  ]);
}

function deleteEvent(client: Client, id: string) {
  return client.query(`delete from pilot.app_note_events where organization_id = $1 and event_id = $2::uuid`, [ORG_ID, id]);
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

describe('app-note-events migration: apply and readiness', () => {
  test('creates the table from nothing; a re-apply changes nothing and keeps rows', async () => {
    const client = await freshDatabase('notes_fresh', { preMigration: true });
    try {
      expect((await client.query(`select to_regclass('pilot.app_note_events') as t`)).rows[0].t).toBeNull();
      await applyMigrationTransaction(client, migrationSql);
      await applyMigrationTransaction(client, migrationSql);
      await insertEvent(client);
      await applyMigrationTransaction(client, migrationSql);
      expect((await client.query('select count(*)::int as n from pilot.app_note_events')).rows[0].n).toBe(1);
    } finally {
      await client.end();
    }
  });

  // Each break, then its repair: the repair SQL (if any), then a re-run of the
  // migration (if marked). A re-run restores every check, the index and the
  // trigger; the foreign key lives in `create table` and the index is created
  // only if missing, so a wrong one is dropped first.
  type Break = [label: string, breakSql: string, repairSql: string, rerunMigration: boolean];
  const DROP_TABLE = 'drop table pilot.app_note_events';
  const READINESS_BREAKS: Break[] = [
    ...CHECKS.map((name): Break => [name, `alter table pilot.app_note_events drop constraint ${name}`, '', true]),
    ['pilot_app_note_events_athlete_fk', 'alter table pilot.app_note_events drop constraint pilot_app_note_events_athlete_fk',
      DROP_TABLE, true],
    ['the athlete key without its cascade',
      `alter table pilot.app_note_events drop constraint pilot_app_note_events_athlete_fk;
       alter table pilot.app_note_events add constraint pilot_app_note_events_athlete_fk
         foreign key (organization_id, athlete_id) references pilot.athletes(organization_id, athlete_id)`,
      DROP_TABLE, true],
    ['the index', 'drop index pilot.idx_app_note_events_member_note', '', true],
    ['the index on other columns',
      `drop index pilot.idx_app_note_events_member_note;
       create index idx_app_note_events_member_note on pilot.app_note_events(organization_id, athlete_id, shown_at)`,
      'drop index pilot.idx_app_note_events_member_note', true],
    ['the trigger disabled', 'alter table pilot.app_note_events disable trigger trg_app_note_events_guard',
      'alter table pilot.app_note_events enable trigger trg_app_note_events_guard', false],
    ['the trigger firing in replica mode only', 'alter table pilot.app_note_events enable replica trigger trg_app_note_events_guard',
      'alter table pilot.app_note_events enable trigger trg_app_note_events_guard', false],
    ['the trigger', 'drop trigger trg_app_note_events_guard on pilot.app_note_events', '', true],
    ['the table', DROP_TABLE, '', true],
  ];

  test.each(READINESS_BREAKS)(
    'the real runner REFUSES a database with %s broken, and passes once repaired',
    async (label, breakSql, repairSql, rerunMigration) => {
      const client = await freshDatabase(`notes_ready_${READINESS_BREAKS.findIndex(([name]) => name === label)}`);
      try {
        await expect(applyMigrationTransaction(client, 'select 1')).resolves.toBeUndefined();
        await client.query(breakSql);
        await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/APP_NOTE_EVENTS_TABLE_NOT_READY/);
        if (repairSql) await client.query(repairSql);
        if (rerunMigration) await applyMigrationTransaction(client, migrationSql);
        await expect(applyMigrationTransaction(client, 'select 1')).resolves.toBeUndefined();
      } finally {
        await client.end();
      }
    },
  );

  test('the trigger firing always also passes readiness', async () => {
    const client = await freshDatabase('notes_ready_always');
    try {
      await client.query('alter table pilot.app_note_events enable always trigger trg_app_note_events_guard');
      await expect(applyMigrationTransaction(client, 'select 1')).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
  });

  test('the real runner refuses a database without the migration', async () => {
    const client = await freshDatabase('notes_dropped');
    try {
      await dropMigration(client);
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/APP_NOTE_EVENTS_TABLE_NOT_READY/);
    } finally {
      await client.end();
    }
  });

  test('a re-run restores every check weakened under its own name, and keeps the rows', async () => {
    const client = await freshDatabase('notes_restore');
    try {
      const kept = await insertEvent(client);
      for (const name of CHECKS) {
        await client.query(`alter table pilot.app_note_events drop constraint ${name}`);
        await client.query(`alter table pilot.app_note_events add constraint ${name} check (true)`);
      }
      await applyMigrationTransaction(client, migrationSql);
      await expect(insertEvent(client, { note_key: 'braces' })).rejects.toThrow(/pilot_app_note_events_key_check/);
      await expect(insertEvent(client, { source_kind: 'session' })).rejects.toThrow(/pilot_app_note_events_source_kind_check/);
      await expect(insertEvent(client, { source_id: ' ' })).rejects.toThrow(/pilot_app_note_events_source_id_check/);
      await expect(insertEvent(client, { display: 'hidden' })).rejects.toThrow(/pilot_app_note_events_display_check/);
      await expect(insertEvent(client, { shown_to_account_id: ' ' })).rejects.toThrow(/pilot_app_note_events_shown_to_check/);
      await expect(updateEvent(client, kept, `seen_at = clock_timestamp()`)).rejects.toThrow(/pilot_app_note_events_seen_check/);
      const { rows } = await client.query(`select event_id::text from pilot.app_note_events where event_id = $1::uuid`, [kept]);
      expect(rows).toHaveLength(1);
    } finally {
      await client.end();
    }
  });

  test('a re-run restores the guard function and its trigger', async () => {
    const client = await freshDatabase('notes_restore_guard');
    try {
      const id = await insertEvent(client);
      // A guard that lets everything through: the edit goes in.
      await client.query(`create or replace function pilot.app_note_events_guard() returns trigger
        language plpgsql as $$ begin if tg_op = 'DELETE' then return old; end if; return new; end; $$`);
      await updateEvent(client, id, `display = 'badge'`);
      await applyMigrationTransaction(client, migrationSql);
      await expect(updateEvent(client, id, `display = 'full'`)).rejects.toThrow(/APP_NOTE_EVENT_FIXED_FIELDS/);

      // A trigger on inserts only: a delete goes through.
      await client.query('drop trigger trg_app_note_events_guard on pilot.app_note_events');
      await client.query(`create trigger trg_app_note_events_guard before insert on pilot.app_note_events
        for each row execute function pilot.app_note_events_guard()`);
      const gone = await insertEvent(client);
      await deleteEvent(client, gone);
      await applyMigrationTransaction(client, migrationSql);
      await expect(updateEvent(client, id, `display = 'full'`)).rejects.toThrow(/APP_NOTE_EVENT_FIXED_FIELDS/);
      await expect(deleteEvent(client, id)).rejects.toThrow(/APP_NOTE_EVENT_NOT_DELETABLE/);
    } finally {
      await client.end();
    }
  });
});

describe('app-note-events migration: the two staff assignment kinds (lane BB2-FU, PR FU-3)', () => {
  test('a re-run keeps showings on a drill assignment and a workout issue, and still refuses other kinds', async () => {
    const client = await freshDatabase('notes_assignment_kinds');
    try {
      const assignment = await insertEvent(client, { source_kind: 'drill_assignment', source_id: 'assignment-1' });
      const issue = await insertEvent(client, { source_kind: 'workout_issue', source_id: '00000000-0000-4000-8000-0000000000aa' });
      // The release chain re-runs this file on every dispatch, and its re-add of the save-kind check
      // validates every row. So the kinds must be widened HERE: had a later file widened them with
      // this one left narrow, this re-run would put the narrow check back and fail on these rows.
      await applyMigrationTransaction(client, migrationSql);
      const { rows } = await client.query(
        `select event_id::text as id, source_kind, source_id from pilot.app_note_events
          where event_id = any($1::uuid[]) order by source_kind`,
        [[assignment, issue]],
      );
      expect(rows).toEqual([
        { id: assignment, source_kind: 'drill_assignment', source_id: 'assignment-1' },
        { id: issue, source_kind: 'workout_issue', source_id: '00000000-0000-4000-8000-0000000000aa' },
      ]);
      await expect(insertEvent(client, { source_kind: 'session' })).rejects.toThrow(/pilot_app_note_events_source_kind_check/);
    } finally {
      await client.end();
    }
  });
});

describe('app-note-events migration: a session\'s end (SP-14; lane SP14, PR SP14-1)', () => {
  test('a re-run keeps a showing on a session run, and still refuses other kinds', async () => {
    const client = await freshDatabase('notes_session_run_kind');
    try {
      // The source id is the run's own id (pilot.session_script_runs.run_id).
      const shown = await insertEvent(client, { source_kind: 'session_run', source_id: 'ssrun-sp14' });
      // Widened HERE for the same reason as the two assignment kinds: the release chain re-runs this
      // file and its re-add of the save-kind check validates every row.
      await applyMigrationTransaction(client, migrationSql);
      const { rows } = await client.query(
        `select event_id::text as id, source_kind, source_id from pilot.app_note_events where event_id = $1::uuid`,
        [shown],
      );
      expect(rows).toEqual([{ id: shown, source_kind: 'session_run', source_id: 'ssrun-sp14' }]);
      // The negative control: this file as it was before SP14-1 (the same list without
      // 'session_run') fails that re-run, because its re-add of the check refuses the row. The
      // runner rolls back, so the row and the wide check are both still there afterwards.
      const withoutSessionRun = migrationSql.replace("'workout_issue', 'session_run')", "'workout_issue')");
      expect(withoutSessionRun).not.toBe(migrationSql);
      await expect(applyMigrationTransaction(client, withoutSessionRun)).rejects.toThrow(
        /pilot_app_note_events_source_kind_check.*is violated by some row/,
      );
      const { rows: kept } = await client.query(`select source_kind from pilot.app_note_events where event_id = $1::uuid`, [shown]);
      expect(kept).toEqual([{ source_kind: 'session_run' }]);
      expect(await admittedValues(client, 'pilot_app_note_events_source_kind_check')).toContain('session_run');
      for (const sourceKind of ['session', 'session_runs', 'Session_Run', 'run', ' session_run', 'session_run ']) {
        await expect(insertEvent(client, { source_kind: sourceKind })).rejects.toThrow(/pilot_app_note_events_source_kind_check/);
      }
    } finally {
      await client.end();
    }
  });
});

describe('app note events: vocabularies, the PK-01 lookup, seen once', () => {
  test('each vocabulary admits exactly its values; ids are never blank', async () => {
    const client = await freshDatabase('notes_vocab');
    try {
      expect(await admittedValues(client, 'pilot_app_note_events_key_check')).toEqual([...NOTE_KEYS].sort());
      expect(await admittedValues(client, 'pilot_app_note_events_source_kind_check')).toEqual(
        ['bout_record', 'drill_assignment', 'session_run', 'sparring_exposure', 'sparring_incident', 'workout_issue'],
      );
      expect(await admittedValues(client, 'pilot_app_note_events_display_check')).toEqual(['badge', 'full']);
      for (const noteKey of NOTE_KEYS) {
        await expect(insertEvent(client, { note_key: noteKey })).resolves.toBeDefined();
      }
      for (const sourceKind of ['sparring_exposure', 'sparring_incident', 'bout_record', 'drill_assignment', 'workout_issue', 'session_run']) {
        await expect(insertEvent(client, { source_kind: sourceKind })).resolves.toBeDefined();
      }
      await expect(insertEvent(client, { display: 'badge' })).resolves.toBeDefined();
      await expect(insertEvent(client, { source_id: 'x'.repeat(200) })).resolves.toBeDefined();
      await expect(insertEvent(client, { shown_to_account_id: 'x'.repeat(200) })).resolves.toBeDefined();
      await expect(insertEvent(client, { note_key: 'braces' })).rejects.toThrow(/pilot_app_note_events_key_check/);
      for (const sourceKind of [
        'session', 'drill', 'workout', 'assignment', 'Drill_Assignment', 'workout_issues', '', ' drill_assignment', 'workout_issue ',
      ]) {
        await expect(insertEvent(client, { source_kind: sourceKind })).rejects.toThrow(/pilot_app_note_events_source_kind_check/);
      }
      await expect(insertEvent(client, { display: 'hidden' })).rejects.toThrow(/pilot_app_note_events_display_check/);
      for (const blank of ['', ' ', 'x'.repeat(201)]) {
        await expect(insertEvent(client, { source_id: blank })).rejects.toThrow(/pilot_app_note_events_source_id_check/);
        await expect(insertEvent(client, { shown_to_account_id: blank })).rejects.toThrow(/pilot_app_note_events_shown_to_check/);
      }
      await expect(insertEvent(client, { athlete_id: 'ath-missing' })).rejects.toThrow(/pilot_app_note_events_athlete_fk/);
    } finally {
      await client.end();
    }
  });

  test('the database stamps when a note was shown and when it was seen, whatever the app sends', async () => {
    const client = await freshDatabase('notes_stamps');
    try {
      // An earlier time would drop the showing out of the 7 days; a later one
      // would hide the next full note (PK-01).
      const before = await dbNow(client);
      const ids = [
        await insertEvent(client, { shown_at: '2000-01-01T00:00:00Z' }),
        await insertEvent(client, { shown_at: '2999-01-01T00:00:00Z' }),
        await insertEvent(client),
      ];
      const seenFrom = await dbNow(client);
      await updateEvent(client, ids[0], `seen_by_account_id = $3, seen_at = $4::timestamptz`, [ADMIN_ID, '2000-01-01T00:00:00Z']);
      await updateEvent(client, ids[1], `seen_by_account_id = $3, seen_at = $4::timestamptz`, [ADMIN_ID, '2999-01-01T00:00:00Z']);
      await updateEvent(client, ids[2], `seen_by_account_id = $3`, [COACH_ID]);
      const { rows } = await client.query(
        `select count(*)::int as n,
                bool_and(shown_at between $1::timestamptz and $2::timestamptz) as shown_now,
                bool_and(seen_at between $2::timestamptz and clock_timestamp()) as seen_now
           from pilot.app_note_events where event_id = any($3::uuid[])`,
        [before, seenFrom, ids],
      );
      expect(rows[0]).toEqual({ n: 3, shown_now: true, seen_now: true });
    } finally {
      await client.end();
    }
  });

  test('the last full showing of a note for a member in the rolling 7 days is one indexed lookup', async () => {
    const client = await freshDatabase('notes_lookup');
    try {
      await insertEvent(client, { display: 'full' });
      await insertEvent(client, { display: 'badge' });
      await insertEvent(client, { display: 'full', note_key: 'masters_check' });
      // A full showing 8 days ago is outside the rolling 7 days (PK-01). The
      // guard stamps every showing now, so this one is written with triggers off.
      const eightDaysAgo = await dbNow(client, '-8 days');
      await client.query('set session_replication_role = replica');
      await insertEvent(client, { display: 'full', shown_at: eightDaysAgo });
      await client.query('set session_replication_role = origin');

      const member = `organization_id = '${ORG_ID}' and athlete_id = '${ATHLETE_ID}' and note_key = 'no_current_physical'`;
      const lookup = `select max(shown_at) as last_full, count(*)::int as n from pilot.app_note_events
        where ${member} and display = 'full' and shown_at > now() - interval '7 days'`;
      expect((await client.query(lookup)).rows[0].n).toBe(1);
      expect(
        (await client.query(`select count(*)::int as n from pilot.app_note_events
          where ${member} and display = 'full' and shown_at < now() - interval '7 days'`)).rows[0].n,
      ).toBe(1);

      // A gym's history: many showings of other notes, so the planner weighs a
      // real table rather than four rows.
      await client.query(
        `insert into pilot.app_note_events
           (organization_id, event_id, note_key, athlete_id, source_kind, source_id, display, shown_to_account_id)
         select $1, gen_random_uuid(), 'masters_check', $2, 'sparring_exposure', 'seg-' || g, 'badge', $3
           from generate_series(1, 2000) g`,
        [ORG_ID, ATHLETE_ID, COACH_ID],
      );
      await client.query('analyze pilot.app_note_events');
      await client.query('set enable_seqscan = off');
      const plan = (await client.query(`explain ${lookup}`)).rows.map((row) => row['QUERY PLAN']).join('\n');
      expect(plan).toContain('idx_app_note_events_member_note');
    } finally {
      await client.end();
    }
  });

  test('a showing is fixed; "seen" is set once, by anyone on the staff; nothing is recorded seen', async () => {
    const client = await freshDatabase('notes_seen');
    try {
      await expect(insertEvent(client, { seen_by_account_id: COACH_ID })).rejects.toThrow(/APP_NOTE_EVENT_INSERT_SEEN/);
      await expect(insertEvent(client, { seen_by_account_id: COACH_ID, seen_at: null })).rejects.toThrow(
        /APP_NOTE_EVENT_INSERT_SEEN/,
      );
      await expect(insertEvent(client, { seen_at: new Date().toISOString() })).rejects.toThrow(/APP_NOTE_EVENT_INSERT_SEEN/);
      const id = await insertEvent(client);
      for (const set of [
        `display = 'badge'`,
        `note_key = 'masters_check'`,
        `source_kind = 'bout_record'`,
        `source_id = 'seg-2'`,
        `shown_to_account_id = '${ADMIN_ID}'`,
        `shown_at = shown_at - interval '8 days'`,
        `event_id = '00000000-0000-4000-8000-999999999999'`,
        `athlete_id = 'ath-elsewhere'`,
        // The same athlete id exists in the other gym: a showing never moves there.
        `organization_id = '${OTHER_ORG_ID}'`,
      ]) {
        await expect(updateEvent(client, id, set)).rejects.toThrow(/APP_NOTE_EVENT_FIXED_FIELDS/);
      }
      // "Seen" names who: never a time alone, never a blank id.
      for (const [set, values] of [
        [`seen_at = clock_timestamp()`, []],
        [`seen_by_account_id = $3`, ['']],
        [`seen_by_account_id = $3`, ['  ']],
        [`seen_by_account_id = $3`, ['x'.repeat(201)]],
      ] as Array<[string, unknown[]]>) {
        await expect(updateEvent(client, id, set, values)).rejects.toThrow(/pilot_app_note_events_seen_check/);
      }
      await updateEvent(client, id, `seen_by_account_id = $3`, [ADMIN_ID]);
      for (const set of [
        `seen_by_account_id = '${COACH_ID}', seen_at = clock_timestamp()`,
        `seen_by_account_id = '${COACH_ID}'`,
        `seen_at = seen_at + interval '1 second'`,
        `seen_by_account_id = null, seen_at = null`,
      ]) {
        await expect(updateEvent(client, id, set)).rejects.toThrow(/APP_NOTE_EVENT_SET_ONCE/);
      }
    } finally {
      await client.end();
    }
  });

  test('never deleted directly; goes with its member; each gym keeps its own', async () => {
    const client = await freshDatabase('notes_delete');
    try {
      const id = await insertEvent(client);
      await expect(deleteEvent(client, id)).rejects.toThrow(/APP_NOTE_EVENT_NOT_DELETABLE/);
      const elsewhere = await insertEvent(client, { organization_id: OTHER_ORG_ID });
      await client.query(`delete from pilot.athletes where organization_id = $1 and athlete_id = $2`, [ORG_ID, ATHLETE_ID]);
      const { rows } = await client.query(`select organization_id, event_id::text from pilot.app_note_events`);
      expect(rows).toEqual([{ organization_id: OTHER_ORG_ID, event_id: elsewhere }]);

      // A gym is never deleted around a showing: its athletes block that.
      await expect(
        client.query(`delete from pilot.organizations where organization_id = $1`, [OTHER_ORG_ID]),
      ).rejects.toThrow(/athletes_organization_id_fkey|APP_NOTE_EVENT_NOT_DELETABLE/);
      expect(
        (await client.query(`select count(*)::int as n from pilot.app_note_events where organization_id = $1`, [OTHER_ORG_ID]))
          .rows[0].n,
      ).toBe(1);
    } finally {
      await client.end();
    }
  });
});
