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
 *   "SIA-nn today"  what the sources hold today, pinned exactly, so any new mention is seen;
 *   test.failing    looks for the thing the fix needs: a call, a write, a key in a request body, a route's handler.
 *                   Jest reports it green while that is missing and red once it is there.
 * A break since fixed on main has one ordinary case in their place, which names the PR and pins the new caller, writer
 * or screen (so far the controls that add and retire a behaviour name, SIA-01; the nightly save of the knowledge ladder, SIA-02,
 * #3097; the knowledge page's ladder, SIA-03, #2993; the colleague's Join list, SIA-18, #3067; and what the intervention
 * ledger records, SIA-05 and SIA-19, #3072).
 *
 * HOW TO READ RED. A scan sees text, so red here always means "read the change":
 *   - the pair is red: the sources now hold what the expected failure looks for. It is a fix only if that code is
 *     reachable and does what the finding asks. If it is, replace both cases with one case that pins the new caller,
 *     writer or screen;
 *   - only the "today" case is red: something new names it without being that (a re-export, a read, a display), or a
 *     fix was made in a shape the expected failure does not recognise. Update the pin, or rewrite the pair;
 *   - a case that pins a fix is red: what it pins went, moved to a file or a shape the scan does not follow, or is now
 *     in a second file as well (each list is compared whole). The screen's own tests say whether it still works; if
 *     it does, update the pin.
 * A "today" case with no expected failure beside it pins a fact the audit relies on that is by design or by ruling, or
 * a break whose fix no source read for the audit defines.
 *
 * WHAT A SCAN CANNOT SHOW. It finds text in a source file's code (comments are taken out first, so a mention in a
 * comment does not count). It does not show that the code runs, that a screen is reachable, or that a call succeeds;
 * and it misses a name built from pieces at run time, and anything outside apps/web.
 * Both ways of being wrong were seen in review on 2026-12-24, in throwaway copies. Turning a whole pair red without
 * fixing anything: a `where column = $n` read in a module that writes the table, a JSON.stringify of the key kept in
 * storage, a POST to a sub-path through the same constant, and a string naming the call. Fixing it and turning only the
 * "today" case red: a POST through a local helper, a body built in a function, and a call under an import alias.
 * The two POST shapes were seen on SIA-01's pair. Under the first, the case that replaced the pair stays green with
 * nothing posting to the route; the second turns it red with the screen's own tests passing.
 */

import fs from 'node:fs';
import path from 'node:path';

const WEB_ROOT = path.resolve(__dirname, '../../..');
const SOURCE = /\.(ts|tsx|mjs)$/;
const TEST = /\.test\.(ts|tsx|mjs)$/;

/** Every non-test .ts, .tsx and .mjs file under the given folders of apps/web, as paths from apps/web, sorted. */
function sources(roots: readonly string[], skip: readonly string[] = []): string[] {
  const found: string[] = [];
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(path.join(WEB_ROOT, folder), { withFileTypes: true })) {
      const relative = `${folder}/${entry.name}`;
      if (skip.some((prefix) => relative === prefix || relative.startsWith(`${prefix}/`))) continue;
      if (entry.isDirectory()) walk(relative);
      else if (SOURCE.test(entry.name) && !TEST.test(entry.name)) found.push(relative);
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
/** The files whose code calls the function: its name, then an opening bracket. */
const calling = (files: readonly string[], name: string) => files.filter((file) => new RegExp(`\\b${name}\\s*\\(`).test(code(file)));

/** The text from `from` to the bracket that closes the one already open there, or to the end of the statement. */
function restOfCall(text: string, from: number, open = '(', close = ')'): string {
  let depth = 1;
  for (let index = from; index < text.length; index += 1) {
    const char = text[index];
    if (char === open) depth += 1;
    else if (char === close) depth -= 1;
    else if (char === ';' && open === '(') return text.slice(from, index);
    if (depth === 0) return text.slice(from, index);
  }
  return text.slice(from);
}
/**
 * Whether a file's code names the key inside an object literal given to JSON.stringify. That is the shape of a request
 * body in this app, not proof of one: a JSON.stringify kept in storage reads the same, and a body built in a function and
 * passed in is missed.
 */
function sendsInBody(file: string, key: string): boolean {
  const text = code(file);
  return [...text.matchAll(/JSON\.stringify\(\s*\{/g)].some((match) => (
    new RegExp(`(^|[\\s{,])${key}\\s*[:,}]|(^|[\\s{,])${key}\\s*$`).test(restOfCall(text, match.index + match[0].length, '{', '}'))
  ));
}

// Screens and the code they load: everything a browser runs. Route handlers (app/api) are the callee side.
const CLIENT = sources(['app', 'components', 'lib', 'src/client', 'src/lib', 'src/shared'], ['app/api']);
// Everything that could call a server function or a route: the server modules, the route handlers, the scripts, and
// the files at the root of apps/web (instrumentation.ts is where a background job would be registered).
const ROOT_FILES = fs.readdirSync(WEB_ROOT, { withFileTypes: true })
  .filter((entry) => entry.isFile() && SOURCE.test(entry.name) && !TEST.test(entry.name)).map((entry) => entry.name).sort();
const SERVER = [...sources(['app', 'src', 'scripts']), ...ROOT_FILES];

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
    fixed: 'something calls the lesson evaluator',
    needle: 'evaluateLessons',
    today: ['src/server/pilot/lessonEvaluator.ts'],
  },
];

describe.each(UNCALLED)('$id: $needle', ({ id, fixed, needle, today }) => {
  test(`${id} today: the non-test sources whose code names it are exactly the pinned ones`, () => {
    expect(naming(SERVER, needle)).toEqual([...today]);
  });

  test.failing(`${id}: ${fixed}`, () => {
    expect(calling(SERVER, needle).filter((file) => !today.includes(file)).length).toBeGreaterThan(0);
  });
});

// Three of SIA-04's pairs, each looking for a caller of one lesson step. The judging (PR 5a of #3005's lesson-evaluator item)
// is that caller, so this case replaced them. A fourth looked for one of decideLessonLabel, which only the step beside it in its
// own file calls, so it could never be found; that call is pinned here instead. SIA-04 is still open, because nothing calls the
// evaluator yet (its own pair is above), so this title does not begin with the id: research/sim/tests/test_replay.py reads one
// that does as a break closed.
test('part of SIA-04: the lesson evaluator\'s judging is the one caller of the bar converter, the engine and the label step', () => {
  const judging = 'src/server/pilot/lessonJudgement.ts';
  expect(naming(SERVER, 'convertLessonBar')).toEqual([judging, 'src/server/pilot/lessonPolicyConverter.ts']);
  expect(naming(SERVER, 'evaluateValidatedAthleteLesson')).toEqual([judging, 'src/server/pilot/patterns/index.ts', 'src/server/pilot/patterns/lessons.ts']);
  expect(naming(SERVER, 'watchLessonLabel')).toEqual([judging, 'src/server/pilot/lessonLabelStep.ts']);
  for (const step of ['convertLessonBar', 'evaluateValidatedAthleteLesson', 'watchLessonLabel']) expect(calling(SERVER, step)).toContain(judging);
  expect(naming(SERVER, 'decideLessonLabel')).toEqual(['src/server/pilot/lessonLabelStep.ts']);
  expect(code('src/server/pilot/lessonLabelStep.ts')).toContain('const decision = decideLessonLabel(input);');
});

// Two more of SIA-04's pairs, each looking for a caller: of the judging, and of the ledger reader. The evaluator's reads (PR 5b of
// the same item) are that caller.
test('part of SIA-04: the lesson evaluator is the one caller of the judging and of the intervention-ledger reader', () => {
  const evaluator = 'src/server/pilot/lessonEvaluator.ts';
  expect(naming(SERVER, 'judgeLessons')).toEqual([evaluator, 'src/server/pilot/lessonJudgement.ts']);
  expect(naming(SERVER, 'readLessonLedgerInputs')).toEqual([evaluator, 'src/server/pilot/lessonLedgerInputs.ts']);
  for (const step of ['judgeLessons', 'readLessonLedgerInputs']) expect(calling(SERVER, step)).toContain(evaluator);
});

test('SIA-07: one client file names the bars route, and its lesson bar has no "Put in force" until the evaluator is built (#3013 comment 8125884498)', () => {
  const page = 'app/admin/learning-policies/page.tsx';
  expect(CLIENT.filter((file) => /api\/pilot\/admin\/learning-policies/.test(code(file)))).toEqual([page]);
  // The page posts a bar only from its button, and a bar with a reason to wait gets no button (page.test.tsx renders it).
  expect(code(page).match(/putInForce\(/g)).toHaveLength(2);
  expect(code(page)).toMatch(/mayRatify && policies && !inForce && !bar\.waits && \(/);
  expect(code(page)).toMatch(/kind: 'athlete_lesson',(?:(?!kind: ')[\s\S])*\bwaits: '/);
});

// The caller, since #3062. This case replaced the pair that looked for one. What the read answers is tested against
// PostgreSQL in gapOutcomeResults.pg.test.ts. What the screen shows is tested in components/GapResults.test.tsx.
test('SIA-11: the staff results read calls the gap outcome, and only its route calls the read (U5 design 7.1, since #3062)', () => {
  expect(naming(SERVER, 'assessGapOutcome')).toEqual(['src/server/pilot/gapOutcome.ts', 'src/server/pilot/gapOutcomeResults.ts']);
  expect(naming(SERVER, 'readGapOutcomes')).toEqual([
    'app/api/pilot/progression/gap-outcomes/route.ts', 'src/server/pilot/gapOutcomeResults.ts',
  ]);
});
test('SIA-11: one client file calls the results route, and only the staff gap page mounts it (U5 design sections 2 and 3)', () => {
  expect(naming(CLIENT, '/api/pilot/progression/gap-outcomes')).toEqual(['components/GapStartDay.tsx']);
  expect(CLIENT.filter((file) => code(file).includes('<GapResults'))).toEqual(['app/coach/progression-intelligence/page.tsx']);
});

describe('SIA-01: a screen adds a behaviour name, and a screen retires one', () => {
  /**
   * Whether a file's code makes a POST request to the behaviour-names route: the path (written out, or held in a
   * constant, as the window panel holds its windows route), then `method: 'POST'` inside the same call.
   */
  function posts(file: string): boolean {
    const text = code(file);
    const uses = [...text.matchAll(/\/api\/pilot\/coach\/behaviour-keys['"`]/g)].map((match) => match.index + match[0].length);
    for (const [, name] of text.matchAll(/const\s+(\w+)\s*=\s*['"`]\/api\/pilot\/coach\/behaviour-keys['"`]/g)) {
      for (const match of text.matchAll(new RegExp(`\\b${name}\\b(?!\\s*=)`, 'g'))) uses.push(match.index + match[0].length);
    }
    return uses.some((end) => /method:\s*['"`]POST['"`]/.test(restOfCall(text, end)));
  }

  // The add, on main since #3024. This case replaced the pair that looked for a screen posting a name. It is still a
  // scan: it pins the one screen file that posts and the one file that mounts it (SIA-18's case pins where that panel
  // is mounted). What the control does when a coach uses it is tested in components/behaviourNameAdd.test.tsx.
  test('one control posts a new name to the behaviour-names route, and the window panel mounts it (SIA-01\'s add, on main since #3024)', () => {
    expect(CLIENT.filter(posts)).toEqual(['components/BehaviourNameAdd.tsx']);
    expect(CLIENT.filter((file) => code(file).includes('<BehaviourNameAdd'))).toEqual(['components/BehaviourSampleWindow.tsx']);
  });

  // The retire. This case replaced the one that pinned that nothing retires a name. Still a scan: the writer's
  // behaviour is tested against PostgreSQL in behaviourObservations.pg.test.ts and behaviourSampleWindows.pg.test.ts.
  test('one control sends the retire, the window panel mounts it, and one writer sets the status (SIA-01)', () => {
    const retires = (file: string) => code(file).includes('/api/pilot/coach/behaviour-keys') && /status:\s*['"`]retired['"`]/.test(code(file));
    expect(CLIENT.filter(retires)).toEqual(['components/BehaviourNameRetire.tsx']);
    expect(CLIENT.filter((file) => code(file).includes('<BehaviourNameRetire'))).toEqual(['components/BehaviourSampleWindow.tsx']);
    const setting = (file: string) => [...code(file).matchAll(/update\s+pilot\.behaviour_keys\s+set\s+([\s\S]*?)\s+where\b/gi)]
      .flatMap((match) => [...match[1].matchAll(/(\w+)\s*=/g)].map((column) => column[1]));
    expect(SERVER.filter((file) => /update\s+pilot\.behaviour_keys\b/i.test(code(file))).map((file) => [file, setting(file)])).toEqual([
      ['scripts/pilot-cleanup-deleted-data.mjs', ['label']], ['src/server/pilot/behaviourObservations.ts', ['improvement_direction', 'status']],
    ]);
  });
});

// SIA-02, closed by #3097: a nightly job calls the writer. This case replaced the pair that looked for a
// caller. It is still a scan; what the job saves is tested in knowledgeLadderSweep.pg.test.ts.
describe('SIA-02: the nightly job calls the ladder writer', () => {
  const sweep = 'src/server/pilot/knowledgeLadderSweep.ts';
  const script = 'scripts/pilot-save-knowledge-ladder.ts';

  test('SIA-02: the sweep and the route are the writer\'s two callers, the script is the sweep\'s, and a scheduled workflow runs the script', () => {
    expect(calling(SERVER, 'writePatternSnapshots')).toEqual([
      'app/api/pilot/coach/knowledge-ladder/route.ts', sweep, 'src/server/pilot/knowledgeLadderWriter.ts',
    ]);
    expect(calling(SERVER, 'runKnowledgeLadderSweep')).toEqual([script, sweep]);
    const scripts = (JSON.parse(fs.readFileSync(path.join(WEB_ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
    expect(scripts['pilot:save-knowledge-ladder']).toBe(`tsx ${script}`);
    const workflow = fs.readFileSync(path.join(WEB_ROOT, '../../.github/workflows/knowledge-ladder-save.yml'), 'utf8');
    expect(workflow).toMatch(/^ {2}schedule:\n(?: {4}#.*\n)* {4}- cron: '50 6 \* \* \*'$/m);
    expect(workflow).toMatch(/^ {10}npm .*run pilot:save-knowledge-ladder /m);
  });
});

// The reader, since #2993. This case replaced the pair that looked for one. It is still a scan: what the page shows is
// tested in app/knowledge-graph/KnowledgeLadderCard.test.tsx. The reader's switch stays off by default, and the page's
// Finding and Validated Lesson columns are still fed by nothing (audit section 6).
test('SIA-03: the one screen that calls the knowledge projection reads its ladder and mounts the ladder card (since #2993)', () => {
  const page = 'app/knowledge-graph/page.tsx';
  expect(naming(CLIENT, '/api/pilot/shadow/knowledge-projection')).toEqual([page]);
  expect(code(page)).toContain('setLadder(payload.ladder ?? null)');
  expect(CLIENT.filter((file) => code(file).includes('<KnowledgeLadderCard'))).toEqual([page]);
});

// SIA-05 and SIA-19, closed by #3072. These cases replaced the pairs that looked for a writer and for a screen. They are
// still scans: that the values reach the row, and leave the lesson reader no gap, is tested in
// interventionLedgerKeys.pg.test.ts and shadowChainIntegration.pg.test.ts; what each screen sends, in its own tests.
describe('SIA-05: the intervention ledger is given what the lesson engine reads from it', () => {
  /**
   * The files that write a table (an insert or an update) and put the column in an insert's column list or assign it.
   * Text shapes, not parsed SQL: in a file that writes the table, `column = $n` in a where clause reads as an assignment.
   */
  const writing = (table: string, column: string) => SERVER.filter((file) => {
    const text = code(file);
    const insertLists = [...text.matchAll(new RegExp(`insert\\s+into\\s+pilot\\.${table}\\s*\\(([^)]*)\\)`, 'gi'))].map((match) => match[1]);
    const writesTable = insertLists.length > 0 || new RegExp(`update\\s+pilot\\.${table}\\b`, 'i').test(text);
    return writesTable && (insertLists.some((list) => new RegExp(`\\b${column}\\b`).test(list)) || new RegExp(`\\b${column}\\s*=`).test(text));
  });

  test('one module writes the protocol\'s behaviour, and one the execution\'s trained setting (SIA-05, #3072)', () => {
    expect(writing('intervention_protocols', 'behaviour_key')).toEqual(['src/server/pilot/interventionProtocols.ts']);
    expect(writing('intervention_executions', 'trained_task_context_key')).toEqual(['src/server/pilot/interventionExecutions.ts']);
    // The control: the same scan finds the writer of a column that was written before.
    expect(writing('intervention_executions', 'actual_start')).toEqual(['src/server/pilot/interventionExecutions.ts']);
  });

  test('the protocol form sends the behaviour, and The Work the setting and the start time, in a request body (SIA-05, #3072)', () => {
    // The form picks one of two bodies inside JSON.stringify (a new protocol, a revision), a shape sendsInBody misses.
    expect(naming(CLIENT, '/api/pilot/coach/intervention-protocols').filter((file) => (
      /\bbehaviour_key: behaviourKey \|\| undefined\b/.test(code(file)) && /\bbehaviour_key: behaviourKey \|\| null\b/.test(code(file)))))
      .toEqual(['app/coach/intervention-protocols/page.tsx']);
    expect(CLIENT.filter((file) => sendsInBody(file, 'trained_task_context_key'))).toEqual(['app/coach/intervention-executions/page.tsx']);
    expect(CLIENT.filter((file) => sendsInBody(file, 'actual_start'))).toEqual(['app/coach/intervention-executions/page.tsx']);
    // The Work's correction names the start too, so the start form's own two ways to say it are pinned by their text.
    const theWork = code('app/coach/intervention-executions/page.tsx');
    expect(theWork).toContain("start.when === 'now' ? { started_ms_ago: 0 }");
    expect(theWork).toContain("start.when === 'earlier' ? { actual_start: start.earlier }");
  });

  test('the live console sends the setting and the start time in its one start body (SIA-05, #3072)', () => {
    // It builds them in a function (startBody), a shape sendsInBody misses.
    const liveConsole = code('components/SessionScriptLiveDelivery.tsx');
    expect(liveConsole).toContain('trained_task_context_key: answers.setting');
    expect(liveConsole).toContain('started_ms_ago: msAgo');
    expect(liveConsole).toContain('actual_start: answers.earlier');
    expect(liveConsole.match(/\.\.\.startBody\(/g)).toHaveLength(1);
  });
});

// Fixed by #3063 (the write route and its control); one case in the pair's place.
describe('SIA-09: a route writes the coach-recorded start day, and one screen has its control', () => {
  // U5 design 7.3 names the route: POST /api/pilot/progression/gaps/start-day.
  test('SIA-09 (#3063): the route only writes (POST); one client file names it, and one page mounts its control', () => {
    const route = code('app/api/pilot/progression/gaps/start-day/route.ts');
    expect(route).toMatch(/export\s+async\s+function\s+POST\b/);
    // The day is read with the rest of the card, from the results read (SIA-11).
    expect(route).not.toMatch(/export\s+async\s+function\s+GET\b/);
    expect(naming(CLIENT, '/api/pilot/progression/gaps/start-day')).toEqual(['components/GapStartDay.tsx']);
    expect(CLIENT.filter((file) => code(file).includes('<GapStartDayControl'))).toEqual(['app/coach/progression-intelligence/page.tsx']);
  });
});

describe('SIA-14: the two tracks share no data (pinned, no expected failure)', () => {
  const PILOT = 'src/server/pilot';
  const under = (folder: string) => SERVER.filter((file) => file.startsWith(`${folder}/`));
  const GAP_TRACK = ['gapOutcome.ts', 'gapOutcomeVerdictPolicy.ts', 'gapOutcomeVerdictApprovedV2.ts', 'progressionSuggestions.ts', 'suggestionBoard.ts',
    'athleteCheckIns.ts', 'wellnessTrend.ts', 'weeklySessionLoad.ts'].map((name) => `${PILOT}/${name}`);
  const PATTERN_TRACK = [...under(`${PILOT}/patterns`), ...['knowledgeLadderWriter.ts', 'knowledgeLadderReader.ts', 'lessonPolicyApprovedV2.ts', 'lessonPolicyConverter.ts',
    'lessonJudgement.ts', 'lessonLabelStep.ts', 'lessonLedgerInputs.ts', 'lessonTestedRange.ts', 'patternStanding.ts', 'behaviourObservations.ts', 'behaviourSampleWindows.ts'].map((name) => `${PILOT}/${name}`)];

  test('SIA-14 today: no pattern, ladder or lesson file reads check-ins or gaps, and no check-in or gap file reads the ladder or a behaviour', () => {
    expect(PATTERN_TRACK.length).toBeGreaterThan(15);
    for (const needle of ['athlete_check_ins', 'progression_gaps', 'gap_id']) expect(naming(PATTERN_TRACK, needle)).toEqual([]);
    for (const needle of ['knowledge_ladder', 'behaviour_key', 'behaviourKey', 'behaviour_observations']) expect(naming(GAP_TRACK, needle)).toEqual([]);
  });
});

describe('SIA-18: a coach joins a colleague\'s sampled window from the Join list (on main since #3067)', () => {
  const windowsRoute = '/api/pilot/coach/behaviour-windows';
  const mounting = (component: string) => CLIENT.filter((file) => code(file).includes(`<${component}`));

  // This case replaced the "today" pin of the break. It is still a scan: what the screens do is tested in
  // components/behaviourSampleWindow.test.tsx and app/coach/class/page.test.tsx, and what the route answers in
  // behaviourSampleWindows.pg.test.ts.
  test('one screen file names the windows route and asks it for the gym\'s open windows; the class page mounts the colleague\'s block only with no live session (#3067)', () => {
    expect(naming(CLIENT, windowsRoute)).toEqual(['components/BehaviourSampleWindow.tsx']);
    // The panel is mounted down the own-session console, and by the colleague's block in its own file.
    expect(mounting('BehaviourSampleWindow')).toEqual(['components/BehaviourSampleWindow.tsx', 'components/SessionRunPresence.tsx']);
    expect(mounting('ColleagueBehaviourWindows')).toEqual(['app/coach/class/page.tsx']);
    expect(code('app/coach/class/page.tsx')).toContain('!liveRun && liveRunCheck === \'checked\' && <ColleagueBehaviourWindows');
    const panel = code('components/BehaviourSampleWindow.tsx');
    expect(panel).toContain('?open=gym');
    expect(panel).not.toContain('sessionRunId=');
  });
});

describe('SIA-19: a screen sends the decision an intervention was authorized by', () => {
  test('The Work sends it in a request body, and the live console names it too (SIA-19, #3072)', () => {
    const callers = naming(CLIENT, '/api/pilot/coach/intervention-executions');
    // The live console's Drill and day (slice 10) sends no decision_id: it only records a delivery on a record that exists.
    expect(callers).toEqual([
      'app/coach/intervention-executions/page.tsx', 'components/CoachMissToMake.tsx', 'components/ConsoleDelivery.tsx', 'components/SessionScriptLiveDelivery.tsx',
    ]);
    expect(callers.filter((file) => sendsInBody(file, 'decision_id'))).toEqual(['app/coach/intervention-executions/page.tsx']);
    // The console builds its body in a function (startBody), a shape sendsInBody misses.
    expect(callers.filter((file) => /\bdecision_id: answers\.decisionId\b/.test(code(file)))).toEqual(['components/SessionScriptLiveDelivery.tsx']);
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

  test('a call is told from a mention, and a request-body key from a read', () => {
    expect(restOfCall("'/x', { method: 'POST', ...body({ a }) }); next({ method: 'POST' })", 0)).toBe("'/x', { method: 'POST', ...body({ a }) }");
    expect(restOfCall(' = 1; later({ method: "POST" })', 0)).toBe(' = 1');
    // In the real tree: the execution screen sends the athlete in a body, and the list file that reads a start time sends none.
    expect(sendsInBody('app/coach/intervention-executions/page.tsx', 'athlete_id')).toBe(true);
    expect(sendsInBody('src/lib/missToMake.ts', 'actual_start')).toBe(false);
    expect(calling(SERVER, 'evaluatePatternStanding')).toEqual(expect.arrayContaining(['app/api/pilot/coach/behaviour-patterns/route.ts']));
  });

  test('the scans read real trees (a scan of nothing would pass every "today" case)', () => {
    expect(CLIENT.length).toBeGreaterThan(200);
    expect(SERVER.length).toBeGreaterThan(1000);
    expect(ROOT_FILES).toContain('instrumentation.ts');
    // Positive controls: a route every signed-in page calls, and a server function with a known caller, are found.
    expect(naming(CLIENT, '/api/pilot/auth/session').length).toBeGreaterThan(0);
    expect(naming(SERVER, 'evaluatePatternStanding')).toEqual(expect.arrayContaining([
      'app/api/pilot/coach/behaviour-patterns/route.ts',
      'src/server/pilot/patternStanding.ts',
    ]));
    // Taking comments out removes text and never a whole file: no source is left empty that was not empty before.
    expect(SERVER.filter((file) => code(file).trim() === '' && fs.readFileSync(path.join(WEB_ROOT, file), 'utf8').trim() !== '')).toEqual([]);
  });
});
