// Guards on the disagreement read model.
//
// No database: compareAnnotationSets is pure over rows, and the rows it reads
// are already covered by calibrationAnnotations.pg.test.ts. What needs proving
// here is the judgement -- which pairings are refused, which are called
// ambiguous rather than forced, and which differences are counted as what.

import type { AnnotationEventRow, AnnotationSetRow } from './annotations';
import {
  ComparisonNotEligibleError,
  DISAGREEMENT_CATEGORIES,
  PILOT_MATCHING_POLICY_IN_USE,
  PILOT_MATCHING_POLICY_V0_UNCALIBRATED,
  PILOT_MATCHING_POLICY_V1_UNCALIBRATED,
  compareAnnotationSets,
  foldFreeTextLabel,
  countDisagreementsByCategory,
  resolveComparisonPair,
  type AnnotationSetComparison,
  type DisagreementCategory,
} from './comparison';
import * as comparisonModule from './comparison';

const ORG = 'org-cmp';
const CLIP = 'clip-cmp';

function makeSet(overrides: Partial<AnnotationSetRow> = {}): AnnotationSetRow {
  return {
    organization_id: ORG,
    annotation_set_id: 'set-a',
    calibration_clip_id: CLIP,
    annotator_account_id: 'acct-a',
    ontology_version: 'boxing-ontology-0.1',
    pass_number: 1,
    status: 'submitted',
    created_at: '2026-08-27T00:00:00.000Z',
    submitted_at: '2026-08-27T01:00:00.000Z',
    ...overrides,
  };
}

function makeEvent(overrides: Partial<AnnotationEventRow> = {}): AnnotationEventRow {
  return {
    organization_id: ORG,
    event_id: 'evt-1',
    annotation_set_id: 'set-a',
    calibration_clip_id: CLIP,
    clip_start_ms: 0,
    clip_end_ms: 12_000,
    event_class: 'punch',
    actor_track: 'red',
    opponent_track: 'blue',
    start_ms: 1_000,
    end_ms: 1_400,
    contact_ms: null,
    peak_ms: null,
    physical_hand: 'left',
    hand_role: 'lead',
    stance: 'orthodox',
    punch_type: 'lead_straight',
    target_zone: 'head',
    contact_result: 'clean_target_contact',
    contact_zone: 'head',
    defense_type: null,
    visibility: 'clear',
    certainty: 'clear',
    combination_group: null,
    sequence_order: null,
    counter_against_event_id: null,
    defends_against_event_id: null,
    received_from_event_id: null,
    created_at: '2026-08-27T00:30:00.000Z',
    ...overrides,
  };
}

const SET_A = makeSet();
const SET_B = makeSet({ annotation_set_id: 'set-b', annotator_account_id: 'acct-b' });

function inB(overrides: Partial<AnnotationEventRow> = {}): AnnotationEventRow {
  return makeEvent({ annotation_set_id: 'set-b', event_id: 'evt-b1', ...overrides });
}

function categoriesOf(comparison: AnnotationSetComparison): DisagreementCategory[] {
  return comparison.pairings.flatMap((pairing) =>
    pairing.disagreements.map((disagreement) => disagreement.category),
  );
}

describe('pairing two readings of the same clip', () => {
  test('two identical readings match with nothing to report', () => {
    const result = compareAnnotationSets(SET_A, [makeEvent()], SET_B, [inB()]);

    expect(result.pairings).toHaveLength(1);
    expect(result.pairings[0].outcome).toBe('MATCHED');
    expect(result.pairings[0].disagreements).toEqual([]);
  });

  test('events that do not overlap are each reported as missed by the other', () => {
    const result = compareAnnotationSets(
      SET_A,
      [makeEvent({ start_ms: 1_000, end_ms: 1_400 })],
      SET_B,
      [inB({ start_ms: 5_000, end_ms: 5_400 })],
    );

    expect(result.pairings.map((pairing) => pairing.outcome).sort()).toEqual([
      'ONLY_IN_A',
      'ONLY_IN_B',
    ]);
    expect(categoriesOf(result)).toEqual(['EVENT_MISSED', 'EVENT_MISSED']);
  });

  test('a different actor or a different class is never a candidate', () => {
    const differentActor = compareAnnotationSets(SET_A, [makeEvent()], SET_B, [
      inB({ actor_track: 'blue' }),
    ]);
    expect(differentActor.pairings.every((pairing) => pairing.outcome !== 'MATCHED')).toBe(true);

    const differentClass = compareAnnotationSets(SET_A, [makeEvent()], SET_B, [
      inB({
        event_class: 'defense',
        defense_type: 'slip',
        punch_type: null,
        target_zone: null,
        contact_result: null,
        contact_zone: null,
      }),
    ]);
    expect(differentClass.pairings.every((pairing) => pairing.outcome !== 'MATCHED')).toBe(true);
  });

  test('one long exchange against three punches is AMBIGUOUS, never forced', () => {
    // The case that makes forcing a pairing dishonest: annotator B marked one
    // span covering all three of A's punches. There is no correspondence
    // either of them asserted, and inventing one would then get counted as
    // agreement or disagreement about a field, neither of which happened.
    const result = compareAnnotationSets(
      SET_A,
      [
        makeEvent({ event_id: 'a1', start_ms: 1_000, end_ms: 1_300 }),
        makeEvent({ event_id: 'a2', start_ms: 1_400, end_ms: 1_700 }),
        makeEvent({ event_id: 'a3', start_ms: 1_800, end_ms: 2_100 }),
      ],
      SET_B,
      [inB({ event_id: 'b1', start_ms: 900, end_ms: 2_200 })],
    );

    expect(result.pairings).toHaveLength(4);
    expect(result.pairings.every((pairing) => pairing.outcome === 'MATCH_AMBIGUOUS')).toBe(true);
    // No disagreement is manufactured out of an ambiguity.
    expect(categoriesOf(result)).toEqual([]);
    // The evidence for refusing to pair is reported.
    const wide = result.pairings.find((pairing) => pairing.eventB?.event_id === 'b1');
    expect(wide?.candidateCount).toBe(3);
  });

  test('the ambiguity is symmetric -- one long reading of A against two of B is also refused', () => {
    // The MIRROR of the case above, and it is not redundant. When B holds the
    // long span, A's events each have one candidate and are blocked by the
    // B-side check. When A holds it, A's event has two candidates and each of
    // B's has exactly one -- so a check that only refuses on the count it
    // happens to be looking at will force A's single event onto whichever of
    // B's it sees first, and then report field disagreements against a
    // correspondence neither annotator made. Mutation-testing found this gap:
    // the one-directional version of this suite passed that bug.
    const result = compareAnnotationSets(
      SET_A,
      [makeEvent({ event_id: 'a1', start_ms: 1_000, end_ms: 2_000 })],
      SET_B,
      [
        inB({ event_id: 'b1', start_ms: 1_100, end_ms: 1_300 }),
        inB({ event_id: 'b2', start_ms: 1_400, end_ms: 1_600 }),
      ],
    );

    expect(result.pairings).toHaveLength(3);
    expect(result.pairings.every((pairing) => pairing.outcome === 'MATCH_AMBIGUOUS')).toBe(true);
    expect(categoriesOf(result)).toEqual([]);

    const wide = result.pairings.find((pairing) => pairing.eventA?.event_id === 'a1');
    expect(wide?.candidateCount).toBe(2);
  });

  test('a pairing must be one-to-one from BOTH sides', () => {
    // A's single event overlaps only b1, so from A's side it looks
    // unambiguous. But b1 also overlaps A's second event, so pairing them
    // would assert a correspondence A did not make. Checking only one side is
    // the obvious bug this pins.
    const result = compareAnnotationSets(
      SET_A,
      [
        makeEvent({ event_id: 'a1', start_ms: 1_000, end_ms: 1_500 }),
        makeEvent({ event_id: 'a2', start_ms: 1_400, end_ms: 1_900 }),
      ],
      SET_B,
      [inB({ event_id: 'b1', start_ms: 1_200, end_ms: 1_600 })],
    );

    expect(result.pairings.every((pairing) => pairing.outcome === 'MATCH_AMBIGUOUS')).toBe(true);
  });
});

describe('what a matched pair disagrees about', () => {
  test.each([
    ['punch_type', 'rear_hook', 'PUNCH_TYPE'],
    ['physical_hand', 'right', 'PHYSICAL_HAND'],
    ['hand_role', 'rear', 'HAND_ROLE'],
    ['stance', 'southpaw', 'STANCE'],
    ['target_zone', 'torso', 'TARGET'],
    ['contact_result', 'no_contact', 'CONTACT_RESULT'],
    ['contact_zone', 'glove', 'CONTACT_ZONE'],
    ['visibility', 'partially_occluded', 'VISIBILITY'],
    ['certainty', 'uncertain', 'CERTAINTY'],
    ['combination_group', 'exchange-2', 'COMBINATION'],
    ['opponent_track', 'green', 'OTHER'],
  ])('a difference in %s is categorised %s', (field, valueB, expected) => {
    const result = compareAnnotationSets(SET_A, [makeEvent()], SET_B, [
      inB({ [field]: valueB } as Partial<AnnotationEventRow>),
    ]);
    expect(categoriesOf(result)).toEqual([expected]);
  });

  test('a defense type difference is categorised DEFENSE_TYPE', () => {
    const defense = {
      event_class: 'defense' as const,
      punch_type: null,
      target_zone: null,
      contact_result: null,
      contact_zone: null,
      physical_hand: null,
      hand_role: null,
    };
    const result = compareAnnotationSets(
      SET_A,
      [makeEvent({ ...defense, defense_type: 'slip' })],
      SET_B,
      [inB({ ...defense, defense_type: 'parry' })],
    );
    expect(categoriesOf(result)).toEqual(['DEFENSE_TYPE']);
  });

  test('each boundary is reported separately, with a signed delta', () => {
    // A start 140ms early and an end 140ms late is a different observation
    // from both being 140ms early, so the deltas are per boundary and never
    // summed. (Both are outside the 100 ms window.)
    const result = compareAnnotationSets(
      SET_A,
      [makeEvent({ start_ms: 1_000, end_ms: 1_400 })],
      SET_B,
      [inB({ start_ms: 1_140, end_ms: 1_260 })],
    );

    const boundaries = result.pairings[0].disagreements.filter(
      (disagreement) => disagreement.category === 'BOUNDARY',
    );
    expect(boundaries).toHaveLength(2);
    expect(boundaries.find((entry) => entry.field === 'start_ms')?.deltaMs).toBe(-140);
    expect(boundaries.find((entry) => entry.field === 'end_ms')?.deltaMs).toBe(140);
  });

  test('HF6: marks a few ms apart are not a disagreement, but the difference is still carried (A-Q10c)', () => {
    // OD-2026-10-08-005 ruling 3: "two coaches' marks within a small window
    // count as the same punch". Under v0 these two 40 ms differences were two
    // BOUNDARY disagreements.
    const result = compareAnnotationSets(
      SET_A,
      [makeEvent({ start_ms: 1_000, end_ms: 1_400 })],
      SET_B,
      [inB({ start_ms: 1_040, end_ms: 1_360 })],
    );

    expect(result.pairings[0].outcome).toBe('MATCHED');
    expect(result.pairings[0].disagreements).toEqual([]);
    // How far apart the marks were is still known, for the timing figures.
    expect(result.pairings[0].boundaryDeltas).toEqual([
      { field: 'start_ms', deltaMs: -40 },
      { field: 'end_ms', deltaMs: 40 },
    ]);
  });

  test('the window edge: exactly 100 ms is inside it, 101 ms is a BOUNDARY disagreement', () => {
    const inside = compareAnnotationSets(SET_A, [makeEvent({ start_ms: 1_000 })], SET_B, [inB({ start_ms: 1_100 })]);
    expect(categoriesOf(inside)).toEqual([]);

    const outside = compareAnnotationSets(SET_A, [makeEvent({ start_ms: 1_000 })], SET_B, [inB({ start_ms: 1_101 })]);
    expect(categoriesOf(outside)).toEqual(['BOUNDARY']);
  });

  test('v0 still reports a 1 ms difference, so a stored v0 result keeps its meaning', () => {
    const result = compareAnnotationSets(
      SET_A, [makeEvent({ start_ms: 1_000 })], SET_B, [inB({ start_ms: 1_001 })],
      PILOT_MATCHING_POLICY_V0_UNCALIBRATED,
    );
    expect(categoriesOf(result)).toEqual(['BOUNDARY']);
  });

  test('a delta is not invented when only one annotator recorded the boundary', () => {
    const result = compareAnnotationSets(
      SET_A,
      [makeEvent({ contact_ms: 1_200 })],
      SET_B,
      [inB({ contact_ms: null })],
    );

    const contact = result.pairings[0].disagreements.find(
      (disagreement) => disagreement.field === 'contact_ms',
    );
    expect(contact?.category).toBe('BOUNDARY');
    expect(contact?.valueB).toBeNull();
    // Absence is not zero, and it is not a distance either.
    expect(contact?.deltaMs).toBeUndefined();
  });
});

describe('relationships are compared by what they point at, not by id', () => {
  test('two annotators who both marked the same counter AGREE', () => {
    // THE TRAP. Event ids are unique to one annotator's set, so A's
    // counter_against_event_id can never equal B's. A naive raw comparison
    // reports a COUNTER disagreement on every single countered punch -- worse
    // than not comparing, because it looks like a finding.
    const aFirst = makeEvent({ event_id: 'a1', start_ms: 1_000, end_ms: 1_300 });
    const aCounter = makeEvent({
      event_id: 'a2',
      start_ms: 1_400,
      end_ms: 1_700,
      counter_against_event_id: 'a1',
    });
    const bFirst = inB({ event_id: 'b1', start_ms: 1_000, end_ms: 1_300 });
    const bCounter = inB({
      event_id: 'b2',
      start_ms: 1_400,
      end_ms: 1_700,
      counter_against_event_id: 'b1',
    });

    const result = compareAnnotationSets(SET_A, [aFirst, aCounter], SET_B, [bFirst, bCounter]);

    expect(result.pairings.every((pairing) => pairing.outcome === 'MATCHED')).toBe(true);
    expect(categoriesOf(result)).toEqual([]);
  });

  test('one annotator seeing a counter the other did not is a COUNTER disagreement', () => {
    const aFirst = makeEvent({ event_id: 'a1', start_ms: 1_000, end_ms: 1_300 });
    const aCounter = makeEvent({
      event_id: 'a2',
      start_ms: 1_400,
      end_ms: 1_700,
      counter_against_event_id: 'a1',
    });
    const bFirst = inB({ event_id: 'b1', start_ms: 1_000, end_ms: 1_300 });
    const bCounter = inB({ event_id: 'b2', start_ms: 1_400, end_ms: 1_700 });

    const result = compareAnnotationSets(SET_A, [aFirst, aCounter], SET_B, [bFirst, bCounter]);
    expect(categoriesOf(result)).toEqual(['COUNTER']);
  });

  test('counters pointing at DIFFERENT moments disagree', () => {
    const aFirst = makeEvent({ event_id: 'a1', start_ms: 1_000, end_ms: 1_300 });
    const aSecond = makeEvent({ event_id: 'a2', start_ms: 2_000, end_ms: 2_300 });
    const aCounter = makeEvent({
      event_id: 'a3',
      start_ms: 3_000,
      end_ms: 3_300,
      counter_against_event_id: 'a1',
    });
    const bFirst = inB({ event_id: 'b1', start_ms: 1_000, end_ms: 1_300 });
    const bSecond = inB({ event_id: 'b2', start_ms: 2_000, end_ms: 2_300 });
    const bCounter = inB({
      event_id: 'b3',
      start_ms: 3_000,
      end_ms: 3_300,
      counter_against_event_id: 'b2',
    });

    const result = compareAnnotationSets(
      SET_A,
      [aFirst, aSecond, aCounter],
      SET_B,
      [bFirst, bSecond, bCounter],
    );
    expect(categoriesOf(result)).toEqual(['COUNTER']);
  });
});

describe('a received punch (boxing-ontology-0.5)', () => {
  const SET_A_05 = makeSet({ ontology_version: 'boxing-ontology-0.5' });
  const SET_B_05 = makeSet({
    annotation_set_id: 'set-b',
    annotator_account_id: 'acct-b',
    ontology_version: 'boxing-ontology-0.5',
  });

  /** The hit blue took from red's jab: the receiver is the actor, and no punch
   * field is filled (the shape CHECK refuses them). No event stance: a 0.5 row
   * holds none (the body-point rules refuse it). */
  const HIT: Partial<AnnotationEventRow> = {
    event_class: 'received_punch',
    actor_track: 'blue',
    opponent_track: 'red',
    contact_ms: 1_200,
    physical_hand: null,
    hand_role: null,
    stance: null,
    punch_type: null,
    target_zone: null,
    contact_result: 'clean_target_contact',
    contact_zone: 'head',
  };
  const jabA = makeEvent({ event_id: 'a-jab', contact_ms: 1_200, stance: null });
  const jabB = inB({ event_id: 'b-jab', contact_ms: 1_200, stance: null });
  const hitA = (overrides: Partial<AnnotationEventRow> = {}) =>
    makeEvent({ ...HIT, event_id: 'a-hit', ...overrides });
  const hitB = (overrides: Partial<AnnotationEventRow> = {}) =>
    inB({ ...HIT, event_id: 'b-hit', ...overrides });

  function pairingOf(result: AnnotationSetComparison, eventIdA: string) {
    return result.pairings.find((pairing) => pairing.eventA?.event_id === eventIdA);
  }

  test('two readings of the same hit match, and the punch that landed it matches its own reading', () => {
    const result = compareAnnotationSets(
      SET_A_05,
      [jabA, hitA({ received_from_event_id: 'a-jab' })],
      SET_B_05,
      [jabB, hitB({ received_from_event_id: 'b-jab' })],
    );

    expect(result.pairings.map((pairing) => [pairing.eventA?.event_id, pairing.eventB?.event_id, pairing.outcome]))
      .toEqual([
        ['a-hit', 'b-hit', 'MATCHED'],
        ['a-jab', 'b-jab', 'MATCHED'],
      ]);
    expect(categoriesOf(result)).toEqual([]);
  });

  test.each([
    ['a punch', { event_class: 'punch', punch_type: 'lead_straight', physical_hand: 'left', hand_role: 'lead', target_zone: 'head' }],
    ['a defence', { event_class: 'defense', defense_type: 'slip', contact_result: null, contact_zone: null }],
  ])('a received punch pairs only with a received punch: never with %s by the same fighter over the same span', (_label, other) => {
    const result = compareAnnotationSets(SET_A_05, [hitA()], SET_B_05, [hitB(other as Partial<AnnotationEventRow>)]);

    expect(result.pairings.map((pairing) => pairing.outcome).sort()).toEqual(['ONLY_IN_A', 'ONLY_IN_B']);
    expect(categoriesOf(result)).toEqual(['EVENT_MISSED', 'EVENT_MISSED']);
  });

  test('a received punch never pairs with the punch it is linked to: another fighter and another class', () => {
    const result = compareAnnotationSets(SET_A_05, [hitA()], SET_B_05, [jabB]);
    expect(result.pairings.every((pairing) => pairing.outcome !== 'MATCHED')).toBe(true);
  });

  test.each([
    ['contact_result', 'glancing_contact', 'CONTACT_RESULT'],
    ['contact_result', 'guard_contact', 'CONTACT_RESULT'],
    ['contact_zone', 'torso', 'CONTACT_ZONE'],
    ['contact_zone', 'unknown', 'CONTACT_ZONE'],
    ['certainty', 'probable', 'CERTAINTY'],
    ['visibility', 'partially_occluded', 'VISIBILITY'],
  ])('on a matched hit, a difference in %s (%s) is categorised %s', (field, valueB, expected) => {
    const result = compareAnnotationSets(SET_A_05, [hitA()], SET_B_05, [
      hitB({ [field]: valueB } as Partial<AnnotationEventRow>),
    ]);
    expect(categoriesOf(result)).toEqual([expected]);
  });

  test('the time the hit landed is compared as a boundary, inside the window and beyond it', () => {
    const near = compareAnnotationSets(SET_A_05, [hitA()], SET_B_05, [hitB({ contact_ms: 1_260 })]);
    expect(categoriesOf(near)).toEqual([]);
    expect(near.pairings[0].boundaryDeltas).toEqual([{ field: 'contact_ms', deltaMs: -60 }]);

    const far = compareAnnotationSets(SET_A_05, [hitA()], SET_B_05, [hitB({ contact_ms: 1_350 })]);
    expect(far.pairings[0].disagreements).toEqual([
      { category: 'BOUNDARY', field: 'contact_ms', valueA: '1200', valueB: '1350', deltaMs: -150 },
    ]);
  });

  test('one annotator linking the hit to a punch and the other leaving it unlinked is a COUNTER disagreement on received_from_event_id', () => {
    const result = compareAnnotationSets(
      SET_A_05,
      [jabA, hitA({ received_from_event_id: 'a-jab' })],
      SET_B_05,
      [jabB, hitB()],
    );

    expect(pairingOf(result, 'a-hit')?.disagreements).toEqual([
      { category: 'COUNTER', field: 'received_from_event_id', valueA: 'a-jab', valueB: null },
    ]);
    expect(pairingOf(result, 'a-jab')?.disagreements).toEqual([]);
    expect(countDisagreementsByCategory(result).COUNTER).toBe(1);
  });

  test('links to punches that did not match each other disagree, even though both annotators linked one', () => {
    const crossA = makeEvent({ event_id: 'a-cross', start_ms: 1_600, end_ms: 1_900, contact_ms: 1_800, stance: null });
    const crossB = inB({ event_id: 'b-cross', start_ms: 1_600, end_ms: 1_900, contact_ms: 1_800, stance: null });

    const result = compareAnnotationSets(
      SET_A_05,
      [jabA, crossA, hitA({ received_from_event_id: 'a-jab' })],
      SET_B_05,
      [jabB, crossB, hitB({ received_from_event_id: 'b-cross' })],
    );

    expect(pairingOf(result, 'a-hit')?.disagreements).toEqual([
      { category: 'COUNTER', field: 'received_from_event_id', valueA: 'a-jab', valueB: 'b-cross' },
    ]);
  });

  test('a link to a punch whose pairing was ambiguous cannot be confirmed, so it is reported', () => {
    // A marked one long jab where B marked two short punches inside it: no
    // honest pairing of the punches, so neither hit's link can be shown to
    // name the same moment -- the counter rule, applied unchanged.
    const longJabA = makeEvent({ event_id: 'a-jab', start_ms: 1_000, end_ms: 1_900, contact_ms: 1_200, stance: null });
    const shortB1 = inB({ event_id: 'b-jab', start_ms: 1_000, end_ms: 1_300, contact_ms: 1_200, stance: null });
    const shortB2 = inB({ event_id: 'b-jab2', start_ms: 1_500, end_ms: 1_800, contact_ms: 1_700, stance: null });

    const result = compareAnnotationSets(
      SET_A_05,
      [longJabA, hitA({ received_from_event_id: 'a-jab' })],
      SET_B_05,
      [shortB1, shortB2, hitB({ received_from_event_id: 'b-jab' })],
    );

    expect(pairingOf(result, 'a-jab')?.outcome).toBe('MATCH_AMBIGUOUS');
    expect(pairingOf(result, 'a-hit')?.disagreements.map((d) => [d.category, d.field])).toEqual([
      ['COUNTER', 'received_from_event_id'],
    ]);
  });

  test('two unlinked readings of a hit agree on its link: both say "no punch named"', () => {
    const result = compareAnnotationSets(SET_A_05, [hitA()], SET_B_05, [hitB()]);
    expect(categoriesOf(result)).toEqual([]);
  });

  test('no new category: the link difference is counted under the owner\'s list as it stands', () => {
    expect(DISAGREEMENT_CATEGORIES).toHaveLength(15);
    expect(DISAGREEMENT_CATEGORIES).toContain('COUNTER');
    expect(DISAGREEMENT_CATEGORIES.some((category) => /RECEIVED/.test(category))).toBe(false);
  });
});

describe('comparisons that are refused rather than answered', () => {
  test.each([
    ['CROSS_ORGANIZATION', makeSet({ annotation_set_id: 'set-b', annotator_account_id: 'acct-b', organization_id: 'other-org' })],
    ['DIFFERENT_CLIPS', makeSet({ annotation_set_id: 'set-b', annotator_account_id: 'acct-b', calibration_clip_id: 'clip-other' })],
    ['SAME_ANNOTATOR', makeSet({ annotation_set_id: 'set-b', annotator_account_id: 'acct-a' })],
    ['NOT_BOTH_SUBMITTED', makeSet({ annotation_set_id: 'set-b', annotator_account_id: 'acct-b', status: 'in_progress', submitted_at: null })],
    ['ONTOLOGY_VERSION_MISMATCH', makeSet({ annotation_set_id: 'set-b', annotator_account_id: 'acct-b', ontology_version: 'boxing-ontology-0.2' })],
  ])('%s is refused', (reason, setB) => {
    try {
      compareAnnotationSets(SET_A, [makeEvent()], setB, [inB()]);
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(ComparisonNotEligibleError);
      expect((error as ComparisonNotEligibleError).reason).toBe(reason);
    }
  });

  test('a set cannot be compared with itself', () => {
    expect(() => compareAnnotationSets(SET_A, [makeEvent()], SET_A, [makeEvent()])).toThrow(
      ComparisonNotEligibleError,
    );
  });

  test('an in-progress set is refused because it is not yet a reading', () => {
    // Comparing against work in progress would report every event the
    // annotator has not reached yet as one the other "missed".
    expect(() =>
      compareAnnotationSets(
        SET_A,
        [makeEvent()],
        makeSet({ annotation_set_id: 'set-b', annotator_account_id: 'acct-b', status: 'in_progress', submitted_at: null }),
        [inB()],
      ),
    ).toThrow(/both annotation sets must be submitted/);
  });
});

describe('one annotator\'s blind re-mark is a pair only when asked for by name', () => {
  // Lane PUNCH-1, item 5. The default keeps refusing two readings by one
  // annotator; only `same_annotator_repeat` admits them, and it then refuses
  // two annotators and two copies of one pass.
  const PASS_2 = makeSet({ annotation_set_id: 'set-a2', pass_number: 2 });
  const inPass2 = () => makeEvent({ annotation_set_id: 'set-a2', event_id: 'evt-a2' });

  function refusalOf(run: () => unknown): string {
    try {
      run();
    } catch (error) {
      expect(error).toBeInstanceOf(ComparisonNotEligibleError);
      return (error as ComparisonNotEligibleError).reason;
    }
    throw new Error('expected a refusal');
  }

  test('without the option, a first pass and a re-mark by one annotator are still refused', () => {
    expect(refusalOf(() => compareAnnotationSets(SET_A, [makeEvent()], PASS_2, [inPass2()]))).toBe(
      'SAME_ANNOTATOR',
    );
  });

  test('with it, pass 1 and pass 2 by one annotator are compared like any pair', () => {
    const result = compareAnnotationSets(
      SET_A,
      [makeEvent()],
      PASS_2,
      [inPass2()],
      PILOT_MATCHING_POLICY_IN_USE,
      'same_annotator_repeat',
    );
    expect(result.pairings).toHaveLength(1);
    expect(result.pairings[0].outcome).toBe('MATCHED');
  });

  test('with it, two annotators are refused', () => {
    expect(
      refusalOf(() =>
        compareAnnotationSets(SET_A, [makeEvent()], SET_B, [inB()], PILOT_MATCHING_POLICY_IN_USE, 'same_annotator_repeat'),
      ),
    ).toBe('DIFFERENT_ANNOTATORS');
  });

  test('with it, two sets carrying the same pass number are refused', () => {
    const otherPass1 = makeSet({ annotation_set_id: 'set-a-copy', pass_number: 1 });
    expect(
      refusalOf(() =>
        compareAnnotationSets(
          SET_A,
          [makeEvent()],
          otherPass1,
          [makeEvent({ annotation_set_id: 'set-a-copy', event_id: 'evt-copy' })],
          PILOT_MATCHING_POLICY_IN_USE,
          'same_annotator_repeat',
        ),
      ),
    ).toBe('SAME_PASS');
  });

  test('a pairing value it does not know keeps the default refusal', () => {
    expect(
      refusalOf(() =>
        compareAnnotationSets(SET_A, [makeEvent()], PASS_2, [inPass2()], PILOT_MATCHING_POLICY_IN_USE, 'any_pair' as never),
      ),
    ).toBe('SAME_ANNOTATOR');
  });

  test('with it, the other refusals still hold: an open re-mark is not a reading', () => {
    const openPass2 = makeSet({ annotation_set_id: 'set-a2', pass_number: 2, status: 'in_progress', submitted_at: null });
    expect(
      refusalOf(() =>
        compareAnnotationSets(SET_A, [makeEvent()], openPass2, [inPass2()], PILOT_MATCHING_POLICY_IN_USE, 'same_annotator_repeat'),
      ),
    ).toBe('NOT_BOTH_SUBMITTED');
    expect(
      refusalOf(() =>
        compareAnnotationSets(SET_A, [makeEvent()], SET_A, [makeEvent()], PILOT_MATCHING_POLICY_IN_USE, 'same_annotator_repeat'),
      ),
    ).toBe('SAME_SET');
  });
});

describe('the matching policy is a stated choice, not a hidden constant', () => {
  test('the pilot policy is marked UNCALIBRATED and uses no tolerance', () => {
    expect(PILOT_MATCHING_POLICY_V0_UNCALIBRATED.calibrationState).toBe('UNCALIBRATED');
    expect(PILOT_MATCHING_POLICY_V0_UNCALIBRATED.overlapToleranceMs).toBe(0);
  });

  test('the rule in use is v1: the 100 ms window A-Q10c was asked as, still marked UNCALIBRATED', () => {
    // OD-2026-10-08-005 A-Q10c, Jason: "Allow a small window (Recommended)";
    // ruling 3: "the lane tunes the number (asked as about 100 ms) and shows
    // it on screen". Tuning on pilot pairs is a later item (a new version).
    expect(PILOT_MATCHING_POLICY_IN_USE).toBe(PILOT_MATCHING_POLICY_V1_UNCALIBRATED);
    expect(PILOT_MATCHING_POLICY_V1_UNCALIBRATED.policyVersion).toBe('pilot-temporal-overlap-v1');
    expect(PILOT_MATCHING_POLICY_V1_UNCALIBRATED.overlapToleranceMs).toBe(100);
    expect(PILOT_MATCHING_POLICY_V1_UNCALIBRATED.calibrationState).toBe('UNCALIBRATED');
  });

  test('the policy travels inside every comparison', () => {
    const result = compareAnnotationSets(SET_A, [makeEvent()], SET_B, [inB()]);
    expect(result.matchingPolicy.policyVersion).toBe('pilot-temporal-overlap-v1');
    expect(result.matchingPolicy.calibrationState).toBe('UNCALIBRATED');
    expect(result.ontologyVersion).toBe('boxing-ontology-0.1');
  });

  test('no export is named DEFAULT, STANDARD or RECOMMENDED', () => {
    // The same guard patterns/policy.test.ts keeps, for the same reason: a
    // threshold named "default" stops being read as a choice somebody made.
    const exported = Object.keys(comparisonModule);
    expect(exported.some((name) => /DEFAULT|STANDARD|RECOMMENDED/i.test(name))).toBe(false);
  });

  test('a tolerance is honoured when one is supplied, and changes the outcome', () => {
    const near = {
      setA: [makeEvent({ start_ms: 1_000, end_ms: 1_400 })],
      setB: [inB({ start_ms: 1_420, end_ms: 1_800 })],
    };

    const strict = compareAnnotationSets(
      SET_A, near.setA, SET_B, near.setB, PILOT_MATCHING_POLICY_V0_UNCALIBRATED,
    );
    expect(strict.pairings.map((pairing) => pairing.outcome).sort()).toEqual([
      'ONLY_IN_A',
      'ONLY_IN_B',
    ]);

    // HF6: under the rule in use, one punch marked 20 ms apart is one punch.
    const inUse = compareAnnotationSets(SET_A, near.setA, SET_B, near.setB);
    expect(inUse.pairings.map((pairing) => pairing.outcome)).toEqual(['MATCHED']);

    const lenient = compareAnnotationSets(SET_A, near.setA, SET_B, near.setB, {
      ...PILOT_MATCHING_POLICY_V0_UNCALIBRATED,
      policyVersion: 'test-tolerance-50ms',
      overlapToleranceMs: 50,
    });
    expect(lenient.pairings).toHaveLength(1);
    expect(lenient.pairings[0].outcome).toBe('MATCHED');
    // And the output says which rule produced it.
    expect(lenient.matchingPolicy.policyVersion).toBe('test-tolerance-50ms');
  });
});

describe('the window rescues a near miss and never re-pairs marks that overlap', () => {
  test('a fast combination marked by both coaches stays two matched punches', () => {
    // Two punches 80 ms apart. Widening every span by 100 ms would make each
    // of A's punches a candidate for both of B's, and all four would turn
    // MATCH_AMBIGUOUS. Overlapping marks pair first, exactly as under v0.
    const a = [
      makeEvent({ event_id: 'a1', start_ms: 1_000, end_ms: 1_200 }),
      makeEvent({ event_id: 'a2', start_ms: 1_280, end_ms: 1_480, punch_type: 'rear_straight' }),
    ];
    const b = [
      inB({ event_id: 'b1', start_ms: 1_010, end_ms: 1_190 }),
      inB({ event_id: 'b2', start_ms: 1_290, end_ms: 1_470, punch_type: 'rear_straight' }),
    ];

    const result = compareAnnotationSets(SET_A, a, SET_B, b);

    expect(result.pairings.map((pairing) => pairing.outcome)).toEqual(['MATCHED', 'MATCHED']);
    expect(categoriesOf(result)).toEqual([]);
  });

  test('a near miss next to a pair that already overlaps is not pulled into it', () => {
    // a1/b1 overlap. a2 overlaps nothing; b1 is within 100 ms of it but is
    // already paired by real overlap, so a2 stays ONLY_IN_A.
    const result = compareAnnotationSets(
      SET_A,
      [
        makeEvent({ event_id: 'a1', start_ms: 1_000, end_ms: 1_200 }),
        makeEvent({ event_id: 'a2', start_ms: 1_250, end_ms: 1_400 }),
      ],
      SET_B,
      [inB({ event_id: 'b1', start_ms: 1_000, end_ms: 1_200 })],
    );
    expect(result.pairings.map((pairing) => pairing.outcome)).toEqual(['MATCHED', 'ONLY_IN_A']);
  });

  test('an A mark that already overlaps is not also paired with a B near miss (either way round)', () => {
    // a1 overlaps b1. b2 overlaps nothing and is within 100 ms of a1, but a1
    // is already paired by real overlap, so b2 stays ONLY_IN_B.
    const a = [makeEvent({ event_id: 'a1', start_ms: 1_000, end_ms: 1_200 })];
    const b = [
      inB({ event_id: 'b1', start_ms: 1_000, end_ms: 1_200 }),
      inB({ event_id: 'b2', start_ms: 1_250, end_ms: 1_400 }),
    ];
    expect(compareAnnotationSets(SET_A, a, SET_B, b).pairings.map((p) => p.outcome))
      .toEqual(['MATCHED', 'ONLY_IN_B']);
    const swappedA = b.map((event) => ({ ...event, annotation_set_id: 'set-a' }));
    const swappedB = a.map((event) => ({ ...event, annotation_set_id: 'set-b' }));
    expect(compareAnnotationSets(SET_A, swappedA, SET_B, swappedB).pairings.map((p) => p.outcome))
      .toEqual(['MATCHED', 'ONLY_IN_A']);
  });

  test('two near misses on one side of a lone mark are ambiguous, never first-come pairing', () => {
    // a1 and a2 overlap nothing; b1 is within the window of both. The window
    // offers b1 to both, so no pairing is forced -- whatever the event order.
    const a = [
      makeEvent({ event_id: 'a1', start_ms: 1_000, end_ms: 1_200 }),
      makeEvent({ event_id: 'a2', start_ms: 1_380, end_ms: 1_500 }),
    ];
    const b = [inB({ event_id: 'b1', start_ms: 1_250, end_ms: 1_330 })];
    for (const order of [a, [...a].reverse()]) {
      expect(compareAnnotationSets(SET_A, order, SET_B, b).pairings.map((p) => p.outcome))
        .toEqual(['MATCH_AMBIGUOUS', 'MATCH_AMBIGUOUS', 'MATCH_AMBIGUOUS']);
    }
    const flipped = compareAnnotationSets(
      SET_A, b.map((event) => ({ ...event, annotation_set_id: 'set-a' })),
      SET_B, a.map((event) => ({ ...event, annotation_set_id: 'set-b' })),
    );
    expect(flipped.pairings.map((p) => p.outcome)).toEqual(['MATCH_AMBIGUOUS', 'MATCH_AMBIGUOUS', 'MATCH_AMBIGUOUS']);
  });

  test('beyond the window two marks are still two missed events', () => {
    const result = compareAnnotationSets(
      SET_A, [makeEvent({ start_ms: 1_000, end_ms: 1_400 })],
      SET_B, [inB({ start_ms: 1_501, end_ms: 1_800 })],
    );
    expect(result.pairings.map((pairing) => pairing.outcome).sort()).toEqual(['ONLY_IN_A', 'ONLY_IN_B']);
  });
});

describe('HF6: a difference that is only formatting is not a disagreement (Overwatch, TEACH-T Q5)', () => {
  test('the fold takes out letter case and runs of whitespace, and nothing else', () => {
    expect(foldFreeTextLabel('  Fighter   1 ')).toBe('fighter 1');
    expect(foldFreeTextLabel('FIGHTER\t1')).toBe('fighter 1');
    expect(foldFreeTextLabel(null)).toBeNull();
    // Not formatting: an underscore, a hyphen, a missing space.
    expect(foldFreeTextLabel('fighter_1')).not.toBe(foldFreeTextLabel('fighter 1'));
    expect(foldFreeTextLabel('fighter-1')).not.toBe(foldFreeTextLabel('fighter 1'));
    expect(foldFreeTextLabel('fighter1')).not.toBe(foldFreeTextLabel('fighter 1'));
  });

  test('"Fighter 1" and "fighter  1" are the same actor, so the punch matches', () => {
    const result = compareAnnotationSets(
      SET_A, [makeEvent({ actor_track: 'Fighter 1' })],
      SET_B, [inB({ actor_track: 'fighter  1' })],
    );
    expect(result.pairings.map((pairing) => pairing.outcome)).toEqual(['MATCHED']);
  });

  test('"Fighter 1" and "fighter_1" are still different actors', () => {
    const result = compareAnnotationSets(
      SET_A, [makeEvent({ actor_track: 'Fighter 1' })],
      SET_B, [inB({ actor_track: 'fighter_1' })],
    );
    expect(result.pairings.map((pairing) => pairing.outcome).sort()).toEqual(['ONLY_IN_A', 'ONLY_IN_B']);
  });

  test('opponent and combination labels that differ only in case or spaces agree', () => {
    const result = compareAnnotationSets(
      SET_A, [makeEvent({ opponent_track: 'Blue', combination_group: 'Exchange  2' })],
      SET_B, [inB({ opponent_track: 'blue ', combination_group: 'exchange 2' })],
    );
    expect(categoriesOf(result)).toEqual([]);
  });

  test('a real difference is reported with both values exactly as stored', () => {
    const result = compareAnnotationSets(
      SET_A, [makeEvent({ opponent_track: 'Blue' })],
      SET_B, [inB({ opponent_track: 'green' })],
    );
    expect(result.pairings[0].disagreements).toEqual([
      { category: 'OTHER', field: 'opponent_track', valueA: 'Blue', valueB: 'green' },
    ]);
  });

  test('the fold touches only the free-text fields: a closed-vocabulary value is compared as stored', () => {
    const result = compareAnnotationSets(
      SET_A, [makeEvent({ punch_type: 'lead_straight' })],
      SET_B, [inB({ punch_type: 'LEAD_STRAIGHT' })],
    );
    expect(categoriesOf(result)).toEqual(['PUNCH_TYPE']);
  });
});

describe('the result carries no invented aggregate', () => {
  test('there is no score, confidence, or agreement rate anywhere in the result', () => {
    const result = compareAnnotationSets(SET_A, [makeEvent()], SET_B, [inB({ punch_type: 'rear_hook' })]);
    const serialized = JSON.stringify(result);

    for (const forbidden of ['score', 'confidence', 'agreementRate', 'accuracy', 'kappa']) {
      expect(serialized.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }
  });

  test('counts are per category, with no denominator supplied', () => {
    const result = compareAnnotationSets(
      SET_A,
      [makeEvent({ event_id: 'a1' }), makeEvent({ event_id: 'a2', start_ms: 5_000, end_ms: 5_400 })],
      SET_B,
      [inB({ event_id: 'b1', punch_type: 'rear_hook', visibility: 'partially_occluded' })],
    );

    const counts = countDisagreementsByCategory(result);
    expect(counts.PUNCH_TYPE).toBe(1);
    expect(counts.VISIBILITY).toBe(1);
    expect(counts.EVENT_MISSED).toBe(1);
    // Every category is present as a key, so a zero is a measured zero rather
    // than a missing entry a caller has to guess about.
    expect(Object.keys(counts).sort()).toEqual([...DISAGREEMENT_CATEGORIES].sort());
  });
});

describe('determinism', () => {
  test('the same inputs produce a byte-identical comparison', () => {
    // No clock, no randomness, no I/O -- which is what lets this be recomputed
    // on read instead of stored.
    const events = [
      makeEvent({ event_id: 'a1', start_ms: 2_000, end_ms: 2_400 }),
      makeEvent({ event_id: 'a2', start_ms: 1_000, end_ms: 1_400 }),
    ];
    const others = [inB({ event_id: 'b1', start_ms: 1_000, end_ms: 1_400 })];

    const first = compareAnnotationSets(SET_A, events, SET_B, others);
    const second = compareAnnotationSets(SET_A, events, SET_B, others);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));

    // And pairings come back in timeline order regardless of input order.
    const starts = first.pairings.map(
      (pairing) => pairing.eventA?.start_ms ?? pairing.eventB?.start_ms,
    );
    expect(starts).toEqual([...starts].sort((left, right) => (left ?? 0) - (right ?? 0)));
  });
});

describe('choosing which two readings a clip means', () => {
  const SET_C = makeSet({ annotation_set_id: 'set-c', annotator_account_id: 'acct-c' });
  const three = [SET_A, SET_B, SET_C];

  test('two readings still pair themselves -- there is only one pair to make', () => {
    // Unchanged behaviour, asserted so the new path cannot quietly start
    // demanding a choice on the clips that never needed one.
    expect(resolveComparisonPair([SET_A, SET_B], null, null))
      .toEqual({ outcome: 'pair', a: SET_A, b: SET_B });
  });

  test('three readings and no choice is a question, not a refusal', () => {
    // OD-2026-08-29-003. Both surfaces used to refuse this clip outright.
    expect(resolveComparisonPair(three, null, null))
      .toEqual({ outcome: 'selection_required', candidates: three });
  });

  test('three readings never auto-pair, not even by the order they arrived', () => {
    // The tempting default. Submission order is incidental to the study, and
    // letting it decide which readings count writes that accident into a
    // table a gold dataset is built from.
    const resolved = resolveComparisonPair(three, null, null);
    expect(resolved.outcome).not.toBe('pair');
  });

  test('a chosen pair is returned, and the other reading is not in it', () => {
    expect(resolveComparisonPair(three, 'set-a', 'set-c'))
      .toEqual({ outcome: 'pair', a: SET_A, b: SET_C });
  });

  test('the order asked for does not decide which reading is A', () => {
    // Canonical order, so two adjudicators picking the same two readings
    // produce the same a/b assignment rather than a difference a later
    // reader would treat as meaningful.
    const asked = resolveComparisonPair(three, 'set-c', 'set-a');
    const reversed = resolveComparisonPair(three, 'set-a', 'set-c');
    expect(asked).toEqual(reversed);
    expect(asked).toEqual({ outcome: 'pair', a: SET_A, b: SET_C });
  });

  test('naming one reading is refused rather than half-honoured', () => {
    expect(() => resolveComparisonPair(three, 'set-a', null))
      .toThrow(/two annotation set ids and one was given/);
  });

  test('a reading cannot be compared with itself', () => {
    expect(() => resolveComparisonPair(three, 'set-a', 'set-a'))
      .toThrow(/the same reading/);
  });

  test('a set that is not on this clip is refused, not fetched', () => {
    // The selection is validated against what the gate returned. Without
    // this, a caller could name a set from another clip or another
    // organization and have it loaded on their behalf.
    expect(() => resolveComparisonPair(three, 'set-a', 'set-from-elsewhere'))
      .toThrow(/not among this clip's submitted readings/);
  });

  test('both ids being foreign is refused, and both are named', () => {
    expect(() => resolveComparisonPair(three, 'set-x', 'set-y'))
      .toThrow(/set-x and set-y/);
  });

  test('fewer than two readings and no choice is refused defensively', () => {
    // The gate refuses zero and one before a caller gets here. This exists so
    // the route does not depend on a refusal one module away.
    expect(() => resolveComparisonPair([SET_A], null, null))
      .toThrow(/1 submitted annotation reading, and a comparison needs two/);
  });
});
