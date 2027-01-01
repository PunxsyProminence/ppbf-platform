import fs from 'node:fs';
import path from 'node:path';

/**
 * What each ci.yml job checks out (CI-CHECKOUT-1, 2026-12-25).
 *
 * WHY THIS EXISTS. A checkout that stalls used to run until the job's own
 * limit, and every job but validate fetched the whole history with all file
 * contents. Each checkout step now has a time limit; the jobs with full
 * history leave out old file contents (`filter: blob:none`), and `static` and
 * `validate` take one commit. These tests pin that per job, so a later edit
 * cannot quietly put a plain `fetch-depth: 0` back.
 *
 * WHO NEEDS HISTORY. classify diffs commits; unit (releaseGoBack.test.ts,
 * researchRepairPlan.test.ts) and pg (schema-catalog-compare.pg.test.ts) read
 * old commits. No e2e suite needs history; it takes the same inputs as those
 * three (Playwright reads the base commit for report metadata). No
 * `fetch-tags`: actions/checkout v7 fetches all tags at depth 0 regardless.
 *
 * WHAT THIS CANNOT SHOW. That a checkout succeeds, or how long it takes: that
 * is read from a run's job log.
 */

const repositoryRoot = path.resolve(__dirname, '../../../../..');
const workflow = fs
  .readFileSync(path.join(repositoryRoot, '.github/workflows/ci.yml'), 'utf8')
  .replace(/\r\n/g, '\n');

const BLOBLESS_HISTORY = ['fetch-depth: 0', 'filter: blob:none'];
const EXPECTED: Record<string, string[]> = {
  classify: BLOBLESS_HISTORY,
  static: ['fetch-depth: 1'],
  unit: BLOBLESS_HISTORY,
  pg: BLOBLESS_HISTORY,
  e2e: BLOBLESS_HISTORY,
  validate: [],
};

/** Each job's text, by job name: every key two spaces in under `jobs:`. */
function workflowJobs(): Map<string, string> {
  const parts = workflow.slice(workflow.indexOf('\njobs:\n') + '\njobs:\n'.length).split(/^ {2}([^\s#][^:\n]*):.*\n/m);
  const jobs = new Map<string, string>();
  for (let i = 1; i < parts.length; i += 2) jobs.set(parts[i], parts[i + 1]);
  return jobs;
}

/** The lines of every step in a job that runs actions/checkout, comments and blanks dropped. */
function checkoutSteps(job: string): string[][] {
  return job
    .split(/^(?= {6}- )/m)
    .map((step) => step.split('\n').filter((line) => line.trim() !== '' && !line.trim().startsWith('#')))
    .filter((lines) => lines.some((line) => line.toLowerCase().includes('actions/checkout@')));
}

describe('ci.yml checkout steps', () => {
  const jobs = workflowJobs();

  it('covers every job, so a new job states what it checks out', () => {
    expect([...jobs.keys()].sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))('%s has one checkout, with a 10 minute limit and these inputs', (name, inputs) => {
    expect(checkoutSteps(jobs.get(name) ?? '')).toEqual([
      [
        '      - name: Check out source',
        '        uses: actions/checkout@v7',
        '        timeout-minutes: 10',
        ...(inputs.length > 0 ? ['        with:', ...inputs.map((input) => `          ${input}`)] : []),
      ],
    ]);
  });
});
