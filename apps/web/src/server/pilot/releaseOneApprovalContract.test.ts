import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * release-one-approval.yml: one run, two jobs, one production approval.
 *
 * The workflow reaches production, and it does so by COPYING the deploy, verify
 * and gate steps of deploy-staging.yml and deploy-production.yml into one file.
 * A copy drifts. So this pins two different kinds of thing:
 *
 *   PROPERTIES AND ORDER -- what must be true of the release whatever the step
 *   text says: one job names `production` and it waits on staging; staging is
 *   the only half that builds; the digest production promotes is the staging
 *   job's output and nothing else; every read-only refusal runs before the
 *   production migration; the SHADOW queue is checked again as the step
 *   directly before the update; a re-run changes nothing; a gate fixture that
 *   could not be cleaned up stops the promotion.
 *
 *   PARITY -- every copied step equals its source step, apart from the
 *   substitutions declared in this file. And the other direction, which is the
 *   one that catches drift: every step of the two source jobs is either copied
 *   or named in OMITTED with its reason, so a safeguard added to
 *   deploy-production.yml and not mirrored here fails this suite.
 *
 * Parity is also what answers the existing deployment guards. The environment
 * inventory, the SHADOW token budget and the provider timeout tests each read
 * deploy-staging.yml and deploy-production.yml. This workflow's two deploy
 * steps are held byte-equal to the steps those tests already read, so a value
 * they accept there cannot differ here.
 *
 * METHOD: raw workflow text, the idiom of deployPromotionContract.test.ts
 * (js-yaml is only an undeclared transitive dependency). Every `run:` block is
 * also handed to `bash -n`.
 *
 * WHAT THIS CANNOT SHOW. It is structural. The workflow has never run. Nothing
 * here executes a step, evaluates a GitHub expression, talks to Azure, or
 * observes how GitHub orders an environment approval against a job's
 * concurrency group. It also cannot see GitHub's environment settings: the
 * one-click property depends on `staging` having no required reviewer, which is
 * a repository setting and not in any file.
 */
const WORKFLOW_DIR = path.resolve(__dirname, '../../../../../.github/workflows');

/** Normalized: a CRLF checkout defeats $-anchored regexes silently. */
function readWorkflow(file: string): string {
  return fs.readFileSync(path.join(WORKFLOW_DIR, file), 'utf8').replace(/\r\n/g, '\n');
}

const release = readWorkflow('release-one-approval.yml');
const SOURCES = {
  'deploy-staging.yml': readWorkflow('deploy-staging.yml'),
  'deploy-production.yml': readWorkflow('deploy-production.yml'),
} as const;
type SourceFile = keyof typeof SOURCES;

/** Lines that are code: full-line comments carry no behaviour. */
function codeLines(text: string): string[] {
  return text.split('\n').filter((line) => !/^\s*#/.test(line));
}

/**
 * One job: its key line through the line before the next key at two spaces or
 * fewer.
 *
 * A COMMENT at that depth does not end the job. The first version stopped at
 * any shallow line, so a `# note` at column 0 followed by one more step put
 * that step outside everything this suite reads.
 */
function jobText(workflow: string, job: string): string {
  const lines = workflow.split('\n');
  const start = lines.indexOf(`  ${job}:`);
  if (start === -1) throw new Error(`no job named ${job}`);
  let end = start + 1;
  while (end < lines.length && !(/^ {0,2}\S/.test(lines[end]) && !/^\s*#/.test(lines[end]))) end += 1;
  return lines.slice(start, end).join('\n');
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** The lines of a job above its `steps:` -- environment, needs, concurrency. */
function jobHeader(job: string): string[] {
  const lines = jobText(release, job).split('\n');
  const stepsAt = lines.indexOf('    steps:');
  if (stepsAt === -1) throw new Error(`job ${job} has no steps`);
  return codeLines(lines.slice(0, stepsAt).join('\n'));
}

interface Step {
  name: string;
  /** The step as written, minus the comment block leading into the next one. */
  text: string;
}

function stepsOf(job: string): Step[] {
  const lines = job.split('\n');
  const starts = lines
    .map((line, index) => (/^ {6}- name: /.test(line) ? index : -1))
    .filter((index) => index >= 0);

  return starts.map((start, i) => {
    let end = i + 1 < starts.length ? starts[i + 1] : lines.length;
    while (end > start + 1 && (lines[end - 1].trim() === '' || /^\s*#/.test(lines[end - 1]))) end -= 1;
    return {
      name: lines[start].replace(/^ {6}- name: /, ''),
      text: lines.slice(start, end).join('\n'),
    };
  });
}

const staging = stepsOf(jobText(release, 'staging'));
const production = stepsOf(jobText(release, 'production'));
/**
 * deploy-staging.yml runs as three jobs since lane RUNNER-1 (schema-check on
 * the Azure runner, build on GitHub's, deploy-and-gate on the Azure runner).
 * Their steps, in job order, are the source. The split repeats three steps (a
 * checkout, the SHA gate and an Azure login open each job); each repeat must be byte-equal
 * to its first copy, which is the one compared, and the test below holds that.
 */
const STAGING_SOURCE_JOBS = ['schema-check', 'build', 'deploy-and-gate'];
const STAGING_REPEATED = ['Checkout Source Code', 'Authenticate via Azure OIDC', 'Verify Exact Tested SHA And Schema Gate'];
const stagingSourceAll = STAGING_SOURCE_JOBS.flatMap((job) => stepsOf(jobText(SOURCES['deploy-staging.yml'], job)));
const sourceSteps: Record<SourceFile, Step[]> = {
  'deploy-staging.yml': stagingSourceAll.filter(
    (candidate, index) => stagingSourceAll.findIndex((other) => other.name === candidate.name) === index,
  ),
  'deploy-production.yml': stepsOf(jobText(SOURCES['deploy-production.yml'], 'build-and-deploy')),
};

function step(steps: Step[], name: string): Step {
  const found = steps.filter((candidate) => candidate.name === name);
  if (found.length !== 1) throw new Error(`expected exactly one step "${name}", found ${found.length}`);
  return found[0];
}

const at = (steps: Step[], name: string): number => steps.indexOf(step(steps, name));

/** `id:` is the one line a copy may add: the final report reads outcomes by id. */
const withoutIds = (text: string): string =>
  text.split('\n').filter((line) => !/^ {8}id: /.test(line)).join('\n');

const DIGEST_INPUT = '${{ inputs.release_digest }}';
const DIGEST_OUTPUT = '${{ needs.staging.outputs.digest }}';
/** deploy-staging hands the digest from its build job to its deploy job; this workflow's staging job is one job. */
const STAGING_DIGEST_FROM_BUILD = '${{ needs.build.outputs.digest }}';
const STAGING_DIGEST_IN_JOB = '${{ steps.build-image.outputs.digest }}';
const SHA_INPUT = '${{ inputs.confirm_sha }}';
const FROZEN_SHA = '${{ github.sha }}';

interface Copy {
  job: 'staging' | 'production';
  name: string;
  source: SourceFile;
  /** The source step's name, where the copy is renamed. */
  sourceName?: string;
  /** Applied to the SOURCE text, each anchor exactly once, before comparing. */
  substitutions?: [string, string][];
}

const fromStaging = (name: string, substitutions?: [string, string][]): Copy =>
  ({ job: 'staging', name, source: 'deploy-staging.yml', substitutions });
const fromProduction = (name: string, substitutions?: [string, string][]): Copy =>
  ({ job: 'production', name, source: 'deploy-production.yml', substitutions });

/** The last ancestry check in the rollback guard, as deploy-production has it until PR c2. */
const RUNNING_ANCESTRY_SOURCE = [
  '          if git merge-base --is-ancestor "$INCOMING_SHA" "$RUNNING_SHA"; then\n',
  '            if [ "$ALLOW_ROLLBACK" = "YES" ]; then\n',
  '              echo "::warning::ROLLBACK: ${INCOMING_SHA} is an ancestor of the running" \\\n',
  '                   "${RUNNING_SHA}. Proceeding because allow_rollback=YES."\n',
  '              exit 0\n',
  '            fi\n',
  '            echo "::error::REFUSING A SILENT ROLLBACK."\n',
  '            echo "::error::Production runs ${RUNNING_SHA}. This run would deploy ${INCOMING_SHA}," \\\n',
  '                 "which is an ANCESTOR of it -- every change between the two would be reverted."\n',
  '            echo "::error::If that is what you want, dispatch again with allow_rollback=YES."\n',
  '            echo "::error::If it is not, this is probably a stale dispatch that has been sitting" \\\n',
  '                 "at the approval gate while newer work shipped. Cancel it."\n',
  '            exit 1\n',
  '          fi\n',
].join('');
/** The same check here: git failing refuses (OVERWATCH 7750522400, 55-N1). */
const RUNNING_ANCESTRY_HERE = [
  '          # 0 is older, 1 is not; any other code is git failing, which refuses\n',
  '          # rather than reading as "not older" (review ROUND-55, 55-N1).\n',
  '          RUNNING_OLDER=0\n',
  '          git merge-base --is-ancestor "$INCOMING_SHA" "$RUNNING_SHA" || RUNNING_OLDER=$?\n',
  '          case "$RUNNING_OLDER" in\n',
  '            0)\n',
  '              if [ "$ALLOW_ROLLBACK" = "YES" ]; then\n',
  '                echo "::warning::ROLLBACK: ${INCOMING_SHA} is an ancestor of the running" \\\n',
  '                     "${RUNNING_SHA}. Proceeding because allow_rollback=YES."\n',
  '                exit 0\n',
  '              fi\n',
  '              echo "::error::REFUSING A SILENT ROLLBACK."\n',
  '              echo "::error::Production runs ${RUNNING_SHA}. This run would deploy ${INCOMING_SHA}," \\\n',
  '                   "which is an ANCESTOR of it -- every change between the two would be reverted."\n',
  '              echo "::error::If that is what you want, dispatch again with allow_rollback=YES."\n',
  '              echo "::error::If it is not, this is probably a stale dispatch that has been sitting" \\\n',
  '                   "at the approval gate while newer work shipped. Cancel it."\n',
  '              exit 1\n',
  '              ;;\n',
  '            1) ;;\n',
  '            *)\n',
  '              echo "::error::git could not say whether ${INCOMING_SHA} is older than ${RUNNING_SHA} (exit ${RUNNING_OLDER}). Refusing."\n',
  '              exit 1\n',
  '              ;;\n',
  '          esac\n',
].join('');
const SHADOW_QUEUE = 'Refuse To Deploy While SHADOW Jobs Are Waiting';
/** Lane DBT's probe: one per job, before that job's first database contact. */
const PROBE_LINE = '          AZURE_POSTGRES_CONNECTION_STRING="$CONN" node "$GITHUB_WORKSPACE/scripts/db-reachability-probe.mjs"\n';
const MASK_LINE = '          echo "::add-mask::$CONN"\n';
const SHADOW_QUEUE_EARLY = 'Refuse To Migrate While SHADOW Jobs Are Waiting';

/**
 * Every copied step and exactly how it may differ from its source.
 *
 * The differences are of five kinds and no others: the digest comes from the
 * staging job instead of a dispatch input; the SHA is the run's own instead of
 * a dispatch input; three messages that told the operator to go and run
 * another workflow now say what is true of a run that did the work itself;
 * the database reachability probe (lane DBT) sits only in the FIRST database
 * step of each job, which is not the same step here as in the source
 * workflows; and the fixed_after_go_back input, which this workflow does not
 * have, is empty (lane GOBACK-1, PR a).
 */
const COPIES: Copy[] = [
  fromStaging('Checkout Source Code'),
  fromStaging('Authenticate via Azure OIDC'),
  fromStaging('Set up Node For The Schema Check'),
  fromStaging('Install Locked Dependencies'),
  fromStaging('Verify Staging Schema Matches This Commit', [
    ['Run apply-migrations against staging first.', 'The migrations this run just applied did not produce them.'],
    [PROBE_LINE, ''],
  ]),
  fromStaging('Set up Docker Buildx'),
  fromStaging('Log in to Azure Container Registry'),
  fromStaging('Build and Push Container Image to ACR'),
  fromStaging('Capture Staging Image Digest'),
  fromStaging('Upload Staging Digest Artifact'),
  fromStaging('Validate Staging AI Configuration'),
  fromStaging('Put The Startup Check On The Serving Version'),
  fromStaging('Deploy to Azure Container App', [[STAGING_DIGEST_FROM_BUILD, STAGING_DIGEST_IN_JOB]]),
  fromStaging('Verify Staging AI Secret Reference'),
  fromStaging('Wait For New Revision To Take Traffic'),
  fromStaging('Verify The Startup Check On The New Version'),
  fromStaging('Resolve Staging API Base URL'),
  // HEALTH-1 (a): one real GET of the new staging version's /login (no cookie, no redirect followed) must answer exactly 200; copied byte for byte from deploy-staging.
  fromStaging('Check Login Answers Exactly 200 With No Redirect'),
  fromStaging('Resolve Staging Database Connection For Gate'),
  fromStaging('Resolve Staging Default Organization For Gate'),
  fromStaging('Mint Ephemeral Gate Athlete PIN'),
  fromStaging('Provision Gate Fixture Accounts'),
  fromStaging('Run SHADOW E2E Gate'),
  fromStaging('Guardian Contact Runtime Probe'),
  fromStaging('Runtime Verification Ledger'),
  fromStaging('Deactivate Gate Athlete Fixture'),
  fromStaging('Report Release Digest Last', [[STAGING_DIGEST_FROM_BUILD, STAGING_DIGEST_IN_JOB]]),

  fromProduction('Checkout Source Code'),
  fromProduction('Resolve Production Resource Group'),
  fromProduction('Authenticate via Azure OIDC'),
  fromProduction('Set up Node For The Schema Check'),
  fromProduction('Install Locked Dependencies'),
  fromProduction('Verify release digest exists in ACR and was built from this commit', [
    [DIGEST_INPUT, DIGEST_OUTPUT],
    [SHA_INPUT, FROZEN_SHA],
    [
      "Most likely the SHA and the digest came from different staging runs. Take both from the SAME deploy-staging run: confirm_sha is that run's head, release_digest is the value its 'Report Release Digest Last' step printed.",
      'The staging job of this run pushed that digest tagged with this commit, so the tag has been moved or removed since. Do not approve a re-dispatch until that is explained.',
    ],
  ]),
  // Lane GOBACK-1, PR a: this workflow has no fixed_after_go_back input, so
  // the go-back refusal here always refuses and points to deploy-production.
  // Lane GOBACK-1, PR c1 (OVERWATCH 7750522400 on #2805, review ROUND-55 55-N1):
  // here a git error in the last ancestry check refuses instead of reading as
  // "not older". deploy-production gets the same change in PR c2, which then
  // drops this substitution.
  fromProduction('Refuse a Rollback Nobody Asked For', [
    [SHA_INPUT, FROZEN_SHA],
    [DIGEST_INPUT, DIGEST_OUTPUT],
    ['FIXED_AFTER_GO_BACK: ${{ inputs.fixed_after_go_back }}', "FIXED_AFTER_GO_BACK: ''"],
    [RUNNING_ANCESTRY_SOURCE, RUNNING_ANCESTRY_HERE],
  ]),
  fromProduction('Validate Production AI Configuration'),
  {
    job: 'production',
    name: SHADOW_QUEUE_EARLY,
    source: 'deploy-production.yml',
    sourceName: SHADOW_QUEUE,
    substitutions: [
      [`      - name: ${SHADOW_QUEUE}`, `      - name: ${SHADOW_QUEUE_EARLY}`],
      [MASK_LINE, MASK_LINE + PROBE_LINE],
    ],
  },
  fromProduction('Verify Production Schema Matches This Commit', [
    [
      'Run apply-migrations against production first. migrations_complete=CONFIRMED was not true.',
      'The migrations this run just applied did not produce them. Production schema may now be AHEAD of the running app.',
    ],
    [PROBE_LINE, ''],
  ]),
  fromProduction(SHADOW_QUEUE),
  fromProduction('Put The Startup Check On The Serving Version'),
  fromProduction('Deploy Tested Digest to Azure Container App (Production)', [
    [DIGEST_INPUT, DIGEST_OUTPUT],
    [SHA_INPUT, FROZEN_SHA],
  ]),
  fromProduction('Wait For Promoted Revision To Take Traffic', [[DIGEST_INPUT, DIGEST_OUTPUT]]),
  fromProduction('Verify The Startup Check On The New Version'),
  fromProduction('Resolve Production Base URL'),
  fromProduction('Pilot API Smoke Checks'),
];

/** Steps written for this workflow, with no source to be held equal to. */
const OWN: Record<'staging' | 'production', string[]> = {
  staging: [
    'Refuse A Re-Run, A Wrong Ref Or A Wrong Commit',
    'Verify The Checkout Is The Frozen Commit',
    'Apply Staging Migrations',
    'Refuse Promotion While The Gate Athlete Fixture May Be Live',
    'Say Whether The Staging Gate Ran',
  ],
  production: [
    'Refuse A Re-Run, A Wrong Ref Or A Wrong Commit',
    'Verify The Staged Digest Was Handed On',
    'Verify The Checkout Is The Frozen Commit',
    'Apply Production Migrations',
    'Report What Production Now Runs',
  ],
};

/**
 * Source steps deliberately NOT copied, and what stands in for each.
 *
 * A step added to either source job that is neither copied nor listed here
 * fails the coverage test below. That is the point: a new safeguard on the
 * three-workflow path must be mirrored on this one, or left out on purpose.
 */
const OMITTED: Record<SourceFile, Record<string, string>> = {
  'deploy-staging.yml': {
    'Verify Exact Tested SHA And Schema Gate':
      'Replaced by "Refuse A Re-Run, A Wrong Ref Or A Wrong Commit" plus the checkout check. Its '
      + 'schema_migrations_complete attestation has no counterpart: this run applies the migrations itself.',
    'Install Web Dependencies For Gate':
      'A second `npm ci` in the same job. "Install Locked Dependencies" has already run and nothing '
      + 'between the two removes the install.',
    'Check The Built Digest Reached This Job':
      'deploy-staging hands the digest from its build job to its deploy job and checks it on arrival. Here '
      + 'build and deploy are one job; the production job checks the handed-on digest in "Verify The Staged Digest Was Handed On".',
    'Set up Node For The Gate':
      'deploy-staging needs it because its gate runs in a job of its own (lane RUNNER-1). Here the gate '
      + 'runs in the staging job, after "Set up Node For The Schema Check", so node is already set up.',
    'Check The Database Is Reachable From This Runner':
      'deploy-staging needs it because its gate runs in a job of its own (lane RUNNER-1), and each job probes '
      + 'after its first fetch of the connection string. Here the gate runs in the staging job, whose first fetch '
      + '(the schema check) is already probed on the same runner.',
    'Report Gate Athlete Fixture Still Live':
      'Replaced by "Refuse Promotion While The Gate Athlete Fixture May Be Live", which fails the job '
      + 'instead of reporting, so production is never offered while a gate credential may be live.',
  },
  'deploy-production.yml': {
    // Lane GOBACK-1, PR c1 (OVERWATCH GO 7749264932, point 9).
    'Refuse A Go-Back Until It Can Be Carried Out':
      'deploy-production refuses allow_rollback=YES here until GOBACK-1 PR c2. This workflow never goes back: '
      + '"Refuse A Re-Run, A Wrong Ref Or A Wrong Commit" refuses YES as the first step of both jobs.',
  },
};

/**
 * Source jobs whose steps are not copied step for step, because one step of
 * this workflow stands in for several of theirs. Each of their steps is named
 * with what replaces it, for the same reason OMITTED exists: a check ADDED to
 * deploy-production's `guard` job, or to apply-migrations, fails this suite
 * until someone decides whether this workflow needs it too.
 */
const GO_BACK_ONLY = 'A go-back step: it runs only with allow_rollback=YES. This workflow never goes back: '
  + '"Refuse A Re-Run, A Wrong Ref Or A Wrong Commit" refuses YES as the first step of both jobs (lane GOBACK-1, PR c1).';

const REPLACED: Record<string, { file: string; job: string; steps: Record<string, string> }> = {
  'deploy-production.yml guard': {
    file: 'deploy-production.yml',
    job: 'guard',
    steps: {
      'Verify running from main': 'The ref check in "Refuse A Re-Run, A Wrong Ref Or A Wrong Commit", first step of both jobs.',
      'Verify supplied SHA matches the checked-out commit':
        'The empty and mismatch checks on confirm_sha in the same step, plus "Verify The Checkout Is The Frozen Commit".',
      'Verify migration confirmation':
        'No counterpart, on purpose: there is no attestation. The run applies the migrations and the schema check verifies them.',
      'Verify supplied release digest format':
        '"Verify The Staged Digest Was Handed On", the same sha256 pattern applied to the staging job output.',
      'Verify Reviewed Schema Files Come Only With A Go-Back':
        'No counterpart: this workflow has no reviewed_schema_files input, and it refuses allow_rollback=YES '
        + 'in "Refuse A Re-Run, A Wrong Ref Or A Wrong Commit" (lane GOBACK-1, PR c1).',
      'Checkout Source Code For A Go-Back': GO_BACK_ONLY,
      'Set up Node For A Go-Back': GO_BACK_ONLY,
      'Check The Older Commit Was Released For A Go-Back': GO_BACK_ONLY,
      'Install Locked Dependencies For A Go-Back': GO_BACK_ONLY,
      'Compare The Two Database Trees For A Go-Back': GO_BACK_ONLY,
      'Keep The Older Commit Catalog For The Production Job': GO_BACK_ONLY,
    },
  },
  'apply-migrations.yml apply': {
    file: 'apply-migrations.yml',
    job: 'apply',
    steps: {
      'Confirm The Operator Named The Intended Target':
        'confirm_production must be retyped as "production"; staging is not a choice, it is always the first half.',
      'Resolve Target Resource Group':
        'Production: the copied "Resolve Production Resource Group". Staging: the job-level literal, as in deploy-staging.yml.',
      'Checkout Source Code': 'Copied from the deploy workflow of each job.',
      'Set up Node': 'Copied from the deploy workflow of each job ("Set up Node For The Schema Check").',
      'Install Locked Dependencies': 'Copied from the deploy workflow of each job.',
      'Authenticate via Azure OIDC': 'Copied from the deploy workflow of each job.',
      'Resolve Database Connection':
        'Inside "Apply <Environment> Migrations", where the connection string stays in the step. The repository-variable '
        + 'override of the expected host and database is NOT carried: the expected target is always derived.',
      'Check The Database Is Reachable From This Runner':
        "The same db-reachability probe, as the first command after the mask in each job's first database step: "
        + '"Apply Staging Migrations" and "Refuse To Migrate While SHADOW Jobs Are Waiting" (lane DBT).',
      'Apply Migration':
        '"Apply <Environment> Migrations": the `all` arm only, with the list read through migration-apply-order.mjs.',
      'Record What Ran': '"Report What Production Now Runs" for production; the staging job has no counterpart.',
    },
  },
};

/**
 * Everything in the workflow that is NOT a copied step, by SHA-256.
 *
 * The copied steps are held to their sources. That leaves the parts written
 * for this workflow -- its triggers and permissions, each job's header, and
 * the steps of its own -- and a list of properties cannot enumerate every way
 * those could be weakened: `exit 0` at the top of the re-run guard, `|| true`
 * in the migration loop, `continue-on-error` on the digest check,
 * `defaults.run.shell` dropping `-e`, a self-hosted runner. An adversarial
 * review found fourteen such edits the property tests did not see.
 *
 * So those parts are frozen. ANY change to one fails here, by name. That is
 * not a claim the frozen text is right -- the property tests and the mutation
 * proofs in the pull request argue that. It is a tripwire: you changed a part
 * of the production release path that nothing else holds still, so re-read it,
 * re-run the mutation proofs, and update the digest in the same change.
 * The failure message prints the new value.
 */
const FROZEN: Record<string, string> = {
  'workflow preamble (name, on, permissions, concurrency)': 'f56fa7c13e140f2af49cf8ebfb63926b89db6d14cd558451d34ac384c56319a4',
  'staging job header': 'd5cf0f313b7ddb1a336c1769d41752f48ff9e654120b2b60f51c7cc07bd8902f',
  // Lane RUNNER-1, PR b3 (RUNNER1_PLAN_B.md, Q2 A): was 7ac9185a...; the only
  // change is `needs: [staging, launch]` and `runs-on` from the launch output.
  'production job header': '9c52154692d0804ce9bd3e828ef9e64ad5f9651c605cee1b0e746a9ab54d566a',
  // Lane GOBACK-1, PR c1: was 36c36599...; refuses allow_rollback=YES first, nothing else changed.
  'staging: Refuse A Re-Run, A Wrong Ref Or A Wrong Commit': '1c1e4aad05eb712ef61d073fb97aaf155b15c9d01dec389f0d3e3401156a70f0',
  'staging: Verify The Checkout Is The Frozen Commit': '7d97d51267ee66fb7109f05a7c20457250d0ca82647ca3b315e617b564b5d7a8',
  'staging: Apply Staging Migrations': '3659ad062ce43c6ef9721dc50723dc2cddf5021dcee1275c14a1517975f0b9ed',
  'staging: Refuse Promotion While The Gate Athlete Fixture May Be Live': 'ab309b7c837d4badb5b0a7f6712a883d31eaa75c1b072b2d490b523a623da070',
  'staging: Say Whether The Staging Gate Ran': '4772b8f04643af15e6f7e2b6223277d98d792efd4edeb4427273dfa257b76afc',
  // Lane GOBACK-1, PR c1: was 36c36599...; refuses allow_rollback=YES first, nothing else changed.
  'production: Refuse A Re-Run, A Wrong Ref Or A Wrong Commit': '1c1e4aad05eb712ef61d073fb97aaf155b15c9d01dec389f0d3e3401156a70f0',
  'production: Verify The Staged Digest Was Handed On': 'be2771b43627ff52c12b39f1da879377162e582852816d7f12ad8550751c0caf',
  'production: Verify The Checkout Is The Frozen Commit': '7d97d51267ee66fb7109f05a7c20457250d0ca82647ca3b315e617b564b5d7a8',
  'production: Apply Production Migrations': '09d034ab01c0a7d64cc0e670b73c6d19bf6758e6c56f5dc6581c8466aa52a519',
  // HEALTH-1 PR 2: was 4d497618...; adds the startup-check step's outcome (env, one line, one branch ahead of the deploy branch, saying the schema may be ahead because migrations ran earlier in the same run).
  'production: Report What Production Now Runs': 'a1adc4168cabff70f7151e296291ca6332233e429cf3fe8a46e0254725e09451',
};

const GUARD = 'Refuse A Re-Run, A Wrong Ref Or A Wrong Commit';

describe('release-one-approval: nothing sits outside a named, accounted-for step', () => {
  const stepRegion = (job: string): string[] => {
    const lines = jobText(release, job).split('\n');
    return lines.slice(lines.indexOf('    steps:') + 1);
  };

  test('the top-level keys are the five expected, and jobs is the last', () => {
    expect(codeLines(release).filter((line) => /^\S/.test(line)))
      .toEqual(['name: release-one-approval', 'on:', 'permissions:', 'concurrency:', 'jobs:']);
  });

  // Lane RUNNER-1, PR b3: `launch` follows production. It reaches no database,
  // declares no environment and is held by dbJobRunnerRouting.test.ts.
  test('the production job runs to the launch job, and the launch job to the end of the file', () => {
    // Otherwise something follows them that no test reads.
    const jobs = release.slice(release.indexOf('\njobs:\n') + 1);
    expect(jobs).toBe(`jobs:\n${jobText(release, 'staging')}\n${jobText(release, 'production')}\n${jobText(release, 'launch')}`);
  });

  test.each(['staging', 'production'])('every step of the %s job has a name, and the first line is one', (job) => {
    const region = stepRegion(job);
    // A step is found by its `- name:` line. One written `- run:` or
    // `- uses:` has no such line: ahead of the first named step it belongs to
    // nothing, and after one it folds into that step's text.
    const firstCode = region.find((line) => line.trim() !== '' && !/^\s*#/.test(line));
    expect(firstCode).toMatch(/^ {6}- name: \S/);

    const items = codeLines(region.join('\n')).filter((line) => /^ {0,7}- /.test(line));
    expect(items.filter((line) => !/^ {6}- name: \S/.test(line))).toEqual([]);

    // And nothing in the region is shallower than a step.
    expect(codeLines(region.join('\n')).filter((line) => line.trim() !== '' && !/^ {6}/.test(line))).toEqual([]);
  });

  test('the app is updated exactly twice in the whole file, once per copied deploy step', () => {
    // The environment inventory, token budget and provider timeout tests each
    // insist on ONE assignment block per deploy workflow. Step parity holds
    // this file's two blocks equal to those. This holds that there is no
    // third: a second update anywhere would deploy values nothing inventoried.
    const code = codeLines(release);
    expect(code.filter((line) => /containerapp\s+update/.test(line))).toHaveLength(2);
    expect(code.filter((line) => /--set-env-vars/.test(line))).toHaveLength(2);
    expect(code.filter((line) => /--(replace|remove)-env-vars|containerapp\s+(secret\s+set|revision\s+(copy|set-mode|activate|deactivate)|ingress)/.test(line)))
      .toEqual([]);

    for (const [steps, name] of [
      [staging, 'Deploy to Azure Container App'],
      [production, 'Deploy Tested Digest to Azure Container App (Production)'],
    ] as const) {
      const text = codeLines(step(steps, name).text).join('\n');
      expect(text.match(/containerapp\s+update/g)).toHaveLength(1);
      expect(text.match(/--set-env-vars/g)).toHaveLength(1);
    }
  });

  test('every part that is not a copied step is frozen', () => {
    const preamble = release.slice(release.indexOf('\nname: ') + 1, release.indexOf('\njobs:\n') + 1);
    const header = (job: string): string => {
      const lines = jobText(release, job).split('\n');
      return lines.slice(0, lines.indexOf('    steps:') + 1).join('\n');
    };

    const actual: Record<string, string> = {
      'workflow preamble (name, on, permissions, concurrency)': sha256(preamble),
      'staging job header': sha256(header('staging')),
      'production job header': sha256(header('production')),
    };
    for (const name of OWN.staging) actual[`staging: ${name}`] = sha256(step(staging, name).text);
    for (const name of OWN.production) actual[`production: ${name}`] = sha256(step(production, name).text);

    expect(actual).toEqual(FROZEN);
  });

  test.each(Object.entries(REPLACED))(
    'every step of %s is named with what stands in for it',
    (_label, { file, job, steps }) => {
      const names = stepsOf(jobText(readWorkflow(file), job)).map((candidate) => candidate.name);
      expect(names.length).toBeGreaterThan(3);
      expect(names.filter((name) => !(name in steps))).toEqual([]);
      expect(Object.keys(steps).filter((name) => !names.includes(name))).toEqual([]);
      expect(Object.entries(steps).filter(([, reason]) => reason.trim().length < 40).map(([name]) => name))
        .toEqual([]);
    },
  );
});

describe('release-one-approval: one run, two jobs, one production approval', () => {
  test('deploy-staging: the steps its split repeats are byte-equal to their first copy, and none other repeats', () => {
    const repeated = [...new Set(stagingSourceAll.map((candidate) => candidate.name)
      .filter((name, index, names) => names.indexOf(name) !== index))].sort();
    expect(repeated).toEqual([...STAGING_REPEATED].sort());
    for (const name of STAGING_REPEATED) {
      const copies = stagingSourceAll.filter((candidate) => candidate.name === name).map((candidate) => candidate.text);
      expect({ name, distinct: new Set(copies).size }).toEqual({ name, distinct: 1 });
    }
  });

  test('the workflow was read and its steps were found (guard against a vacuous suite)', () => {
    expect(staging.length).toBeGreaterThan(20);
    expect(production.length).toBeGreaterThan(15);
    expect(sourceSteps['deploy-staging.yml'].length).toBeGreaterThan(20);
    expect(sourceSteps['deploy-production.yml'].length).toBeGreaterThan(10);
  });

  test('it runs only when dispatched', () => {
    const on = codeLines(release.slice(release.indexOf('\non:\n'), release.indexOf('\npermissions:\n')));
    expect(on.filter((line) => /^ {2}\S/.test(line))).toEqual(['  workflow_dispatch:']);
  });

  test('there are exactly three jobs, staging, production and the launch that names production\'s runner', () => {
    const jobs = release.slice(release.indexOf('\njobs:\n'));
    expect(codeLines(jobs).filter((line) => /^ {2}\S/.test(line))).toEqual(['  staging:', '  production:', '  launch:']);
  });

  test('exactly one job names the production environment, and it is a literal', () => {
    // GitHub asks for a review at every job that names a protected
    // environment. Two of them is two clicks; none is no gate at all. An
    // expression here could resolve to anything.
    const environments = codeLines(release).filter((line) => /^\s*environment\s*:/.test(line));
    expect(environments).toEqual(['    environment: staging', '    environment: production']);
    expect(jobHeader('staging')).toContain('    environment: staging');
    expect(jobHeader('production')).toContain('    environment: production');
  });

  test('production waits on staging and cannot be made to run without it', () => {
    const header = jobHeader('production');
    // Lane RUNNER-1, PR b3: and on `launch`, which itself waits on staging.
    expect(header).toContain('    needs: [staging, launch]');
    expect(jobHeader('launch')).toContain('    needs: staging');
    // `if: always()` on the job would run it after a FAILED staging job.
    expect(header.filter((line) => /^\s*if\s*:/.test(line))).toEqual([]);
    expect(header.filter((line) => /continue-on-error/.test(line))).toEqual([]);
    expect(jobHeader('staging').filter((line) => /continue-on-error/.test(line))).toEqual([]);
  });

  test('the dispatch inputs are the four ruled, with no digest and no migration attestation', () => {
    const inputs = release.slice(release.indexOf('    inputs:\n'), release.indexOf('\npermissions:\n'));
    expect(codeLines(inputs).filter((line) => /^ {6}\S/.test(line))).toEqual([
      '      confirm_sha:',
      '      confirm_production:',
      '      allow_rollback:',
      '      enable_shadow_gate:',
    ]);

    // The copied "Report Release Digest Last" step still prints the words
    // "deploy-production release_digest" in a log line, which is true of the
    // image it names. What must not exist is the INPUT, or any read of it.
    const code = codeLines(release).join('\n');
    expect(code).not.toMatch(/^\s+release_digest\s*:/m);
    expect(code).not.toMatch(/inputs\.release_digest/);
    expect(code).not.toMatch(/migrations_complete/);
    expect(code).not.toMatch(/NOT_CONFIRMED/);
  });

  test('dispatch inputs reach the shell through env bindings, never by interpolation', () => {
    // `${{ }}` inside a run block is substituted before the shell parses it,
    // so free text there is a command. An input may appear only as the whole
    // value of an env binding, or as the enable_shadow_gate step condition.
    const offenders = codeLines(release)
      .filter((line) => /\binputs\./.test(line))
      .filter((line) => !/^ {10}[A-Z_]+: \$\{\{ inputs\.[a-z_]+ \}\}$/.test(line))
      .filter((line) => !/^ {8}if: (always\(\) && )?inputs\.enable_shadow_gate$/.test(line));
    expect(offenders).toEqual([]);
  });
});

describe('release-one-approval: a re-run changes nothing', () => {
  test.each([['staging', staging], ['production', production]] as const)(
    'the first step of the %s job refuses any attempt after the first',
    (_job, steps) => {
      expect(steps[0].name).toBe(GUARD);
      const guard = steps[0].text;
      expect(guard).toMatch(/RUN_ATTEMPT: \$\{\{ github\.run_attempt \}\}/);
      expect(guard).toMatch(/if \[ "\$RUN_ATTEMPT" != "1" \]; then\n\s+echo "::error::[^\n]*\n\s+exit 1\n/);
      expect(guard).not.toMatch(/continue-on-error/);
      expect(guard).not.toMatch(/^ {8}if:/m);
    },
  );

  test('the same guard, byte for byte, opens both jobs', () => {
    // A re-run of the production job alone reuses the earlier attempt's staging
    // output and approval context. The guard has to be on that job too, and a
    // weaker copy there is the one that matters.
    expect(production[0].text).toBe(staging[0].text);
  });

  test('the guard also holds the ref, the commit and the retyped target', () => {
    const guard = staging[0].text;
    expect(guard).toMatch(/if \[ "\$REF" != "refs\/heads\/main" \]/);
    expect(guard).toMatch(/REF: \$\{\{ github\.ref \}\}/);
    expect(guard).toMatch(/HEAD_SHA: \$\{\{ github\.sha \}\}/);
    expect(guard).toMatch(/if \[ -z "\$CONFIRM_SHA" \]/);
    expect(guard).toMatch(/if \[ "\$CONFIRM_SHA" != "\$HEAD_SHA" \]/);
    expect(guard).toMatch(/if \[ "\$CONFIRM_PRODUCTION" != "production" \]/);
    expect(guard.match(/^\s+exit 1$/gm)).toHaveLength(6);
  });

  test('the guard refuses allow_rollback=YES before anything else: this workflow never goes back (GOBACK-1)', () => {
    const guard = staging[0].text;
    expect(guard).toMatch(/ALLOW_ROLLBACK: \$\{\{ inputs\.allow_rollback \}\}/);
    const body = guard.slice(guard.indexOf('run: |'));
    expect(body.split('\n').filter((l) => /^\s+if /.test(l))[0])
      .toBe('          if [ "$ALLOW_ROLLBACK" = "YES" ]; then');
    expect(body).toMatch(/if \[ "\$ALLOW_ROLLBACK" = "YES" \]; then\n\s+echo "::error::release-one-approval cannot go back[^\n]*\n\s+exit 1\n/);
  });
});

describe('release-one-approval: concurrency', () => {
  const topLevel = (workflow: string): string[] => {
    const lines = workflow.split('\n');
    const start = lines.indexOf('concurrency:');
    if (start === -1) throw new Error('no top-level concurrency block');
    const body: string[] = [];
    for (const line of lines.slice(start + 1)) {
      if (line.trim() !== '' && !/^\s/.test(line)) break;
      if (line.trim() !== '' && !/^\s*#/.test(line)) body.push(line);
    }
    return body;
  };
  const jobConcurrency = (job: string): string[] => {
    const header = jobHeader(job);
    const start = header.indexOf('    concurrency:');
    if (start === -1) throw new Error(`job ${job} has no concurrency block`);
    // The whole block: every line nested under the key, however many.
    const block: string[] = [];
    for (const line of header.slice(start + 1)) {
      if (!/^ {6}\S/.test(line)) break;
      block.push(line);
    }
    return block;
  };
  const deployGroup = (file: SourceFile): string => {
    const group = topLevel(SOURCES[file]).find((line) => /^ {2}group: /.test(line));
    if (!group) throw new Error(`${file}: no group`);
    return group.replace(/^ {2}group: /, '');
  };

  test('one whole-run group, so a second release cannot start staging while the first waits', () => {
    // `queue: max`: a third release dispatched while one runs and one waits
    // queues behind them; by default it would cancel the one waiting.
    expect(topLevel(release)).toEqual([
      '  group: release-one-approval',
      '  cancel-in-progress: false',
      '  queue: max',
    ]);
  });

  test('each job holds the deploy group of its environment, queueing like every other member', () => {
    // Read from the deploy workflows, so a renamed group there fails here.
    // `queue: max` is a property of a group only while every member carries
    // it, and these two jobs are members: releaseConcurrencyContract.test.ts
    // holds apply-migrations and the two deploy workflows to the same three
    // keys.
    expect(jobConcurrency('staging')).toEqual([
      `      group: ${deployGroup('deploy-staging.yml')}`,
      '      cancel-in-progress: false',
      '      queue: max',
    ]);
    expect(jobConcurrency('production')).toEqual([
      `      group: ${deployGroup('deploy-production.yml')}`,
      '      cancel-in-progress: false',
      '      queue: max',
    ]);
  });

  test('the deploy workflows it shares groups with carry the same queue setting', () => {
    for (const file of Object.keys(SOURCES) as SourceFile[]) {
      expect({ file, block: topLevel(SOURCES[file]).slice(1) })
        .toEqual({ file, block: ['  cancel-in-progress: false', '  queue: max'] });
    }
  });

  test('nothing in the file cancels a run in progress, and every group queues', () => {
    const code = codeLines(release);
    expect(code.filter((line) => /cancel-in-progress/.test(line)))
      .toEqual(['  cancel-in-progress: false', '      cancel-in-progress: false', '      cancel-in-progress: false']);
    expect(code.filter((line) => /^\s*queue\s*:/.test(line)))
      .toEqual(['  queue: max', '      queue: max', '      queue: max']);
    expect(code.filter((line) => /^\s*concurrency\s*:/.test(line)))
      .toEqual(['concurrency:', '    concurrency:', '    concurrency:']);
  });
});

describe('release-one-approval: staging builds once and hands the digest on', () => {
  test('the staging job runs in the ruled order', () => {
    const order = [
      GUARD,
      'Checkout Source Code',
      'Verify The Checkout Is The Frozen Commit',
      'Authenticate via Azure OIDC',
      'Apply Staging Migrations',
      'Verify Staging Schema Matches This Commit',
      'Build and Push Container Image to ACR',
      'Capture Staging Image Digest',
      'Validate Staging AI Configuration',
      'Deploy to Azure Container App',
      'Wait For New Revision To Take Traffic',
      'Run SHADOW E2E Gate',
      'Guardian Contact Runtime Probe',
      'Runtime Verification Ledger',
      'Deactivate Gate Athlete Fixture',
      'Refuse Promotion While The Gate Athlete Fixture May Be Live',
    ];
    const positions = order.map((name) => at(staging, name));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(new Set(positions).size).toBe(order.length);
  });

  test('staging is the only half that builds, it builds once, and the tag is the commit', () => {
    const build = step(staging, 'Build and Push Container Image to ACR').text;
    expect(build).toMatch(/^ {8}id: build-image$/m);
    expect(build).toMatch(/tags: \$\{\{ env\.ACR_LOGIN_SERVER \}\}\/ppbf-frontend:\$\{\{ github\.sha \}\}/);
    expect(codeLines(release).filter((line) => /docker\/build-push-action/.test(line))).toHaveLength(1);

    const productionCode = codeLines(jobText(release, 'production')).join('\n');
    expect(productionCode).not.toMatch(/docker\/build-push-action|docker\/setup-buildx-action/);
    expect(productionCode).not.toMatch(/\bdocker (build|push|login)\b/);
    expect(productionCode).not.toMatch(/az acr (build|login)/);
  });

  test('the digest leaves the staging job as an output of the build step, not of a log', () => {
    const header = jobHeader('staging');
    const outputsAt = header.indexOf('    outputs:');
    expect(outputsAt).toBeGreaterThan(-1);
    expect(header[outputsAt + 1]).toBe('      digest: ${{ steps.build-image.outputs.digest }}');
  });

  test.each([
    'Resolve Staging Database Connection For Gate',
    'Resolve Staging Default Organization For Gate',
    'Mint Ephemeral Gate Athlete PIN',
    'Provision Gate Fixture Accounts',
    'Run SHADOW E2E Gate',
    'Guardian Contact Runtime Probe',
    'Runtime Verification Ledger',
  ])('the gate step "%s" runs when the gate is enabled', (name) => {
    expect(step(staging, name).text).toMatch(/^ {8}if: inputs\.enable_shadow_gate$/m);
  });

  test('the gate is on unless the operator turns it off', () => {
    const input = release.slice(release.indexOf('      enable_shadow_gate:'), release.indexOf('\npermissions:\n'));
    expect(input).toMatch(/^ {8}default: true$/m);
    expect(input).toMatch(/^ {8}type: boolean$/m);
  });

  test('a gate fixture that could not be deactivated fails the job, so production is never offered', () => {
    const cleanup = step(staging, 'Deactivate Gate Athlete Fixture').text;
    expect(cleanup).toMatch(/^ {8}id: deactivate-gate-athlete$/m);
    expect(cleanup).toMatch(/^ {8}if: always\(\) && inputs\.enable_shadow_gate$/m);

    const refusal = step(staging, 'Refuse Promotion While The Gate Athlete Fixture May Be Live').text;
    // Keyed on that step's own outcome: a continue-on-error step's failure
    // never sets failure(), so nothing else would see it.
    // And only when this run minted a PIN: the cleanup is always(), so after
    // an early refusal it runs with no connection and fails, with no
    // credential anywhere to be live.
    expect(refusal).toMatch(
      /^ {8}if: always\(\) && steps\.mint-gate-pin\.outcome == 'success' && steps\.deactivate-gate-athlete\.outcome == 'failure'$/m,
    );
    expect(step(staging, 'Mint Ephemeral Gate Athlete PIN').text).toMatch(/^ {8}id: mint-gate-pin$/m);
    expect(refusal).not.toMatch(/continue-on-error/);
    // The last thing the script does, unconditionally.
    expect(refusal.trimEnd().split('\n').pop()).toBe('          exit 1');
    // deploy-staging's version of this step exits 0. That one must not come back.
    expect(refusal).not.toMatch(/exit 0/);
    expect(refusal).not.toMatch(/GATE_ATHLETE_PIN/);
    expect(at(staging, 'Refuse Promotion While The Gate Athlete Fixture May Be Live'))
      .toBe(at(staging, 'Deactivate Gate Athlete Fixture') + 1);
  });
});

describe('release-one-approval: production refuses before it writes', () => {
  const MIGRATE = 'Apply Production Migrations';
  const DEPLOY = 'Deploy Tested Digest to Azure Container App (Production)';

  test('the production job runs in the ruled order', () => {
    const order = [
      GUARD,
      'Verify The Staged Digest Was Handed On',
      'Checkout Source Code',
      'Resolve Production Resource Group',
      'Authenticate via Azure OIDC',
      'Verify release digest exists in ACR and was built from this commit',
      'Refuse a Rollback Nobody Asked For',
      'Validate Production AI Configuration',
      SHADOW_QUEUE_EARLY,
      MIGRATE,
      'Verify Production Schema Matches This Commit',
      SHADOW_QUEUE,
      DEPLOY,
      'Wait For Promoted Revision To Take Traffic',
      'Pilot API Smoke Checks',
      'Report What Production Now Runs',
    ];
    const positions = order.map((name) => at(production, name));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(new Set(positions).size).toBe(order.length);
  });

  test('nothing before the migration writes to production', () => {
    const before = production.slice(0, at(production, MIGRATE));
    expect(before.length).toBeGreaterThan(8);
    for (const { name, text } of before) {
      const code = codeLines(text).join('\n');
      expect({ name, writes: /containerapp update|pilot:apply-|npm run seed|psql/.test(code) })
        .toEqual({ name, writes: false });
    }
  });

  test('the SHADOW queue refusal is the step directly before the update', () => {
    // "Nothing is real if anything is waiting" (owner ruling 2026-09-26). The
    // guarantee is worth what the gap between check and update is, so there
    // is no step in it.
    expect(at(production, SHADOW_QUEUE)).toBe(at(production, DEPLOY) - 1);
  });

  test('the image production runs is the staging job output and nothing else', () => {
    const deploy = step(production, DEPLOY).text;
    expect(deploy).toMatch(/^ {10}RELEASE_DIGEST: \$\{\{ needs\.staging\.outputs\.digest \}\}$/m);
    expect(deploy).toMatch(/--image "\$\{ACR_LOGIN_SERVER\}\/ppbf-frontend@\$\{RELEASE_DIGEST\}"/);
    expect(deploy).toMatch(/PPBF_RELEASE_SHA="\$CONFIRM_SHA"/);
    expect(deploy).toMatch(/^ {10}CONFIRM_SHA: \$\{\{ github\.sha \}\}$/m);

    // Every binding of the digest anywhere in the production job is that one
    // expression: no step may be handed a digest from somewhere else.
    const bindings = codeLines(jobText(release, 'production'))
      .filter((line) => /^\s+(RELEASE_DIGEST|INCOMING_DIGEST): /.test(line))
      .map((line) => line.trim().replace(/^[A-Z_]+: /, ''));
    expect(bindings.length).toBeGreaterThanOrEqual(5);
    expect([...new Set(bindings)]).toEqual([DIGEST_OUTPUT]);
  });

  test('the handed-on digest is checked for shape before anything trusts it', () => {
    const check = step(production, 'Verify The Staged Digest Was Handed On').text;
    expect(check).toMatch(/grep -Eq '\^sha256:\[0-9a-f\]\{64\}\$'/);
    expect(check).toMatch(/^\s+exit 1$/m);
    expect(at(production, 'Verify The Staged Digest Was Handed On')).toBe(1);
  });

  test('the resource group is the production secret with no fallback', () => {
    const header = jobHeader('production');
    expect(header).toContain('      RESOURCE_GROUP: ${{ secrets.AZURE_PRODUCTION_RESOURCE_GROUP }}');
    expect(header).toContain('      CONTAINER_APP_NAME: app-ppbf-production');
    expect(header.join('\n')).not.toMatch(/rg-ppbf-enterprise-staging/);
    expect(codeLines(jobText(release, 'production')).join('\n')).not.toMatch(/app-ppbf-staging/);
  });

  test('the final report always runs and says so when the schema may be ahead', () => {
    const report = production[production.length - 1];
    expect(report.name).toBe('Report What Production Now Runs');
    expect(report.text).toMatch(/^ {8}if: always\(\)$/m);
    expect(report.text).toMatch(/MIGRATE_OUTCOME: \$\{\{ steps\.migrate-production\.outcome \}\}/);
    expect(report.text).toMatch(/DEPLOY_OUTCOME: \$\{\{ steps\.deploy-production\.outcome \}\}/);
    expect(report.text).toMatch(/SMOKE_OUTCOME: \$\{\{ steps\.smoke\.outcome \}\}/);
    expect(report.text).toMatch(/This is NOT a production deploy/);
    expect(report.text).toMatch(/schema may be AHEAD of the running app/);
    expect(step(production, MIGRATE).text).toMatch(/^ {8}id: migrate-production$/m);
    expect(step(production, DEPLOY).text).toMatch(/^ {8}id: deploy-production$/m);
    expect(step(production, 'Pilot API Smoke Checks').text).toMatch(/^ {8}id: smoke$/m);
  });

  test('the final report knows the startup-check step: a PATCH that was sent and then stopped is not called "nothing was written"', () => {
    const report = production[production.length - 1].text;
    expect(step(production, 'Put The Startup Check On The Serving Version').text).toMatch(/^ {8}id: startup-check-production$/m);
    expect(report).toMatch(/STARTUP_CHECK_OUTCOME: \$\{\{ steps\.startup-check-production\.outcome \}\}/);
    // Its branch comes before the deploy branch and before the read-only-refusal line.
    const startupBranch = report.indexOf('"$STARTUP_CHECK_OUTCOME" = "failure"');
    expect(startupBranch).toBeGreaterThan(-1);
    expect(startupBranch).toBeLessThan(report.indexOf('"$DEPLOY_OUTCOME" = "failure"'));
    expect(startupBranch).toBeLessThan(report.indexOf('Nothing was written to production'));
    expect(report).toContain('a version of the SAME image with the startup check may have been made');
    expect(report).toContain('compare the latest and the latest ready version');
    // A stop here comes AFTER the migrations ran in the same run, so the schema-ahead warning must not be hidden by this branch.
    expect(report).toContain('Production migrations ran in this run if the migrations line above says success: the database may now be AHEAD of the running app');
  });
});

describe('release-one-approval: migrations come from the one reader', () => {
  const stagingMigrate = step(staging, 'Apply Staging Migrations').text;
  const productionMigrate = step(production, 'Apply Production Migrations').text;

  test('both environments run the same step, differing only in which app is asked', () => {
    // Lane DBT's reachability probe sits in the staging step only: it is the
    // staging job's first database contact, while the production job reaches
    // the database first in "Refuse To Migrate While SHADOW Jobs Are Waiting".
    const asProduction = stagingMigrate
      .replace('Apply Staging Migrations', 'Apply Production Migrations')
      .replace('id: migrate-staging', 'id: migrate-production')
      .replace('--name app-ppbf-staging \\', '--name "$CONTAINER_APP_NAME" \\')
      .replace(PROBE_LINE, '');
    expect(asProduction).toBe(productionMigrate);
    expect(stagingMigrate).toMatch(/--name app-ppbf-staging \\/);
    expect(stagingMigrate.split(PROBE_LINE)).toHaveLength(2);
    expect(productionMigrate).not.toContain('db-reachability-probe');
  });

  test('the order is read from migration-apply-order.mjs and an empty answer is refused', () => {
    const lines = stagingMigrate.split('\n').map((line) => line.trim());
    expect(lines).toContain('set -euo pipefail');

    // An ASSIGNMENT: under `set -e` a refusal by the reader stops the step.
    // `for m in $(node ...)` would discard the status and loop over nothing.
    const read = lines.indexOf('SLUGS="$(node scripts/migration-apply-order.mjs --slugs)"');
    const empty = lines.indexOf('if [ -z "$SLUGS" ]; then');
    const loop = lines.indexOf('for m in $SLUGS; do');
    expect(read).toBeGreaterThan(-1);
    expect(empty).toBeGreaterThan(read);
    expect(loop).toBeGreaterThan(empty);
    expect(lines.slice(empty, loop)).toContain('exit 1');
    expect(lines).toContain('npm run "pilot:apply-$m"');
    expect(stagingMigrate).not.toMatch(/\|\| true|continue-on-error|set \+e/);
  });

  test('the workflow carries no migration list and no second parser of its own', () => {
    const code = codeLines(release);
    expect(code.filter((line) => /\bfor m in\b/.test(line)).map((line) => line.trim()))
      .toEqual(['for m in $SLUGS; do', 'for m in $SLUGS; do']);
    expect(code.filter((line) => /pilot:apply-/.test(line)).map((line) => line.trim()).sort())
      .toEqual([
        'echo "::group::npm run pilot:apply-$m"',
        'echo "::group::npm run pilot:apply-$m"',
        'npm run "pilot:apply-$m"',
        'npm run "pilot:apply-$m"',
      ]);
    expect(code.join('\n')).not.toMatch(/apply-migrations\.yml/);
  });

  test('the connection string stays inside the migration step', () => {
    expect(stagingMigrate).toMatch(/echo "::add-mask::\$CONN"/);
    // Code lines only: the step's own comment names GITHUB_ENV to say it is
    // not used.
    expect(codeLines(stagingMigrate).join('\n')).not.toMatch(/GITHUB_ENV|GITHUB_OUTPUT|GITHUB_STEP_SUMMARY/);
  });

  test('each environment verifies its schema directly after migrating', () => {
    expect(at(staging, 'Verify Staging Schema Matches This Commit'))
      .toBe(at(staging, 'Apply Staging Migrations') + 1);
    expect(at(production, 'Verify Production Schema Matches This Commit'))
      .toBe(at(production, 'Apply Production Migrations') + 1);
  });
});

describe('release-one-approval: every copied step equals its source', () => {
  function expectedFromSource(copy: Copy): string {
    let text = step(sourceSteps[copy.source], copy.sourceName ?? copy.name).text;
    for (const [find, replace] of copy.substitutions ?? []) {
      const parts = text.split(find);
      if (parts.length !== 2) {
        throw new Error(`"${copy.name}": substitution anchor found ${parts.length - 1} times, expected 1: ${find}`);
      }
      text = parts.join(replace);
    }
    return withoutIds(text);
  }

  test.each(COPIES.map((copy) => [copy.job, copy.name, copy] as const))(
    '%s: "%s"',
    (_job, _name, copy) => {
      const steps = copy.job === 'staging' ? staging : production;
      expect(withoutIds(step(steps, copy.name).text)).toBe(expectedFromSource(copy));
    },
  );

  test.each([['staging', staging], ['production', production]] as const)(
    'every step of the %s job is either a declared copy or a declared step of its own',
    (job, steps) => {
      const declared = [
        ...COPIES.filter((copy) => copy.job === job).map((copy) => copy.name),
        ...OWN[job],
      ];
      expect(steps.map((candidate) => candidate.name).sort()).toEqual([...declared].sort());
    },
  );

  test.each(Object.keys(SOURCES) as SourceFile[])(
    'every step of %s is either copied here or omitted for a stated reason',
    (source) => {
      // The direction that catches drift. A safeguard added to the
      // three-workflow path lands in this list as "neither", by name.
      const copied = new Set(
        COPIES.filter((copy) => copy.source === source).map((copy) => copy.sourceName ?? copy.name),
      );
      const neither = sourceSteps[source]
        .map((candidate) => candidate.name)
        .filter((name) => !copied.has(name) && !(name in OMITTED[source]));
      expect(neither).toEqual([]);

      // And no stale entry: an omission that names a step no longer there.
      const names = sourceSteps[source].map((candidate) => candidate.name);
      expect(Object.keys(OMITTED[source]).filter((name) => !names.includes(name))).toEqual([]);
      expect(Object.keys(OMITTED[source]).filter((name) => copied.has(name))).toEqual([]);
    },
  );

  test('every omission states its reason', () => {
    const unreasoned = Object.values(OMITTED)
      .flatMap((entries) => Object.entries(entries))
      .filter(([, reason]) => reason.trim().length < 40)
      .map(([name]) => name);
    expect(unreasoned).toEqual([]);
  });

  test('only id lines are ignored by the comparison, and these are all the ids in the file', () => {
    const added = [...staging, ...production]
      .flatMap(({ name, text }) => text.split('\n').filter((line) => /^ {8}id: /.test(line)).map((line) => `${name} | ${line.trim()}`))
      .sort();
    expect(added).toEqual([
      'Apply Production Migrations | id: migrate-production',
      'Apply Staging Migrations | id: migrate-staging',
      'Build and Push Container Image to ACR | id: build-image',
      'Deactivate Gate Athlete Fixture | id: deactivate-gate-athlete',
      'Deploy Tested Digest to Azure Container App (Production) | id: deploy-production',
      'Mint Ephemeral Gate Athlete PIN | id: mint-gate-pin',
      'Pilot API Smoke Checks | id: smoke',
      'Put The Startup Check On The Serving Version | id: startup-check-production',
    ]);
  });
});

describe('release-one-approval: every run block is parseable shell', () => {
  /** Every `run: |` block, dedented, as in migrationDispatchCoverage.test.ts. */
  function shellSteps(): { line: number; script: string }[] {
    const lines = release.split('\n');
    const found: { line: number; script: string }[] = [];
    lines.forEach((line, index) => {
      // The one-line form too: `run: npm ci` is shell like any other.
      const inline = /^\s+run: (?!\|)(\S.*)$/.exec(line);
      if (inline) {
        found.push({ line: index + 1, script: inline[1] });
        return;
      }
      if (!/\brun: \|\s*$/.test(line)) return;
      const openIndent = line.length - line.trimStart().length;
      const body: string[] = [];
      for (const candidate of lines.slice(index + 1)) {
        if (candidate.trim() === '') {
          body.push('');
          continue;
        }
        if (candidate.length - candidate.trimStart().length <= openIndent) break;
        body.push(candidate);
      }
      const bodyIndent = Math.min(
        ...body.filter((l) => l.trim() !== '').map((l) => l.length - l.trimStart().length),
      );
      found.push({
        line: index + 1,
        script: body.map((l) => (l.trim() === '' ? '' : l.slice(bodyIndent))).join('\n'),
      });
    });
    return found;
  }

  test('bash -n accepts each one', () => {
    const blocks = shellSteps();
    expect(blocks.length).toBeGreaterThan(25);
    for (const { line, script } of blocks) {
      let error = '';
      try {
        execFileSync('bash', ['-n'], { input: script, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (cause) {
        error = String((cause as { stderr?: Buffer }).stderr ?? cause);
      }
      expect(`release-one-approval.yml run block at line ${line}: ${error}`).toBe(
        `release-one-approval.yml run block at line ${line}: `,
      );
    }
  });
});
