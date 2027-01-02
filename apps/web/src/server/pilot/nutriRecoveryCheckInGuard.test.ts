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
  // NUTRI-1 PR 11b: the narrow parent reader (exactly three check-in columns) and the parent's read-only card.
  'apps/web/src/server/pilot/youthRecoveryRead.ts',
  'apps/web/components/ParentRecoveryCard.tsx',
]);

/** The only non-test files that name both the check-in table and fatigue. */
const MAY_READ_CHECK_IN_FATIGUE = new Set([
  // N2-8a part 2b: the rules loader has its own check-in reader (four named columns, no wildcard select, no sleep-opportunity answer), as the plan's 8a row says.
  'apps/web/src/server/pilot/nutritionRecoveryRules.ts',
  'infra/azure/pilot_slice_postgres_athlete_recovery_checkin_measures_migration.sql',
  'apps/web/scripts/pilot-apply-athlete-recovery-checkin-measures-migration.mjs',
  'apps/web/src/server/pilot/athleteCheckIns.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/src/shared/wellnessScales.ts',
  'apps/web/src/server/pilot/youthRecoveryRead.ts',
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

/**
 * NUTRI-1 PR 11b (OD-2026-12-16-005 ruling 2): the ONE parent-side file that may name sleep_opportunity_hours, the
 * parent's read-only recovery card. It is protected by its name (components/*Parent*), so this named exemption, not
 * its file name, is what the tests below hold it to: it imports neither the check-in module nor the scales, and it
 * names none of the answers a parent must never read. The route (app/api/pilot/parent/athlete-recovery) names no
 * answer at all and is not exempt from anything. The narrow reader, youthRecoveryRead.ts, is deliberately not named
 * "parent" and has its own test (exactly three columns).
 */
const PARENT_CARD_EXEMPT = new Set(['apps/web/components/ParentRecoveryCard.tsx']);
const PARENT_RECOVERY_ROUTE = 'apps/web/app/api/pilot/parent/athlete-recovery/route.ts';
const PARENT_RECOVERY_READER = 'apps/web/src/server/pilot/youthRecoveryRead.ts';
/** Source without comments: the words above may be explained in a comment; they may not be named in code. */
const codeOnly = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
/** The check-in answers (and baseline words) a parent never reads. */
const NEVER_A_PARENT_FIELD = /\b(?:energy|soreness|sleep_hours|stress|mood|motivation|focus|hydration|nutrition_compliance|mental_clarity|note|baseline|readiness|check_in_answers)\b/;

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
  // N2-8a part 2b: the same reader.
  'apps/web/src/server/pilot/nutritionRecoveryRules.ts',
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
  // SHADOW-RES-1: staff-only results read, design 7.1; selects the day and energy only.
  'apps/web/src/server/pilot/gapOutcomeResults.ts',
  'apps/web/src/server/pilot/sessionAutoClose.ts',
  // NUTRI-1 PR 11b: the parent's narrow reader selects exactly three columns (tested below).
  'apps/web/src/server/pilot/youthRecoveryRead.ts',
  // Named in comments only.
  'apps/web/src/shared/wellnessScales.ts',
  'apps/web/src/server/pilot/sessionRunAthletes.ts',
  'apps/web/src/server/pilot/formulas/checkInBaseline.ts',
  'apps/web/src/server/pilot/privacyTiers.ts',
  'apps/web/components/SessionScriptLiveDelivery.tsx',
  // The walk script's read-back (e2e-walk): it reads the made-up people of the offline copy, and never ships.
  'apps/web/e2e-walk/readBack.ts',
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

    // And none of them names either new column, except the one named exemption (tested below).
    const naming = files
      .filter((file) => PROTECTED.some((pattern) => pattern.test(file.relative)))
      .filter((file) => !PARENT_CARD_EXEMPT.has(file.relative))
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
    for (const relative of [
      'apps/web/src/server/pilot/wellnessTrend.ts',
      'apps/web/src/server/pilot/sessionAutoClose.ts',
      'apps/web/src/server/pilot/gapOutcomeResults.ts',
    ]) {
      const source = fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8');
      expect({ relative, star: /select\s+(?:\w+\.)?\*|to_jsonb\(|row_to_json\(/i.test(source) })
        .toEqual({ relative, star: false });
      expect({ relative, names: /sleep_opportunity|\bfatigue\b/.test(source) }).toEqual({ relative, names: false });
    }
  });

  test('the parent recovery card is the one named exemption, and it reads only what a parent may', () => {
    expect([...PARENT_CARD_EXEMPT]).toEqual(['apps/web/components/ParentRecoveryCard.tsx']);
    const card = files.find((file) => file.relative === 'apps/web/components/ParentRecoveryCard.tsx');
    expect(card).toBeDefined();
    const source = codeOnly(read(card as { full: string }));
    // It is protected by name, which is why the exemption has to be named.
    expect(PROTECTED.some((pattern) => pattern.test('apps/web/components/ParentRecoveryCard.tsx'))).toBe(true);
    expect(CHECK_IN_IMPORT.test(source)).toBe(false);
    expect(CHECK_IN_MODULE_IMPORT.test(source)).toBe(false);
    expect(source).not.toMatch(NEVER_A_PARENT_FIELD);
    expect(source).not.toMatch(/\.(?:post|put|patch|delete)\b|method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/i);
    // It does name the two fields and takes the words from the small anchors file.
    expect(source).toMatch(/sleep_opportunity_hours/);
    expect(source).toMatch(/shared\/fatigueAnchors/);
  });

  test('the parent route and the narrow reader import no check-in module, scales, formula or SHADOW code', () => {
    for (const relative of [PARENT_RECOVERY_ROUTE, PARENT_RECOVERY_READER]) {
      const source = codeOnly(fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8'));
      expect({ relative, checkIn: CHECK_IN_IMPORT.test(source) || CHECK_IN_MODULE_IMPORT.test(source) })
        .toEqual({ relative, checkIn: false });
      expect({ relative, forbidden: /from\s+['"][^'"]*\/(?:formulas|shadow|wellnessTrend|readiness)[^'"]*['"]/i.test(source) })
        .toEqual({ relative, forbidden: false });
    }
    // The route names none of the check-in answers at all; it only passes the reader's result through.
    const route = codeOnly(fs.readFileSync(path.join(REPO_ROOT, PARENT_RECOVERY_ROUTE), 'utf8'));
    expect(route).not.toMatch(/sleep_opportunity|\bfatigue\b|athlete_check_ins/);
    expect(route).not.toMatch(NEVER_A_PARENT_FIELD);
  });

  test('the narrow reader selects exactly three check-in columns and never a star', () => {
    const source = codeOnly(fs.readFileSync(path.join(REPO_ROOT, PARENT_RECOVERY_READER), 'utf8'));
    expect(/select\s+(?:\w+\.)?\*|to_jsonb\(|row_to_json\(/i.test(source)).toBe(false);
    const selects = [...source.matchAll(/select\s+([\s\S]*?)\s+from\s+pilot\.athlete_check_ins/gi)];
    expect(selects).toHaveLength(1);
    const columns = selects[0][1].split(',').map((column) => column.trim().replace(/\s+/g, ' '));
    expect(columns).toEqual([
      'checked_in_on::text as day',
      'sleep_opportunity_hours::float8 as sleep_opportunity_hours',
      'fatigue',
    ]);
    expect(source).not.toMatch(NEVER_A_PARENT_FIELD);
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
