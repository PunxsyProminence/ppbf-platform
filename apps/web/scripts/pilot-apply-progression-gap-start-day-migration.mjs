import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the SHADOW U5 start-day migration (step 3a: a gap's coach-recorded start day on pilot.progression_gaps, and the
// attempt table of its write) inside one transaction. The operator names the host and database they believe they are pointing
// at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const GAPS = 'pilot.progression_gaps';
const ATTEMPTS = 'pilot.progression_gap_start_day_attempts';

// No text is removed before a comparison: spaces, parentheses and literals stay as PostgreSQL prints them. A key prints no
// expression, so it is compared exactly with pg_get_constraintdef's text (the same on 16.16 and 18.4, the suite's two versions).
// Checks and indexes carry expressions and literals: each is built again from the runner's copy (CHECKS, INDEXES) on a reference
// table, inside a savepoint that is rolled back before the commit, and the two are compared as the same server prints them, so a
// regrouped AND or OR, or another literal, refuses on any server version.
const literal = (text) => `'${text.replace(/'/g, "''")}'`;

// A key by name ON its table, of this kind, validated, printed as this migration defines it.
const constraintReady = (table, name, type, definition) => `exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('${table}') and c.conname = '${name}' and c.contype = '${type}' and c.convalidated
         and pg_get_constraintdef(c.oid) = ${literal(definition)}
    )`;

const REFERENCE = 'pilot.progression_gap_start_day_readiness_reference';
// A check by name ON its table, validated, printed as its reference prints.
const checkReady = (table, name) => `exists (
      select 1 from pg_constraint c
        join pg_constraint r on r.conrelid = to_regclass('${REFERENCE}') and r.conname = c.conname
       where c.conrelid = to_regclass('${table}') and c.conname = '${name}' and c.contype = 'c' and c.convalidated
         and pg_get_constraintdef(c.oid) = pg_get_constraintdef(r.oid)
    )`;

// The named columns (or, with no names, every column in order) with type, nullability and default, and no other.
const columnsReady = (table, columns, names = null) => `coalesce((
      select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || case when a.attnotnull then ' not null' else '' end
                        || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), ''),
                        ', ' order by ${names ? 'a.attname' : 'a.attnum'})
        from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where a.attrelid = to_regclass('${table}') and a.attnum > 0 and not a.attisdropped
         ${names ? `and a.attname in (${names.map(literal).join(', ')})` : ''}
    ), '') = ${literal(columns)}`;

// An index by name ON its table; valid, ready and live (a failed build leaves an index that CREATE INDEX IF NOT EXISTS keeps);
// unique exactly when its reference is; and the same method, columns and predicate as its reference prints after USING.
const indexReady = (name, table, reference) => `exists (
      select 1 from pg_index i join pg_index r on r.indexrelid = to_regclass('pilot.${reference}')
       where i.indexrelid = to_regclass('pilot.${name}') and i.indrelid = to_regclass('${table}')
         and i.indisvalid and i.indisready and i.indislive and i.indisunique = r.indisunique
         and substring(pg_get_indexdef(i.indexrelid) from ' USING .*$') = substring(pg_get_indexdef(r.indexrelid) from ' USING .*$')
    )`;

const TS = 'timestamp with time zone';
// By name: the six this migration adds to pilot.progression_gaps. The table's other columns belong to other migrations.
const GAP_COLUMN_NAMES = ['delivered_on', 'start_day_changed', 'start_day_recorded_at', 'start_day_recorded_by_account_id',
  'start_day_recorded_by_role', 'start_day_version'];
const GAP_COLUMNS = `delivered_on date, start_day_changed boolean not null default false, start_day_recorded_at ${TS}, start_day_recorded_by_account_id text, start_day_recorded_by_role text, start_day_version integer not null default 0`;
// Every column of the attempt table, in order: ids, a day and versions only, no names or notes.
const ATTEMPT_COLUMNS = 'attempt_id uuid not null default gen_random_uuid(), request_id uuid not null, organization_id text not null, athlete_id text not null, gap_id text not null, account_id text not null, day date, expected_start_day_version integer not null, status text not null default \'pending\'::text, result_version integer, created_at '
  + `${TS} not null default clock_timestamp()`;

const CONSTRAINTS = [
  [ATTEMPTS, 'pilot_progression_gap_start_day_attempts_pkey', 'p', 'PRIMARY KEY (attempt_id)'],
  [ATTEMPTS, 'pilot_progression_gap_start_day_attempts_athlete_fk', 'f',
    'FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE'],
  [ATTEMPTS, 'pilot_progression_gap_start_day_attempts_gap_fk', 'f',
    'FOREIGN KEY (gap_id, organization_id, athlete_id) REFERENCES pilot.progression_gaps(gap_id, organization_id, athlete_id) ON DELETE CASCADE'],
];

const CHECKS = [
  [GAPS, 'pilot_progression_gaps_start_day_check', 'start_day_version >= 0 and (start_day_version = 0) = (start_day_recorded_at is null)'
    + ' and (start_day_recorded_at is null) = (start_day_recorded_by_account_id is null) and (start_day_recorded_at is null) = (start_day_recorded_by_role is null)'
    + " and (start_day_recorded_by_role is null or start_day_recorded_by_role in ('coach', 'admin', 'organization_admin'))"
    + ' and (start_day_version > 0 or (delivered_on is null and not start_day_changed)) and (not start_day_changed or start_day_version >= 2)'],
  [ATTEMPTS, 'pilot_progression_gap_start_day_attempts_status_check', "status in ('pending', 'applied', 'refused', 'expired')"],
  [ATTEMPTS, 'pilot_progression_gap_start_day_attempts_result_check', "expected_start_day_version >= 0 and (status = 'applied') = (result_version is not null)"
    + ' and (result_version is null or result_version = expected_start_day_version + 1)'],
];
// Each index as the migration writes it after its table, and the name its reference is built under.
const INDEXES = [
  ['pilot_progression_gaps_gap_athlete_scope', GAPS, 'unique', '(gap_id, organization_id, athlete_id)', 'progression_gap_start_day_reference_scope'],
  ['pilot_progression_gap_start_day_attempts_one_open_per_request', ATTEMPTS, 'unique', "(organization_id, request_id) where status in ('pending', 'applied')",
    'progression_gap_start_day_reference_one_open'],
  ['idx_progression_gap_start_day_attempts_pending', ATTEMPTS, '', "(organization_id, athlete_id, created_at) where status = 'pending'",
    'progression_gap_start_day_reference_pending'],
  ['idx_progression_gap_start_day_attempts_gap', ATTEMPTS, '', '(organization_id, athlete_id, gap_id)', 'progression_gap_start_day_reference_gap'],
];
// The columns the checks and indexes read, with the migration's types (a check prints its casts from them).
const REFERENCE_SQL = `create table ${REFERENCE} (delivered_on date, start_day_recorded_by_account_id text, start_day_recorded_by_role text,
    start_day_recorded_at timestamptz, start_day_changed boolean, start_day_version integer, status text, result_version integer,
    expected_start_day_version integer, gap_id text, organization_id text, athlete_id text, request_id uuid, created_at timestamptz);
  ${CHECKS.map(([, name, source]) => `alter table ${REFERENCE} add constraint ${name} check (${source});`).join('\n  ')}
  ${INDEXES.map(([, , unique, source, reference]) => `create ${unique} index ${reference} on ${REFERENCE} ${source};`).join('\n  ')}`;

// md5 of the guard function's body, the text between its dollar quotes, carriage returns removed. A change to the guard changes
// this too, on purpose: readiness then refuses until it is updated here.
const GUARD_BODY_MD5 = 'ab582dd4ab6574ff9728b184e4b6aaf4';

// Readiness asserts the result, not the attempt. Each name says which object failed. The guard trigger fires in ordinary sessions,
// BEFORE (2) each ROW (1) on INSERT (4) and UPDATE (16), not on DELETE (8), on an update of any column (no column list) and with
// no WHEN condition, and calls the migration's function, plpgsql with the migration's body.
const READINESS_QUERY = `
  select
    ${columnsReady(GAPS, GAP_COLUMNS, GAP_COLUMN_NAMES)} as gap_columns_ready,
    ${columnsReady(ATTEMPTS, ATTEMPT_COLUMNS)} as attempt_columns_ready,
    ${CONSTRAINTS.map(([table, name, type, definition]) => `${constraintReady(table, name, type, definition)} as ${name.replace(/^pilot_progression_/, '')}_ready`).join(',\n    ')},
    ${CHECKS.map(([table, name]) => `${checkReady(table, name)} as ${name.replace(/^pilot_progression_/, '')}_ready`).join(',\n    ')},
    ${INDEXES.map(([name, table, , , reference]) => `${indexReady(name, table, reference)} as ${name.replace(/^(pilot|idx)_progression_/, '')}_index_ready`).join(',\n    ')},
    exists (
      select 1 from pg_trigger t
       where t.tgrelid = to_regclass('${ATTEMPTS}') and t.tgname = 'trg_progression_gap_start_day_attempts_guard'
         and not t.tgisinternal and t.tgenabled in ('O', 'A')
         and t.tgfoid = to_regprocedure('pilot.progression_gap_start_day_attempts_guard()')
         and (t.tgtype & 3) = 3 and (t.tgtype & 28) = 20 and t.tgattr = ''::int2vector and t.tgqual is null
    ) as attempts_guard_ready,
    exists (
      select 1 from pg_proc p join pg_language l on l.oid = p.prolang
       where p.oid = to_regprocedure('pilot.progression_gap_start_day_attempts_guard()') and l.lanname = 'plpgsql'
         and md5(replace(p.prosrc, chr(13), '')) = '${GUARD_BODY_MD5}'
    ) as attempts_guard_function_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // Locks, on every run: the file's first statement takes SHARE ROW EXCLUSIVE on pilot.athletes, holding nothing while it
    // waits (athlete writes then wait; reads, row locks and other tables' key checks do not). Then ACCESS EXCLUSIVE on the
    // attempt table once it exists, then on pilot.progression_gaps, both NOWAIT, in the start-day write's order (design 7.3).
    // So a run never waits while it holds a lock and is never part of a deadlock: one that meets a busy lock ends this attempt
    // (55P03) and rolls back whole, and applyMigrationWithRetry runs the whole transaction again. Without NOWAIT, a soft delete
    // holding its athlete row, a gap insert for that athlete waiting on it, and a run waiting on that insert's gap lock made a
    // cycle (the three-transaction test). Every lock is held to commit. Two bounds, local to this transaction, as the
    // composite-set-null-scope runner sets them:
    //  - lock_timeout: a wait for any one lock that reaches 10 s gives up (55P03) rather than queue behind a long transaction,
    //    with that table's traffic queued behind this one;
    //  - statement_timeout: no statement runs past 30 s, its waits and its work (a check's scan of the gaps) together.
    // Either way everything rolls back, nothing is half-applied, and the operator re-runs once the contention has cleared.
    await client.query("set local lock_timeout = '10s'");
    await client.query("set local statement_timeout = '30s'");
    await client.query(sql);
    // pg_get_constraintdef leaves out `pilot.` when pilot is on the search_path; read with only the catalog on it.
    await client.query('set local search_path to pg_catalog');
    // The reference checks and indexes exist only inside this savepoint: readiness reads them, then they are rolled back.
    await client.query('savepoint progression_gap_start_day_reference');
    await client.query(REFERENCE_SQL);
    const readiness = await client.query(READINESS_QUERY);
    await client.query('rollback to savepoint progression_gap_start_day_reference');
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`PROGRESSION_GAP_START_DAY_NOT_READY: ${missing.join(', ')}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

// A busy lock (55P03, from a NOWAIT or the athletes' lock_timeout) ends one attempt with nothing applied; the release tries the
// whole transaction 5 times, 2 to 5 s apart, then fails with the lock's message.
export const LOCK_RETRY = { attempts: 5, delayMs: () => 2_000 + Math.floor(Math.random() * 3_001) };

export async function applyMigrationWithRetry(client, sql, { attempts = LOCK_RETRY.attempts, delayMs = LOCK_RETRY.delayMs, onRetry = () => {} } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await applyMigrationTransaction(client, sql);
      return attempt;
    } catch (error) {
      if (error?.code !== '55P03') throw error;
      if (attempt >= attempts) {
        throw new Error(`PROGRESSION_GAP_START_DAY_LOCK_BUSY: a lock was still held after ${attempts} attempts (${error.message}); nothing was applied, re-run in a quiet window`);
      }
      await onRetry(attempt, error);
      await new Promise((resolve) => setTimeout(resolve, delayMs()));
    }
  }
}

export async function run() {
  const connectionString = process.env.AZURE_POSTGRES_CONNECTION_STRING?.trim();
  if (!connectionString) throw new Error('MISSING_AZURE_POSTGRES_CONNECTION_STRING');
  const target = assertDeclaredWriteTargetFromEnv(connectionString);

  const migrationPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../infra/azure/pilot_slice_postgres_progression_gap_start_day_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  await client.connect();
  try {
    const attempts = await applyMigrationWithRetry(client, sql, {
      onRetry: (attempt, error) => console.error(`lock busy on attempt ${attempt} of ${LOCK_RETRY.attempts}, nothing applied, retrying: ${error.message}`),
    });
    console.log(`attempts: ${attempts}`);
  } finally {
    await client.end();
  }

  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied progression gap start-day migration: ${migrationPath}`);
  console.log('PILOT PROGRESSION GAP START DAY MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT PROGRESSION GAP START DAY MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
