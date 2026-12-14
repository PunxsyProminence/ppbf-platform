// Guards on the chunk embedding backfill (pilot-backfill-chunk-embeddings.mjs)
// and its workflow (.github/workflows/backfill-chunk-embeddings.yml).
//
// HOW IT RUNS. The module is loaded in a real node subprocess, the way the
// workflow runs it, with a stub pg client that answers by statement shape and
// a stub fetch in place of the embedding service. Nothing here opens a
// database connection or calls Azure. What it proves: the dry run writes
// nothing and prints counts only; apply repeats passes until nothing remains,
// writes each row on its own, and stops at the first error, at a chunk it
// already embedded, or at the pass limit; chunk text never reaches the output.
//
// WHAT IT CANNOT DO. The SQL is not run against a real schema here (the
// selection and update statements are the ones the script has always run;
// the count statement is new), and the workflow's Azure reads are exercised
// against a stub `az`, not Azure. Only a staging dry-run dispatch proves those.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

jest.setTimeout(120_000);

const SCRIPT_PATH = path.resolve(__dirname, 'pilot-backfill-chunk-embeddings.mjs');
const MODULE_URL = pathToFileURL(SCRIPT_PATH).href;
const WORKFLOW_PATH = path.resolve(__dirname, '../../../.github/workflows/backfill-chunk-embeddings.yml');
const PACKAGE_JSON_PATH = path.resolve(__dirname, '../package.json');
const DEPLOYMENT = 'text-embedding-3-small';

const BASE_ENV: Record<string, string> = {
  AZURE_POSTGRES_CONNECTION_STRING: 'postgres://user:conn-secret-pw@db.example.test:5432/ppbf_test',
  PPBF_EXPECTED_POSTGRES_HOSTNAME: 'db.example.test',
  PPBF_EXPECTED_POSTGRES_DATABASE: 'ppbf_test',
  AZURE_AI_ENDPOINT: 'https://shadow-ai.cognitiveservices.azure.com/',
  AZURE_AI_KEY: 'ai-key-secret',
  AZURE_AI_EMBEDDING_DEPLOYMENT_NAME: DEPLOYMENT,
};

type Row = {
  chunk_id: string;
  organization_id: string;
  text_content: string;
  embedding: number[] | null;
  embedding_model: string | null;
  created_at: number;
};

type Spec = {
  argv?: string[];
  env?: Record<string, string>;
  rows: Row[];
  batchLimit?: number;
  maxPasses?: number;
  failOn?: string; // chunk id whose embedding request answers 500
  malformedOn?: string; // chunk id whose embedding response has no vector
  lostUpdateOn?: string; // chunk id whose update matches no row
  nonStickyOn?: string; // chunk id whose update reports a row but changes nothing
};

type Outcome = {
  code: number;
  logs: string[];
  errors: string[];
  calls: string[];
  fetches: Array<{ url: string; apiKey: string; chunk: string }>;
  rows: Row[];
  ended: boolean;
};

// Runs in the subprocess. The stub reads the statement's shape, not its exact
// text, so the assertions below are about behaviour rather than formatting.
const DRIVER = `
let specText = '';
for await (const part of process.stdin) specText += part;
const spec = JSON.parse(specText);
const m = await import(process.env.BACKFILL_MODULE);
const rows = spec.rows.map((r) => ({ ...r }));
const calls = [];
const fetches = [];
let ended = false;
const needs = (r, dep) => r.embedding === null || r.embedding_model !== dep;
const client = {
  async connect() {},
  async end() { ended = true; },
  async query(text, values = []) {
    const t = text.replace(/\\s+/g, ' ').trim();
    calls.push(t.split(' ').slice(0, 3).join(' '));
    if (/^select current_database\\(\\)/.test(t)) return { rows: [{ db: 'ppbf_test' }] };
    if (/^(begin read only|rollback)$/.test(t)) return { rows: [] };
    if (/count\\(\\*\\)/.test(t)) {
      const [org, dep] = values;
      const byOrg = new Map();
      for (const r of rows.filter((r) => org === '' || r.organization_id === org)) {
        const c = byOrg.get(r.organization_id) ?? { organization_id: r.organization_id, chunks: 0, null_embedding: 0, model_drift: 0 };
        c.chunks += 1;
        if (r.embedding === null) c.null_embedding += 1;
        else if (r.embedding_model !== dep) c.model_drift += 1;
        byOrg.set(r.organization_id, c);
      }
      return { rows: [...byOrg.values()].sort((a, b) => a.organization_id.localeCompare(b.organization_id)) };
    }
    if (/^select chunk_id/.test(t)) {
      const [org, limit, dep] = values;
      const found = rows
        .filter((r) => needs(r, dep) && (org === '' || r.organization_id === org))
        .sort((a, b) => a.created_at - b.created_at || a.chunk_id.localeCompare(b.chunk_id))
        .slice(0, limit)
        .map(({ chunk_id, organization_id, text_content, embedding_model }) => ({ chunk_id, organization_id, text_content, embedding_model }));
      return { rows: found };
    }
    if (/^update pilot\\.shadow_library_chunks/.test(t)) {
      const [id, org, embedding, dep] = values;
      if (id === spec.lostUpdateOn) return { rowCount: 0, rows: [] };
      const row = rows.find((r) => r.chunk_id === id && r.organization_id === org);
      if (!row) return { rowCount: 0, rows: [] };
      if (id !== spec.nonStickyOn) {
        row.embedding = JSON.parse(embedding);
        row.embedding_model = dep;
      }
      return { rowCount: 1, rows: [] };
    }
    throw new Error('unexpected statement: ' + t.slice(0, 40));
  },
};
const fetchImpl = async (url, init) => {
  const text = JSON.parse(init.body).input[0];
  const row = rows.find((r) => r.text_content === text);
  const chunk = row ? row.chunk_id : '?';
  fetches.push({ url, apiKey: init.headers['api-key'], chunk });
  if (chunk === spec.failOn) return { ok: false, status: 500, json: async () => ({}) };
  if (chunk === spec.malformedOn) return { ok: true, status: 200, json: async () => ({ data: [{}] }) };
  return { ok: true, status: 200, json: async () => ({ data: [{ embedding: [0.25, 0.5, 0.75] }] }) };
};
const logs = [];
const errors = [];
const code = await m.run({
  argv: spec.argv ?? [],
  env: spec.env,
  createClient: () => client,
  fetchImpl,
  ...(spec.batchLimit ? { batchLimit: spec.batchLimit } : {}),
  ...(spec.maxPasses ? { maxPasses: spec.maxPasses } : {}),
  log: (line) => logs.push(line),
  logError: (line) => errors.push(line),
});
process.stdout.write(JSON.stringify({ code, logs, errors, calls, fetches, rows, ended }));
`;

function drive(spec: Spec): Outcome {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', DRIVER], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      SYSTEMROOT: process.env.SYSTEMROOT ?? '',
      BACKFILL_MODULE: MODULE_URL,
    } as unknown as NodeJS.ProcessEnv,
    // On stdin, not in the environment: a 1,200-row spec is over Linux's
    // per-variable limit (E2BIG on CI).
    input: JSON.stringify({ ...spec, env: { ...BASE_ENV, ...(spec.env ?? {}) } }),
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out) as Outcome;
}

function chunk(id: string, organization: string, state: 'null' | 'drift' | 'current', createdAt: number): Row {
  return {
    chunk_id: id,
    organization_id: organization,
    text_content: `PASSAGE-TEXT-${id}`,
    embedding: state === 'null' ? null : [1, 2, 3],
    embedding_model: state === 'null' ? null : state === 'drift' ? 'retired-embedding-model' : DEPLOYMENT,
    created_at: createdAt,
  };
}

function many(count: number, organization: string, state: 'null' | 'drift' | 'current', from = 0): Row[] {
  return Array.from({ length: count }, (_, i) => chunk(`chk_${organization}_${String(from + i).padStart(5, '0')}`, organization, state, from + i));
}

const printed = (o: Outcome) => [...o.logs, ...o.errors].join('\n');
const updates = (o: Outcome) => o.calls.filter((c) => c.startsWith('update')).length;
const remaining = (o: Outcome) => o.rows.filter((r) => r.embedding === null || r.embedding_model !== DEPLOYMENT);

describe('the mode', () => {
  const evaluate = (expression: string) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
    const m = await import(${JSON.stringify(MODULE_URL)});
    try { process.stdout.write(JSON.stringify({ value: ${expression} })); }
    catch (error) { process.stdout.write(JSON.stringify({ error: error.message })); }
  `], { encoding: 'utf8' }));

  test('apply unless --dry-run or PPBF_BACKFILL_DRY_RUN says otherwise', () => {
    expect(evaluate('m.parseBackfillMode([], {})')).toEqual({ value: { dryRun: false } });
    expect(evaluate('m.parseBackfillMode([], { PPBF_BACKFILL_DRY_RUN: "0" })')).toEqual({ value: { dryRun: false } });
    expect(evaluate('m.parseBackfillMode(["--dry-run"], {})')).toEqual({ value: { dryRun: true } });
    expect(evaluate('m.parseBackfillMode([], { PPBF_BACKFILL_DRY_RUN: "1" })')).toEqual({ value: { dryRun: true } });
    expect(evaluate('m.parseBackfillMode([], { PPBF_BACKFILL_DRY_RUN: " TRUE " })')).toEqual({ value: { dryRun: true } });
  });

  test('a mistyped flag or value refuses instead of falling through to apply', () => {
    expect(evaluate('m.parseBackfillMode(["--dryrun"], {})').error).toMatch(/^UNKNOWN_ARGUMENT: --dryrun/);
    expect(evaluate('m.parseBackfillMode(["--dry-run", "--apply"], {})').error).toMatch(/^UNKNOWN_ARGUMENT: --apply/);
    expect(evaluate('m.parseBackfillMode([], { PPBF_BACKFILL_DRY_RUN: "yes" })').error).toMatch(/^INVALID_PPBF_BACKFILL_DRY_RUN/);
  });

  test('the loop bounds are the ones the runbooks state', () => {
    expect(evaluate('[m.BATCH_LIMIT, m.MAX_PASSES]')).toEqual({ value: [500, 20] });
  });
});

describe('dry run', () => {
  const rows = [...many(3, '__platform__', 'null'), ...many(2, '__platform__', 'drift', 10), ...many(4, 'gym_a', 'current', 20), ...many(1, 'gym_a', 'null', 30)];

  test('prints counts, null vs drift and per organization, from a read-only transaction, and writes nothing', () => {
    const o = drive({ argv: ['--dry-run'], rows });
    expect(o.code).toBe(0);
    expect(o.logs).toEqual([
      `Dry run, writes nothing: database "ppbf_test", deployment "${DEPLOYMENT}", organizations: all.`,
      'needing: 6 of 10 chunk(s) need an embedding (null embedding 4, model drift 2)',
      'needing: organization __platform__: 5 of 5 chunk(s) need an embedding (null embedding 3, model drift 2)',
      'needing: organization gym_a: 1 of 5 chunk(s) need an embedding (null embedding 1, model drift 0)',
    ]);
    expect(o.calls).toEqual(['select current_database() as', 'begin read only', 'select organization_id, count(*)::int', 'rollback']);
    expect(o.fetches).toEqual([]);
    expect(o.rows).toEqual(rows);
    expect(o.ended).toBe(true);
  });

  test('PPBF_BACKFILL_DRY_RUN=1 is the same dry run, and an organization filter narrows it', () => {
    const o = drive({ env: { PPBF_BACKFILL_DRY_RUN: '1', PPBF_BACKFILL_ORGANIZATION_ID: ' gym_a ' }, rows });
    expect(o.code).toBe(0);
    expect(o.logs.slice(1)).toEqual([
      'needing: 1 of 5 chunk(s) need an embedding (null embedding 1, model drift 0)',
      'needing: organization gym_a: 1 of 5 chunk(s) need an embedding (null embedding 1, model drift 0)',
    ]);
    expect(updates(o)).toBe(0);
    expect(o.fetches).toEqual([]);
  });
});

describe('apply', () => {
  test('repeats passes of 500 until nothing remains, one write per chunk, counts before and after', () => {
    const rows = [...many(1100, '__platform__', 'null'), ...many(103, 'gym_a', 'drift', 2000), ...many(5, 'gym_a', 'current', 3000)];
    const o = drive({ rows });
    expect(o.code).toBe(0);
    expect(remaining(o)).toEqual([]);
    expect(o.fetches).toHaveLength(1203);
    expect(updates(o)).toBe(1203);
    // Three passes of up to 500 and one that finds nothing.
    expect(o.calls.filter((c) => c.startsWith('select chunk_id'))).toHaveLength(4);
    expect(o.logs).toContain('before: 1203 of 1208 chunk(s) need an embedding (null embedding 1100, model drift 103)');
    expect(o.logs).toContain('after: 0 of 1208 chunk(s) need an embedding (null embedding 0, model drift 0)');
    expect(o.logs).toContain('Pass 3: 203 chunk(s) to embed, 103 of them from another embedding_model.');
    expect(o.logs[o.logs.length - 1]).toBe('Embedded 1203 chunk(s) in 3 pass(es); result complete.');
    // The current chunks were never sent.
    expect(o.fetches.some((f) => f.chunk.startsWith('chk_gym_a_030'))).toBe(false);
    expect(o.fetches[0].url).toBe(`https://shadow-ai.cognitiveservices.azure.com/openai/deployments/${DEPLOYMENT}/embeddings?api-version=2024-10-21`);
    expect(o.fetches[0].apiKey).toBe('ai-key-secret');
    expect(printed(o)).not.toMatch(/PASSAGE-TEXT|ai-key-secret|conn-secret-pw/);
    expect(o.ended).toBe(true);
  });

  test('an organization filter embeds only that organization', () => {
    const rows = [...many(3, '__platform__', 'null'), ...many(2, 'gym_a', 'null', 10)];
    const o = drive({ env: { PPBF_BACKFILL_ORGANIZATION_ID: 'gym_a' }, rows });
    expect(o.code).toBe(0);
    expect(remaining(o).map((r) => r.organization_id)).toEqual(['__platform__', '__platform__', '__platform__']);
    expect(o.fetches.map((f) => f.chunk)).toEqual(['chk_gym_a_00010', 'chk_gym_a_00011']);
  });

  test('nothing to do is a clean exit with no embedding call', () => {
    const o = drive({ rows: many(3, '__platform__', 'current') });
    expect(o.code).toBe(0);
    expect(o.fetches).toEqual([]);
    expect(o.logs[o.logs.length - 1]).toBe('Embedded 0 chunk(s) in 0 pass(es); result complete.');
  });

  test('stops at the first embedding error; the chunks before it stay written', () => {
    const rows = many(6, '__platform__', 'null');
    const o = drive({ rows, failOn: rows[2].chunk_id });
    expect(o.code).toBe(1);
    expect(o.fetches.map((f) => f.chunk)).toEqual(rows.slice(0, 3).map((r) => r.chunk_id));
    expect(updates(o)).toBe(2);
    expect(remaining(o)).toHaveLength(4);
    expect(o.errors).toEqual([
      `Chunk ${rows[2].chunk_id}: Embedding request failed (500)`,
      'Stopped at the first failure; the 2 chunk(s) embedded before it stay written. Re-run to resume.',
    ]);
    expect(o.logs).toContain('after: 4 of 6 chunk(s) need an embedding (null embedding 4, model drift 0)');
    expect(printed(o)).not.toMatch(/PASSAGE-TEXT/);
  });

  test('a malformed response, or an update that matches no row, is an error too', () => {
    const rows = many(3, '__platform__', 'null');
    const malformed = drive({ rows, malformedOn: rows[0].chunk_id });
    expect(malformed.code).toBe(1);
    expect(malformed.errors[0]).toBe(`Chunk ${rows[0].chunk_id}: Embedding response malformed`);
    expect(updates(malformed)).toBe(0);

    const lost = drive({ rows, lostUpdateOn: rows[1].chunk_id });
    expect(lost.code).toBe(1);
    expect(lost.errors[0]).toBe(`Chunk ${rows[1].chunk_id}: update matched 0 row(s)`);
    expect(lost.fetches).toHaveLength(2);
  });

  test('a chunk that needs embedding again after this run embedded it stops the run rather than looping', () => {
    const rows = many(3, '__platform__', 'null');
    const o = drive({ rows, nonStickyOn: rows[1].chunk_id });
    expect(o.code).toBe(1);
    expect(o.fetches).toHaveLength(3);
    expect(o.errors).toEqual([`Chunk ${rows[1].chunk_id} was embedded earlier in this run and needs an embedding again; something rewrote it. Stopping.`]);
    expect(o.logs[o.logs.length - 1]).toBe('Embedded 3 chunk(s) in 2 pass(es); result stalled.');
  });

  test('stops at the pass limit with rows left, and exits 0 when the last pass finished the job', () => {
    const left = drive({ rows: many(5, '__platform__', 'null'), batchLimit: 2, maxPasses: 2 });
    expect(left.code).toBe(1);
    expect(left.fetches).toHaveLength(4);
    expect(remaining(left)).toHaveLength(1);
    expect(left.errors).toEqual(['Stopped after 2 pass(es) of up to 2; chunks remain. Re-run to continue.']);

    const exact = drive({ rows: many(4, '__platform__', 'null'), batchLimit: 2, maxPasses: 2 });
    expect(exact.code).toBe(0);
    expect(remaining(exact)).toEqual([]);
  });
});

describe('refusals before any connection (the command line, as the workflow runs it)', () => {
  function cli(env: Record<string, string>, args: string[] = []) {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
      encoding: 'utf8',
      // Only what node needs, plus the case's own variables, so nothing from
      // this shell can satisfy a guard.
      env: { PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '', ...env } as unknown as NodeJS.ProcessEnv,
      timeout: 60_000,
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr.trim() };
  }
  const without = (...keys: string[]) => Object.fromEntries(Object.entries(BASE_ENV).filter(([k]) => !keys.includes(k)));

  test.each([
    ['no connection string', without('AZURE_POSTGRES_CONNECTION_STRING'), 'Missing AZURE_POSTGRES_CONNECTION_STRING'],
    ['no AI endpoint', without('AZURE_AI_ENDPOINT'), 'Missing AZURE_AI_ENDPOINT / AZURE_AI_KEY'],
    ['no AI key', without('AZURE_AI_KEY'), 'Missing AZURE_AI_ENDPOINT / AZURE_AI_KEY'],
    ['no embedding deployment', without('AZURE_AI_EMBEDDING_DEPLOYMENT_NAME'), 'Missing AZURE_AI_EMBEDDING_DEPLOYMENT_NAME -- create the embedding deployment first; nothing to backfill without it.'],
    ['no declared target', without('PPBF_EXPECTED_POSTGRES_HOSTNAME'), 'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME'],
    ['a declared target that differs', { ...BASE_ENV, PPBF_EXPECTED_POSTGRES_DATABASE: 'ppbf_other' }, 'POSTGRES_TARGET_MISMATCH'],
  ])('%s', (_label, env, message) => {
    for (const args of [[], ['--dry-run']]) {
      const result = cli(env, args);
      expect(result.status).toBe(1);
      expect(result.stderr).toBe(message);
      expect(result.stdout).toBe('');
    }
  });

  test('a mistyped flag', () => {
    const result = cli(BASE_ENV, ['--dryrun']);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe('UNKNOWN_ARGUMENT: --dryrun (the only argument is --dry-run)');
  });

  test('a connection failure exits 1 without printing the connection string', () => {
    const result = cli({
      ...BASE_ENV,
      AZURE_POSTGRES_CONNECTION_STRING: 'postgres://user:conn-secret-pw@127.0.0.1:1/ppbf_test',
      PPBF_EXPECTED_POSTGRES_HOSTNAME: '127.0.0.1',
    }, ['--dry-run']);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/ECONNREFUSED/);
    expect(`${result.stdout}${result.stderr}`).not.toMatch(/conn-secret-pw/);
  });
});

describe('backfill-chunk-embeddings.yml', () => {
  const text = fs.readFileSync(WORKFLOW_PATH, 'utf8').replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  const code = lines.filter((l) => !l.trim().startsWith('#'));
  const step = (name: string): string[] => {
    const at = lines.indexOf(`      - name: ${name}`);
    expect(at).toBeGreaterThan(-1);
    const end = lines.findIndex((l, i) => i > at && (/^ {6}- name: /.test(l) || /^ {6}# /.test(l)));
    return lines.slice(at, end === -1 ? undefined : end);
  };

  test('runs on dispatch only, one run per target, in the target environment (production waits for its approval)', () => {
    const on = lines.slice(lines.indexOf('on:') + 1).filter((l) => /^ {2}\S/.test(l));
    expect(on[0]).toBe('  workflow_dispatch:');
    expect(code.filter((l) => /^ {2}(schedule|push|pull_request|workflow_call|workflow_run):/.test(l))).toEqual([]);
    expect(code).toContain('  group: backfill-chunk-embeddings-${{ inputs.target }}');
    expect(code).toContain('  cancel-in-progress: false');
    expect(code).toContain('    environment: ${{ inputs.target }}');
    expect(text).toMatch(/ {6}mode:\n(?: {8}.*\n)*? {8}default: dry-run\n/);
  });

  test('free text reaches the shell only through the environment', () => {
    for (const line of code.filter((l) => /\$\{\{ inputs\.(organization_id|confirm_target) \}\}/.test(l))) {
      expect(line).toMatch(/^ +[A-Z_]+: \$\{\{ inputs\.\w+ \}\}$/);
    }
  });

  test('the dry run passes --dry-run on its own line; the apply step does not', () => {
    const dry = step('Count Chunks Needing An Embedding (Dry Run, Writes Nothing)').join('\n');
    expect(dry).toContain("if: inputs.mode == 'dry-run'");
    expect(dry).toContain('run: npm run pilot:backfill-chunk-embeddings -- --dry-run 2>&1 | tee -a /tmp/tool-output.txt');
    expect(dry).toContain('shell: bash');
    const apply = step('Embed Chunks Until None Remain').join('\n');
    expect(apply).toContain("if: inputs.mode == 'apply'");
    expect(apply).toContain('run: npm run pilot:backfill-chunk-embeddings 2>&1 | tee -a /tmp/tool-output.txt');
    expect(apply).toContain('shell: bash');
    const scripts = (JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8')) as { scripts: Record<string, string> }).scripts;
    expect(scripts['pilot:backfill-chunk-embeddings']).toBe('node scripts/pilot-backfill-chunk-embeddings.mjs');
  });

  // The step's own shell, run against a stub `az`: what reaches $GITHUB_ENV,
  // what is masked first, and what refuses.
  describe('Resolve Embedding Settings From The Target App', () => {
    const body = step('Resolve Embedding Settings From The Target App');
    const runAt = body.indexOf('        run: |');
    const script = body.slice(runAt + 1).map((l) => l.replace(/^ {10}/, '')).join('\n');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppbf-backfill-wf-'));
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
    const posix = (p: string) => p.replace(/\\/g, '/');
    fs.writeFileSync(path.join(dir, 'step.sh'), script);
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin', 'az'), [
      '#!/bin/bash',
      'case "$*" in',
      '  "containerapp show "*) printf "%s\\n" "$FAKE_ENTRIES" ;;',
      '  "containerapp secret show "*)',
      '    case "$*" in',
      '      *"--secret-name azure-ai-key "*) echo "ai-key-secret" ;;',
      '      *"--secret-name azure-ai-endpoint "*) echo "$FAKE_SECRET_ENDPOINT" ;;',
      '      *) exit 3 ;;',
      '    esac ;;',
      '  *) exit 2 ;;',
      'esac',
      '',
    ].join('\n'), { mode: 0o755 });

    function runStep(entries: unknown, secretEndpoint = 'https://shadow-ai.cognitiveservices.azure.com/') {
      const githubEnv = path.join(dir, `env-${Math.random().toString(36).slice(2)}`);
      fs.writeFileSync(githubEnv, '');
      // PATH in the platform's own form: Git Bash on Windows converts it at start-up.
      const result = spawnSync('bash', [posix(path.join(dir, 'step.sh'))], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
          CONTAINER_APP_NAME: 'app-ppbf-staging',
          RESOURCE_GROUP: 'rg-test',
          GITHUB_ENV: githubEnv,
          FAKE_ENTRIES: typeof entries === 'string' ? entries : JSON.stringify(entries),
          FAKE_SECRET_ENDPOINT: secretEndpoint,
        },
      });
      return { status: result.status, out: result.stdout, env: fs.readFileSync(githubEnv, 'utf8') };
    }
    const KEY = { name: 'AZURE_AI_KEY', secretRef: 'azure-ai-key' };
    const DEPLOY = { name: 'AZURE_AI_EMBEDDING_DEPLOYMENT_NAME', value: DEPLOYMENT };
    const WRITTEN = [
      'AZURE_AI_ENDPOINT=https://shadow-ai.cognitiveservices.azure.com/',
      'AZURE_AI_KEY=ai-key-secret',
      `AZURE_AI_EMBEDDING_DEPLOYMENT_NAME=${DEPLOYMENT}`,
      '',
    ].join('\n');

    test('production shape: endpoint and key from secrets, both masked before they are written', () => {
      const r = runStep([{ name: 'AZURE_AI_ENDPOINT', secretRef: 'azure-ai-endpoint' }, KEY, DEPLOY]);
      expect(r.status).toBe(0);
      expect(r.env).toBe(WRITTEN);
      expect(r.out.split('\n').filter((l) => l.startsWith('::add-mask::'))).toEqual([
        '::add-mask::https://shadow-ai.cognitiveservices.azure.com/',
        '::add-mask::ai-key-secret',
      ]);
      // Nothing but mask commands carries a value.
      expect(r.out.split('\n').filter((l) => !l.startsWith('::add-mask::')).join('\n')).not.toMatch(/ai-key-secret|cognitiveservices/);
    });

    test('staging shape: plain endpoint; the key is still masked', () => {
      const r = runStep([{ name: 'AZURE_AI_ENDPOINT', value: 'https://shadow-ai.cognitiveservices.azure.com/' }, KEY, DEPLOY]);
      expect(r.status).toBe(0);
      expect(r.env).toBe(WRITTEN);
      expect(r.out.split('\n').filter((l) => l.startsWith('::add-mask::'))).toEqual(['::add-mask::ai-key-secret']);
    });

    test('refuses an unset setting, an endpoint other than the approved one, and an unreadable answer', () => {
      const missing = runStep([{ name: 'AZURE_AI_ENDPOINT', value: 'https://shadow-ai.cognitiveservices.azure.com/' }, KEY]);
      expect(missing.status).toBe(1);
      expect(missing.out).toContain('::error::app-ppbf-staging sets no AZURE_AI_EMBEDDING_DEPLOYMENT_NAME');

      const elsewhere = runStep([{ name: 'AZURE_AI_ENDPOINT', secretRef: 'azure-ai-endpoint' }, KEY, DEPLOY], 'https://other.example.test/');
      expect(elsewhere.status).toBe(1);
      expect(elsewhere.out).toContain("::error::app-ppbf-staging's AZURE_AI_ENDPOINT is not the approved SHADOW endpoint.");
      expect(elsewhere.env).toBe('');

      const garbled = runStep('not json');
      expect(garbled.status).not.toBe(0);
      expect(garbled.env).toBe('');
    });
  });
});
