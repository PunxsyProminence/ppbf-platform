// The go-back check that applies both trees to a real Postgres and compares
// the catalogs (schema-catalog-compare.mjs). This suite runs it on the
// embedded Postgres the pg suites use (embedded-postgres 18.4.0-beta.17);
// production runs 16, and the job that calls the check gives it a 16 server.
//
// Each case is a small tree written to a temp folder (a base file, migrations
// and the apply-migrations.yml that orders them), except the real pairs, which
// are read from git.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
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
  fs.rmSync(tmp, { recursive: true, force: true });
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
    expect([old.code, old.out.refused]).toEqual([2, expect.stringContaining('format 2')]);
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

  test('a lost connection or a signal refuses (exit 2) and leaves no database or role behind', async () => {
    const lost = await compare(tree(BASE), tree(BASE, [['kill', 'select pg_terminate_backend(pg_backend_pid());']]));
    expect(lost.code).toBe(2);
    const child = spawn(process.execPath, [SCRIPT, '--pg', adminUrl(), '--older', tree(BASE), '--newer', tree(BASE, [['slow', 'select pg_sleep(30);']])], { stdio: 'ignore' });
    const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
    const admin = new Client({ connectionString: adminUrl() });
    await admin.connect();
    const left = async () => (await admin.query("select datname as n from pg_database where datname like 'goback%' union all select rolname from pg_roles where rolname like 'goback%'")).rows;
    for (let i = 0; i < 200 && (await left()).length === 0; i += 1) await new Promise((r) => setTimeout(r, 100));
    expect((await left()).length).toBeGreaterThan(0);
    child.kill('SIGTERM');
    expect(await exited).toBe(2);
    expect(await left()).toEqual([]);
    await admin.end();
  });

  test('a commit that does not exist refuses', async () => {
    const r = await compare('0000000000000000000000000000000000000000', tree(BASE));
    expect(r.code).toBe(2);
    expect(r.out.refused).toContain('cannot read the tree');
  });
});
