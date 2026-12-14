// Real PostgreSQL-backed contract test for the skill-rating-pair-reviews
// migration (lane SKREG-2, PR SKREG-2a; CAP-F-009; plan
// docs/current/SKREG2_PLAN.md sections 2 and 7; OVERWATCH GO on #2506).
//
// The schema is built by applyFullSchema -- the base file plus every migration
// in the order apply-migrations.yml deploys them -- so this table is tested on
// the database production runs, after the assessment-protocols migration it
// depends on. The runner's refusal of a database where that never ran uses a
// base-schema-only database.
//
// What needs proving that reading SQL cannot prove, each asserted with RAW SQL
// so the DATABASE is what refuses, not a module habit:
//   * the column list is exact, with no count, score or derived column; a
//     note of at most 500 characters; three roles;
//   * a review names two skill ratings of ONE live athlete, ONE skill, one
//     protocol version and one scale, both administered, earlier before newer
//     in SKREG-1's order; anything else is refused;
//   * the writer holds an active membership in this gym with the recorded
//     role, on a live account;
//   * append-only: a second entry keeps the first; no hand UPDATE or DELETE;
//   * no pilot.assessments row is ever changed by a review;
//   * cascades with either rating and with the retention purge of the child;
//     an account delete sets the writer to null and keeps the row;
//   * the runner refuses a database it did not build, and re-applies as a
//     no-op under a caller's search_path.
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

// Section 6 only (SKREG-2b): the modules' queries go to the database that
// section opened. Sections 1-5 use their own clients and never this.
let mockActiveClient: Client | null = null;
jest.mock('./db', () => ({
  ...jest.requireActual('./db'),
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!mockActiveClient) throw new Error('test bug: no active embedded client');
    return (await mockActiveClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!mockActiveClient) throw new Error('test bug: no active embedded client');
    return (await mockActiveClient.query(text, params)).rows[0] ?? null;
  }),
}));

import { listSkillRatingPairReviews, recordSkillRatingPairReview } from './skillRatingPairReviews';
import { listSkillRatingsWentBack } from './skillRatingWentBack';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-skill-rating-pair-reviews-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_skill_rating_pair_reviews_migration.sql';
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-skill-rating-pair-reviews-migration.mjs');

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs module. Building the import through `new Function`
// keeps a real dynamic import in the emitted code, which Node honors under
// --experimental-vm-modules (the flag every test:migrations:* script passes).
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const T = 'pilot.skill_rating_pair_reviews';

const ORG = 'org-srr';
const OTHER_ORG = 'org-srr-elsewhere';
const COACH = 'acct-srr-coach';
const ORG_ADMIN = 'acct-srr-org-admin';
const GYM_ADMIN = 'acct-srr-admin';
const LEAVER = 'acct-srr-leaver';
/* Home role 'coach' (what requireRole reads), membership here 'parent'. */
const DEMOTED = 'acct-srr-demoted';
const OTHER_COACH = 'acct-srr-other-coach';
const KID_A = 'ath-srr-a';
const KID_B = 'ath-srr-b';
const OTHER_KID = 'ath-srr-other';

const SKILL_1 = 'ppbf-skill-rating-skill-01';
const SKILL_2 = 'ppbf-skill-rating-skill-02';
const JUMP = 'ppbf-cmj';
const SCALE = 'ppbf-skill-1-5-v1';

/* The rating rows, by fixed id. */
const R = {
  a1Early: '00000000-0000-4000-8000-000000000001', // KID_A skill 1, level 4, 3 Nov
  a1Late: '00000000-0000-4000-8000-000000000002', // KID_A skill 1, level 2, 1 Dec
  a1SameDayFirst: '00000000-0000-4000-8000-000000000003', // KID_A skill 1, 10 Dec, saved first
  a1SameDaySecond: '00000000-0000-4000-8000-000000000004', // KID_A skill 1, 10 Dec, saved second
  a2: '00000000-0000-4000-8000-000000000005', // KID_A skill 2, 20 Nov
  aOtherScale: '00000000-0000-4000-8000-000000000006', // KID_A skill 1, another scale, 10 Nov
  aDue: '00000000-0000-4000-8000-000000000007', // KID_A skill 1, scheduled, never administered
  aJump: '00000000-0000-4000-8000-000000000008', // KID_A jump, 10 Nov
  aJumpLater: '00000000-0000-4000-8000-000000000009', // KID_A jump, 12 Nov
  b1: '00000000-0000-4000-8000-00000000000a', // KID_B skill 1, 5 Nov
  b1Late: '00000000-0000-4000-8000-00000000000b', // KID_B skill 1, 2 Dec
  other1: '00000000-0000-4000-8000-00000000000c', // OTHER_KID skill 1, 1 Nov (other gym)
  other2: '00000000-0000-4000-8000-00000000000d', // OTHER_KID skill 1, 1 Dec (other gym)
} as const;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let baseSchemaSql: string;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;

type Runner = { applyMigrationTransaction: (c: Client, sql: string) => Promise<void> };
const runner = async () => (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)) as unknown as Runner;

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

async function emptyDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/**
 * Two gyms. In this gym: a coach, an organization admin, a gym admin (the
 * 'admin' membership role), a coach who will leave, and a demoted account;
 * two athletes. The rating rows are R above, all rated by COACH.
 */
async function seededDatabase(name: string): Promise<Client> {
  const client = await emptyDatabase(name);
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  for (const org of [ORG, OTHER_ORG]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
    for (const [protocolId, kind, label] of [
      [SKILL_1, 'skill_rubric', 'Skill one'], [SKILL_2, 'skill_rubric', 'Skill two'], [JUMP, 'physical_test', 'Jump'],
    ] as const) {
      await client.query(
        `insert into pilot.assessment_protocols
           (organization_id, protocol_id, protocol_version, name, measure_kind, quality_measured, protocol_summary)
         values ($1, $2, 1, $3, $4, 'test', 'test')`,
        [org, protocolId, label, kind],
      );
    }
  }

  for (const [account, homeOrg, memberRole] of [
    [COACH, ORG, 'coach'],
    [ORG_ADMIN, ORG, 'organization_admin'],
    [GYM_ADMIN, ORG, 'admin'],
    [LEAVER, ORG, 'coach'],
    [DEMOTED, ORG, 'parent'],
    [OTHER_COACH, OTHER_ORG, 'coach'],
  ] as const) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [account, homeOrg],
    );
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`,
      [account, homeOrg, memberRole],
    );
  }

  for (const [org, kid, coach] of [[ORG, KID_A, COACH], [ORG, KID_B, COACH], [OTHER_ORG, OTHER_KID, OTHER_COACH]] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Rating Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [org, kid, coach],
    );
  }

  const rating = async (
    org: string, id: string, kid: string, protocolId: string, administeredOn: string | null, createdAt: string,
    opts: { type?: string; scale?: string; level?: number; rater?: string } = {},
  ) => {
    const type = opts.type ?? 'skill_rubric';
    const result = type === 'skill_rubric'
      ? { level: opts.level ?? 3, scale: opts.scale ?? SCALE, skill_family_id: protocolId.slice('ppbf-skill-rating-'.length) }
      : { value: 30, unit: 'cm' };
    await client.query(
      `insert into pilot.assessments
         (organization_id, assessment_id, athlete_id, assessor_account_id, assessment_type, result,
          protocol_id, protocol_version, administration_kind, administered_on, due_on, assessor_role, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, 1, $8, $9, $10, 'coach', $11)`,
      [org, id, kid, opts.rater ?? COACH, type, JSON.stringify(result), protocolId,
        administeredOn ? 'ad_hoc' : 'scheduled_interval', administeredOn, administeredOn ? null : '2026-12-20', createdAt],
    );
  };
  await rating(ORG, R.a1Early, KID_A, SKILL_1, '2026-11-03', '2026-11-03T18:00:00Z', { level: 4 });
  await rating(ORG, R.a1Late, KID_A, SKILL_1, '2026-12-01', '2026-12-01T18:00:00Z', { level: 2 });
  await rating(ORG, R.a1SameDayFirst, KID_A, SKILL_1, '2026-12-10', '2026-12-10T18:00:00Z', { level: 4 });
  await rating(ORG, R.a1SameDaySecond, KID_A, SKILL_1, '2026-12-10', '2026-12-10T18:05:00Z', { level: 3 });
  await rating(ORG, R.a2, KID_A, SKILL_2, '2026-11-20', '2026-11-20T18:00:00Z', { level: 1 });
  await rating(ORG, R.aOtherScale, KID_A, SKILL_1, '2026-11-10', '2026-11-10T18:00:00Z', { scale: 'another-scale' });
  await rating(ORG, R.aDue, KID_A, SKILL_1, null, '2026-11-01T18:00:00Z');
  await rating(ORG, R.aJump, KID_A, JUMP, '2026-11-10', '2026-11-10T18:00:00Z', { type: 'physical_test' });
  await rating(ORG, R.aJumpLater, KID_A, JUMP, '2026-11-12', '2026-11-12T18:00:00Z', { type: 'physical_test' });
  await rating(ORG, R.b1, KID_B, SKILL_1, '2026-11-05', '2026-11-05T18:00:00Z', { level: 5 });
  await rating(ORG, R.b1Late, KID_B, SKILL_1, '2026-12-02', '2026-12-02T18:00:00Z', { level: 2 });
  await rating(OTHER_ORG, R.other1, OTHER_KID, SKILL_1, '2026-11-01', '2026-11-01T18:00:00Z', { level: 4, rater: OTHER_COACH });
  await rating(OTHER_ORG, R.other2, OTHER_KID, SKILL_1, '2026-12-01', '2026-12-01T18:00:00Z', { level: 2, rater: OTHER_COACH });
  return client;
}

interface Review {
  organization_id?: string;
  athlete_id?: string;
  earlier_assessment_id?: string;
  newer_assessment_id?: string;
  note?: string;
  reviewed_by_account_id?: string | null;
  reviewed_by_role?: string | null;
}

/** One row, raw SQL, bypassing every module: the database is what decides. */
async function insertReview(client: Client, row: Review = {}): Promise<string> {
  const r = {
    organization_id: ORG, athlete_id: KID_A, earlier_assessment_id: R.a1Early, newer_assessment_id: R.a1Late,
    note: 'A hard day: first session back after a week off.', reviewed_by_account_id: COACH, reviewed_by_role: 'coach',
    ...row,
  };
  const inserted = await client.query(
    `insert into ${T} (organization_id, athlete_id, earlier_assessment_id, newer_assessment_id, note,
                       reviewed_by_account_id, reviewed_by_role)
     values ($1, $2, $3, $4, $5, $6, $7) returning review_id`,
    [r.organization_id, r.athlete_id, r.earlier_assessment_id, r.newer_assessment_id, r.note,
      r.reviewed_by_account_id, r.reviewed_by_role],
  );
  return inserted.rows[0].review_id as string;
}

async function count(client: Client, where = 'true', params: unknown[] = []): Promise<number> {
  return (await client.query(`select count(*)::int as n from ${T} where ${where}`, params)).rows[0].n as number;
}

/** Every rating row, whole, so a test can show that none changed. */
async function ratings(client: Client): Promise<unknown[]> {
  return (await client.query(`select * from pilot.assessments order by organization_id, assessment_id`)).rows;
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
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = helper.applyFullSchema as typeof applyFullSchema;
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

describe('1. the shape', () => {
  test('the column list is exact, and nothing on it counts, scores or derives', async () => {
    const client = await seededDatabase('srr_shape');
    try {
      const columns = await client.query(
        `select column_name from information_schema.columns
         where table_schema = 'pilot' and table_name = 'skill_rating_pair_reviews' order by ordinal_position`,
      );
      expect(columns.rows.map((c) => c.column_name)).toEqual([
        'organization_id', 'review_id', 'athlete_id', 'earlier_assessment_id', 'newer_assessment_id',
        'note', 'reviewed_by_account_id', 'reviewed_by_role', 'reviewed_at',
      ]);
      for (const c of columns.rows) {
        // Whole words between underscores: no level, count or score is stored here.
        expect(c.column_name).not.toMatch(/(^|_)(count|counts|score|percent|percentage|total|rating|level|tally|grade|rank|weight|ratio|status|flag)(_|$)/);
      }
    } finally {
      await client.end();
    }
  });

  test('a note of at most 500 characters, or none; three roles and no other', async () => {
    const client = await seededDatabase('srr_note_role');
    try {
      await insertReview(client, { note: 'x'.repeat(500) });
      await expect(insertReview(client, { note: 'x'.repeat(501) })).rejects.toThrow(/pilot_skill_rating_pair_reviews_note_check/);
      await insertReview(client, { note: '' });
      await insertReview(client, { reviewed_by_account_id: ORG_ADMIN, reviewed_by_role: 'organization_admin' });
      await insertReview(client, { reviewed_by_account_id: GYM_ADMIN, reviewed_by_role: 'admin' });
      expect(await count(client)).toBe(4);
      // Postgres runs the BEFORE trigger ahead of CHECK and NOT NULL, so a
      // role no membership of the writer holds meets the guard first.
      for (const role of ['athlete', 'board', 'Coach', '', null]) {
        await expect(insertReview(client, { reviewed_by_role: role })).rejects.toThrow(/SKILL_RATING_REVIEW_WRITER_OF_THIS_GYM/);
      }
      // A writer who truly holds a 'parent' membership here passes the guard's
      // membership match; the role check is what refuses the row.
      await expect(insertReview(client, { reviewed_by_account_id: DEMOTED, reviewed_by_role: 'parent' }))
        .rejects.toThrow(/pilot_skill_rating_pair_reviews_role_check/);
      expect(await count(client)).toBe(4);
    } finally {
      await client.end();
    }
  });
});

describe('2. what a review names', () => {
  test('two skill ratings of one live athlete and one skill, earlier before newer; nothing else', async () => {
    const client = await seededDatabase('srr_pair');
    try {
      const refused = /SKILL_RATING_REVIEW_PAIR_OF_THIS_ATHLETE/;
      // The other way round.
      await expect(insertReview(client, { earlier_assessment_id: R.a1Late, newer_assessment_id: R.a1Early })).rejects.toThrow(refused);
      // One row twice: the guard's strict order refuses it before the
      // two_ratings check (which the runner's readiness read pins) is reached.
      await expect(insertReview(client, { earlier_assessment_id: R.a1Late, newer_assessment_id: R.a1Late })).rejects.toThrow(refused);
      // Two skills.
      await expect(insertReview(client, { earlier_assessment_id: R.a1Early, newer_assessment_id: R.a2 })).rejects.toThrow(refused);
      // Two children.
      await expect(insertReview(client, { earlier_assessment_id: R.b1, newer_assessment_id: R.a1Late })).rejects.toThrow(refused);
      // The pair is KID_A's; the row says KID_B.
      await expect(insertReview(client, { athlete_id: KID_B })).rejects.toThrow(refused);
      // Two scales.
      await expect(insertReview(client, { earlier_assessment_id: R.aOtherScale, newer_assessment_id: R.a1Late })).rejects.toThrow(refused);
      // A scheduled rating that was never administered.
      await expect(insertReview(client, { earlier_assessment_id: R.aDue, newer_assessment_id: R.a1Late })).rejects.toThrow(refused);
      // Two jump results: one athlete, one protocol, in order, but not a skill rating.
      await expect(insertReview(client, { earlier_assessment_id: R.aJump, newer_assessment_id: R.aJumpLater })).rejects.toThrow(refused);
      // Another gym's ratings, written as this gym: the guard finds no such
      // rows in this gym (foreign keys are checked after the row, so the guard
      // speaks first; the composite keys hold the same line behind it).
      await expect(insertReview(client, { earlier_assessment_id: R.other1, newer_assessment_id: R.other2 })).rejects.toThrow(refused);
      // With the guard switched off, the composite foreign keys alone refuse it.
      await client.query(`alter table ${T} disable trigger trg_skill_rating_pair_reviews_guard`);
      await expect(insertReview(client, { earlier_assessment_id: R.other1, newer_assessment_id: R.other2 }))
        .rejects.toThrow(/pilot_skill_rating_pair_reviews_(earlier|newer)_fk/);
      // And the check alone refuses one row named twice.
      await expect(insertReview(client, { earlier_assessment_id: R.a1Late, newer_assessment_id: R.a1Late }))
        .rejects.toThrow(/pilot_skill_rating_pair_reviews_two_ratings_check/);
      await client.query(`alter table ${T} enable trigger trg_skill_rating_pair_reviews_guard`);
      expect(await count(client)).toBe(0);

      // Two ratings on one day keep the order they were saved in.
      await expect(insertReview(client, { earlier_assessment_id: R.a1SameDaySecond, newer_assessment_id: R.a1SameDayFirst })).rejects.toThrow(refused);
      await insertReview(client, { earlier_assessment_id: R.a1SameDayFirst, newer_assessment_id: R.a1SameDaySecond });
      await insertReview(client);
      await insertReview(client, { athlete_id: KID_B, earlier_assessment_id: R.b1, newer_assessment_id: R.b1Late });
      // The other gym's own coach on the other gym's own pair.
      await insertReview(client, {
        organization_id: OTHER_ORG, athlete_id: OTHER_KID, earlier_assessment_id: R.other1, newer_assessment_id: R.other2,
        reviewed_by_account_id: OTHER_COACH,
      });
      expect(await count(client)).toBe(4);

      // Two ratings with no scale are never compared (= , not is-not-distinct-from).
      // Two ratings saved at the same instant keep SKREG-1's last tie-break:
      // assessment_id as text.
      const tieAt = '2026-12-15T18:00:00Z';
      for (const [id, result] of [
        ['00000000-0000-4000-8000-0000000000e1', { level: 4, skill_family_id: 'skill-01' }],
        ['00000000-0000-4000-8000-0000000000e2', { level: 2, skill_family_id: 'skill-01' }],
        ['00000000-0000-4000-8000-0000000000f1', { level: 4, scale: SCALE, skill_family_id: 'skill-01' }],
        ['00000000-0000-4000-8000-0000000000f2', { level: 2, scale: SCALE, skill_family_id: 'skill-01' }],
      ] as const) {
        await client.query(
          `insert into pilot.assessments
             (organization_id, assessment_id, athlete_id, assessor_account_id, assessment_type, result,
              protocol_id, protocol_version, administration_kind, administered_on, assessor_role, created_at)
           values ($1, $2, $3, $4, 'skill_rubric', $5, $6, 1, 'ad_hoc', '2026-12-15', 'coach', $7)`,
          [ORG, id, KID_A, COACH, JSON.stringify(result), SKILL_1, tieAt],
        );
      }
      await expect(insertReview(client, {
        earlier_assessment_id: '00000000-0000-4000-8000-0000000000e1', newer_assessment_id: '00000000-0000-4000-8000-0000000000e2',
      })).rejects.toThrow(refused);
      await expect(insertReview(client, {
        earlier_assessment_id: '00000000-0000-4000-8000-0000000000f2', newer_assessment_id: '00000000-0000-4000-8000-0000000000f1',
      })).rejects.toThrow(refused);
      await insertReview(client, {
        earlier_assessment_id: '00000000-0000-4000-8000-0000000000f1', newer_assessment_id: '00000000-0000-4000-8000-0000000000f2',
      });
      expect(await count(client)).toBe(5);

      // A soft-deleted child takes no new review.
      await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG, KID_A]);
      await expect(insertReview(client)).rejects.toThrow(refused);
    } finally {
      await client.end();
    }
  });

  test('a writer with an active membership in this gym, in the role recorded, on a live account', async () => {
    const client = await seededDatabase('srr_writer');
    try {
      const refused = /SKILL_RATING_REVIEW_WRITER_OF_THIS_GYM/;
      await expect(insertReview(client, { reviewed_by_account_id: null })).rejects.toThrow(refused);
      // A parent membership here, whatever the account's home role says.
      await expect(insertReview(client, { reviewed_by_account_id: DEMOTED })).rejects.toThrow(refused);
      // Another gym's coach.
      await expect(insertReview(client, { reviewed_by_account_id: OTHER_COACH })).rejects.toThrow(refused);
      // A role the writer does not hold here.
      await expect(insertReview(client, { reviewed_by_role: 'organization_admin' })).rejects.toThrow(refused);
      await expect(insertReview(client, { reviewed_by_account_id: ORG_ADMIN, reviewed_by_role: 'coach' })).rejects.toThrow(refused);
      // A coach who has left.
      await client.query(`update pilot.organization_memberships set active_flag = false where account_id = $1`, [LEAVER]);
      await expect(insertReview(client, { reviewed_by_account_id: LEAVER })).rejects.toThrow(refused);
      // An account switched off, or marked deleted.
      await client.query(`update pilot.accounts set active_flag = false where account_id = $1`, [ORG_ADMIN]);
      await expect(insertReview(client, { reviewed_by_account_id: ORG_ADMIN, reviewed_by_role: 'organization_admin' })).rejects.toThrow(refused);
      await client.query(`update pilot.accounts set deleted_at = now() where account_id = $1`, [GYM_ADMIN]);
      await expect(insertReview(client, { reviewed_by_account_id: GYM_ADMIN, reviewed_by_role: 'admin' })).rejects.toThrow(refused);
      // 'admin' and 'organization_admin' are matched exactly here, not as
      // aliases (roleAlias.ts): the session role is the membership's own
      // role (auth.ts selects om.role), so a writer records what it holds.
      await expect(insertReview(client, { reviewed_by_account_id: GYM_ADMIN, reviewed_by_role: 'organization_admin' }))
        .rejects.toThrow(refused);
      expect(await count(client)).toBe(0);
      await insertReview(client);
      // A coach homed in another gym, holding an active coach seat in this one
      // (the session-scoped case auth.ts admits), writes here.
      await client.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
        [OTHER_COACH, ORG],
      );
      await insertReview(client, { reviewed_by_account_id: OTHER_COACH });
      expect(await count(client)).toBe(2);
    } finally {
      await client.end();
    }
  });
});

describe('3. append-only, and no rating changes', () => {
  test('a changed mind is a new row; nothing is edited or deleted by hand; the time is the database\'s', async () => {
    const client = await seededDatabase('srr_append');
    try {
      const first = await insertReview(client, { note: 'A hard day.' });
      const second = await insertReview(client, { note: 'Watched the film: a real change; we work on it.' });
      expect((await client.query(`select note from ${T} order by note`)).rows.map((r) => r.note))
        .toEqual(['A hard day.', 'Watched the film: a real change; we work on it.']);
      expect(first).not.toBe(second);
      const ratingsBefore = await ratings(client);

      await expect(client.query(`update ${T} set note = 'rewritten' where review_id = $1`, [first])).rejects.toThrow(/SKILL_RATING_REVIEW_IS_FIXED/);
      await expect(client.query(`update ${T} set reviewed_by_account_id = null where review_id = $1`, [first])).rejects.toThrow(/SKILL_RATING_REVIEW_IS_FIXED/);
      await expect(client.query(`update ${T} set reviewed_at = now() - interval '1 day' where review_id = $1`, [first])).rejects.toThrow(/SKILL_RATING_REVIEW_IS_FIXED/);
      await expect(client.query(`delete from ${T} where review_id = $1`, [first])).rejects.toThrow(/SKILL_RATING_REVIEW_IS_NOT_DELETED/);
      expect(await count(client)).toBe(2);
      expect(await ratings(client)).toEqual(ratingsBefore);

      // A reviewed_at the writer supplies is replaced by the database's own.
      const backdated = await client.query(
        `insert into ${T} (organization_id, athlete_id, earlier_assessment_id, newer_assessment_id,
                           reviewed_by_account_id, reviewed_by_role, reviewed_at)
         values ($1, $2, $3, $4, $5, 'coach', '2001-01-01') returning reviewed_at`,
        [ORG, KID_A, R.a1Early, R.a1Late, COACH],
      );
      expect(new Date(backdated.rows[0].reviewed_at).getFullYear()).toBeGreaterThan(2001);
    } finally {
      await client.end();
    }
  });

  test('from inside another trigger, only an account detach is admitted', async () => {
    const client = await seededDatabase('srr_nested');
    try {
      const id = await insertReview(client, { note: '' });
      await client.query(`create function pg_temp.srr_rewrite() returns trigger language plpgsql as $f$
        begin update pilot.skill_rating_pair_reviews set note = 'rewritten' where newer_assessment_id = new.assessment_id; return new; end $f$`);
      await client.query(`create trigger srr_rewrite_test after update on pilot.assessments
        for each row execute function pg_temp.srr_rewrite()`);
      await expect(client.query(`update pilot.assessments set updated_at = now()
        where organization_id = $1 and assessment_id = $2`, [ORG, R.a1Late])).rejects.toThrow(/SKILL_RATING_REVIEW_IS_FIXED/);
      await client.query(`drop trigger srr_rewrite_test on pilot.assessments`);
      // Nor may a nested write hand the review to another live account.
      await client.query(`create function pg_temp.srr_reassign() returns trigger language plpgsql as $f$
        begin update pilot.skill_rating_pair_reviews set reviewed_by_account_id = 'acct-srr-org-admin' where newer_assessment_id = new.assessment_id; return new; end $f$`);
      await client.query(`create trigger srr_reassign_test after update on pilot.assessments
        for each row execute function pg_temp.srr_reassign()`);
      await expect(client.query(`update pilot.assessments set updated_at = now()
        where organization_id = $1 and assessment_id = $2`, [ORG, R.a1Late])).rejects.toThrow(/SKILL_RATING_REVIEW_IS_FIXED/);
      await client.query(`drop trigger srr_reassign_test on pilot.assessments`);
      expect((await client.query(`select note, reviewed_by_account_id from ${T} where review_id = $1`, [id])).rows)
        .toEqual([{ note: '', reviewed_by_account_id: COACH }]);
    } finally {
      await client.end();
    }
  });

  test('writing reviews, and every refused write, leaves every rating row exactly as it was', async () => {
    const client = await seededDatabase('srr_ratings_untouched');
    try {
      const before = await ratings(client);
      await insertReview(client);
      await insertReview(client, { note: 'A different standard: new coach on the pads.' });
      await expect(insertReview(client, { earlier_assessment_id: R.a1Late, newer_assessment_id: R.a1Early })).rejects.toThrow();
      await expect(insertReview(client, { reviewed_by_account_id: DEMOTED })).rejects.toThrow();
      expect(await ratings(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });
});

describe('4. what removes a row, and what does not', () => {
  test('either rating going takes the reviews that name it, and no others', async () => {
    const client = await seededDatabase('srr_cascade');
    try {
      await insertReview(client);
      await insertReview(client, { earlier_assessment_id: R.a1SameDayFirst, newer_assessment_id: R.a1SameDaySecond });
      await insertReview(client, { athlete_id: KID_B, earlier_assessment_id: R.b1, newer_assessment_id: R.b1Late });
      await client.query(`delete from pilot.assessments where organization_id = $1 and assessment_id = $2`, [ORG, R.a1Early]);
      expect(await count(client, 'earlier_assessment_id = $1', [R.a1Early])).toBe(0);
      expect(await count(client)).toBe(2);
      await client.query(`delete from pilot.assessments where organization_id = $1 and assessment_id = $2`, [ORG, R.a1SameDaySecond]);
      expect(await count(client, 'newer_assessment_id = $1', [R.a1SameDaySecond])).toBe(0);
      expect((await client.query(`select athlete_id from ${T}`)).rows).toEqual([{ athlete_id: KID_B }]);
    } finally {
      await client.end();
    }
  });

  /* The retention purge (scripts/pilot-cleanup-deleted-data.mjs) removes a
     child with a bare per-athlete delete and relies on cascades. A row here
     that held it back would keep a soft-deleted minor's record past its
     retention date. */
  test('the retention purge takes one child\'s reviews and leaves the other child\'s', async () => {
    const client = await seededDatabase('srr_purge');
    try {
      await insertReview(client);
      await insertReview(client, { athlete_id: KID_B, earlier_assessment_id: R.b1, newer_assessment_id: R.b1Late });
      await client.query(`update pilot.athletes set deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`, [ORG, KID_A]);
      // The statement the purge runs per athlete (pilot-cleanup-deleted-data.mjs, purge loop).
      const purged = await client.query(
        'delete from pilot.athletes where organization_id = $1 and athlete_id = $2 returning athlete_id',
        [ORG, KID_A],
      );
      expect(purged.rows.map((r) => r.athlete_id)).toEqual([KID_A]);
      expect((await client.query(`select athlete_id from ${T}`)).rows).toEqual([{ athlete_id: KID_B }]);
    } finally {
      await client.end();
    }
  });

  test('deleting the recording account detaches it and keeps the words and the role', async () => {
    const client = await seededDatabase('srr_account');
    try {
      const id = await insertReview(client, { reviewed_by_account_id: LEAVER, note: 'Kept it.' });
      await client.query(`delete from pilot.organization_memberships where account_id = $1`, [LEAVER]);
      await client.query(`delete from pilot.accounts where account_id = $1`, [LEAVER]);
      expect((await client.query(`select reviewed_by_account_id, reviewed_by_role, note from ${T} where review_id = $1`, [id])).rows)
        .toEqual([{ reviewed_by_account_id: null, reviewed_by_role: 'coach', note: 'Kept it.' }]);
    } finally {
      await client.end();
    }
  });
});

describe('5. the runner', () => {
  test('re-applies as a no-op on the full schema, under a caller search_path too', async () => {
    const client = await seededDatabase('srr_reapply');
    try {
      await insertReview(client);
      const rows = async () => (await client.query(`select * from ${T} order by review_id`)).rows;
      const before = await rows();
      await client.query('set search_path = pilot, public');
      try {
        await (await runner()).applyMigrationTransaction(client, migrationSql);
        expect((await client.query('show search_path')).rows[0].search_path).toBe('pilot, public');
      } finally {
        await client.query('reset search_path');
      }
      expect(await rows()).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('refuses a database where the assessment-protocols migration never ran', async () => {
    const bare = await emptyDatabase('srr_base_only');
    try {
      await bare.query(baseSchemaSql);
      await expect((await runner()).applyMigrationTransaction(bare, migrationSql)).rejects.toThrow(/SKILL_RATING_PAIR_REVIEWS_NOT_READY/);
      expect((await bare.query(`select to_regclass('${T}') as t`)).rows[0].t).toBeNull();
    } finally {
      await bare.end();
    }
  });

  test('refuses a table that is not the one it builds', async () => {
    const client = await seededDatabase('srr_tamper');
    try {
      const apply = async (sql: string) => (await runner()).applyMigrationTransaction(client, sql);
      await apply('select 1');
      await client.query(`alter table ${T} disable trigger trg_skill_rating_pair_reviews_guard`);
      await expect(apply('select 1')).rejects.toThrow(/SKILL_RATING_PAIR_REVIEWS_NOT_READY:.*trigger_ready/);
      await client.query(`alter table ${T} enable trigger trg_skill_rating_pair_reviews_guard`);
      await client.query(`drop index pilot.idx_skill_rating_pair_reviews_by_newer`);
      await expect(apply('select 1')).rejects.toThrow(/SKILL_RATING_PAIR_REVIEWS_NOT_READY:.*indexes_ready/);
      await apply(migrationSql);
      await client.query(`alter table ${T} drop constraint pilot_skill_rating_pair_reviews_note_check`);
      await expect(apply(migrationSql)).rejects.toThrow(/SKILL_RATING_PAIR_REVIEWS_NOT_READY:.*constraints_ready/);
      await client.query(`alter table ${T} add constraint pilot_skill_rating_pair_reviews_note_check check (char_length(note) <= 5000)`);
      await expect(apply(migrationSql)).rejects.toThrow(/SKILL_RATING_PAIR_REVIEWS_NOT_READY:.*constraints_ready/);
      await client.query(`alter table ${T} drop constraint pilot_skill_rating_pair_reviews_note_check`);
      await client.query(`alter table ${T} add constraint pilot_skill_rating_pair_reviews_note_check check (char_length(note) <= 500)`);
      // An account removal that cascades instead of setting null would let a purge take a coach's words.
      await client.query(`alter table ${T} drop constraint pilot_skill_rating_pair_reviews_reviewed_by_fk`);
      await client.query(`alter table ${T} add constraint pilot_skill_rating_pair_reviews_reviewed_by_fk
        foreign key (reviewed_by_account_id) references pilot.accounts(account_id) on delete cascade`);
      await expect(apply(migrationSql)).rejects.toThrow(/SKILL_RATING_PAIR_REVIEWS_NOT_READY:.*constraints_ready/);
      await client.query(`alter table ${T} drop constraint pilot_skill_rating_pair_reviews_reviewed_by_fk`);
      await client.query(`alter table ${T} add constraint pilot_skill_rating_pair_reviews_reviewed_by_fk
        foreign key (reviewed_by_account_id) references pilot.accounts(account_id) on delete set null`);
      await apply('select 1');
      await client.query(`create or replace function pilot.skill_rating_pair_reviews_guard() returns trigger language plpgsql as $f$ begin return new; end $f$`);
      await expect(apply('select 1')).rejects.toThrow(/SKILL_RATING_PAIR_REVIEWS_NOT_READY:.*guard_ready/);
    } finally {
      await client.end();
    }
  });
});

/*
  SKREG-2b (plan section 5, item 7): the module on a real database. Every pair
  SKREG-1's listSkillRatingsWentBack returns can be marked through
  recordSkillRatingPairReview -- so the guard admits each pair SKREG-1 shows --
  by each of the three staff roles; what is not shown, or not this gym's
  staff, is refused; no rating changes.
*/
describe('6. the module, on the pairs SKREG-1 shows (SKREG-2b)', () => {
  const SKILL_3 = 'ppbf-skill-rating-skill-03';
  const S3 = {
    coachFirst: '00000000-0000-4000-8000-0000000000e1', // KID_A skill 3, COACH 4, 1 Nov
    admin: '00000000-0000-4000-8000-0000000000e2', // KID_A skill 3, ORG_ADMIN 3, 5 Nov
    coachLate: '00000000-0000-4000-8000-0000000000e3', // KID_A skill 3, COACH 2, 1 Dec
  };

  async function addRating(client: Client, id: string, kid: string, protocolId: string, on: string, level: number, rater: string, role: string) {
    await client.query(
      `insert into pilot.assessments
         (organization_id, assessment_id, athlete_id, assessor_account_id, assessment_type, result,
          protocol_id, protocol_version, administration_kind, administered_on, assessor_role, created_at)
       values ($1, $2, $3, $4, 'skill_rubric', $5, $6, 1, 'ad_hoc', $7, $8, $9)`,
      [ORG, id, kid, rater, JSON.stringify({ level, scale: SCALE, skill_family_id: protocolId.slice('ppbf-skill-rating-'.length) }),
        protocolId, on, role, `${on}T18:00:00Z`],
    );
  }

  async function moduleDatabase(name: string): Promise<Client> {
    const client = await seededDatabase(name);
    await client.query(
      `insert into pilot.assessment_protocols
         (organization_id, protocol_id, protocol_version, name, measure_kind, quality_measured, protocol_summary)
       values ($1, $2, 1, 'Skill three', 'skill_rubric', 'test', 'test')`,
      [ORG, SKILL_3],
    );
    await addRating(client, S3.coachFirst, KID_A, SKILL_3, '2026-11-01', 4, COACH, 'coach');
    await addRating(client, S3.admin, KID_A, SKILL_3, '2026-11-05', 3, ORG_ADMIN, 'organization_admin');
    await addRating(client, S3.coachLate, KID_A, SKILL_3, '2026-12-01', 2, COACH, 'coach');
    mockActiveClient = client;
    return client;
  }

  afterEach(() => {
    mockActiveClient = null;
  });

  test('every pair shown can be marked by a coach, an organization admin and a gym admin; marks read back per pair; no rating changes', async () => {
    const client = await moduleDatabase('srr_module_every_pair');
    try {
      const before = await ratings(client);
      const shown = {
        [KID_A]: await listSkillRatingsWentBack(ORG, KID_A, COACH),
        [KID_B]: await listSkillRatingsWentBack(ORG, KID_B, COACH),
      };
      // Same-instant order, "the rating before" and "the same rater's own before" are all here.
      expect(shown[KID_A].map((p) => [p.skill_family_id, p.compared_with, p.earlier.assessment_id, p.newer.assessment_id])).toEqual([
        ['SKILL-01', 'rating_before', R.a1SameDayFirst, R.a1SameDaySecond],
        ['SKILL-03', 'rating_before', S3.admin, S3.coachLate],
        ['SKILL-03', 'same_rater_before', S3.coachFirst, S3.coachLate],
      ]);
      expect(shown[KID_B].map((p) => [p.earlier.assessment_id, p.newer.assessment_id])).toEqual([[R.b1, R.b1Late]]);

      const writers = [
        { organizationId: ORG, accountId: COACH, role: 'coach' },
        { organizationId: ORG, accountId: ORG_ADMIN, role: 'organization_admin' },
        { organizationId: ORG, accountId: GYM_ADMIN, role: 'admin' },
      ];
      for (const kid of [KID_A, KID_B] as const) {
        for (const p of shown[kid]) {
          for (const writer of writers) {
            await recordSkillRatingPairReview(writer, {
              athleteId: kid, earlierAssessmentId: p.earlier.assessment_id, newerAssessmentId: p.newer.assessment_id,
              note: ` ${writer.role} on ${p.skill_family_id} ${p.compared_with} `,
            });
          }
        }
      }
      expect(await count(client)).toBe(4 * 3);

      const read = await listSkillRatingPairReviews(ORG, KID_A, shown[KID_A], COACH);
      expect(read).toHaveLength(3);
      for (const p of read) {
        expect(p.reviews.map((r) => r.note).sort()).toEqual(
          writers.map((w) => `${w.role} on ${p.skill_family_id} ${p.compared_with}`).sort());
        expect(p.reviews.filter((r) => r.reviewed_by_you).map((r) => r.reviewed_by)).toEqual(['you']);
        // Newest first, stamped by the database.
        const times = p.reviews.map((r) => r.reviewed_at);
        expect([...times].sort().reverse()).toEqual(times);
      }
      // Another child's marks are not this child's; another gym reads none of these, even with the ids.
      expect((await listSkillRatingPairReviews(ORG, KID_B, shown[KID_B], COACH))[0].reviews).toHaveLength(3);
      for (const p of await listSkillRatingPairReviews(OTHER_ORG, KID_A, shown[KID_A], OTHER_COACH)) expect(p.reviews).toEqual([]);
      const text = JSON.stringify(read);
      for (const account of [COACH, ORG_ADMIN, GYM_ADMIN]) expect(text).not.toContain(account);

      expect(await ratings(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('who reviewed: a name only while the reviewer holds an active seat here, else a role word', async () => {
    const client = await moduleDatabase('srr_module_names');
    try {
      // Fake logins that read as names, so a dropped active-seat check would show.
      for (const [account, email] of [[ORG_ADMIN, 'pat.office@example.test'], [LEAVER, 'lee.leaver@example.test'],
        [OTHER_COACH, 'oz.other@example.test']] as const) {
        await client.query('update pilot.accounts set login_email = $2 where account_id = $1', [account, email]);
      }
      // Another gym's coach with a coach seat here too.
      await client.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
        [OTHER_COACH, ORG],
      );
      const [shown] = await listSkillRatingsWentBack(ORG, KID_A, COACH);
      for (const writer of [
        { accountId: ORG_ADMIN, role: 'organization_admin' }, { accountId: LEAVER, role: 'coach' }, { accountId: OTHER_COACH, role: 'coach' },
      ]) {
        await recordSkillRatingPairReview({ organizationId: ORG, ...writer }, {
          athleteId: KID_A, earlierAssessmentId: shown.earlier.assessment_id, newerAssessmentId: shown.newer.assessment_id, note: writer.accountId,
        });
      }
      const who = async () => Object.fromEntries((await listSkillRatingPairReviews(ORG, KID_A, [shown], COACH))[0].reviews
        .map((r) => [r.note, r.reviewed_by]));
      expect(await who()).toEqual({ [ORG_ADMIN]: 'Pat Office', [LEAVER]: 'Lee Leaver', [OTHER_COACH]: 'Oz Other' });

      // The leaver (homed here) and the visiting coach lose their seats here: both read as a role word.
      await client.query(
        `update pilot.organization_memberships set active_flag = false where organization_id = $1 and account_id = any($2::text[])`,
        [ORG, [LEAVER, OTHER_COACH]],
      );
      expect(await who()).toEqual({ [ORG_ADMIN]: 'Pat Office', [LEAVER]: 'a coach', [OTHER_COACH]: 'a coach' });
    } finally {
      await client.end();
    }
  });

  test('refused: a pair not shown now, another gym\'s coach, a seat in another role; a replaced pair keeps its marks unseen; no table is a 503', async () => {
    const client = await moduleDatabase('srr_module_refused');
    try {
      const before = await ratings(client);
      const mark = (writer: { accountId: string; role: string }, earlier: string, newer: string) =>
        recordSkillRatingPairReview({ organizationId: ORG, ...writer }, {
          athleteId: KID_A, earlierAssessmentId: earlier, newerAssessmentId: newer, note: '',
        });
      const coach = { accountId: COACH, role: 'coach' };

      // A valid pair for the table, but not one SKREG-1 shows now: 409, nothing written.
      await expect(mark(coach, R.a1Early, R.a1Late)).rejects.toMatchObject({ status: 409 });
      // Another gym's coach, a coach-at-home whose seat here is 'parent', a gym admin claiming the other admin role.
      await expect(mark({ accountId: OTHER_COACH, role: 'coach' }, R.a1SameDayFirst, R.a1SameDaySecond))
        .rejects.toMatchObject({ status: 403, code: 'SKILL_RATING_REVIEW_WRITER' });
      await expect(mark({ accountId: DEMOTED, role: 'coach' }, R.a1SameDayFirst, R.a1SameDaySecond))
        .rejects.toMatchObject({ status: 403, code: 'SKILL_RATING_REVIEW_WRITER' });
      await expect(mark({ accountId: GYM_ADMIN, role: 'organization_admin' }, R.a1SameDayFirst, R.a1SameDaySecond))
        .rejects.toMatchObject({ status: 403, code: 'SKILL_RATING_REVIEW_WRITER' });
      expect(await count(client)).toBe(0);

      // A mark, then a newer, higher rating: the pair is no longer shown, its mark stays stored and unseen.
      await mark(coach, R.a1SameDayFirst, R.a1SameDaySecond);
      await addRating(client, '00000000-0000-4000-8000-0000000000e4', KID_A, SKILL_1, '2026-12-11', 5, COACH, 'coach');
      const now = await listSkillRatingsWentBack(ORG, KID_A, COACH);
      expect(now.map((p) => p.skill_family_id)).toEqual(['SKILL-03', 'SKILL-03']);
      expect((await listSkillRatingPairReviews(ORG, KID_A, now, COACH)).flatMap((p) => p.reviews)).toEqual([]);
      expect(await count(client)).toBe(1);
      await expect(mark(coach, R.a1SameDayFirst, R.a1SameDaySecond)).rejects.toMatchObject({ status: 409 });

      const withNewRating = await ratings(client);
      expect(withNewRating).toHaveLength(before.length + 1);
      expect(withNewRating).toEqual(expect.arrayContaining(before as never[]));

      // Before the migration is applied somewhere: the read fails (the route keeps the pairs), the write is a 503.
      await client.query(`drop table ${T}`);
      await expect(listSkillRatingPairReviews(ORG, KID_A, now, COACH)).rejects.toMatchObject({ code: '42P01' });
      await expect(mark(coach, now[0].earlier.assessment_id, now[0].newer.assessment_id))
        .rejects.toMatchObject({ status: 503, code: 'SKILL_RATING_REVIEWS_UNAVAILABLE' });
      expect(await ratings(client)).toEqual(withNewRating);
    } finally {
      await client.end();
    }
  });
});
