// Real PostgreSQL contract test for
// pilot_slice_postgres_learning_policy_gap_outcome_verdict_kind_migration.sql: pilot.learning_policies
// admits a fourth kind, 'gap_outcome_verdict', for a gym's ratification of the gap-outcome verdict
// bar (OD-2026-12-23-001, D2 of OD-2026-12-20-004; recorded in draft PR #2983).
//
// What needs a real database to prove: that the new kind inserts and every other word is still
// refused; that rows stored under the three-kind check are untouched by the apply; that one bar in
// force per gym and kind, the version chain and the ratifier rules hold for the new kind exactly as
// for the other three; that a re-run is a no-op (no lock taken, the check not re-made), including
// on a database a later migration widened; that the runner's readiness refuses each weakened
// result and nothing commits; and that the file holds nothing destructive. Spins up the
// disposable local embedded Postgres the other migration suites use. It never connects to
// production or staging.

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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-learning-policy-gap-kind-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-learning-policy-gap-outcome-verdict-kind-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_learning_policy_gap_outcome_verdict_kind_migration.sql';
const BASE_DB = 'gap_kind_base';

const ORG = 'org-gap-kind';
const OTHER_ORG = 'org-gap-kind-other';
const OFFICE = 'acct-gap-kind-office';
const OTHER_OFFICE = 'acct-gap-kind-other-office';
const COACH = 'acct-gap-kind-coach';

const KIND_CHECK = 'pilot_learning_policies_kind_check';
const NEW_KIND = 'gap_outcome_verdict';
const OLD_KINDS = ['pattern_formation', 'athlete_lesson', 'observer_calibration'];
const THREE_KIND_CHECK = `check (policy_kind in ('pattern_formation', 'athlete_lesson', 'observer_calibration'))`;
const NOT_READY = 'LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_NOT_READY';

type Apply = (client: Client, sql: string) => Promise<void>;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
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

async function connect(name: string): Promise<Client> {
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** A copy of the seeded base database (the full schema in the `all` order, this migration included). */
async function freshDatabase(name: string): Promise<Client> {
  const admin = await connect('postgres');
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name} template ${BASE_DB}`);
  await admin.end();
  return connect(name);
}

/** Stand the database where production is today: the learning loop's three-kind check. */
async function restoreThreeKinds(client: Client): Promise<void> {
  await client.query(
    `alter table pilot.learning_policies drop constraint ${KIND_CHECK}, add constraint ${KIND_CHECK} ${THREE_KIND_CHECK}`,
  );
}

async function kindCheck(client: Client): Promise<{ oid: number; words: string[]; validated: boolean } | null> {
  const result = await client.query<{ oid: number; def: string; convalidated: boolean }>(
    `select oid::int as oid, pg_get_constraintdef(oid) as def, convalidated from pg_constraint
      where conrelid = 'pilot.learning_policies'::regclass and conname = $1 and contype = 'c'`,
    [KIND_CHECK],
  );
  const row = result.rows[0];
  if (!row) return null;
  const words = [...new Set([...row.def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]))].sort();
  return { oid: row.oid, words, validated: row.convalidated };
}

async function stored(client: Client): Promise<unknown[]> {
  const result = await client.query('select to_jsonb(p) as row from pilot.learning_policies p order by policy_id');
  return result.rows.map((r) => r.row);
}

const CITED = [{ source: 'What Works Clearinghouse (2022). Procedures and Standards Handbook, Version 5.0.', note: 'fixture' }];

function policy(client: Client, input: {
  kind?: string | null; organizationId?: string; version?: number; by?: string; role?: string;
  supersedes?: string | null; citations?: unknown;
} = {}): Promise<string> {
  return client.query<{ policy_id: string }>(
    `insert into pilot.learning_policies
       (organization_id, policy_kind, version, parameters, citations, ratified_by_account_id, ratified_by_role, supersedes_policy_id)
     values ($1, $2, $3, '{"fixture": true}'::jsonb, $4::jsonb, $5, $6, $7)
     returning policy_id`,
    [
      input.organizationId ?? ORG, input.kind === undefined ? NEW_KIND : input.kind, input.version ?? 1,
      JSON.stringify(input.citations ?? CITED), input.by ?? OFFICE, input.role ?? 'organization_admin', input.supersedes ?? null,
    ],
  ).then((result) => result.rows[0].policy_id);
}

async function retire(client: Client, policyId: string): Promise<void> {
  await client.query(`update pilot.learning_policies set status = 'superseded' where policy_id = $1`, [policyId]);
}

/** The refusal a statement raises: its SQLSTATE and the constraint it names, or null when it succeeds. */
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
        // Keep draining the server's stdout, where its log goes (closing readline pauses it): an
        // unread pipe fills and stalls the server on Windows (#2967, round 6).
        serverProcess.stdout.resume();
        resolve();
      }
    });
    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres process exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const applyFullSchema = fullSchema.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
  applyRunner = (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');

  const admin = await connect('postgres');
  await admin.query(`drop database if exists ${BASE_DB} with (force)`);
  await admin.query(`create database ${BASE_DB}`);
  await admin.end();
  const base = await connect(BASE_DB);
  try {
    await applyFullSchema(base, { infraDir: INFRA_DIR });
    await base.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active'), ($2, $2, 'active')`,
      [ORG, OTHER_ORG],
    );
    for (const [account, role, org] of [
      [OFFICE, 'organization_admin', ORG], [OTHER_OFFICE, 'organization_admin', OTHER_ORG], [COACH, 'coach', ORG],
    ]) {
      await base.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`,
        [account, role, org],
      );
      await base.query(
        'insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)',
        [account, org, role],
      );
    }
  } finally {
    await base.end();
  }
}, STARTUP_TIMEOUT_MS + 240_000);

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

describe('learning policies: the gap_outcome_verdict kind (OD-2026-12-23-001)', () => {
  test('the full schema in the `all` order ends with the four-kind check, validated', async () => {
    const client = await freshDatabase('gap_kind_full');
    try {
      expect(await kindCheck(client)).toMatchObject({
        words: ['athlete_lesson', 'gap_outcome_verdict', 'observer_calibration', 'pattern_formation'],
        validated: true,
      });
    } finally {
      await client.end();
    }
  });

  test('rows stored under the three-kind check are untouched, and only after the apply is the new kind stored', async () => {
    const client = await freshDatabase('gap_kind_rows');
    try {
      await restoreThreeKinds(client);
      const v1 = await policy(client, { kind: 'pattern_formation' });
      await retire(client, v1);
      await policy(client, { kind: 'pattern_formation', version: 2, supersedes: v1 });
      await policy(client, { kind: 'athlete_lesson' });
      await policy(client, { kind: 'observer_calibration' });
      await policy(client, { kind: 'observer_calibration', organizationId: OTHER_ORG, by: OTHER_OFFICE });
      // Production today: the new kind is refused.
      expect(await refusal(policy(client))).toEqual({ code: '23514', constraint: KIND_CHECK });

      const before = await stored(client);
      expect(before).toHaveLength(5);
      await applyRunner(client, migrationSql);
      expect(await stored(client)).toEqual(before);
      expect(await kindCheck(client)).toMatchObject({
        words: ['athlete_lesson', 'gap_outcome_verdict', 'observer_calibration', 'pattern_formation'],
        validated: true,
      });
      expect(await refusal(policy(client))).toBeNull();
    } finally {
      await client.end();
    }
  });

  test('the new kind inserts, the three existing kinds still do, and every other word is refused', async () => {
    const client = await freshDatabase('gap_kind_words');
    try {
      for (const kind of [...OLD_KINDS, NEW_KIND]) {
        expect(await refusal(policy(client, { kind }))).toBeNull();
      }
      for (const kind of ['something_else', 'gap_outcome', 'Gap_Outcome_Verdict', 'GAP_OUTCOME_VERDICT', 'gap_outcome_verdict ', ' gap_outcome_verdict', 'gap-outcome-verdict', '']) {
        expect(await refusal(policy(client, { kind }))).toEqual({ code: '23514', constraint: KIND_CHECK });
      }
      expect(await refusal(policy(client, { kind: null }))).toMatchObject({ code: '23502' });
    } finally {
      await client.end();
    }
  });

  test('one bar in force per gym and kind, the version chain and the ratifier rules hold for the new kind', async () => {
    const client = await freshDatabase('gap_kind_one_active');
    try {
      const v1 = await policy(client);
      // A second v1, or a v2 while v1 is still in force, is refused.
      expect(await refusal(policy(client))).toEqual({ code: '23505', constraint: 'pilot_learning_policies_version_key' });
      expect(await refusal(policy(client, { version: 2, supersedes: v1 })))
        .toEqual({ code: '23505', constraint: 'idx_learning_policies_one_active' });
      // A v2 that does not supersede v1, or that supersedes another kind's bar, breaks the chain.
      expect(await refusal(policy(client, { version: 2 })))
        .toEqual({ code: '23514', constraint: 'pilot_learning_policies_version_chain' });
      const lesson = await policy(client, { kind: 'athlete_lesson' });
      expect(await refusal(policy(client, { version: 2, supersedes: lesson })))
        .toEqual({ code: '23514', constraint: 'pilot_learning_policies_version_chain' });
      // Retire v1, then v2 is the one in force.
      await retire(client, v1);
      const v2 = await policy(client, { version: 2, supersedes: v1 });
      const active = await client.query(
        `select policy_id, policy_kind, version from pilot.learning_policies
          where organization_id = $1 and status = 'active' order by policy_kind`,
        [ORG],
      );
      expect(active.rows).toEqual([
        { policy_id: lesson, policy_kind: 'athlete_lesson', version: 1 },
        { policy_id: v2, policy_kind: NEW_KIND, version: 2 },
      ]);
      // Another gym keeps its own bar in force, under its own admin.
      expect(await refusal(policy(client, { organizationId: OTHER_ORG, by: OTHER_OFFICE }))).toBeNull();

      // The ratifier is an active organization admin of this gym; a bar cites a source; it is born
      // active, retired only by status, and never deleted.
      expect(await refusal(policy(client, { by: COACH, role: 'coach', version: 3, supersedes: v2 })))
        .toEqual({ code: '23514', constraint: 'pilot_learning_policies_role_check' });
      expect(await refusal(policy(client, { role: 'admin', version: 3, supersedes: v2 })))
        .toEqual({ code: '23514', constraint: 'pilot_learning_policies_role_check' });
      expect(await refusal(policy(client, { by: OTHER_OFFICE, version: 3, supersedes: v2 })))
        .toEqual({ code: '23514', constraint: 'pilot_learning_policies_ratifier_of_this_gym' });
      expect(await refusal(policy(client, { citations: [], version: 3, supersedes: v2 })))
        .toEqual({ code: '23514', constraint: 'pilot_learning_policies_citations_check' });
      expect(await refusal(client.query(
        `insert into pilot.learning_policies
           (organization_id, policy_kind, version, parameters, citations, ratified_by_account_id, ratified_by_role, status)
         values ($1, $2, 1, '{}'::jsonb, $3::jsonb, $4, 'organization_admin', 'superseded')`,
        [OTHER_ORG, 'gap_outcome_verdict', JSON.stringify(CITED), OTHER_OFFICE],
      ))).toEqual({ code: '23514', constraint: 'pilot_learning_policies_new_is_active' });
      expect(await refusal(client.query(`update pilot.learning_policies set parameters = '{}'::jsonb where policy_id = $1`, [v2])))
        .toEqual({ code: '23514', constraint: 'pilot_learning_policies_versioned' });
      expect(await refusal(client.query('delete from pilot.learning_policies where policy_id = $1', [v2])))
        .toEqual({ code: '23514', constraint: 'pilot_learning_policies_no_delete' });
    } finally {
      await client.end();
    }
  });

  test('a re-run is a no-op: no lock on the table, the same check, the same rows', async () => {
    const client = await freshDatabase('gap_kind_rerun');
    const reader = await connect('gap_kind_rerun');
    try {
      await restoreThreeKinds(client);
      await policy(client, { kind: 'pattern_formation' });
      await applyRunner(client, migrationSql);
      await policy(client);
      const check = await kindCheck(client);
      const rows = await stored(client);

      // A reader holds the table open. A first apply would wait for it (and give up after the
      // runner's 10 s lock_timeout); a re-run must not touch the table at all.
      await reader.query('begin');
      await reader.query('select count(*) from pilot.learning_policies');
      const started = Date.now();
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect(Date.now() - started).toBeLessThan(5_000);
      await reader.query('rollback');

      expect(await kindCheck(client)).toEqual(check);
      expect(await stored(client)).toEqual(rows);
    } finally {
      await reader.end();
      await client.end();
    }
  });

  test('a re-run leaves a check a later migration widened alone', async () => {
    const client = await freshDatabase('gap_kind_wider');
    try {
      await client.query(
        `alter table pilot.learning_policies drop constraint ${KIND_CHECK}, add constraint ${KIND_CHECK}
           check (policy_kind in ('pattern_formation', 'athlete_lesson', 'observer_calibration', 'gap_outcome_verdict', 'later_kind'))`,
      );
      const widened = await kindCheck(client);
      await policy(client, { kind: 'later_kind' });
      await applyRunner(client, migrationSql);
      expect(await kindCheck(client)).toEqual(widened);
      expect(await refusal(policy(client))).toBeNull();
    } finally {
      await client.end();
    }
  });

  test("the runner's readiness refuses each weakened result, and nothing commits", async () => {
    const client = await freshDatabase('gap_kind_mutants');
    try {
      await restoreThreeKinds(client);
      const threeKinds = await kindCheck(client);
      const addClause = "check (policy_kind in ('pattern_formation', 'athlete_lesson', 'observer_calibration', 'gap_outcome_verdict'));";
      expect(migrationSql.split(addClause)).toHaveLength(2);
      const mutants: [string, string, RegExp][] = [
        ['the new kind left out of the check', migrationSql.replace(addClause, `${THREE_KIND_CHECK};`), /: kind_check_ready$/],
        ['an existing kind dropped from the check',
          migrationSql.replace(addClause, "check (policy_kind in ('pattern_formation', 'athlete_lesson', 'gap_outcome_verdict'));"), /: kind_check_ready$/],
        ['the check dropped and not added back',
          migrationSql.replace(/alter table pilot\.learning_policies\s+add constraint[^;]+;/, ''), /: kind_check_ready, one_kind_check_ready$/],
        ['a check that names no kind',
          migrationSql.replace(addClause, 'check (policy_kind is not null);'), /: kind_check_ready$/],
        ['the check added NOT VALID', migrationSql.replace(addClause, addClause.replace(');', ') not valid;')), /: kind_check_ready$/],
        ['a second, narrower check left in place',
          `${migrationSql}\nalter table pilot.learning_policies add constraint stray_kind_check ${THREE_KIND_CHECK};\n`, /: one_kind_check_ready$/],
        ['nothing applied', 'select 1', /: kind_check_ready$/],
      ];
      for (const [label, sql, missing] of mutants) {
        expect([label, sql === migrationSql]).toEqual([label, false]);
        await expect(applyRunner(client, sql)).rejects.toThrow(new RegExp(`${NOT_READY}${missing.source}`));
        // Rolled back whole: the three-kind check is still the one in place, and nothing stray is left.
        expect([label, await kindCheck(client)]).toEqual([label, threeKinds]);
        const stray = await client.query(
          `select count(*)::int as n from pg_constraint where conrelid = 'pilot.learning_policies'::regclass and conname = 'stray_kind_check'`,
        );
        expect([label, stray.rows[0].n]).toEqual([label, 0]);
      }
      // The shipped file then applies.
      await applyRunner(client, migrationSql);
      expect((await kindCheck(client))?.words).toEqual(['athlete_lesson', 'gap_outcome_verdict', 'observer_calibration', 'pattern_formation']);
    } finally {
      await client.end();
    }
  });

  test('it refuses to run before the learning-loop migration made the table', async () => {
    const admin = await connect('postgres');
    await admin.query('drop database if exists gap_kind_empty with (force)');
    await admin.query('create database gap_kind_empty');
    await admin.end();
    const client = await connect('gap_kind_empty');
    try {
      await client.query('create schema pilot');
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(/LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_NOT_READY: pilot\.learning_policies does not exist/);
    } finally {
      await client.end();
    }
  });

  test('the file holds nothing destructive and touches no other table', async () => {
    const code = migrationSql.replace(/--.*$/gm, '');
    expect(code).not.toMatch(/\b(truncate|delete|update|insert|grant|revoke)\b/i);
    expect(code).not.toMatch(/\b(begin|commit)\s*;/i);
    expect([...code.matchAll(/\bdrop\b[^;]*/gi)].map((m) => m[0].replace(/\s+/g, ' ')))
      .toEqual([`drop constraint if exists ${KIND_CHECK}`]);
    const tables = new Set([...code.matchAll(/alter table\s+(pilot\.[a-z_]+)/gi)].map((m) => m[1]));
    expect([...tables]).toEqual(['pilot.learning_policies']);
  });
});
