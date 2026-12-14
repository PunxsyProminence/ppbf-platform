// Real PostgreSQL-backed test for starting an athlete on a training track
// (lane W6-TRK, TRK-2): the real startAthleteOnTrack and the real access.ts
// executing their real SQL against a database built from the whole schema
// (scripts/lib/full-schema.mjs), with './db' routed into the embedded server.
//
// WHAT NEEDS REAL ROWS HERE.
//   * one DRAFT development block per plan block, each carrying the plan block
//     it came from, dated back to back from the coach's start day;
//   * all-or-nothing: a plan with a block that has no week count writes nothing;
//   * the same start twice, and two at once, write once;
//   * who may start: an active membership in a block-writing role AND an athlete
//     the actor can reach; everyone else gets a hidden not-found or a refusal;
//   * the load or taper tick for an athlete under 18 or with no date of birth;
//   * only the current version of a listed plan, and nothing for an unlisted one;
//   * one audit row, field names only.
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
  // A real, separate connection per transaction, so two starts at once really
  // are two transactions.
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
import { redateRestFromToday } from './athletePlanAdvance';
import { planBlockDates, startAthleteOnTrack } from './athleteTrackStart';
import type { PilotRole } from './contracts';
import { ForbiddenError, ValidationError } from './errors';
import { STARTABLE_TRACKS } from './startableTracks';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-track-start-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs helper; same pattern as the other pg suites.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-track-start';
const OTHER_ORG_ID = 'org-track-elsewhere';
const ADMIN_ID = 'acct-ts-admin';
const COACH_ID = 'acct-ts-coach';
const LAPSED_COACH_ID = 'acct-ts-lapsed';
const UNASSIGNED_COACH_ID = 'acct-ts-unassigned';
const OTHER_COACH_ID = 'acct-ts-other-coach';
const ATHLETE_ACCOUNT_ID = 'acct-ts-athlete';
const MINOR_ID = 'ath-ts-minor';
const ADULT_ID = 'ath-ts-adult';
const OTHER_ORG_ATHLETE_ID = 'ath-ts-other';

function actorFor(accountId: string, role: PilotRole, organizationId = ORG_ID, athleteId: string | null = null): ActorIdentity {
  return { accountId, role, organizationId, athleteId };
}

const ADMIN = actorFor(ADMIN_ID, 'organization_admin');
const COACH = actorFor(COACH_ID, 'coach');
const LAPSED_COACH = actorFor(LAPSED_COACH_ID, 'coach');
const UNASSIGNED_COACH = actorFor(UNASSIGNED_COACH_ID, 'coach');
const ATHLETE = actorFor(ATHLETE_ACCOUNT_ID, 'athlete', ORG_ID, MINOR_ID);

const [FT1, CAMP] = [STARTABLE_TRACKS[0], STARTABLE_TRACKS[1]];
const FT1_TRACK_ID = FT1.lineageId; // v1 keeps the lineage id as its track id
const CAMP_TRACK_ID = CAMP.lineageId;
const UNLISTED_TRACK_ID = 'trk_00000000000099';
const NO_WEEKS_TRACK_ID = STARTABLE_TRACKS[5].lineageId;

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

async function insertTrack(
  client: Client,
  trackId: string,
  lineageId: string,
  name: string,
  blocks: Array<{ order: number; weeks: number | null; title: string | null; description?: string | null }>,
  options: { superseded?: boolean; version?: number } = {},
) {
  await client.query(
    `insert into pilot.training_tracks
       (organization_id, track_id, lineage_id, version, name, lane, status, superseded_at)
     values ($1, $2, $3, $4, $5, 'standard', 'OBSERVED', $6)`,
    [ORG_ID, trackId, lineageId, options.version ?? 1, name, options.superseded ? new Date() : null],
  );
  for (const block of blocks) {
    const blockId = `trb_${trackId.slice(4, 12)}${String(block.order).padStart(6, '0')}`;
    await client.query(
      `insert into pilot.track_blocks
         (organization_id, track_block_id, block_lineage_id, track_id, block_order, title, weeks, status, details)
       values ($1, $2, $2, $3, $4, $5, $6, 'OBSERVED', $7::jsonb)`,
      [
        ORG_ID,
        blockId,
        trackId,
        block.order,
        block.title,
        block.weeks,
        JSON.stringify(block.description === undefined ? {} : { description: block.description }),
      ],
    );
  }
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
     values ($1, 'organization_admin', $7, 'microsoft', null),
            ($2, 'coach',              $7, 'microsoft', null),
            ($3, 'coach',              $7, 'microsoft', null),
            ($4, 'coach',              $7, 'microsoft', null),
            ($5, 'coach',              $8, 'microsoft', null),
            ($6, 'athlete',            $7, 'microsoft', $9)
     on conflict do nothing`,
    [ADMIN_ID, COACH_ID, LAPSED_COACH_ID, UNASSIGNED_COACH_ID, OTHER_COACH_ID, ATHLETE_ACCOUNT_ID, ORG_ID, OTHER_ORG_ID, MINOR_ID],
  );
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     values ($1, $7, 'organization_admin', true),
            ($2, $7, 'coach', true),
            ($3, $7, 'coach', false),
            ($4, $7, 'coach', true),
            ($5, $8, 'coach', true),
            ($6, $7, 'athlete', true)
     on conflict do nothing`,
    [ADMIN_ID, COACH_ID, LAPSED_COACH_ID, UNASSIGNED_COACH_ID, OTHER_COACH_ID, ATHLETE_ACCOUNT_ID, ORG_ID, OTHER_ORG_ID],
  );
  for (const [org, athleteId, coachId, dob] of [
    [ORG_ID, MINOR_ID, COACH_ID, '2012-01-01'],
    [ORG_ID, ADULT_ID, COACH_ID, '1990-05-05'],
    [OTHER_ORG_ID, OTHER_ORG_ATHLETE_ID, OTHER_COACH_ID, '2012-01-01'],
  ] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Track Athlete', $3, '100', 'active', 'contact', true, $4, now(), now())
       on conflict do nothing`,
      [org, athleteId, dob, coachId],
    );
  }

  // FT1 stand-in: three blocks of 1, 1 and 2 weeks, with descriptions except block 3.
  await insertTrack(client, FT1_TRACK_ID, FT1.lineageId, 'FT1 stand-in', [
    { order: 1, weeks: 1, title: 'Week 1: Hold Position', description: 'Foundation build, stance and balance.' },
    { order: 2, weeks: 1, title: 'Week 2: Move and Stop', description: 'Controlled movement.' },
    { order: 3, weeks: 2, title: 'Weeks 3 and 4: Connect', description: null },
  ]);
  await insertTrack(client, CAMP_TRACK_ID, CAMP.lineageId, 'Camp stand-in', [
    { order: 1, weeks: 1, title: 'Week 1: High', description: 'High volume week.' },
  ]);
  await insertTrack(client, NO_WEEKS_TRACK_ID, NO_WEEKS_TRACK_ID, 'No weeks stand-in', [
    { order: 1, weeks: 2, title: 'Block one', description: 'First.' },
    { order: 2, weeks: null, title: 'Block two', description: 'Second.' },
  ]);
  await insertTrack(client, UNLISTED_TRACK_ID, UNLISTED_TRACK_ID, 'Unlisted track', [
    { order: 1, weeks: 1, title: 'Only', description: 'Only block.' },
  ]);
  return client;
}

async function database(name: string): Promise<Client> {
  const client = await freshDatabase(name);
  activeClient = client;
  activeDatabase = name;
  return client;
}

async function developmentBlocks(client: Client, athleteId: string) {
  const result = await client.query(
    `select block_id, title, training_emphasis, starts_on::text as starts_on, ends_on::text as ends_on,
            status, source_track_block_id, created_by_account_id
       from pilot.athlete_development_blocks
      where organization_id = $1 and athlete_id = $2
      order by starts_on, block_id`,
    [ORG_ID, athleteId],
  );
  return result.rows;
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

describe('planBlockDates (pure)', () => {
  test('runs blocks back to back from the start day, seven days per week', () => {
    expect(
      planBlockDates('2026-12-01', [
        { block_order: 2, weeks: 1 },
        { block_order: 1, weeks: 1 },
        { block_order: 3, weeks: 2 },
      ]),
    ).toEqual([
      { block_order: 1, starts_on: '2026-12-01', ends_on: '2026-12-07' },
      { block_order: 2, starts_on: '2026-12-08', ends_on: '2026-12-14' },
      { block_order: 3, starts_on: '2026-12-15', ends_on: '2026-12-28' },
    ]);
  });

  test('crosses a year end and a leap day without drifting', () => {
    expect(planBlockDates('2027-12-30', [{ block_order: 1, weeks: 1 }])[0].ends_on).toBe('2028-01-05');
    expect(planBlockDates('2028-02-26', [{ block_order: 1, weeks: 1 }])[0].ends_on).toBe('2028-03-03');
  });

  test('refuses a block with no week count by name, and a bad start date', () => {
    expect(() => planBlockDates('2026-12-01', [{ block_order: 1, weeks: 1 }, { block_order: 2, weeks: null }])).toThrow(
      /Block 2 of this plan has no week count/,
    );
    expect(() => planBlockDates('2026-02-30', [{ block_order: 1, weeks: 1 }])).toThrow(ValidationError);
    expect(() => planBlockDates('2026-12-01', [{ block_order: 1, weeks: 0 }])).toThrow(ValidationError);
  });
});

describe('starting an athlete on a track', () => {
  test('writes one dated draft per plan block, each pointing at its plan block', async () => {
    const client = await database('ts_basic');
    try {
      const result = await startAthleteOnTrack({
        actor: COACH, athleteId: ADULT_ID, trackId: FT1_TRACK_ID, startsOn: '2026-12-01',
      });
      expect(result?.created).toBe(true);
      expect(result?.blocks.map((b) => [b.block_order, b.starts_on, b.ends_on, b.status])).toEqual([
        [1, '2026-12-01', '2026-12-07', 'draft'],
        [2, '2026-12-08', '2026-12-14', 'draft'],
        [3, '2026-12-15', '2026-12-28', 'draft'],
      ]);
      const rows = await developmentBlocks(client, ADULT_ID);
      expect(rows).toHaveLength(3);
      expect(rows.map((r) => r.title)).toEqual(['Week 1: Hold Position', 'Week 2: Move and Stop', 'Weeks 3 and 4: Connect']);
      // The emphasis is the plan block's own description; with none, its title.
      expect(rows.map((r) => r.training_emphasis)).toEqual([
        'Foundation build, stance and balance.',
        'Controlled movement.',
        'Weeks 3 and 4: Connect',
      ]);
      expect(rows.every((r) => r.created_by_account_id === COACH_ID)).toBe(true);
      const sources = await client.query(
        `select b.block_order from pilot.athlete_development_blocks d
           join pilot.track_blocks b on b.organization_id = d.organization_id and b.track_block_id = d.source_track_block_id
          where d.athlete_id = $1 order by b.block_order`,
        [ADULT_ID],
      );
      expect(sources.rows.map((r) => r.block_order)).toEqual([1, 2, 3]);
    } finally {
      await client.end();
    }
  });

  test('the same start twice writes once; a different start day is a new start', async () => {
    const client = await database('ts_idem');
    try {
      const input = { actor: COACH, athleteId: ADULT_ID, trackId: FT1_TRACK_ID, startsOn: '2026-12-01' };
      const first = await startAthleteOnTrack(input);
      const second = await startAthleteOnTrack(input);
      expect(first?.created).toBe(true);
      expect(second?.created).toBe(false);
      expect(second?.blocks.map((b) => b.block_id)).toEqual(first?.blocks.map((b) => b.block_id));
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(3);

      const later = await startAthleteOnTrack({ ...input, startsOn: '2027-01-12' });
      expect(later?.created).toBe(true);
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(6);
    } finally {
      await client.end();
    }
  });

  test('TRK-1 follow-up: a start writes one start id on all its blocks; another start writes another; a repeat writes none', async () => {
    const client = await database('ts_start_id');
    try {
      const startIds = async () => (await client.query<{ block_id: string; start_id: string | null }>(
        `select block_id, start_id from pilot.athlete_development_blocks
          where organization_id = $1 and athlete_id = $2 order by starts_on, block_id`,
        [ORG_ID, ADULT_ID],
      )).rows;
      const input = { actor: COACH, athleteId: ADULT_ID, trackId: FT1_TRACK_ID, startsOn: '2026-12-01' };
      const first = await startAthleteOnTrack(input);
      const afterFirst = await startIds();
      expect(afterFirst.map((row) => row.block_id)).toEqual(first!.blocks.map((block) => block.block_id));
      const firstId = afterFirst[0].start_id;
      expect(firstId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(afterFirst.every((row) => row.start_id === firstId)).toBe(true);

      // The repeat returns the same blocks and writes no start id of its own.
      await startAthleteOnTrack(input);
      expect(await startIds()).toEqual(afterFirst);

      await startAthleteOnTrack({ ...input, startsOn: '2027-01-12' });
      const later = (await startIds()).slice(3);
      expect(later).toHaveLength(3);
      expect(later.every((row) => row.start_id === later[0].start_id)).toBe(true);
      expect(later[0].start_id).not.toBe(firstId);
    } finally {
      await client.end();
    }
  });

  test('REDATE-1 17C-F6: after a re-date, re-sending the original start day returns the existing start and writes nothing', async () => {
    const client = await database('ts_redate');
    try {
      const auditCount = async () => (await client.query(`select count(*)::int as n from pilot.audit_events`)).rows[0].n;
      // A day well behind today, so "Re-date the rest from today" always moves the whole start.
      const input = { actor: COACH, athleteId: ADULT_ID, trackId: FT1_TRACK_ID, startsOn: '2026-01-05' };
      const first = await startAthleteOnTrack(input);
      expect(first?.created).toBe(true);
      const startDays = async () => (await client.query<{ start_day: string | null }>(
        `select start_day::text as start_day from pilot.athlete_development_blocks
          where organization_id = $1 and athlete_id = $2 order by starts_on, block_id`,
        [ORG_ID, ADULT_ID],
      )).rows.map((row) => row.start_day);
      expect(await startDays()).toEqual(['2026-01-05', '2026-01-05', '2026-01-05']);

      // The coach re-dates the plan with the real click: every block (all drafts) moves.
      const redated = await redateRestFromToday(COACH, first!.blocks[0].block_id);
      expect(redated?.blocks.map((block) => block.block_id)).toEqual(first!.blocks.map((block) => block.block_id));
      const moved = await developmentBlocks(client, ADULT_ID);
      expect(moved.map((row) => row.starts_on)).not.toContain('2026-01-05');
      const audits = await auditCount();

      // The original day, re-sent: the same start, as it is now; nothing written.
      const again = await startAthleteOnTrack(input);
      expect(again?.created).toBe(false);
      expect(again?.blocks.map((block) => block.block_id)).toEqual(first!.blocks.map((block) => block.block_id));
      expect(again?.blocks.map((block) => block.starts_on)).toEqual(redated!.blocks.map((block) => block.starts_on));
      expect(again?.blocks.map((block) => block.block_order)).toEqual([1, 2, 3]);
      expect(await developmentBlocks(client, ADULT_ID)).toEqual(moved);
      expect(await auditCount()).toBe(audits);
      // The re-date never touched the start day.
      expect(await startDays()).toEqual(['2026-01-05', '2026-01-05', '2026-01-05']);

      // The day it was re-dated to, re-sent: the same start too (the date check, as before).
      const current = await startAthleteOnTrack({ ...input, startsOn: redated!.blocks[0].starts_on });
      expect(current?.created).toBe(false);
      expect(current?.blocks.map((block) => block.block_id)).toEqual(first!.blocks.map((block) => block.block_id));
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(3);
      expect(await auditCount()).toBe(audits);

      // A day that was never this start's day is a new start, with its own start day.
      const fresh = await startAthleteOnTrack({ ...input, startsOn: '2026-02-02' });
      expect(fresh?.created).toBe(true);
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(6);
      expect((await startDays()).filter((day) => day === '2026-02-02')).toHaveLength(3);
      expect(await auditCount()).toBe(audits + 1);

      // The first start moved on again (a block edit): the day it was re-dated to, and moved
      // away from, is neither its original day nor its current one, so it is a new start
      // (the ruling covers the original day only). The original day still finds the first start.
      await client.query(
        `update pilot.athlete_development_blocks set starts_on = starts_on + 7, ends_on = ends_on + 7 where block_id = any($1::text[])`,
        [first!.blocks.map((block) => block.block_id)],
      );
      expect((await startAthleteOnTrack(input))?.blocks.map((block) => block.block_id)).toEqual(first!.blocks.map((block) => block.block_id));
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(6);
      expect((await startAthleteOnTrack({ ...input, startsOn: redated!.blocks[0].starts_on }))?.created).toBe(true);
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(9);
    } finally {
      await client.end();
    }
  });

  test('REDATE-1: block one completed and the rest re-dated is the same start; a start with a block gone is refused with nothing written', async () => {
    const client = await database('ts_partial');
    try {
      const auditCount = async () => (await client.query(`select count(*)::int as n from pilot.audit_events`)).rows[0].n;
      const input = { actor: COACH, athleteId: ADULT_ID, trackId: FT1_TRACK_ID, startsOn: '2026-12-01' };
      const first = await startAthleteOnTrack(input);
      // The coach completed block one and re-dated the rest a week later. Before REDATE-1 this
      // matched only part of the start by date and was refused; by its start day it is the start.
      const [, ...moved] = first!.blocks.map((block) => block.block_id);
      await client.query(`update pilot.athlete_development_blocks set status = 'completed' where block_id = $1`, [first!.blocks[0].block_id]);
      await client.query(
        `update pilot.athlete_development_blocks set starts_on = starts_on + 7, ends_on = ends_on + 7 where block_id = any($1::text[])`,
        [moved],
      );
      const audits = await auditCount();
      const again = await startAthleteOnTrack(input);
      expect(again?.created).toBe(false);
      expect(again?.blocks.map((block) => block.block_id)).toEqual(first!.blocks.map((block) => block.block_id));
      expect(again?.blocks.map((block) => block.status)).toEqual(['completed', 'draft', 'draft']);
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(3);

      // Every block moved by an edit (not the re-date click): still the same start.
      await client.query(
        `update pilot.athlete_development_blocks set starts_on = starts_on + 7, ends_on = ends_on + 7 where block_id = $1`,
        [first!.blocks[0].block_id],
      );
      expect((await startAthleteOnTrack(input))?.created).toBe(false);
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(3);
      expect(await auditCount()).toBe(audits);

      // One of its blocks deleted: it cannot be told apart from a new start, so nothing is written.
      await client.query(`delete from pilot.athlete_development_blocks where block_id = $1`, [first!.blocks[2].block_id]);
      await expect(startAthleteOnTrack(input)).rejects.toMatchObject({
        code: 'TRACK_START_CHANGED',
        message: 'Part of this start was changed after it was made, so it cannot be told apart from a new start. Check Development blocks.',
      });
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(2);
      expect(await auditCount()).toBe(audits);

      // A different day is still a new start.
      expect((await startAthleteOnTrack({ ...input, startsOn: '2027-01-12' }))?.created).toBe(true);
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(5);
    } finally {
      await client.end();
    }
  });

  test('W6-FIX #2271:224, for a start made before start_day: dates still decide, and blocks from two different starts are not this start', async () => {
    const client = await database('ts_mixed');
    try {
      const input = { actor: COACH, athleteId: ADULT_ID, trackId: FT1_TRACK_ID, startsOn: '2026-12-01' };
      const first = await startAthleteOnTrack(input);
      // As a start written before the column: no start day (nothing was backfilled).
      await client.query(`update pilot.athlete_development_blocks set start_day = null where athlete_id = $1`, [ADULT_ID]);
      const repeat = await startAthleteOnTrack(input);
      expect(repeat?.created).toBe(false);
      expect(repeat?.blocks.map((block) => block.block_id)).toEqual(first!.blocks.map((block) => block.block_id));

      // Block two now reads as written by another start (an hour later).
      await client.query(
        `update pilot.athlete_development_blocks set created_at = created_at + interval '1 hour' where block_id = $1`,
        [first!.blocks[1].block_id],
      );
      await expect(startAthleteOnTrack(input)).rejects.toMatchObject({ code: 'TRACK_START_CHANGED' });
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(3);

      // Such a start with every block moved still reads by its dates, so its old day is a new start, as before.
      await client.query(
        `update pilot.athlete_development_blocks set starts_on = starts_on + 7, ends_on = ends_on + 7 where athlete_id = $1`,
        [ADULT_ID],
      );
      expect((await startAthleteOnTrack(input))?.created).toBe(true);
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(6);
    } finally {
      await client.end();
    }
  });

  test('W6-FIX #2271:169: an athlete deleted while the start waits to write gets no blocks', async () => {
    const client = await database('ts_deleted_meanwhile');
    const holder = new Client({ connectionString: connectionStringFor('ts_deleted_meanwhile') });
    try {
      await holder.connect();
      await holder.query('begin');
      await holder.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_ID, ADULT_ID]);
      // The checks before the write still see the athlete (the delete is not committed yet).
      const start = startAthleteOnTrack({ actor: COACH, athleteId: ADULT_ID, trackId: FT1_TRACK_ID, startsOn: '2026-12-01' });
      let settled = false;
      void start.then(() => { settled = true; }, () => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(settled).toBe(false);
      await holder.query('commit');
      expect(await start).toBeNull();
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(0);
    } finally {
      await holder.end().catch(() => {});
      await client.end();
    }
  });

  test('W6-FIX #2271:169: a coach whose membership ends while the start waits to write writes nothing', async () => {
    const client = await database('ts_lapsed_meanwhile');
    const holder = new Client({ connectionString: connectionStringFor('ts_lapsed_meanwhile') });
    try {
      await holder.connect();
      await holder.query('begin');
      await holder.query(
        `update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2`,
        [COACH_ID, ORG_ID],
      );
      const start = startAthleteOnTrack({ actor: COACH, athleteId: ADULT_ID, trackId: FT1_TRACK_ID, startsOn: '2026-12-01' });
      let settled = false;
      void start.then(() => { settled = true; }, () => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(settled).toBe(false);
      await holder.query('commit');
      await expect(start).rejects.toBeInstanceOf(ForbiddenError);
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(0);
    } finally {
      await holder.end().catch(() => {});
      await client.end();
    }
  });

  test('two starts at once write once', async () => {
    const client = await database('ts_race');
    try {
      const input = { actor: COACH, athleteId: ADULT_ID, trackId: FT1_TRACK_ID, startsOn: '2026-12-01' };
      const [a, b] = await Promise.all([startAthleteOnTrack(input), startAthleteOnTrack(input)]);
      expect([a?.created, b?.created].sort()).toEqual([false, true]);
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(3);
    } finally {
      await client.end();
    }
  });

  test('a plan with a block that has no week count writes nothing', async () => {
    const client = await database('ts_noweeks');
    try {
      await expect(
        startAthleteOnTrack({ actor: COACH, athleteId: ADULT_ID, trackId: NO_WEEKS_TRACK_ID, startsOn: '2026-12-01' }),
      ).rejects.toMatchObject({ code: 'TRACK_BLOCK_WITHOUT_WEEKS' });
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(0);
    } finally {
      await client.end();
    }
  });

  test('STARTWEEKS-1: typed weeks date the athlete\'s blocks; the shared plan is unchanged; the refusal lists the uncounted block', async () => {
    const client = await database('ts_typed');
    try {
      const base = { actor: COACH, athleteId: ADULT_ID, trackId: NO_WEEKS_TRACK_ID, startsOn: '2026-12-01' };
      const planBefore = (await client.query(`select track_block_id, weeks from pilot.track_blocks where track_id = $1 order by block_order`, [NO_WEEKS_TRACK_ID])).rows;
      const uncounted = planBefore.find((row) => row.weeks === null).track_block_id;

      // No typed weeks: refused, the uncounted block named, nothing written.
      await expect(startAthleteOnTrack(base)).rejects.toMatchObject({
        code: 'TRACK_BLOCK_WITHOUT_WEEKS',
        blocks: [{ track_block_id: uncounted, block_order: 2, title: 'Block two' }],
      });
      // Bad typed values, a counted block and a foreign id: refused, nothing written.
      const counted = planBefore.find((row) => row.weeks !== null).track_block_id;
      for (const blockWeeks of <Record<string, number>[]>[{ [uncounted]: 0 }, { [uncounted]: 2.5 }, { [uncounted]: 53 }, { [uncounted]: 3, [counted]: 5 }, { [uncounted]: 3, nope: 1 }]) {
        await expect(startAthleteOnTrack({ ...base, blockWeeks })).rejects.toMatchObject({ code: 'TRACK_WEEKS_NOT_ALLOWED' });
      }
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(0);

      const result = await startAthleteOnTrack({ ...base, blockWeeks: { [uncounted]: 3 } });
      expect(result?.created).toBe(true);
      // Block one: 2 stored weeks (14 days); block two: 3 typed weeks (21 days), back to back.
      expect(result?.blocks.map((b) => [b.starts_on, b.ends_on])).toEqual([
        ['2026-12-01', '2026-12-14'],
        ['2026-12-15', '2027-01-04'],
      ]);
      // The shared plan is not changed.
      const planAfter = (await client.query(`select track_block_id, weeks from pilot.track_blocks where track_id = $1 order by block_order`, [NO_WEEKS_TRACK_ID])).rows;
      expect(planAfter).toEqual(planBefore);
      // A repeat with the same typed weeks writes nothing.
      const again = await startAthleteOnTrack({ ...base, blockWeeks: { [uncounted]: 3 } });
      expect(again?.created).toBe(false);
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(2);
      const audit = await client.query(`select details::text as details from pilot.audit_events where entity_type = 'athlete_development_block'`);
      expect(audit.rows).toHaveLength(1);
      expect(JSON.parse(audit.rows[0].details)).toMatchObject({ blocks_written: 2, weeks_typed_blocks: 1 });
      expect(audit.rows[0].details).not.toMatch(/Block two/);
    } finally {
      await client.end();
    }
  });

  test('STARTWEEKS-1: the real shape, two uncounted blocks: both listed, one typed still refuses the other, two typed run back to back', async () => {
    const client = await database('ts_typed_two');
    try {
      await client.query(`update pilot.track_blocks set weeks = null where track_id = $1`, [NO_WEEKS_TRACK_ID]);
      const ids = (await client.query(`select track_block_id from pilot.track_blocks where track_id = $1 order by block_order`, [NO_WEEKS_TRACK_ID])).rows.map((r) => r.track_block_id as string);
      const base = { actor: COACH, athleteId: ADULT_ID, trackId: NO_WEEKS_TRACK_ID, startsOn: '2026-12-01' };
      await expect(startAthleteOnTrack(base)).rejects.toMatchObject({
        blocks: [expect.objectContaining({ track_block_id: ids[0] }), expect.objectContaining({ track_block_id: ids[1] })],
      });
      await expect(startAthleteOnTrack({ ...base, blockWeeks: { [ids[0]]: 3 } })).rejects.toMatchObject({
        code: 'TRACK_BLOCK_WITHOUT_WEEKS',
        blocks: [expect.objectContaining({ track_block_id: ids[1] })],
      });
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(0);
      const result = await startAthleteOnTrack({ ...base, blockWeeks: { [ids[0]]: 3, [ids[1]]: 4 } });
      expect(result?.blocks.map((b) => [b.starts_on, b.ends_on])).toEqual([
        ['2026-12-01', '2026-12-21'],
        ['2026-12-22', '2027-01-18'],
      ]);
      const after = await client.query(`select weeks from pilot.track_blocks where track_id = $1`, [NO_WEEKS_TRACK_ID]);
      expect(after.rows.every((r) => r.weeks === null)).toBe(true);
    } finally {
      await client.end();
    }
  });

  test('STARTWEEKS-1: the under-18 tick is still asked for on the uncounted plan, typed weeks or not', async () => {
    const client = await database('ts_typed_tick');
    try {
      const plan = (await client.query(`select track_block_id from pilot.track_blocks where track_id = $1 and weeks is null`, [NO_WEEKS_TRACK_ID])).rows;
      const blockWeeks = { [plan[0].track_block_id]: 3 };
      const base = { actor: COACH, athleteId: MINOR_ID, trackId: NO_WEEKS_TRACK_ID, startsOn: '2026-12-01', blockWeeks };
      await expect(startAthleteOnTrack(base)).rejects.toMatchObject({ code: 'TRACK_NEEDS_LOAD_TICK' });
      expect(await developmentBlocks(client, MINOR_ID)).toHaveLength(0);
      expect((await startAthleteOnTrack({ ...base, loadTickAcknowledged: true }))?.created).toBe(true);
    } finally {
      await client.end();
    }
  });

  test('refuses an unlisted plan, a missing plan, a superseded version and a bad date', async () => {
    const client = await database('ts_listed');
    try {
      const base = { actor: COACH, athleteId: ADULT_ID, startsOn: '2026-12-01' };
      await expect(startAthleteOnTrack({ ...base, trackId: UNLISTED_TRACK_ID })).rejects.toMatchObject({ code: 'TRACK_NOT_STARTABLE' });
      await expect(startAthleteOnTrack({ ...base, trackId: 'trk_ffffffffffffff' })).rejects.toMatchObject({ code: 'TRACK_NOT_STARTABLE' });
      await expect(startAthleteOnTrack({ ...base, trackId: FT1_TRACK_ID, startsOn: '2026-02-30' })).rejects.toMatchObject({ code: 'TRACK_START_INVALID' });
      await expect(startAthleteOnTrack({ ...base, trackId: '' })).rejects.toMatchObject({ code: 'TRACK_START_INVALID' });
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(0);

      // Supersede FT1 itself: the old id is no longer startable.
      await client.query(
        `update pilot.training_tracks set superseded_at = now() where organization_id = $1 and track_id = $2`,
        [ORG_ID, FT1_TRACK_ID],
      );
      await expect(startAthleteOnTrack({ ...base, trackId: FT1_TRACK_ID })).rejects.toMatchObject({ code: 'TRACK_NOT_STARTABLE' });
    } finally {
      await client.end();
    }
  });
});

describe('who may start', () => {
  test('an organization admin may; a lapsed coach, an athlete and a stranger may not', async () => {
    const client = await database('ts_who');
    try {
      const base = { athleteId: ADULT_ID, trackId: FT1_TRACK_ID, startsOn: '2026-12-01' };
      expect((await startAthleteOnTrack({ ...base, actor: ADMIN }))?.created).toBe(true);
      await expect(startAthleteOnTrack({ ...base, actor: LAPSED_COACH, startsOn: '2027-02-02' })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(startAthleteOnTrack({ ...base, actor: ATHLETE, startsOn: '2027-02-02' })).rejects.toBeInstanceOf(ForbiddenError);
      expect(await developmentBlocks(client, ADULT_ID)).toHaveLength(3);
    } finally {
      await client.end();
    }
  });

  test('another gym\'s athlete and a missing athlete answer null; a same-gym coach reaches the roster as the block write does', async () => {
    const client = await database('ts_reach');
    try {
      const base = { trackId: FT1_TRACK_ID, startsOn: '2026-12-01' };
      expect(await startAthleteOnTrack({ ...base, actor: COACH, athleteId: OTHER_ORG_ATHLETE_ID })).toBeNull();
      expect(await startAthleteOnTrack({ ...base, actor: COACH, athleteId: 'ath-ts-missing' })).toBeNull();
      expect(await developmentBlocks(client, OTHER_ORG_ATHLETE_ID)).toHaveLength(0);
      // access.ts's organization arm serves every coach and admin of the gym
      // (issue #1480), so a coach who is not this athlete's coach of record is
      // reached exactly as createDevelopmentBlock reaches them today. This
      // module adds no narrower rule of its own.
      expect((await startAthleteOnTrack({ ...base, actor: UNASSIGNED_COACH, athleteId: ADULT_ID }))?.created).toBe(true);
    } finally {
      await client.end();
    }
  });
});

describe('the load or taper tick', () => {
  test('a flagged plan needs the tick for a minor, not for an adult (athletes.dob is NOT NULL, so an unknown date of birth cannot be stored; the module still treats a missing one as under 18)', async () => {
    const client = await database('ts_tick');
    try {
      const base = { actor: COACH, trackId: CAMP_TRACK_ID, startsOn: '2026-12-01' };
      await expect(startAthleteOnTrack({ ...base, athleteId: MINOR_ID })).rejects.toMatchObject({ code: 'TRACK_NEEDS_LOAD_TICK' });
      expect(await developmentBlocks(client, MINOR_ID)).toHaveLength(0);

      expect((await startAthleteOnTrack({ ...base, athleteId: MINOR_ID, loadTickAcknowledged: true }))?.created).toBe(true);
      expect((await startAthleteOnTrack({ ...base, athleteId: ADULT_ID }))?.created).toBe(true);
    } finally {
      await client.end();
    }
  });

  test('an unflagged plan needs no tick for a minor', async () => {
    const client = await database('ts_notick');
    try {
      const result = await startAthleteOnTrack({ actor: COACH, athleteId: MINOR_ID, trackId: FT1_TRACK_ID, startsOn: '2026-12-01' });
      expect(result?.created).toBe(true);
    } finally {
      await client.end();
    }
  });
});

describe('the audit row and the family read', () => {
  test('one audit row per start, field names only, no title or emphasis', async () => {
    const client = await database('ts_audit');
    try {
      await startAthleteOnTrack({ actor: COACH, athleteId: ADULT_ID, trackId: FT1_TRACK_ID, startsOn: '2026-12-01' });
      await startAthleteOnTrack({ actor: COACH, athleteId: ADULT_ID, trackId: FT1_TRACK_ID, startsOn: '2026-12-01' });
      const audit = await client.query(
        `select event_type, entity_type, actor_account_id, details::text as details
           from pilot.audit_events where organization_id = $1 and entity_type = 'athlete_development_block'`,
        [ORG_ID],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0].event_type).toBe('create');
      expect(audit.rows[0].actor_account_id).toBe(COACH_ID);
      expect(audit.rows[0].details).not.toMatch(/Foundation build|Hold Position/);
      expect(JSON.parse(audit.rows[0].details)).toMatchObject({ action: 'start_on_track', blocks_written: 3 });
    } finally {
      await client.end();
    }
  });

  test('every block starts as a draft, which the family read never shows', async () => {
    const client = await database('ts_draft');
    try {
      await startAthleteOnTrack({ actor: COACH, athleteId: MINOR_ID, trackId: FT1_TRACK_ID, startsOn: '2026-12-01' });
      const visible = await client.query(
        `select count(*)::int as n from pilot.athlete_development_blocks
          where organization_id = $1 and athlete_id = $2 and status in ('active', 'completed')`,
        [ORG_ID, MINOR_ID],
      );
      expect(visible.rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });
});
