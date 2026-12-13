// Every migration either changes what the pre-deploy schema check expects, or
// is named, with its reason, in NOT_CHECKED (OPSCHECK-1).
//
// The check derives what a migrated database must hold from the migration SQL.
// A migration whose objects it cannot read is a migration a database can lack
// while the check reports green. On 2026-12-12 there were 38 of 257 (each left
// out of a real build in turn): columns and indexes added inside DO blocks,
// function bodies, triggers, comments, dropped tables, redefined constraints
// and data-only files. This test walks the SQL the same way without a
// database: remove each file from the walk and see whether anything the check
// expects changes. If nothing does, the check cannot tell that file ran.
//
// A new migration the check cannot see turns this red until it is seen or
// named. This is a NECESSARY condition only, and fast: a key this walk loses
// can still be in the database, made inline by a CREATE TABLE elsewhere (the first,
// static count found 25 of the 38). The proof, in both
// directions -- every unnamed migration fails when left out, every named one
// passes -- is the leave-one-out case in schemaVerification.pg.test.ts.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const verifyModuleUrl = pathToFileURL(path.join(__dirname, 'pilot-verify-schema.mjs')).href;
const orderModuleUrl = pathToFileURL(path.join(__dirname, 'migration-apply-order.mjs')).href;

// The modules are ESM and the default jest runner has no ESM loader, so the
// walk runs in one real node child, as in migration-apply-order.test.ts.
function leaveOneOut(): { files: number; unseen: string[]; notChecked: string[] } {
  const script = `
    const verify = await import(${JSON.stringify(verifyModuleUrl)});
    const order = await import(${JSON.stringify(orderModuleUrl)});
    const path = await import('node:path');
    const files = order.migrationApplyOrder();
    const all = verify.expectationKeys(files);
    const unseen = [];
    for (const file of files) {
      const without = verify.expectationKeys(files.filter((other) => other !== file));
      const differs = [...all].some((key) => !without.has(key))
        || [...without].some((key) => !all.has(key));
      if (!differs) {
        unseen.push(path.basename(file).replace(/^pilot_slice_postgres_?/, '').replace(/_migration\\.sql$/, ''));
      }
    }
    process.stdout.write(JSON.stringify({
      files: files.length, unseen, notChecked: Object.keys(verify.NOT_CHECKED),
    }));`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, PPBF_SCHEMA_VERIFY_SKIP_MAIN: 'true' },
    maxBuffer: 10_000_000,
  }).toString());
}

describe('the schema check sees every migration, or names it', () => {
  jest.setTimeout(120_000);
  const result = leaveOneOut();

  test('it walked the real migration set', () => {
    expect(result.files).toBeGreaterThan(250);
  });

  test('every migration it cannot see is named in NOT_CHECKED', () => {
    const unnamed = result.unseen.filter((migration) => !result.notChecked.includes(migration));
    expect(unnamed).toEqual([]);
  });

  test('the eight it newly sees stay seen', () => {
    // Unseen at origin/main 6cd0b926, seen since OPSCHECK-1 PR a1: by a column and
    // index inside a DO block, function bodies, triggers, comments and drops.
    for (const migration of [
      'scheduler_class_coaching_request',
      'calibration_events_freeze_old_parent',
      'sparring_free_text_name_scrub',
      'attendance_precedence',
      'waiver_parent_fk',
      'drill_long_road_label',
      'dead_schema_removal',
      'drill_library_check_drop',
    ]) {
      expect(result.unseen).not.toContain(migration);
    }
  });
});
