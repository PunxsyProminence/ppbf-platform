// Convention gate for a family barrier report's "handled" mark (lane COACHNEED-1, PR c; review
// finding 23B-F5; the permission line approved on #2677). Shaped on
// reachedOutMarksWriters.convention.test.ts.
//
// barrierReportHandledMarks.ts is where a mark is refused for a caller who is not staff here, a
// note that is not a barrier report of this gym, or an athlete the caller may not read; its
// setBarrierReportHandled trusts its caller for all three. So only the barrier-reports route may
// import the module, and only the module, intake.ts (the inbox's open-first order, a read) and
// privacyTiers.ts (the public-surface denylist) may name the table in their own text, or a new
// route could write marks around those checks.
//
// WHAT IT IS AND IS NOT. A source check over every shipped file under app/, components/, lib/ and
// src/ (tests excluded). It proves which files import the module or name the table, not what any
// of them does; a table name assembled at run time is not caught.

import fs from 'node:fs';
import path from 'node:path';

const WEB_DIR = path.resolve(__dirname, '../../..');

function filesUnder(dir: string, keep: (file: string) => boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(full, keep));
    else if (keep(full)) found.push(full);
  }
  return found;
}

const relative = (file: string) => path.relative(WEB_DIR, file).split(path.sep).join('/');
const source = (file: string) => fs.readFileSync(file, 'utf8');
const isSource = (file: string) => /\.[cm]?[jt]sx?$/.test(file) && !/\.test\.[a-z]+$/.test(file);

const ALL_SOURCE = ['app', 'components', 'lib', 'src'].flatMap((dir) => filesUnder(path.join(WEB_DIR, dir), isSource));

/** An import, re-export or require of the module, by any relative or alias path, either quote style. */
const IMPORTS_MODULE = /\bbarrierReportHandledMarks(\.[cm]?[jt]sx?)?['"]/;
const NAMES_TABLE = /barrier_report_handled_marks/;

describe('COACHNEED-1 PR c: the handled mark is written only through the barrier-reports route', () => {
  it('the sweep reads the files it claims to (it has not gone blind)', () => {
    expect(ALL_SOURCE.length).toBeGreaterThan(500);
    const all = ALL_SOURCE.map(relative);
    for (const file of [
      'src/server/pilot/barrierReportHandledMarks.ts',
      'app/api/pilot/coach/barrier-reports/route.ts',
      'src/server/pilot/intake.ts',
      'src/server/pilot/privacyTiers.ts',
    ]) {
      expect(all).toContain(file);
    }
  });

  it('only the barrier-reports route imports the module', () => {
    expect(ALL_SOURCE.filter((file) => IMPORTS_MODULE.test(source(file))).map(relative).sort())
      .toEqual(['app/api/pilot/coach/barrier-reports/route.ts']);
  });

  // loginLeavesGym.ts lists it among the tables a one-gym purge cannot clear, and only asks whether a login is named there.
  it('only the module, the inbox read, the privacy denylist and the one-gym deletion name the table', () => {
    expect(ALL_SOURCE.filter((file) => NAMES_TABLE.test(source(file))).map(relative).sort()).toEqual([
      'src/server/pilot/barrierReportHandledMarks.ts',
      'src/server/pilot/intake.ts',
      'src/server/pilot/loginLeavesGym.ts',
      'src/server/pilot/privacyTiers.ts',
    ]);
  });

  it('the inbox read only reads the table: no insert, update or delete of it outside the module', () => {
    const intake = source(path.join(WEB_DIR, 'src/server/pilot/intake.ts'));
    expect(intake).not.toMatch(/(insert\s+into|update|delete\s+from)\s+pilot\.barrier_report_handled_marks/i);
  });
});
