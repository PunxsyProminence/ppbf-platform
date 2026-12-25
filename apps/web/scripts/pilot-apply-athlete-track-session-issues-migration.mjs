import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the athlete-track-session-issues migration (lane PLANPROG-1b: which
// issued workout belongs to which plan start and session) inside one
// transaction. The operator names the host and database they believe they are
// pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses
// before connecting. Shaped as pilot-apply-progression-gap-start-day-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = 'pilot.athlete_track_session_issues';

// Every column, in order, with type, nullability and default, as PostgreSQL prints them.
const COLUMNS = 'organization_id text not null, block_id text not null, block_session_id text not null, issue_id uuid not null, '
  + 'issued_at timestamp with time zone not null default now()';

// The keys as pg_get_constraintdef prints them with only the catalog on the search_path.
const KEYS = [
  ['pkey', 'PRIMARY KEY (organization_id, block_id, block_session_id)'],
  ['block_fk', 'FOREIGN KEY (organization_id, block_id) REFERENCES pilot.athlete_development_blocks(organization_id, block_id) ON DELETE CASCADE'],
  ['issue_fk', 'FOREIGN KEY (organization_id, issue_id) REFERENCES pilot.workout_issues(organization_id, issue_id) ON DELETE CASCADE'],
];

const INDEX = 'idx_athlete_track_session_issues_by_issue';
const INDEX_DEFINITION = `CREATE INDEX ${INDEX} ON ${TABLE} USING btree (organization_id, issue_id)`;

// Readiness asserts the result, not the attempt: `create table if not exists`
// keeps a same-named table of another shape, so the columns, keys and index are
// read back whole. Each name says which object failed.
const READINESS_QUERY = `
  select
    coalesce((
      select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || case when a.attnotnull then ' not null' else '' end
                        || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), ''), ', ' order by a.attnum)
        from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where a.attrelid = to_regclass('${TABLE}') and a.attnum > 0 and not a.attisdropped
    ), '') = '${COLUMNS}' as columns_ready,
    ${KEYS.map(([name, definition]) => `exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('${TABLE}') and c.conname = 'pilot_athlete_track_session_issues_${name}'
         and c.convalidated and pg_get_constraintdef(c.oid) = '${definition}'
    ) as ${name}_ready`).join(',\n    ')},
    -- and no other key, check, unique or exclusion constraint (18 also lists NOT NULLs here, 16 does not)
    (select count(*) from pg_constraint c
      where c.conrelid = to_regclass('${TABLE}') and c.contype in ('p', 'f', 'c', 'u', 'x')) = ${KEYS.length} as constraint_count_ready,
    exists (
      select 1 from pg_index i
       where i.indexrelid = to_regclass('pilot.${INDEX}') and i.indrelid = to_regclass('${TABLE}')
         and i.indisvalid and i.indisready and i.indislive
         and pg_get_indexdef(i.indexrelid) = '${INDEX_DEFINITION}'
    ) as issue_index_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The .sql header gives the locks. A wait for the blocks table gives up
    // after 10 seconds (55P03) rather than queue behind a long transaction with
    // that table's writes queued behind this one; no statement runs past 30
    // seconds, its waits included. Nothing is half-applied.
    await client.query("set local lock_timeout = '10s'");
    await client.query("set local statement_timeout = '30s'");
    await client.query(sql);
    // The catalog's printers leave out `pilot.` when pilot is on the search_path; read with only the catalog on it.
    await client.query('set local search_path to pg_catalog');
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`ATHLETE_TRACK_SESSION_ISSUES_NOT_READY: ${missing.join(', ')}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

// A busy lock (55P03, from the NOWAIT or the lock_timeout) ends one attempt with
// nothing applied; the whole transaction is tried 5 times, 2 to 5 s apart.
export const LOCK_RETRY = { attempts: 5, delayMs: () => 2_000 + Math.floor(Math.random() * 3_001) };

export async function applyMigrationWithRetry(client, sql, { attempts = LOCK_RETRY.attempts, delayMs = LOCK_RETRY.delayMs, onRetry = () => {} } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await applyMigrationTransaction(client, sql);
      return attempt;
    } catch (error) {
      if (error?.code !== '55P03') throw error;
      if (attempt >= attempts) {
        throw new Error(`ATHLETE_TRACK_SESSION_ISSUES_LOCK_BUSY: a lock was still held after ${attempts} attempts (${error.message}); nothing was applied, re-run in a quiet window`);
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
    '../../../infra/azure/pilot_slice_postgres_athlete_track_session_issues_migration.sql',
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
  console.log(`Applied athlete track session issues migration: ${migrationPath}`);
  console.log('PILOT ATHLETE TRACK SESSION ISSUES MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE TRACK SESSION ISSUES MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
