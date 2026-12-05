import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the labelling-mode-sessions migration (lane PUNCH-1, PR 4a-m: a
// labelling-only session for the shared tablet, storage only; OVERWATCH GO
// comment 7411334502 on #2390) inside one transaction. The operator names the
// host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-capture-take-marks-migration.mjs, with the
// behaviour probe of pilot-apply-parent-password-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TOKENS = `to_regclass('pilot.session_tokens')`;

/** The method check as PostgreSQL prints it: the five methods, or none. */
export const SIGN_IN_METHOD_CHECK_DEFINITION =
  "CHECK (((sign_in_method IS NULL) OR (sign_in_method = ANY (ARRAY['magic_link'::text, 'password'::text, 'pin'::text, 'microsoft'::text, 'labelling_pin'::text]))))";

/** The pairing check as PostgreSQL prints it: a mode id exactly on a labelling session. */
export const LABELLING_MODE_PAIR_CHECK_DEFINITION =
  "CHECK (((labelling_mode_id IS NOT NULL) = ((sign_in_method IS NOT NULL) AND (sign_in_method = 'labelling_pin'::text))))";

/**
 * The hour check as PostgreSQL prints it (under IntervalStyle 'postgres', which
 * the runner sets): a labelling row starts no later than now and ends within
 * 60 minutes of its own start.
 */
export const LABELLING_HOUR_CHECK_DEFINITION =
  "CHECK (((labelling_mode_id IS NULL) OR ((created_at <= now()) AND (expires_at <= (created_at + '01:00:00'::interval)))))";

/**
 * The key check as PostgreSQL prints it: a labelling row's token_hash begins
 * 'labelling:', so no build older than 4a-1, which looks a session up by the
 * plain hash, can find one (OVERWATCH 7412771225, 4a-m-Q2 A).
 */
export const LABELLING_TOKEN_KEY_CHECK_DEFINITION =
  "CHECK (((labelling_mode_id IS NULL) OR (token_hash ~~ 'labelling:%'::text)))";

const quote = (text) => `'${text.replace(/'/g, "''")}'`;

/** A validated check of this name and printed definition on the session table. */
function checkIs(name, definition) {
  return `exists (
      select 1 from pg_constraint c
       where c.conrelid = ${TOKENS} and c.conname = ${quote(name)} and c.contype = 'c' and c.convalidated
         and pg_get_constraintdef(c.oid) = ${quote(definition)}
    )`;
}

// Readiness asserts the result, not the attempt: every piece is read back from
// the catalog, and a database where one is missing, retyped, loosened or not
// validated is refused, naming the piece. pilot-verify-schema.mjs does not see
// a column added by a migration, so this is the check that does.
const READINESS_QUERY = `
  select
    ${TOKENS} is not null and exists (
      select 1 from pg_attribute a
       where a.attrelid = ${TOKENS} and a.attname = 'labelling_mode_id' and not a.attisdropped
         and format_type(a.atttypid, a.atttypmod) = 'uuid' and not a.attnotnull and not a.atthasdef
    ) as mode_column_ready,
    ${TOKENS} is not null
      and ${checkIs('pilot_session_tokens_sign_in_method_check', SIGN_IN_METHOD_CHECK_DEFINITION)}
      as method_check_ready,
    ${TOKENS} is not null
      and ${checkIs('pilot_session_tokens_labelling_mode_pair_check', LABELLING_MODE_PAIR_CHECK_DEFINITION)}
      as pair_check_ready,
    ${TOKENS} is not null
      and ${checkIs('pilot_session_tokens_labelling_hour_check', LABELLING_HOUR_CHECK_DEFINITION)}
      -- The check passes on a null start or end, so both must be NOT NULL (they are in the base schema).
      and (select count(*) = 2 from pg_attribute a
            where a.attrelid = ${TOKENS} and a.attname in ('created_at', 'expires_at') and not a.attisdropped
              and a.attnotnull and format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone')
      as hour_check_ready,
    ${TOKENS} is not null
      and ${checkIs('pilot_session_tokens_labelling_token_key_check', LABELLING_TOKEN_KEY_CHECK_DEFINITION)}
      as token_key_check_ready,
    ${TOKENS} is not null and exists (
      select 1 from pg_index x join pg_class i on i.oid = x.indexrelid
       where x.indrelid = ${TOKENS} and i.relname = 'idx_pilot_session_tokens_labelling_mode_live'
         and x.indisvalid and x.indisunique and x.indexprs is null
         and i.relam = (select oid from pg_am where amname = 'btree')
         and array(select a.attname::text from unnest(x.indkey::int2[]) with ordinality k(n, o)
                     join pg_attribute a on a.attrelid = x.indrelid and a.attnum = k.n order by k.o)
             = array['labelling_mode_id']
         and pg_get_expr(x.indpred, x.indrelid) = '((labelling_mode_id IS NOT NULL) AND (revoked_at IS NULL))'
    ) as one_labeller_per_mode_ready
`;

// The rules as behaviour, not only as text: EVERY check on the session table
// is evaluated against each probe row, so a stray older check that refuses a
// labelling session, or one that admits a bad row, is caught whatever it is
// named. A check that names a column the probe does not supply cannot be
// evaluated and fails closed. Each probe row is
// (method, minutes from now to created_at, has mode id, minutes from
// created_at to expires_at, should admit, label, token_hash).
export const READINESS_PROBE = `
do $labelling_mode_sessions_probe$
declare
  check_name text;
  check_expr text;
  admitted boolean;
  all_admit boolean;
  probe record;
begin
  for probe in
    select * from (values
      ('magic_link'::text, -1,    false, 1440, true,  'a sign-in link session', 'probe-token'),
      ('password'::text, -1,      false, 1440, true,  'a password session', 'probe-token'),
      ('pin'::text, -1,           false, 1440, true,  'a PIN session', 'probe-token'),
      ('microsoft'::text, -1,     false, 1440, true,  'a Microsoft session', 'probe-token'),
      (null::text, -1,            false, 1440, true,  'a session with no method recorded', 'probe-token'),
      ('labelling_pin'::text, -1, true,  60,   true,  'a labelling session of 60 minutes', 'labelling:probe-token'),
      ('labelling_pin'::text, -1, true,  1,    true,  'a labelling session of 1 minute', 'labelling:probe-token'),
      ('labelling_pin'::text, -1, true,  61,   false, 'a labelling session of 61 minutes', 'labelling:probe-token'),
      ('labelling_pin'::text, 5,  true,  60,   false, 'a labelling session that starts in the future', 'labelling:probe-token'),
      ('labelling_pin'::text, -1, true,  1440, false, 'a labelling session of 24 hours', 'labelling:probe-token'),
      ('labelling_pin'::text, -1, false, 60,   false, 'a labelling session with no mode id', 'probe-token'),
      ('labelling_pin'::text, -1, true,  60,   false, 'a labelling session under a plain token key', 'probe-token'),
      ('pin'::text, -1,           true,  60,   false, 'a PIN session with a mode id', 'labelling:probe-token'),
      (null::text, -1,            true,  60,   false, 'a session with no method and a mode id', 'labelling:probe-token'),
      ('emailed'::text, -1,       false, 1440, false, 'the method "emailed"', 'probe-token'),
      ('LABELLING_PIN'::text, -1, false, 1440, false, 'the method "LABELLING_PIN"', 'probe-token'),
      ('labelling'::text, -1,     false, 1440, false, 'the method "labelling"', 'probe-token'),
      (''::text, -1,              false, 1440, false, 'an empty method', 'probe-token')
    ) as p(method, start_in, has_mode, minutes, should_admit, label, token)
  loop
    all_admit := true;
    for check_name, check_expr in
      select c.conname::text, pg_get_expr(c.conbin, c.conrelid) from pg_constraint c
       where c.conrelid = 'pilot.session_tokens'::regclass and c.contype = 'c'
    loop
      execute format(
        'select coalesce((%s), true)
           from (select $1::text as token_hash, $2::text as account_id, $3::text as organization_id,
                        $4::timestamptz as created_at, null::timestamptz as revoked_at,
                        $4::timestamptz + make_interval(mins => $5) as expires_at,
                        $6::text as sign_in_method, $7::uuid as labelling_mode_id) probe',
        check_expr
      ) into admitted
        using probe.token, 'probe-account', 'probe-org', now() + make_interval(mins => probe.start_in), probe.minutes,
              probe.method, case when probe.has_mode then '00000000-0000-4000-8000-000000000000'::uuid end;
      if not admitted then
        all_admit := false;
        if probe.should_admit then
          raise exception 'LABELLING_MODE_SESSIONS_NOT_READY:% refuses %', check_name, probe.label;
        end if;
      end if;
    end loop;
    if all_admit and not probe.should_admit then
      raise exception 'LABELLING_MODE_SESSIONS_NOT_READY:no check refuses %', probe.label;
    end if;
  end loop;
end
$labelling_mode_sessions_probe$;
`;

/**
 * One transaction: the SQL and both readiness checks commit together or not
 * at all. Exported so the pg suite runs exactly this against a disposable
 * database.
 */
export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply takes an ACCESS EXCLUSIVE lock on pilot.session_tokens
    // (the added column and checks) and a SHARE lock while the index is built.
    // Rather than queue every sign-in behind a long transaction already
    // holding a lock on the table, give up and let the operator re-run in a
    // quieter moment (OVERWATCH 7411334502: right after BEGIN). Nothing is
    // half-applied: it is one transaction. A re-run of an applied migration
    // alters nothing, so the SQL itself takes no lock; readiness and the probe
    // then print the checks and the index condition, which takes a momentary
    // ACCESS SHARE lock on the table. That waits only behind ACCESS EXCLUSIVE
    // (an ALTER TABLE, VACUUM FULL, CLUSTER or LOCK TABLE), never behind a
    // sign-in or a VACUUM; the pg suite pins both halves.
    await client.query("set local lock_timeout = '10s'");
    // The hour check's printed definition carries an interval, which
    // PostgreSQL prints by IntervalStyle; readiness compares it as 'postgres'
    // prints it, whatever the server's default.
    await client.query("set local intervalstyle = 'postgres'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`LABELLING_MODE_SESSIONS_NOT_READY: ${missing.join(', ')}`);
    }
    try {
      await client.query(READINESS_PROBE);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        message.startsWith('LABELLING_MODE_SESSIONS_NOT_READY')
          ? message
          : `LABELLING_MODE_SESSIONS_NOT_READY:a check could not be evaluated: ${message}`,
      );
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
    '../../../infra/azure/pilot_slice_postgres_labelling_mode_sessions_migration.sql',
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
  console.log(`Applied labelling mode sessions migration: ${migrationPath}`);
  console.log('PILOT LABELLING MODE SESSIONS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT LABELLING MODE SESSIONS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
