#!/usr/bin/env node
//
// GOBACK-1 PR c1: what deploy-production's `guard` checks for
// allow_rollback=YES before anyone approves, and the staging dry run's halves
// (docs/current/GOBACK1_PLAN.md, sections 3, 7, 8 and 9).
//
//   released  Y (confirm_sha) is a well-formed commit on main, older than X
//             (what production runs, by GitHub's run history), released by a
//             successful run; the reviewed file list is exactly the schema
//             files that differ; the summary says what going back means.
//   compare   Postgres 16, pinned by digest, in a container on this runner;
//             schema-catalog-compare.mjs on Y and main's newest; a stop
//             refuses. Writes Y's catalog file and its SHA-256.
//   check     The catalog file's SHA-256 against compare's, then the
//             read-only --check of a database (staging, in go-back-check.yml).
//
// Every lookup that cannot be made refuses. Nothing here reaches Azure; git,
// gh and docker are run with argument lists, never through a shell. Exit 0
// goes on, anything else refuses (a GitHub step stops on it).

import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';

const env = process.env;
const SHA = /^[0-9a-f]{40}$/;
// A run titled only by its workflow released its head from this commit on: confirm_sha had to equal the head since
// #15 (2026-07-22), the image was bound to that commit since #613 (d1f39c52, 2026-08-24), and confirm_sha reached the
// script through env, not as code, since #747 (this commit, 2026-08-27). Runs from July are still listed.
const HEAD_RULE_FROM = 'f8391436de92d13168594569dd56f9af3f710a03';
const WAIT = 'Wait For Promoted Revision To Take Traffic';
const DEPLOY = /^Deploy Tested Digest to Azure Container App/;
// Each release workflow: the job whose wait step proves a version went live, and how a run's title names what it released.
const WORKFLOWS = [
  { file: 'deploy-production.yml', job: 'build-and-deploy', titles: [/^deploy-production: release ([0-9a-f]{40})(?: \(go back\))?$/], headTitle: 'deploy-production' },
  { file: 'release-one-approval.yml', job: 'production', titles: [], headTitle: 'release-one-approval' },
];
// The workflow names the image: Postgres major 16, pinned by digest (OVERWATCH GO 7749264932, point 7).
const PG_IMAGE = /^public\.ecr\.aws\/docker\/library\/postgres:16@sha256:[0-9a-f]{64}$/;

class Refusal extends Error {}
const lines = [];
const say = (line = '') => lines.push(line);

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
/** Whether a is an ancestor of b (or b itself); a commit git does not have is not. */
function isAncestor(a, b) {
  const r = spawnSync('git', ['merge-base', '--is-ancestor', a, b], { stdio: 'ignore' });
  if (r.status === 0) return true;
  if (r.status === 1 || r.status === 128) return false;
  throw new Refusal(`git could not tell whether ${a} is an ancestor of ${b}`);
}
function gh(apiPath) {
  let text;
  try {
    text = execFileSync('gh', ['api', apiPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    throw new Refusal(`could not ask GitHub (${apiPath.split('?')[0]}): ${String(e.stderr ?? e.message).trim().split('\n')[0]}`);
  }
  try { return JSON.parse(text); } catch { throw new Refusal(`GitHub's answer could not be read (${apiPath.split('?')[0]})`); }
}

/** Every run of a workflow on main, dispatched, read page by page until the count is reached (never --paginate). */
function runsOf(wf, status) {
  const out = [];
  let count;
  for (let page = 1; ; page += 1) {
    const r = gh(`repos/${env.GITHUB_REPOSITORY}/actions/workflows/${wf.file}/runs?branch=main&event=workflow_dispatch&status=${status}&per_page=100&page=${page}`);
    if (!Array.isArray(r.workflow_runs) || !Number.isInteger(r.total_count)) throw new Refusal(`GitHub's run list for ${wf.file} has no runs or count`);
    // A count that moves between pages means a run joined or left the list while it was read.
    count ??= r.total_count;
    if (r.total_count !== count) throw new Refusal(`GitHub's run list for ${wf.file} changed while it was read. Dispatch again`);
    for (const run of r.workflow_runs) {
      // A run seen twice means the list moved while it was read (a new run pushes the rest down a page).
      if (out.some((o) => o.id === run.id)) throw new Refusal(`GitHub's run list for ${wf.file} changed while it was read. Dispatch again`);
      out.push({ ...run, wf });
    }
    if (out.length >= r.total_count || r.workflow_runs.length === 0) {
      if (out.length !== r.total_count) throw new Refusal(`GitHub's run list for ${wf.file} gave ${out.length} runs; it counts ${r.total_count}`);
      return out;
    }
  }
}

/** The commit a run released, read from its title (plan, section 8, PR c point 1); null when it names none. */
function releasedBy(run) {
  for (const re of run.wf.titles) {
    const m = re.exec(run.display_title ?? '');
    if (m) return m[1];
  }
  if (run.display_title === run.wf.headTitle && SHA.test(run.head_sha ?? '')) {
    // Before run titles named it, a run released its head; deploy-production only from the commit that forced that.
    return run.wf.file !== 'deploy-production.yml' || isAncestor(HEAD_RULE_FROM, run.head_sha) ? run.head_sha : null;
  }
  return null;
}

// GitHub gives step times as 2026-12-15T20:17:39Z (read on run 277's job list); compared as numbers. Only that
// form, in UTC, of a date that exists, is read: no other form is guessed at (review of 931cfa60).
const timeOf = (t) => {
  if (typeof t !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(t)) return NaN;
  const at = Date.parse(t);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 19) === t.slice(0, 19) ? at : NaN;
};
const UNFINISHED = ['queued', 'in_progress', 'waiting', 'requested', 'pending'];
/**
 * X: what the wait step that passed LAST put live (plan, section 8, PR c point 3), by when that step finished, over
 * every attempt of every completed release run (a run created earlier can take production later), and what was tried
 * after it. One job list per run: about one GitHub call per release run of the last 90 days.
 */
// A release run still going (other than this one) may put a version live after this check, or hold an attempt
// that already did, which the completed list does not show (review of 296419a4).
function noneGoing() {
  for (const wf of WORKFLOWS) {
    for (const status of UNFINISHED) {
      const going = runsOf(wf, status).find((r) => String(r.id) !== String(env.GITHUB_RUN_ID));
      if (going) throw new Refusal(`run ${going.run_number} of ${wf.file} is still going (${status}). Wait for it to end, or cancel it, then dispatch again`);
    }
  }
}

function serving() {
  const lives = [];
  const tries = [];
  for (const run of WORKFLOWS.flatMap((wf) => runsOf(wf, 'completed'))) {
    const list = gh(`repos/${env.GITHUB_REPOSITORY}/actions/runs/${run.id}/jobs?per_page=100&filter=all`);
    if (!Array.isArray(list.jobs) || list.jobs.length !== list.total_count) throw new Refusal(`GitHub's job list for run ${run.run_number} of ${run.wf.file} could not be read in full`);
    for (const job of list.jobs.filter((j) => j.name === run.wf.job)) {
      const steps = job.steps ?? [];
      const wait = steps.find((s) => s.name === WAIT);
      const deploy = steps.find((s) => DEPLOY.test(s.name) && ['success', 'failure'].includes(s.conclusion));
      if (wait?.conclusion === 'success') {
        const at = timeOf(wait.completed_at);
        if (!Number.isFinite(at)) throw new Refusal(`run ${run.run_number} of ${run.wf.file}: GitHub gives no time for its wait step`);
        lives.push({ run, job, at });
      } else if (deploy) {
        const at = timeOf(deploy.completed_at);
        if (!Number.isFinite(at)) throw new Refusal(`run ${run.run_number} of ${run.wf.file}: GitHub gives no time for its deploy step`);
        tries.push({ run, at });
      }
    }
  }
  const live = lives.sort((a, b) => b.at - a.at)[0];
  if (!live) throw new Refusal('no run that GitHub still lists put a version live');
  const x = releasedBy(live.run);
  const tie = lives.find((l) => l.at === live.at && releasedBy(l.run) !== x);
  if (tie) throw new Refusal(`runs ${live.run.run_number} and ${tie.run.run_number} put different commits live in the same second: which serves cannot be told`);
  if (!x) throw new Refusal(`run ${live.run.run_number} of ${live.run.wf.file} put a version live whose commit its title does not name`);
  const notes = [];
  if (live.job.conclusion !== 'success') notes.push(`Run ${live.run.run_number} put ${x} live and then failed its checks.`);
  const after = new Map();
  // A deploy in the same second as X's wait cannot be placed before or after it: a note, as for one after it.
  for (const t of tries.filter((t) => t.at >= live.at)) after.set(t.run.id, t.run);
  for (const run of after.values()) notes.push(`Run ${run.run_number} tried to put ${releasedBy(run) ?? 'a commit its title does not name'} in; whether it served is not known.`);
  return { x, run: live.run, notes };
}

function released() {
  const y = env.CONFIRM_SHA ?? '';
  const main = env.MAIN_SHA ?? '';
  if (!SHA.test(y)) throw new Refusal('confirm_sha must be the full 40-character lowercase SHA of the commit to go back to');
  if (y === main) throw new Refusal('confirm_sha is main\'s newest commit: that is a normal release, not a go-back. Dispatch with allow_rollback=NO');
  if (env.GITHUB_RUN_ATTEMPT !== '1') throw new Refusal('a go-back is never a re-run (a re-run keeps the first run\'s inputs). Dispatch a fresh run');
  const newest = gh(`repos/${env.GITHUB_REPOSITORY}/git/ref/heads/main`)?.object?.sha;
  if (!SHA.test(newest ?? '')) throw new Refusal('main\'s newest commit could not be read');
  if (newest !== main) throw new Refusal(`this run is for ${main}, and main's newest is now ${newest}. Dispatch again from main`);
  noneGoing();
  if (!isAncestor(y, main) || !git('cat-file', '-t', y).startsWith('commit')) throw new Refusal(`${y} is not a commit on main`);

  const releases = WORKFLOWS.flatMap((wf) => runsOf(wf, 'success')).sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((run) => ({ run, commit: releasedBy(run) })).filter((r) => r.commit);
  const last = releases.find((r) => r.commit === y);
  if (!last) {
    const days = (Date.parse(env.NOW ?? new Date().toISOString()) - Number(git('show', '-s', '--format=%ct', y)) * 1000) / 86400000;
    const old = days > 90 ? ' GitHub keeps runs for 90 days, so this cannot tell whether it was released.' : '';
    throw new Refusal(`${y} was not released by any successful run GitHub lists (${releases.length} read).${old} Go back by hand: App Overwatch, az containerapp revision copy`);
  }
  const { x, run, notes } = serving();
  // Again after X is read: a run re-run in between leaves the completed list with all its attempts (review of 931cfa60).
  noneGoing();
  if (x === y) throw new Refusal(`${y} is what production runs (run ${run.run_number}): nothing to go back from`);
  if (!isAncestor(y, x)) throw new Refusal(`${y} is not older than ${x}, which production runs (run ${run.run_number}): not a go-back`);

  // --no-renames: a renamed file is listed under both names, so the name Y had is read too.
  const differ = git('diff', '--no-renames', '--name-only', y, main, '--', 'infra/azure').split('\n').filter(Boolean).sort();
  const listed = [...new Set((env.REVIEWED_SCHEMA_FILES ?? '').split(/[\s,]+/).filter(Boolean))].sort();
  if (differ.join('\n') !== listed.join('\n')) {
    throw new Refusal(`reviewed_schema_files must list exactly the files under infra/azure that differ between ${y} and main's newest, no more and no fewer.`
      + ` They are: ${differ.length ? differ.join(' ') : '(none: leave it empty)'}.`);
  }

  const back = new Set(releases.map((r) => r.commit).filter((c) => c !== y && isAncestor(y, c) && isAncestor(c, x))).size;
  const undone = git('log', '--first-parent', '--format=%h %s', `${y}..${x}`).split('\n').filter(Boolean);
  say(`## Going back from ${x} to ${y}`);
  say();
  say(`- What production runs, ${x}, is read from GitHub's run history: run ${run.run_number} is the run whose wait step passed last.`);
  for (const note of notes) say(`- ${note}`);
  say(`- ${y} was last released by run ${last.run.run_number} at ${last.run.created_at}. It is ${back} release(s) back; only the release just before ${x} has already run on this database.`);
  say(`- Main's settings stay: if a setting is the fault, going back does not help.`);
  say(`- Not checked by this run: data loaded since ${y} was released, protections ${y} lacks, recordings on tablets not sent yet.`);
  say(`- Until the fault is fixed or taken out on main, hold all releases.`);
  say();
  say(`### ${undone.length} change(s) undone`);
  say();
  for (const line of undone.slice(0, 60)) say(`- ${line}`);
  if (undone.length > 60) say(`- ... and ${undone.length - 60} more`);
  say();
  say(`### Schema files that differ, listed as reviewed: ${differ.length}`);
  say();
  for (const f of differ) say(`- ${f}`);
  if (differ.length) say(`\nLook in them for: a new required column without a default, a narrowed value list, a changed unique key, a new trigger, a withdrawn right, anything dropped or renamed.`);
}

/** Starts Postgres 16 in a container on this runner, compares the two trees on it, and writes Y's catalog file. */
function compare() {
  const out = env.CATALOG_FILE;
  if (!out) throw new Refusal('CATALOG_FILE is not set');
  if (!PG_IMAGE.test(env.PG_IMAGE ?? '')) throw new Refusal('PG_IMAGE must be public.ecr.aws/docker/library/postgres:16 pinned by its sha256 digest');
  if (!SHA.test(env.CONFIRM_SHA ?? '') || !SHA.test(env.MAIN_SHA ?? '')) throw new Refusal('CONFIRM_SHA and MAIN_SHA must be full 40-character SHAs');
  const password = crypto.randomBytes(18).toString('hex');
  const docker = (...args) => {
    try {
      return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch (e) {
      throw new Refusal(`docker ${args[0]} failed: ${String(e.stderr ?? e.message).trim().split('\n')[0]}`);
    }
  };
  let id;
  try {
    id = docker('run', '-d', '--rm', '-e', `POSTGRES_PASSWORD=${password}`, '-p', '127.0.0.1::5432', env.PG_IMAGE);
    const port = docker('port', id, '5432/tcp').split('\n')[0].split(':').pop();
    let ready = false;
    for (let i = 0; i < 90 && !ready; i += 1) {
      ready = spawnSync('docker', ['exec', id, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-q']).status === 0;
      if (!ready) spawnSync('sleep', ['1']);
    }
    if (!ready) throw new Refusal('the Postgres container did not become ready');
    const version = docker('exec', id, 'postgres', '--version');
    const r = spawnSync(process.execPath, [`${env.GITHUB_WORKSPACE}/apps/web/scripts/schema-catalog-compare.mjs`, '--pg', `postgres://postgres:${password}@127.0.0.1:${port}/postgres`,
      '--older', env.CONFIRM_SHA, '--newer', env.MAIN_SHA, '--save-older', out, '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    let result = {};
    try { result = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* read below as refused */ }
    say(`## The database trees of ${env.CONFIRM_SHA} and ${env.MAIN_SHA}, compared on ${version}`);
    say();
    const stops = result.results?.[0]?.stops ?? [];
    for (const s of stops) say(`- **STOP** table ${s.table}: ${s.rule}: ${s.detail}. File: ${s.file}.`);
    for (const s of result.results?.[0]?.summary ?? []) say(`- for a person: ${s}`);
    if (r.status === 1 && stops.length) throw new Refusal(`going back would leave ${env.CONFIRM_SHA} without what it relies on (${stops.length} stop(s), above). Go back by hand only with a person reading those files: App Overwatch`);
    if (r.status !== 0 || result.results?.length !== 1) throw new Refusal(`the compare refused: ${result.refused || r.stderr.trim().split('\n').pop() || 'no result'}`);
    const sha = crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex');
    say(`- Catalog file of ${env.CONFIRM_SHA}: SHA-256 ${sha}`);
    if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `catalog_sha256=${sha}\n`);
  } finally {
    if (id) spawnSync('docker', ['rm', '-f', id], { stdio: 'ignore' });
  }
}

/** The catalog file must be the one compare hashed; then the read-only check of the database. */
function check() {
  const file = env.CATALOG_FILE;
  if (!file || !fs.existsSync(file)) throw new Refusal('the catalog file is missing');
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (!/^[0-9a-f]{64}$/.test(env.CATALOG_SHA256 ?? '') || sha !== env.CATALOG_SHA256) throw new Refusal(`the catalog file's SHA-256 is ${sha}, not the ${env.CATALOG_SHA256 || '(none)'} the compare wrote`);
  const r = spawnSync(process.execPath, [`${env.GITHUB_WORKSPACE}/apps/web/scripts/schema-catalog-compare.mjs`, '--check', file, '--db', env.DATABASE_URL ?? '', '--json'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let result = {};
  try { result = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* read below as refused */ }
  say(`## The database against the catalog file of ${JSON.parse(fs.readFileSync(file, 'utf8')).ref} (read only)`);
  say();
  const versions = result.results?.[0]?.serverVersions;
  if (versions) say(`- Postgres: the catalog file was made on ${versions.file}; the database runs ${versions.database}. A stop that only a minor version explains is a false stop: tell App Overwatch.`);
  const stops = result.results?.[0]?.stops ?? [];
  for (const s of stops) say(`- **STOP** table ${s.table}: ${s.rule}: ${s.detail}. File: ${s.file}.`);
  for (const s of result.results?.[0]?.summary ?? []) say(`- for a person: ${s}`);
  if (r.status === 1 && stops.length) throw new Refusal('the database differs from the migration files (drift); tell App Overwatch; the way by hand stays');
  if (r.status !== 0 || result.results?.length !== 1) throw new Refusal(`the check refused: ${result.refused || r.stderr.trim().split('\n').pop() || 'no result'}`);
  say('- No drift: the database has everything the catalog file has, as it has it.');
}

const command = { released, compare, check }[process.argv[2]];
let code = 0;
try {
  if (!command) throw new Refusal('usage: release-go-back.mjs released|compare|check');
  command();
} catch (e) {
  if (!(e instanceof Refusal)) throw e;
  say(`\n**Refused:** ${e.message}.`);
  console.log(`::error::${e.message}.`);
  code = 1;
}
const text = `${lines.join('\n')}\n`;
process.stdout.write(text);
if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, text);
process.exitCode = code;
