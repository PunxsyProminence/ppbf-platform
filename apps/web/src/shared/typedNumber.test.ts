import { typedNumberOrText } from './typedNumber';

describe('typedNumberOrText', () => {
  it.each([
    ['2400', 2400], ['150.5', 150.5], ['.5', 0.5], ['5.', 5], ['0', 0], ['007', 7], [' 3.25 ', 3.25], ['-3', -3], ['-.5', -0.5], ['100000', 100000],
  ])('%s is the number %s', (text, expected) => {
    expect(typedNumberOrText(text)).toBe(expected);
  });
  it.each(['1,5', '5 g', 'abc', '1e3', '.', '-', '--1', '1.2.3', '+5', '٣', '5,', ''])('"%s" goes as the typed text, so the server\'s own words answer it', (text) => {
    expect(typeof typedNumberOrText(text)).toBe('string');
    expect(typedNumberOrText(text)).toBe(text.trim());
  });
});
