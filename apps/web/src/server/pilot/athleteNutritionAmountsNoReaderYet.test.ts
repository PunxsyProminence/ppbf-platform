/**
 * WHO MAY NAME THE NUTRI-2 AMOUNT TABLES. This file is what makes privacyTiers.ts's athlete_record entries for
 * pilot.athlete_intake_amounts, pilot.athlete_supplement_dose_amounts and pilot.athlete_supplement_dose_ranges a true claim rather than a hope.
 *
 * NUTRI-2 N2-3 (docs/current/NUTRI2_PLAN.md section 5) created the three tables with no reader. The intake amount table
 * (pilot.athlete_intake_amounts) has its one reader and writer since N2-7 part a, athleteIntakeAmounts.ts, with its own list below. The DOSE amount
 * table (pilot.athlete_supplement_dose_amounts) has its one reader and writer since N2-7 part b, athleteDoseAmounts.ts, with its own list below. The RANGE table
 * (pilot.athlete_supplement_dose_ranges) has its one reader and writer since N2-6b part 3, athleteDoseRanges.ts, and has its own list below. Any
 * other file that names a table fails here: a route,
 * an export, a research or SHADOW job, a board or wall query, a readiness, hold or formula module, a parent read, or another migration (a view,
 * a join). Not caught: a table name assembled at run time.
 */

import fs from 'node:fs';
import path from 'node:path';

import { FIELD_TIERS } from './privacyTiers';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const SCANNED_ROOTS = ['apps', 'packages', 'scripts', 'infra', '.github'];
const SKIPPED_DIRS = new Set(['node_modules', '.next', 'coverage', 'dist', 'build', 'out', 'test-results', 'playwright-report']);
const SOURCE = /\.(?:[cm]?[jt]sx?|sql|ps1|py|sh|ya?ml)$/;
const AMOUNT_TABLES = /athlete_supplement_dose_amounts\b/;
const INTAKE_TABLE = /athlete_intake_amounts\b/;
const RANGE_TABLE = /athlete_supplement_dose_ranges\b/;

/** The only files that may name the DOSE AMOUNT table (NUTRI-2 N2-7 part b): its migration files, the registry, the one module and the suite that drives it through its two routes. (The range table is named in the same migration files, so they appear in both lists.) */
export const MAY_NAME_THE_TABLES = new Set([
  // N2-8a part 2b: the rules loader's suite seeds dose entries to prove the dose reading.
  'apps/web/src/server/pilot/nutritionRecoveryRulesLoader.pg.test.ts',
  'infra/azure/pilot_slice_postgres_athlete_supplement_doses_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-supplement-doses-migration.mjs',
  'apps/web/src/server/pilot/athleteSupplementDoses.pg.test.ts',
  'apps/web/src/server/pilot/athleteNutritionAmountsNoReaderYet.test.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/src/server/pilot/privacyTiers.test.ts',
  'apps/web/src/server/pilot/profileIdentity.privacy.test.ts',
  'apps/web/src/server/pilot/athleteDoseAmounts.ts',
  'apps/web/src/server/pilot/athleteDoseAmountsRoutes.pg.test.ts',
]);

/** The only files that may import athleteDoseAmounts.ts (NUTRI-2 N2-7 part b): its two gated routes and its own unit test. N2-7 part c and N2-8a widen it on purpose. */
export const MAY_IMPORT_THE_DOSE_AMOUNTS_MODULE = new Set([
  // N2-8a part 2b: the rules loader lists the doses in force through the dose module (ungated: its caller has already run its own gate).
  'apps/web/src/server/pilot/nutritionRecoveryRules.ts',
  'apps/web/app/api/pilot/athlete/supplement-doses/route.ts',
  'apps/web/app/api/pilot/coach/athlete-supplement-doses/route.ts',
  'apps/web/src/server/pilot/athleteDoseAmounts.test.ts',
  // N2-7 part c2: the dose check takes the dose row's type from here (a type-only import).
  'apps/web/src/server/pilot/athleteDoseCheck.ts',
  // Its fail-soft unit test builds a dose row, a type taken from the module.
  'apps/web/src/server/pilot/athleteDoseCheckSoft.test.ts',
  // Names the module's path as a string in its list of files that may import the targets module; imports nothing from it.
  'apps/web/src/server/pilot/nutritionTargetsNoReaderYet.test.ts',
  // Names the module's path as a string in its list of files that may name the supplement-uses table; imports nothing from it.
  'apps/web/src/server/pilot/athleteNutritionLogsNoReaderYet.test.ts',
]);
const DOSE_MODULE_IMPORT = /['"`][^'"`\n]*\/athleteDoseAmounts(?:\.[cm]?[jt]sx?)?['"`]/;

/** The only files that may name the INTAKE AMOUNT table (NUTRI-2 N2-7 part a): its migration files, the registry, the one module and the suite that drives it through its two routes. */
export const MAY_NAME_THE_INTAKE_TABLE = new Set([
  // N2-8a part 2b: the rules loader's suite seeds intake amounts.
  'apps/web/src/server/pilot/nutritionRecoveryRulesLoader.pg.test.ts',
  'infra/azure/pilot_slice_postgres_athlete_intake_amounts_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-intake-amounts-migration.mjs',
  'apps/web/src/server/pilot/athleteIntakeAmounts.pg.test.ts',
  'apps/web/src/server/pilot/athleteNutritionAmountsNoReaderYet.test.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/src/server/pilot/privacyTiers.test.ts',
  'apps/web/src/server/pilot/profileIdentity.privacy.test.ts',
  'apps/web/src/server/pilot/athleteIntakeAmounts.ts',
  'apps/web/src/server/pilot/athleteIntakeAmountsRoutes.pg.test.ts',
]);

/** The only files that may import athleteIntakeAmounts.ts (NUTRI-2 N2-7 part a): its two gated routes and its own unit test. N2-8a widens it on purpose. */
export const MAY_IMPORT_THE_INTAKE_MODULE = new Set([
  // N2-8a part 2b: the rules loader lists an athlete's intake days through the intake module (ungated: its caller has already run its own gate).
  'apps/web/src/server/pilot/nutritionRecoveryRules.ts',
  'apps/web/app/api/pilot/athlete/intake-amounts/route.ts',
  'apps/web/app/api/pilot/coach/athlete-intake-amounts/route.ts',
  'apps/web/src/server/pilot/athleteIntakeAmounts.test.ts',
  // Names the module's path as a string in its list of files that may import the targets module; imports nothing from it.
  'apps/web/src/server/pilot/nutritionTargetsNoReaderYet.test.ts',
]);
const INTAKE_MODULE_IMPORT = /['"`][^'"`\n]*\/athleteIntakeAmounts(?:\.[cm]?[jt]sx?)?['"`]/;

/** The only files that may name the range table: the migration's own files, the registry, and the one module with the suite that drives it through its route. */
export const MAY_NAME_THE_RANGE_TABLE = new Set([
  'infra/azure/pilot_slice_postgres_athlete_supplement_doses_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-supplement-doses-migration.mjs',
  'apps/web/src/server/pilot/athleteSupplementDoses.pg.test.ts',
  'apps/web/src/server/pilot/athleteNutritionAmountsNoReaderYet.test.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/src/server/pilot/privacyTiers.test.ts',
  'apps/web/src/server/pilot/profileIdentity.privacy.test.ts',
  'apps/web/src/server/pilot/athleteDoseRanges.ts',
  'apps/web/src/server/pilot/athleteDoseRangesRoutes.pg.test.ts',
  // N2-7 part c2: this suite seeds a coach range directly to prove the dose check reads it.
  'apps/web/src/server/pilot/athleteDoseAmountsRoutes.pg.test.ts',
]);

/** The only files that may import athleteDoseRanges.ts (NUTRI-2 N2-6b part 3): the one gated coach route and the module's own unit test. N2-7 widens it on purpose. */
export const MAY_IMPORT_THE_RANGES_MODULE = new Set([
  'apps/web/app/api/pilot/coach/athlete-dose-ranges/route.ts',
  'apps/web/src/server/pilot/athleteDoseRanges.test.ts',
  // N2-7 part c2: the dose check reads the ranges in force through readDoseRangesInForce, after its caller's own gate.
  'apps/web/src/server/pilot/athleteDoseCheck.ts',
  // Its unit test builds a range row, a type taken from the module.
  'apps/web/src/server/pilot/athleteDoseCheck.test.ts',
  // Names the module's path as a string in its importer list; imports nothing from it.
  'apps/web/src/server/pilot/nutritionTargetsNoReaderYet.test.ts',
]);
// Any quote style, an optional source extension: relative, the @/ alias, require, jest.mock, import().
const MODULE_IMPORT = /['"`][^'"`\n]*\/athleteDoseRanges(?:\.[cm]?[jt]sx?)?['"`]/;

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

describe('the NUTRI-2 amount tables have no reader yet, and the range table only the one the registry names', () => {
  const files = SCANNED_ROOTS
    .map((root) => path.join(REPO_ROOT, root))
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => sourceFiles(dir))
    .map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/'));

  const naming = (pattern: RegExp) => files.filter((file) => pattern.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));

  it('the amount tables are named only by their migration, runner, suite and the privacy registry', () => {
    const found = naming(AMOUNT_TABLES);
    expect(found.filter((file) => !MAY_NAME_THE_TABLES.has(file))).toEqual([]);
    // Every listed file exists and names a table, so the list cannot go stale and widen silently.
    expect([...MAY_NAME_THE_TABLES].filter((file) => !found.includes(file))).toEqual([]);
  });

  it('the dose amounts module is imported only by its two gated routes and its own unit test', () => {
    const importing = files
      .filter((file) => file !== 'apps/web/src/server/pilot/athleteNutritionAmountsNoReaderYet.test.ts')
      .filter((file) => DOSE_MODULE_IMPORT.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(importing.filter((file) => !MAY_IMPORT_THE_DOSE_AMOUNTS_MODULE.has(file))).toEqual([]);
    expect([...MAY_IMPORT_THE_DOSE_AMOUNTS_MODULE].filter((file) => !importing.includes(file))).toEqual([]);
  });

  it('the dose amount table is never named by a route', () => {
    expect(naming(AMOUNT_TABLES).filter((file) => file.startsWith('apps/web/app/'))).toEqual([]);
  });

  it('the intake amount table is named only by its migration files, the registry and athleteIntakeAmounts.ts with its suite, never by a route', () => {
    const found = naming(INTAKE_TABLE);
    expect(found.filter((file) => !MAY_NAME_THE_INTAKE_TABLE.has(file))).toEqual([]);
    // Every listed file exists and names the table, so the list cannot go stale and widen silently.
    expect([...MAY_NAME_THE_INTAKE_TABLE].filter((file) => !found.includes(file))).toEqual([]);
    expect(found.filter((file) => file.startsWith('apps/web/app/'))).toEqual([]);
  });

  it('the intake amounts module is imported only by its two gated routes and its own unit test', () => {
    const importing = files
      .filter((file) => file !== 'apps/web/src/server/pilot/athleteNutritionAmountsNoReaderYet.test.ts')
      .filter((file) => INTAKE_MODULE_IMPORT.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(importing.filter((file) => !MAY_IMPORT_THE_INTAKE_MODULE.has(file))).toEqual([]);
    expect([...MAY_IMPORT_THE_INTAKE_MODULE].filter((file) => !importing.includes(file))).toEqual([]);
  });

  it('the range table is named only by its migration files, the registry and athleteDoseRanges.ts with its suite, never by a route', () => {
    const found = naming(RANGE_TABLE);
    expect(found.filter((file) => !MAY_NAME_THE_RANGE_TABLE.has(file))).toEqual([]);
    // Every listed file exists and names the table, so the list cannot go stale and widen silently.
    expect([...MAY_NAME_THE_RANGE_TABLE].filter((file) => !found.includes(file))).toEqual([]);
    expect(found.filter((file) => file.startsWith('apps/web/app/'))).toEqual([]);
  });

  it('the range module is imported only by the one coach route and its own unit test', () => {
    const importing = files
      .filter((file) => file !== 'apps/web/src/server/pilot/athleteNutritionAmountsNoReaderYet.test.ts')
      .filter((file) => MODULE_IMPORT.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(importing.filter((file) => !MAY_IMPORT_THE_RANGES_MODULE.has(file))).toEqual([]);
    expect([...MAY_IMPORT_THE_RANGES_MODULE].filter((file) => !importing.includes(file))).toEqual([]);
  });

  it('the privacy registry rests on the right guard for each table', () => {
    const entries = Object.entries(FIELD_TIERS).filter(([field]) => (
      field.startsWith('athlete_intake_amounts.') || field.startsWith('athlete_supplement_dose_amounts.') || field.startsWith('athlete_supplement_dose_ranges.')
    ));
    const amountEntries = entries.filter(([field]) => field.startsWith('athlete_supplement_dose_amounts.'));
    const intakeEntries = entries.filter(([field]) => field.startsWith('athlete_intake_amounts.'));
    const rangeEntries = entries.filter(([field]) => field.startsWith('athlete_supplement_dose_ranges.'));
    expect(entries.map(([field]) => field).sort()).toEqual([
      'athlete_intake_amounts.carbohydrate_g', 'athlete_intake_amounts.energy_kcal', 'athlete_intake_amounts.fat_g', 'athlete_intake_amounts.fluid_ml',
      'athlete_intake_amounts.logged_on', 'athlete_intake_amounts.protein_g', 'athlete_intake_amounts.supersedes_amount_id',
      'athlete_supplement_dose_amounts.amount', 'athlete_supplement_dose_amounts.per', 'athlete_supplement_dose_amounts.split',
      'athlete_supplement_dose_amounts.supersedes_dose_id', 'athlete_supplement_dose_amounts.unit', 'athlete_supplement_dose_amounts.use_id',
      'athlete_supplement_dose_ranges.long_road_pick', 'athlete_supplement_dose_ranges.per', 'athlete_supplement_dose_ranges.range_high',
      'athlete_supplement_dose_ranges.range_low', 'athlete_supplement_dose_ranges.reason', 'athlete_supplement_dose_ranges.unit',
    ].sort());
    for (const [field, entry] of amountEntries) {
      expect({ field, tier: entry.tier }).toEqual({ field, tier: 'athlete_record' });
      // The claim is no longer "nothing reads it": it names the one module, the gate its two routes run, and this guard.
      expect({ field, enforcedBy: entry.enforcedBy })
        .toEqual({ field, enforcedBy: ['athleteNutritionAmountsNoReaderYet.test.ts#MAY_NAME_THE_TABLES', 'access.ts#assertActorCanAccessAthlete', 'athleteNutritionTargets.ts#assertTargetAccess'] });
      expect({ field, saysUnread: (entry.note ?? '').includes('NO CODE READS IT YET') }).toEqual({ field, saysUnread: false });
      expect({ field, namesModule: (entry.note ?? '').includes('athleteDoseAmounts.ts') }).toEqual({ field, namesModule: true });
    }
    for (const [field, entry] of intakeEntries) {
      expect({ field, tier: entry.tier }).toEqual({ field, tier: 'athlete_record' });
      // The claim is no longer "nothing reads it": it names the one module, the gate its two routes run, and this guard.
      expect({ field, enforcedBy: entry.enforcedBy })
        .toEqual({ field, enforcedBy: ['athleteNutritionAmountsNoReaderYet.test.ts#MAY_NAME_THE_INTAKE_TABLE', 'access.ts#assertActorCanAccessAthlete', 'athleteNutritionTargets.ts#assertTargetAccess'] });
      expect({ field, saysUnread: (entry.note ?? '').includes('NO CODE READS IT YET') }).toEqual({ field, saysUnread: false });
      expect({ field, namesModule: (entry.note ?? '').includes('athleteIntakeAmounts.ts') }).toEqual({ field, namesModule: true });
    }
    for (const [field, entry] of rangeEntries) {
      expect({ field, tier: entry.tier }).toEqual({ field, tier: 'athlete_record' });
      // The claim is no longer "nothing reads it": it names the one module, its gate, and this guard.
      expect({ field, enforcedBy: entry.enforcedBy })
        .toEqual({ field, enforcedBy: ['athleteNutritionAmountsNoReaderYet.test.ts#MAY_NAME_THE_RANGE_TABLE', 'athleteNutritionTargets.ts#assertTargetAccess'] });
      expect({ field, saysUnread: (entry.note ?? '').includes('NO CODE READS IT YET') }).toEqual({ field, saysUnread: false });
      expect({ field, namesModule: (entry.note ?? '').includes('athleteDoseRanges.ts') }).toEqual({ field, namesModule: true });
    }
  });
});
