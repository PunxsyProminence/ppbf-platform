// One conceptual drill structure for every audience (OD-2026-09-19-001).
//
// The athlete and coach detail responses are different shapes on purpose --
// the athlete one is a constructive projection with provenance removed -- and
// both are normalised into this one view so a single component renders them.
// Type-only imports: nothing server-side reaches the client bundle.

import type { GroundingEvidence } from '@/src/server/pilot/drillGroundingEvidence';
import type { AthleteDrillDetail, DrillMarkedField, DrillWithDetail } from '@/src/server/pilot/drillLibraryV3';

export interface DrillScaleView {
  level: string;
  isStartingPoint: boolean;
  demand: string;
  constraint: string;
  contactLevel: string;
  /** Coach-voiced ("Is the athlete repeating..."), so rendered for coaches only. */
  watchPoint: string;
  /** Coach-only: 'authored' vs a draft state. Empty on an athlete view. */
  authoringState: string;
}

/**
 * One stop rule, with where it came from (owner ruling R3, 2026-09-29).
 *
 * origin, NOT the legacy scope label, decides how a rule is presented:
 *   drill      one of this drill's own rules -- including the five generic
 *              lines seeded with scope='universal' on every drill, which R3
 *              says are NOT universal ("every drill is different so the rules
 *              would vary").
 *   universal  the gym's stored-once set ("obviously injury of some sort would
 *              require stoppage universally"), read beside the drill.
 * The scope label itself is deliberately not carried into the view, so no renderer
 * can group by it again. `sharedReadiness` is the one thing read from it.
 */
export interface DrillStopRuleView {
  ordinal: number;
  text: string;
  origin: 'drill' | 'universal';
  kind: string;
  /** The re-warm line every drill shares, as drillClosedCard.ts tells it: a readiness rule written for this drill alone is false. */
  sharedReadiness: boolean;
}

interface StopRuleSource {
  ordinal: number;
  condition_text: string;
  rule_kind: string;
  scope?: string;
}

/**
 * The drill's own rules first, then the gym's stored-once rules, each in its
 * own checklist order. `?? []` because a payload from before the stored-once
 * rules existed has no universal_stop_rules key, and it must still render the
 * drill's own rules.
 */
function stopRuleViews(own: StopRuleSource[] | undefined, universal: StopRuleSource[] | undefined): DrillStopRuleView[] {
  const toView = (origin: DrillStopRuleView['origin']) => (rule: StopRuleSource): DrillStopRuleView => ({
    ordinal: rule.ordinal,
    text: rule.condition_text,
    origin,
    kind: rule.rule_kind,
    sharedReadiness: rule.rule_kind === 'warmup_decay' && (origin === 'universal' || rule.scope === 'universal'),
  });
  return [...(own ?? []).map(toView('drill')), ...(universal ?? []).map(toView('universal'))];
}

/** Coach-only decision context. Absent entirely on an athlete view. */
export interface DrillCoachContext {
  discipline: string;
  category: string;
  difficulty: string;
  skillId: string | null;
  secondarySkills: string[];
  targetBehavior: string;
  transfer: string;
  version: number;
  lineageId: string;
  supersedesDrillId: string | null;
  supersededAt: string | null;
  active: boolean;
  fieldProvenance: string;
  contentClass: string;
  sourceRef: string | null;
  /** Trimmed and de-duplicated, in the drill's own order. */
  groundingClaimIds: string[];
  /**
   * What each grounding claim id points at in the Library: found, not cleared
   * for use, or not found (audit 2026-10-17 item 11). null when the read
   * failed; undefined when this surface does not read it (the assignment
   * instruction). The screen says which, rather than showing bare ids.
   */
  groundingEvidence: GroundingEvidence[] | null | undefined;
  /**
   * Whether each field a session plan falls back to (lane U2-6e) is still an
   * AI draft, per field (OW25-57: coaches and admins only). null = NOT CHECKED:
   * the server could not tell, or the response carried no answer. A screen
   * says so; null never reads as "not a draft".
   */
  fieldDrafts: DrillFieldDraftsView;
}

export interface DrillFieldDraftsView {
  cues: boolean | null;
  good: boolean | null;
  bad: boolean | null;
  corrections: boolean | null;
  /** Every field the drill screen shows, by field_labels key (lane ED-UI PR3). A missing key is not checked. */
  fields: Partial<Record<DrillMarkedField, boolean | null>>;
  /** Each scale level's own state, by level. */
  scaleLevels: Record<string, boolean | null>;
  /** false: the version has no label row; null: not known (the read failed, or the response carried none). */
  labelled: boolean | null;
}

function fieldDraftsView(drafts: DrillWithDetail['field_drafts']): DrillFieldDraftsView {
  const { scale_levels: scaleLevels, labelled, ...fields } = drafts ?? {};
  return {
    cues: drafts?.cues ?? null,
    good: drafts?.what_good_looks_like ?? null,
    bad: drafts?.what_bad_looks_like ?? null,
    corrections: drafts?.corrections ?? null,
    fields,
    scaleLevels: scaleLevels ?? {},
    labelled: labelled ?? null,
  };
}

export interface DrillDetailView {
  id: string;
  name: string;
  purpose: string;
  setup: string;
  equipment: string;
  execution: string;
  good: string;
  bad: string;
  commonErrors: string;
  corrections: string;
  /** Lane NW-b (PK-197 A): '' when the source wrote none; the screen says "Not written yet". */
  exitCondition: string;
  correctionPath: string;
  contactLevel: string;
  requiresCoachAuthorization: boolean;
  cues: string[];
  scaleLevels: DrillScaleView[];
  stopRules: DrillStopRuleView[];
  coach: DrillCoachContext | null;
}

export function fromAthleteDrillDetail(drill: AthleteDrillDetail): DrillDetailView {
  return {
    id: drill.drill_id,
    name: drill.name,
    purpose: drill.purpose ?? '',
    setup: drill.setup ?? '',
    equipment: drill.equipment_needed ?? '',
    execution: drill.execution ?? '',
    good: drill.what_good_looks_like ?? '',
    bad: drill.what_bad_looks_like ?? '',
    commonErrors: drill.common_errors ?? '',
    corrections: drill.corrections ?? '',
    exitCondition: drill.exit_condition ?? '',
    correctionPath: drill.correction_path ?? '',
    contactLevel: drill.contact_level,
    requiresCoachAuthorization: Boolean(drill.requires_coach_authorization),
    cues: drill.cues ?? [],
    scaleLevels: (drill.scale_levels ?? []).map((level) => ({
      level: level.scale_level,
      isStartingPoint: level.is_starting_point,
      demand: level.demand_description ?? '',
      constraint: level.constraint_applied ?? '',
      contactLevel: level.contact_level ?? '',
      watchPoint: level.coach_watch_point ?? '',
      authoringState: '',
    })),
    stopRules: stopRuleViews(drill.stop_rules, drill.universal_stop_rules),
    coach: null,
  };
}

export function fromCoachDrillDetail(
  drill: DrillWithDetail,
  groundingEvidence?: GroundingEvidence[] | null,
): DrillDetailView {
  // The coach cue read has no ORDER BY, so its order is whatever Postgres
  // returns. Sorted the way the athlete read is, so the two audiences see one
  // order and it does not change between loads.
  const cues = [...(drill.cues ?? [])]
    .sort((a, b) => a.cue_family.localeCompare(b.cue_family) || a.cue_text.localeCompare(b.cue_text))
    .map((cue) => cue.cue_text);

  return {
    id: drill.drill_id,
    name: drill.name,
    purpose: drill.purpose ?? '',
    setup: drill.standard_setup ?? '',
    equipment: drill.equipment_needed ?? '',
    execution: drill.execution ?? '',
    good: drill.what_good_looks_like ?? '',
    bad: drill.what_bad_looks_like ?? '',
    commonErrors: drill.common_errors ?? '',
    corrections: drill.corrections ?? '',
    exitCondition: drill.exit_condition ?? '',
    correctionPath: drill.correction_path ?? '',
    contactLevel: drill.contact_level,
    requiresCoachAuthorization: Boolean(drill.requires_coach_authorization),
    cues,
    scaleLevels: (drill.scale_levels ?? []).map((level) => ({
      level: level.scale_level,
      isStartingPoint: level.is_starting_point,
      demand: level.demand_description ?? '',
      constraint: level.constraint_applied ?? '',
      contactLevel: level.contact_level ?? '',
      watchPoint: level.coach_watch_point ?? '',
      authoringState: level.authoring_state ?? '',
    })),
    stopRules: stopRuleViews(drill.stop_rules, drill.universal_stop_rules),
    coach: {
      discipline: drill.discipline,
      category: drill.category,
      difficulty: drill.difficulty,
      skillId: drill.skill_id,
      secondarySkills: (drill.secondary_skills ?? []).map((row) => row.skill_id),
      targetBehavior: drill.target_behavior ?? '',
      transfer: drill.transfer ?? '',
      version: drill.version,
      lineageId: drill.lineage_id,
      supersedesDrillId: drill.supersedes_drill_id,
      supersededAt: drill.superseded_at,
      active: drill.active,
      fieldProvenance: drill.field_provenance,
      contentClass: drill.content_class,
      sourceRef: drill.source_ref,
      groundingClaimIds: [...new Set((drill.grounding_claim_ids ?? []).map((id) => id.trim()).filter(Boolean))],
      groundingEvidence,
      fieldDrafts: fieldDraftsView(drill.field_drafts),
    },
  };
}
