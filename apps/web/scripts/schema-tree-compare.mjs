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
    while (j < n && '+-*/<>=~!@#%^&|`?:'.includes(sql[j])) j += 1;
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

/** ChooseIndexColumnNames: a column's own name, a call's function name, a repeat numbered. */
function indexColumnNames(elements) {
  const result = [];
  for (const el of elements) {
    const t = unwrap(el.tokens);
    let orig;
    if (t.length === 1 && t[0].t === 'id') orig = t[0].v;
    else if (t.length >= 3 && t[0].t === 'id' && isOp(t[1], '(') && isOp(t[t.length - 1], ')')
      && unwrap(t.slice(1)).length === t.length - 3) orig = t[0].v;
    else return null;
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
  createTable(q, ifNotExists, columns, constraints) {
    if (this.tables.has(q)) {
      if (ifNotExists || this.guarded) return;
      throw new Unreadable(`CREATE TABLE ${q}, which exists`);
    }
    const t = { columns: new Map(), cons: new Map(), file: this.file };
    this.tables.set(q, t);
    this.unbury(`table:${q}`);
    for (const col of columns) this.putColumn(q, t, col);
    for (const col of columns) for (const c of col.constraints) this.addConstraint(q, c);
    for (const c of constraints) this.addConstraint(q, c);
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
    t.columns.set(col.name, { type: col.type, notNull: col.notNull, hasDefault: col.hasDefault, file: this.file });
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
    t.columns.set(to, { ...col, file: this.file });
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
    Object.assign(col, change, { file: this.file });
  }

  // ---- constraints and indexes
  /** c: { name|null, kind 'p'|'u'|'x'|'c'|'f', def tokens, cols [names], usingIndex } */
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
      this.indexes.delete(iq);
      name = name ?? c.usingIndex;
      t.cons.set(name, { kind: c.kind, def: ix.def, index: true, file: this.file });
      this.indexes.set(`${schema}.${name}`, { ...ix, constraint: name, file: this.file });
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
      if (c.kind === 'p') name = this.chooseName(schema, table, null, 'pkey', KEY);
      else if (c.kind === 'u') name = this.chooseName(schema, table, indexNameAddition(c.cols), 'key', KEY);
      else if (c.kind === 'x') name = this.chooseName(schema, table, indexNameAddition(c.cols), 'excl', KEY);
      else if (c.kind === 'f') name = this.chooseName(schema, table, indexNameAddition(c.cols), 'fkey', CON);
      else {
        // heap.c: the column's name only when the check uses exactly one column.
        const used = [...new Set(c.def.filter((tk) => tk.t === 'id' && t.columns.has(tk.v)).map((tk) => tk.v))];
        name = this.chooseName(schema, table, used.length === 1 ? used[0] : null, 'check', CON);
      }
    }
    const index = ['p', 'u', 'x'].includes(c.kind);
    if (index && this.indexes.has(`${schema}.${name}`)) {
      if (this.guarded) return;
      throw new Unreadable(`ADD CONSTRAINT ${name} on ${q}: a relation of that name exists`);
    }
    t.cons.set(name, { kind: c.kind, def: c.def, index, file: this.file });
    if (index) this.indexes.set(`${schema}.${name}`, { table: q, unique: c.kind !== 'x', def: c.def, uses: c.cols, constraint: name, file: this.file });
    if (c.kind === 'p') for (const col of c.cols) { const cc = t.columns.get(col); if (cc) cc.notNull = true; }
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
      if (!cols) throw new Unreadable('an unnamed index on an expression that is not one function call: its name is not modelled');
      name = this.chooseName(schema, ix.table.split('.')[1], indexNameAddition(cols), 'idx', { relations: true, constraints: false });
    }
    const iq = `${schema}.${name}`;
    if (this.indexes.has(iq) || this.tables.has(iq)) {
      if (ifNotExists || this.guarded) return;
      throw new Unreadable(`CREATE INDEX ${iq}, which exists`);
    }
    if (!this.table(ix.table)) return;
    this.indexes.set(iq, { table: ix.table, unique: ix.unique, def: ix.def, uses: ix.uses, constraint: null, file: this.file });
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

function parseColumn(tokens) {
  const cur = new Cursor(tokens);
  const name = cur.name();
  if (!name) throw new Unreadable(`a column definition: ${render(tokens)}`);
  const typeTokens = cur.until(COLUMN_CLAUSE);
  if (!typeTokens.length) throw new Unreadable(`a column with no type: ${render(tokens)}`);
  const base = typeTokens[0]?.v;
  const col = {
    name, type: normalizeType(typeTokens), notNull: false,
    hasDefault: ['serial', 'bigserial', 'smallserial', 'serial4', 'serial8'].includes(base),
    constraints: [],
  };
  if (col.hasDefault) col.notNull = true;
  let conName = null;
  while (!cur.done()) {
    if (cur.eat('constraint')) { conName = cur.name(); continue; }
    if (cur.eat('not', 'null')) { col.notNull = true; } else if (cur.eat('null')) { /* nullable */ } else if (cur.eat('default')) {
      const expr = cur.until(COLUMN_CLAUSE.filter((w) => w !== 'null'));
      if (!expr.length) throw new Unreadable(`a DEFAULT with nothing after it: ${render(tokens)}`);
      if (!(expr.length === 1 && plain(expr[0], 'null'))) col.hasDefault = true;
    } else if (cur.eat('primary', 'key')) {
      col.notNull = true;
      col.constraints.push({ name: conName, kind: 'p', def: tokensFor(`primary key (${name})`), cols: [name] });
      cur.until(COLUMN_CLAUSE, false);
    } else if (cur.eat('unique')) {
      const extra = cur.until(COLUMN_CLAUSE, false);
      col.constraints.push({ name: conName, kind: 'u', def: [...tokensFor(`unique (${name})`), ...extra], cols: [name] });
    } else if (cur.eat('check')) {
      const body = cur.until(COLUMN_CLAUSE);
      col.constraints.push({ name: conName, kind: 'c', def: body, cols: [name] });
    } else if (cur.eat('references')) {
      const body = cur.until(COLUMN_CLAUSE.filter((w) => !['not', 'deferrable', 'initially'].includes(w)));
      col.constraints.push({ name: conName, kind: 'f', def: body, cols: [name] });
    } else if (cur.eat('generated')) {
      // GENERATED ... AS IDENTITY is NOT NULL as well; GENERATED ALWAYS AS (expr) STORED is not.
      const how = cur.until(COLUMN_CLAUSE, false);
      if (how.some((tk) => plain(tk, 'identity'))) col.notNull = true;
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

const tokensFor = (text) => lex(text);

/** A table constraint: `[constraint name] primary key|unique|exclude|check|foreign key ...`. */
function parseTableConstraint(tokens) {
  const cur = new Cursor(tokens);
  let name = null;
  if (cur.eat('constraint')) name = cur.name();
  const body = cur.rest();
  if (cur.eat('primary', 'key')) {
    const cols = cur.group();
    return { name, kind: 'p', def: [...tokensFor('primary key'), { t: 'op', v: '(' }, ...cols, { t: 'op', v: ')' }], cols: colNames(cols), usingIndex: usingIndex(cur) };
  }
  if (cur.eat('unique')) {
    if (cur.eat('using', 'index')) return { name, kind: 'u', usingIndex: cur.name(), cols: [] };
    const nulls = cur.eat('nulls', 'not', 'distinct') ? tokensFor('nulls not distinct') : (cur.eat('nulls', 'distinct'), []);
    const cols = cur.group();
    return { name, kind: 'u', def: [...tokensFor('unique'), ...nulls, { t: 'op', v: '(' }, ...cols, { t: 'op', v: ')' }, ...cur.rest()], cols: colNames(cols) };
  }
  if (cur.eat('exclude')) {
    const cols = splitTop(new Cursor(body.slice(cur.is('using') ? 3 : 1)).group() ?? []).map((el) => el[0]?.v).filter(Boolean);
    return { name, kind: 'x', def: body, cols };
  }
  if (cur.eat('check')) return { name, kind: 'c', def: body, cols: [] };
  if (cur.eat('foreign', 'key')) return { name, kind: 'f', def: body, cols: colNames(cur.group() ?? []) };
  throw new Unreadable(`a table constraint: ${render(tokens)}`);
}

function usingIndex(cur) { return cur.eat('using', 'index') ? cur.name() : null; }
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
  const elements = splitTop(inner).map((tokens) => ({ tokens }));
  const tail = [];
  while (!cur.done()) {
    if (cur.eat('include')) { tail.push(...tokensFor('include'), { t: 'op', v: '(' }, ...cur.group(), { t: 'op', v: ')' }); continue; }
    if (cur.eat('nulls', 'not', 'distinct')) { tail.push(...tokensFor('nulls not distinct')); continue; }
    if (cur.eat('nulls', 'distinct')) continue;
    if (cur.eat('with')) { cur.group(); continue; }
    if (cur.eat('tablespace')) { cur.name(); continue; }
    if (cur.eat('where')) { tail.push(...tokensFor('where'), ...unwrap(cur.rest())); cur.i = cur.t.length; continue; }
    throw new Unreadable(`CREATE INDEX: ${render(cur.rest())}`);
  }
  const elementText = elements.flatMap((el, k) => {
    let t = unwrap(el.tokens);
    if (plain(t[t.length - 1], 'asc')) t = t.slice(0, -1);
    return [...(k ? [{ t: 'op', v: ',' }] : []), ...t];
  });
  const def = [...(unique ? tokensFor('unique') : []), ...tokensFor(`using ${method}`), { t: 'op', v: '(' }, ...elementText, { t: 'op', v: ')' }, ...tail];
  const uses = [...new Set([...inner, ...tail].filter((tk) => tk.t === 'id').map((tk) => tk.v))];
  return { unique, name, ifNotExists, table, def, elements, uses };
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

  if (cur.eat('do')) return applyDo(tree, cur.rest(), ctx);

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
        else columns.push(parseColumn(el));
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
    return; // views, functions, triggers, types, schemas, policies, sequences: outside this area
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

  if (cur.eat('drop') || cur.eat('alter')) {
    // DROP/ALTER of a view, function, trigger, type, policy, sequence, schema, extension, role.
    if (cur.is('table') || cur.is('index')) refuse('an unread DROP/ALTER');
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
    if (cur.eat('set', 'default')) return tree.alterColumn(name, col, { hasDefault: !(cur.rest().length === 1 && plain(cur.peek(), 'null')) });
    if (cur.eat('drop', 'default')) return tree.alterColumn(name, col, { hasDefault: false });
    if (cur.eat('set', 'data', 'type') || cur.eat('type')) return tree.alterColumn(name, col, { type: normalizeType(cur.until(['using', 'collate'])) });
    if (cur.eat('add', 'generated') || cur.eat('set', 'generated')) return tree.alterColumn(name, col, { hasDefault: true });
    if (cur.eat('drop', 'identity') || cur.eat('drop', 'expression')) return tree.alterColumn(name, col, { hasDefault: false });
    if (cur.eat('set', 'statistics') || cur.eat('set', 'storage') || cur.eat('set') || cur.eat('reset')) return;
    refuse('an ALTER COLUMN this reader does not know');
  }
  if (cur.eat('validate', 'constraint')) return;
  if (cur.eat('enable') || cur.eat('disable') || cur.eat('force') || cur.eat('no', 'force') || cur.eat('owner') || cur.eat('set')
    || cur.eat('reset') || cur.eat('replica') || cur.eat('cluster')) return;
  refuse('an ALTER TABLE action this reader does not know');
}

// ---------------------------------------------------------------- DO blocks

/** Everything this reader compares, as one string: to see whether a statement changed any of it. */
function fingerprint(tree) {
  const cols = [...tree.tables].map(([q, t]) => [q, [...t.columns], [...t.cons].filter(([, c]) => c.index).map(([n, c]) => [n, c.kind, render(c.def)])]);
  const ixs = [...tree.indexes].map(([q, ix]) => [q, ix.table, ix.unique, render(ix.def)]);
  return JSON.stringify([cols.map(([q, c, k]) => [q, c.map(([n, v]) => [n, v.type, v.notNull, v.hasDefault]), k]), ixs]);
}

/** Does a guard read rows of a table (not only the catalog)? */
function readsRows(cond) {
  for (let k = 0; k < cond.length - 1; k += 1) {
    if ((plain(cond[k], 'from') || plain(cond[k], 'join')) && cond[k + 1]?.t === 'id') {
      const first = cond[k + 1].v;
      const second = isOp(cond[k + 2], '.') ? cond[k + 3]?.v : null;
      const schema = second ? first : null;
      const rel = second ?? first;
      if (schema === 'pg_catalog' || schema === 'information_schema' || rel.startsWith('pg_')) continue;
      if (!schema && isOp(cond[k + 2], '(')) continue; // a function in FROM
      return true;
    }
  }
  return false;
}

function applyDo(tree, rest, ctx) {
  const cur = new Cursor(rest);
  cur.eat('language', 'plpgsql');
  const body = cur.peek();
  if (!body || body.t !== 'str') throw new Unreadable('a DO block whose body is not a string');
  const pieces = statements(lex(body.v));
  /** stack of { kind: 'if'|'loop'|'block'|'handler', cond: tokens, loopVar, query } */
  const stack = [];
  /** `select ... into <var> ...`: the query each variable was last read from */
  const vars = new Map();
  let inDeclare = false;
  for (const piece of pieces) {
    const c = new Cursor(piece);
    for (;;) {
      if (c.done()) break;
      if (isOp(c.peek(), '<<')) { c.i += 1; c.name(); c.op('>>'); continue; }
      if (c.eat('declare')) { inDeclare = true; continue; }
      if (c.eat('begin')) { inDeclare = false; stack.push({ kind: 'block' }); continue; }
      if (inDeclare) { c.i = c.t.length; break; }
      if (c.eat('end', 'if') || c.eat('end', 'loop') || c.eat('end', 'case')) { stack.pop(); c.name(); continue; }
      if (c.eat('end')) { while (stack.length && stack[stack.length - 1].kind === 'handler') stack.pop(); stack.pop(); c.name(); continue; }
      if (c.eat('if')) { stack.push({ kind: 'if', cond: c.until(['then']) }); c.eat('then'); continue; }
      if (c.eat('elsif') || c.eat('elseif')) { stack[stack.length - 1] = { kind: 'if', cond: c.until(['then']) }; c.eat('then'); continue; }
      if (c.eat('else')) { stack[stack.length - 1] = { kind: 'if', cond: [...tokensFor('not'), ...(stack[stack.length - 1]?.cond ?? [])] }; continue; }
      if (c.eat('exception')) { stack.push({ kind: 'handler' }); continue; }
      if (c.eat('when')) { c.until(['then']); c.eat('then'); continue; }
      if (c.eat('for')) {
        const loopVar = c.name();
        c.eat('in');
        const query = c.until(['loop']);
        c.eat('loop');
        stack.push({ kind: 'loop', loopVar, query });
        continue;
      }
      if (c.eat('foreach')) { c.until(['loop']); c.eat('loop'); stack.push({ kind: 'loop', query: [] }); continue; }
      if (c.eat('while')) { const cond = c.until(['loop']); c.eat('loop'); stack.push({ kind: 'loop', cond, query: [] }); continue; }
      if (c.eat('loop')) { stack.push({ kind: 'loop', query: [] }); continue; }
      break;
    }
    if (c.done()) continue;
    const stmt = c.rest();
    const guards = stack.filter((s) => s.kind === 'if' || s.kind === 'loop').map((s) => s.cond ?? s.query ?? []);
    const inArea = AREA_WORDS.test(render(stmt));
    if (plain(stmt[0], 'execute')) { applyExecute(tree, stmt, stack, vars); continue; }
    if (plain(stmt[0], 'select')) {
      const into = stmt.findIndex((tk) => plain(tk, 'into'));
      if (into > 0 && stmt[into + 1]?.t === 'id') vars.set(stmt[into + 1].v, stmt);
    }
    const head = stmt[0]?.v;
    const isDdl = ['alter', 'create', 'drop', 'comment', 'grant', 'revoke', 'lock', 'do'].includes(head) && stmt[0].t === 'id';
    if (!isDdl) {
      if (inArea && !['raise', 'perform', 'select', 'insert', 'update', 'delete', 'return', 'null', 'get', 'assert'].includes(head)
        && !(stmt[1] && isOp(stmt[1], ':='))) {
        throw new Unreadable(`a statement in a DO block this reader does not know: ${render(stmt).slice(0, 300)}`);
      }
      continue;
    }
    const byRows = inArea && guards.some(readsRows);
    const before = byRows ? fingerprint(tree) : null;
    const wasGuarded = tree.guarded;
    tree.guarded = wasGuarded || stack.some((s) => s.kind !== 'block');
    try { apply(tree, stmt, ctx); } finally { tree.guarded = wasGuarded; }
    if (byRows && fingerprint(tree) !== before) {
      throw new Unreadable(`a statement in a DO block that runs only when rows say so: ${render(stmt).slice(0, 300)}`);
    }
  }
}

/** EXECUTE in a DO block: a literal is read; format(...) only in shapes outside this area. */
function applyExecute(tree, stmt, stack, vars) {
  const c = new Cursor(stmt.slice(1));
  if (c.peek()?.t === 'str' && (c.t.length === 1)) {
    apply(tree, statements(lex(c.peek().v)).flat());
    return;
  }
  if (c.eat('format')) {
    const args = splitTop(c.group() ?? []);
    const template = args[0]?.length === 1 && args[0][0].t === 'str' ? args[0][0].v : null;
    if (template !== null) {
      const t = template.toLowerCase().replace(/\s+/g, ' ').trim();
      if (/^comment on /.test(t)) return;
      if (/^alter table \S+ add constraint %i foreign key /.test(t)) return;
      const drop = /^alter table \S+ drop constraint (if exists )?%i$/.exec(t);
      if (drop) {
        const arg = args[1] ? render(args[1]) : '';
        const loop = [...stack].reverse().find((s) => s.kind === 'loop' && s.loopVar && arg.startsWith(`${s.loopVar}.`));
        const read = vars.get(arg);
        const q = loop ? render(loop.query) : read ? render(read) : '';
        const kinds = [...q.matchAll(/contype\s*=\s*'([a-z])'/g)].map((m) => m[1]);
        if (kinds.length && kinds.every((k) => k === 'c' || k === 'f') && !/contype\s*(in|<>|!=)/.test(q)) return;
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

/** Read every file of a tree, in its order, into one model. */
export function readTree(files, label) {
  const tree = new Tree(label);
  for (const file of files) {
    tree.file = path.basename(file);
    let tokens;
    try { tokens = lex(fs.readFileSync(file, 'utf8')); } catch (e) {
      tree.unreadable.push({ file: tree.file, why: `the file cannot be read: ${e.message}` });
      continue;
    }
    for (const stmt of statements(tokens)) {
      try { apply(tree, stmt); } catch (e) {
        if (!(e instanceof Unreadable)) throw e;
        tree.unreadable.push({ file: tree.file, why: e.message });
      }
    }
  }
  return tree;
}

/** What a key is, for comparing two trees: its kind and its definition, by name. */
function keysOf(tree) {
  const keys = new Map();
  for (const [iq, ix] of tree.indexes) {
    if (!ix.unique && !ix.constraint) continue;
    const t = tree.tables.get(ix.table);
    const kind = ix.constraint ? { p: 'primary key', u: 'unique key', x: 'exclusion constraint' }[t.cons.get(ix.constraint).kind] : 'unique index';
    const shape = ix.constraint && t.cons.get(ix.constraint).kind !== 'x' ? `unique ${render(constraintCols(ix.def))}` : render(ix.def);
    keys.set(iq, { table: ix.table, kind, shape, file: ix.file, pk: kind === 'primary key' });
  }
  return keys;
}

/** A unique key and a unique btree index on the same columns are the same promise to ON CONFLICT. */
function constraintCols(def) {
  const text = render(def);
  const m = /^(?:primary key|unique)(?: nulls not distinct)?\((.*)\)(.*)$/.exec(text);
  if (m) return lex(`using btree (${m[1]})${/nulls not distinct/.test(text) ? ' nulls not distinct' : ''}${m[2] ? ` ${m[2]}` : ''}`);
  return def;
}

const goneHow = (tree, key) => tree.gone.get(key);

/**
 * The stops, older (Y) against newer (main). Each: { table, rule, detail, file }.
 */
export function compareTrees(older, newer) {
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
        stops.push({ id: `type:${q}.${name}`, table: q, rule: 'column changed under the same name', detail: `${name}: ${yc.type} in Y, ${mc.type} in main`, file: mc.file });
      }
    }
    for (const [name, mc] of mt.columns) {
      if (yt.columns.has(name)) continue;
      if (mc.notNull && !mc.hasDefault) {
        stops.push({ id: `req:${q}.${name}`, table: q, rule: 'required column Y does not write', detail: `${name}: NOT NULL with no default in main, absent in Y, so Y's inserts fail`, file: mc.file });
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
    } else if (mk.table !== yk.table || mk.shape !== yk.shape || mk.pk !== yk.pk) {
      stops.push({ id: `keydef:${iq}`, table: yk.table, rule: `${yk.kind} changed under the same name`, detail: `${iq}: ${yk.shape} on ${yk.table} in Y; ${mk.shape} on ${mk.table} in main`, file: mk.file });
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
      // A commit that cannot be read is no answer: exit 2, never 0.
      process.stderr.write(`replay failed: ${e.message}\n`);
      process.exit(2);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    process.stdout.write(`${commits.length - 1} go-back(s), ${any} stop(s).\n`);
    process.exit(any ? 1 : 0);
  }
  const at = (flag) => { const k = args.indexOf(flag); return k >= 0 ? args[k + 1] : undefined; };
  const olderRoot = at('--older');
  const newerRoot = at('--newer');
  if (!olderRoot || !newerRoot || args.length !== 4) {
    process.stderr.write('usage: node apps/web/scripts/schema-tree-compare.mjs --older <root> --newer <root>\n');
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
