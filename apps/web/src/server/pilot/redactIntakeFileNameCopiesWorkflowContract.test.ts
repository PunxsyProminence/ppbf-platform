// The dispatch contract of .github/workflows/redact-intake-file-name-copies.yml,
// the only way the intake file name copies tool (lane REDACT-2, PRs 2 and 3)
// reaches a real database. OD-2026-11-09-003 ("Redact the names"), applied to
// the copies by App Overwatch (OD-2026-12-03-017 item 7; Q4 A on #2398).
//
// Pinned here, from the real file: the five inputs, `report` first in the
// mode choice; the three PPBF_INTAKE_COPIES_REDACT_ variables set only on the
// tool step, from the inputs, through env; the job runs in
// the environment named by `target`; the secrets are exactly
// repair-research-baseline.yml's; free text reaches the shell only through the
// environment; `report` takes its runner from a `launch` job built as
// cleanup-audit-test-records.yml's is. The guard, tool, record and route steps
// are extracted and RUN by bash (npm replaced by a function), the method of
// cleanupAuditTestRecordsWorkflowContract.test.ts. The record step reads the
// real tool's own output: its report and an apply with nothing to redact, from
// a stand-in client that returns no rows, and its refusals.
//
// WHAT THIS CANNOT SHOW. Nothing here evaluates a GitHub expression, talks to
// Azure or checks the production environment's approval rule. The tool's own
// behaviour is proved in redactIntakeFileNameCopies.pg.test.ts.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const WORKFLOW_DIR = path.join(REPO_ROOT, '.github/workflows');
const FILE = 'redact-intake-file-name-copies.yml';
const TOOL = path.join(REPO_ROOT, 'apps/web/scripts/pilot-redact-intake-file-name-copies.mjs');
const NPM_SCRIPT = 'pilot:redact-intake-file-name-copies';
const GUARD_STEP = 'Confirm Explicit Target';
const TOOL_STEP = 'Report Or Redact The Intake File Name Copies';
const RECORD_STEP = 'Record The Report';

function readWorkflow(file: string): string {
  return fs.readFileSync(path.join(WORKFLOW_DIR, file), 'utf8').replace(/\r\n/g, '\n');
}

const text = readWorkflow(FILE);
const code = text.split('\n').filter((line) => !line.trim().startsWith('#'));

/** Each job under `jobs:`, by id, as its whole block of lines. */
function jobBlocks(): Map<string, string> {
  const lines = text.slice(text.indexOf('\njobs:\n') + '\njobs:\n'.length).split('\n');
  const blocks = new Map<string, string>();
  let current: string | null = null;
  for (const line of lines) {
    const id = /^ {2}([A-Za-z_][A-Za-z0-9_-]*):$/.exec(line);
    if (id) {
      current = id[1];
      blocks.set(current, '');
    } else if (current !== null) {
      blocks.set(current, `${blocks.get(current)}${line}\n`);
    }
  }
  return blocks;
}

/** One named step, from its `- name:` line to the line before the next step. */
function stepText(step: string): string {
  const lines = text.split('\n');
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
function runBodies(): string[] {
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

// What GitHub runs a step with: `shell: bash`, or no `shell:` at all
// (actions/runner, ScriptHandlerHelpers.cs).
const SHELL_BASH = ['--noprofile', '--norc', '-e', '-o', 'pipefail'];
const SHELL_DEFAULT = ['-e'];

function bash(script: string, values: Record<string, string>, flags: string[] = SHELL_DEFAULT) {
  const result = spawnSync(BASH, [...flags, '-s'], {
    input: script,
    // Deliberately NOT process.env: only what this call sets is present.
    env: { PATH: process.env.PATH ?? '', ...values } as unknown as NodeJS.ProcessEnv,
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout.replace(/\r\n/g, '\n').split('\n'), output: `${result.stdout}\n${result.stderr}` };
}

function inTemp<T>(fn: (temp: string) => T): T {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'redact2-workflow-'));
  try {
    return fn(temp);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

/** Runs the tool step as a `shell: bash` step, `npm` replaced by `npmBody`. */
function toolStep(npmBody: string) {
  return inTemp((temp) => {
    const run = bash(`npm() { ${npmBody}; }\n${runScript(TOOL_STEP)}`, { RUNNER_TEMP: temp }, SHELL_BASH);
    const file = path.join(temp, 'tool-output.txt');
    return { ...run, captured: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '' };
  });
}

/** Runs the record step over `toolOutput` (null: no file) and returns the summary it wrote. */
function summaryFor(toolOutput: string | null, mode = 'report', jobStatus = 'success'): string {
  return inTemp((temp) => {
    if (toolOutput !== null) fs.writeFileSync(path.join(temp, 'tool-output.txt'), toolOutput);
    const summary = path.join(temp, 'summary.md');
    const run = bash(runScript(RECORD_STEP), { RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: summary, TARGET: 'production', MODE: mode, JOB_STATUS: jobStatus });
    if (run.status !== 0) throw new Error(run.output);
    return fs.readFileSync(summary, 'utf8');
  });
}

/** The real tool's report, printed by its own log, from a client that returns no planned rows. */
function realReport(): string {
  const script = `
    const tool = await import(${JSON.stringify(pathToFileURL(TOOL).href)});
    const paths = { shadow_intake: 2, intake_documents: 2, documents: 1 };
    const client = { query: async (text) => ({ rows: text.includes('starts_with') ? [paths] : [] }) };
    await tool.redactIntakeFileNameCopies(client, {});
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', cwd: path.dirname(TOOL) });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout;
}

/**
 * The real tool's apply, printed by its own log, from the same stand-in client:
 * the report's fingerprint, then an apply on `fingerprint` (that one when null).
 */
function realApply(fingerprint: string | null): string {
  const script = `
    const tool = await import(${JSON.stringify(pathToFileURL(TOOL).href)});
    const client = { query: async (text) => ({ rows: text.includes('starts_with') ? [{ shadow_intake: 0, intake_documents: 0, documents: 0 }] : [] }) };
    const report = await tool.redactIntakeFileNameCopies(client, {}, { log: () => {} });
    await tool.redactIntakeFileNameCopies(client, { apply: true, confirm: tool.CONFIRM_PHRASE, expectFingerprint: ${JSON.stringify(fingerprint)} ?? report.plan_fingerprint });
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', cwd: path.dirname(TOOL) });
  if (result.status !== 0) throw new Error(result.stderr);
  return `${result.stdout}${result.stderr}`;
}

/** The real tool's refusal with no connection string, as the tool step captures it (2>&1). */
function realRefusal(): { status: number | null; output: string } {
  const env = { PATH: process.env.PATH ?? '' } as unknown as NodeJS.ProcessEnv;
  const result = spawnSync(process.execPath, [TOOL], { encoding: 'utf8', env });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe(`${FILE}: what a dispatch can ask for`, () => {
  test('dispatch only, with five inputs: the target, its retyped copy, the mode, the phrase and the fingerprint', () => {
    expect(text).toMatch(/^on:\n {2}workflow_dispatch:\n {4}inputs:\n/m);
    expect(text).not.toMatch(/^\s+(schedule|push|pull_request|pull_request_target|workflow_run|workflow_call):/m);
    const inputs: string[] = [];
    for (const line of text.slice(text.indexOf('\n    inputs:\n') + '\n    inputs:\n'.length).split('\n')) {
      if (line.trim() === '' || line.trim().startsWith('#')) continue;
      if (!line.startsWith('      ')) break;
      const key = /^ {6}([^ :#][^:]*):/.exec(line);
      if (key) inputs.push(key[1]);
    }
    expect(inputs).toEqual(['target', 'confirm_target', 'mode', 'confirm_phrase', 'expected_fingerprint']);
    expect(text).toContain('      target:\n        description: Database environment\n        required: true\n        type: choice\n        options:\n          - staging\n          - production\n');
    expect(text).toContain('      confirm_target:\n        description: Retype the target exactly\n        required: true\n        type: string\n');
  });

  test('the apply variables are set on the tool step only, from the inputs, and apply only when mode is apply', () => {
    const lines = [
      "          PPBF_INTAKE_COPIES_REDACT_APPLY: ${{ inputs.mode == 'apply' && 'true' || 'false' }}",
      '          PPBF_INTAKE_COPIES_REDACT_CONFIRM: ${{ inputs.confirm_phrase }}',
      '          PPBF_INTAKE_COPIES_REDACT_EXPECT_FINGERPRINT: ${{ inputs.expected_fingerprint }}',
    ];
    expect(code.filter((line) => line.includes('PPBF_INTAKE_COPIES_REDACT_'))).toEqual(lines);
    expect(stepText(TOOL_STEP)).toContain(`        env:\n${lines.join('\n')}\n        run: |\n`);
    expect(code.filter((line) => /inputs\.(mode|confirm_phrase|expected_fingerprint)\b/.test(line))).toEqual([
      ...lines, '          MODE: ${{ inputs.mode }}',
    ]);
    // The tool's own refusals stand behind these: the phrase and a well-formed fingerprint, or no client.
    expect(fs.readFileSync(TOOL, 'utf8')).toContain("export const CONFIRM_PHRASE = 'REDACT INTAKE FILE NAME COPIES';");
  });

  test('two jobs, report and launch; only report runs in the environment named by target; a group of its own', () => {
    const jobs = jobBlocks();
    expect([...jobs.keys()]).toEqual(['report', 'launch']);
    expect([...jobs].filter(([, block]) => /^ {4}environment:/m.test(block)).map(([id]) => id)).toEqual(['report']);
    expect(jobs.get('report')).toContain('    environment: ${{ inputs.target }}\n');
    expect(text).toContain('  group: redact-intake-file-name-copies-${{ inputs.target }}\n  cancel-in-progress: false\n');
  });

  test('the secrets are exactly the ones repair-research-baseline.yml reads; none invented, none read whole', () => {
    const secrets = (file: string) => [...new Set([...readWorkflow(file).matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]))].sort();
    expect(secrets(FILE)).toEqual(['AZURE_CLIENT_ID', 'AZURE_PRODUCTION_RESOURCE_GROUP', 'AZURE_SUBSCRIPTION_ID', 'AZURE_TENANT_ID']);
    expect(secrets(FILE)).toEqual(secrets('repair-research-baseline.yml'));
    expect(code.filter((line) => /\bsecrets\b(?!\.[A-Z0-9_]+\b)/.test(line))).toEqual([]);
  });

  test('no input or other expression is interpolated into a run block', () => {
    expect(runBodies().length).toBeGreaterThan(20);
    expect(runBodies().filter((line) => line.includes('${{'))).toEqual([]);
  });
});

describe(`${FILE}: the report job's shape (reviewer B's surviving mutants)`, () => {
  const report = jobBlocks().get('report') ?? '';
  const reportCode = report.split('\n').filter((line) => !line.trim().startsWith('#'));

  test('the inputs are exactly these, with no default: the retyped target is never pre-filled', () => {
    const on = text.slice(text.indexOf('\non:\n') + 1, text.indexOf('\npermissions:\n'));
    expect(on).toBe([
      'on:',
      '  workflow_dispatch:',
      '    inputs:',
      '      target:',
      '        description: Database environment',
      '        required: true',
      '        type: choice',
      '        options:',
      '          - staging',
      '          - production',
      '      confirm_target:',
      '        description: Retype the target exactly',
      '        required: true',
      '        type: string',
      '      mode:',
      '        description: report writes nothing; apply needs the two fields below',
      '        required: true',
      '        type: choice',
      '        options:',
      '          - report',
      '          - apply',
      '      confirm_phrase:',
      '        description: For apply only, type REDACT INTAKE FILE NAME COPIES',
      '        required: false',
      '        type: string',
      '      expected_fingerprint:',
      '        description: For apply only, the plan_fingerprint of the reviewed report',
      '        required: false',
      '        type: string',
      '',
    ].join('\n'));
  });

  test('the permissions are exactly id-token write and contents read', () => {
    expect(text).toContain('\npermissions:\n  id-token: write\n  contents: read\n\nconcurrency:\n');
    expect(code.filter((line) => /^\s+permissions:/.test(line))).toEqual([]);
  });

  test('the guard is the first step of report, and the steps run in this order', () => {
    // Every step is named, so none can slip in between unlisted.
    expect([...report.matchAll(/^ {6}- (\S+)/gm)].map((m) => m[1])).toEqual(Array(10).fill('name:'));
    expect([...report.matchAll(/^ {6}- name: (.+)$/gm)].map((m) => m[1])).toEqual([
      GUARD_STEP,
      'Resolve Target Resource Group',
      'Checkout Source Code',
      'Set up Node',
      'Install Locked Dependencies',
      'Authenticate via Azure OIDC',
      'Resolve Declared Database Target',
      'Check The Database Is Reachable From This Runner',
      TOOL_STEP,
      RECORD_STEP,
    ]);
  });

  test('no step or job of report is conditional except the record step, and nothing continues on error', () => {
    expect(reportCode.filter((line) => /^\s+if:/.test(line))).toEqual(["        if: always() && steps.guard.outcome == 'success'"]);
    expect(code.filter((line) => /continue-on-error/.test(line))).toEqual([]);
  });

  test('each target reads its own container app', () => {
    expect(report).toContain("      CONTAINER_APP_NAME: ${{ inputs.target == 'production' && 'app-ppbf-production' || 'app-ppbf-staging' }}\n");
  });

  test('the connection string is masked before it is written to the job environment', () => {
    const step = runScript('Resolve Declared Database Target');
    const maskAt = step.indexOf('echo "::add-mask::$CONN"');
    expect(maskAt).toBeGreaterThan(-1);
    expect(step.indexOf('echo "AZURE_POSTGRES_CONNECTION_STRING=$CONN" >> "$GITHUB_ENV"')).toBeGreaterThan(maskAt);
    expect(step.indexOf('test -n "$CONN"')).toBeLessThan(maskAt);
  });

  // With tracing on, bash prints `+ CONN=<connection string>` before the mask
  // line runs: the password would reach this public repository's log
  // (reviewer B, re-review of PR 3).
  test('no line turns on bash tracing, which would print the connection string before it is masked', () => {
    const tracing = code.filter((line) => /\bset\s+-[a-z]*x|xtrace|\bbash\s+-[a-z]*x|BASH_XTRACEFD|SHELLOPTS/i.test(line));
    expect(tracing).toEqual([]);
  });
});

describe(`${FILE}: the guard step, run`, () => {
  const guard = (values: Record<string, string>) => bash(runScript(GUARD_STEP), { TARGET: 'production', CONFIRM_TARGET: 'production', ...values });

  test('a matching target passes, for either environment', () => {
    expect(guard({}).status).toBe(0);
    expect(guard({ TARGET: 'staging', CONFIRM_TARGET: 'staging' }).status).toBe(0);
  });

  test.each([
    ['a retyped target that differs', { CONFIRM_TARGET: 'staging' }],
    ['an empty retyped target', { CONFIRM_TARGET: '' }],
    ['a retyped target in capitals', { CONFIRM_TARGET: 'PRODUCTION' }],
    ['a retyped target with a trailing space', { CONFIRM_TARGET: 'production ' }],
  ])('refuses %s', (_label, values) => {
    const run = guard(values);
    expect(run.status).toBe(1);
    expect(run.output).toContain('confirm_target does not match target.');
  });

  test('the record step runs only once the guard has passed, and on every outcome after that', () => {
    expect(stepText(GUARD_STEP)).toContain('        id: guard\n');
    expect(stepText(RECORD_STEP)).toContain("        if: always() && steps.guard.outcome == 'success'\n");
  });
});

describe(`${FILE}: the tool step, run`, () => {
  test('the npm script it runs exists and points at the tool', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'apps/web/package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts[NPM_SCRIPT]).toBe('node scripts/pilot-redact-intake-file-name-copies.mjs');
  });

  test('it hands npm no argument for the tool: the scope is always every organization', () => {
    const run = toolStep('printf \'NPM_ARG:%s\\n\' "$@"');
    expect(run.status).toBe(0);
    expect(run.stdout.filter((line) => line.startsWith('NPM_ARG:'))).toEqual(['NPM_ARG:run', `NPM_ARG:${NPM_SCRIPT}`]);
  });

  test('it runs in apps/web under `shell: bash`', () => {
    const step = stepText(TOOL_STEP);
    expect(step).toContain('        working-directory: apps/web\n');
    expect(step).toContain('        shell: bash\n');
  });

  test('the real tool\'s refusal fails the step through tee and is captured for the summary', () => {
    const refusal = realRefusal();
    expect(refusal.status).toBe(1);
    expect(refusal.output).toContain('{"event":"intake.file_name_copies_redaction.refused","reason":"MISSING_CONNECTION_STRING"}');
    const line = refusal.output.trim();
    const run = toolStep(`printf '%s\\n' '${line}' >&2; return 1`);
    expect(run.status).toBe(1);
    expect(run.captured).toContain(line);
  });
});

describe(`${FILE}: the record step, run`, () => {
  test('a report: the summary carries target, mode, the real tool\'s plan fingerprint and the result, and no count', () => {
    const report = realReport();
    const fingerprint = /"plan_fingerprint": "(sha256:[0-9a-f]{64})"/.exec(report)?.[1];
    expect(fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    const summary = summaryFor(`> ppbf-web pilot:redact-intake-file-name-copies\n${report}`);
    expect(summary).toContain('### Intake file name copies (report)');
    expect(summary).toContain('- target: `production`');
    expect(summary).toContain('- mode: `report` (nothing was written)');
    expect(summary).toContain(`- plan fingerprint: \`${fingerprint}\``);
    expect(summary).toContain('- result: `success`');
    expect(report).toContain('"stored_paths_outside_quarantine"');
    expect(summary).toContain('The counts per table are in the job log');
    expect(summary).not.toContain('No report was captured');
    expect(summary).not.toContain('to_redact');
    expect(summary).not.toContain('stored_paths');
    expect(summary).not.toContain('"event"');
  });

  test('the real tool\'s refusal is shown, with no fingerprint', () => {
    const { output } = realRefusal();
    const summary = summaryFor(output);
    expect(summary).toContain('- plan fingerprint: `none`');
    expect(summary).toContain('The tool refused or failed:');
    expect(summary).toContain('{"event":"intake.file_name_copies_redaction.refused","reason":"MISSING_CONNECTION_STRING"}');
  });

  test('with no output file it records no fingerprint, points to the log, and does not fail', () => {
    const summary = summaryFor(null);
    expect(summary).toContain('- plan fingerprint: `none`');
    expect(summary).toContain('No report was captured; read the job log.');
    expect(summary).not.toContain('refused or failed');
    expect(summary).not.toContain('The counts per table are in the job log');
  });

  test('an apply: the summary says apply, carries the plan fingerprint and shows the tool\'s closing line', () => {
    const output = realApply(null);
    const fingerprint = /"plan_fingerprint": "(sha256:[0-9a-f]{64})"/.exec(output)?.[1];
    expect(fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
    const closing = `{"event":"intake.file_name_copies_redaction.nothing-to-redact","plan_fingerprint":"${fingerprint}"}`;
    expect(output).toContain(closing);
    const summary = summaryFor(output, 'apply');
    expect(summary).toContain('### Intake file name copies (apply)');
    expect(summary).toContain('- mode: `apply`');
    expect(summary).not.toContain('nothing was written');
    expect(summary).toContain(`- plan fingerprint: \`${fingerprint}\``);
    expect(summary).toContain(`The tool finished:\n\n\`\`\`json\n${closing}\n\`\`\``);
    expect(summary).not.toContain('to_redact');
  });

  test('an apply that completed shows its counts line, as the tool prints it', () => {
    const closing = `{"event":"intake.file_name_copies_redaction.completed","mode":"apply","plan_fingerprint":"sha256:${'d'.repeat(64)}","rows_redacted":{"shadow_events":4},"organizations":2}`;
    const summary = summaryFor(`{\n  "event": "intake.file_name_copies_redaction.plan",\n  "plan_fingerprint": "sha256:${'d'.repeat(64)}",\n}\n${closing}\n`, 'apply');
    expect(summary).toContain(`The tool finished:\n\n\`\`\`json\n${closing}\n\`\`\``);
  });

  test('an apply on a stale fingerprint: the refusal is shown, with both fingerprints', () => {
    const stale = `sha256:${'c'.repeat(64)}`;
    const output = realApply(stale);
    const summary = summaryFor(output, 'apply', 'failure');
    expect(summary).toContain('- result: `failure`');
    expect(summary).not.toContain('success');
    expect(summary).toContain('The tool refused or failed:');
    expect(summary).toMatch(new RegExp(`\\{"event":"intake\\.file_name_copies_redaction\\.refused","reason":"PLAN_FINGERPRINT_MISMATCH","expected":"${stale}","actual":"sha256:[0-9a-f]{64}"\\}`));
    expect(summary).not.toContain('The tool finished');
  });

  test('a fingerprint-shaped value that is not the report\'s key is not taken', () => {
    const other = `{"note":"sha256:${'b'.repeat(64)}"}\n  "plan_fingerprint": "sha256:short",\n`;
    expect(summaryFor(other)).toContain('- plan fingerprint: `none`');
  });
});

describe(`${FILE}: where the job runs (OD-2026-11-17-008)`, () => {
  const allowed = fs.readFileSync(path.join(REPO_ROOT, 'infra/gh-runner/allowed-jobs.txt'), 'utf8').split('\n');

  function route(values: Record<string, string>): string {
    return inTemp((temp) => {
      const output = path.join(temp, 'output');
      fs.writeFileSync(output, '');
      const run = bash(runScript('Choose The Runner'), { GITHUB_OUTPUT: output, ...values });
      if (run.status !== 0) throw new Error(run.output);
      return fs.readFileSync(output, 'utf8');
    });
  }

  test('report waits for launch and takes its runner from it; it is on the runner allow-list', () => {
    expect(text).toMatch(/\n {2}report:\n {4}needs: launch\n {4}environment: \$\{\{ inputs\.target \}\}\n {4}runs-on: \$\{\{ fromJSON\(needs\.launch\.outputs\.runs-on\) \}\}\n/);
    expect(jobBlocks().get('report')).not.toMatch(/^ {4}runs-on: ubuntu-latest$/m);
    expect(allowed).toContain('redact-intake-file-name-copies.yml:report');
    expect(allowed).not.toContain('redact-intake-file-name-copies.yml:launch');
  });

  test('launch is cleanup-audit-test-records.yml\'s: last in the file, no environment, four steps gated on the route, GitHub\'s runner as the fallback, fail-closed', () => {
    const launch = /\n {2}launch:\n([\s\S]*)$/.exec(text)?.[1] ?? '';
    expect(launch).not.toBe('');
    expect(launch).not.toMatch(/\n {2}[a-z-]+:\n/);
    expect(launch).not.toMatch(/^ {4}environment:/m);
    expect(launch).toMatch(/^ {4}runs-on: ubuntu-latest$/m);
    expect(launch).toContain('SWITCH: ${{ vars.PPBF_AZURE_DB_RUNNER }}');
    expect(launch).toMatch(/- name: Choose The Runner\n {8}id: route\n/);
    expect(launch).toMatch(/- name: Launch A Runner In Azure\n {8}id: azure\n/);
    const gated = launch.split(/\n {6}- name: /).slice(2);
    expect(gated).toHaveLength(4);
    for (const step of gated) expect(step).toContain("if: steps.route.outputs.azure == 'true'");
    expect(launch).toContain(`runs-on: \${{ steps.azure.outputs.runs-on || '"ubuntu-latest"' }}`);
    expect(launch).toContain('uses: ./.github/actions/azure-runner-launch');
    expect(launch).toContain('        uses: actions/checkout@v7\n        with:\n          persist-credentials: false\n');
    expect(launch).toContain('app-id: ${{ vars.PPBF_RUNNER_APP_ID }}');
    expect(launch).toContain('installation-id: ${{ vars.PPBF_RUNNER_INSTALLATION_ID }}');
    expect(launch).toMatch(/- name: Check A Runner Was Named\n {8}if: steps\.route\.outputs\.azure == 'true'\n {8}env:\n {10}RUNS_ON: \$\{\{ steps\.azure\.outputs\.runs-on \}\}\n {8}run: test -n "\$RUNS_ON"\n/);
  });

  test('the route sends report to Azure only when the switch is true, the run is from main and the retyped target matches', () => {
    const ok = { SWITCH: 'true', GITHUB_REF: 'refs/heads/main', TARGET: 'production', CONFIRM_TARGET: 'production' };
    expect(route(ok)).toBe('azure=true\n');
    expect(route({ ...ok, SWITCH: 'TRUE' })).toBe('azure=true\n');
    expect(route({ ...ok, GITHUB_REF: 'refs/heads/claude/some-branch' })).toBe('azure=false\n');
    expect(route({ ...ok, SWITCH: '' })).toBe('azure=false\n');
    expect(route({ ...ok, SWITCH: 'false' })).toBe('azure=false\n');
    expect(route({ ...ok, CONFIRM_TARGET: 'staging' })).toBe('azure=false\n');
    expect(stepText('Choose The Runner')).toContain('          TARGET: ${{ inputs.target }}\n          CONFIRM_TARGET: ${{ inputs.confirm_target }}\n');
  });

  test('the resource-group guard comes before the file\'s first Azure login', () => {
    const guardAt = text.indexOf('- name: Resolve Target Resource Group');
    expect(guardAt).toBeGreaterThan(-1);
    expect(text.indexOf('uses: azure/login@')).toBeGreaterThan(guardAt);
  });
});
