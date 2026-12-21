import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the SHADOW Library study-population migration (build item 9, part 1: study_population,
// study_population_note and the curator-confirmed population_applicability fields on
// pilot.shadow_library_sources, OD-2026-12-20-004 D24) inside one transaction. The operator names
// the host and database they believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME /
// _DATABASE); a mismatch refuses before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

// Readiness asserts the result, not the attempt. Each name says which object failed. Columns and
// checks are asserted separately because the migration adds them in separate statements: an
// environment that gained a column without its check would accept any word.
const COLUMN_READY = (name, type, notNull, defaultText) => `
    exists (
      select 1 from pg_attribute a
        left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where a.attrelid = to_regclass('pilot.shadow_library_sources')
         and a.attname = '${name}' and a.attnum > 0 and not a.attisdropped
         and format_type(a.atttypid, a.atttypmod) = '${type}'
         and a.attnotnull = ${notNull}
         and ${defaultText === null ? 'd.adbin is null' : `pg_get_expr(d.adbin, d.adrelid) = '${defaultText}'`}
    )`;

// A check by name ON its own table, validated, whose quoted words are exactly the words this
// migration allows (and, for the applicability check, that still carries the who-and-when pairing).
// A same-named check that admits more (or fewer), or drops the pairing, fails.
const CHECK_READY = (name, words, extra = 'true') => `
    exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('pilot.shadow_library_sources')
         and c.contype = 'c' and c.convalidated and c.conname = '${name}'
         and coalesce((
           select array_agg(distinct m[1] order by m[1])
             from regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') as m
         ), '{}'::text[]) = array[${words.map((w) => `'${w}'`).join(', ')}]::text[]
         and ${extra}
    )`;

const READINESS_QUERY = `
  select
    ${COLUMN_READY('study_population', 'text', true, "''unknown''::text")} as study_population_column_ready,
    ${COLUMN_READY('study_population_note', 'text', false, null)} as study_population_note_column_ready,
    ${COLUMN_READY('population_applicability', 'text', true, "''pending''::text")} as population_applicability_column_ready,
    ${COLUMN_READY('population_applicability_confirmed_by_account_id', 'text', false, null)} as confirmed_by_column_ready,
    ${COLUMN_READY('population_applicability_confirmed_at', 'timestamp with time zone', false, null)} as confirmed_at_column_ready,
    ${CHECK_READY('pilot_shadow_library_sources_study_population_check', ['adolescents', 'adults', 'children', 'children_and_adolescents', 'mixed_ages', 'unknown'])} as study_population_check_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('pilot.shadow_library_sources')
         and c.contype = 'c' and c.convalidated
         and c.conname = 'pilot_shadow_library_sources_study_population_note_check'
         and pg_get_constraintdef(c.oid) like '%500%'
    ) as study_population_note_check_ready,
    ${CHECK_READY('pilot_shadow_library_sources_population_applicability_check', ['applies', 'applies_with_limits', 'does_not_apply', 'pending'], "pg_get_constraintdef(c.oid) like '%IS NULL%' and pg_get_constraintdef(c.oid) like '%IS NOT NULL%'")} as population_applicability_check_ready,
    (
      -- This file must not disturb the columns the library already reads.
      select count(*) = 5 from pg_attribute
       where attrelid = to_regclass('pilot.shadow_library_sources')
         and attname in ('source_id', 'title', 'authority_tier', 'status', 'metadata') and attnum > 0 and not attisdropped
    ) as pre_existing_intact
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The ALTER on pilot.shadow_library_sources takes a brief exclusive lock. Rather than queue
    // behind a long transaction (and hold up every library read behind this one), give up and let
    // the operator re-run in a quieter moment. Nothing is half-applied: it is one transaction.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`LIBRARY_STUDY_POPULATION_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_library_study_population_migration.sql',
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
  console.log(`Applied SHADOW Library study-population migration: ${migrationPath}`);
  console.log('PILOT LIBRARY STUDY POPULATION MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT LIBRARY STUDY POPULATION MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
