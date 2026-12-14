// A composite foreign key declared ON DELETE SET NULL (or SET DEFAULT) with no
// column list nulls EVERY column of the key, organization_id included, which
// is NOT NULL, so the delete it exists to allow fails with 23502. It applies
// cleanly and fails only at delete time. Eight keys reached main in that shape
// (pilot_waivers_parent_fk, fixed by #871, the five lane CAPDEL fixes, and two
// left open on purpose), and a ninth was caught only by a real-database test
// before merge (pilot_slice_postgres_coach_development_migration.sql:126-135).
//
// This reads every migration source in infra/azure and fails on any such key
// that is not in RESCOPED, the list of keys a later migration re-scopes, or in
// KNOWN_OPEN, the keys left open on purpose until a named follow-up. Each
// RESCOPED entry is pinned to the file that created the key, so the same name broken
// again in another file is caught; and it names its fixing file and pointer
// column, and the test fails if that file is missing or does not re-add that
// key as SET NULL (<that pointer>), so the list cannot hide a key that nothing
// fixes (App Overwatch's condition on PR #2438, comment 7420963897, Q2). Each
// KNOWN_OPEN entry is pinned the same way to its creating file and names the
// docs/current/ACTIVE_WORK.md row that owns it; the test fails if that row no
// longer names the key (comment 7421660737). A column list that names
// organization_id is flagged too: it is the same 23502.
// The fix for a new key is the column-list form,
// `on delete set null (<pointer column>)`, PostgreSQL 15 or later.
//
// Source text only: a key built by dynamic SQL (execute format(...)) is not
// seen. compositeSetNullScopeMigration.pg.test.ts proves the five deletes, and
// that the two open ones still fail, on a real database.

import fs from 'node:fs';
import path from 'node:path';

const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');

const CAPDEL = 'pilot_slice_postgres_composite_set_null_scope_migration.sql';

/**
 * Keys a later migration re-scopes: constraint name -> the file that created
 * it in the whole-key form, the file that re-scopes it, and the one column the
 * fix lets SET NULL clear.
 */
const RESCOPED: Record<string, { created: string; fixed: string; pointer: string }> = {
  pilot_waivers_parent_fk: {
    created: 'pilot_slice_postgres_guardian_media_consent_migration.sql',
    fixed: 'pilot_slice_postgres_waiver_parent_fk_migration.sql',
    pointer: 'parent_id',
  },
  pilot_intervention_executions_decision_fk: {
    created: 'pilot_slice_postgres_intervention_executions_migration.sql', fixed: CAPDEL, pointer: 'decision_id',
  },
  pilot_intervention_executions_session_run_fk: {
    created: 'pilot_slice_postgres_intervention_executions_migration.sql', fixed: CAPDEL, pointer: 'session_run_id',
  },
  pilot_recognitions_standard_fk: {
    created: 'pilot_slice_postgres_behavior_standards_migration.sql', fixed: CAPDEL, pointer: 'standard_id',
  },
  pilot_calibration_events_counter_fk: {
    created: 'pilot_slice_postgres_calibration_annotations_migration.sql', fixed: CAPDEL, pointer: 'counter_against_event_id',
  },
  pilot_calibration_events_defends_fk: {
    created: 'pilot_slice_postgres_calibration_annotations_migration.sql', fixed: CAPDEL, pointer: 'defends_against_event_id',
  },
};

/**
 * Keys left whole-key on purpose: constraint name -> the file that created
 * it, and the ACTIVE_WORK row (by its opening words) that owns the fix. Plan
 * rows 1-2: clearing only the pointer would make a deleted take's teaching
 * footage Film Study media (OD-2026-09-28-006 ruling 1), so the delete keeps
 * failing until a marker that survives it exists.
 */
const ACTIVE_WORK = path.resolve(__dirname, '../../../../../docs/current/ACTIVE_WORK.md');
const KNOWN_OPEN: Record<string, { created: string; row: string }> = {
  video_sessions_recording_session_fk: {
    created: 'pilot_slice_postgres_capture_sessions_migration.sql', row: '| CAPDEL rows 1-2:',
  },
  video_sessions_capture_take_fk: {
    created: 'pilot_slice_postgres_capture_sessions_migration.sql', row: '| CAPDEL rows 1-2:',
  },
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

/**
 * Every multi-column foreign key whose SET NULL / SET DEFAULT has no column
 * list, or a list that names organization_id.
 */
function findWholeKeySetNull(sql: string, file = '<sql>'): WholeKey[] {
  const text = withoutComments(sql);
  const found: WholeKey[] = [];
  const key = /foreign\s+key\s*\(([^)]*)\)\s*references\s+[\w."]+\s*\([^)]*\)/gi;
  for (let m = key.exec(text); m; m = key.exec(text)) {
    const columns = m[1].split(',').map((c) => c.trim()).filter(Boolean);
    if (columns.length < 2) continue;
    const action = /on\s+delete\s+set\s+(?:null|default)\b(?:\s*\(([^)]*)\))?/i.exec(clauseAfter(text, m.index + m[0].length));
    if (!action) continue;
    if (action[1] !== undefined && !/\borganization_id\b/i.test(action[1])) continue;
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

/** The keys neither list covers: unnamed, unlisted, or found outside the file that created them. */
function notRescoped(keys: WholeKey[]): WholeKey[] {
  return keys.filter(
    (k) => k.name === null || (RESCOPED[k.name]?.created !== k.file && KNOWN_OPEN[k.name]?.created !== k.file),
  );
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

  test('every whole-key composite SET NULL in infra/azure is re-scoped by a later migration or known open', () => {
    const unfixed = notRescoped(whole);
    // A failure here is a new key in the shape that fails at delete time. Write
    // `on delete set null (<pointer column>)` instead.
    expect(unfixed.map((k) => `${k.file}:${k.line} ${k.name ?? '(unnamed)'} (${k.columns.join(', ')})`)).toEqual([]);
  });

  test('the list holds only keys that are still found where it says, so a stale entry cannot linger', () => {
    expect(whole.map((k) => `${k.file} ${k.name}`).sort())
      .toEqual([...Object.entries(RESCOPED), ...Object.entries(KNOWN_OPEN)].map(([name, { created }]) => `${created} ${name}`).sort());
  });

  test.each(Object.entries(KNOWN_OPEN))('%s: known open, and its ACTIVE_WORK row still names it', (name, { row }) => {
    expect(name in RESCOPED).toBe(false);
    const rows = fs.readFileSync(ACTIVE_WORK, 'utf8').split('\n').filter((line) => line.startsWith(row));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(`\`${name}\``);
  });

  test.each(Object.entries(KNOWN_OPEN))('%s: no other migration re-adds it, so it cannot be scoped without its marker', (name, { created }) => {
    // Scoping a video key alone would make teaching footage Film Study media.
    // The lane that builds the marker moves the key to RESCOPED, here.
    const adds = migrationSources()
      .filter(([, sql]) => new RegExp(`add\\s+constraint\\s+${name}\\b`, 'i').test(withoutComments(sql)))
      .map(([file]) => file);
    expect(adds).toEqual([created]);
  });

  test.each(Object.entries(RESCOPED))('%s: its fixing file exists and re-adds it as SET NULL (its pointer)', (name, { fixed, pointer }) => {
    const fixing = path.join(INFRA_DIR, fixed);
    expect(fs.existsSync(fixing)).toBe(true);
    const text = withoutComments(fs.readFileSync(fixing, 'utf8'));
    const readd = new RegExp(
      `add\\s+constraint\\s+${name}\\s+foreign\\s+key[^;]*?on\\s+delete\\s+set\\s+null\\s*\\(\\s*${pointer}\\s*\\)`,
      'i',
    );
    expect(text).toMatch(readd);
    expect(findWholeKeySetNull(text, fixed)).toEqual([]);
  });
});

describe('the scan itself', () => {
  test('flags a named or unnamed whole-key composite, inline or added later, SET NULL or SET DEFAULT, or a list naming organization_id', () => {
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
        on delete set null not valid;
      alter table pilot.f add constraint f_g_fk
        foreign key (organization_id, g_id) references pilot.g(organization_id, g_id) on delete set null (organization_id, g_id);`;
    expect(findWholeKeySetNull(sql).map((k) => [k.name, k.line])).toEqual([
      ['a_b_fk', 5],
      [null, 7],
      ['d_e_fk', 10],
      ['f_g_fk', 13],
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

  test('a re-scoped name broken again in a later file is still flagged', () => {
    const sql = `
      alter table pilot.recognitions add constraint pilot_recognitions_standard_fk
        foreign key (organization_id, standard_id) references pilot.behavior_standards(organization_id, standard_id)
        on delete set null;`;
    expect(notRescoped(findWholeKeySetNull(sql, 'pilot_slice_postgres_later_migration.sql')).map((k) => k.name))
      .toEqual(['pilot_recognitions_standard_fk']);
    expect(notRescoped(findWholeKeySetNull(sql, RESCOPED.pilot_recognitions_standard_fk.created))).toEqual([]);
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
