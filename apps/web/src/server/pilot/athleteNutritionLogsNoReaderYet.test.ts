/**
 * WHO MAY NAME THE FOOD AND SUPPLEMENTS LOG TABLES. This file is what makes privacyTiers.ts's
 * athlete_record entries for them a true claim rather than a hope.
 *
 * NUTRI-1 PR 6a (docs/current/NUTRI1_PR6_10_PLAN.md) creates pilot.athlete_supplement_uses with no
 * reader, and this guard says so. PR 6b adds pilot.athlete_intake_logs to the same pattern and list.
 * When PR 7 adds the module and routes, the list widens on purpose, in review, and the registry
 * entries must stop saying nothing reads the table and name the reader's own gate, or the last test
 * here fails. Any other file that names a table fails here: a route, an export, a research or SHADOW
 * job, a board or wall query, a readiness, hold or formula module (plan section 7), a parent read,
 * or another migration (a view, a join). Not caught: a table name assembled at run time.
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
const AS_WRITTEN = 13;

/** The only files that may name the tables. */
export const MAY_NAME_THE_TABLES = new Set([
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
  'apps/web/src/server/pilot/athleteNutritionLogsNoReaderYet.test.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/src/server/pilot/privacyTiers.test.ts',
  'apps/web/src/server/pilot/profileIdentity.privacy.test.ts',
]);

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
