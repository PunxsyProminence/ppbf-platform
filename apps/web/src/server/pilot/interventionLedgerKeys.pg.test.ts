// Real PostgreSQL proof that the intervention ledger records what the lesson reader needs
// (SIA-05 and SIA-19): the behaviour a protocol targets, the setting the work was trained in, when
// it started, and the coach decision behind it. Driven through the real protocol and
// execution routes, with the screens' bodies and the new fields in them; every value is read back from the row.
//
// The schema is production's: the base file and every migration in deploy order. All people here are
// made up. Spins up the disposable local embedded Postgres the other suites use. It never connects to
// production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import type { PilotPrincipal } from './auth';
import { closePool } from './db';
import { requirePrincipal } from './http';
import { getExecutionAthlete } from './interventionExecutions';
import { getProtocolAthlete } from './interventionProtocols';
import { readLessonLedgerInputs } from './lessonLedgerInputs';

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-intervention-ledger-keys-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DB_NAME = 'intervention_ledger_keys';

// Jest rewrites a bare import() into require(), which cannot load an .mjs file (activityLog.pg.test.ts).
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-ledger';
const OTHER_ORG = 'org-ledger-elsewhere';
const COACH = 'acct-ledger-coach';
const SECOND_COACH = 'acct-ledger-second-coach';
const OTHER_COACH = 'acct-ledger-elsewhere-coach';
const ATHLETE = 'ath-ledger-1';
const TEAMMATE = 'ath-ledger-2';
const OTHER_ORG_ATHLETE = 'ath-ledger-elsewhere';
const RUN = 'run-ledger-live';
const RUN_BEGAN_MS_AGO = 60 * 60 * 1000;

const EXECUTIONS = '/api/pilot/coach/intervention-executions';
const PROTOCOLS = '/api/pilot/coach/intervention-protocols';
const OPEN_SPARRING = 'context:open_sparring';
const OPEN_FLOOR = 'context:open_floor';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let executions: typeof import('@/app/api/pilot/coach/intervention-executions/route');
let protocols: typeof import('@/app/api/pilot/coach/intervention-protocols/route');
let decisions: typeof import('@/app/api/pilot/shadow/decisions/route');
/** Runs a request as another account of the same gym. */
let asSecondCoach: <T>(act: () => Promise<T>) => Promise<T>;
let decisionId: string;
let teammatesDecisionId: string;
let otherGymsDecisionId: string;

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

async function fileDecision(organizationId: string, athleteId: string, accountId: string): Promise<string> {
  const { rows } = await db.query<{ decision_id: string }>(
    `insert into pilot.shadow_decisions
       (organization_id, athlete_id, decision_text, expected_outcome, decided_by_account_id, decided_by_role)
     values ($1, $2, 'fixture decision', 'fixture outcome', $3, 'coach') returning decision_id`,
    [organizationId, athleteId, accountId],
  );
  return rows[0].decision_id;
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
    }, 170_000);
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
  await admin.query(`create database ${DB_NAME}`);
  await admin.end();
  db = new Client({ connectionString: connectionStringFor(DB_NAME) });
  await db.connect();
  const { applyFullSchema } = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (applyFullSchema as (client: Client, options: { infraDir: string }) => Promise<unknown>)(db, { infraDir: INFRA_DIR });

  for (const [org, coach, athletes] of [
    [ORG, COACH, [ATHLETE, TEAMMATE]], [OTHER_ORG, OTHER_COACH, [OTHER_ORG_ATHLETE]],
  ] as const) {
    await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
    await db.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [coach, org],
    );
    // The name list admits a name only from a coach of the gym.
    await db.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role) values ($1, $2, 'coach')`,
      [coach, org],
    );
    for (const athlete of athletes) {
      await db.query(
        `insert into pilot.athletes
           (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Fixture Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
        [org, athlete, coach],
      );
    }
  }
  await db.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
    [SECOND_COACH, ORG],
  );
  for (const [org, key, status] of [
    [ORG, 'hands_drop', 'active'], [ORG, 'late_reset', 'active'], [ORG, 'old_name', 'active'],
    [ORG, 'retired_name', 'retired'], [OTHER_ORG, 'elsewhere_name', 'active'],
  ]) {
    await db.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, status, created_by_account_id)
       values ($1, $2, 'fixture ' || $2, 'SK-STANCE-01', $3, $4)`,
      [org, key, status, org === ORG ? COACH : OTHER_COACH],
    );
  }
  // A live plain session: one with no script behind it.
  await db.query(
    `insert into pilot.session_script_runs (organization_id, run_id, delivered_by_account_id, delivered_on, run_state, started_at)
     values ($1, $2, $3, current_date, 'in_progress', now() - $4 * interval '1 millisecond')`,
    [ORG, RUN, COACH, RUN_BEGAN_MS_AGO],
  );
  decisionId = await fileDecision(ORG, ATHLETE, COACH);
  teammatesDecisionId = await fileDecision(ORG, TEAMMATE, COACH);
  otherGymsDecisionId = await fileDecision(OTHER_ORG, OTHER_ORG_ATHLETE, OTHER_COACH);

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it).
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  const principal: PilotPrincipal = {
    accountId: COACH, role: 'coach', organizationId: ORG, athleteId: null, sessionToken: 'fixture', authProvider: 'microsoft',
  };
  (requirePrincipal as jest.Mock).mockResolvedValue(principal);
  asSecondCoach = async (act) => {
    (requirePrincipal as jest.Mock).mockResolvedValue({ ...principal, accountId: SECOND_COACH, role: 'admin' });
    try {
      return await act();
    } finally {
      (requirePrincipal as jest.Mock).mockResolvedValue(principal);
    }
  };
  executions = await import('@/app/api/pilot/coach/intervention-executions/route');
  protocols = await import('@/app/api/pilot/coach/intervention-protocols/route');
  decisions = await import('@/app/api/pilot/shadow/decisions/route');
});

afterAll(async () => {
  await closePool();
  await db?.end();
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

afterEach(() => {
  jest.restoreAllMocks();
});

/* ---------------------------------------------------------- the requests -- */

type Body = Record<string, unknown>;
interface Answer {
  status: number;
  body: { item?: Record<string, unknown>; items?: Body[]; replayed?: boolean; error?: string; code?: string };
}

async function send(handler: (request: NextRequest) => Promise<Response>, url: string, method: 'POST' | 'PATCH', body: Body): Promise<Answer> {
  const response = await handler(new NextRequest(`http://localhost${url}`, {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
  return { status: response.status, body: (await response.json()) as Answer['body'] };
}

// The protocol form's body (app/coach/intervention-protocols/page.tsx).
const PROTOCOL_FORM = {
  title: 'Fixture protocol', target_problem: 'fixture', hypothesis: 'fixture', intervention_description: 'fixture',
  intended_task_context: '', expected_outcome: 'fixture', contradicting_evidence: '', alternative_explanations: '',
  evaluation_plan: '', intended_exposure: {},
};
const fileProtocol = (body: Body) => send(protocols.POST, PROTOCOLS, 'POST', { ...PROTOCOL_FORM, athlete_id: ATHLETE, ...body });
const reviseProtocol = (protocolId: unknown, body: Body) =>
  send(protocols.PATCH, PROTOCOLS, 'PATCH', { ...PROTOCOL_FORM, action: 'revise', protocol_id: protocolId, ...body });

// The start, record, close and correction bodies of app/coach/intervention-executions/page.tsx.
const start = (body: Body) => send(executions.POST, EXECUTIONS, 'POST', { athlete_id: ATHLETE, protocol_id: protocolId, ...body });
const patch = (body: Body) => send(executions.PATCH, EXECUTIONS, 'PATCH', body);
const record = (executionId: unknown, body: Body = {}) => patch({ action: 'record', execution_id: executionId, ...body });
const close = (executionId: unknown, body: Body = {}) => patch({
  action: 'close', execution_id: executionId, outcome: 'completed', adherence: 'delivered_as_planned',
  trained_context: 'controlled', deviations: '', deviation_reason: '', stop_change_reason: '', notes: '', actual_exposure: {}, ...body,
});
const correct = (executionId: unknown, body: Body = {}) =>
  patch({ action: 'correct', execution_id: executionId, correction_reason: 'fixture correction', ...body });

interface LedgerRow {
  trained_task_context_key: string | null; actual_start: Date | null; actual_end: Date | null; decision_id: string | null; status: string;
}
async function rowOf(executionId: unknown): Promise<LedgerRow> {
  const { rows } = await db.query<LedgerRow>(
    `select trained_task_context_key, actual_start, actual_end, decision_id, status
       from pilot.intervention_executions where organization_id = $1 and execution_id = $2`,
    [ORG, executionId],
  );
  return rows[0];
}
async function behaviourOf(id: unknown): Promise<string | null> {
  const { rows } = await db.query<{ behaviour_key: string | null }>(
    'select behaviour_key from pilot.intervention_protocols where organization_id = $1 and protocol_id = $2', [ORG, id],
  );
  return rows[0].behaviour_key;
}
async function countOf(table: 'intervention_executions' | 'intervention_protocols'): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from pilot.${table} where organization_id = $1`, [ORG]);
  return rows[0].n;
}
/** A write that must be refused and must leave the table as it was. */
async function refused(table: Parameters<typeof countOf>[0], write: () => Promise<Answer>): Promise<Answer> {
  const before = await countOf(table);
  const answer = await write();
  expect(await countOf(table)).toBe(before);
  return answer;
}
/** The gaps the lesson reader names, and the intervention it hands the engine. */
async function lessonOf(executionId: unknown) {
  const inputs = await readLessonLedgerInputs(ORG, executionId as string);
  return { gaps: inputs?.gaps, intervention: inputs?.intervention };
}

let protocolId: string;
beforeEach(async () => {
  const filed = await fileProtocol({ behaviour_key: 'hands_drop' });
  expect(filed.status).toBe(200);
  protocolId = filed.body.item?.protocol_id as string;
});

const EARLIER = '2026-01-15T17:30';
const EARLIER_INSTANT = '2026-01-15T22:30:00.000Z';

/* ------------------------------------------------------------- the point -- */

describe('what the lesson reader is given', () => {
  test('started now with a setting and a decision, then closed: no gap, and the decision is there', async () => {
    const before = Date.now();
    const started = await start({ started_ms_ago: 0, trained_task_context_key: OPEN_SPARRING, decision_id: decisionId, request_key: randomUUID() });
    const after = Date.now();
    expect(started.status).toBe(200);
    const id = started.body.item?.execution_id;
    expect(started.body.item).toMatchObject({ trained_task_context_key: OPEN_SPARRING, decision_id: decisionId });
    const row = await rowOf(id);
    expect(row).toMatchObject({ trained_task_context_key: OPEN_SPARRING, decision_id: decisionId });
    expect(row.actual_start!.getTime()).toBeGreaterThanOrEqual(before);
    expect(row.actual_start!.getTime()).toBeLessThanOrEqual(after);

    expect((await close(id, { expected_row_version: started.body.item?.row_version })).status).toBe(200);
    const { gaps, intervention } = await lessonOf(id);
    expect(gaps).toEqual([]);
    expect(intervention).toMatchObject({
      behaviourKey: 'hands_drop', trainedTaskContextKey: OPEN_SPARRING, startedAt: row.actual_start!.toISOString(), decisionId,
    });
  });

  test('started with nothing said, the setting and the start given at the close and the decision never: no gap, no decision', async () => {
    const started = await start({});
    const id = started.body.item?.execution_id;
    expect((await lessonOf(id)).gaps).toEqual(expect.arrayContaining(['NO_TRAINED_TASK_CONTEXT', 'NO_ACTUAL_START']));
    expect((await close(id, { trained_task_context_key: OPEN_FLOOR, actual_start: EARLIER })).status).toBe(200);
    const { gaps, intervention } = await lessonOf(id);
    expect(gaps).toEqual([]);
    expect(intervention).toMatchObject({ trainedTaskContextKey: OPEN_FLOOR, startedAt: EARLIER_INSTANT, decisionId: null });
  });

  test('a correction carries the setting, the start and the decision when it says nothing about them', async () => {
    const started = await start({ actual_start: EARLIER, trained_task_context_key: OPEN_SPARRING, decision_id: decisionId });
    const closed = await close(started.body.item?.execution_id);
    const corrected = await correct(closed.body.item?.execution_id, { notes: 'fixture' });
    expect(corrected.status).toBe(200);
    const id = corrected.body.item?.execution_id;
    expect(id).not.toBe(closed.body.item?.execution_id);
    expect(await rowOf(id)).toMatchObject({
      trained_task_context_key: OPEN_SPARRING, actual_start: new Date(EARLIER_INSTANT), decision_id: decisionId, status: 'completed',
    });
    expect(await lessonOf(id)).toMatchObject({ gaps: [], intervention: { decisionId } });
  });

  test('a correction can answer what the record never said', async () => {
    const started = await start({});
    const closed = await close(started.body.item?.execution_id);
    const corrected = await correct(closed.body.item?.execution_id, { trained_task_context_key: OPEN_SPARRING, actual_start: EARLIER });
    expect(corrected.status).toBe(200);
    expect((await lessonOf(corrected.body.item?.execution_id)).gaps).toEqual([]);
    // The version it replaced keeps what it said.
    expect(await rowOf(closed.body.item?.execution_id)).toMatchObject({ trained_task_context_key: null, actual_start: null, status: 'superseded' });
  });

  test('with the exact bodies the protocol form and The Work send (their page tests pin them), a revision, start, close and correction leave no gap', async () => {
    const text = {
      title: 'Fixture protocol', target_problem: 'fixture', hypothesis: 'fixture', intervention_description: 'fixture', intended_task_context: '',
      expected_outcome: 'fixture', contradicting_evidence: '', alternative_explanations: '', evaluation_plan: '',
    };
    const filed = await send(protocols.POST, PROTOCOLS, 'POST', { ...text, athlete_id: ATHLETE, intended_exposure: {} });
    // A protocol saved with no behaviour is given one by a revision.
    const revised = await send(protocols.PATCH, PROTOCOLS, 'PATCH', {
      action: 'revise', protocol_id: filed.body.item?.protocol_id, ...text, intended_exposure: {}, behaviour_key: 'late_reset',
    });
    const started = await send(executions.POST, EXECUTIONS, 'POST', {
      athlete_id: ATHLETE, protocol_id: revised.body.item?.protocol_id, request_key: randomUUID(),
      trained_task_context_key: OPEN_SPARRING, decision_id: decisionId, started_ms_ago: 0,
    });
    expect(started.status).toBe(200);
    const facts = { adherence: 'delivered_as_planned', trained_context: 'controlled', deviations: '', stop_change_reason: '', notes: '', actual_exposure: {} };
    const closed = await send(executions.PATCH, EXECUTIONS, 'PATCH', {
      action: 'close', execution_id: started.body.item?.execution_id, expected_row_version: started.body.item?.row_version,
      outcome: 'completed', deviation_reason: '', ...facts, trained_task_context_key: OPEN_FLOOR,
    });
    expect(closed.status).toBe(200);
    const corrected = await send(executions.PATCH, EXECUTIONS, 'PATCH', {
      action: 'correct', execution_id: closed.body.item?.execution_id, expected_row_version: closed.body.item?.row_version,
      correction_reason: 'fixture', outcome: 'completed', ...facts, actual_start: EARLIER,
    });
    expect(corrected.status).toBe(200);
    expect(await lessonOf(corrected.body.item?.execution_id)).toMatchObject({
      gaps: [],
      intervention: { behaviourKey: 'late_reset', trainedTaskContextKey: OPEN_FLOOR, startedAt: EARLIER_INSTANT, decisionId },
    });
  });

  test('with the fields the live console keeps and sends late (its own tests pin its body), then a close on The Work, no gap is left', async () => {
    const protocol = await send(protocols.POST, PROTOCOLS, 'POST', {
      title: 'Fixture protocol', target_problem: 'fixture', hypothesis: 'fixture', intervention_description: 'fixture', intended_task_context: '',
      expected_outcome: 'fixture', contradicting_evidence: '', alternative_explanations: '', evaluation_plan: '',
      athlete_id: ATHLETE, intended_exposure: {}, behaviour_key: 'late_reset',
    });
    const late = 15 * 60_000;
    const sentAt = Date.now();
    const started = await send(executions.POST, EXECUTIONS, 'POST', {
      athlete_id: ATHLETE, protocol_id: protocol.body.item?.protocol_id, session_run_id: RUN, request_key: randomUUID(), made_by_account_id: COACH,
      trained_task_context_key: OPEN_SPARRING, decision_id: decisionId, started_ms_ago: late,
    });
    expect(started.status).toBe(200);
    const tapped = new Date(String(started.body.item?.actual_start)).getTime();
    expect(tapped).toBeGreaterThanOrEqual(sentAt - late);
    expect(tapped).toBeLessThanOrEqual(Date.now() - late);
    const closed = await send(executions.PATCH, EXECUTIONS, 'PATCH', {
      action: 'close', execution_id: started.body.item?.execution_id, expected_row_version: started.body.item?.row_version,
      outcome: 'completed', deviation_reason: '', adherence: 'delivered_as_planned', trained_context: 'controlled', deviations: '',
      stop_change_reason: '', notes: '', actual_exposure: {},
    });
    expect(closed.status).toBe(200);
    expect(await lessonOf(closed.body.item?.execution_id)).toMatchObject({
      gaps: [],
      intervention: { behaviourKey: 'late_reset', trainedTaskContextKey: OPEN_SPARRING, decisionId },
    });
  });

  test('the bodies the screens sent before these fields existed write the same row, with nothing made up', async () => {
    const protocol = await fileProtocol({});
    expect(await behaviourOf(protocol.body.item?.protocol_id)).toBeNull();
    const started = await start({ protocol_id: protocol.body.item?.protocol_id, request_key: randomUUID() });
    const id = started.body.item?.execution_id;
    expect((await close(id)).status).toBe(200);
    expect(await rowOf(id)).toMatchObject({ trained_task_context_key: null, actual_start: null, decision_id: null, status: 'completed' });
    expect((await lessonOf(id)).gaps).toEqual(['NO_BEHAVIOUR_KEY', 'NO_TRAINED_TASK_CONTEXT', 'NO_ACTUAL_START']);
  });
});

/* --------------------------------------------------------- the behaviour -- */

describe('the behaviour a protocol targets', () => {
  test('is stored, and carried by a revision that does not mention it', async () => {
    expect(await behaviourOf(protocolId)).toBe('hands_drop');
    const revised = await reviseProtocol(protocolId, {});
    expect(revised.status).toBe(200);
    expect(revised.body.item?.behaviour_key).toBe('hands_drop');
    expect(await behaviourOf(revised.body.item?.protocol_id)).toBe('hands_drop');
  });

  test('is changed by a revision that names another, and cleared by null; the old version keeps its own', async () => {
    const changed = await reviseProtocol(protocolId, { behaviour_key: 'late_reset' });
    expect(await behaviourOf(changed.body.item?.protocol_id)).toBe('late_reset');
    expect(await behaviourOf(protocolId)).toBe('hands_drop');
    const cleared = await reviseProtocol(changed.body.item?.protocol_id, { behaviour_key: null });
    expect(await behaviourOf(cleared.body.item?.protocol_id)).toBeNull();
  });

  test('stays when its name has been retired since and the revision leaves it alone', async () => {
    const filed = await fileProtocol({ behaviour_key: 'old_name' });
    await db.query(`update pilot.behaviour_keys set status = 'retired' where organization_id = $1 and behaviour_key = 'old_name'`, [ORG]);
    const revised = await reviseProtocol(filed.body.item?.protocol_id, { behaviour_key: 'old_name' });
    expect(revised.status).toBe(200);
    expect(await behaviourOf(revised.body.item?.protocol_id)).toBe('old_name');
  });

  test.each([
    ["another gym's", 'elsewhere_name', /not one of this gym/],
    ['an unknown', 'no_such_name', /not one of this gym/],
    ['a retired', 'retired_name', /retired/],
  ])('%s name is refused on filing and on revising, and nothing is written', async (_label, behaviour_key, reason) => {
    for (const write of [() => fileProtocol({ behaviour_key }), () => reviseProtocol(protocolId, { behaviour_key })]) {
      const answer = await refused('intervention_protocols', write);
      expect(answer.status).toBe(400);
      expect(answer.body.error).toMatch(reason);
    }
  });
});

/* ---------------------------------------------------------- the decision -- */

describe('the decision behind it', () => {
  test.each([
    ['another athlete of this gym', () => teammatesDecisionId],
    ['another gym', () => otherGymsDecisionId],
  ])('a decision about %s is refused as not found, and nothing is written', async (_label, decision) => {
    const answer = await refused('intervention_executions', () => start({ decision_id: decision(), started_ms_ago: 0, trained_task_context_key: OPEN_SPARRING }));
    expect(answer.status).toBe(404);
  });

  test('the class screen is sent its id, time and standing and nothing else; the full answer is as it was', async () => {
    const read = async (search: string) => {
      const response = await decisions.GET(new NextRequest(`http://localhost/api/pilot/shadow/decisions?athleteId=${ATHLETE}${search}`));
      expect(response.status).toBe(200);
      return response.json();
    };
    const { rows: [row] } = await db.query<{ decided_at: Date }>('select decided_at from pilot.shadow_decisions where decision_id = $1', [decisionId]);
    const shown = { decision_id: decisionId, decided_at: row.decided_at.toISOString(), status: 'active' };
    // Whole answers: a key added to either one fails here.
    expect(await read('&details=none')).toEqual({ ok: true, decisions: [shown] });
    expect(await read('')).toEqual({
      ok: true,
      decisions: [{
        ...shown, organization_id: ORG, athlete_id: ATHLETE, recommendation_id: null, decision_text: 'fixture decision',
        expected_outcome: 'fixture outcome', decided_by_account_id: COACH, decided_by_role: 'coach', medical_status_snapshot_id: null,
        medical_status_on_file: 'no_record', medical_status_expires_at: null,
      }],
    });
  });
});

/* ------------------------------------------------------------- the start -- */

describe('when it started', () => {
  test('"now" is the web server\'s clock less the time since the tap, not the database\'s', async () => {
    // Fifteen minutes behind the database: a start read off the database's clock would not match.
    const webClock = Date.now() - 15 * 60 * 1000;
    jest.spyOn(Date, 'now').mockReturnValue(webClock);
    const started = await start({ started_ms_ago: 90_000 });
    expect((await rowOf(started.body.item?.execution_id)).actual_start).toEqual(new Date(webClock - 90_000));
  });

  test('"earlier" is read as the gym\'s time', async () => {
    const started = await start({ actual_start: EARLIER });
    expect((await rowOf(started.body.item?.execution_id)).actual_start).toEqual(new Date(EARLIER_INSTANT));
  });

  test('in a live session: inside it is stored; before it began is refused, and nothing is written', async () => {
    const inside = await start({ session_run_id: RUN, started_ms_ago: RUN_BEGAN_MS_AGO / 2 });
    expect(inside.status).toBe(200);
    const before = await refused('intervention_executions', () => start({ session_run_id: RUN, started_ms_ago: RUN_BEGAN_MS_AGO + 60_000 }));
    expect(before.status).toBe(400);
    // The live console puts this exact text into a coach's words (LOG_REFUSALS).
    expect(before.body.error).toBe('started_ms_ago puts the start before this live session began.');
    // Outside a live session the same time is simply when it started.
    expect((await start({ started_ms_ago: RUN_BEGAN_MS_AGO + 60_000 })).status).toBe(200);
  });

  test('a start after the recorded end is refused with the reason on a correction, and the record stands', async () => {
    const started = await start({ actual_start: EARLIER });
    const id = started.body.item?.execution_id;
    await close(id);
    await db.query(`update pilot.intervention_executions set actual_end = $3 where organization_id = $1 and execution_id = $2`, [ORG, id, '2026-01-15T23:00:00Z']);
    const answer = await refused('intervention_executions', () => correct(id, { actual_start: '2026-01-15T19:00' }));
    expect(answer.status).toBe(400);
    expect(answer.body.error).toMatch(/must not be after the recorded end/);
    expect(await rowOf(id)).toMatchObject({ actual_start: new Date(EARLIER_INSTANT), status: 'completed' });
  });

  test('a close with no end given ends when it was closed, not when it started', async () => {
    const id = (await start({ actual_start: EARLIER })).body.item?.execution_id;
    const [{ before }] = (await db.query<{ before: Date }>('select now() as before')).rows;
    expect((await close(id)).status).toBe(200);
    expect((await rowOf(id)).actual_end!.getTime()).toBeGreaterThanOrEqual(before.getTime());
  });

  test('closed at once with the web server ahead of the database, it ends no earlier than it began', async () => {
    const webClock = Date.now() + 5 * 60 * 1000;
    jest.spyOn(Date, 'now').mockReturnValue(webClock);
    const started = await start({ started_ms_ago: 0 });
    const id = started.body.item?.execution_id;
    expect((await close(id)).status).toBe(200);
    expect(await rowOf(id)).toMatchObject({ actual_start: new Date(webClock), actual_end: new Date(webClock) });
  });

  test('a start typed at the close, ahead of the database clock, still ends no earlier than it began', async () => {
    const webClock = Date.now() + 10 * 60 * 1000;
    jest.spyOn(Date, 'now').mockReturnValue(webClock);
    const id = (await start({ actual_start: EARLIER })).body.item?.execution_id;
    const typed = new Date(webClock - 60_000);
    expect((await close(id, { actual_start: typed.toISOString() })).status).toBe(200);
    expect(await rowOf(id)).toMatchObject({ actual_start: typed, actual_end: typed });
  });

  test('a start after the end sent with it is refused with the reason at a close', async () => {
    const id = (await start({})).body.item?.execution_id;
    const answer = await close(id, { actual_start: EARLIER, actual_end: '2026-01-15T17:00' });
    expect(answer.status).toBe(400);
    expect(answer.body.error).toMatch(/must not be after the recorded end/);
    expect(await rowOf(id)).toMatchObject({ actual_start: null, actual_end: null, status: 'in_progress' });
  });

  test('a session that began within the same millisecond as the start is not after it', async () => {
    const [{ began }] = (await db.query<{ began: Date }>(
      `update pilot.session_script_runs set started_at = date_trunc('milliseconds', started_at) + interval '700 microseconds'
        where organization_id = $1 and run_id = $2 returning date_trunc('milliseconds', started_at) as began`, [ORG, RUN])).rows;
    jest.spyOn(Date, 'now').mockReturnValue(began.getTime());
    const started = await start({ session_run_id: RUN, started_ms_ago: 0 });
    expect(started.status).toBe(200);
  });

  test('reopened by a correction with a start after the old end: the old end is gone, so the new start stands', async () => {
    const started = await start({ actual_start: EARLIER });
    const id = started.body.item?.execution_id;
    await close(id);
    await db.query(`update pilot.intervention_executions set actual_end = $3 where organization_id = $1 and execution_id = $2`, [ORG, id, '2026-01-15T23:00:00Z']);
    const reopened = await correct(id, { outcome: 'in_progress', actual_start: '2026-01-15T19:00' });
    expect(reopened.status).toBe(200);
    expect(await rowOf(reopened.body.item?.execution_id)).toMatchObject({
      actual_start: new Date('2026-01-16T00:00:00.000Z'), actual_end: null, status: 'in_progress',
    });
  });
});

/* ----------------------------------------------------------- the setting -- */

describe('the setting it was trained in', () => {
  test('left out it stays, sent it changes, and null clears it: while working, at the close and on a correction', async () => {
    const started = await start({ trained_task_context_key: OPEN_SPARRING });
    const id = started.body.item?.execution_id;
    const settingOf = async (executionId: unknown) => (await rowOf(executionId)).trained_task_context_key;

    await record(id, { notes: 'fixture' });
    expect(await settingOf(id)).toBe(OPEN_SPARRING);
    await record(id, { trained_task_context_key: OPEN_FLOOR, actual_start: EARLIER });
    expect(await rowOf(id)).toMatchObject({ trained_task_context_key: OPEN_FLOOR, actual_start: new Date(EARLIER_INSTANT) });
    await record(id, { trained_task_context_key: null });
    expect(await rowOf(id)).toMatchObject({ trained_task_context_key: null, actual_start: new Date(EARLIER_INSTANT) });
    await close(id, { trained_task_context_key: OPEN_SPARRING });
    expect(await settingOf(id)).toBe(OPEN_SPARRING);
    const changed = await correct(id, { trained_task_context_key: OPEN_FLOOR });
    expect(await settingOf(changed.body.item?.execution_id)).toBe(OPEN_FLOOR);
    const cleared = await correct(changed.body.item?.execution_id, { trained_task_context_key: null });
    expect(cleared.status).toBe(200);
    expect(await settingOf(cleared.body.item?.execution_id)).toBeNull();
  });

  test.each([['record', record], ['close', close]])('a clear sent by a %s while another write is filling the setting in still clears it', async (_label, write) => {
    const id = (await start({})).body.item?.execution_id;
    const other = new Client({ connectionString: connectionStringFor(DB_NAME) });
    await other.connect();
    try {
      await other.query('begin');
      await other.query('update pilot.intervention_executions set trained_task_context_key = $2 where execution_id = $1', [id, OPEN_FLOOR]);
      const clearing = write(id, { trained_task_context_key: null });
      // It has read all it will read and waits for the other write's row.
      for (let tries = 0; ; tries += 1) {
        const { rows } = await db.query<{ n: number }>(
          "select count(*)::int as n from pg_stat_activity where datname = $1 and wait_event_type = 'Lock'", [DB_NAME],
        );
        if (rows[0].n > 0) break;
        if (tries > 200) throw new Error('the clear never waited for the row');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await other.query('commit');
      expect((await clearing).status).toBe(200);
      expect((await rowOf(id)).trained_task_context_key).toBeNull();
    } finally {
      await other.end();
    }
  });

  test('a record form that is out of date is refused, and does not change the setting', async () => {
    const started = await start({ trained_task_context_key: OPEN_SPARRING });
    const id = started.body.item?.execution_id;
    await record(id, { notes: 'someone else wrote' });
    const late = await record(id, { trained_task_context_key: OPEN_FLOOR, expected_row_version: started.body.item?.row_version });
    expect(late.status).toBe(409);
    expect((await rowOf(id)).trained_task_context_key).toBe(OPEN_SPARRING);
  });
});

/* -------------------------------------------------------- one tap, again -- */

describe('a start sent again with its key', () => {
  test('is the first one: its start does not move with the resend', async () => {
    const tap = { request_key: randomUUID(), trained_task_context_key: OPEN_SPARRING, decision_id: decisionId };
    const first = await start({ ...tap, started_ms_ago: 0 });
    const { actual_start } = await rowOf(first.body.item?.execution_id);
    const again = await refused('intervention_executions', () => start({ ...tap, started_ms_ago: 5_000 }));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ replayed: true, item: { execution_id: first.body.item?.execution_id } });
    expect((await rowOf(first.body.item?.execution_id)).actual_start).toEqual(actual_start);
  });

  test.each([[0], [null]])('a "now" sent first as %s, then with no time the page can vouch for, is the first one, its start as it was', async (started_ms_ago) => {
    const request_key = randomUUID();
    const first = await start({ request_key, started_ms_ago });
    const { actual_start } = await rowOf(first.body.item?.execution_id);
    expect(actual_start === null).toBe(started_ms_ago === null);
    const again = await refused('intervention_executions', () => start({ request_key, started_ms_ago: null }));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ replayed: true, item: { execution_id: first.body.item?.execution_id } });
    expect((await rowOf(first.body.item?.execution_id)).actual_start).toEqual(actual_start);
  });

  test('corrected by another account, it still says whose log the key wrote, in the replay and in the list', async () => {
    const tap = { request_key: randomUUID() };
    const first = await start(tap);
    const corrected = await asSecondCoach(() => correct(first.body.item?.execution_id));
    expect(corrected.status).toBe(200);
    const says = {
      execution_id: corrected.body.item?.execution_id, version: 2, request_key: tap.request_key,
      recorded_by_account_id: SECOND_COACH, started_by_account_id: COACH,
    };
    // The other account's own tap under that key, as a shared tablet can send it.
    const again = await asSecondCoach(() => refused('intervention_executions', () => start(tap)));
    expect(again.body).toMatchObject({ replayed: true, item: says });
    const listed = await executions.GET(new NextRequest(`http://localhost${EXECUTIONS}?athlete_id=${ATHLETE}`));
    const { items } = (await listed.json()) as { items: Body[] };
    expect(items.find((item) => item.request_key === tap.request_key)).toMatchObject(says);
  });

  test('is answered even when the resend would put its start before the live session', async () => {
    const tap = { request_key: randomUUID(), session_run_id: RUN };
    await start({ ...tap, started_ms_ago: 0 });
    const again = await start({ ...tap, started_ms_ago: RUN_BEGAN_MS_AGO + 60_000 });
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
  });

  test.each([['another setting', OPEN_FLOOR], ['no setting', undefined]])('with %s is refused as another start', async (_label, setting) => {
    const request_key = randomUUID();
    await start({ request_key, trained_task_context_key: OPEN_SPARRING });
    const again = await refused('intervention_executions', () => start({ request_key, trained_task_context_key: setting }));
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('INTERVENTION_EXECUTION_REQUEST_KEY_REUSED');
  });

  test('with another typed start is refused as another start; with the same one, spelled another way, it is the first', async () => {
    const request_key = randomUUID();
    await start({ request_key, actual_start: EARLIER });
    for (const actual_start of ['2026-01-16T17:30', undefined]) {
      const other = await refused('intervention_executions', () => start({ request_key, actual_start }));
      expect(other.status).toBe(409);
      expect(other.body.code).toBe('INTERVENTION_EXECUTION_REQUEST_KEY_REUSED');
    }
    expect((await start({ request_key, actual_start: EARLIER_INSTANT })).body.replayed).toBe(true);
  });

  test('after the setting and the start were answered differently on the record, it is still the first one', async () => {
    const tap = { request_key: randomUUID(), trained_task_context_key: OPEN_SPARRING, actual_start: EARLIER };
    const first = await start(tap);
    await record(first.body.item?.execution_id, { trained_task_context_key: OPEN_FLOOR, actual_start: '2026-01-14T17:30' });
    const again = await start(tap);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
  });
});

/* ------------------------------------------------- read before the gate -- */

test('what a route reads before it knows the caller may see the record is whose it is, and nothing else', async () => {
  const id = (await start({})).body.item?.execution_id as string;
  expect(await getExecutionAthlete(ORG, id)).toEqual({ athlete_id: ATHLETE });
  expect(await getProtocolAthlete(ORG, protocolId)).toEqual({ athlete_id: ATHLETE });
  expect(await getExecutionAthlete(OTHER_ORG, id)).toBeNull();
  expect(await getProtocolAthlete(OTHER_ORG, protocolId)).toBeNull();
});

test("a start for one athlete under another's protocol is not found, and reads none of that protocol's words", async () => {
  const reads = jest.spyOn(Client.prototype, 'query');
  const answer = await refused('intervention_executions', () => start({ athlete_id: TEAMMATE }));
  expect(answer.status).toBe(404);
  const sent = reads.mock.calls.map(([sql]) => String(sql));
  expect(sent.some((sql) => sql.includes('pilot.intervention_protocols'))).toBe(true);
  expect(sent.filter((sql) => sql.includes('hypothesis'))).toEqual([]);
});

describe("a key that names another athlete's record", () => {
  const theirProtocol = async () => (await fileProtocol({ athlete_id: TEAMMATE })).body.item?.protocol_id;

  test('the caller may not see: the same not-found as any record out of reach, with only whose it is read, and nothing written; an unused key starts a record', async () => {
    const request_key = randomUUID();
    expect((await start({ request_key, trained_task_context_key: OPEN_SPARRING })).status).toBe(200);
    const protocol_id = await theirProtocol();
    await db.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
    try {
      const reads = jest.spyOn(Client.prototype, 'query');
      const answer = await refused('intervention_executions', () => start({ request_key, athlete_id: TEAMMATE, protocol_id }));
      const keyed = reads.mock.calls.map(([sql]) => String(sql)).filter((sql) => sql.includes('request_key ='));
      const missing = await refused('intervention_executions', () => start({ athlete_id: TEAMMATE, protocol_id: randomUUID() }));
      expect([answer.status, answer.body]).toEqual([missing.status, missing.body]);
      expect(answer.status).toBe(404);
      expect(keyed).toEqual(['select athlete_id from pilot.intervention_executions where organization_id = $1 and request_key = $2']);
      // The same request with a key nobody has used starts a record: the two answers cannot be alike while a
      // key names one record. The occupied key still names only the first one's.
      const unused = randomUUID();
      const fresh = await start({ request_key: unused, athlete_id: TEAMMATE, protocol_id });
      expect([fresh.status, fresh.body.replayed]).toEqual([200, undefined]);
      const { rows } = await db.query('select request_key, athlete_id from pilot.intervention_executions where organization_id = $1 and request_key = any($2::text[])', [ORG, [request_key, unused]]);
      expect(rows.map((row) => [row.request_key, row.athlete_id]).sort()).toEqual([[request_key, ATHLETE], [unused, TEAMMATE]].sort());
    } finally {
      await db.query('update pilot.athletes set deleted_at = null where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
    }
  });

  test('the caller may see: refused as another start, as before', async () => {
    const request_key = randomUUID();
    await start({ request_key });
    const protocol_id = await theirProtocol();
    const answer = await refused('intervention_executions', () => start({ request_key, athlete_id: TEAMMATE, protocol_id }));
    expect([answer.status, answer.body.code]).toEqual([409, 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED']);
  });
});

/* ------------------------------------------ before the setting migration -- */

// Last: the column is gone from here on.
describe('on a database that has not had the setting migration', () => {
  beforeAll(async () => {
    await db.query('alter table pilot.intervention_executions drop column trained_task_context_key cascade');
  });

  test('a start, record, close, correction and list that name no setting, or clear it, work', async () => {
    const id = (await start({ trained_task_context_key: null })).body.item?.execution_id;
    for (const body of [{}, { trained_task_context_key: null }]) expect((await record(id, body)).status).toBe(200);
    expect((await close(id, { trained_task_context_key: null })).status).toBe(200);
    expect((await correct(id, { trained_task_context_key: null })).status).toBe(200);
    const listed = await executions.GET(new NextRequest(`http://localhost${EXECUTIONS}?athlete_id=${ATHLETE}`));
    expect(listed.status).toBe(200);
  });
});
