// Real PostgreSQL contract test for pilot_slice_postgres_nutrition_recovery_alerts_migration.sql (lane NUTRI-2, N2-2b:
// pilot.nutrition_recovery_alerts, pilot.nutrition_recovery_alert_actions and pilot.nutrition_recovery_rule_runs).
//
// What needs a real database to prove: at most one alert per athlete, rule and window end (so a re-run is idempotent); an alert's
// band source naming a real gym or athlete setting by a real key, and never both; an override that must carry a reason and a
// hold_placed action that must carry a hold (and no other action may); the status and error class of a run agreeing; the shapes and
// bounds (NaN refused); the cascade with the athlete in one statement (alerts, their actions, runs and holds together); a re-run that
// converges and leaves stored rows untouched; nothing destructive in the file; and the runner's readiness refusing each object it did
// not produce. Spins up the disposable local embedded Postgres the other migration suites use. It never connects to production or staging.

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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-nutrition-recovery-alerts-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-nutrition-recovery-alerts-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_nutrition_recovery_alerts_migration.sql';

const ORG = 'org-alerts';
const OTHER_ORG = 'org-alerts-other';
const COACH = 'acct-alerts-coach';
const OTHER_COACH = 'acct-alerts-coach-other';
const ATHLETE = 'ATH-ALERTS-1';
const OTHER_ATHLETE = 'ATH-ALERTS-2';

const CHECK_VIOLATION = '23514';
const FK_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';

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

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  // The whole schema in the `all` order, which includes this migration.
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  for (const [org, coach] of [[ORG, COACH], [OTHER_ORG, OTHER_COACH]]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [coach, org],
    );
    // The same athlete id in a second gym: the keys must still keep the gyms apart.
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
         emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Rules Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
      [org, ATHLETE, coach],
    );
  }
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Other Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG, OTHER_ATHLETE, COACH],
  );
  return client;
}


const ALERTS = 'nutrition_recovery_alerts';
const ACTIONS = 'nutrition_recovery_alert_actions';
const RUNS = 'nutrition_recovery_rule_runs';

async function addGymSetting(client: Client, id: string, org = ORG) {
  await client.query(
    `insert into pilot.nutrition_recovery_gym_rule_settings (organization_id, setting_id, rule_key, enabled, drafts_hold, source_key, set_by_account_id, set_by_role, set_at)
     values ($1, $2, 'sleep_below_target', true, false, 'S3', $3, 'coach', now())`, [org, id, COACH]);
}
async function addAthleteSetting(client: Client, id: string, athlete = ATHLETE, org = ORG) {
  await client.query(
    `insert into pilot.nutrition_recovery_athlete_rule_settings (organization_id, setting_id, athlete_id, rule_key, enabled, drafts_hold, source_key, set_by_account_id, set_by_role, set_at)
     values ($1, $2, $3, 'sleep_below_target', true, false, 'S3', $4, 'coach', now())`, [org, id, athlete, COACH]);
}

interface AlertValues { id: string; org?: string; athlete?: string; rule?: string; observed?: unknown; threshold?: unknown; unit?: unknown; start?: string; end?: string; source?: unknown; gym?: unknown; ath?: unknown }
function addAlert(client: Client, v: AlertValues) {
  return client.query(
    `insert into pilot.${ALERTS} (organization_id, alert_id, athlete_id, rule_key, observed_value, threshold_value, unit, window_start, window_end, source_key,
       gym_setting_id, athlete_setting_id, raised_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())`,
    [v.org ?? ORG, v.id, v.athlete ?? ATHLETE, v.rule ?? 'sleep_below_target', v.observed === undefined ? 6.4 : v.observed, v.threshold === undefined ? 8 : v.threshold,
      v.unit === undefined ? 'hours' : v.unit, v.start ?? '2026-12-12', v.end ?? '2026-12-18', v.source === undefined ? 'S3' : v.source,
      v.gym === undefined ? null : v.gym, v.ath === undefined ? null : v.ath],
  );
}

interface ActionValues { id: string; org?: string; alert?: string; action?: string; reason?: unknown; hold?: unknown; role?: string }
function addAction(client: Client, v: ActionValues) {
  return client.query(
    `insert into pilot.${ACTIONS} (organization_id, action_id, alert_id, action, reason, hold_id, acted_by_account_id, acted_by_role, acted_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, now())`,
    [v.org ?? ORG, v.id, v.alert ?? 'al1', v.action ?? 'acknowledged', v.reason === undefined ? null : v.reason, v.hold === undefined ? null : v.hold, COACH, v.role ?? 'coach'],
  );
}

function addRun(client: Client, v: { id: string; athlete?: string; status?: string; error?: unknown; start?: string; finish?: string }) {
  return client.query(
    `insert into pilot.${RUNS} (organization_id, run_id, athlete_id, started_at, finished_at, status, error_class)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [ORG, v.id, v.athlete ?? ATHLETE, v.start ?? '2026-12-18T20:00:00Z', v.finish ?? '2026-12-18T20:00:01Z', v.status ?? 'ok', v.error === undefined ? null : v.error],
  );
}

async function addHold(client: Client, id: string, athlete = ATHLETE) {
  await client.query(
    `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation, placed_by_account_id, placed_by_role)
     values ($1, $2, $3, 'all_training', 'fatigue', 'Take a rest day', $4, 'coach')`, [ORG, id, athlete, COACH]);
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string } | null> {
  return promise.then(
    () => null,
    (error: { code?: string; constraint?: string }) => ({ code: error.code, constraint: error.constraint }),
  );
}
const ck = (table: string, name: string) => `pilot_${table}_${name}`;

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

describe('nutrition recovery alerts migration (NUTRI-2 N2-2b)', () => {
  test('applies on top of the full schema; re-applying through the runner is a no-op and keeps stored rows', async () => {
    const client = await freshDatabase('na_rerun');
    try {
      await addAlert(client, { id: 'al1' });
      await addAction(client, { id: 'ac1', alert: 'al1', action: 'acknowledged' });
      await addRun(client, { id: 'r1' });
      const snapshot = async () => ({
        alerts: (await client.query(`select * from pilot.${ALERTS} order by alert_id`)).rows,
        actions: (await client.query(`select * from pilot.${ACTIONS} order by action_id`)).rows,
        runs: (await client.query(`select * from pilot.${RUNS} order by run_id`)).rows,
      });
      const before = await snapshot();
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect(await snapshot()).toEqual(before);
      const counts = await client.query(
        `select c.relname, count(*)::int as n from pg_constraint k join pg_class c on c.oid = k.conrelid
          where c.relnamespace = to_regnamespace('pilot') and c.relname in ('${ALERTS}', '${ACTIONS}', '${RUNS}') and k.contype in ('p', 'u', 'f', 'c', 'x', 't')
          group by c.relname order by c.relname`,
      );
      expect(counts.rows).toEqual([{ relname: ACTIONS, n: 8 }, { relname: ALERTS, n: 10 }, { relname: RUNS, n: 5 }]);
    } finally {
      await client.end();
    }
  });

  test('the file is additive: it drops, truncates and deletes nothing, and alters no earlier table', () => {
    const code = migrationSql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\bdrop\s+(table|column|constraint|index)\b/i);
    expect(code).not.toMatch(/\b(truncate|delete\s+from)\b/i);
    expect(code).not.toMatch(/^\s*(begin|commit)\s*;/im);
    expect(code).not.toMatch(/alter\s+table\s+pilot\.(?!nutrition_recovery_(alerts|alert_actions|rule_runs))/i);
  });

  test('alerts: shapes and bounds are enforced, NaN is refused, and one alert per athlete, rule and window end', async () => {
    const client = await freshDatabase('na_alerts');
    try {
      await addAlert(client, { id: 'ok' });
      await addAlert(client, { id: 'no-threshold', rule: 'checkin_fatigue_band', threshold: null });
      await addAlert(client, { id: 'edge', rule: 'abc', observed: 999999999, threshold: -999999999, end: '2026-12-12' });
      const bad: Array<[string, Partial<AlertValues>, string]> = [
        ['rule key upper case', { rule: 'Sleep' }, 'rule_key_check'],
        ['rule key too short', { rule: 'ab' }, 'rule_key_check'],
        ['observed NaN', { observed: 'NaN' }, 'values_check'],
        ['blank unit', { unit: '  ' }, 'unit_check'],
        ['unit too long', { unit: 'u'.repeat(41) }, 'unit_check'],
        ['window reversed', { start: '2026-12-19', end: '2026-12-18' }, 'window_check'],
        ['blank source', { source: '' }, 'source_key_check'],
      ];
      for (const [label, values, check] of bad) {
        expect({ label, ...(await refusal(addAlert(client, { id: `bad-${label}`, rule: 'other_rule', ...values }))) })
          .toEqual({ label, code: CHECK_VIOLATION, constraint: ck(ALERTS, check) });
      }
      expect((await refusal(addAlert(client, { id: 'null-observed', observed: null })))?.code).toBe('23502');
      // Past the column's own range (numeric(12,3): nine whole digits) PostgreSQL refuses before the check (22003); NaN passes the type and is refused by the check.
      expect((await refusal(addAlert(client, { id: 'too-big', rule: 'big_rule', observed: 1000000000 })))?.code).toBe('22003');
      expect((await refusal(addAlert(client, { id: 'too-small', rule: 'small_rule', threshold: -1000000000 })))?.code).toBe('22003');
      // The same athlete, rule and window end is the same alert (idempotent raising); another end, rule, athlete or gym is not.
      expect(await refusal(addAlert(client, { id: 'again' }))).toEqual({ code: UNIQUE_VIOLATION, constraint: 'idx_nutrition_recovery_alerts_athlete_rule_day' });
      await addAlert(client, { id: 'next-day', end: '2026-12-19' });
      await addAlert(client, { id: 'other-athlete', athlete: OTHER_ATHLETE });
      await addAlert(client, { id: 'other-gym', org: OTHER_ORG });
    } finally {
      await client.end();
    }
  });

  test('alerts: the band\'s setting is a real gym or athlete setting, never both', async () => {
    const client = await freshDatabase('na_settings');
    try {
      await addGymSetting(client, 'gs1'); await addAthleteSetting(client, 'as1');
      await addAlert(client, { id: 'by-gym', gym: 'gs1' });
      await addAlert(client, { id: 'by-athlete', rule: 'other_rule', ath: 'as1' });
      expect(await refusal(addAlert(client, { id: 'both', rule: 'a_third', gym: 'gs1', ath: 'as1' }))).toEqual({ code: CHECK_VIOLATION, constraint: ck(ALERTS, 'one_setting_check') });
      expect(await refusal(addAlert(client, { id: 'ghost-gym', rule: 'a_fourth', gym: 'no-such' }))).toEqual({ code: FK_VIOLATION, constraint: ck(ALERTS, 'gym_setting_fk') });
      expect(await refusal(addAlert(client, { id: 'ghost-ath', rule: 'a_fifth', ath: 'no-such' }))).toEqual({ code: FK_VIOLATION, constraint: ck(ALERTS, 'athlete_setting_fk') });
      // Another gym's setting id is not this gym's setting.
      await addGymSetting(client, 'gs-other', OTHER_ORG);
      expect(await refusal(addAlert(client, { id: 'cross-gym', rule: 'a_sixth', gym: 'gs-other' }))).toEqual({ code: FK_VIOLATION, constraint: ck(ALERTS, 'gym_setting_fk') });
    } finally {
      await client.end();
    }
  });

  test('actions: acknowledged, overridden (with a reason), hold_placed (with a hold) and nothing else', async () => {
    const client = await freshDatabase('na_actions');
    try {
      await addAlert(client, { id: 'al1' });
      await addHold(client, 'h1');
      await addAction(client, { id: 'a1', action: 'acknowledged' });
      await addAction(client, { id: 'a2', action: 'acknowledged', reason: 'saw it' });
      await addAction(client, { id: 'a3', action: 'overridden', reason: 'travelling, sleep is normal for her' });
      await addAction(client, { id: 'a4', action: 'hold_placed', hold: 'h1', reason: 'rest day' });
      const bad: Array<[string, Partial<ActionValues>, string]> = [
        ['unknown action', { action: 'dismissed' }, 'action_check'],
        ['override without a reason', { action: 'overridden' }, 'override_reason_check'],
        ['override with a blank reason', { action: 'overridden', reason: '   ' }, 'override_reason_check'],
        ['hold_placed without a hold', { action: 'hold_placed' }, 'hold_check'],
        ['an acknowledgement naming a hold', { action: 'acknowledged', hold: 'h1' }, 'hold_check'],
        ['reason too long', { action: 'acknowledged', reason: 'r'.repeat(501) }, 'reason_check'],
        ['athlete as the actor', { role: 'athlete' }, 'role_check'],
      ];
      for (const [label, values, check] of bad) {
        expect({ label, ...(await refusal(addAction(client, { id: `bad-${label}`, ...values }))) }).toEqual({ label, code: CHECK_VIOLATION, constraint: ck(ACTIONS, check) });
      }
      expect(await refusal(addAction(client, { id: 'ghost-hold', action: 'hold_placed', hold: 'no-such-hold' }))).toEqual({ code: FK_VIOLATION, constraint: ck(ACTIONS, 'hold_fk') });
      expect(await refusal(addAction(client, { id: 'ghost-alert', alert: 'no-such-alert' }))).toEqual({ code: FK_VIOLATION, constraint: ck(ACTIONS, 'alert_fk') });
      // Newest by action_seq, even for rows written in one transaction; the identity cannot be set by hand.
      await client.query('begin');
      await addAction(client, { id: 'x1' }); await addAction(client, { id: 'x2', action: 'overridden', reason: 'again' });
      await client.query('commit');
      expect((await client.query(`select action_id from pilot.${ACTIONS} where alert_id = 'al1' order by action_seq desc limit 1`)).rows).toEqual([{ action_id: 'x2' }]);
      expect((await refusal(client.query(
        `insert into pilot.${ACTIONS} (organization_id, action_id, alert_id, action, acted_by_account_id, acted_by_role, acted_at, action_seq)
         values ($1, 'forced', 'al1', 'acknowledged', 'x', 'coach', now(), 1)`, [ORG],
      )))?.code).toBe('428C9');
    } finally {
      await client.end();
    }
  });

  test('rule runs: ok has no error class, failed has one; the finish is not before the start', async () => {
    const client = await freshDatabase('na_runs');
    try {
      await addRun(client, { id: 'ok' });
      await addRun(client, { id: 'failed', status: 'failed', error: 'TimeoutError' });
      await addRun(client, { id: 'same-instant', start: '2026-12-18T20:00:00Z', finish: '2026-12-18T20:00:00Z' });
      const bad: Array<[string, Parameters<typeof addRun>[1], string]> = [
        ['ok with an error class', { id: 'b2', error: 'Oops' }, 'error_check'],
        ['failed without an error class', { id: 'b3', status: 'failed' }, 'error_check'],
        ['failed with a blank error class', { id: 'b4', status: 'failed', error: '  ' }, 'error_check'],
        ['error class too long', { id: 'b5', status: 'failed', error: 'e'.repeat(81) }, 'error_check'],
        ['finish before start', { id: 'b6', start: '2026-12-18T20:00:02Z', finish: '2026-12-18T20:00:01Z' }, 'time_check'],
      ];
      for (const [label, values, check] of bad) {
        expect({ label, ...(await refusal(addRun(client, values))) }).toEqual({ label, code: CHECK_VIOLATION, constraint: ck(RUNS, check) });
      }
      // An unknown status fails the status check and the error-class check together; PostgreSQL names one of them.
      const unknown = await refusal(addRun(client, { id: 'b1', status: 'running' }));
      expect(unknown?.code).toBe(CHECK_VIOLATION);
      expect(unknown?.constraint).toMatch(/rule_runs_(status|error)_check$/);
      expect(await refusal(addRun(client, { id: 'ghost', athlete: 'ATH-NOT-THERE' }))).toEqual({ code: FK_VIOLATION, constraint: ck(RUNS, 'athlete_fk') });
      // The latest run per athlete is the newest by run_seq.
      expect((await client.query(`select run_id from pilot.${RUNS} where athlete_id = $1 order by run_seq desc limit 1`, [ATHLETE])).rows).toEqual([{ run_id: 'same-instant' }]);
    } finally {
      await client.end();
    }
  });

  test('deleting an athlete removes their alerts, the actions on them, their runs and their holds in one statement, and only theirs', async () => {
    const client = await freshDatabase('na_cascade');
    try {
      await addAlert(client, { id: 'al1' }); await addHold(client, 'h1');
      await addAction(client, { id: 'a1', alert: 'al1', action: 'hold_placed', hold: 'h1' });
      await addAction(client, { id: 'a2', alert: 'al1', action: 'acknowledged' });
      await addRun(client, { id: 'r1' });
      await addAlert(client, { id: 'al2', athlete: OTHER_ATHLETE }); await addAction(client, { id: 'a3', alert: 'al2' }); await addRun(client, { id: 'r2', athlete: OTHER_ATHLETE });
      await addAlert(client, { id: 'al1', org: OTHER_ORG });
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      expect((await client.query(`select organization_id, alert_id from pilot.${ALERTS} order by 1, 2`)).rows).toEqual([{ organization_id: ORG, alert_id: 'al2' }, { organization_id: OTHER_ORG, alert_id: 'al1' }]);
      expect((await client.query(`select action_id from pilot.${ACTIONS} order by 1`)).rows).toEqual([{ action_id: 'a3' }]);
      expect((await client.query(`select run_id from pilot.${RUNS} order by 1`)).rows).toEqual([{ run_id: 'r2' }]);
      expect((await client.query('select count(*)::int as n from pilot.training_holds where organization_id = $1', [ORG])).rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });

  test('deleting an athlete whose alerts cite their own settings and a gym setting removes everything in one statement (the settings keys are deferred too)', async () => {
    const client = await freshDatabase('na_cascade_settings');
    try {
      await addGymSetting(client, 'gs1'); await addAthleteSetting(client, 'as1'); await addAthleteSetting(client, 'as2', OTHER_ATHLETE);
      await addAlert(client, { id: 'by-athlete-setting', ath: 'as1' });
      await addAlert(client, { id: 'by-gym-setting', rule: 'other_rule', gym: 'gs1' });
      await addAlert(client, { id: 'other', athlete: OTHER_ATHLETE, ath: 'as2' });
      await addAction(client, { id: 'a1', alert: 'by-athlete-setting' });
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      expect((await client.query(`select alert_id from pilot.${ALERTS} where organization_id = $1 order by 1`, [ORG])).rows).toEqual([{ alert_id: 'other' }]);
      expect((await client.query('select setting_id from pilot.nutrition_recovery_athlete_rule_settings where organization_id = $1 order by 1', [ORG])).rows).toEqual([{ setting_id: 'as2' }]);
      // The gym setting stays: it is the gym's, not the athlete's.
      expect((await client.query('select setting_id from pilot.nutrition_recovery_gym_rule_settings where organization_id = $1', [ORG])).rows).toEqual([{ setting_id: 'gs1' }]);
      expect((await client.query(`select count(*)::int as n from pilot.${ACTIONS}`)).rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses an object it did not produce', async () => {
    const weakened: Array<[string, string, string, string]> = [
      ['an override check that admits no reason', ACTIONS, ck(ACTIONS, 'override_reason_check'), "check (action in ('acknowledged', 'overridden', 'hold_placed'))"],
      ['a hold check that admits a hold on any action', ACTIONS, ck(ACTIONS, 'hold_check'), 'check (true)'],
      ['an error check that admits a failed run without a class', RUNS, ck(RUNS, 'error_check'), "check (status in ('ok', 'failed'))"],
      ['a values bound at a trillion', ALERTS, ck(ALERTS, 'values_check'), 'check (observed_value < 1000000000000)'],
    ];
    for (const [label, table, name, replacement] of weakened) {
      const client = await freshDatabase('na_ready');
      try {
        await client.query(`alter table pilot.${table} drop constraint ${name}`);
        await client.query(`alter table pilot.${table} add constraint ${name} ${replacement}`);
        const outcome = await applyRunner(client, migrationSql).then(() => 'accepted', (error: Error) => error.message);
        expect({ label, outcome: outcome.slice(0, 40) }).toEqual({ label, outcome: expect.stringMatching(/^NUTRITION_RECOVERY_ALERTS_NOT_READY/) });
        expect({ label, rows: (await client.query(`select 1 from pilot.${table}`)).rowCount }).toEqual({ label, rows: 0 });
      } finally {
        await client.end();
      }
    }
    for (const [index, [table, column]] of [[ALERTS, ''], [ACTIONS, 'action_seq'], [RUNS, 'run_seq']].entries()) {
      if (!column) continue;
      const plain = await freshDatabase('na_ready_identity');
      try {
        await plain.query(`alter table pilot.${table} alter column ${column} drop identity`);
        await expect(applyRunner(plain, migrationSql)).rejects.toThrow(new RegExp(`\\bt${index}_${column}_column_ready`));
      } finally {
        await plain.end();
      }
    }
    // The one-alert-per-day index made non-unique is refused.
    const client = await freshDatabase('na_ready_index');
    try {
      await client.query('drop index pilot.idx_nutrition_recovery_alerts_athlete_rule_day');
      await client.query('create index idx_nutrition_recovery_alerts_athlete_rule_day on pilot.nutrition_recovery_alerts (organization_id, athlete_id, rule_key, window_end)');
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(/idx_nutrition_recovery_alerts_athlete_rule_day_ready/);
    } finally {
      await client.end();
    }
  });
});
