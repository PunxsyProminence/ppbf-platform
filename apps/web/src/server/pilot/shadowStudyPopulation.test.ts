import {
  canSubstantiateYouthConclusion,
  normalizePopulationApplicability,
  normalizeStudyPopulation,
  POPULATION_APPLICABILITIES,
  STUDY_POPULATIONS,
} from './shadowStudyPopulation';

describe('study population labels (D24: label only)', () => {
  test('a stored word reads as itself; anything else reads as unknown or pending', () => {
    for (const word of STUDY_POPULATIONS) expect(normalizeStudyPopulation(word)).toBe(word);
    for (const word of POPULATION_APPLICABILITIES) expect(normalizePopulationApplicability(word)).toBe(word);
    for (const bad of [undefined, null, '', 'youth', 'Adults', 3, {}]) {
      expect(normalizeStudyPopulation(bad)).toBe('unknown');
      expect(normalizePopulationApplicability(bad)).toBe('pending');
    }
  });

  test('only a study done on children, adolescents or both can back a youth conclusion', () => {
    const youth = ['children', 'adolescents', 'children_and_adolescents'];
    for (const population of STUDY_POPULATIONS) {
      expect({ population, ok: canSubstantiateYouthConclusion({ study_population: population }) })
        .toEqual({ population, ok: youth.includes(population) });
    }
  });

  test('adult, mixed-age, unknown and missing populations never substantiate a youth conclusion, whatever a curator said', () => {
    for (const population of ['adults', 'mixed_ages', 'unknown', undefined, null, 'nonsense']) {
      for (const applicability of POPULATION_APPLICABILITIES) {
        expect(canSubstantiateYouthConclusion({ study_population: population, population_applicability: applicability })).toBe(false);
      }
    }
  });

  test('a curator can take a youth study back out, and a pending call does not', () => {
    expect(canSubstantiateYouthConclusion({ study_population: 'adolescents', population_applicability: 'pending' })).toBe(true);
    expect(canSubstantiateYouthConclusion({ study_population: 'adolescents', population_applicability: 'applies' })).toBe(true);
    expect(canSubstantiateYouthConclusion({ study_population: 'adolescents', population_applicability: 'applies_with_limits' })).toBe(true);
    expect(canSubstantiateYouthConclusion({ study_population: 'adolescents', population_applicability: 'does_not_apply' })).toBe(false);
  });
});
