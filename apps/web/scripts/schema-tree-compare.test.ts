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
    expect(r.out).toMatch(/1 go-back\(s\), 1 stop\(s\)\./);
    expect(r.status).toBe(1);
  });

  test('pilot_drills_one_name_per_org, from a total unique index to one WHERE active (b586e644): a stop', () => {
    const parent = execFileSync('git', ['rev-parse', 'b586e644^'], { cwd: REPO, encoding: 'utf8' }).trim();
    const r = cli(['--replay', 'b586e644', parent]);
    expect(r.out).toMatch(/unique index changed under the same name: pilot\.pilot_drills_one_name_per_org: a unique index using btree\(organization_id,name\) on pilot\.drills in Y; a unique index using btree\(organization_id,name\)where active on pilot\.drills in main\. File: pilot_slice_postgres_drill_versioning_migration\.sql\./);
    // The second: lineage_id, added empty, made NOT NULL and filled by a trigger in the same file.
    expect(r.out).toMatch(/table pilot\.drills: required column Y does not write: lineage_id: .* File: pilot_slice_postgres_drill_versioning_migration\.sql\./);
    expect(r.out).toMatch(/1 go-back\(s\), 2 stop\(s\)\./);
    expect(r.status).toBe(1);
  });

  test('two trees that are the same: this checkout against itself, no stop', () => {
    const r = cli(['--older', REPO, '--newer', REPO]);
    // Read, not skipped: at least the 288 tables main had when this was written.
    const read = /^Y: (\d+) tables, (\d+) indexes\. main: (\d+) tables/.exec(r.out);
    expect(read).not.toBeNull();
    expect(Number(read![1])).toBeGreaterThanOrEqual(288);
    expect(Number(read![2])).toBeGreaterThanOrEqual(769);
    expect(read![3]).toBe(read![1]);
    expect(r.out).toMatch(/No stop/);
    expect(r.status).toBe(0);
  });
});

describe('DO blocks: what Postgres would run, and both ways where the reader cannot tell', () => {
  // Y has pilot_t_k; each main drops it and makes it again only under a condition.
  const WITH_K = `${BASE}create unique index pilot_t_k on pilot.t (b);\n`;
  const remade = (body: string, declare = ''): string => tree(WITH_K, [
    ['drop_k', 'drop index pilot.pilot_t_k;'],
    ['remake_k', `do $$ ${declare ? `declare ${declare}` : ''} begin ${body} end $$;`],
  ]);
  const MAKE_K = 'create unique index pilot_t_k on pilot.t (b);';
  const rule0 = (main: string) => stops(tree(WITH_K), main).map((x) => `${x.rule}: ${x.detail}`);

  test('a condition it can read picks the branch: the other branch, ELSE included, is not run', () => {
    // pilot.t exists: the THEN branch runs, the ELSE does not.
    expect(stops(tree(WITH_K), remade(`if to_regclass('pilot.t') is not null then ${MAKE_K} else drop index if exists pilot.pilot_t_k; end if;`))).toEqual([]);
    expect(ids(stops(tree(WITH_K), remade(`if to_regclass('pilot.t') is null then ${MAKE_K} end if;`)))).toEqual(['key:pilot.pilot_t_k']);
    // An EXECUTE in a branch not taken does not run either.
    expect(stops(tree(WITH_K), tree(WITH_K, [['x', "do $$ begin if to_regclass('pilot.nope') is not null then execute 'drop index pilot.pilot_t_k'; end if; end $$;"]]))).toEqual([]);
    // Y's side too: a branch that never runs leaves Y's column where it was.
    const neverInY = tree(BASE, [['never', "do $$ begin if to_regclass('pilot.nope') is not null then alter table pilot.t drop column c; end if; end $$;"]]);
    expect(ids(stops(neverInY, tree(BASE, [['drop_c', 'alter table pilot.t drop column c;']])))).toEqual(['col:pilot.t.c']);
    // Catalog lookups: a column, a constraint, an index by name.
    expect(stops(tree(WITH_K), remade(`if exists (select 1 from information_schema.columns where table_schema = 'pilot' and table_name = 't' and column_name = 'b') then ${MAKE_K} end if;`))).toEqual([]);
    expect(stops(tree(WITH_K), remade(`if exists (select 1 from pg_constraint where conrelid = 'pilot.t'::regclass and conname = 't_a_key') then ${MAKE_K} end if;`))).toEqual([]);
    expect(ids(stops(tree(WITH_K), remade(`if exists (select 1 from pg_indexes where schemaname = 'pilot' and indexname = 'pilot_t_k') then ${MAKE_K} end if;`)))).toEqual(['key:pilot.pilot_t_k']);
  });

  test('a condition on rows, a variable, FOUND or a RETURN: both ways are checked, so the way that loses the key is a stop', () => {
    expect(ids(stops(tree(WITH_K), remade(`if not exists (select 1 from pilot.t where b is null) then ${MAKE_K} end if;`)))).toEqual(['key:pilot.pilot_t_k']);
    expect(ids(stops(tree(WITH_K), remade(`select count(*) into n from pilot.t; if n = 0 then ${MAKE_K} end if;`, 'n int;')))).toEqual(['key:pilot.pilot_t_k']);
    expect(ids(stops(tree(WITH_K), remade(`perform 1 from pilot.t where b is null; if not found then ${MAKE_K} end if;`)))).toEqual(['key:pilot.pilot_t_k']);
    expect(ids(stops(tree(WITH_K), remade(`if exists (select 1 from pilot.t) then return; end if; ${MAKE_K}`)))).toEqual(['key:pilot.pilot_t_k']);
    // An EXECUTE under such a condition is under it too.
    expect(ids(stops(tree(WITH_K), remade(`if exists (select 1 from pilot.t where b > 5) then execute '${MAKE_K}'; end if;`)))).toEqual(['key:pilot.pilot_t_k']);
    // A handler that catches what the data may raise: the key may not be there.
    expect(ids(stops(tree(WITH_K), remade(`begin ${MAKE_K} exception when unique_violation then raise notice 'dupes'; end;`)))).toEqual(['key:pilot.pilot_t_k']);
    // Both ways the same: no stop.
    expect(stops(tree(WITH_K), remade(`if exists (select 1 from pilot.t) then ${MAKE_K} else ${MAKE_K} end if;`))).toEqual([]);
    // NOT NULL under such a condition, on a column Y has: a person may sign for it (PR c), not a stop here.
    expect(stops(tree(BASE), tree(BASE, [['rows', 'do $$ begin if not exists (select 1 from pilot.t where b is null) then alter table pilot.t alter column b set not null; end if; end $$;']]))).toEqual([]);
  });

  test('every way Postgres could go is read: conditions inside conditions, ELSIF, CASE, two in a block; a loop that changes keys, or more than 8 ways, is a stop', () => {
    const rule = (main: string) => stops(tree(WITH_K), main).map((x) => `${x.rule}: ${x.detail}`);
    const U = 'exists (select 1 from pilot.t)';
    const V = "exists (select 1 from pilot.t where b > '1')";
    // A loop whose runs this reader cannot count, changing a key: a stop that says so.
    expect(rule(remade(`for r in select b from pilot.t loop ${MAKE_K.replace('index', 'index if not exists')} end loop;`, 'r record;')))
      .toContainEqual(expect.stringMatching(/cannot be read: in main's tree: keys, columns or constraints change inside a loop whose runs this reader cannot tell/));
    // One such condition inside another: each way read; a way that skips the key loses it, and if none does, no stop.
    expect(ids(stops(tree(WITH_K), remade(`if ${U} then if ${V} then ${MAKE_K} end if; end if;`)))).toEqual(['key:pilot.pilot_t_k']);
    expect(stops(tree(WITH_K), remade(`if ${U} then if ${V} then ${MAKE_K} else ${MAKE_K} end if; else ${MAKE_K} end if;`))).toEqual([]);
    // ELSIF runs only when what came before did not: after a condition it cannot read, both again.
    expect(stops(tree(WITH_K), remade(`if ${U} then ${MAKE_K} elsif to_regclass('pilot.t') is not null then ${MAKE_K} end if;`))).toEqual([]);
    expect(ids(stops(tree(WITH_K), remade(`if ${U} then ${MAKE_K} elsif to_regclass('pilot.t') is null then ${MAKE_K} end if;`)))).toEqual(['key:pilot.pilot_t_k']);
    expect(ids(stops(tree(WITH_K), remade(`if ${U} then ${MAKE_K} elsif ${V} then ${MAKE_K} end if;`)))).toEqual(['key:pilot.pilot_t_k']);
    // ... and not when the IF ran: the way that took it never makes the key.
    expect(ids(stops(tree(WITH_K), remade(`if ${U} then null; elsif to_regclass('pilot.t') is not null then ${MAKE_K} end if;`)))).toEqual(['key:pilot.pilot_t_k']);
    // CASE: each arm a way, ELSE too; one arm only runs.
    expect(stops(tree(WITH_K), remade(`case when ${U} then ${MAKE_K} else ${MAKE_K} end case;`))).toEqual([]);
    expect(ids(stops(tree(WITH_K), remade(`case when ${U} then ${MAKE_K} when ${V} then ${MAKE_K} else null; end case;`)))).toEqual(['key:pilot.pilot_t_k']);
    // Two arms never both run: a column added by one and made NOT NULL by the other is never required.
    expect(stops(tree(WITH_K), tree(WITH_K, [['x', `do $$ begin case when ${U} then alter table pilot.t add column z int; when ${V} then alter table pilot.t alter column z set not null; else null; end case; end $$;`]]))).toEqual([]);
    // Seven conditions in a row: ways that end alike are merged after each, so 128 ways are not run at once.
    const seven = [1, 2, 3, 4, 5, 6, 7].map((i) => `if exists (select 1 from pilot.t where a = ${i}) then raise notice 'x'; end if;`).join(' ');
    expect(stops(tree(WITH_K), remade(`${seven} ${MAKE_K}`))).toEqual([]);
    // Two in one block: each read.
    expect(ids(stops(tree(WITH_K), tree(WITH_K, [['two', `do $$ begin
      if ${U} then drop index pilot.pilot_t_k; end if;
      if ${V} then alter table pilot.t drop column c; end if;
    end $$;`]])))).toEqual(['col:pilot.t.c', 'key:pilot.pilot_t_k']);
    // Four blocks, each two ways: sixteen.
    const four = [1, 2, 3, 4].map((i): [string, string] => [`rows${i}`, `do $$ begin if exists (select 1 from pilot.t where a = ${i}) then alter table pilot.t add column z${i} int; end if; end $$;`]);
    expect(rule(tree(WITH_K, four))).toContainEqual(expect.stringMatching(/more than 8 ways this tree could have gone/));
    // Three: eight ways, read.
    expect(rule(tree(WITH_K, four.slice(0, 3)))).toEqual([]);
  });

  test('a block with an EXCEPTION part: a way where the handler re-raises fails the migration and is not a way the tree ends', () => {
    expect(stops(tree(WITH_K), remade(`begin ${MAKE_K} exception when others then raise; end;`))).toEqual([]);
    expect(stops(tree(WITH_K), remade(`begin ${MAKE_K} exception when others then raise exception 'no'; end;`))).toEqual([]);
    // A handler arm that swallows the error: the key may not be made.
    expect(ids(stops(tree(WITH_K), remade(`begin ${MAKE_K} exception when duplicate_table then null; when others then raise; end;`)))).toEqual(['key:pilot.pilot_t_k']);
    // A NOTICE does not stop the block.
    expect(ids(stops(tree(WITH_K), remade(`begin ${MAKE_K} exception when others then raise notice 'skipped'; end;`)))).toEqual(['key:pilot.pilot_t_k']);
    // Every way raises: the migration cannot apply, a stop.
    expect(rule0(remade(`raise exception 'never';`))).toContainEqual(expect.stringMatching(/a DO block that raises an exception whichever way it goes/));
  });

  test('a constant from DECLARE names the table a loop reads; given a new value, it is not known any more', () => {
    const loop = (assign: string) => tree(BASE, [['loop', `do $$ declare tbl regclass := 'pilot.t'::regclass; r record; begin ${assign}
      for r in select con.conname from pg_constraint con where con.conrelid = tbl and con.contype = 'c' loop
        execute format('alter table pilot.t drop constraint %I', r.conname);
      end loop;
    end $$;`]]);
    expect(stops(tree(BASE), loop(''))).toEqual([]);
    const s = stops(tree(BASE), loop("tbl := 'pilot.other'::regclass;"));
    expect(s.map((x) => x.rule)).toEqual(['cannot be read']);
  });

  test('atthasdef as Postgres keeps it: a default has one, an identity has none', () => {
    const dropDefault = `do $$ begin
      if exists (select 1 from pg_attribute where attrelid = 'pilot.t'::regclass and attname = 'd' and not attisdropped and atthasdef) then
        alter table pilot.t alter column d drop default;
      end if;
    end $$;`;
    expect(ids(stops(tree(BASE), tree(BASE, [['add_d', 'alter table pilot.t add column d int not null default 0;'], ['drop_default', dropDefault]])))).toEqual(['req:pilot.t.d']);
    expect(stops(tree(BASE), tree(BASE, [['add_d', 'alter table pilot.t add column d int generated always as identity;'], ['drop_default', dropDefault]]))).toEqual([]);
    // A null default: none kept for a null of the column's own type; one kept for a null cast through another
    // (measured on 16.15: int default (null)::text::int has atthasdef true), which this reader does not decide.
    const WITH_K = `${BASE}create unique index pilot_t_k on pilot.t (b);\n`;
    const guarded = (dflt: string) => tree(WITH_K, [['add_d', `alter table pilot.t add column d int default ${dflt};`], ['guard', `do $$ begin
      if exists (select 1 from pg_attribute where attrelid = 'pilot.t'::regclass and attname = 'd' and not attisdropped and atthasdef) then drop index pilot.pilot_t_k; end if;
    end $$;`]]);
    expect(stops(tree(WITH_K), guarded('cast(null as int)'))).toEqual([]);
    expect(ids(stops(tree(WITH_K), guarded('(null)::text::int')))).toEqual(['key:pilot.pilot_t_k']);
  });

  test('an index guard read as pg_get_indexdef and pg_get_expr print it (Postgres 16.15, measured)', () => {
    // The shape of content_import's guard: drop the index unless it is already the new shape, then make it.
    const guard = (like: string) => tree(`${BASE}create unique index pilot_t_k on pilot.t (a, b) where c is null;\n`, [['reshape', `do $$ begin
      if exists (select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
                 where i.indrelid = 'pilot.t'::regclass and c.relname = 'pilot_t_k'
                   and not (i.indisunique and pg_get_indexdef(i.indexrelid) like '%(a, b)%'
                            and coalesce(pg_get_expr(i.indpred, i.indrelid), '') like '${like}')) then
        drop index pilot.pilot_t_k;
      end if;
    end $$;
    create unique index if not exists pilot_t_k on pilot.t (a, b) where c is null and b is not null;`]]);
    const newShape = tree(`${BASE}create unique index pilot_t_k on pilot.t (a, b) where c is null and b is not null;\n`);
    const oldShape = tree(`${BASE}create unique index pilot_t_k on pilot.t (a, b) where c is null;\n`);
    // '((c IS NULL) AND (b IS NOT NULL))' is the new shape as printed: the old one does not match, is dropped and made new.
    expect(stops(newShape, guard('%(b IS NOT NULL)%'))).toEqual([]);
    expect(ids(stops(oldShape, guard('%(b IS NOT NULL)%')))).toEqual(['keydef:pilot.pilot_t_k']);
    // '(c IS NULL)' is what Postgres prints for the old shape: it matches, nothing is dropped, the old shape stays.
    expect(stops(oldShape, guard('(c IS NULL)'))).toEqual([]);
    expect(ids(stops(newShape, guard('(c IS NULL)')))).toEqual(['keydef:pilot.pilot_t_k']);
  });

  test('loops that drop constraints by name: checks and foreign keys only are read, joins and all; anything else is a stop', () => {
    const loop = (where: string) => tree(BASE, [['loop', `do $$ declare r record; begin
      for r in select con.conname from pg_constraint con join pg_class rel on rel.oid = con.conrelid
               join pg_namespace nsp on nsp.oid = rel.relnamespace
               where nsp.nspname = 'pilot' and rel.relname = 't' and ${where} loop
        execute format('alter table pilot.t drop constraint %I', r.conname);
      end loop;
    end $$;`]]);
    expect(stops(tree(BASE), loop("con.contype = 'c'"))).toEqual([]);
    expect(stops(tree(BASE), loop("con.contype in ('c', 'f')"))).toEqual([]);
    // AND binds before OR: the last one also finds every constraint named %_key, keys included.
    for (const where of ["con.contype = 'u'", "(con.contype = 'c' or con.conname like '%_key')", "pg_get_constraintdef(con.oid) like '%a%'", "con.contype = 'c' or con.conname like '%_key'"]) {
      const s = stops(tree(BASE), loop(where));
      expect(s.map((x) => x.rule)).toEqual(['cannot be read']);
      expect(s[0].detail).toMatch(/an EXECUTE whose effect on keys and columns cannot be read/);
    }
  });

  test('a DO run through EXECUTE is read both ways too', () => {
    const nested = (cond: string) => tree(WITH_K, [['drop_k', 'drop index pilot.pilot_t_k;'],
      ['nested', `do $$ begin execute 'do $x$ begin if ${cond} then ${MAKE_K} end if; end $x$'; end $$;`]]);
    expect(stops(tree(WITH_K), nested("to_regclass(''pilot.t'') is not null"))).toEqual([]);
    // Inside another DO its ways cannot be kept apart: a stop that says so, and the outer DO is not applied.
    expect(stops(tree(WITH_K), nested('exists (select 1 from pilot.t)')).map((x) => x.detail))
      .toContainEqual(expect.stringMatching(/a DO block run from inside another, whose keys or columns depend on a condition this reader cannot read/));
  });

  test('EXECUTE of a literal runs each statement in it', () => {
    expect(ids(stops(tree(WITH_K), tree(WITH_K, [['two', "do $$ begin execute 'select 1; drop index pilot.pilot_t_k'; end $$;"]])))).toEqual(['key:pilot.pilot_t_k']);
    expect(ids(stops(tree(WITH_K), tree(WITH_K, [['two', "do $$ begin execute 'alter table pilot.t drop column c; drop index pilot.pilot_t_k'; end $$;"]]))))
      .toEqual(['col:pilot.t.c', 'key:pilot.pilot_t_k']);
  });
});

describe('statements the reviewers found read wrong', () => {
  test('DROP ... CASCADE of a sequence, type, function or schema can take columns, defaults or indexes: a stop', () => {
    // A view's CASCADE takes a column or domain of its row type (measured on 16.15).
    for (const drop of ['drop sequence pilot.s cascade;', 'drop type pilot.mood cascade;', 'drop function pilot.f(int) cascade;', 'drop schema legacy cascade;', 'drop domain pilot.d cascade;', 'drop view if exists pilot.v cascade;']) {
      const s = stops(tree(BASE), tree(BASE, [['cascade', drop]]));
      expect(s.map((x) => x.rule)).toEqual(['cannot be read']);
      expect(s[0].file).toBe('pilot_slice_postgres_cascade_migration.sql');
    }
    // A trigger or a policy holds no column or key; a view without CASCADE takes nothing.
    expect(stops(tree(BASE), tree(BASE, [['cascade', 'drop view if exists pilot.v; drop trigger if exists x on pilot.t cascade;']]))).toEqual([]);
  });

  test('required columns: a NOT NULL domain, DEFAULT NULL of any spelling, NOT NULL after REFERENCES, primary key USING INDEX', () => {
    const req = (sql: string) => ids(stops(tree(BASE), tree(BASE, [['add', sql]])));
    expect(req('create domain pilot.req as int not null; alter table pilot.t add column z pilot.req;')).toEqual(['req:pilot.t.z']);
    expect(req('create domain pilot.req as int not null default 0; alter table pilot.t add column z pilot.req;')).toEqual([]);
    expect(req('alter table pilot.t add column z int not null default null::int;')).toEqual(['req:pilot.t.z']);
    expect(req('alter table pilot.t add column z int not null default cast(null as int);')).toEqual(['req:pilot.t.z']);
    expect(req('alter table pilot.t add column z text not null default (null)::text;')).toEqual(['req:pilot.t.z']);
    expect(req('alter table pilot.t add column z int not null default ((null))::text::int;')).toEqual(['req:pilot.t.z']);
    expect(req('alter table pilot.t add column z int not null default cast((null) as int);')).toEqual(['req:pilot.t.z']);
    expect(req("alter table pilot.t add column z text not null default ('x')::text;")).toEqual([]);
    // GENERATED BY DEFAULT AS IDENTITY: DEFAULT there is not a default clause; the column fills itself.
    expect(req('alter table pilot.t add column z int generated by default as identity;')).toEqual([]);
    expect(req('alter table pilot.t add column z int generated by default as identity (start with 10);')).toEqual([]);
    expect(req('alter table pilot.t add column z uuid references pilot.t(id) not null;')).toEqual(['req:pilot.t.z']);
    expect(req('alter table pilot.t add column z uuid references pilot.t(id) on delete set default not null;')).toEqual(['req:pilot.t.z']);
    // Postgres 16.15: PRIMARY KEY USING INDEX sets NOT NULL on its columns.
    const j = 'create table pilot.j (a int, b int);\n';
    expect(ids(stops(tree(j), tree(j, [['pk', 'create unique index ji on pilot.j (a); alter table pilot.j add column c int; create unique index jc on pilot.j (c); alter table pilot.j add constraint j_pkey primary key using index jc;']])))).toEqual(['req:pilot.j.c']);
  });

  test('more names as Postgres 16.15 gave them (measured): INCLUDE counts, an expression names its call, a table keeps one key per spec', () => {
    const got = names(tree([
      'create table pilot.t (id int, a int, b int, s text);',
      'alter table pilot.t add exclude using gist ((int4range(a,b)) with &&);',
      'create unique index on pilot.t (id) include (b);',
      'alter table pilot.t add unique (id) include (a);',
      'create unique index on pilot.t (a desc);',
      'create unique index on pilot.t (s text_pattern_ops);',
      'create unique index on pilot.t (s collate "C");',
      'create unique index on pilot.t (a desc nulls last, b);',
      'create table pilot.u (a int unique, unique (a));',
      'create table pilot.v (a int primary key unique);',
      'create table pilot.j (a int, b int);',
      'create unique index ji on pilot.j (a);',
      'alter table pilot.j add constraint j_pkey primary key using index ji;',
    ].join('\n')));
    expect(got.cons.sort()).toEqual(['j_pkey', 't_id_a_key', 't_int4range_excl', 'u_a_key', 'v_pkey']);
    expect(got.indexes.sort()).toEqual(['pilot.j_pkey', 'pilot.t_a_b_idx', 'pilot.t_a_idx', 'pilot.t_id_a_key', 'pilot.t_id_b_idx', 'pilot.t_int4range_excl', 'pilot.t_s_idx', 'pilot.t_s_idx1', 'pilot.u_a_key', 'pilot.v_pkey']);
    // Postgres names these t_id_idx and t_btrim_idx; the reader does not guess: a stop that prints it.
    for (const ix of ['create unique index on pilot.t (cast(id as text));', 'create unique index on pilot.t (trim(s));']) {
      const s = stops(tree(BASE), tree(BASE, [['expr', `create table pilot.t2 (id int, s text);\n${ix.replace('pilot.t ', 'pilot.t2 ')}`]]));
      expect(s.map((x) => x.rule)).toEqual(['cannot be read']);
    }
  });

  test('a unique key replaced by a unique index of the same name and shape: a stop (ON CONFLICT ON CONSTRAINT needs the key)', () => {
    const s = stops(tree(BASE), tree(BASE, [['swap', 'alter table pilot.t drop constraint t_a_key; create unique index t_a_key on pilot.t (a);']]));
    expect(ids(s)).toEqual(['keydef:pilot.t_a_key']);
    expect(s[0].detail).toMatch(/a unique key .* in Y; a unique index .* in main/);
  });

  test('a comment straight after an operator is a comment', () => {
    const older = `${BASE}create unique index pilot_t_k on pilot.t (b);\n`;
    // Read as part of the operator, the ; in the comment would end the statement and the drop would run.
    expect(stops(tree(older), tree(older, [['comment', 'alter table pilot.t alter column a set default 1+-- the old default; drop index pilot.pilot_t_k\n2;']]))).toEqual([]);
    expect(stops(tree(older), tree(older, [['comment', 'alter table pilot.t alter column a set default 1+/* the old default; drop index pilot.pilot_t_k */2;']]))).toEqual([]);
  });

  test('each stop names the file that broke its rule, not the last file that touched the column', () => {
    const t = stops(tree(BASE), tree(BASE, [['retype', 'alter table pilot.t alter column b type varchar(20);'], ['default_b', "alter table pilot.t alter column b set default 'x';"]]));
    expect(t.map((x) => [x.id, x.file])).toEqual([['type:pilot.t.b', 'pilot_slice_postgres_retype_migration.sql']]);
    const r = stops(tree(BASE), tree(BASE, [['add_d', 'alter table pilot.t add column d int;'], ['require_d', 'alter table pilot.t alter column d set not null;'], ['retype_d', 'alter table pilot.t alter column d type bigint;']]));
    expect(r.map((x) => [x.id, x.file])).toEqual([['req:pilot.t.d', 'pilot_slice_postgres_require_d_migration.sql']]);
  });

  test('a file the reader trips on is a stop naming that file', () => {
    const s = stops(tree(BASE), tree(BASE, [['broken', "alter table pilot.t add column z text default 'never closed;"]]));
    expect(s.map((x) => [x.rule, x.file])).toEqual([['cannot be read', 'pilot_slice_postgres_broken_migration.sql']]);
  });
});

describe('statements the second reviews found read wrong', () => {
  const WITH_K = `${BASE}create unique index pilot_t_k on pilot.t (b);\n`;
  const rules = (older: string, newer: string) => stops(older, newer).map((x) => `${x.rule}: ${x.detail}`);
  const unread = (sql: string, base = BASE) => {
    const s = stops(tree(base), tree(base, [['x', sql]]));
    expect(s.map((x) => x.rule)).toContain('cannot be read');
    // The table, when the statement names one this tree has; otherwise said so.
    expect(s.find((x) => x.rule === 'cannot be read')!.table).toMatch(/^(pilot\.t|not known \(a statement that cannot be read\))$/);
    return s;
  };

  test('statements that can move or drop a table or column this reader would not see are a stop, not a skip', () => {
    // tablecmds.c renameatt: RENAME COLUMN through ALTER VIEW and the like reaches a table's column.
    for (const sql of ['alter view pilot.t rename column b to b2;', 'alter materialized view pilot.t rename column b to b2;',
      'alter foreign table pilot.t rename column b to b2;', 'alter type pilot.ct rename attribute z to z2;', 'alter view if exists pilot.v rename b to b2;',
      'alter schema pilot rename to p2;', 'drop owned by someone;', 'drop schema legacy;', 'create schema s2 create table s2.x (a int);',
      'alter view pilot.t rename to t2;', 'alter sequence pilot.t rename to t2;', 'alter view pilot.v set schema other;',
      'begin; alter table pilot.t drop column c; rollback;', 'savepoint a;', 'rollback to savepoint a;', 'abort;',
      'alter type pilot.mood rename value \'a\' to \'b\';', 'alter type pilot.s rename to s2;', 'create extension if not exists x;', 'drop extension x;',
      'alter extension x add table pilot.t;', 'alter index pilot.pilot_t_k depends on extension x;', 'drop table pilot.t cascade;',
      'create server s foreign data wrapper w;', 'copy pilot.t from stdin;', 'alter database x set search_path = other;']) unread(sql);
    // Said as what it is: ROLLBACK and the like would undo what was read before them.
    for (const sql of ['begin; alter table pilot.t drop column c; rollback;', 'savepoint a;', 'abort;']) {
      expect(unread(sql).map((x) => x.detail)).toContainEqual(expect.stringMatching(/transaction control other than BEGIN and COMMIT/));
    }
    // These hold no table, column, key or index.
    expect(stops(tree(BASE), tree(BASE, [['ok', `create schema if not exists s2 authorization someone; create schema s3;
      create or replace view pilot.v as select a from pilot.t; alter view pilot.v rename to v2; end; start transaction;
      create or replace function pilot.f() returns int language sql as $f$ select 1 $f$; alter function pilot.f() owner to someone;
      create temp table scratch (a int); drop view pilot.v2; begin; commit;`]]))).toEqual([]);
  });

  test('a rename through the other kind of ALTER: ALTER INDEX renames a table, ALTER TABLE an index (tablecmds.c RenameRelation)', () => {
    expect(rules(tree(WITH_K), tree(WITH_K, [['x', 'alter index pilot.t rename to t2;']])))
      .toEqual(['table dropped or renamed: Y has the table and its columns; main renamed to pilot.t2']);
    expect(rules(tree(WITH_K), tree(WITH_K, [['x', 'alter index if exists pilot.t rename to t2;']])))
      .toEqual(['table dropped or renamed: Y has the table and its columns; main renamed to pilot.t2']);
    expect(ids(stops(tree(WITH_K), tree(WITH_K, [['x', 'alter table pilot.pilot_t_k rename to k2;']])))).toEqual(['key:pilot.pilot_t_k']);
    expect(ids(stops(tree(WITH_K), tree(WITH_K, [['x', 'alter table if exists pilot.pilot_t_k rename to k2;']])))).toEqual(['key:pilot.pilot_t_k']);
    // ALTER TABLE IF EXISTS of an index that is not a rename: not skipped.
    unread('alter table if exists pilot.pilot_t_k add column z int;', WITH_K);
  });

  test('a name Postgres would give is taken by a sequence or composite type too (measured on 16.15: t_a_key1), not by an enum', () => {
    const got = names(tree('create sequence pilot.t_a_key;\ncreate type pilot.t_b_key as enum (\'x\');\ncreate type pilot.t_c_key as (z int);\ncreate table pilot.t (a int, b int, c int, unique (a), unique (b), unique (c));\n'));
    expect(got.cons.sort()).toEqual(['t_a_key1', 't_b_key', 't_c_key1']);
    // A dropped sequence frees its name.
    expect(names(tree('create sequence pilot.t_a_key;\ndrop sequence pilot.t_a_key;\ncreate table pilot.t (a int, unique (a));\n')).cons).toEqual(['t_a_key']);
  });

  test('INITIALLY DEFERRED makes a key DEFERRABLE (measured on 16.15): written either way, the same key', () => {
    const t = (key: string) => tree(`create table pilot.t (a int, constraint t_a_key unique (a) ${key});\n`);
    expect(stops(t('deferrable initially deferred'), t('initially deferred'))).toEqual([]);
    expect(stops(t('deferrable'), t('deferrable initially immediate'))).toEqual([]);
    expect(ids(stops(t('initially deferred'), t('')))).toEqual(['keydef:pilot.t_a_key']);
  });

  test('a column made required through its domain names the domain\'s file', () => {
    const s = stops(tree(BASE), tree(BASE, [['dom', 'create domain pilot.d as int;'], ['add', 'alter table pilot.t add column z pilot.d;'], ['req', 'alter domain pilot.d set not null;']]));
    expect(s.map((x) => x.id)).toEqual(['req:pilot.t.z']);
    expect(s[0].file).toBe('pilot_slice_postgres_req_migration.sql and pilot_slice_postgres_add_migration.sql');
    expect(s[0].detail).toMatch(/its type is the domain pilot\.d/);
  });

  test('"char" in quotes is its own type, not char(1); a generated or GENERATED ALWAYS column is a column changed under the same name', () => {
    const col = (def: string) => tree(`create table pilot.t (id int, z ${def});\n`);
    expect(rules(col('"char"'), col('char'))).toEqual(['column changed under the same name: z: "char" in Y, character(1) in main']);
    expect(stops(col('char'), col('character(1)'))).toEqual([]);
    expect(rules(col('int'), col('int generated always as identity'))).toEqual(['column changed under the same name: z: a plain column in Y, a identity always column in main']);
    expect(rules(col('int'), col('int generated always as (id) stored'))).toEqual(['column changed under the same name: z: a plain column in Y, a generated column in main']);
    expect(rules(col('int generated always as (id) stored'), col('int'))).toEqual(['column changed under the same name: z: a generated column in Y, a plain column in main']);
    // BY DEFAULT takes the value an insert gives: like a default, which a person may sign for (PR c).
    expect(stops(col('int'), col('int generated by default as identity'))).toEqual([]);
    expect(stops(col('int generated always as identity'), col('int generated always as identity'))).toEqual([]);
    // Made so by ALTER, and named by the file that did it.
    const s = stops(col('int not null'), tree('create table pilot.t (id int, z int not null);\n', [['ident', 'alter table pilot.t alter column z add generated always as identity;']]));
    expect(s.map((x) => [x.id, x.file])).toEqual([['kind:pilot.t.z', 'pilot_slice_postgres_ident_migration.sql']]);
    expect(stops(col('int generated always as identity'), tree('create table pilot.t (id int, z int generated always as identity);\n', [['x', 'alter table pilot.t alter column z set generated by default;']]))).toHaveLength(1);
    expect(stops(col('int'), tree('create table pilot.t (id int, z int generated always as (id) stored);\n', [['x', 'alter table pilot.t alter column z drop expression;']]))).toEqual([]);
  });

  test('a renamed column: an index guard then reads the index with the new name', () => {
    const renamed = `${WITH_K}alter table pilot.t rename column b to b2;\n`;
    const guard = `do $$ begin
      if exists (select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
                 where i.indrelid = 'pilot.t'::regclass and c.relname = 'pilot_t_k' and not (pg_get_indexdef(i.indexrelid) like '%(b2)')) then
        drop index pilot.pilot_t_k;
      end if;
    end $$;`;
    expect(stops(tree(renamed), tree(renamed, [['guard', guard]]))).toEqual([]);
  });

  test('a table renamed: what is not known of its constraints goes with it', () => {
    const base = "create table pilot.t (id uuid primary key, a int not null, b text check (b <> ''), c text, unique (a));\ncreate unique index pilot_t_k on pilot.t (b);\n";
    const older = tree(base, [['ren', 'alter table pilot.t rename to t2;']]);
    const newer = tree(base, [
      ['loop', `do $$ declare r record; begin
        for r in select con.conname from pg_constraint con where con.conrelid = 'pilot.t'::regclass and con.contype = 'c' loop
          execute format('alter table pilot.t drop constraint %I', r.conname);
        end loop;
      end $$;`],
      ['ren', 'alter table pilot.t rename to t2;'],
      ['drop_k', 'drop index pilot.pilot_t_k;'],
      ['remake', "do $$ begin if exists (select 1 from pg_constraint where conrelid = 'pilot.t2'::regclass and conname = 't_b_check') then create unique index pilot_t_k on pilot.t2 (b); end if; end $$;"],
    ]);
    // t_b_check may be gone: both ways, and the way that skips the index loses it.
    expect(ids(stops(older, newer))).toEqual(['key:pilot.pilot_t_k']);
  });

  test('two ways that end alike are one, and what either could not read stays a stop', () => {
    const newer = tree(BASE, [
      ['maybe', "do $$ begin if exists (select 1 from pilot.t) then alter table pilot.t add column z int; end if; end $$;"],
      ['drop_z', 'alter table pilot.t drop column z;'],
    ]);
    expect(rules(tree(BASE), newer)).toEqual([expect.stringMatching(/^cannot be read: in main's tree: DROP COLUMN pilot\.t\.z, which does not exist/)]);
  });

  test('catalog lookups read as Postgres answers them: pg_indexes over several schemas, information_schema by exact name and with domains', () => {
    // Every schema in the list, not the first only: the index is there, the RAISE never runs.
    expect(stops(tree(WITH_K), tree(WITH_K, [['x', "do $$ begin if not exists (select 1 from pg_indexes where schemaname in ('public', 'pilot') and indexname = 'pilot_t_k') then raise exception 'gone'; end if; end $$;"]]))).toEqual([]);
    // information_schema holds names as text: 'T' is no table here, and is not 't'.
    expect(stops(tree(WITH_K), tree(WITH_K, [['x', "do $$ begin if exists (select 1 from information_schema.tables where table_schema = 'pilot' and table_name = 'T') then drop index pilot.pilot_t_k; end if; end $$;"]]))).toEqual([]);
    expect(stops(tree(WITH_K), tree(WITH_K, [['x', "do $$ begin if exists (select 1 from information_schema.columns where table_schema = 'pilot' and table_name = 'T' and column_name = 'b') then drop index pilot.pilot_t_k; end if; end $$;"]]))).toEqual([]);
    // information_schema.sql: is_nullable is NO for a column of a NOT NULL domain.
    const dom = "create domain pilot.dnn as text not null;\nalter table pilot.t add column z pilot.dnn default 'x';\n";
    expect(ids(stops(tree(BASE), tree(BASE, [['dom', dom], ['x', "do $$ begin if exists (select 1 from information_schema.columns where table_schema = 'pilot' and table_name = 't' and column_name = 'z' and is_nullable = 'NO') then alter table pilot.t alter column z drop default; end if; end $$;"]])))).toEqual(['req:pilot.t.z']);
  });

  test('a loop over constraints: UNION, a name not from the row, more after the template, or a table that is not the one asked about, is a stop', () => {
    const loop = (query: string, exec: string) => tree(WITH_K, [['loop', `do $$ declare r record; begin
      for r in ${query} loop
        execute ${exec};
      end loop;
    end $$;`]]);
    const Q = "select con.conname from pg_constraint con where con.conrelid = 'pilot.t'::regclass and con.contype = 'c'";
    const DROP = "format('alter table pilot.t drop constraint %I', r.conname)";
    expect(stops(tree(WITH_K), loop(Q, DROP))).toEqual([]);
    // A part it does not read (connoinherit) must not hide a UNION or an OR after it.
    const Q2 = "select con.conname from pg_constraint con where con.conrelid = 'pilot.t'::regclass and con.contype = 'c' and con.connoinherit";
    for (const [q, e] of [
      [`${Q} union select 't_a_key'`, DROP],
      [`${Q2} union select 't_a_key'`, DROP],
      [`${Q2} or con.contype = 'u'`, DROP],
      [Q, "format('drop index pilot.%I', 'pilot_t_k')"],
      [Q, "format('alter table pilot.t drop column %I', r.conname)"],
      [Q, "format('alter table pilot.t drop constraint %I', 't_a_key')"],
      [Q, "format('alter table pilot.t drop constraint %I', r.conname || '')"],
      [Q, "format('comment on table pilot.t is %L; drop index pilot.pilot_t_k', r.conname)"],
      [Q, "format('alter table pilot.t add constraint %I foreign key (a) references pilot.t (a); drop index pilot.pilot_t_k', r.conname)"],
      ["select con.conname from pg_constraint con where con.conrelid in ('pilot.t'::regclass, 'pilot.u'::regclass) and con.contype = 'c'", DROP],
    ]) {
      const s = stops(tree(WITH_K), loop(q, e));
      expect(s.map((x) => x.rule)).toContain('cannot be read');
    }
  });
});

describe('statements the third reviews found read wrong', () => {
  const WITH_K = `${BASE}create unique index pilot_t_k on pilot.t (b);\n`;
  const read = (main: string, base = WITH_K) => stops(tree(base), tree(base, [['x', main]]));
  const unreadable = (main: string, base = WITH_K) => expect(read(main, base).map((x) => x.rule)).toContain('cannot be read');

  test('a name given to DROP CONSTRAINT through EXECUTE: read only when nothing else can give it a value (measured: each of these drops t_a_key)', () => {
    const v = "declare v text; begin select conname into v from pg_constraint where conrelid = 'pilot.t'::regclass and contype = 'c'; ";
    const drop = "execute format('alter table pilot.t drop constraint %I', v);";
    // As the real trees write it: read, no stop.
    expect(read(`do $$ ${v} if v is not null then ${drop} end if; end $$;`)).toEqual([]);
    for (const body of [
      `for v in select 't_a_key' loop null; end loop; ${drop}`,
      `declare v text := 't_a_key'; begin ${drop} end;`,
      `select 't_a_key' into strict v; ${drop}`,
      `begin v := 't_a_key'; raise exception 'x'; exception when others then null; end; ${drop}`,
      `begin raise exception 't_a_key'; exception when others then get stacked diagnostics v = message_text; end; ${drop}`,
      `for i in 1..2 loop ${drop} v := 't_a_key'; end loop;`,
    ]) unreadable(`do $$ ${v} ${body} end $$;`);
    // A loop row given another value, or two items of one name (PL/pgSQL takes the first).
    const chk = `${WITH_K}alter table pilot.t add constraint t_b_check check (b <> '');\n`;
    unreadable(`do $$ declare r record; begin for r in select conname from pg_constraint where conrelid = 'pilot.t'::regclass and contype = 'c' loop
      select 't_a_key'::name as conname into r; execute format('alter table pilot.t drop constraint %I', r.conname); end loop; end $$;`, chk);
    unreadable(`do $$ declare r record; begin for r in select 't_a_key'::name as conname, con.conname as conname from pg_constraint con where con.conrelid = 'pilot.t'::regclass and con.contype = 'c' loop
      execute format('alter table pilot.t drop constraint %I', r.conname); end loop; end $$;`, chk);
    // One row name reused by FOR loops one after another, as board_role does: read.
    expect(read(`do $$ declare r record; begin
      for r in select conname from pg_constraint where conrelid = 'pilot.t'::regclass and contype = 'c' loop execute format('alter table pilot.t drop constraint %I', r.conname); end loop;
      for r in select conname from pg_constraint where conrelid = 'pilot.t'::regclass and contype = 'c' loop execute format('alter table pilot.t drop constraint %I', r.conname); end loop;
    end $$;`, chk)).toEqual([]);
  });

  test('format(): %s and positions are text put in as it is; a foreign key\'s %s table only from a VALUES list of table names', () => {
    unreadable("do $$ begin execute format('comment on table pilot.t is %1$s', 'null; drop index pilot.pilot_t_k'); end $$;");
    unreadable("do $$ begin execute format('comment on table pilot.t is %s', '''x'''); end $$;");
    unreadable(`do $$ declare r record; begin for r in select 'pilot.t drop column b,' as tbl loop
      execute format('alter table %s add constraint %I foreign key (id) references pilot.t (id)', r.tbl, 't_fk'); end loop; end $$;`);
    // The multiorg shape: read.
    expect(read(`do $$ declare spec record; begin for spec in select * from (values ('pilot.t', 't_fk')) as t(tbl, con) loop
      execute format('alter table %s add constraint %I foreign key (id) references pilot.t (id)', spec.tbl, spec.con); end loop; end $$;`)).toEqual([]);
  });

  test('an index guard with OR at the top: AND binds first, so no part holds for every row; both ways are read', () => {
    expect(ids(read(`do $$ begin
      if exists (select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
                 where i.indrelid = 'pilot.t'::regclass and c.relname = 'pilot_t_old' and i.indisunique
                    or pg_get_indexdef(i.indexrelid) like '%(b)%') then
        drop index pilot.pilot_t_k;
      end if;
    end $$;`))).toEqual(['key:pilot.pilot_t_k']);
  });

  test('views, sequences and types are part of where a way ends: two ways that differ only there are not merged', () => {
    const base = 'create table if not exists pilot.t (id uuid primary key, a int not null, b text);\n';
    const y = tree(base, [['x', 'create sequence pilot.t_b_key; alter table pilot.t add unique (b);']]);
    const m = tree(base, [['x', 'do $$ begin if exists (select 1 from pilot.t) then create sequence pilot.t_b_key; end if; end $$; alter table pilot.t add unique (b);']]);
    // An empty table: no sequence, and the key is t_b_key, so Y's t_b_key1 is gone in that way.
    expect(ids(stops(y, m))).toEqual(['key:pilot.t_b_key1']);
    // A loop whose body makes one: its runs are not known.
    unreadable("do $$ begin for i in 1..2 loop if to_regclass('pilot.marker') is not null then drop index pilot.pilot_t_k; end if; create sequence if not exists pilot.marker; end loop; end $$;");
  });

  test('what the script cannot see is not "none": a system relation; COMMIT in a DO; SELECT INTO a table', () => {
    expect(ids(read("do $$ begin if to_regclass('pg_catalog.pg_class') is not null then drop index pilot.pilot_t_k; end if; end $$;"))).toEqual(['key:pilot.pilot_t_k']);
    unreadable("do $$ begin drop index pilot.pilot_t_k; commit; create unique index pilot_t_k on pilot.t (b); end $$;");
    unreadable('select 1::int as id into pilot.x;');
    // DO with LANGUAGE after the body, as Postgres also takes it.
    expect(read("do $$ begin null; end $$ language plpgsql;")).toEqual([]);
  });

  test('a check\'s name counts its columns only, not a type that has a column\'s name (measured on 16.15: t_starts_at_check)', () => {
    expect(names(tree('create table pilot.t (id int, starts_at timestamptz, date int, check (starts_at::date > \'2020-01-01\'));\n')).cons).toEqual(['t_starts_at_check']);
  });

  test('INCLUDE names met twice get a digit (indexcmds.c ChooseIndexColumnNames; measured: t_a_b_a1_key, t_a_a1_idx)', () => {
    const got = names(tree('create table pilot.t (id int, a int, b int);\nalter table pilot.t add unique (a) include (b, a);\ncreate unique index on pilot.t (a) include (a);\n'));
    expect(got.indexes.sort()).toEqual(['pilot.t_a_a1_idx', 'pilot.t_a_b_a1_key']);
  });

  test('one ALTER TABLE runs its DROPs first, then ADD COLUMN, constraints, SET NOT NULL, defaults (tablecmds.c passes; measured)', () => {
    expect(ids(read('alter table pilot.t add column z int; alter table pilot.t alter column z set not null, alter column z drop not null;'))).toEqual(['req:pilot.t.z']);
    // The key dropped first, then made again with its own name: the same key.
    expect(read('alter table pilot.t add unique (a), drop constraint t_a_key;')).toEqual([]);
    expect(read('alter table pilot.t add column z int not null default 1; alter table pilot.t alter column z set default 5, alter column z drop default;')).toEqual([]);
  });

  test('domains: by schema, through another domain, with a column\'s own DEFAULT NULL, with a NOT NULL check added later (each measured)', () => {
    const req = (sql: string) => ids(stops(tree(BASE), tree(BASE, [['add', sql]])));
    expect(req('create domain pilot.d as int not null; alter table pilot.t add column x pilot.d; drop domain if exists public.d;')).toEqual(['req:pilot.t.x']);
    // heap.c keeps a column's null default on a domain type, over the domain's own default.
    expect(req('create domain pilot.d as int not null default 0; alter table pilot.t add column x pilot.d default null;')).toEqual(['req:pilot.t.x']);
    expect(req('create domain pilot.d as int default 0; alter table pilot.t add column x pilot.d not null; alter table pilot.t alter column x set default null;')).toEqual(['req:pilot.t.x']);
    expect(req('create domain pilot.d1 as int not null; create domain pilot.d2 as pilot.d1; alter table pilot.t add column x pilot.d2;')).toEqual(['req:pilot.t.x']);
    expect(req('create domain pilot.d as int; alter domain pilot.d add constraint d_nn check (value is not null); alter table pilot.t add column x pilot.d;')).toEqual(['req:pilot.t.x']);
    // atthasdef: kept for a domain column's null default, so the guard runs.
    const WITH_D = `${WITH_K}create domain pilot.dd as int;\nalter table pilot.t add column z pilot.dd default null;\n`;
    expect(ids(stops(tree(WITH_D), tree(WITH_D, [['x', "do $$ begin if exists (select 1 from pg_attribute where attrelid = 'pilot.t'::regclass and attname = 'z' and atthasdef) then drop index pilot.pilot_t_k; end if; end $$;"]])))).toEqual(['key:pilot.pilot_t_k']);
    // A name without its schema that is also a domain's: which one depends on search_path.
    unreadable('create domain pilot.d as int not null; alter table pilot.t add column x d;', BASE);
    unreadable('create domain d as int not null;', BASE);
  });

  test('each stop names the file that did it: a table dropped and made again, a table renamed, a column renamed over another', () => {
    const s1 = stops(tree(BASE), tree(BASE, [['remake', 'drop table pilot.t; create table pilot.t (id uuid primary key);']]));
    expect(s1.map((x) => x.file)).toEqual(s1.map(() => 'pilot_slice_postgres_remake_migration.sql'));
    const s2 = stops(tree(BASE), tree(BASE, [['ren', 'alter table pilot.t rename to t_old; create table pilot.t (id uuid primary key);']]));
    expect(s2.length).toBeGreaterThan(0);
    expect(s2.map((x) => x.file)).toEqual(s2.map(() => 'pilot_slice_postgres_ren_migration.sql'));
    const s3 = stops(tree(BASE), tree(BASE, [['x', 'alter table pilot.t drop column a;'], ['ren', 'alter table pilot.t rename column b to a;']]));
    expect(s3.find((x) => x.id === 'type:pilot.t.a')!.file).toBe('pilot_slice_postgres_ren_migration.sql');
  });

  test('a generated column made another way is changed under the same name; equal types in other spellings are equal (format_type, measured)', () => {
    const col = (def: string) => tree(`create table pilot.t (id int, a int, z ${def});\n`);
    expect(ids(stops(col('int generated always as (a * 2) stored'), col('int generated always as (a + 1000) stored')))).toEqual(['kind:pilot.t.z']);
    expect(stops(col('int generated always as (a * 2) stored'), col('int generated always as ((a * 2)) stored'))).toEqual([]);
    for (const [a, b] of [['timestamp(3) with time zone', 'timestamptz(3)'], ['bigint', 'serial8'], ['float', 'double precision'], ['float(10)', 'real'], ['int[5]', 'integer[]'], ['timestamp(2)', 'timestamp(2) without time zone']]) {
      expect(stops(col(a), col(b))).toEqual([]);
    }
    expect(ids(stops(col('float(10)'), col('float(30)')))).toEqual(['type:pilot.t.z']);
    // A column with COLLATE: what its unique index counts as equal changes, and pg_get_indexdef does not show it.
    unreadable('alter table pilot.t add column e text collate "C";');
  });

  test('DROP VIEW ... CASCADE takes a column whose type is the view\'s row (measured on 16.15): a stop', () => {
    unreadable('create view pilot.va as select 1 as x; alter table pilot.t add column y pilot.va; drop view pilot.va cascade;');
  });
});

describe('statements the fourth reviews found read wrong', () => {
  const CHK = `${BASE}alter table pilot.t add constraint t_a_check check (a > 0);\n`;
  const read = (main: string, base = CHK) => stops(tree(base), tree(base, [['x', main]]));
  const unreadable = (main: string, base = CHK) => expect(read(main, base).map((x) => x.rule)).toContain('cannot be read');
  const checks = "from pg_constraint where contype = 'c' and conrelid = 'pilot.t'::regclass";

  test('a value given by a way this reader did not follow: a row field set by INTO, a literal item, an alias without AS, FOR with two targets (each measured: t_a_key dropped)', () => {
    unreadable(`do $$ declare r record; begin for r in select conname ${checks} loop
      select 't_a_key' into r.conname; execute format('alter table pilot.t drop constraint %I', r.conname); end loop; end $$;`);
    unreadable(`do $$ declare v text; begin select 't_a_key', conname into v ${checks};
      execute format('alter table pilot.t drop constraint %I', v); end $$;`);
    unreadable(`do $$ declare r record; begin for r in select 't_a_key' conname, conname ${checks} loop
      execute format('alter table pilot.t drop constraint %I', r.conname); end loop; end $$;`);
    unreadable(`do $$ declare v text; w text; begin select conname into v ${checks};
      for w, v in select 'x', 't_a_key' loop end loop; execute format('alter table pilot.t drop constraint %I', v); end $$;`);
    // The shape the real trees use, read as before: no stop.
    expect(read(`do $$ declare r record; begin for r in select conname ${checks} loop
      execute format('alter table pilot.t drop constraint %I', r.conname); end loop; end $$;`)).toEqual([]);
  });

  test('a DECLARE value given another by a FOR, or by a block that raised into its handler, is not the table any more (each measured)', () => {
    const U = `${BASE}create table pilot.u (id uuid primary key, b int, constraint t_a_check unique (b));\n`;
    const tail = "select conname into v from pg_constraint where contype = 'c' and conrelid = tbl; execute format('alter table pilot.u drop constraint %I', v);";
    unreadable(`do $$ declare tbl regclass := 'pilot.u'::regclass; v text; begin for tbl in select 'pilot.t'::regclass loop end loop; ${tail} end $$;`, U);
    unreadable(`do $$ declare tbl regclass := 'pilot.u'::regclass; v text; begin
      begin select 'pilot.t'::regclass into tbl; raise exception 'x'; exception when others then null; end; ${tail} end $$;`, U);
    unreadable(`do $$ declare tbl regclass := 'pilot.u'::regclass; v text; begin select 'pilot.t'::regclass into strict tbl; ${tail} end $$;`, U);
    // Left alone, the DECLARE value is read: no stop (no check on pilot.u).
    expect(read(`do $$ declare tbl regclass := 'pilot.u'::regclass; v text; begin ${tail} end $$;`, U)).toEqual([]);
  });

  test('information_schema is_nullable looks at the column\'s own domain only (measured: a domain over a NOT NULL domain is YES)', () => {
    const D = `${BASE}create domain pilot.d1 as int not null;\ncreate domain pilot.d2 as pilot.d1;\nalter table pilot.t add column x pilot.d2;\n`;
    const guard = (v: string) => `do $$ begin if exists (select 1 from information_schema.columns where table_schema = 'pilot' and table_name = 't' and column_name = 'x' and is_nullable = '${v}') then alter table pilot.t drop constraint t_a_key; end if; end $$;`;
    expect(ids(read(guard('YES'), D))).toEqual(['key:pilot.t_a_key']);
    expect(read(guard('NO'), D)).toEqual([]);
  });

  test('a name longer than 63 bytes, which Postgres cuts (scan.l truncate_identifier): a stop, not a name that never matches', () => {
    const long = `k_${'x'.repeat(68)}`;
    unreadable(`alter table pilot.t drop constraint if exists ${long};`);
    unreadable(`alter table pilot.t add constraint "${long}" unique (b);`);
    // A string compared with a name is cut as well: the guard is read both ways, so the drop is a stop.
    const K = `${BASE}alter table pilot.t add constraint ${long.slice(0, 63)} unique (b);\n`;
    expect(ids(read(`do $$ begin if exists (select 1 from pg_constraint where conname = '${long}') then alter table pilot.t drop constraint t_a_key; end if; end $$;`, K))).toContain('key:pilot.t_a_key');
  });
});

describe('plain statements the fourth reviews found read wrong (each measured on 16.15)', () => {
  const two = (y: string, m: string, base = BASE) => stops(tree(base, [['x', y]]), tree(base, [['x', m]]));
  const unreadable = (m: string, base = BASE) => expect(two('select 1;', m, base).map((x) => x.rule)).toContain('cannot be read');

  test('statements that take or make more than they say: DROP COLUMN CASCADE, OWNED BY, WITH ... SELECT INTO, a constraint or event trigger, a function that changes tables', () => {
    unreadable('create table pilot.g (id int, a int, z int generated always as (a * 2) stored); alter table pilot.g drop column a cascade;');
    unreadable('alter table pilot.t drop column c cascade;');
    // Without CASCADE Postgres refuses it ("other objects depend on it").
    unreadable('create table pilot.g (id int, a int, z int generated always as (a * 2) stored); alter table pilot.g drop column a;');
    unreadable('create table pilot.o (id int); create sequence pilot.t_b_key owned by pilot.o.id;');
    unreadable('create sequence pilot.k; alter sequence pilot.k owned by pilot.t.a;');
    unreadable('with s as (select 1 as x) select x into pilot.t_b_key from s;');
    unreadable('create constraint trigger t_b_key after insert on pilot.t for each row execute function pilot.f();');
    unreadable('create event trigger e on ddl_command_end execute function pilot.f();');
    unreadable("create function pilot.f() returns void language plpgsql as $f$ begin alter table pilot.t drop constraint t_a_key; end $f$;");
    unreadable("create procedure pilot.p() language sql as 'drop index pilot.k';");
    // A function that changes no table, and a sequence OWNED BY NONE: read.
    expect(two('select 1;', "create function pilot.f() returns int language sql as $f$ select 1 $f$; create sequence pilot.k owned by none;")).toEqual([]);
  });

  test('ADD COLUMN merges its own keys as CREATE TABLE does: `primary key unique` is one key', () => {
    const V = 'create table pilot.v (a int);\n';
    expect(ids(two('alter table pilot.v add column z int primary key; alter table pilot.v add unique (z);', 'alter table pilot.v add column z int primary key unique;', V))).toEqual(['key:pilot.v_z_key']);
  });

  test('names taken by a domain check, a sequence, a view; names freed when a serial\'s table or column goes', () => {
    // A domain's check is a constraint of the schema: main's key is t_b_key1.
    expect(ids(two('alter table pilot.t add unique (b);', 'create domain pilot.dd as int constraint t_b_key check (value > 0); alter table pilot.t add unique (b);'))).toEqual(['key:pilot.t_b_key']);
    unreadable('create domain pilot.dd as int check (value > 0);');
    // CREATE ... IF NOT EXISTS over a view or sequence of that name skips (relation already exists).
    expect(ids(two('create table pilot.x (id int primary key);', 'create view pilot.x as select 1 as id; create table if not exists pilot.x (id int primary key);'))).toEqual(['table:pilot.x']);
    expect(ids(two('create unique index k on pilot.t (b);', 'create sequence pilot.k; create unique index if not exists k on pilot.t (b);'))).toEqual(['key:pilot.k']);
    // A serial's sequence is named by ChooseRelationName (t_s_seq1 here), and goes with its table or column.
    expect(ids(two('create unique index t_s_seq1 on pilot.t (b);', 'create sequence pilot.t_s_seq; alter table pilot.t add column s serial; create unique index if not exists t_s_seq1 on pilot.t (b);'))).toEqual(['key:pilot.t_s_seq1']);
    expect(two('create unique index o_id_seq on pilot.t (b);', 'create table pilot.o (id serial); drop table pilot.o; create unique index o_id_seq on pilot.t (b);')).toEqual([]);
    expect(two('create unique index t_s2_seq on pilot.t (b);', 'alter table pilot.t add column s2 serial; alter table pilot.t drop column s2; create unique index t_s2_seq on pilot.t (b);')).toEqual([]);
  });

  test('types: pg_catalog and quoted names are refused; bit, numeric(p), bpchar(n) and arrays as format_type prints them', () => {
    const col = (t: string) => tree(BASE, [['x', `alter table pilot.t add column z ${t};`]]);
    unreadable('alter table pilot.t add column z pg_catalog.char;');
    unreadable('alter table pilot.t add column z "bit";');
    expect(stops(col('bit'), col('bit(1)'))).toEqual([]);
    expect(stops(col('numeric(10)'), col('numeric(10,0)'))).toEqual([]);
    expect(stops(col('bpchar(5)'), col('char(5)'))).toEqual([]);
    expect(stops(col('int[][]'), col('int[]'))).toEqual([]);
    expect(stops(col('varbit'), col('bit varying'))).toEqual([]);
    expect(ids(stops(col('bpchar'), col('char')))).toEqual(['type:pilot.t.z']);
  });

  test('domains and types: a base written without its schema; a default copied when the domain is made; the same name made differently; DROP VIEW CASCADE', () => {
    unreadable('create domain public.d1 as int not null; create domain pilot.d2 as d1;');
    const req = (sql: string) => ids(two('select 1;', sql));
    expect(req('create domain pilot.d1 as int not null; create domain pilot.d2 as pilot.d1; alter domain pilot.d1 set default 0; alter table pilot.t add column z pilot.d2;')).toEqual(['req:pilot.t.z']);
    expect(req('create domain pilot.e1 as int not null default 5; create domain pilot.e2 as pilot.e1; alter domain pilot.e2 drop default; alter table pilot.t add column z pilot.e2;')).toEqual(['req:pilot.t.z']);
    expect(req('create domain pilot.e1 as int not null default 5; create domain pilot.e2 as pilot.e1; alter domain pilot.e1 drop default; alter table pilot.t add column z pilot.e2;')).toEqual([]);
    const made = (d: string) => tree(`${d}\n${BASE}alter table pilot.t add column z pilot.d;\n`);
    expect(ids(stops(made('create domain pilot.d as int;'), made('create domain pilot.d as text;')))).toEqual(['typedef:pilot.t.z']);
    expect(ids(stops(made("create type pilot.d as enum ('a', 'b');"), made("create type pilot.d as enum ('x');")))).toEqual(['typedef:pilot.t.z']);
    expect(stops(made("create type pilot.d as enum ('a');"), made("create type pilot.d as enum ('a');"))).toEqual([]);
    unreadable("create type pilot.mood as enum ('a'); alter table pilot.t add column m mood;");
    unreadable('create view pilot.va as select 1 as x; create domain pilot.dv as pilot.va; alter table pilot.t add column y pilot.dv; drop view pilot.va cascade;');
  });

  test('a generated column follows a renamed column (pg_get_expr prints the new name)', () => {
    const G = `${BASE}create table pilot.g (id int, a int, z int generated always as (a * 2) stored);\n`;
    expect(ids(two('select 1;', 'alter table pilot.g rename column a to a_old; alter table pilot.g add column a int;', G))).toEqual(['kind:pilot.g.z']);
  });

  test('a new column with no default that a check refuses in every row without it is required; one a check passes as NULL, or refuses only with other values, is not', () => {
    const req = (sql: string) => ids(two('select 1;', sql));
    expect(req('alter table pilot.t add column z int; alter table pilot.t add constraint t_z_nn check (z is not null) not valid;')).toEqual(['req:pilot.t.z']);
    expect(req('alter table pilot.t add column z int check (not (z is null));')).toEqual(['req:pilot.t.z']);
    // Refused only through a call this reader does not evaluate: not shown to refuse every row, so a check constraint,
    // which PR c's ruling leaves to a person. A check that refuses NULL only with other values is one too.
    expect(req('alter table pilot.t add column z int check (coalesce(z, 0) > 0);')).toEqual([]);
    expect(req("alter table pilot.t add column z int check (z is not null or c = 'x');")).toEqual([]);
    expect(req('create domain pilot.d as int constraint d_nn check (value notnull); alter table pilot.t add column z pilot.d;')).toEqual(['req:pilot.t.z']);
    expect(req('create domain pilot.d as int constraint d_c check (value is not null and value > 0); alter table pilot.t add column z pilot.d;')).toEqual(['req:pilot.t.z']);
    // Two new columns Y does not write are both NULL in its inserts.
    expect(req('alter table pilot.t add column y int, add column z int; alter table pilot.t add constraint t_yz check (y is not null or z is not null);')).toEqual(['req:pilot.t.y', 'req:pilot.t.z']);
    // Measured: an insert without w passes these.
    expect(req("alter table pilot.t add column w text check (w is null or char_length(w) < 3);")).toEqual([]);
    expect(req("alter table pilot.t add column w text check (w in ('a', 'b')), add column v int check (v between 1 and 5);")).toEqual([]);
    expect(req('alter table pilot.t add column z int default 0; alter table pilot.t add constraint t_z_nn check (z is not null);')).toEqual([]);
  });

  test('a column changed only in Y\'s own file names that file as well', () => {
    const s = stops(tree(BASE, [['y_only', 'alter table pilot.t alter column b type varchar(20);']]), tree(BASE));
    expect(s.map((x) => x.file)).toEqual(['pilot_slice_postgres.sql in main; pilot_slice_postgres_y_only_migration.sql in Y']);
  });
});

describe('what the fifth review found read wrong (each measured on 16.15)', () => {
  const two = (y: string, m: string, base = BASE) => stops(tree(base, [['x', y]]), tree(base, [['x', m]]));
  const unreadable = (m: string, base = BASE) => expect(two('select 1;', m, base).map((x) => x.rule)).toContain('cannot be read');

  test('E\'\' strings read with their escapes: octal, hex, \\u; U& strings refused', () => {
    expect(ids(two('select 1;', "do $$ begin if exists (select 1 from pg_constraint where conname = E't\\137a_key') then alter table pilot.t drop constraint t_a_key; end if; end $$;"))).toEqual(['key:pilot.t_a_key']);
    expect(ids(two('select 1;', "do $$ begin if exists (select 1 from pg_constraint where conname = E't_\\x61_key') then alter table pilot.t drop constraint t_a_key; end if; end $$;"))).toEqual(['key:pilot.t_a_key']);
    expect(two('select 1;', "do $$ begin if exists (select 1 from pg_constraint where conname = E'nope\\'s') then alter table pilot.t drop constraint t_a_key; end if; end $$;")).toEqual([]);
    unreadable("create function pilot.f() returns void language sql as E'\\141lter table pilot.t \\144rop constraint t_a_key';");
    unreadable("do $$ begin if exists (select 1 from pg_constraint where conname = U&'t\\005fa_key') then alter table pilot.t drop constraint t_a_key; end if; end $$;");
    unreadable("comment on table pilot.t is U&'d\\0061ta';");
  });

  test('a DO block label, and a function that reaches DDL through a string inside its body, are refused', () => {
    unreadable("do $$ <<lbl>> declare v text; begin lbl.v := 't_a_key'; execute format('alter table pilot.t drop constraint %I', v); end $$;");
    unreadable('create function pilot.f() returns void language sql as $f$ do $d$ begin alter table pilot.t drop constraint t_a_key; end $d$ $f$;');
  });

  test('a type is compared with the types under it; DROP TYPE drops a domain', () => {
    const made = (d: string) => tree(`${d}\n${BASE}alter table pilot.t add column z pilot.d;\n`);
    expect(ids(stops(made("create type pilot.e as enum ('a'); create domain pilot.d as pilot.e;"), made("create type pilot.e as enum ('b'); create domain pilot.d as pilot.e;")))).toEqual(['typedef:pilot.t.z']);
    expect(ids(stops(made('create domain pilot.d1 as int; create domain pilot.d as pilot.d1;'), made('create domain pilot.d1 as text; create domain pilot.d as pilot.d1;')))).toEqual(['typedef:pilot.t.z']);
    // A domain made NOT NULL later, or written with it, is the same type.
    expect(stops(made('create domain pilot.d as int; alter domain pilot.d set not null;'), made('create domain pilot.d as int not null;'))).toEqual([]);
    expect(ids(stops(made('create domain pilot.d as int;'), made("create domain pilot.d as int; drop type pilot.d; create type pilot.d as enum ('b');")))).toEqual(['typedef:pilot.t.z']);
  });

  test('sequences: an identity\'s SEQUENCE NAME and OWNED BY NONE are refused; DROP IDENTITY and a rename are followed', () => {
    unreadable('alter table pilot.t add column s int generated always as identity (sequence name pilot.k);');
    unreadable('alter table pilot.t add column s int; alter table pilot.t alter column s add generated always as identity (sequence name pilot.k);');
    unreadable('alter table pilot.t add column s serial; alter sequence pilot.t_s_seq owned by none;');
    // DROP IDENTITY drops the sequence (the column stays NOT NULL): its name is free again.
    expect(two('create unique index t_s_seq on pilot.t (b);', 'alter table pilot.t add column s int generated by default as identity; alter table pilot.t alter column s drop identity, alter column s drop not null; create unique index t_s_seq on pilot.t (b);')).toEqual([]);
    // A renamed serial sequence goes with its table under its new name; the unowned one made after it stays.
    expect(ids(two('create unique index o_id_seq on pilot.t (b);', 'create table pilot.o (id serial); alter sequence pilot.o_id_seq rename to k; create sequence pilot.o_id_seq; drop table pilot.o; create unique index if not exists o_id_seq on pilot.t (b);'))).toEqual(['key:pilot.o_id_seq']);
  });

  test('a column or key only Y makes names Y\'s file', () => {
    const s = stops(tree(BASE, [['y_only', 'alter table pilot.t add column y int unique;']]), tree(BASE));
    expect(s.map((x) => [x.id, x.file])).toEqual([
      ['col:pilot.t.y', '(not in main) pilot_slice_postgres_y_only_migration.sql in Y'],
      ['key:pilot.t_y_key', '(not in main) pilot_slice_postgres_y_only_migration.sql in Y'],
    ]);
  });
});

describe('what the sixth review found read wrong (each measured on 16.15)', () => {
  const two = (y: string, m: string, base = BASE) => stops(tree(base, [['x', y]]), tree(base, [['x', m]]));
  const unreadable = (m: string, base = BASE) => expect(two('select 1;', m, base).map((x) => x.rule)).toContain('cannot be read');

  test('a file that changes how text reads (standard_conforming_strings, client_encoding, SET NAMES, set_config of a computed name) is refused', () => {
    unreadable("set standard_conforming_strings = off; select 'a\\''; alter table pilot.t drop column c; select '\\'';");
    unreadable("select set_config('standard_conforming_strings', 'off', false);");
    unreadable("select set_config('standard_' || 'conforming_strings', 'off', false);");
    unreadable("do $$ begin perform set_config('client_' || 'encoding', 'LATIN1', false); end $$;");
    unreadable("set names 'LATIN1';");
    // A setting that does not change how text reads is no stop.
    expect(two('select 1;', "select set_config('app.x', '1', true); set lock_timeout = '10s';")).toEqual([]);
  });

  test('an octal or hex escape is one byte, and the bytes are read as UTF-8', () => {
    const base = `${BASE}alter table pilot.t add constraint "té_key" unique (c);\n`;
    const guard = (lit: string) => `do $$ begin if exists (select 1 from pg_constraint where conname = ${lit}) then alter table pilot.t drop constraint "té_key"; end if; end $$;`;
    expect(ids(two('select 1;', guard("E't\\303\\251_key'"), base))).toEqual(['key:pilot.té_key']);
    expect(ids(two('select 1;', guard("E't\\xc3\\xa9_key'"), base))).toEqual(['key:pilot.té_key']);
    // Bytes that are no UTF-8, or a zero byte: Postgres refuses the string.
    unreadable(guard("E't\\351_key'"), base);
    unreadable(guard("E't\\0_key'"), base);
    unreadable(guard("E't\\uD83D_key'"), base);
    expect(two('select 1;', guard("E't\\uD83D\\uDE00_key'"), base)).toEqual([]);
  });

  test('an unquoted name is lowered only in A-Z (scansup.c downcase_identifier)', () => {
    const base = `${BASE}alter table pilot.t add constraint "tÉ_key" unique (c);\n`;
    expect(ids(two('select 1;', 'alter table pilot.t drop constraint if exists tÉ_key;', base))).toEqual(['key:pilot.tÉ_key']);
    // Measured: tÉ_KEY lowers to tÉ_key and drops it; té_key is another name and skips.
    expect(ids(two('select 1;', 'alter table pilot.t drop constraint if exists tÉ_KEY;', base))).toEqual(['key:pilot.tÉ_key']);
    expect(two('select 1;', 'alter table pilot.t drop constraint if exists té_key;', base)).toEqual([]);
    // A name printed as pg_get_indexdef prints it ("é" quoted), however it was written.
    const withE = `${BASE}alter table pilot.t add column "é" text;\n`;
    expect(two('create unique index t_e on pilot.t (é);', 'create unique index t_e on pilot.t ("é");', withE)).toEqual([]);
    expect(ids(two('create unique index t_e on pilot.t (é);', 'create unique index t_e on pilot.t (b);', withE))).toEqual(['keydef:pilot.t_e']);
  });

  test('a dollar quote with a non-ASCII tag, and strings continued over a newline, are read as Postgres reads them', () => {
    unreadable('create function pilot.f() returns void language sql as $é$ alter table pilot.t drop column c $é$; select pilot.f();');
    unreadable("create function pilot.f() returns void language sql as $f$ do 'begin al'\n'ter table pilot.t dr'\n'op constraint t_a_key; end' $f$; select pilot.f();");
    // 't_a' newline '_key' is one string, 't_a_key'; on one line it is no continuation.
    expect(ids(two('select 1;', "do $$ begin if exists (select 1 from pg_constraint where conname = 't_a' -- part\n  '_key') then alter table pilot.t drop constraint t_a_key; end if; end $$;"))).toEqual(['key:pilot.t_a_key']);
  });

  test('a type under a domain is compared when its name is quoted', () => {
    const made = (v: string) => tree(`create type pilot."E" as enum ('${v}');\ncreate domain pilot.d as pilot."E";\ncreate table pilot.t (id uuid primary key, z pilot.d);\n`);
    expect(ids(stops(made('a'), made('b')))).toEqual(['typedef:pilot.t.z']);
    expect(stops(made('a'), made('a'))).toEqual([]);
  });

  test('DROP IDENTITY IF EXISTS on a serial changes nothing; a dropped sequence is no column\'s own any more', () => {
    expect(ids(two('alter table pilot.t add column s int not null default 0; create unique index t_s_seq on pilot.t (b);',
      'alter table pilot.t add column s serial; alter table pilot.t alter column s drop identity if exists; create unique index if not exists t_s_seq on pilot.t (b);'))).toEqual(['key:pilot.t_s_seq']);
    expect(ids(two('create unique index t_s_seq on pilot.t (b);',
      'alter table pilot.t add column s serial; alter table pilot.t alter column s drop default; drop sequence pilot.t_s_seq; create sequence pilot.t_s_seq; alter table pilot.t drop column s; create unique index if not exists t_s_seq on pilot.t (b);'))).toEqual(['key:pilot.t_s_seq']);
  });

  test('a check refusing NULL written another way: (z), a cast, IS DISTINCT FROM NULL, a row holding it', () => {
    const req = (c: string) => ids(two('select 1;', `alter table pilot.t add column z int; alter table pilot.t add constraint t_z check (${c}) not valid;`));
    for (const c of ['(z) is not null', 'z is distinct from null', 'z::text is not null', 'row(a, z) is not null', '(a, z) is not null']) expect(req(c)).toEqual(['req:pilot.t.z']);
    // Measured: a row with z NULL gets past these.
    expect(req('(a, z) is null or a is not null')).toEqual([]);
    expect(req('z is not distinct from null or a > 0')).toEqual([]);
    expect(req('not ((a, z) is null)')).toEqual([]);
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
  });

  test('the command line: 0 with no stop, 1 with stops printed, 2 for wrong arguments or a commit it cannot read', () => {
    const same = cli(['--older', tree(BASE), '--newer', tree(BASE)]);
    expect(same.status).toBe(0);
    const one = cli(['--older', tree(BASE), '--newer', tree(BASE, [['drop_c', 'alter table pilot.t drop column c;']])]);
    expect(one.out).toMatch(/^STOP 1: table pilot\.t: column dropped or renamed: c: Y has it; main dropped\. File: pilot_slice_postgres_drop_c_migration\.sql\.$/m);
    expect(one.status).toBe(1);
    expect(cli(['--older', REPO]).status).toBe(2);
    // A folder that is not a tree is no answer either.
    const missing = cli(['--older', path.join(tmp, 'no-such-tree'), '--newer', tree(BASE)]);
    expect(missing.status).toBe(2);
    expect(missing.out).not.toMatch(/STOP/);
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
