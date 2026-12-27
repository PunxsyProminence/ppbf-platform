import { givesWholeRecordedName, isFirstNameAndInitial, refusalForNameForFamilies, showsLastName, suggestNameForFamilies } from './nameForFamilies';

// Made-up names only.
describe('suggestNameForFamilies: a starting point for staff', () => {
  test.each([
    ['Rowan Sampleton', 'Rowan S.'],
    ['  Mira   Lee  Fixturely ', 'Mira F.'],
    ["Kit o'Testa", 'Kit O.'],
    ['Rowan S.', 'Rowan S.'],
    // Wrong on purpose: one text field cannot say which word is the first name.
    ['Sampleton Rowan', 'Sampleton R.'],
    ['Rowan Sampleton Jr.', 'Rowan S.'],
    ['Rowan Sampleton III', 'Rowan S.'],
    ['Rowan Sampleton Junior', 'Rowan S.'],
    ['Rowan Senior', 'Rowan S.'],
    ['Rowan Junior', 'Rowan J.'],
    ['Junior Sampleton Kay', 'Junior K.'],
    ['Mohamed Mohamed', 'Mohamed M.'],
    ['Li Li', 'Li L.'],
    ['Ann-Marie L.', 'Ann-Marie L.'],
    ['Rowan \u02BBAulani', 'Rowan A.'],
    [`${'R'.repeat(100)} Sampleton`, ''],
    // One letter is no first name to suggest.
    ['J Sampleton', ''],
    ['Rowan Sampleton (Ro)', 'Rowan S.'],
    ['Rowan Sampleton 3rd', 'Rowan S.'],
    ['Ann Anna', 'Ann A.'],
    ['Rowan', ''],
    ['Rowan Jr', ''],
    ['Sampleton, Rowan', ''],
    ['rowan sampleton@example.test', ''],
    ['Rowan 2', ''],
    ['Xiaoming \u738B', ''],
    ['', ''],
  ])('%p -> %p', (recorded, suggested) => {
    expect(suggestNameForFamilies(recorded)).toBe(suggested);
    // The app never suggests what the route then refuses.
    if (suggested) expect(refusalForNameForFamilies(suggested, recorded)).toBeNull();
  });
});

describe('isFirstNameAndInitial', () => {
  test.each([
    ['Sam K.', true],
    ['Sam K', true],
    ['Mary Ann S.', true],
    ['Jos\u00E9 L', true],
    ['Jose\u0301 N\u0303.', true],
    ["D'Andre O.", true],
    ['Ann-Marie L.', true],
    ['\u0639\u0644\u06CC\u200C\u0631\u0636\u0627 \u0645.', true],
    ['', false],
    ['Sam', false],
    ['S.', false],
    ['Sam Kay', false],
    ['Sam K..', false],
    ['Sam K. L.', false],
    ['Sam K L', false],
    ['J. K.', false],
    ['J K', false],
    ['Sam K- L.', false],
    ["Sam K' L.", false],
    ['Sam K-L M.', false],
    ['Sam- K.', false],
    ['Sam \u02BB.', false],
    ['\u00C9- K.', false],
    ['Sam (K.', false],
    ['Sam\u00A0K.', false],
    ['Sam \uFB00.', false],
    ['Sam \u738B', false],
    ['Sam \uAE40.', false],
    ['sam@example.test K.', false],
    ['Sam2 K.', false],
    ['Sam/Ro K.', false],
    ['Sam: K.', false],
  ])('%p -> %p', (typed, allowed) => {
    expect(isFirstNameAndInitial(typed)).toBe(allowed);
  });
});

describe('showsLastName', () => {
  test.each([
    ['Ro Sampleton S.', 'Rowan Sampleton', true],
    ['Ro-Sampleton S.', 'Rowan Sampleton', true],
    ['Sam Sampleton K.', 'Rowan Sampleton', true],
    ['Sampleton S.', 'Rowan Sampleton', true],
    ['Ro SAMPL\u00C9TON S.', 'Rowan Sampleton', true],
    ['Ro O\u2019Testa O.', "Rowan O'Testa", true],
    ['Ro Sampleton S.', 'Rowan Sampleton Jr.', true],
    ['Ro Sampleton S.', 'Rowan Sampleton, Jr', true],
    ['Ro Sampleton S.', 'Sampleton, Rowan', true],
    ['Ro Cruz C.', 'De La Cruz, Rowan', true],
    // A double surname: its last word, and either half when it has a hyphen.
    ['Ro Fixturely S.', 'Rowan Sampleton Fixturely', true],
    ['Rowan Sampleton S.', 'Rowan Sampleton-Kay', true],
    ['Rowan Kay S.', 'Rowan Sampleton-Kay', true],
    ['Ro SampletonKay S.', 'Rowan Sampleton-Kay', true],
    ['Rowan Sampleton S.', 'Rowan Sampleton\u2013Kay', true],
    ['Rowan Sampleton S.', 'Rowan Sampleton/Kay', true],
    ['Ro Sampleton S.', 'Sampleton Kay, Rowan', true],
    ['Ro Sampleton S.', 'Rowan Sampleton Junior', true],
    ['Ro Sampleton S.', 'Rowan Sampleton Senior', true],
    ['Ro Sampleton S.', 'Rowan Sampleton, Senior', true],
    // After two other names it could be either, so both readings refuse (fix order 8109383194).
    ['Mary Senior S.', 'Mary Ann Senior', true],
    ['Mary Ann S.', 'Mary Ann Senior', true],
    ['Ro Senior S.', 'Rowan Lee Senior', true],
    ['Ro Junior S.', 'Rowan Lee Junior', true],
    // A comma that does not come before a first name changes nothing (fix order 8111368868).
    ['Rowan Senior S.', 'Rowan Lee Senior, Jr', true],
    ['Rowan Senior S.', 'Rowan Lee Senior,III', true],
    ['Rowan Senior S.', 'Rowan Lee Senior, 2nd', true],
    ['Rowan Junior S.', 'Rowan Lee Junior, II', true],
    ['Mary Senior S.', 'Mary Ann Senior,', true],
    ['Mary Senior S.', 'Mary Ann Senior, (Mae)', true],
    ['Ro Senior S.', 'Rowan Lee Senior, Junior', true],
    // Nor does one inside brackets, closed or not.
    ['Mary Senior S.', 'Mary Ann Senior (Mae, 7)', true],
    ['Rowan Sampleton S.', 'Rowan Lee Sampleton (Ro, 7)', true],
    ['Rowan Sampleton S.', 'Rowan Lee Sampleton (Ro, twin)', true],
    ['Rowan Sampleton S.', 'Rowan Lee Sampleton (Ro, 7', true],
    ['Rowan Sampleton S.', 'Rowan Lee Sampleton [Ro, 7]', true],
    ['Rowan Sampleton S.', 'Rowan (Ro, 7) Sampleton', true],
    ['Ro Sampleton S.', 'Sampleton (Kay, 7), Rowan', true],
    ['Ro Sampleton S.', '(Ro), Rowan Sampleton', true],
    ['Ro Sampleton S.', 'Rowan Lee Sampleton rowan@example.test', true],
    // A record that is not all plain words: every word after the first is refused.
    ['Ro Sampleton S.', 'Rowan Sampleton "Ro"', true],
    ['Ro Sampleton S.', "Rowan Sampleton 'Ro'", true],
    ['Ro Sampleton S.', 'Rowan Sampleton \u201CRo\u201D', true],
    ['Ro Sampleton S.', 'Rowan Sampleton <Ro>', true],
    ['Ro Sampleton S.', 'Rowan "Ro" Sampleton', true],
    ['Ro Sampleton S.', 'Rowan J.Sampleton', true],
    ['Ro Sampleton S.', 'Rowan.Sampleton', true],
    ['Ro Sampleton S.', 'Rowan Lee Sampleton-2015', true],
    ['Ro Sampleton S.', 'Rowan Sampleton age 7', true],
    ['Ro Sampleton S.', 'Rowan Sampleton b. 2015', true],
    ['Ro Sampleton S.', 'Rowan Sampleton - trial', true],
    ['Ro Sampleton S.', 'Rowan Sampleton_Kay', true],
    ['Ro Sampleton S.', 'Rowan Sampleton\u2212Kay', true],
    ['Ro Sampleton S.', 'Sampleton\uFF0CRowan', true],
    ['Ro Sampleton S.', 'Rowan (Lee Sampleton', true],
    ['Ro Sampleton S.', 'Rowan [Sampleton]', true],
    ['Ro Sampleton S.', 'Rowan.Sampleton (q@example.test)', true],
    ['Ro Sampleton S.', 'Sampleton "Sam", Rowan', true],
    ['Ro Sampleton S.', 'Kay.Sampleton, Rowan', true],
    ['Ro Sampleton S.', 'Rowan Sampleton 4th grade', true],
    ['Ro Sampleton S.', 'Rowan Sampleton 1st year', true],
    ['Ro Sampleton S.', '7, Rowan Lee Sampleton', true],
    ['Ro Sampleton S.', 'q@example.test, Rowan Lee Sampleton', true],
    ['Ro Sampleton S.', 'Rowan [Ro, twin] Sampleton', true],
    ['Ro Sampleton S.', 'Rowan "Ro, twin" Sampleton', true],
    // As a last name of its own it is no suffix.
    ['Ro Senior S.', 'Rowan Senior', true],
    ['Ro Senior S.', 'Senior, Rowan', true],
    ['Ro Sampleton S.', 'Sampleton, Junior', true],
    ['Ro Sampleton S.', 'sampleton.rowan@example.test', true],
    ['Ro Sampleton S.', 'rowan.sampleton@example.test', true],
    // A surname-first record with no comma: refused until the record is corrected.
    ['Rowan S.', 'Sampleton Rowan', true],

    ['Rowan S.', 'Rowan Sampleton', false],
    ['Ro-Ro S.', 'Rowan Sampleton', false],
    ['Rowan S.', 'Sampleton, Rowan', false],
    ['Rowan S.', 'Rowan Sampleton, Jr', false],
    ['Rowan S.', 'Rowan Sampleton, Junior', false],
    ['Rowan S.', 'Rowan Sampleton Junior', false],
    ['Rowan S.', 'Rowan Lee Senior', false],
    ['Mary S.', 'Mary Ann Senior', false],
    ['Rowan S.', 'Rowan Senior', false],
    ['Rowan J.', 'Rowan Junior', false],
    ['Junior S.', 'Junior Sampleton', false],
    ['Junior S.', 'Sampleton, Junior', false],
    ['Rowan S.', 'Rowan Lee Senior, Jr', false],
    ['Rowan S.', 'Rowan Sampleton Junior,', false],
    ['Rowan S.', 'Rowan Lee Sampleton (Ro, twin)', false],
    ['Rowan Lee S.', 'Rowan Lee Sampleton (Ro, twin)', false],
    ['Rowan Lee S.', 'Rowan Lee Sampleton, Jr', false],
    ['Ro S.', 'Rowan Sampleton (Ro, 7)', false],
    ['Rowan S.', 'Rowan Sampleton "Ro"', false],
    ['Rowan S.', 'Rowan J.Sampleton', false],
    ['Rowan S.', 'Rowan Sampleton age 7', false],
    ['Rowan S.', 'Rowan Sampleton 4th grade', false],
    ['Rowan S.', '7, Rowan Lee Sampleton', false],
    ['Rowan S.', '7, Sampleton, Rowan', false],
    ['Rowan Lee S.', 'Sampleton, Rowan Lee 2nd', false],
    ['Rowan S.', 'Rowan St. John', false],
    ['Rowan S.', 'Sampleton, Rowan "Ro"', false],
    ['Rowan Lee S.', "Rowan Lee O'Testa-Kay", false],
    ['Rowan Lee S.', 'Rowan Lee J. Sampleton Jr.', false],
    ['Rowan Lee S.', 'Rowan Lee Sampleton 2nd', false],
    // After a comma it is a first or middle name.
    ['Rowan Junior S.', 'Sampleton, Rowan Junior', false],
    ['Junior D.', 'De La Cruz, Junior', false],
    ['Mary Ann S.', 'Mary Ann Smith', false],
    ['Ann S.', 'Mary Ann Smith', false],
    ['Rowan Lee S.', 'Rowan Lee Sampleton', false],
    ['Mohamed M.', 'Mohamed Mohamed', false],
    ['Li L.', 'Li, Li', false],
    ['Ann-Marie A.', 'Ann-Marie Ann', false],
    ['Rowan S.', 'Rowan S.', false],
    ['Rowan S.', 'Rowan', false],
  ])('%p for %p -> %p', (typed, recorded, shows) => {
    expect(showsLastName(typed, recorded)).toBe(shows);
  });
});

// REVIEW CHANGES e61c146a findings 3 to 6.
test.each([
  ['Ro Sampleton S.', 'rowan.sampleton2015@example.test', true],
  ['Ro Sampleton S.', 'rowan.lee.sampleton@example.test', true],
  ['Rowan S.', 'Sampleton Kay, Rowan rs@example.test', false],
  ['Rowan Testa O.', "Rowan O'Testa", true],
  ['Rowan Testa O.', 'Rowan O\u02BCTesta', true],
  ['Rowan Angelo D.', 'Rowan D\u2019Angelo', true],
  ["Ro'Sampleton S.", 'Rowan Sampleton', true],
  ['Rowan O.', "Rowan O'Testa", false],
  ["D'Andre S.", "D'Andre Sampleton", false],
  ['Ro Sampleton S.', '(Rowan Sampleton)', true],
  ['Rowan S.', '(Rowan Sampleton)', false],
  ['Ro Sampleton S.', 'Rowan-Sampleton', true],
  ['Rowan S.', 'Rowan-Sampleton', false],
])('showsLastName: %p for %p -> %p', (typed, recorded, shows) => {
  expect(showsLastName(typed, recorded)).toBe(shows);
});

test('refusalForNameForFamilies: the whole name, then the last name, then the format', () => {
  const recorded = 'Rowan Sampleton';
  expect(refusalForNameForFamilies('Rowan Sampleton S.', recorded))
    .toBe('That is the whole recorded name. Other families see a first name and last initial.');
  for (const typed of ['Ro Sampleton S.', 'Ro Sampleton']) {
    expect(refusalForNameForFamilies(typed, recorded))
      .toBe('That shows the last name. Other families see a first name and last initial.');
  }
  expect(refusalForNameForFamilies('Ro', recorded)).toBe('Other families see a first name and one last initial, like Sam K.');
  expect(refusalForNameForFamilies('Rowan S.', recorded)).toBeNull();
});

// REVIEW CHANGES e61c146a finding 1: letters an ordinary keyboard types another way.
describe('refusalForNameForFamilies: the last name in a plain spelling', () => {
  const WHOLE = 'That is the whole recorded name. Other families see a first name and last initial.';
  const LAST = 'That shows the last name. Other families see a first name and last initial.';
  test.each([
    ['Rowan Walteston', 'Rowan Wa\u0142teston', WHOLE],
    ['Rowan Walteston W.', 'Rowan Wa\u0142teston', WHOLE],
    ['Rowan WALTESTON W.', 'Rowan WA\u0141TESTON', WHOLE],
    ['Ro Walteston W.', 'Rowan Wa\u0142teston', LAST],
    ['Rowan Walteston W.', 'Wa\u0142teston, Rowan', WHOLE],
    ['Rowan Wa\u0142teston W.', 'Rowan Walteston', WHOLE],
    ['Minh Damleton D.', 'Minh \u0110\u1EB7mleton', WHOLE],
    ['Rowan Jorsampleton J.', 'Rowan Lee J\u00F8rsampleton', WHOLE],
    ['Rowan Joersampleton J.', 'Rowan Lee J\u00F8rsampleton', WHOLE],
    ['Rowan Oestleton O.', 'Rowan \u00D8stleton', WHOLE],
    ['Ro Muelleton M.', 'ROWAN M\u00DCLLETON', LAST],
    ['Rowan Sassleton S.', 'Rowan Sa\u00DFleton Jr', WHOLE],
    ['Rowan Yildeton Y.', 'Rowan Y\u0131ldeton', WHOLE],
    ['Rowan Aerleton A.', 'Rowan \u00C6rleton', WHOLE],
    ["Rowan O'Testa O.", 'Rowan O\u02BCTesta', WHOLE],
    ['Rowan Aulaton A.', 'Rowan \u02BBAulaton', WHOLE],
    ['Ro Muelleton M.', 'Rowan M\u00FClleton', LAST],
    ['Ro Muelleton M.', 'Rowan Mu\u0308lleton', LAST],
    ['Ro Mulleton M.', 'Rowan M\u00FClleton', LAST],
    ['Ro M\u00FClleton M.', 'Rowan Muelleton', LAST],
    // Greek final sigma, typed as the ordinary one and the other way round.
    ['\u039D\u03AF\u03BA\u03B7 \u03A3\u03B1\u03BC\u03C0\u03BB\u03B5\u03C3 \u03A3.', '\u039D\u03AF\u03BA\u03B7 \u03A3\u03B1\u03BC\u03C0\u03BB\u03B5\u03C2', WHOLE],
    ['\u039D\u03B9 \u03A3\u03B1\u03BC\u03C0\u03BB\u03B5\u03C2 \u03A3.', '\u039D\u03AF\u03BA\u03B7 \u03A3\u03B1\u03BC\u03C0\u03BB\u03B5\u03C3', LAST],
    ['\u039D\u03AF\u03BA\u03B7 \u03A3.', '\u039D\u03AF\u03BA\u03B7 \u03A3\u03B1\u03BC\u03C0\u03BB\u03B5\u03C2', null],
    ['Jorg Muelleton M.', 'J\u00F6rg M\u00FClleton', WHOLE],
    ['Ro Muellerstrom M.', 'Rowan M\u00FCllerstr\u00F6m', LAST],
    ['Ro Mullerstroem M.', 'Rowan M\u00FCllerstr\u00F6m', LAST],
    ['Ro Djamleton D.', 'Minh \u0110\u1EB7mleton', LAST],
    // An initial, a name that differs from the other by an accent, and names with no such letter.
    ['Rowan \u00D6.', 'Rowan \u00D6.', null],
    ['Minh \u0110.', 'Minh \u0110.', null],
    ['Rowan \u00C6.', 'Rowan \u00C6.', null],
    ['Lea \u00D6.', 'Lea "Bo" \u00D6. \u00D6berton', null],
    ['Rowan \u00D8.', 'Rowan \u00D8e', null],
    ['\u0110an D.', '\u0110an Dan', null],
    ['S\u00F8ren S.', 'S\u00F8ren Soren', null],
    ['Rowan Lee M.', 'Rowan Lee M\u00FClleton', null],
    ['Ro Muelleton M.', 'Rowan M\u01D8lleton', LAST],
    ['Ro Oerleton O.', 'Rowan \u01FErleton', LAST],
    ['Ro Paakkoeton P.', 'Rowan P\u00E4\u00E4kk\u00F6ton', LAST],
    ['Ro Maenpaeaeton M.', 'Rowan M\u00E4enp\u00E4\u00E4ton', LAST],
    ['Ro Boe B.', 'Rowan B\u00F8', LAST],
    ['Ro Boeeton B.', 'Rowan B\u00F8eton', LAST],
    ['Ro Joe J.', 'Rowan Jo', null],
    ['S\u00F8ren N.', 'Ng, S\u00F8ren', null],
    ['\u0110an N.', 'Ng, \u0110an', null],
    ['S\u00F8ren O.', 'Oe, S\u00F8ren', null],
    ['\u0110an Tan T.', '\u0110an Tan Tang', null],
    ['S\u00F8ren Tomas T.', 'S\u00F8ren Tomas Thomas', null],
    ['Rowan Lee M.', 'Rowan Lee M\u00F8ller 4th', null],
    ['Rowan W.', 'Rowan Wa\u0142teston', null],
    ['Minh \u0110.', 'Minh \u0110\u1EB7mleton', null],
    ['Minh D.', 'Minh \u0110\u1EB7mleton', null],
    ['Rowan \u00C6.', 'Rowan \u00C6rleton', null],
    ['Joerg M.', 'J\u00F6rg M\u00FClleton', null],
    ['J\u00F8rn J.', 'J\u00F8rn J\u00F8rn', null],
  ])('%p for %p -> %p', (typed, recorded, refusal) => {
    expect(refusalForNameForFamilies(typed, recorded)).toBe(refusal);
  });

  test.each(Object.entries({
    '\u0142': ['l'], '\u00F8': ['o', 'oe'], '\u0111': ['d', 'dj'], '\u00F0': ['d', 'dh'], '\u0131': ['i'], '\u00DF': ['ss', 's'],
    '\u00E6': ['ae', 'a'], '\u0153': ['oe', 'o'], '\u00FE': ['th', 't'], '\u0127': ['h'], '\u0167': ['t'], '\u014B': ['n', 'ng'],
    '\u0138': ['k'], '\u0259': ['a'], '\u025B': ['e'], '\u0254': ['o'], '\u0253': ['b'], '\u0257': ['d'], '\u0256': ['d'],
    '\u0199': ['k'], '\u01B4': ['y'], '\u00E4': ['a', 'ae'], '\u00F6': ['o', 'oe'], '\u00FC': ['u', 'ue'], '\u00E5': ['a', 'aa'],
    '\u0151': ['o', 'oe'], '\u0171': ['u', 'ue'], '\u02B9': ["'", ''], '\u02BB': ["'", ''], '\u02BC': ["'", ''], '\u02BF': ["'", ''],
  }))('%s in the last name, typed as %p', (letter, typedAs) => {
    for (const plain of typedAs) {
      expect(refusalForNameForFamilies(`Ro Kim${plain}reton K.`, `Rowan Kim${letter}reton`)).toBe(LAST);
      expect(refusalForNameForFamilies(`Ro Kim${letter}reton K.`, `Rowan Kim${plain}reton`)).toBe(LAST);
    }
    expect(refusalForNameForFamilies('Rowan K.', `Rowan Kim${letter}reton`)).toBeNull();
  });
});

describe('givesWholeRecordedName', () => {
  test.each([
    ['Rowan Sampleton', 'Rowan Sampleton', true],
    ['sampleton, rowan', 'Rowan Sampleton', true],
    ['RowanSampleton', 'Rowan Sampleton', true],
    ['Mira Fixturely', 'Mira J. Fixturely', true],
    ['Rowan', 'Rowan', true],
    ['\u738B\u5C0F\u660E', '\u738B\u5C0F\u660E', true],
    ["Rowan O\u2019Testa", "Rowan O'Testa", true],
    ['Jose Nunez', 'Jos\u00E9 Nu\u00F1ez', true],
    ['Rowan Sampleton', 'Rowan Lee Sampleton', true],
    ['Rowan Sampleton', 'Rowan Sampleton Jr', true],
    ['Rowan Sampleton S.', 'Rowan Sampleton Junior', true],
    ['Rowan S.', 'Rowan Senior', false],
    ['Rowan Senior S.', 'Rowan Senior', true],
    ['Mary Senior S.', 'Mary Ann Senior', true],
    ['Mary Ann S.', 'Mary Ann Senior', true],
    ['Mary S.', 'Mary Ann Senior', false],
    ['Rowan Senior S.', 'Rowan Lee Senior', true],
    ['Rowan Junior S.', 'Rowan Lee Junior', true],
    ['Rowan Senior S.', 'Rowan Lee Senior, Jr', true],
    ['Rowan Sampleton S.', 'Rowan Lee Sampleton (Ro, 7)', true],
    ['Rowan S.', 'Rowan Lee Senior', false],
    ['Kaylee Ann L.', 'Lee, Kaylee Ann', false],
    ['Rowan S.', 'Rowan Sampleton Junior', false],
    ['SampletonRowan', 'Rowan Sampleton', true],
    ['Rowan Sample Fixture', 'Rowan Sample-Fixture', true],
    ['Xiaoming \u738B', 'Xiaoming \u738B', true],
    ['Rowan S.', 'Rowan Sampleton', false],
    ['Mary Ann S.', 'Mary Ann Sampleton', false],
    ['Lee L.', 'Lee Le', false],
    ['Rowan S. Jr', 'Rowan Sampleton Jr', false],
    ['Rowan S.', 'Rowan S.', false],
    ['Rowan Sampleton', 'Sampleton, Rowan J.', true],
    ['Rowan S.', 'Sampleton, Rowan J.', false],
    ['Rowan Sampleton', 'Rowan Sampleton (Ro)', true],
    ['Rowan Sampleton', 'Rowan Sampleton 3rd', true],
    ['Rowan Sampleton', 'rowan.sampleton@example.test', true],
    ['Rowan (Sampleton)', 'Rowan Sampleton', true],
    ['Ro (Rowan) Sampleton', 'Rowan Sampleton', true],
    ['Rowan Sampleton2', 'Rowan Sampleton', true],
    ['Ann Anna', 'Ann Anna', true],
    ['Mira Fixturely', 'Mira Lee Fixturely', true],
    ['\u738B \u5C0F\u660E', '\u738B \u5C0F\u660E', true],
    ['J Sampleton', 'J Sampleton', true],
    ['Mohamed Mohamed', 'Mohamed Mohamed', true],
    ['Mohamed M.', 'Mohamed Mohamed', false],
    ['Jo-Jo S', 'Jo-Jo S', false],
    ['Mary Ann S.', 'Mary Ann S.', false],
    ['Ro', 'Rowan Sampleton', false],
  ])('%p for %p -> %p', (typed, recorded, whole) => {
    expect(givesWholeRecordedName(typed, recorded)).toBe(whole);
  });
});
