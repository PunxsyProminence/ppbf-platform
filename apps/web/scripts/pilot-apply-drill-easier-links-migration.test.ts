// Guards the transaction of the drill-easier-links migration runner (lane EASYLINK-1, PR
// EASYLINK-1a): set local lock_timeout = '10s' is the first statement after BEGIN, before any DDL;
// readiness is read with search_path pinned to pg_catalog, never before; COMMIT comes only after
// readiness passes; a lock timeout or a failed readiness rolls back and surfaces, and a failed
// readiness names what failed. The form of pilot-apply-coach-doctrine-entries-migration.test.ts.
// The pg client is stubbed; the SQL itself and the readiness query against a real catalog are
// covered by src/server/pilot/drillEasierLinks.pg.test.ts. The module is loaded in a real node
// subprocess (it is ESM), the way the workflow runs it.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RUNNER = pathToFileURL(path.resolve(__dirname, 'pilot-apply-drill-easier-links-migration.mjs')).href;

const READY_ROW = {
  table_ready: true,
  columns_ready: true,
  constraints_ready: true,
  constraints_validated: true,
  indexes_ready: true,
  trigger_ready: true,
  guard_ready: true,
};

type Readiness = 'none' | 'ready' | 'not_ready';

function runStub(failOnMigrationSql: boolean, readiness: Readiness): { statements: string[]; message: string; code?: string } {
  const code = `
    const { applyMigrationTransaction } = await import(${JSON.stringify(RUNNER)});
    const statements = [];
    const ready = ${JSON.stringify(READY_ROW)};
    const client = { async query(t) {
      const isReadiness = t.includes('constraints_ready');
      statements.push(isReadiness ? 'READINESS' : t);
      if (${failOnMigrationSql} && t === 'MIGRATION_SQL') {
        throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
      }
      if (isReadiness && ${JSON.stringify(readiness)} === 'ready') return { rows: [ready] };
      if (isReadiness && ${JSON.stringify(readiness)} === 'not_ready') {
        return { rows: [{ ...ready, trigger_ready: false, guard_ready: null }] };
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

describe('pilot-apply-drill-easier-links-migration transaction', () => {
  test('issues set local lock_timeout right after BEGIN, before the migration SQL', () => {
    const r = runStub(false, 'none');
    // No readiness row: the run fails after the DDL and rolls back; the order is what is checked.
    expect(r.message).toBe('DRILL_EASIER_LINKS_NOT_READY:no row');
    expect(r.statements.slice(0, 3)).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL']);
    expect(r.statements[r.statements.length - 1]).toBe('ROLLBACK');
    expect(r.statements).not.toContain('COMMIT');
  });

  test('pins search_path to pg_catalog before the readiness read, and commits only after readiness passes', () => {
    const r = runStub(false, 'ready');
    expect(r.message).toBe('');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'set local search_path to pg_catalog', 'READINESS', 'COMMIT']);
  });

  test('a failed readiness names every piece that failed (a null counts as failed), rolls back and never commits', () => {
    const r = runStub(false, 'not_ready');
    expect(r.message).toBe('DRILL_EASIER_LINKS_NOT_READY:trigger_ready,guard_ready');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'set local search_path to pg_catalog', 'READINESS', 'ROLLBACK']);
  });

  test('a lock timeout rolls back, never commits, and surfaces the error', () => {
    const r = runStub(true, 'ready');
    expect(r.code).toBe('55P03');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'ROLLBACK']);
  });
});
