import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * A draft pull request gets light CI, and a light run is never green
 * (CI-CAPACITY-1, 2026-12-24; the contract is at the top of ci.yml).
 *
 * WHY THIS EXISTS. The account runs at most 20 jobs at once, and a full
 * pull-request run is about 12 of them. On a draft, ci.yml now runs classify,
 * static and unit, skips pg and e2e, and makes `validate` -- the required
 * check -- red. The danger is a light run that reads as tested: GitHub reports
 * a job skipped by its `if:` as Success, and the gate script would pass a
 * draft whose diff needs neither pg nor e2e. So `validate` must fail on a
 * draft before the gate runs, and must read the same flag the heavy jobs
 * skip on. These tests pin that wiring, and run the draft step's own shell.
 */

const repositoryRoot = path.resolve(__dirname, '../../../../..');
const workflow = fs.readFileSync(path.join(repositoryRoot, '.github/workflows/ci.yml'), 'utf8');

const SKIP_ON_DRAFT = ' && github.event.pull_request.draft != true';
const IS_DRAFT = 'github.event.pull_request.draft == true';
const MESSAGE = 'DRAFT: light CI only (classify, static, unit). Mark the PR ready for review to run full CI.';

/** ci.yml's jobs: each job's header (above `steps:`) and its steps. */
function workflowJobs(): Map<string, { header: string; steps: string[] }> {
  const parts = workflow.slice(workflow.indexOf('\njobs:\n') + '\njobs:\n'.length).split(/^ {2}([a-z][\w-]*):\n/m);
  const jobs = new Map<string, { header: string; steps: string[] }>();
  for (let i = 1; i < parts.length; i += 2) {
    const [header, ...steps] = parts[i + 1].split(/\n {6}- name: /);
    jobs.set(parts[i], { header, steps });
  }
  return jobs;
}

const jobs = workflowJobs();
const jobIf = (name: string) => /\n {4}if: (.*)\n/.exec(jobs.get(name)!.header)?.[1] ?? '';

describe('ci.yml runs light CI on a draft pull request', () => {
  it('runs on the three default pull_request types plus ready_for_review; push and dispatch unchanged', () => {
    const on = workflow.slice(workflow.indexOf('\non:\n'), workflow.indexOf('\npermissions:\n'));
    expect(on).toContain(
      '\n  pull_request:\n    branches: [main]\n' +
        '    # GitHub\'s three default types, plus ready_for_review for the full run.\n' +
        '    types: [opened, synchronize, reopened, ready_for_review]\n' +
        '  push:\n    branches: [main]\n  workflow_dispatch:\n',
    );
  });

  it('skips pg and e2e on a draft, and only those', () => {
    for (const name of ['pg', 'e2e']) expect(jobIf(name).endsWith(SKIP_ON_DRAFT)).toBe(true);
    for (const name of ['classify', 'static', 'unit']) expect(jobs.get(name)!.header).not.toContain('pull_request.draft');
    expect(jobIf('validate')).toBe('always()');
  });

  it('makes validate red on a draft first, before the gate, on the complement of the skip flag', () => {
    const steps = jobs.get('validate')!.steps;
    expect(steps[0].startsWith('A draft gets light CI only\n')).toBe(true);
    expect(steps[0]).toContain(`\n        if: ${IS_DRAFT}\n`);
    // The same field, negated: either pg and e2e skip and validate is red,
    // or neither.
    expect(SKIP_ON_DRAFT).toBe(` && ${IS_DRAFT.replace('==', '!=')}`);
    const gate = steps.findIndex((step) => step.includes('node scripts/ci-validate-gate.mjs |'));
    expect(gate).toBeGreaterThan(0);
    // No later step opts out of the default success(), so none runs after it.
    for (const step of steps.slice(1)) expect(step).not.toMatch(/\n {8}if: .*(always|failure|cancelled)\(\)/);
    // Nothing else in the workflow reads the draft flag: pg, e2e, this step.
    const code = workflow.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');
    expect(code.match(/pull_request\.draft/g)).toHaveLength(3);
  });

  it("the draft step's own shell exits 1 with the plain message, whatever the light jobs did", () => {
    const step = jobs.get('validate')!.steps[0];
    const run = step.slice(step.indexOf('\n        run: |\n') + '\n        run: |\n'.length);
    const shell = run
      .split('\n')
      .map((line) => line.replace(/^ {10}/, ''))
      .join('\n');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppbf-draft-'));
    const summary = path.join(dir, 'summary.md');
    try {
      for (const unit of ['success', 'failure']) {
        fs.writeFileSync(summary, '');
        let status = 0;
        let stdout = '';
        try {
          stdout = execFileSync('bash', ['-c', shell], {
            encoding: 'utf8',
            env: { ...process.env, CLASSIFY: 'success', STATIC: 'success', UNIT: unit, GITHUB_STEP_SUMMARY: summary },
          });
        } catch (error) {
          const failed = error as { status: number; stdout: string };
          status = failed.status;
          stdout = failed.stdout;
        }
        expect(status).toBe(1);
        expect(stdout).toContain(`::error title=validate::${MESSAGE}`);
        expect(stdout).toContain(`light jobs: classify success, static success, unit ${unit}`);
        expect(stdout.trim().split('\n').pop()).toBe('validate: RED');
        expect(fs.readFileSync(summary, 'utf8')).toContain(`### ${MESSAGE}`);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
