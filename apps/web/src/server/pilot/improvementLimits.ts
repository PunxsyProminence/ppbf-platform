/**
 * Limits as data, for the options SHADOW lists for one athlete (docs/current/SHADOW_IMPROVE_DESIGN.md
 * section 6; build slice 1 of section 10). Pure: it reads nothing and writes nothing. In the app only
 * the accept route reaches it (improvementOutcomes.ts); no list is asked for yet. The Python copy (slice 3) is held to the golden vectors of improvementLimitsGolden.test.ts.
 *
 * COACH-SET DATA, NEVER AN APP NUMBER. Every limit here is one a coach set (athleteMinorLimits.ts,
 * athleteContactCaps.ts). Nothing proposes, defaults or derives one, and nothing is refused: an option past a
 * limit is taken out of the ordering and listed with the limit it passes, and the coach can still choose it
 * (OD-2026-10-10-004, ruling 2). No new gate (OD-2026-10-10-005, ruling 3).
 *
 * What it does, each from section 6:
 *  - For a minor, or an athlete with no date of birth (the reading counts one as a minor), all four coach-set
 *    limits must be set before options are listed: that is limitsStopReason, reused as it is.
 *  - A limit that cannot be read is never read as "none". For a minor it stops the list and says so. For an
 *    adult, the options it may touch are not ordered. limitsStopReason lets an adult's unreadable contact cap
 *    through; the check beside it here catches that, and a stored value that cannot be read, for anyone.
 *  - For a minor with no 7-day number, sparring-level options are not ordered, and the number is asked for.
 *  - Contact stage and the 7-day number are compared with the option's contact level. One not known is not
 *    ordered where a contact limit applies (a workout with a free-text step: always), and is still past what the
 *    levels that can be read pass. Heat minutes and
 *    supervision cannot be compared by code: each drill and workout waits for the coach's "fits this limit",
 *    given for that option and that limit row. Weight cut: no option is a weight cut, so nothing is compared.
 *
 * Holds and medical restrictions are not limits (section 6, "Not limits") and are not read here.
 */
import { CONTACT_STAGES, type ContactStage, contactStageRank } from './athleteContactCaps';
import { MINOR_LIMIT_TYPES, type MinorLimitType } from './athleteMinorLimits';
import { isGatedContactLevel } from './medicalRestrictions';
import { limitsStopReason } from './shadowCoachRecommendation';
import { ATHLETE_LIMITS_PAGE, SPARRING_CAPS_PAGE, type ShadowAthleteLimits } from './shadowContextBuilder';

export const SCALE_LEVELS = ['A', 'B', 'C'] as const;
export type ScaleLevel = (typeof SCALE_LEVELS)[number];

export type LimitName = MinorLimitType | 'highest_allowed_stage' | 'max_hard_open_sessions_per_7_days';
export const LIMIT_NAMES: readonly LimitName[] = [...MINOR_LIMIT_TYPES, 'highest_allowed_stage', 'max_hard_open_sessions_per_7_days'];

/** Where a coach sets each limit, so a screen can link to it. */
export const WHERE_LIMIT_IS_SET: Readonly<Record<LimitName, string>> = {
  heat_exposure_minutes_per_session: ATHLETE_LIMITS_PAGE,
  weight_cut_max_percent_body_weight: ATHLETE_LIMITS_PAGE,
  supervision: ATHLETE_LIMITS_PAGE,
  highest_allowed_stage: SPARRING_CAPS_PAGE,
  max_hard_open_sessions_per_7_days: SPARRING_CAPS_PAGE,
};

/** The two limits code cannot compare, which the coach confirms an option fits. */
export type ConfirmedLimit = 'heat_exposure_minutes_per_session' | 'supervision';
const CONFIRMED_LIMITS: readonly ConfirmedLimit[] = ['heat_exposure_minutes_per_session', 'supervision'];

/** A drill at a demand level: what its contact level is taken from. A null level is one that could not be read. */
export interface DrillContact {
  /** The drill's own contact level. */
  drillLevel: ContactStage | null;
  /** The demand level chosen, A to C; null when the coach picks it at delivery. */
  scaleLevel: ScaleLevel | null;
  /** The contact level of each demand level the drill has. A drill with none has an empty record. */
  demandLevels: Partial<Record<ScaleLevel, ContactStage | null>>;
}

/** One step of a workout template. */
export interface WorkoutItemContact extends DrillContact {
  /** The level stored on the step (pilot.workout_template_items.contact_level). */
  storedLevel: ContactStage | null;
  /** A free-text step, with no drill. Its stored level may be only the column's default, so it is not trusted. */
  freeText: boolean;
}

/**
 * One option to list. `key` is what a confirmation is matched on, so it must change whenever what was confirmed does:
 * a drill's key carries its demand level, and a workout's its template version. A "fits" given at demand level A
 * must never clear level C.
 */
export type ImprovementOption =
  | ({ key: string; kind: 'drill' } & DrillContact)
  | { key: string; kind: 'workout'; items: readonly WorkoutItemContact[] }
  | { key: string; kind: 'nutrition' };

/** The coach's answer for one option and one limit row; a changed limit has a new row id and needs a new answer. */
export interface FitConfirmation {
  optionKey: string;
  limitType: ConfirmedLimit;
  limitId: string;
  answer: 'fits' | 'does_not_fit';
}

export interface ImprovementLimitsInput {
  /** loadShadowAthleteLimits; null = refused, and nothing is said about limits. */
  reading: ShadowAthleteLimits | null;
  /** Hard or open sparring days in the 7 gym days ending today (countHardOrOpenSparringDays); null = not read. */
  hardOpenDaysIn7: number | 'unavailable' | null;
  options: readonly ImprovementOption[];
  /** Oldest first: where two answer the same option and row, the later one stands. */
  confirmations: readonly FitConfirmation[];
}

export type PastLimit =
  | { limit: 'highest_allowed_stage'; limitId: string; highestAllowedStage: ContactStage; optionLevel: ContactStage }
  | { limit: 'max_hard_open_sessions_per_7_days'; limitId: string; most: number }
  | { limit: ConfirmedLimit; limitId: string; answer: 'does_not_fit' };

export type NotOrderedReason =
  | { reason: 'limit_not_read'; limit: LimitName }
  | { reason: 'no_7_day_number' }
  | { reason: 'hard_open_days_not_counted' }
  | { reason: 'contact_level_not_known' }
  | { reason: 'free_text_item' };

/**
 * past_limit: listed under "Past a limit a coach set", never ordered or named, still open to the coach.
 * not_ordered: a limit or level it may touch could not be checked. confirm_first: everything code can check
 * passed; it is not compared until the coach confirms heat and supervision. clear: no limit stops it.
 */
export type OptionLimitStatus = 'past_limit' | 'not_ordered' | 'confirm_first' | 'clear';

export interface OptionLimits {
  key: string;
  kind: ImprovementOption['kind'];
  /** null: an option with no contact level (nutrition). */
  contactLevel: ContactStage | 'not_known' | null;
  status: OptionLimitStatus;
  pastLimits: PastLimit[];
  notOrdered: NotOrderedReason[];
  toConfirm: Array<{ limit: ConfirmedLimit; limitId: string }>;
}

export type ImprovementLimitsResult =
  | {
      kind: 'stopped';
      reason: 'limits_not_set' | 'limits_unavailable';
      /** For a minor: the coach-set limits not set. */
      missing: LimitName[];
      /** The limits that could not be read. */
      unreadable: LimitName[];
    }
  | {
      kind: 'listed';
      athleteIsMinor: boolean;
      /** Limits whose absence keeps an option out of the ordering, to be asked for. */
      askFor: LimitName[];
      options: OptionLimits[];
    };

function onLadder(value: unknown): value is ContactStage {
  return typeof value === 'string' && (CONTACT_STAGES as readonly string[]).includes(value);
}

/** The highest of these levels; not known when there are none or any is off the ladder. */
function highest(levels: readonly unknown[]): ContactStage | 'not_known' {
  let top: ContactStage | null = null;
  for (const level of levels) {
    if (!onLadder(level)) return 'not_known';
    if (top === null || contactStageRank(level) > contactStageRank(top)) top = level;
  }
  return top ?? 'not_known';
}

/** The drill's level and its demand level's; with no demand level chosen, every one it has (the coach picks one later). */
function drillParts(drill: DrillContact): unknown[] {
  const record: unknown = drill.demandLevels;
  // A record that is missing, or names a demand level that is not A to C, cannot be read: never "no demand levels".
  if (typeof record !== 'object' || record === null || Array.isArray(record)
    || Object.keys(record).some((scale) => !(SCALE_LEVELS as readonly string[]).includes(scale))) return [drill.drillLevel, undefined];
  const demand = record as Record<string, unknown>;
  const own = (scale: string): unknown => (Object.prototype.hasOwnProperty.call(demand, scale) ? demand[scale] : undefined);
  if (drill.scaleLevel === null) {
    // Every demand level the record holds, by key: a key whose value cannot be read (undefined too) is kept, never dropped.
    return [drill.drillLevel, ...SCALE_LEVELS.filter((scale) => Object.prototype.hasOwnProperty.call(demand, scale)).map(own)];
  }
  // A demand level named with no row behind it cannot be read.
  return [drill.drillLevel, (SCALE_LEVELS as readonly string[]).includes(drill.scaleLevel) ? own(drill.scaleLevel) : undefined];
}

/**
 * A workout's steps, every place in the list visited. A step that is missing (a hole, or not an object) is null:
 * it cannot be read. A list that is not a list is one step that cannot be read.
 */
function workoutSteps(option: Extract<ImprovementOption, { kind: 'workout' }>): Array<WorkoutItemContact | null> {
  const items: unknown = option.items;
  if (!Array.isArray(items)) return [null];
  return Array.from(items, (item: unknown) => (typeof item === 'object' && item !== null ? (item as WorkoutItemContact) : null));
}

/**
 * The contact level the limits compare an option at (section 6): a drill at the higher of its own and its
 * demand level's; a workout at the highest across its steps, each the higher of its stored, drill and demand
 * level. A workout with a free-text step, a step that cannot be read, or no steps, is not known. Null for nutrition.
 */
export function optionContactLevel(option: ImprovementOption): ContactStage | 'not_known' | null {
  if (option.kind === 'nutrition') return null;
  if (option.kind === 'drill') return highest(drillParts(option));
  const steps = workoutSteps(option);
  if (steps.length === 0 || steps.some((step) => step === null || step.freeText !== false)) return 'not_known';
  return highest((steps as WorkoutItemContact[]).flatMap((step) => [step.storedLevel, ...drillParts(step)]));
}

/**
 * For an option whose level is not known, the highest of the parts that can be read: it is at least there, so a
 * limit that floor passes is passed (section 6, "listed ... with the limit it passes"). A part not read, or a
 * free-text step's level that may be only the default, can only raise it.
 */
function knownFloor(option: ImprovementOption): ContactStage | null {
  if (option.kind === 'nutrition') return null;
  const parts = option.kind === 'drill'
    ? drillParts(option)
    : workoutSteps(option).flatMap((step) => (step === null ? [] : [step.storedLevel, ...drillParts(step)]));
  const readable = parts.filter(onLadder);
  return readable.length > 0 ? (highest(readable) as ContactStage) : null;
}

function isWholeFrom0(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function hasRowRecord(minorLimits: Exclude<ShadowAthleteLimits['minorLimits'], 'unavailable'>): boolean {
  const rows: unknown = minorLimits.limits;
  return typeof rows === 'object' && rows !== null;
}

/** The limits this reading holds but cannot be read: a part that failed, or a stored value that is not one. */
function unreadableLimits(reading: ShadowAthleteLimits): LimitName[] {
  const found: LimitName[] = [];
  if (reading.minorLimits === 'unavailable' || typeof reading.minorLimits.athleteIsMinor !== 'boolean' || !hasRowRecord(reading.minorLimits)) {
    found.push(...MINOR_LIMIT_TYPES);
  } else {
    for (const type of MINOR_LIMIT_TYPES) {
      const row: unknown = reading.minorLimits.limits[type];
      if (row === null) continue;
      // An omitted row, or one with no id to match a confirmation to, cannot be read.
      if (typeof row !== 'object') { found.push(type); continue; }
      const { limit_id: id, value_text: text, value_number: number } = row as Record<string, unknown>;
      const readable = typeof id === 'string' && id !== '' && (type === 'supervision'
        ? typeof text === 'string' && text.trim() !== ''
        : typeof number === 'number' && Number.isFinite(number) && number >= 0);
      if (!readable) found.push(type);
    }
  }
  const cap = reading.contactCap;
  if (cap === 'unavailable') {
    found.push('highest_allowed_stage', 'max_hard_open_sessions_per_7_days');
  } else if (cap !== null) {
    if (cap.highest_allowed_stage !== null && !onLadder(cap.highest_allowed_stage)) found.push('highest_allowed_stage');
    if (cap.max_hard_open_sessions_per_7_days !== null && !isWholeFrom0(cap.max_hard_open_sessions_per_7_days)) {
      found.push('max_hard_open_sessions_per_7_days');
    }
  }
  return found;
}

/** For a minor, the four coach-set limits that are not set: the same test limitsStopReason makes. */
function missingLimits(reading: ShadowAthleteLimits): LimitName[] {
  if (reading.minorLimits === 'unavailable' || reading.minorLimits.athleteIsMinor !== true) return [];
  const limits = reading.minorLimits.limits;
  const missing: LimitName[] = MINOR_LIMIT_TYPES.filter((type) => limits[type] === null);
  const cap = reading.contactCap;
  if (cap === null || (cap !== 'unavailable' && cap.highest_allowed_stage === null)) missing.push('highest_allowed_stage');
  return missing;
}

/** Whether a limit may touch an option at this level: a level not known may be any. */
function mayTouch(limit: LimitName, level: ContactStage | 'not_known' | null): boolean {
  if (level === null) return false;
  if (limit === 'highest_allowed_stage') return level === 'not_known' || level !== 'none';
  if (limit === 'max_hard_open_sessions_per_7_days') return level === 'not_known' || isGatedContactLevel(level);
  // Heat and supervision touch every drill and workout; no option is a weight cut.
  return limit !== 'weight_cut_max_percent_body_weight';
}

function checkOption(
  option: ImprovementOption,
  reading: ShadowAthleteLimits,
  athleteIsMinor: boolean,
  unreadable: readonly LimitName[],
  input: ImprovementLimitsInput,
): OptionLimits {
  const level = optionContactLevel(option);
  const at = level === 'not_known' ? knownFloor(option) : level;
  const pastLimits: PastLimit[] = [];
  const notOrdered: NotOrderedReason[] = [];
  const toConfirm: OptionLimits['toConfirm'] = [];

  // A free-text step is never trusted (section 6), nor is a step that cannot be read: it may be one. Any other level
  // that is not known matters only where a contact limit applies: for an adult, a limit that is not set stops nothing.
  const contactCap = reading.contactCap;
  const contactLimitApplies = athleteIsMinor || contactCap === 'unavailable'
    || (contactCap !== null && (contactCap.highest_allowed_stage !== null || contactCap.max_hard_open_sessions_per_7_days !== null));
  if (option.kind === 'workout' && workoutSteps(option).some((step) => step !== null && step.freeText !== false)) notOrdered.push({ reason: 'free_text_item' });
  else if (level === 'not_known' && (contactLimitApplies || (option.kind === 'workout' && workoutSteps(option).includes(null)))) {
    notOrdered.push({ reason: 'contact_level_not_known' });
  }
  for (const limit of unreadable) {
    if (mayTouch(limit, level)) notOrdered.push({ reason: 'limit_not_read', limit });
  }

  const cap = contactCap === 'unavailable' ? null : contactCap;
  if (cap && !unreadable.includes('highest_allowed_stage') && cap.highest_allowed_stage !== null
    && at !== null && contactStageRank(at) > contactStageRank(cap.highest_allowed_stage)) {
    pastLimits.push({ limit: 'highest_allowed_stage', limitId: cap.cap_id, highestAllowedStage: cap.highest_allowed_stage, optionLevel: at });
  }

  const most = cap && !unreadable.includes('max_hard_open_sessions_per_7_days') ? cap.max_hard_open_sessions_per_7_days : null;
  if (mayTouch('max_hard_open_sessions_per_7_days', level)) {
    if (most !== null && cap) {
      // "Would pass it": the option counted as one more hard or open day, as checkEntryAgainstCap counts an entry.
      const days = input.hardOpenDaysIn7;
      if (!isWholeFrom0(days)) notOrdered.push({ reason: 'hard_open_days_not_counted' });
      else if (at !== null && isGatedContactLevel(at) && days + 1 > most) {
        pastLimits.push({ limit: 'max_hard_open_sessions_per_7_days', limitId: cap.cap_id, most });
      }
    } else if (athleteIsMinor) {
      // A minor's list stops on an unreadable cap, so here the cap was read and holds no 7-day number.
      notOrdered.push({ reason: 'no_7_day_number' });
    }
  }

  if (reading.minorLimits !== 'unavailable' && option.kind !== 'nutrition') {
    for (const limit of CONFIRMED_LIMITS) {
      const row = reading.minorLimits.limits[limit];
      if (row === null || unreadable.includes(limit)) continue;
      const answers = input.confirmations.filter((c) => c.optionKey === option.key && c.limitType === limit && c.limitId === row.limit_id);
      const answer = answers.length > 0 ? answers[answers.length - 1].answer : null;
      if (answer === 'does_not_fit') pastLimits.push({ limit, limitId: row.limit_id, answer });
      else if (answer !== 'fits') toConfirm.push({ limit, limitId: row.limit_id });
    }
  }

  const status: OptionLimitStatus = pastLimits.length > 0 ? 'past_limit'
    : notOrdered.length > 0 ? 'not_ordered'
      : toConfirm.length > 0 ? 'confirm_first' : 'clear';
  return { key: option.key, kind: option.kind, contactLevel: level, status, pastLimits, notOrdered, toConfirm };
}

/**
 * The limits for one list of options: stopped, with what is missing or unreadable, or each option's standing.
 * It orders nothing and names nothing; the comparison (slice 2) orders only options that are 'clear'.
 * Throws 'duplicate_option_key' when two options share a key.
 */
export function checkImprovementLimits(input: ImprovementLimitsInput): ImprovementLimitsResult {
  const { reading } = input;
  // Minor limits read with no record of rows are read as minor limits that failed ('unavailable'), which stops the list
  // for anyone; limitsStopReason, which indexes the record for a minor, is not asked.
  if (reading && reading.minorLimits !== 'unavailable' && !hasRowRecord(reading.minorLimits)) {
    return { kind: 'stopped', reason: 'limits_unavailable', missing: [], unreadable: unreadableLimits(reading) };
  }
  const stop = limitsStopReason(reading);
  if (!reading) return { kind: 'stopped', reason: 'limits_unavailable', missing: [], unreadable: [] };
  const unreadable = unreadableLimits(reading);
  const missing = missingLimits(reading);
  // An age that is not true or false says nobody's age, so none of the minor limits can be read (unreadableLimits).
  const age = reading.minorLimits === 'unavailable' ? null : reading.minorLimits.athleteIsMinor;
  if (typeof age !== 'boolean') return { kind: 'stopped', reason: 'limits_unavailable', missing, unreadable };
  if (stop) return { kind: 'stopped', reason: stop, missing, unreadable };
  const athleteIsMinor = age;
  if (athleteIsMinor && unreadable.length > 0) return { kind: 'stopped', reason: 'limits_unavailable', missing, unreadable };
  // A confirmation is matched by key, so two options under one key would share the coach's answers.
  const keys = new Set<string>();
  for (const option of input.options) {
    if (keys.has(option.key)) throw new Error('duplicate_option_key');
    keys.add(option.key);
  }

  const options = input.options.map((option) => checkOption(option, reading, athleteIsMinor, unreadable, input));
  const askFor: LimitName[] = options.some((o) => o.notOrdered.some((r) => r.reason === 'no_7_day_number'))
    ? ['max_hard_open_sessions_per_7_days'] : [];
  return { kind: 'listed', athleteIsMinor, askFor, options };
}
