// Real PostgreSQL-backed test for the audit-event-vocabulary migration's two
// transactions (Release N batch review, ChatGPT e9064a8b item 1).
//
// The migration used to drop and re-add audit_events_event_type_check in one
// transaction, which scans every audit row while holding ACCESS EXCLUSIVE on
// pilot.audit_events. It now adds the check NOT VALID in a short transaction
// and validates it in a second one. What needs proving that reading the SQL
// cannot prove:
//   - a database on the previous vocabulary ends validated with the new one;
//   - a second run is a no-op that asks nothing stronger of pilot.audit_events
//     than the ACCESS SHARE a SELECT takes;
//   - a run stopped after transaction 1 is finished by a re-run, with only
//     VALIDATE, and from that commit new rows are checked;
//   - VALIDATE lets reads and inserts through while it runs; transaction 1
//     does not (the positive control);
//   - a lock_timeout refusal of transaction 1 leaves the old constraint as it
//     was, and an injected failure rolls back whole;
//   - the end state is what the deploy schema check expects.
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging, and it
// never calls the runner's run(), which reads apps/web/.env.local.

import { type ChildProcessByStdio, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { AUDIT_EVENT_TYPES } from './auditEventTypes';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-audit-event-vocabulary-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const VERIFY_SCRIPT = path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_PATH = path.join(INFRA_DIR, 'pilot_slice_postgres_audit_event_vocabulary_migration.sql');
const RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-audit-event-vocabulary-migration.mjs',
);
const CONSTRAINT = 'audit_events_event_type_check';

// The vocabulary production held before 'dev_signin' (#2968) was added.
const PREVIOUS_VOCABULARY = AUDIT_EVENT_TYPES.filter((value) => value !== 'dev_signin');

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs runner. Same pattern as auditEventsEntityIndex.pg.test.ts.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

type VocabularyState = { validated: boolean; values: string[]; comment: string | null } | null;
type Runner = {
  applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
  applyVocabularyMigration: (client: Client, sql: string) => Promise<string[]>;
  splitMigrationSql: (sql: string) => { replaceSql: string; validateSql: string };
  intendedState: (replaceSql: string) => { values: string[]; comment: string };
  readVocabularyState: (client: Client) => Promise<VocabularyState>;
};

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let baseSchemaSql: string;
let migrationSql: string;
let replaceSql: string;
let validateSql: string;
let intendedComment: string;
let runner: Runner;
const openClients: Client[] = [];

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Could not determine a free port')));
      }
    });
  });
}

async function connect(database: string): Promise<Client> {
  const client = new Client({ connectionString: connectionStringFor(database) });
  await client.connect();
  openClients.push(client);
  return client;
}

/**
 * A database as production holds it before this release: the base schema,
 * with the check rebuilt on the previous vocabulary (validated) and the column
 * comment the earlier runs of this migration wrote, plus a few audit rows.
 */
async function databaseOnPreviousVocabulary(name: string): Promise<Client> {
  const admin = await connect('postgres');
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);

  const client = await connect(name);
  await client.query(baseSchemaSql);
  await client.query(`alter table pilot.audit_events drop constraint ${CONSTRAINT}`);
  await client.query(
    `alter table pilot.audit_events add constraint ${CONSTRAINT}
       check (event_type in (${PREVIOUS_VOCABULARY.map((value) => `'${value}'`).join(', ')}))`,
  );
  await client.query(
    `comment on column pilot.audit_events.event_type is '${intendedComment.replace(/'/g, "''")}'`,
  );
  for (const eventType of ['login', 'shadow_review_exchange_read', 'microsoft_identity_mismatch']) {
    await insertAudit(client, eventType);
  }
  return client;
}

async function insertAudit(client: Client, eventType: string): Promise<void> {
  await client.query(
    `insert into pilot.audit_events (event_type, entity_type, entity_id) values ($1, 'test', 'row')`,
    [eventType],
  );
}

async function constraintOid(client: Client): Promise<string> {
  const { rows } = await client.query<{ oid: string }>(
    `select oid::text from pg_constraint
      where conrelid = 'pilot.audit_events'::regclass and conname = $1`,
    [CONSTRAINT],
  );
  return rows[0].oid;
}

/** Resolves with 'done' or 'blocked' -- 'blocked' when `work` has not finished after `ms`. */
async function finishesWithin(work: Promise<unknown>, ms: number): Promise<'done' | 'blocked'> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'blocked'>((resolve) => {
    timer = setTimeout(() => resolve('blocked'), ms);
  });
  try {
    return await Promise.race([work.then(() => 'done' as const), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** True once backend `pid` is waiting on a heavyweight lock. */
async function waitUntilWaitingOnLock(observer: Client, pid: number): Promise<boolean> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const { rows } = await observer.query<{ waiting: boolean }>(
      `select coalesce(bool_or(wait_event_type = 'Lock'), false) as waiting
         from pg_stat_activity where pid = $1`,
      [pid],
    );
    if (rows[0].waiting) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

async function backendPid(client: Client): Promise<number> {
  const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
  return rows[0].pid;
}

/** The lock modes backend `pid` holds on pilot.audit_events. */
async function auditLockModes(observer: Client, pid: number): Promise<string[]> {
  const { rows } = await observer.query<{ mode: string }>(
    `select mode from pg_locks
      where pid = $1 and relation = 'pilot.audit_events'::regclass and granted
      order by mode`,
    [pid],
  );
  return rows.map((row) => row.mode);
}

const sorted = (values: readonly string[]) => [...values].sort();

beforeAll(async () => {
  PG_PORT = await findFreePort();

  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += chunk.toString();
  });

  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, 120_000);

    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        resolve();
      }
    });

    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres process exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  baseSchemaSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8');
  migrationSql = await fs.readFile(MIGRATION_PATH, 'utf8');
  runner = (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)) as unknown as Runner;
  ({ replaceSql, validateSql } = runner.splitMigrationSql(migrationSql));
  intendedComment = runner.intendedState(replaceSql).comment;
});

afterEach(async () => {
  for (const client of openClients.splice(0)) {
    await client.end().catch(() => {});
  }
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(safetyTimer);
      resolve();
    };
    const safetyTimer = setTimeout(finish, 15_000);
    safetyTimer.unref();
    serverProcess.once('exit', finish);
    serverProcess.kill('SIGTERM');
  });
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

describe('the migration file and its two parts', () => {
  test('transaction 1 adds the check NOT VALID and comments the column; transaction 2 only validates', () => {
    const code = (sql: string) => sql.split('\n')
      .filter((line) => line.trim() && !line.trim().startsWith('--'))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    expect(runner.intendedState(replaceSql).values).toEqual(sorted(AUDIT_EVENT_TYPES));
    expect(code(replaceSql)).toMatch(/\)\) not valid;/);
    expect(code(replaceSql)).not.toMatch(/validate constraint/i);
    expect(code(validateSql)).toBe(`alter table pilot.audit_events validate constraint ${CONSTRAINT};`);
  });

  test('the split refuses a file without exactly one transaction-2 line', () => {
    expect(() => runner.splitMigrationSql(replaceSql)).toThrow(/AUDIT_EVENT_VOCABULARY_SQL_UNREADABLE/);
    expect(() => runner.splitMigrationSql(`${migrationSql}\n${migrationSql}`)).toThrow(/found 2/);
  });
});

describe('audit-event-vocabulary migration, two transactions', () => {
  test('a database on the previous vocabulary ends validated with the new one, its rows kept', async () => {
    const client = await databaseOnPreviousVocabulary('vocab_full_run');
    await expect(insertAudit(client, 'dev_signin')).rejects.toMatchObject({ code: '23514' });

    expect(await runner.applyVocabularyMigration(client, migrationSql)).toEqual(['replace', 'validate']);

    expect(await runner.readVocabularyState(client)).toEqual({
      validated: true,
      values: sorted(AUDIT_EVENT_TYPES),
      comment: intendedComment,
    });
    await insertAudit(client, 'dev_signin');
    await expect(insertAudit(client, 'not_a_real_event')).rejects.toMatchObject({ code: '23514' });
    const { rows } = await client.query<{ n: number }>('select count(*)::int as n from pilot.audit_events');
    expect(rows[0].n).toBe(4);
  });

  test('a second run is a no-op that asks nothing stronger of pilot.audit_events than a SELECT does', async () => {
    const client = await databaseOnPreviousVocabulary('vocab_second_run');
    const holder = await connect('vocab_second_run');

    // Another session holds EXCLUSIVE, which conflicts with every lock mode
    // except ACCESS SHARE (the lock a SELECT takes, and the one
    // pg_get_constraintdef takes for a moment). A run that asks for any
    // stronger lock on the table waits instead of finishing.
    //
    // Positive control first: the FIRST run needs ACCESS EXCLUSIVE for
    // transaction 1, so under the same holder it is seen waiting. The holder
    // lets go well inside the runner's 10 s lock_timeout and the run finishes.
    await holder.query('begin');
    await holder.query('lock table pilot.audit_events in exclusive mode');
    const first = runner.applyVocabularyMigration(client, migrationSql);
    first.catch(() => {});
    try {
      expect(await finishesWithin(first, 2_000)).toBe('blocked');
    } finally {
      await holder.query('rollback');
    }
    expect(await first).toEqual(['replace', 'validate']);
    const oid = await constraintOid(client);

    await holder.query('begin');
    await holder.query('lock table pilot.audit_events in exclusive mode');
    try {
      const run = runner.applyVocabularyMigration(client, migrationSql);
      expect(await finishesWithin(run, 5_000)).toBe('done');
      expect(await run).toEqual([]);
    } finally {
      await holder.query('rollback');
    }
    expect(await constraintOid(client)).toBe(oid);
    expect((await runner.readVocabularyState(client))?.validated).toBe(true);
  });

  test('a run stopped after transaction 1 is finished by a re-run that only validates', async () => {
    const client = await databaseOnPreviousVocabulary('vocab_interrupted');
    await runner.applyMigrationTransaction(client, replaceSql);
    expect(await runner.readVocabularyState(client)).toEqual({
      validated: false,
      values: sorted(AUDIT_EVENT_TYPES),
      comment: intendedComment,
    });
    const oid = await constraintOid(client);

    expect(await runner.applyVocabularyMigration(client, migrationSql)).toEqual(['validate']);

    // Same constraint row: transaction 1 did not run again.
    expect(await constraintOid(client)).toBe(oid);
    expect((await runner.readVocabularyState(client))?.validated).toBe(true);
  });

  test('from transaction 1\'s commit, a value outside the new vocabulary is refused and a new one admitted', async () => {
    const client = await databaseOnPreviousVocabulary('vocab_after_tx1');
    await runner.applyMigrationTransaction(client, replaceSql);
    expect((await runner.readVocabularyState(client))?.validated).toBe(false);

    await expect(insertAudit(client, 'not_a_real_event')).rejects.toMatchObject({ code: '23514' });
    await insertAudit(client, 'dev_signin');
    await expect(
      client.query(`update pilot.audit_events set event_type = 'not_a_real_event' where event_type = 'login'`),
    ).rejects.toMatchObject({ code: '23514' });
  });

  test('VALIDATE holds only SHARE UPDATE EXCLUSIVE: a second connection reads and inserts while it is open', async () => {
    const client = await databaseOnPreviousVocabulary('vocab_validate_concurrent');
    await runner.applyMigrationTransaction(client, replaceSql);

    const validating = await connect('vocab_validate_concurrent');
    const other = await connect('vocab_validate_concurrent');
    const observer = await connect('vocab_validate_concurrent');
    const validatingPid = await backendPid(validating);

    // Transaction 2 exactly as the runner sends it, held open after the
    // statement so its lock stays held while the other connection works.
    await validating.query('begin');
    await validating.query("set local lock_timeout = '10s'");
    await validating.query(validateSql);
    try {
      expect(await auditLockModes(observer, validatingPid)).toEqual(['ShareUpdateExclusiveLock']);

      const work = (async () => {
        await insertAudit(other, 'dev_signin');
        await other.query('select count(*) from pilot.audit_events');
      })();
      expect(await finishesWithin(work, 5_000)).toBe('done');
      await work;
    } finally {
      await validating.query('commit');
    }
    expect((await runner.readVocabularyState(client))?.validated).toBe(true);
    const { rows } = await client.query<{ n: number }>(
      `select count(*)::int as n from pilot.audit_events where event_type = 'dev_signin'`,
    );
    expect(rows[0].n).toBe(1);
  });

  test('positive control: transaction 1 held open does block an insert from a second connection', async () => {
    const client = await databaseOnPreviousVocabulary('vocab_tx1_blocks');
    const replacing = await connect('vocab_tx1_blocks');
    const other = await connect('vocab_tx1_blocks');
    const replacingPid = await backendPid(replacing);
    const otherPid = await backendPid(other);

    await replacing.query('begin');
    await replacing.query("set local lock_timeout = '10s'");
    await replacing.query(replaceSql);
    let insert: Promise<void> | undefined;
    try {
      expect(await auditLockModes(client, replacingPid)).toContain('AccessExclusiveLock');
      insert = insertAudit(other, 'login');
      insert.catch(() => {});
      expect(await waitUntilWaitingOnLock(client, otherPid)).toBe(true);
    } finally {
      await replacing.query('rollback');
    }
    await insert;
  });

  // Waits out the runner's real 10 s lock_timeout. #2967 saw a different
  // contended migration never return from its lock wait on this repo's Windows
  // embedded build; this one returns 55P03 on time there too (16.16 and 18.4,
  // local runs for this change), so it is not skipped anywhere.
  test('a lock_timeout refusal of transaction 1 leaves the old constraint exactly as it was', async () => {
    const client = await databaseOnPreviousVocabulary('vocab_lock_timeout');
    const oid = await constraintOid(client);

    // An open transaction that has read the table holds ACCESS SHARE, which
    // ACCESS EXCLUSIVE must wait for.
    const reader = await connect('vocab_lock_timeout');
    await reader.query('begin');
    await reader.query('select count(*) from pilot.audit_events');
    const started = Date.now();
    try {
      await expect(runner.applyVocabularyMigration(client, migrationSql)).rejects.toMatchObject({ code: '55P03' });
      expect(Date.now() - started).toBeGreaterThanOrEqual(9_000);
    } finally {
      await reader.query('rollback');
    }

    expect(await constraintOid(client)).toBe(oid);
    expect(await runner.readVocabularyState(client)).toEqual({
      validated: true,
      values: sorted(PREVIOUS_VOCABULARY),
      comment: intendedComment,
    });
    expect(await runner.applyVocabularyMigration(client, migrationSql)).toEqual(['replace', 'validate']);
  });

  test('an injected failure in transaction 1 rolls it back whole', async () => {
    const client = await databaseOnPreviousVocabulary('vocab_injected_failure');
    const oid = await constraintOid(client);

    await expect(runner.applyMigrationTransaction(client, `${replaceSql}\nselect 1/0;`))
      .rejects.toMatchObject({ code: '22012' });

    expect(await constraintOid(client)).toBe(oid);
    expect(await runner.readVocabularyState(client)).toEqual({
      validated: true,
      values: sorted(PREVIOUS_VOCABULARY),
      comment: intendedComment,
    });
  });

  test('a fresh base schema (no column comment) is brought to the full state, then left alone', async () => {
    const admin = await connect('postgres');
    await admin.query('drop database if exists vocab_fresh');
    await admin.query('create database vocab_fresh');
    const client = await connect('vocab_fresh');
    await client.query(baseSchemaSql);
    expect((await runner.readVocabularyState(client))?.comment).toBeNull();

    expect(await runner.applyVocabularyMigration(client, migrationSql)).toEqual(['replace', 'validate']);
    expect(await runner.applyVocabularyMigration(client, migrationSql)).toEqual([]);
  });

  test('the end state is what the deploy schema check expects of this constraint', async () => {
    const client = await databaseOnPreviousVocabulary('vocab_verify_shape');
    await runner.applyVocabularyMigration(client, migrationSql);

    // pilot-verify-schema.mjs is ESM and runs its check on import unless told
    // not to; read its expectations for this file in a child node.
    const script = `const m = await import(${JSON.stringify(pathToFileURL(VERIFY_SCRIPT).href)});`
      + ` const w = m.wholeStatementObjectsFrom([${JSON.stringify(MIGRATION_PATH)}]);`
      + ` const key = 'constraint:audit_events.${CONSTRAINT}';`
      + ' process.stdout.write(JSON.stringify({ shape: w.definitions.get(key), validated: w.validated.has(key),'
      + " comment: w.comments.get('column:audit_events.event_type') }));";
    const expected = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, PPBF_SCHEMA_VERIFY_SKIP_MAIN: 'true' },
    }).toString()) as { shape: string; validated: boolean; comment: string };

    const { rows } = await client.query<{ def: string; convalidated: boolean }>(
      `select pg_get_constraintdef(oid) as def, convalidated from pg_constraint
        where conrelid = 'pilot.audit_events'::regclass and conname = $1`,
      [CONSTRAINT],
    );
    expect(expected.validated).toBe(true);
    expect(rows[0].convalidated).toBe(true);
    expect(JSON.parse(expected.shape)).toEqual(sorted(AUDIT_EVENT_TYPES));
    expect(sorted([...rows[0].def.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1]))).toEqual(sorted(AUDIT_EVENT_TYPES));
    expect(expected.comment).toBe(intendedComment);
  });
});
