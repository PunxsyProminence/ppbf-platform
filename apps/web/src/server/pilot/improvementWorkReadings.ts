/**
 * Readings around each piece of work (ALGO-IMPROVE slice 8; docs/current/SHADOW_IMPROVE_DESIGN.md sections 4.1, 4.2, 4.5 and
 * 7.2; App Overwatch 8281217221, 8281330162 and 8281437526 on #3005). Pure: improvementWorkReadingsLoader.ts reads the rows
 * in one snapshot and this cuts them into pieces of work. Staff only: nothing here may join an athlete's or a parent's answer.
 *
 * WHOSE REPORTS COUNT. The lesson path's rule (patterns/lessonCalibration.ts), for each piece of work on its own. The start is
 * the gym's midnight that begins its first delivered session's day. The baseline reaches back as a lesson's does: 84 gym days
 * from the last session wholly before the start (lessonBaselineWindows). A report counts for a piece only when it counts in
 * every window the record leaves open, is in no session begun before the window, and is in no held attempt. With no bar in
 * force nothing counts. A report that does not count still blocks: a session it puts on two days gives no reading. It never
 * adds to a share, and its session is listed with its day and the reason. So is a session whose only reports are failed
 * captures, which is no evidence at all. A session on two days gives no setting sighting either (8284867659).
 *
 * ONE RUN FOR EACH PIECE (8281437526). Each piece's episode comes from a buildEpisodes run on the reports that count for it,
 * and the other work enters every run. After the runs the kept episodes are compared. A session that two otherwise usable
 * kept episodes use makes both unusable (READING_SHARED), as one run would say. Rule 4's count is read from the kept episodes.
 *
 * NEVER GIVEN. No change, average, rate or order (section 8 holds them back): an episode's `startingLevel` and `change` are
 * not copied. The option is named by the gym's own library, and nothing says which option is better.
 */

import { gymDayIso, parseInstantAsGymTime } from '../../lib/gymTime';
import {
  buildEpisodes, type Episode, type EpisodeExecution, type EpisodeReason, type EpisodeRules, type EpisodeTarget, type TargetReason,
} from './improvementEpisodes';
import { behaviourReadings, type ImprovementReading, type ReadingReason, type SettingReason, type SettingStanding, type WorkCosts } from './improvementRawFacts';
import type { ObserverCalibrationBar } from './learningPolicies';
import { APPROVED_ATHLETE_LESSON_V1 } from './learningPolicyApprovedV1';
import { lessonBaselineWindows } from './lessonTestedRange';
import { admitObservations } from './patterns/evidence';
import { assessLessonCalibration } from './patterns/lessonCalibration';
import type { BehaviourObservation } from './patterns/types';

/** Rule 2 as 4.1 writes it, and no time limit on "after": section 8 has set none. */
export const WORK_READING_RULES: EpisodeRules = Object.freeze({ rule2: Object.freeze({ version: 'strict' as const }), afterWithinDays: null });

/** Why a session with reports gives no reading. */
export const NOT_COUNTED_REASONS = [
  'NO_CHECK_IN_FORCE', // the gym has not switched its check of the coaches on
  'NO_SESSION_BEFORE_WORK', // no coached session before the work, so the coaches cannot be checked for it
  'BEFORE_CHECK_WINDOW', // older than the 84 gym days the check reaches back
  'COACHES_NOT_CHECKED', // its coaches have not marked the same chances often enough
  'ATTEMPT_HELD', // a coach whose reports do not count disagreed
  'ALL_DISPUTED', // the coaches who count disagree on every chance
  'ON_TWO_DAYS', // its reports are on two gym days
  'CAPTURE_FAILED', // every report of it was saved as a failed capture: it is no evidence, and is only listed (8284867659)
] as const;
export type NotCountedReason = (typeof NOT_COUNTED_REASONS)[number];

export interface WorkExecution extends EpisodeExecution {
  readonly trainedSettingKey: string | null;
  readonly actualExposure: Readonly<Record<string, unknown>> | null;
  readonly plannedExposure: Readonly<Record<string, unknown>> | null;
}

export interface WorkRecord {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly behaviourKey: string;
  /** The read's instant. */
  readonly asOf: string;
  readonly target: EpisodeTarget;
  /** This athlete's reports of the behaviour. */
  readonly reports: readonly BehaviourObservation[];
  /** Every athlete's reports of it in this gym: they judge the coach pairs, and nothing else reads them. */
  readonly gymReports: readonly BehaviourObservation[];
  readonly calibration: ObserverCalibrationBar | null;
  readonly executions: readonly WorkExecution[];
}

export interface UncountedSession {
  readonly sessionId: string;
  readonly days: readonly string[];
  readonly reasons: readonly NotCountedReason[];
}

export interface KeptPiece {
  readonly execution: WorkExecution;
  readonly episode: Episode;
  /** The readings of this piece's own run: the episode's indexes point into them. */
  readonly readings: readonly ImprovementReading[];
  readonly uncounted: readonly UncountedSession[];
  /** The reports that count for this piece. */
  readonly counted: readonly BehaviourObservation[];
  /**
   * What the setting is read from: the reports that count, and every report of a session on two days. settingStanding then
   * sees such a session as it is, gives no sighting from it, and keeps the standing from `practice_only` (8284867659 point 1).
   */
  readonly settingReports: readonly BehaviourObservation[];
}

export type WorkEpisodes =
  | {
    readonly state: 'read';
    /** Whether the gym's check of the coaches is in force: said whatever the sessions say (8284867659 point 4). */
    readonly checkInForce: boolean;
    readonly pieces: readonly KeptPiece[];
    readonly removedByRule4: number;
  }
  | { readonly state: 'unreadable'; readonly checkInForce: boolean; readonly reasons: readonly (TargetReason | ReadingReason)[] };

const firstDay = (days: readonly string[]): string | null => [...days].sort()[0] ?? null;

/** For each of this athlete's admitted person reports, why it does not count for work begun on `startDay`: none when it counts. */
function whyNotCounted(record: WorkRecord, startDay: string): ReadonlyMap<string, readonly NotCountedReason[]> {
  const scope = { organizationId: record.organizationId, athleteId: record.athleteId, behaviourKey: record.behaviourKey };
  const coded = admitObservations(scope, record.reports, record.asOf).admitted;
  const people = coded.filter((report) => report.interpretation === 'human_observed');
  const every = (reason: NotCountedReason) => new Map(people.map((report) => [report.observationId, [reason]]));
  if (!record.calibration) return every('NO_CHECK_IN_FORCE');
  const start = parseInstantAsGymTime(`${startDay}T00:00:00`)?.toISOString();
  const windows = start === undefined ? [] : lessonBaselineWindows(coded, start);
  if (start === undefined || windows.length === 0) return every('NO_SESSION_BEFORE_WORK');
  const why = new Map(people.map((report) => [report.observationId, new Set<NotCountedReason>()]));
  for (const { baselineFrom } of windows) {
    const judged = assessLessonCalibration({
      ...scope, observations: record.reports, calibrationReadings: record.gymReports, calibration: record.calibration,
      baselineFrom, interventionStart: start, asOf: record.asOf,
    });
    // A session begun before the window is left out whole, as the lesson path leaves it out (lessonJudgement.ts cannotCount).
    const begunBefore = new Set(coded.filter((report) => Date.parse(report.observedAt) < Date.parse(baselineFrom)).map((report) => report.sessionId));
    const held = new Set(judged.held.flatMap((attempt) => attempt.observationIds));
    for (const report of people) {
      const verdict = begunBefore.has(report.sessionId) ? undefined : judged.verdicts.get(report.observationId);
      const reasons = why.get(report.observationId)!;
      if (verdict === undefined) reasons.add('BEFORE_CHECK_WINDOW');
      else if (verdict !== 'counting') reasons.add('COACHES_NOT_CHECKED');
      if (held.has(report.observationId)) reasons.add('ATTEMPT_HELD');
    }
  }
  return new Map([...why].map(([id, reasons]) => [id, [...reasons]]));
}

const asEpisodeExecution = (execution: WorkExecution): EpisodeExecution => ({
  id: execution.id, adherence: execution.adherence, startDay: execution.startDay, recordedDay: execution.recordedDay,
  option: execution.option && { ...execution.option },
  acceptance: execution.acceptance && { option: { ...execution.acceptance.option }, day: execution.acceptance.day },
  sessionDays: [...execution.sessionDays], confounded: execution.confounded,
});

/** Every piece of work's episode, each from its own run, then rule 3 across the runs. */
export function workEpisodes(record: WorkRecord): WorkEpisodes {
  const { organizationId, athleteId, behaviourKey, asOf } = record;
  const full = behaviourReadings({ organizationId, athleteId, behaviourKey, reports: record.reports, asOf });
  const checkInForce = record.calibration !== null;
  if (full.state !== 'read') return Object.freeze({ state: 'unreadable' as const, checkInForce, reasons: full.reasons });
  const split = new Set(full.splitSessions.map((session) => session.sessionId));
  const executions = record.executions.map(asEpisodeExecution);
  const withDay = [
    ...full.readings.map((reading) => [reading.sessionId as string, reading.day] as const),
    ...full.allDisputedSessions.map((session) => [session.sessionId, session.day] as const),
  ];
  const splitReports = record.reports.filter((report) => split.has(report.sessionId));
  // A session with a failed capture (patterns/evidence.ts SOURCE_QUALITY_FAIL) and no admitted report, listed by the days of
  // its failed captures. Every admitted session is a reading, on two days or all disputed. Through the loader the rest of
  // such a session can only be more failed captures: liveRows drops a replaced row, and every stored row is a person's.
  const placed = new Set([...withDay.map(([sessionId]) => sessionId), ...split]);
  const failed = new Set(full.leftOut.filter((entry) => entry.reason === 'SOURCE_QUALITY_FAIL').map((entry) => entry.observationId));
  const failedDays = new Map<string, Set<string>>();
  for (const report of record.reports) {
    const day = gymDayIso(report.observedAt);
    if (!failed.has(report.observationId) || placed.has(report.sessionId) || day === null) continue;
    failedDays.set(report.sessionId, (failedDays.get(report.sessionId) ?? new Set()).add(day));
  }
  const failedOnly = [...failedDays].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([sessionId, days]) => ({ sessionId, days: [...days].sort(), reasons: ['CAPTURE_FAILED' as const] }));

  const runs = record.executions.map((execution, index) => {
    const start = firstDay(execution.sessionDays);
    const why = start === null ? null : whyNotCounted(record, start);
    const reports = why === null ? [] : record.reports.filter((report) => why.get(report.observationId)?.length === 0);
    const counted = behaviourReadings({ organizationId, athleteId, behaviourKey, asOf, reports });
    if (counted.state !== 'read') return { unreadable: counted.reasons, piece: null };
    const readings = counted.readings.filter((reading) => !split.has(reading.sessionId as string));
    const disputed = counted.allDisputedSessions.filter((session) => !split.has(session.sessionId));
    const run = buildEpisodes({
      target: record.target,
      readings: readings.map((reading) => ({
        day: reading.day, value: reading.value, observers: [...(reading.observers ?? [])], times: reading.times === null ? null : [...reading.times],
      })),
      executions,
      splitSessions: full.splitSessions.map((session) => ({ sessionId: session.sessionId, days: [...session.days] })),
      allDisputedSessions: disputed.map((session) => ({
        sessionId: session.sessionId, day: session.day, times: session.times === null ? null : [...session.times], observers: [...session.observers],
      })),
    }, WORK_READING_RULES);
    if (run.state !== 'read') return { unreadable: run.reasons, piece: null };
    const shown = new Set(readings.map((reading) => reading.sessionId));
    const allDisputed = new Set(disputed.map((session) => session.sessionId));
    const reasonsOf = (sessionId: string): NotCountedReason[] => (allDisputed.has(sessionId) ? ['ALL_DISPUTED'] : [...new Set(
      record.reports.filter((report) => report.sessionId === sessionId).flatMap((report) => why?.get(report.observationId) ?? []),
    )].sort());
    const uncounted: UncountedSession[] = why === null ? [] : [
      ...full.splitSessions.map((session) => ({ sessionId: session.sessionId, days: [...session.days], reasons: ['ON_TWO_DAYS' as const] })),
      ...withDay.filter(([sessionId]) => !shown.has(sessionId)).map(([sessionId, day]) => ({ sessionId, days: [day], reasons: reasonsOf(sessionId) })),
      ...failedOnly,
    ];
    const settingReports = [...reports.filter((report) => !split.has(report.sessionId)), ...splitReports];
    return { unreadable: null, piece: { execution, episode: run.episodes[index], readings, uncounted, counted: reports, settingReports } };
  });
  const unreadable = [...new Set(runs.flatMap((run) => run.unreadable ?? []))];
  if (unreadable.length > 0) return Object.freeze({ state: 'unreadable' as const, checkInForce, reasons: unreadable });

  // Rule 3 across the kept episodes only (8281437526). Each run also applied it against the other pieces as that run saw them;
  // an episode it marked READING_SHARED was otherwise usable there, so it is judged again here. No level or change is kept.
  const kept = runs.map((run) => run.piece!);
  const sessionsOf = ({ episode, readings }: KeptPiece) => new Set([...episode.before, ...episode.after].map((i) => readings[i].sessionId));
  const open = kept.filter(({ episode }) => episode.usable || (episode.reasons.length === 1 && episode.reasons[0] === 'READING_SHARED'));
  const uses = new Map<string | null, number>();
  for (const piece of open) for (const sessionId of sessionsOf(piece)) uses.set(sessionId, (uses.get(sessionId) ?? 0) + 1);
  const pieces = kept.map((piece): KeptPiece => {
    const episode = { ...piece.episode, startingLevel: null, change: null };
    if (!open.includes(piece)) return { ...piece, episode };
    const shared = [...sessionsOf(piece)].some((sessionId) => (uses.get(sessionId) ?? 0) > 1);
    return { ...piece, episode: { ...episode, usable: !shared, reasons: shared ? ['READING_SHARED'] : [] } };
  });
  const rule4: readonly EpisodeReason[] = ['OTHER_WORK_NOT_PLACED', 'OTHER_WORK_IN_SPAN', 'CONFOUNDED'];
  return Object.freeze({
    state: 'read' as const,
    checkInForce,
    pieces: Object.freeze(pieces),
    removedByRule4: pieces.filter(({ episode }) => episode.before.length === APPROVED_ATHLETE_LESSON_V1.baselinePoints
      && episode.after.length === APPROVED_ATHLETE_LESSON_V1.afterPoints && episode.reasons.some((reason) => rule4.includes(reason))).length,
  });
}

/** A hold by its kind and days, a restriction by its days: never a reason or a medical detail. Null `toDay`: not ended. */
export interface DaySpan {
  readonly kind?: string;
  readonly fromDay: string;
  readonly toDay: string | null;
}

/** The setting reasons this read adds to slice 6's. */
export const WORK_SETTING_REASONS = [
  // Read over every report of the athlete's, counted or not, the standing is not practice_only (8191315834; 8285340808).
  'NOT_COUNTED_DIFFER',
] as const;
export type WorkSettingReason = SettingReason | (typeof WORK_SETTING_REASONS)[number];
export type WorkSetting =
  | { readonly standing: 'shown_elsewhere'; readonly sightings: readonly { readonly day: string; readonly setting: string }[] }
  | { readonly standing: 'practice_only' }
  | { readonly standing: 'not_known'; readonly reasons: readonly WorkSettingReason[] };

/**
 * A piece's setting (3.1). Sightings come from the reports that count only, as `counted` was read (settingReports). But
 * practice_only says no report shows the wanted side in another setting, so it stands only where the same question over
 * every report of the athlete's, counted or not, also gives it. Otherwise it is not known, with its own reason (8285340808).
 */
export function workSetting(counted: SettingStanding, everyReport: () => SettingStanding): WorkSetting {
  if (counted.standing !== 'practice_only' || everyReport().standing === 'practice_only') return counted;
  return Object.freeze({ standing: 'not_known' as const, reasons: Object.freeze(['NOT_COUNTED_DIFFER' as const]) });
}

export interface PieceFacts {
  readonly optionName: string | null;
  readonly costs: WorkCosts;
  readonly setting: WorkSetting | null;
  readonly holds: readonly DaySpan[];
  readonly restrictions: readonly DaySpan[];
}

/** The readings listed before the work: the last five before its first session, with what rule 2 kept (4.2). */
const listedBefore = (episode: Episode): number[] => [...new Set([...episode.lastFiveBeforeFirstSession, ...episode.before])].sort((a, b) => a - b);

/**
 * The days the piece is read around: from its first reading listed, or the fifth session before it with a day, counted or
 * not, to the last such after it. A session that does not count is listed where a full reading would have reached. A
 * session of failed captures only could never be a reading: it is listed inside these days and never sets them.
 */
export function pieceDays({ episode, readings, uncounted }: KeptPiece): { readonly fromDay: string; readonly toDay: string } | null {
  const first = episode.firstSessionDay;
  const last = episode.lastSessionDay;
  if (first === null || last === null) return null;
  const sessions = [...readings.map((reading) => [reading.day]), ...uncounted
    .filter((session) => !session.reasons.includes('CAPTURE_FAILED')).map((session) => [...session.days].sort())];
  const before = sessions.map((days) => days[days.length - 1]).filter((day) => day < first).sort().slice(-APPROVED_ATHLETE_LESSON_V1.baselinePoints);
  const after = sessions.map((days) => days[0]).filter((day) => day > last).sort().slice(0, APPROVED_ATHLETE_LESSON_V1.afterPoints);
  const days = [first, last, ...before, ...after, ...[...listedBefore(episode), ...episode.after].map((i) => readings[i].day)].sort();
  return { fromDay: days[0], toDay: days[days.length - 1] };
}

const overlaps = (span: DaySpan, days: { fromDay: string; toDay: string }): boolean => span.fromDay <= days.toDay && (span.toDay === null || span.toDay >= days.fromDay);

/**
 * The sessions on two days that refused the piece (SESSION_ON_TWO_DAYS), listed wherever they fall (8284867659 point 3).
 * improvementEpisodes.ts refuses an episode for one with a day in its candidate span: from its first "before" reading, or
 * from any day when "before" is short, to its last "after" reading, or, with no time limit on "after" (WORK_READING_RULES),
 * to any day when "after" is short. So a piece not refused has none in its span, and this is empty for it.
 */
function refusedBy({ episode, readings, uncounted }: KeptPiece): ReadonlySet<UncountedSession> {
  const from = episode.before.length === APPROVED_ATHLETE_LESSON_V1.baselinePoints ? readings[episode.before[0]].day : null;
  const to = episode.after.length === APPROVED_ATHLETE_LESSON_V1.afterPoints ? readings[episode.after[episode.after.length - 1]].day : null;
  return new Set(uncounted.filter((session) => session.reasons.includes('ON_TWO_DAYS')
    && session.days.some((day) => (from === null || day >= from) && (to === null || day <= to))));
}

/** One piece of work as the route gives it: only the listed fields. */
export function pieceOfWork(piece: KeptPiece, facts: PieceFacts) {
  const { execution, episode, readings } = piece;
  const days = pieceDays(piece);
  const refusing = refusedBy(piece);
  const dated = (i: number) => ({ day: readings[i].day, value: readings[i].value, chances: readings[i].chances, shown: readings[i].shown });
  const phaseOf = (sessionDays: readonly string[]) => (sessionDays.every((day) => day < episode.firstSessionDay!) ? 'before'
    : sessionDays.every((day) => day > episode.lastSessionDay!) ? 'after' : 'during');
  const { setting } = facts;
  return {
    execution_id: execution.id,
    option: execution.option && {
      kind: execution.option.kind, lineage: execution.option.lineage, version: execution.option.version,
      demand_level: execution.option.demandLevel, name: facts.optionName,
    },
    chosen_through_options: episode.chosenThroughOptions,
    usable: episode.usable,
    reasons: [...episode.reasons],
    session_days: [...execution.sessionDays].sort(),
    // Null where rule 2 had no day to apply (NO_START_DAY): it left nothing out, and nothing was kept.
    before: listedBefore(episode).map((i) => ({ ...dated(i), left_out_by_rule_2: episode.reasons.includes('NO_START_DAY') ? null : !episode.before.includes(i) })),
    after: episode.after.map(dated),
    sessions_without_reading: days === null ? [] : piece.uncounted
      .filter((session) => refusing.has(session) || session.days.some((day) => day >= days.fromDay && day <= days.toDay))
      .map((session) => ({ days: [...session.days], phase: phaseOf(session.days), reasons: [...session.reasons] })),
    costs: facts.costs,
    setting: setting && (setting.standing === 'shown_elsewhere' ? { standing: setting.standing, sightings: setting.sightings.map((s) => ({ ...s })) }
      : setting.standing === 'not_known' ? { standing: setting.standing, reasons: [...setting.reasons] } : { standing: setting.standing }),
    holds: days === null ? [] : facts.holds.filter((hold) => overlaps(hold, days)).map((hold) => ({ kind: hold.kind ?? null, from_day: hold.fromDay, to_day: hold.toDay })),
    restrictions: days === null ? [] : facts.restrictions.filter((span) => overlaps(span, days)).map((span) => ({ from_day: span.fromDay, to_day: span.toDay })),
  };
}
export type PieceOfWork = ReturnType<typeof pieceOfWork>;
