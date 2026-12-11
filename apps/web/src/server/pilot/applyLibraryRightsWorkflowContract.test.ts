// The dispatch contract of .github/workflows/apply-library-rights.yml, the only
// way the R8 rights apply (libraryRightsApply.ts) reaches a real database
// (lane R8, R8-1b; plan docs/current/R8_LICENSED_EXCERPTS_PLAN.md).
//
// Pinned here, from the real file: the six inputs; mode apply is the only way
// PPBF_RIGHTS_APPLY becomes 'true', and only in the tool step; missing rows are
// allowed for the staging target only; the guard refuses an apply without the
// phrase and a fingerprint, and a dry run that carries either; the job runs in
// the environment named by `target`, on the runner its launch job names
// (RUNNER-1 b1; App Overwatch's Q3 A on #2562, issuecomment-7606721878,
// supersedes Q-R8-1 B on #2285) and is on the runner allow-list; free text reaches the shell only through
// the environment. The guard, tool and record steps are extracted and RUN by
// bash (npm replaced by a function), the method of
// cleanupAuditTestRecordsWorkflowContract.test.ts.
//
// WHAT THIS CANNOT SHOW. Nothing here evaluates a GitHub expression, talks to
// Azure or checks the production environment's approval rule. The tool's own
// behaviour is proved in libraryRightsApply.pg.test.ts.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { REGISTER_CONFIRM_PHRASE } from './libraryR8Registration';
import { CONFIRM_PHRASE } from './libraryRightsApply';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const FILE = 'apply-library-rights.yml';
const TEXT = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows', FILE), 'utf8').replace(/\r\n/g, '\n');
const GUARD_STEP = 'Confirm Explicit Target';
const TOOL_STEP = 'Run The Rights Apply';
const RECORD_STEP = 'Record The Report';
const FINGERPRINT = `sha256:${'a'.repeat(64)}`;

/** One named step, from its `- name:` line to the line before the next step. */
function stepText(step: string): string {
  const lines = TEXT.split('\n');
  const starts = lines.flatMap((line, index) => (line === `      - name: ${step}` ? [index] : []));
  if (starts.length !== 1) throw new Error(`${FILE}: expected one step "${step}", found ${starts.length}`);
  let end = starts[0] + 1;
  while (end < lines.length && !/^ {6}- name: /.test(lines[end]) && !/^ {0,4}\S/.test(lines[end])) end += 1;
  return lines.slice(starts[0], end).join('\n');
}

/** The step's `run: |` body, dedented, with GitHub expressions made inert. */
function runScript(step: string): string {
  const lines = stepText(step).split('\n');
  const runAt = lines.indexOf('        run: |');
  if (runAt === -1) throw new Error(`${FILE}: step "${step}" has no run block`);
  const body: string[] = [];
  for (const line of lines.slice(runAt + 1)) {
    if (line.trim() !== '' && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n').replace(/\$\{\{[^}]*\}\}/g, 'GITHUB_EXPRESSION');
}

/** Every line of every `run:` value, in any form (`run: x`, `- run: x`, `|` or `>` blocks). */
function runBodies(text: string): string[] {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^( *)(- +)?run:(.*)$/.exec(lines[i]);
    if (!m) continue;
    const value = m[3].trim();
    if (!/^[|>][+-]?[0-9]?$/.test(value)) {
      out.push(value);
      continue;
    }
    const keyIndent = m[1].length + (m[2] ?? '').length;
    while (i + 1 < lines.length && (lines[i + 1].trim() === '' || lines[i + 1].search(/\S/) > keyIndent)) {
      i += 1;
      out.push(lines[i]);
    }
  }
  return out;
}

const BASH = process.platform === 'win32' && fs.existsSync('C:/Program Files/Git/bin/bash.exe')
  ? 'C:/Program Files/Git/bin/bash.exe'
  : 'bash';
const SHELL_BASH = ['--noprofile', '--norc', '-e', '-o', 'pipefail'];

function bash(script: string, values: Record<string, string>, flags: string[] = ['-e']) {
  const result = spawnSync(BASH, [...flags, '-s'], {
    input: script,
    env: { PATH: process.env.PATH ?? '', ...values } as unknown as NodeJS.ProcessEnv,
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

function guard(values: Record<string, string>) {
  return bash(runScript(GUARD_STEP), {
    TARGET: 'production', CONFIRM_TARGET: 'production', OPERATION: 'rights', ACTOR: 'acct-owner',
    MODE: 'dry-run', CONFIRM_APPLY: '', EXPECTED_FINGERPRINT: '', ...values,
  });
}
const APPLY = { MODE: 'apply', CONFIRM_APPLY: CONFIRM_PHRASE, EXPECTED_FINGERPRINT: FINGERPRINT };

describe(`${FILE}: what a dispatch can ask for`, () => {
  test('dispatch only, with exactly seven inputs; operation defaults to rights and mode to dry-run', () => {
    expect(TEXT).toMatch(/^on:\n {2}workflow_dispatch:\n {4}inputs:\n/m);
    expect(TEXT).not.toMatch(/^\s+(schedule|push|pull_request|workflow_run):/m);
    const inputs: string[] = [];
    for (const line of TEXT.slice(TEXT.indexOf('\n    inputs:\n') + '\n    inputs:\n'.length).split('\n')) {
      if (line.trim() === '' || line.trim().startsWith('#')) continue;
      if (!line.startsWith('      ')) break;
      const key = /^ {6}([^ :#][^:]*):/.exec(line);
      if (key) inputs.push(key[1]);
    }
    expect(inputs).toEqual(['target', 'confirm_target', 'operation', 'actor_account_id', 'mode', 'confirm_apply', 'expected_fingerprint']);
    expect(TEXT).toContain('      operation:\n        description: Apply the R8P rights classes (rights), or register the 85 sources (register)\n        required: true\n'
      + '        default: rights\n        type: choice\n        options:\n          - rights\n          - register\n');
    expect(TEXT).toContain('      target:\n        description: Database environment\n        required: true\n        type: choice\n        options:\n          - staging\n          - production\n');
    expect(TEXT).toContain('      mode:\n        description: Report the plan (dry run), or act on the reviewed plan\n        required: true\n'
      + '        default: dry-run\n        type: choice\n        options:\n          - dry-run\n          - apply\n');
  });

  test('the apply and allow-missing variables are set in one place each: the tool step, from mode apply and from the staging target', () => {
    const settings = (name: string) => TEXT.split('\n').filter((line) => line.includes(name) && !line.trim().startsWith('#'));
    expect(settings('PPBF_RIGHTS_APPLY')).toEqual(['          PPBF_RIGHTS_APPLY: ${{ inputs.mode == \'apply\' }}']);
    expect(settings('PPBF_RIGHTS_ALLOW_MISSING')).toEqual(['          PPBF_RIGHTS_ALLOW_MISSING: ${{ inputs.target == \'staging\' }}']);
    expect(stepText(TOOL_STEP)).toContain('PPBF_RIGHTS_APPLY: ${{ inputs.mode == \'apply\' }}\n');
    expect(stepText(TOOL_STEP)).toContain('PPBF_RIGHTS_ALLOW_MISSING: ${{ inputs.target == \'staging\' }}\n');
    for (const [name, input] of [['PPBF_RIGHTS_CONFIRM', 'confirm_apply'], ['PPBF_RIGHTS_EXPECT_FINGERPRINT', 'expected_fingerprint'], ['PPBF_RIGHTS_ACTOR_ID', 'actor_account_id'], ['PPBF_RIGHTS_OPERATION', 'operation']]) {
      expect(settings(name)).toEqual([`          ${name}: \${{ inputs.${input} }}`]);
    }
    // The script reads the same names.
    const script = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/scripts/pilot-library-rights.ts'), 'utf8');
    for (const name of ['PPBF_RIGHTS_APPLY', 'PPBF_RIGHTS_ALLOW_MISSING', 'PPBF_RIGHTS_CONFIRM', 'PPBF_RIGHTS_EXPECT_FINGERPRINT', 'PPBF_RIGHTS_ACTOR_ID', 'PPBF_RIGHTS_OPERATION']) {
      expect(script).toContain(`process.env.${name}`);
    }
  });

  // Lane RUNNER-1, PR b1: apply takes its runner from a launch job (the Azure
  // runner when PPBF_AZURE_DB_RUNNER is 'true' on main, else ubuntu-latest).
  // The launch job's shape is held in dbJobRunnerRouting.test.ts.
  test('two jobs, apply and launch; apply runs in the environment named by target and takes its runner from launch, with a concurrency group of its own; it is on the runner allow-list', () => {
    expect(TEXT).toMatch(/\njobs:\n {2}apply:\n {4}needs: launch\n {4}environment: \$\{\{ inputs\.target \}\}\n {4}runs-on: \$\{\{ fromJSON\(needs\.launch\.outputs\.runs-on\) \}\}\n/);
    expect(TEXT.slice(TEXT.indexOf('\njobs:\n')).match(/^ {2}[A-Za-z_][A-Za-z0-9_-]*:$/gm)).toEqual(['  apply:', '  launch:']);
    expect(TEXT.match(/^ {4}environment:/gm)).toEqual(['    environment:']);
    expect(TEXT).toContain('        uses: ./.github/actions/azure-runner-launch\n');
    expect(TEXT).toContain('  group: apply-library-rights-${{ inputs.target }}\n  cancel-in-progress: false\n');
    expect(TEXT).toContain('        uses: ./.github/actions/db-preflight\n');
    const allowed = fs.readFileSync(path.join(REPO_ROOT, 'infra/gh-runner/allowed-jobs.txt'), 'utf8').split('\n');
    expect(allowed).toContain('apply-library-rights.yml:apply');
  });

  test('the tool step runs the package script that runs the rights apply, under `shell: bash`', () => {
    expect(stepText(TOOL_STEP)).toContain('        shell: bash\n');
    expect(runScript(TOOL_STEP)).toContain('npm run pilot:library-rights 2>&1 | tee -a "$RUNNER_TEMP/tool-output.txt"');
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'apps/web/package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['pilot:library-rights']).toBe('tsx scripts/pilot-library-rights.ts');
  });

  test('permissions are id-token write and contents read only; the app and the connection string are the target\'s, and the string is masked', () => {
    expect(TEXT).toContain('\npermissions:\n  id-token: write\n  contents: read\n\n');
    expect(TEXT).toContain("      CONTAINER_APP_NAME: ${{ inputs.target == 'production' && 'app-ppbf-production' || 'app-ppbf-staging' }}\n");
    const resolve = runScript('Resolve Declared Database Target');
    expect(resolve).toContain('--name "$CONTAINER_APP_NAME"');
    expect(resolve).toContain('--resource-group "$RESOURCE_GROUP"');
    // Masked before it is written to GITHUB_ENV, where later steps' env listings would show it.
    expect(resolve.indexOf('echo "::add-mask::$CONN"')).toBeGreaterThan(-1);
    expect(resolve.indexOf('echo "::add-mask::$CONN"')).toBeLessThan(resolve.indexOf('AZURE_POSTGRES_CONNECTION_STRING=$CONN'));
  });

  test('no input is interpolated into a run block, and every secret is named one by one', () => {
    expect(runBodies(TEXT).length).toBeGreaterThan(20);
    expect(runBodies(TEXT).filter((line) => line.includes('${{'))).toEqual([]);
    const whole = TEXT.split('\n').filter((line) => !line.trim().startsWith('#')).filter((line) => /\bsecrets\b(?!\.[A-Z0-9_]+\b)/.test(line));
    expect(whole).toEqual([]);
  });
});

describe(`${FILE}: the guard, run by bash`, () => {
  test('a dry run passes; a target outside the two, a retyped target that differs, or an empty or dash-led actor, is refused', () => {
    expect(guard({}).status).toBe(0);
    expect(guard({ TARGET: 'staging', CONFIRM_TARGET: 'staging' }).status).toBe(0);
    const other = guard({ TARGET: 'prod', CONFIRM_TARGET: 'prod' });
    expect([other.status, other.output.includes('target must be staging or production')]).toEqual([1, true]);
    expect(guard({ CONFIRM_TARGET: 'staging' }).output).toContain('confirm_target does not match target');
    expect(guard({ ACTOR: '' }).status).not.toBe(0);
    expect(guard({ ACTOR: '--help' }).status).not.toBe(0);
  });

  test('a line break in any free-text input is refused', () => {
    for (const key of ['ACTOR', 'CONFIRM_APPLY', 'EXPECTED_FINGERPRINT']) {
      const run = guard({ ...APPLY, [key]: `${{ ACTOR: 'acct', CONFIRM_APPLY: CONFIRM_PHRASE, EXPECTED_FINGERPRINT: FINGERPRINT }[key]}\n::warning::x` });
      expect({ key, status: run.status }).toEqual({ key, status: 1 });
    }
  });

  test('each operation takes its own tool\'s phrase, and only its own; an unknown operation is refused', () => {
    expect(runScript(GUARD_STEP)).toContain(`PHRASE="${REGISTER_CONFIRM_PHRASE}"`);
    expect(guard({ ...APPLY, OPERATION: 'register', CONFIRM_APPLY: REGISTER_CONFIRM_PHRASE }).status).toBe(0);
    const crossed = guard({ ...APPLY, OPERATION: 'register', CONFIRM_APPLY: CONFIRM_PHRASE });
    expect([crossed.status, crossed.output.includes('REGISTER LIBRARY SOURCES exactly (operation register)')]).toEqual([1, true]);
    const crossedBack = guard({ ...APPLY, OPERATION: 'rights', CONFIRM_APPLY: REGISTER_CONFIRM_PHRASE });
    expect(crossedBack.status).toBe(1);
    for (const operation of ['delete', 'rightsx', 'register ', '']) {
      const unknown = guard({ OPERATION: operation });
      expect({ operation, status: unknown.status, said: unknown.output.includes('operation must be rights or register') })
        .toEqual({ operation, status: 1, said: true });
    }
    // A register apply needs a well-formed fingerprint too.
    expect(guard({ ...APPLY, OPERATION: 'register', CONFIRM_APPLY: REGISTER_CONFIRM_PHRASE, EXPECTED_FINGERPRINT: 'sha256:abc' }).status).toBe(1);
  });

  test('a dry run carrying the phrase or a fingerprint is refused', () => {
    const dryRunsWithApplyInputs: Array<Record<string, string>> = [
      { CONFIRM_APPLY: CONFIRM_PHRASE }, { EXPECTED_FINGERPRINT: FINGERPRINT },
      { OPERATION: 'register', CONFIRM_APPLY: REGISTER_CONFIRM_PHRASE }, { OPERATION: 'register', CONFIRM_APPLY: 'anything' },
    ];
    for (const values of dryRunsWithApplyInputs) {
      const run = guard(values);
      expect(run.output).toContain('for apply mode only');
      expect(run.status).toBe(1);
    }
  });

  test('an apply needs the exact phrase (the tool\'s) and a well-formed fingerprint', () => {
    expect(guard(APPLY).status).toBe(0);
    expect(runScript(GUARD_STEP)).toContain(`PHRASE="${CONFIRM_PHRASE}"`);
    expect(guard({ ...APPLY, CONFIRM_APPLY: CONFIRM_PHRASE.toLowerCase() }).output).toContain('APPLY LIBRARY RIGHTS exactly');
    expect(guard({ ...APPLY, EXPECTED_FINGERPRINT: 'sha256:abc' }).output).toContain('expected_fingerprint set to the plan_fingerprint');
    expect(guard({ MODE: 'other' }).output).toContain('mode must be dry-run or apply');
  });
});

describe(`${FILE}: the tool and record steps, run by bash`, () => {
  test('a refused tool run fails the step, and its output is kept for the summary', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'r8-rights-'));
    try {
      const run = bash(`npm() { echo '{"event":"library_rights.refused","reason":"PLAN_BLOCKED"}'; return 1; }\n${runScript(TOOL_STEP)}`, { RUNNER_TEMP: temp }, SHELL_BASH);
      expect(run.status).not.toBe(0);
      expect(fs.readFileSync(path.join(temp, 'tool-output.txt'), 'utf8')).toContain('library_rights.refused');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  test('the summary carries the result line, not the plan, and runs only after the guard passed', () => {
    expect(stepText(GUARD_STEP)).toContain('        id: guard\n');
    expect(stepText(RECORD_STEP)).toContain("        if: always() && steps.guard.outcome == 'success'\n");
    expect(stepText(RECORD_STEP)).toContain('          OPERATION: ${{ inputs.operation }}\n');
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'r8-rights-'));
    try {
      fs.writeFileSync(path.join(temp, 'tool-output.txt'), [
        '- src_0000000000000000: set unknown -> open_licence (r8p)',
        '{"event":"library_rights.dry-run","plan_fingerprint":"sha256:abc","blocked":false,"counts":{"set_open_licence":242}}',
      ].join('\n'));
      const summary = path.join(temp, 'summary.md');
      const run = bash(runScript(RECORD_STEP), {
        RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: summary, TARGET: 'staging', OPERATION: 'rights', MODE: 'dry-run', EXPECTED_FINGERPRINT: '', JOB_STATUS: 'success',
      });
      expect(run.status).toBe(0);
      const text = fs.readFileSync(summary, 'utf8');
      expect(text).toContain('### apply-library-rights: rights (dry-run)');
      expect(text).toContain('"event":"library_rights.dry-run"');
      expect(text).toContain('Dry run: nothing was written.');
      expect(text).not.toContain('src_0000000000000000');

      // The register operation's result line reaches the summary too.
      fs.writeFileSync(path.join(temp, 'tool-output.txt'), '{"event":"library_register.applied","plan_fingerprint":"sha256:abc","written":85}\n');
      fs.writeFileSync(summary, '');
      bash(runScript(RECORD_STEP), {
        RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: summary, TARGET: 'production', OPERATION: 'register', MODE: 'apply', EXPECTED_FINGERPRINT: 'sha256:abc', JOB_STATUS: 'success',
      });
      expect(fs.readFileSync(summary, 'utf8')).toContain('"event":"library_register.applied"');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
