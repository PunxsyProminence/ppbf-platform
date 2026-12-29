// Guards the transaction of the one gym login purge migration runner: the lock timeout comes first,
// the search_path is pinned before the readiness read, COMMIT comes only after readiness passes, and
// a failure rolls back and surfaces. The pg client is a stub; the SQL is covered by
// src/server/pilot/oneGymLoginPurge.pg.test.ts. The module is ESM, so it is loaded in a real node
// subprocess, the way the workflow runs it.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RUNNER = pathToFileURL(path.resolve(__dirname, 'pilot-apply-one-gym-login-purge-migration.mjs')).href;

function runStub(readiness: Record<string, boolean> | null, failOnSql = false): { statements: string[]; message: string } {
  const code = `
    const { applyMigrationTransaction, READINESS_QUERY } = await import(${JSON.stringify(RUNNER)});
    const statements = [];
    const client = { async query(text) {
      statements.push(text === READINESS_QUERY ? 'READINESS' : text);
      if (${failOnSql} && text === 'MIGRATION_SQL') throw new Error('canceling statement due to lock timeout');
      return { rows: text === READINESS_QUERY && ${JSON.stringify(readiness)} ? [${JSON.stringify(readiness)}] : [] };
    } };
    let message = '';
    try { await applyMigrationTransaction(client, 'MIGRATION_SQL'); } catch (error) { message = error.message; }
    console.log(JSON.stringify({ statements, message }));
  `;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(out.stderr);
  return JSON.parse(out.stdout.trim());
}

const UNTIL_READINESS = ['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'set local search_path to pg_catalog', 'READINESS'];

test('commits only after readiness passes', () => {
  expect(runStub({ family_goals_guard_ready: true })).toEqual({ statements: [...UNTIL_READINESS, 'COMMIT'], message: '' });
});

test('a failed or empty readiness names what failed and rolls back', () => {
  expect(runStub({ family_goals_guard_ready: false, family_goals_trigger_ready: true })).toEqual({
    statements: [...UNTIL_READINESS, 'ROLLBACK'], message: 'ONE_GYM_LOGIN_PURGE_NOT_READY: family_goals_guard_ready',
  });
  expect(runStub(null)).toEqual({ statements: [...UNTIL_READINESS, 'ROLLBACK'], message: 'ONE_GYM_LOGIN_PURGE_NOT_READY: no row' });
});

test('a lock timeout rolls back and surfaces', () => {
  expect(runStub(null, true)).toEqual({
    statements: [...UNTIL_READINESS.slice(0, 3), 'ROLLBACK'], message: 'canceling statement due to lock timeout',
  });
});
