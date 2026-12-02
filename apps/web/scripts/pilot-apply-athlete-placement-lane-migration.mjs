import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the athlete-placement-lane migration (lane BB-1, PR BB-1a; Backbone P3: a placement's
// lane, and room for the spine's stage keys) inside one transaction. The operator names the host
// and database they believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a
// mismatch refuses before connecting. Shaped as pilot-apply-scheduler-class-plan-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const STAGES = `to_regclass('pilot.athlete_pathway_stages')`;

// The database's default collation, the one a `text` column gets when none is named (the form
// pilot-apply-scheduler-class-plan-migration.mjs reads it in).
const DEFAULT_COLLATION = "(select oid from pg_collation where collname = 'default' and collnamespace = 'pg_catalog'::regnamespace)";

/** A VALIDATED check constraint on the placement table with exactly this printed definition. */
function check(name, definition) {
  return `exists (
    select 1 from pg_constraint c
     where c.conrelid = ${STAGES} and c.conname = '${name}' and c.contype = 'c' and c.convalidated
       and pg_get_constraintdef(c.oid) = '${definition.replace(/'/g, "''")}'
  )`;
}

// Readiness asserts the result, not the attempt: every rule the migration leaves is read back from
// the catalog, and a database missing one, holding a looser one, or still holding the four-key
// check is refused.
const READINESS_QUERY = `
  select
    ${STAGES} is not null as placement_table_ready,
    not exists (
      select 1 from pg_constraint
       where conrelid = ${STAGES} and conname = 'pilot_athlete_pathway_stages_stage_check'
    ) as four_key_check_gone,
    ${check(
      'pilot_athlete_pathway_stages_stage_key_shape_check',
      "CHECK (((stage_key = ANY (ARRAY['foundation'::text, 'intermediate'::text, 'advanced'::text, 'elite'::text])) OR (stage_key ~ '^[A-Z]+[0-9]+$'::text)))",
    )} as stage_key_shape_check_ready,
    exists (
      select 1 from pg_attribute a
        join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where a.attrelid = ${STAGES} and a.attname = 'lane' and not a.attisdropped
         and format_type(a.atttypid, a.atttypmod) = 'text' and a.attnotnull
         and a.attcollation = ${DEFAULT_COLLATION}
         and pg_get_expr(d.adbin, d.adrelid) = '''standard''::text'
    ) as lane_column_ready,
    ${check(
      'pilot_athlete_pathway_stages_lane_check',
      "CHECK ((lane = ANY (ARRAY['standard'::text, 'non_contact'::text])))",
    )} as lane_check_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply takes an exclusive lock on the placement table (the dropped check, the new
    // column and its check). Rather than queue behind a long transaction already holding a lock
    // on it, give up and let the operator re-run in a quieter moment. Nothing is half-applied: it
    // is one transaction. A re-run of an applied migration reads the catalog and takes none of
    // these locks.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`ATHLETE_PLACEMENT_LANE_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_athlete_placement_lane_migration.sql',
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
  console.log(`Applied athlete placement lane migration: ${migrationPath}`);
  console.log('PILOT ATHLETE PLACEMENT LANE MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE PLACEMENT LANE MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
