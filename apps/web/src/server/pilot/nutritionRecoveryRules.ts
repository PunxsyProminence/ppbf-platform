import { gymDayIso } from '@/src/lib/gymTime';
import { exactProduct } from '@/src/shared/exactDecimal';
import { RULE_WINDOW_DAYS, type RuleKey } from '@/src/shared/nutritionRecoveryRuleKeys';

import { BODY_MASS_WINDOW_DAYS, summarizeBodyMass } from './athleteBodyMass';
import { listDoseAmounts } from './athleteDoseAmounts';
import { withDoseChecksSoft } from './athleteDoseCheck';
import { listIntakeAmountDays } from './athleteIntakeAmounts';
import { readRuleTargetFacts, type RuleTargetFacts } from './athleteNutritionTargets';
import { query } from './db';
import {
  type DaySeries,
  type EffectiveRuleSetting,
  type RuleFacts,
} from './nutritionRecoveryRuleEngine';
import { PLAN_FACTS_UNKNOWN, dosesOutsideRangeFrom, entryWindowState, sleepTargetLowFrom, weeklyLossPercentFrom } from './nutritionRecoveryFacts';
import { readEffectiveSettingsForRules } from './nutritionRecoverySettings';

/**
 * The loader of the nutrition and recovery rules (lane NUTRI-2, N2-8a part 2b; docs/current/NUTRI2_PLAN.md 2.2, 2.4 and 4.3; App Overwatch's rulings of 2026-12-19). It
 * READS what the rules engine needs for a LIST of athletes and hands it over as settings and facts. It decides nothing (nutritionRecoveryRuleEngine.ts does) and WRITES
 * nothing (the alert writer and run log are N2-8a part 2c).
 *
 * WHO. The caller has already run its own gate and passes only the athletes it may reach (the coach board's roster, or the one athlete whose input was just saved).
 * Every query here is scoped by the organization the caller passes and by the athlete ids it passes; nothing is read for anyone else.
 *
 * A FAILED READ IS UNKNOWN, NEVER CLEAR. Each family of reads runs on its own: if it throws, that family's facts become the unknown value (an empty series, null) and the
 * read's name is added to `failedReads` (static names, never data) for the run log; the other families are not affected. A failed read never turns into 0, "none" or an
 * inside. The one exception is an invalid `now`, which is a caller bug and throws before any read (a RangeError must not be read as "no date of birth").
 *
 * THE CHECK-IN READER names exactly the columns it needs: sleep_hours, fatigue, soreness and energy, with the athlete and the day. It does not read
 * the sleep-opportunity answer (the sleep rule compares the hours slept, plan 2.4), a note, or any other answer, and never a wildcard select. Session quality comes from the athlete's
 * after-training log (its own column); intake from the amounts module; doses from the dose module and its check (only OPEN supplement entries: started by today and not ended before the window, reading the entry's two dates only); the body mass from the body-mass summary.
 *
 * DAYS. The window is the last RULE_WINDOW_DAYS gym days ending today, OLDEST FIRST, by calendar arithmetic on the gym's day (never 24-hour steps). A day with no answer is
 * null. Session quality is the mean of the day's logs (a day can have several sessions).
 *
 * PLAN FACTS ARE ALL UNKNOWN until N2-9a's plan module lands (PLAN_FACTS_UNKNOWN; one reader per table). CARRY-FORWARD for N2-9a: switch this loader to that module's reader.
 *
 * PROTEIN. The protein target is in grams per kg, the log in grams, so the loader needs a body mass: the athlete's latest weigh-in INSIDE the 7-day window
 * (BODY_MASS_WINDOW_DAYS); with none, the protein target is unknown (null), never a guess.
 */

export interface RecoveryInputs {
  /** The effective settings; null = UNKNOWN (the settings read failed, or the athlete is not a live athlete here): never read as "no rule is on". */
  readonly settings: Partial<Record<RuleKey, EffectiveRuleSetting>> | null;
  readonly facts: RuleFacts;
  /** Names of the read families that failed (static names, never data); empty when everything was read. */
  readonly failedReads: readonly string[];
}

const DAY_MS = 86_400_000;

/** The last RULE_WINDOW_DAYS gym days ending on `now`'s gym day, oldest first, as YYYY-MM-DD. Calendar arithmetic, so a clock change cannot repeat or skip a day. */
export function windowDays(now: Date): string[] {
  const today = gymDayIso(now);
  if (!today) throw new RangeError('windowDays: not a valid time');
  const [year, month, day] = today.split('-').map(Number);
  const end = Date.UTC(year, month - 1, day);
  const days: string[] = [];
  for (let back = RULE_WINDOW_DAYS - 1; back >= 0; back -= 1) days.push(new Date(end - back * DAY_MS).toISOString().slice(0, 10));
  return days;
}

const EMPTY_DAYS: DaySeries = [null, null, null, null, null, null, null];

/** Every fact unknown: the facts of an athlete nothing was read for. */
const NOTHING_KNOWN: RuleFacts = {
  fatigue: EMPTY_DAYS, soreness: EMPTY_DAYS, energy: EMPTY_DAYS, sessionQuality: EMPTY_DAYS, sleepHours: EMPTY_DAYS, sleepTargetLow: null,
  intakeKcal: EMPTY_DAYS, kcalTarget: null, kcalTargetMax: null, intakeProteinG: EMPTY_DAYS, proteinTargetG: null, proteinTargetMaxG: null, weeklyLossPercent: null, ...PLAN_FACTS_UNKNOWN, dosesOutsideRange: null,
};

const seriesOf = (days: readonly string[], byDay: ReadonlyMap<string, number>): DaySeries => days.map((day) => byDay.get(day) ?? null);

async function attempt<T>(name: string, failed: string[], read: () => Promise<T>, unknown: T): Promise<T> {
  try {
    return await read();
  } catch {
    failed.push(name);
    return unknown;
  }
}

interface CheckInRow {
  athlete_id: string;
  day: string;
  sleep_hours: number | null;
  fatigue: number | null;
  soreness: number | null;
  energy: number | null;
}

interface SessionRow {
  athlete_id: string;
  session_quality: number | null;
  created_at: string | Date;
}

interface AthleteRow {
  athlete_id: string;
  dob: string | null;
}

/**
 * The settings and facts for each athlete passed. `athleteIds` are the roster the caller may reach; an id that is not a live athlete of this organization gets
 * no settings (null) and no facts (every series empty, every number null): nothing is read for it and nothing is known, never an error. If the liveness read itself fails,
 * the same holds for every athlete passed.
 */
export async function loadRecoveryInputs(
  organizationId: string,
  athleteIds: readonly string[],
  now: Date = new Date(),
): Promise<Map<string, RecoveryInputs>> {
  if (Number.isNaN(now.getTime())) throw new RangeError('loadRecoveryInputs: not a valid time');
  const ids = [...new Set(athleteIds)];
  const out = new Map<string, RecoveryInputs>();
  if (ids.length === 0) return out;
  const days = windowDays(now);
  const first = days[0];
  const last = days[days.length - 1];
  const failed: string[] = [];

  // LIVENESS FIRST. Only athletes that are live in this organization are read at all: a soft-deleted athlete's rows are never read (deletion ends the athlete's
  // sessions, OD-2026-09-29-002 item 10). If this read fails, liveness is unknown, so NOTHING is read for anyone (fail closed): every athlete reads as nothing known.
  const athletes = await attempt('athletes', failed, () => query<AthleteRow>(
    `select athlete_id, to_char(dob, 'YYYY-MM-DD') as dob from pilot.athletes where organization_id = $1 and athlete_id = any($2::text[]) and deleted_at is null`,
    [organizationId, ids],
  ), null as AthleteRow[] | null);
  const live = (athletes ?? []).map((row) => row.athlete_id);
  const readIds = live;

  const [settings, checkIns, sessions, targets] = readIds.length === 0
    ? [null, null, null, null] as [Map<string, Partial<Record<RuleKey, EffectiveRuleSetting>>> | null, CheckInRow[] | null, SessionRow[] | null, Map<string, RuleTargetFacts> | null]
    : await Promise.all([
      attempt('settings', failed, () => readEffectiveSettingsForRules(organizationId, readIds), null as Map<string, Partial<Record<RuleKey, EffectiveRuleSetting>>> | null),
      attempt('check_ins', failed, () => query<CheckInRow>(
        `select athlete_id, checked_in_on::text as day, sleep_hours::float8 as sleep_hours, fatigue, soreness, energy
           from pilot.athlete_check_ins
          where organization_id = $1 and athlete_id = any($2::text[]) and checked_in_on between $3::date and $4::date`,
        [organizationId, readIds, first, last],
      ), null as CheckInRow[] | null),
      attempt('session_logs', failed, () => query<SessionRow>(
        `select athlete_id, session_quality, created_at
           from pilot.athlete_session_logs
          where organization_id = $1 and athlete_id = any($2::text[]) and session_quality is not null and created_at >= $3::timestamptz`,
        [organizationId, readIds, new Date(Date.parse(`${first}T00:00:00Z`) - DAY_MS).toISOString()],
      ), null as SessionRow[] | null),
      attempt('targets', failed, () => readRuleTargetFacts(organizationId, readIds), null as Map<string, RuleTargetFacts> | null),
    ]);
  const dobById = new Map((athletes ?? []).map((row) => [row.athlete_id, row.dob]));
  const liveSet = new Set(live);

  for (const id of ids) {
    // Not a live athlete here (or liveness unknown): nothing is read for them, and nothing is known.
    if (!liveSet.has(id)) {
      out.set(id, { settings: null, facts: NOTHING_KNOWN, failedReads: [...new Set(failed)] });
      continue;
    }
    const mine: string[] = [...failed];
    const checkRows = (checkIns ?? []).filter((row) => row.athlete_id === id);
    const column = (field: 'sleep_hours' | 'fatigue' | 'soreness' | 'energy'): DaySeries =>
      seriesOf(days, new Map(checkRows.flatMap((row) => (row[field] === null ? [] : [[row.day, row[field] as number] as const]))));

    // Session quality: the mean of each gym day's logs.
    const perDay = new Map<string, number[]>();
    for (const row of (sessions ?? []).filter((candidate) => candidate.athlete_id === id)) {
      const day = gymDayIso(new Date(row.created_at));
      if (!day || day < first || day > last || row.session_quality === null) continue;
      perDay.set(day, [...(perDay.get(day) ?? []), row.session_quality]);
    }
    const sessionQuality = seriesOf(days, new Map([...perDay].map(([day, values]) => [day, values.reduce((sum, value) => sum + value, 0) / values.length])));

    const intake = await attempt('intake_amounts', mine, async () => {
      const list = await listIntakeAmountDays(organizationId, id);
      return list.days;
    }, null);
    const kcalByDay = new Map<string, number>();
    const proteinByDay = new Map<string, number>();
    for (const row of intake ?? []) {
      if (row.energy_kcal !== null) kcalByDay.set(row.logged_on, row.energy_kcal);
      if (row.protein_g !== null) proteinByDay.set(row.logged_on, row.protein_g);
    }

    const mass = await attempt('body_mass', mine, () => summarizeBodyMass(organizationId, id, now), null);
    const latest = mass?.latest ?? null;
    const age = latest ? now.getTime() - Date.parse(latest.observed_at) : null;
    const bodyMassKg = latest && age !== null && age >= 0 && age <= BODY_MASS_WINDOW_DAYS * DAY_MS ? latest.kilograms : null;

    const doseChecks = await attempt('doses', mine, async () => {
      const list = await listDoseAmounts(organizationId, id);
      if (list.doses.length === 0) return [];
      // Only OPEN entries count (App Overwatch, 2026-12-19): started on or before the gym's today, and not ended before the window's first day. An entry that ended
      // before the window, or starts in the future, is excluded; an entry whose dates cannot be read is UNKNOWN (counted as an unavailable check), never excluded.
      const dates = await query<{ use_id: string; started_on: string | null; ended_on: string | null }>(
        `select use_id, started_on::text as started_on, ended_on::text as ended_on
           from pilot.athlete_supplement_uses
          where organization_id = $1 and athlete_id = $2 and use_id = any($3::text[])`,
        [organizationId, id, [...new Set(list.doses.map((dose) => dose.use_id))]],
      );
      const byUse = new Map(dates.map((row) => [row.use_id, row]));
      const open: typeof list.doses = [];
      let unreadable = 0;
      for (const dose of list.doses) {
        const state = entryWindowState(byUse.get(dose.use_id), { first, today: last });
        if (state === 'unknown') unreadable += 1;
        else if (state === 'open') open.push(dose);
      }
      const checked = await withDoseChecksSoft(organizationId, id, open, now);
      return [...checked.doses.map((dose) => dose.check), ...Array.from({ length: unreadable }, (): { status: 'unavailable'; reason: null } => ({ status: 'unavailable', reason: null }))];
    }, null);

    const target = targets?.get(id) ?? null;
    const dob = dobById.get(id) ?? null;
    const facts: RuleFacts = {
      fatigue: column('fatigue'),
      soreness: column('soreness'),
      energy: column('energy'),
      sessionQuality,
      sleepHours: column('sleep_hours'),
      // No targets read, or no live athlete row, is unknown: the sleep rule reads "not enough data", never a made-up band.
      sleepTargetLow: target && athletes && dobById.has(id) ? sleepTargetLowFrom({ dob, override: target.sleepTarget, now }) : null,
      intakeKcal: seriesOf(days, kcalByDay),
      kcalTarget: target?.energyKcalMin ?? null,
      kcalTargetMax: target?.energyKcalMax ?? null,
      intakeProteinG: seriesOf(days, proteinByDay),
      // Both ends EXACT, and kept exact into the engine's comparison (PR #2977 rounds 2 and 3, F1): 1.4 g/kg x 51 kg in binary floating point is 71.39999999999999, so a
      // logged 71.4 g read as above the top; 1.1 x 50 is 55.00000000000001, so a logged 55 g read as below the low end; and 1.4 x 51.07142857142857 is exactly
      // 71.499999999999998, whose nearest number is 71.5, so a number would let a logged 71.5 g read as at the top. Worked the same way, two equal ends stay one number.
      proteinTargetG: target?.proteinGPerKgMin != null && bodyMassKg !== null ? exactProduct(target.proteinGPerKgMin, bodyMassKg) : null,
      proteinTargetMaxG: target?.proteinGPerKgMax != null && bodyMassKg !== null ? exactProduct(target.proteinGPerKgMax, bodyMassKg) : null,
      weeklyLossPercent: mass ? weeklyLossPercentFrom(mass.change) : null,
      ...PLAN_FACTS_UNKNOWN,
      dosesOutsideRange: dosesOutsideRangeFrom(doseChecks),
    };
    out.set(id, { settings: settings ? (settings.get(id) ?? {}) : null, facts, failedReads: [...new Set(mine)] });
  }
  return out;
}
