/**
 * Raw facts around a piece of work, second part (ALGO-IMPROVE slice 7,
 * docs/current/SHADOW_IMPROVE_DESIGN.md section 3.1). PR 2a: the tier change,
 * with the behaviour's direction. Pure: rows in, facts out. No query and no
 * clock; improvementOtherRawFacts.ts reads the rows and calls it.
 *
 * WHAT IT GIVES (App Overwatch 8227183934 on #3005, items 4, 5, 6 and 9)
 *   One athlete's stored standing on one behaviour before a piece of work and
 *   after it, as two dated saves of pilot.knowledge_ladder_snapshots, and what
 *   changed between them.
 *   - A SAVE IS A DATED FACT, NOT PROOF OF WHEN A TIER CHANGED. An unchanged
 *     standing writes nothing (knowledgeLadderWriter.ts), and a missed nightly
 *     save writes nothing either, so the store cannot tell them apart.
 *   - BEFORE is the save current at the start: the latest save whose evidence
 *     cutoff is at or before the end of the gym day before the first delivered
 *     session. It shows the standing at the start only when its cutoff IS that
 *     review point (lastClosedReviewPoint). An older one is given with its
 *     cutoff and save date beside START_NOT_SAVED, and nothing is stated. A
 *     replaced save is read too: it may be the one that was current then.
 *   - START_DISAGREES (App Overwatch 8244012085 on #3218, R3218-02): every save
 *     cut off at the start is made during the day after it, which can be the
 *     work's first, and the saves hold no session time. So when two saves cut
 *     off at the start differ on any tier's `met`, the store cannot show which
 *     stood when the work began: the latest is given beside START_DISAGREES,
 *     and nothing is stated. The older would turn reports entered late about
 *     earlier rounds into a change by the work; the newer may not have been
 *     current at the start (both may be made before the first session). When
 *     they agree, the latest is used.
 *   - AFTER is the latest save whose cutoff is at or after the end of the last
 *     delivered session day.
 *   - "Latest" is the greatest cutoff, then the greatest ladder_sequence (the
 *     later of two writes). Only saves made by `asOf` are read (and so cut off
 *     by it).
 *     A save cut off during the work is on neither side. Times are read to the
 *     millisecond, so a save made within `asOf`'s own millisecond is read.
 *   - A CHANGE is a tier whose `met` differs between the two saves: `reached`
 *     or `lost`, on the wanted side (an `increase` tier reached, a `decrease`
 *     one lost) or the other. Neither side is called improvement. No change is
 *     "the same standing", which is a fact too. A move is between two dated
 *     saves: it does not say the work caused it, or that the new reports are
 *     about rounds after the work.
 *   - A LOSS IS PUT DOWN TO MISSES ONLY WHEN NOTHING ELSE IN THE SAVES CAN
 *     EXPLAIN IT (item 6): its one shortfall after is `lapsed`; nothing is
 *     withheld or held; at least one report is newly admitted (it may be about
 *     a new chance, or confirm an old one); no admitted report has gone; no
 *     report has moved into or out of the disputed, uncounted, held or
 *     unverified lists (a report leaves the unverified list when its coach
 *     pair is calibrated, from other athletes' reports the save does not keep,
 *     and an old miss can then count); and the pattern bar, calibration bar
 *     and engine are the same. Else the tier is `no_longer_met`, beside what
 *     the saves show.
 *   - AGING IS NOT VISIBLE HERE. A report that only aged stays admitted (the
 *     engine's currency filter runs after admission, tiers.ts), and no report
 *     time is stored, so a tier lost to old evidence is `no_longer_met` with
 *     its shortfalls, never named as aged.
 *   - EQUAL REPORT TIMES (R3218-01, App Overwatch 8244012085). Up to tiers@4
 *     the engine ordered chances with one identical time by report id, so a
 *     second coach's report on an old chance could reorder old chances into
 *     trailing misses with nothing else changed, and the saves keep no times:
 *     two saves made by tiers@4 can still show that. Since tiers@5
 *     (ALGO-TIER-TIES, #3226) the order is settled: chances at one instant go
 *     by their attempt's key, and the latest misses are counted an instant at
 *     a time. A save names its engine, and a change of engine between the two
 *     saves is never put down to misses (algorithmChanged).
 *
 * THE TIER'S OWN FACTS ARE THE STORED ONES: the tier, each tier's met flag and
 * shortfall codes, the withheld codes, the flags and the listed report ids,
 * the bars and the engine. The ladder stores no counts, so none is returned.
 *
 * REFUSED BY NAME, THE WHOLE ANSWER (item 9): a row of another gym, athlete or
 * behaviour; a lesson row; a save that cannot be read (its evaluation fails
 * assertLadderEvaluation, its tier is not the highest its standings meet, or
 * it is a row the table cannot hold: a tier with no calibration bar or no
 * admitted report, an engine version with a space, or a cutoff after the
 * save's own time);
 * two rows with one id or one sequence; an unreadable direction or session
 * day. A subject or `asOf` that cannot be read throws.
 */

import { addGymDays, parseInstantAsGymTime } from '../../lib/gymTime';
import { daysBefore, gymDayOf, isDay } from './gapOutcome';
import {
  assertLadderEvaluation,
  KnowledgeLadderRefusal,
  type LadderEvaluation,
  type LadderSnapshotRow,
  lastClosedReviewPoint,
} from './knowledgeLadderWriter';
import { PATTERN_TIERS, type PatternTier } from './learningPolicies';
import type { ImprovementDirection } from './patterns/inference/singleCase';

/**
 * One row of pilot.knowledge_ladder_snapshots: the writer's columns, and the three the database sets. `evidenceCutoff`
 * and `createdAt` are ISO text with a zone (`T`, then `Z` or `+HH:MM`). node-postgres gives a timestamptz as a Date, which
 * the loader writes as text (toISOString, or to_char as the writer's clock read does); Postgres's own text form is refused.
 */
export type StoredPatternSave = Pick<LadderSnapshotRow,
  | 'organizationId' | 'athleteId' | 'behaviourKey' | 'policyKind' | 'policyId' | 'policyVersion' | 'calibrationPolicyId'
  | 'calibrationPolicyVersion' | 'evidenceCutoff' | 'algorithmVersion' | 'admittedObservationIds' | 'tier' | 'evaluation'> & {
  readonly snapshotId: string;
  /** created_at: when it was saved, an instant with a zone. */
  readonly createdAt: string;
  /** ladder_sequence, the order of writing: a bigint, as node-postgres returns it, as text. */
  readonly ladderSequence: string;
};

/** pilot.behaviour_keys: the behaviour and its stored direction. */
export interface BehaviourDirection {
  readonly organizationId: string;
  readonly behaviourKey: string;
  readonly improvementDirection: string | null;
}

/**
 * The work: its delivered session days (interventionExecutions.ts executionDeliveryFacts), with whose they are and the
 * behaviour it was for. An execution row stores no behaviour key, so the caller names the one the work's target is.
 */
export interface WorkSessionDays {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly behaviourKey: string;
  readonly sessionDays: readonly string[];
}

export const TIER_REFUSALS = [
  'OTHER_GYM',
  'OTHER_ATHLETE',
  'OTHER_BEHAVIOUR',
  /** A lesson row (athlete_lesson): only pattern saves hold a tier. */
  'NOT_A_PATTERN_SAVE',
  /** A save whose fields cannot be read, whose evaluation is not the stored shape, or whose tier is not the highest its standings meet. */
  'UNREADABLE_SAVE',
  /** Two rows with one snapshot id or one ladder_sequence. */
  'DUPLICATE_SAVE',
  /** A stored direction other than `increase`, `decrease` or none. */
  'UNREADABLE_DIRECTION',
  /** A delivered session day that is not a calendar day. */
  'UNREADABLE_SESSION_DAY',
] as const;
export type TierRefusalReason = (typeof TIER_REFUSALS)[number];
export interface TierRefusal {
  readonly input: 'save' | 'behaviour' | 'work';
  readonly snapshotId: string | null;
  readonly reason: TierRefusalReason;
}

export const TIER_MOVE_REASONS = [
  /** The behaviour has no stored direction: nothing is said (3.1). */
  'NO_DIRECTION',
  /** The work has no delivered session day, so it has no before and after. */
  'NO_SESSION_DAYS',
  /** No save of this standing at all by asOf. Its own answer, never "no change". */
  'NO_STORED_TIER',
  'NO_SAVE_BEFORE_WORK',
  /** The save before was cut off earlier than the end of the gym day before the first session, so the standing at the start is not stored. */
  'START_NOT_SAVED',
  /** Saves cut off at the start differ on a tier, so which stood when the work began is not stored (R3218-02). */
  'START_DISAGREES',
  'NO_SAVE_SINCE_WORK',
] as const;
export type TierMoveReason = (typeof TIER_MOVE_REASONS)[number];

/** A save as it is stored: its dates, tier, evaluation, bars and engine. No count. */
export interface SaveFacts {
  readonly snapshotId: string;
  readonly evidenceCutoff: string;
  readonly savedAt: string;
  readonly tier: PatternTier | null;
  readonly evaluation: LadderEvaluation;
  readonly patternBar: { readonly policyId: string; readonly policyVersion: number };
  readonly calibrationBar: { readonly policyId: string; readonly policyVersion: number } | null;
  readonly algorithmVersion: string;
}

/** What differs between the two saves, besides the tiers. Each list is report ids, sorted. */
export interface SaveDifference {
  /** Admitted before, not after: a report revised, replaced, de-identified or no longer this athlete's. A report that only aged stays. */
  readonly reportsLeft: readonly string[];
  /** Admitted after, not before. */
  readonly reportsJoined: readonly string[];
  /** In that list after, not before. A coach pair that stopped counting moves reports to the unverified list. */
  readonly newlyDisputed: readonly string[];
  readonly newlyUncountedDissent: readonly string[];
  readonly newlyHeldForRulingConflict: readonly string[];
  readonly newlyUnverified: readonly string[];
  /** In that list before, not after: a pair calibrated since, a dispute settled, or a report aged out of the engine's count. */
  readonly noLongerDisputed: readonly string[];
  readonly noLongerUncountedDissent: readonly string[];
  readonly noLongerHeldForRulingConflict: readonly string[];
  readonly noLongerUnverified: readonly string[];
  readonly patternBarChanged: boolean;
  readonly calibrationBarChanged: boolean;
  readonly algorithmChanged: boolean;
}

export interface TierChange {
  readonly tier: PatternTier;
  readonly change: 'reached' | 'lost';
  readonly side: 'wanted' | 'other';
  /** A loss only; null for a tier reached. */
  readonly lostBecause: 'latest_chances_misses' | 'no_longer_met' | null;
}

export type TierMoveResult =
  | { readonly state: 'refused'; readonly refusals: readonly TierRefusal[] }
  | {
    readonly state: 'not_stated';
    readonly reasons: readonly TierMoveReason[];
    readonly before: SaveFacts | null;
    readonly after: SaveFacts | null;
  }
  | {
    readonly state: 'stated';
    readonly direction: ImprovementDirection;
    readonly before: SaveFacts;
    readonly after: SaveFacts;
    /** In tier order; empty when every tier's met is the same in both saves. */
    readonly changes: readonly TierChange[];
    readonly difference: SaveDifference;
  };

interface ReadSave {
  readonly facts: SaveFacts;
  readonly admitted: readonly string[];
  readonly cutoffMs: number;
  readonly savedMs: number;
  readonly sequence: bigint;
}

const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const version = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;
/** An instant with a zone, in milliseconds (a stored cutoff runs to .999999, which reads as its millisecond), else null. */
const instantMs = (value: unknown): number | null => (
  typeof value === 'string' && !isDay(value) && gymDayOf(value) !== null ? Date.parse(value) : null);
const sorted = (ids: readonly string[]): readonly string[] => Object.freeze([...ids].sort());
const minus = (left: readonly string[], right: readonly string[]): readonly string[] => sorted(left.filter((id) => !right.includes(id)));

/** The end (last millisecond, gym clock) of a gym day, as the writer stores it as a review point; null for a day it has none. */
function endOfDay(day: string): number | null {
  const noon = parseInstantAsGymTime(`${day}T12:00:00`);
  const point = noon ? lastClosedReviewPoint(addGymDays(noon, 1)) : null;
  return point && point.reviewDate === day ? Date.parse(point.asOf) : null;
}

/** The highest tier the standings meet, as tiers.ts sets `tier`. */
const highestMet = (evaluation: LadderEvaluation): PatternTier | null => (
  [...PATTERN_TIERS].reverse().find((tier) => evaluation.standings[tier].met) ?? null);

function freezeEvaluation(evaluation: LadderEvaluation): LadderEvaluation {
  const standing = (tier: PatternTier) => Object.freeze({
    met: evaluation.standings[tier].met, shortfalls: Object.freeze([...evaluation.standings[tier].shortfalls]),
  });
  return Object.freeze({
    standings: Object.freeze({ emerging: standing('emerging'), pattern: standing('pattern'), established: standing('established') }),
    withheld: Object.freeze([...evaluation.withheld]),
    singleObserver: evaluation.singleObserver,
    disputedObservationIds: sorted(evaluation.disputedObservationIds),
    uncountedDissentObservationIds: sorted(evaluation.uncountedDissentObservationIds),
    heldForRulingConflictObservationIds: sorted(evaluation.heldForRulingConflictObservationIds),
    unverifiedObservationIds: sorted(evaluation.unverifiedObservationIds),
  });
}

/** A save's fields, or the reason it cannot be read. Whose row it is was checked first. */
function readSave(save: StoredPatternSave): ReadSave | TierRefusalReason {
  if (save.policyKind !== 'pattern_formation') return 'NOT_A_PATTERN_SAVE';
  const cutoffMs = instantMs(save.evidenceCutoff);
  const savedMs = instantMs(save.createdAt);
  const calibration = save.calibrationPolicyId === null && save.calibrationPolicyVersion === null
    ? null
    : text(save.calibrationPolicyId) && version(save.calibrationPolicyVersion)
      ? { policyId: save.calibrationPolicyId, policyVersion: save.calibrationPolicyVersion }
      : undefined;
  const admitted = save.admittedObservationIds;
  if (!text(save.snapshotId) || cutoffMs === null || savedMs === null || typeof save.ladderSequence !== 'string'
    || !/^[1-9]\d*$/.test(save.ladderSequence) || !text(save.policyId) || !version(save.policyVersion)
    || calibration === undefined || typeof save.algorithmVersion !== 'string' || !/^\S+$/.test(save.algorithmVersion)
    || !Array.isArray(admitted) || !admitted.every(text) || !(save.tier === null || (PATTERN_TIERS as readonly unknown[]).includes(save.tier))
    // Rows the table cannot hold (tier_evidence_check; the insert trigger refuses a cutoff after now(), and created_at is later).
    || (save.tier !== null && (calibration === null || admitted.length === 0)) || cutoffMs > savedMs) return 'UNREADABLE_SAVE';
  try {
    assertLadderEvaluation(save.evaluation, admitted);
  } catch (error) {
    if (error instanceof KnowledgeLadderRefusal) return 'UNREADABLE_SAVE';
    throw error;
  }
  const evaluation = freezeEvaluation(save.evaluation);
  const blocked = evaluation.withheld.length > 0 || evaluation.heldForRulingConflictObservationIds.length > 0;
  if (highestMet(evaluation) !== save.tier
    || PATTERN_TIERS.some((tier) => evaluation.standings[tier].met !== (evaluation.standings[tier].shortfalls.length === 0 && !blocked))) {
    return 'UNREADABLE_SAVE';
  }
  return {
    facts: Object.freeze({
      snapshotId: save.snapshotId,
      evidenceCutoff: save.evidenceCutoff,
      savedAt: save.createdAt,
      tier: save.tier,
      evaluation,
      patternBar: Object.freeze({ policyId: save.policyId, policyVersion: save.policyVersion }),
      calibrationBar: calibration && Object.freeze(calibration),
      algorithmVersion: save.algorithmVersion,
    }),
    admitted: sorted(admitted),
    cutoffMs,
    savedMs,
    sequence: BigInt(save.ladderSequence),
  };
}

const latest = (saves: readonly ReadSave[]): ReadSave | null => saves.reduce<ReadSave | null>((best, save) => (
  best === null || save.cutoffMs > best.cutoffMs || (save.cutoffMs === best.cutoffMs && save.sequence > best.sequence) ? save : best), null);

type ListKey = 'disputedObservationIds' | 'uncountedDissentObservationIds' | 'heldForRulingConflictObservationIds' | 'unverifiedObservationIds';

function difference(before: ReadSave, after: ReadSave): SaveDifference {
  const [was, now] = [before.facts, after.facts];
  const newly = (key: ListKey) => minus(now.evaluation[key], was.evaluation[key]);
  const gone = (key: ListKey) => minus(was.evaluation[key], now.evaluation[key]);
  return Object.freeze({
    reportsLeft: minus(before.admitted, after.admitted),
    reportsJoined: minus(after.admitted, before.admitted),
    newlyDisputed: newly('disputedObservationIds'),
    newlyUncountedDissent: newly('uncountedDissentObservationIds'),
    newlyHeldForRulingConflict: newly('heldForRulingConflictObservationIds'),
    newlyUnverified: newly('unverifiedObservationIds'),
    noLongerDisputed: gone('disputedObservationIds'),
    noLongerUncountedDissent: gone('uncountedDissentObservationIds'),
    noLongerHeldForRulingConflict: gone('heldForRulingConflictObservationIds'),
    noLongerUnverified: gone('unverifiedObservationIds'),
    patternBarChanged: was.patternBar.policyId !== now.patternBar.policyId || was.patternBar.policyVersion !== now.patternBar.policyVersion,
    calibrationBarChanged: was.calibrationBar?.policyId !== now.calibrationBar?.policyId
      || was.calibrationBar?.policyVersion !== now.calibrationBar?.policyVersion,
    algorithmChanged: was.algorithmVersion !== now.algorithmVersion,
  });
}

/** Item 6: misses, only when the lost tier's one shortfall is `lapsed` and nothing else in the saves can explain the loss. */
function onlyMisses(tier: PatternTier, after: SaveFacts, diff: SaveDifference): boolean {
  const { shortfalls } = after.evaluation.standings[tier];
  const moved = [diff.reportsLeft, diff.newlyDisputed, diff.newlyUncountedDissent, diff.newlyHeldForRulingConflict, diff.newlyUnverified,
    diff.noLongerDisputed, diff.noLongerUncountedDissent, diff.noLongerHeldForRulingConflict, diff.noLongerUnverified];
  // The tier was met before, so nothing was held then: a report held after is in newlyHeldForRulingConflict.
  return shortfalls.length === 1 && shortfalls[0] === 'lapsed' && after.evaluation.withheld.length === 0
    && diff.reportsJoined.length > 0 && moved.every((ids) => ids.length === 0)
    && !diff.patternBarChanged && !diff.calibrationBarChanged && !diff.algorithmChanged;
}

/**
 * The tier change around one piece of work, from the stored saves. `saves` is
 * every pattern save of the subject, replaced ones included; `asOf` is the
 * read's instant. See the header for the rules.
 */
export function tierMove(input: {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly behaviourKey: string;
  readonly behaviour: BehaviourDirection;
  readonly work: WorkSessionDays;
  readonly saves: readonly StoredPatternSave[];
  readonly asOf: string;
}): TierMoveResult {
  if (![input.organizationId, input.athleteId, input.behaviourKey].every(text)) throw new TypeError('The subject must name a gym, an athlete and a behaviour.');
  const asOfMs = instantMs(input.asOf);
  if (asOfMs === null) throw new TypeError('asOf must be an ISO instant with a zone.');

  const refusals: TierRefusal[] = [];
  const refuse = (kind: TierRefusal['input'], snapshotId: string | null, reason: TierRefusalReason) => {
    refusals.push(Object.freeze({ input: kind, snapshotId, reason }));
  };
  const { behaviour, work } = input;
  if (behaviour.organizationId !== input.organizationId) refuse('behaviour', null, 'OTHER_GYM');
  if (behaviour.behaviourKey !== input.behaviourKey) refuse('behaviour', null, 'OTHER_BEHAVIOUR');
  const stored = behaviour.improvementDirection;
  const direction = stored === 'increase' || stored === 'decrease' ? stored : null;
  if (stored !== null && direction === null) refuse('behaviour', null, 'UNREADABLE_DIRECTION');
  if (work.organizationId !== input.organizationId) refuse('work', null, 'OTHER_GYM');
  if (work.athleteId !== input.athleteId) refuse('work', null, 'OTHER_ATHLETE');
  if (work.behaviourKey !== input.behaviourKey) refuse('work', null, 'OTHER_BEHAVIOUR');
  // The start is the end of the gym day before the first session, the end the end of the last; a day with no review point is unreadable.
  const days = Array.isArray(work.sessionDays) && work.sessionDays.every(isDay) ? [...work.sessionDays].sort() : null;
  const start = days && days.length > 0 ? endOfDay(daysBefore(days[0], 1)) : null;
  const end = days && days.length > 0 ? endOfDay(days[days.length - 1]) : null;
  if (days === null || (days.length > 0 && (start === null || end === null))) refuse('work', null, 'UNREADABLE_SESSION_DAY');

  const read: ReadSave[] = [];
  const ids = new Set<unknown>();
  const sequences = new Set<unknown>();
  for (const save of input.saves) {
    const id = text(save.snapshotId) ? save.snapshotId : null;
    const before = refusals.length;
    if (save.organizationId !== input.organizationId) refuse('save', id, 'OTHER_GYM');
    if (save.athleteId !== input.athleteId) refuse('save', id, 'OTHER_ATHLETE');
    if (save.behaviourKey !== input.behaviourKey) refuse('save', id, 'OTHER_BEHAVIOUR');
    if (ids.has(save.snapshotId) || sequences.has(save.ladderSequence)) refuse('save', id, 'DUPLICATE_SAVE');
    ids.add(save.snapshotId);
    sequences.add(save.ladderSequence);
    if (refusals.length > before) continue;
    const saved = readSave(save);
    if (typeof saved === 'string') refuse('save', id, saved);
    else read.push(saved);
  }
  if (refusals.length > 0) {
    const order = (value: TierRefusal) => `${value.input}|${value.snapshotId ?? ''}|${TIER_REFUSALS.indexOf(value.reason)}`;
    return Object.freeze({ state: 'refused' as const, refusals: Object.freeze(refusals.sort((a, b) => (order(a) < order(b) ? -1 : 1))) });
  }

  const notStated = (reasons: TierMoveReason[], before: ReadSave | null = null, after: ReadSave | null = null): TierMoveResult => Object.freeze({
    state: 'not_stated' as const, reasons: Object.freeze(reasons), before: before?.facts ?? null, after: after?.facts ?? null,
  });
  if (direction === null) return notStated(['NO_DIRECTION']);
  // The days were checked above, so only a work with no session day at all reaches this with no start or end.
  if (start === null || end === null) return notStated(['NO_SESSION_DAYS']);
  // A stored save is cut off before it is made (refused above if not), so one made by asOf is cut off by it too.
  const visible = read.filter((save) => save.savedMs <= asOfMs);
  if (visible.length === 0) return notStated(['NO_STORED_TIER']);

  const before = latest(visible.filter((save) => save.cutoffMs <= start));
  const after = latest(visible.filter((save) => save.cutoffMs >= end));
  const reasons: TierMoveReason[] = [];
  if (before === null) reasons.push('NO_SAVE_BEFORE_WORK');
  else if (before.cutoffMs !== start) reasons.push('START_NOT_SAVED');
  else if (visible.some((save) => save.cutoffMs === start
    && PATTERN_TIERS.some((tier) => save.facts.evaluation.standings[tier].met !== before.facts.evaluation.standings[tier].met))) {
    reasons.push('START_DISAGREES');
  }
  if (after === null) reasons.push('NO_SAVE_SINCE_WORK');
  if (before === null || after === null || reasons.length > 0) return notStated(reasons, before, after);

  const diff = difference(before, after);
  const changes = PATTERN_TIERS.filter((tier) => before.facts.evaluation.standings[tier].met !== after.facts.evaluation.standings[tier].met)
    .map((tier): TierChange => {
      const change = after.facts.evaluation.standings[tier].met ? 'reached' as const : 'lost' as const;
      return Object.freeze({
        tier,
        change,
        side: (change === 'reached') === (direction === 'increase') ? 'wanted' as const : 'other' as const,
        lostBecause: change === 'reached' ? null : onlyMisses(tier, after.facts, diff) ? 'latest_chances_misses' as const : 'no_longer_met' as const,
      });
    });
  return Object.freeze({
    state: 'stated' as const, direction, before: before.facts, after: after.facts, changes: Object.freeze(changes), difference: diff,
  });
}
