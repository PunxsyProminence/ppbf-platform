/**
 * WHO MAY NAME THE NUTRI-2 WEIGHT-CUT PLAN TABLE. This file is what makes privacyTiers.ts's athlete_record entries for
 * pilot.athlete_weight_cut_plans a true claim rather than a hope.
 *
 * NUTRI-2 N2-4 (docs/current/NUTRI2_PLAN.md section 5) creates the table with no reader, no exception_id and no youth path, and this guard says so. When the
 * module and routes land (plan PR N2-9a), the list widens on purpose, in review, and the registry entries must stop saying nothing reads the table and
 * name the real gate, or the last test here fails. Any other file that names the table fails here: a route, an export, a research or SHADOW job, a
 * board or wall query, a readiness, hold or formula module, a parent read, or another migration (a view, a join). Not caught: a table name assembled at run time.
 */

import fs from 'node:fs';
import path from 'node:path';

import { FIELD_TIERS } from './privacyTiers';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const SCANNED_ROOTS = ['apps', 'packages', 'scripts', 'infra', '.github'];
const SKIPPED_DIRS = new Set(['node_modules', '.next', 'coverage', 'dist', 'build', 'out', 'test-results', 'playwright-report']);
const SOURCE = /\.(?:[cm]?[jt]sx?|sql|ps1|py|sh|ya?ml)$/;
const TABLE = /athlete_weight_cut_plans\b/;

/** The list as this guard was first written (NUTRI-2 N2-4, no reader). Widening it must also change the claim. */
const AS_WRITTEN = 7;

/** The only files that may name the table. */
export const MAY_NAME_THE_TABLE = new Set([
  'infra/azure/pilot_slice_postgres_athlete_weight_cut_plans_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-weight-cut-plans-migration.mjs',
  'apps/web/src/server/pilot/athleteWeightCutPlans.pg.test.ts',
  'apps/web/src/server/pilot/athleteWeightCutPlansNoReaderYet.test.ts',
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

describe('the NUTRI-2 weight-cut plan table has no reader yet', () => {
  const files = SCANNED_ROOTS
    .map((root) => path.join(REPO_ROOT, root))
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => sourceFiles(dir))
    .map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/'));

  it('is named only by its migration, runner, suite and the privacy registry', () => {
    const naming = files.filter((file) => TABLE.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(naming.filter((file) => !MAY_NAME_THE_TABLE.has(file))).toEqual([]);
    // Every listed file exists and names the table, so the list cannot go stale and widen silently.
    expect([...MAY_NAME_THE_TABLE].filter((file) => !naming.includes(file))).toEqual([]);
  });

  it('the privacy registry rests on this guard exactly while the list is as written', () => {
    const entries = Object.entries(FIELD_TIERS).filter(([field]) => field.startsWith('athlete_weight_cut_plans.'));
    expect(entries.map(([field]) => field).sort()).toEqual([
      'athlete_weight_cut_plans.acute_loss_pct', 'athlete_weight_cut_plans.acute_window_hours', 'athlete_weight_cut_plans.descent_ceiling_pct_week',
      'athlete_weight_cut_plans.minimum_weight_kg', 'athlete_weight_cut_plans.minimum_weight_source', 'athlete_weight_cut_plans.start_on',
      'athlete_weight_cut_plans.start_weight_kg', 'athlete_weight_cut_plans.status', 'athlete_weight_cut_plans.supersedes_plan_id',
      'athlete_weight_cut_plans.target_weight_kg', 'athlete_weight_cut_plans.weigh_in_at',
    ].sort());
    for (const [field, entry] of entries) {
      expect({ field, tier: entry.tier }).toEqual({ field, tier: 'athlete_record' });
      if (MAY_NAME_THE_TABLE.size === AS_WRITTEN) {
        expect({ field, enforcedBy: entry.enforcedBy })
          .toEqual({ field, enforcedBy: ['athleteWeightCutPlansNoReaderYet.test.ts#MAY_NAME_THE_TABLE'] });
      } else {
        expect({ field, saysUnread: (entry.note ?? '').includes('NO CODE READS IT YET') }).toEqual({ field, saysUnread: false });
        expect({ field, onlyThisGuard: entry.enforcedBy.length === 1 }).toEqual({ field, onlyThisGuard: false });
      }
    }
  });
});
