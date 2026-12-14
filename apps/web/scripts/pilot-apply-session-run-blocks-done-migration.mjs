import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the session-run-blocks-done migration (RUNS-1, REVIEW-3P 26C-F2) inside one
// transaction. The operator names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const DONE = `to_regclass('pilot.session_run_blocks_done')`;

/** The names of the columns in `keys` (conkey or confkey) of table `rel`, IN KEY ORDER. */
function keyColumns(keys, rel) {
  return `(
    select array_agg(a.attname::text order by k.ord)
      from unnest(${keys}) with ordinality as k(attnum, ord)
      join pg_attribute a on a.attrelid = ${rel} and a.attnum = k.attnum
  )`;
}

function textArray(values) {
  return `array[${values.map((value) => `'${value}'`).join(', ')}]::text[]`;
}

// A VALIDATED foreign key on `table`, read from the catalog: its own columns and the columns it
// points at, each in key order, its target table, and what a delete of the target does ('c'
// cascade). Matched by shape, not by name.
function foreignKey(table, columns, target, targetColumns, onDelete) {
  return `exists (
    select 1 from pg_constraint c
     where c.conrelid = ${table} and c.contype = 'f' and c.convalidated
       and c.confrelid = to_regclass('${target}') and c.confdeltype = '${onDelete}'
       and ${keyColumns('c.conkey', 'c.conrelid')} = ${textArray(columns)}
       and ${keyColumns('c.confkey', 'c.confrelid')} = ${textArray(targetColumns)}
  )`;
}

const DONE_COLUMNS = [
  'organization_id text not null',
  'run_id text not null',
  'block_id text not null',
];

// Readiness asserts the result, not the attempt: every rule the migration creates is read back
// from the catalog, and a database that is missing one, or holds a looser one, is refused. Every
// foreign key cascades, so a row here never blocks the removal of its run, block or organization.
const READINESS_QUERY = `
  select
    ${DONE} is not null as table_ready,
    (
      select array_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || case when a.attnotnull then ' not null' else '' end order by a.attnum)
        from pg_attribute a
       where a.attrelid = ${DONE} and a.attnum > 0 and not a.attisdropped
    ) = ${textArray(DONE_COLUMNS)} as columns_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = ${DONE} and c.conname = 'pilot_session_run_blocks_done_pkey' and c.contype = 'p'
         and ${keyColumns('c.conkey', 'c.conrelid')} = ${textArray(['organization_id', 'run_id', 'block_id'])}
    ) as primary_key_ready,
    ${foreignKey(DONE, ['organization_id'], 'pilot.organizations', ['organization_id'], 'c')} as organization_fk_ready,
    ${foreignKey(DONE, ['organization_id', 'run_id'], 'pilot.session_script_runs', ['organization_id', 'run_id'], 'c')} as run_fk_ready,
    ${foreignKey(DONE, ['organization_id', 'block_id'], 'pilot.session_script_blocks', ['organization_id', 'block_id'], 'c')} as block_fk_ready,
    exists (
      select 1 from pg_index i
       where i.indexrelid = to_regclass('pilot.idx_session_run_blocks_done_block') and i.indrelid = ${DONE}
         and i.indisvalid and not i.indisunique and i.indexprs is null and i.indpred is null
         and (
           select array_agg(a.attname::text order by k.ord)
             from unnest(i.indkey::int2[]) with ordinality as k(attnum, ord)
             join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
         ) = ${textArray(['organization_id', 'block_id'])}
    ) as block_index_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The migration takes brief locks on the tables its foreign keys point at (organizations,
    // runs, blocks). Rather than queue every write to those behind a long transaction, give up
    // and let the operator re-run in a quieter moment. Nothing is half-applied.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // The readiness read compares catalog text, which Postgres prints relative to the
    // search_path; pinned so a database whose search_path holds pilot reads the same. set local
    // ends with the transaction.
    await client.query('set local search_path to pg_catalog');
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`SESSION_RUN_BLOCKS_DONE_NOT_READY: ${missing.join(', ')}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export async function run() {
  const connectionString = process.env.AZURE_POSTGRES_CONNECTION_STRING?.trim();
  if (!connectionString) throw new Error('MISSING_AZURE_POSTGRES_CONNECTION_STRING');
  const target = assertDeclaredWriteTargetFromEnv(connectionString);

  const migrationPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../infra/azure/pilot_slice_postgres_session_run_blocks_done_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  await client.connect();
  try {
    await applyMigrationTransaction(client, sql);
  } finally {
    await client.end();
  }

  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied session run blocks done migration: ${migrationPath}`);
  console.log('PILOT SESSION RUN BLOCKS DONE MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT SESSION RUN BLOCKS DONE MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
