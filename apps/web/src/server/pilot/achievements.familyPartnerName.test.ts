jest.mock('./db', () => ({
  query: jest.fn(async () => []),
  queryOne: jest.fn(async () => null),
}));

import {
  familyPartnerName,
  familyPartnerNames,
  toFamilyMentorship,
  toFamilyMentorships,
  type Mentorship,
} from './achievements';

// Jason 2026-12-24, F-11: "B: First + last initial". Made-up names only.

describe('familyPartnerName: first word, first letter of the last word, a period', () => {
  test.each([
    ['two words', 'Rowan Sampleton', 'Rowan S.'],
    ['three words: the LAST word gives the letter', 'Mira Lee Fixturely', 'Mira F.'],
    ['one word stays as it is', 'Rowan', 'Rowan'],
    ['extra spaces are trimmed', '   Rowan    Sampleton  ', 'Rowan S.'],
    ['tabs and line breaks count as spaces', '\tRowan\n Sampleton ', 'Rowan S.'],
    ['a hyphenated last word is one word', 'Rowan Sample-Fixture', 'Rowan S.'],
    ['a hyphenated first word stays whole', 'Ana-Rose Sampleton', 'Ana-Rose S.'],
    ['an apostrophe stays inside the word', "Kit O'Testa", 'Kit O.'],
    ['a letter with an accent is one letter', 'Élan Ñampleton', 'Élan Ñ.'],
    ['a last word that is already an initial', 'Rowan S.', 'Rowan S.'],
  ])('%s', (_case, name, short) => {
    expect(familyPartnerName(name)).toBe(short);
  });

  test.each([[''], ['   '], [null], [undefined]])('a missing name (%p) is empty, so the screen keeps its fallback', (name) => {
    expect(familyPartnerName(name)).toBe('');
  });

  test('more letters on request, but never the whole last word', () => {
    expect(familyPartnerName('Rowan Sampleton', 3)).toBe('Rowan Sam.');
    expect(familyPartnerName('Rowan Sampleton', 99)).toBe('Rowan Sampleto.');
    expect(familyPartnerName('Rowan Sampleton', 0)).toBe('Rowan S.');
    expect(familyPartnerName('Rowan Si', 5)).toBe('Rowan S.');
    expect(familyPartnerName('Rowan S', 5)).toBe('Rowan S.');
  });
});

describe('familyPartnerNames: the collision rule over one response', () => {
  test('two children whose short forms match get more letters until they differ', () => {
    expect(
      familyPartnerNames([
        { id: 'ath-a', name: 'Rowan Sampleton' },
        { id: 'ath-b', name: 'Rowan Sanderling' },
        { id: 'ath-c', name: 'Mira Fixturely' },
      ]),
    ).toEqual(new Map([['ath-a', 'Rowan Sam.'], ['ath-b', 'Rowan San.'], ['ath-c', 'Mira F.']]));
  });

  test('the cap holds while the other one grows: never the whole last word', () => {
    const short = familyPartnerNames([
      { id: 'ath-a', name: 'Rowan Test' },
      { id: 'ath-b', name: 'Rowan Testerson' },
    ]);
    expect(short).toEqual(new Map([['ath-a', 'Rowan Tes.'], ['ath-b', 'Rowan Test.']]));
  });

  test('names still equal at the cap keep the same form', () => {
    expect(
      familyPartnerNames([
        { id: 'ath-a', name: 'Rowan Testa' },
        { id: 'ath-b', name: 'Rowan Testo' },
      ]),
    ).toEqual(new Map([['ath-a', 'Rowan Test.'], ['ath-b', 'Rowan Test.']]));
  });

  test('the same first and last word cannot be told apart by letters, so none are added', () => {
    expect(
      familyPartnerNames([
        { id: 'ath-a', name: 'Rowan Sampleton' },
        { id: 'ath-b', name: ' Rowan  Lee Sampleton' },
        { id: 'ath-c', name: 'Rowan' },
        { id: 'ath-d', name: 'Rowan' },
        { id: 'ath-e', name: '' },
        { id: 'ath-f', name: '' },
      ]),
    ).toEqual(
      new Map([
        ['ath-a', 'Rowan S.'],
        ['ath-b', 'Rowan S.'],
        ['ath-c', 'Rowan'],
        ['ath-d', 'Rowan'],
        ['ath-e', ''],
        ['ath-f', ''],
      ]),
    );
  });

  test('identical names grow only as far as a different name needs', () => {
    expect(
      familyPartnerNames([
        { id: 'ath-a', name: 'Rowan Sampleton' },
        { id: 'ath-b', name: 'Rowan Sampleton' },
        { id: 'ath-c', name: 'Rowan Sanderling' },
      ]),
    ).toEqual(new Map([['ath-a', 'Rowan Sam.'], ['ath-b', 'Rowan Sam.'], ['ath-c', 'Rowan San.']]));
  });

  test('the same child twice is one child: no extra letters', () => {
    expect(
      familyPartnerNames([
        { id: 'ath-a', name: 'Rowan Sampleton' },
        { id: 'ath-a', name: 'Rowan Sampleton' },
      ]),
    ).toEqual(new Map([['ath-a', 'Rowan S.']]));
  });

  test('the order of the rows does not change the answer', () => {
    const partners = [
      { id: 'ath-a', name: 'Rowan Sampleton' },
      { id: 'ath-b', name: 'Rowan Sanderling' },
      { id: 'ath-c', name: 'Rowan Sandown' },
    ];
    const forward = familyPartnerNames(partners);
    const backward = familyPartnerNames([...partners].reverse());
    expect(Object.fromEntries(backward)).toEqual(Object.fromEntries(forward));
    expect(Object.fromEntries(forward)).toEqual({ 'ath-a': 'Rowan Sam.', 'ath-b': 'Rowan Sande.', 'ath-c': 'Rowan Sando.' });
  });
});

describe('toFamilyMentorships: the asked-about child is unchanged, the other child is short', () => {
  const row = (over: Partial<Mentorship>): Mentorship => ({
    mentorship_id: 'm-1',
    mentor_athlete_id: 'ath-other',
    mentor_name: 'Rowan Sampleton',
    mentee_athlete_id: 'ath-own',
    mentee_name: '  Own   Childexample ',
    started_on: '2026-11-01',
    ended_on: null,
    note: 'made-up note',
    ...over,
  });

  test("the own child's id and name are sent exactly as recorded", () => {
    const [item] = toFamilyMentorships([row({})], 'ath-own');
    expect(item).toMatchObject({
      mentor_athlete_id: null,
      mentor_name: 'Rowan S.',
      mentee_athlete_id: 'ath-own',
      mentee_name: '  Own   Childexample ',
    });
  });

  test('the collision rule runs across the rows of one response', () => {
    const items = toFamilyMentorships(
      [
        row({}),
        row({
          mentorship_id: 'm-2',
          mentor_athlete_id: 'ath-own',
          mentor_name: 'Own Childexample',
          mentee_athlete_id: 'ath-other-2',
          mentee_name: 'Rowan Sanderling',
        }),
      ],
      'ath-own',
    );
    expect(items.map((item) => [item.mentor_name, item.mentee_name])).toEqual([
      ['Rowan Sam.', '  Own   Childexample '],
      ['Own Childexample', 'Rowan San.'],
    ]);
  });

  test('one row on its own is shortened too; a missing name stays empty', () => {
    expect(toFamilyMentorship(row({}), 'ath-own').mentor_name).toBe('Rowan S.');
    expect(toFamilyMentorship(row({ mentor_name: '' }), 'ath-own').mentor_name).toBe('');
  });

  test('a child missing from the short forms is sent no name, never the full one', () => {
    expect(toFamilyMentorship(row({}), 'ath-own', new Map()).mentor_name).toBe('');
  });
});
