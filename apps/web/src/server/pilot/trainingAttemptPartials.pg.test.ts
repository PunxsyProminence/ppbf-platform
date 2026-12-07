// Real PostgreSQL-backed contract test for FAIL-1a: partial outcomes on
// training attempts (CAP-G-002; OVERWATCH GO on #2495). The lane's named
// pass/fail test.
//
// What reading SQL cannot prove and this does:
//   1. a partly-done attempt is one attempt row plus one mark, and the
//      attempt's made is exactly what computeMade gives from its own numbers --
//      the mark never alters it;
//   2. an attempt recorded without a mark reads, field for field, what the
//      attempt read returned before the partials join existed;
//   3. the transfer readout: unmarked attempts give the same counts as the
//      readout's query before this lane; a marked attempt is in neither side;
//   4. a mark cannot be edited in place, and erasing the athlete takes the
//      attempt and the mark with it;
//   5. through the real route: every staff role that records may mark (Q1 B),
//      an athlete may not and nothing is written, a coach of another gym gets
//      the hidden not-found, and the athlete reading their own attempts sees
//      the two lines and no marker account id;
//   6. the migration runs twice cleanly, and the runner's readiness read
//      refuses a table whose freeze trigger is missing.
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-attempt-partials-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-training-attempt-partials-migration.mjs');
const TEST_DB_NAME = 'attempt_partials';

const BASE_SQL = 'pilot_slice_postgres.sql';
const ATTEMPTS_SQL = 'pilot_slice_postgres_training_attempts_migration.sql';
const SPARRING_SQL = 'pilot_slice_postgres_sparring_attempt_contexts_migration.sql';
const REVIEWS_SQL = 'pilot_slice_postgres_training_attempt_reviews_migration.sql';
// pilot.athletes.deleted_at, which the real athlete-access check reads.
const DELETION_SQL = 'pilot_slice_postgres_data_retention_deletion_migration.sql';
const PARTIALS_SQL = 'pilot_slice_postgres_training_attempt_partials_migration.sql';

// Jest's CJS transform rewrites a bare import() into require(), which cannot
// load an ESM .mjs runner; same pattern as trainingAttempts.pg.test.ts.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-partials';
const OTHER_ORG_ID = 'org-partials-elsewhere';
const COACH_ID = 'acct-partials-coach';
const ORG_ADMIN_ID = 'acct-partials-org-admin';
const ADMIN_ID = 'acct-partials-admin';
const ATHLETE_ACCOUNT_ID = 'acct-partials-athlete';
const FOREIGN_COACH_ID = 'acct-partials-foreign-coach';
const ATHLETE_ID = 'ath-partials-1';
const ERASED_ATHLETE_ID = 'ath-partials-erased';

// The attempt read's select list exactly as it stood on main before FAIL-1a
// (trainingAttempts.ts at 925ee136), over the view alone. Case 2 compares the
// new read against it field for field.
const FIELDS_BEFORE = `v.organization_id, v.attempt_id, v.athlete_id, v.athlete_name,
  v.context_type, v.context_id, v.metric_kind, v.direction,
  v.target_value::text as target_value, v.achieved_value::text as achieved_value,
  v.made, v.note, v.attempted_at, v.recorded_by_role,
  v.current_review_id, v.review_state,
  v.corrected_target_value::text as corrected_target_value,
  v.corrected_achieved_value::text as corrected_achieved_value,
  v.corrected_made, v.review_reason, v.reviewed_at,
  v.effective_target_value::text as effective_target_value,
  v.effective_achieved_value::text as effective_achieved_value,
  v.effective_made`;

// The transfer readout's query exactly as it stood on main before FAIL-1a
// (falseProgress.ts at 925ee136). Case 3 compares the new readout against it.
const READOUT_BEFORE = `select metric_kind,
       count(*) filter (where context_type = any($4) and effective_made) as controlled_makes,
       count(*) filter (where context_type = any($4) and not effective_made) as controlled_misses,
       count(*) filter (where context_type = any($5) and effective_made) as live_makes,
       count(*) filter (where context_type = any($5) and not effective_made) as live_misses
     from pilot.v_training_attempts_effective
     where organization_id = $1 and athlete_id = $2
       and effective_made is not null
       and attempted_at >= now() - make_interval(days => $3)
     group by metric_kind
     order by metric_kind`;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let attempts: typeof import('./trainingAttempts');
let falseProgress: typeof import('./falseProgress');
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;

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
            ($6, 'coach', $7, 'microsoft')
     on conflict do nothing`,
    [COACH_ID, ORG_ID, ORG_ADMIN_ID, ADMIN_ID, ATHLETE_ACCOUNT_ID, FOREIGN_COACH_ID, OTHER_ORG_ID],
  );
  for (const athleteId of [ATHLETE_ID, ERASED_ATHLETE_ID]) {
    await c.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Partials Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
       on conflict do nothing`,
      [ORG_ID, athleteId, COACH_ID],
    );
  }
}

const HELD = 'Feet and guard held the whole round';
const DID_NOT_HOLD = 'Right hand dropped after the third exchange';

async function record(input: {
  contextType?: import('./trainingAttempts').AttemptContextType;
  targetValue?: number | null;
  achievedValue: number;
  partial?: { held: string; didNotHold: string } | null;
  athleteId?: string;
}) {
  const row = await attempts.recordAttempt({
    organizationId: ORG_ID,
    athleteId: input.athleteId ?? ATHLETE_ID,
    contextType: input.contextType ?? 'assessment',
    metricKind: 'reps',
    targetValue: input.targetValue === undefined ? 10 : input.targetValue,
    achievedValue: input.achievedValue,
    partial: input.partial ?? null,
    recordedByAccountId: COACH_ID,
  });
  if (!row) throw new Error('setup: attempt not recorded');
  return row;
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

  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyMigrationTransaction = runner.applyMigrationTransaction as typeof applyMigrationTransaction;

  const migrate = await client();
  for (const file of [BASE_SQL, ATTEMPTS_SQL, SPARRING_SQL, REVIEWS_SQL, DELETION_SQL]) {
    await migrate.query(await readMigration(file));
  }
  // Through the runner, so its readiness read is exercised on a real catalog.
  await applyMigrationTransaction(migrate, await readMigration(PARTIALS_SQL));
  await seedTenancy(migrate);
  await migrate.end();

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  attempts = await import('./trainingAttempts');
  falseProgress = await import('./falseProgress');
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
  const c = await client();
  try {
    await c.query('truncate pilot.training_attempt_partials, pilot.training_attempt_reviews, pilot.training_attempts cascade');
  } finally {
    await c.end();
  }
});

describe('1. a partly-done attempt: the attempt is recorded as always, the mark sits beside it', () => {
  it.each([
    ['numbers say made', 12, true],
    ['numbers say missed', 7, false],
  ])('%s: made stays what computeMade gives, and the mark carries both parts', async (_label, achieved, expected) => {
    const row = await record({ achievedValue: achieved, partial: { held: `  ${HELD}  `, didNotHold: DID_NOT_HOLD } });

    expect(row.made).toBe(attempts.computeMade(10, achieved, 'at_least'));
    expect(row.made).toBe(expected);
    expect(row.partial_held).toBe(HELD);
    expect(row.partial_did_not_hold).toBe(DID_NOT_HOLD);

    const source = await rows<{ made: boolean }>(
      'select made from pilot.training_attempts where organization_id = $1 and attempt_id = $2',
      [ORG_ID, row.attempt_id],
    );
    expect(source).toEqual([{ made: expected }]);
    const marks = await rows<{ held: string; did_not_hold: string; marked_by_account_id: string }>(
      'select held, did_not_hold, marked_by_account_id from pilot.training_attempt_partials where organization_id = $1',
      [ORG_ID],
    );
    expect(marks).toEqual([{ held: HELD, did_not_hold: DID_NOT_HOLD, marked_by_account_id: COACH_ID }]);
  });

  it('a mark on a target-less measurement keeps its made null', async () => {
    const row = await record({ targetValue: null, achievedValue: 4, partial: { held: HELD, didNotHold: DID_NOT_HOLD } });
    expect(row.made).toBeNull();
    expect(row.partial_held).toBe(HELD);
  });

  it('a blank part is refused before anything is written', async () => {
    await expect(record({ achievedValue: 8, partial: { held: ' \t\n', didNotHold: DID_NOT_HOLD } }))
      .rejects.toThrow('what held and what did not hold');
    await expect(record({ achievedValue: 8, partial: { held: HELD, didNotHold: 'x'.repeat(501) } }))
      .rejects.toThrow('at most 500');
    expect(await rows('select 1 from pilot.training_attempts')).toHaveLength(0);
  });

  it('the database refuses a blank or over-long part on its own', async () => {
    const row = await record({ achievedValue: 8 });
    for (const [held, didNotHold] of [[' \t\n\r', DID_NOT_HOLD], [HELD, 'x'.repeat(501)]]) {
      await expect(rows(
        `insert into pilot.training_attempt_partials (organization_id, attempt_id, held, did_not_hold, marked_by_account_id)
         values ($1, $2, $3, $4, $5)`,
        [ORG_ID, row.attempt_id, held, didNotHold, COACH_ID],
      )).rejects.toThrow(/check constraint/);
    }
  });

  it('a mark cannot claim an attempt of another organization', async () => {
    const row = await record({ achievedValue: 8 });
    await expect(rows(
      `insert into pilot.training_attempt_partials (organization_id, attempt_id, held, did_not_hold, marked_by_account_id)
       values ($1, $2, $3, $4, $5)`,
      [OTHER_ORG_ID, row.attempt_id, HELD, DID_NOT_HOLD, FOREIGN_COACH_ID],
    )).rejects.toThrow(/foreign key/);
  });
});

describe('2. an unmarked attempt reads exactly as it did before the partials join', () => {
  it('listAttempts and recordAttempt return the old read, field for field, plus two nulls', async () => {
    const recorded = await record({ achievedValue: 9, contextType: 'open_sparring' });
    await record({ achievedValue: 12, partial: { held: HELD, didNotHold: DID_NOT_HOLD } });
    await attempts.recordReview({
      organizationId: ORG_ID,
      attemptId: recorded.attempt_id,
      reviewState: 'corrected',
      correctedAchievedValue: 11,
      correctedTargetValue: 10,
      reason: 'Counted the last rep twice',
      reviewedByAccountId: COACH_ID,
    });

    const listed = await attempts.listAttempts(ORG_ID, ATHLETE_ID);
    const unmarked = listed.find((item) => item.attempt_id === recorded.attempt_id);
    const before = await rows<Record<string, unknown>>(
      `select ${FIELDS_BEFORE} from pilot.v_training_attempts_effective v
       where v.organization_id = $1 and v.attempt_id = $2`,
      [ORG_ID, recorded.attempt_id],
    );
    expect(before).toHaveLength(1);
    expect(unmarked).toEqual({ ...before[0], partial_held: null, partial_did_not_hold: null });

    const { partial_held: held, partial_did_not_hold: didNotHold, ...rest } = recorded;
    expect(held).toBeNull();
    expect(didNotHold).toBeNull();
    expect(Object.keys(rest).sort()).toEqual(Object.keys(before[0]).sort());
    // One row per attempt: the join never multiplies or drops rows.
    expect(listed).toHaveLength(2);
  });
});

describe('3. the transfer readout', () => {
  async function readoutBefore(): Promise<Array<Record<string, unknown>>> {
    // The old query, with the context classes and window falseProgress uses.
    return rows(READOUT_BEFORE, [
      ORG_ID, ATHLETE_ID, falseProgress.TRANSFER_WINDOW_DAYS,
      [...falseProgress.CONTROLLED_CONTEXTS], [...falseProgress.LIVE_CONTEXTS],
    ]);
  }

  function asCounts(readout: Awaited<ReturnType<typeof falseProgress.getTransferReadout>>) {
    return readout.map((r) => ({
      metric_kind: r.metric_kind,
      controlled_makes: String(r.controlled_makes),
      controlled_misses: String(r.controlled_misses),
      live_makes: String(r.live_makes),
      live_misses: String(r.live_misses),
    }));
  }

  it('with no marks, the counts equal the old query; marked attempts then change neither side', async () => {
    for (const [context, achieved] of [
      ['assessment', 12], ['assessment', 11], ['session', 7], ['sparring_drills', 10],
      ['open_sparring', 6], ['open_sparring', 13], ['technical_sparring', 4],
    ] as const) {
      await record({ contextType: context, achievedValue: achieved });
    }
    const unmarkedReadout = await falseProgress.getTransferReadout(ORG_ID, ATHLETE_ID);
    expect(asCounts(unmarkedReadout)).toEqual(await readoutBefore());
    expect(unmarkedReadout).toEqual([expect.objectContaining({
      metric_kind: 'reps', controlled_makes: 2, controlled_misses: 1, live_makes: 2, live_misses: 2,
    })]);

    // One marked attempt the numbers call a make, one they call a miss, on each side.
    for (const [context, achieved] of [
      ['assessment', 15], ['assessment', 3], ['open_sparring', 12], ['open_sparring', 2],
    ] as const) {
      await record({ contextType: context, achievedValue: achieved, partial: { held: HELD, didNotHold: DID_NOT_HOLD } });
    }
    const afterMarks = await falseProgress.getTransferReadout(ORG_ID, ATHLETE_ID);
    expect(afterMarks).toEqual(unmarkedReadout);
    // Negative control: the old query would have counted all four.
    expect(await readoutBefore()).toEqual([{
      metric_kind: 'reps', controlled_makes: '3', controlled_misses: '2', live_makes: '3', live_misses: '3',
    }]);
  });
});

describe('4. a mark is fixed, and erasure still works', () => {
  it('an UPDATE of a mark is refused and the mark is unchanged', async () => {
    const row = await record({ achievedValue: 8, partial: { held: HELD, didNotHold: DID_NOT_HOLD } });
    await expect(rows(
      `update pilot.training_attempt_partials set held = 'changed' where organization_id = $1 and attempt_id = $2`,
      [ORG_ID, row.attempt_id],
    )).rejects.toThrow('TRAINING_ATTEMPT_PARTIAL_IMMUTABLE');
    expect(await rows('select held from pilot.training_attempt_partials')).toEqual([{ held: HELD }]);
  });

  it('a second mark on the same attempt is refused', async () => {
    const row = await record({ achievedValue: 8, partial: { held: HELD, didNotHold: DID_NOT_HOLD } });
    await expect(rows(
      `insert into pilot.training_attempt_partials (organization_id, attempt_id, held, did_not_hold, marked_by_account_id)
       values ($1, $2, 'again', 'again', $3)`,
      [ORG_ID, row.attempt_id, COACH_ID],
    )).rejects.toThrow(/duplicate key/);
  });

  it('deleting the athlete removes their attempts and marks', async () => {
    await record({ athleteId: ERASED_ATHLETE_ID, achievedValue: 8, partial: { held: HELD, didNotHold: DID_NOT_HOLD } });
    await rows('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG_ID, ERASED_ATHLETE_ID]);
    expect(await rows('select 1 from pilot.training_attempts')).toHaveLength(0);
    expect(await rows('select 1 from pilot.training_attempt_partials')).toHaveLength(0);
  });
});

describe('5. through the route: who may mark, and who reads it', () => {
  const mockRequirePrincipal = requirePrincipal as jest.Mock;
  let route: typeof import('@/app/api/pilot/training-attempts/route');

  beforeAll(async () => {
    route = await import('@/app/api/pilot/training-attempts/route');
  });

  function signInAs(accountId: string, role: PilotPrincipal['role'], organizationId = ORG_ID, athleteId: string | null = null) {
    mockRequirePrincipal.mockResolvedValue({
      accountId, role, organizationId, athleteId,
      sessionToken: `token-${accountId}`, authProvider: 'microsoft',
    } satisfies PilotPrincipal);
  }

  const post = (body: unknown) => route.POST(new NextRequest('http://localhost/api/pilot/training-attempts', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
  const markedBody = {
    athlete_id: ATHLETE_ID, metric_kind: 'reps', context_type: 'open_floor', target_value: 10, achieved_value: 8,
    partial: { held: HELD, did_not_hold: DID_NOT_HOLD },
  };

  it.each([
    ['coach', COACH_ID],
    ['organization_admin', ORG_ADMIN_ID],
    ['admin', ADMIN_ID],
  ] as const)('%s may record a partly-done attempt', async (role, accountId) => {
    signInAs(accountId, role);
    const response = await post(markedBody);
    expect(response.status).toBe(200);
    const { item } = (await response.json()) as { item: Record<string, unknown> };
    expect(item).toMatchObject({ made: false, partial_held: HELD, partial_did_not_hold: DID_NOT_HOLD });
    expect(await rows('select marked_by_account_id from pilot.training_attempt_partials'))
      .toEqual([{ marked_by_account_id: accountId }]);
  });

  it('an athlete sending a mark is refused and nothing is written; without one they record as before', async () => {
    signInAs(ATHLETE_ACCOUNT_ID, 'athlete', ORG_ID, ATHLETE_ID);
    const refused = await post(markedBody);
    expect(refused.status).toBe(403);
    expect(await rows('select 1 from pilot.training_attempts')).toHaveLength(0);
    expect(await rows('select 1 from pilot.training_attempt_partials')).toHaveLength(0);

    const unmarkedBody: Record<string, unknown> = { ...markedBody };
    delete unmarkedBody.partial;
    const allowed = await post(unmarkedBody);
    expect(allowed.status).toBe(200);
    expect(await rows('select 1 from pilot.training_attempts')).toHaveLength(1);
  });

  it('a coach of another gym gets the hidden not-found and nothing is written', async () => {
    signInAs(FOREIGN_COACH_ID, 'coach', OTHER_ORG_ID);
    const response = await post(markedBody);
    expect([403, 404]).toContain(response.status);
    expect(await rows('select 1 from pilot.training_attempts')).toHaveLength(0);
    expect(await rows('select 1 from pilot.training_attempt_partials')).toHaveLength(0);

    const read = await route.GET(new NextRequest(`http://localhost/api/pilot/training-attempts?athlete_id=${ATHLETE_ID}`));
    expect([403, 404]).toContain(read.status);
  });

  it('a malformed mark is a 400 and nothing is written', async () => {
    signInAs(COACH_ID, 'coach');
    for (const partial of [{ held: HELD }, { held: '   ', did_not_hold: DID_NOT_HOLD }, { held: 7, did_not_hold: DID_NOT_HOLD }]) {
      const response = await post({ ...markedBody, partial });
      expect(response.status).toBe(400);
    }
    expect(await rows('select 1 from pilot.training_attempts')).toHaveLength(0);
  });

  it('the athlete reads the two lines on their own attempt, and no marker account id', async () => {
    signInAs(COACH_ID, 'coach');
    expect((await post(markedBody)).status).toBe(200);

    signInAs(ATHLETE_ACCOUNT_ID, 'athlete', ORG_ID, ATHLETE_ID);
    const response = await route.GET(new NextRequest(`http://localhost/api/pilot/training-attempts?athlete_id=${ATHLETE_ID}`));
    expect(response.status).toBe(200);
    const text = await response.text();
    const { items } = JSON.parse(text) as { items: Array<Record<string, unknown>> };
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ partial_held: HELD, partial_did_not_hold: DID_NOT_HOLD });
    expect(text).not.toContain(COACH_ID);
    expect(Object.keys(items[0])).not.toContain('marked_by_account_id');
  });
});

describe('6. the migration and its runner', () => {
  it('re-applying the migration is a no-op that leaves rows untouched', async () => {
    await record({ achievedValue: 8, partial: { held: HELD, didNotHold: DID_NOT_HOLD } });
    const c = await client();
    try {
      await applyMigrationTransaction(c, await readMigration(PARTIALS_SQL));
      await applyMigrationTransaction(c, await readMigration(PARTIALS_SQL));
    } finally {
      await c.end();
    }
    expect(await rows('select held from pilot.training_attempt_partials')).toEqual([{ held: HELD }]);
  });

  it('the readiness read refuses a table whose freeze trigger is gone, and rolls back', async () => {
    const c = await client();
    try {
      await expect(applyMigrationTransaction(
        c,
        'drop trigger pilot_training_attempt_partials_freeze on pilot.training_attempt_partials',
      )).rejects.toThrow('TRAINING_ATTEMPT_PARTIALS_NOT_READY:trigger_ready');
      const trigger = await c.query(
        `select 1 from pg_trigger where tgname = 'pilot_training_attempt_partials_freeze'`,
      );
      expect(trigger.rows).toHaveLength(1);
    } finally {
      await c.end();
    }
  });
});
