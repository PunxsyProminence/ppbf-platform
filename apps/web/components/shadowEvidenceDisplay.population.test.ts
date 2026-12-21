import { citationPopulationLines } from './shadowEvidenceDisplay';

describe('the population lines under a source (U2, D24: a label, never a limit)', () => {
  test('each stored population word reads plainly', () => {
    const read = (studyPopulation: string) => citationPopulationLines({ studyPopulation, populationApplicability: 'pending' })[0];
    expect(read('children')).toBe('The study was done on children.');
    expect(read('adolescents')).toBe('The study was done on adolescents.');
    expect(read('children_and_adolescents')).toBe('The study was done on children and adolescents.');
    expect(read('adults')).toBe('The study was done on adults.');
    expect(read('mixed_ages')).toBe('The study was done on a mix of ages.');
    expect(read('unknown')).toBe('Who the study was done on: not recorded yet.');
  });

  test('each applicability call reads plainly', () => {
    const read = (populationApplicability: string) => citationPopulationLines({ studyPopulation: 'adults', populationApplicability })[1];
    expect(read('pending')).toBe('Whether it fits our athletes: not reviewed yet.');
    expect(read('applies')).toBe('A reviewer confirmed it fits our athletes.');
    expect(read('applies_with_limits')).toBe('A reviewer confirmed it fits our athletes, with limits.');
    expect(read('does_not_apply')).toBe('A reviewer found it does not fit our athletes.');
  });

  test('a word the server sent but this list does not know reads "not shown here", never a confirmation; an empty word too', () => {
    const expected = ['Who the study was done on: not shown here.', 'Whether it fits our athletes: not shown here.'];
    expect(citationPopulationLines({ studyPopulation: 'youth', populationApplicability: 'yes' })).toEqual(expected);
    expect(citationPopulationLines({ studyPopulation: 'toString', populationApplicability: 'constructor' })).toEqual(expected);
    expect(citationPopulationLines({ studyPopulation: '', populationApplicability: '' })).toEqual(expected);
  });

  test('a field is shown only when the server sent it (a missing one could contradict a reviewer\'s call the screen was never given)', () => {
    expect(citationPopulationLines({})).toEqual([]);
    expect(citationPopulationLines({ studyPopulation: 'adults' })).toEqual(['The study was done on adults.']);
    expect(citationPopulationLines({ populationApplicability: 'applies' })).toEqual(['A reviewer confirmed it fits our athletes.']);
  });

  test('the words describe and never restrict', () => {
    const everyLine = ['unknown', 'children', 'adolescents', 'children_and_adolescents', 'adults', 'mixed_ages'].flatMap((studyPopulation) =>
      ['pending', 'applies', 'applies_with_limits', 'does_not_apply'].flatMap((populationApplicability) =>
        citationPopulationLines({ studyPopulation, populationApplicability })));
    everyLine.push(...citationPopulationLines({ studyPopulation: 'x', populationApplicability: 'y' }));
    for (const line of everyLine) expect(line).not.toMatch(/\b(only|must|may not|cannot|not allowed|blocked|restricted|unsafe)\b/i);
  });
});
