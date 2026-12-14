// Real PostgreSQL-backed test for PRESS-1a (CAP-G-009; OVERWATCH GO on #2523,
// which asked for the SQL to run against the real pilot.v_training_attempts_effective
// view before READY).
//
// What the mocked route test cannot prove and this does:
//   1. both reads run on the real view and partials table, and return only the
//      asked athlete's own attempts in the caller's own organization: another
//      athlete of the same gym, and an athlete with the SAME athlete_id in another
//      gym, never reach the answer;
//   2. the effective interpretation: a correction's values and verdict count, a
//      dispute is left out and counted, a partly-done mark is neither met nor
//      missed, a time keeps its stored at_most verdict;
//   3. the period is the Transfer Check's rolling window: an attempt just older
//      than N days is not read, one just inside is, and a wider period reads both;
//      and a step's met and missed counts equal the Transfer Check's own counts;
//   4. through the real route with the real athlete-access check: each staff role
//      reads its own gym's athlete; an athlete account is refused; a coach of
//      another gym reads only its own gym's athlete of that id; an erased athlete
//      is refused.
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import type { PilotPrincipal } from './auth';
import { requirePrincipal } from './http';

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-pressure-steps-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const PARTIALS_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-training-attempt-partials-migration.mjs');
const TEST_DB_NAME = 'pressure_steps';

const BASE_SQL = 'pilot_slice_postgres.sql';
const ATTEMPTS_SQL = 'pilot_slice_postgres_training_attempts_migration.sql';
const SPARRING_SQL = 'pilot_slice_postgres_sparring_attempt_contexts_migration.sql';
const REVIEWS_SQL = 'pilot_slice_postgres_training_attempt_reviews_migration.sql';
// pilot.athletes.deleted_at, which the real athlete-access check reads.
const DELETION_SQL = 'pilot_slice_postgres_data_retention_deletion_migration.sql';
const PARTIALS_SQL = 'pilot_slice_postgres_training_attempt_partials_migration.sql';

// Jest's CJS transform rewrites a bare import() into require(), which cannot
// load an ESM .mjs runner; same pattern as trainingAttemptPartials.pg.test.ts.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-press';
const OTHER_ORG_ID = 'org-press-elsewhere';
const COACH_ID = 'acct-press-coach';
const ORG_ADMIN_ID = 'acct-press-org-admin';
const ADMIN_ID = 'acct-press-admin';
const ATHLETE_ACCOUNT_ID = 'acct-press-athlete';
const FOREIGN_COACH_ID = 'acct-press-foreign-coach';
const PARENT_ACCOUNT_ID = 'acct-press-parent';
const PARENT_ID = 'par-press-1';
// The same athlete id exists in both gyms, so only the organization filter keeps them apart.
const ATHLETE_ID = 'ath-press-1';
const SAME_GYM_OTHER_ATHLETE_ID = 'ath-press-2';
const ERASED_ATHLETE_ID = 'ath-press-erased';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let attempts: typeof import('./trainingAttempts');
let steps: typeof import('./pressureContactSteps');
let route: typeof import('@/app/api/pilot/coach/pressure-contact-steps/route');

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

function readMigration(name: string): Promise<string> {
  return fs.readFile(path.join(INFRA_DIR, name), 'utf8');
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

async function client(): Promise<Client> {
  const c = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await c.connect();
  return c;
}

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const c = await client();
  try {
    return (await c.query(sql, params)).rows as T[];
  } finally {
    await c.end();
  }
}

async function exec(sql: string, params: unknown[] = []): Promise<void> {
  const c = await client();
  try {
    await c.query(sql, params);
  } finally {
    await c.end();
  }
}

async function seedTenancy(c: Client): Promise<void> {
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await c.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }
  await c.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $2, 'microsoft'), ($3, 'organization_admin', $2, 'microsoft'),
            ($4, 'admin', $2, 'microsoft'), ($5, 'athlete', $2, 'microsoft'),
            ($6, 'coach', $7, 'microsoft'), ($8, 'parent', $2, 'microsoft')
     on conflict do nothing`,
    [COACH_ID, ORG_ID, ORG_ADMIN_ID, ADMIN_ID, ATHLETE_ACCOUNT_ID, FOREIGN_COACH_ID, OTHER_ORG_ID, PARENT_ACCOUNT_ID],
  );
  const athletes: Array<[string, string, string]> = [
    [ORG_ID, ATHLETE_ID, COACH_ID],
    [ORG_ID, SAME_GYM_OTHER_ATHLETE_ID, COACH_ID],
    [ORG_ID, ERASED_ATHLETE_ID, COACH_ID],
    [OTHER_ORG_ID, ATHLETE_ID, FOREIGN_COACH_ID],
  ];
  for (const [org, athleteId, coachId] of athletes) {
    await c.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Press Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
       on conflict do nothing`,
      [org, athleteId, coachId],
    );
  }
  await c.query(
    `update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`,
    [ORG_ID, ERASED_ATHLETE_ID],
  );
  // A guardian linked to the athlete: the one family principal the real
  // athlete-access check admits, so only the route's role gate keeps it out.
  await c.query(
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, $2, $3, 'Guardian')`,
    [ORG_ID, PARENT_ID, PARENT_ACCOUNT_ID],
  );
  await c.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
     values ($1, $2, $3, 'guardian')`,
    [ORG_ID, PARENT_ID, ATHLETE_ID],
  );
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

async function record(input: {
  context: import('./trainingAttempts').AttemptContextType;
  achieved: number;
  target?: number | null;
  metric?: import('./trainingAttempts').AttemptMetricKind;
  direction?: import('./trainingAttempts').AttemptDirection;
  partial?: boolean;
  athleteId?: string;
  organizationId?: string;
  recorder?: string;
  daysAgo?: number;
  hoursAgo?: number;
}): Promise<string> {
  const row = await attempts.recordAttempt({
    organizationId: input.organizationId ?? ORG_ID,
    athleteId: input.athleteId ?? ATHLETE_ID,
    contextType: input.context,
    metricKind: input.metric ?? 'reps',
    direction: input.direction,
    targetValue: input.target === undefined ? 10 : input.target,
    achievedValue: input.achieved,
    note: 'private note',
    partial: input.partial ? { held: 'private held part', didNotHold: 'private part that did not hold' } : null,
    recordedByAccountId: input.recorder ?? COACH_ID,
  });
  if (!row) throw new Error('setup: attempt not recorded');
  if (input.daysAgo !== undefined || input.hoursAgo !== undefined) {
    await exec(
      `update pilot.training_attempts set attempted_at = now() - make_interval(days => $3, hours => $4)
        where organization_id = $1 and attempt_id = $2`,
      [input.organizationId ?? ORG_ID, row.attempt_id, input.daysAgo ?? 0, input.hoursAgo ?? 0],
    );
  }
  return row.attempt_id;
}

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: COACH_ID,
    role: 'coach',
    organizationId: ORG_ID,
    athleteId: undefined,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

async function viaRoute(who: Partial<PilotPrincipal>, q: string) {
  (requirePrincipal as jest.Mock).mockResolvedValue(principal(who));
  return route.GET(new NextRequest(`http://localhost/api/pilot/coach/pressure-contact-steps?${q}`));
}

type Readout = import('./pressureContactSteps').PressureReadout;
const lineOf = (readout: Readout, context: string) =>
  readout.steps!.flatMap((s) => s.contexts).find((c) => c.context_type === context)!;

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

  const runner = await nativeDynamicImport(pathToFileURL(PARTIALS_RUNNER_PATH).href);
  const applyMigrationTransaction = runner.applyMigrationTransaction as (c: Client, sql: string) => Promise<void>;

  const migrate = await client();
  for (const file of [BASE_SQL, ATTEMPTS_SQL, SPARRING_SQL, REVIEWS_SQL, DELETION_SQL]) {
    await migrate.query(await readMigration(file));
  }
  await applyMigrationTransaction(migrate, await readMigration(PARTIALS_SQL));
  await seedTenancy(migrate);
  await migrate.end();

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  attempts = await import('./trainingAttempts');
  steps = await import('./pressureContactSteps');
  route = await import('@/app/api/pilot/coach/pressure-contact-steps/route');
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
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

beforeEach(async () => {
  await exec('truncate pilot.training_attempt_partials, pilot.training_attempt_reviews, pilot.training_attempts cascade');
});

describe('1. only the asked athlete, only the caller\'s gym', () => {
  it('another athlete of the same gym and the same athlete id in another gym never reach the answer', async () => {
    await record({ context: 'session', achieved: 12 });
    await record({ context: 'open_sparring', achieved: 4 });
    await record({ context: 'session', achieved: 15, athleteId: SAME_GYM_OTHER_ATHLETE_ID });
    await record({ context: 'open_sparring', achieved: 15, athleteId: SAME_GYM_OTHER_ATHLETE_ID, metric: 'rounds' });
    await record({ context: 'session', achieved: 16, organizationId: OTHER_ORG_ID, recorder: FOREIGN_COACH_ID });
    await record({ context: 'sparring_games', achieved: 17, organizationId: OTHER_ORG_ID, recorder: FOREIGN_COACH_ID, metric: 'load_kg' });

    const readout = await steps.getPressureContactSteps(ORG_ID, ATHLETE_ID, 'reps', 60);
    expect(readout.measures).toEqual([{ metric_kind: 'reps', attempts: 2 }]);
    expect(lineOf(readout, 'session').shown.map((a) => a.achieved)).toEqual([12]);
    expect(lineOf(readout, 'open_sparring').shown.map((a) => a.achieved)).toEqual([4]);
    expect(readout.steps!.map((s) => s.attempts)).toEqual([1, 1]);

    // A partly-done mark in the other gym on an attempt with the SAME attempt id as
    // this gym's session attempt: only the subquery's organization match keeps it
    // from marking this gym's attempt.
    const ownSession = await rows<{ attempt_id: string }>(
      `select attempt_id from pilot.training_attempts where organization_id = $1 and athlete_id = $2 and context_type = 'session'`,
      [ORG_ID, ATHLETE_ID],
    );
    await exec(
      `insert into pilot.training_attempts
         (organization_id, attempt_id, athlete_id, context_type, metric_kind, direction, target_value, achieved_value, made, recorded_by_account_id)
       values ($1, $2, $3, 'assessment', 'distance_m', 'at_least', 10, 3, false, $4)`,
      [OTHER_ORG_ID, ownSession[0].attempt_id, ATHLETE_ID, FOREIGN_COACH_ID],
    );
    await exec(
      `insert into pilot.training_attempt_partials (organization_id, attempt_id, held, did_not_hold, marked_by_account_id)
       values ($1, $2, 'held elsewhere', 'did not hold elsewhere', $3)`,
      [OTHER_ORG_ID, ownSession[0].attempt_id, FOREIGN_COACH_ID],
    );
    const again = await steps.getPressureContactSteps(ORG_ID, ATHLETE_ID, 'reps', 60);
    expect(lineOf(again, 'session')).toMatchObject({ attempts: 1, met: 1, partly_done: 0 });

    const elsewhere = await steps.getPressureContactSteps(OTHER_ORG_ID, ATHLETE_ID, 'reps', 60);
    expect(elsewhere.measures).toEqual([
      { metric_kind: 'distance_m', attempts: 1 }, { metric_kind: 'load_kg', attempts: 1 }, { metric_kind: 'reps', attempts: 1 },
    ]);
    expect(lineOf(elsewhere, 'session').shown.map((a) => a.achieved)).toEqual([16]);
    expect(lineOf(elsewhere, 'open_sparring').attempts).toBe(0);
  });
});

describe('2. the effective interpretation, as every attempt reader reads it', () => {
  it('a correction counts, a dispute is left out and counted, partly done is neither, a time keeps at_most', async () => {
    const corrected = await record({ context: 'sparring_drills', achieved: 7 });
    await attempts.recordReview({
      organizationId: ORG_ID, attemptId: corrected, reviewState: 'corrected',
      correctedTargetValue: 10, correctedAchievedValue: 11,
      reason: 'miscount on the last reps, checked on film', reviewedByAccountId: COACH_ID,
    });
    const disputed = await record({ context: 'sparring_drills', achieved: 12 });
    await attempts.recordReview({
      organizationId: ORG_ID, attemptId: disputed, reviewState: 'disputed',
      reason: 'not sure this was the drill asked for', reviewedByAccountId: COACH_ID,
    });
    await record({ context: 'sparring_drills', achieved: 12, partial: true });
    await record({ context: 'sparring_drills', achieved: 5, target: null });
    await record({ context: 'sparring_drills', achieved: 6 });
    await record({ context: 'open_floor', achieved: 9 });
    await record({ context: 'film_study', achieved: 9 });

    const readout = await steps.getPressureContactSteps(ORG_ID, ATHLETE_ID, 'reps', 60);
    const drills = lineOf(readout, 'sparring_drills');
    expect(drills).toMatchObject({ attempts: 4, met: 1, missed: 1, partly_done: 1, no_target: 1, disputed: 1, more: 0 });
    expect(drills.shown.find((a) => a.outcome === 'met')).toMatchObject({ achieved: 11, target: 10 });
    expect(drills.shown.find((a) => a.outcome === 'no_target')).toMatchObject({ achieved: 5, target: null });
    expect(readout.not_placed).toBe(2);
    expect(readout.measures).toEqual([{ metric_kind: 'reps', attempts: 7 }]);

    await record({ context: 'assessment', achieved: 42, target: 45, metric: 'time_seconds' });
    await record({ context: 'assessment', achieved: 48, target: 45, metric: 'time_seconds' });
    const times = await steps.getPressureContactSteps(ORG_ID, ATHLETE_ID, 'time_seconds', 60);
    expect(lineOf(times, 'assessment').shown.map((a) => [a.achieved, a.direction, a.outcome]).sort())
      .toEqual([[42, 'at_most', 'met'], [48, 'at_most', 'missed']]);
  });
});

describe('3. the period', () => {
  it('just inside N days is read, just outside is not; the 90-day period reads both', async () => {
    await record({ context: 'technical_sparring', achieved: 12, daysAgo: 59, hoursAgo: 23 });
    await record({ context: 'technical_sparring', achieved: 8, daysAgo: 60, hoursAgo: 1 });
    const sixty = await steps.getPressureContactSteps(ORG_ID, ATHLETE_ID, 'reps', 60);
    expect(lineOf(sixty, 'technical_sparring').shown.map((a) => a.achieved)).toEqual([12]);
    expect(sixty.measures).toEqual([{ metric_kind: 'reps', attempts: 1 }]);
    const ninety = await steps.getPressureContactSteps(ORG_ID, ATHLETE_ID, 'reps', 90);
    expect(lineOf(ninety, 'technical_sparring').shown.map((a) => a.achieved)).toEqual([12, 8]);
    expect(ninety.measures).toEqual([{ metric_kind: 'reps', attempts: 2 }]);
  });

  it('a step\'s met and missed counts are the Transfer Check\'s own counts', async () => {
    const { getTransferReadout } = await import('./falseProgress');
    for (const [context, achieved] of [
      ['session', 12], ['drill_assignment', 7], ['assessment', 11], ['sparring_drills', 4],
      ['open_sparring', 3], ['sparring_games', 10], ['open_floor', 12], ['film_study', 2],
    ] as const) await record({ context, achieved });
    await record({ context: 'session', achieved: 13, partial: true });
    await record({ context: 'technical_sparring', achieved: 2, daysAgo: 60, hoursAgo: 2 });
    const disputed = await record({ context: 'open_sparring', achieved: 12 });
    await attempts.recordReview({
      organizationId: ORG_ID, attemptId: disputed, reviewState: 'disputed',
      reason: 'not sure this was the drill asked for', reviewedByAccountId: COACH_ID,
    });

    const readout = await steps.getPressureContactSteps(ORG_ID, ATHLETE_ID, 'reps', 60);
    const [transfer] = await getTransferReadout(ORG_ID, ATHLETE_ID, 60);
    const sum = (i: number, key: 'met' | 'missed') => readout.steps![i].contexts.reduce((n, l) => n + l[key], 0);
    expect([sum(0, 'met'), sum(0, 'missed'), sum(1, 'met'), sum(1, 'missed')]).toEqual([
      transfer.controlled_makes, transfer.controlled_misses, transfer.live_makes, transfer.live_misses,
    ]);
    expect([transfer.controlled_makes, transfer.controlled_misses, transfer.live_makes, transfer.live_misses]).toEqual([2, 1, 1, 2]);
  });
});

describe('4. through the real route and the real athlete-access check', () => {
  beforeEach(async () => {
    await record({ context: 'session', achieved: 12 });
    await record({ context: 'session', achieved: 31, organizationId: OTHER_ORG_ID, recorder: FOREIGN_COACH_ID });
  });

  it.each([
    ['coach', COACH_ID],
    ['organization_admin', ORG_ADMIN_ID],
    ['admin', ADMIN_ID],
  ] as const)('%s reads its own gym\'s athlete', async (role, accountId) => {
    const response = await viaRoute({ role, accountId }, `athlete_id=${ATHLETE_ID}&metric_kind=reps`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Readout;
    expect(lineOf(body, 'session').shown.map((a) => a.achieved)).toEqual([12]);
    expect(JSON.stringify(body)).not.toMatch(/private|acct-|Press Athlete|ath-press/);
    expect(JSON.stringify(body)).not.toMatch(UUID);
  });

  it('an athlete account is refused', async () => {
    const response = await viaRoute(
      { role: 'athlete', accountId: ATHLETE_ACCOUNT_ID, athleteId: ATHLETE_ID },
      `athlete_id=${ATHLETE_ID}&metric_kind=reps`,
    );
    expect(response.status).toBe(403);
  });

  it('a guardian linked to the athlete passes the real access check, and the route still refuses them', async () => {
    const { assertActorCanAccessAthlete } = await import('./access');
    const guardian = principal({ role: 'parent', accountId: PARENT_ACCOUNT_ID });
    await expect(assertActorCanAccessAthlete(guardian, ATHLETE_ID)).resolves.toBeUndefined();
    const response = await viaRoute({ role: 'parent', accountId: PARENT_ACCOUNT_ID }, `athlete_id=${ATHLETE_ID}&metric_kind=reps`);
    expect(response.status).toBe(403);
  });

  it('a coach of another gym reads only its own gym\'s athlete of that id', async () => {
    const response = await viaRoute(
      { accountId: FOREIGN_COACH_ID, organizationId: OTHER_ORG_ID },
      `athlete_id=${ATHLETE_ID}&metric_kind=reps`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Readout;
    expect(lineOf(body, 'session').shown.map((a) => a.achieved)).toEqual([31]);
  });

  it('a coach of another gym asking for an athlete only this gym has is refused', async () => {
    const response = await viaRoute(
      { accountId: FOREIGN_COACH_ID, organizationId: OTHER_ORG_ID },
      `athlete_id=${SAME_GYM_OTHER_ATHLETE_ID}&metric_kind=reps`,
    );
    expect([403, 404]).toContain(response.status);
  });

  it.each([
    ['coach', COACH_ID],
    ['admin', ADMIN_ID],
  ] as const)('an erased or unknown athlete is refused for %s', async (role, accountId) => {
    for (const athleteId of [ERASED_ATHLETE_ID, 'ath-press-unknown']) {
      const response = await viaRoute({ role, accountId }, `athlete_id=${athleteId}&metric_kind=reps`);
      expect([403, 404]).toContain(response.status);
    }
  });
});
