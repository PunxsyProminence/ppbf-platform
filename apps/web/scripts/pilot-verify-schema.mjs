#!/usr/bin/env node

/**
 * Checks that the database actually has the schema this commit expects.
 *
 * WHY THIS EXISTS
 *
 * deploy-staging.yml and deploy-production.yml both gate on an input called
 * `migrations_complete` / `schema_migrations_complete`, and both say plainly in
 * their own comments that it "is an attestation from the operator dispatching
 * it, not a check against the database". That is the only step in the pipeline
 * nothing verifies, and it has now been attested ahead of the migration twice
 * in two days:
 *
 *   2026-08-06  deploy-production dispatched with CONFIRMED while the
 *               data-retention migration had not run. The SHA gate happened to
 *               refuse the run first, for an unrelated reason.
 *   2026-08-07  deploy-production dispatched and SUCCEEDED with CONFIRMED while
 *               apply-migrations for audit-event-vocabulary sat unapproved. The
 *               deploy went out; the constraint it needed did not exist. The
 *               only reason nothing broke is that the endpoint depending on it
 *               was already failing.
 *
 * Neither was carelessness so much as the gate's design: a human is asked to
 * remember something a machine can read directly. So read it directly. This
 * derives the expected objects from the migration SQL in the commit being
 * deployed and asserts each one exists in the target database.
 *
 * WHAT IT CANNOT SEE
 *
 * Until OPSCHECK-1 (2026-12-12) it also could not see objects made inside a
 * DO block, function bodies, triggers, comments or objects a migration drops:
 * 38 of 257 migrations could be missing from a database that still passed.
 * A second reader now checks those (wholeStatementObjectsFrom, below). What is
 * still unseen is named per migration in NOT_CHECKED and printed in EVERY
 * report, pass or fail, so a pass never reads as "all of them". Since PR a2 a
 * constraint redefined under the same name is compared too (a check by the
 * values it admits, a foreign key by its columns, target and actions), as are
 * a column's not-null and default and a validated foreign key; NOT_CHECKED now
 * holds only migrations that leave nothing of their own behind and data-only
 * ones. Not compared: a check's expression beyond its string literals, an
 * interval's value, a column's type, anything built by `execute`, renames.
 * pilot-verify-schema-coverage.test.ts fails any migration the SQL walk
 * cannot see that is not named, and schemaVerification.pg.test.ts proves the
 * named list exact by leaving each migration out of a real build. It is a
 * floor, not a proof of every possible drift.
 *
 * Views were in that list until 2026-08-07, when the research-triage migration
 * became the first one here to create a view -- and the gate reported the same
 * 99/100/136/72 it reported before the migration existed. It would have passed
 * just as happily against a database where the view was absent, which is the
 * exact failure this file was written to stop. Views are checked now.
 *
 * ORDER MATTERS, AND IT IS NOT ALPHABETICAL. A migration may drop a constraint
 * an earlier one added, so the expected set depends on the sequence the files
 * are read in. That sequence comes from migration-apply-order.mjs, which reads
 * the `all` list out of .github/workflows/apply-migrations.yml -- the list a
 * rebuild actually executes. If it cannot be read, this refuses to run rather
 * than verifying a smaller schema; see that module's docblock.
 *
 * READ ONLY. It issues no DDL and writes no row.
 *
 * Usage:
 *   AZURE_POSTGRES_CONNECTION_STRING=... node scripts/pilot-verify-schema.mjs
 */

import fs from 'node:fs';

import { Client } from 'pg';

import { migrationApplyOrder } from './migration-apply-order.mjs';

/**
 * Strips line comments and splits into statements.
 *
 * The CRLF normalisation is load-bearing, not tidiness. These files check out
 * with CRLF on Windows, and `--.*$` does not match a line ending in \r: `.`
 * excludes carriage returns and `$` without the m flag means end of string. So
 * on a developer machine no comment was stripped, every `^`-anchored match
 * failed, and the verifier silently found almost nothing -- while passing on
 * Linux CI. A verifier that quietly checks nothing is worse than no verifier.
 */
function statementsIn(sql) {
  return sql
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n')
    .split(';')
    .map((statement) => statement.replace(/\s+/g, ' ').trim().toLowerCase())
    .filter(Boolean);
}

export function expectedObjectsFrom(sqlFiles) {
  const tables = new Set();
  const columns = new Set();
  const indexes = new Set();
  const constraints = new Set();
  const views = new Set();

  for (const file of sqlFiles) {
    for (const statement of statementsIn(fs.readFileSync(file, 'utf8'))) {
      const createTable = statement.match(/^create table (?:if not exists )?pilot\.(\w+)/);
      if (createTable) tables.add(createTable[1]);

      // `or replace` and `materialized` are both optional and independent; a
      // migration may use either. Matching the name is all that is needed --
      // the actual side queries pg_class for both relkinds.
      const createView = statement.match(
        /^create (?:or replace )?(?:materialized )?view (?:if not exists )?pilot\.(\w+)/,
      );
      if (createView) views.add(createView[1]);

      const alterTable = statement.match(/^alter table (?:if exists )?pilot\.(\w+)/);
      if (alterTable) {
        for (const match of statement.matchAll(/add column (?:if not exists )?(\w+)/g)) {
          columns.add(`${alterTable[1]}.${match[1]}`);
        }
      }

      const createIndex = statement.match(/^create (?:unique )?index (?:if not exists )?(\w+)/);
      if (createIndex) indexes.add(createIndex[1]);

      for (const match of statement.matchAll(/add constraint (\w+)/g)) {
        constraints.add(match[1]);
      }

      // A constraint a later migration SUPERSEDES is not expected to exist.
      //
      // Widening a vocabulary by dropping a constraint and adding it back
      // under a new name is this repository's sanctioned pattern -- it is how
      // the readiness `method` check, the film-study review_state check and
      // the correction check were each widened, in their own migrations, so
      // the decision is recorded rather than edited into an existing file.
      //
      // Without this the verifier expected every name ever added, including
      // the ones deliberately replaced, and reported the superseded name as a
      // missing object. That is a false failure on a correctly migrated
      // database -- and because this gate runs before a deploy, it would have
      // blocked every deploy after the next widening rather than catching
      // anything real.
      //
      // Files are walked in the order a rebuild APPLIES them -- see
      // migration-apply-order.mjs, which reads the `all` list out of
      // apply-migrations.yml -- so add-then-drop resolves to dropped and
      // drop-then-re-add resolves to present.
      //
      // That order used to be inferred from filenames, and this comment used to
      // argue that reading the workflow's list would be "a second copy" of it.
      // It is the opposite: the `all` list is the authority on what a rebuild
      // runs, so reading it removes the inference rather than duplicating it.
      // The inference was already wrong. drill-library-check-drop drops
      // pilot_drill_library_discipline_check, and its filename sorts BEFORE the
      // drill-library-v3 file that adds it, so a filename walk saw the drop
      // first as a no-op, then the add, and expected a constraint that a
      // correctly migrated database does not have -- a false failure on a gate
      // that runs before a deploy.
      for (const match of statement.matchAll(/drop constraint (?:if exists )?(\w+)/g)) {
        constraints.delete(match[1]);
      }
    }
  }

  return { tables, columns, indexes, constraints, views };
}

/*
 * WHAT THE READER ABOVE CANNOT SEE, READ A SECOND WAY (OPSCHECK-1, 2026-12-12)
 *
 * The walk above is kept exactly as it was, so nothing it expects is lost. It
 * splits on every `;`, including the ones inside a `do $$ ... $$` block or a
 * function body, so a column added inside a DO block, a changed function body,
 * a trigger, a comment and an object a migration DROPS were all invisible: a
 * database that never ran such a migration passed. Removing each migration in
 * turn from a real build showed 38 of 257 that a database could lack and still pass.
 *
 * This second walk tokenises the SQL the way Postgres does (strings, quoted
 * names, dollar quotes, comments), reads each statement whole, and reads the
 * statements inside a DO body too. A function body is opaque to it: DDL in a
 * function runs when the function is called, not when the migration runs. SQL
 * a DO block builds at run time (`execute format(...)`) is a string to it and
 * stays unseen; those migrations are named in NOT_CHECKED below and in every
 * report until they name what to look for.
 */

/** Postgres-style tokens: { t: 'word'|'str'|'dollar'|'punct', v }. Comments dropped. */
function tokenize(sql) {
  const src = sql.replace(/\r\n?/g, '\n');
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === '-' && src[i + 1] === '-') { while (i < src.length && src[i] !== '\n') i += 1; continue; }
    if (c === '/' && src[i + 1] === '*') {
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        if (src[i] === '/' && src[i + 1] === '*') { depth += 1; i += 2; } else if (src[i] === '*' && src[i + 1] === '/') { depth -= 1; i += 2; } else i += 1;
      }
      continue;
    }
    const escaped = (c === 'e' || c === 'E') && src[i + 1] === "'";
    if (c === "'" || escaped) {
      let j = escaped ? i + 2 : i + 1;
      let value = '';
      for (;;) {
        if (j >= src.length) throw new Error('unterminated string literal');
        if (escaped && src[j] === '\\') {
          const next = src[j + 1];
          value += { n: '\n', t: '\t', r: '\r', f: '\f' }[next] ?? next;
          j += 2;
          continue;
        }
        if (src[j] === "'") {
          if (src[j + 1] === "'") { value += "'"; j += 2; continue; }
          break;
        }
        value += src[j];
        j += 1;
      }
      // Adjacent literals separated by a new line are one literal in SQL.
      const last = tokens[tokens.length - 1];
      if (last && last.t === 'str' && last.joinable && /\n/.test(src.slice(last.end, i))) {
        last.v += value;
        last.end = j + 1;
      } else tokens.push({ t: 'str', v: value, joinable: true, end: j + 1 });
      i = j + 1;
      continue;
    }
    const tag = c === '$' ? src.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/) : null;
    if (tag) {
      const close = src.indexOf(tag[0], i + tag[0].length);
      if (close < 0) throw new Error(`unterminated dollar quote ${tag[0]}`);
      tokens.push({ t: 'dollar', v: src.slice(i + tag[0].length, close) });
      i = close + tag[0].length;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let value = '';
      for (;;) {
        if (j >= src.length) throw new Error('unterminated quoted identifier');
        if (src[j] === '"') {
          if (src[j + 1] === '"') { value += '"'; j += 2; continue; }
          break;
        }
        value += src[j];
        j += 1;
      }
      tokens.push({ t: 'word', v: value });
      i = j + 1;
      continue;
    }
    const word = src.slice(i).match(/^[A-Za-z_][A-Za-z0-9_$]*/);
    if (word) { tokens.push({ t: 'word', v: word[0].toLowerCase() }); i += word[0].length; continue; }
    tokens.push({ t: 'punct', v: c });
    i += 1;
  }
  return tokens;
}

/**
 * Statements as { text, literals }: `text` is the statement lower-cased with
 * every string and dollar-quoted literal replaced by `'#n'` (n indexes
 * `literals`), so a regex can never match inside a string.
 */
function tokenStatements(sql) {
  const statements = [];
  let parts = [];
  let literals = [];
  const flush = () => {
    if (parts.length) statements.push({ text: parts.join(' ').replace(/ ?([.(),]) ?/g, '$1'), literals });
    parts = [];
    literals = [];
  };
  for (const token of tokenize(sql)) {
    if (token.t === 'punct' && token.v === ';') { flush(); continue; }
    if (token.t === 'str' || token.t === 'dollar') {
      parts.push(`'#${literals.length}'`);
      literals.push(token.v);
    } else parts.push(token.v);
  }
  flush();
  return statements;
}

/** A foreign key's text, compared without spaces and without what Postgres leaves unprinted. */
export const foreignKeyShape = (text) => text.toLowerCase().replace(/\s+/g, '').replace(/pilot\./g, '')
  .replace(/notvalid/g, '').replace(/on(delete|update)noaction/g, '').replace(/matchsimple/g, '')
  .replace(/initiallyimmediate/g, '');

/**
 * What one ADD CONSTRAINT clause (from `start` to the next top-level comma)
 * must look like in pg_get_constraintdef: a foreign key by its text, anything
 * else by its string literals.
 */
function clauseLiterals(statement, text, start) {
  let depth = 0;
  let end = start;
  for (; end < text.length; end += 1) {
    if (text[end] === '(') depth += 1;
    else if (text[end] === ')') depth -= 1;
    else if (text[end] === ',' && depth === 0) break;
  }
  const clause = text.slice(start, end).trim();
  if (clause.startsWith('foreign key')) return `fk:${foreignKeyShape(clause)}`;
  // Postgres rewrites an interval ('60 minutes' is stored as '01:00:00'), so an
  // interval literal is compared by count, not by text, on both sides.
  return JSON.stringify([...clause.matchAll(/(interval )?'#(\d+)'( ?: ?: ?interval)?/g)]
    .map((m) => (m[1] || m[3] ? '<interval>' : lit(statement, m[2]))).sort());
}

/** The string literals Postgres prints in a constraint definition. */
export function definitionLiterals(def) {
  if (/^foreign key/i.test(def)) return `fk:${foreignKeyShape(def)}`;
  return JSON.stringify([...def.matchAll(/'((?:[^']|'')*)'(::interval)?/g)]
    .map((m) => (m[2] ? '<interval>' : m[1].replace(/''/g, "'"))).sort());
}

const DDL_START = /(?:^| )(?=alter table |create (?:unique )?index |create table |create (?:or replace )?(?:constraint )?trigger |create (?:or replace )?function |comment on |drop (?:table|view|materialized view|index|trigger|function) )/;
const name = (raw) => raw.replace(/^pilot\./, '');
const lit = (statement, ref) => statement.literals[Number(ref)];
/** Line endings and surrounding whitespace only (OVERWATCH on #2707, item 2). */
export const normaliseBody = (body) => (body ?? '').replace(/\r\n?/g, '\n').trim();

/**
 * Every pilot object the migrations leave behind, read whole, in apply order,
 * DO bodies included. `present` and `absent` hold keys such as
 * `column:t.c`, `index:i`, `constraint:t.c`, `trigger:t.x`, `function:f`;
 * `bodies` maps a function name to its last body; `comments` maps a key to its
 * last comment (null when the comment was removed).
 */
export function wholeStatementObjectsFrom(sqlFiles) {
  const present = new Set();
  const absent = new Set();
  const bodies = new Map();
  const comments = new Map();
  const owner = new Map(); // index or constraint key -> table it belongs to
  const definitions = new Map(); // constraint key -> the shape of its last written definition
  const notNull = new Map(); // column key -> expected attnotnull
  const hasDefault = new Map(); // column key -> expected atthasdef
  const validated = new Set(); // constraint keys a migration validated
  const add = (key) => { present.add(key); absent.delete(key); };
  const drop = (key) => {
    present.delete(key);
    definitions.delete(key);
    validated.delete(key);
    notNull.delete(key);
    hasDefault.delete(key);
    comments.delete(key.startsWith('index:') || key.startsWith('table:') || key.startsWith('view:')
      ? `relation:${key.slice(key.indexOf(':') + 1)}` : key);
    // A function is keyed by name and Postgres overloads by argument types, so
    // a drop of one signature cannot say the name is gone: its body stops
    // being expected, and nothing is expected absent. No migration drops one.
    if (key.startsWith('function:')) bodies.delete(key.slice('function:'.length));
    else absent.add(key);
  };

  // True while reading a DO body that reads pilot rows. A `validate constraint`
  // there runs only when the gym's data allows it (athlete-placement-spine and
  // pathway-catalog keep a key NOT VALID by design while a row names a stage
  // the catalog lacks), so it is not expected: a correctly migrated database
  // with such rows would fail every deploy. Review finding on #2711.
  let doReadsRows = false;
  const read = (statement, inDo) => {
    let { text } = statement;
    if (inDo) {
      const start = text.match(DDL_START);
      if (!start) return;
      text = text.slice(start.index + start[0].length);
    }
    const doBlock = !inDo && text.match(/^do (?:language plpgsql )?'#(\d+)'/);
    if (doBlock) {
      const inner = tokenStatements(lit(statement, doBlock[1]));
      doReadsRows = inner.some((piece) => / (?:from|join) pilot\./.test(` ${piece.text}`));
      for (const piece of inner) read(piece, true);
      doReadsRows = false;
      return;
    }
    let m;
    if ((m = text.match(/^create table (?:if not exists )?pilot\.(\w+)/))) {
      add(`table:${m[1]}`);
    } else if ((m = text.match(/^create (?:or replace )?(?:materialized )?view (?:if not exists )?pilot\.(\w+)/))) {
      add(`view:${m[1]}`);
    } else if ((m = text.match(/^create (?:unique )?index (?:concurrently )?(?:if not exists )?(\w+) on (?:only )?pilot\.(\w+)/))) {
      add(`index:${m[1]}`);
      owner.set(`index:${m[1]}`, m[2]);
    } else if ((m = text.match(/^alter table (?:if exists )?(?:only )?pilot\.(\w+)/))) {
      const table = m[1];
      for (const c of text.matchAll(/add column (?:if not exists )?(\w+)/g)) add(`column:${table}.${c[1]}`);
      for (const c of text.matchAll(/drop column (?:if exists )?(\w+)/g)) drop(`column:${table}.${c[1]}`);
      for (const c of text.matchAll(/add constraint (\w+)/g)) {
        const key = `constraint:${table}.${c[1]}`;
        add(key);
        owner.set(key, table);
        definitions.set(key, clauseLiterals(statement, text, c.index + c[0].length));
      }
      if (!(inDo && doReadsRows)) {
        for (const c of text.matchAll(/validate constraint (\w+)/g)) validated.add(`constraint:${table}.${c[1]}`);
      }
      for (const c of text.matchAll(/alter column (\w+) (set|drop) (not null|default)/g)) {
        (c[3] === 'not null' ? notNull : hasDefault).set(`column:${table}.${c[1]}`, c[2] === 'set');
      }
      for (const c of text.matchAll(/drop constraint (?:if exists )?(\w+)/g)) drop(`constraint:${table}.${c[1]}`);
    } else if ((m = text.match(/^create (?:or replace )?(?:constraint )?trigger (\w+) .*? on pilot\.(\w+)/))) {
      add(`trigger:${m[2]}.${m[1]}`);
    } else if ((m = text.match(/^drop trigger (?:if exists )?(\w+) on pilot\.(\w+)/))) {
      drop(`trigger:${m[2]}.${m[1]}`);
    } else if ((m = text.match(/^create (?:or replace )?function pilot\.(\w+)\(/))) {
      const body = text.match(/ as '#(\d+)'/);
      if (!body) throw new Error(`function pilot.${m[1]}: no body found`);
      add(`function:${m[1]}`);
      bodies.set(m[1], normaliseBody(lit(statement, body[1])));
    } else if ((m = text.match(/^drop function (?:if exists )?pilot\.(\w+)/))) {
      drop(`function:${m[1]}`);
    } else if ((m = text.match(/^drop (table|view|materialized view|index) (?:concurrently )?(?:if exists )?((?:pilot\.)?\w+(?:,(?:pilot\.)?\w+)*)/))) {
      const kind = m[1] === 'table' ? 'table' : m[1] === 'index' ? 'index' : 'view';
      for (const raw of m[2].split(',')) {
        const object = name(raw);
        drop(`${kind}:${object}`);
        if (kind === 'table') {
          // Everything on a dropped table goes with it; none of it is expected either way.
          for (const key of [...present, ...absent]) {
            const [k, rest] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
            if (((k === 'column' || k === 'trigger' || k === 'constraint') && rest.startsWith(`${object}.`)) || owner.get(key) === object) {
              present.delete(key);
              absent.delete(key);
            }
          }
          for (const map of [definitions, notNull, hasDefault, validated]) {
            for (const key of [...map.keys()]) if (key.startsWith(`column:${object}.`) || key.startsWith(`constraint:${object}.`)) map.delete(key);
          }
          for (const key of [...comments.keys()]) if (key === `relation:${object}` || key.startsWith(`column:${object}.`) || key.startsWith(`constraint:${object}.`)) comments.delete(key);
        }
      }
    } else if ((m = text.match(/^comment on (table|view|materialized view|index|column|constraint) (\w+(?:\.\w+){0,2})(?: on pilot\.(\w+))? is (?:'#(\d+)'|null)$/))) {
      const target = m[1] === 'column' ? `column:${name(m[2])}`
        : m[1] === 'constraint' ? `constraint:${m[3]}.${m[2]}`
          : `relation:${name(m[2])}`;
      // Postgres stores an empty comment as no comment at all.
      comments.set(target, m[4] === undefined || lit(statement, m[4]) === '' ? null : normaliseBody(lit(statement, m[4])));
    }
  };

  for (const file of sqlFiles) {
    try {
      for (const statement of tokenStatements(fs.readFileSync(file, 'utf8'))) read(statement, false);
    } catch (error) {
      throw new Error(`${file.split(/[\\/]/).pop()}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { present, absent, bodies, comments, definitions, notNull, hasDefault, validated };
}

/**
 * Migrations this check cannot yet tell apart from their absence, named so a
 * pass never reads as "all of them" (OVERWATCH on #2707, item 1). Printed in
 * every report. The coverage test fails any migration it cannot see that is
 * not on this list, and fails an entry that it can now see.
 */
export const NOT_CHECKED = {
  // A database without these has the same catalog as one with them (proven by
  // schemaVerification.pg.test.ts): what they make, the base schema or a later
  // migration makes too. Nothing of their own is left to check.
  scheduler_tables: 'everything it creates is also created by the base schema',
  shadow_formula_foundation: 'everything it creates is also created by the base schema',
  training_holds: 'everything it creates is also created by the base schema',
  session_expiry: 'everything it creates is also created by the base schema',
  coach_coverage: 'everything it creates is also created by the base schema',
  research_requirement_subject: 'everything it creates is also created by the base schema',
  attendance_parent_method: 'its check constraint is redefined again by attendance_walk_in_method',
  safety_escalations: 'its table is in the base schema and its check constraint is redefined again by athlete_self_report_measures',
  drill_owner_authored_label: 'its check constraint is rebuilt again by drill_long_road_label',
  sparring_exposure_void_reason_scrub: 'its function and trigger are replaced whole by sparring_free_text_name_scrub',
  // Data, not schema (OVERWATCH on #2707, Q1): named, never row-probed.
  compliance_rule_seeds: 'data only: seed rows, not schema',
  clearance_type_seeds: 'data only: seed rows, not schema',
  safety_gate_matrix: 'data only beyond the base schema: seed rows, not schema',
  contact_clearance_lesson: 'data only: updates one safety gate text, not schema',
  org_quotes_d19: 'data only: one gym\'s quote rows, not schema',
  intake_case_primary_athlete: 'data only: backfills existing rows, not schema',
};

/** Every expectation as one flat set, function bodies and comments included. */
export function expectationKeys(sqlFiles) {
  const legacy = expectedObjectsFrom(sqlFiles);
  const whole = wholeStatementObjectsFrom(sqlFiles);
  const keys = new Set(Object.entries(legacy).flatMap(([kind, set]) => [...set].map((n) => `${kind}:${n}`)));
  for (const key of whole.present) keys.add(`present:${key}`);
  for (const key of whole.absent) keys.add(`absent:${key}`);
  for (const [fn, body] of whole.bodies) keys.add(`body:${fn}:${body}`);
  for (const [key, text] of whole.comments) keys.add(`comment:${key}:${text}`);
  for (const [key, shape] of whole.definitions) keys.add(`definition:${key}:${shape}`);
  for (const [key, value] of whole.notNull) keys.add(`notNull:${key}:${value}`);
  for (const [key, value] of whole.hasDefault) keys.add(`hasDefault:${key}:${value}`);
  for (const key of whole.validated) keys.add(`validated:${key}`);
  return keys;
}

async function main() {
  const connectionString = process.env.AZURE_POSTGRES_CONNECTION_STRING;
  if (!connectionString) {
    console.error(JSON.stringify({ event: 'schema.verify.failed', reason: 'MISSING_CONNECTION_STRING' }));
    process.exit(1);
  }

  // A gate that cannot establish the apply order REFUSES, and says so in the
  // same shape as every other failure here. It does not fall back to a
  // filename walk and it does not verify a subset: an expected set built from
  // a partial order is smaller than the schema, so it would report green
  // against a database missing everything it failed to read about. Silent
  // shrinkage is the one failure worse than the false failure this replaced.
  let files;
  try {
    files = migrationApplyOrder();
  } catch (error) {
    console.error(JSON.stringify({
      event: 'schema.verify.failed',
      reason: 'MIGRATION_ORDER_UNREADABLE',
      detail: error instanceof Error ? error.message : String(error),
    }, null, 2));
    process.exit(1);
  }

  const expected = expectedObjectsFrom(files);
  // A migration the second reader cannot parse is a refusal in the same shape,
  // not a stack trace: it never shrinks to the objects it could read.
  let whole;
  try {
    whole = wholeStatementObjectsFrom(files);
  } catch (error) {
    console.error(JSON.stringify({
      event: 'schema.verify.failed',
      reason: 'MIGRATION_SQL_UNREADABLE',
      detail: error instanceof Error ? error.message : String(error),
    }, null, 2));
    process.exit(1);
  }
  const client = new Client({
    connectionString,
    ssl: process.env.PPBF_POSTGRES_DISABLE_SSL === 'true' ? undefined : { rejectUnauthorized: false },
  });
  await client.connect();

  try {
    const actualTables = new Set(
      (await client.query(`select table_name from information_schema.tables where table_schema='pilot'`))
        .rows.map((row) => row.table_name),
    );
    const actualColumns = new Set(
      (await client.query(`select table_name, column_name from information_schema.columns where table_schema='pilot'`))
        .rows.map((row) => `${row.table_name}.${row.column_name}`),
    );
    const actualIndexes = new Set(
      (await client.query(`select indexname from pg_indexes where schemaname='pilot'`))
        .rows.map((row) => row.indexname),
    );
    const actualConstraints = new Set(
      (await client.query(
        `select c.conname from pg_constraint c
           join pg_namespace n on n.oid = c.connamespace
          where n.nspname = 'pilot'`,
      )).rows.map((row) => row.conname),
    );
    // pg_class rather than information_schema.views: the latter omits
    // materialized views entirely, so a migration that created one would go
    // unchecked for the same reason plain views did.
    const actualViews = new Set(
      (await client.query(
        `select c.relname from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'pilot' and c.relkind in ('v', 'm')`,
      )).rows.map((row) => row.relname),
    );

    // Catalog reads only (OVERWATCH on #2707, item 3): names, function source
    // and comments the migrations themselves wrote. Never a row.
    const rows = async (sql) => (await client.query(sql)).rows;
    const constraintRows = await rows(`select r.relname, c.conname, c.convalidated, pg_get_constraintdef(c.oid) as def
        from pg_constraint c join pg_class r on r.oid = c.conrelid
        join pg_namespace n on n.oid = r.relnamespace where n.nspname = 'pilot'`);
    const actualDefinitions = new Map(constraintRows.map((row) => [
      `constraint:${row.relname}.${row.conname}`, { shape: definitionLiterals(row.def), validated: row.convalidated },
    ]));
    const actualColumnShape = new Map((await rows(`select c.relname, a.attname, a.attnotnull, a.atthasdef
        from pg_attribute a join pg_class c on c.oid = a.attrelid
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'pilot' and a.attnum > 0 and not a.attisdropped`))
      .map((row) => [`column:${row.relname}.${row.attname}`, row]));
    const actual = new Set([
      ...[...actualTables].map((n) => `table:${n}`),
      ...[...actualViews].map((n) => `view:${n}`),
      ...[...actualIndexes].map((n) => `index:${n}`),
      ...[...actualColumns].map((n) => `column:${n}`),
      ...constraintRows.map((row) => `constraint:${row.relname}.${row.conname}`),
      ...(await rows(`select r.relname, t.tgname from pg_trigger t join pg_class r on r.oid = t.tgrelid
          join pg_namespace n on n.oid = r.relnamespace where n.nspname = 'pilot' and not t.tgisinternal`))
        .map((row) => `trigger:${row.relname}.${row.tgname}`),
    ]);
    const actualBodies = new Map();
    for (const row of await rows(`select p.proname, p.prosrc from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'pilot'`)) {
      actual.add(`function:${row.proname}`);
      actualBodies.set(row.proname, [...(actualBodies.get(row.proname) ?? []), normaliseBody(row.prosrc)]);
    }
    const actualComments = new Map((await rows(`
        select case when d.classoid = 'pg_constraint'::regclass then 'constraint:' || r2.relname || '.' || con.conname
                    when d.objsubid = 0 then 'relation:' || r.relname
                    else 'column:' || r.relname || '.' || a.attname end as key, d.description
          from pg_description d
          left join pg_class r on d.classoid = 'pg_class'::regclass and r.oid = d.objoid
          left join pg_attribute a on a.attrelid = r.oid and a.attnum = d.objsubid and d.objsubid > 0
          left join pg_constraint con on d.classoid = 'pg_constraint'::regclass and con.oid = d.objoid
          left join pg_class r2 on r2.oid = con.conrelid
          join pg_namespace n on n.oid = coalesce(r.relnamespace, r2.relnamespace)
         where n.nspname = 'pilot'`)).map((row) => [row.key, normaliseBody(row.description)]));

    const kindOf = (key) => key.slice(0, key.indexOf(':'));
    const nameOf = (key) => key.slice(key.indexOf(':') + 1);
    const wholeMissing = [...whole.present].filter((key) => !actual.has(key));
    const stillPresent = [...whole.absent].filter((key) => actual.has(key));

    const missing = {
      tables: [...expected.tables].filter((name) => !actualTables.has(name)),
      columns: [...expected.columns].filter((name) => !actualColumns.has(name)),
      indexes: [...expected.indexes].filter((name) => !actualIndexes.has(name)),
      constraints: [...expected.constraints].filter((name) => !actualConstraints.has(name)),
      views: [...expected.views].filter((name) => !actualViews.has(name)),
      triggers: wholeMissing.filter((key) => kindOf(key) === 'trigger').map(nameOf),
      functions: wholeMissing.filter((key) => kindOf(key) === 'function').map(nameOf),
      // A function that exists with a different body: the migration that set
      // the body never ran (or something rewrote it). Names only.
      functionBodies: [...whole.bodies]
        .filter(([fn, body]) => actual.has(`function:${fn}`) && !actualBodies.get(fn).includes(body))
        .map(([fn]) => fn),
      // A constraint redefined under the same name: the values a check admits
      // (its string literals), or a foreign key's columns, target and actions.
      constraintDefinitions: [...whole.definitions]
        .filter(([key, shape]) => actualDefinitions.has(key) && actualDefinitions.get(key).shape !== shape)
        .map(([key]) => nameOf(key)),
      // `validate constraint` ran: the constraint is no longer NOT VALID.
      validated: [...whole.validated]
        .filter((key) => actualDefinitions.has(key) && !actualDefinitions.get(key).validated)
        .map(nameOf),
      // `alter column ... set/drop not null` and `set/drop default`.
      columnShapes: [
        ...[...whole.notNull].filter(([key, value]) => actualColumnShape.has(key)
          && actualColumnShape.get(key).attnotnull !== value).map(([key]) => `${nameOf(key)} not null`),
        ...[...whole.hasDefault].filter(([key, value]) => actualColumnShape.has(key)
          && actualColumnShape.get(key).atthasdef !== value).map(([key]) => `${nameOf(key)} default`),
      ],
      // Comments the migrations wrote, compared as text; the text is not printed.
      comments: [...whole.comments]
        .filter(([key, text]) => (actualComments.get(key) ?? null) !== text)
        .map(([key]) => key),
    };
    // Tables, views, indexes, columns and constraints the second reader found
    // (inside DO blocks, or by table) that the first did not report already.
    for (const key of wholeMissing) {
      const kind = kindOf(key);
      const list = { table: 'tables', view: 'views', index: 'indexes', column: 'columns', constraint: 'constraints' }[kind];
      const reported = kind === 'constraint' ? nameOf(key).split('.')[1] : nameOf(key);
      if (list && !missing[list].includes(reported)) missing[list].push(nameOf(key));
    }
    // Objects a migration DROPPED that are still there: that migration never ran.
    const present = {};
    for (const key of stillPresent) (present[kindOf(key)] ??= []).push(nameOf(key));
    // Said in plain words every run, so a pass never reads as "all of them".
    const notChecked = Object.entries(NOT_CHECKED).map(([migration, reason]) => `${migration}: ${reason}`);

    const missingCount = Object.values(missing).reduce((total, list) => total + list.length, 0)
      + stillPresent.length;

    // `sqlFiles` is reported so the size of the run is visible, not just its
    // verdict. Every count below is derived from that many files; if the order
    // ever came back short, this is the number that says so, and
    // schemaVerification.pg.test.ts asserts it against the files on disk.
    const checked = {
      sqlFiles: files.length,
      tables: expected.tables.size,
      columns: expected.columns.size,
      indexes: expected.indexes.size,
      constraints: expected.constraints.size,
      views: expected.views.size,
      wholeStatementObjects: whole.present.size,
      droppedObjects: whole.absent.size,
      functionBodies: whole.bodies.size,
      comments: whole.comments.size,
      constraintDefinitions: whole.definitions.size,
      columnShapes: whole.notNull.size + whole.hasDefault.size,
      validated: whole.validated.size,
    };

    if (missingCount > 0) {
      // Names of schema objects only -- never a row, never a value.
      console.error(JSON.stringify({
        event: 'schema.verify.failed',
        reason: 'MIGRATIONS_NOT_APPLIED',
        missing,
        present,
        checked,
        notChecked,
      }, null, 2));
      process.exitCode = 1;
      return;
    }

    console.log(JSON.stringify({ event: 'schema.verify.ok', checked, notChecked }));
  } finally {
    await client.end();
  }
}

// Importable for tests without running a verification.
if (process.env.PPBF_SCHEMA_VERIFY_SKIP_MAIN !== 'true') {
  await main();
}
