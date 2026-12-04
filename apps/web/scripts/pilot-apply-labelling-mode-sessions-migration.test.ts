// Guards the transaction of the labelling-mode-sessions migration runner (lane PUNCH-1, PR 4a-m):
// set local lock_timeout = '10s' is the first statement after BEGIN, before any DDL (OVERWATCH
// 7411334502), IntervalStyle is pinned before readiness prints the hour check, COMMIT comes only after both readiness checks pass, and a lock timeout, a failed
// readiness or a failed behaviour probe rolls back and surfaces. The form of
// pilot-apply-capture-take-marks-migration.test.ts. The pg client is stubbed; the SQL itself is
// covered by src/server/pilot/labellingModeSessionsMigration.pg.test.ts.
// The module is loaded in a real node subprocess (it is ESM), the way the workflow runs it.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RUNNER = pathToFileURL(path.resolve(__dirname, 'pilot-apply-labelling-mode-sessions-migration.mjs')).href;

const READY_ROW = {
  mode_column_ready: true,
  method_check_ready: true,
  pair_check_ready: true,
  hour_check_ready: true,
  token_key_check_ready: true,
  one_labeller_per_mode_ready: true,
};

type Readiness = 'none' | 'ready' | 'not_ready';
type Probe = 'passes' | 'refuses' | 'cannot_evaluate';

function runStub(
  failOnMigrationSql: boolean,
  readiness: Readiness,
  probe: Probe = 'passes',
): { statements: string[]; message: string; code?: string } {
  const code = `
    const { applyMigrationTransaction } = await import(${JSON.stringify(RUNNER)});
    const statements = [];
    const ready = ${JSON.stringify(READY_ROW)};
    const client = { async query(t) {
      const isReadiness = t.includes('one_labeller_per_mode_ready');
      const isProbe = t.includes('labelling_mode_sessions_probe');
      statements.push(isReadiness ? 'READINESS' : isProbe ? 'PROBE' : t);
      if (isProbe && ${JSON.stringify(probe)} === 'refuses') {
        throw new Error('LABELLING_MODE_SESSIONS_NOT_READY:no check refuses a labelling session of 61 minutes');
      }
      if (isProbe && ${JSON.stringify(probe)} === 'cannot_evaluate') {
        throw new Error('column "station_id" does not exist');
      }
      if (${failOnMigrationSql} && t === 'MIGRATION_SQL') {
        throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
      }
      if (isReadiness && ${JSON.stringify(readiness)} === 'ready') return { rows: [ready] };
      if (isReadiness && ${JSON.stringify(readiness)} === 'not_ready') {
        return { rows: [{ ...ready, pair_check_ready: false, one_labeller_per_mode_ready: null }] };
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

describe('pilot-apply-labelling-mode-sessions-migration transaction', () => {
  test('issues set local lock_timeout right after BEGIN, then pins IntervalStyle, before the migration SQL', () => {
    const r = runStub(false, 'none');
    // The stub returns no readiness row, so the run fails after the DDL and rolls back; the
    // order is what is checked.
    expect(r.message).toBe('LABELLING_MODE_SESSIONS_NOT_READY: readiness');
    expect(r.statements.slice(0, 4)).toEqual(['BEGIN', "set local lock_timeout = '10s'", "set local intervalstyle = 'postgres'", 'MIGRATION_SQL']);
    expect(r.statements[r.statements.length - 1]).toBe('ROLLBACK');
    expect(r.statements).not.toContain('COMMIT');
  });

  test('commits only after readiness and the behaviour probe both pass', () => {
    const r = runStub(false, 'ready');
    expect(r.message).toBe('');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", "set local intervalstyle = 'postgres'", 'MIGRATION_SQL', 'READINESS', 'PROBE', 'COMMIT']);
  });

  test('a probe that finds a rule missing rolls back and never commits', () => {
    const r = runStub(false, 'ready', 'refuses');
    expect(r.message).toBe('LABELLING_MODE_SESSIONS_NOT_READY:no check refuses a labelling session of 61 minutes');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", "set local intervalstyle = 'postgres'", 'MIGRATION_SQL', 'READINESS', 'PROBE', 'ROLLBACK']);
  });

  test('a check the probe cannot evaluate is reported as not ready, rolls back and never commits', () => {
    const r = runStub(false, 'ready', 'cannot_evaluate');
    expect(r.message).toBe('LABELLING_MODE_SESSIONS_NOT_READY:a check could not be evaluated: column "station_id" does not exist');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", "set local intervalstyle = 'postgres'", 'MIGRATION_SQL', 'READINESS', 'PROBE', 'ROLLBACK']);
  });

  test('a failed readiness names every piece that failed (a null counts as failed), rolls back and never commits', () => {
    const r = runStub(false, 'not_ready');
    expect(r.message).toBe('LABELLING_MODE_SESSIONS_NOT_READY: pair_check_ready, one_labeller_per_mode_ready');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", "set local intervalstyle = 'postgres'", 'MIGRATION_SQL', 'READINESS', 'ROLLBACK']);
  });

  test('a lock timeout rolls back, never commits, and surfaces the error', () => {
    const r = runStub(true, 'ready');
    expect(r.code).toBe('55P03');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", "set local intervalstyle = 'postgres'", 'MIGRATION_SQL', 'ROLLBACK']);
  });
});
