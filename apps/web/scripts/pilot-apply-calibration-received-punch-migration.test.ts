// Guards the lock_timeout on the calibration-received-punch migration runner: the statement is issued
// first in the transaction (before any DDL), and a lock timeout rolls back and surfaces
// (plan #2350, RP-5; the form of pilot-apply-pathway-catalog-migration.test.ts, #2345).
// The pg client is stubbed; the SQL itself is covered by src/server/pilot/calibrationReceivedPunch.pg.test.ts.
// The module is loaded in a real node subprocess (it is ESM), the way the workflow runs it.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RUNNER = pathToFileURL(path.resolve(__dirname, 'pilot-apply-calibration-received-punch-migration.mjs')).href;

function runStub(failOnMigrationSql: boolean): { statements: string[]; message: string; code?: string } {
  const code = `
    const { applyMigrationTransaction } = await import(${JSON.stringify(RUNNER)});
    const statements = [];
    const client = { async query(t) {
      statements.push(t);
      if (${failOnMigrationSql} && t === 'MIGRATION_SQL') {
        throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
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

describe('pilot-apply-calibration-received-punch-migration lock_timeout', () => {
  test('issues set local lock_timeout right after BEGIN, before the migration SQL', () => {
    const r = runStub(false);
    // The stub does not satisfy readiness, so the run fails after the DDL and rolls back; the
    // order is what is checked.
    expect(r.message).toBe('CALIBRATION_RECEIVED_PUNCH_NOT_READY: readiness');
    expect(r.statements.slice(0, 3)).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL']);
    expect(r.statements[r.statements.length - 1]).toBe('ROLLBACK');
    expect(r.statements).not.toContain('COMMIT');
  });

  test('a lock timeout rolls back, never commits, and surfaces the error', () => {
    const r = runStub(true);
    expect(r.code).toBe('55P03');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'ROLLBACK']);
  });
});
