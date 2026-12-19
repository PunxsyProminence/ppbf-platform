/**
 * The ungated readers of the nutrition and recovery rules have no gate of their own (their caller has already run its gate and passes only athletes it may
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
const LOADER_NAME = /\bloadRecoveryInputs\b/;
// The loader module imported by path: any quote style, an optional source extension (not the migration suite's nutritionRecoveryRules.pg.test.ts).
const LOADER_IMPORT = /['"`][^'"`\n]*\/nutritionRecoveryRules(?:\.[cm]?[jt]sx?)?['"`]/;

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

/** The only files that may name the loader's entry point or import the loader: the loader and its own suite. 2c widens this on purpose, in review. */
export const MAY_USE_THE_LOADER = new Set([
  'apps/web/src/server/pilot/nutritionRecoveryRules.ts',
  'apps/web/src/server/pilot/nutritionRecoveryRulesLoader.pg.test.ts',
  'apps/web/src/server/pilot/nutritionRecoveryBatchReaders.convention.test.ts',
]);

/** Files that hold the loader's PATH as a string in an allowlist (they import nothing from it): the other no-reader guards, which list who may name their tables. */
const HOLD_THE_LOADER_PATH = new Set([
  ...MAY_USE_THE_LOADER,
  'apps/web/src/server/pilot/athleteNutritionAmountsNoReaderYet.test.ts',
  'apps/web/src/server/pilot/athleteNutritionLogsNoReaderYet.test.ts',
  'apps/web/src/server/pilot/athleteSessionLogsNoReaderYet.test.ts',
  'apps/web/src/server/pilot/nutriRecoveryCheckInGuard.test.ts',
  'apps/web/src/server/pilot/nutritionRecoveryRulesNoReaderYet.test.ts',
  'apps/web/src/server/pilot/nutritionTargetsNoReaderYet.test.ts',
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

  it('loadRecoveryInputs is named, and nutritionRecoveryRules.ts imported, only by the loader and its own suite until the alert writer (2c) lands', () => {
    const read = (file: string) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
    const naming = files.filter((file) => LOADER_NAME.test(read(file)));
    expect(naming.filter((file) => !MAY_USE_THE_LOADER.has(file))).toEqual([]);
    const importing = files.filter((file) => LOADER_IMPORT.test(read(file)) && file !== 'apps/web/src/server/pilot/nutritionRecoveryBatchReaders.convention.test.ts');
    expect(importing.filter((file) => !HOLD_THE_LOADER_PATH.has(file))).toEqual([]);
    // No route, and no file outside the server folder, may even name the loader's path.
    expect(importing.filter((file) => !file.startsWith('apps/web/src/server/pilot/'))).toEqual([]);
    // Every listed file exists and uses the loader, so the list cannot go stale and widen silently.
    expect([...MAY_USE_THE_LOADER].filter((file) => !naming.includes(file))).toEqual([]);
    expect(naming.filter((file) => file.startsWith('apps/web/app/'))).toEqual([]);
  });
});
