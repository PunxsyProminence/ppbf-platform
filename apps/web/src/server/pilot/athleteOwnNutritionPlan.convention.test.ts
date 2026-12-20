/**
 * readOwnNutritionPlan (athleteNutritionTargets.ts) is an UNGATED reader: it carries no staff check and trusts its caller to pass the athlete's OWN id, from the athlete's own sign-in
 * (the athlete route runs requireRole(athlete) and assertActorCanAccessAthlete first). The importer guards govern whole modules, not function names, and athleteNutritionTargets.ts is
 * imported by the coach route and several other modules, so any of them could call it with someone else's athlete id and read a minor's targets, supervision words and sleep band with
 * no check. This pins the NAME: it appears only in its definition, the athlete route, its own database suite, this guard and the registry notes that name it. A new caller is a change
 * somebody makes on purpose, here, in review (NUTRI-2 N2-11a; lane A on #2894, the same pin as the batch readers' convention test).
 */

import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const SCANNED_ROOTS = ['apps', 'packages', 'scripts', '.github'];
const SKIPPED_DIRS = new Set(['node_modules', '.next', 'coverage', 'dist', 'build', 'out', 'test-results', 'playwright-report']);
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const NAME = /\breadOwnNutritionPlan\b/;
const ATHLETE_ROUTE = 'apps/web/app/api/pilot/athlete/nutrition-plan/route.ts';

/** The only files that may name the reader. */
export const MAY_NAME_THE_OWN_PLAN_READER = new Set([
  'apps/web/src/server/pilot/athleteNutritionTargets.ts',
  ATHLETE_ROUTE,
  'apps/web/src/server/pilot/athleteNutritionPlanRoute.pg.test.ts',
  'apps/web/src/server/pilot/athleteOwnNutritionPlan.convention.test.ts',
  // Names it in the registry notes (who reads these tables); calls nothing.
  'apps/web/src/server/pilot/privacyTiers.ts',
  // Names it in a comment beside the route in its list of importers; calls nothing.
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

describe('the athlete\'s own-plan reader has one caller', () => {
  const files = SCANNED_ROOTS
    .map((root) => path.join(REPO_ROOT, root))
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => sourceFiles(dir))
    .map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/'));
  const naming = files.filter((file) => NAME.test(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')));

  it('is named only by its definition, the athlete route, its suite, this guard and the registry notes', () => {
    expect(naming.filter((file) => !MAY_NAME_THE_OWN_PLAN_READER.has(file))).toEqual([]);
    // Every listed file exists and names the reader, so the list cannot go stale and widen silently.
    expect([...MAY_NAME_THE_OWN_PLAN_READER].filter((file) => !naming.includes(file))).toEqual([]);
  });

  it('no file under apps/web/app but the athlete route names it, and that route is the only caller that is not a test or a note', () => {
    expect(naming.filter((file) => file.startsWith('apps/web/app/'))).toEqual([ATHLETE_ROUTE]);
    const route = fs.readFileSync(path.join(REPO_ROOT, ATHLETE_ROUTE), 'utf8');
    // The route runs the athlete-only gate before it calls the reader, and takes the athlete id from the sign-in, never from the request.
    expect(route).toMatch(/requireRole\(principal, \['athlete'\]\)/);
    expect(route).toMatch(/assertActorCanAccessAthlete\(principal, principal\.athleteId\)/);
    expect(route).toMatch(/readOwnNutritionPlan\(principal\.organizationId, athleteId\)/);
    expect(route).not.toMatch(/searchParams|nextUrl|request\.json/);
  });
});
