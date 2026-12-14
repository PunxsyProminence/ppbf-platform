// Real PostgreSQL-backed test for the compliance register's pages
// (COMPREG-1 PR a, /admin/compliance-center).
//
// What only a real database can show:
//
// 1. created_at holds microseconds and a JavaScript date keeps milliseconds.
//    The next page starts at a position the server hands out as exact text;
//    rows filed in the same millisecond, and rows filed at the very same
//    instant, are each read once across a page edge.
// 2. A row closed between two page reads moves no other row's position, so
//    the later pages neither skip nor repeat a row.
// 3. The severity filter runs in the database, so an old critical violation
//    behind 120 newer ones is found.
// 4. Where a record came from is one true/false computed from the stored
//    jsonb; the details themselves never leave.
//
// Each case runs through the route's GET handler as written; only the session
// (requirePrincipal) is faked. Spins up the same disposable, local-only
// embedded Postgres the other migration suites use. It NEVER connects to
// production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

import { requirePrincipal } from './http';

jest.setTimeout(180_000);

const mockPrincipal = requirePrincipal as jest.Mock;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-compliance-register-paging-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_compliance_register_paging';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let seedClient: Client;
let GET: (request: NextRequest) => Promise<Response>;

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

/** One gym per case, so the cases never see each other's rows. */
async function seedGym(orgId: string): Promise<{ athleteId: string; ruleId: string; accountId: string }> {
  const accountId = `${orgId}-admin`;
  const athleteId = `${orgId}-ath`;
  const ruleId = `${orgId}-rule`;
  await seedClient.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [orgId],
  );
  await seedClient.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'organization_admin', $2, 'microsoft')`,
    [accountId, orgId],
  );
  await seedClient.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Register Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [orgId, athleteId, accountId],
  );
  await seedClient.query(
    `insert into pilot.compliance_rules
       (rule_id, organization_id, rule_name, rule_category, description, detection_logic, severity, escalation_level)
     values ($1, $2, 'Headgear worn', 'safety', 'Headgear', 'coach review', 'high', 'coach')`,
    [ruleId, orgId],
  );
  return { athleteId, ruleId, accountId };
}

interface SeedRow {
  id: string;
  createdAt: string; // exact text, microseconds kept
  status?: string;
  severity?: string;
  details?: Record<string, unknown>;
}

async function seedViolations(orgId: string, rows: SeedRow[]): Promise<void> {
  const { athleteId, ruleId, accountId } = await seedGym(orgId);
  for (const row of rows) {
    await seedClient.query(
      `insert into pilot.compliance_violations
         (violation_id, organization_id, rule_id, athlete_id, detected_by_account_id, violation_timestamp,
          severity, details, status, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6::timestamptz, $7, $8::jsonb, $9, $6::timestamptz, now())`,
      [row.id, orgId, ruleId, athleteId, accountId, row.createdAt, row.severity ?? 'high',
        JSON.stringify(row.details ?? {}), row.status ?? 'new'],
    );
  }
}

/** The instant `seconds` after a fixed base, with a microsecond part. */
function at(seconds: number, micros = 0): string {
  const base = Date.UTC(2026, 7, 1, 12, 0, 0) + seconds * 1000;
  return `${new Date(base).toISOString().slice(0, 19)}.${String(micros).padStart(6, '0')}Z`;
}

/** The order the register promises, read straight from the database. */
async function expectedOrder(orgId: string, status: string): Promise<string[]> {
  const result = await seedClient.query<{ violation_id: string }>(
    `select violation_id from pilot.compliance_violations
      where organization_id = $1 and status = $2
      order by created_at desc, violation_id desc`,
    [orgId, status],
  );
  return result.rows.map((row) => row.violation_id);
}

interface Page {
  status: number;
  items: Array<Record<string, unknown> & { violation_id: string }>;
  next_before: string | null;
}

async function read(orgId: string, query: string): Promise<Page> {
  mockPrincipal.mockResolvedValueOnce({
    accountId: `${orgId}-admin`,
    role: 'organization_admin',
    organizationId: orgId,
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'ppbf_local',
  });
  const res = await GET(new NextRequest(`http://localhost/api/pilot/compliance/violations?${query}`));
  const body = (await res.json()) as Partial<Page>;
  return { status: res.status, items: body.items ?? [], next_before: body.next_before ?? null };
}

/**
 * 130 rows in the "new" tab, with 20 dismissed rows mixed in. Positions 49-53
 * (counting from the newest, from 1) are five rows filed at one exact
 * instant, so the first page edge falls among them; positions 96-105 are ten
 * rows in one millisecond with different microseconds, so the second edge
 * falls among those.
 */
function registerOf(prefix: string): SeedRow[] {
  const rows: SeedRow[] = [];
  let second = 1000;
  const next = () => {
    second -= 1;
    return second;
  };
  for (let i = 1; i <= 48; i += 1) rows.push({ id: `${prefix}-a${String(i).padStart(3, '0')}`, createdAt: at(next(), 0) });
  const tied = at(next(), 4242);
  for (const suffix of ['e', 'd', 'c', 'b', 'a']) rows.push({ id: `${prefix}-tie-${suffix}`, createdAt: tied });
  for (let i = 1; i <= 42; i += 1) rows.push({ id: `${prefix}-b${String(i).padStart(3, '0')}`, createdAt: at(next(), 0) });
  const millisecond = next();
  for (let i = 0; i < 10; i += 1) {
    // 000100..000910: one millisecond, ten instants.
    rows.push({ id: `${prefix}-ms${i}`, createdAt: at(millisecond, 910 - i * 90) });
  }
  for (let i = 1; i <= 25; i += 1) rows.push({ id: `${prefix}-c${String(i).padStart(3, '0')}`, createdAt: at(next(), 0) });
  for (let i = 1; i <= 20; i += 1) {
    rows.push({ id: `${prefix}-x${String(i).padStart(3, '0')}`, createdAt: at(next() + 0, 500), status: 'dismissed' });
  }
  return rows;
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

  seedClient = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await seedClient.connect();
  // compliance_violations references pilot.video_sessions, so video sessions
  // go ahead of the compliance migration (the `all` order does the same).
  for (const file of [
    'pilot_slice_postgres.sql',
    'pilot_slice_postgres_video_sessions_migration.sql',
    'pilot_slice_postgres_film_study_proposals_migration.sql',
    'pilot_slice_postgres_film_study_coach_reported_migration.sql',
    'pilot_slice_postgres_film_study_revisions_migration.sql',
    'pilot_slice_postgres_compliance_migration.sql',
    // athletes.deleted_at, which the register's deleted-athlete filter reads.
    'pilot_slice_postgres_data_retention_deletion_migration.sql',
  ]) {
    await seedClient.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
  }

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it), so
  // production and staging can never take this path.
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  ({ GET } = await import('../../../app/api/pilot/compliance/violations/route'));
});

afterAll(async () => {
  await seedClient?.end();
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
});

describe('the compliance register reads by position, against the real schema', () => {
  test('130 violations in one tab read in three pages, every row once and in order, across a tie and one millisecond', async () => {
    const org = 'org-reg-pages';
    await seedViolations(org, registerOf('p'));
    const expected = await expectedOrder(org, 'new');
    expect(expected).toHaveLength(130);

    const first = await read(org, 'status=new');
    const second = await read(org, `status=new&before=${encodeURIComponent(first.next_before ?? '')}`);
    const third = await read(org, `status=new&before=${encodeURIComponent(second.next_before ?? '')}`);

    expect([first.status, second.status, third.status]).toEqual([200, 200, 200]);
    expect([first.items.length, second.items.length, third.items.length]).toEqual([50, 50, 30]);
    expect(third.next_before).toBeNull();
    const all = [...first.items, ...second.items, ...third.items].map((item) => item.violation_id);
    expect(all).toEqual(expected);
    expect(new Set(all).size).toBe(130);
    // The edges fell where the test meant them to: among the tied rows, and
    // inside the one millisecond.
    expect(first.next_before).toMatch(/\.004242Z\|p-tie-/);
    expect(second.next_before).toMatch(/\|p-ms\d$/);
    // The position is never sent on a row.
    for (const item of [...first.items, ...second.items, ...third.items]) expect(item).not.toHaveProperty('position_at');
  });

  test('rows closed between page reads leave no gap and no repeat among the rows still in the tab', async () => {
    const org = 'org-reg-closing';
    await seedViolations(org, registerOf('q'));
    const before = await expectedOrder(org, 'new');

    const first = await read(org, 'status=new');
    // Five rows not read yet, and two already shown, are dismissed between reads.
    const closedAhead = before.slice(58, 63);
    const closedShown = before.slice(3, 5);
    await seedClient.query(
      `update pilot.compliance_violations set status = 'dismissed', updated_at = now()
        where organization_id = $1 and violation_id = any($2::text[])`,
      [org, [...closedAhead, ...closedShown]],
    );
    const second = await read(org, `status=new&before=${encodeURIComponent(first.next_before ?? '')}`);
    const third = await read(org, `status=new&before=${encodeURIComponent(second.next_before ?? '')}`);

    const later = [...second.items, ...third.items].map((item) => item.violation_id);
    const shown = [...first.items.map((item) => item.violation_id), ...later];
    expect(new Set(shown).size).toBe(shown.length);
    expect(later).toEqual(before.slice(50).filter((id) => !closedAhead.includes(id)));
    expect(third.next_before).toBeNull();
  });

  test('an old critical violation behind 120 newer ones is found with the severity filter', async () => {
    const org = 'org-reg-severity';
    const rows: SeedRow[] = [{ id: 's-critical-old', createdAt: at(0, 1), severity: 'critical' }];
    for (let i = 1; i <= 120; i += 1) rows.push({ id: `s-high-${i}`, createdAt: at(i, 0), severity: 'high' });
    await seedViolations(org, rows);

    const unfiltered = await read(org, 'status=new');
    expect(unfiltered.items.some((item) => item.violation_id === 's-critical-old')).toBe(false);

    const critical = await read(org, 'status=new&severity=critical');
    expect(critical.status).toBe(200);
    expect(critical.items.map((item) => item.violation_id)).toEqual(['s-critical-old']);
    expect(critical.next_before).toBeNull();
  });

  test('a bad or half position, a day that does not exist, and an unknown severity are 400s, never 500s', async () => {
    const org = 'org-reg-refusals';
    await seedGym(org);
    for (const query of [
      `before=${encodeURIComponent('2026-02-31T00:00:00.000000Z|v1')}`,
      `before=${encodeURIComponent('2026-08-10T00:00:00.000000Z')}`,
      `before=${encodeURIComponent('|v1')}`,
      `before=${encodeURIComponent('2026-08-10T00:00:00.000Z|v1')}`,
      'severity=urgent',
      `before=${encodeURIComponent('0000-01-01T00:00:00.000000Z|v1')}`,
      `before=${encodeURIComponent('2026-08-10T00:00:00.000200Z|a\u0000b')}`,
      `violation_id=${encodeURIComponent('a\u0000b')}`,
    ]) {
      expect({ query, status: (await read(org, query)).status }).toEqual({ query, status: 400 });
    }
  });

  test('where a record came from is one true/false from the stored jsonb; the details never leave', async () => {
    const org = 'org-reg-film';
    await seedViolations(org, [
      { id: 'f-film', createdAt: at(2, 0), details: { source: 'film_study_proposal', proposal_id: 'proposal-1' } },
      { id: 'f-hand', createdAt: at(1, 0), details: { note: 'anything an outside caller put here' } },
      { id: 'f-empty', createdAt: at(0, 0) },
    ]);

    const page = await read(org, '');
    const byId = new Map(page.items.map((item) => [item.violation_id, item]));
    expect(byId.get('f-film')?.filed_from_film_study).toBe(true);
    expect(byId.get('f-hand')?.filed_from_film_study).toBe(false);
    expect(byId.get('f-empty')?.filed_from_film_study).toBe(false);
    expect(JSON.stringify(page.items)).not.toContain('proposal-1');
    expect(JSON.stringify(page.items)).not.toContain('anything an outside caller');
  });

  test('one row by id comes back through the same read, and a closed row of a deleted athlete leaves it', async () => {
    const org = 'org-reg-one';
    await seedViolations(org, [
      { id: 'o-1', createdAt: at(0, 7), status: 'resolved' },
      { id: 'o-2', createdAt: at(1, 0), status: 'new' },
    ]);
    expect((await read(org, 'violation_id=o-1')).items.map((item) => [item.violation_id, item.status]))
      .toEqual([['o-1', 'resolved']]);

    await seedClient.query(
      `update pilot.athletes set deleted_at = now() where organization_id = $1`,
      [org],
    );
    expect((await read(org, 'violation_id=o-1')).items).toEqual([]);
  });
});
