/**
 * Whose readings count in a lesson: the tier engine's calibration rule, for the
 * lesson path (ALGO-BEHAVIOUR-DIRECTION, issue #3005 comment 8094867581;
 * SHADOW_INTEGRATION_AUDIT_2026-12-24.md, SIA-22). Pure. Nothing calls it yet:
 * the lesson evaluator item wires it.
 *
 * THE RULE IS tiers.ts's ("NOT UNTIL CALIBRATED" there), reading by reading: a
 * person's reading counts only when it names a coach in a pair that has met the
 * calibration bar on this behaviour, and coaches who coded one attempt together
 * count on it only when every pair of them has. Attempts where the rulings
 * collide are HELD on the tier engine's own condition (its "HELD WHERE THE
 * RULINGS COLLIDE"). The tier engine's block is not shared, because the ladder
 * writer fingerprints that file (knowledgeLadderWriter.ts
 * PATTERN_ENGINE_FINGERPRINTS); lessonCalibration.test.ts holds this function
 * equal to what the tier engine answers. (Readings of another behaviour are left
 * out before admission here, so one that reuses an id cannot displace a real one.)
 *
 * What differs is the phases of the ongoing double-coding share: baseline and
 * treatment, split at the intervention's start (lessonCalibrationPhases), with
 * each session placed by the PRE-admission readings, as reliability.ts asks of
 * the lesson path. Until a pair has coded in both, or when the start is after
 * asOf, nothing counts. A reading from before the baseline has no verdict: the
 * share was not judged there, as the tier engine drops readings before its window.
 *
 * A VERDICT PER READING, NOT A SHORTER LIST. Do not drop the readings that do
 * not count before calling evaluateValidatedAthleteLesson. It reads every
 * visible reading to find a session or attempt on both sides of the start (D25),
 * a split id, a revision, and a fault that came back; without an uncalibrated
 * coach's reading it would miss those and clear a lesson it should block. The
 * evaluator item must apply the verdicts inside the engine, after those checks:
 * only a `counting` reading adds to transfer, retention or either single-case
 * series; every reading can still block; a held attempt that is not already out
 * for straddling blocks the lesson, as it withholds every tier.
 */

import type { ObserverCalibrationBar } from '../learningPolicies';
import { episodeKeyOf } from './episodes';
import { admitObservations } from './evidence';
import {
  applyOngoingDoubleCoding,
  assessPairCalibration,
  lessonCalibrationPhases,
  pairKey,
  type PairCalibration,
} from './inference/reliability';
import type { BehaviourObservation } from './types';

/** `not_a_person`: film or a model alone, which never counts here and is not the coach's to calibrate. */
export type LessonReadingVerdict = 'counting' | 'unverified' | 'not_a_person';

export interface HeldLessonAttempt {
  readonly attemptKey: string;
  readonly observationIds: readonly string[];
}

export interface LessonCalibration {
  /**
   * One verdict for each ADMITTED reading of this athlete since the baseline
   * began, by observation id. A reading that is not here (another scope,
   * superseded, a failed capture, before the baseline, after asOf) does not
   * count. A verdict is the admitted copy's: the engine still refuses a second
   * record with the same id, and an id on both sides of the start.
   */
  readonly verdicts: ReadonlyMap<string, LessonReadingVerdict>;
  /** Attempts where the rulings collide. A reading of one still has its own verdict. */
  readonly held: readonly HeldLessonAttempt[];
  /** False when the gym has no ratified calibration bar: no coach is calibrated, so nothing counts. */
  readonly calibrationBarInForce: boolean;
  /** Each pair's standing, with `ongoing` saying why a pair is not current. */
  readonly pairCalibrations: readonly PairCalibration[];
}

export interface AssessLessonCalibrationInput {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly behaviourKey: string;
  /** This athlete's readings of the behaviour from both sides of the start, as read: NOT yet admitted. */
  readonly observations: readonly BehaviourObservation[];
  /** The gym's readings of this behaviour, every athlete's, as read: NOT yet admitted. They judge the coach pairs. */
  readonly calibrationReadings: readonly BehaviourObservation[];
  /** The gym's ratified calibration bar, or null when none is in force. */
  readonly calibration: Pick<ObserverCalibrationBar,
  'minimumAgreement' | 'minimumKappa' | 'minimumPairedJudgments' | 'ongoingDoubleCodedShare' | 'ongoingDoubleCodedScope'> | null;
  /** Where the baseline phase begins, an ISO instant: the look's own `baselineFrom` (SHADOW_LESSON_CONVERTER_DESIGN.md, 8a). */
  readonly baselineFrom: string;
  /** The intervention's actual start, an ISO instant. */
  readonly interventionStart: string;
  readonly asOf: string;
}

function calibratedPairs(input: AssessLessonCalibrationInput): ReadonlyMap<string, PairCalibration> {
  const { calibration, organizationId, behaviourKey, asOf } = input;
  if (!calibration) return new Map();
  // applyOngoingDoubleCoding checks no scope of its own on the placing readings.
  const inGym = input.calibrationReadings.filter(
    (reading) => reading.organizationId === organizationId && reading.behaviourKey === behaviourKey,
  );
  const admitted = [...new Set(inGym.map((reading) => reading.athleteId))].sort().flatMap((athleteId) => (
    admitObservations({ organizationId, athleteId, behaviourKey }, inGym.filter((reading) => reading.athleteId === athleteId), asOf).admitted
  ));
  return applyOngoingDoubleCoding(
    assessPairCalibration(admitted, calibration),
    admitted,
    // Not begun by asOf: a phase that has not started is skipped, so the baseline alone would do. Null abstains.
    Date.parse(input.interventionStart) > Date.parse(asOf) ? null : lessonCalibrationPhases(input.baselineFrom, input.interventionStart),
    calibration,
    asOf,
    inGym,
  );
}

export function assessLessonCalibration(input: AssessLessonCalibrationInput): LessonCalibration {
  if (!Number.isFinite(Date.parse(input.asOf))) throw new TypeError('assessLessonCalibration requires a valid asOf timestamp.');
  const pairs = calibratedPairs(input);
  const calibratedCoaches = new Set([...pairs.values()].filter((pair) => pair.calibrated).flatMap((pair) => pair.observers));
  const isPerson = (reading: BehaviourObservation) => reading.interpretation === 'human_observed';
  const isCalibratedCoach = (reading: BehaviourObservation) => isPerson(reading)
    && typeof reading.observerAccountId === 'string' && calibratedCoaches.has(reading.observerAccountId);
  const coachesOf = (readings: readonly BehaviourObservation[]) => [...new Set(
    readings.filter(isPerson).map((reading) => reading.observerAccountId).filter((coach): coach is string => Boolean(coach)),
  )];
  const allPairsCalibrated = (coaches: readonly string[]) => coaches.every((first, index) => (
    coaches.slice(index + 1).every((second) => pairs.get(pairKey(first, second))?.calibrated === true)
  ));

  // Each side of the start is admitted on its own, as lessons.ts does: a reading on one side never replaces one on the other.
  const scope = { organizationId: input.organizationId, athleteId: input.athleteId, behaviourKey: input.behaviourKey };
  const startMs = Date.parse(input.interventionStart);
  const baselineMs = Date.parse(input.baselineFrom);
  const afterStart = (reading: BehaviourObservation) => Date.parse(reading.observedAt) >= startMs;
  const admitted = [input.observations.filter((reading) => !afterStart(reading)), input.observations.filter(afterStart)]
    .flatMap((side) => admitObservations(scope, side, input.asOf).admitted)
    .filter((reading) => Date.parse(reading.observedAt) >= baselineMs);
  const attempts = new Map<string, BehaviourObservation[]>();
  for (const reading of admitted) {
    const key = episodeKeyOf(reading);
    attempts.set(key, [...(attempts.get(key) ?? []), reading]);
  }

  const verdicts = new Map<string, LessonReadingVerdict>();
  const held: HeldLessonAttempt[] = [];
  for (const [attemptKey, readings] of attempts) {
    const coaches = coachesOf(readings);
    const together = allPairsCalibrated(coaches);
    for (const reading of readings) {
      verdicts.set(reading.observationId, !isPerson(reading) ? 'not_a_person'
        : together && isCalibratedCoach(reading) ? 'counting' : 'unverified');
    }
    // Held: the calibrated coaches' readings would count on their own, and a
    // reading that counts for nothing would change that.
    const calibrated = readings.filter(isCalibratedCoach);
    const wouldCount = calibrated.length > 0 && allPairsCalibrated(coachesOf(calibrated))
      && calibrated.every((reading) => reading.polarity === calibrated[0].polarity);
    if (wouldCount && (
      coaches.some((coach) => !calibratedCoaches.has(coach))
      || readings.some((other) => !isCalibratedCoach(other) && other.polarity !== calibrated[0].polarity)
    )) {
      held.push(Object.freeze({ attemptKey, observationIds: Object.freeze(readings.map((reading) => reading.observationId).sort()) }));
    }
  }

  return Object.freeze({
    verdicts,
    held: Object.freeze(held),
    calibrationBarInForce: Boolean(input.calibration),
    pairCalibrations: Object.freeze([...pairs.values()]),
  });
}
