/**
 * Golden vectors for the pattern tiers (ALGO-SIM-REPLAY, Track A): the step from stored taps to
 * emerging, pattern, established or none.
 *   - evaluateStoredPatternStanding, observationFromStored, barInForce  (fromStore.ts)
 *   - evaluatePatternTiers, patternWindowPhase                          (tiers.ts)
 *   - admitObservations                                                 (evidence.ts)
 *   - assessPairCalibration, applyOngoingDoubleCoding                   (inference/reliability.ts)
 *   - lastClosedReviewPoint                                             (knowledgeLadderWriter.ts)
 *
 * The simulation lane re-implements them in Python (research/sim/ppbf_sim/pattern_tiers.py). This
 * suite writes the TypeScript answers for a fixed set of made-up readings to
 * research/sim/golden/pattern_tiers.json and fails when the file no longer matches. Same pattern as
 * readersGolden.test.ts.
 *
 * NO POLICY LIVES HERE. The small bars are chosen to hit branches; the approved bars are imported.
 * Every reading is made up.
 *
 * Regenerate after a deliberate change to one of those files:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/patterns/patternTiersGolden
 * then run `python3 -m pytest research/sim` and commit both.
 */

import fs from 'node:fs';
import path from 'node:path';

jest.mock('../db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));

import { lastClosedReviewPoint } from '../knowledgeLadderWriter';
import type { LearningPolicyRow, PatternFormationBar } from '../learningPolicies';
import { APPROVED_OBSERVER_CALIBRATION_V1, APPROVED_PATTERN_FORMATION_V1 } from '../learningPolicyApprovedV1';
import { admitObservations } from './evidence';
import { evaluateStoredPatternStanding, observationFromStored, type StoredBehaviourReading } from './fromStore';
import { evaluatePatternTiers } from './tiers';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../../../research/sim/golden/pattern_tiers.json');

// One reading as a row, so the file stays readable. `key` null is a reading that names no attempt.
const FIELDS = [
  'id', 'athlete', 'session', 'context', 'key', 'at', 'coach', 'shown', 'target', 'certainty',
  'source', 'quality', 'interpretation', 'supersedes', 'gym', 'behaviour',
] as const;
type Row = readonly [
  id: string, athlete: string, session: string, context: string, key: string | null, at: string, coach: string | null, shown: boolean,
  target: string, certainty: string, source: string, quality: string, interpretation: string, supersedes: string | null,
  gym: string, behaviour: string,
];
const GYM = 'FAKE-GYM';
const BEHAVIOUR = 'fake-low-guard';

function stored(row: Row): StoredBehaviourReading {
  const [id, athlete, session, context, key, at, coach, shown, target, certainty, source, quality, interpretation, supersedes, gym, behaviour] = row;
  return {
    observation_id: id, organization_id: gym, athlete_id: athlete, behaviour_key: behaviour, episode_id: key as string,
    session_key: session, task_context_key: context, task_constraint: 'controlled', fatigue_context: 'unknown',
    polarity: shown ? 'occurrence' : 'counterexample', attribution_target: target, attribution_certainty: certainty,
    source_type: source, source_quality: quality, interpretation, observer_account_id: coach, supersedes_observation_id: supersedes,
    observed_at: at,
  } as StoredBehaviourReading;
}

// ── making readings ──
const DAY = 86_400_000;
const AS_OF = '2026-06-01T03:59:59.999Z'; // the end of May 31 at the gym
/** `back` days before AS_OF's gym day at 6pm in the gym (EDT), plus minutes. */
const at = (back: number, minutes = 0) => new Date(Date.parse('2026-05-31T22:00:00.000Z') - back * DAY + minutes * 60_000).toISOString();
interface Tap {
  athlete?: string; session?: string; context?: string; key?: string | null; back?: number; minutes?: number; at?: string; coach?: string | null;
  shown?: boolean; target?: string; certainty?: string; source?: string; quality?: string; by?: string; supersedes?: string | null;
  gym?: string; behaviour?: string; id?: string;
}
function readings(taps: readonly Tap[]): Row[] {
  return taps.map((tap, index) => {
    const back = tap.back ?? 0;
    const athlete = tap.athlete ?? 'fake-a1';
    const session = tap.session ?? `s-${athlete}-${back}`;
    return [
      tap.id ?? `r${String(index).padStart(4, '0')}`, athlete, session, tap.context ?? 'pads', tap.key === undefined ? `k${index}` : tap.key,
      tap.at ?? at(back, tap.minutes ?? index % 50), tap.coach === undefined ? 'coach-1' : tap.coach, tap.shown ?? true,
      tap.target ?? 'athlete', tap.certainty ?? 'stated', tap.source ?? 'coach_tag', tap.quality ?? 'moderate', tap.by ?? 'human_observed',
      tap.supersedes ?? null, tap.gym ?? GYM, tap.behaviour ?? BEHAVIOUR,
    ];
  });
}
/** One attempt read by several coaches. */
const together = (tap: Tap, verdicts: Readonly<Record<string, boolean>>): Tap[] => (
  Object.entries(verdicts).map(([coach, shown]) => ({ ...tap, coach, shown })));
/** Attempts of another athlete that calibrate a pair: `n`, a third of them misses, inside the window. */
const calibrating = (first: string, second: string, n = 6, back = 10): Tap[] => Array.from({ length: n }, (_, i) => (
  together({ athlete: 'fake-a9', back: back + i, key: `cal-${first}-${second}-${i}`, context: 'bag' }, { [first]: i % 3 !== 0, [second]: i % 3 !== 0 }))).flat();
const PAIR = calibrating('coach-1', 'coach-2');
/** Attempts of fake-a1, one a day unless told otherwise. */
const taps = (backs: readonly number[], over: Tap = {}): Tap[] => backs.map((back, i) => ({ back, key: `a-${back}-${i}`, ...over }));

// ── the bars ──
const tier = (over: Partial<PatternFormationBar['tiers']['emerging']>): PatternFormationBar['tiers']['emerging'] => ({
  minimumSessions: 2, minimumCodedChances: 2, minimumShare: 0.6, minimumContexts: 1, minimumSpanDays: 1,
  observers: { minimumCoaches: 1, minimumSessionsPerCoach: null, coachesMustAgree: false, orDoubleCodedShare: null }, lapseAfterMisses: 4, ...over,
});
const SMALL: PatternFormationBar = {
  currentWithinDays: 30,
  tiers: {
    emerging: tier({}),
    pattern: tier({
      minimumSessions: 3, minimumCodedChances: 4, minimumContexts: 2, minimumSpanDays: 4, lapseAfterMisses: 3,
      observers: { minimumCoaches: 2, minimumSessionsPerCoach: null, coachesMustAgree: false, orDoubleCodedShare: 0.25 },
    }),
    established: tier({
      minimumSessions: 4, minimumCodedChances: 6, minimumShare: 0.75, minimumContexts: 2, minimumSpanDays: 8, lapseAfterMisses: 2,
      observers: { minimumCoaches: 2, minimumSessionsPerCoach: 2, coachesMustAgree: true, orDoubleCodedShare: null },
    }),
  },
};
const PAIRS_OF_FOUR = { minimumAgreement: 0.75, minimumKappa: 0.4, minimumPairedJudgments: 4, ongoingDoubleCodedShare: 0.2, ongoingDoubleCodedScope: 'every_phase' as const };

interface GoldenCase { readonly id: string; readonly fn: string; readonly covers: string; readonly input: Record<string, unknown> }
const tiersCase = (id: string, covers: string, list: readonly Tap[], over: Record<string, unknown> = {}): GoldenCase => ({
  id, fn: 'evaluatePatternTiers', covers,
  input: { athleteId: 'fake-a1', readings: readings(list), bar: SMALL, calibration: PAIRS_OF_FOUR, asOf: AS_OF, ...over },
});
const TWO_CONTEXTS = (backs: readonly number[], over: Tap = {}): Tap[] => taps(backs, over).map((tap, i) => ({ ...tap, context: i % 2 ? 'sparring' : 'pads' }));
const ESTABLISHED: Tap[] = [...PAIR, ...TWO_CONTEXTS([1, 3, 5, 9]), ...TWO_CONTEXTS([2, 4, 8], { coach: 'coach-2' })];

/** Five agreeing judgments, and one the second coach read fifteen days later and differently. */
const LATE: Tap[] = [...calibrating('coach-1', 'coach-2', 5, 10), { athlete: 'fake-a9', back: 20, key: 'late', session: 'late' },
  { athlete: 'fake-a9', back: 5, key: 'late', session: 'late', coach: 'coach-2', shown: false }, ...taps([1, 3])];

// A small generator of mixtures no one would write by hand. The seeds are fixed, and picked to end
// at pattern, at established and at none, nearly all with a calibrated pair.
function mixture(seed: number, count: number): Tap[] {
  let state = seed;
  const next = (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 16) % below;
  };
  const one = <T>(...options: T[]): T => options[next(options.length)];
  const list: Tap[] = [];
  for (let i = 0; i < count; i += 1) {
    const back = next(34);
    const athlete = one('fake-a1', 'fake-a1', 'fake-a2');
    const attempt: Tap = {
      athlete, back, minutes: next(50), context: one('pads', 'sparring', 'bag'), key: next(12) === 0 ? null : `m${i}`, target: one('athlete', 'athlete', 'coach_cue', 'unresolved'),
    };
    const shown = next(4) !== 0;
    const coaches = one(['coach-1'], ['coach-2'], ['coach-1', 'coach-2'], ['coach-1', 'coach-2'], ['coach-1', 'coach-2'], next(4) === 0 ? ['coach-1', 'coach-3'] : ['coach-2']);
    const own = list.length; // where the first coach's own reading goes
    for (const coach of coaches) list.push({ ...attempt, coach, minutes: next(50), certainty: one('stated', 'probable', 'uncertain'), shown: next(14) === 0 ? !shown : shown });
    if (next(20) === 0) list.push({ ...attempt, coach: null, by: 'ai_proposed', source: 'computer_vision', shown: next(6) === 0 ? !shown : shown });
    if (next(15) === 0) list.push({ ...attempt, coach: coaches[0], shown: !shown, minutes: 55, supersedes: `r${String(own).padStart(4, '0')}` });
    if (next(25) === 0) list.push({ ...attempt, quality: 'failed' });
  }
  return list;
}

const policy = (kind: string, version: number, parameters: unknown, status = 'active') => (
  { policy_id: `fake-policy-${kind}-${version}`, policy_kind: kind, version, parameters, status });
const storedCase = (id: string, covers: string, list: readonly Tap[], policies: readonly unknown[], asOf = AS_OF): GoldenCase => ({
  id, fn: 'evaluateStoredPatternStanding', covers, input: { athleteId: 'fake-a1', readings: readings(list), policies, asOf },
});
const APPROVED = [policy('pattern_formation', 1, APPROVED_PATTERN_FORMATION_V1), policy('observer_calibration', 1, APPROVED_OBSERVER_CALIBRATION_V1)];
/** Forty shared judgments (the approved bars ask for thirty) and an athlete's twelve attempts over 29 days (they ask for 28). */
const APPROVED_EVIDENCE: Tap[] = [
  ...calibrating('coach-1', 'coach-2', 40, 5),
  ...TWO_CONTEXTS([1, 5, 9, 13, 17, 21, 30]).map((tap, i) => ({ ...tap, context: ['pads', 'sparring', 'bag'][i % 3] })),
  ...TWO_CONTEXTS([2, 6, 10, 14, 18], { coach: 'coach-2' }),
];
const phases = (...edges: (string | null)[]) => edges.slice(0, -1).map((from, i) => ({ from, to: edges[i + 1] }));

const CASES: GoldenCase[] = [
  // the tiers and every shortfall
  tiersCase('nothing', 'no readings at all', []),
  tiersCase('emerging', 'one calibrated coach carries emerging alone', [...PAIR, ...taps([1, 3])]),
  tiersCase('pattern-two-coaches', 'two coaches', [...PAIR, ...TWO_CONTEXTS([1, 3]), ...TWO_CONTEXTS([5, 7], { coach: 'coach-2' })]),
  tiersCase('pattern-double-coded', 'one coach saw it; a miss both coaches scored puts the double-coded share exactly on its line', [
    ...PAIR, ...TWO_CONTEXTS([1, 3, 5]), ...together({ back: 7, key: 'both' }, { 'coach-1': false, 'coach-2': false })]),
  tiersCase('established', 'every number met', ESTABLISHED),
  tiersCase('lapsed', 'the two latest chances missed: established lapses, pattern stands', [...ESTABLISHED, ...taps([0, 0], { shown: false })]),
  tiersCase('stands-by-a-tie', 'a hit and a miss at one instant: nobody knows which came last, so one miss ends the record and established stands', [
    ...ESTABLISHED, { id: 'tie-2', back: 0, minutes: 0, key: 't2', shown: false }, { id: 'tie-1', back: 0, minutes: 0, key: 't1' },
    { back: 0, minutes: 30, key: 't3', shown: false }]),
  tiersCase('lapsed-by-misses-at-one-instant', 'two misses at the last instant both count, whatever their ids: established lapses', [
    ...ESTABLISHED, { id: 'tie-4', back: 0, minutes: 0, key: 't4', shown: false }, { id: 'tie-3', back: 0, minutes: 0, key: 't3', shown: false }]),
  tiersCase('seen-once', 'a single occurrence, and its cause leads', [...PAIR, ...taps([1])]),
  tiersCase('lapsed-all', 'four latest chances missed: every tier lapses', [...ESTABLISHED, ...taps([0, 0, 0, 0], { shown: false })]),
  tiersCase('low-share', 'more misses than the share allows', [...PAIR, ...taps([1, 3, 5]), ...taps([2, 4, 6], { shown: false })]),
  tiersCase('share-on-the-line', 'exactly 3 of 5 meets 0.6', [...PAIR, ...taps([1, 3, 5]), ...taps([2, 4], { shown: false })]),
  tiersCase('coach-who-only-saw-misses', 'a coach who never saw it is not one of the coaches', [...PAIR, ...TWO_CONTEXTS([1, 3, 5, 7]), ...taps([6], { coach: 'coach-2', shown: false })]),
  tiersCase('span-by-gym-day', 'two readings either side of gym midnight span one day', [
    ...PAIR, { at: '2026-05-20T03:59:59.999Z', key: 'x', session: 's1' }, { at: '2026-05-20T04:00:00.000Z', key: 'y', session: 's2' }]),
  tiersCase('window-edge', 'day 30 is current, day 31 is history', [...PAIR, ...taps([1, 30]), ...taps([31, 40], { shown: false })]),
  tiersCase('after-as-of', 'a reading after asOf is not seen, nor its revision', [
    ...PAIR, ...taps([1, 3]), { back: -1, key: 'later' }, { back: -1, key: 'a-1-0', session: 's-fake-a1-1', supersedes: 'r0012', shown: false }]),
  // calibration
  tiersCase('no-calibration-bar', 'no calibration bar: nothing counts', ESTABLISHED, { calibration: null }),
  tiersCase('uncalibrated', 'too few shared judgments', [...PAIR.slice(0, 6), ...taps([1, 3])]),
  tiersCase('disagreeing-pair', 'enough judgments, too little agreement', [
    ...[0, 1, 2, 3, 4, 5].flatMap((i) => together({ athlete: 'fake-a9', back: 10 + i, key: `d${i}` }, { 'coach-1': i % 2 === 0, 'coach-2': i % 3 === 0 })), ...taps([1, 3])]),
  tiersCase('one-answer-window', 'the latest judgments hold one answer: the last window with a kappa stands', [
    ...calibrating('coach-1', 'coach-2', 6, 15), ...[1, 2, 3, 4, 5].flatMap((i) => together({ athlete: 'fake-a9', back: 9 - i, key: `one${i}` }, { 'coach-1': true, 'coach-2': true })), ...taps([1, 3])]),
  tiersCase('one-answer-always', 'only ever one answer: never calibrated', [
    ...[1, 2, 3, 4, 5].flatMap((i) => together({ athlete: 'fake-a9', back: i, key: `one${i}` }, { 'coach-1': true, 'coach-2': true })), ...taps([1, 3])]),
  tiersCase('judgments-at-one-time', 'judgments at one instant are ordered by their attempt', [
    ...[5, 3, 1, 4, 2, 6].flatMap((i) => together({ athlete: 'fake-a9', at: at(9), session: 'same', key: `t${i}` }, { 'coach-1': i < 4, 'coach-2': i < 3 })), ...taps([1, 3])]),
  tiersCase('coach-both-ways', 'a coach who read one attempt both ways gave no verdict on it', [
    ...PAIR, ...together({ back: 9, key: 'w' }, { 'coach-1': true, 'coach-2': true }), { back: 9, key: 'w', shown: false }, ...taps([1, 3])]),
  tiersCase('share-missed', 'the pair stopped double-coding', [...calibrating('coach-1', 'coach-2', 6, 31), ...PAIR.slice(0, 2), ...taps([1, 2, 3, 4, 5, 6, 7])]),
  tiersCase('ongoing-abstains', 'the pair coded nothing in the window', [...calibrating('coach-1', 'coach-2', 6, 31), ...taps([1, 3], { coach: 'coach-3' })]),
  tiersCase('no-phases', 'null phases abstain', ESTABLISHED, { calibrationPhases: null }),
  tiersCase('two-phases', 'every phase is asked, the second exactly on its share; a session across the edge is in neither', [
    ...PAIR, ...TWO_CONTEXTS([1, 2, 3, 4]), ...together({ athlete: 'fake-a9', back: 5, key: 'p2' }, { 'coach-1': true, 'coach-2': true }),
    { back: 12, session: 'across', key: 'x1' }, { back: 6, session: 'across', key: 'x2' }], { calibrationPhases: phases(at(40), at(7), null) }),
  tiersCase('second-phase-missed', 'one phase met, the next missed: the pair is not current', ESTABLISHED, { calibrationPhases: phases(at(40), at(7), null) }),
  tiersCase('session-on-the-edge', 'a session exactly where a phase ends is in the next one; one that ends there is in neither', [
    ...PAIR, ...taps([1, 3]), ...together({ athlete: 'fake-a9', back: 7, minutes: 0, key: 'edge' }, { 'coach-1': true, 'coach-2': true }),
    { back: 8, session: 'ends', key: 'e1' }, { back: 7, minutes: 0, session: 'ends', key: 'e2' }],
  { calibrationPhases: phases(at(40), at(7), null) }),
  tiersCase('empty-phase', 'a started phase with no session of the pair abstains', ESTABLISHED, { calibrationPhases: phases(at(60), at(40), null) }),
  tiersCase('phase-starts-now', 'a phase that starts at asOf has started, with no session yet', ESTABLISHED, { calibrationPhases: phases(at(40), AS_OF, null) }),
  tiersCase('phase-of-no-length', 'a phase that ends where it starts abstains, even pooled', ESTABLISHED,
    { calibrationPhases: [...phases(at(40), null), ...phases(at(9), at(9))], calibration: { ...PAIRS_OF_FOUR, ongoingDoubleCodedScope: 'overall' } }),
  tiersCase('phase-not-started', 'a phase after asOf is not judged yet', ESTABLISHED, { calibrationPhases: phases(at(40), at(-5), null) }),
  tiersCase('phase-backwards', 'a phase that ends before it starts abstains', ESTABLISHED, { calibrationPhases: phases(at(5), at(9)) }),
  tiersCase('phases-overall', 'overall pools the phases', ESTABLISHED, { calibrationPhases: phases(at(40), at(7), null), calibration: { ...PAIRS_OF_FOUR, ongoingDoubleCodedScope: 'overall' } }),
  tiersCase('three-coaches', 'a third coach never undoes a calibrated pair', [
    ...ESTABLISHED, ...calibrating('coach-1', 'coach-3', 6, 20), ...taps([2, 6], { coach: 'coach-3', key: 'third' })]),
  // disputes, holds, film
  tiersCase('disputed', 'two calibrated coaches disagree: the attempt is left out and listed', [
    ...ESTABLISHED, ...together({ back: 6, key: 'dis' }, { 'coach-1': true, 'coach-2': false })]),
  tiersCase('disputed-by-one', 'one coach read an attempt both ways', [...ESTABLISHED, { back: 6, key: 'dis' }, { back: 6, key: 'dis', shown: false }]),
  tiersCase('held-by-uncalibrated', 'an uncalibrated coach beside a calibrated one holds every tier', [
    ...ESTABLISHED, ...together({ back: 6, key: 'h' }, { 'coach-1': true, 'coach-9': true })]),
  tiersCase('held-by-nameless-dissent', 'a person naming no coach dissents: held', [...ESTABLISHED, { back: 6, key: 'h' }, { back: 6, key: 'h', coach: null, shown: false }]),
  tiersCase('nameless-agrees', 'a person naming no coach agrees: not held, unverified', [...ESTABLISHED, { back: 6, key: 'h' }, { back: 6, key: 'h', coach: null }]),
  tiersCase('unverified-dissent', 'two uncalibrated coaches disagree: listed as dissent, no hold', [
    ...ESTABLISHED, ...together({ back: 6, key: 'u' }, { 'coach-8': true, 'coach-9': false })]),
  tiersCase('calibrated-with-others-only', 'two calibrated coaches who are no pair code together: not counted, not held', [
    ...calibrating('coach-1', 'coach-2', 6, 10), ...calibrating('coach-3', 'coach-4', 6, 20), ...taps([1, 3]), ...together({ back: 5, key: 'np' }, { 'coach-1': true, 'coach-3': true })]),
  tiersCase('film-contradicts', 'film against a coach withholds every tier', [...ESTABLISHED, { back: 6, key: 'f' }, { back: 6, key: 'f', coach: null, by: 'ai_proposed', source: 'computer_vision', shown: false }]),
  tiersCase('film-against-watched-film', "a model's film reading against a person who watched film", [
    ...ESTABLISHED, { back: 6, key: 'f', source: 'computer_vision' }, { back: 6, key: 'f', coach: null, by: 'ai_proposed', source: 'computer_vision', shown: false }]),
  tiersCase('film-alone', 'a film reading alone is no coded chance', [...PAIR, ...taps([1, 3]), { back: 5, key: 'f', coach: null, by: 'ai_proposed', source: 'computer_vision' }]),
  tiersCase('no-attempt-key', 'readings that name no attempt are attempts of their own', [...PAIR, ...taps([1, 3], { key: null }), ...taps([5, 5], { key: null })]),
  tiersCase('blame-merged', 'coaches naming different causes: unresolved; the same cause at the least certain', [
    ...PAIR, ...together({ back: 1, key: 'b1', target: 'coach_cue', certainty: 'probable' }, { 'coach-1': true }), { back: 1, key: 'b1', coach: 'coach-2', target: 'athlete' },
    { back: 3, key: 'b2', target: 'equipment' }, { back: 3, key: 'b2', coach: 'coach-2', target: 'equipment', certainty: 'uncertain' }, { back: 5, target: 'equipment', certainty: 'probable' }]),
  // on the line, and orders that matter
  tiersCase('just-calibrated', 'exactly four judgments, exactly a fifth of the sessions double-coded', [
    ...calibrating('coach-1', 'coach-2', 4), ...taps([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])]),
  tiersCase('nearest-window-with-a-kappa', 'the window one step back decides, and it is not good enough', [
    ...['yy', 'nn', 'yy', 'nn', 'yn', 'yy', 'yy', 'yy', 'yy'].flatMap((v, i) => (
      together({ athlete: 'fake-a9', back: 20 - i, key: `w${i}` }, { 'coach-1': v[0] === 'y', 'coach-2': v[1] === 'y' }))), ...taps([1, 3])]),
  tiersCase('judged-when-the-second-coach-reads', 'a judgment is dated by its later reading; agreement exactly on the bar', LATE),
  tiersCase('agreement-short', 'kappa met, agreement not', LATE, { calibration: { ...PAIRS_OF_FOUR, minimumAgreement: 0.8 } }),
  tiersCase('kappa-on-the-line', 'kappa exactly on its bar', LATE, { calibration: { ...PAIRS_OF_FOUR, minimumKappa: 0.5 } }),
  tiersCase('oldest-window', 'only the very first window has a kappa, and it stands', [
    ...['n', 'y', 'y', 'y', 'y', 'y'].flatMap((v, i) => together({ athlete: 'fake-a9', back: 12 - i, key: `o${i}` }, { 'coach-1': v === 'y', 'coach-2': v === 'y' })), ...taps([1, 3])]),
  tiersCase('one-class-two-athletes', 'one session and key, two athletes, opposite verdicts: two attempts', [
    ...PAIR, ...together({ athlete: 'fake-a9', back: 5, session: 'class', key: 'c' }, { 'coach-1': true, 'coach-2': true }),
    ...together({ athlete: 'fake-a2', back: 5, session: 'class', key: 'c' }, { 'coach-1': false, 'coach-2': false }), ...taps([1, 3])]),
  tiersCase('one-key-two-contexts', 'one session and key in two contexts: two attempts, and film of one says nothing about the other', [
    ...PAIR, ...taps([1, 3]), { back: 5, key: 'k' }, { back: 5, key: 'k', context: 'sparring', shown: false },
    { back: 3, key: 'a-3-1', context: 'bag', coach: null, by: 'ai_proposed', source: 'computer_vision', shown: false }]),
  tiersCase('no-pair-beside-uncalibrated', 'calibrated coaches who are no pair, with an uncalibrated third: nothing to hold', [
    ...calibrating('coach-1', 'coach-2', 6, 10), ...calibrating('coach-3', 'coach-4', 6, 20), ...taps([1, 3]),
    ...together({ back: 5, key: 'np' }, { 'coach-1': true, 'coach-3': true, 'coach-9': true })]),
  tiersCase('at-as-of', 'a reading at asOf itself is seen; a time with an offset is the same instant', [
    ...PAIR, { at: AS_OF, key: 'now', session: 'now' }, { at: '2026-05-20T00:00:00.000-04:00', key: 'offset', session: 'offset' }]),
  tiersCase('one-phase-backwards', 'one phase that ends before it starts abstains, even pooled', ESTABLISHED,
    { calibrationPhases: [...phases(at(40), null), ...phases(at(5), at(9))], calibration: { ...PAIRS_OF_FOUR, ongoingDoubleCodedScope: 'overall' } }),
  tiersCase('disputed-beside-uncalibrated', 'calibrated coaches already disagree: a third, uncalibrated reading holds nothing', [
    ...ESTABLISHED, ...together({ back: 6, key: 'd3' }, { 'coach-1': true, 'coach-2': false, 'coach-9': true })]),
  tiersCase('models-disagree', 'two model readings against each other: no person coded it, so it is not listed', [
    ...ESTABLISHED, { back: 6, key: 'mm', coach: null, by: 'ai_proposed', source: 'computer_vision' },
    { back: 6, key: 'mm', coach: null, by: 'ai_proposed', source: 'computer_vision', shown: false }]),
  tiersCase('context-of-misses', 'a context in which it never showed is no context', [
    ...PAIR, ...taps([1, 3, 5]), ...taps([7], { coach: 'coach-2' }), ...taps([6], { context: 'sparring', shown: false })]),
  tiersCase('two-coaches-no-pair', 'two calibrated coaches who are no pair do not agree: pattern, not established', [
    ...calibrating('coach-1', 'coach-2', 6, 10), ...calibrating('coach-3', 'coach-4', 6, 20), ...TWO_CONTEXTS([1, 3, 5, 9]), ...TWO_CONTEXTS([2, 4, 8], { coach: 'coach-3' })]),
  tiersCase('film-against-uncalibrated', 'film against a coach who does not count still withholds, and holds nothing', [
    ...ESTABLISHED, { back: 6, key: 'fu', coach: 'coach-9' }, { back: 6, key: 'fu', coach: null, by: 'ai_proposed', source: 'computer_vision', shown: false }]),
  tiersCase('watched-film-against-live', 'a coach who watched film against a coach who was there', [
    ...ESTABLISHED, { back: 6, key: 'wf', source: 'computer_vision' }, { back: 6, key: 'wf', coach: 'coach-2', shown: false }]),
  tiersCase('blame-tied', 'two causes named equally often: neither leads', [...PAIR, ...taps([1]), ...taps([3], { target: 'coach_cue' })]),
  tiersCase('blame-unresolved', 'unresolved blame points at nobody', [...PAIR, ...taps([1, 3], { target: 'unresolved' })]),
  ...[3, 6, 11, 12, 28, 31, 38, 44, 74, 155].map((seed) => tiersCase(`mixture-${seed}`, 'a generated mixture', mixture(seed, 32))),
  // admission
  {
    id: 'admission', fn: 'admitObservations', covers: 'every reason a reading is left out, and which revisions count',
    input: {
      athleteId: 'fake-a1', asOf: AS_OF, readings: readings([
        { back: 1 }, { back: 2, gym: 'OTHER-GYM' }, { back: 2, athlete: 'fake-a2' }, { back: 2, behaviour: 'other' }, { at: 'not a time' },
        { back: 3, id: 'dup' }, { back: 2, id: 'dup', supersedes: 'old7' }, { back: 9, id: 'old7' }, // nor a repeated id
        { back: 9, id: 'old6' }, { back: 8, athlete: 'fake-a2', supersedes: 'old6' }, // nor another athlete's
        { back: 5, quality: 'failed' },
        { back: 9, id: 'old1' }, { back: 8, supersedes: 'old1' }, // the same coach revises
        { back: 9, id: 'old2' }, { back: 8, supersedes: 'old2', coach: 'coach-2' }, // another coach does not
        { back: 9, id: 'old3' }, { back: 8, supersedes: 'old3', quality: 'failed' }, // nor a failed reading
        { back: 9, id: 'old4', coach: null }, { back: 8, supersedes: 'old4', coach: null }, // nor one naming nobody
        { back: 9, id: 'self', supersedes: 'self', coach: null }, { back: 9, id: 'old5' }, { back: -1, supersedes: 'old5' }, // nor a later one
        { at: '2026-05-20T00:00:00.000-04:00' }, { at: '2026-05-20T03:00:00.000Z' }, // ordered as instants, not as written
      ]),
    },
  },
  // the stored read
  storedCase('stored-no-bar', 'no pattern bar in force', taps([1, 3]), [policy('pattern_formation', 1, SMALL, 'superseded'), APPROVED[1]]),
  storedCase('stored-no-calibration', 'a pattern bar alone: evaluated, nothing counts', taps([1, 3]), [APPROVED[0]]),
  storedCase('stored-newest-bar', 'the newest version in force is used', [...calibrating('coach-1', 'coach-2', 40, 5), ...taps([1, 3])], [policy('pattern_formation', 3, SMALL), ...APPROVED]),
  storedCase('stored-approved', 'the approved bars, met', [...APPROVED_EVIDENCE, { back: 4, behaviour: 'other' }], APPROVED),
  storedCase('stored-approved-one-short', 'the approved bars, one paired judgment short', APPROVED_EVIDENCE.slice(22), APPROVED),
  // the review point
  ...['2026-01-15T17:00:00.000Z', '2026-01-15T04:59:59.999Z', '2026-01-15T05:00:00.000Z', '2026-03-08T12:00:00.000Z', '2026-03-09T12:00:00.000Z',
    '2026-06-01T03:59:59.999Z', '2026-06-01T04:00:00.000Z', '2026-11-01T12:00:00.000Z', '2026-11-02T12:00:00.000Z', '2027-01-01T05:00:00.000Z',
  ].map((now) => ({ id: `review-point-${now}`, fn: 'lastClosedReviewPoint', covers: 'the end of the last closed gym day', input: { now } })),
];

type Out = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function run(fn: string, a: Out): unknown {
  const rows: StoredBehaviourReading[] = (a.readings ?? []).map(stored);
  const scope = { organizationId: GYM, athleteId: a.athleteId, behaviourKey: BEHAVIOUR };
  switch (fn) {
    case 'evaluatePatternTiers': {
      const list = rows.map(observationFromStored);
      return evaluatePatternTiers({
        ...scope, observations: list.filter((reading) => reading.athleteId === a.athleteId), calibrationReadings: list,
        bar: a.bar, calibration: a.calibration, asOf: a.asOf, ...('calibrationPhases' in a ? { calibrationPhases: a.calibrationPhases } : {}),
      });
    }
    case 'admitObservations': {
      const { admitted, excluded } = admitObservations(scope, rows.map(observationFromStored), a.asOf);
      return { admitted: admitted.map((reading) => reading.observationId), excluded };
    }
    case 'evaluateStoredPatternStanding':
      return evaluateStoredPatternStanding({ ...scope, asOf: a.asOf, activePolicies: a.policies as LearningPolicyRow[], gymReadings: rows });
    case 'lastClosedReviewPoint': return lastClosedReviewPoint(new Date(a.now));
    default: throw new Error(`unknown golden function ${fn}`);
  }
}

const OUTCOMES = CASES.map((c) => ({ ...c, expected: JSON.parse(JSON.stringify(run(c.fn, c.input))) as Out }));

function buildGolden(): string {
  const head = JSON.stringify({
    schema: 1,
    sources: ['tiers.ts', 'fromStore.ts', 'evidence.ts', 'episodes.ts', 'inference/reliability.ts', '../knowledgeLadderWriter.ts']
      .map((file) => path.posix.normalize(`apps/web/src/server/pilot/patterns/${file}`)),
    generatedBy: 'apps/web/src/server/pilot/patterns/patternTiersGolden.test.ts',
    note: 'Synthetic parity fixtures: made-up readings. The small bars hit branches and are not policy. Parity proves equivalence on these inputs, not validity.',
    tolerance: { relative: 0, absolute: 0 },
    gym: GYM,
    behaviour: BEHAVIOUR,
    readingFields: FIELDS,
  }).slice(0, -1);
  // One case to a line: thousands of readings one field to a line would bury every diff.
  return `${head},\n"cases": [\n${OUTCOMES.map((c) => JSON.stringify(c)).join(',\n')}\n]}\n`;
}

describe('pattern tier golden vectors', () => {
  const text = buildGolden();
  const evaluations = OUTCOMES.map((c) => (c.fn === 'evaluatePatternTiers' ? c.expected : c.expected?.evaluation)).filter(Boolean) as Out[];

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
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
  });

  it('the cases reach every tier, shortfall, hold and calibration outcome', () => {
    const seen = (pick: (e: Out) => unknown[]) => [...new Set(evaluations.flatMap(pick))].sort();
    expect(seen((e) => [e.tier ?? 'none'])).toEqual(['emerging', 'established', 'none', 'pattern']);
    expect(seen((e) => Object.values(e.standings as Record<string, Out>).flatMap((s) => s.shortfalls)))
      .toEqual(['coded_chances', 'contexts', 'lapsed', 'observers', 'sessions', 'share', 'span']);
    expect(seen((e) => e.pairCalibrations.map((p: Out) => p.ongoing.reason))).toEqual(['abstained', 'met', 'share_missed']);
    for (const list of ['disputed', 'uncountedDissent', 'heldForRulingConflict']) expect(seen((e) => [e[list].attempts > 0])).toEqual([false, true]);
    expect(seen((e) => [e.withheld.length])).toEqual([0, 1]);
    const admission = OUTCOMES.find((c) => c.id === 'admission')!.expected;
    expect([...new Set(admission.excluded.map((x: Out) => x.reason))].sort()).toEqual([
      'ATHLETE_SCOPE_MISMATCH', 'BEHAVIOUR_KEY_MISMATCH', 'DUPLICATE_OBSERVATION_ID', 'INVALID_TIMESTAMP',
      'ORGANIZATION_SCOPE_MISMATCH', 'SOURCE_QUALITY_FAIL', 'SUPERSEDED_OBSERVATION',
    ]);
  });

  it('the mixtures end at pattern, established and none', () => {
    const mixtures = OUTCOMES.filter((c) => c.id.startsWith('mixture-')).map((c) => c.expected.tier ?? 'none');
    expect([...new Set(mixtures)].sort()).toEqual(['established', 'none', 'pattern']);
  });

  it('the double-coded case has one coach who saw it, so only the shared attempt can carry it', () => {
    expect(OUTCOMES.find((c) => c.id === 'pattern-double-coded')!.expected).toMatchObject({ tier: 'pattern', counts: { coaches: 1, doubleCodedShare: 0.25 } });
  });

  it('the named cases land where they are meant to', () => {
    const tierOf = (id: string) => {
      const { expected } = OUTCOMES.find((c) => c.id === id)!;
      return (expected.evaluation ?? expected).tier;
    };
    expect(Object.fromEntries(['emerging', 'pattern-two-coaches', 'pattern-double-coded', 'established', 'lapsed', 'lapsed-all', 'share-on-the-line',
      'low-share', 'no-calibration-bar', 'uncalibrated', 'one-answer-window', 'one-answer-always', 'share-missed', 'held-by-uncalibrated',
      'stands-by-a-tie', 'lapsed-by-misses-at-one-instant', 'second-phase-missed', 'session-on-the-edge', 'film-contradicts', 'nameless-agrees', 'just-calibrated', 'nearest-window-with-a-kappa', 'judged-when-the-second-coach-reads', 'disputed-beside-uncalibrated',
      'two-coaches-no-pair', 'film-against-uncalibrated', 'stored-approved', 'stored-approved-one-short'].map((id) => [id, tierOf(id)]))).toEqual({
      emerging: 'emerging', 'pattern-two-coaches': 'pattern', 'pattern-double-coded': 'pattern', established: 'established', lapsed: 'pattern',
      'lapsed-all': null, 'share-on-the-line': 'emerging', 'low-share': null, 'no-calibration-bar': null, uncalibrated: null, 'one-answer-window': 'emerging',
      'one-answer-always': null, 'share-missed': null, 'held-by-uncalibrated': null, 'film-contradicts': null, 'nameless-agrees': 'established',
      'stands-by-a-tie': 'established', 'lapsed-by-misses-at-one-instant': 'pattern', 'second-phase-missed': null, 'session-on-the-edge': 'emerging', 'just-calibrated': 'emerging', 'nearest-window-with-a-kappa': null, 'judged-when-the-second-coach-reads': 'emerging',
      'disputed-beside-uncalibrated': 'established', 'two-coaches-no-pair': 'pattern', 'film-against-uncalibrated': null, 'stored-approved': 'established', 'stored-approved-one-short': null,
    });
  });
});
