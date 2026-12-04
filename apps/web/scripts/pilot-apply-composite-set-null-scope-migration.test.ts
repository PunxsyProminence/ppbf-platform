// Guards the transaction of the composite-set-null-scope migration runner (lane CAPDEL; plan
// docs/current/CAPDEL_PLAN.md, App Overwatch's GO on PR #2438, comment 7420963897): set local
// lock_timeout = '10s' is the first statement after BEGIN and set local statement_timeout = '30s' the
// second (both before any DDL), COMMIT comes only after
// readiness passes, and a lock timeout or a failed readiness rolls back and surfaces. The form of
// pilot-apply-earned-choices-migration.test.ts. The pg client is stubbed; the SQL itself is covered by
// src/server/pilot/compositeSetNullScopeMigration.pg.test.ts. The module is loaded in a real node
// subprocess (it is ESM), the way the workflow runs it.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RUNNER = pathToFileURL(path.resolve(__dirname, 'pilot-apply-composite-set-null-scope-migration.mjs')).href;

const KEYS = [
  'video_recording_session',
  'video_capture_take',
  'execution_decision',
  'execution_session_run',
  'recognition_standard',
  'calibration_counter',
  'calibration_defends',
];
const PARTS = KEYS.flatMap((key) => [`${key}_scoped`, `${key}_columns`]);
const READY = Object.fromEntries(PARTS.map((part) => [part, true]));

type Readiness = 'none' | 'ready' | 'not_ready' | 'partial';

function runStub(failOnMigrationSql: boolean, readiness: Readiness): { statements: string[]; message: string; code?: string; keys: string[] } {
  const code = `
    const { applyMigrationTransaction, SCOPED_KEYS } = await import(${JSON.stringify(RUNNER)});
    const statements = [];
    const client = { async query(t) {
      const isReadiness = t.includes('calibration_defends_scoped');
      statements.push(isReadiness ? 'READINESS' : t);
      if (${failOnMigrationSql} && t === 'MIGRATION_SQL') {
        throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
      }
      if (isReadiness && ${JSON.stringify(readiness)} === 'ready') {
        return { rows: [${JSON.stringify(READY)}] };
      }
      if (isReadiness && ${JSON.stringify(readiness)} === 'not_ready') {
        return { rows: [{ ...${JSON.stringify(READY)}, video_capture_take_scoped: false }] };
      }
      if (isReadiness && ${JSON.stringify(readiness)} === 'partial') {
        return { rows: [{ video_recording_session_scoped: true, video_recording_session_columns: true }] };
      }
      return { rows: [] };
    } };
    let message = '', code;
    try { await applyMigrationTransaction(client, 'MIGRATION_SQL'); } catch (e) { message = e.message; code = e.code; }
    console.log(JSON.stringify({ statements, message, code, keys: Object.keys(SCOPED_KEYS) }));
  `;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(out.stderr);
  return JSON.parse(out.stdout.trim());
}

describe('pilot-apply-composite-set-null-scope-migration transaction', () => {
  test('names the seven keys of the plan, in its order', () => {
    expect(runStub(false, 'ready').keys).toEqual(KEYS);
  });

  test('issues set local lock_timeout right after BEGIN, then statement_timeout, before the migration SQL', () => {
    const r = runStub(false, 'none');
    // The stub returns no readiness row, so the run fails after the DDL and rolls back; the
    // order is what is checked.
    expect(r.message).toBe('COMPOSITE_SET_NULL_SCOPE_NOT_READY: readiness');
    expect(r.statements.slice(0, 4)).toEqual(['BEGIN', "set local lock_timeout = '10s'", "set local statement_timeout = '30s'", 'MIGRATION_SQL']);
    expect(r.statements[r.statements.length - 1]).toBe('ROLLBACK');
    expect(r.statements).not.toContain('COMMIT');
  });

  test('commits only after readiness passes', () => {
    const r = runStub(false, 'ready');
    expect(r.message).toBe('');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", "set local statement_timeout = '30s'", 'MIGRATION_SQL', 'READINESS', 'COMMIT']);
  });

  test('a failed readiness names what failed, rolls back and never commits', () => {
    const r = runStub(false, 'not_ready');
    expect(r.message).toBe('COMPOSITE_SET_NULL_SCOPE_NOT_READY: video_capture_take_scoped');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", "set local statement_timeout = '30s'", 'MIGRATION_SQL', 'READINESS', 'ROLLBACK']);
  });

  test('a part the readiness read did not return counts as missing', () => {
    const r = runStub(false, 'partial');
    expect(r.message).toBe(`COMPOSITE_SET_NULL_SCOPE_NOT_READY: ${PARTS.slice(2).join(', ')}`);
    expect(r.statements).not.toContain('COMMIT');
  });

  test('a lock timeout rolls back, never commits, and surfaces the error', () => {
    const r = runStub(true, 'ready');
    expect(r.code).toBe('55P03');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", "set local statement_timeout = '30s'", 'MIGRATION_SQL', 'ROLLBACK']);
  });
});
