import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the athlete-track-progress-issue-fk migration (lane ATHDEL-FK-1: the
// plan mark's key onto an issued workout gets a delete action) inside one
// transaction. The operator names the host and database they believe they are
// pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses
// before connecting. Shaped as pilot-apply-progression-gap-start-day-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const MARKS = 'pilot.athlete_track_session_progress';
const ISSUES = 'pilot.workout_issues';
const ISSUE_KEY = 'pilot_athlete_track_session_progress_issue_fk';

// Readiness asserts the result, not the attempt. The whole printed key is
// compared, so another action (the whole-key SET NULL included), target or
// column list, NOT VALID or DEFERRABLE is not ready. The count refuses a second
// key onto the issued workouts under another name, which could still refuse the
// delete.
const READINESS_QUERY = `
  select
    exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('${MARKS}') and c.conname = '${ISSUE_KEY}' and c.contype = 'f' and c.convalidated
         and pg_get_constraintdef(c.oid) =
           'FOREIGN KEY (organization_id, issue_id) REFERENCES ${ISSUES}(organization_id, issue_id) ON DELETE SET NULL (issue_id)'
    ) as issue_key_ready,
    (select count(*) from pg_constraint c
      where c.conrelid = to_regclass('${MARKS}') and c.confrelid = to_regclass('${ISSUES}') and c.contype = 'f') = 1
      as only_issue_key_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The .sql header gives the locks: both NOWAIT, so no table lock is waited
    // for. lock_timeout bounds any other lock wait, statement_timeout the scan
    // that adding the key makes. Both end with this transaction, and nothing is
    // half-applied.
    await client.query("set local lock_timeout = '10s'");
    await client.query("set local statement_timeout = '30s'");
    await client.query(sql);
    // pg_get_constraintdef leaves out `pilot.` when pilot is on the search_path; read with only the catalog on it.
    await client.query('set local search_path to pg_catalog');
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`ATHLETE_TRACK_PROGRESS_ISSUE_FK_NOT_READY: ${missing.join(', ')}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

// A busy table (55P03) ends one attempt with nothing applied; the whole
// transaction is tried 5 times, 2 to 5 s apart.
export const LOCK_RETRY = { attempts: 5, delayMs: () => 2_000 + Math.floor(Math.random() * 3_001) };

export async function applyMigrationWithRetry(client, sql, { attempts = LOCK_RETRY.attempts, delayMs = LOCK_RETRY.delayMs, onRetry = () => {} } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await applyMigrationTransaction(client, sql);
      return attempt;
    } catch (error) {
      if (error?.code !== '55P03') throw error;
      if (attempt >= attempts) {
        throw new Error(`ATHLETE_TRACK_PROGRESS_ISSUE_FK_LOCK_BUSY: a lock was still held after ${attempts} attempts (${error.message}); nothing was applied, re-run in a quiet window`);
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
    '../../../infra/azure/pilot_slice_postgres_athlete_track_progress_issue_fk_migration.sql',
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
  console.log(`Applied athlete track progress issue key migration: ${migrationPath}`);
  console.log('PILOT ATHLETE TRACK PROGRESS ISSUE FK MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE TRACK PROGRESS ISSUE FK MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
