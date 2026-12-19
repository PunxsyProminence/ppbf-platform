// Real PostgreSQL test for the nutrition information route (NUTRI-1 PR 9 route, lane S1): GET /api/pilot/nutrition-information over the training-track row (the table) and the
// pathway stage defaults rows (the evidence note and the anti-doping text). requirePrincipal is faked; everything between is the shipped code and a real PostgreSQL. It never
// connects to production or staging.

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

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const client = activeClient;
    await client.query('BEGIN');
    try {
      const result = await fn({ query: (text: string, values: unknown[]) => client.query(text, values) });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }),
}));

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

import { GET as infoGet } from '../../../app/api/pilot/nutrition-information/route';
import type { PilotPrincipal } from './auth';
import type { PilotRole } from './contracts';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-nutrition-information-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-dose';
const OTHER_ORG = 'org-dose-other';
const ATHLETE_A = 'ath-da-a';
const ATHLETE_B = 'ath-da-b';
const DELETED_ATHLETE = 'ath-da-deleted';
const RECORD_COACH_PREFIX = 'acct-da-record-coach-';
const PARENT_ACCOUNT = 'acct-da-parent';

const mockRequirePrincipal = requirePrincipal as jest.Mock;

function principal(role: PilotRole, accountId: string, organizationId = ORG, athleteId: string | null = null): PilotPrincipal {
  return { accountId, role, organizationId, athleteId, sessionToken: 'test', authProvider: 'microsoft' };
}

// A coach reaches the whole gym (issue #1480): these are not the coach of record of anyone.
const COACH = principal('coach', 'acct-da-coach');
const OTHER_COACH = principal('coach', 'acct-da-coach-2');
const ORG_ADMIN = principal('organization_admin', 'acct-da-org-admin');
const ADMIN = principal('admin', 'acct-da-admin');
const INACTIVE_COACH = principal('coach', 'acct-da-inactive-coach');
const AS_A = principal('athlete', 'acct-da-a', ORG, ATHLETE_A);
const AS_B = principal('athlete', 'acct-da-b', ORG, ATHLETE_B);
const OTHER_GYM_COACH = principal('coach', 'acct-da-other-coach', OTHER_ORG);
const OTHER_GYM_ADMIN = principal('organization_admin', 'acct-da-other-admin', OTHER_ORG);
const NO_ACCESS: Array<[string, PilotPrincipal]> = [
  ['athlete', AS_A],
  ['parent', principal('parent', PARENT_ACCOUNT)],
  ['platform_owner', principal('platform_owner', 'acct-da-owner')],
  ['board', principal('board', 'acct-da-board')],
  ['volunteer', principal('volunteer', 'acct-da-volunteer')],
  ['staff', principal('staff', 'acct-da-staff')],
  ['coach whose membership is inactive', INACTIVE_COACH],
];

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

async function addAthlete(client: Client, org: string, athleteId: string, dob: string | null = '2012-03-04', deleted = false): Promise<void> {
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at, deleted_at)
     values ($1, $2, 'Dose Athlete', $3, 'fly', 'active', 'contact', true, $4, now(), now(), $5)`,
    [org, athleteId, dob, `${RECORD_COACH_PREFIX}${org}`, deleted ? new Date() : null],
  );
}

async function useFreshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  activeClient = client;
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  for (const org of [ORG, OTHER_ORG]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [`${RECORD_COACH_PREFIX}${org}`, org],
    );
  }
  for (const [account, org, role] of [
    [COACH.accountId, ORG, 'coach'], [OTHER_COACH.accountId, ORG, 'coach'], [ORG_ADMIN.accountId, ORG, 'organization_admin'], [ADMIN.accountId, ORG, 'admin'],
    [INACTIVE_COACH.accountId, ORG, 'coach'], [OTHER_GYM_COACH.accountId, OTHER_ORG, 'coach'], [OTHER_GYM_ADMIN.accountId, OTHER_ORG, 'organization_admin'],
  ] as const) {
    await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)`,
      [account, org, role, account !== INACTIVE_COACH.accountId],
    );
  }
  await addAthlete(client, ORG, ATHLETE_A);
  await addAthlete(client, ORG, ATHLETE_B, '2008-01-01');
  await addAthlete(client, ORG, DELETED_ATHLETE, '2012-03-04', true);
  await addAthlete(client, OTHER_ORG, ATHLETE_A);
  // The athletes' own sign-in accounts: written_by reads the writer's account, so these carry the athlete id.
  for (const [account, athlete] of [[AS_A.accountId, ATHLETE_A], [AS_B.accountId, ATHLETE_B]] as const) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id) values ($1, 'athlete', $2, 'microsoft', $3)`,
      [account, ORG, athlete],
    );
  }
  // The parent is ATHLETE_A's linked guardian, so assertActorCanAccessAthlete alone would admit them: the refusal is requireRole's.
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $2, 'microsoft')`,
    [PARENT_ACCOUNT, ORG],
  );
  await client.query(
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-da-1', $2, 'Linked Guardian')`,
    [ORG, PARENT_ACCOUNT],
  );
  await client.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-da-1', $2, 'parent')`,
    [ORG, ATHLETE_A],
  );
  return client;
}


interface Answer {
  status: number;
  body: Record<string, unknown>;
  cacheControl: string | null;
}

async function answer(response: Response): Promise<Answer> {
  return { status: response.status, body: await response.json(), cacheControl: response.headers.get('cache-control') };
}


const INFO = 'http://localhost/api/pilot/nutrition-information';
async function getAs(as: PilotPrincipal): Promise<Answer> {
  mockRequirePrincipal.mockResolvedValue(as);
  return answer(await infoGet(new NextRequest(INFO)));
}

const COLUMNS = ['Supplement', 'Evidence', 'Boxing relevance', 'Dosing', 'Practical notes'];
const ROWS = [
  ['Creatine monohydrate', 'Strong', 'High', '3–5 g/day continuously; optional 20 g/day loading × 5–7 days', 'Causes water-weight gain'],
  ['Caffeine', 'Strong', 'High', '3–6 mg/kg, 45–60 min pre-competition', 'Trial in training first'],
  ['Vitamin D', 'Strong if deficient', 'Correct deficiency', 'Per blood results', 'Common deficiency'],
];
const tableRows = (rows: string[][] = ROWS) => rows.map((cells) => Object.fromEntries(COLUMNS.map((column, i) => [column, cells[i]])));
const EVIDENCE_TEXT = `The IOC consensus statement identified a short list. / It also emphasized caution. / | Supplement | Evidence | Boxing relevance | Dosing | Practical notes | / | Creatine monohydrate | Strong | High | 3–5 g/day | x |`;
const ANTI_TEXT = 'Inadvertent ingestion is a real risk. / 1. Use only batch-certified products / 2. Retain records of every batch used';

let nextId = 1;
async function addTrack(client: Client, org: string, rows: unknown[] = tableRows()): Promise<void> {
  const id = `trk_${String(nextId++).padStart(14, '0')}`.replace(/0/g, 'a').slice(0, 18);
  await client.query(
    `insert into pilot.training_tracks (organization_id, track_id, lineage_id, version, name, lane, status, sources, details, active)
     values ($1, $2, $2, 1, 'Nutrition', 'standard', 'REPORTED', array['LR-160'], $3::jsonb, true)`,
    [org, id, JSON.stringify({ groups: [{ blocks: [{ type: 'table', header: COLUMNS, rows }] }] })],
  );
}
let nextDefault = 1;
/** A pathway stage (scope 'AM1' and the like needs its stage row); 'lane:non_contact' needs none. */
async function addStage(client: Client, org: string, stageKey: string): Promise<void> {
  await client.query(
    `insert into pilot.pathway_stages (organization_id, stage_key, segment, ordinal, name, contact_default) values ($1, $2, 'trunk', $3, $2, 'none') on conflict do nothing`,
    [org, stageKey, nextDefault],
  );
}
async function addDefault(client: Client, org: string, key: string, text: string, scope = 'lane:non_contact', sources: string[] = ['LR-160']): Promise<void> {
  if (!scope.startsWith('lane:')) await addStage(client, org, scope);
  await client.query(
    `insert into pilot.pathway_stage_defaults (organization_id, default_id, scope, default_key, kind, display_text, status, sources, active_flag)
     values ($1, $2, $3, $4, 'information', $5, 'REPORTED', $6, true)`,
    [org, `dft_${String(nextDefault++).padStart(14, '0')}`, scope, key, text, sources],
  );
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
    }, STARTUP_TIMEOUT_MS);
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
}, STARTUP_TIMEOUT_MS + 30_000);

afterEach(async () => {
  if (activeClient) {
    await activeClient.end();
    activeClient = null;
  }
  mockRequirePrincipal.mockReset();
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




type Part = { available: boolean; reason?: string; lines?: string[]; source?: string };
type Info = { supplement_table: { available: boolean; reason?: string; columns?: string[]; rows?: Array<Record<string, string>>; source?: string }; evidence_note: Part; anti_doping: Part };

describe('GET /api/pilot/nutrition-information', () => {
  test('an athlete, a coach, an organization admin and an admin read it; every other role is refused', async () => {
    const client = await useFreshDatabase('ni_roles');
    await addTrack(client, ORG);
    for (const who of [AS_A, COACH, ORG_ADMIN, ADMIN]) {
      const read = await getAs(who);
      expect({ role: who.role, status: read.status }).toEqual({ role: who.role, status: 200 });
      expect(read.cacheControl).toBe('private, max-age=300');
    }
    for (const [label, who] of NO_ACCESS.filter(([label]) => label !== 'athlete' && label !== 'coach whose membership is inactive')) {
      expect({ label, status: (await getAs(who)).status }).toEqual({ label, status: 403 });
    }
    // An inactive coach is stopped by the session layer in production (not faked here); the route's own gate is the role.
  });

  test('the table is the training-track row\'s, all five columns, in order, with its source; the two texts are one copy each, with the evidence note cut before its second copy of the table', async () => {
    const client = await useFreshDatabase('ni_content');
    await addTrack(client, ORG);
    // The same text stored at several stages: one copy comes back.
    await addDefault(client, ORG, 'supplement_evidence_information', EVIDENCE_TEXT, 'AM1');
    await addDefault(client, ORG, 'supplement_evidence_information', EVIDENCE_TEXT, 'AM2');
    await addDefault(client, ORG, 'supplement_anti_doping_practice', ANTI_TEXT, 'AM1');
    await addDefault(client, ORG, 'supplement_anti_doping_practice', ANTI_TEXT, 'AM2');
    const body = (await getAs(AS_A)).body as unknown as Info;
    expect(body.supplement_table).toMatchObject({ available: true, columns: COLUMNS, source: 'LR-160' });
    expect(body.supplement_table.rows).toEqual(ROWS.map((cells) => ({ supplement: cells[0], evidence: cells[1], boxing_relevance: cells[2], dosing: cells[3], practical_notes: cells[4] })));
    expect(body.evidence_note).toEqual({ available: true, lines: ['The IOC consensus statement identified a short list.', 'It also emphasized caution.'], source: 'LR-160' });
    expect(JSON.stringify(body.evidence_note)).not.toMatch(/Creatine|\| Supplement/);
    expect(body.anti_doping).toEqual({ available: true, lines: ['Inadvertent ingestion is a real risk.', '1. Use only batch-certified products', '2. Retain records of every batch used'], source: 'LR-160' });
  });

  test('it holds no athlete data: only the four content parts, whoever asks, and nothing in the request is read', async () => {
    const client = await useFreshDatabase('ni_nodata');
    await addTrack(client, ORG);
    const read = await getAs(COACH);
    expect(Object.keys(read.body).sort()).toEqual(['anti_doping', 'evidence_note', 'nutrition_readings', 'supplement_table']);
    mockRequirePrincipal.mockResolvedValue(COACH);
    const withQuery = await answer(await infoGet(new NextRequest(`${INFO}?athlete_id=${ATHLETE_A}&organization_id=${OTHER_ORG}`)));
    expect(withQuery.body).toEqual(read.body);
  });

  test('the nutrition track\'s readings come from the same track row, the table-carrying group left out, and never from another gym', async () => {
    const client = await useFreshDatabase('ni_readings');
    const details = (heading: string, text: string) => JSON.stringify({ groups: [
      { order: 2, section: 'LR-160', heading: '2.7 Supplementation', source: 'LR-160 (x)', blocks: [{ type: 'text', text: 'supplement intro' }, { type: 'table', header: COLUMNS, rows: tableRows() }] },
      { order: 1, section: 'LR-157', heading, source: 'LR-157 (The Long Road)', blocks: [{ type: 'bullet', text }] },
    ] });
    await client.query(
      `insert into pilot.training_tracks (organization_id, track_id, lineage_id, version, name, lane, status, sources, details, active)
       values ($1, 'trk_aaaaaaaaaaaaa1', 'trk_aaaaaaaaaaaaa1', 1, 'Nutrition', 'standard', 'REPORTED', array['LR-160'], $2::jsonb, true),
              ($3, 'trk_aaaaaaaaaaaaa2', 'trk_aaaaaaaaaaaaa2', 1, 'Nutrition', 'standard', 'REPORTED', array['LR-160'], $4::jsonb, true)`,
      [ORG, details('2.4 Hydration', 'Monitor urine colour'), OTHER_ORG, details('Other gym heading', 'Other gym text')],
    );
    const mine = (await getAs(AS_A)).body as Record<string, unknown>;
    expect(mine.nutrition_readings).toEqual({ available: true, sections: [{ heading: '2.4 Hydration', source: 'LR-157 (The Long Road)', blocks: [{ kind: 'bullet', text: 'Monitor urine colour' }] }] });
    expect(JSON.stringify(mine.nutrition_readings)).not.toMatch(/supplement intro|Other gym/);
    const theirs = (await getAs(OTHER_GYM_COACH)).body as Record<string, unknown>;
    expect(JSON.stringify(theirs.nutrition_readings)).toContain('Other gym heading');
    expect(JSON.stringify(theirs.nutrition_readings)).not.toContain('Hydration');
  });

  test('with no current track the readings say so, with a code', async () => {
    await useFreshDatabase('ni_readings_none');
    expect(((await getAs(AS_A)).body as Record<string, unknown>).nutrition_readings).toEqual({ available: false, reason: 'no_current_track' });
  });

  test('another gym\'s content is never returned: each organization reads its own', async () => {
    const client = await useFreshDatabase('ni_org');
    await addTrack(client, OTHER_ORG, tableRows([['Other gym creatine', 'Strong', 'High', '3–5 g/day', 'note']]));
    await addDefault(client, OTHER_ORG, 'supplement_anti_doping_practice', 'Other gym text');
    const mine = (await getAs(AS_A)).body as unknown as Info;
    expect(mine.supplement_table).toEqual({ available: false, reason: 'no_current_track' });
    expect(mine.anti_doping).toEqual({ available: false, reason: 'not_found' });
    const theirs = (await getAs(OTHER_GYM_COACH)).body as unknown as Info;
    expect(theirs.supplement_table.rows?.[0]).toMatchObject({ supplement: 'Other gym creatine' });
    expect(theirs.anti_doping.lines).toEqual(['Other gym text']);
  });

  test('FAILS CLOSED: a missing, ambiguous or unreadable table gives a code and no table (the dose check\'s own reasons); a missing or unrecognised text gives a code, and each part fails alone', async () => {
    const client = await useFreshDatabase('ni_closed');
    await addDefault(client, ORG, 'supplement_evidence_information', 'A paragraph with no pipe table at all');
    await addDefault(client, ORG, 'supplement_anti_doping_practice', ' ', 'AM1');
    let body = (await getAs(AS_A)).body as unknown as Info;
    expect(body.supplement_table).toEqual({ available: false, reason: 'no_current_track' });
    expect(body.evidence_note).toEqual({ available: false, reason: 'unrecognised' });
    expect(body.anti_doping).toEqual({ available: false, reason: 'not_found' });
    // An unreadable dosing cell poisons the whole table (the dose check does the same), so no table is shown.
    await addTrack(client, ORG, tableRows([...ROWS, ['Odd', 'x', 'x', 'Take 12 or so', 'x']]));
    body = (await getAs(AS_A)).body as unknown as Info;
    expect(body.supplement_table).toEqual({ available: false, reason: 'malformed_table' });
    expect(JSON.stringify(body)).not.toMatch(/Creatine|Take 12/);
    // Two tables are ambiguous.
    await addTrack(client, ORG);
    body = (await getAs(AS_A)).body as unknown as Info;
    expect(body.supplement_table).toEqual({ available: false, reason: 'ambiguous_table' });
  });

  test('texts stored at several stages with DIFFERENT words are ambiguous, never the first by scope (a gym edited one stage); identical copies agree', async () => {
    const client = await useFreshDatabase('ni_ambiguous');
    await addTrack(client, ORG);
    await addDefault(client, ORG, 'supplement_anti_doping_practice', ANTI_TEXT, 'AM1');
    await addDefault(client, ORG, 'supplement_anti_doping_practice', `${ANTI_TEXT} / A line one stage added`, 'AM2');
    await addDefault(client, ORG, 'supplement_evidence_information', EVIDENCE_TEXT, 'AM1');
    await addDefault(client, ORG, 'supplement_evidence_information', `${EVIDENCE_TEXT} `, 'AM2'); // the same text with trailing space: trimmed, agrees
    const body = (await getAs(AS_A)).body as unknown as Info;
    expect(body.anti_doping).toEqual({ available: false, reason: 'ambiguous' });
    expect(JSON.stringify(body.anti_doping)).not.toMatch(/Inadvertent|added/);
    expect(body.evidence_note.available).toBe(true);
    expect(body.supplement_table.available).toBe(true);
  });

  test('a text stored without the LR-160 source, or inactive, is not returned', async () => {
    const client = await useFreshDatabase('ni_source');
    await addDefault(client, ORG, 'supplement_anti_doping_practice', ANTI_TEXT, 'AM1', ['LR-154']);
    await addDefault(client, ORG, 'supplement_evidence_information', EVIDENCE_TEXT, 'AM2');
    await client.query(`update pilot.pathway_stage_defaults set active_flag = false where default_key = 'supplement_evidence_information'`);
    const body = (await getAs(AS_A)).body as unknown as Info;
    expect(body.anti_doping).toEqual({ available: false, reason: 'not_found' });
    expect(body.evidence_note).toEqual({ available: false, reason: 'not_found' });
  });
});
