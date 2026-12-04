// A composite foreign key declared ON DELETE SET NULL (or SET DEFAULT) with no
// column list nulls EVERY column of the key, organization_id included, which
// is NOT NULL, so the delete it exists to allow fails with 23502. It applies
// cleanly and fails only at delete time. Eight keys reached main in that shape
// (pilot_waivers_parent_fk, fixed by #871, and the seven lane CAPDEL fixes),
// and a ninth was caught only by a real-database test before merge
// (pilot_slice_postgres_coach_development_migration.sql:126-135).
//
// This reads every migration source in infra/azure and fails on any such key
// that is not in RESCOPED, the list of keys a later migration re-scopes. Each
// entry names its fixing file, and the test fails if that file is missing or
// does not re-add that key with a column list, so the list cannot hide a key
// that nothing fixes (App Overwatch's condition on PR #2438, comment
// 7420963897, Q2). The fix for a new key is the column-list form,
// `on delete set null (<pointer column>)`, PostgreSQL 15 or later.
//
// Source text only: a key built by dynamic SQL (execute format(...)) is not
// seen. compositeSetNullScopeMigration.pg.test.ts proves the seven deletes on
// a real database.

import fs from 'node:fs';
import path from 'node:path';

const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');

/** Keys a later migration re-scopes: constraint name -> the fixing file. */
const RESCOPED: Record<string, string> = {
  pilot_waivers_parent_fk: 'pilot_slice_postgres_waiver_parent_fk_migration.sql',
  video_sessions_recording_session_fk: 'pilot_slice_postgres_composite_set_null_scope_migration.sql',
  video_sessions_capture_take_fk: 'pilot_slice_postgres_composite_set_null_scope_migration.sql',
  pilot_intervention_executions_decision_fk: 'pilot_slice_postgres_composite_set_null_scope_migration.sql',
  pilot_intervention_executions_session_run_fk: 'pilot_slice_postgres_composite_set_null_scope_migration.sql',
  pilot_recognitions_standard_fk: 'pilot_slice_postgres_composite_set_null_scope_migration.sql',
  pilot_calibration_events_counter_fk: 'pilot_slice_postgres_composite_set_null_scope_migration.sql',
  pilot_calibration_events_defends_fk: 'pilot_slice_postgres_composite_set_null_scope_migration.sql',
};

type WholeKey = { file: string; line: number; name: string | null; columns: string[] };

/** SQL with `--` and block comments blanked, line breaks kept so line numbers hold. */
function withoutComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/--[^\n]*/g, '');
}

/** The clause after a key's `references t(...)`: up to a `,` or `;` at its own depth. */
function clauseAfter(sql: string, from: number): string {
  let depth = 0;
  let end = from;
  for (; end < sql.length; end += 1) {
    const ch = sql[end];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      if (depth === 0) break;
      depth -= 1;
    } else if ((ch === ',' || ch === ';') && depth === 0) break;
  }
  return sql.slice(from, end);
}

/** Every multi-column foreign key whose SET NULL / SET DEFAULT has no column list. */
function findWholeKeySetNull(sql: string, file = '<sql>'): WholeKey[] {
  const text = withoutComments(sql);
  const found: WholeKey[] = [];
  const key = /foreign\s+key\s*\(([^)]*)\)\s*references\s+[\w."]+\s*\([^)]*\)/gi;
  for (let m = key.exec(text); m; m = key.exec(text)) {
    const columns = m[1].split(',').map((c) => c.trim()).filter(Boolean);
    if (columns.length < 2) continue;
    const action = /on\s+delete\s+set\s+(?:null|default)\b(\s*\()?/i.exec(clauseAfter(text, m.index + m[0].length));
    if (!action || action[1]) continue;
    const named = /constraint\s+"?(\w+)"?\s*$/i.exec(text.slice(Math.max(0, m.index - 200), m.index));
    found.push({
      file,
      line: text.slice(0, m.index).split('\n').length,
      name: named ? named[1] : null,
      columns,
    });
  }
  return found;
}

function migrationSources(): Array<[string, string]> {
  return fs
    .readdirSync(INFRA_DIR)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file) => [file, fs.readFileSync(path.join(INFRA_DIR, file), 'utf8')]);
}

describe('composite ON DELETE SET NULL keys carry a column list', () => {
  const whole = migrationSources().flatMap(([file, sql]) => findWholeKeySetNull(sql, file));

  test('every whole-key composite SET NULL in infra/azure is re-scoped by a later migration', () => {
    const unfixed = whole.filter((k) => k.name === null || !(k.name in RESCOPED));
    // A failure here is a new key in the shape that fails at delete time. Write
    // `on delete set null (<pointer column>)` instead.
    expect(unfixed.map((k) => `${k.file}:${k.line} ${k.name ?? '(unnamed)'} (${k.columns.join(', ')})`)).toEqual([]);
  });

  test('the list holds only keys that are still found, so a stale entry cannot linger', () => {
    expect([...new Set(whole.map((k) => k.name))].sort()).toEqual(Object.keys(RESCOPED).sort());
  });

  test.each(Object.entries(RESCOPED))('%s: its fixing file exists and re-adds it with a column list', (name, file) => {
    const fixing = path.join(INFRA_DIR, file);
    expect(fs.existsSync(fixing)).toBe(true);
    const text = withoutComments(fs.readFileSync(fixing, 'utf8'));
    const readd = new RegExp(`add\\s+constraint\\s+${name}\\s+foreign\\s+key[^;]*?on\\s+delete\\s+set\\s+null\\s*\\(\\s*\\w+\\s*\\)`, 'i');
    expect(text).toMatch(readd);
    expect(findWholeKeySetNull(text, file)).toEqual([]);
  });
});

describe('the scan itself', () => {
  test('flags a named or unnamed whole-key composite, inline or added later, SET NULL or SET DEFAULT', () => {
    const sql = `
      create table pilot.a (
        organization_id text not null,
        b_id text null,
        constraint a_b_fk foreign key (organization_id, b_id)
          references pilot.b(organization_id, b_id) on delete set null,
        foreign key (organization_id, c_id) references pilot.c(organization_id, c_id) on update cascade on delete set default
      );
      alter table pilot.d add constraint d_e_fk
        foreign key (organization_id, e_id) references pilot.e(organization_id, e_id)
        on delete set null not valid;`;
    expect(findWholeKeySetNull(sql).map((k) => [k.name, k.line])).toEqual([
      ['a_b_fk', 5],
      [null, 7],
      ['d_e_fk', 10],
    ]);
  });

  test('passes a column list, a single-column key, another action, and a commented-out key', () => {
    const sql = `
      alter table pilot.a add constraint ok_list
        foreign key (organization_id, b_id) references pilot.b(organization_id, b_id) on delete set null (b_id);
      alter table pilot.a add constraint ok_single
        foreign key (b_id) references pilot.b(b_id) on delete set null;
      alter table pilot.a add constraint ok_cascade
        foreign key (organization_id, b_id) references pilot.b(organization_id, b_id) on delete cascade;
      -- foreign key (organization_id, b_id) references pilot.b(organization_id, b_id) on delete set null
      /* foreign key (organization_id, b_id) references pilot.b(organization_id, b_id) on delete set null */`;
    expect(findWholeKeySetNull(sql)).toEqual([]);
  });

  test('a key whose clause ends at a comma does not borrow the next key\'s action', () => {
    const sql = `
      create table pilot.a (
        constraint first_fk foreign key (organization_id, b_id) references pilot.b(organization_id, b_id),
        constraint second_fk foreign key (c_id) references pilot.c(c_id) on delete set null
      );`;
    expect(findWholeKeySetNull(sql)).toEqual([]);
  });
});
