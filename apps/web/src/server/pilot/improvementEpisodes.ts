// SHADOW item 21, slice 2a: the episode (docs/current/SHADOW_IMPROVE_DESIGN.md section 4.1, with both
// versions of rule 2 from section 4.4).
//
// Pure, and nothing in the app calls it. No query, no route, no screen, no storage. It takes one athlete's
// target, its readings and every execution on that target, and says for each execution whether it gives a
// usable episode: one option worked on, five readings before its first delivered session and five after its
// last. Slices 9 and 12 store the days it takes as input; slice 2b compares the episodes; the simulation
// (slice 3) runs a Python copy held to research/sim/golden/improvement_episodes.json.
//
// What this does not say. A change here is a difference in readings, never that the work caused it, and
// nothing is shown from it until the simulation passes (section 8). Costs per minute and load are slice 6's.
//
// The design's words are kept where they decide something:
//   * "After" starts at the LAST delivered session, so the count of sessions matches the change.
//   * A reading on any stored session day is in neither phase: a day cannot say which came first. For the same
//     reason, when "before" or "after" would hold some of one day's readings and not the others, because the phase's
//     edge falls inside that day, the episode is unusable (DAY_SPLIT), and rule 5 is not read on it: readings carry
//     no order within a day. The lighter rule's last N that reaches into a day leaves out the whole day.
//   * Rule 2 (strict): every reading up to the latest of the chosen day and the last ask, each counted only up to the
//     first session ("Asking again later never changes a past episode"; choosing a target is asking for options on it,
//     section 5), and the accept day (chosen through "Show options") or the recorded day (hand-picked) is left out,
//     that day included. Rule 2 (lighter): only the last N readings up to that day and before the first session, the
//     accept day not counted, and an ask or chosen day on the first session day counted both ways, since it may have
//     come after that session; a rule gap's first option leaves out only the days that raised it. Any other work on the
//     target that surely began before this one's known start, by a session or its known start, makes this a second
//     option, unless it was not delivered: a plan never delivered may have been no first option (rule 1: delivery "is
//     something other than `not_delivered` or `unknown`"; a session stored for work of unknown delivery was still
//     held), so the order with it is at most not known. This work needs a known start to be a second option, even when
//     its acceptance bounds when it began: a start day only that acceptance contradicts may still be the day it began,
//     and a second option's hand-picked anchor (4.4) can keep the low at a later ask in "before". Where the order is
//     not known, the readings either reading would leave out are all left out, since the second option's anchor (its
//     ask, or its recorded day) can be earlier than the first option's. When work began: on its start day, unless a
//     session came before that day or the day came before the acceptance the work came from (7.2: "Starting the work is
//     a separate act, later than accepting"); otherwise on a day not known, up to its first session, and not before
//     that acceptance, unless a session came on a day before it. That is so whichever came first on the acceptance day:
//     a session held then shows no break in 7.2's order, as a measured start in a live session is refused before that
//     session began (interventionExecutions.ts:328-329), so work can begin after its acceptance in a session that began
//     before both. A start day only its acceptance contradicts is still a day the work may have begun; one after a
//     session dates nothing, and places nothing. Its record's own day bounds nothing: route 10 records sessions already
//     held, and every execution was started. So the order is not known with other work that may have begun, by a
//     session or a start day it places, by this one's known start (by its first session, when it has none) and did not
//     surely begin before it, a tie on one day being not known; or with other work with no known start, unless it was
//     accepted after this one's known start (after its first session, when it has none; an acceptance on that day could
//     have come first).
//   * A rule gap's readings in "after": an episode is unusable for that gap's target when any reading in its "after" is
//     on a day that raised the gap (TRIGGER_IN_AFTER; App Overwatch, #3005 comment 8226857496, ruling 1). Those
//     readings were picked out because they were low, so they say nothing fair about the option. They stay in the
//     input, and no later reading takes their place; an "after" that ends before the firing days stays usable.
//   * An acceptance dated after the work's own first session does not make the work chosen through "Show options": it
//     is hand-picked, under both versions of rule 2 (8226857496, ruling 2), and rule 2 reads it as it reads any
//     hand-picked work: the strict anchor, or the lighter last N, at its recorded day. A rule gap's first option under
//     the lighter rule still leaves out only the days that raised it, however it was chosen. An acceptance on the first
//     session's day counts as before.
//   * Rule 3: a reading two otherwise usable episodes would use makes both unusable; neither is preferred. An episode
//     unusable for another reason uses no reading, so a later episode's own rule 2, an ask before its first session
//     included, can change whether an earlier one is usable, as later work can through rule 4.
//   * Rule 4: other work on the target filling any day of the span, or that cannot be placed, removes it. Work that was
//     not delivered has no session days ("a planned session that did not happen has no day"); one that has them cannot
//     be read. It falls in the span only by a start day it stores, and with none it is not other work: rule 4 asks for
//     an intervention, and its record says none was delivered (rule 1: delivery "is something other than
//     `not_delivered` or `unknown`"). Work that cannot be placed removes it too: work that may have sessions it does
//     not store, begun before the span; and, unless it was accepted after the span by the rule above, work with no
//     known start whose sessions are after the span, or with no day at all. The number removed counts the episodes
//     whose two phases were complete, where rule 4 was read.
//   * Rule 5: for coach-observed readings, the same coaches before and after (seriesObserverBlockers), and the same
//     time of day (TIMING-4, OD-2026-12-27-005, the reading of the approved bar's requireSameObserversAndTiming; App
//     Overwatch, #3005 comment 8189560774). The rule is copied from lessons.ts seriesTimingBlockers, over every report's
//     clock (8227189384 item 5): every clock in the two phases before 12:00:00 by the gym's clock, or none is; and each
//     phase's median clock within the other's earliest to latest, both included. A reading whose clocks are not known
//     makes the phase TIMING_UNDEFINED (8235173761). A session with only disputed reports gives no reading, but its
//     clocks and coaches count in a phase on a day a reading could have joined it (8233516023; 8243843244): in "before"
//     from the day of its first reading to the first session, a day rule 2 would leave out not included, and in "after"
//     from the last session to the day of its last reading.
//   * A session on two gym days gives no reading and is never placed (8227183934 item 3). One with a day in the
//     episode's candidate span, boundary days included, makes it unusable (SESSION_ON_TWO_DAYS): from the day of its
//     first "before" reading, or from any day when "before" is short, to the day of its last "after" reading, or to
//     section 8's time limit when "after" is short. So an episode it leaves usable is the same wherever the session
//     falls. This is read for each episode by itself, and rule 3 runs after it, unchanged (8243843244).

import type { AdherenceState } from './interventionExecutions';
import { APPROVED_ATHLETE_LESSON_V1 } from './learningPolicyApprovedV1';
import type { ImprovementDirection } from './patterns/inference/singleCase';
import { WELLNESS_SCALE_MAX, WELLNESS_SCALE_MIN } from '../../shared/wellnessScales';

/** Delivered, in the sense of rule 1: anything but `not_delivered` and `unknown`. */
export const DELIVERED_ADHERENCE = ['delivered_as_planned', 'delivered_with_deviations', 'under_delivered'] as const satisfies readonly AdherenceState[];
export const UNDELIVERED_ADHERENCE = ['not_delivered', 'unknown'] as const satisfies readonly AdherenceState[];

/** Why the whole target cannot be read: section 3.2's answer 1. */
export const TARGET_REASONS = [
  'NO_DIRECTION', 'UNREADABLE_TARGET', 'UNREADABLE_READING', 'READINGS_OUT_OF_ORDER', 'UNREADABLE_EXECUTION',
  'UNREADABLE_SESSIONS', // the sessions on two days, or those with only disputed reports, are missing or cannot be read
] as const;
export type TargetReason = (typeof TARGET_REASONS)[number];

/** Why one episode is unusable, in the order they are listed. */
export const EPISODE_REASONS = [
  'OPTION_NOT_RECORDED', // rule 1: no option, or no day it was recorded
  'NOT_DELIVERED', // rule 1: not_delivered or unknown
  'NO_SESSION_DAYS', // rule 1
  'NO_START_DAY', // rule 2: none of its days is known
  'TOO_FEW_BEFORE',
  'TOO_FEW_AFTER',
  'TRIGGER_IN_AFTER', // a rule gap: a reading in "after" is on a day that raised it (8226857496)
  'DAY_SPLIT', // a phase's edge would take part of one day's readings
  'SESSION_ON_TWO_DAYS', // a session on two gym days has a day in the candidate span (8227183934 item 3)
  'OTHER_WORK_NOT_PLACED', // rule 4
  'OTHER_WORK_IN_SPAN', // rule 4
  'CONFOUNDED', // rule 4: the coach's review
  'OBSERVER_UNRECORDED', // rule 5
  'OBSERVERS_DIFFER', // rule 5
  'TIMING_UNDEFINED', // rule 5: a reading in a phase, or a session counted in it, has a clock not known
  'TIMING_DIFFERS', // rule 5: TIMING-4's rule (a) or (b2) fails
  'READING_SHARED', // rule 3
] as const;
export type EpisodeReason = (typeof EPISODE_REASONS)[number];

export interface RecordedOption {
  readonly kind: string;
  readonly lineage: string;
  readonly version: number;
  readonly demandLevel: string | null;
}

export interface EpisodeTarget {
  /** Energy is one gym day's check-in, 1-5 whole; a behaviour is one session's share of chances shown, 0-1. */
  readonly kind: 'energy' | 'behaviour';
  /** The stored direction; null when none is stored, and then nothing is read. */
  readonly better: ImprovementDirection | null;
  /** The gym day the coach chose the target, or null (work picked elsewhere has none). */
  readonly chosenDay: string | null;
  /** Every gym day the coach asked for options on this target. */
  readonly askDays: readonly string[];
  /** A rule gap only: the stored evaluation day and how many gym days, ending on it, raised the gap. */
  readonly trigger: { readonly evaluationDay: string; readonly firingSideDays: number } | null;
}

export interface EpisodeReading {
  readonly day: string;
  readonly value: number;
  /** The coaches who recorded it; null for a check-in. */
  readonly observers: readonly string[] | null;
  /** Each report's gym clock, "HH:MM:SS" (improvementRawFacts.ts); null or absent when any is not known. Read for
   * coach-observed readings only. */
  readonly times?: readonly string[] | null;
}

/** A session whose reports fall on more than one gym day (improvementRawFacts.ts SplitSession). */
export interface EpisodeSplitSession {
  readonly sessionId: string;
  readonly days: readonly string[];
}

/** A session on one gym day whose every attempt is disputed (improvementRawFacts.ts AllDisputedSession). */
export interface EpisodeDisputedSession {
  readonly sessionId: string;
  readonly day: string;
  readonly times: readonly string[] | null;
  readonly observers: readonly string[];
}

export interface EpisodeExecution {
  readonly id: string;
  readonly adherence: AdherenceState;
  readonly startDay: string | null;
  readonly option: RecordedOption | null;
  /** The gym day the option was recorded on the execution. */
  readonly recordedDay: string | null;
  /** The acceptance this work came from, if any. As rule 2's anchor it counts only when its option is the one recorded;
   * its day bounds when the work began whatever option was recorded (7.2). */
  readonly acceptance: { readonly option: RecordedOption; readonly day: string } | null;
  /** One gym day per delivered session: two sessions on one day are two entries. */
  readonly sessionDays: readonly string[];
  readonly confounded: boolean;
}

export interface EpisodeInput {
  readonly target: EpisodeTarget;
  /** Oldest first; for energy, at most one a day. */
  readonly readings: readonly EpisodeReading[];
  readonly executions: readonly EpisodeExecution[];
  /** Both required, as improvementRawFacts.ts always gives them, so none can be missed; empty for energy. */
  readonly splitSessions: readonly EpisodeSplitSession[];
  readonly allDisputedSessions: readonly EpisodeDisputedSession[];
}

/** The arms and values the simulation chooses. None is ratified. */
export interface EpisodeRules {
  readonly rule2: { readonly version: 'strict' } | { readonly version: 'lighter'; readonly lastN: number };
  /** Each reading after must fall within this many days of the last session; null until section 8 sets one. */
  readonly afterWithinDays: number | null;
}

export interface Episode {
  readonly executionId: string;
  readonly option: RecordedOption | null;
  /** The recorded option is the accepted one (kind, lineage, version, demand level), accepted no later than the day of
   * the first session (8226857496, ruling 2), or on any day when the work has no session day. */
  readonly chosenThroughOptions: boolean;
  readonly usable: boolean;
  readonly reasons: readonly EpisodeReason[];
  readonly sessions: number;
  readonly firstSessionDay: string | null;
  readonly lastSessionDay: string | null;
  readonly daysFirstToLast: number | null;
  /** Indexes of the last five readings before the first session, whatever rule 2 leaves out. A listing only: it decides
   * nothing, and where its edge falls inside a day it holds that day's readings in input order. */
  readonly lastFiveBeforeFirstSession: readonly number[];
  /** Indexes into the readings; short when the phase is incomplete. */
  readonly before: readonly number[];
  readonly after: readonly number[];
  readonly beforeValues: readonly number[];
  readonly afterValues: readonly number[];
  readonly spanStart: string | null;
  readonly spanEnd: string | null;
  /** Average before; null unless usable. */
  readonly startingLevel: number | null;
  /** Average after less average before, in the better direction; null unless usable. */
  readonly change: number | null;
}

export interface EpisodesResult {
  readonly state: 'read' | 'unreadable';
  readonly reasons: readonly TargetReason[];
  readonly better: ImprovementDirection | null;
  readonly episodes: readonly Episode[];
  /** Episodes removed by rule 4 (other work, or the coach's `confounded`), which the screen shows: those with both
   * phases complete and a rule 4 reason, whatever else they fail. */
  readonly removedByRule4: number;
}

const BEFORE_POINTS = APPROVED_ATHLETE_LESSON_V1.baselinePoints;
const AFTER_POINTS = APPROVED_ATHLETE_LESSON_V1.afterPoints;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;
const MS_PER_DAY = 86_400_000;

/** A real calendar day: 2026-02-30 is not one. */
function isDay(day: unknown): day is string {
  if (typeof day !== 'string' || !DAY.test(day)) return false;
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
}

const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / MS_PER_DAY;
/** A rule gap only: whether the day is one of the gym days, ending on the evaluation day, that raised it. */
function raisedTheGap(target: EpisodeTarget, day: string): boolean {
  if (!target.trigger) return false;
  const { evaluationDay, firingSideDays } = target.trigger;
  return dayNumber(day) >= dayNumber(evaluationDay) - (firingSideDays - 1) && day <= evaluationDay;
}
const latest = (days: readonly (string | null)[]): string | null => (
  days.reduce<string | null>((last, day) => (day !== null && (last === null || day > last) ? day : last), null)
);
const isWhole = (value: unknown, minimum: number): value is number => Number.isInteger(value) && (value as number) >= minimum;
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const isRecord = (value: unknown): boolean => typeof value === 'object' && value !== null;
/** Not known (null or absent), or a non-empty list of gym clock times. */
const clocksReadable = (times: unknown): boolean => times === undefined || times === null
  || (Array.isArray(times) && times.length > 0 && [...times].every((t) => typeof t === 'string' && CLOCK.test(t)));

function mean(values: readonly number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

/** A gym clock time ("HH:MM:SS") as seconds since midnight (lessons.ts clockSeconds). */
const clockSeconds = (clock: string): number => clock.split(':').reduce((total, part) => total * 60 + Number(part), 0);
const GYM_NOON = clockSeconds('12:00:00');

/** TIMING-4 rule (b2), as lessons.ts mediansWithinEachOther: each side's median within the other side's range, inclusive. */
function mediansWithinEachOther(before: readonly number[], after: readonly number[]): boolean {
  const medianWithin = (of: readonly number[], other: readonly number[]): boolean => {
    const inOrder = [...of].sort((left, right) => left - right);
    // For an even count, the mean of the two middle values, not rounded (a reading can carry several clocks).
    const median = (inOrder[Math.floor((inOrder.length - 1) / 2)] + inOrder[Math.floor(inOrder.length / 2)]) / 2;
    return median >= Math.min(...other) && median <= Math.max(...other);
  };
  return medianWithin(after, before) && medianWithin(before, after);
}

function isOption(option: unknown): option is RecordedOption {
  const o = option as RecordedOption | null;
  return typeof o === 'object' && o !== null && isText(o.kind) && isText(o.lineage) && isWhole(o.version, 1)
    && (o.demandLevel === null || isText(o.demandLevel));
}

const sameOption = (a: RecordedOption, b: RecordedOption): boolean => (
  a.kind === b.kind && a.lineage === b.lineage && a.version === b.version && a.demandLevel === b.demandLevel
);

/** A bad rule value is a caller's bug, not an abstention. */
export function assertEpisodeRules(rules: EpisodeRules): void {
  const version = rules?.rule2?.version;
  if (version !== 'strict' && version !== 'lighter') throw new TypeError('EPISODE_RULES_INVALID: rule2 must be strict or lighter.');
  if (version === 'lighter' && !isWhole((rules.rule2 as { lastN: unknown }).lastN, 0)) {
    throw new TypeError('EPISODE_RULES_INVALID: the lighter rule 2 needs lastN, a whole number of readings, at least 0.');
  }
  if (rules.afterWithinDays !== null && !isWhole(rules.afterWithinDays, 1)) {
    throw new TypeError('EPISODE_RULES_INVALID: afterWithinDays is null or a whole number of days, at least 1.');
  }
}

function targetReasons(input: EpisodeInput): TargetReason[] {
  // A missing part is unreadable, not a thrown error.
  if (!isRecord(input)) return ['UNREADABLE_TARGET'];
  const { target, readings, executions } = input;
  if (!isRecord(target)) return ['UNREADABLE_TARGET'];
  const reasons: TargetReason[] = [];
  if (target.better !== 'increase' && target.better !== 'decrease') reasons.push('NO_DIRECTION');
  const trigger = target.trigger;
  if ((target.kind !== 'energy' && target.kind !== 'behaviour')
    || (target.chosenDay !== null && !isDay(target.chosenDay))
    || !Array.isArray(target.askDays) || !target.askDays.every(isDay)
    || (trigger !== null && (!isDay(trigger?.evaluationDay) || !isWhole(trigger?.firingSideDays, 1)))) {
    reasons.push('UNREADABLE_TARGET');
  }
  const readable = (r: EpisodeReading): boolean => isRecord(r) && isDay(r.day) && clocksReadable(r.times)
    && (r.observers === null || (Array.isArray(r.observers) && r.observers.every((o) => typeof o === 'string')))
    && (target.kind === 'energy'
      ? Number.isInteger(r.value) && r.value >= WELLNESS_SCALE_MIN && r.value <= WELLNESS_SCALE_MAX
      : Number.isFinite(r.value) && r.value >= 0 && r.value <= 1);
  if (!Array.isArray(readings) || !readings.every(readable)) reasons.push('UNREADABLE_READING');
  // Energy is one answer a gym day, so two on a day are out of order too.
  else if (readings.some((r, i) => i > 0 && (r.day < readings[i - 1].day || (target.kind === 'energy' && r.day === readings[i - 1].day)))) {
    reasons.push('READINGS_OUT_OF_ORDER');
  }
  const adherence: readonly string[] = [...DELIVERED_ADHERENCE, ...UNDELIVERED_ADHERENCE];
  if (!Array.isArray(executions) || new Set(executions.map((e) => (isRecord(e) ? e.id : null))).size < executions.length
    || !executions.every((e) => isRecord(e) && isText(e.id)
    && adherence.includes(e.adherence)
    && (e.startDay === null || isDay(e.startDay))
    && (e.option === null || isOption(e.option))
    && (e.recordedDay === null || isDay(e.recordedDay))
    && (e.acceptance === null || (isOption(e.acceptance?.option) && isDay(e.acceptance?.day)))
    && Array.isArray(e.sessionDays) && e.sessionDays.every(isDay)
    && !(e.adherence === 'not_delivered' && e.sessionDays.length > 0)
    && typeof e.confounded === 'boolean')) {
    reasons.push('UNREADABLE_EXECUTION');
  }
  // As improvementRawFacts.ts gives them: two different days or more, a times field on each, and no session listed
  // twice. Spread copies, so that a hole is read as missing and is refused, not skipped (8245827750).
  const { splitSessions, allDisputedSessions } = input;
  if (!Array.isArray(splitSessions) || ![...splitSessions].every((s) => isRecord(s) && isText(s.sessionId)
    && Array.isArray(s.days) && [...s.days].every(isDay) && new Set(s.days).size > 1)
    || !Array.isArray(allDisputedSessions) || ![...allDisputedSessions].every((s) => isRecord(s) && isText(s.sessionId)
    && isDay(s.day) && s.times !== undefined && clocksReadable(s.times)
    && Array.isArray(s.observers) && [...s.observers].every((o: unknown) => typeof o === 'string'))
    || new Set([...splitSessions, ...allDisputedSessions].map((s) => s.sessionId)).size !== splitSessions.length + allDisputedSessions.length) {
    reasons.push('UNREADABLE_SESSIONS');
  }
  return reasons;
}

/** The days that place a piece of work: its session days, and its start day unless a session came before it (then it
 * began by that session, and the start day dates nothing). */
const placedDays = (execution: EpisodeExecution): string[] => {
  const start = execution.startDay;
  const dated = start !== null && (firstOf(execution) ?? start) >= start;
  return [...execution.sessionDays, ...(dated ? [start] : [])].sort();
};

/** The first of its session days, or null. */
const firstOf = (execution: EpisodeExecution): string | null => [...execution.sessionDays].sort()[0] ?? null;

/** Its start day, unless a session came before it or it came before the acceptance the work came from (7.2): then
 * it began on a day not known. */
const knownStart = (execution: EpisodeExecution): string | null => {
  const day = execution.startDay;
  return day !== null && (firstOf(execution) ?? day) >= day && (execution.acceptance?.day ?? day) <= day ? day : null;
};

/**
 * The day of the acceptance the work came from, unless a session came on a day before it: the work began on it or
 * later ("Starting the work is a separate act, later than accepting", 7.2). Its record's own day bounds nothing:
 * route 10 records sessions already held, and every execution was started (startExecution), on a day it may not store.
 */
const acceptedBefore = (execution: EpisodeExecution): string | null => {
  const day = execution.acceptance?.day ?? null;
  return day !== null && (firstOf(execution) ?? day) >= day ? day : null;
};

/** True when cutting `indexes` before position `at` puts readings of one day on both sides. */
const splitsDay = (readings: readonly EpisodeReading[], indexes: readonly number[], at: number): boolean => (
  at > 0 && at < indexes.length && readings[indexes[at - 1]].day === readings[indexes[at]].day
);

/** Indexes rule 2 leaves out of "before" for one execution, or null when none of its days is known. */
function leftOut(
  input: EpisodeInput,
  rules: EpisodeRules,
  execution: EpisodeExecution,
  firstSessionDay: string,
  chosenThroughOptions: boolean,
): Set<number> | null {
  const { target, readings } = input;
  const out = new Set<number>();
  readings.forEach((r, i) => {
    if (raisedTheGap(target, r.day)) out.add(i);
  });
  const lastAsk = latest(target.askDays.filter((day) => day <= firstSessionDay));
  // Choosing the target is asking for options on it (section 5), so it too counts only up to the first session.
  const chosenDay = target.chosenDay !== null && target.chosenDay <= firstSessionDay ? target.chosenDay : null;
  const handPickedDay = chosenThroughOptions ? null : execution.recordedDay;
  if (rules.rule2.version === 'strict') {
    const anchor = latest([chosenDay, lastAsk, chosenThroughOptions ? execution.acceptance!.day : handPickedDay]);
    if (anchor === null) return null;
    readings.forEach((r, i) => {
      if (r.day <= anchor) out.add(i);
    });
    return out;
  }
  // Lighter. Other work, delivered or not known to be undelivered, that surely began before this one's known start
  // makes this a second option. Where the order is not known, both sets are left out (see the header).
  const others = input.executions.filter((other) => other.id !== execution.id);
  const mine = knownStart(execution);
  const earlier = mine !== null && others.some((other) => other.adherence !== 'not_delivered'
    && (knownStart(other) ?? firstOf(other) ?? mine) < mine);
  const unsure = !earlier && others.some((other) => {
    const began = placedDays(other)[0] ?? null;
    if (began !== null && began <= (mine ?? firstSessionDay)) return true;
    const bound = acceptedBefore(other);
    return knownStart(other) === null && (bound === null || bound <= (mine ?? firstSessionDay));
  });
  const n = rules.rule2.lastN;
  const lastN = (anchor: string | null): Set<number> | null => {
    if (anchor === null) return null;
    const upTo = readings.flatMap((r, i) => (r.day <= anchor && r.day < firstSessionDay ? [i] : []));
    let cut = Math.max(0, upTo.length - n);
    while (splitsDay(readings, upTo, cut)) cut -= 1;
    return new Set(upTo.slice(cut));
  };
  // An ask, or the chosen day, on the first session day may have come after that session. The strict rule counts it,
  // which fails closed; here the later anchor is not the cautious one, so what either anchor leaves out goes.
  const askBefore = latest(target.askDays.filter((day) => day < firstSessionDay));
  const chosenBefore = chosenDay !== null && chosenDay < firstSessionDay ? chosenDay : null;
  const asFirst = target.trigger ? [new Set<number>()]
    : [latest([chosenDay, lastAsk, handPickedDay]), latest([chosenBefore, askBefore, handPickedDay])].map(lastN);
  const asSecond = (chosenThroughOptions ? [lastAsk, askBefore] : [execution.recordedDay]).map(lastN);
  const sets = earlier ? asSecond : unsure ? [...asFirst, ...asSecond] : asFirst;
  if (sets.some((set) => set === null)) return null;
  for (const set of sets) set?.forEach((i) => out.add(i));
  return out;
}

/** Rules 1, 2, 4 and 5 for one execution; rule 3 needs every episode and is applied after. */
function readEpisode(input: EpisodeInput, rules: EpisodeRules, execution: EpisodeExecution): Episode {
  const { target, readings } = input;
  const reasons: EpisodeReason[] = [];
  const option = execution.option;
  if (option === null || execution.recordedDay === null) reasons.push('OPTION_NOT_RECORDED');
  if (!(DELIVERED_ADHERENCE as readonly string[]).includes(execution.adherence)) reasons.push('NOT_DELIVERED');
  const sessionDays = [...execution.sessionDays].sort();
  // An acceptance after the first session does not make the work chosen through "Show options" (8226857496, ruling 2).
  const chosenThroughOptions = option !== null && execution.acceptance !== null && sameOption(execution.acceptance.option, option)
    && (sessionDays.length === 0 || execution.acceptance.day <= sessionDays[0]);
  const empty = {
    executionId: execution.id,
    option,
    chosenThroughOptions,
    sessions: sessionDays.length,
    lastFiveBeforeFirstSession: [] as number[],
    before: [] as number[],
    after: [] as number[],
    spanStart: null,
    spanEnd: null,
    startingLevel: null,
    change: null,
  };
  const finish = (fields: Partial<Episode>): Episode => {
    const ordered = EPISODE_REASONS.filter((reason) => reasons.includes(reason));
    const episode = { ...empty, firstSessionDay: null, lastSessionDay: null, daysFirstToLast: null, ...fields };
    return {
      ...episode,
      usable: ordered.length === 0,
      reasons: ordered,
      beforeValues: episode.before.map((i) => readings[i].value),
      afterValues: episode.after.map((i) => readings[i].value),
    } as Episode;
  };
  if (sessionDays.length === 0) {
    reasons.push('NO_SESSION_DAYS');
    if (execution.confounded) reasons.push('CONFOUNDED');
    return finish({});
  }
  const first = sessionDays[0];
  const last = sessionDays[sessionDays.length - 1];
  const sessionFields = { firstSessionDay: first, lastSessionDay: last, daysFirstToLast: dayNumber(last) - dayNumber(first) };
  const indexes = readings.map((_, i) => i);
  const lastFiveBeforeFirstSession = indexes.filter((i) => readings[i].day < first).slice(-BEFORE_POINTS);
  const left = leftOut(input, rules, execution, first, chosenThroughOptions);
  if (left === null) reasons.push('NO_START_DAY');
  const canBefore = left === null ? [] : indexes.filter((i) => readings[i].day < first && !left.has(i));
  const before = canBefore.slice(-BEFORE_POINTS);
  const canAfter = indexes.filter((i) => readings[i].day > last
    && (rules.afterWithinDays === null || dayNumber(readings[i].day) - dayNumber(last) <= rules.afterWithinDays));
  const after = canAfter.slice(0, AFTER_POINTS);
  if (left !== null && before.length < BEFORE_POINTS) reasons.push('TOO_FEW_BEFORE');
  if (after.length < AFTER_POINTS) reasons.push('TOO_FEW_AFTER');
  if (after.some((i) => raisedTheGap(target, readings[i].day))) reasons.push('TRIGGER_IN_AFTER');
  const daySplit = splitsDay(readings, canBefore, canBefore.length - BEFORE_POINTS) || splitsDay(readings, canAfter, AFTER_POINTS);
  if (daySplit) reasons.push('DAY_SPLIT');
  // The candidate span (see the header): placing the session on a day outside it changes nothing here.
  const from = before.length === BEFORE_POINTS ? readings[before[0]].day : null;
  const to = after.length === AFTER_POINTS ? readings[after[AFTER_POINTS - 1]].day : null;
  const inCandidateSpan = (day: string): boolean => (from === null || day >= from) && (to !== null ? day <= to
    : rules.afterWithinDays === null || dayNumber(day) - dayNumber(last) <= rules.afterWithinDays);
  if (input.splitSessions.some((s) => s.days.some(inCandidateSpan))) reasons.push('SESSION_ON_TWO_DAYS');
  if (execution.confounded) reasons.push('CONFOUNDED');
  const phases = { ...sessionFields, lastFiveBeforeFirstSession, before, after };
  if (before.length < BEFORE_POINTS || after.length < AFTER_POINTS) return finish(phases);

  const spanStart = readings[before[0]].day;
  const spanEnd = readings[after[after.length - 1]].day;
  for (const other of input.executions) {
    if (other.id === execution.id) continue;
    const days = placedDays(other);
    const mayHaveSessions = other.adherence !== 'not_delivered';
    if (!mayHaveSessions && days.length === 0) continue;
    const bound = acceptedBefore(other);
    if (days.length === 0) {
      if (bound === null || bound <= spanEnd) reasons.push('OTHER_WORK_NOT_PLACED');
    } else if (days[0] <= spanEnd && days[days.length - 1] >= spanStart) reasons.push('OTHER_WORK_IN_SPAN');
    else if ((mayHaveSessions && other.sessionDays.length === 0 && days[0] < spanStart)
      || (knownStart(other) === null && days[0] > spanEnd && (bound === null || bound <= spanEnd))) reasons.push('OTHER_WORK_NOT_PLACED');
  }
  // Rule 5 on a split day would read whichever of its readings the input order put in the phase.
  if (target.kind === 'behaviour' && !daySplit) {
    // A session with only disputed reports joins a phase on a day a reading there could have joined it (8243843244).
    const leftOutDay = (day: string): boolean => {
      const at = readings.filter((r) => r.day <= day).length;
      const placed = [...readings.slice(0, at), { day, value: 0, observers: null }, ...readings.slice(at)];
      return leftOut({ ...input, readings: placed }, rules, execution, first, chosenThroughOptions)?.has(at) ?? true;
    };
    type Mark = EpisodeReading | EpisodeDisputedSession;
    const marks = (side: readonly number[], joins: (day: string) => boolean): Mark[] => [
      ...side.map((i) => readings[i]), ...input.allDisputedSessions.filter((s) => joins(s.day)),
    ];
    const marksBefore = marks(before, (day) => day >= spanStart && day < first && !leftOutDay(day));
    const marksAfter = marks(after, (day) => day > last && day <= spanEnd);
    const phase = [...marksBefore, ...marksAfter];
    const named = (coach: string) => coach.trim().length > 0;
    if (!phase.every((m) => m.observers !== null && m.observers.length > 0 && m.observers.every(named))) {
      reasons.push('OBSERVER_UNRECORDED');
    }
    const coaches = (side: readonly Mark[]) => new Set(side.flatMap((m) => (m.observers ?? []).filter(named)));
    const coachesBefore = coaches(marksBefore);
    const coachesAfter = coaches(marksAfter);
    if (coachesBefore.size !== coachesAfter.size || [...coachesBefore].some((coach) => !coachesAfter.has(coach))) {
      reasons.push('OBSERVERS_DIFFER');
    }
    // TIMING-4, as lessons.ts seriesTimingBlockers, on every clock of the same two phases.
    if (!phase.every((m) => Array.isArray(m.times))) reasons.push('TIMING_UNDEFINED');
    else {
      const clocks = (side: readonly Mark[]) => side.flatMap((m) => (m.times as string[]).map(clockSeconds));
      const [clocksBefore, clocksAfter] = [clocks(marksBefore), clocks(marksAfter)];
      const sameHalfOfDay = new Set([...clocksBefore, ...clocksAfter].map((clock) => clock < GYM_NOON)).size === 1;
      if (!(sameHalfOfDay && mediansWithinEachOther(clocksBefore, clocksAfter))) reasons.push('TIMING_DIFFERS');
    }
  }
  if (reasons.length > 0) return finish({ ...phases, spanStart, spanEnd });
  const startingLevel = mean(before.map((i) => readings[i].value));
  const rise = mean(after.map((i) => readings[i].value)) - startingLevel;
  return finish({ ...phases, spanStart, spanEnd, startingLevel, change: target.better === 'decrease' ? 0 - rise : rise });
}

export function buildEpisodes(input: EpisodeInput, rules: EpisodeRules): EpisodesResult {
  assertEpisodeRules(rules);
  const reasons = targetReasons(input);
  if (reasons.length > 0) {
    return { state: 'unreadable', reasons, better: null, episodes: [], removedByRule4: 0 };
  }
  const read = input.executions.map((execution) => readEpisode(input, rules, execution));
  // Rule 3: a reading two otherwise usable episodes would use makes both unusable.
  const uses = new Map<number, number>();
  for (const episode of read.filter((e) => e.usable)) {
    for (const i of [...episode.before, ...episode.after]) uses.set(i, (uses.get(i) ?? 0) + 1);
  }
  const episodes = read.map((episode) => (
    episode.usable && [...episode.before, ...episode.after].some((i) => (uses.get(i) ?? 0) > 1)
      ? { ...episode, usable: false, reasons: ['READING_SHARED'] as EpisodeReason[], startingLevel: null, change: null }
      : episode
  ));
  const rule4: readonly EpisodeReason[] = ['OTHER_WORK_NOT_PLACED', 'OTHER_WORK_IN_SPAN', 'CONFOUNDED'];
  return {
    state: 'read',
    reasons: [],
    better: input.target.better,
    episodes,
    // Rule 4 is read only once both phases are complete; a confounded episode too short to read is not counted.
    removedByRule4: episodes.filter((e) => e.before.length === BEFORE_POINTS && e.after.length === AFTER_POINTS
      && e.reasons.some((reason) => rule4.includes(reason))).length,
  };
}
