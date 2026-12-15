// The general environment-variable inventory guard: every variable a
// deployment actually passes to the PPBF web Container App is represented by
// the local configuration template, or is an explicit, reasoned exclusion.
//
// WHY THIS TEST EXISTS
//
// Three separate incidents in this repository are the same defect: the running
// configuration and the recorded configuration drifted apart while CI stayed
// green, because nothing read the deployment workflows as the source of truth
// about what a running instance is given.
//
//   - PR #81: production deployed PPBF_SHADOW_MAX_COMPLETION_TOKENS=4096 while
//     staging deployed 8192. The existing assertion checked the CODE default,
//     so production degraded on exactly the long-form prompts SHADOW exists to
//     answer, and staging passed. shadowTokenBudget.workflow.test.ts now reads
//     the real workflows.
//   - shadowProviderTimeout.workflow.test.ts records the sibling case: a
//     variable ABSENT from a deployment is not the code default, because
//     `az containerapp update --set-env-vars` updates listed variables and
//     cannot unset a stale value already on the app. Both workflows must
//     therefore state the timeout explicitly.
//   - PR #422: PPBF_APP_ORIGIN existed in application code and in no workflow
//     or template. The magic-link route hides send failures on purpose, so
//     guardians enumerating a roster is impossible -- and so is noticing that
//     no link was ever sent. Every guardian could be told a link was coming
//     while none was.
//
// Those three produced three variable-specific guards. This one covers a class
// rather than an instance -- but exactly ONE class, and the boundary matters
// enough to state before the code:
//
// WHAT THIS TEST COVERS: deployed => template.
//
// It fails when the SET of variables a deployment passes to the app stops being
// represented locally. That is the drift the specific guards cannot see,
// because each only looks at the one variable it was written for.
//
// WHAT THIS TEST DELIBERATELY DOES NOT DO
//
// It does NOT cover the PR #422 direction (application code => deployment or
// template). A new `process.env.PPBF_NEW` read that reaches neither workflow
// nor this template leaves every assertion here green. That gap is real and is
// named rather than implied: the incident is cited above because it is the same
// FAMILY of defect, not because this guard would have caught it.
//
// It is left to its own slice on purpose. A census at the time of writing found
// 14 application-read variables that no deployment sets, and they do not share
// one answer -- the three PAYMENT_* variables are blocked on the owner
// registering a Stripe platform account, PPBF_WALL_DISPLAY_NAMES governs how
// much of a minor's name a public display may print, and several resolve to
// deliberate code defaults that are correct precisely because no deployment
// states them. Asserting over that set needs a per-variable classification
// first; a guard bolted on here would need an exception list longer than the
// rule, which is the shape this file's own DEPLOYMENT_ONLY comment warns about.
//
// It checks NAMES, not VALUES. A name-presence check cannot prove a timeout or
// a token budget is safe, and must never be treated as though it replaces the
// two specialized tests above -- they remain authoritative for the questions
// they answer.
//
// It does not require the template's values to match a deployment's. The three
// postures differ on purpose: a feature gate is off locally, on in staging
// first, and on in production only once staging has proven it. Equal values are
// not the goal. An unexplained difference is the finding.
//
// It does not assert template => deployed either. The template legitimately
// documents local-only configuration that no Container App is given.
//
// WHY IT DOES NOT SHARE A PARSER WITH THE TWO SPECIALIZED TESTS
//
// They match one variable across the whole file; this one must read the
// assignment block itself, so the parsing need is genuinely different rather
// than duplicated. Keeping them independent is also the point: if this block
// parser ever silently stops finding the block, the specialized tests still
// hold their own ground instead of all three going vacuous together. The
// anti-vacuity assertions below exist for the same reason.

import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const WORKFLOW_DIR = path.join(REPO_ROOT, '.github/workflows');
const TEMPLATE_FILE = path.join(REPO_ROOT, '.env.example');

const DEPLOYMENTS: Array<{ environment: string; file: string }> = [
  { environment: 'staging', file: 'deploy-staging.yml' },
  { environment: 'production', file: 'deploy-production.yml' },
];

/**
 * Variables a deployment passes to the app that are deliberately NOT part of
 * the local configuration contract.
 *
 * A growing list here is a finding, not a success condition. Every entry is
 * checked below against two properties that must both hold, so an entry cannot
 * survive on its reason alone:
 *
 *   1. it is actually deployed (a stale exclusion for a variable no deployment
 *      sets is dead text, and dead text is how an exclusion list rots);
 *   2. no non-test application source mentions it (the moment the app reads a
 *      variable, it is application configuration and belongs in the template).
 */
const DEPLOYMENT_ONLY: Record<string, string> = {
  PPBF_RELEASE_SHA:
    'Release provenance stamped BY the deploy from the SHA it just promoted '
    + '(deploy-production.yml: PPBF_RELEASE_SHA="$CONFIRM_SHA"). The application '
    + 'never reads it; the rollback guard reads it back off the app with '
    + '`az containerapp show` to refuse a deploy older than what is running. It '
    + 'is produced by the deployment operation, so a developer has nothing to '
    + 'put in a local file for it. Since lane GOBACK-1 (PR a) staging carries it too, '
    + 'from github.sha, so the go-back test can be practised there.',
  PPBF_RELEASE_RUN:
    'This run\'s own mark, `<run id>-<run attempt>`, stamped by every deploy step '
    + '(lane GOBACK-1, PR a; App Overwatch on #2799). The same release applied a '
    + 'second time makes no new version, so without a value that changes per run '
    + 'the wait after the update read an older, possibly failed one. The waits '
    + 'read it back with `az containerapp revision show`; the application never '
    + 'reads it, and a developer has nothing to put in a local file for it.',
};

interface Assignment {
  name: string;
  value: string;
  line: number;
}

/**
 * The `--set-env-vars` assignments a workflow actually deploys.
 *
 * Anchored on the argument line and read as a block, so the prose above it can
 * never satisfy this test -- both workflows discuss these variables at length
 * in comments, and a comment is not a deployment.
 */
function deployedAssignments(workflowFile: string): Assignment[] {
  const lines = fs.readFileSync(path.join(WORKFLOW_DIR, workflowFile), 'utf8').split('\n');

  const starts = lines
    .map((line, index) => (/^\s*--set-env-vars\s*\\\s*$/.test(line) ? index : -1))
    .filter((index) => index >= 0);

  if (starts.length === 0) {
    throw new Error(`${workflowFile} has no --set-env-vars block`);
  }
  if (starts.length > 1) {
    // Two blocks means two `az containerapp update` calls, and this guard would
    // silently inventory only one of them. Refuse rather than half-check.
    throw new Error(
      `${workflowFile} has ${starts.length} --set-env-vars blocks; this guard reads one, `
      + 'so it would inventory only part of what the app is given',
    );
  }

  const assignments: Assignment[] = [];
  for (let i = starts[0] + 1; i < lines.length; i += 1) {
    const match = /^\s+([A-Z][A-Z0-9_]*)=(.*?)\s*\\?\s*$/.exec(lines[i]);
    if (!match) break;
    assignments.push({ name: match[1], value: match[2], line: i + 1 });
  }

  return assignments;
}

/** Variable names the local template represents, ignoring its prose. */
function templateNames(): string[] {
  return fs
    .readFileSync(TEMPLATE_FILE, 'utf8')
    .split('\n')
    .map((line) => /^([A-Z][A-Z0-9_]*)=/.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => match[1]);
}

/**
 * Non-test source belonging to the running web application, for checking that
 * an exclusion is still unread.
 *
 * Deliberately a DENY list rather than an allow list of runtime directories.
 * The first version of this named `src` and `app` and silently missed
 * `components/` (83 runtime files), `lib/`, and the top-level
 * `instrumentation.ts` -- which is the very file deploy-staging.yml names as
 * the SHADOW worker's entry point. An allow list of runtime roots goes stale
 * the moment someone adds a directory, and it fails SILENTLY, which is the
 * failure mode this whole test file exists to prevent.
 *
 * What is excluded, and why each is not the running application:
 *   node_modules, .next  -- dependencies and build output
 *   e2e                  -- Playwright specs, test code
 *   scripts              -- build/deploy/migration tooling that runs in CI, not
 *                           in the container; such a script may legitimately
 *                           reference a deployment-only variable by name
 *   *.test.ts / .tsx     -- unit tests, which set these variables on purpose
 */
const NON_APPLICATION_DIRS = new Set(['node_modules', '.next', 'e2e', 'scripts']);

function applicationSourceFiles(): string[] {
  const root = path.join(REPO_ROOT, 'apps/web');
  const found: string[] = [];

  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!NON_APPLICATION_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
      } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        found.push(path.join(dir, entry.name));
      }
    }
  };

  if (fs.existsSync(root)) walk(root);
  return found;
}

describe('deployed environment variable inventory', () => {
  const inventory = DEPLOYMENTS.map((deployment) => ({
    ...deployment,
    assignments: deployedAssignments(deployment.file),
  }));
  const template = templateNames();

  // ---------------------------------------------------------------------
  // Anti-vacuity. Every assertion below is "nothing is missing", which an
  // empty parse satisfies perfectly. These three make a broken parser fail
  // loudly instead of reporting a clean bill of health for nothing.
  // ---------------------------------------------------------------------

  test.each(inventory)('$environment deploys a non-empty variable block', ({ assignments }) => {
    expect(assignments.length).toBeGreaterThan(0);
  });

  test.each(inventory)(
    '$environment block is anchored on real assignments, not prose',
    ({ assignments }) => {
      // Both environments give the app its database and its SHADOW key. If
      // these are missing, the block boundary moved and the parse is wrong.
      const names = assignments.map((a) => a.name);
      expect(names).toEqual(expect.arrayContaining(['AZURE_POSTGRES_CONNECTION_STRING', 'AZURE_AI_KEY']));
    },
  );

  test('the local template represents variables at all', () => {
    expect(template.length).toBeGreaterThan(0);
  });

  // ---------------------------------------------------------------------
  // The guard itself.
  // ---------------------------------------------------------------------

  test.each(inventory)('$environment assigns each variable exactly once', ({ environment, assignments }) => {
    // `--set-env-vars` takes the last assignment of a repeated name, so a
    // duplicate makes the deployed value depend on line order. That is
    // ambiguous by construction and is refused rather than resolved -- the
    // same stance shadowTokenBudget.workflow.test.ts takes for its variable.
    const seen = new Map<string, number[]>();
    assignments.forEach(({ name, line }) => {
      seen.set(name, [...(seen.get(name) ?? []), line]);
    });

    const duplicated = [...seen.entries()]
      .filter(([, lines]) => lines.length > 1)
      .map(([name, lines]) => `${environment}: ${name} assigned ${lines.length}x (lines ${lines.join(', ')})`);

    expect(duplicated).toEqual([]);
  });

  test.each(inventory)(
    '$environment deploys nothing the local template has lost',
    ({ environment, assignments }) => {
      const missing = assignments
        .filter(({ name }) => !template.includes(name))
        .filter(({ name }) => !(name in DEPLOYMENT_ONLY))
        .map(({ name, line }) =>
          `${name} is deployed to ${environment} (${DEPLOYMENTS.find((d) => d.environment === environment)?.file}:${line}) `
          + 'but is absent from .env.example. Add it there, or add a reasoned entry to DEPLOYMENT_ONLY.');

      expect(missing).toEqual([]);
    },
  );

  // ---------------------------------------------------------------------
  // The exclusion list has to earn its entries.
  // ---------------------------------------------------------------------

  test('every deployment-only exclusion is actually deployed', () => {
    const deployedNames = new Set(inventory.flatMap(({ assignments }) => assignments.map((a) => a.name)));

    const stale = Object.keys(DEPLOYMENT_ONLY).filter((name) => !deployedNames.has(name));

    expect(stale).toEqual([]);
  });

  test('the application source scan reaches every runtime root', () => {
    // Anti-vacuity for the exclusion check below, and a regression pin. The
    // first version of applicationSourceFiles() named only src/ and app/, so a
    // read from components/ passed the exclusion test green -- the scan was
    // narrower than "application code" and said so nowhere. These four are the
    // roots that were missed or are easiest to miss again; a scan that stops
    // reaching one of them fails here rather than quietly approving.
    const scanned = applicationSourceFiles().map((file) => path.relative(REPO_ROOT, file));

    for (const root of ['apps/web/src/', 'apps/web/app/', 'apps/web/components/', 'apps/web/lib/']) {
      expect({ root, reached: scanned.some((file) => file.startsWith(root)) })
        .toEqual({ root, reached: true });
    }

    // Top-level runtime entry points sit in no directory at all, which is how
    // instrumentation.ts -- the SHADOW worker's entry point -- got missed.
    expect(scanned).toContain('apps/web/instrumentation.ts');
  });

  test('no deployment-only exclusion is read by application code', () => {
    // This is what makes an exclusion a checked claim rather than an assertion
    // in a comment. "Deployment-only" means the application never reads it; the
    // moment any non-test source mentions the name, that reason has expired and
    // the variable belongs in the local template.
    const sources = applicationSourceFiles();
    expect(sources.length).toBeGreaterThan(0);

    const readers: string[] = [];
    for (const file of sources) {
      const contents = fs.readFileSync(file, 'utf8');
      for (const name of Object.keys(DEPLOYMENT_ONLY)) {
        if (contents.includes(name)) {
          readers.push(`${path.relative(REPO_ROOT, file)} mentions ${name}`);
        }
      }
    }

    expect(readers).toEqual([]);
  });

  test('exclusions are not silently duplicated in the template', () => {
    // An exclusion that is ALSO in the template means the two records disagree
    // about whether a developer supplies it. Whichever is right, both cannot be.
    const both = Object.keys(DEPLOYMENT_ONLY).filter((name) => template.includes(name));

    expect(both).toEqual([]);
  });

  test('every exclusion states a reason', () => {
    const unreasoned = Object.entries(DEPLOYMENT_ONLY)
      .filter(([, reason]) => reason.trim().length < 40)
      .map(([name]) => name);

    expect(unreasoned).toEqual([]);
  });
});
