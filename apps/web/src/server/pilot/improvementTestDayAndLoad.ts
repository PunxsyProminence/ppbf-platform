/**
 * Raw facts around a piece of work, second part, PR 2b (ALGO-IMPROVE slice 7, docs/current/SHADOW_IMPROVE_DESIGN.md
 * sections 3.1 and 4.2; App Overwatch 8226800880, 8227065640, 8227183934 items 7 to 9 and 8252343788 on #3005). Pure:
 * stored rows in, facts out. No query and no clock; improvementOtherRawFacts.ts reads the rows and calls it.
 *
 * TEST-DAY CHANGE (testDayChanges). For each test and side (the 505 stores a left and a right on one day): the results
 * on the latest test day before the first session day, and on the FIRST test day after the last, of those recorded by
 * asOf (8252343788: a later day also holds the training done since). A result on or between the session days is on
 * neither side, and its day is listed. When one result
 * on each side has one protocol version and one unit, the difference is buildRetestPairs' own: more or less by an
 * amount, the same, not compared (two methods) or not computed (the shuttle). Otherwise each cause is named and the
 * dated results stay; with results on both days, every cause is named. A later day is never searched for a better one; the days of later results are
 * listed, with no difference. Beside each result, the height in force that day: the latest not replaced, measured on or before it and
 * recorded by asOf, with its own date (two on one day: the one recorded last, and in the same millisecond the one given
 * first, as athleteHeights.ts reads them); else none. No growth label (OD-2026-10-17-026 1(b)).
 *
 * LOAD WITH CHECK-IN FLAGS (loadWithCheckIns). One read anchored on the work's last delivered session day, with slice 6's
 * read checks. Its five weeks, each with its days and coverage; a week's load is stated only when every attended
 * session is rated, or as 0 for a marked rest week with nothing attended (a `logged` week may miss a quarter of its
 * ratings). Work that began before the first of the five weeks is named with the two dates. Energy and soreness, each:
 * wellnessTrend's decline flag over its two windows, with averages and counts, or not known.
 *
 * WHAT IT NEVER SAYS. No score, order, ratio or "rose"; never better, worse or caused by training; a difference is
 * never said to be bigger than test error (no smallest real change is established, assessmentResults.ts header).
 *
 * REFUSED BY NAME, THE WHOLE ANSWER (item 9): a row of another gym or athlete, a row that cannot be read, two rows
 * with one id or for one week, a week's row missing, or totals that disagree. A row that cannot hold on any day is
 * refused before the read's timing is checked, so a read of another day hides none. The counts are checked against
 * the coverage only after it, as slice 6 does: the loads count a session still open on the read's day and the
 * coverage leaves it out (weeklySessionLoad.ts getWeeklyLoadCoverage), so an open session is a wait, not rows that
 * disagree. A subject or instant that cannot be read throws.
 */

import { WELLNESS_SCALE_MAX, WELLNESS_SCALE_MIN } from '../../shared/wellnessScales';
import { daysBefore, gymDayOf, isDay } from './gapOutcome';
import { type LoadRead, type LoadWeek, loadReadRefusal, loadWeekRowsDisagree, loadWeeks } from './improvementRawFacts';
import { buildRetestPairs, type RetestDifference, type RetestInput, type RetestKind, type RetestSide } from './retestTraining';
import { LOAD_JUMP_PRIOR_WEEKS } from './weeklySessionLoad';
import {
  readWellnessDeclines,
  WELLNESS_MIN_CHECKINS,
  WELLNESS_PRIOR_DAYS,
  WELLNESS_RECENT_DAYS,
  WELLNESS_TREND_ITEMS,
  type WellnessTrendItem,
  type WellnessWindowRow,
} from './wellnessTrend';

/** The work: its delivered session days (interventionExecutions.ts executionDeliveryFacts), with whose they are. */
export interface WorkDays {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly sessionDays: readonly string[];
}

export interface Refusal<Reason> {
  /** `week`: one week's load rows against its coverage row. */
  readonly input: 'work' | 'result' | 'height' | 'read' | 'load' | 'coverage' | 'week' | 'check_ins';
  /** The row's own id where it has one (assessment or height), else null. */
  readonly id: string | null;
  readonly reason: Reason;
}

const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const instant = (value: unknown): value is string => typeof value === 'string' && !isDay(value) && gymDayOf(value) !== null;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function subject(organizationId: unknown, athleteId: unknown, ...instants: Array<[unknown, string]>): void {
  if (!text(organizationId) || !text(athleteId)) throw new TypeError('The subject must name a gym and an athlete.');
  for (const [value, name] of instants) if (!instant(value)) throw new TypeError(`${name} must be an ISO instant with a zone.`);
}

/** The work's days, sorted, or null when one cannot be read; the gym and athlete checked against the subject. */
function workDays(work: WorkDays, organizationId: string, athleteId: string, refuse: (r: Refusal<string>) => void): string[] | null {
  if (work.organizationId !== organizationId) refuse({ input: 'work', id: null, reason: 'OTHER_GYM' });
  if (work.athleteId !== athleteId) refuse({ input: 'work', id: null, reason: 'OTHER_ATHLETE' });
  // Spread, so a hole in the list is read as a missing day and not skipped.
  const days = Array.isArray(work.sessionDays) && [...work.sessionDays].every(isDay) ? [...work.sessionDays].sort() : null;
  if (days === null) refuse({ input: 'work', id: null, reason: 'UNREADABLE_SESSION_DAY' });
  return days;
}

export interface Refused<Reason> {
  readonly state: 'refused';
  readonly refusals: readonly Refusal<Reason>[];
}

function refused<Reason extends string>(refusals: Refusal<Reason>[], order: readonly Reason[]): Refused<Reason> {
  const key = (r: Refusal<Reason>) => `${r.input}|${r.id ?? ''}|${String(order.indexOf(r.reason)).padStart(2, '0')}`;
  const unique = [...new Map(refusals.map((r) => [key(r), Object.freeze({ ...r })])).values()];
  return Object.freeze({ state: 'refused' as const, refusals: Object.freeze(unique.sort((a, b) => (key(a) < key(b) ? -1 : 1))) });
}

// --------------------------------------------------------------- test days

/**
 * One stored result of pilot.assessments, in the form retestTraining.ts readResults gives buildRetestPairs one
 * (`order_id` is the assessment id), with whose it is and its protocol_version. The slice 8 loader leaves skill
 * ratings out before it calls, as retestTraining.ts does: a rating is a coach's judgment, not a test (3.1), and one
 * given here makes the answer refused as unreadable. The table has no unit; the loader supplies it as readResults
 * does, so a shuttle's `unit` is `level` (retestTraining.ts:181).
 */
export interface StoredTestResult {
  readonly organizationId: string;
  readonly athleteId: string;
  /** Null on a row stored before the column was set: its version is not known. */
  readonly protocolVersion: number | null;
  readonly result: RetestInput;
}

/**
 * One row of pilot.athlete_heights. A correction names the reading it replaces. Times are compared to the millisecond;
 * no microseconds are carried. Slice 8's loader hands the rows over newest first, as athleteHeights.ts listRows
 * orders them (measured_on, then recorded_at, both descending), and two saved in the same millisecond keep that order,
 * as the app's own reader does: the id never decides.
 */
export interface StoredHeight {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly heightId: string;
  readonly measuredOn: string;
  readonly heightCm: number;
  readonly recordedAt: string;
  readonly supersedesHeightId: string | null;
}

export const TEST_DAY_REFUSALS = [
  'OTHER_GYM',
  'OTHER_ATHLETE',
  /** A field that cannot be read, a kind other than a test's, another kind than the protocol's other results, or a day after asOf's. */
  'UNREADABLE_RESULT',
  'DUPLICATE_RESULT',
  'UNREADABLE_HEIGHT',
  'DUPLICATE_HEIGHT',
  'UNREADABLE_SESSION_DAY',
] as const;
export type TestDayRefusal = (typeof TEST_DAY_REFUSALS)[number];

export const TEST_DAY_REASONS = [
  /** The work has no delivered session day: the whole answer. */
  'NO_SESSION_DAYS',
  'NO_RESULT_BEFORE',
  'NO_RESULT_AFTER',
  /** Two results of one side on the chosen day, so which one stands is not stored. */
  'TWO_ON_ONE_DAY',
  /** A result's protocol_version is not stored. */
  'VERSION_NOT_KNOWN',
  'VERSIONS_DIFFER',
  'UNITS_DIFFER',
] as const;
export type TestDayReason = (typeof TEST_DAY_REASONS)[number];

export interface DatedResult {
  readonly assessmentId: string;
  readonly day: string;
  /** The level, for the shuttle. */
  readonly value: number;
  readonly shuttle: number | null;
  readonly unit: string;
  readonly method: string | null;
  readonly protocolVersion: number | null;
  readonly height: { readonly heightCm: number; readonly measuredOn: string } | null;
}

export interface TestDayGroup {
  readonly protocolId: string;
  readonly side: RetestSide;
  readonly kind: RetestKind;
  /** The results on the latest test day before the first session day, in the order recorded. */
  readonly before: readonly DatedResult[];
  /** The results on the first test day after the last session day. */
  readonly after: readonly DatedResult[];
  /** The days of results on and between the session days: on neither side, listed (review of #3237). */
  readonly duringDays: readonly string[];
  /** The days of results after that one: listed, never compared. */
  readonly laterDays: readonly string[];
  /** Set only when `reasons` is empty. */
  readonly difference: RetestDifference | null;
  readonly reasons: readonly TestDayReason[];
}

export type TestDayResult =
  | Refused<TestDayRefusal>
  | { readonly state: 'not_stated'; readonly reasons: readonly TestDayReason[] }
  | { readonly state: 'read'; readonly firstSessionDay: string; readonly lastSessionDay: string; readonly groups: readonly TestDayGroup[] };

const KINDS: readonly string[] = ['jump', 'shuttle', 'timed', 'mobility'] satisfies RetestKind[];
const SIDES: readonly string[] = ['left', 'right', 'none'] satisfies RetestSide[];

function readableResult(row: StoredTestResult): boolean {
  const r = row.result;
  return typeof r === 'object' && r !== null && text(r.protocol_id) && KINDS.includes(r.kind) && SIDES.includes(r.side) && text(r.unit) && isDay(r.administered_on)
    && finite(r.value) && (r.kind === 'shuttle' ? finite(r.shuttle) : r.shuttle === null)
    && (r.method === null || typeof r.method === 'string') && instant(r.recorded_at) && text(r.order_id)
    && (row.protocolVersion === null || (Number.isInteger(row.protocolVersion) && row.protocolVersion > 0));
}

const readableHeight = (h: StoredHeight): boolean => text(h.heightId) && isDay(h.measuredOn) && finite(h.heightCm) && h.heightCm > 0
  && instant(h.recordedAt) && (h.supersedesHeightId === null || text(h.supersedesHeightId));

export function testDayChanges(input: {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly work: WorkDays;
  readonly results: readonly StoredTestResult[];
  readonly heights: readonly StoredHeight[];
  readonly asOf: string;
}): TestDayResult {
  subject(input.organizationId, input.athleteId, [input.asOf, 'asOf']);
  const asOfMs = Date.parse(input.asOf);
  const asOfDay = gymDayOf(input.asOf) as string;
  const refusals: Refusal<TestDayRefusal>[] = [];
  const refuse = (r: Refusal<string>) => refusals.push(r as Refusal<TestDayRefusal>);
  const days = workDays(input.work, input.organizationId, input.athleteId, refuse);
  const whose = (kind: 'result' | 'height', id: string | null, row: { organizationId: string; athleteId: string }) => {
    if (row.organizationId !== input.organizationId) refuse({ input: kind, id, reason: 'OTHER_GYM' });
    if (row.athleteId !== input.athleteId) refuse({ input: kind, id, reason: 'OTHER_ATHLETE' });
  };

  const seen = new Set<string>();
  const kindOf = new Map<string, string>();
  const results: StoredTestResult[] = [];
  for (const row of input.results) {
    const id = text(row.result?.order_id) ? row.result.order_id : null;
    whose('result', id, row);
    if (!readableResult(row)) { refuse({ input: 'result', id, reason: 'UNREADABLE_RESULT' }); continue; }
    if (seen.has(row.result.order_id)) refuse({ input: 'result', id, reason: 'DUPLICATE_RESULT' });
    seen.add(row.result.order_id);
    const kind = kindOf.get(row.result.protocol_id) ?? row.result.kind;
    kindOf.set(row.result.protocol_id, kind);
    // A result recorded by asOf is dated on or before asOf's gym day: the writers refuse a future test day.
    const visible = Date.parse(row.result.recorded_at) <= asOfMs;
    if (kind !== row.result.kind || (visible && row.result.administered_on > asOfDay)) refuse({ input: 'result', id, reason: 'UNREADABLE_RESULT' });
    else if (visible) results.push(row);
  }
  const heightIds = new Set<string>();
  const heights: StoredHeight[] = [];
  for (const row of input.heights) {
    const id = text(row.heightId) ? row.heightId : null;
    whose('height', id, row);
    if (!readableHeight(row)) { refuse({ input: 'height', id, reason: 'UNREADABLE_HEIGHT' }); continue; }
    if (heightIds.has(row.heightId)) refuse({ input: 'height', id, reason: 'DUPLICATE_HEIGHT' });
    heightIds.add(row.heightId);
    if (Date.parse(row.recordedAt) <= asOfMs) heights.push(row);
  }
  if (refusals.length > 0 || days === null) return refused(refusals, TEST_DAY_REFUSALS);
  if (days.length === 0) return Object.freeze({ state: 'not_stated' as const, reasons: Object.freeze(['NO_SESSION_DAYS' as const]) });

  // A correction recorded by asOf replaces the reading it names from then on; a later one is not yet known.
  const replaced = new Set(heights.map((h) => h.supersedesHeightId));
  const inForce = heights.filter((h) => !replaced.has(h.heightId))
    .sort((a, b) => b.measuredOn.localeCompare(a.measuredOn) || Date.parse(b.recordedAt) - Date.parse(a.recordedAt));
  const dated = (row: StoredTestResult): DatedResult => {
    const height = inForce.find((h) => h.measuredOn <= row.result.administered_on);
    return Object.freeze({
      assessmentId: row.result.order_id, day: row.result.administered_on, value: row.result.value, shuttle: row.result.shuttle,
      unit: row.result.unit, method: row.result.method, protocolVersion: row.protocolVersion,
      height: height ? Object.freeze({ heightCm: height.heightCm, measuredOn: height.measuredOn }) : null,
    });
  };

  const [first, last] = [days[0], days[days.length - 1]];
  const groups = new Map<string, StoredTestResult[]>();
  for (const row of results) {
    const key = `${row.result.protocol_id}|${row.result.side}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const out: TestDayGroup[] = [];
  for (const rows of groups.values()) {
    const ordered = [...rows].sort((a, b) => a.result.administered_on.localeCompare(b.result.administered_on)
      || Date.parse(a.result.recorded_at) - Date.parse(b.result.recorded_at) || a.result.order_id.localeCompare(b.result.order_id));
    const daysOf = (keep: (day: string) => boolean) => [...new Set(ordered.map((row) => row.result.administered_on).filter(keep))];
    const beforeDay = daysOf((day) => day < first).at(-1);
    const afterDays = daysOf((day) => day > last);
    const before = ordered.filter((row) => row.result.administered_on === beforeDay);
    const after = ordered.filter((row) => row.result.administered_on === afterDays[0]);
    const reasons: TestDayReason[] = [];
    if (before.length === 0) reasons.push('NO_RESULT_BEFORE');
    if (after.length === 0) reasons.push('NO_RESULT_AFTER');
    if (before.length > 1 || after.length > 1) reasons.push('TWO_ON_ONE_DAY');
    // Over every result of both days, so two results on one day hide no other cause.
    const both = [...before, ...after];
    if (before.length > 0 && after.length > 0) {
      if (both.some((row) => row.protocolVersion === null)) reasons.push('VERSION_NOT_KNOWN');
      if (new Set(both.flatMap((row) => (row.protocolVersion === null ? [] : [row.protocolVersion]))).size > 1) reasons.push('VERSIONS_DIFFER');
      if (new Set(both.map((row) => row.result.unit)).size > 1) reasons.push('UNITS_DIFFER');
    }
    out.push(Object.freeze({
      protocolId: ordered[0].result.protocol_id, side: ordered[0].result.side, kind: ordered[0].result.kind,
      before: Object.freeze(before.map(dated)), after: Object.freeze(after.map(dated)),
      duringDays: Object.freeze(daysOf((day) => day >= first && day <= last)), laterDays: Object.freeze(afterDays.slice(1)),
      difference: reasons.length === 0 ? buildRetestPairs([before[0].result, after[0].result])[0].pairs[0].difference : null,
      reasons: Object.freeze(reasons),
    }));
  }
  out.sort((a, b) => a.protocolId.localeCompare(b.protocolId) || a.side.localeCompare(b.side));
  return Object.freeze({ state: 'read' as const, firstSessionDay: first, lastSessionDay: last, groups: Object.freeze(out) });
}

// ---------------------------------------------------------- load and check-ins

/** Slice 6's weekly reads and getWellnessWindows', all taken at `asOf`, with the gym they were read for. */
export interface LoadCheckInRead extends LoadRead {
  readonly organizationId: string;
  readonly wellness: readonly WellnessWindowRow[];
}

export const LOAD_REFUSALS = [
  'OTHER_GYM',
  'OTHER_ATHLETE',
  'UNREADABLE_SESSION_DAY',
  /** A load or coverage row whose week is not one of the read's five. */
  'ROW_OUTSIDE_WEEKS',
  /** Two load rows, two coverage rows or two check-in rows for one week (check-ins: for the athlete). */
  'DUPLICATE_ROW',
  /** A week with no coverage row, or rated sessions and no load row. */
  'MISSING_ROW',
  /** A count that is not a whole number, a load that is not a figure, or more marked days than a week has. */
  'UNREADABLE_ROW',
  /** A week's rows against its coverage, as slice 6 checks them (loadWeekRowsDisagree). */
  'TOTALS_DISAGREE',
] as const;
export type LoadRefusal = (typeof LOAD_REFUSALS)[number];

/** Slice 6's read checks, the last session day standing for the span's end; and a work with no session day. */
export const LOAD_REASONS = ['NO_SESSION_DAYS', 'READ_NOT_ON_SPAN_END', 'DAY_NOT_ENDED', 'SESSION_OPEN'] as const;
export type LoadReason = (typeof LOAD_REASONS)[number];

export const CHECK_IN_REASONS = [
  /** Fewer than WELLNESS_MIN_CHECKINS answers in either window. */
  'TOO_FEW_CHECK_INS',
  /** A count that is not a count; an average missing beside answers, given beside none, or off the 1-5 scale. */
  'FIGURES_UNREADABLE',
] as const;
export type CheckInReason = (typeof CHECK_IN_REASONS)[number];

export interface LoadWeekFact extends LoadWeek {
  readonly markedDays: number;
  /** Fully rated: the week's load; a marked rest week: 0; otherwise null, and `status` says why. */
  readonly load: number | null;
}

export interface CheckInWindow {
  readonly fromDay: string;
  readonly toDay: string;
  /** As read; null when not stored or not a figure the scale allows. */
  readonly average: number | null;
  readonly count: number | null;
}

export interface CheckInFlag {
  readonly item: WellnessTrendItem;
  readonly state: 'decline_flagged' | 'no_decline_flagged' | 'not_known';
  readonly reason: CheckInReason | null;
  readonly recent: CheckInWindow;
  readonly prior: CheckInWindow;
}

export type LoadWithCheckInsResult =
  | Refused<LoadRefusal>
  | { readonly state: 'not_stated'; readonly reasons: readonly LoadReason[] }
  | {
    readonly state: 'read';
    readonly lastSessionDay: string;
    /** Set when the first session day is before the first of the five weeks, so the weeks hold only part of the work (8252343788). */
    readonly workBeganBeforeWeeks: { readonly firstSessionDay: string; readonly firstWeekDay: string } | null;
    /** Newest first: week 0 is the seven days ending on the last session day. */
    readonly weeks: readonly LoadWeekFact[];
    readonly checkIns: readonly CheckInFlag[];
  };

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const onScale = (value: unknown): value is number => finite(value) && value >= WELLNESS_SCALE_MIN && value <= WELLNESS_SCALE_MAX;

function checkInFlag(item: WellnessTrendItem, row: WellnessWindowRow | undefined, lastDay: string): CheckInFlag {
  const side = (which: 'recent' | 'prior', fromBack: number, toBack: number): CheckInWindow => {
    const average = row?.[`${item}_${which}_avg`] ?? null;
    const count = row ? row[`${item}_${which}_count`] : 0;
    return Object.freeze({
      fromDay: daysBefore(lastDay, fromBack), toDay: daysBefore(lastDay, toBack),
      average: onScale(average) ? average : null, count: isCount(count) ? count : null,
    });
  };
  const recent = side('recent', WELLNESS_RECENT_DAYS - 1, 0);
  const prior = side('prior', WELLNESS_RECENT_DAYS + WELLNESS_PRIOR_DAYS - 1, WELLNESS_RECENT_DAYS);
  const flag = (state: CheckInFlag['state'], reason: CheckInReason | null) => Object.freeze({ item, state, reason, recent, prior });
  // An average is stored exactly when there are answers, and must be on the scale. Enough answers with no readable
  // average is not known, never "no decline flagged" (8227183934 item 8).
  const readable = (window: CheckInWindow, which: 'recent' | 'prior') => {
    const stored = (row?.[`${item}_${which}_avg`] ?? null) !== null;
    return window.count !== null && (window.count > 0) === stored && (!stored || window.average !== null);
  };
  if (!readable(recent, 'recent') || !readable(prior, 'prior')) return flag('not_known', 'FIGURES_UNREADABLE');
  if (row === undefined || (recent.count as number) < WELLNESS_MIN_CHECKINS || (prior.count as number) < WELLNESS_MIN_CHECKINS) {
    return flag('not_known', 'TOO_FEW_CHECK_INS');
  }
  const flagged = readWellnessDeclines([row]).some((decline) => decline.item === item);
  return flag(flagged ? 'decline_flagged' : 'no_decline_flagged', null);
}

export function loadWithCheckIns(input: {
  readonly organizationId: string;
  readonly athleteId: string;
  readonly work: WorkDays;
  readonly read: LoadCheckInRead;
}): LoadWithCheckInsResult {
  const { read } = input;
  subject(input.organizationId, input.athleteId, [read.asOf, 'read.asOf'], [read.readAt, 'read.readAt']);
  const refusals: Refusal<LoadRefusal>[] = [];
  const refuse = (r: Refusal<string>) => refusals.push(r as Refusal<LoadRefusal>);
  const days = workDays(input.work, input.organizationId, input.athleteId, refuse);
  if (read.organizationId !== input.organizationId) refuse({ input: 'read', id: null, reason: 'OTHER_GYM' });
  const weekly: ReadonlyArray<['load' | 'coverage', ReadonlyArray<{ athlete_id: string; week_index: number }>]> = [
    ['load', read.loads], ['coverage', read.coverage]];
  for (const [kind, rows] of [...weekly, ['check_ins', read.wellness] as const]) {
    if (rows.some((row) => row.athlete_id !== input.athleteId)) refuse({ input: kind, id: null, reason: 'OTHER_ATHLETE' });
  }
  // Whose rows, first: another athlete's rows are not checked as this athlete's weeks.
  if (refusals.length > 0 || days === null) return refused(refusals, LOAD_REFUSALS);
  const weekCount = LOAD_JUMP_PRIOR_WEEKS + 1;
  for (const [kind, rows] of weekly) {
    const indexes = rows.map((row) => row.week_index);
    if (indexes.some((index) => !(Number.isInteger(index) && index >= 0 && index < weekCount))) refuse({ input: kind, id: null, reason: 'ROW_OUTSIDE_WEEKS' });
    if (new Set(indexes).size !== indexes.length) refuse({ input: kind, id: null, reason: 'DUPLICATE_ROW' });
  }
  if (read.loads.some((row) => !isCount(row.session_count) || !(finite(row.week_load) && row.week_load >= 0))) refuse({ input: 'load', id: null, reason: 'UNREADABLE_ROW' });
  if (read.coverage.some((row) => ![row.attended, row.rated, row.marked_days].every(isCount) || row.marked_days > 7)) {
    refuse({ input: 'coverage', id: null, reason: 'UNREADABLE_ROW' });
  }
  if (read.wellness.length > 1) refuse({ input: 'check_ins', id: null, reason: 'DUPLICATE_ROW' });
  const rowsOf = (index: number) => ({ loads: read.loads.filter((row) => row.week_index === index), covered: read.coverage.filter((row) => row.week_index === index) });
  if (refusals.length === 0) {
    for (let index = 0; index < weekCount; index += 1) {
      const { loads, covered } = rowsOf(index);
      if (covered.length === 0) refuse({ input: 'coverage', id: null, reason: 'MISSING_ROW' });
      // The rated sessions are closed ones, so a load row holds them whatever is still open.
      else if (loads.length === 0 && covered[0].rated > 0) refuse({ input: 'load', id: null, reason: 'MISSING_ROW' });
    }
  }
  if (refusals.length > 0) return refused(refusals, LOAD_REFUSALS);
  if (days.length === 0) return Object.freeze({ state: 'not_stated' as const, reasons: Object.freeze(['NO_SESSION_DAYS' as const]) });
  const last = days[days.length - 1];
  const readRefusal = loadReadRefusal(read, last);
  if (readRefusal !== null) return Object.freeze({ state: 'not_stated' as const, reasons: Object.freeze([readRefusal]) });

  const weeks = loadWeeks(read.coverage, input.athleteId, last);
  for (const [index, week] of weeks.entries()) {
    const { loads, covered } = rowsOf(index);
    if (loadWeekRowsDisagree(loads, covered, week)) refuse({ input: 'week', id: null, reason: 'TOTALS_DISAGREE' });
  }
  if (refusals.length > 0) return refused(refusals, LOAD_REFUSALS);
  const firstWeekDay = weeks[weeks.length - 1].fromDay;
  return Object.freeze({
    state: 'read' as const,
    lastSessionDay: last,
    workBeganBeforeWeeks: days[0] < firstWeekDay ? Object.freeze({ firstSessionDay: days[0], firstWeekDay }) : null,
    weeks: Object.freeze(weeks.map((week, index): LoadWeekFact => Object.freeze({
      ...week,
      markedDays: read.coverage.find((row) => row.week_index === index)?.marked_days as number,
      load: week.status === 'fully_rated'
        ? read.loads.filter((row) => row.week_index === index).reduce((sum, row) => sum + row.week_load, 0)
        : week.status === 'rest_marked' ? 0 : null,
    }))),
    checkIns: Object.freeze(WELLNESS_TREND_ITEMS.map((item) => checkInFlag(item, read.wellness[0], last))),
  });
}
