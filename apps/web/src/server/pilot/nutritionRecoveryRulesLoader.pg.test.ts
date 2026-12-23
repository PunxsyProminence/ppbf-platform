// Real PostgreSQL test for NUTRI-2 N2-8a part 2b: loadRecoveryInputs (nutritionRecoveryRules.ts) and the two batch readers it uses (readRuleTargetFacts in the targets
// module, readEffectiveSettingsForRules in the settings module). It proves what is READ and from WHOM: the last 7 gym days oldest first, only the athletes passed, only this
// organization; the effective settings (override, gym default, removal); the targets and the sleep band; the dose, body-mass and intake facts; and that a read that fails
// is UNKNOWN (an empty series, null) with its name in failedReads, never zero or clear. The decisions are nutritionRecoveryRuleEngine.test.ts. './db' is routed into a
// disposable embedded Postgres; it never connects to production or staging.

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

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const client = activeClient;
    await client.query('BEGIN');
    try {
      const result = await fn({ query: (text: string, values: unknown[]) => client.query(text, values) });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }),
}));


jest.setTimeout(180_000);
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-recovery-loader-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');


const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;


let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;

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



const ORG = 'org-rl';
const OTHER_ORG = 'org-rl-other';
const A = 'ath-rl-a'; // an adult
const B = 'ath-rl-b'; // a minor
const OTHER = 'ath-rl-other-gym';
const NOW = new Date();

import { gymDayIso } from '@/src/lib/gymTime';
import { nearestNumber } from '@/src/shared/exactDecimal';
import { evaluateRules, labelFor, type RuleLimit } from './nutritionRecoveryRuleEngine';
import { loadRecoveryInputs, windowDays } from './nutritionRecoveryRules';

const day = (back: number): string => windowDays(NOW)[6 - back];
/** A protein limit as it shows (the loader keeps it exact, PR #2977 round 3). */
const grams = (limit: RuleLimit | null): number | null => (limit === null || typeof limit === 'number' ? limit : nearestNumber(limit));

async function addAthlete(client: Client, org: string, athleteId: string, dob: string | null): Promise<void> {
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Loader Athlete', $3, 'fly', 'active', 'contact', true, $4, now(), now())`,
    [org, athleteId, dob, `coach-of-${org}`],
  );
}

let nextId = 1;
const id = (prefix: string): string => `${prefix}-${nextId++}`;

async function checkIn(client: Client, athleteId: string, on: string, over: { sleep?: number | null; fatigue?: number | null; soreness?: number | null; energy?: number | null } = {}, org = ORG): Promise<void> {
  await client.query(
    `insert into pilot.athlete_check_ins (organization_id, check_in_id, athlete_id, checked_in_on, energy, soreness, sleep_hours, fatigue)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [org, id('ci'), athleteId, on, over.energy ?? null, over.soreness ?? null, over.sleep ?? null, over.fatigue ?? null],
  );
}

async function sessionLog(client: Client, athleteId: string, on: string, quality: number): Promise<void> {
  const sessionId = id('sess');
  await client.query(
    `insert into pilot.sessions (organization_id, session_id, athlete_id, date, rpe, rpe_method, notes, completed_flag, created_at, updated_at)
     values ($1, $2, $3, $4, 5, 'athlete_post_session_self_report', '', true, now(), now())`,
    [ORG, sessionId, athleteId, on],
  );
  await client.query(
    `insert into pilot.athlete_session_logs (organization_id, session_id, athlete_id, session_quality, created_at, updated_at) values ($1, $2, $3, $4, $5, $5)`,
    [ORG, sessionId, athleteId, quality, new Date(`${on}T15:00:00Z`)],
  );
}

async function gymRule(client: Client, ruleKey: string, enabled: boolean, threshold: number | null, minDays: number | null, draftsHold = false): Promise<void> {
  await client.query(
    `insert into pilot.nutrition_recovery_gym_rule_settings (organization_id, setting_id, rule_key, enabled, threshold, min_days, drafts_hold, source_key, set_by_account_id, set_by_role, set_at)
     values ($1, $2, $3, $4, $5, $6, $7, 'coach', 'acct', 'coach', now())`,
    [ORG, id('gs'), ruleKey, enabled, threshold, minDays, draftsHold],
  );
}

async function athleteRule(client: Client, athleteId: string, ruleKey: string, row: { enabled: boolean | null; threshold: number | null; min_days: number | null; drafts_hold: boolean | null }): Promise<void> {
  await client.query(
    `insert into pilot.nutrition_recovery_athlete_rule_settings (organization_id, setting_id, athlete_id, rule_key, enabled, threshold, min_days, drafts_hold, source_key, set_by_account_id, set_by_role, set_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'coach', 'acct', 'coach', now())`,
    [ORG, id('as'), athleteId, ruleKey, row.enabled, row.threshold, row.min_days, row.drafts_hold],
  );
}

async function target(client: Client, athleteId: string, kind: string, min: number | null, max: number | null): Promise<void> {
  await client.query(
    `insert into pilot.athlete_nutrition_targets (organization_id, target_id, athlete_id, kind, value_min, value_max, method, source_key, set_by_account_id, set_by_role, set_at)
     values ($1, $2, $3, $4, $5, $6, 'coach_entered', 'coach', 'acct', 'coach', now())`,
    [ORG, id('tg'), athleteId, kind, min, max],
  );
}

async function sleepTarget(client: Client, athleteId: string, min: number | null, max: number | null): Promise<void> {
  await client.query(
    `insert into pilot.athlete_sleep_targets (organization_id, target_id, athlete_id, min_hours, max_hours, source_key, set_by_account_id, set_by_role, set_at)
     values ($1, $2, $3, $4, $5, 'coach', 'acct', 'coach', now())`,
    [ORG, id('st'), athleteId, min, max],
  );
}

async function weighIn(client: Client, athleteId: string, daysAgo: number, kg: number): Promise<void> {
  const at = new Date(NOW.getTime() - daysAgo * 86_400_000);
  const key = id('wi');
  await client.query(
    `insert into pilot.shadow_formula_observations (observation_id, organization_id, athlete_id, context_id, observation_kind, numeric_value, unit, dimensions, observed_at, source_type, source_quality, source_reference_id, idempotency_key)
     values ($1, $2, $3, $1, 'body_weight', $4, 'kilograms', '{}'::jsonb, $5, 'manual', 'moderate', $1, $1)`,
    [key, ORG, athleteId, kg, at],
  );
}

let nextTrack = 1;
/** The gym's Long Road supplement track (citing LR-160), so an adult's dose can be compared. */
async function addTrack(client: Client): Promise<void> {
  const trackId = `trk_${String(nextTrack).padStart(14, '0')}`.replace(/0/g, 'a').slice(0, 18);
  nextTrack += 1;
  await client.query(
    `insert into pilot.training_tracks (organization_id, track_id, lineage_id, version, name, lane, status, sources, details, active)
     values ($1, $2, $2, 1, 'Nutrition', 'standard', 'REPORTED', array['LR-160'], $3::jsonb, true)`,
    [ORG, trackId, JSON.stringify({ groups: [{ blocks: [{ type: 'table', rows: [{ Supplement: 'Creatine monohydrate', Dosing: '3–5 g/day continuously; optional 20 g/day loading × 5–7 days' }] }] }] })],
  );
}

async function useFreshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  activeClient = client;
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  for (const org of [ORG, OTHER_ORG]) {
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
    await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`, [`coach-of-${org}`, org]);
  }
  await addAthlete(client, ORG, A, '1995-06-01');
  await addAthlete(client, ORG, B, '2012-03-04');
  await addAthlete(client, OTHER_ORG, OTHER, '1995-06-01');
  return client;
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
}, STARTUP_TIMEOUT_MS + 30_000);

afterEach(async () => {
  if (activeClient) {
    await activeClient.end();
    activeClient = null;
  }
});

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



describe('loadRecoveryInputs', () => {
  test('the window is the last 7 gym days, oldest first, by calendar arithmetic', () => {
    const days = windowDays(NOW);
    expect(days).toHaveLength(7);
    expect(days[6]).toBe(gymDayIso(NOW));
    for (let i = 1; i < days.length; i += 1) expect((Date.parse(`${days[i]}T00:00:00Z`) - Date.parse(`${days[i - 1]}T00:00:00Z`)) / 86_400_000).toBe(1);
    // Across a clock change the days still step by exactly one calendar day.
    for (const instant of ['2026-03-09T12:00:00Z', '2026-03-08T12:00:00Z', '2026-11-02T12:00:00Z', '2026-11-01T12:00:00Z']) {
      const span = windowDays(new Date(instant));
      for (let i = 1; i < span.length; i += 1) expect((Date.parse(`${span[i]}T00:00:00Z`) - Date.parse(`${span[i - 1]}T00:00:00Z`)) / 86_400_000).toBe(1);
    }
  });

  test('an empty list reads nothing, and an invalid time throws before any read (never read as "no date of birth")', async () => {
    await useFreshDatabase('rl_empty');
    expect((await loadRecoveryInputs(ORG, [], NOW)).size).toBe(0);
    await expect(loadRecoveryInputs(ORG, [A], new Date(Number.NaN))).rejects.toThrow(RangeError);
  });

  test('reads the check-in answers into 7-day series, oldest first, null for a missing day, and only for the athletes passed in this organization', async () => {
    const client = await useFreshDatabase('rl_checkins');
    await checkIn(client, A, day(0), { sleep: 6.5, fatigue: 4, soreness: 3, energy: 2 });
    await checkIn(client, A, day(2), { sleep: 8, fatigue: null, soreness: 5, energy: 4 });
    await checkIn(client, A, day(6), { sleep: 7 });
    await checkIn(client, A, windowDays(new Date(NOW.getTime() - 9 * 86_400_000))[0], { sleep: 1, fatigue: 1, soreness: 1, energy: 1 }); // outside the window
    await checkIn(client, B, day(0), { sleep: 9, fatigue: 5 }); // not passed
    await checkIn(client, OTHER, day(0), { sleep: 2 }, OTHER_ORG); // another gym
    const read = await loadRecoveryInputs(ORG, [A], NOW);
    expect([...read.keys()]).toEqual([A]);
    const facts = read.get(A)!.facts;
    expect(facts.sleepHours).toEqual([7, null, null, null, 8, null, 6.5]);
    expect(facts.fatigue).toEqual([null, null, null, null, null, null, 4]);
    expect(facts.soreness).toEqual([null, null, null, null, 5, null, 3]);
    expect(facts.energy).toEqual([null, null, null, null, 4, null, 2]);
    expect(read.get(A)!.failedReads).toEqual([]);
    // The athlete passed with no rows reads empty series, not an error; an id that is not a live athlete here reads as nothing known.
    const other = await loadRecoveryInputs(ORG, [B, OTHER, 'no-such'], NOW);
    expect(other.get(B)!.facts.sleepHours).toEqual([null, null, null, null, null, null, 9]);
    for (const unknown of [OTHER, 'no-such']) {
      expect(other.get(unknown)!.facts.sleepHours).toEqual([null, null, null, null, null, null, null]);
      expect(other.get(unknown)!.facts.sleepTargetLow).toBeNull();
    }
  });

  test('session quality is the mean of each gym day\'s logs', async () => {
    const client = await useFreshDatabase('rl_sessions');
    await sessionLog(client, A, day(1), 2);
    await sessionLog(client, A, day(1), 4);
    await sessionLog(client, A, day(3), 5);
    const facts = (await loadRecoveryInputs(ORG, [A], NOW)).get(A)!.facts;
    expect(facts.sessionQuality).toEqual([null, null, null, 5, null, 3, null]);
  });

  test('the effective settings: the athlete\'s override replaces the whole gym setting, a removal follows the gym again, and no setting is absent', async () => {
    const client = await useFreshDatabase('rl_settings');
    await gymRule(client, 'checkin_fatigue_band', true, 3, null, true);
    await gymRule(client, 'sleep_below_target', true, null, 3);
    await gymRule(client, 'sleep_below_target', false, null, 3); // the newest gym row wins
    await athleteRule(client, A, 'checkin_fatigue_band', { enabled: true, threshold: 4, min_days: null, drafts_hold: false });
    await athleteRule(client, B, 'checkin_fatigue_band', { enabled: null, threshold: null, min_days: null, drafts_hold: null }); // a removal
    const read = await loadRecoveryInputs(ORG, [A, B], NOW);
    expect(read.get(A)!.settings!.checkin_fatigue_band).toEqual({ enabled: true, threshold: 4, min_days: null, drafts_hold: false });
    expect(read.get(B)!.settings!.checkin_fatigue_band).toEqual({ enabled: true, threshold: 3, min_days: null, drafts_hold: true });
    expect(read.get(A)!.settings!.sleep_below_target).toMatchObject({ enabled: false });
    expect(read.get(A)!.settings!.checkin_soreness_band).toBeUndefined();
  });

  test('the targets and the sleep band: the lower ends, the coach\'s sleep band over the age default, none for a young child', async () => {
    const client = await useFreshDatabase('rl_targets');
    await target(client, A, 'energy_kcal_day', 2400, 2800);
    await target(client, A, 'protein_g_kg_day', 1.6, 2);
    await target(client, A, 'fluid_ml_day', 2000, 3000); // never read
    await target(client, A, 'energy_kcal_day', null, null); // the newest row clears it
    await target(client, A, 'energy_kcal_day', 2500, 2900);
    const read = await loadRecoveryInputs(ORG, [A, B], NOW);
    expect(read.get(A)!.facts).toMatchObject({ kcalTarget: 2500, kcalTargetMax: 2900 });
    expect(read.get(B)!.facts).toMatchObject({ kcalTarget: null, kcalTargetMax: null });
    // Adult default 8 h; the minor (born 2012) is 14: the 13 to 17 default is 8 too, until a coach sets a band.
    expect(read.get(A)!.facts.sleepTargetLow).toBe(8);
    await sleepTarget(client, B, 9, 11);
    expect((await loadRecoveryInputs(ORG, [B], NOW)).get(B)!.facts.sleepTargetLow).toBe(9);
    await sleepTarget(client, B, null, null); // cleared: the age default again
    expect((await loadRecoveryInputs(ORG, [B], NOW)).get(B)!.facts.sleepTargetLow).toBe(8);
  });

  test('body mass: the loss from the unrounded weigh-ins, and the protein target needs a weigh-in inside the window', async () => {
    const client = await useFreshDatabase('rl_mass');
    await target(client, A, 'protein_g_kg_day', 1.5, 2);
    expect((await loadRecoveryInputs(ORG, [A], NOW)).get(A)!.facts).toMatchObject({ weeklyLossPercent: null, proteinTargetG: null, proteinTargetMaxG: null });
    await weighIn(client, A, 7, 80);
    await weighIn(client, A, 0, 78);
    const facts = (await loadRecoveryInputs(ORG, [A], NOW)).get(A)!.facts;
    expect(facts.weeklyLossPercent).toBeCloseTo(2.5, 6);
    expect(grams(facts.proteinTargetG)).toBe(117); // 1.5 g/kg x the latest 78 kg
    expect(grams(facts.proteinTargetMaxG)).toBe(156); // the top, 2 g/kg x 78 kg
    await target(client, A, 'protein_g_kg_day', 1.5, null); // a low end alone: no top
    expect((await loadRecoveryInputs(ORG, [A], NOW)).get(A)!.facts.proteinTargetMaxG).toBeNull();
    // The plan facts are unknown until N2-9a.
    expect(facts).toMatchObject({ planActive: null, planCeilingPercent: null, planTargetKg: null, planMinimumKg: null });
  });

  test('intake: the logged kcal and protein by gym day', async () => {
    const client = await useFreshDatabase('rl_intake');
    await client.query(
      `insert into pilot.athlete_intake_amounts (organization_id, amount_id, athlete_id, logged_on, energy_kcal, protein_g, created_by_account_id, created_at)
       values ($1, 'ia-1', $2, $3, 2100, 130.5, 'acct', now()), ($1, 'ia-2', $2, $4, 2600, null, 'acct', now())`,
      [ORG, A, day(1), day(4)],
    );
    const facts = (await loadRecoveryInputs(ORG, [A], NOW)).get(A)!.facts;
    expect(facts.intakeKcal).toEqual([null, null, 2600, null, null, 2100, null]);
    expect(facts.intakeProteinG).toEqual([null, null, null, null, null, 130.5, null]);
  });

  test('doses: no entries is 0; an entry that cannot be judged (no Long Road number) is not applicable; one that should have been checked and was not is unknown', async () => {
    const client = await useFreshDatabase('rl_doses');
    expect((await loadRecoveryInputs(ORG, [A], NOW)).get(A)!.facts.dosesOutsideRange).toBe(0); // a successful read with no entries
    const use = async (useId: string, pick: string | null) => client.query(
      `insert into pilot.athlete_supplement_uses (organization_id, use_id, athlete_id, product, started_on, long_road_pick, created_by_account_id, created_at)
       values ($1, $2, $3, 'Powder', '2026-12-01', $4, 'acct', now())`,
      [ORG, useId, A, pick],
    );
    const dose = async (doseId: string, useId: string) => client.query(
      `insert into pilot.athlete_supplement_dose_amounts (organization_id, dose_id, athlete_id, use_id, amount, unit, per, split, created_by_account_id, created_at)
       values ($1, $2, $3, $4, 4, 'g', 'day', false, 'acct', now())`,
      [ORG, doseId, A, useId],
    );
    await use('u-nopick', null);
    await dose('d-nopick', 'u-nopick');
    expect((await loadRecoveryInputs(ORG, [A], NOW)).get(A)!.facts.dosesOutsideRange).toBe(0); // no_pick: nothing to be outside of
    await use('u-creatine', 'Creatine monohydrate');
    await dose('d-creatine', 'u-creatine');
    // An adult, a pick, but no Long Road table: long_road_unavailable is UNKNOWN, never clear.
    expect((await loadRecoveryInputs(ORG, [A], NOW)).get(A)!.facts.dosesOutsideRange).toBeNull();
  });

  test('only OPEN supplement entries count: one ended before the window and one starting in the future are excluded, one ending inside the window and one open are counted, an unreadable date is unknown', async () => {
    const client = await useFreshDatabase('rl_open_doses');
    await addTrack(client);
    const entry = async (useId: string, startedOn: string, endedOn: string | null, pick: string | null) => client.query(
      `insert into pilot.athlete_supplement_uses (organization_id, use_id, athlete_id, product, started_on, ended_on, long_road_pick, created_by_account_id, created_at)
       values ($1, $2, $3, 'Creatine', $4, $5, $6, 'acct', now())`,
      [ORG, useId, A, startedOn, endedOn, pick],
    );
    const dose = async (doseId: string, useId: string, amount: number) => client.query(
      `insert into pilot.athlete_supplement_dose_amounts (organization_id, dose_id, athlete_id, use_id, amount, unit, per, split, created_by_account_id, created_at)
       values ($1, $2, $3, $4, $5, 'g', 'day', false, 'acct', now())`,
      [ORG, doseId, A, useId, amount],
    );
    const dosesFact = async () => (await loadRecoveryInputs(ORG, [A], NOW)).get(A)!.facts.dosesOutsideRange;
    const before = windowDays(NOW)[0];
    const earlier = (n: number) => new Date(Date.parse(`${before}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
    const later = (n: number) => new Date(Date.parse(`${windowDays(NOW)[6]}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    // An out-of-range dose (40 g of creatine a day) on an entry that ENDED before the window: excluded, so the fact is 0 (no open entries).
    await entry('u-ended', earlier(30), earlier(1), 'Creatine monohydrate');
    await dose('d-ended', 'u-ended', 40);
    expect(await dosesFact()).toBe(0);
    // The same out-of-range dose on an entry that STARTS in the future: excluded.
    await entry('u-future', later(2), null, 'Creatine monohydrate');
    await dose('d-future', 'u-future', 40);
    expect(await dosesFact()).toBe(0);
    // An entry that ends ON the window's first day is counted (ended_on >= first day): 40 g is outside the 3 to 5 g range.
    await entry('u-inside', earlier(10), before, 'Creatine monohydrate');
    await dose('d-inside', 'u-inside', 40);
    expect(await dosesFact()).toBe(1);
    // An open entry (no end date) is counted too.
    await entry('u-open', earlier(5), null, 'Creatine monohydrate');
    await dose('d-open', 'u-open', 40);
    expect(await dosesFact()).toBe(2);
    // An entry that starts today is counted (started on or before the gym's today).
    await entry('u-today', windowDays(NOW)[6], null, 'Creatine monohydrate');
    await dose('d-today', 'u-today', 4);
    expect(await dosesFact()).toBe(2);
  });

  test('a read that fails is UNKNOWN, never clear: its facts are empty or null and its name is in failedReads; the other reads are unaffected', async () => {
    const client = await useFreshDatabase('rl_fail');
    await checkIn(client, A, day(0), { sleep: 6, fatigue: 5 });
    await target(client, A, 'energy_kcal_day', 2500, 2800);
    await client.query('alter table pilot.athlete_check_ins rename to athlete_check_ins_gone');
    const read = (await loadRecoveryInputs(ORG, [A], NOW)).get(A)!;
    expect(read.failedReads).toEqual(['check_ins']);
    expect(read.facts.sleepHours).toEqual([null, null, null, null, null, null, null]);
    expect(read.facts.fatigue).toEqual([null, null, null, null, null, null, null]);
    expect(read.facts.kcalTarget).toBe(2500); // the targets read did not fail
    await client.query('alter table pilot.athlete_check_ins_gone rename to athlete_check_ins');
    await client.query('alter table pilot.athlete_nutrition_targets rename to athlete_nutrition_targets_gone');
    const second = (await loadRecoveryInputs(ORG, [A], NOW)).get(A)!;
    expect(second.failedReads).toContain('targets');
    expect(second.facts.kcalTarget).toBeNull();
    expect(second.facts.sleepTargetLow).toBeNull(); // no targets read: the sleep band is unknown, not a default
    expect(second.facts.fatigue[6]).toBe(5);
  });

  test('a failed settings read is UNKNOWN (null settings), never "no rule is on"; the other facts are still read', async () => {
    const client = await useFreshDatabase('rl_fail_settings');
    await gymRule(client, 'checkin_fatigue_band', true, 3, null);
    await checkIn(client, A, day(0), { fatigue: 5 });
    await client.query('alter table pilot.nutrition_recovery_gym_rule_settings rename to nutrition_recovery_gym_rule_settings_gone');
    const read = (await loadRecoveryInputs(ORG, [A], NOW)).get(A)!;
    expect(read.settings).toBeNull();
    expect(read.failedReads).toEqual(['settings']);
    expect(read.facts.fatigue[6]).toBe(5);
    await client.query('alter table pilot.nutrition_recovery_gym_rule_settings_gone rename to nutrition_recovery_gym_rule_settings');
    expect((await loadRecoveryInputs(ORG, [A], NOW)).get(A)!.settings).toEqual({ checkin_fatigue_band: { enabled: true, threshold: 3, min_days: null, drafts_hold: false } });
    // A live athlete with no settings at all is {} (nothing switched on), which is different from unknown.
    expect((await loadRecoveryInputs(ORG, [B], NOW)).get(B)!.settings).toEqual({ checkin_fatigue_band: { enabled: true, threshold: 3, min_days: null, drafts_hold: false } });
  });

  test('a soft-deleted athlete is never read: nothing known, no settings, while a live one beside them is read', async () => {
    const client = await useFreshDatabase('rl_deleted');
    await gymRule(client, 'checkin_fatigue_band', true, 3, null);
    await checkIn(client, A, day(0), { fatigue: 5, sleep: 6 });
    await checkIn(client, B, day(0), { fatigue: 4 });
    await target(client, B, 'energy_kcal_day', 2500, null);
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG, B]);
    const read = await loadRecoveryInputs(ORG, [A, B], NOW);
    expect(read.get(A)!.facts.fatigue[6]).toBe(5);
    expect(read.get(B)!.settings).toBeNull();
    expect(read.get(B)!.facts.fatigue).toEqual([null, null, null, null, null, null, null]);
    expect(read.get(B)!.facts.kcalTarget).toBeNull();
    expect(read.get(B)!.facts.dosesOutsideRange).toBeNull();
    expect(read.get(B)!.facts.sleepTargetLow).toBeNull();
  });

  test('if liveness itself cannot be read, nothing is read for anyone (fail closed): every athlete reads as nothing known', async () => {
    const client = await useFreshDatabase('rl_fail_live');
    await checkIn(client, A, day(0), { fatigue: 5 });
    await client.query('alter table pilot.athletes rename to athletes_gone');
    const read = await loadRecoveryInputs(ORG, [A, B], NOW);
    for (const id of [A, B]) {
      expect(read.get(id)!.settings).toBeNull();
      expect(read.get(id)!.facts.fatigue).toEqual([null, null, null, null, null, null, null]);
      expect(read.get(id)!.failedReads).toEqual(['athletes']);
    }
  });

  test('end to end with the engine: a fatigued athlete reads "Check first", an unset one "Not set up"', async () => {
    const client = await useFreshDatabase('rl_engine');
    await gymRule(client, 'checkin_fatigue_band', true, 3, null);
    await checkIn(client, A, day(0), { fatigue: 5 });
    await checkIn(client, B, day(0), { fatigue: 1 });
    const read = await loadRecoveryInputs(ORG, [A, B], NOW);
    expect(labelFor(evaluateRules(read.get(A)!.settings!, read.get(A)!.facts)).text).toBe('Check first: tiredness');
    expect(labelFor(evaluateRules(read.get(B)!.settings!, read.get(B)!.facts)).text).toBe('Ready');
    const none = await loadRecoveryInputs(ORG, [A], NOW);
    expect(labelFor(evaluateRules({}, none.get(A)!.facts)).text).toBe('Not set up');
  });

  test('end to end with the engine, the protein range exactly (PR #2977 rounds 2 and 3, F1): at the top is not above it, any real amount over is, and equal ends stay one number', async () => {
    const client = await useFreshDatabase('rl_top_exact');
    expect(1.4 * 51).toBe(71.39999999999999); // the errors this guards against
    expect(1.1 * 50).toBe(55.00000000000001);
    const C = 'ath-rl-c';
    const D = 'ath-rl-d';
    await addAthlete(client, ORG, C, '1995-06-01');
    await addAthlete(client, ORG, D, '1995-06-01');
    await gymRule(client, 'intake_protein_above_target', true, null, 3);
    await gymRule(client, 'intake_protein_below_target', true, null, 3);
    // A logs exactly the top every day; B, with the same range and weight, 0.1 g over it; C has a one-number range (1.1 to 1.1 g/kg at 50 kg) and logs exactly it;
    // D weighs 51.07142857142857 kg (the sparring form stores any number), so the top is exactly 71.499999999999998 g, and logs 71.5 g: above it (round 3).
    for (const [athlete, low, top, kg, grams] of [[A, 1.2, 1.4, 51, 71.4], [B, 1.2, 1.4, 51, 71.5], [C, 1.1, 1.1, 50, 55], [D, 1.2, 1.4, 51.07142857142857, 71.5]] as const) {
      await target(client, athlete, 'protein_g_kg_day', low, top);
      await weighIn(client, athlete, 1, kg);
      for (const back of [0, 1, 2, 3, 4, 5, 6]) {
        await client.query(
          `insert into pilot.athlete_intake_amounts (organization_id, amount_id, athlete_id, logged_on, energy_kcal, protein_g, created_by_account_id, created_at)
           values ($1, $2, $3, $4, null, $5, 'acct', now())`,
          [ORG, id('ia'), athlete, day(back), grams],
        );
      }
    }
    const read = await loadRecoveryInputs(ORG, [A, B, C, D], NOW);
    const results = (athlete: string) => evaluateRules(read.get(athlete)!.settings!, read.get(athlete)!.facts);
    const rule = (athlete: string, key: string) => results(athlete).find((entry) => entry.key === key);
    expect(read.get(A)!.facts.intakeProteinG).toEqual([71.4, 71.4, 71.4, 71.4, 71.4, 71.4, 71.4]);
    expect([grams(read.get(A)!.facts.proteinTargetG), grams(read.get(A)!.facts.proteinTargetMaxG)]).toEqual([61.2, 71.4]);
    expect(rule(A, 'intake_protein_above_target')).toMatchObject({ state: 'inside', observed: 0, limit: 71.4 });
    expect(labelFor(results(A)).text).toBe('Ready');
    expect(rule(B, 'intake_protein_above_target')).toMatchObject({ state: 'outside', observed: 7, limit: 71.4 });
    expect([grams(read.get(C)!.facts.proteinTargetG), grams(read.get(C)!.facts.proteinTargetMaxG)]).toEqual([55, 55]);
    expect(rule(C, 'intake_protein_above_target')).toMatchObject({ state: 'inside', observed: 0, limit: 55 });
    expect(rule(C, 'intake_protein_below_target')).toMatchObject({ state: 'inside', observed: 0, limit: 55 });
    // D: the weight is stored as the decimal the app read, the top stays exact, and 71.5 g is above it on all 7 days, though the top SHOWS as 71.5.
    expect((await client.query(`select numeric_value::text as kg from pilot.shadow_formula_observations where athlete_id = $1`, [D])).rows).toEqual([{ kg: '51.07142857142857' }]);
    expect(read.get(D)!.facts.proteinTargetMaxG).toEqual({ units: BigInt('71499999999999998'), scale: 15 });
    expect(rule(D, 'intake_protein_above_target')).toMatchObject({ state: 'outside', observed: 7, limit: 71.5 });
  });

  test('the check-in reader names exactly the columns it needs and never select *', () => {
    const fs = jest.requireActual('node:fs') as typeof import('node:fs');
    const source = fs.readFileSync(path.resolve(__dirname, './nutritionRecoveryRules.ts'), 'utf8');
    const reader = source.slice(source.indexOf("from pilot.athlete_check_ins") - 200, source.indexOf("from pilot.athlete_check_ins") + 200);
    expect(reader).toContain('sleep_hours::float8 as sleep_hours, fatigue, soreness, energy');
    expect(source).not.toMatch(/sleep_opportunity/);
    expect(source).not.toMatch(/select\s+\*/i);
    expect(source.match(/pilot\.athlete_check_ins/g)?.length).toBe(1);
  });
});
