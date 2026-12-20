import { typedNumberOrText } from './typedNumber';

describe('typedNumberOrText', () => {
  it.each([
    ['2400', 2400], ['150.5', 150.5], ['.5', 0.5], ['5.', 5], ['0', 0], ['007', 7], [' 3.25 ', 3.25], ['-3', -3], ['-.5', -0.5], ['100000', 100000],
  ])('%s is the number %s', (text, expected) => {
    expect(typedNumberOrText(text)).toBe(expected);
  });
  it('a plain decimal too long to be a finite number stays TEXT (Infinity would become null in JSON and read as a blank)', () => {
    const huge = `1${'0'.repeat(400)}`;
    expect(typedNumberOrText(huge)).toBe(huge);
    expect(JSON.stringify({ v: typedNumberOrText(huge) })).toBe(JSON.stringify({ v: huge }));
    expect(typedNumberOrText('9'.repeat(309))).toBe('9'.repeat(309));
    expect(typedNumberOrText('9'.repeat(308))).toBe(Number('9'.repeat(308)));
  });
  it.each(['1,5', '5 g', 'abc', '1e3', '.', '-', '--1', '1.2.3', '+5', '٣', '5,', ''])('"%s" goes as the typed text, so the server\'s own words answer it', (text) => {
    expect(typeof typedNumberOrText(text)).toBe('string');
    expect(typedNumberOrText(text)).toBe(text.trim());
  });
});
