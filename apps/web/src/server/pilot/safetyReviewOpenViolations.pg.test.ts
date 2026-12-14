// Real PostgreSQL-backed test for CAPS-2 9B-F1: the Safety Review asks the
// database for the OPEN compliance violations and cuts after that, so an open
// violation older than the newest 200 closed ones still shows.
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

import { COMPLIANCE_VIOLATION_OPEN_STATUSES, getOrganizationViolations } from './compliance';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-safety-review-open-violations-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const VIDEO_MIGRATION_FILE = 'pilot_slice_postgres_video_sessions_migration.sql';
const COMPLIANCE_MIGRATION_FILE = 'pilot_slice_postgres_compliance_migration.sql';

const ORG_A = 'org-caps2-violations';
const ATHLETE_A = 'athlete-caps2-a';
const COACH_A = 'acct-caps2-coach';
const RULE = 'rule-caps2';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let videoMigrationSql: string;
let complianceMigrationSql: string;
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
  await client.query(videoMigrationSql);
  await client.query(complianceMigrationSql);

  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active') on conflict do nothing`,
    [ORG_A],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $2, 'microsoft') on conflict do nothing`,
    [COACH_A, ORG_A],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'athlete', $2, 'microsoft') on conflict do nothing`,
    [ATHLETE_A, ORG_A],
  );
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
        coach_id, created_at, updated_at)
     values ($1,$2,'Athlete A','2010-01-01','120lb','active','Contact',true,$3,now(),now())
     on conflict do nothing`,
    [ORG_A, ATHLETE_A, COACH_A],
  );

  await client.query(
    `insert into pilot.compliance_rules (rule_id, organization_id, rule_name, rule_category, description, detection_logic, severity, escalation_level, active_flag)
     values ($1, $2, 'Caps2 rule', 'safety', 'd', 'l', 'high', 'coach', true)`,
    [RULE, ORG_A],
  );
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
  // athletes.deleted_at: deletion scope B makes the readers this suite drives leave a
  // deleted athlete's rows out; production has had the column since the data-retention
  // migration, and a database without it is one that never existed.
  baseSchemaSql += await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_data_retention_deletion_migration.sql'), 'utf8');
  videoMigrationSql = await fs.readFile(path.join(INFRA_DIR, VIDEO_MIGRATION_FILE), 'utf8');
  complianceMigrationSql = await fs.readFile(path.join(INFRA_DIR, COMPLIANCE_MIGRATION_FILE), 'utf8');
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


const OPEN = [...COMPLIANCE_VIOLATION_OPEN_STATUSES];

/** `count` violations of one status for one athlete, the newest `count` minutes back from `newestMinutesAgo`. */
async function insertViolations(
  client: Client,
  prefix: string,
  status: string,
  count: number,
  newestMinutesAgo: number,
  athleteId = ATHLETE_A,
): Promise<void> {
  await client.query(
    `insert into pilot.compliance_violations
       (violation_id, organization_id, rule_id, athlete_id, detected_by_account_id, violation_timestamp,
        severity, status, created_at)
     select $1 || '-' || lpad(i::text, 4, '0'), $2, $3, $4, $5, now(), 'high', $6,
            now() - (($7::int + i) * interval '1 minute')
     from generate_series(0, $8::int - 1) as i`,
    [prefix, ORG_A, RULE, athleteId, COACH_A, status, newestMinutesAgo, count],
  );
}

describe('CAPS-2 9B-F1: an open violation older than the newest 200 still shows', () => {
  test('an open violation under 205 newer closed ones is returned when the open ones are asked for', async () => {
    const client = await freshDatabase('ppbf_test_caps2_open_violations');
    try {
      await insertViolations(client, 'closed-resolved', 'resolved', 105, 1);
      await insertViolations(client, 'closed-dismissed', 'dismissed', 100, 1);
      await insertViolations(client, 'open-old', 'acknowledged', 1, 100_000);

      // What the Safety Review now asks for.
      const open = await getOrganizationViolations(ORG_A, { statuses: OPEN, limit: 201 });
      expect(open.map((row) => row.violation_id)).toEqual(['open-old-0000']);

      // Not vacuous: the newest 201 of every status is all closed, which is what
      // the old read (cut first, filter after) handed the page.
      const newestOfAny = await getOrganizationViolations(ORG_A, { limit: 201 });
      expect(newestOfAny).toHaveLength(201);
      expect(newestOfAny.every((row) => !OPEN.includes(row.status))).toBe(true);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('more than 200 open ones: the newest 201 come back, so the page can say it was cut', async () => {
    const client = await freshDatabase('ppbf_test_caps2_open_violations_cut');
    try {
      await insertViolations(client, 'open-new', 'new', 120, 1);
      await insertViolations(client, 'open-esc', 'escalated', 120, 500);
      await insertViolations(client, 'closed', 'resolved', 50, 0);

      const open = await getOrganizationViolations(ORG_A, { statuses: OPEN, limit: 201 });
      expect(open).toHaveLength(201);
      expect(open.every((row) => OPEN.includes(row.status))).toBe(true);
      // Newest first, as before.
      const stamps = open.map((row) => new Date(row.created_at).getTime());
      expect([...stamps].sort((a, b) => b - a)).toEqual(stamps);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('a deleted athlete keeps an open violation and loses a closed one, as before', async () => {
    const client = await freshDatabase('ppbf_test_caps2_open_violations_deleted');
    try {
      await client.query(
        `insert into pilot.athletes
           (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
            coach_id, created_at, updated_at)
         values ($1,'athlete-caps2-gone','Athlete Gone','2010-01-01','120lb','active','Contact',true,$2,now(),now())`,
        [ORG_A, COACH_A],
      );
      await insertViolations(client, 'gone-open', 'new', 1, 1, 'athlete-caps2-gone');
      await insertViolations(client, 'gone-closed', 'resolved', 1, 2, 'athlete-caps2-gone');
      await client.query(`update pilot.athletes set deleted_at = now() where athlete_id = 'athlete-caps2-gone'`);

      const open = await getOrganizationViolations(ORG_A, { statuses: OPEN, limit: 201 });
      expect(open.map((row) => row.violation_id)).toEqual(['gone-open-0000']);
      const all = await getOrganizationViolations(ORG_A, { limit: 201 });
      expect(all.map((row) => row.violation_id)).toEqual(['gone-open-0000']);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('the other callers\' filters are untouched: one status, one athlete, no list', async () => {
    const client = await freshDatabase('ppbf_test_caps2_open_violations_others');
    try {
      await insertViolations(client, 'a-new', 'new', 3, 1);
      await insertViolations(client, 'a-dismissed', 'dismissed', 2, 10);

      const dismissed = await getOrganizationViolations(ORG_A, { status: 'dismissed' });
      expect(dismissed).toHaveLength(2);
      const forAthlete = await getOrganizationViolations(ORG_A, { athleteId: ATHLETE_A, limit: 4 });
      expect(forAthlete).toHaveLength(4);
      const everything = await getOrganizationViolations(ORG_A, {});
      expect(everything).toHaveLength(5);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});
