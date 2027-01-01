#!/usr/bin/env node
//
// The verdict of ci.yml's required `validate` check, read from `needs`.
//
// WHY THIS EXISTS. Until lane L38, `validate` was one job running every gate in
// series, and a PR that needed the PostgreSQL suite took 55-60 minutes; three
// runs on 2026-10-17 were cancelled at the 60-minute limit with every suite
// they ran green. ci.yml now runs the gates as parallel jobs (classify, static,
// unit, pg, e2e) and `validate` is a final job that only judges them. Branch
// protection, Overwatch's auto-merge and every lane wait on that one name.
//
// WHAT IT MUST NOT DO is pass on a part that did not run. A job whose `needs`
// failed or were skipped is itself skipped unless it says `if: always()`, and
// a skipped required check counts as passing -- so `validate` runs always(),
// and it is this script, not GitHub, that tells "skipped because the diff did
// not touch that surface" from "skipped because something upstream broke".
// It does that from classify's own flags:
//
//   classify   must succeed, and every flag must be exactly 'true' or 'false'
//   static     runs unless docs-only
//   unit       runs unless docs-only
//   pg         runs unless docs-only, when migrations is true
//   e2e        runs unless docs-only, when any *_e2e flag is true
//
// A part that had to run passes only as `success`; one that had not to run
// passes only as `skipped`. Anything else -- failure, cancelled, skipped when
// needed, ran when not needed -- is red. So is a `needs` entry this table does
// not know, or a part of this table missing from `needs`: adding a job without
// teaching the gate about it must not pass quietly.
//
// Input: env NEEDS = ${{ toJSON(needs) }}. Exit 0 green, 1 red.
//
// A REPLACED MAIN COMMIT IS NEVER VALIDATED (lane CIQUEUE-1). classify's
// `superseded_by` output is a main commit newer than this one that contains
// it. It is set only by the `supersede` mode below, on a push to main, when
// main's head had already moved on at the start of this run; the heavy jobs
// are then skipped. Such a run is RED, never green: the head's own run
// carries the test. The output is 'none' on every other run (ci.yml writes
// the sentinel because the runner drops an EMPTY job output from `needs`), and
// missing wiring (no `superseded_by` key at all) is red too. `carried` lists the
// commits the newest run tests that may not have been tested on their own,
// so a red newest run points back to them.
//
// `node scripts/ci-validate-gate.mjs supersede` is that mode; see
// decideSupersede below.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const SHA = /^[0-9a-f]{40}$/;
export const SUPERSEDED_PREFIX = 'NOT VALIDATED: superseded';

/** Whether each part had to run, given classify's flags (booleans). */
export const PARTS = {
  static: (flags) => !flags.docs_only,
  unit: (flags) => !flags.docs_only,
  pg: (flags) => !flags.docs_only && flags.migrations,
  e2e: (flags) =>
    !flags.docs_only &&
    Object.entries(flags).some(([name, value]) => name.endsWith('_e2e') && value),
};

const REQUIRED_FLAGS = ['docs_only', 'migrations'];

/** Judge a `needs` object. Returns { ok, lines } -- one line per finding. */
export function judge(needs) {
  const lines = [];
  const fail = (line) => lines.push(`FAIL ${line}`);

  if (!needs || typeof needs !== 'object') {
    return { ok: false, lines: ['FAIL needs is not an object'] };
  }

  const classify = needs.classify;
  if (!classify || classify.result !== 'success') {
    fail(`classify: result ${classify ? classify.result : 'missing'}, expected success`);
    return { ok: false, lines };
  }

  const outputs = classify.outputs || {};
  const flags = {};
  for (const [name, value] of Object.entries(outputs)) {
    if (name !== 'docs_only' && name !== 'migrations' && !name.endsWith('_e2e')) continue;
    if (value !== 'true' && value !== 'false') {
      fail(`classify: output ${name}=${JSON.stringify(value)}, expected 'true' or 'false'`);
      continue;
    }
    flags[name] = value === 'true';
  }
  for (const name of REQUIRED_FLAGS) {
    if (!(name in outputs)) fail(`classify: output ${name} missing`);
  }
  if (!Object.keys(outputs).some((name) => name.endsWith('_e2e'))) {
    fail('classify: no *_e2e outputs');
  }
  if (!('superseded_by' in outputs)) fail('classify: output superseded_by missing');
  const supersededBy = outputs.superseded_by;
  // carried is optional: empty on most runs, so the runner leaves it out.
  const carried = typeof outputs.carried === 'string' ? outputs.carried.trim() : '';
  if ('superseded_by' in outputs && supersededBy !== 'none' && !SHA.test(supersededBy)) {
    fail(`classify: output superseded_by=${JSON.stringify(supersededBy)}, expected 'none' or a full commit sha`);
  }
  if (carried !== '' && !carried.split(/\s+/).every((sha) => SHA.test(sha))) {
    fail(`classify: output carried=${JSON.stringify(carried)}, expected full commit shas`);
  }
  if (lines.length > 0) return { ok: false, lines };

  if (supersededBy !== 'none') {
    // Whatever the parts did: a replaced commit is not tested here.
    lines.push(`${SUPERSEDED_PREFIX}; main head ${supersededBy} carries the test for this commit`);
    fail('this commit was replaced on main before its run started; its heavy jobs were skipped on purpose');
    return { ok: false, lines };
  }
  if (carried !== '') {
    lines.push(`CARRIED (not tested on their own): ${carried}`);
  }

  for (const name of Object.keys(needs)) {
    if (name !== 'classify' && !(name in PARTS)) {
      fail(`${name}: a needs entry the gate does not know; add it to PARTS in scripts/ci-validate-gate.mjs`);
    }
  }

  for (const [name, mustRun] of Object.entries(PARTS)) {
    const part = needs[name];
    if (!part) {
      fail(`${name}: missing from validate's needs`);
      continue;
    }
    const expected = mustRun(flags) ? 'success' : 'skipped';
    if (part.result === expected) {
      lines.push(`ok   ${name}: ${part.result}`);
    } else {
      fail(`${name}: result ${part.result}, expected ${expected}`);
    }
  }

  return { ok: !lines.some((line) => line.startsWith('FAIL')), lines };
}

// ---------------------------------------------------------------- supersede
//
// Run once, at the start of classify, on a push to main only. Never cancels
// anything. Decides:
//
//   superseded_by  main's head, when it is a newer commit containing this one:
//                  the heavy jobs skip and validate is red. Else ''.
//   range_base     for a full run, the commit to diff from, so the run covers
//                  every commit it carries (a skipped commit's diff must not
//                  fall out of every run). '' keeps the event's own base.
//   carried        the commits between range_base and this one.
//
// Every uncertain case widens the diff, never narrows it: an unreadable head,
// a head that does not contain this commit, a head with no ci.yml push run of
// its own (a [skip ci] push would otherwise leave the commits before it
// untested), an API error, or no ancestor within MAX_WALK whose own run
// finished green -- all diff from the root commit, which turns on every suite.
//
// A re-run (runAttempt > 1) is never marked superseded: a person asked for
// this commit to be tested, and "re-run all jobs" would otherwise turn a red
// newest run into a skipped one. It walks like the newest commit does.
//
// WHY A SUPERSEDED COMMIT IS NEVER LEFT OUT. The walk stops only at a run
// that finished green (passed() below), and a superseded run never does: its
// static is skipped and its validate red. So the first run after it that
// finishes green has it inside its range, whichever commit that run is for.
// If the head's run is cancelled or fails instead, the head is red -- nothing
// reads as tested -- and the next full run (a newer push, or a re-run of the
// head) walks past both and carries them.

export const MAX_WALK = 100;

/**
 * Whether a ci.yml run tested its own range and passed, by its latest
 * attempt's jobs. Both must have completed with success:
 *
 *   validate  needs every other job and runs always(), so it finishes only
 *             after them, and judge() is green only when every part classify
 *             said must run finished `success` and the run was not superseded.
 *             A run still going, failed, cancelled or replaced is not counted:
 *             a running one can still be cancelled, and then nobody would have
 *             tested its diff (ChatGPT review N2, 2026-12-24).
 *   static    skipped on a docs-only run, where no heavy job ran. Requiring it
 *             keeps this a narrowing of the rule it replaced (static queued,
 *             running or passed), so the change can only widen a range.
 *
 * The run's own conclusion is not read: a run cancelled after its jobs all
 * passed reports `cancelled` while validate, which runs always(), is green.
 */
export function passed(jobs) {
  const succeeded = (name) => {
    const named = jobs.filter((job) => job.name === name);
    return named.length > 0 && named.every((job) => job.status === 'completed' && job.conclusion === 'success');
  };
  return succeeded('static') && succeeded('validate');
}

const ciPushRuns = async (api, repo, sha) =>
  ((await api(`/repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&per_page=20`))
    .workflow_runs ?? []).filter((run) => run.event === 'push' && run.head_branch === 'main' && run.head_sha === sha);

/**
 * @param {{ sha: string, repo: string,
 *   git: (args: string[]) => string,
 *   api: (path: string) => Promise<any>,
 *   maxWalk?: number, runAttempt?: number }} input
 */
export async function decideSupersede({ sha, repo, git, api, maxWalk = MAX_WALK, runAttempt = 1 }) {
  const tryGit = (args) => {
    try {
      return { ok: true, out: git(args).trim() };
    } catch {
      return { ok: false, out: '' };
    }
  };
  const root = () => {
    const roots = tryGit(['rev-list', '--max-parents=0', sha]);
    const last = roots.ok ? roots.out.split('\n').pop() : '';
    return SHA.test(last) ? last : '';
  };
  const everything = (reason) => ({ supersededBy: '', rangeBase: root(), carried: [], reason });

  let head = '';
  for (let attempt = 0; attempt < 3 && !head; attempt += 1) {
    const read = tryGit(['ls-remote', 'origin', 'refs/heads/main']);
    const first = read.ok ? read.out.split(/\s+/)[0] : '';
    if (SHA.test(first)) head = first;
  }
  if (!head) return everything("main's head could not be read: running everything");

  if (head !== sha && runAttempt <= 1) {
    if (!tryGit(['cat-file', '-e', `${head}^{commit}`]).ok) {
      tryGit(['fetch', '--no-tags', '--quiet', 'origin', head]);
    }
    if (!tryGit(['cat-file', '-e', `${head}^{commit}`]).ok) {
      return everything(`main's head ${head} could not be fetched: running everything`);
    }
    if (tryGit(['merge-base', '--is-ancestor', sha, head]).ok) {
      let headRuns;
      try {
        headRuns = await ciPushRuns(api, repo, head);
      } catch (error) {
        return everything(`reading the head's run failed (${error.message}): running everything`);
      }
      if (headRuns.length === 0) {
        return everything(`main's head ${head} has no ci run of its own: running everything`);
      }
      return { supersededBy: head, rangeBase: '', carried: [], reason: `main's head ${head} contains this commit` };
    }
    return everything(`main's head ${head} does not contain this commit: running everything`);
  }

  // The newest commit (or a re-run): walk back to the first ancestor whose
  // own push run of ci.yml finished green (passed() above). Every other
  // ancestor -- its run queued, running, failed, cancelled, superseded or
  // docs-only -- is walked past, so this run carries that commit's diff too.
  // A diff tested twice costs runner time; a diff no run tests is a gap.
  const listed = tryGit(['rev-list', '--first-parent', `--max-count=${maxWalk + 1}`, sha]);
  if (!listed.ok) return everything('the ancestors could not be listed: running everything');
  const ancestors = listed.out.split('\n').filter(Boolean).slice(1);
  try {
    for (let i = 0; i < ancestors.length; i += 1) {
      const parent = ancestors[i];
      let green = false;
      for (const run of await ciPushRuns(api, repo, parent)) {
        const { jobs = [] } = await api(`/repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
        if (passed(jobs)) {
          green = true;
          break;
        }
      }
      if (green) {
        const carried = ancestors.slice(0, i);
        return {
          supersededBy: '',
          rangeBase: parent,
          carried,
          reason: `newest main commit; diffing from ${parent}, the last commit whose own run finished green`,
        };
      }
    }
  } catch (error) {
    return everything(`reading earlier runs failed (${error.message}): running everything`);
  }
  return everything(`no commit within ${maxWalk} whose own run finished green: running everything`);
}

async function supersedeCli() {
  const sha = process.env.GITHUB_SHA ?? '';
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const apiUrl = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const token = process.env.GITHUB_TOKEN ?? '';
  if (!SHA.test(sha) || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    console.error('supersede: GITHUB_SHA and GITHUB_REPOSITORY must be set');
    process.exit(1);
  }
  const git = (args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const api = async (path) => {
    const response = await fetch(`${apiUrl}${path}`, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'ppbf-ci-supersede',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!response.ok) throw new Error(`GET ${path} -> ${response.status}`);
    return response.json();
  };

  const runAttempt = Number.parseInt(process.env.RUN_ATTEMPT ?? '1', 10) || 1;
  const decision = await decideSupersede({ sha, repo, git, api, runAttempt });
  const outputs = [
    `superseded_by=${decision.supersededBy}`,
    `range_base=${decision.rangeBase}`,
    `carried=${decision.carried.join(' ')}`,
  ];
  console.log(decision.reason);
  console.log(outputs.join('\n'));
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${outputs.join('\n')}\n`);

  const summary = ['### Superseded check', ''];
  if (decision.supersededBy) {
    summary.push(
      `${SUPERSEDED_PREFIX}: main's head \`${decision.supersededBy}\` already contains this commit, so static, unit, pg and e2e were skipped here and \`validate\` is red on purpose. The head's own run carries the test for this commit.`,
    );
  } else {
    summary.push(decision.reason);
    if (decision.carried.length > 0) {
      summary.push('', 'This run also tests these main commits, which may not have been tested on their own. If this run is red, suspect them too:', '');
      for (const carried of decision.carried) summary.push(`- \`${carried}\``);
    }
  }
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n\n`);
}

const isMainModule =
  process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;

if (isMainModule && process.argv[2] === 'supersede') {
  await supersedeCli();
} else if (isMainModule) {
  let needs;
  try {
    needs = JSON.parse(process.env.NEEDS ?? '');
  } catch {
    needs = undefined;
  }
  const { ok, lines } = judge(needs);
  // The last line is the verdict, and ci.yml's step requires it: a run that
  // printed nothing -- this block never reached -- must not read as green.
  lines.push(ok ? 'validate: GREEN' : 'validate: RED');
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      ['### validate', '', '```text', ...lines, '```', ''].join('\n'),
    );
  }
  process.exit(ok ? 0 : 1);
}
