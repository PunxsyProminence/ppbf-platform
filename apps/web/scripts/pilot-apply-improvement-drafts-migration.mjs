import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the improvement-drafts migration (ALGO-IMPROVE-S12-DRAFTS PR a) in one transaction, as
// pilot-apply-behaviour-drafts-migration.mjs does. App Overwatch only, released before any writer. A host or
// database other than PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE refuses before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const DRAFTS = 'pilot.improvement_drafts';

// Every column in order, `!` for not null, as format_type names the type, `=` its default.
export const COLUMNS = 'organization_id text!, row_id uuid!=gen_random_uuid(), draft_id uuid!, row_kind text!, athlete_id text!, '
  + 'created_by_account_id text, created_at timestamp with time zone!=now(), request_key text, limit_rows jsonb, '
  + 'deidentified_at timestamp with time zone, target_kind text, behaviour_key text, gap_id text, harder_lineage text, '
  + 'harder_version integer, harder_level text, asked_on date, target_chosen_on date, algorithm_version text, ordering text, '
  + 'list jsonb, outcome text, option_kind text, option_lineage text, option_version integer, option_demand_level text, '
  + 'option_contact_level text, option_from_full_list boolean, closed_as text, reason text, confirmations jsonb, '
  + 'without_7_day_number boolean, decided_on date, decision_id uuid';
// Every key and check, as md5 of "name definition" lines in name order (the 'keys' query in notReady).
export const KEY_DIGEST = '93ebd6b5d0759e8db8711eec2f5abb1b';
// Table, trigger, function, the dollar quote of its body in the file, and pg_trigger.tgtype
// (row 1, before 2, insert 4, delete 8, update 16).
const TRIGGERS = {
  guard: [DRAFTS, 'trg_improvement_drafts_guard', 'improvement_drafts_guard()', 'improvement_drafts_guard', 31],
  follow_athlete: ['pilot.athletes', 'pilot_improvement_drafts_follow_athlete', 'improvement_drafts_follow_athlete()', 'improvement_drafts_follow_athlete', 11],
};
const INDEXES = {
  one_outcome: `CREATE UNIQUE INDEX pilot_improvement_drafts_one_outcome ON ${DRAFTS} USING btree (organization_id, draft_id) WHERE (row_kind = 'outcome'::text)`,
  one_per_request_key: `CREATE UNIQUE INDEX pilot_improvement_drafts_one_per_request_key ON ${DRAFTS} USING btree (organization_id, request_key) WHERE (request_key IS NOT NULL)`,
  by_athlete: `CREATE INDEX idx_improvement_drafts_athlete ON ${DRAFTS} USING btree (organization_id, athlete_id)`,
  by_maker: `CREATE INDEX idx_improvement_drafts_maker ON ${DRAFTS} USING btree (created_by_account_id) WHERE (created_by_account_id IS NOT NULL)`,
  by_gap: `CREATE INDEX idx_improvement_drafts_gap ON ${DRAFTS} USING btree (gap_id, organization_id, athlete_id) WHERE (gap_id IS NOT NULL)`,
  by_decision: `CREATE INDEX idx_improvement_drafts_decision ON ${DRAFTS} USING btree (organization_id, decision_id) WHERE (decision_id IS NOT NULL)`,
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
  await check('columns', `(select string_agg(attname || ' ' || format_type(atttypid, atttypmod) || case when attnotnull then '!' else '' end
      || coalesce('=' || pg_get_expr(adbin, adrelid), ''), ', ' order by attnum)
    from pg_attribute left join pg_attrdef on adrelid = attrelid and adnum = attnum
    where attrelid = to_regclass($1) and attnum > 0 and not attisdropped) = $2`, [DRAFTS, COLUMNS]);
  // contype: 18 also lists NOT NULLs here, 16 does not. A check not validated counts too, so a stray one shows.
  await check('keys', `(select md5(string_agg(conname || ' ' || pg_get_constraintdef(oid), E'\\n' order by conname collate "C"))
    from pg_constraint where conrelid = to_regclass($1) and contype in ('p', 'f', 'c', 'u', 'x')) = $2`, [DRAFTS, KEY_DIGEST]);
  for (const [name, definition] of Object.entries(INDEXES)) {
    await check(`${name}_index`, 'exists (select 1 from pg_index where indisvalid and indisready and pg_get_indexdef(indexrelid) = $1)', [definition]);
  }
  await check('gym_day', `exists (select 1 from pg_proc where oid = to_regprocedure('pilot.improvement_drafts_gym_day(timestamptz)')
    and provolatile = 's' and proisstrict and prosrc = $1)`, [sql.split('$improvement_drafts_gym_day$')[1] ?? null]);
  for (const [name, [table, trigger, fn, quote, type]] of Object.entries(TRIGGERS)) {
    await check(name, `exists (select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid
      where t.tgrelid = to_regclass($1) and t.tgname = $2 and not t.tgisinternal and t.tgenabled in ('O', 'A') and t.tgtype = $3
        and t.tgqual is null and p.oid = to_regprocedure($4) and p.prosrc = $5)`,
    [table, trigger, type, `pilot.${fn}`, sql.split(`$${quote}$`)[1] ?? null]);
  }
  return missing;
}

// Bare tokens of the connection-target guard (lib/postgres-write-target.mjs).
const SAFE_MESSAGES = new Set([
  'INVALID_POSTGRES_CONNECTION_STRING', 'INVALID_POSTGRES_PROTOCOL', 'INCOMPLETE_POSTGRES_TARGET',
  'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME', 'MISSING_PPBF_EXPECTED_POSTGRES_DATABASE', 'POSTGRES_TARGET_MISMATCH',
  // The file's own refusal when an earlier migration is missing.
  'IMPROVEMENT_DRAFTS_NOT_READY: apply the learning-loop, drill-library-v3, workout-templates-v2, '
    + 'progression-gap-start-day and intervention-executions migrations first',
]);

function sqlState(error) {
  const code = error?.code;
  return typeof code === 'string' && /^(?=.*[0-9])[0-9A-Z]{5}$/.test(code) ? `SQLSTATE ${code}` : 'no SQLSTATE';
}

/** The log is public (Actions), and a driver's message can carry a connection detail: only text worded here is printed. */
export function describeFailure(error) {
  if (error instanceof MigrationRefusal || (error instanceof Error && SAFE_MESSAGES.has(error.message))) return error.message;
  return `IMPROVEMENT_DRAFTS_APPLY_FAILED (${sqlState(error)})`;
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
    if (missing.length > 0) throw new MigrationRefusal(`IMPROVEMENT_DRAFTS_NOT_READY: ${missing.join(', ')}`);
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
        throw new MigrationRefusal(`IMPROVEMENT_DRAFTS_LOCK_BUSY: a lock was still held after ${attempts} attempts; nothing was applied, re-run in a quiet window`);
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
    '../../../infra/azure/pilot_slice_postgres_improvement_drafts_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  // A lost connection also rejects the waiting query, which is what gets reported.
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (error) {
    throw new MigrationRefusal(`IMPROVEMENT_DRAFTS_CONNECT_FAILED (${sqlState(error)})`);
  }
  try {
    console.log(`attempts: ${await applyMigrationWithRetry(client, sql)}`);
  } finally {
    await client.end();
  }
  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied improvement drafts migration: ${migrationPath}`);
  console.log('PILOT IMPROVEMENT DRAFTS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT IMPROVEMENT DRAFTS MIGRATION FAIL');
    console.error(describeFailure(error));
    process.exit(1);
  }
}
