import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the gym-invitations migration (docs/current/GYM2_PLAN.md 1c: who has
// been asked to join a gym and has not answered) inside one transaction. The
// operator names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-athlete-track-session-issues-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = 'pilot.gym_invitations';

// Every column, in order, with type, nullability and default, as PostgreSQL prints them.
const COLUMNS = 'organization_id text not null, account_id text not null, invited_email text not null, role text not null, '
  + 'invited_by_account_id text, invited_at timestamp with time zone not null default now()';

// The constraints as pg_get_constraintdef prints them with only the catalog on the search_path.
const KEYS = [
  ['pkey', 'PRIMARY KEY (organization_id, account_id)'],
  ['email_check', "CHECK (((invited_email <> ''::text) AND (invited_email = lower(invited_email))))"],
  ['role_check', "CHECK ((role = ANY (ARRAY['organization_admin'::text, 'board'::text, 'coach'::text, 'staff'::text, 'volunteer'::text, 'parent'::text])))"],
  ['organization_fk', 'FOREIGN KEY (organization_id) REFERENCES pilot.organizations(organization_id) ON DELETE CASCADE'],
  ['account_fk', 'FOREIGN KEY (account_id) REFERENCES pilot.accounts(account_id) ON DELETE CASCADE'],
  ['invited_by_fk', 'FOREIGN KEY (invited_by_account_id) REFERENCES pilot.accounts(account_id) ON DELETE SET NULL'],
];

const quote = (text) => `'${text.replace(/'/g, "''")}'`;

const INDEX = 'idx_gym_invitations_by_account';
const INDEX_DEFINITION = `CREATE INDEX ${INDEX} ON ${TABLE} USING btree (account_id)`;

const MEMBERSHIPS = 'pilot.organization_memberships';
const TRIGGER_DEFINITION = `CREATE TRIGGER trg_gym_invitation_settled AFTER INSERT OR UPDATE ON ${MEMBERSHIPS} FOR EACH ROW EXECUTE FUNCTION pilot.gym_invitation_settled()`;
// The function's whole body, spaces apart: it deletes that one question and does nothing else.
const FUNCTION_BODY = 'begin delete from pilot.gym_invitations where organization_id = new.organization_id and account_id = new.account_id; return null; end;';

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
       where c.conrelid = to_regclass('${TABLE}') and c.conname = 'pilot_gym_invitations_${name}'
         and c.convalidated and pg_get_constraintdef(c.oid) = ${quote(definition)}
    ) as ${name}_ready`).join(',\n    ')},
    -- and no other key, check, unique or exclusion constraint (18 also lists NOT NULLs here, 16 does not)
    (select count(*) from pg_constraint c
      where c.conrelid = to_regclass('${TABLE}') and c.contype in ('p', 'f', 'c', 'u', 'x')) = ${KEYS.length} as constraint_count_ready,
    exists (
      select 1 from pg_index i
       where i.indexrelid = to_regclass('pilot.${INDEX}') and i.indrelid = to_regclass('${TABLE}')
         and i.indisvalid and i.indisready and i.indislive
         and pg_get_indexdef(i.indexrelid) = '${INDEX_DEFINITION}'
    ) as account_index_ready,
    exists (
      select 1 from pg_trigger t
       where t.tgrelid = to_regclass('${MEMBERSHIPS}') and t.tgname = 'trg_gym_invitation_settled'
         and not t.tgisinternal and t.tgenabled = 'O' and pg_get_triggerdef(t.oid) = '${TRIGGER_DEFINITION}'
    ) as trigger_ready,
    exists (
      select 1 from pg_proc p
       where p.oid = to_regprocedure('pilot.gym_invitation_settled()')
         and btrim(regexp_replace(p.prosrc, '\\s+', ' ', 'g')) = '${FUNCTION_BODY}'
    ) as function_ready
`;

/** A refusal this runner words itself: its message is safe to print. */
class MigrationRefusal extends Error {}

// The refusals of the connection-target guard (lib/postgres-write-target.mjs): bare tokens.
const TARGET_REFUSALS = new Set([
  'INVALID_POSTGRES_CONNECTION_STRING',
  'INVALID_POSTGRES_PROTOCOL',
  'INCOMPLETE_POSTGRES_TARGET',
  'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME',
  'MISSING_PPBF_EXPECTED_POSTGRES_DATABASE',
  'POSTGRES_TARGET_MISMATCH',
]);

// The migration file's own refusal, word for word; any other text raised in the database is not printed.
const PREREQUISITE_REFUSALS = new Set([
  'GYM_INVITATIONS_NOT_READY: pilot.organizations, pilot.accounts or pilot.organization_memberships does not exist -- apply the base schema first',
]);

/** Five capitals and digits with at least one digit, so a system code such as EPIPE is not taken for one. */
function sqlState(error) {
  const code = error?.code;
  return typeof code === 'string' && /^(?=.*[0-9])[0-9A-Z]{5}$/.test(code) ? `SQLSTATE ${code}` : 'no SQLSTATE';
}

/**
 * What the log says about a failure. The log is read in a public repository's
 * Actions, and a driver's message can carry a connection detail, so any error
 * not worded here is a fixed message and its SQLSTATE, never its own text.
 */
export function describeFailure(error) {
  if (error instanceof MigrationRefusal || (error instanceof Error && (TARGET_REFUSALS.has(error.message) || PREREQUISITE_REFUSALS.has(error.message)))) return error.message;
  return `GYM_INVITATIONS_APPLY_FAILED (${sqlState(error)})`;
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The .sql header gives the locks. A wait for the organizations gives up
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
      throw new MigrationRefusal(`GYM_INVITATIONS_NOT_READY: ${missing.join(', ')}`);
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
        throw new MigrationRefusal(`GYM_INVITATIONS_LOCK_BUSY: a lock was still held after ${attempts} attempts (${sqlState(error)}); nothing was applied, re-run in a quiet window`);
      }
      await onRetry(attempt, error);
      await new Promise((resolve) => setTimeout(resolve, delayMs()));
    }
  }
}

export async function run() {
  const connectionString = process.env.AZURE_POSTGRES_CONNECTION_STRING?.trim();
  if (!connectionString) throw new MigrationRefusal('MISSING_AZURE_POSTGRES_CONNECTION_STRING');
  const target = assertDeclaredWriteTargetFromEnv(connectionString);

  const migrationPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../infra/azure/pilot_slice_postgres_gym_invitations_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  // A connection lost mid-run also rejects the waiting query (or the next one), which is what
  // gets reported; without a listener Node would print the driver's error and stack.
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (error) {
    throw new MigrationRefusal(`GYM_INVITATIONS_CONNECT_FAILED (${sqlState(error)})`);
  }
  try {
    const attempts = await applyMigrationWithRetry(client, sql, {
      onRetry: (attempt, error) => console.error(`lock busy on attempt ${attempt} of ${LOCK_RETRY.attempts}, nothing applied, retrying (${sqlState(error)})`),
    });
    console.log(`attempts: ${attempts}`);
  } finally {
    await client.end();
  }

  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied gym invitations migration: ${migrationPath}`);
  console.log('PILOT GYM INVITATIONS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT GYM INVITATIONS MIGRATION FAIL');
    console.error(describeFailure(error));
    process.exit(1);
  }
}
