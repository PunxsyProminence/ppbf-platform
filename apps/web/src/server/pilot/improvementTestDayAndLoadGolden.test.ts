/**
 * Golden vectors for the test-day change (improvementTestDayAndLoad.ts testDayChanges; design
 * section 3.1; App Overwatch 8227183934 items 7 to 9 and 8252343788 on #3005). The work item asks the golden
 * vectors to cover every reason.
 *
 * This suite writes the TypeScript answers for a fixed set of made-up inputs to
 * research/sim/golden/improvement_test_day_and_load.json and fails when the file no longer matches. Same pattern as
 * improvementRawFacts2Golden.test.ts. A simulation that copies the rules must match these.
 *
 * NO POLICY LIVES HERE. Every id, day, result and height below is made up to reach a result or a reason.
 *
 * Regenerate after a deliberate change to testDayChanges:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/improvementTestDayAndLoadGolden
 * and commit the file with the change.
 */

import fs from 'node:fs';
import path from 'node:path';

import { type StoredHeight, type StoredTestResult, TEST_DAY_REASONS, TEST_DAY_REFUSALS, testDayChanges } from './improvementTestDayAndLoad';
import type { RetestInput } from './retestTraining';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../../research/sim/golden/improvement_test_day_and_load.json');

type TestDayInput = Parameters<typeof testDayChanges>[0];

const ORG = 'org-g';
const ATHLETE = 'athlete-g';
/** Sessions on 2026-05-04, 05-08 and 05-15. */
const WORK = { organizationId: ORG, athleteId: ATHLETE, sessionDays: ['2026-05-04', '2026-05-08', '2026-05-15'] };

// ------------------------------------------------------------------ test days

function result(n: number, day: string, value: number, extra: Partial<RetestInput> = {}, row: Partial<StoredTestResult> = {}): StoredTestResult {
  return {
    organizationId: ORG, athleteId: ATHLETE, protocolVersion: 1, ...row,
    result: {
      protocol_id: 'ppbf-jump-cmj-height', test_name: 'Countermovement jump', kind: 'jump', side: 'none', unit: 'cm',
      administered_on: day, value, shuttle: null, method: null, recorded_at: `${day}T20:00:00Z`, order_id: `result-${n}`, ...extra,
    },
  };
}
const timed = (n: number, day: string, value: number, side: 'left' | 'right', method = 'timing_gates') => result(n, day, value, {
  protocol_id: 'ppbf-cod-505-5m', test_name: '505', kind: 'timed', unit: 's', side, method });
const shuttle = (n: number, day: string, level: number, at: number) => result(n, day, level, {
  protocol_id: 'ppbf-shuttle-20m', test_name: '20-m shuttle run', kind: 'shuttle', unit: 'level', shuttle: at });
const height = (id: string, measuredOn: string, cm: number, extra: Partial<StoredHeight> = {}): StoredHeight => ({
  organizationId: ORG, athleteId: ATHLETE, heightId: id, measuredOn, heightCm: cm, recordedAt: `${measuredOn}T21:00:00Z`, supersedesHeightId: null, ...extra });

const BEFORE = result(1, '2026-04-20', 30.5);
const AFTER = result(2, '2026-05-20', 32);
const td = (results: StoredTestResult[], extra: Partial<TestDayInput> = {}): TestDayInput => ({
  organizationId: ORG, athleteId: ATHLETE, work: WORK, results, heights: [], asOf: '2026-06-30T16:00:00Z', ...extra });

const TEST_DAY_CASES: ReadonlyArray<{ id: string; covers: string; input: TestDayInput }> = [
  { id: 'td-more', covers: 'one result each side, the latest before and the first after: more, by an amount', input: td([result(9, '2026-04-10', 29), BEFORE, AFTER]) },
  { id: 'td-later-result', covers: 'td-more with two later results: only laterDays changes (8252343788)',
    input: td([result(9, '2026-04-10', 29), BEFORE, AFTER, result(3, '2026-06-10', 34), result(4, '2026-06-20', 35)]) },
  { id: 'td-less', covers: 'less, by an amount', input: td([BEFORE, result(2, '2026-05-20', 29.75)]) },
  { id: 'td-same', covers: 'the same', input: td([BEFORE, result(2, '2026-05-20', 30.5)]) },
  { id: 'td-not-compared', covers: 'a time taken another way: dated, not compared', input: td([timed(1, '2026-04-20', 2.6, 'left'), timed(2, '2026-05-20', 2.5, 'left', 'stopwatch')]) },
  { id: 'td-not-computed', covers: 'the shuttle: dated, no difference computed', input: td([shuttle(1, '2026-04-20', 6, 3), shuttle(2, '2026-05-20', 7, 1)]) },
  { id: 'td-505-sides', covers: 'left and right on one day are two groups; two rights on the first day after are named for the right only',
    input: td([timed(1, '2026-04-20', 2.61, 'left'), timed(2, '2026-04-20', 2.58, 'right'), timed(3, '2026-05-20', 2.55, 'left'),
      timed(4, '2026-05-20', 2.6, 'right'), timed(5, '2026-05-20', 2.57, 'right'), timed(6, '2026-06-10', 2.5, 'right')]) },
  { id: 'td-session-days', covers: 'results on and between session days are on neither side; a result recorded after asOf is not seen',
    input: td([BEFORE, result(3, '2026-05-04', 31), result(4, '2026-05-10', 31.5), result(5, '2026-05-15', 33),
      result(6, '2026-06-01', 34, { recorded_at: '2026-07-01T12:00:00Z' })]) },
  { id: 'td-no-before', covers: 'nothing before the work', input: td([AFTER]) },
  { id: 'td-version-not-known', covers: 'a version not stored', input: td([BEFORE, result(2, '2026-05-20', 32, {}, { protocolVersion: null })]) },
  { id: 'td-versions-differ', covers: 'another version', input: td([BEFORE, result(2, '2026-05-20', 32, {}, { protocolVersion: 2 })]) },
  { id: 'td-units-differ', covers: 'another unit', input: td([BEFORE, result(2, '2026-05-20', 12.6, { unit: 'in' })]) },
  { id: 'td-heights', covers: 'the height in force each day: a reading replaced by a correction dated earlier is not used, the last recorded of a day is, a later one is not',
    input: td([BEFORE, AFTER], { heights: [
      height('h1', '2026-04-10', 160), height('h2', '2026-04-01', 150, { supersedesHeightId: 'h1', recordedAt: '2026-04-02T12:00:00Z' }),
      height('h3', '2026-05-19', 152), height('h4', '2026-05-19', 151.5, { recordedAt: '2026-05-19T23:00:00Z' }), height('h5', '2026-05-25', 153)] }) },
  { id: 'td-height-corrected-late', covers: 'a correction recorded after asOf is not yet known: the reading it replaces stands',
    input: td([BEFORE, AFTER], { heights: [
      height('h1', '2026-04-01', 160), height('h2', '2026-04-01', 150, { supersedesHeightId: 'h1', recordedAt: '2026-07-01T12:00:00Z' })] }) },
  { id: 'td-no-session-days', covers: 'no delivered session', input: td([BEFORE, AFTER], { work: { ...WORK, sessionDays: [] } }) },
  { id: 'td-other-gym-athlete', covers: 'rows of another gym and another athlete, and a work of another',
    input: td([result(1, '2026-04-20', 30, {}, { organizationId: 'org-other' }), AFTER],
      { heights: [height('h1', '2026-04-01', 150, { athleteId: 'athlete-other' })], work: { ...WORK, athleteId: 'athlete-other' } }) },
  { id: 'td-skill-rating', covers: 'a skill rating is not a test: the loader leaves it out, and one given is unreadable',
    input: td([BEFORE, AFTER, result(3, '2026-05-20', 3, { kind: 'skill_rating' as unknown as 'jump', protocol_id: 'ppbf-skill-rubric-jab' })]) },
  { id: 'td-duplicate-result', covers: 'two rows with one assessment id', input: td([BEFORE, result(1, '2026-05-20', 32)]) },
  { id: 'td-unreadable-height', covers: 'a height of 0', input: td([BEFORE, AFTER], { heights: [height('h1', '2026-04-01', 0)] }) },
  { id: 'td-duplicate-height', covers: 'two heights with one id', input: td([BEFORE, AFTER], { heights: [height('h1', '2026-04-01', 150), height('h1', '2026-05-01', 151)] }) },
  { id: 'td-unreadable-session-day', covers: 'a session day that is not a calendar day', input: td([BEFORE, AFTER], { work: { ...WORK, sessionDays: ['2026-05-32'] } }) },
];

const TEST_DAY_OUTCOMES = TEST_DAY_CASES.map((c) => ({ ...c, expected: testDayChanges(c.input) }));

function buildGolden(): string {
  const head = JSON.stringify({
    schema: 1,
    sources: ['apps/web/src/server/pilot/improvementTestDayAndLoad.ts'],
    generatedBy: 'apps/web/src/server/pilot/improvementTestDayAndLoadGolden.test.ts',
    note: 'Synthetic parity fixtures: made-up rows of pilot.assessments and pilot.athlete_heights. '
      + 'Test days go by protocol and side: before is the latest day before the first '
      + 'session day, after the FIRST day after the last, of results recorded by asOf; one result each side with one '
      + 'version and one unit gets buildRetestPairs\' difference, else the causes are named. Parity proves '
      + 'equivalence on these inputs, not validity.',
    testDayReasons: TEST_DAY_REASONS,
    testDayRefusals: TEST_DAY_REFUSALS,
  }).slice(0, -1);
  const list = (cases: readonly object[]) => cases.map((c) => JSON.stringify(c)).join(',\n');
  return `${head},\n"testDayCases": [\n${list(TEST_DAY_OUTCOMES)}\n]}\n`;
}

describe('test-day change and load golden vectors', () => {
  const text = buildGolden();

  it('the committed golden file matches what the TypeScript computes', () => {
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    // Read before anything is written, and never written in CI (readersGolden.test.ts).
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
      fs.writeFileSync(GOLDEN_FILE, text);
      return;
    }
    expect(committed).toBe(text);
  });

  it('case ids are unique', () => {
    const ids = TEST_DAY_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('the test-day cases reach the three results, every difference, every reason and every refusal', () => {
    expect([...new Set(TEST_DAY_OUTCOMES.map((c) => c.expected.state))].sort()).toEqual(['not_stated', 'read', 'refused']);
    const groups = TEST_DAY_OUTCOMES.flatMap((c) => (c.expected.state === 'read' ? c.expected.groups : []));
    expect([...new Set(groups.map((g) => g.difference?.kind ?? null))].sort())
      .toEqual(['less', 'more', 'not_compared', 'not_computed', 'same', null].sort());
    const reasons = TEST_DAY_OUTCOMES.flatMap((c) => (c.expected.state === 'not_stated' ? c.expected.reasons : []))
      .concat(groups.flatMap((g) => g.reasons));
    expect([...new Set(reasons)].sort()).toEqual([...TEST_DAY_REASONS].sort());
    const refusals = TEST_DAY_OUTCOMES.flatMap((c) => (c.expected.state === 'refused' ? c.expected.refusals.map((r) => r.reason) : []));
    expect([...new Set(refusals)].sort()).toEqual([...TEST_DAY_REFUSALS].sort());
    expect(groups.some((g) => g.laterDays.length > 0)).toBe(true);
    expect(groups.flatMap((g) => [...g.before, ...g.after]).some((r) => r.height !== null)).toBe(true);
  });
});
