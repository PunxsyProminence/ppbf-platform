// The gym admin withdraws a catalog drill (lane DRILLOUT-1, D26: an AI decision
// made under Jason's words of 2026-12-11, not his own ruling), against a real
// database: every version goes inactive, nothing is deleted, issued and
// completed work keep their record, one audit row is written, the readers of
// OD-2026-09-19-001 / -002 follow, only an active organization admin of THIS
// gym may do it, it is refused while the gym runs the drill (App Overwatch,
// answer A on #2696), and it holds against the gym bringing the drill into use
// at the same moment (GO item 3).
//
// Spins up the same disposable, local-only embedded Postgres the other pg
// suites use. It NEVER connects to production or staging.


import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

let activeClient: Client | null = null;
let activeConnectionString: string | null = null;
// One shared client answers query/queryOne, so the reads a caller runs at once
// (Promise.all) are queued here rather than sent to the client together, which
// pg deprecates.
let mockQueue: Promise<unknown> = Promise.resolve();
function mockSerialized(text: string, params: unknown[]) {
  const run = mockQueue.then(() => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return activeClient.query(text, params);
  });
  mockQueue = run.catch(() => undefined);
  return run;
}

// withTransaction opens its own connection, as db.ts's pool does, so a refused
// withdrawal's ROLLBACK is a real one, and a race is two real connections.
jest.mock('./db', () => ({
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeConnectionString) throw new Error('test bug: no active embedded database');
    const own = new Client({ connectionString: activeConnectionString });
    await own.connect();
    try {
      await own.query('BEGIN');
      try {
        const result = await fn({ query: (text: string, values: unknown[]) => own.query(text, values) });
        await own.query('COMMIT');
        return result;
      } catch (error) {
        await own.query('ROLLBACK').catch(() => {});
        throw error;
      }
    } finally {
      await own.end();
    }
  }),
  query: jest.fn(async (text: string, params: unknown[] = []) => (await mockSerialized(text, params)).rows),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => (await mockSerialized(text, params)).rows[0] ?? null),
}));

import { editLibraryDrill, parseDrillLibraryEdit } from './drillLibraryEdit';
import { listDrillLibrary, listReferenceLifecycles } from './drillLibraryV3';
import { DRILL_ALREADY_WITHDRAWN_CODE, DRILL_BUSY_CODE, DRILL_IN_USE_CODE, withdrawLibraryDrill } from './drillLibraryWithdraw';
import { withTransaction } from './db';
import { promoteReferenceDrill, ReferenceDrillWithdrawnError, updateDrill } from './drills';
import { resolveAssignmentDrillInstruction } from './assignmentDrillInstruction';
import { getDrillAssignmentById } from './progression';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-drill-library-withdraw-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const DATABASE_NAME = 'ppbf_test_drill_library_withdraw';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let gymCount = 0;
let drillCount = 0;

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

interface Gym { org: string; admin: string; coach: string; owner: string; lapsed: string; athlete: string }

/** A gym: an organization admin, a coach, the platform owner (a member here too), an admin whose membership lapsed, an athlete. */
async function newGym(): Promise<Gym> {
  gymCount += 1;
  const org = `org-wd-${gymCount}`;
  const gym: Gym = { org, admin: `admin-${org}`, coach: `coach-${org}`, owner: `owner-${org}`, lapsed: `lapsed-${org}`, athlete: `ath-${org}` };
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
  await client.query(
    `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
     values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`,
    [org],
  );
  for (const [accountId, role, active] of [
    [gym.admin, 'organization_admin', true],
    [gym.coach, 'coach', true],
    [gym.owner, 'platform_owner', true],
    [gym.lapsed, 'organization_admin', false],
  ] as const) {
    await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [accountId, role, org]);
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)`,
      [accountId, org, role === 'platform_owner' ? 'organization_admin' : role, active],
    );
  }
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Assigned Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [org, gym.athlete, gym.coach],
  );
  return gym;
}

/** One catalog drill with two versions (v1 superseded, both active, as a revision leaves them), each with its own children. */
async function seedDrill(org: string, id?: string): Promise<{ v1: string; v2: string }> {
  drillCount += 1;
  const v1 = id ?? `drl_wd_${drillCount}`;
  const v2 = `${v1}_v2`;
  for (const [drillId, version] of [[v1, 1], [v2, 2]] as const) {
    if (version === 2) {
      await client.query('update pilot.drill_library set superseded_at = now() where organization_id = $1 and drill_id = $2', [org, v1]);
    }
    await client.query(
      `insert into pilot.drill_library
         (organization_id, drill_id, lineage_id, version, supersedes_drill_id, name, discipline, category, difficulty,
          target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like,
          common_errors, corrections, equipment_needed, field_provenance, created_by_account_id, created_by_role)
       values ($1,$2,$3,$4,$5,$6,'boxing','footwork','intermediate','Target.','Purpose.','Setup.','Execution.',
               'Good.','Bad.','Errors.','Corrections.','Gloves','Long Road practice','acct-import','organization_admin')`,
      [org, drillId, v1, version, version === 2 ? v1 : null, `Withdraw Drill ${drillCount}`],
    );
    for (const [level, start] of [['A', false], ['B', true], ['C', false]] as const) {
      await client.query(
        `insert into pilot.drill_scale_levels (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description)
         values ($1,$2,$3,$4,$5,$6)`,
        [org, `scl_${drillId}_${level}`, drillId, level, start, `Level ${level}.`],
      );
    }
    await client.query(
      `insert into pilot.drill_stop_rules (organization_id, stop_rule_id, drill_id, ordinal, condition_text, rule_kind)
       values ($1,$2,$3,1,'Stop on dizziness.','fatigue')`,
      [org, `stp_${drillId}`, drillId],
    );
    await client.query(
      `insert into pilot.drill_cues (organization_id, cue_id, drill_id, cue_text, cue_family, focus_type)
       values ($1,$2,$3,'Eyes up','stance','external')`,
      [org, `cue_${drillId}`, drillId],
    );
  }
  return { v1, v2 };
}

/** The gym's operational drill pinning a catalog version, as a promotion leaves it. */
async function adopt(org: string, referenceDrillId: string, active: boolean): Promise<string> {
  const drillId = `op_${referenceDrillId}`;
  await client.query(
    // With a cue: a restore is judged by the cue rule before the restore guard.
    `insert into pilot.drills (organization_id, drill_id, name, category, focus, active, lineage_id, reference_drill_id, version, cues)
     values ($1,$2,$3,'bagwork','Focus.',$4,$2,$5,1,array['Hands up'])`,
    [org, drillId, `Gym ${referenceDrillId}`, active, referenceDrillId],
  );
  return drillId;
}

async function assign(gym: Gym, assignmentId: string, operationalDrillId: string, status: string): Promise<void> {
  await client.query(
    `insert into pilot.drill_assignments
       (assignment_id, organization_id, gap_id, athlete_id, assigned_by_account_id, drill_id, drill_name, drill_description, status)
     values ($1,$2,null,$3,$4,$5,'As typed','Typed on the day.',$6)`,
    [assignmentId, gym.org, gym.athlete, gym.coach, operationalDrillId, status],
  );
}

async function athleteOpens(org: string, assignmentId: string) {
  const assignment = await getDrillAssignmentById(org, assignmentId);
  if (!assignment) throw new Error(`test bug: ${assignmentId}`);
  return resolveAssignmentDrillInstruction(org, assignment, 'athlete');
}

/** Every row of the tables a withdrawal must not change but for `active`, as text, so any other change shows. */
async function snapshot(org: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const table of ['drill_scale_levels', 'drill_stop_rules', 'drill_cues', 'drills', 'drill_assignments', 'assignment_completions']) {
    const { rows } = await client.query(`select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as h, count(*)::int as n from pilot.${table} t where organization_id = $1`, [org]);
    out[table] = `${rows[0].n}:${rows[0].h}`;
  }
  const { rows } = await client.query(
    `select md5(coalesce(string_agg((to_jsonb(t) - 'active' - 'updated_at')::text, '|' order by t.drill_id), '')) as h, count(*)::int as n
       from pilot.drill_library t where organization_id = $1`,
    [org],
  );
  out.drill_library = `${rows[0].n}:${rows[0].h}`;
  return out;
}

async function activeOf(org: string, lineageId: string): Promise<Record<string, boolean>> {
  const { rows } = await client.query('select drill_id, active from pilot.drill_library where organization_id = $1 and lineage_id = $2 order by drill_id', [org, lineageId]);
  return Object.fromEntries(rows.map((row) => [row.drill_id, row.active]));
}

async function withdrawAudits(org: string) {
  return (await client.query(
    `select event_type, actor_account_id, actor_role, entity_type, entity_id, details from pilot.audit_events
      where organization_id = $1 and entity_type = 'drill_library' and details->>'action' = 'withdraw' order by created_at`,
    [org],
  )).rows;
}

function withdraw(gym: Gym, drillId: string, accountId = gym.admin) {
  return withdrawLibraryDrill({ organizationId: gym.org, actorAccountId: accountId, actorRole: 'organization_admin', drillId });
}

async function rejection(promise: Promise<unknown>): Promise<{ status?: number; code?: string; message: string; reason?: string }> {
  try {
    await promise;
  } catch (error) {
    const e = error as { status?: number; code?: string; message: string; reason?: string };
    return { status: e.status, code: e.code, message: e.message, reason: e.reason };
  }
  throw new Error('expected a rejection');
}

/** Waits until `count` backends are waiting on a lock, so the order of the race is the test's, not the scheduler's. */
async function waitForLockWaiters(count: number): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    const { rows } = await client.query(
      `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if (rows[0].n >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`test bug: ${count} lock waiter(s) never appeared`);
}

/**
 * Waits until the withdrawal has met a busy row and started again at least once
 * (each attempt is one withTransaction), so the order of the race is the test's.
 */
async function waitForRetry(attemptsBefore: number): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if ((withTransaction as jest.Mock).mock.calls.length >= attemptsBefore + 2) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('test bug: the withdrawal never retried');
}

async function session(): Promise<Client> {
  const own = new Client({ connectionString: activeConnectionString as string });
  await own.connect();
  return own;
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => { stderrOutput += chunk.toString(); });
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
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });
  serverProcess.stdout.resume();

  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const applyFullSchema = helper.applyFullSchema as (c: Client, opts?: { infraDir?: string }) => Promise<unknown>;
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${DATABASE_NAME}`);
  await admin.query(`create database ${DATABASE_NAME}`);
  await admin.end();
  client = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  activeClient = client;
  activeConnectionString = connectionStringFor(DATABASE_NAME);
});

afterAll(async () => {
  activeClient = null;
  activeConnectionString = null;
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
  await fs.rm(DATA_DIR, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
});

describe('withdrawing a catalog drill', () => {
  it('withdraws every version, deletes nothing, writes one audit row, and the readers follow', async () => {
    const gym = await newGym();
    const { v1, v2 } = await seedDrill(gym.org);
    // The gym adopted v1 and retired it; an athlete still has open work and finished work on it.
    const op = await adopt(gym.org, v1, false);
    await assign(gym, `asg-open-${gym.org}`, op, 'in_progress');
    await assign(gym, `asg-done-${gym.org}`, op, 'completed');
    // Open work keeps its instruction on a retired drill (OD-2026-09-19-002 point 1).
    expect((await athleteOpens(gym.org, `asg-open-${gym.org}`)).state).toBe('available');
    expect((await listDrillLibrary(gym.org)).map((row) => row.drill_id)).toContain(v2);
    const before = await snapshot(gym.org);

    const result = await withdraw(gym, v1);

    expect(result).toEqual({ drill_id: v2, lineage_id: v1, name: expect.any(String), withdrawn_drill_ids: [v1, v2].sort() });
    expect(await activeOf(gym.org, v1)).toEqual({ [v1]: false, [v2]: false });
    // Nothing else changed: every child row, the gym's drill, the assignments and the catalog rows but for `active`.
    expect(await snapshot(gym.org)).toEqual(before);
    expect(await withdrawAudits(gym.org)).toEqual([{
      event_type: 'update', actor_account_id: gym.admin, actor_role: 'organization_admin', entity_type: 'drill_library', entity_id: v2,
      details: { action: 'withdraw', lineage_id: v1, withdrawn_drill_ids: [v1, v2].sort() },
    }]);
    // The catalog browse drops it; the lifecycle reads the withdrawn states.
    expect((await listDrillLibrary(gym.org)).map((row) => row.drill_id)).not.toContain(v2);
    const lifecycles = await listReferenceLifecycles(gym.org, [v1, v2]);
    expect(lifecycles[v2]?.state).toBe('unavailable');
    // A withdrawn reference is withheld from every athlete read, open work included (OD-2026-09-19-002 point 2).
    expect((await athleteOpens(gym.org, `asg-open-${gym.org}`)).state).not.toBe('available');
    expect((await athleteOpens(gym.org, `asg-done-${gym.org}`)).state).not.toBe('available');
    // Restore of the retired adoption is now refused (drills.ts restore guard).
    const refused = await rejection(updateDrill({ organizationId: gym.org, drillId: op, active: true }));
    expect(refused.reason).toBe('reference_withdrawn');
  });

  it('is refused while this gym runs the drill, and writes nothing', async () => {
    const gym = await newGym();
    const { v1, v2 } = await seedDrill(gym.org);
    await adopt(gym.org, v1, true); // the gym runs the OLDER version
    const before = await snapshot(gym.org);
    const refused = await rejection(withdraw(gym, v2));
    expect(refused).toMatchObject({ status: 409, code: DRILL_IN_USE_CODE });
    expect(refused.message).toMatch(/Retire the gym's drill first/);
    expect(await activeOf(gym.org, v1)).toEqual({ [v1]: true, [v2]: true });
    expect(await snapshot(gym.org)).toEqual(before);
    expect(await withdrawAudits(gym.org)).toEqual([]);
  });

  it('is refused a second time, with no second audit row', async () => {
    const gym = await newGym();
    const { v1 } = await seedDrill(gym.org);
    await withdraw(gym, v1);
    expect(await rejection(withdraw(gym, v1))).toMatchObject({ status: 409, code: DRILL_ALREADY_WITHDRAWN_CODE });
    expect(await withdrawAudits(gym.org)).toHaveLength(1);
  });

  it.each(['coach', 'owner', 'lapsed'] as const)('refuses the %s account in the database, and writes nothing', async (who) => {
    const gym = await newGym();
    const { v1, v2 } = await seedDrill(gym.org);
    const refused = await rejection(withdraw(gym, v1, gym[who]));
    expect(refused.status).toBe(403);
    expect(refused.message).not.toContain(gym[who]);
    expect(await activeOf(gym.org, v1)).toEqual({ [v1]: true, [v2]: true });
    expect(await withdrawAudits(gym.org)).toEqual([]);
  });

  it("never reaches another gym's drill", async () => {
    const gymA = await newGym();
    const gymB = await newGym();
    const shared = `drl_wd_shared_${gymA.org}`;
    const b = await seedDrill(gymB.org, shared);
    // Not in gym A's library: not found, and gym B's rows are untouched.
    expect(await rejection(withdraw(gymA, shared))).toMatchObject({ status: 404 });
    // The same id in both gyms: withdrawing it in A leaves B's.
    const a = await seedDrill(gymA.org, shared);
    await withdraw(gymA, a.v1);
    expect(await activeOf(gymA.org, shared)).toEqual({ [a.v1]: false, [a.v2]: false });
    expect(await activeOf(gymB.org, shared)).toEqual({ [b.v1]: true, [b.v2]: true });
    expect(await withdrawAudits(gymB.org)).toEqual([]);
  });

  it('stays withdrawn through a later in-app edit (a revision keeps it so)', async () => {
    const gym = await newGym();
    const { v1, v2 } = await seedDrill(gym.org);
    await withdraw(gym, v1);
    const edited = await editLibraryDrill({
      organizationId: gym.org,
      request: parseDrillLibraryEdit({ drill_id: v2, purpose: 'A new purpose.' }),
      actorAccountId: gym.coach,
      actorRole: 'coach',
    });
    expect(edited.changed).toBe(true);
    const all = await activeOf(gym.org, v1);
    expect(Object.values(all)).toEqual([false, false, false]);
  });
});

describe('a withdrawal racing the gym bringing the drill into use (App Overwatch GO item 3)', () => {
  it('a Promote insert still open when the withdrawal starts: the withdrawal retries until it commits, then is refused', async () => {
    const gym = await newGym();
    const { v1, v2 } = await seedDrill(gym.org);
    const promoter = await session();
    try {
      await promoter.query('begin');
      // promoteReferenceDrill's insert (drills.ts), on its own connection, not yet committed.
      await promoter.query(
        `insert into pilot.drills (organization_id, drill_id, name, category, focus, cues, difficulty, reference_drill_id)
         values ($1, 'op-race-promote', 'Raced', 'bagwork', 'Focus.', '{}'::text[], 'intermediate', $2)`,
        [gym.org, v2],
      );
      const attempts = (withTransaction as jest.Mock).mock.calls.length;
      const pending = rejection(withdraw(gym, v1));
      await waitForRetry(attempts); // the catalog row is busy (the insert's share locks)
      await promoter.query('commit');
      expect(await pending).toMatchObject({ status: 409, code: DRILL_IN_USE_CODE });
    } finally {
      await promoter.end();
    }
    expect(await activeOf(gym.org, v1)).toEqual({ [v1]: true, [v2]: true });
    expect(await withdrawAudits(gym.org)).toEqual([]);
  });

  it('a Restore holding the gym drill when the withdrawal starts: the withdrawal retries until it commits, then is refused', async () => {
    const gym = await newGym();
    const { v1, v2 } = await seedDrill(gym.org);
    const op = await adopt(gym.org, v1, false);
    const restorer = await session();
    try {
      // updateDrill's restore: lock the lineage in a statement of its own, then the guarded update.
      await restorer.query('begin');
      await restorer.query('select 1 from pilot.drills where organization_id = $1 and lineage_id = $2 for update', [gym.org, op]);
      await restorer.query('update pilot.drills set active = true, updated_at = now() where organization_id = $1 and drill_id = $2', [gym.org, op]);
      const attempts = (withTransaction as jest.Mock).mock.calls.length;
      const pending = rejection(withdraw(gym, v1));
      await waitForRetry(attempts);
      await restorer.query('commit');
      expect(await pending).toMatchObject({ status: 409, code: DRILL_IN_USE_CODE });
    } finally {
      await restorer.end();
    }
    expect(await activeOf(gym.org, v1)).toEqual({ [v1]: true, [v2]: true });
  });

  it('a Restore that starts while the withdrawal holds its locks waits, then is refused (the real updateDrill)', async () => {
    const gym = await newGym();
    const { v1 } = await seedDrill(gym.org);
    const op = await adopt(gym.org, v1, false);
    // Hold the withdrawal at its last write (the audit row) so it keeps every lock it took.
    const holder = await session();
    try {
      await holder.query('begin');
      await holder.query('lock table pilot.audit_events in share row exclusive mode');
      const withdrawing = withdraw(gym, v1);
      await waitForLockWaiters(1);
      const restoring = rejection(updateDrill({ organizationId: gym.org, drillId: op, active: true }));
      await waitForLockWaiters(2); // the restore waits on the gym drill row the withdrawal locked
      await holder.query('commit');
      await withdrawing;
      const refused = await restoring;
      expect(refused.reason).toBe('reference_withdrawn');
    } finally {
      await holder.end();
    }
    const { rows } = await client.query('select active from pilot.drills where organization_id = $1 and drill_id = $2', [gym.org, op]);
    expect(rows[0].active).toBe(false);
  });

  it("a template issue's reference check that starts while the withdrawal holds its locks waits, then reads it withdrawn", async () => {
    const gym = await newGym();
    const { v2 } = await seedDrill(gym.org);
    const holder = await session();
    const issuer = await session();
    try {
      await holder.query('begin');
      await holder.query('lock table pilot.audit_events in share row exclusive mode');
      const withdrawing = withdraw(gym, v2);
      await waitForLockWaiters(1);
      // workoutTemplates.ts assertIssueStillCurrent, word for word.
      await issuer.query('begin');
      const reading = issuer.query(
        `select drill_id, active, superseded_at from pilot.drill_library
          where organization_id = $1 and drill_id = any($2::text[])
          order by drill_id
            for share`,
        [gym.org, [v2]],
      );
      await waitForLockWaiters(2);
      await holder.query('commit');
      await withdrawing;
      const { rows } = await reading;
      expect(rows).toEqual([{ drill_id: v2, active: false, superseded_at: null }]);
      await issuer.query('rollback');
    } finally {
      await holder.end();
      await issuer.end();
    }
  });

  it('Update to newer version holding the gym drill when the withdrawal starts: no deadlock, the withdrawal retries and is refused', async () => {
    const gym = await newGym();
    const { v1, v2 } = await seedDrill(gym.org);
    const op = await adopt(gym.org, v1, true);
    const updater = await session();
    try {
      // drillVersioning.ts updateDrillToReferenceVersion's shape: lock the gym lineage, retire it, insert v2's
      // successor (whose foreign key key-share-locks the catalog row it pins).
      await updater.query('begin');
      await updater.query('select 1 from pilot.drills where organization_id = $1 and lineage_id = $2 for update', [gym.org, op]);
      const attempts = (withTransaction as jest.Mock).mock.calls.length;
      const pending = rejection(withdraw(gym, v1));
      await waitForRetry(attempts);
      await updater.query('update pilot.drills set active = false where organization_id = $1 and lineage_id = $2', [gym.org, op]);
      await updater.query(
        `insert into pilot.drills (organization_id, drill_id, name, category, focus, active, lineage_id, reference_drill_id, version, supersedes_drill_id)
         values ($1, $2, 'Gym v2', 'bagwork', 'Focus.', true, $3, $4, 2, $3)`,
        [gym.org, `${op}-2`, op, v2],
      );
      await updater.query('commit');
      expect(await pending).toMatchObject({ status: 409, code: DRILL_IN_USE_CODE });
    } finally {
      await updater.end();
    }
    expect(await activeOf(gym.org, v1)).toEqual({ [v1]: true, [v2]: true });
  });

  it('a version written while the withdrawal retries, and adopted before it gets the rows, still refuses it', async () => {
    const gym = await newGym();
    const { v1, v2 } = await seedDrill(gym.org);
    const v3 = `${v1}_v3`;
    const writer = await session();
    try {
      // An edit holds the head, writes v3, and a first-time Promote of v3 commits before the withdrawal resumes
      // (here in the same transaction, so the order is the test's).
      await writer.query('begin');
      await writer.query('select 1 from pilot.drill_library where organization_id = $1 and drill_id = $2 for update', [gym.org, v2]);
      const attempts = (withTransaction as jest.Mock).mock.calls.length;
      const pending = rejection(withdraw(gym, v1));
      await waitForRetry(attempts);
      await writer.query('update pilot.drill_library set superseded_at = now() where organization_id = $1 and drill_id = $2', [gym.org, v2]);
      await writer.query(
        // A copy of the head with the new identity laid over it, as drillLibraryEdit.ts writes a version.
        `insert into pilot.drill_library
         select (jsonb_populate_record(null::pilot.drill_library, to_jsonb(d)
                  || jsonb_build_object('drill_id', $3::text, 'version', 3, 'supersedes_drill_id', $2::text, 'superseded_at', null))).*
           from pilot.drill_library d where d.organization_id = $1 and d.drill_id = $2`,
        [gym.org, v2, v3],
      );
      await writer.query(
        `insert into pilot.drills (organization_id, drill_id, name, category, focus, lineage_id, reference_drill_id, version)
         values ($1, 'op-v3', 'Gym v3', 'bagwork', 'Focus.', 'op-v3', $2, 1)`,
        [gym.org, v3],
      );
      await writer.query('commit');
      expect(await pending).toMatchObject({ status: 409, code: DRILL_IN_USE_CODE });
    } finally {
      await writer.end();
    }
    expect(await activeOf(gym.org, v1)).toEqual({ [v1]: true, [v2]: true, [v3]: true });
    expect(await withdrawAudits(gym.org)).toEqual([]);
  });

  it('a template issue that holds the catalog row and then locks the gym drill does not deadlock with it', async () => {
    // Reviewer round 2 on #2696: workoutTemplates.ts takes the references FOR SHARE, then
    // updateDrillToReferenceVersion locks the gym's drill lineage -- the opposite order to Update to newer
    // version's. The withdrawal waits on neither while holding a lock, so both orders finish.
    const gym = await newGym();
    const { v1, v2 } = await seedDrill(gym.org);
    const op = await adopt(gym.org, v1, true);
    const issuer = await session();
    try {
      await issuer.query('begin');
      await issuer.query(
        'select drill_id from pilot.drill_library where organization_id = $1 and drill_id = any($2::text[]) order by drill_id for share',
        [gym.org, [v2]],
      );
      const attempts = (withTransaction as jest.Mock).mock.calls.length;
      const pending = rejection(withdraw(gym, v1));
      await waitForRetry(attempts);
      // The issue's next lock: the gym lineage, FOR UPDATE. It is granted (at worst after one short attempt).
      await issuer.query('select 1 from pilot.drills where organization_id = $1 and lineage_id = $2 for update', [gym.org, op]);
      await issuer.query('commit');
      expect(await pending).toMatchObject({ status: 409, code: DRILL_IN_USE_CODE });
    } finally {
      await issuer.end();
    }
  });

  it('a row held longer than the retries last: a 409 to try again, and nothing written', async () => {
    const gym = await newGym();
    const { v1, v2 } = await seedDrill(gym.org);
    const editor = await session();
    try {
      await editor.query('begin');
      await editor.query('select 1 from pilot.drill_library where organization_id = $1 and drill_id = $2 for update', [gym.org, v2]);
      expect(await rejection(withdraw(gym, v1))).toMatchObject({ status: 409, code: DRILL_BUSY_CODE });
      await editor.query('rollback');
    } finally {
      await editor.end();
    }
    expect(await activeOf(gym.org, v1)).toEqual({ [v1]: true, [v2]: true });
    expect(await withdrawAudits(gym.org)).toEqual([]);
  });

  it('a deadlock answer is tried again from the start (one withdrawal, one audit row); any other error is not', async () => {
    // Reviewer round 3 on #2696: the update and the audit insert can still meet a table lock from an
    // operator script; Postgres then answers 40P01 for the whole attempt.
    const gym = await newGym();
    const { v1, v2 } = await seedDrill(gym.org);
    const real = (withTransaction as jest.Mock).getMockImplementation()!;
    (withTransaction as jest.Mock).mockImplementationOnce(async () => {
      throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
    });
    await withdraw(gym, v1);
    expect(await activeOf(gym.org, v1)).toEqual({ [v1]: false, [v2]: false });
    expect(await withdrawAudits(gym.org)).toHaveLength(1);

    const other = await seedDrill(gym.org);
    const unique = Object.assign(new Error('duplicate key'), { code: '23505' });
    (withTransaction as jest.Mock).mockImplementationOnce(async () => {
      throw unique;
    });
    await expect(withdraw(gym, other.v1)).rejects.toBe(unique);
    expect(await activeOf(gym.org, other.v1)).toEqual({ [other.v1]: true, [other.v2]: true });
    expect((withTransaction as jest.Mock).getMockImplementation()).toBe(real);
  });
});

// App Overwatch answer A on #2696: promoteReferenceDrill asks, in its insert, that the reference is still active.
describe('Promote after a withdrawal (drills.ts promoteReferenceDrill)', () => {
  const content = { name: 'Adopted', category: 'bagwork', focus: 'Focus.', cues: [] as string[] };

  it('still promotes an active reference, pooled or on a caller\'s client, as before', async () => {
    const gym = await newGym();
    const a = await seedDrill(gym.org);
    const b = await seedDrill(gym.org);
    const pooled = await promoteReferenceDrill({ organizationId: gym.org, referenceDrillId: a.v2, ...content, name: 'Adopted A' });
    expect(pooled).toMatchObject({ reference_drill_id: a.v2, active: true });
    const caller = await session();
    try {
      await caller.query('begin');
      const onClient = await promoteReferenceDrill(
        { organizationId: gym.org, referenceDrillId: b.v2, ...content, name: 'Adopted B' },
        caller as unknown as Parameters<typeof promoteReferenceDrill>[1],
      );
      expect(onClient).toMatchObject({ reference_drill_id: b.v2, active: true });
      await caller.query('commit');
    } finally {
      await caller.end();
    }
  });

  it('refuses a reference withdrawn before the insert, and writes nothing', async () => {
    const gym = await newGym();
    const { v1, v2 } = await seedDrill(gym.org);
    await withdraw(gym, v1);
    await expect(promoteReferenceDrill({ organizationId: gym.org, referenceDrillId: v2, ...content }))
      .rejects.toBeInstanceOf(ReferenceDrillWithdrawnError);
    const { rows } = await client.query('select count(*)::int as n from pilot.drills where organization_id = $1', [gym.org]);
    expect(rows[0].n).toBe(0);
  });

  it('a Promote insert that starts while the withdrawal holds its locks waits, then is refused', async () => {
    const gym = await newGym();
    const { v1, v2 } = await seedDrill(gym.org);
    const holder = await session();
    const promoter = await session();
    try {
      await holder.query('begin');
      await holder.query('lock table pilot.audit_events in share row exclusive mode');
      const withdrawing = withdraw(gym, v1);
      await waitForLockWaiters(1);
      await promoter.query('begin');
      const promoting = rejection(promoteReferenceDrill(
        { organizationId: gym.org, referenceDrillId: v2, ...content },
        promoter as unknown as Parameters<typeof promoteReferenceDrill>[1],
      ));
      await waitForLockWaiters(2);
      await holder.query('commit');
      await withdrawing;
      expect((await promoting).message).toBe('This reference drill is retracted and cannot be promoted.');
      await promoter.query('rollback');
    } finally {
      await holder.end();
      await promoter.end();
    }
    expect(await activeOf(gym.org, v1)).toEqual({ [v1]: false, [v2]: false });
    const { rows } = await client.query('select count(*)::int as n from pilot.drills where organization_id = $1', [gym.org]);
    expect(rows[0].n).toBe(0);
  });
});
