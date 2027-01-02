#!/usr/bin/env node
/* Starts a fresh offline copy of the app, walks the jobs on it, prints the list, and stops the copy.

     node apps/web/e2e-walk/run.mjs               every job
     node apps/web/e2e-walk/run.mjs AT3 CO2       only these jobs
     node apps/web/e2e-walk/run.mjs --keep AT3    leave the copy running, and use one that already runs

   It ends with 1 when a job failed. Everything is described in docs/OFFLINE_RUNTIME.md. */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const repo = path.resolve(web, '..', '..');
const launcher = path.join('scripts', 'offline-runtime.mjs');
const stateFile = path.join(repo, '.ppbf-offline', 'runtime-state.json');
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const jobs = args.filter((arg) => !arg.startsWith('--')).map((arg) => arg.toUpperCase());
const port = process.env.WALK_PORT ?? '3130';

/* PostgreSQL refuses to run as root, which is who a cloud container usually is. On Linux the same files can be
   used under another user number without changing who owns them. */
if (process.platform === 'linux' && process.getuid?.() === 0) {
  const again = spawnSync('unshare', ['--user', '--map-user=1000', '--map-group=1000', process.execPath, fileURLToPath(import.meta.url), ...args], { stdio: 'inherit' });
  if (again.error) console.error('PostgreSQL cannot run as root, and `unshare` is not here to run as somebody else. Run this as another user.');
  process.exit(again.status ?? 1);
}

/* The promise of the walk: no faked server answers. */
const FAKES = /\.(route|routeFromHAR|routeWebSocket|fulfill)\(/;
for (const file of fs.readdirSync(here).filter((name) => name.endsWith('.ts'))) {
  fs.readFileSync(path.join(here, file), 'utf8').split('\n').forEach((line, index) => {
    if (FAKES.test(line)) {
      console.error(`${file}:${index + 1} fakes a server answer. The walk uses real ones only.`);
      process.exit(1);
    }
  });
}

const answers = async (url) => fetch(url, { redirect: 'manual' }).then((response) => response.status === 200, () => false);
const state = () => {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    return null;
  }
};
const isUp = async (launchedBy) => state() !== null && (!launchedBy || state().launcherPid === launchedBy) && answers(`http://127.0.0.1:${state().appPort}/login`);

/** Something already listens on the port. This checkout's own older copy may: its launcher stops it. */
const portIsTaken = () => new Promise((resolve) => {
  const socket = net.connect(Number(port), '127.0.0.1');
  socket.once('connect', () => { socket.destroy(); resolve(String(state()?.appPort) !== port); });
  socket.once('error', () => resolve(false));
});

/** The copy this run started, to be stopped by this run. Null when it found one running. */
let copy = null;

async function start() {
  if (await portIsTaken()) {
    console.error(`Port ${port} is in use by something else. Choose another one: WALK_PORT=3140 node apps/web/e2e-walk/run.mjs`);
    process.exit(1);
  }
  fs.mkdirSync(path.join(repo, '.ppbf-offline'), { recursive: true });
  const logFile = path.join(repo, '.ppbf-offline.walk.log');
  const log = fs.openSync(logFile, 'w');
  copy = spawn(process.execPath, [launcher, '--reset', '--port', port], { cwd: web, stdio: ['ignore', log, log], detached: keep });
  for (let second = 0; second < 180 && copy.exitCode === null; second += 1) {
    // Only the copy just started: the state file of an older one can still be there for a moment.
    if (await isUp(copy.pid)) {
      console.log(`The offline copy is ready after ${second} s on port ${port}. Its log: ${logFile}`);
      if (keep) copy.unref();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  console.error(`The offline copy did not start. The end of its log:\n${fs.readFileSync(logFile, 'utf8').split('\n').slice(-40).join('\n')}`);
  await stop();
  process.exit(1);
}

/* Ends the app this run started. Its launcher sees that, stops the database, puts back the files Next changed, and
   ends too; a signal to the launcher itself would end it before it has put them back. */
async function stop() {
  if (copy === null || copy.exitCode !== null) return;
  const gone = new Promise((resolve) => copy.once('exit', () => resolve(true)));
  const app = state()?.nextPid;
  if (app) process.kill(app);
  else copy.kill();
  const late = new Promise((resolve) => setTimeout(() => resolve(false), 30_000).unref());
  if (!await Promise.race([gone, late])) console.error('The offline copy did not stop within 30 s.');
}

if (!(keep && await isUp())) await start();

const walked = spawnSync(process.execPath, [
  path.join(repo, 'node_modules', '@playwright', 'test', 'cli.js'), 'test', '--config', path.join(here, 'playwright.config.ts'),
  ...(jobs.length ? ['--grep', `\\b(${jobs.join('|')})\\b`] : []),
], { cwd: here, stdio: 'inherit', env: { ...process.env, WALK_JOBS: jobs.join(',') } });

if (!keep) await stop();
process.exit(walked.status ?? 1);
