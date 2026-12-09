// Real PostgreSQL-backed test for the drill-easier-links migration (lane
// EASYLINK-1, PR EASYLINK-1a; plan docs/current/EASYLINK1_PLAN.md sections 2-5,
// OVERWATCH GO on #2529). PR 1b adds the module that writes and reads it
// (drillEasierLinks.ts), run here on the real table: its error codes are the
// ones the guard and the table raise, every statement keeps to the caller's gym,
// and the read names the easier drill as its current version, else the one recorded.
//
// What needs a real database to prove:
//   * a link names two drills of its own gym's library, both a current version
//     when written, never the same drill (in any version), never another gym's;
//   * the guard fills the two lineages from the rows, whatever the writer sent,
//     and stamps the times;
//   * the writer holds an active coach or organization admin seat in that gym on
//     a live account (not a parent's, athlete's, staff's or volunteer's, not
//     another gym's coach's, not a switched-off seat);
//   * one live link per pair; after insert only the removal changes, once, by a
//     writer seat; a removed link never changes again and the pair can be
//     linked again;
//   * a drill version a link names cannot be deleted; a new version of either
//     drill leaves the link (and both drill rows' content) as it was; an
//     account going only detaches; the gym going takes the links along;
//   * pilot-duplicate-reference-drills.mjs still reports and applies as before
//     when a link exists: the link counts as a read of that copy, so the copy
//     is never deleted, and an unlinked copy still is (Overwatch GO on #2529);
//   * the migration re-applies as a no-op, and the real runner's readiness
//     refuses a database where it never ran or a table made another way.
//
// Disposable, local-only embedded Postgres. It NEVER connects to production
// or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { addEasierLink, listEasierLinks, removeEasierLink, type EasierLinkWriter } from './drillEasierLinks';
import { PilotError } from './errors';

// The module's database calls run on this suite's embedded client.
jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => (await client.query(text, params)).rows),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => (await client.query(text, params)).rows[0] ?? null),
}));

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-drill-easier-links-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-drill-easier-links-migration.mjs');
const DUPLICATES_PATH = path.resolve(__dirname, '../../../scripts/pilot-duplicate-reference-drills.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_drill_easier_links_migration.sql';
const DATABASE_NAME = 'ppbf_test_drill_easier_links';
const T = 'pilot.drill_easier_links';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const GYM_A = 'org-easy-a';
const GYM_B = 'org-easy-b';
const GYM_C = 'org-easy-c';
const COACH_A = 'acct-easy-coach-a';
const COACH_A2 = 'acct-easy-coach-a2';
const ADMIN_A = 'acct-easy-admin-a';
const LEGACY_ADMIN_A = 'acct-easy-legacy-admin-a';
const PARENT_A = 'acct-easy-parent-a';
const ATHLETE_A = 'acct-easy-athlete-a';
const STAFF_A = 'acct-easy-staff-a';
const VOLUNTEER_A = 'acct-easy-volunteer-a';
const COACH_B = 'acct-easy-coach-b';
const COACH_C = 'acct-easy-coach-c';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let migrationSql: string;

const connectionStringFor = (database: string) => `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;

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

async function recreateDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const c = new Client({ connectionString: connectionStringFor(name) });
  await c.connect();
  return c;
}

async function gym(org: string) {
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
  // pilot.drill_library.discipline references pilot.disciplines.
  await client.query(
    `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
     values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`,
    [org],
  );
}

async function seat(accountId: string, role: string, org: string) {
  await client.query(`insert into pilot.accounts (account_id, role, organization_id) values ($1, $2, $3)`, [accountId, role, org]);
  await client.query(`insert into pilot.organization_memberships (account_id, organization_id, role) values ($1, $2, $3)`, [accountId, org, role]);
}

async function drill(org: string, drillId: string, opts: { lineageId?: string; version?: number; active?: boolean; superseded?: boolean } = {}) {
  await client.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, version, superseded_at, name, discipline, category, difficulty,
        target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like, active)
     values ($1, $2, $3, $4, $5, $2, 'boxing', 'offense', 'beginner', 'T.', 'P.', 'S.', 'E.', 'G.', 'B.', $6)`,
    [org, drillId, opts.lineageId ?? drillId, opts.version ?? 1, opts.superseded ? new Date('2026-12-01T00:00:00Z') : null, opts.active ?? true],
  );
}

/** Every drill row of every gym, whole, to prove no link write touches one. */
async function drillSnapshot(): Promise<string> {
  return JSON.stringify((await client.query('select * from pilot.drill_library order by organization_id, drill_id')).rows);
}

/** A raw insert, as the module in PR 1b will make it. Autocommit. */
async function link(overrides: Record<string, unknown> = {}): Promise<string> {
  const row = {
    organization_id: GYM_A, drill_id: 'hook', easier_drill_id: 'jab',
    drill_lineage_id: 'forged', easier_lineage_id: 'forged-too',
    created_by_account_id: COACH_A, created_by_role: 'coach', ...overrides,
  };
  const keys = Object.keys(row);
  const { rows } = await client.query(
    `insert into ${T} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning link_id::text as link_id`,
    Object.values(row),
  );
  return rows[0].link_id as string;
}

const remove = (linkId: string, accountId: string | null = COACH_A, role: string | null = 'coach') =>
  client.query(`update ${T} set removed_at = now(), removed_by_account_id = $2, removed_by_role = $3 where link_id = $1`, [linkId, accountId, role]);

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
  serverProcess.stdout.resume();

  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  client = await recreateDatabase(DATABASE_NAME);
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (fullSchema.applyFullSchema as (c: Client, o: { infraDir: string }) => Promise<unknown>)(client, { infraDir: INFRA_DIR });

  for (const org of [GYM_A, GYM_B]) await gym(org);
  for (const [accountId, role, org] of [
    [COACH_A, 'coach', GYM_A], [COACH_A2, 'coach', GYM_A], [ADMIN_A, 'organization_admin', GYM_A], [LEGACY_ADMIN_A, 'admin', GYM_A],
    [PARENT_A, 'parent', GYM_A], [ATHLETE_A, 'athlete', GYM_A], [STAFF_A, 'staff', GYM_A], [VOLUNTEER_A, 'volunteer', GYM_A],
    [COACH_B, 'coach', GYM_B],
  ] as const) {
    await seat(accountId, role, org);
  }
  // Gym A: two current drills, a drill with an old and a current version, a withdrawn drill.
  await drill(GYM_A, 'jab');
  await drill(GYM_A, 'hook');
  await drill(GYM_A, 'cross-v1', { lineageId: 'cross', superseded: true });
  await drill(GYM_A, 'cross', { lineageId: 'cross', version: 2 });
  await drill(GYM_A, 'gone', { active: false });
  // Gym B: its own copy of jab (the same id) and a drill only it holds.
  await drill(GYM_B, 'jab');
  await drill(GYM_B, 'b-only');
});

afterAll(async () => {
  await client?.end().catch(() => {});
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

// Each test starts from no links. There is no DELETE trigger (the plan, 1e), so a plain delete clears them.
beforeEach(async () => {
  await client.query(`delete from ${T}`);
});

describe('the drill-easier-links table', () => {
  test('a coach, an organization admin and the legacy admin record a link; the guard fills the lineages and the time', async () => {
    const before = await drillSnapshot();
    const id = await link({ created_at: '2001-01-01T00:00:00Z' });
    await link({ drill_id: 'cross', easier_drill_id: 'jab', created_by_account_id: ADMIN_A, created_by_role: 'organization_admin' });
    await link({ drill_id: 'cross', easier_drill_id: 'hook', created_by_account_id: LEGACY_ADMIN_A, created_by_role: 'admin', note: 'Same lesson, slower feet' });
    const row = (await client.query(`select drill_lineage_id, easier_lineage_id, created_at > now() - interval '1 minute' as fresh, removed_at from ${T} where link_id = $1`, [id])).rows[0];
    expect(row).toEqual({ drill_lineage_id: 'hook', easier_lineage_id: 'jab', fresh: true, removed_at: null });
    expect((await client.query(`select easier_lineage_id from ${T} where drill_id = 'cross' order by easier_lineage_id`)).rows.map((r) => r.easier_lineage_id))
      .toEqual(['hook', 'jab']);
    expect(await drillSnapshot()).toBe(before);
  });

  test("refuses another gym's drill: each end must be a row of the link's own gym", async () => {
    // b-only is GYM_B's alone; GYM_A's coach cannot name it, on either end.
    await expect(link({ easier_drill_id: 'b-only' })).rejects.toThrow(/DRILL_EASIER_LINK_DRILL_OF_THIS_GYM/);
    await expect(link({ drill_id: 'b-only' })).rejects.toThrow(/DRILL_EASIER_LINK_DRILL_OF_THIS_GYM/);
    // GYM_B's coach naming GYM_A's drills under GYM_B: hook is not in GYM_B.
    await expect(link({ organization_id: GYM_B, created_by_account_id: COACH_B })).rejects.toThrow(/DRILL_EASIER_LINK_DRILL_OF_THIS_GYM/);
    // GYM_B's coach writing under GYM_A holds no seat there.
    await expect(link({ created_by_account_id: COACH_B })).rejects.toThrow(/DRILL_EASIER_LINK_WRITER_OF_THIS_GYM/);
    await expect(link({ easier_drill_id: 'no-such-drill' })).rejects.toThrow(/DRILL_EASIER_LINK_DRILL_OF_THIS_GYM/);
    // GYM_B's link between its own drills names GYM_B's copy of jab, never GYM_A's.
    const id = await link({ organization_id: GYM_B, drill_id: 'b-only', easier_drill_id: 'jab', created_by_account_id: COACH_B });
    expect((await client.query(`select organization_id from ${T} where link_id = $1`, [id])).rows[0].organization_id).toBe(GYM_B);
  });

  test('refuses a superseded or withdrawn version, and a drill as an easier option for itself in any version', async () => {
    await expect(link({ easier_drill_id: 'cross-v1' })).rejects.toThrow(/DRILL_EASIER_LINK_CURRENT_VERSION/);
    await expect(link({ drill_id: 'cross-v1' })).rejects.toThrow(/DRILL_EASIER_LINK_CURRENT_VERSION/);
    await expect(link({ easier_drill_id: 'gone' })).rejects.toThrow(/DRILL_EASIER_LINK_CURRENT_VERSION/);
    await expect(link({ drill_id: 'jab', easier_drill_id: 'jab' })).rejects.toThrow(/pilot_drill_easier_links_two_drills_check/);
    // A forged pair of lineages cannot get round it: the guard writes them from the rows.
    await expect(link({ drill_id: 'jab', easier_drill_id: 'jab', drill_lineage_id: 'x', easier_lineage_id: 'y' }))
      .rejects.toThrow(/pilot_drill_easier_links_two_drills_check/);
  });

  test('the writer holds an active coach or organization admin seat in this gym, of the role on the row', async () => {
    for (const [account, role] of [
      [PARENT_A, 'coach'], [ATHLETE_A, 'coach'], [STAFF_A, 'coach'], [VOLUNTEER_A, 'coach'], [COACH_B, 'coach'], [null, 'coach'],
      [COACH_A, 'organization_admin'], [COACH_A, 'admin'],
    ] as const) {
      await expect(link({ created_by_account_id: account, created_by_role: role })).rejects.toThrow(/DRILL_EASIER_LINK_WRITER_OF_THIS_GYM/);
    }
    // Any other role on the row: no seat of it can write (the guard runs before the role check,
    // which the runner's readiness reads back whole).
    for (const [account, role] of [[PARENT_A, 'parent'], [ATHLETE_A, 'athlete'], [STAFF_A, 'staff'], [VOLUNTEER_A, 'volunteer']] as const) {
      await expect(link({ created_by_account_id: account, created_by_role: role })).rejects.toThrow(/DRILL_EASIER_LINK_WRITER_OF_THIS_GYM/);
    }
    for (const [off, on] of [
      [`update pilot.organization_memberships set active_flag = false where account_id = $1`, `update pilot.organization_memberships set active_flag = true where account_id = $1`],
      [`update pilot.accounts set active_flag = false where account_id = $1`, `update pilot.accounts set active_flag = true where account_id = $1`],
      [`update pilot.accounts set deleted_at = now() where account_id = $1`, `update pilot.accounts set deleted_at = null where account_id = $1`],
    ]) {
      await client.query(off, [COACH_A2]);
      try {
        await expect(link({ created_by_account_id: COACH_A2 })).rejects.toThrow(/DRILL_EASIER_LINK_WRITER_OF_THIS_GYM/);
      } finally {
        await client.query(on, [COACH_A2]);
      }
    }
    await expect(link({ created_by_account_id: COACH_A2 })).resolves.toEqual(expect.any(String));
  });

  test('a removal needs the same live seat: a switched-off seat, a switched-off or deleted account cannot remove', async () => {
    const id = await link();
    for (const [off, on] of [
      [`update pilot.organization_memberships set active_flag = false where account_id = $1`, `update pilot.organization_memberships set active_flag = true where account_id = $1`],
      [`update pilot.accounts set active_flag = false where account_id = $1`, `update pilot.accounts set active_flag = true where account_id = $1`],
      [`update pilot.accounts set deleted_at = now() where account_id = $1`, `update pilot.accounts set deleted_at = null where account_id = $1`],
    ]) {
      await client.query(off, [COACH_A2]);
      try {
        await expect(remove(id, COACH_A2, 'coach')).rejects.toThrow(/DRILL_EASIER_LINK_WRITER_OF_THIS_GYM/);
      } finally {
        await client.query(on, [COACH_A2]);
      }
    }
    await expect(remove(id, COACH_A2, 'coach')).resolves.toBeDefined();
  });

  test('an optional note, not blank and at most 300 characters', async () => {
    await expect(link({ note: '   \t\n' })).rejects.toThrow(/pilot_drill_easier_links_note_check/);
    await expect(link({ note: 'x'.repeat(301) })).rejects.toThrow(/pilot_drill_easier_links_note_check/);
    await expect(link({ note: 'x'.repeat(300) })).resolves.toEqual(expect.any(String));
  });

  test('one live link per pair; a removal is final, by a writer seat, and the pair can be linked again', async () => {
    const first = await link();
    await expect(link({ created_by_account_id: ADMIN_A, created_by_role: 'organization_admin' })).rejects.toThrow(/uq_drill_easier_links_live_pair/);
    // The reverse pair is another link, allowed (each entry shows what was written on it).
    await expect(link({ drill_id: 'jab', easier_drill_id: 'hook' })).resolves.toEqual(expect.any(String));
    await expect(link({ removed_at: '2026-12-09T00:00:00Z', removed_by_account_id: COACH_A, removed_by_role: 'coach' }))
      .rejects.toThrow(/DRILL_EASIER_LINK_IS_BORN_LIVE/);

    for (const [account, role] of [[PARENT_A, 'coach'], [COACH_B, 'coach'], [null, 'coach'], [COACH_A, 'organization_admin']] as const) {
      await expect(remove(first, account, role)).rejects.toThrow(/DRILL_EASIER_LINK_WRITER_OF_THIS_GYM/);
    }
    await expect(client.query(`update ${T} set note = 'changed' where link_id = $1`, [first])).rejects.toThrow(/DRILL_EASIER_LINK_IS_FIXED/);
    await expect(client.query(`update ${T} set easier_drill_id = 'cross', removed_at = now(), removed_by_account_id = $2, removed_by_role = 'coach' where link_id = $1`, [first, COACH_A]))
      .rejects.toThrow(/DRILL_EASIER_LINK_IS_FIXED/);
    // Any writer of the gym may remove any of its links; the removal records who.
    // The database stamps the removal time, whatever the writer sent.
    await client.query(`update ${T} set removed_at = '2001-01-01T00:00:00Z', removed_by_account_id = $2, removed_by_role = 'organization_admin' where link_id = $1`,
      [first, ADMIN_A]);
    const removed = (await client.query(`select removed_by_account_id, removed_by_role, removed_at > now() - interval '1 minute' as fresh from ${T} where link_id = $1`, [first])).rows[0];
    expect(removed).toEqual({ removed_by_account_id: ADMIN_A, removed_by_role: 'organization_admin', fresh: true });
    await expect(remove(first)).rejects.toThrow(/DRILL_EASIER_LINK_REMOVAL_IS_FINAL/);
    await expect(client.query(`update ${T} set removed_at = null, removed_by_role = null, removed_by_account_id = null where link_id = $1`, [first]))
      .rejects.toThrow(/DRILL_EASIER_LINK_REMOVAL_IS_FINAL/);
    const again = await link();
    expect(again).not.toBe(first);
  });

  test('a new version of either drill keeps the link; a version a link names is not deleted', async () => {
    const id = await link({ drill_id: 'cross', easier_drill_id: 'jab' });
    // The edit path: stamp the old version superseded, insert v(n+1) of the same lineage.
    await client.query(`update pilot.drill_library set superseded_at = now() where organization_id = $1 and drill_id = 'jab'`, [GYM_A]);
    await drill(GYM_A, 'jab-v2', { lineageId: 'jab', version: 2 });
    try {
      const row = (await client.query(`select drill_id, easier_drill_id, easier_lineage_id, removed_at from ${T} where link_id = $1`, [id])).rows[0];
      expect(row).toEqual({ drill_id: 'cross', easier_drill_id: 'jab', easier_lineage_id: 'jab', removed_at: null });
      // The same pair, written on the new version, is the same live link.
      await expect(link({ drill_id: 'cross', easier_drill_id: 'jab-v2' })).rejects.toThrow(/uq_drill_easier_links_live_pair/);
      await expect(client.query(`delete from pilot.drill_library where organization_id = $1 and drill_id = 'jab'`, [GYM_A]))
        .rejects.toThrow(/pilot_drill_easier_links_easier_drill_fk/);
      await expect(client.query(`delete from pilot.drill_library where organization_id = $1 and drill_id = 'cross'`, [GYM_A]))
        .rejects.toThrow(/pilot_drill_easier_links_drill_fk/);
      // Removed, the link still holds the version it names.
      await remove(id);
      await expect(client.query(`delete from pilot.drill_library where organization_id = $1 and drill_id = 'jab'`, [GYM_A]))
        .rejects.toThrow(/pilot_drill_easier_links_easier_drill_fk/);
    } finally {
      await client.query(`delete from ${T}`);
      await client.query(`delete from pilot.drill_library where organization_id = $1 and drill_id = 'jab-v2'`, [GYM_A]);
      await client.query(`update pilot.drill_library set superseded_at = null where organization_id = $1 and drill_id = 'jab'`, [GYM_A]);
    }
  });

  test('an update arriving from inside another trigger may only null account columns', async () => {
    const id = await link();
    await client.query('create table if not exists pilot.easy_links_poke (link_id uuid not null, sql text not null)');
    await client.query(`create or replace function pilot.easy_links_poke_fn() returns trigger language plpgsql as $f$
      begin execute new.sql using new.link_id; return new; end; $f$`);
    await client.query('drop trigger if exists trg_easy_links_poke on pilot.easy_links_poke');
    await client.query('create trigger trg_easy_links_poke after insert on pilot.easy_links_poke for each row execute function pilot.easy_links_poke_fn()');
    const poke = (sql: string) => client.query('insert into pilot.easy_links_poke (link_id, sql) values ($1, $2)', [id, sql]);
    try {
      for (const sql of [
        `update ${T} set note = 'changed' where link_id = $1`,
        `update ${T} set removed_at = now(), removed_by_role = 'coach' where link_id = $1`,
        `update ${T} set easier_drill_id = 'cross' where link_id = $1`,
        `update ${T} set created_by_account_id = '${COACH_A2}' where link_id = $1`,
      ]) {
        await expect(poke(sql)).rejects.toThrow(/DRILL_EASIER_LINK_CASCADE_ONLY_DETACHES/);
      }
      await expect(poke(`update ${T} set created_by_account_id = null where link_id = $1`)).resolves.toBeDefined();
      const row = (await client.query(`select created_by_account_id, note, removed_at from ${T} where link_id = $1`, [id])).rows[0];
      expect(row).toEqual({ created_by_account_id: null, note: null, removed_at: null });
    } finally {
      await client.query('drop table if exists pilot.easy_links_poke');
      await client.query('drop function if exists pilot.easy_links_poke_fn()');
    }
  });

  test('an account going only detaches; the gym going takes its links along', async () => {
    const kept = await link({ created_by_account_id: COACH_A2 });
    await remove(kept, COACH_A2, 'coach');
    try {
      await client.query(`delete from pilot.organization_memberships where account_id = $1`, [COACH_A2]);
      await client.query(`delete from pilot.accounts where account_id = $1`, [COACH_A2]);
      const row = (await client.query(`select created_by_account_id, removed_by_account_id, removed_by_role, drill_lineage_id from ${T} where link_id = $1`, [kept])).rows[0];
      expect(row).toEqual({ created_by_account_id: null, removed_by_account_id: null, removed_by_role: 'coach', drill_lineage_id: 'hook' });
    } finally {
      await seat(COACH_A2, 'coach', GYM_A);
    }

    await gym(GYM_C);
    await seat(COACH_C, 'coach', GYM_C);
    await drill(GYM_C, 'jab');
    await drill(GYM_C, 'hook');
    await link({ organization_id: GYM_C, created_by_account_id: COACH_C });
    await client.query(`delete from pilot.organization_memberships where organization_id = $1`, [GYM_C]);
    await client.query(`delete from pilot.accounts where organization_id = $1`, [GYM_C]);
    await client.query(`delete from pilot.organizations where organization_id = $1`, [GYM_C]);
    expect((await client.query(`select count(*)::int as n from ${T} where organization_id = $1`, [GYM_C])).rows[0].n).toBe(0);
    expect((await client.query(`select count(*)::int as n from ${T} where organization_id = $1`, [GYM_A])).rows[0].n).toBe(1);
  });
});

describe('the module on the real table (EASYLINK-1b)', () => {
  const coachA: EasierLinkWriter = { organizationId: GYM_A, accountId: COACH_A, role: 'coach' };
  const adminA: EasierLinkWriter = { organizationId: GYM_A, accountId: ADMIN_A, role: 'organization_admin' };
  const coachB: EasierLinkWriter = { organizationId: GYM_B, accountId: COACH_B, role: 'coach' };

  /** The status and code a refusal reaches the route with. */
  async function refusal(write: Promise<unknown>): Promise<[number, string | undefined]> {
    try {
      await write;
    } catch (error) {
      if (error instanceof PilotError) return [error.status, error.code];
      throw error;
    }
    throw new Error('the write was not refused');
  }

  test('a link is added, listed as written, and removed; a removal is kept, never listed, and final', async () => {
    const before = await drillSnapshot();
    const { link_id: id } = await addEasierLink(adminA, 'hook', 'jab', 'Before the hook');
    const listed = await listEasierLinks(GYM_A, 'hook');
    expect(listed).toEqual([{
      link_id: id, drill_id: 'jab', name: 'jab', difficulty: 'beginner', version: 1, recorded_version: 1,
      note: 'Before the hook', recorded_by_role: 'organization_admin', recorded_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    }]);
    // One step: the easier drill's own links are not followed from here.
    await addEasierLink(coachA, 'jab', 'cross', null);
    expect((await listEasierLinks(GYM_A, 'hook')).map((l) => l.drill_id)).toEqual(['jab']);

    await expect(removeEasierLink(coachA, id)).resolves.toEqual({ link_id: id });
    expect(await listEasierLinks(GYM_A, 'hook')).toEqual([]);
    expect(await refusal(removeEasierLink(coachA, id))).toEqual([404, 'LINK_NOT_FOUND']);
    const row = (await client.query(`select removed_by_account_id, removed_by_role from ${T} where link_id = $1`, [id])).rows[0];
    expect(row).toEqual({ removed_by_account_id: COACH_A, removed_by_role: 'coach' });
    expect(await drillSnapshot()).toBe(before);
  });

  test("each refusal reaches the route as its code; another gym's drill answers as one that does not exist", async () => {
    await addEasierLink(coachA, 'hook', 'jab', null);
    expect(await refusal(addEasierLink(coachA, 'hook', 'jab', null))).toEqual([409, 'LINK_EXISTS']);
    expect(await refusal(addEasierLink(coachA, 'hook', 'hook', null))).toEqual([409, 'SAME_DRILL']);
    expect(await refusal(addEasierLink(coachA, 'hook', 'cross-v1', null))).toEqual([409, 'NOT_CURRENT_VERSION']);
    expect(await refusal(addEasierLink(coachA, 'gone', 'hook', null))).toEqual([409, 'NOT_CURRENT_VERSION']);
    expect(await refusal(addEasierLink(coachA, 'hook', 'b-only', null))).toEqual([404, 'DRILL_NOT_FOUND']);
    expect(await refusal(addEasierLink(coachA, 'hook', 'no-such-drill', null))).toEqual([404, 'DRILL_NOT_FOUND']);
    // A seat the route would never admit, if one reached the module: the guard refuses it.
    expect((await refusal(addEasierLink({ organizationId: GYM_A, accountId: PARENT_A, role: 'coach' }, 'jab', 'hook', null)))[0]).toBe(403);
    expect((await refusal(addEasierLink({ organizationId: GYM_A, accountId: COACH_B, role: 'coach' }, 'jab', 'hook', null)))[0]).toBe(403);
  });

  test("every statement keeps to the caller's gym: link_id is unique only within a gym", async () => {
    const { link_id: id } = await addEasierLink(coachA, 'hook', 'jab', null);
    // Gym B holds a link with the very same id.
    await link({ organization_id: GYM_B, link_id: id, drill_id: 'jab', easier_drill_id: 'b-only', created_by_account_id: COACH_B });

    expect(await listEasierLinks(GYM_B, 'hook')).toEqual([]);
    expect((await listEasierLinks(GYM_B, 'jab')).map((l) => l.drill_id)).toEqual(['b-only']);
    // Gym B's coach removes gym B's link; gym A's stays live.
    await removeEasierLink(coachB, id);
    expect((await listEasierLinks(GYM_A, 'hook')).map((l) => l.link_id)).toEqual([id]);
    expect(await refusal(removeEasierLink(coachB, id))).toEqual([404, 'LINK_NOT_FOUND']);
  });

  test('a new version shows as the current one with the version recorded; no current version shows the one recorded', async () => {
    await addEasierLink(coachA, 'hook', 'jab', null);
    await client.query(`update pilot.drill_library set superseded_at = now() where organization_id = $1 and drill_id = 'jab'`, [GYM_A]);
    await drill(GYM_A, 'jab-v2', { lineageId: 'jab', version: 2 });
    try {
      expect(await listEasierLinks(GYM_A, 'hook')).toEqual([expect.objectContaining({ drill_id: 'jab-v2', version: 2, recorded_version: 1 })]);
      // Withdrawn: the lineage has no current version, so the version recorded is named.
      await client.query(`update pilot.drill_library set active = false where organization_id = $1 and drill_id = 'jab-v2'`, [GYM_A]);
      expect(await listEasierLinks(GYM_A, 'hook')).toEqual([expect.objectContaining({ drill_id: 'jab', version: 1, recorded_version: 1 })]);
    } finally {
      await client.query(`delete from ${T}`);
      await client.query(`delete from pilot.drill_library where organization_id = $1 and drill_id = 'jab-v2'`, [GYM_A]);
      await client.query(`update pilot.drill_library set superseded_at = null where organization_id = $1 and drill_id = 'jab'`, [GYM_A]);
    }
  });
});

describe('pilot-duplicate-reference-drills.mjs with a link in place (OVERWATCH GO on #2529)', () => {
  type Result = Record<string, unknown> & { status: string; plan_fingerprint?: string; drill_ids?: Record<string, string[]> };
  const silent = () => {};
  async function tool() {
    const mod = await nativeDynamicImport(pathToFileURL(DUPLICATES_PATH).href);
    return {
      report: mod.reportDuplicateReferenceDrills as (c: Client, o: Record<string, unknown>, x: { log: () => void }) => Promise<Result>,
      apply: mod.applyDuplicateReferenceDrills as (c: Client, o: Record<string, unknown>, x: { log: () => void }) => Promise<Result>,
      confirm: mod.CONFIRM_PHRASE as string,
    };
  }

  // On this full schema the tool refuses every run before this lane: independent_executions
  // (merged before EASYLINK-1) carries a DELETE trigger on a table keyed to pilot.drills, and
  // the tool refuses any such trigger (:186-193). A link must leave that answer exactly as it was.
  test('answers exactly as it did without a link: the same refusal, naming no part of this table', async () => {
    const { report } = await tool();
    const without = await report(client, { copyA: GYM_A, copyB: GYM_B }, { log: silent });
    const id = await link({ organization_id: GYM_B, drill_id: 'b-only', easier_drill_id: 'jab', created_by_account_id: COACH_B });
    const withLink = await report(client, { copyA: GYM_A, copyB: GYM_B }, { log: silent });
    expect(withLink).toEqual(without);
    expect(JSON.stringify(withLink)).not.toMatch(/drill_easier_links/);
    await remove(id, COACH_B, 'coach');
    expect(await report(client, { copyA: GYM_A, copyB: GYM_B }, { log: silent })).toEqual(without);
  });

  // With that one pre-existing trigger set aside (dropped and restored, in this disposable
  // database only), the tool's reader rule is what decides: a link reads the copy it names.
  test("counts a link as a read of that gym's copy: that copy is never deleted, and a copy nobody reads still is", async () => {
    const { report, apply, confirm } = await tool();
    const trigger = (await client.query(
      `select pg_get_triggerdef(oid) as def from pg_trigger where tgname = 'trg_independent_executions_guard'`)).rows[0]?.def as string | undefined;
    if (trigger) await client.query('drop trigger trg_independent_executions_guard on pilot.independent_executions');
    // GYM_A and GYM_B both hold jab and hook. GYM_B's copies are named by a link (removed: it still counts).
    await drill(GYM_B, 'hook');
    const id = await link({ organization_id: GYM_B, drill_id: 'hook', easier_drill_id: 'jab', created_by_account_id: COACH_B });
    await remove(id, COACH_B, 'coach');
    try {
      const plain = await report(client, { copyA: GYM_A, copyB: GYM_B }, { log: silent });
      expect(plain).toEqual(expect.objectContaining({ status: 'report' }));
      expect(plain.drill_ids).toEqual({ 'read-copy-b-only': ['hook', 'jab'] });
      expect(plain.read_pairs).toEqual(expect.arrayContaining([
        expect.objectContaining({ drill_id: 'jab', copy_b: expect.objectContaining({ direct: { drill_easier_links: 1 } }) }),
        expect.objectContaining({ drill_id: 'hook', copy_b: expect.objectContaining({ direct: { drill_easier_links: 1 } }) }),
      ]));

      // Keeping GYM_A would delete GYM_B's copies: refused, the link's copies are read.
      const keepA = await report(client, { copyA: GYM_A, copyB: GYM_B, keep: GYM_A }, { log: silent });
      expect(keepA.drill_ids).toEqual({ 'refused-delete-side-is-read': ['hook', 'jab'] });
      const refused = await apply(client, { copyA: GYM_A, copyB: GYM_B, keep: GYM_A, apply: true, confirm, expectFingerprint: keepA.plan_fingerprint }, { log: silent });
      expect(refused.status).toBe('nothing-to-apply');
      expect((await client.query(`select count(*)::int as n from pilot.drill_library where organization_id = $1 and drill_id in ('hook', 'jab')`, [GYM_B])).rows[0].n).toBe(2);

      // Keeping GYM_B deletes GYM_A's unread copies, as before: the tool still applies with a link in the schema.
      const keepB = await report(client, { copyA: GYM_A, copyB: GYM_B, keep: GYM_B }, { log: silent });
      expect(keepB.drill_ids).toEqual({ deletable: ['hook', 'jab'] });
      const applied = await apply(client, { copyA: GYM_A, copyB: GYM_B, keep: GYM_B, apply: true, confirm, expectFingerprint: keepB.plan_fingerprint }, { log: silent });
      expect(applied).toEqual(expect.objectContaining({ status: 'applied', deleted: 2 }));
      expect((await client.query(`select drill_id from pilot.drill_library where organization_id = $1 and drill_id in ('hook', 'jab')`, [GYM_A])).rows).toEqual([]);
      expect((await client.query(`select count(*)::int as n from ${T} where link_id = $1`, [id])).rows[0].n).toBe(1);
    } finally {
      await client.query(`delete from ${T}`);
      await client.query(`delete from pilot.drill_library where organization_id = $1 and drill_id = 'hook'`, [GYM_B]);
      for (const restored of ['jab', 'hook']) {
        await client.query(`delete from pilot.drill_library where organization_id = $1 and drill_id = $2`, [GYM_A, restored]);
        await drill(GYM_A, restored);
      }
      if (trigger) await client.query(trigger);
    }
  });
});

describe('the drill-easier-links runner', () => {
  const runner = async () => {
    const mod = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
    return mod.applyMigrationTransaction as (c: Client, sql: string) => Promise<void>;
  };

  test('the migration re-applies as a no-op and the real runner accepts the result', async () => {
    await link();
    const apply = await runner();
    await apply(client, migrationSql);
    await apply(client, migrationSql);
    expect((await client.query(`select count(*)::int as n from ${T}`)).rows[0].n).toBe(1);
  });

  test("the real runner's readiness refuses a database where the migration never ran", async () => {
    const apply = await runner();
    const bare = await recreateDatabase(`${DATABASE_NAME}_bare`);
    try {
      await bare.query(await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8'));
      await expect(apply(bare, 'select 1')).rejects.toThrow(/^DRILL_EASIER_LINKS_NOT_READY:table_ready/);
    } finally {
      await bare.end();
    }
  });

  // On the deployed databases pilot is on the connection's search_path, where the
  // catalog prints definitions without `pilot.`; the runner pins pg_catalog first.
  test("the real runner applies and re-applies when the connection's search_path holds pilot", async () => {
    const apply = await runner();
    const scoped = await recreateDatabase(`${DATABASE_NAME}_search_path`);
    try {
      await fullSchemaApply(scoped, 'select 1');
      await scoped.query('set search_path = pilot, public');
      await expect(apply(scoped, migrationSql)).resolves.toBeUndefined();
      await expect(apply(scoped, migrationSql)).resolves.toBeUndefined();
      expect((await scoped.query('show search_path')).rows[0].search_path).toBe('pilot, public');
    } finally {
      await scoped.end();
    }
  });

  // A table or guard of this name made some other way survives `if not exists`
  // and `create or replace`; readiness must refuse it rather than report it migrated.
  test.each([
    ['a drill key that cascades', (sql: string) => sql.replace(
      'references pilot.drill_library(organization_id, drill_id),\n  constraint pilot_drill_easier_links_easier_drill_fk',
      'references pilot.drill_library(organization_id, drill_id) on delete cascade,\n  constraint pilot_drill_easier_links_easier_drill_fk'), 'constraints_ready'],
    ['a pair index that also holds removed links', (sql: string) => sql.replace(
      'easier_lineage_id)\n  where removed_at is null;', 'easier_lineage_id);'), 'indexes_ready'],
    ['a guard that never refuses', (sql: string) => sql.replace(/as \$drill_easier_links_guard\$[\s\S]*\$drill_easier_links_guard\$;/,
      'as $drill_easier_links_guard$ begin return new; end; $drill_easier_links_guard$;'), 'guard_ready'],
    ['the guard switched to replica-only', (sql: string) => `${sql}\nalter table pilot.drill_easier_links enable replica trigger trg_drill_easier_links_guard;\n`, 'trigger_ready'],
  ])("the real runner's readiness refuses a database made with %s", async (_label, sabotage, failing) => {
    const sabotaged = sabotage(migrationSql);
    expect(sabotaged).not.toBe(migrationSql);
    const apply = await runner();
    const bare = await recreateDatabase(`${DATABASE_NAME}_sabotaged`);
    try {
      await fullSchemaApply(bare, sabotaged);
      // The real migration replaces the guard and re-creates the trigger, so
      // only the table and index sabotages survive applying it; the guard and
      // trigger sabotages are checked as made.
      const real = failing === 'guard_ready' || failing === 'trigger_ready' ? 'select 1' : migrationSql;
      await expect(apply(bare, real)).rejects.toThrow(new RegExp(`^DRILL_EASIER_LINKS_NOT_READY:.*${failing}`));
    } finally {
      await bare.end();
    }
  });
});

/** Base schema plus every migration in its applied order, the given SQL in this one's place. */
async function fullSchemaApply(bare: Client, sql: string) {
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const files = await (fullSchema.listMigrationFiles as (dir: string) => Promise<string[]>)(INFRA_DIR);
  await bare.query(await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8'));
  for (const file of files) {
    await bare.query(file === MIGRATION_FILE ? sql : await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
  }
}
