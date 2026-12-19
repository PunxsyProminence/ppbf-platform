/**
 * WHO MAY NAME THE NUTRI-2 TARGET TABLES. This file is what makes privacyTiers.ts's athlete_record entries for
 * pilot.nutrition_recovery_gym_rule_settings and pilot.nutrition_recovery_athlete_rule_settings a true claim rather than a hope.
 *
 * NUTRI-2 N2-2a (docs/current/NUTRI2_PLAN.md section 5) creates the two tables with no reader, and this guard says so. When the
 * reader and writer land (plan PR N2-6b), the list widens on purpose, in review, and the registry entries must stop saying
 * nothing reads the tables and name the real gate, or the last test here fails. Any other file that names a table fails here: a route,
 * an export, a research or SHADOW job, a board or wall query, a readiness or hold module, a parent read, or another migration (a view,
 * a join). Not caught: a table name assembled at run time.
 */

import fs from 'node:fs';
import path from 'node:path';

import { FIELD_TIERS } from './privacyTiers';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const SCANNED_ROOTS = ['apps', 'packages', 'scripts', 'infra', '.github'];
const SKIPPED_DIRS = new Set(['node_modules', '.next', 'coverage', 'dist', 'build', 'out', 'test-results', 'playwright-report']);
const SOURCE = /\.(?:[cm]?[jt]sx?|sql|ps1|py|sh|ya?ml)$/;
const TABLE = /nutrition_recovery_(?:gym|athlete)_rule_settings\b/;

/** The list as this guard was first written (NUTRI-2 N2-2a, no reader). Widening it must also change the claim. */
const AS_WRITTEN = 7;

/**
 * Files that name the tables only because a foreign key points at them: the alerts' migration, runner and suite (NUTRI-2 N2-2b).
 * They read nothing. Kept apart from MAY_NAME_THE_TABLES so that list, and the registry's "no reader" claim that rests on it, stay as written.
 */
export const MAY_NAME_THE_TABLES_BY_FOREIGN_KEY = new Set([
  'infra/azure/pilot_slice_postgres_nutrition_recovery_alerts_migration.sql',
  'apps/web/scripts/pilot-apply-nutrition-recovery-alerts-migration.mjs',
  'apps/web/src/server/pilot/nutritionRecoveryAlerts.pg.test.ts',
]);

/** The only files that may name the tables. */
export const MAY_NAME_THE_TABLES = new Set([
  'infra/azure/pilot_slice_postgres_nutrition_recovery_rules_migration.sql',
  'apps/web/scripts/pilot-apply-nutrition-recovery-rules-migration.mjs',
  'apps/web/src/server/pilot/nutritionRecoveryRules.pg.test.ts',
  'apps/web/src/server/pilot/nutritionRecoveryRulesNoReaderYet.test.ts',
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

describe('the NUTRI-2 rule-settings tables have no reader yet', () => {
  const files = SCANNED_ROOTS
    .map((root) => path.join(REPO_ROOT, root))
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => sourceFiles(dir))
    .map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/'));

  it('are named only by their migration, runner, suite and the privacy registry', () => {
    const naming = files.filter((file) => TABLE.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(naming.filter((file) => !MAY_NAME_THE_TABLES.has(file) && !MAY_NAME_THE_TABLES_BY_FOREIGN_KEY.has(file))).toEqual([]);
    // Every listed file exists and names a table, so the list cannot go stale and widen silently.
    expect([...MAY_NAME_THE_TABLES, ...MAY_NAME_THE_TABLES_BY_FOREIGN_KEY].filter((file) => !naming.includes(file))).toEqual([]);
  });

  it('the privacy registry rests on this guard exactly while the list is as written', () => {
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
      if (MAY_NAME_THE_TABLES.size === AS_WRITTEN) {
        expect({ field, enforcedBy: entry.enforcedBy })
          .toEqual({ field, enforcedBy: ['nutritionRecoveryRulesNoReaderYet.test.ts#MAY_NAME_THE_TABLES'] });
      } else {
        expect({ field, saysUnread: (entry.note ?? '').includes('NO CODE READS IT YET') }).toEqual({ field, saysUnread: false });
        expect({ field, onlyThisGuard: entry.enforcedBy.length === 1 }).toEqual({ field, onlyThisGuard: false });
      }
    }
  });
});
