// The database round trips of opening a workout template and issuing it, for
// a six-drill workout (lane TPLSPEED-1). The route handlers run as written,
// against a real (embedded, disposable) PostgreSQL with the full schema; only
// the session (requirePrincipal) and the pool are stand-ins: './db' sends every
// query to one connection and COUNTS it, as appNotesAssignments.pg.test.ts
// routes them.
//
// Two numbers per path:
//   * calls: every query sent, BEGIN and COMMIT included;
//   * in sequence: the longest chain of queries that each waited for an
//     earlier one to answer before it was sent -- what the coach waits through.
//     A query's place in the chain is one more than the highest place among the
//     queries that had answered when it was sent, so queries sent together
//     share a place.
// The session read requirePrincipal makes in production (one query) is not
// counted on either side.
//
// Test data only. Disposable, local-only embedded Postgres; it NEVER connects
// to production or staging.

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

let activeClient: Client | null = null;

/** Every query sent while counting, with its place in the chain. */
type Sent = { text: string; params: unknown[]; place: number };
const counter = { on: false, sent: [] as Sent[], answeredUpTo: 0 };

async function send(text: string, params: unknown[] = []) {
  if (!activeClient) throw new Error('test bug: no active embedded client');
  if (!counter.on) return activeClient.query(text, params);
  const place = counter.answeredUpTo + 1;
  counter.sent.push({ text, params, place });
  try {
    return await activeClient.query(text, params);
  } finally {
    counter.answeredUpTo = Math.max(counter.answeredUpTo, place);
  }
}

jest.mock('./db', () => {
  const actual = jest.requireActual('./db');
  return {
    ...actual,
    query: jest.fn(async (text: string, params: unknown[] = []) => (await send(text, params)).rows),
    queryOne: jest.fn(async (text: string, params: unknown[] = []) => (await send(text, params)).rows[0] ?? null),
    withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
      await send('BEGIN');
      try {
        const result = await fn({ query: (text: string, values?: unknown[]) => send(text, values ?? []) });
        await send('COMMIT');
        return result;
      } catch (error) {
        await send('ROLLBACK').catch(() => {});
        throw error;
      }
    }),
  };
});

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

import { GET as getTemplate } from '../../../app/api/pilot/workout-templates/route';
import { POST as postIssue } from '../../../app/api/pilot/workout-templates/issue/route';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);

const mockPrincipal = requirePrincipal as jest.Mock;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-template-round-trips-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-round-trips';
const COACH_ID = 'acct-round-trips-coach';
const ATHLETE_ID = 'ath-round-trips';
const TEMPLATE_ID = 'tpl-six-drills';
const DRAFT = 'LITERATURE-GROUNDED DRAFT — generated from cited registry claims; REQUIRES FLOOR VALIDATION';
/** Six reference drills, every one ready to adopt; the even ones are drafts no coach has floor-tested. */
const DRILLS = [1, 2, 3, 4, 5, 6].map((n) => `ref-round-trips-${n}`);

const COACH = {
  accountId: COACH_ID, role: 'coach', organizationId: ORG_ID, athleteId: null, sessionToken: 'test-token', authProvider: 'microsoft',
};

let PG_PORT: number;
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

/** A reference drill ready for adoption (scale levels, a stop rule, a cue), as appNotesAssignments.pg.test.ts builds them. */
async function referenceDrill(client: Client, drillId: string, draft: boolean) {
  await client.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, version, name, discipline, category, difficulty,
        target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like,
        field_provenance, active, contact_level)
     values ($1, $2, $2, 1, $2, 'boxing', 'footwork', 'advanced', 'target.', 'purpose.', 'setup.', 'execution.',
             'good.', 'bad.', $3, true, 'none')`,
    [ORG_ID, drillId, draft ? DRAFT : 'PPBF source manual v3'],
  );
  await client.query(
    `insert into pilot.drill_scale_levels
       (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description,
        constraint_applied, contact_level, coach_watch_point, authoring_state)
     values ($1, $2 || '-a', $2, 'A', false, 'easier',   '', 'none', 'watch', 'authored'),
            ($1, $2 || '-b', $2, 'B', true,  'standard', '', 'none', 'watch', 'authored'),
            ($1, $2 || '-c', $2, 'C', false, 'harder',   '', 'none', 'watch', 'authored')`,
    [ORG_ID, drillId],
  );
  await client.query(
    `insert into pilot.drill_stop_rules (organization_id, stop_rule_id, drill_id, ordinal, condition_text, scope, rule_kind)
     values ($1, $2 || '-stop-1', $2, 1, 'Stop when the guard drops.', 'universal', 'safety')`,
    [ORG_ID, drillId],
  );
  await client.query(
    `insert into pilot.drill_cues (organization_id, cue_id, drill_id, cue_text, cue_family, focus_type, evidence_note, source_ref)
     values ($1, $2 || '-cue-1', $2, 'Test cue', 'guard', 'external', 'note', 'test')`,
    [ORG_ID, drillId],
  );
}

/** One gym: a coach, an adult athlete of that coach, and a six-step template on six drills. */
async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [ORG_ID]);
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id) values ($1, 'coach', $2, 'microsoft', null)`,
    [COACH_ID, ORG_ID],
  );
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
    [COACH_ID, ORG_ID],
  );
  await client.query(
    `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
     values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`,
    [ORG_ID],
  );
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
        emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Test Member', '1990-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
    [ORG_ID, ATHLETE_ID, COACH_ID],
  );
  for (const [index, drillId] of DRILLS.entries()) {
    await referenceDrill(client, drillId, index % 2 === 1);
  }
  await client.query(
    `insert into pilot.workout_templates
       (organization_id, template_id, lineage_id, name, session_type, difficulty, age_band, active, duration_minutes, intent)
     values ($1, $2, $2, 'Six drills', 'technical', 'intermediate', 'any', true, 60, 'Test intent')`,
    [ORG_ID, TEMPLATE_ID],
  );
  for (const [index, drillId] of DRILLS.entries()) {
    await client.query(
      `insert into pilot.workout_template_items
         (organization_id, item_id, template_id, ordinal, block, drill_id, scale_level, duration_minutes, rep_count, contact_level, coach_note)
       values ($1, $2, $3, $4, 'technical', $5, 'B', 10, null, 'none', null)`,
      [ORG_ID, `${TEMPLATE_ID}-item-${index + 1}`, TEMPLATE_ID, index + 1, drillId],
    );
  }
  activeClient = client;
  return client;
}

/** Runs `act` with counting on; what was sent, and the longest chain. */
async function counted<T>(act: () => Promise<T>): Promise<{ result: T; calls: number; inSequence: number; sent: Sent[] }> {
  counter.sent = [];
  counter.answeredUpTo = 0;
  counter.on = true;
  try {
    const result = await act();
    return { result, calls: counter.sent.length, inSequence: Math.max(0, ...counter.sent.map((s) => s.place)), sent: counter.sent };
  } finally {
    counter.on = false;
  }
}

/** How many times each drill's own row was read (getDrillWithDetail's first read). */
function drillRowReads(sent: Sent[]): Record<string, number> {
  const reads: Record<string, number> = {};
  for (const query of sent) {
    if (/from pilot\.drill_library where organization_id = \$1 and drill_id = \$2/.test(query.text)) {
      const id = String(query.params[1]);
      reads[id] = (reads[id] ?? 0) + 1;
    }
  }
  return reads;
}

/** How many times the template row was read. */
function templateRowReads(sent: Sent[]): number {
  return sent.filter((query) => /from pilot\.workout_templates where organization_id = \$1 and template_id = \$2/.test(query.text)).length;
}

function report(label: string, numbers: { calls: number; inSequence: number }) {
  process.stdout.write(`ROUND-TRIPS ${label}: ${numbers.calls} calls, ${numbers.inSequence} in sequence\n`);
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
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

let quietErrors: jest.SpyInstance;
beforeEach(() => {
  quietErrors = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  quietErrors.mockRestore();
  await activeClient?.end().catch(() => {});
  activeClient = null;
  mockPrincipal.mockReset();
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

test('opening a six-drill workout reads each drill once, and answers as before', async () => {
  await freshDatabase('round_trips_open');
  mockPrincipal.mockResolvedValue(COACH);

  const open = await counted(async () => {
    const response = await getTemplate(new NextRequest(`http://localhost/api/pilot/workout-templates?template_id=${TEMPLATE_ID}`));
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  });
  report('open', open);

  expect(open.result.status).toBe(200);
  expect(open.result.body.refused_drills).toEqual([]);
  expect(open.result.body.untested_drills).toEqual([2, 4, 6].map((n) => ({
    reference_drill_id: `ref-round-trips-${n}`, name: `ref-round-trips-${n}`, steps: [n],
  })));
  expect(drillRowReads(open.sent)).toEqual(Object.fromEntries(DRILLS.map((id) => [id, 1])));
});

test('issuing the same workout reads the template once, and answers as before', async () => {
  await freshDatabase('round_trips_issue');
  mockPrincipal.mockResolvedValue(COACH);

  const issue = await counted(async () => {
    const response = await postIssue(new NextRequest('http://localhost/api/pilot/workout-templates/issue', {
      method: 'POST',
      body: JSON.stringify({ template_id: TEMPLATE_ID, athlete_id: ATHLETE_ID }),
      headers: { 'content-type': 'application/json' },
    }));
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  });
  report('issue', issue);
  report('issue template-row-reads', { calls: templateRowReads(issue.sent), inSequence: 0 });

  expect(issue.result.status).toBe(201);
  expect(issue.result.body.created).toEqual({ assignments: 6, adopted_drills: 6, updated_drills: 0 });
  expect((issue.result.body.untested_drills as Array<{ reference_drill_id: string }>).map((drill) => drill.reference_drill_id))
    .toEqual([2, 4, 6].map((n) => `ref-round-trips-${n}`));
  // A workout below sparring: the notes check ran and found nothing to say.
  expect(issue.result.body).not.toHaveProperty('app_notes');
  // The plan inside the issue reads each drill once too.
  expect(drillRowReads(issue.sent)).toEqual(Object.fromEntries(DRILLS.map((id) => [id, 1])));
  // The notes check after the save uses the steps the issue read (lane TPLSPEED-1 PR b).
  expect(templateRowReads(issue.sent)).toBe(1);
});
