// Real PostgreSQL-backed test for the R8 rights apply
// (OD-2026-11-29-002 Q4; OD-2026-11-29-004; Q-R8-2 A and Q-R8-3 A on #2285).
//
// The plan reads the platform shelf and the apply writes it in one locked
// transaction with the screen's own event, so only a real schema -- the
// source-rights migration, the platform organization, the events table -- can
// say whether a dry run writes nothing, an apply sets exactly the planned rows,
// a rerun reads complete, and a conflict or a stale fingerprint refuses before
// any write. The rights list is the real, pinned R8P table 1; the shelf holds a
// handful of its ids, so the rest read `missing`, as staging may.
//
// Spins up the disposable, local-only embedded Postgres the other library
// suites use (scripts/test-embedded-pg-server.mjs). It NEVER connects to
// production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

import { Client } from 'pg';

import type { RuledRight } from './libraryRightsApply';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-library-rights-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const TEST_DB_NAME = 'ppbf_test_library_rights';
const TARGET = `localhost/${TEST_DB_NAME}`;

const PLATFORM = '__platform__';
const GYM_ID = 'org-rights-gym';
const OWNER_ACCOUNT = 'acct-rights-owner';
const FLAG_OWNER_ACCOUNT = 'acct-rights-flag-owner';
const GYM_ADMIN_ACCOUNT = 'acct-rights-gym-admin';

const SCHEMA_FILES = [
  'pilot_slice_postgres.sql',
  'pilot_slice_postgres_data_retention_deletion_migration.sql',
  'pilot_slice_postgres_shadow_runtime_migration.sql',
  'pilot_slice_postgres_shadow_evidence_migration.sql',
  'pilot_slice_postgres_shadow_chunk_embedding_migration.sql',
  'pilot_slice_postgres_retraction_surveillance_migration.sql',
  'pilot_slice_postgres_platform_library_scope_migration.sql',
  'pilot_slice_postgres_source_rights_migration.sql',
];

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let rights: typeof import('./libraryRightsApply');
let list: RuledRight[];
let openId: string;
let excerptId: string;
let unknownId: string;
let archivedId: string;
let conflictId: string;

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

async function rawQuery<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await client.connect();
  try {
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}

async function insertSource(sourceId: string, organizationId: string, rightsStatus = 'unknown', extra: { status?: string; copiedFrom?: string } = {}) {
  await rawQuery(
    `insert into pilot.shadow_library_sources (source_id, organization_id, title, source_type, authority_tier, status, metadata, rights_status)
     values ($1, $2, $3, 'peer_reviewed', 3, $4, $5::jsonb, $6)`,
    [
      sourceId,
      organizationId,
      `Rights test ${sourceId}`,
      extra.status ?? 'active',
      JSON.stringify(extra.copiedFrom ? { copied_from_source_id: extra.copiedFrom, copied_for_scope: 'test' } : {}),
      rightsStatus,
    ],
  );
}

async function rightsOf(sourceId: string): Promise<string> {
  const [row] = await rawQuery<{ rights_status: string }>('select rights_status from pilot.shadow_library_sources where source_id = $1', [sourceId]);
  return row.rights_status;
}

async function rightsEvents(): Promise<Array<{ entity_id: string; payload: Record<string, unknown> }>> {
  return rawQuery(
    `select entity_id, payload from pilot.shadow_events
      where event_name = 'SHADOW_LIBRARY_SOURCE_RIGHTS_SET' order by entity_id`,
  );
}

async function run(options: { apply?: boolean; confirm?: string; expectedFingerprint?: string; actorAccountId?: string; allowMissing?: boolean; organizationId?: string } = {}) {
  const lines: string[] = [];
  const outcome = await rights
    .runRightsApply({
      target: TARGET,
      organizationId: options.organizationId ?? PLATFORM,
      actorAccountId: options.actorAccountId ?? OWNER_ACCOUNT,
      inputs: INPUTS(),
      // The shelf here holds a handful of the 980 ids, as staging may; one test turns this off.
      allowMissing: options.allowMissing ?? true,
      apply: options.apply ?? false,
      confirm: options.confirm,
      expectedFingerprint: options.expectedFingerprint,
      log: (line) => lines.push(line),
    })
    .then((result) => ({ result, error: null as Error | null }), (error: Error) => ({ result: null, error }));
  return { ...outcome, log: lines.join('\n') };
}

const INPUTS = () => ({
  rightsListFile: path.join(REPO_ROOT, rights.RIGHTS_LIST_FILE),
  federalWorksFile: path.join(REPO_ROOT, rights.FEDERAL_WORKS_FILE),
});

const row = (plan: { rows: Array<{ sourceId: string }> }, id: string) => plan.rows.find((candidate) => candidate.sourceId === id);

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

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  const migrate = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await migrate.connect();
  for (const file of SCHEMA_FILES) {
    await migrate.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
  }
  await migrate.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active') on conflict do nothing`,
    [GYM_ID],
  );
  await migrate.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'platform_owner', $2, 'microsoft')`,
    [OWNER_ACCOUNT, GYM_ID],
  );
  // The platform owner by flag, with a role that is not a reviewer role.
  await migrate.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, is_platform_owner) values ($1, 'coach', $2, 'microsoft', true)`,
    [FLAG_OWNER_ACCOUNT, GYM_ID],
  );
  await migrate.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'organization_admin', $2, 'microsoft')`,
    [GYM_ADMIN_ACCOUNT, GYM_ID],
  );
  await migrate.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role) values ($1, $2, 'organization_admin')`,
    [GYM_ADMIN_ACCOUNT, GYM_ID],
  );
  await migrate.end();

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  rights = await import('./libraryRightsApply');
  list = rights.loadRuledRightsList(INPUTS());

  const ofTarget = (target: string, skip = 0) => list.filter((entry) => entry.target === target && entry.basis === 'r8p')[skip].sourceId;
  openId = ofTarget('open_licence');
  excerptId = ofTarget('licensed_excerpt_only');
  unknownId = ofTarget('unknown');
  archivedId = ofTarget('open_licence', 1);
  conflictId = ofTarget('licensed_excerpt_only', 1);
  await insertSource(openId, PLATFORM);
  await insertSource(excerptId, PLATFORM);
  await insertSource(unknownId, PLATFORM);
  await insertSource(archivedId, PLATFORM, 'unknown', { status: 'archived' });
  // A copy on the platform shelf takes its original's class; one in a gym is counted only.
  await insertSource('src_copy_on_platform', PLATFORM, 'unknown', { copiedFrom: openId });
  await insertSource('src_copy_in_gym', GYM_ID, 'unknown', { copiedFrom: excerptId });
});

afterAll(async () => {
  const { closePool } = await import('./db');
  await closePool();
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
});

describe('R8 rights apply (real database)', () => {
  test('the platform owner by flag alone, with a non-reviewer role, is refused', async () => {
    const { error } = await run({ actorAccountId: FLAG_OWNER_ACCOUNT });
    expect(error?.message).toMatch(/^ACTOR_NOT_REVIEWER/);
  });

  test("a gym's shelf is refused: by the actor gate for the platform owner, and by the platform-owner rule for a gym admin", async () => {
    const owner = await run({ organizationId: GYM_ID });
    expect(owner.error?.message).toMatch(/^CONTENT_IMPORT_ACTOR_PLATFORM_OWNER/);
    const gymAdmin = await run({ organizationId: GYM_ID, actorAccountId: GYM_ADMIN_ACCOUNT });
    expect(gymAdmin.error?.message).toMatch(/^NOT_PLATFORM_SHELF/);
    expect(await rightsOf('src_copy_in_gym')).toBe('unknown');
  });

  test('a dry run reads inside a READ ONLY transaction: Postgres refuses a write there (25006)', async () => {
    const attempt = rights.withReadOnly((client) => client.query(
      `insert into pilot.shadow_library_sources (source_id, organization_id, title, source_type, authority_tier) values ('src_ro_probe', $1, 't', 'peer_reviewed', 3)`,
      [PLATFORM],
    ));
    await expect(attempt).rejects.toMatchObject({ code: '25006' });
    expect(await rawQuery(`select 1 from pilot.shadow_library_sources where source_id = 'src_ro_probe'`)).toEqual([]);
    // The pooled connection is usable afterwards.
    await expect(rights.withReadOnly((client) => client.query('select 1'))).resolves.toBeTruthy();
  });

  test('a dry run plans every listed id, writes nothing, and prints ids but no title', async () => {
    const { result, error, log } = await run();
    expect(error).toBeNull();
    const plan = result!.plan;
    expect(plan.blocked).toBe(false);
    expect(row(plan, openId)).toMatchObject({ status: 'set', current: 'unknown', target: 'open_licence' });
    expect(row(plan, excerptId)).toMatchObject({ status: 'set', target: 'licensed_excerpt_only' });
    expect(row(plan, unknownId)).toMatchObject({ status: 'stays-unknown' });
    expect(row(plan, archivedId)).toMatchObject({ status: 'set', sourceStatus: 'archived' });
    expect(row(plan, 'src_copy_on_platform')).toMatchObject({ status: 'set', copyOf: openId, target: 'open_licence' });
    expect(row(plan, 'src_copy_in_gym')).toBeUndefined();
    expect(rights.countRightsPlan(plan)).toMatchObject({
      listed: 980,
      set_open_licence: 3,
      set_licensed_excerpt_only: 1,
      stays_unknown: 1,
      conflict: 0,
      missing: 976,
      found_archived: 1,
      copies_on_platform: 1,
      copies_elsewhere_counted_only: 1,
    });
    expect(log).toMatch(/plan_fingerprint: sha256:[0-9a-f]{64}/);
    expect(log).toContain('"event":"library_rights.dry-run"');
    expect(log).not.toContain('Rights test');
    expect(await rightsOf(openId)).toBe('unknown');
    expect(await rightsEvents()).toEqual([]);
  });

  test('without allowMissing, a listed id the shelf lacks blocks the plan and the apply (production)', async () => {
    const dry = await run({ allowMissing: false });
    expect(dry.result!.plan.blocked).toBe(true);
    expect(dry.log).toContain('allow_missing: false');
    const refused = await run({ allowMissing: false, apply: true, confirm: rights.CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint });
    expect(refused.error?.message).toMatch(/^PLAN_BLOCKED/);
    expect(await rightsOf(openId)).toBe('unknown');
    // The same shelf with missing rows allowed is a different plan, so its fingerprint differs.
    const allowed = await run({ allowMissing: true });
    expect(allowed.result!.plan.fingerprint).not.toBe(dry.result!.plan.fingerprint);
  });

  test('an apply with a stale fingerprint is refused before any write', async () => {
    const { error } = await run({ apply: true, confirm: rights.CONFIRM_PHRASE, expectedFingerprint: `sha256:${'0'.repeat(64)}` });
    expect(error?.message).toMatch(/^PLAN_FINGERPRINT_MISMATCH/);
    expect(await rightsOf(openId)).toBe('unknown');
    expect(await rightsEvents()).toEqual([]);
  });

  test('the apply locks every planned row: a row it plans but does not write, held elsewhere, makes it time out with nothing written', async () => {
    const dry = await run();
    const holder = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
    await holder.connect();
    try {
      await holder.query('begin');
      // unknownId reads stays-unknown: planned, never written. Only the plan's own lock waits on it.
      await holder.query('select 1 from pilot.shadow_library_sources where source_id = $1 for update', [unknownId]);
      const timedOut = await run({ apply: true, confirm: rights.CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint });
      expect(timedOut.error?.message).toMatch(/lock timeout/);
    } finally {
      await holder.query('rollback');
      await holder.end();
    }
    expect(await rightsOf(openId)).toBe('unknown');
    expect(await rightsEvents()).toEqual([]);
  }, 60_000);

  test('a write that fails part way rolls back every earlier write and its event (one transaction)', async () => {
    const dry = await run();
    // The platform copy is the last row the apply writes (listed rows first, then copies).
    await rawQuery(`create or replace function pg_temp_r8_stop() returns trigger language plpgsql as $f$
      begin raise exception 'R8_TEST_STOP'; end $f$`);
    await rawQuery(`create trigger r8_test_stop before update on pilot.shadow_library_sources
      for each row when (new.source_id = 'src_copy_on_platform') execute function pg_temp_r8_stop()`);
    try {
      const failed = await run({ apply: true, confirm: rights.CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint });
      expect(failed.error?.message).toMatch(/R8_TEST_STOP/);
    } finally {
      await rawQuery('drop trigger r8_test_stop on pilot.shadow_library_sources');
      await rawQuery('drop function pg_temp_r8_stop()');
    }
    for (const id of [openId, excerptId, archivedId, 'src_copy_on_platform']) expect(await rightsOf(id)).toBe('unknown');
    expect(await rightsEvents()).toEqual([]);
  });

  test('a copy that appears during the apply fails the postcondition, and everything rolls back', async () => {
    const dry = await run();
    // When openId is written, a new platform copy of it appears, still unknown.
    await rawQuery(`create or replace function pg_temp_r8_copy() returns trigger language plpgsql as $f$
      begin
        insert into pilot.shadow_library_sources (source_id, organization_id, title, source_type, authority_tier, metadata)
        values ('src_copy_late', '${PLATFORM}', 'Rights test late copy', 'peer_reviewed', 3,
                jsonb_build_object('copied_from_source_id', new.source_id));
        return new;
      end $f$`);
    await rawQuery(`create trigger r8_test_copy after update on pilot.shadow_library_sources
      for each row when (new.source_id = '${openId}') execute function pg_temp_r8_copy()`);
    try {
      const failed = await run({ apply: true, confirm: rights.CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint });
      expect(failed.error?.message).toMatch(/^POSTCONDITION_FAILED/);
    } finally {
      await rawQuery('drop trigger r8_test_copy on pilot.shadow_library_sources');
      await rawQuery('drop function pg_temp_r8_copy()');
    }
    expect(await rawQuery(`select 1 from pilot.shadow_library_sources where source_id = 'src_copy_late'`)).toEqual([]);
    expect(await rightsOf(openId)).toBe('unknown');
    expect(await rightsEvents()).toEqual([]);
  });

  test('a copy written from another connection during the apply waits for its commit, so it takes the class written (Codex P2 on #2287)', async () => {
    const dry = await run();
    // Hold the apply open after its last write, so the copy is certainly sent while it runs.
    await rawQuery(`create or replace function pg_temp_r8_hold() returns trigger language plpgsql as $f$
      begin perform pg_sleep(1); return new; end $f$`);
    await rawQuery(`create trigger r8_test_hold after update on pilot.shadow_library_sources
      for each row when (new.source_id = 'src_copy_on_platform') execute function pg_temp_r8_hold()`);
    const copier = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
    await copier.connect();
    const order: string[] = [];
    const pending: { copy?: Promise<unknown> } = {};
    try {
      const applied = await rights.runRightsApply({
        target: TARGET, organizationId: PLATFORM, actorAccountId: OWNER_ACCOUNT, inputs: INPUTS(), allowMissing: true,
        apply: true, confirm: rights.CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint,
        log: (line) => {
          // Inside the apply's transaction, once its plan is read: a copy of openId, made the way
          // pilot-rescope-library-baseline.mjs makes one (its class read from the original, no lock taken).
          if (pending.copy || !line.startsWith('plan_fingerprint:')) return;
          pending.copy = copier.query(
            `insert into pilot.shadow_library_sources (source_id, organization_id, title, source_type, authority_tier, metadata, rights_status)
             select 'src_copy_racing', organization_id, title, source_type, authority_tier,
                    jsonb_build_object('copied_from_source_id', source_id), rights_status
               from pilot.shadow_library_sources where source_id = $1`,
            [openId],
          ).then(() => order.push('copy'));
        },
      }).then(() => order.push('apply'));
      expect(applied).toBeTruthy();
      await pending.copy;
      // The copy waited for the apply's commit, and so read the class it wrote.
      expect(order).toEqual(['apply', 'copy']);
      expect(await rightsOf('src_copy_racing')).toBe('open_licence');
      expect(await rightsOf(openId)).toBe('open_licence');
    } finally {
      await pending.copy?.catch(() => undefined);
      await copier.end();
      await rawQuery('drop trigger r8_test_hold on pilot.shadow_library_sources');
      await rawQuery('drop function pg_temp_r8_hold()');
      // Back to the shelf the next test starts from.
      await rawQuery(`delete from pilot.shadow_library_sources where source_id = 'src_copy_racing'`);
      await rawQuery(`update pilot.shadow_library_sources set rights_status = 'unknown' where source_id = any($1)`, [[openId, excerptId, archivedId, 'src_copy_on_platform']]);
      await rawQuery(`delete from pilot.shadow_events where event_name = 'SHADOW_LIBRARY_SOURCE_RIGHTS_SET'`);
    }
  }, 60_000);

  test('an apply on the reviewed fingerprint sets exactly the planned rows, with one event each; a rerun reads complete', async () => {
    const dry = await run();
    const applied = await run({ apply: true, confirm: rights.CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint });
    expect(applied.error).toBeNull();
    expect(applied.result!.written).toBe(4);
    expect(applied.log).toContain('"event":"library_rights.applied"');
    expect(await rightsOf(openId)).toBe('open_licence');
    expect(await rightsOf(excerptId)).toBe('licensed_excerpt_only');
    expect(await rightsOf(unknownId)).toBe('unknown');
    expect(await rightsOf(archivedId)).toBe('open_licence');
    expect(await rightsOf('src_copy_on_platform')).toBe('open_licence');
    expect(await rightsOf('src_copy_in_gym')).toBe('unknown');
    const events = await rightsEvents();
    expect(events.map((event) => event.entity_id).sort()).toEqual([archivedId, excerptId, openId, 'src_copy_on_platform'].sort());
    expect(events.find((event) => event.entity_id === openId)!.payload).toMatchObject({
      rights_status_before: 'unknown', rights_status: 'open_licence', via: 'library_rights_apply', basis: 'r8p',
    });

    const rerun = await run();
    expect(rights.countRightsPlan(rerun.result!.plan)).toMatchObject({ set_open_licence: 0, set_licensed_excerpt_only: 0, complete: 4, stays_unknown: 1 });
    // Applying the rerun's plan writes nothing more.
    const again = await run({ apply: true, confirm: rights.CONFIRM_PHRASE, expectedFingerprint: rerun.result!.plan.fingerprint });
    expect(again.result!.written).toBe(0);
    expect(await rightsEvents()).toHaveLength(4);
  });

  test("a value someone set that differs from the ruled class is a conflict that blocks; a person's call is never overwritten", async () => {
    // Three ways: a listed row marked other than its class; a row ruled unknown that a
    // person marked open_licence; a platform copy marked other than its original's class.
    await insertSource(conflictId, PLATFORM, 'open_licence');
    await rawQuery(`update pilot.shadow_library_sources set rights_status = 'open_licence' where source_id = $1`, [unknownId]);
    await insertSource('src_copy_marked', PLATFORM, 'open_licence', { copiedFrom: excerptId });
    try {
      const dry = await run();
      expect(dry.result!.plan.blocked).toBe(true);
      expect(row(dry.result!.plan, conflictId)).toMatchObject({ status: 'conflict', current: 'open_licence', target: 'licensed_excerpt_only' });
      expect(row(dry.result!.plan, unknownId)).toMatchObject({ status: 'conflict', current: 'open_licence', target: 'unknown' });
      expect(row(dry.result!.plan, 'src_copy_marked')).toMatchObject({ status: 'conflict', copyOf: excerptId, target: 'licensed_excerpt_only' });
      expect(rights.countRightsPlan(dry.result!.plan).conflict).toBe(3);
      const refused = await run({ apply: true, confirm: rights.CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint });
      expect(refused.error?.message).toMatch(/^PLAN_BLOCKED/);
      for (const id of [conflictId, unknownId, 'src_copy_marked']) expect(await rightsOf(id)).toBe('open_licence');
    } finally {
      await rawQuery('delete from pilot.shadow_library_sources where source_id = any($1)', [[conflictId, 'src_copy_marked']]);
      await rawQuery(`update pilot.shadow_library_sources set rights_status = 'unknown' where source_id = $1`, [unknownId]);
    }
  });

  test('a change after the dry run that leaves the plan unblocked still changes the fingerprint, so the apply refuses on it', async () => {
    const dry = await run();
    expect(dry.result!.plan.blocked).toBe(false);
    // A new platform copy, unknown: the plan would now set it too. Not a conflict, so only the fingerprint can refuse.
    await insertSource('src_copy_new', PLATFORM, 'unknown', { copiedFrom: excerptId });
    try {
      const refused = await run({ apply: true, confirm: rights.CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint });
      expect(refused.error?.message).toMatch(/^PLAN_FINGERPRINT_MISMATCH/);
      expect(await rightsOf('src_copy_new')).toBe('unknown');
    } finally {
      await rawQuery(`delete from pilot.shadow_library_sources where source_id = 'src_copy_new'`);
    }
  });
});
