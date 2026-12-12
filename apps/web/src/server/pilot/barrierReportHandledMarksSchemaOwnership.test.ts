import fs from 'node:fs';
import path from 'node:path';

import { PUBLIC_SURFACE_FORBIDDEN_TABLES } from './privacyTiers';

// Static guards on a family barrier report's "handled" mark (lane COACHNEED-1,
// PR b; review finding 23B-F5; Overwatch A on #2602, GO on #2629: who and when
// only, no free text, one current mark per report, gym-wide, only a barrier
// report). The database half is barrierReportHandledMarksMigration.pg.test.ts.
// Shaped on reachedOutMarksSchemaOwnership.test.ts.

const repositoryRoot = path.resolve(__dirname, '../../../../..');
const read = (relative: string) => fs.readFileSync(path.join(repositoryRoot, relative), 'utf8');

const migration = read('infra/azure/pilot_slice_postgres_barrier_report_handled_marks_migration.sql');
const runner = read('apps/web/scripts/pilot-apply-barrier-report-handled-marks-migration.mjs');
const workflow = read('.github/workflows/apply-migrations.yml');
const packageJson = JSON.parse(read('apps/web/package.json')) as { scripts: Record<string, string> };

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '').replace(/^\s*--.*$/gm, '');
}

const COLUMNS = [
  'organization_id',
  'mark_id',
  'note_id',
  'athlete_id',
  'marked_by_account_id',
  'marked_by_role',
  'marked_at',
  'cleared_at',
  'cleared_by_account_id',
  'cleared_kind',
];
const COLUMN_ITEM = /^([a-z_]+)\s+(text|uuid|timestamptz)\s+(not )?null\b/;
const CONSTRAINT_ITEM = /^(constraint [a-z_]+ (check|foreign key) \(|primary key \()/;

/** The table body split on its top-level commas: one item per column or table constraint. */
function items(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of body) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      out.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  out.push(current);
  return out.map((item) => item.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

describe('COACHNEED-1 PR b: barrier report handled marks schema ownership', () => {
  test('the table has exactly these columns: who and when, nowhere to type a note', () => {
    const create = code(migration).match(/create table if not exists pilot\.barrier_report_handled_marks \(([\s\S]*?)\n\);/);
    expect(create).not.toBeNull();
    const all = items(create![1]);
    // Every item is a column of a known type or a table constraint: a column of any other type
    // (varchar, json, bytea, ...), even on the line of another item, is one this test does not know.
    const unknown = all.filter((item) => !COLUMN_ITEM.test(item) && !CONSTRAINT_ITEM.test(item));
    expect(unknown).toEqual([]);
    const columns = all.map((item) => item.match(COLUMN_ITEM)?.[1]).filter(Boolean);
    expect(columns).toEqual(COLUMNS);
    // The runner's readiness check pins the same list in the live database.
    const pinned = runner.match(/EXPECTED_COLUMNS = \[([\s\S]*?)\];/);
    expect(pinned![1].match(/'([a-z_]+)'/g)!.map((name) => name.replace(/'/g, ''))).toEqual(COLUMNS);
  });

  test('one current mark per report (gym-wide, not per coach), every take-back kept, and only staff roles may hold one', () => {
    expect(code(migration)).toMatch(/primary key \(organization_id, mark_id\)/);
    expect(code(migration)).toMatch(
      /create unique index if not exists uq_barrier_report_handled_marks_current\s+on pilot\.barrier_report_handled_marks\(organization_id, note_id\)\s+where cleared_at is null;/,
    );
    expect(code(migration)).toMatch(/check \(marked_by_role in \('coach', 'organization_admin', 'admin'\)\)/);
    // A mark ends one way only, a take-back, and the row says so.
    expect(code(migration)).toMatch(/cleared_kind\s+text null\s+constraint pilot_barrier_report_handled_marks_cleared_kind_check check \(cleared_kind in \('taken_back'\)\)/);
    expect(code(migration)).toMatch(/and \(cleared_at is null\) = \(cleared_kind is null\)\)/);
  });

  test('a mark belongs to one report and goes with it', () => {
    expect(code(migration)).toMatch(
      /foreign key \(organization_id, note_id, athlete_id\)\s+references pilot\.coach_observations\(organization_id, note_id, athlete_id\)\s+on delete cascade/,
    );
  });

  test('the guard runs before every insert, update and delete, row by row, and admits only a barrier report', () => {
    expect(code(migration)).toMatch(
      /create trigger trg_barrier_report_handled_marks_guard\s+before insert or update or delete on pilot\.barrier_report_handled_marks\s+for each row execute function pilot\.barrier_report_handled_marks_guard\(\);/,
    );
    // The same closed set as intake.ts BARRIER_NOTE_TYPES.
    expect(code(migration)).toMatch(/and co\.note_type in \('home_barrier', 'transportation_barrier'\)/);
  });

  test('an account\'s delete clears its id from the marks (a staff account id is often an email address)', () => {
    for (const column of ['marked_by_account_id', 'cleared_by_account_id']) {
      expect(code(migration)).toMatch(
        new RegExp(`foreign key \\(${column}\\)\\s+references pilot\\.accounts\\(account_id\\)\\s+on delete set null`),
      );
    }
  });

  test('the runner pins search_path to pg_catalog after the migration and before its readiness read', () => {
    const body = code(runner);
    const sqlAt = body.indexOf('await client.query(sql);');
    const pinAt = body.indexOf("await client.query('set local search_path to pg_catalog');");
    const readAt = body.indexOf('await client.query(READINESS_QUERY, READINESS_PARAMS);');
    expect(sqlAt).toBeGreaterThan(-1);
    expect(pinAt).toBeGreaterThan(sqlAt);
    expect(readAt).toBeGreaterThan(pinAt);
  });

  test('registered as every migration is: package scripts and all three places in the workflow', () => {
    expect(packageJson.scripts['pilot:apply-barrier-report-handled-marks'])
      .toBe('node scripts/pilot-apply-barrier-report-handled-marks-migration.mjs');
    expect(packageJson.scripts['test:migrations:barrier-report-handled-marks'])
      .toContain('src/server/pilot/barrierReportHandledMarksMigration.pg.test.ts');
    expect(workflow).toMatch(/^ {10}- barrier-report-handled-marks$/m);
    expect(workflow).toMatch(/for m in [a-z0-9 -]* barrier-report-handled-marks[ ;]/);
    expect(workflow).toMatch(/case " [a-z0-9 -]* barrier-report-handled-marks /);
  });

  test('a public surface may never read it', () => {
    expect(PUBLIC_SURFACE_FORBIDDEN_TABLES).toContain('pilot.barrier_report_handled_marks');
  });
});
