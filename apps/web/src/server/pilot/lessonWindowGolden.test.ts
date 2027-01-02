/**
 * Golden vectors for the lesson's baseline window (SHADOW_LESSON_BAR_V2.md section 9 point 1): the 84 gym days counted back
 * from the last session before the lesson.
 *
 * The values of the lesson bar were tested in a simulation that cuts the baseline with ppbf_sim/lesson_series.py `current`.
 * This suite writes which sessions the app keeps (lessonTestedRange.ts, and the whole judging) to
 * research/sim/golden/lesson_window.json and fails when the file no longer matches; the Python suite holds the simulator's cut
 * to the same file. The simulator knows whole days only, so a case that turns on a clock is marked `simulator: false`.
 * Every record is made up.
 *
 * To regenerate after a deliberate change:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/lessonWindowGolden
 * then run `python3 -m pytest research/sim` and commit both.
 */

import fs from 'node:fs';
import path from 'node:path';

import { gymDayIso, parseInstantAsGymTime } from '../../lib/gymTime';
import type { LearningPolicyRow } from './learningPolicies';
import { APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_PATTERN_FORMATION_V1 } from './learningPolicyApprovedV1';
import { judgeLessons } from './lessonJudgement';
import { APPROVED_LESSON_POLICY_V2 } from './lessonPolicyApprovedV2';
import { LESSON_TESTED_RANGE, lessonBaselineWindows } from './lessonTestedRange';
import type { StoredBehaviourReading } from './patterns/fromStore';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../..', 'research/sim/golden/lesson_window.json');
const MS_PER_DAY = 86_400_000;
/** The gym's clock on a day counted from the case's first day. */
const from = (first: string) => (day: number, clock = '18:00'): string => (
  parseInstantAsGymTime(`${new Date(Date.parse(first) + day * MS_PER_DAY).toISOString().slice(0, 10)}T${clock}:00`)!.toISOString()
);
/** The gym's calendar date as a whole day number, as lessonTestedRange.ts and patterns/tiers.ts have it. */
const dayOf = (time: string): number => Date.parse(`${gymDayIso(time)}T00:00:00Z`) / MS_PER_DAY;

interface WindowCase {
  readonly why: string;
  /** False when the case turns on a clock, which the simulator does not have. */
  readonly simulator: boolean;
  /** Session id to its readings' times. */
  readonly sessions: Readonly<Record<string, readonly string[]>>;
  readonly startedAt: string;
}

/** No clock change from day 0, 1 April 2026, to October. */
const on = from('2026-04-01');
const one = (...days: number[]) => Object.fromEntries(days.map((day) => [`day-${day}`, [on(day)]]));

const WINDOW_CASES: Record<string, WindowCase> = {
  'the 84th day back is in, the 85th is out': { why: 'the edge', simulator: true, sessions: one(15, 16, 60, 100), startedAt: on(101) },
  'two sessions on the 84th day': { why: 'a day is in or out whole', simulator: true, sessions: { ...one(15, 60, 100), early: [on(16, '09:00')], late: [on(16, '20:00')] }, startedAt: on(101) },
  'two sessions on the 85th day': { why: 'a day is in or out whole', simulator: true, sessions: { ...one(16, 60, 100), early: [on(15, '09:00')], late: [on(15, '20:00')] }, startedAt: on(101) },
  'a lesson an hour after the last session': { why: 'counted from the session', simulator: true, sessions: one(15, 16, 60, 100), startedAt: on(100, '19:00') },
  'a lesson nine days after the last session': { why: 'counted from the lesson it would lose days 16 to 24', simulator: true, sessions: one(15, 16, 20, 24, 60, 100), startedAt: on(109) },
  'a cut that leaves one': { why: 'every older session goes', simulator: true, sessions: one(1, 5, 9, 100), startedAt: on(101) },
  'nothing to cut': { why: 'a short record is whole', simulator: true, sessions: one(80, 90, 100), startedAt: on(101) },
  'the older session earlier in the day than the last': { why: '84 times 24 hours would lose it', simulator: false, sessions: { old: [on(16, '09:00')], older: [on(15, '23:00')], ...one(100) }, startedAt: on(101) },
  'the clocks go forward in between': {
    why: '84 times 24 hours is an hour more than 84 gym days, and would keep one of the 85th', simulator: false, startedAt: from('2026-01-20')(85),
    sessions: { older: [from('2026-01-20')(-1, '23:30')], old: [from('2026-01-20')(0, '00:10')], last: [from('2026-01-20')(84, '00:10')] },
  },
  'the clocks go back in between': {
    why: '84 times 24 hours is an hour less than 84 gym days, and would lose one of the 84th', simulator: false, startedAt: from('2026-09-20')(85),
    sessions: { older: [from('2026-09-20')(-1, '23:30')], old: [from('2026-09-20')(0, '23:55')], last: [from('2026-09-20')(84, '23:50')] },
  },
  'a session past midnight into the 84th day': { why: 'part of it is before the window, so it is left out whole', simulator: false, sessions: { across: [on(15, '23:50'), on(16, '00:10')], ...one(16, 100) }, startedAt: on(101) },
  'a last session past midnight': { why: 'nothing shows on which day it was held, so both are given', simulator: false, sessions: { ...one(15, 16, 17), last: [on(100, '23:50'), on(101, '00:10'), on(101, '00:20')] }, startedAt: on(102) },
  'a session under way at the lesson': { why: 'it is in neither phase; its day is tried as the last one too', simulator: false, sessions: { ...one(13, 14, 16, 98), 'under way': [on(100, '17:50'), on(100, '18:10')] }, startedAt: on(100) },
};

/** Whole records, two coaches coding six chances alike in three settings: how many of the six show the fault, by day. */
interface JudgedCase {
  readonly why: string;
  readonly faults: Readonly<Record<number, number>>;
  /** Days coded by a third coach alone, who is in no calibrated pair. */
  readonly uncounted?: readonly number[];
}

const BEFORE = [0, 3, 7, 10, 14, 17, 21, 24, 28, 31];
const AFTER = [35, 38, 42, 45, 49];
const record = (before: readonly number[], old: Readonly<Record<number, number>> = {}): Record<number, number> => (
  Object.fromEntries([...Object.entries(old).map(([day, faults]) => [day, faults]), ...before.map((day) => [day, 6]), ...AFTER.map((day) => [day, 0])])
);
const JUDGED_CASES: Record<string, JudgedCase> = {
  'an old clear session on the 85th day': { why: 'cut, so the lesson is judged on the faults alone', faults: record(BEFORE, { [-54]: 0 }) },
  'an old clear session on the 84th day': { why: 'in, so there is no effect to see', faults: record(BEFORE, { [-53]: 0 }) },
  'a cut that leaves too few sessions': { why: 'ten sessions, eight of them in the window; nine were tested', faults: record(BEFORE.slice(2), { [-60]: 6, [-54]: 6 }) },
  'a last session that no counting coach coded': { why: 'it still sets the window: counted from day 28 the clear session of day -55 would be in', faults: record(BEFORE, { [-55]: 0 }), uncounted: [31] },
};

const START = 32;
const SCOPE = { organizationId: 'org-fixture', athleteId: 'athlete-fixture', behaviourKey: 'behaviour-fixture' };
const SETTINGS = ['setting-a', 'setting-b', 'setting-c', 'setting-a', 'setting-b', 'setting-c'];
const readingsOf = (athlete: string, day: number, faults: number, coaches: readonly string[]): StoredBehaviourReading[] => (
  SETTINGS.flatMap((setting, chance) => coaches.map((coach) => ({
    observation_id: `${athlete}/${day}/${chance}/${coach}`, organization_id: SCOPE.organizationId, athlete_id: athlete, behaviour_key: SCOPE.behaviourKey,
    episode_id: `${athlete}/${day}/${chance}`, session_key: `day-${day}`, task_context_key: setting, task_constraint: 'live' as const,
    fatigue_context: 'unknown' as const, polarity: chance < faults ? 'occurrence' as const : 'counterexample' as const, attribution_target: 'athlete' as const,
    attribution_certainty: 'probable' as const, source_type: 'coach_tag' as const, source_quality: 'moderate' as const, interpretation: 'human_observed' as const,
    observer_account_id: coach, supersedes_observation_id: null, observed_at: new Date(Date.parse(on(day)) + chance * 60_000).toISOString(),
  })))
);
/** Another athlete, coded by the same two coaches all along: what calibrates them. */
const PAIR = [-3, 1, 8, 15, 22, 29, 36, 43, 50].flatMap((day) => readingsOf('athlete-other', day, 3, ['coach-a', 'coach-b']));
const bar = (policy_kind: LearningPolicyRow['policy_kind'], parameters: LearningPolicyRow['parameters']): LearningPolicyRow => ({
  policy_id: `policy-${policy_kind}`, policy_kind, version: 1, status: 'active', parameters, citations: [], supersedes_policy_id: null,
  ratified_by_account_id: 'fixture-account', ratified_by_role: 'organization_admin', ratified_at: on(-90),
});
const BARS = [bar('pattern_formation', APPROVED_PATTERN_FORMATION_V1), bar('observer_calibration', APPROVED_OBSERVER_CALIBRATION_V1), bar('athlete_lesson', APPROVED_LESSON_POLICY_V2)];
const endOf = (day: number): string => new Date(Date.parse(on(day + 1, '00:00')) - 1).toISOString();

function windowOf({ sessions, startedAt }: WindowCase) {
  const readings = Object.entries(sessions).flatMap(([sessionId, times]) => times.map((observedAt) => ({ sessionId, observedAt })));
  return lessonBaselineWindows(readings, startedAt).map(({ lastDay, baselineFrom, sessionIds }) => ({ lastDay, baselineFrom, kept: [...sessionIds].sort() }));
}

function judged({ faults, uncounted = [] }: JudgedCase) {
  const days = Object.keys(faults).map(Number);
  const rows = days.flatMap((day) => readingsOf(SCOPE.athleteId, day, faults[day], uncounted.includes(day) ? ['coach-c'] : ['coach-a', 'coach-b']));
  const [startedAt, endedAt] = [on(START), on(START, '18:30')];
  const answer = judgeLessons({
    ...SCOPE, improvementDirection: 'decrease', reviewPoint: endOf(50), activePolicies: BARS, gymReadings: [...PAIR, ...rows],
    firstEstablishedCutoff: endOf(28), savedTakeBacks: new Map(), everLabelled: new Set(), visitDays: [],
    executions: [{
      executionId: 'lesson', protocolId: 'protocol', behaviourKey: SCOPE.behaviourKey, startedAt, endedAt, adherence: 'delivered_as_planned',
      patternSnapshotId: 'snapshot', patternEstablishedWhenBegun: true,
      inputs: {
        intervention: {
          ...SCOPE, interventionId: 'lesson', decisionId: 'decision', startedAt, endedAt, trainedTaskContextKey: SETTINGS[0], description: 'fixture', adherence: 'delivered_as_planned',
        },
        gaps: [], outcome: { outcomeId: 'outcome', interventionId: 'lesson', matchState: 'match', reviewedByAccountId: 'coach-a', reviewedAt: on(49, '20:00') },
      },
    }],
  });
  if (answer.state !== 'judged' || answer.lessons[0].state === 'no_look' || answer.lessons[0].watch.state !== 'watched') throw new Error(JSON.stringify(answer));
  const { look, watch } = answer.lessons[0];
  return {
    baselineFrom: look.baselineFrom, compared: [...new Set(look.evaluation.compared!.before.map((reading) => reading.sessionId))],
    blockers: look.evaluation.blockers, label: watch.standing === 'standing' ? watch.decision.label : null,
  };
}

const golden = {
  schema: 'ppbf-lesson-window-golden/1',
  source: 'apps/web/src/server/pilot/lessonTestedRange.ts and lessonJudgement.ts',
  generatedBy: 'apps/web/src/server/pilot/lessonWindowGolden.test.ts',
  note: 'Made-up records. A day is the gym\'s calendar date as a whole number of days since 1970-01-01. `kept` are the sessions in the baseline window, `lastDay` the day it is counted from.',
  baselineDays: LESSON_TESTED_RANGE.baselineDays,
  windows: Object.entries(WINDOW_CASES).map(([id, each]) => ({
    id, why: each.why, simulator: each.simulator, startedAt: each.startedAt, startDay: dayOf(each.startedAt),
    sessions: Object.entries(each.sessions).map(([sessionId, readings]) => ({ sessionId, day: each.simulator ? dayOf(readings[0]) : null, readings })),
    expected: windowOf(each),
  })),
  judged: Object.entries(JUDGED_CASES).map(([id, each]) => ({
    id, why: each.why, startDay: dayOf(on(START)),
    sessions: Object.keys(each.faults).map(Number).sort((left, right) => left - right).map((day) => ({ sessionId: `day-${day}`, day: dayOf(on(day)), faults: each.faults[day], counted: !each.uncounted?.includes(day) })),
    expected: judged(each),
  })),
};

test('the golden file holds what the app does today', () => {
  // One case a line, so a diff shows the case.
  const lines = (cases: readonly unknown[]) => cases.map((each) => `  ${JSON.stringify(each)}`).join(',\n');
  const { windows, judged: whole, ...head } = golden;
  const text = `${JSON.stringify(head, null, 1).slice(0, -2)},\n "windows": [\n${lines(windows)}\n ],\n "judged": [\n${lines(whole)}\n ]\n}\n`;
  expect(JSON.parse(text)).toEqual(golden);
  // Read before anything is written, and never rewritten in CI, so it cannot pass by rewriting its own answer.
  const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
  if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
    fs.writeFileSync(GOLDEN_FILE, text);
    return;
  }
  expect(committed).toBe(text);
});

test('the cases tell the right cut from the two wrong ones', () => {
  /** The sessions whose first reading is no more than 84 times 24 hours before a time. */
  const byHours = ({ sessions }: WindowCase, before: string): string[] => (
    Object.entries(sessions).filter(([, [first]]) => Date.parse(first) >= Date.parse(before) - LESSON_TESTED_RANGE.baselineDays * MS_PER_DAY).map(([id]) => id).sort()
  );
  const lastOf = ({ sessions }: WindowCase): string => Object.values(sessions).map(([first]) => first).sort().at(-1)!;
  const differ = (cut: (each: WindowCase) => string[]) => Object.entries(WINDOW_CASES)
    .filter(([, each]) => JSON.stringify(cut(each)) !== JSON.stringify(windowOf(each)[0].kept)).map(([id]) => id);
  expect(differ((each) => byHours(each, lastOf(each)))).toEqual(expect.arrayContaining([
    'the older session earlier in the day than the last', 'the clocks go forward in between', 'the clocks go back in between',
  ]));
  expect(differ((each) => byHours(each, each.startedAt))).toContain('a lesson nine days after the last session');
});
