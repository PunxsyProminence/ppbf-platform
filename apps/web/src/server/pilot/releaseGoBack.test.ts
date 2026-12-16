import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Lane GOBACK-1, PR c1 (OVERWATCH GO 7749264932 on #2805): what `guard` checks
 * for allow_rollback=YES before anyone approves, `release-one-approval`
 * refusing YES, and `build-and-deploy` still refusing YES until PR c2.
 *
 * METHOD. As releaseServingVersion.test.ts: each test runs the REAL `run:` text
 * of the workflow step under `bash -e` (GitHub's shell for a step with no
 * `shell:`), with the step's own `env:` filled in from the expressions it
 * names, a stand-in `gh` that answers from recorded run and job lists, and a
 * small real git history built here. Nothing talks to GitHub or Azure. The
 * compare and check halves need a Postgres; they are tested in
 * apps/web/scripts/schema-catalog-compare.pg.test.ts.
 *
 * NEGATIVE CONTROL. GOBACK_WORKFLOW_DIR points the suite at another copy of
 * the workflows (origin/main's, for the PR's record); the new behaviour then
 * fails.
 *
 * WHAT THIS CANNOT SHOW. That GitHub's run list filters by `status=success`
 * as the stand-in does, and names jobs and steps as recorded here, was read
 * from the live API for deploy-production (213 completed runs, 2026-12-15),
 * not here. release-one-approval has no runs yet, so its job and step names
 * are read from the workflow file.
 */
const REPO = path.resolve(__dirname, '../../../../..');
const WORKFLOW_DIR = process.env.GOBACK_WORKFLOW_DIR ?? path.join(REPO, '.github/workflows');
const read = (file: string): string => fs.readFileSync(path.join(WORKFLOW_DIR, file), 'utf8').replace(/\r\n/g, '\n');

const DP = 'deploy-production.yml';
const ROA = 'release-one-approval.yml';
const WAIT = 'Wait For Promoted Revision To Take Traffic';
const DEPLOY = 'Deploy Tested Digest to Azure Container App (Production)';
/** A child's whole environment, as spawnSync takes it. */
const asEnv = (e: Record<string, string | undefined>): NodeJS.ProcessEnv => e as unknown as NodeJS.ProcessEnv;

function jobText(workflow: string, job: string): string {
  const lines = workflow.split('\n');
  const start = lines.indexOf(`  ${job}:`);
  if (start === -1) throw new Error(`no job named ${job}`);
  let end = start + 1;
  while (end < lines.length && !(/^ {0,2}\S/.test(lines[end]) && !/^\s*#/.test(lines[end]))) end += 1;
  return lines.slice(start, end).join('\n');
}

/** The lines of the one step with this name in this job. */
function stepLines(file: string, job: string, name: string): string[] {
  const lines = jobText(read(file), job).split('\n');
  const at = lines.filter((l) => l === `      - name: ${name}`);
  if (at.length !== 1) throw new Error(`${file} ${job}: expected one step "${name}", found ${at.length}`);
  const start = lines.indexOf(`      - name: ${name}`);
  let end = start + 1;
  while (end < lines.length && !/^ {6}- name: /.test(lines[end]) && !/^ {6}# /.test(lines[end])) end += 1;
  return lines.slice(start, end);
}
const stepNames = (file: string, job: string): string[] => jobText(read(file), job).split('\n')
  .filter((l) => /^ {6}- name: /.test(l)).map((l) => l.replace(/^ {6}- name: /, ''));

/** The step's `run:` text: a `run: |` block dedented, or a one-line `run:`. */
function runOf(file: string, job: string, name: string): string {
  const step = stepLines(file, job, name);
  const one = step.find((l) => /^ {8}run: (?!\|)/.test(l));
  if (one) return one.replace(/^ {8}run: /, '');
  const runAt = step.indexOf('        run: |');
  if (runAt === -1) throw new Error(`${name} has no run`);
  const body: string[] = [];
  for (const line of step.slice(runAt + 1)) {
    if (line.trim() !== '' && !/^ {10}/.test(line)) break;
    body.push(line.replace(/^ {10}/, ''));
  }
  return body.join('\n');
}

/** The step's `env:`, each `${{ expr }}` replaced from ctx; an expression ctx does not know fails the test. */
function envOf(file: string, job: string, name: string, ctx: Record<string, string>): Record<string, string> {
  const step = stepLines(file, job, name);
  const at = step.indexOf('        env:');
  const out: Record<string, string> = {};
  if (at === -1) return out;
  for (const line of step.slice(at + 1)) {
    if (/^ {10}#/.test(line)) continue;
    const m = /^ {10}([A-Z0-9_]+): (.*)$/.exec(line);
    if (!m) break;
    out[m[1]] = m[2].replace(/\$\{\{ ([^}]+?) \}\}/g, (_x, expr: string) => {
      if (!(expr in ctx)) throw new Error(`${name}: no value for ${expr}`);
      return ctx[expr];
    });
  }
  return out;
}
/** The script text with `${{ expr }}` replaced from ctx, as GitHub does before the shell sees it. */
const expand = (script: string, ctx: Record<string, string>): string => script.replace(/\$\{\{ ([^}]+?) \}\}/g, (_x, expr: string) => {
  if (!(expr in ctx)) throw new Error(`no value for ${expr}`);
  return ctx[expr];
});

// ---- a small real git history. c0 is old (for the 90-day message); c1..c6 on main; s1 beside it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ppbf-goback-c1-'));
const gitDir = path.join(tmp, 'repo');
const binDir = path.join(tmp, 'bin');
const gitEnv = (date: string) => ({
  ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@invalid', GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@invalid', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
});
const git = (date: string, ...args: string[]): string => execFileSync('git', args, { cwd: gitDir, encoding: 'utf8', env: gitEnv(date) }).trim();
fs.mkdirSync(path.join(gitDir, 'infra/azure'), { recursive: true });
git('2026-01-01T00:00:00Z', 'init', '-q', '-b', 'main');
const C: Record<string, string> = {};
const commit = (name: string, date: string, files: Record<string, string> = {}): void => {
  for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(gitDir, f), body);
  git(date, 'add', '-A');
  git(date, 'commit', '-q', '--allow-empty', '-m', `${name} change`);
  C[name] = git(date, 'rev-parse', 'HEAD');
};
// b.sql is long enough, and changed little enough, that git sees c4's move as a rename of it.
const B = Array.from({ length: 40 }, (_x, i) => `select ${i}; -- line ${i} of b`);
commit('c0', '2026-08-01T00:00:00Z', { 'infra/azure/a.sql': 'a0', 'infra/azure/b.sql': `${B.join('\n')}\n`, 'readme.txt': 'r0' });
commit('c1', '2026-12-01T00:00:00Z');
commit('c2', '2026-12-02T00:00:00Z', { 'readme.txt': 'r2' });
commit('c3', '2026-12-03T00:00:00Z', { 'infra/azure/b.sql': `${['select 0; -- changed', ...B.slice(1)].join('\n')}\n` });
// A rename: the reviewed list must name the file under both names.
fs.renameSync(path.join(gitDir, 'infra/azure/b.sql'), path.join(gitDir, 'infra/azure/b2.sql'));
commit('c4', '2026-12-04T00:00:00Z');
commit('c5', '2026-12-05T00:00:00Z', { 'infra/azure/a.sql': 'a5' });
commit('c6', '2026-12-06T00:00:00Z');
git('2026-12-06T00:00:00Z', 'checkout', '-q', '-b', 'side', C.c2);
commit('s1', '2026-12-06T00:00:00Z');
git('2026-12-06T00:00:00Z', 'checkout', '-q', 'main');
// The step runs `node scripts/release-go-back.mjs` from the checkout; this one is the repository's own.
fs.symlinkSync(path.join(REPO, 'scripts'), path.join(gitDir, 'scripts'));
const NOT_HERE = 'f'.repeat(40);
const FILES_C2 = 'infra/azure/a.sql infra/azure/b.sql infra/azure/b2.sql';

// ---- the stand-in gh: answers `gh api <path>` from a fixture, and logs each call.
fs.mkdirSync(binDir);
const GH = `#!/usr/bin/env node
const fs = require('fs');
const f = JSON.parse(fs.readFileSync(process.env.GH_FIXTURE, 'utf8'));
const a = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, a.join(' ') + '\\n');
const out = (v) => process.stdout.write(JSON.stringify(v));
if (a[0] !== 'api' || a.length !== 2) { process.stderr.write('gh stand-in: unexpected call: ' + a.join(' ') + '\\n'); process.exit(97); }
const p = a[1];
for (const bad of f.fail || []) if (p.includes(bad)) { process.stderr.write('HTTP 502: Bad Gateway (stand-in)\\n'); process.exit(1); }
for (const bad of f.garble || []) if (p.includes(bad)) { process.stdout.write('<html>'); process.exit(0); }
let m;
if (p === 'repos/o/r/git/ref/heads/main') out({ object: { sha: f.main } });
else if ((m = /^repos\\/o\\/r\\/actions\\/workflows\\/([a-z-]+\\.yml)\\/runs\\?(.*)$/.exec(p))) {
  const q = new URLSearchParams(m[2]);
  if (q.get('branch') !== 'main' || q.get('event') !== 'workflow_dispatch' || q.get('per_page') !== '100') { process.stderr.write('gh stand-in: unexpected query ' + m[2] + '\\n'); process.exit(98); }
  const all = (f.runs || []).filter((r) => r.file === m[1])
    .filter((r) => {
      // later: the run's status once any job list has been read (a re-run started in between).
      const st = (r.later && fs.existsSync(process.env.GH_FIXTURE + '.jobs-read') && r.later) || r.status || 'completed';
      if (q.get('status') === 'success') return st === 'completed' && r.conclusion === 'success';
      return st === q.get('status');
    })
    .sort((x, y) => y.created.localeCompare(x.created));
  const page = Number(q.get('page'));
  // shift: from page 2 on, the list as it is after this many new runs arrived (the first ones repeat).
  const shift = (page > 1 && f.shift && f.shift[m[1] + ' ' + q.get('status')]) || 0;
  const key = m[1] + ' ' + q.get('status');
  const count = (page > 1 && f.countLater && f.countLater[key]) || ((f.count && f.count[key]) ?? all.length);
  out({ total_count: count, workflow_runs: all.slice((page - 1) * 100 - shift, page * 100 - shift).map((r) => ({ id: r.id, run_number: r.number, display_title: r.title, head_sha: r.head, conclusion: r.conclusion, created_at: r.created })) });
} else if ((m = /^repos\\/o\\/r\\/actions\\/runs\\/(\\d+)\\/jobs\\?per_page=100&filter=all$/.exec(p))) {
  const r = (f.runs || []).find((x) => String(x.id) === m[1]);
  fs.writeFileSync(process.env.GH_FIXTURE + '.jobs-read', '');
  const attempts = r.attempts || [{ conclusion: r.conclusion, steps: r.steps }];
  const jobs = [{ name: 'launch', run_attempt: 1, conclusion: 'success', steps: [] }, ...attempts.map((a, i) => ({ name: r.job, run_attempt: i + 1, conclusion: a.conclusion, steps: a.steps }))];
  out({ total_count: (f.jobCount && f.jobCount[r.number]) ?? jobs.length, jobs });
} else { process.stderr.write('gh stand-in: unexpected path ' + p + '\\n'); process.exit(97); }
`;
fs.writeFileSync(path.join(binDir, 'gh'), GH, { mode: 0o755 });

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

interface Step { name: string; conclusion: string; completed_at?: string }
interface FxRun { file: string; id: number; number: number; title: string; head: string; conclusion: string; created: string; job: string; steps: Step[]; attempts?: Array<{ conclusion: string; steps: Step[] }>; status?: string; later?: string }
let ids = 1000;
const day = (d: number, h = 0): string => new Date(Date.UTC(2026, 11, d, h)).toISOString().replace('.000Z', 'Z');
const plus = (at: string, minutes: number): string => new Date(Date.parse(at) + minutes * 60000).toISOString().replace('.000Z', 'Z');
/** The deploy step 5 minutes after the run was made, the wait 10 minutes after (or at waitAt). */
const steps = (at: string, deployed: string, waited: string, waitAt?: string): Step[] => [
  { name: DEPLOY, conclusion: deployed, completed_at: plus(at, 5) }, { name: WAIT, conclusion: waited, completed_at: waitAt ?? plus(at, 10) }];
/** A deploy-production run that released `sha`, titled as this PR titles it. */
function dp(number: number, sha: string, at: string, o: { conclusion?: string; waited?: string; deployed?: string; title?: string; head?: string; waitAt?: string } = {}): FxRun {
  ids += 1;
  return {
    file: DP, id: ids, number, title: o.title ?? `deploy-production: release ${sha}`, head: o.head ?? C.c6, created: at,
    conclusion: o.conclusion ?? 'success', job: 'build-and-deploy',
    steps: steps(at, o.deployed ?? 'success', o.waited ?? 'success', o.waitAt),
  };
}
/** A release-one-approval run: it always releases its head. */
function roa(number: number, sha: string, at: string, o: { conclusion?: string; waited?: string; deployed?: string; waitAt?: string } = {}): FxRun {
  ids += 1;
  return {
    file: ROA, id: ids, number, title: 'release-one-approval', head: sha, created: at, conclusion: o.conclusion ?? 'success', job: 'production',
    steps: steps(at, o.deployed ?? 'success', o.waited ?? 'success', o.waitAt),
  };
}
/** c2 released on the 10th, c4 on the 12th, c5 (by release-one-approval) on the 13th: production runs c5. */
const history = (): FxRun[] => [dp(10, C.c2, day(10)), dp(11, C.c4, day(12)), roa(3, C.c5, day(13))];

interface Fixture { main?: string; runs?: FxRun[]; fail?: string[]; garble?: string[]; count?: Record<string, number>; jobCount?: Record<number, number>; shift?: Record<string, number>; countLater?: Record<string, number> }
interface Out { status: number | null; out: string; summary: string; output: string; gh: string[] }
let n = 0;
/** Runs one guard step's real text with the given inputs. */
function guardStep(name: string, inputs: { confirm_sha?: string; allow_rollback?: string; reviewed?: string; head?: string; attempt?: string },
  fixture: Fixture = {}, cwd = gitDir, now = '2026-12-15T00:00:00Z'): Out {
  n += 1;
  const fx = path.join(tmp, `fx${n}.json`);
  const log = path.join(tmp, `gh${n}.log`);
  const summary = path.join(tmp, `summary${n}.md`);
  const output = path.join(tmp, `output${n}.txt`);
  fs.writeFileSync(fx, JSON.stringify({ main: inputs.head ?? C.c6, runs: history(), ...fixture }));
  fs.writeFileSync(log, '');
  const ctx = {
    'inputs.confirm_sha': inputs.confirm_sha ?? C.c2, 'inputs.allow_rollback': inputs.allow_rollback ?? 'YES',
    'inputs.reviewed_schema_files': inputs.reviewed ?? FILES_C2, 'github.sha': inputs.head ?? C.c6,
    'github.token': 'stand-in-token', 'github.ref': 'refs/heads/main', 'inputs.release_digest': `sha256:${'a'.repeat(64)}`,
    'inputs.confirm_migrations': 'yes', 'runner.temp': tmp,
  };
  const r = spawnSync('bash', ['-e', '-c', expand(runOf(DP, 'guard', name), ctx)], {
    cwd,
    encoding: 'utf8',
    env: asEnv({
      PATH: `${binDir}:${process.env.PATH}`, HOME: tmp, GH_FIXTURE: fx, GH_LOG: log, GITHUB_REPOSITORY: 'o/r',
      GITHUB_RUN_ATTEMPT: inputs.attempt ?? '1', GITHUB_RUN_ID: '777', GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output, NOW: now,
      ...envOf(DP, 'guard', name, ctx),
    }),
  });
  const readOr = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
  return { status: r.status, out: `${r.stdout}${r.stderr}`, summary: readOr(summary), output: readOr(output), gh: readOr(log).split('\n').filter(Boolean) };
}
const CHECK = 'Check The Older Commit Was Released For A Go-Back';
const released = (inputs: Parameters<typeof guardStep>[1] = {}, fixture: Fixture = {}, now?: string) => guardStep(CHECK, inputs, fixture, gitDir, now);
const refusedWith = (r: Out, text: string): void => {
  expect(r.out).toContain(text);
  expect(r.out).toContain('::error::');
  expect(r.status).toBe(1);
};

describe('guard, allow_rollback=YES: the older commit was released, and what going back means', () => {
  test('c2, released by run 10, from c5, which production runs: goes on, and the summary says what it means', () => {
    const r = released();
    expect([r.status, r.out]).toEqual([0, expect.stringContaining(`## Going back from ${C.c5} to ${C.c2}`)]);
    expect(r.summary).toBe(r.out);
    expect(r.out).toContain('run 3 is the run whose wait step passed last');
    expect(r.out).toContain(`${C.c2} was last released by run 10 at ${day(10)}. It is 2 release(s) back; only the release just before ${C.c5} has already run on this database.`);
    expect(r.out).toContain("Main's settings stay: if a setting is the fault, going back does not help.");
    expect(r.out).toContain('Not checked by this run: data loaded since');
    expect(r.out).toContain('hold all releases');
    expect(r.out).toContain('### 3 change(s) undone');
    for (const c of ['c3', 'c4', 'c5']) expect(r.out).toContain(`${C[c].slice(0, 7)} ${c} change`);
    expect(r.out).not.toContain('c6 change');
    expect(r.out).toContain('### Schema files that differ, listed as reviewed: 3\n\n- infra/azure/a.sql\n- infra/azure/b.sql\n- infra/azure/b2.sql');
    expect(r.out).toContain('a narrowed value list, a changed unique key, a new trigger');
    // Read-only calls only, each a GET by `gh api <path>`.
    expect(r.gh.every((call) => /^api repos\/o\/r\/(git\/ref\/heads\/main|actions\/workflows\/[a-z-]+\.yml\/runs\?|actions\/runs\/\d+\/jobs\?per_page=100&filter=all$)/.test(call))).toBe(true);
  });

  test.each([
    ['not 40 characters', 'abc123'],
    ['upper case', 'A'.repeat(40)],
    ['empty', ''],
  ])('confirm_sha %s is refused', (_label, sha) => {
    refusedWith(released({ confirm_sha: sha }), 'confirm_sha must be the full 40-character lowercase SHA');
  });

  test("main's newest commit is a normal release, not a go-back", () => {
    refusedWith(released({ confirm_sha: C.c6, reviewed: '' }), "confirm_sha is main's newest commit");
  });

  test('a re-run is refused before anything is read', () => {
    const r = released({ attempt: '2' });
    refusedWith(r, 'a go-back is never a re-run');
    expect(r.gh).toEqual([]);
  });

  test('main has moved on since the run started: refused', () => {
    refusedWith(released({}, { main: C.s1 }), `this run is for ${C.c6}, and main's newest is now ${C.s1}`);
  });

  test("a commit not on main, or one git does not have, is refused", () => {
    refusedWith(released({ confirm_sha: C.s1 }), `${C.s1} is not a commit on main`);
    refusedWith(released({ confirm_sha: NOT_HERE }), `${NOT_HERE} is not a commit on main`);
  });

  test('a commit no successful run released is refused, with the way by hand', () => {
    const r = released({ confirm_sha: C.c3, reviewed: FILES_C2 });
    refusedWith(r, `${C.c3} was not released by any successful run GitHub lists (3 read).`);
    expect(r.out).toContain('Go back by hand: App Overwatch, az containerapp revision copy');
    expect(r.out).not.toContain('90 days');
  });

  test('a run that failed, or one whose title names another commit, does not count as a release', () => {
    const runs = [...history(), dp(12, C.c3, day(11), { conclusion: 'failure', waited: 'failure' }), dp(13, C.c4, day(11, 1), { title: `deploy-production: release ${C.c3} extra` })];
    refusedWith(released({ confirm_sha: C.c3 }, { runs }), `${C.c3} was not released by any successful run`);
  });

  test('older than 90 days and not listed: says GitHub may no longer list it', () => {
    const r = released({ confirm_sha: C.c0 });
    refusedWith(r, 'GitHub keeps runs for 90 days, so this cannot tell whether it was released.');
    expect(released({ confirm_sha: C.c0 }, {}, '2026-08-20T00:00:00Z').out).not.toContain('90 days');
  });

  test('a run titled only "deploy-production" counts for its head only from the commit that forced confirm_sha = head', () => {
    // In this history the commit that forced it is not an ancestor of anything, so such a run never counts here.
    const runs = [dp(10, '', day(10), { title: 'deploy-production', head: C.c2 }), dp(11, C.c4, day(12)), roa(3, C.c5, day(13))];
    refusedWith(released({}, { runs }), `${C.c2} was not released by any successful run GitHub lists (2 read).`);
  });

  test('production runs Y already: nothing to go back from', () => {
    refusedWith(released({}, { runs: [dp(10, C.c4, day(10)), dp(11, C.c2, day(12), { title: `deploy-production: release ${C.c2} (go back)` })] }),
      `${C.c2} is what production runs (run 11): nothing to go back from`);
  });

  test('Y newer than what production runs is not a go-back; a go-back run\'s title names what it released', () => {
    const runs = [dp(10, C.c5, day(10)), dp(11, C.c4, day(12), { title: `deploy-production: release ${C.c4} (go back)` })];
    refusedWith(released({ confirm_sha: C.c5, reviewed: 'infra/azure/a.sql' }, { runs }), `${C.c5} is not older than ${C.c4}, which production runs (run 11): not a go-back`);
  });

  test('X is the newest run whose wait step passed: a later run that failed its checks after going live is X, with a note', () => {
    const runs = [...history(), dp(12, C.c6, day(14), { conclusion: 'failure' })];
    const r = released({}, { runs });
    expect(r.status).toBe(0);
    expect(r.out).toContain(`## Going back from ${C.c6} to ${C.c2}`);
    expect(r.out).toContain(`- Run 12 put ${C.c6} live and then failed its checks.`);
  });

  test('a later run that deployed but whose wait did not pass leaves X as it was, with a note; one that never deployed, without', () => {
    const runs = [...history(), dp(12, C.c6, day(14), { conclusion: 'failure', waited: 'failure' }), dp(13, C.c6, day(14, 2), { conclusion: 'cancelled', waited: 'skipped', deployed: 'skipped' })];
    const r = released({}, { runs });
    expect(r.status).toBe(0);
    expect(r.out).toContain(`## Going back from ${C.c5} to ${C.c2}`);
    expect(r.out).toContain(`- Run 12 tried to put ${C.c6} in; whether it served is not known.`);
    expect(r.out).not.toContain('Run 13');
    // One whose deploy finished in the same second as X's wait cannot be placed before or after it: a note too.
    const same = { ...dp(12, C.c6, day(13, 6)), conclusion: 'failure', steps: [{ name: DEPLOY, conclusion: 'success', completed_at: plus(day(13), 10) }, { name: WAIT, conclusion: 'failure', completed_at: plus(day(13), 20) }] };
    const s = released({}, { runs: [...history(), same] });
    expect(s.status).toBe(0);
    expect(s.out).toContain(`- Run 12 tried to put ${C.c6} in; whether it served is not known.`);
  });

  test('no run that put a version live, or one whose title does not name its commit: refused', () => {
    refusedWith(released({}, { runs: [dp(10, C.c2, day(10), { waited: 'failure', conclusion: 'failure' })] }), `${C.c2} was not released`);
    // A run from before the wait step existed has no wait step to pass.
    refusedWith(released({}, { runs: [{ ...dp(10, C.c2, day(10)), steps: [] }] }), 'no run that GitHub still lists put a version live');
    const unnamed = [dp(10, C.c2, day(10)), dp(11, '', day(12), { title: 'deploy-production', head: C.c4 })];
    refusedWith(released({}, { runs: unnamed }), 'run 11 of deploy-production.yml put a version live whose commit its title does not name');
  });

  test('X is by when the wait passed, not when the run was made: a run made earlier that took production later is X', () => {
    // release-one-approval run 3, made on the 12th, waits in staging; deploy-production run 11, made on the 13th, goes
    // live first; run 3's production job goes live on the 14th.
    const runs = [dp(10, C.c2, day(10)), roa(3, C.c5, day(12), { waitAt: day(14) }), dp(11, C.c4, day(13)),
      dp(12, C.c6, day(13, 6), { conclusion: 'failure', waited: 'failure' })];
    const r = released({}, { runs });
    expect([r.status, r.out]).toEqual([0, expect.stringContaining(`## Going back from ${C.c5} to ${C.c2}`)]);
    expect(r.out).toContain('run 3 is the run whose wait step passed last');
    // Run 12's deploy that failed its wait before run 3 went live is not a note.
    expect(r.out).not.toContain('tried to put');
  });

  test('every attempt counts: a first attempt that put a version live, then a re-run that stopped early, is still X', () => {
    const rerun = { ...dp(12, C.c6, day(14), { conclusion: 'failure' }), attempts: [
      { conclusion: 'failure', steps: steps(day(14), 'success', 'success') },
      { conclusion: 'failure', steps: steps(day(14, 2), 'skipped', 'skipped') },
    ] };
    const r = released({}, { runs: [...history(), rerun] });
    expect([r.status, r.out]).toEqual([0, expect.stringContaining(`## Going back from ${C.c6} to ${C.c2}`)]);
    expect(r.out).toContain(`- Run 12 put ${C.c6} live and then failed its checks.`);
    expect(r.gh.filter((c) => c.includes('/jobs?')).every((c) => c.endsWith('&filter=all'))).toBe(true);
  });

  test('a release run still going refuses; this run itself does not count', () => {
    for (const status of ['queued', 'in_progress', 'waiting', 'requested', 'pending']) {
      const going = { ...roa(4, C.c6, day(14)), status };
      refusedWith(released({}, { runs: [...history(), going] }), `run 4 of release-one-approval.yml is still going (${status}). Wait for it to end, or cancel it`);
    }
    // A run re-run while X is read leaves the completed list; the second look sees it going.
    const rerun = { ...roa(3, C.c5, day(13)), later: 'queued' };
    refusedWith(released({}, { runs: [dp(10, C.c2, day(10)), dp(11, C.c4, day(12)), rerun] }), 'run 3 of release-one-approval.yml is still going (queued)');
    const self = { ...dp(12, C.c2, day(15), { title: `deploy-production: release ${C.c2} (go back)` }), id: 777, status: 'in_progress' };
    expect(released({}, { runs: [...history(), self] }).status).toBe(0);
  });

  test('two runs that put different commits live in the same second refuse: which serves cannot be told', () => {
    const runs = [dp(10, C.c2, day(10)), dp(11, C.c4, day(12), { waitAt: day(13) }), roa(3, C.c5, day(12, 1), { waitAt: day(13) })];
    refusedWith(released({}, { runs }), 'put different commits live in the same second');
  });

  test('a job list short of its count, or a passed wait or a deploy with no time, refuses', () => {
    refusedWith(released({}, { jobCount: { 3: 5 } }), "GitHub's job list for run 3 of release-one-approval.yml could not be read in full");
    const timeless = { ...roa(3, C.c5, day(13)), steps: [{ name: DEPLOY, conclusion: 'success' }, { name: WAIT, conclusion: 'success' }] };
    refusedWith(released({}, { runs: [dp(10, C.c2, day(10)), timeless] }), 'run 3 of release-one-approval.yml: GitHub gives no time for its wait step');
    // A deploy whose wait did not pass, with no time, cannot be placed before or after X: refused, not guessed.
    const untimed = { ...roa(4, C.c6, day(14)), steps: [{ name: DEPLOY, conclusion: 'success' }, { name: WAIT, conclusion: 'failure' }] };
    refusedWith(released({}, { runs: [...history(), untimed] }), 'run 4 of release-one-approval.yml: GitHub gives no time for its deploy step');
    // A time in another form, or of a day that does not exist, is not guessed at.
    for (const at of ['2026-12-13T10:00:00', '2026-12-13T10:00:00+01:00', '2026-02-30T10:00:00Z', '2026-12-13 10:00:00Z']) {
      const odd = { ...roa(3, C.c5, day(13)), steps: [{ name: DEPLOY, conclusion: 'success', completed_at: at }, { name: WAIT, conclusion: 'success', completed_at: at }] };
      refusedWith(released({}, { runs: [dp(10, C.c2, day(10)), odd] }), 'run 3 of release-one-approval.yml: GitHub gives no time for its wait step');
    }
  });

  test.each([
    ['empty', ''],
    ['one missing', 'infra/azure/a.sql infra/azure/b.sql'],
    ['without the name a renamed file had in Y', 'infra/azure/a.sql infra/azure/b2.sql'],
    ['one extra', `${FILES_C2} infra/azure/c.sql`],
    ['a file outside infra/azure', `${FILES_C2} readme.txt`],
  ])('the reviewed list %s is refused, naming the files', (_label, reviewed) => {
    refusedWith(released({ reviewed }), 'reviewed_schema_files must list exactly the files under infra/azure that differ');
    expect(released({ reviewed }).out).toContain('They are: infra/azure/a.sql infra/azure/b.sql infra/azure/b2.sql.');
  });

  test('the reviewed list in any order, with commas or repeats, is the same list; none differ: it must be empty', () => {
    expect(released({ reviewed: 'infra/azure/b2.sql,infra/azure/b.sql infra/azure/a.sql infra/azure/b.sql' }).status).toBe(0);
    // From c6 back to c5: no file under infra/azure differs.
    const runs = [dp(10, C.c5, day(10)), dp(11, C.c6, day(12))];
    const none = released({ confirm_sha: C.c5, reviewed: '' }, { runs });
    expect([none.status, none.out]).toEqual([0, expect.stringContaining('### Schema files that differ, listed as reviewed: 0')]);
    refusedWith(released({ confirm_sha: C.c5, reviewed: 'infra/azure/a.sql' }, { runs }), 'They are: (none: leave it empty).');
  });

  test('a GitHub lookup that fails, or an answer that cannot be read, refuses', () => {
    refusedWith(released({}, { fail: ['git/ref/heads/main'] }), 'could not ask GitHub (repos/o/r/git/ref/heads/main): HTTP 502');
    refusedWith(released({}, { fail: ['release-one-approval.yml/runs'] }), 'could not ask GitHub (repos/o/r/actions/workflows/release-one-approval.yml/runs)');
    refusedWith(released({}, { fail: ['/jobs'] }), 'could not ask GitHub (repos/o/r/actions/runs/');
    refusedWith(released({}, { garble: ['deploy-production.yml/runs'] }), "GitHub's answer could not be read");
  });

  test('every page is read until the count is reached; a list shorter than its count refuses', () => {
    const filler = Array.from({ length: 150 }, (_x, i) => dp(100 + i, C.c1, `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T00:00:${String(i % 60).padStart(2, '0')}Z`));
    const r = released({}, { runs: [...history(), ...filler] });
    expect(r.status).toBe(0);
    expect(r.gh.filter((c) => c.includes('deploy-production.yml/runs') && c.includes('status=success')).map((c) => /[?&]page=(\d+)/.exec(c)?.[1])).toEqual(['1', '2']);
    refusedWith(released({}, { count: { 'deploy-production.yml success': 3 } }), "GitHub's run list for deploy-production.yml gave 2 runs; it counts 3");
    // A new run arriving between pages pushes one run onto the next page twice: refused, not read past.
    const moved = released({}, { runs: [...history(), ...filler], shift: { 'deploy-production.yml success': 1 } });
    refusedWith(moved, "GitHub's run list for deploy-production.yml changed while it was read. Dispatch again");
    // A run that leaves the list between pages (a re-run starts) moves the count: refused too.
    const shrunk = released({}, { runs: [...history(), ...filler], countLater: { 'deploy-production.yml success': 151 } });
    refusedWith(shrunk, "GitHub's run list for deploy-production.yml changed while it was read. Dispatch again");
  });
});

describe('guard: a run without allow_rollback=YES does what it did before', () => {
  const VERIFY = 'Verify supplied SHA matches the checked-out commit';
  const REVIEWED = 'Verify Reviewed Schema Files Come Only With A Go-Back';

  test('confirm_sha must equal the head unless allow_rollback=YES; empty is refused either way', () => {
    expect(guardStep(VERIFY, { confirm_sha: C.c6, allow_rollback: 'NO', reviewed: '' }).status).toBe(0);
    const off = guardStep(VERIFY, { confirm_sha: C.c2, allow_rollback: 'NO', reviewed: '' });
    expect([off.status, off.out]).toEqual([1, expect.stringContaining(`confirm_sha ('${C.c2}') does not match the checked-out commit ('${C.c6}')`)]);
    expect(guardStep(VERIFY, { confirm_sha: C.c2, allow_rollback: 'yes', reviewed: '' }).status).toBe(1);
    expect(guardStep(VERIFY, { confirm_sha: C.c2, allow_rollback: 'YES' }).status).toBe(0);
    for (const allow of ['NO', 'YES']) expect(guardStep(VERIFY, { confirm_sha: '', allow_rollback: allow }).out).toContain('confirm_sha is empty');
  });

  test('reviewed_schema_files without allow_rollback=YES is refused; empty, or with YES, goes on', () => {
    const r = guardStep(REVIEWED, { allow_rollback: 'NO', reviewed: 'infra/azure/a.sql' });
    expect([r.status, r.out]).toEqual([1, expect.stringContaining('reviewed_schema_files is only for allow_rollback=YES')]);
    expect(guardStep(REVIEWED, { allow_rollback: 'NO', reviewed: '' }).status).toBe(0);
    expect(guardStep(REVIEWED, { allow_rollback: 'YES', reviewed: 'infra/azure/a.sql' }).status).toBe(0);
  });

  test("every step after the reviewed-list check runs only with YES, and the guard's steps before it are main's", () => {
    const names = stepNames(DP, 'guard');
    const from = names.indexOf(REVIEWED);
    expect(names.slice(0, from)).toEqual(['Verify running from main', VERIFY, 'Verify migration confirmation', 'Verify supplied release digest format']);
    const yes = names.slice(from + 1);
    expect(yes).toEqual(['Checkout Source Code For A Go-Back', 'Set up Node For A Go-Back', CHECK, 'Install Locked Dependencies For A Go-Back',
      'Compare The Two Database Trees For A Go-Back', 'Keep The Older Commit Catalog For The Production Job']);
    for (const name of yes) {
      const ifs = stepLines(DP, 'guard', name).filter((l) => /^ {8}if:/.test(l));
      expect([name, ifs]).toEqual([name, ["        if: ${{ inputs.allow_rollback == 'YES' }}"]]);
      expect(stepLines(DP, 'guard', name).join('\n')).not.toMatch(/continue-on-error/);
    }
  });

  test('the guard job reads and never signs in: contents and actions read, no id-token, no secret, no Azure', () => {
    const guard = jobText(read(DP), 'guard');
    expect(guard).toContain('    permissions:\n      contents: read\n      actions: read\n    outputs:');
    const code = guard.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    expect(code).not.toMatch(/id-token|secrets\.|azure\/login|\baz /);
    expect(guard).toContain('runs-on: ubuntu-latest');
  });

  test('the catalog is kept one day, by a name of this run and attempt, and its hash is the job output', () => {
    const keep = stepLines(DP, 'guard', 'Keep The Older Commit Catalog For The Production Job').join('\n');
    expect(keep).toContain('uses: actions/upload-artifact@v7');
    expect(keep).toContain('name: go-back-catalog-${{ github.run_id }}-${{ github.run_attempt }}');
    expect(keep).toContain('path: ${{ runner.temp }}/go-back-catalog.json');
    expect(keep).toContain('retention-days: 1');
    expect(keep).toContain('if-no-files-found: error');
    expect(jobText(read(DP), 'guard')).toContain('      catalog_sha256: ${{ steps.compare.outputs.catalog_sha256 }}');
    expect(stepLines(DP, 'guard', 'Compare The Two Database Trees For A Go-Back')).toContain('        id: compare');
  });

  test('the compare names Postgres major 16 pinned by digest (OVERWATCH GO 7749264932, point 7)', () => {
    const env = envOf(DP, 'guard', 'Compare The Two Database Trees For A Go-Back', { 'inputs.confirm_sha': C.c2, 'github.sha': C.c6, 'runner.temp': tmp });
    expect(env.PG_IMAGE).toMatch(/^public\.ecr\.aws\/docker\/library\/postgres:16@sha256:[0-9a-f]{64}$/);
    expect(runOf(DP, 'guard', 'Compare The Two Database Trees For A Go-Back')).toBe('node scripts/release-go-back.mjs compare');
  });

  test.each([
    ['no digest', 'public.ecr.aws/docker/library/postgres:16'],
    ['another major', `public.ecr.aws/docker/library/postgres:17@sha256:${'a'.repeat(64)}`],
    ['another registry', `postgres:16@sha256:${'a'.repeat(64)}`],
  ])('the compare refuses an image with %s, before docker is asked', (_label, image) => {
    const r = spawnSync(process.execPath, [path.join(REPO, 'scripts/release-go-back.mjs'), 'compare'], {
      cwd: gitDir, encoding: 'utf8', env: asEnv({ PATH: binDir, CATALOG_FILE: path.join(tmp, 'never.json'), PG_IMAGE: image, CONFIRM_SHA: C.c2, MAIN_SHA: C.c6 }),
    });
    expect([r.status, r.stdout]).toEqual([1, expect.stringContaining('PG_IMAGE must be public.ecr.aws/docker/library/postgres:16 pinned by its sha256 digest')]);
  });

  test('compare and check refuse an exit 0 that carries no result: they need the one result they asked for', () => {
    // A stand-in compare script, reached through GITHUB_WORKSPACE, that says nothing and exits 0; a stand-in docker.
    const ws = path.join(tmp, 'empty-workspace');
    fs.mkdirSync(path.join(ws, 'apps/web/scripts'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'apps/web/scripts/schema-catalog-compare.mjs'), "console.log(JSON.stringify({ results: [] }));\n");
    const dbin = path.join(tmp, 'docker-ok');
    fs.mkdirSync(dbin, { recursive: true });
    fs.writeFileSync(path.join(dbin, 'docker'), '#!/bin/sh\ncase "$1" in run) echo c;; port) echo 127.0.0.1:1;; *) exit 0;; esac\n', { mode: 0o755 });
    const catalog = path.join(tmp, 'empty-catalog.json');
    fs.writeFileSync(catalog, '{"format":2,"ref":"x"}');
    const sha = execFileSync('sha256sum', [catalog], { encoding: 'utf8' }).split(' ')[0];
    const go = (command: string, extra: Record<string, string>) => spawnSync(process.execPath, [path.join(REPO, 'scripts/release-go-back.mjs'), command], {
      cwd: gitDir, encoding: 'utf8', env: asEnv({ PATH: `${dbin}:${process.env.PATH}`, GITHUB_WORKSPACE: ws, ...extra }),
    });
    const compare = go('compare', { CATALOG_FILE: path.join(tmp, 'empty-out.json'), PG_IMAGE: `public.ecr.aws/docker/library/postgres:16@sha256:${'c'.repeat(64)}`, CONFIRM_SHA: C.c2, MAIN_SHA: C.c6 });
    expect([compare.status, compare.stdout]).toEqual([1, expect.stringContaining('::error::the compare refused: no result')]);
    const check = go('check', { CATALOG_FILE: catalog, CATALOG_SHA256: sha, DATABASE_URL: 'postgres://x' });
    expect([check.status, check.stdout]).toEqual([1, expect.stringContaining('::error::the check refused: no result')]);
    expect(check.stdout).not.toContain('No drift');
  });

  test('the run title names the commit a run releases, and " (go back)" when it goes back', () => {
    expect(read(DP)).toContain(`\nname: deploy-production\n`);
    const title = read(DP).split('\n').filter((l) => l.startsWith('run-name:'));
    expect(title).toEqual(["run-name: \"deploy-production: release ${{ inputs.confirm_sha }}${{ inputs.allow_rollback == 'YES' && ' (go back)' || '' }}\""]);
  });
});

describe('the commit that forced confirm_sha = head, on this repository\'s own history', () => {
  // f8391436 (#747, 2026-08-27) and its first parent. Needs the full history, as CI's unit job checks out (fetch-depth: 0).
  const FORCED = 'f8391436de92d13168594569dd56f9af3f710a03';
  const has = spawnSync('git', ['cat-file', '-e', `${FORCED}^`], { cwd: REPO }).status === 0;
  (has ? test : test.skip)('a run titled "deploy-production" released its head from that commit on, and nothing before it', () => {
    const before = execFileSync('git', ['rev-parse', `${FORCED}^`], { cwd: REPO, encoding: 'utf8' }).trim();
    const after = FORCED;
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
    const reviewed = execFileSync('git', ['diff', '--no-renames', '--name-only', after, head, '--', 'infra/azure'], { cwd: REPO, encoding: 'utf8' }).trim().split('\n').filter(Boolean).join(' ');
    const runs = [dp(1, '', day(1), { title: 'deploy-production', head: before }), dp(2, '', day(2), { title: 'deploy-production', head: after }), dp(3, head, day(3))];
    const r = guardStep(CHECK, { confirm_sha: after, reviewed, head }, { runs, main: head }, REPO);
    expect([r.status, r.out]).toEqual([0, expect.stringContaining(`${after} was last released by run 2`)]);
    const old = execFileSync('git', ['diff', '--no-renames', '--name-only', before, head, '--', 'infra/azure'], { cwd: REPO, encoding: 'utf8' }).trim().split('\n').filter(Boolean).join(' ');
    refusedWith(guardStep(CHECK, { confirm_sha: before, reviewed: old, head }, { runs, main: head }, REPO), `${before} was not released by any successful run GitHub lists (2 read).`);
  });
});

describe('build-and-deploy and release-one-approval refuse allow_rollback=YES (until PR c2 / always)', () => {
  const runStep = (file: string, job: string, name: string, ctx: Record<string, string>, extra: Record<string, string> = {}) => {
    const r = spawnSync('bash', ['-e', '-c', expand(runOf(file, job, name), ctx)], { encoding: 'utf8', env: asEnv({ PATH: process.env.PATH, ...envOf(file, job, name, ctx), ...extra }) });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };

  test('the first step of build-and-deploy refuses YES and lets anything else on', () => {
    const name = 'Refuse A Go-Back Until It Can Be Carried Out';
    expect(stepNames(DP, 'build-and-deploy')[0]).toBe(name);
    const lines = stepLines(DP, 'build-and-deploy', name).join('\n');
    expect(lines).not.toMatch(/^ {8}if:|continue-on-error/m);
    const yes = runStep(DP, 'build-and-deploy', name, { 'inputs.allow_rollback': 'YES' });
    expect([yes.status, yes.out]).toEqual([1, expect.stringContaining('::error::allow_rollback=YES is checked before the approval but cannot be carried out yet')]);
    for (const other of ['NO', '', 'yes']) expect(runStep(DP, 'build-and-deploy', name, { 'inputs.allow_rollback': other }).status).toBe(0);
  });

  test.each(['staging', 'production'])('release-one-approval\'s %s job refuses YES first, and goes on as before without it', (job) => {
    const name = 'Refuse A Re-Run, A Wrong Ref Or A Wrong Commit';
    expect(stepNames(ROA, job)[0]).toBe(name);
    const ctx = (allow: string) => ({
      'inputs.allow_rollback': allow, 'github.run_attempt': '1', 'github.ref': 'refs/heads/main', 'github.sha': C.c6,
      'inputs.confirm_sha': C.c6, 'inputs.confirm_production': 'production',
    });
    const yes = runStep(ROA, job, name, ctx('YES'));
    expect([yes.status, yes.out]).toEqual([1, expect.stringContaining('::error::release-one-approval cannot go back to an older commit')]);
    expect(runStep(ROA, job, name, ctx('NO')).status).toBe(0);
    const again = runStep(ROA, job, name, { ...ctx('NO'), 'github.run_attempt': '2' });
    expect([again.status, again.out]).toEqual([1, expect.stringContaining('This is attempt 2 of the run')]);
  });
});

describe('go-back-check.yml: staging only, read only, run by App Overwatch (OVERWATCH GO 7749264932, point 8)', () => {
  const GBC = 'go-back-check.yml';
  const text = (): string => read(GBC);
  /** Every line that is not a comment. */
  const code = (): string => text().split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

  test('dispatch only, from main only, and its one input is the commit', () => {
    const on = text().slice(text().indexOf('\non:\n') + 1, text().indexOf('\npermissions:\n'));
    expect(on.split('\n').filter((l) => /^ {2}[a-z_]+:/.test(l))).toEqual(['  workflow_dispatch:']);
    expect(on.split('\n').filter((l) => /^ {6}[a-z_]+:$/.test(l))).toEqual(['      confirm_sha:']);
    expect([...new Set(code().match(/inputs\.[a-z_]+/g))]).toEqual(['inputs.confirm_sha']);
    const r = spawnSync('bash', ['-e', '-c', runOf(GBC, 'compare', 'Verify Running From Main')], { encoding: 'utf8', env: asEnv({ PATH: process.env.PATH, REF: 'refs/heads/side' }) });
    expect([r.status, r.stdout]).toEqual([1, expect.stringContaining('go-back-check runs from main only')]);
    expect(spawnSync('bash', ['-e', '-c', runOf(GBC, 'compare', 'Verify Running From Main')], { env: asEnv({ PATH: process.env.PATH, REF: 'refs/heads/main' }) }).status).toBe(0);
    expect(stepNames(GBC, 'compare')[0]).toBe('Verify Running From Main');
  });

  test('the target is fixed in the file: staging\'s resource group and app, and no input or variable can choose another', () => {
    const check = jobText(text(), 'check');
    expect(check).toContain('    env:\n      RESOURCE_GROUP: rg-ppbf-enterprise-staging\n      CONTAINER_APP_NAME: app-ppbf-staging\n');
    expect(code()).not.toMatch(/RESOURCE_GROUP=|CONTAINER_APP_NAME=|>> "\$GITHUB_ENV"[\s\S]*RESOURCE_GROUP/);
    // The only repository variables read are the runner switch and the runner app, as apply-migrations.yml's launch reads.
    expect([...new Set(code().match(/vars\.[A-Z_]+/g))].sort()).toEqual(['vars.PPBF_AZURE_DB_RUNNER', 'vars.PPBF_RUNNER_APP_ID', 'vars.PPBF_RUNNER_INSTALLATION_ID']);
    expect(code()).not.toMatch(/production/i);
  });

  test('the staging environment and the credential apply-migrations.yml uses: no new secret, no new environment, nothing of production', () => {
    expect(code().match(/^ {4}environment: .*$/gm)).toEqual(['    environment: staging']);
    expect(jobText(text(), 'check')).toContain('    environment: staging\n');
    const secrets = [...new Set(code().match(/secrets\.[A-Z_]+/g))].sort();
    expect(secrets).toEqual(['secrets.AZURE_CLIENT_ID', 'secrets.AZURE_SUBSCRIPTION_ID', 'secrets.AZURE_TENANT_ID']);
    for (const s of secrets) expect(read('apply-migrations.yml')).toContain(s);
    // The compare job never signs in.
    const compare = jobText(text(), 'compare');
    expect(compare).toContain('    permissions:\n      contents: read\n');
    expect(compare).not.toMatch(/azure\/login|secrets\.|\baz /);
  });

  test('it deploys nothing and writes nothing: its only Azure call reads staging\'s connection string, and the database is only read', () => {
    const azCalls = code().split('\n').filter((l) => /(^|[\s"(])az\s/.test(l)).map((l) => l.trim());
    expect(azCalls).toEqual(['CONN="$(az containerapp secret show \\']);
    expect(code()).not.toMatch(/docker push|docker build|containerapp (update|create|revision|up)|migrat|psql|upload-artifact[\s\S]*upload-artifact/);
    expect(stepNames(GBC, 'check')).toEqual(['Checkout Source Code', 'Set up Node', 'Install Locked Dependencies', 'Fetch The Older Commit Catalog',
      'Authenticate via Azure OIDC', 'Resolve Staging Database Connection', 'Check The Database Is Reachable From This Runner', 'Check Staging Against The Older Commit Catalog']);
    expect(runOf(GBC, 'check', 'Check Staging Against The Older Commit Catalog')).toBe('DATABASE_URL="$AZURE_POSTGRES_CONNECTION_STRING" node scripts/release-go-back.mjs check');
    // release-go-back.mjs check runs the compare script's --check only, which reads in one READ ONLY transaction
    // (schema-catalog-compare.pg.test.ts: "the read is one read-only transaction ... a write in it is refused").
    const script = fs.readFileSync(path.join(REPO, 'scripts/release-go-back.mjs'), 'utf8');
    const check = script.slice(script.indexOf('function check()'), script.indexOf('const command ='));
    expect(check.match(/'--[a-z-]+'/g)).toEqual(["'--check'", "'--db'", "'--json'"]);
    expect(check).not.toMatch(/'--pg'|--save-older/);
  });

  test('the compare is deploy-production\'s: the same command and the same pinned image', () => {
    const ctx = { 'inputs.confirm_sha': C.c2, 'github.sha': C.c6, 'runner.temp': tmp };
    expect(runOf(GBC, 'compare', 'Compare The Two Database Trees')).toBe(runOf(DP, 'guard', 'Compare The Two Database Trees For A Go-Back'));
    expect(envOf(GBC, 'compare', 'Compare The Two Database Trees', ctx)).toEqual(envOf(DP, 'guard', 'Compare The Two Database Trees For A Go-Back', ctx));
    expect(jobText(text(), 'check')).toContain('needs: [compare, launch]');
    const fetch = stepLines(GBC, 'check', 'Fetch The Older Commit Catalog').join('\n');
    expect(fetch).toContain('name: go-back-catalog-${{ github.run_id }}-${{ github.run_attempt }}');
    expect(envOf(GBC, 'check', 'Check Staging Against The Older Commit Catalog', { 'runner.temp': tmp, 'needs.compare.outputs.catalog_sha256': 'x' }).CATALOG_SHA256).toBe('x');
  });
});
