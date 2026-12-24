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

// Jason 2026-12-24, F-11: "B: First + last initial". Collision numbering and
// "Last, First" reading: App Overwatch 2026-12-24. Made-up names only.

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
    ['one letter only, never more', 'Rowan Testerson', 'Rowan T.'],
  ])('%s', (_case, name, short) => {
    expect(familyPartnerName(name)).toBe(short);
  });

  test.each([[''], ['   '], [null], [undefined]])('a missing name (%p) is empty, so the screen keeps its fallback', (name) => {
    expect(familyPartnerName(name)).toBe('');
  });
});

describe('familyPartnerName: a name with a comma is "Last, First"', () => {
  test.each([
    ['last, first', 'Sampleton, Rowan', 'Rowan S.'],
    ['no space after the comma', 'Sampleton,Rowan', 'Rowan S.'],
    ['extra spaces around the comma', '  Sampleton ,   Rowan  ', 'Rowan S.'],
    ['two first names: the first word after the comma', 'Sampleton, Rowan Lee', 'Rowan S.'],
    ['two last words: the first letter before the comma', 'Van Sampleton, Rowan', 'Rowan V.'],
    ['a second comma does not stick to the first name', 'Sampleton, Rowan, Jr', 'Rowan S.'],
    ['nothing before the comma: the first name alone', ', Rowan', 'Rowan'],
  ])('%s', (_case, name, short) => {
    expect(familyPartnerName(name)).toBe(short);
  });

  test.each([['Sampleton,'], ['Sampleton,   '], [','], ['Sampleton, ,']])(
    'nothing after the comma (%p) is a missing name, never the last name',
    (name) => {
      expect(familyPartnerName(name)).toBe('');
    },
  );
});

describe('familyPartnerNames: colliding children are numbered, never given more letters', () => {
  test('numbered by pairing start date, oldest first', () => {
    expect(
      familyPartnerNames([
        { id: 'ath-a', name: 'Rowan Testerson', startedOn: '2026-10-01' },
        { id: 'ath-b', name: 'Rowan Testersen', startedOn: '2026-09-01' },
        { id: 'ath-c', name: 'Mira Fixturely', startedOn: '2026-08-01' },
      ]),
    ).toEqual(new Map([['ath-a', 'Rowan T. (2)'], ['ath-b', 'Rowan T. (1)'], ['ath-c', 'Mira F.']]));
  });

  test('a tie on the start date breaks on athlete id order', () => {
    const partners = [
      { id: 'ath-b', name: 'Rowan Sampleton', startedOn: '2026-09-01' },
      { id: 'ath-a', name: 'Rowan Sanderling', startedOn: '2026-09-01' },
    ];
    expect(familyPartnerNames(partners)).toEqual(new Map([['ath-a', 'Rowan S. (1)'], ['ath-b', 'Rowan S. (2)']]));
  });

  test('the same child keeps one number and goes by its oldest pairing', () => {
    expect(
      familyPartnerNames([
        { id: 'ath-a', name: 'Rowan Sampleton', startedOn: '2026-11-01' },
        { id: 'ath-b', name: 'Rowan Sanderling', startedOn: '2026-09-01' },
        { id: 'ath-a', name: 'Rowan Sampleton', startedOn: '2026-08-01' },
      ]),
    ).toEqual(new Map([['ath-a', 'Rowan S. (1)'], ['ath-b', 'Rowan S. (2)']]));
  });

  test('one child in two pairings is not a collision', () => {
    expect(
      familyPartnerNames([
        { id: 'ath-a', name: 'Rowan Sampleton', startedOn: '2026-11-01' },
        { id: 'ath-a', name: 'Rowan Sampleton', startedOn: '2026-08-01' },
      ]),
    ).toEqual(new Map([['ath-a', 'Rowan S.']]));
  });

  test('the same full name on two children is numbered as well', () => {
    expect(
      familyPartnerNames([
        { id: 'ath-a', name: 'Rowan Sampleton', startedOn: '2026-08-01' },
        { id: 'ath-b', name: 'Rowan  Sampleton', startedOn: '2026-09-01' },
        { id: 'ath-c', name: 'Rowan', startedOn: '2026-10-01' },
        { id: 'ath-d', name: 'Rowan', startedOn: '2026-07-01' },
      ]),
    ).toEqual(
      new Map([
        ['ath-a', 'Rowan S. (1)'],
        ['ath-b', 'Rowan S. (2)'],
        ['ath-c', 'Rowan (2)'],
        ['ath-d', 'Rowan (1)'],
      ]),
    );
  });

  test('a "Last, First" name collides with the same short form written the usual way', () => {
    expect(
      familyPartnerNames([
        { id: 'ath-a', name: 'Sampleton, Rowan', startedOn: '2026-09-01' },
        { id: 'ath-b', name: 'Rowan Sanderling', startedOn: '2026-08-01' },
      ]),
    ).toEqual(new Map([['ath-a', 'Rowan S. (2)'], ['ath-b', 'Rowan S. (1)']]));
  });

  test('missing names are never numbered', () => {
    expect(
      familyPartnerNames([
        { id: 'ath-a', name: '', startedOn: '2026-08-01' },
        { id: 'ath-b', name: 'Sampleton,', startedOn: '2026-09-01' },
      ]),
    ).toEqual(new Map([['ath-a', ''], ['ath-b', '']]));
  });

  test('the order of the rows does not change the answer', () => {
    const partners = [
      { id: 'ath-a', name: 'Rowan Sampleton', startedOn: '2026-10-01' },
      { id: 'ath-b', name: 'Rowan Sanderling', startedOn: '2026-08-01' },
      { id: 'ath-c', name: 'Rowan Sandown', startedOn: '2026-10-01' },
    ];
    const forward = Object.fromEntries(familyPartnerNames(partners));
    expect(Object.fromEntries(familyPartnerNames([...partners].reverse()))).toEqual(forward);
    expect(forward).toEqual({ 'ath-a': 'Rowan S. (2)', 'ath-b': 'Rowan S. (1)', 'ath-c': 'Rowan S. (3)' });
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

  test('the numbering runs across the rows of one response', () => {
    const items = toFamilyMentorships(
      [
        row({}),
        row({
          mentorship_id: 'm-2',
          mentor_athlete_id: 'ath-own',
          mentor_name: 'Own Childexample',
          mentee_athlete_id: 'ath-other-2',
          mentee_name: 'Rowan Sanderling',
          started_on: '2026-10-01',
        }),
      ],
      'ath-own',
    );
    expect(items.map((item) => [item.mentor_name, item.mentee_name])).toEqual([
      ['Rowan S. (2)', '  Own   Childexample '],
      ['Own Childexample', 'Rowan S. (1)'],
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
