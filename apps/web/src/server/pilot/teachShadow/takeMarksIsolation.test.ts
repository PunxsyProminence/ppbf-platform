// Lane PUNCH-1, PR 1b: the source guard on the boxer groups, the form of the
// guard in calibration/bodyPoints.test.ts.
//
// A boxer group is a letter a coach gives a person on teaching footage, and it
// is never joined to who that person is. The restricted participant link "is
// never a model input" (capture-participants migration header, TS-ANON-01),
// and teaching footage is never used to "assess, coach or report on the person
// in it" (OD-2026-09-28-006). So three lines:
//
// 1. No runtime file but takeMarks.ts names the boxer-group tables or the
//    columns that point at them (migrations, their runner and tests may, and
//    calibration/gold.ts the held-out table and the two fighter columns only,
//    writing no take, PR 7b-1). 8b's export module, trainingExport.ts, joins
//    the groups by name and is allowed here by name (PR 8b-1); it writes no
//    take or group either.
// 2. No runtime file that names them names a participant table or the
//    athletes table.
// 3. Only the routes that read or write marks import takeMarks.ts, and none
//    of them names a participant table or the athletes table (the importer
//    check of bodyPoints.test.ts). A file that only checks a value against
//    the fixed lists imports cameraFacts.ts instead, which names no table.
//
// Names are matched in any letter case, across apps/ and packages/, in code
// and JSON. WHAT THIS CANNOT SEE: a name built from pieces at runtime ("teach_"
// + "boxer_groups"), or a query reaching the columns through `select *` in a
// file that names neither the columns nor this module. Review has to catch
// those; this guard catches the ordinary ways.

import fs from 'node:fs';
import path from 'node:path';

// teach_heldout_boxer_groups (calibration-gold-body-points, 7a) holds a boxer out of training: it
// is a boxer-group table too, and its name does not contain 'teach_boxer_groups'.
const GROUP_NAMES = [
  'teach_boxer_groups',
  'teach_heldout_boxer_groups',
  'fighter_1_boxer_group_id',
  'fighter_2_boxer_group_id',
  'adults_only_confirmed_at',
];
const MAY_NAME_GROUPS = new Set([
  'apps/web/src/server/pilot/teachShadow/takeMarks.ts',
  // Its readiness check reads the catalog for the table, columns and keys; it reads no rows.
  'apps/web/scripts/pilot-apply-capture-take-marks-migration.mjs',
  // 7a: its readiness reads the catalog for the held-out table's key into the groups; it reads no rows.
  'apps/web/scripts/pilot-apply-calibration-gold-body-points-migration.mjs',
  // 8b-1: the governed export reads a take's marks and the held-out table to choose and split takes; it writes neither.
  'apps/web/src/server/pilot/teachShadow/trainingExport.ts',
]);
// Files that may name some of the names, and only these. 7b-1: gold.ts writes the held-out table and reads a
// take's two fighter columns, to hold a boxer's takes out of training; never the group table or the adults-only mark.
const GOLD = 'apps/web/src/server/pilot/calibration/gold.ts';
const MAY_NAME_SOME_GROUPS = new Map([[GOLD, ['teach_heldout_boxer_groups', 'fighter_1_boxer_group_id', 'fighter_2_boxer_group_id']]]);
const PERSON_TABLES = [
  /\bcapture_participants\b/i,
  /\bvideo_capture_participants\b/i,
  /\brecording_session_participants\b/i,
  /\bathletes\b/i,
];
// The routes that read or write marks.
const MAY_IMPORT_TAKE_MARKS = new Set([
  'apps/web/app/api/pilot/teach-shadow/boxer-groups/route.ts',
  // 1c: the take and file marks on the capture screen.
  'apps/web/app/api/pilot/video/capture-session/route.ts',
  // 2b: the marks and file facts on the released list (the cut screen and the
  // Teach Shadow home), and the angle on the held list (2a-Q1 A).
  'apps/web/app/api/pilot/teach-shadow/held/route.ts',
  'apps/web/app/api/pilot/teach-shadow/released/route.ts',
  // 7b-2: the held-out boxers by letter (boxerGroupLabel through listBoxerGroups; Q7 A).
  'apps/web/app/api/pilot/calibration/held-out-boxers/route.ts',
]);
const IMPORTS_TAKE_MARKS = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"][^'"]*\/takeMarks(?:\.[cm]?[jt]sx?)?['"]/;

function walk(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts|cts|mjs|cjs|js|jsx|json)$/.test(entry.name) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name)) out.push(full);
  }
}

const repoRoot = path.resolve(__dirname, '../../../../../..');
const files: string[] = [];
walk(path.join(repoRoot, 'apps'), files);
walk(path.join(repoRoot, 'packages'), files);
const relative = (file: string) => path.relative(repoRoot, file).replaceAll('\\', '/');
const namesGroups = (text: string, allowed: string[] = []) => {
  const lower = text.toLowerCase();
  return GROUP_NAMES.some((name) => !allowed.includes(name) && lower.includes(name));
};
const namesPerson = (text: string) => PERSON_TABLES.some((table) => table.test(text));

describe('only takeMarks.ts names the boxer groups, and it never names who a person is', () => {
  test('the walk covers the app, the module and the capture code', () => {
    expect(files.length).toBeGreaterThan(500);
    const walked = files.map(relative);
    expect(walked).toContain('apps/web/src/server/pilot/teachShadow/takeMarks.ts');
    expect(walked).toContain('apps/web/src/server/pilot/captureSessions.ts');
    expect(walked).toContain('apps/web/src/server/pilot/captureParticipants.ts');
    expect(walked).toContain('apps/web/src/server/pilot/apiRouteInventory.json');
    expect(walked.some((file) => file.startsWith('apps/research-bridge/'))).toBe(true);
    expect(walked.some((file) => file.startsWith('packages/'))).toBe(true);
  });

  test('no other runtime file names the boxer-group table or its columns', () => {
    const offenders = files
      .filter((file) => namesGroups(fs.readFileSync(file, 'utf8'), MAY_NAME_SOME_GROUPS.get(relative(file))))
      .map(relative)
      .filter((file) => !MAY_NAME_GROUPS.has(file));
    expect(offenders).toEqual([]);
    // gold.ts names each of its three, so its allowance cannot go stale, and writes no take or group.
    const gold = fs.readFileSync(path.join(repoRoot, GOLD), 'utf8').toLowerCase();
    for (const name of MAY_NAME_SOME_GROUPS.get(GOLD) ?? []) expect(gold).toContain(name);
    expect(gold).not.toMatch(/\b(?:update|insert\s+into|delete\s+from)\s+pilot\.(?:capture_takes|teach_boxer_groups)\b/);
    const trainingExport = fs.readFileSync(path.join(repoRoot, 'apps/web/src/server/pilot/teachShadow/trainingExport.ts'), 'utf8').toLowerCase();
    expect(trainingExport).not.toMatch(/\b(?:update|insert\s+into|delete\s+from)\s+pilot\.(?:capture_takes|teach_boxer_groups|teach_heldout_boxer_groups)\b/);
  });

  test('no runtime file that names them names a participant table or the athletes table', () => {
    const offenders = files
      .filter((file) => {
        const text = fs.readFileSync(file, 'utf8');
        return namesGroups(text) && namesPerson(text);
      })
      .map(relative);
    expect(offenders).toEqual([]);
    // The allowed files really do name the groups, so the line above is not empty by accident.
    for (const file of MAY_NAME_GROUPS) expect(namesGroups(fs.readFileSync(path.join(repoRoot, file), 'utf8'))).toBe(true);
  });

  test('only the routes that read or write marks import takeMarks.ts, and none of them names who a person is', () => {
    const importers = files.filter((file) => IMPORTS_TAKE_MARKS.test(fs.readFileSync(file, 'utf8'))).map(relative);
    expect(importers.filter((file) => !MAY_IMPORT_TAKE_MARKS.has(file))).toEqual([]);
    expect(importers.filter((file) => namesPerson(fs.readFileSync(path.join(repoRoot, file), 'utf8')))).toEqual([]);
    // Each allowed importer really imports it, so the allow-list cannot go stale.
    expect([...MAY_IMPORT_TAKE_MARKS].sort()).toEqual([...new Set(importers)].sort());
  });

  test('the checks match the ways a name is written', () => {
    expect(namesGroups('select * from pilot.TEACH_BOXER_GROUPS')).toBe(true);
    expect(namesGroups('join pilot.Teach_Heldout_Boxer_Groups h using (boxer_group_id)')).toBe(true);
    expect(namesPerson('JOIN pilot.Athletes a')).toBe(true);
    for (const line of [
      "import { readTakeMarks } from '@/src/server/pilot/teachShadow/takeMarks';",
      "import { readTakeMarks } from '../teachShadow/takeMarks.ts';",
      "const m = await import('./takeMarks');",
      "const m = require('../../src/server/pilot/teachShadow/takeMarks');",
    ]) {
      expect(IMPORTS_TAKE_MARKS.test(line)).toBe(true);
    }
    expect(IMPORTS_TAKE_MARKS.test("import { isCameraAngle } from '@/src/server/pilot/teachShadow/cameraFacts';")).toBe(false);
  });
});
