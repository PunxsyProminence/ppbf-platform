/**
 * Golden vectors for the tier change (improvementRawFacts2.ts tierMove; design section 3.1; App Overwatch 8227183934 on
 * #3005, items 4, 5, 6 and 9). The work item asks the golden vectors to cover every reason.
 *
 * This suite writes the TypeScript answers for a fixed set of made-up inputs to
 * research/sim/golden/improvement_raw_facts_2.json and fails when the file no longer matches.
 * Same pattern as improvementRawFactsGolden.test.ts. A simulation that copies the rule must match these.
 *
 * NO POLICY LIVES HERE. Every id, day and save below is made up to reach a result or a reason.
 *
 * Regenerate after a deliberate change to tierMove:
 *   PPBF_WRITE_GOLDEN=1 npx jest src/server/pilot/improvementRawFacts2Golden
 * and commit the file with the change.
 */

import fs from 'node:fs';
import path from 'node:path';

import { type StoredPatternSave, TIER_MOVE_REASONS, TIER_REFUSALS, tierMove } from './improvementRawFacts2';
import type { LadderEvaluation } from './knowledgeLadderWriter';
import type { PatternTier } from './learningPolicies';
import type { TierShortfall } from './patterns/tiers';

const GOLDEN_FILE = path.resolve(__dirname, '../../../../../research/sim/golden/improvement_raw_facts_2.json');

type Input = Parameters<typeof tierMove>[0];
interface GoldenCase { readonly id: string; readonly covers: string; readonly input: Input }

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BAR = id(801);
const CALIBRATION = id(802);
/** Sessions on 2026-05-04 and 2026-05-08: the start is the end of 05-03, the end the end of 05-08 (EDT). */
const START = '2026-05-04T03:59:59.999999Z';
const END = '2026-05-09T03:59:59.999999Z';
const OLD = '2026-04-20T03:59:59.999999Z';
const DURING = '2026-05-06T03:59:59.999999Z';

const reached = (tier: PatternTier | null): Record<PatternTier, TierShortfall[]> => {
  const rank = tier === null ? 0 : ['emerging', 'pattern', 'established'].indexOf(tier) + 1;
  return { emerging: rank >= 1 ? [] : ['sessions'], pattern: rank >= 2 ? [] : ['span'], established: rank >= 3 ? [] : ['span'] };
};

function evaluation(shortfalls: Record<PatternTier, TierShortfall[]>, extra: Partial<LadderEvaluation> = {}): LadderEvaluation {
  const blocked = (extra.withheld?.length ?? 0) > 0 || (extra.heldForRulingConflictObservationIds?.length ?? 0) > 0;
  const standing = (tier: PatternTier) => ({ met: shortfalls[tier].length === 0 && !blocked, shortfalls: shortfalls[tier] });
  return {
    standings: { emerging: standing('emerging'), pattern: standing('pattern'), established: standing('established') },
    withheld: [], singleObserver: false, disputedObservationIds: [], uncountedDissentObservationIds: [],
    heldForRulingConflictObservationIds: [], unverifiedObservationIds: [], ...extra,
  };
}

/** One save: [sequence, cutoff, its tier's shortfalls, evaluation extras, row extras]. Its tier is the highest its standings meet. */
function save(sequence: number, cutoff: string, shortfalls: Record<PatternTier, TierShortfall[]>, extra: Partial<LadderEvaluation> = {},
  row: Partial<StoredPatternSave> = {}): StoredPatternSave {
  const value = evaluation(shortfalls, extra);
  return {
    organizationId: 'org-g', athleteId: 'athlete-g', behaviourKey: 'behaviour-g', policyKind: 'pattern_formation',
    policyId: BAR, policyVersion: 1, calibrationPolicyId: CALIBRATION, calibrationPolicyVersion: 1,
    evidenceCutoff: cutoff, algorithmVersion: 'tiers@4+golden', admittedObservationIds: [id(1), id(2), id(3)],
    tier: (['established', 'pattern', 'emerging'] as const).find((tier) => value.standings[tier].met) ?? null,
    evaluation: value, snapshotId: id(100 + sequence), createdAt: new Date(Date.parse(cutoff) + 3 * 3_600_000).toISOString(),
    ladderSequence: String(sequence), ...row,
  };
}

const LAPSED = { ...reached('established'), established: ['lapsed'] as TierShortfall[] };
/** The reports before, and one report admitted since (about a new chance, or an old one). */
const NEW = { admittedObservationIds: [id(1), id(2), id(3), id(4)] };

const input = (saves: StoredPatternSave[], direction: string | null = 'increase', extra: Partial<Input> = {}): Input => ({
  organizationId: 'org-g',
  athleteId: 'athlete-g',
  behaviourKey: 'behaviour-g',
  behaviour: { organizationId: 'org-g', behaviourKey: 'behaviour-g', improvementDirection: direction },
  work: { organizationId: 'org-g', athleteId: 'athlete-g', behaviourKey: 'behaviour-g', sessionDays: ['2026-05-04', '2026-05-08'] },
  saves,
  asOf: '2026-05-20T12:00:00.000Z',
  ...extra,
});

const CASES: readonly GoldenCase[] = [
  { id: 'increase-reached', covers: 'stated: an increase tier reached, on the wanted side',
    input: input([save(1, START, reached('emerging')), save(2, END, reached('pattern'))]) },
  { id: 'decrease-reached', covers: 'stated: a decrease tier reached, on the other side',
    input: input([save(1, START, reached(null)), save(2, END, reached('emerging'))], 'decrease') },
  { id: 'decrease-lost-misses', covers: 'stated: a decrease tier lost, its one shortfall lapsed, a new report and nothing else changed: the latest chances were misses',
    input: input([save(1, START, reached('established')), save(2, END, LAPSED, {}, NEW)], 'decrease') },
  { id: 'increase-lost-misses', covers: 'stated: an increase tier lost the same way, on the other side',
    input: input([save(1, START, reached('established')), save(2, END, LAPSED, {}, NEW)]) },
  { id: 'lost-no-new-report', covers: 'stated: lapsed, but no report newly admitted, so no new chance: no longer met',
    input: input([save(1, START, reached('established')), save(2, END, LAPSED)], 'decrease') },
  { id: 'lost-unverified', covers: 'stated: lapsed, but a report is newly unverified (a coach pair that stopped counting): no longer met',
    input: input([save(1, START, reached('established')), save(2, END, LAPSED, { unverifiedObservationIds: [id(2)] }, NEW)], 'decrease') },
  { id: 'lost-calibrated', covers: 'stated: lapsed, but a report is no longer unverified (its pair calibrated, so an old miss may count): no longer met',
    input: input([save(1, START, reached('established'), { unverifiedObservationIds: [id(3)] }), save(2, END, LAPSED, {}, NEW)], 'decrease') },
  { id: 'lost-report-left', covers: 'stated: lapsed, but an admitted report left the set (revised or no longer this athlete\'s): no longer met',
    input: input([save(1, START, reached('established')), save(2, END, LAPSED, {}, { admittedObservationIds: [id(2), id(3), id(4)] })], 'decrease') },
  { id: 'lost-withheld', covers: 'stated: lapsed, but a withheld code stops every tier: each no longer met',
    input: input([save(1, START, reached('established')), save(2, END, LAPSED, { withheld: ['VIDEO_CONTRADICTS_OBSERVER'] }, NEW)], 'decrease') },
  { id: 'lost-other-shortfall', covers: 'stated: lost on the observers shortfall: no longer met',
    input: input([save(1, START, reached('established')), save(2, END, { ...reached('established'), established: ['observers'] }, {}, NEW)], 'decrease') },
  { id: 'lost-new-bar', covers: 'stated: lapsed under a new calibration bar version: no longer met',
    input: input([save(1, START, reached('established')), save(2, END, LAPSED, {}, { ...NEW, calibrationPolicyVersion: 2 })], 'decrease') },
  { id: 'same-standing', covers: 'stated: the same standing in both saves, no change',
    input: input([save(1, START, reached('pattern')), save(2, END, reached('pattern'))]) },
  { id: 'latest-of-each-side', covers: 'stated: a save cut off during the work is on neither side; of two saves at the start that agree on every tier, the later write is read',
    input: input([save(1, START, reached('emerging'), { singleObserver: true }), save(4, START, reached('emerging')), save(2, DURING, reached('established')), save(3, END, reached('emerging'))]) },
  { id: 'start-disagrees', covers: 'START_DISAGREES (R3218-02): A and B are both cut off at the start, A made before the first session and Established, B made after it and Pattern; C after the work. Which stood at the start is not stored, so B is given beside the reason and nothing is stated',
    input: input([
      save(1, START, reached('established'), {}, { createdAt: '2026-05-04T07:00:00.000Z' }),
      save(2, START, reached('pattern'), {}, { createdAt: '2026-05-04T23:00:00.000Z' }),
      save(3, END, reached('pattern'), {}, { createdAt: '2026-05-09T07:00:00.000Z' }),
    ], 'decrease') },
  { id: 'disagreement-elsewhere', covers: 'stated: two saves that disagree at a cutoff before the start change nothing; the one at the start is read',
    input: input([save(1, OLD, reached(null)), save(2, OLD, reached('pattern')), save(3, START, reached('emerging')), save(4, END, reached('pattern'))]) },
  { id: 'no-direction', covers: 'NO_DIRECTION: nothing is said, the saves included',
    input: input([save(1, START, reached('emerging')), save(2, END, reached('pattern'))], null) },
  { id: 'no-session-days', covers: 'NO_SESSION_DAYS: the work has no delivered session',
    input: input([save(1, START, reached('emerging'))], 'increase', { work: { organizationId: 'org-g', athleteId: 'athlete-g', behaviourKey: 'behaviour-g', sessionDays: [] } }) },
  { id: 'no-stored-tier', covers: 'NO_STORED_TIER: no save at all, its own answer and never "no change"',
    input: input([]) },
  { id: 'no-stored-tier-yet', covers: 'NO_STORED_TIER: the only save was made after asOf',
    input: input([save(1, START, reached('emerging'))], 'increase', { asOf: '2026-05-04T05:00:00.000Z' }) },
  { id: 'start-not-saved', covers: 'START_NOT_SAVED: the save before is older than the start, given with its dates; nothing is stated',
    input: input([save(1, OLD, reached('emerging')), save(2, END, reached('pattern'))]) },
  { id: 'no-save-before', covers: 'NO_SAVE_BEFORE_WORK, with the save since',
    input: input([save(2, END, reached('pattern'))]) },
  { id: 'no-save-since', covers: 'NO_SAVE_SINCE_WORK, with the save before; a save during the work is not one',
    input: input([save(1, START, reached('pattern')), save(2, DURING, reached('established'))]) },
  { id: 'other-rows', covers: 'refused: a save of another gym, athlete and behaviour, and a work of another athlete and behaviour',
    input: input([save(1, START, reached(null), {}, { organizationId: 'org-x', athleteId: 'athlete-x', behaviourKey: 'behaviour-x' })], 'increase', {
      work: { organizationId: 'org-g', athleteId: 'athlete-x', behaviourKey: 'behaviour-x', sessionDays: ['2026-05-04'] },
      behaviour: { organizationId: 'org-x', behaviourKey: 'behaviour-x', improvementDirection: 'increase' },
    }) },
  { id: 'lesson-row', covers: 'refused: a lesson row',
    input: input([save(1, START, reached(null), {}, { policyKind: 'athlete_lesson' })]) },
  { id: 'unreadable-save', covers: 'refused: a stored tier above the highest its standings meet, and an evaluation with a count',
    input: input([save(1, START, reached(null), {}, { tier: 'pattern' }), save(2, END, reached(null), {}, { evaluation: { ...evaluation(reached(null)), sessions: 4 } })]) },
  { id: 'save-the-table-cannot-hold', covers: 'refused: a tier with no calibration bar, a tier with no admitted report, an engine version with a space, and a cutoff after the save was made',
    input: input([
      save(1, START, reached('emerging'), {}, { calibrationPolicyId: null, calibrationPolicyVersion: null }),
      save(2, END, reached('emerging'), {}, { admittedObservationIds: [] }),
      save(3, END, reached(null), {}, { algorithmVersion: 'tiers@4 golden' }),
      save(4, END, reached(null), {}, { createdAt: '2026-05-09T03:00:00.000Z' }),
    ]) },
  { id: 'duplicate-save', covers: 'refused: two rows with one sequence',
    input: input([save(1, START, reached(null)), save(1, END, reached(null), {}, { snapshotId: id(199) })]) },
  { id: 'unreadable-direction-day', covers: 'refused: a direction word not stored, and a session day not on the calendar',
    input: input([save(1, START, reached(null))], 'up', { work: { organizationId: 'org-g', athleteId: 'athlete-g', behaviourKey: 'behaviour-g', sessionDays: ['2026-02-30'] } }) },
];

const OUTCOMES = CASES.map((c) => ({ ...c, expected: tierMove(c.input) }));

function buildGolden(): string {
  const head = JSON.stringify({
    schema: 1,
    sources: ['apps/web/src/server/pilot/improvementRawFacts2.ts'],
    generatedBy: 'apps/web/src/server/pilot/improvementRawFacts2Golden.test.ts',
    note: 'Synthetic parity fixtures: made-up saves of pilot.knowledge_ladder_snapshots. The start is the end of the gym '
      + 'day (America/New_York) before the first session day, the end the end of the last; a save before shows the '
      + 'start only when its cutoff is that instant. The latest save is the greatest cutoff, then the greatest '
      + 'ladderSequence, of those made by asOf; when saves cut off at the start differ on a tier, nothing is stated '
      + '(START_DISAGREES). A loss is latest_chances_misses only when its one '
      + 'shortfall after is lapsed, a report is newly admitted, and nothing else in the saves could explain it: no '
      + 'report gone, none into or out of a list, nothing withheld or held, the same bars and engine. Parity proves '
      + 'equivalence on these inputs, not validity.',
    reasons: TIER_MOVE_REASONS,
    refusals: TIER_REFUSALS,
  }).slice(0, -1);
  return `${head},\n"cases": [\n${OUTCOMES.map((c) => JSON.stringify(c)).join(',\n')}\n]}\n`;
}

describe('tier change golden vectors', () => {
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
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
  });

  it('the cases reach the three results, both sides, both causes of a loss, every reason and every refusal', () => {
    expect([...new Set(OUTCOMES.map((c) => c.expected.state))].sort()).toEqual(['not_stated', 'refused', 'stated']);
    const changes = OUTCOMES.flatMap((c) => (c.expected.state === 'stated' ? c.expected.changes : []));
    expect([...new Set(changes.map((change) => `${change.change}:${change.side}`))].sort())
      .toEqual(['lost:other', 'lost:wanted', 'reached:other', 'reached:wanted']);
    expect([...new Set(changes.map((change) => change.lostBecause))].sort()).toEqual(['latest_chances_misses', 'no_longer_met', null].sort());
    const reasons = OUTCOMES.flatMap((c) => (c.expected.state === 'not_stated' ? c.expected.reasons : []));
    expect([...new Set(reasons)].sort()).toEqual([...TIER_MOVE_REASONS].sort());
    const refusals = OUTCOMES.flatMap((c) => (c.expected.state === 'refused' ? c.expected.refusals.map((r) => r.reason) : []));
    expect([...new Set(refusals)].sort()).toEqual([...TIER_REFUSALS].sort());
  });
});
