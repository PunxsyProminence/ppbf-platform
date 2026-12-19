/**
 * The Long Road supplement dose as a rule (NUTRI-2 N2-5, docs/current/NUTRI2_PLAN.md section 2.5). PURE: no database, no clock,
 * no import beyond types. Nothing calls it yet; the dose module (N2-7) and the rules module (N2-8a) will.
 *
 * What it does. It turns the Dosing cell of each numeric row of the Long Road's supplement table (LR-160) into a range, by unit and
 * per dose or per day, and compares an entered amount with it. The cells are PPBF's own text, parsed here, not retyped: the test
 * parses the seed file's cells and demands the same ranges.
 *
 * What it does NOT do. It never decides what the app does with the answer (warn or refuse is the owner's Question 1; this returns a
 * result and nothing is saved or refused here). Timing is shown in the Long Road's words and is never checked. "Inside" is a
 * comparison, not approval: there is no tick, green or "OK" (section 2.5). For an athlete under 18, or with no date of birth, the
 * Long Road number is never used: `checkAgainstRange` takes the coach's range instead (section 2.5, Minors).
 */

/** The units a dose may be typed in (the M4 table's check). */
export type DoseUnit = 'g' | 'mg' | 'mmol' | 'g_per_kg' | 'mg_per_kg';
export type DosePer = 'dose' | 'day';

export interface DoseRange {
  readonly low: number;
  readonly high: number;
  readonly unit: DoseUnit;
  readonly per: DosePer;
}

export interface Loading {
  /** The loading amount, in the range's unit, per day. */
  readonly amountPerDay: number;
  /** The loading may last at most this many days, counting the start and end day. */
  readonly maxDays: number;
}

export interface LongRoadRule {
  /** The Long Road row's name, exactly as in the table (the pick is matched to it). */
  readonly supplement: string;
  readonly range: DoseRange;
  /** Creatine only: an optional short loading above the range. */
  readonly loading?: Loading;
  /** Bicarbonate only: the cell also allows split-dose protocols and gives no split numbers, so a split entry is not checked. */
  readonly splitNotChecked: boolean;
}

export interface LongRoadCell {
  readonly supplement: string;
  readonly dosing: string;
}

const DASH = '[\\u2013\\u2014-]';
const NUMBER = '(\\d+(?:\\.\\d+)?)';
const QUANTITY = new RegExp(`${NUMBER}${DASH}${NUMBER}\\s*(mg|g|mmol)(\\/kg)?(\\/day)?`);
const LOADING = new RegExp(`optional\\s+${NUMBER}\\s*g\\/day\\s+loading\\s*[\\u00d7x]\\s*${NUMBER}${DASH}${NUMBER}\\s*days`, 'i');

/**
 * Parse one Dosing cell. Returns null for a cell with no dose range ("Per blood results", "To meet daily protein targets", a dash):
 * those rows have no rule and their text shows as it does now. Throws for a cell that has a range this parser does not understand, so
 * a changed Long Road cell fails the test loudly instead of silently dropping the rule.
 */
export function parseLongRoadDosing(cell: LongRoadCell): LongRoadRule | null {
  const match = QUANTITY.exec(cell.dosing);
  if (!match) {
    if (/\d/.test(cell.dosing)) throw new Error(`Long Road dosing cell for "${cell.supplement}" has a number this parser cannot read: ${cell.dosing}`);
    return null;
  }
  const low = Number(match[1]);
  const high = Number(match[2]);
  if (!(low <= high)) throw new Error(`Long Road dosing cell for "${cell.supplement}" has a low above its high: ${cell.dosing}`);
  const base = match[3] as 'g' | 'mg' | 'mmol';
  const perKg = match[4] === '/kg';
  if (perKg && base === 'mmol') throw new Error(`Long Road dosing cell for "${cell.supplement}" has mmol per kg, which the units do not allow`);
  const unit: DoseUnit = perKg ? (`${base}_per_kg` as DoseUnit) : base;
  const per: DosePer = match[5] === '/day' ? 'day' : 'dose';
  const loadingMatch = LOADING.exec(cell.dosing);
  const loading: Loading | undefined = loadingMatch ? { amountPerDay: Number(loadingMatch[1]), maxDays: Number(loadingMatch[3]) } : undefined;
  if (loadingMatch && (unit !== 'g' || per !== 'day' || Number(loadingMatch[2]) > Number(loadingMatch[3]) || loading!.amountPerDay <= high)) {
    throw new Error(`Long Road dosing cell for "${cell.supplement}" has a loading clause this parser cannot read: ${cell.dosing}`);
  }
  return {
    supplement: cell.supplement,
    range: { low, high, unit, per },
    ...(loading ? { loading } : {}),
    splitNotChecked: /split-dose/i.test(cell.dosing),
  };
}

/** The rules for a set of Long Road cells (rows with no range have no rule). */
export function parseLongRoadTable(cells: readonly LongRoadCell[]): readonly LongRoadRule[] {
  return cells.map((cell) => parseLongRoadDosing(cell)).filter((rule): rule is LongRoadRule => rule !== null);
}

/** Match a free-text pick to a Long Road row name: trimmed, case-insensitive, Unicode-normalised, whole name only. Null for no match. */
export function matchLongRoadPick(pick: string | null | undefined, supplements: readonly string[]): string | null {
  if (typeof pick !== 'string') return null;
  const wanted = normaliseLongRoadPick(pick);
  if (wanted === '') return null;
  return supplements.find((name) => normaliseLongRoadPick(name) === wanted) ?? null;
}

/** The one way a pick is compared with a name or another pick: Unicode-normalised, trimmed, inner spaces collapsed, lower-cased. */
export function normaliseLongRoadPick(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** What an entry says. Amounts are plain numbers in the entry's own unit. */
export interface DoseEntry {
  readonly amount: number;
  readonly unit: DoseUnit;
  readonly per: DosePer;
  readonly split: boolean;
  /** YYYY-MM-DD, the supplement use's start and end (end null = open-ended). Used only for creatine loading. */
  readonly startedOn?: string | null;
  readonly endedOn?: string | null;
}

export type NotCheckedReason =
  | 'no_rule_for_row'
  | 'minor_no_long_road'
  | 'split_not_checked'
  | 'no_recent_weighin'
  | 'per_not_comparable'
  | 'unit_not_comparable'
  | 'bad_amount';

export type DoseCheck =
  | { readonly status: 'inside'; readonly range: DoseRange; readonly compared: Compared }
  | { readonly status: 'outside'; readonly direction: 'below' | 'above'; readonly range: DoseRange; readonly compared: Compared }
  | { readonly status: 'not_checked'; readonly reason: NotCheckedReason };

/** The number actually compared, in the range's own unit, and the body mass used when a conversion needed it. */
export interface Compared {
  readonly value: number;
  readonly unit: DoseUnit;
  readonly per: DosePer;
  readonly bodyMassKg: number | null;
}

/** The screen words fixed by the plan (section 2.5). Never a tick, green or "OK". */
export const LONG_ROAD_INSIDE_LINE = 'Inside the Long Road range. This compares numbers; it is not advice to take it.';
export const NO_RECENT_WEIGHIN_LINE = 'No recent weigh-in: ask the coach';
export const NO_DOSE_RANGE_SET_LINE = 'No dose range set: ask the coach';

const MS_PER_DAY = 86_400_000;

/** Whole calendar days from start to end, counting both ends. Null when either date is missing or not a date. */
export function daysSpanInclusive(startedOn: string | null | undefined, endedOn: string | null | undefined): number | null {
  if (!startedOn || !endedOn) return null;
  const a = Date.parse(`${startedOn}T00:00:00Z`);
  const b = Date.parse(`${endedOn}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return Math.round((b - a) / MS_PER_DAY) + 1;
}

function toBase(unit: DoseUnit): { family: 'mass' | 'mmol'; perKg: boolean; milli: boolean } {
  if (unit === 'mmol') return { family: 'mmol', perKg: false, milli: false };
  return { family: 'mass', perKg: unit.endsWith('_per_kg'), milli: unit.startsWith('mg') };
}

/** Express an entry in a target unit, using the latest body mass (kg) inside the weigh-in window when the per-kg switch is needed. */
function convert(entry: DoseEntry, target: DoseRange, bodyMassKg: number | null): { value: number; bodyMassUsed: number | null } | NotCheckedReason {
  const from = toBase(entry.unit);
  const to = toBase(target.unit);
  if (from.family !== to.family) return 'unit_not_comparable';
  let value = entry.amount;
  if (from.family === 'mass') {
    if (from.milli && !to.milli) value /= 1000;
    if (!from.milli && to.milli) value *= 1000;
  }
  let used: number | null = null;
  if (from.perKg !== to.perKg) {
    if (bodyMassKg === null || !Number.isFinite(bodyMassKg) || bodyMassKg <= 0) return 'no_recent_weighin';
    used = bodyMassKg;
    value = to.perKg ? value / bodyMassKg : value * bodyMassKg;
  }
  return { value, bodyMassUsed: used };
}

/**
 * The one comparison, NOT exported: the two public checks below are the only ways in, so the Long Road's loading and split rules can never be applied
 * to a coach's range, and a coach's range can never stand in for the Long Road. `bodyMassKg` is the latest weigh-in
 * INSIDE the app's 7-day window, or null; the caller finds it (through athleteBodyMass), this function never looks anything up.
 */
function compareWithRange(entry: DoseEntry, range: DoseRange, bodyMassKg: number | null, rule?: LongRoadRule): DoseCheck {
  if (!Number.isFinite(entry.amount) || entry.amount < 0) return { status: 'not_checked', reason: 'bad_amount' };
  if (rule?.splitNotChecked && entry.split) return { status: 'not_checked', reason: 'split_not_checked' };
  if (entry.per !== range.per) return { status: 'not_checked', reason: 'per_not_comparable' };
  const converted = convert(entry, range, bodyMassKg);
  if (typeof converted === 'string') return { status: 'not_checked', reason: converted };
  const compared: Compared = { value: converted.value, unit: range.unit, per: range.per, bodyMassKg: converted.bodyMassUsed };
  // A tiny tolerance for the per-kg division, so a dose typed at exactly a bound is not pushed outside by floating point.
  const eps = 1e-9;
  if (converted.value < range.low - eps) return { status: 'outside', direction: 'below', range, compared };
  if (converted.value <= range.high + eps) return { status: 'inside', range, compared };
  if (rule?.loading && range.unit === 'g' && range.per === 'day') {
    // Creatine: above the range and up to the loading amount is inside only for a short, closed entry (both end days counted).
    const span = daysSpanInclusive(entry.startedOn, entry.endedOn);
    if (converted.value <= rule.loading.amountPerDay + eps && span !== null && span <= rule.loading.maxDays) return { status: 'inside', range, compared };
  }
  return { status: 'outside', direction: 'above', range, compared };
}

/** Who the dose belongs to. The caller decides adult or not from the date of birth; an unknown date of birth is NOT adult. */
export interface Audience {
  readonly isAdult: boolean;
}

/**
 * The adult check: the Long Road rule for the picked row. It refuses to compare anyone who is not explicitly an adult (under 18, or no date of birth:
 * the plan's youth rule, section 2.5, since no source gives a youth dose), and a pick that matches no numeric row has no rule.
 */
export function checkLongRoadDose(rule: LongRoadRule | undefined, entry: DoseEntry, bodyMassKg: number | null, audience: Audience): DoseCheck {
  if (audience?.isAdult !== true) return { status: 'not_checked', reason: 'minor_no_long_road' };
  if (!rule) return { status: 'not_checked', reason: 'no_rule_for_row' };
  return compareWithRange(entry, rule.range, bodyMassKg, rule);
}

/**
 * The coach's range for one athlete and one Long Road row (a minor's only range; also an adult's override). It takes no Long Road rule, so no loading
 * and no split exemption apply: the range is the coach's call and is compared as set.
 */
export function checkAgainstCoachRange(entry: DoseEntry, coachRange: DoseRange, bodyMassKg: number | null): DoseCheck {
  return compareWithRange(entry, coachRange, bodyMassKg);
}
