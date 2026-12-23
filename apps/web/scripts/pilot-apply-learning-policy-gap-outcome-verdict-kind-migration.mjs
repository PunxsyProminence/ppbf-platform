import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the learning-policy gap-outcome-verdict kind migration (OD-2026-12-23-001, D2 of
// OD-2026-12-20-004: pilot.learning_policies admits 'gap_outcome_verdict') inside one transaction.
// The operator names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

export const KINDS = ['athlete_lesson', 'gap_outcome_verdict', 'observer_calibration', 'pattern_formation'];

/**
 * The one recognizer of a kind check (PR #2988 round 1): the whole definition Postgres prints for
 * `policy_kind IN (...)`, optionally NOT VALID, with nothing around it (no AND, OR, NOT or function
 * call). The migration's `shape` is this same pattern; the pg test holds the two equal. A
 * PostgreSQL regular expression, used only inside SQL.
 */
export const KIND_CHECK_SHAPE = String.raw`^CHECK \(\(policy_kind = ANY \(ARRAY\['[a-z0-9_]+'(::text)?(, '[a-z0-9_]+'(::text)?)*\]\)\)\)( NOT VALID)?$`;
const SHAPE = `'${KIND_CHECK_SHAPE.replace(/'/g, "''")}'`;

const NAMED_KIND_CHECK = `
  from pg_constraint c
 where c.conrelid = to_regclass('pilot.learning_policies')
   and c.conname = 'pilot_learning_policies_kind_check' and c.contype = 'c'`;

// Readiness asserts the result, not the attempt, and looks only at the NAMED kind check (round 1,
// I1): another check that mentions policy_kind (a later per-kind rule, say) does not stop a later
// `all` run. kind_check_ready: the named check is validated, recognized by KIND_CHECK_SHAPE, and
// its members include all four kinds (a later widening may admit more, and the migration leaves a
// wider check alone, so this does too). The one-bar-in-force index and version key this migration
// relies on are still there. kind_check_admits is added below.
const READINESS_QUERY = `
  select
    exists (
      select 1 ${NAMED_KIND_CHECK}
         and c.convalidated
         and pg_get_constraintdef(c.oid) ~ ${SHAPE}
         and (
           select array_agg(distinct m[1] order by m[1])
             from regexp_matches(pg_get_constraintdef(c.oid), '''([a-z0-9_]+)''', 'g') as m
         ) @> array[${KINDS.map((kind) => `'${kind}'`).join(', ')}]::text[]
    ) as kind_check_ready,
    exists (
      select 1 from pg_index i
       where i.indexrelid = to_regclass('pilot.idx_learning_policies_one_active')
         and i.indrelid = to_regclass('pilot.learning_policies') and i.indisunique and i.indpred is not null
    ) as one_active_policy_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('pilot.learning_policies')
         and c.conname = 'pilot_learning_policies_version_key' and c.contype = 'u' and c.convalidated
    ) as policy_version_key_ready
`;

/**
 * kind_check_admits: PROOF that the named check admits each of the four kinds, by evaluating its
 * own stored expression (pg_get_expr of conbin) for each kind, as a CHECK reads it (true or null
 * passes). This was chosen over a savepoint insert: it reads only the catalog, so a re-run stays
 * a no-op that writes nothing; and a real insert would need a throwaway gym, account and
 * membership in production (the keys and the ratifier guard), and could fail for reasons that are
 * not the kind check. The expression is evaluated only if it is recognized by KIND_CHECK_SHAPE:
 * the pattern admits nothing but lower-case kind literals, so no other text reaches the query.
 */
async function kindCheckAdmits(client) {
  const found = await client.query(
    `select pg_get_expr(c.conbin, c.conrelid) as expression,
            ('CHECK (' || pg_get_expr(c.conbin, c.conrelid) || ')') ~ ${SHAPE} as recognized
     ${NAMED_KIND_CHECK}`,
  );
  const named = found.rows[0];
  if (!named || named.recognized !== true) return false;
  const evaluated = await client.query(
    `select kinds.policy_kind, (${named.expression}) is not false as admitted
       from unnest($1::text[]) as kinds(policy_kind)`,
    [KINDS],
  );
  return evaluated.rows.length === KINDS.length && evaluated.rows.every((row) => row.admitted === true);
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // A first apply swaps the check under an exclusive lock on pilot.learning_policies, held to
    // commit. Rather than queue every read of the bars behind a long transaction, give up after
    // 10 s and let the operator re-run in a quieter moment; and bound each statement at 30 s, the
    // migration's one block (and the table scan under that lock) included (round 1, F3). Nothing
    // is half-applied: it is one transaction. A re-run that finds the four-kind check takes no lock
    // on the table.
    await client.query("set local lock_timeout = '10s'");
    await client.query("set local statement_timeout = '30s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const { kind_check_ready: kindCheckReady, ...others } = readiness.rows[0] ?? {};
    const row = { kind_check_ready: kindCheckReady, kind_check_admits: await kindCheckAdmits(client), ...others };
    const missing = readiness.rows[0] ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_learning_policy_gap_outcome_verdict_kind_migration.sql',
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
  console.log(`Applied learning-policy gap-outcome-verdict kind migration: ${migrationPath}`);
  console.log('PILOT LEARNING POLICY GAP OUTCOME VERDICT KIND MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT LEARNING POLICY GAP OUTCOME VERDICT KIND MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
