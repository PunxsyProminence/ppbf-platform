// Real PostgreSQL-backed contract test for CONF-1a: pilot.confidence_entries,
// a coach's dated entry on how sure of themselves one athlete looked at one
// moment (CAP-J-003; OVERWATCH GO on #2512, option (b)). The lane's named
// pass/fail test; CONF-1b extends it through the module and the route.
//
// What reading SQL cannot prove and this does:
//   1. the table refuses a word outside each of its two lists (a number or a
//      trait-shaped word included), blank or over-long words of the coach's
//      own, an author role outside the three, a writer without a live seat in
//      this gym in the role the row records, a child of another gym or a
//      deleted child, an entry about oneself, a day after tomorrow and an
//      entry born removed; the database stamps created_at;
//   2. an entry is fixed once written: only the removal changes, once, by the
//      author, stamped by the database; a direct DELETE is refused;
//   3. erasing the athlete takes the entries with it; purging the author's
//      account only nulls the account ids, and any other change arriving from
//      inside another trigger is refused;
//   4. the migration runs twice cleanly, and the runner's readiness read refuses
//      a table whose guard trigger is gone, and rolls back;
//   5. the table stands alone: its only foreign keys point at the gym, the
//      athlete and the accounts, nothing else points at it, and its guard
//      fires on no other table (read from the catalog), so no existing table
//      or reader is changed by it.
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-confidence-entries-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-confidence-entries-migration.mjs');
const TEST_DB_NAME = 'confidence_entries';

const BASE_SQL = 'pilot_slice_postgres.sql';
// pilot.accounts.deleted_at, which the table's writer check reads.
const DELETION_SQL = 'pilot_slice_postgres_data_retention_deletion_migration.sql';
const CONFIDENCE_SQL = 'pilot_slice_postgres_confidence_entries_migration.sql';

// Jest's CJS transform rewrites a bare import() into require(), which cannot
// load an ESM .mjs runner; same pattern as trainingAttemptPartials.pg.test.ts.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-conf';
const OTHER_ORG_ID = 'org-conf-elsewhere';
const COACH_ID = 'acct-conf-coach';
const ORG_ADMIN_ID = 'acct-conf-org-admin';
const ADMIN_ID = 'acct-conf-admin';
const ATHLETE_ACCOUNT_ID = 'acct-conf-athlete';
const PARENT_ID = 'acct-conf-parent';
const FOREIGN_COACH_ID = 'acct-conf-foreign-coach';
const LAPSED_COACH_ID = 'acct-conf-lapsed-coach';
const DELETED_COACH_ID = 'acct-conf-deleted-coach';
const PURGED_COACH_ID = 'acct-conf-purged-coach';
const SECOND_COACH_ID = 'acct-conf-second-coach';
const LEAVING_COACH_ID = 'acct-conf-leaving-coach';
const DELETING_COACH_ID = 'acct-conf-deleting-coach';
const PURGED_REMOVER_ID = 'acct-conf-purged-remover';
// An athlete login that also holds a coach seat (the F-098 leftover shape).
const SELF_COACH_ID = 'acct-conf-self-coach';
const ATHLETE_ID = 'ath-conf-1';
const ERASED_ATHLETE_ID = 'ath-conf-erased';
const FOREIGN_ATHLETE_ID = 'ath-conf-elsewhere';
const SOFT_DELETED_ATHLETE_ID = 'ath-conf-soft-deleted';

const T = 'pilot.confidence_entries';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
let entryCounter = 0;

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

function readMigration(name: string): Promise<string> {
  return fs.readFile(path.join(INFRA_DIR, name), 'utf8');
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

async function client(): Promise<Client> {
  const c = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await c.connect();
  return c;
}

async function sql<T>(text: string, params: unknown[] = []): Promise<T[]> {
  const c = await client();
  try {
    return (await c.query(text, params)).rows as T[];
  } finally {
    await c.end();
  }
}

async function seedTenancy(c: Client): Promise<void> {
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await c.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }
  const accounts: Array<[string, string, string]> = [
    [COACH_ID, 'coach', ORG_ID],
    [ORG_ADMIN_ID, 'organization_admin', ORG_ID],
    [ADMIN_ID, 'admin', ORG_ID],
    [ATHLETE_ACCOUNT_ID, 'athlete', ORG_ID],
    [PARENT_ID, 'parent', ORG_ID],
    [FOREIGN_COACH_ID, 'coach', OTHER_ORG_ID],
    [LAPSED_COACH_ID, 'coach', ORG_ID],
    [DELETED_COACH_ID, 'coach', ORG_ID],
    [PURGED_COACH_ID, 'coach', ORG_ID],
    [SECOND_COACH_ID, 'coach', ORG_ID],
    [LEAVING_COACH_ID, 'coach', ORG_ID],
    [DELETING_COACH_ID, 'coach', ORG_ID],
    [PURGED_REMOVER_ID, 'coach', ORG_ID],
    [SELF_COACH_ID, 'coach', ORG_ID],
  ];
  for (const [accountId, role, org] of accounts) {
    await c.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ($1, $2, $3, 'microsoft') on conflict do nothing`,
      [accountId, role, org],
    );
    await c.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
       values ($1, $2, $3, true) on conflict do nothing`,
      [accountId, org, role],
    );
  }
  await c.query(
    `update pilot.organization_memberships set active_flag = false where account_id = $1`,
    [LAPSED_COACH_ID],
  );
  await c.query(`update pilot.accounts set deleted_at = now() where account_id = $1`, [DELETED_COACH_ID]);
  const athletes: Array<[string, string, string]> = [
    [ORG_ID, ATHLETE_ID, COACH_ID],
    [ORG_ID, ERASED_ATHLETE_ID, COACH_ID],
    [OTHER_ORG_ID, FOREIGN_ATHLETE_ID, FOREIGN_COACH_ID],
    [ORG_ID, SOFT_DELETED_ATHLETE_ID, COACH_ID],
  ];
  for (const [org, athleteId, coachId] of athletes) {
    await c.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Confidence Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
       on conflict do nothing`,
      [org, athleteId, coachId],
    );
  }
  await c.query(`update pilot.athletes set deleted_at = now() where athlete_id = $1`, [SOFT_DELETED_ATHLETE_ID]);
  await c.query(`update pilot.accounts set athlete_id = $1 where account_id = $2`, [ATHLETE_ID, SELF_COACH_ID]);
}

interface EntryInput {
  organizationId?: string;
  athleteId?: string;
  observedOn?: string;
  moment?: string;
  looked?: string;
  whatShowedIt?: string | null;
  contextNote?: string | null;
  authorAccountId?: string | null;
  authorRole?: string;
  createdAt?: string;
  removedAt?: string | null;
  removedByAccountId?: string | null;
}

/** Inserts one entry straight into the table and returns its id. */
async function insertEntry(input: EntryInput = {}): Promise<string> {
  entryCounter += 1;
  const entryId = `00000000-0000-4000-8000-${String(entryCounter).padStart(12, '0')}`;
  await sql(
    `insert into ${T}
       (organization_id, entry_id, athlete_id, observed_on, moment, looked,
        what_showed_it, context_note, author_account_id, author_role, created_at, removed_at,
        removed_by_account_id)
     values ($1, $2, $3,
             case when $4::text = 'day-after-tomorrow' then current_date + 2 else coalesce($4::date, current_date) end, $5, $6, $7, $8, $9, $10,
             coalesce($11::timestamptz, now()), $12, $13)`,
    [
      input.organizationId ?? ORG_ID,
      entryId,
      input.athleteId ?? ATHLETE_ID,
      input.observedOn ?? null,
      input.moment ?? 'before_sparring',
      input.looked ?? 'looked_unsure',
      input.whatShowedIt === undefined ? 'Kept checking the door before the first round' : input.whatShowedIt,
      input.contextNote === undefined ? 'First spar back after two weeks off' : input.contextNote,
      input.authorAccountId === undefined ? COACH_ID : input.authorAccountId,
      input.authorRole ?? 'coach',
      input.createdAt ?? null,
      input.removedAt ?? null,
      input.removedByAccountId ?? null,
    ],
  );
  return entryId;
}

async function entry(entryId: string): Promise<Record<string, unknown> | undefined> {
  const found = await sql<Record<string, unknown>>(
    `select *, created_at > now() - interval '1 minute' as created_recently,
            removed_at > now() - interval '1 minute' as removed_recently
       from ${T} where organization_id = $1 and entry_id = $2`,
    [ORG_ID, entryId],
  );
  return found[0];
}

/** The author (or whoever is named) hides an entry. */
function hide(entryId: string, by: string | null = COACH_ID, removedAt = 'now()'): Promise<unknown[]> {
  return sql(`update ${T} set removed_at = ${removedAt}, removed_by_account_id = $2 where entry_id = $1`, [entryId, by]);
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

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyMigrationTransaction = runner.applyMigrationTransaction as typeof applyMigrationTransaction;

  const migrate = await client();
  try {
    for (const file of [BASE_SQL, DELETION_SQL]) {
      await migrate.query(await readMigration(file));
    }
    // Through the runner, so its readiness read is exercised on a real catalog.
    await applyMigrationTransaction(migrate, await readMigration(CONFIDENCE_SQL));
    await seedTenancy(migrate);
  } finally {
    await migrate.end();
  }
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

describe('1. what an entry may hold, and who may write it', () => {
  it('each of the three staff roles writes an entry with a live seat here; the database stamps created_at', async () => {
    for (const [accountId, role] of [[COACH_ID, 'coach'], [ORG_ADMIN_ID, 'organization_admin'], [ADMIN_ID, 'admin']]) {
      const id = await insertEntry({ authorAccountId: accountId, authorRole: role, createdAt: '2001-01-01T00:00:00Z' });
      const row = await entry(id);
      expect(row).toMatchObject({ author_account_id: accountId, author_role: role, removed_at: null, created_recently: true });
    }
  });

  it('takes each word of each list, and every optional field absent', async () => {
    for (const moment of ['before_sparring', 'after_sparring', 'before_a_bout', 'after_a_loss', 'after_a_win', 'in_training', 'something_else']) {
      const id = await insertEntry({ moment, whatShowedIt: null, contextNote: null });
      expect(await entry(id)).toMatchObject({ moment, what_showed_it: null, context_note: null });
    }
    for (const looked of ['looked_sure', 'looked_settled', 'looked_unsure', 'looked_shaken', 'hard_to_tell']) {
      const id = await insertEntry({ looked });
      expect(await entry(id)).toMatchObject({ looked });
    }
  });

  it.each([
    ['a moment word outside the seven', { moment: 'during_a_test' }, 'pilot_confidence_entries_moment_check'],
    ['a blank moment word', { moment: '' }, 'pilot_confidence_entries_moment_check'],
    ['a "looked" word outside the five', { looked: 'looked_scared' }, 'pilot_confidence_entries_looked_check'],
    // Nothing here is a score: a number in place of the word is refused.
    ['a number as the "looked" word', { looked: '3' }, 'pilot_confidence_entries_looked_check'],
    // Nothing here is a trait or a finding: a label-shaped word is refused.
    ['a trait-shaped "looked" word', { looked: 'confident_person' }, 'pilot_confidence_entries_looked_check'],
    ['a finding-shaped "looked" word', { looked: 'anxious' }, 'pilot_confidence_entries_looked_check'],
    ['a blank "what you saw"', { whatShowedIt: ' \t\n\r ' }, 'pilot_confidence_entries_what_showed_it_check'],
    ['501 characters of "what you saw"', { whatShowedIt: 'x'.repeat(501) }, 'pilot_confidence_entries_what_showed_it_check'],
    ['a blank "what was going on"', { contextNote: '   ' }, 'pilot_confidence_entries_context_note_check'],
    ['501 characters of "what was going on"', { contextNote: 'x'.repeat(501) }, 'pilot_confidence_entries_context_note_check'],
    ['an athlete role as author', { authorAccountId: ATHLETE_ACCOUNT_ID, authorRole: 'athlete' }, 'pilot_confidence_entries_author_role_check'],
    ['a parent role as author', { authorAccountId: PARENT_ID, authorRole: 'parent' }, 'pilot_confidence_entries_author_role_check'],
    ['a coach recording as organization_admin', { authorRole: 'organization_admin' }, 'pilot_confidence_entries_writer_of_this_gym'],
    ['a coach of another gym', { authorAccountId: FOREIGN_COACH_ID }, 'pilot_confidence_entries_writer_of_this_gym'],
    ['a coach whose seat here is inactive', { authorAccountId: LAPSED_COACH_ID }, 'pilot_confidence_entries_writer_of_this_gym'],
    ['a coach whose account is deleted', { authorAccountId: DELETED_COACH_ID }, 'pilot_confidence_entries_writer_of_this_gym'],
    ['no author at all', { authorAccountId: null }, 'pilot_confidence_entries_writer_of_this_gym'],
    // The guard's live-child check (this gym, not deleted) fires before the composite FK, which backs it.
    ['a child of another gym', { athleteId: FOREIGN_ATHLETE_ID }, 'pilot_confidence_entries_athlete_is_live'],
    ['the day after tomorrow', { observedOn: 'day-after-tomorrow' }, 'pilot_confidence_entries_observed_on'],
    ['an entry born removed', { removedAt: '2026-01-01T00:00:00Z' }, 'pilot_confidence_entries_born_live'],
    ['an entry born with a remover', { removedByAccountId: COACH_ID }, 'pilot_confidence_entries_born_live'],
    ['a child whose record is deleted', { athleteId: SOFT_DELETED_ATHLETE_ID }, 'pilot_confidence_entries_athlete_is_live'],
    ['an entry about the writer\'s own athlete record', { authorAccountId: SELF_COACH_ID }, 'pilot_confidence_entries_not_about_oneself'],
  ])('refuses %s, and writes nothing', async (_label, input, constraint) => {
    const before = await sql<{ n: string }>(`select count(*)::text as n from ${T}`);
    await expect(insertEntry(input as EntryInput)).rejects.toMatchObject({ constraint });
    expect(await sql<{ n: string }>(`select count(*)::text as n from ${T}`)).toEqual(before);
  });

  it('takes a past day (recorded after a session) and tomorrow (time-zone slack)', async () => {
    const past = await insertEntry({ observedOn: '2026-11-30' });
    const tomorrow = await sql<{ d: string }>(`select (current_date + 1)::text as d`);
    const next = await insertEntry({ observedOn: tomorrow[0].d });
    expect(await sql(`select observed_on::text as d from ${T} where entry_id = any($1::uuid[]) order by observed_on`, [[past, next]]))
      .toEqual([{ d: '2026-11-30' }, { d: tomorrow[0].d }]);
  });
});

describe('2. an entry is fixed once written', () => {
  it.each([
    ['the moment', 'moment', `'after_a_win'`],
    ['how they looked', 'looked', `'looked_sure'`],
    ['the "what you saw" words', 'what_showed_it', `'changed'`],
    ['the "what was going on" words', 'context_note', `null`],
    ['the day', 'observed_on', `date '2026-01-01'`],
    ['the athlete', 'athlete_id', `'${ERASED_ATHLETE_ID}'`],
    ['the author', 'author_account_id', `'${ORG_ADMIN_ID}'`],
    ['the created time', 'created_at', `now() - interval '1 day'`],
    ['the remover, without removing', 'removed_by_account_id', `'${COACH_ID}'`],
  ])('refuses a change to %s', async (_label, column, value) => {
    const id = await insertEntry();
    const before = await entry(id);
    await expect(sql(`update ${T} set ${column} = ${value} where entry_id = $1`, [id]))
      .rejects.toMatchObject({ constraint: 'pilot_confidence_entries_fixed' });
    expect(await entry(id)).toEqual(before);
  });

  // The hide itself is the one allowed change, so every column must be held by
  // the guard's comparison even when the same UPDATE also hides the entry.
  it.each([
    ['the moment', 'moment', `'after_a_win'`],
    ['how they looked', 'looked', `'looked_sure'`],
    ['the "what you saw" words', 'what_showed_it', `null`],
    ['the "what was going on" words', 'context_note', `'changed'`],
    ['the day', 'observed_on', `date '2026-01-01'`],
    ['the athlete', 'athlete_id', `'${ERASED_ATHLETE_ID}'`],
    ['the author role', 'author_role', `'organization_admin'`],
    ['the created time', 'created_at', `now() - interval '1 day'`],
  ])('refuses a removal that also changes %s', async (_label, column, value) => {
    const id = await insertEntry();
    const before = await entry(id);
    await expect(sql(`update ${T} set removed_at = now(), removed_by_account_id = $2, ${column} = ${value} where entry_id = $1`, [id, COACH_ID]))
      .rejects.toMatchObject({ constraint: 'pilot_confidence_entries_fixed' });
    expect(await entry(id)).toEqual(before);
  });

  it('removal is stamped by the database, once, and is final', async () => {
    const id = await insertEntry();
    await hide(id, COACH_ID, `'2001-01-01T00:00:00Z'`);
    const removed = await entry(id);
    expect(removed).toMatchObject({ removed_recently: true, removed_by_account_id: COACH_ID });
    await expect(hide(id))
      .rejects.toMatchObject({ constraint: 'pilot_confidence_entries_removal_final' });
    await expect(sql(`update ${T} set removed_at = null, removed_by_account_id = null where entry_id = $1`, [id]))
      .rejects.toMatchObject({ constraint: 'pilot_confidence_entries_removal_final' });
    expect(await entry(id)).toEqual(removed);
  });

  it.each([
    ['another coach of the gym', SECOND_COACH_ID],
    ['the gym\'s organization admin', ORG_ADMIN_ID],
    ['nobody named', null],
  ])('refuses a removal by %s; the entry stays live', async (_label, by) => {
    const id = await insertEntry();
    await expect(hide(id, by)).rejects.toMatchObject({ constraint: 'pilot_confidence_entries_only_the_author_removes' });
    expect(await entry(id)).toMatchObject({ removed_at: null, removed_by_account_id: null });
  });

  it('refuses a removal by an author whose seat here has ended', async () => {
    const id = await insertEntry({ authorAccountId: LEAVING_COACH_ID });
    await sql(`update pilot.organization_memberships set active_flag = false where account_id = $1`, [LEAVING_COACH_ID]);
    await expect(hide(id, LEAVING_COACH_ID))
      .rejects.toMatchObject({ constraint: 'pilot_confidence_entries_only_the_author_removes' });
    expect(await entry(id)).toMatchObject({ removed_at: null });
  });

  it('refuses a removal by an author whose account has since been deleted', async () => {
    const id = await insertEntry({ authorAccountId: DELETING_COACH_ID });
    await sql(`update pilot.accounts set deleted_at = now() where account_id = $1`, [DELETING_COACH_ID]);
    await expect(hide(id, DELETING_COACH_ID))
      .rejects.toMatchObject({ constraint: 'pilot_confidence_entries_only_the_author_removes' });
    expect(await entry(id)).toMatchObject({ removed_at: null });
  });

  it('refuses a direct delete', async () => {
    const id = await insertEntry();
    await expect(sql(`delete from ${T} where entry_id = $1`, [id]))
      .rejects.toMatchObject({ constraint: 'pilot_confidence_entries_no_delete' });
    expect(await entry(id)).toBeDefined();
  });
});

describe('3. erasure and account purge', () => {
  it('erasing the athlete deletes their entries, live and removed', async () => {
    const live = await insertEntry({ athleteId: ERASED_ATHLETE_ID });
    const removed = await insertEntry({ athleteId: ERASED_ATHLETE_ID });
    await hide(removed);
    const kept = await insertEntry();
    await sql(`delete from pilot.athletes where organization_id = $1 and athlete_id = $2`, [ORG_ID, ERASED_ATHLETE_ID]);
    expect(await sql(`select entry_id from ${T} where entry_id = any($1::uuid[])`, [[live, removed]])).toEqual([]);
    expect(await entry(kept)).toBeDefined();
  });

  it('purging the author account nulls only author_account_id; the entry is otherwise unchanged', async () => {
    const id = await insertEntry({ authorAccountId: PURGED_COACH_ID });
    const before = await entry(id);
    await sql(`delete from pilot.organization_memberships where account_id = $1`, [PURGED_COACH_ID]);
    await sql(`delete from pilot.accounts where account_id = $1`, [PURGED_COACH_ID]);
    expect(await entry(id)).toEqual({ ...before, author_account_id: null });
  });

  it('purging the account that wrote and hid an entry nulls its author and remover ids only; the entry stays hidden', async () => {
    const id = await insertEntry({ authorAccountId: PURGED_REMOVER_ID });
    await hide(id, PURGED_REMOVER_ID);
    const before = await entry(id);
    await sql(`delete from pilot.organization_memberships where account_id = $1`, [PURGED_REMOVER_ID]);
    await sql(`delete from pilot.accounts where account_id = $1`, [PURGED_REMOVER_ID]);
    expect(await entry(id)).toEqual({ ...before, author_account_id: null, removed_by_account_id: null });
  });

  it.each([
    ['rewrite the words', `what_showed_it = 'rewritten'`],
    ['change a word', `looked = 'looked_sure'`],
    ['name a remover', `removed_by_account_id = '${SECOND_COACH_ID}'`],
    ['replace the author', `author_account_id = '${SECOND_COACH_ID}'`],
  ])('a change arriving from inside another trigger may only null the accounts: it may not %s', async (_label, change) => {
    const id = await insertEntry();
    const before = await entry(id);
    const c = await client();
    try {
      await c.query('begin');
      await c.query(`create function pg_temp.rewrite_entry() returns trigger language plpgsql as $$
        begin
          update pilot.confidence_entries set ${change} where entry_id = '${id}';
          return new;
        end $$`);
      await c.query(`create trigger rewrite_entry after update on pilot.organizations
        for each row execute function pg_temp.rewrite_entry()`);
      await expect(c.query(`update pilot.organizations set status = status where organization_id = $1`, [ORG_ID]))
        .rejects.toMatchObject({ constraint: 'pilot_confidence_entries_cascade_detaches_only' });
      await c.query('rollback');
    } finally {
      await c.end();
    }
    expect(await entry(id)).toEqual(before);
  });
});

describe('4. the migration and its runner', () => {
  it('re-applying the migration is a no-op that leaves rows untouched', async () => {
    const id = await insertEntry();
    const before = await sql(`select * from ${T} order by entry_id`);
    const c = await client();
    try {
      await applyMigrationTransaction(c, await readMigration(CONFIDENCE_SQL));
      await applyMigrationTransaction(c, await readMigration(CONFIDENCE_SQL));
    } finally {
      await c.end();
    }
    expect(await sql(`select * from ${T} order by entry_id`)).toEqual(before);
    expect(await entry(id)).toBeDefined();
  });

  it('the readiness read refuses a table whose guard trigger is gone, and rolls back', async () => {
    const c = await client();
    try {
      await expect(applyMigrationTransaction(
        c,
        `drop trigger trg_confidence_entries_guard on ${T}`,
      )).rejects.toThrow('CONFIDENCE_ENTRIES_NOT_READY:trigger_ready');
      const trigger = await c.query(`select 1 from pg_trigger where tgname = 'trg_confidence_entries_guard'`);
      expect(trigger.rows).toHaveLength(1);
    } finally {
      await c.end();
    }
  });

  it('the readiness read refuses a guard whose body no longer names its refusals', async () => {
    const c = await client();
    try {
      await expect(applyMigrationTransaction(
        c,
        `create or replace function pilot.confidence_entries_guard() returns trigger
           language plpgsql as $$ begin return new; end $$`,
      )).rejects.toThrow('CONFIDENCE_ENTRIES_NOT_READY:guard_ready');
    } finally {
      await c.end();
    }
    const id = await insertEntry();
    await expect(sql(`delete from ${T} where entry_id = $1`, [id]))
      .rejects.toMatchObject({ constraint: 'pilot_confidence_entries_no_delete' });
  });
});

describe('5. the table stands alone', () => {
  it('points only at the gym, the athlete and the accounts; nothing points at it; its guard fires only on it', async () => {
    const outgoing = await sql<{ target: string }>(
      `select distinct confrelid::regclass::text as target from pg_constraint
        where conrelid = 'pilot.confidence_entries'::regclass and contype = 'f' order by 1`,
    );
    expect(outgoing.map((row) => row.target)).toEqual(['pilot.accounts', 'pilot.athletes', 'pilot.organizations']);
    const incoming = await sql(
      `select conname from pg_constraint
        where confrelid = 'pilot.confidence_entries'::regclass and contype = 'f'`,
    );
    expect(incoming).toEqual([]);
    const guardedTables = await sql<{ t: string }>(
      `select distinct tgrelid::regclass::text as t from pg_trigger
        where tgfoid = 'pilot.confidence_entries_guard()'::regprocedure`,
    );
    expect(guardedTables).toEqual([{ t: 'pilot.confidence_entries' }]);
  });
});
