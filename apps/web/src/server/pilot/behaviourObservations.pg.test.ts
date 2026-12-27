// Real PostgreSQL proof of the learning loop's writer (lane L49,
// behaviourObservations.ts): a report's session, drill and episode keys are
// built from records of this gym; a second coach's report of the same moment
// joins its episode; a coach's own second report revises their first; a
// training attempt is its own episode and must be this athlete's; the
// database's refusals come back as the coach-readable reason.
//
// Spins up the disposable local-only embedded Postgres the other suites use.
// It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { closePool } from './db';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-behaviour-writer-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_behaviour_writer';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-bw-1';
const OTHER_ORG = 'org-bw-2';
const COACH = 'acct-bw-coach';
const SECOND_COACH = 'acct-bw-coach-2';
const THIRD_COACH = 'acct-bw-coach-3';
const OTHER_GYM_COACH = 'acct-bw-other';
const ATHLETE = 'ath-bw-1';
const TEAMMATE = 'ath-bw-2';
// A fixture key written straight to the table; keys the app makes are minted (bk_<hex>).
const KEY = 'bk_fixture_drops_hand';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let writer: typeof import('./behaviourObservations');

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
        return;
      }
      server.close(() => reject(new Error('Could not determine a free port')));
    });
  });
}

const base = {
  organizationId: ORG,
  athleteId: ATHLETE,
  behaviourKey: KEY,
  observerAccountId: COACH,
  authorRole: 'coach',
  session: { runId: 'run-bw-1' },
  context: { drillId: 'drill-bw-1' },
  taskConstraint: 'controlled',
  polarity: 'occurrence',
  attributionTarget: 'athlete',
  attributionCertainty: 'probable',
};

beforeAll(async () => {
  PG_PORT = await freePort();
  serverProcess = spawn(
    process.execPath,
    [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  ) as ChildProcessByStdio<null, Readable, Readable>;
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += String(chunk);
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
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  db = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>)(db, {
    infraDir: INFRA_DIR,
  });

  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, 'Punxsy Prominence', 'active'), ($2, 'Other Gym', 'active')`,
    [ORG, OTHER_ORG],
  );
  for (const [accountId, role, organizationId] of [
    [COACH, 'coach', ORG], [SECOND_COACH, 'coach', ORG], [THIRD_COACH, 'coach', ORG], [OTHER_GYM_COACH, 'coach', OTHER_ORG],
  ]) {
    await db.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`,
      [accountId, role, organizationId],
    );
    await db.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`,
      [accountId, organizationId, role],
    );
  }
  await db.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
        emergency_contact, active_flag, coach_id, created_at, updated_at, deleted_at)
     values ($1, $2, 'Rosa Ortiz', '2012-04-03', 'youth-60', 'active', 'Guardian', true, $4, now(), now(), null),
            ($1, $3, 'Sam Rivera', '2011-02-09', 'youth-65', 'active', 'Guardian', true, $4, now(), now(), null)`,
    [ORG, ATHLETE, TEAMMATE, COACH],
  );
  // The drill's discipline must exist for this gym (drill_library_discipline_fk).
  await db.query(
    `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
     values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`,
    [ORG],
  );
  await db.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, name, category, target_behavior, purpose,
        standard_setup, execution, what_good_looks_like, what_bad_looks_like, contact_level, skill_id)
     values ($1, 'drill-bw-1', 'lineage-bw-1', 'Jab return', 'technical', 'b', 'p', 's', 'e', 'g', 'bad', 'none', 'SK-JAB-01')`,
    [ORG],
  );
  // Another gym's real run, drill and attempt: each must read as "not in this gym", as a missing one does.
  await db.query(
    `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
     values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`,
    [OTHER_ORG],
  );
  await db.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, name, category, target_behavior, purpose,
        standard_setup, execution, what_good_looks_like, what_bad_looks_like, contact_level, skill_id)
     values ($1, 'drill-bw-x', 'lineage-bw-x', 'Theirs', 'technical', 'b', 'p', 's', 'e', 'g', 'bad', 'none', 'SK-JAB-01')`,
    [OTHER_ORG],
  );
  await db.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
        run_state, started_at, ended_at)
     values ($1, 'run-bw-x', null, null, $2, current_date, 'completed', now() - interval '1 hour', now())`,
    [OTHER_ORG, OTHER_GYM_COACH],
  );
  // Live: a report under a session run is made while it runs (SWEEP-RACE-1).
  await db.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
        run_state, started_at, ended_at)
     values ($1, 'run-bw-1', null, null, $2, current_date, 'in_progress', now() - interval '1 hour', null)`,
    [ORG, COACH],
  );
  await db.query(
    `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
     values ($1, $2, 'Drops lead hand after the jab', 'SK-JAB-01', $3)`,
    [ORG, KEY, COACH],
  );
  await db.query(
    `insert into pilot.training_attempts
       (organization_id, attempt_id, athlete_id, recorded_by_account_id, context_type, metric_kind, direction, achieved_value)
     values ($1, 'att-bw-1', $2, $3, 'session', 'reps', 'at_least', 12),
            ($1, 'att-bw-teammate', $4, $3, 'session', 'reps', 'at_least', 10)`,
    [ORG, ATHLETE, COACH, TEAMMATE],
  );

  // A run that delivered a script: block blk-bw-1 runs drill-bw-1. Another
  // script's block, and a drill no block of that script runs, were not in it.
  await db.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, name, category, target_behavior, purpose,
        standard_setup, execution, what_good_looks_like, what_bad_looks_like, contact_level, skill_id, version, superseded_at)
     values ($1, 'drill-bw-1-v2', 'lineage-bw-1', 'Jab return, other version', 'technical', 'b', 'p', 's', 'e', 'g', 'bad', 'none', 'SK-JAB-01', 2, now()),
            ($1, 'drill-bw-2', 'lineage-bw-2', 'Slip and counter', 'technical', 'b', 'p', 's', 'e', 'g', 'bad', 'none', 'SK-JAB-01', 1, null)`,
    [ORG],
  );
  for (const [scriptId, blockId, drillId] of [['scr-bw-1', 'blk-bw-1', 'drill-bw-1'], ['scr-bw-2', 'blk-bw-2', 'drill-bw-2']]) {
    await db.query(
      `insert into pilot.session_scripts (organization_id, script_id, lineage_id, version, name, total_minutes, created_by_account_id)
       values ($1, $2, $2, 1, $2, 10, $3)`,
      [ORG, scriptId, COACH],
    );
    await db.query(
      `insert into pilot.session_script_blocks
         (organization_id, block_id, script_id, block_order, start_offset_min, end_offset_min, block_label,
          what_to_say, block_kind, drill_id)
       values ($1, $2, $3, 1, 0, 10, 'Block', 'say', 'drill_round', $4)`,
      [ORG, blockId, scriptId, drillId],
    );
  }
  // Another coach's: a coach has one live run at a time.
  await db.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
        run_state, started_at, ended_at, current_block_id)
     values ($1, 'run-bw-2', 'scr-bw-1', 1, $2, current_date, 'in_progress', now() - interval '1 hour', null, 'blk-bw-1')`,
    [ORG, SECOND_COACH],
  );

  // Who a coach marked present (Jason 2026-10-18, "A: Strict (Rec.)"): both
  // athletes on run-bw-1; on run-bw-2 the athlete, and the teammate's mark taken back.
  await db.query(
    `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
     values ($1, 'run-bw-1', $2, $4, 'coach'), ($1, 'run-bw-1', $3, $4, 'coach'),
            ($1, 'run-bw-2', $2, $4, 'coach'), ($1, 'run-bw-2', $3, $4, 'coach')`,
    [ORG, ATHLETE, TEAMMATE, COACH],
  );
  await db.query(
    `update pilot.session_run_athletes set removed_at = now(), removed_by_account_id = $3
      where organization_id = $1 and run_id = 'run-bw-2' and athlete_id = $2`,
    [ORG, TEAMMATE, COACH],
  );

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it).
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  writer = await import('./behaviourObservations');
});

afterAll(async () => {
  await closePool().catch(() => {});
  await db?.end().catch(() => {});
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

describe('the behaviour-name list', () => {
  test('a coach adds a name under a skill and the server mints its key; no skill code, or a visitor, is refused', async () => {
    const key = await writer.createBehaviourKey({
      organizationId: ORG, label: '  Keeps a low guard ', skillId: 'SK-GUARD-01', improvementDirection: 'decrease', createdByAccountId: COACH, createdByRole: 'coach',
    });
    expect(key).toEqual(expect.objectContaining({ label: 'Keeps a low guard', status: 'active' }));
    expect(key.behaviour_key).toMatch(/^bk_[0-9a-f]{16}$/);
    await expect(writer.createBehaviourKey({
      organizationId: ORG, label: 'No skill', skillId: 'jab', improvementDirection: 'decrease', createdByAccountId: COACH, createdByRole: 'coach',
    })).rejects.toThrow('skill code');
    await expect(writer.createBehaviourKey({
      organizationId: ORG, label: 'Made-up skill', skillId: 'SK-FAKE-99', improvementDirection: 'decrease', createdByAccountId: COACH, createdByRole: 'coach',
    })).rejects.toThrow('skill graph');
    // One name, one key: the same words under the same skill, from another
    // coach or a retried save, return the name already on the list.
    const again = await writer.createBehaviourKey({
      organizationId: ORG, label: 'keeps a LOW guard', skillId: 'SK-GUARD-01', improvementDirection: 'decrease', createdByAccountId: SECOND_COACH, createdByRole: 'coach',
    });
    expect(again.behaviour_key).toBe(key.behaviour_key);
    const otherSkill = await writer.createBehaviourKey({
      organizationId: ORG, label: 'Keeps a low guard', skillId: 'SK-GUARD-02', improvementDirection: 'decrease', createdByAccountId: COACH, createdByRole: 'coach',
    });
    expect(otherSkill.behaviour_key).not.toBe(key.behaviour_key);
    await expect(writer.createBehaviourKey({
      organizationId: ORG, label: 'From elsewhere', skillId: 'SK-JAB-01', improvementDirection: 'decrease', createdByAccountId: OTHER_GYM_COACH, createdByRole: 'coach',
    })).rejects.toThrow('Only staff of this gym');
    expect((await writer.listBehaviourKeys(ORG)).map((row) => row.behaviour_key).sort())
      .toEqual([KEY, key.behaviour_key, otherSkill.behaviour_key].sort());
  });

  test('which way is better: an add must say it; a stored name can be told it and corrected, each change audited without the label', async () => {
    const audits = async (key: string) => (await db.query(
      `select actor_account_id, actor_role, event_type, details from pilot.audit_events
        where organization_id = $1 and entity_type = 'behaviour_key' and entity_id = $2 order by created_at`, [ORG, key],
    )).rows;
    const stored = async (key: string) => (await writer.listBehaviourKeys(ORG)).find((row) => row.behaviour_key === key)?.improvement_direction;
    const add = (improvementDirection: unknown, createdByAccountId = COACH) => writer.createBehaviourKey({
      organizationId: ORG, label: 'Steps out after the cross', skillId: 'SK-CROSS-01', improvementDirection, createdByAccountId, createdByRole: 'coach',
    });
    const before = (await writer.listBehaviourKeys(ORG)).length;
    for (const missing of [undefined, null, '', 'better', 'constructor']) {
      await expect(add(missing)).rejects.toMatchObject({ status: 400, message: expect.stringContaining('which way is better') });
    }
    expect(await writer.listBehaviourKeys(ORG)).toHaveLength(before);

    const added = await add('increase');
    expect(added.improvement_direction).toBe('increase');
    // A retried save is the same name; the other way round is refused and changes nothing.
    expect((await add('increase', SECOND_COACH)).behaviour_key).toBe(added.behaviour_key);
    await expect(add('decrease', SECOND_COACH)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('more often') });
    expect(await stored(added.behaviour_key)).toBe('increase');
    expect(await audits(added.behaviour_key)).toEqual([]);

    const setFrom = (behaviourKey: string, from: unknown, improvementDirection: unknown, organizationId = ORG) => writer.setBehaviourKeyDirection({
      organizationId, behaviourKey, from, improvementDirection, accountId: SECOND_COACH, role: 'coach',
    });
    /** As a screen that shows what is stored now sends it. */
    const set = async (behaviourKey: string, improvementDirection: unknown, organizationId = ORG) => (
      setFrom(behaviourKey, (await stored(behaviourKey)) ?? null, improvementDirection, organizationId));
    // A screen that showed none, or the other way, does not overwrite what someone has said since.
    await expect(setFrom(added.behaviour_key, null, 'decrease')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('more often') });
    for (const from of [undefined, '', 'better', 0, ['increase']]) {
      await expect(setFrom(added.behaviour_key, from, 'decrease')).rejects.toMatchObject({ status: 400 });
    }
    expect(await stored(added.behaviour_key)).toBe('increase');
    expect((await set(added.behaviour_key, 'decrease')).improvement_direction).toBe('decrease');
    // The same save sent again is already so.
    expect((await setFrom(added.behaviour_key, 'increase', 'decrease')).improvement_direction).toBe('decrease');
    await set(added.behaviour_key, 'decrease');
    const change = (from: string | null, to: string) => ({
      actor_account_id: SECOND_COACH, actor_role: 'coach', event_type: 'update', details: { improvement_direction: { from, to } },
    });
    expect(await audits(added.behaviour_key)).toEqual([change('increase', 'decrease')]);
    await expect(set(added.behaviour_key, null)).rejects.toMatchObject({ status: 400 });
    for (const key of ['bk_not_here', 'bk_\u0000', '']) await expect(setFrom(key, null, 'decrease')).rejects.toMatchObject({ status: 404 });
    await expect(set(added.behaviour_key, 'increase', OTHER_ORG)).rejects.toMatchObject({ status: 404 });
    expect(await stored(added.behaviour_key)).toBe('decrease');

    // The change and its record land together: with the audit row refused, the direction stands as it was.
    await db.query(`alter table pilot.audit_events add constraint fixture_no_key_audit check (entity_type <> 'behaviour_key') not valid`);
    await expect(set(added.behaviour_key, 'increase')).rejects.toMatchObject({ constraint: 'fixture_no_key_audit' });
    await db.query('alter table pilot.audit_events drop constraint fixture_no_key_audit');
    expect(await stored(added.behaviour_key)).toBe('decrease');
    expect(await audits(added.behaviour_key)).toHaveLength(1);

    // One transaction wrote both: an audit row on its own connection would carry another transaction's id.
    const written = async (table: string, where: string) => (await db.query(`select xmin::text as tx from pilot.${table} where ${where} = $1`, [added.behaviour_key])).rows;
    expect(await written('audit_events', 'entity_id')).toEqual(await written('behaviour_keys', 'behaviour_key'));

    // A change someone else has not committed yet is waited for, so the answer and the record are about what it left.
    const during = async (change: string, act: () => Promise<unknown>) => {
      await db.query('begin');
      await db.query('update pilot.behaviour_keys set improvement_direction = $2 where behaviour_key = $1', [added.behaviour_key, change]);
      const settled = act().then((value) => ({ value }), (error: unknown) => ({ error }));
      for (let i = 0; i < 200; i += 1) {
        // From this open transaction pg_locks is still read live.
        if ((await db.query('select 1 from pg_locks where not granted')).rows.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await db.query('commit');
      return settled;
    };
    expect(await during('increase', () => add('decrease'))).toMatchObject({ error: { status: 409 } });
    await set(added.behaviour_key, 'decrease');
    const recorded = (await audits(added.behaviour_key)).length;
    expect(await during('increase', () => setFrom(added.behaviour_key, 'increase', 'decrease'))).toMatchObject({ value: { improvement_direction: 'decrease' } });
    expect((await audits(added.behaviour_key)).slice(recorded)).toEqual([change('increase', 'decrease')]);

    // While a direction is being changed, a report that only refers to the name does not wait for it.
    await db.query('begin');
    await db.query('select 1 from pilot.behaviour_keys where organization_id = $1 and behaviour_key = $2 for key share', [ORG, added.behaviour_key]);
    await set(added.behaviour_key, 'increase');
    await db.query('commit');
    await set(added.behaviour_key, 'decrease');

    // A name from before the column says nothing until staff do: adding it again says it.
    await db.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
       values ($1, 'bk_from_before', 'Resets the feet', 'SK-CROSS-01', $2)`, [ORG, COACH],
    );
    expect(await stored('bk_from_before')).toBeNull();
    const again = await writer.createBehaviourKey({
      organizationId: ORG, label: 'resets the feet', skillId: 'SK-CROSS-01', improvementDirection: 'increase', createdByAccountId: SECOND_COACH, createdByRole: 'coach',
    });
    expect(again).toMatchObject({ behaviour_key: 'bk_from_before', improvement_direction: 'increase' });
    expect(await audits('bk_from_before')).toEqual([change(null, 'increase')]);

    // The purge can leave names alike. One that agrees is given back; with none, one that disagrees is refused
    // rather than its silent twin being told the opposite.
    const twin = (key: string, direction: string | null) => db.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, improvement_direction, created_by_account_id)
       values ($1, $2, '[name] leans in', 'SK-CROSS-01', $3, $4)`, [ORG, key, direction, COACH],
    );
    const addTwin = () => writer.createBehaviourKey({
      organizationId: ORG, label: '[name] leans in', skillId: 'SK-CROSS-01', improvementDirection: 'decrease', createdByAccountId: COACH, createdByRole: 'coach',
    });
    await twin('bk_twin_silent', null);
    await twin('bk_twin_more', 'increase');
    await expect(addTwin()).rejects.toMatchObject({ status: 409 });
    expect(await stored('bk_twin_silent')).toBeNull();
    await twin('bk_twin_less', 'decrease');
    expect((await addTwin()).behaviour_key).toBe('bk_twin_less');
  });

  test('two coaches adding one new name in opposite ways at once: one name, and the second is told', async () => {
    const add = (improvementDirection: string, createdByAccountId: string) => writer.createBehaviourKey({
      organizationId: ORG, label: 'Rolls under the hook', skillId: 'SK-HOOK-01', improvementDirection, createdByAccountId, createdByRole: 'coach',
    });
    // The first add is held part-way: it has the name's lock and its row is not committed.
    await db.query('begin');
    await db.query(
      `select pg_advisory_xact_lock(hashtextextended('pilot.behaviour_keys|' || $1 || '|SK-HOOK-01|' || lower('Rolls under the hook'), 0))`, [ORG],
    );
    await db.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, improvement_direction, created_by_account_id)
       values ($1, 'bk_first_in', 'Rolls under the hook', 'SK-HOOK-01', 'increase', $2)`, [ORG, COACH],
    );
    const second = add('decrease', SECOND_COACH).then((value) => ({ value }), (error: unknown) => ({ error }));
    // Waits for it, or, without the lock, has long since added its own.
    for (let i = 0; i < 100 && (await db.query('select 1 from pg_locks where not granted')).rows.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await db.query('commit');
    expect(await second).toMatchObject({ error: { status: 409 } });
    expect((await writer.listBehaviourKeys(ORG)).filter((row) => row.label === 'Rolls under the hook').map((row) => row.behaviour_key)).toEqual(['bk_first_in']);
  });

  test('before the direction migration is applied, the list still reads, with nobody having said', async () => {
    await db.query('begin');
    await db.query('alter table pilot.behaviour_keys rename column improvement_direction to not_there_yet');
    await db.query('commit');
    try {
      const rows = await writer.listBehaviourKeys(ORG);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.improvement_direction === null)).toBe(true);
    } finally {
      await db.query('alter table pilot.behaviour_keys rename column not_there_yet to improvement_direction');
    }
  });
});

describe('a behaviour report', () => {
  test('carries run, drill and a fresh episode, at the unmarked view quality', async () => {
    const row = await writer.recordBehaviourObservation({ ...base, note: 'NOTE-BW-1 dropped it twice' });
    expect(row).toEqual(expect.objectContaining({
      session_key: 'run:run-bw-1',
      // Keyed by the drill's lineage, so a re-versioned drill stays one context.
      task_context_key: 'drill:lineage-bw-1',
      episode_id: expect.stringMatching(/^ep:[0-9a-f-]{36}$/),
      source_quality: 'moderate',
      fatigue_context: 'unknown',
      behaviour_label: 'Drops lead hand after the jab',
      supersedes_observation_id: null,
    }));
  });

  test("a second coach joins the moment; the first coach's second report revises their first", async () => {
    const first = await writer.recordBehaviourObservation({ ...base, session: { date: '2026-10-18' }, context: { attemptContext: 'open_floor' } });
    const second = await writer.recordBehaviourObservation({
      ...base, session: { date: '2026-10-18' }, context: { attemptContext: 'open_floor' },
      observerAccountId: SECOND_COACH, sameMomentAs: first.observation_id, polarity: 'counterexample', viewQuality: 'clear',
    });
    expect(second.episode_id).toBe(first.episode_id);
    expect(second.supersedes_observation_id).toBeNull();
    expect(second.source_quality).toBe('high');
    const revision = await writer.recordBehaviourObservation({
      ...base, session: { date: '2026-10-18' }, context: { attemptContext: 'open_floor' },
      sameMomentAs: first.observation_id, polarity: 'counterexample',
    });
    expect(revision.episode_id).toBe(first.episode_id);
    expect(revision.supersedes_observation_id).toBe(first.observation_id);
    // The revision keeps the moment's own time, not the time it was written.
    expect(revision.observed_at).toEqual(first.observed_at);
    // Even when a time is sent with it.
    const sentLate = await writer.recordBehaviourObservation({
      ...base, session: { date: '2026-10-18' }, context: { attemptContext: 'open_floor' },
      observerAccountId: SECOND_COACH, sameMomentAs: first.observation_id, observedAt: '2026-01-01T00:00:00Z',
    });
    expect(sentLate.observed_at).toEqual(first.observed_at);
    // A third call by the same coach revises the revision, never the original twice.
    const again = await writer.recordBehaviourObservation({
      ...base, session: { date: '2026-10-18' }, context: { attemptContext: 'open_floor' },
      sameMomentAs: first.observation_id,
    });
    expect(again.supersedes_observation_id).toBe(revision.observation_id);
  });

  test("a logged attempt is its own episode, and must be this athlete's", async () => {
    const row = await writer.recordBehaviourObservation({ ...base, trainingAttemptId: 'att-bw-1' });
    expect(row.episode_id).toBe(`attempt:att-bw-1:${KEY}`);
    // The same attempt can show a second behaviour: its own episode.
    const hook = await writer.createBehaviourKey({
      organizationId: ORG, label: 'Squares up on the hook', skillId: 'SK-HOOK-01', improvementDirection: 'decrease', createdByAccountId: COACH, createdByRole: 'coach',
    });
    const other = await writer.recordBehaviourObservation({
      ...base, behaviourKey: hook.behaviour_key, trainingAttemptId: 'att-bw-1',
    });
    expect(other.episode_id).toBe(`attempt:att-bw-1:${hook.behaviour_key}`);
    await expect(writer.recordBehaviourObservation({ ...base, trainingAttemptId: 'att-bw-teammate' }))
      .rejects.toThrow("not this athlete's");
    await expect(writer.recordBehaviourObservation({ ...base, trainingAttemptId: 'att-bw-1', sameMomentAs: row.observation_id }))
      .rejects.toThrow('not both');
  });

  test("the same moment must be this athlete's moment", async () => {
    const mine = await writer.recordBehaviourObservation(base);
    await expect(writer.recordBehaviourObservation({ ...base, athleteId: TEAMMATE, sameMomentAs: mine.observation_id }))
      .rejects.toThrow("not this athlete's");
  });

  test('refusals come back as reasons', async () => {
    await expect(writer.recordBehaviourObservation({ ...base, session: { runId: 'run-nowhere' } })).rejects.toThrow('session run');
    await expect(writer.recordBehaviourObservation({ ...base, context: { drillId: 'drill-nowhere' } })).rejects.toThrow('drill');
    await expect(writer.recordBehaviourObservation({ ...base, context: { attemptContext: 'backyard' } })).rejects.toThrow('context must be one of');
    await expect(writer.recordBehaviourObservation({ ...base, session: { date: '18/10/2026' } })).rejects.toThrow('YYYY-MM-DD');
    await expect(writer.recordBehaviourObservation({ ...base, session: { date: '2026-02-31' } })).rejects.toThrow('YYYY-MM-DD');
    await expect(writer.recordBehaviourObservation({ ...base, observedAt: 'March 7' })).rejects.toThrow('ISO 8601');
    await expect(writer.recordBehaviourObservation({ ...base, observedAt: '2026-10-18T17:30:00' })).rejects.toThrow('with its offset');
    await expect(writer.recordBehaviourObservation({ ...base, observedAt: '2026-02-31T10:00:00Z' })).rejects.toThrow('ISO 8601');
    await expect(writer.recordBehaviourObservation({ ...base, observedAt: '2096-10-18T17:30:00Z' })).rejects.toThrow('in the future');
    // Another gym's real records read exactly as missing ones.
    await expect(writer.recordBehaviourObservation({ ...base, session: { runId: 'run-bw-x' } })).rejects.toThrow('session run is not in this gym');
    await expect(writer.recordBehaviourObservation({ ...base, context: { drillId: 'drill-bw-x' } })).rejects.toThrow('not in this gym');
    await expect(writer.recordBehaviourObservation({ ...base, polarity: 'bad' })).rejects.toThrow('polarity must be one of');
    await expect(writer.recordBehaviourObservation({ ...base, behaviourKey: 'not_on_the_list' })).rejects.toThrow('active list');
    await expect(writer.recordBehaviourObservation({ ...base, observerAccountId: OTHER_GYM_COACH })).rejects.toThrow('Only staff of this gym');
    await expect(writer.recordBehaviourObservation({ ...base, note: 'x'.repeat(2001) })).rejects.toThrow('at most 2000');
  });

  test("the athlete's reports list newest first, as written", async () => {
    const rows = await writer.listBehaviourObservations(ORG, ATHLETE);
    expect(rows.length).toBe(9);
    const times = rows.map((row) => Date.parse(row.observed_at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(await writer.listBehaviourObservations(ORG, TEAMMATE)).toEqual([]);
    expect(await writer.listBehaviourObservations(OTHER_ORG, ATHLETE)).toEqual([]);
  });
});

describe('a report filed under a session run names what that run delivered', () => {
  const underRun = { ...base, session: { runId: 'run-bw-2' } };

  test("a drill one of the run's blocks runs, by lineage, or one of its blocks, is accepted", async () => {
    expect((await writer.recordBehaviourObservation({ ...underRun, context: { drillId: 'drill-bw-1' } })).task_context_key)
      .toBe('drill:lineage-bw-1');
    // Another version of the same drill (same lineage) is still the drill the block ran.
    expect((await writer.recordBehaviourObservation({ ...underRun, context: { drillId: 'drill-bw-1-v2' } })).task_context_key)
      .toBe('drill:lineage-bw-1');
    expect((await writer.recordBehaviourObservation({ ...underRun, context: { blockId: 'blk-bw-1' } })).task_context_key)
      .toBe('drill:lineage-bw-1');
  });

  test("a drill or block of this gym that the run did not deliver is refused", async () => {
    await expect(writer.recordBehaviourObservation({ ...underRun, context: { drillId: 'drill-bw-2' } }))
      .rejects.toThrow('That drill was not part of that session run.');
    await expect(writer.recordBehaviourObservation({ ...underRun, context: { blockId: 'blk-bw-2' } }))
      .rejects.toThrow('That session block was not part of that session run.');
  });

  test('a run with no script, and a day, have no plan on record: the gym check alone', async () => {
    await expect(writer.recordBehaviourObservation({ ...base, context: { drillId: 'drill-bw-2' } })).resolves
      .toEqual(expect.objectContaining({ session_key: 'run:run-bw-1' }));
    await expect(writer.recordBehaviourObservation({ ...base, session: { date: '2026-10-18' }, context: { blockId: 'blk-bw-2' } }))
      .resolves.toEqual(expect.objectContaining({ session_key: 'day:2026-10-18' }));
  });
});

describe('a report filed under a session run is about an athlete marked present on it', () => {
  test('an athlete never marked, or whose mark was taken back, is refused; a day is not checked', async () => {
    // run-bw-3 delivered nothing and marked no one.
    await db.query(
      `insert into pilot.session_script_runs
         (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
          run_state, started_at, ended_at)
       values ($1, 'run-bw-3', null, null, $2, current_date, 'in_progress', now() - interval '1 hour', null)`,
      [ORG, THIRD_COACH],
    );
    await expect(writer.recordBehaviourObservation({ ...base, session: { runId: 'run-bw-3' } }))
      .rejects.toThrow('That athlete is not marked present in that session run. Presence is marked on the live run screen.');
    await expect(writer.recordBehaviourObservation({ ...base, athleteId: TEAMMATE, session: { runId: 'run-bw-2' } }))
      .rejects.toThrow('That athlete is not marked present in that session run. Presence is marked on the live run screen.');
    await expect(writer.recordBehaviourObservation({ ...base, athleteId: TEAMMATE, session: { runId: 'run-bw-1' } }))
      .resolves.toEqual(expect.objectContaining({ athlete_id: TEAMMATE, session_key: 'run:run-bw-1' }));
    await expect(writer.recordBehaviourObservation({
      ...base, athleteId: TEAMMATE, session: { date: '2026-10-18' }, context: { attemptContext: 'open_floor' },
    })).resolves.toEqual(expect.objectContaining({ session_key: 'day:2026-10-18' }));
  });
});

describe('a report after class (SWEEP-RACE-1; Overwatch 8093955153 Q1 A)', () => {
  // null: a run recorded after the fact, before live runs were tracked (always of a script).
  test.each(['completed', 'abandoned', null])('under a run that is %s it is refused and nothing is written; filed against the day it saves', async (state) => {
    const runId = `run-bw-ended-${state}`;
    await db.query(
      `insert into pilot.session_script_runs
         (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
          run_state, started_at, ended_at)
       values ($1, $2, case when $4::text is null then 'scr-bw-1' end, case when $4::text is null then 1 end, $3, current_date, $4::text,
               case when $4::text is not null then now() - interval '1 hour' end, case when $4::text is not null then now() end)`,
      [ORG, runId, COACH, state],
    );
    await db.query(
      `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
       values ($1, $2, $3, $4, 'coach')`,
      [ORG, runId, ATHLETE, COACH],
    );
    const refusal = await writer.recordBehaviourObservation({ ...base, session: { runId } }).catch((error: unknown) => error);
    expect(refusal).toMatchObject({ message: 'That session run has ended.', status: 400 });
    const written = await db.query(
      'select 1 from pilot.behaviour_observations where organization_id = $1 and session_key = $2',
      [ORG, `run:${runId}`],
    );
    expect(written.rows).toEqual([]);
    await expect(writer.recordBehaviourObservation({ ...base, session: { date: '2026-10-18' } }))
      .resolves.toEqual(expect.objectContaining({ session_key: 'day:2026-10-18' }));
  });
});

// Last: it files a report of its own, which the lists above count.
describe('retiring a behaviour name (SIA-01)', () => {
  test('retiring a name moves its status and nothing else, once, audited without the label; reports keep their key', async () => {
    const add = () => writer.createBehaviourKey({
      organizationId: ORG, label: 'Crosses the feet', skillId: 'SK-GUARD-01', improvementDirection: 'decrease', createdByAccountId: COACH, createdByRole: 'coach',
    });
    const { behaviour_key: key } = await add();
    const row = async () => (await db.query(`select to_jsonb(k) as row from pilot.behaviour_keys k where organization_id = $1 and behaviour_key = $2`, [ORG, key])).rows[0].row;
    const audits = async () => (await db.query(
      `select actor_account_id, actor_role, event_type, details from pilot.audit_events
        where organization_id = $1 and entity_type = 'behaviour_key' and entity_id = $2`, [ORG, key],
    )).rows;
    const retire = (behaviourKey = key, organizationId = ORG) => writer.retireBehaviourKey({ organizationId, behaviourKey, accountId: SECOND_COACH, role: 'coach' });
    const filed = await writer.recordBehaviourObservation({ ...base, behaviourKey: key });
    const before = await row();

    await expect(retire(key, OTHER_ORG)).rejects.toMatchObject({ status: 404 });
    for (const unknown of ['bk_not_here', 'bk_\u0000', '']) await expect(retire(unknown)).rejects.toMatchObject({ status: 404 });
    expect(await row()).toEqual(before);

    // The change and its record land together: with the audit row refused, the name stays active.
    await db.query(`alter table pilot.audit_events add constraint fixture_no_key_audit check (entity_type <> 'behaviour_key') not valid`);
    await expect(retire()).rejects.toMatchObject({ constraint: 'fixture_no_key_audit' });
    await db.query('alter table pilot.audit_events drop constraint fixture_no_key_audit');
    expect(await row()).toEqual(before);

    expect(await retire()).toMatchObject({ behaviour_key: key, status: 'retired' });
    expect(await row()).toEqual({ ...before, status: 'retired' });
    expect(await retire()).toMatchObject({ behaviour_key: key, status: 'retired' });
    expect(await audits()).toEqual([{
      actor_account_id: SECOND_COACH, actor_role: 'coach', event_type: 'update', details: { status: { from: 'active', to: 'retired' } },
    }]);

    expect((await db.query('select behaviour_key from pilot.behaviour_observations where observation_id = $1', [filed.observation_id])).rows)
      .toEqual([{ behaviour_key: key }]);
    await expect(writer.recordBehaviourObservation({ ...base, behaviourKey: key })).rejects.toThrow('not on the active list');
    await expect(writer.setBehaviourKeyDirection({
      organizationId: ORG, behaviourKey: key, from: 'decrease', improvementDirection: 'increase', accountId: COACH, role: 'coach',
    })).rejects.toMatchObject({ status: 409, message: 'That behaviour name is retired.' });
    expect((await row()).improvement_direction).toBe('decrease');
    // The same words again are a new name: the retired one is not brought back.
    const again = await add();
    expect(again.behaviour_key).not.toBe(key);
    expect((await row()).status).toBe('retired');
  });
});
