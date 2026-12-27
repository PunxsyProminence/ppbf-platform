import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the behaviour-drafts migration (ALGO-POSE-SLICE-2: storage for pose
// drafts) inside one transaction. Run by App Overwatch only. The operator names
// the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-athlete-track-session-issues-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const DRAFTS = 'pilot.behaviour_observations_drafts';
const CHANCES = 'pilot.behaviour_observations_draft_chances';
const REPORTS = 'pilot.behaviour_observations';

// Every column in order, `!` for not null, as format_type names the type, `=` its default.
const COLUMNS = {
  drafts: [DRAFTS, 'organization_id text!, draft_id uuid!=gen_random_uuid(), athlete_id text!, behaviour_key text!, video_session_id text, '
    + 'clip_sha256 text, rule text!, model_name text!, model_sha256 text!, model_precision text!, model_runtime text!, '
    + 'crop_from text!, altered integer[]!, ontology_version text!, run_file_sha256 text, chances_from text!, synthetic boolean!, '
    + 'filmed_on date!, task_context_key text!, task_constraint text!, created_by_account_id text, '
    + 'created_at timestamp with time zone!=now(), closed_at timestamp with time zone, stopped_at timestamp with time zone, '
    + 'withdrawn_at timestamp with time zone, deidentified_at timestamp with time zone'],
  chances: [CHANCES, 'organization_id text!, draft_id uuid!, chance integer!, start_ms integer!, middle_ms integer!, end_ms integer!, reading text!'],
};
// Every key and check on each table, as `md5` of "name definition" lines in name order (keyDigest below).
// The same on 16 and 18. Changing one in the migration means recomputing its digest with that query.
const KEY_DIGESTS = { drafts: [DRAFTS, '39c8a30dce9773afd4a7d2b0fd8bfd34'], chances: [CHANCES, '4fab4eced2e50d8a37fe34a0750a50c1'] };
// Table, trigger, function, the dollar quote of its body in the file, and pg_trigger.tgtype
// (row 1, before 2, insert 4, delete 8, update 16).
const TRIGGERS = {
  drafts_guard: [DRAFTS, 'trg_behaviour_observations_drafts_guard', 'behaviour_observations_drafts_guard', 'behaviour_drafts_guard', 31],
  chances_guard: [CHANCES, 'trg_behaviour_observations_draft_chances_guard', 'behaviour_observations_draft_chances_guard', 'behaviour_draft_chances_guard', 31],
  tap_guard: [REPORTS, 'trg_behaviour_observations_draft_tap_guard', 'behaviour_observations_draft_tap_guard', 'behaviour_draft_tap_guard', 7],
  follow_athlete: ['pilot.athletes', 'pilot_behaviour_observations_drafts_follow_athlete', 'behaviour_observations_drafts_follow_athlete', 'behaviour_drafts_follow_athlete', 11],
};
const INDEXES = {
  one_per_clip: `CREATE UNIQUE INDEX idx_behaviour_drafts_one_per_clip ON ${DRAFTS} USING btree (organization_id, athlete_id, behaviour_key, clip_sha256) WHERE (withdrawn_at IS NULL)`,
  reports_by_draft: `CREATE INDEX idx_behaviour_observations_draft ON ${REPORTS} USING btree (organization_id, draft_id) WHERE (draft_id IS NOT NULL)`,
};

/** A refusal this runner words itself: its message is safe to print. */
class MigrationRefusal extends Error {}

// Readiness asserts the result, not the attempt: `if not exists` keeps a
// same-named object of another shape. Returns the names of what is not as the file gives it.
async function notReady(client, sql) {
  const missing = [];
  const check = async (name, text, params) => {
    if ((await client.query(`select (${text}) is true as ready`, params)).rows[0]?.ready !== true) missing.push(name);
  };
  const columnList = `select string_agg(attname || ' ' || format_type(atttypid, atttypmod) || case when attnotnull then '!' else '' end
      || coalesce('=' || pg_get_expr(adbin, adrelid), ''), ', ' order by attnum)
    from pg_attribute left join pg_attrdef on adrelid = attrelid and adnum = attnum where attrelid = to_regclass($1) and attnum > 0 and not attisdropped`;
  for (const [name, [table, columns]] of Object.entries(COLUMNS)) await check(`${name}_columns`, `(${columnList}) = $2`, [table, columns]);
  await check('report_columns', `(${columnList} and attname in ('draft_id', 'draft_chance')) = 'draft_id uuid, draft_chance integer'`, [REPORTS]);
  // contype: 18 also lists NOT NULLs here, 16 does not.
  const keyDigest = `select md5(string_agg(conname || ' ' || pg_get_constraintdef(oid), E'\\n' order by conname collate "C")) from pg_constraint
    where conrelid = to_regclass($1) and contype in ('p', 'f', 'c', 'u', 'x') and convalidated`;
  for (const [name, [table, digest]] of Object.entries(KEY_DIGESTS)) await check(`${name}_keys`, `(${keyDigest}) = $2`, [table, digest]);
  const definition = '(select pg_get_constraintdef(oid) from pg_constraint where conrelid = to_regclass($1) and conname = $2 and convalidated) = $3';
  await check('report_pair_check', definition, [REPORTS, 'pilot_behaviour_observations_draft_pair_check', 'CHECK (((draft_id IS NULL) = (draft_chance IS NULL)))']);
  await check('report_draft_has_no_key', "not exists (select 1 from pg_constraint where contype = 'f' and conrelid = to_regclass($1) and confrelid = to_regclass($2))", [REPORTS, DRAFTS]);
  await check('synthetic_only', definition, [DRAFTS, 'pilot_behaviour_drafts_synthetic_only_check', "CHECK (((synthetic = true) AND (chances_from = 'generator'::text)))"]);
  for (const [name, definition] of Object.entries(INDEXES)) {
    await check(`${name}_index`, 'exists (select 1 from pg_index where indisvalid and indisready and pg_get_indexdef(indexrelid) = $1)', [definition]);
  }
  for (const [name, [table, trigger, fn, quote, type]] of Object.entries(TRIGGERS)) {
    await check(name, `exists (select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid
      where t.tgrelid = to_regclass($1) and t.tgname = $2 and not t.tgisinternal and t.tgenabled in ('O', 'A') and t.tgtype = $3
        and t.tgqual is null and p.oid = to_regprocedure($4) and p.prosrc = $5)`,
    [table, trigger, type, `pilot.${fn}()`, sql.split(`$${quote}$`)[1] ?? null]);
  }
  return missing;
}

// Bare tokens of the connection-target guard (lib/postgres-write-target.mjs), and the file's own refusal.
const SAFE_MESSAGES = new Set([
  'INVALID_POSTGRES_CONNECTION_STRING', 'INVALID_POSTGRES_PROTOCOL', 'INCOMPLETE_POSTGRES_TARGET',
  'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME', 'MISSING_PPBF_EXPECTED_POSTGRES_DATABASE', 'POSTGRES_TARGET_MISMATCH',
  'BEHAVIOUR_DRAFTS_NOT_READY: pilot.behaviour_observations does not exist -- apply the learning-loop migration first',
]);

function sqlState(error) {
  const code = error?.code;
  return typeof code === 'string' && /^(?=.*[0-9])[0-9A-Z]{5}$/.test(code) ? `SQLSTATE ${code}` : 'no SQLSTATE';
}

/** The log is public (Actions), and a driver's message can carry a connection detail: only text worded here is printed. */
export function describeFailure(error) {
  if (error instanceof MigrationRefusal || (error instanceof Error && SAFE_MESSAGES.has(error.message))) return error.message;
  return `BEHAVIOUR_DRAFTS_APPLY_FAILED (${sqlState(error)})`;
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
    if (missing.length > 0) throw new MigrationRefusal(`BEHAVIOUR_DRAFTS_NOT_READY: ${missing.join(', ')}`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

/** The most reports the migration was timed on: 0.7 s, holding the reports table throughout (PR #3100). */
export const MAX_REPORTS = 1_000_000;

/**
 * Refuses, before the migration takes any lock, a reports table larger than was
 * timed. PostgreSQL's own row estimate; -1 means it has none yet, and then the
 * rows are counted, no further than one past the limit. No table: the file's own
 * refusal says so.
 */
async function refuseUntimedSize(client, maxReports) {
  await client.query('BEGIN READ ONLY');
  try {
    await client.query("set local lock_timeout = '10s'");
    await client.query("set local statement_timeout = '30s'");
    const { rows } = await client.query('select reltuples::float8 as estimate from pg_class where oid = to_regclass($1)', [REPORTS]);
    if (rows.length === 0) return;
    let reports = rows[0].estimate;
    const counted = reports < 0;
    if (counted) {
      reports = (await client.query(`select count(*)::int as n from (select 1 from ${REPORTS} limit $1) r`, [maxReports + 1])).rows[0].n;
    }
    console.log(`behaviour reports, ${counted ? 'counted (no estimate yet)' : 'estimated'}: ${reports}`);
    if (reports > maxReports) {
      throw new MigrationRefusal(`BEHAVIOUR_DRAFTS_TABLE_TOO_LARGE: more than ${maxReports} behaviour reports, the most this was timed on; nothing was applied`);
    }
  } finally {
    await client.query('ROLLBACK').catch(() => {});
  }
}

/** A busy lock (55P03) ends one attempt with nothing applied; 5 attempts, 2 to 5 s apart. `maxReports` is lower only in tests. */
export async function applyMigrationWithRetry(client, sql, { attempts = 5, delayMs = () => 2_000 + Math.floor(Math.random() * 3_001), maxReports = MAX_REPORTS } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await refuseUntimedSize(client, maxReports);
      await applyMigrationTransaction(client, sql);
      return attempt;
    } catch (error) {
      if (error?.code !== '55P03') throw error;
      if (attempt >= attempts) {
        throw new MigrationRefusal(`BEHAVIOUR_DRAFTS_LOCK_BUSY: a lock was still held after ${attempts} attempts; nothing was applied, re-run in a quiet window`);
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
    '../../../infra/azure/pilot_slice_postgres_behaviour_drafts_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  // A lost connection also rejects the waiting query, which is what gets reported.
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (error) {
    throw new MigrationRefusal(`BEHAVIOUR_DRAFTS_CONNECT_FAILED (${sqlState(error)})`);
  }
  try {
    console.log(`attempts: ${await applyMigrationWithRetry(client, sql)}`);
  } finally {
    await client.end();
  }
  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied behaviour drafts migration: ${migrationPath}`);
  console.log('PILOT BEHAVIOUR DRAFTS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT BEHAVIOUR DRAFTS MIGRATION FAIL');
    console.error(describeFailure(error));
    process.exit(1);
  }
}
