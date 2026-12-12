import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the email-alert-send-started migration (lane HALFSAVE-1, PR c,
// 19F-F1: claim before send, so an email alert never goes twice and a claim
// that may have reached Graph ends as `unsure`) inside one transaction. The
// operator names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-athlete-plan-start-day-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

// Readiness asserts the result, not the attempt, and names only what THIS
// migration makes: the column (timestamptz, nullable, no default), the two
// widened CHECKs and the new one, each by full definition, and neither
// superseded name left behind. Every name is schema-qualified or a pg_catalog
// name, so the read holds under the pg_catalog search_path it runs with.
export const EXPECTED_SEND_STARTED_CHECKS = {
  pilot_email_alert_send_status_v2_check:
    "CHECK ((status = ANY (ARRAY['queued'::text, 'sending'::text, 'sent'::text, 'skipped'::text, 'failed'::text, 'unsure'::text])))",
  pilot_email_alert_send_finished_v2_check:
    "CHECK (((status = ANY (ARRAY['sent'::text, 'skipped'::text, 'failed'::text, 'unsure'::text])) = (finished_at IS NOT NULL)))",
  pilot_email_alert_send_queued_unstarted_check:
    "CHECK (((status <> 'queued'::text) OR (send_started_at IS NULL)))",
};

const checkReady = (name, definition) => `exists (
      select 1 from pg_catalog.pg_constraint c
       where c.conrelid = pg_catalog.to_regclass('pilot.email_alert_sends') and c.contype = 'c'
         and c.conname = '${name}' and c.convalidated
         and pg_catalog.pg_get_constraintdef(c.oid) = '${definition.replaceAll("'", "''")}'
    )`;

const READINESS_QUERY = `
  select
    exists (
      select 1 from pg_catalog.pg_attribute a
       where a.attrelid = pg_catalog.to_regclass('pilot.email_alert_sends')
         and a.attname = 'send_started_at' and not a.attisdropped
         and a.atttypid = 'pg_catalog.timestamptz'::pg_catalog.regtype and not a.attnotnull and not a.atthasdef
    ) as send_started_at_ready,
    ${Object.entries(EXPECTED_SEND_STARTED_CHECKS).map(([name, definition]) => `${checkReady(name, definition)} as ${name}_ready`).join(',\n    ')},
    not exists (
      select 1 from pg_catalog.pg_constraint c
       where c.conrelid = pg_catalog.to_regclass('pilot.email_alert_sends')
         and c.conname in ('pilot_email_alert_send_status_check', 'pilot_email_alert_send_finished_check')
    ) as superseded_checks_gone
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply adds the column and swaps two CHECKs under an ACCESS
    // EXCLUSIVE lock on pilot.email_alert_sends (no default, so no rewrite; the
    // new CHECKs scan the table once). Rather than
    // queue behind a long transaction already holding a lock on it, with the
    // table's traffic queued behind this one, give up after 10 seconds and let
    // the operator re-run in a quieter moment (LOCKTO-FIX, #2377). Nothing is
    // half-applied: it is one transaction. On a re-run the SQL reads the
    // catalog and locks nothing (its header says how).
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // Readiness is read with search_path pinned to pg_catalog, as every runner
    // since the OVERWATCH merge check on #2486 does, so nothing on the session's
    // search_path can stand in for a catalog name. set local ends with the
    // transaction.
    await client.query('set local search_path to pg_catalog');
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`EMAIL_ALERT_SEND_STARTED_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_email_alert_send_started_migration.sql',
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
  console.log(`Applied email alert send started migration: ${migrationPath}`);
  console.log('PILOT EMAIL ALERT SEND STARTED MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT EMAIL ALERT SEND STARTED MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
