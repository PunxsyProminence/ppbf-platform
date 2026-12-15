import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Lane GOBACK-1, PR b ("OVERWATCH: GO for the rest", #2799): the comparison
 * of where two migration trees end up. The script is ESM and Jest here is
 * CommonJS, so each case runs it as a child process, as
 * check-evidence-applicability.test.ts does.
 *
 * Real commits: the pair App Overwatch named, and the two index names that had
 * two definitions. They need the full history (CI's unit job checks out with
 * fetch-depth 0). Made-up trees: one per rule.
 */
const REPO = path.resolve(__dirname, '../../..');
const SCRIPT = path.join(__dirname, 'schema-tree-compare.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-tree-test-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

interface Run { status: number | null; out: string }
function cli(args: string[], cwd = REPO): Run {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

interface Stop { id: string; table: string; rule: string; detail: string; file: string }
/** The stops between two roots, from the module itself. */
function stops(older: string, newer: string): Stop[] {
  const url = `file://${SCRIPT}`;
  const code = `import * as m from ${JSON.stringify(url)};
    const o = m.readTree(m.treeFiles(${JSON.stringify(older)}), 'Y');
    const n = m.readTree(m.treeFiles(${JSON.stringify(newer)}), 'main');
    process.stdout.write(JSON.stringify(m.compareTrees(o, n)));`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' }));
}

/** Names the model gives, after reading one tree. */
function names(root: string): { cons: string[]; indexes: string[] } {
  const code = `import * as m from ${JSON.stringify(`file://${SCRIPT}`)};
    const t = m.readTree(m.treeFiles(${JSON.stringify(root)}), 'x');
    const cons = [...t.tables.values()].flatMap((tt) => [...tt.cons.keys()]);
    process.stdout.write(JSON.stringify({ cons, indexes: [...t.indexes.keys()] }));`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' }));
}

let n = 0;
/** A made-up tree: a base schema and migrations, applied in the order given. */
function tree(base: string, migrations: Array<[string, string]> = [['noop', 'select 1;']]): string {
  n += 1;
  const root = path.join(tmp, `t${n}`);
  fs.mkdirSync(path.join(root, 'infra/azure'), { recursive: true });
  fs.mkdirSync(path.join(root, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(root, 'infra/azure/pilot_slice_postgres.sql'), `create schema if not exists pilot;\n${base}`);
  for (const [stem, sql] of migrations) fs.writeFileSync(path.join(root, `infra/azure/pilot_slice_postgres_${stem}_migration.sql`), sql);
  fs.writeFileSync(path.join(root, '.github/workflows/apply-migrations.yml'),
    `      all)\n        for m in ${migrations.map(([stem]) => stem.replace(/_/g, '-')).join(' ')}; do\n`);
  return root;
}

const BASE = 'create table if not exists pilot.t (id uuid primary key, a int not null, b text, c text, unique (a));\n';
const ids = (list: Stop[]): string[] => list.map((s) => s.id).sort();

describe('real trees', () => {
  test('the real pair: 411333a2 writes the key in CREATE TABLE, 1a6b2284 drops it in a later file: a stop', () => {
    // Still written in CREATE TABLE at 1a6b2284; gone in that tree all the same.
    const created = execFileSync('git', ['show', '1a6b2284:infra/azure/pilot_slice_postgres_calibration_annotations_migration.sql'], { cwd: REPO, encoding: 'utf8' });
    expect(created).toMatch(/constraint pilot_calibration_sets_one_per_annotator_uq/);
    const r = cli(['--replay', '1a6b2284', '411333a2']);
    expect(r.out).toMatch(/table pilot\.calibration_annotation_sets: unique key dropped or renamed: pilot\.pilot_calibration_sets_one_per_annotator_uq/);
    expect(r.out).toMatch(/File: pilot_slice_postgres_calibration_remark_pass_migration\.sql\./);
    expect(r.out).toMatch(/1 go-back\(s\), 1 stop\(s\)\./);
    expect(r.status).toBe(1);
  });

  test('pilot_drill_library_one_active_name, its WHERE part changed under the same name (08dcf06b): a stop', () => {
    const parent = execFileSync('git', ['rev-parse', '08dcf06b^'], { cwd: REPO, encoding: 'utf8' }).trim();
    const r = cli(['--replay', '08dcf06b', parent]);
    expect(r.out).toMatch(/unique index changed under the same name: pilot\.pilot_drill_library_one_active_name: .*where active on pilot\.drill_library in Y; .*where active and superseded_at is null on pilot\.drill_library in main/);
    expect(r.out).toMatch(/File: pilot_slice_postgres_content_import_migration\.sql\./);
    expect(r.status).toBe(1);
  });

  test('pilot_drills_one_name_per_org, from a total unique index to one WHERE active (b586e644): a stop', () => {
    const parent = execFileSync('git', ['rev-parse', 'b586e644^'], { cwd: REPO, encoding: 'utf8' }).trim();
    const r = cli(['--replay', 'b586e644', parent]);
    expect(r.out).toMatch(/unique index changed under the same name: pilot\.pilot_drills_one_name_per_org: unique using btree\(organization_id,name\) on pilot\.drills in Y; unique using btree\(organization_id,name\)where active on pilot\.drills in main/);
    expect(r.out).toMatch(/File: pilot_slice_postgres_drill_versioning_migration\.sql\./);
    expect(r.status).toBe(1);
  });

  test('two trees that are the same: this checkout against itself, no stop', () => {
    const r = cli(['--older', REPO, '--newer', REPO]);
    expect(r.out).toMatch(/^Y: \d+ tables/);
    expect(r.out).toMatch(/No stop/);
    expect(r.status).toBe(0);
  });
});

describe('the rules, on made-up trees', () => {
  test('the same tree twice: no stop', () => {
    expect(stops(tree(BASE), tree(BASE))).toEqual([]);
  });

  test('a renamed column: a stop naming the new name and the file', () => {
    const s = stops(tree(BASE), tree(BASE, [['rename_b', 'alter table pilot.t rename column b to b2;']]));
    expect(ids(s)).toEqual(['col:pilot.t.b']);
    expect(s[0].detail).toMatch(/b: Y has it; main renamed to b2/);
    expect(s[0].file).toBe('pilot_slice_postgres_rename_b_migration.sql');
    // A key on the renamed column changes with it, and every stop names the
    // rename's file. `a` is NOT NULL, so a2 is also a required column Y does not write.
    const k = stops(tree(BASE), tree(BASE, [['rename_a', 'alter table pilot.t rename column a to a2;']]));
    expect(ids(k)).toEqual(['col:pilot.t.a', 'keydef:pilot.t_a_key', 'req:pilot.t.a2']);
    expect(new Set(k.map((x) => x.file))).toEqual(new Set(['pilot_slice_postgres_rename_a_migration.sql']));
    // The key follows the new name: dropping a2 later takes the key with it.
    const d = stops(tree(BASE), tree(BASE, [['rename_a', 'alter table pilot.t rename column a to a2;'], ['drop_a2', 'alter table pilot.t drop column a2;']]));
    expect(ids(d)).toEqual(['col:pilot.t.a', 'key:pilot.t_a_key']);
    expect(d.find((x) => x.id === 'key:pilot.t_a_key')!.file).toBe('pilot_slice_postgres_drop_a2_migration.sql');
  });

  test('a key with no name gets the name Postgres gives it, and its drop is a stop', () => {
    const s = stops(tree(BASE), tree(BASE, [['drop_key', 'alter table pilot.t drop constraint t_a_key;']]));
    expect(ids(s)).toEqual(['key:pilot.t_a_key']);
    expect(s[0].rule).toBe('unique key dropped or renamed');
  });

  test('names as Postgres 16.15 gave them (measured): cut to 63, a digit on a clash, a call names its column', () => {
    const got = names(tree([
      'create table pilot.t1 (id int primary key, a int unique, b int, c int, unique (b, c), exclude using gist (a with =));',
      'create table pilot.a_very_long_table_name_that_goes_on_and_on_for_quite_a_while_x (id int primary key, some_quite_long_column_name_number_one int, some_quite_long_column_name_number_two int, unique (some_quite_long_column_name_number_one, some_quite_long_column_name_number_two));',
      'create unique index on pilot.t1 (b);',
      'create unique index on pilot.t1 (b);',
      'create index on pilot.t1 (lower(c::text));',
      'create table pilot.t3 (x int, constraint t3_x_key check (x > 0));',
      'alter table pilot.t3 add unique (x);',
    ].join('\n')));
    expect(got.cons.sort()).toEqual([
      'a_very_long_table_name_that_g_some_quite_long_column_name_n_key',
      'a_very_long_table_name_that_goes_on_and_on_for_quite_a_whi_pkey',
      't1_a_excl', 't1_a_key', 't1_b_c_key', 't1_pkey', 't3_x_key', 't3_x_key1',
    ].sort());
    expect(got.indexes).toEqual(expect.arrayContaining(['pilot.t1_b_idx', 'pilot.t1_b_idx1', 'pilot.t1_lower_idx', 'pilot.t3_x_key1']));
  });

  test('a required column added in two steps (added empty, made NOT NULL later): a stop naming the second file', () => {
    const s = stops(tree(BASE), tree(BASE, [['add_d', 'alter table pilot.t add column d int;'], ['require_d', 'alter table pilot.t alter column d set not null;']]));
    expect(ids(s)).toEqual(['req:pilot.t.d']);
    expect(s[0].file).toBe('pilot_slice_postgres_require_d_migration.sql');
    // With a default, or as an identity, Y's inserts still work: no stop.
    expect(stops(tree(BASE), tree(BASE, [['add_d', 'alter table pilot.t add column d int not null default 0;']]))).toEqual([]);
    expect(stops(tree(BASE), tree(BASE, [['add_d', 'alter table pilot.t add column d bigint generated always as identity;']]))).toEqual([]);
    // Required, but on a table Y does not have: not Y's insert.
    expect(stops(tree(BASE), tree(BASE, [['new_t', 'create table pilot.u (id int not null);']]))).toEqual([]);
  });

  test('a key changed under the same name: its columns, its expression, its WHERE part; the same again is no stop', () => {
    const older = tree(`${BASE}create unique index pilot_t_k on pilot.t (lower(b)) where c is null;\n`);
    const remake = (def: string) => tree(BASE, [['remake', `create unique index pilot_t_k on pilot.t ${def};`]]);
    expect(ids(stops(older, remake('(lower(b), c) where c is null')))).toEqual(['keydef:pilot.pilot_t_k']);
    expect(ids(stops(older, remake('(upper(b)) where c is null')))).toEqual(['keydef:pilot.pilot_t_k']);
    expect(ids(stops(older, remake('(lower(b)) where c is not null')))).toEqual(['keydef:pilot.pilot_t_k']);
    expect(ids(stops(older, remake('(lower(b))')))).toEqual(['keydef:pilot.pilot_t_k']);
    expect(stops(older, remake('( LOWER( b ) )  WHERE (c IS NULL)'))).toEqual([]);
    // Extra parentheses around an element are the same key.
    expect(stops(older, remake('(((lower(b)))) where c is null'))).toEqual([]);
    // A unique index that main makes not unique.
    expect(ids(stops(older, tree(BASE, [['plain', 'create index pilot_t_k on pilot.t (lower(b)) where c is null;']])))).toEqual(['key:pilot.pilot_t_k']);
  });

  test('a column\'s type changed under the same name: a stop', () => {
    expect(ids(stops(tree(BASE), tree(BASE, [['retype', 'alter table pilot.t alter column b type varchar(20);']])))).toEqual(['type:pilot.t.b']);
    // Two spellings of one type are the same type.
    expect(stops(tree(BASE.replace('a int', 'a integer')), tree(BASE.replace('a int', 'a int4')))).toEqual([]);
  });

  test('a key written in CREATE TABLE and dropped by a later file of the same tree is gone in that tree', () => {
    const s = stops(tree(BASE), tree(BASE, [['later', 'alter table pilot.t drop constraint if exists t_a_key;']]));
    expect(ids(s)).toEqual(['key:pilot.t_a_key']);
    expect(s[0].file).toBe('pilot_slice_postgres_later_migration.sql');
  });

  test('files are read in the tree\'s own apply order, not by name', () => {
    // `all` runs z_make_key, then a_drop_key: the key ends gone. By name, the
    // drop would come first and the key would stay.
    const older = tree(`${BASE}create unique index pilot_t_k on pilot.t (b);\n`);
    const newer = tree(BASE, [['z_make_key', 'create unique index if not exists pilot_t_k on pilot.t (b);'], ['a_drop_key', 'drop index if exists pilot.pilot_t_k;']]);
    const s = stops(older, newer);
    expect(ids(s)).toEqual(['key:pilot.pilot_t_k']);
    expect(s[0].file).toBe('pilot_slice_postgres_a_drop_key_migration.sql');
  });

  test('a dropped column takes its key along; a dropped table is one stop', () => {
    expect(ids(stops(tree(BASE), tree(BASE, [['drop_a', 'alter table pilot.t drop column a;']])))).toEqual(['col:pilot.t.a', 'key:pilot.t_a_key']);
    expect(ids(stops(tree(BASE), tree(BASE, [['drop_t', 'drop table pilot.t;']])))).toEqual(['table:pilot.t']);
  });

  test('DO blocks are read: a guarded drop, and EXECUTE of a literal', () => {
    const guarded = `do $$ begin
      if exists (select 1 from pg_constraint where conname = 't_a_key') then
        alter table pilot.t drop constraint t_a_key;
      end if;
    end $$;`;
    expect(ids(stops(tree(BASE), tree(BASE, [['guarded', guarded]])))).toEqual(['key:pilot.t_a_key']);
    const literal = "do $$ begin execute 'alter table pilot.t rename column c to c2'; end $$;";
    expect(ids(stops(tree(BASE), tree(BASE, [['literal', literal]])))).toEqual(['col:pilot.t.c']);
  });

  test('what cannot be read is a stop that prints it, never a skip', () => {
    const dynamic = `do $$ declare r record; begin
      for r in select conname from pg_constraint where conrelid = 'pilot.t'::regclass and contype = 'u' loop
        execute format('alter table pilot.t drop constraint %I', r.conname);
      end loop;
    end $$;`;
    const s = stops(tree(BASE), tree(BASE, [['dynamic', dynamic]]));
    expect(s.map((x) => x.rule)).toEqual(['cannot be read']);
    expect(s[0].detail).toMatch(/in main's tree: an EXECUTE whose effect on keys and columns cannot be read: execute format\('alter table pilot\.t drop constraint %I',r\.conname\)/);
    expect(s[0].file).toBe('pilot_slice_postgres_dynamic_migration.sql');
    // The same loop over check constraints only is outside this area.
    expect(stops(tree(BASE), tree(BASE, [['dynamic', dynamic.replace("contype = 'u'", "contype = 'c'")]]))).toEqual([]);
    // A table named without its schema.
    expect(stops(tree(BASE), tree(BASE, [['bare', 'alter table t add column z int;']])).map((x) => x.detail))
      .toEqual([expect.stringMatching(/an unqualified table t/)]);
    // A change that runs only when rows say so.
    const byRows = `do $$ begin
      if not exists (select 1 from pilot.t where b is null) then
        alter table pilot.t alter column b set not null;
      end if;
    end $$;`;
    expect(stops(tree(BASE), tree(BASE, [['rows', byRows]])).map((x) => x.detail))
      .toEqual([expect.stringMatching(/runs only when rows say so: alter table pilot\.t alter column b set not null/)]);
    // The same guard around a statement that changes nothing compared here.
    expect(stops(tree(BASE), tree(BASE, [['rows', byRows.replace('alter column b set not null', 'validate constraint t_a_key')]]))).toEqual([]);
  });

  test('the command line: 0 with no stop, 1 with stops printed, 2 for wrong arguments or a commit it cannot read', () => {
    const same = cli(['--older', tree(BASE), '--newer', tree(BASE)]);
    expect(same.status).toBe(0);
    const one = cli(['--older', tree(BASE), '--newer', tree(BASE, [['drop_c', 'alter table pilot.t drop column c;']])]);
    expect(one.out).toMatch(/^STOP 1: table pilot\.t: column dropped or renamed: c: Y has it; main dropped\. File: pilot_slice_postgres_drop_c_migration\.sql\.$/m);
    expect(one.status).toBe(1);
    expect(cli(['--older', REPO]).status).toBe(2);
    expect(cli(['--replay', '1a6b2284']).status).toBe(2);
    // A commit git cannot read is no answer: 2, never 0.
    const bad = cli(['--replay', '1a6b2284', 'deadbeef']);
    expect(bad.status).toBe(2);
    expect(bad.out).toMatch(/replay failed: git archive deadbeef/);
    // From apps/web, the paths are still the repository's.
    const fromApp = cli(['--replay', '1a6b2284', '411333a2'], path.join(REPO, 'apps/web'));
    expect(fromApp.status).toBe(1);
    expect(fromApp.out).toMatch(/pilot_calibration_sets_one_per_annotator_uq/);
  });
});
