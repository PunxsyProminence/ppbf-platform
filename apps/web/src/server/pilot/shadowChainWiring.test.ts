/**
 * SHADOW integration audit, 2026-12-24 (docs/current/SHADOW_INTEGRATION_AUDIT_2026-12-24.md): the breaks that are a
 * missing CALLER, which no database test can show. Each is a plain text scan of the non-test sources under apps/web, the
 * same instrument the audit's searches used, so the audit's "nothing calls this" lines are checked on every run instead
 * of being a one-day grep.
 *
 * It is here, not in shadowChainIntegration.pg.test.ts, because a change that only adds a screen does not run the
 * PostgreSQL suites (scripts/ci-classify-paths.mjs); this file runs with `npm test` on every code change.
 *
 * Per break, two cases named with its id (SIA-nn):
 *   "SIA-nn today"  the files that name the thing today, pinned as an equality, so a new caller is seen;
 *   test.failing    the state the audit's fix asks for. Jest reports it green while it fails and red once it passes:
 *                   replace both cases with a test of the new caller then.
 *
 * WHAT A SCAN CANNOT SHOW. It finds a name written in a source file. It does not show that the code runs, that a screen
 * is reachable, or that a call succeeds; and it misses a name built from pieces at run time, and anything outside
 * apps/web. A file that only mentions a name in a comment counts as naming it, which is why the pins are exact lists.
 */

import fs from 'node:fs';
import path from 'node:path';

const WEB_ROOT = path.resolve(__dirname, '../../..');

/** Every non-test .ts, .tsx and .mjs file under the given folders of apps/web, as paths from apps/web, sorted. */
function sources(roots: readonly string[], skip: readonly string[] = []): string[] {
  const found: string[] = [];
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(path.join(WEB_ROOT, folder), { withFileTypes: true })) {
      const relative = `${folder}/${entry.name}`;
      if (skip.some((prefix) => relative === prefix || relative.startsWith(`${prefix}/`))) continue;
      if (entry.isDirectory()) walk(relative);
      else if (/\.(ts|tsx|mjs)$/.test(entry.name) && !/\.test\.(ts|tsx|mjs)$/.test(entry.name)) found.push(relative);
    }
  };
  for (const root of roots) walk(root);
  return found.sort();
}

const naming = (files: readonly string[], needle: string) =>
  files.filter((file) => fs.readFileSync(path.join(WEB_ROOT, file), 'utf8').includes(needle));

// Screens and the code they load: everything a browser runs. Route handlers (app/api) are the callee side.
const CLIENT = sources(['app', 'components', 'lib', 'src/client', 'src/lib', 'src/shared'], ['app/api']);
// Everything that could call a server function or a route: the server modules, the route handlers and the scripts.
const SERVER = sources(['app', 'src', 'scripts']);

interface Probe {
  readonly id: string;
  /** The state the audit's fix asks for, as the expected-failure case is named. */
  readonly fixed: string;
  readonly needle: string;
  readonly files: readonly string[];
  /** The files that name it today. */
  readonly today: readonly string[];
}

const PROBES: readonly Probe[] = [
  {
    id: 'SIA-01',
    fixed: 'a screen besides the sampled-window form names the behaviour-names route, so a coach can add a name',
    needle: '/api/pilot/coach/behaviour-keys',
    files: CLIENT,
    // It reads the list (a GET) to fill the window form; it has no way to add to it.
    today: ['components/BehaviourSampleWindow.tsx'],
  },
  {
    id: 'SIA-02',
    fixed: 'a screen, job or script calls the knowledge-ladder writer route',
    needle: '/api/pilot/coach/knowledge-ladder',
    files: [...CLIENT, ...sources(['scripts'])],
    today: [],
  },
  {
    id: 'SIA-04',
    fixed: 'the lesson engine has a caller outside its own module',
    needle: 'evaluateValidatedAthleteLesson',
    files: SERVER,
    today: ['src/server/pilot/patterns/index.ts', 'src/server/pilot/patterns/lessons.ts'],
  },
  {
    id: 'SIA-04',
    fixed: 'the lesson-bar converter has a caller',
    needle: 'convertLessonBar',
    files: SERVER,
    today: ['src/server/pilot/lessonPolicyConverter.ts'],
  },
  {
    id: 'SIA-04',
    fixed: 'the intervention-ledger reader for lessons has a caller',
    needle: 'readLessonLedgerInputs',
    files: SERVER,
    today: ['src/server/pilot/lessonLedgerInputs.ts'],
  },
  {
    id: 'SIA-11',
    fixed: 'the gap outcome has a caller (the staff results read of U5 design 7.1)',
    needle: 'assessGapOutcome',
    files: SERVER,
    today: ['src/server/pilot/gapOutcome.ts'],
  },
];

describe.each(PROBES)('$id: $needle', ({ id, fixed, needle, files, today }) => {
  test(`${id} today: the non-test sources that name it are exactly the pinned ones`, () => {
    expect(naming(files, needle)).toEqual([...today]);
  });

  test.failing(`${id}: ${fixed}`, () => {
    expect(naming(files, needle).length).toBeGreaterThan(today.length);
  });
});

describe('SIA-03: the ladder read reaches no screen', () => {
  const page = 'app/knowledge-graph/page.tsx';
  const readers = () => naming(CLIENT, '/api/pilot/shadow/knowledge-projection');
  // Reading the answer's `ladder` field, or naming the reader's types. (The page's own comments say "status ladder",
  // which is not this.)
  const readsLadder = (file: string) => /\.ladder\b|KnowledgeLadder/.test(fs.readFileSync(path.join(WEB_ROOT, file), 'utf8'));

  test('SIA-03 today: the one screen that calls the knowledge projection never reads its ladder', () => {
    expect(readers()).toEqual([page]);
    expect(readsLadder(page)).toBe(false);
  });

  test.failing('SIA-03: a screen that calls the knowledge projection reads its ladder', () => {
    expect(readers().some(readsLadder)).toBe(true);
  });
});

describe('SIA-09: no route writes the coach-recorded start day', () => {
  // U5 design 7.3 names the route: POST /api/pilot/progression/gaps/start-day.
  const route = 'app/api/pilot/progression/gaps/start-day/route.ts';

  test('SIA-09 today: the start-day write route is not in the tree', () => {
    expect(fs.existsSync(path.join(WEB_ROOT, route))).toBe(false);
  });

  test.failing('SIA-09: the start-day write route exists (U5 design 7.3)', () => {
    expect(fs.existsSync(path.join(WEB_ROOT, route))).toBe(true);
  });
});

test('the scans read real trees (a scan of nothing would pass every "today" case)', () => {
  expect(CLIENT.length).toBeGreaterThan(200);
  expect(SERVER.length).toBeGreaterThan(1000);
  // Positive control: a route every signed-in page calls is found by the same scan.
  expect(naming(CLIENT, '/api/pilot/auth/session').length).toBeGreaterThan(0);
  expect(naming(SERVER, 'writePatternSnapshots')).toEqual([
    'app/api/pilot/coach/knowledge-ladder/route.ts',
    'src/server/pilot/knowledgeLadderWriter.ts',
  ]);
});
