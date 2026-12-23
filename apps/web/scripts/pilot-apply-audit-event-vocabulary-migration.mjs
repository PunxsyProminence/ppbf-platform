import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

/**
 * Load apps/web/.env.local into process.env, without adding a dotenv
 * dependency for one file.
 *
 * The Next dev server already reads this file, so the connection string is
 * sitting right there -- but a plain node script does not, which meant every
 * run of this migration started with the operator exporting the variable by
 * hand. That is a needless step, and getting the quoting wrong in a shell
 * produces a mangled host rather than an obvious error.
 *
 * A real environment variable always wins, so CI and any deliberate one-off
 * override still behave exactly as before.
 */
async function loadEnvLocal() {
  const envPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env.local');

  let contents;
  try {
    contents = await fs.readFile(envPath, 'utf8');
  } catch {
    return; // No .env.local (CI, or a container). The env var must be set.
  }

  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const separator = line.indexOf('=');
    if (separator <= 0) continue;

    const key = line.slice(0, separator).trim();
    if (process.env[key] !== undefined) continue;

    let value = line.slice(separator + 1).trim();
    // Strip one matched pair of surrounding quotes; a bare value keeps any
    // quote characters it legitimately contains.
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

function required(name) {
  const value = process.env[name];
  if (!value?.trim()) {
    throw new Error(
      `Missing required environment variable: ${name}. `
      + 'Set it in apps/web/.env.local, or export it before running this script.',
    );
  }
  return value;
}

// Same reasoning as db.ts's resolveSslConfig: production/staging always
// require TLS. The only opt-out is NODE_ENV === 'test' together with the
// explicit flag, so this script can be pointed at a disposable local test
// database without ever weakening a real run against Azure Postgres.
function resolveSslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') {
    return false;
  }
  return { rejectUnauthorized: true };
}

// Applies `sql` against `client` inside a single explicit transaction: every
// statement in this migration (ALTER TABLE, UPDATE, CREATE INDEX, INSERT ...
// ON CONFLICT) is valid inside a Postgres transaction, so a failure partway
// through rolls back everything instead of leaving the schema in a
// half-migrated state. Exported so tests can exercise this exact
// transactional behavior -- including an injected failing statement --
// against a disposable database, without invoking the CLI entry point below.
// applyVocabularyMigration (below) calls it once per transaction, so each of
// the migration's two parts gets its own lock_timeout and its own rollback.
export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  await client.query("set local lock_timeout = '10s'");
  try {
    await client.query(sql);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

// The migration is two transactions (the SQL file's header says why: one
// transaction held ACCESS EXCLUSIVE on pilot.audit_events for the whole
// validation scan). This line in the file ends transaction 1 and starts
// transaction 2. Matched as a whole line, and it must appear exactly once.
export const TRANSACTION_2_MARKER = '-- ==== TRANSACTION 2: VALIDATE CONSTRAINT ====';

export function splitMigrationSql(sql) {
  const lines = sql.split('\n');
  const at = lines.flatMap((line, index) => (line.trim() === TRANSACTION_2_MARKER ? [index] : []));
  if (at.length !== 1) {
    throw new Error(`AUDIT_EVENT_VOCABULARY_SQL_UNREADABLE: expected the line "${TRANSACTION_2_MARKER}" once, found ${at.length}`);
  }
  return {
    replaceSql: lines.slice(0, at[0]).join('\n'),
    validateSql: lines.slice(at[0] + 1).join('\n'),
  };
}

/**
 * The exact text pg_get_constraintdef() prints for the file's check,
 * `event_type in ('a', 'b')`: PostgreSQL stores IN as `= ANY (ARRAY[...])`
 * and keeps the list in the order written. PostgreSQL 16 and 18 print it the
 * same way (auditEventVocabularyMigration.pg.test.ts asserts this text against
 * the server, and runs on both). Comparing the whole text, not only the
 * literals, means a check with the same values but another predicate (NOT IN,
 * an added OR, another column) is not "already done": it is replaced
 * (ChatGPT CHANGES 32442204 item 2). A reordered list is replaced too, which
 * costs one more transaction 1 and is otherwise harmless.
 */
export function canonicalDefinition(values) {
  const items = values.map((value) => `'${value.replace(/'/g, "''")}'::text`).join(', ');
  return `CHECK ((event_type = ANY (ARRAY[${items}])))`;
}

/** What transaction 1 writes: the values in file order, the check's exact text, the column comment. */
export function intendedState(replaceSql) {
  const code = replaceSql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
  const list = /event_type\s+in\s*\(([^)]*)\)/i.exec(code);
  const comment = /comment\s+on\s+column\s+pilot\.audit_events\.event_type\s+is\s*'((?:[^']|'')*)'/i.exec(code);
  if (!list || !comment) {
    throw new Error('AUDIT_EVENT_VOCABULARY_SQL_UNREADABLE: no event_type list or no column comment in transaction 1');
  }
  const values = [...list[1].matchAll(/'((?:[^']|'')*)'/g)].map((match) => match[1].replace(/''/g, "'"));
  return { values, definition: canonicalDefinition(values), comment: comment[1].replace(/''/g, "'") };
}

// Catalog reads, plus one brief ACCESS SHARE on pilot.audit_events:
// pg_get_constraintdef() opens the table to name its column, and releases the
// lock as soon as it has (OBSERVED: nothing is held after the statement).
// ACCESS SHARE is what any SELECT takes; it conflicts only with ACCESS
// EXCLUSIVE, so it never blocks a read or a write. It can wait behind another
// session's ACCESS EXCLUSIVE, hence the lock_timeout below.
const STATE_QUERY = `
  select c.convalidated as validated,
         pg_get_constraintdef(c.oid) as definition,
         col_description(c.conrelid, a.attnum) as comment
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attname = 'event_type'
   where c.conrelid = to_regclass('pilot.audit_events')
     and c.conname = 'audit_events_event_type_check'
     and c.contype = 'c'
`;

export async function readVocabularyState(client) {
  await client.query('BEGIN');
  let row;
  try {
    await client.query("set local lock_timeout = '10s'");
    row = (await client.query(STATE_QUERY)).rows[0];
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
  if (!row) return null;
  // PostgreSQL appends " NOT VALID" to the text exactly when convalidated is
  // false; that fact is compared through `validated`, so only that suffix is
  // taken off. Nothing else is normalised.
  const definition = !row.validated && row.definition.endsWith(' NOT VALID')
    ? row.definition.slice(0, -' NOT VALID'.length)
    : row.definition;
  return { validated: row.validated, definition, comment: row.comment };
}

/**
 * Which transactions still need to run: [] (done), ['validate'] (a run that
 * stopped after transaction 1), or ['replace', 'validate']. "The same" means
 * the check's exact text and the column comment (see canonicalDefinition).
 */
export function remainingSteps(state, intended) {
  const sameShape = state !== null
    && state.definition === intended.definition
    && state.comment === intended.comment;
  if (sameShape && state.validated) return [];
  if (sameShape) return ['validate'];
  return ['replace', 'validate'];
}

/*
 * ONE RUNNER AT A TIME (ChatGPT CHANGES 32442204 item 1). Two runners that
 * both read the old state before either acts would both replace: the second
 * would drop the constraint the first had just validated, and leave it NOT
 * VALID if it stopped there, and its ACCESS EXCLUSIVE request could queue
 * behind the first's VALIDATE and stall audit_events. The apply-migrations
 * workflow already serialises dispatches per target; this covers a run from a
 * shell. The runner takes a session-level advisory lock on its own connection
 * before the first catalog read and keeps it through transaction 1,
 * transaction 2 and the final check; a session-level lock survives the
 * commits in between. It is released in `finally`, and by the server if the
 * connection ends.
 *
 * pg_try_advisory_lock in a bounded retry loop, not pg_advisory_lock under a
 * lock_timeout: the bound is the runner's own clock, not a server timer (#2967
 * saw a lock wait on this repo's Windows embedded build never return at its
 * lock_timeout); a refused attempt never sits in the lock queue; and running
 * out of time is its own named error, not 55P03, which here means the table
 * lock. Waiting is safe: the waiting runner has read nothing and changed
 * nothing, and reads the state afresh once it holds the lock.
 */
export const RUNNER_LOCK = 'ppbf_audit_event_vocabulary_migration_v1';

export async function acquireRunnerLock(client, { waitMs = 30_000, retryMs = 250 } = {}) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const { rows } = await client.query('select pg_try_advisory_lock(hashtext($1)) as locked', [RUNNER_LOCK]);
    if (rows[0].locked) return;
    if (Date.now() >= deadline) {
      throw new Error(
        `AUDIT_EVENT_VOCABULARY_RUNNER_BUSY: another run holds ${RUNNER_LOCK}; waited ${waitMs} ms and changed nothing. Re-run when it has finished.`,
      );
    }
    await new Promise((resolve) => { setTimeout(resolve, retryMs); });
  }
}

async function releaseRunnerLock(client) {
  await client.query('select pg_advisory_unlock(hashtext($1))', [RUNNER_LOCK]).catch(() => {});
}

/**
 * The whole migration, on one connection: the runner lock, then transaction 1
 * (replace, NOT VALID) and transaction 2 (validate), each committed on its own
 * by applyMigrationTransaction, skipping what the catalog shows is already
 * done. Ends by reading the catalog again, still under the lock, and refusing
 * unless the constraint is validated with exactly the intended text and
 * comment. Returns the steps it ran. `lockWait` bounds the wait for the
 * runner lock (tests shorten it).
 */
export async function applyVocabularyMigration(client, sql, lockWait = {}) {
  const { replaceSql, validateSql } = splitMigrationSql(sql);
  const intended = intendedState(replaceSql);
  await acquireRunnerLock(client, lockWait);
  try {
    const steps = remainingSteps(await readVocabularyState(client), intended);
    if (steps.includes('replace')) await applyMigrationTransaction(client, replaceSql);
    if (steps.includes('validate')) await applyMigrationTransaction(client, validateSql);
    const left = remainingSteps(await readVocabularyState(client), intended);
    if (left.length > 0) {
      throw new Error(`AUDIT_EVENT_VOCABULARY_NOT_READY: still to do after the run: ${left.join(', ')}`);
    }
    return steps;
  } finally {
    await releaseRunnerLock(client);
  }
}

export async function run() {
  await loadEnvLocal();
  const connectionString = required('AZURE_POSTGRES_CONNECTION_STRING');

  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const migrationPath = path.resolve(__dirname, '../../../infra/azure/pilot_slice_postgres_audit_event_vocabulary_migration.sql');

  const sql = await fs.readFile(migrationPath, 'utf8');

  const client = new Client({
    connectionString,
    ssl: resolveSslConfig(),
  });

  let steps;
  await client.connect();
  try {
    steps = await applyVocabularyMigration(client, sql);
  } finally {
    await client.end();
  }

  console.log(steps.length === 0
    ? 'NO-OP: audit_events_event_type_check is already validated with this vocabulary and comment; nothing was changed.'
    : `Ran: ${steps.map((step) => (step === 'replace' ? 'transaction 1 (check replaced NOT VALID)' : 'transaction 2 (VALIDATE CONSTRAINT)')).join(', then ')}.`);
  console.log(`Applied audit event vocabulary migration: ${migrationPath}`);
  console.log('PILOT AUDIT EVENT VOCABULARY MIGRATION PASS');
}

// Only run as a CLI side effect when this file is executed directly (e.g.
// `node pilot-apply-session-expiry-migration.mjs`), not when it's imported
// by a test for its exported functions -- importing it must never require
// AZURE_POSTGRES_CONNECTION_STRING or call process.exit.
const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT AUDIT EVENT VOCABULARY MIGRATION FAIL');
    console.error(String(error));
    process.exit(1);
  }
}
