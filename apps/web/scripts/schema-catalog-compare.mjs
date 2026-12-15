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
//   - a table, column, primary key, unique or exclusion constraint, or unique
//     index that Y ends with and main dropped or renamed;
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
// or changed, triggers added, enum values main lacks, and NOT NULL or default
// changed on a column Y has.
//
// REFUSALS (exit 2): a tree whose order cannot be read, a file that fails to
// apply, a Postgres that is not on this machine. Never a fallback to name
// order (migration-apply-order.mjs and lib/full-schema.mjs refuse those).
//
// Nothing here reaches Azure or a live database: it only makes and drops its
// own databases on the server it is given.
//
// Usage:
//   node scripts/schema-catalog-compare.mjs --pg <admin url> --older <Y> --newer <main> [--json]
//   node scripts/schema-catalog-compare.mjs --pg <admin url> --replay <newest> <older> ... [--json]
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

/** Where a database stands: tables, columns, keys and the summary rules, each with a state to compare. */
export async function readCatalog(client) {
  const tables = new Set((await client.query(`select n.nspname || '.' || c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p') and ${USER_SCHEMAS}`)).rows.map((r) => r.t));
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
    where c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped and ${USER_SCHEMAS}`)).rows) {
    const dom = domains.get(r.atttypid);
    const required = r.attnotnull || domainNotNull(r.atttypid);
    const hasDefault = r.attidentity !== '' || r.attgenerated !== ''
      || (r.atthasdef ? !NULL_DEFAULT.test(r.def.trim()) : Boolean(dom?.typdefault && !NULL_DEFAULT.test(dom.typdefault.trim())));
    columns.set(`${r.t}.${r.col}`, { table: r.t, name: r.col, type: r.type, required, hasDefault });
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
  return { tables, columns, keys, rules, enums };
}

/** Every object of a catalog with a text that changes when the object does. */
function states(cat) {
  const out = new Map();
  for (const t of cat.tables) out.set(`table ${t}`, '');
  for (const [k, c] of cat.columns) out.set(`column ${k}`, `${c.type}|${c.required}|${c.hasDefault}`);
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
  for (const t of [...Y.tables].sort()) {
    if (!M.tables.has(t)) stops.push({ id: `table:${t}`, table: t, rule: 'table dropped or renamed', detail: 'Y has it; main does not', file: file(`table ${t}`) });
  }
  for (const [k, c] of [...Y.columns].sort()) {
    if (!M.tables.has(c.table)) continue;
    const m = M.columns.get(k);
    if (!m) stops.push({ id: `col:${k}`, table: c.table, rule: 'column dropped or renamed', detail: `${c.name}: Y has it; main does not`, file: file(`column ${k}`) });
    else if (m.type !== c.type) stops.push({ id: `type:${k}`, table: c.table, rule: 'column type changed', detail: `${c.name}: ${c.type} in Y; ${m.type} in main`, file: file(`column ${k}`) });
    else if (m.required !== c.required || m.hasDefault !== c.hasDefault) {
      summary.push(`${c.table}: column ${c.name}: ${c.required ? 'required' : 'optional'}${c.hasDefault ? ' with a default' : ''} in Y; ${m.required ? 'required' : 'optional'}${m.hasDefault ? ' with a default' : ''} in main (${file(`column ${k}`)})`);
    }
  }
  for (const [k, c] of [...M.columns].sort()) {
    if (!Y.tables.has(c.table) || Y.columns.has(k) || !c.required || c.hasDefault) continue;
    stops.push({ id: `req:${k}`, table: c.table, rule: 'required column Y does not write', detail: `${c.name}: required with no default in main; Y has no such column, so its inserts fail`, file: file(`column ${k}`) });
  }
  for (const [k, c] of [...Y.keys].sort()) {
    if (!M.tables.has(c.table)) continue;
    const m = M.keys.get(k);
    if (!m) stops.push({ id: `key:${k}`, table: c.table, rule: `${c.kind} dropped or renamed`, detail: `${k}: ${c.def} in Y; main has no key of that name`, file: file(`key ${k}`) });
    else if (m.kind !== c.kind || m.table !== c.table || m.def !== c.def) {
      stops.push({ id: `keydef:${k}`, table: c.table, rule: `${c.kind} changed under the same name`, detail: `${k}: ${c.kind} ${c.def} on ${c.table} in Y; ${m.kind} ${m.def} on ${m.table} in main`, file: file(`key ${k}`) });
    }
  }
  for (const [k, r] of [...M.rules].sort()) {
    if (!Y.tables.has(r.table)) continue;
    const old = Y.rules.get(k);
    if (!old) summary.push(`${r.table}: ${r.kind} added in main: ${r.def}`);
    else if (old.def !== r.def) summary.push(`${r.table}: ${r.kind} changed: ${old.def} in Y; ${r.def} in main`);
  }
  for (const [name, labels] of [...Y.enums].sort()) {
    const lost = labels.filter((l) => M.enums.has(name) && !M.enums.get(name).includes(l));
    if (lost.length) summary.push(`${name}: enum values Y has and main has not: ${lost.join(', ')}`);
  }
  return { stops, summary };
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

export async function main(argv) {
  const json = argv.includes('--json');
  const args = argv.filter((a) => a !== '--json');
  const at = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const adminUrl = at('--pg') ?? process.env.GOBACK_PG_URL;
  let pairs;
  if (args.includes('--replay')) {
    const list = args.slice(args.indexOf('--replay') + 1).filter((a) => !a.startsWith('--') && a !== adminUrl);
    pairs = list.slice(1).map((older, i) => [list[i], older]);
  } else if (at('--older') && at('--newer')) pairs = [[at('--newer'), at('--older')]];
  if (!adminUrl || !pairs?.length) {
    console.error('usage: schema-catalog-compare.mjs --pg <admin url> (--older <Y> --newer <main> | --replay <newest> <older> ...) [--json]');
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
      // Keep only what the next pair reads.
      for (const k of applied.keys()) if (k !== older) applied.delete(k);
    }
  } catch (e) {
    if (json) console.log(JSON.stringify({ refused: e.message, results }));
    console.error(`refused: ${e.message}`);
    return 2;
  }
  const total = results.reduce((n, r) => n + r.stops.length, 0);
  if (json) console.log(JSON.stringify({ results }));
  else console.log(`${results.length} go-back(s), ${total} stop(s).`);
  return total ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e); process.exitCode = 2; });
}
