/**
 * The staff-only results read (SHADOW-RES-1; SHADOW U5 design sections 2, 4 and
 * 7.1), against real PostgreSQL: GET /api/pilot/progression/gap-outcomes with
 * the real access check, queries, bar and engine. Only the sign-in is stubbed.
 *
 * Disposable, local-only embedded Postgres. It NEVER connects to production or
 * staging. Every id and reading is made up.
 */

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

// The real database clock; one test commits a change while the read is at it.
jest.mock('./databaseClock', () => {
  const actual = jest.requireActual('./databaseClock');
  return { databaseNow: jest.fn(actual.databaseNow) };
});

import { NextRequest } from 'next/server';

import { GET } from '../../../app/api/pilot/progression/gap-outcomes/route';
import type { PilotPrincipal } from './auth';
import { databaseNow } from './databaseClock';
import { closePool } from './db';
import { readGapOutcomes, type GapOutcomeItem } from './gapOutcomeResults';
import {
  APPROVED_GAP_OUTCOME_VERDICT_V2,
  APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
} from './gapOutcomeVerdictApprovedV2';
import { requirePrincipal } from './http';
import { ratifyLearningPolicy } from './learningPolicies';

jest.setTimeout(180_000);

const DATA_DIR = path.join(os.tmpdir(), `ppbf-gap-outcome-results-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_gap_outcome_results';

const ORG = 'org-res-ratified';
const NO_BAR_ORG = 'org-res-no-bar';
const OTHER_BAR_ORG = 'org-res-altered-bar';
const RULE_7 = 'deterministic_rule:load_up_wellness_down';
const ON_ENERGY = { energy_recent_avg: 2.5, evaluated_on: '2026-10-10' };

// The gap was checked on 2026-10-10, so the firing week is 10-04 to 10-10. The
// earlier readings end on 10-03; the work started on 10-12.
const BEFORE_DAYS = ['2026-09-20', '2026-09-23', '2026-09-26', '2026-09-29', '2026-10-02'];
const AFTER_DAYS = ['2026-10-13', '2026-10-15', '2026-10-17', '2026-10-19', '2026-10-21'];
const START_DAY = '2026-10-12';
// The design's own example (section 5): 24 of 25 pairs, exactly the bar.
const LOW = [2, 3, 2, 3, 2];
const HIGH = [4, 4, 3, 4, 4];

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;

const connectionStringFor = (database: string) => `postgres://postgres:postgres@localhost:${PG_PORT}/${database}`;

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : null;
      server.close(() => (port ? resolve(port) : reject(new Error('Could not determine a free port'))));
    });
  });
}

function as(role: string, organizationId = ORG, athleteId: string | null = null): void {
  (requirePrincipal as jest.Mock).mockResolvedValue({
    accountId: `acct-${organizationId}-coach`, role, organizationId, athleteId,
    sessionToken: 'token', authProvider: 'microsoft',
  } as PilotPrincipal);
}

const get = (athleteId: string) => GET(new NextRequest(
  `http://localhost/api/pilot/progression/gap-outcomes?athlete_id=${encodeURIComponent(athleteId)}`,
));

async function items(athleteId: string): Promise<GapOutcomeItem[]> {
  const response = await get(athleteId);
  expect(response.status).toBe(200);
  return (await response.json()).items;
}

async function item(athleteId: string): Promise<GapOutcomeItem> {
  const all = await items(athleteId);
  expect(all).toHaveLength(1);
  return all[0];
}

async function seedGap(org: string, athlete: string, gap: string, options: {
  detectedFrom?: string; data?: Record<string, unknown>; startDay?: string | null;
} = {}): Promise<void> {
  const { detectedFrom = RULE_7, data = ON_ENERGY, startDay = START_DAY } = options;
  await db.query(
    `insert into pilot.progression_gaps
       (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from, detection_data)
     values ($1, $2, $3, $4, 'recovery', 'Made-up gap', $5, $6::jsonb)`,
    [gap, org, athlete, `acct-${org}-coach`, detectedFrom, JSON.stringify(data)],
  );
  if (startDay) await recordStartDay(gap, startDay);
}

async function recordStartDay(gap: string, day: string): Promise<void> {
  await db.query(
    `update pilot.progression_gaps
        set delivered_on = $2::date, start_day_version = 1, start_day_recorded_at = now(),
            start_day_recorded_by_role = 'coach', start_day_recorded_by_account_id = coach_account_id
      where gap_id = $1`,
    [gap, day],
  );
}

async function checkIn(org: string, athlete: string, day: string, energy: number | null): Promise<void> {
  await db.query(
    `insert into pilot.athlete_check_ins (organization_id, check_in_id, athlete_id, checked_in_on, energy)
     values ($1, $2, $3, $4, $5)`,
    [org, randomUUID(), athlete, day, energy],
  );
}

async function seedAthlete(org: string, athlete: string): Promise<void> {
  await db.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
        active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Made Up', '2012-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [org, athlete, `acct-${org}-coach`],
  );
}

/** An athlete with these check-ins and one gap, named gap-<athlete>. */
async function seed(athlete: string, before: number[], after: number[], options: {
  org?: string; detectedFrom?: string; data?: Record<string, unknown>; startDay?: string | null;
} = {}): Promise<void> {
  const { org = ORG, ...gap } = options;
  await seedAthlete(org, athlete);
  for (const [index, value] of before.entries()) await checkIn(org, athlete, BEFORE_DAYS[index], value);
  for (const [index, value] of after.entries()) await checkIn(org, athlete, AFTER_DAYS[index], value);
  await seedGap(org, athlete, `gap-${athlete}`, gap);
}

async function pendingAttempt(athlete: string, ageSeconds: number): Promise<string> {
  // The guard sets created_at itself, so an old attempt is written with the guard off.
  await db.query('begin');
  await db.query(`set local session_replication_role = 'replica'`);
  const { rows } = await db.query<{ attempt_id: string }>(
    `insert into pilot.progression_gap_start_day_attempts
       (request_id, organization_id, athlete_id, gap_id, account_id, day, expected_start_day_version, created_at)
     values ($1, $2, $3, $4, 'acct-made-up', '2026-10-14', 1, clock_timestamp() - make_interval(secs => $5))
     returning attempt_id`,
    [randomUUID(), ORG, athlete, `gap-${athlete}`, ageSeconds],
  );
  await db.query('commit');
  return rows[0].attempt_id;
}

async function attemptStatus(attemptId: string): Promise<string> {
  const { rows } = await db.query(
    'select status from pilot.progression_gap_start_day_attempts where attempt_id = $1', [attemptId],
  );
  return rows[0].status;
}

const HIDDEN = {
  change_pending: true, outcome: null, reasons: [], measure: null, baseline: null, after: null, start_day: null, checks: null,
};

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
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`create database ${DATABASE_NAME}`);
  await admin.end();
  db = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>)(db, {
    infraDir: INFRA_DIR,
  });

  for (const org of [ORG, NO_BAR_ORG, OTHER_BAR_ORG]) {
    await db.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org],
    );
    for (const role of ['coach', 'organization_admin']) {
      const account = `acct-${org}-${role}`;
      await db.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`,
        [account, role, org],
      );
      await db.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`,
        [account, org, role],
      );
    }
  }
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(DATABASE_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  await ratifyLearningPolicy({
    organizationId: ORG, kind: 'gap_outcome_verdict', parameters: APPROVED_GAP_OUTCOME_VERDICT_V2,
    citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
    ratifiedByAccountId: `acct-${ORG}-organization_admin`, ratifiedByRole: 'organization_admin',
  });
  // A looser bar than the approved one, stored behind the save's back.
  await db.query(
    `insert into pilot.learning_policies
       (organization_id, policy_kind, version, parameters, citations, ratified_by_account_id, ratified_by_role)
     values ($1, 'gap_outcome_verdict', 1, $2::jsonb, $3::jsonb, $4, 'organization_admin')`,
    [
      OTHER_BAR_ORG,
      JSON.stringify({
        ...APPROVED_GAP_OUTCOME_VERDICT_V2,
        mannWhitneyNap: { ...APPROVED_GAP_OUTCOME_VERDICT_V2.mannWhitneyNap, minimumNonoverlap: 0.6 },
      }),
      JSON.stringify(APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS), `acct-${OTHER_BAR_ORG}-organization_admin`,
    ],
  );
});

afterAll(async () => {
  await closePool().catch(() => {});
  await db?.end().catch(() => {});
  await new Promise<void>((resolve) => {
    const safetyTimer = setTimeout(resolve, 15_000);
    safetyTimer.unref();
    serverProcess.once('exit', () => {
      clearTimeout(safetyTimer);
      resolve();
    });
    serverProcess.kill('SIGTERM');
  });
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

beforeEach(() => as('coach'));

describe('with the bar ratified and a start day recorded', () => {
  it('improvement_supported: both checks, with the figures the judge used', async () => {
    await seed('ATH-UP', LOW, HIGH);
    const expected = {
      gap_id: 'gap-ATH-UP',
      outcome: 'improvement_supported',
      reasons: [],
      measure: 'energy',
      baseline: LOW,
      after: HIGH,
      evaluation_day: '2026-10-10',
      start_day: START_DAY,
      start_day_version: 1,
      start_day_changed: false,
      can_record_start_day: true,
      change_pending: false,
      checks: {
        singleCase: { verdict: 'effect_supported', improvedPairs: 24, totalPairs: 25, needed: 24 },
        dualCriterion: { verdict: 'effect', pointsBeyondBothLines: 5, afterPoints: 5, pointsNeeded: 5, immediacy: true },
      },
    };
    // toEqual on the whole item: no account id, name or policy detail rides along.
    expect(await item('ATH-UP')).toEqual(expected);
    // 'admin' is the legacy row name for organization_admin (roleAlias.ts).
    for (const role of ['organization_admin', 'admin']) {
      as(role);
      expect(await item('ATH-UP')).toEqual(expected);
    }
  });

  it('no_improvement_shown: neither check met its bar', async () => {
    await seed('ATH-FLAT', [3, 3, 2, 3, 3], [3, 3, 3, 2, 3]);
    const result = await item('ATH-FLAT');
    expect(result).toMatchObject({ outcome: 'no_improvement_shown', reasons: [] });
    expect(result.checks).toMatchObject({
      singleCase: { verdict: 'no_effect_detected' }, dualCriterion: { verdict: 'no_effect' },
    });
  });

  it('no_improvement_shown with SCD_TESTS_DISAGREE: one check met its bar', async () => {
    await seed('ATH-SPLIT', [1, 2, 1, 2, 2], [3, 3, 3, 3, 3]);
    const result = await item('ATH-SPLIT');
    expect(result).toMatchObject({ outcome: 'no_improvement_shown', reasons: ['SCD_TESTS_DISAGREE'] });
    expect(result.checks).toMatchObject({
      singleCase: { verdict: 'effect_supported' }, dualCriterion: { verdict: 'no_effect', pointsBeyondBothLines: 4 },
    });
  });

  it.each([
    ['falling', [5, 4, 3, 2, 1], 'SCD_BASELINE_UNSTABLE'],
    ['rising', [1, 1, 2, 2, 2], 'CDC_BASELINE_ALREADY_IMPROVING'],
  ])('an abstention on a %s baseline offers neither check', async (name, before, reason) => {
    const athlete = `ATH-${name.toUpperCase()}`;
    await seed(athlete, before, [5, 5, 5, 5, 5]);
    expect(await item(athlete)).toMatchObject({
      outcome: 'unassessed', reasons: ['RULING_C_ABSTAINED', reason], checks: null, baseline: before,
    });
  });
});

describe('unassessed, never a judged result', () => {
  it('without a ratified bar: NO_RATIFIED_V2_BAR on readings that would support an improvement', async () => {
    await seed('ATH-NOBAR', LOW, HIGH, { org: NO_BAR_ORG });
    as('coach', NO_BAR_ORG);
    expect(await item('ATH-NOBAR')).toMatchObject({
      outcome: 'unassessed', reasons: ['NO_RATIFIED_V2_BAR'], checks: null, baseline: LOW, after: HIGH, start_day: START_DAY,
    });
  });

  it('a stored bar that is not the approved one: V2_BAR_REFUSED', async () => {
    await seed('ATH-ALTERED', LOW, HIGH, { org: OTHER_BAR_ORG });
    as('coach', OTHER_BAR_ORG);
    expect(await item('ATH-ALTERED')).toMatchObject({ outcome: 'unassessed', reasons: ['V2_BAR_REFUSED'], checks: null });
  });

  it('without a start day: NOT_DELIVERED, even with every reading there', async () => {
    await seed('ATH-NOSTART', LOW, HIGH, { startDay: null });
    expect(await item('ATH-NOSTART')).toMatchObject({
      outcome: 'unassessed', reasons: ['NOT_DELIVERED'], checks: null, baseline: [], after: [],
      start_day: null, start_day_version: 0, can_record_start_day: true,
    });
  });

  it('a start day before the gap was checked, too few readings, and a reading on the start day', async () => {
    await seed('ATH-EARLY', LOW, HIGH, { startDay: '2026-10-09' });
    expect(await item('ATH-EARLY')).toMatchObject({ outcome: 'unassessed', reasons: ['DELIVERY_BEFORE_EVALUATION'] });

    await seed('ATH-FEW', LOW.slice(0, 3), HIGH.slice(0, 2));
    await checkIn(ORG, 'ATH-FEW', '2026-10-06', 1); // the firing week is not "before"
    await checkIn(ORG, 'ATH-FEW', START_DAY, 5);
    await checkIn(ORG, 'ATH-FEW', '2026-10-18', null); // not answered
    await checkIn(ORG, 'ATH-FEW', '2999-01-01', 5); // after the gym's today
    expect(await item('ATH-FEW')).toMatchObject({
      outcome: 'unassessed', checks: null, baseline: LOW.slice(0, 3), after: HIGH.slice(0, 2),
      reasons: ['TOO_FEW_BASELINE_POINTS', 'TOO_FEW_AFTER_POINTS', 'STRADDLING_POINT_EXCLUDED'],
    });
  });

  it('a gap with no evaluation day, and every kind of rule gap that is not covered; a hand-filed gap has no item', async () => {
    await seed('ATH-KINDS', LOW, HIGH, { data: { energy_recent_avg: 2.5 } });
    const kinds: [string, string, Record<string, unknown>, string][] = [
      ['bad-day', RULE_7, { energy_recent_avg: 2.5, evaluated_on: '2026-02-30' }, 'EVALUATION_DAY_UNKNOWN'],
      ['soreness', RULE_7, { soreness_recent_avg: 4, evaluated_on: '2026-10-10' }, 'TARGET_MEASURE_NOT_IN_TRIGGER'],
      ['readiness', 'deterministic_rule:readiness_falling', ON_ENERGY, 'NO_SUPPORTED_BASELINE_VARIANT'],
      ['days', 'deterministic_rule:training_days_dropping', ON_ENERGY, 'NO_REPEATED_MEASURE'],
      ['stalled', 'deterministic_rule:assignments_stalled', ON_ENERGY, 'EVENT_TRIGGERED'],
      ['transfer', 'deterministic_rule:transfer_check_failed', ON_ENERGY, 'EVENT_TRIGGERED'],
      ['loss', 'deterministic_rule:competition_loss_unresolved', ON_ENERGY, 'EVENT_TRIGGERED'],
      ['load', 'deterministic_rule:load_jumped', ON_ENERGY, 'NO_FIXED_DIRECTION'],
    ];
    for (const [gap, detectedFrom, data] of kinds) await seedGap(ORG, 'ATH-KINDS', gap, { detectedFrom, data });
    await seedGap(ORG, 'ATH-KINDS', 'by-hand', { detectedFrom: 'manual_observation' });
    await seedGap(ORG, 'ATH-KINDS', 'not-a-rule', { detectedFrom: 'deterministic_rule:toString' });

    const all = await items('ATH-KINDS');
    expect(Object.fromEntries(all.map((one) => [one.gap_id, one.reasons]))).toEqual({
      'gap-ATH-KINDS': ['EVALUATION_DAY_UNKNOWN'],
      ...Object.fromEntries(kinds.map(([gap, , , reason]) => [gap, [reason]])),
    });
    for (const one of all) {
      expect(one).toMatchObject({ outcome: 'unassessed', checks: null, can_record_start_day: false });
    }
    expect(all.find((one) => one.gap_id === 'bad-day')?.evaluation_day).toBeNull();
  });
});

describe('who may read it', () => {
  beforeAll(() => seed('ATH-WHO', LOW, HIGH));

  it.each(['athlete', 'parent', 'volunteer', 'board', 'staff', 'platform_owner'])('%s is refused', async (role) => {
    as(role, ORG, role === 'athlete' ? 'ATH-WHO' : null);
    const response = await get('ATH-WHO');
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Forbidden' });
  });

  it('another gym\'s staff get the answer an id that does not exist gets', async () => {
    for (const role of ['coach', 'organization_admin']) {
      as(role, NO_BAR_ORG);
      for (const athlete of ['ATH-WHO', 'ATH-NOBODY']) {
        const response = await get(athlete);
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: 'Not found' });
      }
    }
  });

  it('the same athlete id in two gyms: each reads its own gaps, check-ins and bar', async () => {
    await seed('ATH-TWIN', LOW, HIGH);
    await seedAthlete(NO_BAR_ORG, 'ATH-TWIN');
    await checkIn(NO_BAR_ORG, 'ATH-TWIN', BEFORE_DAYS[0], 1);
    await seedGap(NO_BAR_ORG, 'ATH-TWIN', 'gap-twin-other');
    expect(await item('ATH-TWIN')).toMatchObject({ gap_id: 'gap-ATH-TWIN', outcome: 'improvement_supported' });
    const attempt = await pendingAttempt('ATH-TWIN', 300);
    as('coach', NO_BAR_ORG);
    expect(await item('ATH-TWIN')).toMatchObject({ gap_id: 'gap-twin-other', outcome: 'unassessed', baseline: [1], after: [] });
    // The one write stays in the reader's gym too.
    expect(await attemptStatus(attempt)).toBe('pending');
  });

  it('a deleted athlete is not found, by the access check and again inside the snapshot', async () => {
    await seed('ATH-GONE', LOW, HIGH);
    await db.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = 'ATH-GONE'`, [ORG]);
    expect((await get('ATH-GONE')).status).toBe(404);
    expect(await readGapOutcomes(ORG, 'ATH-GONE')).toBeNull();
  });
});

describe('a start-day change on its way (7.3)', () => {
  it('a pending attempt hides the verdict and the start day; only that gap', async () => {
    await seed('ATH-PEND', LOW, HIGH);
    await seedGap(ORG, 'ATH-PEND', 'gap-pend-second');
    const attempt = await pendingAttempt('ATH-PEND', 50);
    const all = await items('ATH-PEND');
    expect(all.find((one) => one.gap_id === 'gap-ATH-PEND')).toEqual({
      ...HIDDEN, gap_id: 'gap-ATH-PEND', evaluation_day: '2026-10-10', start_day_version: 1,
      start_day_changed: false, can_record_start_day: true,
    });
    expect(all.find((one) => one.gap_id === 'gap-pend-second')).toMatchObject({
      change_pending: false, outcome: 'improvement_supported',
    });
    expect(await attemptStatus(attempt)).toBe('pending');
  });

  it('an attempt past 60 seconds is closed by the read, for this athlete only, and nothing else is written', async () => {
    await seed('ATH-OLD', LOW, HIGH);
    await seed('ATH-OLD-TOO', LOW, HIGH);
    const mine = await pendingAttempt('ATH-OLD', 61);
    const theirs = await pendingAttempt('ATH-OLD-TOO', 61);
    const gapRow = () => db.query(`select *, xmin::text from pilot.progression_gaps where gap_id = 'gap-ATH-OLD'`);
    const before = (await gapRow()).rows;
    expect(await item('ATH-OLD')).toMatchObject({ change_pending: false, outcome: 'improvement_supported' });
    expect(await attemptStatus(mine)).toBe('expired');
    expect(await attemptStatus(theirs)).toBe('pending');
    expect((await gapRow()).rows).toEqual(before);
  });

  it('101 expired attempts take two reads, 100 a pass, and then the verdict shows', async () => {
    await seed('ATH-MANY', LOW, HIGH);
    for (let n = 0; n < 101; n += 1) await pendingAttempt('ATH-MANY', 300);
    expect(await item('ATH-MANY')).toMatchObject(HIDDEN);
    const { rows } = await db.query(
      `select count(*)::int as n from pilot.progression_gap_start_day_attempts where athlete_id = 'ATH-MANY' and status = 'pending'`,
    );
    expect(rows[0].n).toBe(1);
    expect(await item('ATH-MANY')).toMatchObject({ change_pending: false, outcome: 'improvement_supported' });
  });

  it('one its writer still holds stays pending and hidden, and the read does not wait for it', async () => {
    await seed('ATH-HELD', LOW, HIGH);
    const attempt = await pendingAttempt('ATH-HELD', 300);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await db.query('begin');
    try {
      await db.query('select 1 from pilot.progression_gap_start_day_attempts where attempt_id = $1 for update', [attempt]);
      expect(await item('ATH-HELD')).toMatchObject(HIDDEN);
      expect(warn).not.toHaveBeenCalled(); // skipped, not a lock wait that timed out
    } finally {
      await db.query('rollback');
      warn.mockRestore();
    }
    expect(await item('ATH-HELD')).toMatchObject({ change_pending: false, outcome: 'improvement_supported' });
  });

  it('when the expiry pass cannot run, the read still answers and the gap stays hidden', async () => {
    await seed('ATH-BLOCKED', LOW, HIGH);
    await pendingAttempt('ATH-BLOCKED', 300);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await db.query('begin');
    try {
      await db.query('lock table pilot.progression_gap_start_day_attempts in share row exclusive mode');
      expect(await item('ATH-BLOCKED')).toMatchObject(HIDDEN);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('not closed'), { code: '55P03' });
    } finally {
      await db.query('rollback');
      warn.mockRestore();
    }
  });

  it('a change committed while the read runs is not mixed into it', async () => {
    await seed('ATH-SNAP', LOW, HIGH.slice(0, 4));
    const { databaseNow: real } = jest.requireActual<typeof import('./databaseClock')>('./databaseClock');
    (databaseNow as jest.Mock).mockImplementationOnce(async () => {
      await checkIn(ORG, 'ATH-SNAP', AFTER_DAYS[4], 4); // commits before the check-ins are read
      return real();
    });
    expect(await item('ATH-SNAP')).toMatchObject({ outcome: 'unassessed', reasons: ['TOO_FEW_AFTER_POINTS'], after: HIGH.slice(0, 4) });
    expect(await item('ATH-SNAP')).toMatchObject({ outcome: 'improvement_supported' });
  });
});
