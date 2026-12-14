// Real PostgreSQL-backed contract test for the athlete track session progress
// migration (lane W6-TRK, TRK-4): the coach's done or skipped mark on one
// session of a started training plan.
//
// WHAT NEEDS REAL ROWS HERE. Everything this migration adds is a database rule,
// invisible to a unit test:
//
//   * the table is created from nothing and a second pass is a no-op;
//   * only 'done' and 'skipped' are states, and one (block, session) pair holds
//     one mark;
//   * the composite keys: a mark cannot name another gym's block or session, an
//     unknown one, or an unknown issued workout, and null issue is the ordinary case;
//   * a session a mark points at cannot be deleted, while deleting the
//     development block (the athlete's side) takes its marks with it;
//   * two blocks of the same athlete on the same plan hold their own marks for
//     the same session;
//   * the table has no free-text column at all, so no reason can be stored;
//   * the runner's readiness gate fails on a database this migration never
//     reached, and the migration refuses by name when a table it points at is
//     absent.
//
// The pre-state is the whole schema (scripts/lib/full-schema.mjs) with this one
// table dropped back off, so the migration really creates it from nothing.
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

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-track-progress-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_track_session_progress_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-athlete-track-session-progress-migration.mjs',
);
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs file; same pattern as the other pg suites.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-progress';
const OTHER_ORG_ID = 'org-progress-elsewhere';
const COACH_ID = 'acct-progress-coach';
const OTHER_COACH_ID = 'acct-progress-other-coach';
const ATHLETE_ID = 'ath-progress-1';
const OTHER_ATHLETE_ID = 'ath-progress-other';

const TRACK_ID = 'trk_00000000000001';
const TRACK_BLOCK_ID = 'trb_00000000000001';
const SESSION_1 = 'tbs_00000000000001';
const SESSION_2 = 'tbs_00000000000002';
const OTHER_ORG_TRACK_ID = 'trk_00000000000002';
const OTHER_ORG_TRACK_BLOCK_ID = 'trb_00000000000002';
const OTHER_ORG_SESSION = 'tbs_00000000000009';
const BLOCK_A = 'blk-progress-a';
const BLOCK_B = 'blk-progress-b';
const OTHER_ORG_BLOCK = 'blk-progress-other';
const EMPHASIS = 'Foundation build, stance and balance.';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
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

async function insertTrackWithSessions(
  client: Client,
  organizationId: string,
  trackId: string,
  trackBlockId: string,
  sessionIds: string[],
) {
  await client.query(
    `insert into pilot.training_tracks (organization_id, track_id, lineage_id, name, lane, status)
     values ($1, $2, $2, 'Test plan', 'standard', 'OBSERVED')`,
    [organizationId, trackId],
  );
  await client.query(
    `insert into pilot.track_blocks
       (organization_id, track_block_id, block_lineage_id, track_id, block_order, title, weeks, status)
     values ($1, $2, $2, $3, 1, 'Week 1', 1, 'OBSERVED')`,
    [organizationId, trackBlockId, trackId],
  );
  for (const [index, sessionId] of sessionIds.entries()) {
    await client.query(
      `insert into pilot.track_block_sessions
         (organization_id, block_session_id, track_id, block_order, ordinal, week, day, template_lineage_id)
       values ($1, $2, $3, 1, $4, 1, 'Monday', 'wtp_00000000000001')`,
      [organizationId, sessionId, trackId, index + 1],
    );
  }
}

async function insertBlock(client: Client, blockId: string, organizationId = ORG_ID, athleteId = ATHLETE_ID) {
  await client.query(
    `insert into pilot.athlete_development_blocks
       (organization_id, block_id, athlete_id, title, training_emphasis, starts_on, ends_on, status,
        created_by_account_id, source_track_block_id)
     values ($1, $2, $3, 'Week 1', $4, '2026-12-01'::date, '2026-12-07'::date, 'draft', $5, $6)`,
    [
      organizationId,
      blockId,
      athleteId,
      EMPHASIS,
      organizationId === ORG_ID ? COACH_ID : OTHER_COACH_ID,
      organizationId === ORG_ID ? TRACK_BLOCK_ID : OTHER_ORG_TRACK_BLOCK_ID,
    ],
  );
}

function insertMark(
  client: Client,
  overrides: { organization?: string; block?: string; session?: string; state?: string; issue?: string | null } = {},
) {
  return client.query(
    `insert into pilot.athlete_track_session_progress
       (organization_id, block_id, block_session_id, state, marked_on, marked_by_account_id, issue_id)
     values ($1, $2, $3, $4, '2026-12-02'::date, $5, $6)`,
    [
      overrides.organization ?? ORG_ID,
      overrides.block ?? BLOCK_A,
      overrides.session ?? SESSION_1,
      overrides.state ?? 'done',
      (overrides.organization ?? ORG_ID) === ORG_ID ? COACH_ID : OTHER_COACH_ID,
      overrides.issue ?? null,
    ],
  );
}

/** The whole schema with this slice's table dropped back off, and the fixtures a mark points at. */
async function freshDatabase(name: string, { preMigration = true }: { preMigration?: boolean } = {}): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  if (preMigration) {
    await client.query('drop table if exists pilot.athlete_track_session_progress');
  }

  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $3, 'microsoft'), ($2, 'coach', $4, 'microsoft') on conflict do nothing`,
    [COACH_ID, OTHER_COACH_ID, ORG_ID, OTHER_ORG_ID],
  );
  for (const [org, athleteId, coachId] of [
    [ORG_ID, ATHLETE_ID, COACH_ID],
    [OTHER_ORG_ID, OTHER_ATHLETE_ID, OTHER_COACH_ID],
  ] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Progress Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
       on conflict do nothing`,
      [org, athleteId, coachId],
    );
  }
  await insertTrackWithSessions(client, ORG_ID, TRACK_ID, TRACK_BLOCK_ID, [SESSION_1, SESSION_2]);
  await insertTrackWithSessions(client, OTHER_ORG_ID, OTHER_ORG_TRACK_ID, OTHER_ORG_TRACK_BLOCK_ID, [OTHER_ORG_SESSION]);
  await insertBlock(client, BLOCK_A);
  await insertBlock(client, BLOCK_B);
  await insertBlock(client, OTHER_ORG_BLOCK, OTHER_ORG_ID, OTHER_ATHLETE_ID);
  return client;
}

async function tableExists(client: Client): Promise<boolean> {
  const result = await client.query(`select to_regclass('pilot.athlete_track_session_progress') as t`);
  return result.rows[0].t !== null;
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
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
  const runnerModule = await nativeDynamicImport(pathToFileURL(MIGRATION_RUNNER_PATH).href);
  applyMigrationTransaction = runnerModule.applyMigrationTransaction as (client: Client, sql: string) => Promise<void>;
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

describe('the progress migration itself', () => {
  test('creates the table from nothing, with no free-text column, and survives its own second pass', async () => {
    const client = await freshDatabase('atp_fresh');
    try {
      expect(await tableExists(client)).toBe(false);
      await client.query(migrationSql);
      expect(await tableExists(client)).toBe(true);
      await client.query(migrationSql);

      const columns = await client.query(
        `select column_name, data_type from information_schema.columns
          where table_schema = 'pilot' and table_name = 'athlete_track_session_progress'
          order by column_name`,
      );
      expect(columns.rows.map((c) => c.column_name)).toEqual([
        'block_id', 'block_session_id', 'created_at', 'issue_id', 'marked_by_account_id',
        'marked_on', 'organization_id', 'state', 'updated_at',
      ]);
      // The only text columns are identifiers and the two-valued state: nothing a person types.
      const typed = columns.rows.filter((c) => c.data_type === 'text').map((c) => c.column_name);
      expect(typed.sort()).toEqual(['block_id', 'block_session_id', 'marked_by_account_id', 'organization_id', 'state']);

      const constraints = await client.query(
        `select conname from pg_constraint where conrelid = 'pilot.athlete_track_session_progress'::regclass
          and conname like 'pilot_athlete_track_session_progress_%' order by conname`,
      );
      expect(constraints.rows.map((c) => c.conname)).toEqual([
        'pilot_athlete_track_session_progress_block_fk',
        'pilot_athlete_track_session_progress_issue_fk',
        'pilot_athlete_track_session_progress_pkey',
        'pilot_athlete_track_session_progress_session_fk',
        'pilot_athlete_track_session_progress_state_check',
      ]);
    } finally {
      await client.end();
    }
  });

  test('refuses by name when a table it points at is absent', async () => {
    const client = await freshDatabase('atp_noissues');
    try {
      await client.query('drop table pilot.workout_issues cascade');
      await expect(client.query(migrationSql)).rejects.toThrow(/ATHLETE_TRACK_PROGRESS_NOT_READY/);
      expect(await tableExists(client)).toBe(false);
    } finally {
      await client.end();
    }
  });
});

describe('what the table holds', () => {
  test('one mark per block and session, done or skipped, and a change is an update', async () => {
    const client = await freshDatabase('atp_marks');
    try {
      await client.query(migrationSql);
      await insertMark(client, { state: 'done' });
      await insertMark(client, { session: SESSION_2, state: 'skipped' });
      await expect(insertMark(client, { state: 'skipped' })).rejects.toThrow(/pilot_athlete_track_session_progress_pkey/);
      await expect(insertMark(client, { session: SESSION_2, state: 'late' })).rejects.toThrow(
        /pilot_athlete_track_session_progress_(state_check|pkey)/,
      );
      await client.query(
        `update pilot.athlete_track_session_progress set state = 'done', updated_at = now()
          where organization_id = $1 and block_id = $2 and block_session_id = $3`,
        [ORG_ID, BLOCK_A, SESSION_2],
      );
      const rows = await client.query(
        `select block_session_id, state from pilot.athlete_track_session_progress order by block_session_id`,
      );
      expect(rows.rows).toEqual([
        { block_session_id: SESSION_1, state: 'done' },
        { block_session_id: SESSION_2, state: 'done' },
      ]);
    } finally {
      await client.end();
    }
  });

  test('a state other than done or skipped is refused by the check', async () => {
    const client = await freshDatabase('atp_state');
    try {
      await client.query(migrationSql);
      await expect(insertMark(client, { state: 'late' })).rejects.toThrow(/pilot_athlete_track_session_progress_state_check/);
      await expect(insertMark(client, { state: 'DONE' })).rejects.toThrow(/pilot_athlete_track_session_progress_state_check/);
    } finally {
      await client.end();
    }
  });

  test('two blocks of the same athlete on the same plan hold their own marks for the same session', async () => {
    const client = await freshDatabase('atp_two');
    try {
      await client.query(migrationSql);
      await insertMark(client, { block: BLOCK_A, state: 'done' });
      await insertMark(client, { block: BLOCK_B, state: 'skipped' });
      const rows = await client.query(
        `select block_id, state from pilot.athlete_track_session_progress order by block_id`,
      );
      expect(rows.rows).toEqual([
        { block_id: BLOCK_A, state: 'done' },
        { block_id: BLOCK_B, state: 'skipped' },
      ]);
    } finally {
      await client.end();
    }
  });
});

describe('what the keys hold', () => {
  test('another gym\'s block, another gym\'s session and unknown ids are refused', async () => {
    const client = await freshDatabase('atp_keys');
    try {
      await client.query(migrationSql);
      await expect(insertMark(client, { block: OTHER_ORG_BLOCK })).rejects.toThrow(/pilot_athlete_track_session_progress_block_fk/);
      await expect(insertMark(client, { block: 'blk-progress-missing' })).rejects.toThrow(/pilot_athlete_track_session_progress_block_fk/);
      await expect(insertMark(client, { session: OTHER_ORG_SESSION })).rejects.toThrow(/pilot_athlete_track_session_progress_session_fk/);
      await expect(insertMark(client, { session: 'tbs_ffffffffffffff' })).rejects.toThrow(/pilot_athlete_track_session_progress_session_fk/);
      // Each side is fine in its own gym.
      await insertMark(client, { organization: OTHER_ORG_ID, block: OTHER_ORG_BLOCK, session: OTHER_ORG_SESSION });
      const count = await client.query('select count(*)::int as n from pilot.athlete_track_session_progress');
      expect(count.rows[0].n).toBe(1);
    } finally {
      await client.end();
    }
  });

  test('an issued workout that does not exist is refused, and no issued workout is the ordinary case', async () => {
    const client = await freshDatabase('atp_issue');
    try {
      await client.query(migrationSql);
      await insertMark(client, { issue: null });
      await expect(
        insertMark(client, { session: SESSION_2, issue: '00000000-0000-4000-8000-000000000001' }),
      ).rejects.toThrow(/pilot_athlete_track_session_progress_issue_fk/);
    } finally {
      await client.end();
    }
  });

  test('a session a mark points at cannot be deleted; deleting the block takes its marks with it', async () => {
    const client = await freshDatabase('atp_delete');
    try {
      await client.query(migrationSql);
      await insertMark(client, { block: BLOCK_A });
      await insertMark(client, { block: BLOCK_B });
      await expect(
        client.query('delete from pilot.track_block_sessions where organization_id = $1 and block_session_id = $2', [ORG_ID, SESSION_1]),
      ).rejects.toThrow(/violates foreign key constraint/);

      await client.query('delete from pilot.athlete_development_blocks where organization_id = $1 and block_id = $2', [ORG_ID, BLOCK_A]);
      const left = await client.query('select block_id from pilot.athlete_track_session_progress');
      expect(left.rows).toEqual([{ block_id: BLOCK_B }]);
    } finally {
      await client.end();
    }
  });

  test('deleting an athlete takes the athlete\'s blocks and their marks with it', async () => {
    const client = await freshDatabase('atp_athlete');
    try {
      await client.query(migrationSql);
      await insertMark(client, { block: BLOCK_A });
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG_ID, ATHLETE_ID]);
      const left = await client.query('select count(*)::int as n from pilot.athlete_track_session_progress');
      expect(left.rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });

  test('deleting an athlete whose mark names a real issued workout succeeds: both cascades remove the issue and the mark', async () => {
    // The issue foreign key stays NO ACTION on purpose (OVERWATCH review of the
    // two migrations, 2026-11-29): making it RESTRICT would stop the retention
    // purge. The athlete's delete reaches the issue (workout_issues cascades from
    // the athlete) and the mark (through the block) in one statement, and the
    // no-action check runs after both are gone.
    const client = await freshDatabase('atp_athlete_issue');
    try {
      await client.query(migrationSql);
      await client.query(
        `insert into pilot.workout_templates
           (organization_id, template_id, lineage_id, version, name, session_type, difficulty, age_band, active,
            duration_minutes, intent)
         values ($1, 'wtp_progress', 'wtp_progress', 1, 'Progress Fixture', 'technical', 'intermediate', 'any', true, 30, 'Test intent')`,
        [ORG_ID],
      );
      const issueId = '00000000-0000-4000-8000-0000000000aa';
      await client.query(
        `insert into pilot.workout_issues
           (organization_id, issue_id, athlete_id, template_id, template_name, template_version, issued_by_account_id)
         values ($1, $2, $3, 'wtp_progress', 'Progress Fixture', 1, $4)`,
        [ORG_ID, issueId, ATHLETE_ID, COACH_ID],
      );
      await insertMark(client, { block: BLOCK_A, issue: issueId });
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG_ID, ATHLETE_ID]);
      const left = await client.query(
        `select (select count(*)::int from pilot.athlete_track_session_progress) as marks,
                (select count(*)::int from pilot.workout_issues where athlete_id = $1) as issues,
                (select count(*)::int from pilot.athlete_development_blocks where athlete_id = $1) as blocks`,
        [ATHLETE_ID],
      );
      expect(left.rows[0]).toEqual({ marks: 0, issues: 0, blocks: 0 });
    } finally {
      await client.end();
    }
  });
});

describe('the runner readiness gate', () => {
  test('refuses a database this migration never reached, and passes one it did', async () => {
    const client = await freshDatabase('atp_gate');
    try {
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/ATHLETE_TRACK_PROGRESS_NOT_READY/);
      expect(await tableExists(client)).toBe(false);
      await applyMigrationTransaction(client, migrationSql);
      expect(await tableExists(client)).toBe(true);
    } finally {
      await client.end();
    }
  });

  test('W6-FIX #2273: refuses a table that has drifted: a column gone, or a required column made optional', async () => {
    const client = await freshDatabase('atp_gate_drift');
    try {
      await applyMigrationTransaction(client, migrationSql);
      // Each drift on its own; 'select 1' stands for a re-run that repairs nothing.
      for (const drift of [
        'alter table pilot.athlete_track_session_progress drop column created_at',
        'alter table pilot.athlete_track_session_progress alter column marked_on drop not null',
        'alter table pilot.athlete_track_session_progress alter column marked_by_account_id drop not null',
        'alter table pilot.athlete_track_session_progress alter column updated_at drop not null',
      ]) {
        await client.query('begin');
        await client.query(drift);
        await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/ATHLETE_TRACK_PROGRESS_NOT_READY/);
        await client.query('rollback').catch(() => {});
      }
      // Undrifted, it still passes; issue_id is optional by design.
      await applyMigrationTransaction(client, 'select 1');
    } finally {
      await client.end();
    }
  });
});
