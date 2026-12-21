// Who a library study was done on, and whether a curator has confirmed that population is like
// this gym's athletes (build item 9, OD-2026-12-20-004 call D24: label only).
//
// Two SEPARATE fields on pilot.shadow_library_sources (migration
// pilot_slice_postgres_library_study_population_migration.sql): `study_population` (a descriptive
// age-group label, 'unknown' until a curator reads the paper) and `population_applicability` (a
// curator's confirmation, 'pending' until someone confirms; a confirmed state names who and when).
// They accompany library results and generated SHADOW answers wherever the evidence grade shows.
//
// THIS IS A LABEL, NOT A LIMIT. Nothing here hides, ranks, grades or blocks a source, and no
// retrieval rule reads these words. The one rule is the architecture's own
// (docs/SHADOW_RESEARCH_ARCHITECTURE.md section 9: "Adult evidence must not silently become youth
// evidence"): adult, mixed-age or unknown-population evidence must never be used to substantiate a
// youth-specific conclusion. canSubstantiateYouthConclusion is that test, for the callers that
// make such a conclusion. It has no caller yet, so no answer or screen changes because of it.

export const STUDY_POPULATIONS = ['unknown', 'children', 'adolescents', 'children_and_adolescents', 'adults', 'mixed_ages'] as const;
export type StudyPopulation = (typeof STUDY_POPULATIONS)[number];

export const POPULATION_APPLICABILITIES = ['pending', 'applies', 'applies_with_limits', 'does_not_apply'] as const;
export type PopulationApplicability = (typeof POPULATION_APPLICABILITIES)[number];

/** A stored or missing value as one of the words. Anything else reads as unknown: never a youth word. */
export function normalizeStudyPopulation(value: unknown): StudyPopulation {
  return typeof value === 'string' && (STUDY_POPULATIONS as readonly string[]).includes(value)
    ? (value as StudyPopulation)
    : 'unknown';
}

/** A stored or missing value as one of the words. Anything else reads as pending: never a confirmation. */
export function normalizePopulationApplicability(value: unknown): PopulationApplicability {
  return typeof value === 'string' && (POPULATION_APPLICABILITIES as readonly string[]).includes(value)
    ? (value as PopulationApplicability)
    : 'pending';
}

const YOUTH_POPULATIONS: ReadonlySet<StudyPopulation> = new Set(['children', 'adolescents', 'children_and_adolescents']);

/**
 * May this source back a conclusion about young people? Only when the study was done on children,
 * adolescents or both, and a curator has not said it does not apply. Every adults, mixed_ages and
 * unknown source is excluded, whatever its note or a curator's call says: a mixed_ages study that
 * had a youth subgroup would need the note and a curator to say so, which is a later decision, not
 * made here. A 'pending' applicability does not block: the population label is what the
 * architecture rule turns on, and the curator's call can only take a youth study back out (an
 * 'applies' on an adult or mixed study never makes it youth evidence).
 */
export function canSubstantiateYouthConclusion(source: {
  study_population?: unknown;
  population_applicability?: unknown;
}): boolean {
  return YOUTH_POPULATIONS.has(normalizeStudyPopulation(source.study_population))
    && normalizePopulationApplicability(source.population_applicability) !== 'does_not_apply';
}
