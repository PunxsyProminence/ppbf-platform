/**
 * WHO MAY NAME pilot.athlete_session_logs, AND WHO MAY IMPORT ITS MODULE. This file is what makes
 * privacyTiers.ts's athlete_record entry for the table a true claim rather than a hope.
 *
 * NUTRI-1 PR 3 (docs/current/NUTRI1_PLAN.md, section 5) created the table with no reader, and this
 * guard said so. PR 4 widened the list on purpose, in review: the one module that reads and writes
 * the table (athleteSessionLogs.ts) and its real-database suite now name it too, and the registry
 * entry names the real gates. Only two routes may import the module, each gated before it calls
 * it: the athlete's own /api/pilot/athlete/session-log and the staff read
 * /api/pilot/coach/athlete-session-logs. A route, an export, a research or SHADOW job, a board or
 * wall query, a readiness, hold or formula module (plan section 7), a parent read, or another
 * migration (a view, a join) that names the table or imports the module fails here. The file
 * keeps its PR 3 name so the registry reference stays stable. Not caught: a table name assembled
 * at run time.
 */

import fs from 'node:fs';
import path from 'node:path';

import { FIELD_TIERS } from './privacyTiers';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const SCANNED_ROOTS = ['apps', 'packages', 'scripts', 'infra', '.github'];
const SKIPPED_DIRS = new Set(['node_modules', '.next', 'coverage', 'dist', 'build', 'out', 'test-results', 'playwright-report']);
const SOURCE = /\.(?:[cm]?[jt]sx?|sql|ps1|py|sh|ya?ml)$/;
const TABLE = /athlete_session_logs\b/;

/** The list as this guard was first written (NUTRI-1 PR 3, no reader). Widening it must also change the claim. */
const AS_WRITTEN = 7;

/** The only files that may name the table. */
export const MAY_NAME_THE_TABLE = new Set([
  // N2-8a part 2b: the rules loader reads session_quality and the time only (the after-training words never), for the band rule.
  'apps/web/src/server/pilot/nutritionRecoveryRules.ts',
  'apps/web/src/server/pilot/nutritionRecoveryRulesLoader.pg.test.ts',
  'infra/azure/pilot_slice_postgres_athlete_session_logs_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-session-logs-migration.mjs',
  'apps/web/src/server/pilot/athleteSessionLogs.pg.test.ts',
  'apps/web/src/server/pilot/athleteSessionLogsNoReaderYet.test.ts',
  // NUTRI-1 PR 4: the one reader and writer, and its real-database suite.
  'apps/web/src/server/pilot/athleteSessionLogs.ts',
  'apps/web/src/server/pilot/athleteSessionLogRoutes.pg.test.ts',
  // NUTRI-1 PR 11b: the parent read's real-database suite seeds logs directly.
  'apps/web/src/server/pilot/athleteRecoveryParentRead.pg.test.ts',
  // NUTRI-2 N2-1: its suite checks the migration alters no NUTRI-1 table, so it names this one.
  'apps/web/src/server/pilot/athleteNutritionTargets.pg.test.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/src/server/pilot/privacyTiers.test.ts',
  'apps/web/src/server/pilot/profileIdentity.privacy.test.ts',
]);

/** The only files that may import athleteSessionLogs.ts (NUTRI-1 PR 4): the two gated routes and the module's own tests. */
export const MAY_IMPORT_THE_MODULE = new Set([
  'apps/web/app/api/pilot/athlete/session-log/route.ts',
  'apps/web/app/api/pilot/coach/athlete-session-logs/route.ts',
  // NUTRI-1 PR 11b (OD-2026-12-16-005 ruling 2): the parent's narrow reader keeps four keys, youth only, from the floor day.
  'apps/web/src/server/pilot/youthRecoveryRead.ts',
  'apps/web/src/server/pilot/athleteSessionLogs.test.ts',
  'apps/web/src/server/pilot/athleteSessionLogRoutes.pg.test.ts',
]);
// Any quote style, an optional source extension: relative, the @/ alias, require, jest.mock, import().
const MODULE_IMPORT = /['"`][^'"`\n]*\/athleteSessionLogs(?:\.[cm]?[jt]sx?)?['"`]/;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) sourceFiles(path.join(dir, entry.name), out);
    } else if (SOURCE.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

describe('pilot.athlete_session_logs is read only through its gated module', () => {
  const files = SCANNED_ROOTS
    .map((root) => path.join(REPO_ROOT, root))
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => sourceFiles(dir))
    .map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/'));

  it('is named only by its migration, runner, suites and the privacy registry', () => {
    const naming = files.filter((file) => TABLE.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(naming.filter((file) => !MAY_NAME_THE_TABLE.has(file))).toEqual([]);
    // Every listed file exists and names it, so the list cannot go stale and widen silently.
    expect([...MAY_NAME_THE_TABLE].filter((file) => !naming.includes(file))).toEqual([]);
  });

  it('its module is imported only by the two gated routes and the tests', () => {
    // This file names the module's path in its own lists; it imports nothing from it.
    const importing = files
      .filter((file) => file !== 'apps/web/src/server/pilot/athleteSessionLogsNoReaderYet.test.ts')
      .filter((file) => MODULE_IMPORT.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(importing.filter((file) => !MAY_IMPORT_THE_MODULE.has(file))).toEqual([]);
    expect([...MAY_IMPORT_THE_MODULE].filter((file) => !importing.includes(file))).toEqual([]);
  });

  it('the privacy registry rests on this guard exactly while the list is as written', () => {
    // When a reader is added (plan PR 4), MAY_NAME_THE_TABLE grows. Then the registry must stop
    // saying nothing reads the table and name the reader's own gate, or this fails.
    const entries = Object.entries(FIELD_TIERS).filter(([field]) => field.startsWith('athlete_session_logs.'));
    expect(entries.map(([field]) => field).sort()).toEqual([
      'athlete_session_logs.first_technical_failure',
      'athlete_session_logs.next_training_adjustment',
      'athlete_session_logs.session_quality',
    ]);
    for (const [field, entry] of entries) {
      expect({ field, tier: entry.tier }).toEqual({ field, tier: 'athlete_record' });
      if (MAY_NAME_THE_TABLE.size === AS_WRITTEN) {
        expect({ field, enforcedBy: entry.enforcedBy })
          .toEqual({ field, enforcedBy: ['athleteSessionLogsNoReaderYet.test.ts#MAY_NAME_THE_TABLE'] });
      } else {
        expect({ field, saysUnread: (entry.note ?? '').includes('NO CODE READS IT YET') })
          .toEqual({ field, saysUnread: false });
        expect({ field, onlyThisGuard: entry.enforcedBy.length === 1 }).toEqual({ field, onlyThisGuard: false });
      }
    }
  });
});
