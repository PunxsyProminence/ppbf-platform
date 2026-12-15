import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Lane GOBACK-1, PR a (App Overwatch on #2799, 2026-12-14): the release path
 * reads WHICH VERSION SERVES from the app's version list, refuses a normal
 * release after a go-back until the commit gone back from is named, and waits
 * for a version that is this run's own, Running, with all the traffic, and
 * Healthy.
 *
 * METHOD. Each test runs the REAL `run:` text of the workflow step, under the
 * shell GitHub uses for a step with no `shell:` (`bash -e`, WITHOUT
 * pipefail; none of these workflows sets `shell:` or `defaults:`; App
 * Overwatch's correction on #2799), with a stand-in
 * `az` that answers from recorded version lists, a no-op `sleep`, and a small
 * real git history built here. Nothing talks to Azure or GitHub.
 *
 * NEGATIVE CONTROL. GOBACK_WORKFLOW_DIR points the suite at another copy of
 * the workflows (origin/main's, for the PR's record); the new behaviour then
 * fails, which is how each test was seen red.
 *
 * WHAT THIS CANNOT SHOW. The JMESPath queries are not evaluated: the stand-in
 * answers what Azure is expected to answer for them. That Azure returns these
 * fields, and these spellings, was read by App Overwatch on the live lists
 * (2026-12-14), not here. How Azure spells "running at its largest size" was
 * not seen; any state that begins with "Running" counts.
 */
const REPO = path.resolve(__dirname, '../../../../..');
const WORKFLOW_DIR = process.env.GOBACK_WORKFLOW_DIR ?? path.join(REPO, '.github/workflows');
const read = (file: string): string => fs.readFileSync(path.join(WORKFLOW_DIR, file), 'utf8').replace(/\r\n/g, '\n');

const DP = 'deploy-production.yml';
const ROA = 'release-one-approval.yml';
const STG = 'deploy-staging.yml';

/** One job's text, as releaseOneApprovalContract.test.ts reads it. */
function jobText(workflow: string, job: string): string {
  const lines = workflow.split('\n');
  const start = lines.indexOf(`  ${job}:`);
  if (start === -1) throw new Error(`no job named ${job}`);
  let end = start + 1;
  while (end < lines.length && !(/^ {0,2}\S/.test(lines[end]) && !/^\s*#/.test(lines[end]))) end += 1;
  return lines.slice(start, end).join('\n');
}

/** The `run: |` body of the one step with this name in this job, dedented. */
function runOf(file: string, job: string, name: string): string {
  const lines = jobText(read(file), job).split('\n');
  const at = lines.filter((l) => l === `      - name: ${name}`);
  if (at.length !== 1) throw new Error(`${file} ${job}: expected one step "${name}", found ${at.length}`);
  const start = lines.indexOf(`      - name: ${name}`);
  let end = start + 1;
  while (end < lines.length && !/^ {6}- name: /.test(lines[end])) end += 1;
  const step = lines.slice(start, end);
  const runAt = step.indexOf('        run: |');
  if (runAt === -1) throw new Error(`${name} has no run block`);
  const body: string[] = [];
  for (const line of step.slice(runAt + 1)) {
    if (line.trim() !== '' && !/^ {10}/.test(line)) break;
    body.push(line.replace(/^ {10}/, ''));
  }
  return body.join('\n');
}

// ---- a small real git history: c1 - c2 - c3 - c4 - c5 on main, s1 beside it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ppbf-goback-'));
const gitDir = path.join(tmp, 'repo');
const binDir = path.join(tmp, 'bin');
const git = (...args: string[]): string => execFileSync('git', args, {
  cwd: gitDir,
  encoding: 'utf8',
  env: { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@invalid' },
}).trim();
fs.mkdirSync(gitDir);
git('init', '-q', '-b', 'main');
const C: Record<string, string> = {};
for (const n of ['c1', 'c2', 'c3', 'c4', 'c5']) {
  git('commit', '-q', '--allow-empty', '-m', n);
  C[n] = git('rev-parse', 'HEAD');
}
git('checkout', '-q', '-b', 'side', C.c2);
git('commit', '-q', '--allow-empty', '-m', 's1');
C.s1 = git('rev-parse', 'HEAD');
git('checkout', '-q', 'main');
const NOT_HERE = 'f'.repeat(40);
const D: Record<string, string> = Object.fromEntries(['c1', 'c2', 'c3', 'c4', 'c5', 'x'].map((n, i) => [n, `sha256:${String(i + 1).repeat(64)}`]));

// ---- the stand-ins
fs.mkdirSync(binDir);
const AZ = `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2).join(' ');
const f = JSON.parse(fs.readFileSync(process.env.AZ_FIXTURE, 'utf8'));
const out = (v) => { if (v && v.exit) { process.stderr.write('az: failed\\n'); process.exit(v.exit); } process.stdout.write(v === undefined || v === null ? '' : String(v) + '\\n'); };
if (a.startsWith('containerapp revision list')) out(f.list === undefined || f.list === null ? { exit: 3 } : f.list);
else if (a.startsWith('containerapp show') && a.includes('latestRevisionName')) out(f.latest);
else if (a.startsWith('containerapp show') && a.includes('containers[0].image')) out(f.appImage);
else if (a.startsWith('containerapp show') && a.includes('PPBF_RELEASE_SHA')) out(f.appSha);
else if (a.startsWith('containerapp revision show') && a.includes('PPBF_RELEASE_RUN')) out(f.revRun);
else if (a.startsWith('containerapp revision show') && a.includes('containers[0].image')) out(f.revImage);
else if (a.startsWith('containerapp revision show') && a.includes('runningState')) {
  const n = Number(fs.existsSync(process.env.AZ_COUNTER) ? fs.readFileSync(process.env.AZ_COUNTER, 'utf8') : '0');
  fs.writeFileSync(process.env.AZ_COUNTER, String(n + 1));
  const seq = f.states || [];
  const s = seq[Math.min(n, seq.length - 1)] || '';
  out(s === 'AZ-FAILS' ? { exit: 3 } : s.split(' ').join('\\n'));
} else { process.stderr.write('az stand-in: unexpected call: ' + a + '\\n'); process.exit(97); }
`;
fs.writeFileSync(path.join(binDir, 'az'), AZ, { mode: 0o755 });
fs.writeFileSync(path.join(binDir, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

interface Version { name: string; created: string; running: string; health: string; image: string; label: string[] | null }
let clock = 0;
/** A version made at minute `at`, with this state, label and image. */
function v(name: string, at: number, running: string, health: string, label: string | null, image: string): Version {
  clock = Math.max(clock, at);
  return {
    name, created: new Date(Date.UTC(2026, 11, 14, 0, at)).toISOString(), running, health,
    image: `acr.example/ppbf-frontend@${image}`, label: label === null ? [] : [label],
  };
}
const SERVING = ['Running', 'Healthy'] as const;
const STOPPED = ['Stopped', 'Healthy'] as const;
const FAILED = ['ActivationFailed', 'None'] as const;

interface Run { status: number | null; out: string }
let n = 0;
function run(script: string, env: Record<string, string>, fixture: unknown): Run {
  n += 1;
  const fx = path.join(tmp, `fx${n}.json`);
  fs.writeFileSync(fx, JSON.stringify(fixture));
  // `bash -e`, as GitHub runs a step that sets no `shell:`. The guard sets
  // pipefail itself; the waits do not, and that is what is tested.
  const r = spawnSync('bash', ['-e', '-c', script], {
    cwd: gitDir,
    encoding: 'utf8',
    env: {
      PATH: `${binDir}:${process.env.PATH ?? ''}`,
      HOME: tmp,
      AZ_FIXTURE: fx,
      AZ_COUNTER: path.join(tmp, `counter${n}`),
      GITHUB_WORKSPACE: REPO,
      CONTAINER_APP_NAME: 'app-ppbf-production',
      RESOURCE_GROUP: 'rg-test',
      ...env,
    } as unknown as NodeJS.ProcessEnv,
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

// ---- the rollback guard: both copies, the same text but for the input.
const GUARD = 'Refuse a Rollback Nobody Asked For';
const guards = [
  { file: DP, job: 'build-and-deploy', workflow: 'deploy-production' },
  { file: ROA, job: 'production', workflow: 'release-one-approval' },
];

function guard(which: typeof guards[number], versions: Version[], latest: string, incoming: string, inDigest: string,
  /** `list: null` makes the az call itself fail; a string is its answer. */
  opts: { allow?: string; fixed?: string; list?: string | null } = {}): Run {
  return run(runOf(which.file, which.job, GUARD), {
    INCOMING_SHA: incoming,
    INCOMING_DIGEST: inDigest,
    ALLOW_ROLLBACK: opts.allow ?? 'NO',
    FIXED_AFTER_GO_BACK: which.workflow === 'deploy-production' ? (opts.fixed ?? '') : '',
    GITHUB_WORKFLOW: which.workflow,
  }, { list: opts.list !== undefined ? opts.list : JSON.stringify(versions), latest });
}

const dp = guards[0];
const roa = guards[1];

describe('the rollback guard reads the version that serves', () => {
  test.each(guards)('$workflow: an ordinary step forward from the one serving version passes', (g) => {
    const r = guard(g, [v('r1', 1, ...STOPPED, C.c2, D.c2), v('r2', 2, ...SERVING, C.c3, D.c3)], 'r2', C.c4, D.c4);
    expect(r.out).toMatch(/compared with  : r2 \(serving\)/);
    expect(r.out).toMatch(/not an ancestor of what is running\. Proceeding/);
    expect(r.status).toBe(0);
  });

  test.each(guards)('$workflow: the newest version failed and an older one serves: the older one is what runs', (g) => {
    // Y = c4 was released and never started; c3 still serves. Not a go-back:
    // releasing c4 again, or a fix on it, is an ordinary retry.
    const list = [v('r2', 2, ...SERVING, C.c3, D.c3), v('r3', 3, ...FAILED, C.c4, D.c4)];
    for (const incoming of [C.c4, C.c5]) {
      const r = guard(g, list, 'r3', incoming, D.x);
      expect(r.out).toMatch(/compared with  : r2 \(serving\)/);
      expect(r.out).toMatch(/running commit : [0-9a-f]{40}/);
      expect(r.out).not.toMatch(/GONE BACK/);
      expect(r.status).toBe(0);
    }
  });

  test.each(guards)('$workflow: the blind spot: a failed copy of X on top does not make "same image already running"', (g) => {
    // Y = c4 serves; a go-back copy of c3 was made and failed. Before this
    // change the guard read the newest version's image (c3's) and let c3 out
    // with NO as "same image". Now it reads c4, serving, and calls c3 a
    // rollback that nobody asked for.
    const list = [v('r2', 2, ...STOPPED, C.c3, D.c3), v('r3', 3, ...SERVING, C.c4, D.c4), v('r4', 4, ...FAILED, C.c3, D.c3)];
    const r = guard(g, list, 'r4', C.c3, D.c3);
    expect(r.out).toMatch(/REFUSING A SILENT ROLLBACK/);
    expect(r.out).not.toMatch(/GONE BACK/);
    expect(r.status).toBe(1);
  });

  test.each(guards)('$workflow: two versions Running and Healthy at once: refused, showing the states read', (g) => {
    const r = guard(g, [v('r2', 2, ...SERVING, C.c3, D.c3), v('r3', 3, ...SERVING, C.c4, D.c4)], 'r3', C.c5, D.c5);
    expect(r.out).toMatch(/2 versions read Running and Healthy at once/);
    expect(r.out).toMatch(/States read/);
    expect(r.out).toMatch(/r2 .* Running Healthy/);
    expect(r.status).toBe(1);
  });

  test.each(guards)('$workflow: none Healthy: compared with the newest, as before, so a repair can go out', (g) => {
    // c4 started and then went bad (one copy failing its readiness check
    // makes the version Unhealthy); its repair c5 must still be releasable.
    const list = [v('r2', 2, ...STOPPED, C.c3, D.c3), v('r3', 3, 'Running', 'Unhealthy', C.c4, D.c4)];
    const r = guard(g, list, 'r3', C.c5, D.c5);
    expect(r.out).toMatch(/No version reads Running and Healthy\. Comparing with the newest version, r3/);
    expect(r.out).toMatch(/r3 .* Running Unhealthy/);
    expect(r.out).toMatch(/compared with  : r3 \(newest\)/);
    expect(r.status).toBe(0);
  });

  test.each(guards)('$workflow: running at its largest size and Healthy counts as serving', (g) => {
    const list = [v('r2', 2, 'RunningAtMaxScale', 'Healthy', C.c3, D.c3), v('r3', 3, ...FAILED, C.c4, D.c4)];
    const r = guard(g, list, 'r3', C.c4, D.c4);
    expect(r.out).toMatch(/compared with  : r2 \(serving\)/);
    expect(r.status).toBe(0);
    // Degraded is not.
    const d = guard(g, [v('r2', 2, 'Degraded', 'Healthy', C.c3, D.c3), v('r3', 3, ...FAILED, C.c4, D.c4)], 'r3', C.c5, D.c5);
    expect(d.out).toMatch(/compared with  : r3 \(newest\)/);
  });

  test.each(guards)('$workflow: a list that cannot be read is a refusal, never an empty answer', (g) => {
    const cases: Array<[string | null, RegExp]> = [
      [null, /Could not read the version list of app-ppbf-production/],
      ['not json', /could not be read as JSON/],
      ['', /could not be read as JSON/],
      ['[]', /came back empty or was not a list/],
      ['{}', /came back empty or was not a list/],
      [JSON.stringify([{ name: 'r1' }]), /has no name or no creation time/],
    ];
    for (const [list, reason] of cases) {
      const r = guard(g, [], 'r1', C.c5, D.c5, { list });
      expect({ list, status: r.status }).toEqual({ list, status: 1 });
      expect(r.out).toMatch(reason);
    }
  });

  test.each(guards)('$workflow: a newest version missing from the list is refused, whether or not one serves', (g) => {
    // The list and latestRevisionName are two reads; a version made between
    // them must not skip the newest-version check without a word.
    for (const list of [[v('r2', 2, ...STOPPED, C.c3, D.c3)], [v('r2', 2, ...SERVING, C.c3, D.c3)]]) {
      const r = guard(g, list, 'r9', C.c5, D.c5);
      expect(r.out).toMatch(/The newest version r9 is not in the list\. A version may have been made between the two reads/);
      expect(r.out).not.toMatch(/compared with/);
      expect(r.status).toBe(1);
    }
  });

  test.each(guards)('$workflow: the newest version still counts: a stale commit between the serving and the newest is refused', (g) => {
    // c3 serves; c5 was just released and is still starting. A stale
    // dispatch of c4 (older than c5, newer than c3) must not pass by being
    // compared with c3 alone. That is the 2026-08-03 shape the old guard caught.
    const list = [v('r2', 2, ...SERVING, C.c3, D.c3), v('r3', 3, 'Processing', 'None', C.c5, D.c5)];
    const no = guard(g, list, 'r3', C.c4, D.c4);
    expect(no.out).toMatch(/compared with  : r2 \(serving\)/);
    expect(no.out).toMatch(/REFUSING A SILENT ROLLBACK/);
    expect(no.out).toMatch(/newest version, r3 \(Processing\/None\), carries [0-9a-f]{40}/);
    expect(no.status).toBe(1);
    const yes = guard(g, list, 'r3', C.c4, D.c4, { allow: 'YES' });
    expect(yes.out).toMatch(/is an ancestor of the newest version's [0-9a-f]{40}\. Proceeding because allow_rollback=YES/);
    expect(yes.status).toBe(0);
    // Releasing the newest commit again, or a commit that is not older than
    // it, is not held back by this check.
    for (const incoming of [C.c5, C.s1]) {
      const r = guard(g, list, 'r3', incoming, D.x);
      expect(r.out).not.toMatch(/newest version, r3/);
      expect(r.status).toBe(0);
    }
  });

  test.each(guards)('$workflow: the newest version check: git cannot say, so refused', (g) => {
    // A release commit git does not have: the check against the newest
    // version cannot be answered, and that is a refusal, never a pass.
    const list = [v('r2', 2, ...SERVING, C.c3, D.c3), v('r3', 3, 'Processing', 'None', C.c5, D.c5)];
    const r = guard(g, list, 'r3', NOT_HERE, D.x);
    expect(r.out).toMatch(/git could not say whether f{40} is older than [0-9a-f]{40}\. Refusing/);
    expect(r.status).toBe(1);
  });

  test.each(guards)('$workflow: a field holding a line break is refused, so one value cannot write another', (g) => {
    for (const bad of [
      v('r2\nREF_SHA=' + C.c1, 2, ...SERVING, C.c3, D.c3),
      v('r2', 2, ...SERVING, C.c3, `${D.c3}\nWENT_BACK_FROM=`),
      v('r2', 2, ...SERVING, `${C.c3}\r`, D.c3),
    ]) {
      const r = guard(g, [bad], 'r2', C.c4, D.c4);
      expect(r.out).toMatch(/holds a line break\. Refusing/);
      expect(r.status).toBe(1);
    }
  });

  test.each(guards)('$workflow: a state that is not text is refused, so it cannot write another value either', (g) => {
    // c3 serves; a stale dispatch of c2 arrives. The newest version's health
    // comes back as a list holding a line break. Written out as text, it
    // would add REF_SHA= and REF_IMAGE= lines naming c2's image, and the guard
    // would read "same image already running".
    const forged = [`x\nREF_SHA=\nREF_IMAGE=acr.example/ppbf-frontend@${D.c2}`] as unknown as string;
    const list = [v('r2', 2, ...SERVING, C.c3, D.c3), v('r3', 3, 'Processing', forged, null, D.x)];
    const r = guard(g, list, 'r3', C.c2, D.c2);
    expect(r.out).toMatch(/has a state that is not text\. Refusing/);
    expect(r.out).not.toMatch(/Same image already running/);
    expect(r.status).toBe(1);
    // Control: the same list with a plain state is the silent rollback it is.
    const plain = guard(g, [v('r2', 2, ...SERVING, C.c3, D.c3), v('r3', 3, 'Processing', 'None', null, D.x)], 'r3', C.c2, D.c2);
    expect(plain.out).toMatch(/REFUSING A SILENT ROLLBACK/);
    expect(plain.status).toBe(1);
  });

  test.each(guards)('$workflow: a newest version with no commit label here: the newest-version check says it cannot run', (g) => {
    // c3 serves; the newest version carries no label, or a commit this
    // repository does not have. The check is not skipped without a word.
    for (const label of [null, NOT_HERE]) {
      const list = [v('r2', 2, ...SERVING, C.c3, D.c3), v('r3', 3, 'Processing', 'None', label, D.x)];
      const r = guard(g, list, 'r3', C.c4, D.c4);
      expect(r.out).toMatch(/::warning::The newest version, r3 \(Processing\/None\), carries .* which is not a commit in this repository's history/);
      expect(r.out).toMatch(/compared with  : r2 \(serving\)/);
      expect(r.status).toBe(0);
    }
    // No warning when the newest is the serving one.
    const one = guard(g, [v('r2', 2, ...SERVING, null, D.c3)], 'r2', C.c4, D.c4);
    expect(one.out).not.toMatch(/The newest version, r2/);
  });

  test('the whole answer is never asked for: the list query names six fields', () => {
    for (const g of guards) {
      const text = runOf(g.file, g.job, GUARD);
      const query = text.match(/--query "(\[\]\.\{[^"]+\})"/);
      expect(query).not.toBeNull();
      const fields = [...(query as RegExpMatchArray)[1].matchAll(/(\w+):/g)].map((m) => m[1]);
      expect(fields).toEqual(['name', 'created', 'running', 'health', 'image', 'label']);
      // No az call in the step prints its answer whole.
      expect(text).not.toMatch(/containerapp (revision )?(list|show)[^\n]*\n?[^\n]*-o json[^\n]*\|\s*tee/);
      expect(text).not.toMatch(/echo "\$VERSIONS"|printf '%s\\n' "\$VERSIONS"/);
    }
  });
});

// OVERWATCH 7750522400 on #2805 (review ROUND-55, 55-N1): a git error in the
// last ancestry check (incoming against running) refused nothing: a bare `if`
// read exit 128 as "not older" and the run went on. release-one-approval now
// refuses it; deploy-production keeps the bare `if` until PR c2, so its run
// still goes on, which shows the old line is what this test catches.
describe('a git error in the incoming-against-running check refuses (release-one-approval; deploy-production in c2)', () => {
  const failBin = path.join(tmp, 'git-fails');
  const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  fs.mkdirSync(failBin, { recursive: true });
  // Exit 128 for `merge-base --is-ancestor <any> <GIT_FAILS_FOR>` only; every other call is the real git.
  fs.writeFileSync(path.join(failBin, 'git'), `#!/bin/sh
if [ "$1" = merge-base ] && [ "$2" = --is-ancestor ] && [ "$4" = "$GIT_FAILS_FOR" ]; then
  echo "fatal: stand-in git error" >&2; exit 128
fi
exec ${realGit} "$@"
`, { mode: 0o755 });
  const list = [v('r1', 1, ...STOPPED, C.c2, D.c2), v('r2', 2, ...SERVING, C.c3, D.c3)];
  const failing = (g: typeof guards[number], incoming: string, allow = 'NO'): Run => run(runOf(g.file, g.job, GUARD), {
    PATH: `${failBin}:${binDir}:${process.env.PATH ?? ''}`, GIT_FAILS_FOR: C.c3,
    INCOMING_SHA: incoming, INCOMING_DIGEST: D.x, ALLOW_ROLLBACK: allow,
    FIXED_AFTER_GO_BACK: '', GITHUB_WORKFLOW: g.workflow,
  }, { list: JSON.stringify(list), latest: 'r2' });

  test('release-one-approval: exit 128 refuses and names the two commits, with or without YES', () => {
    for (const allow of ['NO', 'YES']) {
      const r = failing(roa, C.c4, allow);
      expect(r.out).toContain(`git could not say whether ${C.c4} is older than ${C.c3} (exit 128). Refusing.`);
      expect(r.status).toBe(1);
    }
  });

  test('release-one-approval: without the stand-in, the same release goes on (the refusal above comes from the stand-in)', () => {
    const r = run(runOf(ROA, 'production', GUARD), {
      INCOMING_SHA: C.c4, INCOMING_DIGEST: D.x, ALLOW_ROLLBACK: 'NO', FIXED_AFTER_GO_BACK: '', GITHUB_WORKFLOW: 'release-one-approval',
    }, { list: JSON.stringify(list), latest: 'r2' });
    expect(r.out).toMatch(/not an ancestor of what is running\. Proceeding/);
    expect(r.status).toBe(0);
  });

  test('release-one-approval: 0 and 1 still mean older and not older', () => {
    expect(guard(roa, list, 'r2', C.c2, D.x).out).toMatch(/REFUSING A SILENT ROLLBACK/);
    expect(guard(roa, list, 'r2', C.c2, D.x).status).toBe(1);
    expect(guard(roa, list, 'r2', C.c2, D.x, { allow: 'YES' }).out).toMatch(/ROLLBACK: .* Proceeding because allow_rollback=YES/);
    expect(guard(roa, list, 'r2', C.c5, D.x).status).toBe(0);
  });

  test('deploy-production, unchanged in c1: the same git error still reads as "not older" and goes on (fixed in c2)', () => {
    const r = failing(dp, C.c4);
    expect(r.out).toMatch(/not an ancestor of what is running\. Proceeding/);
    expect(r.status).toBe(0);
  });
});

describe('after a go-back, the same fault does not go out again by itself', () => {
  // Gone back by hand from Y = c4 to X = c3: a copy of c3 serves, made after c4.
  const wentBack = [
    v('r2', 2, ...STOPPED, C.c3, D.c3),
    v('r3', 3, ...STOPPED, C.c4, D.c4),
    v('r4', 4, ...SERVING, C.c3, D.c3),
  ];

  test.each(guards)('$workflow: a normal release that still holds Y is refused, and the message does not say Y was live', (g) => {
    const r = guard(g, wentBack, 'r4', C.c5, D.c5);
    expect(r.out).toMatch(new RegExp(`GONE BACK: production went back from ${C.c4} to ${C.c3}`));
    expect(r.out).toMatch(/this list cannot tell whether it ever served/);
    expect(r.out).toMatch(/hold all releases/);
    expect(r.out).toMatch(new RegExp(`REFUSING: ${C.c5} still contains ${C.c4}`));
    expect(r.out).not.toMatch(/was live|served traffic/);
    expect(r.status).toBe(1);
  });

  test('deploy-production: naming Y lets the release out, as a normal one, not a rollback', () => {
    const r = guard(dp, wentBack, 'r4', C.c5, D.c5, { fixed: C.c4 });
    expect(r.out).toMatch(/That is the operator's word, not a proof\. Proceeding/);
    expect(r.out).not.toMatch(/ROLLBACK/);
    expect(r.out).toMatch(/not an ancestor of what is running\. Proceeding/);
    expect(r.status).toBe(0);
  });

  test('deploy-production: the message says how to name it', () => {
    const r = guard(dp, wentBack, 'r4', C.c5, D.c5);
    expect(r.out).toMatch(new RegExp(`dispatch again with fixed_after_go_back=${C.c4}`));
  });

  test('release-one-approval: it cannot name Y, so it refuses and points to deploy-production', () => {
    const r = guard(roa, wentBack, 'r4', C.c5, D.c5);
    expect(r.out).toMatch(new RegExp(`This workflow cannot name it\\..*release with deploy-production and fixed_after_go_back=${C.c4}`));
    expect(r.status).toBe(1);
  });

  test('deploy-production: the input naming another commit, a short SHA or upper case: refused', () => {
    for (const fixed of [C.c3, C.c5, C.c4.slice(0, 12), C.c4.toUpperCase(), `${C.c4} `]) {
      const r = guard(dp, wentBack, 'r4', C.c5, D.c5, { fixed });
      expect({ fixed, status: r.status }).toEqual({ fixed, status: 1 });
    }
    // The shape is checked on its own, before anything is compared.
    for (const fixed of [C.c4.slice(0, 12), C.c4.toUpperCase(), `${C.c4} `, 'main']) {
      const r = guard(dp, [v('r2', 2, ...SERVING, C.c3, D.c3)], 'r2', C.c4, D.c4, { fixed });
      expect(r.out).toMatch(/fixed_after_go_back must be a full 40-character commit SHA in lower case, or empty/);
      expect(r.status).toBe(1);
    }
  });

  test('deploy-production: naming Y for a release that does not contain Y: refused', () => {
    // Re-applying X while gone back needs no name; naming one is a mistake.
    const r = guard(dp, wentBack, 'r4', C.c3, D.x, { fixed: C.c4 });
    expect(r.out).toMatch(new RegExp(`fixed_after_go_back is set, but ${C.c3} does not contain ${C.c4}\\. Leave it empty`));
    expect(r.status).toBe(1);
  });

  test.each(guards)('$workflow: git cannot say whether the release contains Y: refused, not waved through', (g) => {
    const r = guard(g, wentBack, 'r4', NOT_HERE, D.x);
    expect(r.out).toMatch(/git could not say whether/);
    expect(r.status).toBe(1);
  });

  test('deploy-production: naming Y when no go-back happened: refused', () => {
    const plain = [v('r2', 2, ...STOPPED, C.c3, D.c3), v('r3', 3, ...SERVING, C.c4, D.c4)];
    const r = guard(dp, plain, 'r3', C.c5, D.c5, { fixed: C.c4 });
    expect(r.out).toMatch(/production has not gone back from any commit\. Leave it empty/);
    expect(r.status).toBe(1);
  });

  test.each(guards)('$workflow: the go-back copy of X failed while Y serves: the app did not go back', (g) => {
    const list = [v('r2', 2, ...STOPPED, C.c3, D.c3), v('r3', 3, ...SERVING, C.c4, D.c4), v('r4', 4, ...FAILED, C.c3, D.c3)];
    const r = guard(g, list, 'r4', C.c5, D.c5);
    expect(r.out).not.toMatch(/GONE BACK/);
    expect(r.status).toBe(0);
  });

  test.each(guards)('$workflow: a first fix Z failed after the go-back: still gone back, Y must be named again', (g) => {
    const list = [...wentBack, v('r5', 5, ...FAILED, C.c5, D.c5)];
    const r = guard(g, list, 'r5', C.c5, D.c5);
    expect(r.out).toMatch(new RegExp(`went back from ${C.c4}`));
    expect(r.status).toBe(1);
    if (g === dp) expect(guard(g, list, 'r5', C.c5, D.c5, { fixed: C.c4 }).status).toBe(0);
  });

  test.each(guards)('$workflow: Y never started and a clean copy of X was put over it by hand: refused, without claiming Y was live', (g) => {
    const list = [v('r2', 2, ...STOPPED, C.c3, D.c3), v('r3', 3, ...STOPPED, C.c4, D.c4), v('r4', 4, ...SERVING, C.c3, D.c3)];
    const r = guard(g, list, 'r4', C.c5, D.c5);
    expect(r.out).toMatch(/this list cannot tell whether it ever served/);
    expect(r.status).toBe(1);
  });

  test('back two releases at once: the newest one gone back from is the one to name', () => {
    const list = [
      v('r1', 1, ...STOPPED, C.c2, D.c2), v('r2', 2, ...STOPPED, C.c3, D.c3),
      v('r3', 3, ...STOPPED, C.c4, D.c4), v('r4', 4, ...SERVING, C.c2, D.c2),
    ];
    expect(guard(dp, list, 'r4', C.c5, D.c5).out).toMatch(new RegExp(`went back from ${C.c4} to ${C.c2}`));
    expect(guard(dp, list, 'r4', C.c5, D.c5, { fixed: C.c3 }).status).toBe(1);
    expect(guard(dp, list, 'r4', C.c5, D.c5, { fixed: C.c4 }).status).toBe(0);
  });

  test.each(guards)('$workflow: the same image applied again while gone back still works', (g) => {
    const r = guard(g, wentBack, 'r4', C.c3, D.c3);
    expect(r.out).toMatch(/Same image already running/);
    expect(r.status).toBe(0);
  });

  test('a go-back while already gone back still works with YES, and is refused with NO', () => {
    expect(guard(dp, wentBack, 'r4', C.c2, D.c2, { allow: 'YES' }).out).toMatch(/ROLLBACK: .* Proceeding because allow_rollback=YES/);
    expect(guard(dp, wentBack, 'r4', C.c2, D.c2, { allow: 'YES' }).status).toBe(0);
    expect(guard(dp, wentBack, 'r4', C.c2, D.c2).status).toBe(1);
  });

  test.each(guards)('$workflow: a label that is not a commit here, or none, is ignored as a go-back', (g) => {
    const list = [v('r1', 1, ...STOPPED, NOT_HERE, D.x), v('r2', 2, ...STOPPED, null, D.c2), v('r3', 3, ...SERVING, C.c3, D.c3)];
    const r = guard(g, list, 'r3', C.c4, D.c4);
    expect(r.out).toMatch(/not a commit here, ignored: r1/);
    expect(r.out).not.toMatch(/GONE BACK/);
    expect(r.status).toBe(0);
  });

  test('a commit off main above the serving one is not a go-back from main (only descendants count)', () => {
    const list = [v('r1', 1, ...STOPPED, C.s1, D.x), v('r2', 2, ...SERVING, C.c3, D.c3)];
    const r = guard(dp, list, 'r2', C.c4, D.c4);
    expect(r.out).not.toMatch(/GONE BACK/);
    expect(r.status).toBe(0);
  });
});

describe('done-when 1: a normal release (NO) reads as it did, except where the version list differs from the app settings', () => {
  // The rollback guard's text as it stood on origin/main 470ea387, before this
  // lane: it read the image and the label from the app's own settings.
  const BEFORE = fs.readFileSync(path.join(__dirname, '__fixtures__/rollbackGuardBefore.sh'), 'utf8');

  // One serving version that is also the newest: the app settings and the
  // version list say the same thing. Every branch of the old guard must give
  // the same verdict and the same words.
  const cases: Array<{ label: string; sha: string | null; image: string; incoming: string; inDigest: string; allow: string }> = [
    { label: 'step forward', sha: C.c3, image: D.c3, incoming: C.c4, inDigest: D.c4, allow: 'NO' },
    { label: 'same image', sha: C.c3, image: D.c3, incoming: C.c3, inDigest: D.c3, allow: 'NO' },
    { label: 'same commit, other image', sha: C.c3, image: D.c3, incoming: C.c3, inDigest: D.x, allow: 'NO' },
    { label: 'silent rollback', sha: C.c3, image: D.c3, incoming: C.c2, inDigest: D.c2, allow: 'NO' },
    { label: 'asked-for rollback', sha: C.c3, image: D.c3, incoming: C.c2, inDigest: D.c2, allow: 'YES' },
    { label: 'no label', sha: null, image: D.c3, incoming: C.c4, inDigest: D.c4, allow: 'NO' },
    { label: 'label not here', sha: NOT_HERE, image: D.c3, incoming: C.c4, inDigest: D.c4, allow: 'NO' },
    { label: 'side branch', sha: C.s1, image: D.x, incoming: C.c4, inDigest: D.c4, allow: 'NO' },
  ];
  test.each(cases)('$label', ({ sha, image, incoming, inDigest, allow }) => {
    const env = { INCOMING_SHA: incoming, INCOMING_DIGEST: inDigest, ALLOW_ROLLBACK: allow, FIXED_AFTER_GO_BACK: '', GITHUB_WORKFLOW: 'deploy-production' };
    const before = run(BEFORE, env, { appImage: `acr.example/ppbf-frontend@${image}`, appSha: sha ?? '' });
    const after = run(runOf(DP, 'build-and-deploy', GUARD), env, {
      list: JSON.stringify([v('r1', 1, ...STOPPED, C.c1, D.c1), v('r2', 2, ...SERVING, sha, image)]), latest: 'r2',
    });
    const verdict = (text: string): string[] => text.split('\n').filter((l) => /^::(error|warning)::|Proceeding|re-apply|Allowed/.test(l)
      && !/^::warning::No version reads/.test(l));
    expect(after.status).toBe(before.status);
    expect(verdict(after.out)).toEqual(verdict(before.out));
  });
});

// ---- the four waits
const WAITS = [
  { label: 'deploy-production', file: DP, job: 'build-and-deploy', name: 'Wait For Promoted Revision To Take Traffic', digest: true },
  { label: 'release-one-approval production', file: ROA, job: 'production', name: 'Wait For Promoted Revision To Take Traffic', digest: true },
  { label: 'deploy-staging', file: STG, job: 'deploy-and-gate', name: 'Wait For New Revision To Take Traffic', digest: false },
  { label: 'release-one-approval staging', file: ROA, job: 'staging', name: 'Wait For New Revision To Take Traffic', digest: false },
];
const RUN_ID = '4242-1';

function wait(w: typeof WAITS[number], states: string[], revRun = RUN_ID, revImage = `acr.example/ppbf-frontend@${D.c5}`): Run {
  return run(runOf(w.file, w.job, w.name), { RELEASE_DIGEST: D.c5, RELEASE_RUN: RUN_ID },
    { latest: 'r9', revRun, revImage, states });
}

describe('the waits: this run\'s version, Running, all the traffic, and Healthy', () => {
  test.each(WAITS)('$label: Running 100 Healthy passes', (w) => {
    expect(wait(w, ['Running 100 Healthy']).status).toBe(0);
  });

  test.each(WAITS)('$label: Running 100 and not Healthy keeps waiting, then fails', (w) => {
    for (const health of ['Unhealthy', 'None', '']) {
      const r = wait(w, [`Running 100 ${health}`.trim()]);
      expect({ health, status: r.status }).toEqual({ health, status: 1 });
      expect(r.out).toMatch(/did not reach Running\/100% traffic and Healthy within 5 minutes/);
      expect(r.out).toMatch(/ 60: Running 100/);
    }
  });

  test.each(WAITS)('$label: an unreadable answer never passes', (w) => {
    for (const states of [[''], ['garbage'], ['100 Running Healthy'], ['Healthy 100 Running']]) {
      expect(wait(w, states).status).toBe(1);
    }
  });

  test.each(WAITS)('$label: Unhealthy at first, then Healthy, passes', (w) => {
    const r = wait(w, ['Activating 0 None', 'Running 100 Unhealthy', 'Running 100 Healthy']);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/ 3: Running 100 Healthy/);
  });

  test.each(WAITS)('$label: az fails once inside the loop, then answers Running 100 Healthy: passes', (w) => {
    // GitHub's `bash -e` has no pipefail, so `READ="$(az ... | tr ...)"`
    // after a failed az is an empty answer and the loop goes on.
    const r = wait(w, ['AZ-FAILS', 'Running 100 Healthy']);
    expect(r.out).toMatch(/az: failed/);
    expect(r.out).toMatch(/ 2: Running 100 Healthy/);
    expect(r.status).toBe(0);
  });

  test.each(WAITS)('$label: a newest version that is not this run\'s is refused before its state is read', (w) => {
    for (const revRun of ['4242-0', '1111-1', '']) {
      const r = wait(w, ['Running 100 Healthy'], revRun);
      expect({ revRun, status: r.status }).toEqual({ revRun, status: 1 });
      expect(r.out).toMatch(/was not made by this run/);
      expect(r.out).not.toMatch(/ 1: Running/);
    }
  });

  test.each(WAITS.filter((w) => w.digest))('$label: the digest check still stands', (w) => {
    const r = wait(w, ['Running 100 Healthy'], RUN_ID, `acr.example/ppbf-frontend@${D.c4}`);
    expect(r.out).toMatch(/does not carry the promoted digest/);
    expect(r.status).toBe(1);
  });
});

describe('every deploy step stamps this run\'s mark; staging carries the label', () => {
  const DEPLOYS = [
    { file: DP, job: 'build-and-deploy', name: 'Deploy Tested Digest to Azure Container App (Production)', label: '"$CONFIRM_SHA"' },
    { file: ROA, job: 'production', name: 'Deploy Tested Digest to Azure Container App (Production)', label: '"$CONFIRM_SHA"' },
    { file: STG, job: 'deploy-and-gate', name: 'Deploy to Azure Container App', label: '"$RELEASE_SHA"' },
    { file: ROA, job: 'staging', name: 'Deploy to Azure Container App', label: '"$RELEASE_SHA"' },
  ];
  test.each(DEPLOYS)('$file $job: PPBF_RELEASE_RUN and PPBF_RELEASE_SHA in its one update', ({ file, job, name, label }) => {
    const lines = jobText(read(file), job).split('\n');
    const start = lines.indexOf(`      - name: ${name}`);
    let end = start + 1;
    while (end < lines.length && !/^ {6}- name: /.test(lines[end])) end += 1;
    const step = lines.slice(start, end).filter((l) => !/^\s*#/.test(l)).join('\n');
    expect(step).toContain('          RELEASE_RUN: ${{ github.run_id }}-${{ github.run_attempt }}');
    expect(step).toContain('              PPBF_RELEASE_RUN="$RELEASE_RUN" \\');
    expect(step).toContain(`              PPBF_RELEASE_SHA=${label} \\`);
    if (label === '"$RELEASE_SHA"') expect(step).toContain('          RELEASE_SHA: ${{ github.sha }}');
  });
});
