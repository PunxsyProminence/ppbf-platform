// Real PostgreSQL-backed test for the athlete-capacity-notes migration and for
// athleteCapacityNotes.ts on top of it. './db' is mocked to route into the
// embedded server (the athleteMinorLimits.pg.test.ts pattern; withTransaction
// runs a real BEGIN/COMMIT/ROLLBACK), so the module's real SQL -- and
// access.ts's, audit.ts's and achievements.ts's -- runs against real rows.
//
// What needs a real database to prove:
//   * the migration creates the table from nothing, re-applies as a no-op,
//     and the runner's readiness check refuses a database it never reached
//     or one with a guard dropped or loosened;
//   * a blank or over-long note and a non-staff author are DATABASE
//     refusals, and a note cannot name another gym's athlete;
//   * notes are history: newest first, a withdrawn note leaves the list but
//     not the table, only its author may withdraw it;
//   * an organization admin may withdraw a note once its author has left the
//     gym, and only then (OD-2026-10-10-003 ruling 4); that withdrawal is
//     audited naming the departed author, and is not mirrored;
//   * the audit row commits with the note row and rolls back with it, and
//     never reaches the SHADOW feed;
//   * only staff with an ACTIVE membership here, who reach the athlete through
//     assertActorCanAccessAthlete, may read or write -- each near-miss
//     refused, and one gym never sees another's rows for the same athlete id;
//   * the author is shown by NAME, never by account id.
//
// Disposable, local-only embedded Postgres. It NEVER connects to production
// or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows[0] ?? null;
  }),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const client = activeClient;
    await client.query('BEGIN');
    try {
      const result = await fn({ query: (text: string, values: unknown[]) => client.query(text, values) });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }),
}));

import * as accessModule from './access';
import type { ActorIdentity } from './access';
import * as auditModule from './audit';
import { addCapacityNote, listCapacityNotes, readCapacityNotes, withdrawCapacityNote } from './athleteCapacityNotes';
import { setAccountActiveStatus } from './auth';
import type { PilotRole } from './contracts';
import { ForbiddenError, NotFoundError, ValidationError } from './errors';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-capacity-notes-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_capacity_notes_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-athlete-capacity-notes-migration.mjs',
);
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-capnotes';
const OTHER_ORG_ID = 'org-capnotes-elsewhere';
const ADMIN_ID = 'acct-capnotes-admin';
const OTHER_ADMIN_ID = 'acct-capnotes-other-admin';
const COACH_ID = 'acct-capnotes-coach'; // coach of record for ATHLETE, SECOND, SHARED here
const LAPSED_COACH_ID = 'acct-capnotes-lapsed'; // membership here deactivated
const VISITING_COACH_ID = 'acct-capnotes-visiting'; // home elsewhere, member here, coverage on ATHLETE_ID only
const UNASSIGNED_COACH_ID = 'acct-capnotes-unassigned'; // active coach here, coach of record for nobody (reaches the whole gym, issue #1480)
const ATHLETE_ACCOUNT_ID = 'acct-capnotes-athlete';
const PARENT_ACCOUNT_ID = 'acct-capnotes-parent'; // linked guardian of ATHLETE_ID
const VOLUNTEER_ACCOUNT_ID = 'acct-capnotes-volunteer';
const ATHLETE_ID = 'ath-capnotes-1';
const SECOND_ATHLETE_ID = 'ath-capnotes-2';
const OTHER_ATHLETE_ID = 'ath-capnotes-other'; // the other gym's
// The same athlete id in BOTH gyms (pilot.athletes' key is composite).
const SHARED_ATHLETE_ID = 'ath-capnotes-shared';
// Coach of record: the LAPSED coach. Only the membership check refuses them.
const THIRD_ATHLETE_ID = 'ath-capnotes-3';

// login_email, from which getStaffAuthorName derives the name shown.
const COACH_EMAIL = 'jason.neale@example.org'; // -> Coach Jason Neale
const ADMIN_EMAIL = 'gym-admin@example.org'; // -> Gym Admin (an admin is not titled Coach, F-058)

function actorFor(
  accountId: string,
  role: PilotRole,
  organizationId: string = ORG_ID,
  athleteId: string | null = null,
): ActorIdentity {
  return { accountId, role, organizationId, athleteId };
}

const ADMIN = actorFor(ADMIN_ID, 'organization_admin');
const OTHER_ADMIN = actorFor(OTHER_ADMIN_ID, 'organization_admin', OTHER_ORG_ID);
const COACH = actorFor(COACH_ID, 'coach');
const LAPSED_COACH = actorFor(LAPSED_COACH_ID, 'coach');
const VISITING_COACH = actorFor(VISITING_COACH_ID, 'coach');
const UNASSIGNED_COACH = actorFor(UNASSIGNED_COACH_ID, 'coach');
// The visiting coach signed in at their OTHER gym: a coach of another gym.
const VISITING_COACH_AT_HOME = actorFor(VISITING_COACH_ID, 'coach', OTHER_ORG_ID);
const ATHLETE = actorFor(ATHLETE_ACCOUNT_ID, 'athlete', ORG_ID, ATHLETE_ID);
const GUARDIAN = actorFor(PARENT_ACCOUNT_ID, 'parent');
const VOLUNTEER = actorFor(VOLUNTEER_ACCOUNT_ID, 'volunteer');
const PLATFORM_OWNER = actorFor('acct-capnotes-owner', 'platform_owner');
const BOARD = actorFor('acct-capnotes-board', 'board');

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

/** The full production schema, two gyms, every standing the access rule distinguishes. */
async function freshDatabase(name: string, { preMigration = false } = {}): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }

  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id, login_email)
     values ($1, 'organization_admin', $10, 'microsoft', null, $13),
            ($2, 'coach',              $10, 'microsoft', null, $12),
            ($3, 'coach',              $10, 'microsoft', null, null),
            ($4, 'coach',              $11, 'microsoft', null, null),
            ($5, 'coach',              $10, 'microsoft', null, null),
            ($6, 'athlete',            $10, 'microsoft', $14, null),
            ($7, 'parent',             $10, 'microsoft', null, null),
            ($8, 'volunteer',          $10, 'microsoft', null, null),
            ($9, 'organization_admin', $11, 'microsoft', null, null)
     on conflict do nothing`,
    [ADMIN_ID, COACH_ID, LAPSED_COACH_ID, VISITING_COACH_ID, UNASSIGNED_COACH_ID,
     ATHLETE_ACCOUNT_ID, PARENT_ACCOUNT_ID, VOLUNTEER_ACCOUNT_ID, OTHER_ADMIN_ID,
     ORG_ID, OTHER_ORG_ID, COACH_EMAIL, ADMIN_EMAIL, ATHLETE_ID],
  );

  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     values ($1, $10, 'organization_admin', true),
            ($2, $10, 'coach',              true),
            ($3, $10, 'coach',              false),
            ($4, $10, 'coach',              true),
            ($4, $11, 'coach',              true),
            ($5, $10, 'coach',              true),
            ($6, $10, 'athlete',            true),
            ($7, $10, 'parent',             true),
            ($8, $10, 'volunteer',          true),
            ($9, $11, 'organization_admin', true)
     on conflict do nothing`,
    [ADMIN_ID, COACH_ID, LAPSED_COACH_ID, VISITING_COACH_ID, UNASSIGNED_COACH_ID,
     ATHLETE_ACCOUNT_ID, PARENT_ACCOUNT_ID, VOLUNTEER_ACCOUNT_ID, OTHER_ADMIN_ID,
     ORG_ID, OTHER_ORG_ID],
  );

  for (const [org, athleteId, coachId] of [
    [ORG_ID, ATHLETE_ID, COACH_ID],
    [ORG_ID, SECOND_ATHLETE_ID, COACH_ID],
    [ORG_ID, SHARED_ATHLETE_ID, COACH_ID],
    [ORG_ID, THIRD_ATHLETE_ID, LAPSED_COACH_ID],
    [OTHER_ORG_ID, OTHER_ATHLETE_ID, VISITING_COACH_ID],
    [OTHER_ORG_ID, SHARED_ATHLETE_ID, VISITING_COACH_ID],
  ] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Capacity Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
       on conflict do nothing`,
      [org, athleteId, coachId],
    );
  }

  await client.query(
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name)
     values ($1, 'parent-capnotes-1', $2, 'Linked Guardian') on conflict do nothing`,
    [ORG_ID, PARENT_ACCOUNT_ID],
  );
  await client.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
     values ($1, 'parent-capnotes-1', $2, 'parent') on conflict do nothing`,
    [ORG_ID, ATHLETE_ID],
  );
  await client.query(
    `insert into pilot.coach_coverage
       (organization_id, athlete_id, covering_coach_id, granted_by_account_id, starts_at, expires_at)
     values ($1, $2, $3, $4, now() - interval '1 hour', now() + interval '8 hours')`,
    [ORG_ID, ATHLETE_ID, VISITING_COACH_ID, ADMIN_ID],
  );

  if (preMigration) {
    await client.query('drop table if exists pilot.athlete_capacity_notes cascade');
  }
  return client;
}

/** The runner's transaction with no SQL to apply: readiness alone decides. */
function applyMutationFree(client: Client): Promise<void> {
  return applyMigrationTransaction(client, 'select 1');
}

async function migratedDatabase(name: string): Promise<Client> {
  const client = await freshDatabase(name);
  activeClient = client;
  return client;
}

function insertRaw(client: Client, overrides: Record<string, unknown> = {}) {
  return client.query(
    `insert into pilot.athlete_capacity_notes
       (organization_id, note_id, athlete_id, note, author_account_id, author_role)
     values ($1, gen_random_uuid(), $2, $3, $4, $5)`,
    [
      overrides.organization_id ?? ORG_ID,
      overrides.athlete_id ?? ATHLETE_ID,
      overrides.note ?? 'Held pace through all six rounds',
      overrides.author_account_id ?? COACH_ID,
      overrides.author_role ?? 'coach',
    ],
  );
}

async function noteCount(client: Client, { live = false } = {}): Promise<number> {
  const { rows } = await client.query(
    `select count(*)::int as n from pilot.athlete_capacity_notes ${live ? 'where deleted_at is null' : ''}`,
  );
  return rows[0].n;
}

async function auditRows(client: Client) {
  const { rows } = await client.query(
    `select event_type, actor_account_id, actor_role, organization_id, entity_id, details
       from pilot.audit_events where entity_type = 'athlete_capacity_note' order by created_at`,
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

afterEach(() => {
  activeClient = null;
  jest.restoreAllMocks();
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

describe('athlete capacity notes migration', () => {
  test('creates the table from nothing, and a re-apply leaves rows untouched', async () => {
    const client = await freshDatabase('capnotes_fresh', { preMigration: true });
    try {
      const before = await client.query(`select to_regclass('pilot.athlete_capacity_notes') as t`);
      expect(before.rows[0].t).toBeNull();

      await applyMigrationTransaction(client, migrationSql);
      await insertRaw(client);
      await applyMigrationTransaction(client, migrationSql);

      const { rows } = await client.query(`select note, author_role, deleted_at from pilot.athlete_capacity_notes`);
      expect(rows).toEqual([{ note: 'Held pace through all six rounds', author_role: 'coach', deleted_at: null }]);
    } finally {
      await client.end();
    }
  });

  test('the real runner REFUSES a database where the migration never ran', async () => {
    const client = await freshDatabase('capnotes_not_ready', { preMigration: true });
    try {
      await expect(applyMutationFree(client)).rejects.toThrow(/ATHLETE_CAPACITY_NOTES_TABLE_NOT_READY/);
    } finally {
      await client.end();
    }
  });

  test.each([
    ['the note check dropped', 'alter table pilot.athlete_capacity_notes drop constraint pilot_athlete_capacity_notes_note_check'],
    // Same words, looser predicate: the exact-text comparison is what refuses it.
    ['the note check loosened', `alter table pilot.athlete_capacity_notes drop constraint pilot_athlete_capacity_notes_note_check,
       add constraint pilot_athlete_capacity_notes_note_check check (length(note) <= 2000)`],
    ['the role check loosened', `alter table pilot.athlete_capacity_notes drop constraint pilot_athlete_capacity_notes_role_check,
       add constraint pilot_athlete_capacity_notes_role_check check (author_role in ('coach', 'organization_admin', 'admin', 'athlete'))`],
    ['the read index dropped', 'drop index pilot.idx_athlete_capacity_notes_athlete_seq'],
    ['the read index without its live-rows predicate', `drop index pilot.idx_athlete_capacity_notes_athlete_seq;
       create index idx_athlete_capacity_notes_athlete_seq on pilot.athlete_capacity_notes(organization_id, athlete_id, note_seq desc)`],
    ['the athlete foreign key dropped', 'alter table pilot.athlete_capacity_notes drop constraint pilot_athlete_capacity_notes_athlete_fk'],
    ['the athlete foreign key without cascade', `alter table pilot.athlete_capacity_notes drop constraint pilot_athlete_capacity_notes_athlete_fk,
       add constraint pilot_athlete_capacity_notes_athlete_fk foreign key (organization_id, athlete_id)
       references pilot.athletes(organization_id, athlete_id)`],
  ])('the runner refuses a table with %s, with everything else right', async (label, breakIt) => {
    const client = await freshDatabase(`capnotes_short_${label.replace(/[^a-z]+/g, '_')}`);
    try {
      await client.query(breakIt);
      await expect(applyMutationFree(client)).rejects.toThrow(/ATHLETE_CAPACITY_NOTES_TABLE_NOT_READY/);
    } finally {
      await client.end();
    }
  });

  test('the database refuses a blank note, a note over 2000 characters and a non-staff author', async () => {
    const client = await freshDatabase('capnotes_checks');
    try {
      await expect(insertRaw(client, { note: '' })).rejects.toThrow(/pilot_athlete_capacity_notes_note_check/);
      await expect(insertRaw(client, { note: '   ' })).rejects.toThrow(/pilot_athlete_capacity_notes_note_check/);
      // Tabs and line breaks alone are blank too (btrim's default strips spaces only).
      await expect(insertRaw(client, { note: '\t\n \r' })).rejects.toThrow(/pilot_athlete_capacity_notes_note_check/);
      await expect(insertRaw(client, { note: 'x'.repeat(2001) })).rejects.toThrow(/pilot_athlete_capacity_notes_note_check/);
      await expect(insertRaw(client, { author_role: 'athlete' })).rejects.toThrow(/pilot_athlete_capacity_notes_role_check/);
      await expect(insertRaw(client, { author_role: 'parent' })).rejects.toThrow(/pilot_athlete_capacity_notes_role_check/);
      await expect(insertRaw(client, { note: 'x'.repeat(2000) })).resolves.toBeDefined();
      await expect(insertRaw(client, { author_role: 'organization_admin', author_account_id: ADMIN_ID })).resolves.toBeDefined();
    } finally {
      await client.end();
    }
  });

  test('a note cannot name another gym\'s athlete, and goes with the athlete when the athlete is purged', async () => {
    const client = await freshDatabase('capnotes_fk');
    try {
      await expect(insertRaw(client, { athlete_id: OTHER_ATHLETE_ID })).rejects.toThrow(
        /pilot_athlete_capacity_notes_athlete_fk/,
      );
      await insertRaw(client, { athlete_id: SECOND_ATHLETE_ID });
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG_ID, SECOND_ATHLETE_ID]);
      expect(await noteCount(client)).toBe(0);
    } finally {
      await client.end();
    }
  });
});

describe('athleteCapacityNotes.ts against real rows', () => {
  test('no notes reads as an empty list; the author is shown by NAME, never by account id', async () => {
    const client = await migratedDatabase('capnotes_names');
    try {
      expect(await listCapacityNotes(COACH, ATHLETE_ID)).toEqual([]);

      const byCoach = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: '  Held pace through all six rounds  ' });
      const byAdmin = await addCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, note: 'Gassed after round three' });
      expect(byCoach).toMatchObject({
        athlete_id: ATHLETE_ID,
        note: 'Held pace through all six rounds',
        author_account_id: COACH_ID,
        author_role: 'coach',
        author_name: 'Coach Jason Neale',
      });
      // An admin's note is signed by name without the "Coach" title (F-058).
      expect(byAdmin).toMatchObject({ author_role: 'organization_admin', author_name: 'Gym Admin' });

      const listed = await listCapacityNotes(ADMIN, ATHLETE_ID);
      expect(listed.map((row) => row.author_name)).toEqual(['Gym Admin', 'Coach Jason Neale']);
      for (const row of listed) {
        expect(row.author_name).not.toContain(row.author_account_id);
        expect(row.author_name).not.toMatch(/acct-/);
      }
      // A note on one athlete says nothing about another.
      expect(await listCapacityNotes(COACH, SECOND_ATHLETE_ID)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('history: newest first, a withdrawn note leaves the list but not the table, and only its author withdraws it', async () => {
    const client = await migratedDatabase('capnotes_history');
    try {
      const first = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'First' });
      const second = await addCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, note: 'Second' });
      const third = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'Third' });
      expect((await listCapacityNotes(COACH, ATHLETE_ID)).map((row) => row.note_id)).toEqual(
        [third.note_id, second.note_id, first.note_id],
      );

      // The admin did not write the coach's note: refused, nothing changes.
      await expect(withdrawCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, noteId: first.note_id }))
        .rejects.toBeInstanceOf(ForbiddenError);
      // Nor may the coach withdraw the admin's: author only, both ways.
      await expect(withdrawCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, noteId: second.note_id }))
        .rejects.toBeInstanceOf(ForbiddenError);
      expect(await noteCount(client, { live: true })).toBe(3);

      await withdrawCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, noteId: first.note_id });
      expect((await listCapacityNotes(ADMIN, ATHLETE_ID)).map((row) => row.note_id)).toEqual(
        [third.note_id, second.note_id],
      );
      expect(await noteCount(client)).toBe(3);
      expect(await noteCount(client, { live: true })).toBe(2);
      const { rows } = await client.query(
        'select note, deleted_at from pilot.athlete_capacity_notes where note_id = $1',
        [first.note_id],
      );
      expect(rows[0].note).toBe('First');
      expect(rows[0].deleted_at).not.toBeNull();

      // Withdrawn already, or not this athlete's: not found, not "forbidden".
      await expect(withdrawCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, noteId: first.note_id }))
        .rejects.toBeInstanceOf(NotFoundError);
      await expect(withdrawCapacityNote({ actor: COACH, athleteId: SECOND_ATHLETE_ID, noteId: third.note_id }))
        .rejects.toBeInstanceOf(NotFoundError);
      expect(await noteCount(client, { live: true })).toBe(2);
    } finally {
      await client.end();
    }
  });

  test('two notes with the same timestamp: the one written last is newest', async () => {
    const client = await migratedDatabase('capnotes_tie');
    try {
      for (const note of ['older', 'newer']) {
        await client.query(
          `insert into pilot.athlete_capacity_notes
             (organization_id, note_id, athlete_id, note, author_account_id, author_role, created_at)
           values ($1, gen_random_uuid(), $2, $3, $4, 'coach', '2026-10-08T12:00:00Z')`,
          [ORG_ID, ATHLETE_ID, note, COACH_ID],
        );
      }
      expect((await listCapacityNotes(COACH, ATHLETE_ID)).map((row) => row.note)).toEqual(['newer', 'older']);
    } finally {
      await client.end();
    }
  });

  test('past the newest 100 the read says older notes exist; at exactly 100 it says the list is complete', async () => {
    const client = await migratedDatabase('capnotes_older');
    try {
      await client.query(
        `insert into pilot.athlete_capacity_notes
           (organization_id, note_id, athlete_id, note, author_account_id, author_role)
         select $1, gen_random_uuid(), $2, 'Note ' || n, $3, 'coach' from generate_series(1, 101) n`,
        [ORG_ID, ATHLETE_ID, COACH_ID],
      );
      const over = await readCapacityNotes(COACH, ATHLETE_ID);
      expect(over.notes).toHaveLength(100);
      expect(over.olderNotes).toBe(true);
      expect(over.notes[0].note).toBe('Note 101');
      expect(over.notes[99].note).toBe('Note 2');
      expect(await listCapacityNotes(COACH, ATHLETE_ID)).toEqual(over.notes);

      // Withdrawn notes do not count: one withdrawal leaves exactly 100 live.
      await withdrawCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, noteId: over.notes[0].note_id });
      const exact = await readCapacityNotes(COACH, ATHLETE_ID);
      expect(exact.notes).toHaveLength(100);
      expect(exact.olderNotes).toBe(false);
      expect(exact.notes[99].note).toBe('Note 1');
    } finally {
      await client.end();
    }
  });

  test('every write leaves an audit row in the same transaction, naming the athlete and not the note text', async () => {
    const client = await migratedDatabase('capnotes_audit');
    try {
      const added = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'Held pace through all six rounds' });
      await withdrawCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, noteId: added.note_id });
      const rows = await auditRows(client);
      expect(rows).toEqual([
        {
          event_type: 'create',
          actor_account_id: COACH_ID,
          actor_role: 'coach',
          organization_id: ORG_ID,
          entity_id: added.note_id,
          details: { athlete_id: ATHLETE_ID },
        },
        {
          event_type: 'update',
          actor_account_id: COACH_ID,
          actor_role: 'coach',
          organization_id: ORG_ID,
          entity_id: added.note_id,
          details: { athlete_id: ATHLETE_ID, action: 'withdraw' },
        },
      ]);
      expect(JSON.stringify(rows)).not.toContain('Held pace');
    } finally {
      await client.end();
    }
  });

  test('when the audit row cannot be written, the note row (or the withdrawal) is rolled back with it', async () => {
    const client = await migratedDatabase('capnotes_audit_rollback');
    try {
      jest.spyOn(auditModule, 'writePilotAuditEvent').mockRejectedValueOnce(new Error('audit insert failed'));
      await expect(addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'x' })).rejects.toThrow('audit insert failed');
      expect(await noteCount(client)).toBe(0);
      expect(await auditRows(client)).toEqual([]);

      // The connection is usable afterwards: the transaction was rolled back, not left open.
      const added = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'x' });
      expect(await auditRows(client)).toHaveLength(1);

      jest.spyOn(auditModule, 'writePilotAuditEvent').mockRejectedValueOnce(new Error('audit insert failed'));
      await expect(withdrawCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, noteId: added.note_id }))
        .rejects.toThrow('audit insert failed');
      expect(await noteCount(client, { live: true })).toBe(1);
      expect(await auditRows(client)).toHaveLength(1);
    } finally {
      await client.end();
    }
  });

  test('one gym never sees another gym\'s rows for the same athlete id', async () => {
    const client = await migratedDatabase('capnotes_isolation');
    try {
      // This gym's row FIRST, the other gym's SECOND: the newest row across
      // both gyms belongs to the other gym, so a read that forgot the
      // organization would list it here.
      await insertRaw(client, { organization_id: ORG_ID, athlete_id: SHARED_ATHLETE_ID, note: 'here' });
      await insertRaw(client, { organization_id: OTHER_ORG_ID, athlete_id: SHARED_ATHLETE_ID, author_account_id: VISITING_COACH_ID, note: 'there' });

      expect((await listCapacityNotes(ADMIN, SHARED_ATHLETE_ID)).map((row) => row.note)).toEqual(['here']);
      expect((await listCapacityNotes(OTHER_ADMIN, SHARED_ATHLETE_ID)).map((row) => row.note)).toEqual(['there']);

      // Writing here lands here only -- and the other gym's read does not move.
      await addCapacityNote({ actor: COACH, athleteId: SHARED_ATHLETE_ID, note: 'here again' });
      const { rows } = await client.query(
        'select organization_id, note from pilot.athlete_capacity_notes order by note_seq',
      );
      expect(rows).toEqual([
        { organization_id: ORG_ID, note: 'here' },
        { organization_id: OTHER_ORG_ID, note: 'there' },
        { organization_id: ORG_ID, note: 'here again' },
      ]);
      expect((await listCapacityNotes(ADMIN, SHARED_ATHLETE_ID)).map((row) => row.note)).toEqual(['here again', 'here']);
      expect((await listCapacityNotes(OTHER_ADMIN, SHARED_ATHLETE_ID)).map((row) => row.note)).toEqual(['there']);

      // A withdrawal names this gym's row only: the other gym's note of the
      // same id-space is untouched even by its own author id.
      const { rows: otherIds } = await client.query(
        'select note_id from pilot.athlete_capacity_notes where organization_id = $1',
        [OTHER_ORG_ID],
      );
      await expect(withdrawCapacityNote({ actor: COACH, athleteId: SHARED_ATHLETE_ID, noteId: otherIds[0].note_id }))
        .rejects.toBeInstanceOf(NotFoundError);
      expect(await noteCount(client, { live: true })).toBe(3);
    } finally {
      await client.end();
    }
  });

  // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
  test('a coach covering one athlete may write and read notes for every athlete of this gym, and none of another gym', async () => {
    const client = await migratedDatabase('capnotes_coverage');
    try {
      const row = await addCapacityNote({ actor: VISITING_COACH, athleteId: ATHLETE_ID, note: 'Covering today' });
      expect(row.author_role).toBe('coach');
      expect((await listCapacityNotes(VISITING_COACH, ATHLETE_ID)).map((r) => r.note_id)).toEqual([row.note_id]);
      // No coverage on SECOND_ATHLETE_ID: reached anyway, and the row is real.
      const second = await addCapacityNote({ actor: VISITING_COACH, athleteId: SECOND_ATHLETE_ID, note: 'Gym-wide' });
      expect((await listCapacityNotes(VISITING_COACH, SECOND_ATHLETE_ID)).map((r) => r.note_id)).toEqual([second.note_id]);
      const { rows } = await client.query(
        'select athlete_id, author_account_id from pilot.athlete_capacity_notes order by athlete_id',
      );
      expect(rows).toEqual([
        { athlete_id: ATHLETE_ID, author_account_id: VISITING_COACH_ID },
        { athlete_id: SECOND_ATHLETE_ID, author_account_id: VISITING_COACH_ID },
      ]);
      // Another gym's athlete is refused as for an org admin; nothing is written.
      await expect(listCapacityNotes(VISITING_COACH, OTHER_ATHLETE_ID)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(addCapacityNote({ actor: VISITING_COACH, athleteId: OTHER_ATHLETE_ID, note: 'x' }))
        .rejects.toBeInstanceOf(ForbiddenError);
      expect(await noteCount(client)).toBe(2);
    } finally {
      await client.end();
    }
  });

  // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
  // Authorship is unchanged: only a note's author withdraws it.
  test('an unassigned coach of the same gym may read and write a note, and withdraws only their own', async () => {
    const client = await migratedDatabase('capnotes_unassigned_allowed');
    try {
      await insertRaw(client);
      const { rows } = await client.query('select note_id from pilot.athlete_capacity_notes');
      expect((await listCapacityNotes(UNASSIGNED_COACH, ATHLETE_ID)).map((r) => r.note_id)).toEqual([rows[0].note_id]);
      const mine = await addCapacityNote({ actor: UNASSIGNED_COACH, athleteId: ATHLETE_ID, note: 'Seen today' });
      expect(mine.author_role).toBe('coach');
      expect(await noteCount(client, { live: true })).toBe(2);
      // Not the author of the existing note: still refused, nothing changes.
      await expect(withdrawCapacityNote({ actor: UNASSIGNED_COACH, athleteId: ATHLETE_ID, noteId: rows[0].note_id }))
        .rejects.toBeInstanceOf(ForbiddenError);
      expect(await noteCount(client, { live: true })).toBe(2);
      await withdrawCapacityNote({ actor: UNASSIGNED_COACH, athleteId: ATHLETE_ID, noteId: mine.note_id });
      expect(await noteCount(client, { live: true })).toBe(1);
      expect(await noteCount(client)).toBe(2);
    } finally {
      await client.end();
    }
  });

  test.each([
    // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym. The
    // same-gym unassigned coach is now admitted (test above); a coach of
    // ANOTHER gym is still refused.
    ['a coach of another gym', VISITING_COACH_AT_HOME],
    ['a coach whose membership here lapsed', LAPSED_COACH],
    ['an admin of another gym', OTHER_ADMIN],
    ['the athlete themselves', ATHLETE],
    ['their linked guardian', GUARDIAN],
    ['a volunteer', VOLUNTEER],
    ['the platform owner', PLATFORM_OWNER],
    ['the board', BOARD],
  ])('%s may neither read, write nor withdraw a note', async (_label, actor) => {
    const client = await migratedDatabase(`capnotes_deny_${actor.accountId.replace(/[^a-z]/g, '_')}`);
    try {
      await insertRaw(client);
      const { rows } = await client.query('select note_id from pilot.athlete_capacity_notes');
      await expect(listCapacityNotes(actor, ATHLETE_ID)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(addCapacityNote({ actor, athleteId: ATHLETE_ID, note: 'x' })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(withdrawCapacityNote({ actor, athleteId: ATHLETE_ID, noteId: rows[0].note_id }))
        .rejects.toBeInstanceOf(ForbiddenError);
      expect(await noteCount(client, { live: true })).toBe(1);
      expect(await auditRows(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('a coach of record whose membership here lapsed is refused -- the membership check alone does this', async () => {
    const client = await migratedDatabase('capnotes_lapsed_of_record');
    try {
      await insertRaw(client, { athlete_id: THIRD_ATHLETE_ID, author_account_id: LAPSED_COACH_ID });
      const { rows } = await client.query('select note_id from pilot.athlete_capacity_notes');
      await expect(listCapacityNotes(LAPSED_COACH, THIRD_ATHLETE_ID)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(addCapacityNote({ actor: LAPSED_COACH, athleteId: THIRD_ATHLETE_ID, note: 'x' }))
        .rejects.toBeInstanceOf(ForbiddenError);
      await expect(withdrawCapacityNote({ actor: LAPSED_COACH, athleteId: THIRD_ATHLETE_ID, noteId: rows[0].note_id }))
        .rejects.toBeInstanceOf(ForbiddenError);
      // The athlete is reachable for the gym's admin, so the refusal above is
      // the lapsed membership and not a missing athlete.
      expect(await listCapacityNotes(ADMIN, THIRD_ATHLETE_ID)).toHaveLength(1);
      expect(await noteCount(client, { live: true })).toBe(1);
    } finally {
      await client.end();
    }
  });

  test('the session role never widens reach: an account whose session says coach but whose membership here is a volunteer is refused', async () => {
    const client = await migratedDatabase('capnotes_session_role');
    try {
      // The membership row decides; a session claiming 'coach' for a
      // volunteer account reaches nothing.
      await expect(listCapacityNotes(actorFor(VOLUNTEER_ACCOUNT_ID, 'coach'), ATHLETE_ID))
        .rejects.toBeInstanceOf(ForbiddenError);
      await expect(listCapacityNotes(actorFor(VOLUNTEER_ACCOUNT_ID, 'organization_admin'), ATHLETE_ID))
        .rejects.toBeInstanceOf(ForbiddenError);
    } finally {
      await client.end();
    }
  });

  test('an outage while checking access is an error, never "not permitted"', async () => {
    const client = await migratedDatabase('capnotes_outage');
    jest
      .spyOn(accessModule, 'assertActorCanAccessAthlete')
      .mockRejectedValueOnce(new Error('connection terminated unexpectedly'));
    try {
      const attempt = listCapacityNotes(COACH, ATHLETE_ID);
      await expect(attempt).rejects.toThrow('connection terminated unexpectedly');
      await expect(attempt).rejects.not.toBeInstanceOf(ForbiddenError);
    } finally {
      await client.end();
    }
  });

  test('a deleted athlete\'s notes are unreachable, even for their coach of record', async () => {
    const client = await migratedDatabase('capnotes_deleted');
    try {
      await insertRaw(client);
      await client.query(
        'update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2',
        [ORG_ID, ATHLETE_ID],
      );
      await expect(listCapacityNotes(COACH, ATHLETE_ID)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(addCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, note: 'x' })).rejects.toBeInstanceOf(ForbiddenError);
    } finally {
      await client.end();
    }
  });

  test('the module refuses a blank or over-long note before touching the database', async () => {
    const client = await migratedDatabase('capnotes_shape');
    try {
      await expect(addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: '' })).rejects.toBeInstanceOf(ValidationError);
      await expect(addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: ' \t\n ' })).rejects.toBeInstanceOf(ValidationError);
      await expect(addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'x'.repeat(2001) })).rejects.toBeInstanceOf(ValidationError);
      // Padded text is measured after trimming.
      await expect(addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: `  ${'y'.repeat(2000)}  ` }))
        .resolves.toMatchObject({ note: 'y'.repeat(2000) });
      expect(await noteCount(client)).toBe(1);
      expect(await auditRows(client)).toHaveLength(1);
    } finally {
      await client.end();
    }
  });

  test('the audit rows are not mirrored into the SHADOW event stream or telemetry', async () => {
    // /api/pilot/shadow/events admits athletes and guardians and ties rows to
    // the athlete through details.athlete_id; whether the family sees a
    // coach's capacity notes is undecided, so the audit row stays in the
    // audit table.
    const client = await migratedDatabase('capnotes_no_mirror');
    try {
      const added = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'x' });
      await withdrawCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, noteId: added.note_id });
      expect(await auditRows(client)).toHaveLength(2);
      const events = await client.query(
        "select count(*)::int as n from pilot.shadow_events where entity_type = 'athlete_capacity_note' or event_name like '%CAPACITY_NOTE%'",
      );
      expect(events.rows[0].n).toBe(0);
      const telemetry = await client.query(
        "select count(*)::int as n from pilot.shadow_telemetry_events where dimensions->>'entity_type' = 'athlete_capacity_note'",
      );
      expect(telemetry.rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });
});

// OD-2026-10-10-003 ruling 4: "The organization admin may withdraw a
// physical-capacity note written by a coach who has left; the withdrawal is
// audited." Nothing else is opened: an active author's note stays theirs, a
// coach who is not the author is refused either way, and no text is edited.
describe('an organization admin withdraws a note whose author has left the gym', () => {
  async function mirroredRows(client: Client): Promise<number> {
    const events = await client.query(
      "select count(*)::int as n from pilot.shadow_events where entity_type = 'athlete_capacity_note' or event_name like '%CAPACITY_NOTE%'",
    );
    const telemetry = await client.query(
      "select count(*)::int as n from pilot.shadow_telemetry_events where dimensions->>'entity_type' = 'athlete_capacity_note'",
    );
    return events.rows[0].n + telemetry.rows[0].n;
  }

  test('refused while the author is active; allowed once the People screen switches the author off; audited, not mirrored; refused again after reactivation', async () => {
    const client = await migratedDatabase('capnotes_departed');
    try {
      const first = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'Held pace through all six rounds' });
      const second = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'Second' });
      const visiting = await addCapacityNote({ actor: VISITING_COACH, athleteId: ATHLETE_ID, note: 'Visiting' });

      // The author is still at the gym: the note is theirs to withdraw, and
      // the admin is told so.
      expect((await listCapacityNotes(ADMIN, ATHLETE_ID)).map((row) => row.can_withdraw)).toEqual([false, false, false]);
      await expect(withdrawCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, noteId: first.note_id }))
        .rejects.toMatchObject({
          code: 'CAPACITY_NOTE_NOT_AUTHOR',
          message: 'The coach who wrote this note is still at the gym; only they may withdraw it.',
        });
      expect(await noteCount(client, { live: true })).toBe(3);

      // The deactivation #1368's route performs, through its own helper.
      await setAccountActiveStatus(COACH_ID, ORG_ID, false);

      // What each reader is told: the admin may withdraw the departed coach's
      // notes and not the visiting coach's; the visiting coach only their own.
      const forAdmin = await listCapacityNotes(ADMIN, ATHLETE_ID);
      expect(forAdmin.map((row) => [row.note_id, row.can_withdraw])).toEqual([
        [visiting.note_id, false],
        [second.note_id, true],
        [first.note_id, true],
      ]);
      // The departed coach is still shown by name, never by account id.
      expect(forAdmin[1].author_name).toBe('Coach Jason Neale');
      const forVisiting = await listCapacityNotes(VISITING_COACH, ATHLETE_ID);
      expect(forVisiting.map((row) => [row.note_id, row.can_withdraw])).toEqual([
        [visiting.note_id, true],
        [second.note_id, false],
        [first.note_id, false],
      ]);

      // A coach who is not the author is refused even though the author left,
      // in the same words as before the author left: the refusal tells a coach
      // nothing about another coach's standing.
      await expect(withdrawCapacityNote({ actor: VISITING_COACH, athleteId: ATHLETE_ID, noteId: first.note_id }))
        .rejects.toMatchObject({
          code: 'CAPACITY_NOTE_NOT_AUTHOR',
          message: 'Only the coach who wrote a note may withdraw it.',
        });
      expect(await noteCount(client, { live: true })).toBe(3);

      await withdrawCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, noteId: first.note_id });
      const { rows } = await client.query(
        'select note, author_account_id, deleted_at from pilot.athlete_capacity_notes where note_id = $1',
        [first.note_id],
      );
      // Withdrawn, not rewritten: the coach's words and name stay on the row.
      expect(rows[0]).toMatchObject({ note: 'Held pace through all six rounds', author_account_id: COACH_ID });
      expect(rows[0].deleted_at).not.toBeNull();
      expect((await listCapacityNotes(ADMIN, ATHLETE_ID)).map((row) => row.note_id)).toEqual([visiting.note_id, second.note_id]);

      // The audit row names the admin, the note, the athlete and the departed author.
      const audit = (await auditRows(client)).filter((row) => row.event_type === 'update');
      expect(audit).toEqual([
        {
          event_type: 'update',
          actor_account_id: ADMIN_ID,
          actor_role: 'organization_admin',
          organization_id: ORG_ID,
          entity_id: first.note_id,
          details: { athlete_id: ATHLETE_ID, action: 'withdraw_departed_author', author_account_id: COACH_ID },
        },
      ]);
      expect(JSON.stringify(audit)).not.toContain('Held pace');
      expect(await mirroredRows(client)).toBe(0);

      // Back at the gym: the remaining note is the coach's again.
      await setAccountActiveStatus(COACH_ID, ORG_ID, true);
      expect((await listCapacityNotes(ADMIN, ATHLETE_ID)).map((row) => row.can_withdraw)).toEqual([false, false]);
      await expect(withdrawCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, noteId: second.note_id }))
        .rejects.toMatchObject({ code: 'CAPACITY_NOTE_NOT_AUTHOR' });
      await withdrawCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, noteId: second.note_id });
      expect(await noteCount(client, { live: true })).toBe(1);
    } finally {
      await client.end();
    }
  });

  test.each([
    ['the account is switched off', 'update pilot.accounts set active_flag = false where account_id = $1'],
    ['the account carries the deletion mark', 'update pilot.accounts set deleted_at = now() where account_id = $1'],
    ['the membership here is inactive', `update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = '${ORG_ID}'`],
    ['there is no membership row here', `delete from pilot.organization_memberships where account_id = $1 and organization_id = '${ORG_ID}'`],
  ])('"has left" is each of: %s', async (_label, sql) => {
    const client = await migratedDatabase('capnotes_left_forms');
    try {
      const added = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'x' });
      await expect(withdrawCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, noteId: added.note_id }))
        .rejects.toMatchObject({ code: 'CAPACITY_NOTE_NOT_AUTHOR' });

      await client.query(sql, [COACH_ID]);
      expect((await listCapacityNotes(ADMIN, ATHLETE_ID))[0].can_withdraw).toBe(true);
      await withdrawCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, noteId: added.note_id });
      expect(await noteCount(client, { live: true })).toBe(0);
    } finally {
      await client.end();
    }
  });

  test('a coach who changed role but is still active here has not left; a membership in ANOTHER gym does not count as being here', async () => {
    const client = await migratedDatabase('capnotes_still_here');
    try {
      const added = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'x' });
      await client.query(
        `update pilot.organization_memberships set role = 'volunteer' where account_id = $1 and organization_id = $2`,
        [COACH_ID, ORG_ID],
      );
      expect((await listCapacityNotes(ADMIN, ATHLETE_ID))[0].can_withdraw).toBe(false);
      await expect(withdrawCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, noteId: added.note_id }))
        .rejects.toMatchObject({ code: 'CAPACITY_NOTE_NOT_AUTHOR' });

      // The visiting coach keeps an active membership in their home gym; taken
      // off THIS gym, they have left it.
      const visiting = await addCapacityNote({ actor: VISITING_COACH, athleteId: ATHLETE_ID, note: 'y' });
      await client.query(
        'update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2',
        [VISITING_COACH_ID, ORG_ID],
      );
      await withdrawCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, noteId: visiting.note_id });
      expect((await listCapacityNotes(ADMIN, ATHLETE_ID)).map((row) => row.note_id)).toEqual([added.note_id]);
    } finally {
      await client.end();
    }
  });

  test('only this gym\'s organization admin, by membership AND session: every other standing is refused', async () => {
    const client = await migratedDatabase('capnotes_departed_who');
    try {
      await insertRaw(client, { author_account_id: LAPSED_COACH_ID });
      const { rows } = await client.query('select note_id from pilot.athlete_capacity_notes');
      const noteId = rows[0].note_id as string;

      // Membership here is 'coach' (covering this athlete); the session's
      // claim to be an organization admin changes nothing.
      const claimsAdmin = actorFor(VISITING_COACH_ID, 'organization_admin');
      expect((await listCapacityNotes(claimsAdmin, ATHLETE_ID))[0].can_withdraw).toBe(false);
      // Nor is a platform_owner session told it may withdraw.
      expect((await listCapacityNotes(actorFor(ADMIN_ID, 'platform_owner'), ATHLETE_ID))[0].can_withdraw).toBe(false);
      await expect(withdrawCapacityNote({ actor: claimsAdmin, athleteId: ATHLETE_ID, noteId }))
        .rejects.toMatchObject({ code: 'CAPACITY_NOTE_NOT_AUTHOR' });

      for (const actor of [
        OTHER_ADMIN,
        actorFor(OTHER_ADMIN_ID, 'organization_admin'), // the other gym's admin, aimed at this gym
        PLATFORM_OWNER,
        actorFor(ADMIN_ID, 'platform_owner', OTHER_ORG_ID),
        // A platform_owner SESSION on an account whose membership here is the
        // organization admin's: the membership alone does not carry it.
        actorFor(ADMIN_ID, 'platform_owner'),
        actorFor(ADMIN_ID, 'coach'),
        VOLUNTEER,
        BOARD,
        GUARDIAN,
        ATHLETE,
      ]) {
        await expect(withdrawCapacityNote({ actor, athleteId: ATHLETE_ID, noteId })).rejects.toBeInstanceOf(ForbiddenError);
      }
      expect(await noteCount(client, { live: true })).toBe(1);
      expect(await auditRows(client)).toEqual([]);

      await withdrawCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, noteId });
      expect(await noteCount(client, { live: true })).toBe(0);
    } finally {
      await client.end();
    }
  });

  test('a legacy \'admin\' membership is the organization admin here; a departed author who was an admin is treated like any other', async () => {
    const client = await migratedDatabase('capnotes_departed_legacy_admin');
    try {
      await client.query(
        `update pilot.organization_memberships set role = 'admin' where account_id = $1 and organization_id = $2`,
        [UNASSIGNED_COACH_ID, ORG_ID],
      );
      const legacyAdmin = actorFor(UNASSIGNED_COACH_ID, 'admin');
      const byCoach = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'x' });
      const byAdmin = await addCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, note: 'y' });

      // Both authors are still here.
      await expect(withdrawCapacityNote({ actor: legacyAdmin, athleteId: ATHLETE_ID, noteId: byCoach.note_id }))
        .rejects.toMatchObject({ code: 'CAPACITY_NOTE_NOT_AUTHOR' });
      await expect(withdrawCapacityNote({ actor: legacyAdmin, athleteId: ATHLETE_ID, noteId: byAdmin.note_id }))
        .rejects.toMatchObject({ code: 'CAPACITY_NOTE_NOT_AUTHOR' });

      await client.query(
        'update pilot.organization_memberships set active_flag = false where organization_id = $1 and account_id = any($2::text[])',
        [ORG_ID, [COACH_ID, ADMIN_ID]],
      );
      await withdrawCapacityNote({ actor: legacyAdmin, athleteId: ATHLETE_ID, noteId: byCoach.note_id });
      await withdrawCapacityNote({ actor: legacyAdmin, athleteId: ATHLETE_ID, noteId: byAdmin.note_id });
      expect(await noteCount(client, { live: true })).toBe(0);
      const withdrawals = (await auditRows(client)).filter((row) => row.event_type === 'update');
      expect(withdrawals.map((row) => [row.actor_account_id, row.actor_role, row.details.author_account_id])).toEqual([
        [UNASSIGNED_COACH_ID, 'admin', COACH_ID],
        [UNASSIGNED_COACH_ID, 'admin', ADMIN_ID],
      ]);
    } finally {
      await client.end();
    }
  });

  test('when the audit row cannot be written, the admin\'s withdrawal is rolled back with it', async () => {
    const client = await migratedDatabase('capnotes_departed_rollback');
    try {
      await insertRaw(client, { author_account_id: LAPSED_COACH_ID });
      const { rows } = await client.query('select note_id from pilot.athlete_capacity_notes');
      jest.spyOn(auditModule, 'writePilotAuditEvent').mockRejectedValueOnce(new Error('audit insert failed'));
      await expect(withdrawCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, noteId: rows[0].note_id }))
        .rejects.toThrow('audit insert failed');
      expect(await noteCount(client, { live: true })).toBe(1);
      expect(await auditRows(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });
});

describe('CAPNOTES-1: client note id and paging', () => {
  const CLIENT_ID = '4f9d2c1e-6b3a-4e8f-9c2d-1a2b3c4d5e6f';

  test('the same client id posted twice by the same author stores one note and one audit row', async () => {
    const client = await migratedDatabase('capnotes_client_id_repeat');
    try {
      const first = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'Held pace', clientNoteId: CLIENT_ID });
      const second = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'Held pace', clientNoteId: CLIENT_ID });
      expect(first.note_id).toBe(CLIENT_ID);
      expect(second.note_id).toBe(CLIENT_ID);
      expect(await noteCount(client)).toBe(1);
      expect(await auditRows(client)).toHaveLength(1);
    } finally {
      await client.end();
    }
  });

  test('an id already taken by another author, another athlete or another organization is refused with no detail, and nothing is written', async () => {
    const client = await migratedDatabase('capnotes_client_id_taken');
    try {
      await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'Held pace', clientNoteId: CLIENT_ID });
      const refusal = 'The note could not be saved.';
      // Another author (the gym's admin reaches the same athlete).
      await expect(addCapacityNote({ actor: ADMIN, athleteId: ATHLETE_ID, note: 'Other', clientNoteId: CLIENT_ID }))
        .rejects.toThrow(refusal);
      // Same author, another athlete.
      await expect(addCapacityNote({ actor: COACH, athleteId: SECOND_ATHLETE_ID, note: 'Other', clientNoteId: CLIENT_ID }))
        .rejects.toThrow(refusal);
      // Another organization.
      await expect(addCapacityNote({ actor: OTHER_ADMIN, athleteId: OTHER_ATHLETE_ID, note: 'Other', clientNoteId: CLIENT_ID }))
        .rejects.toThrow(refusal);
      await expect(addCapacityNote({ actor: OTHER_ADMIN, athleteId: OTHER_ATHLETE_ID, note: 'Other', clientNoteId: CLIENT_ID }))
        .rejects.toBeInstanceOf(ValidationError);
      expect(await noteCount(client)).toBe(1);
      expect(await auditRows(client)).toHaveLength(1);
    } finally {
      await client.end();
    }
  });

  test('a repeat of a note that was withdrawn in between is refused, not reported as saved', async () => {
    const client = await migratedDatabase('capnotes_client_id_withdrawn');
    try {
      await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'Held pace', clientNoteId: CLIENT_ID });
      await withdrawCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, noteId: CLIENT_ID });
      await expect(addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'Held pace', clientNoteId: CLIENT_ID }))
        .rejects.toThrow('The note could not be saved.');
      expect(await noteCount(client, { live: true })).toBe(0);
    } finally {
      await client.end();
    }
  });

  test('a client id that is not a v4 UUID is refused with the same refusal', async () => {
    const client = await migratedDatabase('capnotes_client_id_shape');
    try {
      for (const bad of ['not-a-uuid', '4f9d2c1e-6b3a-1e8f-9c2d-1a2b3c4d5e6f', '', CLIENT_ID + 'x']) {
        await expect(addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'x', clientNoteId: bad }))
          .rejects.toThrow('The note could not be saved.');
      }
      expect(await noteCount(client)).toBe(0);
    } finally {
      await client.end();
    }
  });

  test('a note still commits and answers saved when the name lookup fails afterwards', async () => {
    const client = await migratedDatabase('capnotes_name_fail');
    try {
      const spy = jest.spyOn(await import('./achievements'), 'getStaffAuthorName').mockRejectedValue(new Error('lookup down'));
      try {
        const row = await addCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, note: 'Held pace', clientNoteId: CLIENT_ID });
        expect(row.note_id).toBe(CLIENT_ID);
      } finally {
        spy.mockRestore();
      }
      expect(await noteCount(client)).toBe(1);
    } finally {
      await client.end();
    }
  });

  test('every note is reachable: the second page, by the last note shown, holds the rest, with nothing repeated or lost', async () => {
    const client = await migratedDatabase('capnotes_paging');
    try {
      await client.query(
        `insert into pilot.athlete_capacity_notes
           (organization_id, note_id, athlete_id, note, author_account_id, author_role)
         select $1, gen_random_uuid(), $2, 'Note ' || n, $3, 'coach' from generate_series(1, 230) n`,
        [ORG_ID, ATHLETE_ID, COACH_ID],
      );
      const p1 = await readCapacityNotes(COACH, ATHLETE_ID);
      const p2 = await readCapacityNotes(COACH, ATHLETE_ID, p1.notes[99].note_id);
      const p3 = await readCapacityNotes(COACH, ATHLETE_ID, p2.notes[99].note_id);
      expect([p1.notes.length, p2.notes.length, p3.notes.length]).toEqual([100, 100, 30]);
      expect([p1.olderNotes, p2.olderNotes, p3.olderNotes]).toEqual([true, true, false]);
      const all = [...p1.notes, ...p2.notes, ...p3.notes].map((row) => row.note);
      expect(new Set(all).size).toBe(230);
      expect(all[0]).toBe('Note 230');
      expect(all[229]).toBe('Note 1');
      // A cursor that was withdrawn since the page was shown still places the next page.
      await withdrawCapacityNote({ actor: COACH, athleteId: ATHLETE_ID, noteId: p1.notes[99].note_id });
      expect((await readCapacityNotes(COACH, ATHLETE_ID, p1.notes[99].note_id)).notes[0].note).toBe(p2.notes[0].note);
      // A cursor that is not this athlete's note is refused.
      await expect(readCapacityNotes(COACH, SECOND_ATHLETE_ID, p1.notes[0].note_id)).rejects.toBeInstanceOf(ValidationError);
      await expect(readCapacityNotes(COACH, ATHLETE_ID, 'nope')).rejects.toBeInstanceOf(ValidationError);
    } finally {
      await client.end();
    }
  });
});
