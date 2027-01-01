/**
 * Observer reliability: is this a fact about the athlete, or about who was
 * watching?
 *
 * THE GAP THIS CLOSES. The ladder already refuses a pattern seen by only one
 * observer, and flags `OBSERVER_DISAGREEMENT` when two coaches tag the same
 * session differently. Both are binary. Neither can tell the difference
 * between two coaches who agree nineteen times out of twenty and disagree
 * once, and two coaches who are essentially flipping coins -- and those are
 * completely different claims about whether the behaviour is real.
 *
 * Requiring two observers buys nothing if the two do not agree with each
 * other. Multiple observers is a proxy for measurement validity; agreement is
 * the thing itself. Without this, an "established" pattern can be an artifact
 * of one coach's tagging habits that a second coach happened to be present
 * for.
 *
 * WHY CHANCE-CORRECTED. Raw percent agreement is inflated by base rates: if a
 * behaviour is tagged as occurring 90% of the time, two coaches who both
 * mostly say "occurrence" will agree ~82% of the time by accident alone.
 * Reporting that as reliability would credit the base rate to the coaches.
 * Fleiss' kappa subtracts the agreement expected by chance.
 *
 * THE DEGENERATE CASE IS NOT PERFECT RELIABILITY. When every rating in the
 * window falls in one category, chance agreement is 1, kappa is 0/0, and there
 * is genuinely no information about whether these observers can distinguish
 * anything. That reports as `degenerate_no_variance` -- never as agreement.
 * Returning 1.0 there would let the least informative possible data produce
 * the strongest possible reliability claim.
 */

import { gymDayIso } from '../../../../lib/gymTime';
import { episodeKeyOf } from '../episodes';
import type { BehaviourObservation, ObservationPolarity } from '../types';

export type ReliabilityVerdict =
  | 'reliable'
  | 'below_policy'
  | 'insufficient_overlap'
  | 'degenerate_no_variance';

export interface ObserverReliabilityPolicy {
  readonly policyVersion: string;
  readonly ratifiedByAccountId: string;
  readonly ratifiedAt: string;
  /** Sessions rated by two or more observers required before kappa is computed. */
  readonly minimumCoRatedItems: number;
  /** Chance-corrected agreement at or above which measurement is trusted. */
  readonly minimumKappa: number;
  /**
   * Share of co-rated items on which one observer may differ from the rest
   * before they are named as systematically out of step.
   */
  readonly maximumObserverDeviation: number;
}

export function assertObserverReliabilityPolicy(policy: ObserverReliabilityPolicy): void {
  if (!policy || typeof policy !== 'object') {
    throw new TypeError('RELIABILITY_POLICY_MISSING: an observer reliability policy is required.');
  }
  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    throw new TypeError('Observer reliability policy requires a policyVersion.');
  }
  if (typeof policy.ratifiedByAccountId !== 'string' || !policy.ratifiedByAccountId.trim()) {
    throw new TypeError(
      'Observer reliability policy requires ratifiedByAccountId: a measurement bar must be attributable to a person.',
    );
  }
  if (typeof policy.ratifiedAt !== 'string' || !Number.isFinite(Date.parse(policy.ratifiedAt))) {
    throw new TypeError('Observer reliability policy requires a valid ratifiedAt timestamp.');
  }
  if (!Number.isInteger(policy.minimumCoRatedItems) || policy.minimumCoRatedItems < 2) {
    throw new TypeError(
      'minimumCoRatedItems must be at least 2: agreement on a single session is a coincidence, not a measurement.',
    );
  }
  if (!Number.isFinite(policy.minimumKappa) || policy.minimumKappa <= 0 || policy.minimumKappa >= 1) {
    throw new TypeError('minimumKappa must be strictly between 0 and 1.');
  }
  if (!Number.isFinite(policy.maximumObserverDeviation)
    || policy.maximumObserverDeviation <= 0
    || policy.maximumObserverDeviation >= 1) {
    throw new TypeError('maximumObserverDeviation must be strictly between 0 and 1.');
  }
}

const CATEGORIES: readonly ObservationPolarity[] = ['occurrence', 'counterexample'];

export interface CoRatedItem {
  readonly sessionId: string;
  readonly raterCount: number;
  readonly categoryCounts: Readonly<Record<ObservationPolarity, number>>;
  /** Proportion of rater pairs on this item that agreed. */
  readonly agreement: number;
}

export interface ObserverDeviation {
  readonly observerAccountId: string;
  readonly coRatedItems: number;
  /** Items where this observer differed from the majority of the others. */
  readonly deviantItems: number;
  readonly deviationRate: number;
  readonly systematicallyDeviant: boolean;
}

export interface ObserverReliabilityAssessment {
  readonly coRatedItems: readonly CoRatedItem[];
  readonly observedAgreement: number | null;
  readonly chanceAgreement: number | null;
  /** Fleiss' kappa. Null when undefined (degenerate or too little overlap). */
  readonly kappa: number | null;
  readonly observerDeviations: readonly ObserverDeviation[];
  readonly verdict: ReliabilityVerdict;
  readonly reasons: readonly string[];
  readonly policyVersion: string;
}

/**
 * Groups observations into items rated by two or more observers.
 *
 * An item is one session's verdict from one observer. Where an observer
 * recorded several observations in a session, their MODAL polarity is taken as
 * their rating for it -- a coach who tagged four occurrences and one
 * counterexample in a round rated that round "occurrence". Counting each
 * observation separately would let the most prolific tagger dominate the
 * agreement statistic.
 */
function buildCoRatedItems(
  observations: readonly BehaviourObservation[],
): { items: CoRatedItem[]; ratingsBySession: Map<string, Map<string, ObservationPolarity>> } {
  const bySession = new Map<string, Map<string, BehaviourObservation[]>>();
  for (const observation of observations) {
    // A machine-captured observation has no observerAccountId and is not a
    // rater here. Inter-rater agreement is a claim about whether the PEOPLE
    // doing the tagging see the same thing; folding a detector into that
    // average would let the instrument vouch for its own operators, and the
    // deviation report names accounts, which a camera does not have.
    if (observation.observerAccountId === null) continue;
    let observers = bySession.get(observation.sessionId);
    if (!observers) {
      observers = new Map();
      bySession.set(observation.sessionId, observers);
    }
    const existing = observers.get(observation.observerAccountId);
    if (existing) existing.push(observation);
    else observers.set(observation.observerAccountId, [observation]);
  }

  const items: CoRatedItem[] = [];
  const ratingsBySession = new Map<string, Map<string, ObservationPolarity>>();

  for (const sessionId of [...bySession.keys()].sort()) {
    const observers = bySession.get(sessionId)!;
    if (observers.size < 2) continue;

    const ratings = new Map<string, ObservationPolarity>();
    for (const [observerAccountId, theirs] of observers) {
      const occurrences = theirs.filter((item) => item.polarity === 'occurrence').length;
      const counterexamples = theirs.length - occurrences;
      // A tie within one observer's own tagging is not a verdict; skip rather
      // than break it arbitrarily.
      if (occurrences === counterexamples) continue;
      ratings.set(observerAccountId, occurrences > counterexamples ? 'occurrence' : 'counterexample');
    }
    if (ratings.size < 2) continue;

    const categoryCounts = { occurrence: 0, counterexample: 0 } as Record<ObservationPolarity, number>;
    for (const polarity of ratings.values()) categoryCounts[polarity] += 1;

    const raterCount = ratings.size;
    const agreeingPairs = CATEGORIES.reduce(
      (sum, category) => sum + ((categoryCounts[category] * (categoryCounts[category] - 1)) / 2),
      0,
    );
    const totalPairs = (raterCount * (raterCount - 1)) / 2;

    items.push(Object.freeze({
      sessionId,
      raterCount,
      categoryCounts: Object.freeze({ ...categoryCounts }),
      agreement: totalPairs === 0 ? 0 : agreeingPairs / totalPairs,
    }));
    ratingsBySession.set(sessionId, ratings);
  }

  return { items, ratingsBySession };
}

export function assessObserverReliability(
  observations: readonly BehaviourObservation[],
  policy: ObserverReliabilityPolicy,
): ObserverReliabilityAssessment {
  assertObserverReliabilityPolicy(policy);

  const { items, ratingsBySession } = buildCoRatedItems(observations);
  const reasons: string[] = [];

  const empty = {
    coRatedItems: Object.freeze(items),
    observedAgreement: null,
    chanceAgreement: null,
    kappa: null,
    observerDeviations: Object.freeze([]),
    policyVersion: policy.policyVersion,
  } as const;

  if (items.length < policy.minimumCoRatedItems) {
    // Not enough sessions were watched by more than one person to say whether
    // these coaches see the same thing. Different from "they disagree".
    reasons.push('RELIABILITY_INSUFFICIENT_OVERLAP');
    return Object.freeze({
      ...empty,
      verdict: 'insufficient_overlap' as const,
      reasons: Object.freeze(reasons),
    });
  }

  // Fleiss' kappa, generalized to unequal raters per item.
  const observedAgreement = items.reduce((sum, item) => sum + item.agreement, 0) / items.length;

  const totalRatings = items.reduce((sum, item) => sum + item.raterCount, 0);
  const chanceAgreement = CATEGORIES.reduce((sum, category) => {
    const share = items.reduce((count, item) => count + item.categoryCounts[category], 0) / totalRatings;
    return sum + (share * share);
  }, 0);

  // 1 - chance == 0 means every rating fell in one category. Kappa is 0/0.
  const degenerate = 1 - chanceAgreement <= Number.EPSILON;
  if (degenerate) {
    reasons.push('RELIABILITY_NO_VARIANCE');
    return Object.freeze({
      ...empty,
      coRatedItems: Object.freeze(items),
      observedAgreement,
      chanceAgreement,
      verdict: 'degenerate_no_variance' as const,
      reasons: Object.freeze(reasons),
    });
  }

  const kappa = (observedAgreement - chanceAgreement) / (1 - chanceAgreement);

  // Per-observer: how often does this person differ from everyone else?
  const observerIds = new Set<string>();
  for (const ratings of ratingsBySession.values()) {
    for (const observerAccountId of ratings.keys()) observerIds.add(observerAccountId);
  }

  const observerDeviations: ObserverDeviation[] = [];
  for (const observerAccountId of [...observerIds].sort()) {
    let coRated = 0;
    let deviant = 0;
    for (const ratings of ratingsBySession.values()) {
      const own = ratings.get(observerAccountId);
      if (own === undefined) continue;
      const others = [...ratings.entries()]
        .filter(([id]) => id !== observerAccountId)
        .map(([, polarity]) => polarity);
      // A consensus needs at least two other people. With a single other
      // rater, a disagreement is symmetric -- neither party is identifiable as
      // the one out of step, and marking both would flag both coaches in a
      // two-coach gym every time they saw a round differently. Such items
      // still count toward kappa; they just cannot name anybody.
      if (others.length < 2) continue;
      coRated += 1;
      const agreeing = others.filter((polarity) => polarity === own).length;
      // Deviant only against a clear majority of the others; an even split is
      // not the observer being wrong, it is the room being unclear.
      if (agreeing * 2 < others.length) deviant += 1;
    }
    const deviationRate = coRated === 0 ? 0 : deviant / coRated;
    observerDeviations.push(Object.freeze({
      observerAccountId,
      coRatedItems: coRated,
      deviantItems: deviant,
      deviationRate,
      systematicallyDeviant: coRated > 0 && deviationRate > policy.maximumObserverDeviation,
    }));
  }

  if (observerDeviations.some((observer) => observer.systematicallyDeviant)) {
    reasons.push('RELIABILITY_OBSERVER_DEVIANT');
  }

  let verdict: ReliabilityVerdict;
  if (kappa >= policy.minimumKappa) {
    verdict = 'reliable';
  } else {
    reasons.push('RELIABILITY_KAPPA_BELOW_POLICY');
    verdict = 'below_policy';
  }

  return Object.freeze({
    coRatedItems: Object.freeze(items),
    observedAgreement,
    chanceAgreement,
    kappa,
    observerDeviations: Object.freeze(observerDeviations),
    verdict,
    reasons: Object.freeze(reasons),
    policyVersion: policy.policyVersion,
  });
}

// ── Pair calibration (lane L49; Jason 2026-10-18, "A: Not until calibrated") ──
//
// The approved bar (research report R1-R4) is per BEHAVIOUR, per COACH PAIR:
// two coaches' readings of the same attempts must agree often enough, beyond
// chance, over enough attempts, before their double-coded evidence counts. A
// paired judgment is one attempt (session, task and opportunityKey -- the
// same grouping the pattern evaluator uses, ../episodes.ts -- of one athlete's
// one behaviour, so the gym's whole record can be passed in) that both
// coaches coded. A coach who scored one attempt both ways gave no verdict on
// it. Cohen's kappa for the two of them; agreement on "present" and on
// "absent" reported beside it, because a rare or very common behaviour makes
// kappa paradoxically low (R5).
//
// POOLED COUNT, RECENT AGREEMENT (R4, "a pair falls below": Overwatch
// 2026-10-21, "Use BOTH"). The pair needs the bar's number of paired
// judgments over its whole record, and its LATEST that-many judgments must
// meet the agreement and kappa bars (full agreement, below, is the one
// exception). A long good record therefore cannot carry a pair that has
// drifted apart lately, and a pair whose latest judgments meet the bars again
// is calibrated again. A judgment's time is the later of the two coaches'
// readings of that attempt.
//
// FULL AGREEMENT (SIA-20; Overwatch 2026-12-24, PR #3002 comment 8036829339).
// When the latest judgments all hold one answer from both coaches, kappa has no
// value there. "The pair keeps the standing from its most recent window in
// which kappa did have a value. If kappa never had a value, the pair is not
// calibrated." A window is that many consecutive judgments, as the latest ones
// stood after each earlier judgment, so it is found by stepping back one
// judgment at a time. The standing kept is that window's, good or bad.

export interface PairCalibrationBar {
  readonly minimumAgreement: number;
  readonly minimumKappa: number;
  readonly minimumPairedJudgments: number;
}

export interface PairAgreement {
  readonly pairedJudgments: number;
  readonly observedAgreement: number | null;
  /** Cohen's kappa; null when chance agreement is total and kappa is undefined. */
  readonly kappa: number | null;
  /** Agreement on the behaviour showing, and on it not showing (R5). Null with no such judgments. */
  readonly presentAgreement: number | null;
  readonly absentAgreement: number | null;
}

/** The pair over its whole record; `recent` over its latest `minimumPairedJudgments` judgments. */
export interface PairCalibration extends PairAgreement {
  /** The two observer accounts, sorted. */
  readonly observers: readonly [string, string];
  readonly recent: PairAgreement;
  /**
   * The approved ongoing double-coding share (R3), when it was checked
   * (`applyOngoingDoubleCoding`): null when it was not asked. A pair whose
   * share is not met in every phase stays listed here but is not calibrated.
   */
  readonly ongoing?: OngoingDoubleCoding | null;
  /**
   * Enough judgments in the whole record, and the recent ones meet the
   * agreement and kappa bars. Too few judgments is not calibrated. When kappa
   * is undefined on the recent ones, the most recent window that has a kappa is
   * held to the same bars instead (`recent` still reports the latest one), and
   * a record with no such window is not calibrated.
   */
  readonly calibrated: boolean;
}

interface PairedJudgment {
  readonly atMs: number;
  readonly attempt: string;
  readonly first: boolean;
  readonly second: boolean;
}

function agreementOf(judgments: readonly PairedJudgment[]): PairAgreement {
  let both = 0;
  let neither = 0;
  let firstOnly = 0;
  let secondOnly = 0;
  for (const judgment of judgments) {
    if (judgment.first && judgment.second) both += 1;
    else if (!judgment.first && !judgment.second) neither += 1;
    else if (judgment.first) firstOnly += 1;
    else secondOnly += 1;
  }
  const n = judgments.length;
  const split = firstOnly + secondOnly;
  const observed = n === 0 ? null : (both + neither) / n;
  const pFirst = n === 0 ? 0 : (both + firstOnly) / n;
  const pSecond = n === 0 ? 0 : (both + secondOnly) / n;
  const chance = pFirst * pSecond + (1 - pFirst) * (1 - pSecond);
  return Object.freeze({
    pairedJudgments: n,
    observedAgreement: observed,
    kappa: observed === null || chance >= 1 ? null : (observed - chance) / (1 - chance),
    presentAgreement: 2 * both + split === 0 ? null : (2 * both) / (2 * both + split),
    absentAgreement: 2 * neither + split === 0 ? null : (2 * neither) / (2 * neither + split),
  });
}

/**
 * The agreement that decides a pair's standing: the latest `size` judgments,
 * or, when kappa has no value there, the most recent `size` consecutive
 * judgments where it has one. Null when there are none (SIA-20).
 */
function standingWindow(ordered: readonly PairedJudgment[], size: number, latest: PairAgreement): PairAgreement | null {
  if (latest.kappa !== null) return latest;
  for (let end = ordered.length - 1; end >= size; end -= 1) {
    const window = agreementOf(ordered.slice(end - size, end));
    if (window.kappa !== null) return window;
  }
  return null;
}

/** The key of a pair, order-free. */
export function pairKey(first: string, second: string): string {
  return JSON.stringify(first < second ? [first, second] : [second, first]);
}

export function assessPairCalibration(
  readings: readonly BehaviourObservation[],
  bar: PairCalibrationBar,
): ReadonlyMap<string, PairCalibration> {
  // Each person's verdict on each attempt they coded with a key, and when.
  // Only people: a detector does not calibrate against a coach (see
  // buildCoRatedItems).
  interface Verdict { readonly polarity: ObservationPolarity | 'both'; readonly atMs: number }
  const verdicts = new Map<string, Map<string, Verdict>>();
  for (const reading of readings) {
    if (!reading.observerAccountId || reading.interpretation !== 'human_observed') continue;
    const key = reading.opportunityKey;
    if (typeof key !== 'string' || key.length === 0) continue;
    const attempt = JSON.stringify([reading.organizationId, reading.athleteId, reading.behaviourKey, episodeKeyOf(reading)]);
    const byObserver = verdicts.get(attempt) ?? new Map<string, Verdict>();
    const earlier = byObserver.get(reading.observerAccountId);
    const observedMs = Date.parse(reading.observedAt);
    byObserver.set(reading.observerAccountId, Object.freeze({
      polarity: earlier === undefined || earlier.polarity === reading.polarity ? reading.polarity : 'both',
      atMs: Math.max(earlier?.atMs ?? Number.NEGATIVE_INFINITY, Number.isFinite(observedMs) ? observedMs : Number.NEGATIVE_INFINITY),
    }));
    verdicts.set(attempt, byObserver);
  }

  const byPair = new Map<string, { observers: [string, string]; judgments: PairedJudgment[] }>();
  for (const [attempt, byObserver] of verdicts) {
    const observers = [...byObserver.keys()].filter((observer) => byObserver.get(observer)!.polarity !== 'both').sort();
    for (let i = 0; i < observers.length; i += 1) {
      for (let j = i + 1; j < observers.length; j += 1) {
        const key = pairKey(observers[i], observers[j]);
        const entry = byPair.get(key) ?? { observers: [observers[i], observers[j]], judgments: [] };
        const first = byObserver.get(observers[i])!;
        const second = byObserver.get(observers[j])!;
        entry.judgments.push({
          atMs: Math.max(first.atMs, second.atMs),
          attempt,
          first: first.polarity === 'occurrence',
          second: second.polarity === 'occurrence',
        });
        byPair.set(key, entry);
      }
    }
  }

  const result = new Map<string, PairCalibration>();
  for (const [key, entry] of byPair) {
    // Oldest first; ties broken by attempt, so the latest window is the same
    // whatever order the readings came in.
    const ordered = [...entry.judgments].sort((left, right) => (
      left.atMs !== right.atMs ? (left.atMs < right.atMs ? -1 : 1)
        : left.attempt < right.attempt ? -1 : left.attempt > right.attempt ? 1 : 0
    ));
    const pooled = agreementOf(ordered);
    const size = Math.max(1, bar.minimumPairedJudgments);
    const recent = agreementOf(ordered.slice(-size));
    const standing = standingWindow(ordered, size, recent);
    result.set(key, Object.freeze({
      observers: Object.freeze([entry.observers[0], entry.observers[1]]) as readonly [string, string],
      ...pooled,
      recent,
      calibrated: pooled.pairedJudgments >= bar.minimumPairedJudgments
        && standing !== null
        && standing.observedAgreement !== null && standing.observedAgreement >= bar.minimumAgreement
        && standing.kappa !== null && standing.kappa >= bar.minimumKappa,
    }));
  }
  return result;
}

// ── Ongoing double-coding (build item 31; approved bar R3) ──────────────────
//
// The approved bar says a calibrated pair keeps its calibration only while the
// gym keeps double-coding: a share of the pair's sessions coded by both, "in
// every phase" (ObserverCalibrationBar.ongoingDoubleCodedShare / Scope). The
// bar fixes the share, not what a phase is, and nothing in the stored readings
// names one. So no phase is invented here: the caller passes them
// (`CalibrationPhase`), and with none passed the check abstains -- the pair is
// not current, exactly like a pair never calibrated.
//
// MEASURE. Per phase, over the sessions of this behaviour (every athlete) in
// which EITHER coach of the pair coded it: the share in which BOTH did. A
// session is placed by ALL its readings (any coach, any interpretation, not a
// failed capture, none after asOf), as lessons.ts does for D25: if they fall
// in more than one phase the session is in none (the straddle rule is the
// session's, not the pair's). Double-coded needs a SHARED paired judgment, see
// below. A started phase with no sessions of the pair abstains: the pair is
// not current (it is not skipped). Scope 'overall' pools the phases.

export interface CalibrationPhase {
  /** Inclusive start: an ISO instant, or with `gymDays` a gym-local date 'YYYY-MM-DD'. */
  readonly from: string;
  /** Exclusive end, same form; null while the phase is still running. */
  readonly to: string | null;
  /** Edges are gym-local dates and a session is placed by its gym-local day, as P4's currency window does. */
  readonly gymDays?: boolean;
}

export interface OngoingDoubleCoding {
  /** True when the share is met in every phase (or overall); false when missed or when it could not be checked. */
  readonly current: boolean;
  /** 'abstained': no usable phases, or the pair coded nothing in any phase, so nothing is claimed and the pair is not current. */
  readonly reason: 'met' | 'share_missed' | 'abstained';
  /** The share in each phase that had sessions of the pair, in the phases' order; for 'overall', one pooled entry. */
  readonly shares: readonly number[];
}

export interface OngoingDoubleCodingBar {
  readonly ongoingDoubleCodedShare: number;
  readonly ongoingDoubleCodedScope: 'every_phase' | 'overall';
}

/**
 * Returns the pairs with `ongoing` filled in, and `calibrated` turned false
 * for a pair whose ongoing share is not met or could not be checked. `phases`
 * null, empty or unusable abstains for every pair.
 */
const rangeWith = (range: [number, number] | null, at: number): [number, number] => (
  range ? [Math.min(range[0], at), Math.max(range[1], at)] : [at, at]
);

/**
 * `placementReadings` (optional): the readings that decide which phase a
 * session is in. CONTRACT FOR THE LESSON PATH (deferred to the lesson-wiring
 * item, OD-2026-12-20-003 round 5): lessons.ts decides the D25 straddle BEFORE
 * admission, and admission can drop duplicate or superseded readings that
 * would have shown a straddle (evidence.ts). So the lesson caller must pass
 * the PRE-admission readings here; `readings` (the admitted ones, which the
 * pattern path passes and which is the pattern path's behaviour, unchanged)
 * still judge who double-coded. When omitted, `readings` place the sessions.
 */
export function applyOngoingDoubleCoding(
  pairs: ReadonlyMap<string, PairCalibration>,
  readings: readonly BehaviourObservation[],
  phases: readonly CalibrationPhase[] | null | undefined,
  bar: OngoingDoubleCodingBar,
  asOf: string,
  placementReadings?: readonly BehaviourObservation[],
): ReadonlyMap<string, PairCalibration> {
  const asOfMs = Date.parse(asOf);
  const asOfDay = gymDayIso(asOf);
  // A phase is read by instant, or by gym-local day (`gymDays`) so it agrees
  // with the day-based currency window (P4). `position` is what is compared.
  const positionOf = (phase: CalibrationPhase | undefined, instantMs: number): string | number | null => {
    if (phase?.gymDays) return gymDayIso(new Date(instantMs));
    return Number.isFinite(instantMs) ? instantMs : null;
  };
  const edge = (phase: CalibrationPhase, value: string | null, open: number | string): number | string => {
    if (value === null) return open;
    if (phase.gymDays) return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : Number.NaN;
    return Date.parse(value);
  };
  const spans = (phases ?? []).map((phase) => ({
    phase,
    from: edge(phase, phase.from, Number.NEGATIVE_INFINITY),
    to: edge(phase, phase.to, phase.gymDays ? '9999-12-31' : Number.POSITIVE_INFINITY),
  }));
  const valid = (value: string | number) => typeof value === 'string' || Number.isFinite(value) || value === Number.POSITIVE_INFINITY;
  const usable = spans.length > 0 && Number.isFinite(asOfMs) && asOfDay !== null
    && spans.every((span) => valid(span.from) && valid(span.to) && span.to > span.from);
  const within = (span: (typeof spans)[number], instantMs: number): boolean => {
    const at = positionOf(span.phase, instantMs);
    return at !== null && at >= span.from && at < span.to;
  };
  // A phase that has not started by asOf has nothing to judge yet.
  const started = usable
    ? spans.filter((span) => (span.phase.gymDays ? (span.from as string) <= asOfDay! : (span.from as number) <= asOfMs))
    : [];

  // Per session: each coach's first and last reading time, and, per attempt
  // (athlete + behaviour + attempt key, the unit assessPairCalibration pairs
  // on), each coach's one verdict. A coach who read an attempt both ways gave
  // none.
  interface SessionRecord { range: [number, number] | null; times: Map<string, [number, number]>; attempts: Map<string, Map<string, ObservationPolarity | 'both'>> }
  const bySession = new Map<string, SessionRecord>();
  for (const reading of readings) {
    const at = Date.parse(reading.observedAt);
    if (!Number.isFinite(at) || at > asOfMs || reading.source.quality === 'failed') continue;
    const record = bySession.get(reading.sessionId) ?? { range: null, times: new Map(), attempts: new Map() };
    if (!placementReadings) record.range = rangeWith(record.range, at);
    bySession.set(reading.sessionId, record);
    if (!reading.observerAccountId || reading.interpretation !== 'human_observed') continue;
    const range = record.times.get(reading.observerAccountId);
    record.times.set(reading.observerAccountId, range ? [Math.min(range[0], at), Math.max(range[1], at)] : [at, at]);
    if (typeof reading.opportunityKey === 'string' && reading.opportunityKey.length > 0) {
      const attempt = JSON.stringify([reading.organizationId, reading.athleteId, reading.behaviourKey, episodeKeyOf(reading)]);
      const verdicts = record.attempts.get(attempt) ?? new Map<string, ObservationPolarity | 'both'>();
      const earlier = verdicts.get(reading.observerAccountId);
      verdicts.set(reading.observerAccountId, earlier === undefined || earlier === reading.polarity ? reading.polarity : 'both');
      record.attempts.set(attempt, verdicts);
    }
  }

  // Session placement from the caller's own readings when given (see below).
  for (const reading of placementReadings ?? []) {
    const at = Date.parse(reading.observedAt);
    if (!Number.isFinite(at) || at > asOfMs || reading.source.quality === 'failed') continue;
    const record = bySession.get(reading.sessionId) ?? { range: null, times: new Map(), attempts: new Map() };
    record.range = rangeWith(record.range, at);
    bySession.set(reading.sessionId, record);
  }

  const result = new Map<string, PairCalibration>();
  for (const [key, pair] of pairs) {
    let ongoing: OngoingDoubleCoding;
    if (!usable || started.length === 0) {
      ongoing = Object.freeze({ current: false, reason: 'abstained' as const, shares: Object.freeze([]) });
    } else {
      const [first, second] = pair.observers;
      const tallies = started.map(() => ({ either: 0, both: 0 }));
      for (const record of bySession.values()) {
        const a = record.times.get(first);
        const b = record.times.get(second);
        if (a === undefined && b === undefined) continue;
        // A session straddling a phase boundary (D25: the intervention start)
        // is in neither phase, decided on every coach's readings of it.
        if (!record.range) continue;
        const [lo, hi] = record.range;
        const index = started.findIndex((span) => within(span, lo) && within(span, hi));
        if (index < 0) continue;
        tallies[index].either += 1;
        // Double-coded only on a SHARED paired judgment: both coaches coded
        // the same athlete's same attempt, each with one verdict.
        const shared = a !== undefined && b !== undefined && [...record.attempts.values()].some((verdicts) => {
          const x = verdicts.get(first);
          const y = verdicts.get(second);
          return x !== undefined && y !== undefined && x !== 'both' && y !== 'both';
        });
        if (shared) tallies[index].both += 1;
      }
      const judged = bar.ongoingDoubleCodedScope === 'overall'
        ? [tallies.reduce((sum, t) => ({ either: sum.either + t.either, both: sum.both + t.both }), { either: 0, both: 0 })]
        : tallies;
      // A started phase with no sessions of the pair is not skipped: nothing
      // can be claimed, so the check abstains (build item 31, round 3).
      const empty = judged.some((t) => t.either === 0);
      const shares = judged.filter((t) => t.either > 0).map((t) => t.both / t.either);
      const current = !empty && shares.every((share) => share >= bar.ongoingDoubleCodedShare);
      ongoing = Object.freeze({
        current,
        reason: empty ? 'abstained' as const : current ? 'met' as const : 'share_missed' as const,
        shares: Object.freeze(shares),
      });
    }
    result.set(key, Object.freeze({ ...pair, ongoing, calibrated: pair.calibrated && ongoing.current }));
  }
  return result;
}

/**
 * The phase source for the LESSON path (no live caller uses calibration yet):
 * baseline and treatment, split at the intervention start (D25). Pass the
 * result as `calibrationPhases`. Baseline starts at `baselineFrom`.
 */
export function lessonCalibrationPhases(baselineFrom: string, interventionStart: string): readonly CalibrationPhase[] {
  return Object.freeze([
    Object.freeze({ from: baselineFrom, to: interventionStart }),
    Object.freeze({ from: interventionStart, to: null }),
  ]);
}
