import { givesWholeRecordedName, suggestNameForFamilies } from './nameForFamilies';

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
    ['Mohamed Mohamed', 'Mohamed M.'],
    ['Li Li', 'Li L.'],
    ['Ann-Marie L.', 'Ann-Marie L.'],
    ['J Sampleton', 'J S.'],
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
    if (suggested) expect(givesWholeRecordedName(suggested, recorded)).toBe(false);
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
