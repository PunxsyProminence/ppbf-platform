/**
 * The hydration check before a minor's body-fat entry: the CRITERION and the METHOD RECORD, nothing else (build item 21; D20 A of the SHADOW
 * D6-D22 two-AI decision of 2026-12-22; docs/current/NUTRI2_PLAN.md section 2.1 and value HYDRATION_TEST_YOUTH). PURE: no database, no clock.
 *
 * What D20 decided, and how this file holds it:
 * - A reading meets the criterion only when it is a REFRACTOMETER reading of urine specific gravity BELOW 1.020 (NATA 2011, S7). 1.020 itself
 *   does not. The numbers are read from HYDRATION_TEST_YOUTH in nutritionRecoverySources.ts, never restated here. A reading is rounded to
 *   3 decimals (half up) before it is judged, so the number shown is the number judged: 1.0195 reads 1.020 and does not meet it.
 * - After a refractometer reading at 1.020 or above, a retest waits 48 hours (MSHSAA 2025-26, S9). A reading taken sooner does not meet the
 *   criterion, whatever it reads.
 * - Every result keeps the method, the time the sample was tested and the source-policy version it was judged under; a colour reading also
 *   keeps the colour as recorded, and a strip reading its number. A colour is never compared with anything, and a line shows it only as a point
 *   on the 8-point chart, so recorded text never reaches a coach's line.
 * - A reagent-strip or urine-colour reading is kept and labelled lower confidence, and NEVER meets the criterion. A urinometer reading is kept
 *   and never meets it either: refractometer only.
 * - No single reading is a clearance. Nothing here says cleared, writes a clearance, refuses a save or names a condition.
 *
 * NOT BUILT HERE. D20 approves the criterion only; NUTRI-2 Question 3 is open (OD-2026-12-19-001), so the youth exception path this step lives
 * in stays unbuilt: no table (the hydration_result event of migration M7, plan section 6, comes with N2-9b), no route, no screen, no block.
 * Nothing imports this module yet (hydrationCheck.test.ts holds that), so no athlete, parent or coach view changes.
 */

import { nutritionValue } from './nutritionRecoverySources';

export const HYDRATION_METHODS = ['refractometer', 'urinometer', 'reagent_strip', 'urine_colour'] as const;
export type HydrationMethod = (typeof HYDRATION_METHODS)[number];

/** The words a coach's screen shows for each method. */
export const HYDRATION_METHOD_LABELS: Readonly<Record<HydrationMethod, string>> = {
  refractometer: 'Refractometer',
  urinometer: 'Urinometer',
  reagent_strip: 'Reagent strip',
  urine_colour: 'Urine colour',
};

/** D20: strip and colour readings are labelled lower confidence. */
const LOWER_CONFIDENCE: ReadonlySet<HydrationMethod> = new Set(['reagent_strip', 'urine_colour']);

/** The source-policy version every result carries: change it whenever the criterion below changes. */
export const HYDRATION_CHECK_POLICY_VERSION = 'hydration-check-d20-2026-12-22';

export interface HydrationCriterion {
  readonly specificGravityBelow: number;
  readonly retestHours: number;
  readonly acceptedMethod: HydrationMethod;
  readonly cutoffSource: string;
  readonly retestSource: string;
}

function pinnedCriterion(): HydrationCriterion {
  const value = nutritionValue('HYDRATION_TEST_YOUTH')?.value;
  const below = value?.specificGravityBelow;
  const hours = value?.retestHours;
  const method = value?.acceptedMethod;
  const cutoffSource = value?.cutoffSource;
  const retestSource = value?.retestSource;
  if (
    typeof below !== 'number' || typeof hours !== 'number' || typeof cutoffSource !== 'string' || typeof retestSource !== 'string'
    || typeof method !== 'string' || !(HYDRATION_METHODS as readonly string[]).includes(method)
  ) {
    throw new Error('HYDRATION_TEST_YOUTH in nutritionRecoverySources.ts lacks a value hydrationCheck.ts reads');
  }
  return { specificGravityBelow: below, retestHours: hours, acceptedMethod: method as HydrationMethod, cutoffSource, retestSource };
}

export const HYDRATION_CRITERION: HydrationCriterion = pinnedCriterion();

export interface HydrationReading {
  readonly method: HydrationMethod;
  /** Urine specific gravity as read; null when the method gives no number (a colour reading). */
  readonly specificGravity: number | null;
  /** When the sample was tested: ISO 8601 with a zone (Z or +hh:mm). */
  readonly testedAt: string;
  /**
   * The urine colour as recorded from the chart (a point on the 8-point chart, or whatever was written). Kept exactly as given and never
   * compared: no colour is a pass (D20). The coach line shows it only when it is a chart point (URINE_COLOUR_CHART_POINTS); other text is
   * never echoed.
   */
  readonly colourObservation?: number | string | null;
}

export type HydrationOutcome =
  | 'below_cutoff' // a refractometer reading below the cutoff, outside any retest wait: the only outcome that meets the criterion
  | 'at_or_above_cutoff' // a refractometer reading at or above the cutoff: starts the retest wait
  | 'retest_too_soon' // a refractometer reading inside the wait after one at or above the cutoff
  | 'method_not_accepted' // urinometer, reagent strip or urine colour: kept, never meets
  | 'unreadable'; // a refractometer reading with no usable number or time

export interface HydrationCheckResult {
  readonly outcome: HydrationOutcome;
  readonly meetsCriterion: boolean;
  readonly method: HydrationMethod;
  readonly methodLabel: string;
  readonly lowerConfidence: boolean;
  /** The reading rounded to 3 decimals: the value judged, shown and stored (M7 plans numeric(5,3)). As given when it is not a usable number. */
  readonly specificGravity: number | null;
  readonly testedAt: string;
  /** The colour as recorded, exactly as given; null when none was recorded. Never used for the verdict. */
  readonly colourObservation: number | string | null;
  readonly policyVersion: string;
  /** After a reading at or above the cutoff, or inside a wait: when a retest first counts. null when unknown or not needed. */
  readonly retestNotBefore: string | null;
  /** The coach-facing line: the method, the number and what it was compared with. */
  readonly line: string;
}

const ISO_WITH_ZONE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const HOUR_MS = 60 * 60 * 1000;

const isLeapYear = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
const daysInMonth = (year: number, month: number) => [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];

/**
 * The instant a time names, or null. Every calendar part is checked first, because Date.parse rolls an impossible date forward (30 February
 * becomes 2 March), which could move an earlier failure past the reading it should hold back.
 */
function instant(text: string): number | null {
  const parts = typeof text === 'string' ? ISO_WITH_ZONE.exec(text) : null;
  if (!parts) return null;
  const [year, month, day, hour, minute] = parts.slice(1, 6).map(Number);
  const [second, zoneHour, zoneMinute] = [parts[6], parts[8], parts[9]].map((part) => (part === undefined ? 0 : Number(part)));
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 59 || zoneMinute > 59) return null;
  // Real zone offsets run from -12:00 to +14:00.
  if (zoneHour * 60 + zoneMinute > (parts[7] === '-' ? 12 * 60 : 14 * 60)) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The reading in thousandths, rounded half up (1.0195 -> 1020), so the verdict, the line and a 3-decimal store all hold the same value.
 * null when it is not a usable number. Water reads 1.000, so a urine reading below it is a slip, not a reading; it fails closed, and it is
 * refused BEFORE rounding, so 0.9999 cannot round up to 1.000 and count.
 */
function thousandths(gravity: number | null): number | null {
  if (typeof gravity !== 'number' || !Number.isFinite(gravity) || gravity < 1) return null;
  return Math.round(Number((gravity * 1000).toFixed(6)));
}

/** The points of the 8-point urine colour chart (Armstrong's chart). For display only: a colour is never compared with anything (D20). */
export const URINE_COLOUR_CHART_POINTS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];

/**
 * The chart point a recorded colour names, or null: a whole number 1 to 8, or that one digit as text. Anything else (a label, a sentence,
 * markup, a newline) is kept as recorded but never put into a line, so recorded text cannot add words such as "cleared" to what a coach reads.
 */
function chartPoint(observation: number | string | null | undefined): number | null {
  const point = typeof observation === 'number' ? observation
    : typeof observation === 'string' && /^ *[1-8] *$/.test(observation) ? Number(observation) : null;
  return point !== null && URINE_COLOUR_CHART_POINTS.includes(point) ? point : null;
}

const asText = (value: number) => (value / 1000).toFixed(3);

/** Another copy of the same reading (same method, instant and 3-decimal value), as a database read can return it. */
function sameReading(a: HydrationReading, b: HydrationReading): boolean {
  if (a === b) return true;
  if (a.method !== b.method || thousandths(a.specificGravity) !== thousandths(b.specificGravity)) return false;
  const atA = instant(a.testedAt);
  return atA === null ? a.testedAt === b.testedAt : atA === instant(b.testedAt);
}

/**
 * Judge one reading against the criterion. `earlier` is the athlete's other readings, in any order and of any method, and should not include
 * the reading itself (a copy of it, by method, time and value, is skipped). Only a refractometer reading at or above the cutoff, tested within the
 * wait before this one, affects it. Fails closed: anything it cannot read does not meet the criterion.
 */
export function checkHydrationReading(reading: HydrationReading, earlier: readonly HydrationReading[] = []): HydrationCheckResult {
  const { specificGravityBelow, retestHours, acceptedMethod } = HYDRATION_CRITERION;
  const cutoff = Math.round(specificGravityBelow * 1000);
  // An own-key lookup, so a method such as "toString" or "__proto__" gets 'Unknown method', never built-in text.
  const methodLabel = Object.hasOwn(HYDRATION_METHOD_LABELS, reading.method) ? HYDRATION_METHOD_LABELS[reading.method] : 'Unknown method';
  const lowerConfidence = LOWER_CONFIDENCE.has(reading.method);
  const value = thousandths(reading.specificGravity);
  const point = chartPoint(reading.colourObservation);
  const shown = reading.method === 'urine_colour' && point !== null ? `, recorded as ${point}` : value === null ? '' : ` ${asText(value)}`;
  const base = {
    method: reading.method, methodLabel, lowerConfidence, specificGravity: value === null ? reading.specificGravity : value / 1000,
    testedAt: reading.testedAt, colourObservation: reading.colourObservation ?? null, policyVersion: HYDRATION_CHECK_POLICY_VERSION,
  };
  const result = (outcome: HydrationOutcome, retestNotBefore: number | null, line: string): HydrationCheckResult => (
    { ...base, outcome, meetsCriterion: outcome === 'below_cutoff', retestNotBefore: retestNotBefore === null ? null : new Date(retestNotBefore).toISOString(), line }
  );

  if (reading.method !== acceptedMethod) {
    const confidence = lowerConfidence ? 'lower confidence, ' : '';
    return result('method_not_accepted', null, `${methodLabel} reading${shown}: ${confidence}not accepted for this step (refractometer only).`);
  }

  const at = instant(reading.testedAt);
  if (value === null || at === null) {
    return result('unreadable', null, `${methodLabel} reading with no usable number or time: does not meet this step.`);
  }

  const waitMs = retestHours * HOUR_MS;
  let waitEnds: number | null = null;
  let unknownWait = false;
  for (const other of earlier) {
    if (other.method !== acceptedMethod || sameReading(other, reading)) continue;
    const otherValue = thousandths(other.specificGravity);
    if (otherValue === null || otherValue < cutoff) continue;
    const otherAt = instant(other.testedAt);
    if (otherAt === null) { unknownWait = true; continue; }
    if (otherAt <= at && at - otherAt < waitMs) waitEnds = waitEnds === null ? otherAt + waitMs : Math.max(waitEnds, otherAt + waitMs);
  }
  if (waitEnds !== null || unknownWait) {
    // A reading at or above the cutoff inside a wait starts its own wait too, so a retest counts only after the later of the two.
    const retest = unknownWait ? null : Math.max(waitEnds as number, value >= cutoff ? at + waitMs : 0);
    const line = waitEnds !== null
      ? `${methodLabel} reading${shown}: taken within ${retestHours} hours of a reading at ${asText(cutoff)} or above, so it does not count for this step.`
      : `${methodLabel} reading${shown}: an earlier reading at ${asText(cutoff)} or above has no readable time, so the wait cannot be checked; this reading does not count for this step.`;
    return result('retest_too_soon', retest, line);
  }

  if (value < cutoff) {
    return result('below_cutoff', null, `${methodLabel} reading${shown}: below ${asText(cutoff)}, meets this step.`);
  }
  return result(
    'at_or_above_cutoff', at + waitMs,
    `${methodLabel} reading${shown}: not below ${asText(cutoff)}; a retest counts after ${retestHours} hours.`,
  );
}
