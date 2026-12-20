import { execFile, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * HEALTH-1 PR 1 (#2846; its plan PR #2845 was closed unmerged, so there is no plan file; App Overwatch's GO with five conditions).
 * What is pinned:
 * - scripts/release-probes.mjs: `body` sets the repo's probes on the first container and changes nothing else;
 *   `same` / `check` say whether a container carries exactly the repo's check (Azure's extra fields are not compared);
 * - deploy/containerapp-probes.json is the startup check the plan names, inside Azure's limits;
 * - the REAL `run:` text of the staging step runs under `bash -e` with a stand-in `az`: already set = no write;
 *   not set = one PATCH carrying the probes and the container otherwise as read, and a wait; a version that never
 *   becomes healthy stops the deploy before the image goes out;
 * - the staging deploy puts the check before the image and verifies it after the wait;
 * - the same step, byte for byte apart from the app name, runs in all four places (deploy-staging, deploy-production,
 *   release-one-approval's staging half and its production job); each is tested with the same stand-in az (PR 2);
 * - /login stays a page that answers 200 with no cookie: no middleware or proxy, no redirects in next.config,
 *   no redirect or cookie read in the page (the check's address).
 * NOT SHOWN: that Azure keeps the check across `az containerapp update --image` (read from the CLI source, to be
 * shown on staging, proof 6a), or that a 404 path keeps a version off traffic (proof 6b).
 */
const REPO = path.resolve(__dirname, '../../../../..');
const SCRIPT = path.join(REPO, 'scripts/release-probes.mjs');
const REPO_PROBES = path.join(REPO, 'deploy/containerapp-probes.json');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'probes-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const write = (name: string, value: unknown) => {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
};
const run = (mode: string, live: unknown, probes: string = REPO_PROBES, ...extra: string[]) => spawnSync('node', [SCRIPT, mode, write(`${mode}-live.json`, live), probes, ...extra], { encoding: 'utf8' });

const wanted = JSON.parse(fs.readFileSync(REPO_PROBES, 'utf8'));
const container = (extra: Record<string, unknown> = {}) => ({ name: 'app', image: 'acr/x@sha256:1', env: [{ name: 'A', value: '1' }, { name: 'S', secretRef: 's' }], resources: { cpu: 1 }, ...extra });
// What Azure may hand back: the same check, plus fields of its own.
const livePrefixed = [{ ...wanted[0], httpGet: { ...wanted[0].httpGet, httpHeaders: [] }, successThreshold: 1 }];

describe('deploy/containerapp-probes.json', () => {
  it('is one startup check on /login, port 3000, about 100 s of room (the tenth attempt starts at 100 s), inside Azure limits', () => {
    expect(wanted).toHaveLength(1);
    expect(wanted[0]).toMatchObject({ type: 'Startup', httpGet: { path: '/login', port: 3000, scheme: 'HTTP' }, initialDelaySeconds: 10, periodSeconds: 10, timeoutSeconds: 5, failureThreshold: 10 });
    // The tenth (last) attempt STARTS at 10 + 9 x 10 = 100 s (about 105 s if it times out); 110 s is the round budget the formula
    // initialDelay + period x failureThreshold gives, kept as the upper bound (docs/AI_DELIVERY_PIPELINE.md, "The startup window").
    expect(wanted[0].initialDelaySeconds + (wanted[0].failureThreshold - 1) * wanted[0].periodSeconds).toBe(100);
    expect(wanted[0].initialDelaySeconds + wanted[0].periodSeconds * wanted[0].failureThreshold).toBe(110);
    expect(wanted[0].initialDelaySeconds).toBeLessThanOrEqual(60);
    expect(wanted[0].failureThreshold).toBeLessThanOrEqual(10);
  });
});

describe('scripts/release-probes.mjs', () => {
  it('body: sets the probes on the container named, changes nothing else, other containers untouched (the whole array is sent)', () => {
    const live = [{ name: 'side', image: 'y' }, container({ probes: [] })];
    const r = run('body', live, REPO_PROBES, '--container', 'app');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ properties: { template: { containers: [live[0], { ...live[1], probes: wanted }] } } });
  });

  it('body: replaces a different check rather than adding to it', () => {
    const r = run('body', [container({ probes: [{ type: 'Startup', httpGet: { path: '/nope', port: 3000 } }, { type: 'Liveness', tcpSocket: { port: 3000 } }] })]);
    expect(JSON.parse(r.stdout).properties.template.containers[0].probes).toEqual(wanted);
  });

  it.each([
    ['no probes field', [container()]],
    ['an empty list', [container({ probes: [] })]],
    ['another path', [container({ probes: [{ ...wanted[0], httpGet: { ...wanted[0].httpGet, path: '/health' } }] })]],
    ['another timeout', [container({ probes: [{ ...wanted[0], timeoutSeconds: 1 }] })]],
    ['the wrong type', [container({ probes: [{ ...wanted[0], type: 'Readiness' }] })]],
    ['an extra probe', [container({ probes: [wanted[0], { type: 'Liveness', tcpSocket: { port: 3000 } }] })]],
    ['no container', []],
  ])('same and check refuse %s', (label, live) => {
    // No container at all is an error (exit 2), not a difference: there is nothing to compare.
    const expected = label === 'no container' ? 2 : 1;
    expect(run('same', live).status).toBe(expected);
    const r = run('check', live);
    expect(r.status).toBe(expected);
    expect(r.stderr).toContain(expected === 1 ? '::error::startup check differs' : '::error::the app has no container');
  });

  it('same and check accept exactly the repo\'s check, with fields of Azure\'s own beside it', () => {
    expect(run('same', [container({ probes: wanted })]).status).toBe(0);
    expect(run('same', [container({ probes: livePrefixed })]).status).toBe(0);
    const r = run('check', [container({ probes: livePrefixed })]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('exactly the repo');
  });

  it.each([
    ['none', [container({ probes: [] })], 0],
    ['no probes field', [container()], 0],
    ['only the repo\'s own check (Azure adds fields)', [container({ probes: livePrefixed })], 0],
    ['the repo\'s type with other timings (the repo owns them)', [container({ probes: [{ ...wanted[0], timeoutSeconds: 1 }] })], 0],
    ['a hand-set liveness check', [container({ probes: [wanted[0], { type: 'Liveness', httpGet: { path: '/up', port: 3000 } }] })], 1],
    ['a startup check on another path', [container({ probes: [{ ...wanted[0], httpGet: { ...wanted[0].httpGet, path: '/health' } }] })], 1],
    ['a startup check of another kind', [container({ probes: [{ type: 'Startup', tcpSocket: { port: 3000 } }] })], 1],
  ])('foreign: %s -> exit %i', (_label, live, code) => {
    expect(run('foreign', live).status).toBe(code);
  });

  it('foreign names each probe it would drop (type path port) on stderr', () => {
    const r = run('foreign', [container({ probes: [wanted[0], { type: 'Readiness', httpGet: { path: '/ready', port: 8080 } }, { type: 'Liveness', tcpSocket: { port: 3000 } }] })]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Readiness /ready 8080');
    expect(r.stderr).toContain('Liveness - 3000');
  });

  it('refuses a missing, unreadable or empty input (exit 2), never "same"', () => {
    expect(run('same', 'not json').status).toBe(2);
    expect(run('same', [container()], write('empty.json', '[]')).status).toBe(2);
    expect(spawnSync('node', [SCRIPT, 'same', path.join(tmp, 'absent.json'), REPO_PROBES]).status).toBe(2);
    expect(spawnSync('node', [SCRIPT, 'bogus', 'a', 'b']).status).toBe(2);
  });
});

// The workflow read as lines, as releaseGoBack.test.ts does (no YAML dependency): a step starts at
// `      - name:` inside the job, and its `run: |` body is indented ten spaces.
type Step = { name: string; run?: string };
function stepsOfJob(file: string, job: string): Step[] {
  const lines = fs.readFileSync(path.join(REPO, '.github/workflows', file), 'utf8').split('\n');
  const start = lines.indexOf(`  ${job}:`);
  if (start === -1) throw new Error(`no ${job} job in ${file}`);
  const steps: Step[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^ {2}[A-Za-z]/.test(lines[i])) break; // the next job
    const named = /^ {6}- name: (.+)$/.exec(lines[i]);
    if (!named) continue;
    const step: Step = { name: named[1].trim() };
    let j = i + 1;
    for (; j < lines.length && !/^ {6}- /.test(lines[j]) && !/^ {2}[A-Za-z]/.test(lines[j]); j += 1) {
      if (lines[j] === '        run: |') {
        const body: string[] = [];
        for (let k = j + 1; k < lines.length; k += 1) {
          if (lines[k].trim() !== '' && !/^ {10}/.test(lines[k])) break;
          body.push(lines[k].replace(/^ {10}/, ''));
        }
        step.run = body.join('\n');
      }
    }
    steps.push(step);
  }
  return steps;
}
const stepNamed = (name: string, file = 'deploy-staging.yml', job = 'deploy-and-gate') => {
  const found = stepsOfJob(file, job).find((step) => step.name === name);
  if (!found?.run) throw new Error(`no step ${name} in ${file} ${job}`);
  return found.run;
};

// The four places the step lives. `app` is what the PATCH url must name; `env` is what the step reads.
const PLACES = [
  { label: 'deploy-staging', file: 'deploy-staging.yml', job: 'deploy-and-gate', app: 'app-ppbf-staging', env: { RESOURCE_GROUP: 'rg-test' } },
  { label: 'deploy-production', file: 'deploy-production.yml', job: 'build-and-deploy', app: 'app-test-production', env: { RESOURCE_GROUP: 'rg-test', CONTAINER_APP_NAME: 'app-test-production' } },
  { label: 'release-one-approval (staging half)', file: 'release-one-approval.yml', job: 'staging', app: 'app-ppbf-staging', env: { RESOURCE_GROUP: 'rg-test' } },
  { label: 'release-one-approval (production job)', file: 'release-one-approval.yml', job: 'production', app: 'app-test-production', env: { RESOURCE_GROUP: 'rg-test', CONTAINER_APP_NAME: 'app-test-production' } },
] as const;

describe.each(PLACES)('$label: the startup check goes out before the image and is verified after', (place) => {
  const NAME = 'Put The Startup Check On The Serving Version';

  // A stand-in az: logs every call. `show` answers from LIVE_FILE; latestRevisionName is the OLD name for the first
  // STALE_READS reads (counting the read before the PATCH), then the NEW one; `revision show` answers the health
  // from REVISION_READ and the containers from what the PATCH sent (or STALE_CONTAINERS when set).
  function stage(opts: { live: unknown; revisionRead: string; staleReads?: number; newVersionContainers?: unknown; readyIsOld?: boolean; provisioningStale?: number; queueExit?: number }) {
    const bin = fs.mkdtempSync(path.join(tmp, 'bin-'));
    const log = path.join(bin, 'calls.log');
    const bodyCopy = path.join(bin, 'sent-body.json');
    // The real container is named like its app (App Overwatch, az, 2026-12-20): the fixtures' 'app' container takes this place's app name.
    const named = (value: unknown) => (Array.isArray(value) ? value.map((c) => (c && (c as { name?: string }).name === 'app' ? { ...(c as object), name: place.app } : c)) : value);
    fs.writeFileSync(path.join(bin, 'live.json'), JSON.stringify(named(opts.live)));
    if (opts.newVersionContainers !== undefined) fs.writeFileSync(path.join(bin, 'new-containers.json'), JSON.stringify(named(opts.newVersionContainers)));
    const az = [
      '#!/bin/bash',
      `echo "az $*" >> "${log}"`,
      'case "$1 $2" in',
      '  "containerapp show")',
      '    case "$*" in',
      '      *latestReadyRevisionName*) if [ "$READY_IS_OLD" = no ]; then echo app--0000009; else echo app--0000000; fi ;;',
      '      *provisioningState*)',
      `        P=$(cat "${bin}/prov" 2>/dev/null || echo 0); P=$((P+1)); echo $P > "${bin}/prov"`,
      '        if [ "$P" -le "$PROV_STALE" ]; then echo Updating; else echo Succeeded; fi ;;',
      '      *latestRevisionName*)',
      `        N=$(cat "${bin}/reads" 2>/dev/null || echo 0); N=$((N+1)); echo $N > "${bin}/reads"`,
      '        if [ "$N" -le "$STALE_READS" ]; then echo app--0000000; else echo app--0000001; fi ;;',
      '      *) cat "$LIVE_FILE" ;;',
      '    esac ;;',
      '  "containerapp revision")',
      '    case "$*" in',
      '      *properties.template.containers*)',
      `        if [ -f "${bin}/new-containers.json" ]; then cat "${bin}/new-containers.json"; else node -e "const b=JSON.parse(require('fs').readFileSync('${bodyCopy.replace(/\\/g, '/')}','utf8'));console.log(JSON.stringify(b.properties.template.containers))"; fi ;;`,
      '      *) echo "$REVISION_READ" | tr " " "\\n" ;;',
      '    esac ;;',
      '  "account show") echo sub-1 ;;',
      '  "containerapp secret") echo postgres://stand-in ;;',
      'esac',
      'if [ "$1" = rest ]; then for a in "$@"; do case "$a" in @*) cp "${a#@}" "' + bodyCopy + '" ;; esac; done; fi',
      'exit 0',
    ].join('\n');
    fs.writeFileSync(path.join(bin, 'az'), az, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
    // The SHADOW queue check (production copies only) is a node script that needs a database: this stands in for it.
    // QUEUE_EXIT is what it answers (0 = nothing waiting); the repo's own release-probes.mjs runs for real.
    const realNode = process.execPath.replace(/\\/g, '/');
    fs.writeFileSync(path.join(bin, 'node'), [
      '#!/bin/bash',
      `echo "node $*" >> "${log}"`,
      'case "$1" in',
      '  apps/web/scripts/pilot-check-shadow-job-queue.mjs) exit "${QUEUE_EXIT:-0}" ;;',
      'esac',
      `exec "${realNode}" "$@"`,
    ].join('\n'), { mode: 0o755 });
    const r = spawnSync('bash', ['-e', '-c', stepNamed(NAME, place.file, place.job)], {
      cwd: REPO,
      encoding: 'utf8',
      env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, ...place.env, RUNNER_TEMP: bin, LIVE_FILE: path.join(bin, 'live.json'), REVISION_READ: opts.revisionRead, STALE_READS: String(opts.staleReads ?? 1), READY_IS_OLD: opts.readyIsOld === false ? 'no' : 'yes', PROV_STALE: String(opts.provisioningStale ?? 0), QUEUE_EXIT: String(opts.queueExit ?? 0) } as unknown as NodeJS.ProcessEnv,
    });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    return { r, calls, sent: fs.existsSync(bodyCopy) ? JSON.parse(fs.readFileSync(bodyCopy, 'utf8')) : null };
  }

  it('does nothing when the serving version already carries the check', () => {
    const { r, calls } = stage({ live: [container({ probes: livePrefixed })], revisionRead: 'Running 100 Healthy' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('already carries');
    expect(calls).not.toContain('az rest');
  });

  it('otherwise sends one PATCH with the check and the container as it was read, then waits for health', () => {
    const live = [container({ probes: [] })];
    const { r, calls, sent } = stage({ live, revisionRead: 'Running 100 Healthy' });
    expect(r.status).toBe(0);
    expect(calls.match(/az rest --method PATCH/g)).toHaveLength(1);
    expect(calls).toContain(`Microsoft.App/containerApps/${place.app}`);
    expect(sent).toEqual({ properties: { template: { containers: [{ ...live[0], name: place.app, probes: wanted }] } } });
    // The body was validated BEFORE it went (the step's own `validate` line), and it names the app's container.
    expect(r.stdout).toContain('The PATCH body is exactly the app\'s containers');
    expect(r.stdout).toContain('Waiting for a new revision after app--0000000');
    expect(r.stdout).toContain('app--0000001 Running 100 Healthy');
  });

  it('does not take the OLD revision for the new one: it waits while latestRevisionName has not changed (az rest returns before Azure is done)', () => {
    const { r } = stage({ live: [container({ probes: [] })], revisionRead: 'Running 100 Healthy', staleReads: 4 });
    expect(r.status).toBe(0);
    expect(r.stdout.match(/no new revision yet \(latest is app--0000000\)/g)).toHaveLength(3);
    expect(r.stdout).toContain('app--0000001 Running 100 Healthy');
  });

  it('fails, not exits 0, when no new revision ever appears', () => {
    const { r } = stage({ live: [container({ probes: [] })], revisionRead: 'Running 100 Healthy', staleReads: 100000 });
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain('No new revision of the serving image with the startup check became');
    expect(r.stdout + r.stderr).toContain('nothing new was deployed');
  });

  it('fails when the new revision is healthy but does not carry exactly the repo\'s check', () => {
    const { r } = stage({ live: [container({ probes: [] })], revisionRead: 'Running 100 Healthy', newVersionContainers: [container({ probes: [] })] });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('::error::startup check differs');
  });

  it('waits while the app is still being changed, even when the new revision already reads healthy', () => {
    const { r } = stage({ live: [container({ probes: [] })], revisionRead: 'Running 100 Healthy', provisioningStale: 2 });
    expect(r.status).toBe(0);
    expect(r.stdout.match(/healthy, but the app is still 'Updating'/g)).toHaveLength(2);
  });

  it('refuses to copy the latest template when the latest version is not the latest ready one (a failed deploy), and changes nothing', () => {
    const { r, calls } = stage({ live: [container({ probes: [] })], revisionRead: 'Running 100 Healthy', readyIsOld: false });
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain('is not the latest ready one');
    // The stop names the public section that says what to do, and that section exists.
    expect(r.stdout + r.stderr).toContain('docs/AI_DELIVERY_PIPELINE.md, section Startup check recovery');
    expect(fs.readFileSync(path.join(REPO, 'docs/AI_DELIVERY_PIPELINE.md'), 'utf8')).toContain('## Startup check recovery');
    expect(calls).not.toContain('az rest');
  });

  it('where it restarts a production app it first refuses while SHADOW jobs are waiting, and only then writes', () => {
    const production = place.app !== 'app-ppbf-staging';
    const waiting = stage({ live: [container({ probes: [] })], revisionRead: 'Running 100 Healthy', queueExit: 1 });
    if (production) {
      expect(waiting.r.status).toBe(1);
      expect(waiting.r.stdout + waiting.r.stderr).toContain('SHADOW background jobs are still pending or running');
      expect(waiting.calls).not.toContain('az rest');
      const clear = stage({ live: [container({ probes: [] })], revisionRead: 'Running 100 Healthy', queueExit: 0 });
      expect(clear.r.status).toBe(0);
      expect(clear.calls.indexOf('pilot-check-shadow-job-queue.mjs')).toBeGreaterThan(-1);
      expect(clear.calls.indexOf('pilot-check-shadow-job-queue.mjs')).toBeLessThan(clear.calls.indexOf('az rest'));
    } else {
      expect(waiting.r.status).toBe(0); // staging has no SHADOW refusal of its own to mirror
      expect(waiting.calls).not.toContain('pilot-check-shadow-job-queue');
    }
  });

  it('stops for a person, changing nothing, when the serving version carries a health check the repo does not send', () => {
    const live = [container({ probes: [{ type: 'Liveness', httpGet: { path: '/up', port: 3000 } }] })];
    const { r, calls } = stage({ live, revisionRead: 'Running 100 Healthy' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Liveness /up 3000');
    expect(r.stdout + r.stderr).toContain('Nothing was changed; a person decides first');
    expect(calls).not.toContain('az rest');
    expect(calls).not.toContain('pilot-check-shadow-job-queue');
  });

  it('does not ask the SHADOW queue when the serving version already carries the check (no restart, nothing to cut off)', () => {
    const { r, calls } = stage({ live: [container({ probes: livePrefixed })], revisionRead: 'Running 100 Healthy', queueExit: 1 });
    expect(r.status).toBe(0);
    expect(calls).not.toContain('pilot-check-shadow-job-queue');
  });

  it('stops the deploy, naming the serving version, when the version with the check never becomes healthy', () => {
    const { r } = stage({ live: [container()], revisionRead: 'Running 0 Unhealthy' });
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain('keeps serving; nothing new was deployed');
  });

  // What comes before and after, per place (the step names differ between the staging and production jobs).
  const AROUND = place.job === 'build-and-deploy' || place.job === 'production'
    ? { deploy: 'Deploy Tested Digest to Azure Container App (Production)', wait: 'Wait For Promoted Revision To Take Traffic', next: 'Resolve Production Base URL' }
    : { deploy: 'Deploy to Azure Container App', wait: 'Wait For New Revision To Take Traffic', next: 'Resolve Staging API Base URL' };

  it('runs before the deploy step; the verify step runs after the wait and before the next step', () => {
    const names = stepsOfJob(place.file, place.job).map((step) => step.name);
    const put = names.indexOf(NAME);
    expect(put).toBeGreaterThan(-1);
    expect(put).toBeLessThan(names.indexOf(AROUND.deploy));
    expect(names.indexOf(AROUND.wait)).toBeLessThan(names.indexOf('Verify The Startup Check On The New Version'));
    expect(names.indexOf('Verify The Startup Check On The New Version')).toBeLessThan(names.indexOf(AROUND.next));
    expect(stepNamed('Verify The Startup Check On The New Version', place.file, place.job)).toContain('release-probes.mjs check');
  });

  it('on a production job the refusal to deploy while SHADOW jobs are waiting stays the step directly before the update, and this step comes before it', () => {
    if (place.app === 'app-ppbf-staging') return;
    const names = stepsOfJob(place.file, place.job).map((step) => step.name);
    const refusal = names.indexOf('Refuse To Deploy While SHADOW Jobs Are Waiting');
    expect(refusal).toBeGreaterThan(-1);
    expect(refusal).toBe(names.indexOf(AROUND.deploy) - 1);
    expect(names.indexOf(NAME)).toBeLessThan(refusal);
  });
});

describe('the production copies are the staging step with only the app name (and the recovery pointer) changed', () => {
  const stagingText = (name: string) => stepNamed(name);
  const normalise = (text: string) => text
    .replace(/# The PATCH below makes a new version[\s\S]*?\nfi\n/, '')
    .replaceAll('"$CONTAINER_APP_NAME"', 'APP').replaceAll('$CONTAINER_APP_NAME', 'APP').replaceAll('app-ppbf-staging', 'APP')
    .replace(/ The steps (in|are in) docs\/AI_DELIVERY_PIPELINE\.md[^"]*"/, '"');
  it.each(['Put The Startup Check On The Serving Version', 'Verify The Startup Check On The New Version'])('%s', (name) => {
    const reference = normalise(stagingText(name));
    expect(normalise(stepNamed(name, 'deploy-production.yml', 'build-and-deploy'))).toBe(reference);
    expect(normalise(stepNamed(name, 'release-one-approval.yml', 'production'))).toBe(reference);
    expect(stepNamed(name, 'release-one-approval.yml', 'staging')).toBe(stagingText(name));
  });

  it('the production copy points a stop at the recovery section, run with the production names by a person', () => {
    const text = stepNamed('Put The Startup Check On The Serving Version', 'deploy-production.yml', 'build-and-deploy');
    expect(text).toContain('cover this app');
    expect(text).toContain('by App Overwatch');
  });
});

describe('/login stays a page that answers 200 with no cookie (the check\'s address)', () => {
  const WEB = path.join(REPO, 'apps/web');
  it('has no middleware or proxy in front of it', () => {
    for (const name of ['middleware.ts', 'middleware.js', 'proxy.ts', 'proxy.js', 'src/middleware.ts', 'src/proxy.ts']) {
      expect(fs.existsSync(path.join(WEB, name))).toBe(false);
    }
  });
  it('has no redirect in next.config and none in the page or its root layout', () => {
    const config = fs.readFileSync(path.join(WEB, 'next.config.ts'), 'utf8');
    expect(config).not.toMatch(/async\s+(redirects|rewrites)\s*\(/);
    for (const file of ['app/login/page.tsx', 'app/layout.tsx']) {
      const text = fs.readFileSync(path.join(WEB, file), 'utf8');
      expect(text).not.toMatch(/\b(redirect|permanentRedirect|notFound)\s*\(/);
      expect(text).not.toMatch(/from\s+['"]next\/headers['"]/);
    }
  });
});

// HEALTH-1 follow-up (a): the app's container is picked BY NAME, and the PATCH body is validated BEFORE it is sent.
describe('the container is picked by name', () => {
  const two = [{ name: 'side', image: 'y', probes: [] }, container({ probes: [] })];

  it('with no name and more than one container: an error (exit 2), never "the first"', () => {
    for (const mode of ['body', 'same', 'check', 'foreign']) {
      const r = run(mode, two);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('name the one to use');
    }
  });

  it.each([['a name no container has', 'nope', 0], ['a name two containers share', 'dup', 2]])('%s: an error (exit 2)', (_label, name, copies) => {
    const live = copies === 2 ? [container({ name: 'dup' }), container({ name: 'dup' })] : two;
    const r = run('body', live, REPO_PROBES, '--container', name);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(`expected exactly one container named ${name}, found ${copies}`);
  });

  it('same, check and foreign read the NAMED container, not the first', () => {
    const live = [{ name: 'side', image: 'y', probes: [{ type: 'Liveness', tcpSocket: { port: 1 } }] }, container({ probes: wanted })];
    expect(run('same', live, REPO_PROBES, '--container', 'app').status).toBe(0);
    expect(run('same', live, REPO_PROBES, '--container', 'side').status).toBe(1);
    expect(run('foreign', live, REPO_PROBES, '--container', 'app').status).toBe(0);
    expect(run('foreign', live, REPO_PROBES, '--container', 'side').status).toBe(1);
  });
});

describe('validate: the PATCH body is read before it is sent', () => {
  const live = [{ name: 'side', image: 'y', probes: [{ type: 'Liveness', tcpSocket: { port: 2 } }] }, container({ probes: [] })];
  const good = () => JSON.parse(run('body', live, REPO_PROBES, '--container', 'app').stdout);
  const validate = (body: unknown, extra: string[] = ['--container', 'app']) => spawnSync('node', [SCRIPT, 'validate', write('v-body.json', body), write('v-live.json', live), REPO_PROBES, ...extra], { encoding: 'utf8' });
  const containersOf = (body: ReturnType<typeof good>) => body.properties.template.containers as Array<Record<string, unknown>>;

  it('accepts exactly what body makes, and says so', () => {
    const r = validate(good());
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('exactly the app\'s containers');
  });

  it.each<[string, (body: ReturnType<typeof good>) => unknown, string]>([
    ['a partial containers array (only the app container)', (b) => ({ properties: { template: { containers: [containersOf(b)[1]] } } }), 'containers: sent 1, the app has 2'],
    ['the containers in another order', (b) => ({ properties: { template: { containers: [containersOf(b)[1], containersOf(b)[0]] } } }), 'named "app", the app has "side"'],
    ['another container\'s probes changed', (b) => { containersOf(b)[0] = { ...containersOf(b)[0], probes: wanted }; return b; }, 'not the one being changed'],
    ['another field of the app container changed', (b) => { containersOf(b)[1] = { ...containersOf(b)[1], image: 'acr/other@sha256:2' }; return b; }, 'something other than its probes differs'],
    ['no startup probe', (b) => { containersOf(b)[1] = { ...containersOf(b)[1], probes: [] }; return b; }, 'sent 0 probes, expected 1'],
    ['a second startup probe', (b) => { containersOf(b)[1] = { ...containersOf(b)[1], probes: [wanted[0], wanted[0]] }; return b; }, 'sent 2 probes, expected 1'],
    ['a startup probe that is not the repo\'s', (b) => { containersOf(b)[1] = { ...containersOf(b)[1], probes: [{ ...wanted[0], periodSeconds: 99 }] }; return b; }, 'periodSeconds'],
    ['a startup probe with a field the repo\'s does not have', (b) => { containersOf(b)[1] = { ...containersOf(b)[1], probes: [{ ...wanted[0], successThreshold: 1 }] }; return b; }, 'successThreshold'],
    ['a different probe type in place of the startup probe', (b) => { containersOf(b)[1] = { ...containersOf(b)[1], probes: [{ ...wanted[0], type: 'Readiness' }] }; return b; }, '0 Startup probes sent'],
    ['another top-level property', (b) => ({ ...(b as object), tags: { a: 'b' } }), 'not exactly { properties: { template: { containers } } }'],
    ['another template property', (b) => ({ properties: { template: { ...containersOfTemplate(b), scale: { minReplicas: 0 } } } }), 'not exactly { properties: { template: { containers } } }'],
    ['a body that is JSON null', () => null, 'not exactly'],
  ])('refuses %s (exit 2), naming why', (_label, change, why) => {
    const r = validate(change(good()));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('::error::the PATCH body is not what was meant to be sent');
    expect(r.stderr).toContain(why);
  });

  it('refuses a body for the wrong container name, and needs the name when there are two', () => {
    expect(validate(good(), ['--container', 'side']).status).toBe(2);
    expect(validate(good(), []).status).toBe(2);
  });
});
function containersOfTemplate(body: unknown): { containers: unknown } {
  return (body as { properties: { template: { containers: unknown } } }).properties.template;
}

describe('login: one real GET of /login, no cookie, no redirect followed, exactly 200', () => {
  let server: http.Server;
  let base = '';
  let mode = 'ok';
  const seen: Array<{ method?: string; url?: string; cookie?: string }> = [];

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      seen.push({ method: request.method, url: request.url, cookie: request.headers.cookie });
      if (mode === 'ok') { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<html></html>'); return; }
      if (mode === 'redirect') { response.writeHead(302, { location: '/somewhere' }); response.end(); return; }
      if (mode === 'moved') { response.writeHead(308, { location: 'https://elsewhere.example/login' }); response.end(); return; }
      response.writeHead(404); response.end();
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));
  beforeEach(() => { seen.length = 0; });

  const login = (url: string, ...extra: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile('node', [SCRIPT, 'login', url, '--attempts', '2', '--wait-seconds', '0', ...extra], { encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, stdout, stderr });
    });
  });

  it('exactly 200 passes; the request is a plain GET of /login with no cookie', async () => {
    mode = 'ok';
    const r = await login(base);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('answered exactly 200');
    expect(seen).toEqual([{ method: 'GET', url: '/login', cookie: undefined }]);
  });

  it('a trailing slash on the base is not doubled', async () => {
    mode = 'ok';
    expect((await login(`${base}/`)).code).toBe(0);
    expect(seen[0].url).toBe('/login');
  });

  it.each([['redirect', 302], ['moved', 308]])('a %s (%s) fails at once with the status and Location, and the redirect is NOT followed', async (which) => {
    mode = which;
    const r = await login(base);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/answered 30[28]/);
    expect(r.stderr).toContain('Location:');
    expect(r.stderr).toContain('/login must never redirect');
    expect(seen).toHaveLength(1);
  });

  it('a 404 fails after the attempts (retried, because it may be transient)', async () => {
    mode = 'missing';
    const r = await login(base);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('after 2 attempts');
    expect(seen).toHaveLength(2);
  });

  it('nothing listening fails (exit 1), never passes', async () => {
    const r = await login('http://127.0.0.1:9');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('::error::');
  });

  it('with no URL: usage, exit 2', async () => {
    const r = await new Promise<number>((resolve) => { execFile('node', [SCRIPT, 'login'], (error) => resolve(error ? Number((error as { code?: number }).code) : 0)); });
    expect(r).toBe(2);
  });
});

describe('the workflows pick the container by name, validate the body before the PATCH, and check /login on the staging version', () => {
  const FILES = ['deploy-staging.yml', 'deploy-production.yml', 'release-one-approval.yml'];

  it.each(FILES)('%s: every release-probes call (except login) names the container', (file) => {
    const text = fs.readFileSync(path.join(REPO, '.github/workflows', file), 'utf8');
    const calls = text.split('\n').filter((line) => /node scripts\/release-probes\.mjs (same|body|foreign|check|validate)\b/.test(line));
    expect(calls.length).toBeGreaterThanOrEqual(5);
    for (const line of calls) expect(line).toMatch(/--container (app-ppbf-staging|"\$CONTAINER_APP_NAME")/);
  });

  it.each(FILES)('%s: validate runs after body and before any PATCH of the step', (file) => {
    const text = fs.readFileSync(path.join(REPO, '.github/workflows', file), 'utf8');
    const lines = text.split('\n');
    const bodies = lines.flatMap((line, at) => (line.includes('release-probes.mjs body') ? [at] : []));
    expect(bodies.length).toBeGreaterThanOrEqual(1);
    for (const at of bodies) {
      const validateAt = lines.findIndex((line, i) => i > at && line.includes('release-probes.mjs validate "$BODY" "$LIVE"'));
      const patchAt = lines.findIndex((line, i) => i > at && line.includes('az rest --method PATCH'));
      expect(validateAt).toBeGreaterThan(at);
      expect(patchAt).toBeGreaterThan(validateAt);
    }
  });

  it.each([
    ['deploy-staging.yml', 'deploy-and-gate'],
    ['release-one-approval.yml', 'staging'],
  ])('%s (%s): the /login check is after the staging address is resolved and before the gate steps', (file, job) => {
    const steps = stepsOfJob(file, job).map((step) => step.name);
    const resolve = steps.indexOf('Resolve Staging API Base URL');
    const login = steps.indexOf('Check Login Answers Exactly 200 With No Redirect');
    expect(resolve).toBeGreaterThan(-1);
    expect(login).toBe(resolve + 1);
    expect(stepNamed('Check Login Answers Exactly 200 With No Redirect', file, job).trim()).toBe('node scripts/release-probes.mjs login "$PILOT_GATE_BASE_URL"');
  });

  it('deploy-production does NOT run the /login check itself: it deploys a digest a staging run produced (documented in the pipeline doc)', () => {
    const steps = stepsOfJob('deploy-production.yml', 'build-and-deploy').map((step) => step.name);
    expect(steps).not.toContain('Check Login Answers Exactly 200 With No Redirect');
  });
});
