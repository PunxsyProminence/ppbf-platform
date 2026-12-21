// Real PostgreSQL-backed test for the SHADOW Library write path.
//
// The audit in #36 found that the Library could not be populated at all: the
// four endpoints seed:shadow:library POSTs to did not exist, so no source, no
// document and no chunk could ever be written. searchShadowLibrary therefore
// always returned zero rows, deriveEvidenceTier always saw zero citations, and
// the four-tier evidence shading on every answer was decorative.
//
// Unit tests with a mocked shadowLibrary module can show that the new routes
// call the right functions, but they cannot show that a seeded document is
// actually retrievable afterwards -- that depends on real SQL, on the review
// gate, and on the several state columns searchShadowLibrary requires. This
// test drives the whole cascade against a real database instead:
//
//   register source -> register document -> register chunks
//     -> search finds nothing (nothing is approved yet)
//     -> approve source, complete indexing, approve document
//     -> search finds the chunk
//
// Spins up the same disposable, local-only embedded Postgres instance the
// session-expiry suite uses (scripts/test-embedded-pg-server.mjs). It NEVER
// connects to production or staging: the database is created fresh here and
// the instance is torn down at the end of the run.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import { requirePrincipal } from './http';
import type { PilotPrincipal } from './auth';

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-shadow-library-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_shadow_library';

const ORG_ID = 'org-library-test';
const ACCOUNT_ID = 'acct-curator';
const OTHER_ORG_ID = 'org-library-other';
const OTHER_ACCOUNT_ID = 'acct-curator-other';

// The base schema creates the four shadow_library tables; the evidence
// migration adds the approval/verification/index_completed_at columns that the
// review gate and searchShadowLibrary both depend on. The retraction
// surveillance migration adds retrieval_suppressed, which searchShadowLibrary
// also excludes on -- see its own "not coalesce(s.retrieval_suppressed, false)"
// predicate. That column dependency is the same shape as approval_state's:
// deploying the code before the migration would 42703 on every search, so the
// runbook (apply-migrations.yml) applies migrations before the code that
// depends on them, same as it always has.
const SCHEMA_FILES = [
  'pilot_slice_postgres.sql',
  // Applied because PRODUCTION HAS IT: it adds pilot.athletes.deleted_at, which
  // the authorization queries in access.ts now require. deploy-production's
  // schema check asserts every migration's `add column` exists in the live
  // database, and it passed on the 2026-08-27 release. A fixture without it
  // builds a schema nobody runs.
  'pilot_slice_postgres_data_retention_deletion_migration.sql',
  'pilot_slice_postgres_shadow_runtime_migration.sql',
  'pilot_slice_postgres_shadow_evidence_migration.sql',
  'pilot_slice_postgres_shadow_chunk_embedding_migration.sql',
  'pilot_slice_postgres_retraction_surveillance_migration.sql',
  // The shared platform shelf (__platform__), which search reads and coverage
  // now counts (R1, Jason 2026-09-29).
  'pilot_slice_postgres_platform_library_scope_migration.sql',
  // The rights marker and the full-text rule the library writers now carry.
  'pilot_slice_postgres_source_rights_migration.sql',
  'pilot_slice_postgres_library_study_population_migration.sql',
];

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;

const mockRequirePrincipal = requirePrincipal as jest.MockedFunction<typeof requirePrincipal>;

type Routes = {
  postSource: typeof import('@/app/api/pilot/shadow/library/sources/route').POST;
  getSources: typeof import('@/app/api/pilot/shadow/library/sources/route').GET;
  postDocument: typeof import('@/app/api/pilot/shadow/library/documents/route').POST;
  postChunk: typeof import('@/app/api/pilot/shadow/library/chunks/route').POST;
  postCoverage: typeof import('@/app/api/pilot/shadow/library/capability-coverage/route').POST;
  patchReview: typeof import('@/app/api/pilot/shadow/evidence/review/route').PATCH;
  searchShadowLibrary: typeof import('./shadowLibrary').searchShadowLibrary;
};

let routes: Routes;

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

function principal(role: PilotPrincipal['role'] = 'organization_admin'): PilotPrincipal {
  return {
    accountId: ACCOUNT_ID,
    role,
    organizationId: ORG_ID,
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  };
}

function jsonRequest(url: string, method: string, body: Record<string, unknown>): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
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

async function rawQuery<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await client.connect();
  try {
    const result = await client.query<T>(sql, params);
    return result.rows;
  } finally {
    await client.end();
  }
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

  const migrateClient = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await migrateClient.connect();
  for (const file of SCHEMA_FILES) {
    await migrateClient.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
  }
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await migrateClient.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }
  // The evidence migration declares approved_by_account_id / verified_by_account_id
  // as foreign keys into pilot.accounts, so the reviewer has to be a real row
  // or every approval fails on the constraint rather than on its own logic.
  for (const [accountId, org] of [[ACCOUNT_ID, ORG_ID], [OTHER_ACCOUNT_ID, OTHER_ORG_ID]]) {
    await migrateClient.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ($1, 'organization_admin', $2, 'microsoft') on conflict do nothing`,
      [accountId, org],
    );
  }
  await migrateClient.end();

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it), so
  // production and staging can never take this path.
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  // Imported only after the connection string is in place, so the app's lazily
  // constructed pool targets this disposable database.
  routes = {
    postSource: (await import('@/app/api/pilot/shadow/library/sources/route')).POST,
    getSources: (await import('@/app/api/pilot/shadow/library/sources/route')).GET,
    postDocument: (await import('@/app/api/pilot/shadow/library/documents/route')).POST,
    postChunk: (await import('@/app/api/pilot/shadow/library/chunks/route')).POST,
    postCoverage: (await import('@/app/api/pilot/shadow/library/capability-coverage/route')).POST,
    patchReview: (await import('@/app/api/pilot/shadow/evidence/review/route')).PATCH,
    searchShadowLibrary: (await import('./shadowLibrary')).searchShadowLibrary,
  };
});

afterAll(async () => {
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

beforeEach(() => {
  mockRequirePrincipal.mockReset();
  mockRequirePrincipal.mockResolvedValue(principal());
});

async function search(queryText: string) {
  return routes.searchShadowLibrary({
    organizationId: ORG_ID,
    actorAccountId: ACCOUNT_ID,
    actorRole: 'organization_admin',
    athleteId: null,
    scope: 'scoped',
    queryText,
  });
}

describe('SHADOW Library write path (real database)', () => {
  // Mirrors seed-shadow-library.mjs step for step, including the doctrine text
  // it chunks, so a change that breaks the seed script breaks this first.
  const DOCTRINE = 'SHADOW must never assert a clinical conclusion without cited evidence from an approved source.';
  let sourceId: string;
  let documentId: string;

  test('step 2: registers a doctrine source', async () => {
    const response = await routes.postSource(jsonRequest('/api/pilot/shadow/library/sources', 'POST', {
      title: 'SHADOW Canonical Authority Model',
      publisher: 'Punxsy Prominence',
      source_type: 'internal_policy',
      // PPBF's own doctrine, so its full text may be held (source rights).
      rights_status: 'ppbf_owned',
      authority_tier: 1,
      status: 'active',
      publication_date: '2026-07-15',
      metadata: { canonical: true, doctrine_kind: 'shadow-authority-model' },
    }));
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload.source.source_id).toMatch(/^source_/);
    sourceId = payload.source.source_id;
  });

  test('the seed script can find the source it just registered', async () => {
    const response = await routes.getSources(
      new NextRequest(
        'http://localhost/api/pilot/shadow/library/sources?source_type=internal_policy&status=active&limit=200',
        { method: 'GET' },
      ),
    );
    const payload = await response.json();

    // findCanonicalSource matches on this metadata, and re-registers the whole
    // doctrine set if it comes back empty.
    const found = payload.items.find(
      (item: { metadata?: Record<string, unknown> }) => item.metadata?.doctrine_kind === 'shadow-authority-model',
    );
    expect(found).toBeDefined();
    expect(found.source_id).toBe(sourceId);
  });

  test('step 3: registers a document against that source', async () => {
    const response = await routes.postDocument(jsonRequest('/api/pilot/shadow/library/documents', 'POST', {
      source_id: sourceId,
      document_name: 'SHADOW Canonical Authority Model',
      content_sha256: 'b'.repeat(64),
      ingest_state: 'chunking',
      metadata: { canonical: true },
    }));
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload.document.document_id).toMatch(/^doc_/);
    documentId = payload.document.document_id;
  });

  test('step 4: registers chunks against that document', async () => {
    const response = await routes.postChunk(jsonRequest('/api/pilot/shadow/library/chunks', 'POST', {
      document_id: documentId,
      ordinal: 0,
      text_content: DOCTRINE,
      metadata: { canonical: true, chunk_type: 'doctrine' },
    }));

    expect(response.status).toBe(201);

    const rows = await rawQuery<{ text_content: string }>(
      'select text_content from pilot.shadow_library_chunks where document_id = $1',
      [documentId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].text_content).toBe(DOCTRINE);
  });

  test('a freshly seeded chunk is NOT yet retrievable', async () => {
    const results = await search('clinical conclusion evidence');

    // This is the review gate doing its job, not a failure. Everything written
    // above is pending_review/unverified, and searchShadowLibrary requires an
    // approved, verified, indexed document. Seeding alone must never make
    // content citable.
    expect(results).toHaveLength(0);
  });

  test('approving the source alone is still not enough', async () => {
    const response = await routes.patchReview(jsonRequest('/api/pilot/shadow/evidence/review', 'PATCH', {
      entityType: 'source',
      entityId: sourceId,
      action: 'review',
      approvalState: 'approved',
    }));
    expect(response.status).toBe(200);

    // The document is still un-indexed and unapproved.
    expect(await search('clinical conclusion evidence')).toHaveLength(0);
  });

  test('the full review sequence makes the chunk retrievable', async () => {
    const indexing = await routes.patchReview(jsonRequest('/api/pilot/shadow/evidence/review', 'PATCH', {
      entityType: 'document',
      entityId: documentId,
      action: 'complete_indexing',
    }));
    expect(indexing.status).toBe(200);

    const approval = await routes.patchReview(jsonRequest('/api/pilot/shadow/evidence/review', 'PATCH', {
      entityType: 'document',
      entityId: documentId,
      action: 'review',
      approvalState: 'approved',
    }));
    expect(approval.status).toBe(200);

    const results = await search('clinical conclusion evidence');

    // The cascade the audit traced -- no write path -> empty search -> zero
    // citations -> decorative evidence tiers -- is closed at its first link.
    expect(results).toHaveLength(1);
    expect(results[0].text_content).toBe(DOCTRINE);
    expect(results[0].source_title).toBe('SHADOW Canonical Authority Model');
    expect(results[0].authority_tier).toBe(1);
  });

  test('adding a chunk to an approved document withdraws it from search again', async () => {
    const response = await routes.postChunk(jsonRequest('/api/pilot/shadow/library/chunks', 'POST', {
      document_id: documentId,
      ordinal: 1,
      text_content: 'A second passage added after the reviewer approved the first.',
    }));
    expect(response.status).toBe(201);

    // createShadowLibraryChunk resets the document to chunking/pending_review.
    // The reviewer approved the text they saw, not text that arrived later, so
    // the whole document must go back through review.
    expect(await search('clinical conclusion evidence')).toHaveLength(0);
  });

  // CL-C3. The chunk used to be committed first and the document reset after
  // a network call to the embedding service, as separate statements. For that
  // whole window -- and for good, if the process died or the pool failed in it
  // -- the unreviewed chunk was searchable under the still-approved document.
  test('a new chunk is never searchable under the approved document, even while it is being embedded', async () => {
    for (const action of [{ action: 'complete_indexing' }, { action: 'review', approvalState: 'approved' }]) {
      const response = await routes.patchReview(jsonRequest('/api/pilot/shadow/evidence/review', 'PATCH', {
        entityType: 'document',
        entityId: documentId,
        ...action,
      }));
      expect(response.status).toBe(200);
    }
    expect(await search('clinical conclusion evidence')).toHaveLength(1);

    const embeddings = await import('./shadowEmbeddings');
    const seenDuringEmbedding: number[] = [];
    let inside = false;
    const spy = jest.spyOn(embeddings, 'embedText').mockImplementation(async () => {
      if (!inside) {
        inside = true;
        seenDuringEmbedding.push((await search('quokka unreviewed passage')).length);
        inside = false;
      }
      return null;
    });
    try {
      const response = await routes.postChunk(jsonRequest('/api/pilot/shadow/library/chunks', 'POST', {
        document_id: documentId,
        ordinal: 2,
        text_content: 'A quokka unreviewed passage added after approval.',
      }));
      expect(response.status).toBe(201);
    } finally {
      spy.mockRestore();
    }

    expect(seenDuringEmbedding).toEqual([0]);
    expect(await search('quokka unreviewed passage')).toHaveLength(0);
  });
});

// RINT-01. Manual text intake writes a document that declares how many parts
// its text has, then writes the parts one request at a time. A run that stops
// part-way leaves a document holding the first few parts. Before this gate,
// "at least one non-empty chunk" let a reviewer index and approve it, and
// search then served a truncated excerpt as the whole. Everything below goes
// through the real routes against the real schema.
describe('manual text intake: an incomplete excerpt cannot be indexed, approved or served (real database)', () => {
  const PARTS = [
    'Zebrafinch alpha passage one of the pasted excerpt.',
    'Zebrafinch beta passage two of the pasted excerpt.',
    'Zebrafinch gamma passage three of the pasted excerpt.',
  ];
  let sourceId: string;

  // A source that is not owned or open-licence holds a capped number of chunks
  // in all (MAX_EXCERPT_CHUNKS_PER_NON_OWNED_SOURCE), so each document here gets
  // an approved source of its own.
  async function approvedSource(): Promise<string> {
    const response = await routes.postSource(jsonRequest('/api/pilot/shadow/library/sources', 'POST', {
      title: 'Zebrafinch Monograph',
      source_type: 'peer_reviewed',
      authority_tier: 2,
      status: 'active',
    }));
    expect(response.status).toBe(201);
    const id = (await response.json()).source.source_id as string;
    const approved = await routes.patchReview(jsonRequest('/api/pilot/shadow/evidence/review', 'PATCH', {
      entityType: 'source', entityId: id, action: 'review', approvalState: 'approved',
    }));
    expect(approved.status).toBe(200);
    return id;
  }

  async function manualDocument(name: string, metadata: Record<string, unknown>): Promise<string> {
    sourceId = await approvedSource();
    const response = await routes.postDocument(jsonRequest('/api/pilot/shadow/library/documents', 'POST', {
      source_id: sourceId,
      document_name: name,
      metadata,
    }));
    expect(response.status).toBe(201);
    return (await response.json()).document.document_id as string;
  }

  async function part(documentId: string, ordinal: number, text: string) {
    const response = await routes.postChunk(jsonRequest('/api/pilot/shadow/library/chunks', 'POST', {
      document_id: documentId,
      ordinal,
      text_content: text,
      metadata: { intake_method: 'manual_text', locator: 'p. 1', join_before: ordinal === 0 ? '' : '\n\n' },
    }));
    expect(response.status).toBe(201);
  }

  function review(documentId: string, body: Record<string, unknown>) {
    return routes.patchReview(jsonRequest('/api/pilot/shadow/evidence/review', 'PATCH', {
      entityType: 'document',
      entityId: documentId,
      ...body,
    }));
  }

  async function ingestState(documentId: string) {
    const rows = await rawQuery<{ ingest_state: string; index_completed_at: string | null; approval_state: string }>(
      'select ingest_state, index_completed_at, approval_state from pilot.shadow_library_documents where document_id = $1',
      [documentId],
    );
    return rows[0];
  }

  test('setup: an approved source for the excerpts', async () => {
    const response = await routes.postSource(jsonRequest('/api/pilot/shadow/library/sources', 'POST', {
      title: 'Zebrafinch Monograph',
      source_type: 'peer_reviewed',
      authority_tier: 2,
      status: 'active',
    }));
    expect(response.status).toBe(201);
    sourceId = (await response.json()).source.source_id;
    const approved = await routes.patchReview(jsonRequest('/api/pilot/shadow/evidence/review', 'PATCH', {
      entityType: 'source', entityId: sourceId, action: 'review', approvalState: 'approved',
    }));
    expect(approved.status).toBe(200);
  });

  test('two of three declared parts stored: indexing is refused with the count, approval is refused, nothing is served', async () => {
    const documentId = await manualDocument('Partial excerpt', { intake_method: 'manual_text', locator: 'p. 1', chunk_count: 3 });
    await part(documentId, 0, PARTS[0]);
    await part(documentId, 1, PARTS[1]);

    const indexing = await review(documentId, { action: 'complete_indexing' });
    expect(indexing.status).toBe(409);
    const body = await indexing.json();
    expect(body.code).toBe('SHADOW_LIBRARY_DOCUMENT_INCOMPLETE');
    expect(body.error).toContain('2 of 3 parts');

    const state = await ingestState(documentId);
    expect(state.ingest_state).not.toBe('indexed');
    expect(state.index_completed_at).toBeNull();

    // Approval needs an indexed document, so the refusal above closes it too.
    const approval = await review(documentId, { action: 'review', approvalState: 'approved' });
    expect(approval.status).toBe(404);
    expect((await ingestState(documentId)).approval_state).toBe('pending_review');

    expect(await search('zebrafinch alpha passage')).toHaveLength(0);

    // The same document, once the missing part arrives, goes through.
    await part(documentId, 2, PARTS[2]);
    expect((await review(documentId, { action: 'complete_indexing' })).status).toBe(200);
    expect((await review(documentId, { action: 'review', approvalState: 'approved' })).status).toBe(200);
    const served = await search('zebrafinch passage excerpt');
    expect(served.map((result) => result.text_content).sort()).toEqual([...PARTS].sort());
  });

  test('the right number of parts at the wrong ordinals is still incomplete', async () => {
    const documentId = await manualDocument('Gapped excerpt', { intake_method: 'manual_text', locator: 'p. 2', chunk_count: 2 });
    await part(documentId, 0, 'Quokka first passage.');
    await part(documentId, 5, 'Quokka stray passage.');

    const indexing = await review(documentId, { action: 'complete_indexing' });
    expect(indexing.status).toBe(409);
    expect((await ingestState(documentId)).ingest_state).not.toBe('indexed');
  });

  test('first and last part present with the middle one missing is still incomplete', async () => {
    // min and max ordinals look right here; only the count gives it away.
    const documentId = await manualDocument('Holed excerpt', { intake_method: 'manual_text', locator: 'p. 2', chunk_count: 3 });
    await part(documentId, 0, 'Bilby first passage.');
    await part(documentId, 2, 'Bilby last passage.');

    const indexing = await review(documentId, { action: 'complete_indexing' });
    expect(indexing.status).toBe(409);
    expect((await indexing.json()).error).toContain('2 of 3 parts');
    expect((await ingestState(documentId)).ingest_state).not.toBe('indexed');
  });

  test.each([
    ['missing', { intake_method: 'manual_text', locator: 'p. 3' }],
    ['zero', { intake_method: 'manual_text', locator: 'p. 3', chunk_count: 0 }],
    ['not a number', { intake_method: 'manual_text', locator: 'p. 3', chunk_count: 'two' }],
    ['a fraction', { intake_method: 'manual_text', locator: 'p. 3', chunk_count: 1.5 }],
    // Past what ::int holds: must be the same clean refusal, not a cast error.
    ['too large to be real', { intake_method: 'manual_text', locator: 'p. 3', chunk_count: 9999999999 }],
  ])('a manual-text document whose declared count is %s fails closed', async (label, metadata) => {
    const documentId = await manualDocument(`Undeclared excerpt (${label})`, metadata);
    await part(documentId, 0, `Numbat passage for the ${label} case.`);

    const indexing = await review(documentId, { action: 'complete_indexing' });
    expect(indexing.status).toBe(409);
    expect((await indexing.json()).code).toBe('SHADOW_LIBRARY_DOCUMENT_INCOMPLETE');
    expect((await ingestState(documentId)).ingest_state).not.toBe('indexed');
  });

  test('a manual-text document with no parts at all is refused as incomplete', async () => {
    const documentId = await manualDocument('Empty excerpt', { intake_method: 'manual_text', locator: 'p. 4', chunk_count: 3 });

    const indexing = await review(documentId, { action: 'complete_indexing' });
    expect(indexing.status).toBe(409);
    expect((await indexing.json()).error).toContain('0 of 3 parts');
  });

  test('a complete, approved excerpt that gains a part is withdrawn and cannot be indexed again', async () => {
    const documentId = await manualDocument('Grown excerpt', { intake_method: 'manual_text', locator: 'p. 5', chunk_count: 1 });
    await part(documentId, 0, 'Dunnart only passage.');
    expect((await review(documentId, { action: 'complete_indexing' })).status).toBe(200);
    expect((await review(documentId, { action: 'review', approvalState: 'approved' })).status).toBe(200);
    // Keyword search also matches the other excerpts' shared words, so count
    // this document's chunks only.
    const served = async () =>
      (await search('dunnart only passage')).filter((result) => result.document_id === documentId);
    expect(await served()).toHaveLength(1);

    await part(documentId, 1, 'Dunnart passage nobody declared.');
    expect(await served()).toHaveLength(0);
    expect((await review(documentId, { action: 'complete_indexing' })).status).toBe(409);
  });

  test('a document that is not manual text intake is not held to a declared count', async () => {
    // The imported corpus and the doctrine seed declare nothing. A stray
    // chunk_count on such a document must not start gating it.
    const documentId = await manualDocument('Seeded document', { canonical: true, chunk_count: 9 });
    await part(documentId, 0, 'Wombat seeded passage.');
    expect((await review(documentId, { action: 'complete_indexing' })).status).toBe(200);
    expect((await ingestState(documentId)).ingest_state).toBe('indexed');
  });
});

describe('capability coverage (real database)', () => {
  test('a rule with no matching source grades as uncovered', async () => {
    const response = await routes.postCoverage(
      jsonRequest('/api/pilot/shadow/library/capability-coverage', 'POST', {
        capability_key: 'shadow.doctrine.nutrition',
        required_source_types: ['peer_reviewed'],
        minimum_authority_tier: 1,
        minimum_source_count: 1,
      }),
    );
    expect(response.status).toBe(201);

    const recompute = await routes.postCoverage(
      jsonRequest('/api/pilot/shadow/library/capability-coverage', 'POST', { action: 'recompute' }),
    );
    const payload = await recompute.json();

    const rule = payload.items.find(
      (item: { capability_key: string }) => item.capability_key === 'shadow.doctrine.nutrition',
    );
    expect(rule.coverage_state).toBe('uncovered');
  });

  // Coverage counts what search can serve, not what is registered. The last
  // write-path test left the doctrine document withdrawn (a chunk arrived after
  // approval), so search returns nothing for it -- and coverage must say so
  // until the document is reviewed again. It used to read covered throughout.
  test('a rule matching the registered doctrine source grades as covered only once search can serve it', async () => {
    await routes.postCoverage(jsonRequest('/api/pilot/shadow/library/capability-coverage', 'POST', {
      capability_key: 'shadow.doctrine.authority-boundary',
      required_source_types: ['internal_policy'],
      minimum_authority_tier: 1,
      minimum_source_count: 1,
    }));

    async function recomputedState(): Promise<string> {
      const recompute = await routes.postCoverage(
        jsonRequest('/api/pilot/shadow/library/capability-coverage', 'POST', { action: 'recompute' }),
      );
      const payload = await recompute.json();
      const rule = payload.items.find(
        (item: { capability_key: string }) => item.capability_key === 'shadow.doctrine.authority-boundary',
      );
      return rule.coverage_state;
    }

    async function gapTicket() {
      const [ticket] = await rawQuery<{ status: string; metadata: Record<string, unknown> }>(
        `select status, metadata from pilot.shadow_research_requirements
         where organization_id = $1
           and source_event_name = 'SHADOW_LIBRARY_CAPABILITY_GAP_DETECTED'
           and source_entity_id = $2`,
        [ORG_ID, 'shadow.doctrine.authority-boundary'],
      );
      return ticket;
    }

    expect(await search('clinical conclusion evidence')).toHaveLength(0);
    expect(await recomputedState()).toBe('uncovered');
    expect((await gapTicket()).status).toBe('open');

    const [document] = await rawQuery<{ document_id: string }>(
      `select document_id from pilot.shadow_library_documents
       where organization_id = $1 and document_name = $2`,
      [ORG_ID, 'SHADOW Canonical Authority Model'],
    );
    const indexing = await routes.patchReview(jsonRequest('/api/pilot/shadow/evidence/review', 'PATCH', {
      entityType: 'document',
      entityId: document.document_id,
      action: 'complete_indexing',
    }));
    expect(indexing.status).toBe(200);
    const approval = await routes.patchReview(jsonRequest('/api/pilot/shadow/evidence/review', 'PATCH', {
      entityType: 'document',
      entityId: document.document_id,
      action: 'review',
      approvalState: 'approved',
    }));
    expect(approval.status).toBe(200);

    expect((await search('clinical conclusion evidence')).length).toBeGreaterThan(0);
    expect(await recomputedState()).toBe('covered');

    // R2 (Jason 2026-09-29): the check closes the gap ticket it opened, through
    // the same route a curator calls.
    const closed = await gapTicket();
    expect(closed.status).toBe('resolved');
    expect(closed.metadata).toEqual(expect.objectContaining({
      resolution: 'capability_covered',
      resolved_by_account_id: ACCOUNT_ID,
      resolved_by_role: 'organization_admin',
    }));
  });

  // R1 (Jason 2026-09-29): what search serves from the shared platform shelf
  // is coverage too. Written by hand because this suite does not go through
  // the routes; in the app the platform owner writes __platform__ by naming
  // shelf='platform' (libraryShelf.ts), and the importer writes it too.
  test('a gym rule answered only by the platform shelf reads covered, and search serves the same evidence', async () => {
    const PLATFORM = '__platform__';
    await rawQuery(
      `insert into pilot.shadow_library_sources
         (source_id, organization_id, title, source_type, authority_tier, status,
          approval_state, verification_state,
          approved_by_account_id, approved_at, verified_by_account_id, verified_at, rights_status)
       values ('src-platform-nutrition', $1, 'Platform nutrition review', 'peer_reviewed', 1, 'active',
          'approved', 'verified', $2, now(), $2, now(), 'open_licence')`,
      [PLATFORM, ACCOUNT_ID],
    );
    await rawQuery(
      `insert into pilot.shadow_library_documents
         (document_id, source_id, organization_id, document_name, ingest_state, index_completed_at,
          approval_state, verification_state,
          approved_by_account_id, approved_at, verified_by_account_id, verified_at)
       values ('doc-platform-nutrition', 'src-platform-nutrition', $1, 'Platform nutrition review', 'indexed', now(),
          'approved', 'verified', $2, now(), $2, now())`,
      [PLATFORM, ACCOUNT_ID],
    );
    await rawQuery(
      `insert into pilot.shadow_library_chunks
         (chunk_id, document_id, source_id, organization_id, ordinal, text_content)
       values ('chunk-platform-nutrition', 'doc-platform-nutrition', 'src-platform-nutrition', $1, 0,
          'Protein distribution across the day supports recovery between sessions.')`,
      [PLATFORM],
    );

    const served = await search('protein distribution recovery');
    expect(served.map((row) => row.source_id)).toContain('src-platform-nutrition');

    // 'shadow.doctrine.nutrition' (peer_reviewed, tier 1) graded uncovered in
    // the first coverage test; the gym's own shelf still has nothing for it.
    const recompute = await routes.postCoverage(
      jsonRequest('/api/pilot/shadow/library/capability-coverage', 'POST', { action: 'recompute' }),
    );
    const payload = await recompute.json();
    const rule = payload.items.find(
      (item: { capability_key: string }) => item.capability_key === 'shadow.doctrine.nutrition',
    );
    expect(rule.matched_sources).toBe(1);
    expect(rule.coverage_state).toBe('covered');
  });

  // Search serves a source through a chunk that CITES it, inside a document
  // some other source owns -- the shape of the whole research corpus, where
  // every document belongs to one programme source. Search and coverage are
  // checked against the same row here, so they cannot agree by accident.
  test('a platform source cited inside another source\'s document is served by search and counted by coverage', async () => {
    const PLATFORM = '__platform__';
    await rawQuery(
      `insert into pilot.shadow_library_sources
         (source_id, organization_id, title, source_type, authority_tier, status,
          approval_state, verification_state,
          approved_by_account_id, approved_at, verified_by_account_id, verified_at, rights_status)
       values ('src-platform-cited', $1, 'Platform hydration trial', 'peer_reviewed', 1, 'active',
          'approved', 'verified', $2, now(), $2, now(), 'open_licence')`,
      [PLATFORM, ACCOUNT_ID],
    );
    // In 'doc-platform-nutrition', which 'src-platform-nutrition' owns.
    await rawQuery(
      `insert into pilot.shadow_library_chunks
         (chunk_id, document_id, source_id, organization_id, ordinal, text_content)
       values ('chunk-platform-cited', 'doc-platform-nutrition', 'src-platform-cited', $1, 1,
          'Electrolyte intake alongside fluids restored plasma volume faster after training.')`,
      [PLATFORM],
    );

    const served = await search('electrolyte plasma volume');
    expect(served.map((row) => row.source_id)).toContain('src-platform-cited');

    const recompute = await routes.postCoverage(
      jsonRequest('/api/pilot/shadow/library/capability-coverage', 'POST', { action: 'recompute' }),
    );
    const payload = await recompute.json();
    const rule = payload.items.find(
      (item: { capability_key: string }) => item.capability_key === 'shadow.doctrine.nutrition',
    );
    // The owner from the case above, plus the source its document now cites.
    expect(rule.matched_sources).toBe(2);
  });

  test('re-upserting the same capability_key updates rather than duplicating', async () => {
    await routes.postCoverage(jsonRequest('/api/pilot/shadow/library/capability-coverage', 'POST', {
      capability_key: 'shadow.doctrine.authority-boundary',
      required_source_types: ['internal_policy'],
      minimum_authority_tier: 2,
      minimum_source_count: 3,
    }));

    const rows = await rawQuery<{ minimum_source_count: number }>(
      `select minimum_source_count from pilot.shadow_library_capability_map
       where organization_id = $1 and capability_key = $2`,
      [ORG_ID, 'shadow.doctrine.authority-boundary'],
    );

    // The seed script re-runs on every deploy; a duplicating upsert would grow
    // the rule table without bound.
    expect(rows).toHaveLength(1);
    expect(rows[0].minimum_source_count).toBe(3);
  });
});

describe('organization scoping (real database)', () => {
  test('a source registered in another organization is invisible and unusable', async () => {
    mockRequirePrincipal.mockResolvedValue({
      ...principal(),
      accountId: OTHER_ACCOUNT_ID,
      organizationId: OTHER_ORG_ID,
    });
    const otherSource = await routes.postSource(jsonRequest('/api/pilot/shadow/library/sources', 'POST', {
      title: 'Other org doctrine',
      source_type: 'internal_policy',
      authority_tier: 1,
    }));
    const otherSourceId = (await otherSource.json()).source.source_id;

    mockRequirePrincipal.mockResolvedValue(principal());

    const listed = await routes.getSources(
      new NextRequest('http://localhost/api/pilot/shadow/library/sources?limit=200', { method: 'GET' }),
    );
    const items = (await listed.json()).items as { source_id: string }[];
    expect(items.some((item) => item.source_id === otherSourceId)).toBe(false);

    // And it cannot be adopted by naming its id from this organization.
    const adopt = await routes.postDocument(jsonRequest('/api/pilot/shadow/library/documents', 'POST', {
      source_id: otherSourceId,
      document_name: 'Adopted document',
    }));
    expect(adopt.status).toBe(404);
  });
});

// RINT-01, the second door. scripts/pilot-approve-library-baseline.mjs indexes
// and approves every pending document in an organization with its own SQL, and
// its workflow accepts a gym. It must refuse exactly what the server gate
// refuses. This runs the REAL script as a child process against this suite's
// database -- not a copy of its queries -- in an organization of its own, so
// its "everything pending" sweep cannot touch the rows the suites above made.
describe('the bulk approval script leaves an incomplete manual-text excerpt alone (real script, real database)', () => {
  const BULK_ORG_ID = 'org-library-bulk';
  const OWNER_ID = 'acct-platform-owner';
  const SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/pilot-approve-library-baseline.mjs');
  const ids: Record<string, string> = {};

  function runScript(apply: boolean): Promise<{ stdout: string; stderr: string; code: number }> {
    return new Promise((resolve) => {
      execFile(process.execPath, [SCRIPT_PATH], {
        env: {
          ...process.env,
          AZURE_POSTGRES_CONNECTION_STRING: connectionStringFor(TEST_DB_NAME),
          PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
          PPBF_EXPECTED_POSTGRES_DATABASE: TEST_DB_NAME,
          PPBF_LIBRARY_APPROVAL_ORG: BULK_ORG_ID,
          PPBF_LIBRARY_APPROVAL_APPLY: apply ? 'true' : 'false',
          // Pinned, so a value left in the shell cannot change what this run does.
          PPBF_LIBRARY_APPROVAL_ACCOUNT: OWNER_ID,
          PPBF_LIBRARY_APPROVAL_MAX: '1500',
          PPBF_LIBRARY_APPROVAL_SAMPLE: '25',
        },
      }, (error, stdout, stderr) => {
        const exit = error ? (error as { code?: unknown }).code : 0;
        resolve({ stdout, stderr, code: typeof exit === 'number' ? exit : 1 });
      });
    });
  }

  async function make(key: string, metadata: Record<string, unknown>, parts: Array<[number, string]>) {
    const created = await routes.postDocument(jsonRequest('/api/pilot/shadow/library/documents', 'POST', {
      source_id: ids.source,
      document_name: key,
      metadata,
    }));
    expect(created.status).toBe(201);
    ids[key] = (await created.json()).document.document_id;
    for (const [ordinal, text] of parts) {
      const written = await routes.postChunk(jsonRequest('/api/pilot/shadow/library/chunks', 'POST', {
        document_id: ids[key], ordinal, text_content: text,
      }));
      expect(written.status).toBe(201);
    }
  }

  async function states() {
    const rows = await rawQuery<{ document_name: string; ingest_state: string; approval_state: string }>(
      `select document_name, ingest_state, approval_state
         from pilot.shadow_library_documents where organization_id = $1`,
      [BULK_ORG_ID],
    );
    return Object.fromEntries(rows.map((row) => [row.document_name, `${row.ingest_state}/${row.approval_state}`]));
  }

  beforeAll(async () => {
    await rawQuery(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [BULK_ORG_ID],
    );
    await rawQuery(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, is_platform_owner)
       values ($1, 'platform_owner', $2, 'microsoft', true)`,
      [OWNER_ID, BULK_ORG_ID],
    );
  });

  beforeEach(() => {
    mockRequirePrincipal.mockResolvedValue({ ...principal(), organizationId: BULK_ORG_ID });
  });

  test("the bulk approval script carries the server's predicate, character for character", async () => {
    const { MANUAL_TEXT_INTAKE_COMPLETE_SQL } = await import('./shadowLibrary');
    const script = (await fs.readFile(SCRIPT_PATH, 'utf8')).replace(/\r\n/g, '\n');
    const begin = '// MANUAL_TEXT_INTAKE_COMPLETE_SQL:BEGIN\nconst MANUAL_TEXT_INTAKE_COMPLETE_SQL = `';
    const end = '`;\n// MANUAL_TEXT_INTAKE_COMPLETE_SQL:END';
    const from = script.indexOf(begin);
    const to = script.indexOf(end);
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    expect(script.slice(from + begin.length, to)).toBe(MANUAL_TEXT_INTAKE_COMPLETE_SQL);
    // And the copy is what the three statements use: the count, the indexing
    // update and the approval update.
    expect(script.split('${MANUAL_TEXT_INTAKE_COMPLETE_SQL}')).toHaveLength(4);
  });

  test('setup: one source and six pending documents in a gym of their own', async () => {
    const source = await routes.postSource(jsonRequest('/api/pilot/shadow/library/sources', 'POST', {
      title: 'Bulk Sweep Monograph', source_type: 'peer_reviewed', rights_status: 'open_licence', authority_tier: 2, status: 'active',
    }));
    expect(source.status).toBe(201);
    ids.source = (await source.json()).source.source_id;

    await make('complete', { intake_method: 'manual_text', chunk_count: 2 }, [[0, 'Okapi complete one.'], [1, 'Okapi complete two.']]);
    await make('partial', { intake_method: 'manual_text', chunk_count: 3 }, [[0, 'Okapi partial one.'], [1, 'Okapi partial two.']]);
    await make('undeclared', { intake_method: 'manual_text' }, [[0, 'Okapi undeclared one.']]);
    await make('empty', { intake_method: 'manual_text', chunk_count: 2 }, []);
    await make('seeded', { canonical: true }, [[0, 'Okapi seeded one.']]);
    // A pending document already marked indexed while incomplete. No screen can
    // produce this now; a direct write could, and approval must still skip it.
    await make('stale-indexed', { intake_method: 'manual_text', chunk_count: 4 }, [[0, 'Okapi stale one.']]);
    await rawQuery(
      `update pilot.shadow_library_documents set ingest_state = 'indexed', index_completed_at = now() where document_id = $1`,
      [ids['stale-indexed']],
    );
  });

  test('the dry run plans only the complete and the non-manual document, and counts the rest', async () => {
    const run = await runScript(false);
    expect(run.code).toBe(0);
    expect(run.stdout).toMatch(/"documents_pending": 6/);
    expect(run.stdout).toMatch(/"documents_without_content": 1/);
    expect(run.stdout).toMatch(/"documents_incomplete_manual_text": 3/);
    expect(run.stdout).toMatch(/"would_index": 2/);
    // A dry run writes nothing.
    expect((await states()).complete).toBe('chunking/pending_review');
  });

  test('the apply approves those two and leaves every incomplete excerpt pending and unserved', async () => {
    const run = await runScript(true);
    expect(run.stderr).toBe('');
    expect(run.code).toBe(0);
    expect(run.stdout).toMatch(/"event":"library.approval.completed"/);
    expect(run.stdout).toMatch(/"documents_approved":2/);
    expect(run.stdout).toMatch(/"documents_incomplete_manual_text":3/);

    expect(await states()).toEqual({
      complete: 'indexed/approved',
      seeded: 'indexed/approved',
      partial: 'chunking/pending_review',
      undeclared: 'chunking/pending_review',
      empty: 'pending/pending_review',
      'stale-indexed': 'indexed/pending_review',
    });

    const served = await routes.searchShadowLibrary({
      organizationId: BULK_ORG_ID,
      actorAccountId: ACCOUNT_ID,
      actorRole: 'organization_admin',
      athleteId: null,
      scope: 'scoped',
      queryText: 'okapi',
      limit: 20,
    });
    expect(served.map((result) => result.text_content).sort()).toEqual([
      'Okapi complete one.',
      'Okapi complete two.',
      'Okapi seeded one.',
    ]);
  });
});

// JASON'S RULING 2026-10-03 ("display confidence level and submit research
// request to fill gap"). Library chat used to answer a nonsense question with
// an unrelated passage: substring matching, a tier bonus that ranked chunks
// with no real match, and no minimum relevance. Real SQL, real review gate.
describe('Library relevance: whole words, a relevance bar, confidence and research (real database)', () => {
  let claim: typeof import('./shadowLibrary').createShadowLibraryClaim;

  async function approvedChunk(text: string, title: string): Promise<void> {
    const source = await routes.postSource(jsonRequest('/api/pilot/shadow/library/sources', 'POST', {
      title, source_type: 'peer_reviewed', rights_status: 'open_licence', authority_tier: 1, status: 'active',
    }));
    expect(source.status).toBe(201);
    const sourceId = (await source.json()).source.source_id as string;
    expect((await routes.patchReview(jsonRequest('/api/pilot/shadow/evidence/review', 'PATCH', {
      entityType: 'source', entityId: sourceId, action: 'review', approvalState: 'approved',
    }))).status).toBe(200);
    const document = await routes.postDocument(jsonRequest('/api/pilot/shadow/library/documents', 'POST', {
      source_id: sourceId, document_name: title,
    }));
    const documentId = (await document.json()).document.document_id as string;
    expect((await routes.postChunk(jsonRequest('/api/pilot/shadow/library/chunks', 'POST', {
      document_id: documentId, ordinal: 0, text_content: text,
    }))).status).toBe(201);
    for (const body of [{ action: 'complete_indexing' }, { action: 'review', approvalState: 'approved' }]) {
      expect((await routes.patchReview(jsonRequest('/api/pilot/shadow/evidence/review', 'PATCH', {
        entityType: 'document', entityId: documentId, ...body,
      }))).status).toBe(200);
    }
  }

  function ask(question: string) {
    return claim({
      organizationId: ORG_ID,
      actorAccountId: ACCOUNT_ID,
      actorRole: 'organization_admin',
      athleteId: null,
      scope: 'scoped',
      question,
    });
  }

  test('setup: two approved passages, one on footwork and one that only contains the letters "art" inside "party"', async () => {
    claim = (await import('./shadowLibrary')).createShadowLibraryClaim;
    await approvedChunk('Quokkaboxing footwork builds pivot balance before the jab lands.', 'Quokka Footwork Guide');
    await approvedChunk('The party started late and everyone stayed for dessert.', 'Party Notes');
  });

  test('a real question finds its passage with a higher confidence level', async () => {
    const result = await ask('Why does quokkaboxing footwork build pivot balance?');
    expect(result.evidence.map((e) => e.source_title)).toEqual(['Quokka Footwork Guide']);
    expect(result.evidenceCount).toBe(1);
    expect(result.confidenceLevel).toBe('medium'); // all words matched, but one source caps at medium
  });

  test('a word that is only a SUBSTRING of another word no longer matches', async () => {
    const hits = await search('art');
    expect(hits).toEqual([]);
  });

  test('a nonsense question is unsupported and opens a research requirement', async () => {
    const result = await ask('purple elephants negotiate zxqvlorp tariffs');
    expect(result.status).toBe('unsupported');
    expect(result.confidenceLevel).toBe('none');
    expect(result.evidence).toEqual([]);
    expect(result.researchRequirementId).not.toBeNull();
  });

  test('a question that shares only one word of four shows the closest passage as LOW confidence and files research', async () => {
    const result = await ask('quokkaboxing uppercut hook elephants');
    expect(result.status).toBe('weak');
    expect(result.confidenceLevel).toBe('low');
    expect(result.evidence.map((e) => e.source_title)).toEqual(['Quokka Footwork Guide']);
    expect(result.evidenceCount).toBe(0);
    expect(result.researchRequirementId).not.toBeNull();
  });

  // Audit CL-C15: the duplicate is found by key in SQL, and the row key no
  // longer carries Date.now(), so two questions in one millisecond stay two.
  test('the same unanswered question reuses its open requirement; a different one in the same millisecond opens its own', async () => {
    const first = await ask('zorblat sparring tariffs remain unknown');
    const again = await ask('zorblat sparring tariffs remain unknown');
    expect(again.researchRequirementId).toBe(first.researchRequirementId);

    const now = jest.spyOn(Date, 'now').mockReturnValue(1_760_000_000_000);
    try {
      const a = await ask('glimmerfox footwork tariffs remain unknown');
      const b = await ask('quillbeast footwork tariffs remain unknown');
      expect(a.researchRequirementId).not.toBeNull();
      expect(b.researchRequirementId).not.toBeNull();
      expect(b.researchRequirementId).not.toBe(a.researchRequirementId);
    } finally {
      now.mockRestore();
    }
  });
});
