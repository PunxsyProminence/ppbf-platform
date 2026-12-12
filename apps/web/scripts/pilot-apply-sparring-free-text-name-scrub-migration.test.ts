// Guards the transaction of the sparring free-text name scrub migration runner (lane PURGE-1 PR b):
// set local lock_timeout = '10s' is the first statement after BEGIN (before any DDL), the
// search_path is pinned to pg_catalog before the readiness read, COMMIT comes only after readiness
// passes, and a lock timeout or a failed readiness rolls back and surfaces. The form of the cohort sign-offs runner test and
// pilot-apply-athlete-plan-start-id-migration.test.ts. The pg client is stubbed; the SQL itself is
// covered by src/server/pilot/sparringFreeTextNameScrub.pg.test.ts. The module is loaded in a real node
// subprocess (it is ESM), the way the workflow runs it.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RUNNER = pathToFileURL(path.resolve(__dirname, 'pilot-apply-sparring-free-text-name-scrub-migration.mjs')).href;

type Readiness = 'none' | 'ready' | 'not_ready';

const READY_ROW = {
  exposure_trigger_ready: true, exposure_guard_ready: true, incident_trigger_ready: true, incident_guard_ready: true,
};

function runStub(failOnMigrationSql: boolean, readiness: Readiness): { statements: string[]; message: string; code?: string } {
  const code = `
    const { applyMigrationTransaction } = await import(${JSON.stringify(RUNNER)});
    const statements = [];
    const client = { async query(t) {
      const isReadiness = t.includes('incident_guard_ready');
      statements.push(isReadiness ? 'READINESS' : t);
      if (${failOnMigrationSql} && t === 'MIGRATION_SQL') {
        throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
      }
      if (isReadiness && ${JSON.stringify(readiness)} === 'ready') {
        return { rows: [${JSON.stringify(READY_ROW)}] };
      }
      if (isReadiness && ${JSON.stringify(readiness)} === 'not_ready') {
        return { rows: [{ ...${JSON.stringify(READY_ROW)}, incident_guard_ready: false }] };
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

const PIN = 'set local search_path to pg_catalog';

const ORDER = pathToFileURL(path.resolve(__dirname, 'migration-apply-order.mjs')).href;

describe('where the migration sits in the `all` chain', () => {
  test('it runs after sparring-incidents and sparring-exposure-void-reason-scrub, whose guards it replaces', () => {
    // Each of those migrations `create or replace`s a guard this one replaces:
    // applied after them, this one's admissions stand; applied before, the
    // older guards would win and the purge would refuse
    // (SPARRING_NAME_SCRUB_NOT_READY). The order is read from the workflow's
    // `all` list, the one true order (migration-apply-order.mjs).
    const code = `
      const { migrationApplySlugs } = await import(${JSON.stringify(ORDER)});
      console.log(JSON.stringify(migrationApplySlugs()));
    `;
    const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
    if (out.status !== 0) throw new Error(out.stderr);
    const slugs = JSON.parse(out.stdout.trim()) as string[];
    const at = (slug: string) => slugs.indexOf(slug);
    for (const earlier of ['sparring-incidents', 'sparring-exposure-void', 'sparring-exposure-void-reason-scrub']) {
      expect(at(earlier)).toBeGreaterThanOrEqual(0);
      expect(at('sparring-free-text-name-scrub')).toBeGreaterThan(at(earlier));
    }
  });
});

describe('pilot-apply-sparring-free-text-name-scrub-migration transaction', () => {
  test('issues set local lock_timeout right after BEGIN, before the migration SQL', () => {
    const r = runStub(false, 'none');
    // The stub returns no readiness row, so the run fails after the DDL and rolls back; the
    // order is what is checked.
    expect(r.message).toBe('SPARRING_FREE_TEXT_NAME_SCRUB_NOT_READY: no row');
    expect(r.statements.slice(0, 3)).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL']);
    expect(r.statements[r.statements.length - 1]).toBe('ROLLBACK');
    expect(r.statements).not.toContain('COMMIT');
  });

  test('pins the search_path before the readiness read, and commits only after readiness passes', () => {
    const r = runStub(false, 'ready');
    expect(r.message).toBe('');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', PIN, 'READINESS', 'COMMIT']);
  });

  test('a failed readiness names what failed, rolls back and never commits', () => {
    const r = runStub(false, 'not_ready');
    expect(r.message).toBe('SPARRING_FREE_TEXT_NAME_SCRUB_NOT_READY: incident_guard_ready');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', PIN, 'READINESS', 'ROLLBACK']);
  });

  test('a lock timeout rolls back, never commits, and surfaces the error', () => {
    const r = runStub(true, 'ready');
    expect(r.code).toBe('55P03');
    expect(r.statements).toEqual(['BEGIN', "set local lock_timeout = '10s'", 'MIGRATION_SQL', 'ROLLBACK']);
  });
});
