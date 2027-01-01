/**
 * dbJobRunnerRouting.test.ts -- lane RUNNER-1, PR b (plan: docs/current/RUNNER1_PLAN_B.md).
 *
 * Every job on infra/gh-runner/allowed-jobs.txt reaches a database. The runner
 * guard admits each of them on the Azure runner, so each should take its
 * runner from a launch job in its own file, as session-token-cleanup.yml (the
 * pilot) and cleanup-audit-test-records.yml do: GitHub's `ubuntu-latest`
 * unless PPBF_AZURE_DB_RUNNER is 'true' and the run is from main. HELD lists
 * the allowed jobs that still run on `ubuntu-latest`, each with its reason.
 * Each later PR of the lane empties a row.
 *
 * Every launch job in the repository, from any lane, is held to one shape:
 * - last in its file, on `ubuntu-latest`, 12 minutes;
 * - no environment, so it adds no approval;
 * - only the three Azure login secrets;
 * - the `"ubuntu-latest"` fallback, and fail-closed;
 * - a route step that, run under bash here, chooses Azure only for 'true' (any
 *   case) on refs/heads/main, and only for a matching confirm_target where the
 *   route reads one.
 *
 * WHAT THIS CANNOT SHOW. It reads workflow text and runs the route scripts.
 * It does not evaluate GitHub expressions, launch a runner, or reach a
 * database. App Overwatch's dispatch after merge is that proof.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const WORKFLOWS = path.join(REPO_ROOT, '.github/workflows');

const read = (file: string): string => fs.readFileSync(path.join(WORKFLOWS, file), 'utf8').replace(/\r\n/g, '\n');

const ALLOWED = fs.readFileSync(path.join(REPO_ROOT, 'infra/gh-runner/allowed-jobs.txt'), 'utf8')
  .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

/** Allowed jobs still on GitHub's runner, and why. */
const HELD: Record<string, string> = {
  'backup.yml:dump':
    'Installs its PostgreSQL client with sudo apt-get (backup.yml, "Install The Matching PostgreSQL Client"); '
    + 'sudo on the Azure runner is UNVERIFIED (infra/gh-runner/README.md). App Overwatch, Q1 on #2562: stays '
    + 'until a run log shows `sudo -n true` and an apt-get update from apt.postgresql.org succeeding there.',
};

/**
 * The job-level `if:` of each routed work job, as it was before the switch.
 * Any other value, `always()` above all, would let a work job run when its
 * launch failed. A job not named here has none.
 */
const WORK_IF: Record<string, string> = {
  'cleanup-test-logins.yml:report': "inputs.mode == 'report'",
  'cleanup-test-logins.yml:apply': "inputs.mode == 'apply'",
  'run-checks.yml:check': "${{ inputs.check != 'list-check' }}",
};

/** The only keys a launch job may set (anything else, `if:`, `continue-on-error:` or `environment:` above all, changes when it runs or how it fails). */
const LAUNCH_KEYS = new Set(['needs', 'runs-on', 'timeout-minutes', 'outputs', 'steps']);

/**
 * The two launches with one more key, each written out in full (PR b3, plan shapes D and E):
 * - run-checks.yml: `check`'s own `if:`, so a list-check dispatch starts no runner;
 * - seed-reference-data.yml: `seed`'s own permissions, because the file's top level grants no id-token.
 */
const LAUNCH_EXTRA: Record<string, Record<string, string>> = {
  'run-checks.yml:launch': { if: "    if: ${{ inputs.check != 'list-check' }}\n" },
  'seed-reference-data.yml:launch': { permissions: '    permissions:\n      id-token: write\n      contents: read\n    outputs:\n' },
};

/** PR b1: the six shape-A jobs (target + confirm_target, environment named by target). */
const B1 = [
  'apply-library-rights.yml:apply',
  'approve-library-baseline.yml:approve',
  'backfill-chunk-embeddings.yml:backfill',
  'cleanup-intake-research-requirements.yml:cleanup',
  'cleanup-membership-orphans.yml:cleanup',
  'import-shadow-research.yml:import',
];

/** PR b2: the other five shape-A jobs. */
const B2_A = [
  'load-licensed-excerpts.yml:load',
  'move-policy-shelf.yml:move',
  'redact-intake-upload-audit.yml:redact',
  'repair-research-baseline.yml:repair',
  'rescope-library-baseline.yml:rescope',
];

/** PR b2, shape B: dispatched with a target but no confirm_target, so session-token-cleanup.yml's route. */
const B2_B = ['check-database.yml:check'];

/** The jobs of a workflow, in file order, each with its full text (header line included). */
function jobBlocks(text: string): Map<string, string> {
  const start = text.indexOf('\njobs:\n');
  if (start < 0) return new Map();
  const lines = text.slice(start + '\njobs:\n'.length).split('\n');
  const jobs = new Map<string, string>();
  let name = '';
  let buf: string[] = [];
  for (const line of lines) {
    const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (header) {
      if (name) jobs.set(name, buf.join('\n'));
      name = header[1];
      buf = [line];
    } else if (name) {
      buf.push(line);
    }
  }
  if (name) jobs.set(name, buf.join('\n'));
  return jobs;
}

const isLaunch = (job: string): boolean => /^launch(-[a-z0-9-]+)?$/.test(job);

/** The job's own keys (4-space indent), as written. */
const key = (block: string, k: string): string | undefined =>
  new RegExp(`^ {4}${k}: (.*)$`, 'm').exec(block)?.[1];

const needsOf = (block: string): string[] => {
  const v = key(block, 'needs');
  if (!v) return [];
  return v.startsWith('[') ? v.slice(1, -1).split(',').map((s) => s.trim()) : [v.trim()];
};

/**
 * runner-guard-check.yml is the guard's negative control (infra/gh-runner/README.md,
 * "Negative control"): it always launches, with no switch and no fallback, to
 * send the runner a job the guard must refuse. azureRunnerLaunch.test.ts holds it.
 */
const NOT_A_ROUTE = new Set(['runner-guard-check.yml']);

/** Every launch job in .github/workflows that routes a database job, as "file:job". */
const LAUNCHES: Array<[string, string, string]> = fs.readdirSync(WORKFLOWS)
  .filter((f) => f.endsWith('.yml') && !NOT_A_ROUTE.has(f))
  .sort()
  .flatMap((f) => [...jobBlocks(read(f)).entries()].filter(([j]) => isLaunch(j)).map(([j, b]) => [`${f}:${j}`, f, b] as [string, string, string]));

const STEP_NAMES = ['Choose The Runner', 'Checkout Source Code', 'Authenticate via Azure OIDC', 'Launch A Runner In Azure', 'Check A Runner Was Named'];

/** A step's text, from its `- name:` line to the next step (or the end of the job). */
function stepText(block: string, name: string): string {
  const marker = `      - name: ${name}\n`;
  const i = block.indexOf(marker);
  if (i < 0) return '';
  const rest = block.slice(i + marker.length);
  const next = rest.search(/\n {6}- name: /);
  return marker + (next < 0 ? rest : rest.slice(0, next + 1));
}

const INPUT_FOR: Record<string, string> = {
  SWITCH: '${{ vars.PPBF_AZURE_DB_RUNNER }}',
  TARGET: '${{ inputs.target }}',
  CONFIRM_TARGET: '${{ inputs.confirm_target }}',
};

/** The route step's env names and its script. */
function route(block: string): { env: Record<string, string>; script: string } {
  const step = stepText(block, 'Choose The Runner');
  const [head, body] = step.split('        run: |\n');
  const env: Record<string, string> = {};
  for (const m of head.matchAll(/^ {10}([A-Z_]+): (.+)$/gm)) env[m[1]] = m[2];
  const script = (body ?? '').split('\n')
    .filter((l, i, all) => !(l.trim() === '' && all.slice(i).every((x) => x.trim() === '')))
    .map((l) => l.slice(10)).join('\n');
  return { env, script };
}

/** A step's `run: |` script, dedented, without trailing blank lines. */
function stepScript(step: string): string {
  const body = step.split('        run: |\n')[1] ?? '';
  return body.split('\n')
    .filter((l, i, all) => !(l.trim() === '' && all.slice(i).every((x) => x.trim() === '')))
    .map((l) => l.slice(10)).join('\n');
}

/** Run a route script with GitHub's default `run` shell (bash --noprofile --norc -eo pipefail), and return the `azure` output it wrote. */
function runRoute(script: string, vars: Record<string, string | undefined>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'route-'));
  const out = path.join(dir, 'out');
  fs.writeFileSync(out, '');
  const env: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin', GITHUB_OUTPUT: out };
  for (const [k, v] of Object.entries(vars)) if (v !== undefined) env[k] = v;
  // Deliberately NOT process.env: only what this call sets is present.
  const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], { env: env as unknown as NodeJS.ProcessEnv, encoding: 'utf8' });
  const written = fs.readFileSync(out, 'utf8');
  fs.rmSync(dir, { recursive: true, force: true });
  expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: '' });
  const lines = written.split('\n').filter(Boolean);
  expect(lines).toHaveLength(1);
  return lines[0];
}

describe('every allowed database job takes its runner from a launch job, unless it is held', () => {
  const routed = ALLOWED.filter((e) => !(e in HELD));

  it('the held list names only allowlisted jobs, each with a reason, and leaves some routed', () => {
    for (const [entry, why] of Object.entries(HELD)) {
      expect({ entry, allowed: ALLOWED.includes(entry) }).toEqual({ entry, allowed: true });
      expect(why.length).toBeGreaterThan(20);
    }
    expect(routed.length).toBeGreaterThanOrEqual(27);
  });

  it.each(routed)('%s', (entry) => {
    const [file, job] = entry.split(':');
    const jobs = jobBlocks(read(file));
    const block = jobs.get(job) ?? '';
    expect(block).not.toBe('');
    const launch = needsOf(block).filter(isLaunch);
    expect(launch).toHaveLength(1);
    expect(key(block, 'runs-on')).toBe(`\${{ fromJSON(needs.${launch[0]}.outputs.runs-on) }}`);
    expect(jobs.has(launch[0])).toBe(true);
    // A launch that fails skips this job; nothing may make it run anyway.
    expect(key(block, 'if')).toBe(WORK_IF[entry]);
    expect(block).not.toMatch(/^ {4}continue-on-error:/m);
  });

  it('WORK_IF names only routed jobs', () => {
    for (const entry of Object.keys(WORK_IF)) expect(routed).toContain(entry);
  });

  it.each(Object.keys(HELD))('%s is still on GitHub\'s runner', (entry) => {
    const [file, job] = entry.split(':');
    const block = jobBlocks(read(file)).get(job) ?? '';
    expect(block).not.toBe('');
    expect(key(block, 'runs-on')).toBe('ubuntu-latest');
    expect(needsOf(block).filter(isLaunch)).toEqual([]);
  });
});

describe('every launch job has the pilot\'s shape', () => {
  it('finds the launch jobs (the pilots\' five, PR a\'s four, b1\'s six, b2\'s six, b3\'s five)', () => {
    expect(LAUNCHES.length).toBeGreaterThanOrEqual(26);
    for (const label of Object.keys(LAUNCH_EXTRA)) expect(LAUNCHES.map(([l]) => l)).toContain(label);
  });

  it.each(LAUNCHES.map(([label, f]) => [label, f]))('%s: after every work job in its file', (_label, file) => {
    const names = [...jobBlocks(read(file)).keys()];
    const firstLaunch = names.findIndex(isLaunch);
    expect(names.slice(firstLaunch).every(isLaunch)).toBe(true);
  });

  it.each(LAUNCHES)('%s: GitHub\'s runner, 12 minutes, no environment, no other job keys, no continue-on-error, the fallback, exactly five steps', (label, _file, block) => {
    expect(key(block, 'runs-on')).toBe('ubuntu-latest');
    expect(key(block, 'timeout-minutes')).toBe('12');
    expect(block).not.toMatch(/^ {4}environment:/m);
    expect(block).toContain(`      runs-on: \${{ steps.azure.outputs.runs-on || '"ubuntu-latest"' }}\n`);
    const extra = LAUNCH_EXTRA[label] ?? {};
    expect([...block.matchAll(/^ {4}([a-z-]+):/gm)].map((m) => m[1]).filter((k) => !LAUNCH_KEYS.has(k)).sort()).toEqual(Object.keys(extra).sort());
    for (const text of Object.values(extra)) expect(block).toContain(text);
    expect(block).not.toContain('continue-on-error');
    // Exactly five step items, every one named: an unnamed `- run:` added at the end is a sixth.
    expect(block.match(/^ {6}- /gm)).toHaveLength(STEP_NAMES.length);
    expect([...block.matchAll(/^ {6}- name: (.+)$/gm)].map((m) => m[1])).toEqual(STEP_NAMES);
    for (const name of STEP_NAMES.slice(1)) {
      expect(stepText(block, name)).toContain("        if: steps.route.outputs.azure == 'true'\n");
    }
    expect(stepText(block, 'Checkout Source Code')).toContain('        uses: actions/checkout@v7\n        with:\n          persist-credentials: false\n');
    expect(stepText(block, 'Launch A Runner In Azure')).toContain(
      '        uses: ./.github/actions/azure-runner-launch\n        with:\n'
      + '          app-id: ${{ vars.PPBF_RUNNER_APP_ID }}\n'
      + '          installation-id: ${{ vars.PPBF_RUNNER_INSTALLATION_ID }}\n',
    );
    expect(stepText(block, 'Check A Runner Was Named')).toContain(
      '        env:\n          RUNS_ON: ${{ steps.azure.outputs.runs-on }}\n        run: test -n "$RUNS_ON"\n',
    );
  });

  it.each(LAUNCHES)('%s: reads only the three Azure login secrets', (_label, _file, block) => {
    // Any case, and no other way in: `secrets['X']` or `toJSON(secrets)` has no `secrets.X` to count.
    const secrets = [...block.matchAll(/secrets\.([A-Za-z0-9_]+)/gi)].map((m) => m[1]).sort();
    expect(secrets).toEqual(['AZURE_CLIENT_ID', 'AZURE_SUBSCRIPTION_ID', 'AZURE_TENANT_ID']);
    expect(block.match(/\bsecrets\b/gi)).toHaveLength(secrets.length);
  });

  it.each(LAUNCHES)('%s: the route chooses Azure only for \'true\' on main (and a matching confirm_target, where it reads one)', (_label, _file, block) => {
    const { env, script } = route(block);
    expect(Object.keys(env).length).toBeGreaterThan(0);
    for (const [name, value] of Object.entries(env)) expect({ name, value }).toEqual({ name, value: INPUT_FOR[name] });
    expect(env.SWITCH).toBe(INPUT_FOR.SWITCH);
    const confirms = 'CONFIRM_TARGET' in env;
    const base = { GITHUB_REF: 'refs/heads/main', TARGET: 'staging', CONFIRM_TARGET: 'staging' };
    expect(runRoute(script, { ...base, SWITCH: 'true' })).toBe('azure=true');
    expect(runRoute(script, { ...base, SWITCH: 'TRUE' })).toBe('azure=true');
    for (const SWITCH of [undefined, '', 'false', 'yes', '1']) {
      expect({ SWITCH, out: runRoute(script, { ...base, SWITCH }) }).toEqual({ SWITCH, out: 'azure=false' });
    }
    expect(runRoute(script, { ...base, SWITCH: 'true', GITHUB_REF: 'refs/heads/feature' })).toBe('azure=false');
    expect(runRoute(script, { ...base, SWITCH: 'true', TARGET: 'production', CONFIRM_TARGET: 'staging' }))
      .toBe(confirms ? 'azure=false' : 'azure=true');
  });
});

describe('PR b1: the six shape-A jobs', () => {
  it.each(B1)('%s: only the work job and its launch; needs, environment and runs-on head the job; the route checks confirm_target', (entry) => {
    const [file, job] = entry.split(':');
    const text = read(file);
    const jobs = jobBlocks(text);
    expect([...jobs.keys()]).toEqual([job, 'launch']);
    expect(text).toContain(
      `\njobs:\n  ${job}:\n    needs: launch\n    environment: \${{ inputs.target }}\n`
      + '    runs-on: ${{ fromJSON(needs.launch.outputs.runs-on) }}\n',
    );
    expect(text.match(/^ {4}environment:/gm)).toHaveLength(1);
    const launch = jobs.get('launch') ?? '';
    expect(launch).not.toMatch(/^ {4}(needs|if|permissions):/m);
    expect(route(launch).script).toContain('[ "${SWITCH,,}" = "true" ] && [ "$GITHUB_REF" = "refs/heads/main" ] && [ "$TARGET" = "$CONFIRM_TARGET" ]');
  });

  it.each(B1)('%s: on the runner allow-list; the launch job is not', (entry) => {
    expect(ALLOWED).toContain(entry);
    expect(ALLOWED).not.toContain(`${entry.split(':')[0]}:launch`);
  });
});

describe('PR b2: the other five shape-A jobs, and check-database (shape B)', () => {
  /** The work job's own header: needs, environment and runs-on, in that order, after any `name:` and comments. */
  const HEAD = '    needs: launch\n    environment: ${{ inputs.target }}\n'
    + '    runs-on: ${{ fromJSON(needs.launch.outputs.runs-on) }}\n';

  it.each([...B2_A, ...B2_B])('%s: only the work job and its launch, with one environment; the launch has no needs, if or permissions; allow-listed, its launch not', (entry) => {
    const [file, job] = entry.split(':');
    const text = read(file);
    const jobs = jobBlocks(text);
    expect([...jobs.keys()]).toEqual([job, 'launch']);
    expect(jobs.get(job)).toContain(HEAD);
    expect(text.match(/^ {4}environment:/gm)).toHaveLength(1);
    expect(jobs.get('launch')).not.toMatch(/^ {4}(needs|if|permissions):/m);
    expect(ALLOWED).toContain(entry);
    expect(ALLOWED).not.toContain(`${file}:launch`);
  });

  it.each(B2_A)('%s: the route checks confirm_target, and the work job\'s first step refuses a mismatch on GitHub\'s runner', (entry) => {
    const [file, job] = entry.split(':');
    const jobs = jobBlocks(read(file));
    expect(route(jobs.get('launch') ?? '').script).toContain(
      '[ "${SWITCH,,}" = "true" ] && [ "$GITHUB_REF" = "refs/heads/main" ] && [ "$TARGET" = "$CONFIRM_TARGET" ]; then',
    );
    const work = jobs.get(job) ?? '';
    const first = /^ {6}- name: (.+)$/m.exec(work)?.[1] ?? '';
    expect(first).toBe('Confirm Explicit Target And Apply Intent');
    const step = stepText(work, first);
    expect(step).toContain('          TARGET: ${{ inputs.target }}\n          CONFIRM_TARGET: ${{ inputs.confirm_target }}\n');
    // Nothing may let the step pass when its check fails.
    expect(step).not.toMatch(/^ {8}(if|continue-on-error|shell):/m);
    // Its first command is the target check: run it, from the top of the script to the end of that check, under bash.
    const lines = stepScript(step).split('\n');
    expect(lines[0]).toBe('set -euo pipefail');
    let end: number;
    if (lines[1] === 'test "$TARGET" = "$CONFIRM_TARGET"') {
      end = 1;
    } else {
      expect(lines[1]).toBe('if [ "$TARGET" != "$CONFIRM_TARGET" ]; then');
      end = lines.indexOf('fi', 2);
      expect(end).toBeGreaterThan(1);
    }
    const check = lines.slice(0, end + 1).join('\n');
    const run = (TARGET: string, CONFIRM_TARGET: string) => spawnSync(
      'bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', check],
      { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', TARGET, CONFIRM_TARGET } as unknown as NodeJS.ProcessEnv, encoding: 'utf8' },
    ).status;
    expect(run('production', 'staging')).not.toBe(0);
    expect(run('staging', 'production')).not.toBe(0);
    expect(run('production', 'production')).toBe(0);
  });

  it.each(B2_B)('%s: no confirm_target in the file, so the route is the switch and main only', (entry) => {
    const [file] = entry.split(':');
    const text = read(file);
    expect(text).not.toMatch(/^ {6}confirm_target:/m);
    expect(text).not.toContain('inputs.confirm_target');
    const { env, script } = route(jobBlocks(text).get('launch') ?? '');
    expect(Object.keys(env)).toEqual(['SWITCH']);
    expect(script).toContain('if [ "${SWITCH,,}" = "true" ] && [ "$GITHUB_REF" = "refs/heads/main" ]; then');
  });
});

describe('PR b3: the scheduled sweeps, run-checks, seed-reference-data and release-one-approval', () => {
  const B3 = [
    'retention-cleanup.yml:sweep',
    'session-autoclose.yml:sweep',
    'knowledge-ladder-save.yml:sweep',
    'run-checks.yml:check',
    'seed-reference-data.yml:seed',
    'release-one-approval.yml:production',
  ];
  const RUNS_ON = '    runs-on: ${{ fromJSON(needs.launch.outputs.runs-on) }}\n';

  it.each(B3)('%s: allow-listed, its launch not; the launch is last and declares no environment', (entry) => {
    const [file] = entry.split(':');
    expect(ALLOWED).toContain(entry);
    expect(ALLOWED).not.toContain(`${file}:launch`);
    const jobs = jobBlocks(read(file));
    expect([...jobs.keys()].at(-1)).toBe('launch');
    expect(jobs.get('launch')).not.toMatch(/^ {4}environment:/m);
  });

  it.each(['retention-cleanup.yml', 'session-autoclose.yml', 'knowledge-ladder-save.yml'])('%s (shape C): a scheduled sweep with no environment; the route is the switch and main only', (file) => {
    const text = read(file);
    const jobs = jobBlocks(text);
    expect([...jobs.keys()]).toEqual(['sweep', 'launch']);
    expect(text).toContain(`\njobs:\n  sweep:\n    needs: launch\n${RUNS_ON}`);
    expect(text).toMatch(/^ {2}schedule:\n/m);
    expect(text).not.toMatch(/^ {4}environment:/m);
    const launch = jobs.get('launch') ?? '';
    expect(launch).not.toMatch(/^ {4}(needs|if|permissions):/m);
    const { env, script } = route(launch);
    expect(Object.keys(env)).toEqual(['SWITCH']);
    expect(script).toContain('if [ "${SWITCH,,}" = "true" ] && [ "$GITHUB_REF" = "refs/heads/main" ]; then');
    // A scheduled run's ref is the default branch.
    expect(runRoute(script, { SWITCH: 'true', GITHUB_REF: 'refs/heads/main' })).toBe('azure=true');
  });

  it('run-checks.yml (shape D): the launch carries check\'s own if, so a list-check dispatch starts no runner; no confirm_target', () => {
    const text = read('run-checks.yml');
    const jobs = jobBlocks(text);
    expect([...jobs.keys()]).toEqual(['list-check', 'contested-overlap', 'check', 'launch']);
    const check = jobs.get('check') ?? '';
    const launch = jobs.get('launch') ?? '';
    expect(check).toContain(`  check:\n    needs: launch\n    if: \${{ inputs.check != 'list-check' }}\n    environment: \${{ inputs.target }}\n${RUNS_ON}`);
    expect(key(launch, 'if')).toBe(key(check, 'if'));
    expect(key(check, 'environment')).toBe('${{ inputs.target }}');
    expect(launch).not.toMatch(/^ {4}(needs|permissions):/m);
    expect(text).not.toMatch(/^ {6}confirm_target:/m);
    expect(Object.keys(route(launch).env)).toEqual(['SWITCH']);
    // The jobs that never reach a database do not wait for the launch.
    for (const job of ['list-check', 'contested-overlap']) expect(needsOf(jobs.get(job) ?? '')).toEqual([]);
  });

  it('seed-reference-data.yml (shape E): the launch waits for seed-validate, carries seed\'s permissions, and checks confirm_target', () => {
    const text = read('seed-reference-data.yml');
    const jobs = jobBlocks(text);
    expect([...jobs.keys()]).toEqual(['seed-validate', 'seed', 'launch']);
    const seed = jobs.get('seed') ?? '';
    const launch = jobs.get('launch') ?? '';
    expect(needsOf(seed)).toEqual(['seed-validate', 'launch']);
    expect(seed).toContain(RUNS_ON);
    expect(needsOf(launch)).toEqual(['seed-validate']);
    // The top level grants no id-token, which is why the launch needs its own.
    expect(text).toContain('\npermissions:\n  contents: read\n\n');
    const perms = (block: string) => /^ {4}permissions:\n((?: {6}.+\n)+)/m.exec(block)?.[1];
    expect(perms(launch)).toBe('      id-token: write\n      contents: read\n');
    expect(perms(launch)).toBe(perms(seed));
    expect(launch).not.toMatch(/^ {4}if:/m);
    expect(route(launch).script).toContain('[ "${SWITCH,,}" = "true" ] && [ "$GITHUB_REF" = "refs/heads/main" ] && [ "$TARGET" = "$CONFIRM_TARGET" ]; then');
    expect(key(seed, 'environment')).toBe('${{ inputs.target }}');
    // The launch's "a refused target starts no runner" rests on seed-validate's
    // first step: its target check, run under bash, refuses both mismatches.
    const validate = jobs.get('seed-validate') ?? '';
    expect(/^ {6}- name: (.+)$/m.exec(validate)?.[1]).toBe('Confirm Explicit Target And Apply Intent');
    const confirm = stepText(validate, 'Confirm Explicit Target And Apply Intent');
    expect(confirm).not.toMatch(/^ {8}(if|continue-on-error|shell):/m);
    expect(confirm).toContain('          TARGET: ${{ inputs.target }}\n          CONFIRM_TARGET: ${{ inputs.confirm_target }}\n');
    const lines = stepScript(confirm).split('\n');
    expect(lines.slice(0, 2)).toEqual(['set -euo pipefail', 'test "$TARGET" = "$CONFIRM_TARGET"']);
    const status = (TARGET: string, CONFIRM_TARGET: string) => spawnSync(
      'bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', lines.slice(0, 2).join('\n')],
      { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', TARGET, CONFIRM_TARGET } as unknown as NodeJS.ProcessEnv, encoding: 'utf8' },
    ).status;
    expect(status('production', 'staging')).not.toBe(0);
    expect(status('staging', 'production')).not.toBe(0);
    expect(status('production', 'production')).toBe(0);
    // seed-validate still reads no secret and declares no environment.
    expect(jobs.get('seed-validate')).not.toMatch(/\$\{\{[^}]*secrets/);
    expect(jobs.get('seed-validate')).not.toMatch(/^ {4}environment:/m);
    expect(text.match(/^ {4}environment:/gm)).toHaveLength(1);
  });

  it('release-one-approval.yml (shape F): the launch starts after staging; production waits for both; one approval, on production', () => {
    const text = read('release-one-approval.yml');
    const jobs = jobBlocks(text);
    expect([...jobs.keys()]).toEqual(['staging', 'production', 'launch']);
    const production = jobs.get('production') ?? '';
    const launch = jobs.get('launch') ?? '';
    expect(production).toContain(`  production:\n    needs: [staging, launch]\n${RUNS_ON}`);
    expect(key(production, 'environment')).toBe('production');
    // staging stays on GitHub's runner and waits for nothing (Q2 A: it needs the three-job split first).
    expect(key(jobs.get('staging') ?? '', 'runs-on')).toBe('ubuntu-latest');
    expect(needsOf(jobs.get('staging') ?? '')).toEqual([]);
    expect(needsOf(launch)).toEqual(['staging']);
    expect(launch).not.toMatch(/^ {4}(if|permissions):/m);
    expect(Object.keys(route(launch).env)).toEqual(['SWITCH']);
    expect([...text.matchAll(/^ {4}environment: (.+)$/gm)].map((m) => m[1])).toEqual(['staging', 'production']);
  });
});
