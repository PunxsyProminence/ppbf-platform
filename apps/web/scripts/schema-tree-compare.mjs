#!/usr/bin/env node
/**
 * Compare where two migration trees END UP: an older release's (Y) and main's.
 *
 * Lane GOBACK-1, PR b ("OVERWATCH: GO for the rest", #2799, 2026-12-14). A go-back
 * runs Y's code against a database that main's migrations shaped. Y's code
 * fails when it leans on a column or key that main took away or changed, and
 * when main added a required column Y's code does not write. This script reads
 * both trees as TEXT, each file in its own tree's apply order, models what each
 * tree leaves behind, and says which of these hold. It runs no SQL and needs no
 * database.
 *
 * THESE ALWAYS STOP (no list of reviewed files can excuse them):
 *   - a column, primary key, unique key, exclusion constraint or unique index
 *     that Y ends with and main dropped, renamed, or changed under the same
 *     name (its columns, expressions or WHERE part; a column's type);
 *   - a column main has and Y has not, on a table Y has, that ends required
 *     (NOT NULL) with no default: Y's inserts leave it out and fail.
 *   - a statement in this area the script cannot read: it is printed, never
 *     skipped.
 * Each stop names the table, the rule, and the file that made the difference.
 *
 * HOW A TREE IS READ.
 *   - Files in the order `migration-apply-order.mjs` reads from that tree's own
 *     `.github/workflows/apply-migrations.yml`: the base schema, then `all`.
 *   - Comments are dropped; strings, dollar-quoted bodies and quoted names are
 *     kept whole. A function body is a definition and is not run.
 *   - DO blocks are read: each statement inside, with the IF and loop around
 *     it. A guarded statement is applied only where it can apply (an ADD of
 *     what exists, a DROP or RENAME of what does not, is no change), which is
 *     what an existence guard does. A guard that reads rows is a stop.
 *   - EXECUTE of a literal is read as that statement. EXECUTE format(...) is
 *     read only in the shapes the tree uses outside this area (COMMENT ON, a
 *     foreign key, and dropping constraints a loop picks with contype 'c' or
 *     'f'); any other is a stop.
 *   - A key with no name gets the name Postgres 16 gives it
 *     (src/backend/commands/indexcmds.c: makeObjectName, ChooseRelationName,
 *     ChooseIndexName, ChooseIndexNameAddition), including the digit added on a
 *     clash with a name this model knows. An expression column of an unnamed
 *     index is named only when it is one function call (its name, as measured
 *     on 16.15); any other expression there is a stop.
 *   - An unqualified table name is a stop: no migration sets search_path.
 *
 * WHAT IT DOES NOT SEE. Objects made by a function called at migration time;
 * views, sequences and types in name clashes; what rows hold. Compared with a
 * real Postgres 16.15 catalog after applying the same trees (see the tests and
 * the PR's replay), not assumed.
 *
 * Usage:
 *   node apps/web/scripts/schema-tree-compare.mjs --older <root> --newer <root>
 *     <root> holds `infra/azure` and `.github/workflows/apply-migrations.yml`
 *     (a `git archive` extract of a commit, or a checkout).
 *   node apps/web/scripts/schema-tree-compare.mjs --replay <commit> <commit> ...
 *     commits newest first; each goes back to the next, every tree read from
 *     `git archive` of this repository.
 * Exit 0: no stop. Exit 1: stops, each printed. Exit 2: wrong arguments.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { migrationApplyOrder } from './migration-apply-order.mjs';

const NAMEDATALEN = 64;

// ---------------------------------------------------------------- text

/** Tokens of SQL text. Comments dropped; strings and quoted names kept whole. */
export function lex(sql) {
  const out = [];
  const n = sql.length;
  let i = 0;
  while (i < n) {
    const c = sql[i];
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === '-' && sql[i + 1] === '-') { while (i < n && sql[i] !== '\n') i += 1; continue; }
    if (c === '/' && sql[i + 1] === '*') {
      let depth = 0;
      do {
        if (sql.startsWith('/*', i)) { depth += 1; i += 2; } else if (sql.startsWith('*/', i)) { depth -= 1; i += 2; } else i += 1;
      } while (depth > 0 && i < n);
      if (depth > 0) throw new Error('an unclosed /* comment');
      continue;
    }
    const at = i;
    if (c === "'" || ((c === 'e' || c === 'E') && sql[i + 1] === "'" && !/[\w$]/.test(sql[i - 1] ?? ''))) {
      const escapes = c !== "'";
      i += escapes ? 2 : 1;
      let v = '';
      for (;;) {
        if (i >= n) throw new Error('an unclosed string');
        if (escapes && sql[i] === '\\') { v += sql[i + 1]; i += 2; continue; }
        if (sql[i] === "'") { if (sql[i + 1] === "'") { v += "'"; i += 2; continue; } i += 1; break; }
        v += sql[i]; i += 1;
      }
      out.push({ t: 'str', v, at, end: i });
      continue;
    }
    if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z_0-9]*)?\$/.exec(sql.slice(i, i + 64));
      if (m) {
        const end = sql.indexOf(m[0], i + m[0].length);
        if (end < 0) throw new Error(`an unclosed ${m[0]} body`);
        out.push({ t: 'str', v: sql.slice(i + m[0].length, end), dollar: true, at, end: end + m[0].length });
        i = end + m[0].length;
        continue;
      }
    }
    if (c === '"') {
      let v = '';
      i += 1;
      for (;;) {
        if (i >= n) throw new Error('an unclosed quoted name');
        if (sql[i] === '"') { if (sql[i + 1] === '"') { v += '"'; i += 2; continue; } i += 1; break; }
        v += sql[i]; i += 1;
      }
      out.push({ t: 'id', v, q: true, at, end: i });
      continue;
    }
    if (/[A-Za-z_\u0080-￿]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$\u0080-￿]/.test(sql[j])) j += 1;
      out.push({ t: 'id', v: sql.slice(i, j).toLowerCase(), at, end: j });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(sql[i + 1] ?? ''))) {
      let j = i + 1;
      while (j < n && /[0-9.eE]/.test(sql[j])) j += 1;
      out.push({ t: 'num', v: sql.slice(i, j), at, end: j });
      i = j;
      continue;
    }
    if (sql.startsWith('::', i)) { out.push({ t: 'op', v: '::', at, end: i + 2 }); i += 2; continue; }
    if ('(),;.[]'.includes(c)) { out.push({ t: 'op', v: c, at, end: i + 1 }); i += 1; continue; }
    let j = i;
    // scan.l: an operator never holds -- or /*; they start a comment.
    while (j < n && '+-*/<>=~!@#%^&|`?:'.includes(sql[j]) && !sql.startsWith('--', j) && !sql.startsWith('/*', j)) j += 1;
    if (j === i) j = i + 1;
    out.push({ t: 'op', v: sql.slice(i, j), at, end: j });
    i = j;
  }
  return out;
}

/** Split tokens into statements on `;`. */
export function statements(tokens) {
  const list = [];
  let cur = [];
  for (const tk of tokens) {
    if (tk.t === 'op' && tk.v === ';') { if (cur.length) list.push(cur); cur = []; } else cur.push(tk);
  }
  if (cur.length) list.push(cur);
  return list;
}

const plain = (tk, word) => tk && tk.t === 'id' && !tk.q && tk.v === word;
const isOp = (tk, v) => tk && tk.t === 'op' && tk.v === v;

/** One canonical spelling of a token run: same SQL, same text, whatever the spacing or case. */
export function render(tokens) {
  return tokens.map((tk) => {
    if (tk.t === 'str') return `'${tk.v.replace(/'/g, "''")}'`;
    if (tk.t === 'id' && tk.q && !/^[a-z_][a-z0-9_$]*$/.test(tk.v)) return `"${tk.v.replace(/"/g, '""')}"`;
    return tk.v;
  }).join(' ').replace(/ ?([(),.[\]]|::) ?/g, '$1');
}

/** The tokens of each top-level comma-separated part. */
function splitTop(tokens) {
  const parts = [];
  let cur = [];
  let depth = 0;
  for (const tk of tokens) {
    if (isOp(tk, '(') || isOp(tk, '[')) depth += 1;
    if (isOp(tk, ')') || isOp(tk, ']')) depth -= 1;
    if (depth === 0 && isOp(tk, ',')) { parts.push(cur); cur = []; } else cur.push(tk);
  }
  if (cur.length) parts.push(cur);
  return parts;
}

/** Without one pair of parentheses that wraps the whole run. */
function unwrap(tokens) {
  let t = tokens;
  while (t.length >= 2 && isOp(t[0], '(') && isOp(t[t.length - 1], ')')) {
    let depth = 0;
    let wraps = true;
    for (let k = 0; k < t.length - 1; k += 1) {
      if (isOp(t[k], '(')) depth += 1;
      if (isOp(t[k], ')')) depth -= 1;
      if (depth === 0) { wraps = false; break; }
    }
    if (!wraps) break;
    t = t.slice(1, -1);
  }
  return t;
}

class Cursor {
  constructor(tokens) { this.t = tokens; this.i = 0; }
  peek(k = 0) { return this.t[this.i + k]; }
  is(...words) { return words.every((w, k) => plain(this.peek(k), w)); }
  eat(...words) { if (this.is(...words)) { this.i += words.length; return true; } return false; }
  op(v) { if (isOp(this.peek(), v)) { this.i += 1; return true; } return false; }
  done() { return this.i >= this.t.length; }
  rest() { return this.t.slice(this.i); }
  /** `schema.name`; an unqualified name is refused. */
  qname() {
    const a = this.peek();
    if (!a || a.t !== 'id') return null;
    if (isOp(this.peek(1), '.') && this.peek(2)?.t === 'id') { this.i += 3; return `${a.v}.${this.t[this.i - 1].v}`; }
    this.i += 1;
    return { unqualified: a.v };
  }
  name() { const a = this.peek(); if (!a || a.t !== 'id') return null; this.i += 1; return a.v; }
  /** The tokens inside the parentheses here, and past them. */
  group() {
    if (!isOp(this.peek(), '(')) return null;
    let depth = 0;
    const start = this.i;
    for (; this.i < this.t.length; this.i += 1) {
      if (isOp(this.t[this.i], '(')) depth += 1;
      if (isOp(this.t[this.i], ')')) { depth -= 1; if (depth === 0) { this.i += 1; return this.t.slice(start + 1, this.i - 1); } }
    }
    throw new Error('unbalanced parentheses');
  }
  /**
   * Tokens up to (not including) a top-level word that starts a new clause.
   * `first`: the first token is taken even if it is such a word (a type or an
   * expression must have one); otherwise the run may be empty.
   */
  until(stopWords, first = true) {
    const start = this.i;
    let depth = 0;
    for (; this.i < this.t.length; this.i += 1) {
      const tk = this.t[this.i];
      if (isOp(tk, '(')) depth += 1;
      if (isOp(tk, ')')) depth -= 1;
      if (depth === 0 && (this.i > start || !first) && stopWords.some((w) => plain(tk, w))) break;
    }
    return this.t.slice(start, this.i);
  }
}

// ---------------------------------------------------------------- names, as Postgres 16 picks them

/** makeObjectName (indexcmds.c): name1_name2_label in fewer than NAMEDATALEN bytes. */
export function makeObjectName(name1, name2, label) {
  let overhead = 0;
  let n1 = Buffer.byteLength(name1);
  let n2 = 0;
  if (name2 !== null) { n2 = Buffer.byteLength(name2); overhead += 1; }
  if (label) overhead += label.length + 1;
  if (n1 !== name1.length || (name2 !== null && n2 !== name2.length)) throw new Error('a non-ASCII name: its truncation is not modelled');
  const avail = NAMEDATALEN - 1 - overhead;
  while (n1 + n2 > avail) { if (n1 > n2) n1 -= 1; else n2 -= 1; }
  return name1.slice(0, n1) + (name2 !== null ? `_${name2.slice(0, n2)}` : '') + (label ? `_${label}` : '');
}

/** ChooseIndexNameAddition: the column names joined by `_`, cut once NAMEDATALEN is reached. */
export function indexNameAddition(colnames) {
  let buf = '';
  for (const name of colnames) {
    if (buf.length > 0) buf += '_';
    buf += name.slice(0, NAMEDATALEN - 1);
    if (buf.length >= NAMEDATALEN) break;
  }
  return buf;
}

/**
 * SQL forms that look like a call but are not a plain function call to
 * Postgres's parser (gram.y): their column name is not the word written.
 */
const NOT_A_PLAIN_CALL = new Set(['cast', 'trim', 'position', 'substring', 'overlay', 'extract', 'collation', 'treat', 'normalize',
  'coalesce', 'nullif', 'greatest', 'least', 'row', 'array', 'exists', 'case', 'any', 'some', 'all', 'grouping', 'xmlelement',
  'xmlforest', 'xmlconcat', 'xmlexists', 'xmlparse', 'xmlpi', 'xmlroot', 'xmlserialize', 'json', 'json_object', 'json_array',
  'json_scalar', 'json_serialize', 'json_query', 'json_value', 'json_exists', 'interval', 'values', 'select']);

/** `f(...)`, one call and nothing after it: f; else null. */
function callName(t) {
  if (t.length === 1 && t[0].t === 'id') return t[0].v;
  if (t.length < 3 || t[0].t !== 'id' || !isOp(t[1], '(') || !isOp(t[t.length - 1], ')')) return null;
  if (!t[0].q && NOT_A_PLAIN_CALL.has(t[0].v)) return null;
  const c = new Cursor(t);
  c.i = 1;
  c.group();
  return c.done() ? t[0].v : null;
}

/**
 * FigureColname for one index element (ChooseIndexColumnNames): a column's
 * name, or a plain call's function name. Order, NULLS, COLLATE and an
 * operator class do not count. null when this reader cannot tell.
 */
function elementName(tokens) {
  let t = tokens;
  if (t.length >= 2 && plain(t[t.length - 2], 'nulls') && (plain(t[t.length - 1], 'first') || plain(t[t.length - 1], 'last'))) t = t.slice(0, -2);
  if (plain(t[t.length - 1], 'asc') || plain(t[t.length - 1], 'desc')) t = t.slice(0, -1);
  const c = new Cursor(t);
  let name;
  if (isOp(t[0], '(')) name = callName(unwrap(c.group()));
  else if (t[0]?.t === 'id' && isOp(t[1], '(')) { c.i = 1; c.group(); name = callName(t.slice(0, c.i)); }
  else if (t[0]?.t === 'id') { c.i = 1; name = t[0].v; }
  else return null;
  // what may follow: COLLATE x, an operator class (with its parameters)
  if (c.eat('collate')) { c.name(); if (isOp(c.peek(), '.')) { c.i += 1; c.name(); } }
  if (c.peek()?.t === 'id') { c.name(); if (isOp(c.peek(), '.')) { c.i += 1; c.name(); } if (isOp(c.peek(), '(')) c.group(); }
  return c.done() ? name : null;
}

/** ChooseIndexColumnNames: each element's name, a repeat numbered; null if one cannot be told. */
function indexColumnNames(elementTokens) {
  const result = [];
  for (const tokens of elementTokens) {
    const orig = elementName(tokens);
    if (orig === null) return null;
    let cur = orig;
    for (let k = 1; result.includes(cur); k += 1) cur = `${orig.slice(0, NAMEDATALEN - 1 - String(k).length)}${k}`;
    result.push(cur);
  }
  return result;
}

// ---------------------------------------------------------------- the model of one tree

/** A stop the reader raises itself: it could not read something in this area. */
class Unreadable extends Error {}

export class Tree {
  constructor(label) {
    this.label = label;
    /** `schema.table` -> { columns: Map, cons: Map } */
    this.tables = new Map();
    /** `schema.name` -> index { table, unique, def, cols, file, constraint } */
    this.indexes = new Map();
    /** what is gone, and which file took it: `table:`, `col:`, `key:` */
    this.gone = new Map();
    this.unreadable = [];
    this.file = null;
    this.guarded = false;
    /** views, sequences, types and the like: only that the name may exist */
    this.otherRels = new Set();
    /** domain name (without schema) -> { notNull, hasDefault } */
    this.domains = new Map();
    /**
     * Where constraint names are no longer known: tables that may hold checks
     * or foreign keys of names not known (added), tables that may have lost
     * some (gone), single names, every table, or constraints with no table.
     */
    this.consUnknown = { all: false, added: new Set(), gone: new Set(), names: new Set(), elsewhere: false };
    /** the other outcomes of this tree, when a DO block could go two ways */
    this.alternatives = [];
  }

  /** A copy that can go another way: nothing in it is shared with this one that either changes in place. */
  clone() {
    const c = new Tree(this.label);
    for (const [q, t] of this.tables) {
      c.tables.set(q, {
        ...t,
        columns: new Map([...t.columns].map(([n, col]) => [n, { ...col }])),
        cons: new Map([...t.cons].map(([n, con]) => [n, { ...con }])),
      });
    }
    for (const [iq, ix] of this.indexes) c.indexes.set(iq, { ...ix });
    c.gone = new Map(this.gone);
    c.unreadable = [...this.unreadable];
    c.file = this.file;
    c.otherRels = new Set(this.otherRels);
    c.domains = new Map([...this.domains].map(([n, d]) => [n, { ...d }]));
    c.consUnknown = { ...this.consUnknown, added: new Set(this.consUnknown.added), gone: new Set(this.consUnknown.gone), names: new Set(this.consUnknown.names) };
    return c;
  }

  schemaOf(q) { return q.split('.')[0]; }

  /**
   * Is a name taken in this schema? `relations`: a table or index of that name
   * (ChooseRelationName); `constraints`: a constraint of that name on any table
   * of the schema (ChooseConstraintName, and ChooseRelationName for a key).
   */
  taken(schema, name, { relations, constraints }) {
    if (relations && (this.tables.has(`${schema}.${name}`) || this.indexes.has(`${schema}.${name}`))) return true;
    if (constraints) for (const [q, t] of this.tables) if (this.schemaOf(q) === schema && t.cons.has(name)) return true;
    return false;
  }

  /** The first of label, label1, label2, ... that collides with nothing this model knows. */
  chooseName(schema, name1, name2, label, scope) {
    for (let pass = 0; ; pass += 1) {
      const name = makeObjectName(name1, name2, pass ? `${label}${pass}` : label);
      if (!this.taken(schema, name, scope)) return name;
    }
  }

  table(q, mustExist = true) {
    const t = this.tables.get(q);
    if (!t && mustExist && !this.guarded) throw new Unreadable(`${q} is not a table in this tree at this point`);
    return t;
  }

  bury(key, how) { this.gone.set(key, { file: this.file, how }); }
  unbury(key) { this.gone.delete(key); }

  // ---- tables
  /**
   * `constraints`: in the order written, a column's own after the column. As
   * parse_utilcmd.c transformIndexConstraints does: the primary key first, and
   * a key written twice the same way is made once, keeping the first one's
   * name, or the second's if the first has none. Checks are made with the
   * table, then the keys, then foreign keys.
   */
  createTable(q, ifNotExists, columns, constraints) {
    if (this.tables.has(q)) {
      if (ifNotExists || this.guarded) return;
      throw new Unreadable(`CREATE TABLE ${q}, which exists`);
    }
    const t = { columns: new Map(), cons: new Map(), file: this.file };
    this.tables.set(q, t);
    this.unbury(`table:${q}`);
    for (const col of columns) this.putColumn(q, t, col);
    const keys = constraints.filter((c) => ['p', 'u', 'x'].includes(c.kind));
    if (keys.some((c) => c.usingIndex)) throw new Unreadable(`CREATE TABLE ${q} with USING INDEX`);
    const pk = keys.find((c) => c.kind === 'p');
    const final = pk ? [{ ...pk }] : [];
    for (const c of keys) {
      if (c === pk) continue;
      const prior = final.find((f) => f.kind !== 'x' && c.kind !== 'x' ? render(f.def) === render(c.def) : f.kind === c.kind && render(f.def) === render(c.def));
      if (prior) { if (!prior.name) prior.name = c.name; continue; }
      final.push({ ...c });
    }
    for (const c of constraints) if (c.kind === 'c') this.addConstraint(q, c);
    for (const c of final) this.addConstraint(q, c);
    for (const c of constraints) if (c.kind === 'f') this.addConstraint(q, c);
  }

  dropTable(q, ifExists) {
    const t = this.tables.get(q);
    if (!t) { if (ifExists || this.guarded) return; throw new Unreadable(`DROP TABLE ${q}, which does not exist`); }
    this.tables.delete(q);
    for (const [iq, ix] of this.indexes) if (ix.table === q) { this.indexes.delete(iq); this.bury(`key:${iq}`, `dropped with table ${q}`); }
    this.bury(`table:${q}`, 'dropped');
  }

  renameTable(q, newName) {
    const t = this.table(q);
    if (!t) return;
    const nq = `${this.schemaOf(q)}.${newName}`;
    this.tables.delete(q);
    this.tables.set(nq, t);
    t.file = this.file;
    for (const ix of this.indexes.values()) if (ix.table === q) ix.table = nq;
    this.bury(`table:${q}`, `renamed to ${nq}`);
    this.unbury(`table:${nq}`);
  }

  // ---- columns
  putColumn(q, t, col) {
    // file: where the column was made or renamed; typeFile, reqFile: what last set its type, or its NOT NULL or default.
    t.columns.set(col.name, { type: col.type, typeName: col.typeName, notNull: col.notNull, hasDefault: col.hasDefault, identity: Boolean(col.identity), file: this.file, typeFile: this.file, reqFile: this.file });
    if (col.sequence) this.otherRels.add(`${this.schemaOf(q)}.${makeObjectName(q.split('.')[1], col.name, 'seq')}`);
    this.unbury(`col:${q}.${col.name}`);
  }

  addColumn(q, col, ifNotExists) {
    const t = this.table(q);
    if (!t) return;
    if (t.columns.has(col.name)) {
      if (ifNotExists || this.guarded) return;
      throw new Unreadable(`ADD COLUMN ${q}.${col.name}, which exists`);
    }
    this.putColumn(q, t, col);
    for (const c of col.constraints) this.addConstraint(q, c);
  }

  dropColumn(q, name, ifExists) {
    const t = this.table(q);
    if (!t) return;
    if (!t.columns.has(name)) { if (ifExists || this.guarded) return; throw new Unreadable(`DROP COLUMN ${q}.${name}, which does not exist`); }
    t.columns.delete(name);
    this.bury(`col:${q}.${name}`, 'dropped');
    // Indexes and constraints of the table that use the column go with it.
    for (const [cn, c] of t.cons) {
      if (c.def.some((tk) => tk.t === 'id' && tk.v === name)) {
        t.cons.delete(cn);
        if (c.index) { this.indexes.delete(`${this.schemaOf(q)}.${cn}`); }
        this.bury(`key:${this.schemaOf(q)}.${cn}`, `dropped with column ${name}`);
      }
    }
    for (const [iq, ix] of this.indexes) {
      if (ix.table === q && !ix.constraint && ix.uses.includes(name)) {
        this.indexes.delete(iq);
        this.bury(`key:${iq}`, `dropped with column ${name}`);
      }
    }
  }

  renameColumn(q, from, to) {
    const t = this.table(q);
    if (!t) return;
    const col = t.columns.get(from);
    if (!col) { if (this.guarded) return; throw new Unreadable(`RENAME COLUMN ${q}.${from}, which does not exist`); }
    if (t.columns.has(to)) throw new Unreadable(`RENAME COLUMN ${q}.${from} to ${to}, which exists`);
    t.columns.delete(from);
    t.columns.set(to, { ...col, file: this.file, reqFile: this.file });
    this.bury(`col:${q}.${from}`, `renamed to ${to}`);
    this.unbury(`col:${q}.${to}`);
    // Keys and indexes follow the column; one that changes was changed by this file.
    const uses = (tokens) => tokens.some((tk) => tk.t === 'id' && tk.v === from);
    const swap = (tokens) => tokens.map((tk) => (tk.t === 'id' && tk.v === from ? { ...tk, v: to } : tk));
    for (const c of t.cons.values()) if (uses(c.def)) { c.def = swap(c.def); c.file = this.file; }
    for (const ix of this.indexes.values()) {
      if (ix.table === q && uses(ix.def)) { ix.def = swap(ix.def); ix.uses = ix.uses.map((u) => (u === from ? to : u)); ix.file = this.file; }
    }
  }

  alterColumn(q, name, change) {
    const t = this.table(q);
    if (!t) return;
    const col = t.columns.get(name);
    if (!col) { if (this.guarded) return; throw new Unreadable(`ALTER COLUMN ${q}.${name}, which does not exist`); }
    Object.assign(col, change);
    if ('type' in change) col.typeFile = this.file;
    if ('notNull' in change || 'hasDefault' in change) col.reqFile = this.file;
  }

  // ---- constraints and indexes
  /** c: { name|null, kind 'p'|'u'|'x'|'c'|'f', def tokens, cols [names] or null, include [names], usingIndex } */
  addConstraint(q, c) {
    const t = this.table(q);
    if (!t) return;
    const schema = this.schemaOf(q);
    const table = q.split('.')[1];
    let { name } = c;
    if (c.usingIndex) {
      const iq = `${schema}.${c.usingIndex}`;
      const ix = this.indexes.get(iq);
      if (!ix) throw new Unreadable(`ADD CONSTRAINT ... USING INDEX ${c.usingIndex}, which does not exist`);
      if (!ix.unique || ix.constraint || !ix.plainCols || ix.table !== q) throw new Unreadable(`ADD CONSTRAINT ... USING INDEX ${c.usingIndex}: not a plain unique index of ${q} on columns`);
      name = name ?? c.usingIndex;
      if (name !== c.usingIndex && this.taken(schema, name, { relations: true, constraints: true })) throw new Unreadable(`ADD CONSTRAINT ${name}: the name is taken`);
      const defer = c.def.slice(c.def.findIndex((tk) => isOp(tk, ')')) + 1);
      const def = [...ix.def.slice(plain(ix.def[0], 'unique') ? 1 : 0), ...defer];
      this.indexes.delete(iq);
      t.cons.set(name, { kind: c.kind, def, index: true, file: this.file });
      this.indexes.set(`${schema}.${name}`, { ...ix, def, constraint: name, file: this.file });
      if (c.kind === 'p') for (const col of ix.plainCols) { const cc = t.columns.get(col); if (cc && !cc.notNull) { cc.notNull = true; cc.reqFile = this.file; } }
      if (name !== c.usingIndex) this.bury(`key:${iq}`, `renamed to ${name}`);
      this.unbury(`key:${schema}.${name}`);
      return;
    }
    if (name && t.cons.has(name)) {
      // A check or foreign key of this name may have gone in a loop this
      // reader cannot follow (EXECUTE format over pg_constraint, contype c or
      // f), and neither is compared: the new one replaces it.
      if (['c', 'f'].includes(c.kind) && ['c', 'f'].includes(t.cons.get(name).kind)) t.cons.delete(name);
      else if (this.guarded) return;
      else throw new Unreadable(`ADD CONSTRAINT ${name} on ${q}, which exists`);
    }
    if (!name) {
      const KEY = { relations: true, constraints: true };
      const CON = { relations: false, constraints: true };
      if (['u', 'x', 'f'].includes(c.kind) && !c.cols) throw new Unreadable(`an unnamed ${c.kind === 'x' ? 'exclusion constraint' : 'key'} on an expression: its name is not modelled: ${render(c.def)}`);
      // ChooseIndexColumnNames counts INCLUDE columns too.
      const named = [...(c.cols ?? []), ...(c.include ?? [])];
      if (c.kind === 'p') name = this.chooseName(schema, table, null, 'pkey', KEY);
      else if (c.kind === 'u') name = this.chooseName(schema, table, indexNameAddition(named), 'key', KEY);
      else if (c.kind === 'x') name = this.chooseName(schema, table, indexNameAddition(named), 'excl', KEY);
      else if (c.kind === 'f') name = this.chooseName(schema, table, indexNameAddition(c.cols), 'fkey', CON);
      else {
        // heap.c: the column's name only when the check uses exactly one column.
        const used = [...new Set(c.def.filter((tk) => tk.t === 'id' && t.columns.has(tk.v)).map((tk) => tk.v))];
        name = this.chooseName(schema, table, used.length === 1 ? used[0] : null, 'check', CON);
      }
    }
    const index = ['p', 'u', 'x'].includes(c.kind);
    if (index && (this.indexes.has(`${schema}.${name}`) || this.tables.has(`${schema}.${name}`))) {
      if (this.guarded) return;
      throw new Unreadable(`ADD CONSTRAINT ${name} on ${q}: a relation of that name exists`);
    }
    t.cons.set(name, { kind: c.kind, def: c.def, index, file: this.file });
    if (index) {
      this.indexes.set(`${schema}.${name}`, {
        table: q, unique: c.kind !== 'x', def: c.def, uses: [...(c.cols ?? []), ...(c.include ?? [])], constraint: name, file: this.file,
      });
    }
    if (c.kind === 'p') for (const col of c.cols) { const cc = t.columns.get(col); if (cc && !cc.notNull) { cc.notNull = true; cc.reqFile = this.file; } }
    this.unbury(`key:${schema}.${name}`);
  }

  dropConstraint(q, name, ifExists) {
    const t = this.table(q);
    if (!t) return;
    const c = t.cons.get(name);
    if (!c) { if (ifExists || this.guarded) return; throw new Unreadable(`DROP CONSTRAINT ${name} on ${q}, which this model does not have`); }
    t.cons.delete(name);
    if (c.index) this.indexes.delete(`${this.schemaOf(q)}.${name}`);
    this.bury(`key:${this.schemaOf(q)}.${name}`, 'dropped');
  }

  renameConstraint(q, from, to) {
    const t = this.table(q);
    if (!t) return;
    const c = t.cons.get(from);
    if (!c) { if (this.guarded) return; throw new Unreadable(`RENAME CONSTRAINT ${from} on ${q}, which this model does not have`); }
    const schema = this.schemaOf(q);
    t.cons.delete(from);
    t.cons.set(to, { ...c, file: this.file });
    if (c.index) {
      const ix = this.indexes.get(`${schema}.${from}`);
      this.indexes.delete(`${schema}.${from}`);
      this.indexes.set(`${schema}.${to}`, { ...ix, constraint: to, file: this.file });
    }
    this.bury(`key:${schema}.${from}`, `renamed to ${to}`);
    this.unbury(`key:${schema}.${to}`);
  }

  createIndex(ix, name, ifNotExists, schema) {
    if (!name) {
      const cols = indexColumnNames(ix.elements);
      if (!cols) throw new Unreadable(`an unnamed index whose column names this reader cannot tell (an expression that is not one plain call): ${render(ix.def)}`);
      // ChooseIndexColumnNames counts INCLUDE columns too.
      name = this.chooseName(schema, ix.table.split('.')[1], indexNameAddition([...cols, ...ix.include]), 'idx', { relations: true, constraints: false });
    }
    const iq = `${schema}.${name}`;
    if (this.indexes.has(iq) || this.tables.has(iq)) {
      if (ifNotExists || this.guarded) return;
      throw new Unreadable(`CREATE INDEX ${iq}, which exists`);
    }
    if (!this.table(ix.table)) return;
    this.indexes.set(iq, { table: ix.table, unique: ix.unique, def: ix.def, uses: ix.uses, plainCols: ix.plainCols, shape: ix.shape, constraint: null, file: this.file });
    this.unbury(`key:${iq}`);
  }

  dropIndex(iq, ifExists) {
    const ix = this.indexes.get(iq);
    if (!ix) { if (ifExists || this.guarded) return; throw new Unreadable(`DROP INDEX ${iq}, which does not exist`); }
    if (ix.constraint) throw new Unreadable(`DROP INDEX ${iq}, which a constraint needs`);
    this.indexes.delete(iq);
    this.bury(`key:${iq}`, 'dropped');
  }

  renameIndex(iq, to) {
    const ix = this.indexes.get(iq);
    if (!ix) { if (this.guarded) return; throw new Unreadable(`ALTER INDEX ${iq} RENAME, which does not exist`); }
    const schema = this.schemaOf(iq);
    this.indexes.delete(iq);
    this.indexes.set(`${schema}.${to}`, { ...ix, file: this.file, constraint: ix.constraint ? to : null });
    if (ix.constraint) {
      // Renaming a constraint's index renames the constraint too.
      const t = this.tables.get(ix.table);
      const c = t.cons.get(ix.constraint);
      t.cons.delete(ix.constraint);
      t.cons.set(to, { ...c, file: this.file });
    }
    this.bury(`key:${iq}`, `renamed to ${to}`);
    this.unbury(`key:${schema}.${to}`);
  }
}

// ---------------------------------------------------------------- reading statements

const COLUMN_CLAUSE = ['constraint', 'not', 'null', 'default', 'primary', 'unique', 'check', 'references', 'generated', 'collate', 'deferrable', 'initially'];

const TYPE_ALIASES = new Map([
  ['int', 'integer'], ['int4', 'integer'], ['int8', 'bigint'], ['int2', 'smallint'],
  ['bool', 'boolean'], ['float8', 'double precision'], ['float4', 'real'], ['decimal', 'numeric'],
  ['timestamptz', 'timestamp with time zone'], ['timestamp', 'timestamp without time zone'],
  ['timetz', 'time with time zone'], ['time', 'time without time zone'],
  ['varchar', 'character varying'], ['char', 'character'], ['serial', 'integer'], ['bigserial', 'bigint'], ['smallserial', 'smallint'],
]);

/** A column type in one spelling, so two trees can be compared. */
export function normalizeType(tokens) {
  let text = render(tokens).replace(/\s+/g, ' ').trim();
  text = text.replace(/\bcharacter varying\b/g, 'varchar').replace(/\bdouble precision\b/g, 'float8')
    .replace(/\btimestamp with time zone\b/g, 'timestamptz').replace(/\btimestamp without time zone\b/g, 'timestamp')
    .replace(/\btime with time zone\b/g, 'timetz').replace(/\btime without time zone\b/g, 'time')
    .replace(/\binteger\b/g, 'int4').replace(/\bcharacter\b/g, 'char');
  const m = /^([a-z0-9_]+)(.*)$/.exec(text);
  if (!m) return text;
  const base = TYPE_ALIASES.get(m[1]) ?? m[1];
  return `${base}${m[2]}`;
}

/** DEFAULT NULL, also cast: no default. */
function isNullExpr(expr) {
  const t = unwrap(expr);
  if (plain(t[0], 'null') && (t.length === 1 || isOp(t[1], '::'))) return true;
  if (plain(t[0], 'cast') && isOp(t[1], '(')) { const inner = new Cursor(t); inner.i = 1; const g = inner.group(); return inner.done() && plain(g[0], 'null') && plain(g[1], 'as'); }
  return false;
}

const SERIALS = ['serial', 'bigserial', 'smallserial', 'serial2', 'serial4', 'serial8'];

function parseColumn(tokens) {
  const cur = new Cursor(tokens);
  const name = cur.name();
  if (!name) throw new Unreadable(`a column definition: ${render(tokens)}`);
  const typeTokens = cur.until(COLUMN_CLAUSE);
  if (!typeTokens.length) throw new Unreadable(`a column with no type: ${render(tokens)}`);
  const base = typeTokens[0]?.v;
  const col = {
    name, type: normalizeType(typeTokens), typeName: typeName(typeTokens), notNull: false,
    hasDefault: SERIALS.includes(base), sequence: SERIALS.includes(base),
    constraints: [],
  };
  if (col.hasDefault) col.notNull = true;
  let conName = null;
  /** DEFERRABLE and INITIALLY after a key belong to it. */
  const deferral = () => { const at = cur.i; while (cur.eat('deferrable') || cur.eat('not', 'deferrable') || cur.eat('initially', 'deferred') || cur.eat('initially', 'immediate')); return cur.t.slice(at, cur.i); };
  while (!cur.done()) {
    if (cur.eat('constraint')) { conName = cur.name(); continue; }
    if (cur.eat('not', 'null')) { col.notNull = true; } else if (cur.eat('null')) { /* nullable */ } else if (cur.eat('default')) {
      const expr = cur.until(COLUMN_CLAUSE.filter((w) => w !== 'null'));
      if (!expr.length) throw new Unreadable(`a DEFAULT with nothing after it: ${render(tokens)}`);
      col.hasDefault = !isNullExpr(expr);
    } else if (cur.is('primary', 'key') || cur.is('unique')) {
      const kind = cur.eat('primary', 'key') ? 'p' : (cur.eat('unique'), 'u');
      const nulls = kind === 'u' && cur.eat('nulls', 'not', 'distinct');
      if (!nulls) cur.eat('nulls', 'distinct');
      const params = cur.until(COLUMN_CLAUSE, false);
      if (kind === 'p') col.notNull = true;
      col.constraints.push(keyConstraint(conName, kind, [{ t: 'id', v: name }], nulls, [...params, ...deferral()]));
    } else if (cur.eat('check')) {
      const body = cur.until(COLUMN_CLAUSE);
      col.constraints.push({ name: conName, kind: 'c', def: body, cols: [name] });
    } else if (cur.eat('references')) {
      // REFERENCES t [(cols)] [MATCH x] [ON DELETE|UPDATE action]...: read to its end, so a NOT NULL or
      // DEFAULT after it is the column's, and ON DELETE SET DEFAULT is not.
      const start = cur.i;
      cur.qname();
      if (isOp(cur.peek(), '(')) cur.group();
      if (cur.eat('match')) cur.name();
      while (cur.eat('on')) {
        if (!cur.eat('delete') && !cur.eat('update')) throw new Unreadable(`a REFERENCES clause: ${render(tokens)}`);
        if (cur.eat('no', 'action') || cur.eat('cascade') || cur.eat('restrict')) continue;
        if (cur.eat('set', 'null') || cur.eat('set', 'default')) { if (isOp(cur.peek(), '(')) cur.group(); continue; }
        throw new Unreadable(`a REFERENCES action: ${render(tokens)}`);
      }
      col.constraints.push({ name: conName, kind: 'f', def: cur.t.slice(start, cur.i), cols: [name] });
    } else if (cur.eat('generated')) {
      // GENERATED ... AS IDENTITY is NOT NULL as well; GENERATED ALWAYS AS (expr) STORED is not.
      const how = cur.until(COLUMN_CLAUSE, false);
      if (how.some((tk) => plain(tk, 'identity'))) { col.notNull = true; col.sequence = true; col.identity = true; }
      col.hasDefault = true;
    } else if (cur.eat('collate') || cur.eat('deferrable') || cur.eat('initially') || cur.eat('not', 'deferrable')) {
      cur.until(COLUMN_CLAUSE, false);
    } else {
      throw new Unreadable(`a column clause: ${render(cur.rest())}`);
    }
    if (!plain(tokens[cur.i - 1], 'constraint')) conName = null;
  }
  return col;
}

/** A type's own name, without schema, size or array marks: to find a domain. */
function typeName(tokens) {
  let k = 0;
  if (tokens[0]?.t === 'id' && isOp(tokens[1], '.') && tokens[2]?.t === 'id') k = 2;
  return tokens[k]?.t === 'id' ? tokens[k].v : null;
}

const tokensFor = (text) => lex(text);

/**
 * A primary or unique key: its definition in the one spelling a unique index
 * on the same columns would print, `using btree (cols) [include (...)] [nulls
 * not distinct]`, plus DEFERRABLE, which ON CONFLICT cannot use.
 */
function keyConstraint(name, kind, cols, nullsNotDistinct, rest) {
  const c = new Cursor(rest);
  let include = [];
  const defer = [];
  while (!c.done()) {
    if (c.eat('include')) { include = c.group() ?? []; continue; }
    if (c.eat('with')) { c.group(); continue; }
    if (c.eat('using', 'index', 'tablespace')) { c.name(); continue; }
    if (c.eat('not', 'deferrable') || c.eat('initially', 'immediate')) continue;
    if (c.eat('deferrable')) { defer.push(...tokensFor('deferrable')); continue; }
    if (c.eat('initially', 'deferred')) { defer.push(...tokensFor('initially deferred')); continue; }
    throw new Unreadable(`a key clause: ${render(c.rest())}`);
  }
  const def = [...tokensFor('using btree'), { t: 'op', v: '(' }, ...cols, { t: 'op', v: ')' },
    ...(include.length ? [...tokensFor('include'), { t: 'op', v: '(' }, ...include, { t: 'op', v: ')' }] : []),
    ...(nullsNotDistinct ? tokensFor('nulls not distinct') : []), ...defer];
  return { name, kind, def, cols: colNames(cols), include: colNames(include) };
}

/** A table constraint: `[constraint name] primary key|unique|exclude|check|foreign key ...`. */
function parseTableConstraint(tokens) {
  const cur = new Cursor(tokens);
  let name = null;
  if (cur.eat('constraint')) name = cur.name();
  const body = cur.rest();
  if (cur.is('primary', 'key') || cur.is('unique')) {
    const kind = cur.eat('primary', 'key') ? 'p' : (cur.eat('unique'), 'u');
    if (cur.eat('using', 'index')) {
      const index = cur.name();
      return { name, kind, usingIndex: index, ...keyConstraint(name, kind, [], false, cur.rest()), cols: null };
    }
    const nulls = kind === 'u' && cur.eat('nulls', 'not', 'distinct');
    if (!nulls) cur.eat('nulls', 'distinct');
    const cols = cur.group();
    if (!cols) throw new Unreadable(`a key with no column list: ${render(tokens)}`);
    return keyConstraint(name, kind, cols, nulls, cur.rest());
  }
  if (cur.eat('exclude')) {
    if (cur.eat('using')) cur.name();
    const elements = splitTop(cur.group() ?? []).map((el) => { const w = el.findIndex((tk) => plain(tk, 'with')); return w < 0 ? el : el.slice(0, w); });
    let include = [];
    if (cur.eat('include')) include = colNames(cur.group() ?? []);
    return { name, kind: 'x', def: body, cols: indexColumnNames(elements), include };
  }
  if (cur.eat('check')) return { name, kind: 'c', def: body, cols: [] };
  if (cur.eat('foreign', 'key')) return { name, kind: 'f', def: body, cols: colNames(cur.group() ?? []) };
  throw new Unreadable(`a table constraint: ${render(tokens)}`);
}

function colNames(tokens) { return splitTop(tokens).map((p) => p.map((tk) => tk.v).join('')); }

/** CREATE [UNIQUE] INDEX ... ON table [USING m] (elements) [INCLUDE (...)] [NULLS [NOT] DISTINCT] [WHERE ...] */
function parseIndex(cur) {
  const unique = cur.eat('unique');
  if (!cur.eat('index')) return null;
  cur.eat('concurrently');
  const ifNotExists = cur.eat('if', 'not', 'exists');
  let name = null;
  if (!cur.is('on')) name = cur.name();
  if (!cur.eat('on')) throw new Unreadable('CREATE INDEX with no ON');
  cur.eat('only');
  const table = cur.qname();
  if (typeof table !== 'string') throw new Unreadable(`an index on an unqualified table ${table?.unqualified}`);
  let method = 'btree';
  if (cur.eat('using')) method = cur.name();
  const inner = cur.group();
  if (!inner) throw new Unreadable('CREATE INDEX with no column list');
  const elements = splitTop(inner);
  const tail = [];
  let include = [];
  let partial = false;
  let nullsNotDistinct = false;
  let options = false;
  let where = null;
  while (!cur.done()) {
    if (cur.eat('include')) { const g = cur.group() ?? []; include = colNames(g); tail.push(...tokensFor('include'), { t: 'op', v: '(' }, ...g, { t: 'op', v: ')' }); continue; }
    if (cur.eat('nulls', 'not', 'distinct')) { nullsNotDistinct = true; tail.push(...tokensFor('nulls not distinct')); continue; }
    if (cur.eat('nulls', 'distinct')) continue;
    if (cur.eat('with')) { options = true; cur.group(); continue; }
    if (cur.eat('tablespace')) { cur.name(); continue; }
    if (cur.eat('where')) { partial = true; where = cur.rest(); tail.push(...tokensFor('where'), ...unwrap(where)); cur.i = cur.t.length; continue; }
    throw new Unreadable(`CREATE INDEX: ${render(cur.rest())}`);
  }
  const elementText = elements.flatMap((el, k) => {
    let t = unwrap(el);
    if (plain(t[t.length - 1], 'asc')) t = t.slice(0, -1);
    return [...(k ? [{ t: 'op', v: ',' }] : []), ...t];
  });
  const def = [...(unique ? tokensFor('unique') : []), ...tokensFor(`using ${method}`), { t: 'op', v: '(' }, ...elementText, { t: 'op', v: ')' }, ...tail];
  const uses = [...new Set([...inner, ...tail].filter((tk) => tk.t === 'id').map((tk) => tk.v))];
  // Plain columns only (for USING INDEX): each element one name, nothing else.
  const plainCols = !partial && method === 'btree' && elements.every((el) => el.length === 1 && el[0].t === 'id') ? elements.map((el) => el[0].v) : null;
  // What pg_get_indexdef and pg_get_expr would print, read by indexText.
  const shape = { method, elements, include, nullsNotDistinct, options, where };
  return { unique, name, ifNotExists, table, def, elements, include, uses, plainCols, shape };
}

const AREA_WORDS = /\b(alter table|create (unique )?index|drop index|alter index|create table|drop table|rename|primary key|unique|exclude)\b/;

/**
 * Apply one statement to the tree. `ctx` carries the DO block's guards, for
 * the printed reason.
 */
function apply(tree, tokens, ctx = {}) {
  const cur = new Cursor(tokens);
  const text = () => render(tokens).slice(0, 400);
  const refuse = (why) => { throw new Unreadable(`${why}: ${text()}`); };
  const q = () => { const n = cur.qname(); if (typeof n !== 'string') refuse(n ? `an unqualified table ${n.unqualified}` : 'no table name'); return n; };

  if (cur.eat('do')) {
    // A DO run from inside another (through EXECUTE): read both ways, as applyTop does; two outcomes cannot be kept here.
    const other = tree.clone();
    other.guarded = tree.guarded;
    if (!applyDo(tree, cur.rest(), ctx, 'true')) return;
    applyDo(other, cur.rest(), ctx, 'false');
    if (fingerprint(tree) !== fingerprint(other)) throw new Unreadable('a DO block run from inside another, whose keys or columns depend on a condition this reader cannot read');
    markDifferentConstraints(tree, other);
    return;
  }

  if (cur.eat('create')) {
    cur.eat('or', 'replace');
    cur.eat('unlogged');
    if (cur.eat('table')) {
      const ifNotExists = cur.eat('if', 'not', 'exists');
      const name = q();
      const inner = cur.group();
      if (!inner) refuse('CREATE TABLE without a column list (AS, OF, PARTITION OF)');
      while (!cur.done()) {
        if (cur.eat('with')) { cur.group(); continue; }
        if (cur.eat('tablespace')) { cur.name(); continue; }
        refuse('CREATE TABLE with INHERITS, PARTITION BY or another clause');
      }
      const columns = [];
      const constraints = [];
      for (const el of splitTop(inner)) {
        const head = el[0];
        if (['constraint', 'primary', 'unique', 'exclude', 'check', 'foreign'].some((w) => plain(head, w))) constraints.push(parseTableConstraint(el));
        else if (plain(head, 'like')) refuse('CREATE TABLE (LIKE ...)');
        else { const col = parseColumn(el); columns.push(col); constraints.push(...col.constraints); }
      }
      tree.createTable(name, ifNotExists, columns, constraints);
      return;
    }
    const at = cur.i;
    if (cur.is('unique', 'index') || cur.is('index')) {
      const ix = parseIndex(cur);
      tree.createIndex(ix, ix.name, ix.ifNotExists, ix.table.split('.')[0]);
      return;
    }
    cur.i = at;
    if (cur.eat('domain')) {
      // CREATE DOMAIN d AS type [DEFAULT x] [CONSTRAINT n] NOT NULL | CHECK (...): a column of it is required if NOT NULL.
      const n = cur.qname();
      const dname = typeof n === 'string' ? n.split('.')[1] : n?.unqualified;
      const rest = cur.rest();
      const dflt = rest.findIndex((tk) => plain(tk, 'default'));
      const notNull = rest.some((tk, k) => plain(tk, 'not') && plain(rest[k + 1], 'null'));
      tree.domains.set(dname, { notNull, hasDefault: dflt >= 0 && !isNullExpr(new Cursor(rest.slice(dflt + 1)).until(['constraint', 'not', 'null', 'check', 'collate'])) });
      tree.consUnknown.elsewhere = true;
      return;
    }
    if (cur.eat('constraint', 'trigger')) {
      // A constraint trigger is a row in pg_constraint too.
      const on = tokens.findIndex((tk) => plain(tk, 'on'));
      const tq = on > 0 ? new Cursor(tokens.slice(on + 1)).qname() : null;
      if (typeof tq === 'string') tree.consUnknown.added.add(tq); else tree.consUnknown.all = true;
      return;
    }
    cur.eat('temporary'); cur.eat('temp'); cur.eat('recursive');
    if (cur.eat('materialized', 'view') || cur.eat('view') || cur.eat('sequence') || cur.eat('foreign', 'table') || cur.eat('type')) {
      cur.eat('if', 'not', 'exists');
      const n = cur.qname();
      if (typeof n === 'string') tree.otherRels.add(n);
      return;
    }
    return; // functions, triggers, schemas, policies, extensions: outside this area
  }

  if (cur.eat('drop', 'table')) {
    const ifExists = cur.eat('if', 'exists');
    for (const part of splitTop(cur.rest())) {
      const c = new Cursor(part.filter((tk) => !plain(tk, 'cascade') && !plain(tk, 'restrict')));
      const n = c.qname();
      if (typeof n !== 'string') refuse('DROP TABLE of an unqualified name');
      tree.dropTable(n, ifExists);
    }
    return;
  }

  if (cur.eat('drop', 'index')) {
    cur.eat('concurrently');
    const ifExists = cur.eat('if', 'exists');
    for (const part of splitTop(cur.rest())) {
      const c = new Cursor(part.filter((tk) => !plain(tk, 'cascade') && !plain(tk, 'restrict')));
      const n = c.qname();
      if (typeof n !== 'string') refuse('DROP INDEX of an unqualified name');
      tree.dropIndex(n, ifExists);
    }
    return;
  }

  if (cur.eat('alter', 'index')) {
    const ifExists = cur.eat('if', 'exists');
    const n = q();
    if (cur.eat('rename', 'to')) {
      if (ifExists && !tree.indexes.has(n)) return;
      tree.renameIndex(n, cur.name());
      return;
    }
    return; // SET (...), SET TABLESPACE: no change here
  }

  if (cur.eat('alter', 'table')) {
    const ifExists = cur.eat('if', 'exists');
    cur.eat('only');
    const name = q();
    if (ifExists && !tree.tables.has(name)) return;
    if (cur.eat('rename')) {
      if (cur.eat('to')) { tree.renameTable(name, cur.name()); return; }
      if (cur.eat('constraint')) { const from = cur.name(); cur.eat('to'); tree.renameConstraint(name, from, cur.name()); return; }
      cur.eat('column');
      const from = cur.name();
      if (!cur.eat('to')) refuse('RENAME without TO');
      tree.renameColumn(name, from, cur.name());
      return;
    }
    if (cur.eat('set', 'schema')) refuse('ALTER TABLE SET SCHEMA');
    for (const action of splitTop(cur.rest())) alterAction(tree, name, action, refuse);
    return;
  }

  if (cur.eat('comment') || cur.eat('grant') || cur.eat('revoke') || cur.eat('insert') || cur.eat('update') || cur.eat('delete')
    || cur.eat('select') || cur.eat('lock') || cur.eat('set') || cur.eat('reset') || cur.eat('begin') || cur.eat('commit')
    || cur.eat('analyze') || cur.eat('vacuum') || cur.eat('notify') || cur.eat('truncate') || cur.eat('with')) return;

  if (cur.is('drop', 'domain') || cur.is('alter', 'domain')) {
    const drop = cur.eat('drop', 'domain');
    if (!drop) cur.eat('alter', 'domain');
    if (drop) {
      cur.eat('if', 'exists');
      if (tokens.some((tk) => plain(tk, 'cascade'))) refuse('DROP DOMAIN ... CASCADE takes columns with it');
      for (const part of splitTop(cur.rest())) { const n = new Cursor(part).qname(); tree.domains.delete(typeof n === 'string' ? n.split('.')[1] : n?.unqualified); }
      return;
    }
    const n = cur.qname();
    const d = tree.domains.get(typeof n === 'string' ? n.split('.')[1] : n?.unqualified);
    if (!d) refuse('ALTER DOMAIN of a domain this reader does not know');
    if (cur.eat('set', 'not', 'null')) d.notNull = true;
    else if (cur.eat('drop', 'not', 'null')) d.notNull = false;
    else if (cur.eat('set', 'default')) d.hasDefault = !isNullExpr(cur.rest());
    else if (cur.eat('drop', 'default')) d.hasDefault = false;
    else if (AREA_WORDS.test(text()) || cur.is('rename')) refuse('an ALTER DOMAIN this reader does not know');
    return;
  }

  if (cur.eat('drop') || cur.eat('alter')) {
    // DROP/ALTER of a view, function, trigger, type, policy, sequence, schema, extension, role.
    if (cur.is('table') || cur.is('index')) refuse('an unread DROP/ALTER');
    const kind = render(tokens.slice(1, 3));
    // CASCADE from a schema, type, sequence, function or extension can take columns, defaults or keys with it.
    if (plain(tokens[0], 'drop') && tokens.some((tk) => plain(tk, 'cascade'))
      && !/^(view|materialized view|trigger|policy|rule|publication|subscription|role|owned|event trigger)\b/.test(kind)) {
      refuse('DROP ... CASCADE of something that columns, defaults or keys can depend on');
    }
    if (plain(tokens[0], 'alter') && /^(view|materialized view|sequence)\b/.test(kind)) {
      const r = tokens.findIndex((tk, k) => plain(tk, 'rename') && plain(tokens[k + 1], 'to'));
      const n = new Cursor(tokens.slice(plain(tokens[1], 'materialized') ? 3 : 2).filter((tk) => !plain(tk, 'if') && !plain(tk, 'exists'))).qname();
      if (r > 0 && typeof n === 'string' && tokens[r + 2]?.t === 'id') tree.otherRels.add(`${n.split('.')[0]}.${tokens[r + 2].v}`);
    }
    return;
  }
  if (AREA_WORDS.test(render(tokens))) refuse('a statement this reader does not know');
}

function alterAction(tree, name, action, refuse) {
  const cur = new Cursor(action);
  if (cur.eat('add')) {
    if (cur.is('constraint') || cur.is('primary') || cur.is('unique') || cur.is('exclude') || cur.is('check') || cur.is('foreign')) {
      const rest = cur.rest().filter((tk) => !plain(tk, 'valid') || true);
      const notValid = rest.length >= 2 && plain(rest[rest.length - 2], 'not') && plain(rest[rest.length - 1], 'valid');
      const c = parseTableConstraint(notValid ? rest.slice(0, -2) : rest);
      tree.addConstraint(name, c);
      return;
    }
    cur.eat('column');
    const ifNotExists = cur.eat('if', 'not', 'exists');
    tree.addColumn(name, parseColumn(cur.rest()), ifNotExists);
    return;
  }
  if (cur.eat('drop')) {
    if (cur.eat('constraint')) {
      const ifExists = cur.eat('if', 'exists');
      tree.dropConstraint(name, cur.name(), ifExists);
      return;
    }
    cur.eat('column');
    const ifExists = cur.eat('if', 'exists');
    tree.dropColumn(name, cur.name(), ifExists);
    return;
  }
  if (cur.eat('alter')) {
    if (cur.eat('constraint')) return; // DEFERRABLE and the like
    cur.eat('column');
    const col = cur.name();
    if (cur.eat('set', 'not', 'null')) return tree.alterColumn(name, col, { notNull: true });
    if (cur.eat('drop', 'not', 'null')) return tree.alterColumn(name, col, { notNull: false });
    if (cur.eat('set', 'default')) return tree.alterColumn(name, col, { hasDefault: !isNullExpr(cur.rest()) });
    if (cur.eat('drop', 'default')) return tree.alterColumn(name, col, { hasDefault: false });
    if (cur.eat('set', 'data', 'type') || cur.eat('type')) { const ty = cur.until(['using', 'collate']); return tree.alterColumn(name, col, { type: normalizeType(ty), typeName: typeName(ty) }); }
    // An identity column counts as having a default for inserts, but has no pg_attrdef entry: atthasdef is false.
    if (cur.eat('add', 'generated')) return tree.alterColumn(name, col, { hasDefault: true, identity: true });
    if (cur.eat('set', 'generated')) return tree.alterColumn(name, col, { hasDefault: true });
    if (cur.eat('drop', 'identity')) return tree.alterColumn(name, col, { hasDefault: false, identity: false });
    if (cur.eat('drop', 'expression')) return tree.alterColumn(name, col, { hasDefault: false });
    if (cur.eat('set', 'statistics') || cur.eat('set', 'storage') || cur.eat('set') || cur.eat('reset')) return;
    refuse('an ALTER COLUMN this reader does not know');
  }
  if (cur.eat('validate', 'constraint')) return;
  if (cur.eat('enable') || cur.eat('disable') || cur.eat('force') || cur.eat('no', 'force') || cur.eat('owner') || cur.eat('set')
    || cur.eat('reset') || cur.eat('replica') || cur.eat('cluster')) return;
  refuse('an ALTER TABLE action this reader does not know');
}

// ---------------------------------------------------------------- DO blocks

/** The keys and columns this reader compares, as one string: to see whether a statement changed any of it. */
function fingerprint(tree) {
  const cols = [...tree.tables].map(([q, t]) => [q, [...t.columns], [...t.cons].filter(([, c]) => c.index).map(([n, c]) => [n, c.kind, render(c.def)])]);
  const ixs = [...tree.indexes].map(([q, ix]) => [q, ix.table, ix.unique, render(ix.def)]);
  return JSON.stringify([cols.map(([q, c, k]) => [q, c.map(([n, v]) => [n, v.type, v.notNull, v.hasDefault, v.identity]), k]), ixs, [...tree.domains]]);
}

/** Every constraint, by table: to see which tables a statement under an unknown condition touched. */
function constraintsByTable(tree) {
  const out = new Map();
  for (const [q, t] of tree.tables) out.set(q, JSON.stringify([...t.cons].map(([n, c]) => [n, c.kind, render(c.def)])));
  return out;
}

/**
 * A DO body as a list of events: block, branch and loop words, and the
 * statements between them. PL/pgSQL words come at the start of a piece
 * between semicolons, or after THEN, ELSE, LOOP or BEGIN.
 */
function doEvents(body) {
  const events = [];
  let inDeclare = false;
  for (const piece of statements(lex(body))) {
    const c = new Cursor(piece);
    for (;;) {
      if (c.done()) break;
      if (isOp(c.peek(), '<<')) { c.i += 1; c.name(); c.op('>>'); continue; }
      if (c.eat('declare')) { inDeclare = true; continue; }
      if (c.eat('begin')) { inDeclare = false; events.push({ k: 'begin' }); continue; }
      if (inDeclare) { c.i = c.t.length; break; }
      if (c.eat('end', 'if')) { events.push({ k: 'endif' }); continue; }
      if (c.eat('end', 'loop')) { events.push({ k: 'endloop' }); c.name(); continue; }
      if (c.eat('end', 'case')) { events.push({ k: 'endcase' }); continue; }
      if (c.eat('end')) { events.push({ k: 'end' }); c.name(); continue; }
      if (c.eat('if')) { events.push({ k: 'if', cond: c.until(['then']) }); c.eat('then'); continue; }
      if (c.eat('elsif') || c.eat('elseif')) { events.push({ k: 'elsif', cond: c.until(['then']) }); c.eat('then'); continue; }
      if (c.eat('else')) { events.push({ k: 'else' }); continue; }
      if (c.eat('exception')) { events.push({ k: 'exception' }); continue; }
      if (c.eat('when')) { events.push({ k: 'when', cond: c.until(['then']) }); c.eat('then'); continue; }
      if (c.eat('case')) { events.push({ k: 'case' }); c.until(['when'], false); continue; }
      if (c.eat('for')) {
        const loopVar = c.name();
        c.eat('in');
        const query = c.until(['loop']);
        c.eat('loop');
        events.push({ k: 'loop', loopVar, query });
        continue;
      }
      if (c.eat('foreach') || c.eat('while')) { c.until(['loop']); c.eat('loop'); events.push({ k: 'loop', query: [] }); continue; }
      if (c.eat('loop')) { events.push({ k: 'loop', query: [] }); continue; }
      break;
    }
    if (!c.done()) events.push({ k: 'stmt', tokens: c.rest() });
  }
  return events;
}

const and3 = (a, b) => (a === false || b === false ? false : a === true && b === true ? true : null);
const or3 = (a, b) => (a === true || b === true ? true : a === false && b === false ? false : null);

/** What a qualified relation name is in this tree: table, index, none, or null (cannot tell). */
function relKind(tree, q) {
  if (typeof q !== 'string' || !q.includes('.')) return null;
  if (tree.tables.has(q)) return 'table';
  if (tree.indexes.has(q)) return 'index';
  if (tree.otherRels.has(q)) return null; // a view, sequence or type: only its name is known
  return 'none';
}

/** A name inside a string, as to_regclass and ::regclass read it. */
function regName(text) {
  if (/["\s]/.test(text)) return null;
  return text.toLowerCase();
}

/**
 * A condition of IF, read against the tree: true, false, or null (this reader
 * cannot tell). Only lookups of the catalog for tables, indexes, columns and
 * constraints are read; anything else is null.
 */
export function evalCond(tree, tokens) {
  if (tokens.some((tk) => plain(tk, 'between'))) return null;
  let i = 0;
  const peek = (k = 0) => tokens[i + k];
  const atEnd = () => i >= tokens.length || plain(peek(), 'and') || plain(peek(), 'or') || isOp(peek(), ')');
  const skipTerm = () => {
    let depth = 0;
    for (; i < tokens.length; i += 1) {
      if (isOp(tokens[i], '(')) depth += 1;
      if (isOp(tokens[i], ')')) { if (depth === 0) break; depth -= 1; }
      if (depth === 0 && (plain(tokens[i], 'and') || plain(tokens[i], 'or'))) break;
    }
    return null;
  };
  const group = () => {
    const c = new Cursor(tokens);
    c.i = i;
    const inner = c.group();
    i = c.i;
    return inner;
  };
  function primary() {
    if (plain(peek(), 'not')) { i += 1; const v = primary(); return v === null ? null : !v; }
    let v = null;
    if (isOp(peek(), '(')) v = evalCond(tree, group());
    else if (plain(peek(), 'exists') && isOp(peek(1), '(')) { i += 1; v = evalExists(tree, group()); }
    else if (plain(peek(), 'to_regclass') && isOp(peek(1), '(') && peek(2)?.t === 'str' && isOp(peek(3), ')') && plain(peek(4), 'is')) {
      const kind = relKind(tree, regName(peek(2).v));
      i += 5;
      const not = plain(peek(), 'not');
      if (not) i += 1;
      if (!plain(peek(), 'null')) return skipTerm();
      i += 1;
      v = kind === null ? null : (kind === 'none') !== not;
    } else return skipTerm();
    if (!atEnd()) return skipTerm();
    return v;
  }
  function conj() { let v = primary(); while (plain(peek(), 'and')) { i += 1; v = and3(v, primary()); } return v; }
  function disj() { let v = conj(); while (plain(peek(), 'or')) { i += 1; v = or3(v, conj()); } return v; }
  const v = disj();
  return i === tokens.length ? v : null;
}

/** `exists (select ... from <catalog> where a = 'x' and ...)`: true, false or null. */
function evalExists(tree, inner) {
  const c = new Cursor(inner);
  if (!c.eat('select')) return null;
  c.until(['from']);
  if (!c.eat('from')) return null;
  if (c.is('pg_index') || (plain(c.peek(), 'pg_catalog') && isOp(c.peek(1), '.') && plain(c.peek(2), 'pg_index'))) return evalIndexRow(tree, c);
  let rel = c.name();
  if (isOp(c.peek(), '.')) { c.i += 1; rel = `${rel}.${c.name()}`; }
  rel = rel?.replace(/^pg_catalog\./, '');
  let alias = null;
  if (c.eat('as')) alias = c.name();
  else if (c.peek()?.t === 'id' && !plain(c.peek(), 'where')) alias = c.name();
  const where = c.done() ? [] : (c.eat('where') ? c.rest() : null);
  if (where === null) return null;
  // Predicates joined by AND only; each is col = value, col in (values), [not] col.
  const preds = [];
  let cur = [];
  let depth = 0;
  for (const tk of where) {
    if (isOp(tk, '(')) depth += 1;
    if (isOp(tk, ')')) depth -= 1;
    if (depth === 0 && plain(tk, 'or')) return null;
    if (depth === 0 && plain(tk, 'and')) { preds.push(cur); cur = []; } else cur.push(tk);
  }
  if (cur.length) preds.push(cur);
  const want = new Map();
  const colOf = (t, k) => {
    if (t[k]?.t !== 'id') return null;
    if (isOp(t[k + 1], '.') && t[k + 2]?.t === 'id') return (t[k].v === alias || t[k].v === rel.split('.').pop()) ? [t[k + 2].v, k + 3] : null;
    return [t[k].v, k + 1];
  };
  const valueOf = (t) => {
    if (t.length === 1 && t[0].t === 'str') return { str: t[0].v };
    if (t.length === 3 && t[0].t === 'str' && isOp(t[1], '::') && plain(t[2], 'regclass')) return { reg: regName(t[0].v), strict: true };
    if (t.length === 4 && plain(t[0], 'to_regclass') && isOp(t[1], '(') && t[2].t === 'str' && isOp(t[3], ')')) return { reg: regName(t[2].v), strict: false };
    return null;
  };
  for (const p of preds) {
    if (plain(p[0], 'not') && p.length >= 2) {
      const col = colOf(p, 1);
      if (!col || col[1] !== p.length) return null;
      want.set(col[0], [{ bool: false }]);
      continue;
    }
    const col = colOf(p, 0);
    if (!col) return null;
    const [name, k] = col;
    if (k === p.length) { want.set(name, [{ bool: true }]); continue; }
    if (isOp(p[k], '=')) {
      const v = valueOf(p.slice(k + 1));
      if (!v || want.has(name)) return null;
      want.set(name, [v]);
      continue;
    }
    if (plain(p[k], 'in') && isOp(p[k + 1], '(') && isOp(p[p.length - 1], ')')) {
      const vs = splitTop(p.slice(k + 2, -1)).map(valueOf);
      if (vs.some((v) => !v || !('str' in v)) || want.has(name)) return null;
      want.set(name, vs);
      continue;
    }
    return null;
  }
  const only = (...names) => [...want.keys()].every((n) => names.includes(n));
  const strs = (n) => (want.has(n) ? want.get(n).map((v) => v.str) : null);
  /** The table a regclass value names; undefined when the lookup itself is false. */
  const regTable = (n) => {
    const [v] = want.get(n);
    if (!('reg' in v)) return null;
    const kind = relKind(tree, v.reg);
    if (kind === 'table') return v.reg;
    if (kind === 'none' && !v.strict) return undefined; // to_regclass gives null: no row matches
    return null;
  };

  if (rel === 'pg_constraint') {
    if (!only('conname', 'conrelid', 'contype')) return null;
    if (strs('conname')?.some((s) => s === undefined) || strs('contype')?.some((s) => s === undefined)) return null;
    let tables = [...tree.tables.keys()];
    if (want.has('conrelid')) {
      const q = regTable('conrelid');
      if (q === undefined) return false;
      if (q === null) return null;
      tables = [q];
    }
    const names = strs('conname');
    const kinds = strs('contype');
    const u = tree.consUnknown;
    let unknown = !want.has('conrelid') && u.elsewhere;
    for (const q of tables) {
      const gone = u.all || u.gone.has(q);
      const added = u.all || u.added.has(q);
      for (const [n, con] of tree.tables.get(q).cons) {
        if ((names && !names.includes(n)) || (kinds && !kinds.includes(con.kind))) continue;
        if (u.names.has(`${q}.${n}`) || (gone && (con.kind === 'c' || con.kind === 'f'))) { unknown = true; continue; }
        return true;
      }
      // Not found: still unknown where checks, foreign keys or constraint triggers of names not known may have been added.
      if (added && (!kinds || kinds.some((x) => !['p', 'u', 'x'].includes(x)))) unknown = true;
      if (names && names.some((n) => u.names.has(`${q}.${n}`))) unknown = true;
    }
    return unknown ? null : false;
  }
  if (rel === 'pg_attribute') {
    if (!only('attrelid', 'attname', 'attisdropped', 'attnotnull', 'atthasdef') || !want.has('attrelid') || !want.has('attname')) return null;
    if (want.has('attisdropped') && want.get('attisdropped')[0].bool !== false) return null;
    const q = regTable('attrelid');
    if (q === undefined) return false;
    if (q === null) return null;
    const names = strs('attname');
    if (!names || names.some((s) => s === undefined || SYSTEM_COLUMNS.has(s))) return null;
    const flag = (n) => (want.has(n) ? want.get(n)[0].bool : undefined);
    const nn = flag('attnotnull');
    const hd = flag('atthasdef');
    if ((want.has('attnotnull') && typeof nn !== 'boolean') || (want.has('atthasdef') && typeof hd !== 'boolean')) return null;
    // atthasdef: a pg_attrdef entry, which a default, a serial or a generated expression has and an identity has not.
    return names.some((n) => { const col = tree.tables.get(q).columns.get(n); return col && (nn === undefined || col.notNull === nn) && (hd === undefined || (col.hasDefault && !col.identity) === hd); });
  }
  if (rel === 'information_schema.columns' || rel === 'information_schema.tables') {
    const isCols = rel.endsWith('columns');
    if (!only('table_schema', 'table_name', ...(isCols ? ['column_name', 'is_nullable'] : []))) return null;
    const [schema] = strs('table_schema') ?? [];
    const [table] = strs('table_name') ?? [];
    if (!schema || !table || (strs('table_schema').length !== 1) || (strs('table_name').length !== 1)) return null;
    const kind = relKind(tree, `${regName(schema)}.${regName(table)}`);
    if (kind === 'none' || kind === 'index') return false;
    if (kind !== 'table') return null;
    if (!isCols) return true;
    const names = strs('column_name');
    const nullable = strs('is_nullable');
    if (nullable && (nullable.length !== 1 || !['YES', 'NO'].includes(nullable[0]))) return null;
    const t = tree.tables.get(`${schema}.${table}`);
    return [...t.columns].some(([n, col]) => (!names || names.includes(n)) && (!nullable || (nullable[0] === 'NO') === col.notNull));
  }
  if (rel === 'pg_indexes') {
    if (!only('schemaname', 'tablename', 'indexname') || !want.has('schemaname') || !want.has('indexname')) return null;
    const [schema] = strs('schemaname');
    const found = strs('indexname').some((n) => {
      const ix = tree.indexes.get(`${schema}.${n}`);
      return ix && (!want.has('tablename') || strs('tablename').includes(ix.table.split('.')[1]));
    });
    return found;
  }
  return null;
}

// ---------------------------------------------------------------- an index as the catalog prints it

/** Keywords quote_identifier quotes (kwlist.h, Postgres 16: every category but unreserved). */
const QUOTED_KEYWORDS = new Set((
  'all analyse analyze and any array as asc asymmetric authorization between bigint binary bit boolean both case ' +
  'cast char character check coalesce collate collation column concurrently constraint create cross ' +
  'current_catalog current_date current_role current_schema current_time current_timestamp current_user dec ' +
  'decimal default deferrable desc distinct do else end except exists extract false fetch float for foreign ' +
  'freeze from full grant greatest group grouping having ilike in initially inner inout int integer intersect ' +
  'interval into is isnull join json_array json_arrayagg json_object json_objectagg lateral leading least left ' +
  'like limit localtime localtimestamp national natural nchar none normalize not notnull null nullif numeric ' +
  'offset on only or order out outer overlaps overlay placing position precision primary real references ' +
  'returning right row select session_user setof similar smallint some substring symmetric system_user table ' +
  'tablesample then time timestamp to trailing treat trim true union unique user using values varchar variadic ' +
  'verbose when where window with xmlattributes xmlconcat xmlelement xmlexists xmlforest xmlnamespaces xmlparse ' +
  'xmlpi xmlroot xmlserialize xmltable'
).split(/\s+/).filter(Boolean));

/** quote_identifier (ruleutils.c). */
function quoteIdent(name) {
  return /^[a-z_][a-z0-9_]*$/.test(name) && !QUOTED_KEYWORDS.has(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

/**
 * An index predicate as a tree of AND, OR, NOT, IS [NOT] NULL and bare
 * columns, nested as gram.y builds it: a run of ANDs (or ORs) is one node only
 * when it grows on the left. null for anything else.
 */
function predicateNode(tokens) {
  let i = 0;
  const peek = () => tokens[i];
  const word = (tk) => tk && tk.t === 'id' && !tk.q;
  function primary() {
    let node;
    if (isOp(peek(), '(')) {
      const c = new Cursor(tokens);
      c.i = i;
      const g = c.group();
      i = c.i;
      node = predicateNode(g);
      if (!node) return null;
    } else {
      const tk = peek();
      if (!tk || tk.t !== 'id' || (word(tk) && QUOTED_KEYWORDS.has(tk.v))) return null;
      i += 1;
      node = { col: tk.v };
    }
    if (plain(peek(), 'is')) {
      if (!node.col) return null;
      i += 1;
      const not = plain(peek(), 'not');
      if (not) i += 1;
      if (!plain(peek(), 'null')) return null;
      i += 1;
      node = { isNull: node.col, not };
    }
    return node;
  }
  function negation() {
    if (!plain(peek(), 'not')) return primary();
    i += 1;
    const n = negation();
    return n && { negate: n };
  }
  function chain(op, next) {
    let n = next();
    while (n && plain(peek(), op)) {
      i += 1;
      const r = next();
      if (!r) return null;
      n = n[op] ? { [op]: [...n[op], r] } : { [op]: [n, r] };
    }
    return n;
  }
  const node = chain('or', () => chain('and', negation));
  return node && i === tokens.length ? node : null;
}

/** deparse of a predicate with prettyFlags PRETTYFLAG_INDENT, as pg_get_expr and pg_get_indexdef print it. */
function predicateText(n) {
  if (n.col) return quoteIdent(n.col);
  if (n.isNull) return `(${quoteIdent(n.isNull)} IS ${n.not ? 'NOT ' : ''}NULL)`;
  if (n.negate) return `(NOT ${predicateText(n.negate)})`;
  const [op, args] = n.and ? ['AND', n.and] : ['OR', n.or];
  return `(${args.map(predicateText).join(` ${op} `)})`;
}

/**
 * What pg_get_indexdef and pg_get_expr(indpred) give for an index of the
 * tree: { def, pred } with pred null for an index that is not partial.
 * undefined when this reader cannot print it as Postgres would. The table is
 * printed both qualified and not, as search_path decides: `defs` holds both.
 */
export function indexText(iq, ix) {
  const s = ix.shape;
  if (!s || s.options) return undefined;
  const cols = [];
  for (const el of s.elements) {
    const t = plain(el[el.length - 1], 'asc') ? el.slice(0, -1) : el;
    if (t.length !== 1 || t[0].t !== 'id') return undefined;
    cols.push(quoteIdent(t[0].v));
  }
  let pred = null;
  if (s.where) {
    const node = predicateNode(s.where);
    if (!node) return undefined;
    pred = predicateText(node);
  }
  const [schema, name] = iq.split('.');
  const table = ix.table.split('.')[1];
  const def = (on) => `CREATE ${ix.unique ? 'UNIQUE ' : ''}INDEX ${quoteIdent(name)} ON ${on} USING ${s.method} (${cols.join(', ')})`
    + (s.include.length ? ` INCLUDE (${s.include.map(quoteIdent).join(', ')})` : '')
    + (s.nullsNotDistinct ? ' NULLS NOT DISTINCT' : '')
    + (pred ? ` WHERE ${pred}` : '');
  return { defs: [def(`${quoteIdent(schema)}.${quoteIdent(table)}`), def(quoteIdent(table))], pred };
}

/** LIKE with % and _; undefined for a pattern with a backslash. */
function like(text, pattern) {
  if (pattern.includes('\\')) return undefined;
  const re = pattern.split('').map((ch) => (ch === '%' ? '[\\s\\S]*' : ch === '_' ? '[\\s\\S]' : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
  return new RegExp(`^${re}$`).test(text);
}

const NULL = Symbol('SQL null');
const and4 = (a, b) => (a === false || b === false ? false : a === undefined || b === undefined ? undefined : a === NULL || b === NULL ? NULL : true);
const or4 = (a, b) => (a === true || b === true ? true : a === undefined || b === undefined ? undefined : a === NULL || b === NULL ? NULL : false);

/**
 * `exists (select ... from pg_index i join pg_class c on c.oid = i.indexrelid
 * where i.indrelid = 'schema.table'::regclass and c.relname = 'name' and ...)`.
 * The other parts may be i.indisunique, pg_get_indexdef(i.indexrelid) [NOT]
 * LIKE '...', and pg_get_expr(i.indpred, i.indrelid) [NOT] LIKE '...', the
 * last also inside coalesce(.., '...'), joined by AND, OR, NOT. true, false or
 * null (this reader cannot tell).
 */
function evalIndexRow(tree, c) {
  if (c.eat('pg_catalog')) c.i += 1;
  c.eat('pg_index');
  const aliasAfter = () => { c.eat('as'); return c.peek()?.t === 'id' && !plain(c.peek(), 'join') && !plain(c.peek(), 'inner') && !plain(c.peek(), 'on') && !plain(c.peek(), 'where') ? c.name() : null; };
  const ia = aliasAfter() ?? 'pg_index';
  c.eat('inner');
  if (!c.eat('join')) return null;
  if (plain(c.peek(), 'pg_catalog') && isOp(c.peek(1), '.')) c.i += 2;
  if (!c.eat('pg_class')) return null;
  const ca = aliasAfter() ?? 'pg_class';
  if (!c.eat('on')) return null;
  const on = c.until(['where']).map((tk) => tk.v).join(' ');
  if (on !== `${ca} . oid = ${ia} . indexrelid` && on !== `${ia} . indexrelid = ${ca} . oid`) return null;
  if (!c.eat('where')) return null;
  const parts = [];
  let cur = [];
  let depth = 0;
  for (const tk of c.rest()) {
    if (isOp(tk, '(')) depth += 1;
    if (isOp(tk, ')')) depth -= 1;
    if (depth === 0 && plain(tk, 'and')) { parts.push(cur); cur = []; } else cur.push(tk);
  }
  if (cur.length) parts.push(cur);
  const ref = (t, k, alias, col) => plain(t[k], alias) && isOp(t[k + 1], '.') && plain(t[k + 2], col);
  let table;
  let name;
  const rest = [];
  for (const p of parts) {
    if (ref(p, 0, ia, 'indrelid') && isOp(p[3], '=') && p.length === 7 && p[4].t === 'str' && isOp(p[5], '::') && plain(p[6], 'regclass') && table === undefined) table = regName(p[4].v);
    else if (ref(p, 0, ca, 'relname') && isOp(p[3], '=') && p.length === 5 && p[4].t === 'str' && name === undefined) name = p[4].v;
    else rest.push(p);
  }
  if (!table || name === undefined) return null;
  const kind = relKind(tree, table);
  if (kind !== 'table') return null; // a cast to regclass of a name that is not a table: Postgres raises, or the reader cannot tell
  const iq = `${table.split('.')[0]}.${name}`;
  const ix = tree.indexes.get(iq);
  if (!ix || ix.table !== table) return false;
  const text = indexText(iq, ix);
  if (!text) return null;

  // One row: evaluate the other parts, with SQL nulls, for each way pg_get_indexdef may print the table.
  const results = text.defs.map((def) => {
    const toks = rest.flatMap((p, k) => (k ? [{ t: 'id', v: 'and' }, ...p] : p));
    let i = 0;
    const peek = (k = 0) => toks[i + k];
    function str() {
      if (plain(peek(), 'coalesce') && isOp(peek(1), '(')) {
        i += 2;
        const a = str();
        if (!isOp(peek(), ',') || peek(1)?.t !== 'str' || !isOp(peek(2), ')')) return undefined;
        const b = peek(1).v;
        i += 3;
        return a === NULL ? b : a;
      }
      const call = (fn, args) => {
        const want = [fn, '(', ...args.flatMap((a, k) => (k ? [',', ...a] : a)), ')'];
        if (want.every((w, k) => peek(k)?.v === w)) { i += want.length; return true; }
        return false;
      };
      if (call('pg_get_indexdef', [[ia, '.', 'indexrelid']])) return def;
      if (call('pg_get_expr', [[ia, '.', 'indpred'], [ia, '.', 'indrelid']])) return text.pred ?? NULL;
      if (peek()?.t === 'str') { i += 1; return peek(-1).v; }
      return undefined;
    }
    function primary() {
      if (plain(peek(), 'not')) { i += 1; const v = primary(); return v === undefined || v === NULL ? v : !v; }
      if (isOp(peek(), '(') ) {
        i += 1;
        const v = disj();
        if (!isOp(peek(), ')')) return undefined;
        i += 1;
        return v;
      }
      if (plain(peek(), ia) && isOp(peek(1), '.') && plain(peek(2), 'indisunique')) { i += 3; return ix.unique; }
      const s = str();
      if (s === undefined) return undefined;
      const not = plain(peek(), 'not');
      if (not) i += 1;
      if (!plain(peek(), 'like') || peek(1)?.t !== 'str') return undefined;
      const pat = peek(1).v;
      i += 2;
      if (s === NULL) return NULL;
      const m = like(s, pat);
      return m === undefined ? undefined : m !== not;
    }
    function conj() { let v = primary(); while (v !== undefined && plain(peek(), 'and')) { i += 1; v = and4(v, primary()); } return v; }
    function disj() { let v = conj(); while (v !== undefined && plain(peek(), 'or')) { i += 1; v = or4(v, conj()); } return v; }
    const v = toks.length ? disj() : true;
    return i === toks.length ? v : undefined;
  });
  if (results.some((v) => v === undefined) || results[0] !== results[1]) return null;
  return results[0] === true;
}

/**
 * A query over pg_constraint whose WHERE holds, as one of its top-level AND
 * parts, contype = 'c' or 'f' (or IN of those): what it finds is a check or a
 * foreign key, never a key. Also the tables, when a part names them by
 * conrelid. null when the query is not that shape.
 */
function checksAndKeysOnly(query) {
  const c = new Cursor(query);
  const from = query.findIndex((tk) => plain(tk, 'from'));
  if (from < 0) return null;
  c.i = from + 1;
  if (c.name() !== 'pg_constraint' && !(isOp(c.peek(), '.') && (c.i += 1) && c.name() === 'pg_constraint')) return null;
  c.eat('as');
  const alias = c.peek()?.t === 'id' && !['where', 'join', 'inner', 'left'].some((w) => plain(c.peek(), w)) ? c.name() : null;
  // Inner and left joins keep only rows of pg_constraint, fewer or repeated: what it finds is still what the WHERE allows.
  while (c.is('join') || c.is('inner', 'join') || c.is('left', 'join') || c.is('left', 'outer', 'join')) {
    if (!c.eat('inner')) { c.eat('left'); c.eat('outer'); }
    c.eat('join');
    c.until(['join', 'inner', 'left', 'where', 'right', 'full', 'cross', 'natural', ','], false);
  }
  if (!c.eat('where')) return null;
  const parts = [];
  let cur = [];
  let depth = 0;
  for (const tk of c.rest()) {
    if (isOp(tk, '(')) depth += 1;
    if (isOp(tk, ')')) depth -= 1;
    if (depth === 0 && (plain(tk, 'or') || plain(tk, 'order') || plain(tk, 'limit') || plain(tk, 'union'))) { if (!plain(tk, 'or')) break; return null; }
    if (depth === 0 && plain(tk, 'and')) { parts.push(cur); cur = []; } else cur.push(tk);
  }
  if (cur.length) parts.push(cur);
  const col = (p, name) => (p[0]?.v === name && p[0].t === 'id') ? 1 : (alias && p[0]?.v === alias && isOp(p[1], '.') && p[2]?.v === name ? 3 : 0);
  let kindsOk = false;
  let tables = null;
  for (const p of parts) {
    let k = col(p, 'contype');
    if (k) {
      const vals = isOp(p[k], '=') && p.length === k + 2 ? [p[k + 1]] : (plain(p[k], 'in') && isOp(p[k + 1], '(') && isOp(p[p.length - 1], ')') ? splitTop(p.slice(k + 2, -1)).map((x) => (x.length === 1 ? x[0] : null)) : null);
      if (vals && vals.every((v) => v && v.t === 'str' && ['c', 'f'].includes(v.v))) kindsOk = true;
      continue;
    }
    k = col(p, 'conrelid');
    if (k) {
      const regs = isOp(p[k], '=') ? [p.slice(k + 1)] : (plain(p[k], 'in') && isOp(p[k + 1], '(') && isOp(p[p.length - 1], ')') ? splitTop(p.slice(k + 2, -1)) : null);
      const names = regs?.map((r) => {
        if (r.length === 3 && r[0].t === 'str' && isOp(r[1], '::') && plain(r[2], 'regclass')) return regName(r[0].v);
        if (r.length === 4 && plain(r[0], 'to_regclass') && r[2]?.t === 'str') return regName(r[2].v);
        return null;
      });
      if (names && names.every((n) => n && n.includes('.'))) tables = names;
    }
  }
  return kindsOk ? { tables } : null;
}

const SYSTEM_COLUMNS = new Set(['ctid', 'xmin', 'xmax', 'cmin', 'cmax', 'tableoid']);

/**
 * Run a DO block. A condition this reader can read picks the branch, as
 * Postgres would. A condition it cannot read (rows, variables, an index's
 * predicate text) is read as true when `assume` is 'true' and as false when it
 * is 'false': a loop then runs once or not at all; a block with an EXCEPTION
 * part runs its body, or its handler instead. readTree runs a block both ways
 * when the two differ, and keeps both outcomes. Two ways cover every case only
 * when one such decision changes keys or columns, with no other undecided
 * condition inside it, and not in a loop or CASE: anything more is a stop.
 * RAISE EXCEPTION is read as not raised: a tree whose migration raised was
 * never applied, so neither side of a go-back is such a tree.
 * Returns whether any condition this reader could not read was met.
 */
function applyDo(tree, rest, ctx, assume = 'true') {
  const cur = new Cursor(rest);
  if (cur.eat('language')) { const lang = cur.name(); if (lang !== 'plpgsql') throw new Unreadable(`a DO block in ${lang}`); }
  const body = cur.peek();
  if (!body || body.t !== 'str' || cur.t.length !== cur.i + 1) throw new Unreadable('a DO block whose body is not one string');
  const events = doEvents(body.v);
  const withHandler = new Set();
  {
    const open = [];
    events.forEach((e, k) => {
      if (e.k === 'begin') open.push(k);
      if (e.k === 'exception' && open.length) withHandler.add(open[open.length - 1]);
      if (e.k === 'end') open.pop();
    });
  }
  const taken = assume === 'true';
  const frames = [];
  const vars = new Map();
  let undecided = false;
  /** the open stretch under an undecided condition: { snap, cause, nested } */
  let region = null;
  let changed = 0;
  const unknownOpen = () => frames.some((f) => f.unknown);
  /** Under an undecided condition, a statement that finds nothing to act on does nothing, as a guard would. */
  const runOne = (stmt) => {
    const wasGuarded = tree.guarded;
    tree.guarded = wasGuarded || unknownOpen();
    try { apply(tree, stmt, ctx); } finally { tree.guarded = wasGuarded; }
  };
  /** RETURN reached under an undecided condition (taken this way), or seen in a branch skipped that way */
  let returned = false;
  let undecidedReturn = false;
  const status = () => (returned || frames.some((f) => f.state === false) ? 'skip' : 'run');
  const openRegion = (cause) => {
    undecided = true;
    if (region) { region.nested = true; return; }
    region = { snap: fingerprint(tree), cause };
  };
  const closeRegion = () => {
    if (!region || unknownOpen()) return;
    if (fingerprint(tree) !== region.snap) {
      if (region.cause === 'loop' || region.cause === 'case') {
        throw new Unreadable(`keys or columns change inside ${region.cause === 'loop' ? 'a loop' : 'a CASE'} whose runs this reader cannot tell`);
      }
      if (region.nested) throw new Unreadable('keys or columns change under a condition this reader cannot read, with another such condition inside it');
      changed += 1;
      if (changed > 1) throw new Unreadable('keys or columns change under two conditions this reader cannot read in one DO block');
    }
    region = null;
  };
  /** state of a frame for a condition value: true, false, or undecided (taken or not, by `assume`). */
  const decide = (v, cause) => {
    if (v !== null) return { state: v, unknown: false };
    openRegion(cause);
    return { state: taken, unknown: true };
  };
  for (let k = 0; k < events.length; k += 1) {
    const e = events[k];
    const st = status();
    if (e.k === 'begin') {
      if (withHandler.has(k) && st === 'run') frames.push({ k: 'block', ...decide(null, 'block') });
      else frames.push({ k: 'block', state: true, unknown: false });
      continue;
    }
    if (e.k === 'exception') {
      // The handler runs instead of the body: the other way round from the body.
      const f = frames[frames.length - 1];
      if (f && f.unknown) {
        f.unknown = false; closeRegion();
        f.unknown = true; f.state = !taken;
        if (status() === 'run') openRegion('handler');
      } else if (f) f.state = false; // a body that ran: its handler did not
      continue;
    }
    if (e.k === 'when') continue;
    if (e.k === 'end') { frames.pop(); closeRegion(); continue; }
    if (e.k === 'if') {
      if (st === 'skip') { frames.push({ k: 'if', state: false, unknown: false, done: true }); continue; }
      const d = decide(evalCond(tree, e.cond), 'if');
      frames.push({ k: 'if', ...d, done: d.state === true });
      continue;
    }
    if (e.k === 'elsif' || e.k === 'else') {
      const f = frames[frames.length - 1];
      if (!f || f.k !== 'if') {
        if (e.k === 'else' && f && f.k === 'case') continue;
        throw new Unreadable('a DO block whose IF and END IF this reader cannot match');
      }
      frames.pop();
      const outer = status();
      closeRegion();
      if (f.done || outer === 'skip') { frames.push({ ...f, state: false, unknown: false }); continue; }
      const d = e.k === 'else' ? { state: true, unknown: false } : decide(evalCond(tree, e.cond), 'if');
      frames.push({ k: 'if', ...d, done: d.state === true });
      continue;
    }
    if (e.k === 'endif' || e.k === 'endloop' || e.k === 'endcase') { frames.pop(); closeRegion(); continue; }
    if (e.k === 'loop') {
      if (st === 'skip') frames.push({ k: 'loop', state: false, unknown: false, loopVar: e.loopVar, query: e.query });
      else frames.push({ k: 'loop', ...decide(null, 'loop'), loopVar: e.loopVar, query: e.query });
      continue;
    }
    if (e.k === 'case') {
      if (st === 'skip') frames.push({ k: 'case', state: false, unknown: false });
      else frames.push({ k: 'case', ...decide(null, 'case') });
      continue;
    }
    // a statement
    const stmt = e.tokens;
    const head = stmt[0]?.t === 'id' && !stmt[0].q ? stmt[0].v : null;
    if (st === 'skip') {
      if (head === 'return' && !returned && frames.some((f) => f.unknown)) undecidedReturn = true;
      continue;
    }
    if (head === 'return') {
      if (!unknownOpen()) break;
      // Taken this way, the rest of the block does not run; the other way it does.
      returned = true;
      undecidedReturn = true;
      continue;
    }
    if (head === 'exit' || head === 'continue') {
      if (!frames.some((f) => f.k === 'loop')) throw new Unreadable(`${head.toUpperCase()} outside a loop`);
      continue;
    }
    if (head === 'execute') { applyExecute(tree, stmt, frames, vars, runOne); continue; }
    if (head === 'select') {
      const into = stmt.findIndex((tk) => plain(tk, 'into'));
      if (into > 0 && stmt[into + 1]?.t === 'id') vars.set(stmt[into + 1].v, stmt);
    }
    const isDdl = ['alter', 'create', 'drop', 'comment', 'grant', 'revoke', 'lock', 'do'].includes(head);
    if (!isDdl) {
      if (AREA_WORDS.test(render(stmt)) && !['raise', 'perform', 'select', 'insert', 'update', 'delete', 'null', 'get', 'assert'].includes(head)
        && !(stmt[1] && isOp(stmt[1], ':='))) {
        throw new Unreadable(`a statement in a DO block this reader does not know: ${render(stmt).slice(0, 300)}`);
      }
      continue;
    }
    runOne(stmt);
  }
  while (frames.length) { frames.pop(); }
  closeRegion();
  // An early RETURN is one undecided choice already; a key or column change under another is a second.
  if (undecidedReturn && changed > 0) throw new Unreadable('keys or columns change in a DO block that may RETURN early under a condition this reader cannot read');
  return undecided;
}

/**
 * EXECUTE in a DO block. A string is read as the statements it holds, each
 * under the same conditions. format(...) is read only in three shapes outside
 * keys and columns; it then leaves that table's constraint names unknown.
 */
function applyExecute(tree, stmt, frames, vars, run) {
  const c = new Cursor(stmt.slice(1));
  if (c.peek()?.t === 'str' && c.t.length === 1) {
    let inner;
    try { inner = statements(lex(c.peek().v)); } catch (e) { throw new Unreadable(`an EXECUTE string that cannot be read: ${e.message}`); }
    for (const s of inner) run(s);
    return;
  }
  if (c.eat('format')) {
    const args = splitTop(c.group() ?? []);
    const template = args[0]?.length === 1 && args[0][0].t === 'str' ? args[0][0].v : null;
    if (template !== null && c.done()) {
      const t = template.toLowerCase().replace(/\s+/g, ' ').trim();
      if (/^comment on /.test(t)) return;
      const table = /^alter table (?:if exists )?(?:only )?(\S+) /.exec(t)?.[1];
      const named = table && /^[a-z_][a-z0-9_$]*\.[a-z_][a-z0-9_$]*$/.test(table) ? table : null;
      const forTables = (tables, how) => {
        if (tables) for (const q of tables) tree.consUnknown[how].add(q);
        else tree.consUnknown.all = true;
      };
      if (/^alter table \S+ add constraint %i foreign key /.test(t)) {
        // The table from a loop row: the tables its query names as text, if it names any.
        const tableArg = args.length >= 3 ? render(args[1]) : '';
        const loop = [...frames].reverse().find((f) => f.k === 'loop' && f.loopVar && tableArg.startsWith(`${f.loopVar}.`));
        const listed = loop ? loop.query.filter((tk) => tk.t === 'str' && /^[a-z_][a-z0-9_$]*\.[a-z_][a-z0-9_$]*$/.test(tk.v)).map((tk) => tk.v) : [];
        forTables(named ? [named] : listed.length ? listed : null, 'added');
        return;
      }
      if (/^alter table \S+ drop constraint (if exists )?%i$/.test(t)) {
        // The name comes from a loop over pg_constraint, or a variable read from it.
        const arg = args[args.length - 1] ? render(args[args.length - 1]) : '';
        const loop = [...frames].reverse().find((f) => f.k === 'loop' && f.loopVar && arg.startsWith(`${f.loopVar}.`));
        const read = loop ? loop.query : vars.get(arg);
        const found = read ? checksAndKeysOnly(read) : null;
        const tableArg = args.length === 3 ? render(args[1]) : null;
        if (found && (named || (tableArg && loop && tableArg.startsWith(`${loop.loopVar}.`)))) {
          forTables(named ? [named] : found.tables, 'gone');
          return;
        }
      }
    }
  }
  throw new Unreadable(`an EXECUTE whose effect on keys and columns cannot be read: ${render(stmt).slice(0, 300)}`);
}

// ---------------------------------------------------------------- a tree, and two compared

/** The apply order of a tree: its base schema, then its own `all` list. */
export function treeFiles(root) {
  return migrationApplyOrder({
    infraDir: path.join(root, 'infra/azure'),
    workflowPath: path.join(root, '.github/workflows/apply-migrations.yml'),
  });
}

/** The state of one outcome, to tell two apart. */
const stateKey = (tree) => `${fingerprint(tree)}\u0000${JSON.stringify([...constraintsByTable(tree)])}`;

/** Checks and foreign keys that differ between two outcomes: their names are no longer known in either. */
function markDifferentConstraints(a, b) {
  const ca = constraintsByTable(a);
  const cb = constraintsByTable(b);
  for (const q of new Set([...ca.keys(), ...cb.keys()])) {
    if (ca.get(q) === cb.get(q)) continue;
    const ta = a.tables.get(q)?.cons ?? new Map();
    const tb = b.tables.get(q)?.cons ?? new Map();
    for (const n of new Set([...ta.keys(), ...tb.keys()])) {
      if (JSON.stringify(ta.get(n) && [ta.get(n).kind, render(ta.get(n).def)]) !== JSON.stringify(tb.get(n) && [tb.get(n).kind, render(tb.get(n).def)])) {
        a.consUnknown.names.add(`${q}.${n}`);
        b.consUnknown.names.add(`${q}.${n}`);
      }
    }
  }
}

/** One statement on one outcome: the outcomes after it (two when a DO block can go either way). */
function applyTop(tree, stmt) {
  if (!plain(stmt[0], 'do')) { apply(tree, stmt); return [tree]; }
  // Run it the one way; only if a condition went undecided, run a copy the other way.
  const other = tree.clone();
  if (!applyDo(tree, stmt.slice(1), {}, 'true')) return [tree];
  applyDo(other, stmt.slice(1), {}, 'false');
  if (fingerprint(tree) !== fingerprint(other)) return [tree, other];
  // The same keys and columns either way: one outcome, with the checks and foreign keys that differ marked unknown.
  markDifferentConstraints(tree, other);
  return [tree];
}

const MAX_OUTCOMES = 8;

/**
 * Read every file of a tree, in its order, into one model, or into a few
 * when a DO block could go two ways (the first, with the rest in
 * `alternatives`).
 */
export function readTree(files, label) {
  let outcomes = [new Tree(label)];
  for (const file of files) {
    const base = path.basename(file);
    for (const t of outcomes) t.file = base;
    let tokens;
    try { tokens = lex(fs.readFileSync(file, 'utf8')); } catch (e) {
      for (const t of outcomes) t.unreadable.push({ file: base, why: `the file cannot be read: ${e.message}` });
      continue;
    }
    for (const stmt of statements(tokens)) {
      const next = [];
      for (const t of outcomes) {
        try { next.push(...applyTop(t, stmt)); } catch (e) {
          // Anything this reader trips on is a stop that names the file, never a skip.
          const why = e instanceof Unreadable ? e.message : `this reader failed on a statement (${e.message}): ${render(stmt).slice(0, 300)}`;
          t.unreadable.push({ file: base, why });
          next.push(t);
        }
      }
      if (next.length > outcomes.length || outcomes.length > 1) {
        const seen = new Map();
        for (const t of next) { const key = stateKey(t); if (!seen.has(key)) seen.set(key, t); }
        outcomes = [...seen.values()];
      } else outcomes = next;
      if (outcomes.length > MAX_OUTCOMES) {
        outcomes = outcomes.slice(0, MAX_OUTCOMES);
        for (const t of outcomes) t.unreadable.push({ file: base, why: `more than ${MAX_OUTCOMES} ways this tree could have gone` });
      }
    }
  }
  const [first, ...rest] = outcomes;
  first.alternatives = rest;
  return first;
}

/**
 * What a key is, for comparing two trees: its kind and its definition, by
 * name. A unique key and a unique index on the same columns are not the same:
 * ON CONFLICT ON CONSTRAINT names only a constraint.
 */
function keysOf(tree) {
  const keys = new Map();
  for (const [iq, ix] of tree.indexes) {
    if (!ix.unique && !ix.constraint) continue;
    const t = tree.tables.get(ix.table);
    const kind = ix.constraint ? { p: 'primary key', u: 'unique key', x: 'exclusion constraint' }[t.cons.get(ix.constraint).kind] : 'unique index';
    const def = ix.constraint ? t.cons.get(ix.constraint).def : ix.def.slice(1);
    keys.set(iq, { table: ix.table, kind, shape: render(def), file: ix.file });
  }
  return keys;
}

/** NOT NULL with no default, from the column or its domain. */
function required(tree, col) {
  const d = col.typeName ? tree.domains.get(col.typeName) : undefined;
  return (col.notNull || Boolean(d?.notNull)) && !(col.hasDefault || Boolean(d?.hasDefault));
}

const goneHow = (tree, key) => tree.gone.get(key);

/**
 * The stops, older (Y) against newer (main). Each: { table, rule, detail, file }.
 */
export function compareTrees(older, newer) {
  // Every outcome of each tree against every outcome of the other.
  const seen = new Map();
  for (const y of [older, ...older.alternatives]) {
    for (const m of [newer, ...newer.alternatives]) {
      for (const stop of compareOutcomes(y, m)) if (!seen.has(`${stop.id}\u0000${stop.detail}`)) seen.set(`${stop.id}\u0000${stop.detail}`, stop);
    }
  }
  return [...seen.values()];
}

function compareOutcomes(older, newer) {
  const stops = [];
  for (const [label, tree] of [['Y', older], ['main', newer]]) {
    for (const u of tree.unreadable) stops.push({ id: `unread:${label}:${u.file}`, table: '-', rule: 'cannot be read', detail: `in ${label}'s tree: ${u.why}`, file: u.file });
  }
  for (const [q, yt] of older.tables) {
    const mt = newer.tables.get(q);
    if (!mt) {
      const g = goneHow(newer, `table:${q}`);
      stops.push({ id: `table:${q}`, table: q, rule: 'table dropped or renamed', detail: `Y has the table and its columns; main ${g ? g.how : 'never makes it'}`, file: g?.file ?? '(not in main)' });
      continue;
    }
    for (const [name, yc] of yt.columns) {
      const mc = mt.columns.get(name);
      if (!mc) {
        const g = goneHow(newer, `col:${q}.${name}`);
        stops.push({ id: `col:${q}.${name}`, table: q, rule: 'column dropped or renamed', detail: `${name}: Y has it; main ${g ? g.how : 'never makes it'}`, file: g?.file ?? '(not in main)' });
      } else if (yc.type !== mc.type) {
        stops.push({ id: `type:${q}.${name}`, table: q, rule: 'column changed under the same name', detail: `${name}: ${yc.type} in Y, ${mc.type} in main`, file: mc.typeFile });
      }
    }
    for (const [name, mc] of mt.columns) {
      if (yt.columns.has(name)) continue;
      if (required(newer, mc)) {
        stops.push({ id: `req:${q}.${name}`, table: q, rule: 'required column Y does not write', detail: `${name}: NOT NULL with no default in main, absent in Y, so Y's inserts fail`, file: mc.reqFile });
      }
    }
  }
  const yKeys = keysOf(older);
  const mKeys = keysOf(newer);
  for (const [iq, yk] of yKeys) {
    if (!older.tables.has(yk.table) || !newer.tables.has(yk.table)) continue; // the table stop covers it
    const mk = mKeys.get(iq);
    if (!mk) {
      const g = goneHow(newer, `key:${iq}`);
      const live = newer.indexes.get(iq);
      const detail = live ? `${iq}: a ${yk.kind} in Y; in main an index that is not unique` : `${iq}: a ${yk.kind} in Y; main ${g ? g.how : 'never makes it'}`;
      stops.push({ id: `key:${iq}`, table: yk.table, rule: `${yk.kind} dropped or renamed`, detail, file: live ? live.file : g?.file ?? '(not in main)' });
    } else if (mk.table !== yk.table || mk.shape !== yk.shape || mk.kind !== yk.kind) {
      stops.push({ id: `keydef:${iq}`, table: yk.table, rule: `${yk.kind} changed under the same name`, detail: `${iq}: a ${yk.kind} ${yk.shape} on ${yk.table} in Y; a ${mk.kind} ${mk.shape} on ${mk.table} in main`, file: mk.file });
    }
  }
  return stops;
}

export function formatStops(stops) {
  return stops.map((s, k) => `STOP ${k + 1}: table ${s.table}: ${s.rule}: ${s.detail}. File: ${s.file}.`);
}

/** A commit's tree, from `git archive`, into a new folder. Throws if git refuses. */
export function extractTree(commit, into) {
  if (!/^[0-9a-f]{7,40}$/.test(commit)) throw new Error(`${commit} is not a commit id`);
  fs.mkdirSync(into, { recursive: true });
  const tar = path.join(into, '.tree.tar');
  // Paths are the repository's, wherever the command is run from.
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (top.status !== 0) throw new Error(`git rev-parse: ${top.stderr.trim()}`);
  const git = spawnSync('git', ['archive', '--format=tar', '-o', tar, commit, 'infra/azure', '.github/workflows/apply-migrations.yml'], { encoding: 'utf8', cwd: top.stdout.trim() });
  if (git.status !== 0) throw new Error(`git archive ${commit}: ${git.stderr.trim()}`);
  const untar = spawnSync('tar', ['-xf', tar, '-C', into], { encoding: 'utf8' });
  if (untar.status !== 0) throw new Error(`tar: ${untar.stderr.trim()}`);
  fs.rmSync(tar);
  return into;
}

function invokedAsScript() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (invokedAsScript()) {
  const args = process.argv.slice(2);
  if (args[0] === '--replay') {
    const commits = args.slice(1);
    if (commits.length < 2) { process.stderr.write('usage: --replay <newest> <older> ...\n'); process.exit(2); }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-tree-'));
    let any = 0;
    let failed = null;
    try {
      const trees = new Map();
      const tree = (c) => {
        if (!trees.has(c)) trees.set(c, readTree(treeFiles(extractTree(c, path.join(tmp, c))), c.slice(0, 10)));
        return trees.get(c);
      };
      for (let k = 0; k + 1 < commits.length; k += 1) {
        const stops = compareTrees(tree(commits[k + 1]), tree(commits[k]));
        any += stops.length;
        process.stdout.write(`go back from ${commits[k]} to ${commits[k + 1]}: ${stops.length} stop(s)\n`);
        for (const line of formatStops(stops)) process.stdout.write(`  ${line}\n`);
      }
    } catch (e) {
      failed = e;
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    if (failed) {
      // A commit that cannot be read is no answer: exit 2, never 0.
      process.stderr.write(`replay failed: ${failed.message}\n`);
      process.exit(2);
    }
    process.stdout.write(`${commits.length - 1} go-back(s), ${any} stop(s).\n`);
    process.exit(any ? 1 : 0);
  }
  const at = (flag) => { const k = args.indexOf(flag); return k >= 0 ? args[k + 1] : undefined; };
  const olderRoot = at('--older');
  const newerRoot = at('--newer');
  const isTree = (root) => fs.existsSync(path.join(root, 'infra/azure')) && fs.existsSync(path.join(root, '.github/workflows/apply-migrations.yml'));
  if (!olderRoot || !newerRoot || args.length !== 4 || !isTree(olderRoot) || !isTree(newerRoot)) {
    process.stderr.write('usage: node apps/web/scripts/schema-tree-compare.mjs --older <root> --newer <root>\n'
      + '  each root holds infra/azure and .github/workflows/apply-migrations.yml\n');
    process.exit(2);
  }
  let older;
  let newer;
  try {
    older = readTree(treeFiles(olderRoot), 'Y');
    newer = readTree(treeFiles(newerRoot), 'main');
  } catch (e) {
    process.stdout.write(`STOP 1: table -: cannot be read: the apply order: ${e.message}. File: apply-migrations.yml.\n`);
    process.exit(1);
  }
  const stops = compareTrees(older, newer);
  process.stdout.write(`Y: ${older.tables.size} tables, ${older.indexes.size} indexes. main: ${newer.tables.size} tables, ${newer.indexes.size} indexes.\n`);
  if (!stops.length) { process.stdout.write('No stop: every column and key Y ends with is in main unchanged, and main adds no required column Y does not write.\n'); process.exit(0); }
  process.stdout.write(`${formatStops(stops).join('\n')}\n`);
  process.exit(1);
}
