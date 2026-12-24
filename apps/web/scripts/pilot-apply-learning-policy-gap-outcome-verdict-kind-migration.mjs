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

// Readiness asserts the result, not the attempt. kind_check_ready: the named check is validated,
// recognized by KIND_CHECK_SHAPE, and its members include all four kinds (a later widening may
// admit more, and the migration leaves a wider check alone, so this does too). kind_check_admits
// (below) looks at every check on policy_kind, not only the named one. The one-bar-in-force index
// and version key this migration relies on are still there.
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

// Every CHECK on pilot.learning_policies that reads policy_kind, or the whole row (conkey holds 0;
// round 3, R5), whatever its name or shape, with its stored expression and whether policy_kind is
// the only column it reads (conkey).
const POLICY_KIND_CHECKS = `
  select c.conname, pg_get_expr(c.conbin, c.conrelid) as expression,
         c.conkey = array[a.attnum]::int2[] as policy_kind_only
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attname = 'policy_kind'
   where c.conrelid = to_regclass('pilot.learning_policies')
     and c.contype = 'c'
     and (a.attnum = any (c.conkey) or 0 = any (c.conkey))
   order by c.conname
`;

/**
 * kind_check_admits: PROOF that each of the four kinds gets past EVERY check that reads policy_kind
 * alone (round 2, ChatGPT F5: a second check such as policy_kind <> 'gap_outcome_verdict', under
 * any name, would refuse the new kind while the named check admits it). Each such check's stored
 * expression (pg_get_expr of conbin) is evaluated with each kind put in for policy_kind, as a
 * CHECK reads it (true or null passes). Any check that refuses a kind, or that cannot be
 * evaluated, fails readiness by name.
 *
 * Each check is evaluated inside its own savepoint, made READ ONLY first, and rolled back after
 * (round 3, R6). READ ONLY refuses SQL writes to this database from a function in an expression:
 * INSERT, UPDATE, DELETE, MERGE and COPY FROM on any table that is not temporary, every CREATE,
 * ALTER and DROP, and nextval; such a check fails readiness (it fails closed). It is, in the PostgreSQL
 * docs' words, a read-only notion that "does not prevent all writes to disk", and it does not stop
 * effects outside this transaction: a write through dblink to another connection, a session
 * advisory lock, or a signal to another backend would still happen. The expression is one the
 * table's owner wrote, and the same function already runs on every insert. A check that reads
 * policy_kind with other columns, or the whole row, cannot be evaluated without a whole row: it is
 * named as not evaluated (a WARN line) and does not fail readiness.
 *
 * This was chosen over a savepoint insert (round 1): it reads only the catalog, so a re-run stays a
 * no-op that writes nothing; and a real insert would need a throwaway gym, account and membership
 * in production (the keys and the ratifier guard), and could fail for reasons that are not the
 * kind checks.
 */
async function kindChecksAdmit(client) {
  const found = await client.query(POLICY_KIND_CHECKS);
  const evaluated = [];
  const notEvaluated = [];
  const refusals = [];
  for (const check of found.rows) {
    if (check.policy_kind_only !== true) {
      notEvaluated.push(check.conname);
      continue;
    }
    await client.query('SAVEPOINT gap_kind_admission');
    try {
      await client.query('SET TRANSACTION READ ONLY');
      const result = await client.query(
        `select kinds.policy_kind, (${check.expression}) is not false as admitted
           from unnest($1::text[]) as kinds(policy_kind)`,
        [KINDS],
      );
      const refused = KINDS.filter((kind) => !result.rows.some((row) => row.policy_kind === kind && row.admitted === true));
      if (refused.length > 0) refusals.push(`${check.conname} refuses ${refused.join(', ')}`);
      else evaluated.push(check.conname);
    } catch (error) {
      refusals.push(`${check.conname} could not be evaluated: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await client.query('ROLLBACK TO SAVEPOINT gap_kind_admission');
      await client.query('RELEASE SAVEPOINT gap_kind_admission');
    }
  }
  return { evaluated, notEvaluated, refusals };
}

export async function applyMigrationTransaction(client, sql, { log = console.log } = {}) {
  // READ COMMITTED explicitly (round 2, R3): the migration reads the check again once it holds its
  // lock, and only a fresh snapshot per statement lets that second read see a change committed
  // while it waited.
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    // A first apply swaps the check under an exclusive lock on pilot.learning_policies, held to
    // commit. Rather than queue every read of the bars behind a long transaction, give up after
    // 10 s and let the operator re-run in a quieter moment; and bound each statement at 30 s, the
    // migration's one block (and the table scan under that lock) included (round 1, F3). Nothing
    // is half-applied: it is one transaction. A re-run that finds the four-kind check keeps no
    // lock; reading the definition briefly takes ACCESS SHARE, so it may wait up to lock_timeout
    // behind a pending ACCESS EXCLUSIVE (round 2, R1).
    await client.query("set local lock_timeout = '10s'");
    await client.query("set local statement_timeout = '30s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const admission = await kindChecksAdmit(client);
    if (admission.evaluated.length > 0) {
      log(`kind checks evaluated, each admits ${KINDS.join(', ')}: ${admission.evaluated.join(', ')}`);
    }
    if (admission.notEvaluated.length > 0) {
      log(`WARN not evaluated, they read policy_kind with other columns or the whole row: ${admission.notEvaluated.join(', ')}`);
    }
    const { kind_check_ready: kindCheckReady, ...others } = readiness.rows[0] ?? {};
    const row = { kind_check_ready: kindCheckReady, kind_check_admits: admission.refusals.length === 0, ...others };
    const missing = readiness.rows[0] ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      const detail = admission.refusals.length > 0 ? ` (${admission.refusals.join('; ')})` : '';
      throw new Error(`LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_NOT_READY: ${missing.join(', ')}${detail}`);
    }
    await client.query('COMMIT');
    return { evaluated: admission.evaluated, notEvaluated: admission.notEvaluated };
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
