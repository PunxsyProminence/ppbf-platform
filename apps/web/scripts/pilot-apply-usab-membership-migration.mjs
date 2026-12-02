import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

function required(name) {
  const value = process.env[name];
  if (!value?.trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value.trim();
}

export function parseConnectionTarget(connectionString) {
  let parsed;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new Error('INVALID_POSTGRES_CONNECTION_STRING');
  }

  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error('INVALID_POSTGRES_PROTOCOL');
  }

  const hostname = parsed.hostname.toLowerCase();
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  if (!hostname || !database) {
    throw new Error('INCOMPLETE_POSTGRES_TARGET');
  }

  return { hostname, database };
}

function assertExpectedTarget(target, expectedHostname, expectedDatabase) {
  if (
    target.hostname !== expectedHostname.toLowerCase()
    || target.database !== expectedDatabase
  ) {
    throw new Error('POSTGRES_TARGET_MISMATCH');
  }
}

// Same reasoning as db.ts's resolveSslConfig and the other pilot-apply-*
// scripts: production/staging always require TLS.
function resolveSslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') {
    return false;
  }
  return { rejectUnauthorized: true };
}

// Asserts every new column (with its nullability and default), every new
// guard ON THIS TABLE (looked up by conrelid, not by name alone), that the
// membership type check admits masters, that NO check on the table (whatever
// its name) still names the type vocabulary without masters, and the signing
// trigger enabled, so an environment where any part of this migration is
// missing cannot pass readiness.
const READINESS_QUERY = `
  with cols as (
    select column_name, is_nullable, column_default
      from information_schema.columns
     where table_schema = 'pilot' and table_name = 'club_members'
  )
  select
    (select count(*) = 8 from cols where column_name in (
       'also_masters', 'usab_member_id', 'usab_status', 'usab_expires_on', 'passbook_status',
       'competed_as_professional', 'usab_recorded_by_account_id', 'usab_recorded_at')) as columns_ready,
    exists (select 1 from cols where column_name = 'also_masters' and is_nullable = 'YES'
              and column_default is null) as also_masters_ready,
    exists (select 1 from cols where column_name = 'passbook_status' and is_nullable = 'NO'
              and column_default like '''unknown''%') as passbook_default_ready,
    exists (select 1 from cols where column_name = 'competed_as_professional' and is_nullable = 'NO'
              and column_default like '''unknown''%') as professional_default_ready,
    (
      select count(*) = 8 from pg_constraint
      where conrelid = to_regclass('pilot.club_members')
        and conname in (
          'pilot_club_members_membership_type_check',
          'pilot_club_members_also_masters_check',
          'pilot_club_members_usab_member_id_check',
          'pilot_club_members_usab_status_check',
          'pilot_club_members_usab_expires_check',
          'pilot_club_members_passbook_check',
          'pilot_club_members_professional_check',
          'pilot_club_members_usab_recorded_check'
        )
    ) as guards_ready,
    exists (
      select 1 from pg_constraint
      where conrelid = to_regclass('pilot.club_members')
        and conname = 'pilot_club_members_membership_type_check'
        and pg_get_constraintdef(oid) like '%''masters''%'
    ) as masters_ready,
    not exists (
      select 1 from pg_constraint
      where conrelid = to_regclass('pilot.club_members')
        and contype = 'c'
        and pg_get_constraintdef(oid) like '%''non_athlete''%'
        and pg_get_constraintdef(oid) not like '%''masters''%'
    ) as no_type_check_without_masters,
    exists (
      select 1 from pg_trigger
      where tgrelid = to_regclass('pilot.club_members')
        and tgname = 'trg_club_members_usab_signed'
        and not tgisinternal and tgenabled in ('O', 'A')
    ) as signed_trigger_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    throw new Error('USAB_MEMBERSHIP_NOT_READY');
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // Adding the columns and checks takes a brief exclusive lock on
    // pilot.club_members, which the roster import writes. Rather than queue
    // behind a long transaction holding a lock there, give up and let the
    // operator re-run in a quieter moment. Nothing is half-applied.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    assertReadiness(readiness.rows[0]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export async function run() {
  const connectionString = required('AZURE_POSTGRES_CONNECTION_STRING');
  const expectedHostname = required('PPBF_EXPECTED_POSTGRES_HOSTNAME');
  const expectedDatabase = required('PPBF_EXPECTED_POSTGRES_DATABASE');

  const target = parseConnectionTarget(connectionString);
  assertExpectedTarget(target, expectedHostname, expectedDatabase);

  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const migrationPath = path.resolve(
    __dirname,
    '../../../infra/azure/pilot_slice_postgres_usab_membership_migration.sql',
  );

  const sql = await fs.readFile(migrationPath, 'utf8');

  const client = new Client({
    connectionString,
    ssl: resolveSslConfig(),
  });

  await client.connect();
  try {
    await applyMigrationTransaction(client, sql);
  } finally {
    await client.end();
  }

  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied USA Boxing membership migration: ${migrationPath}`);
  console.log('PILOT USAB MEMBERSHIP MIGRATION PASS');
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT USAB MEMBERSHIP MIGRATION FAIL');
    console.error(String(error));
    process.exit(1);
  }
}
