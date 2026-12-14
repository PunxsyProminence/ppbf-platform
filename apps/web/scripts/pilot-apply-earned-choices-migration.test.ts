// Guards the transaction of the earned-choices migration runner (lane FLOORCARD, FC-2a; App
// Overwatch's GO on PR 2408: "The runner sets set local lock_timeout '10s' right after BEGIN
// (LOCKTO-FIX #2377). A test shows it."): set local lock_timeout = '10s' is the first statement
// after BEGIN (before any DDL), COMMIT comes only after readiness passes, and a lock timeout or a
// failed readiness rolls back and surfaces. The form of
// pilot-apply-athlete-plan-start-id-migration.test.ts. The pg client is stubbed; the SQL itself is
// covered by src/server/pilot/earnedChoicesMigration.pg.test.ts. The module is loaded in a real node
// subprocess (it is ESM), the way the workflow runs it.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RUNNER = pathToFileURL(path.resolve(__dirname, 'pilot-apply-earned-choices-migration.mjs')).href;

type Readiness = 'none' | 'ready' | 'not_ready' | 'partial';

const READY = {
  choices_ready: true,
  item_display_ready: true,
  choices_pkey_ready: true,
  finish_check_ready: true,
  pinned_goal_check_ready: true,
  item_display_pkey_ready: true,
  item_kind_check_ready: true,
  item_key_check_ready: true,
  choices_columns_ready: true,
  item_display_columns_ready: true,
};

function runStub(failOnMigrationSql: boolean, readiness: Readiness): { statements: string[]; message: string; code?: string } {
  const code = `
    const { applyMigrationTransaction } = await import(${JSON.stringify(RUNNER)});
    const statements = [];
    const client = { async query(t) {
      const isReadiness = t.includes('item_kind_check_ready');
      statements.push(isReadiness ? 'READINESS' : t);
      if (${failOnMigrationSql} && t === 'MIGRATION_SQL') {
        throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
      }
      if (isReadiness && ${JSON.stringify(readiness)} === 'ready') {
        return { rows: [${JSON.stringify(READY)}] };
      }
      if (isReadiness && ${JSON.stringify(readiness)} === 'not_ready') {
        return { rows: [{ ...${JSON.stringify(READY)}, finish_check_ready: false }] };
      }
      if (isReadiness && ${JSON.stringify(readiness)} === 'partial') {
        return { rows: [{ choices_ready: true, item_display_ready: true }] };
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

describe('pilot-apply-earned-choices-migration transaction', () => {
  test('issues set local lock_timeout right after BEGIN, before the migration SQL', () => {
    const r = runStub(false, 'none');
    // The stub returns no readiness row, so the run fails after the DDL and rolls back; the
    // order is what is checked.
    expect(r.message).toBe('EARNED_CHOICES_NOT_READY: readiness');
    expect(r.statements.slice(0, 3)).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL']);
    expect(r.statements[r.statements.length - 1]).toBe('ROLLBACK');
    expect(r.statements).not.toContain('COMMIT');
  });

  test('commits only after readiness passes', () => {
    const r = runStub(false, 'ready');
    expect(r.message).toBe('');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'READINESS', 'COMMIT']);
  });

  test('a failed readiness names what failed, rolls back and never commits', () => {
    const r = runStub(false, 'not_ready');
    expect(r.message).toBe('EARNED_CHOICES_NOT_READY: finish_check_ready');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'READINESS', 'ROLLBACK']);
  });

  test('a part the readiness read did not return counts as missing', () => {
    const r = runStub(false, 'partial');
    expect(r.message).toBe(
      'EARNED_CHOICES_NOT_READY: choices_pkey_ready, finish_check_ready, pinned_goal_check_ready, item_display_pkey_ready, '
      + 'item_kind_check_ready, item_key_check_ready, choices_columns_ready, item_display_columns_ready',
    );
    expect(r.statements).not.toContain('COMMIT');
  });

  test('a lock timeout rolls back, never commits, and surfaces the error', () => {
    const r = runStub(true, 'ready');
    expect(r.code).toBe('55P03');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'ROLLBACK']);
  });
});
