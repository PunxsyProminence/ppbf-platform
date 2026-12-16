/**
 * THE RECOVERY FIELDS RECORD; THEY NEVER JUDGE (NUTRI-1 PR 2; docs/current/NUTRI1_PLAN.md, section 7).
 *
 * D-PK74-4: sleep and recovery are logged with the owner's fields, and the numbers never become
 * clearance rules or readiness thresholds. The check-in's two new answers, sleep_opportunity_hours
 * and fatigue, are stored on pilot.athlete_check_ins and read back to the athlete and the gym's
 * staff. Nothing else may reach them. This file is what makes that more than a comment, in the
 * shape of cycleTrackingAthleteOnly.test.ts (a source scan):
 *
 *   1. Only the listed files name sleep_opportunity_hours. A formula, readiness, hold, SHADOW,
 *      board, parent or export path that names it fails here.
 *   2. fatigue is a common word in this repo (a hold reason category, SHADOW cue words), so the
 *      column is pinned by what reads the check-in table: only the listed files name both
 *      athlete_check_ins and fatigue.
 *   3. No formula, readiness, training-hold, SHADOW, board or parent/family code imports the
 *      check-in module or the shared scales, except the readiness board's one ids-only reader.
 *      So nothing new can reach a baseline, a hold, a limit or a prompt through a sweep of the
 *      scale list either.
 *   4. ALLOWLISTS, so a reader whose path says nothing (a passbook, an export, a family feed)
 *      is caught too: only the listed files import the check-in module (which returns whole
 *      rows, both new answers included), and only the listed files name the table at all. A
 *      `select *` or `to_jsonb(c)` from it in a new file fails here even without the column names.
 *   5. The personal baseline (MVP-09) is still exactly its five items, and the "load up, wellness
 *      down" prompt still reads only energy and soreness.
 *
 * Widening a list here is a change somebody makes on purpose, in review. A parent read of either
 * field needs the owner's ruling first (question 2 of the plan). Not caught: a name assembled at
 * run time.
 */

import fs from 'node:fs';
import path from 'node:path';

import { CHECK_IN_BASELINE_METRICS } from './formulas/types';
import { WELLNESS_TREND_ITEMS } from './wellnessTrend';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const SCANNED_ROOTS = ['apps', 'packages', 'scripts', 'infra', '.github'];
const SKIPPED_DIRS = new Set(['node_modules', '.next', 'coverage', 'dist', 'build', 'out', 'test-results', 'playwright-report']);
const SOURCE = /\.(?:[cm]?[jt]sx?|sql|ps1|py|sh|ya?ml)$/;
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** The only non-test files that may name sleep_opportunity_hours. */
const MAY_NAME_SLEEP_OPPORTUNITY = new Set([
  'infra/azure/pilot_slice_postgres_athlete_recovery_checkin_measures_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-recovery-checkin-measures-migration.mjs',
  'apps/web/src/server/pilot/athleteCheckIns.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/app/api/pilot/athlete/check-in/route.ts',
  'apps/web/components/AthleteCheckInPanel.tsx',
  'apps/web/components/CoachWorkspace.tsx',
]);

/** The only non-test files that name both the check-in table and fatigue. */
const MAY_READ_CHECK_IN_FATIGUE = new Set([
  'infra/azure/pilot_slice_postgres_athlete_recovery_checkin_measures_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-recovery-checkin-measures-migration.mjs',
  'apps/web/src/server/pilot/athleteCheckIns.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/src/shared/wellnessScales.ts',
]);

/** Code that must never read a check-in answer: formulas, readiness, holds, SHADOW, board, parent/family. */
const PROTECTED = [
  /^apps\/web\/src\/server\/pilot\/formulas\//,
  /^apps\/web\/src\/server\/pilot\/[^/]*(?:[Rr]eadiness|[Tt]rainingHold|[Ss]hadow|[Bb]oard|[Pp]arent|[Gg]uardian|[Ff]amily)[^/]*$/,
  /^apps\/web\/app\/api\/pilot\/(?:parent|board|shadow|readiness|training-holds)\//,
  /^apps\/web\/app\/(?:parent|board)\//,
  /^apps\/web\/components\/[^/]*(?:Parent|Board|Readiness|Shadow|Family)[^/]*$/,
];

const MODULE = String.raw`[^'"]*\/(?:athleteCheckIns|wellnessScales)(?:\.[cm]?[jt]sx?)?['"]`;
const CHECK_IN_IMPORT = new RegExp(String.raw`from\s+['"]${MODULE}|import\(\s*['"]${MODULE}\s*\)|require\(\s*['"]${MODULE}\s*\)`);
/** The readiness board counts who checked in today, by id, and reads no answer. */
const READINESS_BOARD = 'apps/web/app/api/pilot/coach/readiness-board/route.ts';
const IDS_ONLY_IMPORT = /import\s*\{\s*listAthleteIdsCheckedInToday\s*\}\s*from\s*'@\/src\/server\/pilot\/athleteCheckIns';/;

/** The only non-test files that import the check-in module: the athlete's own route and the gym
 *  staff's reads, each behind requireRole and assertActorCanAccessAthlete. */
const MAY_IMPORT_CHECK_IN_MODULE = new Set([
  'apps/web/app/api/pilot/athlete/check-in/route.ts',
  'apps/web/app/api/pilot/coach/athlete-check-in/route.ts',
  'apps/web/app/api/pilot/coach/athlete-sleep-trend/route.ts',
  'apps/web/app/api/pilot/coach/learning-days/route.ts',
  READINESS_BOARD,
]);
const CHECK_IN_MODULE_IMPORT = /from\s+['"][^'"]*\/athleteCheckIns['"]|import\(\s*['"][^'"]*\/athleteCheckIns['"]\s*\)|require\(\s*['"][^'"]*\/athleteCheckIns['"]\s*\)/;

/** The only non-test files that name pilot.athlete_check_ins (code, comments, migrations). */
const MAY_NAME_THE_TABLE = new Set([
  // The migrations that build the table or point at it, and their runners.
  'infra/azure/pilot_slice_postgres_athlete_check_ins_migration.sql',
  'infra/azure/pilot_slice_postgres_athlete_check_in_measures_migration.sql',
  'infra/azure/pilot_slice_postgres_athlete_self_report_measures_migration.sql',
  'infra/azure/pilot_slice_postgres_athlete_recovery_checkin_measures_migration.sql',
  'infra/azure/pilot_slice_postgres_calibration_projects_migration.sql',
  'infra/azure/pilot_slice_postgres_session_run_athletes_migration.sql',
  'infra/azure/pilot_slice_postgres_confidence_entries_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-check-ins-migration.mjs',
  'apps/web/scripts/pilot-apply-athlete-check-in-measures-migration.mjs',
  'apps/web/scripts/pilot-apply-athlete-self-report-measures-migration.mjs',
  'apps/web/scripts/pilot-apply-athlete-recovery-checkin-measures-migration.mjs',
  // The module itself, and the readers that select only named columns other than the new two:
  // energy and soreness for the wellness prompt, created_at for session auto-close.
  'apps/web/src/server/pilot/athleteCheckIns.ts',
  'apps/web/src/server/pilot/wellnessTrend.ts',
  'apps/web/src/server/pilot/sessionAutoClose.ts',
  // Named in comments only.
  'apps/web/src/shared/wellnessScales.ts',
  'apps/web/src/server/pilot/sessionRunAthletes.ts',
  'apps/web/src/server/pilot/formulas/checkInBaseline.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/components/SessionScriptLiveDelivery.tsx',
  READINESS_BOARD,
]);

function sourcesUnder(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourcesUnder(full));
    else if (SOURCE.test(entry.name)) out.push(full);
  }
  return out;
}

const files = SCANNED_ROOTS.flatMap((root) => sourcesUnder(path.join(REPO_ROOT, root)))
  .map((full) => ({ full, relative: path.relative(REPO_ROOT, full).split(path.sep).join('/') }))
  .filter((file) => !TEST.test(file.relative));
const read = (file: { full: string }) => fs.readFileSync(file.full, 'utf8');

describe('the recovery fields reach only the check-in and its readers', () => {
  test('the scan reads the repository it claims to (a scan of nothing would pass)', () => {
    expect(files.length).toBeGreaterThan(1000);
    expect(files.some((file) => file.relative === 'apps/web/src/server/pilot/athleteCheckIns.ts')).toBe(true);
    expect(files.some((file) => /^apps\/web\/src\/server\/pilot\/formulas\//.test(file.relative))).toBe(true);
    // The protected set covers the code it names, so a pattern that matched nothing would show here.
    const protectedFiles = new Set(files.filter((file) => PROTECTED.some((pattern) => pattern.test(file.relative)))
      .map((file) => file.relative));
    for (const expected of [
      'apps/web/src/server/pilot/formulas/checkInBaseline.ts',
      'apps/web/src/server/pilot/trainingHolds.ts',
      'apps/web/src/server/pilot/boardSummary.ts',
      'apps/web/app/api/pilot/parent/body-mass/route.ts',
      'apps/web/components/ParentHub.tsx',
    ]) {
      expect({ expected, covered: protectedFiles.has(expected) }).toEqual({ expected, covered: true });
    }
  });

  test('only the listed files name sleep_opportunity_hours', () => {
    const naming = files
      .filter((file) => /sleep_opportunity_hours/.test(read(file)))
      .map((file) => file.relative)
      .sort();
    expect(naming).toEqual([...MAY_NAME_SLEEP_OPPORTUNITY].sort());
  });

  test('only the listed files name both the check-in table and fatigue', () => {
    const naming = files
      .filter((file) => {
        const source = read(file);
        return /athlete_check_ins/.test(source) && /\bfatigue\b/.test(source);
      })
      .map((file) => file.relative)
      .sort();
    for (const relative of naming) {
      expect({ relative, listed: MAY_READ_CHECK_IN_FATIGUE.has(relative) }).toEqual({ relative, listed: true });
    }
  });

  test('no formula, readiness, hold, SHADOW, board or parent code imports the check-in module or the scales', () => {
    const offenders = files
      .filter((file) => PROTECTED.some((pattern) => pattern.test(file.relative)))
      .filter((file) => CHECK_IN_IMPORT.test(read(file)))
      .map((file) => file.relative);
    expect(offenders).toEqual([]);

    // And none of them names either new column.
    const naming = files
      .filter((file) => PROTECTED.some((pattern) => pattern.test(file.relative)))
      .filter((file) => /sleep_opportunity/.test(read(file)) || /athlete_check_ins[\s\S]*\bfatigue\b|\bfatigue\b[\s\S]*athlete_check_ins/.test(read(file)))
      .map((file) => file.relative);
    expect(naming).toEqual([]);
  });

  test('only the listed files import the check-in module, whatever their path says', () => {
    const importing = files
      .filter((file) => CHECK_IN_MODULE_IMPORT.test(read(file)))
      .map((file) => file.relative)
      .sort();
    expect(importing).toEqual([...MAY_IMPORT_CHECK_IN_MODULE].sort());
  });

  test('only the listed files name the check-in table at all', () => {
    const naming = files
      .filter((file) => /athlete_check_ins/.test(read(file)))
      .map((file) => file.relative)
      .sort();
    expect(naming).toEqual([...MAY_NAME_THE_TABLE].sort());
  });

  test('the readers that name the table select none of the new answers', () => {
    for (const relative of ['apps/web/src/server/pilot/wellnessTrend.ts', 'apps/web/src/server/pilot/sessionAutoClose.ts']) {
      const source = fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8');
      expect({ relative, star: /select\s+(?:\w+\.)?\*|to_jsonb\(|row_to_json\(/i.test(source) })
        .toEqual({ relative, star: false });
      expect({ relative, names: /sleep_opportunity|\bfatigue\b/.test(source) }).toEqual({ relative, names: false });
    }
  });

  test('the readiness board takes only the ids-only reader from the check-in module', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, READINESS_BOARD), 'utf8');
    expect(source).toMatch(IDS_ONLY_IMPORT);
    expect(source).not.toMatch(/wellnessScales|sleep_opportunity|\bfatigue\b/);
  });
});

describe('nothing new feeds the baseline or the wellness prompt', () => {
  test('the personal baseline (MVP-09) is exactly its five items', () => {
    expect(CHECK_IN_BASELINE_METRICS.map((metric) => metric.metricKey))
      .toEqual(['sleep_hours', 'energy', 'soreness', 'stress', 'mood']);
  });

  test('the "load up, wellness down" prompt reads only energy and soreness (OD-2026-10-04-015)', () => {
    expect([...WELLNESS_TREND_ITEMS]).toEqual(['energy', 'soreness']);
  });
});
