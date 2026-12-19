// Real PostgreSQL contract test for pilot_slice_postgres_nutrition_recovery_rules_migration.sql (lane NUTRI-2, N2-2a:
// pilot.nutrition_recovery_gym_rule_settings and pilot.nutrition_recovery_athlete_rule_settings).
//
// What needs a real database to prove: the rule-key shape (not a list), the typing-slip bounds, the roles, the two required booleans;
// that a gym setting has no athlete at all (no key runs over a null) while an athlete setting keys to pilot.athletes; the row in
// force decided by the identity column even for two rows written in one transaction; the cascade with the athlete; a re-run that
// converges and leaves stored rows untouched; nothing destructive in the file; and the runner's readiness refusing each object it
// did not produce. Spins up the disposable local embedded Postgres the other migration suites use. It never connects to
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-nutrition-recovery-rules-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-nutrition-recovery-rules-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_nutrition_recovery_rules_migration.sql';

const ORG = 'org-rules';
const OTHER_ORG = 'org-rules-other';
const COACH = 'acct-rules-coach';
const OTHER_COACH = 'acct-rules-coach-other';
const ATHLETE = 'ATH-RULES-1';
const OTHER_ATHLETE = 'ATH-RULES-2';

const CHECK_VIOLATION = '23514';
const FK_VIOLATION = '23503';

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


const GYM = 'nutrition_recovery_gym_rule_settings';
const ATH = 'nutrition_recovery_athlete_rule_settings';

interface SettingValues {
  id: string; org?: string; athlete?: string; rule?: unknown; enabled?: unknown; threshold?: unknown; days?: unknown; hold?: unknown;
  source?: unknown; reason?: unknown; role?: string;
}

function addSetting(client: Client, table: typeof GYM | typeof ATH, v: SettingValues) {
  const athlete = table === ATH;
  return client.query(
    `insert into pilot.${table} (organization_id, setting_id, ${athlete ? 'athlete_id, ' : ''}rule_key, enabled, threshold, min_days, drafts_hold,
       source_key, reason, set_by_account_id, set_by_role, set_at)
     values ($1, $2, ${athlete ? '$3, ' : ''}$${athlete ? 4 : 3}, $${athlete ? 5 : 4}, $${athlete ? 6 : 5}, $${athlete ? 7 : 6}, $${athlete ? 8 : 7},
       $${athlete ? 9 : 8}, $${athlete ? 10 : 9}, $${athlete ? 11 : 10}, $${athlete ? 12 : 11}, now())`,
    [
      v.org ?? ORG, v.id, ...(athlete ? [v.athlete ?? ATHLETE] : []),
      v.rule ?? 'sleep_below_target', v.enabled === undefined ? true : v.enabled, v.threshold === undefined ? 7 : v.threshold, v.days === undefined ? 3 : v.days,
      v.hold === undefined ? false : v.hold, v.source === undefined ? 'S3' : v.source, v.reason === undefined ? null : v.reason, COACH, v.role ?? 'coach',
    ],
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

describe('nutrition recovery rule settings migration (NUTRI-2 N2-2a)', () => {
  test('applies on top of the full schema; re-applying through the runner is a no-op and keeps stored rows', async () => {
    const client = await freshDatabase('nr_rerun');
    try {
      await addSetting(client, GYM, { id: 'g1', reason: 'gym default' });
      await addSetting(client, ATH, { id: 'a1', rule: 'checkin_fatigue_band', threshold: 4 });
      const snapshot = async () => ({
        gym: (await client.query(`select * from pilot.${GYM} order by setting_id`)).rows,
        athlete: (await client.query(`select * from pilot.${ATH} order by setting_id`)).rows,
      });
      const before = await snapshot();
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect(await snapshot()).toEqual(before);
      const counts = await client.query(
        `select c.relname, count(*)::int as n from pg_constraint k join pg_class c on c.oid = k.conrelid
          where c.relnamespace = to_regnamespace('pilot') and c.relname in ('${GYM}', '${ATH}') and k.contype in ('p', 'u', 'f', 'c', 'x', 't')
          group by c.relname order by c.relname`,
      );
      expect(counts.rows).toEqual([{ relname: ATH, n: 10 }, { relname: GYM, n: 8 }]);
    } finally {
      await client.end();
    }
  });

  test('the file is additive: it drops, truncates and deletes nothing, and a gym setting has no athlete column', () => {
    const code = migrationSql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\bdrop\s+(table|column|constraint|index)\b/i);
    expect(code).not.toMatch(/\b(truncate|delete\s+from)\b/i);
    expect(code).not.toMatch(/^\s*(begin|commit)\s*;/im);
    const gymTable = code.slice(code.indexOf(`pilot.${GYM} (`), code.indexOf(`pilot.${ATH} (`));
    expect(gymTable).not.toMatch(/athlete_id/);
  });

  test.each([[GYM], [ATH]] as Array<[typeof GYM | typeof ATH]>)('%s: shape, bounds, roles and required values', async (table) => {
    const client = await freshDatabase(`nr_checks_${table === GYM ? 'gym' : 'ath'}`);
    const ck = (name: string) => `pilot_${table}_${name}`;
    try {
      await addSetting(client, table, { id: 'ok' });
      // Optional values stay null; switching a rule off is a row with enabled false.
      await addSetting(client, table, { id: 'off', enabled: false, threshold: null, days: null, reason: null });
      await addSetting(client, table, { id: 'edge-hi', threshold: 100000, days: 60 });
      await addSetting(client, table, { id: 'edge-lo', threshold: 0, days: 1, rule: 'abc' });
      await addSetting(client, table, { id: 'long-key', rule: `a${'b'.repeat(59)}` });
      const bad: Array<[string, Partial<SettingValues>, string]> = [
        ['upper-case key', { rule: 'Sleep_Below' }, 'rule_key_check'],
        ['key with a space', { rule: 'sleep below' }, 'rule_key_check'],
        ['key too short', { rule: 'ab' }, 'rule_key_check'],
        ['key too long', { rule: `a${'b'.repeat(60)}` }, 'rule_key_check'],
        ['key starts with a digit', { rule: '1sleep' }, 'rule_key_check'],
        ['threshold below 0', { threshold: -1 }, 'threshold_check'],
        ['threshold over the bound', { threshold: 100001 }, 'threshold_check'],
        ['days 0', { days: 0 }, 'min_days_check'],
        ['days 61', { days: 61 }, 'min_days_check'],
        ['blank source', { source: '  ' }, 'source_key_check'],
        ['source too long', { source: 's'.repeat(81) }, 'source_key_check'],
        ['reason too long', { reason: 'r'.repeat(501) }, 'reason_check'],
        ['athlete as the setter', { role: 'athlete' }, 'role_check'],
      ];
      for (const [label, values, check] of bad) {
        expect({ label, ...(await refusal(addSetting(client, table, { id: `bad-${label}`, ...values }))) })
          .toEqual({ label, code: CHECK_VIOLATION, constraint: ck(check) });
      }
      // The source is required on both. A gym default is always a real setting (both booleans required); an athlete row may instead
      // remove the override (all four null), and a half-null athlete row is refused by the inherit check.
      expect((await refusal(addSetting(client, table, { id: 'n3', source: null })))?.code).toBe('23502');
      if (table === GYM) {
        expect((await refusal(addSetting(client, table, { id: 'n1', enabled: null })))?.code).toBe('23502');
        expect((await refusal(addSetting(client, table, { id: 'n2', hold: null })))?.code).toBe('23502');
      } else {
        expect(await refusal(addSetting(client, table, { id: 'n1', enabled: null, threshold: 5 }))).toEqual({ code: CHECK_VIOLATION, constraint: ck('inherit_check') });
        expect(await refusal(addSetting(client, table, { id: 'n2', hold: null }))).toEqual({ code: CHECK_VIOLATION, constraint: ck('inherit_check') });
        expect(await refusal(addSetting(client, table, { id: 'n4', enabled: null, threshold: null, days: 3, hold: null }))).toEqual({ code: CHECK_VIOLATION, constraint: ck('inherit_check') });
        // Remove the override: all four null (the rule key and the source stay as the row's own words).
        await addSetting(client, table, { id: 'inherit', enabled: null, threshold: null, days: null, hold: null, reason: 'back to the gym default' });
      }
    } finally {
      await client.end();
    }
  });

  test('the row in force is the newest by the identity column, even for two rows written in one transaction; the identity cannot be set by hand', async () => {
    const client = await freshDatabase('nr_seq');
    try {
      await client.query('begin');
      await addSetting(client, ATH, { id: 'first', threshold: 6 });
      await addSetting(client, ATH, { id: 'second', threshold: 7 });
      await addSetting(client, GYM, { id: 'g-first', threshold: 6 });
      await addSetting(client, GYM, { id: 'g-second', threshold: 7 });
      await client.query('commit');
      expect((await client.query(
        `select setting_id from pilot.${ATH} where organization_id = $1 and athlete_id = $2 and rule_key = 'sleep_below_target' order by setting_seq desc limit 1`, [ORG, ATHLETE],
      )).rows).toEqual([{ setting_id: 'second' }]);
      expect((await client.query(
        `select setting_id from pilot.${GYM} where organization_id = $1 and rule_key = 'sleep_below_target' order by setting_seq desc limit 1`, [ORG],
      )).rows).toEqual([{ setting_id: 'g-second' }]);
      expect((await client.query(`select count(distinct set_at)::int as n from pilot.${ATH}`)).rows[0].n).toBe(1);
      expect((await refusal(client.query(
        `insert into pilot.${GYM} (organization_id, setting_id, rule_key, enabled, drafts_hold, source_key, set_by_account_id, set_by_role, set_at, setting_seq)
         values ($1, 'forced', 'abc', true, false, 'S1', 'x', 'coach', now(), 1)`, [ORG],
      )))?.code).toBe('428C9');
    } finally {
      await client.end();
    }
  });

  test('keys: a gym setting needs a real organization; an athlete setting needs an athlete of that gym; a delete removes only that athlete\'s rows', async () => {
    const client = await freshDatabase('nr_keys');
    try {
      expect((await refusal(addSetting(client, GYM, { id: 'x', org: 'no-such-org' })))?.code).toBe(FK_VIOLATION);
      expect(await refusal(addSetting(client, ATH, { id: 'x', athlete: 'ATH-NOT-THERE' }))).toEqual({ code: FK_VIOLATION, constraint: `pilot_${ATH}_athlete_fk` });
      expect(await refusal(addSetting(client, ATH, { id: 'x', org: OTHER_ORG, athlete: OTHER_ATHLETE }))).toEqual({ code: FK_VIOLATION, constraint: `pilot_${ATH}_athlete_fk` });
      await addSetting(client, ATH, { id: 'a' }); await addSetting(client, ATH, { id: 'b', athlete: OTHER_ATHLETE }); await addSetting(client, GYM, { id: 'g' });
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      expect((await client.query(`select setting_id from pilot.${ATH} order by 1`)).rows).toEqual([{ setting_id: 'b' }]);
      expect((await client.query(`select setting_id from pilot.${GYM} order by 1`)).rows).toEqual([{ setting_id: 'g' }]);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses an object it did not produce', async () => {
    const weakened: Array<[string, string, string, string]> = [
      ['a rule-key check that admits any text', GYM, `pilot_${GYM}_rule_key_check`, 'check (char_length(rule_key) > 0)'],
      ['a threshold bound at 10 million', ATH, `pilot_${ATH}_threshold_check`, 'check (threshold is null or threshold >= 0)'],
      ['a role check that admits the athlete', ATH, `pilot_${ATH}_role_check`, "check (set_by_role in ('coach', 'organization_admin', 'admin', 'athlete'))"],
    ];
    for (const [label, table, name, replacement] of weakened) {
      const client = await freshDatabase('nr_ready');
      try {
        await client.query(`alter table pilot.${table} drop constraint ${name}`);
        await client.query(`alter table pilot.${table} add constraint ${name} ${replacement}`);
        const outcome = await applyRunner(client, migrationSql).then(() => 'accepted', (error: Error) => error.message);
        expect({ label, outcome: outcome.slice(0, 40) }).toEqual({ label, outcome: expect.stringMatching(/^NUTRITION_RECOVERY_RULES_NOT_READY/) });
        expect({ label, rows: (await client.query(`select 1 from pilot.${table}`)).rowCount }).toEqual({ label, rows: 0 });
      } finally {
        await client.end();
      }
    }
    for (const table of [GYM, ATH]) {
      const plain = await freshDatabase('nr_ready_identity');
      try {
        await plain.query(`alter table pilot.${table} alter column setting_seq drop identity`);
        await expect(applyRunner(plain, migrationSql)).rejects.toThrow(/_setting_seq_column_ready/);
      } finally {
        await plain.end();
      }
    }
    const client = await freshDatabase('nr_ready_index');
    try {
      await client.query(`drop index pilot.idx_${ATH.replace('nutrition_recovery_athlete_rule_settings', 'nutrition_recovery_athlete_rule_settings')}_seq`);
      await client.query(`create index idx_nutrition_recovery_athlete_rule_settings_seq on pilot.${ATH} (organization_id, athlete_id, rule_key, setting_seq)`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(/idx_nutrition_recovery_athlete_rule_settings_seq_ready/);
    } finally {
      await client.end();
    }
  });
});
