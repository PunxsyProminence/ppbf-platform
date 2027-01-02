import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the improvement-issue migration (ALGO-IMPROVE slice 14a) in one transaction, as
// pilot-apply-improvement-drafts-migration.mjs does. App Overwatch only, released before any writer (14b). A host or
// database other than PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE refuses before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const ISSUES = 'pilot.improvement_issues';
const ASSIGNMENTS = 'pilot.drill_assignments';

// Every column in order, `!` for not null, as format_type names the type, `=` its default.
export const COLUMNS = 'organization_id text!, acceptance_id uuid!, athlete_id text!, assignment_id text, workout_issue_id uuid, '
  + 'issued_by_account_id text, issued_at timestamp with time zone!=now(), limit_rows jsonb!, confirmations jsonb!=\'[]\'::jsonb';
// Every key and check, as md5 of "name definition" lines in name order (the 'keys' query in notReady).
export const KEY_DIGEST = '7d58f15f8262340a0825f3da0793d882';
const LEVEL_CHECK = `CHECK ((demand_level = ANY (ARRAY['A'::text, 'B'::text, 'C'::text])))`;
const INDEXES = {
  by_athlete: `CREATE INDEX idx_improvement_issues_athlete ON ${ISSUES} USING btree (organization_id, athlete_id)`,
  by_maker: `CREATE INDEX idx_improvement_issues_maker ON ${ISSUES} USING btree (issued_by_account_id) WHERE (issued_by_account_id IS NOT NULL)`,
};

/** A refusal this runner words itself: its message is safe to print. */
class MigrationRefusal extends Error {}

// Readiness asserts the result, not the attempt: `if not exists` keeps a same-named object of another
// shape. Returns the names of what is not as the file gives it.
export async function notReady(client, sql) {
  const missing = [];
  const check = async (name, text, params) => {
    if ((await client.query(`select (${text}) is true as ready`, params)).rows[0]?.ready !== true) missing.push(name);
  };
  await check('demand_level', `exists (select 1 from pg_attribute where attrelid = to_regclass($1) and attname = 'demand_level'
    and atttypid = 'text'::regtype and not attnotnull and not atthasdef and not attisdropped)`, [ASSIGNMENTS]);
  await check('demand_level_check', `(select pg_get_constraintdef(oid) from pg_constraint where conrelid = to_regclass($1)
    and conname = 'pilot_drill_assignments_demand_level_check') = $2`, [ASSIGNMENTS, LEVEL_CHECK]);
  await check('columns', `(select string_agg(attname || ' ' || format_type(atttypid, atttypmod) || case when attnotnull then '!' else '' end
      || coalesce('=' || pg_get_expr(adbin, adrelid), ''), ', ' order by attnum)
    from pg_attribute left join pg_attrdef on adrelid = attrelid and adnum = attnum
    where attrelid = to_regclass($1) and attnum > 0 and not attisdropped) = $2`, [ISSUES, COLUMNS]);
  // contype: 18 also lists NOT NULLs here, 16 does not. A check not validated counts too, so a stray one shows.
  await check('keys', `(select md5(string_agg(conname || ' ' || pg_get_constraintdef(oid), E'\\n' order by conname collate "C"))
    from pg_constraint where conrelid = to_regclass($1) and contype in ('p', 'f', 'c', 'u', 'x')) = $2`, [ISSUES, KEY_DIGEST]);
  for (const [name, definition] of Object.entries(INDEXES)) {
    await check(`${name}_index`, 'exists (select 1 from pg_index where indisvalid and indisready and pg_get_indexdef(indexrelid) = $1)', [definition]);
  }
  // tgtype: row 1, before 2, insert 4, delete 8, update 16.
  await check('guard', `exists (select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid
    where t.tgrelid = to_regclass($1) and t.tgname = 'trg_improvement_issues_guard' and not t.tgisinternal and t.tgenabled in ('O', 'A')
      and t.tgtype = 31 and t.tgqual is null and p.oid = to_regprocedure('pilot.improvement_issues_guard()') and p.prosrc = $2)`,
  [ISSUES, sql.split('$improvement_issues_guard$')[1] ?? null]);
  return missing;
}

// Bare tokens of the connection-target guard (lib/postgres-write-target.mjs).
const SAFE_MESSAGES = new Set([
  'INVALID_POSTGRES_CONNECTION_STRING', 'INVALID_POSTGRES_PROTOCOL', 'INCOMPLETE_POSTGRES_TARGET',
  'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME', 'MISSING_PPBF_EXPECTED_POSTGRES_DATABASE', 'POSTGRES_TARGET_MISMATCH',
  // The file's own refusal when an earlier migration is missing.
  'IMPROVEMENT_ISSUE_NOT_READY: apply the progression, workout-issues and improvement-drafts migrations first',
]);

function sqlState(error) {
  const code = error?.code;
  return typeof code === 'string' && /^(?=.*[0-9])[0-9A-Z]{5}$/.test(code) ? `SQLSTATE ${code}` : 'no SQLSTATE';
}

/** The log is public (Actions), and a driver's message can carry a connection detail: only text worded here is printed. */
export function describeFailure(error) {
  if (error instanceof MigrationRefusal || (error instanceof Error && SAFE_MESSAGES.has(error.message))) return error.message;
  return `IMPROVEMENT_ISSUE_APPLY_FAILED (${sqlState(error)})`;
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The file waits for no lock (NOWAIT); this bounds anything it did not name.
    await client.query("set local lock_timeout = '10s'");
    await client.query("set local statement_timeout = '30s'");
    await client.query(sql);
    // The catalog's printers leave out `pilot.` when pilot is on the search_path.
    await client.query('set local search_path to pg_catalog');
    const missing = await notReady(client, sql);
    if (missing.length > 0) throw new MigrationRefusal(`IMPROVEMENT_ISSUE_NOT_READY: ${missing.join(', ')}`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

/** A busy lock (55P03) ends one attempt with nothing applied; 5 attempts, 2 to 5 s apart. */
export async function applyMigrationWithRetry(client, sql, { attempts = 5, delayMs = () => 2_000 + Math.floor(Math.random() * 3_001) } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await applyMigrationTransaction(client, sql);
      return attempt;
    } catch (error) {
      if (error?.code !== '55P03') throw error;
      if (attempt >= attempts) {
        throw new MigrationRefusal(`IMPROVEMENT_ISSUE_LOCK_BUSY: a lock was still held after ${attempts} attempts; nothing was applied, re-run in a quiet window`);
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs()));
    }
  }
}

export async function run() {
  const connectionString = process.env.AZURE_POSTGRES_CONNECTION_STRING?.trim();
  if (!connectionString) throw new MigrationRefusal('MISSING_AZURE_POSTGRES_CONNECTION_STRING');
  const target = assertDeclaredWriteTargetFromEnv(connectionString);
  const migrationPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../infra/azure/pilot_slice_postgres_improvement_issue_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  // A lost connection also rejects the waiting query, which is what gets reported.
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (error) {
    throw new MigrationRefusal(`IMPROVEMENT_ISSUE_CONNECT_FAILED (${sqlState(error)})`);
  }
  try {
    console.log(`attempts: ${await applyMigrationWithRetry(client, sql)}`);
  } finally {
    await client.end();
  }
  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied improvement issue migration: ${migrationPath}`);
  console.log('PILOT IMPROVEMENT ISSUE MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT IMPROVEMENT ISSUE MIGRATION FAIL');
    console.error(describeFailure(error));
    process.exit(1);
  }
}
