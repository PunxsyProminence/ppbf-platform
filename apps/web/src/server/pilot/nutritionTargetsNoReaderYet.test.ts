/**
 * WHO MAY NAME THE NUTRI-2 TARGET TABLES. This file is what makes privacyTiers.ts's athlete_record entries for
 * pilot.athlete_nutrition_targets, pilot.athlete_meal_plans and pilot.athlete_sleep_targets a true claim rather than a hope.
 *
 * NUTRI-2 N2-1 (docs/current/NUTRI2_PLAN.md section 5) created the three tables with no reader. NUTRI-2 N2-6a gave the targets and meal-plan
 * tables their one reader and writer, athleteNutritionTargets.ts, and N2-6b gives the sleep-target table the same module. This guard holds that
 * line for all three: only that module (and the migration, runner, suites and the registry) may name them.
 * Any other file that names a table fails here: a route, an export, a research or SHADOW job, a board or wall query, a readiness or hold
 * module, a parent read, or another migration (a view, a join). Not caught: a table name assembled at run time.
 */

import fs from 'node:fs';
import path from 'node:path';

import { FIELD_TIERS } from './privacyTiers';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const SCANNED_ROOTS = ['apps', 'packages', 'scripts', 'infra', '.github'];
const SKIPPED_DIRS = new Set(['node_modules', '.next', 'coverage', 'dist', 'build', 'out', 'test-results', 'playwright-report']);
const SOURCE = /\.(?:[cm]?[jt]sx?|sql|ps1|py|sh|ya?ml)$/;
const TARGET_PLAN_AND_SLEEP_TABLES = /athlete_(?:nutrition_targets|meal_plans|sleep_targets)\b/;

/** The migration's own files, this guard, the registry and the privacy suites: they name the tables and read nothing. */
const MIGRATION_SIDE_FILES = [
  'infra/azure/pilot_slice_postgres_athlete_nutrition_targets_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-nutrition-targets-migration.mjs',
  'apps/web/src/server/pilot/athleteNutritionTargets.pg.test.ts',
  'apps/web/src/server/pilot/nutritionTargetsNoReaderYet.test.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/src/server/pilot/privacyTiers.test.ts',
  'apps/web/src/server/pilot/profileIdentity.privacy.test.ts',
];

/** The only files that may name the nutrition-target, meal-plan and sleep-target tables: the migration's own files, the registry, and the one module. */
export const MAY_NAME_THE_TARGET_AND_PLAN_TABLES = new Set([
  // N2-8a part 2b: the rules loader's suite seeds targets and sleep bands.
  'apps/web/src/server/pilot/nutritionRecoveryRulesLoader.pg.test.ts',
  ...MIGRATION_SIDE_FILES,
  'apps/web/src/server/pilot/athleteNutritionTargets.ts',
  'apps/web/src/server/pilot/athleteNutritionTargetRoutes.pg.test.ts',
  // NUTRI-2 N2-11a: the athlete's own plan read (seeds and reads the three tables).
  'apps/web/src/server/pilot/athleteNutritionPlanRoute.pg.test.ts',
]);

/** The only files that may import athleteNutritionTargets.ts (NUTRI-2 N2-6a): the one gated coach route, the module's own unit test and the role-check guard that names its path. N2-8a and N2-10 widen it on purpose. */
export const MAY_IMPORT_THE_TARGETS_MODULE = new Set([
  // Names the module's path as a string in its list of files that may name the batch readers; imports nothing from it.
  'apps/web/src/server/pilot/nutritionRecoveryBatchReaders.convention.test.ts',
  // N2-8a part 2b: the rules loader reads the targets through readRuleTargetFacts.
  'apps/web/src/server/pilot/nutritionRecoveryRules.ts',
  'apps/web/app/api/pilot/coach/athlete-nutrition-targets/route.ts',
  // Names the module's path as a string (the guard that pins readOwnNutritionPlan to its route); imports nothing from it.
  'apps/web/src/server/pilot/athleteOwnNutritionPlan.convention.test.ts',
  // NUTRI-2 N2-11a: the athlete's own read of their plan (readOwnNutritionPlan), the one athlete door to these tables.
  'apps/web/app/api/pilot/athlete/nutrition-plan/route.ts',
  'apps/web/src/server/pilot/athleteNutritionTargets.test.ts',
  // N2-6b part 3: the dose-range module reuses the staff gate (assertTargetAccess) from here.
  'apps/web/src/server/pilot/athleteDoseRanges.ts',
  // N2-7 part a: the intake-amounts module reuses the staff gate (assertTargetAccess) from here.
  'apps/web/src/server/pilot/athleteIntakeAmounts.ts',
  // N2-7 part b: the dose-amounts module reuses the staff gate (assertTargetAccess) from here.
  'apps/web/src/server/pilot/athleteDoseAmounts.ts',
  // N2-8a part 2a: the loader's pure fact translations take the sleep-target row's TYPE from here (type-only).
  'apps/web/src/server/pilot/nutritionRecoveryFacts.ts',
  'apps/web/src/server/pilot/nutritionRecoveryFacts.test.ts',
  // N2-6b part 2: the rule-settings module reuses the staff gate (assertTargetAccess and the membership role) from here.
  'apps/web/src/server/pilot/nutritionRecoverySettings.ts',
  // Names the module's path as a string in its list of exact role checks; imports nothing from it.
  'apps/web/src/server/pilot/requireRoleAlias.test.ts',
]);
// Any quote style, an optional source extension: relative, the @/ alias, require, jest.mock, import().
const MODULE_IMPORT = /['"`][^'"`\n]*\/athleteNutritionTargets(?:\.[cm]?[jt]sx?)?['"`]/;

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

describe('the NUTRI-2 target tables have only the readers the registry names', () => {
  const files = SCANNED_ROOTS
    .map((root) => path.join(REPO_ROOT, root))
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => sourceFiles(dir))
    .map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/'));
  const naming = (pattern: RegExp) => files.filter((file) => pattern.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));

  it('the target, meal-plan and sleep-target tables are named only by their migration files, the registry and athleteNutritionTargets.ts', () => {
    const found = naming(TARGET_PLAN_AND_SLEEP_TABLES);
    expect(found.filter((file) => !MAY_NAME_THE_TARGET_AND_PLAN_TABLES.has(file))).toEqual([]);
    expect([...MAY_NAME_THE_TARGET_AND_PLAN_TABLES].filter((file) => !found.includes(file))).toEqual([]);
    // The route and every other reader reach the tables only through the module: no route, board, export or job names them.
    expect(found.filter((file) => file.includes('/app/') || file.startsWith('apps/web/app/'))).toEqual([]);
  });

  it('the module is imported only by the one coach route and its own unit test', () => {
    const importing = files
      .filter((file) => file !== 'apps/web/src/server/pilot/nutritionTargetsNoReaderYet.test.ts')
      .filter((file) => MODULE_IMPORT.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(importing.filter((file) => !MAY_IMPORT_THE_TARGETS_MODULE.has(file))).toEqual([]);
    expect([...MAY_IMPORT_THE_TARGETS_MODULE].filter((file) => !importing.includes(file))).toEqual([]);
  });

  it('the registry rests on the right guard for each table', () => {
    const entriesFor = (...prefixes: string[]) => Object.entries(FIELD_TIERS).filter(([field]) => prefixes.some((prefix) => field.startsWith(prefix)));
    const targets = entriesFor('athlete_nutrition_targets.', 'athlete_meal_plans.', 'athlete_sleep_targets.');
    expect(targets.map(([field]) => field).sort()).toEqual([
      'athlete_meal_plans.ends_on', 'athlete_meal_plans.plan_text', 'athlete_meal_plans.starts_on',
      'athlete_nutrition_targets.kind', 'athlete_nutrition_targets.method', 'athlete_nutrition_targets.reason', 'athlete_nutrition_targets.source_key',
      'athlete_nutrition_targets.value_max', 'athlete_nutrition_targets.value_min',
      'athlete_sleep_targets.max_hours', 'athlete_sleep_targets.min_hours', 'athlete_sleep_targets.reason', 'athlete_sleep_targets.source_key',
    ]);
    for (const [field, entry] of targets) {
      expect({ field, tier: entry.tier }).toEqual({ field, tier: 'athlete_record' });
      // The claim is no longer "nothing reads it": it names the one module, its gate, and this guard.
      expect({ field, enforcedBy: entry.enforcedBy }).toEqual({
        field,
        enforcedBy: ['nutritionTargetsNoReaderYet.test.ts#MAY_NAME_THE_TARGET_AND_PLAN_TABLES', 'athleteNutritionTargets.ts#assertTargetAccess'],
      });
      expect({ field, saysUnread: (entry.note ?? '').includes('NO CODE READS IT YET') }).toEqual({ field, saysUnread: false });
      expect({ field, namesModule: (entry.note ?? '').includes('athleteNutritionTargets.ts') }).toEqual({ field, namesModule: true });
    }
  });
});
