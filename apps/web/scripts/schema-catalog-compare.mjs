#!/usr/bin/env node
//
// Can a release go back from main to an older commit Y without the older
// code breaking on the newer database? This applies Y's tree and main's tree,
// each to its own throwaway database on a Postgres the caller gives, each in
// its own deploy order, and compares where the two catalogs end up.
//
// WHY CATALOGS, NOT TEXT. Postgres is the only reader of SQL that is always
// right about what SQL does: the names it gives keys, what a DO block or a
// guard really changed, what a later file of the same tree dropped. So the
// check asks it, rather than modelling it.
//
// THE STOPS (no file list can excuse them):
//   - a table, view, column (of a table or a view), primary key, unique or
//     exclusion constraint, or unique index that Y ends with and main
//     dropped or renamed;
//   - one of those changed under the same name: a column's type, a key's
//     definition (pg_get_constraintdef / pg_get_indexdef: its columns,
//     expressions, WHERE part);
//   - a column main has and Y has not, on a table Y has, that ends required
//     (NOT NULL, or a NOT NULL domain) with no default: Y's inserts leave it
//     out and fail. Identity and generated columns fill themselves;
//   - a function Y has (schema, name and argument types) that main lacks, and
//     a trigger Y has on a table Y has that main lacks (GOBACK-1 PR c,
//     question 6).
// Each stop names the table, the rule and the file that did it: the last file
// of main after which that object took the state main ends with (read from
// the catalog after every file); for what only Y has, Y's file.
//
// THE SUMMARY (for a person; never a stop): check and foreign-key rules added
// or changed, triggers added or changed, function bodies changed, enum values
// main lacks, and NOT NULL, the default, identity or generated changed on a
// column Y has.
//
// REFUSALS (exit 2): a tree whose order cannot be read, a file that fails to
// apply, a Postgres that is not on this machine. Never a fallback to name
// order (migration-apply-order.mjs and lib/full-schema.mjs refuse those).
//
// Nothing here reaches Azure or a live database: it only makes and drops its
// own databases on the server it is given.
//
// CHECKING A DATABASE AGAINST Y. --save-older writes Y's compared catalog
// (tables and views, columns with type, NOT NULL, default, identity and
// generated, keys, functions, triggers and extensions; format 3) to a file; --check reads a database's catalog (catalog
// queries only, one read-only transaction, a statement and a lock timeout,
// never a row of data) and stops on anything Y has that it lacks or has
// differently, and on a column it has on a table Y has, NOT NULL with no
// default, that Y lacks. Its other extras go to the summary. A file made on
// one Postgres major version is never compared with another: definitions
// print differently across them.
//
// Usage:
//   node scripts/schema-catalog-compare.mjs --pg <admin url> --older <Y> --newer <main> [--save-older <file>] [--json]
//   node scripts/schema-catalog-compare.mjs --pg <admin url> --replay <newest> <older> ... [--json]
//   node scripts/schema-catalog-compare.mjs --check <file> --db <url> [--json]
// <Y>, <main>: a commit, or a folder holding infra/azure and
// .github/workflows/apply-migrations.yml. --replay goes back one release at a
// time. Exit 0 no stop, 1 stops, 2 refused or wrong arguments.

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import { applyFullSchema } from './lib/full-schema.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const WORKFLOW = '.github/workflows/apply-migrations.yml';
const USER_SCHEMAS = "n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_(toast|temp)'";

export class Refusal extends Error {}

/** A tree to apply: a folder as given, or a commit written to a temp folder. */
/** A tree may not reach outside itself: a link among its files is refused. */
function noLinks(dir, label) {
  for (const f of [WORKFLOW, ...fs.readdirSync(path.join(dir, 'infra/azure'), { withFileTypes: false }).map((n) => `infra/azure/${n}`)]) {
    if (fs.existsSync(path.join(dir, f)) && fs.lstatSync(path.join(dir, f)).isSymbolicLink()) throw new Refusal(`${label}: ${f} is a link`);
  }
}

export function treeDir(ref, repoRoot = REPO_ROOT) {
  if (fs.existsSync(ref) && fs.statSync(ref).isDirectory()) {
    if (fs.existsSync(path.join(ref, 'infra/azure'))) noLinks(ref, ref);
    return { dir: ref, label: ref, cleanup: () => {} };
  }
  if (!/^[0-9a-f]{7,40}$/i.test(ref)) throw new Refusal(`not a folder or a commit: ${ref}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goback-tree-'));
  const tar = path.join(dir, 'tree.tar');
  try {
    execFileSync('git', ['-C', repoRoot, 'archive', '-o', tar, ref, 'infra/azure', WORKFLOW], { stdio: ['ignore', 'ignore', 'pipe'] });
    execFileSync('tar', ['-xf', tar, '-C', dir]);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Refusal(`cannot read the tree of ${ref}: ${String(e.stderr ?? e.message).trim()}`);
  }
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  try { noLinks(dir, ref); } catch (e) { cleanup(); throw e; }
  return { dir, label: ref, cleanup };
}

const REL_KIND = { r: 'table', p: 'table', v: 'view', m: 'view' };

/**
 * Runs fn in one read-only transaction (a write in it is refused), with
 * search_path set to pg_catalog so every name prints in full whatever a
 * migration set, a statement and a lock timeout, then rolls back.
 */
export async function inReadOnly(client, fn) {
  await client.query('begin transaction isolation level repeatable read read only');
  try {
    await client.query("set local search_path = pg_catalog; set local statement_timeout = '30s'; set local lock_timeout = '5s'");
    return await fn();
  } finally {
    await client.query('rollback');
  }
}

/**
 * Where a database stands: its tables and views, their columns, the keys, and
 * the summary rules, each with a state to compare. Catalog queries only, in
 * inReadOnly; with { evaluate }, on a throwaway database only, it also casts
 * NULL to each domain to learn whether a check refuses it.
 */
export const readCatalog = (client, { evaluate = false } = {}) => inReadOnly(client, () => readAll(client, evaluate));

async function readAll(client, evaluate) {
  const q = async (sql) => (await client.query(sql)).rows;
  const version = Math.floor(Number((await q("select current_setting('server_version_num') as v"))[0].v) / 10000);
  // Printed next to each other by release-go-back.mjs, so a false stop from a minor version shows as one (GO 7749264932, point 7).
  const serverVersion = (await q("select current_setting('server_version') as v"))[0].v;
  const relRows = await q(`select n.nspname || '.' || c.relname as t, c.relkind,
      (select pn.nspname || '.' || pc.relname from pg_inherits i join pg_class pc on pc.oid = i.inhparent join pg_namespace pn on pn.oid = pc.relnamespace
        where c.relispartition and i.inhrelid = c.oid) as parent
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r', 'p', 'v', 'm') and ${USER_SCHEMAS}`);
  const rels = new Map(relRows.map((r) => [r.t, REL_KIND[r.relkind]]));
  const parents = new Map(relRows.filter((r) => r.parent).map((r) => [r.t, r.parent]));
  // Types made in the schema: a column's type is its printed name plus what it is (a domain over what, an enum, ...),
  // so a type remade under the same name is a change.
  const types = new Map((await q(`select t.oid, t.typtype, t.typelem, format_type(t.typbasetype, t.typtypmod) as base, t.typbasetype, t.typnotnull
    from pg_type t join pg_namespace n on n.oid = t.typnamespace where ${USER_SCHEMAS}`)).map((r) => [r.oid, r]));
  const what = (oid, depth = 0) => {
    const t = types.get(oid);
    if (!t || depth > 32) return '';
    if (t.typtype === 'd') return ` (domain over ${t.base}${what(t.typbasetype, depth + 1)})`;
    if (t.typtype === 'b' && Number(t.typelem)) return what(t.typelem, depth + 1);
    return ` (${{ e: 'enum', c: 'composite', r: 'range', m: 'multirange' }[t.typtype] ?? t.typtype})`;
  };
  // From the catalog alone: a domain along whose chain is a NOT NULL or any check may refuse NULL (a check that lets
  // NULL through is a false stop, which fails safe). With evaluate (throwaway databases only), NULL is cast to each
  // domain in the read-only transaction: a check that fails, or that would write, refuses it.
  const checked = new Set((await q("select contypid from pg_constraint where contype = 'c' and contypid <> 0")).map((r) => r.contypid));
  const declared = (oid, depth = 0) => { const t = types.get(oid); return Boolean(t && t.typtype === 'd' && depth < 32 && (t.typnotnull || checked.has(oid) || declared(t.typbasetype, depth + 1))); };
  const refusesNull = new Set();
  for (const t of types.values()) {
    if (t.typtype !== 'd' || !evaluate) continue;
    await client.query('savepoint domain_null');
    try { await client.query(`select null::${(await q(`select format_type(${Number(t.oid)}, null) as n`))[0].n}`); } catch { refusesNull.add(t.oid); }
    await client.query('rollback to savepoint domain_null');
  }
  const columns = new Map();
  for (const r of await q(`select n.nspname || '.' || c.relname as t, a.attname as col, format_type(a.atttypid, a.atttypmod) as type,
      a.attnotnull, a.atthasdef, a.attidentity, a.attgenerated, a.atttypid, pg_get_expr(d.adbin, d.adrelid) as def, ty.typdefault
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace join pg_type ty on ty.oid = a.atttypid
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where c.relkind in ('r', 'p', 'v', 'm') and a.attnum > 0 and not a.attisdropped and ${USER_SCHEMAS}`)) {
    // The default an insert that leaves the column out gets: the column's own, else its domain's (DefineDomain copies
    // its base's default when it is made). Whether it gives NULL is learned by evaluating it (see applyTree).
    const def = r.atthasdef ? r.def : r.typdefault ?? null;
    const notNull = r.attnotnull || declared(r.atttypid);
    columns.set(`${r.t}.${r.col}`, {
      table: r.t, name: r.col, type: `${r.type}${what(r.atttypid)}`, notNull, required: evaluate ? r.attnotnull || refusesNull.has(r.atttypid) : notNull,
      // Without evaluating: a default with NULL in it, outside its string literals, may give NULL (NULL::numeric(10,2),
      // (NULL::text)::a_domain, NULLIF(1, 1) as printed on 16.15) and counts as none, which fails safe.
      hasDefault: r.attidentity !== '' || r.attgenerated !== '' || (Boolean(def) && !/\bNULL/i.test(def.replace(/'(?:[^']|'')*'/g, "''"))),
      default: def, identity: r.attidentity, generated: r.attgenerated,
    });
  }
  const keys = new Map();
  const rules = new Map();
  for (const r of await q(`select n.nspname as s, k.conname, n.nspname || '.' || c.relname as t, k.contype, pg_get_constraintdef(k.oid) as def
    from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace where ${USER_SCHEMAS}`)) {
    // Only p, u, x are keys; c and f go to the summary. Postgres 18's NOT NULL rows (contype n) are read as attnotnull.
    const kind = { p: 'primary key', u: 'unique key', x: 'exclusion constraint', c: 'check rule', f: 'foreign key' }[r.contype];
    if (!kind) continue;
    // A key's index takes its name, unique in the schema; a check or foreign key is named only within its table.
    if ('pux'.includes(r.contype)) keys.set(`${r.s}.${r.conname}`, { table: r.t, kind, def: r.def });
    else rules.set(`${r.t}.${r.conname}`, { table: r.t, kind, def: r.def });
  }
  for (const r of await q(`select n.nspname || '.' || ic.relname as name, n.nspname || '.' || c.relname as t, pg_get_indexdef(i.indexrelid) as def, i.indisvalid
    from pg_index i join pg_class ic on ic.oid = i.indexrelid join pg_class c on c.oid = i.indrelid join pg_namespace n on n.oid = ic.relnamespace
    where i.indisunique and ${USER_SCHEMAS}
      and not exists (select 1 from pg_constraint k where k.conindid = i.indexrelid and k.conrelid = i.indrelid and k.contype in ('p', 'u', 'x'))`)) {
    // An invalid index (a partitioned index missing a partition's, a failed CONCURRENTLY) enforces nothing for ON CONFLICT.
    keys.set(r.name, { table: r.t, kind: 'unique index', def: `${r.def}${r.indisvalid ? '' : ' (not valid)'}` });
  }
  // A disabled trigger keeps its definition; marked, so main disabling one shows as a change. So is one that fires
  // only for replicas ('R': off in normal sessions) or always ('A').
  for (const r of await q(`select n.nspname || '.' || c.relname as t, g.tgname, pg_get_triggerdef(g.oid) || case g.tgenabled when 'D' then ' (disabled)' when 'R' then ' (replica only: off in normal sessions)' when 'A' then ' (always)' else '' end as def
    from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace where not g.tgisinternal and ${USER_SCHEMAS}`)) {
    rules.set(`${r.t}.${r.tgname}`, { table: r.t, kind: 'trigger', def: r.def });
  }
  const enums = new Map((await q(`select n.nspname || '.' || t.typname as name, array_agg(e.enumlabel::text order by e.enumsortorder) as labels
    from pg_enum e join pg_type t on t.oid = e.enumtypid join pg_namespace n on n.oid = t.typnamespace group by 1`)).map((r) => [r.name, r.labels]));
  // Functions by schema, name and argument types (how Postgres tells overloads apart); an aggregate's body is not printed.
  const functions = new Map((await q(`select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as sig,
      case when p.prokind in ('f', 'p') then pg_get_functiondef(p.oid) else '' end as def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where ${USER_SCHEMAS}
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')`)).map((r) => [r.sig, r.def]));
  // Extensions by name (their functions are left out above; their versions differ between servers): one Y has and
  // main drops takes every function of it with it.
  const extensions = (await q("select extname from pg_extension where extname <> 'plpgsql' order by 1")).map((r) => r.extname);
  return { version, serverVersion, rels, parents, columns, keys, rules, enums, functions, extensions };
}

/**
 * Whether each required column's default gives a value: evaluated, since
 * `NULL::numeric(10,2)`, `NULLIF(1, 1)` or a CASE can all give NULL. One that
 * gives NULL or fails is no default. Run only on a throwaway database
 * (the transaction is rolled back; a sequence may move).
 */
async function evaluateDefaults(client, catalog) {
  await client.query('begin');
  try {
    await client.query('set local search_path = pg_catalog');
    for (const c of catalog.columns.values()) {
      if (!c.required || !c.default || c.identity || c.generated) continue;
      await client.query('savepoint d');
      try { c.hasDefault = !(await client.query(`select (${c.default}) is null as n`)).rows[0].n; } catch { c.hasDefault = false; }
      await client.query('rollback to savepoint d');
    }
  } finally {
    await client.query('rollback');
  }
}

const describe = (c) => `${c.type}${c.required ? ' required' : ''}${c.default ? ` default ${c.default}` : ''}${c.identity ? ` identity ${c.identity}` : ''}${c.generated ? ' generated' : ''}`;
const columnState = (c) => `${c.type}|${c.required}|${c.default}|${c.identity}|${c.generated}`;
// The read-only check compares what the catalog declares (it evaluates nothing): NOT NULL, not what a check refuses.
const checkState = (c) => `${c.type}|${c.notNull}|${c.default}|${c.identity}|${c.generated}`;

/** Every object of a catalog, and each part of a column, with a text that changes when it does. */
function states(cat) {
  const out = new Map();
  for (const [t, kind] of cat.rels) out.set(`table ${t}`, `${kind}|${cat.parents.get(t) ?? ''}`);
  for (const [k, c] of cat.columns) {
    out.set(`column ${k}`, '');
    out.set(`column ${k} type`, c.type);
    out.set(`column ${k} required`, String(c.required));
    out.set(`column ${k} default`, `${c.default}|${c.identity}|${c.generated}`);
  }
  for (const [k, c] of cat.keys) out.set(`key ${k}`, `${c.kind}|${c.table}|${c.def}`);
  for (const [k, r] of cat.rules) if (r.kind === 'trigger') out.set(`trigger ${k}`, r.def);
  for (const [sig, def] of cat.functions) out.set(`function ${sig}`, def);
  for (const name of cat.extensions) out.set(`extension ${name}`, '');
  return out;
}

/**
 * Applies one tree to a new database on the server, reading the catalog after
 * every file (on a second connection) to learn which file last changed each
 * object. After each file the session is reset (DISCARD ALL), as production
 * runs each file in its own process (apply-migrations.yml: npm run
 * pilot:apply-<file>). The database is dropped before this returns.
 */
export async function applyTree(adminUrl, ref, repoRoot = REPO_ROOT) {
  const tree = treeDir(ref, repoRoot);
  const name = `goback_${crypto.randomBytes(6).toString('hex')}`;
  const password = crypto.randomBytes(18).toString('hex');
  const admin = client(adminUrl);
  let connected = false;
  const own = { adminUrl, name, admin, busy: undefined };
  live.add(own);
  // Checked and sent in one step, so a signal finds each of these not sent (and it never is) or in own.busy.
  const make = (sql) => {
    if (stopping) throw new Refusal(`stopped by ${stopping}`);
    own.busy = admin.query(sql);
    return own.busy;
  };
  try {
    await admin.connect();
    connected = true;
    // Each tree runs as its own role: no superuser, no CREATEDB or CREATEROLE, owner of its own database only (made
    // from template0), so a migration cannot run programs, read files, add extensions that are not trusted, make
    // roles, or reach another database; and nothing one tree makes is there for the other.
    await make(`create role ${name} login nosuperuser nocreatedb nocreaterole noreplication password '${password}'`);
    await make(`create database ${name} owner ${name} template template0`);
    const url = new URL(adminUrl);
    url.pathname = `/${name}`;
    // As query parameters, which pg reads after the user part, so a socket URL (no host part) works too.
    url.username = '';
    url.password = '';
    url.searchParams.set('user', name);
    url.searchParams.set('password', password);
    const migrations = client(url.toString());
    const reader = client(url.toString());
    await migrations.connect();
    await reader.connect();
    const lastFile = new Map();
    let before = new Map();
    let step = 0;
    let catalog;
    try {
      await applyFullSchema(migrations, {
        infraDir: path.join(tree.dir, 'infra/azure'),
        workflowPath: path.join(tree.dir, WORKFLOW),
        afterEach: async (file) => {
          await migrations.query('discard all');
          catalog = await readCatalog(reader, { evaluate: true });
          step += 1;
          const now = states(catalog);
          for (const [k, v] of now) if (before.get(k) !== v) lastFile.set(k, { file, step });
          for (const k of before.keys()) if (!now.has(k)) lastFile.set(k, { file, step });
          before = now;
        },
      });
      await evaluateDefaults(reader, catalog);
    } catch (e) {
      throw new Refusal(`${tree.label}: ${why(e).split('\n')[0]}`);
    } finally {
      await migrations.end().catch(() => {});
      await reader.end().catch(() => {});
    }
    return { label: tree.label, catalog, lastFile };
  } finally {
    // A client that never connected is never asked again: pg would leave that promise unsettled.
    // Once a signal has come, dropping is the handler's: two sessions dropping the same role get in each other's way.
    if (connected && !stopping) await (own.busy = dropOwn(admin, name));
    live.delete(own);
    if (connected) await admin.end().catch(() => {});
    tree.cleanup();
  }
}

/** A pg client whose lost connection is an error on its next query, never a crash. */
function client(connectionString, deadlines = {}) {
  const c = new pg.Client({ connectionString, connectionTimeoutMillis: 15000, ...deadlines });
  c.on('error', () => {});
  return c;
}

/** Drops a tree's database and role. */
async function dropOwn(admin, name) {
  await admin.query(`drop database if exists ${name} with (force)`).catch(() => {});
  await admin.query(`drop role if exists ${name}`).catch((e) => console.error(`could not drop role ${name}: ${e.message}`));
}

/**
 * Ends the server session pid. pg_terminate_backend says false both when its wait ran out and when the session was
 * already gone, so only the session's absence counts: its transaction is over before it leaves pg_stat_activity.
 */
async function endSession(admin, pid) {
  await admin.query('select pg_terminate_backend($1, 5000)', [pid]);
  for (let i = 0; i < 50; i += 1) {
    if (!(await admin.query('select from pg_stat_activity where pid = $1', [pid])).rowCount) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`its session (pid ${pid}) did not end`);
}

// What is made and not yet dropped, so a signal drops it too. busy is the last create or drop its own connection was
// sent: until the server has answered it, a drop from another connection can come too early and find nothing.
const live = new Set();
// The signal that is stopping the script: from then on nothing more is made, and only the handler drops.
let stopping;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    // A second signal does not cut the clean-up of the first one short.
    if (stopping) return;
    stopping = signal;
    // A copy: a tree the main flow leaves meanwhile, undropped, stays in it.
    for (const own of [...live]) {
      const answered = !own.busy || await Promise.race([own.busy.then(() => true, () => false), new Promise((r) => setTimeout(r, 5000, false))]);
      // The server gives up on a statement after 10 seconds; the client, if the server says nothing, after 12.
      const admin = client(own.adminUrl, { statement_timeout: 10000, query_timeout: 12000 });
      try {
        await admin.connect();
        // Still waiting (on a lock, say), or its connection lost: end that session, or its create could land after the drops.
        if (!answered) await endSession(admin, own.admin.processID);
        await admin.query(`drop database if exists ${own.name} with (force)`);
        await admin.query(`drop role if exists ${own.name}`);
      } catch (e) {
        console.error(`clean-up incomplete: the database and role ${own.name} may be left: ${why(e)}`);
      }
      admin.end().catch(() => {}); // not awaited: a server that says nothing would hold it
    }
    console.error(`refused: stopped by ${signal}`);
    process.exit(2);
  });
}

/** The stops and the summary for going back from main (newer) to Y (older). */
export function compare(y, main) {
  const Y = y.catalog;
  const M = main.catalog;
  const stops = [];
  const summary = [];
  // The file that left main's object (or the latest of its parts) as it ends; for what only Y has, Y's own file.
  const file = (...states) => {
    const seen = states.map((st) => main.lastFile.get(st)).filter(Boolean).sort((a, b) => b.step - a.step);
    return seen[0]?.file ?? `(not in main) ${y.lastFile.get(states[0])?.file} in Y`;
  };
  const both = (t) => M.rels.get(t) === Y.rels.get(t);
  for (const [t, kind] of [...Y.rels].sort()) {
    if (!M.rels.has(t)) stops.push({ id: `table:${t}`, table: t, rule: `${kind} dropped or renamed`, detail: 'Y has it; main does not', file: file(`table ${t}`) });
    else if (!both(t)) stops.push({ id: `table:${t}`, table: t, rule: `${kind} made a ${M.rels.get(t)}`, detail: `a ${kind} in Y; a ${M.rels.get(t)} in main`, file: file(`table ${t}`) });
    // A partition detached or moved: Y's inserts through the parent find no partition for those rows.
    else if ((Y.parents.get(t) ?? '') !== (M.parents.get(t) ?? '')) {
      stops.push({ id: `part:${t}`, table: t, rule: 'partition detached or moved', detail: `partition of ${Y.parents.get(t) ?? 'nothing'} in Y; of ${M.parents.get(t) ?? 'nothing'} in main`, file: file(`table ${t}`) });
    }
  }
  for (const [k, c] of [...Y.columns].sort()) {
    if (!both(c.table)) continue;
    const m = M.columns.get(k);
    if (!m) stops.push({ id: `col:${k}`, table: c.table, rule: 'column dropped or renamed', detail: `${c.name}: Y has it; main does not`, file: file(`column ${k}`) });
    else if (m.type !== c.type) stops.push({ id: `type:${k}`, table: c.table, rule: 'column type changed', detail: `${c.name}: ${c.type} in Y; ${m.type} in main`, file: file(`column ${k} type`) });
    // A column main makes generated, or GENERATED ALWAYS AS IDENTITY, refuses the values Y writes to it.
    else if ((m.generated && !c.generated) || (m.identity === 'a' && c.identity !== 'a')) {
      stops.push({ id: `gen:${k}`, table: c.table, rule: 'column made generated', detail: `${c.name}: ${describe(c)} in Y; ${describe(m)} in main, which refuses a value written to it`, file: file(`column ${k} default`) });
    // NOT NULL and the default on a column Y has: for a person (PR c's list), never a stop.
    } else if (columnState(m) !== columnState(c)) summary.push(`${c.table}: column ${c.name}: ${describe(c)} in Y; ${describe(m)} in main (${file(`column ${k} required`, `column ${k} default`)})`);
  }
  for (const [k, c] of [...M.columns].sort()) {
    if (Y.rels.get(c.table) !== 'table' || !both(c.table) || Y.columns.has(k) || !c.required || c.hasDefault) continue;
    stops.push({ id: `req:${k}`, table: c.table, rule: 'required column Y does not write', detail: `${c.name}: required with no default in main; Y has no such column, so its inserts fail`, file: file(`column ${k}`, `column ${k} required`, `column ${k} default`) });
  }
  for (const [k, c] of [...Y.keys].sort()) {
    if (!both(c.table)) continue;
    const m = M.keys.get(k);
    if (!m) stops.push({ id: `key:${k}`, table: c.table, rule: `${c.kind} dropped or renamed`, detail: `${k}: ${c.def} in Y; main has no key of that name`, file: file(`key ${k}`) });
    else if (m.kind !== c.kind || m.table !== c.table || m.def !== c.def) {
      stops.push({ id: `keydef:${k}`, table: c.table, rule: `${c.kind} changed under the same name`, detail: `${k}: ${c.kind} ${c.def} on ${c.table} in Y; ${m.kind} ${m.def} on ${m.table} in main`, file: file(`key ${k}`) });
    }
  }
  // A function Y calls, or a trigger Y's writes rely on, that main dropped or renamed: Y's statements fail or lose a rule.
  for (const [sig, def] of [...Y.functions].sort()) {
    if (!M.functions.has(sig)) stops.push({ id: `function:${sig}`, table: sig.slice(0, sig.indexOf('.')), rule: 'function dropped, renamed or its arguments changed', detail: `${sig}: Y has it; main has no function of that name and arguments`, file: file(`function ${sig}`) });
    else if (M.functions.get(sig) !== def) summary.push(`function ${sig} changed: its body or settings differ in main (${file(`function ${sig}`)})`);
  }
  for (const name of Y.extensions) {
    if (!M.extensions.includes(name)) stops.push({ id: `extension:${name}`, table: name, rule: 'extension dropped', detail: `${name}: Y has it; main does not, so every function of it is gone`, file: file(`extension ${name}`) });
  }
  for (const [k, r] of [...Y.rules].sort()) {
    if (r.kind !== 'trigger' || !both(r.table) || M.rules.get(k)?.kind === 'trigger') continue;
    stops.push({ id: `trigger:${k}`, table: r.table, rule: 'trigger dropped or renamed', detail: `${k.slice(r.table.length + 1)}: Y has it; main has no trigger of that name on ${r.table}`, file: file(`trigger ${k}`) });
  }
  for (const [k, r] of [...M.rules].sort()) {
    if (!Y.rels.has(r.table)) continue;
    const name = k.slice(r.table.length + 1);
    const old = Y.rules.get(k);
    if (!old) summary.push(`${r.table}: ${r.kind} ${name} added in main: ${r.def}`);
    else if (old.def !== r.def) summary.push(`${r.table}: ${r.kind} ${name} changed: ${old.def} in Y; ${r.def} in main`);
  }
  for (const [name, labels] of [...Y.enums].sort()) {
    const lost = labels.filter((l) => M.enums.has(name) && !M.enums.get(name).includes(l));
    if (lost.length) summary.push(`${name}: enum values Y has and main has not: ${lost.join(', ')}`);
  }
  return { stops, summary };
}

/** Y's compared catalog, written so a database can be checked against it later without applying anything. */
export function catalogFile(y) {
  return {
    // 3: functions and triggers added (OVERWATCH 7749423188 on #2805); --check refuses format 2.
    format: 3,
    ref: y.label,
    version: y.catalog.version,
    serverVersion: y.catalog.serverVersion,
    rels: [...y.catalog.rels],
    parents: [...y.catalog.parents],
    columns: [...y.catalog.columns],
    keys: [...y.catalog.keys],
    functions: [...y.catalog.functions],
    extensions: [...y.catalog.extensions],
    triggers: [...y.catalog.rules].filter(([, r]) => r.kind === 'trigger'),
    files: [...y.lastFile],
  };
}

/**
 * A live database against Y's file: everything Y has that the database lacks
 * or has differently is a stop, and so is a column the database has, on a
 * table Y has, that is NOT NULL with no default and not in Y (Y's inserts
 * fail). The database's other extras go to the summary. The same engine only
 * (definitions print differently across major versions).
 */
export function checkAgainst(saved, cat) {
  if (saved.format !== 3) throw new Refusal('the file is not one this script writes (format 3): save it again');
  if (saved.version !== cat.version) throw new Refusal(`the file was made on Postgres ${saved.version} and the database is ${cat.version}: compare one engine with itself`);
  const files = new Map(saved.files);
  const made = (state) => `${files.get(state)?.file ?? 'unknown'} in Y (${saved.ref})`;
  const parents = new Map(saved.parents);
  const rels = new Map(saved.rels);
  const columns = new Map(saved.columns);
  const keys = new Map(saved.keys);
  const stops = [];
  const summary = [];
  for (const [t, kind] of saved.rels) {
    if (cat.rels.get(t) !== kind) stops.push({ id: `table:${t}`, table: t, rule: `${kind} missing or not a ${kind}`, detail: `the database has ${cat.rels.get(t) ?? 'nothing'} of that name`, file: made(`table ${t}`) });
    else if ((parents.get(t) ?? '') !== (cat.parents.get(t) ?? '')) stops.push({ id: `part:${t}`, table: t, rule: 'partition differs', detail: `partition of ${parents.get(t) ?? 'nothing'} in Y; of ${cat.parents.get(t) ?? 'nothing'} in the database`, file: made(`table ${t}`) });
  }
  for (const [k, c] of saved.columns) {
    if (cat.rels.get(c.table) !== rels.get(c.table)) continue;
    const m = cat.columns.get(k);
    if (!m) stops.push({ id: `col:${k}`, table: c.table, rule: 'column missing', detail: `${c.name}: Y has it; the database does not`, file: made(`column ${k}`) });
    else if (checkState(m) !== checkState(c)) stops.push({ id: `coldef:${k}`, table: c.table, rule: 'column differs', detail: `${c.name}: ${describe(c)} in Y; ${describe(m)} in the database`, file: made(`column ${k}`) });
  }
  for (const [k, c] of saved.keys) {
    const m = cat.keys.get(k);
    if (!m) stops.push({ id: `key:${k}`, table: c.table, rule: `${c.kind} missing`, detail: `${k}: ${c.def} in Y; the database has no key of that name`, file: made(`key ${k}`) });
    else if (m.kind !== c.kind || m.table !== c.table || m.def !== c.def) stops.push({ id: `keydef:${k}`, table: c.table, rule: `${c.kind} differs`, detail: `${k}: ${c.def} in Y; ${m.kind} ${m.def} in the database`, file: made(`key ${k}`) });
  }
  // A function or trigger Y relies on that the database lacks: Y's statements fail or lose a rule (7749423188, Q6).
  for (const [sig, def] of saved.functions) {
    if (!cat.functions.has(sig)) stops.push({ id: `function:${sig}`, table: sig.slice(0, sig.indexOf('.')), rule: 'function missing', detail: `${sig}: Y has it; the database has no function of that name and arguments`, file: made(`function ${sig}`) });
    else if (cat.functions.get(sig) !== def) summary.push(`function ${sig} differs: its body or settings in the database are not Y's (${made(`function ${sig}`)})`);
  }
  for (const name of saved.extensions) {
    if (!cat.extensions.includes(name)) stops.push({ id: `extension:${name}`, table: name, rule: 'extension missing', detail: `${name}: Y has it; the database does not`, file: made(`extension ${name}`) });
  }
  for (const [k, r] of saved.triggers) {
    if (cat.rels.get(r.table) !== rels.get(r.table)) continue;
    const m = cat.rules.get(k);
    if (m?.kind !== 'trigger') stops.push({ id: `trigger:${k}`, table: r.table, rule: 'trigger missing', detail: `${k.slice(r.table.length + 1)}: Y has it; the database has no trigger of that name on ${r.table}`, file: made(`trigger ${k}`) });
    else if (m.def !== r.def) summary.push(`${r.table}: trigger ${k.slice(r.table.length + 1)} differs: ${r.def} in Y; ${m.def} in the database`);
  }
  for (const [t, kind] of cat.rels) if (!rels.has(t)) summary.push(`${t}: a ${kind} the database has and Y has not`);
  for (const [k, c] of cat.columns) {
    if (!rels.has(c.table) || cat.rels.get(c.table) !== rels.get(c.table) || columns.has(k)) continue;
    if (rels.get(c.table) === 'table' && c.notNull && !c.hasDefault) {
      stops.push({ id: `req:${k}`, table: c.table, rule: 'required column Y does not write', detail: `${c.name}: NOT NULL with no default in the database; Y has no such column, so its inserts fail`, file: 'none: the database only' });
    } else summary.push(`${c.table}: column ${c.name} the database has and Y has not: ${describe(c)}`);
  }
  for (const [k, c] of cat.keys) if (!keys.has(k)) summary.push(`${c.table}: ${c.kind} ${k} the database has and Y has not: ${c.def}`);
  return { stops, summary };
}

/** Reads a database's catalog inside a read-only transaction, so nothing can be written to it. */
export async function readOnly(url) {
  const c = client(url);
  await c.connect();
  try {
    return await readCatalog(c);
  } finally {
    await c.end().catch(() => {});
  }
}

export function formatResult(y, main, { stops, summary }) {
  const lines = [`go back from ${main} to ${y}: ${stops.length} stop(s)`];
  stops.forEach((s, i) => lines.push(`   STOP ${i + 1}: table ${s.table}: ${s.rule}: ${s.detail}. File: ${s.file}.`));
  summary.forEach((s) => lines.push(`   for a person: ${s}`));
  return lines.join('\n');
}

/** Where pg itself will connect (its own parse of the URL and the environment): only this machine. */
function isLocal(adminUrl) {
  let host;
  try { host = new pg.Client({ connectionString: adminUrl }).host; } catch { return false; }
  return typeof host === 'string' && (['localhost', '127.0.0.1', '::1'].includes(host) || host.startsWith('/'));
}

const USAGE = `usage: schema-catalog-compare.mjs
  --pg <admin url> (--older <Y> --newer <main> [--save-older <file>] | --replay <newest> <older> ...) [--json]
  --check <file> --db <url> [--json]   (reads the database only, in a read-only transaction)`;

/** Why something failed, never empty: an AggregateError (every address of a host refused) has an empty message. */
const why = (e) => e?.message || (Array.isArray(e?.errors) ? e.errors.map((x) => x?.message || String(x)).filter(Boolean).join('; ') : '') || String(e) || 'unknown error';

function report(results, json, refused) {
  const total = results.reduce((n, r) => n + r.stops.length, 0);
  if (json) console.log(JSON.stringify(refused ? { refused, results } : { results }));
  if (refused !== undefined) { console.error(`refused: ${refused}`); return 2; }
  if (!json) console.log(`${results.length} go-back(s), ${total} stop(s).`);
  return total ? 1 : 0;
}

export async function main(argv) {
  const json = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  const at = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  if (at('--check')) {
    if (!at('--db')) return report([], json, USAGE);
    try {
      const saved = JSON.parse(fs.readFileSync(at('--check'), 'utf8'));
      const cat = await readOnly(at('--db'));
      const result = checkAgainst(saved, cat);
      if (!json) console.log(formatResult(saved.ref, 'the database', result));
      const serverVersions = { file: saved.serverVersion ?? 'not recorded', database: cat.serverVersion };
      return report([{ older: saved.ref, newer: 'the database', serverVersions, ...result }], json);
    } catch (e) {
      return report([], json, why(e));
    }
  }
  const adminUrl = at('--pg') ?? process.env.GOBACK_PG_URL;
  let pairs;
  if (args.includes('--replay')) {
    const rest = args.slice(args.indexOf('--replay') + 1);
    const end = rest.findIndex((a) => a.startsWith('--'));
    const list = end < 0 ? rest : rest.slice(0, end);
    pairs = list.slice(1).map((older, i) => [list[i], older]);
  } else if (at('--older') && at('--newer')) pairs = [[at('--newer'), at('--older')]];
  if (!adminUrl || !pairs?.length) return report([], json, USAGE);
  if (!isLocal(adminUrl)) return report([], json, 'the Postgres must be on this machine (a throwaway server), never a shared or live one');
  const applied = new Map();
  const tree = async (ref) => { if (!applied.has(ref)) applied.set(ref, await applyTree(adminUrl, ref)); return applied.get(ref); };
  const results = [];
  try {
    for (const [newer, older] of pairs) {
      const main = await tree(newer);
      const y = await tree(older);
      const result = compare(y, main);
      results.push({ older, newer, ...result });
      if (!json) console.log(formatResult(older, newer, result));
      if (at('--save-older')) fs.writeFileSync(at('--save-older'), JSON.stringify(catalogFile(y)));
      // Keep only what the next pair reads.
      for (const k of applied.keys()) if (k !== older) applied.delete(k);
    }
  } catch (e) {
    return report(results, json, why(e));
  }
  return report(results, json);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Refused unless main says otherwise: a run that ends without a result (a promise left unsettled) is never "no stop".
  process.exitCode = 2;
  process.on('exit', (code) => { if (code === 2 && !settled) console.error('refused: stopped without a result'); });
  let settled = false;
  main(process.argv.slice(2)).finally(() => { settled = true; }).then((code) => { process.exitCode = code; }, (e) => { console.error(e); process.exitCode = 2; });
}
