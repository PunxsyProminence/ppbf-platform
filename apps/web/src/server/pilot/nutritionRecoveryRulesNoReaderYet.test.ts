/**
 * WHO MAY NAME THE NUTRI-2 RULE-SETTINGS TABLES. This file is what makes privacyTiers.ts's entries for
 * pilot.nutrition_recovery_gym_rule_settings and pilot.nutrition_recovery_athlete_rule_settings a true claim rather than a hope.
 *
 * NUTRI-2 N2-2a (docs/current/NUTRI2_PLAN.md section 5) created the two tables with no reader. NUTRI-2 N2-6b part 2 gives them their one reader and
 * writer, nutritionRecoverySettings.ts, and this guard holds that line: only that module (and the migration, runner, suites and the registry, and the
 * alerts' files that point a foreign key at them) may name them. The module itself may be imported only by its one coach route and its own tests.
 * Any other file that names a table fails here: a route, an export, a research or SHADOW job, a board or wall query, a readiness or hold module, a
 * parent read, or another migration (a view, a join). The rules module (N2-8b) must read settings through the module, not the tables. Not caught:
 * a table name assembled at run time.
 */

import fs from 'node:fs';
import path from 'node:path';

import { FIELD_TIERS } from './privacyTiers';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const SCANNED_ROOTS = ['apps', 'packages', 'scripts', 'infra', '.github'];
const SKIPPED_DIRS = new Set(['node_modules', '.next', 'coverage', 'dist', 'build', 'out', 'test-results', 'playwright-report']);
const SOURCE = /\.(?:[cm]?[jt]sx?|sql|ps1|py|sh|ya?ml)$/;
const TABLE = /nutrition_recovery_(?:gym|athlete)_rule_settings\b/;

/**
 * Files that name the tables only because a foreign key points at them: the alerts' migration, runner and suite (NUTRI-2 N2-2b).
 * They read nothing. Kept apart from MAY_NAME_THE_TABLES so that list is exactly the files that read or write a setting.
 * N2-8b and later work must keep these three here, not move them.
 */
export const MAY_NAME_THE_TABLES_BY_FOREIGN_KEY = new Set([
  'infra/azure/pilot_slice_postgres_nutrition_recovery_alerts_migration.sql',
  'apps/web/scripts/pilot-apply-nutrition-recovery-alerts-migration.mjs',
  'apps/web/src/server/pilot/nutritionRecoveryAlerts.pg.test.ts',
]);

/** The migration's own files, this guard, the registry and the privacy suites: they name the tables and read nothing. */
const MIGRATION_SIDE_FILES = [
  'infra/azure/pilot_slice_postgres_nutrition_recovery_rules_migration.sql',
  'apps/web/scripts/pilot-apply-nutrition-recovery-rules-migration.mjs',
  'apps/web/src/server/pilot/nutritionRecoveryRules.pg.test.ts',
  'apps/web/src/server/pilot/nutritionRecoveryRulesNoReaderYet.test.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/src/server/pilot/privacyTiers.test.ts',
  'apps/web/src/server/pilot/profileIdentity.privacy.test.ts',
];

/** The only files that may read or write a setting: the one module, and the real-database suite that drives it through its route. */
export const MAY_NAME_THE_TABLES = new Set([
  // N2-8a part 2b: the rules loader's suite seeds gym and athlete rule settings to prove what is read.
  'apps/web/src/server/pilot/nutritionRecoveryRulesLoader.pg.test.ts',
  ...MIGRATION_SIDE_FILES,
  'apps/web/src/server/pilot/nutritionRecoverySettings.ts',
  'apps/web/src/server/pilot/nutritionRecoverySettingsRoutes.pg.test.ts',
]);

/** The only files that may import nutritionRecoverySettings.ts (NUTRI-2 N2-6b part 2): the one gated coach route and the module's own unit test. N2-8b widens it on purpose. */
export const MAY_IMPORT_THE_SETTINGS_MODULE = new Set([
  // Names the module's path as a string in its list of files that may name the batch readers; imports nothing from it.
  'apps/web/src/server/pilot/nutritionRecoveryBatchReaders.convention.test.ts',
  // N2-8a part 2b: the rules loader reads the effective settings through readEffectiveSettingsForRules.
  'apps/web/src/server/pilot/nutritionRecoveryRules.ts',
  'apps/web/app/api/pilot/coach/nutrition-recovery-rules/route.ts',
  'apps/web/src/server/pilot/nutritionRecoverySettings.test.ts',
  // Names the module's path as a string in its own importer list; imports nothing from it.
  'apps/web/src/server/pilot/nutritionTargetsNoReaderYet.test.ts',
]);
// Any quote style, an optional source extension: relative, the @/ alias, require, jest.mock, import().
const MODULE_IMPORT = /['"`][^'"`\n]*\/nutritionRecoverySettings(?:\.[cm]?[jt]sx?)?['"`]/;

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

describe('the NUTRI-2 rule-settings tables have only the reader the registry names', () => {
  const files = SCANNED_ROOTS
    .map((root) => path.join(REPO_ROOT, root))
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => sourceFiles(dir))
    .map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/'));

  it('are named only by their migration files, the registry, the alerts\' foreign keys and nutritionRecoverySettings.ts', () => {
    const naming = files.filter((file) => TABLE.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(naming.filter((file) => !MAY_NAME_THE_TABLES.has(file) && !MAY_NAME_THE_TABLES_BY_FOREIGN_KEY.has(file))).toEqual([]);
    // Every listed file exists and names a table, so the list cannot go stale and widen silently.
    expect([...MAY_NAME_THE_TABLES, ...MAY_NAME_THE_TABLES_BY_FOREIGN_KEY].filter((file) => !naming.includes(file))).toEqual([]);
    // No route, board, export or job names a table: they reach the settings only through the module.
    expect(naming.filter((file) => file.startsWith('apps/web/app/'))).toEqual([]);
  });

  it('the module is imported only by the one coach route and its own unit test', () => {
    const importing = files
      .filter((file) => file !== 'apps/web/src/server/pilot/nutritionRecoveryRulesNoReaderYet.test.ts')
      .filter((file) => MODULE_IMPORT.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(importing.filter((file) => !MAY_IMPORT_THE_SETTINGS_MODULE.has(file))).toEqual([]);
    expect([...MAY_IMPORT_THE_SETTINGS_MODULE].filter((file) => !importing.includes(file))).toEqual([]);
  });

  it('the privacy registry rests on the right guard and names the real gate', () => {
    const entries = Object.entries(FIELD_TIERS).filter(([field]) => (
      field.startsWith('nutrition_recovery_gym_rule_settings.') || field.startsWith('nutrition_recovery_athlete_rule_settings.')
    ));
    const fields = ['drafts_hold', 'enabled', 'min_days', 'reason', 'rule_key', 'source_key', 'threshold'];
    expect(entries.map(([field]) => field).sort()).toEqual([
      ...fields.map((field) => `nutrition_recovery_athlete_rule_settings.${field}`),
      ...fields.map((field) => `nutrition_recovery_gym_rule_settings.${field}`),
    ].sort());
    for (const [field, entry] of entries) {
      expect({ field, tier: entry.tier }).toEqual({ field, tier: field.startsWith('nutrition_recovery_gym_') ? 'organization' : 'athlete_record' });
      // The claim is no longer "nothing reads it": it names the one module, its gate, and this guard.
      const gate = field.startsWith('nutrition_recovery_gym_') ? 'nutritionRecoverySettings.ts#assertGymRole' : 'athleteNutritionTargets.ts#assertTargetAccess';
      expect({ field, enforcedBy: entry.enforcedBy })
        .toEqual({ field, enforcedBy: ['nutritionRecoveryRulesNoReaderYet.test.ts#MAY_NAME_THE_TABLES', gate] });
      expect({ field, saysUnread: (entry.note ?? '').includes('NO CODE READS IT YET') }).toEqual({ field, saysUnread: false });
      expect({ field, namesModule: (entry.note ?? '').includes('nutritionRecoverySettings.ts') }).toEqual({ field, namesModule: true });
    }
  });
});
