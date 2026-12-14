// Real PostgreSQL-backed test for assessmentResults.ts (map items 7-8: jump
// test and coach skill ratings) against the assessment-protocols migration.
//
// What only a real database can prove:
// 1. ensurePpbfAssessmentProtocols creates the gym's protocol rows, is
//    idempotent, and never overwrites a row that already exists.
// 2. A jump result and a sheet of skill ratings land on pilot.assessments
//    with the protocol foreign key satisfied, and a bad rating sheet writes
//    nothing at all.
// 3. History is ONE athlete's own record: another athlete's rows, another
//    organization's rows and a soft-deleted athlete's rows never appear, and
//    a soft-deleted athlete cannot be written to.
// 4. SKREG-1 (skillRatingWentBack.ts): the "lower than an earlier rating"
//    read orders by date then save time, compares the newest with the rating
//    before it and with its rater's own previous one, ignores another scale,
//    another athlete, another organization and a soft-deleted athlete, hands
//    back no account id, and writes nothing. Staff names are stubbed here;
//    who getStaffDisplayName names is coachDisplayName.pg.test.ts's to prove.
// 5. ATHL-1: a timed-test save (10-m sprint, 505 per turning foot, 4 x 10 m
//    shuttle) lands through the jumps' insert, whole or not at all, reads back
//    as kind 'timed' without changing any jump or rating entry, and is bound to
//    the writer's organization and a live athlete.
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
}));

// The name lookup itself is not this suite's subject (see 4 above), and its
// tables are not in this schema: the stub names anyone it is asked about, so
// the test proves WHO is asked -- only a rater with an active membership here.
jest.mock('./achievements', () => ({ getStaffDisplayName: jest.fn(async () => 'Named coach') }));

import { listSkillRatingsWentBack } from './skillRatingWentBack';
import {
  PPBF_ASSESSMENT_PROTOCOLS,
  ensurePpbfAssessmentProtocols,
  listAthleteAssessmentHistory,
  recordJumpResult,
  recordSkillRatings,
  recordTimedTestResult,
  skillRubricProtocolId,
} from './assessmentResults';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-assessment-results-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_assessment_protocols_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-assessment-protocols-migration.mjs',
);

const ORG_A = 'org-assessres-a';
const ORG_B = 'org-assessres-b';
const COACH_A = 'acct-assessres-coach-a';
const COACH_B = 'acct-assessres-coach-b';
const ATHLETE_A = 'athlete-assessres-a';
const ATHLETE_A2 = 'athlete-assessres-a2';
const ATHLETE_DELETED = 'athlete-assessres-deleted';
const ATHLETE_B = 'athlete-assessres-b';
const TODAY = '2026-10-04';
const WRITER_A = { organizationId: ORG_A, accountId: COACH_A, role: 'coach' };
const WRITER_B = { organizationId: ORG_B, accountId: COACH_B, role: 'coach' };

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let baseSchemaSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;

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

async function insertAthlete(client: Client, org: string, athleteId: string, coach: string): Promise<void> {
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
        coach_id, created_at, updated_at)
     values ($1,$2,$2,'2010-01-01','120lb','active','Contact',true,$3,now(),now())`,
    [org, athleteId, coach],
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
  await client.query(baseSchemaSql);
  await applyMigrationTransaction(client, migrationSql);
  // athletes.deleted_at is owned by the data-retention migration; added here
  // in that migration's own words so the soft-delete predicate is exercised.
  await client.query('alter table pilot.athletes add column if not exists deleted_at timestamptz null');

  for (const [org, coach] of [[ORG_A, COACH_A], [ORG_B, COACH_B]]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [coach, org],
    );
  }
  await insertAthlete(client, ORG_A, ATHLETE_A, COACH_A);
  await insertAthlete(client, ORG_A, ATHLETE_A2, COACH_A);
  await insertAthlete(client, ORG_A, ATHLETE_DELETED, COACH_A);
  await insertAthlete(client, ORG_B, ATHLETE_B, COACH_B);

  activeClient = client;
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
});

describe('assessment results against real Postgres', () => {
  let client: Client;

  beforeAll(async () => {
    client = await freshDatabase('ppbf_test_assessres');
  });

  afterAll(async () => {
    activeClient = null;
    await client.end();
  });

  test('ensure creates all the gym\'s protocols for the org only, is idempotent, and never overwrites', async () => {
    await ensurePpbfAssessmentProtocols(ORG_A);
    await client.query(
      `update pilot.assessment_protocols set protocol_summary = 'coach edited'
       where organization_id = $1 and protocol_id = 'ppbf-jump-cmj-height'`,
      [ORG_A],
    );
    await ensurePpbfAssessmentProtocols(ORG_A);

    const rows = await client.query(
      `select organization_id, protocol_id, measure_kind, protocol_summary, reliability_status,
              minimal_detectable_change, retest_interval_days
       from pilot.assessment_protocols order by protocol_id`,
    );
    expect(rows.rows).toHaveLength(PPBF_ASSESSMENT_PROTOCOLS.length);
    // Two jumps, the 20-m shuttle (OD-2026-10-17-026), the three ATHL-1 timed tests and twelve skill families.
    expect(PPBF_ASSESSMENT_PROTOCOLS).toHaveLength(18);
    expect(rows.rows.every((r) => r.organization_id === ORG_A)).toBe(true);
    expect(rows.rows.filter((r) => r.measure_kind === 'physical_test')).toHaveLength(6);
    expect(rows.rows.filter((r) => r.measure_kind === 'skill_rubric')).toHaveLength(12);
    expect(rows.rows.find((r) => r.protocol_id === 'ppbf-jump-cmj-height')?.protocol_summary).toBe('coach edited');
    // No invented measurement properties.
    for (const r of rows.rows) {
      expect(r.reliability_status).toBe('UNVALIDATED - PPBF MUST ESTABLISH');
      expect(r.minimal_detectable_change).toBeNull();
      expect(r.retest_interval_days).toBeNull();
    }

    await ensurePpbfAssessmentProtocols(ORG_B);
  });

  test('a jump result is stored against its protocol and read back', async () => {
    const entry = await recordJumpResult(WRITER_A, {
      athleteId: ATHLETE_A,
      protocolId: 'ppbf-jump-cmj-height',
      valueCm: 41.27,
      administeredOn: '2026-10-01',
      note: 'My Jump app',
      today: TODAY,
    });
    expect(entry).toMatchObject({
      kind: 'jump',
      protocol_id: 'ppbf-jump-cmj-height',
      administered_on: '2026-10-01',
      value: 41.3,
      assessor_role: 'coach',
      note: 'My Jump app',
    });

    const broad = await recordJumpResult(WRITER_A, {
      athleteId: ATHLETE_A,
      protocolId: 'ppbf-jump-broad-distance',
      valueCm: 198,
      today: TODAY,
    });
    expect(broad.administered_on).toBe(TODAY);
  });

  test('a rating sheet writes one row per family in one statement; a bad sheet writes nothing', async () => {
    const entries = await recordSkillRatings(WRITER_A, {
      athleteId: ATHLETE_A,
      ratings: [
        { skill_family_id: 'SKILL-01', level: 3 },
        { skill_family_id: 'SKILL-02', level: 4 },
      ],
      administeredOn: '2026-10-02',
      today: TODAY,
    });
    expect(entries).toHaveLength(2);
    expect(entries.map((e) => [e.skill_family_id, e.value, e.protocol_id])).toEqual(
      expect.arrayContaining([
        ['SKILL-01', 3, skillRubricProtocolId('SKILL-01')],
        ['SKILL-02', 4, skillRubricProtocolId('SKILL-02')],
      ]),
    );

    const before = await client.query('select count(*)::int as n from pilot.assessments');
    await expect(
      recordSkillRatings(WRITER_A, {
        athleteId: ATHLETE_A,
        ratings: [{ skill_family_id: 'SKILL-03', level: 2 }, { skill_family_id: 'SKILL-04', level: 6 }],
        today: TODAY,
      }),
    ).rejects.toThrow(/whole number from 1 to 5/);
    await expect(
      recordSkillRatings(WRITER_A, {
        athleteId: ATHLETE_A,
        ratings: [{ skill_family_id: 'SKILL-03', level: 2 }, { skill_family_id: 'SKILL-03', level: 3 }],
        today: TODAY,
      }),
    ).rejects.toThrow(/once per entry/);
    const after = await client.query('select count(*)::int as n from pilot.assessments');
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  test('validation refuses future dates, unknown protocols and implausible values', async () => {
    await expect(recordJumpResult(WRITER_A, {
      athleteId: ATHLETE_A, protocolId: 'ppbf-jump-cmj-height', valueCm: 40, administeredOn: '2026-10-05', today: TODAY,
    })).rejects.toThrow(/future/);
    await expect(recordJumpResult(WRITER_A, {
      athleteId: ATHLETE_A, protocolId: 'imtp', valueCm: 40, today: TODAY,
    })).rejects.toThrow(/countermovement jump or the broad jump/);
    await expect(recordJumpResult(WRITER_A, {
      athleteId: ATHLETE_A, protocolId: 'ppbf-jump-cmj-height', valueCm: 4100, today: TODAY,
    })).rejects.toThrow(/centimetres/);
    // Date.parse would roll these over; they must be a 400, not a database 500.
    for (const bad of ['2026-02-31', '2026-04-31', '0000-01-01']) {
      await expect(recordJumpResult(WRITER_A, {
        athleteId: ATHLETE_A, protocolId: 'ppbf-jump-cmj-height', valueCm: 40, administeredOn: bad, today: TODAY,
      })).rejects.toThrow(/must be a date/);
    }
    // Rounded before the bounds, so a value that rounds to 0 or 500 is refused.
    for (const bad of [0.04, 499.96]) {
      await expect(recordJumpResult(WRITER_A, {
        athleteId: ATHLETE_A, protocolId: 'ppbf-jump-cmj-height', valueCm: bad, today: TODAY,
      })).rejects.toThrow(/centimetres/);
    }
  });

  test('history is the one athlete\'s own record, newest first', async () => {
    await recordJumpResult(WRITER_A, { athleteId: ATHLETE_A2, protocolId: 'ppbf-jump-cmj-height', valueCm: 30, today: TODAY });
    await recordJumpResult(WRITER_B, { athleteId: ATHLETE_B, protocolId: 'ppbf-jump-cmj-height', valueCm: 50, today: TODAY });

    const { entries: history, truncated } = await listAthleteAssessmentHistory(ORG_A, ATHLETE_A);
    expect(truncated).toBe(false);
    expect(history).toHaveLength(4);
    expect(history.map((h) => h.administered_on)).toEqual([TODAY, '2026-10-02', '2026-10-02', '2026-10-01']);
    expect(history.some((h) => h.value === 30 || h.value === 50)).toBe(false);

    // Same athlete id asked of the wrong organization returns nothing.
    expect(await listAthleteAssessmentHistory(ORG_B, ATHLETE_A)).toEqual({ entries: [], truncated: false });
  });

  test('a soft-deleted athlete is neither written to nor read', async () => {
    await recordJumpResult(WRITER_A, { athleteId: ATHLETE_DELETED, protocolId: 'ppbf-jump-cmj-height', valueCm: 33, today: TODAY });
    await client.query(
      'update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2',
      [ORG_A, ATHLETE_DELETED],
    );

    expect(await listAthleteAssessmentHistory(ORG_A, ATHLETE_DELETED)).toEqual({ entries: [], truncated: false });
    await expect(recordJumpResult(WRITER_A, {
      athleteId: ATHLETE_DELETED, protocolId: 'ppbf-jump-cmj-height', valueCm: 34, today: TODAY,
    })).rejects.toThrow(/^Forbidden/);
    await expect(recordSkillRatings(WRITER_A, {
      athleteId: ATHLETE_DELETED, ratings: [{ skill_family_id: 'SKILL-01', level: 2 }], today: TODAY,
    })).rejects.toThrow(/^Forbidden/);
  });

  test('a writer cannot place a row in another organization\'s athlete', async () => {
    await expect(recordJumpResult(WRITER_A, {
      athleteId: ATHLETE_B, protocolId: 'ppbf-jump-cmj-height', valueCm: 34, today: TODAY,
    })).rejects.toThrow(/^Forbidden/);
  });
  test('SKREG-1: a newest skill rating lower than an earlier one is read, and nothing else is', async () => {
    const COACH_A2 = 'acct-assessres-coach-a2';
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [COACH_A2, ORG_A],
    );
    const WRITER_A2 = { organizationId: ORG_A, accountId: COACH_A2, role: 'coach' };
    // Coach A2 is an active member here; coach A (the viewer) has no membership row.
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
      [COACH_A2, ORG_A],
    );
    const rate = (writer: typeof WRITER_A, athleteId: string, family: string, level: number, on: string) =>
      recordSkillRatings(writer, { athleteId, ratings: [{ skill_family_id: family, level }], administeredOn: on, today: TODAY });

    // SKILL-01 has one rating (3, from the sheet test above): nothing to compare.
    // SKILL-02: coach A rated 4 on 10-02 (sheet test above); coach A2 now 2.
    await rate(WRITER_A2, ATHLETE_A, 'SKILL-02', 2, '2026-10-03');
    // SKILL-03: three ratings on ONE day, saved 2, 4, 1: save time orders them.
    await rate(WRITER_A, ATHLETE_A, 'SKILL-03', 2, '2026-10-03');
    await rate(WRITER_A, ATHLETE_A, 'SKILL-03', 4, '2026-10-03');
    await rate(WRITER_A, ATHLETE_A, 'SKILL-03', 1, '2026-10-03');
    // SKILL-04: A 5, then A2 2, then A 3: up from A2, down from A's own 5.
    await rate(WRITER_A, ATHLETE_A, 'SKILL-04', 5, '2026-10-01');
    await rate(WRITER_A2, ATHLETE_A, 'SKILL-04', 2, '2026-10-02');
    await rate(WRITER_A, ATHLETE_A, 'SKILL-04', 3, '2026-10-03');
    // SKILL-05: 3 then 4 on the scale, then a 1 on ANOTHER scale, never compared.
    await rate(WRITER_A, ATHLETE_A, 'SKILL-05', 3, '2026-10-01');
    await rate(WRITER_A, ATHLETE_A, 'SKILL-05', 4, '2026-10-02');
    await client.query(
      `insert into pilot.assessments
         (organization_id, assessment_id, athlete_id, assessor_account_id, assessment_type, result,
          protocol_id, protocol_version, administration_kind, administered_on, assessor_role)
       values ($1, gen_random_uuid(), $2, $3, 'skill_rubric',
               jsonb_build_object('level', 1, 'scale', 'some-other-scale', 'skill_family_id', 'SKILL-05'),
               $4, 1, 'ad_hoc', '2026-10-03', 'coach')`,
      [ORG_A, ATHLETE_A, COACH_A, skillRubricProtocolId('SKILL-05')],
    );
    // SKILL-06: another athlete's 5 never stands before this athlete's 2.
    await rate(WRITER_A, ATHLETE_A2, 'SKILL-06', 5, '2026-10-01');
    await rate(WRITER_A, ATHLETE_A, 'SKILL-06', 2, '2026-10-02');
    // A soft-deleted athlete's 4 then 2, placed directly (the writers refuse a deleted athlete).
    for (const [level, on] of [[4, '2026-10-01'], [2, '2026-10-02']] as const) {
      await client.query(
        `insert into pilot.assessments
           (organization_id, assessment_id, athlete_id, assessor_account_id, assessment_type, result,
            protocol_id, protocol_version, administration_kind, administered_on, assessor_role)
         values ($1, gen_random_uuid(), $2, $3, 'skill_rubric',
                 jsonb_build_object('level', $4::int, 'scale', 'ppbf-skill-1-5-v1', 'skill_family_id', 'SKILL-07'),
                 $5, 1, 'ad_hoc', $6::date, 'coach')`,
        [ORG_A, ATHLETE_DELETED, COACH_A, level, skillRubricProtocolId('SKILL-07'), on],
      );
    }

    const snapshot = async () =>
      (await client.query(`select assessment_id::text, result::text, administered_on::text, conditions_note
                           from pilot.assessments order by assessment_id`)).rows;
    const before = await snapshot();

    const items = await listSkillRatingsWentBack(ORG_A, ATHLETE_A, COACH_A);
    expect(items.map((i) => [i.skill_family_id, i.compared_with, i.earlier.level, i.newer.level])).toEqual([
      ['SKILL-02', 'rating_before', 4, 2],
      ['SKILL-03', 'rating_before', 4, 1],
      ['SKILL-04', 'same_rater_before', 5, 3],
    ]);
    expect(items[0]).toEqual({
      skill_family_id: 'SKILL-02',
      skill_family_name: 'Jab System',
      compared_with: 'rating_before',
      earlier: { assessment_id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f-]{27}$/), level: 4, label: 'Applies', administered_on: '2026-10-02', rated_by: 'you', rated_by_you: true },
      newer: { assessment_id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f-]{27}$/), level: 2, label: 'Developing', administered_on: '2026-10-03', rated_by: 'Named coach', rated_by_you: false },
    });
    // Read by another account in this gym: coach A has no membership row here, so is a role word, never named.
    const asOther = await listSkillRatingsWentBack(ORG_A, ATHLETE_A, 'acct-assessres-nobody');
    expect(asOther[0].earlier.rated_by).toBe('a coach');
    // Once coach A2's membership lapses, A2 is a role word too.
    await client.query(
      `update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2`,
      [COACH_A2, ORG_A],
    );
    expect((await listSkillRatingsWentBack(ORG_A, ATHLETE_A, COACH_A))[0].newer.rated_by).toBe('a coach');
    // No account id is handed back, the viewer's included.
    const text = JSON.stringify(items);
    expect(text).not.toContain(COACH_A);
    expect(text).not.toContain(COACH_A2);

    // Another organization asking for this athlete id, and the soft-deleted athlete, read nothing.
    expect(await listSkillRatingsWentBack(ORG_B, ATHLETE_A, COACH_B)).toEqual([]);
    expect(await listSkillRatingsWentBack(ORG_A, ATHLETE_DELETED, COACH_A)).toEqual([]);
    // The other athlete has one SKILL-06 rating: nothing.
    expect(await listSkillRatingsWentBack(ORG_A, ATHLETE_A2, COACH_A)).toEqual([]);

    // Reading changed no row.
    expect(await snapshot()).toEqual(before);
  });

  test('ATHL-1: timed tests are saved whole through the jumps\' insert and read back as their own kind', async () => {
    const before = await listAthleteAssessmentHistory(ORG_A, ATHLETE_A);

    const sprint = await recordTimedTestResult(WRITER_A, {
      athleteId: ATHLETE_A, protocolId: 'ppbf-sprint-10m', method: 'stopwatch', times: [{ seconds: 2.137 }],
      administeredOn: '2026-10-03', note: 'indoor floor', today: TODAY,
    });
    expect(sprint).toEqual([expect.objectContaining({
      kind: 'timed', protocol_id: 'ppbf-sprint-10m', administered_on: '2026-10-03', value: 2.14,
      skill_family_id: null, shuttle: null, assessor_role: 'coach', note: 'indoor floor',
      timing: { method: 'stopwatch', side: 'none', best_of: 3 },
    })]);

    const turns = await recordTimedTestResult(WRITER_A, {
      athleteId: ATHLETE_A, protocolId: 'ppbf-cod-505-5m', method: 'phone_app',
      times: [{ side: 'left', seconds: 2.61 }, { side: 'right', seconds: 2.55 }], today: TODAY,
    });
    expect(turns.map((t) => [t.timing?.side, t.value]).sort()).toEqual([['left', 2.61], ['right', 2.55]]);
    const shuttle = await recordTimedTestResult(WRITER_A, {
      athleteId: ATHLETE_A, protocolId: 'ppbf-shuttle-4x10m', method: 'stopwatch', times: [{ seconds: 11.4 }], today: TODAY,
    });
    expect(shuttle[0].timing).toEqual({ method: 'stopwatch', side: 'none', best_of: 1 });

    // Stored as the family read will see it: fixed choices only in result; the note in the staff-only column.
    const stored = await client.query(
      `select result, assessment_type, administration_kind, protocol_version, conditions_note, assessor_account_id
       from pilot.assessments where organization_id = $1 and protocol_id = 'ppbf-sprint-10m'`,
      [ORG_A],
    );
    expect(stored.rows).toEqual([{
      result: { value: 2.14, unit: 's', best_of: 3, method: 'stopwatch', side: 'none' },
      assessment_type: 'physical_test', administration_kind: 'ad_hoc', protocol_version: 1,
      conditions_note: 'indoor floor', assessor_account_id: COACH_A,
    }]);

    // The earlier jump and rating entries read back exactly as before.
    const after = await listAthleteAssessmentHistory(ORG_A, ATHLETE_A);
    expect(after.entries.filter((e) => e.kind !== 'timed')).toEqual(before.entries);
    expect(after.entries.filter((e) => e.kind === 'timed')).toHaveLength(4);
    expect(after.entries.filter((e) => e.kind === 'skill_rating').every((e) => e.skill_family_id !== null)).toBe(true);
    expect(before.entries.every((e) => !('timing' in e))).toBe(true);

    // Another athlete's, another organization's and a deleted athlete's records stay apart.
    expect((await listAthleteAssessmentHistory(ORG_A, ATHLETE_A2)).entries.some((e) => e.kind === 'timed')).toBe(false);
    expect(await listAthleteAssessmentHistory(ORG_B, ATHLETE_A)).toEqual({ entries: [], truncated: false });
    const count = async () => (await client.query('select count(*)::int as n from pilot.assessments')).rows[0].n;
    const n = await count();
    await expect(recordTimedTestResult(WRITER_A, {
      athleteId: ATHLETE_B, protocolId: 'ppbf-sprint-10m', method: 'stopwatch', times: [{ seconds: 2.2 }], today: TODAY,
    })).rejects.toThrow(/^Forbidden/);
    await expect(recordTimedTestResult(WRITER_A, {
      athleteId: ATHLETE_DELETED, protocolId: 'ppbf-sprint-10m', method: 'stopwatch', times: [{ seconds: 2.2 }], today: TODAY,
    })).rejects.toThrow(/^Forbidden/);
    // A 505 save with one bad time writes neither.
    await expect(recordTimedTestResult(WRITER_A, {
      athleteId: ATHLETE_A, protocolId: 'ppbf-cod-505-5m', method: 'phone_app',
      times: [{ side: 'left', seconds: 2.6 }, { side: 'right', seconds: 31 }], today: TODAY,
    })).rejects.toThrow(/seconds/);
    expect(await count()).toBe(n);
  });
});

