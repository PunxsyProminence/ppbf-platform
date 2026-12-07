// Real PostgreSQL-backed test for the independent-executions migration and its
// runner (lane SKILL-1, PR SKILL-1a; plan docs/current/SKILL1_PLAN.md sections
// 3, 4, 6; OVERWATCH GO on #2491 with Q3 B: a coach may withdraw a mark made
// in error). The table is built by the full schema in workflow order. The
// server module that writes and reads it is SKILL-1a2 (split at Overwatch's
// size rule), and extends this file.
//
// THE NAMED PASS/FAIL TEST OF SKILL-1a. It passes only if, on a real database:
//   1. a mark names this gym's drill and that drill's lineage, and evidence of
//      THIS athlete in this gym (another athlete's or gym's session or attempt
//      is refused, and no row is written);
//   2. the writer holds an active coach or gym-admin seat in this gym;
//   3. one live mark per athlete per drill lineage; another athlete's mark of
//      the same drill is theirs; after a withdrawal the drill can be marked
//      again;
//   4. no hand delete; the only change is the withdrawal, once, with a reason,
//      by a writer of this gym; it is final;
//   5. deleting a staff account detaches it; deleting the athlete takes their
//      marks;
//   6. the runner applies, re-applies as a no-op (under a caller search_path
//      too), and refuses an unready database.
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

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-independent-executions-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-independent-executions-migration.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_independent_executions_migration.sql';
const DATABASE_NAME = 'ppbf_test_independent_executions';
const T = 'pilot.independent_executions';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const GYM_A = 'org-ind-a';
const GYM_B = 'org-ind-b';
const COACH_A = 'acct-ind-coach-a';
const COACH_A2 = 'acct-ind-coach-a2';
const ADMIN_A = 'acct-ind-admin-a';
const GUARDIAN_A = 'acct-ind-guardian-a';
const COACH_B = 'acct-ind-coach-b';
const LEAVER = 'acct-ind-leaver';
const KID = 'ath-ind-kid';
const SIBLING = 'ath-ind-sibling';
const GONE = 'ath-ind-gone';

// The gym's today, as the guard reads it.
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let migrationSql: string;

const connectionStringFor = (database: string) => `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;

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

async function recreateDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const c = new Client({ connectionString: connectionStringFor(name) });
  await c.connect();
  return c;
}

async function seedGym(c: Client): Promise<void> {
  for (const org of [GYM_A, GYM_B]) {
    await c.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
  }
  for (const [accountId, role, org] of [
    [COACH_A, 'coach', GYM_A], [COACH_A2, 'coach', GYM_A], [ADMIN_A, 'organization_admin', GYM_A],
    [GUARDIAN_A, 'parent', GYM_A], [COACH_B, 'coach', GYM_B], [LEAVER, 'coach', GYM_A],
  ] as const) {
    await c.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, login_email) values ($1, $2, $3, 'microsoft', $4)`,
      [accountId, role, org, `${accountId}@example.test`],
    );
    await c.query(`insert into pilot.organization_memberships (account_id, organization_id, role) values ($1, $2, $3)`, [accountId, org, role]);
  }
  for (const [org, athleteId, coach] of [
    [GYM_A, KID, COACH_A], [GYM_A, SIBLING, COACH_A], [GYM_A, GONE, COACH_A], [GYM_B, KID, COACH_B],
  ] as const) {
    await c.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
         emergency_contact, active_flag, coach_id, created_at, updated_at, deleted_at)
       values ($1, $2, 'Skill Athlete', '2013-05-06', 'fly', 'active', 'contact', true, $3, now(), now(), null)`,
      [org, athleteId, coach],
    );
  }
  // Each gym has a drill "d-jab" (same id, different gyms); gym A also has v2 of it and a second drill.
  for (const [org, drillId, name] of [
    [GYM_A, 'd-jab', 'Jab, hands home'], [GYM_A, 'd-slip', 'Slip and answer'], [GYM_B, 'd-jab', 'Other gym jab'],
  ] as const) {
    await c.query(
      `insert into pilot.drills (organization_id, drill_id, name, category, focus) values ($1, $2, $3, 'footwork', 'Focus.')`,
      [org, drillId, name],
    );
  }
  await c.query(
    `insert into pilot.drills (organization_id, drill_id, name, category, focus, active, lineage_id, supersedes_drill_id, version)
     values ($1, 'd-jab-v2', 'Jab, hands home (v2)', 'footwork', 'Focus.', true, 'd-jab', 'd-jab', 2)`,
    [GYM_A],
  );
  await c.query(`update pilot.drills set superseded_by_drill_id = 'd-jab-v2' where organization_id = $1 and drill_id = 'd-jab'`, [GYM_A]);
  for (const [org, sessionId, athleteId] of [
    [GYM_A, 's-kid', KID], [GYM_A, 's-sib', SIBLING], [GYM_B, 's-kid', KID], [GYM_A, 's-gone', GONE],
  ] as const) {
    await c.query(
      `insert into pilot.sessions (organization_id, session_id, athlete_id, date, rpe, rpe_method, notes,
         completed_flag, created_at, updated_at, duration_minutes)
       values ($1, $2, $3, current_date, 5, 'athlete_post_session_self_report', '', true, now(), now(), 60)`,
      [org, sessionId, athleteId],
    );
  }
  for (const [org, attemptId, athleteId, by] of [
    [GYM_A, 'att-kid', KID, COACH_A], [GYM_A, 'att-sib', SIBLING, COACH_A], [GYM_B, 'att-kid', KID, COACH_B],
  ] as const) {
    await c.query(
      `insert into pilot.training_attempts (organization_id, attempt_id, athlete_id, metric_kind, achieved_value, recorded_by_account_id)
       values ($1, $2, $3, 'reps', 10, $4)`,
      [org, attemptId, athleteId, by],
    );
  }
}

/** A raw insert, bypassing the module, to reach the table's own checks. Autocommit. */
async function rawInsert(overrides: Record<string, unknown> = {}) {
  const row = {
    organization_id: GYM_A, athlete_id: KID, lineage_id: 'd-slip', drill_id: 'd-slip', performed_on: TODAY,
    evidence_kind: 'session', session_id: 's-kid', attempt_id: null, note: '', marked_by_account_id: COACH_A,
    ...overrides,
  };
  const keys = Object.keys(row);
  const { rows } = await client.query(
    `insert into ${T} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning mark_id::text as mark_id`,
    Object.values(row),
  );
  return rows[0].mark_id as string;
}

const count = async () => Number((await client.query(`select count(*)::int as n from ${T}`)).rows[0].n);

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
  client = await recreateDatabase(DATABASE_NAME);
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (fullSchema.applyFullSchema as (c: Client, o: { infraDir: string }) => Promise<unknown>)(client, { infraDir: INFRA_DIR });
  await seedGym(client);
});

afterAll(async () => {
  await client?.end().catch(() => {});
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

// Each test starts from no marks. A direct DELETE is refused by the guard
// (tested below), so the cleanup runs with triggers off, for this transaction only.
beforeEach(async () => {
  await client.query('BEGIN');
  try {
    await client.query(`set local session_replication_role = replica`);
    await client.query(`delete from ${T}`);
    await client.query(`delete from pilot.audit_events where entity_type = 'independent_execution'`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
});

describe('the table', () => {
  test('evidence shape, note and reason caps', async () => {
    for (const blank of ['  ', '\t\n', ' \r\n ']) {
      await expect(rawInsert({ evidence_kind: 'note', session_id: null, note: blank })).rejects.toThrow(/evidence_check/);
    }
    await expect(rawInsert({ evidence_kind: 'session', session_id: null })).rejects.toThrow(/evidence_check/);
    await expect(rawInsert({ evidence_kind: 'attempt', attempt_id: 'att-kid' })).rejects.toThrow(/evidence_check/);
    await expect(rawInsert({ evidence_kind: 'video' })).rejects.toThrow(/evidence_check/);
    await expect(rawInsert({ note: 'x'.repeat(141) })).rejects.toThrow(/note_check/);
  });

  test("1-2. the guard: this gym's drill and lineage, this athlete's evidence, no future day, born live, a writer of this gym", async () => {
    await expect(rawInsert({ lineage_id: 'd-jab' })).rejects.toThrow(/INDEPENDENT_EXECUTION_DRILL_OF_THIS_GYM/);
    await expect(rawInsert({ organization_id: GYM_B, drill_id: 'd-slip', marked_by_account_id: COACH_B, session_id: 's-kid' }))
      .rejects.toThrow(/INDEPENDENT_EXECUTION_DRILL_OF_THIS_GYM/);
    await expect(rawInsert({ session_id: 's-sib' })).rejects.toThrow(/INDEPENDENT_EXECUTION_EVIDENCE_OF_THIS_ATHLETE/);
    await expect(rawInsert({ evidence_kind: 'attempt', session_id: null, attempt_id: 'att-sib' }))
      .rejects.toThrow(/INDEPENDENT_EXECUTION_EVIDENCE_OF_THIS_ATHLETE/);
    await expect(rawInsert({ performed_on: '2999-01-01' })).rejects.toThrow(/INDEPENDENT_EXECUTION_NOT_IN_FUTURE/);
    // The gym's tomorrow is refused even when UTC has already reached it.
    const gymTomorrow = (await client.query(`select ((now() at time zone 'America/New_York')::date + 1)::text as d`)).rows[0].d;
    await expect(rawInsert({ performed_on: gymTomorrow })).rejects.toThrow(/INDEPENDENT_EXECUTION_NOT_IN_FUTURE/);
    await expect(rawInsert({ withdrawn_at: new Date().toISOString(), withdrawn_by_account_id: COACH_A, withdrawn_reason: 'x' }))
      .rejects.toThrow(/INDEPENDENT_EXECUTION_IS_BORN_LIVE/);
    for (const writer of [GUARDIAN_A, COACH_B, null]) {
      await expect(rawInsert({ marked_by_account_id: writer })).rejects.toThrow(/INDEPENDENT_EXECUTION_WRITER_OF_THIS_GYM/);
    }
    await client.query(`update pilot.organization_memberships set active_flag = false where account_id = $1`, [COACH_A2]);
    try {
      await expect(rawInsert({ marked_by_account_id: COACH_A2 })).rejects.toThrow(/INDEPENDENT_EXECUTION_WRITER_OF_THIS_GYM/);
    } finally {
      await client.query(`update pilot.organization_memberships set active_flag = true where account_id = $1`, [COACH_A2]);
    }
    expect(await count()).toBe(0);
    // The partial unique index holds even without the module's lock.
    await rawInsert();
    await expect(rawInsert({ note: 'second' })).rejects.toThrow(/uq_independent_executions_live/);
  });

  test("3. one live mark per athlete per drill lineage; another athlete's is theirs; after a withdrawal it can be marked again", async () => {
    const first = await rawInsert({ lineage_id: 'd-jab', drill_id: 'd-jab' });
    await expect(rawInsert({ lineage_id: 'd-jab', drill_id: 'd-jab-v2', evidence_kind: 'note', session_id: null, note: 'v2' }))
      .rejects.toThrow(/uq_independent_executions_live/);
    await rawInsert({ athlete_id: SIBLING, lineage_id: 'd-jab', drill_id: 'd-jab', session_id: 's-sib' });
    await client.query(`update ${T} set withdrawn_at = now(), withdrawn_by_account_id = $2, withdrawn_reason = 'Wrong athlete.' where mark_id = $1`, [first, COACH_A]);
    await rawInsert({ lineage_id: 'd-jab', drill_id: 'd-jab-v2', evidence_kind: 'attempt', session_id: null, attempt_id: 'att-kid' });
    const live = await client.query(`select athlete_id, drill_id from ${T} where withdrawn_at is null order by athlete_id`);
    expect(live.rows).toEqual([{ athlete_id: KID, drill_id: 'd-jab-v2' }, { athlete_id: SIBLING, drill_id: 'd-jab' }]);
  });

  test('4. no hand delete; only the withdrawal changes a row, once, by a writer of this gym', async () => {
    const id = await rawInsert();
    await expect(client.query(`delete from ${T} where mark_id = $1`, [id])).rejects.toThrow(/INDEPENDENT_EXECUTION_IS_NOT_DELETED/);
    await expect(client.query(`update ${T} set note = 'changed' where mark_id = $1`, [id])).rejects.toThrow(/INDEPENDENT_EXECUTION_IS_FIXED/);
    await expect(client.query(`update ${T} set performed_on = '2026-01-01', withdrawn_at = now(), withdrawn_by_account_id = $2, withdrawn_reason = 'x' where mark_id = $1`, [id, COACH_A]))
      .rejects.toThrow(/INDEPENDENT_EXECUTION_IS_FIXED/);
    for (const outsider of [GUARDIAN_A, COACH_B]) {
      await expect(client.query(`update ${T} set withdrawn_at = now(), withdrawn_by_account_id = $2, withdrawn_reason = 'x' where mark_id = $1`, [id, outsider]))
        .rejects.toThrow(/INDEPENDENT_EXECUTION_WRITER_OF_THIS_GYM/);
    }
    await expect(client.query(`update ${T} set withdrawn_at = now(), withdrawn_by_account_id = $2, withdrawn_reason = E'\\t\\n' where mark_id = $1`, [id, COACH_A]))
      .rejects.toThrow(/withdrawn_check/);
    await expect(client.query(`update ${T} set withdrawn_at = now(), withdrawn_by_account_id = $2 where mark_id = $1`, [id, COACH_A]))
      .rejects.toThrow(/withdrawn_check/);
    await expect(client.query(`update ${T} set withdrawn_at = now(), withdrawn_by_account_id = $2, withdrawn_reason = $3 where mark_id = $1`, [id, COACH_A, 'x'.repeat(141)]))
      .rejects.toThrow(/withdrawn_check/);
    await client.query(`update ${T} set withdrawn_at = now(), withdrawn_by_account_id = $2, withdrawn_reason = 'x' where mark_id = $1`, [id, ADMIN_A]);
    for (const undo of [
      `update ${T} set withdrawn_at = null, withdrawn_by_account_id = null, withdrawn_reason = null where mark_id = $1`,
      `update ${T} set withdrawn_reason = 'other' where mark_id = $1`,
    ]) {
      await expect(client.query(undo, [id])).rejects.toThrow(/INDEPENDENT_EXECUTION_WITHDRAWAL_IS_FINAL/);
    }
  });

  test('5. deleting a staff account detaches it; deleting the athlete takes their marks', async () => {
    const id = await rawInsert({ marked_by_account_id: LEAVER });
    await client.query(`update ${T} set withdrawn_at = now(), withdrawn_by_account_id = $2, withdrawn_reason = 'x' where mark_id = $1`, [id, LEAVER]);
    await client.query(`delete from pilot.organization_memberships where account_id = $1`, [LEAVER]);
    await client.query(`delete from pilot.accounts where account_id = $1`, [LEAVER]);
    const detached = await client.query(`select marked_by_account_id, withdrawn_by_account_id, withdrawn_reason from ${T} where mark_id = $1`, [id]);
    expect(detached.rows).toEqual([{ marked_by_account_id: null, withdrawn_by_account_id: null, withdrawn_reason: 'x' }]);

    await rawInsert({ athlete_id: GONE, session_id: 's-gone' });
    await client.query(`delete from pilot.athletes where organization_id = $1 and athlete_id = $2`, [GYM_A, GONE]);
    expect(Number((await client.query(`select count(*)::int as n from ${T} where athlete_id = $1`, [GONE])).rows[0].n)).toBe(0);

    // A session moved to another athlete (entities.ts upsertSession sets athlete_id) must not let a
    // mark that cites it block the purge of its new owner: the mark goes with its evidence.
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
         emergency_contact, active_flag, coach_id, created_at, updated_at, deleted_at)
       values ($1, 'ath-ind-new-owner', 'New Owner', '2014-01-01', 'fly', 'active', 'contact', true, $2, now(), now(), null)`,
      [GYM_A, COACH_A],
    );
    await client.query(
      `insert into pilot.sessions (organization_id, session_id, athlete_id, date, rpe, rpe_method, notes,
         completed_flag, created_at, updated_at, duration_minutes)
       values ($1, 's-moved', $2, current_date, 5, 'athlete_post_session_self_report', '', true, now(), now(), 60)`,
      [GYM_A, KID],
    );
    const cited = await rawInsert({ session_id: 's-moved' });
    await client.query(`update pilot.sessions set athlete_id = 'ath-ind-new-owner' where organization_id = $1 and session_id = 's-moved'`, [GYM_A]);
    await client.query(`delete from pilot.athletes where organization_id = $1 and athlete_id = 'ath-ind-new-owner'`, [GYM_A]);
    expect((await client.query(`select 1 from ${T} where mark_id = $1`, [cited])).rows).toEqual([]);
  });

  test('5b. from inside another trigger, only a detach is admitted', async () => {
    const id = await rawInsert();
    await client.query(`create function pg_temp.ie_rewrite() returns trigger language plpgsql as $f$
      begin update pilot.independent_executions set note = 'rewritten' where athlete_id = new.athlete_id; return new; end $f$`);
    await client.query(`create trigger ie_rewrite_test after update on pilot.athletes for each row execute function pg_temp.ie_rewrite()`);
    try {
      await expect(client.query(`update pilot.athletes set updated_at = now() where organization_id = $1 and athlete_id = $2`, [GYM_A, KID]))
        .rejects.toThrow(/INDEPENDENT_EXECUTION_CASCADE_ONLY_DETACHES/);
    } finally {
      await client.query(`drop trigger ie_rewrite_test on pilot.athletes`);
    }
    expect((await client.query(`select note from ${T} where mark_id = $1`, [id])).rows).toEqual([{ note: '' }]);
  });
});

describe('6. the runner', () => {
  type Runner = { applyMigrationTransaction: (c: Client, sql: string) => Promise<void> };
  const runner = async () => (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)) as unknown as Runner;

  test('applies again as a no-op on the full schema, under a caller search_path too', async () => {
    const live = await rawInsert();
    const withdrawn = await rawInsert({ lineage_id: 'd-jab', drill_id: 'd-jab', evidence_kind: 'attempt', session_id: null, attempt_id: 'att-kid' });
    await client.query(`update ${T} set withdrawn_at = now(), withdrawn_by_account_id = $2, withdrawn_reason = 'Wrong drill.' where mark_id = $1`, [withdrawn, COACH_A]);
    const rows = async () => (await client.query(`select * from ${T} order by mark_id`)).rows;
    const before = await rows();
    expect(before.map((r) => r.mark_id).sort()).toEqual([live, withdrawn].sort());
    await client.query('set search_path = pilot, public');
    try {
      await (await runner()).applyMigrationTransaction(client, migrationSql);
      expect((await client.query('show search_path')).rows[0].search_path).toBe('pilot, public');
    } finally {
      await client.query('reset search_path');
    }
    expect(await rows()).toEqual(before);
  });

  test('refuses a database where it never ran, or a table made another way', async () => {
    const bare = await recreateDatabase(`${DATABASE_NAME}_bare`);
    try {
      const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
      await (fullSchema.applyFullSchema as (c: Client, o: { infraDir: string }) => Promise<unknown>)(bare, { infraDir: INFRA_DIR });
      await bare.query('set session_replication_role = replica');
      await bare.query(`drop trigger trg_independent_executions_guard on ${T}`);
      await bare.query('reset session_replication_role');
      await expect((await runner()).applyMigrationTransaction(bare, 'select 1')).rejects.toThrow(/INDEPENDENT_EXECUTIONS_NOT_READY:.*trigger_ready/);
      await bare.query(`alter table ${T} enable trigger trg_independent_executions_guard`).catch(() => {});
      await (await runner()).applyMigrationTransaction(bare, migrationSql);
      await bare.query(`alter table ${T} disable trigger trg_independent_executions_guard`);
      await expect((await runner()).applyMigrationTransaction(bare, 'select 1')).rejects.toThrow(/INDEPENDENT_EXECUTIONS_NOT_READY:.*trigger_ready/);
      await bare.query(`alter table ${T} enable trigger trg_independent_executions_guard`);
      await bare.query(`drop index pilot.uq_independent_executions_live`);
      await expect((await runner()).applyMigrationTransaction(bare, 'select 1')).rejects.toThrow(/INDEPENDENT_EXECUTIONS_NOT_READY:.*indexes_ready/);
      await bare.query(`drop table ${T}`);
      await expect((await runner()).applyMigrationTransaction(bare, 'select 1')).rejects.toThrow(/INDEPENDENT_EXECUTIONS_NOT_READY/);
      await (await runner()).applyMigrationTransaction(bare, migrationSql);
      await bare.query(`alter table ${T} drop constraint pilot_independent_executions_withdrawn_check`);
      await expect((await runner()).applyMigrationTransaction(bare, migrationSql)).rejects.toThrow(/INDEPENDENT_EXECUTIONS_NOT_READY:.*constraints_ready/);
    } finally {
      await bare.end();
    }
  });
});
