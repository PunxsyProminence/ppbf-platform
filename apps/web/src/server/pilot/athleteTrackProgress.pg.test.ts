// Real PostgreSQL-backed test for the coach's marks on a started class plan
// (lane W6-TRK, TRK-5): the real markTrackSession and unmarkTrackSession and the
// real access.ts executing their real SQL against a database built from the
// whole schema (scripts/lib/full-schema.mjs), with './db' routed into the
// embedded server.
//
// WHAT NEEDS REAL ROWS HERE.
//   * a mark is written, changed in place (one row per block and session) and
//     taken back, each with one audit row of field names only;
//   * the two things a foreign key cannot say: the session must be one of the
//     block's own plan block's sessions, and an issued workout named on a mark
//     must be this athlete's;
//   * a block it will not reach answers null, and who may write is the block
//     authors' list with an active membership;
//   * a block not started from a plan, and a cancelled block, are refused;
//   * a day that has not happened cannot be marked;
//   * two starts of the same plan for one athlete keep their own marks.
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

let activeClient: Client | null = null;
let activeDatabase = '';
let PG_PORT: number;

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
  // A real, separate connection per transaction.
  withTransaction: jest.fn(async (fn: (client: Client) => Promise<unknown>) => {
    const tx = new Client({
      connectionString: `postgres://postgres:postgres@localhost:${PG_PORT}/${activeDatabase}`,
    });
    await tx.connect();
    try {
      await tx.query('BEGIN');
      const value = await fn(tx);
      await tx.query('COMMIT');
      return value;
    } catch (error) {
      await tx.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await tx.end();
    }
  }),
}));

import type { ActorIdentity } from './access';
import { markTrackSession, unmarkTrackSession } from './athleteTrackProgress';
import type { PilotRole } from './contracts';
import { ForbiddenError } from './errors';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-track-progress-write-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-marks';
const OTHER_ORG_ID = 'org-marks-elsewhere';
const ADMIN_ID = 'acct-mk-admin';
const COACH_ID = 'acct-mk-coach';
const LAPSED_COACH_ID = 'acct-mk-lapsed';
const OTHER_COACH_ID = 'acct-mk-other-coach';
const ATHLETE_ACCOUNT_ID = 'acct-mk-athlete';
const ATHLETE_ID = 'ath-mk-1';
const ATHLETE_2_ID = 'ath-mk-2';
const OTHER_ORG_ATHLETE_ID = 'ath-mk-other';

const PLAN_A = 'trk_00000000000001';
const PLAN_A_BLOCK_1 = 'trb_00000000000001';
const PLAN_A_BLOCK_2 = 'trb_00000000000002';
const PLAN_B = 'trk_00000000000002';
const PLAN_B_BLOCK_1 = 'trb_00000000000003';
const S_1A = 'tbs_00000000000001';
const S_1B = 'tbs_00000000000002';
const S_2A = 'tbs_00000000000003';
const S_PLAN_B = 'tbs_00000000000004';
const BLOCK_1 = 'blk-mk-1';
const BLOCK_1_SECOND_START = 'blk-mk-1b';
const BLOCK_2 = 'blk-mk-2';
const BLOCK_CANCELLED = 'blk-mk-cancelled';
const BLOCK_MANUAL = 'blk-mk-manual';
const OTHER_ORG_BLOCK = 'blk-mk-other';
const OTHER_ORG_PLAN = 'trk_00000000000009';
const OTHER_ORG_PLAN_BLOCK = 'trb_00000000000009';
const OTHER_ORG_SESSION = 'tbs_00000000000009';
const ISSUE_OF_ATHLETE_1 = '00000000-0000-4000-8000-000000000001';
const ISSUE_OF_ATHLETE_2 = '00000000-0000-4000-8000-000000000002';
const A_PAST_DAY = '2026-01-15';
const EMPHASIS = 'Foundation build, stance and balance.';

function actorFor(accountId: string, role: PilotRole, organizationId = ORG_ID, athleteId: string | null = null): ActorIdentity {
  return { accountId, role, organizationId, athleteId };
}

const ADMIN = actorFor(ADMIN_ID, 'organization_admin');
const COACH = actorFor(COACH_ID, 'coach');
const LAPSED_COACH = actorFor(LAPSED_COACH_ID, 'coach');
const ATHLETE = actorFor(ATHLETE_ACCOUNT_ID, 'athlete', ORG_ID, ATHLETE_ID);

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

async function insertPlan(
  client: Client,
  organizationId: string,
  trackId: string,
  blocks: Array<{ trackBlockId: string; order: number; sessions: string[] }>,
) {
  await client.query(
    `insert into pilot.training_tracks (organization_id, track_id, lineage_id, name, lane, status)
     values ($1, $2, $2, 'Test plan', 'standard', 'OBSERVED')`,
    [organizationId, trackId],
  );
  for (const block of blocks) {
    await client.query(
      `insert into pilot.track_blocks
         (organization_id, track_block_id, block_lineage_id, track_id, block_order, title, weeks, status)
       values ($1, $2, $2, $3, $4, $5, 1, 'OBSERVED')`,
      [organizationId, block.trackBlockId, trackId, block.order, `Week ${block.order}`],
    );
    for (const [index, sessionId] of block.sessions.entries()) {
      await client.query(
        `insert into pilot.track_block_sessions
           (organization_id, block_session_id, track_id, block_order, ordinal, week, day, template_lineage_id)
         values ($1, $2, $3, $4, $5, $4, 'Monday', 'wtp_00000000000001')`,
        [organizationId, sessionId, trackId, block.order, index + 1],
      );
    }
  }
}

async function insertBlock(
  client: Client,
  blockId: string,
  options: { organizationId?: string; athleteId?: string; source?: string | null; status?: string } = {},
) {
  const organizationId = options.organizationId ?? ORG_ID;
  await client.query(
    `insert into pilot.athlete_development_blocks
       (organization_id, block_id, athlete_id, title, training_emphasis, starts_on, ends_on, status,
        created_by_account_id, source_track_block_id)
     values ($1, $2, $3, 'Week', $4, '2026-01-12'::date, '2026-01-18'::date, $5, $6, $7)`,
    [
      organizationId,
      blockId,
      options.athleteId ?? ATHLETE_ID,
      EMPHASIS,
      options.status ?? 'active',
      organizationId === ORG_ID ? COACH_ID : OTHER_COACH_ID,
      options.source === undefined ? PLAN_A_BLOCK_1 : options.source,
    ],
  );
}

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id)
     values ($1, 'organization_admin', $6, 'microsoft', null),
            ($2, 'coach',              $6, 'microsoft', null),
            ($3, 'coach',              $6, 'microsoft', null),
            ($4, 'coach',              $7, 'microsoft', null),
            ($5, 'athlete',            $6, 'microsoft', $8)
     on conflict do nothing`,
    [ADMIN_ID, COACH_ID, LAPSED_COACH_ID, OTHER_COACH_ID, ATHLETE_ACCOUNT_ID, ORG_ID, OTHER_ORG_ID, ATHLETE_ID],
  );
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     values ($1, $6, 'organization_admin', true),
            ($2, $6, 'coach', true),
            ($3, $6, 'coach', false),
            ($4, $7, 'coach', true),
            ($5, $6, 'athlete', true)
     on conflict do nothing`,
    [ADMIN_ID, COACH_ID, LAPSED_COACH_ID, OTHER_COACH_ID, ATHLETE_ACCOUNT_ID, ORG_ID, OTHER_ORG_ID],
  );
  for (const [org, athleteId, coachId] of [
    [ORG_ID, ATHLETE_ID, COACH_ID],
    [ORG_ID, ATHLETE_2_ID, COACH_ID],
    [OTHER_ORG_ID, OTHER_ORG_ATHLETE_ID, OTHER_COACH_ID],
  ] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Marks Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
       on conflict do nothing`,
      [org, athleteId, coachId],
    );
  }

  await insertPlan(client, ORG_ID, PLAN_A, [
    { trackBlockId: PLAN_A_BLOCK_1, order: 1, sessions: [S_1A, S_1B] },
    { trackBlockId: PLAN_A_BLOCK_2, order: 2, sessions: [S_2A] },
  ]);
  await insertPlan(client, ORG_ID, PLAN_B, [{ trackBlockId: PLAN_B_BLOCK_1, order: 1, sessions: [S_PLAN_B] }]);
  await insertPlan(client, OTHER_ORG_ID, OTHER_ORG_PLAN, [{ trackBlockId: OTHER_ORG_PLAN_BLOCK, order: 1, sessions: [OTHER_ORG_SESSION] }]);

  await insertBlock(client, BLOCK_1);
  await insertBlock(client, BLOCK_1_SECOND_START);
  await insertBlock(client, BLOCK_2, { source: PLAN_A_BLOCK_2 });
  await insertBlock(client, BLOCK_CANCELLED, { status: 'cancelled' });
  await insertBlock(client, BLOCK_MANUAL, { source: null });
  await insertBlock(client, OTHER_ORG_BLOCK, { organizationId: OTHER_ORG_ID, athleteId: OTHER_ORG_ATHLETE_ID, source: OTHER_ORG_PLAN_BLOCK });

  // One issued workout for each of two athletes, to prove the reference must be this athlete's.
  await client.query(
    `insert into pilot.workout_templates
       (organization_id, template_id, lineage_id, version, name, session_type, difficulty, age_band, active,
        duration_minutes, intent)
     values ($1, 'wtp_marks', 'wtp_marks', 1, 'Marks Fixture', 'technical', 'intermediate', 'any', true, 30, 'Test intent')`,
    [ORG_ID],
  );
  for (const [issueId, athleteId] of [
    [ISSUE_OF_ATHLETE_1, ATHLETE_ID],
    [ISSUE_OF_ATHLETE_2, ATHLETE_2_ID],
  ] as const) {
    await client.query(
      `insert into pilot.workout_issues
         (organization_id, issue_id, athlete_id, template_id, template_name, template_version, issued_by_account_id)
       values ($1, $2, $3, 'wtp_marks', 'Marks Fixture', 1, $4)`,
      [ORG_ID, issueId, athleteId, COACH_ID],
    );
  }
  return client;
}

async function database(name: string): Promise<Client> {
  const client = await freshDatabase(name);
  activeClient = client;
  activeDatabase = name;
  return client;
}

async function marks(client: Client) {
  const result = await client.query(
    `select block_id, block_session_id, state, marked_on::text as marked_on, marked_by_account_id, issue_id
       from pilot.athlete_track_session_progress order by block_id, block_session_id`,
  );
  return result.rows;
}

async function auditRows(client: Client) {
  const result = await client.query(
    `select event_type, entity_id, actor_account_id, details::text as details
       from pilot.audit_events where entity_type = 'athlete_track_session_progress' order by audit_id`,
  );
  return result.rows;
}

const base = { actor: COACH, blockId: BLOCK_1, blockSessionId: S_1A, state: 'done', markedOn: A_PAST_DAY };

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
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
});

afterEach(() => {
  activeClient = null;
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

describe('marking a session', () => {
  test('writes one mark, changes it in place, and keeps one row per block and session', async () => {
    const client = await database('mk_basic');
    try {
      const first = await markTrackSession(base);
      expect(first).toMatchObject({ block_id: BLOCK_1, block_session_id: S_1A, state: 'done', marked_on: A_PAST_DAY, issue_id: null });

      const changed = await markTrackSession({ ...base, actor: ADMIN, state: 'skipped', markedOn: '2026-01-16' });
      expect(changed).toMatchObject({ state: 'skipped', marked_on: '2026-01-16' });

      expect(await marks(client)).toEqual([
        { block_id: BLOCK_1, block_session_id: S_1A, state: 'skipped', marked_on: '2026-01-16', marked_by_account_id: ADMIN_ID, issue_id: null },
      ]);
    } finally {
      await client.end();
    }
  });

  test('two starts of the same plan for one athlete keep their own marks', async () => {
    const client = await database('mk_two_starts');
    try {
      await markTrackSession({ ...base, blockId: BLOCK_1, state: 'done' });
      await markTrackSession({ ...base, blockId: BLOCK_1_SECOND_START, state: 'skipped' });
      const rows = await marks(client);
      expect(rows.map((r) => [r.block_id, r.state])).toEqual([
        [BLOCK_1, 'done'],
        [BLOCK_1_SECOND_START, 'skipped'],
      ]);
    } finally {
      await client.end();
    }
  });

  test('a session of the block\'s own plan block is markable; another block\'s, another plan\'s and an unknown one are not', async () => {
    const client = await database('mk_session_rule');
    try {
      await markTrackSession({ ...base, blockId: BLOCK_2, blockSessionId: S_2A });
      for (const session of [S_2A, S_PLAN_B, OTHER_ORG_SESSION, 'tbs_ffffffffffffff']) {
        await expect(markTrackSession({ ...base, blockId: BLOCK_1, blockSessionId: session })).rejects.toMatchObject({
          code: 'SESSION_NOT_IN_BLOCK',
        });
      }
      expect((await marks(client)).map((r) => r.block_id)).toEqual([BLOCK_2]);
    } finally {
      await client.end();
    }
  });

  test('a re-mark keeps the saved workout link unless the coach names another (26D-F5)', async () => {
    const client = await database('mk_keep_link');
    try {
      await markTrackSession({ ...base, issueId: ISSUE_OF_ATHLETE_1 });
      const again = await markTrackSession({ ...base, state: 'skipped', issueId: null });
      expect(again?.issue_id).toBe(ISSUE_OF_ATHLETE_1);
      const rows = await marks(client);
      expect(rows[0].issue_id).toBe(ISSUE_OF_ATHLETE_1);
    } finally {
      await client.end();
    }
  });

  test('an issued workout can be named only if it is this athlete\'s', async () => {
    const client = await database('mk_issue_rule');
    try {
      const withIssue = await markTrackSession({ ...base, issueId: ISSUE_OF_ATHLETE_1 });
      expect(withIssue?.issue_id).toBe(ISSUE_OF_ATHLETE_1);
      await expect(markTrackSession({ ...base, blockSessionId: S_1B, issueId: ISSUE_OF_ATHLETE_2 })).rejects.toMatchObject({
        code: 'ISSUE_NOT_FOR_ATHLETE',
      });
      await expect(
        markTrackSession({ ...base, blockSessionId: S_1B, issueId: '00000000-0000-4000-8000-0000000000ff' }),
      ).rejects.toMatchObject({ code: 'ISSUE_NOT_FOR_ATHLETE' });
      expect((await marks(client)).map((r) => r.block_session_id)).toEqual([S_1A]);
    } finally {
      await client.end();
    }
  });

  test('refuses a bad state, a bad or future day, a bad issue reference and a blank block, writing nothing', async () => {
    const client = await database('mk_invalid');
    try {
      for (const bad of [
        { state: 'late' },
        { state: 'DONE' },
        { markedOn: '2026-02-30' },
        { markedOn: '15/01/2026' },
        { markedOn: '2999-01-01' },
        { issueId: 'not-a-uuid' },
        { blockId: ' ' },
        { blockSessionId: '' },
      ]) {
        await expect(markTrackSession({ ...base, ...bad })).rejects.toMatchObject({ code: 'TRACK_MARK_INVALID' });
      }
      expect(await marks(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('refuses a block not started from a plan and a cancelled block', async () => {
    const client = await database('mk_block_rule');
    try {
      await expect(markTrackSession({ ...base, blockId: BLOCK_MANUAL })).rejects.toMatchObject({ code: 'BLOCK_NOT_FROM_PLAN' });
      await expect(markTrackSession({ ...base, blockId: BLOCK_CANCELLED })).rejects.toMatchObject({ code: 'BLOCK_CANCELLED' });
      expect(await marks(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });
});

describe('who may mark', () => {
  test('a lapsed coach and an athlete are refused; an unknown block and another gym\'s block answer null', async () => {
    const client = await database('mk_who');
    try {
      await expect(markTrackSession({ ...base, actor: LAPSED_COACH })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(markTrackSession({ ...base, actor: ATHLETE })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(unmarkTrackSession({ actor: ATHLETE, blockId: BLOCK_1, blockSessionId: S_1A })).rejects.toBeInstanceOf(ForbiddenError);
      expect(await markTrackSession({ ...base, blockId: 'blk-mk-missing' })).toBeNull();
      expect(await markTrackSession({ ...base, blockId: OTHER_ORG_BLOCK, blockSessionId: OTHER_ORG_SESSION })).toBeNull();
      expect(await unmarkTrackSession({ actor: COACH, blockId: OTHER_ORG_BLOCK, blockSessionId: OTHER_ORG_SESSION })).toBeNull();
      expect(await marks(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });
});

describe('taking a mark back', () => {
  test('removes it, says so when there was none, and leaves other marks alone', async () => {
    const client = await database('mk_unmark');
    try {
      await markTrackSession(base);
      await markTrackSession({ ...base, blockSessionId: S_1B });
      expect(await unmarkTrackSession({ actor: COACH, blockId: BLOCK_1, blockSessionId: S_1A })).toEqual({ removed: true });
      expect(await unmarkTrackSession({ actor: COACH, blockId: BLOCK_1, blockSessionId: S_1A })).toEqual({ removed: false });
      expect((await marks(client)).map((r) => r.block_session_id)).toEqual([S_1B]);
    } finally {
      await client.end();
    }
  });
});

describe('the audit trail', () => {
  test('one row per effective write, field names only, never the state, the day or the issue', async () => {
    const client = await database('mk_audit');
    try {
      await markTrackSession({ ...base, issueId: ISSUE_OF_ATHLETE_1 });
      await markTrackSession({ ...base, state: 'skipped' });
      await unmarkTrackSession({ actor: COACH, blockId: BLOCK_1, blockSessionId: S_1A });
      await unmarkTrackSession({ actor: COACH, blockId: BLOCK_1, blockSessionId: S_1A });
      await expect(markTrackSession({ ...base, blockSessionId: S_PLAN_B })).rejects.toBeDefined();

      const rows = await auditRows(client);
      expect(rows.map((r) => r.event_type)).toEqual(['create', 'update', 'update']);
      expect(rows.every((r) => r.actor_account_id === COACH_ID && r.entity_id === BLOCK_1)).toBe(true);
      expect(rows.map((r) => JSON.parse(r.details).action)).toEqual(['mark_track_session', 'mark_track_session', 'unmark_track_session']);
      for (const row of rows) {
        expect(row.details).not.toMatch(/skipped|done|2026-01-15|00000000-0000-4000/);
        expect(JSON.parse(row.details).fields).toEqual(['state', 'marked_on', 'issue_id']);
      }
    } finally {
      await client.end();
    }
  });
});
