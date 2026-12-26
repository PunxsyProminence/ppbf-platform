import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * `validate` -- the one required check -- passes only when every part of ci.yml
 * that this diff needs passed (lane L38).
 *
 * WHY THIS EXISTS. ci.yml runs its gates as parallel jobs and `validate` only
 * judges them, through scripts/ci-validate-gate.mjs. A gate that passed a part
 * which never ran would make "validate is green" mean nothing, and GitHub will
 * not catch it: a skipped job reports as passing. So the table below is the
 * gate's contract, run through the real command line exactly as ci.yml runs
 * it, and the last block checks that ci.yml is wired to it.
 */

const repositoryRoot = path.resolve(__dirname, '../../../../..');
const gate = path.join(repositoryRoot, 'scripts/ci-validate-gate.mjs');
const workflowPath = path.join(repositoryRoot, '.github/workflows/ci.yml');

type Result = 'success' | 'failure' | 'cancelled' | 'skipped';

const E2E_FLAGS = [
  'board_e2e',
  'homepage_e2e',
  'coach_e2e',
  'athlete_e2e',
  'guardian_e2e',
  'activation_e2e',
  'admin_narrow_e2e',
];

/**
 * classify's outputs, as GitHub passes them: strings. The runner leaves an
 * EMPTY job output out of `needs` altogether, so an unset `carried` is absent,
 * not '' -- and `superseded_by` is the sentinel 'none', never empty.
 */
function flags(set: Record<string, boolean> = {}): Record<string, string> {
  const out: Record<string, string> = {
    docs_only: 'false',
    migrations: 'false',
    unknown_code: 'false',
    superseded_by: 'none',
  };
  for (const name of E2E_FLAGS) out[name] = 'false';
  for (const [name, value] of Object.entries(set)) out[name] = String(value);
  return out;
}

function needs(
  outputs: Record<string, string>,
  results: Partial<Record<'classify' | 'static' | 'unit' | 'pg' | 'e2e', Result>>,
): Record<string, unknown> {
  const all = { classify: 'success', static: 'success', unit: 'success', pg: 'success', e2e: 'success', ...results };
  return Object.fromEntries(
    Object.entries(all).map(([name, result]) => [
      name,
      { result, outputs: name === 'classify' ? outputs : {} },
    ]),
  );
}

/** Run the gate the way ci.yml does; return its exit status and output. */
function runGate(input: unknown): { status: number; output: string } {
  try {
    const output = execFileSync(process.execPath, [gate], {
      encoding: 'utf8',
      env: { ...process.env, NEEDS: typeof input === 'string' ? input : JSON.stringify(input), GITHUB_STEP_SUMMARY: '' },
    });
    return { status: 0, output };
  } catch (error) {
    const failed = error as { status: number; stdout: string };
    return { status: failed.status, output: failed.stdout };
  }
}

describe('the validate gate passes exactly the runs where everything needed passed', () => {
  it.each([
    ['a code PR that needs every part', flags({ migrations: true, coach_e2e: true }), {}],
    ['a code PR with no migration surface', flags({ coach_e2e: true }), { pg: 'skipped' as Result }],
    ['a code PR with no browser surface', flags({ migrations: true }), { e2e: 'skipped' as Result }],
    ['a code PR that needs neither', flags(), { pg: 'skipped' as Result, e2e: 'skipped' as Result }],
    [
      'a documentation-only change',
      flags({ docs_only: true }),
      { static: 'skipped' as Result, unit: 'skipped' as Result, pg: 'skipped' as Result, e2e: 'skipped' as Result },
    ],
  ])('green: %s', (_label, outputs, results) => {
    const { status, output } = runGate(needs(outputs, results));

    expect(output).not.toContain('FAIL');
    expect(output.trim().split('\n').pop()).toBe('validate: GREEN');
    expect(status).toBe(0);
  });

  it.each([
    ['a part failed', flags({ migrations: true }), { pg: 'failure' as Result, e2e: 'skipped' as Result }, 'pg: result failure'],
    ['a part was cancelled (a timeout, a superseded run)', flags(), { unit: 'cancelled' as Result, pg: 'skipped' as Result, e2e: 'skipped' as Result }, 'unit: result cancelled'],
    ['pg skipped although migrations is true', flags({ migrations: true }), { pg: 'skipped' as Result, e2e: 'skipped' as Result }, 'pg: result skipped, expected success'],
    ['e2e skipped although a journey flag is true', flags({ athlete_e2e: true }), { pg: 'skipped' as Result, e2e: 'skipped' as Result }, 'e2e: result skipped, expected success'],
    ['static skipped on a code change', flags(), { static: 'skipped' as Result, pg: 'skipped' as Result, e2e: 'skipped' as Result }, 'static: result skipped, expected success'],
    ['a part ran on a docs-only change', flags({ docs_only: true }), { unit: 'skipped' as Result, pg: 'skipped' as Result, e2e: 'skipped' as Result }, 'static: result success, expected skipped'],
    ['classify failed', flags(), { classify: 'failure' as Result, static: 'skipped' as Result, unit: 'skipped' as Result, pg: 'skipped' as Result, e2e: 'skipped' as Result }, 'classify: result failure'],
    ['classify was cancelled', flags(), { classify: 'cancelled' as Result }, 'classify: result cancelled'],
  ])('red: %s', (_label, outputs, results, reason) => {
    const { status, output } = runGate(needs(outputs, results));

    expect(output).toContain(`FAIL ${reason}`);
    expect(output.trim().split('\n').pop()).toBe('validate: RED');
    expect(status).toBe(1);
  });

  it('red when a flag is missing or not exactly true/false', () => {
    const missing = flags();
    delete missing.migrations;
    expect(runGate(needs(missing, { pg: 'skipped', e2e: 'skipped' })).output).toContain('FAIL classify: output migrations missing');

    // An empty output is what a step that never wrote its flags leaves behind.
    expect(runGate(needs(flags({ docs_only: '' as unknown as boolean }), {})).status).toBe(1);
    expect(runGate(needs({ docs_only: 'false', migrations: 'false' }, {})).output).toContain('no *_e2e outputs');
  });

  it('red on a needs entry it does not know, and on a part missing from needs', () => {
    const extra = { ...needs(flags(), { pg: 'skipped', e2e: 'skipped' }), lint2: { result: 'success', outputs: {} } };
    expect(runGate(extra).output).toContain('FAIL lint2: a needs entry the gate does not know');

    const short = needs(flags(), { pg: 'skipped', e2e: 'skipped' });
    delete short.unit;
    expect(runGate(short).output).toContain('FAIL unit: missing from validate\'s needs');
  });

  it('red when NEEDS is absent or not JSON', () => {
    expect(runGate('').status).toBe(1);
    expect(runGate('{not json').status).toBe(1);
  });

  it('counts any *_e2e flag, so a journey added to the classifier is covered', () => {
    const outputs = { ...flags(), future_e2e: 'true' };
    const { output } = runGate(needs(outputs, { pg: 'skipped', e2e: 'skipped' }));

    expect(output).toContain('FAIL e2e: result skipped, expected success');
  });
});

/** ci.yml's jobs: name, header (everything before `steps:`), and body. */
function workflowJobs(): Map<string, { header: string; body: string }> {
  const workflow = fs.readFileSync(workflowPath, 'utf8');
  const parts = workflow.slice(workflow.indexOf('\njobs:\n') + '\njobs:\n'.length).split(/^ {2}([a-z][\w-]*):\n/m);
  const jobs = new Map<string, { header: string; body: string }>();
  for (let i = 1; i < parts.length; i += 2) {
    const body = parts[i + 1];
    jobs.set(parts[i], { header: body.slice(0, body.indexOf('\n    steps:\n')), body });
  }
  return jobs;
}

describe('ci.yml is wired to the gate', () => {
  const jobs = workflowJobs();

  it('keeps one job named validate that needs every other job and always runs', () => {
    const validate = jobs.get('validate');
    expect(validate).toBeDefined();
    const needed = /(?:^|\n) {4}needs: \[([^\]]*)\]\n/.exec(validate!.header);
    expect(needed).not.toBeNull();
    const others = [...jobs.keys()].filter((name) => name !== 'validate');

    // A job left out of needs is a part the gate never sees.
    expect(needed![1].split(',').map((name) => name.trim()).sort()).toEqual([...others].sort());
    expect(validate!.header).toMatch(/\n {4}if: always\(\)\n/);
    expect(validate!.body).toContain('NEEDS: ${{ toJSON(needs) }}');
    // The exit status survives the pipe, and a run with no verdict line is red.
    expect(validate!.body).toContain('set -euo pipefail');
    expect(validate!.body).toMatch(/\n {10}node scripts\/ci-validate-gate\.mjs \| tee "\$RUNNER_TEMP\/validate-gate\.txt"\n/);
    expect(validate!.body).toMatch(/\n {10}grep -qx 'validate: GREEN' "\$RUNNER_TEMP\/validate-gate\.txt"\n/);
  });

  it('leaves no other workflow a job that could answer to `validate`', () => {
    // Branch protection matches the required check by name. Since the split,
    // ci.yml's `validate` appears only once every part has finished, so a
    // green job of the same name elsewhere -- research-bridge-ci.yml's was one,
    // done in ~40 s on any package.json PR -- could satisfy it first. Not only
    // pull-request workflows: a dispatch run on a PR's branch posts its checks
    // on that PR's head too (seed-reference-data.yml's was one, F-130).
    const dir = path.dirname(workflowPath);
    const clashes = fs
      .readdirSync(dir)
      .filter((file) => /\.ya?ml$/.test(file) && file !== 'ci.yml')
      .filter((file) => {
        const text = fs.readFileSync(path.join(dir, file), 'utf8');
        // A key or a job name, quoted or not, with or without a comment after it.
        return /^ {2}['"]?validate['"]?:\s*(?:#.*)?$/im.test(text)
          || /^ {4}name:\s*['"]?validate['"]?\s*(?:#.*)?$/im.test(text);
      });

    expect(clashes).toEqual([]);
  });

  it('gives every E2E step the flag of the suite it runs', () => {
    // The e2e job starts on any journey flag; inside it each suite must still
    // wait for its own, or one journey's diff runs (or skips) another's suite.
    const steps = jobs.get('e2e')!.body.split(/\n {6}- name: /).slice(1);
    const suites = steps
      .map((step) => ({ step, script: /run: npm --workspace web run test:e2e:([a-z-]+)\s*\n/.exec(step) }))
      .filter((entry) => entry.script);
    expect(suites.length).toBe(E2E_FLAGS.length);

    for (const { step, script } of suites) {
      const flag = `${script![1].replace(/-/g, '_')}_e2e`;
      expect(E2E_FLAGS).toContain(flag);
      expect(step).toMatch(new RegExp(`\\n {8}if: needs\\.classify\\.outputs\\.${flag} == 'true'\\n`));
    }
  });

  it('gives every other job but classify a rule in the gate', () => {
    const script = `import { PARTS } from ${JSON.stringify(pathToFileURL(gate).href)};
      process.stdout.write(JSON.stringify(Object.keys(PARTS)));`;
    const parts: string[] = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));
    const others = [...jobs.keys()].filter((name) => name !== 'validate' && name !== 'classify');

    expect([...parts].sort()).toEqual([...others].sort());
  });

  it('exposes every flag the classifier prints as a classify job output', () => {
    // The classifier's own output lines, from its command line on a real path.
    const list = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ppbf-gate-')), 'files.txt');
    fs.writeFileSync(list, 'README.md\n');
    const printed = execFileSync(process.execPath, [path.join(repositoryRoot, 'scripts/ci-classify-paths.mjs'), list], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '' },
    })
      .trim()
      .split('\n')
      .map((line) => line.split('=')[0]);
    fs.rmSync(path.dirname(list), { recursive: true, force: true });

    const header = jobs.get('classify')!.header;
    for (const flag of printed) {
      expect(header).toContain(`      ${flag}: \${{ steps.changes.outputs.${flag} }}\n`);
    }
    // And the e2e job starts for every journey flag among them.
    const e2eIf = /\n {4}if: (.*)\n/.exec(jobs.get('e2e')!.header)![1];
    for (const flag of printed.filter((name) => name.endsWith('_e2e'))) {
      expect(e2eIf).toContain(`needs.classify.outputs.${flag} == 'true'`);
    }
  });
});

/*
 * A REPLACED MAIN COMMIT IS NEVER VALIDATED (lane CIQUEUE-1). When main's head
 * has moved past a commit by the time its run starts, the heavy jobs skip and
 * the gate must be red, and say so in words a reader cannot take for a real
 * failure or for a pass.
 */
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

type Job = { name: string; status: string; conclusion: string | null };
const job = (name: string, status: string, conclusion: string | null = null): Job => ({ name, status, conclusion });
const ok = (name: string) => job(name, 'completed', 'success');
const skipped = (name: string) => job(name, 'completed', 'skipped');
/**
 * A main run's jobs in its latest attempt, as the jobs API lists them. A job
 * whose needs have not finished is not listed yet (OBSERVED on run
 * 51649658815, 2026-12-24: static and every pg shard done, unit in progress,
 * no validate entry). Only `green` tested its range and passed.
 */
const RUN = {
  classifying: [job('classify', 'in_progress')],
  queued: [ok('classify'), job('static', 'queued'), job('unit', 'queued')],
  running: [ok('classify'), ok('static'), job('unit', 'in_progress'), ok('pg (1)')],
  validating: [ok('classify'), ok('static'), ok('unit'), ok('pg (1)'), job('validate', 'in_progress')],
  failed: [ok('classify'), ok('static'), ok('unit'), job('pg (3)', 'completed', 'failure'), job('validate', 'completed', 'failure')],
  cancelled: [ok('classify'), ok('static'), job('unit', 'completed', 'cancelled'), job('validate', 'completed', 'failure')],
  cancelledInValidate: [ok('classify'), ok('static'), ok('unit'), job('validate', 'completed', 'cancelled')],
  superseded: [ok('classify'), skipped('static'), skipped('unit'), skipped('pg'), job('validate', 'completed', 'failure')],
  docsOnly: [ok('classify'), skipped('static'), skipped('unit'), skipped('pg'), ok('validate')],
  green: [ok('classify'), ok('static'), ok('unit'), ok('pg (1)'), ok('validate')],
} satisfies Record<string, Job[]>;

describe('the gate on a main commit already replaced', () => {
  const allSkipped = { static: 'skipped', unit: 'skipped', pg: 'skipped', e2e: 'skipped' } as const;

  it('is red, whatever the parts did, and starts its line with NOT VALIDATED: superseded', () => {
    for (const results of [allSkipped, {}, { pg: 'skipped' as Result, e2e: 'skipped' as Result }]) {
      for (const outputs of [flags({ superseded_by: SHA_A as unknown as boolean }), flags({ docs_only: true, superseded_by: SHA_A as unknown as boolean })]) {
        const { status, output } = runGate(needs(outputs, results));
        const lines = output.trim().split('\n');
        expect(lines[0]).toBe(`NOT VALIDATED: superseded; main head ${SHA_A} carries the test for this commit`);
        expect(lines.pop()).toBe('validate: RED');
        expect(output).not.toContain('validate: GREEN');
        expect(status).toBe(1);
      }
    }
  });

  it('is red when superseded_by is missing or not a full sha', () => {
    const missing = flags();
    delete missing.superseded_by;
    const gone = runGate(needs(missing, { pg: 'skipped', e2e: 'skipped' }));
    expect(gone.output).toContain('FAIL classify: output superseded_by missing');
    expect(gone.status).toBe(1);

    for (const bad of ['', 'abc123', 'true', `${SHA_A} `, SHA_A.toUpperCase()]) {
      const result = runGate(needs(flags({ superseded_by: bad as unknown as boolean }), { pg: 'skipped', e2e: 'skipped' }));
      expect(result.output).toContain('FAIL classify: output superseded_by=');
      expect(result.status).toBe(1);
    }
  });

  it("judges superseded_by 'none' exactly as before, and names the carried commits", () => {
    // Exactly what a pull request's needs look like on GitHub: superseded_by
    // is the sentinel, and carried (empty) has been dropped by the runner.
    const pr = flags();
    expect('carried' in pr).toBe(false);
    const plain = runGate(needs(pr, { pg: 'skipped', e2e: 'skipped' }));
    expect(plain.status).toBe(0);
    expect(plain.output).not.toContain('CARRIED');
    expect(plain.output.trim().split('\n').pop()).toBe('validate: GREEN');

    const carried = runGate(needs(flags({ carried: `${SHA_A} ${SHA_B}` as unknown as boolean }), { pg: 'skipped', e2e: 'skipped' }));
    expect(carried.output).toContain(`CARRIED (not tested on their own): ${SHA_A} ${SHA_B}`);
    expect(carried.output.trim().split('\n').pop()).toBe('validate: GREEN');

    // ...and a red newest run still points back to them.
    const red = runGate(needs(flags({ carried: SHA_A as unknown as boolean }), { unit: 'failure', pg: 'skipped', e2e: 'skipped' }));
    expect(red.output).toContain(`CARRIED (not tested on their own): ${SHA_A}`);
    expect(red.status).toBe(1);

    const junk = runGate(needs(flags({ carried: 'not-a-sha' as unknown as boolean }), { pg: 'skipped', e2e: 'skipped' }));
    expect(junk.output).toContain('FAIL classify: output carried=');
    expect(junk.status).toBe(1);
  });
});

/*
 * The supersede mode, run as ci.yml runs it (`node scripts/ci-validate-gate.mjs
 * supersede`) against real git: a bare "origin" and a clone taken earlier, the
 * way a queued run's checkout lags main. The GitHub API is a loopback stub.
 */
describe('supersede: the decision at the start of a main run', () => {
  let tmp: string;
  let origin: string;
  let writer: string;
  let commits: string[];
  let server: http.Server;
  let apiUrl: string;
  /** head_sha -> the push runs the stub reports; run id -> its jobs. */
  let runsBySha: Record<string, unknown[]>;
  let jobsByRun: Record<string, unknown[]>;
  let apiFails: boolean;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commitIn = (cwd: string, name: string) => {
    fs.writeFileSync(path.join(cwd, `${name}.txt`), `${name}\n`);
    git(cwd, 'add', '-A');
    git(cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', name);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  const clone = (name: string) => {
    const dir = path.join(tmp, name);
    execFileSync('git', ['clone', '-q', origin, dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    return dir;
  };
  /** A run for this commit, with its latest attempt's jobs; `run` overrides the run's own fields. */
  const pushRun = (sha: string, id: number, jobs: Job[], run: Record<string, string> = {}) => {
    runsBySha[sha] = [...(runsBySha[sha] ?? []), { id, event: 'push', head_branch: 'main', head_sha: sha, ...run }];
    jobsByRun[String(id)] = jobs;
  };

  function runSupersede(cwd: string, sha: string, extraEnv: Record<string, string> = {}): Promise<{ status: number; stdout: string; outputs: Record<string, string>; summary: string }> {
    const outFile = path.join(tmp, `out-${Math.random().toString(36).slice(2)}`);
    const summaryFile = `${outFile}-summary`;
    return new Promise((resolve) => {
      execFile(
        process.execPath,
        [gate, 'supersede'],
        {
          cwd,
          encoding: 'utf8',
          env: { ...process.env, GITHUB_SHA: sha, GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: apiUrl, GITHUB_TOKEN: '', GITHUB_OUTPUT: outFile, GITHUB_STEP_SUMMARY: summaryFile, RUN_ATTEMPT: '1', ...extraEnv },
        },
        (error, stdout) => {
          const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
          const outputs = Object.fromEntries(
            read(outFile).trim().split('\n').filter(Boolean).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
          );
          resolve({ status: error ? (error as { code?: number }).code ?? 1 : 0, stdout, outputs, summary: read(summaryFile) });
        },
      );
    });
  }

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ppbf-supersede-'));
    origin = path.join(tmp, 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { stdio: ['ignore', 'pipe', 'pipe'] });
    writer = clone('writer');
    git(writer, 'checkout', '-q', '-b', 'main');
    commits = [];
    for (const name of ['c0', 'c1', 'c2', 'c3']) commits.push(commitIn(writer, name));
    git(writer, 'push', '-q', 'origin', 'main');

    server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://stub');
      let body: unknown = null;
      const runs = /^\/repos\/o\/r\/actions\/workflows\/ci\.yml\/runs$/.exec(url.pathname);
      const jobs = /^\/repos\/o\/r\/actions\/runs\/(\d+)\/jobs$/.exec(url.pathname);
      if (!apiFails && runs && url.searchParams.get('event') === 'push') {
        body = { workflow_runs: runsBySha[url.searchParams.get('head_sha') ?? ''] ?? [] };
      } else if (!apiFails && jobs) {
        body = { jobs: jobsByRun[jobs[1]] ?? [] };
      }
      response.writeHead(body ? 200 : 500, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body ?? { message: 'stub error' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    runsBySha = {};
    jobsByRun = {};
    apiFails = false;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('replaced: main has moved to a newer commit that contains this one (fetched, not yet local)', async () => {
    const lagging = clone('lagging-replaced'); // checked out at c3
    const newer = commitIn(writer, 'c4');
    git(writer, 'push', '-q', 'origin', 'main');
    try {
      // The head has no ci run of its own (a [skip ci] push): nothing would
      // carry this commit, so it runs everything instead of skipping.
      const orphan = await runSupersede(lagging, commits[3]);
      expect(orphan.outputs.superseded_by).toBe('');
      expect(orphan.outputs.range_base).toBe(commits[0]);
      expect(orphan.stdout).toContain('has no ci run of its own');

      pushRun(newer, 40, RUN.classifying); // the head's own run exists
      const { status, outputs, summary } = await runSupersede(lagging, commits[3]);
      expect(status).toBe(0);
      expect(outputs.superseded_by).toBe(newer);
      expect(outputs.range_base).toBe('');
      expect(summary).toContain('### Superseded check\n\nNOT VALIDATED: superseded: ');
      expect(summary).toContain(newer);

      // A re-run is never marked superseded: it walks and runs in full.
      pushRun(commits[2], 32, RUN.green);
      const rerun = await runSupersede(lagging, commits[3], { RUN_ATTEMPT: '2' });
      expect(rerun.outputs.superseded_by).toBe('');
      expect(rerun.outputs.range_base).toBe(commits[2]);
    } finally {
      git(writer, 'reset', '-q', '--hard', commits[3]);
      git(writer, 'push', '-q', '-f', 'origin', 'main');
    }
  });

  it('newest: diffs from the last commit whose own run finished green, and lists the commits it carries', async () => {
    const checkout = clone('newest');
    pushRun(commits[2], 12, RUN.superseded); // c2 was replaced
    pushRun(commits[1], 11, RUN.running); // c1 is running in full: it may yet be cancelled
    pushRun(commits[0], 10, RUN.green);
    const { status, stdout, outputs, summary } = await runSupersede(checkout, commits[3]);

    expect(status).toBe(0);
    expect(outputs.superseded_by).toBe('');
    expect(outputs.range_base).toBe(commits[0]);
    expect(outputs.carried).toBe(`${commits[2]} ${commits[1]}`);
    expect(stdout).toContain(`diffing from ${commits[0]}, the last commit whose own run finished green`);
    expect(summary).toContain(`- \`${commits[2]}\``);
    expect(summary).toContain(`- \`${commits[1]}\``);
  });

  /*
   * ChatGPT review N2 (Release S3, 2026-12-24): the walk used to stop at an
   * ancestor whose static job was queued, running or passed. When that run was
   * then cancelled or failed in another job, no run tested its diff -- pg was
   * skipped on main for two commits that day until a manual re-run.
   */
  it.each([
    ['still classifying', RUN.classifying],
    ['queued', RUN.queued],
    ['running (static passed, unit still going)', RUN.running],
    ['running its validate', RUN.validating],
    ['failed in pg after static passed', RUN.failed],
    ['cancelled after static passed', RUN.cancelled],
    ['cancelled in validate', RUN.cancelledInValidate],
    ['superseded (heavy jobs skipped)', RUN.superseded],
    ['docs-only (no heavy job ran)', RUN.docsOnly],
    ['validate green but static missing', [ok('classify'), ok('unit'), ok('validate')]],
  ])('walks past an ancestor whose run is %s, so this run carries its diff', async (_label, jobs) => {
    const checkout = clone(`past-${Math.random().toString(36).slice(2)}`);
    pushRun(commits[2], 72, jobs);
    pushRun(commits[1], 71, RUN.green);
    const { outputs } = await runSupersede(checkout, commits[3]);

    expect(outputs.range_base).toBe(commits[1]);
    expect(outputs.carried).toBe(commits[2]);
  });

  it('stops at an ancestor whose run finished green, even one whose run reports cancelled', async () => {
    const checkout = clone('green');
    // Run 51620737932 (2026-12-24): cancelled after every job passed; validate,
    // which runs always(), still went green. Its range was tested.
    pushRun(commits[2], 82, RUN.green, { status: 'completed', conclusion: 'cancelled' });
    pushRun(commits[1], 81, RUN.green);
    const { outputs } = await runSupersede(checkout, commits[3]);

    expect(outputs.range_base).toBe(commits[2]);
    expect(outputs.carried).toBe('');
  });

  it('a superseded commit is carried by the head, and again when the head is cancelled', async () => {
    const lagging = clone('lagging-carried'); // checked out at c3, the replaced commit
    const head = commitIn(writer, 'c4');
    git(writer, 'push', '-q', 'origin', 'main');
    try {
      pushRun(head, 90, RUN.classifying);
      const replaced = await runSupersede(lagging, commits[3]);
      expect(replaced.outputs.superseded_by).toBe(head);

      // The head's own run: c3 replaced, c2 still running (the old rule
      // stopped here), c1 green. It carries c3's diff, and c2's.
      pushRun(commits[3], 93, RUN.superseded);
      pushRun(commits[2], 92, RUN.running);
      pushRun(commits[1], 91, RUN.green);
      const atHead = clone('at-head');
      const headRun = await runSupersede(atHead, head);
      expect(headRun.outputs.superseded_by).toBe('');
      expect(headRun.outputs.range_base).toBe(commits[1]);
      expect(headRun.outputs.carried).toBe(`${commits[3]} ${commits[2]}`);

      // The head's run is then cancelled: the head is red, and whatever runs
      // next -- a re-run of the head, or a newer push -- carries c3 again.
      jobsByRun['90'] = RUN.cancelled;
      const rerun = await runSupersede(atHead, head, { RUN_ATTEMPT: '2' });
      expect(rerun.outputs.range_base).toBe(commits[1]);
      expect(rerun.outputs.carried).toBe(`${commits[3]} ${commits[2]}`);

      const newer = commitIn(writer, 'c5');
      git(writer, 'push', '-q', 'origin', 'main');
      const next = await runSupersede(clone('after-cancel'), newer);
      expect(next.outputs.superseded_by).toBe('');
      expect(next.outputs.range_base).toBe(commits[1]);
      expect(next.outputs.carried).toBe(`${head} ${commits[3]} ${commits[2]}`);
    } finally {
      git(writer, 'reset', '-q', '--hard', commits[3]);
      git(writer, 'push', '-q', '-f', 'origin', 'main');
    }
  });

  it('a pull-request run, a failed or cancelled run, or a run not yet classified does not stop the walk', async () => {
    const checkout = clone('walk');
    pushRun(commits[2], 22, RUN.green, { event: 'pull_request' });
    pushRun(commits[2], 23, RUN.failed); // a red run: carried again
    pushRun(commits[1], 21, RUN.classifying); // no static job yet
    pushRun(commits[0], 20, RUN.cancelled);
    const root = git(checkout, 'rev-list', '--max-parents=0', 'HEAD');
    const { outputs } = await runSupersede(checkout, commits[3]);

    // Nothing ran within reach, so it runs everything from the root.
    expect(outputs.superseded_by).toBe('');
    expect(outputs.range_base).toBe(root);
  });

  it('runs everything when main cannot be read, when the API fails, or when main does not contain this commit', async () => {
    const root = commits[0];

    const unreadable = clone('unreadable');
    git(unreadable, 'remote', 'set-url', 'origin', path.join(tmp, 'no-such-origin.git'));
    const head = await runSupersede(unreadable, commits[3]);
    expect(head.outputs).toEqual({ superseded_by: '', range_base: root, carried: '' });
    expect(head.stdout).toContain("main's head could not be read");

    apiFails = true;
    const failing = await runSupersede(clone('api-fails'), commits[3]);
    expect(failing.outputs).toEqual({ superseded_by: '', range_base: root, carried: '' });
    apiFails = false;

    const side = clone('side');
    git(side, 'checkout', '-q', '-b', 'side', commits[1]);
    const stray = commitIn(side, 'stray');
    const notContained = await runSupersede(side, stray);
    expect(notContained.outputs).toEqual({ superseded_by: '', range_base: root, carried: '' });
    expect(notContained.stdout).toContain('does not contain this commit');
  });

  it('runs everything when no ancestor within the walk limit ran', async () => {
    const script = `import { decideSupersede } from ${JSON.stringify(pathToFileURL(gate).href)};
      const shas = ['1','2','3','4','5'].map((c) => c.repeat(40));
      const git = (args) => {
        if (args[0] === 'ls-remote') return shas[0] + '\\trefs/heads/main\\n';
        if (args[0] === 'rev-list' && args[1] === '--max-parents=0') return shas[4] + '\\n';
        if (args[0] === 'rev-list') return shas.slice(0, Number(args[2].split('=')[1])).join('\\n');
        throw new Error('unexpected ' + args.join(' '));
      };
      const seen = [];
      const api = async (p) => { seen.push(p); return p.includes('/jobs') ? { jobs: [] } : { workflow_runs: [] }; };
      const decision = await decideSupersede({ sha: shas[0], repo: 'o/r', git, api, maxWalk: 2 });
      process.stdout.write(JSON.stringify({ decision, calls: seen.length }));`;
    const { decision, calls } = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }));

    expect(decision.supersededBy).toBe('');
    expect(decision.rangeBase).toBe('5'.repeat(40));
    expect(decision.reason).toContain('no commit within 2');
    expect(calls).toBe(2); // two ancestors asked about, no more
  });
});

describe('ci.yml is wired to the supersede check', () => {
  const workflow = fs.readFileSync(workflowPath, 'utf8');
  const jobs = workflowJobs();

  it('runs the check first in classify, on pushes to main only, and feeds its base to the classify diff', () => {
    const classify = jobs.get('classify')!;
    const steps = classify.body.split(/\n {6}- name: /).slice(1);
    const at = steps.findIndex((step) => step.includes('node scripts/ci-validate-gate.mjs supersede'));
    expect(at).toBe(2); // after checkout and setup-node, before every gate
    expect(steps[at]).toContain("\n        id: supersede\n");
    expect(steps[at]).toContain("\n        if: github.event_name == 'push' && github.ref == 'refs/heads/main'\n");
    expect(classify.body).toContain('BASE_SHA: ${{ steps.supersede.outputs.range_base || github.event.pull_request.base.sha || github.event.before }}');
    expect(classify.header).toContain("      superseded_by: ${{ steps.supersede.outputs.superseded_by || 'none' }}\n");
    expect(steps[at]).toContain('RUN_ATTEMPT: ${{ github.run_attempt }}');
    expect(classify.header).toContain('      carried: ${{ steps.supersede.outputs.carried }}\n');
  });

  it('gives actions: read to classify only, and nothing that can cancel a run', () => {
    expect(jobs.get('classify')!.header).toMatch(/\n {4}permissions:\n {6}contents: read\n {6}actions: read\n/);
    for (const [name, job] of jobs) {
      if (name !== 'classify') expect(job.header).not.toContain('permissions:');
    }
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect(workflow).not.toMatch(/actions: write|\/cancel\b/);
  });

  it('skips each heavy job on a replaced commit, and keeps one run per main commit', () => {
    for (const name of ['static', 'unit', 'pg', 'e2e']) {
      expect(jobs.get(name)!.header).toMatch(/\n {4}if: needs\.classify\.outputs\.superseded_by == 'none' && /);
    }
    expect(jobs.get('validate')!.header).toMatch(/\n {4}if: always\(\)\n/);
    expect(workflow).toContain('  group: ci-${{ github.workflow }}-${{ github.event.pull_request.number || github.sha }}\n');
    expect(workflow).toContain("  cancel-in-progress: ${{ github.event_name == 'pull_request' }}\n");
  });

  it('leaves no other workflow a job named static, the job the walk reads', () => {
    // The walk finds static and validate by the name the jobs API reports,
    // which is the job key while the job sets no `name:` of its own.
    for (const name of ['static', 'validate']) expect(jobs.get(name)!.header).not.toMatch(/\n {4}name:/);
    const dir = path.dirname(workflowPath);
    const clashes = fs
      .readdirSync(dir)
      .filter((file) => /\.ya?ml$/.test(file) && file !== 'ci.yml')
      .filter((file) => /^ {2}['"]?static['"]?:\s*(?:#.*)?$/m.test(fs.readFileSync(path.join(dir, file), 'utf8')));
    expect(clashes).toEqual([]);
  });
});
