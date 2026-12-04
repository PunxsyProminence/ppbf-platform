import type { AnnotationEventRow, AnnotationSetRow } from './annotations';
import {
  compareAnnotationSets,
  PILOT_MATCHING_POLICY_IN_USE,
  type EventMatchingPolicy,
} from './comparison';
import {
  BODY_POINT_ONTOLOGY_VERSIONS,
  BODY_POINTS_BY_VERSION,
  MOMENT_SLOTS,
  isInVocabulary,
  type BodyPoint,
  type MomentSlot,
} from './ontology';
import { CALIBRATION_MINIMUM_COMPARISONS } from './qaReadModel';

// HOW WELL BODY-POINT MARKS AGREE -- a derived read model over submitted
// readings, computed on read and stored nowhere (lane PUNCH-1, item 5; plan
// #2390, GO'd by App Overwatch, comment 7397016946).
//
// PURE. No SQL, no clock. The rows come in through bodyPoints.ts's loader
// (only that module names the body-point tables, bodyPoints.test.ts), and
// this file's input types are its own, never bodyPoints.ts's.
//
// TWO KINDS OF PAIR, NEVER POOLED (PUNCH-0 s4.2):
//   * two_coaches         -- first passes of two annotators on one clip;
//   * same_coach_remarked -- one annotator's first pass against their own
//                            later pass (the blind re-mark, item 3).
// Events are matched by the comparison in use (policy v1), and for the same
// coach through its same-annotator pairing, which nothing else passes.
//
// WHAT IS COMPARED. For each matched event, the moments of one slot (start,
// middle, end). A middle moment read as two different kinds (contact against
// full extension) is "middle read differently" and its points are not
// compared: that is a disagreement about WHEN, not WHERE. For each point:
//   * placed against not visible -> a visibility disagreement;
//   * both not visible           -> agreed not visible;
//   * both placed                -> an error, measured as the distance between
//     the two marks in the frame's pixels, divided by the body's size at that
//     moment: neck to mid-hip, or shoulder centre to mid-hip when the neck is
//     not placed (PUNCH-0 s4.1 stage 3, TS-W8). The size is each reading's
//     own, and the two are averaged so the figure does not depend on which
//     reading is called A;
//   * anything else              -> not measured: a point missing on a side,
//     no frame size or two different frame sizes, or no body size on a side.
//     Never 0.
//
// WHAT LEAVES. Per point and moment slot, per kind: counts, and the median and
// 90th-percentile error. Below CALIBRATION_MINIMUM_COMPARISONS compared clips
// of a kind, the error figures are null and only counts leave (OD-2026-10-02-006).
// Nothing is keyed by annotator, set, event or boxer: it measures the
// labelling, not a coach and not an athlete.

export interface AgreementPoint {
  readonly point_code: string;
  readonly state: string;
  readonly x_norm: number | null;
  readonly y_norm: number | null;
}

export interface AgreementMoment {
  readonly event_id: string;
  readonly moment_slot: string;
  readonly moment_kind: string;
  readonly source_frame_width_px: number | null;
  readonly source_frame_height_px: number | null;
  readonly points: readonly AgreementPoint[];
}

/** One submitted reading: its set, its events and its marked moments. */
export interface AgreementReading {
  readonly set: AnnotationSetRow;
  readonly events: readonly AnnotationEventRow[];
  readonly moments: readonly AgreementMoment[];
}

export const BODY_POINT_PAIR_KINDS = ['same_coach_remarked', 'two_coaches'] as const;
export type BodyPointPairKind = (typeof BODY_POINT_PAIR_KINDS)[number];

export interface AgreementPair {
  readonly kind: BodyPointPairKind;
  readonly a: AgreementReading;
  readonly b: AgreementReading;
}

export interface BodyPointAgreementCell {
  momentSlot: MomentSlot;
  pointCode: BodyPoint;
  /** Every point looked at: measured + agreedNotVisible + visibilityDisagreements + notMeasured. */
  pointPairs: number;
  measured: number;
  agreedNotVisible: number;
  visibilityDisagreements: number;
  notMeasured: number;
  /** As a fraction of body size. Null below the minimum, or with nothing measured. */
  medianError: number | null;
  p90Error: number | null;
}

export interface BodyPointAgreementForKind {
  kind: BodyPointPairKind;
  clipsCompared: number;
  readingPairs: number;
  matchedEvents: number;
  middleReadDifferently: number;
  /** A moment one reading marked on a matched event and the other did not. */
  momentsOnOneSideOnly: number;
  /** False below the minimum: the error figures are then null. */
  errorsShown: boolean;
  cells: BodyPointAgreementCell[];
}

export interface BodyPointAgreement {
  ontologyVersion: string;
  minimumClips: number;
  matchingPolicyVersion: string;
  kinds: Record<BodyPointPairKind, BodyPointAgreementForKind>;
}

interface Pixel {
  x: number;
  y: number;
}

function placedAt(moment: AgreementMoment, code: string, width: number, height: number): Pixel | null {
  const point = moment.points.find((row) => row.point_code === code);
  if (!point || point.state !== 'placed' || point.x_norm === null || point.y_norm === null) return null;
  return { x: point.x_norm * width, y: point.y_norm * height };
}

function distance(p: Pixel, q: Pixel): number {
  return Math.hypot(p.x - q.x, p.y - q.y);
}

/** Neck to mid-hip; shoulder centre to mid-hip when the neck is not placed. Null when neither can be measured. */
function bodySize(moment: AgreementMoment, width: number, height: number): number | null {
  const midHip = placedAt(moment, 'mid_hip', width, height);
  if (!midHip) return null;
  const neck = placedAt(moment, 'neck', width, height);
  if (neck) {
    const size = distance(neck, midHip);
    return size > 0 ? size : null;
  }
  const left = placedAt(moment, 'left_shoulder', width, height);
  const right = placedAt(moment, 'right_shoulder', width, height);
  if (!left || !right) return null;
  const size = distance({ x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 }, midHip);
  return size > 0 ? size : null;
}

/** The frame both readings were marked on, or null when either is missing or they differ. */
function sharedFrame(a: AgreementMoment, b: AgreementMoment): { width: number; height: number } | null {
  const { source_frame_width_px: width, source_frame_height_px: height } = a;
  if (!width || !height || width < 1 || height < 1) return null;
  if (b.source_frame_width_px !== width || b.source_frame_height_px !== height) return null;
  return { width, height };
}

function median(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Nearest rank: the smallest value at or above 90% of the sorted values. */
function percentile90(sorted: readonly number[]): number {
  return sorted[Math.ceil(0.9 * sorted.length) - 1];
}

function checkPair(pair: AgreementPair, ontologyVersion: string): void {
  const { set: a } = pair.a;
  const { set: b } = pair.b;
  if (a.ontology_version !== ontologyVersion || b.ontology_version !== ontologyVersion) {
    throw new Error(`Forbidden: a reading in this pair is not stamped ${ontologyVersion}`);
  }
  const passesFit = pair.kind === 'two_coaches'
    ? a.pass_number === 1 && b.pass_number === 1
    : a.pass_number === 1 && b.pass_number > 1;
  if (!passesFit) {
    throw new Error(`Forbidden: the passes in this pair do not fit a ${pair.kind} pair`);
  }
}

export function buildBodyPointAgreement(input: {
  ontologyVersion: string;
  pairs: readonly AgreementPair[];
  minimumClips?: number;
  policy?: EventMatchingPolicy;
}): BodyPointAgreement {
  const { ontologyVersion, pairs } = input;
  if (!isInVocabulary(BODY_POINT_ONTOLOGY_VERSIONS, ontologyVersion)) {
    throw new Error(`Forbidden: ${ontologyVersion} has no body points to compare`);
  }
  const minimumClips = input.minimumClips ?? CALIBRATION_MINIMUM_COMPARISONS;
  const policy = input.policy ?? PILOT_MATCHING_POLICY_IN_USE;
  const pointList = BODY_POINTS_BY_VERSION[ontologyVersion];

  const kinds = {} as Record<BodyPointPairKind, BodyPointAgreementForKind>;
  for (const kind of BODY_POINT_PAIR_KINDS) {
    const ofKind = pairs.filter((pair) => pair.kind === kind);
    const errors = new Map<string, number[]>();
    const cells = new Map<string, BodyPointAgreementCell>();
    for (const momentSlot of MOMENT_SLOTS) {
      for (const pointCode of pointList) {
        const key = `${momentSlot}|${pointCode}`;
        errors.set(key, []);
        cells.set(key, {
          momentSlot,
          pointCode,
          pointPairs: 0,
          measured: 0,
          agreedNotVisible: 0,
          visibilityDisagreements: 0,
          notMeasured: 0,
          medianError: null,
          p90Error: null,
        });
      }
    }
    let matchedEvents = 0;
    let middleReadDifferently = 0;
    let momentsOnOneSideOnly = 0;

    for (const pair of ofKind) {
      checkPair(pair, ontologyVersion);
      const comparison = compareAnnotationSets(
        pair.a.set,
        pair.a.events,
        pair.b.set,
        pair.b.events,
        policy,
        kind === 'same_coach_remarked' ? 'same_annotator_repeat' : 'two_annotators',
      );
      for (const pairing of comparison.pairings) {
        if (pairing.outcome !== 'MATCHED' || !pairing.eventA || !pairing.eventB) continue;
        matchedEvents += 1;
        for (const momentSlot of MOMENT_SLOTS) {
          const momentA = pair.a.moments.find(
            (moment) => moment.event_id === pairing.eventA!.event_id && moment.moment_slot === momentSlot,
          );
          const momentB = pair.b.moments.find(
            (moment) => moment.event_id === pairing.eventB!.event_id && moment.moment_slot === momentSlot,
          );
          if (!momentA && !momentB) continue;
          if (!momentA || !momentB) {
            momentsOnOneSideOnly += 1;
            continue;
          }
          if (momentA.moment_kind !== momentB.moment_kind) {
            middleReadDifferently += 1;
            continue;
          }
          const frame = sharedFrame(momentA, momentB);
          const sizeA = frame ? bodySize(momentA, frame.width, frame.height) : null;
          const sizeB = frame ? bodySize(momentB, frame.width, frame.height) : null;
          for (const pointCode of pointList) {
            const key = `${momentSlot}|${pointCode}`;
            const cell = cells.get(key)!;
            cell.pointPairs += 1;
            const pointA = momentA.points.find((row) => row.point_code === pointCode);
            const pointB = momentB.points.find((row) => row.point_code === pointCode);
            const stateA = pointA?.state;
            const stateB = pointB?.state;
            if (stateA === 'not_visible' && stateB === 'not_visible') {
              cell.agreedNotVisible += 1;
            } else if (
              (stateA === 'placed' && stateB === 'not_visible')
              || (stateA === 'not_visible' && stateB === 'placed')
            ) {
              cell.visibilityDisagreements += 1;
            } else if (stateA === 'placed' && stateB === 'placed' && frame && sizeA !== null && sizeB !== null) {
              const at = placedAt(momentA, pointCode, frame.width, frame.height);
              const bt = placedAt(momentB, pointCode, frame.width, frame.height);
              if (at && bt) {
                cell.measured += 1;
                errors.get(key)!.push(distance(at, bt) / ((sizeA + sizeB) / 2));
              } else {
                cell.notMeasured += 1;
              }
            } else {
              cell.notMeasured += 1;
            }
          }
        }
      }
    }

    const clipsCompared = new Set(ofKind.map((pair) => pair.a.set.calibration_clip_id)).size;
    const errorsShown = clipsCompared >= minimumClips;
    for (const [key, cell] of cells) {
      const sorted = [...errors.get(key)!].sort((x, y) => x - y);
      if (errorsShown && sorted.length > 0) {
        cell.medianError = median(sorted);
        cell.p90Error = percentile90(sorted);
      }
    }
    kinds[kind] = {
      kind,
      clipsCompared,
      readingPairs: ofKind.length,
      matchedEvents,
      middleReadDifferently,
      momentsOnOneSideOnly,
      errorsShown,
      cells: [...cells.values()],
    };
  }

  return {
    ontologyVersion,
    minimumClips,
    matchingPolicyVersion: policy.policyVersion,
    kinds,
  };
}
