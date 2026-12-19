/**
 * WHO MAY NAME THE FOOD AND SUPPLEMENTS LOG TABLES. This file is what makes privacyTiers.ts's
 * athlete_record entries for them a true claim rather than a hope.
 *
 * NUTRI-1 PRs 6a and 6b (docs/current/NUTRI1_PR6_10_PLAN.md) created pilot.athlete_supplement_uses and
 * pilot.athlete_intake_logs with no reader, and this guard said so. PR 7 widened the lists on
 * purpose, in review: the one module that reads and writes both tables (athleteNutritionLogs.ts) and
 * its real-database suite now name them, only the four gated routes may import the module, and the
 * registry entries name the real gates. Any other file that names a table or imports the module
 * fails here: a route, an export, a research or SHADOW job, a board or wall query, a readiness, hold
 * or formula module (plan section 7), the Long Road information (PR 9 has its own route), a parent
 * read, or another migration (a view, a join). Not caught: a table name assembled at run time.
 */

import fs from 'node:fs';
import path from 'node:path';

import { FIELD_TIERS } from './privacyTiers';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const SCANNED_ROOTS = ['apps', 'packages', 'scripts', 'infra', '.github'];
const SKIPPED_DIRS = new Set(['node_modules', '.next', 'coverage', 'dist', 'build', 'out', 'test-results', 'playwright-report']);
const SOURCE = /\.(?:[cm]?[jt]sx?|sql|ps1|py|sh|ya?ml)$/;
const TABLE = /athlete_(?:supplement_uses|intake_logs)\b/;

/** The list as this guard was first written (NUTRI-1 PR 6a and 6b, no reader). Widening it must also change the claim. */
const AS_WRITTEN = 16;

/** The only files that may name the tables. */
export const MAY_NAME_THE_TABLES = new Set([
  // N2-8a part 2b: the rules loader's suite seeds supplement entries to prove the dose reading.
  'apps/web/src/server/pilot/nutritionRecoveryRulesLoader.pg.test.ts',
  // N2-8a part 2b: the rules loader reads an entry's started_on and ended_on only (never a words column) to count only OPEN supplement entries.
  'apps/web/src/server/pilot/nutritionRecoveryRules.ts',
  'infra/azure/pilot_slice_postgres_athlete_nutrition_supplements_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-nutrition-supplements-migration.mjs',
  'apps/web/src/server/pilot/athleteNutritionSupplements.pg.test.ts',
  'infra/azure/pilot_slice_postgres_athlete_nutrition_intake_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-nutrition-intake-migration.mjs',
  'apps/web/src/server/pilot/athleteNutritionIntake.pg.test.ts',
  // NUTRI-2 N2-3 (M4): the dose amounts table keys to athlete_supplement_uses, so its migration, runner and suite name it. No reader.
  'infra/azure/pilot_slice_postgres_athlete_supplement_doses_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-supplement-doses-migration.mjs',
  'apps/web/src/server/pilot/athleteSupplementDoses.pg.test.ts',
  // NUTRI-2 N2-7 part b: the dose-amounts module reads athlete_supplement_uses to find an entry's current version and its chain; it reads no words column, and its suite drives it.
  'apps/web/src/server/pilot/athleteDoseAmounts.ts',
  'apps/web/src/server/pilot/athleteDoseAmountsRoutes.pg.test.ts',
  // N2-7 part c2: the dose check reads an entry's long_road_pick and dates (never its words) to find the range it is compared with.
  'apps/web/src/server/pilot/athleteDoseCheck.ts',
  // NUTRI-1 PR 7: the one reader and writer of both tables, and its real-database suite.
  'apps/web/src/server/pilot/athleteNutritionLogs.ts',
  'apps/web/src/server/pilot/athleteNutritionLogRoutes.pg.test.ts',
  'apps/web/src/server/pilot/coachNutritionLogRoutes.pg.test.ts',
  'apps/web/src/server/pilot/athleteNutritionLogsNoReaderYet.test.ts',
  // NUTRI-2 N2-1: its suite checks the migration alters no NUTRI-1 table, so it names these.
  'apps/web/src/server/pilot/athleteNutritionTargets.pg.test.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/src/server/pilot/privacyTiers.test.ts',
  'apps/web/src/server/pilot/profileIdentity.privacy.test.ts',
]);

/** The only files that may import athleteNutritionLogs.ts (NUTRI-1 PRs 7 and 8): the two athlete routes, the two staff routes and the module's own tests. */
export const MAY_IMPORT_THE_MODULE = new Set([
  'apps/web/app/api/pilot/athlete/supplements/route.ts',
  'apps/web/app/api/pilot/athlete/intake-log/route.ts',
  // NUTRI-1 PR 8: the staff read and the coach's correction.
  'apps/web/app/api/pilot/coach/athlete-supplements/route.ts',
  'apps/web/app/api/pilot/coach/athlete-intake-logs/route.ts',
  'apps/web/src/server/pilot/athleteNutritionLogs.test.ts',
  'apps/web/src/server/pilot/coachNutritionLogRoutes.pg.test.ts',
  // NUTRI-2 plan 2.7: the saved row's athlete-version read never fails a save.
  'apps/web/src/server/pilot/athleteNutritionLogsVersionSoft.test.ts',
]);
// Any quote style, an optional source extension: relative, the @/ alias, require, jest.mock, import().
const MODULE_IMPORT = /['"`][^'"`\n]*\/athleteNutritionLogs(?:\.[cm]?[jt]sx?)?['"`]/;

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

describe('the food and supplements log tables have no reader yet', () => {
  const files = SCANNED_ROOTS
    .map((root) => path.join(REPO_ROOT, root))
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => sourceFiles(dir))
    .map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/'));

  it('are named only by their migration, runner, suite and the privacy registry', () => {
    const naming = files.filter((file) => TABLE.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(naming.filter((file) => !MAY_NAME_THE_TABLES.has(file))).toEqual([]);
    // Every listed file exists and names a table, so the list cannot go stale and widen silently.
    expect([...MAY_NAME_THE_TABLES].filter((file) => !naming.includes(file))).toEqual([]);
  });

  it('the module is imported only by the four gated routes and the tests', () => {
    // This file names the module's path in its own lists; it imports nothing from it.
    const importing = files
      .filter((file) => file !== 'apps/web/src/server/pilot/athleteNutritionLogsNoReaderYet.test.ts')
      .filter((file) => MODULE_IMPORT.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(importing.filter((file) => !MAY_IMPORT_THE_MODULE.has(file))).toEqual([]);
    expect([...MAY_IMPORT_THE_MODULE].filter((file) => !importing.includes(file))).toEqual([]);
  });

  it('the privacy registry rests on this guard exactly while the list is as written', () => {
    const entries = Object.entries(FIELD_TIERS)
      .filter(([field]) => field.startsWith('athlete_supplement_uses.') || field.startsWith('athlete_intake_logs.'));
    expect(entries.map(([field]) => field).sort()).toEqual([
      'athlete_intake_logs.body_mass_coach_note',
      'athlete_intake_logs.hydration_note',
      'athlete_intake_logs.intake_after',
      'athlete_intake_logs.intake_before',
      'athlete_intake_logs.intake_during',
      'athlete_intake_logs.logged_on',
      'athlete_intake_logs.supersedes_intake_id',
      'athlete_intake_logs.tolerance_note',
      'athlete_supplement_uses.batch_number',
      'athlete_supplement_uses.dose_text',
      'athlete_supplement_uses.ended_on',
      'athlete_supplement_uses.long_road_pick',
      'athlete_supplement_uses.note',
      'athlete_supplement_uses.product',
      'athlete_supplement_uses.started_on',
      'athlete_supplement_uses.supersedes_use_id',
      'athlete_supplement_uses.timing',
    ]);
    for (const [field, entry] of entries) {
      expect({ field, tier: entry.tier }).toEqual({ field, tier: 'athlete_record' });
      if (MAY_NAME_THE_TABLES.size === AS_WRITTEN) {
        expect({ field, enforcedBy: entry.enforcedBy })
          .toEqual({ field, enforcedBy: ['athleteNutritionLogsNoReaderYet.test.ts#MAY_NAME_THE_TABLES'] });
      } else {
        expect({ field, saysUnread: (entry.note ?? '').includes('NO CODE READS IT YET') })
          .toEqual({ field, saysUnread: false });
        expect({ field, onlyThisGuard: entry.enforcedBy.length === 1 }).toEqual({ field, onlyThisGuard: false });
      }
    }
  });
});
