// Real PostgreSQL-backed test for the R8 source registration (lane R8, R8-2;
// Q-R8PV-1 A, Q-R8-4 A on #2285; Codex finding 3 on #2285).
//
// The plan checks the shelf for each fixed id and for the screen's own
// publication duplicates, and the apply inserts the 85 in one locked
// transaction with the screen's event, so only a real schema -- the
// source-rights migration, the (organization_id, url) key, the platform
// organization, the events table -- can say whether a dry run writes nothing,
// an apply registers exactly the 85 with their fields, a rerun reads complete,
// and a collision (by DOI, by PMID alone, by URL, or by id) refuses before any
// write. The list is the real, pinned R8P table 4.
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

import type { Registration } from './libraryR8Registration';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-library-register-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const TEST_DB_NAME = 'ppbf_test_library_register';
const TARGET = `localhost/${TEST_DB_NAME}`;

const PLATFORM = '__platform__';
const GYM_ID = 'org-register-gym';
const OWNER_ACCOUNT = 'acct-register-owner';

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
let reg: typeof import('./libraryR8Registration');
let list: Registration[];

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

async function insertSource(sourceId: string, organizationId: string, extra: { url?: string; metadata?: Record<string, string> } = {}) {
  await rawQuery(
    `insert into pilot.shadow_library_sources (source_id, organization_id, title, source_type, authority_tier, url, metadata)
     values ($1, $2, 'Register test held source', 'peer_reviewed', 3, $3, $4::jsonb)`,
    [sourceId, organizationId, extra.url ?? null, JSON.stringify(extra.metadata ?? {})],
  );
}

async function registeredCount(): Promise<number> {
  const [row] = await rawQuery<{ n: string }>(`select count(*)::text as n from pilot.shadow_library_sources where source_id like 'source\\_r8\\_%'`);
  return Number(row.n);
}

async function createdEvents(): Promise<Array<{ entity_id: string; payload: Record<string, unknown> }>> {
  return rawQuery(`select entity_id, payload from pilot.shadow_events where event_name = 'SHADOW_LIBRARY_SOURCE_CREATED' and entity_id like 'source\\_r8\\_%'`);
}

async function run(options: { apply?: boolean; confirm?: string; expectedFingerprint?: string; organizationId?: string } = {}) {
  const lines: string[] = [];
  const outcome = await reg
    .runRegistration({
      target: TARGET,
      organizationId: options.organizationId ?? PLATFORM,
      actorAccountId: OWNER_ACCOUNT,
      registerListFile: path.join(REPO_ROOT, reg.REGISTER_LIST_FILE),
      apply: options.apply ?? false,
      confirm: options.confirm,
      expectedFingerprint: options.expectedFingerprint,
      log: (line) => lines.push(line),
    })
    .then((result) => ({ result, error: null as Error | null }), (error: Error) => ({ result: null, error }));
  return { ...outcome, log: lines.join('\n') };
}

const byKey = (plan: { rows: Array<{ sourceKey: string }> }, key: string) => plan.rows.find((row) => row.sourceKey === key);
const entry = (key: string) => list.find((candidate) => candidate.sourceKey === key) as Registration;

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
  await migrate.end();

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  reg = await import('./libraryR8Registration');
  list = reg.loadRegistrations(path.join(REPO_ROOT, reg.REGISTER_LIST_FILE));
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

describe('R8 source registration (real database)', () => {
  test("a gym's shelf is refused for the platform owner", async () => {
    const { error } = await run({ organizationId: GYM_ID });
    expect(error?.message).toMatch(/^CONTENT_IMPORT_ACTOR_PLATFORM_OWNER/);
  });

  test('a dry run on a shelf without them plans all 85 as new, 27 / 9 / 49, writes nothing, and logs no title', async () => {
    const { result, error, log } = await run();
    expect(error).toBeNull();
    expect(result!.plan.blocked).toBe(false);
    expect(reg.countRegistrationPlan(result!.plan)).toEqual({
      listed: 85, new_open_licence: 27, new_licensed_excerpt_only: 9, new_unknown: 49, complete: 0, on_the_shelf: 0, shelf_rights_set: 0,
      conflict: 0, no_identifier_checked_by_a_person: 3, copies_elsewhere_counted_only: 0,
    });
    expect(log).toContain('(no identifier: checked by a person)');
    expect(log).toContain('"event":"library_register.dry-run"');
    for (const registration of list) expect(log).not.toContain(registration.title);
    expect(await registeredCount()).toBe(0);
  });

  test('a shelf source holding only the PMID of a paper this run would register is a conflict that blocks (Codex finding 3)', async () => {
    const paper = list.find((candidate) => candidate.metadata.doi && candidate.metadata.pmid) as Registration;
    await insertSource('src_held_pmid_only', PLATFORM, { metadata: { identifier_kind: 'pmid', identifier: paper.metadata.pmid } });
    try {
      const dry = await run();
      expect(dry.result!.plan.blocked).toBe(true);
      expect(byKey(dry.result!.plan, paper.sourceKey)).toMatchObject({ status: 'conflict', conflict: expect.stringContaining('src_held_pmid_only') });
      const refused = await run({ apply: true, confirm: reg.REGISTER_CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint });
      expect(refused.error?.message).toMatch(/^PLAN_BLOCKED/);
      expect(await registeredCount()).toBe(0);
    } finally {
      await rawQuery(`delete from pilot.shadow_library_sources where source_id = 'src_held_pmid_only'`);
    }
  });

  test('a shelf source holding the paper\'s DOI only in its URL is that paper on the shelf (R8-5); a source holding a fixed id with other fields is a conflict', async () => {
    const paper = list.find((candidate) => candidate.url !== null && candidate.metadata.doi) as Registration;
    await insertSource('src_held_url', PLATFORM, { url: paper.url as string });
    const other = entry('EXT-PA-58-21');
    await insertSource(other.sourceId, PLATFORM);
    try {
      const dry = await run();
      expect(byKey(dry.result!.plan, paper.sourceKey)).toMatchObject({ status: 'on_shelf', conflict: null, heldAs: { sourceId: 'src_held_url', rights: 'unknown' } });
      expect(byKey(dry.result!.plan, other.sourceKey)).toMatchObject({ status: 'conflict', conflict: expect.stringMatching(/^this id is held with other title, source_type, authority_tier, .*metadata\.registered_by/) });
      expect(reg.countRegistrationPlan(dry.result!.plan)).toMatchObject({ conflict: 1, on_the_shelf: 1 });
    } finally {
      await rawQuery('delete from pilot.shadow_library_sources where source_id = any($1)', [['src_held_url', other.sourceId]]);
    }
  });

  test('an apply with a stale fingerprint is refused before any write', async () => {
    const { error } = await run({ apply: true, confirm: reg.REGISTER_CONFIRM_PHRASE, expectedFingerprint: `sha256:${'0'.repeat(64)}` });
    expect(error?.message).toMatch(/^PLAN_FINGERPRINT_MISMATCH/);
    expect(await registeredCount()).toBe(0);
  });

  test("the apply takes the screen's per-publication lock: a registration of the same paper in progress elsewhere makes it time out with nothing written", async () => {
    const dry = await run();
    const paper = list.find((candidate) => candidate.metadata.doi) as Registration;
    const holder = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query("set local lock_timeout = '30s'");
      // The key createShadowLibrarySource locks while it registers a paper (shadowLibrary.ts).
      await holder.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`shadow_library_publication:${PLATFORM}:doi:${paper.metadata.doi}`]);
      const timedOut = await run({ apply: true, confirm: reg.REGISTER_CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint });
      expect(timedOut.error?.message).toMatch(/lock timeout/);
    } finally {
      await holder.query('rollback');
      await holder.end();
    }
    expect(await registeredCount()).toBe(0);
  }, 60_000);

  test('an insert that fails part way rolls back every earlier insert and its event (one transaction)', async () => {
    const dry = await run();
    const last = list[list.length - 1].sourceId;
    await rawQuery(`create or replace function pg_temp_r8_reg_stop() returns trigger language plpgsql as $f$
      begin raise exception 'R8_REGISTER_TEST_STOP'; end $f$`);
    await rawQuery(`create trigger r8_reg_test_stop before insert on pilot.shadow_library_sources
      for each row when (new.source_id = '${last}') execute function pg_temp_r8_reg_stop()`);
    try {
      const failed = await run({ apply: true, confirm: reg.REGISTER_CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint });
      expect(failed.error?.message).toMatch(/R8_REGISTER_TEST_STOP/);
    } finally {
      await rawQuery('drop trigger r8_reg_test_stop on pilot.shadow_library_sources');
      await rawQuery('drop function pg_temp_r8_reg_stop()');
    }
    expect(await registeredCount()).toBe(0);
    expect(await createdEvents()).toEqual([]);
  });

  test('an apply on the reviewed fingerprint registers the 85 with their fields and one event each; a rerun reads complete', async () => {
    const dry = await run();
    const applied = await run({ apply: true, confirm: reg.REGISTER_CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint });
    expect(applied.error).toBeNull();
    expect(applied.result!.written).toBe(85);
    expect(await registeredCount()).toBe(85);
    const rows = await rawQuery<{ source_id: string; organization_id: string; title: string; source_type: string; authority_tier: number;
      url: string | null; rights_status: string; status: string; approval_state: string; verification_state: string; metadata: Record<string, string>; created_by_account_id: string }>(
      `select source_id, organization_id, title, source_type, authority_tier, url, rights_status, status, approval_state, verification_state, metadata, created_by_account_id
         from pilot.shadow_library_sources where source_id like 'source\\_r8\\_%'`,
    );
    const byId = new Map(rows.map((row) => [row.source_id, row]));
    for (const registration of list) {
      const row = byId.get(registration.sourceId)!;
      expect({
        organization: row.organization_id, title: row.title, type: row.source_type, tier: Number(row.authority_tier),
        url: row.url, rights: row.rights_status, status: row.status, metadata: row.metadata, by: row.created_by_account_id,
      }).toEqual({
        organization: PLATFORM, title: registration.title, type: registration.sourceType, tier: registration.authorityTier,
        url: registration.url, rights: registration.rightsStatus, status: 'active', metadata: registration.metadata, by: OWNER_ACCOUNT,
      });
      // Review states at their defaults: pending review, as a screen registration.
      expect([row.approval_state, row.verification_state]).toEqual(['pending_review', 'unverified']);
    }
    const events = await createdEvents();
    expect(events).toHaveLength(85);
    // The screen's telemetry too, on the same transaction.
    const [telemetry] = await rawQuery<{ n: string }>(
      `select count(*)::text as n from pilot.shadow_telemetry_events where metric_name = 'shadow.library.source.create' and organization_id = $1`, [PLATFORM]);
    expect(Number(telemetry.n)).toBe(85);
    expect(events.find((event) => event.entity_id === entry('EXT-ACSM-2021').sourceId)!.payload).toMatchObject({
      source_type: 'clinical_guideline', authority_tier: 1, rights_status: 'unknown', via: 'library_r8_registration',
    });

    const rerun = await run();
    expect(reg.countRegistrationPlan(rerun.result!.plan)).toMatchObject({ complete: 85, conflict: 0, new_unknown: 0 });
    const again = await run({ apply: true, confirm: reg.REGISTER_CONFIRM_PHRASE, expectedFingerprint: rerun.result!.plan.fingerprint });
    expect(again.result!.written).toBe(0);
    expect(await createdEvents()).toHaveLength(85);
  });

  test("a registered source someone changed afterwards reads as a conflict, and the run won't touch it", async () => {
    const acsm = entry('EXT-ACSM-2021');
    await rawQuery(`update pilot.shadow_library_sources set authority_tier = 2 where source_id = $1`, [acsm.sourceId]);
    const dry = await run();
    expect(byKey(dry.result!.plan, acsm.sourceKey)).toMatchObject({ status: 'conflict', conflict: 'this id is held with other authority_tier' });
    expect(dry.result!.plan.blocked).toBe(true);
  });

  test('a registered source archived, or with an identifier it wrote removed or changed, is a conflict, not complete; review-state fields are not compared (Codex P2 on #2294)', async () => {
    const papers = list.filter((candidate) => candidate.metadata.doi && candidate.metadata.pmid && candidate.metadata.tier_basis);
    const [archived, noPmid, otherIdentifier, reviewed] = papers;
    // A registration-owned key the entry does not carry, gained afterwards.
    const gained = entry('EXT-PA-58-21');
    expect(gained.metadata.tier_basis).toBeUndefined();
    await rawQuery(`update pilot.shadow_library_sources set metadata = metadata || '{"tier_basis": "changed"}'::jsonb where source_id = $1`, [gained.sourceId]);
    await rawQuery(`update pilot.shadow_library_sources set status = 'archived' where source_id = $1`, [archived.sourceId]);
    await rawQuery(`update pilot.shadow_library_sources set metadata = metadata - 'pmid' where source_id = $1`, [noPmid.sourceId]);
    await rawQuery(`update pilot.shadow_library_sources set metadata = metadata || '{"identifier": "10.0000/other"}'::jsonb where source_id = $1`, [otherIdentifier.sourceId]);
    // A reviewer's call and a note of their own: review state, which the registration leaves alone.
    await rawQuery(`update pilot.shadow_library_sources set approval_state = 'approved', verification_state = 'verified',
      approved_by_account_id = $2, approved_at = now(), verified_by_account_id = $2, verified_at = now(),
      metadata = metadata || '{"reviewer_note": "checked"}'::jsonb where source_id = $1`, [reviewed.sourceId, OWNER_ACCOUNT]);
    const dry = await run();
    expect(byKey(dry.result!.plan, archived.sourceKey)).toMatchObject({ status: 'conflict', conflict: 'this id is held with other status' });
    expect(byKey(dry.result!.plan, noPmid.sourceKey)).toMatchObject({ status: 'conflict', conflict: 'this id is held with other metadata.pmid' });
    expect(byKey(dry.result!.plan, otherIdentifier.sourceKey)).toMatchObject({ status: 'conflict', conflict: 'this id is held with other metadata.identifier' });
    expect(byKey(dry.result!.plan, gained.sourceKey)).toMatchObject({ status: 'conflict', conflict: 'this id is held with other metadata.tier_basis' });
    expect(byKey(dry.result!.plan, reviewed.sourceKey)).toMatchObject({ status: 'complete', conflict: null });
    // ACSM (changed in the test above) and these four.
    expect(reg.countRegistrationPlan(dry.result!.plan)).toMatchObject({ complete: 80, conflict: 5 });
    // The log names fields only, never a value.
    expect(dry.log).not.toContain('10.0000/other');
    const refused = await run({ apply: true, confirm: reg.REGISTER_CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint });
    expect(refused.error?.message).toMatch(/^PLAN_BLOCKED/);
    const [still] = await rawQuery<{ status: string }>('select status from pilot.shadow_library_sources where source_id = $1', [archived.sourceId]);
    expect(still.status).toBe('archived');
  });
  // R8-5: production's shelf already held two of these papers under ids the
  // screen minted, and its register dry run (46726187044) blocked on them. A paper
  // the shelf holds by its DOI (or PMID, for a PMID-only paper) is on the shelf:
  // nothing is registered for it, it does not block, and the plan names the id it
  // is held as. Its rights stay as they are unless they are unknown and its R8
  // class is higher; then it, and any copy of it on the platform shelf, takes the
  // class, as the rights apply would (Q-R8-2 A; a gym's copy is counted only).
  describe('papers the shelf already holds (R8-5)', () => {
    const JSC = 'doi:10.1519/jsc.0000000000001075'; // R8 class unknown
    const SPM = 'doi:10.1007/s40279-021-01587-7'; // R8 class open_licence (CC BY on the version of record)
    const rightsOf = async (sourceId: string) =>
      (await rawQuery<{ rights_status: string }>('select rights_status from pilot.shadow_library_sources where source_id = $1', [sourceId]))[0].rights_status;
    const rightsEvents = () => rawQuery<{ entity_id: string; payload: Record<string, unknown> }>(
      `select entity_id, payload from pilot.shadow_events where event_name = 'SHADOW_LIBRARY_SOURCE_RIGHTS_SET' order by entity_id`);

    beforeAll(async () => {
      // A shelf without the 85, as production's was.
      await rawQuery(`delete from pilot.shadow_library_sources where source_id like 'source\\_r8\\_%'`);
      await rawQuery(`delete from pilot.shadow_events where entity_id like 'source\\_r8\\_%'`);
      await insertSource('source_held_jsc', PLATFORM, { metadata: { doi: '10.1519/jsc.0000000000001075', pmid: '26110348' } });
      await insertSource('source_held_spm', PLATFORM, { url: 'https://doi.org/10.1007/s40279-021-01587-7' });
      await insertSource('source_held_spm_copy', PLATFORM, { metadata: { copied_from_source_id: 'source_held_spm' } });
      await insertSource('source_held_spm_gym_copy', GYM_ID, { metadata: { copied_from_source_id: 'source_held_spm' } });
    });

    test('they plan as on the shelf, not a conflict, naming the held id; the unknown one with a higher R8 class takes it; an apply registers the other 83', async () => {
      const dry = await run();
      expect(dry.error).toBeNull();
      const plan = dry.result!.plan;
      expect(plan.blocked).toBe(false);
      expect(byKey(plan, JSC)).toMatchObject({ status: 'on_shelf', conflict: null, heldAs: { sourceId: 'source_held_jsc', rights: 'unknown' } });
      expect(byKey(plan, SPM)).toMatchObject({ status: 'on_shelf', conflict: null, heldAs: { sourceId: 'source_held_spm', rights: 'unknown' } });
      expect(reg.countRegistrationPlan(plan)).toEqual({
        listed: 85, new_open_licence: 26, new_licensed_excerpt_only: 9, new_unknown: 48, complete: 0, on_the_shelf: 2, shelf_rights_set: 2,
        conflict: 0, no_identifier_checked_by_a_person: 3, copies_elsewhere_counted_only: 1,
      });
      expect(plan.shelfRights.map((row) => [row.sourceId, row.copyOf, row.current, row.target, row.status])).toEqual([
        ['source_held_spm', null, 'unknown', 'open_licence', 'set'],
        ['source_held_spm_copy', 'source_held_spm', 'unknown', 'open_licence', 'set'],
      ]);
      expect(dry.log).toContain(`- ${entry(JSC).sourceId} "${JSC}": on the shelf as source_held_jsc (nothing registered; rights unknown, R8 class unknown)`);
      expect(dry.log).toContain(`- ${entry(SPM).sourceId} "${SPM}": on the shelf as source_held_spm (nothing registered; rights unknown, R8 class open_licence: set by this run)`);

      const applied = await run({ apply: true, confirm: reg.REGISTER_CONFIRM_PHRASE, expectedFingerprint: plan.fingerprint });
      expect(applied.error).toBeNull();
      expect(applied.result!.written).toBe(83);
      expect(applied.result!.rightsSet).toBe(2);
      expect(await registeredCount()).toBe(83);
      const created = (await createdEvents()).map((event) => event.entity_id);
      expect(created).toHaveLength(83);
      expect(created).not.toContain(entry(JSC).sourceId);
      expect(created).not.toContain(entry(SPM).sourceId);
      expect([await rightsOf('source_held_jsc'), await rightsOf('source_held_spm'), await rightsOf('source_held_spm_copy'), await rightsOf('source_held_spm_gym_copy')])
        .toEqual(['unknown', 'open_licence', 'open_licence', 'unknown']);
      expect(await rightsEvents()).toEqual([
        { entity_id: 'source_held_spm', payload: expect.objectContaining({ rights_status_before: 'unknown', rights_status: 'open_licence', via: 'library_r8_registration', basis: 'r8p' }) },
        { entity_id: 'source_held_spm_copy', payload: expect.objectContaining({ rights_status_before: 'unknown', rights_status: 'open_licence', via: 'library_r8_registration' }) },
      ]);

      const rerun = await run();
      expect(rerun.result!.plan.blocked).toBe(false);
      expect(reg.countRegistrationPlan(rerun.result!.plan)).toMatchObject({ complete: 83, on_the_shelf: 2, shelf_rights_set: 0, conflict: 0, new_unknown: 0 });
      expect(rerun.result!.plan.shelfRights.map((row) => row.status)).toEqual(['complete', 'complete']);
      const again = await run({ apply: true, confirm: reg.REGISTER_CONFIRM_PHRASE, expectedFingerprint: rerun.result!.plan.fingerprint });
      expect(again.result).toMatchObject({ written: 0, rightsSet: 0 });
      expect(await rightsEvents()).toHaveLength(2);
    });

    test('rights a person set to another value are kept, and do not block', async () => {
      await rawQuery(`update pilot.shadow_library_sources set rights_status = 'licensed_excerpt_only' where source_id = 'source_held_spm'`);
      try {
        const dry = await run();
        expect(dry.result!.plan.blocked).toBe(false);
        expect(byKey(dry.result!.plan, SPM)).toMatchObject({ status: 'on_shelf', heldAs: { sourceId: 'source_held_spm', rights: 'licensed_excerpt_only' } });
        expect(dry.result!.plan.shelfRights).toEqual([]);
        expect(dry.log).toContain('rights licensed_excerpt_only, R8 class open_licence: kept)');
      } finally {
        await rawQuery(`update pilot.shadow_library_sources set rights_status = 'open_licence' where source_id = 'source_held_spm'`);
      }
    });

    test('a held paper with another PMID, held twice, archived, or held without the DOI the excerpt files name it by, is a conflict that blocks', async () => {
      const expectConflict = async (pattern: RegExp) => {
        const dry = await run();
        expect(byKey(dry.result!.plan, JSC)).toMatchObject({ status: 'conflict', conflict: expect.stringMatching(pattern) });
        expect(dry.result!.plan.blocked).toBe(true);
        const refused = await run({ apply: true, confirm: reg.REGISTER_CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint });
        expect(refused.error?.message).toMatch(/^PLAN_BLOCKED/);
      };
      await rawQuery(`update pilot.shadow_library_sources set metadata = metadata || '{"pmid": "1"}'::jsonb where source_id = 'source_held_jsc'`);
      await expectConflict(/^the shelf holds this publication as source_held_jsc, with another PMID$/);
      await rawQuery(`update pilot.shadow_library_sources set metadata = metadata - 'doi' where source_id = 'source_held_jsc'`);
      await rawQuery(`update pilot.shadow_library_sources set metadata = metadata || '{"pmid": "26110348"}'::jsonb where source_id = 'source_held_jsc'`);
      await expectConflict(/^the shelf holds this publication as source_held_jsc, but not by its DOI$/);
      await rawQuery(`update pilot.shadow_library_sources set metadata = metadata || '{"doi": "10.1519/jsc.0000000000001075"}'::jsonb where source_id = 'source_held_jsc'`);
      await insertSource('source_held_jsc_twice', PLATFORM, { metadata: { pmid: '26110348' } });
      await expectConflict(/^the shelf holds this publication as source_held_jsc and source_held_jsc_twice$/);
      await rawQuery(`delete from pilot.shadow_library_sources where source_id = 'source_held_jsc_twice'`);
      await rawQuery(`update pilot.shadow_library_sources set status = 'archived' where source_id = 'source_held_jsc'`);
      await expectConflict(/^the shelf holds this publication as source_held_jsc, which is archived$/);
      await rawQuery(`update pilot.shadow_library_sources set status = 'active' where source_id = 'source_held_jsc'`);
      expect(byKey((await run()).result!.plan, JSC)).toMatchObject({ status: 'on_shelf' });
    });

    test('a PMID-only paper held by its PMID is on the shelf; one source that a DOI-only and a PMID-only paper both find is a conflict for both', async () => {
      const DOI_ONLY = 'doi:10.1037/spy0000202';
      const PMID_ONLY = 'pmid:24570606';
      expect([entry(DOI_ONLY).metadata.pmid, entry(PMID_ONLY).metadata.doi]).toEqual([undefined, undefined]);
      // A shelf without the 85 (the apply above registered them).
      await rawQuery(`delete from pilot.shadow_library_sources where source_id like 'source\\_r8\\_%'`);
      await insertSource('source_held_pmid_paper', PLATFORM, { metadata: { pmid: '24149909' } });
      await insertSource('source_held_merged', PLATFORM, { metadata: { doi: '10.1037/spy0000202', pmid: '24570606' } });
      try {
        const dry = await run();
        expect(byKey(dry.result!.plan, 'pmid:24149909')).toMatchObject({ status: 'on_shelf', heldAs: { sourceId: 'source_held_pmid_paper', rights: 'unknown' } });
        expect(byKey(dry.result!.plan, DOI_ONLY)).toMatchObject({ status: 'conflict', heldAs: null,
          conflict: `the shelf holds this publication as source_held_merged, which also carries ${PMID_ONLY}` });
        expect(byKey(dry.result!.plan, PMID_ONLY)).toMatchObject({ status: 'conflict', heldAs: null,
          conflict: `the shelf holds this publication as source_held_merged, which also carries ${DOI_ONLY}` });
        expect(dry.result!.plan.blocked).toBe(true);
      } finally {
        await rawQuery('delete from pilot.shadow_library_sources where source_id = any($1)', [['source_held_pmid_paper', 'source_held_merged']]);
      }
    });

    test('a platform copy whose statement starts during the apply and commits after its final check takes the class written (the table lock)', async () => {
      // Back to production's shelf: none of the 85, the held paper and its copy unknown.
      await rawQuery(`delete from pilot.shadow_library_sources where source_id like 'source\\_r8\\_%'`);
      await rawQuery(`update pilot.shadow_library_sources set rights_status = 'unknown' where source_id = any($1)`, [['source_held_spm', 'source_held_spm_copy']]);
      const dry = await run();
      expect(reg.countRegistrationPlan(dry.result!.plan)).toMatchObject({ new_unknown: 48, on_the_shelf: 2, shelf_rights_set: 2, conflict: 0 });
      const copier = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
      await copier.connect();
      const pending: { copy?: Promise<unknown> } = {};
      try {
        const applied = await reg.runRegistration({
          target: TARGET, organizationId: PLATFORM, actorAccountId: OWNER_ACCOUNT, registerListFile: path.join(REPO_ROOT, reg.REGISTER_LIST_FILE),
          apply: true, confirm: reg.REGISTER_CONFIRM_PHRASE, expectedFingerprint: dry.result!.plan.fingerprint,
          log: (line) => {
            // Inside the apply's transaction, once its plan is read: a copy made as
            // pilot-rescope-library-baseline.mjs makes one (class read from the original, no
            // lock taken), held open past the apply's final check by the sleep (as #2301's test).
            if (pending.copy || !line.startsWith('plan_fingerprint:')) return;
            pending.copy = copier.query(
              `insert into pilot.shadow_library_sources (source_id, organization_id, title, source_type, authority_tier, metadata, rights_status)
               select 'source_held_spm_racing', original.organization_id, original.title, original.source_type, original.authority_tier,
                      jsonb_build_object('copied_from_source_id', original.source_id), original.rights_status
                 from pilot.shadow_library_sources original, (select pg_sleep(1.5)) as hold
                where original.source_id = 'source_held_spm'`,
            );
          },
        });
        expect(applied).toMatchObject({ written: 83, rightsSet: 2 });
        await pending.copy;
        expect(await rightsOf('source_held_spm')).toBe('open_licence');
        // The copy's statement waited for the apply's commit before taking its snapshot.
        expect(await rightsOf('source_held_spm_racing')).toBe('open_licence');
      } finally {
        await pending.copy?.catch(() => undefined);
        await copier.end();
        await rawQuery(`delete from pilot.shadow_library_sources where source_id = 'source_held_spm_racing'`);
      }
    }, 60_000);
  });
});
