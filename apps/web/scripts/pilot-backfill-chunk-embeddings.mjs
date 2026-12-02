// Backfill embeddings for SHADOW Library chunks that predate the embedding
// deployment, whose write-time embedding failed, or whose stored
// embedding_model no longer matches the deployment this script is pointed
// at. That third case matters as much as the other two: the search query in
// shadowLibrary.ts filters candidates to embedding_model = the CURRENT
// deployment, so a chunk left on a retired model is not wrong, it is simply
// invisible to semantic search until this script re-embeds it. Without
// that case a deployment change would silently and permanently shrink the
// semantic corpus rather than degrade it temporarily.
//
// Run it through .github/workflows/backfill-chunk-embeddings.yml, which reads
// every setting from the target Container App, so nothing sits on a laptop.
//
// Operator-run, explicit-target-only: like the fixture provisioner, this
// script refuses to write to a database nobody named -- set
// PPBF_EXPECTED_POSTGRES_HOSTNAME and PPBF_EXPECTED_POSTGRES_DATABASE to the
// exact target (see lib/postgres-write-target.mjs; the local .env.local
// points at PRODUCTION, which is precisely the accident this guard exists
// to stop). Requires the embedding env (AZURE_AI_ENDPOINT, AZURE_AI_KEY,
// AZURE_AI_EMBEDDING_DEPLOYMENT_NAME); exits without writing when unset.
// Optional PPBF_BACKFILL_ORGANIZATION_ID limits it to one organization.
//
// --dry-run (or PPBF_BACKFILL_DRY_RUN=1) prints counts only, from a read-only
// transaction: chunks needing an embedding, NULL vs model drift, in total and
// per organization. Without it, the same counts are printed before and after
// passes of at most BATCH_LIMIT rows, repeated until none remain. Apply stops
// (non-zero unless the first) when a pass finds nothing left; at the first
// embedding or write error; when a chunk this run already embedded is
// selected again (something rewrote it; looping would never end); or after
// MAX_PASSES passes with rows left (re-run to continue).
//
// Idempotent with respect to the CURRENT deployment: a row already embedded
// by the deployment named in AZURE_AI_EMBEDDING_DEPLOYMENT_NAME is never
// re-fetched, so re-running after a partial failure resumes where it stopped.
// Each row is committed individually -- a mid-run crash loses nothing. Chunk
// text goes only to the embedding service and is never printed.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

export const BATCH_LIMIT = 500;
// 20 passes of 500 is 10,000 chunks a run, several times the Library today.
export const MAX_PASSES = 20;
const DRY_RUN_FLAG = '--dry-run';

const SELECT_SQL = `select chunk_id, organization_id, text_content, embedding_model
   from pilot.shadow_library_chunks
  where (embedding is null or embedding_model is distinct from $3::text)
    and ($1::text = '' or organization_id = $1::text)
  order by created_at asc, chunk_id asc
  limit $2`;

const UPDATE_SQL = `update pilot.shadow_library_chunks
    set embedding = $3::jsonb, embedding_model = $4
  where chunk_id = $1 and organization_id = $2`;

// Counts only: never selects text_content.
const COUNT_SQL = `select organization_id,
        count(*)::int as chunks,
        count(*) filter (where embedding is null)::int as null_embedding,
        count(*) filter (where embedding is not null and embedding_model is distinct from $2::text)::int as model_drift
   from pilot.shadow_library_chunks
  where ($1::text = '' or organization_id = $1::text)
  group by organization_id
  order by organization_id`;

export function parseBackfillMode(argv = [], env = {}) {
  for (const arg of argv) {
    // A mistyped flag must not fall through to the writing default.
    if (arg !== DRY_RUN_FLAG) throw new Error(`UNKNOWN_ARGUMENT: ${arg} (the only argument is ${DRY_RUN_FLAG})`);
  }
  const raw = String(env.PPBF_BACKFILL_DRY_RUN ?? '').trim().toLowerCase();
  if (!['', '0', 'false', '1', 'true'].includes(raw)) {
    throw new Error('INVALID_PPBF_BACKFILL_DRY_RUN: set 1 for a dry run, or 0 or nothing to apply');
  }
  return { dryRun: argv.includes(DRY_RUN_FLAG) || raw === '1' || raw === 'true' };
}

export function readBackfillConfig(env = process.env) {
  const connectionString = env.AZURE_POSTGRES_CONNECTION_STRING || '';
  const endpoint = (env.AZURE_AI_ENDPOINT || '').trim().replace(/\/+$/, '');
  const apiKey = (env.AZURE_AI_KEY || '').trim();
  const deployment = (env.AZURE_AI_EMBEDDING_DEPLOYMENT_NAME || '').trim();
  const apiVersion = (env.AZURE_AI_EMBEDDING_API_VERSION || env.AZURE_AI_API_VERSION || '2024-10-21').trim();
  const organizationFilter = (env.PPBF_BACKFILL_ORGANIZATION_ID || '').trim();

  if (!connectionString) throw new Error('Missing AZURE_POSTGRES_CONNECTION_STRING');
  if (!endpoint || !apiKey) throw new Error('Missing AZURE_AI_ENDPOINT / AZURE_AI_KEY');
  if (!deployment) throw new Error('Missing AZURE_AI_EMBEDDING_DEPLOYMENT_NAME -- create the embedding deployment first; nothing to backfill without it.');

  assertDeclaredWriteTargetFromEnv(connectionString, env);
  return { connectionString, endpoint, apiKey, deployment, apiVersion, organizationFilter };
}

export function createEmbedder({ endpoint, apiKey, deployment, apiVersion }, fetchImpl = globalThis.fetch) {
  const url = `${endpoint}/openai/deployments/${encodeURIComponent(deployment)}/embeddings?api-version=${encodeURIComponent(apiVersion)}`;
  return async function embed(text) {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
      body: JSON.stringify({ input: [text.slice(0, 8_000)] }),
      // A hung request would otherwise hold the run until the job times out.
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(`Embedding request failed (${response.status})`);
    }
    const payload = await response.json();
    const embedding = payload?.data?.[0]?.embedding;
    if (!Array.isArray(embedding) || embedding.length === 0 || !embedding.every((v) => Number.isFinite(v))) {
      throw new Error('Embedding response malformed');
    }
    return embedding;
  };
}

export async function countChunks(client, { deployment, organizationFilter }) {
  const { rows } = await client.query(COUNT_SQL, [organizationFilter, deployment]);
  const organizations = rows.map((row) => ({
    organization_id: row.organization_id,
    chunks: Number(row.chunks),
    null_embedding: Number(row.null_embedding),
    model_drift: Number(row.model_drift),
  }));
  const sum = (key) => organizations.reduce((total, org) => total + org[key], 0);
  return { chunks: sum('chunks'), null_embedding: sum('null_embedding'), model_drift: sum('model_drift'), organizations };
}

export function formatCounts(label, counts) {
  const line = (c) => `${c.null_embedding + c.model_drift} of ${c.chunks} chunk(s) need an embedding (null embedding ${c.null_embedding}, model drift ${c.model_drift})`;
  return [
    `${label}: ${line(counts)}`,
    ...counts.organizations.map((org) => `${label}: organization ${org.organization_id}: ${line(org)}`),
  ];
}

export async function backfillEmbeddings(client, {
  deployment, organizationFilter, embed, batchLimit = BATCH_LIMIT, maxPasses = MAX_PASSES, log = console.log, logError = console.error,
}) {
  const attempted = new Set();
  let embedded = 0;
  for (let pass = 1; ; pass += 1) {
    const { rows } = await client.query(SELECT_SQL, [organizationFilter, batchLimit, deployment]);
    if (rows.length === 0) return { status: 'complete', embedded, passes: pass - 1 };
    if (pass > maxPasses) {
      logError(`Stopped after ${maxPasses} pass(es) of up to ${batchLimit}; chunks remain. Re-run to continue.`);
      return { status: 'pass_limit', embedded, passes: maxPasses };
    }
    const repeated = rows.find((row) => attempted.has(row.chunk_id));
    if (repeated) {
      logError(`Chunk ${repeated.chunk_id} was embedded earlier in this run and needs an embedding again; something rewrote it. Stopping.`);
      return { status: 'stalled', embedded, passes: pass };
    }
    const drift = rows.filter((row) => row.embedding_model && row.embedding_model !== deployment).length;
    log(`Pass ${pass}: ${rows.length} chunk(s) to embed, ${drift} of them from another embedding_model.`);
    for (const row of rows) {
      attempted.add(row.chunk_id);
      try {
        const embedding = await embed(row.text_content);
        const result = await client.query(UPDATE_SQL, [row.chunk_id, row.organization_id, JSON.stringify(embedding), deployment]);
        if (result.rowCount !== 1) throw new Error(`update matched ${result.rowCount} row(s)`);
        embedded += 1;
      } catch (error) {
        logError(`Chunk ${row.chunk_id}: ${error instanceof Error ? error.message : String(error)}`);
        logError(`Stopped at the first failure; the ${embedded} chunk(s) embedded before it stay written. Re-run to resume.`);
        return { status: 'failed', embedded, passes: pass };
      }
    }
  }
}

/** Returns the exit code. */
export async function run({
  argv = process.argv.slice(2),
  env = process.env,
  createClient = (connectionString) => new Client({ connectionString }),
  fetchImpl = globalThis.fetch,
  batchLimit = BATCH_LIMIT,
  maxPasses = MAX_PASSES,
  log = console.log,
  logError = console.error,
} = {}) {
  let mode;
  let config;
  try {
    mode = parseBackfillMode(argv, env);
    config = readBackfillConfig(env);
  } catch (error) {
    logError(error instanceof Error ? error.message : String(error));
    return 1;
  }

  const client = createClient(config.connectionString);
  await client.connect();
  try {
    const current = await client.query('select current_database() as db');
    log(`${mode.dryRun ? 'Dry run, writes nothing' : 'Backfilling chunk embeddings'}: database "${current.rows[0].db}", deployment "${config.deployment}", organizations: ${config.organizationFilter || 'all'}.`);

    if (mode.dryRun) {
      await client.query('begin read only');
      try {
        formatCounts('needing', await countChunks(client, config)).forEach((line) => log(line));
      } finally {
        await client.query('rollback');
      }
      return 0;
    }

    formatCounts('before', await countChunks(client, config)).forEach((line) => log(line));
    const embed = createEmbedder(config, fetchImpl);
    const result = await backfillEmbeddings(client, { ...config, embed, batchLimit, maxPasses, log, logError });
    formatCounts('after', await countChunks(client, config)).forEach((line) => log(line));
    log(`Embedded ${result.embedded} chunk(s) in ${result.passes} pass(es); result ${result.status}.`);
    return result.status === 'complete' ? 0 : 1;
  } finally {
    await client.end();
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    // Real paths on both sides, so a linked folder cannot make the script
    // skip itself and exit 0 (scripts/db-reachability-probe.mjs).
    return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    process.exitCode = await run();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
