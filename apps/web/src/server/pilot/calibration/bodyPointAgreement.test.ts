import fs from 'node:fs';
import path from 'node:path';

import type { AnnotationEventRow, AnnotationSetRow } from './annotations';
import {
  BodyPointAgreementInputError,
  buildBodyPointAgreement,
  type AgreementMoment,
  type AgreementPair,
  type AgreementPoint,
  type BodyPointAgreementCell,
  type BodyPointPairKind,
} from './bodyPointAgreement';
import { ComparisonNotEligibleError } from './comparison';
import { BODY_POINTS_BY_VERSION, BOXING_ONTOLOGY_VERSION_0_4 } from './ontology';

// The body-point agreement read model (lane PUNCH-1, item 5; plan #2390).

const ORG = 'org-bp';
const V = BOXING_ONTOLOGY_VERSION_0_4;
const POINTS = BODY_POINTS_BY_VERSION[V];

function set(id: string, annotator: string, pass: number, clip = 'clip-1'): AnnotationSetRow {
  return {
    organization_id: ORG,
    annotation_set_id: id,
    calibration_clip_id: clip,
    annotator_account_id: annotator,
    ontology_version: V,
    pass_number: pass,
    status: 'submitted',
    created_at: '2026-12-01T00:00:00.000Z',
    submitted_at: '2026-12-01T01:00:00.000Z',
  };
}

function event(setId: string, id: string, clip = 'clip-1', startMs = 1_000): AnnotationEventRow {
  return {
    organization_id: ORG,
    event_id: id,
    annotation_set_id: setId,
    calibration_clip_id: clip,
    clip_start_ms: 0,
    clip_end_ms: 12_000,
    event_class: 'punch',
    actor_track: 'red',
    opponent_track: 'blue',
    start_ms: startMs,
    end_ms: startMs + 400,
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
    created_at: '2026-12-01T00:30:00.000Z',
  } as AnnotationEventRow;
}

/** Every point placed; neck (0.5, 0.2) to mid-hip (0.5, 0.6) is 400 px on a 1000 x 1000 frame. */
const PLACED: Record<string, [number, number]> = Object.fromEntries(
  POINTS.map((code, index) => [code, [0.1 + (index % 8) * 0.1, 0.1 + Math.floor(index / 8) * 0.1]]),
);
PLACED.neck = [0.5, 0.2];
PLACED.mid_hip = [0.5, 0.6];
PLACED.left_shoulder = [0.4, 0.25];
PLACED.right_shoulder = [0.6, 0.25];

function moment(
  eventId: string,
  slot: 'start' | 'middle' | 'end',
  changes: Record<string, [number, number] | 'not_visible' | 'absent'> = {},
  extra: Partial<AgreementMoment> = {},
): AgreementMoment {
  const points: AgreementPoint[] = [];
  for (const code of POINTS) {
    const change = changes[code];
    if (change === 'absent') continue;
    if (change === 'not_visible') {
      points.push({ point_code: code, state: 'not_visible', x_norm: null, y_norm: null });
      continue;
    }
    const [x, y] = change ?? PLACED[code];
    points.push({ point_code: code, state: 'placed', x_norm: x, y_norm: y });
  }
  return {
    event_id: eventId,
    moment_slot: slot,
    moment_kind: slot === 'middle' ? 'contact' : slot,
    // The default event runs 1000 to 1400 ms on both readings.
    observation_ms: { start: 1_000, middle: 1_200, end: 1_400 }[slot],
    source_frame_width_px: 1000,
    source_frame_height_px: 1000,
    points,
    ...extra,
  };
}

/** One clip, one matched punch, the given moments on each side. */
function pair(
  kind: BodyPointPairKind,
  momentsA: (eventId: string) => AgreementMoment[],
  momentsB: (eventId: string) => AgreementMoment[],
  clip = 'clip-1',
): AgreementPair {
  const setA = set(`${clip}-${kind}-a`, 'acct-a', 1, clip);
  const setB = kind === 'two_coaches' ? set(`${clip}-${kind}-b`, 'acct-b', 1, clip) : set(`${clip}-${kind}-b`, 'acct-a', 2, clip);
  return {
    kind,
    a: { set: setA, events: [event(setA.annotation_set_id, `${clip}-evt-a`, clip)], moments: momentsA(`${clip}-evt-a`) },
    b: { set: setB, events: [event(setB.annotation_set_id, `${clip}-evt-b`, clip)], moments: momentsB(`${clip}-evt-b`) },
  };
}

function cell(result: ReturnType<typeof buildBodyPointAgreement>, kind: BodyPointPairKind, slot: string, code: string): BodyPointAgreementCell {
  const found = result.kinds[kind].cells.find((row) => row.momentSlot === slot && row.pointCode === code);
  if (!found) throw new Error(`test bug: no cell ${slot} ${code}`);
  return found;
}

const start = (changes: Parameters<typeof moment>[2] = {}, extra: Partial<AgreementMoment> = {}) =>
  (eventId: string) => [moment(eventId, 'start', changes, extra)];

describe('two kinds of pair, never pooled', () => {
  test('a same-coach pair and a two-coach pair over the same clip land in separate outputs', () => {
    const result = buildBodyPointAgreement({
      organizationId: ORG,
      ontologyVersion: V,
      minimumClips: 1,
      pairs: [
        pair('same_coach_remarked', start(), start({ nose: [0.14, 0.1] })),
        pair('two_coaches', start(), start({ nose: [0.18, 0.1] })),
      ],
    });

    expect(result.kinds.same_coach_remarked).toMatchObject({ clipsCompared: 1, readingPairs: 1, matchedEvents: 1 });
    expect(result.kinds.two_coaches).toMatchObject({ clipsCompared: 1, readingPairs: 1, matchedEvents: 1 });
    // nose at (0.1, 0.1): 40 px off for the same coach, 80 px for two coaches, over a 400 px body.
    expect(cell(result, 'same_coach_remarked', 'start', 'nose').medianError).toBeCloseTo(0.1, 10);
    expect(cell(result, 'two_coaches', 'start', 'nose').medianError).toBeCloseTo(0.2, 10);
  });

  test('a same-coach pair that is two annotators, or a two-coach pair that is one, is refused', () => {
    const sameCoach = pair('same_coach_remarked', start(), start());
    const twoAnnotators: AgreementPair = { ...sameCoach, b: { ...sameCoach.b, set: { ...sameCoach.b.set, annotator_account_id: 'acct-b' } } };
    expect(() => buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [twoAnnotators] })).toThrow(ComparisonNotEligibleError);

    const twoCoaches = pair('two_coaches', start(), start());
    const oneAnnotator: AgreementPair = { ...twoCoaches, b: { ...twoCoaches.b, set: { ...twoCoaches.b.set, annotator_account_id: 'acct-a' } } };
    expect(() => buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [oneAnnotator] })).toThrow(ComparisonNotEligibleError);
  });

  test('the passes must fit the kind: two first passes, or a first pass against a later one', () => {
    const twoCoaches = pair('two_coaches', start(), start());
    const notFirst: AgreementPair = { ...twoCoaches, b: { ...twoCoaches.b, set: { ...twoCoaches.b.set, pass_number: 2 } } };
    expect(() => buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [notFirst] })).toThrow(/do not fit a two_coaches pair/);
    const firstNotFirst: AgreementPair = { ...twoCoaches, a: { ...twoCoaches.a, set: { ...twoCoaches.a.set, pass_number: 2 } } };
    expect(() => buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [firstNotFirst] })).toThrow(BodyPointAgreementInputError);

    const sameCoach = pair('same_coach_remarked', start(), start());
    const laterFirst: AgreementPair = { ...sameCoach, a: { ...sameCoach.a, set: { ...sameCoach.a.set, pass_number: 2 } }, b: { ...sameCoach.b, set: { ...sameCoach.b.set, pass_number: 3 } } };
    expect(() => buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [laterFirst] })).toThrow(/do not fit a same_coach_remarked pair/);
  });

  test('a pair under another vocabulary, or a vocabulary without body points, is refused', () => {
    const p = pair('two_coaches', start(), start());
    const other: AgreementPair = { ...p, a: { ...p.a, set: { ...p.a.set, ontology_version: 'boxing-ontology-0.5' } } };
    expect(() => buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [other] })).toThrow(/not stamped/);
    expect(() => buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: 'boxing-ontology-0.1', pairs: [] })).toThrow(/no body points/);
  });
});

describe('the pairs it is given', () => {
  test('a second two-coach pair for one clip, or the same re-mark twice, is refused, not counted twice', () => {
    const twoCoaches = pair('two_coaches', start(), start());
    const again: AgreementPair = { ...twoCoaches, b: { ...twoCoaches.b, set: { ...twoCoaches.b.set, annotation_set_id: 'third', annotator_account_id: 'acct-c' } } };
    expect(() => buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [twoCoaches, again] })).toThrow(/more than one two_coaches pair for one clip/);

    const sameCoach = pair('same_coach_remarked', start(), start());
    expect(() => buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [sameCoach, sameCoach] })).toThrow(/more than one same_coach_remarked pair/);
  });

  test('a pair from another organization is refused, not pooled', () => {
    const p = pair('two_coaches', start(), start());
    const elsewhere: AgreementPair = {
      ...p,
      a: { ...p.a, set: { ...p.a.set, organization_id: 'org-other' } },
      b: { ...p.b, set: { ...p.b.set, organization_id: 'org-other' } },
    };
    expect(() => buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [elsewhere] })).toThrow(/another organization/);
  });

  test('a kind it does not know is refused, and its refusals are not a 403 or a 400', () => {
    const p = { ...pair('two_coaches', start(), start()), kind: 'three_coaches' } as unknown as AgreementPair;
    expect(() => buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [p] })).toThrow(/not a kind of pair/);
    try {
      buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [p] });
    } catch (error) {
      // jsonError reads these prefixes as the caller's fault; a bad pair is the server's.
      expect((error as Error).message).not.toMatch(/^(Unauthorized|Forbidden|Missing|Request body|Unsupported|PIN|Not found)/);
    }
  });
});

describe('what is measured, and what is not', () => {
  test('the error is the distance over the body size, neck to mid-hip, averaged over the two readings', () => {
    // A's body 400 px; B's mid-hip at 0.64, so B's body is 440 px; the mean is 420.
    const result = buildBodyPointAgreement({
      organizationId: ORG,
      ontologyVersion: V,
      minimumClips: 1,
      pairs: [pair('two_coaches', start(), start({ nose: [0.1, 0.142], mid_hip: [0.5, 0.64] }))],
    });
    expect(cell(result, 'two_coaches', 'start', 'nose').medianError).toBeCloseTo(42 / 420, 10);
    expect(cell(result, 'two_coaches', 'start', 'chin').medianError).toBe(0);
  });

  test('with the neck not placed, the body size is shoulder centre to mid-hip', () => {
    // Shoulder centre (0.5, 0.25) to mid-hip (0.5, 0.6): 350 px.
    const result = buildBodyPointAgreement({
      organizationId: ORG,
      ontologyVersion: V,
      minimumClips: 1,
      pairs: [pair('two_coaches', start({ neck: 'not_visible' }), start({ neck: 'not_visible', nose: [0.135, 0.1] }))],
    });
    expect(cell(result, 'two_coaches', 'start', 'nose').medianError).toBeCloseTo(35 / 350, 10);
    expect(cell(result, 'two_coaches', 'start', 'neck')).toMatchObject({ agreedNotVisible: 1, measured: 0 });
  });

  test('no body size on one reading, no frame size, or two frame sizes: not measured, never 0', () => {
    const cases: AgreementPair[] = [
      pair('two_coaches', start(), start({ neck: 'not_visible', left_shoulder: 'not_visible' })),
      pair('two_coaches', start(), start({}, { source_frame_width_px: null })),
      pair('two_coaches', start(), start({}, { source_frame_width_px: 1280, source_frame_height_px: 720 })),
      pair('two_coaches', start({ mid_hip: 'not_visible' }), start({ mid_hip: 'not_visible' })),
    ];
    for (const p of cases) {
      const result = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, minimumClips: 1, pairs: [p] });
      const nose = cell(result, 'two_coaches', 'start', 'nose');
      expect(nose).toMatchObject({ pointPairs: 1, measured: 0, notMeasured: 1, medianError: null, p90Error: null });
    }
  });

  test('placed against not visible is a visibility disagreement, and a point missing on a side is not measured', () => {
    const result = buildBodyPointAgreement({
      organizationId: ORG,
      ontologyVersion: V,
      minimumClips: 1,
      pairs: [pair('two_coaches', start({ left_glove: 'not_visible', chin: 'absent' }), start())],
    });
    expect(cell(result, 'two_coaches', 'start', 'left_glove')).toMatchObject({ visibilityDisagreements: 1, measured: 0, medianError: null });
    expect(cell(result, 'two_coaches', 'start', 'chin')).toMatchObject({ notMeasured: 1, measured: 0 });
  });

  test('a middle moment read as two kinds is "middle read differently", not a position error', () => {
    const result = buildBodyPointAgreement({
      organizationId: ORG,
      ontologyVersion: V,
      minimumClips: 1,
      pairs: [pair(
        'two_coaches',
        (id) => [moment(id, 'middle')],
        (id) => [moment(id, 'middle', { nose: [0.9, 0.9] }, { moment_kind: 'full_extension' })],
      )],
    });
    expect(result.kinds.two_coaches.middleReadDifferently).toBe(1);
    expect(result.kinds.two_coaches.cells.filter((row) => row.momentSlot === 'middle' && row.pointPairs > 0)).toStrictEqual([]);
  });

  test('a moment marked on one side only is counted, and nothing of it is compared', () => {
    const result = buildBodyPointAgreement({
      organizationId: ORG,
      ontologyVersion: V,
      minimumClips: 1,
      pairs: [pair('two_coaches', (id) => [moment(id, 'start'), moment(id, 'end')], start())],
    });
    expect(result.kinds.two_coaches.momentsOnOneSideOnly).toBe(1);
    expect(cell(result, 'two_coaches', 'end', 'nose').pointPairs).toBe(0);
    expect(cell(result, 'two_coaches', 'start', 'nose').pointPairs).toBe(1);
  });

  test('an event only one reading has is not matched and adds nothing', () => {
    const p = pair('two_coaches', start(), start());
    const unmatched: AgreementPair = { ...p, b: { ...p.b, events: [event(p.b.set.annotation_set_id, 'far', 'clip-1', 8_000)], moments: [moment('far', 'start')] } };
    const result = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, minimumClips: 1, pairs: [unmatched] });
    expect(result.kinds.two_coaches.matchedEvents).toBe(0);
    expect(result.kinds.two_coaches.cells.every((row) => row.pointPairs === 0)).toBe(true);
  });

  test('on a 1280 x 720 frame, a diagonal offset is the straight-line distance in pixels over the body size', () => {
    // Nose 0.03 x 1280 = 38.4 px across and 0.04 x 720 = 28.8 px down: 48 px.
    // Neck (0.5, 0.2) to mid-hip (0.5, 0.6): 0.4 x 720 = 288 px.
    const wide = { source_frame_width_px: 1280, source_frame_height_px: 720 };
    const result = buildBodyPointAgreement({
      organizationId: ORG,
      ontologyVersion: V,
      minimumClips: 1,
      pairs: [pair('two_coaches', start({}, wide), start({ nose: [0.13, 0.14] }, wide))],
    });
    expect(cell(result, 'two_coaches', 'start', 'nose').medianError).toBeCloseTo(48 / 288, 10);
  });

  test('the shoulder centre is the midpoint of both shoulders, in both directions', () => {
    // Left (0.4, 0.2), right (0.6, 0.3): centre (0.5, 0.25), 350 px above mid-hip.
    const shoulders = { neck: 'not_visible' as const, left_shoulder: [0.4, 0.2] as [number, number], right_shoulder: [0.6, 0.3] as [number, number] };
    const result = buildBodyPointAgreement({
      organizationId: ORG,
      ontologyVersion: V,
      minimumClips: 1,
      pairs: [pair('two_coaches', start(shoulders), start({ ...shoulders, nose: [0.135, 0.1] }))],
    });
    expect(cell(result, 'two_coaches', 'start', 'nose').medianError).toBeCloseTo(35 / 350, 10);
  });

  test('when one reading has no neck, both use the shoulders: one definition, not two averaged', () => {
    // A has a neck (400 px) and B does not; both use shoulder centre (350 px).
    const result = buildBodyPointAgreement({
      organizationId: ORG,
      ontologyVersion: V,
      minimumClips: 1,
      pairs: [pair('two_coaches', start(), start({ neck: 'not_visible', nose: [0.135, 0.1] }))],
    });
    expect(cell(result, 'two_coaches', 'start', 'nose').medianError).toBeCloseTo(35 / 350, 10);
  });

  test('a neck on the mid-hip gives no neck size, and the shoulders are used', () => {
    const result = buildBodyPointAgreement({
      organizationId: ORG,
      ontologyVersion: V,
      minimumClips: 1,
      pairs: [pair('two_coaches', start({ neck: [0.5, 0.6] }), start({ neck: [0.5, 0.6], nose: [0.135, 0.1] }))],
    });
    expect(cell(result, 'two_coaches', 'start', 'nose').medianError).toBeCloseTo(35 / 350, 10);
  });

  test('a body of no size, a frame of another height, or a negative frame: not measured, never 0', () => {
    const cases: AgreementPair[] = [
      pair('two_coaches', start({ neck: [0.5, 0.6], left_shoulder: 'not_visible' }), start({ neck: [0.5, 0.6], left_shoulder: 'not_visible' })),
      pair('two_coaches', start(), start({}, { source_frame_height_px: 720 })),
      pair('two_coaches', start({}, { source_frame_width_px: -1000 }), start({}, { source_frame_width_px: -1000 })),
    ];
    for (const p of cases) {
      const result = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, minimumClips: 1, pairs: [p] });
      expect(cell(result, 'two_coaches', 'start', 'nose')).toMatchObject({ pointPairs: 1, measured: 0, notMeasured: 1, medianError: null });
    }
  });

  test('not visible against placed is a visibility disagreement whichever reading says it', () => {
    const result = buildBodyPointAgreement({
      organizationId: ORG,
      ontologyVersion: V,
      minimumClips: 1,
      pairs: [pair('two_coaches', start({ left_glove: 'not_visible' }), start({ right_glove: 'not_visible' }))],
    });
    expect(cell(result, 'two_coaches', 'start', 'left_glove')).toMatchObject({ visibilityDisagreements: 1, notMeasured: 0 });
    expect(cell(result, 'two_coaches', 'start', 'right_glove')).toMatchObject({ visibilityDisagreements: 1, notMeasured: 0 });
  });

  test('two moments further apart than the policy\'s 100 ms are "marked at different times", not a position error', () => {
    const shifted = (startMs: number): AgreementPair => {
      const p = pair('two_coaches', start(), start({ nose: [0.9, 0.9] }));
      const eventB = event(p.b.set.annotation_set_id, 'clip-1-evt-b', 'clip-1', startMs);
      return { ...p, b: { ...p.b, events: [eventB], moments: [moment('clip-1-evt-b', 'start', { nose: [0.9, 0.9] }, { observation_ms: startMs })] } };
    };
    const apart = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, minimumClips: 1, pairs: [shifted(1_101)] });
    expect(apart.kinds.two_coaches).toMatchObject({ matchedEvents: 1, markedAtDifferentTimes: 1 });
    expect(cell(apart, 'two_coaches', 'start', 'nose').pointPairs).toBe(0);

    const within = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, minimumClips: 1, pairs: [shifted(1_100)] });
    expect(within.kinds.two_coaches.markedAtDifferentTimes).toBe(0);
    expect(cell(within, 'two_coaches', 'start', 'nose').measured).toBe(1);
  });

  test('every point looked at lands in exactly one count', () => {
    const result = buildBodyPointAgreement({
      organizationId: ORG,
      ontologyVersion: V,
      minimumClips: 1,
      pairs: [pair('two_coaches', start({ left_glove: 'not_visible', chin: 'absent', neck: 'not_visible' }), start({ neck: 'not_visible', right_knee: 'not_visible' }))],
    });
    for (const row of result.kinds.two_coaches.cells) {
      expect(row.measured + row.agreedNotVisible + row.visibilityDisagreements + row.notMeasured).toBe(row.pointPairs);
    }
  });
});

describe('what leaves', () => {
  const fiveClips = (offsets: number[]) => offsets.map((dx, index) =>
    pair('two_coaches', start(), start({ nose: [0.1 + dx, 0.1] }), `clip-${index}`));

  test('below five clips measured, counts only: no median and no 90th percentile', () => {
    const result = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: fiveClips([0.04, 0.08, 0.12, 0.16]) });
    expect(result.minimumClips).toBe(5);
    expect(cell(result, 'two_coaches', 'start', 'nose')).toMatchObject({ measured: 4, clipsMeasured: 4, medianError: null, p90Error: null });
  });

  test('five clips compared but one measured: the figure does not rest on one clip', () => {
    const pairs = fiveClips([0.04, 0.08, 0.12, 0.16, 0.2]).map((p, index) => (index === 0 ? p : {
      ...p,
      b: { ...p.b, moments: p.b.moments.map((m) => ({ ...m, source_frame_width_px: null })) },
    }));
    const result = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs });
    expect(result.kinds.two_coaches.clipsCompared).toBe(5);
    expect(cell(result, 'two_coaches', 'start', 'nose')).toMatchObject({ measured: 1, clipsMeasured: 1, notMeasured: 4, medianError: null, p90Error: null });
  });

  test('at five, the median and the nearest-rank 90th percentile', () => {
    const result = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: fiveClips([0.2, 0.04, 0.16, 0.08, 0.12]) });
    const nose = cell(result, 'two_coaches', 'start', 'nose');
    expect(nose.clipsMeasured).toBe(5);
    expect(nose.medianError).toBeCloseTo(0.3, 10);
    expect(nose.p90Error).toBeCloseTo(0.5, 10);
  });

  test('over twelve values the 90th percentile is the eleventh, not the largest', () => {
    const offsets = Array.from({ length: 12 }, (_, index) => 0.04 * (index + 1));
    const result = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: fiveClips(offsets) });
    const nose = cell(result, 'two_coaches', 'start', 'nose');
    // Errors 0.1, 0.2 ... 1.2: nearest rank ceil(0.9 x 12) = 11.
    expect(nose.p90Error).toBeCloseTo(1.1, 10);
    expect(nose.medianError).toBeCloseTo(0.65, 10);
  });

  test('an even count takes the mean of the two middle values', () => {
    const result = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, minimumClips: 1, pairs: fiveClips([0.04, 0.16, 0.08, 0.12]) });
    const nose = cell(result, 'two_coaches', 'start', 'nose');
    expect(nose.medianError).toBeCloseTo(0.25, 10);
    expect(nose.p90Error).toBeCloseTo(0.4, 10);
  });

  test('the clip count is of clips, not of pairs: two coaches re-marking one clip is one clip', () => {
    const one = pair('same_coach_remarked', start(), start());
    const other: AgreementPair = {
      ...one,
      a: { ...one.a, set: { ...one.a.set, annotation_set_id: 'x-a', annotator_account_id: 'acct-b' } },
      b: { ...one.b, set: { ...one.b.set, annotation_set_id: 'x-b', annotator_account_id: 'acct-b' } },
    };
    const result = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [one, other] });
    expect(result.kinds.same_coach_remarked).toMatchObject({ clipsCompared: 1, readingPairs: 2 });
  });

  test('each kind counts its own clips', () => {
    const result = buildBodyPointAgreement({
      organizationId: ORG,
      ontologyVersion: V,
      pairs: [pair('same_coach_remarked', start(), start()), pair('two_coaches', start(), start(), 'clip-2'), pair('two_coaches', start(), start(), 'clip-3')],
    });
    expect(result.kinds.same_coach_remarked.clipsCompared).toBe(1);
    expect(result.kinds.two_coaches.clipsCompared).toBe(2);
  });

  test('the moment tolerance used is the matching policy\'s, and travels with the figures', () => {
    const result = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [] });
    expect(result).toMatchObject({ matchingPolicyVersion: 'pilot-temporal-overlap-v1', momentToleranceMs: 100 });
  });

  test('nothing is keyed by annotator, set, event or clip', () => {
    const result = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, minimumClips: 1, pairs: fiveClips([0.04]) });
    const text = JSON.stringify(result);
    expect(text).not.toMatch(/acct-|clip-0|evt|annotator|annotation_set|event_id/);
  });

  test('a kind with no pairs still lists every point and slot, all zero, with no error figures', () => {
    const result = buildBodyPointAgreement({ organizationId: ORG, ontologyVersion: V, pairs: [] });
    expect(result.kinds.same_coach_remarked.cells).toHaveLength(POINTS.length * 3);
    expect(result.kinds.same_coach_remarked.cells.every((row) => row.pointPairs === 0 && row.medianError === null)).toBe(true);
  });
});

describe('only this read model asks the comparison for a same-annotator pair', () => {
  test('no other runtime file names the pairing', () => {
    const repoRoot = path.resolve(__dirname, '../../../../../..');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', '.next', '.git'].includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/.test(entry.name) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name)
          && fs.readFileSync(full, 'utf8').includes('same_annotator_repeat')) {
          offenders.push(path.relative(repoRoot, full).replaceAll('\\', '/'));
        }
      }
    };
    walk(path.join(repoRoot, 'apps', 'web'));
    walk(path.join(repoRoot, 'packages'));
    expect(offenders.sort()).toStrictEqual([
      'apps/web/src/server/pilot/calibration/bodyPointAgreement.ts',
      'apps/web/src/server/pilot/calibration/comparison.ts',
    ]);
  });
});

describe('only bodyPoints.ts feeds this read model', () => {
  test('no other runtime file imports it', () => {
    // The rows it measures come from the body-point tables, which only
    // bodyPoints.ts may read (bodyPoints.test.ts). Its one caller is that
    // module's loader, reached only through the body-points routes, so the
    // figures cannot be computed from rows read some other way.
    //
    // ANY STRING THAT ENDS IN THE MODULE'S NAME, not a list of import forms:
    // tsconfig maps `@/*` to both ./src/* and ./*, so `@/server/...` resolves
    // as well as `@/src/server/...`, and a path can be relative to any depth,
    // re-exported with `export *`, required, or imported dynamically from a
    // template literal. Each of those ends in the name inside quotes.
    const repoRoot = path.resolve(__dirname, '../../../../../..');
    const importsIt = /['"`](?:[^'"`\n]*\/)?bodyPointAgreement(?:\.[cm]?[jt]sx?)?['"`]/;
    const importers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', '.next', '.git'].includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/.test(entry.name) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name)
          && importsIt.test(fs.readFileSync(full, 'utf8'))) {
          importers.push(path.relative(repoRoot, full).replaceAll('\\', '/'));
        }
      }
    };
    walk(path.join(repoRoot, 'apps', 'web'));
    walk(path.join(repoRoot, 'packages'));
    expect(importers.sort()).toStrictEqual(['apps/web/src/server/pilot/calibration/bodyPoints.ts']);
  });

  test('bodyPoints.ts takes from it and passes none of it on', () => {
    // A re-export would hand the measuring to every importer of bodyPoints.ts
    // without this module's name appearing in their files.
    const text = fs.readFileSync(path.join(__dirname, 'bodyPoints.ts'), 'utf8');
    expect(text).not.toMatch(/export\s*\*\s*from/);
    expect(text).not.toMatch(/export\s+(?:type\s+)?\{[^}]*\}\s*from\s*['"`][^'"`]*bodyPointAgreement/);
    const taken = [...text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]\.\/bodyPointAgreement['"]/g)]
      .flatMap((match) => match[1].split(','))
      .map((name) => name.replace(/^\s*type\s+/, '').split(/\s+as\s+/).pop()!.trim())
      .filter(Boolean);
    expect(taken).toContain('buildBodyPointAgreement');
    const passedOn = [...text.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)]
      .flatMap((match) => match[1].split(','))
      .map((name) => name.replace(/^\s*type\s+/, '').split(/\s+as\s+/)[0].trim());
    for (const name of taken) {
      expect(passedOn).not.toContain(name);
      expect(text).not.toMatch(new RegExp(`export\\s+(?:const|let|var)\\s+\\w+\\s*(?::[^=]*)?=\\s*${name}\\b`));
    }
  });
});
