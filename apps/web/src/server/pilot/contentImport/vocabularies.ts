// Every allowed-value list and numeric bound the content-import specs check,
// copied from the database CHECK constraints that will enforce them at load.
//
// WHY A COPY AND NOT A QUERY. The validator runs with no database at all
// (npm run content:validate on a hand-off folder), so it cannot ask Postgres.
// Checking here means an unknown value is refused while Jason's files are still
// on the table, not as a 23514 half way through a seed run (the old loaders
// passed values straight through: the retired seed-drill-library.mjs).
//
// A COPY DRIFTS, SO EACH ENTRY NAMES WHAT IT MIRRORS. contentImportVocabularies
// .pg.test.ts builds the full migrated schema and compares every list below
// with pg_get_constraintdef of the named constraint, in both directions. A
// widened CHECK that is not copied here, or a value added here that the
// database would refuse, fails that suite.

import { RECORD_STATUSES } from './types';

export interface ConstraintRef {
  table: string;
  constraint: string;
}

export interface Vocabulary {
  values: readonly string[];
  /** The database constraints whose literal lists must equal `values`. */
  mirrors: readonly ConstraintRef[];
  /** Set when the list lives in a view rather than a CHECK. */
  viewMirror?: { view: string };
}

function vocab(values: readonly string[], mirrors: ConstraintRef[], viewMirror?: { view: string }): Vocabulary {
  return { values, mirrors, viewMirror };
}

export const VOCABULARIES = {
  // drill_library_v3 :244-248 (named); workout_templates_v2 :111-114 (named).
  // drill_scale_levels.contact_level and session_script_blocks.contact_level
  // carry NO check (v3 :156, session_scripts :89), but they hold the same
  // concept, so the specs apply this list there too rather than let a typo
  // such as 'light-technical' load silently.
  contact_level: vocab(
    ['none', 'light_technical', 'conditioned', 'controlled_sparring', 'open_sparring'],
    [
      { table: 'drill_library', constraint: 'pilot_drill_library_contact_check' },
      { table: 'workout_template_items', constraint: 'pilot_wti_contact_level_check' },
      // A coach's per-athlete cap names a rung of this same ladder.
      { table: 'athlete_contact_caps', constraint: 'pilot_athlete_contact_caps_stage_check' },
      // The stage a sparring segment was done at, compared against that cap.
      { table: 'sparring_exposure', constraint: 'pilot_sparring_exposure_contact_stage_check' },
      // A step of an issued workout keeps the template item's contact level.
      { table: 'workout_issue_steps', constraint: 'pilot_workout_issue_steps_contact_level_check' },
      // The contact a pathway stage starts from (P1; pathway_catalog migration).
      { table: 'pathway_stages', constraint: 'pilot_pathway_stages_contact_default_check' },
      // SP-14: a member's level in one session, and the session's own level
      // (session_run_contact_level migration; null = not set).
      { table: 'session_run_athletes', constraint: 'pilot_session_run_athletes_contact_level_check' },
      { table: 'session_script_runs', constraint: 'pilot_ssrun_contact_level_reached_check' },
    ],
  ),
  // competence_cohorts :123-124. Narrower than contact_level on purpose: a
  // cohort never permits 'conditioned' contact.
  cohort_contact_permitted: vocab(
    ['none', 'light_technical', 'controlled_sparring', 'open_sparring'],
    [{ table: 'cohort_definitions', constraint: 'cohort_definitions_contact_permitted_check' }],
  ),
  difficulty: vocab(
    ['beginner', 'intermediate', 'advanced', 'elite'],
    [
      { table: 'drill_library', constraint: 'pilot_drill_library_difficulty_check' },
      { table: 'workout_templates', constraint: 'pilot_workout_templates_difficulty_check' },
    ],
  ),
  scale_level: vocab(
    ['A', 'B', 'C'],
    [
      { table: 'drill_scale_levels', constraint: 'drill_scale_levels_scale_level_check' },
      { table: 'workout_template_items', constraint: 'workout_template_items_scale_level_check' },
      // The same step keeps the item's scale level (null stays null).
      { table: 'workout_issue_steps', constraint: 'pilot_workout_issue_steps_scale_level_check' },
      { table: 'session_script_blocks', constraint: 'session_script_blocks_scale_level_check' },
      { table: 'competence_levels', constraint: 'competence_levels_typical_scale_check' },
    ],
  ),
  // Widened by drill_vocabulary_widening (:59-61) after v3 created it with two values.
  scale_authoring_state: vocab(
    ['authored', 'scaffold_needs_coach_review', 'literature_grounded_draft'],
    [{ table: 'drill_scale_levels', constraint: 'pilot_drill_scale_authoring_state_check' }],
  ),
  stop_rule_scope: vocab(
    ['universal', 'drill_specific'],
    [{ table: 'drill_stop_rules', constraint: 'drill_stop_rules_scope_check' }],
  ),
  // warmup_decay arrived with drill_vocabulary_widening (:89-92).
  stop_rule_kind: vocab(
    ['technique_degradation', 'fatigue', 'safety', 'intent_drift', 'coach_judgment', 'warmup_decay'],
    [{ table: 'drill_stop_rules', constraint: 'pilot_drill_stop_rule_kind_check' }],
  ),
  cue_focus_type: vocab(
    ['external', 'internal', 'analogy', 'constraint', 'unspecified'],
    [{ table: 'drill_cues', constraint: 'drill_cues_focus_type_check' }],
  ),
  // drill_library_v3 :266-273, widened by drill_owner_authored_label (OD-2026-10-06-026
  // ruling 4: "PPBF owner-authored" for Jason's own material) and by
  // drill_long_road_label (OD-2026-11-15-002 ruling 1: 'Long Road practice', the
  // label 190 of the frozen Backbone drills carry; not a draft). Matched as exact
  // strings (em dashes included): the check compares text, so a paraphrase is a
  // refusal.
  field_provenance: vocab(
    [
      'PPBF source manual v3',
      'LITERATURE-GROUNDED DRAFT — generated from cited registry claims; REQUIRES FLOOR VALIDATION',
      'COACHING-CRAFT DRAFT — no directly relevant research retrieved; REQUIRES FLOOR VALIDATION',
      'PPBF owner-authored',
      'Long Road practice',
    ],
    [{ table: 'drill_library', constraint: 'pilot_drill_library_field_provenance_check' }],
  ),
  discipline_lane: vocab(
    ['striking', 'grappling', 'mixed', 'non_contact'],
    [{ table: 'disciplines', constraint: 'disciplines_lane_check' }],
  ),
  exposure_model: vocab(
    ['head_impact', 'positional_grappling', 'mixed_contact', 'none'],
    [{ table: 'disciplines', constraint: 'disciplines_exposure_model_check' }],
  ),
  // cohort_definitions.required_domains is free text in the database (a
  // ','-separated list, competence_cohorts :115), so the list it is read
  // against is athlete_competence.domain's CHECK -- competenceCohorts.ts:266
  // compares the two. COMPETENCE_DOMAINS in competenceCohorts.ts is a third
  // copy; contentImportValidate.test.ts holds it equal to this one.
  competence_domain: vocab(
    [
      'stance_base', 'footwork', 'offense', 'defense', 'distance_timing',
      'decision_making', 'composure', 'conditioning', 'ring_craft', 'partner_control',
    ],
    [{ table: 'athlete_competence', constraint: 'athlete_competence_domain_check' }],
  ),
  // tenure_bands (competenceCohorts.ts:300) are compared with the band
  // pilot.v_athlete_tenure DERIVES (competence_cohorts :88-94). There is no
  // CHECK to mirror; the pg suite reads the view definition instead.
  tenure_band: vocab(
    ['insufficient_history', 'introduction', 'fundamentals', 'development', 'established'],
    [],
    { view: 'v_athlete_tenure' },
  ),
  script_contact_structure: vocab(
    ['non_contact', 'contact', 'split_non_contact_then_contact', 'observation_only'],
    [{ table: 'session_scripts', constraint: 'session_scripts_contact_structure_check' }],
  ),
  script_authoring_state: vocab(
    ['draft', 'coach_reviewed', 'in_use', 'retired'],
    [{ table: 'session_scripts', constraint: 'session_scripts_authoring_state_check' }],
  ),
  block_kind: vocab(
    [
      'arrival', 'instruction', 'demonstration', 'drill_round', 'reset_minute',
      'teaching_minute', 'transition', 'conditioning', 'reflection', 'close',
    ],
    [{ table: 'session_script_blocks', constraint: 'session_script_blocks_block_kind_check' }],
  ),
  rendering_format: vocab(
    ['cheat_sheet', 'class_plan', 'instructor_script', 'class_flow', 'athlete_handout', 'parent_summary'],
    [{ table: 'session_script_renderings', constraint: 'session_script_renderings_format_check' }],
  ),
  claim_kind: vocab(
    ['neuro_mechanism', 'life_skill_transfer', 'cognitive_demand', 'emotional_regulation'],
    [{ table: 'transfer_claims', constraint: 'transfer_claims_claim_kind_check' }],
  ),
  transfer_evidence_class: vocab(
    ['EVIDENCE-SUPPORTED', 'MECHANISM-THEORISED', 'COACHING INTENT', 'CONTESTED', 'INSUFFICIENT EVIDENCE'],
    [{ table: 'transfer_claims', constraint: 'transfer_claims_evidence_class_check' }],
  ),
  assessment_measure_kind: vocab(
    ['physical_test', 'skill_rubric', 'wellness', 'questionnaire', 'other'],
    [{ table: 'assessment_protocols', constraint: 'assessment_protocols_measure_kind_check' }],
  ),
  // The pathway catalog (SCHEMA_PROPOSAL P1, P2, P7; pathway_catalog migration).
  pathway_segment: vocab(
    ['youth', 'trunk', 'amateur', 'pro', 'recreational', 'exit'],
    [{ table: 'pathway_stages', constraint: 'pilot_pathway_stages_segment_check' }],
  ),
  pathway_link_kind: vocab(
    ['progression', 'branch', 'lateral', 'exit'],
    [{ table: 'pathway_stage_links', constraint: 'pilot_pathway_stage_links_kind_check' }],
  ),
  // The kinds the backbone's default_rules[] carry (design_catalogs.json).
  pathway_default_kind: vocab(
    ['default_rule', 'owner_rule', 'rule_reference', 'reference', 'information'],
    [{ table: 'pathway_stage_defaults', constraint: 'pilot_pathway_stage_defaults_kind_check' }],
  ),
  // A record's status (backbone RULES section 10; types.ts RECORD_STATUSES).
  record_status: vocab(
    RECORD_STATUSES,
    [
      { table: 'pathway_stage_defaults', constraint: 'pilot_pathway_stage_defaults_status_check' },
      { table: 'training_tracks', constraint: 'pilot_training_tracks_status_check' },
      { table: 'track_blocks', constraint: 'pilot_track_blocks_status_check' },
      { table: 'pathway_gates', constraint: 'pilot_pathway_gates_status_check' },
      { table: 'pathway_gate_criteria', constraint: 'pilot_pathway_gate_criteria_status_check' },
      { table: 'scorecard_scales', constraint: 'pilot_scorecard_scales_status_check' },
      { table: 'scorecard_score_caps', constraint: 'pilot_scorecard_score_caps_status_check' },
      { table: 'scorecard_items', constraint: 'pilot_scorecard_items_status_check' },
      { table: 'scorecard_anchor_clip_specs', constraint: 'pilot_scorecard_anchor_clip_specs_status_check' },
      { table: 'behavior_kpi_lists', constraint: 'pilot_behavior_kpi_lists_status_check' },
      { table: 'behavior_kpis', constraint: 'pilot_behavior_kpis_status_check' },
      { table: 'assessment_protocols', constraint: 'pilot_assessment_protocols_status_check' },
    ],
  ),
  // Training tracks (SCHEMA_PROPOSAL P17; training_tracks migration): the
  // backbone schema's program_track lane and track enums.
  track_lane: vocab(['standard', 'non_contact'], [{ table: 'training_tracks', constraint: 'pilot_training_tracks_lane_check' }]),
  track_kind: vocab(['contact', 'fitness'], [{ table: 'training_tracks', constraint: 'pilot_training_tracks_track_check' }]),
  // The assessment catalog (SCHEMA_PROPOSAL P5, P6; assessment_catalog migration),
  // as the frozen design_catalogs.json holds it.
  pathway_gate_kind: vocab(
    ['entry', 'exit', 'contact_readiness', 'checkpoint_90_days'],
    [
      { table: 'pathway_gates', constraint: 'pilot_pathway_gates_kind_check' },
      { table: 'pathway_gate_criteria', constraint: 'pilot_pathway_gate_criteria_ref_gate_kind_check' },
    ],
  ),
  gate_criterion_kind: vocab(
    ['text', 'scorecard_min', 'stage_completed', 'gate_met', 'bout_count'],
    [{ table: 'pathway_gate_criteria', constraint: 'pilot_pathway_gate_criteria_kind_check' }],
  ),
  gate_criterion_polarity: vocab(
    ['should_have', 'should_not_have'],
    [{ table: 'pathway_gate_criteria', constraint: 'pilot_pathway_gate_criteria_polarity_check' }],
  ),
  gate_criterion_combine: vocab(['all', 'any'], [{ table: 'pathway_gate_criteria', constraint: 'pilot_pathway_gate_criteria_combine_check' }]),
  scorable_context: vocab(
    ['drill', 'shadow', 'partner', 'constrained_live', 'live'],
    [
      { table: 'pathway_gate_criteria', constraint: 'pilot_pathway_gate_criteria_contexts_check' },
      { table: 'scorecard_items', constraint: 'pilot_scorecard_items_contexts_check' },
      { table: 'scorecard_score_caps', constraint: 'pilot_scorecard_score_caps_contexts_check' },
    ],
  ),
  anchor_context_class: vocab(
    ['live', 'non_contact'],
    [{ table: 'scorecard_anchor_clip_specs', constraint: 'pilot_scorecard_anchor_clip_specs_context_check' }],
  ),
  kpi_list_key: vocab(['drill', 'room'], [{ table: 'behavior_kpi_lists', constraint: 'pilot_behavior_kpi_lists_key_check' }]),
  kpi_scoring_kind: vocab(
    ['count', 'yes_no', 'three_level'],
    [{ table: 'behavior_kpis', constraint: 'pilot_behavior_kpis_scoring_kind_check' }],
  ),
} as const satisfies Record<string, Vocabulary>;

export type VocabularyName = keyof typeof VOCABULARIES;

/**
 * A numeric CHECK, in the database's own terms (`> 0` stays `gt: 0` rather
 * than becoming `min: 1`) so the pg suite can compare it with
 * pg_get_constraintdef without a translation step that could itself be wrong.
 */
export interface NumericBound {
  gt?: number;
  gte?: number;
  lte?: number;
  mirrors: readonly (ConstraintRef & { column: string })[];
}

export const BOUNDS = {
  positive: {
    gt: 0,
    mirrors: [
      { table: 'drill_stop_rules', constraint: 'drill_stop_rules_ordinal_check', column: 'ordinal' },
      { table: 'workout_template_items', constraint: 'workout_template_items_ordinal_check', column: 'ordinal' },
      { table: 'workout_template_items', constraint: 'workout_template_items_rep_count_check', column: 'rep_count' },
      { table: 'session_script_blocks', constraint: 'session_script_blocks_block_order_check', column: 'block_order' },
      { table: 'pathway_stages', constraint: 'pilot_pathway_stages_ordinal_check', column: 'ordinal' },
      { table: 'pathway_stage_defaults', constraint: 'pilot_pathway_stage_defaults_window_check', column: 'window_days' },
      { table: 'training_tracks', constraint: 'pilot_training_tracks_duration_check', column: 'duration_weeks' },
      { table: 'track_blocks', constraint: 'pilot_track_blocks_order_check', column: 'block_order' },
      { table: 'track_blocks', constraint: 'pilot_track_blocks_weeks_check', column: 'weeks' },
      { table: 'track_block_sessions', constraint: 'pilot_track_block_sessions_ordinal_check', column: 'ordinal' },
      { table: 'track_block_sessions', constraint: 'pilot_track_block_sessions_week_check', column: 'week' },
      { table: 'assessment_protocols', constraint: 'assessment_protocols_retest_interval_days_check', column: 'retest_interval_days' },
      {
        table: 'assessment_protocols',
        constraint: 'assessment_protocols_retest_after_training_hours_check',
        column: 'retest_after_training_hours',
      },
      { table: 'pathway_gate_criteria', constraint: 'pilot_pathway_gate_criteria_ordinal_check', column: 'ordinal' },
      { table: 'pathway_gate_criteria', constraint: 'pilot_pathway_gate_criteria_min_score_check', column: 'min_score' },
      { table: 'scorecard_score_caps', constraint: 'pilot_scorecard_score_caps_max_check', column: 'max_score' },
      { table: 'scorecard_items', constraint: 'pilot_scorecard_items_item_number_check', column: 'item_number' },
      { table: 'scorecard_anchor_clip_specs', constraint: 'pilot_scorecard_anchor_clip_specs_priority_check', column: 'priority' },
      { table: 'behavior_kpis', constraint: 'pilot_behavior_kpis_ordinal_check', column: 'ordinal' },
    ],
  },
  anchor_level: {
    gte: 1,
    lte: 5,
    mirrors: [{ table: 'scorecard_anchor_clip_specs', constraint: 'pilot_scorecard_anchor_clip_specs_level_check', column: 'level' }],
  },
  template_duration_minutes: {
    // 1, not 15: the Backbone's ~10-minute permanent circuit is a written length (lane YR-a).
    gte: 1,
    lte: 180,
    mirrors: [{ table: 'workout_templates', constraint: 'workout_templates_duration_minutes_check', column: 'duration_minutes' }],
  },
  template_item_duration_minutes: {
    gte: 1,
    lte: 90,
    mirrors: [
      { table: 'workout_template_items', constraint: 'workout_template_items_duration_minutes_check', column: 'duration_minutes' },
    ],
  },
  script_total_minutes: {
    gte: 10,
    lte: 300,
    mirrors: [{ table: 'session_scripts', constraint: 'session_scripts_total_minutes_check', column: 'total_minutes' }],
  },
  block_start_offset: {
    gte: 0,
    mirrors: [
      { table: 'session_script_blocks', constraint: 'session_script_blocks_start_offset_min_check', column: 'start_offset_min' },
    ],
  },
} as const satisfies Record<string, NumericBound>;

export type BoundName = keyof typeof BOUNDS;

export function vocabularyValues(name: VocabularyName): readonly string[] {
  return VOCABULARIES[name].values;
}
