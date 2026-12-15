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
/** Postgres cuts a name to 63 bytes (scan.l truncate_identifier) and a string compared with one as well: refused, not modelled. */
const NAME_BYTES = 63;
const tooLong = (text) => Buffer.byteLength(text) > NAME_BYTES;
function shortName(v) {
  if (tooLong(v)) throw new Error(`a name longer than ${NAME_BYTES} bytes, which Postgres cuts: ${v}`);
  return v;
}

const utf8 = new TextEncoder();
/**
 * One backslash escape of an E'' string, as scan.l reads it: \b \f \n \r \t,
 * \o \oo \ooo (octal) and \xh \xhh (hex), each one byte; \uXXXX and
 * \UXXXXXXXX, a code point (a surrogate pair as one); any other character
 * stands for itself. [bytes, length read]. What Postgres refuses (a lone
 * surrogate, code point 0) is refused here too.
 */
function escapeAt(sql, i) {
  const c = sql[i + 1];
  const simple = { b: 8, f: 12, n: 10, r: 13, t: 9 };
  if (c in simple) return [[simple[c]], 2];
  let m = /^[0-7]{1,3}/.exec(sql.slice(i + 1, i + 4));
  if (m) return [[parseInt(m[0], 8) & 0xff], 1 + m[0].length];
  m = /^x([0-9A-Fa-f]{1,2})/.exec(sql.slice(i + 1, i + 4));
  if (m) return [[parseInt(m[1], 16)], 1 + m[0].length];
  m = /^(?:u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8}))/.exec(sql.slice(i + 1, i + 10));
  if (m) {
    let cp = parseInt(m[1] ?? m[2], 16);
    let len = 1 + m[0].length;
    if (cp >= 0xd800 && cp <= 0xdbff) {
      const low = /^\\u([0-9A-Fa-f]{4})/.exec(sql.slice(i + len, i + len + 6));
      const lo = low ? parseInt(low[1], 16) : 0;
      if (!(lo >= 0xdc00 && lo <= 0xdfff)) throw new Error('an E\'\' string with a lone Unicode surrogate, which Postgres refuses');
      cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
      len += 6;
    }
    if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) throw new Error('an E\'\' string with a Unicode escape Postgres refuses');
    return [[...utf8.encode(String.fromCodePoint(cp))], len];
  }
  if (c === undefined) throw new Error('an unclosed string');
  const cp = sql.codePointAt(i + 1);
  const ch = String.fromCodePoint(cp);
  return [[...utf8.encode(ch)], 1 + ch.length];
}

// scan.l quotecontinue: a string closed, then white space holding a newline (and -- comments), then a quote, goes on.
const CONTINUES = /(?:[ \t\f]|--[^\n\r]*)*[\n\r](?:[ \t\n\r\f]|--[^\n\r]*[\n\r])*'/y;
const continuesAt = (sql, i) => { CONTINUES.lastIndex = i; return CONTINUES.test(sql) ? CONTINUES.lastIndex : -1; };

const DOLLAR_TAG = /\$([A-Za-z_\u0080-\uffff][A-Za-z_0-9\u0080-\uffff]*)?\$/y;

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
    if ((c === 'u' || c === 'U') && sql[i + 1] === '&' && (sql[i + 2] === "'" || sql[i + 2] === '"') && !/[\w$]/.test(sql[i - 1] ?? '')) throw new Error('a U& string or name, whose escapes this reader does not decode');
    if (c === "'" || ((c === 'e' || c === 'E') && sql[i + 1] === "'" && !/[\w$]/.test(sql[i - 1] ?? ''))) {
      const escapes = c !== "'";
      i += escapes ? 2 : 1;
      // An E'' string is bytes (an octal or hex escape is one byte), read as UTF-8 at its end as Postgres does.
      const bytes = [];
      let v = '';
      const flush = () => { if (v) { bytes.push(...utf8.encode(v)); v = ''; } };
      for (;;) {
        if (i >= n) throw new Error('an unclosed string');
        if (escapes && sql[i] === '\\') { flush(); const [b, len] = escapeAt(sql, i); bytes.push(...b); i += len; continue; }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") { v += "'"; i += 2; continue; }
          i += 1;
          const on = continuesAt(sql, i);
          if (on < 0) break;
          i = on;
          continue;
        }
        v += sql[i]; i += 1;
      }
      if (escapes) {
        flush();
        if (bytes.includes(0)) throw new Error('an E\'\' string with a zero byte, which Postgres refuses');
        try { v = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes)); } catch { throw new Error('an E\'\' string whose bytes are not UTF-8, which Postgres refuses'); }
      }
      out.push({ t: 'str', v, at, end: i });
      continue;
    }
    if (c === '$') {
      // scan.l dolq_start [A-Za-z\200-\377_], dolq_cont [A-Za-z\200-\377_0-9]: any length, any non-ASCII letter.
      DOLLAR_TAG.lastIndex = i;
      const m = DOLLAR_TAG.exec(sql);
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
      out.push({ t: 'id', v: shortName(v), q: true, at, end: i });
      continue;
    }
    if (/[A-Za-z_\u0080-￿]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$\u0080-￿]/.test(sql[j])) j += 1;
      // scansup.c downcase_identifier: in UTF8 only A-Z are lowered.
      out.push({ t: 'id', v: shortName(sql.slice(i, j).replace(/[A-Z]/g, (x) => x.toLowerCase())), at, end: j });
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

/**
 * Settings that change how the server reads the text that follows: with
 * standard_conforming_strings off, '' strings take backslash escapes
 * (scan.l: BEGIN(xe)); client_encoding (or SET NAMES) changes what the bytes
 * of a name are. This reader assumes the server's own (on; UTF8) throughout,
 * so a file that names either, anywhere (in a DO block or function body too),
 * or calls set_config with a name it computes, is refused.
 */
function changesHowTextReads(tokens) {
  const SETTINGS = ['standard_conforming_strings', 'client_encoding'];
  for (let j = 0; j < tokens.length; j += 1) {
    const tk = tokens[j];
    if (tk.t === 'id' && SETTINGS.includes(tk.v.toLowerCase())) return `it changes ${tk.v.toLowerCase()}, which changes how later text reads`;
    if (plain(tk, 'set') && plain(tokens[j + 1], 'names')) return 'SET NAMES changes client_encoding, which changes how later text reads';
    if (plain(tk, 'set_config') && isOp(tokens[j + 1], '(') && !(tokens[j + 2]?.t === 'str' && isOp(tokens[j + 3], ','))) return 'set_config with a setting name it computes';
    if (tk.t === 'str') {
      const word = SETTINGS.find((w) => tk.v.toLowerCase().includes(w));
      if (word) return `a string names ${word}, which would change how later text reads`;
      let inner = null;
      try { inner = lex(tk.v); } catch { /* not SQL */ }
      const why = inner && changesHowTextReads(inner);
      if (why) return why;
    }
  }
  return null;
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
    // As quote_ident: a name that is not plain lower-case ASCII is printed quoted, however it was written.
    if (tk.t === 'id' && !/^[a-z_][a-z0-9_$]*$/.test(tk.v)) return `"${tk.v.replace(/"/g, '""')}"`;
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
/** indexcmds.c ChooseIndexColumnNames: a name met again in one index gets 1, 2, ... (cut to fit 63 bytes first). */
export function indexColumnNamesDeduped(colnames) {
  const result = [];
  for (const orig of colnames) {
    let cur = orig;
    for (let i = 1; result.includes(cur); i += 1) cur = `${orig.slice(0, NAMEDATALEN - 1 - String(i).length)}${i}`;
    result.push(cur);
  }
  return result;
}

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
    /** domain by schema-qualified name -> { notNull, rejectsNull, hasDefault, base, file, def, conNames } */
    this.domains = new Map();
    /** a type made with CREATE TYPE, by schema-qualified name -> { def, file } */
    this.typeDefs = new Map();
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
    c.typeDefs = new Map(this.typeDefs);
    c.consUnknown = { ...this.consUnknown, added: new Set(this.consUnknown.added), gone: new Set(this.consUnknown.gone), names: new Set(this.consUnknown.names) };
    return c;
  }

  /** Take another outcome's state in place (a nested DO block ran on a copy). */
  become(o) {
    for (const k of ['tables', 'indexes', 'gone', 'unreadable', 'otherRels', 'domains', 'typeDefs', 'consUnknown']) this[k] = o[k];
  }

  /** What another outcome folded into this one leaves unknown, or could not read. */
  absorb(o) {
    const u = this.consUnknown;
    const v = o.consUnknown;
    u.all ||= v.all;
    u.elsewhere ||= v.elsewhere;
    for (const k of ['added', 'gone', 'names']) for (const x of v[k]) u[k].add(x);
    for (const x of o.otherRels) this.otherRels.add(x);
    const seen = new Set(this.unreadable.map((x) => `${x.file}\u0000${x.why}`));
    for (const x of o.unreadable) if (!seen.has(`${x.file}\u0000${x.why}`)) this.unreadable.push(x);
  }

  schemaOf(q) { return q.split('.')[0]; }

  /** A view, sequence or type renamed: a column's own sequence is followed under its new name. */
  renameOther(q, newName) {
    const nq = `${this.schemaOf(q)}.${newName}`;
    this.otherRels.delete(q);
    this.otherRels.add(nq);
    for (const t of this.tables.values()) for (const col of t.columns.values()) if (col.seqName === q) col.seqName = nq;
  }

  /** A sequence dropped: no column names it as its own any more. */
  forgetSequence(q) {
    for (const t of this.tables.values()) for (const col of t.columns.values()) if (col.seqName === q) col.seqName = null;
  }

  /** The file that last made or changed a type of this tree. */
  typeFile(name) { return name ? this.domains.get(name)?.file ?? this.typeDefs.get(name)?.file ?? null : null; }

  /**
   * Is a name taken in this schema? `relations`: a table or index of that name
   * (ChooseRelationName); `constraints`: a constraint of that name on any table
   * of the schema (ChooseConstraintName, and ChooseRelationName for a key).
   */
  taken(schema, name, { relations, constraints }) {
    // indexcmds.c ChooseRelationName: any row of pg_class in the schema (a sequence, view or composite type too).
    if (relations && (this.tables.has(`${schema}.${name}`) || this.indexes.has(`${schema}.${name}`) || this.otherRels.has(`${schema}.${name}`))) return true;
    if (constraints) for (const [q, t] of this.tables) if (this.schemaOf(q) === schema && t.cons.has(name)) return true;
    // pg_constraint holds a domain's checks too: ConstraintNameExists counts every constraint of the schema (indexcmds.c ChooseRelationName).
    if (constraints) for (const [dq, d] of this.domains) if (this.schemaOf(dq) === schema && d.conNames.includes(name)) return true;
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
    // A view, sequence, index or composite type of that name: IF NOT EXISTS skips, as for a table.
    if (this.tables.has(q) || this.indexes.has(q) || this.otherRels.has(q)) {
      if (ifNotExists || this.guarded) return;
      throw new Unreadable(`CREATE TABLE ${q}, which exists`);
    }
    const t = { columns: new Map(), cons: new Map(), file: this.file };
    this.tables.set(q, t);
    this.unbury(`table:${q}`);
    for (const col of columns) this.putColumn(q, t, col);
    const keys = constraints.filter((c) => ['p', 'u', 'x'].includes(c.kind));
    if (keys.some((c) => c.usingIndex)) throw new Unreadable(`CREATE TABLE ${q} with USING INDEX`);
    this.addMerged(q, constraints);
  }

  /** parse_utilcmd.c transformIndexConstraints, for CREATE TABLE and for one ADD COLUMN: the keys merged, checks, keys, foreign keys. */
  addMerged(q, constraints) {
    const keys = constraints.filter((c) => ['p', 'u', 'x'].includes(c.kind));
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
    // Its columns go with it: a table of the same name made later does not bring them back. So do their own sequences.
    for (const [n, col] of t.columns) { this.bury(`col:${q}.${n}`, `dropped with table ${q}`); if (col.seqName) this.otherRels.delete(col.seqName); }
    this.bury(`table:${q}`, 'dropped');
  }

  renameTable(q, newName) {
    const t = this.table(q);
    if (!t) return;
    const nq = `${this.schemaOf(q)}.${newName}`;
    this.tables.delete(q);
    this.tables.set(nq, t);
    t.file = this.file;
    // Its indexes and keys move with it, in this file; its columns are no longer under the old name.
    for (const ix of this.indexes.values()) if (ix.table === q) { ix.table = nq; ix.file = this.file; }
    for (const n of t.columns.keys()) this.bury(`col:${q}.${n}`, `renamed with table ${q} to ${nq}`);
    // What is not known of its constraints goes with it.
    for (const k of ['added', 'gone']) if (this.consUnknown[k].delete(q)) this.consUnknown[k].add(nq);
    for (const n of [...this.consUnknown.names]) if (n.startsWith(`${q}.`)) { this.consUnknown.names.delete(n); this.consUnknown.names.add(`${nq}.${n.slice(q.length + 1)}`); }
    this.bury(`table:${q}`, `renamed to ${nq}`);
    this.unbury(`table:${nq}`);
  }

  // ---- columns
  /** A column type written without its schema that a domain of this tree also has: which one it is depends on search_path. */
  checkTypeName(typeName) {
    if (typeName && !typeName.includes('.') && [...this.domains.keys(), ...this.typeDefs.keys()].some((k) => k.split('.')[1] === typeName)) {
      throw new Unreadable(`a type ${typeName} written without its schema, the name of a type this tree made`);
    }
  }

  putColumn(q, t, col) {
    this.checkTypeName(col.typeName);
    // file: where the column was made or renamed; typeFile, reqFile: what last set its type, or its NOT NULL or default.
    // heap.c: a null default on a column of a domain type is kept (a CoerceToDomain, not a null Const), and it overrides the domain's default.
    const attrdef = col.nullDefault && domainOf(this, col.typeName) ? true : 'attrdef' in col ? col.attrdef : col.hasDefault && !col.identity;
    // parse_utilcmd.c generateSerialExtraStmts: the sequence of a serial or identity column is named by ChooseRelationName.
    const seqName = col.sequence ? `${this.schemaOf(q)}.${this.chooseName(this.schemaOf(q), q.split('.')[1], col.name, 'seq', { relations: true, constraints: false })}` : null;
    if (seqName) this.otherRels.add(seqName);
    t.columns.set(col.name, { type: col.type, typeName: col.typeName, notNull: col.notNull, hasDefault: col.hasDefault, nullDefault: Boolean(col.nullDefault), identity: Boolean(col.identity), generatedAs: col.generatedAs ?? null, generatedTokens: col.generatedTokens ?? null, seqName, attrdef, kind: col.kind ?? 'plain', kindFile: this.file, file: this.file, typeFile: this.file, reqFile: this.file });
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
    // One ADD COLUMN goes through transformIndexConstraints as CREATE TABLE does: `z int primary key unique` is one key (measured).
    this.addMerged(q, col.constraints);
  }

  dropColumn(q, name, ifExists) {
    const t = this.table(q);
    if (!t) return;
    if (!t.columns.has(name)) { if (ifExists || this.guarded) return; throw new Unreadable(`DROP COLUMN ${q}.${name}, which does not exist`); }
    // A generated column over it: Postgres refuses the drop without CASCADE, and CASCADE takes the generated column too.
    for (const [gn, g] of t.columns) if (gn !== name && g.generatedTokens?.some((tk) => tk.t === 'id' && tk.v === name)) throw new Unreadable(`DROP COLUMN ${q}.${name}, which the generated column ${gn} uses`);
    const seq = t.columns.get(name).seqName;
    if (seq) this.otherRels.delete(seq);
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
    // Under its new name, everything it is was set by this file.
    t.columns.set(to, { ...col, file: this.file, reqFile: this.file, typeFile: this.file, kindFile: this.file });
    this.bury(`col:${q}.${from}`, `renamed to ${to}`);
    this.unbury(`col:${q}.${to}`);
    // Keys and indexes follow the column; one that changes was changed by this file.
    const uses = (tokens) => tokens.some((tk) => tk.t === 'id' && tk.v === from);
    const swap = (tokens) => tokens.map((tk) => (tk.t === 'id' && tk.v === from ? { ...tk, v: to } : tk));
    for (const c of t.cons.values()) if (uses(c.def)) { c.def = swap(c.def); c.file = this.file; }
    // A generated column's expression names the column by its new name (pg_get_expr prints it so, measured).
    for (const g of t.columns.values()) {
      if (g.generatedTokens && uses(g.generatedTokens)) { g.generatedTokens = swap(g.generatedTokens); g.generatedAs = render(g.generatedTokens); g.kindFile = this.file; }
    }
    for (const ix of this.indexes.values()) {
      if (ix.table === q && uses(ix.def)) {
        ix.def = swap(ix.def);
        ix.uses = ix.uses.map((u) => (u === from ? to : u));
        if (ix.plainCols) ix.plainCols = ix.plainCols.map((u) => (u === from ? to : u));
        // What indexText prints follows the column too.
        if (ix.shape) ix.shape = { ...ix.shape, elements: ix.shape.elements.map(swap), include: ix.shape.include.map((u) => (u === from ? to : u)), where: ix.shape.where && swap(ix.shape.where) };
        ix.file = this.file;
      }
    }
  }

  alterColumn(q, name, change) {
    const t = this.table(q);
    if (!t) return;
    const col = t.columns.get(name);
    if (!col) { if (this.guarded) return; throw new Unreadable(`ALTER COLUMN ${q}.${name}, which does not exist`); }
    if ('typeName' in change) this.checkTypeName(change.typeName);
    Object.assign(col, change);
    if ('type' in change) col.typeFile = this.file;
    if ('notNull' in change || 'hasDefault' in change) col.reqFile = this.file;
    if ('kind' in change) col.kindFile = this.file;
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
      else if (c.kind === 'u') name = this.chooseName(schema, table, indexNameAddition(indexColumnNamesDeduped(named)), 'key', KEY);
      else if (c.kind === 'x') name = this.chooseName(schema, table, indexNameAddition(indexColumnNamesDeduped(named)), 'excl', KEY);
      else if (c.kind === 'f') name = this.chooseName(schema, table, indexNameAddition(c.cols), 'fkey', CON);
      else {
        // heap.c: the column's name only when the check uses exactly one column.
        const used = columnRefs(c.def, t.columns);
        if (!used) throw new Unreadable(`an unnamed check whose columns this reader cannot tell: ${render(c.def)}`);
        name = this.chooseName(schema, table, used.length === 1 ? used[0] : null, 'check', CON);
      }
    }
    const index = ['p', 'u', 'x'].includes(c.kind);
    if (index && (this.indexes.has(`${schema}.${name}`) || this.tables.has(`${schema}.${name}`) || this.otherRels.has(`${schema}.${name}`))) {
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
      name = this.chooseName(schema, ix.table.split('.')[1], indexNameAddition(indexColumnNamesDeduped([...cols, ...ix.include])), 'idx', { relations: true, constraints: false });
    }
    const iq = `${schema}.${name}`;
    if (this.indexes.has(iq) || this.tables.has(iq) || this.otherRels.has(iq)) {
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

/** Spellings of one type, as format_type prints it (measured on 16.15). */
const TYPE_NAMES = new Map([
  ['int', 'integer'], ['int4', 'integer'], ['integer', 'integer'], ['serial', 'integer'], ['serial4', 'integer'],
  ['int8', 'bigint'], ['bigint', 'bigint'], ['bigserial', 'bigint'], ['serial8', 'bigint'],
  ['int2', 'smallint'], ['smallint', 'smallint'], ['smallserial', 'smallint'], ['serial2', 'smallint'],
  ['bool', 'boolean'], ['float8', 'double precision'], ['double precision', 'double precision'], ['float4', 'real'],
  ['decimal', 'numeric'], ['varchar', 'character varying'], ['char', 'character'], ['varbit', 'bit varying'],
  ['timestamptz', 'timestamp with time zone'], ['timetz', 'time with time zone'],
]);

/**
 * A column type in one spelling, so two trees can be compared: what
 * format_type prints, measured on Postgres 16.15 (`timestamp(3) with time
 * zone`, `bigint` for serial8, `real` for float(10), `integer[]` for int[5],
 * `character(1)` for char). A spelling it does not know is kept as written.
 */
export function normalizeType(tokens) {
  // "char" in quotes is the one-byte type, not char(1) (format_type.c prints it quoted).
  if (tokens[0]?.t === 'id' && tokens[0].q && tokens[0].v === 'char') return `"char"${render(tokens.slice(1))}`;
  // Quoted or with pg_catalog, a name is the catalog's own type and not the SQL word (pg_catalog.char is "char",
  // "bit" has no length; measured on 16.15): not read.
  if (tokens[0]?.t === 'id' && (tokens[0].q || (tokens[0].v === 'pg_catalog' && isOp(tokens[1], '.')))) throw new Unreadable(`a type written quoted or with pg_catalog: ${render(tokens)}`);
  const text = render(tokens).replace(/\s+/g, ' ').trim();
  const m = /^(?:pg_catalog\.)?([a-z_][a-z0-9_]*(?: (?:varying|precision))?)(\([^()]*\))?( ?(?:with|without) time zone)?((?:\[[0-9]*\])*)$/.exec(text.replace(/ ?\( ?/g, '(').replace(/ ?\) ?/, ')').replace(/ ?\[/g, '['));
  if (!m) return text;
  let base = TYPE_NAMES.get(m[1]) ?? m[1];
  let mod = (m[2] ?? '').replace(/\s/g, '');
  const zone = m[3] ?? '';
  // format_type prints one [] whatever the dimensions or sizes written.
  const arrays = m[4] ? '[]' : '';
  if (base === 'float') {
    // float(p): real up to 24 bits, double precision above; float alone is double precision.
    base = mod && Number(mod.slice(1, -1)) <= 24 ? 'real' : 'double precision';
    mod = '';
  }
  if (base === 'character' && !mod) mod = '(1)';
  // bit is bit(1); bpchar with a length is character(n), without one it stays bpchar; numeric(p) is numeric(p,0).
  if (base === 'bit' && !mod) mod = '(1)';
  if (base === 'bpchar' && mod) base = 'character';
  if (base === 'numeric' && /^\(\d+\)$/.test(mod)) mod = `${mod.slice(0, -1)},0)`;
  for (const t of ['timestamp', 'time']) {
    if (base === t || base === `${t} with time zone`) {
      const tz = base.endsWith('zone') || zone.trim() === 'with time zone' ? 'with' : 'without';
      return `${t}${mod} ${tz} time zone${arrays}`;
    }
  }
  if (zone) return text;
  return `${base}${mod}${arrays}`;
}

/**
 * DEFAULT NULL, in parentheses or cast any number of times: no default a row
 * can use. (Postgres stores no default for a bare null of the column's own
 * type, heap.c AddRelationNewConstraints; for a domain or another type it
 * stores the cast, but a NOT NULL column still refuses the row.)
 */
function isNullExpr(expr) { return nullCasts(expr) !== null; }

/** For a null default: the types it is cast to, in one spelling each; null for any other expression. */
function nullCasts(expr) {
  let t = unwrap(expr);
  const casts = [];
  for (;;) {
    if (plain(t[0], 'cast') && isOp(t[1], '(')) {
      const inner = new Cursor(t); inner.i = 1; const g = inner.group();
      if (!inner.done()) return null;
      const as = g.findIndex((tk, k) => plain(tk, 'as') && k > 0);
      if (as < 0) return null;
      casts.push(normalizeType(g.slice(as + 1)));
      t = unwrap(g.slice(0, as));
      continue;
    }
    // x::type[::type...]: drop the last cast and look again.
    let depth = 0;
    let cast = -1;
    t.forEach((tk, k) => { if (isOp(tk, '(') || isOp(tk, '[')) depth += 1; if (isOp(tk, ')') || isOp(tk, ']')) depth -= 1; if (depth === 0 && isOp(tk, '::')) cast = k; });
    if (cast > 0) { casts.push(normalizeType(t.slice(cast + 1))); t = unwrap(t.slice(0, cast)); continue; }
    return t.length === 1 && plain(t[0], 'null') ? casts : null;
  }
}

/**
 * Whether Postgres keeps a pg_attrdef entry for this default (atthasdef):
 * none for a null of the column's own type (heap.c drops a null Const), one
 * for a null cast through another type (measured on 16.15:
 * `int default (null)::text::int` has atthasdef true). undefined: cannot tell.
 */
function storesDefault(expr, type) {
  const casts = nullCasts(expr);
  if (casts === null) return true;
  return casts.every((c) => c === type) ? false : undefined;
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
      col.nullDefault = !col.hasDefault;
      col.attrdef = storesDefault(expr, col.type);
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
      // GENERATED ALWAYS|BY DEFAULT AS IDENTITY [(options)] is NOT NULL as well;
      // GENERATED ALWAYS AS (expr) STORED is not. Read by hand: DEFAULT here is not a default.
      const always = cur.eat('always');
      if (!always && !cur.eat('by', 'default')) throw new Unreadable(`a GENERATED clause: ${render(tokens)}`);
      if (!cur.eat('as')) throw new Unreadable(`a GENERATED clause: ${render(tokens)}`);
      if (cur.eat('identity')) {
        if (isOp(cur.peek(), '(') && sequenceNamed(cur.group())) throw new Unreadable(`an identity with SEQUENCE NAME, whose sequence this reader does not name: ${render(tokens)}`);
        col.notNull = true; col.sequence = true; col.identity = true; col.kind = always ? 'identity always' : 'identity by default';
      } else {
        const expr = always ? cur.group() : null;
        if (!expr || !cur.eat('stored')) throw new Unreadable(`a GENERATED clause: ${render(tokens)}`);
        col.kind = 'generated';
        col.generatedTokens = unwrap(expr);
        col.generatedAs = render(col.generatedTokens);
      }
      col.hasDefault = true;
    } else if (cur.is('collate')) {
      // A collation changes what a unique index on the column counts as equal; pg_get_indexdef does not show it.
      throw new Unreadable(`a column with COLLATE, which this reader does not compare: ${render(tokens)}`);
    } else if (cur.eat('deferrable') || cur.eat('initially') || cur.eat('not', 'deferrable')) {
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
  if (tokens[0]?.t === 'id' && isOp(tokens[1], '.') && tokens[2]?.t === 'id') return `${tokens[0].v}.${tokens[2].v}`;
  return tokens[0]?.t === 'id' ? tokens[0].v : null;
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
  let deferrable = false;
  let deferred = false;
  while (!c.done()) {
    if (c.eat('include')) { include = c.group() ?? []; continue; }
    if (c.eat('with')) { c.group(); continue; }
    if (c.eat('using', 'index', 'tablespace')) { c.name(); continue; }
    if (c.eat('not', 'deferrable') || c.eat('initially', 'immediate')) continue;
    if (c.eat('deferrable')) { deferrable = true; continue; }
    // INITIALLY DEFERRED makes the key DEFERRABLE too (measured on 16.15: condeferrable true).
    if (c.eat('initially', 'deferred')) { deferrable = true; deferred = true; continue; }
    throw new Unreadable(`a key clause: ${render(c.rest())}`);
  }
  if (deferrable) defer.push(...tokensFor(deferred ? 'deferrable initially deferred' : 'deferrable'));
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

/** Identity options naming the sequence. */
const sequenceNamed = (tokens) => tokens.some((tk, j) => plain(tk, 'sequence') && plain(tokens[j + 1], 'name'));

/** CREATE or ALTER SEQUENCE ... OWNED BY a column (not NONE). */
function ownedBy(tokens) {
  return tokens.some((tk, j) => plain(tk, 'owned') && plain(tokens[j + 1], 'by') && !plain(tokens[j + 2], 'none'));
}

/** A function or procedure body (any string of the statement) with ALTER, CREATE, DROP or EXECUTE in it. */
function bodyChangesTables(tokens) {
  return tokens.some((tk) => {
    if (tk.t !== 'str') return false;
    let inner;
    try { inner = lex(tk.v); } catch { return /\b(alter|create|drop|execute)\b/i.test(tk.v); }
    // A string inside the body (a DO block, an EXECUTE text) is read the same way.
    return inner.some((x) => x.t === 'id' && !x.q && ['alter', 'create', 'drop', 'execute'].includes(x.v)) || bodyChangesTables(inner);
  });
}

/** The expression of a CHECK as kept (`check (expr) [no inherit]` or `(expr)`), or null. */
function checkExpr(def) {
  const c = new Cursor(def);
  c.eat('check');
  return c.group();
}

/**
 * Does a check refuse every row in which the names `nulls` are NULL, whatever
 * the rest of the row holds? That is a NOT NULL in all but name (`check (z is
 * not null)`, often NOT VALID). Read in three-valued logic: `z IS NULL` and
 * `z ISNULL` true, `z IS NOT NULL` and `z NOTNULL` false, any other part any
 * value. A check that refuses NULL only together with other
 * values is a check constraint, which PR c's ruling leaves to a person.
 */
function refusesNull(def, nulls) {
  const expr = checkExpr(def);
  if (!expr) return false;
  const T = 'T';
  const F = 'F';
  const N = 'N';
  const ANY = new Set([T, F, N]);
  const or3 = (a, b) => (a === T || b === T ? T : a === N || b === N ? N : F);
  const and3 = (a, b) => (a === F || b === F ? F : a === N || b === N ? N : T);
  const both = (x, y, f) => new Set([...x].flatMap((a) => [...y].map((b) => f(a, b))));
  const isNull = (tk) => tk?.t === 'id' && nulls.has(tk.v);
  const mentions = (t) => t.some((tk, j) => isNull(tk) && !isOp(t[j - 1], '.') && !isOp(t[j + 1], '('));
  const split = (t, word) => {
    const parts = [[]];
    let depth = 0;
    for (let k = 0; k < t.length; k += 1) {
      const tk = t[k];
      if (isOp(tk, '(')) depth += 1;
      if (isOp(tk, ')')) depth -= 1;
      // BETWEEN x AND y: that AND is the BETWEEN's.
      const ofBetween = word === 'and' && t.slice(0, k).reverse().find((x) => plain(x, 'between') || plain(x, 'and')) && plain(t.slice(0, k).reverse().find((x) => plain(x, 'between') || plain(x, 'and')), 'between');
      if (depth === 0 && plain(tk, word) && !ofBetween) parts.push([]); else parts[parts.length - 1].push(tk);
    }
    return parts;
  };
  const value = (t) => {
    if (!t.length) return ANY;
    const ors = split(t, 'or');
    if (ors.length > 1) return ors.map(value).reduce((x, y) => both(x, y, or3));
    const ands = split(t, 'and');
    if (ands.length > 1) return ands.map(value).reduce((x, y) => both(x, y, and3));
    if (plain(t[0], 'not')) return new Set([...value(t.slice(1))].map((v) => (v === T ? F : v === F ? T : N)));
    if (isOp(t[0], '(') && isOp(t[t.length - 1], ')')) {
      let depth = 0;
      const closesAtEnd = t.every((tk, j) => { if (isOp(tk, '(')) depth += 1; if (isOp(tk, ')')) depth -= 1; return depth > 0 || j === t.length - 1; });
      if (closesAtEnd) return value(t.slice(1, -1));
    }
    if (!mentions(t)) return ANY;
    // x IS [NOT] NULL, ISNULL, NOTNULL, IS [NOT] DISTINCT FROM NULL, where x is the column, in parentheses or cast
    // (a cast of NULL is NULL), or a row of plain columns: a row IS NOT NULL is false when one of them is NULL.
    const ends = (...w) => t.length > w.length && w.every((x, k) => plain(t[t.length - w.length + k], x));
    const forms = [[['is', 'null'], T], [['isnull'], T], [['is', 'not', 'null'], F], [['notnull'], F],
      [['is', 'not', 'distinct', 'from', 'null'], T], [['is', 'distinct', 'from', 'null'], F]];
    for (const [w, out] of forms) {
      if (!ends(...w)) continue;
      const s = nullSubject(t.slice(0, t.length - w.length));
      if (s === 'null') return new Set([out]);
      if (s === 'row-with-null' && out === F) return new Set([F]);
      return ANY;
    }
    // Any other part: NULL for a strict operator, any value otherwise. Only an always-false check counts, and NULL is
    // never false, so the two need not be told apart.
    return ANY;
  };
  // The column itself, (x), x::type, or ROW(...)/(a, b) holding it: 'null', 'row-with-null', or null.
  const nullSubject = (s) => {
    let u = s;
    for (;;) {
      const at = u.findLastIndex((tk) => isOp(tk, '::'));
      if (at > 0 && u.slice(at + 1).every((tk) => tk.t === 'id' || tk.t === 'num' || ['(', ')', '[', ']', '.', ','].includes(tk.v))) { u = u.slice(0, at); continue; }
      if (u.length >= 2 && isOp(u[0], '(') && isOp(u[u.length - 1], ')')) {
        let depth = 0;
        const whole = u.every((tk, j) => { if (isOp(tk, '(')) depth += 1; if (isOp(tk, ')')) depth -= 1; return depth > 0 || j === u.length - 1; });
        if (whole) {
          const parts = splitTop(u.slice(1, -1));
          if (parts.length === 1) { u = parts[0]; continue; }
          return parts.some((p) => p.length === 1 && isNull(p[0])) ? 'row-with-null' : null;
        }
      }
      if (plain(u[0], 'row') && isOp(u[1], '(')) return nullSubject(u.slice(1)) === 'null' ? 'row-with-null' : nullSubject(u.slice(1));
      break;
    }
    return u.length === 1 && isNull(u[0]) ? 'null' : null;
  };
  const v = value(expr);
  return v.size === 1 && v.has(F);
}

/**
 * A column type's domain, with what it inherits from the domains it is over:
 * { notNull, hasDefault, files }. Only by schema-qualified name; undefined for
 * a type that is no domain this tree made.
 */
function domainOf(tree, name) {
  let d = name ? tree.domains.get(name) : undefined;
  if (!d) return undefined;
  let notNull = false;
  // The column's domain's own default only: one over another copied the other's when it was made.
  const hasDefault = Boolean(d.hasDefault);
  const files = [];
  for (let depth = 0; d && depth < 32; depth += 1) {
    notNull ||= d.notNull || d.rejectsNull;
    files.push(d.file);
    d = d.base ? tree.domains.get(d.base) : undefined;
  }
  return { notNull, hasDefault, files };
}

/** Words that go on in a type name after its first: `timestamp with time zone`, `double precision`. */
const TYPE_WORDS = new Set(['with', 'without', 'time', 'zone', 'varying', 'precision']);

/**
 * The columns a check's expression uses, as heap.c finds them (its Vars):
 * not a type after :: or AS in CAST, not a function's name, not a field after a dot.
 * null when a name that is a column stands where this reader cannot tell.
 */
function columnRefs(tokens, columns) {
  const used = new Set();
  for (let k = 0; k < tokens.length; k += 1) {
    const tk = tokens[k];
    const castTo = isOp(tokens[k - 1], '::') || (plain(tokens[k - 1], 'as') && tokens.slice(0, k).some((x) => plain(x, 'cast')));
    if (castTo && tk.t === 'id') {
      // The type: a schema, its name, the words that go on with it, a size, array marks.
      let j = k;
      if (isOp(tokens[j + 1], '.')) j += 2;
      while (tokens[j + 1]?.t === 'id' && TYPE_WORDS.has(tokens[j + 1].v) && !tokens[j + 1].q) j += 1;
      k = j;
      continue;
    }
    if (tk.t !== 'id' || !columns.has(tk.v)) continue;
    // A call's name, a field after a dot, or a type before a string ('2020-01-01' as date): not a column.
    if (isOp(tokens[k + 1], '(') || isOp(tokens[k - 1], '.') || (tokens[k + 1]?.t === 'str' && !tk.q)) continue;
    if (isOp(tokens[k + 1], '.')) return null; // table.column, or a row's field: not read
    used.add(tk.v);
  }
  return [...used];
}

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
    // A DO run from inside another (through EXECUTE): its ways cannot be kept apart here, so they must end alike.
    const ways = runDo(tree, cur.rest(), ctx);
    if (ways.length > 1) throw new Unreadable('a DO block run from inside another, whose keys or columns depend on a condition this reader cannot read');
    tree.become(ways[0]);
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
      // Kept by its schema-qualified name: a domain of the same name in another schema is another domain.
      const dname = q();
      cur.eat('as');
      const baseType = cur.until(['default', 'constraint', 'not', 'null', 'check', 'collate']);
      const base = typeName(baseType);
      tree.checkTypeName(base);
      // Compared as its base type: its NOT NULL, default and checks are read where they count (required columns).
      const def = normalizeType(baseType);
      let notNull = false;
      let rejectsNull = false;
      let own = null;
      const conNames = [];
      while (!cur.done()) {
        if (cur.eat('default')) { own = !isNullExpr(cur.until(['constraint', 'not', 'null', 'check', 'collate'])); continue; }
        if (cur.is('collate')) refuse('a domain with COLLATE, which this reader does not compare');
        const cname = cur.eat('constraint') ? cur.name() : null;
        if (cur.eat('not', 'null')) { notNull = true; continue; }
        if (cur.eat('null')) continue;
        if (cur.eat('check')) {
          const body = cur.group();
          // typecmds.c domainAddConstraint names an unnamed check with ChooseConstraintName: not modelled.
          if (!body || !cname) refuse('a domain CHECK without a name');
          conNames.push(cname);
          if (refusesNull([{ t: 'op', v: '(' }, ...body, { t: 'op', v: ')' }], new Set(['value']))) rejectsNull = true;
          cur.eat('not', 'valid');
          continue;
        }
        refuse('a CREATE DOMAIN this reader does not know');
      }
      // typecmds.c DefineDomain: a domain over another copies the other's default once, when it is made; its NOT NULL and
      // checks are the other's too, at every insert (measured on 16.15).
      const over = tree.domains.get(base);
      tree.domains.set(dname, { notNull, rejectsNull, hasDefault: own ?? Boolean(over && domainOf(tree, base).hasDefault), base, file: tree.file, def, conNames });
      tree.consUnknown.elsewhere = true;
      return;
    }
    // A constraint trigger is a row of pg_constraint, and takes its name from the names Postgres gives keys (measured).
    if (cur.is('constraint', 'trigger')) refuse('CREATE CONSTRAINT TRIGGER, whose name is a constraint name of the schema');
    const temp = cur.eat('temporary') || cur.eat('temp') || cur.eat('local', 'temporary') || cur.eat('local', 'temp');
    // A temporary table lives in its own session's schema and is gone at its end.
    if (temp && cur.eat('table')) return;
    // An extension can make, take or own tables and indexes in any schema.
    if (cur.is('extension')) refuse('CREATE EXTENSION, which can make tables and indexes this reader does not see');
    cur.eat('recursive');
    if (cur.eat('materialized', 'view') || cur.eat('view') || cur.eat('sequence') || cur.eat('foreign', 'table')) {
      if (ownedBy(tokens)) refuse('a sequence OWNED BY a column, which goes when the column goes');
      cur.eat('if', 'not', 'exists');
      const n = cur.qname();
      if (typeof n === 'string') tree.otherRels.add(n);
      return;
    }
    if (cur.eat('type')) {
      // A composite type is a row of pg_class (its name is taken for a relation); an enum, range or shell is not.
      const n = cur.qname();
      if (typeof n !== 'string') refuse('CREATE TYPE of an unqualified name');
      // What the type is, as written: a column of that name in two trees is the same column only when the type is the same.
      tree.typeDefs.set(n, { def: render(cur.rest()), file: tree.file });
      if (cur.eat('as') && isOp(cur.peek(), '(')) tree.otherRels.add(n);
      return;
    }
    if (cur.eat('schema')) {
      // Only CREATE SCHEMA [IF NOT EXISTS] name [AUTHORIZATION role]: one with elements makes tables this reader would not see.
      cur.eat('if', 'not', 'exists');
      if (!cur.is('authorization')) cur.name();
      if (cur.eat('authorization')) cur.name();
      if (!cur.done()) refuse('CREATE SCHEMA with elements');
      return;
    }
    // A function or procedure whose body changes tables: when it runs (a call, a trigger) is not followed.
    if ((cur.is('function') || cur.is('procedure')) && bodyChangesTables(tokens)) refuse('a function whose body changes tables (ALTER, CREATE, DROP or EXECUTE)');
    // An event trigger runs its function on later DDL.
    if (cur.is('event', 'trigger')) refuse('CREATE EVENT TRIGGER, whose function runs on later statements');
    // Outside this area, and they make no table, column, key or index:
    if (cur.eat('function') || cur.eat('procedure') || cur.eat('trigger') || cur.eat('policy')
      || cur.eat('aggregate') || cur.eat('operator') || cur.eat('cast') || cur.eat('rule') || cur.eat('role') || cur.eat('event', 'trigger')
      || cur.eat('publication') || cur.eat('collation') || cur.eat('language') || cur.eat('trusted') || cur.eat('text', 'search')
      || cur.eat('statistics') || cur.eat('user') || cur.eat('group')) return;
    refuse('a CREATE this reader does not know');
  }

  if (cur.eat('drop', 'table')) {
    // CASCADE takes foreign keys of other tables, views, and any column of another table whose type is this table's row.
    if (tokens.some((tk) => plain(tk, 'cascade'))) refuse('DROP TABLE ... CASCADE, which can take columns and constraints of other tables');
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
      // tablecmds.c RenameRelation: ALTER INDEX ... RENAME renames whatever relation has the name, a table too.
      if (tree.tables.has(n)) { tree.renameTable(n, cur.name()); return; }
      if (tree.otherRels.has(n)) { tree.renameOther(n, cur.name()); return; }
      if (ifExists && !tree.indexes.has(n)) return;
      tree.renameIndex(n, cur.name());
      return;
    }
    // SET (...), RESET (...), SET TABLESPACE, ALTER COLUMN n SET STATISTICS: no change here. Anything else
    // (DEPENDS ON EXTENSION, which lets DROP EXTENSION take the index; SET SCHEMA; RENAME of a column) is refused.
    if (cur.is('set', 'tablespace') || (cur.is('set') && isOp(cur.peek(1), '(')) || (cur.is('reset') && isOp(cur.peek(1), '('))
      || (cur.is('alter') && tokens.some((tk, j) => plain(tk, 'set') && plain(tokens[j + 1], 'statistics')))) return;
    refuse('an ALTER INDEX this reader does not know');
  }

  if (cur.eat('alter', 'table')) {
    const ifExists = cur.eat('if', 'exists');
    cur.eat('only');
    const name = q();
    if (cur.is('rename', 'to') && !tree.tables.has(name)) {
      // tablecmds.c RenameRelation: ALTER TABLE ... RENAME TO renames an index, view or sequence of that name too.
      cur.eat('rename', 'to');
      if (tree.indexes.has(name)) { tree.renameIndex(name, cur.name()); return; }
      if (tree.otherRels.has(name)) { tree.renameOther(name, cur.name()); return; }
      if (ifExists) return;
      tree.renameTable(name, cur.name());
      return;
    }
    if (ifExists && !tree.tables.has(name)) {
      // A view, sequence or index of that name is not skipped: what the action does to it is not read here.
      if (tree.indexes.has(name) || tree.otherRels.has(name)) refuse('ALTER TABLE IF EXISTS of a relation that is not a table');
      return;
    }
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
    // Postgres runs the actions of one ALTER TABLE in passes, written order within each (tablecmds.c ATPrepCmd).
    const actions = splitTop(cur.rest()).map((a, k) => ({ a, k, pass: alterPass(a) }));
    actions.sort((x, y) => x.pass - y.pass || x.k - y.k);
    for (const { a } of actions) alterAction(tree, name, a, refuse);
    return;
  }

  // ROLLBACK, SAVEPOINT, ABORT, ROLLBACK TO and END would undo or end what this reader has applied.
  if (cur.is('rollback') || cur.is('savepoint') || cur.is('abort') || cur.is('release') || cur.is('prepare')) refuse('transaction control other than BEGIN and COMMIT');
  // SELECT ... INTO name outside PL/pgSQL makes a table (as CREATE TABLE AS does).
  if ((cur.is('select') || cur.is('with')) && (() => { let d = 0; return tokens.some((tk, j) => { if (isOp(tk, '(')) d += 1; if (isOp(tk, ')')) d -= 1; return d === 0 && plain(tk, 'into') && !plain(tokens[j - 1], 'insert') && !plain(tokens[j - 1], 'merge'); }); })()) {
    refuse('SELECT ... INTO, which makes a table');
  }
  if (cur.eat('comment') || cur.eat('grant') || cur.eat('revoke') || cur.eat('insert') || cur.eat('update') || cur.eat('delete')
    || cur.eat('select') || cur.eat('lock') || cur.eat('set') || cur.eat('reset') || cur.eat('begin') || cur.eat('commit') || cur.eat('end') || cur.eat('start', 'transaction')
    || cur.eat('analyze') || cur.eat('vacuum') || cur.eat('notify') || cur.eat('truncate') || cur.eat('with')
    || cur.eat('refresh', 'materialized', 'view') || cur.eat('cluster') || cur.eat('reindex') || cur.eat('call') || cur.eat('perform')
    || cur.eat('discard') || cur.eat('listen') || cur.eat('security', 'label')) return;

  if (cur.is('drop', 'domain') || cur.is('alter', 'domain')) {
    const drop = cur.eat('drop', 'domain');
    if (!drop) cur.eat('alter', 'domain');
    if (drop) {
      cur.eat('if', 'exists');
      if (tokens.some((tk) => plain(tk, 'cascade'))) refuse('DROP DOMAIN ... CASCADE takes columns with it');
      for (const part of splitTop(cur.rest())) { const n = new Cursor(part).qname(); if (typeof n !== 'string') refuse('DROP DOMAIN of an unqualified name'); tree.domains.delete(n); }
      return;
    }
    const n = q();
    const d = tree.domains.get(n);
    if (!d) refuse('ALTER DOMAIN of a domain this reader does not know');
    if (cur.eat('set', 'not', 'null')) d.notNull = true;
    else if (cur.eat('drop', 'not', 'null')) d.notNull = false;
    else if (cur.eat('set', 'default')) d.hasDefault = !isNullExpr(cur.rest());
    else if (cur.eat('drop', 'default')) d.hasDefault = false;
    else if (cur.eat('add')) {
      const cname = cur.eat('constraint') ? cur.name() : null;
      if (cur.eat('not', 'null')) d.notNull = true;
      else if (cur.eat('check')) {
        const body = cur.group();
        if (!body || !cname) refuse('a domain CHECK without a name');
        d.conNames = [...d.conNames, cname];
        if (refusesNull([{ t: 'op', v: '(' }, ...body, { t: 'op', v: ')' }], new Set(['value']))) d.rejectsNull = true;
      } else refuse('an ALTER DOMAIN ADD this reader does not know');
    } else if (cur.is('validate') || cur.is('owner')) return;
    // DROP CONSTRAINT may take a NOT NULL check; RENAME and SET SCHEMA move it: refused.
    else refuse('an ALTER DOMAIN this reader does not know');
    d.file = tree.file;
    return;
  }

  if (cur.is('drop') || cur.is('alter')) {
    const drop = cur.eat('drop');
    if (!drop) cur.eat('alter');
    // Relations of pg_class that are not tables: a view, materialized view, sequence, foreign table or composite type.
    const relKindWord = cur.eat('materialized', 'view') ? 'materialized view' : cur.eat('view') ? 'view' : cur.eat('sequence') ? 'sequence'
      : cur.eat('foreign', 'table') ? 'foreign table' : cur.eat('type') ? 'type' : null;
    if (relKindWord) {
      if (drop) {
        cur.eat('if', 'exists');
        // CASCADE from a sequence or type can take a column default or a column with it; from a view, a column or a
        // domain of its row type (measured on 16.15).
        if (tokens.some((tk) => plain(tk, 'cascade'))) refuse(`DROP ${relKindWord.toUpperCase()} ... CASCADE, which can take columns or defaults with it`);
        for (const part of splitTop(cur.rest())) {
          const n = new Cursor(part).qname();
          // DROP TYPE drops a domain too (measured on 16.15).
          if (typeof n === 'string') { tree.otherRels.delete(n); tree.forgetSequence(n); if (relKindWord === 'type') { tree.typeDefs.delete(n); tree.domains.delete(n); } }
        }
        return;
      }
      // ALTER TYPE renames a type, its values or attributes, or adds some: a column of that type changes with it.
      if (relKindWord === 'type') refuse('ALTER TYPE, which changes what a column of that type is');
      // OWNED BY a column, or NONE (a serial's sequence then stays when its column goes).
      if (tokens.some((tk, j) => plain(tk, 'owned') && plain(tokens[j + 1], 'by'))) refuse('ALTER SEQUENCE ... OWNED BY, which changes when the sequence goes');
      cur.eat('if', 'exists');
      const n = cur.qname();
      if (typeof n === 'string' && tree.tables.has(n)) refuse(`ALTER ${relKindWord.toUpperCase()} of a table`);
      // tablecmds.c renameatt: RENAME COLUMN through ALTER VIEW and the like reaches a table's column too; RENAME ATTRIBUTE a type's.
      if (cur.is('rename') && !cur.is('rename', 'to') && !(relKindWord === 'type' && cur.is('rename', 'value'))) refuse(`ALTER ${relKindWord.toUpperCase()} ... RENAME of a column`);
      if (cur.eat('set', 'schema')) refuse(`ALTER ${relKindWord.toUpperCase()} SET SCHEMA`);
      if (cur.eat('rename', 'to') && typeof n === 'string') tree.renameOther(n, cur.name());
      return;
    }
    // Objects that hold no table, column, key or index: dropped or altered here, nothing in this area moves.
    const word = cur.peek();
    // Not EXTENSION: DROP EXTENSION takes the tables and indexes it owns (ALTER EXTENSION ... ADD), CASCADE or not.
    const KINDS = ['function', 'procedure', 'trigger', 'policy', 'rule', 'role', 'aggregate', 'operator', 'publication', 'subscription', 'event', 'cast', 'default', 'user', 'group', 'collation', 'language', 'text', 'statistics', 'routine'];
    if (!word || word.t !== 'id' || !KINDS.includes(word.v)) refuse(`a ${drop ? 'DROP' : 'ALTER'} this reader does not know (a schema, DROP OWNED, a server and the like can move or drop tables)`);
    // CASCADE from a function or extension can take a column default, a generated column or an index on an expression with it.
    if (drop && tokens.some((tk) => plain(tk, 'cascade'))
      && !['trigger', 'policy', 'rule', 'role', 'publication', 'subscription', 'event', 'user', 'group', 'statistics'].includes(word.v)) {
      refuse('DROP ... CASCADE of something that columns, defaults or keys can depend on');
    }
    // ALTER FUNCTION ... DEPENDS ON EXTENSION ties it to an extension this reader does not follow; harmless, but refused with the rest.
    if (tokens.some((tk, j) => plain(tk, 'depends') && plain(tokens[j + 1], 'on'))) refuse('DEPENDS ON EXTENSION');
    return;
  }
  refuse('a statement this reader does not know');
}

/**
 * The pass an ALTER TABLE action runs in (tablecmds.c, AT_PASS_*): every DROP
 * first (0), ALTER COLUMN TYPE (1), ADD COLUMN (4), ADD CONSTRAINT (5),
 * SET NOT NULL (6), SET DEFAULT and ADD GENERATED (9), the rest (10).
 */
function alterPass(action) {
  const c = new Cursor(action);
  if (c.eat('drop')) return 0;
  if (c.eat('add')) {
    if (c.is('column') || !(c.is('constraint') || c.is('primary') || c.is('unique') || c.is('check') || c.is('foreign') || c.is('exclude'))) return 4;
    return 5;
  }
  if (c.eat('alter')) {
    c.eat('column');
    c.name();
    if (c.is('drop')) return 0;
    if (c.is('type') || c.is('set', 'data', 'type')) return 1;
    if (c.is('set', 'not', 'null')) return 6;
    if (c.is('set', 'default') || c.is('add', 'generated')) return 9;
  }
  return 10;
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
    const col = cur.name();
    // CASCADE takes views, and generated columns, indexes and constraints that use the column (measured).
    if (cur.eat('cascade')) refuse('DROP COLUMN ... CASCADE, which can take other columns with it');
    tree.dropColumn(name, col, ifExists);
    return;
  }
  if (cur.eat('alter')) {
    if (cur.eat('constraint')) return; // DEFERRABLE and the like
    cur.eat('column');
    const col = cur.name();
    if (cur.eat('set', 'not', 'null')) return tree.alterColumn(name, col, { notNull: true });
    if (cur.eat('drop', 'not', 'null')) return tree.alterColumn(name, col, { notNull: false });
    if (cur.eat('set', 'default')) {
      const now = tree.tables.get(name)?.columns.get(col);
      const isNull = isNullExpr(cur.rest());
      const onDomain = Boolean(domainOf(tree, now?.typeName));
      return tree.alterColumn(name, col, { hasDefault: !isNull, nullDefault: isNull, attrdef: isNull && onDomain ? true : storesDefault(cur.rest(), now?.type) });
    }
    if (cur.eat('drop', 'default')) return tree.alterColumn(name, col, { hasDefault: false, nullDefault: false, attrdef: false });
    if (cur.eat('set', 'data', 'type') || cur.eat('type')) {
      const ty = cur.until(['using', 'collate']);
      if (cur.is('collate')) refuse('ALTER COLUMN TYPE ... COLLATE, which this reader does not compare');
      return tree.alterColumn(name, col, { type: normalizeType(ty), typeName: typeName(ty) });
    }
    // An identity column counts as having a default for inserts, but has no pg_attrdef entry: atthasdef is false.
    if (cur.eat('add', 'generated')) {
      const always = cur.eat('always');
      if (!always && !cur.eat('by', 'default')) refuse('an ADD GENERATED this reader does not know');
      if (sequenceNamed(cur.rest())) refuse('an identity with SEQUENCE NAME, whose sequence this reader does not name');
      // tablecmds.c ATExecAddIdentity: an identity is NOT NULL already, and makes a sequence named for the column.
      const seqName = `${tree.schemaOf(name)}.${tree.chooseName(tree.schemaOf(name), name.split('.')[1], col, 'seq', { relations: true, constraints: false })}`;
      tree.otherRels.add(seqName);
      return tree.alterColumn(name, col, { hasDefault: true, identity: true, attrdef: false, seqName, kind: always ? 'identity always' : 'identity by default' });
    }
    if (cur.is('set', 'generated') || cur.is('set', 'increment') || cur.is('set', 'start') || cur.is('restart')) {
      // SET GENERATED ALWAYS|BY DEFAULT and sequence options, in any order.
      let kind;
      for (let k = cur.i; k < cur.t.length; k += 1) {
        if (plain(cur.t[k], 'generated')) kind = plain(cur.t[k + 1], 'always') ? 'identity always' : 'identity by default';
      }
      return tree.alterColumn(name, col, kind ? { kind } : {});
    }
    if (cur.eat('drop', 'identity')) {
      const ifExists = cur.eat('if', 'exists');
      const was = tree.tables.get(name)?.columns.get(col);
      // tablecmds.c ATExecDropIdentity: on a column that is no identity, IF EXISTS is a notice that changes nothing;
      // without it, an error.
      if (was && !was.identity) {
        if (ifExists || tree.guarded) return;
        throw new Unreadable(`DROP IDENTITY of ${name}.${col}, which is no identity column`);
      }
      // tablecmds.c ATExecDropIdentity drops the identity's sequence (measured).
      const seq = was?.seqName;
      if (seq) tree.otherRels.delete(seq);
      return tree.alterColumn(name, col, { hasDefault: false, identity: false, kind: 'plain', seqName: null });
    }
    if (cur.eat('drop', 'expression')) return tree.alterColumn(name, col, { hasDefault: false, attrdef: false, kind: 'plain', generatedAs: null, generatedTokens: null });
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
  // Views, sequences and composite types too: a guard or a name Postgres gives can depend on them.
  return JSON.stringify([cols.map(([q, c, k]) => [q, c.map(([n, v]) => [n, v.type, v.notNull, v.hasDefault, v.identity, v.attrdef, v.kind, v.generatedAs, Boolean(v.nullDefault)]), k]), ixs,
    [...tree.domains].map(([n, d]) => [n, d.notNull, d.rejectsNull, d.hasDefault, d.def, d.conNames]), [...tree.typeDefs].map(([n, d]) => [n, d.def]), [...tree.otherRels].sort()]);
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
      // A label lets a name be written label.name, which this reader does not follow.
      if (isOp(c.peek(), '<<')) throw new Unreadable('a DO block with a label');
      if (c.eat('declare')) { inDeclare = true; continue; }
      if (c.eat('begin')) { inDeclare = false; events.push({ k: 'begin' }); continue; }
      if (inDeclare) {
        // name [CONSTANT] type [:= | DEFAULT expr]: the value, when it is given.
        const at = c.t.findIndex((tk, j) => j > 0 && (isOp(tk, ':=') || isOp(tk, '=') || plain(tk, 'default')));
        if (c.peek()?.t === 'id') events.push({ k: 'decl', name: c.peek().v, expr: at > 0 ? c.t.slice(at + 1) : null });
        c.i = c.t.length;
        break;
      }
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
      if (c.eat('for') || c.is('foreach')) {
        // FOR a, b IN ...: each target is given a value. A row's fields are read only when there is one target.
        const each = c.eat('foreach');
        const loopVars = [c.name()];
        while (c.op(',')) loopVars.push(c.name());
        const loopVar = loopVars.length === 1 ? loopVars[0] : null;
        if (each) { c.until(['loop']); c.eat('loop'); events.push({ k: 'loop', loopVar, loopVars, query: [] }); continue; }
        c.eat('in');
        const query = c.until(['loop']);
        c.eat('loop');
        events.push({ k: 'loop', loopVar, loopVars, query });
        continue;
      }
      if (c.eat('while')) { c.until(['loop']); c.eat('loop'); events.push({ k: 'loop', query: [] }); continue; }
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
  // The system's own schemas, and anything an extension may have made: not this reader's to say.
  const schema = q.split('.')[0];
  if (schema.startsWith('pg_') || schema === 'information_schema') return null;
  return 'none';
}

/** A name inside a string, as to_regclass and ::regclass read it. */
function regName(text) {
  if (/["\s]/.test(text) || text.split('.').some(tooLong)) return null;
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
    // A string compared with a name is cut to 63 bytes as the name is: a longer one is not read.
    if (t.length === 1 && t[0].t === 'str') return tooLong(t[0].v) ? null : { str: t[0].v };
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
    const cols = names.map((n) => tree.tables.get(q).columns.get(n)).filter(Boolean);
    if (hd !== undefined && cols.some((col) => col.attrdef === undefined)) return null;
    return cols.some((col) => (nn === undefined || col.notNull === nn) && (hd === undefined || col.attrdef === hd));
  }
  if (rel === 'information_schema.columns' || rel === 'information_schema.tables') {
    const isCols = rel.endsWith('columns');
    if (!only('table_schema', 'table_name', ...(isCols ? ['column_name', 'is_nullable'] : []))) return null;
    const [schema] = strs('table_schema') ?? [];
    const [table] = strs('table_name') ?? [];
    if (!schema || !table || (strs('table_schema').length !== 1) || (strs('table_name').length !== 1)) return null;
    // These views hold the names as text: compared as written, case and all, not as identifiers.
    const kind = relKind(tree, `${schema}.${table}`);
    if (kind === 'none' || kind === 'index') return false;
    if (kind !== 'table') return null;
    if (!isCols) return true;
    const names = strs('column_name');
    if (names && names.some((n) => n === undefined)) return null;
    const nullable = strs('is_nullable');
    if (nullable && (nullable.length !== 1 || !['YES', 'NO'].includes(nullable[0]))) return null;
    const t = tree.tables.get(`${schema}.${table}`);
    // information_schema.sql: is_nullable is NO when attnotnull, or when the column's own type is a domain with
    // typnotnull. A domain over a NOT NULL domain has typnotnull false (measured on 16.15), so only the first counts.
    const notNull = (col) => col.notNull || Boolean(col.typeName && tree.domains.get(col.typeName)?.notNull);
    return [...t.columns].some(([n, col]) => (!names || names.includes(n)) && (!nullable || (nullable[0] === 'NO') === notNull(col)));
  }
  if (rel === 'pg_indexes') {
    if (!only('schemaname', 'tablename', 'indexname') || !want.has('schemaname') || !want.has('indexname')) return null;
    const schemas = strs('schemaname');
    const names = strs('indexname');
    const tables = strs('tablename');
    if ([schemas, names, tables].some((l) => l && l.some((v) => v === undefined))) return null;
    return schemas.some((schema) => names.some((n) => {
      const ix = tree.indexes.get(`${schema}.${n}`);
      return Boolean(ix) && (!tables || tables.includes(ix.table.split('.')[1]));
    }));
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
    // AND binds before OR: with an OR at the top, no part holds for every row.
    if (depth === 0 && plain(tk, 'or')) return null;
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
 * A query over pg_constraint that can find only checks and foreign keys: its
 * WHERE holds, as one of its top-level AND parts, contype = 'c' or 'f' (or IN
 * of those), and it has no OR at that level and no UNION, INTERSECT or EXCEPT.
 * Returns the tables it is limited to (by conrelid, or by joins to pg_class
 * and pg_namespace and their names; null for any table), and what each
 * output of its select list is: 'conname', 'conrelid' (the constraint's own
 * table, as regclass) or 'other'. null when the query is not that shape.
 */
function checksAndKeysOnly(query, consts = new Map()) {
  if (query.some((tk) => ['union', 'intersect', 'except'].some((w) => plain(tk, w)))) return null;
  const c = new Cursor(query);
  if (!c.eat('select')) return null;
  c.eat('distinct');
  const list = c.until(['into', 'from']);
  if (c.eat('into')) c.name();
  if (!c.eat('from')) return null;
  const relName = () => { if (plain(c.peek(), 'pg_catalog') && isOp(c.peek(1), '.')) c.i += 2; return c.name(); };
  if (relName() !== 'pg_constraint') return null;
  const STOP = ['where', 'join', 'inner', 'left', 'on', 'right', 'full', 'cross', 'natural'];
  const aliasHere = () => { c.eat('as'); return c.peek()?.t === 'id' && !STOP.some((w) => plain(c.peek(), w)) ? c.name() : null; };
  const alias = aliasHere() ?? 'pg_constraint';
  let classAlias = null;
  let nsAlias = null;
  // Inner and left joins keep only rows of pg_constraint, fewer or repeated: what it finds is still what the WHERE allows.
  while (c.is('join') || c.is('inner', 'join') || c.is('left', 'join') || c.is('left', 'outer', 'join')) {
    if (!c.eat('inner')) { c.eat('left'); c.eat('outer'); }
    c.eat('join');
    const rel = relName();
    const a = aliasHere() ?? rel;
    const on = c.eat('on') ? c.until(['join', 'inner', 'left', 'where', 'right', 'full', 'cross', 'natural'], false).map((tk) => tk.v).join(' ') : null;
    const joins = (x, y) => on === `${x} = ${y}` || on === `${y} = ${x}`;
    if (rel === 'pg_class' && joins(`${a} . oid`, `${alias} . conrelid`)) classAlias = a;
    if (rel === 'pg_namespace' && classAlias && joins(`${a} . oid`, `${classAlias} . relnamespace`)) nsAlias = a;
  }
  if (!c.eat('where')) return null;
  const parts = [];
  let cur = [];
  let depth = 0;
  for (const tk of c.rest()) {
    if (isOp(tk, '(')) depth += 1;
    if (isOp(tk, ')')) depth -= 1;
    if (depth === 0 && plain(tk, 'or')) return null;
    if (depth === 0 && (plain(tk, 'order') || plain(tk, 'limit'))) break;
    if (depth === 0 && plain(tk, 'and')) { parts.push(cur); cur = []; } else cur.push(tk);
  }
  if (cur.length) parts.push(cur);
  /** Where `name` of the relation `a` starts in a part, past its name: 0 when it is not there. */
  const col = (p, a, name) => {
    if (a === alias && p[0]?.t === 'id' && !p[0].q && p[0].v === name && !isOp(p[1], '.')) return 1;
    return plain(p[0], a) && isOp(p[1], '.') && plain(p[2], name) ? 3 : 0;
  };
  const literal = (p, k) => (isOp(p[k], '=') && p.length === k + 2 && p[k + 1].t === 'str' && !tooLong(p[k + 1].v) ? p[k + 1].v : null);
  let kindsOk = false;
  let tables = null;
  let relname = null;
  let nspname = null;
  for (const p of parts) {
    let k = col(p, alias, 'contype');
    if (k) {
      const vals = isOp(p[k], '=') && p.length === k + 2 ? [p[k + 1]] : (plain(p[k], 'in') && isOp(p[k + 1], '(') && isOp(p[p.length - 1], ')') ? splitTop(p.slice(k + 2, -1)).map((x) => (x.length === 1 ? x[0] : null)) : null);
      if (vals && vals.every((v) => v && v.t === 'str' && ['c', 'f'].includes(v.v))) kindsOk = true;
      continue;
    }
    k = col(p, alias, 'conrelid');
    if (k) {
      const regs = isOp(p[k], '=') ? [p.slice(k + 1)] : (plain(p[k], 'in') && isOp(p[k + 1], '(') && isOp(p[p.length - 1], ')') ? splitTop(p.slice(k + 2, -1)) : null);
      const names = regs?.map((given) => {
        // A DECLARE value never changed stands for itself.
        const r = given.length === 1 && given[0].t === 'id' && consts.get(given[0].v) ? consts.get(given[0].v) : given;
        if (r.length === 3 && r[0].t === 'str' && isOp(r[1], '::') && plain(r[2], 'regclass')) return regName(r[0].v);
        if (r.length === 4 && plain(r[0], 'to_regclass') && r[2]?.t === 'str') return regName(r[2].v);
        return null;
      });
      if (names && names.every((n) => n && n.includes('.'))) tables = names;
      continue;
    }
    if (classAlias && (k = col(p, classAlias, 'relname'))) relname = literal(p, k) ?? relname;
    if (nsAlias && (k = col(p, nsAlias, 'nspname'))) nspname = literal(p, k) ?? nspname;
  }
  if (!tables && relname !== null && nspname !== null) tables = [`${nspname}.${relname}`];
  const items = new Map();
  for (const item of splitTop(list)) {
    let t = item;
    let out = null;
    // An output name: `expr AS name`, the last two tokens. An item with neither that nor a plain column
    // (a literal, a call, `expr name` without AS) is not read: every item must have a name this reader knows.
    if (t.length >= 3 && plain(t[t.length - 2], 'as') && t[t.length - 1].t === 'id') { out = t[t.length - 1].v; t = t.slice(0, -2); }
    const base = t.length >= 3 && plain(t[0], alias) && isOp(t[1], '.') ? t.slice(2) : t;
    let what = 'other';
    if (base.length === 1 && plain(base[0], 'conname')) what = 'conname';
    else if (base.length === 3 && plain(base[0], 'conrelid') && isOp(base[1], '::') && plain(base[2], 'regclass')) what = 'conrelid';
    if (!out) {
      if (base.length !== 1 || base[0].t !== 'id') return null;
      out = base[0].v;
    }
    // Two items of one name: PL/pgSQL's row.name is the first; read neither.
    if (items.has(out)) return null;
    items.set(out, what);
  }
  return kindsOk ? { tables, items } : null;
}

const SYSTEM_COLUMNS = new Set(['ctid', 'xmin', 'xmax', 'cmin', 'cmax', 'tableoid']);
const QUIET_RAISE = new Set(['debug', 'log', 'info', 'notice', 'warning']);
const MAX_PATHS = 64;

/**
 * The events of a DO block's body, and the BEGINs that have an EXCEPTION part.
 */
function readDo(rest) {
  const cur = new Cursor(rest);
  // DO [LANGUAGE l] 'body' [LANGUAGE l]: LANGUAGE may come before the body or after it.
  const language = () => { if (cur.eat('language')) { const lang = cur.name(); if (lang !== 'plpgsql') throw new Unreadable(`a DO block in ${lang}`); } };
  language();
  const body = cur.peek();
  cur.i += 1;
  language();
  if (!body || body.t !== 'str' || !cur.done()) throw new Unreadable('a DO block whose body is not one string');
  const events = doEvents(body.v);
  const withHandler = new Set();
  /** Loops whose body can RETURN or raise: whether the body runs at all is then a choice. */
  const escapes = new Set();
  const open = [];
  const loops = [];
  events.forEach((e, k) => {
    if (e.k === 'begin') open.push(k);
    if (e.k === 'exception' && open.length) withHandler.add(open[open.length - 1]);
    if (e.k === 'end') open.pop();
    if (e.k === 'loop') loops.push(k);
    if (e.k === 'endloop') loops.pop();
    const head = e.k === 'stmt' && e.tokens[0]?.t === 'id' && !e.tokens[0].q ? e.tokens[0].v : null;
    if (head === 'return' || (head === 'raise' && !(e.tokens[1]?.t === 'id' && QUIET_RAISE.has(e.tokens[1].v)))) for (const l of loops) escapes.add(l);
  });
  return { events, withHandler, escapes };
}

/**
 * Run a DO block along one path, as Postgres would. A condition this reader
 * can read picks the branch. Each it cannot read is a choice, taken from
 * `choices` in order (true past its end): an IF or ELSIF on rows, a variable
 * or FOUND; whether a loop's body runs; whether a block with an EXCEPTION
 * part ends in its body or in its handler, and which arm; which arm of a CASE.
 * Returns the choices made, and whether this path raises an exception that
 * nothing catches (then it never happened: a tree whose migration raised was
 * never applied).
 */
function runDoPath(tree, { events, withHandler, escapes }, ctx, choices, at) {
  const made = [];
  const choose = () => { const v = made.length < choices.length ? choices[made.length] : true; made.push(v); return v; };
  // `at`: the stretch of events to run, and the frames and names it starts with.
  const frames = at.frames.map((f) => ({ ...f }));
  /** select ... INTO name: the select; a name given another value: null. consts: a DECLARE value never changed. */
  const vars = new Map(at.vars);
  const consts = new Map(at.consts);
  const assign = (name, value) => { vars.set(name, value); consts.set(name, null); };
  const end = (how) => ({ made, raised: how === 'raised', returned: how === 'returned', frames, vars, consts });
  const skipping = (upTo = frames.length) => frames.slice(0, upTo).some((f) => f.state === false);
  /** Under a choice, a statement that finds nothing to act on does nothing, as a guard would. */
  const runOne = (stmt) => {
    const was = tree.guarded;
    tree.guarded = was || frames.some((f) => f.unknown);
    try { apply(tree, stmt, ctx); } finally { tree.guarded = was; }
  };
  const top = (k) => {
    const f = frames[frames.length - 1];
    if (!f || (k && !k.includes(f.k))) throw new Unreadable('a DO block whose blocks, IFs, loops and CASEs this reader cannot match');
    return f;
  };
  const cond = (tokens) => { const v = evalCond(tree, tokens); return v === null ? { v: choose(), unknown: true } : { v, unknown: false }; };
  for (let k = at.from; k < at.to; k += 1) {
    const e = events[k];
    const skip = skipping();
    if (e.k === 'decl') { consts.set(e.name, consts.has(e.name) ? null : e.expr); continue; }
    if (e.k === 'begin') {
      if (withHandler.has(k) && !skip) { const body = choose(); frames.push({ k: 'block', choice: true, body, state: body, unknown: true, armDone: false, from: k }); }
      else frames.push({ k: 'block', state: true, unknown: false });
      continue;
    }
    if (e.k === 'exception') {
      const f = top(['block']);
      // The handler's way: the body ran up to some statement and raised. PL/pgSQL does not undo what it gave its
      // names, so each name the body can give a value holds one this reader does not know.
      if (f.choice && !f.body) {
        for (let j = f.from + 1; j < k; j += 1) {
          const ev = events[j];
          for (const n of ev.k === 'stmt' ? assignedBy(ev.tokens) : ev.k === 'loop' ? ev.loopVars ?? [] : []) assign(n, null);
        }
      }
      f.inHandler = true;
      f.state = false;
      continue;
    }
    if (e.k === 'when') {
      const f = top(['block', 'case']);
      const outer = skipping(frames.length - 1);
      const open = f.k === 'case' ? f.choice : f.choice && !f.body;
      if (open && !outer && !f.armDone) { f.state = choose(); f.armDone = f.state; } else f.state = false;
      continue;
    }
    if (e.k === 'end') {
      const f = top(['block']);
      frames.pop();
      // The handler was the way taken, and no arm caught it: the exception goes on.
      if (f.choice && !f.body && !f.armDone) return end('raised');
      continue;
    }
    if (e.k === 'if') {
      if (skip) { frames.push({ k: 'if', state: false, done: true, unknown: false }); continue; }
      const c = cond(e.cond);
      frames.push({ k: 'if', state: c.v, done: c.v, unknown: c.unknown });
      continue;
    }
    if (e.k === 'elsif') {
      const f = top(['if']);
      if (f.done || skipping(frames.length - 1)) { f.state = false; continue; }
      const c = cond(e.cond);
      Object.assign(f, { state: c.v, done: c.v, unknown: f.unknown || c.unknown });
      continue;
    }
    if (e.k === 'else') {
      const f = top(['if', 'case']);
      const outer = skipping(frames.length - 1);
      if (f.k === 'if') { f.state = !f.done && !outer; f.done = true; } else { f.state = f.choice && !f.armDone && !outer; f.armDone = true; }
      continue;
    }
    if (e.k === 'endif' || e.k === 'endcase') { top([e.k === 'endif' ? 'if' : 'case']); frames.pop(); continue; }
    if (e.k === 'loop') {
      if (skip) { frames.push({ k: 'loop', state: false, unknown: false, loopVar: e.loopVar, query: e.query }); continue; }
      // Its body runs once, standing for any number of runs; not at all as well, when the body can RETURN or raise.
      const runs = escapes.has(k) ? choose() : true;
      // Each target of a FOR holds a value this reader does not know, during the loop and after it.
      for (const n of e.loopVars ?? []) assign(n, null);
      frames.push({ k: 'loop', state: runs, unknown: true, loopVar: e.loopVar, query: e.query, snap: runs ? stateKey(tree) : null, vars: new Map(vars) });
      continue;
    }
    if (e.k === 'endloop') {
      const f = top(['loop']);
      frames.pop();
      // One run of the body stands for any number of them only when it changes nothing compared here.
      if (f.snap && stateKey(tree) !== f.snap) throw new Unreadable('keys, columns or constraints change inside a loop whose runs this reader cannot tell');
      // A name given a value in the body may hold it or not after the loop.
      for (const [name, v] of vars) if (f.vars.get(name) !== v) { vars.set(name, null); consts.set(name, null); }
      continue;
    }
    if (e.k === 'case') {
      frames.push(skip ? { k: 'case', state: false, unknown: false, choice: false, armDone: true } : { k: 'case', state: false, unknown: true, choice: true, armDone: false });
      continue;
    }
    // a statement
    if (skip) continue;
    const stmt = e.tokens;
    const head = stmt[0]?.t === 'id' && !stmt[0].q ? stmt[0].v : null;
    if (head === 'return') return end('returned');
    if (head === 'raise') {
      if (stmt[1]?.t === 'id' && !stmt[1].q && QUIET_RAISE.has(stmt[1].v)) continue;
      return end('raised');
    }
    if (head === 'exit' || head === 'continue') {
      const loop = [...frames].reverse().find((f) => f.k === 'loop');
      if (!loop) throw new Unreadable(`${head.toUpperCase()} outside a loop`);
      if (stmt.length > 1 && !plain(stmt[1], 'when')) throw new Unreadable(`${head.toUpperCase()} with a label: ${render(stmt)}`);
      // The rest of this run of the body does not run.
      if (stmt.length === 1 || cond(stmt.slice(2)).v) loop.state = false;
      continue;
    }
    // A COMMIT or ROLLBACK inside the block would keep or undo part of it whatever comes after.
    if (['commit', 'rollback'].includes(head)) throw new Unreadable(`${head.toUpperCase()} inside a DO block`);
    // Each name the statement gives a value: a SELECT INTO's first holds its query, any other is not known.
    const given = assignedBy(stmt);
    if (head === 'execute') { applyExecute(tree, stmt, frames, { vars, consts, events }, runOne); given.forEach((n) => assign(n, null)); continue; }
    given.forEach((n, j) => assign(n, head === 'select' && j === 0 ? stmt : null));
    if (isAssignment(stmt)) continue;
    // PL/pgSQL statements that change no table; every other statement is read as SQL, which knows only what it allows.
    if (['perform', 'null', 'get', 'assert'].includes(head)) continue;
    if (['select', 'insert', 'update', 'delete', 'with'].includes(head)) continue;
    runOne(stmt);
  }
  if (frames.length !== at.depth) throw new Unreadable('a DO block whose blocks, IFs, loops and CASEs this reader cannot match');
  return end('ran');
}

/**
 * The stretches a DO block is run in: up to and including each statement or
 * construct at the top of its outermost block, so that ways that end alike
 * there are merged before the next. The whole block as one stretch when its
 * outermost block has an EXCEPTION part.
 */
function stretches({ events, withHandler }) {
  const b = events.findIndex((e) => e.k === 'begin');
  const whole = [[0, events.length]];
  if (b < 0 || withHandler.has(b) || events[events.length - 1].k !== 'end') return whole;
  const cuts = [];
  let from = 0;
  let depth = 0;
  for (let k = b; k < events.length; k += 1) {
    const e = events[k];
    if (['begin', 'if', 'loop', 'case'].includes(e.k)) depth += 1;
    if (['end', 'endif', 'endloop', 'endcase'].includes(e.k)) depth -= 1;
    if (depth === 0 && k !== events.length - 1) return whole;
    if (k > b && depth === 1 && e.k !== 'decl' && k < events.length - 1) { cuts.push([from, k + 1]); from = k + 1; }
  }
  cuts.push([from, events.length]);
  return cuts;
}

/**
 * Every way a DO block can go, each on its own copy of the tree: the
 * outcomes, one per set of keys and columns. Checks and foreign keys that
 * differ between ways that end with the same keys and columns are marked
 * unknown. More than MAX_PATHS ways at once, or none that does not raise, is
 * a stop.
 */
function runDo(tree, rest, ctx) {
  const read = readDo(rest);
  const parts = stretches(read);
  let ways = [{ tree, frames: [], vars: new Map(), consts: new Map(), done: false }];
  const names = (m) => JSON.stringify([...m].map(([n, v]) => [n, v && render(v)]));
  parts.forEach(([from, to], p) => {
    const depth = p === parts.length - 1 ? 0 : 1;
    const next = new Map();
    for (const w of ways) {
      if (w.done) { next.set(`done ${next.size}`, w); continue; }
      const todo = [[]];
      let paths = 0;
      while (todo.length) {
        const prefix = todo.pop();
        paths += 1;
        if (paths > MAX_PATHS) throw new Unreadable(`a DO block with more than ${MAX_PATHS} ways it can go`);
        const t = w.tree.clone();
        t.guarded = tree.guarded;
        const r = runDoPath(t, read, ctx, prefix, { from, to, depth, frames: w.frames, vars: w.vars, consts: w.consts });
        for (let j = r.made.length - 1; j >= prefix.length; j -= 1) todo.push([...r.made.slice(0, j), !r.made[j]]);
        if (r.raised) continue;
        // Ways that end alike here go on as one; what either could not read stays a stop.
        const key = `${r.returned}\u0000${stateKey(t)}\u0000${names(r.vars)}\u0000${names(r.consts)}`;
        const same = next.get(key);
        if (same) same.tree.absorb(t);
        else next.set(key, { tree: t, frames: r.returned ? [] : r.frames, vars: r.vars, consts: r.consts, done: r.returned });
      }
    }
    if (next.size > MAX_PATHS) throw new Unreadable(`a DO block with more than ${MAX_PATHS} ways it can go`);
    ways = [...next.values()];
  });
  if (!ways.length) throw new Unreadable('a DO block that raises an exception whichever way it goes');
  return collapse(ways.map((w) => w.tree));
}

/** One outcome per set of keys and columns; what differs in checks and foreign keys becomes unknown. */
function collapse(outcomes) {
  const groups = new Map();
  for (const t of outcomes) {
    const f = fingerprint(t);
    const g = groups.get(f);
    if (!g) { groups.set(f, t); continue; }
    markDifferentConstraints(g, t);
    g.absorb(t);
  }
  return [...groups.values()];
}

/**
 * EXECUTE in a DO block. A string is read as the statements it holds, each
 * under the same conditions. format(...) is read only in three shapes outside
 * keys and columns; it then leaves that table's constraint names unknown.
 */
/**
 * `select * from (values ('a', 'b'), ...) as t(x, y)`: the strings of one
 * column, or null for any other query or a value that is not a string.
 */
function valuesColumn(query, column) {
  const c = new Cursor(query);
  if (!c.eat('select') || !c.op('*') || !c.eat('from')) return null;
  const inner = c.group();
  if (!inner) return null;
  c.eat('as');
  c.name();
  const cols = c.group();
  if (!cols || !c.done()) return null;
  const k = splitTop(cols).findIndex((x) => x.length === 1 && x[0].t === 'id' && x[0].v === column);
  if (k < 0) return null;
  const v = new Cursor(inner);
  if (!v.eat('values')) return null;
  const out = [];
  for (const row of splitTop(v.rest())) {
    const r = new Cursor(row);
    const g = r.group();
    if (!g || !r.done()) return null;
    const cell = splitTop(g)[k];
    if (!cell || cell.length !== 1 || cell[0].t !== 'str') return null;
    out.push(cell[0].v);
  }
  return out;
}

/**
 * Is `name` given a value only where the reader expects, anywhere in the
 * block? A loop row (`row`): only by its own FOR, and read only as row.field.
 * A variable: only by the one statement `from` (a SELECT ... INTO), and
 * otherwise named only in `at` (the EXECUTE). Declared once, in either case.
 * Any other way PL/pgSQL can set it (:=, another INTO, GET DIAGNOSTICS, a
 * FOR or FOREACH target, a nested DECLARE) is not followed, so it is refused.
 */
/** `x := ...` or `x.f := ...`. */
function isAssignment(stmt) {
  if (stmt[0]?.t !== 'id') return false;
  let j = 1;
  while (isOp(stmt[j], '.') && stmt[j + 1]?.t === 'id') j += 2;
  return isOp(stmt[j], ':=');
}

/**
 * The names a PL/pgSQL statement gives a value (each by its first part, so
 * `r.f` is `r`): `x := ...`, the targets after INTO (SELECT, RETURNING,
 * EXECUTE; not INSERT INTO's table), GET DIAGNOSTICS targets.
 */
function assignedBy(stmt) {
  const out = [];
  if (isAssignment(stmt)) out.push(stmt[0].v);
  if (plain(stmt[0], 'get')) stmt.forEach((tk, j) => { if (tk.t === 'id' && (isOp(stmt[j + 1], '=') || isOp(stmt[j + 1], ':='))) out.push(tk.v); });
  let depth = 0;
  for (let k = 0; k < stmt.length; k += 1) {
    if (isOp(stmt[k], '(')) depth += 1;
    if (isOp(stmt[k], ')')) depth -= 1;
    if (depth !== 0 || !plain(stmt[k], 'into') || plain(stmt[k - 1], 'insert') || plain(stmt[k - 1], 'merge')) continue;
    let j = k + 1;
    if (plain(stmt[j], 'strict')) j += 1;
    // name[.field], ... : the target list ends at the first token that is not part of it.
    for (;;) {
      if (stmt[j]?.t !== 'id') break;
      out.push(stmt[j].v);
      j += 1;
      while (isOp(stmt[j], '.') && stmt[j + 1]?.t === 'id') j += 2;
      if (!isOp(stmt[j], ',')) break;
      j += 1;
    }
  }
  return out;
}

function setOnlyOnce(events, name, { row, from, at }) {
  let decls = 0;
  let loops = 0;
  /** Open loops, each true when it is a FOR over `name`: one inside another over the same name is refused. */
  const open = [];
  for (const e of events) {
    if (e.k === 'decl' && e.name === name) decls += 1;
    if (e.k === 'loop') {
      const mine = (e.loopVars ?? []).includes(name);
      if (mine && open.includes(true)) return false;
      if (mine) loops += 1;
      open.push(mine);
    }
    if (e.k === 'endloop') open.pop();
    if (e.k !== 'stmt' || e.tokens === from || e.tokens === at) continue;
    if (e.tokens.some((tk, j) => tk.t === 'id' && tk.v === name && !isOp(e.tokens[j + 1], '.'))) return false;
    // A row's field given a value (`select ... into r.f`, `r.f := ...`) changes the row.
    if (assignedBy(e.tokens).includes(name)) return false;
  }
  // A row: set by its FORs only (each sets it afresh). A variable: by no FOR at all.
  return decls <= 1 && (row ? loops >= 1 : loops === 0);
}

function applyExecute(tree, stmt, frames, { vars, consts, events }, run) {
  const refuse = () => { throw new Unreadable(`an EXECUTE whose effect on keys and columns cannot be read: ${render(stmt).slice(0, 300)}`); };
  const c = new Cursor(stmt.slice(1));
  if (c.peek()?.t === 'str' && c.t.length === 1) {
    let inner;
    try { inner = statements(lex(c.peek().v)); } catch (e) { throw new Unreadable(`an EXECUTE string that cannot be read: ${e.message}`); }
    for (const s of inner) run(s);
    return;
  }
  if (!c.eat('format')) refuse();
  const args = splitTop(c.group() ?? []);
  const template = args[0]?.length === 1 && args[0][0].t === 'str' ? args[0][0].v : null;
  if (template === null || !c.done()) refuse();
  // One statement, read whole: nothing after the part this reader knows.
  let pieces;
  try { pieces = statements(lex(template)); } catch { refuse(); }
  if (pieces.length !== 1) refuse();
  const t = template.toLowerCase().replace(/\s+/g, ' ').trim();
  const rowField = (arg) => {
    const text = render(arg ?? []);
    const loop = [...frames].reverse().find((f) => f.k === 'loop' && f.loopVar && text.startsWith(`${f.loopVar}.`));
    return loop ? { loop, field: text.slice(loop.loopVar.length + 1) } : { text };
  };
  const NAME = '[a-z_][a-z0-9_$]*\\.[a-z_][a-z0-9_$]*';
  const forTables = (tables, how) => {
    if (tables) for (const q of tables) tree.consUnknown[how].add(q);
    else tree.consUnknown.all = true;
  };
  // format() puts %s text in as it is. Read: %I (quoted as a name), %L (quoted as a literal), %%, and %s
  // only where a shape below takes it; a position, flag or width (%1$s, %-s, %5s) is refused.
  const specs = template.replace(/%%/g, '');
  if (/%(?![ILs])/.test(specs)) refuse();
  // A comment, with its text given as %L: no key or column changes.
  if (/^comment on /.test(t) && !specs.includes('%s')) return;
  // A foreign key added under a name given as %I, to a table named or given as %s from a loop row.
  const fk = new RegExp(`^alter table (${NAME}|%s) add constraint %i foreign key \\([a-z0-9_, ]*\\) references ${NAME} ?\\([a-z0-9_, ]*\\)(?: on (?:delete|update) (?:cascade|restrict|no action|set null|set default))*(?: not valid)?$`).exec(t);
  if (fk) {
    if (args.length !== (fk[1] === '%s' ? 3 : 2)) refuse();
    if (fk[1] !== '%s') { forTables([fk[1]], 'added'); return; }
    const row = rowField(args[1]);
    if (!row.loop || !setOnlyOnce(events, row.loop.loopVar, { row: true, at: stmt })) refuse();
    // The tables a loop row can hold: only from a plain VALUES list, each a schema-qualified name.
    const values = valuesColumn(row.loop.query, row.field);
    if (!values || !values.every((v) => new RegExp(`^${NAME}$`).test(v))) refuse();
    forTables(values, 'added');
    return;
  }
  // A constraint dropped by a name found in pg_constraint, checks and foreign keys only.
  const drop = new RegExp(`^alter table (${NAME}|%s) drop constraint (?:if exists )?%i$`).exec(t);
  if (drop) {
    if (args.length !== (drop[1] === '%s' ? 3 : 2)) refuse();
    const name = rowField(args[args.length - 1]);
    let found = null;
    if (name.loop) {
      found = checksAndKeysOnly(name.loop.query, consts);
      if (found?.items.get(name.field) !== 'conname') refuse();
      if (!setOnlyOnce(events, name.loop.loopVar, { row: true, at: stmt })) refuse();
    } else {
      const read = vars.get(name.text);
      found = read ? checksAndKeysOnly(read, consts) : null;
      if (!found || found.items.size !== 1 || [...found.items.values()][0] !== 'conname') refuse();
      if (!/^[a-z_][a-z0-9_$]*$/.test(name.text) || !setOnlyOnce(events, name.text, { from: read, at: stmt })) refuse();
    }
    if (drop[1] !== '%s') {
      // A table named in the text: the query must find that table's constraints only.
      if (!found.tables || found.tables.length !== 1 || found.tables[0] !== drop[1]) refuse();
      forTables([drop[1]], 'gone');
      return;
    }
    // The table from the same loop row, as the constraint's own table.
    const table = rowField(args[1]);
    if (!name.loop || table.loop !== name.loop || found.items.get(table.field) !== 'conrelid') refuse();
    forTables(found.tables, 'gone');
    return;
  }
  refuse();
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

/** One statement on one outcome: the outcomes after it (more than one when a DO block can go more ways). */
function applyTop(tree, stmt) {
  if (!plain(stmt[0], 'do')) { apply(tree, stmt); return [tree]; }
  return runDo(tree, stmt.slice(1), {});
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
    const how = changesHowTextReads(tokens);
    if (how) {
      for (const t of outcomes) t.unreadable.push({ file: base, why: `the file cannot be read: ${how}` });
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
        // Two that end alike are one; what either could not read stays a stop.
        for (const t of next) { const key = stateKey(t); const g = seen.get(key); if (!g) seen.set(key, t); else g.absorb(t); }
        outcomes = [...seen.values()];
      } else outcomes = next;
      if (outcomes.length > MAX_OUTCOMES) {
        outcomes = outcomes.slice(0, MAX_OUTCOMES);
        for (const t of outcomes) t.unreadable.push({ file: base, why: `more than ${MAX_OUTCOMES} ways this tree could have gone` });
      }
    }
  }
  const applied = new Set(files.map((f) => path.basename(f)));
  for (const t of outcomes) t.applied = applied;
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

/** Columns an insert may not give a value to (without OVERRIDING SYSTEM VALUE). */
const WRITTEN_BY_POSTGRES = new Set(['generated', 'identity always']);

/** NOT NULL with no default, from the column or its domain. */
function required(tree, col) {
  const d = domainOf(tree, col.typeName);
  // A null default of the column's own overrides the domain's (heap.c, measured on 16.15).
  return (col.notNull || Boolean(d?.notNull)) && !(col.hasDefault || (!col.nullDefault && Boolean(d?.hasDefault)));
}

const goneHow = (tree, key) => tree.gone.get(key);

/**
 * The file that made it so in main, and Y's too when that file is Y's own (main does not apply it): then Y is
 * the tree that changed it.
 */
let mainApplied = new Set();
const files = (inMain, inY) => (inY && inY !== inMain && !mainApplied.has(inY) ? `${inMain} in main; ${inY} in Y` : inMain);

/**
 * What a type made by the tree is, as written (a domain: its base type), with
 * each type of the tree it names in turn; null for any other type.
 */
function typeDef(tree, name, depth = 0) {
  const def = name ? tree.domains.get(name)?.def ?? tree.typeDefs.get(name)?.def ?? null : null;
  if (def === null || depth > 16) return def;
  // Every schema.name in it, quoted or not, read back from its printed tokens.
  const t = lex(def);
  const named = t.flatMap((tk, j) => (tk.t === 'id' && isOp(t[j + 1], '.') && t[j + 2]?.t === 'id' && !isOp(t[j - 1], '.') ? [`${tk.v}.${t[j + 2].v}`] : []));
  const under = [...new Set(named)].filter((n) => n !== name && (tree.domains.has(n) || tree.typeDefs.has(n)));
  return under.length ? `${def} {${under.map((n) => `${n}: ${typeDef(tree, n, depth + 1)}`).join('; ')}}` : def;
}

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

/** The first schema.table in a message that is a table of either tree. */
function namedTable(text, ...trees) {
  for (const m of text.matchAll(/\b([a-z_][a-z0-9_$]*\.[a-z_][a-z0-9_$]*)\b/g)) if (trees.some((t) => t.tables.has(m[1]))) return m[1];
  return null;
}

function compareOutcomes(older, newer) {
  const stops = [];
  mainApplied = newer.applied ?? new Set();
  for (const [label, tree] of [['Y', older], ['main', newer]]) {
    for (const u of tree.unreadable) stops.push({ id: `unread:${label}:${u.file}`, table: namedTable(u.why, older, newer) ?? 'not known (a statement that cannot be read)', rule: 'cannot be read', detail: `in ${label}'s tree: ${u.why}`, file: u.file });
  }
  for (const [q, yt] of older.tables) {
    const mt = newer.tables.get(q);
    if (!mt) {
      const g = goneHow(newer, `table:${q}`);
      stops.push({ id: `table:${q}`, table: q, rule: 'table dropped or renamed', detail: `Y has the table and its columns; main ${g ? g.how : 'never makes it'}`, file: g?.file ?? `(not in main) ${yt.file} in Y` });
      continue;
    }
    for (const [name, yc] of yt.columns) {
      const mc = mt.columns.get(name);
      if (!mc) {
        const g = goneHow(newer, `col:${q}.${name}`);
        stops.push({ id: `col:${q}.${name}`, table: q, rule: 'column dropped or renamed', detail: `${name}: Y has it; main ${g ? g.how : 'never makes it'}`, file: g?.file ?? `(not in main) ${yc.file} in Y` });
      } else if (yc.type !== mc.type) {
        stops.push({ id: `type:${q}.${name}`, table: q, rule: 'column changed under the same name', detail: `${name}: ${yc.type} in Y, ${mc.type} in main`, file: files(mc.typeFile, yc.typeFile) });
      } else if (yc.kind === 'generated' && mc.kind === 'generated' && yc.generatedAs !== mc.generatedAs) {
        // The same column, its values now made another way.
        stops.push({ id: `kind:${q}.${name}`, table: q, rule: 'column changed under the same name', detail: `${name}: generated as ${yc.generatedAs} in Y, as ${mc.generatedAs} in main`, file: files(mc.kindFile, yc.kindFile) });
      } else if (WRITTEN_BY_POSTGRES.has(yc.kind) !== WRITTEN_BY_POSTGRES.has(mc.kind)) {
        // A generated or GENERATED ALWAYS identity column refuses the value an insert gives it.
        stops.push({ id: `kind:${q}.${name}`, table: q, rule: 'column changed under the same name', detail: `${name}: a ${yc.kind} column in Y, a ${mc.kind} column in main`, file: files(mc.kindFile, yc.kindFile) });
      } else if (typeDef(older, yc.typeName) !== typeDef(newer, mc.typeName)) {
        // The same type name, made differently in the two trees (an enum's values, a domain's base type).
        const yd = typeDef(older, yc.typeName);
        const md = typeDef(newer, mc.typeName);
        stops.push({ id: `typedef:${q}.${name}`, table: q, rule: 'column changed under the same name', detail: `${name}: its type ${mc.typeName} is ${yd ?? 'not made by the tree'} in Y, ${md ?? 'not made by the tree'} in main`, file: files(newer.typeFile(mc.typeName) ?? mc.typeFile, older.typeFile(yc.typeName) ?? yc.typeFile) });
      }
    }
    for (const [name, mc] of mt.columns) {
      if (yt.columns.has(name)) continue;
      if (required(newer, mc)) {
        // Required through its domain: the domain's file and the file that gave the column that type.
        const d = domainOf(newer, mc.typeName);
        const file = d && !mc.notNull ? [...new Set([...d.files, mc.typeFile])].join(' and ') : d ? [...new Set([mc.reqFile, ...d.files])].join(' and ') : mc.reqFile;
        stops.push({ id: `req:${q}.${name}`, table: q, rule: 'required column Y does not write', detail: `${name}: NOT NULL with no default in main${d ? ` (its type is the domain ${mc.typeName})` : ''}, absent in Y, so Y's inserts fail`, file });
        continue;
      }
      // A check on the table that a NULL in it can fail (NOT VALID too: new rows are checked), and no default.
      const d = domainOf(newer, mc.typeName);
      if (mc.hasDefault || (!mc.nullDefault && d?.hasDefault)) continue;
      // Every column of main that Y does not write and that has no default is NULL in Y's inserts.
      const nulls = new Set([...mt.columns].filter(([n, c]) => !yt.columns.has(n) && !c.hasDefault && !(!c.nullDefault && domainOf(newer, c.typeName)?.hasDefault)).map(([n]) => n));
      const check = [...mt.cons].find(([, c]) => c.kind === 'c' && c.def.some((tk) => tk.t === 'id' && tk.v === name) && refusesNull(c.def, nulls));
      if (check) {
        stops.push({ id: `req:${q}.${name}`, table: q, rule: 'required column Y does not write', detail: `${name}: no default in main, and its check ${check[0]} refuses every row without it; absent in Y, so Y's inserts fail`, file: check[1].file });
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
      stops.push({ id: `key:${iq}`, table: yk.table, rule: `${yk.kind} dropped or renamed`, detail, file: live ? live.file : g?.file ?? `(not in main) ${yk.file} in Y` });
    } else if (mk.table !== yk.table || mk.shape !== yk.shape || mk.kind !== yk.kind) {
      stops.push({ id: `keydef:${iq}`, table: yk.table, rule: `${yk.kind} changed under the same name`, detail: `${iq}: a ${yk.kind} ${yk.shape} on ${yk.table} in Y; a ${mk.kind} ${mk.shape} on ${mk.table} in main`, file: files(mk.file, yk.file) });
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
