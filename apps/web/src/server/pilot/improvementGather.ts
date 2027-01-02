/**
 * Step 1 of the recommender, "Gather options" (docs/current/SHADOW_IMPROVE_DESIGN.md section 5; build slice 11 of
 * section 10; App Overwatch's GO 8227113102 on #3005). Pure: rows in, one athlete's list out. It reads, stores,
 * orders and names nothing. Its loader (improvementGatherLoader.ts) reads the rows; NOTHING IN THE APP CALLS THAT YET.
 *
 * WHAT IS LISTED for one athlete and one target (section 5's table). The usual list: the current drills whose primary
 * or secondary skill code is the target's, the drills their coach-set easier links name, and the current workouts
 * with a step on one of those. "A harder option" instead: the drills that record the current drill as their easier
 * option, its next demand level (A to B to C), and the current workouts with a step on such a drill or on the current
 * drill at that level. In both, the work this athlete has done on the target (delivered, or not known), whatever its
 * code, while it is still active: its lineage has a current version, or a live gym drill runs that exact version.
 * Planned or undelivered work is counted, never listed. Energy has no skill code: only that work is listed, and the list
 * says so. App Overwatch's ruling 8231072103 on #3212, point 1: "Change 7's 'an item with no level doesn't count' is
 * about a step on the *current* drill. A step on a drill recorded as harder counts at any level, or none: the link is
 * between drills."
 *
 * ONE OPTION, ONE ROW: one drill version at one demand level, or one workout version (slice 2's identity), with
 * every way it was found. The version the athlete did stays as recorded. When it, or the drill a harder option is
 * asked of, is not current, the current version is its own row too (newer_version, at the same or the next level), and
 * no work moves to it. For "harder", a step on the current drill matches by version and level; a link, by lineage.
 *
 * LIMITS FIRST (section 6): slice 1 is asked with no options before anything else is read (limitsGate, which the
 * loader asks too), and a stopped answer is returned as it is. An option past a limit is listed under its own heading.
 *
 * NOTHING IS FILLED IN. The order is fixed and means nothing: name, then key, by code unit. A mark not checked stays
 * "not_checked". "Not tried yet" is said only when nothing the athlete did on this target could be the option
 * (rulings 8248973620 and 8250883776). In order: its own work done is "recorded"; its version's work done at a level
 * that version no longer has (a drill with no level left, on its no-level option); done in a workout with a step on
 * that drill at that level, at none, or (for the no-level option) at any; then its own work only planned or not
 * delivered; then work naming no level of it, work done on a workout version not supplied (its steps cannot be read),
 * work naming no option, and last, a workout done with a step typed in words, which may have been any drill (no words
 * are matched to names). A "recorded" count is the work naming that option itself, never the workouts it was a step
 * of, so it is never all the work (ruling 2, 8233317809, point 1). Contradictory rows throw, or are settled by a rule
 * that ignores order. A row the caller had to supply and did not throws wherever it can be told from a fact, never
 * giving an empty list. The one exception is a version earlier work names that is not supplied, or a level a drill
 * version supplied does not have: the library may have deleted it, which no fact here can tell from a missing row,
 * so it is counted in a note and not listed (C-11, ruling 8231072103 on #3212; detail 3 of 8247889925 on #3005).
 * Such work adds nothing to the list: an active drill found by no other way, done only at levels it no longer has, is
 * counted in that note and not listed (R3221-01).
 */
import { breaksCueRule, isConditioningLabel } from '../../lib/drillCueRule';
import type { ContactStage } from './athleteContactCaps';
import type { DrillCueRow, DrillFieldDrafts, DrillLibraryRow, DrillScaleLevelRow, DrillStopRuleRow, UniversalStopRuleRow } from './drillLibraryV3';
import {
  checkImprovementLimits, type DrillContact, type ImprovementLimitsInput, type ImprovementLimitsResult, type ImprovementOption,
  type LimitName, type OptionLimits, SCALE_LEVELS, type ScaleLevel, type WorkoutItemContact,
} from './improvementLimits';
import { PARKED_DRILL_LINEAGES } from './parkedDrills';
import type { ShadowAthleteLimits } from './shadowContextBuilder';

/** A behaviour carries its key's skill code (pilot.behaviour_keys.skill_id, never null). */
export type GatherTarget = { kind: 'behaviour'; behaviourKey: string; skillId: string } | { kind: 'energy' };

/** Slice 2's identity of an option (improvementEpisodes.ts, RecordedOption and sameOption). */
export interface OptionIdentity {
  kind: 'drill' | 'workout';
  lineage: string;
  version: number;
  /** null for a drill with no demand level, and always for a workout. */
  demandLevel: ScaleLevel | null;
}

/** One library drill version. A DrillWithDetail (getDrillWithDetail) is one. */
export type GatherDrill = Pick<DrillLibraryRow, 'drill_id' | 'lineage_id' | 'version' | 'superseded_at' | 'name'
  | 'discipline' | 'skill_id' | 'contact_level' | 'requires_coach_authorization' | 'active'> & {
  scale_levels: readonly Pick<DrillScaleLevelRow, 'scale_level' | 'contact_level' | 'authoring_state'>[];
  stop_rules: readonly Pick<DrillStopRuleRow, 'stop_rule_id' | 'condition_text' | 'rule_kind' | 'origin'>[];
  universal_stop_rules: readonly Pick<UniversalStopRuleRow, 'universal_rule_id' | 'condition_text' | 'rule_kind' | 'origin'>[];
  cues: readonly Pick<DrillCueRow, 'cue_text'>[];
  secondary_skills: readonly { skill_id: string }[];
  /** drillFieldDrafts' answer; absent, every mark is not checked. */
  field_drafts?: Pick<DrillFieldDrafts, 'skill_id' | 'scale_levels'>;
};

/** A pilot.drills row of this gym (drill_id, its own id), with the library lineage and version its reference_drill_id pins. */
export interface GatherGymDrill { drill_id: string; reference_lineage_id: string; reference_version: number; active: boolean; cues: readonly string[] | null }

/** A pilot.drill_easier_links row of this gym: easier_lineage_id is recorded as an easier option for drill_lineage_id. */
export interface GatherEasierLink { drill_lineage_id: string; easier_lineage_id: string; removed_at: string | null }

/** One workout template version. Each step names the drill version an issue would use (workoutTemplates.ts). */
export interface GatherTemplate {
  lineage_id: string; version: number; name: string; active: boolean; superseded_at: string | null; requires_coach_authorization: boolean;
  items: readonly {
    ordinal: number; drill_id: string | null; drill_lineage_id: string | null; free_text_drill: string | null; scale_level: ScaleLevel | null;
    contact_level: string;
  }[];
}

/** "planned" is work not begun. No writer can tell that yet: the loader reads slice 9's unknown as unknown (ruling 8248499609). */
export const DELIVERIES = ['delivered', 'planned', 'not_delivered', 'unknown'] as const;
export type Delivery = (typeof DELIVERIES)[number];

/** This athlete's current executions on the target. A row from before slice 9 names no option. */
export type GatherEarlierWork =
  | { state: 'not_read_yet' }
  | { state: 'cannot_be_identified' }
  | { state: 'read'; executions: readonly { option: OptionIdentity | null; delivery: Delivery }[] };

export interface GatherInput {
  target: GatherTarget;
  /** "A harder option" than this drill at this demand level; null for the usual list. */
  harderThan: { lineage: string; version: number; demandLevel: ScaleLevel } | null;
  limits: Pick<ImprovementLimitsInput, 'reading' | 'hardOpenDaysIn7'>;
  /**
   * Every drill version the list can name: current ones, the current drill, those that steps and earlier work name, and
   * for every lineage named (a link, earlier work, the current drill) its current version when it has one, else its
   * other versions. What else the caller must supply, which this module cannot see is missing, is listed in #3212.
   */
  drills: readonly GatherDrill[];
  gymDrills: readonly GatherGymDrill[];
  easierLinks: readonly GatherEasierLink[];
  templates: readonly GatherTemplate[];
  earlierWork: GatherEarlierWork;
  /** This gym's current drills with no skill code and no secondary skill, hidden ones left out: they cannot be matched. */
  uncodedDrills: number;
}

export type GatherReason =
  /** The mark is the matching code's: drillFieldDrafts marks the primary code only, so a secondary one is not checked. */
  | { via: 'skill_code'; code: 'primary' | 'secondary'; mark: Mark }
  | { via: 'easier_link'; easierFor: string }
  | { via: 'harder_link' }
  | { via: 'next_demand_level' }
  | { via: 'workout_step'; drillLineage: string }
  | { via: 'earlier_work' }
  /** The lineage's current version, beside an older one that earlier work or a harder option names. No work moves to it. */
  | { via: 'newer_version' };

/** drillFieldDrafts' true, false and null. Not checked never reads as reviewed. */
export type Mark = 'draft' | 'not_draft' | 'not_checked';

/**
 * runs_this_version: a live drill of the gym pins exactly this version. runs_another_version: its live drill pins
 * another. retired_by_gym: the gym holds the lineage and runs none of it. not_in_gym_drills_yet: a current version
 * the gym does not hold. cannot_be_picked: a version that is not current, of a lineage the gym holds no drill of; for a
 * hidden drill (DrillFacts.hidden), any version the gym holds no drill of.
 */
export type GymStanding = 'runs_this_version' | 'runs_another_version' | 'retired_by_gym' | 'not_in_gym_drills_yet' | 'cannot_be_picked';

export interface DrillFacts {
  gym: GymStanding;
  /** Hidden from the library (parkedDrills.ts): a null currentVersion and cannot_be_picked then mean hidden, not "no current version". */
  hidden: boolean;
  /** The newest version of this lineage the gym runs, or null. */
  gymVersion: number | null;
  /**
   * The cue rule (drillCueRule.ts) on the gym's live drill when it runs this version, else on the library's cues. Two
   * live drills on one version: the one that meets the rule, else the lowest id.
   */
  needsCue: boolean;
  /** The gym runs this exact version, live, and it meets the cue rule. */
  assignable: boolean;
  skillCode: { primary: string | null; primaryMark: Mark; secondary: string[] };
  /** The level's text state and mark, none for an option with no level; a workout step with no level gives each of the drill's. */
  levelMarks: Array<{ level: ScaleLevel; authoringState: string | null; mark: Mark }>;
  requiresCoachAuthorization: boolean;
  stopRules: GatherDrill['stop_rules'];
  universalStopRules: GatherDrill['universal_stop_rules'];
}

export type EarlierStanding =
  | { state: 'not_known'; why: 'not_read_yet' | 'cannot_be_identified' | 'some_work_names_no_option' | 'some_work_names_no_level' }
  /** Done as a workout's step; the counts are the option's own work, none of it delivered or unknown. */
  | ({ state: 'not_known'; why: 'done_in_a_workout' } & Record<Delivery, number>)
  /** A held drill version with no level left, on its own option: its work at levels it no longer has, some delivered or unknown (ruling 8248499609). */
  | ({ state: 'not_known'; why: 'done_at_a_level_no_longer_held' } & Record<Delivery, number>)
  /** Work done on a workout version not supplied: its steps cannot be read, so any drill may have been one (ruling 8248973620). */
  | { state: 'not_known'; why: 'some_work_names_a_workout_no_longer_held' }
  /** A workout done with a step typed in words, which may have been this drill (ruling 8250883776). */
  | { state: 'not_known'; why: 'some_work_has_a_step_in_words' }
  | { state: 'not_tried_yet' }
  | ({ state: 'recorded' } & Record<Delivery, number>);

export interface GatheredStep {
  ordinal: number;
  /** null for a free-text step, which names no drill. */
  drill: ({ lineage: string; version: number; name: string; demandLevel: ScaleLevel | null } & DrillFacts) | null;
  freeText: string | null;
}

export interface GatheredOption {
  key: string;
  identity: OptionIdentity;
  name: string;
  /** The lineage's current version; another number means this one is older. Also null for a hidden drill. */
  currentVersion: number | null;
  otherVersionsListed: number[];
  reasons: GatherReason[];
  earlier: EarlierStanding;
  /** Slice 1's whole answer for it. */
  limits: OptionLimits;
  drill: DrillFacts | null;
  workout: { requiresCoachAuthorization: boolean; steps: GatheredStep[] } | null;
}

export type GatherNote =
  | { note: 'energy_has_no_skill_code' }
  | { note: 'uncoded_drills'; count: number }
  | { note: 'linked_drill_has_no_current_version'; lineage: string }
  /** A link names a hidden drill: the link does not bring it in. Earlier work may still list it, marked hidden. */
  | { note: 'linked_drill_hidden'; lineage: string }
  | { note: 'no_demand_level_above'; demandLevel: ScaleLevel }
  | { note: 'next_demand_level_not_on_drill'; lineage: string; version: number; demandLevel: ScaleLevel }
  /** The next level is on the drill asked about, which is hidden: not brought in as a harder option. Earlier work may still list it, marked hidden. */
  | { note: 'next_demand_level_hidden'; lineage: string; version: number; demandLevel: ScaleLevel }
  | { note: 'earlier_work_not_read_yet' }
  | { note: 'earlier_work_cannot_be_identified' }
  | { note: 'earlier_work_names_no_option'; count: number }
  | { note: 'earlier_work_no_current_version'; count: number }
  /** Work on a hidden drill version the gym does not run: counted here, never as no current version. */
  | { note: 'earlier_work_hidden_drill'; count: number }
  /** Rows that name an option only; a row naming none is counted in earlier_work_names_no_option. */
  | { note: 'earlier_work_planned_or_not_delivered'; count: number }
  /** Rows naming a drill or workout version the gym no longer holds, or a level a drill version held no longer has (C-11):
   * counted, never listed, whatever their delivery. */
  | { note: 'earlier_work_option_no_longer_held'; count: number }
  /** Rows delivered or not known on a workout version held with a step typed in words: it may have been any drill. */
  | { note: 'earlier_work_step_in_words'; count: number }
  | { note: 'newer_version_level_not_on_drill'; lineage: string; version: number; demandLevel: ScaleLevel | null }
  | { note: 'harder_option_not_used_for_energy' };

/** The coach's own heat number and supervision words, staff only, for above the list. Unreadable is never "not set". */
export interface CoachSetLimits {
  heat: { limitId: string; minutes: number } | 'not_set' | 'not_read';
  supervision: { limitId: string; words: string } | 'not_set' | 'not_read';
}

export type GatherResult = Extract<ImprovementLimitsResult, { kind: 'stopped' }> | {
  kind: 'listed'; athleteIsMinor: boolean; askFor: LimitName[]; coachSet: CoachSetLimits;
  /** Clear, to confirm first, or not ordered: all listed. */
  options: GatheredOption[];
  /** Under "Past a limit a coach set". */
  pastALimit: GatheredOption[];
  notes: GatherNote[];
};

/** The design's own words, for the screen (section 5; section 9's table). */
export const GATHER_WORDS = {
  harder_link: 'the current drill is recorded as an easier option for this one',
  not_in_gym_drills_yet: "not in the gym's drills yet",
  not_tried_yet: 'Not tried yet',
  past_a_limit: 'Past a limit a coach set',
} as const;

/** The key an option is confirmed, stored and matched on. */
export function gatherOptionKey(identity: OptionIdentity): string {
  return JSON.stringify([identity.kind, identity.lineage, identity.version, identity.demandLevel]);
}

/** Slice 1 with no options: the loader asks it before it reads the library, and reads nothing when it stops. */
export function limitsGate(limits: GatherInput['limits']): ImprovementLimitsResult {
  return checkImprovementLimits({ reading: limits.reading, hardOpenDaysIn7: limits.hardOpenDaysIn7, options: [], confirmations: [] });
}

const isParked = (lineage: string) => Object.hasOwn(PARKED_DRILL_LINEAGES, lineage);
const isCurrent = (row: { active: boolean; superseded_at: string | null }) => row.active === true && row.superseded_at === null;
const at = (lineage: string, version: number) => JSON.stringify([lineage, version]);
const byText = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
const byJson = (x: unknown, y: unknown) => byText(JSON.stringify(x), JSON.stringify(y));
const mark = (value: boolean | null | undefined): Mark => (value === true ? 'draft' : value === false ? 'not_draft' : 'not_checked');
const levelsOf = (drill: GatherDrill): Array<ScaleLevel | null> => {
  const levels = SCALE_LEVELS.filter((level) => drill.scale_levels.some((row) => row.scale_level === level));
  return levels.length > 0 ? levels : [null];
};
const demandLevels = (drill: GatherDrill) => Object.fromEntries(
  drill.scale_levels.map((row) => [row.scale_level, row.contact_level]),
) as DrillContact['demandLevels'];

/** Each version by lineage and version, and each lineage's current version (the highest current one). */
function versions<T extends { lineage_id: string; version: number; active: boolean; superseded_at: string | null }>(rows: readonly T[], duplicate: string) {
  const byVersion = new Map<string, T>();
  const heads = new Map<string, T>();
  for (const row of rows) {
    if (byVersion.has(at(row.lineage_id, row.version))) throw new Error(duplicate);
    byVersion.set(at(row.lineage_id, row.version), row);
    const head = heads.get(row.lineage_id);
    if (isCurrent(row) && (!head || row.version > head.version)) heads.set(row.lineage_id, row);
  }
  return [byVersion, heads] as const;
}

function coachSet(reading: ShadowAthleteLimits | null): CoachSetLimits {
  const rows = reading && reading.minorLimits !== 'unavailable' ? reading.minorLimits.limits : null;
  const row = (type: 'heat_exposure_minutes_per_session' | 'supervision') => {
    const value: unknown = rows ? rows[type] : undefined;
    return value === null && rows ? null : (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  };
  const heat = row('heat_exposure_minutes_per_session');
  const supervision = row('supervision');
  const id = (fields: Record<string, unknown>) => (typeof fields.limit_id === 'string' && fields.limit_id !== '' ? fields.limit_id : null);
  const minutes = heat?.value_number;
  const words = supervision?.value_text;
  return {
    heat: heat === null ? 'not_set' : id(heat) !== null && typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 0
      ? { limitId: id(heat) as string, minutes } : 'not_read',
    supervision: supervision === null ? 'not_set' : id(supervision) !== null && typeof words === 'string' && words.trim() !== ''
      ? { limitId: id(supervision) as string, words } : 'not_read',
  };
}

export function gatherImprovementOptions(input: GatherInput): GatherResult {
  const gate = limitsGate(input.limits);
  if (gate.kind === 'stopped') return gate;
  const { target, harderThan } = input;
  const notes: GatherNote[] = [];

  const [drillAt, drillHeads] = versions(input.drills, 'duplicate_drill_version');
  const [templateAt, templateHeads] = versions(input.templates, 'duplicate_template_version');
  // A parked drill (parkedDrills.ts) has no current version here, so no skill code or link brings it in; the next
  // demand level is guarded below. Earlier work on one is still listed while the gym runs that exact version.
  for (const lineage of [...drillHeads.keys()]) if (isParked(lineage)) drillHeads.delete(lineage);
  for (const drill of input.drills) {
    if (new Set(drill.scale_levels.map((row) => row.scale_level)).size !== drill.scale_levels.length) throw new Error('duplicate_demand_level');
  }
  const drillById = new Map(input.drills.map((drill) => [drill.drill_id, drill]));
  const suppliedLineages = new Set(input.drills.map((drill) => drill.lineage_id));
  if (!Number.isInteger(input.uncodedDrills) || input.uncodedDrills < 0) throw new Error('uncoded_drills_not_counted');
  const stepDrill = (item: GatherTemplate['items'][number]) => {
    const drill = item.drill_id === null ? null : drillById.get(item.drill_id);
    if (drill === undefined || (drill?.lineage_id ?? null) !== item.drill_lineage_id) throw new Error('step_drill_not_supplied');
    return drill;
  };

  const found = new Map<string, { identity: OptionIdentity; reasons: GatherReason[] }>();
  const add = (identity: OptionIdentity, reason: GatherReason) => {
    const key = gatherOptionKey(identity);
    const entry = found.get(key) ?? { identity, reasons: [] };
    found.set(key, entry);
    if (!entry.reasons.some((r) => JSON.stringify(r) === JSON.stringify(reason))) entry.reasons.push(reason);
  };
  const addDrill = (drill: GatherDrill, reason: GatherReason, levels = levelsOf(drill)) => {
    for (const demandLevel of levels) add({ kind: 'drill', lineage: drill.lineage_id, version: drill.version, demandLevel }, reason);
  };
  const liveLinks = input.easierLinks.filter((link) => link.removed_at === null);
  const linked = (lineage: string, reason: GatherReason, lineages: Set<string>) => {
    const head = drillHeads.get(lineage);
    if (!suppliedLineages.has(lineage)) throw new Error('linked_drill_not_supplied');
    // Hidden, which is not the same as having no current version: its own note.
    if (isParked(lineage)) { notes.push({ note: 'linked_drill_hidden', lineage }); return; }
    if (!head) notes.push({ note: 'linked_drill_has_no_current_version', lineage });
    else { addDrill(head, reason); lineages.add(lineage); }
  };
  const newer = (head: GatherDrill, demandLevel: ScaleLevel | null) => {
    const has = levelsOf(head).includes(demandLevel);
    if (has) add({ kind: 'drill', lineage: head.lineage_id, version: head.version, demandLevel }, { via: 'newer_version' });
    else notes.push({ note: 'newer_version_level_not_on_drill', lineage: head.lineage_id, version: head.version, demandLevel });
    return has;
  };

  // The drill lineages a workout's step may be on, and, for a harder option, the current drill's versions at the next level.
  const stepLineages = new Set<string>();
  const atNextLevel = new Set<string>();
  if (target.kind === 'energy') {
    notes.push({ note: 'energy_has_no_skill_code' });
    if (harderThan) notes.push({ note: 'harder_option_not_used_for_energy' });
  } else if (harderThan) {
    const current = drillAt.get(at(harderThan.lineage, harderThan.version));
    const index = SCALE_LEVELS.indexOf(harderThan.demandLevel);
    if (!current || index < 0) throw new Error('harder_than_not_supplied');
    for (const link of liveLinks) if (link.easier_lineage_id === harderThan.lineage) linked(link.drill_lineage_id, { via: 'harder_link' }, stepLineages);
    const next = SCALE_LEVELS[index + 1];
    const head = drillHeads.get(current.lineage_id);
    if (next === undefined) notes.push({ note: 'no_demand_level_above', demandLevel: harderThan.demandLevel });
    else {
      if (!current.scale_levels.some((row) => row.scale_level === next)) {
        notes.push({ note: 'next_demand_level_not_on_drill', lineage: current.lineage_id, version: current.version, demandLevel: next });
      }
      else if (isParked(current.lineage_id)) notes.push({ note: 'next_demand_level_hidden', lineage: current.lineage_id, version: current.version, demandLevel: next });
      else { addDrill(current, { via: 'next_demand_level' }, [next]); atNextLevel.add(JSON.stringify([current.version, next])); }
      if (head && head.version !== current.version && newer(head, next)) atNextLevel.add(JSON.stringify([head.version, next]));
    }
  } else {
    notes.push({ note: 'uncoded_drills', count: input.uncodedDrills });
    for (const drill of drillHeads.values()) {
      const reason: GatherReason | null = drill.skill_id === target.skillId ? { via: 'skill_code', code: 'primary', mark: mark(drill.field_drafts?.skill_id) }
        : drill.secondary_skills.some((row) => row.skill_id === target.skillId) ? { via: 'skill_code', code: 'secondary', mark: 'not_checked' } : null;
      if (reason) { addDrill(drill, reason); stepLineages.add(drill.lineage_id); }
    }
    for (const lineage of [...stepLineages]) {
      for (const link of liveLinks) if (link.drill_lineage_id === lineage) linked(link.easier_lineage_id, { via: 'easier_link', easierFor: lineage }, stepLineages);
    }
  }
  if (target.kind !== 'energy') {
    for (const template of templateHeads.values()) {
      for (const item of template.items) {
        const lineage = item.drill_lineage_id;
        if (lineage === null) continue;
        const onNextLevel = lineage === harderThan?.lineage && atNextLevel.has(JSON.stringify([stepDrill(item)?.version, item.scale_level]));
        if ((stepLineages.has(lineage) && lineage !== harderThan?.lineage) || onNextLevel) {
          add({ kind: 'workout', lineage: template.lineage_id, version: template.version, demandLevel: null }, { via: 'workout_step', drillLineage: lineage });
        }
      }
    }
  }

  const tally = new Map<string, Record<Delivery, number>>();
  let namesNoOption = 0;
  // Drill versions with work at a level the drill does not have (none recorded): their other levels are not known.
  const levelNotKnown = new Set<string>();
  // [lineage, version] of each held drill version with no level left: its work at a level it no longer has, by delivery.
  const goneLevel = new Map<string, Record<Delivery, number>>();
  // [lineage, level] of each drill step of a workout version done (delivered or unknown); a null level is any level.
  const doneInAWorkout = new Set<string>();
  // The lineage of each such step, at any level: a drill version with no level left was done at whichever it was.
  const doneInAWorkoutAtAnyLevel = new Set<string>();
  let workoutNotHeldDone = false;
  // Work done (delivered or unknown) on a workout version with a step typed in words.
  let stepInWords = 0;
  const earlier = input.earlierWork;
  if (earlier.state !== 'read') {
    notes.push({ note: earlier.state === 'not_read_yet' ? 'earlier_work_not_read_yet' : 'earlier_work_cannot_be_identified' });
  } else {
    let noCurrentVersion = 0;
    let hiddenDrill = 0;
    let notDone = 0;
    let noLongerHeld = 0;
    for (const { option, delivery } of earlier.executions) {
      if (!(DELIVERIES as readonly string[]).includes(delivery)) throw new Error('earlier_work_delivery');
      if (option === null) { namesNoOption += 1; continue; }
      const drill = option.kind === 'drill';
      const facts = (drill ? drillAt : templateAt).get(at(option.lineage, option.version));
      if (!facts) {
        noLongerHeld += 1;
        if (!drill && (delivery === 'delivered' || delivery === 'unknown')) workoutNotHeldDone = true;
        continue;
      }
      if (drill && !levelsOf(facts as GatherDrill).includes(option.demandLevel)) {
        // A level named and gone is not held either; work naming no level leaves the version's levels not known.
        if (option.demandLevel !== null) {
          noLongerHeld += 1;
          if (levelsOf(facts as GatherDrill).includes(null)) {
            const gone = goneLevel.get(at(option.lineage, option.version)) ?? { delivered: 0, planned: 0, not_delivered: 0, unknown: 0 };
            gone[delivery] += 1;
            goneLevel.set(at(option.lineage, option.version), gone);
          }
          continue;
        }
        levelNotKnown.add(at(option.lineage, option.version));
      }
      const identity: OptionIdentity = { kind: option.kind, lineage: option.lineage, version: option.version, demandLevel: drill ? option.demandLevel : null };
      // Counted first, then listed or not (ruling 8231072103, points 3 and 4).
      const counts = tally.get(gatherOptionKey(identity)) ?? { delivered: 0, planned: 0, not_delivered: 0, unknown: 0 };
      counts[delivery] += 1;
      tally.set(gatherOptionKey(identity), counts);
      if (delivery === 'planned' || delivery === 'not_delivered') { notDone += 1; continue; }
      if (!drill) {
        if ((facts as GatherTemplate).items.some((item) => item.drill_lineage_id === null)) stepInWords += 1;
        for (const item of (facts as GatherTemplate).items) {
          if (item.drill_lineage_id === null) continue;
          doneInAWorkout.add(JSON.stringify([item.drill_lineage_id, item.scale_level]));
          doneInAWorkoutAtAnyLevel.add(item.drill_lineage_id);
        }
      }
      const head = (drill ? drillHeads : templateHeads).get(option.lineage);
      const gymRuns = drill && input.gymDrills.some((row) => row.active === true && row.reference_lineage_id === option.lineage && row.reference_version === option.version);
      if (!head && !gymRuns) {
        if (drill && isParked(option.lineage)) hiddenDrill += 1;
        else noCurrentVersion += 1;
        continue;
      }
      add(identity, { via: 'earlier_work' });
      if (head && head.version !== option.version) {
        if (drill) newer(head as GatherDrill, identity.demandLevel);
        else add({ kind: 'workout', lineage: option.lineage, version: head.version, demandLevel: null }, { via: 'newer_version' });
      }
    }
    if (namesNoOption > 0) notes.push({ note: 'earlier_work_names_no_option', count: namesNoOption });
    if (noCurrentVersion > 0) notes.push({ note: 'earlier_work_no_current_version', count: noCurrentVersion });
    if (hiddenDrill > 0) notes.push({ note: 'earlier_work_hidden_drill', count: hiddenDrill });
    if (notDone > 0) notes.push({ note: 'earlier_work_planned_or_not_delivered', count: notDone });
    if (noLongerHeld > 0) notes.push({ note: 'earlier_work_option_no_longer_held', count: noLongerHeld });
    if (stepInWords > 0) notes.push({ note: 'earlier_work_step_in_words', count: stepInWords });
  }

  const drillFacts = (drill: GatherDrill, marksAt: readonly ScaleLevel[]): DrillFacts => {
    const gymRows = input.gymDrills.filter((row) => row.reference_lineage_id === drill.lineage_id);
    const live = gymRows.filter((row) => row.active === true);
    const conditioning = isConditioningLabel(drill.discipline);
    const onThis = live.filter((row) => row.reference_version === drill.version).sort((a, b) => byText(a.drill_id, b.drill_id));
    const own = onThis.find((row) => !breaksCueRule({ conditioning, cues: row.cues ?? [] })) ?? onThis[0];
    const gym: GymStanding = own ? 'runs_this_version' : live.length > 0 ? 'runs_another_version' : gymRows.length > 0 ? 'retired_by_gym'
      : drillHeads.get(drill.lineage_id)?.version === drill.version ? 'not_in_gym_drills_yet' : 'cannot_be_picked';
    const needsCue = breaksCueRule({ conditioning, cues: own ? own.cues ?? [] : drill.cues });
    return {
      gym, hidden: isParked(drill.lineage_id), gymVersion: live.length > 0 ? Math.max(...live.map((row) => row.reference_version)) : null,
      needsCue, assignable: gym === 'runs_this_version' && !needsCue,
      skillCode: { primary: drill.skill_id, primaryMark: mark(drill.field_drafts?.skill_id), secondary: drill.secondary_skills.map((row) => row.skill_id) },
      levelMarks: marksAt.map((l) => ({
        level: l, authoringState: drill.scale_levels.find((row) => row.scale_level === l)?.authoring_state ?? null, mark: mark(drill.field_drafts?.scale_levels?.[l]),
      })),
      requiresCoachAuthorization: drill.requires_coach_authorization, stopRules: drill.stop_rules, universalStopRules: drill.universal_stop_rules,
    };
  };
  const optionFor = (key: string, identity: OptionIdentity): ImprovementOption => {
    if (identity.kind === 'drill') {
      const drill = drillAt.get(at(identity.lineage, identity.version)) as GatherDrill;
      return { key, kind: 'drill', drillLevel: drill.contact_level as ContactStage, scaleLevel: identity.demandLevel, demandLevels: demandLevels(drill) };
    }
    const items = (templateAt.get(at(identity.lineage, identity.version)) as GatherTemplate).items.map((item): WorkoutItemContact => {
      const drill = stepDrill(item);
      return {
        storedLevel: item.contact_level as ContactStage, freeText: drill === null, drillLevel: (drill?.contact_level ?? null) as ContactStage | null,
        scaleLevel: item.scale_level, demandLevels: drill ? demandLevels(drill) : {},
      };
    });
    return { key, kind: 'workout', items };
  };

  const entries = [...found].map(([key, entry]) => ({ key, ...entry }));
  const limits = checkImprovementLimits({ ...input.limits, options: entries.map((e) => optionFor(e.key, e.identity)), confirmations: [] });
  if (limits.kind === 'stopped') throw new Error('limits_changed');
  const limitsByKey = new Map(limits.options.map((option) => [option.key, option]));
  const versionsOf = (identity: OptionIdentity) => [...new Set(entries
    .filter((e) => e.identity.kind === identity.kind && e.identity.lineage === identity.lineage && e.identity.version !== identity.version)
    .map((e) => e.identity.version))].sort((a, b) => a - b);
  const earlierOf = (key: string, identity: OptionIdentity): EarlierStanding => {
    if (earlier.state !== 'read') return { state: 'not_known', why: earlier.state };
    const counts = tally.get(key);
    const drill = identity.kind === 'drill';
    // The order of ruling 8248973620, point 3. Ruling 2, point 1: own work only planned or not delivered never hides
    // work done in a workout.
    if (counts && counts.delivered + counts.unknown > 0) return { state: 'recorded', ...counts };
    const gone = drill && identity.demandLevel === null ? goneLevel.get(at(identity.lineage, identity.version)) : undefined;
    if (gone && gone.delivered + gone.unknown > 0) return { state: 'not_known', why: 'done_at_a_level_no_longer_held', ...gone };
    const inAWorkout = identity.demandLevel === null ? doneInAWorkoutAtAnyLevel.has(identity.lineage)
      : [identity.demandLevel, null].some((level) => doneInAWorkout.has(JSON.stringify([identity.lineage, level])));
    if (drill && inAWorkout) return { state: 'not_known', why: 'done_in_a_workout', ...(counts ?? { delivered: 0, planned: 0, not_delivered: 0, unknown: 0 }) };
    if (counts) return { state: 'recorded', ...counts };
    if (drill && levelNotKnown.has(at(identity.lineage, identity.version))) return { state: 'not_known', why: 'some_work_names_no_level' };
    if (drill && workoutNotHeldDone) return { state: 'not_known', why: 'some_work_names_a_workout_no_longer_held' };
    if (namesNoOption > 0) return { state: 'not_known', why: 'some_work_names_no_option' };
    return drill && stepInWords > 0 ? { state: 'not_known', why: 'some_work_has_a_step_in_words' } : { state: 'not_tried_yet' };
  };

  const rows = entries.map(({ key, identity, reasons }): GatheredOption => {
    const shared = {
      key, identity, otherVersionsListed: versionsOf(identity), reasons: [...reasons].sort(byJson), earlier: earlierOf(key, identity),
      limits: limitsByKey.get(key) as OptionLimits,
    };
    if (identity.kind === 'drill') {
      const drill = drillAt.get(at(identity.lineage, identity.version)) as GatherDrill;
      const marksAt = identity.demandLevel === null ? [] : [identity.demandLevel];
      return { ...shared, name: drill.name, currentVersion: drillHeads.get(identity.lineage)?.version ?? null, drill: drillFacts(drill, marksAt), workout: null };
    }
    const template = templateAt.get(at(identity.lineage, identity.version)) as GatherTemplate;
    const steps = template.items.map((item): GatheredStep => {
      const drill = stepDrill(item);
      return {
        ordinal: item.ordinal,
        drill: drill && {
          lineage: drill.lineage_id, version: drill.version, name: drill.name, demandLevel: item.scale_level,
          ...drillFacts(drill, item.scale_level === null ? SCALE_LEVELS.filter((l) => levelsOf(drill).includes(l)) : [item.scale_level]),
        },
        freeText: item.free_text_drill,
      };
    });
    return {
      ...shared, name: template.name, currentVersion: templateHeads.get(identity.lineage)?.version ?? null, drill: null,
      workout: { requiresCoachAuthorization: template.requires_coach_authorization, steps },
    };
  });
  rows.sort((a, b) => byText(a.name, b.name) || byText(a.key, b.key));
  return {
    kind: 'listed', athleteIsMinor: limits.athleteIsMinor, askFor: limits.askFor, coachSet: coachSet(input.limits.reading),
    options: rows.filter((row) => row.limits.status !== 'past_limit'),
    pastALimit: rows.filter((row) => row.limits.status === 'past_limit'),
    notes: [...new Map(notes.map((note) => [JSON.stringify(note), note])).values()].sort(byJson),
  };
}
