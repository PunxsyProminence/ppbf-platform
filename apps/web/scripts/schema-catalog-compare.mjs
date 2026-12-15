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
//     out and fail. Identity and generated columns fill themselves.
// Each stop names the table, the rule and the file that did it: the last file
// of main after which that object took the state main ends with (read from
// the catalog after every file); for what only Y has, Y's file.
//
// THE SUMMARY (for a person; never a stop): check and foreign-key rules added
// or changed, triggers added, enum values main lacks, and NOT NULL, the
// default, identity or generated changed on a column Y has.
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
// generated, keys) to a file; --check reads a database's catalog in a
// read-only transaction and stops on anything Y has that it lacks or has
// differently. A file made on one Postgres major version is never compared
// with another: definitions print differently across them.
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
export function treeDir(ref, repoRoot = REPO_ROOT) {
  if (fs.existsSync(ref) && fs.statSync(ref).isDirectory()) return { dir: ref, label: ref, cleanup: () => {} };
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
  return { dir, label: ref, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const NULL_DEFAULT = /^NULL(::[\w\s."[\]()]+)?$/i;

const REL_KIND = { r: 'table', p: 'table', v: 'view', m: 'view' };

/**
 * Where a database stands: its tables and views, their columns, the keys, and
 * the summary rules, each with a state to compare. Only reads.
 */
export async function readCatalog(client) {
  const version = Math.floor(Number((await client.query("select current_setting('server_version_num') as v")).rows[0].v) / 10000);
  const rels = new Map((await client.query(`select n.nspname || '.' || c.relname as t, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p', 'v', 'm') and ${USER_SCHEMAS}`)).rows.map((r) => [r.t, REL_KIND[r.relkind]]));
  // Domains: NOT NULL anywhere along the chain refuses NULL at insert; the default is the domain's own (DefineDomain
  // copies its base's default when it is made).
  const domains = new Map((await client.query(`select t.oid, t.typbasetype, t.typnotnull, t.typdefault from pg_type t where t.typtype = 'd'`))
    .rows.map((r) => [r.oid, r]));
  const domainNotNull = (oid) => { for (let d = domains.get(oid), k = 0; d && k < 64; d = domains.get(d.typbasetype), k += 1) if (d.typnotnull) return true; return false; };
  const columns = new Map();
  for (const r of (await client.query(`select n.nspname || '.' || c.relname as t, a.attname as col, format_type(a.atttypid, a.atttypmod) as type,
      a.attnotnull, a.atthasdef, a.attidentity, a.attgenerated, a.atttypid, pg_get_expr(d.adbin, d.adrelid) as def
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where c.relkind in ('r', 'p', 'v', 'm') and a.attnum > 0 and not a.attisdropped and ${USER_SCHEMAS}`)).rows) {
    const dom = domains.get(r.atttypid);
    const required = r.attnotnull || domainNotNull(r.atttypid);
    // The default an insert that leaves the column out gets: the column's own, else its domain's.
    const def = r.atthasdef ? r.def : dom?.typdefault ?? null;
    const hasDefault = r.attidentity !== '' || r.attgenerated !== '' || Boolean(def && !NULL_DEFAULT.test(def.trim()));
    columns.set(`${r.t}.${r.col}`, {
      table: r.t, name: r.col, type: r.type, required, hasDefault, default: def, identity: r.attidentity, generated: r.attgenerated,
    });
  }
  const keys = new Map();
  const rules = new Map();
  for (const r of (await client.query(`select n.nspname as s, k.conname, n.nspname || '.' || c.relname as t, k.contype, pg_get_constraintdef(k.oid) as def
    from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace where ${USER_SCHEMAS}`)).rows) {
    const kind = { p: 'primary key', u: 'unique key', x: 'exclusion constraint', c: 'check rule', f: 'foreign key' }[r.contype];
    if (!kind) continue;
    // A key's index takes its name, unique in the schema; a check or foreign key is named only within its table.
    if ('pux'.includes(r.contype)) keys.set(`${r.s}.${r.conname}`, { table: r.t, kind, def: r.def });
    else rules.set(`${r.t}.${r.conname}`, { table: r.t, kind, def: r.def });
  }
  for (const r of (await client.query(`select n.nspname || '.' || ic.relname as name, n.nspname || '.' || c.relname as t, pg_get_indexdef(i.indexrelid) as def
    from pg_index i join pg_class ic on ic.oid = i.indexrelid join pg_class c on c.oid = i.indrelid join pg_namespace n on n.oid = ic.relnamespace
    where i.indisunique and ${USER_SCHEMAS}
      and not exists (select 1 from pg_constraint k where k.conindid = i.indexrelid and k.conrelid = i.indrelid and k.contype in ('p', 'u', 'x'))`)).rows) {
    keys.set(r.name, { table: r.t, kind: 'unique index', def: r.def });
  }
  for (const r of (await client.query(`select n.nspname || '.' || c.relname as t, g.tgname, pg_get_triggerdef(g.oid) as def
    from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace where not g.tgisinternal and ${USER_SCHEMAS}`)).rows) {
    rules.set(`${r.t}.${r.tgname}`, { table: r.t, kind: 'trigger', def: r.def });
  }
  const enums = new Map((await client.query(`select n.nspname || '.' || t.typname as name, array_agg(e.enumlabel::text order by e.enumsortorder) as labels
    from pg_enum e join pg_type t on t.oid = e.enumtypid join pg_namespace n on n.oid = t.typnamespace group by 1`)).rows.map((r) => [r.name, r.labels]));
  return { version, rels, columns, keys, rules, enums };
}

const COLUMN_FIELDS = ['type', 'required', 'default', 'identity', 'generated'];
const columnState = (c) => COLUMN_FIELDS.map((f) => `${f}=${c[f]}`).join('|');
const describe = (c) => `${c.type}${c.required ? ' required' : ''}${c.default ? ` default ${c.default}` : ''}${c.identity ? ` identity ${c.identity}` : ''}${c.generated ? ' generated' : ''}`;

/** Every object of a catalog with a text that changes when the object does. */
function states(cat) {
  const out = new Map();
  for (const [t, kind] of cat.rels) out.set(`table ${t}`, kind);
  for (const [k, c] of cat.columns) out.set(`column ${k}`, columnState(c));
  for (const [k, c] of cat.keys) out.set(`key ${k}`, `${c.kind}|${c.table}|${c.def}`);
  return out;
}

/**
 * Applies one tree to a new database on the server, reading the catalog after
 * every file to learn which file last changed each object. The database is
 * dropped before this returns.
 */
export async function applyTree(adminUrl, ref, repoRoot = REPO_ROOT) {
  const tree = treeDir(ref, repoRoot);
  const db = `goback_${crypto.randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`create database ${db}`);
    const url = new URL(adminUrl);
    url.pathname = `/${db}`;
    const client = new pg.Client({ connectionString: url.toString() });
    await client.connect();
    const lastFile = new Map();
    let before = new Map();
    let catalog;
    try {
      await applyFullSchema(client, {
        infraDir: path.join(tree.dir, 'infra/azure'),
        workflowPath: path.join(tree.dir, WORKFLOW),
        afterEach: async (file) => {
          catalog = await readCatalog(client);
          const now = states(catalog);
          for (const [k, v] of now) if (before.get(k) !== v) lastFile.set(k, file);
          for (const k of before.keys()) if (!now.has(k)) lastFile.set(k, file);
          before = now;
        },
      });
    } catch (e) {
      throw new Refusal(`${tree.label}: ${e.message.split('\n')[0]}`);
    } finally {
      await client.end();
    }
    return { label: tree.label, catalog, lastFile };
  } finally {
    await admin.query(`drop database if exists ${db} with (force)`).catch(() => {});
    await admin.end();
    tree.cleanup();
  }
}

/** The stops and the summary for going back from main (newer) to Y (older). */
export function compare(y, main) {
  const Y = y.catalog;
  const M = main.catalog;
  const stops = [];
  const summary = [];
  // The file that left main's object as it ends; for what only Y has, Y's own file.
  const file = (state) => main.lastFile.get(state) ?? `(not in main) ${y.lastFile.get(state)} in Y`;
  const both = (t) => M.rels.get(t) === Y.rels.get(t);
  for (const [t, kind] of [...Y.rels].sort()) {
    if (!M.rels.has(t)) stops.push({ id: `table:${t}`, table: t, rule: `${kind} dropped or renamed`, detail: 'Y has it; main does not', file: file(`table ${t}`) });
    else if (!both(t)) stops.push({ id: `table:${t}`, table: t, rule: `${kind} made a ${M.rels.get(t)}`, detail: `a ${kind} in Y; a ${M.rels.get(t)} in main`, file: file(`table ${t}`) });
  }
  for (const [k, c] of [...Y.columns].sort()) {
    if (!both(c.table)) continue;
    const m = M.columns.get(k);
    if (!m) stops.push({ id: `col:${k}`, table: c.table, rule: 'column dropped or renamed', detail: `${c.name}: Y has it; main does not`, file: file(`column ${k}`) });
    else if (m.type !== c.type) stops.push({ id: `type:${k}`, table: c.table, rule: 'column type changed', detail: `${c.name}: ${c.type} in Y; ${m.type} in main`, file: file(`column ${k}`) });
    // NOT NULL, the default, identity and generated on a column Y has: for a person (PR c's list), never a stop.
    else if (columnState(m) !== columnState(c)) summary.push(`${c.table}: column ${c.name}: ${describe(c)} in Y; ${describe(m)} in main (${file(`column ${k}`)})`);
  }
  for (const [k, c] of [...M.columns].sort()) {
    if (Y.rels.get(c.table) !== 'table' || !both(c.table) || Y.columns.has(k) || !c.required || c.hasDefault) continue;
    stops.push({ id: `req:${k}`, table: c.table, rule: 'required column Y does not write', detail: `${c.name}: required with no default in main; Y has no such column, so its inserts fail`, file: file(`column ${k}`) });
  }
  for (const [k, c] of [...Y.keys].sort()) {
    if (!both(c.table)) continue;
    const m = M.keys.get(k);
    if (!m) stops.push({ id: `key:${k}`, table: c.table, rule: `${c.kind} dropped or renamed`, detail: `${k}: ${c.def} in Y; main has no key of that name`, file: file(`key ${k}`) });
    else if (m.kind !== c.kind || m.table !== c.table || m.def !== c.def) {
      stops.push({ id: `keydef:${k}`, table: c.table, rule: `${c.kind} changed under the same name`, detail: `${k}: ${c.kind} ${c.def} on ${c.table} in Y; ${m.kind} ${m.def} on ${m.table} in main`, file: file(`key ${k}`) });
    }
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
    ref: y.label,
    version: y.catalog.version,
    rels: [...y.catalog.rels],
    columns: [...y.catalog.columns],
    keys: [...y.catalog.keys],
    files: [...y.lastFile],
  };
}

/**
 * A live database against Y's file: everything Y has that the database lacks
 * or has differently is a stop. What the database has beyond Y is not. The
 * same engine only (definitions print differently across major versions).
 */
export function checkAgainst(saved, cat) {
  if (saved.version !== cat.version) throw new Refusal(`the file was made on Postgres ${saved.version} and the database is ${cat.version}: compare one engine with itself`);
  const files = new Map(saved.files);
  const made = (state) => `${files.get(state) ?? 'unknown'} in Y (${saved.ref})`;
  const stops = [];
  for (const [t, kind] of saved.rels) {
    if (cat.rels.get(t) !== kind) stops.push({ id: `table:${t}`, table: t, rule: `${kind} missing or not a ${kind}`, detail: `the database has ${cat.rels.get(t) ?? 'nothing'} of that name`, file: made(`table ${t}`) });
  }
  for (const [k, c] of saved.columns) {
    if (cat.rels.get(c.table) !== new Map(saved.rels).get(c.table)) continue;
    const m = cat.columns.get(k);
    if (!m) stops.push({ id: `col:${k}`, table: c.table, rule: 'column missing', detail: `${c.name}: Y has it; the database does not`, file: made(`column ${k}`) });
    else if (columnState(m) !== columnState(c)) stops.push({ id: `coldef:${k}`, table: c.table, rule: 'column differs', detail: `${c.name}: ${describe(c)} in Y; ${describe(m)} in the database`, file: made(`column ${k}`) });
  }
  for (const [k, c] of saved.keys) {
    const m = cat.keys.get(k);
    if (!m) stops.push({ id: `key:${k}`, table: c.table, rule: `${c.kind} missing`, detail: `${k}: ${c.def} in Y; the database has no key of that name`, file: made(`key ${k}`) });
    else if (m.kind !== c.kind || m.table !== c.table || m.def !== c.def) stops.push({ id: `keydef:${k}`, table: c.table, rule: `${c.kind} differs`, detail: `${k}: ${c.def} in Y; ${m.kind} ${m.def} in the database`, file: made(`key ${k}`) });
  }
  return { stops, summary: [] };
}

/** Reads a database's catalog inside a read-only transaction, so nothing can be written to it. */
export async function readOnly(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('begin transaction isolation level repeatable read read only');
    const cat = await readCatalog(client);
    await client.query('rollback');
    return cat;
  } finally {
    await client.end();
  }
}

export function formatResult(y, main, { stops, summary }) {
  const lines = [`go back from ${main} to ${y}: ${stops.length} stop(s)`];
  stops.forEach((s, i) => lines.push(`   STOP ${i + 1}: table ${s.table}: ${s.rule}: ${s.detail}. File: ${s.file}.`));
  summary.forEach((s) => lines.push(`   for a person: ${s}`));
  return lines.join('\n');
}

function isLocal(adminUrl) {
  let url;
  try { url = new URL(adminUrl); } catch { return false; }
  const host = url.searchParams.get('host') ?? url.hostname;
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host) || host.startsWith('/');
}

const USAGE = `usage: schema-catalog-compare.mjs
  --pg <admin url> (--older <Y> --newer <main> [--save-older <file>] | --replay <newest> <older> ...) [--json]
  --check <file> --db <url> [--json]   (reads the database only, in a read-only transaction)`;

function report(results, json, refused) {
  const total = results.reduce((n, r) => n + r.stops.length, 0);
  if (json) console.log(JSON.stringify(refused ? { refused, results } : { results }));
  if (refused) { console.error(`refused: ${refused}`); return 2; }
  if (!json) console.log(`${results.length} go-back(s), ${total} stop(s).`);
  return total ? 1 : 0;
}

export async function main(argv) {
  const json = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  const at = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  if (at('--check')) {
    if (!at('--db')) { console.error(USAGE); return 2; }
    try {
      const saved = JSON.parse(fs.readFileSync(at('--check'), 'utf8'));
      const result = checkAgainst(saved, await readOnly(at('--db')));
      if (!json) console.log(formatResult(saved.ref, 'the database', result));
      return report([{ older: saved.ref, newer: 'the database', ...result }], json);
    } catch (e) {
      return report([], json, e.message);
    }
  }
  const adminUrl = at('--pg') ?? process.env.GOBACK_PG_URL;
  let pairs;
  if (args.includes('--replay')) {
    const list = args.slice(args.indexOf('--replay') + 1).filter((a) => !a.startsWith('--') && a !== adminUrl);
    pairs = list.slice(1).map((older, i) => [list[i], older]);
  } else if (at('--older') && at('--newer')) pairs = [[at('--newer'), at('--older')]];
  if (!adminUrl || !pairs?.length) {
    console.error(USAGE);
    return 2;
  }
  if (!isLocal(adminUrl)) {
    console.error('refused: the Postgres must be on this machine (a throwaway server), never a shared or live one');
    return 2;
  }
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
    return report(results, json, e.message);
  }
  return report(results, json);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e); process.exitCode = 2; });
}
