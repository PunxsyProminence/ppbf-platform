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
//      or reader is changed by it;
//   6. (CONF-1b) through the REAL route on the full production schema: coach,
//      organization_admin and admin record, read and hide their own; athlete,
//      parent, volunteer, board and platform_owner are refused on GET, POST and
//      DELETE and nothing is written; a coach of another gym, a lapsed seat and a
//      removed child get the hidden not-found; no response carries an account id
//      or anything computed; only the author hides; the audit row holds ids only;
//      existing readers (the athlete's check-ins, FRUST-1's and RESET-1's lists,
//      behaviour reports, behaviour notes) return the same rows with entries present.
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

import { NextRequest } from 'next/server';
import { Client } from 'pg';
// Section 6 only: the module's queries go to the full-schema database the
// section opened (withTransaction is a real BEGIN/COMMIT/ROLLBACK), and only the
// session lookup is replaced. Sections 1-5 use their own clients and never this.
let activeClient: Client | null = null;

jest.mock('./db', () => ({
  ...jest.requireActual('./db'),
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const c = activeClient;
    await c.query('BEGIN');
    try {
      const result = await fn({ query: (text: string, values?: unknown[]) => c.query(text, values) });
      await c.query('COMMIT');
      return result;
    } catch (error) {
      await c.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }),
}));

jest.mock('./http', () => ({
  ...jest.requireActual('./http'),
  requirePrincipal: jest.fn(),
}));

import { POST as postAuditGet } from '@/app/api/pilot/audit/get/route';
import { GET as getBehaviourReports } from '@/app/api/pilot/coach/behaviour-observations/route';
import { DELETE as deleteEntry, GET as getEntries, POST as postEntry } from '@/app/api/pilot/coach/confidence-entries/route';
import type { PilotPrincipal } from './auth';
import { listBehaviourNotes } from './behaviourNotes';
import { withTransaction } from './db';
import { listFrustrationResponses, recordFrustrationResponse } from './frustrationResponses';
import { listRecentCheckIns } from './athleteCheckIns';
import { encodeConfidenceCursor, hideConfidenceEntry, listConfidenceEntries, recordConfidenceEntry } from './confidenceEntries';
import { listResetEntries, recordResetEntry } from './resetEntries';
import type { PilotRole } from './contracts';
import { requirePrincipal } from './http';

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

describe('6. through the route (CONF-1b), on the full production schema', () => {
  const ROUTE_DB = 'confidence_routes';
  const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
  const URL_BASE = 'http://localhost/api/pilot/coach/confidence-entries';
  const R = {
    org: 'org-cfr',
    otherOrg: 'org-cfr-elsewhere',
    coach: 'acct-cfr-coach',
    orgAdmin: 'acct-cfr-org-admin',
    admin: 'acct-cfr-admin',
    secondCoach: 'acct-cfr-second-coach',
    lapsedCoach: 'acct-cfr-lapsed-coach',
    foreignCoach: 'acct-cfr-foreign-coach',
    selfCoach: 'acct-cfr-self-coach',
    coachParent: 'acct-cfr-coach-parent',
    athleteAccount: 'acct-cfr-athlete',
    parent: 'acct-cfr-parent',
    volunteer: 'acct-cfr-volunteer',
    board: 'acct-cfr-board',
    owner: 'acct-cfr-owner',
    athlete: 'ath-cfr-1',
    removedAthlete: 'ath-cfr-removed',
    foreignAthlete: 'ath-cfr-elsewhere',
  };
  const ACCOUNT_IDS = Object.entries(R).filter(([key]) => !/^(org|otherOrg|athlete|removedAthlete|foreignAthlete)$/.test(key)).map(([, id]) => id);
  const mockPrincipal = requirePrincipal as jest.Mock;
  let routeClient: Client;

  function as(accountId: string, role: PilotRole, organizationId = R.org, athleteId: string | null = null): void {
    mockPrincipal.mockResolvedValue({
      accountId, role, organizationId, athleteId, sessionToken: 'token', authProvider: 'microsoft',
    } as PilotPrincipal);
  }

  async function call(response: Promise<Response>): Promise<{ status: number; body: Record<string, unknown>; raw: string }> {
    const settled = await response;
    const raw = await settled.text();
    return { status: settled.status, body: JSON.parse(raw) as Record<string, unknown>, raw };
  }

  const list = (athleteId = R.athlete, before?: string) =>
    call(getEntries(new NextRequest(`${URL_BASE}?athleteId=${athleteId}${before ? `&before=${before}` : ''}`)));
  const record = (body: Record<string, unknown>) =>
    call(postEntry(new NextRequest(URL_BASE, { method: 'POST', body: JSON.stringify({
      athleteId: R.athlete, moment: 'before_sparring', looked: 'looked_unsure',
      whatShowedIt: 'Kept checking the door before the first round', contextNote: 'First spar back', ...body,
    }) })));
  const remove = (entryId: string) => call(deleteEntry(new NextRequest(`${URL_BASE}?entryId=${entryId}`, { method: 'DELETE' })));
  // Entries and their audit rows together: a refusal writes neither.
  const rowCount = async () => Number((await routeClient.query(
    `select (select count(*) from ${T}) + (select count(*) from pilot.audit_events where entity_type = 'confidence_entry') as n`,
  )).rows[0].n);
  // Exactly the shared hidden not-found: no code, no other field, so it cannot be told from a missing id.
  const HIDDEN = { status: 404, body: { error: 'Not found' } };
  const isHidden = (response: { status: number; body: Record<string, unknown> }) =>
    expect({ status: response.status, body: response.body }).toEqual(HIDDEN);

  beforeAll(async () => {
    const admin = new Client({ connectionString: connectionStringFor('postgres') });
    await admin.connect();
    await admin.query(`drop database if exists ${ROUTE_DB}`);
    await admin.query(`create database ${ROUTE_DB}`);
    await admin.end();
    routeClient = new Client({ connectionString: connectionStringFor(ROUTE_DB) });
    await routeClient.connect();
    const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
    await (fullSchema.applyFullSchema as (c: Client, o: { infraDir: string }) => Promise<unknown>)(routeClient, { infraDir: INFRA_DIR });

    for (const org of [R.org, R.otherOrg]) {
      await routeClient.query(
        `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
    }
    const seats: Array<[string, string, string]> = [
      [R.coach, 'coach', R.org], [R.orgAdmin, 'organization_admin', R.org], [R.admin, 'admin', R.org],
      [R.secondCoach, 'coach', R.org], [R.lapsedCoach, 'coach', R.org], [R.foreignCoach, 'coach', R.otherOrg],
      [R.selfCoach, 'coach', R.org], [R.coachParent, 'coach', R.org], [R.athleteAccount, 'athlete', R.org], [R.parent, 'parent', R.org],
      [R.volunteer, 'volunteer', R.org], [R.board, 'board', R.org], [R.owner, 'platform_owner', R.org],
    ];
    for (const [accountId, role, org] of seats) {
      await routeClient.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`,
        [accountId, role, org]);
      await routeClient.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`,
        [accountId, org, role]);
    }
    await routeClient.query(`update pilot.organization_memberships set active_flag = false where account_id = $1`, [R.lapsedCoach]);
    for (const [org, athleteId, coachId] of [
      [R.org, R.athlete, R.coach], [R.org, R.removedAthlete, R.coach], [R.otherOrg, R.foreignAthlete, R.foreignCoach],
    ]) {
      await routeClient.query(
        `insert into pilot.athletes
           (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Route Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
        [org, athleteId, coachId]);
    }
    await routeClient.query(`update pilot.athletes set deleted_at = now() where athlete_id = $1`, [R.removedAthlete]);
    // One login per athlete record (accounts_organization_id_athlete_id_key): the self coach holds it,
    // and the athlete caller is a plain athlete login, refused by role before any lookup.
    await routeClient.query(`update pilot.accounts set athlete_id = $1 where account_id = $2`, [R.athlete, R.selfCoach]);
    // A coach seat whose account is also the athlete's guardian (the QUESTION FOR Jason on #2513).
    await routeClient.query(
      `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'par-cfr-1', $2, 'Route Parent')`,
      [R.org, R.coachParent]);
    await routeClient.query(
      `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'par-cfr-1', $2, 'parent')`,
      [R.org, R.athlete]);
  });

  beforeEach(() => {
    activeClient = routeClient;
    mockPrincipal.mockReset();
  });

  afterEach(() => {
    activeClient = null;
  });

  afterAll(async () => {
    await routeClient.end();
  });

  it.each([
    ['coach', R.coach],
    ['organization_admin', R.orgAdmin],
    ['admin', R.admin],
  ] as const)('a %s records, reads and hides their own entry; no response carries an account id', async (role, accountId) => {
    as(accountId, role);
    const recorded = await record({ observedOn: '2026-01-05' });
    expect(recorded.status).toBe(201);
    const entryId = (recorded.body.entry as { entry_id: string }).entry_id;
    expect(recorded.body.entry).toEqual({
      entry_id: entryId, athlete_id: R.athlete, observed_on: '2026-01-05', moment: 'before_sparring',
      looked: 'looked_unsure', what_showed_it: 'Kept checking the door before the first round', context_note: 'First spar back',
      author_name: expect.any(String), author_role: role, created_at: expect.any(String), own: true,
    });

    const listed = await list();
    expect(listed.status).toBe(200);
    // Nothing computed rides along: no score, count, trend, streak or summary field. `next` is only the
    // place in the list to page from (28D-F1).
    expect(Object.keys(listed.body).sort()).toEqual(['entries', 'more', 'next', 'ok', 'text_max', 'words']);
    expect((listed.body.entries as Array<{ entry_id: string }>).map((e) => e.entry_id)).toContain(entryId);
    for (const response of [recorded, listed]) {
      for (const id of ACCOUNT_IDS) expect(response.raw).not.toContain(id);
    }

    expect((await remove(entryId)).status).toBe(200);
    expect((await list()).body.entries).not.toContainEqual(expect.objectContaining({ entry_id: entryId }));
    isHidden(await remove(entryId));
    const kept = (await routeClient.query(`select removed_at, removed_by_account_id from ${T} where entry_id = $1`, [entryId])).rows[0];
    expect(kept).toEqual({ removed_at: expect.any(Date), removed_by_account_id: accountId });
  });

  it('records today when no day is given, and lists newest day first', async () => {
    as(R.coach, 'coach');
    const older = await record({ observedOn: '2025-06-01' });
    const today = await record({ whatShowedIt: null, contextNote: '' });
    expect(today.status).toBe(201);
    const shown = today.body.entry as Record<string, unknown>;
    const now = (await routeClient.query(`select to_char(current_date, 'YYYY-MM-DD') as d`)).rows[0].d;
    expect(shown).toMatchObject({ observed_on: now, what_showed_it: null, context_note: null });
    const ids = ((await list()).body.entries as Array<{ entry_id: string }>).map((e) => e.entry_id);
    expect(ids.indexOf(shown.entry_id as string)).toBeLessThan(ids.indexOf((older.body.entry as { entry_id: string }).entry_id));
  });

  it.each([
    ['athlete', R.athleteAccount, R.athlete],
    ['parent', R.parent, null],
    ['volunteer', R.volunteer, null],
    ['board', R.board, null],
    ['platform_owner', R.owner, null],
  ] as const)('a %s is refused on GET, POST and DELETE, and nothing is written', async (role, accountId, athleteId) => {
    as(R.coach, 'coach');
    const existing = ((await record({})).body.entry as { entry_id: string }).entry_id;
    const before = await rowCount();
    as(accountId, role, R.org, athleteId);
    for (const response of [await list(), await record({}), await remove(existing)]) {
      expect(response.status).toBe(403);
      expect(response.raw).not.toContain('Kept checking the door');
    }
    expect(await rowCount()).toBe(before);
    expect((await routeClient.query(`select removed_at from ${T} where entry_id = $1`, [existing])).rows[0].removed_at).toBeNull();
  });

  it.each([
    ['a coach of another gym', () => as(R.foreignCoach, 'coach', R.otherOrg), R.athlete],
    ['a coach whose seat here has ended', () => as(R.lapsedCoach, 'coach'), R.athlete],
    ['a coach asking about another gym\'s child', () => as(R.coach, 'coach'), R.foreignAthlete],
    ['a coach asking about a removed child', () => as(R.coach, 'coach'), R.removedAthlete],
    ['a coach asking about no child at all', () => as(R.coach, 'coach'), 'ath-cfr-nobody'],
  ])('%s gets the hidden not-found on GET, POST and DELETE; nothing is written', async (_label, signIn, athleteId) => {
    as(R.coach, 'coach');
    const existing = ((await record({})).body.entry as { entry_id: string }).entry_id;
    const before = await rowCount();
    signIn();
    isHidden(await list(athleteId));
    isHidden(await record({ athleteId }));
    if (athleteId === R.athlete) isHidden(await remove(existing));
    expect(await rowCount()).toBe(before);
    expect((await routeClient.query(`select removed_at from ${T} where entry_id = $1`, [existing])).rows[0].removed_at).toBeNull();
  });

  it('only the author hides an entry; another coach and an org admin are refused and it stays listed', async () => {
    as(R.coach, 'coach');
    const entryId = ((await record({})).body.entry as { entry_id: string }).entry_id;
    for (const [accountId, role] of [[R.secondCoach, 'coach'], [R.orgAdmin, 'organization_admin']] as const) {
      as(accountId, role);
      expect(await remove(entryId)).toMatchObject({ status: 403, body: { code: 'CONFIDENCE_ENTRY_AUTHOR_ONLY' } });
      const seen = ((await list()).body.entries as Array<{ entry_id: string; own: boolean }>).find((e) => e.entry_id === entryId);
      expect(seen).toMatchObject({ own: false });
    }
  });

  it.each([
    ['a moment word outside the seven', { moment: 'during_a_test' }],
    ['no moment word', { moment: undefined }],
    ['a "looked" word outside the five', { looked: 'anxious' }],
    ['a number for how they looked', { looked: 3 }],
    ['no "looked" word', { looked: undefined }],
    ['what you saw that is not text', { whatShowedIt: 123 }],
    ['what you saw over 500 characters', { whatShowedIt: 'x'.repeat(501) }],
    ['what was going on, over 500 characters', { contextNote: 'x'.repeat(501) }],
    ['a day that is not a date', { observedOn: '2026-02-30' }],
    ['the day after tomorrow', { observedOn: 'later' }],
    ['a NUL in the text', { whatShowedIt: 'bad\u0000text' }],
  ])('%s is refused as a bad request and nothing is written', async (_label, body) => {
    as(R.coach, 'coach');
    const resolved = { ...body } as Record<string, unknown>;
    if (resolved.observedOn === 'later') {
      resolved.observedOn = (await routeClient.query(`select to_char(current_date + 2, 'YYYY-MM-DD') as d`)).rows[0].d;
    }
    const before = await rowCount();
    expect((await record(resolved)).status).toBe(400);
    expect(await rowCount()).toBe(before);
  });

  it('a coach whose login is the athlete\'s own record reads, writes and hides nothing about themselves', async () => {
    as(R.coach, 'coach');
    const existing = ((await record({})).body.entry as { entry_id: string }).entry_id;
    const before = await rowCount();
    // The session carries no athleteId here: the account row alone must decide it.
    as(R.selfCoach, 'coach');
    isHidden(await list());
    isHidden(await record({}));
    isHidden(await remove(existing));
    as(R.selfCoach, 'coach', R.org, R.athlete);
    isHidden(await list());
    expect(await rowCount()).toBe(before);
  });

  it('a cursor pages by its own place whether or not its entry was removed, and a removed entry\'s cursor answers as a made-up one with the same values (28D-F1)', async () => {
    as(R.coach, 'coach');
    const days = ['2001-03-03', '2001-03-02', '2001-03-01'];
    const ids: string[] = [];
    for (const observedOn of days) ids.push(((await record({ observedOn, whatShowedIt: `day ${observedOn}` })).body.entry as { entry_id: string }).entry_id);
    const placed = (await routeClient.query(`select created_at::text as at from ${T} where entry_id = $1`, [ids[1]])).rows[0].at as string;
    const cursor = (entryId: string) => encodeConfidenceCursor({ observedOn: days[1], createdAt: placed, entryId });
    // The `next` the route sends is the last row's place and pages from there.
    const first = await list();
    expect(typeof first.body.next).toBe('string');
    expect((await list(R.athlete, first.body.next as string)).body.entries).toEqual([]);
    expect((await remove(ids[1])).status).toBe(200);
    const fromRemoved = await list(R.athlete, cursor(ids[1]));
    const madeUp = await list(R.athlete, cursor('00000000-0000-4000-8000-00000000c0f2'));
    expect(fromRemoved.status).toBe(200);
    // The removed entry is not listed, nor are newer ones; the older one is. Nothing says one was removed.
    expect((fromRemoved.body.entries as Array<{ entry_id: string }>).map((e) => e.entry_id)).toEqual([ids[2]]);
    expect(fromRemoved).toEqual(madeUp);
    expect(fromRemoved.raw).not.toMatch(/remov/i);
    // A malformed cursor answers as an unknown id does: an empty page.
    const unknown = await list(R.athlete, '00000000-0000-4000-8000-00000000c0f3');
    for (const bad of ['c1.', 'c1.!!!', `c1.${Buffer.from('[1,2]').toString('base64url')}`, `c1.${Buffer.from(JSON.stringify(['2001-13-40', placed, ids[1]])).toString('base64url')}`]) {
      expect(await list(R.athlete, bad)).toEqual(unknown);
    }
  });

  it('the module itself refuses a caller whose session claims a staff role their seat here does not hold', async () => {
    as(R.coach, 'coach');
    const existing = ((await record({})).body.entry as { entry_id: string }).entry_id;
    const before = await rowCount();
    for (const accountId of [R.parent, R.athleteAccount, R.volunteer, R.board, R.owner, R.lapsedCoach]) {
      const actor = { accountId, role: 'coach' as PilotRole, organizationId: R.org, athleteId: null };
      await expect(listConfidenceEntries(actor, R.athlete)).rejects.toMatchObject({ code: 'CONFIDENCE_ENTRY_NOT_FOUND' });
      await expect(recordConfidenceEntry({ actor, athleteId: R.athlete, moment: 'in_training', looked: 'looked_sure' }))
        .rejects.toMatchObject({ code: 'CONFIDENCE_ENTRY_NOT_FOUND' });
      await expect(hideConfidenceEntry(actor, existing)).rejects.toMatchObject({ code: 'CONFIDENCE_ENTRY_NOT_FOUND' });
    }
    expect(await rowCount()).toBe(before);
    // The module's own rows carry no account id either: the route's field-by-field copy is a second wall, not the only one.
    const listed = await listConfidenceEntries({ accountId: R.coach, role: 'coach', organizationId: R.org, athleteId: null }, R.athlete);
    for (const id of ACCOUNT_IDS) expect(JSON.stringify(listed)).not.toContain(id);
  });

  it.each([
    ['the writer\'s seat ends', `update pilot.organization_memberships set active_flag = false where account_id = '${R.secondCoach}'`,
      `update pilot.organization_memberships set active_flag = true where account_id = '${R.secondCoach}'`],
    ['the child is removed', `update pilot.athletes set deleted_at = now() where athlete_id = '${R.athlete}'`,
      `update pilot.athletes set deleted_at = null where athlete_id = '${R.athlete}'`],
  ])('when %s between the first check and the write, nothing is written or hidden', async (_label, change, undo) => {
    as(R.secondCoach, 'coach');
    const existing = ((await record({})).body.entry as { entry_id: string }).entry_id;
    const before = await rowCount();
    const transaction = withTransaction as jest.Mock;
    const real = transaction.getMockImplementation() as (fn: unknown) => Promise<unknown>;
    transaction.mockImplementation(async (fn: unknown) => {
      await routeClient.query(change);
      return real(fn);
    });
    try {
      isHidden(await record({}));
      isHidden(await remove(existing));
    } finally {
      transaction.mockImplementation(real);
      await routeClient.query(undo);
    }
    expect(await rowCount()).toBe(before);
    expect((await routeClient.query(`select removed_at from ${T} where entry_id = $1`, [existing])).rows[0].removed_at).toBeNull();
  });

  it('a cursor naming another child\'s or another gym\'s entry gives an empty page', async () => {
    const elsewhere = '00000000-0000-4000-8000-00000000f0f0';
    await routeClient.query(
      `insert into ${T} (organization_id, entry_id, athlete_id, observed_on, moment, looked, what_showed_it, author_account_id, author_role)
       values ($1, $2, $3, current_date, 'in_training', 'looked_sure', 'Elsewhere', $4, 'coach')`,
      [R.otherOrg, elsewhere, R.foreignAthlete, R.foreignCoach]);
    as(R.coach, 'coach');
    expect((await list(R.athlete, elsewhere)).body).toMatchObject({ entries: [], more: false });
  });

  it('the audit rows hold ids only, and no shadow event is mirrored', async () => {
    as(R.coach, 'coach');
    const entryId = ((await record({})).body.entry as { entry_id: string }).entry_id;
    await remove(entryId);
    const audit = await routeClient.query(
      `select event_type, actor_account_id, actor_role, details from pilot.audit_events
        where entity_type = 'confidence_entry' and entity_id = $1 order by event_type`, [entryId]);
    expect(audit.rows).toEqual([
      { event_type: 'create', actor_account_id: R.coach, actor_role: 'coach', details: { athlete_id: R.athlete } },
      { event_type: 'update', actor_account_id: R.coach, actor_role: 'coach', details: { athlete_id: R.athlete, removed: true } },
    ]);
    const mirrored = await routeClient.query(
      `select count(*) from pilot.shadow_events where entity_type = 'confidence_entry' or entity_id = $1 or payload::text like $2`,
      [entryId, `%${entryId}%`]);
    expect(Number(mirrored.rows[0].count)).toBe(0);
  });

  it('lists 100 a page with a more flag, and the next page from the last entry shown', async () => {
    await routeClient.query(`update ${T} set removed_at = now(), removed_by_account_id = author_account_id
      where athlete_id = $1 and removed_at is null and author_account_id is not null`, [R.athlete]);
    await routeClient.query(
      `insert into ${T} (organization_id, entry_id, athlete_id, observed_on, moment, looked, what_showed_it, author_account_id, author_role)
       select $1, gen_random_uuid(), $2, current_date - n, 'in_training', 'looked_settled', 'Round ' || n, $3, 'coach' from generate_series(1, 101) n`,
      [R.org, R.athlete, R.coach]);
    as(R.secondCoach, 'coach');
    const first = await list();
    const firstIds = (first.body.entries as Array<{ entry_id: string; what_showed_it: string }>);
    expect(firstIds).toHaveLength(100);
    expect(first.body.more).toBe(true);
    expect(firstIds[0].what_showed_it).toBe('Round 1');
    const second = await list(R.athlete, firstIds[99].entry_id);
    expect(second.body).toMatchObject({ more: false, entries: [expect.objectContaining({ what_showed_it: 'Round 101' })] });
    expect(second.body.entries).toHaveLength(1);
  });

  it('existing readers -- the athlete\'s check-ins, FRUST-1\'s and RESET-1\'s lists among them -- return the same rows with entries present (the table is joined by none of them)', async () => {
    as(R.coach, 'coach');
    await routeClient.query(
      `insert into pilot.coach_observations (organization_id, note_id, athlete_id, coach_account_id, note_type, note_text)
       values ($1, gen_random_uuid(), $2, $3, 'behavior_standard', 'Waited for the whistle')`, [R.org, R.athlete, R.coach]);
    // One behaviour report too, so the reports comparison compares a row, not an empty list.
    await routeClient.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
       values ($1, 'bk_confidence_fixture', 'Fixture behaviour', 'SK-JAB-01', $2)`, [R.org, R.coach]);
    await routeClient.query(
      `insert into pilot.behaviour_observations
         (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint,
          polarity, attribution_target, attribution_certainty, source_type, source_quality, interpretation,
          observer_account_id, author_role, note, observed_at)
       values ($1, $2, 'bk_confidence_fixture', 'ep:00000000-0000-4000-8000-0000000e5e70', 'day:2026-12-01', 'context:session', 'controlled',
               'occurrence', 'athlete', 'probable', 'coach_tag', 'moderate', 'human_observed', $3, 'coach',
               'Kept the jab long', '2026-12-01T22:00:00.000Z')`, [R.org, R.athlete, R.coach]);
    const reportsBefore = await call(getBehaviourReports(new NextRequest(`http://localhost/api/pilot/coach/behaviour-observations?athleteId=${R.athlete}`)));
    const notesBefore = await listBehaviourNotes(R.org, { athleteId: R.athlete });
    const coachActor = { accountId: R.coach, role: 'coach' as PilotRole, organizationId: R.org, athleteId: null };
    await recordFrustrationResponse({ actor: coachActor, athleteId: R.athlete, setOffBy: 'Missed the slip', responseWord: 'went_quiet' });
    const frustrationBefore = await listFrustrationResponses(coachActor, R.athlete);
    expect(frustrationBefore.entries).toHaveLength(1);
    await recordResetEntry({ actor: coachActor, athleteId: R.athlete, setback: 'lost_round', resetHow: 'breath' });
    const resetBefore = await listResetEntries(coachActor, R.athlete);
    expect(resetBefore.entries).toHaveLength(1);
    // The athlete's own check-in for today: the record this lane deliberately does not touch.
    await routeClient.query(
      `insert into pilot.athlete_check_ins (organization_id, check_in_id, athlete_id, checked_in_on, energy, soreness, mood, stress)
       values ($1, 'chk-cfr-1', $2, current_date, 4, 2, 4, 2)`, [R.org, R.athlete]);
    const checkInsBefore = await listRecentCheckIns(R.org, R.athlete);
    expect(checkInsBefore).toHaveLength(1);
    expect(notesBefore.items).toHaveLength(1);
    const recorded = await record({});
    expect(recorded.status).toBe(201);
    // After the write (the 'create' audit row) and again after the hide (the 'update' one).
    for (const step of ['after the write', 'after the hide'] as const) {
      if (step === 'after the hide') {
        expect((await remove((recorded.body.entry as { entry_id: string }).entry_id)).status).toBe(200);
      }
      expect(await listFrustrationResponses(coachActor, R.athlete)).toEqual(frustrationBefore);
      expect(await listResetEntries(coachActor, R.athlete)).toEqual(resetBefore);
      expect(await listRecentCheckIns(R.org, R.athlete)).toEqual(checkInsBefore);
      const reportsAfter = await call(getBehaviourReports(new NextRequest(`http://localhost/api/pilot/coach/behaviour-observations?athleteId=${R.athlete}`)));
      expect(reportsAfter).toEqual(reportsBefore);
      expect(reportsAfter.status).toBe(200);
      expect((reportsAfter.body.observations as unknown[]).length).toBeGreaterThan(0);
      expect(await listBehaviourNotes(R.org, { athleteId: R.athlete })).toEqual(notesBefore);
    }
  });

  it('the general audit reader: a coach gets no confidence_entry row and may not ask for the type; an organization admin gets them with ids only (the two audit readers that do see these writes, with sessionAutoClose.ts signal 8, as for reset and frustration entries)', async () => {
    // An allow-listed row about the same athlete, written first: the coach's page then holds a row, and the
    // newer confidence_entry rows sit inside the coach's window, so only the type gate keeps them out.
    await routeClient.query(
      `insert into pilot.audit_events (event_type, actor_account_id, actor_role, organization_id, entity_type, entity_id, details)
       values ('create', $1, 'coach', $2, 'goal', 'goal-cfr-1', jsonb_build_object('athlete_id', $3::text))`,
      [R.coach, R.org, R.athlete]);
    as(R.coach, 'coach');
    const recorded = await record({});
    expect(recorded.status).toBe(201);
    const entryId = (recorded.body.entry as { entry_id: string }).entry_id;
    expect((await remove(entryId)).status).toBe(200);
    const auditGet = (body: Record<string, unknown>) =>
      call(postAuditGet(new NextRequest('http://localhost/api/pilot/audit/get', { method: 'POST', body: JSON.stringify(body) })));

    const coachAll = await auditGet({ limit: 100 });
    expect(coachAll.status).toBe(200);
    expect((coachAll.body.events as Array<{ entity_id: string }>).map((e) => e.entity_id)).toContain('goal-cfr-1');
    expect((coachAll.body.events as Array<{ entity_type: string }>).filter((e) => e.entity_type === 'confidence_entry')).toEqual([]);
    expect(coachAll.raw).not.toContain(entryId);
    const coachTyped = await auditGet({ entity_type: 'confidence_entry' });
    expect(coachTyped.status).toBe(403);
    expect(coachTyped.raw).not.toContain(entryId);

    as(R.orgAdmin, 'organization_admin');
    const adminRows = (await auditGet({ entity_type: 'confidence_entry', entity_id: entryId })).body.events as Array<{ event_type: string; details: Record<string, unknown> }>;
    expect(adminRows.map((row) => row.event_type).sort()).toEqual(['create', 'update']);
    for (const row of adminRows) expect(Object.keys(row.details).sort()).toEqual(row.event_type === 'create' ? ['athlete_id'] : ['athlete_id', 'removed']);
  });

  it('a hidden entry cannot serve as a list cursor: it answers exactly as an unknown id does', async () => {
    as(R.coach, 'coach');
    expect((await record({ observedOn: '2026-01-02' })).status).toBe(201);
    const recorded = await record({ observedOn: '2026-01-07' });
    const entryId = (recorded.body.entry as { entry_id: string }).entry_id;
    expect((await list(R.athlete, entryId)).body.entries).not.toEqual([]);
    expect((await remove(entryId)).status).toBe(200);
    const unknown = await list(R.athlete, '00000000-0000-4000-8000-00000000c0f1');
    expect(unknown.status).toBe(200);
    expect(await list(R.athlete, entryId)).toEqual(unknown);
  });

  it('today\'s rule (A) for the QUESTION FOR Jason on #2513, pinned: a coach seat whose account is also the athlete\'s guardian reads and writes as staff, until a follow-up lane changes it for every sibling record', async () => {
    as(R.coachParent, 'coach');
    expect((await record({})).status).toBe(201);
    const listed = await list();
    expect(listed.status).toBe(200);
    expect((listed.body.entries as unknown[]).length).toBeGreaterThan(0);
  });

  it('another gym\'s child with the same athlete id: no list, cursor or hide reaches across the two gyms', async () => {
    // pilot.athletes is keyed on (organization_id, athlete_id), so two gyms may hold the same athlete id.
    await routeClient.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Twin Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
       on conflict do nothing`,
      [R.otherOrg, R.athlete, R.foreignCoach]);
    const twin = '00000000-0000-4000-8000-00000000f1f1';
    await routeClient.query(
      `insert into ${T} (organization_id, entry_id, athlete_id, observed_on, moment, looked, what_showed_it, author_account_id, author_role)
       values ($1, $2, $3, current_date + 1, 'in_training', 'looked_sure', 'Other gym twin', $4, 'coach')`,
      [R.otherOrg, twin, R.athlete, R.foreignCoach]);
    as(R.coach, 'coach');
    const page = await list();
    expect(page.status).toBe(200);
    expect(page.raw).not.toContain('Other gym twin');
    expect(page.raw).not.toContain(twin);
    expect((await list(R.athlete, twin)).body).toMatchObject({ entries: [], more: false });
    isHidden(await remove(twin));
    expect((await routeClient.query(`select removed_at from ${T} where entry_id = $1`, [twin])).rows[0].removed_at).toBeNull();
  });
});
