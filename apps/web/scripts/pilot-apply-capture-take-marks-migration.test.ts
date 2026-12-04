// Guards the transaction of the capture-take-marks migration runner (lane PUNCH-1, PR 1a):
// set local lock_timeout = '10s' is the first statement after BEGIN (before any DDL), COMMIT comes
// only after readiness passes, and a lock timeout or a failed readiness rolls back and surfaces.
// The form of pilot-apply-medical-restriction-issuer-migration.test.ts. The pg client is stubbed;
// the SQL itself is covered by src/server/pilot/captureTakeMarksMigration.pg.test.ts.
// The module is loaded in a real node subprocess (it is ESM), the way the workflow runs it.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RUNNER = pathToFileURL(path.resolve(__dirname, 'pilot-apply-capture-take-marks-migration.mjs')).href;

const READY_ROW = {
  capture_tables_ready: true,
  boxer_groups_columns_ready: true,
  boxer_groups_keys_ready: true,
  boxer_groups_links_ready: true,
  take_columns_ready: true,
  take_checks_ready: true,
  take_foreign_keys_ready: true,
  take_indexes_ready: true,
  camera_angle_ready: true,
  frame_size_ready: true,
  camera_height_ready: true,
  sync_cue_ready: true,
};

type Readiness = 'none' | 'ready' | 'not_ready';

function runStub(failOnMigrationSql: boolean, readiness: Readiness): { statements: string[]; message: string; code?: string } {
  const code = `
    const { applyMigrationTransaction } = await import(${JSON.stringify(RUNNER)});
    const statements = [];
    const ready = ${JSON.stringify(READY_ROW)};
    const client = { async query(t) {
      const isReadiness = t.includes('sync_cue_ready');
      statements.push(isReadiness ? 'READINESS' : t);
      if (${failOnMigrationSql} && t === 'MIGRATION_SQL') {
        throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
      }
      if (isReadiness && ${JSON.stringify(readiness)} === 'ready') return { rows: [ready] };
      if (isReadiness && ${JSON.stringify(readiness)} === 'not_ready') {
        return { rows: [{ ...ready, take_foreign_keys_ready: false, camera_angle_ready: null }] };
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

describe('pilot-apply-capture-take-marks-migration transaction', () => {
  test('issues set local lock_timeout right after BEGIN, before the migration SQL', () => {
    const r = runStub(false, 'none');
    // The stub returns no readiness row, so the run fails after the DDL and rolls back; the
    // order is what is checked.
    expect(r.message).toBe('CAPTURE_TAKE_MARKS_NOT_READY: readiness');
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
    expect(r.message).toBe('CAPTURE_TAKE_MARKS_NOT_READY: take_foreign_keys_ready, camera_angle_ready');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'READINESS', 'ROLLBACK']);
  });

  test('a lock timeout rolls back, never commits, and surfaces the error', () => {
    const r = runStub(true, 'ready');
    expect(r.code).toBe('55P03');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'ROLLBACK']);
  });
});
