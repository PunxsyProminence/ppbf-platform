// The pure half of bodyPoints.ts, and the one line the whole module exists to
// hold: nothing but this module reads the body-point tables.
//
// Everything that touches the database is in
// calibrationBodyPointsModule.pg.test.ts against a real Postgres.

import fs from 'node:fs';
import path from 'node:path';

import { AnnotationSetSubmittedError } from './annotations';
import { resolveMomentTiming, translateDatabaseRefusal } from './bodyPoints';

const PUNCH_WITH_CONTACT = { event_class: 'punch', start_ms: 1_000, end_ms: 1_400, contact_ms: 1_250 };
const MISSED_PUNCH = { event_class: 'punch', start_ms: 1_000, end_ms: 1_400, contact_ms: null };
const DEFENSE = { event_class: 'defense', start_ms: 1_000, end_ms: 1_400, contact_ms: null };
const DEFENSE_WITH_CONTACT = { event_class: 'defense', start_ms: 1_000, end_ms: 1_400, contact_ms: 1_300 };

describe('resolveMomentTiming: the server says when a moment is', () => {
  test('start and end are the event\'s own edges', () => {
    expect(resolveMomentTiming(PUNCH_WITH_CONTACT, 'start', undefined)).toEqual({ momentKind: 'start', observationMs: 1_000 });
    expect(resolveMomentTiming(PUNCH_WITH_CONTACT, 'end', null)).toEqual({ momentKind: 'end', observationMs: 1_400 });
  });

  test('a time sent for start or end is refused, not ignored', () => {
    expect(() => resolveMomentTiming(PUNCH_WITH_CONTACT, 'start', 1_000)).toThrow('Missing observation_ms');
    expect(() => resolveMomentTiming(DEFENSE, 'end', 1_400)).toThrow('Missing observation_ms');
  });

  test('the middle is the contact time whenever the event has one, punch or defence', () => {
    expect(resolveMomentTiming(PUNCH_WITH_CONTACT, 'middle', undefined)).toEqual({ momentKind: 'contact', observationMs: 1_250 });
    expect(resolveMomentTiming(DEFENSE_WITH_CONTACT, 'middle', undefined)).toEqual({ momentKind: 'contact', observationMs: 1_300 });
    expect(() => resolveMomentTiming(PUNCH_WITH_CONTACT, 'middle', 1_250)).toThrow('do not send a time');
  });

  test('a missed punch takes a coach-picked full extension inside the event', () => {
    expect(resolveMomentTiming(MISSED_PUNCH, 'middle', 1_200)).toEqual({ momentKind: 'full_extension', observationMs: 1_200 });
    expect(resolveMomentTiming(MISSED_PUNCH, 'middle', 1_000)).toEqual({ momentKind: 'full_extension', observationMs: 1_000 });
    expect(() => resolveMomentTiming(MISSED_PUNCH, 'middle', undefined)).toThrow('full extension');
    expect(() => resolveMomentTiming(MISSED_PUNCH, 'middle', 999)).toThrow('within the event');
    expect(() => resolveMomentTiming(MISSED_PUNCH, 'middle', 1_401)).toThrow('within the event');
    expect(() => resolveMomentTiming(MISSED_PUNCH, 'middle', 1_200.5)).toThrow('Missing observation_ms');
  });

  test('a defence with no contact takes a coach-picked furthest point', () => {
    expect(resolveMomentTiming(DEFENSE, 'middle', 1_399)).toEqual({ momentKind: 'furthest_point', observationMs: 1_399 });
    expect(() => resolveMomentTiming(DEFENSE, 'middle', null)).toThrow('furthest point');
  });
});

describe('the database\'s refusals come back in the repo\'s shapes', () => {
  // The shape pg raises: message = the trigger's text, code = the SQLSTATE,
  // constraint = the constraint's name. Each branch is driven here because
  // the pg suite can reach only the ones a test can race.
  function pgError(message: string, code?: string, constraint?: string) {
    return Object.assign(new Error(message), { code, constraint });
  }
  function translated(error: unknown): { name: string; message: string; status?: number; code?: string } {
    try {
      translateDatabaseRefusal(error);
    } catch (thrown) {
      const e = thrown as { name: string; message: string; status?: number; code?: string };
      return { name: e.name, message: e.message, status: e.status, code: e.code };
    }
    throw new Error('did not throw');
  }

  test('a submission that won the race is the submitted refusal', () => {
    expect(translated(pgError('CALIBRATION_ANNOTATION_SET_SUBMITTED', 'P0001'))).toMatchObject({ name: AnnotationSetSubmittedError.name });
  });

  test('the version gate and the version\'s point list', () => {
    expect(translated(pgError('CALIBRATION_BODY_POINTS_NOT_IN_THIS_VERSION', '23514'))).toMatchObject({ status: 403, message: expect.stringMatching(/^Forbidden/) });
    expect(translated(pgError('CALIBRATION_BODY_POINT_NOT_IN_THIS_VERSION', '23514'))).toMatchObject({ message: expect.stringMatching(/^Missing point_code/) });
  });

  test('an event changed under a moment, an occupied slot, a deadlock: 409', () => {
    expect(translated(pgError('CALIBRATION_BODY_MOMENT_KIND_NOT_THIS_EVENT', '23514'))).toMatchObject({ status: 409, code: 'CALIBRATION_BODY_MOMENT_EVENT_CHANGED' });
    expect(translated(pgError('duplicate key value', '23505', 'pilot_calibration_body_moments_one_per_slot'))).toMatchObject({ status: 409, code: 'CALIBRATION_BODY_MOMENT_SLOT_TAKEN' });
    expect(translated(pgError('deadlock detected', '40P01'))).toMatchObject({ status: 409, code: 'CALIBRATION_BODY_POINTS_WRITE_RACE' });
    expect(translated(pgError('could not serialize access', '40001'))).toMatchObject({ status: 409, code: 'CALIBRATION_BODY_POINTS_WRITE_RACE' });
  });

  test('a parent deleted under a write is Not found', () => {
    for (const constraint of [
      'pilot_calibration_body_moments_event_fk',
      'pilot_calibration_event_stance_labels_event_fk',
      'pilot_calibration_body_points_moment_fk',
    ]) {
      expect(translated(pgError('violates foreign key', '23503', constraint))).toMatchObject({ message: expect.stringMatching(/^Not found/) });
    }
  });

  test('anything else is rethrown as it came, for jsonError to hide', () => {
    const raw = pgError('connection to server at 10.0.0.1 lost', '08006');
    expect(() => translateDatabaseRefusal(raw)).toThrow(raw);
    const otherKey = pgError('duplicate key value', '23505', 'pilot_calibration_body_moments_pkey');
    expect(() => translateDatabaseRefusal(otherKey)).toThrow(otherKey);
    const otherFk = pgError('violates foreign key', '23503', 'pilot_calibration_body_moments_set_fk');
    expect(() => translateDatabaseRefusal(otherFk)).toThrow(otherFk);
  });
});

describe('only bodyPoints.ts reads the body-point tables, and only its routes read bodyPoints.ts', () => {
  // Two lines, so body points cannot become an input to gold.ts, an export or
  // a model without a change that shows up here: no runtime file but this
  // module names the three tables (migrations, their runners and tests may),
  // and no runtime file but the body-points routes imports the module.
  //
  // TWO EXCEPTIONS, each held to one name. The events route imports
  // eventHoldsBodyMarks, a yes-or-no on whether an event holds a moment or a
  // stance type, so that replacing an event cannot delete its marks by
  // cascade. The governed export (PR 8b-1, item 8, Q5 A) imports
  // listBodyDataForSet, to put submitted readings' points in its manifest.
  // Neither may import anything else from the module, and neither may name the
  // tables.
  const TABLES = ['calibration_body_moments', 'calibration_body_points', 'calibration_event_stance_labels'];
  const MAY_NAME_TABLES = new Set([
    'apps/web/src/server/pilot/calibration/bodyPoints.ts',
    // A comment naming the stance-label table; it holds no SQL.
    'apps/web/src/server/pilot/calibration/ontology.ts',
    'apps/web/scripts/pilot-apply-calibration-body-points-migration.mjs',
    'apps/web/scripts/pilot-apply-calibration-body-point-rules-migration.mjs',
    // Its readiness names the body-point guard functions (to check they know
    // boxing-ontology-0.5); it reads no body-point table.
    'apps/web/scripts/pilot-apply-calibration-received-punch-migration.mjs',
  ]);
  const MAY_IMPORT_MODULE = /^apps\/web\/app\/api\/pilot\/calibration\/body-points\//;
  const EVENTS_ROUTE = 'apps/web/app/api/pilot/calibration/events/route.ts';
  const TRAINING_EXPORT = 'apps/web/src/server/pilot/teachShadow/trainingExport.ts';
  const PINNED_IMPORTERS = new Map([
    [EVENTS_ROUTE, '{ eventHoldsBodyMarks }'],
    [TRAINING_EXPORT, '{ listBodyDataForSet }'],
  ]);
  // As wide as takeMarksIsolation.test.ts's: from, import(), require, with or without a suffix.
  const IMPORTS_MODULE = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"][^'"]*\/bodyPoints(?:\.[cm]?[jt]sx?)?['"]/;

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
  // In lower case anywhere, or in any letter case as a word (PostgreSQL folds an unquoted name to lower case). The
  // word bound keeps out an error code that contains a name, such as CALIBRATION_BODY_POINTS_INCOMPLETE.
  const TABLE_WORDS = TABLES.map((table) => new RegExp(`\\b${table}\\b`, 'i'));
  const namesTable = (text: string) => TABLES.some((table) => text.includes(table)) || TABLE_WORDS.some((word) => word.test(text));

  test('the walk covers the app', () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files.map(relative)).toContain('apps/web/src/server/pilot/calibration/gold.ts');
  });

  test('the table check matches the ways a name is written, and not an error code that contains one', () => {
    expect(namesTable('select count(*) from pilot.calibration_body_points')).toBe(true);
    expect(namesTable('select count(*) from pilot.Calibration_Body_Points')).toBe(true);
    expect(namesTable('JOIN PILOT.CALIBRATION_EVENT_STANCE_LABELS s')).toBe(true);
    expect(namesTable("if (dbError.message === 'CALIBRATION_BODY_POINTS_INCOMPLETE') {")).toBe(false);
    expect(namesTable("if (refusal.code === 'CALIBRATION_BODY_POINTS_WRITE_RACE') {")).toBe(false);
  });

  test('no other runtime file names the tables', () => {
    const offenders = files
      .filter((file) => namesTable(fs.readFileSync(file, 'utf8')))
      .map(relative)
      .filter((file) => !MAY_NAME_TABLES.has(file));
    expect(offenders).toEqual([]);
  });

  // Whose body points a gold record took (calibration-gold-body-points, PR 7a):
  // only its migration's runner and gold.ts, which writes it at promotion (PR
  // 7b-1), name the table. gold.ts still names none of the three tables above
  // and does not import this module (the lines above and below hold that, for
  // a name in lower case, or in any case as a word, and any from, import() or
  // require of the module; not for a name built from pieces). A
  // later PR that reads it adds its file here by name: the governed export
  // (PR 8b-1) reads it, for whose body points a gold record took. This line has its own,
  // wider walk, as takeMarksIsolation.test.ts does: all of apps/ (an export or
  // a bridge outside apps/web) and packages/, JSON too, matched in any letter
  // case.
  const GOLD_READINGS = 'calibration_gold_body_readings';
  const MAY_NAME_GOLD_READINGS = new Set([
    'apps/web/scripts/pilot-apply-calibration-gold-body-points-migration.mjs',
    'apps/web/src/server/pilot/calibration/gold.ts',
    'apps/web/src/server/pilot/teachShadow/trainingExport.ts',
  ]);

  function walkWide(dir: string, out: string[]): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkWide(full, out);
      else if (/\.(ts|tsx|mts|cts|mjs|cjs|js|jsx|json)$/.test(entry.name) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name)) out.push(full);
    }
  }
  const wideFiles: string[] = [];
  walkWide(path.join(repoRoot, 'apps'), wideFiles);
  walkWide(path.join(repoRoot, 'packages'), wideFiles);

  test('no runtime file in apps/ or packages/ but its migration runner and gold.ts name the gold readings table, in any case', () => {
    const walked = wideFiles.map(relative);
    expect(walked).toContain('apps/web/src/server/pilot/apiRouteInventory.json');
    expect(walked.some((file) => file.startsWith('apps/research-bridge/'))).toBe(true);
    const naming = wideFiles
      .filter((file) => fs.readFileSync(file, 'utf8').toLowerCase().includes(GOLD_READINGS))
      .map(relative);
    expect(naming.sort()).toEqual([...MAY_NAME_GOLD_READINGS].sort());
  });

  test('no runtime file outside the body-points routes imports the module, the two pinned importers apart', () => {
    const offenders = files
      .filter((file) => IMPORTS_MODULE.test(fs.readFileSync(file, 'utf8')))
      .map(relative)
      .filter((file) => !MAY_IMPORT_MODULE.test(file) && !PINNED_IMPORTERS.has(file));
    expect(offenders).toEqual([]);
  });

  test.each([...PINNED_IMPORTERS])('%s takes one function from the module, %s, and nothing else', (file, named) => {
    const text = fs.readFileSync(path.join(repoRoot, file), 'utf8');
    const taken = [...text.matchAll(/import\s+([^;]*?)\s+from\s+['"][^'"]*\/bodyPoints['"]/g)]
      .map((match) => match[1].replace(/\s+/g, ' '));
    expect(taken).toEqual([named]);
    // No other way in (a re-export, require(), a dynamic import()): that one
    // import line is the only place the module's path appears in the file.
    expect(text.match(/\/bodyPoints['"`]/g)).toHaveLength(1);
  });
});
