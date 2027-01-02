// SPAR-3 PR b (outside review round 22, finding 22F-F2; plan PR #2596,
// OVERWATCH GO A). Real PostgreSQL test for the adult's sparring partner note:
// the observations route (POST and GET) and the formula results route (GET and
// POST) run as written; only the session (requirePrincipal), the pool (db.ts,
// pointed at the embedded server) and the table-presence check stand in.
//
// What it proves:
//   * an adult athlete names who they sparred with as free text on their own
//     sparring entry, reads it back, and is told the box is offered
//     (partner_note_allowed); staff of the gym read it; nobody is shown a list;
//   * no formula reads it: the auto-calculation over the entry, a manual run
//     that names the note's id (not found), a manual run over the entry's
//     other ids, and a correction's re-run all leave the partner text out of
//     every stored result and baseline, and out of every results GET answer,
//     including a linked parent's;
//   * FORMULAKIND-1 (#2650): a minor's recovery note and pain detail are never
//     a formula input either: a coach's manual MVP-10 naming one is 404, and
//     no results read, a linked parent's included, carries their text;
//   * a minor, a coach, an organization admin, a parent, another athlete and
//     another gym are refused, and nothing is stored (pilot.athletes.dob is
//     NOT NULL, so an unknown date of birth is covered by the route's unit
//     test, recentEntries.route.test.ts, not here);
//   * a malformed note (too long, blank, wrong value or unit, extra keys,
//     outside a sparring entry, as a correction) is 400; correcting a partner
//     note is 409;
//   * the coach-set sparring cap on a staff save of a contact level
//     (OD-2026-10-04-004): last describe.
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

import { Client } from 'pg';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  ...jest.requireActual('./db'),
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

jest.mock('./http', () => ({
  ...jest.requireActual('./http'),
  requirePrincipal: jest.fn(),
}));

jest.mock('./shadowReadiness', () => ({
  assertShadowRuntimeReadiness: jest.fn(async () => undefined),
}));

import { NextRequest } from 'next/server';

import {
  GET as observationsGET,
  POST as observationsPOST,
} from '@/app/api/pilot/shadow/formulas/observations/route';
import {
  GET as resultsGET,
  POST as resultsPOST,
} from '@/app/api/pilot/shadow/formulas/results/route';
import type { PilotPrincipal } from './auth';
import { SPARRING_COMPLETENESS_POLICY_VERSION } from './formulas/runner';
import { SESSION_TOTAL_DIMENSIONS, SPARRING_LOG_FIELD_KEYS } from './formulas/types';
import { requirePrincipal } from './http';

jest.setTimeout(300_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-partner-note-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const TEMPLATE_DB = 'spn_template';

const ORG = 'org-spn';
const OTHER_ORG = 'org-spn-elsewhere';
const COACH = 'acct-spn-coach';
const ADMIN = 'acct-spn-admin';
const PARENT_ACCOUNT = 'acct-spn-parent';
const PARENT_ID = 'parent-spn-1';
const OTHER_GYM_COACH = 'acct-spn-coach-elsewhere';
const ADULT = 'ath-spn-adult';
const MINOR = 'ath-spn-minor';
const ADULT_DOB = '1990-03-04';
const MINOR_DOB = '2013-03-04';
// The partner text the test looks for everywhere it must not be.
const MARKER = 'ZQX7PARTNER';

// The sparring log's completeness policy as the detector runs it (runner.ts
// SPARRING_COMPLETENESS_POLICY_VERSION and its parameters).
const COMPLETENESS = {
  parameters: {
    expectedFieldKeys: [SPARRING_LOG_FIELD_KEYS.allThrown, SPARRING_LOG_FIELD_KEYS.allLanded, SPARRING_LOG_FIELD_KEYS.minutesWorked],
    highAt: 0.8,
    moderateAt: 0.5,
    lowAt: 0,
  },
  policyVersion: SPARRING_COMPLETENESS_POLICY_VERSION,
};

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const mockRequirePrincipal = jest.mocked(requirePrincipal);

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let databaseCounter = 0;
let sequence = 0;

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

async function adminQuery(sql: string): Promise<void> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  try {
    await admin.query(sql);
  } finally {
    await admin.end();
  }
}

function principal(
  accountId: string,
  role: PilotPrincipal['role'],
  organizationId = ORG,
  athleteId: string | null = null,
): PilotPrincipal {
  return { accountId, role, organizationId, athleteId, sessionToken: `session-${accountId}`, authProvider: 'ppbf_local' };
}

const AS = {
  adult: () => principal(`acct-${ADULT}`, 'athlete', ORG, ADULT),
  minor: () => principal(`acct-${MINOR}`, 'athlete', ORG, MINOR),
  coach: () => principal(COACH, 'coach'),
  admin: () => principal(ADMIN, 'organization_admin'),
  parent: () => principal(PARENT_ACCOUNT, 'parent'),
  otherGymCoach: () => principal(OTHER_GYM_COACH, 'coach', OTHER_ORG),
};

type Json = Record<string, unknown>;

async function post(as: PilotPrincipal, body: Json) {
  mockRequirePrincipal.mockResolvedValue(as);
  const response = await observationsPOST(new NextRequest('http://localhost/api/pilot/shadow/formulas/observations', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  }));
  return { status: response.status, body: await response.json() as Json };
}

async function readEntries(as: PilotPrincipal, athleteId: string) {
  mockRequirePrincipal.mockResolvedValue(as);
  const response = await observationsGET(new NextRequest(
    `http://localhost/api/pilot/shadow/formulas/observations?athlete_id=${athleteId}&limit=20`,
  ));
  return { status: response.status, body: await response.json() as Json };
}

async function readResults(as: PilotPrincipal, athleteId: string) {
  mockRequirePrincipal.mockResolvedValue(as);
  const response = await resultsGET(new NextRequest(
    `http://localhost/api/pilot/shadow/formulas/results?athlete_id=${athleteId}&limit=200`,
  ));
  return { status: response.status, body: await response.json() as Json };
}

async function runFormula(as: PilotPrincipal, body: Json) {
  mockRequirePrincipal.mockResolvedValue(as);
  const response = await resultsPOST(new NextRequest('http://localhost/api/pilot/shadow/formulas/results', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  }));
  return { status: response.status, body: await response.json() as Json };
}

/** A partner note as the sparring page sends it (buildDeepTrackObservations). */
function partnerNote(athleteId: string, contextId: string, overrides: Json = {}): Json {
  return {
    athleteId,
    contextId,
    kind: 'sparring_partner_note',
    value: 1,
    unit: 'text_present_0_1',
    dimensions: { partner: `Alex ${MARKER}` },
    observedAt: new Date().toISOString(),
    idempotencyKey: `${contextId}-sparring_partner_note`,
    ...overrides,
  };
}

/**
 * One sparring entry as the sparring page posts it, partner note LAST (as the
 * page does), so the auto-calculation that runs after the note sees the whole
 * context. Returns each stored observation id by name.
 */
async function logEntry(as: PilotPrincipal, athleteId: string, withNote = true) {
  sequence += 1;
  const contextId = `sparring_${Date.now()}_${sequence}`;
  const observedAt = new Date().toISOString();
  const box = (fieldKey: string) => ({ ...SESSION_TOTAL_DIMENSIONS, fieldKey });
  const rows: Array<[string, Json]> = [
    ['thrown', { kind: 'punch_attempted', value: 40, unit: 'count', dimensions: { punchType: 'Jab' } }],
    ['landed', { kind: 'punch_landed', value: 12, unit: 'count', dimensions: { punchType: 'Jab' } }],
    ['taken', { kind: 'punch_absorbed', value: 9, unit: 'count', dimensions: { opponentStance: 'Orthodox' } }],
    ['allThrown', { kind: 'punch_count', value: 90, unit: 'count', dimensions: box(SPARRING_LOG_FIELD_KEYS.allThrown) }],
    ['allLanded', { kind: 'punch_landed', value: 30, unit: 'count', dimensions: box(SPARRING_LOG_FIELD_KEYS.allLanded), keySuffix: 'session_total' }],
    ['minutes', { kind: 'active_time', value: 9, unit: 'minutes', dimensions: box(SPARRING_LOG_FIELD_KEYS.minutesWorked) }],
    ['rounds', { kind: 'round_count', value: 3, unit: 'count', dimensions: { ...SESSION_TOTAL_DIMENSIONS } }],
  ];
  const ids: Record<string, string> = {};
  for (const [name, row] of rows) {
    const { keySuffix, ...observation } = row;
    const saved = await post(as, {
      athleteId,
      contextId,
      observedAt,
      idempotencyKey: `${contextId}-${String(row.kind)}${keySuffix ? `-${String(keySuffix)}` : ''}`,
      ...observation,
    });
    expect(saved.status).toBe(200);
    ids[name] = String((saved.body.observation as Json).observationId);
  }
  if (withNote) {
    const saved = await post(as, partnerNote(athleteId, contextId, { observedAt }));
    expect(saved.status).toBe(200);
    ids.note = String((saved.body.observation as Json).observationId);
  }
  return { contextId, observedAt, ids };
}

async function partnerRows(): Promise<Array<Record<string, unknown>>> {
  return (await activeClient!.query(
    `select athlete_id, context_id, dimensions from pilot.shadow_formula_observations
      where observation_kind = 'sparring_partner_note' order by created_at`,
  )).rows;
}

/** Every stored formula result and baseline that carries the partner text anywhere in its row. */
async function markerInFormulaTables(): Promise<string[]> {
  const found: string[] = [];
  for (const table of ['shadow_formula_results', 'shadow_formula_baseline_snapshots']) {
    const rows = (await activeClient!.query(`select row_to_json(t)::text as row from pilot.${table} t`)).rows;
    for (const row of rows) {
      if (String(row.row).includes(MARKER)) found.push(table);
    }
  }
  return found;
}

async function resultCount(athleteId = ADULT): Promise<number> {
  return Number((await activeClient!.query(
    'select count(*)::int as n from pilot.shadow_formula_results where athlete_id = $1',
    [athleteId],
  )).rows[0].n);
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
  const applyFullSchema = fullSchema.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
  await adminQuery(`drop database if exists ${TEMPLATE_DB} with (force)`);
  await adminQuery(`create database ${TEMPLATE_DB}`);
  const template = new Client({ connectionString: connectionStringFor(TEMPLATE_DB) });
  await template.connect();
  try {
    await applyFullSchema(template, { infraDir: INFRA_DIR });
    for (const org of [ORG, OTHER_ORG]) {
      await template.query(
        `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
        [org],
      );
    }
    for (const [account, role, org] of [
      [COACH, 'coach', ORG],
      [ADMIN, 'organization_admin', ORG],
      [PARENT_ACCOUNT, 'parent', ORG],
      [OTHER_GYM_COACH, 'coach', OTHER_ORG],
    ] as const) {
      await template.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`,
        [account, role, org],
      );
    }
    for (const [athleteId, dob] of [[ADULT, ADULT_DOB], [MINOR, MINOR_DOB]] as const) {
      await template.query(
        `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
                                     emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Test Member', $3, 'fly', 'active', 'contact', true, $4, now(), now())`,
        [ORG, athleteId, dob, COACH],
      );
      await template.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id)
         values ($1, 'athlete', $2, 'ppbf_local', $3)`,
        [`acct-${athleteId}`, ORG, athleteId],
      );
    }
    // The same athlete id in another gym: pilot.athletes is keyed by (organization_id, athlete_id).
    await template.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
                                   emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Test Member', $3, 'fly', 'active', 'contact', true, $4, now(), now())`,
      [OTHER_ORG, ADULT, ADULT_DOB, OTHER_GYM_COACH],
    );
    // One guardian, linked to the adult and to the minor.
    await template.query(
      `insert into pilot.parents (organization_id, parent_id, account_id, full_name, email)
       values ($1, $2, $3, 'Guardian Name', 'guardian@example.test')`,
      [ORG, PARENT_ID, PARENT_ACCOUNT],
    );
    for (const athleteId of [ADULT, MINOR]) {
      await template.query(
        `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
         values ($1, $2, $3, 'mother')`,
        [ORG, PARENT_ID, athleteId],
      );
    }
  } finally {
    await template.end();
  }
});

beforeEach(async () => {
  databaseCounter += 1;
  const name = `spn_case_${databaseCounter}`;
  await adminQuery(`drop database if exists ${name} with (force)`);
  await adminQuery(`create database ${name} template ${TEMPLATE_DB}`);
  activeClient = new Client({ connectionString: connectionStringFor(name) });
  await activeClient.connect();
  mockRequirePrincipal.mockReset();
});

afterEach(async () => {
  jest.restoreAllMocks();
  await activeClient?.end();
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

describe('SPAR-3 PR b: the adult names a sparring partner', () => {
  test('an adult saves a partner note on their own entry and reads it back; staff of the gym read it', async () => {
    const entry = await logEntry(AS.adult(), ADULT);

    expect(await partnerRows()).toEqual([
      { athlete_id: ADULT, context_id: entry.contextId, dimensions: { partner: `Alex ${MARKER}` } },
    ]);

    const own = await readEntries(AS.adult(), ADULT);
    expect(own.status).toBe(200);
    expect(own.body.partner_note_allowed).toBe(true);
    const ownEntries = own.body.entries as Array<{ contextId: string; observations: Array<Json> }>;
    const note = ownEntries.find((e) => e.contextId === entry.contextId)!.observations
      .find((o) => o.kind === 'sparring_partner_note');
    expect(note).toMatchObject({ value: 1, unit: 'text_present_0_1', dimensions: { partner: `Alex ${MARKER}` } });

    for (const staff of [AS.coach(), AS.admin()]) {
      const read = await readEntries(staff, ADULT);
      expect(read.status).toBe(200);
      // The box is the athlete's own: staff are never offered it.
      expect(read.body.partner_note_allowed).toBe(false);
      expect(JSON.stringify(read.body)).toContain(MARKER);
    }
  });

  test('the name is stored trimmed (that a blank box sends nothing is a page test)', async () => {
    const entry = await logEntry(AS.adult(), ADULT, false);
    const saved = await post(AS.adult(), partnerNote(ADULT, entry.contextId, { dimensions: { partner: `  Alex ${MARKER}  ` } }));
    expect(saved.status).toBe(200);
    expect((await partnerRows()).map((row) => row.dimensions)).toEqual([{ partner: `Alex ${MARKER}` }]);
  });
});

describe('SPAR-3 PR b: no formula reads the partner note', () => {
  test('the auto-calculation over an entry with a note stores no partner text, and the note fed nothing', async () => {
    await logEntry(AS.adult(), ADULT);
    expect(await resultCount()).toBeGreaterThan(0);
    expect(await markerInFormulaTables()).toEqual([]);

    const fed = (await activeClient!.query(
      `select count(*)::int as n from pilot.shadow_formula_results r
         join pilot.shadow_formula_observations o
           on o.organization_id = r.organization_id and o.observation_kind = 'sparring_partner_note'
          and r.provenance::text like '%' || o.observation_id || '%'`,
    )).rows[0].n;
    expect(fed).toBe(0);

    const staffRead = await readResults(AS.coach(), ADULT);
    expect(staffRead.status).toBe(200);
    expect((staffRead.body.results as unknown[]).length).toBeGreaterThan(0);
    expect(JSON.stringify(staffRead.body)).not.toContain(MARKER);

    const ownRead = await readResults(AS.adult(), ADULT);
    expect(ownRead.status).toBe(200);
    expect(JSON.stringify(ownRead.body)).not.toContain(MARKER);
  });

  test('a manual run that names the note is not found and stores nothing; one over the entry\'s other ids carries no partner text', async () => {
    const entry = await logEntry(AS.adult(), ADULT);
    const before = await resultCount();

    for (const [formulaId, observationIds] of [
      ['MVP-10', Object.values(entry.ids)],
      ['MVP-04', [entry.ids.allLanded, entry.ids.taken, entry.ids.note]],
      ['MVP-10', [entry.ids.note]],
    ] as const) {
      const run = await runFormula(AS.coach(), {
        athleteId: ADULT,
        formulaId,
        observationIds,
        ...(formulaId === 'MVP-10' ? COMPLETENESS : {}),
      });
      expect([formulaId, run.status]).toEqual([formulaId, 404]);
    }
    expect(await resultCount()).toBe(before);

    const others = Object.entries(entry.ids).filter(([name]) => name !== 'note').map(([, id]) => id);
    const run = await runFormula(AS.coach(), { athleteId: ADULT, formulaId: 'MVP-10', observationIds: others, ...COMPLETENESS });
    expect(run.status).toBe(200);
    expect(JSON.stringify(run.body)).not.toContain(MARKER);
    expect(await markerInFormulaTables()).toEqual([]);
  });

  test('a correction of a number on the entry re-runs its results without the partner text', async () => {
    const entry = await logEntry(AS.adult(), ADULT);
    const fixed = await post(AS.adult(), {
      athleteId: ADULT,
      contextId: entry.contextId,
      kind: 'punch_landed',
      value: 31,
      unit: 'count',
      dimensions: { ...SESSION_TOTAL_DIMENSIONS, fieldKey: SPARRING_LOG_FIELD_KEYS.allLanded },
      observedAt: entry.observedAt,
      idempotencyKey: `${entry.contextId}-punch_landed-session_total-fix-1`,
      supersedesObservationId: entry.ids.allLanded,
    });
    expect(fixed.status).toBe(200);
    // Something was re-run: the whole-session landed count feeds MVP-04 and MVP-10.
    expect(fixed.body.recalculatedResultCount).toBeGreaterThan(0);
    expect(fixed.body.calculation).toBeUndefined();
    expect(await markerInFormulaTables()).toEqual([]);
  });

  test('a linked parent never reads the partner text: refused for the adult, and none in results once the record reads as a minor', async () => {
    await logEntry(AS.adult(), ADULT);

    // A guardian link answers nothing from 18 (guardianAccess.ts guardianLinkEnded).
    const adultRead = await readResults(AS.parent(), ADULT);
    expect(adultRead.status).toBe(403);
    expect(JSON.stringify(adultRead.body)).not.toContain(MARKER);

    // The stored date of birth corrected to a minor's: the link answers again,
    // and the note already stored must still reach no result the parent reads.
    await activeClient!.query('update pilot.athletes set dob = $3 where organization_id = $1 and athlete_id = $2', [ORG, ADULT, MINOR_DOB]);
    const minorRead = await readResults(AS.parent(), ADULT);
    expect(minorRead.status).toBe(200);
    expect((minorRead.body.results as unknown[]).length).toBeGreaterThan(0);
    expect(JSON.stringify(minorRead.body)).not.toContain(MARKER);

    // The entries read (the only one that returns the note) is never a parent's.
    expect((await readEntries(AS.parent(), ADULT)).status).toBe(403);
  });
});

describe('FORMULAKIND-1: no free-text kind reaches a formula result', () => {
  // A minor's recovery note and pain detail, as the sparring page and the
  // pain card send them, in the minor's own sparring entry. The marker is
  // looked for everywhere a formula result can carry it.
  const FK_MARKER = 'ZQX7FREETEXT';

  async function minorEntryWithFreeText() {
    const entry = await logEntry(AS.minor(), MINOR, false);
    const freeText: Record<string, string> = {};
    for (const [name, row] of [
      ['recovery', { kind: 'recovery_notes', value: 1, unit: 'text_present_0_1', dimensions: { notes: `Sore wrist ${FK_MARKER}` } }],
      ['pain', { kind: 'pain_report', value: 3, unit: 'severity_1_10', dimensions: { location: `Wrist ${FK_MARKER}`, painType: `Sharp ${FK_MARKER}`, injuryFlag: true } }],
    ] as const) {
      const saved = await post(AS.minor(), {
        athleteId: MINOR,
        contextId: entry.contextId,
        observedAt: entry.observedAt,
        idempotencyKey: `${entry.contextId}-${row.kind}`,
        ...row,
      });
      expect([name, saved.status]).toEqual([name, 200]);
      freeText[name] = String((saved.body.observation as Json).observationId);
    }
    return { ...entry, freeText };
  }

  test('a coach\'s manual MVP-10 naming a recovery note or a pain report is not found, and a linked parent reads none of the text', async () => {
    const entry = await minorEntryWithFreeText();
    // Detection still ran over the entry (no registered formula consumes either kind).
    const detected = await resultCount(MINOR);
    expect(detected).toBeGreaterThan(0);

    const boxes = [entry.ids.allThrown, entry.ids.allLanded, entry.ids.minutes];
    for (const [name, id] of Object.entries(entry.freeText)) {
      for (const observationIds of [[...boxes, id], [id]]) {
        const run = await runFormula(AS.coach(), { athleteId: MINOR, formulaId: 'MVP-10', observationIds, ...COMPLETENESS });
        expect([name, observationIds.length, run.status]).toEqual([name, observationIds.length, 404]);
        expect(JSON.stringify(run.body)).not.toContain(FK_MARKER);
      }
    }
    expect(await resultCount(MINOR)).toBe(detected);

    const stored = (await activeClient!.query(
      `select count(*)::int as n from pilot.shadow_formula_results where provenance::text like '%' || $1 || '%'`,
      [FK_MARKER],
    )).rows[0].n;
    expect(stored).toBe(0);

    for (const reader of [AS.parent(), AS.coach(), AS.minor()]) {
      const read = await readResults(reader, MINOR);
      expect(read.status).toBe(200);
      expect((read.body.results as unknown[]).length).toBeGreaterThan(0);
      expect(JSON.stringify(read.body)).not.toContain(FK_MARKER);
    }

    // Positive control: the same coach's run over the entry's own boxes is
    // accepted for the minor, so the 404s above are the kind, not access.
    const boxesOnly = await runFormula(AS.coach(), { athleteId: MINOR, formulaId: 'MVP-10', observationIds: boxes, ...COMPLETENESS });
    expect(boxesOnly.status).toBe(200);
    expect(JSON.stringify((await readResults(AS.parent(), MINOR)).body)).not.toContain(FK_MARKER);
  });
});

describe('SPAR-3 PR b: who may write a partner note', () => {
  test('a minor, staff, a parent, another athlete and another gym are refused, and nothing is stored', async () => {
    const minorEntry = await logEntry(AS.minor(), MINOR, false);
    const adultEntry = await logEntry(AS.adult(), ADULT, false);

    const NOT_ADULT = 'Only an adult athlete names a sparring partner, on their own log.';
    const attempts: Array<[PilotPrincipal, string, string, Json]> = [
      [AS.minor(), MINOR, minorEntry.contextId, { ok: false, error: NOT_ADULT }],
      [AS.coach(), ADULT, adultEntry.contextId, { ok: false, error: NOT_ADULT }],
      [AS.admin(), ADULT, adultEntry.contextId, { ok: false, error: NOT_ADULT }],
      [AS.coach(), MINOR, minorEntry.contextId, { ok: false, error: NOT_ADULT }],
      // A parent is refused by role before anything is read.
      [AS.parent(), MINOR, minorEntry.contextId, { error: 'Forbidden: role not allowed' }],
      [AS.parent(), ADULT, adultEntry.contextId, { error: 'Forbidden: role not allowed' }],
      [AS.minor(), ADULT, adultEntry.contextId, { error: 'Forbidden: athlete cannot access another athlete record' }],
      // The other gym's coach reaches that gym's own athlete under the same id,
      // and is refused there as staff.
      [AS.otherGymCoach(), ADULT, adultEntry.contextId, { ok: false, error: NOT_ADULT }],
    ];
    for (const [as, athleteId, contextId, answer] of attempts) {
      const refused = await post(as, partnerNote(athleteId, contextId));
      expect([as.accountId, athleteId, refused]).toEqual([as.accountId, athleteId, { status: 403, body: answer }]);
    }
    expect(await partnerRows()).toEqual([]);

    // The minor is not offered the box.
    const read = await readEntries(AS.minor(), MINOR);
    expect(read.status).toBe(200);
    expect(read.body.partner_note_allowed).toBe(false);
  });

  test('the refusals answer the same words for a minor and for staff', async () => {
    const minorEntry = await logEntry(AS.minor(), MINOR, false);
    const adultEntry = await logEntry(AS.adult(), ADULT, false);
    const answers = [
      await post(AS.minor(), partnerNote(MINOR, minorEntry.contextId)),
      await post(AS.coach(), partnerNote(ADULT, adultEntry.contextId)),
    ];
    for (const answer of answers) {
      expect(answer).toEqual({
        status: 403,
        body: { ok: false, error: 'Only an adult athlete names a sparring partner, on their own log.' },
      });
    }
  });

  test("another gym's staff read none of it (the same athlete id there is that gym's own record)", async () => {
    await logEntry(AS.adult(), ADULT);
    const read = await readEntries(AS.otherGymCoach(), ADULT);
    expect(JSON.stringify(read.body)).not.toContain(MARKER);
    const results = await readResults(AS.otherGymCoach(), ADULT);
    expect(JSON.stringify(results.body)).not.toContain(MARKER);
  });
});

describe('SPAR-3 PR b: the recent-entries list (reviewer findings)', () => {
  test('a partner note alone is not an entry and takes no place in the list; two notes on one entry read in a fixed order', async () => {
    const first = await logEntry(AS.adult(), ADULT);
    // A note on a sparring context holding no number, sent straight to the API.
    const lone = `sparring_${Date.now()}_lone`;
    expect((await post(AS.adult(), partnerNote(ADULT, lone, { observedAt: new Date(Date.now() + 60_000).toISOString() }))).status).toBe(200);
    // A second note on the first entry, stored after its first.
    expect((await post(AS.adult(), partnerNote(ADULT, first.contextId, {
      dimensions: { partner: 'Second name' },
      idempotencyKey: `${first.contextId}-second-note`,
    }))).status).toBe(200);

    mockRequirePrincipal.mockResolvedValue(AS.adult());
    const response = await observationsGET(new NextRequest(
      `http://localhost/api/pilot/shadow/formulas/observations?athlete_id=${ADULT}&limit=1`,
    ));
    const entries = (await response.json() as { entries: Array<{ contextId: string; observations: Json[] }> }).entries;
    expect(entries.map((entry) => entry.contextId)).toEqual([first.contextId]);
    const notes = entries[0].observations.filter((o) => o.kind === 'sparring_partner_note').map((o) => (o.dimensions as Json).partner);
    expect(notes).toEqual([`Alex ${MARKER}`, 'Second name']);
  });

  test("another athlete's partner-note id named as replaced is the store's not-found, not the partner-note refusal", async () => {
    const entry = await logEntry(AS.adult(), ADULT);
    const other = await logEntry(AS.minor(), MINOR, false);
    const answer = await post(AS.minor(), {
      athleteId: MINOR,
      contextId: other.contextId,
      kind: 'punch_landed',
      value: 5,
      unit: 'count',
      dimensions: { punchType: 'Jab' },
      observedAt: other.observedAt,
      idempotencyKey: `${other.contextId}-cross-fix`,
      supersedesObservationId: entry.ids.note,
    });
    expect(answer.status).toBe(404);
    expect(JSON.stringify(answer.body)).not.toContain('partner');
  });

  test("F-09: another athlete's weight or check-in entry named as replaced answers exactly as an unknown id", async () => {
    for (const [id, org, kind, unit, value] of [
      ['obs-weight', ORG, 'body_weight', 'kilograms', 60],
      ['obs-check-in', ORG, 'numeric', 'hours', 8],
      // The same athlete id in another gym (see the template above).
      ['obs-elsewhere-weight', OTHER_ORG, 'body_weight', 'kilograms', 60],
      ['obs-elsewhere-check-in', OTHER_ORG, 'numeric', 'hours', 8],
    ] as const) {
      await activeClient!.query(
        `insert into pilot.shadow_formula_observations
           (observation_id, organization_id, athlete_id, context_id, observation_kind, numeric_value, unit, observed_at,
            source_type, source_quality, source_reference_id, idempotency_key)
         values ($1, $2, $3, 'check-in:ci-adult', $4, $5, $6, now(), 'manual', 'moderate', $1, $1)`,
        [id, org, ADULT, kind, value, unit],
      );
    }
    const correction = (athleteId: string, supersedesObservationId: string) => ({
      athleteId,
      contextId: 'sparring_f09',
      kind: 'punch_landed',
      value: 5,
      unit: 'count',
      dimensions: { punchType: 'Jab' },
      observedAt: new Date().toISOString(),
      idempotencyKey: `f09-${supersedesObservationId}`,
      supersedesObservationId,
    });
    for (const as of [AS.minor(), AS.coach()]) {
      const unknown = await post(as, correction(MINOR, 'no-such-observation'));
      expect(unknown).toEqual({ status: 404, body: { error: 'Not found' } });
      expect(await post(as, correction(MINOR, 'obs-weight'))).toEqual(unknown);
      expect(await post(as, correction(MINOR, 'obs-check-in'))).toEqual(unknown);
    }
    // Another gym's entries are not this athlete's, though the athlete id is the same.
    for (const id of ['obs-elsewhere-weight', 'obs-elsewhere-check-in']) {
      expect(await post(AS.adult(), correction(ADULT, id))).toEqual({ status: 404, body: { error: 'Not found' } });
    }
    // The athlete whose entries they are still gets the sentence that says where to correct them.
    expect((await post(AS.adult(), correction(ADULT, 'obs-weight'))).status).toBe(409);
    expect((await post(AS.adult(), correction(ADULT, 'obs-check-in'))).status).toBe(409);
  });
});

describe('SPAR-3 PR b: what a partner note is', () => {
  test('a malformed note is 400 and nothing is stored', async () => {
    const entry = await logEntry(AS.adult(), ADULT, false);
    const ctx = entry.contextId;
    const malformed: Json[] = [
      { dimensions: { partner: 'x'.repeat(81) } },
      { dimensions: { partner: '   ' } },
      { dimensions: {} },
      { dimensions: undefined },
      { value: 0 },
      { value: null },
      { value: 2 },
      { unit: 'count' },
      { dimensions: { partner: 'Alex', athleteId: ADULT } },
      { dimensions: { partner: 7 } },
      { contextId: `pain_${Date.now()}` },
      { contextId: `checkin_${Date.now()}` },
    ];
    for (const [index, overrides] of malformed.entries()) {
      const answer = await post(AS.adult(), partnerNote(ADULT, ctx, {
        idempotencyKey: `${ctx}-bad-${index}`,
        ...overrides,
      }));
      expect([index, answer.status]).toEqual([index, 400]);
    }
    // As a correction of a number on the entry.
    const asCorrection = await post(AS.adult(), partnerNote(ADULT, ctx, {
      idempotencyKey: `${ctx}-bad-fix`,
      supersedesObservationId: entry.ids.thrown,
    }));
    expect(asCorrection.status).toBe(400);
    expect(await partnerRows()).toEqual([]);
  });

  test('exactly 80 characters saves', async () => {
    const entry = await logEntry(AS.adult(), ADULT, false);
    const answer = await post(AS.adult(), partnerNote(ADULT, entry.contextId, { dimensions: { partner: 'y'.repeat(80) } }));
    expect(answer.status).toBe(200);
  });

  test('a partner note is never corrected: replacing it with a number is 409 and nothing is stored', async () => {
    const entry = await logEntry(AS.adult(), ADULT);
    const countBefore = Number((await activeClient!.query('select count(*)::int as n from pilot.shadow_formula_observations')).rows[0].n);
    const answer = await post(AS.adult(), {
      athleteId: ADULT,
      contextId: entry.contextId,
      kind: 'recovery_notes',
      value: 1,
      unit: 'text_present_0_1',
      dimensions: { notes: 'replaced' },
      observedAt: entry.observedAt,
      idempotencyKey: `${entry.contextId}-replace-note`,
      supersedesObservationId: entry.ids.note,
    });
    expect(answer).toEqual({ status: 409, body: { ok: false, error: 'A sparring partner note is not corrected.' } });
    const countAfter = Number((await activeClient!.query('select count(*)::int as n from pilot.shadow_formula_observations')).rows[0].n);
    expect(countAfter).toBe(countBefore);
  });
});

describe('the coach-set sparring cap on a staff save (OD-2026-10-04-004: warn, never block)', () => {
  const NOTE = 'ZQX8PRIVATE staff words';

  beforeEach(async () => {
    await activeClient!.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
       values ($1, $3, 'coach', true), ($2, $3, 'organization_admin', true)
       on conflict (account_id, organization_id) do update set role = excluded.role, active_flag = true`,
      [COACH, ADMIN, ORG],
    );
  });

  async function setCap(org: string, athleteId: string, stage: string | null, most: number | null) {
    await activeClient!.query(
      `insert into pilot.athlete_contact_caps
         (organization_id, cap_id, athlete_id, highest_allowed_stage, max_hard_open_sessions_per_7_days, note,
          set_by_account_id, set_by_role)
       values ($1, gen_random_uuid(), $2, $3, $4, $5, $6, 'coach')`,
      [org, athleteId, stage, most, NOTE, org === ORG ? COACH : OTHER_GYM_COACH],
    );
  }

  async function logContact(as: PilotPrincipal, athleteId: string, value: number | null = 2, kind = 'contact_level') {
    sequence += 1;
    const body = {
      athleteId, contextId: `sparring_cap_${sequence}`, kind, value, unit: kind === 'contact_level' ? 'level_0_3' : 'count',
      dimensions: { opponentStance: 'Orthodox' }, observedAt: new Date().toISOString(), idempotencyKey: `sparring_cap_${sequence}-${kind}`,
    };
    const answer = await post(as, body);
    const stored = (await activeClient!.query(
      'select 1 from pilot.shadow_formula_observations where organization_id = $1 and athlete_id = $2 and idempotency_key = $3',
      [as.organizationId, athleteId, body.idempotencyKey],
    )).rows.length;
    return { ...answer, sent: body, stored };
  }

  test.each([['a minor', MINOR], ['an adult', ADULT]])('%s over a cap of no contact: saved, the cap shown, the private note not sent', async (_who, athleteId) => {
    await setCap(ORG, athleteId, 'none', null);
    const answer = await logContact(AS.coach(), athleteId);
    expect([answer.status, answer.stored]).toEqual([200, 1]);
    const check = { warnings: [{
      kind: 'stage_above_cap',
      message: "Above this athlete's cap: contact was recorded; the coach-set highest stage is No contact. Saved. The coach decides.",
    }] };
    expect(answer.body.cap_check).toEqual(check);
    expect(JSON.stringify(answer.body)).not.toMatch(/ZQX8PRIVATE|cap_id|set_by/);
    // The same key again: the same row, the same answer.
    const again = await post(AS.coach(), answer.sent);
    expect([again.status, again.body.cap_check]).toEqual([200, check]);
  });

  test('a cap the log cannot be held against is shown, and said to be unchecked', async () => {
    await setCap(ORG, MINOR, 'light_technical', 1);
    for (const value of [3, null]) {
      const answer = await logContact(AS.coach(), MINOR, value);
      expect([answer.status, answer.stored]).toEqual([200, 1]);
      expect(answer.body.cap_check).toEqual({ warnings: [{
        kind: 'stage_not_recorded',
        message: 'No contact stage was recorded, so this entry cannot be checked against the cap (highest stage: Light technical '
          + 'contact; at most 1 hard or open sparring sessions in any 7 days). Saved. The coach decides.',
      }] });
    }
  });

  test('punches taken and rounds with contact are contact, whatever the level says: over a cap of no contact, on the log and as a fix', async () => {
    await setCap(ORG, MINOR, 'none', null);
    const over = { warnings: [expect.objectContaining({ kind: 'stage_above_cap' })] };
    const none = await logContact(AS.coach(), MINOR, 0, 'punch_absorbed');
    expect([none.stored, none.body]).toEqual([1, expect.not.objectContaining({ cap_check: expect.anything() })]);
    expect((await logContact(AS.coach(), MINOR, 4, 'punch_absorbed')).body.cap_check).toEqual(over);
    expect((await logContact(AS.coach(), MINOR, 3, 'contact_rounds')).body.cap_check).toEqual(over);
    expect((await logContact(AS.coach(), MINOR, null, 'contact_rounds')).body).not.toHaveProperty('cap_check');
    const fix = await post(AS.coach(), {
      ...none.sent, value: 6, idempotencyKey: `${none.sent.idempotencyKey}-fix`, supersedesObservationId: (none.body.observation as Json).observationId,
    });
    expect([fix.status, fix.body.cap_check]).toEqual([200, over]);
    expect(JSON.stringify((await logContact(AS.minor(), MINOR, 4, 'punch_absorbed')).body)).not.toMatch(/\bcap\b|cap_check/);
  });

  test('contact not answered against a cap of no contact: not checked, never "over"; a gym admin is told as a coach is', async () => {
    await setCap(ORG, MINOR, 'none', null);
    expect((await logContact(AS.coach(), MINOR, null)).body.cap_check).toEqual({ warnings: [expect.objectContaining({ kind: 'stage_not_recorded' })] });
    const byAdmin = await logContact(AS.admin(), MINOR, 1);
    expect([byAdmin.status, byAdmin.body.cap_check]).toEqual([200, { warnings: [expect.objectContaining({ kind: 'stage_above_cap' })] }]);
  });

  test('no cap set, a cleared cap, another athlete\'s cap and another gym\'s: no warning', async () => {
    await setCap(ORG, MINOR, 'none', 0);
    await setCap(OTHER_ORG, ADULT, 'none', 0);
    expect((await logContact(AS.coach(), ADULT)).body.cap_check).toEqual({ warnings: [] });
    await setCap(ORG, ADULT, 'none', 0);
    await setCap(ORG, ADULT, null, null);
    expect((await logContact(AS.coach(), ADULT)).body.cap_check).toEqual({ warnings: [] });
  });

  test('an athlete\'s own save is stored and says nothing of the cap: it is a staff-only field', async () => {
    await setCap(ORG, MINOR, 'none', 0);
    const own = await logContact(AS.minor(), MINOR);
    expect([own.status, own.stored]).toEqual([200, 1]);
    expect(JSON.stringify(own.body)).not.toMatch(/\bcap\b|cap_check|ZQX8PRIVATE/);
  });
});
