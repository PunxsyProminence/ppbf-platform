/**
 * SHADOW integration audit, 2026-12-24 (docs/current/SHADOW_INTEGRATION_AUDIT_2026-12-24.md): the breaks that are a
 * missing CALLER, WRITER or SCREEN, which no database test can show. Each is a plain text scan of the non-test sources
 * under apps/web, the same instrument the audit's searches used, so the audit's "nothing calls this" lines are checked
 * on every run instead of being a one-day grep.
 *
 * It is here, not in shadowChainIntegration.pg.test.ts, because a change that only adds a screen does not run the
 * PostgreSQL suites (scripts/ci-classify-paths.mjs); this file runs with `npm test` on every code change.
 *
 * Per break, named with its id (SIA-nn):
 *   "SIA-nn today"  what the sources hold today, pinned exactly, so any change is seen;
 *   test.failing    the state the audit's fix asks for. Jest reports it green while it fails and red once it passes.
 *
 * WHEN A PAIR GOES RED, THE BREAK WAS FIXED: replace both cases with a test of the new caller, writer or screen. If ONLY
 * a "today" case goes red, the sources changed in a way the expected failure could not recognise (a fix made another
 * way, or a new mention that is not a fix): read the change and rewrite the pair. A "today" case with no expected
 * failure beside it pins a fact the audit relies on that is by design.
 *
 * WHAT A SCAN CANNOT SHOW. It finds a name written in a source file's code (comments are taken out first, so a mention
 * in a comment does not count). It does not show that the code runs, that a screen is reachable, or that a call
 * succeeds; and it misses a name built from pieces at run time, and anything outside apps/web.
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

/**
 * Source text with its comments taken out. A block comment is taken to start only at the start of a line or after
 * white space or one of { ( , ; so the "/*" inside a path pattern such as '**' + '/*.ts' is left alone; a line comment
 * only at the start of a line or after white space, so the "//" of a web address is left alone.
 */
function withoutComments(text: string): string {
  return text.replace(/(^|[\s{(,;])\/\*[\s\S]*?\*\//g, '$1').replace(/(^|\s)\/\/.*$/gm, '$1');
}
const codeCache = new Map<string, string>();
function code(file: string): string {
  if (!codeCache.has(file)) codeCache.set(file, withoutComments(fs.readFileSync(path.join(WEB_ROOT, file), 'utf8')));
  return codeCache.get(file)!;
}
/** The files whose code (not comments) holds the text. */
const naming = (files: readonly string[], needle: string) => files.filter((file) => code(file).includes(needle));

// Screens and the code they load: everything a browser runs. Route handlers (app/api) are the callee side.
const CLIENT = sources(['app', 'components', 'lib', 'src/client', 'src/lib', 'src/shared'], ['app/api']);
// Everything that could call a server function or a route: the server modules, the route handlers and the scripts.
const SERVER = sources(['app', 'src', 'scripts']);

// ── a server function that nothing calls ────────────────────────────────────
interface Probe {
  readonly id: string;
  /** The state the audit's fix asks for, as the expected-failure case is named. */
  readonly fixed: string;
  readonly needle: string;
  /** The files whose code names it today: where it is defined and re-exported, and nowhere else. */
  readonly today: readonly string[];
}

const UNCALLED: readonly Probe[] = [
  {
    id: 'SIA-04',
    fixed: 'the lesson engine has a caller outside its own module',
    needle: 'evaluateValidatedAthleteLesson',
    today: ['src/server/pilot/patterns/index.ts', 'src/server/pilot/patterns/lessons.ts'],
  },
  {
    id: 'SIA-04',
    fixed: 'the lesson-bar converter has a caller',
    needle: 'convertLessonBar',
    today: ['src/server/pilot/lessonPolicyConverter.ts'],
  },
  {
    id: 'SIA-04',
    fixed: 'the intervention-ledger reader for lessons has a caller',
    needle: 'readLessonLedgerInputs',
    today: ['src/server/pilot/lessonLedgerInputs.ts'],
  },
  {
    id: 'SIA-11',
    fixed: 'the gap outcome has a caller (the staff results read of U5 design 7.1)',
    needle: 'assessGapOutcome',
    today: ['src/server/pilot/gapOutcome.ts'],
  },
];

describe.each(UNCALLED)('$id: $needle', ({ id, fixed, needle, today }) => {
  test(`${id} today: the non-test sources whose code names it are exactly the pinned ones`, () => {
    expect(naming(SERVER, needle)).toEqual([...today]);
  });

  test.failing(`${id}: ${fixed}`, () => {
    expect(naming(SERVER, needle).length).toBeGreaterThan(today.length);
  });
});

describe('SIA-01: no screen adds a behaviour name', () => {
  const route = '/api/pilot/coach/behaviour-keys';
  /** Every line of screen code that names the route: the file and the line. */
  const mentions = () => CLIENT.flatMap((file) => code(file).split('\n').filter((line) => line.includes(route)).map((line) => [file, line.trim()]));
  // A request to the route that sets the POST method in the same call: the path, then an options object naming POST.
  const posts = (file: string) => /\/api\/pilot\/coach\/behaviour-keys['"`]\s*,\s*\{[^{}]{0,300}method:\s*['"`]POST['"`]/.test(code(file));

  test('SIA-01 today: the one line of screen code that names the route reads the list', () => {
    expect(mentions()).toEqual([['components/BehaviourSampleWindow.tsx', "call('/api/pilot/coach/behaviour-keys'),"]]);
    expect(CLIENT.filter(posts)).toEqual([]);
  });

  test.failing('SIA-01: a screen posts a new name to the behaviour-names route', () => {
    expect(CLIENT.filter(posts).length).toBeGreaterThan(0);
  });
});

describe('SIA-02: nothing calls the ladder writer', () => {
  const route = '/api/pilot/coach/knowledge-ladder';
  const viaRoute = () => naming([...CLIENT, ...sources(['scripts'])], route);
  // Its one server caller is its own route; a job that called the writer directly would be a second.
  const viaServer = () => naming(SERVER, 'writePatternSnapshots');
  const ownFiles = ['app/api/pilot/coach/knowledge-ladder/route.ts', 'src/server/pilot/knowledgeLadderWriter.ts'];

  test('SIA-02 today: no screen or script names the writer\'s route, and the writer\'s only caller is that route', () => {
    expect(viaRoute()).toEqual([]);
    expect(viaServer()).toEqual(ownFiles);
  });

  test.failing('SIA-02: a screen or script calls the writer\'s route, or a server job calls the writer', () => {
    expect(viaRoute().length + viaServer().length).toBeGreaterThan(ownFiles.length);
  });
});

describe('SIA-03: the ladder read reaches no screen', () => {
  const page = 'app/knowledge-graph/page.tsx';
  const readers = () => naming(CLIENT, '/api/pilot/shadow/knowledge-projection');
  // Reading the answer's `ladder` field, or naming the reader's types.
  const readsLadder = (file: string) => /\.ladder\b|KnowledgeLadder/.test(code(file));

  test('SIA-03 today: the one screen that calls the knowledge projection never reads its ladder', () => {
    expect(readers()).toEqual([page]);
    expect(readsLadder(page)).toBe(false);
  });

  test.failing('SIA-03: a screen that calls the knowledge projection reads its ladder', () => {
    expect(readers().some(readsLadder)).toBe(true);
  });
});

describe('SIA-05: nothing writes what the lesson engine reads from the intervention ledger', () => {
  // The two key columns: named today only by the lesson reader's own files and the migration's runner.
  const READERS = ['scripts/pilot-apply-learning-loop-migration.mjs', 'src/server/pilot/lessonLedgerInputs.ts'];
  const settingKey = () => naming(SERVER, 'trained_task_context_key');
  const protocolBehaviour = () => naming(SERVER, 'intervention_protocols').filter((file) => code(file).includes('behaviour_key'));
  // The start time: screen code names it only where a list reads it back.
  const startTime = () => naming(CLIENT, 'actual_start');

  test('SIA-05 today: only the reader and the migration runner name the two key columns', () => {
    expect(settingKey()).toEqual(READERS);
    expect(protocolBehaviour()).toEqual(READERS);
  });

  test.failing('SIA-05: a writer fills the protocol\'s behaviour and the execution\'s trained setting', () => {
    expect(settingKey().length).toBeGreaterThan(READERS.length);
    expect(protocolBehaviour().length).toBeGreaterThan(READERS.length);
  });

  test('SIA-05 today: no screen sends an execution\'s start time (the one file naming it reads it)', () => {
    expect(startTime()).toEqual(['src/lib/missToMake.ts']);
  });

  test.failing('SIA-05: a screen sends an execution\'s start time', () => {
    expect(startTime().length).toBeGreaterThan(1);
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

describe('SIA-14: the two tracks share no data (by design; pinned, no expected failure)', () => {
  const PILOT = 'src/server/pilot';
  const under = (folder: string) => SERVER.filter((file) => file.startsWith(`${folder}/`));
  const GAP_TRACK = ['gapOutcome.ts', 'gapOutcomeVerdictPolicy.ts', 'gapOutcomeVerdictApprovedV2.ts', 'progressionSuggestions.ts', 'suggestionBoard.ts',
    'athleteCheckIns.ts', 'wellnessTrend.ts', 'weeklySessionLoad.ts'].map((name) => `${PILOT}/${name}`);
  const PATTERN_TRACK = [...under(`${PILOT}/patterns`), ...['knowledgeLadderWriter.ts', 'knowledgeLadderReader.ts', 'lessonPolicyConverter.ts',
    'lessonLedgerInputs.ts', 'patternStanding.ts', 'behaviourObservations.ts', 'behaviourSampleWindows.ts'].map((name) => `${PILOT}/${name}`)];

  test('SIA-14 today: no pattern, ladder or lesson file reads check-ins or gaps, and no check-in or gap file reads the ladder or a behaviour', () => {
    expect(PATTERN_TRACK.length).toBeGreaterThan(15);
    for (const needle of ['athlete_check_ins', 'progression_gaps', 'gap_id']) expect(naming(PATTERN_TRACK, needle)).toEqual([]);
    for (const needle of ['knowledge_ladder', 'behaviour_key', 'behaviourKey', 'behaviour_observations']) expect(naming(GAP_TRACK, needle)).toEqual([]);
  });
});

describe('SIA-18: the sampled window is reachable only from a coach\'s own live session', () => {
  const windowsRoute = '/api/pilot/coach/behaviour-windows';
  const mounting = (component: string) => CLIENT.filter((file) => code(file).includes(`<${component}`));
  const reachWindows = () => [...new Set([...naming(CLIENT, windowsRoute), ...mounting('BehaviourSampleWindow')])].sort();

  test('SIA-18 today: one screen file names the windows route, and it is mounted only down the class page\'s own-session console', () => {
    expect(naming(CLIENT, windowsRoute)).toEqual(['components/BehaviourSampleWindow.tsx']);
    expect(mounting('BehaviourSampleWindow')).toEqual(['components/SessionRunPresence.tsx']);
    expect(mounting('SessionRunPresence')).toEqual(['components/SessionScriptLiveDelivery.tsx']);
    expect(mounting('SessionScriptLiveDelivery')).toEqual(['app/coach/class/page.tsx']);
    // The session that page shows is the signed-in coach's own: its route reads it by the caller's account.
    expect(code('app/api/pilot/session-scripts/runs/route.ts')).toContain('getLiveRunForCoach(principal.organizationId, principal.accountId)');
  });

  test.failing('SIA-18: a second screen reaches a sampled window (a way in for a second coach)', () => {
    expect(reachWindows().length).toBeGreaterThan(2);
  });
});

describe('SIA-19: no screen sends the decision an intervention was authorized by', () => {
  const callers = () => naming(CLIENT, '/api/pilot/coach/intervention-executions');
  const sendsDecision = (file: string) => /decision_id|decisionId/.test(code(file));

  test('SIA-19 today: none of the screen files that name the executions route names a decision', () => {
    expect(callers()).toEqual(['app/coach/intervention-executions/page.tsx', 'components/CoachMissToMake.tsx', 'components/SessionScriptLiveDelivery.tsx']);
    expect(callers().filter(sendsDecision)).toEqual([]);
  });

  test.failing('SIA-19: a screen that logs an intervention names the decision behind it', () => {
    expect(callers().some(sendsDecision)).toBe(true);
  });
});

describe('the instrument', () => {
  test('comments are taken out, and code that only looks like a comment is kept', () => {
    const sample = [
      "import { glob } from 'x'; // assessGapOutcome in a line comment",
      '/** A block comment naming assessGapOutcome,',
      ' * over two lines. */',
      "const files = glob('src/**/*.ts'); const kept = 1; /* assessGapOutcome inline */",
      "const address = 'https://example.invalid/assessGapOutcomeInAnAddress';",
      '<div>{/* assessGapOutcome in a JSX comment */}</div>',
    ].join('\n');
    const stripped = withoutComments(sample);
    expect(stripped).not.toContain('assessGapOutcome ');
    expect(stripped).not.toContain('assessGapOutcome,');
    expect(stripped).toContain("glob('src/**/*.ts'); const kept = 1;");
    expect(stripped).toContain('https://example.invalid/assessGapOutcomeInAnAddress');
  });

  test('the scans read real trees (a scan of nothing would pass every "today" case)', () => {
    expect(CLIENT.length).toBeGreaterThan(200);
    expect(SERVER.length).toBeGreaterThan(1000);
    // Positive controls: a route every signed-in page calls, and a server function with a known caller, are found.
    expect(naming(CLIENT, '/api/pilot/auth/session').length).toBeGreaterThan(0);
    expect(naming(SERVER, 'evaluatePatternStanding')).toEqual([
      'app/api/pilot/coach/behaviour-patterns/route.ts',
      'src/server/pilot/patternStanding.ts',
    ]);
    // Taking comments out removes text and never a whole file: no source is left empty that was not empty before.
    expect(SERVER.filter((file) => code(file).trim() === '' && fs.readFileSync(path.join(WEB_ROOT, file), 'utf8').trim() !== '')).toEqual([]);
  });
});
