// Real PostgreSQL coverage for scripts/pilot-redact-intake-file-name-copies.mjs,
// the owner-gated tool that redacts the intake file name where the athlete
// intake upload copies it outside pilot.audit_events (lane REDACT-2, PR #2398;
// OD-2026-11-09-003 "Redact the names", its principle applied by App Overwatch
// to the copies: Q1 A, Q2 A). This suite covers the report mode.
//
// The fixture is the full production schema (scripts/lib/full-schema.mjs) with
// two organizations and, in each table the tool reads, rows of every kind it
// must tell apart:
//   - three uploads written as the route writes them (two in A, one in B);
//   - copies the tool must count: an event of the older shape (file_name only),
//     a refused authority check, a case whose summary is not the writer's form;
//   - rows already redacted (one per table);
//   - near misses: another event name and another entity type holding
//     file_name, an event of the right kind holding neither key, another
//     authority action holding file_name, a case that no upload created;
//   - intake_documents rows, which hold the document's own name and stay.
// Every text value holds a sentinel standing in for a child's name, and every
// id is distinctive, so a test can say that no output carries either.
//
// Local-only embedded Postgres. The script's run() is called only with a
// connection string this suite built for its own embedded server.

import { type ChildProcessByStdio, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

jest.setTimeout(600_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-intake-copies-redact-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const TOOL_PATH = path.resolve(__dirname, '../../../scripts/pilot-redact-intake-file-name-copies.mjs');

const TEMPLATE_DB = 'ppbf_intake_copies_redact_template';
const ORG_A = 'org-rc-alpha';
const ORG_B = 'org-rc-bravo';
const ACCOUNT_A = 'acct-rc-alpha-admin';
const ACCOUNT_B = 'acct-rc-bravo-admin';
const MARKER = "[redacted 2026-11-09: intake file name; Jason 2026-11-09 'Redact the names']";
const UPLOAD_EVENT = 'SHADOW_UPLOAD_CLASSIFIED_AND_ROUTED';
// Stands in for a child's name in a saved file name. Must never be printed.
const SENTINEL = 'SENTINEL-CHILD-Avery-Example';
const CONFIRM = 'REDACT INTAKE FILE NAME COPIES';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

type TableCounts = Record<string, number>;
type Result = {
  status: string;
  reason?: string;
  plan_fingerprint?: string;
  tables?: Record<string, TableCounts>;
  [key: string]: unknown;
};
type PlanRow = { id: string; org: string; [flag: string]: unknown };
type Plan = { fingerprint: string; rows: Record<string, PlanRow[]>; counts: Record<string, TableCounts>; storedPaths: TableCounts };
type RedactFn = (client: Client, options: Record<string, unknown>, deps?: Record<string, unknown>) => Promise<Result>;
type RunFn = (env: Record<string, string>, argv: string[], deps?: Record<string, unknown>) => Promise<Result>;
type PlanFn = (client: Client) => Promise<Plan>;
type FingerprintFn = (rows: Record<string, unknown[][]>, marker?: string) => string;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let redact: RedactFn;
let runTool: RunFn;
let readPlan: PlanFn;
let fingerprintFor: FingerprintFn;
let selection: Record<string, Record<string, unknown>>;
let databaseCounter = 0;
// Every id the fixture writes, by a name the tests use.
const ids: Record<string, string> = {};
let nextBigId = 7_310_000_001;
const bigId = () => String(nextBigId++);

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

/** Captures every line the tool logs, as the JSON text it would print. */
function recorder() {
  const lines: string[] = [];
  return {
    lines,
    log: (event: string, payload: Record<string, unknown>) => { lines.push(JSON.stringify({ event, ...payload })); },
    text: () => lines.join('\n'),
  };
}

const fileName = (n: string) => `${SENTINEL}-medical-${n}.pdf`;

async function insertEvent(target: Client, row: { org: string; name?: string; entity?: string; payload: Record<string, unknown> }): Promise<string> {
  const id = bigId();
  await target.query(
    `insert into pilot.shadow_events (shadow_event_id, organization_id, event_name, entity_type, entity_id, actor_account_id, actor_role, payload)
     values ($1, $2, $3, $4, $5, $6, 'organization_admin', $7::jsonb)`,
    [id, row.org, row.name ?? UPLOAD_EVENT, row.entity ?? 'shadow_intake', randomUUID(), row.org === ORG_A ? ACCOUNT_A : ACCOUNT_B, JSON.stringify(row.payload)],
  );
  return id;
}

async function insertAuthority(target: Client, row: { org: string; action?: string; allowed?: boolean; metadata: Record<string, unknown> }): Promise<string> {
  const id = bigId();
  await target.query(
    `insert into pilot.shadow_authority_checks (authority_check_id, organization_id, actor_account_id, actor_role, action, automation_mode, confidence_tier, allowed, reason, metadata)
     values ($1, $2, $3, 'organization_admin', $4, 'assisted', 'SUFFICIENT_FOR_REVIEW', $5, 'Authority check passed.', $6::jsonb)`,
    [id, row.org, row.org === ORG_A ? ACCOUNT_A : ACCOUNT_B, row.action ?? 'intake.shadow_upload', row.allowed ?? true, JSON.stringify(row.metadata)],
  );
  return id;
}

async function insertCase(target: Client, row: { org: string; sourceIntakeId: string | null; summary: string; payload: Record<string, unknown> }): Promise<string> {
  const id = randomUUID();
  await target.query(
    `insert into pilot.intake_cases (organization_id, intake_case_id, status, source_shadow_intake_id, summary, submitted_by_account_id, payload)
     values ($1, $2, 'pending_review', $3, $4, $5, $6::jsonb)`,
    [row.org, id, row.sourceIntakeId, row.summary, row.org === ORG_A ? ACCOUNT_A : ACCOUNT_B, JSON.stringify(row.payload)],
  );
  return id;
}

async function insertShadowIntake(target: Client, row: { org: string; intakeId: string; fileName: string; filePath?: string }): Promise<void> {
  await target.query(
    `insert into pilot.shadow_intake (organization_id, intake_id, file_name, file_path, classification, routed_queue, review_status, uploaded_by_account_id)
     values ($1, $2, $3, $4, 'Unclassified', 'Admin SHADOW Queue', 'pending_human_review', $5)`,
    [row.org, row.intakeId, row.fileName, row.filePath ?? `quarantine/${row.org}/${row.intakeId}/source.pdf`, row.org === ORG_A ? ACCOUNT_A : ACCOUNT_B],
  );
}

/** A pilot.documents row, as promoting a case copies an intake document's blob_path into it (src/server/pilot/intake.ts). */
async function insertDocument(target: Client, row: { org: string; storagePath: string }): Promise<void> {
  await target.query(
    `insert into pilot.documents (organization_id, document_id, owner_entity_type, owner_entity_id, storage_path, classification, created_by_account_id)
     values ($1, $2, 'athlete', $3, $4, 'Unclassified', $5)`,
    [row.org, randomUUID(), randomUUID(), row.storagePath, row.org === ORG_A ? ACCOUNT_A : ACCOUNT_B],
  );
}

/**
 * One upload as app/api/pilot/shadow/upload/route.ts writes it today, in all
 * five places. `julyPath` stores it as the route did from 2026-07-13 to 07-24:
 * at `<intake id>/<file name>`, not under quarantine/ (git show 77a5ac7e).
 */
async function insertUpload(target: Client, org: string, n: string, { julyPath = false } = {}): Promise<void> {
  const intakeId = randomUUID();
  const name = fileName(n);
  const storedAt = julyPath ? `${intakeId}/${name}` : `quarantine/${org}/${intakeId}/source.pdf`;
  ids[`path_${n}`] = storedAt;
  ids[`auth_${n}`] = await insertAuthority(target, {
    org,
    metadata: { file_name: name, document_type: 'medical_form', quarantine_status: 'pending_security_review' },
  });
  ids[`case_${n}`] = await insertCase(target, {
    org,
    sourceIntakeId: intakeId,
    summary: `SHADOW upload: ${name}`,
    payload: { file_name: name, classification: 'Unclassified', routed_queue: 'Admin SHADOW Queue', document_type: 'medical_form' },
  });
  ids[`doc_${n}`] = randomUUID();
  await target.query(
    `insert into pilot.intake_documents (organization_id, intake_document_id, intake_case_id, shadow_intake_id, document_type, file_name, blob_path, classification, review_status, metadata)
     values ($1, $2, $3, $4, 'medical_form', $5, $6, 'Unclassified', 'pending_review', $7::jsonb)`,
    [org, ids[`doc_${n}`], ids[`case_${n}`], intakeId, name, storedAt,
      JSON.stringify({ hint: `${SENTINEL} hint`, quarantine_status: 'pending_security_review' })],
  );
  ids[`intake_${n}`] = intakeId;
  await insertShadowIntake(target, { org, intakeId, fileName: name, filePath: storedAt });
  ids[`event_${n}`] = await insertEvent(target, {
    org,
    payload: {
      file_name: name,
      intake_case_id: ids[`case_${n}`],
      intake_document_id: ids[`doc_${n}`],
      document_type: 'medical_form',
      classification: 'Unclassified',
      routed_queue: 'Admin SHADOW Queue',
      automation_mode: 'assisted',
      research_requirement: `Review medical_form (${name}) and validate routing to Admin SHADOW Queue.`,
      knowledge_gap: 'Source intent is unclassified and requires manual triage.',
      source_status: 'observed',
      source_verification_state: 'unverified',
      quarantine_status: 'pending_security_review',
    },
  });
}

async function buildTemplate(target: Client): Promise<void> {
  await target.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, 'RC org A', 'active'), ($2, 'RC org B', 'active')`,
    [ORG_A, ORG_B],
  );
  await target.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'organization_admin', $2, 'ppbf_local'), ($3, 'organization_admin', $4, 'ppbf_local')`,
    [ACCOUNT_A, ORG_A, ACCOUNT_B, ORG_B],
  );
  await insertUpload(target, ORG_A, 'a1');
  await insertUpload(target, ORG_A, 'a2');
  await insertUpload(target, ORG_B, 'b1', { julyPath: true });

  // pilot.documents: b1's case promoted (counted); b1's path under another
  // organization (counted: Q4 A counts a storage_path equal to such a
  // blob_path, by the path alone); a1's case promoted (under quarantine/, not
  // counted); a document no intake made (not counted).
  await insertDocument(target, { org: ORG_B, storagePath: ids.path_b1 });
  await insertDocument(target, { org: ORG_A, storagePath: ids.path_a1 });
  await insertDocument(target, { org: ORG_A, storagePath: `athletes/${randomUUID()}/${SENTINEL}-photo.jpg` });
  await insertDocument(target, { org: ORG_A, storagePath: ids.path_b1 });

  // shadow_events
  ids.eventOlderShape = await insertEvent(target, { org: ORG_A, payload: { file_name: fileName('a3'), document_type: 'waiver_consent' } });
  ids.eventDone = await insertEvent(target, {
    org: ORG_B,
    payload: { file_name: MARKER, research_requirement: MARKER, redacted_at: '2026-12-01T00:00:00.000Z', redacted_fields: ['file_name', 'research_requirement'] },
  });
  ids.eventOtherName = await insertEvent(target, { org: ORG_A, name: 'SHADOW_INTAKE_CASE_APPROVED', payload: { file_name: fileName('x1') } });
  ids.eventOtherEntity = await insertEvent(target, { org: ORG_A, entity: 'intake_case', payload: { file_name: fileName('x2') } });
  ids.eventNoKeys = await insertEvent(target, { org: ORG_A, payload: { intake_case_id: randomUUID(), knowledge_gap: 'fixed sentence' } });

  // shadow_authority_checks
  ids.authRefused = await insertAuthority(target, { org: ORG_A, allowed: false, metadata: { file_name: fileName('a4'), document_type: 'medical_form' } });
  ids.authOtherAction = await insertAuthority(target, { org: ORG_A, action: 'intake.review_action', metadata: { file_name: fileName('x3') } });
  ids.authDone = await insertAuthority(target, { org: ORG_B, metadata: { file_name: MARKER, redacted_at: '2026-12-01T00:00:00.000Z', redacted_fields: ['file_name'] } });

  // intake_cases
  // Holds file_name, so only the missing source_shadow_intake_id keeps it out.
  ids.caseNotUpload = await insertCase(target, {
    org: ORG_A, sourceIntakeId: null, summary: `SHADOW upload: ${fileName('x4')}`, payload: { file_name: fileName('x4') },
  });
  ids.caseOtherForm = await insertCase(target, {
    org: ORG_B, sourceIntakeId: randomUUID(), summary: `Renamed: ${SENTINEL}`, payload: { file_name: fileName('b2') },
  });
  ids.caseDone = await insertCase(target, {
    org: ORG_A, sourceIntakeId: randomUUID(), summary: `SHADOW upload: ${MARKER}`,
    payload: { file_name: MARKER, redacted_at: '2026-12-01T00:00:00.000Z', redacted_fields: ['file_name', 'summary'] },
  });

  // shadow_intake
  ids.intakeDone = randomUUID();
  await insertShadowIntake(target, { org: ORG_B, intakeId: ids.intakeDone, fileName: MARKER });
}

const EXPECTED_COUNTS = {
  shadow_events: { to_redact: 4, already_redacted: 1, holding_file_name: 4, holding_research_requirement: 3 },
  shadow_authority_checks: { to_redact: 4, already_redacted: 1 },
  intake_cases: { to_redact: 4, already_redacted: 1, summary_other_form: 1 },
  shadow_intake: { to_redact: 3, already_redacted: 1 },
};

// Counted and left as they are (Q4 A): only upload b1 was stored outside quarantine/.
const EXPECTED_STORED_PATHS = { shadow_intake: 1, intake_documents: 1, documents: 2 };

async function freshDatabase(): Promise<{ client: Client; name: string }> {
  databaseCounter += 1;
  const name = `ppbf_intake_copies_redact_${databaseCounter}`;
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name} template ${TEMPLATE_DB}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return { client, name };
}

/** Row count and a content hash for every base table in the pilot schema. */
async function snapshot(target: Client): Promise<Record<string, string>> {
  const tables = await target.query<{ table_name: string }>(
    `select table_name from information_schema.tables
      where table_schema = 'pilot' and table_type = 'BASE TABLE'
      order by table_name`,
  );
  const out: Record<string, string> = {};
  for (const { table_name: table } of tables.rows) {
    const result = await target.query<{ n: number; h: string }>(
      `select count(*)::int as n, coalesce(md5(string_agg(t::text, '|' order by t::text)), '') as h
         from pilot."${table.replace(/"/g, '""')}" t`,
    );
    out[table] = `${result.rows[0].n}:${result.rows[0].h}`;
  }
  return out;
}

const planIds = (plan: Plan, table: string) => plan.rows[table].map((row) => row.id).sort();
const sortedIds = (...names: string[]) => names.map((name) => ids[name]).sort();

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
    }, 240_000);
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

  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const applyFullSchema = helper.applyFullSchema as (c: Client, o?: { infraDir?: string }) => Promise<unknown>;
  const tool = await nativeDynamicImport(pathToFileURL(TOOL_PATH).href);
  redact = tool.redactIntakeFileNameCopies as RedactFn;
  runTool = tool.run as RunFn;
  readPlan = tool.readCopiesPlan as PlanFn;
  fingerprintFor = tool.fingerprintFor as FingerprintFn;
  selection = tool.SELECTION as Record<string, Record<string, unknown>>;

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEMPLATE_DB}`);
  await admin.query(`create database ${TEMPLATE_DB} encoding 'UTF8' template template0`);
  await admin.end();

  const template = new Client({ connectionString: connectionStringFor(TEMPLATE_DB) });
  await template.connect();
  try {
    await applyFullSchema(template, { infraDir: INFRA_DIR });
    await buildTemplate(template);
  } finally {
    // A template must have no open sessions when it is cloned.
    await template.end();
  }
});

afterAll(async () => {
  if (!serverProcess) return;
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
  await fs.rm(DATA_DIR, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
});

describe('which rows are copies', () => {
  test('the report counts, per table, exactly the planted copies and no near miss', async () => {
    const { client } = await freshDatabase();
    try {
      const result = await redact(client, {}, { log: () => {} });
      expect(result.status).toBe('report');
      expect(result.tables).toEqual(EXPECTED_COUNTS);
      expect(result.plan_fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    } finally {
      await client.end();
    }
  });

  test('the plan selects these rows by structure, and intake_documents not at all', async () => {
    const { client } = await freshDatabase();
    try {
      const plan = await readPlan(client);
      expect(Object.keys(plan.rows).sort()).toEqual(['intake_cases', 'shadow_authority_checks', 'shadow_events', 'shadow_intake']);
      expect(planIds(plan, 'shadow_events')).toEqual(sortedIds('event_a1', 'event_a2', 'event_b1', 'eventOlderShape'));
      expect(planIds(plan, 'shadow_authority_checks')).toEqual(sortedIds('auth_a1', 'auth_a2', 'auth_b1', 'authRefused'));
      expect(planIds(plan, 'intake_cases')).toEqual(sortedIds('case_a1', 'case_a2', 'case_b1', 'caseOtherForm'));
      expect(planIds(plan, 'shadow_intake')).toEqual(sortedIds('intake_a1', 'intake_a2', 'intake_b1'));
      const older = plan.rows.shadow_events.find((row) => row.id === ids.eventOlderShape);
      expect(older).toMatchObject({ org: ORG_A, file_name: true, research_requirement: false });
      const otherForm = plan.rows.intake_cases.find((row) => row.id === ids.caseOtherForm);
      expect(otherForm).toMatchObject({ org: ORG_B, summary_is_copy: false });
      const writerForm = plan.rows.intake_cases.find((row) => row.id === ids.case_a1);
      expect(writerForm).toMatchObject({ org: ORG_A, summary_is_copy: true });
    } finally {
      await client.end();
    }
  });

  test('a JSON value that is not an object is never planned', async () => {
    const { client } = await freshDatabase();
    try {
      // `?` on a jsonb array tests its string elements, so ["file_name"] would
      // read as holding the key; the merge an apply does would then build an array.
      const arrayEvent = await insertEvent(client, { org: ORG_A, payload: ['file_name', 'research_requirement'] as unknown as Record<string, unknown> });
      await client.query(
        `update pilot.shadow_authority_checks set metadata = '["file_name"]'::jsonb where authority_check_id = $1`,
        [ids.authOtherAction],
      );
      await client.query(`update pilot.shadow_authority_checks set action = 'intake.shadow_upload' where authority_check_id = $1`, [ids.authOtherAction]);
      await client.query(`update pilot.intake_cases set payload = '["file_name"]'::jsonb where intake_case_id = $1`, [ids.case_a1]);
      const plan = await readPlan(client);
      expect(planIds(plan, 'shadow_events')).not.toContain(arrayEvent);
      expect(planIds(plan, 'shadow_authority_checks')).not.toContain(ids.authOtherAction);
      expect(planIds(plan, 'intake_cases')).not.toContain(ids.case_a1);
    } finally {
      await client.end();
    }
  });

  test('an upload event holding research_requirement alone is a copy', async () => {
    const { client } = await freshDatabase();
    try {
      const onlyRequirement = await insertEvent(client, {
        org: ORG_A,
        payload: { research_requirement: `Review medical_form (${fileName('r1')}) and validate routing to Admin SHADOW Queue.` },
      });
      const plan = await readPlan(client);
      expect(planIds(plan, 'shadow_events')).toContain(onlyRequirement);
      expect(plan.counts.shadow_events).toEqual({ to_redact: 5, already_redacted: 1, holding_file_name: 4, holding_research_requirement: 4 });
    } finally {
      await client.end();
    }
  });

  test("a case summary is the writer's form only when it is exactly 'SHADOW upload: ' and the file name", async () => {
    const { client } = await freshDatabase();
    try {
      await client.query("update pilot.intake_cases set summary = summary || ' (seen)' where intake_case_id = $1", [ids.case_a1]);
      const plan = await readPlan(client);
      expect(plan.rows.intake_cases.find((row) => row.id === ids.case_a1)).toMatchObject({ summary_is_copy: false });
      expect(plan.rows.intake_cases.find((row) => row.id === ids.case_a2)).toMatchObject({ summary_is_copy: true });
      expect(plan.counts.intake_cases.summary_other_form).toBe(2);
    } finally {
      await client.end();
    }
  });

  test('already-redacted counts hold only rows of the selection itself', async () => {
    const { client } = await freshDatabase();
    try {
      const done = { file_name: MARKER, redacted_at: '2026-12-01T00:00:00.000Z', redacted_fields: ['file_name'] };
      await insertEvent(client, { org: ORG_A, name: 'SHADOW_INTAKE_CASE_APPROVED', payload: done });
      await insertEvent(client, { org: ORG_A, entity: 'intake_case', payload: done });
      await insertAuthority(client, { org: ORG_A, action: 'intake.review_action', metadata: done });
      await insertCase(client, { org: ORG_A, sourceIntakeId: null, summary: 'x', payload: done });
      const plan = await readPlan(client);
      expect(plan.counts).toEqual(EXPECTED_COUNTS);
    } finally {
      await client.end();
    }
  });
});

describe('stored-file paths outside quarantine/ (Q4 A: counted, left as they are)', () => {
  test('the report counts them per table, plans none of them, and changes none', async () => {
    const { client } = await freshDatabase();
    try {
      const before = await snapshot(client);
      const result = await redact(client, {}, { log: () => {} });
      expect(result.stored_paths_outside_quarantine).toEqual(EXPECTED_STORED_PATHS);
      // b1's rows are planned for their file_name copies only; the paths are not a planned change.
      expect(result.tables).toEqual(EXPECTED_COUNTS);
      expect(await snapshot(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('each count follows its own column; a document counts by its path, matched to intake_documents.blob_path', async () => {
    const { client } = await freshDatabase();
    try {
      const julyPath = `${ids.intake_a2}/${fileName('a2')}`;
      await client.query('update pilot.shadow_intake set file_path = $2 where intake_id = $1', [ids.intake_a2, julyPath]);
      expect((await readPlan(client)).storedPaths).toEqual({ shadow_intake: 2, intake_documents: 1, documents: 2 });
      // Only shadow_intake holds this path so far: a document at it is not counted.
      await insertDocument(client, { org: ORG_A, storagePath: julyPath });
      expect((await readPlan(client)).storedPaths).toEqual({ shadow_intake: 2, intake_documents: 1, documents: 2 });
      await client.query('update pilot.intake_documents set blob_path = $2 where intake_document_id = $1', [ids.doc_a2, julyPath]);
      expect((await readPlan(client)).storedPaths).toEqual({ shadow_intake: 2, intake_documents: 2, documents: 3 });
      await insertDocument(client, { org: ORG_B, storagePath: julyPath });
      expect((await readPlan(client)).storedPaths).toEqual({ shadow_intake: 2, intake_documents: 2, documents: 4 });
    } finally {
      await client.end();
    }
  });

  test('the fingerprint is the plan only: a path count changing leaves it as it was', async () => {
    const { client } = await freshDatabase();
    try {
      const before = await readPlan(client);
      await insertDocument(client, { org: ORG_B, storagePath: ids.path_b1 });
      const after = await readPlan(client);
      expect(after.storedPaths.documents).toBe(EXPECTED_STORED_PATHS.documents + 1);
      expect(after.fingerprint).toBe(before.fingerprint);
    } finally {
      await client.end();
    }
  });
});

describe('what the report prints', () => {
  test('only counts per table and the fingerprint: no text, no id, no organization, no email', async () => {
    const { client } = await freshDatabase();
    try {
      const out = recorder();
      const result = await redact(client, {}, { log: out.log });
      const text = out.text();
      expect(text).toContain(result.plan_fingerprint!);
      expect(text).not.toContain(SENTINEL);
      expect(text).not.toContain(MARKER);
      expect(text).not.toContain('@');
      for (const org of [ORG_A, ORG_B, ACCOUNT_A, ACCOUNT_B]) expect(text).not.toContain(org);
      for (const [name, id] of Object.entries(ids)) expect([name, text.includes(id)]).toEqual([name, false]);
      // What the caller gets back is what was printed: counts and the fingerprint.
      expect(Object.keys(result).sort()).toEqual(['plan_fingerprint', 'status', 'stored_paths_outside_quarantine', 'tables']);
      for (const line of out.lines) {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        expect(Object.keys(parsed).sort()).toEqual(expect.arrayContaining(['event']));
        expect(Object.keys(parsed).filter((key) => !['event', 'mode', 'plan_fingerprint', 'tables', 'stored_paths_outside_quarantine', 'note'].includes(key))).toEqual([]);
      }
    } finally {
      await client.end();
    }
  });
});

describe('the report writes nothing', () => {
  test('every pilot table hashes the same before and after', async () => {
    const { client } = await freshDatabase();
    try {
      const before = await snapshot(client);
      await redact(client, {}, { log: () => {} });
      expect(await snapshot(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('it opens one read-only snapshot first and issues no write statement', async () => {
    const { client } = await freshDatabase();
    try {
      const statements: string[] = [];
      const recording = {
        query: (text: string, values?: unknown[]) => {
          statements.push(text);
          return client.query(text, values);
        },
      };
      const result = await redact(recording as unknown as Client, {}, { log: () => {} });
      expect(result.status).toBe('report');
      // Repeatable read: every table is planned from the same snapshot, so the
      // counts and the fingerprint describe one moment, not eight.
      expect(statements[0]).toBe('begin transaction isolation level repeatable read, read only');
      expect(statements[statements.length - 1]).toBe('rollback');
      expect(statements.filter((text) => /^\s*(update|insert|delete|alter|drop|truncate)\b/i.test(text))).toEqual([]);
    } finally {
      await client.end();
    }
  });
});

describe('one snapshot', () => {
  test('every table is read from one snapshot: a matching row committed mid-report is not seen', async () => {
    const { client, name } = await freshDatabase();
    const other = new Client({ connectionString: connectionStringFor(name) });
    await other.connect();
    try {
      let wrote = false;
      const interleaving = {
        query: async (text: string, values?: unknown[]) => {
          const result = await client.query(text, values);
          // Once the first table has been read, another connection commits a matching authority check.
          if (!wrote && /from pilot\.shadow_events/.test(text)) {
            wrote = true;
            await insertAuthority(other, { org: ORG_B, metadata: { file_name: fileName('m1') } });
          }
          return result;
        },
      };
      const during = await redact(interleaving as unknown as Client, {}, { log: () => {} });
      expect(wrote).toBe(true);
      expect(during.tables).toEqual(EXPECTED_COUNTS);
      const after = await redact(client, {}, { log: () => {} });
      expect(after.tables?.shadow_authority_checks.to_redact).toBe(EXPECTED_COUNTS.shadow_authority_checks.to_redact + 1);
    } finally {
      await other.end();
      await client.end();
    }
  });
});

describe('the fingerprint', () => {
  test('is the same for the same rows', async () => {
    const { client } = await freshDatabase();
    try {
      const first = await redact(client, {}, { log: () => {} });
      const second = await redact(client, {}, { log: () => {} });
      expect(second.plan_fingerprint).toBe(first.plan_fingerprint);
    } finally {
      await client.end();
    }
  });

  test.each([
    ['a matching event is added', async (c: Client) => { await insertEvent(c, { org: ORG_B, payload: { file_name: fileName('n1') } }); }],
    ['a matching authority check is added', async (c: Client) => { await insertAuthority(c, { org: ORG_B, metadata: { file_name: fileName('n2') } }); }],
    ['a matching case is added', async (c: Client) => { await insertCase(c, { org: ORG_B, sourceIntakeId: randomUUID(), summary: 'x', payload: { file_name: fileName('n3') } }); }],
    ['a shadow_intake row is added', async (c: Client) => { await insertShadowIntake(c, { org: ORG_B, intakeId: randomUUID(), fileName: fileName('n4') }); }],
    ['an event loses research_requirement', async (c: Client) => {
      await c.query("update pilot.shadow_events set payload = payload - 'research_requirement' where shadow_event_id = $1", [ids.event_a1]);
    }],
    ["a case's summary leaves the writer's form", async (c: Client) => {
      await c.query("update pilot.intake_cases set summary = 'Renamed' where intake_case_id = $1", [ids.case_a1]);
    }],
    ['a row moves to another organization', async (c: Client) => {
      await c.query('update pilot.shadow_authority_checks set organization_id = $2 where authority_check_id = $1', [ids.auth_a1, ORG_B]);
    }],
    // Same counts, same organization, same keys: only the row's id tells them apart.
    ['a planned event is replaced by another of the same organization and keys', async (c: Client) => {
      const old = await c.query<{ payload: Record<string, unknown> }>('select payload from pilot.shadow_events where shadow_event_id = $1', [ids.event_a1]);
      await c.query('delete from pilot.shadow_events where shadow_event_id = $1', [ids.event_a1]);
      await insertEvent(c, { org: ORG_A, payload: old.rows[0].payload });
    }],
  ])('changes when %s', async (_label, change) => {
    const { client } = await freshDatabase();
    try {
      const before = await redact(client, {}, { log: () => {} });
      await change(client);
      const after = await redact(client, {}, { log: () => {} });
      expect(after.plan_fingerprint).not.toBe(before.plan_fingerprint);
    } finally {
      await client.end();
    }
  });

  test('changes when the marker changes, and is the fingerprint of the planned rows', async () => {
    const { client } = await freshDatabase();
    try {
      const plan = await readPlan(client);
      const material = Object.fromEntries(Object.entries(plan.rows).map(([table, rows]) => [table, rows.map((row) => Object.values(row))]));
      expect(fingerprintFor(material)).toBe(plan.fingerprint);
      expect(fingerprintFor(material, MARKER)).toBe(plan.fingerprint);
      expect(fingerprintFor(material, `${MARKER} `)).not.toBe(plan.fingerprint);
    } finally {
      await client.end();
    }
  });

  // The selecting SQL has no ORDER BY: a later re-plan may get the rows back in another order.
  test('does not depend on the order the rows come back in', async () => {
    const { client } = await freshDatabase();
    try {
      const plan = await readPlan(client);
      const reversed = Object.fromEntries(Object.entries(plan.rows).map(([table, rows]) => [table, rows.map((row) => Object.values(row)).reverse()]));
      const rotated = Object.fromEntries(Object.entries(plan.rows).map(([table, rows]) => [table, [...rows.slice(1), ...rows.slice(0, 1)].map((row) => Object.values(row))]));
      expect(plan.rows.shadow_events.length).toBeGreaterThan(1);
      expect(fingerprintFor(reversed)).toBe(plan.fingerprint);
      expect(fingerprintFor(rotated)).toBe(plan.fingerprint);
    } finally {
      await client.end();
    }
  });

  // SELECTION is what the SQL takes its event name, entity type, action and
  // summary prefix from (see the script), and what the fingerprint records.
  test('changes when the selection it records changes', async () => {
    const { client } = await freshDatabase();
    try {
      const plan = await readPlan(client);
      const material = Object.fromEntries(Object.entries(plan.rows).map(([table, rows]) => [table, rows.map((row) => Object.values(row))]));
      const original = selection.shadow_events.entity_type;
      try {
        selection.shadow_events.entity_type = 'intake_case';
        expect(fingerprintFor(material)).not.toBe(plan.fingerprint);
      } finally {
        selection.shadow_events.entity_type = original;
      }
      expect(fingerprintFor(material)).toBe(plan.fingerprint);
    } finally {
      await client.end();
    }
  });
});

describe('refusals', () => {
  const GOOD = `sha256:${'a'.repeat(64)}`;
  test.each([
    ['no phrase', { apply: true, expectFingerprint: GOOD }, 'APPLY_WITHOUT_CONFIRM_PHRASE'],
    ['a wrong phrase', { apply: true, confirm: CONFIRM.toLowerCase(), expectFingerprint: GOOD }, 'APPLY_WITHOUT_CONFIRM_PHRASE'],
    ['the audit-row redaction\'s phrase', { apply: true, confirm: 'REDACT INTAKE UPLOAD AUDIT ROWS', expectFingerprint: GOOD }, 'APPLY_WITHOUT_CONFIRM_PHRASE'],
    ['the phrase and a trailing space', { apply: true, confirm: `${CONFIRM} `, expectFingerprint: GOOD }, 'APPLY_WITHOUT_CONFIRM_PHRASE'],
    ['the phrase and more after it', { apply: true, confirm: `${CONFIRM} NOW`, expectFingerprint: GOOD }, 'APPLY_WITHOUT_CONFIRM_PHRASE'],
    ['no fingerprint', { apply: true, confirm: CONFIRM }, 'APPLY_WITHOUT_EXPECTED_FINGERPRINT'],
    ['a malformed fingerprint', { apply: true, confirm: CONFIRM, expectFingerprint: `sha256:${'A'.repeat(64)}` }, 'INVALID_EXPECTED_FINGERPRINT'],
    ['a short fingerprint', { apply: true, confirm: CONFIRM, expectFingerprint: 'sha256:abc' }, 'INVALID_EXPECTED_FINGERPRINT'],
  ])('an apply with %s is refused before any statement', async (_label, options, reason) => {
    const statements: string[] = [];
    const recording = { query: (text: string) => { statements.push(text); return Promise.resolve({ rows: [] }); } };
    const result = await redact(recording as unknown as Client, options, { log: () => {} });
    expect(result).toMatchObject({ status: 'refused', reason });
    expect(statements).toEqual([]);
  });

  test('a malformed apply option is refused before any statement', async () => {
    const statements: string[] = [];
    const recording = { query: (text: string) => { statements.push(text); return Promise.resolve({ rows: [] }); } };
    const result = await redact(recording as unknown as Client, { apply: 'false' }, { log: () => {} });
    expect(result).toMatchObject({ status: 'refused', reason: 'INVALID_APPLY' });
    expect(statements).toEqual([]);
  });
});

// The four tables as they stand, every column, keyed by organization and id.
const COPY_TABLES: Record<string, string> = {
  shadow_events: 'shadow_event_id', shadow_authority_checks: 'authority_check_id', intake_cases: 'intake_case_id', shadow_intake: 'intake_id',
};
type Row = Record<string, unknown> & { organization_id: string };
async function copyTables(target: Client): Promise<Record<string, Map<string, Row>>> {
  const out: Record<string, Map<string, Row>> = {};
  for (const [table, id] of Object.entries(COPY_TABLES)) {
    const rows = (await target.query<{ id: string; row: Row }>(`select ${id}::text as id, to_jsonb(t) as row from pilot.${table} t`)).rows;
    out[table] = new Map(rows.map((r) => [`${r.row.organization_id}|${r.id}`, r.row]));
  }
  return out;
}

// What an applied row must be: the copies replaced by the marker, the stamps
// added, and nothing else changed.
function expectedAfter(table: string, row: Row, redactedAt: string): Row {
  const copy = JSON.parse(JSON.stringify(row)) as Row;
  if (table === 'shadow_intake') return { ...copy, file_name: MARKER };
  const column = table === 'shadow_authority_checks' ? 'metadata' : 'payload';
  const jsonb = copy[column] as Record<string, unknown>;
  const fields: string[] = [];
  for (const key of table === 'shadow_events' ? ['file_name', 'research_requirement'] : ['file_name']) {
    if (key in jsonb) { jsonb[key] = MARKER; fields.push(key); }
  }
  if (table === 'intake_cases' && row.summary === `SHADOW upload: ${(row.payload as Record<string, unknown>).file_name}`) {
    copy.summary = `SHADOW upload: ${MARKER}`;
    fields.push('summary');
  }
  return { ...copy, [column]: { ...jsonb, redacted_at: redactedAt, redacted_fields: fields } };
}

async function records(target: Client) {
  return (await target.query<{ organization_id: string; entity_id: string; event_type: string; details: Record<string, unknown> }>(
    `select organization_id, entity_id, event_type, details from pilot.audit_events
      where entity_type = 'intake_file_name_redaction' order by organization_id`,
  )).rows;
}

const applyWith = (expectFingerprint: string) => ({ apply: true, confirm: CONFIRM, expectFingerprint });

describe('the apply', () => {
  test('replaces only the planned copies, keeps every row and every other key and column, and leaves the near misses', async () => {
    const { client } = await freshDatabase();
    try {
      const plan = await readPlan(client);
      const before = await copyTables(client);
      const out = recorder();
      const result = await redact(client, applyWith(plan.fingerprint), { log: out.log });
      expect(result).toMatchObject({
        status: 'applied',
        plan_fingerprint: plan.fingerprint,
        rows_redacted: { shadow_events: 4, shadow_authority_checks: 4, intake_cases: 4, shadow_intake: 3 },
        organizations: 2,
      });
      const redactedAt = result.redacted_at as string;
      expect(redactedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      const after = await copyTables(client);
      for (const table of Object.keys(COPY_TABLES)) {
        const planned = new Set(plan.rows[table].map((row) => `${row.org}|${row.id}`));
        expect([table, [...after[table].keys()].sort()]).toEqual([table, [...before[table].keys()].sort()]);
        for (const [key, row] of before[table]) {
          const expected = planned.has(key) ? expectedAfter(table, row, redactedAt) : row;
          expect([table, key, after[table].get(key)]).toEqual([table, key, expected]);
        }
      }
      // The other form of summary is left; its payload copy is not.
      const other = after.intake_cases.get(`${ORG_B}|${ids.caseOtherForm}`) as Row;
      expect(other.summary).toBe(`Renamed: ${SENTINEL}`);
      expect((other.payload as Record<string, unknown>).redacted_fields).toEqual(['file_name']);
      // Not a copy: intake_documents keeps the document's own name (Q1 A).
      const documents = await client.query<{ n: number }>(`select count(*)::int as n from pilot.intake_documents where file_name like $1`, [`${SENTINEL}%`]);
      expect(documents.rows[0].n).toBe(3);
      expect(out.text()).not.toContain(SENTINEL);
      for (const [label, id] of Object.entries(ids)) expect([label, out.text().includes(id)]).toEqual([label, false]);
      for (const value of [ORG_A, ORG_B, '@', redactedAt]) expect(out.text()).not.toContain(value);
    } finally {
      await client.end();
    }
  });

  test('writes one record per affected organization: counts and the fingerprint, no ids, no text', async () => {
    const { client } = await freshDatabase();
    try {
      const plan = await readPlan(client);
      const result = await redact(client, applyWith(plan.fingerprint), { log: () => {} });
      const rows = await records(client);
      expect(rows.map((row) => [row.organization_id, row.entity_id, row.event_type])).toEqual([[ORG_A, ORG_A, 'update'], [ORG_B, ORG_B, 'update']]);
      expect(rows.map((row) => row.details.rows_redacted)).toEqual([
        { shadow_events: 3, shadow_authority_checks: 3, intake_cases: 2, shadow_intake: 2 },
        { shadow_events: 1, shadow_authority_checks: 1, intake_cases: 2, shadow_intake: 1 },
      ]);
      for (const row of rows) {
        expect(Object.keys(row.details).sort()).toEqual(['plan_fingerprint', 'redacted_at', 'rows_redacted', 'ruling', 'selection']);
        expect(row.details).toMatchObject({ plan_fingerprint: plan.fingerprint, redacted_at: result.redacted_at, selection });
        expect(row.details.ruling).toMatch(/^Jason 2026-11-09, 'Redact the names' \(OD-2026-11-09-003\), applied by App Overwatch to the copies .* \(OD-2026-12-03-017 item 7; lane REDACT-2, Q1 A and Q2 A\)/);
        const text = JSON.stringify(row.details);
        expect(text).not.toContain(SENTINEL);
        for (const [label, id] of Object.entries(ids)) expect([label, text.includes(id)]).toEqual([label, false]);
      }
    } finally {
      await client.end();
    }
  });

  test('a report after it finds nothing to redact, and an apply on that fingerprint writes nothing', async () => {
    const { client } = await freshDatabase();
    try {
      await redact(client, applyWith((await readPlan(client)).fingerprint), { log: () => {} });
      const report = await redact(client, {}, { log: () => {} });
      for (const counts of Object.values(report.tables ?? {})) expect(counts.to_redact).toBe(0);
      const before = await snapshot(client);
      const again = await redact(client, applyWith(report.plan_fingerprint as string), { log: () => {} });
      expect(again).toEqual({ status: 'nothing-to-redact', plan_fingerprint: report.plan_fingerprint });
      expect(await snapshot(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('a matching row written after the report: PLAN_FINGERPRINT_MISMATCH before any write', async () => {
    const { client } = await freshDatabase();
    try {
      const reviewed = (await readPlan(client)).fingerprint;
      await insertUpload(client, ORG_B, 'late');
      const before = await snapshot(client);
      const out = recorder();
      const result = await redact(client, applyWith(reviewed), { log: out.log });
      expect(result).toMatchObject({ status: 'refused', reason: 'PLAN_FINGERPRINT_MISMATCH', expected: reviewed });
      expect(result.actual).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(result.actual).not.toBe(reviewed);
      expect(await snapshot(client)).toEqual(before);
      expect(await records(client)).toEqual([]);
      expect(out.text()).not.toContain(SENTINEL);
    } finally {
      await client.end();
    }
  });

  test.each([
    ['another key of the jsonb', 'shadow_authority_checks', "new.metadata := new.metadata || '{\"document_type\": \"changed\"}'::jsonb;", 'shadow_authority_checks.other_changed=4'],
    ['another column', 'shadow_intake', "new.classification := 'changed';", 'shadow_intake.other_changed=3'],
    ['a summary', 'intake_cases', "new.summary := new.summary || '.';", 'intake_cases.wrong_summary=4'],
    ['a stamp', 'shadow_events', "new.payload := new.payload || '{\"redacted_at\": \"1999-01-01T00:00:00.000Z\"}'::jsonb;", 'shadow_events.wrong_stamp=4'],
    ['a copy, put back', 'shadow_events', "new.payload := new.payload || jsonb_build_object('file_name', old.payload->'file_name');", 'shadow_events.text_left=4'],
    ['the list of fields', 'shadow_authority_checks', "new.metadata := new.metadata || '{\"redacted_fields\": []}'::jsonb;", 'shadow_authority_checks.wrong_fields=4'],
    ['the row\'s id', 'shadow_events', 'new.shadow_event_id := new.shadow_event_id + 1000000;', 'shadow_events.missing=4'],
  ])('a change to %s during the update: END_STATE_MISMATCH, everything rolled back', async (_label, table, change, mismatch) => {
    const { client } = await freshDatabase();
    try {
      await client.query(`create function pilot.rc_tamper() returns trigger language plpgsql as $$ begin ${change} return new; end $$`);
      await client.query(`create trigger rc_tamper before update on pilot.${table} for each row execute function pilot.rc_tamper()`);
      const plan = await readPlan(client);
      const before = await snapshot(client);
      const result = await redact(client, applyWith(plan.fingerprint), { log: () => {} });
      expect(result).toMatchObject({ status: 'refused', reason: 'END_STATE_MISMATCH' });
      expect(result.mismatches).toContain(mismatch);
      expect(await snapshot(client)).toEqual(before);
      expect(await records(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('a planned row the update skips: UPDATE_COUNT_MISMATCH, everything rolled back', async () => {
    const { client } = await freshDatabase();
    try {
      await client.query('create function pilot.rc_skip() returns trigger language plpgsql as $$ begin return null; end $$');
      await client.query('create trigger rc_skip before update on pilot.shadow_intake for each row execute function pilot.rc_skip()');
      const plan = await readPlan(client);
      const before = await snapshot(client);
      const result = await redact(client, applyWith(plan.fingerprint), { log: () => {} });
      expect(result).toMatchObject({ status: 'refused', reason: 'UPDATE_COUNT_MISMATCH', table: 'shadow_intake', planned: 3, updated: 0 });
      expect(await snapshot(client)).toEqual(before);
      expect(await records(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('a matching row written during the update: END_STATE_MISMATCH (left in scope), everything rolled back', async () => {
    const { client } = await freshDatabase();
    try {
      await client.query(`create function pilot.rc_late() returns trigger language plpgsql as $$ begin
        insert into pilot.shadow_authority_checks
          select (jsonb_populate_record(null::pilot.shadow_authority_checks, to_jsonb(c)
            || jsonb_build_object('authority_check_id', c.authority_check_id + 1000000, 'metadata', jsonb_build_object('file_name', 'late')))).*
            from pilot.shadow_authority_checks c where c.action = 'intake.shadow_upload' limit 1;
        return null; end $$`);
      await client.query('create trigger rc_late after update on pilot.shadow_authority_checks for each statement execute function pilot.rc_late()');
      const plan = await readPlan(client);
      const before = await snapshot(client);
      const result = await redact(client, applyWith(plan.fingerprint), { log: () => {} });
      expect(result).toMatchObject({ status: 'refused', reason: 'END_STATE_MISMATCH', mismatches: ['shadow_authority_checks.left_in_scope=1'] });
      expect(await snapshot(client)).toEqual(before);
      expect(await records(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('it opens a read-write repeatable-read transaction and locks the plan rows before it writes', async () => {
    const { client } = await freshDatabase();
    try {
      const plan = await readPlan(client);
      const statements: string[] = [];
      const recording = { query: (text: string, values?: unknown[]) => { statements.push(text); return client.query(text, values); } };
      await redact(recording as unknown as Client, applyWith(plan.fingerprint), { log: () => {} });
      expect(statements[0]).toBe('begin transaction isolation level repeatable read');
      const firstWrite = statements.findIndex((text) => /^\s*(update|insert)/i.test(text));
      const locked = statements.slice(0, firstWrite).filter((text) => /for no key update\s*$/i.test(text));
      expect(locked).toHaveLength(4);
      expect(statements[statements.length - 1]).toBe('commit');
    } finally {
      await client.end();
    }
  });
});

describe('run(): the command line and the target check', () => {
  function envFor(database: string, overrides: Record<string, string> = {}): Record<string, string> {
    return {
      AZURE_POSTGRES_CONNECTION_STRING: connectionStringFor(database),
      PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
      PPBF_EXPECTED_POSTGRES_DATABASE: database,
      ...overrides,
    };
  }

  test.each([
    ['a mismatched hostname', { PPBF_EXPECTED_POSTGRES_HOSTNAME: 'ppbf-pg-195892.postgres.database.azure.com' }, [], 'POSTGRES_TARGET_MISMATCH'],
    ['a mismatched database', { PPBF_EXPECTED_POSTGRES_DATABASE: 'postgres' }, [], 'POSTGRES_TARGET_MISMATCH'],
    ['no declared hostname', { PPBF_EXPECTED_POSTGRES_HOSTNAME: '' }, [], 'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME'],
    ['no connection string', { AZURE_POSTGRES_CONNECTION_STRING: '' }, [], 'MISSING_CONNECTION_STRING'],
    ['an argument (the scope is always every organization)', {}, ['--all-organizations'], 'UNKNOWN_ARGUMENT'],
    ['an organization argument', {}, ['--organization', ORG_A], 'UNKNOWN_ARGUMENT'],
    ['an apply with no phrase', { PPBF_INTAKE_COPIES_REDACT_APPLY: 'true', PPBF_INTAKE_COPIES_REDACT_EXPECT_FINGERPRINT: `sha256:${'a'.repeat(64)}` }, [], 'APPLY_WITHOUT_CONFIRM_PHRASE'],
    ['an apply with no fingerprint', { PPBF_INTAKE_COPIES_REDACT_APPLY: 'true', PPBF_INTAKE_COPIES_REDACT_CONFIRM: CONFIRM }, [], 'APPLY_WITHOUT_EXPECTED_FINGERPRINT'],
    ['an apply with a malformed fingerprint', { PPBF_INTAKE_COPIES_REDACT_APPLY: 'true', PPBF_INTAKE_COPIES_REDACT_CONFIRM: CONFIRM, PPBF_INTAKE_COPIES_REDACT_EXPECT_FINGERPRINT: 'sha256:abc' }, [], 'INVALID_EXPECTED_FINGERPRINT'],
  ])('refuses %s before a client is created', async (_label, overrides, argv, reason) => {
    const createClient = jest.fn();
    const out = recorder();
    const result = await runTool(envFor('unused', overrides as Record<string, string>), argv as string[], { createClient, log: out.log });
    expect(result).toMatchObject({ status: 'refused', reason });
    expect(createClient).not.toHaveBeenCalled();
    // Exactly the reason: no argument, organization, host or connection string (it carries the password).
    expect(out.lines).toEqual([JSON.stringify({ event: 'refused', reason })]);
  });

  test("end to end on this suite's own database: a report, nothing written", async () => {
    const { client, name } = await freshDatabase();
    try {
      const before = await snapshot(client);
      const out = recorder();
      const result = await runTool(envFor(name), [], { log: out.log });
      expect(result).toMatchObject({ status: 'report', tables: EXPECTED_COUNTS, stored_paths_outside_quarantine: EXPECTED_STORED_PATHS });
      expect(out.text()).not.toContain(SENTINEL);
      expect(await snapshot(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test("PPBF_INTAKE_COPIES_REDACT_APPLY other than exactly 'true' is a report", async () => {
    const { client, name } = await freshDatabase();
    try {
      const before = await snapshot(client);
      const result = await runTool(envFor(name, { PPBF_INTAKE_COPIES_REDACT_APPLY: 'TRUE' }), [], { log: () => {} });
      expect(result.status).toBe('report');
      expect(await snapshot(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });

  // pg's DatabaseError carries a constraint field even when it names none.
  test.each([
    ['no constraint', { code: '42P01', constraint: undefined }, { reason: 'Error', code: '42P01' }],
    ['a constraint', { code: '23505', constraint: 'pilot_shadow_intake_pk' }, { reason: 'Error', code: '23505', constraint: 'pilot_shadow_intake_pk' }],
  ])('a database error with %s prints its name, code and constraint only', async (_label, fields, printed) => {
    const out = recorder();
    const failing = {
      on: () => {},
      connect: async () => {},
      end: async () => {},
      query: async (text: string) => {
        if (text.startsWith('select')) throw Object.assign(new Error(`relation holds ${SENTINEL}`), { detail: SENTINEL, ...fields });
        return { rows: [] };
      },
    };
    const result = await runTool(envFor('unused'), [], { createClient: () => failing, log: out.log });
    expect(result).toEqual({ status: 'failed', constraint: undefined, ...printed });
    expect(out.lines).toEqual([JSON.stringify({ event: 'failed', ...printed })]);
  });

  describe('as a command (node scripts/pilot-redact-intake-file-name-copies.mjs)', () => {
    // Only PATH, NODE_ENV and the given values: nothing else from this runner's environment reaches the tool.
    const runScript = (env: Record<string, string>) =>
      spawnSync(process.execPath, [TOOL_PATH], { env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', ...env }, encoding: 'utf8', timeout: 120_000 });

    test('a report exits 0 and prints only the counts and the fingerprint', async () => {
      const { client, name } = await freshDatabase();
      try {
        const before = await snapshot(client);
        const result = runScript(envFor(name));
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        const printed = JSON.parse(result.stdout) as Record<string, unknown>;
        expect(Object.keys(printed).sort()).toEqual(['event', 'mode', 'note', 'plan_fingerprint', 'stored_paths_outside_quarantine', 'tables']);
        expect(printed).toMatchObject({
          event: 'intake.file_name_copies_redaction.report', mode: 'report', tables: EXPECTED_COUNTS, stored_paths_outside_quarantine: EXPECTED_STORED_PATHS,
        });
        expect(printed.plan_fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
        const text = result.stdout;
        for (const value of [SENTINEL, MARKER, '@', ORG_A, ORG_B, ACCOUNT_A, ACCOUNT_B, name]) expect(text).not.toContain(value);
        for (const [label, id] of Object.entries(ids)) expect([label, text.includes(id)]).toEqual([label, false]);
        expect(await snapshot(client)).toEqual(before);
      } finally {
        await client.end();
      }
    });

    test('an apply on the reviewed fingerprint exits 0 and prints only counts and the fingerprint', async () => {
      const { client, name } = await freshDatabase();
      try {
        const reviewed = JSON.parse(runScript(envFor(name)).stdout).plan_fingerprint as string;
        const result = runScript(envFor(name, {
          PPBF_INTAKE_COPIES_REDACT_APPLY: 'true', PPBF_INTAKE_COPIES_REDACT_CONFIRM: CONFIRM, PPBF_INTAKE_COPIES_REDACT_EXPECT_FINGERPRINT: reviewed,
        }));
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        const lines = result.stdout.trimEnd().split('\n');
        expect(JSON.parse(lines[lines.length - 1])).toEqual({
          event: 'intake.file_name_copies_redaction.completed',
          mode: 'apply',
          plan_fingerprint: reviewed,
          rows_redacted: { shadow_events: 4, shadow_authority_checks: 4, intake_cases: 4, shadow_intake: 3 },
          organizations: 2,
        });
        expect(JSON.parse(lines.slice(0, -1).join('\n'))).toMatchObject({ event: 'intake.file_name_copies_redaction.plan', mode: 'apply', plan_fingerprint: reviewed });
        for (const value of [SENTINEL, MARKER, '@', ORG_A, ORG_B, ACCOUNT_A, ACCOUNT_B, name]) expect(result.stdout).not.toContain(value);
        for (const [label, id] of Object.entries(ids)) expect([label, result.stdout.includes(id)]).toEqual([label, false]);
        expect((await records(client)).length).toBe(2);
      } finally {
        await client.end();
      }
    });

    test('a refusal exits 1 and prints only its reason', () => {
      const result = runScript(envFor('unused', { PPBF_INTAKE_COPIES_REDACT_APPLY: 'true' }));
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(JSON.parse(result.stderr)).toEqual({ event: 'intake.file_name_copies_redaction.refused', reason: 'APPLY_WITHOUT_CONFIRM_PHRASE' });
    });

    // pg reads sslrootcert while the client is built, before run() can catch:
    // the error reaches the command's own catch, and its message holds the path.
    test('a failure outside run() exits 1 and prints the error name only', () => {
      const missing = path.join(os.tmpdir(), `${SENTINEL}-no-such-dir`, 'root.crt');
      const connectionString = `${connectionStringFor('unused')}?sslrootcert=${encodeURIComponent(missing)}`;
      const result = runScript(envFor('unused', { AZURE_POSTGRES_CONNECTION_STRING: connectionString }));
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).not.toContain(SENTINEL);
      expect(JSON.parse(result.stderr)).toEqual({ event: 'intake.file_name_copies_redaction.failed', reason: 'Error' });
    });
  });
});
