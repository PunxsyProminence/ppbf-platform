// Real PostgreSQL-backed contract test for the program-phases migration
// (module 129), AND for the REAL module behavior on top of it: './db' is
// mocked to route into the embedded server (see trainingHolds.pg.test.ts
// for the same pattern), so startPhase, endPhase, and listPhases below are
// the actual production functions executing their actual SQL against
// actual rows -- not the hand-written raw-SQL inserts the rest of this
// file uses to prove schema-level constraints.
//
// What needs proving that reading SQL cannot prove: the migration creates
// the table from nothing and re-applies as a no-op; ONE OPEN PHASE per
// program is a partial unique index (a program cannot be in two blocks at
// once) while closed history accumulates freely; and a phase cannot end
// before it began. On top of that: startPhase's own date-ordering refusal
// (a new phase cannot begin before the one it replaces) and its
// auto-close-the-day-before behavior, and endPhase's already-closed and
// ends-before-it-began guards, only exist in the TS module -- the partial
// unique index only proves the DATABASE refuses two open rows, never that
// the module's own ordering rule is what keeps a second row from being
// attempted in the first place.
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

import { Client } from 'pg';

import { formatCalendarDay } from '@/lib/calendarDay';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows[0] ?? null;
  }),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    await activeClient.query('BEGIN');
    try {
      const result = await fn(activeClient);
      await activeClient.query('COMMIT');
      return result;
    } catch (error) {
      await activeClient.query('ROLLBACK');
      throw error;
    }
  }),
}));

import { gymDayIso } from '@/src/lib/gymTime';

import { withTransaction } from './db';
import { cancelPhase, endPhase, getPhase, listPhases, startPhase } from './programPhases';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-program-phases-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_program_phases_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-program-phases-migration.mjs',
);

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs runner. Building the import through `new Function`
// keeps a real dynamic import in the emitted code, which Node honors under
// --experimental-vm-modules (the flag every test:migrations:* script already
// passes). Same pattern as activityLog.pg.test.ts.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-phases';
const OTHER_ORG_ID = 'org-elsewhere';
const ADMIN_ID = 'acct-phases-admin';
const COACH_ID = 'acct-phases-coach';
const ATHLETE_ID = 'ath-phases-1';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
let baseSchemaSql: string;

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

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await client.query(baseSchemaSql);
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'organization_admin', $2, 'microsoft'), ($3, 'coach', $2, 'microsoft')
     on conflict do nothing`,
    [ADMIN_ID, ORG_ID, COACH_ID],
  );
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Phases Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
     on conflict do nothing`,
    [ORG_ID, ATHLETE_ID, COACH_ID],
  );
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

  baseSchemaSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8');
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');

  const runnerModule = await nativeDynamicImport(pathToFileURL(MIGRATION_RUNNER_PATH).href);
  applyMigrationTransaction = runnerModule.applyMigrationTransaction as (
    client: Client,
    sql: string,
  ) => Promise<void>;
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

afterEach(() => {
  activeClient = null;
});

function insertPhase(client: Client, phaseId: string, overrides: Record<string, string | null> = {}) {
  return client.query(
    `insert into pilot.program_phases
       (organization_id, phase_id, program_name, phase_name, started_on, ended_on, created_by_account_id)
     values ($1, $2, $3, $4, $5::date, $6::date, $7)`,
    [
      ORG_ID,
      phaseId,
      overrides.program_name ?? 'Youth Boxing',
      overrides.phase_name ?? 'Foundation',
      overrides.started_on ?? '2026-01-01',
      overrides.ended_on ?? null,
      ADMIN_ID,
    ],
  );
}

// startPhase now names only programs in the gym's list (26D-F7), so the
// lifecycle tests apply the programs migration and seed the names they use.
async function seedPrograms(client: Client) {
  await client.query(await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_programs_migration.sql'), 'utf8'));
  for (const [id, name] of [['pr-1', 'Youth Boxing'], ['pr-2', 'Wrestling']]) {
    await client.query(
      `insert into pilot.programs (organization_id, program_id, program_name, created_by_account_id)
       values ($1, $2, $3, $4)`,
      [ORG_ID, id, name, ADMIN_ID],
    );
  }
}

describe('program phases migration', () => {
  test('creates from nothing, re-applies as a no-op, and allows exactly one open phase per program', async () => {
    const client = await freshDatabase('phases_fresh');
    try {
      await client.query(migrationSql);
      await insertPhase(client, 'ph-1');
      await client.query(migrationSql);

      // A second OPEN phase for the same program is refused.
      await expect(insertPhase(client, 'ph-dup', { phase_name: 'Competition prep', started_on: '2026-03-01' }))
        .rejects.toMatchObject({ code: '23505' });

      // A different program may run its own open phase.
      await insertPhase(client, 'ph-other', { program_name: 'Wrestling' });

      // Closed history accumulates freely for the same program.
      await client.query(
        `update pilot.program_phases set ended_on = '2026-02-28' where organization_id = $1 and phase_id = 'ph-1'`,
        [ORG_ID],
      );
      await insertPhase(client, 'ph-2', { phase_name: 'Competition prep', started_on: '2026-03-01' });
      await client.query(
        `update pilot.program_phases set ended_on = '2026-05-31' where organization_id = $1 and phase_id = 'ph-2'`,
        [ORG_ID],
      );
      await insertPhase(client, 'ph-3', { phase_name: 'Off season', started_on: '2026-06-01' });

      // A phase cannot end before it began.
      await expect(client.query(
        `update pilot.program_phases set ended_on = '2025-12-31' where organization_id = $1 and phase_id = 'ph-3'`,
        [ORG_ID],
      )).rejects.toMatchObject({ code: '23514' });

      const rows = await client.query(
        `select count(*)::int as n from pilot.program_phases where organization_id = $1`,
        [ORG_ID],
      );
      expect(rows.rows[0].n).toBe(4);
    } finally {
      await client.end();
    }
  });
});

// The tests above prove the migration's schema. These prove the module:
// startPhase's own date-ordering refusal and its auto-close-the-day-before
// behavior, and endPhase's already-closed and ends-before-it-began guards
// -- none of which a raw-SQL insert can exercise, because none of it is a
// database constraint.
describe('the real program-phase lifecycle against real rows', () => {
  test('an open phase stored under a variant spelling is closed by a new phase for the catalog name', async () => {
    const client = await freshDatabase('phases_legacy_spelling');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      await insertPhase(client, 'ph-legacy', { program_name: 'youth boxing', started_on: '2026-01-01' });
      const next = await startPhase({
        organizationId: ORG_ID, programName: 'Youth Boxing', phaseName: 'Prep', startedOn: '2026-03-01', createdByAccountId: ADMIN_ID,
      });
      expect(next).toMatchObject({ program_name: 'Youth Boxing', ended_on: null });
      await expect(getPhase(ORG_ID, 'ph-legacy')).resolves.toMatchObject({ ended_on: '2026-02-28' });
    } finally {
      await client.end();
    }
  });

  test('a name outside the gym list is refused with nothing written; a case variant is stored as the catalog spelling', async () => {
    const client = await freshDatabase('phases_names');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      const base = { organizationId: ORG_ID, phaseName: 'Foundation', startedOn: '2026-01-01', createdByAccountId: ADMIN_ID };

      await expect(startPhase({ ...base, programName: 'Jr Boxing' })).rejects.toThrow(/not in this gym's program list/);
      const made = await startPhase({ ...base, programName: ' youth boxing ' });
      expect(made).toMatchObject({ program_name: 'Youth Boxing' });
      // The variant resolved to the same program, so it replaces the open phase rather than starting a second.
      const next = await startPhase({ ...base, programName: 'YOUTH BOXING', phaseName: 'Prep', startedOn: '2026-03-01' });
      expect(next).toMatchObject({ program_name: 'Youth Boxing' });
      await expect(getPhase(ORG_ID, made!.phase_id)).resolves.toMatchObject({ ended_on: '2026-02-28' });
      const all = await client.query('select count(*)::int as n from pilot.program_phases');
      expect(all.rows[0].n).toBe(2);
    } finally {
      await client.end();
    }
  });

  test('startPhase opens the first phase, then closes it the day before the next one begins', async () => {
    const client = await freshDatabase('phases_start_lifecycle');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);

      const first = await startPhase({
        organizationId: ORG_ID,
        programName: 'Youth Boxing',
        phaseName: 'Foundation',
        startedOn: '2026-01-01',
        createdByAccountId: ADMIN_ID,
      });
      expect(first).toMatchObject({ phase_name: 'Foundation', started_on: '2026-01-01', ended_on: null });

      const second = await startPhase({
        organizationId: ORG_ID,
        programName: 'Youth Boxing',
        phaseName: 'Competition prep',
        startedOn: '2026-03-01',
        createdByAccountId: ADMIN_ID,
      });
      expect(second).toMatchObject({ phase_name: 'Competition prep', started_on: '2026-03-01', ended_on: null });

      // The first phase was closed the day before the second began, not on
      // the same day (that would double-count the boundary date).
      await expect(getPhase(ORG_ID, first!.phase_id)).resolves.toMatchObject({ ended_on: '2026-02-28' });
    } finally {
      await client.end();
    }
  });

  test('startPhase refuses to begin before (or on) the phase it would replace', async () => {
    const client = await freshDatabase('phases_start_order');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      const open = await startPhase({
        organizationId: ORG_ID,
        programName: 'Youth Boxing',
        phaseName: 'Foundation',
        startedOn: '2026-03-01',
        createdByAccountId: ADMIN_ID,
      });

      await expect(startPhase({
        organizationId: ORG_ID,
        programName: 'Youth Boxing',
        phaseName: 'Backdated',
        startedOn: '2026-02-01',
        createdByAccountId: ADMIN_ID,
      })).resolves.toBeNull();

      // Same day is also refused, not just strictly earlier.
      await expect(startPhase({
        organizationId: ORG_ID,
        programName: 'Youth Boxing',
        phaseName: 'Same day',
        startedOn: '2026-03-01',
        createdByAccountId: ADMIN_ID,
      })).resolves.toBeNull();

      // The open phase is untouched by either refused attempt.
      await expect(getPhase(ORG_ID, open!.phase_id)).resolves.toMatchObject({ ended_on: null });
    } finally {
      await client.end();
    }
  });

  test('endPhase refuses an end date before the phase began, and is a no-op on an already-closed phase', async () => {
    const client = await freshDatabase('phases_end');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      const open = await startPhase({
        organizationId: ORG_ID,
        programName: 'Youth Boxing',
        phaseName: 'Foundation',
        startedOn: '2026-01-01',
        createdByAccountId: ADMIN_ID,
      });

      await expect(endPhase({
        organizationId: ORG_ID,
        phaseId: open!.phase_id,
        endedOn: '2025-12-31',
        wasEndedOn: null,
        record: async () => {},
      })).resolves.toBeNull();

      const ended = await endPhase({ organizationId: ORG_ID, phaseId: open!.phase_id, endedOn: '2026-04-30', wasEndedOn: null, record: async () => {} });
      expect(ended).toMatchObject({ ended_on: '2026-04-30' });

      // Already closed: a second end attempt is a quiet null, not a rewrite.
      await expect(endPhase({
        organizationId: ORG_ID,
        phaseId: open!.phase_id,
        endedOn: '2026-05-31',
        wasEndedOn: '2026-04-30',
        record: async () => {},
      })).resolves.toBeNull();
      await expect(getPhase(ORG_ID, open!.phase_id)).resolves.toMatchObject({ ended_on: '2026-04-30' });
    } finally {
      await client.end();
    }
  });

  test('listPhases surfaces open phases before closed history, and filters by program', async () => {
    const client = await freshDatabase('phases_listing');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      const boxingClosed = await startPhase({
        organizationId: ORG_ID,
        programName: 'Youth Boxing',
        phaseName: 'Foundation',
        startedOn: '2026-01-01',
        createdByAccountId: ADMIN_ID,
      });
      const boxingOpen = await startPhase({
        organizationId: ORG_ID,
        programName: 'Youth Boxing',
        phaseName: 'Competition prep',
        startedOn: '2026-03-01',
        createdByAccountId: ADMIN_ID,
      });
      await startPhase({
        organizationId: ORG_ID,
        programName: 'Wrestling',
        phaseName: 'Foundation',
        startedOn: '2026-01-01',
        createdByAccountId: ADMIN_ID,
      });

      const boxing = await listPhases(ORG_ID, 'Youth Boxing');
      expect(boxing.map((p) => p.phase_id)).toEqual([boxingOpen!.phase_id, boxingClosed!.phase_id]);

      const all = await listPhases(ORG_ID);
      expect(all).toHaveLength(3);
    } finally {
      await client.end();
    }
  });
});

// A future start must not end the running phase early or show as current
// (26D-F11). Days are counted from the real gym day, which is what the module reads.
describe('a phase that starts later, today, or in the past', () => {
  const today = gymDayIso(new Date()) as string;
  const fromToday = (days: number) =>
    new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

  const start = (phaseName: string, startedOn: string) => startPhase({
    organizationId: ORG_ID, programName: 'Youth Boxing', phaseName, startedOn, createdByAccountId: ADMIN_ID,
  });
  const states = async () => (await listPhases(ORG_ID)).map((p) => [p.phase_name, p.state, p.ended_on]);

  async function withRunningPhase(dbName: string, run: () => Promise<void>) {
    const client = await freshDatabase(dbName);
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      await insertPhase(client, 'ph-running', { phase_name: 'Running', started_on: fromToday(-30) });
      await run();
    } finally {
      await client.end();
    }
  }

  test('future start: the running phase stays current until the day before, the new one reads upcoming', async () => {
    await withRunningPhase('phases_future', async () => {
      await expect(start('Next', fromToday(10))).resolves.toMatchObject({ state: 'upcoming', ended_on: null });
      await expect(states()).resolves.toEqual([
        ['Running', 'current', fromToday(9)],
        ['Next', 'upcoming', null],
      ]);
    });
  });

  test('start tomorrow: the running phase has today as its last day and is still current', async () => {
    await withRunningPhase('phases_tomorrow', async () => {
      await start('Next', fromToday(1));
      await expect(states()).resolves.toEqual([['Running', 'current', today], ['Next', 'upcoming', null]]);
    });
  });

  test('start today: the new phase is current and the running one closed yesterday', async () => {
    await withRunningPhase('phases_today', async () => {
      await expect(start('Next', today)).resolves.toMatchObject({ state: 'current' });
      await expect(states()).resolves.toEqual([['Next', 'current', null], ['Running', 'closed', fromToday(-1)]]);
    });
  });

  test('past start: the new phase is current and the running one closed the day before it began', async () => {
    await withRunningPhase('phases_past', async () => {
      await expect(start('Next', fromToday(-5))).resolves.toMatchObject({ state: 'current' });
      await expect(states()).resolves.toEqual([['Next', 'current', null], ['Running', 'closed', fromToday(-6)]]);
    });
  });

  test('a second future phase must start after the upcoming one, and leaves the running phase alone', async () => {
    await withRunningPhase('phases_two_future', async () => {
      await start('Next', fromToday(10));
      await expect(start('Too soon', today)).resolves.toBeNull();
      await expect(start('Same day', fromToday(10))).resolves.toBeNull();
      await start('After', fromToday(20));
      await expect(states()).resolves.toEqual([
        ['Running', 'current', fromToday(9)],
        ['After', 'upcoming', null],
        ['Next', 'upcoming', fromToday(19)],
      ]);
    });
  });

  const record = async () => {};
  const cancel = (phaseId: string) => cancelPhase({ organizationId: ORG_ID, phaseId, record });
  // "End phase" as the route does it: the row, then the audit event Cancel reads back.
  const endByHand = async (phaseId: string, endedOn: string) => endPhase({
    organizationId: ORG_ID,
    phaseId,
    endedOn,
    // From a page that is up to date.
    wasEndedOn: (await getPhase(ORG_ID, phaseId))?.ended_on ?? null,
    record: async (client) => {
      await client.query(
        `insert into pilot.audit_events (event_type, organization_id, entity_type, entity_id, details)
         values ('update', $1, 'program_phase', $2, $3::jsonb)`,
        [ORG_ID, phaseId, JSON.stringify({ action: 'end_phase', ended_on: endedOn })],
      );
    },
  });

  test('an upcoming phase given an end date holds its place until it is cancelled', async () => {
    await withRunningPhase('phases_ended_upcoming', async () => {
      const next = await start('Next', fromToday(10));
      await endByHand(next!.phase_id, fromToday(12));
      await expect(start('Under it', today)).resolves.toBeNull();
      await cancel(next!.phase_id);
      await expect(states()).resolves.toEqual([['Running', 'current', null]]);
      await expect(start('Under it', today)).resolves.toMatchObject({ state: 'current' });
    });
  });

  test('a cancel before the start removes the queued row and reopens the running phase', async () => {
    await withRunningPhase('phases_cancel', async () => {
      const next = await start('Next', fromToday(1));
      await expect(cancel(next!.phase_id)).resolves.toMatchObject({
        cancelled: { phase_name: 'Next' }, reopenedPhaseId: 'ph-running',
      });
      await expect(states()).resolves.toEqual([['Running', 'current', null]]);
    });
  });

  test('a cancel on or after the start day is refused and changes nothing', async () => {
    await withRunningPhase('phases_cancel_late', async () => {
      const next = await start('Next', today);
      await expect(cancel(next!.phase_id)).rejects.toThrow(/has not started/);
      await expect(cancel('ph-running')).rejects.toThrow(/has not started/);
      await expect(states()).resolves.toEqual([['Next', 'current', null], ['Running', 'closed', fromToday(-1)]]);
    });
  });

  test('cancelling the first of two queued phases runs the current one up to the second', async () => {
    await withRunningPhase('phases_cancel_middle', async () => {
      const next = await start('Next', fromToday(10));
      await start('After', fromToday(20));
      await cancel(next!.phase_id);
      await expect(states()).resolves.toEqual([['Running', 'current', fromToday(19)], ['After', 'upcoming', null]]);
    });
  });

  test('cancelling the last of two queued phases reopens the first, not the running one', async () => {
    await withRunningPhase('phases_cancel_last', async () => {
      await start('Next', fromToday(10));
      const after = await start('After', fromToday(20));
      await cancel(after!.phase_id);
      await expect(states()).resolves.toEqual([['Running', 'current', fromToday(9)], ['Next', 'upcoming', null]]);
    });
  });

  test.each([
    ['today, the day before the queued start', 0, 1],
    ['a planned end the queue shortened', 30, 10],
    ['a planned end the queue never touched', 3, 10],
  ])('a cancel keeps the end date recorded by hand: %s', async (label, endsIn, queuedIn) => {
    await withRunningPhase(`phases_cancel_hand_${endsIn}`, async () => {
      await endByHand('ph-running', fromToday(endsIn));
      const next = await start('Next', fromToday(queuedIn));
      await cancel(next!.phase_id);
      await expect(states()).resolves.toEqual([['Running', 'current', fromToday(endsIn)]]);
    });
  });

  test('two cancels at once leave the running phase open', async () => {
    await withRunningPhase('phases_cancel_race', async () => {
      const next = await start('Next', fromToday(10));
      const after = await start('After', fromToday(20));
      const other = new Client({ connectionString: connectionStringFor('phases_cancel_race') });
      await other.connect();
      const main = activeClient!;
      const use = (client: Client) => (withTransaction as jest.Mock).mockImplementationOnce(async (fn) => {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      });
      use(main);
      use(other);
      // Each pauses before committing, so the two transactions overlap.
      const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 300));
      try {
        await Promise.all([next!, after!].map((p) => cancelPhase({ organizationId: ORG_ID, phaseId: p.phase_id, record: pause })));
        await expect(states()).resolves.toEqual([['Running', 'current', null]]);
      } finally {
        await other.end();
      }
    });
  });

  // A second connection, with each statement delayed, so two writers overlap.
  async function overlapping(dbName: string, run: () => Promise<void>) {
    const other = new Client({ connectionString: connectionStringFor(dbName) });
    await other.connect();
    for (const client of [activeClient!, other]) {
      (withTransaction as jest.Mock).mockImplementationOnce(async (fn) => {
        const slow = {
          query: async (text: string, params: unknown[]) => {
            const result = await client.query(text, params);
            await new Promise((resolve) => setTimeout(resolve, 150));
            return result;
          },
        };
        await client.query('BEGIN');
        try {
          const result = await fn(slow);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      });
    }
    try {
      await run();
    } finally {
      await other.end();
    }
  }

  test('two starts at once never leave overlapping phases', async () => {
    await withRunningPhase('phases_start_race', async () => {
      await overlapping('phases_start_race', async () => {
        await Promise.all([start('Ten', fromToday(10)), start('Twenty', fromToday(20))]);
      });
      // Whichever went first, each phase ends the day before the next begins.
      const rows = (await listPhases(ORG_ID)).sort((a, b) => a.started_on.localeCompare(b.started_on));
      rows.slice(0, -1).forEach((row, i) => {
        const nextStart = new Date(Date.parse(`${rows[i + 1].started_on}T00:00:00Z`) - 86_400_000);
        expect(row.ended_on).toBe(nextStart.toISOString().slice(0, 10));
      });
      expect(rows[rows.length - 1]).toMatchObject({ phase_name: 'Twenty', ended_on: null });
    });
  });

  test('a start whose insert fails leaves the running phase as it was', async () => {
    await withRunningPhase('phases_start_rollback', async () => {
      // The blank name breaks the table's own check, after the update has run.
      await expect(start('   ', fromToday(10))).rejects.toMatchObject({ code: '23514' });
      await expect(states()).resolves.toEqual([['Running', 'current', null]]);
    });
  });

  test('a last day that is ahead can be moved, until it has passed', async () => {
    await withRunningPhase('phases_move_end', async () => {
      await endByHand('ph-running', fromToday(30));
      await expect(states()).resolves.toEqual([['Running', 'current', fromToday(30)]]);
      await endByHand('ph-running', fromToday(80));
      await expect(states()).resolves.toEqual([['Running', 'current', fromToday(80)]]);
      await endByHand('ph-running', today);
      await expect(states()).resolves.toEqual([['Running', 'current', today]]);
      await activeClient!.query(`update pilot.program_phases set ended_on = $1::date where phase_id = 'ph-running'`, [fromToday(-1)]);
      await expect(endPhase({ organizationId: ORG_ID, phaseId: 'ph-running', endedOn: fromToday(5), wasEndedOn: fromToday(-1), record })).resolves.toBeNull();
      await expect(states()).resolves.toEqual([['Running', 'closed', fromToday(-1)]]);
    });
  });

  test('a day asked for from a page that is out of date writes and records nothing', async () => {
    await withRunningPhase('phases_stale_end', async () => {
      const record = jest.fn(async () => {});
      const ask = (endedOn: string, wasEndedOn: string | null) =>
        endPhase({ organizationId: ORG_ID, phaseId: 'ph-running', endedOn, wasEndedOn, record });
      await ask(fromToday(30), null);
      // A tab from before, which was shown no last day, and one that was shown another.
      for (const was of [null, fromToday(20)]) {
        await expect(ask(fromToday(-3), was)).rejects.toMatchObject({
          status: 409,
          message: `The last day of this phase was changed to ${formatCalendarDay(fromToday(30))} since this page was loaded. Look at it before you change it.`,
        });
      }
      // The same day again, as after a lost reply: answered, not written twice.
      await expect(ask(fromToday(30), null)).resolves.toMatchObject({ ended_on: fromToday(30) });
      expect(record).toHaveBeenCalledTimes(1);
      await expect(states()).resolves.toEqual([['Running', 'current', fromToday(30)]]);

      await ask(fromToday(40), fromToday(30));
      expect(record).toHaveBeenCalledTimes(2);
      await activeClient!.query(`update pilot.program_phases set ended_on = null where phase_id = 'ph-running'`);
      await expect(ask(fromToday(50), fromToday(40))).rejects.toThrow('The last day of this phase was taken away since this page was loaded.');
      await expect(states()).resolves.toEqual([['Running', 'current', null]]);
    });
  });

  test('but never into the phase that comes after it, and that one keeps its place', async () => {
    await withRunningPhase('phases_move_end_next', async () => {
      await start('Next', fromToday(10));
      await expect(endByHand('ph-running', fromToday(10))).rejects.toThrow(`The next phase of this program starts on ${formatCalendarDay(fromToday(10))}.`);
      await expect(states()).resolves.toEqual([['Running', 'current', fromToday(9)], ['Next', 'upcoming', null]]);
      await endByHand('ph-running', fromToday(7));
      await expect(states()).resolves.toEqual([['Running', 'current', fromToday(7)], ['Next', 'upcoming', null]]);
    });
  });

  test('an end whose audit write fails is not recorded either', async () => {
    await withRunningPhase('phases_end_rollback', async () => {
      await expect(endPhase({
        organizationId: ORG_ID, phaseId: 'ph-running', endedOn: today, wasEndedOn: null,
        record: async () => { throw new Error('audit down'); },
      })).rejects.toThrow('audit down');
      await expect(states()).resolves.toEqual([['Running', 'current', null]]);
    });
  });

  test('a failed audit write leaves the queued phase in place', async () => {
    await withRunningPhase('phases_cancel_rollback', async () => {
      const next = await start('Next', fromToday(10));
      await expect(cancelPhase({
        organizationId: ORG_ID, phaseId: next!.phase_id, record: async () => { throw new Error('audit down'); },
      })).rejects.toThrow('audit down');
      await expect(states()).resolves.toEqual([['Running', 'current', fromToday(9)], ['Next', 'upcoming', null]]);
    });
  });

  test('a cancel touches only its own organization, though another runs the same program on the same days', async () => {
    await withRunningPhase('phases_cancel_org', async () => {
      const next = await start('Next', fromToday(10));
      await activeClient!.query(
        `insert into pilot.program_phases
           (organization_id, phase_id, program_name, phase_name, started_on, ended_on, created_by_account_id)
         values ($1, 'ph-theirs', 'Youth Boxing', 'Theirs', $2::date, $3::date, $4)`,
        [OTHER_ORG_ID, fromToday(-20), fromToday(9), ADMIN_ID],
      );
      // Their own later phase must not give ours an end date.
      await activeClient!.query(
        `insert into pilot.program_phases
           (organization_id, phase_id, program_name, phase_name, started_on, created_by_account_id)
         values ($1, 'ph-theirs-next', 'Youth Boxing', 'Theirs next', $2::date, $3)`,
        [OTHER_ORG_ID, fromToday(15), ADMIN_ID],
      );
      await expect(cancelPhase({ organizationId: OTHER_ORG_ID, phaseId: next!.phase_id, record })).resolves.toBeNull();
      await cancel(next!.phase_id);
      await expect(states()).resolves.toEqual([['Running', 'current', null]]);
      await expect(getPhase(OTHER_ORG_ID, 'ph-theirs')).resolves.toMatchObject({ ended_on: fromToday(9) });
    });
  });

  test('a phase with an end date still ahead is cut short by the one that replaces it', async () => {
    await withRunningPhase('phases_end_ahead', async () => {
      await endByHand('ph-running', fromToday(30));
      await start('Next', today);
      await expect(states()).resolves.toEqual([['Next', 'current', null], ['Running', 'closed', fromToday(-1)]]);
    });
  });
});

// The runner's OWN readiness assertion, not just the SQL it applies.
//
// Every case above applies `migrationSql` with a plain `client.query`, which
// proves the schema and proves nothing about
// scripts/pilot-apply-program-phases-migration.mjs's READINESS_QUERY -- the
// assertion that gates the dispatch, and the code whose first real execution
// is against a live environment at the most expensive possible moment. #488
// is what that costs: an assertion that could not pass on ANY database,
// found only by a staging dispatch it then blocked.
//
// The query is never restated here. `applyMigrationTransaction` is imported
// out of the shipped runner and executes the shipped READINESS_QUERY, so
// this cannot stay green while the runner rots.
describe('program phases runner readiness assertion', () => {
  test('the real runner REFUSES a database where the migration never ran', async () => {
    const client = await freshDatabase('progph_rdy_no');
    try {
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        /PROGRAM_PHASES_NOT_READY/,
      );
    } finally {
      await client.end();
    }
  });

  test('the real runner ACCEPTS a correctly migrated database, and a re-apply stays a no-op', async () => {
    const client = await freshDatabase('progph_rdy_ok');
    try {
      await applyMigrationTransaction(client, migrationSql);
      // The `all` chain re-runs every migration on every dispatch (#489), so
      // the second pass has to survive its own first pass.
      await applyMigrationTransaction(client, migrationSql);
    } finally {
      await client.end();
    }
  });
});
