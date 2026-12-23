/**
 * The numbers the NUTRI-2 nutrition and recovery rules compare against, each with its source key (NUTRI-2 N2-5,
 * docs/current/NUTRI2_PLAN.md section 2.6; sources in section 1). PURE: no database, no clock, no import. Nothing reads this
 * module yet; the rules module (N2-8a), the weight-cut plan module (N2-9a) and the screens (N2-6a, N2-11) will.
 *
 * Rules this file keeps (plan section 2):
 * - Every number the app compares against is either a value here, with a source key, or set by a coach for one athlete or the
 *   gym with a reason. A value that is null here is NOT zero and NOT a default: the screen says "No <thing> set: ask the coach"
 *   and the comparison is not made (`kind: 'coach_set'`), or it waits for an owner question (`pendingQuestion`).
 * - Outside research is cited by KEY and in PPBF's own words, never quoted (OD-2026-10-02-013 answer 2A, L2b; the held-text
 *   guard). The Long Road is PPBF's own text and may be quoted.
 * - The values are PROPOSED, not policy, until the owner approves the plan. This file states what a source says; the owner decides
 *   what the gym does with it.
 */

export type SourceKind = 'external' | 'repo' | 'lead';

export interface NutritionSource {
  readonly key: string;
  readonly kind: SourceKind;
  /** Who and what, in PPBF's words. */
  readonly label: string;
  /** Where to find it (journal and year, DOI, PMID or PMC id, or the repo path). */
  readonly cite: string;
  /** OBSERVED means the plan's author read it; abstract-only sources never back a number that lives only in the full text. */
  readonly read: 'full_text' | 'abstract_only' | 'repo_text' | 'not_a_source';
}

export const NUTRITION_SOURCES: readonly NutritionSource[] = [
  { key: 'S1', kind: 'external', label: 'AASM consensus on pediatric sleep durations, endorsed by the AAP', cite: 'J Clin Sleep Med 2016;12(6):785-786, doi 10.5664/jcsm.5866', read: 'full_text' },
  { key: 'S2', kind: 'external', label: 'AASM methodology paper behind the pediatric sleep ranges', cite: 'J Clin Sleep Med 2016;12(11):1549-1561, PMID 27707447', read: 'abstract_only' },
  { key: 'S3', kind: 'external', label: 'AASM and SRS consensus on adult sleep duration', cite: 'J Clin Sleep Med 2015;11(6):591-592, PMC4442216', read: 'full_text' },
  { key: 'S4', kind: 'repo', label: 'The Long Road, LR-163 (sleep)', cite: 'apps/web/seed-data/training-tracks/seed_training_tracks.csv', read: 'repo_text' },
  { key: 'S5', kind: 'external', label: 'ACSM expert consensus statement on weight loss in weight-category sports', cite: 'Curr Sports Med Rep 2021, doi 10.1249/JSR.0000000000000831', read: 'full_text' },
  { key: 'S6', kind: 'external', label: 'ISSN position stand on nutrition and weight cutting in combat sports', cite: 'J Int Soc Sports Nutr 2025;22(1):2467909, PMC11894756', read: 'full_text' },
  { key: 'S7', kind: 'external', label: 'NATA position statement on safe weight loss and maintenance', cite: 'J Athl Train 2011;46(3):322-336, PMC3419563', read: 'full_text' },
  { key: 'S8', kind: 'external', label: 'PIAA wrestling weight-control manual (reproduces the NFHS rule), 2026-27', cite: 'PIAA 2026-27 Weight Control Program Manual', read: 'full_text' },
  { key: 'S9', kind: 'external', label: 'MSHSAA wrestling weight management program, 2025-26', cite: 'MSHSAA 2025-2026 manual', read: 'full_text' },
  { key: 'S10', kind: 'external', label: 'NCAA wrestling weight management program packet, 2024-25', cite: 'NCAA 2024-25 packet', read: 'full_text' },
  { key: 'S11', kind: 'external', label: 'AAP parent page on cutting weight in wrestling', cite: 'HealthyChildren.org, Cutting Weight: A Major Problem in Wrestling', read: 'full_text' },
  { key: 'S12', kind: 'external', label: 'AAP clinical report on healthy weight-control practices in young athletes', cite: 'Pediatrics 2017;140(3):e20171871, PMID 28827381', read: 'full_text' },
  { key: 'S13', kind: 'external', label: 'USA Boxing national rule book, effective 1 Jan 2026 (weigh-in rules; names no youth hydration, minimum-weight or weight-loss rule)', cite: 'USA Boxing Rule Book 2026', read: 'full_text' },
  { key: 'S14', kind: 'external', label: 'IOC consensus on dietary supplements and the high-performance athlete', cite: 'Br J Sports Med 2018;52(7):439-455, PMC5867441', read: 'full_text' },
  { key: 'S15', kind: 'external', label: 'ISSN position stand on creatine', cite: 'J Int Soc Sports Nutr 2017;14:18, PMC5469049', read: 'full_text' },
  { key: 'S16', kind: 'external', label: 'AAP clinical report on performance-enhancing substances in youth', cite: 'Pediatrics 2016;138(1):e20161300, PMID 27354458', read: 'abstract_only' },
  { key: 'S17', kind: 'external', label: 'ISSN position stand on protein and exercise', cite: 'J Int Soc Sports Nutr 2017;14:20, PMC5477153', read: 'full_text' },
  { key: 'S18', kind: 'external', label: 'AND, DC and ACSM joint position on nutrition and athletic performance', cite: 'Med Sci Sports Exerc 2016;48(3):543-568, PMID 26891166', read: 'abstract_only' },
  { key: 'S19', kind: 'external', label: 'IOC consensus on relative energy deficiency in sport (REDs)', cite: 'Br J Sports Med 2023;57(17):1073-1097, PMID 37752011', read: 'full_text' },
  { key: 'S20', kind: 'external', label: 'Descriptive study of elite male boxers: usual intake and pre-competition intake', cite: 'J Sports Sci 2015;33(5):437-448, PMID 25259507', read: 'abstract_only' },
  { key: 'S21', kind: 'external', label: 'Systematic review of subjective and objective training-load measures', cite: 'Br J Sports Med 2016, PMC4789708', read: 'full_text' },
  { key: 'S22', kind: 'external', label: 'IOC consensus on load in sport, part 2', cite: 'Br J Sports Med 2016, PMC5013087', read: 'full_text' },
  { key: 'S23', kind: 'external', label: 'NSF Certified for Sport (batch search)', cite: 'https://www.nsfsport.com/', read: 'full_text' },
  { key: 'S24', kind: 'external', label: 'Informed Sport (batch search)', cite: 'https://sport.wetestyoutrust.com/', read: 'full_text' },
  { key: 'S25', kind: 'repo', label: 'The Long Road, LR-154 (body mass), LR-157 (fluids) and LR-160 (supplements)', cite: 'apps/web/seed-data/training-tracks/seed_training_tracks.csv', read: 'repo_text' },
  { key: 'S26', kind: 'lead', label: 'Research files that are leads only (not in the repo); no value rests on them', cite: 'plan section 1', read: 'not_a_source' },
  { key: 'S27', kind: 'external', label: 'Australian Institute of Sport supplement page on caffeine', cite: 'Australian Sports Commission, AIS caffeine page', read: 'full_text' },
] as const;

export const NUTRITION_SOURCE_KEYS: ReadonlySet<string> = new Set(NUTRITION_SOURCES.map((source) => source.key));

/** An owner decision (OD-...) or other repo record a value rests on, instead of an outside source key. */
export type ValueBasis = string;

export type Who = 'all' | 'adult_18_plus' | 'under_18' | 'age_13_17' | 'age_8_12' | 'under_8' | 'no_date_of_birth';

/** default: the app shows or uses it unless a coach overrides; coach_set: no value here, the coach sets it; information: shown beside, never a threshold;
 *  rule: a threshold the app checks (the owner's Question 1 decides the save); unchanged: already in the app. */
export type ValueKind = 'default' | 'coach_set' | 'information' | 'rule' | 'unchanged';

export interface Range {
  readonly low: number;
  readonly high: number;
}

export interface NutritionValue {
  /** The plan's key (PROPOSED). */
  readonly key: string;
  readonly who: Who;
  readonly kind: ValueKind;
  /** Source keys from NUTRITION_SOURCES. May be empty only when `basis` names an owner decision, or the value is "none". */
  readonly sources: readonly string[];
  readonly basis?: ValueBasis;
  /** Sources shown BESIDE the value (labelled), not the ones the value rests on. */
  readonly shownBeside?: readonly string[];
  /** The owner's question that must be answered before the value is ruled (the value is then null). */
  readonly pendingQuestion?: 2;
  /** The value. null = none: ask the coach, or wait for the question. Numbers only; words stay in the plan. */
  readonly value: Readonly<Record<string, number | string | null | Range>> | null;
  /** A short label the screens may use; never a condition name. */
  readonly label: string;
}

const range = (low: number, high: number): Range => ({ low, high });

export const NUTRITION_VALUES: readonly NutritionValue[] = [
  { key: 'SLEEP_13_17', who: 'age_13_17', kind: 'default', sources: ['S1', 'S2', 'S4'], value: { hoursPer24h: range(8, 10) }, label: 'Sleep, ages 13 to 17' },
  { key: 'SLEEP_8_12', who: 'age_8_12', kind: 'default', sources: ['S1', 'S4'], pendingQuestion: 2, value: null, label: 'Sleep, ages 8 to 12 (waits for the owner)' },
  { key: 'SLEEP_UNDER_8', who: 'under_8', kind: 'coach_set', sources: [], shownBeside: ['S1', 'S2'], value: null, label: 'Sleep, under 8 (the coach sets it)' },
  { key: 'SLEEP_NO_DOB', who: 'no_date_of_birth', kind: 'coach_set', sources: [], value: null, label: 'Sleep, no date of birth (the coach sets it)' },
  { key: 'SLEEP_ADULT', who: 'adult_18_plus', kind: 'default', sources: ['S4'], shownBeside: ['S3'], basis: 'D-PK74-4', value: { hoursPer24h: range(8, 10) }, label: 'Sleep, adults (Long Road, during heavy training)' },
  { key: 'DESCENT_CEILING', who: 'adult_18_plus', kind: 'default', sources: ['S7', 'S10'], value: { percentBodyMassPerWeek: 1.5 }, label: 'Weekly descent ceiling, average' },
  {
    key: 'DESCENT_CEILING_YOUTH', who: 'under_18', kind: 'default', sources: ['S8', 'S12'],
    value: { percentBodyMassPerWeek: 1.5, kgPerWeekGrowing: 0.45, kgPerWeekMature: 0.9, ruleOfThumb: 'lower_of_percent_and_kg' },
    label: 'Weekly descent ceiling for a minor (exception path only; clinical guidance transferred)',
  },
  {
    // D20 (SHADOW decision of 2026-12-22, build item 21): the cutoff is NATA 2011's (S7) and the wait MSHSAA 2025-26's (S9); only a refractometer
    // reading can meet it (hydrationCheck.ts). The criterion only: the youth exception path this step belongs to waits for NUTRI-2 Question 3.
    key: 'HYDRATION_TEST_YOUTH', who: 'under_18', kind: 'default', sources: ['S7', 'S9'], shownBeside: ['S8', 'S12'],
    value: {
      specificGravityBelow: 1.02, retestHours: 48, acceptedMethod: 'refractometer', cutoffSource: 'S7', retestSource: 'S9',
      shownSpecificGravityNfhsPiaa: 1.025, shownSpecificGravityAapOptimal: 1.01, shownRetestHoursPiaaNataNcaa: 24,
    },
    label: 'Urine specific gravity before a body-fat entry (PPBF composite of the strictest cited values, PROPOSED)',
  },
  {
    key: 'BODY_FAT_FLOOR_YOUTH', who: 'under_18', kind: 'default', sources: ['S8'], shownBeside: ['S9', 'S12', 'S7'],
    value: { percentMale: 7, percentFemale: 19, shownPercentFemaleAlt: 12, shownPercentFemaleLowestAdolescent: 14 }, label: 'Minimum body fat for a minor (a floor, not a goal)',
  },
  {
    key: 'MACRO_REF_YOUTH', who: 'under_18', kind: 'information', sources: ['S12'],
    value: { carbohydrateGPerKgDay: range(6, 10), proteinGPerKgDay: range(0.85, 1.7), fatGPerKgDay: 1 }, label: 'Macronutrient reference for a minor (target is coach-set)',
  },
  { key: 'DESCENT_ADULT_RANGE', who: 'adult_18_plus', kind: 'information', sources: ['S6'], value: { kgPerWeek: range(0.5, 1) }, label: 'Adult weekly descent range' },
  { key: 'UNPLANNED_LOSS', who: 'all', kind: 'default', sources: ['S25'], value: { percentBodyMassPerWeek: 1 }, label: 'Unplanned body-mass loss (Long Road LR-154)' },
  { key: 'BODY_MASS_FLAG', who: 'all', kind: 'unchanged', sources: [], basis: 'OD-2026-10-04-006', value: { percentBodyMass: 5, windowDays: 7 }, label: 'Body-mass change flag already in the app' },
  {
    key: 'ACUTE_LOSS', who: 'adult_18_plus', kind: 'information', sources: ['S5', 'S6'],
    value: {
      acsmFewDisadvantagesPercent: range(2, 3), acsmSubstantialAbovePercent: 3, issnSupervisedWithin24hPercent: range(2, 4), issnOver24To72hPercent: range(4.4, 6.7),
    },
    label: 'Acute loss references, shown beside the coach\'s entry',
  },
  { key: 'ACUTE_LOSS_MINOR', who: 'under_18', kind: 'coach_set', sources: [], basis: 'OD-2026-10-06-024', value: null, label: 'Acute loss for a minor (the coach-set percentage)' },
  {
    key: 'MACRO_FLOOR_ADULT', who: 'adult_18_plus', kind: 'information', sources: ['S6'],
    value: { carbohydrateGPerKgDay: range(3, 4), proteinGPerKgDay: range(1.2, 2), fatGPerKgDay: range(0.5, 1) }, label: 'Macronutrient references during a descent (target is coach-set)',
  },
  { key: 'PROTEIN_GENERAL', who: 'adult_18_plus', kind: 'information', sources: ['S17'], value: { gPerKgDay: range(1.4, 2) }, label: 'General protein reference' },
  { key: 'ENERGY', who: 'all', kind: 'coach_set', sources: [], shownBeside: ['S6'], value: null, label: 'Energy target (the coach enters kcal; the source names a method, not a number)' },
  { key: 'LR160_ADULT', who: 'adult_18_plus', kind: 'rule', sources: ['S25'], shownBeside: ['S14'], value: { parsedBy: 'longRoadDoseRule.ts' }, label: 'Long Road supplement doses (the rule is in longRoadDoseRule.ts)' },
  { key: 'LR160_MINOR', who: 'under_18', kind: 'coach_set', sources: ['S25'], value: null, label: 'A minor\'s dose range is the coach\'s; the Long Road number is shown as "adult reference"' },
  { key: 'CAFFEINE_YOUTH_REF', who: 'under_18', kind: 'information', sources: ['S27'], value: { mgPerKgDayBelow: 2.5 }, label: 'Caffeine reference for under 18' },
  { key: 'CAFFEINE_ADULT_REF', who: 'adult_18_plus', kind: 'information', sources: ['S27'], value: { mgAtOneTimeAtMost: 200, mgPerDayAllSourcesAtMost: 400 }, label: 'Caffeine reference for adults' },
] as const;

const BY_KEY = new Map<string, NutritionValue>(NUTRITION_VALUES.map((entry) => [entry.key, entry]));

export function nutritionValue(key: string): NutritionValue | undefined {
  return BY_KEY.get(key);
}
