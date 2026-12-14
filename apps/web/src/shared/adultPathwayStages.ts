/**
 * THE FOUR ADULT GOAL SETS, and where they sit on the Backbone spine.
 *
 * Owner decision (Jason, 2026-10-03, asked in the adult-pathway lane): stage
 * names Foundation / Intermediate / Advanced / Elite "Use as-is"; goals and
 * caveat wording "Approve", each goal "ticked only by a coach"; stage is
 * "Coach-set". Source material: the elite-boxing research synthesis
 * (overwatch lane-inbox file dated 2026-10-04; adult scope).
 *
 * SINCE THE BACKBONE (Jason, 2026-10-24): the 18-stage spine in
 * pilot.pathway_stages replaces these four as the stages a coach places an
 * athlete on (D1). D2 puts each old stage on the spine (foundation T1,
 * intermediate T2, advanced AM1, elite AM2), and these goal sets show under
 * those four spine stages only; every other stage has no goal section until
 * a goals catalog exists (P4, FUTURE; Overwatch's answer Q4 on PR #2308).
 * D3: an under-18 placed outside Y1-Y5, FT1 and RC1 needs a short reason
 * from the coach, then saves.
 *
 * TWO RULES THIS FILE OBEYS
 *
 * 1. TIME RANGES ARE ROUGH ESTIMATES. The synthesis tags every timeline
 *    [AI-H] -- an uncited heuristic. They are stored as ranges and only ever
 *    shown beside ADULT_PATHWAY_CAVEAT, never as a single number or a due date.
 *
 * 2. NOTHING HERE PROMOTES ANYONE. A stage holds no hours, sessions, levels,
 *    dates or thresholds, so nothing can compute "this athlete is now
 *    Intermediate" from it. Each goal is a checkpoint a coach confirms; a coach
 *    decides when a stage is reached. adultPathwayStages.test.ts fails if a
 *    stage or goal gains a field outside the allowed set.
 */

export const ADULT_PATHWAY_CAVEAT =
  'These time ranges are rough estimates, not research-backed. Everyone moves at their own pace; '
  + 'a coach decides when a stage is reached.';

// States the SOURCE's scope only (the synthesis covers healthy adults). Any
// policy for youth athletes is an owner decision not yet made, so this line
// makes no claim about them.
export const ADULT_PATHWAY_SCOPE = 'These stages were written for adults.';

export const ADULT_PATHWAY_STAGE_KEYS = ['foundation', 'intermediate', 'advanced', 'elite'] as const;
export type AdultPathwayStageKey = (typeof ADULT_PATHWAY_STAGE_KEYS)[number];

export interface AdultPathwayGoal {
  /** Stable key, so a coach's confirmation can name the goal it confirms. */
  readonly key: string;
  readonly text: string;
}

export interface AdultPathwayStage {
  readonly key: AdultPathwayStageKey;
  readonly name: string;
  /** A rough range in plain words. Never a single number, never a date. */
  readonly typicalRange: string;
  readonly goals: readonly AdultPathwayGoal[];
}

export const ADULT_PATHWAY_STAGES: readonly AdultPathwayStage[] = [
  {
    key: 'foundation',
    name: 'Foundation',
    typicalRange: 'About the first 12 to 18 months',
    goals: [
      { key: 'stance_guard', text: 'Stance and guard' },
      { key: 'footwork', text: 'Footwork' },
      { key: 'straight_punches', text: 'Straight punches' },
      { key: 'basic_defence', text: 'Basic defence (block, parry, slip, roll)' },
      { key: 'aerobic_base', text: 'Aerobic base' },
      { key: 'controlled_touch_sparring', text: 'Controlled touch sparring after defence is solid' },
    ],
  },
  {
    key: 'intermediate',
    name: 'Intermediate',
    typicalRange: 'About 1.5 to 3 or more years',
    goals: [
      { key: 'hooks_uppercuts_combinations', text: 'Hooks, uppercuts, combinations' },
      { key: 'distance_timing', text: 'Distance and timing' },
      { key: 'strength_then_power', text: 'Strength then power blocks' },
      { key: 'hard_sparring_weekly', text: 'Hard sparring kept to about once a week' },
    ],
  },
  {
    key: 'advanced',
    name: 'Advanced',
    typicalRange: 'About 3 to 6 or more years',
    goals: [
      { key: 'own_style', text: 'Own style' },
      { key: 'film_study', text: 'Film study' },
      { key: 'planned_strength_conditioning', text: 'Planned strength and conditioning' },
    ],
  },
  {
    key: 'elite',
    name: 'Elite',
    typicalRange: 'About 6 to 10 or more years, and not guaranteed',
    goals: [
      { key: 'elite_competition', text: 'Competing at elite level — not guaranteed for anyone' },
    ],
  },
];

export function isAdultPathwayStageKey(value: unknown): value is AdultPathwayStageKey {
  return typeof value === 'string' && (ADULT_PATHWAY_STAGE_KEYS as readonly string[]).includes(value);
}

export function adultPathwayStage(key: AdultPathwayStageKey): AdultPathwayStage {
  const stage = ADULT_PATHWAY_STAGES.find((s) => s.key === key);
  if (!stage) throw new Error(`Unknown adult pathway stage: ${key}`);
  return stage;
}

/** D2 (Jason, 2026-10-24): each old adult stage's place on the spine. */
export const SPINE_STAGE_FOR_GOAL_SET: Readonly<Record<AdultPathwayStageKey, string>> = {
  foundation: 'T1',
  intermediate: 'T2',
  advanced: 'AM1',
  elite: 'AM2',
};

/**
 * A stage key as the spine names it: an old adult key goes through D2, any
 * other key is returned as given. Placements written before migration B
 * (BB-1c) still hold old keys; this is how they read.
 */
export function spineStageKey(key: string): string {
  return isAdultPathwayStageKey(key) ? SPINE_STAGE_FOR_GOAL_SET[key] : key;
}

/** The goal set shown under a spine stage (or an old key), or null: most stages have none. */
export function goalSetForStage(key: string): AdultPathwayStage | null {
  const spine = spineStageKey(key);
  return ADULT_PATHWAY_STAGES.find((s) => SPINE_STAGE_FOR_GOAL_SET[s.key] === spine) ?? null;
}

/** D3's own list: an under-18 placed on one of these needs no reason. */
export const NO_REASON_STAGE_KEYS = ['Y1', 'Y2', 'Y3', 'Y4', 'Y5', 'FT1', 'RC1'] as const;

/** An athlete's age as the pathway reads it. No date of birth is its own answer, never "adult". */
export type PathwayAgeBasis = 'adult' | 'under_18' | 'no_date_of_birth';

/**
 * D3: whether placing this athlete on this stage needs the coach's short
 * reason. An unknown date of birth counts as under 18 (OD-2026-10-04-010).
 */
export function placementReasonNeeded(ageBasis: PathwayAgeBasis, stageKey: string): boolean {
  return ageBasis !== 'adult' && !(NO_REASON_STAGE_KEYS as readonly string[]).includes(spineStageKey(stageKey));
}

/** The lane a coach places an athlete in (Backbone P3). Stored and shown; nothing reads it to limit contact. */
export const PLACEMENT_LANES = ['standard', 'non_contact'] as const;
export type PlacementLane = (typeof PLACEMENT_LANES)[number];
export const PLACEMENT_LANE_LABELS: Readonly<Record<PlacementLane, string>> = {
  standard: 'Standard',
  non_contact: 'Non-contact',
};

export function isPlacementLane(value: unknown): value is PlacementLane {
  return typeof value === 'string' && (PLACEMENT_LANES as readonly string[]).includes(value);
}
