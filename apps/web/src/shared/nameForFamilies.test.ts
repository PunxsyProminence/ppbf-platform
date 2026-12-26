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
    ['Rowan', ''],
    ['Sampleton, Rowan', ''],
    ['rowan sampleton@example.test', ''],
    ['Rowan 2', ''],
    ['', ''],
  ])('%p -> %p', (recorded, suggested) => {
    expect(suggestNameForFamilies(recorded)).toBe(suggested);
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
    ['Rowan S.', 'Rowan Sampleton', false],
    ['Rowan S.', 'Rowan S.', false],
    ['Ro', 'Rowan Sampleton', false],
  ])('%p for %p -> %p', (typed, recorded, whole) => {
    expect(givesWholeRecordedName(typed, recorded)).toBe(whole);
  });
});
