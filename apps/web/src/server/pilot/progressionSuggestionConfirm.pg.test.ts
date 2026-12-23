/**
 * Build item 18 (D7), against real PostgreSQL: two simultaneous confirms of one
 * suggestion file one gap. The real POST route, re-check, lock and insert run
 * on the real connection pool; only the sign-in is stubbed.
 *
 * Disposable, local-only embedded Postgres. It NEVER connects to production or
 * staging.
 */

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

import { NextRequest } from 'next/server';

import { POST } from '../../../app/api/pilot/progression/gaps/route';
import type { PilotPrincipal } from './auth';
import { closePool, query } from './db';
import { requirePrincipal } from './http';
import { assignDrill } from './progression';
import { getGapSuggestions, readSuggestionInputs } from './progressionSuggestions';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-suggestion-confirm-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_suggestion_confirm';

const ORG_ID = 'org-confirm';
const COACH_ID = 'acct-confirm-coach';
const DRILL_ID = 'drill-confirm';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let seededClient: Client;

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

async function seededDatabase(): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${DATABASE_NAME}`);
  await admin.query(`create database ${DATABASE_NAME}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG_ID],
  );
  await client.query(
    `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider)
     values ($1, $1 || '@ppbf.test', 'coach', $2, 'microsoft')`,
    [COACH_ID, ORG_ID],
  );
  await client.query(
    `insert into pilot.drills (organization_id, drill_id, name, category, focus, difficulty, active, cues)
     values ($1, $2, 'Guard', 'defense', 'Mirror work', 'intermediate', true, '{"Fixture cue"}')`,
    [ORG_ID, DRILL_ID],
  );
  return client;
}

/** An athlete with one overdue assignment, so Rule 3 suggests a follow-through gap. */
async function seedStalledAthlete(athleteId: string): Promise<void> {
  await seededClient.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
        active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Confirm Athlete', '2000-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG_ID, athleteId, COACH_ID],
  );
  await seededClient.query(
    `insert into pilot.progression_gaps
       (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
     values ($1, $2, $3, $4, 'technique', 'Drops the right hand', 'coach_observation')`,
    [`gap-${athleteId}`, ORG_ID, athleteId, COACH_ID],
  );
  await assignDrill({
    organizationId: ORG_ID, gapId: `gap-${athleteId}`, athleteId, assignedByAccountId: COACH_ID,
    drillId: DRILL_ID, repCount: 30, durationMinutes: 15, dueDate: '2026-10-01',
  });
}

/** What the page holds for this athlete's card, and sends back on Confirm. */
async function shownCard(athleteId: string) {
  const [card] = await getGapSuggestions(ORG_ID, [athleteId]);
  return {
    athlete_id: athleteId,
    gap_type: card.gap_type,
    gap_description: card.suggested_description,
    detected_from: `deterministic_rule:${card.rule}`,
    detection_data: card.evidence,
  };
}

async function send(card: Awaited<ReturnType<typeof shownCard>>): Promise<number> {
  const response = await POST(new NextRequest('http://localhost/api/pilot/progression/gaps', {
    method: 'POST',
    body: JSON.stringify(card),
  }));
  return response.status;
}

async function filed(athleteId: string): Promise<number> {
  const { rows } = await seededClient.query<{ count: number }>(
    `select count(*)::int as count from pilot.progression_gaps
      where organization_id = $1 and athlete_id = $2 and detected_from = 'deterministic_rule:assignments_stalled'`,
    [ORG_ID, athleteId],
  );
  return rows[0].count;
}

beforeEach(() => {
  (requirePrincipal as jest.Mock).mockResolvedValue({
    accountId: COACH_ID, role: 'coach', organizationId: ORG_ID, athleteId: null,
    sessionToken: 'token', authProvider: 'ppbf_local',
  } as PilotPrincipal);
});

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
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = helper.applyFullSchema as typeof applyFullSchema;

  seededClient = await seededDatabase();

  // The real pool, not a one-connection mock: the race needs two connections.
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(DATABASE_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
});

afterAll(async () => {
  await closePool();
  await seededClient?.end().catch(() => {});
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

it('two simultaneous confirms file one gap: one 201, one 409', async () => {
  // Several athletes, because one lucky interleaving would prove nothing.
  for (let n = 1; n <= 5; n += 1) {
    const athleteId = `ATH-RACE-${n}`;
    await seedStalledAthlete(athleteId);
    const card = await shownCard(athleteId);
    const statuses = await Promise.all([send(card), send(card)]);
    expect(statuses.sort()).toEqual([201, 409]);
    expect(await filed(athleteId)).toBe(1);
  }
});

it('a second confirm after the first is refused', async () => {
  await seedStalledAthlete('ATH-SEQ');
  const card = await shownCard('ATH-SEQ');
  expect(await send(card)).toBe(201);
  expect(await send(card)).toBe(409);
  expect(await filed('ATH-SEQ')).toBe(1);
});

it('refuses a card whose numbers changed after it was shown', async () => {
  await seedStalledAthlete('ATH-CHANGED');
  await assignDrill({
    organizationId: ORG_ID, gapId: 'gap-ATH-CHANGED', athleteId: 'ATH-CHANGED', assignedByAccountId: COACH_ID,
    drillId: DRILL_ID, repCount: 30, durationMinutes: 15, dueDate: '2026-10-02',
  });
  const card = await shownCard('ATH-CHANGED');
  await seededClient.query(
    `update pilot.drill_assignments set status = 'cancelled'
      where organization_id = $1 and athlete_id = 'ATH-CHANGED' and due_date = '2026-10-02'`,
    [ORG_ID],
  );
  expect(await send(card)).toBe(409);
  expect(await filed('ATH-CHANGED')).toBe(0);
  expect(await send(await shownCard('ATH-CHANGED'))).toBe(201);
});

// Every rule's read now also returns its newest record date (D22); run them all on real SQL.
it('reads each rule\'s newest record date from the real schema', async () => {
  await seedStalledAthlete('ATH-DATES');
  const inputs = await readSuggestionInputs(ORG_ID, ['ATH-DATES']);
  expect(inputs.loadCoverage.every((row) => row.newest_day === null)).toBe(true);
  await seededClient.query(
    `insert into pilot.athlete_check_ins (organization_id, check_in_id, athlete_id, checked_in_on, energy)
     values ($1, 'ci-dates', 'ATH-DATES', current_date - 3, 3)`,
    [ORG_ID],
  );
  const [wellness] = (await readSuggestionInputs(ORG_ID, ['ATH-DATES'])).wellnessWindows;
  expect(wellness.newest_day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

// More confirms than the pool has connections (10): each must hold only its
// transaction's one, or they all wait on each other forever.
it('twelve simultaneous confirms for different athletes all file, and the pool still answers', async () => {
  const athletes = Array.from({ length: 12 }, (_, n) => `ATH-MANY-${n}`);
  for (const athleteId of athletes) await seedStalledAthlete(athleteId);

  const cards = await Promise.all(athletes.map(shownCard));
  expect(await Promise.all(cards.map(send))).toEqual(athletes.map(() => 201));
  await expect(query<{ one: number }>('select 1 as one')).resolves.toEqual([{ one: 1 }]);
  expect(await Promise.all(cards.map(send))).toEqual(athletes.map(() => 409));
}, 20_000);
