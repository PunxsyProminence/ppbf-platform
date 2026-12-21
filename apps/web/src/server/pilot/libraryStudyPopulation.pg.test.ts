// Real PostgreSQL contract test for pilot_slice_postgres_library_study_population_migration.sql
// (build item 9, part 1: study_population, study_population_note and the curator-confirmed
// population_applicability fields on pilot.shadow_library_sources; OD-2026-12-20-004 D24).
//
// What needs a real database to prove: that every source already stored, and every insert that
// names none of the new columns (every writer today), reads unknown and pending; that only the
// listed words are accepted; that a confirmed applicability always names who and when and pending
// never does; that a re-run converges, including on a database that has the columns without their
// checks; that the runner's readiness refuses a check that admits another word; and that the file
// holds nothing destructive. Spins up the disposable local embedded Postgres the other migration
// suites use. It never connects to production or staging.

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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-library-study-population-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-library-study-population-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_library_study_population_migration.sql';

const ORG = 'org-study-population';
const MEMBER = 'acct-study-population-curator';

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

// Stand the database where production is today: none of the five columns, none of the three checks.
async function dropThisMigration(client: Client): Promise<void> {
  await client.query(
    `alter table pilot.shadow_library_sources
       drop constraint if exists pilot_shadow_library_sources_study_population_check,
       drop constraint if exists pilot_shadow_library_sources_study_population_note_check,
       drop constraint if exists pilot_shadow_library_sources_population_applicability_check,
       drop column study_population, drop column study_population_note, drop column population_applicability,
       drop column population_applicability_confirmed_by_account_id, drop column population_applicability_confirmed_at`,
  );
}

let nextSource = 1;
// The insert createSource makes today (shadowLibrary.ts), which names none of the new columns.
function sourceAsWrittenToday(client: Client) {
  const sourceId = `src-pop-${nextSource++}`;
  return client.query(
    `insert into pilot.shadow_library_sources (source_id, organization_id, title, source_type, authority_tier)
     values ($1, $2, 'A study', 'peer_reviewed', 2) returning source_id`,
    [sourceId, ORG],
  );
}

function sourceWith(client: Client, set: Record<string, unknown>) {
  const sourceId = `src-pop-${nextSource++}`;
  const names = Object.keys(set);
  return client.query(
    `insert into pilot.shadow_library_sources (source_id, organization_id, title, source_type, authority_tier, ${names.join(', ')})
     values ($1, $2, 'A study', 'peer_reviewed', 2, ${names.map((_, i) => `$${i + 3}`).join(', ')}) returning source_id`,
    [sourceId, ORG, ...names.map((name) => set[name])],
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

const CONFIRMED = { population_applicability_confirmed_by_account_id: MEMBER, population_applicability_confirmed_at: '2026-12-20T00:00:00Z' };

describe('SHADOW Library study-population migration (build item 9, part 1)', () => {
  test('applies on top of the full schema, and re-applying through the runner is a no-op', async () => {
    const client = await freshDatabase('population_rerun');
    try {
      await sourceAsWrittenToday(client);
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      const checks = await client.query(
        `select conname from pg_constraint
          where conrelid = 'pilot.shadow_library_sources'::regclass and contype = 'c' and conname like '%population%'
          order by conname`,
      );
      expect(checks.rows.map((r) => r.conname)).toEqual([
        'pilot_shadow_library_sources_population_applicability_check',
        'pilot_shadow_library_sources_study_population_check',
        'pilot_shadow_library_sources_study_population_note_check',
      ]);
    } finally {
      await client.end();
    }
  });

  test('every source already stored reads unknown and pending, and so does an insert that names none of the columns', async () => {
    const client = await freshDatabase('population_backfill');
    try {
      await sourceAsWrittenToday(client);
      await dropThisMigration(client);
      await sourceAsWrittenToday(client); // stored before the migration
      await applyRunner(client, migrationSql);
      await sourceAsWrittenToday(client); // written by today's code after it
      const rows = await client.query(
        `select study_population, study_population_note, population_applicability,
                population_applicability_confirmed_by_account_id as by, population_applicability_confirmed_at as at
           from pilot.shadow_library_sources order by source_id`,
      );
      expect(rows.rows).toHaveLength(3);
      for (const row of rows.rows) {
        expect(row).toEqual({
          study_population: 'unknown', study_population_note: null, population_applicability: 'pending', by: null, at: null,
        });
      }
    } finally {
      await client.end();
    }
  });

  test('only the listed words are accepted for each field', async () => {
    const client = await freshDatabase('population_words');
    try {
      for (const word of ['unknown', 'children', 'adolescents', 'children_and_adolescents', 'adults', 'mixed_ages']) {
        expect(await refusal(sourceWith(client, { study_population: word }))).toBeNull();
      }
      for (const word of ['youth', 'Adults', '', 'older_adults']) {
        expect(await refusal(sourceWith(client, { study_population: word }))).toEqual({
          code: CHECK_VIOLATION, constraint: 'pilot_shadow_library_sources_study_population_check',
        });
      }
      expect(await refusal(sourceWith(client, { study_population: null }))).toMatchObject({ code: NOT_NULL_VIOLATION });
      for (const word of ['applies', 'applies_with_limits', 'does_not_apply']) {
        expect(await refusal(sourceWith(client, { population_applicability: word, ...CONFIRMED }))).toBeNull();
      }
      expect(await refusal(sourceWith(client, { population_applicability: 'yes', ...CONFIRMED }))).toEqual({
        code: CHECK_VIOLATION, constraint: 'pilot_shadow_library_sources_population_applicability_check',
      });
      expect(await refusal(sourceWith(client, { population_applicability: null }))).toMatchObject({ code: NOT_NULL_VIOLATION });
    } finally {
      await client.end();
    }
  });

  test('a confirmed applicability always names who and when; pending never does', async () => {
    const client = await freshDatabase('population_confirmed');
    try {
      const expected = { code: CHECK_VIOLATION, constraint: 'pilot_shadow_library_sources_population_applicability_check' };
      expect(await refusal(sourceWith(client, { population_applicability: 'applies' }))).toEqual(expected);
      expect(await refusal(sourceWith(client, {
        population_applicability: 'applies', population_applicability_confirmed_by_account_id: MEMBER,
      }))).toEqual(expected);
      expect(await refusal(sourceWith(client, {
        population_applicability: 'applies', population_applicability_confirmed_at: '2026-12-20T00:00:00Z',
      }))).toEqual(expected);
      expect(await refusal(sourceWith(client, { population_applicability_confirmed_by_account_id: MEMBER }))).toEqual(expected);
      expect(await refusal(sourceWith(client, { population_applicability_confirmed_at: '2026-12-20T00:00:00Z' }))).toEqual(expected);
      expect(await refusal(sourceWith(client, { population_applicability: 'does_not_apply', ...CONFIRMED }))).toBeNull();
    } finally {
      await client.end();
    }
  });

  test('the note is optional and at most 500 characters', async () => {
    const client = await freshDatabase('population_note');
    try {
      expect(await refusal(sourceWith(client, { study_population_note: 'a'.repeat(500) }))).toBeNull();
      expect(await refusal(sourceWith(client, { study_population_note: 'a'.repeat(501) }))).toEqual({
        code: CHECK_VIOLATION, constraint: 'pilot_shadow_library_sources_study_population_note_check',
      });
    } finally {
      await client.end();
    }
  });

  test('a re-run converges on a database that has the columns without their checks', async () => {
    const client = await freshDatabase('population_partial');
    try {
      await client.query(
        `alter table pilot.shadow_library_sources
           drop constraint pilot_shadow_library_sources_study_population_check,
           drop constraint pilot_shadow_library_sources_population_applicability_check`,
      );
      await applyRunner(client, migrationSql);
      expect(await refusal(sourceWith(client, { study_population: 'youth' }))).toMatchObject({ code: CHECK_VIOLATION });
    } finally {
      await client.end();
    }
  });

  test("the runner's readiness refuses a check that admits another word, and nothing commits", async () => {
    const client = await freshDatabase('population_wider');
    try {
      await client.query(
        `alter table pilot.shadow_library_sources
           drop constraint pilot_shadow_library_sources_study_population_check,
           add constraint pilot_shadow_library_sources_study_population_check
             check (study_population in ('unknown', 'children', 'adolescents', 'children_and_adolescents', 'adults', 'mixed_ages', 'youth'))`,
      );
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(/LIBRARY_STUDY_POPULATION_NOT_READY: study_population_check_ready/);
    } finally {
      await client.end();
    }
  });

  test("the runner's readiness refuses an applicability check that lost the who-and-when pairing", async () => {
    const client = await freshDatabase('population_unpaired');
    try {
      await client.query(
        `alter table pilot.shadow_library_sources
           drop constraint pilot_shadow_library_sources_population_applicability_check,
           add constraint pilot_shadow_library_sources_population_applicability_check
             check (population_applicability in ('pending', 'applies', 'applies_with_limits', 'does_not_apply'))`,
      );
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(/LIBRARY_STUDY_POPULATION_NOT_READY: population_applicability_check_ready/);
    } finally {
      await client.end();
    }
  });

  test('the file holds nothing destructive and touches no other table', async () => {
    const code = migrationSql.replace(/--.*$/gm, '');
    expect(code).not.toMatch(/\b(drop|truncate|delete|update|insert|grant|revoke)\b/i);
    expect(code).not.toMatch(/\b(begin|commit)\s*;/i);
    const tables = new Set([...code.matchAll(/(?:alter table|on)\s+(pilot\.[a-z_]+)/gi)].map((m) => m[1]));
    expect([...tables]).toEqual(['pilot.shadow_library_sources']);
  });
});
