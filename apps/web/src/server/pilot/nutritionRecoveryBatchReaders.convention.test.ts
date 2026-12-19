/**
 * The two ungated BATCH readers of the nutrition and recovery rules have no gate of their own (their caller has already run its gate and passes only athletes it may
 * reach): readRuleTargetFacts (athleteNutritionTargets.ts) and readEffectiveSettingsForRules (nutritionRecoverySettings.ts). The importer guards govern whole modules, not
 * function names, and those modules are imported by routes, so a route could call these two by mistake. This pins the NAMES: they appear only in their definitions,
 * the rules loader and its suites. A new caller is a change somebody makes on purpose, here, in review (NUTRI-2 N2-8a part 2b; lane B on #2885).
 */

import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const SCANNED_ROOTS = ['apps', 'packages', 'scripts', '.github'];
const SKIPPED_DIRS = new Set(['node_modules', '.next', 'coverage', 'dist', 'build', 'out', 'test-results', 'playwright-report']);
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const NAMES = /\b(?:readRuleTargetFacts|readEffectiveSettingsForRules)\b/;

/** The only files that may name either reader. */
export const MAY_NAME_THE_BATCH_READERS = new Set([
  'apps/web/src/server/pilot/athleteNutritionTargets.ts',
  'apps/web/src/server/pilot/nutritionRecoverySettings.ts',
  'apps/web/src/server/pilot/nutritionRecoveryRules.ts',
  'apps/web/src/server/pilot/nutritionRecoveryRulesLoader.pg.test.ts',
  'apps/web/src/server/pilot/nutritionRecoveryBatchReaders.convention.test.ts',
  // These name a reader in a comment or a registry note (what the loader reads through), and call nothing.
  'apps/web/src/server/pilot/nutritionRecoveryRulesNoReaderYet.test.ts',
  'apps/web/src/server/pilot/nutritionTargetsNoReaderYet.test.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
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

describe('the ungated batch readers have one caller', () => {
  const files = SCANNED_ROOTS
    .map((root) => path.join(REPO_ROOT, root))
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => sourceFiles(dir))
    .map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/'));

  it('are named only by their definitions, the loader and its suites, never by a route', () => {
    const naming = files.filter((file) => NAMES.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));
    expect(naming.filter((file) => !MAY_NAME_THE_BATCH_READERS.has(file))).toEqual([]);
    // Every listed file exists and names a reader, so the list cannot go stale and widen silently.
    expect([...MAY_NAME_THE_BATCH_READERS].filter((file) => !naming.includes(file))).toEqual([]);
    expect(naming.filter((file) => file.startsWith('apps/web/app/'))).toEqual([]);
  });
});
