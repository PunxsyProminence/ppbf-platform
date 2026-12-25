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
// the safe-shape allowlist (CHATGPT CHANGES F1 on ad9cebb8, Claude review N1
// on b5651804): App Overwatch 2026-12-24. Made-up names only.

describe('familyPartnerName: first word, first letter of the last word, a period', () => {
  test.each([
    ['two words', 'Rowan Sampleton', 'Rowan S.'],
    ['three words: the LAST word gives the letter', 'Mira Lee Fixturely', 'Mira F.'],
    ['extra spaces are trimmed', '   Rowan    Sampleton  ', 'Rowan S.'],
    ['a tab and a line break at the ends are trimmed', '\tRowan Sampleton\n', 'Rowan S.'],
    ['a hyphenated last word is one word', 'Rowan Sample-Fixture', 'Rowan S.'],
    ['a hyphenated first word stays whole', 'Ana-Rose Sampleton', 'Ana-Rose S.'],
    ['an apostrophe stays inside the word', "Kit O'Testa", 'Kit O.'],
    ['a typographic apostrophe stays inside the word', 'Kit O\u2019Testa', 'Kit O.'],
    ['a letter with an accent is one letter', 'Élan Ñampleton', 'Élan Ñ.'],
    // The initial is taken after NFKC (Claude review P3 on 57452a20): a
    // combining mark composes with its letter, a full-width letter folds.
    ['an accent written as a combining mark stays with its letter', 'E\u0301lan N\u0303ampleton', 'E\u0301lan \u00D1.'],
    ['full-width letters are letters', 'Ｒｏｗａｎ Ｓａｍｐｌｅｔｏｎ', 'Ｒｏｗａｎ S.'],
    ['a kana surname gives one kana', 'Rowan サンプル', 'Rowan サ.'],
    ['a last word that is already an initial', 'Rowan S.', 'Rowan S.'],
    ['a middle initial with a period', 'Mira J. Fixturely', 'Mira F.'],
    ['one letter only, never more', 'Rowan Testerson', 'Rowan T.'],
  ])('%s', (_case, name, short) => {
    expect(familyPartnerName(name)).toBe(short);
  });

  test.each([[''], ['   '], [null], [undefined]])('a missing name (%p) is empty, so the screen keeps its fallback', (name) => {
    expect(familyPartnerName(name)).toBe('');
  });
});

describe('familyPartnerName: a name that cannot be read first-name-first is not sent at all', () => {
  test.each([
    ['one word', 'Rowan'],
    ['unspaced', 'RowanSampleton'],
    ['surname first with a comma', 'Sampleton, Rowan'],
    ['a comma without a space', 'Sampleton,Rowan'],
    ['a comma at the end', 'Sampleton,'],
    ['a comma later in the name', 'Rowan Sampleton, Jr'],
    ['a full-width comma', 'Sampleton， Rowan'],
    ['an email stored as the name', 'rowan.sampleton@example.test'],
    ['an email after a name', 'Rowan rowan@example.test'],
    ['an at sign with no dot', 'Rowan rowan@example'],
    ['a full-width at sign', 'Rowan Sampleton＠example'],
    ['a small at sign', 'Rowan Sampleton﹫example'],
    ['a login with a dot inside a word', 'Rowan rowan.sampleton'],
    ['a login with an underscore', 'Rowan rowan_sampleton'],
    ['a login with a plus tag', 'Rowan rowan+test'],
    ['digits', 'Rowan Sampleton2'],
    ['full-width digits', 'Rowan Sampleton２'],
    ['a word with no letter', 'Rowan -'],
    ['a first word with no letter', '- Sampleton'],
    // Claude review N1 on b5651804: shapes a blocklist let through.
    ['a semicolon after the surname', 'Sampleton; Rowan'],
    ['a colon after the surname', 'Sampleton: Rowan'],
    ['the surname in brackets', '(Sampleton) Rowan'],
    ['a slash between the names', 'Sampleton/Rowan Lee'],
    ['an Arabic comma', 'Sampleton\u060C Rowan'],
    ['an ideographic comma', 'Sampleton\u3001 Rowan'],
    ['a zero-width space between the names', 'Rowan\u200BSampleton Lee'],
    ['a soft hyphen between the names', 'Rowan\u00ADSampleton Lee'],
    ['a zero-width non-joiner between the names', 'Rowan\u200CSampleton Lee'],
    ['a word joiner between the names', 'Rowan\u2060Sampleton Lee'],
    ['a no-break space between the names', 'Rowan\u00A0Sampleton Lee'],
    ['an ideographic space between the names', 'Rowan\u3000Sampleton Lee'],
    ['a tab between the names', 'Rowan\tSampleton'],
    ['a line break between the names', 'Rowan\nSampleton Lee'],
    ['a period after a whole word', 'Sampleton. Rowan'],
    ['two hyphens in one word', 'Mary-Jo-Ann Sampleton'],
    ['a hyphen at the start of a word', 'Rowan -Sampleton'],
    ['an apostrophe at the end of a word', "Rowan Sampleton'"],
    ['a Roman numeral', '\u2167 Sampleton'],
    ['a letter whose NFKC form holds spaces', 'Rowan \uFDFA'],
    ['a letter whose NFKC form holds spaces, as the first word', '\uFDFA Sampleton'],
    ['a visible format character between the names', 'Rowan\uFFF9Sampleton Lee'],
    // Claude review P1 on 57452a20: invisible letters and marks.
    ['a Hangul filler between the names', 'Rowan\u3164Sampleton Lee'],
    ['a half-width Hangul filler between the names', 'Rowan\uFFA0Sampleton Lee'],
    ['a Hangul choseong filler between the names', 'Rowan\u115FSampleton Lee'],
    ['a Hangul jungseong filler between the names', 'Rowan\u1160Sampleton Lee'],
    ['a combining grapheme joiner between the names', 'Rowan\u034FSampleton Lee'],
    ['a Hangul filler at the end', 'Rowan Sampleton\u3164'],
    // Claude review P2 on 57452a20: one Han or Hangul character is the whole surname.
    ['a one-character Han surname', 'Xiaoming \u738B'],
    ['a one-character Hangul surname', 'Minji \uAE40'],
    ['a Han surname of two characters', 'Rowan \u5C71\u7530'],
    // Claude review P3 on 57452a20: an initial that folds to more than one letter.
    ['a ligature as the initial', 'Rowan \uFB00ampleton'],
    ['a word ligature as the initial', 'Rowan \uFDF2'],
  ])('%s', (_case, name) => {
    expect(familyPartnerName(name)).toBe('');
  });
});

test('LIMIT (stated, not fixed): a surname written first without punctuation reads as first-name-first', () => {
  // One free-text full_name cannot say which word is the surname.
  expect(familyPartnerName('Sampleton Rowan')).toBe('Sampleton R.');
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
      ]),
    ).toEqual(new Map([['ath-a', 'Rowan S. (1)'], ['ath-b', 'Rowan S. (2)']]));
  });

  test('names that are not sent are never numbered', () => {
    expect(
      familyPartnerNames([
        { id: 'ath-a', name: '', startedOn: '2026-08-01' },
        { id: 'ath-b', name: 'Sampleton, Rowan', startedOn: '2026-09-01' },
        { id: 'ath-c', name: 'Rowan', startedOn: '2026-10-01' },
        { id: 'ath-d', name: 'Rowan Sanderling', startedOn: '2026-07-01' },
      ]),
    ).toEqual(new Map([['ath-a', ''], ['ath-b', ''], ['ath-c', ''], ['ath-d', 'Rowan S.']]));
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
