/**
 * Step 1 of the recommender, "Gather options" (docs/current/SHADOW_IMPROVE_DESIGN.md section 5; build slice 11 of
 * section 10; App Overwatch's GO 8227113102 on #3005). Pure: rows in, one athlete's list out. It reads, stores,
 * orders and names nothing, and NOTHING IN THE APP CALLS IT YET. Its loader, a later PR, reads the rows.
 *
 * WHAT IS LISTED for one athlete and one target (section 5's table). The usual list: the current drills whose primary
 * or secondary skill code is the target's, the drills their coach-set easier links name, and the current workouts
 * with a step on one of those. "A harder option" instead: the drills that record the current drill as their easier
 * option, its next demand level (A to B to C), and the current workouts with a step on such a drill or on the current
 * drill at that level. In both, the work this athlete has already done on the target, whatever its code, while its
 * lineage has a current version. Energy has no skill code: only that work is listed, and the list says so.
 *
 * ONE OPTION, ONE ROW: one drill version at one demand level, or one workout version (slice 2's identity), with
 * every way it was found. The version the athlete did stays as recorded; a newer one is its own row, linked.
 *
 * LIMITS FIRST (section 6): slice 1 is asked with no options before anything else is read (limitsGate, which the
 * loader asks too), and a stopped answer is returned as it is. An option past a limit is listed under its own heading.
 *
 * NOTHING IS FILLED IN. The order is fixed and means nothing: name, then key, by code unit. A mark not checked stays
 * "not_checked"; earlier work naming no option, or no level of a drill, keeps "not tried yet" from being said. A row
 * the caller had to supply and did not throws wherever it can be told from a fact, never giving an empty list.
 */
import { breaksCueRule, isConditioningLabel } from '../../lib/drillCueRule';
import type { ContactStage } from './athleteContactCaps';
import type { DrillCueRow, DrillFieldDrafts, DrillLibraryRow, DrillScaleLevelRow, DrillStopRuleRow, UniversalStopRuleRow } from './drillLibraryV3';
import {
  checkImprovementLimits, type DrillContact, type ImprovementLimitsInput, type ImprovementLimitsResult, type ImprovementOption,
  type LimitName, type OptionLimits, SCALE_LEVELS, type ScaleLevel, type WorkoutItemContact,
} from './improvementLimits';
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

/** A pilot.drills row of this gym, with the library lineage and version its reference_drill_id pins. */
export interface GatherGymDrill { reference_lineage_id: string; reference_version: number; active: boolean; cues: readonly string[] | null }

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
   * for every lineage named (a link, earlier work) its current version when it has one, else its other versions.
   */
  drills: readonly GatherDrill[];
  gymDrills: readonly GatherGymDrill[];
  easierLinks: readonly GatherEasierLink[];
  templates: readonly GatherTemplate[];
  earlierWork: GatherEarlierWork;
  /** This gym's current drills with no skill code and no secondary skill: they cannot be matched. */
  uncodedDrills: number;
}

export type GatherReason =
  /** The mark is the matching code's: drillFieldDrafts marks the primary code only, so a secondary one is not checked. */
  | { via: 'skill_code'; code: 'primary' | 'secondary'; mark: Mark }
  | { via: 'easier_link'; easierFor: string }
  | { via: 'harder_link' }
  | { via: 'next_demand_level' }
  | { via: 'workout_step'; drillLineage: string }
  | { via: 'earlier_work' };

/** drillFieldDrafts' true, false and null. Not checked never reads as reviewed. */
export type Mark = 'draft' | 'not_draft' | 'not_checked';

/**
 * runs_this_version: a live drill of the gym pins exactly this version. runs_another_version: its live drill pins
 * another. retired_by_gym: the gym holds the lineage and runs none of it. not_in_gym_drills_yet: a current version
 * the gym does not hold. cannot_be_picked: an older version the gym does not run, which can no longer be taken in.
 */
export type GymStanding = 'runs_this_version' | 'runs_another_version' | 'retired_by_gym' | 'not_in_gym_drills_yet' | 'cannot_be_picked';

export interface DrillFacts {
  gym: GymStanding;
  /** The newest version of this lineage the gym runs, or null. */
  gymVersion: number | null;
  /** The cue rule (drillCueRule.ts) on the gym's live drill when it runs this version, else on the library's cues. */
  needsCue: boolean;
  /** The gym runs this exact version, live, and it meets the cue rule. */
  assignable: boolean;
  skillCode: { primary: string | null; primaryMark: Mark; secondary: string[] };
  levelMark: { authoringState: string | null; mark: Mark } | null;
  requiresCoachAuthorization: boolean;
  stopRules: GatherDrill['stop_rules'];
  universalStopRules: GatherDrill['universal_stop_rules'];
}

export type EarlierStanding =
  | { state: 'not_known'; why: 'not_read_yet' | 'cannot_be_identified' | 'some_work_names_no_option' | 'some_work_names_no_level' }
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
  /** The lineage's current version; another number means this one is older. */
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
  | { note: 'no_demand_level_above'; demandLevel: ScaleLevel }
  | { note: 'next_demand_level_not_on_drill'; demandLevel: ScaleLevel }
  | { note: 'earlier_work_not_read_yet' }
  | { note: 'earlier_work_cannot_be_identified' }
  | { note: 'earlier_work_names_no_option'; count: number }
  | { note: 'earlier_work_no_current_version'; count: number };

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
    if (!head) notes.push({ note: 'linked_drill_has_no_current_version', lineage });
    else { addDrill(head, reason); lineages.add(lineage); }
  };

  // The drill lineages a workout's step may be on, and, for a harder option, the current drill's at the next level.
  const stepLineages = new Set<string>();
  let atNextLevel: { lineage: string; level: ScaleLevel } | null = null;
  if (target.kind === 'energy') {
    notes.push({ note: 'energy_has_no_skill_code' });
  } else if (harderThan) {
    const current = drillAt.get(at(harderThan.lineage, harderThan.version));
    const index = SCALE_LEVELS.indexOf(harderThan.demandLevel);
    if (!current || index < 0) throw new Error('harder_than_not_supplied');
    for (const link of liveLinks) if (link.easier_lineage_id === harderThan.lineage) linked(link.drill_lineage_id, { via: 'harder_link' }, stepLineages);
    const next = SCALE_LEVELS[index + 1];
    if (next === undefined) notes.push({ note: 'no_demand_level_above', demandLevel: harderThan.demandLevel });
    else if (!current.scale_levels.some((row) => row.scale_level === next)) notes.push({ note: 'next_demand_level_not_on_drill', demandLevel: next });
    else {
      addDrill(current, { via: 'next_demand_level' }, [next]);
      atNextLevel = { lineage: current.lineage_id, level: next };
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
        const onNextLevel = atNextLevel !== null && lineage === atNextLevel.lineage && item.scale_level === atNextLevel.level;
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
  const earlier = input.earlierWork;
  if (earlier.state !== 'read') {
    notes.push({ note: earlier.state === 'not_read_yet' ? 'earlier_work_not_read_yet' : 'earlier_work_cannot_be_identified' });
  } else {
    let noCurrentVersion = 0;
    for (const { option, delivery } of earlier.executions) {
      if (!(DELIVERIES as readonly string[]).includes(delivery)) throw new Error('earlier_work_delivery');
      if (option === null) { namesNoOption += 1; continue; }
      const drill = option.kind === 'drill';
      const facts = (drill ? drillAt : templateAt).get(at(option.lineage, option.version));
      if (!facts) throw new Error('earlier_work_not_supplied');
      if (drill && !levelsOf(facts as GatherDrill).includes(option.demandLevel)) levelNotKnown.add(at(option.lineage, option.version));
      if (!(drill ? drillHeads : templateHeads).has(option.lineage)) { noCurrentVersion += 1; continue; }
      const identity: OptionIdentity = { kind: option.kind, lineage: option.lineage, version: option.version, demandLevel: drill ? option.demandLevel : null };
      add(identity, { via: 'earlier_work' });
      const counts = tally.get(gatherOptionKey(identity)) ?? { delivered: 0, planned: 0, not_delivered: 0, unknown: 0 };
      counts[delivery] += 1;
      tally.set(gatherOptionKey(identity), counts);
    }
    if (namesNoOption > 0) notes.push({ note: 'earlier_work_names_no_option', count: namesNoOption });
    if (noCurrentVersion > 0) notes.push({ note: 'earlier_work_no_current_version', count: noCurrentVersion });
  }

  const drillFacts = (drill: GatherDrill, level: ScaleLevel | null): DrillFacts => {
    const gymRows = input.gymDrills.filter((row) => row.reference_lineage_id === drill.lineage_id);
    const live = gymRows.filter((row) => row.active === true);
    const own = live.find((row) => row.reference_version === drill.version);
    const gym: GymStanding = own ? 'runs_this_version' : live.length > 0 ? 'runs_another_version' : gymRows.length > 0 ? 'retired_by_gym'
      : drillHeads.get(drill.lineage_id)?.version === drill.version ? 'not_in_gym_drills_yet' : 'cannot_be_picked';
    const needsCue = breaksCueRule({ conditioning: isConditioningLabel(drill.discipline), cues: own ? own.cues ?? [] : drill.cues });
    return {
      gym, gymVersion: live.length > 0 ? Math.max(...live.map((row) => row.reference_version)) : null,
      needsCue, assignable: gym === 'runs_this_version' && !needsCue,
      skillCode: { primary: drill.skill_id, primaryMark: mark(drill.field_drafts?.skill_id), secondary: drill.secondary_skills.map((row) => row.skill_id) },
      levelMark: level === null ? null : {
        authoringState: drill.scale_levels.find((row) => row.scale_level === level)?.authoring_state ?? null,
        mark: mark(drill.field_drafts?.scale_levels?.[level]),
      },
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
    if (counts) return { state: 'recorded', ...counts };
    if (identity.kind === 'drill' && levelNotKnown.has(at(identity.lineage, identity.version))) return { state: 'not_known', why: 'some_work_names_no_level' };
    return namesNoOption > 0 ? { state: 'not_known', why: 'some_work_names_no_option' } : { state: 'not_tried_yet' };
  };

  const rows = entries.map(({ key, identity, reasons }): GatheredOption => {
    const shared = {
      key, identity, otherVersionsListed: versionsOf(identity), reasons: [...reasons].sort(byJson), earlier: earlierOf(key, identity),
      limits: limitsByKey.get(key) as OptionLimits,
    };
    if (identity.kind === 'drill') {
      const drill = drillAt.get(at(identity.lineage, identity.version)) as GatherDrill;
      return { ...shared, name: drill.name, currentVersion: drillHeads.get(identity.lineage)?.version ?? null, drill: drillFacts(drill, identity.demandLevel), workout: null };
    }
    const template = templateAt.get(at(identity.lineage, identity.version)) as GatherTemplate;
    const steps = template.items.map((item): GatheredStep => {
      const drill = stepDrill(item);
      return {
        ordinal: item.ordinal,
        drill: drill && { lineage: drill.lineage_id, version: drill.version, name: drill.name, demandLevel: item.scale_level, ...drillFacts(drill, item.scale_level) },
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
