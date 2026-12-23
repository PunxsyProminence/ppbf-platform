// Real PostgreSQL proof that a reopened SHADOW conversation reads each cited
// source's study population and applicability back through the stored-citation
// SQL in loadConversationMessages (OD-2026-12-20-004 D24; follow-up to #2954).
//
// Spins up the disposable local-only embedded Postgres the other suites use.
// It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-shadow-reopen-population-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_shadow_reopen_population';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
        return;
      }
      server.close(() => reject(new Error('Could not determine a free port')));
    });
  });
}

const ORG = 'org-rp-1';
const ADMIN = 'acct-rp-admin';
const actor = { accountId: ADMIN, organizationId: ORG, athleteId: null, role: 'organization_admin' as const };

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let evidence: typeof import('./shadowEvidence');
let conversations: typeof import('./shadowConversations');

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

/** An approved, verified source with one indexed document and passage. The population columns are left to the schema's defaults. */
async function citableSource(name: string): Promise<void> {
  await db.query(
    `insert into pilot.shadow_library_sources
       (source_id, organization_id, title, source_type, authority_tier, status, rights_status,
        approval_state, verification_state, approved_by_account_id, approved_at, verified_by_account_id, verified_at)
     values ($1, $2, $3, 'peer_reviewed', 1, 'active', 'ppbf_owned', 'approved', 'verified', $4, now(), $4, now())`,
    [`src-${name}`, ORG, `Title ${name}`, ADMIN],
  );
  await db.query(
    `insert into pilot.shadow_library_documents
       (document_id, source_id, organization_id, document_name, ingest_state, index_completed_at,
        approval_state, verification_state, approved_by_account_id, approved_at, verified_by_account_id, verified_at)
     values ($1, $2, $3, $1, 'indexed', now(), 'approved', 'verified', $4, now(), $4, now())`,
    [`doc-${name}`, `src-${name}`, ORG, ADMIN],
  );
  await db.query(
    `insert into pilot.shadow_library_chunks
       (chunk_id, document_id, source_id, organization_id, ordinal, text_content, text_kind)
     values ($1, $2, $3, $4, 1, $5, 'full_text')`,
    [`chunk-${name}`, `doc-${name}`, `src-${name}`, ORG, `Southpaw footwork pivot: passage ${name}.`],
  );
}

async function grade(name: string, population: string, applicability: string): Promise<void> {
  await db.query(
    `update pilot.shadow_library_sources
        set study_population = $2, population_applicability = $3,
            population_applicability_confirmed_by_account_id = $4, population_applicability_confirmed_at = now()
      where source_id = $1`,
    [`src-${name}`, population, applicability, ADMIN],
  );
}

beforeAll(async () => {
  PG_PORT = await freePort();

  serverProcess = spawn(
    process.execPath,
    [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  ) as ChildProcessByStdio<null, Readable, Readable>;
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += String(chunk);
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

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  db = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>)(db, {
    infraDir: INFRA_DIR,
  });

  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, 'Test Gym', 'active')`,
    [ORG],
  );
  await db.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'organization_admin', $2, 'microsoft')`,
    [ADMIN, ORG],
  );

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  evidence = await import('./shadowEvidence');
  conversations = await import('./shadowConversations');
});

afterAll(async () => {
  const { closePool } = await import('./db');
  await closePool().catch(() => {});
  await db?.end().catch(() => {});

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

describe('a reopened conversation carries each cited source\'s population labels (OD-2026-12-20-004 D24)', () => {
  test('seeded values come back per source, and a fresh source reads unknown and pending', async () => {
    await citableSource('youth');
    await citableSource('adult');
    await citableSource('fresh');
    await grade('youth', 'adolescents', 'applies_with_limits');
    await grade('adult', 'adults', 'does_not_apply');

    const bundle = await evidence.retrieveShadowEvidenceBundle({ actor, queryText: 'southpaw footwork pivot' });
    expect(bundle.items.map((item) => item.chunkId).sort()).toEqual(['chunk-adult', 'chunk-fresh', 'chunk-youth']);

    const conversationId = randomUUID();
    const messageId = randomUUID();
    await db.query(
      `insert into pilot.shadow_chat_sessions (conversation_id, organization_id, account_id) values ($1, $2, $3)`,
      [conversationId, ORG, ADMIN],
    );
    await db.query(
      `insert into pilot.shadow_chat_messages (message_id, conversation_id, organization_id, account_id, role, content, response_state)
       values ($1, $2, $3, $4, 'assistant', 'An answer.', 'ok')`,
      [messageId, conversationId, ORG, ADMIN],
    );
    for (const [index, item] of bundle.items.entries()) {
      await db.query(
        `insert into pilot.shadow_message_citations (assistant_message_id, evidence_id, bundle_id, organization_id, account_id, ordinal)
         values ($1, $2, $3, $4, $5, $6)`,
        [messageId, item.evidenceId, bundle.bundleId, ORG, ADMIN, index + 1],
      );
    }

    const [message] = await conversations.loadConversationMessages({ actor, conversationId });
    // The fields are returned at run time; ShadowConversationMessage's citation type does not declare them.
    const citations = (message.citations ?? []) as Array<{
      sourceTitle: string; studyPopulation?: string; populationApplicability?: string;
    }>;
    const labels = Object.fromEntries(citations.map(
      (citation) => [citation.sourceTitle, [citation.studyPopulation, citation.populationApplicability]],
    ));
    expect(labels).toEqual({
      'Title youth': ['adolescents', 'applies_with_limits'],
      'Title adult': ['adults', 'does_not_apply'],
      'Title fresh': ['unknown', 'pending'],
    });
  });
});
