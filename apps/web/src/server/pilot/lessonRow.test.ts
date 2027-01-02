/**
 * What each answer about a lesson becomes as a row, on hand-made answers: which columns are filled, what the evaluation says, and
 * when there is no row. Real records end to end, and what the table takes, are lessonEvaluator.pg.test.ts. Made up.
 */

import { assertLessonEvaluation } from './knowledgeLadderWriter';
import { LESSON_LABELS, type LessonLabel } from './learningPolicies';
import type { JudgedLesson } from './lessonJudgement';
import type { LessonTakeBack } from './lessonLabelStep';
import { lessonRow, type LessonBarIds, type UnjudgedLesson } from './lessonRow';
import type { StoredBehaviourReading } from './patterns/fromStore';

jest.mock('./db', () => ({ query: jest.fn(() => { throw new Error('nothing may be read'); }) }));

type Input = Parameters<typeof lessonRow>[0];
type Looked = Extract<JudgedLesson, { state: 'looked' }>;
type Answer = Omit<Looked, 'takeBacks' | 'alsoWithheld'>;

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [BEFORE, AFTER, REVISED, LATE, OTHER] = [1, 2, 3, 4, 5].map(uuid);
const BARS: LessonBarIds = { lesson: uuid(11), pattern: uuid(12), calibration: uuid(13) };
const REVIEW_POINT = '2026-07-01T03:59:59.999Z';
const TAKE_BACK: LessonTakeBack = {
  rule: 'EFFECT_RULE_FAILS', week: 4, at: '2026-06-20T22:00:00.000Z', sessionId: 'day:2026-06-20',
  restedOn: [{ observationId: AFTER, sessionId: 'day:2026-06-20', counted: true }],
};
const OF_MOVED_DATES: LessonTakeBack = {
  rule: 'FAULTS_IN_A_ROW', week: null, at: '2026-06-22T22:00:00.000Z', sessionId: 'day:2026-06-22', datesMoved: true,
  restedOn: [{ observationId: AFTER, sessionId: 'day:2026-06-22', counted: false, datesMoved: true }],
};
const bare = ({ rule, week, at, sessionId, datesMoved }: LessonTakeBack) => ({ rule, week, at, sessionId, ...(datesMoved && { datesMoved }) });

const reading = (observation_id: string, over: Partial<StoredBehaviourReading> = {}) => (
  { observation_id, observed_at: '2026-06-10T22:00:00.000Z', supersedes_observation_id: null, ...over } as StoredBehaviourReading);
const READINGS = [reading(BEFORE), reading(AFTER), reading(OTHER)];

const LOOK = {
  baselineFrom: '2026-04-01T04:00:00.000Z', patternSnapshotId: uuid(21), patternEstablishedWhenBegun: true,
  evaluation: {
    evaluatedAt: '2026-06-15T03:59:59.999Z', compared: { before: [{ observationId: BEFORE }], after: [{ observationId: AFTER }] },
    // Three made-up words, so none can stand in for another.
    singleCase: { verdict: 'ruling-c', singleCase: { verdict: 'nap' }, dualCriterion: { verdict: 'dual' } },
  },
};
/** A lesson with its look, as the label step answers of it. */
function looked(standing: string, label: LessonLabel | null = null, over: Record<string, unknown> = {}, datesMoved = false): Answer {
  const reached = label === null ? 0 : LESSON_LABELS.indexOf(label) + 1;
  return {
    state: 'looked', executionId: 'exec-1', datesMoved, look: LOOK,
    watch: {
      state: 'watched', standing, takenBack: [], saved: [], watchEnded: null, followUps: [{ week: 1 }], stuck: true, relapsed: [], recheck: { state: 'due', lastSeenOn: '2026-06-20' },
      decision: {
        label, notCounted: [{ made: 'up' }],
        standings: LESSON_LABELS.map((each, index) => ({
          label: each, state: index < reached ? 'reached' : 'not_enough_yet', demonstrations: ['exec-1'], reasons: index < reached ? [] : ['TOO_FEW_DEMONSTRATIONS'], openAlongside: ['exec-9'],
        })),
      },
      ...over,
    },
  } as unknown as Answer;
}
const noLook = (...reasons: string[]): Answer => ({ state: 'no_look', executionId: 'exec-1', reasons, datesMoved: false }) as unknown as Answer;
const reviewMissing = { state: 'review_missing', executionId: 'exec-1', datesMoved: false, look: LOOK, watch: looked('standing', 'improved_after').watch } as unknown as Answer;

const rowOf = (answer: Answer | UnjudgedLesson, over: Partial<Input> & { takeBacks?: readonly LessonTakeBack[]; alsoWithheld?: readonly Answer[] } = {}) => {
  const { takeBacks = [], alsoWithheld, ...input } = over;
  return lessonRow({
    answer: { ...answer, takeBacks, ...(alsoWithheld && { alsoWithheld }) } as JudgedLesson, barsInForce: BARS, judgedUnder: BARS, patternEstablishedWhenBegun: true,
    outcomeId: 'review-1', saved: null, readings: READINGS, reviewPoint: REVIEW_POINT, ...input,
  });
};
/** The row, whose evaluation the writer takes and which names no label. */
function savedRow(...args: Parameters<typeof rowOf>) {
  const row = rowOf(...args)!;
  expect(row).not.toBeNull();
  expect(() => assertLessonEvaluation(JSON.parse(JSON.stringify(row.evaluation)))).not.toThrow();
  for (const word of LESSON_LABELS) expect(JSON.stringify(row.evaluation)).not.toContain(word);
  return row;
}

test('a label that stands: every column, and only the fields the row may hold', () => {
  expect(savedRow(looked('standing', 'likely_worked', { relapsed: ['exec-0'] }), { takeBacks: [TAKE_BACK] })).toEqual({
    lesson: {
      interventionId: 'exec-1', outcomeId: 'review-1', patternSnapshotId: uuid(21), label: 'likely_worked',
      verdicts: { rulingC: 'ruling-c', mannWhitneyNap: 'nap', dualCriterion: 'dual' },
    },
    admittedObservationIds: [BEFORE, AFTER],
    evaluation: {
      standing: 'standing', datesMoved: false, reasons: [], about: [],
      steps: [
        { state: 'reached', demonstrations: ['exec-1'], reasons: [] }, { state: 'reached', demonstrations: ['exec-1'], reasons: [] },
        { state: 'not_enough_yet', demonstrations: ['exec-1'], reasons: ['TOO_FEW_DEMONSTRATIONS'] },
      ],
      takenBack: [], watchEnded: null, relapsed: ['exec-0'], look: { at: LOOK.evaluation.evaluatedAt, baselineFrom: LOOK.baselineFrom }, judgedUnder: BARS,
      labelled: true, patternEstablishedWhenBegun: true, alsoWithheld: [], takeBacks: [TAKE_BACK],
    },
  });
});

describe('the label is filled only while it stands, under the bars in force (F2)', () => {
  test.each([
    ['taken_back', { takenBack: [TAKE_BACK, OF_MOVED_DATES] }, { takenBack: [bare(TAKE_BACK), bare(OF_MOVED_DATES)] }],
    ['watch_ended', { watchEnded: { reason: 'OTHER_LESSON_START_UNKNOWN', at: null } }, { watchEnded: { reason: 'OTHER_LESSON_START_UNKNOWN', at: null } }],
    ['no_label', {}, {}],
  ])('%s: no label, and the look, its tests and its reports stay', (standing, watch, shown) => {
    // The label step still names the label earned; a row never does.
    const row = savedRow(looked(standing, standing === 'no_label' ? null : 'improved_after', watch));
    expect(row.lesson).toMatchObject({ label: null, patternSnapshotId: uuid(21), verdicts: { rulingC: 'ruling-c' } });
    expect(row.admittedObservationIds).toEqual([BEFORE, AFTER]);
    expect(row.evaluation).toMatchObject({ standing, labelled: false, reasons: [], ...shown });
  });

  test('refused: its reasons and whose trouble it is, and nothing else of the label', () => {
    const row = savedRow({ ...looked(''), watch: { state: 'refused', reasons: ['LOOK_OUT_OF_DATE'], about: ['exec-0'], saved: [] } } as unknown as Answer);
    expect(row.lesson.label).toBeNull();
    expect(row.evaluation).toMatchObject({ standing: 'refused', reasons: ['LOOK_OUT_OF_DATE'], about: ['exec-0'], steps: [] });
  });

  test.each(['lesson', 'pattern', 'calibration'] as const)('one that stands under another %s bar: it says so, and the label stays empty', (bar) => {
    const judgedUnder = { ...BARS, [bar]: uuid(99) };
    const row = savedRow(looked('standing', 'improved_after'), { judgedUnder, saved: { labelled: true } });
    expect(row.lesson.label).toBeNull();
    expect(row.evaluation).toMatchObject({ standing: 'standing', judgedUnder, labelled: true });
  });

  test('once given, a label is remembered whatever the answer is, and a lesson that never had one is not said to', () => {
    for (const answer of [looked('taken_back', 'improved_after', { takenBack: [TAKE_BACK] }), looked('no_label'), noLook('NO_LOOK_YET')]) {
      expect(savedRow(answer, { saved: { labelled: true } }).evaluation.labelled).toBe(true);
      expect(savedRow(answer, { saved: { labelled: false } }).evaluation.labelled).toBe(false);
    }
  });
});

test('an answer from moved dates says so, whatever it says: nothing in it is a date anybody gave', () => {
  const refused = { ...looked(''), datesMoved: true, watch: { state: 'refused', reasons: ['LOOK_OUT_OF_DATE'], about: [], saved: [] } } as unknown as Answer;
  for (const answer of [looked('no_label', null, {}, true), refused, { ...noLook('TOO_MANY_POSSIBLE_LOOKS'), datesMoved: true }, { ...reviewMissing, datesMoved: true }] as Answer[]) {
    expect(savedRow(answer, { saved: { labelled: false } }).evaluation.datesMoved).toBe(true);
    expect(savedRow(looked('no_label'), { alsoWithheld: [answer] }).evaluation.alsoWithheld.map((each) => each.datesMoved)).toEqual([true]);
  }
});

describe('no answer (N1)', () => {
  const nothing = { interventionId: 'exec-1', outcomeId: null, patternSnapshotId: null, label: null, verdicts: null };

  test.each([
    ['NO_LOOK_YET', noLook('NO_LOOK_YET')], ['REVIEW_MISSING', reviewMissing], ['TOO_MANY_POSSIBLE_LOOKS', noLook('TOO_MANY_POSSIBLE_LOOKS')],
    ['NOT_BEGUN_BY_REVIEW_POINT', noLook('NOT_BEGUN_BY_REVIEW_POINT')],
  ] as const)('%s: a lesson with a row gets one that says it, with its take-backs whole and nothing of a look; one without gets none', (code, answer) => {
    const row = savedRow(answer, { saved: { labelled: true }, takeBacks: [TAKE_BACK, OF_MOVED_DATES] });
    expect(row).toEqual({
      lesson: nothing, admittedObservationIds: [],
      evaluation: {
        standing: 'not_answered', datesMoved: false, reasons: [code], about: [], steps: [], takenBack: [], watchEnded: null, relapsed: [], look: null,
        judgedUnder: BARS, labelled: true, patternEstablishedWhenBegun: true, alsoWithheld: [], takeBacks: [TAKE_BACK, OF_MOVED_DATES],
      },
    });
    expect(rowOf(answer)).toBeNull();
  });

  test('a judging that ran out of time: a lesson with a row gets one that says it, with its take-backs, and one without gets none', () => {
    const outOfTime = { ...noLook('TIME_LIMIT') } as unknown as UnjudgedLesson;
    expect(savedRow(outOfTime, { saved: { labelled: true }, takeBacks: [TAKE_BACK] }).evaluation).toMatchObject({ standing: 'not_answered', reasons: ['TIME_LIMIT'], labelled: true, takeBacks: [TAKE_BACK] });
    expect(rowOf(outOfTime)).toBeNull();
  });

  test('a take-back found with no answer gets a row of its own; before the look or the review it holds the code and the take-back, and nothing another judging read', () => {
    const looks = looked('taken_back', 'improved_after', { takenBack: [TAKE_BACK] });
    // The review missing in another judging would say that there is a look, or that a session was dated on two days.
    const over = { takeBacks: [TAKE_BACK], alsoWithheld: [looks, { ...reviewMissing, datesMoved: true } as unknown as Answer] };
    for (const [answer, code] of [[noLook('NO_LOOK_YET'), 'NO_LOOK_YET'], [reviewMissing, 'REVIEW_MISSING']] as const) {
      const row = savedRow(answer, over);
      expect(row).toEqual({
        lesson: { interventionId: 'exec-1', outcomeId: null, patternSnapshotId: null, label: null, verdicts: null }, admittedObservationIds: [],
        evaluation: {
          standing: 'not_answered', datesMoved: false, reasons: [code], about: [], steps: [], takenBack: [], watchEnded: null, relapsed: [], look: null, judgedUnder: BARS,
          labelled: false, patternEstablishedWhenBegun: true, alsoWithheld: [], takeBacks: [TAKE_BACK],
        },
      });
      // The night after it has a row, and that one is the same.
      expect(savedRow(answer, { ...over, saved: { labelled: false } })).toEqual(row);
      expect(rowOf(answer, { alsoWithheld: [looks] })).toBeNull();
    }
    const other = savedRow(noLook('TOO_MANY_POSSIBLE_LOOKS'), over);
    expect(other.evaluation).toMatchObject({ standing: 'not_answered', takeBacks: [TAKE_BACK] });
    expect(other.evaluation.alsoWithheld.map(({ standing }) => standing)).toEqual(['taken_back', 'not_answered']);
  });
});

test('the other answers that withheld the label are kept once each, and never one that says the same as the answer itself', () => {
  const moved = looked('taken_back', 'improved_after', { takenBack: [OF_MOVED_DATES] }, true);
  const { evaluation, lesson } = savedRow(looked('no_label'), { alsoWithheld: [moved, moved, looked('no_label'), reviewMissing, noLook('NO_LOOK_YET')] });
  expect(lesson.label).toBeNull();
  expect(evaluation.alsoWithheld.map(({ standing, datesMoved, reasons }) => [standing, datesMoved, reasons])).toEqual([
    ['taken_back', true, []], ['not_answered', false, ['REVIEW_MISSING']], ['not_answered', false, ['NO_LOOK_YET']],
  ]);
  expect(evaluation.alsoWithheld[0].takenBack).toEqual([bare(OF_MOVED_DATES)]);
});

test('the admitted reports are those compared, less one that any report replaces or names, and one dated after the review point', () => {
  const compared = { before: [{ observationId: BEFORE }, { observationId: REVISED }], after: [{ observationId: AFTER }, { observationId: LATE }] };
  const answer = { ...looked('standing', 'improved_after'), look: { ...LOOK, evaluation: { ...LOOK.evaluation, compared } } } as unknown as Answer;
  const late = '2026-07-01T04:00:00.000Z';
  // OTHER is a failed capture that names REVISED: it replaces nothing for the engine, and the table refuses the id all the same.
  const readings = [reading(BEFORE), reading(AFTER, { observed_at: REVIEW_POINT }), reading(REVISED), reading(LATE, { observed_at: late }), reading(OTHER, { supersedes_observation_id: REVISED, source_quality: 'failed' })];
  expect(savedRow(answer, { readings }).admittedObservationIds).toEqual([BEFORE, AFTER]);
});
