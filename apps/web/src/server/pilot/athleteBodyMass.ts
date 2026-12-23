import { compareRises, risesByMoreThanPercent } from '@/src/shared/exactDecimal';

import { assertActorCanAccessAthlete, type ActorIdentity } from './access';
import { type PilotAuditEvent, writePilotAuditEvent } from './audit';
import { queryOne, query } from './db';
import { ForbiddenError, NotFoundError, PilotError } from './errors';
import { autoCalculateForObservationContext, canTriggerStoredCalculation } from './formulas/autoCalculation';
import { calculateSevenDayWeightChange } from './formulas/engine';
import { deterministicKey } from './formulas/identity';
import { FormulaRepositoryError, saveFormulaObservation } from './formulas/repository';
import { recalculateForSupersededObservation } from './formulas/runner';
import type { NumericObservation } from './formulas/types';
import { isMinor } from './wallDisplay';

// Body mass at the athlete check-in, and the seven-day fast-change flag
// (elite-boxing map item 5).
//
// ONE OBSERVATION, ONE FORMULA. Before this, weight entered only through the
// athlete sparring form as a `body_weight` formula observation, which is what
// MVP-12 (Seven-Day Weight Change, formulas/engine.ts) reads. A check-in weight
// is stored as that same observation kind, in kilograms like the sparring form
// stores it, so both entry points feed one history and one formula.
//
// WHO SEES IT (Jason 2026-10-04, answers "B everyone, youth limited" and "Yes,
// keep org admin"): every athlete may enter it. An adult's weight follows the
// rest of their check-in. A youth's weight -- and a missing date of birth is
// treated as youth -- reaches only the people assertActorCanAccessAthlete
// already admits for a child's private record: the athlete, their assigned or
// covering coach, a linked parent, and the organization admin. Any other coach
// in the gym reads the youth's check-in without it.
//
// THE FLAG (Jason 2026-10-04: ">5% in 7 days", then "B: any >5% within 7
// days"; OD-2026-10-04-006, -016): raised when, up or down, by more than 5% of
// the earlier weight, either (1) the latest weigh-in differs from the one
// closest to seven days earlier (MVP-12), or (2) any two weigh-ins in the
// seven days up to the latest one differ. The sentence names the larger.
// It is a prompt for the coach to talk to the athlete; nothing acts on it.
//
// THE GAIN SIDE, FOR COACHES (build item 25, D17). The sentence names only the
// larger change, so a loss could hide a gain over the same 5% in the same seven
// days. summarizeBodyMassForCoach adds the sentence for the largest gain,
// checked on its own with the same threshold, window and weigh-ins, its 5%
// test and its choice of the largest gain worked in exact decimals (exactly 5%
// is not over). Only the coach route reads it; parents and the athlete read
// summarizeBodyMass.
//
// SEVEN DAYS IS 168 HOURS (WEIGH-1, 19A-F6). Two weigh-ins are compared only
// when the later one is at most 7 x 24 hours after the earlier one, in both
// checks. Before this, check (1) took the weigh-in closest to seven days back
// from a day either side, so a change over eight days could raise the flag
// and the sentence read "in 8 days". Now the span it names rounds to 7 days
// at most.

export const BODY_MASS_FLAG_PERCENT = 5;
export const BODY_MASS_WINDOW_DAYS = 7;
// MVP-12's tolerance around "seven days back". The pick in summarizeBodyMass
// uses only the side nearer the latest weigh-in (6 to 7 days before it),
// never more than 7 days before it.
export const BODY_MASS_TOLERANCE_HOURS = 24;
export const BODY_MASS_POLICY_VERSION = 'check-in-body-mass-2026-10-04';
// Bounds on what a check-in will accept, in kilograms: roughly 44-550 lb.
// They refuse typing slips, not people.
export const BODY_MASS_KG_MIN = 20;
export const BODY_MASS_KG_MAX = 250;

// BODYMASS-1, 19A-F4 (Overwatch Q1 A on #2725): the sparring form and the
// observations route refuse a weight of 0 or below, in these words. Only that:
// a 700-for-70 slip there stays accepted and correctable, so the check-in's
// "from 20 to 250 kg" sentence would not be true on that path. The sparring
// page (a client file) holds the same sentence; bodyMass1.test.ts pins both.
export const BODY_MASS_ABOVE_ZERO_MESSAGE = 'Enter a weight above 0.';
export const BODY_MASS_AT_OR_BELOW_ZERO_CODE = 'BODY_MASS_AT_OR_BELOW_ZERO';

/** A sparring-path weight that is refused: a number of 0 or below. */
export function bodyWeightAtOrBelowZero(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value <= 0;
}

export const BODY_MASS_UNITS = ['kg', 'lb'] as const;
export type BodyMassUnit = (typeof BODY_MASS_UNITS)[number];

const KG_PER_LB = 0.45359237;
const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;
// How far back the read looks. A week is all the flag needs; the rest lets
// "latest" show a weigh-in from earlier in the month.
const LOOKBACK_DAYS = 30;

export function toKilograms(value: number, unit: BodyMassUnit): number {
  const kilograms = unit === 'lb' ? value * KG_PER_LB : value;
  return Math.round(kilograms * 100) / 100;
}

export function toPounds(kilograms: number): number {
  return Math.round((kilograms / KG_PER_LB) * 10) / 10;
}

/** Returns why a body-mass entry is refused, or null. Leaving it out is legal. */
export function bodyMassInputError(value: unknown, unit: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof unit !== 'string' || !(BODY_MASS_UNITS as readonly string[]).includes(unit)) {
    return 'body_mass_unit must be "kg" or "lb".';
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'body_mass must be a number, or omitted.';
  }
  const kilograms = toKilograms(value, unit as BodyMassUnit);
  if (kilograms < BODY_MASS_KG_MIN || kilograms > BODY_MASS_KG_MAX) {
    return unit === 'lb'
      ? `body_mass must be from ${toPounds(BODY_MASS_KG_MIN)} to ${toPounds(BODY_MASS_KG_MAX)} lb, or omitted.`
      : `body_mass must be from ${BODY_MASS_KG_MIN} to ${BODY_MASS_KG_MAX} kg, or omitted.`;
  }
  return null;
}

/** Stores a check-in weight as the athlete's body_weight observation. Keyed by
 *  the check-in, so a retry of the same check-in cannot add a second weigh-in. */
export async function recordCheckInBodyMass(input: {
  organizationId: string;
  athleteId: string;
  checkInId: string;
  kilograms: number;
  observedAt: string;
  accountId: string;
}): Promise<void> {
  const idempotencyKey = `check-in:${input.checkInId}:body_weight`;
  await saveFormulaObservation({
    organizationId: input.organizationId,
    athleteId: input.athleteId,
    contextId: `check-in:${input.checkInId}`,
    kind: 'body_weight',
    value: input.kilograms,
    unit: 'kilograms',
    observedAt: input.observedAt,
    source: {
      type: 'manual',
      quality: 'moderate',
      referenceId: deterministicKey('check-in-body-mass', {
        organizationId: input.organizationId,
        accountId: input.accountId,
        idempotencyKey,
      }),
      qualityNotes: 'Athlete self-reported at check-in; not a gym scale reading.',
    },
    idempotencyKey,
    createdByAccountId: input.accountId,
  });
}

export interface BodyMassChange {
  percent: number;
  kilograms: number;
  prior_kilograms: number;
  prior_observed_at: string;
  later_kilograms: number;
  later_observed_at: string;
  days: number;
}

export interface BodyMassEntry {
  observation_id: string;
  kilograms: number;
  pounds: number;
  observed_at: string;
}

export interface BodyMassSummary {
  latest: BodyMassEntry | null;
  /** Current entries inside the correction window, newest first. Includes an
   *  out-of-range slip (700 for 70.0) the flag leaves out, since that is the
   *  entry most likely to need correcting. */
  correctable_entries: BodyMassEntry[];
  /** MVP-12: the latest weigh-in against the one closest to 7 days earlier. */
  change: BodyMassChange | null;
  /** The largest change between any two weigh-ins in the 7 days up to the
   *  latest one (Jason 2026-10-04, "B: any >5% within 7 days"). */
  largest_change_in_window: BodyMassChange | null;
  flagged: boolean;
  flag_text: string | null;
  threshold_percent: number;
  window_days: number;
}

export interface CoachBodyMassSummary extends BodyMassSummary {
  /** The flag sentence for the largest GAIN over the threshold, or null. The
   *  same text as flag_text when that gain is also the larger change. Its
   *  threshold test is exact (a gain of exactly 5% is not over), where
   *  flag_text's is not yet: see readBodyMass. */
  gain_flag_text: string | null;
}

interface BodyWeightRow {
  observation_id: string;
  numeric_value: string | number | null;
  unit: string;
  observed_at: string | Date;
}

function weighIn(
  row: BodyWeightRow,
  organizationId: string,
  athleteId: string,
): NumericObservation<'body_weight', 'kilograms'> | null {
  const raw = row.numeric_value == null ? null : Number(row.numeric_value);
  if (raw == null || !Number.isFinite(raw) || raw <= 0) return null;
  if (row.unit !== 'kilograms' && row.unit !== 'pounds') return null;
  // The sparring form and the observations route accept any finite weight. A
  // slip there (700 for 70.0) would otherwise raise a +900% flag, so a
  // weigh-in outside what the check-in itself accepts is left out of the
  // comparison rather than shown.
  const kilograms = row.unit === 'pounds' ? toKilograms(raw, 'lb') : raw;
  if (kilograms < BODY_MASS_KG_MIN || kilograms > BODY_MASS_KG_MAX) return null;
  return {
    observationId: row.observation_id,
    organizationId,
    athleteId,
    contextId: row.observation_id,
    kind: 'body_weight',
    value: kilograms,
    unit: 'kilograms',
    observedAt: new Date(row.observed_at).toISOString(),
    source: { type: 'manual', quality: 'moderate', referenceId: row.observation_id },
  };
}

function spanText(milliseconds: number): string {
  const days = Math.round(milliseconds / DAY_MS);
  if (days < 1) return 'within a day';
  return days === 1 ? 'in 1 day' : `in ${days} days`;
}

/** The sentence Jason approved 2026-10-04 ("As-is, no disclaimer"). */
export function flagText(change: BodyMassChange): string {
  const direction = change.percent < 0 ? 'down' : 'up';
  const percent = Math.abs(change.percent).toFixed(1);
  const span = Date.parse(change.later_observed_at) - Date.parse(change.prior_observed_at);
  return `Weight ${direction} ${percent}% ${spanText(span)} `
    + `(${toPounds(change.prior_kilograms)} lb → ${toPounds(change.later_kilograms)} lb). Check in with the athlete.`;
}

type WeighIn = NumericObservation<'body_weight', 'kilograms'>;

function describeChange(prior: WeighIn, later: WeighIn, difference: number): { change: BodyMassChange; ratio: number } {
  // The 5% test uses the unrounded ratio; only the shown percent is rounded,
  // so 5.04% is flagged even though it reads "5.0%".
  const ratio = difference / prior.value!;
  return {
    ratio,
    change: {
      percent: Math.round(ratio * 1000) / 10,
      kilograms: Math.round(difference * 100) / 100,
      prior_kilograms: prior.value!,
      prior_observed_at: prior.observedAt,
      later_kilograms: later.value!,
      later_observed_at: later.observedAt,
      days: Math.round((Date.parse(later.observedAt) - Date.parse(prior.observedAt)) / DAY_MS),
    },
  };
}

/** The athlete's latest weigh-in and the seven-day change, from every
 *  body_weight observation (check-in and sparring form alike). */
export async function summarizeBodyMass(
  organizationId: string,
  athleteId: string,
  now: Date = new Date(),
): Promise<BodyMassSummary> {
  return (await readBodyMass(organizationId, athleteId, now)).summary;
}

/** The same summary plus the gain side checked on its own (D17). Coach route only. */
export async function summarizeBodyMassForCoach(
  organizationId: string,
  athleteId: string,
  now: Date = new Date(),
): Promise<CoachBodyMassSummary> {
  const { summary, gainFlagText } = await readBodyMass(organizationId, athleteId, now);
  return { ...summary, gain_flag_text: gainFlagText };
}

async function readBodyMass(
  organizationId: string,
  athleteId: string,
  now: Date,
): Promise<{ summary: BodyMassSummary; gainFlagText: string | null }> {
  const rows = await query<BodyWeightRow>(
    `select o.observation_id, o.numeric_value, o.unit, o.observed_at
     from pilot.shadow_formula_observations o
     where o.organization_id = $1
       and o.athlete_id = $2
       and o.observation_kind = 'body_weight'
       and o.observed_at > $3::timestamptz
       and o.observed_at <= $4::timestamptz
       and not exists (
         select 1
         from pilot.shadow_formula_observations successor
         where successor.organization_id = o.organization_id
           and successor.supersedes_observation_id = o.observation_id
           and successor.observation_kind = 'body_weight'
       )
     order by o.observed_at asc, o.observation_id asc`,
    [
      organizationId,
      athleteId,
      new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS).toISOString(),
      now.toISOString(),
    ],
  );
  const weighIns = rows
    .map((row) => weighIn(row, organizationId, athleteId))
    .filter((row): row is NonNullable<typeof row> => row !== null);

  const correctable = rows
    .map((row) => {
      // A stored 0 or below (19A-F4: accepted by the sparring path before
      // BODYMASS-1) is listed too, so it can be corrected like any other
      // slip; the flag above still leaves it out.
      const raw = row.numeric_value == null ? null : Number(row.numeric_value);
      if (raw == null || !Number.isFinite(raw)) return null;
      if (row.unit !== 'kilograms' && row.unit !== 'pounds') return null;
      const observedAt = new Date(row.observed_at).toISOString();
      if (!bodyMassCorrectable(observedAt, now)) return null;
      const kilograms = row.unit === 'pounds' ? toKilograms(raw, 'lb') : raw;
      return { observation_id: row.observation_id, kilograms, pounds: toPounds(kilograms), observed_at: observedAt };
    })
    .filter((entry): entry is BodyMassEntry => entry !== null)
    .reverse();

  const empty: BodyMassSummary = {
    latest: null,
    correctable_entries: correctable,
    change: null,
    largest_change_in_window: null,
    flagged: false,
    flag_text: null,
    threshold_percent: BODY_MASS_FLAG_PERCENT,
    window_days: BODY_MASS_WINDOW_DAYS,
  };
  const current = weighIns[weighIns.length - 1];
  if (!current) return { summary: empty, gainFlagText: null };

  const latest = {
    observation_id: current.observationId,
    kilograms: current.value!,
    pounds: toPounds(current.value!),
    observed_at: current.observedAt,
  };
  const currentMs = Date.parse(current.observedAt);

  // 1. MVP-12: the latest weigh-in against the one closest to seven days
  //    earlier, from those 6 to 7 days back. Never further back than 7 days
  //    (168 hours): a pair further apart is not "in 7 days" (WEIGH-1, 19A-F6).
  let sevenDay: ReturnType<typeof describeChange> | null = null;
  const target = currentMs - BODY_MASS_WINDOW_DAYS * DAY_MS;
  let prior: WeighIn | undefined;
  for (const candidate of weighIns) {
    const candidateMs = Date.parse(candidate.observedAt);
    if (candidateMs < target) continue;
    const distance = Math.abs(candidateMs - target);
    if (distance > BODY_MASS_TOLERANCE_HOURS * HOUR_MS) continue;
    if (!prior || distance < Math.abs(Date.parse(prior.observedAt) - target)) prior = candidate;
  }
  if (prior) {
    const result = calculateSevenDayWeightChange({
      current,
      prior,
      policy: { targetDays: 7, toleranceHours: BODY_MASS_TOLERANCE_HOURS },
      policyVersion: BODY_MASS_POLICY_VERSION,
      computedAt: now.toISOString(),
    });
    if (result.value != null) sevenDay = describeChange(prior, current, result.value);
  }

  // 2. Jason's option B: the largest change between any two weigh-ins in the
  //    seven days up to the latest one, so a cut between irregular check-ins
  //    (Monday to Friday, with nothing the week before) is not missed.
  //    The gain side on its own (D17) is worked in exact decimals of the
  //    stored weights (PR #2977 rounds 2 and 3, F2): the 5% test FIRST, then the
  //    largest of the gains that pass, by exact ratio. 52 to 54.6 kg is exactly
  //    5%, which binary floating point reads as 5.000000000000003%; and with
  //    42.4 to 44.52 kg (exactly 5%) beside 40.1 to 42.105000000000004 kg (just
  //    over), floating point ranks the first higher, so picking before testing
  //    lost the second. Same threshold, same window, same weigh-ins.
  let largest: ReturnType<typeof describeChange> | null = null;
  let largestGain: ReturnType<typeof describeChange> | null = null;
  const gainOver = (item: ReturnType<typeof describeChange> | null): item is ReturnType<typeof describeChange> => item !== null
    && risesByMoreThanPercent(item.change.prior_kilograms, item.change.later_kilograms, BODY_MASS_FLAG_PERCENT) === true;
  /** Above 0 when x is the larger gain, exactly; 0 when they are equal. */
  const largerGain = (x: ReturnType<typeof describeChange>, y: ReturnType<typeof describeChange>): number =>
    compareRises(x.change.prior_kilograms, x.change.later_kilograms, y.change.prior_kilograms, y.change.later_kilograms) ?? 0;
  const windowed = weighIns.filter((row) => Date.parse(row.observedAt) >= target);
  for (let a = 0; a < windowed.length; a += 1) {
    for (let b = a + 1; b < windowed.length; b += 1) {
      const candidate = describeChange(windowed[a], windowed[b], windowed[b].value! - windowed[a].value!);
      if (!largest || Math.abs(candidate.ratio) > Math.abs(largest.ratio)) largest = candidate;
      if (gainOver(candidate) && (!largestGain || largerGain(candidate, largestGain) > 0)) largestGain = candidate;
    }
  }

  const overThreshold = (items: ReadonlyArray<ReturnType<typeof describeChange> | null>) => items
    .filter((item): item is NonNullable<typeof item> => item !== null
      && Math.abs(item.ratio) * 100 > BODY_MASS_FLAG_PERCENT)
    .sort((x, y) => Math.abs(y.ratio) - Math.abs(x.ratio));
  const over = overThreshold([sevenDay, largest]);
  // The gain side (D17), picked the same way as the flag, so a gain that is
  // also the larger change gives the same sentence: the seven-day comparison
  // and the largest gain, each only if it passes the exact 5% test, the larger
  // first (an exact tie keeps the seven-day one). The check above, which
  // parents and the athlete read, is left as it was.
  const gains = [sevenDay, largestGain]
    .filter(gainOver)
    .sort((x, y) => largerGain(y, x));
  return {
    summary: {
      ...empty,
      latest,
      change: sevenDay?.change ?? null,
      largest_change_in_window: largest?.change ?? null,
      flagged: over.length > 0,
      flag_text: over.length > 0 ? flagText(over[0].change) : null,
    },
    gainFlagText: gains.length > 0 ? flagText(gains[0].change) : null,
  };
}

/** Is this athlete a youth (or without a recorded date of birth)? Null when
 *  the athlete is not a live row in the organization. */
export async function athleteIsYouth(
  organizationId: string,
  athleteId: string,
  now: Date = new Date(),
): Promise<boolean | null> {
  const row = await queryOne<{ dob: string | null }>(
    `select to_char(dob, 'YYYY-MM-DD') as dob
     from pilot.athletes
     where organization_id = $1 and athlete_id = $2 and deleted_at is null`,
    [organizationId, athleteId],
  );
  return row ? isMinor(row.dob, now) : null;
}

/**
 * May this viewer see this athlete's body mass?
 *
 * The caller has ALREADY decided the viewer may read the athlete's check-in
 * (for staff: same organization). For an adult that is enough. For a youth --
 * or an athlete whose date of birth is not recorded -- the viewer must also
 * pass assertActorCanAccessAthlete, which admits only the assigned or covering
 * coach, a linked parent, the organization admin and the athlete. A refusal by
 * that gate answers no; a database error reading the athlete row ends the
 * request with an error. Neither returns a weight.
 */
export async function bodyMassVisibleTo(
  viewer: ActorIdentity,
  organizationId: string,
  athleteId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const youth = await athleteIsYouth(organizationId, athleteId, now);
  if (youth === null) return false;
  if (!youth) return true;
  try {
    await assertActorCanAccessAthlete(viewer, athleteId);
    return true;
  } catch {
    return false;
  }
}

// CORRECTING A MISTYPED WEIGHT (Jason 2026-10-04, "Athlete or their coach").
//
// A correction never edits or deletes the entry it fixes. It writes a new
// body_weight observation that supersedes the old one (the formula store's own
// supersedes_observation_id, one successor per entry), at the old entry's
// observed_at so the history keeps its order. summarizeBodyMass reads only
// entries nothing supersedes, so the flag is computed from corrected values;
// the original stays in the table, on record and out of the flag.
//
// WHO: the athlete, for their own record, or a coach of the athlete's gym --
// the two arms of assertActorCanAccessAthlete Jason named (since issue #1480,
// 2026-10-12, a coach's arm is the whole gym, and a youth's weight follows the
// same rule: OD-2026-10-12-016, Jason: "Any coach all coaches coach all
// athletes"). Everyone else is refused: a parent, the organization admin and the platform owner.
//
// WHEN: an entry observed in the last BODY_MASS_CORRECTION_DAYS days, 8 -- a
// lane and Overwatch technical call (OD-2026-10-04-029), kept at 8 by
// Overwatch in WEIGH-1 (Q = A), so who may correct and when are unchanged.
// Since WEIGH-1 (19A-F6) the flag compares weigh-ins at most 7 days before
// the LATEST weigh-in, while this window counts back from NOW. With a weigh-in
// yesterday, the entry the flag compares against can be 8 days old, and the
// eighth day is what keeps that entry correctable. The window is counted from
// the original entry's time, so correcting a correction does not extend it.
//
// LEFT OUT FROM BOTH SIDES: the generic observations route refuses to supersede
// a body_weight entry, and summarizeBodyMass counts only a body_weight
// successor as replacing one, so no other path can make a weight disappear.

export const BODY_MASS_CORRECTION_DAYS = 8;

/** Is an entry observed at this time still inside the correction window? */
export function bodyMassCorrectable(observedAt: string, now: Date = new Date()): boolean {
  const observedMs = Date.parse(observedAt);
  return Number.isFinite(observedMs)
    && observedMs >= now.getTime() - BODY_MASS_CORRECTION_DAYS * DAY_MS;
}

/** May this actor correct this athlete's body mass? A refusal by the access
 *  gate (or a failure reaching it) answers no. */
export async function canCorrectBodyMass(actor: ActorIdentity, athleteId: string): Promise<boolean> {
  if (actor.role !== 'athlete' && actor.role !== 'coach') return false;
  try {
    await assertActorCanAccessAthlete(actor, athleteId);
    return true;
  } catch {
    return false;
  }
}

/** Replaces one current body_weight entry with a corrected value. The caller
 *  has validated the new value with bodyMassInputError.
 *
 *  RECALCULATION (BODYMASS-1, 19A-F7). Superseding the entry takes every
 *  stored result it fed out of the readers (formulas/repository.ts). So, as a
 *  weight entered through the observations route does, the correction then
 *  re-runs the results the old entry fed and the detection for its context.
 *  Each step runs after the correction and its audit row are stored, and a
 *  failure is caught: the correction stands, `calculation_failed` is true and
 *  the screen says the results could not be calculated. */
export async function correctBodyMass(
  actor: ActorIdentity,
  input: { athleteId: string; observationId: string; kilograms: number },
  now: Date = new Date(),
): Promise<{ observation_id: string; supersedes_observation_id: string; calculation_failed: boolean }> {
  if (!(await canCorrectBodyMass(actor, input.athleteId))) {
    throw new ForbiddenError('Only the athlete or a coach of their gym can correct a body mass entry.');
  }
  const organizationId = actor.organizationId;
  const original = await queryOne<{ context_id: string; observed_at: string | Date }>(
    `select o.context_id, o.observed_at
     from pilot.shadow_formula_observations o
     where o.organization_id = $1
       and o.athlete_id = $2
       and o.observation_id = $3
       and o.observation_kind = 'body_weight'`,
    [organizationId, input.athleteId, input.observationId],
  );
  if (!original) throw new NotFoundError('That body mass entry was not found.');
  const observedAt = new Date(original.observed_at).toISOString();
  if (!bodyMassCorrectable(observedAt, now)) {
    throw new PilotError(
      409,
      `Only body mass entries from the last ${BODY_MASS_CORRECTION_DAYS} days can be corrected.`,
      'BODY_MASS_CORRECTION_WINDOW',
    );
  }

  const idempotencyKey = `body-mass-correction:${input.observationId}`;
  let saved;
  try {
    saved = await saveFormulaObservation({
      organizationId,
      athleteId: input.athleteId,
      contextId: original.context_id,
      kind: 'body_weight',
      value: input.kilograms,
      unit: 'kilograms',
      observedAt,
      source: {
        type: 'manual',
        quality: 'moderate',
        referenceId: deterministicKey('body-mass-correction', {
          organizationId,
          observationId: input.observationId,
        }),
        qualityNotes: actor.role === 'athlete'
          ? 'Corrected by the athlete.'
          : 'Corrected by the athlete’s coach.',
      },
      idempotencyKey,
      supersedesObservationId: input.observationId,
      createdByAccountId: actor.accountId,
    });
  } catch (error) {
    if (
      error instanceof FormulaRepositoryError
      && (error.code === 'SUPERSEDED_OBSERVATION' || error.code === 'IDEMPOTENCY_CONFLICT')
    ) {
      throw new PilotError(
        409,
        'That entry was already corrected. Reload and correct the newer entry.',
        'BODY_MASS_ALREADY_CORRECTED',
      );
    }
    throw error;
  }

  await writePilotAuditEvent(bodyMassCorrectionAuditEvent({
    actor,
    organizationId,
    athleteId: input.athleteId,
    observationId: saved.observationId,
    supersedesObservationId: input.observationId,
  }));
  const calculationFailed = await recalculateAfterCorrection(actor, {
    organizationId,
    athleteId: input.athleteId,
    contextId: original.context_id,
    supersededObservationId: input.observationId,
    replacementObservationId: saved.observationId,
  });
  return {
    observation_id: saved.observationId,
    supersedes_observation_id: input.observationId,
    calculation_failed: calculationFailed,
  };
}

/** The two steps the observations route runs after a superseding save, in
 *  its order. True when either failed. Logs the step and the corrected
 *  entry's id only: no weight, no name. */
async function recalculateAfterCorrection(
  actor: ActorIdentity,
  input: {
    organizationId: string;
    athleteId: string;
    contextId: string;
    supersededObservationId: string;
    replacementObservationId: string;
  },
): Promise<boolean> {
  let failed = false;
  const logFailure = (step: string, error: unknown) => {
    failed = true;
    console.error('[body-mass-correction] calculation after correction failed', {
      step,
      observationId: input.replacementObservationId,
      error: error instanceof Error ? error.message.split('\n')[0] : String(error),
    });
  };
  try {
    await recalculateForSupersededObservation({
      organizationId: input.organizationId,
      athleteId: input.athleteId,
      supersededObservationId: input.supersededObservationId,
      replacementObservationId: input.replacementObservationId,
    });
  } catch (error) {
    logFailure('recalculation', error);
  }
  if (canTriggerStoredCalculation(actor.role)) {
    try {
      await autoCalculateForObservationContext({
        organizationId: input.organizationId,
        athleteId: input.athleteId,
        contextId: input.contextId,
      });
    } catch (error) {
      logFailure('auto_calculation', error);
    }
  }
  return failed;
}

/**
 * The audit row a body-mass correction writes. Exported so the SHADOW feed
 * suite (shadowEventAthleteScope.pg.test.ts) can prove that THIS event, not a
 * hand-written likeness of it, reaches pilot.audit_events and nothing else.
 *
 * The weights themselves stay out of the audit row; the observations hold
 * them.
 *
 * shadow_mirror: false -- writePilotAuditEvent otherwise mirrors the row into
 * pilot.shadow_events, and listShadowEvents ties that mirror to the athlete
 * through details.athlete_id. Today the family allow-list
 * (FAMILY_ALLOWED_AUDIT_ENTITY_TYPES, auditReadAllowlist.ts) is empty, so the
 * athlete and their guardians read no SHADOW_AUDIT_* row in
 * /api/pilot/shadow/events anyway; this keeps "body mass corrected, <time>"
 * off the feed for every reader, and would if that list were ever filled. A child's
 * weight record is health data (OD-2026-10-04-029: the athlete or their
 * coach), and whether the family feed carries it is not decided;
 * athleteMinorLimits.ts holds the same line for a child's limits. The audit
 * table keeps the record.
 */
export function bodyMassCorrectionAuditEvent(input: {
  actor: Pick<ActorIdentity, 'accountId' | 'role'>;
  organizationId: string;
  athleteId: string;
  observationId: string;
  supersedesObservationId: string;
}): PilotAuditEvent {
  return {
    event_type: 'update',
    actor_account_id: input.actor.accountId,
    actor_role: input.actor.role,
    organization_id: input.organizationId,
    entity_type: 'athlete_body_mass',
    entity_id: input.observationId,
    details: { athlete_id: input.athleteId, supersedes_observation_id: input.supersedesObservationId },
    shadow_mirror: false,
  };
}
