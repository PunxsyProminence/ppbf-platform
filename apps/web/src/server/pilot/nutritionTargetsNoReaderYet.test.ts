/**
 * WHO MAY NAME THE NUTRI-2 TARGET TABLES. This file is what makes privacyTiers.ts's athlete_record entries for
 * pilot.athlete_nutrition_targets, pilot.athlete_meal_plans and pilot.athlete_sleep_targets a true claim rather than a hope.
 *
 * NUTRI-2 N2-1 (docs/current/NUTRI2_PLAN.md section 5) created the three tables with no reader. NUTRI-2 N2-6a gives the targets and meal-plan
 * tables their one reader and writer, athleteNutritionTargets.ts, and this guard now holds that line: only that module (and the migration,
 * runner, suites and the registry) may name them. The sleep-target table still has NO reader (N2-6b); its list is exactly as it was written.
 * When N2-6b lands, the sleep list widens on purpose, in review, and its registry entries must name the real gate, or the last test here fails.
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
const SLEEP_TABLE = /athlete_sleep_targets\b/;
const TARGET_AND_PLAN_TABLES = /athlete_(?:nutrition_targets|meal_plans)\b/;

/** The sleep list as this guard was first written (NUTRI-2 N2-1, no reader). Widening it must also change the claim. */
const AS_WRITTEN_SLEEP = 7;

/** The only files that may name the sleep-target table: nothing reads it yet. */
export const MAY_NAME_THE_SLEEP_TABLE = new Set([
  'infra/azure/pilot_slice_postgres_athlete_nutrition_targets_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-nutrition-targets-migration.mjs',
  'apps/web/src/server/pilot/athleteNutritionTargets.pg.test.ts',
  'apps/web/src/server/pilot/nutritionTargetsNoReaderYet.test.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/src/server/pilot/privacyTiers.test.ts',
  'apps/web/src/server/pilot/profileIdentity.privacy.test.ts',
]);

/** The only files that may name the nutrition-target and meal-plan tables: the migration's own files, the registry, and the one module. */
export const MAY_NAME_THE_TARGET_AND_PLAN_TABLES = new Set([
  ...MAY_NAME_THE_SLEEP_TABLE,
  'apps/web/src/server/pilot/athleteNutritionTargets.ts',
  'apps/web/src/server/pilot/athleteNutritionTargetRoutes.pg.test.ts',
]);

/** The only files that may import athleteNutritionTargets.ts (NUTRI-2 N2-6a): the one gated coach route, the module's own unit test and the role-check guard that names its path. N2-8a and N2-10 widen it on purpose. */
export const MAY_IMPORT_THE_TARGETS_MODULE = new Set([
  'apps/web/app/api/pilot/coach/athlete-nutrition-targets/route.ts',
  'apps/web/src/server/pilot/athleteNutritionTargets.test.ts',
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

  it('the sleep-target table is named only by its migration, runner, suite and the privacy registry (no reader yet)', () => {
    const found = naming(SLEEP_TABLE);
    expect(found.filter((file) => !MAY_NAME_THE_SLEEP_TABLE.has(file))).toEqual([]);
    // Every listed file exists and names the table, so the list cannot go stale and widen silently.
    expect([...MAY_NAME_THE_SLEEP_TABLE].filter((file) => !found.includes(file))).toEqual([]);
  });

  it('the target and meal-plan tables are named only by their migration files, the registry and athleteNutritionTargets.ts', () => {
    const found = naming(TARGET_AND_PLAN_TABLES);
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
    const sleep = entriesFor('athlete_sleep_targets.');
    expect(sleep.map(([field]) => field).sort()).toEqual([
      'athlete_sleep_targets.max_hours', 'athlete_sleep_targets.min_hours', 'athlete_sleep_targets.reason', 'athlete_sleep_targets.source_key',
    ]);
    for (const [field, entry] of sleep) {
      expect({ field, tier: entry.tier }).toEqual({ field, tier: 'athlete_record' });
      if (MAY_NAME_THE_SLEEP_TABLE.size === AS_WRITTEN_SLEEP) {
        expect({ field, enforcedBy: entry.enforcedBy }).toEqual({ field, enforcedBy: ['nutritionTargetsNoReaderYet.test.ts#MAY_NAME_THE_SLEEP_TABLE'] });
      } else {
        expect({ field, saysUnread: (entry.note ?? '').includes('NO CODE READS IT YET') }).toEqual({ field, saysUnread: false });
        expect({ field, onlyThisGuard: entry.enforcedBy.length === 1 }).toEqual({ field, onlyThisGuard: false });
      }
    }

    const targets = entriesFor('athlete_nutrition_targets.', 'athlete_meal_plans.');
    expect(targets.map(([field]) => field).sort()).toEqual([
      'athlete_meal_plans.ends_on', 'athlete_meal_plans.plan_text', 'athlete_meal_plans.starts_on',
      'athlete_nutrition_targets.kind', 'athlete_nutrition_targets.method', 'athlete_nutrition_targets.reason', 'athlete_nutrition_targets.source_key',
      'athlete_nutrition_targets.value_max', 'athlete_nutrition_targets.value_min',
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
