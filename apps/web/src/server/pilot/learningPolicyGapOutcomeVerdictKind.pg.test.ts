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
// result and nothing commits; and that the file holds nothing destructive.
//
// Round 1 (PR #2988: ChatGPT F1-F4, Claude C1-C3, I1): the file acts only on a check it
// recognizes by shape, and from every other starting state it refuses and rolls back whole. Each
// starting state below goes through the real runner, with the definition, the oid, the rows and
// what inserts afterwards checked; plus a first apply that meets a reader (55P03, then a retry),
// a check changed while the file waited for its lock (on both the replace and the validate
// path), and the time budget.
//
// Round 2 (ChatGPT F5, Claude R1-R3): a second check that reads policy_kind alone, whatever its
// name or shape, is refused by the file and fails readiness, which evaluates every such check
// read-only; a check that reads policy_kind with other columns is named as not evaluated.
//
// Round 3 (Claude R4-R7): a re-run leaves other checks to readiness instead of refusing them;
// whole-row checks join the WARN line; a check giving NULL for the new kind passes. Spins up the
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

type Apply = (client: Client, sql: string, options?: { log?: (line: string) => void }) => Promise<unknown>;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyRunner: Apply;
let kindCheckShape: string;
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

interface KindCheck { oid: number; definition: string; words: string[]; validated: boolean }

async function kindCheck(client: Client, name = KIND_CHECK): Promise<KindCheck | null> {
  const result = await client.query<{ oid: number; def: string; convalidated: boolean }>(
    `select oid::int as oid, pg_get_constraintdef(oid) as def, convalidated from pg_constraint
      where conrelid = 'pilot.learning_policies'::regclass and conname = $1 and contype = 'c'`,
    [name],
  );
  const row = result.rows[0];
  if (!row) return null;
  const words = [...new Set([...row.def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]))].sort();
  return { oid: row.oid, definition: row.def, words, validated: row.convalidated };
}

/** Every CHECK on the table, by name, as Postgres prints it. */
async function checks(client: Client): Promise<Record<string, string>> {
  const result = await client.query<{ conname: string; def: string }>(
    `select conname, pg_get_constraintdef(oid) as def from pg_constraint
      where conrelid = 'pilot.learning_policies'::regclass and contype = 'c' order by conname`,
  );
  return Object.fromEntries(result.rows.map((row) => [row.conname, row.def]));
}

/** Every CHECK on the table, by name, with its oid: an oid kept means the check was not re-made. */
async function checkOids(client: Client): Promise<Record<string, number>> {
  const result = await client.query<{ conname: string; oid: number }>(
    `select conname, oid::int as oid from pg_constraint
      where conrelid = 'pilot.learning_policies'::regclass and contype = 'c' order by conname`,
  );
  return Object.fromEntries(result.rows.map((row) => [row.conname, row.oid]));
}

/** Replace the named kind check with `expression` (none at all when null), optionally NOT VALID. */
async function setKindCheck(client: Client, expression: string | null, notValid = false): Promise<void> {
  await client.query(`alter table pilot.learning_policies drop constraint if exists ${KIND_CHECK}`);
  if (expression !== null) {
    await client.query(
      `alter table pilot.learning_policies add constraint ${KIND_CHECK} check (${expression})${notValid ? ' not valid' : ''}`,
    );
  }
}

/** Whether an insert of `kind` gets through now; the row is not kept. */
async function admits(client: Client, kind: string, organizationId = OTHER_ORG): Promise<boolean> {
  await client.query('begin');
  try {
    return (await refusal(policy(client, { kind, organizationId, by: organizationId === OTHER_ORG ? OTHER_OFFICE : OFFICE }))) === null;
  } finally {
    await client.query('rollback');
  }
}

const FOUR = "'pattern_formation', 'athlete_lesson', 'observer_calibration', 'gap_outcome_verdict'";
const THREE = "'pattern_formation', 'athlete_lesson', 'observer_calibration'";
const FOUR_WORDS = ['athlete_lesson', 'gap_outcome_verdict', 'observer_calibration', 'pattern_formation'];
let refusedRun = 0;
let changedRun = 0;
let f5Run = 0;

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
  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  // Quiet by default; a test that reads the runner's lines passes its own log.
  applyRunner = (client, sql, options = { log: () => {} }) => (runner.applyMigrationTransaction as Apply)(client, sql, options);
  kindCheckShape = runner.KIND_CHECK_SHAPE as string;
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

  test('a re-run is a no-op: it keeps no lock (it briefly takes ACCESS SHARE to read the definition), the same check, the same rows', async () => {
    const client = await freshDatabase('gap_kind_rerun');
    const reader = await connect('gap_kind_rerun');
    try {
      await restoreThreeKinds(client);
      await policy(client, { kind: 'pattern_formation' });
      await applyRunner(client, migrationSql);
      await policy(client);
      const check = await kindCheck(client);
      const rows = await stored(client);

      // A reader holds the table open, and then a VACUUM or ANALYZE (SHARE UPDATE EXCLUSIVE, the
      // lock a validate takes). A first apply would wait for either (and give up after the
      // runner's 10 s lock_timeout); a re-run keeps no lock. Reading the definition briefly takes
      // ACCESS SHARE, so it would wait (up to lock_timeout) only behind a pending ACCESS EXCLUSIVE.
      for (const hold of ['select count(*) from pilot.learning_policies', 'lock table pilot.learning_policies in share update exclusive mode']) {
        await reader.query('begin');
        await reader.query(hold);
        const started = Date.now();
        await applyRunner(client, migrationSql);
        await applyRunner(client, migrationSql);
        expect([hold, Date.now() - started < 5_000]).toEqual([hold, true]);
        await reader.query('rollback');
      }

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
      await policy(client, { kind: 'pattern_formation' });
      const threeKinds = await kindCheck(client);
      const rows = await stored(client);
      const addClause = `check (policy_kind in (${FOUR}));`;
      expect(migrationSql.split(addClause)).toHaveLength(2);
      const both = (refused: string) => new RegExp(`: kind_check_ready, kind_check_admits \\(${KIND_CHECK} refuses ${refused}\\)$`);
      const ready = /: kind_check_ready$/;
      const mutants: [string, string, RegExp][] = [
        ['the new kind left out of the check', migrationSql.replace(addClause, `check (policy_kind in (${THREE}));`), both(NEW_KIND)],
        ['an existing kind dropped from the check',
          migrationSql.replace(addClause, "check (policy_kind in ('pattern_formation', 'athlete_lesson', 'gap_outcome_verdict'));"), both('observer_calibration')],
        ['the check dropped and not added back',
          migrationSql.replace(/alter table pilot\.learning_policies\s+add constraint[^;]+;/, ''), ready],
        ['a check that names no kind', migrationSql.replace(addClause, 'check (policy_kind is not null);'), ready],
        ['all four names, one refused (Claude R6)',
          migrationSql.replace(addClause, `check (policy_kind in (${FOUR}) and policy_kind <> 'gap_outcome_verdict');`), both(NEW_KIND)],
        ['all four names, one refused by length (ChatGPT F1)',
          migrationSql.replace(addClause, `check (policy_kind in (${FOUR}) and length(policy_kind) <> 19);`), both(NEW_KIND)],
        ['all four names, and anything else by OR',
          migrationSql.replace(addClause, `check (policy_kind in (${FOUR}) or policy_kind like 'zz%');`), ready],
        ['the check added NOT VALID', migrationSql.replace(addClause, `check (policy_kind in (${FOUR})) not valid;`), ready],
        ['a second check that refuses the new kind added beside it (ChatGPT F5)',
          `${migrationSql}\nalter table pilot.learning_policies add constraint gap_block_check check (policy_kind <> '${NEW_KIND}');\n`,
          new RegExp(`: kind_check_admits \\(gap_block_check refuses ${NEW_KIND}\\)$`)],
        ['nothing applied', 'select 1', both(NEW_KIND)],
      ];
      for (const [label, sql, missing] of mutants) {
        expect([label, sql === migrationSql]).toEqual([label, false]);
        await expect(applyRunner(client, sql)).rejects.toThrow(new RegExp(`${NOT_READY}${missing.source}`));
        // Rolled back whole: the three-kind check is still the one in place, and the rows are as they were.
        expect([label, await kindCheck(client)]).toEqual([label, threeKinds]);
        expect([label, await stored(client)]).toEqual([label, rows]);
      }
      // The shipped file then applies.
      await applyRunner(client, migrationSql);
      expect((await kindCheck(client))?.words).toEqual(FOUR_WORDS);
    } finally {
      await client.end();
    }
  });

  test('one recognizer: the file and the runner read a kind check by the same pattern, over what Postgres prints', async () => {
    expect(migrationSql).toContain(`shape constant text := '${kindCheckShape.replace(/'/g, "''")}';`);
    const client = await freshDatabase('gap_kind_shape');
    try {
      const read = async () => (await client.query<{ recognized: boolean; same: boolean }>(
        `select pg_get_constraintdef(c.oid) ~ $1 as recognized,
                pg_get_constraintdef(c.oid) = 'CHECK (' || pg_get_expr(c.conbin, c.conrelid) || ')'
                  || case when c.convalidated then '' else ' NOT VALID' end as same
           from pg_constraint c where c.conrelid = 'pilot.learning_policies'::regclass and c.conname = $2`,
        [kindCheckShape, KIND_CHECK],
      )).rows[0];
      for (const [expression, notValid, recognized] of [
        [`policy_kind in (${FOUR})`, false, true],
        [`policy_kind in (${FOUR})`, true, true],
        [`policy_kind in (${THREE})`, false, true],
        [`policy_kind = any (array[${FOUR}])`, false, true],
        [`policy_kind in (${FOUR}, 'later_kind')`, true, true],
        [`policy_kind in (${FOUR}) and policy_kind <> 'gap_outcome_verdict'`, false, false],
        [`policy_kind in (${FOUR}) and length(policy_kind) <> 19`, false, false],
        [`policy_kind in (${FOUR}) or policy_kind like 'zz%'`, false, false],
        [`lower(policy_kind) in (${FOUR})`, false, false],
        [`policy_kind in ('pattern_formation')`, false, false],
      ] as [string, boolean, boolean][]) {
        await setKindCheck(client, expression, notValid);
        expect([expression, notValid, await read()]).toEqual([expression, notValid, { recognized, same: true }]);
      }
    } finally {
      await client.end();
    }
  });

  test.each([
    ['a validated check with all four names that refuses one (Claude R6)',
      `policy_kind in (${FOUR}) and policy_kind <> 'gap_outcome_verdict'`, false, false, false],
    ['a validated check with all four names that refuses one by length (ChatGPT F1)',
      `policy_kind in (${FOUR}) and length(policy_kind) <> 19`, false, false, false],
    ['an over-permissive OR form', `policy_kind in (${FOUR}) or policy_kind like 'some%'`, false, true, true],
    ['a narrower check with an extra restriction', `policy_kind in (${THREE}) and length(policy_kind) > 3`, false, false, false],
    ['a narrower check', "policy_kind in ('pattern_formation', 'athlete_lesson')", false, false, false],
    ['the three kinds, NOT VALID', `policy_kind in (${THREE})`, true, false, false],
    ['the named check missing', null, false, true, true],
  ] as [string, string | null, boolean, boolean, boolean][])(
    'refuses and rolls back whole from %s',
    async (_label, expression, notValid, newKindAdmitted, unknownAdmitted) => {
      const client = await freshDatabase(`gap_kind_refused_${(refusedRun += 1)}`);
      try {
        await setKindCheck(client, expression, notValid);
        await policy(client, { kind: 'pattern_formation' });
        const before = { check: await kindCheck(client), checks: await checks(client), rows: await stored(client) };
        await expect(applyRunner(client, migrationSql)).rejects.toThrow(new RegExp(
          `^LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_UNEXPECTED: ${KIND_CHECK} is ${expression === null ? 'missing' : 'CHECK'}.*other kind checks: none$`,
        ));
        expect({ check: await kindCheck(client), checks: await checks(client), rows: await stored(client) }).toEqual(before);
        expect(await admits(client, NEW_KIND)).toBe(newKindAdmitted);
        expect(await admits(client, 'something_else')).toBe(unknownAdmitted);
        expect(await admits(client, 'pattern_formation')).toBe(true);
      } finally {
        await client.end();
      }
    },
  );

  test('refuses and rolls back whole when another kind check sits beside the named one', async () => {
    const client = await freshDatabase('gap_kind_beside');
    try {
      for (const [named, beside, newKindAdmitted, refused] of [
        // Claude R2: the original named check, a four-kind check under another name: the file refuses.
        [THREE, FOUR, false, new RegExp(
          `KIND_UNEXPECTED: .* other kind checks: other_kind_check CHECK \\(\\(policy_kind = ANY \\(ARRAY\\[.*\\]\\)\\)\\)$`,
        )],
        // The four-kind check in place, a narrower one under another name: a re-run leaves it to
        // readiness (round 3, R4), which refuses it by name.
        [FOUR, THREE, false, new RegExp(`^${NOT_READY}: kind_check_admits \\(other_kind_check refuses ${NEW_KIND}\\)$`)],
      ] as [string, string, boolean, RegExp][]) {
        await client.query('alter table pilot.learning_policies drop constraint if exists other_kind_check');
        await setKindCheck(client, `policy_kind in (${named})`);
        await client.query(`alter table pilot.learning_policies add constraint other_kind_check check (policy_kind in (${beside}))`);
        const before = { check: await kindCheck(client), checks: await checks(client), rows: await stored(client) };
        await expect(applyRunner(client, migrationSql)).rejects.toThrow(refused);
        expect([named, { check: await kindCheck(client), checks: await checks(client), rows: await stored(client) }]).toEqual([named, before]);
        expect([named, await admits(client, NEW_KIND)]).toEqual([named, newKindAdmitted]);
      }
    } finally {
      await client.end();
    }
  });

  test.each([
    // A first apply: the file refuses before it changes anything, quoting the second check.
    ['the original three-kind check', THREE, `alter table pilot.learning_policies drop constraint ${KIND_CHECK},
       add constraint ${KIND_CHECK} check (policy_kind in (${FOUR}))`,
      `^LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_UNEXPECTED: ${KIND_CHECK} is CHECK .*, other kind checks: gap_block_check CHECK \\(\\(policy_kind <> '${NEW_KIND}'::text\\)\\)$`],
    // A re-run: the file leaves the second check to readiness (round 3, R4), which refuses it by name.
    ['the validated four-kind check', FOUR, 'select 1', `^${NOT_READY}: kind_check_admits \\(gap_block_check refuses ${NEW_KIND}\\)$`],
  ] as [string, string, string, string][])(
    'a second check that refuses the new kind beside %s: the run fails, readiness fails, nothing changes (ChatGPT F5)',
    async (_label, named, readinessOnlySql, fileRefusal) => {
      const client = await freshDatabase(`gap_kind_f5_${(f5Run += 1)}`);
      try {
        await setKindCheck(client, `policy_kind in (${named})`);
        await client.query(`alter table pilot.learning_policies add constraint gap_block_check check (policy_kind <> '${NEW_KIND}')`);
        await policy(client, { kind: 'pattern_formation' });
        const before = { oids: await checkOids(client), checks: await checks(client), rows: await stored(client) };
        // The shipped file through the runner.
        await expect(applyRunner(client, migrationSql)).rejects.toThrow(new RegExp(fileRefusal));
        expect({ oids: await checkOids(client), checks: await checks(client), rows: await stored(client) }).toEqual(before);
        // Readiness on its own, after SQL that leaves the named check admitting all four kinds.
        await expect(applyRunner(client, readinessOnlySql)).rejects.toThrow(new RegExp(
          `^${NOT_READY}: kind_check_admits \\(gap_block_check refuses ${NEW_KIND}\\)$`,
        ));
        expect({ oids: await checkOids(client), checks: await checks(client), rows: await stored(client) }).toEqual(before);
        expect(await admits(client, NEW_KIND)).toBe(false);
      } finally {
        await client.end();
      }
    },
  );

  test('a check renamed, with nothing under the expected name, is refused with its definition, and nothing changes', async () => {
    const client = await freshDatabase('gap_kind_renamed');
    try {
      await restoreThreeKinds(client);
      await client.query(`alter table pilot.learning_policies rename constraint ${KIND_CHECK} to renamed_kind_check`);
      await policy(client, { kind: 'pattern_formation' });
      const before = { oids: await checkOids(client), checks: await checks(client), rows: await stored(client) };
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(new RegExp(
        `^LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_UNEXPECTED: ${KIND_CHECK} is missing, other kind checks: renamed_kind_check CHECK \\(\\(policy_kind = ANY \\(ARRAY\\['pattern_formation'::text, 'athlete_lesson'::text, 'observer_calibration'::text\\]\\)\\)\\)$`,
      ));
      expect({ oids: await checkOids(client), checks: await checks(client), rows: await stored(client) }).toEqual(before);
      expect(await admits(client, NEW_KIND)).toBe(false);
    } finally {
      await client.end();
    }
  });

  test('readiness evaluates each kind check read-only: a check whose function writes is refused, and leaves nothing', async () => {
    const client = await freshDatabase('gap_kind_read_only');
    try {
      await client.query('create sequence pilot.gap_kind_probe_seq');
      await client.query('create table pilot.gap_kind_probe_log (kind text)');
      await client.query(
        `create function pilot.gap_kind_probe_writes(kind text) returns boolean language plpgsql volatile as $probe$
         begin
           perform nextval('pilot.gap_kind_probe_seq');
           insert into pilot.gap_kind_probe_log values (kind);
           return true;
         end
         $probe$`,
      );
      await client.query('alter table pilot.learning_policies add constraint probe_write_check check (pilot.gap_kind_probe_writes(policy_kind))');
      const before = { oids: await checkOids(client), rows: await stored(client) };
      // A re-run of the file (the four-kind check in place) leaves the check to readiness (round 3,
      // R4), and so does SQL that changes nothing.
      for (const sql of [migrationSql, 'select 1']) {
        await expect(applyRunner(client, sql)).rejects.toThrow(new RegExp(
          `^${NOT_READY}: kind_check_admits \\(probe_write_check could not be evaluated: cannot execute nextval\\(\\) in a read-only transaction\\)$`,
        ));
      }
      const probe = await client.query(
        'select (select is_called from pilot.gap_kind_probe_seq) as called, (select count(*)::int from pilot.gap_kind_probe_log) as logged',
      );
      expect(probe.rows[0]).toEqual({ called: false, logged: 0 });
      expect({ oids: await checkOids(client), rows: await stored(client) }).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('a re-run beside a harmless check on policy_kind passes, and the runner names it; a first apply beside it refuses (round 3, R4)', async () => {
    const client = await freshDatabase('gap_kind_harmless');
    try {
      await client.query('alter table pilot.learning_policies add constraint kind_length_check check (length(policy_kind) < 64)');
      await policy(client, { kind: 'pattern_formation' });
      const before = { oids: await checkOids(client), rows: await stored(client) };
      const lines: string[] = [];
      // A re-run (the four-kind check in place): the file leaves the sibling to readiness, which admits it.
      await applyRunner(client, migrationSql, { log: (line) => lines.push(line) });
      expect(lines).toEqual([`kind checks evaluated, each admits ${FOUR_WORDS.join(', ')}: kind_length_check, ${KIND_CHECK}`]);
      expect({ oids: await checkOids(client), rows: await stored(client) }).toEqual(before);
      // A first apply (the three-kind check) beside the same sibling: the file refuses before it changes anything.
      await restoreThreeKinds(client);
      const original = { oids: await checkOids(client), rows: await stored(client) };
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(new RegExp(
        `^LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_UNEXPECTED: ${KIND_CHECK} is CHECK .*, other kind checks: kind_length_check CHECK \\(\\(length\\(policy_kind\\) < 64\\)\\)$`,
      ));
      expect({ oids: await checkOids(client), rows: await stored(client) }).toEqual(original);
    } finally {
      await client.end();
    }
  });

  test('a check that gives NULL for the new kind passes readiness, as a real insert does (round 3, R7)', async () => {
    const client = await freshDatabase('gap_kind_null_check');
    try {
      await client.query(
        `alter table pilot.learning_policies add constraint null_for_new_kind_check
           check (case when policy_kind = '${NEW_KIND}' then null else true end)`,
      );
      const lines: string[] = [];
      await applyRunner(client, migrationSql, { log: (line) => lines.push(line) });
      expect(lines).toEqual([`kind checks evaluated, each admits ${FOUR_WORDS.join(', ')}: null_for_new_kind_check, ${KIND_CHECK}`]);
      expect(await admits(client, NEW_KIND)).toBe(true);
    } finally {
      await client.end();
    }
  });

  test('a whole-row check is named on the WARN line, not evaluated, and does not stop the runner (round 3, R5)', async () => {
    const client = await freshDatabase('gap_kind_whole_row');
    try {
      await client.query(
        `create function pilot.gap_kind_row_ok(policy pilot.learning_policies) returns boolean language sql immutable
           as $row$ select policy.policy_kind <> '${NEW_KIND}' $row$`,
      );
      await client.query('alter table pilot.learning_policies add constraint whole_row_check check (pilot.gap_kind_row_ok(learning_policies))');
      const conkey = await client.query<{ conkey: number[] }>(
        "select conkey from pg_constraint where conrelid = 'pilot.learning_policies'::regclass and conname = 'whole_row_check'",
      );
      expect(conkey.rows[0].conkey).toEqual([0]);
      const lines: string[] = [];
      await applyRunner(client, migrationSql, { log: (line) => lines.push(line) });
      expect(lines).toEqual([
        `kind checks evaluated, each admits ${FOUR_WORDS.join(', ')}: ${KIND_CHECK}`,
        'WARN not evaluated, they read policy_kind with other columns or the whole row: whole_row_check',
      ]);
      // The WARN is the signal: this check does refuse the new kind on a real insert.
      expect(await admits(client, NEW_KIND)).toBe(false);
    } finally {
      await client.end();
    }
  });

  test('a NOT VALID check that admits the four kinds is validated in place, never replaced', async () => {
    const client = await freshDatabase('gap_kind_not_valid_four');
    try {
      await setKindCheck(client, `policy_kind in (${FOUR})`, true);
      await policy(client, { kind: 'pattern_formation' });
      const before = await kindCheck(client);
      const rows = await stored(client);
      expect(before).toMatchObject({ validated: false, words: FOUR_WORDS });
      await applyRunner(client, migrationSql);
      expect(await kindCheck(client)).toEqual({ ...before, definition: before?.definition.replace(/ NOT VALID$/, ''), validated: true });
      expect(await stored(client)).toEqual(rows);
      expect(await admits(client, NEW_KIND)).toBe(true);
      expect(await admits(client, 'something_else')).toBe(false);
    } finally {
      await client.end();
    }
  });

  test('a later five-kind check left NOT VALID keeps its fifth kind: validated, not narrowed (Claude R3, ChatGPT F2)', async () => {
    const client = await freshDatabase('gap_kind_not_valid_five');
    try {
      await setKindCheck(client, `policy_kind in (${FOUR}, 'later_kind')`, true);
      await policy(client, { kind: 'later_kind' });
      const before = await kindCheck(client);
      const rows = await stored(client);
      await applyRunner(client, migrationSql);
      expect(await kindCheck(client)).toEqual({ ...before, definition: before?.definition.replace(/ NOT VALID$/, ''), validated: true });
      expect((await kindCheck(client))?.words).toEqual([...FOUR_WORDS, 'later_kind'].sort());
      expect(await stored(client)).toEqual(rows);
      expect(await admits(client, 'later_kind')).toBe(true);
      expect(await admits(client, NEW_KIND)).toBe(true);
      expect(await admits(client, 'something_else')).toBe(false);
    } finally {
      await client.end();
    }
  });

  test('a NOT VALID wider check that a stored row breaks is refused at VALIDATE, and nothing changes', async () => {
    const client = await freshDatabase('gap_kind_not_valid_broken');
    try {
      await setKindCheck(client, null);
      await policy(client, { kind: 'old_kind' });
      await setKindCheck(client, `policy_kind in (${FOUR}, 'later_kind')`, true);
      const before = { check: await kindCheck(client), checks: await checks(client), rows: await stored(client) };
      await expect(applyRunner(client, migrationSql)).rejects.toMatchObject({ code: '23514', constraint: KIND_CHECK });
      expect({ check: await kindCheck(client), checks: await checks(client), rows: await stored(client) }).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('a check that reads policy_kind with other columns is named as not evaluated, and does not stop the runner', async () => {
    const client = await freshDatabase('gap_kind_other_rule');
    try {
      await client.query(
        `alter table pilot.learning_policies add constraint gap_parameters_check
           check (policy_kind <> 'gap_outcome_verdict' or parameters ? 'version')`,
      );
      const lines: string[] = [];
      const log = (line: string) => lines.push(line);
      // A re-run, from the four-kind check in place ...
      const inPlace = await kindCheck(client);
      await applyRunner(client, migrationSql, { log });
      expect(await kindCheck(client)).toEqual(inPlace);
      // ... and a first apply, from the three-kind check.
      await restoreThreeKinds(client);
      await applyRunner(client, migrationSql, { log });
      const evaluated = `kind checks evaluated, each admits ${[...FOUR_WORDS].join(', ')}: ${KIND_CHECK}`;
      const warn = 'WARN not evaluated, they read policy_kind with other columns or the whole row: gap_parameters_check';
      expect(lines).toEqual([evaluated, warn, evaluated, warn]);
      expect((await kindCheck(client))?.words).toEqual(FOUR_WORDS);
      expect(Object.keys(await checks(client))).toContain('gap_parameters_check');
    } finally {
      await client.end();
    }
  });

  test('a first apply that meets a reader gives up at the lock timeout, changes nothing, and a retry applies', async () => {
    const client = await freshDatabase('gap_kind_contention');
    const reader = await connect('gap_kind_contention');
    try {
      await restoreThreeKinds(client);
      await policy(client, { kind: 'pattern_formation' });
      const before = { check: await kindCheck(client), checks: await checks(client), rows: await stored(client) };
      await reader.query('begin');
      await reader.query('select count(*) from pilot.learning_policies');
      const started = Date.now();
      await expect(applyRunner(client, migrationSql)).rejects.toMatchObject({ code: '55P03' });
      const waited = Date.now() - started;
      expect(waited).toBeGreaterThanOrEqual(9_000);
      expect(waited).toBeLessThan(30_000);
      await reader.query('rollback');
      expect({ check: await kindCheck(client), checks: await checks(client), rows: await stored(client) }).toEqual(before);
      await applyRunner(client, migrationSql);
      expect((await kindCheck(client))?.words).toEqual(FOUR_WORDS);
      expect(await stored(client)).toEqual(before.rows);
    } finally {
      await reader.end();
      await client.end();
    }
  });

  const READ = 'select count(*) from pilot.learning_policies';
  const HOLD_SHARE_UPDATE = 'lock table pilot.learning_policies in share update exclusive mode';
  test.each([
    // Someone widened the check to a fifth kind, NOT VALID: replacing it now would narrow it (R3).
    ['the three kinds; meanwhile a five-kind NOT VALID check', THREE, false, READ, 'AccessExclusiveLock', `${FOUR}, 'later_kind'`, true,
      /^LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_CHANGED: pilot_learning_policies_kind_check was original and is now CHECK .*'later_kind'::text\]\)\)\) NOT VALID, run it again$/],
    // Someone put the four kinds in place: nothing is left to do.
    ['the three kinds; meanwhile the four-kind check, validated', THREE, false, READ, 'AccessExclusiveLock', FOUR, false, null],
    // The file means to validate a NOT VALID four-kind check; someone narrows it meanwhile.
    ['four kinds NOT VALID; meanwhile a narrower check', FOUR, true, HOLD_SHARE_UPDATE, 'ShareUpdateExclusiveLock',
      "'pattern_formation', 'athlete_lesson'", false,
      /^LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_CHANGED: pilot_learning_policies_kind_check was not_validated and is now CHECK \(\(policy_kind = ANY \(ARRAY\['pattern_formation'::text, 'athlete_lesson'::text\]\)\)\), run it again$/],
  ] as [string, string, boolean, string, string, string, boolean, RegExp | null][])(
    'the check is read again once the file holds its lock: from %s put in place, the change stands',
    async (_label, startKinds, startNotValid, hold, waitMode, kinds, notValid, raises) => {
      const name = `gap_kind_changed_${(changedRun += 1)}`;
      const client = await freshDatabase(name);
      const other = await connect(name);
      const watcher = await connect(name);
      try {
        await setKindCheck(client, `policy_kind in (${startKinds})`, startNotValid);
        await policy(client, { kind: 'pattern_formation' });
        const rows = await stored(client);
        await other.query('begin');
        await other.query(hold);
        const applying = applyRunner(client, migrationSql).then(() => null, (error: Error) => error);
        // Wait until the file has read the check and is queued for its lock.
        let queued = false;
        for (let i = 0; i < 80 && !queued; i += 1) {
          const waiting = await watcher.query(
            `select count(*)::int as n from pg_locks
              where relation = 'pilot.learning_policies'::regclass and mode = $1 and not granted`,
            [waitMode],
          );
          queued = waiting.rows[0].n === 1;
          if (!queued) await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(queued).toBe(true);
        // The other session already holds a lock on the table, so Postgres lets it ahead of the
        // queued file: it changes the check and commits before the file gets its lock.
        await other.query(
          `alter table pilot.learning_policies drop constraint ${KIND_CHECK},
             add constraint ${KIND_CHECK} check (policy_kind in (${kinds}))${notValid ? ' not valid' : ''}`,
        );
        await other.query('commit');
        const changed = await kindCheck(other);
        const error = await applying;
        if (raises) expect(error?.message).toMatch(raises);
        else expect(error).toBeNull();
        expect(await kindCheck(client)).toEqual(changed);
        expect(await stored(client)).toEqual(rows);
      } finally {
        await watcher.end();
        await other.end();
        await client.end();
      }
    },
  );

  test('the runner bounds the lock wait at 10 s and the whole apply at 30 s, for its transaction only', async () => {
    const client = await freshDatabase('gap_kind_budget');
    try {
      await applyRunner(client, `do $budget$ begin
        if current_setting('lock_timeout') <> '10s' or current_setting('statement_timeout') <> '30s' then
          raise exception 'NO_BUDGET lock_timeout % statement_timeout %', current_setting('lock_timeout'), current_setting('statement_timeout');
        end if;
      end $budget$`);
      const after = await client.query("select current_setting('lock_timeout') as lock, current_setting('statement_timeout') as statement");
      expect(after.rows[0]).toEqual({ lock: '0', statement: '0' });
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
    const code = migrationSql.replace(/--.*$/gm, '').replace(/share update exclusive mode/gi, '');
    expect(code).not.toMatch(/\b(truncate|delete|update|insert|grant|revoke)\b/i);
    expect(code).not.toMatch(/\b(begin|commit)\s*;/i);
    expect([...code.matchAll(/\bdrop\b[^;]*/gi)].map((m) => m[0].replace(/\s+/g, ' ')))
      .toEqual([`drop constraint if exists ${KIND_CHECK}`]);
    const tables = new Set([...code.matchAll(/(?:alter|lock) table\s+(pilot\.[a-z_]+)/gi)].map((m) => m[1]));
    expect([...tables]).toEqual(['pilot.learning_policies']);
  });
});
