/**
 * The four writer-id readers (readIntakeWriterIds, readSupplementWriterIds in athleteNutritionLogs.ts; readIntakeAmountWriterIds in athleteIntakeAmounts.ts; readDoseWriterIds in athleteDoseAmounts.ts) are UNGATED reads of
 * staff ACCOUNT IDS: their caller has already run its gate and passes only an athlete it may reach, and only coachWriterNames.ts turns the ids into names and drops them. The modules they live in are imported by the athlete
 * routes too, so a route could call one by mistake and return the id. The importer guards govern whole modules, not function names, so this pins the NAMES: they appear only in their definitions, the four COACH routes, the
 * helper's tests and this file. A new caller is a change somebody makes on purpose, here, in review (lane B on #2901). Each coach route that names a reader also passes the result through withWriterNames (the id never leaves).
 */

import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const SCANNED_ROOTS = ['apps', 'packages', 'scripts', '.github'];
const SKIPPED_DIRS = new Set(['node_modules', '.next', 'coverage', 'dist', 'build', 'out', 'test-results', 'playwright-report']);
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const NAMES = /\b(?:readIntakeWriterIds|readSupplementWriterIds|readIntakeAmountWriterIds|readDoseWriterIds)\b/;

// Built from parts on purpose: a quoted path to these modules would read, to the no-reader guards that scan for importers, as an import of them.
const PILOT = 'apps/web/src/server/pilot/';
const DEFINITIONS = ['athleteNutritionLogs', 'athleteIntakeAmounts', 'athleteDoseAmounts'].map((name) => `${PILOT}${name}.ts`);
const COACH_ROUTES = [
  'apps/web/app/api/pilot/coach/athlete-intake-logs/route.ts',
  'apps/web/app/api/pilot/coach/athlete-intake-amounts/route.ts',
  'apps/web/app/api/pilot/coach/athlete-supplements/route.ts',
  'apps/web/app/api/pilot/coach/athlete-supplement-doses/route.ts',
];
/** The only files that may name a writer-id reader. */
export const MAY_NAME_THE_WRITER_ID_READERS = new Set([...DEFINITIONS, ...COACH_ROUTES, 'apps/web/src/server/pilot/coachWriterIdReaders.convention.test.ts']);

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

describe('the writer-id readers have only the coach routes as callers', () => {
  const files = SCANNED_ROOTS
    .map((root) => path.join(REPO_ROOT, root))
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => sourceFiles(dir))
    .map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/'));
  const read = (file: string) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');

  it('are named only by their definitions, the four coach routes and this file, never by an athlete route or anything else', () => {
    const naming = files.filter((file) => NAMES.test(read(file)));
    expect(naming.filter((file) => !MAY_NAME_THE_WRITER_ID_READERS.has(file))).toEqual([]);
    // Every listed file exists and names a reader, so the list cannot go stale and widen silently.
    expect([...MAY_NAME_THE_WRITER_ID_READERS].filter((file) => !naming.includes(file))).toEqual([]);
    expect(naming.filter((file) => file.startsWith('apps/web/app/') && !COACH_ROUTES.includes(file))).toEqual([]);
    expect(naming.filter((file) => file.startsWith('apps/web/app/api/pilot/athlete/'))).toEqual([]);
  });

  it('each coach route passes what it reads through withWriterNames (the ids never reach the response)', () => {
    for (const route of COACH_ROUTES) {
      const source = read(route);
      expect(source).toMatch(/\bwithWriterNames\(/);
      expect(source).not.toMatch(/writerIds?\s*[:,}]\s*|created_by_account_id/);
    }
  });
});
