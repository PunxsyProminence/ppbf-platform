import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Lane RUNNER-1, PR a (OD-2026-11-17-008, OD-2026-11-17-012): the release path
 * runs its database jobs on the single-use Azure runner.
 *
 * GitHub can place a hosted job on AWS, and the database firewall admits only
 * Azure, so a release job that reaches the database could die with
 * PROBE_TIMEOUT (twice on 2026-12-10: staging run 48617129119, production run
 * 48618843772). Each job that reaches the database now takes its runner from a
 * launch job, as session-token-cleanup.yml does: an Azure runner when the
 * repository variable PPBF_AZURE_DB_RUNNER is 'true' and the run is from main,
 * GitHub's `ubuntu-latest` otherwise.
 *
 * This holds three things:
 *   ROUTING  -- which job takes which runner, and that every launch job is the
 *               pilot's, with no environment and the ubuntu-latest fallback
 *               (the route step is executed below, not only read);
 *   LAYOUT   -- deploy-staging is three jobs, the Docker build stays on
 *               GitHub's runner, and no step was dropped by the split;
 *   UNCHANGED -- the SHA checks, the digest steps and the environment lines,
 *               held by SHA-256 to their text on main 458a0286 before this
 *               lane. A change to one fails here by name: re-read it, and
 *               update the digest in the same change only if that is intended.
 *
 * METHOD: raw workflow text, the idiom of releaseOneApprovalContract.test.ts.
 * WHAT THIS CANNOT SHOW: that GitHub evaluates the expressions as read here,
 * that a runner launches, or that the database admits it. App Overwatch's
 * staging deploy and production release after the merge are that proof.
 */
const ROOT = path.resolve(__dirname, '../../../../..');
const WORKFLOW_DIR = path.join(ROOT, '.github/workflows');

function readWorkflow(file: string): string {
  return fs.readFileSync(path.join(WORKFLOW_DIR, file), 'utf8').replace(/\r\n/g, '\n');
}

const STAGING = 'deploy-staging.yml';
const PRODUCTION = 'deploy-production.yml';
const MIGRATIONS = 'apply-migrations.yml';
const text: Record<string, string> = {
  [STAGING]: readWorkflow(STAGING),
  [PRODUCTION]: readWorkflow(PRODUCTION),
  [MIGRATIONS]: readWorkflow(MIGRATIONS),
};

const codeLines = (block: string): string[] => block.split('\n').filter((line) => !/^\s*#/.test(line));

/** The job ids under `jobs:`, in file order. */
function jobIds(workflow: string): string[] {
  const jobs = workflow.slice(workflow.indexOf('\njobs:\n') + 1);
  return codeLines(jobs).map((line) => /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line)?.[1]).filter((id): id is string => !!id);
}

/** One job: its key line through the line before the next code line at two spaces or fewer. */
function jobText(workflow: string, job: string): string {
  const lines = workflow.split('\n');
  const start = lines.indexOf(`  ${job}:`);
  if (start === -1) throw new Error(`no job named ${job}`);
  let end = start + 1;
  while (end < lines.length && !(/^ {0,2}\S/.test(lines[end]) && !/^\s*#/.test(lines[end]))) end += 1;
  return lines.slice(start, end).join('\n');
}

/** The code lines of a job above its `steps:`. */
function jobHeader(workflow: string, job: string): string[] {
  const lines = jobText(workflow, job).split('\n');
  const stepsAt = lines.indexOf('    steps:');
  if (stepsAt === -1) throw new Error(`job ${job} has no steps`);
  return codeLines(lines.slice(0, stepsAt).join('\n'));
}

interface Step { name: string; text: string }

/** Steps as releaseOneApprovalContract.test.ts reads them: the comment block leading into the next step is not part of a step. */
function stepsOf(job: string): Step[] {
  const lines = job.split('\n');
  const starts = lines.map((line, index) => (/^ {6}- name: /.test(line) ? index : -1)).filter((index) => index >= 0);
  return starts.map((start, i) => {
    let end = i + 1 < starts.length ? starts[i + 1] : lines.length;
    while (end > start + 1 && (lines[end - 1].trim() === '' || /^\s*#/.test(lines[end - 1]))) end -= 1;
    return { name: lines[start].replace(/^ {6}- name: /, ''), text: lines.slice(start, end).join('\n') };
  });
}

function step(file: string, job: string, name: string): Step {
  const found = stepsOf(jobText(text[file], job)).filter((candidate) => candidate.name === name);
  if (found.length !== 1) throw new Error(`${file} ${job}: expected one step "${name}", found ${found.length}`);
  return found[0];
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Each job that reaches a database, and the launch job it takes its runner from. */
const ROUTED = [
  { file: STAGING, job: 'schema-check', launch: 'launch-schema-check', needs: 'launch-schema-check' },
  { file: STAGING, job: 'deploy-and-gate', launch: 'launch-deploy-and-gate', needs: '[build, launch-deploy-and-gate]' },
  { file: PRODUCTION, job: 'build-and-deploy', launch: 'launch', needs: '[guard, launch]' },
  { file: MIGRATIONS, job: 'apply', launch: 'launch', needs: 'launch' },
];

/** Every launch job: what it waits for, and what its route adds to the pilot's. */
const LAUNCHES = [
  { file: STAGING, job: 'launch-schema-check', needs: null, routeExtra: null },
  { file: STAGING, job: 'launch-deploy-and-gate', needs: 'build', routeExtra: null },
  { file: PRODUCTION, job: 'launch', needs: 'guard', routeExtra: null },
  // cleanup-test-logins.yml's addition: a mistyped target starts no runner.
  { file: MIGRATIONS, job: 'launch', needs: null, routeExtra: '[ "$TARGET" = "$CONFIRM_TARGET" ]' },
];

describe('routing: each database job of the release path takes its runner from a launch job', () => {
  test('the files have exactly these jobs, launch jobs last', () => {
    expect(jobIds(text[STAGING])).toEqual(['schema-check', 'build', 'deploy-and-gate', 'launch-schema-check', 'launch-deploy-and-gate']);
    expect(jobIds(text[PRODUCTION])).toEqual(['guard', 'build-and-deploy', 'launch']);
    expect(jobIds(text[MIGRATIONS])).toEqual(['apply', 'launch']);
  });

  test.each(ROUTED)('$file $job: needs its launch and runs where it says', ({ file, job, launch, needs }) => {
    const header = jobHeader(text[file], job);
    expect(header).toContain(`    needs: ${needs}`);
    expect(header).toContain(`    runs-on: \${{ fromJSON(needs.${launch}.outputs.runs-on) }}`);
    expect(header.filter((line) => /^ {4}runs-on:/.test(line))).toHaveLength(1);
    // A job-level `if:` could run the job without its launch's runner decision.
    expect(header.filter((line) => /^ {4}if:/.test(line))).toEqual([]);
  });

  test.each(LAUNCHES)('$file $job: the pilot launch job, with no environment', ({ file, job, needs, routeExtra }) => {
    const launch = jobText(text[file], job);
    const header = jobHeader(text[file], job);
    expect(header.filter((line) => /^\s+environment:/.test(line))).toEqual([]);
    expect(header).toContain('    runs-on: ubuntu-latest');
    expect(header).toContain('    timeout-minutes: 12');
    expect(header).toContain(`      runs-on: \${{ steps.azure.outputs.runs-on || '"ubuntu-latest"' }}`);
    expect(header.filter((line) => /^ {4}needs:/.test(line))).toEqual(needs ? [`    needs: ${needs}`] : []);

    const steps = stepsOf(launch);
    expect(steps.map((s) => s.name)).toEqual([
      'Choose The Runner', 'Checkout Source Code', 'Authenticate via Azure OIDC', 'Launch A Runner In Azure', 'Check A Runner Was Named',
    ]);
    const route = steps[0].text;
    expect(route).toContain('SWITCH: ${{ vars.PPBF_AZURE_DB_RUNNER }}');
    expect(route).toContain(
      `if [ "\${SWITCH,,}" = "true" ] && [ "$GITHUB_REF" = "refs/heads/main" ]${routeExtra ? ` && ${routeExtra}` : ''}; then`,
    );
    for (const gated of steps.slice(1)) expect(gated.text).toContain("if: steps.route.outputs.azure == 'true'");
    expect(steps[1].text).toContain('persist-credentials: false');
    expect(steps[3].text).toContain('uses: ./.github/actions/azure-runner-launch');
    expect(steps[3].text).toContain('app-id: ${{ vars.PPBF_RUNNER_APP_ID }}');
    expect(steps[3].text).toContain('installation-id: ${{ vars.PPBF_RUNNER_INSTALLATION_ID }}');
    // Fails closed: a launch that reports success but names no runner must not send the job to GitHub.
    expect(steps[4].text).toMatch(/\n {8}env:\n {10}RUNS_ON: \$\{\{ steps\.azure\.outputs\.runs-on \}\}\n {8}run: test -n "\$RUNS_ON"$/);
  });

  test('the Docker build stays on GitHub\'s runner and reaches no database', () => {
    const build = jobText(text[STAGING], 'build');
    const header = jobHeader(text[STAGING], 'build');
    expect(header).toContain('    runs-on: ubuntu-latest');
    // No job-level `if:` (an `always()` here would build after a refused gate).
    expect(header.filter((line) => /^ {4}if:/.test(line))).toEqual([]);
    expect(header).toContain('    needs: schema-check');
    expect(header).toContain('      digest: ${{ steps.build-image.outputs.digest }}');
    expect(build).toContain('uses: docker/build-push-action@v7');
    expect(build).not.toContain('azure-postgres-connection-string');
    // The only Docker job in the file.
    for (const job of jobIds(text[STAGING]).filter((id) => id !== 'build')) {
      expect({ job, docker: /\bdocker\b|buildx|build-push-action/.test(codeLines(jobText(text[STAGING], job)).join('\n')) })
        .toEqual({ job, docker: false });
    }
  });

  test('the runner allowlist names the two new Azure jobs and not the build', () => {
    const allowed = fs.readFileSync(path.join(ROOT, 'infra/gh-runner/allowed-jobs.txt'), 'utf8').split('\n');
    for (const { file, job } of ROUTED) expect(allowed).toContain(`${file}:${job}`);
    expect(allowed).not.toContain('deploy-staging.yml:build');
    expect(allowed).not.toContain('deploy-staging.yml:build-and-deploy');
  });
});

describe('routing: the route step, executed', () => {
  // Runs each launch job's real route script under bash with the inputs given,
  // and reads what it wrote to GITHUB_OUTPUT. Unset, empty or 'false' -- and
  // any ref but main -- must say azure=false: the work job then gets the
  // "ubuntu-latest" fallback, exactly as before this lane.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ppbf-route-'));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  function route(file: string, job: string, env: Record<string, string>): string {
    const script = stepsOf(jobText(text[file], job))[0].text.split('\n        run: |\n')[1]
      .split('\n').map((line) => line.replace(/^ {10}/, '')).join('\n');
    const out = path.join(tmp, `${Math.random().toString(36).slice(2)}.out`);
    fs.writeFileSync(out, '');
    const r = spawnSync('bash', ['-e', '-c', script], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: out, ...env } as unknown as NodeJS.ProcessEnv,
    });
    expect(r.status).toBe(0);
    return fs.readFileSync(out, 'utf8').trim();
  }

  const MAIN = 'refs/heads/main';
  const extra = (file: string): Record<string, string> => (file === MIGRATIONS ? { TARGET: 'production', CONFIRM_TARGET: 'production' } : {});

  test.each(LAUNCHES)('$file $job: Azure only when the switch is true and the run is from main', ({ file, job }) => {
    expect(route(file, job, { ...extra(file), SWITCH: 'true', GITHUB_REF: MAIN })).toBe('azure=true');
    expect(route(file, job, { ...extra(file), SWITCH: 'TRUE', GITHUB_REF: MAIN })).toBe('azure=true');
    expect(route(file, job, { ...extra(file), GITHUB_REF: MAIN })).toBe('azure=false');
    expect(route(file, job, { ...extra(file), SWITCH: '', GITHUB_REF: MAIN })).toBe('azure=false');
    expect(route(file, job, { ...extra(file), SWITCH: 'false', GITHUB_REF: MAIN })).toBe('azure=false');
    expect(route(file, job, { ...extra(file), SWITCH: 'true', GITHUB_REF: 'refs/heads/feature' })).toBe('azure=false');
  });

  test('apply-migrations: a mistyped target starts no runner', () => {
    expect(route(MIGRATIONS, 'launch', { SWITCH: 'true', GITHUB_REF: MAIN, TARGET: 'production', CONFIRM_TARGET: 'prod' })).toBe('azure=false');
    expect(route(MIGRATIONS, 'launch', { SWITCH: 'true', GITHUB_REF: MAIN, TARGET: 'staging', CONFIRM_TARGET: 'staging' })).toBe('azure=true');
  });
});

describe('layout: deploy-staging split into three jobs without dropping a step', () => {
  const STEPS: Record<string, string[]> = {
    'schema-check': [
      'Checkout Source Code',
      'Verify Exact Tested SHA And Schema Gate',
      'Authenticate via Azure OIDC',
      'Set up Node For The Schema Check',
      'Install Locked Dependencies',
      'Verify Staging Schema Matches This Commit',
    ],
    build: [
      'Checkout Source Code',
      'Verify Exact Tested SHA And Schema Gate',
      'Authenticate via Azure OIDC',
      'Set up Docker Buildx',
      'Log in to Azure Container Registry',
      'Build and Push Container Image to ACR',
      'Capture Staging Image Digest',
      'Upload Staging Digest Artifact',
    ],
    'deploy-and-gate': [
      'Checkout Source Code',
      'Verify Exact Tested SHA And Schema Gate',
      'Check The Built Digest Reached This Job',
      'Validate Staging AI Configuration',
      'Authenticate via Azure OIDC',
      'Set up Node For The Gate',
      'Put The Startup Check On The Serving Version',
      'Deploy to Azure Container App',
      'Verify Staging AI Secret Reference',
      'Wait For New Revision To Take Traffic',
      'Verify The Startup Check On The New Version',
      'Resolve Staging API Base URL',
      'Check Login Answers Exactly 200 With No Redirect',
      'Install Web Dependencies For Gate',
      'Resolve Staging Database Connection For Gate',
      'Check The Database Is Reachable From This Runner',
      'Resolve Staging Default Organization For Gate',
      'Mint Ephemeral Gate Athlete PIN',
      'Provision Gate Fixture Accounts',
      'Run SHADOW E2E Gate',
      'Guardian Contact Runtime Probe',
      'Runtime Verification Ledger',
      'Deactivate Gate Athlete Fixture',
      'Report Gate Athlete Fixture Still Live',
      'Report Release Digest Last',
    ],
  };

  test.each(Object.keys(STEPS))('%s has exactly its steps, in order', (job) => {
    expect(stepsOf(jobText(text[STAGING], job)).map((s) => s.name)).toEqual(STEPS[job]);
  });

  test('the steps the split repeats are byte-equal to their first copy', () => {
    const all = Object.keys(STEPS).flatMap((job) => stepsOf(jobText(text[STAGING], job)));
    for (const name of ['Checkout Source Code', 'Authenticate via Azure OIDC']) {
      const copies = all.filter((s) => s.name === name).map((s) => s.text);
      expect(copies).toHaveLength(3);
      expect(new Set(copies).size).toBe(1);
    }
    // The SHA gate opens every staging job: a partial re-run of any one of
    // them must meet the same refusal the one job met, before it acts.
    const gates = all.filter((s) => s.name === 'Verify Exact Tested SHA And Schema Gate').map((s) => s.text);
    expect(gates).toHaveLength(3);
    expect(new Set(gates).size).toBe(1);
    const names = all.map((s) => s.name);
    expect(names.filter((name, i) => names.indexOf(name) !== i).sort())
      .toEqual([
        'Authenticate via Azure OIDC', 'Authenticate via Azure OIDC', 'Checkout Source Code', 'Checkout Source Code',
        'Verify Exact Tested SHA And Schema Gate', 'Verify Exact Tested SHA And Schema Gate',
      ]);
  });

  test('the digest reaches the deploy job only as the build job\'s output, and is checked on arrival', () => {
    const deploy = jobText(text[STAGING], 'deploy-and-gate');
    expect(deploy).not.toContain('steps.build-image');
    const check = step(STAGING, 'deploy-and-gate', 'Check The Built Digest Reached This Job').text;
    expect(check).toContain('DIGEST: ${{ needs.build.outputs.digest }}');
    expect(check).toContain("grep -Eq '^sha256:[0-9a-f]{64}$'");
    expect(check).toMatch(/^ {12}exit 1$/m);
    expect(check).not.toMatch(/continue-on-error|if:/);
    const names = stepsOf(deploy).map((s) => s.name);
    expect(names.indexOf('Check The Built Digest Reached This Job')).toBeLessThan(names.indexOf('Deploy to Azure Container App'));
    expect(step(STAGING, 'deploy-and-gate', 'Deploy to Azure Container App').text)
      .toContain('--image "${ACR_LOGIN_SERVER}/ppbf-frontend@${{ needs.build.outputs.digest }}"');
    expect(step(STAGING, 'deploy-and-gate', 'Report Release Digest Last').text)
      .toContain("echo '${{ needs.build.outputs.digest }}'");
  });

  test('the three staging jobs keep the job environment variables the one job had', () => {
    for (const job of Object.keys(STEPS)) {
      const header = jobHeader(text[STAGING], job);
      expect(header).toEqual(expect.arrayContaining([
        '      ACR_NAME: ${{ secrets.AZURE_CONTAINER_REGISTRY }}',
        '      ACR_LOGIN_SERVER: ${{ secrets.AZURE_CONTAINER_REGISTRY }}.azurecr.io',
        '      RESOURCE_GROUP: rg-ppbf-enterprise-staging',
      ]));
    }
  });

  test('the gate job sets up node before its first node or npm use (the Azure image has none)', () => {
    const steps = stepsOf(jobText(text[STAGING], 'deploy-and-gate'));
    const setup = steps.findIndex((s) => s.name === 'Set up Node For The Gate');
    expect(steps[setup].text).toContain('uses: actions/setup-node@v7');
    expect(steps[setup].text).toContain('node-version: 22');
    const firstNode = steps.findIndex((s) => /\bnpm\b|\bnode\b/.test(codeLines(s.text).slice(1).join('\n')) && !/setup-node/.test(s.text));
    expect(setup).toBeGreaterThan(-1);
    expect(setup).toBeLessThan(firstNode);
  });
});

describe('unchanged: SHA checks, digest steps and environment lines', () => {
  // SHA-256 of each text as it stood on main 458a0286, before this lane.
  const PINNED: Array<{ label: string; read: () => string; sha: string }> = [
    { label: 'deploy-staging: Verify Exact Tested SHA And Schema Gate', read: () => step(STAGING, 'schema-check', 'Verify Exact Tested SHA And Schema Gate').text, sha: 'bf157b20004b5a23432ca92d53aff03a1386b9faf0e00dcd46839761058796e2' },
    { label: 'deploy-staging: Verify Staging Schema Matches This Commit', read: () => step(STAGING, 'schema-check', 'Verify Staging Schema Matches This Commit').text, sha: 'f7610c791d5ae4bd6e2aec56d6265f444f664596445a9f8b54a931a9b9f05447' },
    { label: 'deploy-staging: Build and Push Container Image to ACR', read: () => step(STAGING, 'build', 'Build and Push Container Image to ACR').text, sha: '0dbc1887187cd616f9166b5cb2dcdd846c3c9e1f8f707d44c34671460beebd5e' },
    { label: 'deploy-staging: Capture Staging Image Digest', read: () => step(STAGING, 'build', 'Capture Staging Image Digest').text, sha: 'ecd1637ef2e3eed3506bb1247d84ee9c4256ecc311621755e48b76fad5b834c4' },
    { label: 'deploy-staging: Upload Staging Digest Artifact', read: () => step(STAGING, 'build', 'Upload Staging Digest Artifact').text, sha: 'a7bcb48bb78c6a8771924ee6aaa2c9838bf5c8b2e866af14950ed4d5d479fdb4' },
    // Lane GOBACK-1, PR c1 (OVERWATCH GO 7749264932): was ee6e8439...; the job's own permissions (contents and
    // actions read, no id-token) and an output; confirm_sha may differ from the head only with allow_rollback=YES;
    // reviewed_schema_files is refused without YES; six steps that run only with YES. releaseGoBack.test.ts runs
    // these steps' shell and shows a run without YES ends as it did on main.
    { label: 'deploy-production: the guard job', read: () => jobText(text[PRODUCTION], 'guard'), sha: '3757d4f8e61e07dce20784dd766e167d63444f196890fbf233fab14b2d6285b8' },
    { label: 'deploy-production: Verify release digest exists in ACR and was built from this commit', read: () => step(PRODUCTION, 'build-and-deploy', 'Verify release digest exists in ACR and was built from this commit').text, sha: 'b6c988a4ca431927ed3fcbb20e9ea98596123de64f643ba9c82f37f5758ecbb1' },
    // Lane GOBACK-1, PR a (OVERWATCH GO on #2799): was 2c1972ad...; reads the serving version from the
    // version list and refuses a release after a go-back, and still refuses a release older than the
    // newest version unless allow_rollback=YES (releaseServingVersion.test.ts runs it). Since 42990583...:
    // a warning when the newest version's label is not a commit here (fresh review of 5b7d5328..34dd6903).
    { label: 'deploy-production: Refuse a Rollback Nobody Asked For', read: () => step(PRODUCTION, 'build-and-deploy', 'Refuse a Rollback Nobody Asked For').text, sha: 'f8781e74f083a9f866c58041caab623be66a981284c6b8973bad7dc1b0a3fb6d' },
    // Lane GOBACK-1, PR a: was 0a85efb1...; adds RELEASE_RUN and PPBF_RELEASE_RUN, nothing else.
    { label: 'deploy-production: Deploy Tested Digest to Azure Container App (Production)', read: () => step(PRODUCTION, 'build-and-deploy', 'Deploy Tested Digest to Azure Container App (Production)').text, sha: 'd7e4d60e3018c6bdbff7891b7e188fc856017ead4441d82e8b6cea66a0c46967' },
    // Lane GOBACK-1, PR a: was 2bff7384...; checks this run's PPBF_RELEASE_RUN first, then waits for Running 100 Healthy.
    { label: 'deploy-production: Wait For Promoted Revision To Take Traffic', read: () => step(PRODUCTION, 'build-and-deploy', 'Wait For Promoted Revision To Take Traffic').text, sha: 'd4d08f21f76058f6ee7ff3c4fde1916d28673c50ab9b59b780f84b383c99108f' },
    { label: 'apply-migrations: Confirm The Operator Named The Intended Target', read: () => step(MIGRATIONS, 'apply', 'Confirm The Operator Named The Intended Target').text, sha: 'af4e86c332c8841da48dd08fd836d4281cf767d606dc89539ac49c504de14607' },
    { label: 'apply-migrations: Resolve Target Resource Group', read: () => step(MIGRATIONS, 'apply', 'Resolve Target Resource Group').text, sha: '203a184242c7462dcb29f5d3cc5ddc0786d961f8c75844ef759e751fd32ced7f' },
  ];

  test.each(PINNED)('$label', ({ read, sha }) => {
    expect(sha256(read())).toBe(sha);
  });

  test('the dispatch inputs and the concurrency of the three workflows are unchanged', () => {
    const preamble = (file: string): string => text[file].slice(text[file].indexOf('\non:\n') + 1, text[file].indexOf('\njobs:\n') + 1);
    // apply-migrations' input list grows with every migration lane, so only its
    // concurrency and permissions are pinned; the two deploys' whole preambles are.
    expect(sha256(preamble(STAGING))).toBe('d08248ae1a6b77380662e6ef2cbf9cda297f58e85bad09d701c697813fa0958e');
    // Lane GOBACK-1, PR a: was 2996f9c1...; one input added, fixed_after_go_back (optional, default empty).
    // Lane GOBACK-1, PR c1: was 66249fe9...; one input added, reviewed_schema_files (optional, default empty).
    expect(sha256(preamble(PRODUCTION))).toBe('876aa0eb00d786ef130f242066b7afd31f8a8278d75ddf8ec3a458c4e37d2156');
    const migrations = text[MIGRATIONS];
    expect(sha256(migrations.slice(migrations.indexOf('\npermissions:\n') + 1, migrations.indexOf('\njobs:\n') + 1)))
      .toBe('9474c02db7ba7c04838c16311c9f809aa3088af7cd3025681eedf257bcd4784b');
  });

  /** Every `environment:` code line of a file, as `<job>: <line>`. */
  function environments(file: string): string[] {
    return jobIds(text[file]).flatMap((job) => jobHeader(text[file], job)
      .filter((line) => /^\s+environment:/.test(line)).map((line) => `${job}: ${line.trim()}`));
  }

  test('production: environment: production on build-and-deploy alone, and in no other line of the file', () => {
    expect(environments(PRODUCTION)).toEqual(['build-and-deploy: environment: production']);
    expect(codeLines(text[PRODUCTION]).filter((line) => /^\s*environment\s*:/.test(line))).toHaveLength(1);
  });

  test('apply-migrations: environment: ${{ inputs.target }} on apply alone', () => {
    expect(environments(MIGRATIONS)).toEqual(['apply: environment: ${{ inputs.target }}']);
    expect(codeLines(text[MIGRATIONS]).filter((line) => /^\s*environment\s*:/.test(line))).toHaveLength(1);
  });

  test('staging: environment: staging on the three work jobs, none on a launch job', () => {
    expect(environments(STAGING)).toEqual([
      'schema-check: environment: staging',
      'build: environment: staging',
      'deploy-and-gate: environment: staging',
    ]);
  });

  test('the SHA gate runs before anything is built or deployed', () => {
    // build waits on schema-check, deploy-and-gate on build: a refused SHA or
    // attestation skips both, as it stopped the one job before.
    expect(jobHeader(text[STAGING], 'build')).toContain('    needs: schema-check');
    expect(jobHeader(text[STAGING], 'deploy-and-gate')).toContain('    needs: [build, launch-deploy-and-gate]');
    const first = stepsOf(jobText(text[STAGING], 'schema-check')).map((s) => s.name);
    expect(first.indexOf('Verify Exact Tested SHA And Schema Gate')).toBe(1);
    // And again as the first step after the checkout of build and of
    // deploy-and-gate, held to the pinned text.
    for (const job of ['build', 'deploy-and-gate']) {
      const names = stepsOf(jobText(text[STAGING], job)).map((s) => s.name);
      expect({ job, at: names.indexOf('Verify Exact Tested SHA And Schema Gate') }).toEqual({ job, at: 1 });
      expect(sha256(step(STAGING, job, 'Verify Exact Tested SHA And Schema Gate').text))
        .toBe(sha256(step(STAGING, 'schema-check', 'Verify Exact Tested SHA And Schema Gate').text));
    }
  });
});
