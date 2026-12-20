// Real PostgreSQL contract test for pilot_slice_postgres_shadow_review_allowance_migration.sql
// (Overflow B, PR 1: review_allowance on pilot.shadow_human_review_queue, OD-2026-12-20-002).
//
// What needs a real database to prove: that every row already stored, and every insert that does
// not name the column (every writer today), lands on the normal list; that only the two list
// names are accepted and absent is refused; that the add does not rewrite the table; that a
// re-run converges, including on a database that already has the column without its check; that
// the file holds nothing destructive; and that the runner's readiness refuses a result it did not
// produce. Spins up the disposable local embedded Postgres the other migration suites use. It
// never connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

jest.setTimeout(180_000);
// initdb alone has taken ~170 s on a loaded Windows laptop (2026-10-18); CI starts in seconds.
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-shadow-review-allowance-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-shadow-review-allowance-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_shadow_review_allowance_migration.sql';

const ORG = 'org-review-allowance';
const MEMBER = 'acct-review-allowance-member';

const ALLOWANCE_CHECK = 'pilot_shadow_human_review_queue_review_allowance_check';
const CHECK_VIOLATION = '23514';
const NOT_NULL_VIOLATION = '23502';

type Apply = (client: Client, sql: string) => Promise<void>;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let applyRunner: Apply;
let migrationSql: string;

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
      if (address === null || typeof address === 'string') {
        reject(new Error('Could not determine a free port'));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function freshDatabase(name: string, schema: 'full' | 'none' = 'full'): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  if (schema === 'none') return client;

  // The whole schema in the `all` order, which now includes this migration.
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'athlete', $2, 'microsoft')`,
    [MEMBER, ORG],
  );
  return client;
}

// Stand the database where production is today: no column, no check.
async function dropThisMigration(client: Client): Promise<void> {
  await client.query('alter table pilot.shadow_human_review_queue drop column review_allowance');
}

let nextReview = 1;
// The insert queueHumanReview makes today (shadowConversations.ts), which names no list.
function reviewAsWrittenToday(client: Client) {
  const reviewId = `00000000-0000-4000-8000-${String(nextReview++).padStart(12, '0')}`;
  return client.query(
    `insert into pilot.shadow_human_review_queue
       (review_id, organization_id, conversation_id, account_id, category, severity, summary, metadata)
     values ($1, $2, null, $3, 'self_harm', 'critical', 'summary', '{}'::jsonb)
     returning review_id`,
    [reviewId, ORG, MEMBER],
  );
}

function reviewOnList(client: Client, list: unknown) {
  const reviewId = `00000000-0000-4000-8000-${String(nextReview++).padStart(12, '0')}`;
  return client.query(
    `insert into pilot.shadow_human_review_queue
       (review_id, organization_id, account_id, category, severity, summary, review_allowance)
     values ($1, $2, $3, 'self_harm', 'high', 'summary', $4)
     returning review_allowance`,
    [reviewId, ORG, MEMBER, list],
  );
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string } | null> {
  return promise.then(
    () => null,
    (error: { code?: string; constraint?: string }) => ({ code: error.code, constraint: error.constraint }),
  );
}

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
    }, STARTUP_TIMEOUT_MS);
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

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
  applyRunner = (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
}, STARTUP_TIMEOUT_MS + 30_000);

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

describe('SHADOW review allowance migration (Overflow B PR 1)', () => {
  test('applies on top of the full schema, and re-applying through the runner is a no-op', async () => {
    const client = await freshDatabase('allowance_rerun');
    try {
      await reviewAsWrittenToday(client);
      await reviewOnList(client, 'overflow');
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);

      expect((await client.query(
        'select review_allowance from pilot.shadow_human_review_queue order by review_allowance',
      )).rows).toEqual([{ review_allowance: 'overflow' }, { review_allowance: 'within' }]);
      const checks = await client.query(
        `select conname from pg_constraint
          where conrelid = 'pilot.shadow_human_review_queue'::regclass and contype = 'c'
            and conname like '%review_allowance%'`,
      );
      // (PostgreSQL 18 also lists the NOT NULL as a constraint of type 'n'; it is not a check.)
      // Exactly one: the re-run added no second copy.
      expect(checks.rows.map((row) => row.conname)).toEqual([ALLOWANCE_CHECK]);
    } finally {
      await client.end();
    }
  });

  test('rows stored before the migration keep every value, read as within, and the table is not rewritten', async () => {
    const client = await freshDatabase('allowance_existing');
    try {
      await dropThisMigration(client);
      await client.query(
        `insert into pilot.shadow_human_review_queue
           (review_id, organization_id, account_id, category, severity, summary, status, metadata,
            reviewed_by, reviewed_at)
         values ('00000000-0000-4000-8000-0000000000a1', $1, $2, 'self_harm', 'critical', 'old open', 'open',
                 '{"assistantMessageId":"x"}'::jsonb, null, null),
                ('00000000-0000-4000-8000-0000000000a2', $1, $2, 'abuse', 'moderate', 'old handled', 'resolved',
                 '{}'::jsonb, 'acct-staff', now())`,
        [ORG, MEMBER],
      );
      const before = await client.query('select * from pilot.shadow_human_review_queue order by review_id');
      const fileBefore = (await client.query(
        `select pg_relation_filenode('pilot.shadow_human_review_queue') as node`,
      )).rows[0].node;

      await applyRunner(client, migrationSql);

      const after = await client.query('select * from pilot.shadow_human_review_queue order by review_id');
      expect(after.rows).toEqual(before.rows.map((row) => ({ ...row, review_allowance: 'within' })));
      // A rewrite gives the table a new file; a constant default is stored once in the catalog.
      expect((await client.query(
        `select pg_relation_filenode('pilot.shadow_human_review_queue') as node`,
      )).rows[0].node).toBe(fileBefore);
    } finally {
      await client.end();
    }
  });

  test('the insert every writer makes today, which names no list, lands on the normal list', async () => {
    const client = await freshDatabase('allowance_default');
    try {
      await reviewAsWrittenToday(client);
      expect((await client.query('select review_allowance from pilot.shadow_human_review_queue')).rows)
        .toEqual([{ review_allowance: 'within' }]);
      const column = await client.query(
        `select column_default, is_nullable, data_type
           from information_schema.columns
          where table_schema = 'pilot' and table_name = 'shadow_human_review_queue'
            and column_name = 'review_allowance'`,
      );
      expect(column.rows).toEqual([{ column_default: "'within'::text", is_nullable: 'NO', data_type: 'text' }]);
    } finally {
      await client.end();
    }
  });

  test('only within and overflow are accepted; absent is refused', async () => {
    const client = await freshDatabase('allowance_values');
    try {
      for (const bad of ['Overflow', 'WITHIN', 'over', 'open', '', ' overflow', 'overflow ']) {
        expect({ bad, refused: await refusal(reviewOnList(client, bad)) })
          .toEqual({ bad, refused: { code: CHECK_VIOLATION, constraint: ALLOWANCE_CHECK } });
      }
      // An explicit null does not fall back to the default: refused.
      expect((await refusal(reviewOnList(client, null)))?.code).toBe(NOT_NULL_VIOLATION);
      for (const good of ['within', 'overflow']) {
        expect((await reviewOnList(client, good)).rows[0].review_allowance).toBe(good);
      }
      // Every refused insert stored nothing.
      expect((await client.query('select count(*)::int as n from pilot.shadow_human_review_queue')).rows[0].n).toBe(2);
    } finally {
      await client.end();
    }
  });

  test('a re-run over a database that already has the column without its check adds the check', async () => {
    // `add column if not exists x text check (...)` adds nothing when the column is already there --
    // not the column, and not the check. The do $$ block is what makes this converge.
    const client = await freshDatabase('allowance_converge');
    try {
      await dropThisMigration(client);
      await client.query(
        `alter table pilot.shadow_human_review_queue add column review_allowance text not null default 'within'`,
      );
      await reviewOnList(client, 'overflow');
      // Without the check, the database takes what it should not (the control for this test).
      expect((await reviewOnList(client, 'anything')).rows[0].review_allowance).toBe('anything');
      await client.query(`delete from pilot.shadow_human_review_queue where review_allowance = 'anything'`);

      await applyRunner(client, migrationSql);

      expect(await refusal(reviewOnList(client, 'anything')))
        .toEqual({ code: CHECK_VIOLATION, constraint: ALLOWANCE_CHECK });
      expect((await client.query('select review_allowance from pilot.shadow_human_review_queue')).rows)
        .toEqual([{ review_allowance: 'overflow' }]);
    } finally {
      await client.end();
    }
  });

  test('the file holds nothing destructive, changes no access and opens no transaction of its own', () => {
    // One left-to-right pass: a string literal (prose, which may hold "--") becomes '', and a line
    // comment (which may hold an apostrophe) is removed, whichever starts first.
    const sql = migrationSql
      .toLowerCase()
      .replace(/'(?:[^']|'')*'|--[^\n]*/g, (token) => (token.startsWith("'") ? "''" : ''));
    // No word that drops, rewrites, fills or renames anything, that changes who can read or write
    // (grant, revoke, policy, owner, security, view, trigger, function), that adds an index, or that
    // hides a statement from these checks (dynamic SQL, quoted identifiers). Matched as whole words:
    // the table's own name contains "view".
    for (const word of [
      'drop', 'truncate', 'delete', 'update', 'insert', 'rename', 'grant', 'revoke', 'policy', 'owner',
      'security', 'view', 'trigger', 'function', 'execute', 'perform', 'index', 'begin;', 'commit',
      'rollback', 'alter column', 'not valid', 'comment on table',
    ]) {
      const whole = new RegExp(`(^|[^a-z0-9_])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9_]|$)`);
      expect({ word, found: whole.test(sql) }).toEqual({ word, found: false });
    }
    expect(sql).not.toContain('"');

    // Allow-list. Outside the do block: the one column and its comment, nothing else.
    const doStart = sql.indexOf('do $$');
    const doEnd = sql.indexOf('$$;', doStart + 5);
    expect(doStart).toBeGreaterThan(0);
    expect(doEnd).toBeGreaterThan(doStart);
    const topLevel = (sql.slice(0, doStart) + sql.slice(doEnd + 3))
      .split(';')
      .map((statement) => statement.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    expect(topLevel).toEqual([
      "alter table pilot.shadow_human_review_queue add column if not exists review_allowance text not null default ''",
      "comment on column pilot.shadow_human_review_queue.review_allowance is ''",
    ]);
    // The default the allow-list blanked out is exactly 'within'.
    expect(migrationSql).toContain("add column if not exists review_allowance text not null default 'within';");
    // Inside it: one catalog-guarded `add constraint ... check`, nothing else.
    const body = sql.slice(doStart + 5, doEnd).replace(/\s+/g, ' ').trim();
    expect(body).toBe([
      'begin',
      `if not exists ( select 1 from pg_constraint where conname = '' and conrelid = to_regclass('') ) then `
        + `alter table pilot.shadow_human_review_queue add constraint ${ALLOWANCE_CHECK} `
        + `check (review_allowance in ('', '')); end if;`,
      'end',
    ].join(' '));
  });

  // Each readiness probe, broken on its own, is the ONE probe named in the refusal. The runner
  // rolls back every failed attempt, so one database serves every case.
  const BROKEN_OBJECTS: ReadonlyArray<readonly [probe: string, breakIt: string]> = [
    ['review_allowance_column_ready',
      `alter table pilot.shadow_human_review_queue alter column review_allowance set default 'overflow'`],
    ['review_allowance_column_ready',
      'alter table pilot.shadow_human_review_queue alter column review_allowance drop not null'],
    ['review_allowance_column_ready',
      'alter table pilot.shadow_human_review_queue alter column review_allowance drop default'],
    ['review_allowance_check_ready', `alter table pilot.shadow_human_review_queue drop constraint ${ALLOWANCE_CHECK};
      alter table pilot.shadow_human_review_queue add constraint ${ALLOWANCE_CHECK}
        check (review_allowance in ('within', 'overflow', 'other'))`],
    ['pre_existing_intact', 'alter table pilot.shadow_human_review_queue drop column summary'],
  ];

  test('each readiness probe refuses its own object when it alone is wrong', async () => {
    const client = await freshDatabase('allowance_probes');
    try {
      for (const [probe, breakIt] of BROKEN_OBJECTS) {
        const refused = await applyRunner(client, breakIt).then(() => null, (error: Error) => error.message);
        expect({ probe, breakIt, refused }).toEqual({ probe, breakIt, refused: `SHADOW_REVIEW_ALLOWANCE_NOT_READY: ${probe}` });
      }
      // And the database those attempts rolled back from is still ready.
      await applyRunner(client, migrationSql);
    } finally {
      await client.end();
    }
  });

  test('a same-named check left NOT VALID is refused, not repaired: the file never drops a constraint', async () => {
    const client = await freshDatabase('allowance_not_valid');
    try {
      await client.query(`alter table pilot.shadow_human_review_queue drop constraint ${ALLOWANCE_CHECK};
        alter table pilot.shadow_human_review_queue add constraint ${ALLOWANCE_CHECK}
          check (review_allowance in ('within', 'overflow')) not valid`);
      // PostgreSQL prints the NOT VALID into the definition, so the readiness text comparison
      // refuses this on its own; `convalidated` is the second, redundant lock on the same door.
      expect((await client.query(
        `select pg_get_constraintdef(oid) as def from pg_constraint where conname = $1`,
        [ALLOWANCE_CHECK],
      )).rows[0].def).toMatch(/ NOT VALID$/);
      await expect(applyRunner(client, migrationSql))
        .rejects.toThrow('SHADOW_REVIEW_ALLOWANCE_NOT_READY: review_allowance_check_ready');
    } finally {
      await client.end();
    }
  });

  test('a column of the wrong type is not ready', async () => {
    const client = await freshDatabase('allowance_type');
    try {
      await dropThisMigration(client);
      await client.query(
        `alter table pilot.shadow_human_review_queue add column review_allowance varchar(20) not null default 'within'`,
      );
      await expect(applyRunner(client, migrationSql))
        .rejects.toThrow('SHADOW_REVIEW_ALLOWANCE_NOT_READY: review_allowance_column_ready');
    } finally {
      await client.end();
    }
  });

  test('the pre-deploy schema check expects every object this file adds', async () => {
    // Importing the verifier runs its main() unless this is set (pilot-verify-schema.mjs).
    process.env.PPBF_SCHEMA_VERIFY_SKIP_MAIN = 'true';
    const verifier = await nativeDynamicImport(pathToFileURL(path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs')).href);
    const expected = (verifier.expectedObjectsFrom as (files: string[]) => Record<string, Set<string>>)([
      path.join(INFRA_DIR, MIGRATION_FILE),
    ]);
    expect([...expected.tables]).toEqual([]);
    expect([...expected.columns]).toEqual(['shadow_human_review_queue.review_allowance']);
    expect([...expected.constraints]).toEqual([ALLOWANCE_CHECK]);
  });

  test('the runner refuses a result it did not produce', async () => {
    // An empty database: "applying" a statement that creates nothing must not commit.
    const client = await freshDatabase('allowance_not_ready', 'none');
    try {
      await expect(applyRunner(client, 'select 1')).rejects.toThrow('SHADOW_REVIEW_ALLOWANCE_NOT_READY');
    } finally {
      await client.end();
    }
  });
});
