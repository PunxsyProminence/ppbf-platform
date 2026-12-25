// The go-back check that applies both trees to a real Postgres and compares
// the catalogs (schema-catalog-compare.mjs). This suite runs it on the
// embedded Postgres the pg suites use (embedded-postgres 18.4.0-beta.17);
// production runs 16, and the job that calls the check gives it a 16 server.
//
// Each case is a small tree written to a temp folder (a base file, migrations
// and the apply-migrations.yml that orders them), except the real pairs, which
// are read from git.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

jest.setTimeout(600_000);

const SCRIPT = path.resolve(__dirname, 'schema-catalog-compare.mjs');
const SERVER_SCRIPT_PATH = path.resolve(__dirname, 'test-embedded-pg-server.mjs');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-schema-catalog-compare-pg-test-${Date.now()}`);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-compare-trees-'));

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
const adminUrl = () => `postgres://postgres:postgres@localhost:${PG_PORT}/postgres`;

type Stop = { id: string; table: string; rule: string; detail: string; file: string };
type Result = { older: string; newer: string; stops: Stop[]; summary: string[] };
type Run = { code: number; out: { results?: Result[]; refused?: string }; stderr: string };

function run(args: string[]): Promise<Run> {
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args, '--json'], { maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 99) : 0;
      let out = {};
      try { out = JSON.parse(stdout.trim().split('\n').pop() ?? '{}'); } catch { out = {}; }
      resolve({ code, out, stderr });
    });
  });
}

const compare = (older: string, newer: string) => run(['--pg', adminUrl(), '--older', older, '--newer', newer]);
const stopsOf = (r: Run) => r.out.results?.[0]?.stops ?? [];
const ids = (r: Run) => stopsOf(r).map((s) => s.id).sort();

let n = 0;
/** A made-up tree: a base schema and migrations, applied in the order given (or in `order`). */
function tree(base: string, migrations: Array<[string, string]> = [['noop', 'select 1;']], order?: string[]): string {
  n += 1;
  const root = path.join(tmp, `t${n}`);
  fs.mkdirSync(path.join(root, 'infra/azure'), { recursive: true });
  fs.mkdirSync(path.join(root, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(root, 'infra/azure/pilot_slice_postgres.sql'), `create schema if not exists pilot;\n${base}`);
  for (const [stem, sql] of migrations) fs.writeFileSync(path.join(root, `infra/azure/pilot_slice_postgres_${stem}_migration.sql`), sql);
  const stems = order ?? migrations.map(([stem]) => stem);
  fs.writeFileSync(path.join(root, '.github/workflows/apply-migrations.yml'),
    `      all)\n        for m in ${stems.map((stem) => stem.replace(/_/g, '-')).join(' ')}; do\n`);
  return root;
}

const BASE = 'create table pilot.t (id uuid primary key, a int not null, b text, c text, unique (a));\n';
const file = (stem: string) => `pilot_slice_postgres_${stem}_migration.sql`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(what: string, ready: () => Promise<boolean>) {
  for (let i = 0; i < 600; i += 1) {
    if (await ready()) return;
    await sleep(50);
  }
  throw new Error(`never seen: ${what}`);
}

/** The statements running now that start this way (and, if asked, wait on a lock). */
const active = async (admin: Client, like: string, waiting = false) => (await admin.query(
  "select pid from pg_stat_activity where state = 'active' and query like $1 and (not $2 or wait_event_type = 'Lock')", [like, waiting])).rows;

/**
 * Every database and role a run made that is still there, databases first. The server finishes a statement whose
 * client has gone, so this first waits until none of a run's statements is still going.
 */
const left = async (admin: Client): Promise<Array<{ kind: string; n: string }>> => {
  await waitFor('the server done with the run', async () => (await active(admin, '%goback%')).length === 0);
  return (await admin.query("select 'database' as kind, datname as n from pg_database where datname like 'goback%' union all select 'role', rolname from pg_roles where rolname like 'goback%' order by 1")).rows;
};

async function withAdmin(fn: (admin: Client) => Promise<void>) {
  const admin = new Client({ connectionString: adminUrl() });
  await admin.connect();
  try { await fn(admin); } finally {
    // What a failed case left (the script still running, a database, a role), so it fails alone.
    for (const s of started.splice(0)) { s.child.kill('SIGKILL'); await s.exited; }
    for (const { kind, n: name } of (await left(admin))) await admin.query(`drop ${kind} if exists ${name}${kind === 'database' ? ' with (force)' : ''}`);
    await admin.end();
  }
}

type Started = { child: ChildProcessByStdio<null, null, Readable>; stderr: () => string; exited: Promise<number | null> };
const started: Started[] = [];
const slow = (seconds: number) => tree(BASE, [['slow', `select pg_sleep(${seconds});`]]);

/** The script's exit code, or 'still running' when it has none after 40 seconds: a hang fails its own case. */
const exitOf = (s: Started) => Promise.race([s.exited, new Promise<string>((r) => { setTimeout(r, 40_000, 'still running').unref(); })]);

/** Starts the script on a tree with a slow migration, for a signal to stop. */
const start = (nodeArgs: string[] = [], seconds = 30) => startNode([...nodeArgs, SCRIPT, '--pg', adminUrl(), '--older', tree(BASE), '--newer', slow(seconds)]);

function startNode(args: string[]): Started {
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  // 'close', not 'exit': by then all of stderr has been read.
  const s = { child, stderr: () => stderr, exited: new Promise<number | null>((resolve) => child.once('close', (code) => resolve(code))) };
  started.push(s);
  return s;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') { reject(new Error('no free port')); return; }
      server.close(() => resolve(address.port));
    });
  });
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => { stderrOutput += chunk.toString(); });
  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => { rl.close(); reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`)); }, 120_000);
    rl.on('line', (line) => { if (line.includes('EMBEDDED_PG_READY')) { clearTimeout(timeout); rl.close(); resolve(); } });
    serverProcess.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`)); });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    const done = setTimeout(resolve, 15_000);
    done.unref();
    serverProcess.once('exit', () => { clearTimeout(done); resolve(); });
    serverProcess.kill('SIGTERM');
  });
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* cleanup is best-effort */ }
});

describe('real releases, read from git', () => {
  test('411333a2 from 1a6b2284: the calibration unique key main dropped is a stop naming its file', async () => {
    const r = await compare('411333a2cc', '1a6b2284c9');
    expect(r.code).toBe(1);
    expect(stopsOf(r).map((s) => [s.id, s.file])).toEqual([
      ['key:pilot.pilot_calibration_sets_one_per_annotator_uq', file('calibration_remark_pass')],
    ]);
  });

  test('pilot_drill_library_one_active_name and pilot_drills_one_name_per_org: a WHERE part changed under the same name', async () => {
    const library = await compare('221115957ae43f53d339c782ca1254fd61c35f7b', '08dcf06b7339fc59bec8b41121e1e8eaa49576b9');
    expect(ids(library)).toEqual(['keydef:pilot.pilot_drill_library_one_active_name']);
    const drills = await compare('51f20095624a06d336ae4eec4c4aaf4f4ba9cc45', 'b586e6441d077b02f17b258ca2f2b88c43636ab1');
    expect(ids(drills)).toEqual(['keydef:pilot.pilot_drills_one_name_per_org', 'req:pilot.drills.lineage_id']);
    expect(stopsOf(drills).every((s) => s.file === file('drill_versioning'))).toBe(true);
  });
});

describe('the rules, on made-up trees', () => {
  test('two identical trees: no stop, exit 0', async () => {
    const r = await compare(tree(BASE), tree(BASE));
    expect([r.code, stopsOf(r)]).toEqual([0, []]);
  });

  test('a renamed column is a stop naming the old name and the file', async () => {
    const r = await compare(tree(BASE), tree(BASE, [['rename_b', 'alter table pilot.t rename column b to bb;']]));
    expect(stopsOf(r).map((s) => [s.id, s.file])).toEqual([['col:pilot.t.b', file('rename_b')]]);
  });

  test('a key with no name gets the name Postgres gives it, and its drop is a stop', async () => {
    const r = await compare(tree(BASE), tree(BASE, [['drop_a_key', 'alter table pilot.t drop constraint t_a_key;']]));
    expect(ids(r)).toEqual(['key:pilot.t_a_key']);
  });

  test('a required column added in two steps names the step that made it required', async () => {
    const r = await compare(tree(BASE), tree(BASE, [['add_z', 'alter table pilot.t add column z int;'], ['z_required', 'alter table pilot.t alter column z set not null;']]));
    expect(stopsOf(r).map((s) => [s.id, s.file])).toEqual([['req:pilot.t.z', file('z_required')]]);
  });

  test('required means NOT NULL or a NOT NULL domain, with no default; a default, an identity or a generated column fills itself', async () => {
    const domain = await compare(tree(BASE), tree(BASE, [['dom', 'create domain pilot.d as int not null; alter table pilot.t add column z pilot.d;']]));
    expect(ids(domain)).toEqual(['req:pilot.t.z']);
    const filled = await compare(tree(BASE), tree(BASE, [['filled', `create domain pilot.d as int not null default 0;
      alter table pilot.t add column z pilot.d, add column w int not null default 1, add column v int generated always as identity,
        add column u int generated always as (a + 1) stored, add column s int;`]]));
    expect(ids(filled)).toEqual([]);
    const nullDefault = await compare(tree(BASE), tree(BASE, [['null_default', 'alter table pilot.t add column z int default null; alter table pilot.t alter column z set not null;']]));
    expect(ids(nullDefault)).toEqual(['req:pilot.t.z']);
  });

  test('a key changed under the same name: its columns, its WHERE part; the same again is no stop', async () => {
    const y = tree(`${BASE}create unique index t_bc on pilot.t (b);\n`);
    expect(ids(await compare(y, tree(`${BASE}create unique index t_bc on pilot.t (b) where b is not null;\n`)))).toEqual(['keydef:pilot.t_bc']);
    expect(ids(await compare(y, tree(`${BASE}create unique index t_bc on pilot.t (b, c);\n`)))).toEqual(['keydef:pilot.t_bc']);
    expect(ids(await compare(y, tree(`${BASE}create unique index t_bc on pilot.t (b);\n`)))).toEqual([]);
  });

  test('a column type changed under the same name is a stop', async () => {
    const r = await compare(tree(BASE), tree(BASE, [['retype', 'alter table pilot.t alter column b type varchar(20);']]));
    expect(ids(r)).toEqual(['type:pilot.t.b']);
  });

  test('where each tree ends up: a key Y made and dropped again is no stop; a dropped table is one stop', async () => {
    const y = tree(BASE, [['add_k', 'create unique index t_k on pilot.t (c);'], ['drop_k', 'drop index pilot.t_k;']]);
    expect(ids(await compare(y, tree(BASE)))).toEqual([]);
    const gone = await compare(tree(BASE), tree(BASE, [['drop_t', 'drop table pilot.t;']]));
    expect(stopsOf(gone).map((s) => [s.id, s.file])).toEqual([['table:pilot.t', file('drop_t')]]);
  });

  test('DO blocks run as Postgres runs them: a guarded drop is a stop', async () => {
    const r = await compare(tree(BASE), tree(BASE, [['guarded', `do $$ begin
      if exists (select 1 from pg_constraint where conname = 't_a_key') then alter table pilot.t drop constraint t_a_key; end if;
    end $$;`]]));
    expect(ids(r)).toEqual(['key:pilot.t_a_key']);
  });

  test('each tree in its own order: the same files in two orders end differently', async () => {
    const files: Array<[string, string]> = [['add_z', 'alter table pilot.t add column if not exists z int;'], ['drop_z', 'alter table pilot.t drop column if exists z;']];
    const r = await compare(tree(BASE, files, ['drop_z', 'add_z']), tree(BASE, files, ['add_z', 'drop_z']));
    expect(ids(r)).toEqual(['col:pilot.t.z']);
  });

  test('what only Y has names Y\'s file', async () => {
    const r = await compare(tree(BASE, [['y_only', 'alter table pilot.t add column y int unique;']]), tree(BASE));
    expect(stopsOf(r).map((s) => [s.id, s.file])).toEqual([
      ['col:pilot.t.y', `(not in main) ${file('y_only')} in Y`],
      ['key:pilot.t_y_key', `(not in main) ${file('y_only')} in Y`],
    ]);
  });

  test('check rules, foreign keys, triggers, narrowed enums and a NOT NULL on a column Y has go to the summary, not the stops', async () => {
    const y = tree(`create type pilot.e as enum ('a', 'b');\n${BASE}`);
    const r = await compare(y, tree(`create type pilot.e as enum ('a');\n${BASE}`, [['rules', `alter table pilot.t add constraint t_c check (c <> '');
      create table pilot.u (id uuid primary key); alter table pilot.t add constraint t_fk foreign key (id) references pilot.u (id);
      create function pilot.f() returns trigger language plpgsql as $f$ begin return new; end $f$;
      create trigger t_trg before insert on pilot.t for each row execute function pilot.f();
      alter table pilot.t alter column b set not null;`]]));
    expect([r.code, ids(r), r.out.refused]).toEqual([0, [], undefined]);
    const summary = r.out.results?.[0]?.summary.join('\n') ?? '';
    for (const word of ['check rule t_c added', 'foreign key t_fk added', 'trigger t_trg added', 'enum values Y has and main has not: b', 'column b: text in Y; text required in main']) {
      expect(summary).toContain(word);
    }
  });

  // GOBACK-1 PR c, question 6 (OVERWATCH 7749264932 on #2805): a function or trigger Y has and main lacks stops.
  const FN = `${BASE}create function pilot.score(a int, b text) returns int language sql as $f$ select a $f$;
create function pilot.guard() returns trigger language plpgsql as $f$ begin return new; end $f$;
create trigger t_guard before insert on pilot.t for each row execute function pilot.guard();\n`;

  test('a function Y has that main dropped, or whose arguments changed, is a stop naming the file', async () => {
    const dropped = await compare(tree(FN), tree(FN, [['drop_score', 'drop function pilot.score(int, text);']]));
    expect(stopsOf(dropped).map((s) => [s.id, s.file])).toEqual([['function:pilot.score(a integer, b text)', file('drop_score')]]);
    const args = await compare(tree(FN), tree(FN, [['score_args', `drop function pilot.score(int, text);
      create function pilot.score(a int, b text, c int) returns int language sql as $f$ select a $f$;`]]));
    expect(ids(args)).toEqual(['function:pilot.score(a integer, b text)']);
  });

  test('a function body changed, a function main adds, the same functions: no stop; a changed body goes to the summary', async () => {
    const body = await compare(tree(FN), tree(FN, [['score_body', 'create or replace function pilot.score(a int, b text) returns int language sql as $f$ select a + 1 $f$;']]));
    expect([body.code, ids(body)]).toEqual([0, []]);
    expect(body.out.results?.[0]?.summary.join('\n')).toContain('function pilot.score(a integer, b text) changed');
    const added = await compare(tree(FN), tree(FN, [['more', 'create function pilot.extra() returns int language sql as $f$ select 1 $f$;']]));
    expect([added.code, ids(added)]).toEqual([0, []]);
  });

  test('a trigger Y has on a table Y has that main dropped or renamed is a stop; a changed trigger or one on a table main dropped is not a trigger stop', async () => {
    const dropped = await compare(tree(FN), tree(FN, [['drop_guard', 'drop trigger t_guard on pilot.t;']]));
    expect(stopsOf(dropped).map((s) => [s.id, s.file])).toEqual([['trigger:pilot.t.t_guard', file('drop_guard')]]);
    const renamed = await compare(tree(FN), tree(FN, [['rename_guard', 'alter trigger t_guard on pilot.t rename to t_guard2;']]));
    expect(ids(renamed)).toEqual(['trigger:pilot.t.t_guard']);
    const changed = await compare(tree(FN), tree(FN, [['guard_update', `drop trigger t_guard on pilot.t;
      create trigger t_guard before insert or update on pilot.t for each row execute function pilot.guard();`]]));
    expect([changed.code, ids(changed)]).toEqual([0, []]);
    expect(changed.out.results?.[0]?.summary.join('\n')).toContain('trigger t_guard changed');
    const table = await compare(tree(FN), tree(FN, [['drop_t', 'drop table pilot.t;']]));
    expect(ids(table).filter((id) => id.startsWith('trigger:'))).toEqual([]);
  });

  test('an extension Y has and main drops is a stop: its functions go with it', async () => {
    const ext = 'create extension if not exists pgcrypto;\n';
    const r = await compare(tree(`${ext}${FN}`), tree(`${ext}${FN}`, [['drop_ext', 'drop extension pgcrypto;']]));
    expect(stopsOf(r).map((s) => [s.id, s.file])).toEqual([['extension:pgcrypto', file('drop_ext')]]);
    const same = await compare(tree(`${ext}${FN}`), tree(`${ext}${FN}`));
    expect([same.code, ids(same)]).toEqual([0, []]);
  });

  test('a trigger main replaced by a check rule of the same name is still a stop; one main disabled is a change in the summary', async () => {
    const replaced = await compare(tree(FN), tree(FN, [['guard_to_check', 'drop trigger t_guard on pilot.t; alter table pilot.t add constraint t_guard check (a > 0);']]));
    expect(ids(replaced)).toEqual(['trigger:pilot.t.t_guard']);
    const disabled = await compare(tree(FN), tree(FN, [['guard_off', 'alter table pilot.t disable trigger t_guard;']]));
    expect([disabled.code, ids(disabled)]).toEqual([0, []]);
    expect(disabled.out.results?.[0]?.summary.join('\n')).toMatch(/trigger t_guard changed: .* in Y; .* \(disabled\) in main/);
    const replica = await compare(tree(FN), tree(FN, [['guard_replica', 'alter table pilot.t enable replica trigger t_guard;']]));
    expect(replica.out.results?.[0]?.summary.join('\n')).toMatch(/trigger t_guard changed: .* in Y; .* \(replica only: off in normal sessions\) in main/);
    const always = await compare(tree(FN), tree(FN, [['guard_always', 'alter table pilot.t enable always trigger t_guard;']]));
    expect(always.out.results?.[0]?.summary.join('\n')).toMatch(/trigger t_guard changed: .* in Y; .* \(always\) in main/);
  });
});

describe('views, and the column fields Overwatch round 52 asked for', () => {
  const VIEW = `${BASE}create view pilot.v as select id, a, b from pilot.t;\n`;

  test('a view that loses, retypes or drops a column, or goes, is a stop like a table', async () => {
    expect(ids(await compare(tree(VIEW), tree(VIEW)))).toEqual([]);
    expect(ids(await compare(tree(VIEW), tree(VIEW, [['v_less', 'drop view pilot.v; create view pilot.v as select id, a from pilot.t;']])))).toEqual(['col:pilot.v.b']);
    expect(ids(await compare(tree(VIEW), tree(VIEW, [['v_retype', 'drop view pilot.v; create view pilot.v as select id, a::text as a, b from pilot.t;']])))).toEqual(['type:pilot.v.a']);
    const gone = await compare(tree(VIEW), tree(VIEW, [['v_gone', 'drop view pilot.v;']]));
    expect(stopsOf(gone).map((s) => [s.id, s.rule, s.file])).toEqual([['table:pilot.v', 'view dropped or renamed', file('v_gone')]]);
  });

  test('the default itself, identity and generated on a column Y has are compared, and go to the summary', async () => {
    const y = tree(`${BASE}alter table pilot.t add column k text default 'open_floor';\n`);
    const r = await compare(y, tree(`${BASE}alter table pilot.t add column k text default 'other';\n`));
    expect([r.code, ids(r)]).toEqual([0, []]);
    expect(r.out.results?.[0]?.summary.join('\n')).toContain('column k:');
    const ident = await compare(tree(`${BASE}alter table pilot.t add column k int;\n`), tree(`${BASE}alter table pilot.t add column k int generated by default as identity;\n`));
    expect(ident.out.results?.[0]?.summary.join('\n')).toContain('identity d');
  });
});

describe('what the first review found (each measured on 16.15)', () => {
  const add = (sql: string) => compare(tree(BASE), tree(BASE, [['x', sql]]));

  test('a default that gives NULL is no default: a required column with one is a stop', async () => {
    for (const d of ['null::numeric(10,2)', 'nullif(1, 1)', '(case when false then 1 end)']) {
      expect(ids(await add(`alter table pilot.t add column z numeric(10,2) not null default ${d};`))).toEqual(['req:pilot.t.z']);
    }
    expect(ids(await add('create domain pilot.d as numeric(10,2) not null default null::numeric(10,2); alter table pilot.t add column z pilot.d;'))).toEqual(['req:pilot.t.z']);
    // A domain check that refuses NULL makes it required too; a default that gives a value does not.
    expect(ids(await add('create domain pilot.d as int check (value is not null); alter table pilot.t add column z pilot.d;'))).toEqual(['req:pilot.t.z']);
    expect(ids(await add('alter table pilot.t add column z numeric(10,2) not null default nullif(1, 2);'))).toEqual([]);
  });

  test('a type remade under the same name is a change: a domain\'s length or base, a domain made an enum', async () => {
    const typed = (t: string) => tree(`${t}\n${BASE}alter table pilot.t add column z pilot.code;\n`);
    expect(ids(await compare(typed('create domain pilot.code as varchar(50);'), typed('create domain pilot.code as varchar(10);')))).toEqual(['type:pilot.t.z']);
    expect(ids(await compare(typed('create domain pilot.code as text;'), typed('create domain pilot.code as int;')))).toEqual(['type:pilot.t.z']);
    expect(ids(await compare(typed('create domain pilot.code as text;'), typed("create type pilot.code as enum ('x');")))).toEqual(['type:pilot.t.z']);
    expect(ids(await compare(typed('create domain pilot.code as varchar(50);'), typed('create domain pilot.code as varchar(50);')))).toEqual([]);
  });

  test('an invalid unique index, and a unique index on a materialized view, are keys', async () => {
    const part = 'create table pilot.p (id int, k int, v int) partition by list (k); create table pilot.p1 partition of pilot.p for values in (1);\n';
    const invalid = await compare(tree(`${BASE}${part}create unique index p_v on pilot.p (id, k, v);\n`),
      tree(`${BASE}${part}create unique index p_v on only pilot.p (id, k, v); create unique index p1_v on pilot.p1 (id, k, v);\n`));
    expect(ids(invalid)).toContain('keydef:pilot.p_v');
    const mv = `${BASE}create materialized view pilot.mv as select id, a from pilot.t;\n`;
    expect(ids(await compare(tree(`${mv}create unique index mv_id on pilot.mv (id);\n`), tree(mv)))).toEqual(['key:pilot.mv_id']);
  });

  test('a stop names the file that changed that part of the column, not a later file that changed another part', async () => {
    const retyped = await compare(tree(BASE), tree(BASE, [['retype', 'alter table pilot.t alter column b type varchar(20);'], ['nn', 'alter table pilot.t alter column b set not null;']]));
    expect(stopsOf(retyped).map((s) => [s.id, s.file])).toEqual([['type:pilot.t.b', file('retype')]]);
    const widened = await compare(tree(BASE), tree(BASE, [['add_z', 'alter table pilot.t add column z int not null;'], ['widen', 'alter table pilot.t alter column z type bigint;']]));
    expect(stopsOf(widened).map((s) => [s.id, s.file])).toEqual([['req:pilot.t.z', file('add_z')]]);
  });

  test('each file runs in a fresh session, as production runs it: a SET in one file reaches neither later files nor the catalog read', async () => {
    const enumBase = `create type pilot.mood as enum ('a');\n${BASE}alter table pilot.t add column m pilot.mood;\n`;
    expect(ids(await compare(tree(enumBase), tree(enumBase, [['sp', 'set search_path = pilot, public;']])))).toEqual([]);
    // In production the next file starts with the default search_path, so an unqualified table lands in public.
    const y = tree(BASE, [['u', 'create table public.u (id int);']]);
    expect(ids(await compare(y, tree(BASE, [['sp', 'set search_path = pilot, public;'], ['u', 'create table u (id int);']])))).toEqual([]);
  });

  test('a column made generated or GENERATED ALWAYS AS IDENTITY, and a detached partition, are stops', async () => {
    expect(ids(await add('alter table pilot.t alter column a add generated always as identity;'))).toEqual(['gen:pilot.t.a']);
    expect(ids(await add('alter table pilot.t drop column c; alter table pilot.t add column c text generated always as (b) stored;'))).toEqual(['gen:pilot.t.c']);
    const part = 'create table pilot.p (id int, k int) partition by list (k); create table pilot.p1 partition of pilot.p for values in (1);\n';
    expect(ids(await compare(tree(`${BASE}${part}`), tree(`${BASE}${part}`, [['detach', 'alter table pilot.p detach partition pilot.p1;']])))).toEqual(['part:pilot.p1']);
  });
});

describe('checking a database against Y\'s saved catalog (read only)', () => {
  // An enum column prints its type's name, which a search_path would leave unqualified; a domain whose check lets NULL
  // through is not required when applied (evaluated) but may refuse NULL as the catalog alone says, which the check compares.
  const Y = `${BASE}create view pilot.v as select id, a, b from pilot.t;\nalter table pilot.t add column k text not null default 'open_floor';
create unique index t_bk on pilot.t (b);\ncreate type pilot.mood as enum ('calm'); alter table pilot.t add column m pilot.mood;
create domain pilot.dn as text check (value <> ''); alter table pilot.t add column dn pilot.dn;\n`;
  const scratchUrl = (db: string) => `postgres://postgres:postgres@localhost:${PG_PORT}/${db}`;
  async function scratch(db: string, extra: string): Promise<void> {
    const admin = new Client({ connectionString: adminUrl() });
    await admin.connect();
    await admin.query(`create database ${db}`);
    await admin.end();
    const c = new Client({ connectionString: scratchUrl(db) });
    await c.connect();
    await c.query(`create schema pilot;\n${Y}${extra}`);
    await c.end();
  }
  const check = (saved: string, db: string) => run(['--check', saved, '--db', scratchUrl(db)]);

  test('the same schema is no stop; a key, a default or a view column that differs is a stop naming Y\'s file', async () => {
    const saved = path.join(tmp, 'y-catalog.json');
    const made = await run(['--pg', adminUrl(), '--older', tree(Y), '--newer', tree(Y), '--save-older', saved]);
    expect(made.code).toBe(0);
    await scratch('drift_same', '');
    // A database whose own search_path differs still prints every name in full.
    const owner = new Client({ connectionString: adminUrl() });
    await owner.connect();
    await owner.query('alter database drift_same set search_path = pilot, public');
    await owner.end();
    const same = await check(saved, 'drift_same');
    expect([same.code, ids(same)]).toEqual([0, []]);
    await scratch('drift_off', `alter table pilot.t drop constraint t_a_key; alter table pilot.t alter column k set default 'x';
      drop view pilot.v; create view pilot.v as select id, a from pilot.t; create table pilot.extra (id int);`);
    const off = await check(saved, 'drift_off');
    expect([off.code, ids(off)]).toEqual([1, ['col:pilot.v.b', 'coldef:pilot.t.k', 'key:pilot.t_a_key']]);
    // Each made by Y's base file.
    expect(stopsOf(off).every((s) => s.file.startsWith('pilot_slice_postgres.sql in Y ('))).toBe(true);
  });

  test('a column the database has and Y has not, NOT NULL with no default, is a stop; other extras go to the summary', async () => {
    const saved = path.join(tmp, 'y-catalog-extra.json');
    await run(['--pg', adminUrl(), '--older', tree(Y), '--newer', tree(Y), '--save-older', saved]);
    // A NULL cast to another typmod is kept as a default and gives no value (measured on 16.15).
    await scratch('drift_extra', `alter table pilot.t add column r int; alter table pilot.t alter column r set not null;
      alter table pilot.t add column nd numeric(10,2) not null default null::numeric(10,2);
      alter table pilot.t add column q int not null default 1; alter table pilot.t add column o text;
      create domain pilot.nn as int not null; alter table pilot.t add column nn pilot.nn;
      create domain pilot.ck as text check (value is not null); alter table pilot.t add column ck pilot.ck;
      alter table pilot.t add column ts timestamp(3) not null default null::timestamp(3);
      alter table pilot.t add column ni int not null default nullif(1, 1); alter table pilot.t add column sx text not null default 'NULL';
      create unique index t_ck on pilot.t (c); create table pilot.extra (id int);`);
    const r = await check(saved, 'drift_extra');
    expect([r.code, ids(r)]).toEqual([1, ['req:pilot.t.ck', 'req:pilot.t.nd', 'req:pilot.t.ni', 'req:pilot.t.nn', 'req:pilot.t.r', 'req:pilot.t.ts']]);
    const summary = r.out.results?.[0]?.summary ?? [];
    for (const word of ['column q ', 'column o ', 'column sx ', 'pilot.t_ck', 'pilot.extra']) expect(summary.some((line) => line.includes(word))).toBe(true);
  });

  test('the read is one read-only transaction with a statement and a lock timeout: a write in it is refused', async () => {
    await scratch('drift_ro', '');
    const code = `const { inReadOnly } = await import(process.env.S); const pg = (await import(process.env.P)).default;
      const c = new pg.Client({ connectionString: process.env.U }); await c.connect();
      const out = await inReadOnly(c, async () => {
        const show = async (n) => (await c.query('show ' + n)).rows[0][n];
        const o = { statement: await show('statement_timeout'), lock: await show('lock_timeout') };
        try { await c.query('create table pilot.written (id int)'); o.write = 'allowed'; } catch (e) { o.write = e.message; }
        return o;
      });
      await c.end(); console.log(JSON.stringify(out)); process.exit(0);`;
    const env = { ...process.env, S: pathToFileURL(SCRIPT).href, P: pathToFileURL(require.resolve('pg')).href, U: scratchUrl('drift_ro') };
    const out = await new Promise<string>((resolve, reject) => {
      execFile(process.execPath, ['--input-type=module', '-e', code], { env }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    });
    const r = JSON.parse(out.trim());
    expect([r.statement, r.lock]).toEqual(['30s', '5s']);
    expect(r.write).toContain('read-only transaction');
    const c = new Client({ connectionString: scratchUrl('drift_ro') });
    await c.connect();
    expect((await c.query("select to_regclass('pilot.written') as t")).rows[0].t).toBeNull();
    await c.end();
  });

  test('the check runs no function of the database and writes nothing: a slow domain check is never called, a sequence stays', async () => {
    const withSeq = `${Y}create sequence pilot.s; create function pilot.w(v int) returns boolean language sql as $f$ select nextval('pilot.s') > 0 $f$;
create domain pilot.dw as int check (pilot.w(value)); alter table pilot.t add column w pilot.dw default 1;
create function pilot.slow(v text) returns boolean language sql as $f$ select pg_sleep(10) is not null $f$;
create domain pilot.ds as text check (pilot.slow(value)); alter table pilot.t add column sl pilot.ds default 'x';\n`;
    const saved = path.join(tmp, 'y-catalog-seq.json');
    await run(['--pg', adminUrl(), '--older', tree(Y), '--newer', tree(Y), '--save-older', saved]);
    const admin = new Client({ connectionString: adminUrl() });
    await admin.connect();
    await admin.query('create database drift_seq');
    await admin.end();
    const c = new Client({ connectionString: scratchUrl('drift_seq') });
    await c.connect();
    await c.query(`create schema pilot;\n${withSeq}`);
    const before = (await c.query('select last_value, is_called from pilot.s')).rows[0];
    const started = Date.now();
    const r = await check(saved, 'drift_seq');
    // Casting NULL to pilot.ds alone takes 10 s.
    expect(Date.now() - started).toBeLessThan(8000);
    expect(r.code).toBe(0);
    expect((await c.query('select last_value, is_called from pilot.s')).rows[0]).toEqual(before);
    await c.end();
  });

  test('a file made on another Postgres major version is refused', async () => {
    const saved = path.join(tmp, 'y-catalog-v.json');
    await run(['--pg', adminUrl(), '--older', tree(Y), '--newer', tree(Y), '--save-older', saved]);
    const doc = JSON.parse(fs.readFileSync(saved, 'utf8'));
    doc.version += 1;
    fs.writeFileSync(saved, JSON.stringify(doc));
    await scratch('drift_version', '');
    const r = await check(saved, 'drift_version');
    expect(r.code).toBe(2);
    expect(r.out.refused).toContain('one engine with itself');
    // A file without this script's format (one saved before NOT NULL was recorded the catalog's way) is refused too.
    delete doc.format;
    doc.version -= 1;
    fs.writeFileSync(saved, JSON.stringify(doc));
    const old = await check(saved, 'drift_version');
    expect([old.code, old.out.refused]).toEqual([2, expect.stringContaining('format 3')]);
    // A format 2 file (saved before functions and triggers were recorded) is refused (OVERWATCH 7749423188, Q6).
    fs.writeFileSync(saved, JSON.stringify({ ...doc, format: 2, version: doc.version + 1 }));
    const two = await check(saved, 'drift_version');
    expect([two.code, two.out.refused]).toEqual([2, expect.stringContaining('the file is not one this script writes (format 3)')]);
  });

  test('a function or a trigger the file has and the database lacks is a stop; a changed body or definition goes to the summary', async () => {
    const YF = `${Y}create function pilot.score(a int, b text) returns int language sql as $f$ select a $f$;
create function pilot.guard() returns trigger language plpgsql as $f$ begin return new; end $f$;
create trigger t_guard before insert on pilot.t for each row execute function pilot.guard();\n`;
    const saved = path.join(tmp, 'y-catalog-fn.json');
    expect((await run(['--pg', adminUrl(), '--older', tree(YF), '--newer', tree(YF), '--save-older', saved])).code).toBe(0);
    const doc = JSON.parse(fs.readFileSync(saved, 'utf8'));
    expect([doc.format, doc.functions.map(([sig]: [string]) => sig).sort(), doc.triggers.map(([k]: [string]) => k), doc.extensions])
      .toEqual([3, ['pilot.guard()', 'pilot.score(a integer, b text)'], ['pilot.t.t_guard'], []]);
    const base = `create function pilot.score(a int, b text) returns int language sql as $f$ select a $f$;
create function pilot.guard() returns trigger language plpgsql as $f$ begin return new; end $f$;
create trigger t_guard before insert on pilot.t for each row execute function pilot.guard();`;
    await scratch('drift_fn_same', base);
    const same = await check(saved, 'drift_fn_same');
    expect([same.code, ids(same)]).toEqual([0, []]);
    await scratch('drift_fn_off', `${base}\ndrop trigger t_guard on pilot.t; drop function pilot.score(int, text);`);
    const off = await check(saved, 'drift_fn_off');
    expect([off.code, ids(off)]).toEqual([1, ['function:pilot.score(a integer, b text)', 'trigger:pilot.t.t_guard']]);
    expect(stopsOf(off).every((s) => s.file.startsWith('pilot_slice_postgres.sql in Y ('))).toBe(true);
    await scratch('drift_fn_changed', `${base}\ncreate or replace function pilot.score(a int, b text) returns int language sql as $f$ select a + 1 $f$;
drop trigger t_guard on pilot.t; create trigger t_guard before insert or update on pilot.t for each row execute function pilot.guard();
alter table pilot.t add constraint t_guard2 check (a > 0);`);
    const changed = await check(saved, 'drift_fn_changed');
    expect([changed.code, ids(changed)]).toEqual([0, []]);
    const summary = changed.out.results?.[0]?.summary.join('\n') ?? '';
    expect(summary).toContain('function pilot.score(a integer, b text) differs');
    expect(summary).toContain('pilot.t: trigger t_guard differs');
    // An extension the file has and the database lacks.
    const withExt = { ...doc, extensions: ['pgcrypto'] };
    const extFile = path.join(tmp, 'y-catalog-ext.json');
    fs.writeFileSync(extFile, JSON.stringify(withExt));
    expect(ids(await check(extFile, 'drift_fn_same'))).toEqual(['extension:pgcrypto']);
    // A trigger replaced by a check rule of the same name is still missing.
    await scratch('drift_fn_check', `${base}\ndrop trigger t_guard on pilot.t; alter table pilot.t add constraint t_guard check (a > 0);`);
    expect(ids(await check(saved, 'drift_fn_check'))).toEqual(['trigger:pilot.t.t_guard']);
  });
});

describe('refusals (exit 2), never a guess', () => {
  test('a file that fails to apply refuses and names the file', async () => {
    const r = await compare(tree(BASE), tree(BASE, [['broken', 'alter table pilot.nope add column z int;']]));
    expect(r.code).toBe(2);
    expect(r.out.refused).toContain(file('broken'));
  });

  test('a tree whose order cannot be read refuses; no fallback to name order', async () => {
    const root = tree(BASE, [['listed', 'select 1;']]);
    fs.writeFileSync(path.join(root, `infra/azure/${file('unlisted')}`), 'select 1;');
    const r = await compare(tree(BASE), root);
    expect(r.code).toBe(2);
    expect(r.out.refused).toContain('migration-apply-order');
  });

  test('a Postgres that is not on this machine is refused before any connection', async () => {
    const r = await run(['--pg', 'postgres://u:p@db.example.invalid:5432/postgres', '--older', tree(BASE), '--newer', tree(BASE)]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('must be on this machine');
  });

  test('a URL that names this machine first and another host after is refused (pg connects to the last)', async () => {
    const r = await run(['--pg', `postgres://postgres:postgres@localhost:${PG_PORT}/postgres?host=localhost&host=db.example.invalid`, '--older', tree(BASE), '--newer', tree(BASE)]);
    expect(r.code).toBe(2);
    expect(r.out.refused).toContain('must be on this machine');
  });

  test('a tree runs as its own role, not a superuser: a program, a role or a file read from a migration is refused', async () => {
    for (const sql of ["copy (select 1) to program 'true';", 'create role goback_planted;', "select pg_read_file('/etc/hostname');"]) {
      const r = await compare(tree(BASE), tree(BASE, [['reach', sql]]));
      expect([r.code, r.out.refused]).toEqual([2, expect.stringContaining(file('reach'))]);
    }
  });

  test('a migration file that is a link is refused', async () => {
    const root = tree(BASE, [['linked', 'select 1;']]);
    fs.rmSync(path.join(root, `infra/azure/${file('linked')}`));
    fs.symlinkSync('/etc/hostname', path.join(root, `infra/azure/${file('linked')}`));
    const r = await compare(tree(BASE), root);
    expect([r.code, r.out.refused]).toEqual([2, expect.stringContaining('is a link')]);
  });

  test('a lost connection refuses (exit 2) and leaves no database or role behind', async () => {
    const lost = await compare(tree(BASE), tree(BASE, [['kill', 'select pg_terminate_backend(pg_backend_pid());']]));
    expect(lost.code).toBe(2);
    await withAdmin(async (admin) => expect(await left(admin)).toEqual([]));
  });

  // A signal refuses (exit 2) and leaves nothing, whatever the script was doing. Each case makes its moment happen;
  // none waits for luck. Where a lock on the server can hold the script at the moment, one does.
  test.each(['SIGTERM', 'SIGINT'] as const)('a signal after the database is made, while migrations run (%s): nothing left', async (signal) => {
    await withAdmin(async (admin) => {
      const s = start();
      await waitFor('the slow migration', async () => (await active(admin, 'select pg_sleep(30)%')).length === 1);
      expect((await left(admin)).map((x) => x.kind)).toEqual(['database', 'role']);
      s.child.kill(signal);
      expect(await s.exited).toBe(2);
      expect(await left(admin)).toEqual([]);
      expect(s.stderr()).toContain(`refused: stopped by ${signal}`);
      expect(s.stderr()).not.toContain('could not drop');
    });
  });

  test.each([
    ['create database', 'pg_database'],
    ['create role', 'pg_authid'],
    // The first tree is done and its own clean-up is running; the second tree must not start.
    ['drop database', 'pg_database'],
    ['drop role', 'pg_authid'],
  ])('a signal during %s (lock on %s): nothing left', async (statement, table) => {
    await withAdmin(async (admin) => {
      // Reading the catalog still works under this lock; making or dropping a row in it waits.
      const locker = new Client({ connectionString: adminUrl() });
      await locker.connect();
      const lock = async () => { await locker.query('begin'); await locker.query(`lock table ${table} in share row exclusive mode`); };
      const late = statement.startsWith('drop');
      if (!late) await lock();
      const s = start([], late ? 2 : 30);
      try {
        if (late) {
          await waitFor('the migration', async () => (await active(admin, 'select pg_sleep(2)%')).length === 1);
          await lock();
        }
        await waitFor(`${statement} waiting on the lock`, async () => (await active(admin, `${statement} %goback%`, true)).length === 1);
        s.child.kill('SIGTERM');
        // Time for the script's clean-up to reach the server and wait on the same lock, if it does not wait its turn.
        await sleep(1000);
        expect((await active(admin, `${statement} %goback%`, true)).length).toBeGreaterThan(0);
        expect(s.child.exitCode).toBeNull();
      } finally {
        await locker.end(); // lets the lock go
      }
      expect(await s.exited).toBe(2);
      expect(await left(admin)).toEqual([]);
      expect(s.stderr()).toContain('refused: stopped by SIGTERM');
      expect(s.stderr()).not.toContain('could not drop');
    });
  });

  test('a signal during a create database that does not come back: its session is ended, nothing left', async () => {
    await withAdmin(async (admin) => {
      const locker = new Client({ connectionString: adminUrl() });
      await locker.connect();
      try {
        await locker.query('begin');
        await locker.query('lock table pg_database in share row exclusive mode');
        const s = start();
        await waitFor('create database waiting on the lock', async () => (await active(admin, 'create database goback%', true)).length === 1);
        s.child.kill('SIGTERM');
        // The lock is still held, so only the script can have ended it.
        await waitFor('create database ended', async () => (await active(admin, 'create database goback%')).length === 0);
        await locker.query('commit');
        expect(await s.exited).toBe(2);
        expect(await left(admin)).toEqual([]);
        expect(s.stderr()).not.toContain('could not drop');
      } finally {
        await locker.end();
      }
    });
  });

  /** Lets a stopped server process go on, unless it has ended. */
  const resume = (pid: number) => { try { if (pid) process.kill(pid, 'SIGCONT'); } catch { /* gone */ } };

  // A stopped server process is what a session that does not end, or a query that is never answered, looks like.
  test.each([
    ['ends late', true],
    ['does not end', false],
  ])('a signal during a create database whose session %s when terminated: dropped only once it is gone', async (_, resumes) => {
    await withAdmin(async (admin) => {
      const locker = new Client({ connectionString: adminUrl() });
      await locker.connect();
      let pid = 0;
      try {
        await locker.query('begin');
        await locker.query('lock table pg_database in share row exclusive mode');
        const s = start();
        await waitFor('create database waiting on the lock', async () => { pid = (await active(admin, 'create database goback%', true))[0]?.pid ?? 0; return pid > 0; });
        process.kill(pid, 'SIGSTOP');
        s.child.kill('SIGTERM');
        const terminating = async () => (await active(admin, 'select pg_terminate_backend%')).length;
        await waitFor('the session being terminated', async () => (await terminating()) === 1);
        await waitFor('the server giving up on it (false)', async () => (await terminating()) === 0);
        expect((await active(admin, 'create database goback%')).length).toBe(1);
        if (resumes) {
          resume(pid);
          await locker.query('commit');
        }
        expect(await exitOf(s)).toBe(2);
        expect(s.stderr()).toContain('refused: stopped by SIGTERM');
        if (resumes) {
          expect(await left(admin)).toEqual([]);
          expect(s.stderr()).not.toContain('clean-up incomplete');
        } else {
          expect(s.stderr()).toMatch(/clean-up incomplete: the database and role goback_\w+ may be left: its session \(pid \d+\) did not end/);
        }
      } finally {
        resume(pid);
        await locker.end();
      }
    });
  });

  test.each([
    ['waits too long', false, 'statement timeout'],
    ['is never answered', true, 'Query read timeout'],
  ])('a signal whose own drop %s: exit 2 all the same, and it says what may be left', async (_, stopped, reason) => {
    await withAdmin(async (admin) => {
      const locker = new Client({ connectionString: adminUrl() });
      await locker.connect();
      let pid = 0;
      try {
        const s = start();
        await waitFor('the slow migration', async () => (await active(admin, 'select pg_sleep(30)%')).length === 1);
        await locker.query('begin');
        await locker.query('lock table pg_database in share row exclusive mode');
        s.child.kill('SIGTERM');
        await waitFor('the drop waiting on the lock', async () => { pid = (await active(admin, 'drop database %goback%', true))[0]?.pid ?? 0; return pid > 0; });
        if (stopped) process.kill(pid, 'SIGSTOP');
        expect(await exitOf(s)).toBe(2);
        expect(s.stderr()).toMatch(new RegExp(`clean-up incomplete: the database and role goback_\\w+ may be left: .*${reason}`));
        expect(s.stderr()).toContain('refused: stopped by SIGTERM');
      } finally {
        if (stopped) resume(pid);
        await locker.end();
      }
    });
  });

  test('a signal, and a second one, while two trees are applied at once: nothing left of either', async () => {
    // The script itself applies one at a time; applyTree is exported, so a caller could do this.
    await withAdmin(async (admin) => {
      const locker = new Client({ connectionString: adminUrl() });
      await locker.connect();
      const s = startNode(['--input-type=module', '-e', `import { applyTree } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};
await Promise.allSettled(${JSON.stringify([slow(30), slow(3)])}.map((dir) => applyTree(${JSON.stringify(adminUrl())}, dir)));`]);
      try {
        await waitFor('both migrations', async () => (await active(admin, 'select pg_sleep(%')).length === 2);
        await locker.query('begin');
        await locker.query('lock table pg_database in share row exclusive mode');
        s.child.kill('SIGINT');
        await sleep(100);
        s.child.kill('SIGTERM');
        await waitFor('the first tree being dropped', async () => (await active(admin, 'drop database %goback%', true)).length === 1);
        // The second tree ends by itself while the first one's drop still waits.
        await waitFor('the second migration done', async () => (await active(admin, 'select pg_sleep(3)%')).length === 0);
        await sleep(500);
        // One clean-up at work, not one for each signal.
        expect((await active(admin, 'drop database %goback%', true)).length).toBe(1);
      } finally {
        await locker.end();
      }
      expect(await s.exited).toBe(2);
      expect(await left(admin)).toEqual([]);
      expect(s.stderr()).toContain('refused: stopped by SIGINT');
      expect(s.stderr()).not.toContain('could not drop');
    });
  });

  // No lock can stop the script between two of its own statements, so these two load a file into it that signals it
  // there and then orders its two connections the worst way: the clean-up's drops first, the script's next create
  // before the exit. Each wait ends after a second when the other side (rightly) never comes.
  test.each(['before the role is made', 'between the role and the database'])('a signal %s: nothing left', async (moment) => {
    const preload = path.join(tmp, `signal-${moment.replace(/ /g, '-')}.cjs`);
    fs.writeFileSync(preload, `const { Client } = require(${JSON.stringify(require.resolve('pg'))});
const { connect, query } = Client.prototype;
const before = ${JSON.stringify(moment.startsWith('before'))};
const done = new Set();
let own; // applyTree's admin connection: the first one made
const until = async (what) => { for (let i = 0; i < 100 && !done.has(what); i += 1) await new Promise((r) => setTimeout(r, 10)); };
const signal = () => { console.error('signalled here'); process.kill(process.pid, 'SIGTERM'); };
Client.prototype.connect = async function (...args) {
  const first = !own;
  if (first) own = this;
  await connect.apply(this, args);
  if (first && before) { signal(); await until('clean-up drop role'); }
};
Client.prototype.query = async function (...args) {
  const what = /^(create|drop) (role|database)/.exec(args[0])?.[0];
  if (this !== own && what === 'drop role' && !before) await until('own create database');
  try { return await query.apply(this, args); } finally {
    done.add((this === own ? 'own ' : 'clean-up ') + what);
    if (this === own && what === 'create role' && !before) { signal(); await until('clean-up drop database'); }
    if (this !== own && what === 'drop role' && before) await until('own create role');
  }
};`);
    await withAdmin(async (admin) => {
      const s = start(['--require', preload]);
      expect(await s.exited).toBe(2);
      expect(s.stderr()).toContain('signalled here');
      expect(s.stderr()).toContain('refused: stopped by SIGTERM');
      expect(await left(admin)).toEqual([]);
      expect(s.stderr()).not.toContain('could not drop');
    });
  });

  test('a Postgres that cannot be reached refuses (exit 2), never "no stop": the compare and the check', async () => {
    const dead = await findFreePort();
    const r = await run(['--pg', `postgres://postgres:postgres@localhost:${dead}/postgres`, '--older', tree(BASE), '--newer', tree(BASE)]);
    expect([r.code, r.out.refused]).toEqual([2, expect.stringContaining('ECONNREFUSED')]);
    const saved = path.join(tmp, 'y-catalog-dead.json');
    fs.writeFileSync(saved, JSON.stringify({ format: 3, version: 18, ref: 'x', rels: [], parents: [], columns: [], keys: [], functions: [], extensions: [], triggers: [], files: [] }));
    const c = await run(['--check', saved, '--db', `postgres://postgres:postgres@localhost:${dead}/postgres`]);
    expect([c.code, c.out.refused]).toEqual([2, expect.stringContaining('ECONNREFUSED')]);
  });

  test('a host every address of which refuses (an error with an empty message) refuses (exit 2), never "no stop"', async () => {
    // Node tries each address a name resolves to; when all refuse, pg rejects with an AggregateError whose message is ''.
    const preload = path.join(tmp, 'two-addresses.cjs');
    fs.writeFileSync(preload, `const dns = require('dns'); const lookup = dns.lookup;
dns.lookup = function (host, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  if (host !== 'two.test' && host !== 'localhost') return lookup.call(dns, host, opts, cb);
  const all = [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }];
  process.nextTick(() => (opts && opts.all ? cb(null, all) : cb(null, '127.0.0.1', 4)));
};`);
    const dead = await findFreePort();
    const saved = path.join(tmp, 'y-catalog-two.json');
    fs.writeFileSync(saved, JSON.stringify({ format: 3, version: 18, ref: 'x', rels: [], parents: [], columns: [], keys: [], functions: [], extensions: [], triggers: [], files: [] }));
    for (const args of [['--check', saved, '--db', `postgres://postgres:postgres@two.test:${dead}/postgres`],
      ['--pg', `postgres://postgres:postgres@localhost:${dead}/postgres`, '--older', tree(BASE), '--newer', tree(BASE)]]) {
      const r = await new Promise<Run>((resolve) => {
        execFile(process.execPath, ['--require', preload, SCRIPT, ...args, '--json'], (error, stdout, stderr) => {
          let out = {};
          try { out = JSON.parse(stdout.trim().split('\n').pop() ?? '{}'); } catch { out = {}; }
          resolve({ code: error ? (typeof error.code === 'number' ? error.code : 99) : 0, out, stderr });
        });
      });
      expect([r.code, r.out.refused]).toEqual([2, expect.stringMatching(/ECONNREFUSED|EAFNOSUPPORT|EADDRNOTAVAIL/)]);
    }
  });

  test('a commit that does not exist refuses', async () => {
    const r = await compare('0000000000000000000000000000000000000000', tree(BASE));
    expect(r.code).toBe(2);
    expect(r.out.refused).toContain('cannot read the tree');
  });
});

// Lane GOBACK-1, PR c1: scripts/release-go-back.mjs compare and check, the halves the workflows run, on this
// suite's Postgres. A stand-in `docker` answers for the container: `run` sets this server's postgres password to
// the one the script made up (and `rm -f` sets it back), `port` names this server, `exec` answers pg_isready and
// `postgres --version`. Everything else is real: git, the compare script, the catalog file and the database.
describe('release-go-back.mjs compare and check, with a stand-in docker', () => {
  const REPO = path.resolve(__dirname, '../../..');
  const GO_BACK = path.join(REPO, 'scripts/release-go-back.mjs');
  const IMAGE = `public.ecr.aws/docker/library/postgres:16@sha256:${'c'.repeat(64)}`;
  const bin = path.join(tmp, 'docker-bin');
  const state = path.join(tmp, 'docker-password');
  const asEnv = (e: Record<string, string | undefined>): NodeJS.ProcessEnv => e as unknown as NodeJS.ProcessEnv;
  const DOCKER = `#!/usr/bin/env node
const fs = require('fs');
const { Client } = require(process.env.PG_MODULE);
const a = process.argv.slice(2);
fs.appendFileSync(process.env.DOCKER_LOG, JSON.stringify(a) + '\\n');
const url = (pw) => 'postgres://postgres:' + pw + '@localhost:' + process.env.STAND_IN_PORT + '/postgres';
const setPassword = async (from, to) => { const c = new Client({ connectionString: url(from) }); await c.connect(); await c.query("alter role postgres password '" + to + "'"); await c.end(); };
(async () => {
  const mode = process.env.DOCKER_MODE || '';
  if (a[0] === 'run') {
    if (mode === 'run-fails') { process.stderr.write('Unable to find image (stand-in)\\n'); process.exit(125); }
    const pw = /^POSTGRES_PASSWORD=([0-9a-f]{36})$/.exec(a[a.indexOf('-e') + 1])[1];
    await setPassword(fs.readFileSync(process.env.DOCKER_STATE, 'utf8'), pw);
    fs.writeFileSync(process.env.DOCKER_STATE, pw);
    process.stdout.write('stand-in-container\\n');
  } else if (a[0] === 'port') process.stdout.write('127.0.0.1:' + process.env.STAND_IN_PORT + '\\n');
  else if (a[0] === 'exec' && a[2] === 'pg_isready') process.exit(mode === 'never-ready' ? 2 : 0);
  else if (a[0] === 'exec' && a[2] === 'postgres') process.stdout.write('postgres (PostgreSQL) 16.99 (stand-in)\\n');
  else if (a[0] === 'rm') { await setPassword(fs.readFileSync(process.env.DOCKER_STATE, 'utf8'), 'postgres'); fs.writeFileSync(process.env.DOCKER_STATE, 'postgres'); }
  else { process.stderr.write('docker stand-in: unexpected ' + a.join(' ') + '\\n'); process.exit(97); }
})().catch((e) => { process.stderr.write(String(e) + '\\n'); process.exit(96); });
`;
  beforeAll(() => {
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'docker'), DOCKER, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(state, 'postgres');
  });
  afterAll(async () => {
    // Leave the server's password as the rest of this suite expects it, whatever a test did.
    const pw = fs.readFileSync(state, 'utf8');
    if (pw !== 'postgres') {
      const c = new Client({ connectionString: `postgres://postgres:${pw}@localhost:${PG_PORT}/postgres` });
      await c.connect();
      await c.query("alter role postgres password 'postgres'");
      await c.end();
    }
  });

  let k = 0;
  type GoBack = { code: number | null; out: string; output: string; docker: string[][] };
  function goBack(command: string, env: Record<string, string>): Promise<GoBack> {
    k += 1;
    const log = path.join(tmp, `docker${k}.log`);
    const output = path.join(tmp, `output${k}.txt`);
    fs.writeFileSync(log, '');
    return new Promise((resolve) => {
      execFile(process.execPath, [GO_BACK, command], {
        cwd: REPO,
        maxBuffer: 64 * 1024 * 1024,
        env: asEnv({
          PATH: `${bin}:${process.env.PATH}`, GITHUB_WORKSPACE: REPO, GITHUB_OUTPUT: output, DOCKER_LOG: log, DOCKER_STATE: state,
          STAND_IN_PORT: String(PG_PORT), PG_MODULE: require.resolve('pg'), PG_IMAGE: IMAGE, ...env,
        }),
      }, (error, stdout, stderr) => {
        const readOr = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : 99) : 0, out: `${stdout}${stderr}`, output: readOr(output),
          docker: readOr(log).split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]),
        });
      });
    });
  }
  const sha256 = (f: string): string => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

  test('compare, two releases with no stop: exit 0, the catalog file and its SHA-256 as the step output, the container removed', async () => {
    const file = path.join(tmp, 'go-back-no-stop.json');
    const r = await goBack('compare', { CONFIRM_SHA: '794bd80bb7fe6e2d45a5d1d522abb211aa3cb127', MAIN_SHA: 'c9b102a5cba39d7f8af847011dad340807e090e5', CATALOG_FILE: file });
    expect([r.code, r.out]).toEqual([0, expect.stringContaining('compared on postgres (PostgreSQL) 16.99 (stand-in)')]);
    expect(r.output).toBe(`catalog_sha256=${sha256(file)}\n`);
    expect(r.out).toContain(`Catalog file of 794bd80bb7fe6e2d45a5d1d522abb211aa3cb127: SHA-256 ${sha256(file)}`);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(expect.objectContaining({ format: 3, ref: '794bd80bb7fe6e2d45a5d1d522abb211aa3cb127', serverVersion: expect.any(String) }));
    const run = r.docker[0];
    expect(run.slice(0, 3)).toEqual(['run', '-d', '--rm']);
    expect(run.slice(-3)).toEqual(['-p', '127.0.0.1::5432', IMAGE]);
    expect(r.docker[r.docker.length - 1]).toEqual(['rm', '-f', 'stand-in-container']);
    expect(fs.readFileSync(state, 'utf8')).toBe('postgres');
  });

  test('compare, a pair with a stop: refused, the stop and its file in the summary, no step output, the container removed', async () => {
    const r = await goBack('compare', { CONFIRM_SHA: '221115957ae43f53d339c782ca1254fd61c35f7b', MAIN_SHA: '08dcf06b7339fc59bec8b41121e1e8eaa49576b9', CATALOG_FILE: path.join(tmp, 'go-back-stop.json') });
    expect(r.code).toBe(1);
    expect(r.out).toContain('**STOP** table pilot.drill_library: unique index changed under the same name');
    expect(r.out).toContain('File: pilot_slice_postgres_content_import_migration.sql.');
    expect(r.out).toContain('::error::going back would leave 221115957ae43f53d339c782ca1254fd61c35f7b without what it relies on (1 stop(s), above)');
    expect(r.output).toBe('');
    expect(r.docker[r.docker.length - 1]).toEqual(['rm', '-f', 'stand-in-container']);
  });

  test('compare: a container that never answers, or docker that cannot start it, refuses; one that started is removed', async () => {
    const env = { CONFIRM_SHA: '794bd80bb7fe6e2d45a5d1d522abb211aa3cb127', MAIN_SHA: 'c9b102a5cba39d7f8af847011dad340807e090e5', CATALOG_FILE: path.join(tmp, 'never.json') };
    const never = await goBack('compare', { ...env, DOCKER_MODE: 'never-ready' });
    expect([never.code, never.out]).toEqual([1, expect.stringContaining('::error::the Postgres container did not become ready')]);
    expect(never.docker.filter((c) => c[0] === 'exec')).toHaveLength(90);
    expect(never.docker[never.docker.length - 1]).toEqual(['rm', '-f', 'stand-in-container']);
    const fails = await goBack('compare', { ...env, DOCKER_MODE: 'run-fails' });
    expect([fails.code, fails.out]).toEqual([1, expect.stringContaining('::error::docker run failed: Unable to find image (stand-in)')]);
    expect(fails.docker.map((c) => c[0])).toEqual(['run']);
    expect([never.output, fails.output, fs.existsSync(env.CATALOG_FILE)]).toEqual(['', '', false]);
  });

  describe('check', () => {
    const Y = `${BASE}alter table pilot.t add column k text not null default 'x';\n`;
    const file = path.join(tmp, 'go-back-check.json');
    const dbUrl = (db: string) => `postgres://postgres:postgres@localhost:${PG_PORT}/${db}`;
    beforeAll(async () => {
      expect((await run(['--pg', adminUrl(), '--older', tree(Y), '--newer', tree(Y), '--save-older', file])).code).toBe(0);
      const admin = new Client({ connectionString: adminUrl() });
      await admin.connect();
      for (const [db, extra] of [['release_check_same', ''], ['release_check_off', 'alter table pilot.t drop column k;']]) {
        await admin.query(`create database ${db}`);
        const c = new Client({ connectionString: dbUrl(db) });
        await c.connect();
        await c.query(`create schema pilot;\n${Y}${extra}`);
        await c.end();
      }
      await admin.end();
    });

    test('the same schema: no drift, and both Postgres versions printed next to each other', async () => {
      const r = await goBack('check', { CATALOG_FILE: file, CATALOG_SHA256: sha256(file), DATABASE_URL: dbUrl('release_check_same') });
      expect([r.code, r.out]).toEqual([0, expect.stringContaining('No drift: the database has everything the catalog file has')]);
      expect(r.out).toMatch(/- Postgres: the catalog file was made on \d+\.\d+[^;]*; the database runs \d+\.\d+/);
      expect(r.docker).toEqual([]);
    });

    test('a column the catalog has and the database lacks is drift, said in the plan\'s words', async () => {
      const r = await goBack('check', { CATALOG_FILE: file, CATALOG_SHA256: sha256(file), DATABASE_URL: dbUrl('release_check_off') });
      expect(r.code).toBe(1);
      expect(r.out).toContain('**STOP** table pilot.t: column missing: k');
      expect(r.out).toContain('::error::the database differs from the migration files (drift); tell App Overwatch; the way by hand stays');
    });

    test('a file whose SHA-256 is not the compare\'s, or no SHA-256, is refused before the database is read', async () => {
      const dead = `postgres://postgres:postgres@localhost:${await findFreePort()}/postgres`;
      const wrong = await goBack('check', { CATALOG_FILE: file, CATALOG_SHA256: 'a'.repeat(64), DATABASE_URL: dead });
      expect([wrong.code, wrong.out]).toEqual([1, expect.stringContaining(`the catalog file's SHA-256 is ${sha256(file)}, not the ${'a'.repeat(64)} the compare wrote`)]);
      expect((await goBack('check', { CATALOG_FILE: file, CATALOG_SHA256: '', DATABASE_URL: dead })).out).toContain('not the (none) the compare wrote');
      expect((await goBack('check', { CATALOG_FILE: path.join(tmp, 'absent.json'), CATALOG_SHA256: 'a'.repeat(64), DATABASE_URL: dead })).out).toContain('the catalog file is missing');
      const unreachable = await goBack('check', { CATALOG_FILE: file, CATALOG_SHA256: sha256(file), DATABASE_URL: dead });
      expect([unreachable.code, unreachable.out]).toEqual([1, expect.stringContaining('::error::the check refused: ')]);
      expect(unreachable.out).toContain('ECONNREFUSED');
      expect(unreachable.out).not.toContain('No drift');
    });
  });
});
