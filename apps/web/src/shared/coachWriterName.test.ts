import { readWriterName } from './coachWriterName';

describe('readWriterName (the one rule for a writer\'s name on the coach screens)', () => {
  it('a non-empty string is the name, as sent', () => {
    expect(readWriterName({ written_by_name: 'Coach Jordan Rivera' })).toEqual({ ok: true, name: 'Coach Jordan Rivera' });
  });
  it.each([['null', null], ['absent', undefined], ['blank', '   '], ['empty', '']])('%s reads as no name ("a coach" on the screen)', (_label, value) => {
    expect(readWriterName(value === undefined ? {} : { written_by_name: value })).toEqual({ ok: true, name: null });
  });
  it.each([['a number', 5], ['an object', { name: 'x' }], ['a boolean', true], ['an array', ['Coach X']]])('%s is not what the route promises: the row is refused', (_label, value) => {
    expect(readWriterName({ written_by_name: value })).toEqual({ ok: false });
  });
  it('never matches a string: the floor phrase is just a name if the server ever sends it (the server never does: unnameable is null)', () => {
    expect(readWriterName({ written_by_name: 'Your coach' })).toEqual({ ok: true, name: 'Your coach' });
  });
});
