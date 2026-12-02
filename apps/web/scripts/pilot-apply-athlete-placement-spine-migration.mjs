import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the athlete-placement-spine migration (lane BB-1, PR BB-1c; Backbone P3: every stored
// placement on a spine stage (D2), and a foreign key to the gym's stage catalog) inside one
// transaction. The operator names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before connecting. Shaped as
// pilot-apply-athlete-placement-lane-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const STAGES = `to_regclass('pilot.athlete_pathway_stages')`;
const CATALOG = `to_regclass('pilot.pathway_stages')`;
const FKEY = 'pilot_athlete_pathway_stages_stage_fkey';
// Printed with search_path pinned to pg_catalog (below), so `pilot.` is always there.
const FKEY_DEFINITION =
  'FOREIGN KEY (organization_id, stage_key) REFERENCES pilot.pathway_stages(organization_id, stage_key)';

/** The names of the columns in `keys` (conkey or confkey) of table `rel`, IN KEY ORDER. */
function keyColumns(keys, rel) {
  return `(
    select array_agg(a.attname::text order by k.ord)
      from unnest(${keys}) with ordinality as k(attnum, ord)
      join pg_attribute a on a.attrelid = ${rel} and a.attnum = k.attnum
  )`;
}

/** A placement row whose (organization, stage) is not in the catalog. */
const ORPHANS = `
  select 1 from pilot.athlete_pathway_stages p
   where not exists (
     select 1 from pilot.pathway_stages s
      where s.organization_id = p.organization_id and s.stage_key = p.stage_key
   )`;

// Readiness asserts the result, not the attempt: every rule the migration leaves is read back from
// the catalog. Refused: an old adult key still stored; a missing key, one with other columns or
// another column order, another target, an action other than NO ACTION, MATCH FULL or deferrable;
// a key left NOT VALID while every row already names a catalog stage; migration A's shape check
// gone or loosened. The key's columns are read from pg_constraint itself (the form
// pilot-apply-session-run-athletes-migration.mjs uses), and its printed text is compared too, with
// search_path pinned to pg_catalog: printed under a search_path holding pilot, the text drops the
// `pilot.` prefix and a correct database would be refused; and the text is what refuses a key
// PostgreSQL 18 marks NOT ENFORCED (pg_constraint.conenforced does not exist on 16 or 17).
const READINESS_QUERY = `
  select
    ${STAGES} is not null and ${CATALOG} is not null as tables_ready,
    not exists (
      select 1 from pilot.athlete_pathway_stages
       where stage_key in ('foundation', 'intermediate', 'advanced', 'elite')
    ) as old_keys_mapped,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = ${STAGES} and c.conname = '${FKEY}' and c.contype = 'f'
         and c.confrelid = ${CATALOG}
         and c.confupdtype = 'a' and c.confdeltype = 'a' and c.confmatchtype = 's' and not c.condeferrable
         and ${keyColumns('c.conkey', 'c.conrelid')} = array['organization_id', 'stage_key']::text[]
         and ${keyColumns('c.confkey', 'c.confrelid')} = array['organization_id', 'stage_key']::text[]
         and pg_get_constraintdef(c.oid) in ('${FKEY_DEFINITION}', '${FKEY_DEFINITION} NOT VALID')
    ) as stage_fkey_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = ${STAGES} and c.conname = '${FKEY}' and c.convalidated
    ) or exists (${ORPHANS}) as stage_fkey_validated_when_possible,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = ${STAGES} and c.conname = 'pilot_athlete_pathway_stages_stage_key_shape_check'
         and c.contype = 'c' and c.convalidated
         and pg_get_constraintdef(c.oid) = 'CHECK (((stage_key = ANY (ARRAY[''foundation''::text, ''intermediate''::text, ''advanced''::text, ''elite''::text])) OR (stage_key ~ ''^[A-Z]+[0-9]+$''::text)))'
    ) as stage_key_shape_check_kept
`;

const STATE_QUERY = `
  select
    coalesce((select c.convalidated from pg_constraint c where c.conrelid = ${STAGES} and c.conname = '${FKEY}'), false)
      as validated,
    (select count(*)::int from (${ORPHANS}) o) as rows_without_catalog_stage
`;

/** Runs the migration and its readiness check in one transaction; returns the key's state. */
export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply rewrites old keys and adds the key (a SHARE ROW EXCLUSIVE lock on both
    // tables). Rather than queue behind a long transaction already holding a lock on either, give
    // up and let the operator re-run in a quieter moment. Nothing is half-applied: it is one
    // transaction. A re-run of a finished migration only reads (ACCESS SHARE); a re-run that
    // validates a NOT VALID key takes SHARE UPDATE EXCLUSIVE on the placements and ROW SHARE on
    // the catalog, neither of which blocks a coach's save.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    await client.query('set local search_path to pg_catalog');
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`ATHLETE_PLACEMENT_SPINE_NOT_READY: ${missing.join(', ')}`);
    }
    const state = (await client.query(STATE_QUERY)).rows[0];
    await client.query('COMMIT');
    return { validated: state.validated === true, rowsWithoutCatalogStage: Number(state.rows_without_catalog_stage) };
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
    '../../../infra/azure/pilot_slice_postgres_athlete_placement_spine_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  await client.connect();
  let state;
  try {
    state = await applyMigrationTransaction(client, sql);
  } finally {
    await client.end();
  }

  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied athlete placement spine migration: ${migrationPath}`);
  // Counts only, never rows: a row names a child's placement.
  console.log(`stage_fkey_validated: ${state.validated}`);
  console.log(`rows_without_catalog_stage: ${state.rowsWithoutCatalogStage}`);
  if (!state.validated) {
    console.log('The key is NOT VALID until every placement names a stage of its gym\'s catalog; re-run after the catalog is loaded.');
  }
  console.log('PILOT ATHLETE PLACEMENT SPINE MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE PLACEMENT SPINE MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
