// Guards the transaction of the teach-training-exports migration runner (lane PUNCH-1, PR 8a):
// set local lock_timeout = '10s' is the first statement after BEGIN, before any DDL (OVERWATCH
// 7412772776: every 7 and 8 runner), COMMIT comes only after readiness passes, and a lock timeout or
// a failed readiness rolls back and surfaces. The form of
// pilot-apply-calibration-gold-body-points-migration.test.ts. The pg client is stubbed; the SQL
// itself is covered by src/server/pilot/teachTrainingExportsMigration.pg.test.ts.
// The module is loaded in a real node subprocess (it is ESM), the way the workflow runs it.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RUNNER = pathToFileURL(path.resolve(__dirname, 'pilot-apply-teach-training-exports-migration.mjs')).href;

const READY_ROW = {
  exports_table_ready: true,
  exports_columns_ready: true,
  exports_constraints_ready: true,
  exports_no_frame_preparation_ready: true,
  exports_organization_key_ready: true,
  exports_indexes_ready: true,
  exports_guard_function_ready: true,
  exports_guard_trigger_ready: true,
  items_table_ready: true,
  items_columns_ready: true,
  items_constraints_ready: true,
  items_export_key_ready: true,
  items_capture_take_key_ready: true,
  items_video_session_key_ready: true,
  items_indexes_ready: true,
  items_capture_take_index_ready: true,
  items_video_session_index_ready: true,
  items_one_file_per_export_index_ready: true,
  items_guard_function_ready: true,
  items_guard_trigger_ready: true,
};

type Readiness = 'none' | 'ready' | 'not_ready';

function runStub(failOnMigrationSql: boolean, readiness: Readiness): { statements: string[]; message: string; code?: string } {
  const code = `
    const { applyMigrationTransaction } = await import(${JSON.stringify(RUNNER)});
    const statements = [];
    const ready = ${JSON.stringify(READY_ROW)};
    const client = { async query(t) {
      const isReadiness = t.includes('items_guard_trigger_ready');
      statements.push(isReadiness ? 'READINESS' : t);
      if (${failOnMigrationSql} && t === 'MIGRATION_SQL') {
        throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
      }
      if (isReadiness && ${JSON.stringify(readiness)} === 'ready') return { rows: [ready] };
      if (isReadiness && ${JSON.stringify(readiness)} === 'not_ready') {
        return { rows: [{ ...ready, exports_no_frame_preparation_ready: false, items_capture_take_key_ready: null }] };
      }
      return { rows: [] };
    } };
    let message = '', code;
    try { await applyMigrationTransaction(client, 'MIGRATION_SQL'); } catch (e) { message = e.message; code = e.code; }
    console.log(JSON.stringify({ statements, message, code }));
  `;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(out.stderr);
  return JSON.parse(out.stdout.trim());
}

describe('pilot-apply-teach-training-exports-migration transaction', () => {
  test('issues set local lock_timeout right after BEGIN, before the migration SQL', () => {
    const r = runStub(false, 'none');
    // The stub returns no readiness row, so the run fails after the DDL and rolls back; the
    // order is what is checked.
    expect(r.message).toBe('TEACH_TRAINING_EXPORTS_NOT_READY: readiness');
    expect(r.statements.slice(0, 3)).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL']);
    expect(r.statements[r.statements.length - 1]).toBe('ROLLBACK');
    expect(r.statements).not.toContain('COMMIT');
  });

  test('commits only after readiness passes', () => {
    const r = runStub(false, 'ready');
    expect(r.message).toBe('');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'READINESS', 'COMMIT']);
  });

  test('a failed readiness names every piece that failed (a null counts as failed), rolls back and never commits', () => {
    const r = runStub(false, 'not_ready');
    expect(r.message).toBe('TEACH_TRAINING_EXPORTS_NOT_READY: exports_no_frame_preparation_ready, items_capture_take_key_ready');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'READINESS', 'ROLLBACK']);
  });

  test('a lock timeout rolls back, never commits, and surfaces the error', () => {
    const r = runStub(true, 'ready');
    expect(r.code).toBe('55P03');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'ROLLBACK']);
  });
});
