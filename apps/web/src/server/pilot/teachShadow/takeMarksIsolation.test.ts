// Lane PUNCH-1, PR 1b: the source guard on the boxer groups, the form of the
// guard in calibration/bodyPoints.test.ts.
//
// A boxer group is a letter a coach gives a person on teaching footage, and it
// is never joined to who that person is. The restricted participant link "is
// never a model input" (capture-participants migration header, TS-ANON-01),
// and teaching footage is never used to "assess, coach or report on the person
// in it" (OD-2026-09-28-006). So two lines, so that a join cannot arrive
// without a change that shows up here:
//
// 1. No runtime file but takeMarks.ts names the boxer-group table or the
//    columns that point at it (migrations, their runner and tests may). 8b's
//    export module, which joins the groups by name, adds itself here by name.
// 2. No runtime file that names them names a participant table or the
//    athletes table.

import fs from 'node:fs';
import path from 'node:path';

const GROUP_NAMES = ['teach_boxer_groups', 'fighter_1_boxer_group_id', 'fighter_2_boxer_group_id', 'adults_only_confirmed_at'];
const MAY_NAME_GROUPS = new Set([
  'apps/web/src/server/pilot/teachShadow/takeMarks.ts',
  // Its readiness check reads the catalog for the table, columns and keys; it reads no rows.
  'apps/web/scripts/pilot-apply-capture-take-marks-migration.mjs',
]);
const PERSON_TABLES = [
  /\bcapture_participants\b/,
  /\bvideo_capture_participants\b/,
  /\brecording_session_participants\b/,
  /\bathletes\b/,
];

function walk(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/.test(entry.name) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name)) out.push(full);
  }
}

const repoRoot = path.resolve(__dirname, '../../../../../..');
const files: string[] = [];
walk(path.join(repoRoot, 'apps', 'web'), files);
walk(path.join(repoRoot, 'packages'), files);
const relative = (file: string) => path.relative(repoRoot, file).replaceAll('\\', '/');
const namesGroups = (text: string) => GROUP_NAMES.some((name) => text.includes(name));

describe('only takeMarks.ts names the boxer groups, and it never names who a person is', () => {
  test('the walk covers the app, the module and the capture code', () => {
    expect(files.length).toBeGreaterThan(500);
    const walked = files.map(relative);
    expect(walked).toContain('apps/web/src/server/pilot/teachShadow/takeMarks.ts');
    expect(walked).toContain('apps/web/src/server/pilot/captureSessions.ts');
    expect(walked).toContain('apps/web/src/server/pilot/captureParticipants.ts');
  });

  test('no other runtime file names the boxer-group table or its columns', () => {
    const offenders = files
      .filter((file) => namesGroups(fs.readFileSync(file, 'utf8')))
      .map(relative)
      .filter((file) => !MAY_NAME_GROUPS.has(file));
    expect(offenders).toEqual([]);
  });

  test('no runtime file that names them names a participant table or the athletes table', () => {
    const offenders = files
      .filter((file) => {
        const text = fs.readFileSync(file, 'utf8');
        return namesGroups(text) && PERSON_TABLES.some((table) => table.test(text));
      })
      .map(relative);
    expect(offenders).toEqual([]);
    // The allowed files really do name the groups, so the line above is not empty by accident.
    for (const file of MAY_NAME_GROUPS) expect(namesGroups(fs.readFileSync(path.join(repoRoot, file), 'utf8'))).toBe(true);
  });
});
